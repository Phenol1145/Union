import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BUILTIN_STORAGE_VIEWS,
  StorageEntriesMetaStore,
  StorageViewsStore,
  USV_FILE_EXT,
  USV_KIND,
  USV_VERSION,
  ensureAllZones,
  evaluateFilterGroup,
  evaluateFilterRule,
  formatPhysicalId,
  parsePhysicalId,
  parseUsv,
  queryBaseView,
  serializeUsv,
  validateUsv,
  type StorageBaseViewUpsertInput,
  type StorageEntryRecord,
  type UniStorageViewFileV1,
} from '../dist/storage/index.js';
import { DbKernel } from '../dist/kernels/index.js';
import { UniGateway, UniGatewayClient } from '../dist/gateway/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';

const EMOJI_RE = /\p{Extended_Pictographic}/u;

async function makeTempBase(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

describe('UniStorage Base Views & Sidecar Meta — 物理唯一 ID、逻辑视图与属性库', () => {
  it('1. 5 个内置视图零彩色 Emoji，CRUD 正常且内置视图受删除保护', () => {
    const db = new DbKernel({ path: ':memory:' });
    try {
      const store = new StorageViewsStore(db);
      const views = store.listViews();
      assert.equal(views.length, 5);
      assert.deepEqual(
        views.map((v) => v.id),
        BUILTIN_STORAGE_VIEWS.map((v) => v.id)
      );

      for (const v of views) {
        assert.equal(v.builtin, true);
        assert.equal(EMOJI_RE.test(v.name), false, `视图名称 ${v.name} 不得含彩色 Emoji`);
        if (v.description) {
          assert.equal(EMOJI_RE.test(v.description), false, `视图描述 ${v.description} 不得含彩色 Emoji`);
        }
      }

      // 重复初始化幂等
      const store2 = new StorageViewsStore(db);
      assert.equal(store2.listViews().length, 5);

      // 内置视图拒绝删除
      assert.throws(() => store.deleteView('all-files'), /不能删除内置视图/);
      assert.throws(() => store.deleteView('mindmaps-base'), /不能删除内置视图/);

      // 自定义视图 CRUD
      const created = store.upsertView({
        id: 'my-pdfs',
        name: '全部 PDF 文档',
        description: '跨空间 PDF 归档',
        source: { spaces: ['materials', 'product'] },
        filter: { exts: ['pdf'] },
        layout: 'cards',
        groupBy: 'space',
        sortBy: 'nameAsc',
      });
      assert.equal(created.id, 'my-pdfs');
      assert.equal(created.builtin, false);
      assert.deepEqual(created.filter?.exts, ['.pdf']);
      assert.equal(store.getView('my-pdfs')?.name, '全部 PDF 文档');
      assert.equal(store.listViews().length, 6);

      // 更新自定义视图保留 createdAt
      const updated = store.upsertView({
        id: 'my-pdfs',
        name: 'PDF 精选',
        source: { spaces: ['materials'] },
        filter: { exts: ['.pdf'], minRating: 4 },
        layout: 'table',
      });
      assert.equal(updated.name, 'PDF 精选');
      assert.equal(updated.createdAt, created.createdAt);

      // 删除自定义视图
      const del = store.deleteView('my-pdfs');
      assert.deepEqual(del, { ok: true, id: 'my-pdfs' });
      assert.equal(store.getView('my-pdfs'), null);
      assert.deepEqual(store.deleteView('non-existent'), { ok: false, id: 'non-existent' });

      // 非法 ID 拒绝
      assert.throws(
        () =>
          store.upsertView({
            id: 'Bad_ID!',
            name: '非法',
            source: { spaces: [] },
            layout: 'table',
          }),
        /无效的视图 id/
      );
    } finally {
      db.close();
    }
  });

  it('2. physicalId 唯一性、跨空间遍历过滤排序与跳过点目录/node_modules', async () => {
    const base = await makeTempBase('uni-storage-views-');
    const dirs = {
      materialsRoot: path.join(base, 'Materials'),
      workspaceRoot: path.join(base, 'Workspace'),
      productRoot: path.join(base, 'Product'),
    };
    const db = new DbKernel({ path: ':memory:' });

    try {
      ensureAllZones(dirs);

      // 写入测试文件（含中文路径、隐藏目录、node_modules）
      await fs.writeFile(path.join(dirs.materialsRoot, 'Papers', 'attention.pdf'), 'pdf-1', 'utf8');
      await fs.mkdir(path.join(dirs.workspaceRoot, 'Science&Tech', 'Engineer'), { recursive: true });
      await fs.writeFile(
        path.join(dirs.workspaceRoot, 'Science&Tech', 'Engineer', '信号系统.um'),
        'root\n',
        'utf8'
      );
      await fs.writeFile(path.join(dirs.workspaceRoot, 'UniMap', 'roadmap.mmd'), 'graph TD\n', 'utf8');
      await fs.writeFile(path.join(dirs.productRoot, 'UniOffice', 'report.pdf'), 'pdf-2', 'utf8');

      // 应被忽略的文件
      await fs.mkdir(path.join(dirs.workspaceRoot, '.hidden'), { recursive: true });
      await fs.writeFile(path.join(dirs.workspaceRoot, '.hidden', 'secret.um'), 'x', 'utf8');
      await fs.mkdir(path.join(dirs.workspaceRoot, 'node_modules', 'pkg'), { recursive: true });
      await fs.writeFile(path.join(dirs.workspaceRoot, 'node_modules', 'pkg', 'a.um'), 'x', 'utf8');

      // formatPhysicalId / parsePhysicalId 校验
      const pid = formatPhysicalId('workspace', 'Science&Tech\\Engineer/信号系统.um');
      assert.equal(pid, 'workspace://Science&Tech/Engineer/信号系统.um');
      assert.deepEqual(parsePhysicalId(pid), {
        space: 'workspace',
        relPath: 'Science&Tech/Engineer/信号系统.um',
      });

      const store = new StorageViewsStore(db);

      // 查询 all-files：跨三大空间聚合且 physicalId 全部唯一
      const allView = store.getView('all-files')!;
      const allRes = queryBaseView(dirs, allView);
      assert.equal(allRes.total, 4);
      const ids = allRes.items.map((i) => i.physicalId);
      assert.equal(new Set(ids).size, 4);
      assert.equal(ids.includes('materials://Papers/attention.pdf'), true);
      assert.equal(ids.includes('workspace://Science&Tech/Engineer/信号系统.um'), true);
      assert.equal(ids.includes('workspace://UniMap/roadmap.mmd'), true);
      assert.equal(ids.includes('product://UniOffice/report.pdf'), true);

      // 验证智能分区归属
      const signalRec = allRes.items.find(
        (i) => i.physicalId === 'workspace://Science&Tech/Engineer/信号系统.um'
      );
      assert.equal(signalRec?.zoneSlug, 'unimap');
      assert.equal(signalRec?.zoneName, 'UniMap');

      // 查询 mindmaps-base：仅返回 .um / .mmd 且在 unimap 分区
      const mindmapsView = store.getView('mindmaps-base')!;
      const mindmapsRes = queryBaseView(dirs, mindmapsView);
      assert.equal(mindmapsRes.total, 2);
      assert.equal(
        mindmapsRes.items.every((i) => i.space === 'workspace' && i.zoneSlug === 'unimap'),
        true
      );

      // 按 nameAsc 排序 + limit 截断
      const sortedRes = queryBaseView(
        dirs,
        { ...allView, sortBy: 'nameAsc' },
        { limit: 2 }
      );
      assert.equal(sortedRes.total, 4);
      assert.equal(sortedRes.items.length, 2);
      assert.equal(sortedRes.items[0].name, 'attention.pdf');
    } finally {
      db.close();
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('3. StorageEntriesMetaStore 文件/文件夹自定义备注属性与 queryBaseView 联合过滤', async () => {
    const base = await makeTempBase('uni-storage-meta-');
    const dirs = {
      materialsRoot: path.join(base, 'Materials'),
      workspaceRoot: path.join(base, 'Workspace'),
      productRoot: path.join(base, 'Product'),
    };
    const db = new DbKernel({ path: ':memory:' });

    try {
      ensureAllZones(dirs);
      await fs.mkdir(path.join(dirs.workspaceRoot, 'Science&Tech', 'Engineer'), { recursive: true });
      await fs.writeFile(
        path.join(dirs.workspaceRoot, 'Science&Tech', 'Engineer', '信号系统.um'),
        'root\n',
        'utf8'
      );
      await fs.writeFile(path.join(dirs.materialsRoot, 'Papers', 'transformer.pdf'), 'pdf', 'utf8');

      const metaStore = new StorageEntriesMetaStore(db);

      // 给文件加备注与自定义属性
      const filePid = 'workspace://Science&Tech/Engineer/信号系统.um';
      const fileMeta = metaStore.upsertMeta({
        physicalId: filePid,
        entryKind: 'file',
        note: '期末复习重点：傅里叶变换与拉普拉斯变换',
        status: 'in-progress',
        rating: 5,
        tags: ['dsp', 'exam'],
        properties: { course: 'EE301', semester: 2026, reviewed: true },
      });
      assert.equal(fileMeta.physicalId, filePid);
      assert.equal(fileMeta.properties.course, 'EE301');

      // 给文件夹本身加备注与自定义属性
      const folderPid = 'workspace://Science&Tech/Engineer';
      const folderMeta = metaStore.upsertMeta({
        physicalId: folderPid,
        entryKind: 'folder',
        note: '工科核心课程导图总目录',
        status: 'active',
        properties: { course: 'EE301', owner: 'An' },
      });
      assert.equal(folderMeta.entryKind, 'folder');

      // listKeys 聚合全部自定义属性键
      assert.deepEqual(metaStore.listKeys(), ['course', 'owner', 'reviewed', 'semester']);

      // 带自定义属性过滤（eq / exists）+ hasNote：文件与带元数据的文件夹均被命中
      const viewsStore = new StorageViewsStore(db);
      const courseView = viewsStore.upsertView({
        id: 'ee301-assets',
        name: 'EE301 课程资料',
        source: { spaces: ['workspace'] },
        filter: {
          hasNote: true,
          properties: [
            { key: 'course', op: 'eq', value: 'EE301' },
          ],
        },
        layout: 'table',
      });
      const res = queryBaseView(dirs, courseView, { metaStore });
      assert.equal(res.total, 2);
      const kinds = new Set(res.items.map((i) => i.kind));
      assert.equal(kinds.has('file'), true);
      assert.equal(kinds.has('folder'), true);

      // query 关键字可匹配 note 与 properties 值
      const noteSearch = queryBaseView(
        dirs,
        {
          ...courseView,
          filter: { query: '傅里叶' },
        },
        { metaStore }
      );
      assert.equal(noteSearch.total, 1);
      assert.equal(noteSearch.items[0].physicalId, filePid);

      // 删除文件夹元数据
      assert.deepEqual(metaStore.deleteMeta(folderPid), { ok: true, physicalId: folderPid });
      assert.equal(metaStore.getMeta(folderPid), null);
    } finally {
      db.close();
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('4. Gateway RPC (storage.views.* & storage.meta.*) 与 Materials 元数据融合', async () => {
    const base = await makeTempBase('uni-storage-gw-');
    const materialsRoot = path.join(base, 'Materials');
    const workspaceRoot = path.join(base, 'Workspace');
    const productRoot = path.join(base, 'Product');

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
      await fs.writeFile(path.join(workspaceRoot, 'UniMap', 'alpha.um'), 'root\n', 'utf8');
      await fs.writeFile(path.join(materialsRoot, 'Papers', 'paper-a.pdf'), 'pdf-a', 'utf8');

      // 通过 Gateway 写入自定义元数据
      const setRes = await client.storage.meta.upsert({
        physicalId: 'workspace://UniMap/alpha.um',
        note: '架构主图',
        status: 'done',
        rating: 4,
        properties: { priority: 'high', project: 'Union' },
      });
      assert.equal(setRes.meta.note, '架构主图');

      const keysRes = await client.storage.meta.listKeys();
      assert.deepEqual(keysRes.keys, ['priority', 'project']);

      // 通过 Gateway 列出内置视图
      const listRes = await client.storage.views.list();
      assert.equal(listRes.views.length, 5);

      // 创建并查询自定义视图（按 properties contains 过滤）
      await client.storage.views.upsert({
        view: {
          id: 'high-prio',
          name: '高优先级条目',
          source: { spaces: [] },
          filter: {
            properties: [{ key: 'priority', op: 'eq', value: 'high' }],
          },
          layout: 'table',
        },
      });
      const queryRes = await client.storage.views.query({ viewId: 'high-prio' });
      assert.equal(queryRes.total, 1);
      assert.equal(queryRes.items[0].physicalId, 'workspace://UniMap/alpha.um');
      assert.equal(queryRes.items[0].note, '架构主图');

      // 拒绝删除内置视图
      await assert.rejects(() => client.storage.views.delete({ id: 'all-files' }));

      // 删除自定义视图与元数据
      assert.deepEqual(await client.storage.views.delete({ id: 'high-prio' }), {
        ok: true,
        id: 'high-prio',
      });
      assert.deepEqual(
        await client.storage.meta.delete({ physicalId: 'workspace://UniMap/alpha.um' }),
        { ok: true, physicalId: 'workspace://UniMap/alpha.um' }
      );
    } finally {
      await gateway.dispose();
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('普通 .usv 保留插件、可写根与引用，旧客户端更新和新库首次读取均不丢失配置', async () => {
    const workspaceRoot = await makeTempBase('uni-storage-usv-bindings-');
    const db = new DbKernel({ path: ':memory:' });
    const db2 = new DbKernel({ path: ':memory:' });
    try {
      const store = new StorageViewsStore(db, { workspaceRoot });
      const input: StorageBaseViewUpsertInput = {
        id: 'linked', name: '项目', source: { spaces: ['workspace'] }, layout: 'list',
      };
      const file = path.join(workspaceRoot, 'UniMaterials', 'linked.usv');
      const bindings = {
        plugin: 'unimap',
        writableRoots: ['Maps', 'Notes'],
        pins: [
          { physicalId: 'workspace://Shared/A.um', access: 'ro' as const, label: '共用', addedAt: 10 },
          { physicalId: 'workspace://Maps/B.um', access: 'rw' as const, relPath: 'Maps/B.um',
            absPath: path.join(workspaceRoot, 'Maps', 'B.um') },
        ],
      };
      const check = (view: StorageBaseViewUpsertInput | null | undefined) => {
        assert.equal(view?.plugin, bindings.plugin);
        assert.deepEqual(view?.writableRoots, bindings.writableRoots);
        assert.deepEqual(view?.pins, bindings.pins);
      };
      check(store.upsertView({ ...input, ...bindings }));
      check(parseUsv(await fs.readFile(file, 'utf8')));
      check(new StorageViewsStore(db).getView(input.id));

      // 旧客户端可能在首次 list/get 之前就保存，数据库尚未索引磁盘视图。
      const fresh = new StorageViewsStore(db2, { workspaceRoot });
      check(fresh.upsertView({ ...input, name: '改名' }));
      check(fresh.listViews().find(v => v.id === input.id));
      check(parseUsv(await fs.readFile(file, 'utf8')));
      check(store.getView(input.id));

      // 外部修改后按最新磁盘内容更新，显式空数组用于撤销先前的配置。
      const edited = { ...bindings, plugin: 'unidit', writableRoots: ['Other'], pins: [bindings.pins[0]] };
      await fs.writeFile(file, serializeUsv({ ...input, ...edited, createdAt: 1, updatedAt: 2 }));
      const updated = fresh.upsertView({ ...input, name: '再改名' });
      assert.equal(updated.plugin, edited.plugin);
      assert.deepEqual(updated.writableRoots, edited.writableRoots);
      assert.deepEqual(updated.pins, edited.pins);
      fresh.upsertView({ ...input, pins: [], writableRoots: [] });
      const cleared = new StorageViewsStore(db, { workspaceRoot }).getView(input.id);
      assert.equal(cleared?.plugin, edited.plugin);
      assert.deepEqual(cleared?.pins, []);
      assert.deepEqual(cleared?.writableRoots, []);
    } finally {
      db.close();
      db2.close();
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('视图写入校验插件、可写根和引用访问模式，错误输入不覆盖已有引用', () => {
    const db = new DbKernel({ path: ':memory:' });
    try {
      const store = new StorageViewsStore(db);
      const input: StorageBaseViewUpsertInput = {
        id: 'linked', name: '项目', source: { spaces: ['workspace'] }, layout: 'list',
        pins: [{ physicalId: 'workspace://Maps/A.um', access: 'ro' }],
      };
      store.upsertView(input);
      assert.throws(() => store.upsertView({ ...input, plugin: ' ' }), /plugin/);
      assert.throws(() => store.upsertView({ ...input, writableRoots: [''] }), /writableRoots/);
      assert.throws(() => store.upsertView({
        ...input, pins: [{ physicalId: 'workspace://Maps/A.um', access: 'unknown' as 'rw' }],
      }), /pins/);
      assert.deepEqual(store.getView(input.id)?.pins, input.pins);
    } finally {
      db.close();
    }
  });

  it('5. Workspace/UniMaterials/<id>.usv 物理持久化、磁盘自动发现、legacy .ubase.json 兼容与删除同步', async () => {
    const base = await makeTempBase('uni-storage-usv-files-');
    const workspaceRoot = path.join(base, 'Workspace');
    const db = new DbKernel({ path: ':memory:' });
    const db2 = new DbKernel({ path: ':memory:' });

    try {
      const store = new StorageViewsStore(db, { workspaceRoot });

      // 内置视图不写入 Workspace/UniMaterials
      const viewDir = path.join(workspaceRoot, 'UniMaterials');
      const saved = store.upsertView({
        id: 'weekly-papers',
        name: '本周精读文献',
        description: '按正则与评分筛选的文献视图',
        source: {
          spaces: ['materials', 'workspace'],
          mountIds: ['builtin-materials', 'mount-nas'],
          zoneSlugs: ['papers'],
        },
        filterGroup: {
          combinator: 'and',
          rules: [
            { field: 'file.ext', op: 'eq', value: '.pdf' },
            { field: 'file.name', op: 'matches', value: '^2026-' },
          ],
        },
        layout: 'table',
        forms: [
          { id: 'f-table', name: '表格形式', type: 'table', columns: ['name', 'rating'], sortBy: 'nameAsc' },
          { id: 'f-cards', name: '卡片形式', type: 'cards', groupBy: 'space', sortBy: 'ratingDesc' },
        ],
        activeFormId: 'f-cards',
      });

      assert.equal(saved.filePath, `UniMaterials/weekly-papers${USV_FILE_EXT}`);
      assert.equal(saved.forms?.length, 2);
      assert.equal(saved.activeFormId, 'f-cards');

      // 磁盘上生成人类可读的 pretty-printed .usv 文件（UniStorageView v1）
      const usvAbs = path.join(viewDir, 'weekly-papers.usv');
      const rawFile = await fs.readFile(usvAbs, 'utf8');
      assert.equal(rawFile.includes('\n  "kind": "unistorage.view"'), true);
      assert.equal(rawFile.includes('\n  "id": "weekly-papers"'), true);
      const parsedFile = JSON.parse(rawFile) as UniStorageViewFileV1;
      assert.equal(parsedFile.kind, USV_KIND);
      assert.equal(parsedFile.version, USV_VERSION);
      assert.equal(parsedFile.name, '本周精读文献');
      assert.deepEqual(parsedFile.scope.roles, ['materials', 'workspace']);
      assert.deepEqual(parsedFile.scope.mountIds, ['builtin-materials', 'mount-nas']);
      assert.deepEqual(parsedFile.scope.zoneSlugs, ['papers']);
      assert.equal(parsedFile.activeFormId, 'f-cards');
      assert.deepEqual(validateUsv(parsedFile), { ok: true, errors: [] });

      // 内置视图未落盘
      await assert.rejects(() => fs.access(path.join(viewDir, 'all-files.usv')));

      // 手动向 Workspace/UniMaterials 写入新的标准 .usv、历史 .ubase.json、同名冲突 .ubase.json 以及损坏文件
      await fs.writeFile(
        path.join(viewDir, 'manual-regex.usv'),
        JSON.stringify(
          {
            kind: 'unistorage.view',
            version: 1,
            id: 'manual-regex',
            name: '手动创建的标准 USV 视图',
            scope: { roles: ['workspace'] },
            filter: {
              combinator: 'or',
              rules: [{ field: 'file.name', op: 'matches', value: '/^roadmap/i' }],
            },
            forms: [{ id: 'list-main', name: '列表', type: 'list' }],
            activeFormId: 'list-main',
            updatedAt: 1770000001234,
          },
          null,
          2
        ),
        'utf8'
      );
      await fs.writeFile(
        path.join(viewDir, 'legacy-notes.ubase.json'),
        JSON.stringify(
          {
            $schema: 'unimaterials/ubase/v2',
            id: 'legacy-notes',
            name: '历史 UBase 兼容视图',
            source: { spaces: ['workspace'] },
            filterGroup: {
              combinator: 'and',
              rules: [{ field: 'file.ext', op: 'eq', value: '.md' }],
            },
            layout: 'list',
          },
          null,
          2
        ),
        'utf8'
      );
      // 与 weekly-papers.usv 同 ID 的历史 .ubase.json（应以 .usv 为准，不被旧文件覆盖）
      const legacyConflictAbs = path.join(viewDir, 'weekly-papers.ubase.json');
      await fs.writeFile(
        legacyConflictAbs,
        JSON.stringify(
          {
            id: 'weekly-papers',
            name: '旧版冲突标题-不应覆盖USV',
            source: { spaces: ['product'] },
            layout: 'list',
          },
          null,
          2
        ),
        'utf8'
      );
      await fs.writeFile(path.join(viewDir, 'broken.usv'), '{not-valid-json', 'utf8');
      await fs.writeFile(path.join(viewDir, 'broken.ubase.json'), '{not-valid-json', 'utf8');

      // 全新 DB 实例通过 listViews() 自动发现标准 .usv 与历史 .ubase.json
      const store2 = new StorageViewsStore(db2, { workspaceRoot });
      const discovered = store2.listViews();
      assert.equal(discovered.length, 8); // 5 builtin + weekly-papers(.usv) + manual-regex(.usv) + legacy-notes(.ubase.json)

      const manual = discovered.find((v) => v.id === 'manual-regex');
      assert.ok(manual);
      assert.equal(manual.name, '手动创建的标准 USV 视图');
      assert.equal(manual.builtin, false);
      assert.equal(manual.filePath, 'UniMaterials/manual-regex.usv');
      assert.equal(manual.filterGroup?.combinator, 'or');
      assert.equal(manual.layout, 'list');

      const legacy = discovered.find((v) => v.id === 'legacy-notes');
      assert.ok(legacy);
      assert.equal(legacy.name, '历史 UBase 兼容视图');
      assert.equal(legacy.filePath, 'UniMaterials/legacy-notes.ubase.json');

      // 再次调用 listViews() 命中缓存后，同名 .usv 仍优先于历史 .ubase.json
      const reloadedWeekly = store2.getView('weekly-papers');
      assert.ok(reloadedWeekly);
      assert.equal(reloadedWeekly.name, '本周精读文献');
      assert.equal(reloadedWeekly.filePath, 'UniMaterials/weekly-papers.usv');
      assert.equal(reloadedWeekly.forms?.length, 2);
      assert.equal(reloadedWeekly.activeFormId, 'f-cards');

      // 删除视图同时移除标准 .usv 与遗留同名 .ubase.json
      const delRes = store.deleteView('weekly-papers');
      assert.deepEqual(delRes, { ok: true, id: 'weekly-papers' });
      await assert.rejects(() => fs.access(usvAbs));
      await assert.rejects(() => fs.access(legacyConflictAbs));
      assert.equal(store.getView('weekly-papers'), null);

      // 删除仅存在 .ubase.json 的历史视图也会清理磁盘文件
      const delLegacy = store2.deleteView('legacy-notes');
      assert.deepEqual(delLegacy, { ok: true, id: 'legacy-notes' });
      await assert.rejects(() => fs.access(path.join(viewDir, 'legacy-notes.ubase.json')));
    } finally {
      db.close();
      db2.close();
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('7. 标准 .usv 编解码与校验器（serializeUsv / parseUsv / validateUsv）边界测试', () => {
    // 1) 完整 round-trip（含 scope.mountIds / zoneSlugs / collectionId / includeFolders / filter / forms）
    const original = {
      id: 'cs-papers-2026',
      name: '2026 CS 论文视图',
      description: '跨挂载与集合的论文标准视图',
      builtin: false,
      source: {
        spaces: ['materials', 'workspace'] as ('materials' | 'workspace' | 'product')[],
        mountIds: ['builtin-materials', 'mount-ssd'],
        zoneSlugs: ['papers', 'unipapers'],
        collectionId: 'col-llm',
        includeFolders: true,
      },
      filterGroup: {
        combinator: 'and' as const,
        negate: false,
        rules: [
          { field: 'file.ext', op: 'eq' as const, value: '.pdf' },
          { field: 'rating', op: 'gte' as const, value: '4' },
        ],
      },
      layout: 'cards' as const,
      forms: [
        { id: 'tbl', name: '表格', type: 'table' as const, columns: ['name', 'rating'], sortBy: 'nameAsc' as const },
        { id: 'crd', name: '卡片', type: 'cards' as const, groupBy: 'zone' as const, sortBy: 'ratingDesc' as const },
      ],
      activeFormId: 'crd',
      createdAt: 1770000000000,
      updatedAt: 1770000009999,
    };

    const raw = serializeUsv(original);
    const json = JSON.parse(raw) as UniStorageViewFileV1;
    assert.equal(json.kind, 'unistorage.view');
    assert.equal(json.version, 1);
    assert.deepEqual(validateUsv(json), { ok: true, errors: [] });

    const reparsed = parseUsv(raw);
    assert.equal(reparsed.id, 'cs-papers-2026');
    assert.equal(reparsed.name, '2026 CS 论文视图');
    assert.equal(reparsed.description, '跨挂载与集合的论文标准视图');
    assert.deepEqual(reparsed.source, original.source);
    assert.deepEqual(reparsed.filterGroup, {
      combinator: 'and',
      rules: original.filterGroup.rules,
    });
    assert.equal(reparsed.activeFormId, 'crd');
    assert.equal(reparsed.layout, 'cards');
    assert.equal(reparsed.groupBy, 'zone');
    assert.equal(reparsed.sortBy, 'ratingDesc');
    assert.equal(reparsed.filePath, 'UniMaterials/cs-papers-2026.usv');
    assert.equal(reparsed.updatedAt, 1770000009999);

    // 2) legacy filter 自动转换为 BaseFilterGroup，且缺失 forms 时自动合成默认 form
    const fromLegacy = serializeUsv({
      id: 'legacy-only',
      name: '旧式过滤视图',
      source: { spaces: [] },
      filter: {
        exts: ['pdf'],
        minRating: 4,
        hasNote: true,
        properties: [{ key: 'course', op: 'eq', value: 'CS224N' }],
      },
      layout: 'board',
      groupBy: 'triageStatus',
      sortBy: 'mtimeDesc',
      createdAt: 1770000000000,
      updatedAt: 1770000000001,
    });
    const parsedLegacyDoc = JSON.parse(fromLegacy) as UniStorageViewFileV1;
    assert.deepEqual(validateUsv(parsedLegacyDoc), { ok: true, errors: [] });
    assert.equal(parsedLegacyDoc.forms.length, 1);
    assert.equal(parsedLegacyDoc.forms[0].type, 'board');
    assert.equal(parsedLegacyDoc.activeFormId, parsedLegacyDoc.forms[0].id);
    assert.equal(parsedLegacyDoc.filter.combinator, 'and');
    assert.equal(parsedLegacyDoc.filter.rules.length, 4);

    // 3) parseUsv 支持省略 id 时使用 fallbackId
    const withoutId = { ...json } as Record<string, unknown>;
    delete withoutId.id;
    const withFallback = parseUsv(JSON.stringify(withoutId), 'from-filename');
    assert.equal(withFallback.id, 'from-filename');
    assert.equal(withFallback.filePath, 'UniMaterials/from-filename.usv');

    // 4) validateUsv 严格捕获非法字段，parseUsv 拒绝非法文档
    assert.equal(validateUsv(null).ok, false);
    assert.equal(validateUsv([]).ok, false);

    const badDoc = {
      kind: 'wrong.kind',
      version: 2,
      id: 'Invalid_ID!',
      name: '   ',
      scope: { roles: ['invalid-space'], includeFolders: 'yes' },
      filter: { combinator: 'xor', rules: [{ field: '', op: 'badOp' }] },
      forms: [{ id: 'f1', name: 'A', type: 'unknown' }],
      activeFormId: 'missing-form',
      updatedAt: 'not-a-number',
    };
    const badRes = validateUsv(badDoc);
    assert.equal(badRes.ok, false);
    assert.equal(badRes.errors.length >= 9, true);
    assert.throws(() => parseUsv(JSON.stringify(badDoc)), /invalid \.usv document/i);
    assert.throws(() => parseUsv('{broken-json'), /invalid JSON/i);
  });

  it('6. 统一过滤引擎 evaluateFilterGroup（元数据 / 属性 / 正则 / 组合取反 / 非法正则安全）与 queryBaseView 集成', async () => {
    const recPdf: StorageEntryRecord = {
      physicalId: 'materials://Papers/2026-Attention-v2.pdf',
      space: 'materials',
      relPath: 'Papers/2026-Attention-v2.pdf',
      name: '2026-Attention-v2.pdf',
      ext: '.pdf',
      zoneSlug: 'papers',
      zoneName: 'Papers',
      kind: 'material',
      sizeBytes: 204800,
      mtimeMs: 1770000000000,
      rating: 5,
      status: 'reading',
      note: 'Transformer 核心论文，重点复习多头注意力',
      tags: ['LLM', 'Attention'],
      properties: {
        course: 'CS224N',
        priority: 9,
        reviewer: 'An',
        keywords: ['scaling', 'transformer'],
      },
    };

    const recMap: StorageEntryRecord = {
      physicalId: 'workspace://UniMap/信号系统.um',
      space: 'workspace',
      relPath: 'UniMap/信号系统.um',
      name: '信号系统.um',
      ext: '.um',
      zoneSlug: 'unimap',
      zoneName: 'UniMap',
      kind: 'file',
      sizeBytes: 1024,
      mtimeMs: 1760000000000,
      rating: 3,
      note: '',
      properties: {
        course: 'EE301',
        priority: 4,
      },
    };

    // 元数据与正则 matches（裸正则 & /pattern/flags）
    assert.equal(
      evaluateFilterRule(recPdf, { field: 'file.name', op: 'matches', value: '^2026-.*v\\d+\\.pdf$' }),
      true
    );
    assert.equal(
      evaluateFilterRule(recPdf, { field: 'file.name', op: 'matches', value: '/^2026-attention/i' }),
      true
    );
    assert.equal(
      evaluateFilterRule(recPdf, { field: 'file.name', op: 'matches', value: '/^2026-attention/' }),
      false
    );
    assert.equal(
      evaluateFilterRule(recMap, { field: 'file.name', op: 'notMatches', value: '^2026-' }),
      true
    );

    // file.ext / file.space / file.zone / file.size / file.tags
    assert.equal(evaluateFilterRule(recPdf, { field: 'file.ext', op: 'eq', value: '.pdf' }), true);
    assert.equal(evaluateFilterRule(recPdf, { field: 'file.ext', op: 'eq', value: 'pdf' }), true);
    assert.equal(evaluateFilterRule(recPdf, { field: 'file.space', op: 'eq', value: 'materials' }), true);
    assert.equal(evaluateFilterRule(recPdf, { field: 'file.zone', op: 'eq', value: 'papers' }), true);
    assert.equal(evaluateFilterRule(recPdf, { field: 'file.size', op: 'gt', value: '100000' }), true);
    assert.equal(evaluateFilterRule(recPdf, { field: 'file.tags', op: 'contains', value: 'llm' }), true);

    // note / status / rating
    assert.equal(evaluateFilterRule(recPdf, { field: 'note', op: 'contains', value: '多头注意力' }), true);
    assert.equal(evaluateFilterRule(recMap, { field: 'note', op: 'notExists' }), true);
    assert.equal(evaluateFilterRule(recPdf, { field: 'status', op: 'eq', value: 'reading' }), true);
    assert.equal(evaluateFilterRule(recPdf, { field: 'rating', op: 'gte', value: '5' }), true);
    assert.equal(evaluateFilterRule(recMap, { field: 'rating', op: 'lt', value: '4' }), true);

    // prop.<key>（eq / contains / matches / gt / exists / notExists）
    assert.equal(evaluateFilterRule(recPdf, { field: 'prop.course', op: 'eq', value: 'cs224n' }), true);
    assert.equal(evaluateFilterRule(recPdf, { field: 'prop.keywords', op: 'contains', value: 'trans' }), true);
    assert.equal(evaluateFilterRule(recPdf, { field: 'prop.course', op: 'matches', value: '^CS\\d+N$' }), true);
    assert.equal(evaluateFilterRule(recPdf, { field: 'prop.priority', op: 'gt', value: '5' }), true);
    assert.equal(evaluateFilterRule(recPdf, { field: 'prop.reviewer', op: 'exists' }), true);
    assert.equal(evaluateFilterRule(recMap, { field: 'prop.reviewer', op: 'notExists' }), true);

    // 非法正则与超长正则：安全返回 false，绝不抛错
    assert.equal(
      evaluateFilterRule(recPdf, { field: 'file.name', op: 'matches', value: '[unclosed(' }),
      false
    );
    assert.equal(
      evaluateFilterRule(recPdf, { field: 'file.name', op: 'notMatches', value: '[unclosed(' }),
      false
    );
    assert.equal(
      evaluateFilterRule(recPdf, { field: 'file.name', op: 'matches', value: 'a'.repeat(300) }),
      false
    );

    // evaluateFilterGroup: and / or / negate
    assert.equal(
      evaluateFilterGroup(recPdf, {
        combinator: 'and',
        rules: [
          { field: 'file.space', op: 'eq', value: 'materials' },
          { field: 'prop.priority', op: 'gte', value: '8' },
        ],
      }),
      true
    );
    assert.equal(
      evaluateFilterGroup(recMap, {
        combinator: 'or',
        rules: [
          { field: 'file.zone', op: 'eq', value: 'papers' },
          { field: 'prop.course', op: 'eq', value: 'EE301' },
        ],
      }),
      true
    );
    assert.equal(
      evaluateFilterGroup(recPdf, {
        combinator: 'and',
        negate: true,
        rules: [{ field: 'file.ext', op: 'eq', value: '.pdf' }],
      }),
      false
    );

    // queryBaseView 集成测试：filterGroup + forms(activeFormId.sortBy) + 兼容 legacy filter
    const base = await makeTempBase('uni-storage-filtergroup-');
    const dirs = {
      materialsRoot: path.join(base, 'Materials'),
      workspaceRoot: path.join(base, 'Workspace'),
      productRoot: path.join(base, 'Product'),
    };
    const db = new DbKernel({ path: ':memory:' });
    try {
      ensureAllZones(dirs);
      await fs.writeFile(path.join(dirs.materialsRoot, 'Papers', '2026-beta.pdf'), 'b', 'utf8');
      await fs.writeFile(path.join(dirs.materialsRoot, 'Papers', '2026-alpha.pdf'), 'a', 'utf8');
      await fs.writeFile(path.join(dirs.materialsRoot, 'Papers', '2024-legacy.pdf'), 'c', 'utf8');

      const metaStore = new StorageEntriesMetaStore(db);
      metaStore.upsertMeta({
        physicalId: 'materials://Papers/2026-beta.pdf',
        rating: 5,
        properties: { track: 'ai' },
      });
      metaStore.upsertMeta({
        physicalId: 'materials://Papers/2026-alpha.pdf',
        rating: 4,
        properties: { track: 'ai' },
      });

      const store = new StorageViewsStore(db, { workspaceRoot: dirs.workspaceRoot });
      const view = store.upsertView({
        id: 'ai-2026',
        name: '2026 AI 文献',
        source: { spaces: ['materials'] },
        filterGroup: {
          combinator: 'and',
          rules: [
            { field: 'file.name', op: 'matches', value: '^2026-.*\\.pdf$' },
            { field: 'prop.track', op: 'eq', value: 'ai' },
          ],
        },
        layout: 'table',
        forms: [
          { id: 'by-name', name: '按名称表格', type: 'table', sortBy: 'nameAsc' },
          { id: 'by-rating', name: '按评分卡片', type: 'cards', sortBy: 'ratingDesc' },
        ],
        activeFormId: 'by-name',
      });

      const resByName = queryBaseView(dirs, view, { metaStore });
      assert.equal(resByName.total, 2);
      assert.deepEqual(
        resByName.items.map((i) => i.name),
        ['2026-alpha.pdf', '2026-beta.pdf']
      );

      // 切换 activeFormId 为按评分卡片：同一视图文件集合，不同展现形式与排序
      const resByRating = queryBaseView(
        dirs,
        { ...view, activeFormId: 'by-rating' },
        { metaStore }
      );
      assert.equal(resByRating.total, 2);
      assert.deepEqual(
        resByRating.items.map((i) => i.name),
        ['2026-beta.pdf', '2026-alpha.pdf']
      );
    } finally {
      db.close();
      await fs.rm(base, { recursive: true, force: true });
    }
  });
});
