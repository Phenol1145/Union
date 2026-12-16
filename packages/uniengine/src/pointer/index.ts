/**
 * UniEngine - Pointer Mapping Service（万物指针映射服务）
 *
 * 提供万物指针（Unified Pointer）的规范解析与双向映射：
 *   pointerUri <-> 物理实体（文件路径/行区间/DOM/AST 锚点/内存实体）
 *
 * 跨协议族：unimap:// / unidataset:// / uniagent:// / unipapers:// / unidoc:// / unicard://
 *
 * 核心能力：
 *   1. URI 规范编解码（buildUnifiedPointerUri / parseUnifiedPointerUri 双向可逆）
 *   2. 实体登记与反向查找（依据物理实体反查其分配的 Pointer）
 *   3. 锚点自愈（Self-healing Anchors）：文件移动/行号偏移/重命名时，
 *      依据特征指纹（contentHash/上下文行/符号名）与语义自动纠偏重映射
 *
 * 契约原则：纯 TypeScript（零 Node / DOM 依赖）、可结构化克隆、可 JSON 序列化。
 */

/* ------------------------------------------------------------------ *
 * 协议与类型定义
 * ------------------------------------------------------------------ */

/** 指针 URI 的协议族（Uni- 生态六大协议） */
export type PointerProtocol = 'unimap' | 'unidataset' | 'uniagent' | 'unipapers' | 'unidoc' | 'unicard';

export const POINTER_PROTOCOLS: readonly PointerProtocol[] = [
  'unimap',
  'unidataset',
  'uniagent',
  'unipapers',
  'unidoc',
  'unicard',
] as const;

/** 物理实体类别：文件（含行区间）/ DOM / AST 锚点 / 内存实体 */
export type PhysicalEntityKind = 'file' | 'dom' | 'ast' | 'memory';

/** 物理实体描述（Pointer 的映射对端） */
export interface PhysicalEntity {
  kind: PhysicalEntityKind;
  /** 实体稳定键（节点 id / 内存 key / 卡片 id / "path:Lx-Ly" 等） */
  id: string;
  /** 所属容器 id（文档 id / agent id / 论文 id；缺省由 kind 推导） */
  containerId?: string;
  /** 源文件路径（vault 内相对路径或绝对路径） */
  filePath?: string;
  /** 行区间（1-based 闭区间） */
  startLine?: number;
  endLine?: number;
  /** DOM CSS 选择器 */
  domSelector?: string;
  /** DOM 可见文本（自愈语义指纹） */
  domText?: string;
  /** AST 节点路径（如 "Program>FunctionDecl#foo>Block"） */
  astNodePath?: string;
  /** 包裹符号名（语义自愈回退锚） */
  symbolName?: string;
  /** 文献页码（0-based；unipapers 协议用） */
  page?: number;
  /** 编程语言 / 文档格式 */
  language?: string;
  /** 内存实体命名空间（agentId / 表名等） */
  memoryNamespace?: string;
  /** 展示标签 */
  label?: string;
  /** 历史别名（曾用路径/选择器/key；自愈时用于匹配重命名迁移） */
  aliases?: string[];
}

/** 锚点特征指纹：自愈纠偏的依据 */
export interface AnchorFingerprint {
  /** 锚定区域的归一化内容哈希（FNV-1a 32bit hex） */
  contentHash?: string;
  /** 锚定区域首行归一化文本（截断 120 字符） */
  anchorText?: string;
  /** 锚定区域前一行归一化文本 */
  leadLine?: string;
  /** 锚定区域后一行归一化文本 */
  trailLine?: string;
  /** 包裹符号名（语义回退） */
  symbolName?: string;
  /** 锚定区域行数 */
  lineCount?: number;
}

/** parseUnifiedPointerUri 的结构化结果 */
export interface UnifiedParsedUri {
  protocol: PointerProtocol;
  /** 容器 id（已解码；doc id / agent id / 论文 id / 文件路径等） */
  containerId: string;
  /** unidataset 数据集类别（code / tables / literature…） */
  category?: string;
  /** 查询参数或 fragment 键值对（已解码） */
  params: Record<string, string>;
  /** 原始 fragment（# 之后，未解码） */
  fragment?: string;
}

/** 自愈结果 */
export interface AnchorHealResult {
  /** healthy=锚点完好；healed=已自动纠偏；broken=自愈失败 */
  status: 'healthy' | 'healed' | 'broken';
  /** 自愈命中的策略 */
  strategy?: 'exact' | 'context-shift' | 'basename-match' | 'alias' | 'symbol' | 'semantic';
  from?: PhysicalEntity;
  to?: PhysicalEntity;
  /** 状态说明 / 失败原因 */
  reason?: string;
  healedAt: number;
}

/** 指针登记记录（registry 的权威条目） */
export interface PointerRecord {
  uri: string;
  protocol: PointerProtocol;
  entity: PhysicalEntity;
  fingerprint?: AnchorFingerprint;
  /** 离线兜底快照（与 L3 SnapshotCache 协同） */
  snapshot?: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
  /** 累计自愈纠偏次数 */
  healedCount: number;
  lastHeal?: AnchorHealResult;
}

/** resolve 的返回 */
export interface ResolvePointerResult {
  ok: boolean;
  uri: string;
  record?: PointerRecord;
  entity?: PhysicalEntity;
  /** 本次 resolve 触发的自愈结果（未触发时缺省） */
  healed?: AnchorHealResult;
  error?: string;
}

/* ------------------------------------------------------------------ *
 * 内容源（Content Source）：自愈的实时内容供给
 * ------------------------------------------------------------------ */

/** 自愈所需的实时内容供给契约（通常由文件 watcher / vault 提供） */
export interface ContentSource {
  /** 列出全部可见文件路径 */
  listFiles(): string[];
  /** 读取文件为行数组；不可达返回 null */
  readLines(filePath: string): string[] | null;
}

/** 实体存在性检查钩子（内存实体 / DOM 等无文件内容的场景） */
export type EntityExistenceChecker = (entity: PhysicalEntity) => boolean;

/** 可变内存内容源（测试与轻量场景；支持 setFile/renameFile/deleteFile 模拟漂移） */
export interface InMemoryContentSource extends ContentSource {
  setFile(path: string, content: string): void;
  renameFile(from: string, to: string): boolean;
  deleteFile(path: string): boolean;
  files(): Record<string, string>;
}

export function createInMemoryContentSource(initial?: Record<string, string>): InMemoryContentSource {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  const splitLines = (text: string): string[] => {
    const normalized = text.replace(/\r\n?/g, '\n');
    return normalized.length === 0 ? [] : normalized.split('\n');
  };
  return {
    listFiles: () => [...store.keys()],
    readLines: (path) => {
      const content = store.get(path);
      return content === undefined ? null : splitLines(content);
    },
    setFile: (path, content) => {
      store.set(path, content);
    },
    renameFile: (from, to) => {
      if (!store.has(from) || store.has(to)) return false;
      const content = store.get(from)!;
      store.delete(from);
      store.set(to, content);
      return true;
    },
    deleteFile: (path) => store.delete(path),
    files: () => Object.fromEntries(store),
  };
}

/* ------------------------------------------------------------------ *
 * 指纹计算与匹配
 * ------------------------------------------------------------------ */

/** FNV-1a 32bit 哈希（hex；内容指纹用） */
export function fnv1aHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** 行归一化：折叠空白并去首尾（指纹与匹配均基于归一化文本） */
function normalizeLine(line: string): string {
  return line.replace(/\s+/g, ' ').trim();
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

/**
 * 依据文件行数组与 1-based 行区间计算锚点特征指纹。
 * start/end 缺省时对整个文件取指纹。
 */
export function computeAnchorFingerprint(
  lines: string[],
  startLine?: number,
  endLine?: number,
  symbolName?: string,
): AnchorFingerprint {
  if (lines.length === 0) {
    return { lineCount: 0, symbolName: symbolName || undefined };
  }
  const total = lines.length;
  const start = Math.min(Math.max(1, Math.trunc(startLine ?? 1)), total);
  const end = Math.min(Math.max(start, Math.trunc(endLine ?? total)), total);
  const region = lines.slice(start - 1, end).map(normalizeLine).filter((l) => l.length > 0);
  if (region.length === 0) {
    return { lineCount: end - start + 1, symbolName: symbolName || undefined };
  }
  return {
    contentHash: fnv1aHash(region.join('\n')),
    anchorText: region[0].slice(0, 120),
    leadLine: start > 1 ? normalizeLine(lines[start - 2]) || undefined : undefined,
    trailLine: end < total ? normalizeLine(lines[end]) || undefined : undefined,
    symbolName: symbolName || undefined,
    lineCount: end - start + 1,
  };
}

/** 在文件行数组中定位指纹命中的 0-based 起始行；未命中返回 -1 */
function locateFingerprint(lines: string[], fp: AnchorFingerprint): number {
  if (lines.length === 0 || !fp.contentHash) return -1;
  const windowSize = Math.max(1, fp.lineCount ?? 1);
  if (windowSize > lines.length) return -1;
  for (let i = 0; i + windowSize <= lines.length; i++) {
    const region = lines.slice(i, i + windowSize).map(normalizeLine).filter((l) => l.length > 0);
    if (region.length === 0) continue;
    if (fnv1aHash(region.join('\n')) === fp.contentHash) return i;
  }
  return -1;
}

/** 校验指纹在指定 1-based 区间是否仍然严格命中 */
function fingerprintStillMatches(lines: string[], fp: AnchorFingerprint | undefined, startLine?: number, endLine?: number): boolean {
  if (!fp) return true;
  const start = Math.trunc(startLine ?? 1);
  const end = Math.trunc(endLine ?? start);
  if (start < 1 || end < start || end > lines.length) return false;
  return locateFingerprint(lines, fp) === start - 1;
}

/* ------------------------------------------------------------------ *
 * URI 规范编解码（六大协议）
 * ------------------------------------------------------------------ */

const PROTOCOL_PREFIXES: Record<PointerProtocol, string> = {
  unimap: 'unimap://',
  unidataset: 'unidataset://',
  uniagent: 'uniagent://',
  unipapers: 'unipapers://',
  unidoc: 'unidoc://',
  unicard: 'unicard://',
};

/** buildUnifiedPointerUri 的锚点参数 */
export interface PointerUriParams {
  /** unimap：节点/子树根 id（配合 tree=true 表示子树） */
  nodeId?: string;
  tree?: boolean;
  /** unidataset：数据集类别（code / tables / literature…；默认 code） */
  category?: string;
  /** unidataset tables：单元格坐标 "rowId:colKey" */
  cell?: string;
  /** unidataset：任意切片 fragment 原文 */
  slice?: string;
  /** 代码行区间（unidataset code / unipapers 页码回退） */
  startLine?: number;
  endLine?: number;
  /** AST 节点路径锚点 */
  astPath?: string;
  /** uniagent：内存实体 key */
  memoryKey?: string;
  /** unipapers：页码（0-based）与摘录 id */
  page?: number;
  clip?: string;
  /** unidoc：块 id */
  block?: string;
  /** 额外查询/fragment 参数 */
  extra?: Record<string, string>;
}

function enc(value: string): string {
  return encodeURIComponent(value);
}

function dec(raw: string): string | undefined {
  if (!raw) return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

function parsePairs(raw: string, out: Record<string, string>): void {
  for (const pair of raw.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const key = eq >= 0 ? pair.slice(0, eq) : pair;
    const value = eq >= 0 ? pair.slice(eq + 1) : '';
    const decoded = dec(value);
    if (decoded !== undefined) out[key] = decoded;
  }
}

/**
 * 构造规范指针 URI（六大协议统一出口）。
 * 各协议形态：
 *   unimap      unimap://doc/<docId>?node=<nid> | ?tree=<rid>
 *   unidataset  unidataset://code/<id>#L10-L25 | #ast=<path> | tables/<id>#cell=... | <cat>/<id>#slice=...
 *   uniagent    uniagent://agent/<agentId>#memory=<key>
 *   unipapers   unipapers://paper/<paperId>#page=<n>[&clip=<id>]
 *   unidoc      unidoc://doc/<docId>#block=<blockId>
 *   unicard     unicard://card/<cardId>
 */
export function buildUnifiedPointerUri(
  protocol: PointerProtocol,
  containerId: string,
  params: PointerUriParams = {},
): string {
  if (!containerId) throw new Error(`buildUnifiedPointerUri: containerId 不能为空（protocol=${protocol}）`);
  switch (protocol) {
    case 'unimap': {
      const base = `unimap://doc/${enc(containerId)}`;
      if (params.nodeId === undefined) return base;
      return params.tree ? `${base}?tree=${enc(params.nodeId)}` : `${base}?node=${enc(params.nodeId)}`;
    }
    case 'unidataset': {
      const category = params.category ?? 'code';
      const base = `unidataset://${enc(category)}/${enc(containerId)}`;
      if (params.cell !== undefined) return `${base}#cell=${enc(params.cell)}`;
      if (params.slice !== undefined) return `${base}#${params.slice.replace(/^#/, '')}`;
      if (params.astPath !== undefined) return `${base}#ast=${enc(params.astPath)}`;
      if (params.startLine !== undefined) {
        const s = Math.max(1, Math.trunc(params.startLine));
        return params.endLine !== undefined ? `${base}#L${s}-L${Math.max(s, Math.trunc(params.endLine))}` : `${base}#L${s}`;
      }
      return base;
    }
    case 'uniagent': {
      const base = `uniagent://agent/${enc(containerId)}`;
      return params.memoryKey !== undefined ? `${base}#memory=${enc(params.memoryKey)}` : base;
    }
    case 'unipapers': {
      const base = `unipapers://paper/${enc(containerId)}`;
      const frag: string[] = [];
      if (params.page !== undefined) frag.push(`page=${Math.max(0, Math.trunc(params.page))}`);
      if (params.clip !== undefined) frag.push(`clip=${enc(params.clip)}`);
      return frag.length > 0 ? `${base}#${frag.join('&')}` : base;
    }
    case 'unidoc': {
      const base = `unidoc://doc/${enc(containerId)}`;
      return params.block !== undefined ? `${base}#block=${enc(params.block)}` : base;
    }
    case 'unicard':
      return `unicard://card/${enc(containerId)}`;
  }
}

/**
 * 解析六大协议规范指针 URI；非法输入（未知协议/空容器 id）返回 null。
 * 兼容旧 onelook:// 导图前缀。
 */
export function parseUnifiedPointerUri(uri: string): UnifiedParsedUri | null {
  if (typeof uri !== 'string') return null;

  const legacy = uri.startsWith('onelook://');
  if (legacy || uri.startsWith('unimap://')) {
    const rest = uri.slice(legacy ? 'onelook://'.length : 'unimap://'.length);
    const qIndex = rest.indexOf('?');
    const pathPart = qIndex >= 0 ? rest.slice(0, qIndex) : rest;
    const rawQuery = qIndex >= 0 ? rest.slice(qIndex + 1) : '';
    const segments = pathPart.split('/').filter(Boolean);
    if (segments[0] !== 'doc' || segments.length < 2) return null;
    const containerId = dec(segments.slice(1).join('/')) ?? '';
    if (!containerId) return null;
    const params: Record<string, string> = {};
    parsePairs(rawQuery, params);
    return { protocol: 'unimap', containerId, params };
  }

  if (uri.startsWith('unidataset://')) {
    const rest = uri.slice('unidataset://'.length);
    const hashIndex = rest.indexOf('#');
    const pathPart = hashIndex >= 0 ? rest.slice(0, hashIndex) : rest;
    const fragment = hashIndex >= 0 ? rest.slice(hashIndex + 1) : undefined;
    const segments = pathPart.split('/').filter(Boolean);
    if (segments.length < 2) return null;
    const category = dec(segments[0]) ?? segments[0];
    const containerId = dec(segments.slice(1).join('/')) ?? '';
    if (!category || !containerId) return null;
    const params: Record<string, string> = {};
    if (fragment !== undefined) {
      if (fragment.includes('=')) parsePairs(fragment, params);
      else {
        const decoded = dec(fragment);
        if (decoded !== undefined) params.raw = decoded;
      }
    }
    return { protocol: 'unidataset', containerId, category, params, fragment };
  }

  if (uri.startsWith('uniagent://')) {
    const rest = uri.slice('uniagent://'.length);
    const hashIndex = rest.indexOf('#');
    const pathPart = hashIndex >= 0 ? rest.slice(0, hashIndex) : rest;
    const fragment = hashIndex >= 0 ? rest.slice(hashIndex + 1) : undefined;
    const segments = pathPart.split('/').filter(Boolean);
    if (segments[0] !== 'agent' || segments.length < 2) return null;
    const containerId = dec(segments.slice(1).join('/')) ?? '';
    if (!containerId) return null;
    const params: Record<string, string> = {};
    if (fragment !== undefined) parsePairs(fragment, params);
    return { protocol: 'uniagent', containerId, params, fragment };
  }

  if (uri.startsWith('unipapers://')) {
    const rest = uri.slice('unipapers://'.length);
    const hashIndex = rest.indexOf('#');
    const pathPart = hashIndex >= 0 ? rest.slice(0, hashIndex) : rest;
    const fragment = hashIndex >= 0 ? rest.slice(hashIndex + 1) : undefined;
    const segments = pathPart.split('/').filter(Boolean);
    if (segments[0] !== 'paper' || segments.length < 2) return null;
    const containerId = dec(segments.slice(1).join('/')) ?? '';
    if (!containerId) return null;
    const params: Record<string, string> = {};
    if (fragment !== undefined) parsePairs(fragment, params);
    return { protocol: 'unipapers', containerId, params, fragment };
  }

  if (uri.startsWith('unidoc://')) {
    const rest = uri.slice('unidoc://'.length);
    const hashIndex = rest.indexOf('#');
    const pathPart = hashIndex >= 0 ? rest.slice(0, hashIndex) : rest;
    const fragment = hashIndex >= 0 ? rest.slice(hashIndex + 1) : undefined;
    const segments = pathPart.split('/').filter(Boolean);
    if (segments[0] !== 'doc' || segments.length < 2) return null;
    const containerId = dec(segments.slice(1).join('/')) ?? '';
    if (!containerId) return null;
    const params: Record<string, string> = {};
    if (fragment !== undefined) parsePairs(fragment, params);
    return { protocol: 'unidoc', containerId, params, fragment };
  }

  if (uri.startsWith('unicard://')) {
    const rest = uri.slice('unicard://'.length);
    const hashIndex = rest.indexOf('#');
    const pathPart = hashIndex >= 0 ? rest.slice(0, hashIndex) : rest;
    const segments = pathPart.split('/').filter(Boolean);
    if (segments[0] !== 'card' || segments.length < 2) return null;
    const containerId = dec(segments.slice(1).join('/')) ?? '';
    if (!containerId) return null;
    const params: Record<string, string> = {};
    return { protocol: 'unicard', containerId, params };
  }

  return null;
}

/** 判断字符串是否为合法的六大协议规范指针 URI */
export function isUnifiedPointerUri(uri: string): boolean {
  return parseUnifiedPointerUri(uri) !== null;
}

/** 各实体类别的默认协议 */
export const DEFAULT_PROTOCOL_BY_KIND: Record<PhysicalEntityKind, PointerProtocol> = {
  file: 'unidataset',
  ast: 'unidataset',
  dom: 'unimap',
  memory: 'uniagent',
};

/** 物理实体 -> 规范指针 URI（登记时的默认编码规则） */
export function entityToPointerUri(entity: PhysicalEntity, protocol?: PointerProtocol): string {
  const proto = protocol ?? DEFAULT_PROTOCOL_BY_KIND[entity.kind];
  switch (proto) {
    case 'unimap':
      return buildUnifiedPointerUri('unimap', entity.containerId ?? 'webview', { nodeId: entity.id });
    case 'unidataset': {
      if (entity.kind === 'ast' && entity.astNodePath) {
        return buildUnifiedPointerUri('unidataset', entity.containerId ?? entity.filePath ?? entity.id, {
          category: 'code',
          astPath: entity.astNodePath,
        });
      }
      return buildUnifiedPointerUri('unidataset', entity.containerId ?? entity.filePath ?? entity.id, {
        category: 'code',
        startLine: entity.startLine,
        endLine: entity.endLine,
      });
    }
    case 'uniagent':
      return buildUnifiedPointerUri('uniagent', entity.containerId ?? entity.memoryNamespace ?? 'default', {
        memoryKey: entity.id,
      });
    case 'unipapers':
      return buildUnifiedPointerUri('unipapers', entity.containerId ?? entity.id, {
        page: entity.page,
        clip: entity.kind === 'dom' ? entity.id : undefined,
      });
    case 'unidoc':
      return buildUnifiedPointerUri('unidoc', entity.containerId ?? 'doc', { block: entity.id });
    case 'unicard':
      return buildUnifiedPointerUri('unicard', entity.containerId ?? entity.id);
  }
}

/* ------------------------------------------------------------------ *
 * PointerRegistry：登记、双向映射、反向查找与锚点自愈
 * ------------------------------------------------------------------ */

export interface PointerRegistryOptions {
  /** 实时内容源（文件类实体自愈必需；缺省无法执行文件漂移自愈） */
  contentSource?: ContentSource;
  /** 内存/DOM 实体的存在性检查钩子 */
  exists?: EntityExistenceChecker;
  /** 时钟注入（测试用） */
  now?: () => number;
}

/** resolve 行为选项 */
export interface ResolveOptions {
  /** 解析前执行锚点自愈校验（默认 true） */
  autoHeal?: boolean;
}

/** 反向查找查询条件（全部条件取交集） */
export interface EntityQuery {
  kind?: PhysicalEntityKind;
  id?: string;
  containerId?: string;
  filePath?: string;
  domSelector?: string;
  astNodePath?: string;
  memoryNamespace?: string;
  memoryKey?: string;
  symbolName?: string;
  protocol?: PointerProtocol;
}

/**
 * Pointer 映射服务核心：
 *  - register：实体登记并分配规范 Pointer（幂等：同 URI 更新而非重复登记）
 *  - resolve：pointerUri -> 物理实体（含自愈纠偏）
 *  - lookupPointers：物理实体 -> Pointer 反查
 *  - heal / healAll：锚点自愈（行偏移/文件移动/重命名/别名迁移）
 */
export class PointerRegistry {
  private recordsByUri = new Map<string, PointerRecord>();
  private contentSource: ContentSource | undefined;
  private existsChecker: EntityExistenceChecker | undefined;
  private nowFn: () => number;

  /** 遥测：登记数 / 解析数 / 自愈数 / 失效数 */
  public readonly telemetry = { registrations: 0, updates: 0, resolves: 0, heals: 0, broken: 0 };

  constructor(options: PointerRegistryOptions = {}) {
    this.contentSource = options.contentSource;
    this.existsChecker = options.exists;
    this.nowFn = options.now ?? (() => Date.now());
  }

  /** 登记物理实体，分配规范 Pointer；返回登记记录 */
  public register(
    entity: PhysicalEntity,
    options: { protocol?: PointerProtocol; uri?: string; fingerprint?: AnchorFingerprint; snapshot?: Record<string, unknown> } = {},
  ): PointerRecord {
    const protocol = options.protocol ?? DEFAULT_PROTOCOL_BY_KIND[entity.kind];
    const uri = options.uri ?? entityToPointerUri(entity, protocol);
    const now = this.nowFn();
    const existing = this.recordsByUri.get(uri);
    if (existing) {
      existing.entity = entity;
      existing.protocol = protocol;
      existing.fingerprint = options.fingerprint ?? this.autoFingerprint(entity);
      if (options.snapshot !== undefined) existing.snapshot = options.snapshot;
      existing.updatedAt = now;
      this.telemetry.updates++;
      return existing;
    }
    const record: PointerRecord = {
      uri,
      protocol,
      entity,
      fingerprint: options.fingerprint ?? this.autoFingerprint(entity),
      snapshot: options.snapshot,
      createdAt: now,
      updatedAt: now,
      healedCount: 0,
    };
    this.recordsByUri.set(uri, record);
    this.telemetry.registrations++;
    return record;
  }

  /** pointerUri -> 物理实体（双向映射正向；含自愈） */
  public resolve(uri: string, options: ResolveOptions = {}): ResolvePointerResult {
    const record = this.recordsByUri.get(uri);
    this.telemetry.resolves++;
    if (!record) return { ok: false, uri, error: `未登记的指针: ${uri}` };
    if (options.autoHeal !== false) {
      const heal = this.heal(uri, { silentTelemetry: true });
      if (heal.status === 'healed') {
        return { ok: true, uri, record, entity: record.entity, healed: heal };
      }
      if (heal.status === 'broken') {
        this.telemetry.broken++;
        return { ok: false, uri, record, entity: record.entity, healed: heal, error: heal.reason ?? '锚点失效' };
      }
    }
    return { ok: true, uri, record, entity: record.entity };
  }

  /** 依据物理实体反查其全部分配 Pointer */
  public lookupPointers(query: EntityQuery): string[] {
    const out: string[] = [];
    for (const record of this.recordsByUri.values()) {
      const e = record.entity;
      if (query.protocol !== undefined && record.protocol !== query.protocol) continue;
      if (query.kind !== undefined && e.kind !== query.kind) continue;
      if (query.id !== undefined && e.id !== query.id) continue;
      if (query.containerId !== undefined && e.containerId !== query.containerId) continue;
      if (query.filePath !== undefined && e.filePath !== query.filePath) continue;
      if (query.domSelector !== undefined && e.domSelector !== query.domSelector) continue;
      if (query.astNodePath !== undefined && e.astNodePath !== query.astNodePath) continue;
      if (query.memoryNamespace !== undefined && e.memoryNamespace !== query.memoryNamespace) continue;
      if (query.memoryKey !== undefined && e.id !== query.memoryKey) continue;
      if (query.symbolName !== undefined && e.symbolName !== query.symbolName) continue;
      out.push(record.uri);
    }
    return out;
  }

  public getRecord(uri: string): PointerRecord | undefined {
    return this.recordsByUri.get(uri);
  }

  public findByProtocol(protocol: PointerProtocol): PointerRecord[] {
    return [...this.recordsByUri.values()].filter((r) => r.protocol === protocol);
  }

  /** 全量记录快照 */
  public records(): PointerRecord[] {
    return [...this.recordsByUri.values()];
  }

  public get size(): number {
    return this.recordsByUri.size;
  }

  public unregister(uri: string): boolean {
    return this.recordsByUri.delete(uri);
  }

  /** 手动更新实体（保留指纹与登记时间） */
  public updateEntity(uri: string, patch: Partial<PhysicalEntity>): PointerRecord | undefined {
    const record = this.recordsByUri.get(uri);
    if (!record) return undefined;
    record.entity = { ...record.entity, ...patch };
    record.updatedAt = this.nowFn();
    return record;
  }

  /**
   * 锚点自愈：检验并纠偏单个指针。
   *  - healthy：锚点完好（exact）
   *  - healed：已纠偏（context-shift 行偏移 / basename-match 文件移动 / alias 重命名 / symbol 语义 / semantic 文本）
   *  - broken：自愈失败（文件缺失且指纹无处可寻）
   */
  public heal(uri: string, opts: { silentTelemetry?: boolean } = {}): AnchorHealResult {
    const record = this.recordsByUri.get(uri);
    const healedAt = this.nowFn();
    if (!record) {
      return { status: 'broken', reason: `未登记的指针: ${uri}`, healedAt };
    }
    const result = this.healEntity(record);
    if (result.status === 'healed') {
      record.lastHeal = result;
      record.healedCount++;
      record.updatedAt = healedAt;
      if (!opts.silentTelemetry) this.telemetry.heals++;
    } else if (result.status === 'healthy') {
      record.lastHeal = result;
    } else if (!opts.silentTelemetry) {
      this.telemetry.heals++;
    }
    return result;
  }

  /** 全量自愈（批量；返回逐指针结果） */
  public healAll(): Array<{ uri: string; result: AnchorHealResult }> {
    const out: Array<{ uri: string; result: AnchorHealResult }> = [];
    for (const uri of this.recordsByUri.keys()) {
      out.push({ uri, result: this.heal(uri) });
    }
    return out;
  }

  /* ---------------- 内部：分类自愈策略 ---------------- */

  private healEntity(record: PointerRecord): AnchorHealResult {
    const entity = record.entity;
    if (entity.kind === 'file' || entity.kind === 'ast') {
      return this.healFileBacked(record);
    }
    if (entity.kind === 'dom') {
      return this.healDom(record);
    }
    return this.healMemory(record);
  }

  /** 文件/AST 实体自愈：行偏移 -> 文件移动/重命名 -> 符号语义回退 */
  private healFileBacked(record: PointerRecord): AnchorHealResult {
    const healedAt = this.nowFn();
    const entity = record.entity;
    const fp = record.fingerprint;
    const fail = (reason: string): AnchorHealResult => ({ status: 'broken', from: entity, reason, healedAt });

    if (!this.contentSource) {
      // 无内容源：仅当文件路径仍被登记且无指纹可校验时视为健康（由 exists 钩子兜底）
      if (this.existsChecker && !this.existsChecker(entity)) {
        return this.healByAliases(record) ?? fail('实体不存在且无内容源可自愈');
      }
      return { status: 'healthy', strategy: 'exact', to: entity, healedAt };
    }

    const lines = entity.filePath ? this.contentSource.readLines(entity.filePath) : null;
    if (lines) {
      if (fingerprintStillMatches(lines, fp, entity.startLine, entity.endLine)) {
        return { status: 'healthy', strategy: 'exact', to: entity, healedAt };
      }
      // 行号偏移：原文件内重新定位指纹区域
      const shifted = fp ? locateFingerprint(lines, fp) : -1;
      if (shifted >= 0) {
        const to = this.applyHealedEntity(record, {
          ...entity,
          startLine: shifted + 1,
          endLine: shifted + 1 + (fp?.lineCount ?? 1) - 1,
        });
        return { status: 'healed', strategy: 'context-shift', from: entity, to, reason: '行号偏移后按内容指纹重定位', healedAt };
      }
      // 语义回退：包裹符号仍存在则锚定到符号声明行
      const symbol = fp?.symbolName ?? entity.symbolName;
      if (symbol) {
        const idx = lines.findIndex((l) => normalizeLine(l).includes(symbol));
        if (idx >= 0) {
          const lineCount = fp?.lineCount ?? 1;
          const to = this.applyHealedEntity(record, {
            ...entity,
            startLine: idx + 1,
            endLine: Math.min(idx + lineCount, lines.length),
          });
          record.fingerprint = computeAnchorFingerprint(lines, to.startLine, to.endLine, symbol);
          return { status: 'healed', strategy: 'symbol', from: entity, to, reason: `按包裹符号 "${symbol}" 语义重锚`, healedAt };
        }
      }
      return fail('文件存在但锚点指纹与符号均失配（内容被改写）');
    }

    // 文件缺失：按 同名 basename / 历史别名路径 搜索迁移目标
    const candidates = this.contentSource.listFiles().filter((p) => {
      if (p === entity.filePath) return false;
      if (baseName(p) === baseName(entity.filePath ?? '')) return true;
      return (entity.aliases ?? []).includes(p);
    });
    for (const candidate of candidates) {
      const candidateLines = this.contentSource.readLines(candidate);
      if (!candidateLines || !fp) continue;
      const idx = locateFingerprint(candidateLines, fp);
      if (idx >= 0) {
        const viaAlias = (entity.aliases ?? []).includes(candidate);
        const to = this.applyHealedEntity(record, {
          ...entity,
          filePath: candidate,
          startLine: idx + 1,
          endLine: idx + 1 + (fp.lineCount ?? 1) - 1,
        });
        return {
          status: 'healed',
          strategy: viaAlias ? 'alias' : 'basename-match',
          from: entity,
          to,
          reason: viaAlias ? `按历史别名路径迁移至 ${candidate}` : `按同名文件迁移至 ${candidate}`,
          healedAt,
        };
      }
    }
    const aliased = this.healByAliases(record);
    if (aliased) return aliased;
    return fail('源文件缺失且指纹未能匹配任何迁移候选');
  }

  /** DOM 实体自愈：包含文件迁移（domText 语义定位）与选择器别名迁移 */
  private healDom(record: PointerRecord): AnchorHealResult {
    const healedAt = this.nowFn();
    const entity = record.entity;

    if (this.contentSource && entity.domText) {
      const needle = normalizeLine(entity.domText).slice(0, 80);
      const currentLines = entity.filePath ? this.contentSource.readLines(entity.filePath) : null;
      if (currentLines && currentLines.some((l) => normalizeLine(l).includes(needle))) {
        return { status: 'healthy', strategy: 'exact', to: entity, healedAt };
      }
      for (const path of this.contentSource.listFiles()) {
        const lines = this.contentSource.readLines(path);
        if (lines && lines.some((l) => normalizeLine(l).includes(needle))) {
          const to = this.applyHealedEntity(record, { ...entity, filePath: path });
          return { status: 'healed', strategy: 'semantic', from: entity, to, reason: `按可见文本语义迁移至 ${path}`, healedAt };
        }
      }
    }

    if (this.existsChecker) {
      if (this.existsChecker(entity)) {
        return { status: 'healthy', strategy: 'exact', to: entity, healedAt };
      }
      const aliased = this.healByAliases(record);
      if (aliased) return aliased;
      return { status: 'broken', from: entity, reason: 'DOM 实体不存在且语义定位失败', healedAt };
    }

    return { status: 'healthy', strategy: 'exact', to: entity, healedAt };
  }

  /** 内存实体自愈：存在性校验 + 别名（key 重命名）迁移 */
  private healMemory(record: PointerRecord): AnchorHealResult {
    const healedAt = this.nowFn();
    const entity = record.entity;
    if (this.existsChecker) {
      if (this.existsChecker(entity)) {
        return { status: 'healthy', strategy: 'exact', to: entity, healedAt };
      }
      const aliased = this.healByAliases(record);
      if (aliased) return aliased;
      return { status: 'broken', from: entity, reason: '内存实体不存在且别名迁移失败', healedAt };
    }
    return { status: 'healthy', strategy: 'exact', to: entity, healedAt };
  }

  /** 按历史别名迁移实体 id/选择器/路径（返回 healed；无可迁移返回 undefined） */
  private healByAliases(record: PointerRecord): AnchorHealResult | undefined {
    const entity = record.entity;
    const aliases = entity.aliases ?? [];
    if (aliases.length === 0 || !this.existsChecker) return undefined;
    for (const alias of aliases) {
      const candidate: PhysicalEntity =
        entity.kind === 'dom' ? { ...entity, domSelector: alias } : { ...entity, id: alias };
      if (this.existsChecker(candidate)) {
        const to = this.applyHealedEntity(
          record,
          entity.kind === 'dom' ? { ...entity, domSelector: alias } : { ...entity, id: alias },
        );
        return {
          status: 'healed',
          strategy: 'alias',
          from: entity,
          to,
          reason: `按历史别名 "${alias}" 迁移`,
          healedAt: this.nowFn(),
        };
      }
    }
    return undefined;
  }

  private applyHealedEntity(record: PointerRecord, entity: PhysicalEntity): PhysicalEntity {
    record.entity = entity;
    return entity;
  }

  /** 登记时自动计算文件类实体指纹 */
  private autoFingerprint(entity: PhysicalEntity): AnchorFingerprint | undefined {
    if (!this.contentSource || (entity.kind !== 'file' && entity.kind !== 'ast')) return undefined;
    if (!entity.filePath) return undefined;
    const lines = this.contentSource.readLines(entity.filePath);
    if (!lines) return undefined;
    return computeAnchorFingerprint(lines, entity.startLine, entity.endLine, entity.symbolName);
  }
}
