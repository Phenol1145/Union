/**
 * UniDesign Store — 基于 DbKernel (SQLite + openCypher) 与 PointerKernel 的存储层
 *
 * 严格遵循副作用边界：零裸 `node:fs`、零裸 `fetch`。
 * - 初始化 5 张 SQLite 表：`design_files`, `design_pages`, `design_boards`, `design_components`, `design_token_sets`
 * - 注册全部 5 类 `design.*` PointerNode 及稳定 URI 别名
 * - 维护 `CONTAINS` (严格 DAG), `INSTANTIATES`, `USES_TOKENS`, `USES_MATERIAL`, `DERIVED_FROM`, `EXTENDS` 拓扑边
 * - 计算忽略时间戳与瞬态视口字段的确定性标准型哈希 `h_canon`
 */
import {
  CONTAINS_REL,
  sha256Hex,
  stableCanonicalJson,
  type DecomposeOptions,
  type DecomposeResult,
  type EngineKernels,
  type PointerNode,
} from '../kernels/index.js';
import {
  DESIGN_BOARD_KIND,
  DESIGN_COMPONENT_KIND,
  DESIGN_DERIVED_FROM_REL,
  DESIGN_EXTENDS_REL,
  DESIGN_FILE_KIND,
  DESIGN_INSTANTIATES_REL,
  DESIGN_PAGE_KIND,
  DESIGN_TOKEN_SET_KIND,
  DESIGN_USES_MATERIAL_REL,
  DESIGN_USES_TOKENS_REL,
  type DesignBoardRecord,
  type DesignComponentPropSchema,
  type DesignComponentRecord,
  type DesignComponentVariant,
  type DesignCounts,
  type DesignExportPreset,
  type DesignFileRecord,
  type DesignLayoutMode,
  type DesignPageRecord,
  type DesignShapeNode,
  type DesignSyncMode,
  type DesignWhereUsedResult,
  type DesignWhereUsedUsage,
  type W3CTokenSetRecord,
  type W3CTokenTree,
} from './types.js';

const DESIGN_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS design_files (
  id TEXT PRIMARY KEY,
  pointer_id TEXT NOT NULL UNIQUE REFERENCES nodes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  schema_version TEXT NOT NULL DEFAULT '1.0.0',
  sync_mode TEXT NOT NULL DEFAULT 'local',
  penpot_file_id TEXT,
  penpot_team_id TEXT,
  last_synced_rev TEXT,
  default_token_set_id TEXT,
  vault_rel_path TEXT,
  canonical_hash TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS design_pages (
  id TEXT PRIMARY KEY,
  pointer_id TEXT NOT NULL UNIQUE REFERENCES nodes(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES design_files(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  page_index INTEGER NOT NULL DEFAULT 0,
  background TEXT,
  penpot_page_id TEXT,
  board_count INTEGER NOT NULL DEFAULT 0,
  canonical_hash TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS design_boards (
  id TEXT PRIMARY KEY,
  pointer_id TEXT NOT NULL UNIQUE REFERENCES nodes(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES design_files(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL REFERENCES design_pages(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  width REAL NOT NULL,
  height REAL NOT NULL,
  x REAL,
  y REAL,
  background TEXT,
  layout_mode TEXT NOT NULL DEFAULT 'none',
  css_layout_props_json TEXT NOT NULL DEFAULT '{}',
  nodes_json TEXT NOT NULL DEFAULT '[]',
  token_set_id TEXT,
  material_ptr_ids_json TEXT NOT NULL DEFAULT '[]',
  export_presets_json TEXT NOT NULL DEFAULT '[]',
  penpot_board_id TEXT,
  canonical_hash TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS design_components (
  id TEXT PRIMARY KEY,
  pointer_id TEXT NOT NULL UNIQUE REFERENCES nodes(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES design_files(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  variant_group TEXT,
  variants_json TEXT NOT NULL DEFAULT '[]',
  props_schema_json TEXT NOT NULL DEFAULT '{}',
  nodes_json TEXT NOT NULL DEFAULT '[]',
  css_rules_json TEXT NOT NULL DEFAULT '{}',
  penpot_component_id TEXT,
  canonical_hash TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS design_token_sets (
  id TEXT PRIMARY KEY,
  pointer_id TEXT NOT NULL UNIQUE REFERENCES nodes(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES design_files(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  format TEXT NOT NULL DEFAULT 'w3c-dtcg',
  tokens_json TEXT NOT NULL DEFAULT '{}',
  parent_set_id TEXT,
  theme_group TEXT,
  canonical_hash TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_design_pages_file ON design_pages(file_id, page_index);
CREATE INDEX IF NOT EXISTS idx_design_boards_file_page ON design_boards(file_id, page_id);
CREATE INDEX IF NOT EXISTS idx_design_components_file ON design_components(file_id);
CREATE INDEX IF NOT EXISTS idx_design_tokens_file_slug ON design_token_sets(file_id, slug);
`;

export function designFileAlias(fileId: string): string {
  return `design://file/${fileId}`;
}

export function designPageAlias(fileId: string, pageId: string): string {
  return `design://page/${fileId}/${pageId}`;
}

export function designBoardAlias(fileId: string, boardId: string): string {
  return `design://board/${fileId}/${boardId}`;
}

export function designComponentAlias(fileId: string, componentId: string): string {
  return `design://component/${fileId}/${componentId}`;
}

export function designTokenSetAlias(fileId: string, slug: string): string {
  return `design://tokens/${fileId}/${slug}`;
}

function slugifyId(raw: string, fallbackPrefix: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean || `${fallbackPrefix}-${Date.now().toString(36)}`;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function normalizeShapeNodeForCanonical(node: DesignShapeNode): Record<string, unknown> {
  const out: Record<string, unknown> = {
    name: node.name,
    type: node.type,
    width: node.width,
    height: node.height,
  };
  if (node.rotation !== undefined) out.rotation = node.rotation;
  if (node.opacity !== undefined) out.opacity = node.opacity;
  if (node.visible !== undefined) out.visible = node.visible;
  if (node.fill !== undefined) out.fill = node.fill;
  if (node.stroke !== undefined) out.stroke = node.stroke;
  if (node.strokeWidth !== undefined) out.strokeWidth = node.strokeWidth;
  if (node.rx !== undefined) out.rx = node.rx;
  if (node.text !== undefined) out.text = node.text;
  if (node.fontSize !== undefined) out.fontSize = node.fontSize;
  if (node.fontFamily !== undefined) out.fontFamily = node.fontFamily;
  if (node.fontWeight !== undefined) out.fontWeight = node.fontWeight;
  if (node.textAlign !== undefined) out.textAlign = node.textAlign;
  if (node.pathData !== undefined) out.pathData = node.pathData;
  if (node.x2 !== undefined) out.x2 = node.x2;
  if (node.y2 !== undefined) out.y2 = node.y2;
  if (node.materialPtrId !== undefined) out.materialPtrId = node.materialPtrId;
  if (node.componentId !== undefined) out.componentId = node.componentId;
  if (node.overrides !== undefined) out.overrides = node.overrides;
  if (node.tokenBindings !== undefined) out.tokenBindings = node.tokenBindings;
  if (node.layoutMode !== undefined) out.layoutMode = node.layoutMode;
  if (node.cssLayoutProps !== undefined) out.cssLayoutProps = node.cssLayoutProps;
  if (node.children && node.children.length > 0) {
    out.children = node.children.map(normalizeShapeNodeForCanonical);
  }
  return out;
}

/** 计算忽略时间戳与瞬态视口字段的确定性标准型哈希 h_canon */
export function computeDesignCanonicalHash(
  kind:
    | typeof DESIGN_FILE_KIND
    | typeof DESIGN_PAGE_KIND
    | typeof DESIGN_BOARD_KIND
    | typeof DESIGN_COMPONENT_KIND
    | typeof DESIGN_TOKEN_SET_KIND,
  payload: Record<string, unknown>
): string {
  switch (kind) {
    case DESIGN_FILE_KIND:
      return sha256Hex(
        stableCanonicalJson({
          kind,
          name: payload.name,
          schemaVersion: payload.schemaVersion ?? '1.0.0',
          syncMode: payload.syncMode ?? 'local',
          penpotFileId: payload.penpotFileId ?? null,
          defaultTokenSetId: payload.defaultTokenSetId ?? null,
        })
      );
    case DESIGN_PAGE_KIND:
      return sha256Hex(
        stableCanonicalJson({
          kind,
          fileId: payload.fileId,
          name: payload.name,
          index: payload.index ?? 0,
          background: payload.background ?? null,
        })
      );
    case DESIGN_BOARD_KIND: {
      const nodes = Array.isArray(payload.nodes)
        ? (payload.nodes as DesignShapeNode[]).map(normalizeShapeNodeForCanonical)
        : [];
      return sha256Hex(
        stableCanonicalJson({
          kind,
          fileId: payload.fileId,
          pageId: payload.pageId,
          name: payload.name,
          width: payload.width,
          height: payload.height,
          // 刻意忽略画布视口平移偏移 x / y 与时间戳
          background: payload.background ?? null,
          layoutMode: payload.layoutMode ?? 'none',
          cssLayoutProps: payload.cssLayoutProps ?? {},
          tokenSetId: payload.tokenSetId ?? null,
          nodes,
        })
      );
    }
    case DESIGN_COMPONENT_KIND: {
      const nodes = Array.isArray(payload.nodes)
        ? (payload.nodes as DesignShapeNode[]).map(normalizeShapeNodeForCanonical)
        : [];
      return sha256Hex(
        stableCanonicalJson({
          kind,
          fileId: payload.fileId,
          name: payload.name,
          variantGroup: payload.variantGroup ?? null,
          variants: payload.variants ?? [],
          propsSchema: payload.propsSchema ?? {},
          cssRules: payload.cssRules ?? {},
          nodes,
        })
      );
    }
    case DESIGN_TOKEN_SET_KIND:
      return sha256Hex(
        stableCanonicalJson({
          kind,
          fileId: payload.fileId,
          slug: payload.slug,
          name: payload.name,
          format: payload.format ?? 'w3c-dtcg',
          parentSetId: payload.parentSetId ?? null,
          themeGroup: payload.themeGroup ?? null,
          tokens: payload.tokens ?? {},
        })
      );
  }
}

export interface UpsertDesignFileInput {
  id?: string;
  name: string;
  schemaVersion?: string;
  syncMode?: DesignSyncMode;
  penpotFileId?: string;
  penpotTeamId?: string;
  lastSyncedRev?: string;
  defaultTokenSetId?: string;
  vaultRelPath?: string;
  derivedFromPtrId?: string;
}

export interface UpsertDesignPageInput {
  id?: string;
  fileId: string;
  name: string;
  index?: number;
  background?: string;
  penpotPageId?: string;
}

export interface UpsertDesignBoardInput {
  id?: string;
  fileId: string;
  pageId: string;
  name: string;
  width: number;
  height: number;
  x?: number;
  y?: number;
  background?: string;
  layoutMode?: DesignLayoutMode;
  cssLayoutProps?: Record<string, string | number>;
  nodes?: DesignShapeNode[];
  tokenSetId?: string;
  materialPtrIds?: string[];
  exportPresets?: DesignExportPreset[];
  penpotBoardId?: string;
  derivedFromPtrId?: string;
}

export interface UpsertDesignComponentInput {
  id?: string;
  fileId: string;
  name: string;
  variantGroup?: string;
  variants?: DesignComponentVariant[];
  propsSchema?: Record<string, DesignComponentPropSchema>;
  nodes?: DesignShapeNode[];
  cssRules?: Record<string, string | number>;
  penpotComponentId?: string;
}

export interface UpsertTokenSetInput {
  id?: string;
  fileId: string;
  slug?: string;
  name: string;
  tokens: W3CTokenTree;
  parentSetId?: string;
  themeGroup?: string;
  derivedFromPtrId?: string;
}

interface RawFileRow {
  id: string;
  pointer_id: string;
  name: string;
  schema_version: string;
  sync_mode: string;
  penpot_file_id: string | null;
  penpot_team_id: string | null;
  last_synced_rev: string | null;
  default_token_set_id: string | null;
  vault_rel_path: string | null;
  canonical_hash: string | null;
  created_at: number;
  updated_at: number;
}

interface RawPageRow {
  id: string;
  pointer_id: string;
  file_id: string;
  name: string;
  page_index: number;
  background: string | null;
  penpot_page_id: string | null;
  board_count: number;
  canonical_hash: string | null;
  created_at: number;
  updated_at: number;
}

interface RawBoardRow {
  id: string;
  pointer_id: string;
  file_id: string;
  page_id: string;
  name: string;
  width: number;
  height: number;
  x: number | null;
  y: number | null;
  background: string | null;
  layout_mode: string;
  css_layout_props_json: string;
  nodes_json: string;
  token_set_id: string | null;
  material_ptr_ids_json: string;
  export_presets_json: string;
  penpot_board_id: string | null;
  canonical_hash: string | null;
  created_at: number;
  updated_at: number;
}

interface RawComponentRow {
  id: string;
  pointer_id: string;
  file_id: string;
  name: string;
  variant_group: string | null;
  variants_json: string;
  props_schema_json: string;
  nodes_json: string;
  css_rules_json: string;
  penpot_component_id: string | null;
  canonical_hash: string | null;
  created_at: number;
  updated_at: number;
}

interface RawTokenSetRow {
  id: string;
  pointer_id: string;
  file_id: string;
  slug: string;
  name: string;
  format: string;
  tokens_json: string;
  parent_set_id: string | null;
  theme_group: string | null;
  canonical_hash: string | null;
  created_at: number;
  updated_at: number;
}

export class DesignStore {
  constructor(public readonly kernels: EngineKernels) {
    this.initSchema();
  }

  private initSchema(): void {
    // 逐条执行 DDL，避免依赖多语句 exec 差异
    const statements = DESIGN_SCHEMA_SQL.split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const stmt of statements) {
      this.kernels.db.sqlExec(`${stmt};`);
    }
  }

  private ensureEdge(srcId: string, dstId: string, relType: string, orderIndex?: number): void {
    const existing = this.kernels.db.sqlQuery<{ id: string }>(
      'SELECT id FROM edges WHERE src_id = ? AND dst_id = ? AND rel_type = ? LIMIT 1',
      [srcId, dstId, relType]
    );
    if (existing.length > 0) return;
    this.kernels.pointer.link(srcId, dstId, relType, {}, orderIndex !== undefined ? { orderIndex } : undefined);
  }

  private replaceOutgoingEdges(srcId: string, relType: string, dstIds: string[]): void {
    this.kernels.db.sqlExec('DELETE FROM edges WHERE src_id = ? AND rel_type = ?', [srcId, relType]);
    const unique = Array.from(new Set(dstIds));
    for (let i = 0; i < unique.length; i += 1) {
      this.ensureEdge(srcId, unique[i]!, relType, i);
    }
  }

  private mapFileRow(row: RawFileRow): DesignFileRecord {
    return {
      id: row.id,
      pointerId: row.pointer_id,
      name: row.name,
      schemaVersion: row.schema_version,
      syncMode: row.sync_mode as DesignSyncMode,
      ...(row.penpot_file_id ? { penpotFileId: row.penpot_file_id } : {}),
      ...(row.penpot_team_id ? { penpotTeamId: row.penpot_team_id } : {}),
      ...(row.last_synced_rev ? { lastSyncedRev: row.last_synced_rev } : {}),
      ...(row.default_token_set_id ? { defaultTokenSetId: row.default_token_set_id } : {}),
      ...(row.vault_rel_path ? { vaultRelPath: row.vault_rel_path } : {}),
      canonicalHash: row.canonical_hash ?? null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  private mapPageRow(row: RawPageRow): DesignPageRecord {
    return {
      id: row.id,
      pointerId: row.pointer_id,
      fileId: row.file_id,
      name: row.name,
      index: Number(row.page_index),
      ...(row.background ? { background: row.background } : {}),
      ...(row.penpot_page_id ? { penpotPageId: row.penpot_page_id } : {}),
      boardCount: Number(row.board_count),
      canonicalHash: row.canonical_hash ?? null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  private mapBoardRow(row: RawBoardRow): DesignBoardRecord {
    return {
      id: row.id,
      pointerId: row.pointer_id,
      fileId: row.file_id,
      pageId: row.page_id,
      name: row.name,
      width: Number(row.width),
      height: Number(row.height),
      ...(row.x !== null && row.x !== undefined ? { x: Number(row.x) } : {}),
      ...(row.y !== null && row.y !== undefined ? { y: Number(row.y) } : {}),
      ...(row.background ? { background: row.background } : {}),
      layoutMode: row.layout_mode as DesignLayoutMode,
      cssLayoutProps: safeJsonParse<Record<string, string | number>>(row.css_layout_props_json, {}),
      nodes: safeJsonParse<DesignShapeNode[]>(row.nodes_json, []),
      ...(row.token_set_id ? { tokenSetId: row.token_set_id } : {}),
      materialPtrIds: safeJsonParse<string[]>(row.material_ptr_ids_json, []),
      exportPresets: safeJsonParse<DesignExportPreset[]>(row.export_presets_json, []),
      ...(row.penpot_board_id ? { penpotBoardId: row.penpot_board_id } : {}),
      canonicalHash: row.canonical_hash ?? null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  private mapComponentRow(row: RawComponentRow): DesignComponentRecord {
    return {
      id: row.id,
      pointerId: row.pointer_id,
      fileId: row.file_id,
      name: row.name,
      ...(row.variant_group ? { variantGroup: row.variant_group } : {}),
      variants: safeJsonParse<DesignComponentVariant[]>(row.variants_json, []),
      propsSchema: safeJsonParse<Record<string, DesignComponentPropSchema>>(row.props_schema_json, {}),
      nodes: safeJsonParse<DesignShapeNode[]>(row.nodes_json, []),
      cssRules: safeJsonParse<Record<string, string | number>>(row.css_rules_json, {}),
      ...(row.penpot_component_id ? { penpotComponentId: row.penpot_component_id } : {}),
      canonicalHash: row.canonical_hash ?? null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  private mapTokenSetRow(row: RawTokenSetRow): W3CTokenSetRecord {
    return {
      id: row.id,
      pointerId: row.pointer_id,
      fileId: row.file_id,
      slug: row.slug,
      name: row.name,
      format: 'w3c-dtcg',
      tokens: safeJsonParse<W3CTokenTree>(row.tokens_json, {}),
      ...(row.parent_set_id ? { parentSetId: row.parent_set_id } : {}),
      ...(row.theme_group ? { themeGroup: row.theme_group } : {}),
      canonicalHash: row.canonical_hash ?? null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  // ---------- File CRUD ----------

  public upsertFile(input: UpsertDesignFileInput): DesignFileRecord {
    const name = input.name.trim() || 'Untitled Design';
    const fileId = input.id?.trim() || slugifyId(name, 'file');
    const schemaVersion = input.schemaVersion ?? '1.0.0';
    const syncMode: DesignSyncMode = input.syncMode ?? 'local';

    return this.kernels.db.transaction(() => {
      const existing = this.getFile(fileId);
      const canonicalHash = computeDesignCanonicalHash(DESIGN_FILE_KIND, {
        name,
        schemaVersion,
        syncMode,
        penpotFileId: input.penpotFileId ?? existing?.penpotFileId,
        defaultTokenSetId: input.defaultTokenSetId ?? existing?.defaultTokenSetId,
      });
      const now = Date.now();
      const props: Record<string, unknown> = {
        fileId,
        name,
        schemaVersion,
        syncMode,
        penpotFileId: input.penpotFileId ?? existing?.penpotFileId ?? null,
        penpotTeamId: input.penpotTeamId ?? existing?.penpotTeamId ?? null,
        lastSyncedRev: input.lastSyncedRev ?? existing?.lastSyncedRev ?? null,
        defaultTokenSetId: input.defaultTokenSetId ?? existing?.defaultTokenSetId ?? null,
        vaultRelPath: input.vaultRelPath ?? existing?.vaultRelPath ?? null,
      };

      let pointerId: string;
      if (existing) {
        const updatedNode = this.kernels.pointer.updateNode(existing.pointerId, {
          kind: DESIGN_FILE_KIND,
          label: name,
          props,
          canonicalHash,
        });
        pointerId = updatedNode.id;
        this.kernels.db.sqlExec(
          `UPDATE design_files
           SET name = ?, schema_version = ?, sync_mode = ?, penpot_file_id = ?, penpot_team_id = ?,
               last_synced_rev = ?, default_token_set_id = ?, vault_rel_path = ?, canonical_hash = ?, updated_at = ?
           WHERE id = ?`,
          [
            name,
            schemaVersion,
            syncMode,
            (props.penpotFileId as string | null) ?? null,
            (props.penpotTeamId as string | null) ?? null,
            (props.lastSyncedRev as string | null) ?? null,
            (props.defaultTokenSetId as string | null) ?? null,
            (props.vaultRelPath as string | null) ?? null,
            canonicalHash,
            now,
            fileId,
          ]
        );
      } else {
        const node = this.kernels.pointer.createAtom({
          kind: DESIGN_FILE_KIND,
          label: name,
          props,
          canonicalHash,
          alias: designFileAlias(fileId),
        });
        pointerId = node.id;
        this.kernels.db.sqlExec(
          `INSERT INTO design_files (
             id, pointer_id, name, schema_version, sync_mode, penpot_file_id, penpot_team_id,
             last_synced_rev, default_token_set_id, vault_rel_path, canonical_hash, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            fileId,
            pointerId,
            name,
            schemaVersion,
            syncMode,
            (props.penpotFileId as string | null) ?? null,
            (props.penpotTeamId as string | null) ?? null,
            (props.lastSyncedRev as string | null) ?? null,
            (props.defaultTokenSetId as string | null) ?? null,
            (props.vaultRelPath as string | null) ?? null,
            canonicalHash,
            now,
            now,
          ]
        );
      }

      if (props.defaultTokenSetId && typeof props.defaultTokenSetId === 'string') {
        const ts = this.getTokenSet(props.defaultTokenSetId, fileId);
        if (ts) {
          this.ensureEdge(pointerId, ts.pointerId, DESIGN_USES_TOKENS_REL);
        }
      }

      if (input.derivedFromPtrId) {
        const srcPtr = this.kernels.pointer.resolve(input.derivedFromPtrId);
        if (srcPtr) {
          this.ensureEdge(pointerId, srcPtr.id, DESIGN_DERIVED_FROM_REL);
        }
      }

      return this.getFile(fileId)!;
    });
  }

  public getFile(idOrPtrOrAlias: string): DesignFileRecord | null {
    const rows = this.kernels.db.sqlQuery<RawFileRow>(
      'SELECT * FROM design_files WHERE id = ? OR pointer_id = ? OR penpot_file_id = ? LIMIT 1',
      [idOrPtrOrAlias, idOrPtrOrAlias, idOrPtrOrAlias]
    );
    if (rows.length > 0) return this.mapFileRow(rows[0]!);
    const resolved = this.kernels.pointer.resolve(idOrPtrOrAlias);
    if (resolved && resolved.kind === DESIGN_FILE_KIND) {
      const byPtr = this.kernels.db.sqlQuery<RawFileRow>(
        'SELECT * FROM design_files WHERE pointer_id = ? LIMIT 1',
        [resolved.id]
      );
      if (byPtr.length > 0) return this.mapFileRow(byPtr[0]!);
    }
    return null;
  }

  public listFiles(): DesignFileRecord[] {
    const rows = this.kernels.db.sqlQuery<RawFileRow>(
      'SELECT * FROM design_files ORDER BY updated_at DESC, created_at DESC'
    );
    return rows.map((r) => this.mapFileRow(r));
  }

  public deleteFile(idOrPtr: string): { id: string; deleted: boolean } {
    const existing = this.getFile(idOrPtr);
    if (!existing) return { id: idOrPtr, deleted: false };
    return this.kernels.db.transaction(() => {
      const pages = this.listPages(existing.id);
      const boards = this.listBoards({ fileId: existing.id });
      const components = this.listComponents(existing.id);
      const tokenSets = this.listTokenSets(existing.id);
      this.kernels.db.sqlExec('DELETE FROM design_files WHERE id = ?', [existing.id]);
      for (const b of boards) {
        this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [b.pointerId]);
      }
      for (const p of pages) {
        this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [p.pointerId]);
      }
      for (const c of components) {
        this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [c.pointerId]);
      }
      for (const t of tokenSets) {
        this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [t.pointerId]);
      }
      this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [existing.pointerId]);
      return { id: existing.id, deleted: true };
    });
  }

  // ---------- Page CRUD ----------

  public upsertPage(input: UpsertDesignPageInput): DesignPageRecord {
    const file = this.getFile(input.fileId);
    if (!file) {
      throw new Error(`DesignFile 不存在: ${input.fileId}`);
    }
    const name = input.name.trim() || 'Page 1';
    const pageId = input.id?.trim() || slugifyId(name, 'page');
    const existing = this.getPage(pageId);
    const index =
      input.index !== undefined
        ? input.index
        : existing
          ? existing.index
          : this.listPages(file.id).length;
    const background = input.background ?? existing?.background;
    const penpotPageId = input.penpotPageId ?? existing?.penpotPageId;

    return this.kernels.db.transaction(() => {
      const canonicalHash = computeDesignCanonicalHash(DESIGN_PAGE_KIND, {
        fileId: file.id,
        name,
        index,
        background,
      });
      const now = Date.now();
      const props: Record<string, unknown> = {
        fileId: file.id,
        pageId,
        name,
        index,
        background: background ?? null,
        penpotPageId: penpotPageId ?? null,
      };

      let pointerId: string;
      if (existing) {
        const updatedNode = this.kernels.pointer.updateNode(existing.pointerId, {
          kind: DESIGN_PAGE_KIND,
          label: name,
          props,
          canonicalHash,
        });
        pointerId = updatedNode.id;
        this.kernels.db.sqlExec(
          `UPDATE design_pages
           SET name = ?, page_index = ?, background = ?, penpot_page_id = ?, canonical_hash = ?, updated_at = ?
           WHERE id = ?`,
          [name, index, background ?? null, penpotPageId ?? null, canonicalHash, now, pageId]
        );
      } else {
        const node = this.kernels.pointer.createAtom({
          kind: DESIGN_PAGE_KIND,
          label: name,
          props,
          canonicalHash,
          alias: designPageAlias(file.id, pageId),
        });
        pointerId = node.id;
        this.kernels.db.sqlExec(
          `INSERT INTO design_pages (
             id, pointer_id, file_id, name, page_index, background, penpot_page_id, board_count, canonical_hash, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
          [
            pageId,
            pointerId,
            file.id,
            name,
            index,
            background ?? null,
            penpotPageId ?? null,
            canonicalHash,
            now,
            now,
          ]
        );
      }

      this.ensureEdge(file.pointerId, pointerId, CONTAINS_REL, index);
      return this.getPage(pageId)!;
    });
  }

  public getPage(idOrPtrOrAlias: string): DesignPageRecord | null {
    const rows = this.kernels.db.sqlQuery<RawPageRow>(
      'SELECT * FROM design_pages WHERE id = ? OR pointer_id = ? LIMIT 1',
      [idOrPtrOrAlias, idOrPtrOrAlias]
    );
    if (rows.length > 0) return this.mapPageRow(rows[0]!);
    const resolved = this.kernels.pointer.resolve(idOrPtrOrAlias);
    if (resolved && resolved.kind === DESIGN_PAGE_KIND) {
      const byPtr = this.kernels.db.sqlQuery<RawPageRow>(
        'SELECT * FROM design_pages WHERE pointer_id = ? LIMIT 1',
        [resolved.id]
      );
      if (byPtr.length > 0) return this.mapPageRow(byPtr[0]!);
    }
    return null;
  }

  public listPages(fileId: string): DesignPageRecord[] {
    const file = this.getFile(fileId);
    const targetFileId = file ? file.id : fileId;
    const rows = this.kernels.db.sqlQuery<RawPageRow>(
      'SELECT * FROM design_pages WHERE file_id = ? ORDER BY page_index ASC, created_at ASC',
      [targetFileId]
    );
    return rows.map((r) => this.mapPageRow(r));
  }

  public deletePage(idOrPtr: string): { id: string; deleted: boolean } {
    const existing = this.getPage(idOrPtr);
    if (!existing) return { id: idOrPtr, deleted: false };
    return this.kernels.db.transaction(() => {
      const boards = this.listBoards({ pageId: existing.id });
      this.kernels.db.sqlExec('DELETE FROM design_pages WHERE id = ?', [existing.id]);
      for (const b of boards) {
        this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [b.pointerId]);
      }
      this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [existing.pointerId]);
      return { id: existing.id, deleted: true };
    });
  }

  // ---------- Board CRUD ----------

  private collectNodeRefs(nodes: DesignShapeNode[]): {
    componentIds: string[];
    materialPtrIds: string[];
  } {
    const componentIds: string[] = [];
    const materialPtrIds: string[] = [];
    const walk = (items: DesignShapeNode[]): void => {
      for (const n of items) {
        if (n.type === 'component_instance' && n.componentId) {
          componentIds.push(n.componentId);
        }
        if (n.materialPtrId) {
          materialPtrIds.push(n.materialPtrId);
        }
        if (n.children && n.children.length > 0) {
          walk(n.children);
        }
      }
    };
    walk(nodes);
    return {
      componentIds: Array.from(new Set(componentIds)),
      materialPtrIds: Array.from(new Set(materialPtrIds)),
    };
  }

  private refreshPageBoardCount(pageId: string): void {
    const countRows = this.kernels.db.sqlQuery<{ cnt: number }>(
      'SELECT COUNT(1) AS cnt FROM design_boards WHERE page_id = ?',
      [pageId]
    );
    const cnt = Number(countRows[0]?.cnt ?? 0);
    this.kernels.db.sqlExec('UPDATE design_pages SET board_count = ? WHERE id = ?', [cnt, pageId]);
  }

  public upsertBoard(input: UpsertDesignBoardInput): DesignBoardRecord {
    const file = this.getFile(input.fileId);
    if (!file) {
      throw new Error(`DesignFile 不存在: ${input.fileId}`);
    }
    const page = this.getPage(input.pageId);
    if (!page || page.fileId !== file.id) {
      throw new Error(`DesignPage 不存在或不属于文件 ${file.id}: ${input.pageId}`);
    }

    const name = input.name.trim() || 'Board';
    const boardId = input.id?.trim() || slugifyId(name, 'board');
    const existing = this.getBoard(boardId);
    const width = Number.isFinite(input.width) && input.width > 0 ? input.width : 800;
    const height = Number.isFinite(input.height) && input.height > 0 ? input.height : 600;
    const layoutMode: DesignLayoutMode = input.layoutMode ?? existing?.layoutMode ?? 'none';
    const cssLayoutProps = input.cssLayoutProps ?? existing?.cssLayoutProps ?? {};
    const nodes = input.nodes ?? existing?.nodes ?? [];
    const tokenSetId = input.tokenSetId !== undefined ? input.tokenSetId : existing?.tokenSetId;
    const background = input.background !== undefined ? input.background : existing?.background;
    const exportPresets = input.exportPresets ?? existing?.exportPresets ?? [];
    const penpotBoardId = input.penpotBoardId ?? existing?.penpotBoardId;

    const extracted = this.collectNodeRefs(nodes);
    const materialPtrIds = Array.from(
      new Set([...(input.materialPtrIds ?? existing?.materialPtrIds ?? []), ...extracted.materialPtrIds])
    );

    return this.kernels.db.transaction(() => {
      const canonicalHash = computeDesignCanonicalHash(DESIGN_BOARD_KIND, {
        fileId: file.id,
        pageId: page.id,
        name,
        width,
        height,
        background,
        layoutMode,
        cssLayoutProps,
        tokenSetId,
        nodes,
      });
      const now = Date.now();
      const props: Record<string, unknown> = {
        fileId: file.id,
        pageId: page.id,
        boardId,
        name,
        width,
        height,
        layoutMode,
        cssLayoutProps,
        tokenSetId: tokenSetId ?? null,
        materialPtrIds,
        exportPresets,
        penpotBoardId: penpotBoardId ?? null,
      };

      let pointerId: string;
      if (existing) {
        const updatedNode = this.kernels.pointer.updateNode(existing.pointerId, {
          kind: DESIGN_BOARD_KIND,
          label: name,
          props,
          canonicalHash,
        });
        pointerId = updatedNode.id;
        this.kernels.db.sqlExec(
          `UPDATE design_boards
           SET page_id = ?, name = ?, width = ?, height = ?, x = ?, y = ?, background = ?,
               layout_mode = ?, css_layout_props_json = ?, nodes_json = ?, token_set_id = ?,
               material_ptr_ids_json = ?, export_presets_json = ?, penpot_board_id = ?,
               canonical_hash = ?, updated_at = ?
           WHERE id = ?`,
          [
            page.id,
            name,
            width,
            height,
            input.x ?? existing.x ?? null,
            input.y ?? existing.y ?? null,
            background ?? null,
            layoutMode,
            JSON.stringify(cssLayoutProps),
            JSON.stringify(nodes),
            tokenSetId ?? null,
            JSON.stringify(materialPtrIds),
            JSON.stringify(exportPresets),
            penpotBoardId ?? null,
            canonicalHash,
            now,
            boardId,
          ]
        );
      } else {
        const node = this.kernels.pointer.createAtom({
          kind: DESIGN_BOARD_KIND,
          label: name,
          props,
          canonicalHash,
          alias: designBoardAlias(file.id, boardId),
        });
        pointerId = node.id;
        this.kernels.db.sqlExec(
          `INSERT INTO design_boards (
             id, pointer_id, file_id, page_id, name, width, height, x, y, background,
             layout_mode, css_layout_props_json, nodes_json, token_set_id, material_ptr_ids_json,
             export_presets_json, penpot_board_id, canonical_hash, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            boardId,
            pointerId,
            file.id,
            page.id,
            name,
            width,
            height,
            input.x ?? null,
            input.y ?? null,
            background ?? null,
            layoutMode,
            JSON.stringify(cssLayoutProps),
            JSON.stringify(nodes),
            tokenSetId ?? null,
            JSON.stringify(materialPtrIds),
            JSON.stringify(exportPresets),
            penpotBoardId ?? null,
            canonicalHash,
            now,
            now,
          ]
        );
      }

      this.ensureEdge(page.pointerId, pointerId, CONTAINS_REL);

      // 同步 INSTANTIATES 边
      const compPtrIds: string[] = [];
      for (const compId of extracted.componentIds) {
        const comp = this.getComponent(compId);
        if (comp) compPtrIds.push(comp.pointerId);
      }
      this.replaceOutgoingEdges(pointerId, DESIGN_INSTANTIATES_REL, compPtrIds);

      // 同步 USES_TOKENS 边
      const tokenPtrIds: string[] = [];
      if (tokenSetId) {
        const ts = this.getTokenSet(tokenSetId, file.id);
        if (ts) tokenPtrIds.push(ts.pointerId);
      }
      this.replaceOutgoingEdges(pointerId, DESIGN_USES_TOKENS_REL, tokenPtrIds);

      // 安全同步 USES_MATERIAL 边（仅当目标节点在 PointerKernel 中存在时建立图谱边）
      const resolvedMaterialPtrIds: string[] = [];
      for (const matRef of materialPtrIds) {
        const matNode = this.kernels.pointer.resolve(matRef);
        if (matNode) resolvedMaterialPtrIds.push(matNode.id);
      }
      this.replaceOutgoingEdges(pointerId, DESIGN_USES_MATERIAL_REL, resolvedMaterialPtrIds);

      if (input.derivedFromPtrId) {
        const srcPtr = this.kernels.pointer.resolve(input.derivedFromPtrId);
        if (srcPtr) {
          this.ensureEdge(pointerId, srcPtr.id, DESIGN_DERIVED_FROM_REL);
        }
      }

      this.refreshPageBoardCount(page.id);
      return this.getBoard(boardId)!;
    });
  }

  public getBoard(idOrPtrOrAlias: string): DesignBoardRecord | null {
    const rows = this.kernels.db.sqlQuery<RawBoardRow>(
      'SELECT * FROM design_boards WHERE id = ? OR pointer_id = ? LIMIT 1',
      [idOrPtrOrAlias, idOrPtrOrAlias]
    );
    if (rows.length > 0) return this.mapBoardRow(rows[0]!);
    const resolved = this.kernels.pointer.resolve(idOrPtrOrAlias);
    if (resolved && resolved.kind === DESIGN_BOARD_KIND) {
      const byPtr = this.kernels.db.sqlQuery<RawBoardRow>(
        'SELECT * FROM design_boards WHERE pointer_id = ? LIMIT 1',
        [resolved.id]
      );
      if (byPtr.length > 0) return this.mapBoardRow(byPtr[0]!);
    }
    return null;
  }

  public listBoards(filter: { fileId?: string; pageId?: string } = {}): DesignBoardRecord[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter.fileId) {
      const f = this.getFile(filter.fileId);
      clauses.push('file_id = ?');
      params.push(f ? f.id : filter.fileId);
    }
    if (filter.pageId) {
      const p = this.getPage(filter.pageId);
      clauses.push('page_id = ?');
      params.push(p ? p.id : filter.pageId);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.kernels.db.sqlQuery<RawBoardRow>(
      `SELECT * FROM design_boards ${whereSql} ORDER BY created_at ASC`,
      params
    );
    return rows.map((r) => this.mapBoardRow(r));
  }

  public deleteBoard(idOrPtr: string): { id: string; deleted: boolean } {
    const existing = this.getBoard(idOrPtr);
    if (!existing) return { id: idOrPtr, deleted: false };
    return this.kernels.db.transaction(() => {
      this.kernels.db.sqlExec('DELETE FROM design_boards WHERE id = ?', [existing.id]);
      this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [existing.pointerId]);
      this.refreshPageBoardCount(existing.pageId);
      return { id: existing.id, deleted: true };
    });
  }

  // ---------- Component CRUD ----------

  public upsertComponent(input: UpsertDesignComponentInput): DesignComponentRecord {
    const file = this.getFile(input.fileId);
    if (!file) {
      throw new Error(`DesignFile 不存在: ${input.fileId}`);
    }
    const name = input.name.trim() || 'Component';
    const componentId = input.id?.trim() || slugifyId(name, 'cmp');
    const existing = this.getComponent(componentId);
    const variantGroup = input.variantGroup !== undefined ? input.variantGroup : existing?.variantGroup;
    const variants = input.variants ?? existing?.variants ?? [];
    const propsSchema = input.propsSchema ?? existing?.propsSchema ?? {};
    const nodes = input.nodes ?? existing?.nodes ?? [];
    const cssRules = input.cssRules ?? existing?.cssRules ?? {};
    const penpotComponentId = input.penpotComponentId ?? existing?.penpotComponentId;

    return this.kernels.db.transaction(() => {
      const canonicalHash = computeDesignCanonicalHash(DESIGN_COMPONENT_KIND, {
        fileId: file.id,
        name,
        variantGroup,
        variants,
        propsSchema,
        cssRules,
        nodes,
      });
      const now = Date.now();
      const props: Record<string, unknown> = {
        fileId: file.id,
        componentId,
        name,
        variantGroup: variantGroup ?? null,
        variants,
        propsSchema,
        cssRules,
        penpotComponentId: penpotComponentId ?? null,
      };

      let pointerId: string;
      if (existing) {
        const updatedNode = this.kernels.pointer.updateNode(existing.pointerId, {
          kind: DESIGN_COMPONENT_KIND,
          label: name,
          props,
          canonicalHash,
        });
        pointerId = updatedNode.id;
        this.kernels.db.sqlExec(
          `UPDATE design_components
           SET name = ?, variant_group = ?, variants_json = ?, props_schema_json = ?,
               nodes_json = ?, css_rules_json = ?, penpot_component_id = ?, canonical_hash = ?, updated_at = ?
           WHERE id = ?`,
          [
            name,
            variantGroup ?? null,
            JSON.stringify(variants),
            JSON.stringify(propsSchema),
            JSON.stringify(nodes),
            JSON.stringify(cssRules),
            penpotComponentId ?? null,
            canonicalHash,
            now,
            componentId,
          ]
        );
      } else {
        const node = this.kernels.pointer.createAtom({
          kind: DESIGN_COMPONENT_KIND,
          label: name,
          props,
          canonicalHash,
          alias: designComponentAlias(file.id, componentId),
        });
        pointerId = node.id;
        this.kernels.db.sqlExec(
          `INSERT INTO design_components (
             id, pointer_id, file_id, name, variant_group, variants_json, props_schema_json,
             nodes_json, css_rules_json, penpot_component_id, canonical_hash, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            componentId,
            pointerId,
            file.id,
            name,
            variantGroup ?? null,
            JSON.stringify(variants),
            JSON.stringify(propsSchema),
            JSON.stringify(nodes),
            JSON.stringify(cssRules),
            penpotComponentId ?? null,
            canonicalHash,
            now,
            now,
          ]
        );
      }

      this.ensureEdge(file.pointerId, pointerId, CONTAINS_REL);
      return this.getComponent(componentId)!;
    });
  }

  public getComponent(idOrPtrOrAlias: string): DesignComponentRecord | null {
    const rows = this.kernels.db.sqlQuery<RawComponentRow>(
      'SELECT * FROM design_components WHERE id = ? OR pointer_id = ? LIMIT 1',
      [idOrPtrOrAlias, idOrPtrOrAlias]
    );
    if (rows.length > 0) return this.mapComponentRow(rows[0]!);
    const resolved = this.kernels.pointer.resolve(idOrPtrOrAlias);
    if (resolved && resolved.kind === DESIGN_COMPONENT_KIND) {
      const byPtr = this.kernels.db.sqlQuery<RawComponentRow>(
        'SELECT * FROM design_components WHERE pointer_id = ? LIMIT 1',
        [resolved.id]
      );
      if (byPtr.length > 0) return this.mapComponentRow(byPtr[0]!);
    }
    return null;
  }

  public listComponents(fileId?: string): DesignComponentRecord[] {
    if (fileId) {
      const f = this.getFile(fileId);
      const rows = this.kernels.db.sqlQuery<RawComponentRow>(
        'SELECT * FROM design_components WHERE file_id = ? ORDER BY created_at ASC',
        [f ? f.id : fileId]
      );
      return rows.map((r) => this.mapComponentRow(r));
    }
    const rows = this.kernels.db.sqlQuery<RawComponentRow>(
      'SELECT * FROM design_components ORDER BY created_at ASC'
    );
    return rows.map((r) => this.mapComponentRow(r));
  }

  public deleteComponent(idOrPtr: string): { id: string; deleted: boolean } {
    const existing = this.getComponent(idOrPtr);
    if (!existing) return { id: idOrPtr, deleted: false };
    return this.kernels.db.transaction(() => {
      this.kernels.db.sqlExec('DELETE FROM design_components WHERE id = ?', [existing.id]);
      this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [existing.pointerId]);
      return { id: existing.id, deleted: true };
    });
  }

  // ---------- Token Set CRUD ----------

  public upsertTokenSet(input: UpsertTokenSetInput): W3CTokenSetRecord {
    const file = this.getFile(input.fileId);
    if (!file) {
      throw new Error(`DesignFile 不存在: ${input.fileId}`);
    }
    const name = input.name.trim() || 'Default Tokens';
    const slug = slugifyId(input.slug ?? name, 'tokens');
    const id = input.id?.trim() || `${file.id}:${slug}`;
    const existing = this.getTokenSet(id, file.id);
    const parentSetId = input.parentSetId !== undefined ? input.parentSetId : existing?.parentSetId;
    const themeGroup = input.themeGroup !== undefined ? input.themeGroup : existing?.themeGroup;

    return this.kernels.db.transaction(() => {
      const canonicalHash = computeDesignCanonicalHash(DESIGN_TOKEN_SET_KIND, {
        fileId: file.id,
        slug,
        name,
        format: 'w3c-dtcg',
        parentSetId,
        themeGroup,
        tokens: input.tokens,
      });
      const now = Date.now();
      const props: Record<string, unknown> = {
        fileId: file.id,
        tokenSetId: id,
        slug,
        name,
        format: 'w3c-dtcg',
        parentSetId: parentSetId ?? null,
        themeGroup: themeGroup ?? null,
        tokens: input.tokens,
      };

      let pointerId: string;
      if (existing) {
        const updatedNode = this.kernels.pointer.updateNode(existing.pointerId, {
          kind: DESIGN_TOKEN_SET_KIND,
          label: name,
          props,
          canonicalHash,
        });
        pointerId = updatedNode.id;
        this.kernels.db.sqlExec(
          `UPDATE design_token_sets
           SET slug = ?, name = ?, tokens_json = ?, parent_set_id = ?, theme_group = ?, canonical_hash = ?, updated_at = ?
           WHERE id = ?`,
          [
            slug,
            name,
            JSON.stringify(input.tokens),
            parentSetId ?? null,
            themeGroup ?? null,
            canonicalHash,
            now,
            existing.id,
          ]
        );
      } else {
        const node = this.kernels.pointer.createAtom({
          kind: DESIGN_TOKEN_SET_KIND,
          label: name,
          props,
          canonicalHash,
          alias: designTokenSetAlias(file.id, slug),
        });
        pointerId = node.id;
        this.kernels.db.sqlExec(
          `INSERT INTO design_token_sets (
             id, pointer_id, file_id, slug, name, format, tokens_json, parent_set_id, theme_group, canonical_hash, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, 'w3c-dtcg', ?, ?, ?, ?, ?, ?)`,
          [
            id,
            pointerId,
            file.id,
            slug,
            name,
            JSON.stringify(input.tokens),
            parentSetId ?? null,
            themeGroup ?? null,
            canonicalHash,
            now,
            now,
          ]
        );
      }

      this.ensureEdge(file.pointerId, pointerId, DESIGN_USES_TOKENS_REL);

      const extendsTargets: string[] = [];
      if (parentSetId) {
        const parent = this.getTokenSet(parentSetId, file.id);
        if (parent) extendsTargets.push(parent.pointerId);
      }
      this.replaceOutgoingEdges(pointerId, DESIGN_EXTENDS_REL, extendsTargets);

      if (input.derivedFromPtrId) {
        const srcPtr = this.kernels.pointer.resolve(input.derivedFromPtrId);
        if (srcPtr) {
          this.ensureEdge(pointerId, srcPtr.id, DESIGN_DERIVED_FROM_REL);
        }
      }

      return this.getTokenSet(existing ? existing.id : id, file.id)!;
    });
  }

  public getTokenSet(idOrSlugOrPtr: string, fileId?: string): W3CTokenSetRecord | null {
    const byId = this.kernels.db.sqlQuery<RawTokenSetRow>(
      'SELECT * FROM design_token_sets WHERE id = ? OR pointer_id = ? LIMIT 1',
      [idOrSlugOrPtr, idOrSlugOrPtr]
    );
    if (byId.length > 0) return this.mapTokenSetRow(byId[0]!);

    if (fileId) {
      const f = this.getFile(fileId);
      const fid = f ? f.id : fileId;
      const bySlug = this.kernels.db.sqlQuery<RawTokenSetRow>(
        'SELECT * FROM design_token_sets WHERE file_id = ? AND slug = ? LIMIT 1',
        [fid, idOrSlugOrPtr]
      );
      if (bySlug.length > 0) return this.mapTokenSetRow(bySlug[0]!);
    } else {
      const bySlugAny = this.kernels.db.sqlQuery<RawTokenSetRow>(
        'SELECT * FROM design_token_sets WHERE slug = ? LIMIT 1',
        [idOrSlugOrPtr]
      );
      if (bySlugAny.length > 0) return this.mapTokenSetRow(bySlugAny[0]!);
    }

    const resolved = this.kernels.pointer.resolve(idOrSlugOrPtr);
    if (resolved && resolved.kind === DESIGN_TOKEN_SET_KIND) {
      const byPtr = this.kernels.db.sqlQuery<RawTokenSetRow>(
        'SELECT * FROM design_token_sets WHERE pointer_id = ? LIMIT 1',
        [resolved.id]
      );
      if (byPtr.length > 0) return this.mapTokenSetRow(byPtr[0]!);
    }
    return null;
  }

  public listTokenSets(fileId?: string): W3CTokenSetRecord[] {
    if (fileId) {
      const f = this.getFile(fileId);
      const rows = this.kernels.db.sqlQuery<RawTokenSetRow>(
        'SELECT * FROM design_token_sets WHERE file_id = ? ORDER BY created_at ASC',
        [f ? f.id : fileId]
      );
      return rows.map((r) => this.mapTokenSetRow(r));
    }
    const rows = this.kernels.db.sqlQuery<RawTokenSetRow>(
      'SELECT * FROM design_token_sets ORDER BY created_at ASC'
    );
    return rows.map((r) => this.mapTokenSetRow(r));
  }

  public deleteTokenSet(idOrPtr: string, fileId?: string): { id: string; deleted: boolean } {
    const existing = this.getTokenSet(idOrPtr, fileId);
    if (!existing) return { id: idOrPtr, deleted: false };
    return this.kernels.db.transaction(() => {
      this.kernels.db.sqlExec('DELETE FROM design_token_sets WHERE id = ?', [existing.id]);
      this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [existing.pointerId]);
      return { id: existing.id, deleted: true };
    });
  }

  // ---------- 图谱 compose / decompose / whereUsed ----------

  public resolveDesignPointer(ptrOrId: string): PointerNode | null {
    const direct = this.kernels.pointer.resolve(ptrOrId);
    if (direct) return direct;
    const f = this.getFile(ptrOrId);
    if (f) return this.kernels.pointer.getNode(f.pointerId);
    const p = this.getPage(ptrOrId);
    if (p) return this.kernels.pointer.getNode(p.pointerId);
    const b = this.getBoard(ptrOrId);
    if (b) return this.kernels.pointer.getNode(b.pointerId);
    const c = this.getComponent(ptrOrId);
    if (c) return this.kernels.pointer.getNode(c.pointerId);
    const t = this.getTokenSet(ptrOrId);
    if (t) return this.kernels.pointer.getNode(t.pointerId);
    return null;
  }

  public composeFile(fileId: string): PointerNode {
    const file = this.getFile(fileId);
    if (!file) throw new Error(`DesignFile 不存在: ${fileId}`);
    const pages = this.listPages(file.id);
    const components = this.listComponents(file.id);
    const memberIds = [
      ...pages.map((p, idx) => ({ id: p.pointerId, orderIndex: idx })),
      ...components.map((c, idx) => ({ id: c.pointerId, orderIndex: pages.length + idx })),
    ];
    return this.kernels.pointer.compose({
      existingId: file.pointerId,
      kind: DESIGN_FILE_KIND,
      label: file.name,
      members: memberIds,
      replaceMembers: true,
    });
  }

  public decompose(ptrOrId: string, options: DecomposeOptions = {}): DecomposeResult {
    const node = this.resolveDesignPointer(ptrOrId);
    if (!node) {
      throw new Error(`Design Pointer 不存在: ${ptrOrId}`);
    }
    return this.kernels.pointer.decompose(node.id, options);
  }

  public whereUsed(ptrOrId: string): DesignWhereUsedResult {
    const target = this.resolveDesignPointer(ptrOrId);
    if (!target) {
      return { target: null, usages: [] };
    }
    const rows = this.kernels.db.cypher<{ parent: PointerNode; relType: string }>(
      `MATCH (parent)-[r:CONTAINS|BINDS_FROM|INSTANTIATES|USES_TOKENS|USES_MATERIAL|EXTENDS|DERIVED_FROM]->(child {id: $id})
       RETURN DISTINCT parent, r.relType AS relType
       ORDER BY parent.createdAt ASC`,
      { id: target.id }
    );
    const usages: DesignWhereUsedUsage[] = rows.map((row) => ({
      pointerId: row.parent.id,
      kind: row.parent.kind,
      label: row.parent.label,
      relType: row.relType,
      node: row.parent,
    }));
    return { target, usages };
  }

  // ---------- 统计与健康状态 ----------

  public getCounts(): DesignCounts {
    const countTable = (table: string): number => {
      const rows = this.kernels.db.sqlQuery<{ cnt: number }>(`SELECT COUNT(1) AS cnt FROM ${table}`);
      return Number(rows[0]?.cnt ?? 0);
    };
    return {
      files: countTable('design_files'),
      pages: countTable('design_pages'),
      boards: countTable('design_boards'),
      components: countTable('design_components'),
      tokenSets: countTable('design_token_sets'),
    };
  }
}
