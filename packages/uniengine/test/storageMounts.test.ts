import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  StorageEntriesMetaStore,
  StorageMountsStore,
  StorageViewsStore,
  classifyWorkspaceEntry,
  ensureAllZones,
  queryBaseView,
} from '../dist/storage/index.js';
import { DbKernel } from '../dist/kernels/index.js';
import { UniGateway, UniGatewayClient } from '../dist/gateway/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';

const EMOJI_RE = /\p{Extended_Pictographic}/u;

async function makeTempBase(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

describe('UniStorage Decoupled Physical Mounts — 物理目录挂载与抽象资源集合', () => {
  it('1. StorageMountsStore: 默认包含 3 个内置挂载、校验路径、去重且删除绝不触碰物理文件', async () => {
    const base = await makeTempBase('unistorage-mounts-store-');
    const dirs = {
      materialsRoot: path.join(base, 'Materials'),
      workspaceRoot: path.join(base, 'Workspace'),
      productRoot: path.join(base, 'Product'),
    };
    const extMaterialsDir = path.join(base, 'ExternalArchive');
    const regularFile = path.join(extMaterialsDir, 'precious-paper.pdf');
    await fs.mkdir(extMaterialsDir, { recursive: true });
    await fs.writeFile(regularFile, '%PDF-1.4 precious content', 'utf8');
    ensureAllZones(dirs);

    const db = new DbKernel({ path: ':memory:' });
    try {
      const store = new StorageMountsStore(db);

      // 初始仅含 3 个内置 Vault 根目录
      const initial = store.listMounts(dirs);
      assert.equal(initial.length, 3);
      assert.deepEqual(
        initial.map((m) => m.id),
        ['builtin-materials', 'builtin-workspace', 'builtin-product']
      );
      for (const m of initial) {
        assert.equal(m.builtin, true);
        assert.equal(m.exists, true);
        assert.equal(EMOJI_RE.test(m.label ?? ''), false);
      }

      // 按 role 过滤
      const matOnly = store.listMounts(dirs, 'materials');
      assert.equal(matOnly.length, 1);
      assert.equal(matOnly[0].id, 'builtin-materials');

      // 校验不存在目录与普通文件
      assert.throws(
        () => store.upsertMount({ absPath: path.join(base, 'NotExists'), role: 'materials' }),
        /目标路径不存在或不是目录/
      );
      assert.throws(
        () => store.upsertMount({ absPath: regularFile, role: 'materials' }),
        /目标路径不存在或不是目录/
      );

      // 声明外部目录挂载
      const created = store.upsertMount({
        absPath: extMaterialsDir,
        role: 'materials',
        zoneSlug: 'papers',
        readOnly: true,
      });
      assert.equal(created.role, 'materials');
      assert.equal(created.absPath, path.resolve(extMaterialsDir));
      assert.equal(created.zoneSlug, 'papers');
      assert.equal(created.label, 'ExternalArchive');
      assert.equal(created.readOnly, true);
      assert.equal(created.builtin, false);
      assert.equal(created.exists, true);

      // 相同 absPath + role 再次 upsert 应去重更新而非产生重复项
      const updated = store.upsertMount({
        absPath: extMaterialsDir,
        role: 'materials',
        zoneSlug: 'papers',
        label: 'External Papers',
      });
      assert.equal(updated.id, created.id);
      assert.equal(updated.label, 'External Papers');
      assert.equal(store.listMounts(dirs, 'materials').length, 2);

      // 拒绝删除内置挂载
      assert.throws(() => store.deleteMount('builtin-materials'), /不能删除内置挂载/);
      assert.throws(() => store.deleteMount('builtin-workspace'), /不能删除内置挂载/);
      assert.throws(() => store.deleteMount('builtin-product'), /不能删除内置挂载/);

      // 删除用户挂载仅移除声明，绝不删除物理文件或目录
      const delRes = store.deleteMount(created.id);
      assert.deepEqual(delRes, { ok: true, id: created.id });
      assert.equal(store.listMounts(dirs, 'materials').length, 1);

      const diskContent = await fs.readFile(regularFile, 'utf8');
      assert.equal(diskContent, '%PDF-1.4 precious content');
    } finally {
      db.close();
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('2. zones 分类支持 .umpp -> unimanager 与 .uswl -> unisearch', async () => {
    const base = await makeTempBase('unistorage-zones-ext-');
    try {
      await fs.writeFile(path.join(base, 'roadmap.umpp'), '{}', 'utf8');
      await fs.writeFile(path.join(base, 'research.uswl'), '{}', 'utf8');

      assert.equal(classifyWorkspaceEntry(base, 'roadmap.umpp', false), 'unimanager');
      assert.equal(classifyWorkspaceEntry(base, 'research.uswl', false), 'unisearch');
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('3. queryBaseView 跨默认空间与外部挂载目录无缝聚合，且 physicalId 明确无歧义', async () => {
    const base = await makeTempBase('unistorage-mounts-query-');
    const dirs = {
      materialsRoot: path.join(base, 'Materials'),
      workspaceRoot: path.join(base, 'Workspace'),
      productRoot: path.join(base, 'Product'),
    };
    const extPapers = path.join(base, 'SharedPapers');
    const extProjects = path.join(base, 'ExternalProjects');

    await fs.mkdir(path.join(extPapers, '2026'), { recursive: true });
    await fs.mkdir(extProjects, { recursive: true });
    ensureAllZones(dirs);

    // 默认根目录中的文件
    await fs.writeFile(path.join(dirs.materialsRoot, 'Papers', 'local.pdf'), '%PDF', 'utf8');
    await fs.writeFile(path.join(dirs.workspaceRoot, 'UniMap', 'core.um'), '{}', 'utf8');

    // 外部挂载目录中的文件
    const extPdfPath = path.join(extPapers, '2026', 'mounted-paper.pdf');
    const extUmppPath = path.join(extProjects, 'sprint.umpp');
    const extUswlPath = path.join(extProjects, 'notes.uswl');
    await fs.writeFile(extPdfPath, '%PDF mounted', 'utf8');
    await fs.writeFile(extUmppPath, '{"project":"sprint"}', 'utf8');
    await fs.writeFile(extUswlPath, '{"query":"mounted"}', 'utf8');

    const db = new DbKernel({ path: ':memory:' });
    try {
      const viewsStore = new StorageViewsStore(db);
      const mountsStore = new StorageMountsStore(db);

      const matMount = mountsStore.upsertMount({
        absPath: extPapers,
        role: 'materials',
        zoneSlug: 'papers',
        label: 'Shared Papers',
      });
      const wsMount = mountsStore.upsertMount({
        absPath: extProjects,
        role: 'workspace',
        label: 'External Projects',
      });

      const allMounts = mountsStore.listMounts(dirs);
      const allFilesView = viewsStore.getView('all-files')!;
      const res = queryBaseView(dirs, allFilesView, { mounts: allMounts });

      const byId = new Map(res.items.map((item) => [item.physicalId, item]));

      // 默认根目录文件保持原有 physicalId
      assert.ok(byId.has('materials://Papers/local.pdf'));
      assert.ok(byId.has('workspace://UniMap/core.um'));

      // 外部 materials 挂载文件：physicalId = materials://mount/<id>/<relPath>，保留 absPath / mountId / zoneSlug
      const expectedMatPid = `materials://mount/${matMount.id}/2026/mounted-paper.pdf`;
      const matRec = byId.get(expectedMatPid);
      assert.ok(matRec, `应包含挂载文件 ${expectedMatPid}`);
      assert.equal(matRec.space, 'materials');
      assert.equal(matRec.mountId, matMount.id);
      assert.equal(matRec.absPath, extPdfPath);
      assert.equal(matRec.zoneSlug, 'papers');
      assert.equal(matRec.zoneName, 'Papers');

      // 外部 workspace 挂载文件：无显式 zoneSlug 时按扩展名推断（.umpp -> unimanager, .uswl -> unisearch）
      const expectedUmppPid = `workspace://mount/${wsMount.id}/sprint.umpp`;
      const umppRec = byId.get(expectedUmppPid);
      assert.ok(umppRec, `应包含挂载文件 ${expectedUmppPid}`);
      assert.equal(umppRec.mountId, wsMount.id);
      assert.equal(umppRec.absPath, extUmppPath);
      assert.equal(umppRec.zoneSlug, 'unimanager');
      assert.equal(umppRec.zoneName, 'UniManager');

      const expectedUswlPid = `workspace://mount/${wsMount.id}/notes.uswl`;
      const uswlRec = byId.get(expectedUswlPid);
      assert.ok(uswlRec, `应包含挂载文件 ${expectedUswlPid}`);
      assert.equal(uswlRec.zoneSlug, 'unisearch');
    } finally {
      db.close();
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('停用挂载后视图不遍历目录，也不通过自定义目录元数据重新暴露条目', async () => {
    const base = await makeTempBase('unistorage-disabled-mount-');
    const dirs = {
      materialsRoot: path.join(base, 'Materials'),
      workspaceRoot: path.join(base, 'Workspace'),
      productRoot: path.join(base, 'Product'),
    };
    const db = new DbKernel({ path: ':memory:' });
    try {
      ensureAllZones(dirs);
      const external = path.join(base, 'External');
      await fs.mkdir(path.join(external, 'Private'), { recursive: true });
      await fs.writeFile(path.join(external, 'Private', 'draft.um'), '{}');
      await fs.writeFile(path.join(dirs.workspaceRoot, 'UniMap', 'local.um'), '{}');
      const store = new StorageMountsStore(db);
      const mount = store.upsertMount({ absPath: external, role: 'workspace', enabled: false });
      const view = new StorageViewsStore(db).getView('all-files')!;
      const metaStore = new StorageEntriesMetaStore(db);
      const folderId = `workspace://mount/${mount.id}/Private`;
      metaStore.upsertMeta({ physicalId: folderId, entryKind: 'folder', note: '外接资料' });
      const visited: string[] = [];
      const query = () => queryBaseView(dirs, view, {
        mounts: store.listMounts(dirs), metaStore,
        acceptEntry: relative => { visited.push(relative); return true; },
      }).items.map(item => item.physicalId);
      const disabled = query();
      assert.equal(visited.includes('Private'), false);
      assert.equal(disabled.some(id => id.startsWith(folderId)), false);
      assert.ok(disabled.includes('workspace://UniMap/local.um'));
      store.updateMount({ id: mount.id, enabled: true });
      assert.ok(query().includes(`${folderId}/draft.um`));
      store.updateMount({ id: mount.id, enabled: false });
      assert.equal(query().some(id => id.startsWith(folderId)), false);
    } finally {
      db.close();
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('4. Gateway storage.mounts RPC + storage.views.query 端到端闭环（Direct + ThinClient）', async () => {
    const base = await makeTempBase('unistorage-mounts-gw-');
    const dirs = {
      materialsRoot: path.join(base, 'Materials'),
      workspaceRoot: path.join(base, 'Workspace'),
      productRoot: path.join(base, 'Product'),
    };
    const extDir = path.join(base, 'ExternalVaultFolder');
    const extFile = path.join(extDir, 'guide.pdf');
    await fs.mkdir(extDir, { recursive: true });
    await fs.writeFile(extFile, '%PDF external guide', 'utf8');
    ensureAllZones(dirs);

    const gateway = await UniGateway.createDefault({
      vaultRoot: dirs.workspaceRoot,
      materialsRoot: dirs.materialsRoot,
      productRoot: dirs.productRoot,
      kernelsDbPath: ':memory:',
      registryPath: path.join(base, '.reg.json'),
    });
    mountThinClientNamespaces(gateway);

    try {
      const client = UniGatewayClient.direct(gateway);

      // 1. 列出默认挂载
      const listBefore = await client.storage.mounts.list();
      assert.equal(listBefore.mounts.length, 3);

      // 2. 通过 RPC 挂载外部目录为 materials (papers)
      const { mount } = await client.storage.mounts.upsert({
        absPath: extDir,
        role: 'materials',
        zoneSlug: 'papers',
        label: 'External Guide Collection',
      });
      assert.equal(mount.role, 'materials');
      assert.equal(mount.zoneSlug, 'papers');

      const listAfter = await client.storage.mounts.list({ role: 'materials' });
      assert.equal(listAfter.mounts.length, 2);
      assert.ok(listAfter.mounts.some((m) => m.id === mount.id));

      // 3. storage.views.query 自动聚合挂载目录中的文件
      const expectedPid = `materials://mount/${mount.id}/guide.pdf`;
      const queryRes = await client.storage.views.query({ viewId: 'all-files' });
      const found = queryRes.items.find((item) => item.physicalId === expectedPid);
      assert.ok(found, 'storage.views.query 应自动聚合外部挂载目录中的文件');
      assert.equal(found.absPath, extFile);
      assert.equal(found.mountId, mount.id);

      // 4. Sidecar meta 也兼容挂载后的 physicalId
      await client.storage.meta.upsert({
        physicalId: expectedPid,
        note: 'Mounted external paper',
        tags: ['external-mount'],
      });
      const queryWithMeta = await client.storage.views.query({ viewId: 'all-files' });
      const foundWithMeta = queryWithMeta.items.find((item) => item.physicalId === expectedPid);
      assert.equal(foundWithMeta?.note, 'Mounted external paper');
      assert.deepEqual(foundWithMeta?.tags, ['external-mount']);

      // 5. 删除挂载声明后，视图不再包含该文件，但磁盘文件毫发无损
      const delRes = await client.storage.mounts.delete({ id: mount.id });
      assert.deepEqual(delRes, { ok: true, id: mount.id });

      const queryAfterDel = await client.storage.views.query({ viewId: 'all-files' });
      assert.equal(
        queryAfterDel.items.some((item) => item.physicalId === expectedPid),
        false
      );
      assert.equal(await fs.readFile(extFile, 'utf8'), '%PDF external guide');
    } finally {
      await gateway.dispose();
      await fs.rm(base, { recursive: true, force: true });
    }
  });
});
