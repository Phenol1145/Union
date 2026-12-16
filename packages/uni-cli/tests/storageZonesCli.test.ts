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

describe('ue CLI — storage zones 命令', () => {
  let stateDir = '';
  let materialsRoot = '';
  let workspaceRoot = '';
  let productRoot = '';
  let running: Awaited<ReturnType<typeof startUniEngineServer>> | null = null;
  const token = 'cli-storage-zones-token';

  before(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-storage-state-'));
    materialsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-storage-mat-'));
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-storage-ws-'));
    productRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-storage-prod-'));

    running = await startUniEngineServer({
      host: '127.0.0.1',
      port: 0,
      materialsRoot,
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
        materialsRoot,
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
    await fs.rm(materialsRoot, { recursive: true, force: true });
    await fs.rm(workspaceRoot, { recursive: true, force: true });
    await fs.rm(productRoot, { recursive: true, force: true });
  });

  it('ue storage zones list / ensure 支持空间过滤、JSON 输出与人类可读表格且零彩色 Emoji', async () => {
    assert.equal(EMOJI_RE.test(buildUsage('ue')), false);

    // 默认 list 表格输出
    const tableRes = await withEnv({ UNI_STATE_DIR: stateDir }, () => cap(['storage', 'zones']));
    assert.equal(tableRes.code, 0, tableRes.err);
    assert.match(tableRes.out, /Materials\s*:/);
    assert.match(tableRes.out, /Papers/);
    assert.match(tableRes.out, /UniMap/);
    assert.equal(EMOJI_RE.test(tableRes.out), false);

    // JSON 全量输出（8 + 11 + 11 = 30）
    const allJsonRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['storage', 'zones', 'list', '--json'])
    );
    assert.equal(allJsonRes.code, 0, allJsonRes.err);
    const allSnap = JSON.parse(allJsonRes.out) as {
      zones: Array<{ space: string; partitionBy: string; name: string; exists: boolean }>;
    };
    assert.equal(allSnap.zones.length, 30);
    assert.equal(allSnap.zones.every((z) => z.exists), true);

    // 按 materials 过滤（8 个类型目录）
    const matRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['storage', 'zones', 'list', '--space', 'materials', '--json'])
    );
    assert.equal(matRes.code, 0, matRes.err);
    const matSnap = JSON.parse(matRes.out) as {
      zones: Array<{ space: string; partitionBy: string; name: string }>;
    };
    assert.equal(matSnap.zones.length, 8);
    assert.equal(matSnap.zones.every((z) => z.space === 'materials' && z.partitionBy === 'type'), true);

    // 删除一个 Product 插件目录后用 ensure 补齐
    await fs.rm(path.join(productRoot, 'UniDesign'), { recursive: true, force: true });
    const ensureRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['storage', 'zones', 'ensure', '--space', 'product', '--json'])
    );
    assert.equal(ensureRes.code, 0, ensureRes.err);
    const prodSnap = JSON.parse(ensureRes.out) as {
      zones: Array<{ space: string; partitionBy: string; name: string; exists: boolean }>;
    };
    assert.equal(prodSnap.zones.length, 11);
    assert.equal(prodSnap.zones.every((z) => z.space === 'product' && z.partitionBy === 'plugin' && z.exists), true);

    // 非法 --space 返回非零退出码
    const badRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['storage', 'zones', 'list', '--space', 'unknown'])
    );
    assert.equal(badRes.code, 1);
    assert.match(badRes.err, /--space/);
  });
});
