/**
 * Pointer Kernel — 全局唯一寻址、双范式索引与 compose / decompose 抽象内核
 *
 * 核心不变量：
 * - 所有数据实体均以不可变全局 Pointer ID（`ptr:<ULID>`）锚定；
 * - 外部坐标（如 `vault://<relPath>`）作为可变 URI 别名存在 `pointer_aliases` 表中；
 * - `CONTAINS` 边构成严格 DAG（在 compose 与 link 写入时强制执行环检测）；
 * - 跨结构普通语义边（link）允许自由成环；
 * - `whereUsed` / `ancestors` 基于 `DbKernel.cypher(...)` 实现双范式复用溯源。
 */
import * as crypto from 'node:crypto';
import type { Pin } from '@uni/unidataset/medium';
import type { IDbKernel, SqlParams } from '../db/index.js';
import { TypedGraph, type GraphGuard, type TypedRevision, type Use } from './typedGraph.js';

export * from './typedGraph.js';

const CROCKFORD_BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
let lastUlidTime = 0;
let lastUlidRandom: Uint8Array = new Uint8Array(10);

/** 生成单调 26 字符 ULID（48-bit 毫秒时间戳 + 80-bit 随机数） */
export function generateUlid(nowMs = Date.now()): string {
  const timeChars = new Array<string>(10);
  let t = nowMs;
  for (let i = 9; i >= 0; i -= 1) {
    timeChars[i] = CROCKFORD_BASE32[t % 32];
    t = Math.floor(t / 32);
  }

  let rand: Uint8Array;
  if (nowMs === lastUlidTime) {
    rand = Uint8Array.from(lastUlidRandom);
    for (let i = 9; i >= 0; i -= 1) {
      if (rand[i] < 255) {
        rand[i] += 1;
        break;
      }
      rand[i] = 0;
    }
  } else {
    rand = crypto.randomBytes(10);
    lastUlidTime = nowMs;
  }
  lastUlidRandom = rand;

  // 80 bits -> 16 base32 chars (5 bits each)
  const randChars = new Array<string>(16);
  let buffer = 0;
  let bitsLeft = 0;
  let outIdx = 0;
  for (let i = 0; i < 10; i += 1) {
    buffer = (buffer << 8) | rand[i];
    bitsLeft += 8;
    while (bitsLeft >= 5) {
      bitsLeft -= 5;
      randChars[outIdx] = CROCKFORD_BASE32[(buffer >>> bitsLeft) & 31];
      outIdx += 1;
    }
  }
  return `${timeChars.join('')}${randChars.join('')}`;
}

export function createPointerId(): string {
  return `ptr:${generateUlid()}`;
}

export function createEdgeId(): string {
  return `edge:${generateUlid()}`;
}

export const CONTAINS_REL = 'CONTAINS';

export interface PointerNode {
  id: string;
  kind: string;
  label: string;
  props: Record<string, unknown>;
  contentHash: string | null;
  canonicalHash: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface PointerEdge {
  id: string;
  srcId: string;
  dstId: string;
  relType: string;
  orderIndex: number | null;
  props: Record<string, unknown>;
  scopePointerId: string | null;
  createdAt: number;
}

export interface CreateAtomInput {
  kind: string;
  label: string;
  props?: Record<string, unknown>;
  contentHash?: string | null;
  canonicalHash?: string | null;
  alias?: string;
  aliases?: string[];
}

export interface UpdateNodePatch {
  kind?: string;
  label?: string;
  props?: Record<string, unknown>;
  /** true 表示整体替换 props；false/省略表示浅合并（默认） */
  replaceProps?: boolean;
  contentHash?: string | null;
  canonicalHash?: string | null;
}

export interface ComposeMemberSpec {
  id: string;
  orderIndex?: number;
  props?: Record<string, unknown>;
}

export interface ComposeInternalEdgeSpec {
  src: string;
  dst: string;
  relType: string;
  props?: Record<string, unknown>;
  orderIndex?: number;
}

export interface ComposeInput {
  /** 若提供，则向该已有复合节点增量追加（或结合 replaceMembers 替换）成员 */
  existingId?: string;
  kind: string;
  label: string;
  members: Array<string | ComposeMemberSpec>;
  internalEdges?: ComposeInternalEdgeSpec[];
  props?: Record<string, unknown>;
  contentHash?: string | null;
  canonicalHash?: string | null;
  alias?: string;
  aliases?: string[];
  /** 仅当 existingId 存在时生效：true 表示清空旧 CONTAINS 与 scoped internalEdges 后重建 */
  replaceMembers?: boolean;
}

export interface DecomposeMemberEntry {
  node: PointerNode;
  orderIndex: number;
  edgeId: string;
  props: Record<string, unknown>;
}

export interface DecomposeResult {
  root: PointerNode;
  members: DecomposeMemberEntry[];
  internalEdges: PointerEdge[];
  children?: Record<string, DecomposeResult>;
}

export interface DecomposeOptions {
  /** 展开深度：1 表示仅单层（默认），>1 递归展开指定层数，'full' 全递归展开 */
  depth?: number | 'full';
}

interface RawNodeRow {
  id: string;
  kind: string;
  label: string;
  props_json: string;
  content_hash: string | null;
  canonical_hash: string | null;
  created_at: number;
  updated_at: number;
}

interface RawEdgeRow {
  id: string;
  src_id: string;
  dst_id: string;
  rel_type: string;
  order_index: number | null;
  props_json: string;
  scope_pointer_id: string | null;
  created_at: number;
}

function parsePropsJson(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function mapNodeRow(row: RawNodeRow): PointerNode {
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    props: parsePropsJson(row.props_json),
    contentHash: row.content_hash ?? null,
    canonicalHash: row.canonical_hash ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapEdgeRow(row: RawEdgeRow): PointerEdge {
  return {
    id: row.id,
    srcId: row.src_id,
    dstId: row.dst_id,
    relType: row.rel_type,
    orderIndex: row.order_index ?? null,
    props: parsePropsJson(row.props_json),
    scopePointerId: row.scope_pointer_id ?? null,
    createdAt: row.created_at,
  };
}

export class PointerKernel {
  readonly typed: TypedGraph;

  constructor(public readonly db: IDbKernel) {
    this.typed = new TypedGraph(db);
  }

  /** 按固定修订新增记录或同一工作区的互引记录组。 */
  public composeTyped(input: TypedRevision | readonly TypedRevision[], guard?: GraphGuard): void {
    this.typed.compose(input, guard);
  }

  public usesOf(ref: Pin): Use[] {
    return this.typed.usesOf(ref);
  }

  /** 注册不可变原子 Pointer 节点（分配 ptr:<ulid>） */
  public createAtom(input: CreateAtomInput): PointerNode {
    if (!input.kind || typeof input.kind !== 'string') {
      throw new Error('createAtom: kind 必须为非空字符串');
    }
    if (typeof input.label !== 'string') {
      throw new Error('createAtom: label 必须为字符串');
    }
    return this.db.transaction(() => {
      const id = createPointerId();
      const now = Date.now();
      const props = input.props ?? {};
      this.db.sqlExec(
        `INSERT INTO nodes (id, kind, label, props_json, content_hash, canonical_hash, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.kind,
          input.label,
          JSON.stringify(props),
          input.contentHash ?? null,
          input.canonicalHash ?? null,
          now,
          now,
        ]
      );

      const aliases = this.collectAliases(input.alias, input.aliases);
      for (const aliasUri of aliases) {
        this.bindAliasInternal(id, aliasUri, now);
      }

      return {
        id,
        kind: input.kind,
        label: input.label,
        props: { ...props },
        contentHash: input.contentHash ?? null,
        canonicalHash: input.canonicalHash ?? null,
        createdAt: now,
        updatedAt: now,
      };
    });
  }

  /** 为已有 Pointer 绑定外部 URI 别名（如 vault://notes/a.md） */
  public bindAlias(pointerId: string, aliasUri: string): void {
    if (!aliasUri || typeof aliasUri !== 'string') {
      throw new Error('bindAlias: aliasUri 必须为非空字符串');
    }
    const existing = this.getNode(pointerId);
    if (!existing) {
      throw new Error(`bindAlias: 目标 Pointer 不存在 (${pointerId})`);
    }
    this.bindAliasInternal(pointerId, aliasUri, Date.now());
  }

  private bindAliasInternal(pointerId: string, aliasUri: string, now: number): void {
    this.db.sqlExec(
      `INSERT INTO pointer_aliases (alias_uri, pointer_id, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(alias_uri) DO UPDATE SET pointer_id = excluded.pointer_id, updated_at = excluded.updated_at`,
      [aliasUri, pointerId, now]
    );
  }

  /** 解绑外部 URI 别名 */
  public unbindAlias(aliasUri: string): boolean {
    const res = this.db.sqlExec('DELETE FROM pointer_aliases WHERE alias_uri = ?', [aliasUri]);
    return Number(res.changes) > 0;
  }

  /** 列出某个 Pointer 绑定的全部外部 URI 别名 */
  public listAliases(pointerId: string): string[] {
    const rows = this.db.sqlQuery<{ alias_uri: string }>(
      'SELECT alias_uri FROM pointer_aliases WHERE pointer_id = ? ORDER BY alias_uri ASC',
      [pointerId]
    );
    return rows.map((r) => r.alias_uri);
  }

  /** 按不可变 Pointer ID 精确获取节点 */
  public getNode(pointerId: string): PointerNode | null {
    const rows = this.db.sqlQuery<RawNodeRow>(
      'SELECT id, kind, label, props_json, content_hash, canonical_hash, created_at, updated_at FROM nodes WHERE id = ?',
      [pointerId]
    );
    return rows.length > 0 ? mapNodeRow(rows[0]) : null;
  }

  /** 按标准型哈希（canonical_hash）查找所有语义等价的 Pointer 节点 */
  public findByCanonicalHash(canonicalHash: string, options?: { kind?: string }): PointerNode[] {
    if (!canonicalHash || typeof canonicalHash !== 'string') return [];
    if (options?.kind) {
      const rows = this.db.sqlQuery<RawNodeRow>(
        'SELECT id, kind, label, props_json, content_hash, canonical_hash, created_at, updated_at FROM nodes WHERE canonical_hash = ? AND kind = ? ORDER BY created_at ASC',
        [canonicalHash, options.kind]
      );
      return rows.map(mapNodeRow);
    }
    const rows = this.db.sqlQuery<RawNodeRow>(
      'SELECT id, kind, label, props_json, content_hash, canonical_hash, created_at, updated_at FROM nodes WHERE canonical_hash = ? ORDER BY created_at ASC',
      [canonicalHash]
    );
    return rows.map(mapNodeRow);
  }

  /** 为指定 Pointer ID 或外部别名写入/更新 canonical_hash 锚点 */
  public setCanonicalHash(idOrAlias: string, canonicalHash: string | null): PointerNode {
    return this.updateNode(idOrAlias, { canonicalHash });
  }

  /** 解析 Pointer ID 或外部 URI 别名 */
  public resolve(idOrAlias: string): PointerNode | null {
    const direct = this.getNode(idOrAlias);
    if (direct) return direct;
    const aliasRows = this.db.sqlQuery<{ pointer_id: string }>(
      'SELECT pointer_id FROM pointer_aliases WHERE alias_uri = ?',
      [idOrAlias]
    );
    if (aliasRows.length === 0) return null;
    return this.getNode(aliasRows[0].pointer_id);
  }

  /** 更新已有 Pointer 节点的元数据 */
  public updateNode(pointerId: string, patch: UpdateNodePatch): PointerNode {
    return this.db.transaction(() => {
      const current = this.resolve(pointerId);
      if (!current) {
        throw new Error(`updateNode: Pointer 不存在 (${pointerId})`);
      }
      const nextKind = patch.kind ?? current.kind;
      const nextLabel = patch.label ?? current.label;
      const nextProps =
        patch.props === undefined
          ? current.props
          : patch.replaceProps
            ? { ...patch.props }
            : { ...current.props, ...patch.props };
      const nextHash = patch.contentHash !== undefined ? patch.contentHash : current.contentHash;
      const nextCanonicalHash =
        patch.canonicalHash !== undefined ? patch.canonicalHash : current.canonicalHash;
      const now = Date.now();

      this.db.sqlExec(
        `UPDATE nodes
         SET kind = ?, label = ?, props_json = ?, content_hash = ?, canonical_hash = ?, updated_at = ?
         WHERE id = ?`,
        [
          nextKind,
          nextLabel,
          JSON.stringify(nextProps),
          nextHash,
          nextCanonicalHash,
          now,
          current.id,
        ]
      );

      return {
        id: current.id,
        kind: nextKind,
        label: nextLabel,
        props: nextProps,
        contentHash: nextHash,
        canonicalHash: nextCanonicalHash,
        createdAt: current.createdAt,
        updatedAt: now,
      };
    });
  }

  /**
   * 检查添加 CONTAINS 边 parentId -> childId 是否会构成环路
   * 若 parentId === childId 或 childId 沿 CONTAINS 可达 parentId，则存在环。
   */
  private assertNoContainsCycle(parentId: string, childId: string): void {
    if (parentId === childId) {
      throw new Error(`DAG 环路冲突：不允许节点自包含 (${parentId} -[CONTAINS]-> ${childId})`);
    }
    const reachable = this.db.cypher<{ dstId: string }>(
      `MATCH (src {id: $childId})-[:CONTAINS*1..64]->(dst {id: $parentId}) RETURN dst.id AS dstId LIMIT 1`,
      { childId, parentId }
    );
    if (reachable.length > 0) {
      throw new Error(
        `DAG 环路冲突：添加 ${parentId} -[CONTAINS]-> ${childId} 会形成归属环路`
      );
    }
  }

  /**
   * compose（子图 → 节点抽象）：
   * - 创建新的复合节点 P（或向 existingId 增量追加/重建成员）；
   * - 校验全部 members 存在；
   * - 强制 DAG 环检测（禁止 CONTAINS 成环）；
   * - 在单一事务内写入 CONTAINS 边（保留 order_index）及绑定 scope_pointer_id = P 的 internalEdges。
   */
  public compose(input: ComposeInput): PointerNode {
    return this.db.transaction(() => {
      const now = Date.now();
      let parentNode: PointerNode;
      let nextAutoOrder = 0;

      if (input.existingId) {
        const resolvedParent = this.resolve(input.existingId);
        if (!resolvedParent) {
          throw new Error(`compose: 目标已有复合节点不存在 (${input.existingId})`);
        }
        if (input.replaceMembers) {
          this.db.sqlExec(
            'DELETE FROM edges WHERE src_id = ? AND rel_type = ?',
            [resolvedParent.id, CONTAINS_REL]
          );
          this.db.sqlExec('DELETE FROM edges WHERE scope_pointer_id = ?', [resolvedParent.id]);
          nextAutoOrder = 0;
        } else {
          const maxRows = this.db.sqlQuery<{ max_order: number | null }>(
            'SELECT MAX(order_index) AS max_order FROM edges WHERE src_id = ? AND rel_type = ?',
            [resolvedParent.id, CONTAINS_REL]
          );
          const maxOrder = maxRows[0]?.max_order;
          nextAutoOrder = maxOrder === null || maxOrder === undefined ? 0 : Number(maxOrder) + 1;
        }
        parentNode = this.updateNode(resolvedParent.id, {
          kind: input.kind || resolvedParent.kind,
          label: input.label ?? resolvedParent.label,
          props: input.props,
          contentHash: input.contentHash,
          canonicalHash: input.canonicalHash,
        });
      } else {
        if (!input.kind || typeof input.kind !== 'string') {
          throw new Error('compose: kind 必须为非空字符串');
        }
        const id = createPointerId();
        const props = input.props ?? {};
        this.db.sqlExec(
          `INSERT INTO nodes (id, kind, label, props_json, content_hash, canonical_hash, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            input.kind,
            input.label,
            JSON.stringify(props),
            input.contentHash ?? null,
            input.canonicalHash ?? null,
            now,
            now,
          ]
        );
        parentNode = {
          id,
          kind: input.kind,
          label: input.label,
          props: { ...props },
          contentHash: input.contentHash ?? null,
          canonicalHash: input.canonicalHash ?? null,
          createdAt: now,
          updatedAt: now,
        };
      }

      // 绑定可选别名
      const aliases = this.collectAliases(input.alias, input.aliases);
      for (const aliasUri of aliases) {
        this.bindAliasInternal(parentNode.id, aliasUri, now);
      }

      // 解析并校验所有成员，同时强制 DAG 环检测
      const resolvedMembers: Array<{
        node: PointerNode;
        orderIndex: number;
        props: Record<string, unknown>;
      }> = [];

      for (let i = 0; i < input.members.length; i += 1) {
        const raw = input.members[i];
        const spec: ComposeMemberSpec = typeof raw === 'string' ? { id: raw } : raw;
        const memberNode = this.resolve(spec.id);
        if (!memberNode) {
          throw new Error(`compose: 成员节点不存在 (${spec.id})`);
        }
        this.assertNoContainsCycle(parentNode.id, memberNode.id);
        const orderIndex = spec.orderIndex !== undefined ? spec.orderIndex : nextAutoOrder;
        nextAutoOrder = Math.max(nextAutoOrder, orderIndex + 1);
        resolvedMembers.push({
          node: memberNode,
          orderIndex,
          props: spec.props ?? {},
        });
      }

      // 写入 CONTAINS 边
      for (const m of resolvedMembers) {
        const existingEdge = this.db.sqlQuery<{ id: string }>(
          'SELECT id FROM edges WHERE src_id = ? AND dst_id = ? AND rel_type = ?',
          [parentNode.id, m.node.id, CONTAINS_REL]
        );
        if (existingEdge.length > 0) {
          this.db.sqlExec(
            'UPDATE edges SET order_index = ?, props_json = ? WHERE id = ?',
            [m.orderIndex, JSON.stringify(m.props), existingEdge[0].id]
          );
        } else {
          this.db.sqlExec(
            `INSERT INTO edges (id, src_id, dst_id, rel_type, order_index, props_json, scope_pointer_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              createEdgeId(),
              parentNode.id,
              m.node.id,
              CONTAINS_REL,
              m.orderIndex,
              JSON.stringify(m.props),
              null,
              now,
            ]
          );
        }
      }

      // 写入绑定 scope_pointer_id = parentNode.id 的内部拓扑边
      if (input.internalEdges && input.internalEdges.length > 0) {
        for (const edgeSpec of input.internalEdges) {
          const srcNode = this.resolve(edgeSpec.src);
          const dstNode = this.resolve(edgeSpec.dst);
          if (!srcNode) {
            throw new Error(`compose: internalEdge 起点不存在 (${edgeSpec.src})`);
          }
          if (!dstNode) {
            throw new Error(`compose: internalEdge 终点不存在 (${edgeSpec.dst})`);
          }
          if (edgeSpec.relType === CONTAINS_REL) {
            this.assertNoContainsCycle(srcNode.id, dstNode.id);
          }
          this.db.sqlExec(
            `INSERT INTO edges (id, src_id, dst_id, rel_type, order_index, props_json, scope_pointer_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              createEdgeId(),
              srcNode.id,
              dstNode.id,
              edgeSpec.relType,
              edgeSpec.orderIndex ?? null,
              JSON.stringify(edgeSpec.props ?? {}),
              parentNode.id,
              now,
            ]
          );
        }
      }

      return parentNode;
    });
  }

  /**
   * decompose（节点 → 子图反抽象）：
   * 展开指定 Pointer 节点的直接成员与内部拓扑边；支持 depth > 1 或 'full' 递归展开。
   */
  public decompose(idOrAlias: string, options: DecomposeOptions = {}): DecomposeResult {
    const root = this.resolve(idOrAlias);
    if (!root) {
      throw new Error(`decompose: Pointer 不存在 (${idOrAlias})`);
    }
    const maxDepth = options.depth === 'full' ? Number.POSITIVE_INFINITY : (options.depth ?? 1);
    return this.decomposeInternal(root, 1, maxDepth, new Set([root.id]));
  }

  private decomposeInternal(
    root: PointerNode,
    currentDepth: number,
    maxDepth: number,
    visited: Set<string>
  ): DecomposeResult {
    const memberRows = this.db.sqlQuery<
      RawNodeRow & { edge_id: string; edge_order_index: number | null; edge_props_json: string }
    >(
      `SELECT n.id, n.kind, n.label, n.props_json, n.content_hash, n.canonical_hash, n.created_at, n.updated_at,
              e.id AS edge_id, e.order_index AS edge_order_index, e.props_json AS edge_props_json
       FROM edges e
       JOIN nodes n ON n.id = e.dst_id
       WHERE e.src_id = ? AND e.rel_type = ?
       ORDER BY COALESCE(e.order_index, 0) ASC, e.created_at ASC`,
      [root.id, CONTAINS_REL]
    );

    const members: DecomposeMemberEntry[] = memberRows.map((row, idx) => ({
      node: mapNodeRow(row),
      orderIndex: row.edge_order_index ?? idx,
      edgeId: row.edge_id,
      props: parsePropsJson(row.edge_props_json),
    }));

    const internalEdgeRows = this.db.sqlQuery<RawEdgeRow>(
      `SELECT id, src_id, dst_id, rel_type, order_index, props_json, scope_pointer_id, created_at
       FROM edges
       WHERE scope_pointer_id = ?
       ORDER BY COALESCE(order_index, 0) ASC, created_at ASC`,
      [root.id]
    );
    const internalEdges = internalEdgeRows.map(mapEdgeRow);

    const result: DecomposeResult = {
      root,
      members,
      internalEdges,
    };

    if (currentDepth < maxDepth && members.length > 0) {
      const children: Record<string, DecomposeResult> = {};
      for (const m of members) {
        if (visited.has(m.node.id)) continue;
        const hasChild = this.db.sqlQuery<{ cnt: number }>(
          'SELECT COUNT(1) AS cnt FROM edges WHERE src_id = ? AND rel_type = ?',
          [m.node.id, CONTAINS_REL]
        );
        const hasInternal = this.db.sqlQuery<{ cnt: number }>(
          'SELECT COUNT(1) AS cnt FROM edges WHERE scope_pointer_id = ?',
          [m.node.id]
        );
        if (Number(hasChild[0]?.cnt ?? 0) > 0 || Number(hasInternal[0]?.cnt ?? 0) > 0) {
          const nextVisited = new Set(visited);
          nextVisited.add(m.node.id);
          children[m.node.id] = this.decomposeInternal(
            m.node,
            currentDepth + 1,
            maxDepth,
            nextVisited
          );
        }
      }
      if (Object.keys(children).length > 0) {
        result.children = children;
      }
    }

    return result;
  }

  /** Pin 按位置反查。旧字符串入口保持按父节点去重的 Cypher 语义。 */
  public whereUsed(ref: Pin): Use[];
  public whereUsed(idOrAlias: string): PointerNode[];
  public whereUsed(idOrAlias: string | Pin): PointerNode[] | Use[] {
    if (typeof idOrAlias !== 'string') return this.usesOf(idOrAlias);
    const target = this.resolve(idOrAlias);
    if (!target) return [];
    const rows = this.db.cypher<{ parent: PointerNode }>(
      `MATCH (parent)-[:CONTAINS|BINDS_FROM]->(child {id: $id}) RETURN DISTINCT parent ORDER BY parent.createdAt ASC`,
      { id: target.id }
    );
    return rows.map((r) => r.parent);
  }

  /** 通过 Cypher 变长路径查询某节点的所有祖先复合结构 */
  public ancestors(idOrAlias: string, maxDepth = 16): PointerNode[] {
    const target = this.resolve(idOrAlias);
    if (!target) return [];
    const safeDepth = Math.max(1, Math.min(Math.floor(maxDepth), 64));
    const rows = this.db.cypher<{ anc: PointerNode }>(
      `MATCH (anc)-[:CONTAINS*1..${safeDepth}]->(target {id: $id}) RETURN DISTINCT anc ORDER BY anc.createdAt ASC`,
      { id: target.id }
    );
    return rows.map((r) => r.anc);
  }

  /** 创建跨结构的普通语义边（普通边允许成环；CONTAINS 边仍强制 DAG 约束） */
  public link(
    srcIdOrAlias: string,
    dstIdOrAlias: string,
    relType: string,
    props: Record<string, unknown> = {},
    options?: { orderIndex?: number; scopePointerId?: string }
  ): PointerEdge {
    if (!relType || typeof relType !== 'string') {
      throw new Error('link: relType 必须为非空字符串');
    }
    return this.db.transaction(() => {
      const src = this.resolve(srcIdOrAlias);
      const dst = this.resolve(dstIdOrAlias);
      if (!src) throw new Error(`link: 起点不存在 (${srcIdOrAlias})`);
      if (!dst) throw new Error(`link: 终点不存在 (${dstIdOrAlias})`);

      if (relType === CONTAINS_REL) {
        this.assertNoContainsCycle(src.id, dst.id);
      }

      let scopeId: string | null = null;
      if (options?.scopePointerId) {
        const scopeNode = this.resolve(options.scopePointerId);
        if (!scopeNode) {
          throw new Error(`link: scopePointerId 不存在 (${options.scopePointerId})`);
        }
        scopeId = scopeNode.id;
      }

      const id = createEdgeId();
      const now = Date.now();
      this.db.sqlExec(
        `INSERT INTO edges (id, src_id, dst_id, rel_type, order_index, props_json, scope_pointer_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          src.id,
          dst.id,
          relType,
          options?.orderIndex ?? null,
          JSON.stringify(props),
          scopeId,
          now,
        ]
      );

      return {
        id,
        srcId: src.id,
        dstId: dst.id,
        relType,
        orderIndex: options?.orderIndex ?? null,
        props: { ...props },
        scopePointerId: scopeId,
        createdAt: now,
      };
    });
  }

  /** 透传 SQL 检索 */
  public querySql<T = Record<string, unknown>>(sql: string, params?: SqlParams): T[] {
    return this.db.sqlQuery<T>(sql, params);
  }

  /** 透传 openCypher 检索 */
  public queryCypher<T = Record<string, unknown>>(
    query: string,
    params?: Record<string, unknown>
  ): T[] {
    return this.db.cypher<T>(query, params);
  }

  private collectAliases(alias?: string, aliases?: string[]): string[] {
    const out: string[] = [];
    if (alias) out.push(alias);
    if (aliases) {
      for (const a of aliases) {
        if (a && !out.includes(a)) out.push(a);
      }
    }
    return out;
  }
}

export * from './canonical.js';
export * from './projection.js';
