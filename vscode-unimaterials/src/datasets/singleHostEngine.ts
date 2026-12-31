import * as crypto from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import * as vm from 'node:vm'
import { isDeepStrictEqual } from 'node:util'
import { GatewayClientError, GatewayRemoteClient } from '@uni/gateway-client'
import { SHARED_DATASET_COMMAND_MAP } from '../datasetAliases'
import {
    CATEGORY_CONFIG, DATASET_CATEGORIES, PRIMARY_DB_CATEGORIES, deriveUniqueDatasetName,
    extractDatasetId, isDatasetCategory, newDatasetPayload, type DatasetCategory,
} from './datasetModel'
import { listVisibleDatasets } from './legacyVaultIndex.js'
import { bindDynamicsPanel, type GraphSnapshot } from './dynamicsSession'
import { buildEditorHtml, editorKindOf } from './editorHtml'
import { buildQueryConsoleHtml } from './queryConsoleHtml'
import { TABLE_RENDERER_JS } from './tableRendererBundle'
import {
    createXlsxFromTable,
    formatLiveTableDirective,
    formatTableProtocolUri,
    tableDatasetToSheetMatrix,
} from './xlsxExport'

// Workspace settings may choose an endpoint, never a credential path or token.
// Read the active instance only on demand and re-check after every switch.
export function localOwnerToken(httpBase: string): string | undefined {
    if (!/^http:\/\/(?:127\.0\.0\.1|\[::1\]):[1-9]\d{0,4}$/.test(httpBase)) return
    const dir = process.env.UNI_STATE_DIR?.trim() || join(homedir(), '.union')
    if (!isAbsolute(dir)) return
    const file = join(dir, 'active-server.json')
    try {
        const parent = lstatSync(dir)
        if (!parent.isDirectory() || (process.platform !== 'win32' &&
            (parent.uid !== process.getuid?.() || (parent.mode & 0o022)))) return
        const info = lstatSync(file)
        if (!info.isFile()) return
        const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
        try {
            const stat = fstatSync(fd)
            if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536 || stat.ino !== info.ino ||
                stat.dev !== info.dev || (process.platform !== 'win32' &&
                (stat.uid !== process.getuid?.() || (stat.mode & 0o077)))) return
            const meta = JSON.parse(readFileSync(fd, 'utf8'))
            if (meta?.serverUrl === httpBase && typeof meta.token === 'string' &&
                /^[\x21-\x7e]{1,4096}$/.test(meta.token)) return meta.token
        } finally { closeSync(fd) }
    } catch { /* Missing or invalid registry: keep the ordinary anonymous transport. */ }
}

export interface HostModuleSnapshotLike {
    readonly id: string
    readonly state: string
}

export interface HostCapabilitiesFacade {
    getModule(moduleId: string): HostModuleSnapshotLike | undefined
    discoverModules?(filter?: unknown): readonly HostModuleSnapshotLike[]
    hasCapability?(moduleId: string, cap: string): boolean
}

export interface HostCommandsFacade {
    registerCommand(input: {
        readonly id: string
        readonly ownerModuleId: string
        readonly requiredCapability?: string
        readonly allowDynamicCallers?: boolean
        readonly handler: (...args: unknown[]) => unknown | Promise<unknown>
        readonly fallbackHandler?: (reason: string, ...args: unknown[]) => unknown | Promise<unknown>
    }): { dispose(): void }
    forwardCommand<T = unknown>(
        callerModuleId: string,
        commandId: string,
        args?: readonly unknown[],
        opts?: { readonly allowFallback?: boolean },
    ): Promise<{ readonly ok: boolean; readonly value?: T; readonly targetModuleId?: string; readonly error?: { readonly code?: string; readonly message?: string } }>
}

export interface HostKeybindingContextLike {
    readonly focusTarget: 'editor' | 'terminal' | 'input' | 'textarea' | 'contenteditable' | 'table-cell-editing' | 'table-cell-nav' | 'canvas' | 'other'
    readonly isComposing?: boolean
    readonly panelId?: string
    readonly docKey?: string
}

export interface HostKeyPressLike {
    readonly key: string
    readonly code?: string
    readonly ctrl?: boolean
    readonly meta?: boolean
    readonly alt?: boolean
    readonly shift?: boolean
}

export interface HostKeyResolutionLike {
    readonly handled: boolean
    readonly layer: string
    readonly action?: string
    readonly bindingId?: string
    readonly ownerModuleId?: string
    readonly commandId?: string
    readonly reason: string
}

export interface HostKeybindingsFacade {
    registerKeybinding(input: {
        readonly id: string
        readonly ownerModuleId: string
        readonly key: string
        readonly commandId?: string
        readonly priority?: number
        readonly allowInInput?: boolean
        readonly allowInTableEditing?: boolean
        readonly when?: (ctx: HostKeybindingContextLike) => boolean
        readonly handler: (ctx: HostKeybindingContextLike, press: HostKeyPressLike) => boolean | void | Promise<boolean | void>
    }): { dispose(): void }
    resolveKeyPress(ctx: HostKeybindingContextLike, press: HostKeyPressLike): Promise<HostKeyResolutionLike>
}

export interface HostDocumentsFacade {
    openDocument(input: {
        readonly uri?: string
        readonly fsPath?: string
        readonly scheme?: string
        readonly viewType?: string
        readonly ownerModuleId?: string
        readonly content?: string
        readonly activate?: boolean
    }): { readonly docKey: string; readonly version: number }
    stageDocumentDraft(opts: { readonly moduleId: string; readonly docKey: string; readonly content: string }): unknown
    saveDocument(opts: {
        readonly moduleId: string
        readonly docKey: string
        readonly panelId?: string
        readonly persist: (doc: { readonly docKey: string; readonly content: string; readonly version: number; readonly revision: string }) => Promise<{ readonly revision: string }>
    }): Promise<unknown>
    discardDraft(scope: { readonly workspaceId: string; readonly moduleId: string; readonly docKey: string }): void
}

export interface HostSelectionFacade {
    emitSelection(input: {
        readonly moduleId: string
        readonly docKey?: string
        readonly kind: string
        readonly itemIds: readonly string[]
        readonly primaryId?: string
    }): unknown
}

export interface HostContextBusFacade {
    getActiveWorkspace(): { readonly workspaceId: string; readonly workspaceRoot?: string } | undefined
    subscribeWorkspace?(moduleId: string, fn: (ws: { readonly workspaceId: string }) => void): { dispose(): void }
}

export interface HostSessionBridgeFacade {
    openSession(input: {
        readonly moduleId: string
        readonly workspaceId: string
        readonly serverUrl?: string
    }): {
        readonly sessionId: string
        readonly endpoints?: {
            readonly businessRpc: string | null
            readonly legacyServerUrl: string | null
        }
    }
}

export interface HostWebviewPanelLike {
    readonly active?: boolean
    reveal?(): void
    onDidChangeViewState?(listener: () => unknown): { dispose(): void }
    readonly viewType: string
    title: string
    readonly webview: {
        html: string
        options: { enableScripts?: boolean; localResourceRoots?: readonly unknown[] } & object
        onDidReceiveMessage?: (listener: (msg: unknown) => unknown) => { dispose(): void }
        postMessage?: (msg: unknown) => PromiseLike<boolean> | Promise<boolean>
    }
    onDidDispose: (listener: () => unknown) => { dispose(): void }
    dispose(): void
}

export interface HostWebviewViewLike {
    readonly viewType: string
    readonly webview: {
        html: string
        options: { enableScripts?: boolean } & object
        onDidReceiveMessage?: (listener: (msg: unknown) => unknown) => { dispose(): void }
        postMessage?: (msg: unknown) => PromiseLike<boolean> | Promise<boolean>
    }
    readonly visible?: boolean
    onDidDispose?: (listener: () => unknown) => { dispose(): void }
}

export interface HostUiFacade {
    getModuleMetadata(moduleId: string): {
        readonly registry: {
            readonly moduleId: string
            readonly commands: readonly string[]
            readonly views: readonly string[]
            readonly customEditors: readonly string[]
            readonly languages: readonly string[]
        }
        readonly viewTypes: Readonly<Record<string, 'tree' | 'webview'>>
    }
    openSkeletonPanel(opts: {
        readonly moduleId: string
        readonly viewType: string
        readonly title: string
        readonly html: string
    }): HostWebviewPanelLike
    showNotification(message: string): Promise<void>
    openWithDefaultEditor?(uri: string): Promise<void>
}

export interface HostSubpluginApiLike {
    readonly id: string
    readonly resourceRoot: string
    onDispose(cleanup: () => void | Promise<void>): void
    registerContribution(kind: 'command' | 'view' | 'customEditor' | 'language' | 'event', id: string, handler: (...args: unknown[]) => unknown): void
    hostService<T = unknown>(name: string): T
}

// ---------- Per-Host Storage/Dataset Coordinator ----------

export interface StorageDatasetCoordinator {
    unidataActive: boolean
    unidataJustDisposed: boolean
    readonly unidataHandlers: Map<string, (...args: unknown[]) => unknown>
    readonly syncListeners: Set<() => void>
    isUniDataOwned(capabilities: HostCapabilitiesFacade): boolean
    markUniDataActivating(): void
    markUniDataDisposed(): void
    notify(): void
}

const COORDINATOR_REGISTRY_KEY = Symbol.for('union.storageDataset.coordinatorRegistry')

function getCoordinatorMap(): WeakMap<object, StorageDatasetCoordinator> {
    const g = globalThis as unknown as Record<symbol, WeakMap<object, StorageDatasetCoordinator> | undefined>
    let map = g[COORDINATOR_REGISTRY_KEY]
    if (!map) {
        map = new WeakMap<object, StorageDatasetCoordinator>()
        g[COORDINATOR_REGISTRY_KEY] = map
    }
    return map
}

export function getStorageDatasetCoordinator(capabilities: HostCapabilitiesFacade): StorageDatasetCoordinator {
    const map = getCoordinatorMap()
    let coord = map.get(capabilities as unknown as object)
    if (!coord) {
        const unidataHandlers = new Map<string, (...args: unknown[]) => unknown>()
        const syncListeners = new Set<() => void>()
        coord = {
            unidataActive: false,
            unidataJustDisposed: false,
            unidataHandlers,
            syncListeners,
            isUniDataOwned(caps: HostCapabilitiesFacade): boolean {
                if (this.unidataActive) return true
                const mod = caps.getModule('union.unidata')
                if (this.unidataJustDisposed) {
                    if (mod && mod.state === 'registered') {
                        // Re-enabled after previous disable
                        this.unidataJustDisposed = false
                        return true
                    }
                    return false
                }
                if (mod && mod.state === 'disabled') return false
                return true
            },
            markUniDataActivating(): void {
                this.unidataActive = true
                this.unidataJustDisposed = false
                this.notify()
            },
            markUniDataDisposed(): void {
                this.unidataActive = false
                this.unidataJustDisposed = true
                this.unidataHandlers.clear()
                this.notify()
            },
            notify(): void {
                for (const fn of Array.from(this.syncListeners)) {
                    try {
                        fn()
                    } catch {
                        // keep notifying remaining listeners
                    }
                }
            },
        }
        map.set(capabilities as unknown as object, coord)
    }
    return coord
}

// ---------- Renderer Helper (KaTeX + highlight.js via TABLE_RENDERER_JS) ----------

interface TableRendererApi {
    renderCellFormula(raw: string): string
    renderCellMathHtml(text: string): string
    renderCode(raw: string, language?: string): string
    hasCellMath(text: string): boolean
}

let cachedRenderer: TableRendererApi | null = null

export function getTableRendererApi(): TableRendererApi {
    if (!cachedRenderer) {
        cachedRenderer = vm.runInNewContext(
            `${TABLE_RENDERER_JS}\nUniTableRenderer`,
            {},
            { contextCodeGeneration: { strings: false, wasm: false } },
        ) as TableRendererApi
    }
    return cachedRenderer
}

// ---------- TableDB Session & Controller ----------

export type { DatasetCategory } from './datasetModel'

export interface DatasetReadListApi {
    read?(params: { category: string; id: string; includeTensor?: boolean }): Promise<unknown>
    list(params: { category: string }): Promise<unknown[]>
}

export async function loadDatasetFromApi(
    api: DatasetReadListApi,
    category: DatasetCategory,
    id: string,
    includeTensor = false,
): Promise<Record<string, unknown> | undefined> {
    if (typeof api.read === 'function') {
        try {
            const raw = await api.read({ category, id, ...(includeTensor && { includeTensor: true }) })
            if (raw && typeof raw === 'object') {
                return raw as Record<string, unknown>
            }
            return undefined
        } catch (err) {
            const code =
                err instanceof GatewayClientError
                    ? err.code
                    : typeof (err as { code?: unknown } | null)?.code === 'string'
                        ? (err as { code: string }).code
                        : undefined
            if (code === 'NOT_FOUND') {
                return undefined
            }
            if (code !== 'METHOD_NOT_FOUND') {
                throw err
            }
        }
    }
    const items = await api.list({ category })
    if (!Array.isArray(items)) return undefined
    for (const item of items) {
        if (!item || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        const itemId = String(rec.id ?? (rec.meta as { id?: unknown } | undefined)?.id ?? '')
        if (itemId === id) return rec
    }
    return undefined
}

export interface TableColumnModel {
    id: string
    name: string
    align?: 'center' | 'right'
}

export interface TableCellType {
    kind: 'formula' | 'code'
    language?: string
}

export interface TableRowModel {
    id: string
    cells: Record<string, unknown>
    cellTypes?: Record<string, TableCellType>
    align?: 'center' | 'right'
}

export interface TensorBindingElement {
    rowId: string
    columnId: string
    elementId: string
}

export interface TensorBindingModel {
    tensorId?: string
    revision?: number
    elements: TensorBindingElement[]
}

export interface DatasetVfsBinding {
    readonly resourceId: string
    readonly expectedVaultRoot: string
}

export interface TableSessionRecord {
    readonly serverUrl?: string
    readonly vfs?: DatasetVfsBinding
    vfsHash?: string
    readonly sessionId: string
    readonly category: DatasetCategory
    readonly id: string
    name: string
    readonly uri: string
    readonly docKey: string
    columns: TableColumnModel[]
    rows: TableRowModel[]
    binding: TensorBindingModel | null
    cursor: { rowIndex: number; colIndex: number }
    mode: 'nav' | 'editing'
    editingDraft: string | null
    dirty: boolean
    lastCopiedCellRef: string | null
    panel: HostWebviewPanelLike | null
    readonly disposables: Array<{ dispose(): void }>
    disposed: boolean
    rawPayload: Record<string, unknown>
}

function datasetContent(data: Record<string, unknown>, id: string): Record<string, unknown> {
    const payload: Record<string, unknown> = { ...data, id }
    // Gateway presentation fields and view bindings never belong to the original.
    for (const key of ['filePath', 'tensorBinding', 'vfs', 'vfsHash', 'resourceId', 'expectedVaultRoot', 'expectedHash']) {
        delete payload[key]
    }
    return payload
}

function requireDatasetHash(value: unknown): string {
    if (typeof value !== 'string' || !value.trim()) throw new Error('缺少数据集原件版本，请重新加载')
    return value
}

export function tryGetVscodeApi(): typeof import('vscode') | null {
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return require('vscode') as typeof import('vscode')
    } catch {
        return null
    }
}

export function parseDatasetEditorUri(rawUri: string): { category: DatasetCategory; id: string; name: string } {
    try {
        const parsed = new URL(rawUri)
        const id = parsed.searchParams.get('id') || ''
        const segments = parsed.pathname.split('/').filter(Boolean)
        const rawCat = decodeURIComponent(segments[0] ?? 'tables')
        const validCats: readonly string[] = ['tables', 'graphs', 'excerpts', 'docs', 'code', 'literature', 'web', 'materials', 'mixed']
        const category = (validCats.includes(rawCat) ? rawCat : 'tables') as DatasetCategory
        const rawName = decodeURIComponent(segments.slice(1).join('/') || 'dataset')
        const name = rawName.replace(/\.(?:unidataset|unistorage-dataset)$/, '')
        return { category, id, name }
    } catch {
        return { category: 'tables', id: '', name: 'dataset' }
    }
}

function colLabel(n: number): string {
    let s = ''
    let idx = n
    do {
        s = String.fromCharCode(65 + (idx % 26)) + s
        idx = Math.floor(idx / 26) - 1
    } while (idx >= 0)
    return s
}

function normalizeColumns(raw: unknown): TableColumnModel[] {
    if (!Array.isArray(raw)) return [{ id: 'c1', name: 'A' }]
    const out: TableColumnModel[] = []
    for (let i = 0; i < raw.length; i++) {
        const c = raw[i]
        if (typeof c === 'string') {
            out.push({ id: `c_${i + 1}`, name: c })
        } else if (c && typeof c === 'object') {
            const rec = c as Record<string, unknown>
            const id = typeof rec.id === 'string' && rec.id ? rec.id : (typeof rec.key === 'string' && rec.key ? rec.key : `c_${i + 1}`)
            const name = typeof rec.name === 'string' && rec.name ? rec.name : (typeof rec.title === 'string' && rec.title ? rec.title : colLabel(i))
            const align = rec.align === 'center' || rec.align === 'right' ? rec.align : undefined
            out.push(align ? { id, name, align } : { id, name })
        }
    }
    return out.length > 0 ? out : [{ id: 'c1', name: 'A' }]
}

function normalizeRows(raw: unknown, cols: readonly TableColumnModel[]): TableRowModel[] {
    if (!Array.isArray(raw)) {
        const cells: Record<string, unknown> = {}
        for (const c of cols) cells[c.id] = ''
        return [{ id: 'r1', cells }]
    }
    const out: TableRowModel[] = []
    for (let i = 0; i < raw.length; i++) {
        const r = raw[i]
        if (!r || typeof r !== 'object') continue
        const rec = r as Record<string, unknown>
        const id = typeof rec.id === 'string' && rec.id ? rec.id : `r_${i + 1}`
        const cells: Record<string, unknown> = {}
        if (rec.cells && typeof rec.cells === 'object') {
            for (const [k, v] of Object.entries(rec.cells as Record<string, unknown>)) {
                cells[k] = v
            }
        }
        // Missing cells are deleted references. Only an explicit editor
        // insert may turn one into an existing cell with an empty value.
        let cellTypes: Record<string, TableCellType> | undefined
        if (rec.cellTypes && typeof rec.cellTypes === 'object') {
            const ct: Record<string, TableCellType> = {}
            for (const c of cols) {
                const rawType = (rec.cellTypes as Record<string, unknown>)[c.id]
                if (rawType && typeof rawType === 'object') {
                    const rt = rawType as Record<string, unknown>
                    if (rt.kind === 'code') {
                        ct[c.id] = {
                            kind: 'code',
                            language: typeof rt.language === 'string' && rt.language.trim() ? rt.language.trim() : 'plaintext',
                        }
                    } else if (rt.kind === 'formula') {
                        ct[c.id] = { kind: 'formula' }
                    }
                }
            }
            if (Object.keys(ct).length > 0) cellTypes = ct
        }
        const align = rec.align === 'center' || rec.align === 'right' ? rec.align : undefined
        const row: TableRowModel = { id, cells }
        if (cellTypes) row.cellTypes = cellTypes
        if (align) row.align = align
        out.push(row)
    }
    if (out.length === 0) {
        const cells: Record<string, unknown> = {}
        for (const c of cols) cells[c.id] = ''
        out.push({ id: 'r1', cells })
    }
    return out
}

export class DatasetRuntimeController {
    readonly #api: HostSubpluginApiLike
    readonly #shortId: 'unistorage' | 'unidata'
    readonly #ui: HostUiFacade
    readonly #bus: HostContextBusFacade
    readonly #selection: HostSelectionFacade
    readonly #keybindings: HostKeybindingsFacade
    readonly #documents: HostDocumentsFacade
    readonly #sessionBridge: HostSessionBridgeFacade | null
    readonly #sessions = new Map<string, TableSessionRecord>()
    readonly #dynamics = new Map<string, ReturnType<typeof bindDynamicsPanel> & {
        id: string; binding: DatasetVfsBinding; endpoint: string
    }>()
    readonly #vfsReads = new WeakMap<TableSessionRecord, Promise<Record<string, unknown>>>()
    readonly #vfsSaving = new WeakSet<TableSessionRecord>()
    readonly #clients = new Map<string, GatewayRemoteClient>()
    readonly #keybindingDisposables: Array<{ dispose(): void }> = []
    #keybindingsRegistered = false
    #activeSessionId: string | null = null
    #seq = 0
    #disposed = false

    constructor(options: {
        readonly api: HostSubpluginApiLike
        readonly shortId: 'unistorage' | 'unidata'
    }) {
        this.#api = options.api
        this.#shortId = options.shortId
        this.#ui = options.api.hostService<HostUiFacade>('union.vscodeUi')
        this.#bus = options.api.hostService<HostContextBusFacade>('union.contextBus')
        this.#selection = options.api.hostService<HostSelectionFacade>('union.selection')
        this.#keybindings = options.api.hostService<HostKeybindingsFacade>('union.keybindings')
        this.#documents = options.api.hostService<HostDocumentsFacade>('union.documents')
        try {
            this.#sessionBridge = options.api.hostService<HostSessionBridgeFacade>('union.sessionBridge')
        } catch {
            this.#sessionBridge = null
        }

        this.ensureKeybindingsRegistered()
    }

    ensureKeybindingsRegistered(): boolean {
        if (this.#disposed || this.#keybindingsRegistered) return this.#keybindingsRegistered
        const caps = this.#api.hostService<HostCapabilitiesFacade>('union.capabilities')
        const mod = caps.getModule(this.#api.id)
        if (!mod || mod.state !== 'active') return false
        const swaps: Array<{ id: string; key: string; axis: 'row' | 'col'; delta: -1 | 1 }> = [
            { id: `${this.#shortId}.table.swapColLeft`, key: 'shift+arrowleft', axis: 'col', delta: -1 },
            { id: `${this.#shortId}.table.swapColRight`, key: 'shift+arrowright', axis: 'col', delta: 1 },
            { id: `${this.#shortId}.table.swapRowUp`, key: 'shift+arrowup', axis: 'row', delta: -1 },
            { id: `${this.#shortId}.table.swapRowDown`, key: 'shift+arrowdown', axis: 'row', delta: 1 },
        ]
        for (const spec of swaps) {
            const handle = this.#keybindings.registerKeybinding({
                id: spec.id,
                ownerModuleId: this.#api.id,
                key: spec.key,
                priority: 50,
                allowInInput: false,
                allowInTableEditing: false,
                when: (ctx) => ctx.focusTarget === 'table-cell-nav' && Boolean(this.#findSessionByDocKey(ctx.docKey)),
                handler: (ctx) => {
                    const session = this.#findSessionByDocKey(ctx.docKey)
                    if (!session || session.mode !== 'nav') return false
                    return this.#swapAxis(session, spec.axis, spec.delta)
                },
            })
            this.#keybindingDisposables.push(handle)
        }
        this.#keybindingsRegistered = true
        return true
    }

    #findSessionByDocKey(docKey?: string): TableSessionRecord | undefined {
        if (docKey) {
            for (const s of this.#sessions.values()) {
                if (!s.disposed && s.docKey === docKey) return s
            }
        }
        return this.#activeSessionId ? this.#sessions.get(this.#activeSessionId) : undefined
    }

    resolveServerUrl(explicitUrl?: string): string {
        if (typeof explicitUrl === 'string' && explicitUrl.trim() && explicitUrl.trim() !== 'auto') {
            return explicitUrl.trim()
        }
        const vscodeApi = tryGetVscodeApi()
        if (vscodeApi?.workspace?.getConfiguration) {
            const sections = this.#shortId === 'unistorage'
                ? ['unistorage', 'unimaterials', 'unimap']
                : ['unidataset', 'unimap']
            for (const sec of sections) {
                const val = (vscodeApi.workspace.getConfiguration(sec).get<string>('serverUrl') ?? '').trim()
                if (val && val !== 'auto') return val
            }
        }
        if (this.#sessionBridge) {
            const wsId = this.#bus.getActiveWorkspace()?.workspaceId || 'empty-window'
            const snap = this.#sessionBridge.openSession({ moduleId: this.#shortId, workspaceId: wsId })
            const ep = snap.endpoints?.businessRpc || snap.endpoints?.legacyServerUrl
            if (ep && ep !== 'auto') return ep
        }
        return 'auto'
    }

    getGatewayClient(explicitUrl?: string): GatewayRemoteClient {
        const serverUrl = this.resolveServerUrl(explicitUrl)
        let client = this.#clients.get(serverUrl)
        if (!client) {
            client = new GatewayRemoteClient({
                serverUrl, localOwnerToken,
                client: `union-${this.#shortId}-${crypto.randomUUID().slice(0, 8)}`,
            })
            this.#clients.set(serverUrl, client)
        }
        return client
    }

    /** Shared command path for the owner and its compatibility aliases. */
    async editorCommand(commandId: string, raw?: unknown) {
        const meta = { commandId, moduleId: this.#shortId, canonicalId: this.#api.id }
        const reject = (reason: string) => ({ ...meta, ok: false, reason })
        const opts = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
        const action = commandId.split('.').at(-1)
        const create = action === 'createDatasetItem' || action === 'newDataset'
        const rename = action === 'renameDatasetItem'
        const window = tryGetVscodeApi()?.window
        const active = this.getActiveSession()
        if (action === 'saveDatasetItem' || action === 'reloadDatasetItem') {
            const simulation = [...this.#dynamics.values()].find(item => item.panel.active)
            if (simulation) {
                if (action === 'saveDatasetItem') await simulation.panel.webview.postMessage?.({type:'request-save'})
                else await simulation.refresh()
                return { ...meta, ok:true }
            }
            if (!active?.panel || active.panel.active === false) return reject('NO_ACTIVE_SESSION')
            // The in-progress input lives in the webview until it posts a save.
            // Writing the host cache here would overwrite that input.
            if (action === 'saveDatasetItem') {
                const posted = await active.panel.webview.postMessage?.({ type: 'request-save' })
                return posted ? { ...meta, ok: true, posted } : reject('EDITOR_UNAVAILABLE')
            }
            if (active.dirty) {
                await active.panel.webview.postMessage?.({ type: 'external-change', kind: 'changed' })
                return reject('UNSAVED_CHANGES')
            }
            const data = await this.loadFromGateway(active.sessionId, active.serverUrl)
            const posted = await active.panel.webview.postMessage?.({ type: 'external-change', kind: 'changed', data })
            return posted ? { ...meta, ok: true, data } : reject('EDITOR_UNAVAILABLE')
        }
        const byFocus = rename && !opts.id ? active : null
        if (byFocus?.vfs) return reject('USE_LOGICAL_RENAME')
        let category = isDatasetCategory(opts.category) ? opts.category : byFocus?.category
        if (opts.category && !category) return reject('INVALID_CATEGORY')
        let id = typeof opts.id === 'string' ? opts.id.trim() : byFocus?.id
        let name = typeof opts.name === 'string' ? opts.name.trim() : byFocus?.name
        const serverUrl = typeof opts.serverUrl === 'string' ? opts.serverUrl : byFocus?.serverUrl
        const client = this.getGatewayClient(serverUrl)
        if (!id && !create) {
            if (!window?.showQuickPick) return reject('NO_DATASET_SELECTED')
            const items = []
            for (const group of category ? [category] : DATASET_CATEGORIES) {
                for (const item of await listVisibleDatasets(client.dataset, group)) {
                    const key = extractDatasetId(item)
                    if (key) items.push({ id: key, category: group,
                        label: String(item.name || item.title || key), description: group + '/' + key })
                }
            }
            if (!items.length) {
                void window.showInformationMessage('当前工作区还没有数据集，请先新建。')
                return reject('EMPTY_DATASET_LIST')
            }
            const picked = await window.showQuickPick(items, { placeHolder: '选择数据集' })
            if (!picked) return reject('CANCELLED')
            category = picked.category
            id = picked.id
            name = picked.label
        }
        if (create && !category && !id && !name) {
            if (!window?.showQuickPick) return reject('NO_DATASET_SELECTED')
            const picked = await window.showQuickPick(PRIMARY_DB_CATEGORIES.map(category =>
                ({ category, label: CATEGORY_CONFIG[category].label })), { placeHolder: '选择数据库分类' })
            if (!picked) return reject('CANCELLED')
            category = picked.category
        }
        category ??= 'tables'
        id ||= crypto.randomUUID()
        if (create || rename) {
            const desired = (rename ? typeof opts.newName === 'string' ? opts.newName : undefined : name)
                ?? await window?.showInputBox?.({ prompt: rename ? '数据集新名称' : '新建数据集名称', value: name })
            if (!desired?.trim()) return reject('CANCELLED')
            if (/[/\\:\x00]/.test(desired)) return reject('INVALID_NAME')
            const sessions = [...this.#sessions.values()].filter(session => session.id === id &&
                session.category === category && this.resolveServerUrl(session.serverUrl) === this.resolveServerUrl(serverUrl))
            if (sessions.some(session => session.dirty)) return reject('UNSAVED_CHANGES')
            const current = await loadDatasetFromApi(client.dataset, category, id)
            if (current && create) return reject('DATASET_EXISTS')
            if (!current && rename) return reject('DATASET_NOT_FOUND')
            const taken = new Set<string>()
            for (const item of await listVisibleDatasets(client.dataset, category)) {
                if (extractDatasetId(item) !== id) taken.add(String(item.name || item.title || ''))
            }
            name = deriveUniqueDatasetName(desired.trim(), taken)
            const data = current ? { ...current, id, name, updatedAt: Date.now() } : newDatasetPayload(category, id, name)
            await client.dataset.save({ category, id, data })
            if (rename) {
                for (const session of sessions) {
                    if (!session.panel || session.disposed || session.vfs) continue
                    session.name = name
                    session.panel.title = name + ' (' + category + ')'
                    await session.panel.webview.postMessage?.({ type: 'external-change', kind: 'changed',
                        ...(session.dirty ? {} : { data }) })
                }
                return { ...meta, ok: true, category, id, name }
            }
        }
        const session = await this.openSession({ category, id, name, serverUrl, autoLoad: opts.autoLoad !== false })
        return { ...meta, ok: true, sessionId: session.sessionId, snapshot: this.getSnapshot(session.sessionId) }
    }

    async openCustomEditor(input: {
        readonly uri: string
        readonly fsPath?: string
        readonly webviewPanel: HostWebviewPanelLike
        readonly serverUrl?: string
        readonly autoLoad?: boolean
    }): Promise<TableSessionRecord> {
        const parsed = parseDatasetEditorUri(input.uri)
        const session = await this.openSession({
            category: parsed.category,
            id: parsed.id,
            name: parsed.name,
            uri: input.uri,
            fsPath: input.fsPath,
            panel: input.webviewPanel,
            serverUrl: input.serverUrl,
            autoLoad: input.autoLoad ?? true,
        })
        return session
    }

    async openSession(input: {
        readonly category?: DatasetCategory
        readonly id: string
        readonly name?: string
        readonly vfs?: DatasetVfsBinding
        readonly uri?: string
        readonly fsPath?: string
        readonly panel?: HostWebviewPanelLike
        readonly serverUrl?: string
        readonly autoLoad?: boolean
    }): Promise<TableSessionRecord> {
        if (this.#disposed) {
            throw new Error(`Module ${this.#shortId} controller is disposed`)
        }
        const category: DatasetCategory = input.category ?? 'tables'
        const id = input.id
        let vfs: DatasetVfsBinding | undefined
        if (input.vfs !== undefined) {
            if ((category !== 'tables' && category !== 'graphs') || !id.trim() ||
                !input.vfs?.resourceId?.trim() || !input.vfs.expectedVaultRoot?.trim()) {
                throw new Error('数据集原件绑定无效')
            }
            vfs = Object.freeze({ resourceId: input.vfs.resourceId, expectedVaultRoot: input.vfs.expectedVaultRoot })
        }
        const name = input.name || id
        const scheme = this.#shortId === 'unistorage' ? 'unistorage-dataset' : 'unidataset'
        const ext = this.#shortId === 'unistorage' ? 'unistorage-dataset' : 'unidataset'
        // Drafts follow the original across aliases. Keep the vault path out of the URI.
        const scope = vfs && crypto.createHash('sha256').update(JSON.stringify(vfs)).digest('hex')
        const uri = scope
            ? `${scheme}:/${category}/${encodeURIComponent(id)}.${ext}?id=${encodeURIComponent(id)}&vfs=${scope}`
            : input.uri || `${scheme}:/${category}/${encodeURIComponent(name)}.${ext}?id=${encodeURIComponent(id)}`
        const viewType = `${this.#shortId === 'unistorage' ? 'unistorage' : 'unidataset'}.dataset-editor`

        const docSnap = this.#documents.openDocument({
            uri,
            fsPath: vfs ? undefined : input.fsPath,
            scheme,
            viewType,
            ownerModuleId: this.#api.id,
            activate: true,
        })

        const sessionId = `${this.#shortId}:${category}:${id}:${++this.#seq}`
        const panel = input.panel ?? this.#ui.openSkeletonPanel({
            moduleId: this.#shortId,
            viewType,
            title: `${name} (${category})`,
            html: '',
        })

        const session: TableSessionRecord = {
            serverUrl: input.serverUrl,
            vfs,
            sessionId,
            category,
            id,
            name,
            uri,
            docKey: docSnap.docKey,
            columns: [{ id: 'c1', name: 'A' }],
            rows: [{ id: 'r1', cells: { c1: '' } }],
            binding: null,
            cursor: { rowIndex: 0, colIndex: 0 },
            mode: 'nav',
            editingDraft: null,
            dirty: false,
            lastCopiedCellRef: null,
            panel,
            disposables: [],
            disposed: false,
            rawPayload: { id, name },
        }

        this.#attachPanel(session, panel, input.serverUrl)
        this.#sessions.set(sessionId, session)
        this.#activeSessionId = sessionId

        if (input.autoLoad) {
            try {
                await this.loadFromGateway(sessionId, input.serverUrl)
            } catch (error) {
                this.#cleanupSession(session, true)
                throw error
            }
        }
        return session
    }

    #attachPanel(session: TableSessionRecord, panel: HostWebviewPanelLike, serverUrl?: string): void {
        panel.webview.options = { enableScripts: true }
        if (panel.onDidChangeViewState) {
            session.disposables.push(panel.onDidChangeViewState(() => {
                if (session.disposed) return
                if (panel.active) this.#activeSessionId = session.sessionId
                else if (this.#activeSessionId === session.sessionId) this.#activeSessionId = null
            }))
        }
        if (panel.webview.onDidReceiveMessage) {
            const sub = panel.webview.onDidReceiveMessage((rawMsg) => {
                if (!rawMsg || typeof rawMsg !== 'object') return
                const msg = rawMsg as Record<string, unknown>
                switch (String(msg.type)) {
                    case 'ready':
                        return this.#handleWebviewReady(session, serverUrl)
                    case 'dirty':
                        session.dirty = msg.value === true
                        if (session.dirty) {
                            this.#documents.stageDocumentDraft({
                                moduleId: this.#api.id,
                                docKey: session.docKey,
                                content: JSON.stringify(this.#buildPayload(session)),
                            })
                        }
                        break
                    case 'save':
                        return this.#handleWebviewSave(session, msg, serverUrl)
                    case 'reload':
                        return this.#handleWebviewReady(session, serverUrl, true)
                    case 'open-dynamics':
                        if (session.category === 'graphs') return this.openDynamics(session)
                        break
                    case 'copy-cell-ref':
                        void this.copyCellRef(session.sessionId, String(msg.rowId ?? ''), String(msg.colId ?? ''))
                        break
                    case 'copy-live-ref':
                        if (session.vfs) void this.#copyLiveRef(session.id, session.name)
                        else void this.#copyLiveRef(String(msg.id || session.id), String(msg.name || session.name))
                        break
                    case 'export-xlsx': {
                        const dataObj = msg.data && typeof msg.data === 'object'
                            ? (msg.data as Record<string, unknown>)
                            : this.#buildPayload(session)
                        const { sheetName, rows } = tableDatasetToSheetMatrix(dataObj, session.name || session.id)
                        createXlsxFromTable(sheetName, rows)
                        break
                    }
                    default:
                        break
                }
            })
            session.disposables.push(sub)
        }

        const disposeSub = panel.onDidDispose(() => {
            this.#cleanupSession(session, false)
        })
        session.disposables.push(disposeSub)

        const categoryLabels: Record<string, string> = {
            tables: 'TableDB (多维结构化数据表)',
            graphs: 'GraphDB (有向箭图与动力学网络)',
            literature: 'PaperVault (文献论文)',
            excerpts: 'Excerpts (摘录与片段)',
        }
        panel.webview.html = buildEditorHtml(
            editorKindOf(session.category),
            session.category,
            categoryLabels[session.category] || session.category,
            crypto.randomBytes(16).toString('hex'),
        )
    }

    async #handleWebviewReady(session: TableSessionRecord, serverUrl?: string, reload = false): Promise<void> {
        if (session.vfs && session.dirty && !reload) return
        try {
            // Ready may race autoLoad, or arrive after another editor saved. Only an
            // explicit reload should replace the snapshot backing this editor.
            const data = session.vfs && session.vfsHash && !reload
                ? session.rawPayload : await this.loadFromGateway(session.sessionId, serverUrl)
            await session.panel?.webview.postMessage?.({
                type: 'init',
                category: session.category,
                id: session.id,
                readonlyLegacy: false,
                autoSync: true,
                autoSyncDelayMs: 500,
                data,
            })
        } catch (err) {
            if (session.vfs && reload) {
                await session.panel?.webview.postMessage?.({ type: 'external-change', kind: 'changed',
                    error: err instanceof Error ? err.message : String(err) })
                return
            }
            await session.panel?.webview.postMessage?.({
                type: 'init',
                category: session.category,
                id: session.id,
                readonlyLegacy: false,
                autoSync: true,
                autoSyncDelayMs: 500,
                data: null,
                error: err instanceof Error ? err.message : String(err),
            })
        }
    }

    async #handleWebviewSave(
        session: TableSessionRecord,
        msg: Record<string, unknown>,
        serverUrl?: string,
    ): Promise<void> {
        const data = msg.data && typeof msg.data === 'object' ? (msg.data as Record<string, unknown>) : null
        const seq = typeof msg.seq === 'number' ? msg.seq : 0
        const auto = msg.auto === true
        if (!data) {
            await session.panel?.webview.postMessage?.({ type: 'save-result', ok: false, error: '非法载荷', seq, auto })
            return
        }
        if (typeof msg.name === 'string' && msg.name.trim()) {
            session.name = msg.name.trim()
        }
        if (session.category === 'tables') {
            session.columns = normalizeColumns(data.columns)
            session.rows = normalizeRows(data.rows, session.columns)
        }
        session.rawPayload = { ...(session.vfs ? datasetContent(data, session.id) : data), id: session.id, name: session.name }
        if (session.vfs) session.dirty = true
        try {
            await this.saveToGateway(session.sessionId, serverUrl)
            await session.panel?.webview.postMessage?.({
                type: 'save-result',
                ok: true,
                savedAt: Date.now(),
                seq,
                auto,
            })
        } catch (err) {
            await session.panel?.webview.postMessage?.({
                type: 'save-result',
                ok: false,
                error: err instanceof Error ? err.message : String(err),
                seq,
                auto,
            })
        }
    }

    async #copyLiveRef(id: string, name?: string): Promise<string> {
        const directive = formatLiveTableDirective(id, name)
        const vscodeApi = tryGetVscodeApi()
        if (vscodeApi?.env?.clipboard) {
            await vscodeApi.env.clipboard.writeText(directive)
        }
        return directive
    }

    async loadFromGateway(sessionId: string, serverUrl?: string): Promise<Record<string, unknown>> {
        const session = this.#requireSession(sessionId)
        if (!session.vfs) return this.#readSession(session, serverUrl)
        const pending = this.#vfsReads.get(session)
        if (pending) return pending
        if (this.#vfsSaving.has(session)) throw new Error('正在保存数据集，请稍后再加载')
        session.vfsHash = undefined
        const read = this.#readSession(session, serverUrl)
        this.#vfsReads.set(session, read)
        try {
            return await read
        } finally {
            this.#vfsReads.delete(session)
        }
    }

    async #readSession(session: TableSessionRecord, serverUrl?: string): Promise<Record<string, unknown>> {
        const client = this.getGatewayClient(session.vfs ? session.serverUrl : serverUrl ?? session.serverUrl)
        const { category, id } = session
        const includeTensor = category === 'tables'
        let loaded: Record<string, unknown> | undefined
        let hash: string | undefined
        if (session.vfs) {
            const result = await client.call<{ data: Record<string, unknown>; hash: string }>(
                'storage.vfs', 'readDataset', { ...session.vfs, category, id, includeTensor })
            hash = requireDatasetHash(result?.hash)
            loaded = result.data
            if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded) ||
                (extractDatasetId(loaded) && extractDatasetId(loaded) !== id)) {
                throw new Error('数据集原件内容或 ID 不匹配')
            }
        } else {
            loaded = await loadDatasetFromApi(client.dataset as DatasetReadListApi, category, id, includeTensor)
        }
        const payload: Record<string, unknown> = loaded
            ? session.vfs ? datasetContent(loaded, id) : { ...loaded }
            : { id, name: session.name }
        if (session.category === 'tables') {
            session.binding = (loaded?.tensorBinding as TensorBindingModel | undefined) ?? null
            delete payload.tensorBinding
            session.columns = normalizeColumns(payload.columns)
            session.rows = normalizeRows(payload.rows, session.columns)
        }
        if (typeof payload.name === 'string' && payload.name.trim()) {
            session.name = payload.name.trim()
        }
        session.rawPayload = payload
        if (session.vfs) session.vfsHash = hash
        session.dirty = false
        session.cursor = {
            rowIndex: Math.min(session.cursor.rowIndex, Math.max(0, session.rows.length - 1)),
            colIndex: Math.min(session.cursor.colIndex, Math.max(0, session.columns.length - 1)),
        }
        return payload
    }

    #buildPayload(session: TableSessionRecord): Record<string, unknown> {
        if (session.category !== 'tables') {
            return { ...session.rawPayload, id: session.id, name: session.name, updatedAt: Date.now() }
        }
        return {
            ...session.rawPayload,
            id: session.id,
            name: session.name,
            columns: session.columns.map((c, idx) => ({
                id: c.id,
                name: c.name || colLabel(idx),
                ...(c.align ? { align: c.align } : {}),
            })),
            rows: session.rows.map((r) => ({
                id: r.id,
                cells: { ...r.cells },
                ...(r.cellTypes && Object.keys(r.cellTypes).length > 0 ? { cellTypes: { ...r.cellTypes } } : {}),
                ...(r.align ? { align: r.align } : {}),
            })),
            updatedAt: Date.now(),
        }
    }

    async saveToGateway(sessionId: string, serverUrl?: string): Promise<{
        readonly ok: boolean
        readonly binding: TensorBindingModel | null
        readonly payload: Record<string, unknown>
    }> {
        const session = this.#requireSession(sessionId)
        if (session.mode === 'editing') {
            this.#commitEditingDraft(session)
        }
        const payload = this.#buildPayload(session)
        const client = this.getGatewayClient(session.vfs ? session.serverUrl : serverUrl ?? session.serverUrl)
        if (session.vfs) {
            const expectedHash = requireDatasetHash(session.vfsHash)
            if (this.#vfsSaving.has(session)) throw new Error('正在保存此数据集')
            this.#vfsSaving.add(session)
            try {
                const { category, id } = session
                const result = await client.call<{ hash: string; tensorBinding?: TensorBindingModel }>(
                    'storage.vfs', 'saveDataset', {
                        ...session.vfs, category, id, includeTensor: category === 'tables',
                        data: payload, expectedHash,
                    })
                session.vfsHash = undefined
                session.vfsHash = requireDatasetHash(result?.hash)
                if (category === 'tables') session.binding = result.tensorBinding ?? null
            } finally {
                this.#vfsSaving.delete(session)
            }
        } else if (session.category === 'tables') {
            const res = await client.call<{ tensorBinding?: TensorBindingModel }>('dataset', 'save', {
                category: session.category,
                id: session.id,
                data: payload,
                includeTensor: true,
            })
            session.binding = res?.tensorBinding ?? null
        } else {
            await client.dataset.save({ category: session.category, id: session.id, data: payload })
        }
        session.dirty = false
        session.rawPayload = payload
        if (session.category === 'graphs') {
            for (const item of this.#dynamics.values()) {
                if (item.id === session.id && this.#matchesGraph(session, item.binding, item.endpoint)) {
                    void item.refresh()
                }
            }
        }
        await this.#documents.saveDocument({
            moduleId: this.#api.id,
            docKey: session.docKey,
            persist: async () => ({ revision: String(session.binding?.revision ?? Date.now()) }),
        })
        return { ok: true, binding: session.binding, payload }
    }

    async reopenSession(sessionId: string, options?: { readonly serverUrl?: string; readonly panel?: HostWebviewPanelLike }): Promise<TableSessionRecord> {
        const old = this.#requireSession(sessionId)
        const { category, id, name, uri, docKey } = old
        old.panel?.dispose()
        this.#cleanupSession(old, false)
        const viewType = `${this.#shortId === 'unistorage' ? 'unistorage' : 'unidataset'}.dataset-editor`
        const panel = options?.panel ?? this.#ui.openSkeletonPanel({
            moduleId: this.#shortId,
            viewType,
            title: `${name} (${category})`,
            html: '',
        })
        const next: TableSessionRecord = {
            serverUrl: old.vfs ? old.serverUrl : options?.serverUrl ?? old.serverUrl,
            vfs: old.vfs,
            sessionId: `${this.#shortId}:${category}:${id}:${++this.#seq}`,
            category,
            id,
            name,
            uri,
            docKey,
            columns: [{ id: 'c1', name: 'A' }],
            rows: [{ id: 'r1', cells: { c1: '' } }],
            binding: null,
            cursor: { rowIndex: 0, colIndex: 0 },
            mode: 'nav',
            editingDraft: null,
            dirty: false,
            lastCopiedCellRef: null,
            panel,
            disposables: [],
            disposed: false,
            rawPayload: { id, name },
        }
        this.#attachPanel(next, panel, next.serverUrl)
        this.#sessions.set(next.sessionId, next)
        this.#activeSessionId = next.sessionId
        try {
            await this.loadFromGateway(next.sessionId, next.serverUrl)
        } catch (error) {
            this.#cleanupSession(next, true)
            throw error
        }
        return next
    }

    async dispatchKey(
        sessionId: string,
        press: HostKeyPressLike & { readonly isComposing?: boolean; readonly inputText?: string },
    ): Promise<{
        readonly resolution: HostKeyResolutionLike
        readonly snapshot: ReturnType<DatasetRuntimeController['getSnapshot']>
    }> {
        this.ensureKeybindingsRegistered()
        const session = this.#requireSession(sessionId)
        const ctx: HostKeybindingContextLike = {
            focusTarget: session.mode === 'editing' ? 'table-cell-editing' : 'table-cell-nav',
            isComposing: press.isComposing === true,
            docKey: session.docKey,
        }
        const resolution = await this.#keybindings.resolveKeyPress(ctx, press)

        if (press.isComposing) {
            return { resolution, snapshot: this.getSnapshot(sessionId) }
        }

        if (session.mode === 'editing') {
            if (resolution.action === 'table.commitCellAndExit') {
                this.#commitEditingDraft(session)
                const insertAt = press.shift ? session.cursor.rowIndex : session.cursor.rowIndex + 1
                this.#insertRow(session, insertAt)
                session.cursor = { rowIndex: insertAt, colIndex: session.cursor.colIndex }
            } else if (resolution.action === 'table.commitCellAndNext' || resolution.action === 'table.commitCellAndPrev') {
                this.#commitEditingDraft(session)
                const insertAt = press.shift ? session.cursor.colIndex : session.cursor.colIndex + 1
                this.#insertColumn(session, insertAt)
                session.cursor = { rowIndex: session.cursor.rowIndex, colIndex: insertAt }
            } else if (resolution.action === 'table.discardCellAndExit') {
                session.editingDraft = null
                session.mode = 'nav'
            } else if (!resolution.handled) {
                // Typing or in-cell text selection preserved inside cell without shortcut hijack
                if (typeof press.inputText === 'string') {
                    session.editingDraft = press.inputText
                    session.dirty = true
                } else if (press.key.length === 1 && !press.ctrl && !press.meta && !press.alt) {
                    session.editingDraft = (session.editingDraft ?? '') + press.key
                    session.dirty = true
                }
            }
            return { resolution, snapshot: this.getSnapshot(sessionId) }
        }

        // Navigation / browsing mode
        const keyLower = press.key.toLowerCase()
        if (keyLower === 'tab') {
            const insertAt = press.shift ? session.cursor.colIndex : session.cursor.colIndex + 1
            this.#insertColumn(session, insertAt)
            session.cursor = { rowIndex: session.cursor.rowIndex, colIndex: insertAt }
        } else if (keyLower === 'enter') {
            const insertAt = press.shift ? session.cursor.rowIndex : session.cursor.rowIndex + 1
            this.#insertRow(session, insertAt)
            session.cursor = { rowIndex: insertAt, colIndex: session.cursor.colIndex }
        } else if (resolution.action === 'table.enterCellEdit') {
            const row = session.rows[session.cursor.rowIndex]
            const col = session.columns[session.cursor.colIndex]
            session.editingDraft = row && col ? String(row.cells[col.id] ?? '') : ''
            session.mode = 'editing'
        } else if (resolution.action === 'table.moveUp') {
            session.cursor = { rowIndex: Math.max(0, session.cursor.rowIndex - 1), colIndex: session.cursor.colIndex }
        } else if (resolution.action === 'table.moveDown') {
            session.cursor = { rowIndex: Math.min(session.rows.length - 1, session.cursor.rowIndex + 1), colIndex: session.cursor.colIndex }
        } else if (resolution.action === 'table.moveLeft') {
            session.cursor = { rowIndex: session.cursor.rowIndex, colIndex: Math.max(0, session.cursor.colIndex - 1) }
        } else if (resolution.action === 'table.moveRight') {
            session.cursor = { rowIndex: session.cursor.rowIndex, colIndex: Math.min(session.columns.length - 1, session.cursor.colIndex + 1) }
        }

        return { resolution, snapshot: this.getSnapshot(sessionId) }
    }

    #commitEditingDraft(session: TableSessionRecord): void {
        const row = session.rows[session.cursor.rowIndex]
        const col = session.columns[session.cursor.colIndex]
        if (row && col && session.editingDraft !== null) {
            if (String(row.cells[col.id] ?? '') !== session.editingDraft) {
                row.cells[col.id] = session.editingDraft
                session.dirty = true
            }
        }
        session.editingDraft = null
        session.mode = 'nav'
    }

    #insertRow(session: TableSessionRecord, at: number): TableRowModel {
        const idx = Math.max(0, Math.min(session.rows.length, at))
        const cells: Record<string, unknown> = {}
        for (const c of session.columns) cells[c.id] = ''
        const row: TableRowModel = { id: `r_${crypto.randomUUID().slice(0, 8)}`, cells }
        session.rows.splice(idx, 0, row)
        session.dirty = true
        return row
    }

    #insertColumn(session: TableSessionRecord, at: number): TableColumnModel {
        const idx = Math.max(0, Math.min(session.columns.length, at))
        const col: TableColumnModel = { id: `c_${crypto.randomUUID().slice(0, 8)}`, name: colLabel(idx) }
        session.columns.splice(idx, 0, col)
        for (const r of session.rows) r.cells[col.id] = ''
        session.dirty = true
        return col
    }

    #swapAxis(session: TableSessionRecord, axis: 'row' | 'col', delta: -1 | 1): boolean {
        if (axis === 'col') {
            const idx = session.cursor.colIndex
            const next = idx + delta
            if (next < 0 || next >= session.columns.length) return false
            const tmp = session.columns[idx]!
            session.columns[idx] = session.columns[next]!
            session.columns[next] = tmp
            session.cursor = { rowIndex: session.cursor.rowIndex, colIndex: next }
            session.dirty = true
            return true
        }
        const idx = session.cursor.rowIndex
        const next = idx + delta
        if (next < 0 || next >= session.rows.length) return false
        const tmp = session.rows[idx]!
        session.rows[idx] = session.rows[next]!
        session.rows[next] = tmp
        session.cursor = { rowIndex: next, colIndex: session.cursor.colIndex }
        session.dirty = true
        return true
    }

    setCursor(sessionId: string, rowIndex: number, colIndex: number): void {
        const session = this.#requireSession(sessionId)
        session.cursor = {
            rowIndex: Math.max(0, Math.min(session.rows.length - 1, rowIndex)),
            colIndex: Math.max(0, Math.min(session.columns.length - 1, colIndex)),
        }
    }

    setCellValue(sessionId: string, rowId: string, colId: string, value: unknown): void {
        const session = this.#requireSession(sessionId)
        const row = session.rows.find((r) => r.id === rowId)
        if (!row) throw new Error(`Unknown row: ${rowId}`)
        row.cells[colId] = value
        session.dirty = true
    }

    setCellType(
        sessionId: string,
        rowId: string,
        colId: string,
        kind: 'text' | 'formula' | 'code',
        language?: string,
    ): void {
        const session = this.#requireSession(sessionId)
        const row = session.rows.find((r) => r.id === rowId)
        if (!row) throw new Error(`Unknown row: ${rowId}`)
        if (kind === 'text') {
            if (row.cellTypes) {
                delete row.cellTypes[colId]
                if (Object.keys(row.cellTypes).length === 0) delete row.cellTypes
            }
        } else {
            if (!row.cellTypes) row.cellTypes = {}
            row.cellTypes[colId] = kind === 'code'
                ? { kind: 'code', language: language?.trim() || 'plaintext' }
                : { kind: 'formula' }
        }
        session.dirty = true
    }

    renderCell(sessionId: string, rowId: string, colId: string): {
        readonly kind: 'text' | 'formula' | 'code'
        readonly language: string | null
        readonly source: string
        readonly html: string
    } {
        const session = this.#requireSession(sessionId)
        const row = session.rows.find((r) => r.id === rowId)
        if (!row) throw new Error(`Unknown row: ${rowId}`)
        const raw = row.cells[colId]
        const source = raw == null ? '' : (typeof raw === 'object' ? JSON.stringify(raw) : String(raw))
        const ct = row.cellTypes?.[colId]
        const renderer = getTableRendererApi()
        if (ct?.kind === 'code') {
            const lang = ct.language || 'plaintext'
            return {
                kind: 'code',
                language: lang,
                source,
                html: renderer.renderCode(source, lang),
            }
        }
        if (ct?.kind === 'formula') {
            return {
                kind: 'formula',
                language: null,
                source,
                html: renderer.renderCellFormula(source),
            }
        }
        return {
            kind: 'text',
            language: null,
            source,
            html: renderer.hasCellMath(source) ? renderer.renderCellMathHtml(source) : '',
        }
    }

    async copyCellRef(sessionId: string, rowId: string, colId: string): Promise<{
        readonly ok: boolean
        readonly uri?: string
        readonly elementId?: string | null
        readonly revision?: number | null
        readonly reason?: string
    }> {
        const session = this.#requireSession(sessionId)
        if (session.category !== 'tables' || !session.id) {
            return { ok: false, reason: 'NOT_A_TABLE' }
        }
        const element = session.binding?.elements.find((el) => el.rowId === rowId && el.columnId === colId)
        if (session.binding !== undefined && session.binding !== null && !element) {
            return { ok: false, reason: 'UNSAVED_OR_INVALID_CELL' }
        }
        const uri = `unidataset://tables/${encodeURIComponent(session.id)}#cell=${encodeURIComponent(rowId)}:${encodeURIComponent(colId)}${element ? `&element=${encodeURIComponent(element.elementId)}` : ''}`
        session.lastCopiedCellRef = uri
        this.#selection.emitSelection({
            moduleId: this.#api.id,
            docKey: session.docKey,
            kind: 'table-cell',
            itemIds: [element?.elementId ?? `${rowId}:${colId}`],
            primaryId: element?.elementId,
        })
        const vscodeApi = tryGetVscodeApi()
        if (vscodeApi?.env?.clipboard) {
            try {
                await vscodeApi.env.clipboard.writeText(uri)
            } catch {
                // ignore clipboard error in headless test hosts
            }
        }
        return {
            ok: true,
            uri,
            elementId: element?.elementId ?? null,
            revision: session.binding?.revision ?? null,
        }
    }

    getSnapshot(sessionId: string) {
        const s = this.#requireSession(sessionId)
        return {
            sessionId: s.sessionId,
            moduleId: this.#shortId,
            category: s.category,
            id: s.id,
            name: s.name,
            uri: s.uri,
            docKey: s.docKey,
            mode: s.mode,
            editingDraft: s.editingDraft,
            dirty: s.dirty,
            cursor: { ...s.cursor },
            columns: s.columns.map((c) => ({ ...c })),
            rows: s.rows.map((r) => ({
                id: r.id,
                cells: { ...r.cells },
                ...(r.cellTypes ? { cellTypes: { ...r.cellTypes } } : {}),
                ...(r.align ? { align: r.align } : {}),
            })),
            binding: s.binding ? { revision: s.binding.revision, elements: [...s.binding.elements] } : null,
            lastCopiedCellRef: s.lastCopiedCellRef,
            disposed: s.disposed,
        }
    }

    isOriginalSession(sessionId: string): boolean {
        const session = this.#sessions.get(sessionId)
        return !!session && !session.disposed && !session.vfs
    }

    getActiveSession(): TableSessionRecord | null {
        return this.#activeSessionId ? this.#sessions.get(this.#activeSessionId) ?? null : null
    }

    #matchesGraph(session: TableSessionRecord, binding: DatasetVfsBinding, endpoint: string) {
        if (session.vfs && (session.vfs.expectedVaultRoot !== binding.expectedVaultRoot ||
            session.vfs.resourceId !== binding.resourceId)) return false
        return this.getGatewayClient(session.serverUrl).currentServerUrl === endpoint
    }

    #publishDynamics(id: string, binding: DatasetVfsBinding, endpoint: string, before: GraphSnapshot, saved: GraphSnapshot) {
        for (const session of this.#sessions.values()) {
            if (session.disposed || session.category !== 'graphs' || session.id !== id ||
                !this.#matchesGraph(session, binding, endpoint)) continue
            const unchanged = session.vfs ? session.vfsHash === before.hash
                : isDeepStrictEqual(datasetContent(session.rawPayload, id), before.data)
            const canRefresh = unchanged && !session.dirty && !this.#vfsSaving.has(session) && !this.#vfsReads.has(session)
            if (canRefresh) {
                session.rawPayload = saved.data
                if (session.vfs) session.vfsHash = saved.hash
            }
            void session.panel?.webview.postMessage?.({ type:'external-change', kind:'changed',
                ...(canRefresh ? { data:saved.data } : {}) })
        }
    }

    async openDynamics(input: {
        category?: DatasetCategory; id?: string; name?: string; serverUrl?: string; vfs?: DatasetVfsBinding
    } = {}) {
        const reject = (reason: string, message?: string) => {
            if (message) void this.#ui.showNotification(message)
            return { ok: false, reason }
        }
        if (this.#disposed || (input.category && input.category !== 'graphs')) return reject('NOT_GRAPH')
        const active = this.getActiveSession()
        const options = !input.id && active?.category === 'graphs' && active.panel?.active !== false ? active : input
        const client = this.getGatewayClient(options.serverUrl)
        let id = options.id?.trim()
        let name = options.name
        if (options.vfs && (!id || !options.vfs.expectedVaultRoot?.trim() || !options.vfs.resourceId?.trim())) {
            return reject('INVALID_GRAPH_BINDING')
        }
        if (!id) {
            const window = tryGetVscodeApi()?.window
            if (!window?.showQuickPick) return reject('NO_GRAPH_SELECTED')
            const graphs = await listVisibleDatasets(client.dataset, 'graphs').catch(() => undefined)
            if (!graphs) return reject('OPEN_FAILED', '无法读取图谱列表，请检查资料库连接。')
            const items = graphs.map(item => {
                const key = extractDatasetId(item)
                return { label: String(item.name || key), description: key, id: key }
            }).filter(item => item.id && !item.id.startsWith('_system_'))
            if (!items.length) return reject('EMPTY_GRAPH_LIST', '请先在 GraphDB 新建图谱。')
            const choice = await window.showQuickPick(items, { placeHolder: '选择要进行动力学模拟的图谱' })
            if (!choice) return reject('CANCELLED')
            id = choice.id
            name = choice.label
        }
        if (id.startsWith('_system_')) return reject('NOT_GRAPH')
        try {
            // Even an original-list launch must use the same pointer and revision
            // checks as a logical entry. No fallback to an unchecked dataset.save.
            let binding = options.vfs
            if (!binding) {
                const { vaultRoot } = await client.server.info()
                const pointer = await client.pointer.resolvePointer({ idOrAlias: 'unidataset://graphs/' + id })
                if (!vaultRoot || !pointer?.id) return reject('MISSING_ORIGINAL', '找不到图谱原件，请刷新列表后重试。')
                binding = { expectedVaultRoot: vaultRoot, resourceId: pointer.id }
            }
            if (this.#disposed) return reject('DISPOSED')
            const endpoint = client.currentServerUrl
            const target = { expectedVaultRoot: binding.expectedVaultRoot, resourceId: binding.resourceId }
            const key = JSON.stringify([endpoint, target, id])
            const existing = this.#dynamics.get(key)
            if (existing) {
                existing.panel.reveal?.()
                return { ok: true }
            }
            if ([...this.#sessions.values()].some(s => s.category === 'graphs' && s.id === id &&
                s.dirty && this.#matchesGraph(s, target, endpoint))) {
                return reject('UNSAVED_CHANGES', '图谱有未保存的更改，请保存后再打开动力学模拟。')
            }
            const config = tryGetVscodeApi()?.workspace?.getConfiguration(this.#shortId === 'unistorage' ? 'unistorage' : 'unidataset')
            const sync = { autoSync: config?.get<boolean>('autoSync') !== false,
                autoSyncDelayMs: config?.get<number>('autoSyncDelayMs') ?? 500 }
            const panel = this.#ui.openSkeletonPanel({
                moduleId: this.#shortId, viewType: `${this.#shortId}.dynamics`,
                title: `动力学模拟 · ${name || id}`, html: '',
            })
            const graphId = id
            const session = bindDynamicsPanel(panel, client, graphId, target, sync, datasetContent,
                (before, saved) => this.#publishDynamics(graphId, target, endpoint, before, saved),
                () => this.#dynamics.delete(key))
            this.#dynamics.set(key, { ...session, id, binding: target, endpoint })
            return { ok: true }
        } catch (err) {
            return reject('OPEN_FAILED', '无法打开动力学模拟。' + (err instanceof Error ? err.message : '请检查资料库连接。'))
        }
    }

    openQueryConsole(): HostWebviewPanelLike {
        return this.#ui.openSkeletonPanel({
            moduleId: this.#shortId,
            viewType: `${this.#shortId}.queryConsole`,
            title: `${this.#shortId === 'unistorage' ? 'UniStorage' : 'UniData'} 查询控制台`,
            html: buildQueryConsoleHtml(crypto.randomBytes(16).toString('hex')),
        })
    }

    #requireSession(sessionId: string): TableSessionRecord {
        const session = this.#sessions.get(sessionId)
        if (!session || session.disposed) {
            throw new Error(`Dataset session not found or disposed: ${sessionId}`)
        }
        return session
    }

    #cleanupSession(session: TableSessionRecord, disposePanel: boolean): void {
        if (session.disposed) return
        session.disposed = true
        for (const d of session.disposables.splice(0).reverse()) {
            try {
                d.dispose()
            } catch {
                // ignore
            }
        }
        if (disposePanel) {
            try {
                session.panel?.dispose()
            } catch {
                // ignore
            }
        }
        this.#sessions.delete(session.sessionId)
        if (this.#activeSessionId === session.sessionId) {
            this.#activeSessionId = null
        }
    }

    dispose(): void {
        if (this.#disposed) return
        this.#disposed = true
        for (const item of this.#dynamics.values()) item.panel.dispose()
        this.#dynamics.clear()
        for (const s of [...this.#sessions.values()]) {
            this.#cleanupSession(s, true)
        }
        for (const kb of this.#keybindingDisposables.splice(0).reverse()) {
            try {
                kb.dispose()
            } catch {
                // ignore
            }
        }
        for (const client of this.#clients.values()) {
            try {
                client.dispose()
            } catch {
                // ignore
            }
        }
        this.#clients.clear()
    }
}

export { SHARED_DATASET_COMMAND_MAP, formatTableProtocolUri, formatLiveTableDirective }
