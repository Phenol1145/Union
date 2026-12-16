import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  LabNotebookService,
  LabService,
  LabTraceStore,
  MatrixRunner,
  PersistentIpythonPool,
  ProductExportService,
  UniGateway,
  UniGatewayClient,
  createEngineKernels,
  createScriptedStreamFn,
  resetPtcPythonCache,
  resolvePtcPythonPath,
} from '../dist/index.js';
import { startGatewayServer } from '../dist/gateway/server.js';
import { GatewayRemoteClient } from '../../gateway-client/dist/index.js';

const EMOJI_RE = /\p{Extended_Pictographic}/u;
// 1x1 transparent PNG
const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

async function withEnv<T>(patch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(patch)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

describe('UniLab Engine Wave L1 — IPython PTC, TraceStore, Notebook & Gateway', () => {
  it('PersistentIpythonPool preserves state across calls, captures rich HTML/PNG outputs, inspects vars, resets, and supports subprocess fallback', async () => {
    resetPtcPythonCache();
    const pyPath = resolvePtcPythonPath();
    assert.ok(pyPath, 'Expected IPython-capable Python interpreter (such as ~/.union/venv/bin/python)');

    const pool = new PersistentIpythonPool({ pythonPath: pyPath });
    try {
      const health = await pool.health();
      assert.equal(health.available, true);
      assert.ok(health.ipythonVersion, 'Expected ipythonVersion in health');

      // Stateful execution across turns
      const r1 = await pool.execute('sess-alpha', 'x = 41\ny = "hello"');
      assert.equal(r1.ok, true);
      assert.equal(r1.variablesCount >= 2, true);

      const r2 = await pool.execute('sess-alpha', 'x + 1');
      assert.equal(r2.ok, true);
      assert.equal(r2.resultText, '42');

      // Rich HTML & PNG output capture
      const rRich = await pool.execute(
        'sess-alpha',
        [
          'import base64',
          'from IPython.display import HTML, Image, display',
          'display(HTML("<b>unilab</b>"))',
          `display(Image(data=base64.b64decode("${TINY_PNG_B64}")))`,
        ].join('\n')
      );
      assert.equal(rRich.ok, true);
      assert.ok(
        rRich.richOutputs.some((o) => o.mimeType === 'text/html' && o.data.includes('<b>unilab</b>')),
        'Expected text/html rich output'
      );
      assert.ok(
        rRich.richOutputs.some((o) => o.mimeType === 'image/png' && o.data.length > 20),
        'Expected image/png rich output'
      );

      // listVars
      const vars = await pool.listVars('sess-alpha');
      const xVar = vars.find((v) => v.name === 'x');
      assert.ok(xVar, 'Expected variable x in listVars');
      assert.equal(xVar.type, 'int');
      assert.equal(xVar.preview, '41');

      // resetSession clears user namespace
      const resetRes = await pool.resetSession('sess-alpha');
      assert.equal(resetRes.ok, true);
      const varsAfter = await pool.listVars('sess-alpha');
      assert.equal(varsAfter.some((v) => v.name === 'x'), false);

      const errAfterReset = await pool.execute('sess-alpha', 'x');
      assert.equal(errAfterReset.ok, false);
      assert.equal(errAfterReset.errorName, 'NameError');
    } finally {
      await pool.disposeAll();
    }

    // Subprocess fallback via MatrixRunner + UNI_PTC_BACKEND=subprocess
    const runner = new MatrixRunner();
    try {
      await withEnv({ UNI_PTC_BACKEND: 'subprocess' }, async () => {
        const subRes = await runner.runSlice({
          language: 'python',
          code: 'print(20 + 22)',
          stateful: true,
          batch: false,
          blocking: true,
          sessionId: 'sub-sess',
        });
        assert.equal(subRes.ok, true);
        assert.equal(subRes.kernelKind, 'subprocess');
        assert.equal(subRes.output, '42');
        const h = await runner.health();
        assert.equal(h.backendMode, 'subprocess');
      });
    } finally {
      await runner.dispose();
    }
  });

  it('LabTraceStore records ptc/agent_tool/mcp/notebook traces, filters, and computes analytics percentiles', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unilab-store-'));
    const kernels = createEngineKernels({ dbPath: ':memory:', vaultRoot: tmpRoot });
    try {
      const store = new LabTraceStore(kernels.db);
      const now = Date.now();
      store.recordTrace({
        source: 'ptc',
        toolName: 'ptc.execute',
        agentName: 'Coder',
        sessionId: 's1',
        language: 'python',
        codeOrArgs: 'print(1)',
        ok: true,
        durationMs: 10,
        timestamp: now - 3000,
      });
      store.recordTrace({
        source: 'agent_tool',
        toolName: 'vault_read',
        agentName: 'Coder',
        sessionId: 's1',
        ok: true,
        durationMs: 20,
        timestamp: now - 2000,
      });
      store.recordTrace({
        source: 'mcp',
        toolName: 'union_pointer_sql',
        agentName: 'ExternalAgent',
        sessionId: 's2',
        ok: false,
        durationMs: 100,
        error: 'ReadOnly violation',
        timestamp: now - 1000,
      });
      store.recordTrace({
        source: 'notebook',
        toolName: 'lab.executeCell',
        sessionId: 'nb:a.ipynb',
        language: 'python',
        ok: true,
        durationMs: 30,
        timestamp: now,
      });

      assert.equal(store.countTraces(), 4);
      assert.equal(store.listTraces({ source: 'ptc' }).length, 1);
      assert.equal(store.listTraces({ agentName: 'Coder' }).length, 2);
      assert.equal(store.listTraces({ ok: false }).length, 1);
      assert.equal(store.listTraces({ search: 'ReadOnly' }).length, 1);

      const analytics = store.computeAnalytics();
      assert.equal(analytics.totalCalls, 4);
      assert.equal(analytics.successCalls, 3);
      assert.equal(analytics.errorCalls, 1);
      assert.equal(analytics.successRate, 0.75);
      // Sorted durations: [10, 20, 30, 100] -> p50 rank ceil(0.5*4)-1=1 => 20, p95 rank ceil(0.95*4)-1=3 => 100
      assert.equal(analytics.p50DurationMs, 20);
      assert.equal(analytics.p95DurationMs, 100);
      assert.equal(analytics.bySource.length, 4);
      assert.equal(analytics.byTool.length, 4);
      assert.equal(analytics.byAgent.length, 2);
      assert.equal(analytics.recentErrors.length, 1);
      assert.equal(analytics.slowestCalls[0]?.durationMs, 100);
      assert.ok(analytics.timeSeries.length >= 1);
    } finally {
      kernels.dispose();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('LabNotebookService supports .ipynb create/open/executeCell/save round-trip, exportTracesAsNotebook, and path-traversal guard', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unilab-nb-ws-'));
    const productRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unilab-nb-prod-'));
    const kernels = createEngineKernels({ dbPath: ':memory:', vaultRoot: tmpRoot });
    const runner = new MatrixRunner();
    const product = new ProductExportService({ workspaceRoot: tmpRoot, productRoot });
    try {
      const store = new LabTraceStore(kernels.db);
      const svc = new LabNotebookService({
        vault: kernels.vault,
        ptc: runner,
        store,
        product,
      });

      const saved = svc.saveNotebook('notebooks/demo.ipynb', {
        nbformat: 4,
        nbformatMinor: 5,
        metadata: {},
        cells: [{ cellType: 'markdown', source: '# Demo Notebook' }],
      });
      assert.equal(saved.relPath, 'notebooks/demo.ipynb');

      const c1 = await svc.executeCell({
        relPath: 'notebooks/demo.ipynb',
        sessionId: 'nb-roundtrip',
        code: 'val = 40',
      });
      assert.equal(c1.ok, true);

      const c2 = await svc.executeCell({
        relPath: 'notebooks/demo.ipynb',
        sessionId: 'nb-roundtrip',
        code: 'print(val + 2)',
      });
      assert.equal(c2.ok, true);
      assert.match(c2.output, /42/);

      const opened = svc.openNotebook('notebooks/demo.ipynb');
      assert.equal(opened.nbformat, 4);
      assert.equal(opened.cells.length, 3);
      assert.equal(opened.cells[0]?.cellType, 'markdown');
      assert.equal(opened.cells[2]?.cellType, 'code');
      assert.ok(svc.listNotebooks().some((n) => n.relPath === 'notebooks/demo.ipynb'));

      // Export traces as notebook into productRoot
      const exported = svc.exportTracesAsNotebook({
        sessionId: 'nb-roundtrip',
        target: 'product',
        outRelPath: 'reports/roundtrip.ipynb',
        title: 'Roundtrip Export',
      });
      assert.equal(exported.target, 'product');
      assert.equal(exported.outRelPath, 'reports/roundtrip.ipynb');
      assert.equal(exported.traceCount, 2);
      assert.ok(exported.cellCount >= 5);
      const rawExported = await fs.readFile(path.join(productRoot, 'reports/roundtrip.ipynb'), 'utf8');
      const parsedNb = JSON.parse(rawExported) as { nbformat: number; cells: unknown[] };
      assert.equal(parsedNb.nbformat, 4);
      assert.equal(parsedNb.cells.length, exported.cellCount);

      // Path-traversal guards
      assert.throws(() => svc.openNotebook('../escape.ipynb'), /安全错误|越界|escape/i);
      assert.throws(
        () => svc.exportTracesAsNotebook({ target: 'product', outRelPath: '../../outside.ipynb' }),
        /安全错误|越界|escape/i
      );
      assert.throws(
        () => svc.exportTracesAsNotebook({ target: 'product', outRelPath: 'not-a-notebook.txt' }),
        /\.ipynb/
      );
    } finally {
      await runner.dispose();
      kernels.dispose();
      await fs.rm(tmpRoot, { recursive: true, force: true });
      await fs.rm(productRoot, { recursive: true, force: true });
    }
  });

  it('Gateway RPCs (ptc.* & lab.*), automatic ptc.execute trace + WS broadcast, and single agent_tool trace without double-recording', async () => {
    const vaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unilab-gw-ws-'));
    const productRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unilab-gw-prod-'));
    const registryPath = path.join(vaultRoot, '.registry.json');

    const scriptedAgentStream = createScriptedStreamFn([
      {
        thinking: 'Run python via ptc_execute',
        toolCalls: [{ name: 'ptc_execute', args: { language: 'python', code: 'print(6 * 7)' } }],
      },
      {
        text: 'Done: 42',
      },
    ]);

    const gateway = await UniGateway.createDefault({
      vaultRoot,
      productRoot,
      kernelsDbPath: ':memory:',
      registryPath,
      sessionMetaStepDelayMs: 5,
      agentStreamFn: scriptedAgentStream,
    });
    const running = await startGatewayServer({
      gateway,
      host: '127.0.0.1',
      port: 0,
    });
    const direct = UniGatewayClient.direct(gateway);
    const remote = new GatewayRemoteClient({
      serverUrl: `http://127.0.0.1:${running.port}`,
      client: 'unilab-e2e',
    });

    const wsEvents: Array<{ type: string; trace?: { id: string; source: string; toolName: string } }> = [];
    const offWs = remote.onEvent((ev) => {
      if (ev.type === 'lab.trace.recorded') {
        wsEvents.push(ev as unknown as { type: string; trace?: { id: string; source: string; toolName: string } });
      }
    });

    try {
      // Wait briefly for WS hello
      await new Promise((r) => setTimeout(r, 150));

      // 1. ptc.execute stateful + ptc.listSessions + ptc.inspectVars + ptc.resetSession + ptc.closeSession
      const p1 = await remote.ptc.execute({
        language: 'python',
        code: 'gw_x = 100',
        stateful: true,
        sessionId: 'gw-py',
        agentName: 'GatewayTester',
      });
      assert.equal(p1.ok, true);
      assert.equal(p1.kernelKind, 'ipython-persistent');

      const p2 = await remote.ptc.execute({
        language: 'python',
        code: 'gw_x + 23',
        stateful: true,
        sessionId: 'gw-py',
      });
      assert.equal(p2.ok, true);
      assert.equal(p2.output, '123');

      const sessList = await remote.ptc.listSessions();
      assert.ok(sessList.activeSessionIds.includes('gw-py'));

      const vars = await remote.ptc.inspectVars({ sessionId: 'gw-py' });
      assert.ok(vars.variables.some((v) => v.name === 'gw_x' && v.preview === '100'));

      const resetRes = await remote.ptc.resetSession({ sessionId: 'gw-py' });
      assert.equal(resetRes.ok, true);

      const closeRes = await remote.ptc.closeSession({ sessionId: 'gw-py' });
      assert.equal(closeRes.ok, true);
      assert.equal(closeRes.closed, true);

      // 2. Verify ptc.execute auto-recorded 2 traces and broadcasted WS events
      const ptcTraces = await remote.lab.listTraces({ source: 'ptc' });
      assert.equal(ptcTraces.total, 2);

      // Wait briefly for WS delivery
      for (let i = 0; i < 20 && wsEvents.length < 2; i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.ok(wsEvents.length >= 2, `Expected >=2 lab.trace.recorded WS events, got ${wsEvents.length}`);

      // 3. PiAgentAdapter calling ptc_execute records exactly ONE agent_tool trace (no double ptc+agent_tool recording)
      const countBeforeAgent = (await direct.lab.listTraces({})).total;
      const dispatched = await direct.agents.dispatch({
        typeName: 'UnionAgent',
        objective: 'compute 6*7',
        driver: 'pi-agent',
        awaitRun: true,
      });
      assert.equal(dispatched.run?.ok, true);
      const countAfterAgent = (await direct.lab.listTraces({})).total;
      assert.equal(countAfterAgent - countBeforeAgent, 1, 'ptc_execute via agent must record exactly 1 trace');
      const agentTraces = await direct.lab.listTraces({ source: 'agent_tool', toolName: 'ptc_execute' });
      assert.equal(agentTraces.total, 1);

      // 4. SessionMetaEngine simulated tool_call records an agent_tool trace
      const spawned = await direct.agents.metaSpawnSlot({ name: 'LabMetaWorker' });
      await direct.agents.metaDeliver({
        slotId: spawned.slot.slotId,
        content: 'run tool step',
        urgency: 'turn',
        stepDelayMs: 5,
        awaitRun: true,
      });
      const metaTraces = await direct.lab.listTraces({ slotId: spawned.slot.slotId });
      assert.equal(metaTraces.total, 1);
      assert.equal(metaTraces.traces[0]?.source, 'agent_tool');

      // 5. lab.health & lab.analytics & lab.exportTracesAsNotebook
      const labHealth = await remote.lab.health();
      assert.equal(labHealth.ok, true);
      assert.ok(labHealth.totalTraces >= 4);

      const analytics = await remote.lab.analytics();
      assert.ok(analytics.totalCalls >= 4);
      assert.equal(analytics.successRate, 1);

      const exported = await remote.lab.exportTracesAsNotebook({
        target: 'product',
        outRelPath: 'gw-audit.ipynb',
        title: 'Gateway Audit',
      });
      assert.equal(exported.target, 'product');
      assert.ok(exported.traceCount >= 4);

      // Check zero colored Unicode emojis in serialized analytics/health
      assert.equal(EMOJI_RE.test(JSON.stringify(labHealth)), false);
      assert.equal(EMOJI_RE.test(JSON.stringify(analytics)), false);
    } finally {
      offWs();
      remote.dispose();
      await running.dispose();
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
      await fs.rm(productRoot, { recursive: true, force: true });
    }
  });

  it('Custom Kernels CRUD, builtin protection, lab.ptc.exec policy enforcement & lab.analytics.changeSeries via GatewayRemoteClient', async () => {
    const vaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unilab-k-vault-'));
    const productRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unilab-k-prod-'));
    const gateway = await UniGateway.createDefault({
      kernelsDbPath: ':memory:',
      vaultRoot,
      productRoot,
    });
    const running = await startGatewayServer({ gateway, host: '127.0.0.1', port: 0 });
    const remote = new GatewayRemoteClient({ serverUrl: `http://127.0.0.1:${running.port}`, client: 'unilab-k-test' });
    try {
      // 1. Built-in kernels seeded idempotently (4 built-in kernels)
      const { kernels: initial } = await remote.lab.kernels.list();
      const pyDefault = initial.find((k) => k.id === 'python-default');
      const pySandbox = initial.find((k) => k.id === 'python-sandbox');
      const bashDefault = initial.find((k) => k.id === 'bash-default');
      const nodeDefault = initial.find((k) => k.id === 'node-default');
      assert.ok(pyDefault, 'Expected builtin python-default');
      assert.equal(pyDefault.persistentSession, true);
      assert.equal(pyDefault.allowBash, true);
      assert.equal(pyDefault.builtin, true);
      assert.equal((pyDefault as { enabled?: boolean }).enabled, true);

      assert.ok(pySandbox, 'Expected builtin python-sandbox');
      assert.equal(pySandbox.persistentSession, false);
      assert.equal(pySandbox.allowBash, false);
      assert.equal(pySandbox.builtin, true);
      assert.equal((pySandbox as { enabled?: boolean }).enabled, true);

      assert.ok(bashDefault, 'Expected builtin bash-default');
      assert.equal(bashDefault.language, 'bash');
      assert.equal(bashDefault.command, '/bin/bash');
      assert.deepEqual(bashDefault.args, ['-c']);
      assert.equal(bashDefault.persistentSession, true);
      assert.equal(bashDefault.allowBash, true);
      assert.equal(bashDefault.allowNetwork, true);
      assert.equal(bashDefault.allowFileWrite, true);
      assert.equal(bashDefault.builtin, true);
      assert.equal((bashDefault as { enabled?: boolean }).enabled, true);

      assert.ok(nodeDefault, 'Expected builtin node-default');
      assert.equal(nodeDefault.language, 'node');
      assert.equal(nodeDefault.command, 'node');
      assert.deepEqual(nodeDefault.args, ['-e']);
      assert.equal(nodeDefault.persistentSession, true);
      assert.equal(nodeDefault.allowBash, false);
      assert.equal(nodeDefault.allowNetwork, true);
      assert.equal(nodeDefault.allowFileWrite, true);
      assert.equal(nodeDefault.builtin, true);
      assert.equal((nodeDefault as { enabled?: boolean }).enabled, true);

      // 2. Refuse deleting any builtin kernel
      await assert.rejects(
        () => remote.lab.kernels.delete({ id: 'python-default' }),
        /Cannot delete builtin kernel/i
      );
      await assert.rejects(
        () => remote.lab.kernels.delete({ id: 'bash-default' }),
        /Cannot delete builtin kernel/i
      );
      await assert.rejects(
        () => remote.lab.kernels.delete({ id: 'node-default' }),
        /Cannot delete builtin kernel/i
      );

      // 2b. Real runtime execution for bash-default & node-default + node allowBash=false guard
      const bashExec = await remote.lab.ptc.exec({
        kernelId: 'bash-default',
        code: 'echo hello-bash-kernel',
      });
      assert.equal(bashExec.ok, true);
      assert.equal(bashExec.kernelId, 'bash-default');
      assert.match(bashExec.output, /hello-bash-kernel/);

      const nodeExec = await remote.lab.ptc.exec({
        kernelId: 'node-default',
        code: 'console.log(21 * 2)',
      });
      assert.equal(nodeExec.ok, true);
      assert.equal(nodeExec.kernelId, 'node-default');
      assert.match(nodeExec.output, /42/);

      const nodeBlockedChildProc = await remote.lab.ptc.exec({
        kernelId: 'node-default',
        code: 'const cp = require("child_process"); cp.execSync("echo nope");',
      });
      assert.equal(nodeBlockedChildProc.ok, false);
      assert.equal(nodeBlockedChildProc.policyBlocked, true);
      assert.match(nodeBlockedChildProc.error ?? '', /PolicyBlocked|allowBash=false/i);

      // 2c. Independent disable/enable & policy update on builtin bash-default via Gateway RPC
      await remote.lab.kernels.upsert({
        id: 'bash-default',
        name: bashDefault.name,
        language: bashDefault.language,
        command: bashDefault.command,
        args: bashDefault.args,
        env: { __UNILAB_ENABLED__: 'false' },
        persistentSession: true,
        allowBash: true,
        allowNetwork: true,
        allowFileWrite: true,
        description: bashDefault.description,
      });
      const disabledBashExec = await remote.lab.ptc.exec({
        kernelId: 'bash-default',
        code: 'echo should-be-blocked',
      });
      assert.equal(disabledBashExec.ok, false);
      assert.equal(disabledBashExec.policyBlocked, true);
      assert.match(disabledBashExec.error ?? '', /disabled|enabled=false/i);

      // Re-enable bash-default, then toggle allowBash=false
      await remote.lab.kernels.upsert({
        id: 'bash-default',
        name: bashDefault.name,
        language: bashDefault.language,
        command: bashDefault.command,
        args: bashDefault.args,
        env: { __UNILAB_ENABLED__: 'true' },
        persistentSession: true,
        allowBash: false,
        allowNetwork: true,
        allowFileWrite: true,
        description: bashDefault.description,
      });
      const disallowBashExec = await remote.lab.ptc.exec({
        kernelId: 'bash-default',
        code: 'echo blocked-by-policy',
      });
      assert.equal(disallowBashExec.ok, false);
      assert.equal(disallowBashExec.policyBlocked, true);
      assert.match(disallowBashExec.error ?? '', /PolicyBlocked|allowBash=false/i);

      // Restore bash-default allowBash=true
      await remote.lab.kernels.upsert({
        id: 'bash-default',
        name: bashDefault.name,
        language: bashDefault.language,
        command: bashDefault.command,
        args: bashDefault.args,
        env: { __UNILAB_ENABLED__: 'true' },
        persistentSession: true,
        allowBash: true,
        allowNetwork: true,
        allowFileWrite: true,
        description: bashDefault.description,
      });

      // 3. Upsert, get, and delete custom kernel
      const { kernel: created } = await remote.lab.kernels.upsert({
        id: 'node-custom',
        name: 'Node 22 Custom',
        language: 'node',
        command: 'node',
        args: ['--no-warnings'],
        persistentSession: false,
        allowBash: false,
        allowNetwork: false,
        allowFileWrite: false,
        description: 'Custom isolated Node kernel',
      });
      assert.equal(created.id, 'node-custom');
      assert.equal(created.builtin, false);
      assert.deepEqual(created.args, ['--no-warnings']);

      const { kernel: fetched } = await remote.lab.kernels.get({ id: 'node-custom' });
      assert.ok(fetched);
      assert.equal(fetched.name, 'Node 22 Custom');

      // 4. Policy enforcement in lab.ptc.exec
      const blockedShellEscape = await remote.lab.ptc.exec({
        kernelId: 'python-sandbox',
        code: '!echo hi',
      });
      assert.equal(blockedShellEscape.ok, false);
      assert.equal(blockedShellEscape.policyBlocked, true);
      assert.match(blockedShellEscape.error ?? '', /PolicyBlocked|allowBash=false/i);

      const blockedSubprocess = await remote.lab.ptc.exec({
        kernelId: 'python-sandbox',
        code: 'import subprocess\nsubprocess.run(["echo", "nope"])',
      });
      assert.equal(blockedSubprocess.ok, false);
      assert.equal(blockedSubprocess.policyBlocked, true);

      const blockedOsSystem = await remote.lab.ptc.exec({
        kernelId: 'python-sandbox',
        code: 'import os\nos.system("ls")',
      });
      assert.equal(blockedOsSystem.ok, false);
      assert.equal(blockedOsSystem.policyBlocked, true);

      const blockedBashLang = await remote.lab.ptc.exec({
        kernelId: 'python-sandbox',
        language: 'bash',
        code: 'echo hi',
      });
      assert.equal(blockedBashLang.ok, false);
      assert.equal(blockedBashLang.policyBlocked, true);

      // Stateless isolation: persistentSession=false does not retain state across calls
      const s1 = await remote.lab.ptc.exec({
        kernelId: 'python-sandbox',
        sessionId: 'shared-attempt',
        code: 'ephemeral_secret = 777\nprint(ephemeral_secret)',
      });
      assert.equal(s1.ok, true);
      assert.match(s1.output, /777/);
      assert.notEqual(s1.sessionId, 'shared-attempt');

      const s2 = await remote.lab.ptc.exec({
        kernelId: 'python-sandbox',
        sessionId: 'shared-attempt',
        code: 'print(ephemeral_secret)',
      });
      assert.equal(s2.ok, false);
      assert.match(s2.error ?? '', /NameError/i);

      // Clean up custom kernel
      const delRes = await remote.lab.kernels.delete({ id: 'node-custom' });
      assert.equal(delRes.deleted, true);
      const { kernel: afterDel } = await remote.lab.kernels.get({ id: 'node-custom' });
      assert.equal(afterDel, null);

      // 5. lab.analytics.changeSeries (7, 14, 30 days)
      const now = Date.now();
      const DAY_MS = 86_400_000;
      await remote.lab.recordTrace({
        source: 'agent_tool',
        toolName: 'vault_write',
        ok: true,
        durationMs: 12,
        timestamp: now - 2 * DAY_MS,
        metadata: { added: 40, deleted: 10 },
      });
      await remote.lab.recordTrace({
        source: 'agent_tool',
        toolName: 'vault_delete',
        ok: true,
        durationMs: 5,
        timestamp: now - 1 * DAY_MS,
        metadata: { added: 0, deleted: 25 },
      });

      const cs7 = await remote.lab.analytics.changeSeries({ days: 7 });
      assert.equal(cs7.days, 7);
      assert.equal(cs7.buckets.length, 7);
      assert.ok(cs7.totals.added >= 40);
      assert.ok(cs7.totals.deleted >= 35);
      assert.equal(cs7.totals.net, cs7.totals.added - cs7.totals.deleted);

      const cs14 = await remote.lab.analytics.changeSeries({ days: 14 });
      assert.equal(cs14.days, 14);
      assert.equal(cs14.buckets.length, 14);

      const cs30 = await remote.lab.analytics.changeSeries({ days: 30 });
      assert.equal(cs30.days, 30);
      assert.equal(cs30.buckets.length, 30);

      assert.equal(EMOJI_RE.test(JSON.stringify(cs7)), false);
      assert.equal(EMOJI_RE.test(JSON.stringify(initial)), false);
    } finally {
      remote.dispose();
      await running.dispose();
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
      await fs.rm(productRoot, { recursive: true, force: true });
    }
  });

  it('LabService supports injectable executor, independent kernel enable/policy updates, and static boundary rules in src/lab/', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unilab-exec-ws-'));
    const productRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unilab-exec-prod-'));
    const kernels = createEngineKernels({ dbPath: ':memory:', vaultRoot: tmpRoot });
    const runner = new MatrixRunner();
    const product = new ProductExportService({ workspaceRoot: tmpRoot, productRoot });
    const calls: Array<{ kernelId?: string; language: string; code: string; stateful: boolean }> = [];

    try {
      const lab = new LabService({
        kernels,
        ptc: runner,
        product,
        executor: async (req) => {
          calls.push({
            kernelId: req.kernel?.id,
            language: req.language,
            code: req.code,
            stateful: req.stateful,
          });
          return {
            ok: true,
            output: `mock:${req.language}:${req.code}`,
            sessionId: req.sessionId,
            durationMs: 1,
            kernelKind: 'subprocess',
            stdout: `mock:${req.language}:${req.code}`,
            stderr: '',
          };
        },
      });

      // All 4 built-in kernels present
      const list = lab.store.listKernels();
      assert.deepEqual(
        list.map((k) => k.id),
        ['python-default', 'python-sandbox', 'bash-default', 'node-default']
      );

      // Routing via bash-default & node-default in execPtc and executeCell
      const rBash = await lab.execPtc({ kernelId: 'bash-default', code: 'ls -la' });
      assert.equal(rBash.ok, true);
      assert.equal(rBash.output, 'mock:bash:ls -la');

      const rNodeCell = await lab.notebooks.executeCell({
        kernelId: 'node-default',
        code: 'console.log(1 + 1)',
      });
      assert.equal(rNodeCell.ok, true);
      assert.equal(rNodeCell.output, 'mock:node:console.log(1 + 1)');
      assert.equal(calls.length, 2);
      assert.equal(calls[0]?.language, 'bash');
      assert.equal(calls[1]?.language, 'node');

      // Disable node-default directly via setKernelEnabled -> blocks both execPtc & executeCell
      const disabledNode = lab.store.setKernelEnabled('node-default', false);
      assert.equal(disabledNode.enabled, false);
      assert.equal(disabledNode.builtin, true);

      const blockedNodePtc = await lab.execPtc({ kernelId: 'node-default', code: '1+1' });
      assert.equal(blockedNodePtc.ok, false);
      assert.equal(blockedNodePtc.policyBlocked, true);

      const blockedNodeCell = await lab.notebooks.executeCell({ kernelId: 'node-default', code: '1+1' });
      assert.equal(blockedNodeCell.ok, false);
      assert.equal(blockedNodeCell.policyBlocked, true);
      assert.equal(calls.length, 2, 'Disabled kernel must not invoke executor');

      // Re-enable node-default with allowBash=true -> child_process allowed
      lab.store.upsertKernel({
        id: 'node-default',
        name: 'Node.js (JS/TS Kernel)',
        language: 'node',
        command: 'node',
        args: ['-e'],
        enabled: true,
        persistentSession: true,
        allowBash: true,
        allowNetwork: true,
        allowFileWrite: true,
      });
      const allowedChildProc = await lab.execPtc({
        kernelId: 'node-default',
        code: 'require("child_process").execSync("pwd")',
      });
      assert.equal(allowedChildProc.ok, true);
      assert.equal(calls.length, 3);

      // Static boundary check on src/lab/*.ts
      const labSrcDir = path.resolve(import.meta.dirname, '..', 'src', 'lab');
      const labFiles = (await fs.readdir(labSrcDir)).filter((f) => f.endsWith('.ts'));
      assert.ok(labFiles.length >= 4);
      for (const file of labFiles) {
        const src = await fs.readFile(path.join(labSrcDir, file), 'utf8');
        assert.equal(/from\s+['"]node:fs/.test(src), false, `${file} must not import node:fs`);
        assert.equal(/from\s+['"](?:node:)?child_process/.test(src), false, `${file} must not import child_process`);
        assert.equal(/\bfetch\s*\(/.test(src), false, `${file} must not call bare fetch`);
        assert.equal(EMOJI_RE.test(src), false, `${file} must contain zero colored Unicode emojis`);
      }
    } finally {
      await runner.dispose();
      kernels.dispose();
      await fs.rm(tmpRoot, { recursive: true, force: true });
      await fs.rm(productRoot, { recursive: true, force: true });
    }
  });
});
