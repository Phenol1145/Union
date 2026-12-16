import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DbKernel,
  createEngineKernels,
} from '../dist/kernels/index.js';
import {
  KernelDatasetStore,
  USTD_KIND,
  USGD_KIND,
  syncDatasetDbFiles,
} from '../dist/dataset/index.js';
import {
  StorageMountsStore,
  VAULT_FILES_FILE_PATH,
  VAULT_FILES_READONLY_COLUMNS,
  VAULT_PLUGIN_MOUNTS_FILE_PATH,
  VAULT_PLUGIN_MOUNTS_READONLY_COLUMNS,
  ensureAllZones,
} from '../dist/storage/index.js';
import { UniGateway, UniGatewayClient } from '../dist/gateway/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';

const EMOJI_RE = /\p{Extended_Pictographic}/u;

async function makeTempBase(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

describe('Split .ustd/.usgd DB Files & System Read-Only+Append Tables', () => {
  it('1. StorageMountsStore: idempotent owner_plugin migration & mount meta persistence', async () => {
    const base = await makeTempBase('unistorage-mounts-owner-');
    const extDir = path.join(base, 'PapersMount');
    await fs.mkdir(extDir, { recursive: true });
    const db = new DbKernel({ path: ':memory:' });
    try {
      // Simulate legacy storage_mounts table without owner_plugin / enabled / meta_json
      db.sqlExec(`
        CREATE TABLE storage_mounts (
          id TEXT PRIMARY KEY,
          abs_path TEXT NOT NULL,
          role TEXT NOT NULL,
          zone_slug TEXT,
          label TEXT,
          read_only INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE(abs_path, role)
        )
      `);

      const store = new StorageMountsStore(db);
      const created = store.upsertMount({
        absPath: extDir,
        role: 'materials',
        ownerPlugin: 'unipapers',
        label: 'Papers Archive',
      });
      assert.equal(created.ownerPlugin, 'unipapers');
      assert.equal(created.enabled, true);

      const updated = store.updateMount({
        id: created.id,
        ownerPlugin: 'unimap',
        label: 'MindMap Assets',
      });
      assert.equal(updated.id, created.id);
      assert.equal(updated.ownerPlugin, 'unimap');
      assert.equal(updated.label, 'MindMap Assets');

      const meta = store.patchMountMetaField(created.id, 'tags', ['core', 'synced']);
      assert.deepEqual(meta.tags, ['core', 'synced']);
      const meta2 = store.patchMountMetaField(created.id, 'note', 'Primary plugin folder');
      assert.equal(meta2.note, 'Primary plugin folder');
      const meta3 = store.patchMountMetaField(created.id, 'prop.priority', 'high');
      assert.equal(meta3.properties.priority, 'high');
    } finally {
      db.close();
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('2. .ustd & .usgd mirror write, update, delete, and syncDatasetDbFiles round-trip', async () => {
    const base = await makeTempBase('unistorage-ustd-usgd-');
    const kernels = createEngineKernels({
      vaultRoot: base,
      dbPath: ':memory:',
    });
    try {
      const store = new KernelDatasetStore(kernels);

      // Save TableDB -> creates UniMaterials/tables/<id>.ustd
      const savedTable = store.save('tables', 'experiments', {
        name: 'Experiments Table',
        columns: ['id', 'score'],
        rows: [{ id: 'r1', score: 95 }],
      });
      assert.equal(savedTable.filePath, 'UniMaterials/tables/experiments.ustd');

      const ustdAbs = path.join(base, 'UniMaterials/tables/experiments.ustd');
      const ustdDoc = JSON.parse(await fs.readFile(ustdAbs, 'utf8'));
      assert.equal(ustdDoc.kind, USTD_KIND);
      assert.equal(ustdDoc.version, 1);
      assert.equal(ustdDoc.id, 'experiments');
      assert.equal(ustdDoc.category, 'tables');
      assert.equal(ustdDoc.accessMode, 'read-write');
      assert.equal(ustdDoc.data.rows[0].score, 95);

      // Update TableDB -> updates .ustd on disk
      store.save('tables', 'experiments', {
        name: 'Experiments Table v2',
        columns: ['id', 'score'],
        rows: [{ id: 'r1', score: 99 }],
      });
      const ustdDoc2 = JSON.parse(await fs.readFile(ustdAbs, 'utf8'));
      assert.equal(ustdDoc2.name, 'Experiments Table v2');
      assert.equal(ustdDoc2.data.rows[0].score, 99);

      // Save GraphDB -> creates UniMaterials/graphs/<id>.usgd
      const savedGraph = store.save('graphs', 'knowledge_graph', {
        name: 'Knowledge Graph',
        nodes: [{ id: 'n1', label: 'Node 1' }],
        edges: [],
      });
      assert.equal(savedGraph.filePath, 'UniMaterials/graphs/knowledge_graph.usgd');

      const usgdAbs = path.join(base, 'UniMaterials/graphs/knowledge_graph.usgd');
      const usgdDoc = JSON.parse(await fs.readFile(usgdAbs, 'utf8'));
      assert.equal(usgdDoc.kind, USGD_KIND);
      assert.equal(usgdDoc.version, 1);
      assert.equal(usgdDoc.id, 'knowledge_graph');
      assert.equal(usgdDoc.category, 'graphs');

      // Externally drop a new .ustd, a new .usgd, and a _system_*.ustd (which must be skipped)
      const extTablePath = path.join(base, 'UniMaterials/tables/external_tbl.ustd');
      await fs.writeFile(
        extTablePath,
        JSON.stringify({
          kind: USTD_KIND,
          version: 1,
          id: 'external_tbl',
          name: 'External Table',
          category: 'tables',
          data: { name: 'External Table', rows: [{ k: 'v' }] },
          updatedAt: Date.now() + 1000,
        }),
        'utf8'
      );
      const extGraphPath = path.join(base, 'UniMaterials/graphs/external_grp.usgd');
      await fs.writeFile(
        extGraphPath,
        JSON.stringify({
          kind: USGD_KIND,
          version: 1,
          id: 'external_grp',
          name: 'External Graph',
          category: 'graphs',
          data: { name: 'External Graph', nodes: [{ id: 'ext1' }] },
          updatedAt: Date.now() + 1000,
        }),
        'utf8'
      );
      const sysSnapPath = path.join(base, 'UniMaterials/tables/_system_vault_files.ustd');
      await fs.writeFile(
        sysSnapPath,
        JSON.stringify({
          kind: USTD_KIND,
          version: 1,
          id: 'vault_files',
          name: 'System Table Snapshot',
          category: 'tables',
          systemTable: true,
          data: { rows: [] },
          updatedAt: Date.now() + 2000,
        }),
        'utf8'
      );

      const syncRes = syncDatasetDbFiles(store, base);
      assert.equal(syncRes.imported, 2);
      assert.equal(syncRes.tablesWritten, 2);
      assert.equal(syncRes.graphsWritten, 2);
      assert.equal(syncRes.files.includes('UniMaterials/tables/external_tbl.ustd'), true);
      assert.equal(syncRes.files.includes('UniMaterials/graphs/external_grp.usgd'), true);
      assert.equal(store.exists('tables', 'external_tbl'), true);
      assert.equal(store.exists('graphs', 'external_grp'), true);
      assert.equal(store.exists('tables', 'vault_files'), false);

      // Delete removes .ustd and .usgd files on disk
      const delTable = store.delete('tables', 'experiments');
      assert.equal(delTable.deleted, true);
      await assert.rejects(() => fs.access(ustdAbs));

      const delGraph = store.delete('graphs', 'knowledge_graph');
      assert.equal(delGraph.deleted, true);
      await assert.rejects(() => fs.access(usgdAbs));
    } finally {
      kernels.db.close();
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('3. Gateway RPCs: storage.mounts.add(ownerPlugin), dataset.syncFiles, storage.systemTables.{list,query,patchRow}', async () => {
    const base = await makeTempBase('unistorage-gateway-systables-');
    const materialsRoot = path.join(base, 'Materials');
    const workspaceRoot = path.join(base, 'Workspace');
    const productRoot = path.join(base, 'Product');
    const pluginMountDir = path.join(base, 'UniPapersDir');
    await fs.mkdir(materialsRoot, { recursive: true });
    await fs.mkdir(workspaceRoot, { recursive: true });
    await fs.mkdir(productRoot, { recursive: true });
    await fs.mkdir(pluginMountDir, { recursive: true });
    ensureAllZones({ materialsRoot, workspaceRoot, productRoot });

    // Create sample files in workspace and external mount
    await fs.writeFile(path.join(workspaceRoot, 'notes.md'), '# Research Notes\n', 'utf8');
    await fs.writeFile(path.join(pluginMountDir, 'paper-01.pdf'), '%PDF-1.4 sample', 'utf8');

    const gateway = await UniGateway.createDefault({
      vaultRoot: workspaceRoot,
      materialsRoot,
      productRoot,
      kernelsDbPath: ':memory:',
      registryPath: path.join(base, '.reg.json'),
    });
    mountThinClientNamespaces(gateway);
    const client = UniGatewayClient.direct(gateway);

    try {
      // 3a. storage.mounts.add with ownerPlugin
      const addRes = await client.storage.mounts.add({
        absPath: pluginMountDir,
        role: 'materials',
        ownerPlugin: 'unipapers',
        label: 'UniPapers Library',
      });
      assert.equal(addRes.mount.ownerPlugin, 'unipapers');
      assert.equal(addRes.mount.label, 'UniPapers Library');

      // 3b. Register a custom appendable field in storage.schema
      await client.storage.schema.upsertField({
        key: 'prop.priority',
        label: 'Priority',
        valueType: 'select',
        options: ['low', 'medium', 'high'],
      });

      // 3c. storage.systemTables.list
      const listRes = await client.storage.systemTables.list();
      assert.equal(listRes.tables.length, 2);
      const mountsDesc = listRes.tables.find((t) => t.id === 'vault_plugin_mounts');
      const filesDesc = listRes.tables.find((t) => t.id === 'vault_files');
      assert.ok(mountsDesc);
      assert.ok(filesDesc);
      assert.equal(mountsDesc.accessMode, 'read-only-append');
      assert.equal(filesDesc.accessMode, 'read-only-append');
      assert.deepEqual(mountsDesc.readOnlyColumns, [...VAULT_PLUGIN_MOUNTS_READONLY_COLUMNS]);
      assert.deepEqual(filesDesc.readOnlyColumns, [...VAULT_FILES_READONLY_COLUMNS]);
      assert.equal(mountsDesc.appendableColumns.includes('tags'), true);
      assert.equal(mountsDesc.appendableColumns.includes('note'), true);
      assert.equal(mountsDesc.appendableColumns.includes('prop.priority'), true);
      assert.equal(filesDesc.appendableColumns.includes('tags'), true);
      assert.equal(filesDesc.appendableColumns.includes('note'), true);
      assert.equal(filesDesc.appendableColumns.includes('rating'), true);
      assert.equal(filesDesc.appendableColumns.includes('status'), true);
      assert.equal(filesDesc.appendableColumns.includes('prop.priority'), true);
      assert.equal(mountsDesc.filePath, VAULT_PLUGIN_MOUNTS_FILE_PATH);
      assert.equal(filesDesc.filePath, VAULT_FILES_FILE_PATH);
      assert.equal(EMOJI_RE.test(mountsDesc.name), false);
      assert.equal(EMOJI_RE.test(mountsDesc.description), false);
      assert.equal(EMOJI_RE.test(filesDesc.name), false);
      assert.equal(EMOJI_RE.test(filesDesc.description), false);

      // 3d. Query vault_plugin_mounts & verify .ustd snapshot export
      const mountsQuery = await client.storage.systemTables.query({
        tableId: 'vault_plugin_mounts',
        syncFile: true,
      });
      assert.equal(mountsQuery.accessMode, 'read-only-append');
      assert.equal(mountsQuery.total >= 4, true);
      const customMountRow = mountsQuery.rows.find((r) => r.mountId === addRes.mount.id);
      assert.ok(customMountRow);
      assert.equal(customMountRow.ownerPlugin, 'unipapers');
      assert.equal(customMountRow.role, 'materials');
      assert.equal(customMountRow.enabled, true);

      const mountsUstdAbs = path.join(workspaceRoot, VAULT_PLUGIN_MOUNTS_FILE_PATH);
      const mountsUstd = JSON.parse(await fs.readFile(mountsUstdAbs, 'utf8'));
      assert.equal(mountsUstd.kind, USTD_KIND);
      assert.equal(mountsUstd.systemTable, true);
      assert.equal(mountsUstd.accessMode, 'read-only-append');

      // 3e. Reject read-only column patch on vault_plugin_mounts
      await assert.rejects(
        () =>
          client.storage.systemTables.patchRow({
            tableId: 'vault_plugin_mounts',
            rowKey: addRes.mount.id,
            field: 'ownerPlugin',
            value: 'hacked',
          }),
        /READ_ONLY_FIELD/
      );

      // 3f. Persist appendable columns on vault_plugin_mounts
      const patchMountTag = await client.storage.systemTables.patchRow({
        tableId: 'vault_plugin_mounts',
        rowKey: addRes.mount.id,
        field: 'tags',
        value: ['papers', 'important'],
      });
      assert.equal(patchMountTag.ok, true);
      assert.deepEqual(patchMountTag.row?.tags, ['papers', 'important']);

      const patchMountProp = await client.storage.systemTables.patchRow({
        tableId: 'vault_plugin_mounts',
        rowKey: addRes.mount.id,
        field: 'prop.priority',
        value: 'high',
      });
      assert.equal(patchMountProp.row?.['prop.priority'], 'high');

      // 3g. Query vault_files & verify .ustd snapshot export + search + pagination
      const filesQuery = await client.storage.systemTables.query({
        tableId: 'vault_files',
        search: 'notes.md',
        syncFile: true,
      });
      assert.equal(filesQuery.accessMode, 'read-only-append');
      assert.equal(filesQuery.total >= 1, true);
      const notesRow = filesQuery.rows.find((r) => r.name === 'notes.md');
      assert.ok(notesRow);
      assert.equal(notesRow.space, 'workspace');
      assert.equal(notesRow.kind, 'file');
      const notesPhysicalId = String(notesRow.physicalId);

      const filesUstdAbs = path.join(workspaceRoot, VAULT_FILES_FILE_PATH);
      const filesUstd = JSON.parse(await fs.readFile(filesUstdAbs, 'utf8'));
      assert.equal(filesUstd.kind, USTD_KIND);
      assert.equal(filesUstd.systemTable, true);
      assert.equal(filesUstd.accessMode, 'read-only-append');

      // 3h. Reject read-only column patch on vault_files
      await assert.rejects(
        () =>
          client.storage.systemTables.patchRow({
            tableId: 'vault_files',
            rowKey: notesPhysicalId,
            field: 'absPath',
            value: '/tmp/evil',
          }),
        /READ_ONLY_FIELD/
      );

      // 3i. Persist appendable columns on vault_files
      const patchFileNote = await client.storage.systemTables.patchRow({
        tableId: 'vault_files',
        rowKey: notesPhysicalId,
        field: 'note',
        value: 'Reviewed chapter 1',
      });
      assert.equal(patchFileNote.ok, true);
      assert.equal(patchFileNote.row?.note, 'Reviewed chapter 1');

      const patchFileRating = await client.storage.systemTables.patchRow({
        tableId: 'vault_files',
        rowKey: notesPhysicalId,
        field: 'rating',
        value: 5,
      });
      assert.equal(patchFileRating.row?.rating, 5);

      const patchFileCustom = await client.storage.systemTables.patchRow({
        tableId: 'vault_files',
        rowKey: notesPhysicalId,
        field: 'prop.priority',
        value: 'high',
      });
      assert.equal(patchFileCustom.row?.['prop.priority'], 'high');

      // 3j. dataset.* RPCs include filePath & dataset.syncFiles works via gateway
      const saveResp = await client.call<{ id: string; pointerId: string; filePath?: string }>(
        'dataset',
        'save',
        {
          category: 'tables',
          id: 'rpc_tbl',
          data: { name: 'RPC Table', rows: [{ a: 1 }] },
        }
      );
      assert.equal(saveResp.filePath, 'UniMaterials/tables/rpc_tbl.ustd');

      const getResp = await client.call<Record<string, unknown>>('dataset', 'get', {
        category: 'tables',
        id: 'rpc_tbl',
      });
      assert.equal(getResp.filePath, 'UniMaterials/tables/rpc_tbl.ustd');

      const listDsResp = await client.call<Array<Record<string, unknown>>>('dataset', 'list', {
        category: 'tables',
      });
      assert.equal(
        listDsResp.some((item) => item.filePath === 'UniMaterials/tables/rpc_tbl.ustd'),
        true
      );

      const syncFilesResp = await client.call<{
        tablesWritten: number;
        graphsWritten: number;
        imported: number;
        files: string[];
      }>('dataset', 'syncFiles', {});
      assert.equal(syncFilesResp.tablesWritten >= 1, true);
      assert.equal(syncFilesResp.files.includes('UniMaterials/tables/rpc_tbl.ustd'), true);
    } finally {
      gateway.services.kernels?.dispose();
      await fs.rm(base, { recursive: true, force: true });
    }
  });
});
