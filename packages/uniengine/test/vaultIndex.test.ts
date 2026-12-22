import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  SORT_FOLDER_ID,
  VIRTUAL_FOLDERS_FILE,
  ensureVaultSortIndex,
  importFolderAsVault,
  readVirtualFolders,
  scanVaultStructure,
  sortGraphId,
  sortTableId,
  vaultSlug,
} from '../dist/dataset/vaultIndex.js';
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

describe('vaultIndex：slug 与 id 派生', () => {
  it('vaultSlug 保留中日韩与字母数字，折叠分隔符', () => {
    assert.equal(vaultSlug('My Vault'), 'my_vault');
    assert.equal(vaultSlug('知识库 2026'), '知识库_2026');
    assert.equal(vaultSlug('!!!'), 'vault');
  });

  it('sortTableId / sortGraphId 确定性派生', () => {
    assert.equal(sortTableId('My Vault'), 'sort_table_my_vault');
    assert.equal(sortGraphId('My Vault'), 'sort_graph_my_vault');
    assert.equal(sortTableId('知识库'), sortTableId('知识库'));
  });
});

describe('vaultIndex：扫描与 .sort 索引', () => {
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

  it('ensureVaultSortIndex：建立 .sort + 同名 TableDB + GraphDB 并互相链接', async () => {
    const result = await ensureVaultSortIndex(root, '测试库');
    assert.equal(result.vaultName, '测试库');
    assert.equal(result.tableId, sortTableId('测试库'));
    assert.equal(result.graphId, sortGraphId('测试库'));
    // folder(3) + map(2) + db(1) = 6 项
    assert.equal(result.indexedItems, 6);

    const { folders } = await readVirtualFolders(root);
    const sort = folders.find(f => f.id === SORT_FOLDER_ID);
    assert.ok(sort, '应存在 .sort 系统虚拟文件夹');
    assert.equal(sort!.system, true);
    assert.ok(sort!.items.some(it => it.category === 'tables' && it.id === result.tableId));
    assert.ok(sort!.items.some(it => it.category === 'graphs' && it.id === result.graphId));

    const kernels = createEngineKernels({
      dbPath: path.join(root, '.unimap', 'kernels.db'),
      vaultRoot: root,
    });
    try {
      const store = new KernelDatasetStore(kernels);
      const table = store.read('tables', result.tableId) as Record<string, any>;
      assert.ok(table, 'TableDB 应保存在 DB Kernel');
      assert.equal(table.name, '测试库');
      assert.equal(table.virtualFolder, '.sort');
      assert.deepEqual(
        table.columns.map((c: any) => c.name),
        ['名称', '类型', '路径', '分类', '更新时间']
      );
      assert.equal(table.rows.length, 6);
      const rowOf = (p: string) => table.rows.find((r: any) => r.cells.path === p);
      assert.equal(rowOf('项目')!.cells.kind, 'folder');
      assert.equal(rowOf('总览.um')!.cells.kind, 'map');
      assert.equal(rowOf('unidataset://literature/papers')!.cells.kind, 'db');
      assert.equal(rowOf('unidataset://literature/papers')!.cells.category, 'literature');

      const graph = store.read('graphs', result.graphId) as Record<string, any>;
      assert.ok(graph, 'GraphDB 应保存在 DB Kernel');
      assert.equal(graph.name, '测试库');
      assert.equal(graph.virtualFolder, '.sort');
      assert.deepEqual(
        graph.nodeTypes.map((t: any) => t.name).sort(),
        ['DB', 'Folder', 'Map', 'Vault']
      );
      const containsEdge = graph.edgeTypes.find((t: any) => t.id === 'contains');
      assert.equal(containsEdge.directed, true);
      // Vault 根节点 → 顶层条目；嵌套目录由父 Folder contains
      assert.equal(graph.nodes.length, 7);
      assert.equal(graph.edges.length, 6);
      const edgeToProject = graph.edges.find((e: any) => e.to === 'folder:项目');
      assert.equal(edgeToProject.from, 'vault');
      const edgeToNested = graph.edges.find((e: any) => e.to === 'folder:项目/子目录');
      assert.equal(edgeToNested.from, 'folder:项目');

      // Pointer Kernel 对齐：.sort 虚拟文件夹 compose 包含同名 TableDB + GraphDB
      const decomp = kernels.pointer.decompose('unidataset://folder/.sort');
      assert.equal(decomp.root.kind, 'dataset.folder');
      assert.equal(decomp.members.length, 2);
    } finally {
      kernels.dispose();
    }
  });

  it('routine ensure 不覆盖用户编辑行，rebuild 全量重建', async () => {
    const first = await ensureVaultSortIndex(root, '测试库');
    const kernels = createEngineKernels({
      dbPath: path.join(root, '.unimap', 'kernels.db'),
      vaultRoot: root,
    });
    try {
      const store = new KernelDatasetStore(kernels);
      const edited = store.read('tables', first.tableId) as Record<string, any>;
      edited.rows[0].cells.name = '用户改过的行';
      edited.rows = edited.rows.slice(0, 1);
      store.save('tables', first.tableId, edited);

      // routine ensure：记录存在 → 不重建（用户编辑保留）
      await ensureVaultSortIndex(root, '测试库', { datasetStore: store });
      const afterEnsure = store.read('tables', first.tableId) as Record<string, any>;
      assert.equal(afterEnsure.rows.length, 1);
      assert.equal(afterEnsure.rows[0].cells.name, '用户改过的行');

      // rebuild：全量重建行数据
      const rebuilt = await ensureVaultSortIndex(root, '测试库', { rebuild: true, datasetStore: store });
      assert.equal(rebuilt.indexedItems, 6);
      const afterRebuild = store.read('tables', first.tableId) as Record<string, any>;
      assert.equal(afterRebuild.rows.length, 6);
    } finally {
      kernels.dispose();
    }
  });
});

describe('vaultIndex：文件夹导入为 Vault', () => {
  it('初始化元数据 / 创建根概览导图 / rebuild 索引', async () => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'uniengine-import-folder-'));
    try {
      await fs.mkdir(path.join(folder, 'docs'), { recursive: true });
      await fs.writeFile(path.join(folder, 'notes.md'), '# hi', 'utf8');

      const result = await importFolderAsVault(folder, { name: '我的导入库' });
      assert.equal(result.vaultName, '我的导入库');
      assert.equal(result.createdRootMap, true);
      assert.equal(result.mapCount, 1);
      assert.ok(result.tableId.startsWith('sort_table_'));
      assert.ok(result.graphId.startsWith('sort_graph_'));
      // folder(docs) + map(我的导入库.um) = 2 项
      assert.equal(result.indexedItems, 2);

      // .unimap/vault.json 已初始化；根概览导图已创建
      const meta = JSON.parse(
        await fs.readFile(path.join(folder, '.unimap/vault.json'), 'utf8')
      ) as { name: string };
      assert.equal(meta.name, '我的导入库');
      await fs.access(path.join(folder, '我的导入库.um'));

      // .sort 链接就绪
      const { folders } = await readVirtualFolders(folder);
      const sort = folders.find(f => f.id === SORT_FOLDER_ID)!;
      assert.equal(sort.items.length, 2);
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

  it('dataset.listVirtualFolders 自动确保 .sort 与同名 TableDB + GraphDB', async () => {
    const res = await client!.dataset.listVirtualFolders({});
    assert.equal(res.vaultName, path.basename(baseVaultRoot));
    const sort = res.folders.find(f => f.id === SORT_FOLDER_ID);
    assert.ok(sort, '.sort 应已自动建立');
    assert.equal(sort!.system, true);
    assert.equal(sort!.items.length, 2);
    assert.ok(sort!.items.some(it => it.category === 'tables'));
    assert.ok(sort!.items.some(it => it.category === 'graphs'));

    // 同名 TableDB / GraphDB 均落盘且归属 .sort
    const tables = (await client!.dataset.list({ category: 'tables' })) as Array<Record<string, any>>;
    const sortTable = tables.find(t => t.id === sort!.items.find(i => i.category === 'tables')!.id);
    assert.ok(sortTable, '同名 TableDB 应存在');
    assert.equal(sortTable!.name, res.vaultName);
    assert.equal(sortTable!.virtualFolder, '.sort');
    const graphs = (await client!.dataset.list({ category: 'graphs' })) as Array<Record<string, any>>;
    const sortGraph = graphs.find(g => g.id === sort!.items.find(i => i.category === 'graphs')!.id);
    assert.equal(sortGraph!.virtualFolder, '.sort');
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

  it('rebuildVaultIndex 返回同名索引库与条目数', async () => {
    await client!.dataset.save({ category: 'docs', id: 'doc1', data: { id: 'doc1', name: '文档一' } });
    const res = await client!.dataset.rebuildVaultIndex({});
    assert.equal(res.vaultName, path.basename(baseVaultRoot));
    assert.ok(res.tableId.startsWith('sort_table_'));
    assert.ok(res.graphId.startsWith('sort_graph_'));
    const expected = [...CANONICAL_PLUGIN_ZONES.map(zone => zone.name),
      'UniTime', 'UniTime/plans', 'UniTime/issues', 'unidataset://docs/doc1'];
    const entries = await scanVaultStructure(baseVaultRoot, res.vaultName, {
      datasetStore: new KernelDatasetStore(gateway!.services.kernels!),
    });
    assert.deepEqual(entries.map(row => row.path).sort(), expected.sort());
    assert.equal(res.indexedItems, expected.length);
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
    assert.ok(sortNode && sortNode.kind === 'dataset.folder');
  });
});
