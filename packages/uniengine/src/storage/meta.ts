/**
 * UniStorage 通用属性与备注库（Sidecar Metadata Store: `storage_entries`）
 *
 * 为物理空间（materials / workspace / product）中的任意文件或文件夹（以 `physicalId` 为主键）
 * 提供非侵入式的结构化元数据存储：备注（note）、标签（tags）、评分（rating）、状态（status）
 * 及任意用户自定义键值对属性（properties）。
 *
 * 副作用边界：零 `node:fs` 导入，全部持久化经 `DbKernel` SQLite `storage_entries` 表完成。
 */
import type { IDbKernel } from '../kernels/index.js';
import type { StorageSpaceKey } from './zones.js';
import { formatPhysicalId, parsePhysicalId } from './views.js';
import { isReadonlyFieldKey } from './schema.js';

export type StoragePropertyValue = string | number | boolean | string[];
export type StorageEntryKind = 'file' | 'folder';

export interface StorageEntryMeta {
  physicalId: string;
  space: StorageSpaceKey;
  relPath: string;
  entryKind: StorageEntryKind;
  note?: string;
  tags?: string[];
  rating?: number;
  status?: string;
  properties: Record<string, StoragePropertyValue>;
  updatedAt: number;
}

export interface StorageEntryMetaUpsertInput {
  physicalId: string;
  entryKind?: StorageEntryKind;
  note?: string | null;
  tags?: string[] | null;
  rating?: number | null;
  status?: string | null;
  properties?: Record<string, StoragePropertyValue | null>;
}

export interface StorageEntryMetaDeleteResult {
  ok: boolean;
  physicalId: string;
}

export interface StorageEntryFieldPatchInput {
  physicalId: string;
  field: string;
  value: unknown;
  entryKind?: StorageEntryKind;
}

const CREATE_STORAGE_ENTRIES_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS storage_entries (
  physical_id TEXT PRIMARY KEY,
  space TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  entry_kind TEXT NOT NULL DEFAULT 'file',
  note TEXT,
  tags_json TEXT,
  rating REAL,
  status TEXT,
  properties_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL
)
`;

const CREATE_STORAGE_ENTRIES_INDEX_SQL = `
CREATE INDEX IF NOT EXISTS idx_storage_entries_space ON storage_entries(space, updated_at DESC)
`;

interface RawStorageEntryRow {
  physical_id: string;
  space: string;
  rel_path: string;
  entry_kind: string;
  note: string | null;
  tags_json: string | null;
  rating: number | null;
  status: string | null;
  properties_json: string;
  updated_at: number;
}

function resolveDb(dbOrKernels: IDbKernel | { db: IDbKernel }): IDbKernel {
  return 'sqlQuery' in dbOrKernels ? dbOrKernels : dbOrKernels.db;
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function normalizeOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeTags(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error('tags 必须为字符串数组');
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new Error('tags 的每个元素必须为字符串');
    }
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out.length > 0 ? out : undefined;
}

function mergeNormalizedProperties(
  base: Record<string, StoragePropertyValue> | undefined,
  raw: unknown
): Record<string, StoragePropertyValue> {
  if (raw === undefined) return { ...(base ?? {}) };
  if (raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('properties 必须为对象');
  }
  const out: Record<string, StoragePropertyValue> = { ...(base ?? {}) };
  for (const [rawKey, val] of Object.entries(raw as Record<string, unknown>)) {
    const key = rawKey.trim();
    if (!key) continue;
    if (val === undefined || val === null) {
      delete out[key];
      continue;
    }
    if (typeof val === 'string' || typeof val === 'boolean') {
      out[key] = val;
    } else if (typeof val === 'number') {
      if (!Number.isFinite(val)) {
        throw new Error(`properties.${key} 必须为有限数字`);
      }
      out[key] = val;
    } else if (Array.isArray(val)) {
      const items: string[] = [];
      for (const el of val) {
        if (typeof el !== 'string') {
          throw new Error(`properties.${key} 数组元素必须为字符串`);
        }
        const trimmed = el.trim();
        if (trimmed) items.push(trimmed);
      }
      out[key] = items;
    } else {
      throw new Error(
        `properties.${key} 值类型不支持（仅支持 string | number | boolean | string[]）`
      );
    }
  }
  return out;
}

/**
 * UniStorage 条目自定义属性与备注存储（基于 `DbKernel` 的 `storage_entries` 表）
 */
export class StorageEntriesMetaStore {
  private readonly db: IDbKernel;

  constructor(dbOrKernels: IDbKernel | { db: IDbKernel }) {
    this.db = resolveDb(dbOrKernels);
    this.ensureSchema();
  }

  private ensureSchema(): void {
    this.db.sqlExec(CREATE_STORAGE_ENTRIES_TABLE_SQL);
    this.db.sqlExec(CREATE_STORAGE_ENTRIES_INDEX_SQL);
  }

  private mapRow(row: RawStorageEntryRow): StorageEntryMeta {
    const meta: StorageEntryMeta = {
      physicalId: row.physical_id,
      space: row.space as StorageSpaceKey,
      relPath: row.rel_path,
      entryKind: row.entry_kind === 'folder' ? 'folder' : 'file',
      properties: parseJsonSafe<Record<string, StoragePropertyValue>>(row.properties_json, {}),
      updatedAt: row.updated_at,
    };
    if (row.note !== null && row.note !== undefined && row.note !== '') {
      meta.note = row.note;
    }
    if (row.tags_json) {
      const tags = parseJsonSafe<string[]>(row.tags_json, []);
      if (tags.length > 0) meta.tags = tags;
    }
    if (row.rating !== null && row.rating !== undefined && Number.isFinite(row.rating)) {
      meta.rating = row.rating;
    }
    if (row.status !== null && row.status !== undefined && row.status !== '') {
      meta.status = row.status;
    }
    return meta;
  }

  public getMeta(physicalId: string): StorageEntryMeta | null {
    const parsed = parsePhysicalId(physicalId);
    if (!parsed) return null;
    const canonicalId = formatPhysicalId(parsed.space, parsed.relPath);
    const rows = this.db.sqlQuery<RawStorageEntryRow>(
      'SELECT * FROM storage_entries WHERE physical_id = ?',
      [canonicalId]
    );
    return rows.length > 0 ? this.mapRow(rows[0]) : null;
  }

  public upsertMeta(input: StorageEntryMetaUpsertInput): StorageEntryMeta {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('upsertMeta: 参数必须为对象');
    }
    const parsed = parsePhysicalId(input.physicalId);
    if (!parsed) {
      throw new Error(
        `upsertMeta: 无效的 physicalId "${String(input.physicalId)}"（格式必须为 <materials|workspace|product>://<relPath>）`
      );
    }
    const canonicalId = formatPhysicalId(parsed.space, parsed.relPath);

    if (
      input.entryKind !== undefined &&
      input.entryKind !== 'file' &&
      input.entryKind !== 'folder'
    ) {
      throw new Error(
        `upsertMeta: 无效的 entryKind "${String(input.entryKind)}"（仅支持 file | folder）`
      );
    }

    if (input.rating !== undefined && input.rating !== null) {
      if (typeof input.rating !== 'number' || !Number.isFinite(input.rating)) {
        throw new Error('upsertMeta: rating 必须为有限数字');
      }
    }

    const now = Date.now();
    return this.db.transaction(() => {
      const existing = this.getMeta(canonicalId);

      const entryKind: 'file' | 'folder' =
        input.entryKind ?? existing?.entryKind ?? 'file';

      const note: string | undefined =
        input.note === undefined
          ? existing?.note
          : input.note === null
            ? undefined
            : normalizeOptionalString(input.note);

      const tags: string[] | undefined =
        input.tags === undefined
          ? existing?.tags
          : input.tags === null
            ? undefined
            : normalizeTags(input.tags);

      const rating: number | undefined =
        input.rating === undefined
          ? existing?.rating
          : input.rating === null
            ? undefined
            : input.rating;

      const status: string | undefined =
        input.status === undefined
          ? existing?.status
          : input.status === null
            ? undefined
            : normalizeOptionalString(input.status);

      const properties: Record<string, StoragePropertyValue> = mergeNormalizedProperties(
        existing?.properties,
        input.properties
      );

      if (existing) {
        this.db.sqlExec(
          `UPDATE storage_entries
           SET entry_kind = ?, note = ?, tags_json = ?, rating = ?, status = ?,
               properties_json = ?, updated_at = ?
           WHERE physical_id = ?`,
          [
            entryKind,
            note ?? null,
            tags ? JSON.stringify(tags) : null,
            rating ?? null,
            status ?? null,
            JSON.stringify(properties),
            now,
            canonicalId,
          ]
        );
      } else {
        this.db.sqlExec(
          `INSERT INTO storage_entries (
            physical_id, space, rel_path, entry_kind, note, tags_json,
            rating, status, properties_json, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            canonicalId,
            parsed.space,
            parsed.relPath,
            entryKind,
            note ?? null,
            tags ? JSON.stringify(tags) : null,
            rating ?? null,
            status ?? null,
            JSON.stringify(properties),
            now,
          ]
        );
      }

      return this.getMeta(canonicalId)!;
    });
  }

  /**
   * 单元格级字段更新：
   * - 拒绝写入任何只读字段（`physicalId` / `file.*`）
   * - 支持内置追加字段（`tags` / `note` / `status` / `rating`）与自定义追加字段（`prop.<key>` 或裸 `<key>`）
   * - 值为 `null` / `undefined` / 空字符串时清除对应字段（自定义属性则从 `properties` 中移除）
   */
  public patchEntryField(input: StorageEntryFieldPatchInput): StorageEntryMeta {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('INVALID_PARAMS: patchEntryField 参数必须为对象');
    }
    if (typeof input.field !== 'string' || !input.field.trim()) {
      throw new Error('INVALID_PARAMS: 参数 field 必须为非空字符串');
    }
    const field = input.field.trim();
    if (isReadonlyFieldKey(field)) {
      throw new Error(`INVALID_PARAMS: 只读字段不允许修改 (${field})`);
    }

    const base: StorageEntryMetaUpsertInput = {
      physicalId: input.physicalId,
      ...(input.entryKind !== undefined ? { entryKind: input.entryKind } : {}),
    };
    const rawValue = input.value;

    if (field === 'tags') {
      if (rawValue === null || rawValue === undefined) {
        return this.upsertMeta({ ...base, tags: null });
      }
      if (typeof rawValue === 'string') {
        const items = rawValue
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter((s) => s.length > 0);
        return this.upsertMeta({ ...base, tags: items.length > 0 ? items : null });
      }
      if (Array.isArray(rawValue)) {
        return this.upsertMeta({
          ...base,
          tags: rawValue.length > 0 ? (rawValue as string[]) : null,
        });
      }
      throw new Error('INVALID_PARAMS: tags 必须为字符串数组或逗号分隔字符串');
    }

    if (field === 'note') {
      if (rawValue === null || rawValue === undefined || rawValue === '') {
        return this.upsertMeta({ ...base, note: null });
      }
      if (typeof rawValue !== 'string') {
        throw new Error('INVALID_PARAMS: note 必须为字符串');
      }
      return this.upsertMeta({ ...base, note: rawValue });
    }

    if (field === 'status') {
      if (rawValue === null || rawValue === undefined || rawValue === '') {
        return this.upsertMeta({ ...base, status: null });
      }
      if (typeof rawValue !== 'string') {
        throw new Error('INVALID_PARAMS: status 必须为字符串');
      }
      return this.upsertMeta({ ...base, status: rawValue });
    }

    if (field === 'rating') {
      if (rawValue === null || rawValue === undefined || rawValue === '') {
        return this.upsertMeta({ ...base, rating: null });
      }
      let numeric: number;
      if (typeof rawValue === 'number') {
        numeric = rawValue;
      } else if (typeof rawValue === 'string') {
        const trimmed = rawValue.trim();
        if (!trimmed) {
          return this.upsertMeta({ ...base, rating: null });
        }
        numeric = Number(trimmed);
      } else {
        throw new Error('INVALID_PARAMS: rating 必须为有限数字');
      }
      if (!Number.isFinite(numeric)) {
        throw new Error('INVALID_PARAMS: rating 必须为有限数字');
      }
      return this.upsertMeta({ ...base, rating: numeric });
    }

    const propKey = field.startsWith('prop.') ? field.slice('prop.'.length).trim() : field;
    if (!propKey) {
      throw new Error(`INVALID_PARAMS: 无效的自定义字段名 "${field}"`);
    }

    if (
      rawValue === null ||
      rawValue === undefined ||
      (typeof rawValue === 'string' && rawValue.trim() === '')
    ) {
      return this.upsertMeta({
        ...base,
        properties: { [propKey]: null },
      });
    }

    if (
      typeof rawValue === 'string' ||
      typeof rawValue === 'number' ||
      typeof rawValue === 'boolean' ||
      Array.isArray(rawValue)
    ) {
      return this.upsertMeta({
        ...base,
        properties: { [propKey]: rawValue as StoragePropertyValue },
      });
    }

    throw new Error(
      `INVALID_PARAMS: properties.${propKey} 值类型不支持（仅支持 string | number | boolean | string[]）`
    );
  }

  public deleteMeta(physicalId: string): StorageEntryMetaDeleteResult {
    const parsed = parsePhysicalId(physicalId);
    if (!parsed) {
      throw new Error(
        `deleteMeta: 无效的 physicalId "${String(physicalId)}"（格式必须为 <materials|workspace|product>://<relPath>）`
      );
    }
    const canonicalId = formatPhysicalId(parsed.space, parsed.relPath);
    const res = this.db.sqlExec('DELETE FROM storage_entries WHERE physical_id = ?', [canonicalId]);
    return {
      ok: Number(res.changes) > 0,
      physicalId: canonicalId,
    };
  }

  public listPropertyKeys(): string[] {
    const rows = this.db.sqlQuery<{ properties_json: string }>(
      'SELECT properties_json FROM storage_entries'
    );
    const keys = new Set<string>();
    for (const row of rows) {
      const props = parseJsonSafe<Record<string, unknown>>(row.properties_json, {});
      for (const k of Object.keys(props)) {
        if (k.trim()) keys.add(k);
      }
    }
    return Array.from(keys).sort((a, b) => a.localeCompare(b));
  }

  public listKeys(): string[] {
    return this.listPropertyKeys();
  }

  public listAll(spaces?: readonly StorageSpaceKey[]): StorageEntryMeta[] {
    let rows: RawStorageEntryRow[];
    if (spaces && spaces.length > 0 && spaces.length < 3) {
      const placeholders = spaces.map(() => '?').join(', ');
      rows = this.db.sqlQuery<RawStorageEntryRow>(
        `SELECT * FROM storage_entries WHERE space IN (${placeholders})`,
        [...spaces]
      );
    } else {
      rows = this.db.sqlQuery<RawStorageEntryRow>('SELECT * FROM storage_entries');
    }
    return rows.map((row) => this.mapRow(row));
  }
}

export { StorageEntriesMetaStore as StorageMetaStore };
