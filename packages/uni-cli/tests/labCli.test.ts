import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { startUniEngineServer } from '@uni/uniengine/gateway/server';
import { buildUsage, runCli } from '../dist/cli.js';

const EMOJI_RE = /\p{Extended_Pictographic}/u;

async function cap(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(argv, {
    stdout: (l) => out.push(l),
    stderr: (l) => err.push(l),
    progName: 'ue',
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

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

describe('ue CLI — lab <health|traces|analytics|sessions|export-nb>', () => {
  let stateDir = '';
  let workspaceRoot = '';
  let productRoot = '';
  let running: Awaited<ReturnType<typeof startUniEngineServer>> | null = null;
  const token = 'cli-lab-token';

  before(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-lab-state-'));
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-lab-ws-'));
    productRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-lab-prod-'));

    running = await startUniEngineServer({
      host: '127.0.0.1',
      port: 0,
      workspaceRoot,
      productRoot,
      token,
      kernelsDbPath: path.join(workspaceRoot, '.unimap', 'kernels.db'),
      registryPath: path.join(workspaceRoot, '.reg.json'),
      isolated: true,
    });

    await fs.writeFile(
      path.join(stateDir, 'active-server.json'),
      JSON.stringify({
        id: `inst_${running.port}_${process.pid}`,
        pid: process.pid,
        host: '127.0.0.1',
        port: running.port,
        serverUrl: `http://127.0.0.1:${running.port}`,
        wsUrl: `ws://127.0.0.1:${running.port}/ws`,
        vaultRoot: workspaceRoot,
        workspaceRoot,
        productRoot,
        token,
        startedAt: new Date().toISOString(),
        version: '0.1.0',
      }),
      'utf8'
    );
  });

  after(async () => {
    await running?.dispose();
    await running?.gateway.dispose();
    await fs.rm(stateDir, { recursive: true, force: true });
    await fs.rm(workspaceRoot, { recursive: true, force: true });
    await fs.rm(productRoot, { recursive: true, force: true });
  });

  it('ue lab health / traces / analytics / sessions / export-nb end-to-end without colored emojis', async () => {
    assert.equal(EMOJI_RE.test(buildUsage('ue')), false);

    // Refuse raw local execution. A pre-upgrade trace remains readable without starting a kernel.
    const ptcRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap([
        'rpc',
        'ptc.execute',
        JSON.stringify({
          language: 'python',
          code: 'cli_var = 99\nprint(cli_var + 1)',
          stateful: true,
          sessionId: 'cli-lab-sess',
          agentName: 'CliTester',
        }),
        '--json',
      ])
    );
    assert.equal(ptcRes.code, 1);
    assert.match(ptcRes.err, /FORBIDDEN.*UniFlowEngine/);
    const store = running!.gateway.services.lab!.store;
    assert.equal(store.countTraces(), 0);
    store.recordTrace({
      source: 'ptc', toolName: 'ptc.execute', language: 'python', sessionId: 'cli-lab-sess',
      agentName: 'CliTester', codeOrArgs: 'print(100)', outputPreview: '100', ok: true, durationMs: 5,
    });

    // 1. lab health (--json and human-readable)
    const healthJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['lab', 'health', '--json'])
    );
    assert.equal(healthJson.code, 0, healthJson.err);
    const parsedHealth = JSON.parse(healthJson.out) as { ok: boolean; totalTraces: number };
    assert.equal(parsedHealth.ok, true);
    assert.ok(parsedHealth.totalTraces >= 1);

    const healthHuman = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['lab', 'health'])
    );
    assert.equal(healthHuman.code, 0, healthHuman.err);
    assert.match(healthHuman.out, /Lab Health/);
    assert.equal(EMOJI_RE.test(healthHuman.out), false);

    // 2. lab sessions
    const sessJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['lab', 'sessions', '--json'])
    );
    assert.equal(sessJson.code, 0, sessJson.err);
    const parsedSess = JSON.parse(sessJson.out) as { activeSessionIds: string[] };
    assert.deepEqual(parsedSess.activeSessionIds, []);

    const sessHuman = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['lab', 'sessions'])
    );
    assert.equal(sessHuman.code, 0, sessHuman.err);
    assert.match(sessHuman.out, /Sessions\s*:\s*\(none\)/);
    assert.equal(EMOJI_RE.test(sessHuman.out), false);

    // 3. lab traces
    const tracesJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['lab', 'traces', '--session', 'cli-lab-sess', '--json'])
    );
    assert.equal(tracesJson.code, 0, tracesJson.err);
    const parsedTraces = JSON.parse(tracesJson.out) as { total: number; traces: Array<{ toolName: string }> };
    assert.equal(parsedTraces.total, 1);
    assert.equal(parsedTraces.traces[0]?.toolName, 'ptc.execute');

    const tracesHuman = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['lab', 'traces', '--session', 'cli-lab-sess'])
    );
    assert.equal(tracesHuman.code, 0, tracesHuman.err);
    assert.match(tracesHuman.out, /ptc\.execute/);
    assert.equal(EMOJI_RE.test(tracesHuman.out), false);

    // 4. lab analytics
    const analyticsJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['lab', 'analytics', '--session', 'cli-lab-sess', '--json'])
    );
    assert.equal(analyticsJson.code, 0, analyticsJson.err);
    const parsedAnalytics = JSON.parse(analyticsJson.out) as { totalCalls: number; successRate: number };
    assert.equal(parsedAnalytics.totalCalls, 1);
    assert.equal(parsedAnalytics.successRate, 1);

    const analyticsHuman = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['lab', 'analytics', '--session', 'cli-lab-sess'])
    );
    assert.equal(analyticsHuman.code, 0, analyticsHuman.err);
    assert.match(analyticsHuman.out, /Calls\s*:/);
    assert.equal(EMOJI_RE.test(analyticsHuman.out), false);

    // 5. lab export-nb
    const exportJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap([
        'lab',
        'export-nb',
        '--session',
        'cli-lab-sess',
        '--target',
        'product',
        '--out',
        'cli-exported.ipynb',
        '--title',
        'CLI Export',
        '--json',
      ])
    );
    assert.equal(exportJson.code, 0, exportJson.err);
    const parsedExport = JSON.parse(exportJson.out) as {
      target: string;
      outRelPath: string;
      traceCount: number;
    };
    assert.equal(parsedExport.target, 'product');
    assert.equal(parsedExport.outRelPath, 'cli-exported.ipynb');
    assert.equal(parsedExport.traceCount, 1);

    const nbStat = await fs.stat(path.join(productRoot, 'cli-exported.ipynb'));
    assert.ok(nbStat.isFile());
    const saved = await fs.readFile(path.join(productRoot, 'cli-exported.ipynb'), 'utf8');
    assert.match(saved, /print\(100\)/);
    assert.doesNotMatch(saved, /cli_var/);
  });
});
