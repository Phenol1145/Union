/**
 * UniStorage 系统只读+追加字段表（System Read-Only + Appendable-Fields Tables）
 *
 * 暴露两张核心系统表（`accessMode: 'read-only-append'`）：
 * 1. `vault_plugin_mounts`（Vault-插件映射表）：
 *    - 只读核心列：`['mountId', 'role', 'ownerPlugin', 'label', 'absPath', 'enabled', 'createdAt']`
 *    - 追加列：`['tags', 'note']` + `storage.schema` 注册的自定义追加列（持久化于 `storage_mount_meta`）
 *    - 镜像文件：`UniMaterials/tables/_system_vault_plugin_mounts.ustd`
 * 2. `vault_files`（Vault 全局文件/文件夹表）：
 *    - 只读核心列：`['physicalId', 'space', 'kind', 'name', 'ext', 'relPath', 'absPath', 'size', 'mtimeMs', 'pointerId']`
 *    - 追加列：`storage.schema` 中的全部追加列（`tags`、`note`、`status`、`rating` + 自定义列，持久化于 `storage_entries`）
 *    - 镜像文件：`UniMaterials/tables/_system_vault_files.ustd`
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { IDbKernel, PointerKernel, VaultKernel } from '../kernels/index.js';
import {
  DATASET_DB_FILE_VERSION,
  USTD_KIND,
  type UstdTableDbFileV1,
} from '../dataset/dbFiles.js';
import type { StorageSpaceRoots } from './zones.js';
import { StorageMountsStore, type StorageMountMeta } from './mounts.js';
import { StorageEntriesMetaStore } from './meta.js';
import { StorageFieldSchemaStore, isReadonlyFieldKey } from './schema.js';
import { queryBaseView, type StorageBaseView } from './views.js';

export type StorageSystemTableId = 'vault_plugin_mounts' | 'vault_files';
export type StorageSystemTableAccessMode = 'read-only-append';

export const VAULT_PLUGIN_MOUNTS_TABLE_ID = 'vault_plugin_mounts' as const;
export const VAULT_FILES_TABLE_ID = 'vault_files' as const;

export const VAULT_PLUGIN_MOUNTS_FILE_PATH = 'UniMaterials/tables/_system_vault_plugin_mounts.ustd';
export const VAULT_FILES_FILE_PATH = 'UniMaterials/tables/_system_vault_files.ustd';

export const VAULT_PLUGIN_MOUNTS_READONLY_COLUMNS: readonly string[] = [
  'mountId',
  'role',
  'ownerPlugin',
  'label',
  'absPath',
  'enabled',
  'createdAt',
] as const;

export const VAULT_FILES_READONLY_COLUMNS: readonly string[] = [
  'physicalId',
  'space',
  'kind',
  'name',
  'ext',
  'relPath',
  'absPath',
  'size',
  'mtimeMs',
  'pointerId',
] as const;

const VAULT_PLUGIN_MOUNTS_READONLY_SET = new Set<string>(VAULT_PLUGIN_MOUNTS_READONLY_COLUMNS);
const VAULT_FILES_READONLY_SET = new Set<string>(VAULT_FILES_READONLY_COLUMNS);

export interface StorageSystemTableDescriptor {
  id: StorageSystemTableId;
  name: string;
  description: string;
  accessMode: StorageSystemTableAccessMode;
  readOnlyColumns: string[];
  appendableColumns: string[];
  rowCount: number;
  filePath: string;
}

export interface StorageSystemTableQueryInput {
  tableId: StorageSystemTableId;
  search?: string;
  limit?: number;
  offset?: number;
  syncFile?: boolean;
}

export interface StorageSystemTableQueryResult {
  tableId: StorageSystemTableId;
  name: string;
  accessMode: StorageSystemTableAccessMode;
  readOnlyColumns: string[];
  appendableColumns: string[];
  rows: Record<string, unknown>[];
  total: number;
  filePath: string;
}

export interface StorageSystemTablePatchRowInput {
  tableId: StorageSystemTableId;
  rowKey: string;
  field: string;
  value: unknown;
}

export interface StorageSystemTablePatchRowResult {
  ok: boolean;
  tableId: StorageSystemTableId;
  rowKey: string;
  field: string;
  row: Record<string, unknown> | null;
  filePath: string;
}

export interface StorageSystemTablesDeps {
  db: IDbKernel;
  mountsStore?: StorageMountsStore;
  metaStore?: StorageEntriesMetaStore;
  schemaStore?: StorageFieldSchemaStore;
  pointer?: PointerKernel;
  vault?: VaultKernel;
}

export function isStorageSystemTableId(value: unknown): value is StorageSystemTableId {
  return value === VAULT_PLUGIN_MOUNTS_TABLE_ID || value === VAULT_FILES_TABLE_ID;
}

function writeSnapshotFileAtomic(
  workspaceRoot: string,
  relPath: string,
  payload: UstdTableDbFileV1,
  vault?: VaultKernel
): void {
  const text = `${JSON.stringify(payload, null, 2)}\n`;
  try {
    if (vault && path.resolve(workspaceRoot) === vault.vaultRoot) {
      vault.writeTextAtomic(relPath, text);
      return;
    }
    const absPath = path.resolve(workspaceRoot, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    const tmpPath = `${absPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
    try {
      fs.writeFileSync(tmpPath, text, 'utf8');
      fs.renameSync(tmpPath, absPath);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup failure
      }
      throw err;
    }
  } catch {
    // 尽力而为：只读文件系统下不阻断查询
  }
}

function rowMatchesSearch(row: Record<string, unknown>, searchLower: string): boolean {
  for (const val of Object.values(row)) {
    if (val === null || val === undefined) continue;
    if (typeof val === 'string') {
      if (val.toLowerCase().includes(searchLower)) return true;
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      if (String(val).toLowerCase().includes(searchLower)) return true;
    } else if (Array.isArray(val)) {
      for (const item of val) {
        if (String(item).toLowerCase().includes(searchLower)) return true;
      }
    }
  }
  return false;
}

export class StorageSystemTablesService {
  private readonly mountsStore: StorageMountsStore;
  private readonly metaStore: StorageEntriesMetaStore;
  private readonly schemaStore: StorageFieldSchemaStore;
  private readonly pointer?: PointerKernel;
  private readonly vault?: VaultKernel;

  constructor(deps: StorageSystemTablesDeps) {
    this.mountsStore = deps.mountsStore ?? new StorageMountsStore(deps.db);
    this.metaStore = deps.metaStore ?? new StorageEntriesMetaStore(deps.db);
    this.schemaStore = deps.schemaStore ?? new StorageFieldSchemaStore(deps.db);
    this.pointer = deps.pointer;
    this.vault = deps.vault;
  }

  private getCustomAppendableFieldKeys(): string[] {
    const schema = this.schemaStore.getSchema();
    return schema.appendableFields.filter((f) => !f.builtin).map((f) => f.key);
  }

  private getMountAppendableColumns(): string[] {
    const base = ['tags', 'note'];
    const custom = this.getCustomAppendableFieldKeys();
    const seen = new Set<string>(base);
    const out = [...base];
    for (const k of custom) {
      if (!seen.has(k)) {
        seen.add(k);
        out.push(k);
      }
    }
    return out;
  }

  private getFileAppendableColumns(): string[] {
    const schema = this.schemaStore.getSchema();
    const seen = new Set<string>();
    const out: string[] = [];
    for (const f of schema.appendableFields) {
      if (!seen.has(f.key)) {
        seen.add(f.key);
        out.push(f.key);
      }
    }
    return out;
  }

  private buildPluginMountsRows(
    dirs: StorageSpaceRoots,
    appendableColumns: readonly string[]
  ): Record<string, unknown>[] {
    const mounts = this.mountsStore.listMounts(dirs);
    const metaByMountId = new Map<string, StorageMountMeta>();
    for (const m of this.mountsStore.listAllMountMeta()) {
      metaByMountId.set(m.mountId, m);
    }

    return mounts.map((m) => {
      const meta = metaByMountId.get(m.id);
      const row: Record<string, unknown> = {
        mountId: m.id,
        role: m.role,
        ownerPlugin: m.ownerPlugin ?? null,
        label: m.label ?? '',
        absPath: m.absPath,
        enabled: m.enabled !== false,
        createdAt: m.createdAt,
        tags: meta?.tags ?? [],
        note: meta?.note ?? '',
      };
      for (const col of appendableColumns) {
        if (col === 'tags' || col === 'note') continue;
        const propKey = col.startsWith('prop.') ? col.slice('prop.'.length) : col;
        row[col] = meta?.properties?.[propKey] ?? null;
      }
      return row;
    });
  }

  private resolvePointerIdForEntry(space: string, relPath: string, physicalId: string): string | null {
    if (!this.pointer) return null;
    if (space === 'workspace') {
      const byVault = this.pointer.resolve(`vault://${relPath}`);
      if (byVault) return byVault.id;
    }
    const byPhysical = this.pointer.resolve(physicalId);
    return byPhysical?.id ?? null;
  }

  private buildVaultFilesRows(
    dirs: StorageSpaceRoots,
    appendableColumns: readonly string[]
  ): Record<string, unknown>[] {
    const mounts = this.mountsStore.listMounts(dirs);
    const systemView: StorageBaseView = {
      id: '_system_vault_files',
      name: 'Vault 全局文件/文件夹表',
      source: {
        spaces: ['materials', 'workspace', 'product'],
        includeFolders: true,
      },
      layout: 'table',
      sortBy: 'nameAsc',
      createdAt: 0,
      updatedAt: 0,
    };

    const result = queryBaseView(dirs, systemView, {
      mounts,
      metaStore: this.metaStore,
      maxFiles: 10000,
    });

    return result.items.map((item) => {
      const pointerId = this.resolvePointerIdForEntry(item.space, item.relPath, item.physicalId);
      const row: Record<string, unknown> = {
        physicalId: item.physicalId,
        space: item.space,
        kind: item.kind,
        name: item.name,
        ext: item.ext,
        relPath: item.relPath,
        absPath: item.absPath ?? '',
        size: item.sizeBytes ?? 0,
        mtimeMs: item.mtimeMs ?? 0,
        pointerId,
        tags: item.tags ?? [],
        note: item.note ?? '',
        status: item.status ?? '',
        rating: item.rating ?? null,
      };
      for (const col of appendableColumns) {
        if (col === 'tags' || col === 'note' || col === 'status' || col === 'rating') continue;
        const propKey = col.startsWith('prop.') ? col.slice('prop.'.length) : col;
        row[col] = item.properties?.[propKey] ?? null;
      }
      return row;
    });
  }

  private writeSystemTableUstd(
    workspaceRoot: string,
    tableId: StorageSystemTableId,
    name: string,
    filePath: string,
    readOnlyColumns: string[],
    appendableColumns: string[],
    rows: Record<string, unknown>[]
  ): void {
    const now = Date.now();
    const doc: UstdTableDbFileV1 = {
      kind: USTD_KIND,
      version: DATASET_DB_FILE_VERSION,
      id: tableId,
      name,
      category: 'tables',
      accessMode: 'read-only-append',
      systemTable: true,
      readOnlyColumns,
      appendableColumns,
      data: {
        id: tableId,
        name,
        columns: [...readOnlyColumns, ...appendableColumns],
        rows,
      },
      updatedAt: now,
    };
    writeSnapshotFileAtomic(workspaceRoot, filePath, doc, this.vault);
  }

  public listSystemTables(dirs: StorageSpaceRoots): StorageSystemTableDescriptor[] {
    const mountAppendable = this.getMountAppendableColumns();
    const fileAppendable = this.getFileAppendableColumns();
    const mountRows = this.buildPluginMountsRows(dirs, mountAppendable);
    const fileRows = this.buildVaultFilesRows(dirs, fileAppendable);

    return [
      {
        id: VAULT_PLUGIN_MOUNTS_TABLE_ID,
        name: 'Vault-插件映射表',
        description: '物理目录挂载与归属插件映射关系（只读核心列 + 追加批注列）',
        accessMode: 'read-only-append',
        readOnlyColumns: [...VAULT_PLUGIN_MOUNTS_READONLY_COLUMNS],
        appendableColumns: mountAppendable,
        rowCount: mountRows.length,
        filePath: VAULT_PLUGIN_MOUNTS_FILE_PATH,
      },
      {
        id: VAULT_FILES_TABLE_ID,
        name: 'Vault 全局文件/文件夹表',
        description: '跨三空间（materials/workspace/product）全局物理文件与目录清单（只读核心列 + 追加批注列）',
        accessMode: 'read-only-append',
        readOnlyColumns: [...VAULT_FILES_READONLY_COLUMNS],
        appendableColumns: fileAppendable,
        rowCount: fileRows.length,
        filePath: VAULT_FILES_FILE_PATH,
      },
    ];
  }

  public querySystemTable(
    dirs: StorageSpaceRoots,
    input: StorageSystemTableQueryInput
  ): StorageSystemTableQueryResult {
    if (!input || !isStorageSystemTableId(input.tableId)) {
      throw new Error(
        `INVALID_PARAMS: tableId 必须为 vault_plugin_mounts | vault_files，收到: ${String(input?.tableId)}`
      );
    }

    const isMounts = input.tableId === VAULT_PLUGIN_MOUNTS_TABLE_ID;
    const name = isMounts ? 'Vault-插件映射表' : 'Vault 全局文件/文件夹表';
    const filePath = isMounts ? VAULT_PLUGIN_MOUNTS_FILE_PATH : VAULT_FILES_FILE_PATH;
    const readOnlyColumns = isMounts
      ? [...VAULT_PLUGIN_MOUNTS_READONLY_COLUMNS]
      : [...VAULT_FILES_READONLY_COLUMNS];
    const appendableColumns = isMounts
      ? this.getMountAppendableColumns()
      : this.getFileAppendableColumns();

    const allRows = isMounts
      ? this.buildPluginMountsRows(dirs, appendableColumns)
      : this.buildVaultFilesRows(dirs, appendableColumns);

    // 默认或显式 syncFile: true 时同步写入 .ustd 快照文件
    if (input.syncFile !== false) {
      this.writeSystemTableUstd(
        dirs.workspaceRoot,
        input.tableId,
        name,
        filePath,
        readOnlyColumns,
        appendableColumns,
        allRows
      );
    }

    const searchLower =
      typeof input.search === 'string' && input.search.trim()
        ? input.search.trim().toLowerCase()
        : null;
    const filtered = searchLower
      ? allRows.filter((row) => rowMatchesSearch(row, searchLower))
      : allRows;

    const total = filtered.length;
    const offset =
      typeof input.offset === 'number' && Number.isFinite(input.offset) && input.offset > 0
        ? Math.floor(input.offset)
        : 0;
    const limit =
      typeof input.limit === 'number' && Number.isFinite(input.limit) && input.limit > 0
        ? Math.floor(input.limit)
        : undefined;

    const rows =
      limit !== undefined ? filtered.slice(offset, offset + limit) : filtered.slice(offset);

    return {
      tableId: input.tableId,
      name,
      accessMode: 'read-only-append',
      readOnlyColumns,
      appendableColumns,
      rows,
      total,
      filePath,
    };
  }

  public patchSystemTableRow(
    dirs: StorageSpaceRoots,
    input: StorageSystemTablePatchRowInput
  ): StorageSystemTablePatchRowResult {
    if (!input || !isStorageSystemTableId(input.tableId)) {
      throw new Error(
        `INVALID_PARAMS: tableId 必须为 vault_plugin_mounts | vault_files，收到: ${String(input?.tableId)}`
      );
    }
    const rowKey = typeof input.rowKey === 'string' ? input.rowKey.trim() : '';
    if (!rowKey) {
      throw new Error('INVALID_PARAMS: rowKey 必须为非空字符串');
    }
    const field = typeof input.field === 'string' ? input.field.trim() : '';
    if (!field) {
      throw new Error('INVALID_PARAMS: field 必须为非空字符串');
    }

    if (input.tableId === VAULT_PLUGIN_MOUNTS_TABLE_ID) {
      if (VAULT_PLUGIN_MOUNTS_READONLY_SET.has(field)) {
        throw new Error(
          `READ_ONLY_FIELD: 系统表 vault_plugin_mounts 的只读列不允许修改 (${field})`
        );
      }
      const mounts = this.mountsStore.listMounts(dirs);
      if (!mounts.some((m) => m.id === rowKey)) {
        throw new Error(`INVALID_PARAMS: 挂载 rowKey 不存在: ${rowKey}`);
      }
      this.mountsStore.patchMountMetaField(rowKey, field, input.value);

      const appendableColumns = this.getMountAppendableColumns();
      const allRows = this.buildPluginMountsRows(dirs, appendableColumns);
      this.writeSystemTableUstd(
        dirs.workspaceRoot,
        VAULT_PLUGIN_MOUNTS_TABLE_ID,
        'Vault-插件映射表',
        VAULT_PLUGIN_MOUNTS_FILE_PATH,
        [...VAULT_PLUGIN_MOUNTS_READONLY_COLUMNS],
        appendableColumns,
        allRows
      );
      const updatedRow = allRows.find((r) => r.mountId === rowKey) ?? null;
      return {
        ok: true,
        tableId: VAULT_PLUGIN_MOUNTS_TABLE_ID,
        rowKey,
        field,
        row: updatedRow,
        filePath: VAULT_PLUGIN_MOUNTS_FILE_PATH,
      };
    }

    // vault_files
    if (VAULT_FILES_READONLY_SET.has(field) || isReadonlyFieldKey(field)) {
      throw new Error(
        `READ_ONLY_FIELD: 系统表 vault_files 的只读列不允许修改 (${field})`
      );
    }
    this.metaStore.patchEntryField({
      physicalId: rowKey,
      field,
      value: input.value,
    });

    const appendableColumns = this.getFileAppendableColumns();
    const allRows = this.buildVaultFilesRows(dirs, appendableColumns);
    this.writeSystemTableUstd(
      dirs.workspaceRoot,
      VAULT_FILES_TABLE_ID,
      'Vault 全局文件/文件夹表',
      VAULT_FILES_FILE_PATH,
      [...VAULT_FILES_READONLY_COLUMNS],
      appendableColumns,
      allRows
    );
    const updatedRow = allRows.find((r) => r.physicalId === rowKey) ?? null;
    return {
      ok: true,
      tableId: VAULT_FILES_TABLE_ID,
      rowKey,
      field,
      row: updatedRow,
      filePath: VAULT_FILES_FILE_PATH,
    };
  }
}
