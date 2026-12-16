/**
 * Unidit Two-Tier Persistent Shelf Store (`unidit_shelf`)
 *
 * 严格遵循副作用边界：
 * - 零裸 `node:fs` 导入；
 * - 全部读写经 `DbKernel`（`unidit_shelf`）完成；
 * - 区分 `current`（当前暂存区）与 `pinned`（置顶常驻区），默认清理仅作用于 `current`。
 */
import { generateUlid } from '../kernels/index.js';
import type { EngineKernels } from '../kernels/index.js';
import type {
  UniditClearShelfInput,
  UniditClearShelfResult,
  UniditListShelfInput,
  UniditPinShelfInput,
  UniditPinShelfResult,
  UniditRemoveShelfInput,
  UniditRemoveShelfResult,
  UniditShelfItem,
  UniditShelfScope,
  UniditShelfTier,
  UniditStageShelfInput,
  UniditStageShelfResult,
} from './types.js';

interface RawShelfRow {
  id: string;
  tier: string;
  kind: string;
  label: string;
  pointer_id: string | null;
  doc_id: string | null;
  doc_name: string | null;
  node_id: string | null;
  rel_path: string | null;
  scope: string;
  node_count: number | null;
  preview_text: string;
  meta_json: string;
  created_at: number;
  updated_at: number;
}

function normalizeOptionalText(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseMetaJson(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

function normalizeTier(tier: string | undefined, fallback: UniditShelfTier): UniditShelfTier {
  if (tier === undefined) return fallback;
  if (tier === 'current' || tier === 'pinned') return tier;
  throw new Error(`无效的 shelf tier: ${tier}（仅支持 current / pinned）`);
}

function normalizeListOrClearTier(
  tier: string | undefined,
  fallback: UniditShelfTier | 'all'
): UniditShelfTier | 'all' {
  if (tier === undefined) return fallback;
  if (tier === 'current' || tier === 'pinned' || tier === 'all') return tier;
  throw new Error(`无效的 shelf tier: ${tier}（仅支持 current / pinned / all）`);
}

function normalizeScope(scope: string | undefined): UniditShelfScope {
  if (scope === undefined) return 'node';
  if (scope === 'node' || scope === 'tree') return scope;
  throw new Error(`无效的 shelf scope: ${scope}（仅支持 node / tree）`);
}

export class UniditShelfStore {
  constructor(private readonly kernels: EngineKernels) {}

  private mapRow(row: RawShelfRow): UniditShelfItem {
    return {
      id: row.id,
      tier: row.tier === 'pinned' ? 'pinned' : 'current',
      kind: row.kind,
      label: row.label,
      pointerId: row.pointer_id ?? null,
      docId: row.doc_id ?? null,
      docName: row.doc_name ?? null,
      nodeId: row.node_id ?? null,
      relPath: row.rel_path ?? null,
      scope: row.scope === 'tree' ? 'tree' : 'node',
      nodeCount: row.node_count === null || row.node_count === undefined ? null : Number(row.node_count),
      previewText: row.preview_text ?? '',
      meta: parseMetaJson(row.meta_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public get(id: string): UniditShelfItem | null {
    const rows = this.kernels.db.sqlQuery<RawShelfRow>(
      'SELECT * FROM unidit_shelf WHERE id = ?',
      [id]
    );
    return rows.length > 0 ? this.mapRow(rows[0]) : null;
  }

  public list(input: UniditListShelfInput = {}): UniditShelfItem[] {
    const tier = normalizeListOrClearTier(input.tier, 'all');
    const rows =
      tier === 'all'
        ? this.kernels.db.sqlQuery<RawShelfRow>(
            'SELECT * FROM unidit_shelf ORDER BY updated_at DESC, created_at DESC, id DESC'
          )
        : this.kernels.db.sqlQuery<RawShelfRow>(
            'SELECT * FROM unidit_shelf WHERE tier = ? ORDER BY updated_at DESC, created_at DESC, id DESC',
            [tier]
          );
    return rows.map((r) => this.mapRow(r));
  }

  private findDuplicateInTier(
    tier: UniditShelfTier,
    identity: {
      docId: string | null;
      nodeId: string | null;
      scope: UniditShelfScope;
      pointerId: string | null;
      relPath: string | null;
      label: string;
    },
    excludeId?: string
  ): RawShelfRow | null {
    const excludeClause = excludeId ? ' AND id != ?' : '';
    const extraParams = excludeId ? [excludeId] : [];

    if (identity.docId && identity.nodeId) {
      const rows = this.kernels.db.sqlQuery<RawShelfRow>(
        `SELECT * FROM unidit_shelf
         WHERE tier = ? AND doc_id = ? AND node_id = ? AND scope = ?${excludeClause}
         ORDER BY updated_at DESC LIMIT 1`,
        [tier, identity.docId, identity.nodeId, identity.scope, ...extraParams]
      );
      return rows[0] ?? null;
    }

    if (identity.pointerId) {
      const rows = this.kernels.db.sqlQuery<RawShelfRow>(
        `SELECT * FROM unidit_shelf
         WHERE tier = ? AND pointer_id = ?${excludeClause}
         ORDER BY updated_at DESC LIMIT 1`,
        [tier, identity.pointerId, ...extraParams]
      );
      return rows[0] ?? null;
    }

    if (identity.relPath) {
      const rows = this.kernels.db.sqlQuery<RawShelfRow>(
        `SELECT * FROM unidit_shelf
         WHERE tier = ? AND rel_path = ? AND label = ?${excludeClause}
         ORDER BY updated_at DESC LIMIT 1`,
        [tier, identity.relPath, identity.label, ...extraParams]
      );
      return rows[0] ?? null;
    }

    const rows = this.kernels.db.sqlQuery<RawShelfRow>(
      `SELECT * FROM unidit_shelf
       WHERE tier = ? AND rel_path IS NULL AND label = ?${excludeClause}
       ORDER BY updated_at DESC LIMIT 1`,
      [tier, identity.label, ...extraParams]
    );
    return rows[0] ?? null;
  }

  public stage(input: UniditStageShelfInput): UniditStageShelfResult {
    const kind = normalizeOptionalText(input.kind);
    if (!kind) {
      throw new Error('stageShelf: kind 不能为空');
    }
    const tier = normalizeTier(input.tier, 'current');
    const scope = normalizeScope(input.scope);
    const pointerId = normalizeOptionalText(input.pointerId);
    const docId = normalizeOptionalText(input.docId);
    const docName = normalizeOptionalText(input.docName);
    const nodeId = normalizeOptionalText(input.nodeId);
    const relPath = normalizeOptionalText(input.relPath);
    const label =
      normalizeOptionalText(input.label) ??
      docName ??
      relPath ??
      nodeId ??
      pointerId ??
      kind;
    if (!label) {
      throw new Error('stageShelf: label 不能为空');
    }
    const nodeCount =
      typeof input.nodeCount === 'number' && Number.isFinite(input.nodeCount)
        ? Math.trunc(input.nodeCount)
        : null;
    const previewText = typeof input.previewText === 'string' ? input.previewText : '';
    const meta =
      input.meta && typeof input.meta === 'object' && !Array.isArray(input.meta)
        ? input.meta
        : {};
    const metaJson = JSON.stringify(meta);

    return this.kernels.db.transaction(() => {
      const now = Date.now();
      const existing = this.findDuplicateInTier(tier, {
        docId,
        nodeId,
        scope,
        pointerId,
        relPath,
        label,
      });

      if (existing) {
        this.kernels.db.sqlExec(
          `UPDATE unidit_shelf
           SET kind = ?, label = ?, pointer_id = ?, doc_name = ?, rel_path = ?,
               node_count = ?, preview_text = ?, meta_json = ?, updated_at = ?
           WHERE id = ?`,
          [
            kind,
            label,
            pointerId,
            docName,
            relPath,
            nodeCount,
            previewText,
            metaJson,
            now,
            existing.id,
          ]
        );
        return {
          item: this.get(existing.id)!,
          created: false,
        };
      }

      const id = `shelf_${generateUlid(now)}`;
      this.kernels.db.sqlExec(
        `INSERT INTO unidit_shelf (
           id, tier, kind, label, pointer_id, doc_id, doc_name, node_id,
           rel_path, scope, node_count, preview_text, meta_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          tier,
          kind,
          label,
          pointerId,
          docId,
          docName,
          nodeId,
          relPath,
          scope,
          nodeCount,
          previewText,
          metaJson,
          now,
          now,
        ]
      );
      return {
        item: this.get(id)!,
        created: true,
      };
    });
  }

  public pin(input: UniditPinShelfInput): UniditPinShelfResult {
    const id = normalizeOptionalText(input.id);
    if (!id) {
      throw new Error('pinShelf: id 不能为空');
    }
    const targetTier: UniditShelfTier = input.pinned === false ? 'current' : 'pinned';

    return this.kernels.db.transaction(() => {
      const current = this.get(id);
      if (!current) {
        throw new Error(`Unidit shelf item 不存在: ${id}`);
      }
      const now = Date.now();
      const dup = this.findDuplicateInTier(
        targetTier,
        {
          docId: current.docId,
          nodeId: current.nodeId,
          scope: current.scope,
          pointerId: current.pointerId,
          relPath: current.relPath,
          label: current.label,
        },
        current.id
      );

      if (dup) {
        this.kernels.db.sqlExec('DELETE FROM unidit_shelf WHERE id = ?', [dup.id]);
      }

      this.kernels.db.sqlExec(
        'UPDATE unidit_shelf SET tier = ?, updated_at = ? WHERE id = ?',
        [targetTier, now, current.id]
      );

      return {
        item: this.get(current.id)!,
      };
    });
  }

  public remove(input: UniditRemoveShelfInput): UniditRemoveShelfResult {
    const id = normalizeOptionalText(input.id);
    if (!id) {
      throw new Error('removeShelf: id 不能为空');
    }
    const res = this.kernels.db.sqlExec('DELETE FROM unidit_shelf WHERE id = ?', [id]);
    return {
      removed: Number(res.changes) > 0,
      id,
    };
  }

  public clear(input: UniditClearShelfInput = {}): UniditClearShelfResult {
    const tier = normalizeListOrClearTier(input.tier, 'current');
    const res =
      tier === 'all'
        ? this.kernels.db.sqlExec('DELETE FROM unidit_shelf')
        : this.kernels.db.sqlExec('DELETE FROM unidit_shelf WHERE tier = ?', [tier]);
    return {
      removedCount: Number(res.changes),
      tier,
    };
  }
}
