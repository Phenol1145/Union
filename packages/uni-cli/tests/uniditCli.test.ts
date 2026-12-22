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

describe('ue CLI — unidit 命令族与 bake --type workspace_file', () => {
  let stateDir = '';
  let workspaceRoot = '';
  let productRoot = '';
  let running: Awaited<ReturnType<typeof startUniEngineServer>> | null = null;
  const token = 'cli-unidit-token';

  before(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-unidit-state-'));
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-unidit-ws-'));
    productRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-unidit-out-'));

    await fs.mkdir(path.join(workspaceRoot, 'src'), { recursive: true });
    await fs.mkdir(path.join(workspaceRoot, 'docs'), { recursive: true });
    await fs.writeFile(
      path.join(workspaceRoot, 'src', 'calc.ts'),
      'export function add(a: number, b: number): number {\n  return a + b;\n}\n',
      'utf8'
    );

    running = await startUniEngineServer({
      host: '127.0.0.1',
      port: 0,
      workspaceRoot,
      productRoot,
      token,
      kernelsDbPath: ':memory:',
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

  it('ue unidit extract / bind / list / check --fail-on-stale / sync / bake workspace_file / detach', async () => {
    assert.equal(EMOJI_RE.test(buildUsage('ue')), false);

    const extRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['unidit', 'extract', 'src/calc.ts', '--symbol', 'add', '--to', 'md'])
    );
    assert.equal(extRes.code, 0, extRes.err);
    assert.match(extRes.out, /export function add/);
    assert.equal(EMOJI_RE.test(extRes.out), false);

    const bindRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap([
        'unidit',
        'bind',
        'src/calc.ts',
        '--symbol',
        'add',
        '--dst',
        'docs/api.md',
        '--mode',
        'slot',
        '--policy',
        'one-way-manual',
        '--json',
      ])
    );
    assert.equal(bindRes.code, 0, bindRes.err);
    const bindJson = JSON.parse(bindRes.out) as { binding: { id: string } };
    const bindingId = bindJson.binding.id;

    const listRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['unidit', 'list', '--dst', 'docs/api.md'])
    );
    assert.equal(listRes.code, 0, listRes.err);
    assert.match(listRes.out, new RegExp(bindingId));
    assert.equal(EMOJI_RE.test(listRes.out), false);

    const checkClean = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['unidit', 'check', '--dst', 'docs/api.md', '--fail-on-stale'])
    );
    assert.equal(checkClean.code, 0, checkClean.err);
    assert.equal(EMOJI_RE.test(checkClean.out), false);

    // 修改源文件语义 -> check --fail-on-stale 返回退出码 1
    await fs.writeFile(
      path.join(workspaceRoot, 'src', 'calc.ts'),
      'export function add(a: number, b: number): number {\n  return a + b + 1;\n}\n',
      'utf8'
    );

    const checkStale = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['unidit', 'check', '--dst', 'docs/api.md', '--fail-on-stale'])
    );
    assert.equal(checkStale.code, 1);
    assert.match(checkStale.out, /Stale=1/);
    assert.equal(EMOJI_RE.test(checkStale.out), false);

    const syncRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['unidit', 'sync', bindingId])
    );
    assert.equal(syncRes.code, 0, syncRes.err);
    assert.match(syncRes.out, /synced=1/);
    assert.equal(EMOJI_RE.test(syncRes.out), false);

    const bakeRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap([
        'bake',
        'docs/api.md',
        '--type',
        'workspace_file',
        '--out',
        'api-clean.md',
        '--json',
      ])
    );
    assert.equal(bakeRes.code, 0, bakeRes.err);
    const baked = JSON.parse(bakeRes.out) as { content: string; manifest: { strippedMarkersCount: number } };
    assert.equal(baked.content.includes('unidit:slot'), false);
    assert.equal(baked.manifest.strippedMarkersCount, 2);
    assert.match(baked.content, /a \+ b \+ 1/);

    const exportRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['unidit', 'export', '--dst', 'docs/api.md'])
    );
    assert.equal(exportRes.code, 0, exportRes.err);
    const exported = JSON.parse(exportRes.out) as { bindingCount: number };
    assert.equal(exported.bindingCount, 1);

    const detachRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['unidit', 'detach', bindingId])
    );
    assert.equal(detachRes.code, 0, detachRes.err);
    assert.match(detachRes.out, /status=detached/);
    assert.equal(EMOJI_RE.test(detachRes.out), false);

    // unidit shelf <stage|list|pin|clear|unpin|remove>
    const stage1 = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap([
        'unidit',
        'shelf',
        'stage',
        'code.function',
        'add()',
        '--rel-path',
        'src/calc.ts',
        '--json',
      ])
    );
    assert.equal(stage1.code, 0, stage1.err);
    const stage1Json = JSON.parse(stage1.out) as { item: { id: string; tier: string }; created: boolean };
    assert.equal(stage1Json.created, true);
    assert.equal(stage1Json.item.tier, 'current');
    const shelfId1 = stage1Json.item.id;

    const stage2 = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap([
        'unidit',
        'shelf',
        'stage',
        'unimap.node',
        'Pinned Concept',
        '--doc',
        'doc_cli',
        '--node',
        'n_cli',
        '--json',
      ])
    );
    assert.equal(stage2.code, 0, stage2.err);
    const shelfId2 = (JSON.parse(stage2.out) as { item: { id: string } }).item.id;

    const pinRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['unidit', 'shelf', 'pin', shelfId2])
    );
    assert.equal(pinRes.code, 0, pinRes.err);
    assert.match(pinRes.out, /tier=pinned/);
    assert.equal(EMOJI_RE.test(pinRes.out), false);

    const clearRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['unidit', 'shelf', 'clear', '--json'])
    );
    assert.equal(clearRes.code, 0, clearRes.err);
    const clearJson = JSON.parse(clearRes.out) as { removedCount: number; tier: string };
    assert.equal(clearJson.tier, 'current');
    assert.equal(clearJson.removedCount, 1);

    const listShelfRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['unidit', 'shelf', 'list', '--tier', 'all'])
    );
    assert.equal(listShelfRes.code, 0, listShelfRes.err);
    assert.match(listShelfRes.out, new RegExp(shelfId2));
    assert.equal(listShelfRes.out.includes(shelfId1), false);
    assert.equal(EMOJI_RE.test(listShelfRes.out), false);

    const unpinRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['unidit', 'shelf', 'unpin', shelfId2])
    );
    assert.equal(unpinRes.code, 0, unpinRes.err);
    assert.match(unpinRes.out, /tier=current/);

    const removeShelfRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['unidit', 'shelf', 'remove', shelfId2])
    );
    assert.equal(removeShelfRes.code, 0, removeShelfRes.err);
    assert.match(removeShelfRes.out, /removed=true/);
    assert.equal(EMOJI_RE.test(removeShelfRes.out), false);
  });

  it('ue unidit types <list|get|upsert|rm> [--json]', async () => {
    const listJsonRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['unidit', 'types', 'list', '--json'])
    );
    assert.equal(listJsonRes.code, 0, listJsonRes.err);
    const listed = JSON.parse(listJsonRes.out) as { types: Array<{ id: string; builtin?: boolean }> };
    assert.equal(listed.types.length, 4);
    assert.deepEqual(
      listed.types.map((t) => t.id).sort(),
      ['argument', 'concept', 'paper-note', 'task']
    );

    const listTableRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['unidit', 'types', 'list', '--query', '概念'])
    );
    assert.equal(listTableRes.code, 0, listTableRes.err);
    assert.match(listTableRes.out, /concept/);
    assert.equal(EMOJI_RE.test(listTableRes.out), false);

    const getRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['unidit', 'types', 'get', 'concept'])
    );
    assert.equal(getRes.code, 0, getRes.err);
    assert.match(getRes.out, /Type concept/);
    assert.match(getRes.out, /definition/);
    assert.equal(EMOJI_RE.test(getRes.out), false);

    const upsertRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap([
        'unidit',
        'types',
        'upsert',
        JSON.stringify({
          id: 'cli-custom',
          name: 'CLI自定义模板',
          slots: [{ role: 'summary', label: '摘要', multiplicity: '1' }],
        }),
        '--json',
      ])
    );
    assert.equal(upsertRes.code, 0, upsertRes.err);
    const upserted = JSON.parse(upsertRes.out) as { type: { id: string; name: string } };
    assert.equal(upserted.type.id, 'cli-custom');

    // 显式声明 sorry 槽位应失败
    const badSorryRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap([
        'unidit',
        'types',
        'upsert',
        JSON.stringify({
          id: 'bad-sorry',
          name: 'Bad',
          slots: [{ role: 'sorry', label: 'Sorry' }],
        }),
      ])
    );
    assert.equal(badSorryRes.code, 1);
    assert.match(badSorryRes.err, /sorry/i);

    // 与 UniDit 编辑器一致，删除后只有显式恢复才补回缺失的内置模板。
    await withEnv({ UNI_STATE_DIR: stateDir }, async () => {
      const rmBuiltin = await cap(['unidit', 'types', 'rm', 'concept', '--json']);
      assert.equal(rmBuiltin.code, 0, rmBuiltin.err);
      assert.deepEqual(JSON.parse(rmBuiltin.out), { ok: true, id: 'concept' });
      const missing = await cap(['unidit', 'types', 'get', 'concept']);
      assert.equal(missing.code, 1);
      assert.match(missing.err, /未找到类型模板: concept/);

      const reset = await cap(['rpc', 'unidit.types.resetBuiltins']);
      assert.equal(reset.code, 0, reset.err);
      assert.deepEqual(JSON.parse(reset.out).restored.map((type: { id: string }) => type.id), ['concept']);
      const restored = await cap(['unidit', 'types', 'get', 'concept', '--json']);
      assert.equal(JSON.parse(restored.out).type.builtin, true);
      const again = await cap(['rpc', 'unidit.types.resetBuiltins']);
      assert.deepEqual(JSON.parse(again.out).restored, []);
      const custom = await cap(['unidit', 'types', 'get', 'cli-custom', '--json']);
      assert.equal(JSON.parse(custom.out).type.name, 'CLI自定义模板');
    });

    // 删除自定义模板成功
    const rmCustomRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['unidit', 'types', 'rm', 'cli-custom', '--json'])
    );
    assert.equal(rmCustomRes.code, 0, rmCustomRes.err);
    const removed = JSON.parse(rmCustomRes.out) as { ok: boolean; id: string };
    assert.deepEqual(removed, { ok: true, id: 'cli-custom' });
  });
});
