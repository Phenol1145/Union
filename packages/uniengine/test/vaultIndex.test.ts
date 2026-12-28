import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  VIRTUAL_FOLDERS_FILE,
  importFolderAsVault,
  readVirtualFolders,
  scanVaultStructure,
} from '../dist/dataset/vaultIndex.js';
import { syncDatasetDbFiles } from '../dist/dataset/dbFiles.js';
import { CANONICAL_PLUGIN_ZONES } from '../dist/storage/zones.js';
import { KernelDatasetStore } from '../dist/dataset/store.js';
import { createEngineKernels } from '../dist/kernels/index.js';
import { startGatewayServer } from '../dist/gateway/server.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';
import { UniGateway } from '../dist/index.js';
import { GatewayRemoteClient } from '../../gateway-client/dist/index.js';

function umJson(name: string): string {
  return JSON.stringify({
    version: '1.0.0',
    app: 'Unimap',
    document: { id: `d-${name}`, name, root: { id: `r-${name}`, text: name, children: [] } },
  });
}

/** 造一个带目录/导图/数据集的 Vault 前置状态 */
async function seedVault(root: string): Promise<void> {
  await fs.mkdir(path.join(root, '项目', '子目录'), { recursive: true });
  await fs.mkdir(path.join(root, '资料'), { recursive: true });
  await fs.mkdir(path.join(root, '.git'), { recursive: true });
  await fs.mkdir(path.join(root, 'node_modules', 'x'), { recursive: true });
  await fs.writeFile(path.join(root, '总览.um'), umJson('总览'), 'utf8');
  await fs.writeFile(path.join(root, '项目', '架构.um'), umJson('架构'), 'utf8');
  await fs.writeFile(path.join(root, '.git', 'hidden.um'), umJson('隐藏'), 'utf8');
  await fs.mkdir(path.join(root, '.unimap', 'datasets', 'literature'), { recursive: true });
  await fs.writeFile(
    path.join(root, '.unimap', 'datasets', 'literature', 'papers.json'),
    JSON.stringify({ id: 'papers', name: 'Zotero 文献库', updatedAt: 1700000000000 }),
    'utf8'
  );
}

describe('vaultIndex：扫描与旧目录兼容', () => {
  let root = '';

  before(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'uniengine-vault-index-'));
    await seedVault(root);
  });

  after(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('scanVaultStructure：递归目录/导图/数据集，跳过隐藏与 node_modules，排除自身索引库', async () => {
    const entries = await scanVaultStructure(root, '测试库');
    const folders = entries.filter(e => e.kind === 'folder').map(e => e.path);
    const maps = entries.filter(e => e.kind === 'map').map(e => e.path);
    const dbs = entries.filter(e => e.kind === 'db');

    assert.deepEqual(folders.sort(), ['资料', '项目', '项目/子目录']);
    assert.deepEqual(maps.sort(), ['总览.um', '项目/架构.um']);
    assert.equal(dbs.length, 1);
    assert.equal(dbs[0]!.category, 'literature');
    assert.equal(dbs[0]!.path, 'unidataset://literature/papers');
    assert.equal(dbs[0]!.name, 'Zotero 文献库');
  });

  it('旧派生表和图只从目录退役，原件、按 ID 与指针引用、用户分组仍可用', async () => {
    const kernels = createEngineKernels({
      dbPath: path.join(root, '.unimap', 'kernels.db'), vaultRoot: root,
    });
    try {
      const store = new KernelDatasetStore(kernels);
      const table = { id: 'sort_table_old_vault', name: 'Old Vault', virtualFolder: '.sort',
        columns: [{ id: 'name', name: '名称' }], rows: [{ id: 'r1', cells: { name: '手工保留' } }] };
      const graph = { id: 'sort_graph_old_vault', name: 'Old Vault', virtualFolder: '.sort',
        nodes: [{ id: 'vault', label: 'Old Vault' }], edges: [] };
      const refs = [{ category: 'tables', id: table.id }, { category: 'graphs', id: graph.id }];
      const oldId = store.save('tables', table.id, table, { skipFileMirror: true }).pointerId;
      store.save('graphs', graph.id, graph, { skipFileMirror: true });
      store.upsertVirtualFolder({
        id: '.sort', name: '.sort', system: true, createdAt: 1, updatedAt: 1,
        items: [...refs, { category: 'tables', id: 'sort_table_user' }, { category: 'graphs', id: 'manual' }],
      });

      // Same name, same prefix, same generated ID without ownership, or arbitrary user membership are insufficient.
      const userTable = { id: 'sort_table_user', name: 'User', columns: [], rows: [] };
      const userGraph = { id: 'sort_graph_user', name: 'User', virtualFolder: '.sort', nodes: [], edges: [] };
      const manual = { id: 'manual', name: 'Old Vault', virtualFolder: '.sort', nodes: [], edges: [] };
      store.save('tables', userTable.id, userTable);
      store.save('graphs', userGraph.id, userGraph);
      store.save('graphs', manual.id, manual);
      const folder = store.createVirtualFolder('分组');
      // A user group may also contain the old generated index. It must not reappear
      // as a dangling ID, and writing the visible list back must preserve its stored link.
      store.upsertVirtualFolder({ ...folder, items: [refs[0]] });
      const visible = store.assignVirtualFolder(folder.id, 'tables', userTable.id);
      assert.deepEqual(visible[0].items, [{ category: 'tables', id: userTable.id }]);
      assert.deepEqual(store.listVirtualFolders(), visible);
      assert.deepEqual(visible.map(f => f.id), [folder.id]);
      assert.deepEqual(store.list('tables'), [userTable]);
      assert.deepEqual(store.list('graphs'), [manual, userGraph]);
      const entries = await scanVaultStructure(root, 'User', { datasetStore: store });
      assert.deepEqual(entries.filter(e => e.kind === 'db').map(e => e.path).sort(), [
        'unidataset://graphs/manual', 'unidataset://graphs/sort_graph_user',
        'unidataset://literature/papers', 'unidataset://tables/sort_table_user',
      ]);
      const mirrored = syncDatasetDbFiles(store);
      assert.equal(mirrored.tablesWritten, 1);
      assert.equal(mirrored.graphsWritten, 2);

      // A normal list → replace cycle must not delete hidden records or old pointer membership.
      store.replaceVirtualFolders(visible);
      assert.equal(store.getVirtualFolder('.sort')?.items.length, 4);
      assert.ok(kernels.pointer.resolve('unidataset://folder/.sort'));
      assert.equal(store.getPointerId('tables', table.id), oldId);
      assert.deepEqual(store.read('tables', table.id), table);
      assert.deepEqual(store.read('graphs', graph.id), graph);
      const remaining = store.removeFromVirtualFolder(folder.id, 'tables', userTable.id);
      assert.deepEqual(remaining[0].items, []);
      assert.deepEqual(store.getVirtualFolder(folder.id)?.items, [refs[0]]);
    } finally {
      kernels.dispose();
    }
  });

  it('虚拟文件夹名称相同或 ID 为 .sort 但未标记 system 时仍保留用户条目', async () => {
    const kernels = createEngineKernels({ dbPath: ':memory:', vaultRoot: root });
    try {
      const store = new KernelDatasetStore(kernels);
      const row = { id: 'sort_table_abc', name: 'abc', virtualFolder: '.sort', rows: [], columns: [] };
      store.save('tables', row.id, row, { skipFileMirror: true });
      store.upsertVirtualFolder({ id: '.sort', name: '收藏', system: false, createdAt: 1, updatedAt: 1,
        items: [{ category: 'tables', id: row.id }] });
      store.upsertVirtualFolder({ id: 'user', name: '.sort', createdAt: 2, updatedAt: 2, items: [] });
      assert.deepEqual(store.listVirtualFolders().map(f => [f.id, f.system]), [['.sort', false], ['user', false]]);
      assert.deepEqual(store.list('tables'), [row]);
    } finally {
      kernels.dispose();
    }
  });
});

describe('vaultIndex：文件夹导入为 Vault', () => {
  it('初始化元数据和根概览，统计扫描项，不创建派生库', async () => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'uniengine-import-folder-'));
    try {
      await fs.mkdir(path.join(folder, 'docs'), { recursive: true });
      await fs.writeFile(path.join(folder, 'notes.md'), '# hi', 'utf8');

      const result = await importFolderAsVault(folder, { name: '我的导入库' });
      assert.equal(result.vaultName, '我的导入库');
      assert.equal(result.createdRootMap, true);
      assert.equal(result.mapCount, 1);
      assert.equal('tableId' in result, false);
      assert.equal('graphId' in result, false);
      // folder(docs) + map(我的导入库.um) = 2 项
      assert.equal(result.indexedItems, 2);

      // .unimap/vault.json 已初始化；根概览导图已创建
      const meta = JSON.parse(
        await fs.readFile(path.join(folder, '.unimap/vault.json'), 'utf8')
      ) as { name: string };
      assert.equal(meta.name, '我的导入库');
      await fs.access(path.join(folder, '我的导入库.um'));

      assert.deepEqual((await readVirtualFolders(folder)).folders, []);
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });

  it('已有导图时不创建根概览且不覆盖既有文件', async () => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'uniengine-import-folder-2-'));
    try {
      await fs.writeFile(path.join(folder, '已有.um'), umJson('已有'), 'utf8');
      const result = await importFolderAsVault(folder, {});
      assert.equal(result.createdRootMap, false);
      assert.equal(result.mapCount, 1);
      assert.equal(result.indexedItems, 1);
      // 未额外创建 <basename>.um
      await assert.rejects(() => fs.access(path.join(folder, `${path.basename(folder)}.um`)));
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });

  it('createRootMap: false 跳过根导图创建', async () => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'uniengine-import-folder-3-'));
    try {
      const result = await importFolderAsVault(folder, { createRootMap: false });
      assert.equal(result.createdRootMap, false);
      assert.equal(result.mapCount, 0);
      assert.equal(result.indexedItems, 0);
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });

  it('路径不存在或非目录时抛出明确错误', async () => {
    await assert.rejects(() => importFolderAsVault('/nonexistent/definitely-missing'), /文件夹不存在/);
    const file = path.join(os.tmpdir(), `uniengine-import-file-${Date.now()}.txt`);
    await fs.writeFile(file, 'x', 'utf8');
    try {
      await assert.rejects(() => importFolderAsVault(file), /目标不是文件夹/);
    } finally {
      await fs.rm(file, { force: true });
    }
  });
});

describe('gateway：vault.importFolder / 虚拟文件夹 RPC / vault-switched 广播', () => {
  let gateway: InstanceType<typeof UniGateway> | null = null;
  let running: Awaited<ReturnType<typeof startGatewayServer>> | null = null;
  let client: GatewayRemoteClient | null = null;
  let baseVaultRoot = '';

  before(async () => {
    baseVaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uniengine-vf-gateway-'));
    const registryPath = path.join(baseVaultRoot, '.unimap-test-registry.json');
    gateway = await UniGateway.createDefault({ vaultRoot: baseVaultRoot, registryPath });
    mountThinClientNamespaces(gateway);
    running = await startGatewayServer({ gateway, port: 0 });
    client = new GatewayRemoteClient({
      serverUrl: `http://127.0.0.1:${running.port}`,
      client: 'vf-test',
    });
  });

  after(async () => {
    client?.dispose();
    await running?.dispose();
    await gateway?.dispose();
    await fs.rm(baseVaultRoot, { recursive: true, force: true });
  });

  it('挂载和读取目录不会写入 .sort 派生对象，两个系统表继续提供服务', async () => {
    const res = await client!.dataset.listVirtualFolders({});
    assert.equal(res.vaultName, path.basename(baseVaultRoot));
    assert.deepEqual(res.folders, []);
    assert.deepEqual(await client!.dataset.list({ category: 'tables' }), []);
    assert.deepEqual(await client!.dataset.list({ category: 'graphs' }), []);
    assert.equal(gateway!.services.kernels!.db.sqlQuery('SELECT id FROM datasets').length, 0);
    const sys = await client!.storage.systemTables.list();
    assert.deepEqual(sys.tables.map(t => t.id).sort(), ['vault_files', 'vault_plugin_mounts']);
  });

  it('createVirtualFolder 拒绝空名 / .sort / 重名；assign/remove 全生命周期', async () => {
    await assert.rejects(() => client!.dataset.createVirtualFolder({ name: '  ' }));
    await assert.rejects(
      () => client!.dataset.createVirtualFolder({ name: '.sort' }),
      (e: unknown) => e instanceof Error && /系统保留/.test(e.message)
    );

    const created = await client!.dataset.createVirtualFolder({ name: '精选' });
    assert.equal(created.folder.name, '精选');
    assert.ok(created.folder.id.startsWith('vf-'));
    assert.deepEqual(created.folder.items, []);

    await assert.rejects(
      () => client!.dataset.createVirtualFolder({ name: '精选' }),
      (e: unknown) => e instanceof Error && /已存在/.test(e.message)
    );

    // 准备一个用户数据集并放入虚拟文件夹
    await client!.dataset.save({ category: 'docs', id: 'doc1', data: { id: 'doc1', name: '文档一' } });
    const assigned = await client!.dataset.assignVirtualFolder({
      folderId: created.folder.id,
      category: 'docs',
      id: 'doc1',
    });
    const folder = assigned.folders.find(f => f.id === created.folder.id)!;
    assert.deepEqual(folder.items, [{ category: 'docs', id: 'doc1' }]);

    // 幂等：重复 assign 不重复添加
    const again = await client!.dataset.assignVirtualFolder({
      folderId: created.folder.id,
      category: 'docs',
      id: 'doc1',
    });
    assert.equal(again.folders.find(f => f.id === created.folder.id)!.items.length, 1);

    await assert.rejects(() =>
      client!.dataset.assignVirtualFolder({ folderId: 'missing', category: 'docs', id: 'doc1' })
    );

    const removed = await client!.dataset.removeFromVirtualFolder({
      folderId: created.folder.id,
      category: 'docs',
      id: 'doc1',
    });
    assert.deepEqual(removed.folders.find(f => f.id === created.folder.id)!.items, []);
  });

  it('旧 rebuildVaultIndex 明确返回废弃错误，不重写用户表或图', async () => {
    const rows = await client!.dataset.list({});
    await assert.rejects(() => client!.call('dataset', 'rebuildVaultIndex', {}),
      (e: any) => e.code === 'METHOD_NOT_FOUND' && /已废弃.*storage.systemTables.query/.test(e.message));
    assert.deepEqual(await client!.dataset.list({}), rows);
    const expected = [...CANONICAL_PLUGIN_ZONES.map(zone => zone.name),
      'UniTime', 'UniTime/plans', 'UniTime/issues', 'unidataset://docs/doc1'];
    const entries = await scanVaultStructure(baseVaultRoot, path.basename(baseVaultRoot), {
      datasetStore: new KernelDatasetStore(gateway!.services.kernels!),
    });
    assert.deepEqual(entries.map(row => row.path).sort(), expected.sort());

  });

  it('vault.importFolder：导入并切换活跃 Vault（含 WS vault-switched 广播）', async () => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'uniengine-import-rpc-'));
    try {
      await fs.mkdir(path.join(folder, 'research'), { recursive: true });
      await fs.writeFile(path.join(folder, 'research', '论文笔记.um'), umJson('论文笔记'), 'utf8');

      const events: Array<{ type: string; payload?: { root?: string | null } }> = [];
      const seen = new Promise<void>(resolve => {
        client!.onEvent(ev => {
          if (ev.type === 'vault-switched') {
            events.push(ev as never);
            resolve();
          }
        });
      });

      const imported = await client!.vault.importFolder({ path: folder, switchTo: true });
      assert.equal(imported.name, path.basename(folder));
      assert.equal(imported.switched, true);
      assert.equal(imported.createdRootMap, false); // 已有 .um
      assert.equal(imported.mapCount, 1);
      // folder(research) + map(research/论文笔记.um) = 2
      assert.equal(imported.indexedItems, 2);

      await Promise.race([seen, new Promise<void>(r => setTimeout(r, 3000))]);
      assert.ok(
        events.some(e => e.payload?.root && path.resolve(e.payload.root) === path.resolve(folder)),
        'importFolder 切换应广播 vault-switched'
      );

      // 网关活跃 Vault 已切换：listVirtualFolders 反映新库
      const vf = await client!.dataset.listVirtualFolders({});
      assert.equal(vf.vaultName, path.basename(folder));
      assert.deepEqual(vf.folders, []);
      assert.deepEqual(await client!.dataset.list({}), []);
      assert.equal('tableId' in imported || 'graphId' in imported, false);

      // switchTo: false 不切换
      const stayRoot = (await client!.vault.info()).root;
      const other = await fs.mkdtemp(path.join(os.tmpdir(), 'uniengine-import-noswitch-'));
      try {
        const noSwitch = await client!.vault.importFolder({ path: other, switchTo: false });
        assert.equal(noSwitch.switched, false);
        assert.equal(path.resolve((await client!.vault.info()).root), path.resolve(stayRoot));
      } finally {
        await fs.rm(other, { recursive: true, force: true });
      }

      // 非目录路径报错
      await assert.rejects(() => client!.vault.importFolder({ path: '/nonexistent/xyz' }));
    } finally {
      // 切回基础库避免影响后续用例
      await client!.vault.switchVault({ path: baseVaultRoot }).catch(() => {});
      await fs.rm(folder, { recursive: true, force: true });
    }
  });

  it('虚拟文件夹落盘于 DB Kernel + Pointer Kernel（不生成旧 virtual-folders.json 裂脑文件）', async () => {
    await fs.access(path.join(baseVaultRoot, '.unimap', 'kernels.db'));
    await assert.rejects(() => fs.access(path.join(baseVaultRoot, VIRTUAL_FOLDERS_FILE)), /ENOENT/);
    const sortNode = gateway!.services.kernels!.pointer.resolve('unidataset://folder/.sort');
    assert.ok(!sortNode);
  });
});
