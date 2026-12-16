import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type * as nodeSqlite from 'node:sqlite';
import {
  ZoteroLocalAdapter,
  ZoteroUnavailableError,
  makeCitekey,
  extractYear,
  dedupeCitekeys,
} from '../dist/dataset/zoteroAdapter.js';
import { validateDatasetItem } from '../dist/dataset/index.js';
import {
  UniDatabase,
  makeZoteroPapersItem,
  PAPERS_DATASET_FILE,
  PAPERS_DATASET_URI,
} from '../dist/db/index.js';
import { NodeVaultFs } from '../dist/dataset/index.js';
import { UniGateway } from '../dist/gateway/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';
import { UniVault, VaultRegistry } from '../dist/vault/index.js';
import type { ZoteroPaper } from '../dist/dataset/zoteroAdapter.js';

// ---------- 测试夹具 ----------

const API_BASE = 'http://zotero-mock.test:23119';

const mockCollections = [
  { key: 'COLL001', version: 1, data: { key: 'COLL001', name: 'AI', parentCollection: false } },
  { key: 'COLL002', version: 1, data: { key: 'COLL002', name: 'ML', parentCollection: 'COLL001' } },
  { key: 'COLL003', version: 1, data: { key: 'COLL003', name: '化学', parentCollection: false } },
];

const mockItems = [
  {
    key: 'ITEM0001',
    meta: { parsedDate: '2019-05-03' },
    data: {
      key: 'ITEM0001',
      itemType: 'journalArticle',
      title: 'Selective Metal Recovery from Jarosite Residue',
      date: '2019-05-03',
      DOI: '10.1021/acssuschemeng.8b05938',
      url: 'https://doi.org/10.1021/acssuschemeng.8b05938',
      abstractNote: 'Jarosite residue treatment with ionic liquids.',
      publicationTitle: 'ACS Sustainable Chemistry & Engineering',
      creators: [
        { firstName: 'Francesco', lastName: 'Di Maria', creatorType: 'author' },
        { name: 'Inst Organization', creatorType: 'author' },
      ],
      tags: [{ tag: 'jarosite' }, { tag: '形态:论文' }],
      collections: ['COLL001'],
      dateAdded: '2019-06-01T00:00:00Z',
    },
  },
  {
    key: 'ITEM0002',
    meta: { parsedDate: '2021' },
    data: {
      key: 'ITEM0002',
      itemType: 'conferencePaper',
      title: 'Attention Is All You Need',
      date: '2021',
      DOI: '10.5555/attn',
      abstractNote: 'Transformer architecture without recurrence.',
      creators: [{ firstName: 'Ashish', lastName: 'Vaswani', creatorType: 'author' }],
      tags: [{ tag: 'transformer' }],
      collections: ['COLL002'],
      dateAdded: '2021-01-01T00:00:00Z',
    },
  },
];

const mockChildren: Record<string, unknown[]> = {
  ITEM0001: [
    { key: 'NOTE0001', data: { itemType: 'note', note: 'reading notes' } },
    { key: 'ATT0001', data: { linkMode: 'imported_file', path: 'storage:alpha.pdf', contentType: 'application/pdf' } },
  ],
  ITEM0002: [
    // 无 path 的导入附件：降级扫描 storage 目录
    { key: 'ATT0002', data: { linkMode: 'imported_url', contentType: 'application/pdf' } },
    { key: 'ATT0003', data: { linkMode: 'linked_url', url: 'https://x', contentType: 'text/html' } },
  ],
};

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function makeMockApiFetch(opts: { fail?: boolean } = {}): typeof fetch {
  return (async (input: RequestInfo | URL, _init?: RequestInit) => {
    if (opts.fail) throw new Error('connect ECONNREFUSED 127.0.0.1:23119');
    const url = String(input);
    if (url.includes('/api/users/0/collections/') && url.includes('/items/top')) {
      const key = /\/collections\/([^/]+)\//.exec(url)?.[1] ?? '';
      if (key === 'COLL001') return jsonResponse([mockItems[0]]);
      if (key === 'COLL002') return jsonResponse([mockItems[1]]);
      return jsonResponse([]);
    }
    if (url.includes('/api/users/0/collections')) return jsonResponse(mockCollections);
    if (url.includes('/items/top')) return jsonResponse(mockItems);
    if (url.includes('/children')) {
      const key = /\/items\/([^/]+)\/children/.exec(url)?.[1] ?? '';
      return jsonResponse(mockChildren[key] ?? []);
    }
    if (url.includes('/api/users/0/items')) return jsonResponse(mockItems.slice(0, 1));
    return jsonResponse([]);
  }) as typeof fetch;
}

function makeMockStorageAdapter(fetchFail = false): { adapter: ZoteroLocalAdapter; storageRoot: string } {
  // storageDir 传入不存在的目录也可工作：fileExists/listDirFiles 注入控制
  const files = new Set<string>([
    '/tmp-zotero-storage/ATT0001/alpha.pdf',
    '/tmp-zotero-storage/ATT0002/attention paper.pdf',
  ]);
  const dirs = new Map<string, string[]>([
    ['/tmp-zotero-storage/ATT0001', ['/tmp-zotero-storage/ATT0001/alpha.pdf']],
    ['/tmp-zotero-storage/ATT0002', ['/tmp-zotero-storage/ATT0002/attention paper.pdf']],
  ]);
  const adapter = new ZoteroLocalAdapter({
    apiBaseUrl: API_BASE,
    sqlitePath: '/nonexistent/zotero.sqlite',
    storageDir: '/tmp-zotero-storage',
    fetchFn: makeMockApiFetch({ fail: fetchFail }),
    fileExists: async (p) => files.has(p),
    listDirFiles: async (d) => dirs.get(d) ?? [],
  });
  return { adapter, storageRoot: '/tmp-zotero-storage' };
}

// ---------- 纯函数单测 ----------

describe('Zotero 适配器：纯函数', () => {
  it('extractYear 解析多种 Zotero 日期格式', () => {
    assert.equal(extractYear('2019'), 2019);
    assert.equal(extractYear('2019-05-03'), 2019);
    assert.equal(extractYear('May 2019'), 2019);
    assert.equal(extractYear(undefined), undefined);
    assert.equal(extractYear('n.d.'), undefined);
  });

  it('makeCitekey 生成确定性 citekey', () => {
    assert.equal(
      makeCitekey({
        title: 'Selective Metal Recovery from Jarosite Residue',
        creators: ['Francesco Di Maria'],
        year: 2019,
      }),
      'dimaria2019selective'
    );
    // 无作者回退标题首词；跳过停用词
    const key = makeCitekey({ title: 'The Study of Things', creators: [], year: 2020 });
    assert.match(key, /^study2020/);
  });

  it('dedupeCitekeys 冲突追加序号且不改首个', () => {
    const base = { title: 'T', key: 'K', itemType: 'journalArticle', creators: [], tags: [], collections: [], attachments: [] };
    const [a, b] = dedupeCitekeys([
      { ...(base as unknown as ZoteroPaper), citekey: 'x2020y', id: 'x2020y' },
      { ...(base as unknown as ZoteroPaper), citekey: 'x2020y', id: 'x2020y' },
    ]);
    assert.equal(a!.citekey, 'x2020y');
    assert.equal(b!.citekey, 'x2020y-2');
    assert.equal(b!.id, 'x2020y-2');
  });
});

// ---------- Local API 通道（mock） ----------

describe('Zotero 适配器：Local API 读取与规范化', () => {
  it('readPapers 规范化标题/作者/年份/摘要/DOI/tags/collections/附件', async () => {
    const { adapter } = makeMockStorageAdapter();
    const health = await adapter.checkHealth();
    assert.equal(health.ok, true);
    assert.equal(health.mode, 'api');

    const { papers, mode } = await adapter.readPapers({ limit: 10 });
    assert.equal(mode, 'api');
    assert.equal(papers.length, 2);

    const first = papers.find((p) => p.key === 'ITEM0001')!;
    assert.equal(first.title, 'Selective Metal Recovery from Jarosite Residue');
    assert.deepEqual(first.creators, ['Francesco Di Maria', 'Inst Organization']);
    assert.equal(first.year, 2019);
    assert.equal(first.abstract, 'Jarosite residue treatment with ionic liquids.');
    assert.equal(first.doi, '10.1021/acssuschemeng.8b05938');
    assert.equal(first.publicationTitle, 'ACS Sustainable Chemistry & Engineering');
    assert.deepEqual(first.tags, ['jarosite', '形态:论文']);
    assert.deepEqual(first.collections, ['AI']);
    assert.equal(first.attachments.length, 1);
    assert.equal(first.attachments[0]!.path, '/tmp-zotero-storage/ATT0001/alpha.pdf');
    assert.equal(first.attachments[0]!.contentType, 'application/pdf');

    const second = papers.find((p) => p.key === 'ITEM0002')!;
    // 无 path 的导入附件降级扫描 storage 目录（跳过 linked_url）
    assert.equal(second.attachments.length, 1);
    assert.equal(second.attachments[0]!.path, '/tmp-zotero-storage/ATT0002/attention paper.pdf');
  });

  it('collection 过滤按名称匹配并递归展开子分类', async () => {
    const { adapter } = makeMockStorageAdapter();
    const { papers, collection } = await adapter.readPapers({ collection: 'AI', limit: 10 });
    assert.equal(collection, 'AI');
    // AI 含子分类 ML：两条都应返回
    assert.equal(papers.length, 2);
    const keys = new Set(papers.map((p) => p.key));
    assert.ok(keys.has('ITEM0001') && keys.has('ITEM0002'));
  });

  it('limit 生效', async () => {
    const { adapter } = makeMockStorageAdapter();
    const { papers } = await adapter.readPapers({ limit: 1 });
    assert.equal(papers.length, 1);
  });

  it('分类不存在时抛出明确错误', async () => {
    const { adapter } = makeMockStorageAdapter();
    await assert.rejects(
      () => adapter.readPapers({ collection: '不存在的分类' }),
      /Zotero 分类不存在/
    );
  });

  it('双通道均不可用时抛 ZoteroUnavailableError 并携带健康报告', async () => {
    const adapter = new ZoteroLocalAdapter({
      apiBaseUrl: API_BASE,
      sqlitePath: '/nonexistent/zotero.sqlite',
      fetchFn: makeMockApiFetch({ fail: true }),
    });
    const health = await adapter.checkHealth();
    assert.equal(health.mode, 'unavailable');
    assert.equal(health.ok, false);
    await assert.rejects(
      () => adapter.readPapers(),
      (e: unknown) => e instanceof ZoteroUnavailableError && e.report.mode === 'unavailable'
    );
  });
});

// ---------- 整库同步（默认 limit 提升至 5000，不再截断 top 100） ----------

describe('Zotero 适配器：整库默认拉取（>100 条不分页截断）', () => {
  function makePaperItem(i: number) {
    return {
      key: `ITEM${String(i).padStart(4, '0')}`,
      meta: { parsedDate: '2020' },
      data: {
        key: `ITEM${String(i).padStart(4, '0')}`,
        itemType: 'journalArticle',
        title: `Paper ${i}`,
        date: '2020',
        creators: [{ firstName: 'A', lastName: `Author${i}` }],
        tags: [],
        collections: [],
      },
    };
  }

  /** 分页 mock：按 URL 中 limit/start 切片返回 130 条 */
  const pagedFetch: typeof fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/users/0/collections')) return jsonResponse([]);
    if (url.includes('/children')) return jsonResponse([]);
    const limit = Number(/limit=(\d+)/.exec(url)?.[1] ?? 100);
    const start = Number(/start=(\d+)/.exec(url)?.[1] ?? 0);
    const all = Array.from({ length: 130 }, (_, i) => makePaperItem(i));
    return jsonResponse(all.slice(start, start + limit));
  }) as typeof fetch;

  it('readPapers() 缺省拉全库（130 条 > 100）', async () => {
    const adapter = new ZoteroLocalAdapter({
      apiBaseUrl: API_BASE,
      sqlitePath: '/nonexistent/zotero.sqlite',
      fetchFn: pagedFetch,
    });
    const { papers, mode } = await adapter.readPapers();
    assert.equal(mode, 'api');
    assert.equal(papers.length, 130);
  });

  it('显式小 limit 依然生效（limit: 1 / limit: 120）', async () => {
    const adapter = new ZoteroLocalAdapter({
      apiBaseUrl: API_BASE,
      sqlitePath: '/nonexistent/zotero.sqlite',
      fetchFn: pagedFetch,
    });
    assert.equal((await adapter.readPapers({ limit: 1 })).papers.length, 1);
    assert.equal((await adapter.readPapers({ limit: 120 })).papers.length, 120);
  });

  it('超大 limit 钳制到 MAX（10000）', async () => {
    const adapter = new ZoteroLocalAdapter({
      apiBaseUrl: API_BASE,
      sqlitePath: '/nonexistent/zotero.sqlite',
      fetchFn: pagedFetch,
    });
    // 130 条全量返回；钳制行为不截断小于 MAX 的库
    const { papers } = await adapter.readPapers({ limit: 999999 });
    assert.equal(papers.length, 130);
  });
});

// ---------- sqlite 降级通道（真实 node:sqlite 夹具） ----------

let DatabaseSync: (new (dbPath: string, options?: { readOnly?: boolean }) => nodeSqlite.DatabaseSync) | null =
  null;
try {
  // Node 22.13+ / 23.4+ 内置；缺失时跳过 sqlite 套件
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  DatabaseSync = null;
}
const sqliteIt = DatabaseSync ? it : it.skip;

describe('Zotero 适配器：sqlite 降级直读', () => {
  let fixtureRoot = '';
  let fixtureDbPath = '';

  before(async () => {
    if (!DatabaseSync) return;
    fixtureRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uniengine-zotero-sqlite-'));
    fixtureDbPath = path.join(fixtureRoot, 'zotero.sqlite');
    const db = new DatabaseSync(fixtureDbPath);
    db.exec(`
      CREATE TABLE itemTypes (itemTypeID INTEGER PRIMARY KEY, typeName TEXT);
      CREATE TABLE items (itemID INTEGER PRIMARY KEY, itemTypeID INTEGER, key TEXT, libraryID INTEGER DEFAULT 1);
      CREATE TABLE fields (fieldID INTEGER PRIMARY KEY, fieldName TEXT);
      CREATE TABLE itemDataValues (valueID INTEGER PRIMARY KEY, value TEXT);
      CREATE TABLE itemData (itemID INTEGER, fieldID INTEGER, valueID INTEGER);
      CREATE TABLE creators (creatorID INTEGER PRIMARY KEY, firstName TEXT, lastName TEXT, fieldMode INTEGER);
      CREATE TABLE itemCreators (itemID INTEGER, creatorID INTEGER, orderIndex INTEGER);
      CREATE TABLE tags (tagID INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE itemTags (itemID INTEGER, tagID INTEGER);
      CREATE TABLE collections (collectionID INTEGER PRIMARY KEY, collectionName TEXT, parentCollectionID INTEGER, key TEXT, libraryID INTEGER DEFAULT 1);
      CREATE TABLE collectionItems (collectionID INTEGER, itemID INTEGER);
      CREATE TABLE itemAttachments (itemID INTEGER PRIMARY KEY, sourceItemID INTEGER, linkMode INTEGER, path TEXT, contentType TEXT);
      CREATE TABLE itemNotes (itemID INTEGER PRIMARY KEY, sourceItemID INTEGER);
      CREATE TABLE deletedItems (itemID INTEGER PRIMARY KEY, dateDeleted TEXT);
    `);
    const insert = (sql: string, ...args: unknown[]) => db.prepare(sql).run(...args);
    insert('INSERT INTO itemTypes VALUES (1, ?), (2, ?), (3, ?)', 'journalArticle', 'attachment', 'note');
    insert('INSERT INTO items (itemID, itemTypeID, key) VALUES (1, 1, ?), (2, 1, ?), (3, 2, ?), (4, 3, ?), (5, 1, ?)',
      'ITEM0001', 'ITEM0002', 'ATT0001', 'NOTE0001', 'ITEMDEL0');
    insert('INSERT INTO fields VALUES (1, ?), (2, ?), (3, ?), (4, ?), (5, ?), (6, ?)',
      'title', 'abstractNote', 'date', 'DOI', 'url', 'publicationTitle');
    // 字段值：item1 完整、item2 仅标题、itemDEL 应被排除
    insert("INSERT INTO itemDataValues VALUES (1, 'Selective Metal Recovery from Jarosite Residue'), (2, 'Jarosite abstract text'), (3, '2019-05-03'), (4, '10.1021/demo'), (5, 'https://doi.org/10.1021/demo'), (6, 'ACS Demo Journal'), (7, 'Attention Is All You Need'), (8, '2021'), (9, 'Deleted Paper')");
    insert('INSERT INTO itemData VALUES (1,1,1),(1,2,2),(1,3,3),(1,4,4),(1,5,5),(1,6,6),(2,1,7),(2,3,8),(5,1,9)');
    insert('INSERT INTO creators VALUES (1, ?, ?, 0), (2, NULL, ?, 1)', 'Francesco', 'Di Maria', 'Inst Organization');
    insert('INSERT INTO itemCreators VALUES (1,1,0),(1,2,1)');
    insert("INSERT INTO tags VALUES (1, 'jarosite'), (2, 'transformer')");
    insert('INSERT INTO itemTags VALUES (1,1),(2,2)');
    insert("INSERT INTO collections (collectionID, collectionName, parentCollectionID, key) VALUES (10, 'AI', NULL, 'COLL001'), (11, 'ML', 10, 'COLL002')");
    insert('INSERT INTO collectionItems VALUES (10,1),(11,2)');
    insert("INSERT INTO itemAttachments VALUES (3, 1, 1, 'storage:alpha.pdf', 'application/pdf')");
    insert('INSERT INTO itemNotes VALUES (4, 1)');
    insert("INSERT INTO deletedItems VALUES (5, '2020-01-01')");

    // 附件 storage 目录
    const attDir = path.join(fixtureRoot, 'storage', 'ATT0001');
    await fs.mkdir(attDir, { recursive: true });
    await fs.writeFile(path.join(attDir, 'alpha.pdf'), '%PDF-1.4 fixture');
    db.close();
  });

  after(async () => {
    if (fixtureRoot) await fs.rm(fixtureRoot, { recursive: true, force: true });
  });

  sqliteIt('API 失败自动降级 sqlite：规范化与附件解析', async () => {
    const adapter = new ZoteroLocalAdapter({
      apiBaseUrl: API_BASE,
      sqlitePath: fixtureDbPath,
      storageDir: path.join(fixtureRoot, 'storage'),
      fetchFn: makeMockApiFetch({ fail: true }),
      timeoutMs: 500,
    });
    const health = await adapter.checkHealth();
    assert.equal(health.mode, 'sqlite');

    const { papers, mode } = await adapter.readPapers({ limit: 10 });
    assert.equal(mode, 'sqlite');
    // itemID 倒序：item2 在前；排除 deleted/attachment/note
    assert.equal(papers.length, 2);
    assert.equal(papers[0]!.key, 'ITEM0002');
    assert.equal(papers[0]!.title, 'Attention Is All You Need');
    assert.equal(papers[0]!.year, 2021);

    const first = papers.find((p) => p.key === 'ITEM0001')!;
    assert.deepEqual(first.creators, ['Francesco Di Maria', 'Inst Organization']);
    assert.equal(first.doi, '10.1021/demo');
    assert.equal(first.abstract, 'Jarosite abstract text');
    assert.deepEqual(first.tags, ['jarosite']);
    assert.deepEqual(first.collections, ['AI']);
    assert.equal(first.attachments.length, 1);
    assert.equal(
      first.attachments[0]!.path,
      path.join(fixtureRoot, 'storage', 'ATT0001', 'alpha.pdf')
    );
    assert.equal(first.attachments[0]!.linkMode, 'imported_file');
  });

  sqliteIt('sqlite 分类过滤（名称/key + 子分类递归）', async () => {
    const adapter = new ZoteroLocalAdapter({
      apiBaseUrl: API_BASE,
      sqlitePath: fixtureDbPath,
      storageDir: path.join(fixtureRoot, 'storage'),
      fetchFn: makeMockApiFetch({ fail: true }),
      timeoutMs: 500,
    });
    const byName = await adapter.readPapers({ collection: 'ML', limit: 10 });
    assert.equal(byName.collection, 'ML');
    assert.deepEqual(byName.papers.map((p) => p.key), ['ITEM0002']);

    // AI 递归含子分类 ML → 两条
    const withChildren = await adapter.readPapers({ collection: 'COLL001', limit: 10 });
    assert.equal(withChildren.papers.length, 2);
  });
});

// ---------- PapersDataset 组装与 DB Kernel 同步 ----------

const fixturePapers: ZoteroPaper[] = [
  {
    id: 'dimaria2019selective',
    citekey: 'dimaria2019selective',
    key: 'ITEM0001',
    itemType: 'journalArticle',
    title: 'Selective Metal Recovery from Jarosite Residue',
    creators: ['Francesco Di Maria', 'Inst Organization'],
    year: 2019,
    abstract: 'Jarosite residue treatment with ionic liquids.',
    doi: '10.1021/demo',
    url: 'https://doi.org/10.1021/demo',
    publicationTitle: 'ACS Demo Journal',
    tags: ['jarosite'],
    collections: ['AI'],
    attachments: [{ path: '/tmp/ATT0001/alpha.pdf', contentType: 'application/pdf', linkMode: 'imported_file', zoteroKey: 'ATT0001' }],
    dateAdded: '2019-06-01T00:00:00Z',
  },
  {
    id: 'vaswani2021attention',
    citekey: 'vaswani2021attention',
    key: 'ITEM0002',
    itemType: 'conferencePaper',
    title: 'Attention Is All You Need',
    creators: ['Ashish Vaswani'],
    year: 2021,
    abstract: undefined,
    tags: ['transformer'],
    collections: [],
    attachments: [],
  },
];

describe('PapersDataset 组装（makeZoteroPapersItem）', () => {
  it('产出通过 assertDatasetItem 强校验的 literature 数据集', () => {
    const item = makeZoteroPapersItem(fixturePapers, { collection: 'AI' });
    const validation = validateDatasetItem(item);
    assert.equal(validation.valid, true, JSON.stringify(validation.errors));
    assert.equal(item.meta.id, 'papers');
    assert.equal(item.meta.category, 'literature');
    assert.equal(item.meta.version, 1);
    assert.deepEqual(item.meta.tags, ['zotero', 'literature', 'papers']);
    const payload = item.payload as { papers: ZoteroPaper[]; clips: unknown[] };
    assert.equal(payload.papers.length, 2);
    assert.deepEqual(payload.clips, []);
    const entry = payload.papers[0] as unknown as { clips: Array<{ id: string; quote: string }> };
    // 摘要转 clip；无摘要条目 clips 为空
    assert.equal(entry.clips[0]!.quote, 'Jarosite residue treatment with ionic liquids.');
    assert.match(entry.clips[0]!.id, /^clip_dimaria2019selective_abstract$/);
    const entry2 = payload.papers[1] as unknown as { clips: unknown[] };
    assert.deepEqual(entry2.clips, []);
  });

  it('previous 元数据续接版本与创建时间', () => {
    const createdAt = Date.parse('2026-01-01T00:00:00Z');
    const item = makeZoteroPapersItem(fixturePapers, {
      previous: { version: 3, createdAt },
    });
    assert.equal(item.meta.version, 4);
    assert.equal(item.meta.createdAt, createdAt);
  });
});

describe('UniDatabase.syncZoteroToPapers（DB Kernel）', () => {
  it('同步落盘 papers.json + 规范路径 + 广播变更事件 + 版本递增', async () => {
    const db = new UniDatabase(); // 内存 VaultFs
    let readCount = 0;
    db.setZoteroSource({
      readPapers: async (opts) => {
        readCount += 1;
        return {
          papers: fixturePapers.slice(0, opts?.limit ?? fixturePapers.length),
          mode: 'api',
          collection: opts?.collection,
        };
      },
    });

    const events: Array<{ type: string; category: string; id: string; version: number }> = [];
    db.hub.onDatasetChanged((event) => {
      events.push({ type: event.type, category: event.category, id: event.id, version: event.version });
    });

    const result = await db.syncZoteroToPapers({ limit: 2 });
    assert.equal(result.id, 'papers');
    assert.equal(result.file, PAPERS_DATASET_URI);
    assert.equal(PAPERS_DATASET_URI, 'unidataset://literature/papers');
    assert.equal(PAPERS_DATASET_FILE, '.unimap/datasets/literature/papers.json');
    assert.equal(result.count, 2);
    assert.equal(result.mode, 'api');
    assert.equal(result.version, 1);
    assert.equal(readCount, 1);

    // 单一真相源：DatasetHub 可加载且载荷完整，不双写旧 .unimap/datasets/literature/papers.json
    const hubItem = await db.hub.loadDataset('literature', 'papers');
    assert.ok(hubItem);
    assert.equal(validateDatasetItem(hubItem).valid, true);
    assert.equal((hubItem.payload as { papers: Array<{ attachments: Array<{ path: string }> }> }).papers.length, 2);
    assert.equal(
      (hubItem.payload as { papers: Array<{ attachments: Array<{ path: string }> }> }).papers[0]!.attachments[0]!.path,
      '/tmp/ATT0001/alpha.pdf'
    );
    assert.equal((hubItem.meta.extra as { source: string }).source, 'zotero');
    assert.equal(hubItem.meta.version, 1);
    assert.equal(await db.hub.fs.exists(PAPERS_DATASET_FILE), false);

    // dataset:updated 变更事件已广播
    assert.equal(events.length, 1);
    assert.equal(events[0]!.type, 'dataset:updated');
    assert.equal(events[0]!.category, 'literature');
    assert.equal(events[0]!.id, 'papers');

    // 二次同步：版本续接为 2，createdAt 不变
    const again = await db.syncZoteroToPapers({ limit: 1 });
    assert.equal(again.version, 2);
    assert.equal(again.count, 1);
    const hubItem2 = await db.hub.loadDataset('literature', 'papers');
    assert.ok(hubItem2);
    assert.equal(hubItem2.meta.version, 2);
    assert.equal(hubItem2.meta.createdAt, hubItem.meta.createdAt);
    db.dispose();
  });
});

// ---------- Gateway RPC（dataset.syncZotero / dataset.zoteroHealth） ----------

describe('Gateway dataset 命名空间：syncZotero / zoteroHealth', () => {
  let vaultRoot = '';
  let gateway: UniGateway | null = null;
  let db: UniDatabase | null = null;

  before(async () => {
    vaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uniengine-zotero-gw-'));
    const vault = await UniVault.open({
      root: vaultRoot,
      registry: new VaultRegistry({ registryPath: path.join(vaultRoot, '.test-registry.json') }),
    });
    db = new UniDatabase({
      fs: new NodeVaultFs(vaultRoot),
      zotero: {
        readPapers: async (opts) => ({
          papers: fixturePapers.slice(0, opts?.limit ?? fixturePapers.length),
          mode: 'sqlite',
          collection: opts?.collection,
        }),
      },
    });
    gateway = new UniGateway({ services: { vault, db } });
    mountThinClientNamespaces(gateway);
  });

  after(async () => {
    await gateway?.dispose();
    db?.dispose();
    await fs.rm(vaultRoot, { recursive: true, force: true });
  });

  it('dataset.syncZotero 端到端落盘至 KernelDatasetStore（DB + Pointer Kernel，无旧 JSON 双写）', async () => {
    const response = await gateway!.handle({
      id: 'req-1',
      ns: 'dataset',
      method: 'syncZotero',
      params: { limit: 2 },
    });
    assert.equal(response.ok, true, JSON.stringify(response.error));
    const result = response.result as {
      id: string;
      file: string;
      pointerId?: string;
      count: number;
      mode: string;
    };
    assert.equal(result.id, 'papers');
    assert.equal(result.file, 'unidataset://literature/papers');
    assert.ok(result.pointerId && result.pointerId.startsWith('ptr:'));
    assert.equal(result.count, 2);
    assert.equal(result.mode, 'sqlite');

    // 经 dataset.read RPC 读取新真相源
    const readResp = await gateway!.handle({
      id: 'req-1-read',
      ns: 'dataset',
      method: 'read',
      params: { category: 'literature', id: 'papers' },
    });
    assert.equal(readResp.ok, true, JSON.stringify(readResp.error));
    const raw = readResp.result as { meta: { category: string }; payload: { papers: unknown[] } };
    assert.equal(raw.meta.category, 'literature');
    assert.equal(raw.payload.papers.length, 2);
    assert.equal(validateDatasetItem(raw).valid, true);

    // 确认不再向旧双路径写入裂脑 JSON 文件
    await assert.rejects(
      fs.access(path.join(vaultRoot, '.unimap', 'datasets', 'literature', 'papers.json')),
      /ENOENT/
    );
    await assert.rejects(
      fs.access(path.join(vaultRoot, '.unidataset', 'datasets', 'literature', 'papers.json')),
      /ENOENT/
    );
  });

  it('dataset.syncZotero 校验非法 limit', async () => {
    const response = await gateway!.handle({
      id: 'req-2',
      ns: 'dataset',
      method: 'syncZotero',
      params: { limit: -3 },
    });
    assert.equal(response.ok, false);
    assert.equal(response.error?.code, 'INVALID_PARAMS');
  });

  it('dataset.zoteroHealth 返回双通道健康报告', async () => {
    const response = await gateway!.handle({
      id: 'req-3',
      ns: 'dataset',
      method: 'zoteroHealth',
      params: {},
    });
    assert.equal(response.ok, true);
    const report = response.result as { mode: string; message: string };
    assert.ok(['api', 'sqlite', 'unavailable'].includes(report.mode));
    assert.equal(typeof report.message, 'string');
  });
});

// ---------- 真实探针（本机 Zotero 存在时执行，缺失时优雅通过） ----------

describe('Zotero 适配器：真实探针', () => {
  it('checkHealth 返回真实可用性；可用时 readPapers 读取真实文献', async () => {
    const adapter = new ZoteroLocalAdapter({ timeoutMs: 5000 });
    const health = await adapter.checkHealth();
    assert.equal(typeof health.apiAlive, 'boolean');
    assert.equal(typeof health.sqliteAvailable, 'boolean');
    assert.ok(['api', 'sqlite', 'unavailable'].includes(health.mode));
    if (!health.ok) {
      // 本机无 Zotero：不可用时必须给出明确提示
      assert.match(health.message, /Zotero 不可用/);
      return;
    }
    const { papers, mode } = await adapter.readPapers({ limit: 3 });
    assert.equal(mode, health.mode === 'api' ? 'api' : 'sqlite');
    for (const paper of papers) {
      assert.ok(paper.key && paper.title, '真实条目应含 key 与 title');
      assert.ok(paper.citekey && paper.id, '真实条目应含 citekey/id');
    }
  });
});
