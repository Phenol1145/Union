/**
 * Unidit Sidecar 集中式持久化存储（kernels.db + PointerKernel 图对齐）
 *
 * 严格遵循副作用边界：
 * - 零裸 `node:fs` 导入；
 * - 全部绑定与快照持久化经 `DbKernel`（`unidit_bindings` / `unidit_snapshots`）完成；
 * - 每条活跃绑定在 `PointerKernel` 中注册为 `unidit.binding` 节点（`unidit://binding/<id>`），
 *   并建立 `BINDS_FROM -> src_pointer_id` 与 `BINDS_TO -> dst_file_pointer_id` 边。
 */
import { generateUlid } from '../kernels/index.js';
import type { EngineKernels } from '../kernels/index.js';
import type {
  UniditAnchorMode,
  UniditAnchorSpec,
  UniditBindingPolicy,
  UniditBindingRecord,
  UniditBindingStatus,
  UniditListBindingsFilter,
  UniditSnapshotRecord,
  UniditTargetSyntax,
} from './types.js';

export const UNIDIT_BINDING_NODE_KIND = 'unidit.binding';
export const UNIDIT_BINDS_FROM_REL = 'BINDS_FROM';
export const UNIDIT_BINDS_TO_REL = 'BINDS_TO';

interface RawBindingRow {
  id: string;
  pointer_id: string;
  src_pointer_id: string;
  src_kind: string;
  dst_file_pointer_id: string;
  dst_syntax: string;
  anchor_mode: string;
  anchor_spec_json: string;
  projection: string;
  projection_params_json: string;
  policy: string;
  status: string;
  src_canonical_hash: string;
  dst_canonical_hash: string | null;
  snapshot_id: string | null;
  created_at: number;
  updated_at: number;
}

interface RawSnapshotRow {
  id: string;
  binding_id: string;
  canonical_hash: string;
  canonical_json: string;
  rendered_text: string;
  created_at: number;
}

function parseJsonObject<T>(raw: string, fallback: T): T {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return parsed as T;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function bindingAliasUri(bindingId: string): string {
  return `unidit://binding/${bindingId}`;
}

export class UniditStore {
  constructor(private readonly kernels: EngineKernels) {}

  private resolveDstRelPath(dstFilePointerId: string, anchorSpec: UniditAnchorSpec): string | undefined {
    const fileNode = this.kernels.pointer.getNode(dstFilePointerId);
    const propPath = fileNode?.props?.relPath;
    if (typeof propPath === 'string' && propPath) return propPath;
    if ('path' in anchorSpec && typeof anchorSpec.path === 'string' && anchorSpec.path) {
      return anchorSpec.path;
    }
    const aliases = this.kernels.pointer.listAliases(dstFilePointerId);
    const vaultAlias = aliases.find((a) => a.startsWith('vault://'));
    return vaultAlias ? vaultAlias.slice('vault://'.length) : undefined;
  }

  private mapBindingRow(row: RawBindingRow): UniditBindingRecord {
    const anchorSpec = parseJsonObject<UniditAnchorSpec>(row.anchor_spec_json, {
      kind: 'slot',
      slotId: row.id,
      syntax: (row.dst_syntax as UniditTargetSyntax) || '.md',
    });
    const projectionParams = parseJsonObject<Record<string, unknown>>(
      row.projection_params_json,
      {}
    );
    return {
      id: row.id,
      pointerId: row.pointer_id,
      srcPointerId: row.src_pointer_id,
      srcKind: row.src_kind,
      dstFilePointerId: row.dst_file_pointer_id,
      dstRelPath: this.resolveDstRelPath(row.dst_file_pointer_id, anchorSpec),
      dstSyntax: row.dst_syntax as UniditTargetSyntax,
      anchorMode: row.anchor_mode as UniditAnchorMode,
      anchorSpec,
      projection: row.projection,
      projectionParams,
      policy: row.policy as UniditBindingPolicy,
      status: row.status as UniditBindingStatus,
      srcCanonicalHash: row.src_canonical_hash,
      dstCanonicalHash: row.dst_canonical_hash ?? null,
      snapshotId: row.snapshot_id ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapSnapshotRow(row: RawSnapshotRow): UniditSnapshotRecord {
    return {
      id: row.id,
      bindingId: row.binding_id,
      canonicalHash: row.canonical_hash,
      canonicalJson: row.canonical_json,
      renderedText: row.rendered_text,
      createdAt: row.created_at,
    };
  }

  private syncPointerGraphForBinding(
    binding: UniditBindingRecord,
    activeEdges: boolean
  ): string {
    const alias = bindingAliasUri(binding.id);
    let node =
      this.kernels.pointer.getNode(binding.pointerId) ??
      this.kernels.pointer.resolve(alias);

    const props = {
      bindingId: binding.id,
      srcPointerId: binding.srcPointerId,
      srcKind: binding.srcKind,
      dstFilePointerId: binding.dstFilePointerId,
      dstRelPath: binding.dstRelPath,
      dstSyntax: binding.dstSyntax,
      anchorMode: binding.anchorMode,
      policy: binding.policy,
      status: binding.status,
      projection: binding.projection,
    };

    if (!node) {
      node = this.kernels.pointer.createAtom({
        kind: UNIDIT_BINDING_NODE_KIND,
        label: `binding:${binding.id}`,
        alias,
        canonicalHash: binding.srcCanonicalHash,
        props,
      });
    } else {
      node = this.kernels.pointer.updateNode(node.id, {
        kind: UNIDIT_BINDING_NODE_KIND,
        label: `binding:${binding.id}`,
        canonicalHash: binding.srcCanonicalHash,
        props,
      });
      this.kernels.pointer.bindAlias(node.id, alias);
    }

    // 清理旧的 BINDS_FROM / BINDS_TO 边，按当前活跃状态重建
    this.kernels.db.sqlExec(
      `DELETE FROM edges WHERE src_id = ? AND rel_type IN (?, ?)`,
      [node.id, UNIDIT_BINDS_FROM_REL, UNIDIT_BINDS_TO_REL]
    );

    if (activeEdges) {
      if (this.kernels.pointer.getNode(binding.srcPointerId)) {
        this.kernels.pointer.link(
          node.id,
          binding.srcPointerId,
          UNIDIT_BINDS_FROM_REL,
          { bindingId: binding.id },
          { scopePointerId: node.id }
        );
      }
      if (this.kernels.pointer.getNode(binding.dstFilePointerId)) {
        this.kernels.pointer.link(
          node.id,
          binding.dstFilePointerId,
          UNIDIT_BINDS_TO_REL,
          { bindingId: binding.id },
          { scopePointerId: node.id }
        );
      }
    }

    return node.id;
  }

  public createOrUpdateBindingWithSnapshot(input: {
    id?: string;
    srcPointerId: string;
    srcKind: string;
    dstFilePointerId: string;
    dstRelPath?: string;
    dstSyntax: UniditTargetSyntax;
    anchorMode: UniditAnchorMode;
    anchorSpec: UniditAnchorSpec;
    projection: string;
    projectionParams: Record<string, unknown>;
    policy: UniditBindingPolicy;
    status: UniditBindingStatus;
    srcCanonicalHash: string;
    dstCanonicalHash: string | null;
    canonicalJson: string;
    renderedText: string;
  }): { binding: UniditBindingRecord; snapshot: UniditSnapshotRecord } {
    return this.kernels.db.transaction(() => {
      const now = Date.now();
      const bindingId = input.id ?? `b_${generateUlid(now)}`;
      const existing = this.getBinding(bindingId);
      const snapshotId = `snap_${generateUlid(now)}`;
      const createdAt = existing?.createdAt ?? now;

      let pointerId = existing?.pointerId ?? '';
      if (!pointerId) {
        const resolved = this.kernels.pointer.resolve(bindingAliasUri(bindingId));
        if (resolved) pointerId = resolved.id;
      }

      // 先确保 PointerKernel 节点就绪（以便 pointer_id 外键/记录一致）
      const draft: UniditBindingRecord = {
        id: bindingId,
        pointerId,
        srcPointerId: input.srcPointerId,
        srcKind: input.srcKind,
        dstFilePointerId: input.dstFilePointerId,
        dstRelPath: input.dstRelPath,
        dstSyntax: input.dstSyntax,
        anchorMode: input.anchorMode,
        anchorSpec: input.anchorSpec,
        projection: input.projection,
        projectionParams: input.projectionParams,
        policy: input.policy,
        status: input.status,
        srcCanonicalHash: input.srcCanonicalHash,
        dstCanonicalHash: input.dstCanonicalHash,
        snapshotId,
        createdAt,
        updatedAt: now,
      };
      pointerId = this.syncPointerGraphForBinding(
        draft,
        input.status !== 'detached'
      );
      draft.pointerId = pointerId;

      this.kernels.db.sqlExec(
        `INSERT INTO unidit_bindings (
           id, pointer_id, src_pointer_id, src_kind, dst_file_pointer_id, dst_syntax,
           anchor_mode, anchor_spec_json, projection, projection_params_json,
           policy, status, src_canonical_hash, dst_canonical_hash, snapshot_id,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           pointer_id = excluded.pointer_id,
           src_pointer_id = excluded.src_pointer_id,
           src_kind = excluded.src_kind,
           dst_file_pointer_id = excluded.dst_file_pointer_id,
           dst_syntax = excluded.dst_syntax,
           anchor_mode = excluded.anchor_mode,
           anchor_spec_json = excluded.anchor_spec_json,
           projection = excluded.projection,
           projection_params_json = excluded.projection_params_json,
           policy = excluded.policy,
           status = excluded.status,
           src_canonical_hash = excluded.src_canonical_hash,
           dst_canonical_hash = excluded.dst_canonical_hash,
           snapshot_id = excluded.snapshot_id,
           updated_at = excluded.updated_at`,
        [
          bindingId,
          pointerId,
          input.srcPointerId,
          input.srcKind,
          input.dstFilePointerId,
          input.dstSyntax,
          input.anchorMode,
          JSON.stringify(input.anchorSpec),
          input.projection,
          JSON.stringify(input.projectionParams),
          input.policy,
          input.status,
          input.srcCanonicalHash,
          input.dstCanonicalHash,
          snapshotId,
          createdAt,
          now,
        ]
      );

      this.kernels.db.sqlExec(
        `INSERT INTO unidit_snapshots (
           id, binding_id, canonical_hash, canonical_json, rendered_text, created_at
         ) VALUES (?, ?, ?, ?, ?, ?)`,
        [
          snapshotId,
          bindingId,
          input.srcCanonicalHash,
          input.canonicalJson,
          input.renderedText,
          now,
        ]
      );

      const snapshot: UniditSnapshotRecord = {
        id: snapshotId,
        bindingId,
        canonicalHash: input.srcCanonicalHash,
        canonicalJson: input.canonicalJson,
        renderedText: input.renderedText,
        createdAt: now,
      };
      return {
        binding: this.getBinding(bindingId) ?? draft,
        snapshot,
      };
    });
  }

  public getBinding(bindingId: string): UniditBindingRecord | null {
    const rows = this.kernels.db.sqlQuery<RawBindingRow>(
      'SELECT * FROM unidit_bindings WHERE id = ?',
      [bindingId]
    );
    return rows.length > 0 ? this.mapBindingRow(rows[0]) : null;
  }

  public getBindingByPointerId(pointerId: string): UniditBindingRecord | null {
    const rows = this.kernels.db.sqlQuery<RawBindingRow>(
      'SELECT * FROM unidit_bindings WHERE pointer_id = ?',
      [pointerId]
    );
    return rows.length > 0 ? this.mapBindingRow(rows[0]) : null;
  }

  public listBindings(filter: UniditListBindingsFilter = {}): UniditBindingRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    let dstFilePointerId = filter.dstFilePointerId;
    if (!dstFilePointerId && filter.dstRelPath) {
      const resolved = this.kernels.pointer.resolve(`vault://${filter.dstRelPath}`);
      if (!resolved) return [];
      dstFilePointerId = resolved.id;
    }

    if (dstFilePointerId) {
      clauses.push('dst_file_pointer_id = ?');
      params.push(dstFilePointerId);
    }
    if (filter.srcPointerId) {
      clauses.push('src_pointer_id = ?');
      params.push(filter.srcPointerId);
    }
    if (filter.status) {
      clauses.push('status = ?');
      params.push(filter.status);
    } else if (filter.includeDetached === false) {
      clauses.push("status != 'detached'");
    }
    if (filter.policy) {
      clauses.push('policy = ?');
      params.push(filter.policy);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.kernels.db.sqlQuery<RawBindingRow>(
      `SELECT * FROM unidit_bindings ${whereSql} ORDER BY created_at ASC, id ASC`,
      params
    );
    return rows.map((r) => this.mapBindingRow(r));
  }

  public updateBindingState(
    bindingId: string,
    patch: {
      status?: UniditBindingStatus;
      policy?: UniditBindingPolicy;
      srcCanonicalHash?: string;
      dstCanonicalHash?: string | null;
      anchorSpec?: UniditAnchorSpec;
      snapshotId?: string | null;
    }
  ): UniditBindingRecord {
    return this.kernels.db.transaction(() => {
      const current = this.getBinding(bindingId);
      if (!current) {
        throw new Error(`Unidit binding 不存在: ${bindingId}`);
      }
      const nextStatus = patch.status ?? current.status;
      const nextPolicy = patch.policy ?? current.policy;
      const nextSrcHash = patch.srcCanonicalHash ?? current.srcCanonicalHash;
      const nextDstHash =
        patch.dstCanonicalHash !== undefined ? patch.dstCanonicalHash : current.dstCanonicalHash;
      const nextAnchorSpec = patch.anchorSpec ?? current.anchorSpec;
      const nextSnapshotId =
        patch.snapshotId !== undefined ? patch.snapshotId : current.snapshotId;
      const now = Date.now();

      this.kernels.db.sqlExec(
        `UPDATE unidit_bindings
         SET status = ?, policy = ?, src_canonical_hash = ?, dst_canonical_hash = ?,
             anchor_spec_json = ?, snapshot_id = ?, updated_at = ?
         WHERE id = ?`,
        [
          nextStatus,
          nextPolicy,
          nextSrcHash,
          nextDstHash,
          JSON.stringify(nextAnchorSpec),
          nextSnapshotId,
          now,
          bindingId,
        ]
      );

      const updated = this.getBinding(bindingId)!;
      this.syncPointerGraphForBinding(updated, updated.status !== 'detached');
      return updated;
    });
  }

  public recordSnapshot(input: {
    bindingId: string;
    canonicalHash: string;
    canonicalJson: string;
    renderedText: string;
  }): UniditSnapshotRecord {
    return this.kernels.db.transaction(() => {
      const now = Date.now();
      const id = `snap_${generateUlid(now)}`;
      this.kernels.db.sqlExec(
        `INSERT INTO unidit_snapshots (
           id, binding_id, canonical_hash, canonical_json, rendered_text, created_at
         ) VALUES (?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.bindingId,
          input.canonicalHash,
          input.canonicalJson,
          input.renderedText,
          now,
        ]
      );
      this.kernels.db.sqlExec(
        `UPDATE unidit_bindings SET snapshot_id = ?, updated_at = ? WHERE id = ?`,
        [id, now, input.bindingId]
      );
      return {
        id,
        bindingId: input.bindingId,
        canonicalHash: input.canonicalHash,
        canonicalJson: input.canonicalJson,
        renderedText: input.renderedText,
        createdAt: now,
      };
    });
  }

  public getLatestSnapshot(bindingId: string): UniditSnapshotRecord | null {
    const binding = this.getBinding(bindingId);
    if (binding?.snapshotId) {
      const byId = this.kernels.db.sqlQuery<RawSnapshotRow>(
        'SELECT * FROM unidit_snapshots WHERE id = ?',
        [binding.snapshotId]
      );
      if (byId.length > 0) return this.mapSnapshotRow(byId[0]);
    }
    const rows = this.kernels.db.sqlQuery<RawSnapshotRow>(
      'SELECT * FROM unidit_snapshots WHERE binding_id = ? ORDER BY created_at DESC LIMIT 1',
      [bindingId]
    );
    return rows.length > 0 ? this.mapSnapshotRow(rows[0]) : null;
  }

  public listSnapshotsForBindings(bindingIds: string[]): UniditSnapshotRecord[] {
    if (bindingIds.length === 0) return [];
    const placeholders = bindingIds.map(() => '?').join(',');
    const rows = this.kernels.db.sqlQuery<RawSnapshotRow>(
      `SELECT * FROM unidit_snapshots WHERE binding_id IN (${placeholders}) ORDER BY created_at ASC, id ASC`,
      bindingIds
    );
    return rows.map((r) => this.mapSnapshotRow(r));
  }

  /** 通过 PointerKernel.whereUsed 反查依赖源原语的绑定记录 */
  public findBindingsUsingSource(srcPointerId: string): UniditBindingRecord[] {
    const nodes = this.kernels.pointer.whereUsed(srcPointerId);
    const out: UniditBindingRecord[] = [];
    const seen = new Set<string>();
    for (const node of nodes) {
      if (node.kind !== UNIDIT_BINDING_NODE_KIND) continue;
      const rec = this.getBindingByPointerId(node.id);
      if (rec && !seen.has(rec.id)) {
        seen.add(rec.id);
        out.push(rec);
      }
    }
    // 兜底 SQL 检索，确保即使旧节点未建边也能命中
    for (const rec of this.listBindings({ srcPointerId })) {
      if (!seen.has(rec.id)) {
        seen.add(rec.id);
        out.push(rec);
      }
    }
    return out;
  }
}
