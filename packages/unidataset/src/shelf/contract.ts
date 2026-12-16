/**
 * Unimap 缓存引用（Shelf）通用数据契约 —— Uni- 生态共享层
 *
 * 缓存引用能力 = 把导图节点（可跨导图）收集进槽位，再以引用方式
 * 绑定（p 子级 / P 同级 / r 替换）到目标导图的能力。本模块把该能力
 * 的线格式（wire format）固化为纯 TypeScript 契约，供多方复用：
 *
 * - 生产者（Producer）：Unimap webview（App.vue snapshotUiState）——
 *   活跃导图的缓存槽位 + Unikeys 键盘流状态实时快照
 * - 消费者（Consumer）：
 *   - Unimap 侧边栏 / BottomPanel webview（src/sidebar/main.ts）
 *   - Unidit / Unipapers 等外部扩展（跨进程投递时按此契约校验与回链）
 *
 * 契约原则：纯 TypeScript（零 Node / DOM 依赖）、可结构化克隆、
 * normalizer 只提取已知字段（未知字段向前兼容）。
 */

import { describePointerKind, normalizeUniPointer, UniPointer } from '../pointer/index.js';

/** 契约版本：线格式发生破坏性变更时递增 */
export const UNIMAP_SHELF_CONTRACT_VERSION = 1;

/** 槽位绑定范围：node=单节点引用；tree=整棵子树引用（占一个槽位） */
export type UnimapShelfScope = 'node' | 'tree';

/** 缓存槽位指向的导图引用（与 Unimap 内部引用 unimap://doc/ 同构；兼容旧 onelook://） */
export interface UnimapShelfReference {
  documentId: string;
  nodeId?: string;
}

const REFERENCE_PREFIX = 'unimap://doc/';
const LEGACY_REFERENCE_PREFIX = 'onelook://doc/';

/**
 * 构造槽位引用 URI：
 *   unimap://doc/<documentId>?node=<nodeId>
 * 与 src/services/references.ts 的 makeInternalReference 保持同构，
 * 供外部扩展（Unidit 等）生成可被 Unimap 识别回链的引用。
 */
export function makeShelfReferenceUri(documentId: string, nodeId?: string): string {
  const base = `${REFERENCE_PREFIX}${encodeURIComponent(documentId)}`;
  return nodeId ? `${base}?node=${encodeURIComponent(nodeId)}` : base;
}

/** 解析槽位引用 URI（兼容旧 onelook:// 前缀）；非法输入返回 null */
export function parseShelfReferenceUri(uri: string): UnimapShelfReference | null {
  if (typeof uri !== 'string') return null;
  let rest: string | null = null;
  if (uri.startsWith(REFERENCE_PREFIX)) rest = uri.slice(REFERENCE_PREFIX.length);
  else if (uri.startsWith(LEGACY_REFERENCE_PREFIX)) rest = uri.slice(LEGACY_REFERENCE_PREFIX.length);
  if (rest === null) return null;

  const qIndex = rest.indexOf('?');
  const rawDoc = qIndex >= 0 ? rest.slice(0, qIndex) : rest;
  const rawQuery = qIndex >= 0 ? rest.slice(qIndex + 1) : '';
  if (!rawDoc) return null;

  try {
    const documentId = decodeURIComponent(rawDoc);
    if (!documentId) return null;
    let nodeId: string | undefined;
    for (const pair of rawQuery.split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      const key = eq >= 0 ? pair.slice(0, eq) : pair;
      if (key === 'node') nodeId = decodeURIComponent(eq >= 0 ? pair.slice(eq + 1) : '');
    }
    return nodeId ? { documentId, nodeId } : { documentId };
  } catch {
    return null;
  }
}

/** 判断任意字符串是否为合法的 Unimap 导图引用 URI */
export function isShelfReferenceUri(uri: string): boolean {
  return parseShelfReferenceUri(uri) !== null;
}

/**
 * 缓存槽位视图（线格式）：
 * Unimap webview → 宿主 → 侧边栏 / 底部面板 / 外部扩展投递的最小展示单元。
 */
export interface UnimapShelfSlotView {
  /** 槽位稳定 id（同一 cluster 去重身份） */
  id: string;
  /** 展示文本（入栏时首行截断） */
  text: string;
  /** 来源导图名 */
  docName: string;
  /** 绑定范围；缺省视为 node */
  scope?: UnimapShelfScope;
  /** tree 槽位入栏时的节点数（展示用；绑定时以实际源树为准） */
  nodeCount?: number;
  /** 可选：unimap://doc/<docId>?node=<nodeId> 引用（外部扩展回链用） */
  ref?: string;
  /**
   * 可选：通用指针（UniPointer 协议）。
   * 新槽位携带完整指针（含快照/锚点，支持数据表/文献/代码/文档活块等
   * 多元目标）；旧数据无此字段仍按 legacy { id, text, docName, scope } 兼容工作。
   */
  pointer?: UniPointer;
}

/** 缓存栏整体状态（线格式） */
export interface UnimapShelfStateView {
  items: UnimapShelfSlotView[];
  /** 当前活跃槽位下标（p/P/r 的作用对象） */
  activeIndex: number;
}

/**
 * 缓存栏动作 op 契约：侧边栏 / 底部面板按钮、宿主 Command 与
 * webview 命令路由三方同构派发的动作名集合。
 */
export type UnimapShelfAction =
  | 'shelf-select'
  | 'shelf-paste-child'
  | 'shelf-paste-sibling'
  | 'shelf-replace'
  | 'shelf-release'
  | 'shelf-clear'
  | 'shelf-prev'
  | 'shelf-next';

export const UNIMAP_SHELF_ACTIONS: readonly UnimapShelfAction[] = [
  'shelf-select',
  'shelf-paste-child',
  'shelf-paste-sibling',
  'shelf-replace',
  'shelf-release',
  'shelf-clear',
  'shelf-prev',
  'shelf-next',
];

export function isUnimapShelfAction(value: unknown): value is UnimapShelfAction {
  return typeof value === 'string' && (UNIMAP_SHELF_ACTIONS as readonly string[]).includes(value);
}

// ---------- Unikeys 键盘流控制台契约 ----------

/** 内置三态，或自定义 unikeys 模式 id（任意字符串） */
export type UnimapKeyboardMode = 'observe' | 'layout' | 'editing' | (string & {});

/** 一次待决按键的可用后续提示（vim 式 which-key） */
export interface UnimapKeyboardHint {
  key: string;
  label: string;
}

/** 布局模式下已选中的子树（a 键）提示 */
export interface UnimapKeyboardTreeSelection {
  rootText: string;
  count: number;
}

/** Unikeys 键盘流实时状态（底部控制台展示源） */
export interface UnimapKeyboardState {
  mode: UnimapKeyboardMode;
  /** 已敲下的待决序列（如 ['t']） */
  pendingKeys: string[];
  /** 当前序列可用后续按键提示 */
  hints: UnimapKeyboardHint[];
  /** 布局模式下的子树选择；无则 null */
  treeSelection: UnimapKeyboardTreeSelection | null;
  /** 瞬时回显消息（如「进入 layout」） */
  message: string;
}

/**
 * 底部控制台完整状态：缓存槽位 + 键盘流。
 * App.vue 的 snapshotUiState 即此契约的超集生产端。
 */
export interface UnimapConsoleState {
  shelf?: UnimapShelfStateView;
  keyboard?: UnimapKeyboardState;
}

// ---------- 归一化守卫（跨进程投递 / 外部扩展消费入口） ----------

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

/** 校验并归一化单个槽位；非法定义（缺 id 等）返回 null */
export function normalizeShelfSlotView(raw: unknown): UnimapShelfSlotView | null {
  const o = asObject(raw);
  if (!o) return null;
  const id = asString(o.id);
  if (!id) return null;
  const slot: UnimapShelfSlotView = {
    id,
    text: asString(o.text),
    docName: asString(o.docName),
    scope: o.scope === 'tree' ? 'tree' : 'node',
  };
  const nodeCount = asFiniteNumber(o.nodeCount);
  if (nodeCount !== undefined) slot.nodeCount = nodeCount;
  const ref = asString(o.ref);
  if (ref) slot.ref = ref;
  // 通用指针（UniPointer）：非法指针丢弃，legacy 字段不受影响（向后兼容）
  const pointer = normalizeUniPointer(o.pointer);
  if (pointer) slot.pointer = pointer;
  return slot;
}

/** 校验并归一化缓存栏状态；非法（非对象 / 缺 items）返回 null */
export function normalizeShelfState(raw: unknown): UnimapShelfStateView | null {
  const o = asObject(raw);
  if (!o || !Array.isArray(o.items)) return null;
  const items = o.items
    .map(normalizeShelfSlotView)
    .filter((slot): slot is UnimapShelfSlotView => slot !== null);
  const activeIndexRaw = asFiniteNumber(o.activeIndex) ?? 0;
  const activeIndex = Math.min(Math.max(Math.trunc(activeIndexRaw), 0), Math.max(items.length - 1, 0));
  return { items, activeIndex };
}

/** 校验并归一化键盘流状态；非法（缺 mode）返回 null */
export function normalizeKeyboardState(raw: unknown): UnimapKeyboardState | null {
  const o = asObject(raw);
  if (!o) return null;
  const mode = asString(o.mode);
  if (!mode) return null;
  const pendingKeys = Array.isArray(o.pendingKeys)
    ? o.pendingKeys.map(asString).filter(Boolean)
    : [];
  const hints = Array.isArray(o.hints)
    ? o.hints
        .map(asObject)
        .filter((hint): hint is Record<string, unknown> => hint !== null)
        .map(hint => ({ key: asString(hint.key), label: asString(hint.label) }))
        .filter(hint => hint.key.length > 0)
    : [];
  const rawSelection = asObject(o.treeSelection);
  const treeSelection: UnimapKeyboardTreeSelection | null = rawSelection
    ? { rootText: asString(rawSelection.rootText), count: asFiniteNumber(rawSelection.count) ?? 0 }
    : null;
  return { mode, pendingKeys, hints, treeSelection, message: asString(o.message) };
}

/** 归一化整份控制台状态：只提取 shelf / keyboard 已知字段，其余忽略 */
export function normalizeConsoleState(raw: unknown): UnimapConsoleState {
  const o = asObject(raw);
  if (!o) return {};
  const out: UnimapConsoleState = {};
  const shelfState = normalizeShelfState(o.shelf);
  if (shelfState) out.shelf = shelfState;
  const keyboardState = normalizeKeyboardState(o.keyboard);
  if (keyboardState) out.keyboard = keyboardState;
  return out;
}

/** 作用域徽标文案（tree → 树，node → 节点）；视图层与外部扩展共用 */
export function describeShelfScope(scope: UnimapShelfScope | undefined): string {
  return scope === 'tree' ? '树' : '节点';
}

/** 槽位徽标：优先展示通用指针类别（导图节点/导图树/数据表/文献摘录/…），legacy 槽位回退 scope 文案 */
export function describeShelfSlotBadge(slot: Pick<UnimapShelfSlotView, 'pointer' | 'scope'>): string {
  if (slot.pointer) return describePointerKind(slot.pointer.kind);
  return describeShelfScope(slot.scope);
}
