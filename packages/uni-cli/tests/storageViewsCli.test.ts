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

describe('ue CLI — storage views & storage meta 命令与 GatewayRemoteClient', () => {
  let stateDir = '';
  let materialsRoot = '';
  let workspaceRoot = '';
  let productRoot = '';
  let running: Awaited<ReturnType<typeof startUniEngineServer>> | null = null;
  const token = 'cli-storage-views-token';

  before(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-sviews-state-'));
    materialsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-sviews-mat-'));
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-sviews-ws-'));
    productRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-sviews-prod-'));

    await fs.mkdir(path.join(workspaceRoot, 'UniMap'), { recursive: true });
    await fs.writeFile(path.join(workspaceRoot, 'UniMap', 'notes.um'), 'root\n', 'utf8');
    await fs.mkdir(path.join(materialsRoot, 'Papers'), { recursive: true });
    await fs.writeFile(path.join(materialsRoot, 'Papers', 'paper-a.pdf'), 'pdf', 'utf8');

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

  it('1. ue storage views list/upsert/query/rm 全流程且零彩色 Emoji', async () => {
    assert.equal(EMOJI_RE.test(buildUsage('ue')), false);

    // list 表格 + JSON
    const listTable = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['storage', 'views', 'list'])
    );
    assert.equal(listTable.code, 0, listTable.err);
    assert.match(listTable.out, /all-files/);
    assert.match(listTable.out, /mindmaps-base/);
    assert.equal(EMOJI_RE.test(listTable.out), false);

    const listJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['storage', 'views', 'list', '--json'])
    );
    assert.equal(listJson.code, 0, listJson.err);
    const parsedList = JSON.parse(listJson.out) as { views: Array<{ id: string }> };
    assert.equal(parsedList.views.length, 5);

    // upsert 自定义视图
    const upsertRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap([
        'storage',
        'views',
        'upsert',
        '--id',
        'my-maps',
        '--name',
        '我的导图',
        '--spaces',
        'workspace',
        '--exts',
        '.um',
        '--layout',
        'table',
        '--json',
      ])
    );
    assert.equal(upsertRes.code, 0, upsertRes.err);
    const created = JSON.parse(upsertRes.out) as { view: { id: string; name: string } };
    assert.equal(created.view.id, 'my-maps');
    assert.equal(created.view.name, '我的导图');

    // query 自定义视图
    const queryRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['storage', 'views', 'query', 'my-maps', '--json'])
    );
    assert.equal(queryRes.code, 0, queryRes.err);
    const qData = JSON.parse(queryRes.out) as {
      total: number;
      items: Array<{ physicalId: string }>;
    };
    assert.equal(qData.total, 1);
    assert.equal(qData.items[0].physicalId, 'workspace://UniMap/notes.um');

    // rm 拒绝删除内置视图
    const rmBuiltin = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['storage', 'views', 'rm', 'all-files'])
    );
    assert.equal(rmBuiltin.code, 1);
    assert.match(rmBuiltin.err, /内置视图/);

    // rm 删除自定义视图
    const rmCustom = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['storage', 'views', 'rm', 'my-maps', '--json'])
    );
    assert.equal(rmCustom.code, 0, rmCustom.err);
    assert.equal(JSON.parse(rmCustom.out).ok, true);
  });

  it('2. ue storage meta set/get/keys/rm 支持文件与文件夹属性及 GatewayRemoteClient 贯通', async () => {
    const filePid = 'workspace://UniMap/notes.um';
    const folderPid = 'materials://Papers';

    // set 文件元数据
    const setFile = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap([
        'storage',
        'meta',
        'set',
        filePid,
        '--note',
        '核心导图备注',
        '--status',
        'active',
        '--rating',
        '5',
        '--tags',
        'core,um',
        '--prop',
        'owner=alice',
        '--json',
      ])
    );
    assert.equal(setFile.code, 0, setFile.err);
    assert.equal(EMOJI_RE.test(setFile.out), false);

    // 增量追加 --prop 不覆盖已有 owner
    const setFile2 = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['storage', 'meta', 'set', filePid, '--prop', 'priority=1', '--json'])
    );
    assert.equal(setFile2.code, 0, setFile2.err);

    // set 文件夹元数据
    const setFolder = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap([
        'storage',
        'meta',
        'set',
        folderPid,
        '--kind',
        'folder',
        '--note',
        '论文原料文件夹',
        '--prop',
        'domain=AI',
        '--json',
      ])
    );
    assert.equal(setFolder.code, 0, setFolder.err);

    // get 文件元数据
    const getFile = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['storage', 'meta', 'get', filePid, '--json'])
    );
    assert.equal(getFile.code, 0, getFile.err);
    const fileMeta = JSON.parse(getFile.out).meta as {
      note: string;
      rating: number;
      status: string;
      tags: string[];
      properties: Record<string, unknown>;
    };
    assert.equal(fileMeta.note, '核心导图备注');
    assert.equal(fileMeta.rating, 5);
    assert.equal(fileMeta.status, 'active');
    assert.deepEqual(fileMeta.tags, ['core', 'um']);
    assert.deepEqual(fileMeta.properties, { owner: 'alice', priority: 1 });

    // keys 列出所有键
    const keysRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['storage', 'meta', 'keys', '--json'])
    );
    assert.equal(keysRes.code, 0, keysRes.err);
    assert.deepEqual(JSON.parse(keysRes.out).keys, ['domain', 'owner', 'priority']);

    // 使用 GatewayRemoteClient 端到端验证 storage.views & storage.meta
    const remote = new GatewayRemoteClient({
      serverUrl: `http://127.0.0.1:${running!.port}`,
      token,
    });
    const remoteKeys = await remote.storage.meta.listKeys();
    assert.deepEqual(remoteKeys.keys, ['domain', 'owner', 'priority']);

    const remoteQuery = await remote.storage.views.query({
      view: {
        id: 'adhoc-prop',
        name: '属性查询',
        source: { spaces: ['materials', 'workspace'] },
        filter: { properties: [{ key: 'domain', op: 'eq', value: 'AI' }] },
        layout: 'table',
      },
    });
    assert.equal(remoteQuery.total, 1);
    assert.equal(remoteQuery.items[0].physicalId, folderPid);
    assert.equal(remoteQuery.items[0].kind, 'folder');

    // rm 清除文件夹元数据
    const rmFolder = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['storage', 'meta', 'rm', folderPid, '--json'])
    );
    assert.equal(rmFolder.code, 0, rmFolder.err);
    assert.equal(JSON.parse(rmFolder.out).ok, true);

    const afterKeys = await remote.storage.meta.listKeys();
    assert.deepEqual(afterKeys.keys, ['owner', 'priority']);
  });
});
