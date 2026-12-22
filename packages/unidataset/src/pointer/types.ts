/**
 * UniPointer 通用指针规范 —— Uni- 生态统一引用表达
 *
 * 统一 Unimap 的块绑定引用与 Unidataset 的引用表达：一切可被收集进
 * 缓存栏（Shelf）的目标——导图节点/子树、数据表单元格/切片、文献摘录、
 * 代码切片、Unidoc 活块——都表达为同一份 UniPointer 结构：
 *
 *   - uri：通用资源指针 URI（unimap:// / unidataset:// / unidoc://）
 *   - snapshot：离线兜底渲染所需的快照负载（无网络/磁盘也可展示）
 *   - anchor：精确锚点信息（节点 id / 单元格坐标 / 行区间 / 页码矩形）
 *
 * 契约原则：纯 TypeScript（零 Node / DOM 依赖）、可结构化克隆、
 * 可 JSON 序列化跨进程投递。
 */

/** 指针目标类别 */
export type UniPointerKind =
  | 'map_node'
  | 'map_tree'
  | 'table_cell'
  | 'table_slice'
  | 'literature_clip'
  | 'code_slice'
  | 'unidoc_block';

export const UNI_POINTER_KINDS: readonly UniPointerKind[] = [
  'map_node',
  'map_tree',
  'table_cell',
  'table_slice',
  'literature_clip',
  'code_slice',
  'unidoc_block',
] as const;

/** 精确锚点信息（按目标类别选择性填充） */
export interface UniPointerAnchor {
  /** 源文件路径（vault 内相对路径；代码切片/文档可用） */
  file?: string;
  /** 行区间（如 "L10-L25"；代码切片用） */
  range?: string;
  /** 节点 id（导图节点/树根/文档块 id） */
  nodeId?: string;
  /** 单元格坐标（"rowId:colKey"；数据表单元格用） */
  cell?: string;
  /** 文献页码（0-based） */
  pageIndex?: number;
  /** 文献高亮矩形 [x1,y1,x2,y2]（页坐标归一化） */
  rects?: number[][];
}

/** 通用指针（线格式；可结构化克隆、可 JSON 序列化） */
export interface UniPointer {
  /** 通用资源指针 URI：unimap://doc/<id>?node=<nid> 或 unidataset://tables/t1#cell=r1:c2 */
  uri: string;
  kind: UniPointerKind;
  title: string;
  containerName: string;
  containerId?: string;
  /** 离线/兜底渲染快照负载（无网络/磁盘访问时的降级展示数据） */
  snapshot?: Record<string, unknown>;
  /** 精确锚点信息（行区间、单元格坐标、文献页码/矩形、节点 id） */
  anchor?: UniPointerAnchor;
  timestamp: number;
}

/** 指针 URI 的协议族 */
export type UniPointerProtocol = 'unimap' | 'unidataset' | 'unidoc';

/** parsePointerUri 的结构化结果 */
export interface ParsedPointerUri {
  protocol: UniPointerProtocol;
  /** 由 URI 形态推断的指针目标类别 */
  kind: UniPointerKind;
  /** 容器 id（doc id / 表 id / 论文 id / 代码切片 id） */
  containerId: string;
  /** unidataset 数据集类别（tables / literature / code）；其余协议为 undefined */
  category?: string;
  /** 查询参数或 fragment 键值对（已解码；unimap 用 query，unidataset/unidoc 用 fragment） */
  params: Record<string, string>;
  /** 原始 fragment（# 之后，未解码） */
  fragment?: string;
}

/** resolvePointerTarget 的结果 */
export interface ResolvedPointerTarget {
  /** resolved=实时数据命中；broken=锚点失效；not-found=源缺失；offline=实时不可达但快照可用 */
  status: 'resolved' | 'broken' | 'not-found' | 'offline';
  /** vault=来自 vault 实时数据；snapshot=来自指针内嵌快照 */
  source: 'vault' | 'snapshot';
  /** 解析出的负载数据（status resolved/offline 时有值） */
  data?: unknown;
  /** Live table-cell formatting. The original scalar remains in data. */
  cellType?: import('../core/types.js').TableCellFormat;
  /** 容器元信息（来自数据集 meta 等） */
  meta?: Record<string, unknown>;
  /** 失败原因说明 */
  error?: string;
}
