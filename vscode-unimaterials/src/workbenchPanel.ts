import * as crypto from 'crypto'
import * as fs from 'fs/promises'
import * as path from 'path'
import type * as vscode from 'vscode'
import type {
    MaterialFilterAst,
    MaterialIngestResult,
    MaterialItemDetail,
    PointerNode,
    PolymorphicProjection,
    ProductBakeFormat,
    ProductBakeResult,
    ProductListEntry,
} from '@uni/gateway-client'
import { gatewayClient as legacyGatewayClient, gatewayErrorMessage, pingServer as pingGateway } from './gateway'
import {
    applyMetaFieldPatchToEntry,
    buildDefaultBaseViews,
    buildFallbackMounts,
    buildFallbackStorageEntries,
    buildFallbackZonesSnapshot,
    buildPhysicalId,
    buildSearchParams,
    defaultBaseViewFilePath,
    deleteStorageBaseView,
    deleteStorageSchemaField,
    ensureStorageZones,
    fetchStorageBaseViews,
    fetchStorageMounts,
    fetchStorageSchema,
    fetchStorageZones,
    findExactZoneRoot,
    flattenTagTree,
    formatPointerRefCopy,
    getEffectiveBaseForm,
    getStorageEntryMeta,
    getZonesForSpace,
    inferBakeTargetType,
    isLikelyBinaryFile,
    listStorageMetaKeys,
    listWorkspaceEntriesMerged,
    listWorkspaceZoneEntries,
    loadSmartCollections,
    normalizeStorageSchema,
    parseCreatorsInput,
    parsePhysicalId,
    patchStorageEntryMetaField,
    queryStorageBaseView,
    resolvePdfAbsPath,
    resolvePhysicalAbsPath,
    resolveSpaceAbsPath,
    upsertStorageBaseView,
    upsertStorageEntryMeta,
    upsertStorageSchemaField,
    wouldCreateTagCycle,
    type StorageBaseView,
    type StorageEntryMeta,
    type StorageEntryRecord,
    type StorageFieldDefinition,
    type StorageFieldValueType,
    type StorageMountRecord,
    type StoragePropertyValue,
    type StorageSchemaSnapshot,
    type StorageSpaceTab,
    type StorageWorkbenchDomain,
    type StorageZonesSnapshot,
    type WorkspaceExplorerEntry,
} from './materialsHelpers'
import { InspectorHub } from './inspectorHub'
import type { WorkbenchFilterPreset } from './materialsNavView'
import {
    BUILTIN_SYSTEM_TABLES,
    fetchSystemTablesList,
    isSystemTableId,
    normalizeSystemTableAppendKey,
    patchSystemTableRow,
    querySystemTable,
    type SystemTableColumn,
    type SystemTableId,
    type SystemTableMeta,
    type SystemTableRow,
    type SystemTableSnapshot,
    type SystemTableValueType,
} from './systemTablesHelpers'
import { buildWorkbenchHtml } from './workbenchHtml'

export interface OpenWorkbenchOptions {
    domain?: StorageWorkbenchDomain
    baseViewId?: string
    systemTableId?: SystemTableId
    tab?: StorageSpaceTab
    preset?: WorkbenchFilterPreset
    materialZone?: string
    workspaceDir?: string
    workspaceFile?: string
    productDir?: string
    productFile?: string
}

const HOST_WORKBENCH_MESSAGES = new Set([
    'ready', 'refresh', 'search', 'selectItem', 'evalSmartCollection', 'createCollection',
    'createSmartCollection', 'createTag', 'updateMeta', 'assignTag', 'unassignTag',
    'addToCollection', 'removeFromCollection', 'addAnnotation', 'materialsSelectZone',
    'switchDomain', 'systemTableQuery', 'systemTablePatchRow', 'systemTableAddField',
    'metaGet', 'metaUpsert', 'metaPatchField', 'basesSelectView', 'basesQuery',
    'switchSpace', 'switchTab', 'workspaceList', 'workspaceSelect', 'productList',
    'productSelect', 'selectEntryForInspector', 'copyPhysicalId', 'copyPointerRef',
])

export interface StorageWorkbenchHost {
    client(): ReturnType<typeof legacyGatewayClient>
    createPanel(): vscode.WebviewPanel
    inspector: InspectorHub
}

// One instance per activated host. Keep gateway selection, view state and
// local fallbacks isolated across module reloads and simultaneous workspaces.
export function createStorageWorkbench(host?: StorageWorkbenchHost) {
const gatewayClient = host?.client ?? legacyGatewayClient
const pingServer = () => pingGateway(gatewayClient())
const vscodeApi = (): typeof import('vscode') => require('vscode')
const WORKBENCH_VIEW_TYPE = 'unistorage.workbench'

let activePanel: vscode.WebviewPanel | null = null
let activeDomain: StorageWorkbenchDomain = 'physical'
let activeTab: StorageSpaceTab = 'materials'
let activeBaseViewId = 'builtin:all-files'
let activeSystemTableId: SystemTableId = 'vault_files'
let cachedSystemTablesList: SystemTableMeta[] = BUILTIN_SYSTEM_TABLES.map((t) => ({ ...t }))
let cachedSystemTableSnapshot: SystemTableSnapshot | null = null
let cachedZonesSnapshot: StorageZonesSnapshot = buildFallbackZonesSnapshot()
let cachedVaultName = ''
const localSystemTableExtraCols: Record<SystemTableId, SystemTableColumn[]> = {
    vault_plugin_mounts: [],
    vault_files: [],
}
const localSystemTablePatches = new Map<string, Record<string, unknown>>()
let cachedBaseViews: StorageBaseView[] = buildDefaultBaseViews()
let cachedMounts: StorageMountRecord[] = []
let cachedFallbackEntries: StorageEntryRecord[] = []
let cachedMetaKeys: string[] = []
let cachedSchema: StorageSchemaSnapshot = normalizeStorageSchema(null)
const localCustomFields = new Map<string, StorageFieldDefinition>()
const localMetaFallback = new Map<string, StorageEntryMeta>()
let activeFilter: MaterialFilterAst = {}
let activeNavKey = 'all'
let activeSmartCollectionId: string | null = null
let activeMaterialZone: string | null = null
let selectedItemId: string | null = null
let activeWorkspaceDir = ''
let selectedWorkspacePath: string | null = null
let activeProductDir = ''
let selectedProductPath: string | null = null
let onMutatedCallback: (() => void) | null = null

async function openSystemTableInWorkbench(tableId: SystemTableId): Promise<void> {
    await openUniStorageWorkbench({
        domain: 'systemTables',
        systemTableId: tableId,
    })
}

function buildSystemTableFallbackRows(tableId: SystemTableId): SystemTableRow[] {
    const rows: SystemTableRow[] = []
    if (tableId === 'vault_plugin_mounts') {
        const seen = new Set<string>()
        for (const z of cachedZonesSnapshot.zones || []) {
            const rowKey = `${cachedVaultName || 'vault'}:${z.space}:${z.slug}`
            if (seen.has(rowKey)) continue
            seen.add(rowKey)
            const patch = localSystemTablePatches.get(`${tableId}:${rowKey}`) || {}
            rows.push({
                rowKey,
                cells: {
                    vaultName: cachedVaultName || '(active vault)',
                    pluginId: z.name || z.slug,
                    space: z.space,
                    relPath: z.relPath,
                    absPath: z.absPath || '',
                    exists: Boolean(z.exists),
                    tags: [],
                    status: z.exists ? 'active' : 'paused',
                    owner: '',
                    note: '',
                    ...patch,
                },
            })
        }
        for (const m of cachedMounts) {
            const rowKey = `mount:${m.id}`
            if (seen.has(rowKey)) continue
            seen.add(rowKey)
            const patch = localSystemTablePatches.get(`${tableId}:${rowKey}`) || {}
            rows.push({
                rowKey,
                cells: {
                    vaultName: cachedVaultName || '(active vault)',
                    pluginId: m.label || m.id,
                    space: m.role,
                    relPath: m.builtin ? '(root)' : m.label,
                    absPath: m.absPath,
                    exists: m.exists !== false,
                    tags: m.builtin ? ['builtin'] : ['mount'],
                    status: 'active',
                    owner: '',
                    note: '',
                    ...patch,
                },
            })
        }
        return rows
    }

    for (const entry of cachedFallbackEntries) {
        const rowKey = entry.physicalId
        const patch = localSystemTablePatches.get(`${tableId}:${rowKey}`) || {}
        rows.push({
            rowKey,
            cells: {
                physicalId: entry.physicalId,
                name: entry.name,
                space: entry.space,
                zone: entry.zoneName || entry.zoneSlug || '',
                relPath: entry.relPath,
                ext: entry.ext || entry.materialType || '',
                kind: entry.kind || 'file',
                mtimeMs: entry.mtimeMs || 0,
                tags: Array.isArray(entry.tags) ? entry.tags : [],
                status: entry.status || entry.triageStatus || '',
                rating: typeof entry.rating === 'number' ? entry.rating : '',
                note: entry.note || '',
                ...(entry.properties || {}),
                ...patch,
            },
        })
    }
    return rows
}

async function pushSystemTableState(panel: vscode.WebviewPanel, tableId: SystemTableId): Promise<SystemTableSnapshot> {
    const client = gatewayClient()
    const [listRes, snapshot] = await Promise.all([
        fetchSystemTablesList(client),
        querySystemTable(
            client,
            tableId,
            buildSystemTableFallbackRows(tableId),
            localSystemTableExtraCols[tableId] || [],
        ),
    ])
    cachedSystemTablesList = listRes.tables
    // Apply any in-session fallback patches on top if snapshot is in fallback mode
    if (snapshot.fallback) {
        for (const row of snapshot.rows) {
            const localPatch = localSystemTablePatches.get(`${tableId}:${row.rowKey}`)
            if (localPatch) {
                Object.assign(row.cells, localPatch)
            }
        }
    }
    cachedSystemTableSnapshot = snapshot
    await panel.webview.postMessage({
        type: 'systemTableState',
        tables: cachedSystemTablesList,
        activeTableId: tableId,
        snapshot,
    })
    return snapshot
}

function setWorkbenchMutationListener(cb: () => void): void {
    onMutatedCallback = cb
}

function getSelectedWorkbenchItemId(): string | null {
    return selectedItemId
}

/** 底部面板保存元数据后：更新本地缓存并刷新当前打开的逻辑视图与 metaKeys */
async function handleBottomInspectorMetaSaved(saved: StorageEntryMeta): Promise<void> {
    localMetaFallback.set(saved.physicalId, saved)
    cachedFallbackEntries = cachedFallbackEntries.map((entry) =>
        entry.physicalId === saved.physicalId
            ? {
                  ...entry,
                  note: saved.note,
                  status: saved.status,
                  triageStatus: saved.status ?? entry.triageStatus,
                  rating: saved.rating ?? entry.rating,
                  tags: saved.tags ?? entry.tags,
                  properties: { ...(saved.properties || {}) },
              }
            : entry,
    )
    cachedMetaKeys = Array.from(
        new Set([...cachedMetaKeys, ...Object.keys(saved.properties || {})]),
    ).sort()

    if (!activePanel) return
    await activePanel.webview.postMessage({
        type: 'entryMeta',
        physicalId: saved.physicalId,
        meta: saved,
    })
    await activePanel.webview.postMessage({
        type: 'metaKeys',
        keys: cachedMetaKeys,
    })
    if (activeDomain === 'views') {
        const res = await queryStorageBaseView(
            gatewayClient(),
            { viewId: activeBaseViewId, limit: 500 },
            cachedFallbackEntries,
            cachedBaseViews,
        )
        await activePanel.webview.postMessage({
            type: 'basesQueryResult',
            view: res.view,
            items: res.items,
            total: res.total,
        })
    }
}

/** 从底部面板或逻辑视图定位到工作台的物理位置并选中目标文件 */
async function locateEntryInWorkbench(target: {
    physicalId?: string
    space?: StorageSpaceTab
    relPath?: string
    materialId?: string
}): Promise<void> {
    const parsed = typeof target.physicalId === 'string' ? parsePhysicalId(target.physicalId) : null
    const space =
        target.space === 'materials' || target.space === 'workspace' || target.space === 'product'
            ? target.space
            : parsed?.space
    const relPath = (typeof target.relPath === 'string' && target.relPath.trim()
        ? target.relPath.trim()
        : parsed?.relPath || ''
    )
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
    if (!space) return

    if (parsed?.mountId) {
        await openUniStorageWorkbench({
            domain: 'physical',
            tab: space,
        })
        await revealSpaceEntryInOs(space, relPath, target.physicalId)
        return
    }

    const parentDir = relPath ? path.posix.dirname(relPath) : ''
    const cleanDir = parentDir === '.' ? '' : parentDir

    if (space === 'workspace') {
        await openUniStorageWorkbench({
            domain: 'physical',
            tab: 'workspace',
            workspaceDir: cleanDir,
            workspaceFile: relPath || undefined,
        })
    } else if (space === 'product') {
        await openUniStorageWorkbench({
            domain: 'physical',
            tab: 'product',
            productDir: cleanDir,
            productFile: relPath || undefined,
        })
    } else {
        selectedItemId = target.materialId || null
        const firstSeg = relPath ? relPath.split('/')[0] || '' : ''
        await openUniStorageWorkbench({
            domain: 'physical',
            tab: 'materials',
            materialZone: !target.materialId && firstSeg && firstSeg !== 'item' ? firstSeg : undefined,
        })
    }
}

function broadcastEntryToInspector(entry: StorageEntryRecord | null): void {
    const hub = host?.inspector ?? InspectorHub.getInstance()
    if (!entry) {
        hub.clear()
        return
    }
    const cachedMeta = localMetaFallback.get(entry.physicalId) ?? null
    hub.setSelection(entry, cachedMeta, cachedMetaKeys)
    void getStorageEntryMeta(gatewayClient(), entry.physicalId).then((remoteMeta) => {
        if (remoteMeta) {
            localMetaFallback.set(entry.physicalId, remoteMeta)
            hub.updateMeta(remoteMeta, cachedMetaKeys)
        }
    })
}

/** 固化 Workspace 文件至 Product 区 */
async function bakeWorkspaceFileToProduct(
    relPath: string,
    format: ProductBakeFormat = 'markdown',
): Promise<ProductBakeResult> {
    const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '')
    const res = await gatewayClient().product.bake({
        targetType: inferBakeTargetType(cleanRel),
        file: cleanRel,
        format,
        writeManifest: true,
        refreshBindings: true,
    })
    onMutatedCallback?.()
    return res
}

/** 将 Product 产物提升入库至受控 Materials 区 (`materialsRoot`) */
async function promoteProductFileToMaterial(relPath: string): Promise<MaterialIngestResult> {
    const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '')
    const client = gatewayClient()
    const summary = await pingServer()
    const absPath = resolveSpaceAbsPath(summary.productRoot, cleanRel)

    let contentBase64: string | undefined
    if (absPath) {
        try {
            const buf = await fs.readFile(absPath)
            contentBase64 = buf.toString('base64')
        } catch {
            contentBase64 = undefined
        }
    }

    if (!contentBase64) {
        const readRes = await client.product.read({ relPath: cleanRel })
        contentBase64 = Buffer.from(readRes.content, 'utf8').toString('base64')
    }

    const fileName = path.posix.basename(cleanRel)
    const res = await client.materials.ingest({
        sourceType: 'file',
        payload: `materials://file/promoted/${cleanRel}`,
        title: fileName,
        meta: {
            contentBase64,
            promotedFromProductRelPath: cleanRel,
        },
    })
    onMutatedCallback?.()
    return res
}

/** 解析任意三域条目（含自定义物理挂载 <role>://mount/<mountId>/<relPath>）为真实本地绝对路径 */
async function resolveEntryAbsPath(
    space: StorageSpaceTab,
    relPath: string,
    physicalId?: string,
): Promise<string | null> {
    const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '')
    const client = gatewayClient()
    const summary = await pingServer().catch(() => null)
    const roots = {
        materialsRoot: summary?.materialsRoot || '',
        workspaceRoot: summary?.vaultRoot || '',
        productRoot: summary?.productRoot || '',
    }
    const parsed = parsePhysicalId(physicalId || buildPhysicalId(space, cleanRel))
    let mounts = cachedMounts
    if (parsed?.mountId && !mounts.some((m) => m.id === parsed.mountId)) {
        mounts = await fetchStorageMounts(client, roots)
        cachedMounts = mounts
    }
    return resolvePhysicalAbsPath(
        { space, relPath: cleanRel, physicalId },
        roots,
        mounts,
    )
}

/** 在 VSCode 编辑器中打开 Workspace 或 Product 文件（支持自定义物理挂载、本地直接打开与远端只读回退） */
async function openSpaceFileInEditor(
    space: 'workspace' | 'product',
    relPath: string,
    physicalId?: string,
): Promise<void> {
    const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '')
    const client = gatewayClient()
    const absPath = await resolveEntryAbsPath(space, cleanRel, physicalId)

    if (absPath) {
        try {
            const st = await fs.stat(absPath)
            if (st.isFile()) {
                await vscodeApi().commands.executeCommand('vscode.open', vscodeApi().Uri.file(absPath))
                return
            }
        } catch {
            // fallback to remote read below
        }
    }

    const parsed = parsePhysicalId(physicalId || buildPhysicalId(space, cleanRel))
    if (parsed?.mountId) {
        void vscodeApi().window.showWarningMessage(
            `UniStorage：无法打开自定义挂载文件（本地路径不存在或未挂载）：${absPath || physicalId || cleanRel}`,
        )
        return
    }

    if (isLikelyBinaryFile(cleanRel)) {
        void vscodeApi().window.showWarningMessage(
            `UniStorage：远端二进制文件暂不支持文本编辑器直接打开 (${cleanRel})。`,
        )
        return
    }

    let text = ''
    if (space === 'workspace') {
        const res = await client.vault.readText({ file: cleanRel })
        text = res.text
    } else {
        const res = await client.product.read({ relPath: cleanRel })
        text = res.content
    }
    const ext = path.posix.extname(cleanRel).toLowerCase().replace(/^\./, '')
    const doc = await vscodeApi().workspace.openTextDocument({
        content: text,
        language: ext === 'md' ? 'markdown' : ext === 'json' ? 'json' : 'plaintext',
    })
    await vscodeApi().window.showTextDocument(doc, { preview: true })
}

/** 在系统文件管理器中定位 Materials / Workspace / Product 条目（支持自定义物理挂载） */
async function revealSpaceEntryInOs(
    space: StorageSpaceTab,
    relPath: string,
    physicalId?: string,
): Promise<void> {
    const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '')
    const absPath = await resolveEntryAbsPath(space, cleanRel, physicalId)
    if (!absPath) {
        void vscodeApi().window.showWarningMessage(`UniStorage：无法解析本地路径 (${physicalId || cleanRel})。`)
        return
    }
    try {
        await fs.stat(absPath)
        await vscodeApi().commands.executeCommand('revealFileInOS', vscodeApi().Uri.file(absPath))
    } catch {
        void vscodeApi().window.showWarningMessage(
            `UniStorage：本地文件系统不存在该路径（可点击「补齐空分区」自动创建，或目标位于远端服务器）：${absPath}`,
        )
    }
}

/** 根据 itemId 打开对应 PDF 进行批注（优先调用 UniPapers 命令，未安装时回退默认打开） */
async function openMaterialInUniPapers(itemId: string): Promise<void> {
    const client = gatewayClient()
    const [detail, info] = await Promise.all([
        client.materials.get({ id: itemId }),
        client.materials.info(),
    ])
    if (!detail) {
        void vscodeApi().window.showWarningMessage(`UniStorage：未找到原料条目 (${itemId})。`)
        return
    }

    let pdfPath = resolvePdfAbsPath(detail, info)
    if (!pdfPath) {
        const pick = await vscodeApi().window.showWarningMessage(
            `UniStorage：「${detail.title}」尚未关联 PDF 附件，是否立即选择本地 PDF 附加到该条目？`,
            '选择本地 PDF 附加',
        )
        if (pick !== '选择本地 PDF 附加') return
        const attached = await attachLocalPdfToMaterial(detail.id)
        if (!attached) return
        const refreshed = await client.materials.get({ id: detail.id })
        pdfPath = refreshed ? resolvePdfAbsPath(refreshed, info) : null
        if (!pdfPath) {
            void vscodeApi().window.showWarningMessage('UniStorage：已附加文件，但未能解析本地 PDF 路径。')
            return
        }
    }

    const availableCommands = await vscodeApi().commands.getCommands(true)
    if (availableCommands.includes('unipapers.openPdfForAnnotation')) {
        try {
            await vscodeApi().commands.executeCommand('unipapers.openPdfForAnnotation', {
                pdfPath,
                materialId: detail.id,
                title: detail.title,
            })
            return
        } catch (err) {
            void vscodeApi().window
                .showWarningMessage(
                    `UniStorage：调用 UniPapers 打开批注失败（${err instanceof Error ? err.message : String(err)}），可尝试直接打开 PDF。`,
                    '直接打开 PDF',
                )
                .then((choice) => {
                    if (choice === '直接打开 PDF') {
                        void vscodeApi().commands.executeCommand('vscode.open', vscodeApi().Uri.file(pdfPath!))
                    }
                })
            return
        }
    }

    const fallbackChoice = await vscodeApi().window.showWarningMessage(
        `UniStorage：未检测到已注册的 unipapers.openPdfForAnnotation 命令（请确认 UniPapers 插件已安装并启用）。PDF 路径：${pdfPath}`,
        '直接打开 PDF',
    )
    if (fallbackChoice === '直接打开 PDF') {
        await vscodeApi().commands.executeCommand('vscode.open', vscodeApi().Uri.file(pdfPath))
    }
}

/** 为指定原料条目选择本地 PDF 文件并上传挂载为主附件 */
async function attachLocalPdfToMaterial(materialId: string): Promise<boolean> {
    const picked = await vscodeApi().window.showOpenDialog({
        canSelectFiles: true,
        canSelectFolders: false,
        canSelectMany: false,
        filters: { PDF: ['pdf'] },
        openLabel: '附加 PDF 至原料条目',
    })
    if (!picked || picked.length === 0) return false
    const filePath = picked[0]!.fsPath
    const bytes = await fs.readFile(filePath)
    const fileName = path.basename(filePath)
    await gatewayClient().materials.attach({
        materialId,
        role: 'primary',
        label: fileName,
        mimeType: 'application/pdf',
        materialsRelPath: `pdfs/${Date.now().toString(36)}-${fileName}`,
        contentBase64: bytes.toString('base64'),
    })
    onMutatedCallback?.()
    return true
}

function derivePresetState(preset?: WorkbenchFilterPreset): {
    filter: MaterialFilterAst
    navKey: string
    smartId: string | null
} {
    if (!preset) {
        return { filter: activeFilter, navKey: activeNavKey, smartId: activeSmartCollectionId }
    }
    if (preset.smartCollectionId) {
        return {
            filter: {},
            navKey: `smart:${preset.smartCollectionId}`,
            smartId: preset.smartCollectionId,
        }
    }
    if (preset.collectionId) {
        return {
            filter: { collectionId: preset.collectionId },
            navKey: `col:${preset.collectionId}`,
            smartId: null,
        }
    }
    if (preset.tagSlugs && preset.tagSlugs.length > 0) {
        return {
            filter: { tagSlugs: preset.tagSlugs, includeSubtags: preset.includeSubtags !== false },
            navKey: `tag:${preset.tagSlugs[0]}`,
            smartId: null,
        }
    }
    if (preset.triageStatuses?.includes('inbox')) {
        return { filter: { triageStatuses: ['inbox'] }, navKey: 'inbox', smartId: null }
    }
    if (preset.triageStatuses?.includes('curated')) {
        return { filter: { triageStatuses: ['curated'] }, navKey: 'curated', smartId: null }
    }
    if (preset.assetTypes?.length === 1 && preset.assetTypes[0] === 'paper') {
        return { filter: { assetTypes: ['paper'] }, navKey: 'papers', smartId: null }
    }
    if (preset.assetTypes?.includes('image')) {
        return { filter: { assetTypes: preset.assetTypes }, navKey: 'images', smartId: null }
    }
    if (preset.assetTypes?.includes('audio')) {
        return { filter: { assetTypes: preset.assetTypes }, navKey: 'audioVideo', smartId: null }
    }
    if (preset.assetTypes?.includes('webpage')) {
        return { filter: { assetTypes: preset.assetTypes }, navKey: 'webpages', smartId: null }
    }
    return { filter: {}, navKey: 'all', smartId: null }
}

async function resolveWorkspaceDetail(relPath: string, kind: string): Promise<{
    relPath: string
    kind: string
    pointer: PointerNode | null
    whereUsed: PointerNode[]
    resolved?: Record<string, unknown> | null
    size?: number
    mtimeMs?: number
}> {
    const client = gatewayClient()
    const alias = `vault://${relPath}`
    const [pointer, whereUsed, resolved] = await Promise.all([
        client.pointer.resolvePointer({ idOrAlias: alias }).catch(() => null),
        client.pointer.whereUsed({ idOrAlias: alias }).catch(() => [] as PointerNode[]),
        client.pointer.resolve({ uri: alias }).catch(() => null),
    ])
    return {
        relPath,
        kind,
        pointer,
        whereUsed: Array.isArray(whereUsed) ? whereUsed : [],
        resolved,
    }
}

async function readProductPreview(
    relPath: string,
    productRoot?: string,
): Promise<{
    relPath: string
    absPath: string | null
    isBinary: boolean
    readResult: {
        relPath: string
        content: string
        size?: number
        mtimeMs?: number
    } | null
    error?: string
}> {
    const fileName = path.posix.basename(relPath)
    const absPath = resolveSpaceAbsPath(productRoot, relPath)
    if (isLikelyBinaryFile(fileName)) {
        return {
            relPath,
            absPath,
            isBinary: true,
            readResult: null,
            error: `二进制产物 (${fileName}) 不以纯文本预览，可使用 "Open in Editor" 或 "Reveal in OS" 查看。`,
        }
    }
    try {
        const res = await gatewayClient().product.read({ relPath })
        return {
            relPath: res.relPath,
            absPath,
            isBinary: false,
            readResult: {
                relPath: res.relPath,
                content: res.content,
                size: res.size,
                mtimeMs: res.mtimeMs,
            },
        }
    } catch (err) {
        return {
            relPath,
            absPath,
            isBinary: false,
            readResult: null,
            error: gatewayErrorMessage(err),
        }
    }
}

async function pushWorkspaceState(panel: vscode.WebviewPanel, dir: string): Promise<void> {
    const client = gatewayClient()
    activeWorkspaceDir = dir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const summary = await pingServer()
    const roots = {
        materialsRoot: summary.materialsRoot,
        workspaceRoot: summary.vaultRoot,
        productRoot: summary.productRoot,
    }
    const wsZonesSnap = await fetchStorageZones(client, roots, 'workspace')
    const wsZones = getZonesForSpace(wsZonesSnap, 'workspace', roots)
    const exactZone = findExactZoneRoot(wsZones, activeWorkspaceDir)
    let entries: WorkspaceExplorerEntry[] = []
    try {
        entries = exactZone
            ? await listWorkspaceZoneEntries(client, summary.vaultRoot, exactZone, wsZones)
            : await listWorkspaceEntriesMerged(client, summary.vaultRoot, activeWorkspaceDir)
    } catch {
        entries = []
    }
    await panel.webview.postMessage({
        type: 'workspaceState',
        dir: activeWorkspaceDir,
        entries,
        selectedPath: selectedWorkspacePath,
    })
}

async function pushProductState(panel: vscode.WebviewPanel, relDir: string): Promise<void> {
    const client = gatewayClient()
    activeProductDir = relDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    let entries: ProductListEntry[] = []
    try {
        const res = await client.product.list(activeProductDir ? { relDir: activeProductDir } : {})
        entries = Array.isArray(res) ? res : []
    } catch {
        entries = []
    }
    const sorted = [...entries].sort((a, b) => {
        if (a.type !== b.type) return a.type === 'dir' ? -1 : 1
        return a.name.localeCompare(b.name)
    })
    await panel.webview.postMessage({
        type: 'productState',
        relDir: activeProductDir,
        entries: sorted,
        selectedPath: selectedProductPath,
    })
}

async function pushFullState(panel: vscode.WebviewPanel, presetApplied = false): Promise<void> {
    const client = gatewayClient()
    try {
        const [summary, info, collections, smartCollections, tagTree] = await Promise.all([
            pingServer(),
            client.materials.info(),
            client.materials.collectionTree(),
            loadSmartCollections(client),
            client.materials.tagTree(),
        ])
        const roots = {
            materialsRoot: info.materialsRoot || summary.materialsRoot,
            workspaceRoot: info.workspaceRoot || summary.vaultRoot,
            productRoot: summary.productRoot || info.productRoot,
        }
        let items = []
        if (activeSmartCollectionId) {
            const evalRes = await client.materials.smartCollectionEval({ id: activeSmartCollectionId })
            items = evalRes.items
        } else {
            items = await client.materials.search(buildSearchParams(activeFilter))
        }
        let detail: MaterialItemDetail | null = null
        if (selectedItemId && items.some((i) => i.id === selectedItemId)) {
            detail = await client.materials.get({ id: selectedItemId })
        } else {
            selectedItemId = null
        }

        const [productEntries, storageZones, baseViews, metaKeys, storageMounts, fetchedSchema] = await Promise.all([
            client.product
                .list(activeProductDir ? { relDir: activeProductDir } : {})
                .then((list) =>
                    [...list].sort((a, b) => {
                        if (a.type !== b.type) return a.type === 'dir' ? -1 : 1
                        return a.name.localeCompare(b.name)
                    }),
                )
                .catch(() => [] as ProductListEntry[]),
            fetchStorageZones(client, roots),
            fetchStorageBaseViews(client),
            listStorageMetaKeys(client),
            fetchStorageMounts(client, roots),
            fetchStorageSchema(client),
        ])
        cachedBaseViews = baseViews
        cachedMounts = storageMounts
        cachedZonesSnapshot = storageZones
        cachedVaultName = summary.vaultName || ''
        cachedMetaKeys = Array.from(
            new Set([
                ...metaKeys,
                ...Array.from(localMetaFallback.values()).flatMap((m) => Object.keys(m.properties || {})),
            ]),
        ).sort()
        cachedSchema = normalizeStorageSchema(
            {
                readonlyFields: fetchedSchema.readonlyFields,
                appendableFields: [
                    ...fetchedSchema.appendableFields,
                    ...Array.from(localCustomFields.values()),
                ],
                fallback: fetchedSchema.fallback,
            },
            cachedMetaKeys,
        )
        if (!baseViews.some((v) => v.id === activeBaseViewId)) {
            activeBaseViewId = baseViews[0]?.id || 'builtin:all-files'
        }
        const wsZones = getZonesForSpace(storageZones, 'workspace', roots)
        const exactWsZone = findExactZoneRoot(wsZones, activeWorkspaceDir)
        const workspaceEntries = await (
            exactWsZone
                ? listWorkspaceZoneEntries(client, summary.vaultRoot, exactWsZone, wsZones)
                : listWorkspaceEntriesMerged(client, summary.vaultRoot, activeWorkspaceDir)
        ).catch(() => [] as WorkspaceExplorerEntry[])

        cachedFallbackEntries = buildFallbackStorageEntries({
            materials: items,
            workspaceEntries,
            productEntries,
            storageZones,
        }).map((entry) => {
            const localMeta = localMetaFallback.get(entry.physicalId)
            if (!localMeta) return entry
            return {
                ...entry,
                note: localMeta.note ?? entry.note,
                status: localMeta.status ?? entry.status,
                triageStatus: localMeta.status ?? entry.triageStatus,
                rating: localMeta.rating ?? entry.rating,
                tags: localMeta.tags ?? entry.tags,
                properties: { ...(entry.properties || {}), ...(localMeta.properties || {}) },
            }
        })
        const baseQuery = await queryStorageBaseView(
            client,
            { viewId: activeBaseViewId, limit: 500 },
            cachedFallbackEntries,
            cachedBaseViews,
        )
        const sysListRes = await fetchSystemTablesList(client)
        cachedSystemTablesList = sysListRes.tables
        const sysSnapshot =
            activeDomain === 'systemTables'
                ? await querySystemTable(
                      client,
                      activeSystemTableId,
                      buildSystemTableFallbackRows(activeSystemTableId),
                      localSystemTableExtraCols[activeSystemTableId] || [],
                  )
                : cachedSystemTableSnapshot
        if (sysSnapshot) cachedSystemTableSnapshot = sysSnapshot

        await panel.webview.postMessage({
            type: 'state',
            activeDomain,
            activeSpace: activeTab,
            activeTab,
            baseViews: cachedBaseViews,
            activeBaseViewId,
            baseItems: baseQuery.items,
            baseTotal: baseQuery.total,
            systemTables: cachedSystemTablesList,
            activeSystemTableId,
            systemTableSnapshot: sysSnapshot,
            metaKeys: cachedMetaKeys,
            storageSchema: cachedSchema,
            summary,
            roots,
            counts: {
                materials: info.counts.items,
                workspace: summary.vaultMapCount,
                product: summary.productInfo?.artifactCount ?? productEntries.length,
            },
            storageZones,
            storageMounts: cachedMounts,
            activeMaterialZone,
            info,
            items,
            collections,
            smartCollections,
            tagTree,
            selectedDetail: detail,
            presetApplied,
            filter: activeFilter,
            activeNav: activeNavKey,
            activeSmartId: activeSmartCollectionId,
            workspaceDir: activeWorkspaceDir,
            workspaceEntries,
            selectedWorkspacePath,
            productDir: activeProductDir,
            productEntries,
            selectedProductPath,
        })
    } catch (err) {
        const fallbackZones: StorageZonesSnapshot = buildFallbackZonesSnapshot()
        cachedBaseViews = buildDefaultBaseViews()
        cachedMounts = buildFallbackMounts()
        await panel.webview.postMessage({
            type: 'state',
            activeDomain,
            activeSpace: activeTab,
            activeTab,
            baseViews: cachedBaseViews,
            activeBaseViewId,
            baseItems: [],
            baseTotal: 0,
            systemTables: cachedSystemTablesList,
            activeSystemTableId,
            systemTableSnapshot: cachedSystemTableSnapshot,
            summary: null,
            roots: { materialsRoot: '', workspaceRoot: '', productRoot: '' },
            counts: { materials: 0, workspace: 0, product: 0 },
            storageZones: fallbackZones,
            storageMounts: cachedMounts,
            activeMaterialZone,
            info: null,
            items: [],
            collections: [],
            smartCollections: [],
            tagTree: [],
            selectedDetail: null,
            presetApplied,
            filter: activeFilter,
            activeNav: activeNavKey,
            activeSmartId: activeSmartCollectionId,
            workspaceDir: activeWorkspaceDir,
            workspaceEntries: [],
            selectedWorkspacePath,
            productDir: activeProductDir,
            productEntries: [],
            selectedProductPath,
            error: gatewayErrorMessage(err),
        })
    }
}

function registerWorkbenchPage(): void {
    if (host) return
    const args: OpenWorkbenchOptions = {
        domain: activeDomain,
        tab: activeTab,
        ...(activeDomain === 'views' && activeBaseViewId ? { baseViewId: activeBaseViewId } : {}),
        ...(activeDomain === 'systemTables' && activeSystemTableId ? { systemTableId: activeSystemTableId } : {}),
    }
    void gatewayClient()
        .call('system', 'registerPage', {
            id: 'unistorage.workbench',
            plugin: 'unistorage',
            viewType: WORKBENCH_VIEW_TYPE,
            command: 'unistorage.openWorkbench',
            args: [args],
            title: 'UniStorage 三域存储工作台',
        })
        .catch(() => {})
}

function unregisterWorkbenchPage(): void {
    if (host) return
    void gatewayClient()
        .call('system', 'unregisterPage', {
            id: 'unistorage.workbench',
        })
        .catch(() => {})
}

async function refreshOpenWorkbench(): Promise<void> {
    if (!activePanel) return
    await pushFullState(activePanel, false)
}

async function openUniStorageWorkbench(options?: OpenWorkbenchOptions): Promise<void> {
    if (options?.domain) {
        activeDomain = options.domain
    }
    if (options?.baseViewId) {
        activeBaseViewId = options.baseViewId
        activeDomain = 'views'
    }
    if (options?.systemTableId && isSystemTableId(options.systemTableId)) {
        activeSystemTableId = options.systemTableId
        activeDomain = 'systemTables'
    }
    if (options?.tab) {
        activeTab = options.tab
        if (!options.domain && !options.baseViewId && !options.systemTableId) {
            activeDomain = 'physical'
        }
    }
    if (options?.preset) {
        const derived = derivePresetState(options.preset)
        activeFilter = derived.filter
        activeNavKey = derived.navKey
        activeSmartCollectionId = derived.smartId
        activeMaterialZone = null
        activeTab = 'materials'
        activeDomain = 'physical'
    }
    if (typeof options?.materialZone === 'string') {
        activeMaterialZone = options.materialZone.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') || null
    }
    if (typeof options?.workspaceDir === 'string') {
        activeWorkspaceDir = options.workspaceDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    }
    if (typeof options?.workspaceFile === 'string') {
        const clean = options.workspaceFile.replace(/\\/g, '/').replace(/^\/+/, '')
        const parent = path.posix.dirname(clean)
        activeWorkspaceDir = parent === '.' ? '' : parent
        selectedWorkspacePath = clean
    }
    if (typeof options?.productDir === 'string') {
        activeProductDir = options.productDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    }
    if (typeof options?.productFile === 'string') {
        const clean = options.productFile.replace(/\\/g, '/').replace(/^\/+/, '')
        const parent = path.posix.dirname(clean)
        activeProductDir = parent === '.' ? '' : parent
        selectedProductPath = clean
    }

    if (activePanel) {
        activePanel.reveal?.(activePanel.viewColumn)
        registerWorkbenchPage()
        await pushFullState(activePanel, Boolean(options?.preset))
        if (options?.workspaceFile) {
            const detail = await resolveWorkspaceDetail(options.workspaceFile, 'file')
            await activePanel.webview.postMessage({ type: 'workspaceDetail', detail })
        }
        if (options?.productFile) {
            const summary = await pingServer().catch(() => null)
            const preview = await readProductPreview(options.productFile, summary?.productRoot)
            await activePanel.webview.postMessage({ type: 'productPreview', ...preview })
        }
        return
    }

    const panel = host?.createPanel() ?? vscodeApi().window.createWebviewPanel(
        WORKBENCH_VIEW_TYPE,
        'UniStorage 三域存储工作台',
        vscodeApi().ViewColumn.One,
        {
            enableScripts: true,
            retainContextWhenHidden: true,
        },
    )
    activePanel = panel
    registerWorkbenchPage()

    panel.onDidDispose(() => {
        listener.dispose()
        if (activePanel === panel) {
            activePanel = null
            unregisterWorkbenchPage()
        }
    })

    const listener = panel.webview.onDidReceiveMessage(async (msg: Record<string, unknown>) => {
        if (!msg || typeof msg !== 'object' || activePanel !== panel) return
        const type = typeof msg.type === 'string' ? msg.type : ''
        try {
            // The single host delegates gateway operations, never arbitrary
            // commands, local file operations or extension-wide settings.
            if (host && !HOST_WORKBENCH_MESSAGES.has(type)) {
                throw new Error('此操作在单宿主工作台中不可用')
            }
            const client = gatewayClient()
            switch (type) {
                case 'ready':
                case 'refresh': {
                    await pushFullState(panel, type === 'ready')
                    if (selectedWorkspacePath) {
                        const detail = await resolveWorkspaceDetail(selectedWorkspacePath, 'file')
                        await panel.webview.postMessage({ type: 'workspaceDetail', detail })
                    }
                    if (selectedProductPath) {
                        const summary = await pingServer().catch(() => null)
                        const preview = await readProductPreview(selectedProductPath, summary?.productRoot)
                        await panel.webview.postMessage({ type: 'productPreview', ...preview })
                    }
                    break
                }
                case 'ensureZones': {
                    const space =
                        msg.space === 'materials' || msg.space === 'workspace' || msg.space === 'product'
                            ? msg.space
                            : undefined
                    const snapshot = await ensureStorageZones(client, undefined, space)
                    onMutatedCallback?.()
                    await pushFullState(panel, false)
                    await panel.webview.postMessage({
                        type: 'notice',
                        text: `已补齐分区空目录（共 ${snapshot.zones.length} 个分区）。`,
                    })
                    break
                }
                case 'mountsDeclare': {
                    const role =
                        msg.role === 'materials' || msg.role === 'workspace' || msg.role === 'product'
                            ? msg.role
                            : activeTab
                    await vscodeApi().commands.executeCommand('unistorage.mounts.declare', { role })
                    break
                }
                case 'mountsRemove': {
                    const id = typeof msg.id === 'string' ? msg.id.trim() : ''
                    if (!id) break
                    await vscodeApi().commands.executeCommand('unistorage.mounts.remove', {
                        id,
                        label: typeof msg.label === 'string' ? msg.label : undefined,
                        absPath: typeof msg.absPath === 'string' ? msg.absPath : undefined,
                    })
                    break
                }
                case 'mountsRevealOs': {
                    const absPath = typeof msg.absPath === 'string' ? msg.absPath.trim() : ''
                    if (!absPath) break
                    try {
                        await fs.stat(absPath)
                        await vscodeApi().commands.executeCommand('revealFileInOS', vscodeApi().Uri.file(absPath))
                    } catch {
                        await panel.webview.postMessage({
                            type: 'notice',
                            text: `本地文件系统不存在该挂载目录: ${absPath}`,
                            isError: true,
                        })
                    }
                    break
                }
                case 'materialsSelectZone': {
                    activeMaterialZone =
                        typeof msg.relPath === 'string' && msg.relPath.trim()
                            ? msg.relPath.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
                            : null
                    break
                }
                case 'materialsRevealOs': {
                    const relPath = typeof msg.relPath === 'string' ? msg.relPath : activeMaterialZone || ''
                    if (relPath) await revealSpaceEntryInOs('materials', relPath)
                    break
                }
                case 'switchDomain': {
                    const domain: StorageWorkbenchDomain =
                        msg.domain === 'views'
                            ? 'views'
                            : msg.domain === 'systemTables'
                              ? 'systemTables'
                              : 'physical'
                    activeDomain = domain
                    if (domain === 'views') {
                        const baseViews = await fetchStorageBaseViews(client)
                        cachedBaseViews = baseViews
                        const targetViewId =
                            typeof msg.baseViewId === 'string' && msg.baseViewId.trim()
                                ? msg.baseViewId.trim()
                                : activeBaseViewId
                        if (baseViews.some((v) => v.id === targetViewId)) {
                            activeBaseViewId = targetViewId
                        } else if (baseViews.length > 0) {
                            activeBaseViewId = baseViews[0]!.id
                        }
                        const res = await queryStorageBaseView(
                            client,
                            { viewId: activeBaseViewId, limit: 500 },
                            cachedFallbackEntries,
                            cachedBaseViews,
                        )
                        await panel.webview.postMessage({
                            type: 'basesState',
                            views: cachedBaseViews,
                            activeViewId: activeBaseViewId,
                            items: res.items,
                            total: res.total,
                        })
                    } else if (domain === 'systemTables') {
                        if (isSystemTableId(msg.tableId)) {
                            activeSystemTableId = msg.tableId
                        }
                        await pushSystemTableState(panel, activeSystemTableId)
                    }
                    registerWorkbenchPage()
                    break
                }
                case 'systemTableQuery': {
                    const nextId = isSystemTableId(msg.tableId) ? msg.tableId : activeSystemTableId
                    activeSystemTableId = nextId
                    registerWorkbenchPage()
                    await pushSystemTableState(panel, nextId)
                    break
                }
                case 'systemTablePatchRow': {
                    const tableId = isSystemTableId(msg.tableId) ? msg.tableId : activeSystemTableId
                    const rowKey = typeof msg.rowKey === 'string' ? msg.rowKey.trim() : ''
                    const field = typeof msg.field === 'string' ? msg.field.trim() : ''
                    if (!rowKey || !field) break
                    const col = cachedSystemTableSnapshot?.columns.find((c) => c.key === field)
                    const patched = await patchSystemTableRow(client, {
                        tableId,
                        rowKey,
                        field,
                        value: msg.value,
                        column: col,
                    })
                    if (host && patched.fallback) throw new Error('系统表未保存，请检查 UniGateway 连接及写入权限')
                    const patchKey = `${tableId}:${rowKey}`
                    const existingPatch = localSystemTablePatches.get(patchKey) || {}
                    existingPatch[field] = msg.value
                    localSystemTablePatches.set(patchKey, existingPatch)
                    if (cachedSystemTableSnapshot && cachedSystemTableSnapshot.tableId === tableId) {
                        const row = cachedSystemTableSnapshot.rows.find((r) => r.rowKey === rowKey)
                        if (row) row.cells[field] = msg.value
                    }
                    await panel.webview.postMessage({
                        type: 'systemTableRowPatched',
                        tableId,
                        rowKey,
                        field,
                        value: msg.value,
                        fallback: patched.fallback,
                    })
                    await panel.webview.postMessage({
                        type: 'notice',
                        text: patched.fallback
                            ? `已更新「${field}」（本地会话暂存，重启服务端后可持久化至 .ustd）`
                            : `已保存系统表字段「${field}」`,
                    })
                    break
                }
                case 'systemTableAddField': {
                    const tableId = isSystemTableId(msg.tableId) ? msg.tableId : activeSystemTableId
                    const label = typeof msg.label === 'string' ? msg.label.trim() : ''
                    if (!label) break
                    const key = normalizeSystemTableAppendKey(
                        typeof msg.key === 'string' && msg.key.trim() ? msg.key.trim() : label,
                    )
                    const rawType = msg.valueType
                    const valueType: SystemTableValueType =
                        rawType === 'tags' || rawType === 'number' || rawType === 'select' || rawType === 'boolean'
                            ? rawType
                            : 'text'
                    const options = Array.isArray(msg.options)
                        ? msg.options.map((o) => String(o).trim()).filter(Boolean)
                        : undefined
                    const existing = localSystemTableExtraCols[tableId]
                    if (!existing.some((c) => c.key === key)) {
                        existing.push({ key, label, readonly: false, valueType, options })
                    }
                    await pushSystemTableState(panel, tableId)
                    await panel.webview.postMessage({
                        type: 'notice',
                        text: `已为系统表追加可编辑列「${label}」(${key})`,
                    })
                    break
                }
                case 'openSystemTableFile': {
                    const tableId = isSystemTableId(msg.tableId) ? msg.tableId : activeSystemTableId
                    await vscodeApi().commands.executeCommand('unistorage.openDbSourceFile', {
                        kind: 'systemTable',
                        tableId,
                    })
                    break
                }
                case 'syncDbFiles': {
                    await vscodeApi().commands.executeCommand('unistorage.syncDbFiles')
                    break
                }
                case 'copyPhysicalId': {
                    const physicalId = typeof msg.physicalId === 'string' ? msg.physicalId.trim() : ''
                    if (!physicalId) break
                    await vscodeApi().env.clipboard.writeText(physicalId)
                    await panel.webview.postMessage({ type: 'notice', text: `已复制唯一标识: ${physicalId}` })
                    break
                }
                case 'selectEntryForInspector': {
                    const rawEntry = (msg.entry && typeof msg.entry === 'object' ? msg.entry : null) as
                        | Partial<StorageEntryRecord>
                        | null
                    if (!rawEntry || !rawEntry.physicalId) break
                    const parsed = parsePhysicalId(rawEntry.physicalId)
                    const space = rawEntry.space || parsed?.space || 'workspace'
                    const relPath = rawEntry.relPath || parsed?.relPath || ''
                    const name = rawEntry.name || path.posix.basename(relPath) || rawEntry.physicalId
                    broadcastEntryToInspector({
                        physicalId: rawEntry.physicalId,
                        space,
                        relPath,
                        name,
                        ext: rawEntry.ext || path.posix.extname(name).toLowerCase(),
                        zoneSlug: rawEntry.zoneSlug,
                        zoneName: rawEntry.zoneName,
                        kind: rawEntry.kind || 'file',
                        sizeBytes: rawEntry.sizeBytes,
                        mtimeMs: rawEntry.mtimeMs,
                        materialId: rawEntry.materialId,
                        materialType: rawEntry.materialType,
                        title: rawEntry.title,
                        year: rawEntry.year,
                        venue: rawEntry.venue,
                        triageStatus: rawEntry.triageStatus,
                        status: rawEntry.status,
                        rating: rawEntry.rating,
                        tags: rawEntry.tags,
                        collections: rawEntry.collections,
                        note: rawEntry.note,
                        properties: rawEntry.properties,
                    })
                    break
                }
                case 'focusBottomInspector': {
                    try {
                        await vscodeApi().commands.executeCommand('unistorage.bottomInspector.focus')
                    } catch {
                        // ignore when panel view cannot be focused in headless test
                    }
                    break
                }
                case 'metaGet': {
                    const physicalId = typeof msg.physicalId === 'string' ? msg.physicalId.trim() : ''
                    if (!physicalId) break
                    const remoteMeta = await getStorageEntryMeta(client, physicalId)
                    const meta = remoteMeta ?? localMetaFallback.get(physicalId) ?? null
                    await panel.webview.postMessage({
                        type: 'entryMeta',
                        physicalId,
                        meta,
                    })
                    break
                }
                case 'metaUpsert': {
                    const physicalId = typeof msg.physicalId === 'string' ? msg.physicalId.trim() : ''
                    if (!physicalId) break
                    const parsed = parsePhysicalId(physicalId)
                    const cleanProps: Record<string, StoragePropertyValue> = {}
                    if (msg.properties && typeof msg.properties === 'object' && !Array.isArray(msg.properties)) {
                        for (const [k, v] of Object.entries(msg.properties as Record<string, unknown>)) {
                            const ck = k.trim()
                            if (!ck) continue
                            if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
                                cleanProps[ck] = v
                            } else if (Array.isArray(v)) {
                                cleanProps[ck] = v.map((x) => String(x)).filter(Boolean)
                            }
                        }
                    }
                    const payload = {
                        physicalId,
                        entryKind: typeof msg.entryKind === 'string' ? msg.entryKind : 'file',
                        note: typeof msg.note === 'string' ? msg.note : undefined,
                        tags: Array.isArray(msg.tags) ? (msg.tags as unknown[]).map((t) => String(t).trim()).filter(Boolean) : undefined,
                        rating: typeof msg.rating === 'number' && Number.isFinite(msg.rating) ? msg.rating : undefined,
                        status: typeof msg.status === 'string' && msg.status.trim() ? msg.status.trim() : undefined,
                        properties: cleanProps,
                    }
                    let saved: StorageEntryMeta
                    try {
                        saved = await upsertStorageEntryMeta(client, payload)
                    } catch (err) {
                        if (host) throw err
                        saved = {
                            physicalId,
                            space: parsed?.space ?? 'workspace',
                            relPath: parsed?.relPath ?? '',
                            entryKind: payload.entryKind,
                            note: payload.note,
                            tags: payload.tags,
                            rating: payload.rating,
                            status: payload.status,
                            properties: cleanProps,
                            updatedAt: Date.now(),
                        }
                    }
                    localMetaFallback.set(physicalId, saved)
                    cachedFallbackEntries = cachedFallbackEntries.map((entry) =>
                        entry.physicalId === physicalId
                            ? {
                                  ...entry,
                                  note: saved.note,
                                  status: saved.status,
                                  triageStatus: saved.status ?? entry.triageStatus,
                                  rating: saved.rating ?? entry.rating,
                                  tags: saved.tags ?? entry.tags,
                                  properties: { ...(saved.properties || {}) },
                              }
                            : entry,
                    )
                    const remoteKeys = await listStorageMetaKeys(client)
                    cachedMetaKeys = Array.from(
                        new Set([
                            ...cachedMetaKeys,
                            ...remoteKeys,
                            ...Object.keys(saved.properties || {}),
                        ]),
                    ).sort()
                    await panel.webview.postMessage({
                        type: 'entryMeta',
                        physicalId,
                        meta: saved,
                    })
                    await panel.webview.postMessage({
                        type: 'metaKeys',
                        keys: cachedMetaKeys,
                    })
                    if (activeDomain === 'views') {
                        const res = await queryStorageBaseView(
                            client,
                            { viewId: activeBaseViewId, limit: 500 },
                            cachedFallbackEntries,
                            cachedBaseViews,
                        )
                        await panel.webview.postMessage({
                            type: 'basesQueryResult',
                            view: res.view,
                            items: res.items,
                            total: res.total,
                        })
                    }
                    if (!msg.silent) {
                        await panel.webview.postMessage({ type: 'notice', text: '属性与注释已保存。' })
                    }
                    break
                }
                case 'metaPatchField': {
                    const physicalId = typeof msg.physicalId === 'string' ? msg.physicalId.trim() : ''
                    const field = typeof msg.field === 'string' ? msg.field.trim() : ''
                    if (!physicalId || !field) break
                    const entryKind = typeof msg.entryKind === 'string' && msg.entryKind.trim() ? msg.entryKind.trim() : 'file'
                    try {
                        const saved = await patchStorageEntryMetaField(
                            client,
                            {
                                physicalId,
                                field,
                                value: msg.value,
                                entryKind,
                            },
                            localMetaFallback.get(physicalId),
                        )
                        localMetaFallback.set(physicalId, saved)
                        cachedFallbackEntries = cachedFallbackEntries.map((entry) =>
                            entry.physicalId === physicalId
                                ? applyMetaFieldPatchToEntry(
                                      {
                                          ...entry,
                                          note: saved.note,
                                          status: saved.status,
                                          triageStatus: saved.status ?? entry.triageStatus,
                                          rating: saved.rating ?? entry.rating,
                                          tags: saved.tags ?? entry.tags,
                                          properties: { ...(entry.properties || {}), ...(saved.properties || {}) },
                                      },
                                      field,
                                      msg.value,
                                  )
                                : entry,
                        )
                        const propKeys = Object.keys(saved.properties || {})
                        if (propKeys.length > 0) {
                            cachedMetaKeys = Array.from(new Set([...cachedMetaKeys, ...propKeys])).sort()
                        }
                        await panel.webview.postMessage({
                            type: 'entryPatched',
                            physicalId,
                            field,
                            meta: saved,
                        })
                        await panel.webview.postMessage({
                            type: 'entryMeta',
                            physicalId,
                            meta: saved,
                        })
                        await panel.webview.postMessage({
                            type: 'metaKeys',
                            keys: cachedMetaKeys,
                        })
                    } catch (err) {
                        await panel.webview.postMessage({
                            type: 'notice',
                            text: `更新字段失败：${gatewayErrorMessage(err)}`,
                            error: true,
                        })
                    }
                    break
                }
                case 'schemaUpsertField': {
                    const rawField =
                        msg.field && typeof msg.field === 'object'
                            ? (msg.field as {
                                  key?: unknown
                                  label?: unknown
                                  valueType?: unknown
                                  options?: unknown
                              })
                            : null
                    const key = typeof rawField?.key === 'string' ? rawField.key.trim() : ''
                    const label = typeof rawField?.label === 'string' ? rawField.label.trim() : ''
                    const valueType = (
                        rawField?.valueType === 'text' ||
                        rawField?.valueType === 'tags' ||
                        rawField?.valueType === 'number' ||
                        rawField?.valueType === 'select'
                            ? rawField.valueType
                            : 'text'
                    ) as StorageFieldValueType
                    const options = Array.isArray(rawField?.options)
                        ? rawField.options.map((o) => String(o || '').trim()).filter(Boolean)
                        : undefined
                    if (!key && !label) break
                    try {
                        const res = await upsertStorageSchemaField(client, {
                            key: key || label,
                            label: label || key,
                            valueType,
                            ...(options && options.length > 0 ? { options } : {}),
                        })
                        localCustomFields.set(res.field.key, res.field)
                        const refreshed = await fetchStorageSchema(client, cachedMetaKeys)
                        cachedSchema = normalizeStorageSchema(
                            {
                                readonlyFields: refreshed.readonlyFields,
                                appendableFields: [
                                    ...refreshed.appendableFields,
                                    ...Array.from(localCustomFields.values()),
                                ],
                                fallback: refreshed.fallback,
                            },
                            cachedMetaKeys,
                        )
                        await panel.webview.postMessage({
                            type: 'storageSchema',
                            schema: cachedSchema,
                            addedFieldKey: res.field.key,
                        })
                        await panel.webview.postMessage({
                            type: 'notice',
                            text: `已追加字段：${res.field.label}`,
                        })
                    } catch (err) {
                        await panel.webview.postMessage({
                            type: 'notice',
                            text: `新增追加字段失败：${gatewayErrorMessage(err)}`,
                            error: true,
                        })
                    }
                    break
                }
                case 'schemaDeleteField': {
                    const key = typeof msg.key === 'string' ? msg.key.trim() : ''
                    if (!key) break
                    try {
                        const res = await deleteStorageSchemaField(client, key)
                        if (res.ok) {
                            localCustomFields.delete(key)
                            cachedSchema = {
                                ...cachedSchema,
                                appendableFields: cachedSchema.appendableFields.filter((f) => f.key !== key),
                            }
                            await panel.webview.postMessage({
                                type: 'storageSchema',
                                schema: cachedSchema,
                            })
                            await panel.webview.postMessage({
                                type: 'notice',
                                text: `已移除自定义字段：${key.replace(/^prop\./, '')}`,
                            })
                        }
                    } catch (err) {
                        await panel.webview.postMessage({
                            type: 'notice',
                            text: `移除字段失败：${gatewayErrorMessage(err)}`,
                            error: true,
                        })
                    }
                    break
                }
                // -------- Logical Views (Bases) Handlers --------
                case 'basesSelectView': {
                    const viewId = typeof msg.viewId === 'string' ? msg.viewId.trim() : ''
                    if (viewId) activeBaseViewId = viewId
                    const res = await queryStorageBaseView(
                        client,
                        { viewId: activeBaseViewId, limit: 500 },
                        cachedFallbackEntries,
                        cachedBaseViews,
                    )
                    await panel.webview.postMessage({
                        type: 'basesQueryResult',
                        view: res.view,
                        items: res.items,
                        total: res.total,
                    })
                    break
                }
                case 'basesQuery': {
                    const view = (msg.view && typeof msg.view === 'object' ? msg.view : undefined) as
                        | StorageBaseView
                        | undefined
                    const viewId = typeof msg.viewId === 'string' ? msg.viewId.trim() : undefined
                    const res = await queryStorageBaseView(
                        client,
                        { viewId, view, limit: 500 },
                        cachedFallbackEntries,
                        cachedBaseViews,
                    )
                    await panel.webview.postMessage({
                        type: 'basesQueryResult',
                        view: res.view,
                        items: res.items,
                        total: res.total,
                    })
                    break
                }
                case 'basesUpsertView': {
                    const rawView = (msg.view && typeof msg.view === 'object' ? msg.view : null) as
                        | StorageBaseView
                        | null
                    if (!rawView || !rawView.name || !rawView.name.trim()) break
                    const effective = getEffectiveBaseForm(rawView)
                    const viewId = rawView.id || `custom:${Date.now().toString(36)}`
                    const viewToSave: StorageBaseView = {
                        ...rawView,
                        kind: 'unistorage.view',
                        version: 1,
                        id: viewId,
                        name: rawView.name.trim(),
                        filePath:
                            rawView.filePath ||
                            (rawView.builtin ? undefined : defaultBaseViewFilePath(viewId)),
                        source: {
                            spaces:
                                Array.isArray(rawView.source?.spaces) && rawView.source.spaces.length > 0
                                    ? rawView.source.spaces
                                    : ['materials', 'workspace', 'product'],
                            zoneSlugs: rawView.source?.zoneSlugs,
                            collectionId: rawView.source?.collectionId,
                        },
                        filterGroup: rawView.filterGroup,
                        layout: effective.type,
                        groupBy: effective.groupBy,
                        sortBy: effective.sortBy,
                        columns: effective.columns,
                        forms: rawView.forms,
                        activeFormId: rawView.activeFormId,
                    }
                    let saved = viewToSave
                    try {
                        saved = await upsertStorageBaseView(client, viewToSave)
                        cachedBaseViews = await fetchStorageBaseViews(client)
                    } catch {
                        // Graceful local update when storage.views.upsert RPC is not yet mounted
                        const idx = cachedBaseViews.findIndex((v) => v.id === saved.id)
                        if (idx >= 0) cachedBaseViews[idx] = saved
                        else cachedBaseViews = [...cachedBaseViews, saved]
                    }
                    activeBaseViewId = saved.id
                    onMutatedCallback?.()
                    const res = await queryStorageBaseView(
                        client,
                        { view: saved, limit: 500 },
                        cachedFallbackEntries,
                        cachedBaseViews,
                    )
                    await panel.webview.postMessage({
                        type: 'basesState',
                        views: cachedBaseViews,
                        activeViewId: activeBaseViewId,
                        items: res.items,
                        total: res.total,
                    })
                    await panel.webview.postMessage({ type: 'notice', text: `已保存视图: ${saved.name}` })
                    break
                }
                case 'basesDeleteView': {
                    const id = typeof msg.id === 'string' ? msg.id.trim() : ''
                    if (!id) break
                    try {
                        await deleteStorageBaseView(client, id)
                        cachedBaseViews = await fetchStorageBaseViews(client)
                    } catch {
                        cachedBaseViews = cachedBaseViews.filter((v) => v.id !== id)
                        if (cachedBaseViews.length === 0) cachedBaseViews = buildDefaultBaseViews()
                    }
                    if (activeBaseViewId === id) {
                        activeBaseViewId = cachedBaseViews[0]?.id || 'builtin:all-files'
                    }
                    onMutatedCallback?.()
                    const res = await queryStorageBaseView(
                        client,
                        { viewId: activeBaseViewId, limit: 500 },
                        cachedFallbackEntries,
                        cachedBaseViews,
                    )
                    await panel.webview.postMessage({
                        type: 'basesState',
                        views: cachedBaseViews,
                        activeViewId: activeBaseViewId,
                        items: res.items,
                        total: res.total,
                    })
                    await panel.webview.postMessage({ type: 'notice', text: '已删除逻辑视图。' })
                    break
                }
                case 'basesOpenEntry': {
                    const entry = (msg.entry && typeof msg.entry === 'object' ? msg.entry : null) as
                        | Partial<StorageEntryRecord>
                        | null
                    if (!entry) break
                    const parsed = entry.physicalId ? parsePhysicalId(entry.physicalId) : null
                    const space = entry.space || parsed?.space
                    const relPath = entry.relPath || parsed?.relPath || ''
                    if (space === 'workspace' && relPath) {
                        if (!parsed?.mountId && (entry.kind === 'map' || /\.(um|olook)$/i.test(relPath))) {
                            const cmds = await vscodeApi().commands.getCommands(true)
                            if (cmds.includes('unimap.openMap')) {
                                await vscodeApi().commands.executeCommand('unimap.openMap', relPath)
                                break
                            }
                        }
                        await openSpaceFileInEditor('workspace', relPath, entry.physicalId)
                    } else if (space === 'product' && relPath) {
                        await openSpaceFileInEditor('product', relPath, entry.physicalId)
                    } else if (space === 'materials') {
                        if (
                            entry.materialId &&
                            (entry.ext === '.pdf' || entry.materialType === 'paper' || entry.materialType === 'pdf')
                        ) {
                            await openMaterialInUniPapers(entry.materialId)
                            break
                        }
                        const absPath = relPath
                            ? await resolveEntryAbsPath('materials', relPath, entry.physicalId)
                            : null
                        if (absPath) {
                            try {
                                const st = await fs.stat(absPath)
                                if (st.isFile()) {
                                    await vscodeApi().commands.executeCommand('vscode.open', vscodeApi().Uri.file(absPath))
                                    break
                                }
                            } catch {
                                // fallback below
                            }
                        }
                        if (entry.materialId) {
                            await openMaterialInUniPapers(entry.materialId)
                        }
                    }
                    break
                }
                case 'basesLocatePhysical': {
                    const parsed = typeof msg.physicalId === 'string' ? parsePhysicalId(msg.physicalId) : null
                    const space =
                        msg.space === 'materials' || msg.space === 'workspace' || msg.space === 'product'
                            ? msg.space
                            : parsed?.space
                    const relPath = (typeof msg.relPath === 'string' && msg.relPath.trim()
                        ? msg.relPath.trim()
                        : parsed?.relPath || ''
                    )
                        .replace(/\\/g, '/')
                        .replace(/^\/+/, '')
                    const materialId = typeof msg.materialId === 'string' ? msg.materialId.trim() : ''
                    if (!space) break

                    if (parsed?.mountId) {
                        activeDomain = 'physical'
                        activeTab = space
                        await pushFullState(panel, false)
                        await revealSpaceEntryInOs(space, relPath, typeof msg.physicalId === 'string' ? msg.physicalId : undefined)
                        break
                    }

                    activeDomain = 'physical'
                    activeTab = space
                    if (space === 'workspace') {
                        const parent = relPath ? path.posix.dirname(relPath) : ''
                        activeWorkspaceDir = parent === '.' ? '' : parent
                        selectedWorkspacePath = relPath || null
                        await pushFullState(panel, false)
                        if (selectedWorkspacePath) {
                            const detail = await resolveWorkspaceDetail(selectedWorkspacePath, 'file')
                            await panel.webview.postMessage({ type: 'workspaceDetail', detail })
                        }
                    } else if (space === 'product') {
                        const parent = relPath ? path.posix.dirname(relPath) : ''
                        activeProductDir = parent === '.' ? '' : parent
                        selectedProductPath = relPath || null
                        await pushFullState(panel, false)
                        if (selectedProductPath) {
                            const summary = await pingServer().catch(() => null)
                            const preview = await readProductPreview(selectedProductPath, summary?.productRoot)
                            await panel.webview.postMessage({ type: 'productPreview', ...preview })
                        }
                    } else {
                        activeMaterialZone = null
                        if (materialId) {
                            selectedItemId = materialId
                        } else if (relPath) {
                            const firstSeg = relPath.split('/')[0] || ''
                            if (firstSeg && firstSeg !== 'item') activeMaterialZone = firstSeg
                        }
                        await pushFullState(panel, false)
                    }
                    break
                }
                case 'switchSpace':
                case 'switchTab': {
                    const tab = msg.space ?? msg.tab
                    if (tab === 'materials' || tab === 'workspace' || tab === 'product') {
                        activeDomain = 'physical'
                        activeTab = tab
                        registerWorkbenchPage()
                        if (tab === 'workspace') {
                            const targetDir = typeof msg.dir === 'string' ? msg.dir : activeWorkspaceDir
                            await pushWorkspaceState(panel, targetDir)
                        } else if (tab === 'product') {
                            const targetDir = typeof msg.relDir === 'string' ? msg.relDir : activeProductDir
                            await pushProductState(panel, targetDir)
                        }
                    }
                    break
                }
                // -------- Workspace Space Handlers --------
                case 'workspaceList': {
                    const dir = typeof msg.dir === 'string' ? msg.dir : ''
                    selectedWorkspacePath = null
                    await pushWorkspaceState(panel, dir)
                    break
                }
                case 'workspaceSelect': {
                    const relPath = typeof msg.relPath === 'string' ? msg.relPath : ''
                    const kind = typeof msg.kind === 'string' ? msg.kind : 'file'
                    selectedWorkspacePath = relPath || null
                    if (relPath) {
                        const detail = await resolveWorkspaceDetail(relPath, kind)
                        await panel.webview.postMessage({ type: 'workspaceDetail', detail })
                        const name = path.posix.basename(relPath)
                        broadcastEntryToInspector({
                            physicalId: buildPhysicalId('workspace', relPath),
                            space: 'workspace',
                            relPath,
                            name,
                            ext: path.posix.extname(name).toLowerCase(),
                            kind,
                            sizeBytes: detail.size,
                            mtimeMs: detail.mtimeMs,
                        })
                    }
                    break
                }
                case 'workspaceNewFolder': {
                    const dir = typeof msg.dir === 'string' ? msg.dir : activeWorkspaceDir
                    const name = typeof msg.name === 'string' ? msg.name.trim() : ''
                    if (!name) break
                    const cleanBase = dir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
                    const targetDir = cleanBase ? `${cleanBase}/${name}` : name
                    await client.vault.ensureFolder({ dir: targetDir })
                    onMutatedCallback?.()
                    await pushWorkspaceState(panel, activeWorkspaceDir)
                    await panel.webview.postMessage({ type: 'notice', text: `已新建文件夹: ${targetDir}` })
                    break
                }
                case 'workspaceRename': {
                    const targetPath = typeof msg.path === 'string' ? msg.path : ''
                    const newName = typeof msg.newName === 'string' ? msg.newName.trim() : ''
                    if (!targetPath || !newName) break
                    const res = await client.vault.renameEntry({ path: targetPath, newName })
                    if (selectedWorkspacePath === targetPath) selectedWorkspacePath = res.to
                    onMutatedCallback?.()
                    await pushWorkspaceState(panel, activeWorkspaceDir)
                    if (selectedWorkspacePath) {
                        const detail = await resolveWorkspaceDetail(selectedWorkspacePath, 'file')
                        await panel.webview.postMessage({ type: 'workspaceDetail', detail })
                    }
                    await panel.webview.postMessage({ type: 'notice', text: `已重命名: ${res.from} -> ${res.to}` })
                    break
                }
                case 'workspaceDelete': {
                    const targetPath = typeof msg.path === 'string' ? msg.path : ''
                    const kind = typeof msg.kind === 'string' ? msg.kind : 'file'
                    if (!targetPath) break
                    const confirmed = await vscodeApi().window.showWarningMessage(
                        `确认永久删除 Workspace ${kind === 'folder' ? '文件夹' : '文件'}「${targetPath}」？`,
                        { modal: true },
                        '确认删除',
                    )
                    if (confirmed !== '确认删除') break
                    if (kind === 'folder') {
                        await client.vault.deleteFolder({ dir: targetPath })
                    } else {
                        try {
                            await client.vault.delete({ file: targetPath })
                        } catch (err) {
                            const summary = await pingServer()
                            const absPath = resolveSpaceAbsPath(summary.vaultRoot, targetPath)
                            if (absPath) {
                                await fs.unlink(absPath)
                            } else {
                                throw err
                            }
                        }
                    }
                    if (selectedWorkspacePath === targetPath) selectedWorkspacePath = null
                    onMutatedCallback?.()
                    await pushWorkspaceState(panel, activeWorkspaceDir)
                    await panel.webview.postMessage({ type: 'workspaceDetail', detail: null })
                    await panel.webview.postMessage({ type: 'notice', text: `已删除: ${targetPath}` })
                    break
                }
                case 'workspaceOpenEditor': {
                    const relPath = typeof msg.relPath === 'string' ? msg.relPath : selectedWorkspacePath || ''
                    if (relPath) await openSpaceFileInEditor('workspace', relPath)
                    break
                }
                case 'workspaceRevealOs': {
                    const relPath = typeof msg.relPath === 'string' ? msg.relPath : selectedWorkspacePath || ''
                    if (relPath) await revealSpaceEntryInOs('workspace', relPath)
                    break
                }
                case 'workspaceBake': {
                    const relPath = typeof msg.relPath === 'string' ? msg.relPath : selectedWorkspacePath || ''
                    const fmt =
                        msg.format === 'html' || msg.format === 'json' || msg.format === 'mermaid'
                            ? msg.format
                            : 'markdown'
                    if (!relPath) break
                    const baked = await bakeWorkspaceFileToProduct(relPath, fmt)
                    selectedProductPath = baked.outRelPath
                    const parentDir = path.posix.dirname(baked.outRelPath)
                    activeProductDir = parentDir === '.' ? '' : parentDir
                    await pushFullState(panel, false)
                    await panel.webview.postMessage({
                        type: 'notice',
                        text: `已固化至 Product 区: ${baked.outRelPath}`,
                    })
                    void vscodeApi().window
                        .showInformationMessage(
                            `UniStorage：已将 ${relPath} 固化至 Product 区 (${baked.outRelPath})`,
                            '在 Product 标签页查看',
                        )
                        .then((choice) => {
                            if (choice === '在 Product 标签页查看') {
                                void openUniStorageWorkbench({ tab: 'product', productFile: baked.outRelPath })
                            }
                        })
                    break
                }
                // -------- Product Space Handlers --------
                case 'productList': {
                    const relDir = typeof msg.relDir === 'string' ? msg.relDir : ''
                    selectedProductPath = null
                    await pushProductState(panel, relDir)
                    break
                }
                case 'productSelect': {
                    const relPath = typeof msg.relPath === 'string' ? msg.relPath : ''
                    const entryType = msg.entryType === 'dir' ? 'dir' : 'file'
                    selectedProductPath = relPath || null
                    if (relPath) {
                        const name = path.posix.basename(relPath)
                        broadcastEntryToInspector({
                            physicalId: buildPhysicalId('product', relPath),
                            space: 'product',
                            relPath,
                            name,
                            ext: path.posix.extname(name).toLowerCase(),
                            kind: entryType === 'dir' ? 'folder' : 'product',
                        })
                    }
                    if (relPath && entryType === 'file') {
                        const summary = await pingServer().catch(() => null)
                        const preview = await readProductPreview(relPath, summary?.productRoot)
                        await panel.webview.postMessage({ type: 'productPreview', ...preview })
                    } else {
                        await panel.webview.postMessage({ type: 'productPreview', relPath: '', absPath: null, isBinary: false, readResult: null })
                    }
                    break
                }
                case 'productOpenEditor': {
                    const relPath = typeof msg.relPath === 'string' ? msg.relPath : selectedProductPath || ''
                    if (relPath) await openSpaceFileInEditor('product', relPath)
                    break
                }
                case 'productRevealOs': {
                    const relPath = typeof msg.relPath === 'string' ? msg.relPath : selectedProductPath || ''
                    if (relPath) await revealSpaceEntryInOs('product', relPath)
                    break
                }
                case 'productCopyPath': {
                    const relPath = typeof msg.relPath === 'string' ? msg.relPath : selectedProductPath || ''
                    if (!relPath) break
                    const summary = await pingServer()
                    const absPath = resolveSpaceAbsPath(summary.productRoot, relPath)
                    const textToCopy = absPath || relPath
                    await vscodeApi().env.clipboard.writeText(textToCopy)
                    await panel.webview.postMessage({ type: 'notice', text: `已复制路径: ${textToCopy}` })
                    break
                }
                case 'productPromote': {
                    const relPath = typeof msg.relPath === 'string' ? msg.relPath : selectedProductPath || ''
                    if (!relPath) break
                    const res = await promoteProductFileToMaterial(relPath)
                    await pushFullState(panel, false)
                    const dedupMsg = res.deduplicated ? '（命中既有去重记录）' : ''
                    await panel.webview.postMessage({
                        type: 'notice',
                        text: `已提升至 Materials 原料库: ${res.item.title}${dedupMsg}`,
                    })
                    break
                }
                // -------- Materials Space Handlers (preserved) --------
                case 'search': {
                    activeSmartCollectionId = null
                    activeFilter = typeof msg.filter === 'string'
                        ? { query: msg.filter }
                        : (msg.filter && typeof msg.filter === 'object' ? msg.filter : {}) as MaterialFilterAst
                    const items = await client.materials.search(buildSearchParams(activeFilter))
                    await panel.webview.postMessage({ type: 'items', items })
                    break
                }
                case 'selectItem': {
                    const id = typeof msg.id === 'string' ? msg.id : ''
                    selectedItemId = id || null
                    const detail = id ? await client.materials.get({ id }) : null
                    await panel.webview.postMessage({ type: 'itemDetail', detail })
                    if (detail) {
                        const rawRel = detail.materialsRelPath || detail.vaultRelPath || `item/${detail.id}`
                        const cleanRel = rawRel.replace(/^[a-z]+:\/\//i, '').replace(/\\/g, '/').replace(/^\/+/, '')
                        const space: StorageSpaceTab = !detail.materialsRelPath && detail.vaultRelPath ? 'workspace' : 'materials'
                        const name = path.posix.basename(cleanRel) || detail.title || detail.id
                        broadcastEntryToInspector({
                            physicalId: buildPhysicalId(space, cleanRel),
                            space,
                            relPath: cleanRel,
                            name,
                            ext: path.posix.extname(name).toLowerCase(),
                            kind: detail.assetType || 'material',
                            mtimeMs: detail.updatedAt || detail.createdAt,
                            materialId: detail.id,
                            materialType: detail.assetType,
                            title: detail.title,
                            year: detail.year,
                            venue: detail.venue,
                            triageStatus: detail.triageStatus,
                            rating: detail.rating,
                            tags: Array.isArray(detail.tags) ? detail.tags.map((t) => t.name || t.slug).filter(Boolean) : [],
                        })
                    }
                    break
                }
                case 'evalSmartCollection': {
                    const id = typeof msg.id === 'string' ? msg.id : ''
                    activeSmartCollectionId = id || null
                    const res = await client.materials.smartCollectionEval({ id })
                    await panel.webview.postMessage({ type: 'items', items: res.items })
                    break
                }
                case 'createCollection': {
                    const name = typeof msg.name === 'string' ? msg.name.trim() : ''
                    if (name) {
                        await client.materials.collectionCreate({ name })
                        onMutatedCallback?.()
                        await pushFullState(panel, false)
                    }
                    break
                }
                case 'createSmartCollection': {
                    const name = typeof msg.name === 'string' ? msg.name.trim() : ''
                    if (name) {
                        const filterAst = (msg.filterAst && typeof msg.filterAst === 'object'
                            ? msg.filterAst
                            : activeFilter) as MaterialFilterAst
                        await client.materials.smartCollectionCreate({
                            name,
                            mode: 'ast',
                            filterAst,
                        })
                        onMutatedCallback?.()
                        await pushFullState(panel, false)
                    }
                    break
                }
                case 'deleteSmartCollection': {
                    const id = typeof msg.id === 'string' ? msg.id : ''
                    if (id) {
                        await client.materials.smartCollectionDelete({ id })
                        if (activeSmartCollectionId === id) {
                            activeSmartCollectionId = null
                            activeNavKey = 'all'
                        }
                        onMutatedCallback?.()
                        await pushFullState(panel, false)
                    }
                    break
                }
                case 'createTag': {
                    const name = typeof msg.name === 'string' ? msg.name.trim() : ''
                    const parentTagId =
                        typeof msg.parentTagId === 'string' && msg.parentTagId.trim()
                            ? msg.parentTagId.trim()
                            : undefined
                    if (name) {
                        const existingTree = await client.materials.tagTree()
                        const flat = flattenTagTree(existingTree)
                        if (parentTagId && wouldCreateTagCycle(flat, `__new__:${name}`, parentTagId)) {
                            await panel.webview.postMessage({
                                type: 'notice',
                                text: 'Tag DAG 检测到环路风险，已阻止创建。',
                                isError: true,
                            })
                            break
                        }
                        await client.materials.tagCreate({ name, parentTagId })
                        onMutatedCallback?.()
                        await pushFullState(panel, false)
                    }
                    break
                }
                case 'updateMeta': {
                    const id = typeof msg.id === 'string' ? msg.id : ''
                    if (!id) break
                    const triage =
                        msg.triageStatus === 'inbox' || msg.triageStatus === 'curated' || msg.triageStatus === 'archived'
                            ? msg.triageStatus
                            : undefined
                    await client.materials.updateMeta({
                        id,
                        title: typeof msg.title === 'string' ? msg.title : undefined,
                        creators: typeof msg.creatorsText === 'string' ? parseCreatorsInput(msg.creatorsText) : undefined,
                        year: typeof msg.year === 'number' && !Number.isNaN(msg.year) ? msg.year : null,
                        venue: typeof msg.venue === 'string' ? msg.venue : null,
                        doi: typeof msg.doi === 'string' ? msg.doi : null,
                        triageStatus: triage,
                        rating: typeof msg.rating === 'number' ? msg.rating : undefined,
                        sourceUrl: typeof msg.sourceUrl === 'string' ? msg.sourceUrl : null,
                    })
                    onMutatedCallback?.()
                    await pushFullState(panel, false)
                    await panel.webview.postMessage({ type: 'notice', text: '元数据已保存。' })
                    break
                }
                case 'assignTag': {
                    const itemId = typeof msg.itemId === 'string' ? msg.itemId : ''
                    const tag = typeof msg.tag === 'string' ? msg.tag.trim() : ''
                    if (itemId && tag) {
                        await client.materials.tagAssign({ itemId, tagIdsOrSlugs: [tag], createIfMissing: true })
                        onMutatedCallback?.()
                        await pushFullState(panel, false)
                    }
                    break
                }
                case 'unassignTag': {
                    const itemId = typeof msg.itemId === 'string' ? msg.itemId : ''
                    const tagSlug = typeof msg.tagSlug === 'string' ? msg.tagSlug : ''
                    if (itemId && tagSlug) {
                        await client.materials.tagUnassign({ itemId, tagIdsOrSlugs: [tagSlug] })
                        onMutatedCallback?.()
                        await pushFullState(panel, false)
                    }
                    break
                }
                case 'addToCollection': {
                    const itemId = typeof msg.itemId === 'string' ? msg.itemId : ''
                    const collectionId = typeof msg.collectionId === 'string' ? msg.collectionId : ''
                    if (itemId && collectionId) {
                        await client.materials.collectionAddItems({ collectionId, itemIds: [itemId] })
                        onMutatedCallback?.()
                        await pushFullState(panel, false)
                    }
                    break
                }
                case 'removeFromCollection': {
                    const itemId = typeof msg.itemId === 'string' ? msg.itemId : ''
                    const collectionId = typeof msg.collectionId === 'string' ? msg.collectionId : ''
                    if (itemId && collectionId) {
                        await client.materials.collectionRemoveItems({ collectionId, itemIds: [itemId] })
                        onMutatedCallback?.()
                        await pushFullState(panel, false)
                    }
                    break
                }
                case 'attachPdf': {
                    const materialId = typeof msg.materialId === 'string' ? msg.materialId : ''
                    if (materialId && (await attachLocalPdfToMaterial(materialId))) {
                        await pushFullState(panel, false)
                        await panel.webview.postMessage({ type: 'notice', text: 'PDF 附件已上传并关联。' })
                    }
                    break
                }
                case 'addAnnotation': {
                    const materialId = typeof msg.materialId === 'string' ? msg.materialId : ''
                    if (materialId) {
                        await client.materials.annotate({
                            materialId,
                            quoteText: typeof msg.quoteText === 'string' ? msg.quoteText : undefined,
                            note: typeof msg.note === 'string' ? msg.note : undefined,
                        })
                        onMutatedCallback?.()
                        await pushFullState(panel, false)
                    }
                    break
                }
                case 'openInUniPapers': {
                    const id = typeof msg.id === 'string' ? msg.id : selectedItemId || ''
                    if (id) await openMaterialInUniPapers(id)
                    break
                }
                case 'exportBibliography': {
                    const itemIds = Array.isArray(msg.itemIds) ? (msg.itemIds as string[]) : undefined
                    const fmt =
                        msg.format === 'csl-json' || msg.format === 'ris' || msg.format === 'markdown'
                            ? msg.format
                            : 'bibtex'
                    const res = await client.materials.exportBibliography({
                        itemIds,
                        format: fmt,
                        writeToProduct: true,
                    })
                    onMutatedCallback?.()
                    await pushFullState(panel, false)
                    const targetMsg = res.outRelPath || res.outPath || '(已生成)'
                    await panel.webview.postMessage({
                        type: 'notice',
                        text: `已导出 ${res.count} 条 (${res.format}) 至 Product 区: ${targetMsg}`,
                    })
                    void vscodeApi().window.showInformationMessage(
                        `UniStorage：已导出 ${res.count} 条参考文献 (${res.format}) 至 ${targetMsg}`,
                    )
                    break
                }
                case 'copyPointerRef': {
                    const id = typeof msg.id === 'string' ? msg.id : selectedItemId || ''
                    const proj = (typeof msg.projection === 'string' ? msg.projection : 'card') as PolymorphicProjection
                    const detail = id ? await client.materials.get({ id }) : null
                    if (detail) {
                        const text = formatPointerRefCopy(detail, proj)
                        await vscodeApi().env.clipboard.writeText(text)
                        await panel.webview.postMessage({
                            type: 'notice',
                            text: `已复制 pointerRef: ${text}`,
                        })
                    }
                    break
                }
                case 'runCommand': {
                    const command = typeof msg.command === 'string' ? msg.command : ''
                    if (command) {
                        await vscodeApi().commands.executeCommand(command)
                    }
                    break
                }
            }
        } catch (err) {
            await panel.webview.postMessage({
                type: 'notice',
                text: gatewayErrorMessage(err),
                isError: true,
            })
        }
    })

    const nonce = crypto.randomBytes(16).toString('hex')
    panel.webview.html = buildWorkbenchHtml(nonce)
}

/** 向后兼容导出：保留 unimaterials.openWorkbench 调用签名 */
async function openMaterialsWorkbench(preset?: WorkbenchFilterPreset): Promise<void> {
    await openUniStorageWorkbench(preset ? { tab: 'materials', preset } : undefined)
}

return {
    openSystemTableInWorkbench,
    setWorkbenchMutationListener,
    getSelectedWorkbenchItemId,
    handleBottomInspectorMetaSaved,
    locateEntryInWorkbench,
    bakeWorkspaceFileToProduct,
    promoteProductFileToMaterial,
    resolveEntryAbsPath,
    openSpaceFileInEditor,
    revealSpaceEntryInOs,
    openMaterialInUniPapers,
    attachLocalPdfToMaterial,
    refreshOpenWorkbench,
    openUniStorageWorkbench,
    openMaterialsWorkbench
}
}

// Historical standalone extension API.
export const {
    openSystemTableInWorkbench,
    setWorkbenchMutationListener,
    getSelectedWorkbenchItemId,
    handleBottomInspectorMetaSaved,
    locateEntryInWorkbench,
    bakeWorkspaceFileToProduct,
    promoteProductFileToMaterial,
    resolveEntryAbsPath,
    openSpaceFileInEditor,
    revealSpaceEntryInOs,
    openMaterialInUniPapers,
    attachLocalPdfToMaterial,
    refreshOpenWorkbench,
    openUniStorageWorkbench,
    openMaterialsWorkbench
} = createStorageWorkbench()
