import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DshKernelAdapter,
  DshSlotManager,
  SessionMetaEngine,
  SessionMetaError,
  UniGateway,
  UniGatewayClient,
  parseUmOutline,
  slotAliasFor,
} from '../dist/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');

async function createTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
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

async function writeMockSlot(
  dshHome: string,
  slotId: 'slot-a' | 'slot-b',
  version: string,
  binScriptBody: string
): Promise<void> {
  const pkgDir = path.join(dshHome, 'slots', slotId, 'node_modules', '@deepseek-ai', 'dsh');
  const libDir = path.join(pkgDir, 'lib');
  await fs.mkdir(libDir, { recursive: true });
  await fs.writeFile(
    path.join(pkgDir, 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh', version, type: 'module', bin: { dsh: 'lib/bin.js' } }),
    'utf8'
  );
  await fs.writeFile(path.join(libDir, 'bin.js'), binScriptBody, 'utf8');
  await fs.chmod(path.join(libDir, 'bin.js'), 0o755);
}

describe('DSH Micro-Kernel Adapter, Blue/Green Slots & Supervision Tree .um Ops', () => {
  it('1. 静态边界断言: sessionMeta.ts 零裸 node:fs / node:child_process / fetch', async () => {
    const filePath = path.join(pkgRoot, 'src', 'agents', 'sessionMeta.ts');
    const source = await fs.readFile(filePath, 'utf8');
    assert.ok(
      !/from\s+['"]node:fs(?:\/promises)?['"]|require\(['"]node:fs/.test(source),
      'sessionMeta.ts must not import node:fs'
    );
    assert.ok(
      !/from\s+['"]node:child_process['"]|require\(['"]node:child_process/.test(source),
      'sessionMeta.ts must not import node:child_process'
    );
    assert.ok(
      !/\b(?:globalThis\.)?fetch\s*\(/.test(source),
      'sessionMeta.ts must not call fetch directly'
    );
  });

  it('2. 真实 ~/.union/dsh 探活（存在时）与 union-micro-kernel profile patch 生成', async () => {
    const defaultDshHome = path.join(os.homedir(), '.union', 'dsh');
    const hasProvisioned = fsSync.existsSync(
      path.join(defaultDshHome, 'slots', 'slot-a', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
    );

    if (hasProvisioned) {
      const manager = new DshSlotManager({ dshHome: defaultDshHome });
      const status = manager.getStatus({ force: true });
      assert.equal(status.engine, 'dsh-micro-kernel');
      assert.equal(status.healthy, true);
      assert.equal(status.activeSlot, 'slot-a');
      assert.equal(status.dshVersion, '0.2.2-rc.5');
      assert.equal(status.profile, 'union-micro-kernel');
      assert.equal(status.slots['slot-a'].healthy, true);

      const patchPath = manager.getProfilePatchPath();
      const patchText = await fs.readFile(patchPath, 'utf8');
      assert.ok(patchText.includes('id: hmr'));
      assert.ok(patchText.includes('disabled: true'));
    }
  });

  it('3. 隔离 UNI_DSH_HOME: Blue/Green switchSlot 成功、探活失败 PID 0 自动回滚与 UNI_DSH_BACKEND=builtin 降级', async () => {
    const dshHome = await createTempDir('uni-dsh-home-');
    try {
      await writeMockSlot(
        dshHome,
        'slot-a',
        '0.2.2-rc.5',
        `if (process.argv.includes('--version')) { console.log('0.2.2-rc.5'); process.exit(0); }\n`
      );

      await withEnv({ UNI_DSH_HOME: dshHome, UNI_DSH_BACKEND: undefined }, async () => {
        const manager = new DshSlotManager();
        const initStatus = manager.getStatus();
        assert.equal(initStatus.engine, 'dsh-micro-kernel');
        assert.equal(initStatus.activeSlot, 'slot-a');
        assert.equal(initStatus.healthy, true);
        assert.equal(initStatus.slots['slot-a'].healthy, true);
        assert.equal(initStatus.slots['slot-b'].healthy, false);

        // 切换到缺失的 slot-b -> 触发 PID 0 自动回滚，保持 slot-a 不变
        const rollbackMissing = manager.switchSlot('slot-b');
        assert.equal(rollbackMissing.ok, false);
        assert.equal(rollbackMissing.rolledBack, true);
        assert.equal(rollbackMissing.activeSlot, 'slot-a');
        assert.equal(manager.readActiveSlotId(), 'slot-a');

        // 写入损坏的 slot-b（--version 退出码 1） -> 依然自动回滚
        await writeMockSlot(
          dshHome,
          'slot-b',
          '0.2.3-bad',
          `console.error('corrupt binary'); process.exit(1);\n`
        );
        const rollbackBroken = manager.switchSlot('slot-b');
        assert.equal(rollbackBroken.ok, false);
        assert.equal(rollbackBroken.rolledBack, true);
        assert.equal(rollbackBroken.activeSlot, 'slot-a');

        // 修复 slot-b 为健康版本 -> 成功原子切换 active-slot.json
        await writeMockSlot(
          dshHome,
          'slot-b',
          '0.2.3-rc.1',
          `if (process.argv.includes('--version')) { console.log('0.2.3-rc.1'); process.exit(0); }\n`
        );
        const switched = manager.switchSlot('slot-b');
        assert.equal(switched.ok, true);
        assert.equal(switched.rolledBack, false);
        assert.equal(switched.activeSlot, 'slot-b');
        assert.equal(switched.status.dshVersion, '0.2.3-rc.1');

        const activeJson = JSON.parse(
          await fs.readFile(path.join(dshHome, 'active-slot.json'), 'utf8')
        ) as { activeSlot: string; version: string; profile: string };
        assert.equal(activeJson.activeSlot, 'slot-b');
        assert.equal(activeJson.version, '0.2.3-rc.1');
        assert.equal(activeJson.profile, 'union-micro-kernel');

        // UNI_DSH_BACKEND=builtin 强制降级开关
        await withEnv({ UNI_DSH_BACKEND: 'builtin' }, async () => {
          const fallbackStatus = manager.getStatus();
          assert.equal(fallbackStatus.engine, 'builtin-fallback');
          assert.equal(fallbackStatus.healthy, true);
          assert.equal(fallbackStatus.forceBuiltin, true);
        });
      });
    } finally {
      await fs.rm(dshHome, { recursive: true, force: true });
    }
  });

  it('4. DshKernelAdapter.executeTurn NDJSON 流解析与 AbortSignal 子进程终止', async () => {
    const dshHome = await createTempDir('uni-dsh-exec-');
    try {
      await writeMockSlot(
        dshHome,
        'slot-a',
        '0.2.2-rc.5',
        `
if (process.argv.includes('--version')) {
  console.log('0.2.2-rc.5');
  process.exit(0);
}
const task = process.argv[process.argv.length - 1] || '';
if (task.includes('SLEEP_LONG')) {
  console.log(JSON.stringify({ type: 'session', sessionId: 'sess-abort-1' }));
  setTimeout(() => {
    console.log(JSON.stringify({ type: 'final', sessionId: 'sess-abort-1', text: 'late' }));
    process.exit(0);
  }, 10000);
} else {
  console.log(JSON.stringify({ type: 'session', sessionId: 'sess-ok-1' }));
  console.log(JSON.stringify({ type: 'thinking', text: 'R1 reasoning step. ' }));
  console.log(JSON.stringify({ type: 'tool_call', callId: 'c1', tool: 'vault_read', input: { file: 'a.um' } }));
  console.log(JSON.stringify({ type: 'tool_result', callId: 'c1', status: 'completed', result: 'ok' }));
  console.log(JSON.stringify({ type: 'text', text: 'Hello ' }));
  console.log(JSON.stringify({ type: 'final', sessionId: 'sess-ok-1', reason: 'stop', text: 'Hello from DSH' }));
  process.exit(0);
}
`
      );

      const manager = new DshSlotManager({ dshHome });
      const adapter = new DshKernelAdapter(manager);
      const chunks: string[] = [];
      const res = await adapter.executeTurn({
        prompt: 'Analyze notes',
        spec: { model: { provider: 'deepseek', modelId: 'deepseek-reasoner', thinking: 'high' } },
        onChunk: (c) => chunks.push(c.type),
      });

      assert.equal(res.sessionId, 'sess-ok-1');
      assert.equal(res.thinkingText, 'R1 reasoning step. ');
      assert.equal(res.text, 'Hello from DSH');
      assert.equal(res.toolCalls.length, 1);
      assert.equal(res.toolCalls[0]?.tool, 'vault_read');
      assert.ok(chunks.includes('thinking'));
      assert.ok(chunks.includes('tool_call'));
      assert.ok(chunks.includes('final'));

      // AbortSignal 验证
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 60);
      await assert.rejects(
        () =>
          adapter.executeTurn({
            prompt: 'SLEEP_LONG',
            spec: { model: { provider: 'deepseek', modelId: 'deepseek-reasoner' } },
            signal: ac.signal,
          }),
        (err: unknown) => err instanceof Error && err.message === 'ABORTED'
      );
    } finally {
      await fs.rm(dshHome, { recursive: true, force: true });
    }
  });

  it('5. SessionMetaEngine: renameSlot, reparentSlot (含环路拒绝), exportSupervisionUm, syncSupervisionFromUm 与 Gateway RPCs', async () => {
    const vaultRoot = await createTempDir('uni-meta-tree-vault-');
    const dshHome = await createTempDir('uni-meta-tree-dsh-');
    await writeMockSlot(
      dshHome,
      'slot-a',
      '0.2.2-rc.5',
      `if (process.argv.includes('--version')) { console.log('0.2.2-rc.5'); process.exit(0); }\n`
    );

    const gateway = await UniGateway.createDefault({
      vaultRoot,
      kernelsDbPath: ':memory:',
      sessionMeta: undefined,
    });
    // Replace with SessionMetaEngine wired to isolated DshSlotManager
    const kernels = gateway.services.kernels!;
    const slotManager = new DshSlotManager({ dshHome });
    const engine = new SessionMetaEngine(kernels, {
      defaultStepDelayMs: 10,
      dshSlotManager: slotManager,
    });
    gateway.services.sessionMeta = engine;
    mountThinClientNamespaces(gateway);

    const client = new UniGatewayClient((req) => gateway.handle(req));

    try {
      // 5a. pid0Status().dshKernel
      const pid0 = engine.pid0Status();
      assert.equal(pid0.dshKernel.engine, 'dsh-micro-kernel');
      assert.equal(pid0.dshKernel.activeSlot, 'slot-a');
      assert.equal(pid0.dshKernel.dshVersion, '0.2.2-rc.5');

      // 5b. spawn tree & renameSlot
      const { slot: root } = engine.spawnSlot({ name: 'Coordinator' });
      const { slot: w1 } = engine.spawnSlot({ name: 'Worker Alpha', parentSlotId: root.slotId });
      const { slot: w2 } = engine.spawnSlot({ name: 'Worker Beta', parentSlotId: w1.slotId });

      const renamed = engine.renameSlot(w1.slotId, 'Lead Researcher');
      assert.equal(renamed.name, 'Lead Researcher');
      const ptrAfterRename = kernels.pointer.resolve(slotAliasFor(w1.slotId));
      assert.equal(ptrAfterRename?.label, 'Lead Researcher');
      assert.equal(ptrAfterRename?.props.name, 'Lead Researcher');

      assert.throws(
        () => engine.renameSlot('slot_missing', 'X'),
        (e: unknown) => e instanceof SessionMetaError && e.code === 'NOT_FOUND'
      );
      assert.throws(
        () => engine.renameSlot(w1.slotId, '   '),
        (e: unknown) => e instanceof SessionMetaError && e.code === 'INVALID_PARAMS'
      );

      // 5c. reparentSlot + cycle rejection (w1 cannot be reparented under its child w2 or itself)
      assert.throws(
        () => engine.reparentSlot(w1.slotId, w1.slotId),
        (e: unknown) => e instanceof SessionMetaError && e.code === 'CONFLICT'
      );
      assert.throws(
        () => engine.reparentSlot(root.slotId, w2.slotId),
        (e: unknown) => e instanceof SessionMetaError && e.code === 'CONFLICT'
      );

      const reparentedW2 = engine.reparentSlot(w2.slotId, root.slotId);
      assert.equal(reparentedW2.parentSlotId, root.slotId);

      // PointerKernel SUPERVISES edge updated: w1 no longer supervises w2; root supervises w2
      const rootPtr = kernels.pointer.resolve(slotAliasFor(root.slotId))!;
      const w1Ptr = kernels.pointer.resolve(slotAliasFor(w1.slotId))!;
      const w2Ptr = kernels.pointer.resolve(slotAliasFor(w2.slotId))!;
      const w1Kids = kernels.db.cypher<{ dstId: string }>(
        'MATCH (p {id: $pid})-[:SUPERVISES]->(c) RETURN c.id AS dstId',
        { pid: w1Ptr.id }
      );
      assert.equal(w1Kids.length, 0);
      const rootKids = kernels.db.cypher<{ dstId: string }>(
        'MATCH (p {id: $pid})-[:SUPERVISES]->(c) RETURN c.id AS dstId',
        { pid: rootPtr.id }
      );
      assert.equal(rootKids.length, 2);
      assert.ok(rootKids.some((r) => r.dstId === w2Ptr.id));

      // 5d. exportSupervisionUm & parseUmOutline & syncSupervisionFromUm
      const exportedUm = engine.exportSupervisionUm();
      assert.ok(exportedUm.includes(`Coordinator [`));
      assert.ok(exportedUm.includes(`  Lead Researcher [`));
      assert.ok(exportedUm.includes(`<!-- slot:${w2.slotId} -->`));

      const parsed = parseUmOutline(exportedUm);
      assert.equal(parsed.length, 3);
      assert.equal(parsed[0]?.depth, 0);
      assert.equal(parsed[0]?.slotId, root.slotId);
      assert.equal(parsed[1]?.depth, 1);
      assert.equal(parsed[1]?.parentIndex, 0);

      // Edit .um: rename Lead Researcher -> Lead Architect, move w2 under Lead Architect, add new child Reviewer
      const editedUm = [
        `Coordinator <!-- slot:${root.slotId} -->`,
        `  Lead Architect <!-- slot:${w1.slotId} -->`,
        `    Worker Beta <!-- slot:${w2.slotId} -->`,
        `    Reviewer [IDLE · Epoch #1 · deepseek/deepseek-chat]`,
      ].join('\n');

      const syncRes = await engine.syncSupervisionFromUm(editedUm);
      assert.equal(syncRes.updated.length, 1);
      assert.equal(syncRes.updated[0]?.name, 'Lead Architect');
      assert.equal(syncRes.reparented.length, 1);
      assert.equal(syncRes.reparented[0]?.slotId, w2.slotId);
      assert.equal(syncRes.reparented[0]?.parentSlotId, w1.slotId);
      assert.equal(syncRes.created.length, 1);
      assert.equal(syncRes.created[0]?.name, 'Reviewer');
      assert.equal(syncRes.created[0]?.parentSlotId, w1.slotId);

      // 5e. Gateway RPCs agents.meta.*
      const dshInfoRpc = await client.agents.meta.dshInfo();
      assert.equal(dshInfoRpc.engine, 'dsh-micro-kernel');
      assert.equal(dshInfoRpc.activeSlot, 'slot-a');

      const dshProbeRpc = await client.agents.meta.dshProbe({ slot: 'slot-a', force: true });
      assert.equal(dshProbeRpc.ok, true);
      assert.equal(dshProbeRpc.slot, 'slot-a');

      const dshSwitchRpc = await client.agents.meta.dshSwitchSlot({ targetSlot: 'slot-b' });
      assert.equal(dshSwitchRpc.ok, false);
      assert.equal(dshSwitchRpc.rolledBack, true);
      assert.equal(dshSwitchRpc.activeSlot, 'slot-a');

      const renamedRpc = await client.agents.meta.renameSlot({
        slotId: w2.slotId,
        name: 'Worker Beta Renamed',
      });
      assert.equal(renamedRpc.name, 'Worker Beta Renamed');

      const reparentRpc = await client.agents.meta.reparentSlot({
        slotId: w2.slotId,
        parentSlotId: null,
      });
      assert.equal(reparentRpc.parentSlotId, undefined);

      const exportRpc = await client.agents.meta.exportSupervisionUm();
      assert.equal(exportRpc.slotCount, 4);
      assert.ok(exportRpc.umText.includes('Worker Beta Renamed'));

      const syncRpc = await client.agents.meta.syncSupervisionFromUm({
        umText: `${exportRpc.umText}\n  New Root Watcher`,
      });
      assert.equal(syncRpc.created.length, 1);
      assert.equal(syncRpc.created[0]?.name, 'New Root Watcher');
    } finally {
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
      await fs.rm(dshHome, { recursive: true, force: true });
    }
  });
});
