import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { startUniEngineServer } from '@uni/uniengine/gateway/server';
import { GatewayRemoteClient } from '@uni/gateway-client';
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

async function withEnv<T>(
  patch: Record<string, string | undefined>,
  fn: () => Promise<T>
): Promise<T> {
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

describe('ue CLI — storage mounts 命令与 GatewayRemoteClient.storage.mounts', () => {
  let stateDir = '';
  let materialsRoot = '';
  let workspaceRoot = '';
  let productRoot = '';
  let externalDir = '';
  let externalFile = '';
  let running: Awaited<ReturnType<typeof startUniEngineServer>> | null = null;
  const token = 'cli-storage-mounts-token';

  before(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-smounts-state-'));
    materialsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-smounts-mat-'));
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-smounts-ws-'));
    productRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-smounts-prod-'));
    externalDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-smounts-ext-'));
    externalFile = path.join(externalDir, 'mounted-brief.pdf');
    await fs.writeFile(externalFile, '%PDF-1.4 external', 'utf8');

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
    await fs.rm(externalDir, { recursive: true, force: true });
  });

  it('ue storage mounts list/add/rm 与 GatewayRemoteClient 全流程且零彩色 Emoji', async () => {
    assert.equal(EMOJI_RE.test(buildUsage('ue')), false);
    assert.match(buildUsage('ue'), /storage mounts/);

    // 1. 默认 list 含 3 个内置挂载
    const listInit = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['storage', 'mounts', 'list', '--json'])
    );
    assert.equal(listInit.code, 0, listInit.err);
    const parsedInit = JSON.parse(listInit.out) as { mounts: Array<{ id: string; builtin?: boolean }> };
    assert.equal(parsedInit.mounts.length, 3);
    assert.equal(parsedInit.mounts.every((m) => m.builtin === true), true);

    // 2. add 外部物理目录到 materials (zone=papers)
    const addRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap([
        'storage',
        'mounts',
        'add',
        externalDir,
        '--role',
        'materials',
        '--zone',
        'papers',
        '--label',
        'External Briefs',
        '--json',
      ])
    );
    assert.equal(addRes.code, 0, addRes.err);
    assert.equal(EMOJI_RE.test(addRes.out), false);
    const { mount } = JSON.parse(addRes.out) as {
      mount: { id: string; role: string; zoneSlug?: string; label?: string; absPath: string };
    };
    assert.equal(mount.role, 'materials');
    assert.equal(mount.zoneSlug, 'papers');
    assert.equal(mount.label, 'External Briefs');

    // 3. 表格输出无彩色 Emoji
    const tableRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['storage', 'mounts', 'list'])
    );
    assert.equal(tableRes.code, 0, tableRes.err);
    assert.match(tableRes.out, /External Briefs/);
    assert.equal(EMOJI_RE.test(tableRes.out), false);

    // 4. GatewayRemoteClient.storage.mounts & storage.views.query 贯通
    const remote = new GatewayRemoteClient({
      serverUrl: `http://127.0.0.1:${running!.port}`,
      token,
    });
    const remoteList = await remote.storage.mounts.list({ role: 'materials' });
    assert.equal(remoteList.mounts.length, 2);

    const viewRes = await remote.storage.views.query({ viewId: 'all-files' });
    const expectedPid = `materials://mount/${mount.id}/mounted-brief.pdf`;
    const matched = viewRes.items.find((i) => i.physicalId === expectedPid);
    assert.ok(matched, `期望视图聚合外部挂载文件 ${expectedPid}`);
    assert.equal(matched.mountId, mount.id);
    assert.equal(matched.zoneSlug, 'papers');

    // 5. rm 仅移除声明，磁盘文件完好
    const rmRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['storage', 'mounts', 'rm', mount.id, '--json'])
    );
    assert.equal(rmRes.code, 0, rmRes.err);
    assert.deepEqual(JSON.parse(rmRes.out), { ok: true, id: mount.id });
    assert.equal(await fs.readFile(externalFile, 'utf8'), '%PDF-1.4 external');
  });
});
