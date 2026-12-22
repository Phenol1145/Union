/**
 * Zotero 本地文献仓库适配器
 *
 * 双通道读取本地 Zotero 库并规范化为 ZoteroPaper：
 * - 通道 1（优先）：Zotero 7 Local API（默认 http://localhost:23119）
 * - 通道 2（降级）：直读 ~/Zotero/zotero.sqlite（复制到临时目录后只读打开，
 *   规避 Zotero 运行时的 WAL 锁；依赖 Node 内置 node:sqlite，缺失时明确提示）
 *
 * 附件路径解析：storage:<name> → <storageDir>/<attachmentKey>/<name>；
 * 无 path 的导入附件降级扫描 storage 目录内首个 PDF。
 */
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

// ---------- 对外契约 ----------

export interface ZoteroAttachmentRef {
  /** 解析后的本地绝对路径（storage: 前缀已展开） */
  path: string;
  contentType?: string;
  linkMode?: string;
  /** 附件自身的 Zotero 条目 key（storage 目录名） */
  zoteroKey?: string;
}

export interface ZoteroPaper {
  /** 稳定条目 id（基于 citekey） */
  id: string;
  citekey: string;
  /** Zotero 条目 key（8 位） */
  key: string;
  itemType: string;
  title: string;
  creators: string[];
  year?: number;
  abstract?: string;
  doi?: string;
  url?: string;
  publicationTitle?: string;
  tags: string[];
  /** 所属分类名称（含父分类展开后的名字） */
  collections: string[];
  attachments: ZoteroAttachmentRef[];
  dateAdded?: string;
}

export type ZoteroSourceMode = 'api' | 'sqlite';

export interface ZoteroReadResult {
  papers: ZoteroPaper[];
  mode: ZoteroSourceMode;
  collection?: string;
}

export interface ZoteroReadOptions {
  /** 按分类过滤（名称或 key；含子分类递归） */
  collection?: string;
  /** 最多返回条目数 */
  limit?: number;
}

export interface ZoteroHealthReport {
  /** 至少一个通道可用 */
  ok: boolean;
  mode: ZoteroSourceMode | 'unavailable';
  apiAlive: boolean;
  sqliteAvailable: boolean;
  apiBaseUrl: string;
  sqlitePath: string;
  message: string;
}

/** Zotero 全部通道不可用时抛出（携带健康报告便于上层提示） */
export class ZoteroUnavailableError extends Error {
  public readonly report: ZoteroHealthReport;

  constructor(report: ZoteroHealthReport) {
    super(report.message);
    this.name = 'ZoteroUnavailableError';
    this.report = report;
  }
}

/** 最小读取源接口（UniDatabase.syncZoteroToPapers 依赖注入用） */
export interface ZoteroPaperSource {
  readPapers(options?: ZoteroReadOptions): Promise<ZoteroReadResult>;
}

export interface ZoteroAdapterOptions {
  /** Local API 基址（默认 http://localhost:23119） */
  apiBaseUrl?: string;
  /** sqlite 路径（默认 ~/Zotero/zotero.sqlite） */
  sqlitePath?: string;
  /** 附件 storage 目录（默认 ~/Zotero/storage） */
  storageDir?: string;
  /** UniFlowEngine 传输或测试替身。未配置时仅可使用本地 SQLite */
  fetchFn?: typeof fetch;
  web?: import('../kernels/web/index.js').WebKernel;
  /** 单请求超时毫秒（默认 5000；健康探活取其一半） */
  timeoutMs?: number;
  /** 文件存在性探针（测试可注入） */
  fileExists?: (absPath: string) => Promise<boolean>;
  /** 目录列举探针（测试可注入） */
  listDirFiles?: (absDir: string) => Promise<string[]>;
}

// ---------- 内部线格式 ----------

interface ApiItemData {
  key?: string;
  itemType?: string;
  title?: string;
  date?: string;
  DOI?: string;
  url?: string;
  abstractNote?: string;
  publicationTitle?: string;
  bookTitle?: string;
  dateAdded?: string;
  creators?: Array<{ firstName?: string; lastName?: string; name?: string }>;
  tags?: Array<{ tag?: string }>;
  collections?: string[];
}

interface ApiItem {
  key?: string;
  meta?: { parsedDate?: string };
  data?: ApiItemData;
}

interface ApiChild {
  key?: string;
  data?: {
    linkMode?: string;
    path?: string;
    contentType?: string;
    itemType?: string;
  };
}

interface CollectionNode {
  key: string;
  name: string;
  parentKey?: string | false;
}

interface SqliteDbLike {
  prepare(sql: string): {
    all(...args: unknown[]): unknown[];
    get(...args: unknown[]): unknown;
  };
  close(): void;
}

export const DEFAULT_ZOTERO_API_BASE = 'http://localhost:23119';

/** 缺省拉取上限：整库同步（PaperVault 分页浏览），不再截断在 top 100 */
export const DEFAULT_ZOTERO_LIMIT = 5000;
/** 单次同步硬上限（显式传更大 limit 时钳制） */
export const MAX_ZOTERO_LIMIT = 10000;

function defaultZoteroPaths(): { sqlitePath: string; storageDir: string } {
  const zoteroRoot = path.join(os.homedir(), 'Zotero');
  return {
    sqlitePath: path.join(zoteroRoot, 'zotero.sqlite'),
    storageDir: path.join(zoteroRoot, 'storage'),
  };
}

// ---------- 工具 ----------

/** 从 Zotero date 字段（'2019' / '2019-05-03' / 'May 2019'）提取年份 */
export function extractYear(date: string | undefined): number | undefined {
  if (!date) return undefined;
  const match = /(\d{4})/.exec(date);
  if (!match) return undefined;
  const year = Number.parseInt(match[1]!, 10);
  return Number.isFinite(year) && year > 1000 && year < 3000 ? year : undefined;
}

/** 姓氏前缀粒子（van der Vorst / Di Maria / de la Cruz 等复合姓氏） */
const SURNAME_PARTICLES = new Set([
  'van', 'von', 'de', 'der', 'den', 'del', 'della', 'di', 'da', 'la', 'le', 'du',
  'el', 'al', 'bin', 'ibn', 'ter', 'ten', "d'", "l'",
]);

/** 提取格式化作者名中的复合姓氏（从末尾向前吸收粒子前缀） */
function extractSurname(fullName: string): string {
  const tokens = fullName.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return '';
  let start = tokens.length - 1;
  while (start > 0 && SURNAME_PARTICLES.has(tokens[start - 1]!.toLowerCase())) {
    start -= 1;
  }
  return tokens.slice(start).join('');
}

/** 生成确定性伪 citekey：<首作者姓|首标题词><年份><首标题实词> */
export function makeCitekey(input: {
  title: string;
  creators: string[];
  year?: number;
}): string {
  const firstCreator = input.creators[0]?.trim() ?? '';
  const surname = firstCreator ? extractSurname(firstCreator) : '';
  const words = Array.from(input.title.matchAll(/[\p{L}\p{N}]{2,}/gu)).map((m) => m[0]);
  const stop = new Set(['the', 'and', 'for', 'with', 'from', 'onto', 'into', 'via', 'using', '基于', '研究']);
  const contentWords = words.filter((w) => !stop.has(w.toLowerCase()));
  // 无作者时以首个实词充当姓氏位
  const namePart = surname || contentWords[0] || words[0] || 'paper';
  const wordPart = contentWords[0] ?? words[0] ?? '';
  const raw = `${namePart}${input.year ?? ''}${wordPart}`.toLowerCase();
  return raw.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 60) || 'paper';
}

function formatCreator(creator: { firstName?: string; lastName?: string; name?: string }): string {
  if (creator.name) return creator.name;
  return `${creator.firstName ?? ''} ${creator.lastName ?? ''}`.trim();
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await fn(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

// ---------- 适配器 ----------

export class ZoteroLocalAdapter implements ZoteroPaperSource {
  private readonly apiBase: string;
  private readonly sqlitePath: string;
  private readonly storageDir: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly fileExists: (absPath: string) => Promise<boolean>;
  private readonly listDirFiles: (absDir: string) => Promise<string[]>;

  constructor(options: ZoteroAdapterOptions = {}) {
    const defaults = defaultZoteroPaths();
    this.apiBase = (options.apiBaseUrl ?? DEFAULT_ZOTERO_API_BASE).replace(/\/+$/, '');
    this.sqlitePath = options.sqlitePath ?? defaults.sqlitePath;
    this.storageDir = options.storageDir ?? defaults.storageDir;
    this.fetchFn = options.fetchFn ?? (async (url, init) => {
      if (!options.web) throw new Error('UniFlowEngine 网络服务未配置');
      const reply = await options.web.fetchRaw(String(url),{signal:init?.signal ?? undefined});
      return new Response(reply.bodyText,{status:reply.status});
    });
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.fileExists = options.fileExists ?? (async (p) => {
      try {
        await fs.access(p);
        return true;
      } catch {
        return false;
      }
    });
    this.listDirFiles = options.listDirFiles ?? (async (dir) => {
      try {
        return (await fs.readdir(dir)).map((name) => path.join(dir, name));
      } catch {
        return [];
      }
    });
  }

  // ---------- 健康探活 ----------

  public async checkHealth(): Promise<ZoteroHealthReport> {
    const apiAlive = await this.probeApi();
    const sqliteAvailable = await this.fileExists(this.sqlitePath);
    const mode: ZoteroHealthReport['mode'] = apiAlive ? 'api' : sqliteAvailable ? 'sqlite' : 'unavailable';
    const message =
      mode === 'api'
        ? 'Zotero Local API 在线'
        : mode === 'sqlite'
          ? `Local API 未启动，将降级直读 ${this.sqlitePath}`
          : `Zotero 不可用：Local API(${this.apiBase}) 未响应且未找到 ${this.sqlitePath}，请启动 Zotero 桌面端或确认路径`;
    return {
      ok: mode !== 'unavailable',
      mode,
      apiAlive,
      sqliteAvailable,
      apiBaseUrl: this.apiBase,
      sqlitePath: this.sqlitePath,
      message,
    };
  }

  private async probeApi(): Promise<boolean> {
    try {
      await this.apiRequest(`/api/users/0/items?limit=1`, Math.min(this.timeoutMs, 2500));
      return true;
    } catch {
      return false;
    }
  }

  // ---------- 读取入口（API 优先 → sqlite 降级） ----------

  public async readPapers(options: ZoteroReadOptions = {}): Promise<ZoteroReadResult> {
    try {
      return await this.readFromApi(options);
    } catch (apiError) {
      const report = await this.checkHealth();
      if (report.mode === 'sqlite') {
        try {
          return await this.readFromSqlite(options);
        } catch (sqliteError) {
          throw new ZoteroUnavailableError({
            ...report,
            message: `Zotero 双通道读取失败：API(${this.errText(apiError)})；sqlite(${this.errText(sqliteError)})`,
          });
        }
      }
      if (report.mode === 'api') {
        // 探活通过但业务读取失败（如分类不存在），如实上抛
        throw apiError;
      }
      throw new ZoteroUnavailableError(report);
    }
  }

  // ---------- 通道 1：Local API ----------

  private async apiRequest<T>(pathname: string, timeoutMs = this.timeoutMs): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchFn(`${this.apiBase}${pathname}`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        throw new Error(`Local API HTTP ${res.status}: ${pathname}`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  private async readFromApi(options: ZoteroReadOptions): Promise<ZoteroReadResult> {
    const limit = this.normalizeLimit(options.limit);
    const collectionTree = await this.apiRequest<CollectionNode[]>(
      `/api/users/0/collections?format=json`
    ).then((raw) =>
      (Array.isArray(raw) ? raw : []).map((c) => ({
        key: c.key ?? '',
        name: (c as unknown as { data?: { name?: string } }).data?.name ?? c.name ?? '',
        parentKey: (c as unknown as { data?: { parentCollection?: string | false } }).data
          ?.parentCollection,
      }))
    );

    let collectionKeys: string[] | null = null;
    let collectionName: string | undefined;
    if (options.collection) {
      collectionKeys = expandCollectionKeys(collectionTree, options.collection);
      if (collectionKeys.length === 0) {
        throw new Error(`Zotero 分类不存在: ${options.collection}`);
      }
      const primaryKey = collectionKeys[0]!;
      collectionName =
        collectionTree.find((c) => c.key === primaryKey)?.name ?? options.collection;
    }

    const nameByKey = new Map(collectionTree.map((c) => [c.key, c.name] as const));

    const itemTypeFilter = `itemType=${encodeURIComponent('-attachment || note')}`;
    // Local API 实测会忽略 itemType 过滤（返回 note/attachment 混合流），
    // 因此按窗口分页拉取、规范化后计数，凑满 limit 或耗尽为止
    const fetchPapersPaged = async (listPath: string): Promise<ZoteroPaper[]> => {
      const collected: ZoteroPaper[] = [];
      const windowSize = Math.min(Math.max(limit, 50), 100);
      let start = 0;
      // start 为原始条目游标（含被过滤的 note/attachment），上限放宽到 MAX 的 10 倍防死循环
      while (collected.length < limit && start < MAX_ZOTERO_LIMIT * 10) {
        const items = await this.apiRequest<ApiItem[]>(
          `${listPath}?format=json&limit=${windowSize}&start=${start}&${itemTypeFilter}`
        ).catch(() => [] as ApiItem[]);
        const batch = Array.isArray(items) ? items : [];
        if (batch.length === 0) break;
        for (const item of batch) {
          if (collected.length >= limit) break;
          const paper = this.normalizeApiItem(item, nameByKey);
          if (paper) collected.push(paper);
        }
        if (batch.length < windowSize) break; // 已到末页
        start += batch.length;
      }
      return collected;
    };

    let papers: ZoteroPaper[];
    if (collectionKeys) {
      // /collections/<key>/items 不递归子分类：对展开后的每个 key 分页拉取后合并去重
      const expandedKeys = collectionKeys;
      const grouped = await mapLimit(expandedKeys, 4, (key) =>
        fetchPapersPaged(
          `/api/users/0/collections/${encodeURIComponent(key)}/items/top`
        )
      );
      const seen = new Set<string>();
      papers = [];
      for (const group of grouped) {
        for (const paper of group) {
          if (!seen.has(paper.key)) {
            seen.add(paper.key);
            papers.push(paper);
          }
        }
      }
      papers = papers.slice(0, limit);
    } else {
      papers = await fetchPapersPaged(`/api/users/0/items/top`);
    }

    await mapLimit(papers, 4, async (paper) => {
      const children = await this.apiRequest<ApiChild[]>(
        `/api/users/0/items/${encodeURIComponent(paper.key)}/children?format=json`
      ).catch(() => [] as ApiChild[]);
      paper.attachments = await this.extractApiAttachments(children);
    });

    return { papers: dedupeCitekeys(papers), mode: 'api', collection: collectionName };
  }

  private normalizeApiItem(item: ApiItem, nameByKey: Map<string, string>): ZoteroPaper | null {
    const data = item.data;
    if (!data || !item.key || !data.title || data.itemType === 'attachment' || data.itemType === 'note') {
      return null;
    }
    const creators = (data.creators ?? []).map(formatCreator).filter(Boolean);
    const year = extractYear(item.meta?.parsedDate) ?? extractYear(data.date);
    const citekey = makeCitekey({ title: data.title, creators, year });
    return {
      id: citekey,
      citekey,
      key: item.key,
      itemType: data.itemType ?? 'journalArticle',
      title: data.title,
      creators,
      year,
      abstract: data.abstractNote || undefined,
      doi: data.DOI || undefined,
      url: data.url || undefined,
      publicationTitle:
        data.publicationTitle || data.bookTitle || undefined,
      tags: (data.tags ?? []).map((t) => t.tag ?? '').filter(Boolean),
      collections: (data.collections ?? [])
        .map((key) => nameByKey.get(key))
        .filter((name): name is string => Boolean(name)),
      attachments: [],
      dateAdded: data.dateAdded,
    };
  }

  private async extractApiAttachments(children: ApiChild[]): Promise<ZoteroAttachmentRef[]> {
    const refs: ZoteroAttachmentRef[] = [];
    for (const child of children) {
      const data = child.data;
      if (!data || !child.key || data.itemType === 'note') continue;
      if (data.linkMode === 'linked_url') continue;
      const resolved = await this.resolveAttachmentPath(child.key, data.path, data.linkMode);
      if (!resolved) continue;
      refs.push({
        path: resolved,
        contentType: data.contentType,
        linkMode: data.linkMode,
        zoteroKey: child.key,
      });
    }
    return refs;
  }

  /** storage:name → storageDir/<attachmentKey>/<name>；无 path 导入附件扫描 storage 目录 */
  private async resolveAttachmentPath(
    attachmentKey: string,
    rawPath: string | undefined,
    linkMode: string | undefined
  ): Promise<string | null> {
    if (rawPath && !rawPath.startsWith('storage:')) {
      return rawPath;
    }
    const storageItemDir = path.join(this.storageDir, attachmentKey);
    if (rawPath) {
      const candidate = path.join(storageItemDir, rawPath.slice('storage:'.length));
      if (await this.fileExists(candidate)) return candidate;
    }
    if (linkMode && !linkMode.startsWith('imported')) return null;
    // 降级：扫描附件 storage 目录（优先 PDF），覆盖 API 未回传 path 的导入附件
    const files = await this.listDirFiles(storageItemDir);
    const regular = files.filter((f) => !f.startsWith('.'));
    const pdf = regular.find((f) => f.toLowerCase().endsWith('.pdf'));
    return pdf ?? regular[0] ?? null;
  }

  // ---------- 通道 2：sqlite 直读 ----------

  private async readFromSqlite(options: ZoteroReadOptions): Promise<ZoteroReadResult> {
    const limit = this.normalizeLimit(options.limit);
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'uniengine-zotero-'));
    try {
      const dbFile = await this.snapshotSqliteTo(temp);
      const sqlite = await this.openSqlite(dbFile);
      try {
        return await this.querySqlite(sqlite, options, limit);
      } finally {
        try {
          sqlite.close();
        } catch {
          // 已关闭
        }
      }
    } finally {
      await fs.rm(temp, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** 复制 zotero.sqlite（含 -wal/-shm）到临时目录，规避运行时锁 */
  private async snapshotSqliteTo(tempDir: string): Promise<string> {
    const target = path.join(tempDir, 'zotero.sqlite');
    await fs.copyFile(this.sqlitePath, target);
    for (const suffix of ['-wal', '-shm']) {
      try {
        await fs.copyFile(`${this.sqlitePath}${suffix}`, `${target}${suffix}`);
      } catch {
        // 无对应文件
      }
    }
    return target;
  }

  private async openSqlite(dbFile: string): Promise<SqliteDbLike> {
    let sqliteModule: { DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => SqliteDbLike };
    try {
      sqliteModule = (await import('node:sqlite')) as unknown as typeof sqliteModule;
    } catch {
      throw new Error('当前 Node 运行时不支持 node:sqlite（需 Node 22.13+ / 23.4+）');
    }
    return new sqliteModule.DatabaseSync(dbFile, { readOnly: true });
  }

  private async querySqlite(
    db: SqliteDbLike,
    options: ZoteroReadOptions,
    limit: number
  ): Promise<ZoteroReadResult> {
    const all = <T>(sql: string): T[] => db.prepare(sql).all() as T[];

    const collections = all<{
      collectionID: number;
      collectionName: string;
      parentCollectionID: number | null;
      key: string;
    }>('SELECT collectionID, collectionName, parentCollectionID, key FROM collections');
    const collectionTree: CollectionNode[] = collections.map((c) => ({
      key: c.key,
      name: c.collectionName,
      parentKey:
        collections.find((p) => p.collectionID === c.parentCollectionID)?.key ?? undefined,
    }));

    const types = new Map(
      all<{ itemTypeID: number; typeName: string }>('SELECT itemTypeID, typeName FROM itemTypes').map(
        (t) => [t.itemTypeID, t.typeName] as const
      )
    );

    const fieldNameById = new Map(
      all<{ fieldID: number; fieldName: string }>('SELECT fieldID, fieldName FROM fields').map(
        (f) => [f.fieldID, f.fieldName] as const
      )
    );
    const fieldValues = new Map<number, Map<string, string>>();
    const valueById = new Map(
      all<{ valueID: number; value: string }>('SELECT valueID, value FROM itemDataValues').map(
        (v) => [v.valueID, v.value] as const
      )
    );
    for (const row of all<{ itemID: number; fieldID: number; valueID: number }>(
      'SELECT itemID, fieldID, valueID FROM itemData'
    )) {
      const value = valueById.get(row.valueID);
      const fieldName = fieldNameById.get(row.fieldID);
      if (value === undefined || !fieldName) continue;
      const bag = fieldValues.get(row.itemID) ?? new Map<string, string>();
      bag.set(fieldName, value);
      fieldValues.set(row.itemID, bag);
    }

    const tagNameById = new Map(
      this.selectTagNames(db).map((t) => [t.tagID, t.name] as const)
    );
    const tagsByItem = new Map<number, string[]>();
    for (const row of all<{ itemID: number; tagID: number }>(
      'SELECT itemID, tagID FROM itemTags'
    )) {
      const name = tagNameById.get(row.tagID);
      if (!name) continue;
      const list = tagsByItem.get(row.itemID) ?? [];
      list.push(name);
      tagsByItem.set(row.itemID, list);
    }

    const creatorsByItem = new Map<number, string[]>();
    for (const row of all<{
      itemID: number;
      firstName: string | null;
      lastName: string | null;
      fieldMode: number | null;
    }>(
      'SELECT ic.itemID, c.firstName, c.lastName, c.fieldMode FROM itemCreators ic ' +
        'JOIN creators c ON c.creatorID = ic.creatorID ORDER BY ic.orderIndex'
    )) {
      const formatted =
        row.fieldMode === 1 && row.lastName
          ? row.lastName
          : `${row.firstName ?? ''} ${row.lastName ?? ''}`.trim();
      if (!formatted) continue;
      const list = creatorsByItem.get(row.itemID) ?? [];
      list.push(formatted);
      creatorsByItem.set(row.itemID, list);
    }

    const collectionsByItem = new Map<number, string[]>();
    const itemCollections = all<{ itemID: number; collectionID: number }>(
      'SELECT itemID, collectionID FROM collectionItems'
    );
    for (const row of itemCollections) {
      const collection = collections.find((c) => c.collectionID === row.collectionID);
      if (!collection) continue;
      const list = collectionsByItem.get(row.itemID) ?? [];
      list.push(collection.collectionName);
      collectionsByItem.set(row.itemID, list);
    }

    const attachmentsBySource = new Map<number, ZoteroAttachmentRef[]>();
    // Zotero 7 用 parentItemID，旧版用 sourceItemID：按实际列名自适应
    const attachmentParentCol = this.tableColumn(db, 'itemAttachments', [
      'parentItemID',
      'sourceItemID',
    ]);
    for (const row of all<{
      attID: number;
      attKey: string;
      sourceItemID: number;
      path: string | null;
      contentType: string | null;
      linkMode: number;
    }>(
      `SELECT ia.itemID AS attID, i.key AS attKey, ia.${attachmentParentCol} AS sourceItemID, ` +
        'ia.path, ia.contentType, ia.linkMode ' +
        'FROM itemAttachments ia JOIN items i ON i.itemID = ia.itemID ' +
        `WHERE ia.${attachmentParentCol} IS NOT NULL`
    )) {
      const ref = await this.resolveSqliteAttachment(row);
      if (!ref) continue;
      const list = attachmentsBySource.get(row.sourceItemID) ?? [];
      list.push(ref);
      attachmentsBySource.set(row.sourceItemID, list);
    }

    let allowedItemIds: Set<number> | null = null;
    let collectionName: string | undefined;
    if (options.collection) {
      const matched =
        collections.find((c) => c.key === options.collection) ??
        collections.find((c) => c.collectionName === options.collection);
      if (!matched) {
        throw new Error(`Zotero 分类不存在: ${options.collection}`);
      }
      collectionName = matched.collectionName;
      const allowedKeys = new Set(expandCollectionKeys(collectionTree, matched.key));
      const allowedCollectionIds = new Set(
        collections.filter((c) => allowedKeys.has(c.key)).map((c) => c.collectionID)
      );
      allowedItemIds = new Set(
        itemCollections
          .filter((row) => allowedCollectionIds.has(row.collectionID))
          .map((row) => row.itemID)
      );
    }

    const candidateItems = all<{ itemID: number; key: string; itemTypeID: number }>(
      'SELECT itemID, key, itemTypeID FROM items WHERE itemID NOT IN (SELECT itemID FROM deletedItems)'
    ).sort((a, b) => b.itemID - a.itemID);
    const papers: ZoteroPaper[] = [];
    for (const item of candidateItems) {
      if (papers.length >= limit) break;
      const typeName = types.get(item.itemTypeID) ?? '';
      // 仅顶层条目：Zotero 中只有 attachment / note 可作为子项，类型过滤即可
      if (typeName === 'attachment' || typeName === 'note') continue;
      if (allowedItemIds && !allowedItemIds.has(item.itemID)) continue;
      const fields = fieldValues.get(item.itemID) ?? new Map<string, string>();
      const title = fields.get('title');
      if (!title) continue;
      const creators = creatorsByItem.get(item.itemID) ?? [];
      const year = extractYear(fields.get('date'));
      const citekey = makeCitekey({ title, creators, year });
      papers.push({
        id: citekey,
        citekey,
        key: item.key,
        itemType: typeName || 'journalArticle',
        title,
        creators,
        year,
        abstract: fields.get('abstractNote') || undefined,
        doi: fields.get('DOI') || undefined,
        url: fields.get('url') || undefined,
        publicationTitle:
          fields.get('publicationTitle') || fields.get('bookTitle') || undefined,
        tags: tagsByItem.get(item.itemID) ?? [],
        collections: collectionsByItem.get(item.itemID) ?? [],
        attachments: attachmentsBySource.get(item.itemID) ?? [],
        dateAdded: undefined,
      });
    }

    return { papers: dedupeCitekeys(papers), mode: 'sqlite', collection: collectionName };
  }

  /** 探测表的实际列名（按候选顺序返回首个命中；全缺失时抛错） */
  private tableColumn(db: SqliteDbLike, table: string, candidates: string[]): string {
    const rows = db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as Array<{
      name: string;
    }>;
    const columns = new Set(rows.map((r) => r.name));
    const hit = candidates.find((c) => columns.has(c));
    if (!hit) {
      throw new Error(`表 ${table} 缺少列（期望 ${candidates.join('/')} 之一）`);
    }
    return hit;
  }

  /** 兼容 Zotero 新旧 schema：tags.name（5+）与 tags.tagName（旧版） */
  private selectTagNames(db: SqliteDbLike): Array<{ tagID: number; name: string }> {
    try {
      return db.prepare('SELECT tagID, name FROM tags').all() as Array<{
        tagID: number;
        name: string;
      }>;
    } catch {
      return db.prepare('SELECT tagID, tagName AS name FROM tags').all() as Array<{
        tagID: number;
        name: string;
      }>;
    }
  }

  private async resolveSqliteAttachment(row: {
    attKey: string;
    path: string | null;
    contentType: string | null;
    linkMode: number;
  }): Promise<ZoteroAttachmentRef | null> {
    const linkModeName = ['linked_file', 'imported_file', 'imported_url', 'linked_url'][row.linkMode];
    if (linkModeName === 'linked_url') return null;
    const resolved = await this.resolveAttachmentPath(
      row.attKey,
      row.path ?? undefined,
      linkModeName
    );
    if (!resolved) return null;
    return {
      path: resolved,
      contentType: row.contentType ?? undefined,
      linkMode: linkModeName,
      zoteroKey: row.attKey,
    };
  }

  private normalizeLimit(limit: number | undefined): number {
    if (limit === undefined) return DEFAULT_ZOTERO_LIMIT;
    if (!Number.isFinite(limit) || limit <= 0) {
      throw new Error(`limit 必须为正整数: ${limit}`);
    }
    return Math.min(Math.floor(limit), MAX_ZOTERO_LIMIT);
  }

  private errText(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
  }
}

// ---------- 共享辅助 ----------

/** 名称或 key 精确匹配分类，并递归展开全部子分类 key（含自身） */
export function expandCollectionKeys(tree: CollectionNode[], query: string): string[] {
  const target =
    tree.find((c) => c.key === query) ?? tree.find((c) => c.name === query);
  if (!target) return [];
  const keys = new Set<string>([target.key]);
  for (;;) {
    const before = keys.size;
    for (const node of tree) {
      if (node.parentKey && keys.has(node.parentKey) && !keys.has(node.key)) {
        keys.add(node.key);
      }
    }
    if (keys.size === before) break;
  }
  return Array.from(keys);
}

/** citekey 去重：冲突时追加 -2/-3 序号 */
export function dedupeCitekeys(papers: ZoteroPaper[]): ZoteroPaper[] {
  const seen = new Map<string, number>();
  return papers.map((paper) => {
    const count = seen.get(paper.citekey) ?? 0;
    seen.set(paper.citekey, count + 1);
    if (count === 0) return paper;
    const citekey = `${paper.citekey}-${count + 1}`;
    return { ...paper, citekey, id: citekey };
  });
}
