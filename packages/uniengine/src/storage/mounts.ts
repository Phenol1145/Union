/**
 * UniStorage 物理挂载声明库（Decoupled Physical Mounts Store: `storage_mounts`）
 *
 * 将逻辑空间（`materials` / `workspace` / `product`）与物理目录位置彻底解耦：
 * - 内置 3 个默认 Vault 根目录（`builtin-materials` / `builtin-workspace` / `builtin-product`）始终存在且受保护，不可删除。
 * - 用户可在任意磁盘物理路径声明额外的目录归属（role + 可选 zoneSlug / label / readOnly），
 *   持久化在 `DbKernel` 的 `storage_mounts` 表中。
 * - 删除挂载声明仅移除数据库中的逻辑归属记录，绝不删除磁盘上的任何物理文件或目录。
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { IDbKernel } from '../kernels/index.js';
import {
  STORAGE_SPACE_KEYS,
  isStorageSpaceKey,
  type StorageSpaceKey,
  type StorageSpaceRoots,
} from './zones.js';

export const BUILTIN_MOUNT_ID_PREFIX = 'builtin-';
export const STORAGE_MOUNT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export interface StorageMountDeclaration {
  id: string;
  absPath: string;
  role: StorageSpaceKey;
  ownerPlugin?: string | null;
  zoneSlug?: string;
  label?: string;
  readOnly?: boolean;
  enabled?: boolean;
  builtin?: boolean;
  exists?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface StorageMountUpsertInput {
  id?: string;
  absPath: string;
  role: StorageSpaceKey;
  ownerPlugin?: string | null;
  zoneSlug?: string;
  label?: string;
  readOnly?: boolean;
  enabled?: boolean;
}

export interface StorageMountUpdateInput {
  id: string;
  absPath?: string;
  role?: StorageSpaceKey;
  ownerPlugin?: string | null;
  zoneSlug?: string | null;
  label?: string | null;
  readOnly?: boolean;
  enabled?: boolean;
}

export interface StorageMountMeta {
  mountId: string;
  tags?: string[];
  note?: string;
  properties: Record<string, string | number | boolean | string[]>;
  updatedAt: number;
}

export interface StorageMountDeleteResult {
  ok: boolean;
  id: string;
}

const CREATE_STORAGE_MOUNTS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS storage_mounts (
  id TEXT PRIMARY KEY,
  abs_path TEXT NOT NULL,
  role TEXT NOT NULL,
  owner_plugin TEXT,
  zone_slug TEXT,
  label TEXT,
  read_only INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(abs_path, role)
)
`;

const CREATE_STORAGE_MOUNTS_INDEX_SQL = `
CREATE INDEX IF NOT EXISTS idx_storage_mounts_role ON storage_mounts(role, updated_at DESC)
`;

const CREATE_STORAGE_MOUNT_META_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS storage_mount_meta (
  mount_id TEXT PRIMARY KEY,
  tags_json TEXT,
  note TEXT,
  properties_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL
)
`;

interface RawStorageMountRow {
  id: string;
  abs_path: string;
  role: string;
  owner_plugin?: string | null;
  zone_slug: string | null;
  label: string | null;
  read_only: number;
  enabled?: number | null;
  meta_json?: string | null;
  created_at: number;
  updated_at: number;
}

interface RawStorageMountMetaRow {
  mount_id: string;
  tags_json: string | null;
  note: string | null;
  properties_json: string;
  updated_at: number;
}

interface TableInfoRow {
  name: string;
}

function resolveDb(dbOrKernels: IDbKernel | { db: IDbKernel }): IDbKernel {
  return 'sqlQuery' in dbOrKernels ? dbOrKernels : dbOrKernels.db;
}

function isExistingDirectory(absPath: string): boolean {
  try {
    return fs.statSync(absPath).isDirectory();
  } catch {
    return false;
  }
}

function normalizeOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeZoneSlug(value: unknown): string | undefined {
  const s = normalizeOptionalString(value);
  return s ? s.toLowerCase() : undefined;
}

function defaultLabelForPath(absPath: string, fallback: string): string {
  const base = path.basename(absPath);
  return base && base !== path.sep ? base : fallback;
}

function rootForSpace(dirs: StorageSpaceRoots, space: StorageSpaceKey): string {
  switch (space) {
    case 'materials':
      return path.resolve(dirs.materialsRoot);
    case 'workspace':
      return path.resolve(dirs.workspaceRoot);
    case 'product':
      return path.resolve(dirs.productRoot);
  }
}

function normalizeOwnerPlugin(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

function parseMountJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function normalizeMountTags(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  let items: string[];
  if (typeof raw === 'string') {
    items = raw.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  } else if (Array.isArray(raw)) {
    items = [];
    for (const el of raw) {
      if (typeof el !== 'string') {
        throw new Error('INVALID_PARAMS: tags 的每个元素必须为字符串');
      }
      const trimmed = el.trim();
      if (trimmed) items.push(trimmed);
    }
  } else {
    throw new Error('INVALID_PARAMS: tags 必须为字符串数组或逗号分隔字符串');
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of items) {
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out.length > 0 ? out : undefined;
}

export function isBuiltinMountId(id: string): boolean {
  return typeof id === 'string' && id.startsWith(BUILTIN_MOUNT_ID_PREFIX);
}

/**
 * UniStorage 物理挂载声明存储（基于 `DbKernel` 的 `storage_mounts` 表）
 */
export class StorageMountsStore {
  private readonly db: IDbKernel;

  constructor(dbOrKernels: IDbKernel | { db: IDbKernel }) {
    this.db = resolveDb(dbOrKernels);
    this.ensureSchema();
  }

  private ensureSchema(): void {
    this.db.sqlExec(CREATE_STORAGE_MOUNTS_TABLE_SQL);
    this.db.sqlExec(CREATE_STORAGE_MOUNTS_INDEX_SQL);
    this.db.sqlExec(CREATE_STORAGE_MOUNT_META_TABLE_SQL);

    // 幂等列迁移：兼容旧库缺少 owner_plugin / enabled / meta_json 列
    const cols = new Set(
      this.db
        .sqlQuery<TableInfoRow>('PRAGMA table_info(storage_mounts)')
        .map((c) => c.name)
    );
    if (!cols.has('owner_plugin')) {
      this.db.sqlExec('ALTER TABLE storage_mounts ADD COLUMN owner_plugin TEXT');
    }
    if (!cols.has('enabled')) {
      this.db.sqlExec('ALTER TABLE storage_mounts ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1');
    }
    if (!cols.has('meta_json')) {
      this.db.sqlExec(
        "ALTER TABLE storage_mounts ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'"
      );
    }
  }

  private mapRow(row: RawStorageMountRow): StorageMountDeclaration {
    const absPath = path.resolve(row.abs_path);
    const role = row.role as StorageSpaceKey;
    const ownerPlugin = normalizeOwnerPlugin(row.owner_plugin);
    const decl: StorageMountDeclaration = {
      id: row.id,
      absPath,
      role,
      ownerPlugin,
      label: row.label && row.label.trim() ? row.label.trim() : defaultLabelForPath(absPath, role),
      readOnly: row.read_only === 1,
      enabled: row.enabled === undefined || row.enabled === null ? true : row.enabled !== 0,
      builtin: false,
      exists: isExistingDirectory(absPath),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
    if (row.zone_slug && row.zone_slug.trim()) {
      decl.zoneSlug = row.zone_slug.trim().toLowerCase();
    }
    return decl;
  }

  private buildBuiltinMounts(
    defaultDirs: StorageSpaceRoots,
    role?: StorageSpaceKey
  ): StorageMountDeclaration[] {
    const targetRoles: readonly StorageSpaceKey[] = role ? [role] : STORAGE_SPACE_KEYS;
    return targetRoles.map((spaceKey) => {
      const absPath = rootForSpace(defaultDirs, spaceKey);
      return {
        id: `${BUILTIN_MOUNT_ID_PREFIX}${spaceKey}`,
        absPath,
        role: spaceKey,
        ownerPlugin: 'unistorage',
        label: defaultLabelForPath(absPath, spaceKey),
        readOnly: false,
        enabled: true,
        builtin: true,
        exists: isExistingDirectory(absPath),
        createdAt: 0,
        updatedAt: 0,
      };
    });
  }

  /**
   * 列出指定角色（或全部三大空间）的物理挂载声明：
   * 始终包含 3 个默认 Vault 根目录（`builtin: true`）+ 所有用户声明的外部目录（按 `absPath + role` 去重）。
   */
  public listMounts(
    defaultDirs: StorageSpaceRoots,
    role?: StorageSpaceKey
  ): StorageMountDeclaration[] {
    if (role !== undefined && !isStorageSpaceKey(role)) {
      throw new Error(
        `listMounts: role 必须为 materials | workspace | product，收到: ${String(role)}`
      );
    }

    const builtins = this.buildBuiltinMounts(defaultDirs, role);
    const seen = new Set<string>();
    const out: StorageMountDeclaration[] = [];

    for (const b of builtins) {
      const key = `${b.absPath}\0${b.role}`;
      seen.add(key);
      out.push(b);
    }

    const rows = role
      ? this.db.sqlQuery<RawStorageMountRow>(
          'SELECT * FROM storage_mounts WHERE role = ? ORDER BY created_at ASC, id ASC',
          [role]
        )
      : this.db.sqlQuery<RawStorageMountRow>(
          'SELECT * FROM storage_mounts ORDER BY created_at ASC, id ASC'
        );

    for (const row of rows) {
      if (!isStorageSpaceKey(row.role)) continue;
      const mapped = this.mapRow(row);
      const key = `${mapped.absPath}\0${mapped.role}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(mapped);
    }

    return out;
  }

  public getMount(id: string): StorageMountDeclaration | null {
    const trimmed = typeof id === 'string' ? id.trim() : '';
    if (!trimmed) return null;
    const rows = this.db.sqlQuery<RawStorageMountRow>(
      'SELECT * FROM storage_mounts WHERE id = ?',
      [trimmed]
    );
    return rows.length > 0 ? this.mapRow(rows[0]) : null;
  }

  /**
   * 声明或更新物理目录挂载：
   * 校验 `absPath` 为已存在的真实文件夹，归一化路径并持久化到 `storage_mounts`。
   */
  public upsertMount(input: StorageMountUpsertInput): StorageMountDeclaration {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('upsertMount: 参数必须为对象');
    }
    if (typeof input.absPath !== 'string' || !input.absPath.trim()) {
      throw new Error('upsertMount: absPath 必须为非空路径字符串');
    }
    if (!isStorageSpaceKey(input.role)) {
      throw new Error(
        `upsertMount: role 必须为 materials | workspace | product，收到: ${String(input.role)}`
      );
    }

    const absPath = path.resolve(input.absPath.trim());
    if (!isExistingDirectory(absPath)) {
      throw new Error(`upsertMount: 目标路径不存在或不是目录: ${absPath}`);
    }

    let requestedId: string | undefined;
    if (input.id !== undefined && input.id !== null) {
      if (typeof input.id !== 'string' || !input.id.trim()) {
        throw new Error('upsertMount: id 必须为非空字符串');
      }
      requestedId = input.id.trim();
      if (isBuiltinMountId(requestedId)) {
        throw new Error(`upsertMount: 不能使用内置挂载 ID 前缀 "${BUILTIN_MOUNT_ID_PREFIX}"`);
      }
      if (!STORAGE_MOUNT_ID_RE.test(requestedId)) {
        throw new Error(
          `upsertMount: id "${requestedId}" 格式非法（仅允许字母、数字、点、下划线与连字符）`
        );
      }
    }

    const ownerPlugin = normalizeOwnerPlugin(input.ownerPlugin);
    const zoneSlug = normalizeZoneSlug(input.zoneSlug);
    const label = normalizeOptionalString(input.label) ?? defaultLabelForPath(absPath, input.role);
    const readOnly = input.readOnly === true;
    const enabled = input.enabled === undefined ? true : input.enabled !== false;
    const now = Date.now();

    return this.db.transaction(() => {
      const existingByPath = this.db.sqlQuery<RawStorageMountRow>(
        'SELECT * FROM storage_mounts WHERE abs_path = ? AND role = ?',
        [absPath, input.role]
      );
      const existingById = requestedId
        ? this.db.sqlQuery<RawStorageMountRow>(
            'SELECT * FROM storage_mounts WHERE id = ?',
            [requestedId]
          )
        : [];

      const existing = existingByPath[0] ?? existingById[0];

      if (existing) {
        const targetId = existing.id;
        const resolvedOwnerPlugin =
          input.ownerPlugin === undefined
            ? normalizeOwnerPlugin(existing.owner_plugin)
            : ownerPlugin;
        this.db.sqlExec(
          `UPDATE storage_mounts
           SET abs_path = ?, role = ?, owner_plugin = ?, zone_slug = ?, label = ?, read_only = ?, enabled = ?, updated_at = ?
           WHERE id = ?`,
          [
            absPath,
            input.role,
            resolvedOwnerPlugin,
            zoneSlug ?? null,
            label,
            readOnly ? 1 : 0,
            enabled ? 1 : 0,
            now,
            targetId,
          ]
        );
        return this.getMount(targetId)!;
      }

      const id = requestedId ?? `mnt-${crypto.randomBytes(6).toString('hex')}`;
      this.db.sqlExec(
        `INSERT INTO storage_mounts (
          id, abs_path, role, owner_plugin, zone_slug, label, read_only, enabled, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          absPath,
          input.role,
          ownerPlugin,
          zoneSlug ?? null,
          label,
          readOnly ? 1 : 0,
          enabled ? 1 : 0,
          now,
          now,
        ]
      );
      return this.getMount(id)!;
    });
  }

  /**
   * 按 ID 局部更新已有物理目录挂载（支持更新 ownerPlugin / label / zoneSlug / readOnly / enabled 等）
   */
  public updateMount(input: StorageMountUpdateInput): StorageMountDeclaration {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('updateMount: 参数必须为对象');
    }
    const id = typeof input.id === 'string' ? input.id.trim() : '';
    if (!id) {
      throw new Error('updateMount: id 必须为非空字符串');
    }
    if (isBuiltinMountId(id)) {
      throw new Error(`updateMount: 不能修改内置挂载 "${id}"`);
    }
    const existing = this.getMount(id);
    if (!existing) {
      throw new Error(`updateMount: 挂载不存在: ${id}`);
    }
    const nextAbsPath = input.absPath !== undefined ? input.absPath : existing.absPath;
    const nextRole = input.role !== undefined ? input.role : existing.role;
    const nextOwnerPlugin =
      input.ownerPlugin !== undefined ? input.ownerPlugin : existing.ownerPlugin ?? null;
    const nextZoneSlug =
      input.zoneSlug === undefined
        ? existing.zoneSlug
        : input.zoneSlug === null
          ? undefined
          : input.zoneSlug;
    const nextLabel =
      input.label === undefined
        ? existing.label
        : input.label === null
          ? undefined
          : input.label;
    const nextReadOnly = input.readOnly !== undefined ? input.readOnly : existing.readOnly;
    const nextEnabled = input.enabled !== undefined ? input.enabled : existing.enabled;

    return this.upsertMount({
      id,
      absPath: nextAbsPath,
      role: nextRole,
      ownerPlugin: nextOwnerPlugin,
      zoneSlug: nextZoneSlug,
      label: nextLabel,
      readOnly: nextReadOnly,
      enabled: nextEnabled,
    });
  }

  /**
   * 删除用户声明的物理目录挂载：
   * - 拒绝删除 `builtin-*` 默认 Vault 根目录挂载。
   * - 仅删除数据库中的挂载声明记录，绝不删除磁盘上的任何物理文件或目录。
   */
  public deleteMount(id: string): StorageMountDeleteResult {
    const normalizedId = typeof id === 'string' ? id.trim() : '';
    if (!normalizedId) {
      throw new Error('deleteMount: id 不能为空');
    }
    if (isBuiltinMountId(normalizedId)) {
      throw new Error(`deleteMount: 不能删除内置挂载 "${normalizedId}"`);
    }
    const res = this.db.sqlExec('DELETE FROM storage_mounts WHERE id = ?', [normalizedId]);
    this.db.sqlExec('DELETE FROM storage_mount_meta WHERE mount_id = ?', [normalizedId]);
    return {
      ok: Number(res.changes) > 0,
      id: normalizedId,
    };
  }

  private mapMetaRow(row: RawStorageMountMetaRow): StorageMountMeta {
    const meta: StorageMountMeta = {
      mountId: row.mount_id,
      properties: parseMountJsonSafe<Record<string, string | number | boolean | string[]>>(
        row.properties_json,
        {}
      ),
      updatedAt: row.updated_at,
    };
    if (row.tags_json) {
      const tags = parseMountJsonSafe<string[]>(row.tags_json, []);
      if (tags.length > 0) meta.tags = tags;
    }
    if (row.note !== null && row.note !== undefined && row.note !== '') {
      meta.note = row.note;
    }
    return meta;
  }

  public getMountMeta(mountId: string): StorageMountMeta | null {
    const trimmed = typeof mountId === 'string' ? mountId.trim() : '';
    if (!trimmed) return null;
    const rows = this.db.sqlQuery<RawStorageMountMetaRow>(
      'SELECT * FROM storage_mount_meta WHERE mount_id = ?',
      [trimmed]
    );
    return rows.length > 0 ? this.mapMetaRow(rows[0]) : null;
  }

  public listAllMountMeta(): StorageMountMeta[] {
    const rows = this.db.sqlQuery<RawStorageMountMetaRow>(
      'SELECT * FROM storage_mount_meta ORDER BY mount_id ASC'
    );
    return rows.map((r) => this.mapMetaRow(r));
  }

  /**
   * 写入/更新挂载的追加字段（`tags` / `note` / `prop.<key>` 或自定义字段键），持久化于 `storage_mount_meta`
   */
  public patchMountMetaField(
    mountId: string,
    field: string,
    value: unknown
  ): StorageMountMeta {
    const trimmedId = typeof mountId === 'string' ? mountId.trim() : '';
    if (!trimmedId) {
      throw new Error('INVALID_PARAMS: mountId 必须为非空字符串');
    }
    const trimmedField = typeof field === 'string' ? field.trim() : '';
    if (!trimmedField) {
      throw new Error('INVALID_PARAMS: field 必须为非空字符串');
    }

    const now = Date.now();
    return this.db.transaction(() => {
      const existing = this.getMountMeta(trimmedId);
      let tags = existing?.tags;
      let note = existing?.note;
      const properties: Record<string, string | number | boolean | string[]> = {
        ...(existing?.properties ?? {}),
      };

      if (trimmedField === 'tags') {
        tags = normalizeMountTags(value);
      } else if (trimmedField === 'note') {
        if (value === null || value === undefined || value === '') {
          note = undefined;
        } else if (typeof value === 'string') {
          note = value.trim() || undefined;
        } else {
          throw new Error('INVALID_PARAMS: note 必须为字符串');
        }
      } else {
        const propKey = trimmedField.startsWith('prop.')
          ? trimmedField.slice('prop.'.length).trim()
          : trimmedField;
        if (!propKey) {
          throw new Error(`INVALID_PARAMS: 无效的自定义字段名 "${trimmedField}"`);
        }
        if (
          value === null ||
          value === undefined ||
          (typeof value === 'string' && value.trim() === '')
        ) {
          delete properties[propKey];
        } else if (
          typeof value === 'string' ||
          typeof value === 'boolean' ||
          (typeof value === 'number' && Number.isFinite(value))
        ) {
          properties[propKey] = value;
        } else if (Array.isArray(value)) {
          const items: string[] = [];
          for (const el of value) {
            if (typeof el !== 'string') {
              throw new Error(`INVALID_PARAMS: properties.${propKey} 数组元素必须为字符串`);
            }
            const t = el.trim();
            if (t) items.push(t);
          }
          properties[propKey] = items;
        } else {
          throw new Error(
            `INVALID_PARAMS: properties.${propKey} 值类型不支持（仅支持 string | number | boolean | string[]）`
          );
        }
      }

      if (existing) {
        this.db.sqlExec(
          `UPDATE storage_mount_meta
           SET tags_json = ?, note = ?, properties_json = ?, updated_at = ?
           WHERE mount_id = ?`,
          [
            tags ? JSON.stringify(tags) : null,
            note ?? null,
            JSON.stringify(properties),
            now,
            trimmedId,
          ]
        );
      } else {
        this.db.sqlExec(
          `INSERT INTO storage_mount_meta (
            mount_id, tags_json, note, properties_json, updated_at
          ) VALUES (?, ?, ?, ?, ?)`,
          [
            trimmedId,
            tags ? JSON.stringify(tags) : null,
            note ?? null,
            JSON.stringify(properties),
            now,
          ]
        );
      }

      return this.getMountMeta(trimmedId)!;
    });
  }
}
