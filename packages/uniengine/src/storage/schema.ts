/**
 * UniStorage 全局文件表字段 Schema（只读字段 vs 追加字段）
 *
 * 将全局文件表的列明确划分为两类：
 * 1. 只读字段（`readonly`）：由物理文件系统实时派生（`physicalId`、`file.name`、`file.space`、
 *    `file.zone`、`file.ext`、`file.size`、`file.mtime`、`file.relPath`），不可经表编辑写入或覆盖。
 * 2. 追加字段（`appendable`）：用户可自由编辑与扩展的结构化附加字段，分为：
 *    - 内置追加字段：`tags`（标签）、`note`（批注）、`status`（状态）、`rating`（评分）
 *    - 用户自定义追加字段：`prop.<slug>`，元数据持久化于 `DbKernel` SQLite `storage_field_defs` 表，
 *      实际单元格数据持久化于 `storage_entries` 表。
 *
 * 副作用边界：零 `node:fs` 导入，全部持久化经 `DbKernel` SQLite 完成。
 */
import type { IDbKernel } from '../kernels/index.js';

export type StorageFieldMutability = 'readonly' | 'appendable';
export type StorageFieldValueType = 'text' | 'tags' | 'number' | 'select' | 'boolean' | 'date';

export interface StorageFieldDefinition {
  key: string;
  label: string;
  mutability: StorageFieldMutability;
  valueType: StorageFieldValueType;
  builtin: boolean;
  options?: string[];
  description?: string;
}

export interface StorageFieldSchemaSnapshot {
  readonlyFields: StorageFieldDefinition[];
  appendableFields: StorageFieldDefinition[];
}

export interface StorageAppendableFieldUpsertInput {
  key: string;
  label: string;
  valueType?: StorageFieldValueType;
  options?: string[];
  description?: string;
}

export interface StorageFieldDeleteResult {
  ok: boolean;
  key: string;
}

export const STORAGE_FIELD_VALUE_TYPES: readonly StorageFieldValueType[] = [
  'text',
  'tags',
  'number',
  'select',
  'boolean',
  'date',
] as const;

const STORAGE_FIELD_VALUE_TYPE_SET = new Set<string>(STORAGE_FIELD_VALUE_TYPES);

/**
 * 内置只读字段（不可变，全部派生自物理文件系统）
 */
export const BUILTIN_READONLY_FIELDS: readonly StorageFieldDefinition[] = [
  {
    key: 'physicalId',
    label: 'Unique ID',
    mutability: 'readonly',
    valueType: 'text',
    builtin: true,
    description: '文件物理唯一标识（<space>://<relPath>）',
  },
  {
    key: 'file.name',
    label: '名称',
    mutability: 'readonly',
    valueType: 'text',
    builtin: true,
    description: '物理文件名',
  },
  {
    key: 'file.space',
    label: '资源集合',
    mutability: 'readonly',
    valueType: 'select',
    builtin: true,
    options: ['materials', 'workspace', 'product'],
    description: '所属抽象资源集合（materials / workspace / product）',
  },
  {
    key: 'file.zone',
    label: '分区',
    mutability: 'readonly',
    valueType: 'text',
    builtin: true,
    description: '所属物理或逻辑分区',
  },
  {
    key: 'file.ext',
    label: '扩展名',
    mutability: 'readonly',
    valueType: 'text',
    builtin: true,
    description: '文件扩展名',
  },
  {
    key: 'file.size',
    label: '大小',
    mutability: 'readonly',
    valueType: 'number',
    builtin: true,
    description: '文件字节大小',
  },
  {
    key: 'file.mtime',
    label: '修改时间',
    mutability: 'readonly',
    valueType: 'date',
    builtin: true,
    description: '物理文件最后修改时间戳',
  },
  {
    key: 'file.relPath',
    label: '相对路径',
    mutability: 'readonly',
    valueType: 'text',
    builtin: true,
    description: '相对于空间根目录的路径',
  },
] as const;

/**
 * 内置追加字段（可编辑，持久化于 `storage_entries`）
 */
export const BUILTIN_APPENDABLE_FIELDS: readonly StorageFieldDefinition[] = [
  {
    key: 'tags',
    label: '标签',
    mutability: 'appendable',
    valueType: 'tags',
    builtin: true,
    description: '多值标签集合',
  },
  {
    key: 'note',
    label: '批注',
    mutability: 'appendable',
    valueType: 'text',
    builtin: true,
    description: '针对文件的自由文本批注',
  },
  {
    key: 'status',
    label: '状态',
    mutability: 'appendable',
    valueType: 'select',
    builtin: true,
    options: ['inbox', 'active', 'done', 'archived'],
    description: '文件处理状态',
  },
  {
    key: 'rating',
    label: '评分',
    mutability: 'appendable',
    valueType: 'number',
    builtin: true,
    description: '数值评分',
  },
] as const;

const BUILTIN_READONLY_KEY_SET = new Set<string>(BUILTIN_READONLY_FIELDS.map((f) => f.key));
const BUILTIN_APPENDABLE_KEY_SET = new Set<string>(BUILTIN_APPENDABLE_FIELDS.map((f) => f.key));

const CUSTOM_PROP_SLUG_RE = /^[a-zA-Z0-9_\-\u4e00-\u9fa5]{1,64}$/;

const CREATE_STORAGE_FIELD_DEFS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS storage_field_defs (
  field_key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  value_type TEXT NOT NULL DEFAULT 'text',
  options_json TEXT,
  description TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
)
`;

interface RawStorageFieldDefRow {
  field_key: string;
  label: string;
  value_type: string;
  options_json: string | null;
  description: string | null;
  created_at: number;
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

function cloneFieldDef(def: StorageFieldDefinition): StorageFieldDefinition {
  const cloned: StorageFieldDefinition = {
    key: def.key,
    label: def.label,
    mutability: def.mutability,
    valueType: def.valueType,
    builtin: def.builtin,
  };
  if (def.options !== undefined) {
    cloned.options = [...def.options];
  }
  if (def.description !== undefined) {
    cloned.description = def.description;
  }
  return cloned;
}

export function isStorageFieldValueType(value: unknown): value is StorageFieldValueType {
  return typeof value === 'string' && STORAGE_FIELD_VALUE_TYPE_SET.has(value);
}

/**
 * 判断字段键是否属于只读字段（内置只读字段或 `file.*` 物理派生命名空间）
 */
export function isReadonlyFieldKey(key: string): boolean {
  if (typeof key !== 'string') return false;
  const trimmed = key.trim();
  if (!trimmed) return false;
  return BUILTIN_READONLY_KEY_SET.has(trimmed) || trimmed.startsWith('file.');
}

/**
 * 判断字段键是否属于内置追加字段（`tags` / `note` / `status` / `rating`）
 */
export function isBuiltinAppendableFieldKey(key: string): boolean {
  if (typeof key !== 'string') return false;
  const trimmed = key.trim();
  return BUILTIN_APPENDABLE_KEY_SET.has(trimmed);
}

/**
 * 规范化用户自定义追加字段键：
 * - 拒绝覆盖任何只读字段（`physicalId` / `file.*`）
 * - 拒绝覆盖内置追加字段（`tags` / `note` / `status` / `rating`）
 * - 接受 `prop.<slug>` 或裸 `<slug>`，统一规范为 `prop.<slug>`
 */
export function normalizeCustomAppendableFieldKey(rawKey: string): string {
  if (typeof rawKey !== 'string' || !rawKey.trim()) {
    throw new Error('INVALID_PARAMS: 字段 key 必须为非空字符串');
  }
  const trimmed = rawKey.trim();
  if (isReadonlyFieldKey(trimmed)) {
    throw new Error(`INVALID_PARAMS: 只读字段 "${trimmed}" 不允许覆盖或定义为追加字段`);
  }
  if (isBuiltinAppendableFieldKey(trimmed)) {
    throw new Error(`INVALID_PARAMS: 内置追加字段 "${trimmed}" 不允许覆盖`);
  }
  const slug = trimmed.startsWith('prop.') ? trimmed.slice('prop.'.length).trim() : trimmed;
  if (!slug || !CUSTOM_PROP_SLUG_RE.test(slug)) {
    throw new Error(
      `INVALID_PARAMS: 自定义追加字段名 "${trimmed}" 不合法（仅支持 1-64 位字母、数字、中文、下划线或短横线，可选 prop. 前缀）`
    );
  }
  return `prop.${slug}`;
}

function normalizeOptions(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error('INVALID_PARAMS: options 必须为字符串数组');
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new Error('INVALID_PARAMS: options 的每个元素必须为字符串');
    }
    const trimmed = item.trim();
    if (!trimmed) continue;
    const dedupeKey = trimmed.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push(trimmed);
  }
  return out;
}

function inferValueTypeFromSample(sample: unknown): StorageFieldValueType {
  if (typeof sample === 'boolean') return 'boolean';
  if (typeof sample === 'number') return 'number';
  if (Array.isArray(sample)) return 'tags';
  return 'text';
}

/**
 * UniStorage 全局文件表字段 Schema 存储（基于 `DbKernel` 的 `storage_field_defs` 表）
 */
export class StorageFieldSchemaStore {
  private readonly db: IDbKernel;

  constructor(dbOrKernels: IDbKernel | { db: IDbKernel }) {
    this.db = resolveDb(dbOrKernels);
    this.ensureSchema();
  }

  private ensureSchema(): void {
    this.db.sqlExec(CREATE_STORAGE_FIELD_DEFS_TABLE_SQL);
  }

  private mapRow(row: RawStorageFieldDefRow): StorageFieldDefinition {
    const valueType: StorageFieldValueType = isStorageFieldValueType(row.value_type)
      ? row.value_type
      : 'text';
    const def: StorageFieldDefinition = {
      key: row.field_key,
      label: row.label,
      mutability: 'appendable',
      valueType,
      builtin: false,
    };
    if (row.options_json) {
      const parsed = parseJsonSafe<string[]>(row.options_json, []);
      if (parsed.length > 0 || valueType === 'select') {
        def.options = parsed;
      }
    }
    if (row.description !== null && row.description !== undefined && row.description !== '') {
      def.description = row.description;
    }
    return def;
  }

  private discoverEntryPropertyFields(existingKeys: Set<string>): StorageFieldDefinition[] {
    let rows: Array<{ properties_json: string }>;
    try {
      rows = this.db.sqlQuery<{ properties_json: string }>(
        'SELECT properties_json FROM storage_entries'
      );
    } catch {
      // storage_entries 尚未建表时安全忽略
      return [];
    }

    const discovered = new Map<string, { slug: string; sample: unknown }>();
    for (const row of rows) {
      const props = parseJsonSafe<Record<string, unknown>>(row.properties_json, {});
      for (const [rawPropKey, val] of Object.entries(props)) {
        const trimmed = rawPropKey.trim();
        if (!trimmed) continue;
        const slug = trimmed.startsWith('prop.') ? trimmed.slice('prop.'.length).trim() : trimmed;
        if (!slug) continue;
        const fullKey = `prop.${slug}`;
        if (
          existingKeys.has(fullKey) ||
          isReadonlyFieldKey(trimmed) ||
          isBuiltinAppendableFieldKey(trimmed)
        ) {
          continue;
        }
        if (!discovered.has(fullKey)) {
          discovered.set(fullKey, { slug, sample: val });
        }
      }
    }

    return Array.from(discovered.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([fullKey, info]) => ({
        key: fullKey,
        label: info.slug,
        mutability: 'appendable' as const,
        valueType: inferValueTypeFromSample(info.sample),
        builtin: false,
      }));
  }

  public getSchema(): StorageFieldSchemaSnapshot {
    const readonlyFields = BUILTIN_READONLY_FIELDS.map(cloneFieldDef);
    const appendableFields = BUILTIN_APPENDABLE_FIELDS.map(cloneFieldDef);

    const definedRows = this.db.sqlQuery<RawStorageFieldDefRow>(
      'SELECT * FROM storage_field_defs ORDER BY created_at ASC, field_key ASC'
    );
    const existingKeys = new Set<string>(appendableFields.map((f) => f.key));

    for (const row of definedRows) {
      const def = this.mapRow(row);
      if (!existingKeys.has(def.key)) {
        existingKeys.add(def.key);
        appendableFields.push(def);
      }
    }

    const discovered = this.discoverEntryPropertyFields(existingKeys);
    for (const def of discovered) {
      appendableFields.push(def);
    }

    return {
      readonlyFields,
      appendableFields,
    };
  }

  public upsertAppendableField(input: StorageAppendableFieldUpsertInput): StorageFieldDefinition {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('INVALID_PARAMS: upsertAppendableField 参数必须为对象');
    }
    const normalizedKey = normalizeCustomAppendableFieldKey(input.key);

    if (typeof input.label !== 'string' || !input.label.trim()) {
      throw new Error('INVALID_PARAMS: 字段 label 必须为非空字符串');
    }
    const label = input.label.trim();

    const valueType: StorageFieldValueType =
      input.valueType === undefined ? 'text' : input.valueType;
    if (!isStorageFieldValueType(valueType)) {
      throw new Error(
        `INVALID_PARAMS: 无效的 valueType "${String(input.valueType)}"（仅支持 ${STORAGE_FIELD_VALUE_TYPES.join(' | ')}）`
      );
    }

    const options = normalizeOptions(input.options);
    const description =
      typeof input.description === 'string' && input.description.trim().length > 0
        ? input.description.trim()
        : undefined;

    const now = Date.now();
    this.db.transaction(() => {
      const existing = this.db.sqlQuery<{ field_key: string }>(
        'SELECT field_key FROM storage_field_defs WHERE field_key = ?',
        [normalizedKey]
      );
      if (existing.length > 0) {
        this.db.sqlExec(
          `UPDATE storage_field_defs
           SET label = ?, value_type = ?, options_json = ?, description = ?, updated_at = ?
           WHERE field_key = ?`,
          [
            label,
            valueType,
            options !== undefined ? JSON.stringify(options) : null,
            description ?? null,
            now,
            normalizedKey,
          ]
        );
      } else {
        this.db.sqlExec(
          `INSERT INTO storage_field_defs (
            field_key, label, value_type, options_json, description, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            normalizedKey,
            label,
            valueType,
            options !== undefined ? JSON.stringify(options) : null,
            description ?? null,
            now,
            now,
          ]
        );
      }
    });

    const rows = this.db.sqlQuery<RawStorageFieldDefRow>(
      'SELECT * FROM storage_field_defs WHERE field_key = ?',
      [normalizedKey]
    );
    return this.mapRow(rows[0]);
  }

  public deleteAppendableField(key: string): StorageFieldDeleteResult {
    if (typeof key !== 'string' || !key.trim()) {
      throw new Error('INVALID_PARAMS: 参数 key 必须为非空字符串');
    }
    const trimmed = key.trim();
    if (isReadonlyFieldKey(trimmed) || isBuiltinAppendableFieldKey(trimmed)) {
      throw new Error(`INVALID_PARAMS: 内置字段 "${trimmed}" 不允许删除`);
    }
    const normalizedKey = normalizeCustomAppendableFieldKey(trimmed);
    const res = this.db.sqlExec('DELETE FROM storage_field_defs WHERE field_key = ?', [
      normalizedKey,
    ]);
    return {
      ok: Number(res.changes) > 0,
      key: normalizedKey,
    };
  }
}
