/**
 * UniEngine - Global Tiered Cache Service（全局分级缓存服务）
 *
 * 三级缓存体系：
 *   L1 MemoryHotCache      内存热数据缓存池：LRU 淘汰 + TTL 过期回收 +
 *                          高频 AST/Dataset 内存引用直通（引用零拷贝、固定开销计账）
 *   L2 RelationIndexCache  关系与索引缓存：向量相似度结果、分词词频、图谱连通分量
 *   L3 SnapshotCache       离线快照持久化：每个 Pointer 一份离线兜底 snapshot，
 *                          支持 Write-Through（写穿同步）与脏标记（markDirty / flushDirty）
 *
 * 全层输出统计遥测（CacheStats）：命中率、驱逐次数、内存开销。
 *
 * 契约原则：纯 TypeScript（零 Node / DOM 依赖）；持久化经 SnapshotStore
 * 适配器注入（默认 InMemorySnapshotStore，可换 IndexedDB / 文件系统实现）。
 */

/* ------------------------------------------------------------------ *
 * 通用：内存开销估算
 * ------------------------------------------------------------------ */

/** 直通引用的固定计账开销（字节；引用本体不计入，避免大 AST 虚增账面） */
export const DIRECT_REFERENCE_OVERHEAD_BYTES = 16;

/** 粗估任意可序列化值的内存开销（字节） */
export function estimateValueBytes(value: unknown): number {
  if (value === null || value === undefined) return 8;
  switch (typeof value) {
    case 'boolean':
      return 4;
    case 'number':
      return 8;
    case 'string':
      return 16 + value.length * 2;
    case 'object': {
      if (Array.isArray(value)) {
        let total = 16;
        for (const item of value) total += estimateValueBytes(item);
        return total;
      }
      let total = 24;
      for (const entry of Object.entries(value as Record<string, unknown>)) {
        total += 16 + entry[0].length * 2 + estimateValueBytes(entry[1]);
      }
      return total;
    }
    default:
      return 8;
  }
}

/* ------------------------------------------------------------------ *
 * 统计遥测
 * ------------------------------------------------------------------ */

/** 单层缓存统计 */
export interface CacheTierStats {
  /** 命中次数 */
  hits: number;
  /** 未命中次数 */
  misses: number;
  /** 命中率（0~1；无访问记 0） */
  hitRate: number;
  /** LRU/TTL 驱逐次数 */
  evictions: number;
  /** 当前条目数 */
  size: number;
  /** 当前内存开销估算（字节；直通引用仅计固定开销） */
  memoryBytes: number;
}

/** 分级缓存全局统计 */
export interface TieredCacheStats {
  l1: CacheTierStats;
  l2: { namespaces: Record<string, CacheTierStats>; totals: CacheTierStats };
  l3: SnapshotCacheStats;
  total: {
    hits: number;
    misses: number;
    hitRate: number;
    evictions: number;
    memoryBytes: number;
  };
}

function emptyTierStats(): CacheTierStats {
  return { hits: 0, misses: 0, hitRate: 0, evictions: 0, size: 0, memoryBytes: 0 };
}

/* ------------------------------------------------------------------ *
 * LRU + TTL 基础容器
 * ------------------------------------------------------------------ */

export interface LruTtlCacheOptions<V> {
  /** 最大条目数（超出按 LRU 淘汰最久未用者） */
  maxSize?: number;
  /** 默认 TTL（毫秒；0 或缺省表示永不过期） */
  ttlMs?: number;
  /** 时钟注入（测试用） */
  now?: () => number;
  /** 单条内存开销估算（缺省 estimateValueBytes） */
  estimateSize?: (key: string, value: V) => number;
}

interface CacheEntry<V> {
  value: V;
  /** 过期时刻（毫秒；0 表示永不过期） */
  expiresAt: number;
  /** 直通引用标记（内存开销仅计固定值） */
  direct: boolean;
  bytes: number;
}

/**
 * LRU + TTL 缓存容器（Map 插入序即 LRU 序：最近使用者置于尾部）。
 */
export class LruTtlCache<V> {
  private entries = new Map<string, CacheEntry<V>>();
  private readonly maxSize: number;
  private readonly ttlMs: number;
  private readonly nowFn: () => number;
  private readonly estimateSize: (key: string, value: V) => number;
  private readonly statsData = { hits: 0, misses: 0, evictions: 0 };

  constructor(options: LruTtlCacheOptions<V> = {}) {
    this.maxSize = Math.max(1, Math.trunc(options.maxSize ?? 1024));
    this.ttlMs = Math.max(0, options.ttlMs ?? 0);
    this.nowFn = options.now ?? (() => Date.now());
    this.estimateSize = options.estimateSize ?? ((_key, value) => estimateValueBytes(value));
  }

  /** 读取（LRU 提权 + TTL 校验 + 命中/未命中计账） */
  public get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      this.statsData.misses++;
      return undefined;
    }
    if (entry.expiresAt > 0 && entry.expiresAt <= this.nowFn()) {
      this.entries.delete(key);
      this.statsData.evictions++;
      this.statsData.misses++;
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.statsData.hits++;
    return entry.value;
  }

  /** 读取但不提权、不计账（内省用） */
  public peek(key: string): V | undefined {
    const entry = this.entries.get(key);
    return entry?.value;
  }

  public has(key: string): boolean {
    return this.peek(key) !== undefined;
  }

  /** 写入（options.ttlMs=0 显式永不过期；options.direct 直通引用计账） */
  public set(key: string, value: V, options: { ttlMs?: number; direct?: boolean } = {}): this {
    this.entries.delete(key);
    const ttl = options.ttlMs !== undefined ? Math.max(0, options.ttlMs) : this.ttlMs;
    const direct = options.direct === true;
    const bytes = direct ? DIRECT_REFERENCE_OVERHEAD_BYTES : this.estimateSize(key, value);
    this.entries.set(key, { value, expiresAt: ttl > 0 ? this.nowFn() + ttl : 0, direct, bytes });
    while (this.entries.size > this.maxSize) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
      this.statsData.evictions++;
    }
    return this;
  }

  public delete(key: string): boolean {
    return this.entries.delete(key);
  }

  public clear(): void {
    this.entries.clear();
  }

  /** LRU 序键列表（最久未用在前） */
  public keys(): string[] {
    return [...this.entries.keys()];
  }

  public get size(): number {
    return this.entries.size;
  }

  public stats(): CacheTierStats {
    const { hits, misses, evictions } = this.statsData;
    let memoryBytes = 0;
    for (const entry of this.entries.values()) memoryBytes += entry.bytes;
    return {
      hits,
      misses,
      hitRate: hits + misses > 0 ? hits / (hits + misses) : 0,
      evictions,
      size: this.entries.size,
      memoryBytes,
    };
  }

  public resetStats(): void {
    this.statsData.hits = 0;
    this.statsData.misses = 0;
    this.statsData.evictions = 0;
  }
}

/* ------------------------------------------------------------------ *
 * L1：内存热数据缓存池
 * ------------------------------------------------------------------ */

export interface MemoryHotCacheOptions {
  maxSize?: number;
  ttlMs?: number;
  now?: () => number;
}

/**
 * L1 内存热数据缓存池：
 *  - set/setDirect：普通值 vs 高频 AST/Dataset 内存引用直通（零拷贝、固定开销计账）
 */
export class MemoryHotCache {
  private readonly cache: LruTtlCache<unknown>;

  constructor(options: MemoryHotCacheOptions = {}) {
    this.cache = new LruTtlCache<unknown>({
      maxSize: options.maxSize ?? 256,
      ttlMs: options.ttlMs ?? 0,
      now: options.now,
    });
  }

  /** 写入普通热数据 */
  public set<T>(key: string, value: T, options: { ttlMs?: number } = {}): this {
    this.cache.set(key, value, { ttlMs: options.ttlMs });
    return this;
  }

  /**
   * 内存引用直通：高频 AST / Dataset 等大对象按引用收编，
   * 不做拷贝、内存开销仅计 DIRECT_REFERENCE_OVERHEAD_BYTES。
   */
  public setDirect<T>(key: string, reference: T, options: { ttlMs?: number } = {}): this {
    this.cache.set(key, reference, { ttlMs: options.ttlMs, direct: true });
    return this;
  }

  /** setDirect 的语义别名：AST 根引用直通 */
  public setAst(key: string, ast: unknown, options?: { ttlMs?: number }): this {
    return this.setDirect(key, ast, options);
  }

  /** setDirect 的语义别名：Dataset 表引用直通 */
  public setDataset(key: string, dataset: unknown, options?: { ttlMs?: number }): this {
    return this.setDirect(key, dataset, options);
  }

  public get<T = unknown>(key: string): T | undefined {
    return this.cache.get(key) as T | undefined;
  }

  public peek<T = unknown>(key: string): T | undefined {
    return this.cache.peek(key) as T | undefined;
  }

  public delete(key: string): boolean {
    return this.cache.delete(key);
  }

  public clear(): void {
    this.cache.clear();
  }

  public get size(): number {
    return this.cache.size;
  }

  public stats(): CacheTierStats {
    return this.cache.stats();
  }

  public resetStats(): void {
    this.cache.resetStats();
  }
}

/* ------------------------------------------------------------------ *
 * L2：关系与索引缓存
 * ------------------------------------------------------------------ */

/** 向量相似度匹配项 */
export interface VectorMatch {
  uri: string;
  score: number;
}

/** L2 命名空间（可扩展） */
export type RelationNamespace = 'vector' | 'tokenfreq' | 'graph' | (string & {});

export interface RelationIndexCacheOptions {
  /** 各命名空间容量（缺省统一 128） */
  maxSize?: number;
  /** 各命名空间 TTL（毫秒；0 永不过期） */
  ttlMs?: number;
  now?: () => number;
}

/**
 * L2 关系与索引缓存：向量相似度结果 / 分词词频 / 图谱连通分量。
 * 每个命名空间独立 LRU+TTL 容器与独立统计。
 */
export class RelationIndexCache {
  private namespaces = new Map<string, LruTtlCache<unknown>>();

  private readonly maxSize: number;
  private readonly ttlMs: number;
  private readonly now?: () => number;

  constructor(options: RelationIndexCacheOptions = {}) {
    this.maxSize = options.maxSize ?? 128;
    this.ttlMs = options.ttlMs ?? 0;
    this.now = options.now;
  }

  private tier(namespace: RelationNamespace): LruTtlCache<unknown> {
    let cache = this.namespaces.get(namespace);
    if (!cache) {
      cache = new LruTtlCache<unknown>({ maxSize: this.maxSize, ttlMs: this.ttlMs, now: this.now });
      this.namespaces.set(namespace, cache);
    }
    return cache;
  }

  /** 向量相似度结果 */
  public setVectorResult(queryKey: string, matches: VectorMatch[], options: { ttlMs?: number } = {}): this {
    return this.set('vector', queryKey, matches, options);
  }

  public getVectorResult(queryKey: string): VectorMatch[] | undefined {
    return this.get('vector', queryKey) as VectorMatch[] | undefined;
  }

  /** 分词词频 */
  public setTokenFrequencies(docKey: string, freq: Record<string, number>, options: { ttlMs?: number } = {}): this {
    return this.set('tokenfreq', docKey, freq, options);
  }

  public getTokenFrequencies(docKey: string): Record<string, number> | undefined {
    return this.get('tokenfreq', docKey) as Record<string, number> | undefined;
  }

  /** 图谱连通分量（components[i] 为一个连通分量的节点 id 集） */
  public setGraphComponents(graphKey: string, components: string[][], options: { ttlMs?: number } = {}): this {
    return this.set('graph', graphKey, components, options);
  }

  public getGraphComponents(graphKey: string): string[][] | undefined {
    return this.get('graph', graphKey) as string[][] | undefined;
  }

  /** 命名空间通用读写 */
  public set(namespace: RelationNamespace, key: string, value: unknown, options: { ttlMs?: number } = {}): this {
    this.tier(namespace).set(key, value, options);
    return this;
  }

  public get(namespace: RelationNamespace, key: string): unknown {
    return this.tier(namespace).get(key);
  }

  public delete(namespace: RelationNamespace, key: string): boolean {
    return this.tier(namespace).delete(key);
  }

  public clear(): void {
    for (const cache of this.namespaces.values()) cache.clear();
  }

  /** 分命名空间统计 + 汇总 */
  public stats(): { namespaces: Record<string, CacheTierStats>; totals: CacheTierStats } {
    const namespaces: Record<string, CacheTierStats> = {};
    const totals = emptyTierStats();
    for (const [name, cache] of this.namespaces) {
      const s = cache.stats();
      namespaces[name] = s;
      totals.hits += s.hits;
      totals.misses += s.misses;
      totals.evictions += s.evictions;
      totals.size += s.size;
      totals.memoryBytes += s.memoryBytes;
    }
    totals.hitRate = totals.hits + totals.misses > 0 ? totals.hits / (totals.hits + totals.misses) : 0;
    return { namespaces, totals };
  }

  public resetStats(): void {
    for (const cache of this.namespaces.values()) cache.resetStats();
  }
}

/* ------------------------------------------------------------------ *
 * L3：离线快照持久化（Snapshot Cache）
 * ------------------------------------------------------------------ */

/** 快照持久化适配器（可接 IndexedDB / 文件系统 / 内存） */
export interface SnapshotStore {
  load(uri: string): Record<string, unknown> | null;
  store(uri: string, snapshot: Record<string, unknown>): void;
  remove(uri: string): void;
  keys(): string[];
  clear(): void;
}

/** 内存快照仓（默认适配器；亦作为离线测试替身） */
export class InMemorySnapshotStore implements SnapshotStore {
  private data = new Map<string, Record<string, unknown>>();

  public load(uri: string): Record<string, unknown> | null {
    return this.data.get(uri) ?? null;
  }

  public store(uri: string, snapshot: Record<string, unknown>): void {
    this.data.set(uri, snapshot);
  }

  public remove(uri: string): void {
    this.data.delete(uri);
  }

  public keys(): string[] {
    return [...this.data.keys()];
  }

  public clear(): void {
    this.data.clear();
  }

  public get size(): number {
    return this.data.size;
  }
}

/** L3 统计 */
export interface SnapshotCacheStats {
  /** 内存层与持久层合计快照数（以内存层键数计） */
  snapshots: number;
  /** 脏标记数（内存新于持久层） */
  dirty: number;
  /** writeThrough 写穿次数 */
  writes: number;
  /** 持久层写入次数（writeThrough + flushDirty 落盘） */
  storeWrites: number;
  /** 读取次数（内存 + 持久兜底） */
  reads: number;
  /** 持久层兜底命中次数（offline 降级读取） */
  storeLoads: number;
  /** 内存层快照开销估算（字节） */
  memoryBytes: number;
}

/**
 * L3 离线快照缓存：为每个 Pointer 生成离线兜底 snapshot。
 *  - writeThrough：写穿（内存 + 持久层同步写入，清脏）
 *  - markDirty：仅更新内存层并标脏（延迟落盘）
 *  - flushDirty：将全部脏快照刷入持久层
 *  - getSnapshot：内存层优先，持久层离线兜底
 */
export class SnapshotCache {
  private memory = new Map<string, { snapshot: Record<string, unknown>; dirty: boolean }>();
  private readonly store: SnapshotStore;
  private readonly statsData = { writes: 0, storeWrites: 0, reads: 0, storeLoads: 0 };

  constructor(options: { store?: SnapshotStore } = {}) {
    this.store = options.store ?? new InMemorySnapshotStore();
  }

  /** 写穿：内存与持久层同步更新并清除脏标记 */
  public writeThrough(uri: string, snapshot: Record<string, unknown>): this {
    this.memory.set(uri, { snapshot, dirty: false });
    this.store.store(uri, snapshot);
    this.statsData.writes++;
    this.statsData.storeWrites++;
    return this;
  }

  /** 批量写穿（为一批 Pointer 生成离线兜底快照） */
  public writeThroughBatch(entries: Array<{ uri: string; snapshot: Record<string, unknown> }>): this {
    for (const { uri, snapshot } of entries) this.writeThrough(uri, snapshot);
    return this;
  }

  /** 更新内存副本并标脏（不落盘）；不传 snapshot 时仅标记现有副本 */
  public markDirty(uri: string, snapshot?: Record<string, unknown>): boolean {
    const existing = this.memory.get(uri);
    if (!existing && snapshot === undefined) return false;
    this.memory.set(uri, { snapshot: snapshot ?? existing!.snapshot, dirty: true });
    return true;
  }

  /** 读取快照：内存层优先；不可达时从持久层离线兜底并回填内存 */
  public getSnapshot(uri: string): Record<string, unknown> | undefined {
    this.statsData.reads++;
    const entry = this.memory.get(uri);
    if (entry) return entry.snapshot;
    const persisted = this.store.load(uri);
    if (persisted) {
      this.statsData.storeLoads++;
      this.memory.set(uri, { snapshot: persisted, dirty: false });
      return persisted;
    }
    return undefined;
  }

  public isDirty(uri: string): boolean {
    return this.memory.get(uri)?.dirty === true;
  }

  /** 脏快照键列表 */
  public dirtyKeys(): string[] {
    const out: string[] = [];
    for (const [uri, entry] of this.memory) {
      if (entry.dirty) out.push(uri);
    }
    return out;
  }

  /** 刷脏：全部脏快照落盘（Write-Through 收口），返回落盘条数 */
  public flushDirty(): number {
    let flushed = 0;
    for (const [uri, entry] of this.memory) {
      if (!entry.dirty) continue;
      this.store.store(uri, entry.snapshot);
      entry.dirty = false;
      this.statsData.storeWrites++;
      flushed++;
    }
    return flushed;
  }

  public remove(uri: string): boolean {
    this.store.remove(uri);
    return this.memory.delete(uri);
  }

  public keys(): string[] {
    return [...this.memory.keys()];
  }

  public clear(): void {
    this.memory.clear();
    this.store.clear();
  }

  /** 持久层直读（绕过内存层；灾后恢复诊断用） */
  public readPersisted(uri: string): Record<string, unknown> | null {
    return this.store.load(uri);
  }

  public stats(): SnapshotCacheStats {
    let memoryBytes = 0;
    let dirty = 0;
    for (const entry of this.memory.values()) {
      if (entry.dirty) dirty++;
      memoryBytes += 64 + estimateValueBytes(entry.snapshot);
    }
    return {
      snapshots: this.memory.size,
      dirty,
      writes: this.statsData.writes,
      storeWrites: this.statsData.storeWrites,
      reads: this.statsData.reads,
      storeLoads: this.statsData.storeLoads,
      memoryBytes,
    };
  }

  public resetStats(): void {
    this.statsData.writes = 0;
    this.statsData.storeWrites = 0;
    this.statsData.reads = 0;
    this.statsData.storeLoads = 0;
  }
}

/* ------------------------------------------------------------------ *
 * TieredCacheService：三级缓存统一门面
 * ------------------------------------------------------------------ */

export interface TieredCacheOptions {
  l1?: MemoryHotCacheOptions;
  l2?: RelationIndexCacheOptions;
  l3?: { store?: SnapshotStore };
}

/** 全局分级缓存服务门面：L1 热池 + L2 关系索引 + L3 离线快照 + 统计遥测 */
export class TieredCacheService {
  public readonly l1: MemoryHotCache;
  public readonly l2: RelationIndexCache;
  public readonly l3: SnapshotCache;

  constructor(options: TieredCacheOptions = {}) {
    this.l1 = new MemoryHotCache(options.l1);
    this.l2 = new RelationIndexCache(options.l2);
    this.l3 = new SnapshotCache(options.l3);
  }

  /** 三级统计遥测汇总（命中率 / 驱逐次数 / 内存开销） */
  public stats(): TieredCacheStats {
    const l1 = this.l1.stats();
    const l2 = this.l2.stats();
    const l3 = this.l3.stats();
    // L3 读取即命中（内存层或持久层离线兜底均视为有效供给）
    const hits = l1.hits + l2.totals.hits + l3.reads;
    const totalMisses = l1.misses + l2.totals.misses;
    return {
      l1,
      l2,
      l3,
      total: {
        hits,
        misses: totalMisses,
        hitRate: hits + totalMisses > 0 ? hits / (hits + totalMisses) : 0,
        evictions: l1.evictions + l2.totals.evictions,
        memoryBytes: l1.memoryBytes + l2.totals.memoryBytes + l3.memoryBytes,
      },
    };
  }

  public clearAll(): void {
    this.l1.clear();
    this.l2.clear();
    this.l3.clear();
  }

  public resetStats(): void {
    this.l1.resetStats();
    this.l2.resetStats();
    this.l3.resetStats();
  }
}
