/**
 * UniEngine - DB Sub-Engine（DB 管理核）
 *
 * - 强模式 Table-DB 与 Graph-DB 门面（包装 @uni/unidataset DatasetHub，
 *   保存前经 assertDatasetItem 强校验，落盘 .unidataset/datasets/）
 * - 通信信件与记忆库统管（包装 @uni/uniagents CommunicationMemoryEngine：
 *   写入、可见性退化、目标待办转化、5 类检索、丢失缓冲区归档）
 * - In-Flight 自写抑制网关（WriteSuppressor）集成，防止磁盘事件死循环
 */
import {
  DatasetHub,
  KernelDatasetStore,
  MemoryVaultFs,
  ZoteroLocalAdapter,
  assertDatasetItem,
  computeContentHash,
  createKernelDatasetFs,
  datasetAliasFor,
} from '../dataset/index.js';
import type {
  DatasetItem,
  IVaultFileSystem,
  TableColumn,
  TableRow,
  ZoteroAttachmentRef,
  ZoteroPaper,
  ZoteroPaperSource,
  ZoteroReadOptions,
  ZoteroSourceMode,
} from '../dataset/index.js';
import type { EngineKernels } from '../kernels/index.js';
import {
  CommunicationMemoryEngine,
  EntityEngine,
  TelemetryCollector,
} from '../agents/index.js';
import type {
  AgentEntityInstance,
  CommunicationMemoryEntry,
  IMemoryPersistenceAdapter,
  LostBufferEntry,
  MemoryQueryParams,
  MemoryVisibility,
  ReplyExpectation,
} from '../agents/index.js';

export interface UniDatabaseOptions {
  /** 底层 Vault 文件系统（缺省内存文件系统） */
  fs?: IVaultFileSystem;
  /** 复用已有 DatasetHub（缺省基于 fs 创建） */
  hub?: DatasetHub;
  /** 通信和记忆引擎（缺省独立创建） */
  memory?: CommunicationMemoryEngine;
  /** 通信记忆持久化适配器（缺省纯内存；当未显式传入 memory 时自动挂接） */
  memoryPersistence?: IMemoryPersistenceAdapter;
  /** Agent 实体引擎（缺省独立创建） */
  entityEngine?: EntityEngine;
  /** 遥测采集器（缺省独立创建） */
  telemetry?: TelemetryCollector;
  /** DatasetHub 会话标识 */
  sessionId?: string;
  /** Zotero 读取源注入（缺省内置 ZoteroLocalAdapter：Local API 优先，sqlite 降级） */
  zotero?: ZoteroPaperSource;
  /** Kernel 数据集统一持久层（唯一权威真相源：DB Kernel + Pointer Kernel） */
  datasetStore?: KernelDatasetStore;
  /** 可选注入 EngineKernels（未传 datasetStore 时自动构建 KernelDatasetStore） */
  kernels?: EngineKernels;
}

/** 历史 PapersDataset 落盘路径常量（仅保留用于兼容导出与旧数据迁移参考） */
export const PAPERS_DATASET_FILE = '.unimap/datasets/literature/papers.json';
/** PapersDataset 统一 Pointer URI */
export const PAPERS_DATASET_URI = 'unidataset://literature/papers';

export interface TableQuery {
  id: string;
  /** 行过滤：cells 子集全等匹配（值深度比较） */
  rowFilter?: Record<string, unknown>;
  /** 列投影（column key 白名单） */
  columns?: string[];
  /** 排序 */
  sort?: { columnKey: string; direction?: 'asc' | 'desc' };
  /** 截断条数 */
  limit?: number;
}

export interface TableQueryResult {
  meta: { id: string; title: string; version: number; updatedAt: number };
  columns: Array<{ id: string; key: string; label: string; type: string }>;
  rows: TableRow[];
  total: number;
}

export interface GraphNodeView {
  id: string;
  label: string;
  category?: string;
  properties?: Record<string, unknown>;
}

export interface GraphEdgeView {
  id: string;
  source: string;
  target: string;
  label?: string;
  kind?: string;
  directed: boolean;
  weight?: number;
}

export interface GraphQueryResult {
  meta: { id: string; title: string; version: number; updatedAt: number };
  nodes: GraphNodeView[];
  edges: GraphEdgeView[];
  clusters?: Array<{ id: string; label: string; nodeIds: string[] }>;
}

export interface GraphNeighborhoodOptions {
  depth?: number;
  direction?: 'out' | 'in' | 'both';
}

export interface GraphNeighborhoodResult {
  root: string;
  nodes: GraphNodeView[];
  edges: GraphEdgeView[];
}

export interface GraphPathResult {
  found: boolean;
  path: string[];
  distance: number;
}

export interface WriteMemoryInput {
  senderId: string;
  receiverId?: string;
  topic: string;
  content: string;
  visibility?: 'private' | 'peer' | 'public';
  expectation?: {
    required?: boolean;
    expectedKind?: 'none' | 'ack' | 'answer' | 'artifact' | 'decision';
    deadlineMs?: number;
    prompt?: string;
  };
  embedding?: number[];
  tags?: string[];
  metadata?: Record<string, unknown>;
}

export interface MemoryQueryInput {
  id?: string;
  textSearch?: string;
  regexPattern?: string;
  vectorQuery?: { vector: number[]; topK?: number; minScore?: number };
  sqlQuery?: string;
  filter?: {
    senderId?: string;
    receiverId?: string;
    visibility?: 'private' | 'peer' | 'public';
    isGoalOrTodo?: boolean;
    includeArchived?: boolean;
    status?: 'ACTIVE' | 'ARCHIVED' | 'LOST_BUFFER';
  };
}

export interface MakeTableItemInput {
  id: string;
  title: string;
  columns: Array<{ id?: string; key: string; label: string; type?: TableColumn['type'] }>;
  rows: TableRow[];
  tags?: string[];
}

export interface MakeGraphItemInput {
  id: string;
  title: string;
  nodes: GraphNodeView[];
  edges: GraphEdgeView[];
  clusters?: Array<{ id: string; label: string; nodeIds: string[] }>;
  tags?: string[];
}

// ---------- Zotero → PapersDataset 同步 ----------

/** PapersDataset 内单篇文献条目（含 clips / 元数据 / 附件路径） */
export interface PaperEntry {
  /** 稳定条目 id（citekey） */
  id: string;
  citekey: string;
  /** Zotero 条目 key */
  zoteroKey: string;
  itemType: string;
  title: string;
  creators: string[];
  year?: number;
  abstract?: string;
  doi?: string;
  url?: string;
  publicationTitle?: string;
  tags: string[];
  collections: string[];
  attachments: ZoteroAttachmentRef[];
  /** 摘要摘录 clip（有 abstract 时生成一条） */
  clips: Array<{ id: string; quote: string; tags?: string[] }>;
  dateAdded?: string;
}

/** PapersDataset 载荷：literature 强模式超集（citation+clips 保底，papers 为文献清单） */
export interface PapersDatasetPayload {
  citation: { title: string; authors: string[]; venue?: string };
  clips: [];
  papers: PaperEntry[];
  source: {
    system: 'zotero';
    syncedAt: number;
    collection?: string;
    count: number;
  };
}

export interface SyncZoteroOptions extends ZoteroReadOptions {
  /** 注入读取源（缺省使用内置 ZoteroLocalAdapter：Local API 优先，sqlite 降级） */
  adapter?: ZoteroPaperSource;
  /** 可选注入目标 KernelDatasetStore（唯一权威真相源） */
  datasetStore?: KernelDatasetStore;
}

export interface SyncZoteroResult {
  id: 'papers';
  /** 数据集权威坐标（`unidataset://literature/papers`） */
  file: string;
  /** DatasetHub / Kernel 坐标（与 `file` 一致，单一真相源） */
  hubFile: string;
  /** Pointer Kernel 全局节点 ID（挂载 KernelDatasetStore 时返回） */
  pointerId?: string;
  count: number;
  mode: ZoteroSourceMode;
  version: number;
  syncedAt: number;
  collection?: string;
}

/** 强模式 Papers 数据集工厂：Zotero 文献清单 → 合法 DatasetItem<'literature'> */
export function makeZoteroPapersItem(
  papers: ZoteroPaper[],
  options: { collection?: string; previous?: { version?: number; createdAt?: number } } = {}
): DatasetItem<'literature'> {
  const ts = Date.now();
  const collection = options.collection;
  const entries: PaperEntry[] = papers.map((paper) => ({
    id: paper.citekey,
    citekey: paper.citekey,
    zoteroKey: paper.key,
    itemType: paper.itemType,
    title: paper.title,
    creators: paper.creators,
    year: paper.year,
    abstract: paper.abstract,
    doi: paper.doi,
    url: paper.url,
    publicationTitle: paper.publicationTitle,
    tags: paper.tags,
    collections: paper.collections,
    attachments: paper.attachments,
    clips: paper.abstract
      ? [{ id: `clip_${paper.citekey}_abstract`, quote: paper.abstract, tags: ['abstract'] }]
      : [],
    dateAdded: paper.dateAdded,
  }));
  const payload: PapersDatasetPayload = {
    citation: {
      title: collection ? `Zotero Papers (${collection})` : 'Zotero Papers Library',
      authors: [],
      venue: 'Zotero 本地文献库',
    },
    clips: [],
    papers: entries,
    source: { system: 'zotero', syncedAt: ts, collection, count: entries.length },
  };
  return {
    meta: {
      id: 'papers',
      category: 'literature',
      title: collection ? `Zotero 文献库 · ${collection}` : 'Zotero 文献库',
      version: (options.previous?.version ?? 0) + 1,
      createdAt: options.previous?.createdAt ?? ts,
      updatedAt: ts,
      schemaVersion: '1.0.0',
      tags: ['zotero', 'literature', 'papers'],
      extra: {
        source: 'zotero',
        collection,
        syncedAt: ts,
        paperCount: entries.length,
      },
    },
    payload,
  };
}


function nowMeta(id: string, title: string) {
  const ts = Date.now();
  return {
    id,
    category: 'tables' as const,
    title,
    version: 1,
    createdAt: ts,
    updatedAt: ts,
    schemaVersion: '1.0.0',
  };
}

/** 强模式 Table 数据集工厂（生成即合法的 DatasetItem<'tables'>） */
export function makeTableItem(input: MakeTableItemInput): DatasetItem<'tables'> {
  return {
    meta: { ...nowMeta(input.id, input.title), tags: input.tags },
    payload: {
      columns: input.columns.map((c, i) => ({
        id: c.id ?? `col_${c.key}_${i}`,
        key: c.key,
        label: c.label,
        type: c.type ?? 'text',
      })),
      rows: input.rows,
    },
  };
}

/** 强模式 Graph 数据集工厂 */
export function makeGraphItem(input: MakeGraphItemInput): DatasetItem<'graphs'> {
  const ts = Date.now();
  return {
    meta: {
      id: input.id,
      category: 'graphs',
      title: input.title,
      version: 1,
      createdAt: ts,
      updatedAt: ts,
      schemaVersion: '1.0.0',
      tags: input.tags,
    },
    payload: {
      nodes: input.nodes.map((n) => ({
        id: n.id,
        label: n.label,
        category: n.category,
        properties: n.properties,
      })),
      edges: input.edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        label: e.label,
        kind: (e.kind as never) ?? undefined,
        directed: e.directed,
        weight: e.weight,
      })),
      clusters: input.clusters,
    },
  };
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function compareCellValues(a: unknown, b: unknown): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}

/**
 * UniDatabase：强模式 Table-DB / Graph-DB 与通信记忆库的统一门面
 */
export class UniDatabase {
  public readonly hub: DatasetHub;
  public readonly datasetStore?: KernelDatasetStore;
  public readonly memory: CommunicationMemoryEngine;
  public readonly entities: EntityEngine;
  public readonly telemetry: TelemetryCollector;

  private zoteroAdapter: ZoteroPaperSource | undefined;

  constructor(options: UniDatabaseOptions = {}) {
    const resolvedStore =
      options.datasetStore ?? (options.kernels ? new KernelDatasetStore(options.kernels) : undefined);
    this.datasetStore = resolvedStore;
    const baseFs = options.fs ?? new MemoryVaultFs();
    const effectiveFs = resolvedStore ? createKernelDatasetFs(baseFs, resolvedStore) : baseFs;
    this.hub =
      options.hub ?? new DatasetHub({ fs: effectiveFs, sessionId: options.sessionId });
    this.memory =
      options.memory ??
      new CommunicationMemoryEngine(
        options.memoryPersistence ? { persistence: options.memoryPersistence } : {}
      );
    this.entities = options.entityEngine ?? new EntityEngine();
    this.telemetry = options.telemetry ?? new TelemetryCollector();
    this.zoteroAdapter = options.zotero;
  }

  /** 替换 Zotero 读取源（测试 / 自定义通道注入） */
  public setZoteroSource(source: ZoteroPaperSource | undefined): void {
    this.zoteroAdapter = source;
  }

  /** In-Flight 自写抑制器（来自 DatasetHub） */
  public get suppressor() {
    return this.hub.suppressor;
  }

  // ---------- 强模式 Table-DB ----------

  /** 保存多维表（保存前经 assertDatasetItem 强校验，非法载荷直接抛错） */
  public async saveTable(item: DatasetItem<'tables'>): Promise<{ id: string; version: number }> {
    await this.hub.saveDataset(item);
    return { id: item.meta.id, version: item.meta.version };
  }

  public async deleteTable(id: string): Promise<{ id: string; deleted: boolean }> {
    const existed = (await this.queryTable({ id })) !== null;
    if (!existed) return { id, deleted: false };
    await this.hub.deleteDataset('tables', id);
    return { id, deleted: true };
  }

  /** 查询多维表（行过滤 / 列投影 / 排序 / 截断）；表不存在返回 null */
  public async queryTable(query: TableQuery): Promise<TableQueryResult | null> {
    const item = await this.hub.loadDataset('tables', query.id);
    if (!item) return null;

    const payload = item.payload as { columns: TableColumn[]; rows: TableRow[] };
    let rows = payload.rows.slice();

    if (query.rowFilter) {
      rows = rows.filter((row) =>
        Object.entries(query.rowFilter!).every(([k, v]) => k in row.cells && deepEqual(row.cells[k], v))
      );
    }

    if (query.sort) {
      const { columnKey, direction = 'asc' } = query.sort;
      const sign = direction === 'desc' ? -1 : 1;
      rows.sort((a, b) => sign * compareCellValues(a.cells[columnKey], b.cells[columnKey]));
    }

    if (query.limit !== undefined && query.limit >= 0) {
      rows = rows.slice(0, query.limit);
    }

    let columns = payload.columns;
    let projectedRows = rows;
    if (query.columns) {
      const allow = new Set(query.columns);
      columns = payload.columns.filter((c) => allow.has(c.key));
      projectedRows = rows.map((r) => ({
        id: r.id,
        cells: Object.fromEntries(Object.entries(r.cells).filter(([k]) => allow.has(k))),
        ...(r.cellTypes && {
          cellTypes: Object.fromEntries(Object.entries(r.cellTypes).filter(([k]) => allow.has(k))),
        }),
      }));
    }

    return {
      meta: {
        id: item.meta.id,
        title: item.meta.title,
        version: item.meta.version,
        updatedAt: item.meta.updatedAt,
      },
      columns: columns.map((c) => ({ id: c.id, key: c.key, label: c.label, type: c.type })),
      rows: projectedRows,
      total: payload.rows.length,
    };
  }

  // ---------- Graph-DB ----------

  public async saveGraph(item: DatasetItem<'graphs'>): Promise<{ id: string; version: number }> {
    await this.hub.saveDataset(item);
    return { id: item.meta.id, version: item.meta.version };
  }

  public async queryGraph(id: string): Promise<GraphQueryResult | null> {
    const item = await this.hub.loadDataset('graphs', id);
    if (!item) return null;
    const payload = item.payload as {
      nodes: GraphNodeView[];
      edges: GraphEdgeView[];
      clusters?: GraphQueryResult['clusters'];
    };
    return {
      meta: {
        id: item.meta.id,
        title: item.meta.title,
        version: item.meta.version,
        updatedAt: item.meta.updatedAt,
      },
      nodes: payload.nodes.map((n) => ({
        id: n.id,
        label: n.label,
        category: n.category,
        properties: n.properties,
      })),
      edges: payload.edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        label: e.label,
        kind: e.kind,
        directed: e.directed,
        weight: e.weight,
      })),
      clusters: payload.clusters,
    };
  }

  /** 图邻域检索：从 nodeId 出发按方向与深度做 BFS，返回诱导子图 */
  public async graphNeighborhood(
    id: string,
    nodeId: string,
    options: GraphNeighborhoodOptions = {}
  ): Promise<GraphNeighborhoodResult | null> {
    const graph = await this.queryGraph(id);
    if (!graph) return null;

    const nodeIds = new Set(graph.nodes.map((n) => n.id));
    if (!nodeIds.has(nodeId)) return null;

    const depth = options.depth ?? 1;
    const direction = options.direction ?? 'both';

    const adjacency = new Map<string, GraphEdgeView[]>();
    for (const edge of graph.edges) {
      if (direction === 'out' || direction === 'both') {
        adjacency.set(edge.source, [...(adjacency.get(edge.source) ?? []), edge]);
      }
      if (direction === 'in' || direction === 'both') {
        adjacency.set(edge.target, [...(adjacency.get(edge.target) ?? []), edge]);
      }
    }

    const visited = new Set<string>([nodeId]);
    const edges = new Map<string, GraphEdgeView>();
    let frontier = [nodeId];
    for (let d = 0; d < depth; d += 1) {
      const next: string[] = [];
      for (const current of frontier) {
        for (const edge of adjacency.get(current) ?? []) {
          edges.set(edge.id, edge);
          const neighbor = edge.source === current ? edge.target : edge.source;
          if (!visited.has(neighbor) && nodeIds.has(neighbor)) {
            visited.add(neighbor);
            next.push(neighbor);
          }
        }
      }
      frontier = next;
    }

    const nodeMap = new Map(graph.nodes.map((n) => [n.id, n] as const));
    return {
      root: nodeId,
      nodes: Array.from(visited).map((nid) => nodeMap.get(nid)!),
      edges: Array.from(edges.values()),
    };
  }

  /** 图最短路径（无权 BFS，忽略方向） */
  public async graphShortestPath(
    id: string,
    fromNodeId: string,
    toNodeId: string
  ): Promise<GraphPathResult> {
    const graph = await this.queryGraph(id);
    if (!graph) return { found: false, path: [], distance: -1 };

    const adjacency = new Map<string, string[]>();
    for (const edge of graph.edges) {
      adjacency.set(edge.source, [...(adjacency.get(edge.source) ?? []), edge.target]);
      adjacency.set(edge.target, [...(adjacency.get(edge.target) ?? []), edge.source]);
    }

    const queue: string[] = [fromNodeId];
    const parents = new Map<string, string>([[fromNodeId, '']]);
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current === toNodeId) {
        const path: string[] = [];
        let cursor = toNodeId;
        while (cursor) {
          path.unshift(cursor);
          cursor = parents.get(cursor) ?? '';
        }
        return { found: true, path, distance: path.length - 1 };
      }
      for (const neighbor of adjacency.get(current) ?? []) {
        if (!parents.has(neighbor)) {
          parents.set(neighbor, current);
          queue.push(neighbor);
        }
      }
    }
    return { found: false, path: [], distance: -1 };
  }

  // ---------- Zotero → PapersDataset 同步 ----------

  /**
   * 从本地 Zotero 仓库同步文献为 PapersDataset（id: 'papers'）：
   * 1. Local API 优先读取（未启动自动降级 sqlite 直读），规范化为文献清单
   * 2. 组装强模式 DatasetItem<'literature'>（含 clips / 元数据 / 附件路径）
   * 3. 单一真相源落盘：写入 KernelDatasetStore（DB Kernel + Pointer Kernel `unidataset://literature/papers`）
   *    并经 DatasetHub 广播 `dataset:updated` 变更事件（彻底消除旧双路径 JSON 裂脑写入）
   */
  public async syncZoteroToPapers(options: SyncZoteroOptions = {}): Promise<SyncZoteroResult> {
    const adapter = options.adapter ?? this.zoteroAdapter ?? new ZoteroLocalAdapter({web:this.datasetStore?.kernels.web});
    const { papers, mode, collection } = await adapter.readPapers({
      collection: options.collection,
      limit: options.limit,
    });

    const targetStore = options.datasetStore ?? this.datasetStore;

    // 版本续接：从唯一真相源读取已有 papers 元信息
    let previous: { version?: number; createdAt?: number } | undefined;
    if (targetStore) {
      const existing = targetStore.read('literature', 'papers') as
        | { meta?: { version?: number; createdAt?: number } }
        | null;
      if (existing?.meta) {
        previous = { version: existing.meta.version, createdAt: existing.meta.createdAt };
      }
    } else {
      const existing = await this.hub.loadDataset('literature', 'papers').catch(() => null);
      if (existing) {
        previous = { version: existing.meta.version, createdAt: existing.meta.createdAt };
      }
    }

    const item = makeZoteroPapersItem(papers, { collection, previous });

    let pointerId: string | undefined;
    if (targetStore && targetStore === this.datasetStore) {
      // hub.fs 已透明桥接至 KernelDatasetStore：单次落盘 DB + Pointer 并广播 dataset:updated
      await this.hub.saveDataset(item);
      pointerId = targetStore.getPointerId('literature', 'papers') ?? undefined;
    } else if (targetStore) {
      // 外部注入 KernelDatasetStore：强校验后单次写入 DB + Pointer（绝不双写磁盘 JSON）
      assertDatasetItem(item);
      const saved = targetStore.save('literature', 'papers', item);
      pointerId = saved.pointerId;
    } else {
      // 纯内存独立 UniDatabase：单写 DatasetHub
      await this.hub.saveDataset(item);
    }

    const uri = datasetAliasFor('literature', 'papers');
    return {
      id: 'papers',
      file: uri,
      hubFile: uri,
      pointerId,
      count: papers.length,
      mode,
      version: item.meta.version,
      syncedAt: item.meta.updatedAt,
      collection,
    };
  }

  // ---------- 通信信件与记忆库统管 ----------

  private resolveSender(senderId: string): AgentEntityInstance {
    const existing = this.entities.getAgentInstance(senderId);
    if (existing) return existing;

    const ts = Date.now();
    return {
      id: senderId,
      pointer: {
        uri: `uniagent://entity/${encodeURIComponent(senderId)}`,
        kind: 'map_node',
        title: `External Caller (${senderId})`,
        containerName: 'UniGateway External Callers',
        containerId: 'unigateway_external',
        timestamp: ts,
      },
      declaration: {
        typeName: 'ExternalSystem',
        displayName: `External Caller (${senderId})`,
        description: 'UniGateway 外部调用方合成实体（非集群托管 Agent）',
        model: { provider: 'external', model: 'n/a' },
        availableMcps: [],
        enabledHooks: [],
        enabledExtensions: [],
      },
      createdAt: ts,
      status: 'IDLE',
    };
  }

  /**
   * 写入记忆或发送信件：
   * - 仅自身可见（private / 无接收方 / 收发同体）时退化内部记忆
   * - 携带回信要求（expectation.required）时转化为目标与待办
   */
  public async writeMemory(input: WriteMemoryInput): Promise<CommunicationMemoryEntry> {
    return await this.memory.writeEntry({
      sender: this.resolveSender(input.senderId),
      receiverId: input.receiverId,
      topic: input.topic,
      content: input.content,
      visibility: input.visibility as MemoryVisibility | undefined,
      expectation: input.expectation as Partial<ReplyExpectation> | undefined,
      embedding: input.embedding,
      tags: input.tags,
      metadata: input.metadata,
    });
  }

  /** 5 类检索：按 ID 直读 / 模糊 / 正则 / 向量 / SQL 条件 */
  public queryMemory(params: MemoryQueryInput): CommunicationMemoryEntry[] {
    const query = params as MemoryQueryParams;
    return this.memory.query(query);
  }

  /** 归档入丢失缓冲区（保留期后自动清理） */
  public async archiveMemory(id: string, retentionMs?: number): Promise<{ ok: boolean }> {
    return { ok: this.memory.archiveToLostBuffer(id, retentionMs) };
  }

  public async restoreMemory(id: string): Promise<{ ok: boolean }> {
    return { ok: this.memory.restoreFromLostBuffer(id) };
  }

  public listLostBuffer(): LostBufferEntry[] {
    return this.memory.listLostBuffer();
  }

  public purgeExpiredLostBuffer(): number {
    return this.memory.purgeExpiredLostBuffer();
  }

  // ---------- In-Flight 自写抑制网关 ----------

  /** 登记一次在途写入（写盘前调用）；返回内容指纹 */
  public recordInFlightWrite(vaultRelativePath: string, content: unknown): string {
    const hash = computeContentHash(content);
    this.suppressor.recordWrite(vaultRelativePath, hash);
    return hash;
  }

  /** 判定磁盘事件是否为自写回声（命中即消费一条抑制记录） */
  public isSelfWriteEcho(vaultRelativePath: string, content: unknown): boolean {
    return this.suppressor.isSuppressed(vaultRelativePath, computeContentHash(content));
  }

  public dispose(): void {
    this.hub.dispose();
  }
}

export { graphManifest, createGraphPlugin, graphEditorScope, type GraphActor, type GraphOptions } from '../abstract/graph/index.js';
