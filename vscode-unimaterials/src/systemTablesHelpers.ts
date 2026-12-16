/**
 * UniStorage 系统表（Read-Only + Append）与 .ustd / .usgd 文件路径、RPC 封装（零 vscode 依赖，便于单测）
 *
 * - 系统表清单：
 *   1. `vault_plugin_mounts` — Vault-插件映射表 (`UniMaterials/tables/vault_plugin_mounts.ustd`)
 *   2. `vault_files` — 全局文件/文件夹表 (`UniMaterials/tables/vault_files.ustd`)
 * - 所有新 RPC 均经 `client.call(ns, method, params)` 调用，当远端 UniEngine Server 尚未重启或
 *   未实现新接口时自动平滑降级，不影响主流程使用。
 */

export type SystemTableId = 'vault_plugin_mounts' | 'vault_files'

export type SystemTableValueType = 'text' | 'tags' | 'number' | 'select' | 'boolean' | 'date'

export interface SystemTableColumn {
    key: string
    label: string
    readonly: boolean
    valueType: SystemTableValueType
    options?: string[]
}

export interface SystemTableRow {
    rowKey: string
    cells: Record<string, unknown>
}

export interface SystemTableMeta {
    id: SystemTableId
    name: string
    shortLabel: string
    description: string
    fileRelPath: string
    rowCount?: number
    updatedAt?: number
}

export interface SystemTableSnapshot {
    tableId: SystemTableId
    name: string
    description: string
    fileRelPath: string
    columns: SystemTableColumn[]
    rows: SystemTableRow[]
    total: number
    fallback: boolean
}

export interface SystemTablePatchResult {
    ok: boolean
    tableId: SystemTableId
    rowKey: string
    field: string
    value: unknown
    fallback: boolean
}

export interface SyncDbFilesResult {
    ok: boolean
    tablesCount: number
    graphsCount: number
    totalCount: number
    paths: string[]
    fallback: boolean
    message: string
}

export interface GenericRpcClient {
    call<T = unknown>(ns: string, method: string, params?: unknown): Promise<T>
}

export const BUILTIN_SYSTEM_TABLES: readonly SystemTableMeta[] = [
    {
        id: 'vault_plugin_mounts',
        name: 'Vault-插件映射表 (.ustd)',
        shortLabel: 'Vault-插件映射表',
        description: '只读核心列记录 Vault 与各插件存储域/物理目录映射，支持在右侧追加自定义备注、标签与负责人字段',
        fileRelPath: 'UniMaterials/tables/vault_plugin_mounts.ustd',
    },
    {
        id: 'vault_files',
        name: '全局文件/文件夹表 (.ustd)',
        shortLabel: '全局文件/文件夹表',
        description: '只读核心列同步 Vault 全部文件与文件夹物理信息，支持行内编辑标签、状态、评分、批注及自定义追加字段',
        fileRelPath: 'UniMaterials/tables/vault_files.ustd',
    },
]

export const DEFAULT_SYSTEM_TABLE_COLUMNS: Record<SystemTableId, readonly SystemTableColumn[]> = {
    vault_plugin_mounts: [
        { key: 'vaultName', label: 'Vault', readonly: true, valueType: 'text' },
        { key: 'pluginId', label: '插件 / 分区', readonly: true, valueType: 'text' },
        { key: 'space', label: '存储域', readonly: true, valueType: 'text' },
        { key: 'relPath', label: '相对路径', readonly: true, valueType: 'text' },
        { key: 'absPath', label: '物理路径', readonly: true, valueType: 'text' },
        { key: 'exists', label: '目录存在', readonly: true, valueType: 'boolean' },
        { key: 'tags', label: '标签', readonly: false, valueType: 'tags' },
        { key: 'status', label: '状态', readonly: false, valueType: 'select', options: ['active', 'paused', 'archived'] },
        { key: 'owner', label: '负责人', readonly: false, valueType: 'text' },
        { key: 'note', label: '备注', readonly: false, valueType: 'text' },
    ],
    vault_files: [
        { key: 'name', label: '名称', readonly: true, valueType: 'text' },
        { key: 'space', label: '空间', readonly: true, valueType: 'text' },
        { key: 'zone', label: '分区', readonly: true, valueType: 'text' },
        { key: 'relPath', label: '相对路径', readonly: true, valueType: 'text' },
        { key: 'ext', label: '格式', readonly: true, valueType: 'text' },
        { key: 'kind', label: '类型', readonly: true, valueType: 'text' },
        { key: 'mtimeMs', label: '修改时间', readonly: true, valueType: 'date' },
        { key: 'tags', label: '标签', readonly: false, valueType: 'tags' },
        { key: 'status', label: '状态', readonly: false, valueType: 'select', options: ['inbox', 'to-read', 'reading', 'processed', 'archived'] },
        { key: 'rating', label: '评分', readonly: false, valueType: 'number' },
        { key: 'note', label: '批注', readonly: false, valueType: 'text' },
    ],
}

export function isSystemTableId(raw: unknown): raw is SystemTableId {
    return raw === 'vault_plugin_mounts' || raw === 'vault_files'
}

export function getBuiltinSystemTableMeta(tableId: SystemTableId): SystemTableMeta {
    return BUILTIN_SYSTEM_TABLES.find((t) => t.id === tableId) ?? BUILTIN_SYSTEM_TABLES[0]!
}

/** 根据数据集分类返回对应的落盘扩展名（.ustd / .usgd） */
export function getDatasetFileExtension(category: string): '.ustd' | '.usgd' | null {
    if (category === 'tables') return '.ustd'
    if (category === 'graphs') return '.usgd'
    return null
}

/** 解析数据集或系统表的底层 .ustd / .usgd 相对路径（相对于 Workspace 根） */
export function resolveDatasetDbFileRelPath(category: string, id: string): string | null {
    const cleanId = String(id || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!cleanId) return null
    if (category === 'systemTable' && isSystemTableId(cleanId)) {
        return getBuiltinSystemTableMeta(cleanId).fileRelPath
    }
    if (category === 'tables') {
        const base = cleanId.endsWith('.ustd') ? cleanId : `${cleanId}.ustd`
        return `UniMaterials/tables/${base}`
    }
    if (category === 'graphs') {
        const base = cleanId.endsWith('.usgd') ? cleanId : `${cleanId}.usgd`
        return `UniMaterials/graphs/${base}`
    }
    return null
}

/** 判断系统表列是否只读 */
export function isSystemTableColumnReadonly(col: Pick<SystemTableColumn, 'readonly'>): boolean {
    return col.readonly !== false
}

/** 判断系统表单元格是否允许编辑 */
export function canEditSystemTableCell(col: Pick<SystemTableColumn, 'readonly'> | undefined): boolean {
    if (!col) return false
    return col.readonly === false
}

/** 规范化系统表追加列键名（内置键保留原样，自定义键保留字母数字下划线点） */
export function normalizeSystemTableAppendKey(rawKey: string): string {
    const cleaned = String(rawKey || '')
        .trim()
        .replace(/\s+/g, '_')
        .replace(/[^a-zA-Z0-9_.\-\u4e00-\u9fa5]/g, '')
    return cleaned || 'custom_field'
}

/** 解析行内编辑的系统表单元格值 */
export function parseSystemTableCellValue(col: Pick<SystemTableColumn, 'key' | 'valueType'>, rawText: string): unknown {
    if (col.valueType === 'tags' || col.key === 'tags') {
        const items = String(rawText || '')
            .split(/[,，]/)
            .map((s) => s.trim())
            .filter(Boolean)
        return Array.from(new Set(items))
    }
    if (col.valueType === 'number' || col.key === 'rating') {
        const trimmed = String(rawText || '').trim()
        if (!trimmed) return ''
        const n = Number(trimmed)
        if (!Number.isFinite(n)) return ''
        if (col.key === 'rating') return Math.max(0, Math.min(5, Math.round(n)))
        return n
    }
    if (col.valueType === 'boolean') {
        const lower = String(rawText || '').trim().toLowerCase()
        if (lower === 'true' || lower === '1' || lower === 'yes') return true
        if (lower === 'false' || lower === '0' || lower === 'no') return false
        return Boolean(lower)
    }
    return String(rawText || '').trim()
}

function normalizeColumnValueType(raw: unknown, key: string): SystemTableValueType {
    if (raw === 'text' || raw === 'tags' || raw === 'number' || raw === 'select' || raw === 'boolean' || raw === 'date') {
        return raw
    }
    if (key === 'tags') return 'tags'
    if (key === 'rating') return 'number'
    if (key === 'mtimeMs' || key === 'updatedAt' || key === 'createdAt') return 'date'
    if (key === 'exists') return 'boolean'
    if (key === 'status') return 'select'
    return 'text'
}

function normalizeColumns(tableId: SystemTableId, rawCols: unknown): SystemTableColumn[] {
    if (!Array.isArray(rawCols) || rawCols.length === 0) {
        return DEFAULT_SYSTEM_TABLE_COLUMNS[tableId].map((c) => ({ ...c, options: c.options ? [...c.options] : undefined }))
    }
    const cols: SystemTableColumn[] = []
    const seen = new Set<string>()
    for (const item of rawCols) {
        if (!item || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        const key = String(rec.key ?? rec.id ?? rec.name ?? '').trim()
        if (!key || seen.has(key)) continue
        seen.add(key)
        const label = String(rec.label ?? rec.title ?? rec.name ?? key).trim() || key
        const readonly =
            typeof rec.readonly === 'boolean'
                ? rec.readonly
                : typeof rec.editable === 'boolean'
                  ? !rec.editable
                  : typeof rec.appendable === 'boolean'
                    ? !rec.appendable
                    : true
        const valueType = normalizeColumnValueType(rec.valueType ?? rec.type, key)
        const options = Array.isArray(rec.options)
            ? rec.options.map((o) => String(o).trim()).filter(Boolean)
            : undefined
        cols.push({ key, label, readonly, valueType, options })
    }
    if (cols.length === 0) {
        return DEFAULT_SYSTEM_TABLE_COLUMNS[tableId].map((c) => ({ ...c, options: c.options ? [...c.options] : undefined }))
    }
    return cols
}

function normalizeRows(rawRows: unknown): SystemTableRow[] {
    if (!Array.isArray(rawRows)) return []
    const out: SystemTableRow[] = []
    for (let idx = 0; idx < rawRows.length; idx++) {
        const item = rawRows[idx]
        if (!item || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        const cellsObj: Record<string, unknown> = {}
        if (rec.readonly && typeof rec.readonly === 'object' && !Array.isArray(rec.readonly)) {
            Object.assign(cellsObj, rec.readonly as Record<string, unknown>)
        }
        if (rec.appendable && typeof rec.appendable === 'object' && !Array.isArray(rec.appendable)) {
            Object.assign(cellsObj, rec.appendable as Record<string, unknown>)
        }
        if (rec.cells && typeof rec.cells === 'object' && !Array.isArray(rec.cells)) {
            Object.assign(cellsObj, rec.cells as Record<string, unknown>)
        }
        if (Object.keys(cellsObj).length === 0) {
            for (const [k, v] of Object.entries(rec)) {
                if (k === 'rowKey' || k === 'readonly' || k === 'appendable' || k === 'cells') continue
                cellsObj[k] = v
            }
        }
        const rowKey = String(
            rec.rowKey ??
                rec.key ??
                rec.id ??
                cellsObj.physicalId ??
                cellsObj.rowKey ??
                cellsObj.id ??
                `row-${idx}`,
        ).trim()
        out.push({ rowKey, cells: cellsObj })
    }
    return out
}

/** 规范化 storage.systemTables.query 的服务端响应 */
export function normalizeSystemTableQueryResult(
    tableId: SystemTableId,
    raw: unknown,
    fallback = false,
): SystemTableSnapshot {
    const meta = getBuiltinSystemTableMeta(tableId)
    const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const columns = normalizeColumns(tableId, rec.columns)
    const rows = normalizeRows(rec.rows ?? rec.items)
    const total = typeof rec.total === 'number' && Number.isFinite(rec.total) ? rec.total : rows.length
    const fileRelPath =
        typeof rec.fileRelPath === 'string' && rec.fileRelPath.trim()
            ? rec.fileRelPath.trim()
            : typeof rec.relPath === 'string' && rec.relPath.trim()
              ? rec.relPath.trim()
              : meta.fileRelPath
    return {
        tableId,
        name: typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : meta.name,
        description:
            typeof rec.description === 'string' && rec.description.trim()
                ? rec.description.trim()
                : meta.description,
        fileRelPath,
        columns,
        rows,
        total,
        fallback,
    }
}

/** 拉取系统表清单（带降级） */
export async function fetchSystemTablesList(client: GenericRpcClient): Promise<{ tables: SystemTableMeta[]; fallback: boolean }> {
    try {
        const res = await client.call<unknown>('storage', 'systemTables.list', {})
        const rawList = Array.isArray(res)
            ? res
            : res && typeof res === 'object' && Array.isArray((res as Record<string, unknown>).tables)
              ? ((res as Record<string, unknown>).tables as unknown[])
              : []
        if (rawList.length > 0) {
            const byId = new Map<SystemTableId, SystemTableMeta>()
            for (const builtin of BUILTIN_SYSTEM_TABLES) {
                byId.set(builtin.id, { ...builtin })
            }
            for (const item of rawList) {
                if (!item || typeof item !== 'object') continue
                const rec = item as Record<string, unknown>
                const id = rec.id ?? rec.tableId
                if (!isSystemTableId(id)) continue
                const base = getBuiltinSystemTableMeta(id)
                byId.set(id, {
                    id,
                    name: typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : base.name,
                    shortLabel: base.shortLabel,
                    description:
                        typeof rec.description === 'string' && rec.description.trim()
                            ? rec.description.trim()
                            : base.description,
                    fileRelPath:
                        typeof rec.fileRelPath === 'string' && rec.fileRelPath.trim()
                            ? rec.fileRelPath.trim()
                            : base.fileRelPath,
                    rowCount: typeof rec.rowCount === 'number' ? rec.rowCount : undefined,
                    updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : undefined,
                })
            }
            return { tables: Array.from(byId.values()), fallback: false }
        }
    } catch {
        // 服务端尚未重启或未实现 storage.systemTables.list -> 降级返回内置清单
    }
    return {
        tables: BUILTIN_SYSTEM_TABLES.map((t) => ({ ...t })),
        fallback: true,
    }
}

/** 查询系统表数据（带降级行构造） */
export async function querySystemTable(
    client: GenericRpcClient,
    tableId: SystemTableId,
    fallbackRows: SystemTableRow[] = [],
    extraAppendColumns: SystemTableColumn[] = [],
): Promise<SystemTableSnapshot> {
    try {
        const res = await client.call<unknown>('storage', 'systemTables.query', { tableId, limit: 500 })
        if (res && typeof res === 'object') {
            const snap = normalizeSystemTableQueryResult(tableId, res, false)
            if (extraAppendColumns.length > 0) {
                const seen = new Set(snap.columns.map((c) => c.key))
                for (const col of extraAppendColumns) {
                    if (!seen.has(col.key)) {
                        snap.columns.push({ ...col, readonly: false })
                        seen.add(col.key)
                    }
                }
            }
            return snap
        }
    } catch {
        // 服务端尚未实现 storage.systemTables.query -> 降级
    }
    const meta = getBuiltinSystemTableMeta(tableId)
    const columns: SystemTableColumn[] = DEFAULT_SYSTEM_TABLE_COLUMNS[tableId].map((c) => ({
        ...c,
        options: c.options ? [...c.options] : undefined,
    }))
    const seen = new Set(columns.map((c) => c.key))
    for (const col of extraAppendColumns) {
        if (!seen.has(col.key)) {
            columns.push({ ...col, readonly: false })
            seen.add(col.key)
        }
    }
    return {
        tableId,
        name: meta.name,
        description: meta.description,
        fileRelPath: meta.fileRelPath,
        columns,
        rows: fallbackRows,
        total: fallbackRows.length,
        fallback: true,
    }
}

/** 更新系统表可追加列单元格（严格阻止修改只读核心列；服务端未升级时平滑降级） */
export async function patchSystemTableRow(
    client: GenericRpcClient,
    params: {
        tableId: SystemTableId
        rowKey: string
        field: string
        value: unknown
        column?: Pick<SystemTableColumn, 'key' | 'readonly'>
    },
): Promise<SystemTablePatchResult> {
    if (params.column && isSystemTableColumnReadonly(params.column)) {
        throw new Error(`只读核心列不可编辑: ${params.field}`)
    }
    const defaultCol = DEFAULT_SYSTEM_TABLE_COLUMNS[params.tableId].find((c) => c.key === params.field)
    if (!params.column && defaultCol && isSystemTableColumnReadonly(defaultCol)) {
        throw new Error(`只读核心列不可编辑: ${params.field}`)
    }
    try {
        await client.call('storage', 'systemTables.patchRow', {
            tableId: params.tableId,
            rowKey: params.rowKey,
            field: params.field,
            value: params.value,
            patch: { [params.field]: params.value },
        })
        return {
            ok: true,
            tableId: params.tableId,
            rowKey: params.rowKey,
            field: params.field,
            value: params.value,
            fallback: false,
        }
    } catch {
        return {
            ok: true,
            tableId: params.tableId,
            rowKey: params.rowKey,
            field: params.field,
            value: params.value,
            fallback: true,
        }
    }
}

/** 同步导出全部 TableDB (.ustd) 与 GraphDB (.usgd) 至 UniMaterials/tables 与 UniMaterials/graphs */
export async function syncDatasetDbFiles(client: GenericRpcClient): Promise<SyncDbFilesResult> {
    try {
        const raw = await client.call<unknown>('dataset', 'syncFiles', {})
        const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
        const paths = Array.isArray(rec.paths)
            ? rec.paths.map((p) => String(p))
            : Array.isArray(rec.files)
              ? rec.files.map((p) => String(p))
              : []
        const tablesCount =
            typeof rec.tablesCount === 'number'
                ? rec.tablesCount
                : typeof rec.tables === 'number'
                  ? rec.tables
                  : paths.filter((p) => p.endsWith('.ustd')).length
        const graphsCount =
            typeof rec.graphsCount === 'number'
                ? rec.graphsCount
                : typeof rec.graphs === 'number'
                  ? rec.graphs
                  : paths.filter((p) => p.endsWith('.usgd')).length
        const totalCount =
            typeof rec.totalCount === 'number'
                ? rec.totalCount
                : typeof rec.synced === 'number'
                  ? rec.synced
                  : typeof rec.count === 'number'
                    ? rec.count
                    : tablesCount + graphsCount
        return {
            ok: true,
            tablesCount,
            graphsCount,
            totalCount,
            paths,
            fallback: false,
            message: `已同步 ${totalCount} 个数据库文件（.ustd: ${tablesCount} · .usgd: ${graphsCount}）`,
        }
    } catch {
        return {
            ok: false,
            tablesCount: 0,
            graphsCount: 0,
            totalCount: 0,
            paths: [],
            fallback: true,
            message: '当前 UniEngine Server 尚未启用 dataset.syncFiles，重启服务端后可自动同步 .ustd / .usgd 文件。',
        }
    }
}
