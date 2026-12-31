import { createMapFileSystem } from './unimapVaultFs.js'
import { createLogicalTree } from './unimapLogicalTree.js'
import { createMapTree, mapTreeCommands } from './unimapVault.js'
import { mapActions, UniMapEditors } from './unimapEditors.js'
import { createHash, randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { GatewayClientError, GatewayRemoteClient } from '@uni/gateway-client'
import type { SubpluginApi } from '@uni/subplugin-sdk'
import {
  createMindMapDocument,
  createMindMapNode,
  isMindMapDocument,
  parseUmFile,
  serializeUmFile,
  type MindMapDocument,
  type MindMapNode,
} from '../../../packages/unimap-engine/dist/index.js'
import { parsePointerUri } from '../../../packages/unidataset/dist/pointer/index.js'
import {
  getTableRendererApi,
  tryGetVscodeApi,
  type TableCellType,
  type TableColumnModel,
  type TableRowModel,
  type TensorBindingModel,
} from '../../../vscode-unimaterials/src/datasets/singleHostEngine'
import {
  DEFAULT_SHARED_COMPONENTS,
  roundtripTypeEntry,
  validateSharedTypeEntry,
  type SharedTypeInstance,
  type SharedTypeSchema,
} from '../../../vscode-unidit/src/types/sharedTypeModel'
import {
  formatPointerInspectMarkdown,
  normalizePointerInput,
} from '../../../vscode-unimap/src/pointerInspect'
import { renderSharedTypeEditorHtml } from '../../../vscode-unimap/src/sharedTypeEditorView'
import type {
  ManifestModuleRegistryEntry,
  VscodeDisposable,
  VscodeWebviewPanelLike,
  VscodeWebviewViewLike,
} from '../host/types.js'
import { prepareRecompile } from './typeCompilation.js'
import type { CompileDraft, TypeDraftPayload, TypeSessionEvent } from '../services/typeEditorService.js'
import {
  FrontendServiceError,
  type CommandForwardResult,
  type CommandRegistrationInput,
  type DisposableHandle,
  type DocumentSnapshot,
  type DraftRecord,
  type ModuleRuntimeSnapshot,
  type SelectionInput,
  type SharedTypeSaveReceipt,
  type TypeCatalogSnapshot,
  type TypeSchema,
} from '../services/types.js'

export const moduleId = 'unimap'
export const canonicalId = 'union.unimap'
export const SHARED_TYPE_PANEL_COMMAND = 'union.sharedTypePanel.openOrFocus'
export const SHARED_TYPE_EDITOR_VIEW_TYPE = 'unimap.sharedTypeEditor'
export const DEFAULT_UMT_RELATIVE_PATH = 'UniMap/node-types.umt'

interface VscodeUiHostFacade {
  readonly extensionPath: string
  getModuleMetadata(moduleId: string): {
    readonly registry: ManifestModuleRegistryEntry
    readonly viewTypes: Readonly<Record<string, 'tree' | 'webview'>>
  }
  openSkeletonPanel(opts: {
    readonly moduleId: string
    readonly viewType: string
    readonly title: string
    readonly html: string
  }): VscodeWebviewPanelLike
  showNotification(message: string): Promise<void>
  openWithDefaultEditor?(uri: string): Promise<void>
  getMapView?(): { viewId: string; scope: string } | undefined
  setMapView?(value?: { viewId: string; scope: string }): PromiseLike<void>
  bindMapDrop?(drop: (source: unknown, target?: unknown) => Promise<unknown>): VscodeDisposable
  bindMapFileSystem?(provider: import('vscode').FileSystemProvider): VscodeDisposable | undefined
  refreshTreeView?(viewId: string): void
  selectedTreeItem?(viewId: string): unknown
}

interface ContextBusFacade {
  getActiveWorkspace(): { readonly workspaceId: string; readonly workspaceRoot: string } | undefined
  getActiveDocument(): DocumentSnapshot | undefined
  subscribeWorkspace(moduleId: string, fn: (ws: { readonly workspaceId: string }) => void): DisposableHandle
  subscribeDocument(
    moduleId: string,
    fn: (evt: { readonly event: string; readonly document: DocumentSnapshot; readonly activeEpoch: number }) => void,
  ): DisposableHandle
}

interface SelectionFacade {
  emitSelection(input: SelectionInput): unknown
}

interface CapabilitiesFacade {
  getModule(moduleId: string): ModuleRuntimeSnapshot | undefined
}

interface CommandsFacade {
  registerCommand(input: CommandRegistrationInput): DisposableHandle
  forwardCommand<T = unknown>(
    callerModuleId: string,
    commandId: string,
    args?: readonly unknown[],
    opts?: { readonly allowFallback?: boolean },
  ): Promise<CommandForwardResult<T>>
}

interface TypeEditorFacade {
  openOrRefresh(opts?: {
    readonly typeId?: string
    readonly panelId?: string
    readonly preferFallback?: boolean
  }): Promise<TypeCatalogSnapshot>
  selectType(typeId: string, panelId?: string): void
  stageDraft(input: {
    readonly typeId: string
    readonly entry: TypeSchema
    readonly version: number
    readonly revision?: string
  }): DraftRecord<TypeDraftPayload>
  generations(): Record<string, number>
  listDrafts(): Array<TypeDraftPayload & { draftVersion: number }>
  getDraft(typeId: string): DraftRecord<TypeDraftPayload> | undefined
  saveType(input: {
    readonly compile?: CompileDraft
    readonly submission?: { version: number; entry: TypeSchema; revision?: string }
    readonly typeId: string
    readonly panelId?: string
    readonly retry?: boolean
    readonly preferFallback?: boolean
  }): Promise<SharedTypeSaveReceipt>
  discardDraft(typeId: string): boolean
  subscribe(moduleId: string, fn: (evt: TypeSessionEvent) => void): DisposableHandle
}

interface DocumentsFacade {
  openDocument(input: {
    readonly uri?: string
    readonly fsPath?: string
    readonly scheme?: string
    readonly viewType?: string
    readonly ownerModuleId?: string
    readonly content?: string
    readonly activate?: boolean
  }): DocumentSnapshot
  getDocument(docKeyOrInput: string | { readonly uri?: string; readonly fsPath?: string }): DocumentSnapshot | undefined
  stageDocumentDraft(opts: { readonly moduleId: string; readonly docKey: string; readonly content: string }): {
    readonly docVersion: number
    readonly draftVersion: number
  }
  saveDocument(opts: {
    readonly moduleId: string
    readonly docKey: string
    readonly panelId?: string
    readonly persist: (doc: {
      readonly docKey: string
      readonly content: string
      readonly version: number
      readonly revision: string
    }) => Promise<{ readonly revision: string }>
  }): Promise<{ readonly ok: boolean; readonly revision?: string; readonly error?: string; readonly draftPreserved: boolean }>
  recoverDraft<T = unknown>(scope: {
    readonly workspaceId: string
    readonly docKey: string
    readonly moduleId: string
    readonly kind?: string
  }): DraftRecord<T> | undefined
  discardDraft(scope: {
    readonly workspaceId: string
    readonly docKey: string
    readonly moduleId: string
    readonly kind?: string
  }): boolean
  listRecoverableDrafts(filter?: {
    readonly workspaceId?: string
    readonly moduleId?: string
    readonly docKey?: string
  }): readonly DraftRecord[]
  requestPreview(opts: {
    readonly moduleId: string
    readonly docKey: string
    readonly panelId?: string
    readonly requireSameFocus?: boolean
    readonly requireActiveDocument?: boolean
    readonly render: (
      signal: AbortSignal,
      doc: { readonly docKey: string; readonly uri: string; readonly content: string; readonly version: number },
    ) => Promise<{ readonly html: string; readonly summary?: string }>
  }): Promise<
    | { readonly ok: true; readonly preview: unknown; readonly requestId: string }
    | { readonly ok: false; readonly stale: boolean; readonly reason: string; readonly message: string; readonly requestId: string }
  >
}

interface SessionBridgeFacade {
  openSession(input: { readonly moduleId: string; readonly workspaceId: string; readonly serverUrl?: string }): {
    readonly endpoints?: {
      readonly businessRpc: string | null
      readonly legacyServerUrl: string | null
    }
  }
}

interface ParsedCellPointer {
  readonly raw: string
  readonly baseUri: string
  readonly datasetId: string
  readonly rowId: string
  readonly columnId: string
  readonly elementId?: string
  readonly mode: 'live' | 'frozen'
  readonly pinnedRevision?: number
}

interface MountedCellState {
  readonly docId: string
  readonly nodeId: string
  readonly pointerUri: string
  readonly datasetId: string
  readonly rowId: string
  readonly columnId: string
  readonly elementId: string
  readonly mode: 'live' | 'frozen'
  readonly pinnedRevision?: number
  sourceRevision: number
  status: 'resolved' | 'frozen-pinned' | 'MISSING_SOURCE' | 'UNISTORAGE_DISABLED'
  stale: boolean
  warning?: string
  cachedValue: string
  cachedCellType?: TableCellType
  renderedHtml: string
}

interface WritebackPreviewState {
  readonly operationId: string
  readonly idempotencyKey?: string
  readonly docId: string
  readonly nodeId: string
  readonly docKey: string
  readonly workspaceId: string
  readonly datasetId: string
  readonly rowId: string
  readonly columnId: string
  readonly elementId: string
  readonly baseRevision: number
  readonly currentValue: string
  readonly proposedValue: string
  readonly createdAt: number
}

interface CommittedWritebackReceipt {
  readonly operationId: string
  readonly idempotencyKey?: string
  readonly newRevision: number
  readonly value: string
  readonly committedAt: number
}

interface DatasetPayloadLike {
  readonly id: string
  readonly name?: string
  readonly columns: TableColumnModel[]
  readonly rows: TableRowModel[]
  readonly tensorBinding?: TensorBindingModel | null
}

function parseCellPointerUri(rawInput: string): ParsedCellPointer | null {
  if (typeof rawInput !== 'string') return null
  const trimmed = rawInput.trim()
  if (!trimmed || /[\s\x00-\x1f\x7f]/.test(trimmed)) return null

  let mode: 'live' | 'frozen' = 'live'
  let pinnedRevision: number | undefined
  let withoutRev = trimmed

  const revMatch = /@rev:(live|[1-9]\d*)$/i.exec(trimmed)
  if (revMatch) {
    withoutRev = trimmed.slice(0, revMatch.index)
    if (revMatch[1].toLowerCase() === 'live') {
      mode = 'live'
    } else {
      const revNum = Number(revMatch[1])
      if (!Number.isSafeInteger(revNum) || revNum < 1) return null
      mode = 'frozen'
      pinnedRevision = revNum
    }
  } else if (trimmed.includes('@rev:')) {
    return null
  }

  let baseUri = withoutRev
  let elementId: string | undefined
  const elementMarker = '&element='
  const elementIdx = withoutRev.indexOf(elementMarker)
  if (elementIdx >= 0) {
    baseUri = withoutRev.slice(0, elementIdx)
    const encodedEl = withoutRev.slice(elementIdx + elementMarker.length)
    if (!encodedEl || encodedEl.includes('&')) return null
    try {
      elementId = decodeURIComponent(encodedEl)
    } catch {
      return null
    }
    if (!elementId.trim() || elementId.includes('\0')) return null
  }

  const parsed = parsePointerUri(baseUri)
  if (!parsed || parsed.kind !== 'table_cell' || !parsed.containerId.trim() || !parsed.fragment) {
    return null
  }
  const cellPrefix = 'cell='
  if (!parsed.fragment.startsWith(cellPrefix)) return null
  const cellBody = parsed.fragment.slice(cellPrefix.length)
  const parts = cellBody.split(':')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null
  let rowId: string
  let columnId: string
  try {
    rowId = decodeURIComponent(parts[0])
    columnId = decodeURIComponent(parts[1])
  } catch {
    return null
  }
  if (!rowId.trim() || !columnId.trim()) return null

  return {
    raw: trimmed,
    baseUri,
    datasetId: parsed.containerId,
    rowId,
    columnId,
    ...(elementId ? { elementId } : {}),
    mode,
    ...(pinnedRevision !== undefined ? { pinnedRevision } : {}),
  }
}

function renderCellPreviewHtml(rawText: string, cellType?: TableCellType): string {
  try {
    const renderer = getTableRendererApi()
    if (cellType?.kind === 'code') {
      return renderer.renderCode(rawText, cellType.language || 'plaintext')
    }
    if (cellType?.kind === 'formula') {
      return renderer.renderCellFormula(rawText)
    }
    return renderer.hasCellMath(rawText) ? renderer.renderCellMathHtml(rawText) : `<span class="tn-text">${escapeHtml(rawText)}</span>`
  } catch {
    return `<pre>${escapeHtml(rawText)}</pre>`
  }
}

function findNodeInMindMap(root: MindMapNode, nodeId: string): MindMapNode | undefined {
  if (root.id === nodeId) return root
  for (const child of root.children ?? []) {
    const hit = findNodeInMindMap(child, nodeId)
    if (hit) return hit
  }
  return undefined
}

function inferCellKindFromNode(node: MindMapNode): string {
  const data = node.data as Record<string, unknown> | undefined
  if (data && typeof data === 'object') {
    if ('code' in data && data.code) return 'code'
    if ('math' in data && data.math) return 'formula'
    if ('valueType' in data && typeof data.valueType === 'string') return data.valueType
  }
  return 'text'
}

interface TypePanelSelection {
  readonly typeId?: string
  readonly create?: boolean
  readonly addSlot?: boolean
  readonly role?: string
}

function escapeHtml(text: string): string {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function injectHostBanner(html: string, opts: { readonly providerMode: string; readonly fallbackReason?: string; readonly message: string }): string {
  const reasonAttr = opts.fallbackReason ? ` data-fallback-reason="${escapeHtml(opts.fallbackReason)}"` : ''
  const banner = `<div id="union-host-mode-banner" data-provider-mode="${escapeHtml(opts.providerMode)}"${reasonAttr} style="padding:8px 14px;border-bottom:1px solid var(--border);font-size:12px;">${escapeHtml(opts.message)}</div>`
  return html.replace('<body>', `<body>\n${banner}`)
}

function isModuleEnabledInHost(capabilities: CapabilitiesFacade, targetId: string): boolean {
  const mod = capabilities.getModule(targetId)
  return Boolean(mod && mod.enabled && mod.state !== 'disabled')
}

function extractSelectionArg(arg?: unknown): TypePanelSelection {
  if (typeof arg === 'string' && arg.trim()) {
    return { typeId: arg.trim() }
  }
  const obj = (arg && typeof arg === 'object' ? arg : {}) as {
    readonly typeId?: string
    readonly id?: string
    readonly create?: boolean
    readonly addSlot?: boolean
    readonly role?: string
  }
  return {
    typeId: obj.typeId ?? obj.id,
    create: obj.create === true,
    addSlot: obj.addSlot === true,
    role: obj.role,
  }
}

export async function setup(api: SubpluginApi): Promise<void> {
  const ui = api.hostService<VscodeUiHostFacade>('union.vscodeUi')
  const bus = api.hostService<ContextBusFacade>('union.contextBus')
  const selectionSvc = api.hostService<SelectionFacade>('union.selection')
  const capabilities = api.hostService<CapabilitiesFacade>('union.capabilities')
  const commands = api.hostService<CommandsFacade>('union.commands')
  const documents = api.hostService<DocumentsFacade>('union.documents')
  const typeEditor = api.hostService<TypeEditorFacade>('union.typeEditor')

  const meta = ui.getModuleMetadata(moduleId)

  let sessionSummary = 'gateway-session:deferred'
  let sessionBridgeRef: SessionBridgeFacade | null = null
  try {
    const bridge = api.hostService<SessionBridgeFacade>('union.sessionBridge')
    sessionBridgeRef = bridge
    const wsId = bus.getActiveWorkspace()?.workspaceId || 'empty-window'
    bridge.openSession({ moduleId, workspaceId: wsId })
    sessionSummary = `gateway-session:scoped(${wsId})`
  } catch {
    // Optional gateway.client capability boundary.
  }

  const gatewayClients = new Map<string, GatewayRemoteClient>()
  const mapDocs = new Map<string, MindMapDocument>()
  const mountedCells = new Map<string, Map<string, MountedCellState>>()
  const writebackPreviews = new Map<string, WritebackPreviewState>()
  const committedWritebacks = new Map<string, CommittedWritebackReceipt>()
  const cancelledWritebacks = new Set<string>()
  const inFlightWritebacks = new Map<string, Promise<unknown>>()
  let writebackSeq = 0

  const resolveServerUrl = (explicitUrl?: string): string => {
    if (typeof explicitUrl === 'string' && explicitUrl.trim() && explicitUrl.trim() !== 'auto') {
      return explicitUrl.trim()
    }
    const vscodeApi = tryGetVscodeApi()
    if (vscodeApi?.workspace?.getConfiguration) {
      for (const sec of ['unimap', 'unistorage', 'unidataset']) {
        const val = (vscodeApi.workspace.getConfiguration(sec).get<string>('serverUrl') ?? '').trim()
        if (val && val !== 'auto') return val
      }
    }
    if (sessionBridgeRef) {
      const wsId = bus.getActiveWorkspace()?.workspaceId || 'empty-window'
      const snap = sessionBridgeRef.openSession({ moduleId, workspaceId: wsId })
      const ep = snap.endpoints?.businessRpc || snap.endpoints?.legacyServerUrl
      if (ep && ep !== 'auto') return ep
    }
    return 'auto'
  }

  const getGatewayClient = (explicitUrl?: string): GatewayRemoteClient => {
    const serverUrl = resolveServerUrl(explicitUrl)
    let client = gatewayClients.get(serverUrl)
    if (!client) {
      client = new GatewayRemoteClient({
        serverUrl,
        client: `union-unimap-${randomBytes(4).toString('hex')}`,
      })
      gatewayClients.set(serverUrl, client)
    }
    return client
  }

  const isUniStorageEnabled = (): boolean => isModuleEnabledInHost(capabilities, 'union.unistorage')

  const getOrCreateMapDoc = (docId: string, name?: string, rootText?: string): MindMapDocument => {
    let doc = mapDocs.get(docId)
    if (!doc) {
      const root = createMindMapNode({
        id: 'root',
        text: rootText || name || docId,
        children: [],
      })
      doc = createMindMapDocument({
        id: docId,
        name: name || docId,
        root,
        createdAt: 1,
        updatedAt: 1,
      })
      mapDocs.set(docId, doc)
    }
    return doc
  }

  const getDocMountedMap = (docId: string): Map<string, MountedCellState> => {
    let m = mountedCells.get(docId)
    if (!m) {
      m = new Map<string, MountedCellState>()
      mountedCells.set(docId, m)
    }
    return m
  }

  const writebackDocKeyFor = (docId: string, nodeId: string): string => `unimap-wb://${docId}/${nodeId}`

  const readDatasetWithTensor = async (
    datasetId: string,
    serverUrl?: string,
  ): Promise<{ ok: true; dataset: DatasetPayloadLike } | { ok: false; code: 'MISSING_SOURCE' | 'GATEWAY_ERROR'; message: string }> => {
    const client = getGatewayClient(serverUrl)
    try {
      const raw = await client.call<DatasetPayloadLike>('dataset', 'read', {
        category: 'tables',
        id: datasetId,
        includeTensor: true,
      })
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.columns) || !Array.isArray(raw.rows)) {
        return { ok: false, code: 'MISSING_SOURCE', message: `源数据集 "${datasetId}" 不存在或格式无效` }
      }
      return { ok: true, dataset: raw }
    } catch (err) {
      const code =
        err instanceof GatewayClientError
          ? err.code
          : typeof (err as { code?: unknown } | null)?.code === 'string'
            ? (err as { code: string }).code
            : undefined
      if (code === 'NOT_FOUND') {
        return { ok: false, code: 'MISSING_SOURCE', message: `源数据集 "${datasetId}" 已被删除或不存在` }
      }
      return {
        ok: false,
        code: 'GATEWAY_ERROR',
        message: err instanceof Error ? err.message : String(err),
      }
    }
  }

  let cachedCatalog: TypeCatalogSnapshot | undefined
  let cachedInstances: SharedTypeInstance[] = []
  let showEmptyEdgeTypes = true
  let sharedPanel: VscodeWebviewPanelLike | null = null
  let sharedPanelId: string | undefined
  let sharedPanelFocusReg: DisposableHandle | undefined
  let currentSelection: TypePanelSelection = {}
  const sharedPanelDisposables: VscodeDisposable[] = []
  const extraPanels = new Set<VscodeWebviewPanelLike>()
  const lateDisposables: DisposableHandle[] = []
  const registeredBusCommandHandlers = new Map<string, (...args: unknown[]) => unknown | Promise<unknown>>()
  let busCommandsRegistered = false

  const isUniditEnabled = (): boolean => isModuleEnabledInHost(capabilities, 'union.unidit')
  const effectiveMode = (): 'shared-gateway' | 'local-fallback' =>
    isUniditEnabled() ? (cachedCatalog?.providerMode ?? 'shared-gateway') : 'local-fallback'

  const ensureBusCommandsRegistered = () => {
    if (busCommandsRegistered) return
    if (capabilities.getModule(api.id)?.state !== 'active') return
    busCommandsRegistered = true
    for (const [id, handler] of registeredBusCommandHandlers.entries()) {
      lateDisposables.push(
        commands.registerCommand({
          id,
          ownerModuleId: api.id,
          requiredCapability: 'command.register',
          handler,
        }),
      )
    }
  }

  const clearSharedPanelResources = () => {
    for (const d of sharedPanelDisposables.splice(0).reverse()) {
      try {
        d.dispose()
      } catch {
        // ignore
      }
    }
    if (sharedPanelFocusReg) {
      try {
        sharedPanelFocusReg.dispose()
      } catch {
        // ignore
      }
      sharedPanelFocusReg = undefined
    }
    sharedPanel = null
    sharedPanelId = undefined
  }

  api.onDispose(() => {
    for (const d of lateDisposables.splice(0).reverse()) {
      try {
        d.dispose()
      } catch {
        // ignore
      }
    }
    busCommandsRegistered = false
    if (sharedPanel) {
      const panelToClose = sharedPanel
      clearSharedPanelResources()
      try {
        panelToClose.dispose()
      } catch {
        // ignore
      }
    } else {
      clearSharedPanelResources()
    }
    for (const p of extraPanels) {
      try {
        p.dispose()
      } catch {
        // ignore
      }
    }
    extraPanels.clear()
    for (const client of gatewayClients.values()) {
      try {
        client.dispose()
      } catch {
        // ignore
      }
    }
    gatewayClients.clear()
    mapDocs.clear()
    mountedCells.clear()
    writebackPreviews.clear()
    committedWritebacks.clear()
    cancelledWritebacks.clear()
    inFlightWritebacks.clear()
  })

  const refreshCatalog = async (typeId?: string): Promise<TypeCatalogSnapshot> => {
    const preferFallback = !isUniditEnabled()
    const snap = await typeEditor.openOrRefresh({
      typeId,
      panelId: sharedPanelId,
      preferFallback,
    })
    cachedCatalog = snap
    return snap
  }

  const editors = new UniMapEditors({
    extensionPath: ui.extensionPath,
    logicalName: uri => logical?.sidebarName(uri),
    catalog: async () => (cachedCatalog ?? await refreshCatalog()).types,
    notify: message => ui.showNotification(message),
    openPlain: async uri => { await ui.openWithDefaultEditor?.(uri) },
    dataset: async (op, args) => {
      if (!isUniStorageEnabled()) throw new Error('UniStorage 已停用')
      const raw = String(args.category ?? args.kind)
      const category = raw === 'table' ? 'tables' : raw === 'graph' ? 'graphs' : raw
      if (!['tables', 'graphs', 'docs', 'code', 'literature'].includes(category)) throw new Error('无效的数据集分类')
      const id = typeof args.id === 'string' ? args.id.trim() : ''
      if (op === 'datasetList') return getGatewayClient().dataset.list({ category })
      if (!id) throw new Error('缺少数据集 ID')
      if (op === 'datasetRead') return getGatewayClient().dataset.read({ category, id })
      const code = tryGetVscodeApi()
      if (!code) throw new Error('宿主无法打开数据集')
      const result = await code.commands.executeCommand<{ ok: boolean; value?: { ok?: boolean } }>(
        'unistorage.openDataset', { category, id, name: typeof args.name === 'string' ? args.name : id },
      )
      if (!result?.ok || !result.value?.ok) throw new Error('无法打开数据集')
    },
  })
  api.registerDisposable(editors)

  const postToPanel = (message: unknown): void => {
    if (!sharedPanel) return
    void sharedPanel.webview.postMessage?.(message)
  }

  const renderBannerForPanel = (): { readonly providerMode: string; readonly fallbackReason?: string; readonly message: string } => {
    if (!isUniditEnabled()) {
      return {
        providerMode: 'local-fallback',
        fallbackReason: 'UNIDIT_DISABLED',
        message: 'UniDit 在当前工作区已停用：已切换至 UniMap 本地回退基本编辑模式 (local-fallback)，支持基本类型与槽位编辑及 .umt 源码打开。',
      }
    }
    return {
      providerMode: cachedCatalog?.providerMode ?? 'shared-gateway',
      message: cachedCatalog?.providerMode === 'local-fallback' ? 'UniMap · UniDit 共享类型编辑器 · 保存在本机当前工作区的独立类型目录' : `UniMap · UniDit 共享类型编辑会话 (${sessionSummary})`,
    }
  }

  const updatePanelHtmlBanner = () => {
    if (!sharedPanel) return
    const nonce = randomBytes(16).toString('base64')
    const baseHtml = renderSharedTypeEditorHtml({ nonce })
    sharedPanel.webview.html = injectHostBanner(baseHtml, renderBannerForPanel())
  }

  // Subscribe to SharedTypeEditorService events; never call openOrRefresh() inside 'catalog-loaded'.
  api.registerDisposable(
    typeEditor.subscribe(api.id, evt => {
      if (evt.type === 'catalog-updated' && evt.catalog) {
        cachedCatalog = evt.catalog
        editors.updateCatalog(evt.catalog.types)
        if (sharedPanel) {
          postToPanel({
            type: 'catalog',
            entries: cachedCatalog.types,
            components: DEFAULT_SHARED_COMPONENTS,
            instances: cachedInstances,
            pending: cachedCatalog.pending,
            revisions: cachedCatalog.revisions,
            providerMode: effectiveMode(),
          })
        }
      } else if (evt.type === 'select' && evt.typeId) {
        postToPanel({ type: 'select', typeId: evt.typeId })
      }
    }),
  )

  api.registerDisposable(
    bus.subscribeWorkspace(api.id, () => {
      cachedCatalog = undefined
      if (sharedPanel) {
        void refreshCatalog(currentSelection.typeId).then(snap => {
          postToPanel({
            type: 'catalog',
            entries: snap.types,
            components: DEFAULT_SHARED_COMPONENTS,
            instances: cachedInstances,
            pending: snap.pending,
            revisions: snap.revisions,
            providerMode: effectiveMode(),
          })
        }).catch(() => {})
      }
    }),
  )

  const handlePanelMessage = async (rawMsg: unknown): Promise<void> => {
    if (!rawMsg || typeof rawMsg !== 'object') return
    const msg = rawMsg as {
      readonly type?: string
      readonly typeId?: string
      readonly version?: number
      readonly entry?: SharedTypeSchema
      readonly compile?: unknown
      readonly revision?: string
    }

    if (msg.type === 'ready') {
      const snap = await refreshCatalog(currentSelection.typeId)
      const typeId = currentSelection.typeId ?? snap.types[0]?.id
      const drafts = typeEditor.listDrafts()
      postToPanel({
        type: 'init',
        typeId,
        create: currentSelection.create,
        role: currentSelection.role,
        addSlot: currentSelection.addSlot,
        entries: snap.types,
        components: DEFAULT_SHARED_COMPONENTS,
        instances: cachedInstances,
        pending: snap.pending,
        revisions: snap.revisions,
        versions: typeEditor.generations(),
        drafts,
        providerMode: effectiveMode(),
        ...(!isUniditEnabled() ? { fallbackReason: 'UNIDIT_DISABLED' } : {}),
      })
      currentSelection = {}
      return
    }

    if (msg.type === 'open-source') {
      const wsRoot = bus.getActiveWorkspace()?.workspaceRoot
      const targetPath = wsRoot ? path.join(wsRoot, DEFAULT_UMT_RELATIVE_PATH) : DEFAULT_UMT_RELATIVE_PATH
      if (ui.openWithDefaultEditor) {
        await ui.openWithDefaultEditor(targetPath)
      }
      return
    }

    if (!msg.typeId) return

    if (msg.type === 'select') {
      typeEditor.selectType(msg.typeId, sharedPanelId)
      selectionSvc.emitSelection({
        kind: 'type',
        typeId: msg.typeId,
        itemIds: [msg.typeId],
        primaryId: msg.typeId,
      })
      return
    }

    if (msg.type === 'recover') {
      const rec = typeEditor.getDraft(msg.typeId)
      postToPanel({
        type: 'recovered',
        typeId: msg.typeId,
        draft: rec?.payload,
      })
      return
    }

    try {
      if (msg.type === 'discard') {
        typeEditor.discardDraft(msg.typeId)
        postToPanel({ type: 'discarded', typeId: msg.typeId })
        return
      }

      if (msg.type === 'draft' && msg.entry && typeof msg.version === 'number') {
        const validation = validateSharedTypeEntry(msg.entry, {
          catalog: (cachedCatalog?.types ?? []) as unknown as SharedTypeSchema[],
          instances: cachedInstances,
        })
        const savedDraft = typeEditor.stageDraft({
          typeId: msg.typeId,
          entry: roundtripTypeEntry(msg.entry) as unknown as TypeSchema,
          version: msg.version,
          revision: msg.revision,
        })
        postToPanel({
          type: 'draft-ack',
          typeId: msg.typeId,
          version: msg.version,
          draftVersion: savedDraft.draftVersion,
          invalid: validation.invalid,
          errors: validation.errors,
        })
        return
      }
    } catch (err) {
      postToPanel({
        type: 'status', typeId: msg.typeId, version: msg.version, state: 'error',
        code: err instanceof FrontendServiceError ? err.code : 'SAVE_FAILED',
        message: err instanceof Error ? err.message : String(err),
      })
      return
    }

    if (msg.type === 'save' && msg.entry && typeof msg.version === 'number') {
      const validation = validateSharedTypeEntry(msg.entry, {
        catalog: (cachedCatalog?.types ?? []) as unknown as SharedTypeSchema[],
        instances: cachedInstances,
      })
      if (validation.invalid) {
        postToPanel({
          type: 'status',
          typeId: msg.typeId,
          version: msg.version,
          state: 'error',
          code: validation.errors[0]?.code ?? 'INVALID_INPUT',
          message: validation.errors[0]?.message ?? '类型字段校验失败，请检查输入',
          errors: validation.errors,
        })
        return
      }
      const normalized = roundtripTypeEntry(msg.entry) as unknown as TypeSchema
      try {
        const receipt = await typeEditor.saveType({
          submission: { version: msg.version, entry: normalized, revision: msg.revision },
          compile: prepareRecompile(msg.compile, msg.version, normalized, () => cachedInstances),
          typeId: msg.typeId,
          panelId: sharedPanelId,
          preferFallback: !isUniditEnabled(),
        })
        cachedCatalog = receipt.catalog
        editors.updateCatalog(cachedCatalog.types)
        if (receipt.status === 'conflict') {
          postToPanel({
            type: 'status',
            typeId: msg.typeId,
            version: msg.version,
            state: 'conflict',
            revision: receipt.revision,
            remote: receipt.catalog.types.find(t => t.id === msg.typeId),
            message: receipt.message ?? '并发保存冲突，本地草稿已保留',
          })
          return
        }
        if (receipt.status === 'pending') {
          postToPanel({
            type: 'status',
            typeId: msg.typeId,
            version: msg.version,
            state: 'pending',
            revision: receipt.revision,
            message: receipt.message ?? '语义已保存，文件待修复',
          })
          return
        }
        const savedEntry = receipt.catalog.types.find(t => t.id === msg.typeId)
        postToPanel({
          type: 'saved',
          typeId: msg.typeId,
          version: msg.version,
          entry: savedEntry,
          revision: receipt.revision,
          compileMessage: receipt.compileMessage,
          providerMode: effectiveMode(),
        })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        postToPanel({
          type: 'status',
          typeId: msg.typeId,
          version: msg.version,
          state: 'error',
          code: err instanceof FrontendServiceError ? err.code : 'SAVE_FAILED',
          message,
        })
      }
      return
    }

    if (msg.type === 'retry') {
      try {
        const receipt = await typeEditor.saveType({
          typeId: msg.typeId,
          panelId: sharedPanelId,
          retry: true,
          preferFallback: !isUniditEnabled(),
        })
        cachedCatalog = receipt.catalog
        editors.updateCatalog(cachedCatalog.types)
        postToPanel({
          type: 'saved',
          typeId: msg.typeId,
          version: receipt.generation,
          entry: receipt.catalog.types.find(t => t.id === msg.typeId),
          revision: receipt.revision,
          providerMode: effectiveMode(),
        })
      } catch (err) {
        postToPanel({
          type: 'status',
          typeId: msg.typeId,
          state: 'error',
          message: err instanceof Error ? err.message : String(err),
        })
      }
    }
  }

  const openOrFocusSharedPanel = async (
    arg?: unknown,
  ): Promise<{
    readonly ok: boolean
    readonly reused: boolean
    readonly panelId: string
    readonly ownerModuleId: string
    readonly providerMode: 'shared-gateway' | 'local-fallback'
    readonly fallbackReason?: string
    readonly inlineFallbackAvailable?: boolean
    readonly sourceFilePath: string
    readonly activeTypeId?: string
    readonly uniditEnabled: boolean
  }> => {
    ensureBusCommandsRegistered()
    const sel = extractSelectionArg(arg)
    const uniditEnabled = isUniditEnabled()

    // If a sibling module (e.g. union.unidit in headless mode) already opened the shared panel, focus it!
    if (!sharedPanel) {
      const siblingFocus = await commands.forwardCommand<{
        readonly ok: boolean
        readonly reused: boolean
        readonly panelId: string
        readonly ownerModuleId: string
        readonly providerMode: 'shared-gateway' | 'local-fallback'
        readonly activeTypeId?: string
      }>(api.id, SHARED_TYPE_PANEL_COMMAND, [sel], { allowFallback: false })
      if (siblingFocus.ok && siblingFocus.value) {
        return {
          ...siblingFocus.value,
          providerMode: uniditEnabled ? siblingFocus.value.providerMode : 'local-fallback',
          ...(uniditEnabled ? {} : { fallbackReason: 'UNIDIT_DISABLED', inlineFallbackAvailable: true }),
          sourceFilePath: DEFAULT_UMT_RELATIVE_PATH,
          uniditEnabled,
        }
      }
    }

    const snap = await refreshCatalog(sel.typeId)
    const targetTypeId = sel.typeId ?? snap.types[0]?.id
    if (targetTypeId) {
      typeEditor.selectType(targetTypeId, sharedPanelId)
      selectionSvc.emitSelection({
        kind: 'type',
        typeId: targetTypeId,
        itemIds: [targetTypeId],
        primaryId: targetTypeId,
      })
    }

    if (sharedPanel) {
      currentSelection = sel
      sharedPanel.reveal?.(undefined, false)
      // Replacing webview.html destroys the live editor, including in-flight drafts.
      postToPanel({ type: 'host-mode', ...renderBannerForPanel() })
      postToPanel({ type: 'catalog', entries: snap.types, instances: cachedInstances, revisions: snap.revisions,
        pending: snap.pending, versions: typeEditor.generations(), components: DEFAULT_SHARED_COMPONENTS })
      postToPanel({
        type: 'select',
        typeId: targetTypeId,
        create: sel.create,
        addSlot: sel.addSlot,
        role: sel.role,
      })
      return {
        ok: true,
        reused: true,
        panelId: sharedPanelId!,
        ownerModuleId: api.id,
        providerMode: effectiveMode(),
        ...(uniditEnabled ? {} : { fallbackReason: 'UNIDIT_DISABLED', inlineFallbackAvailable: true }),
        sourceFilePath: DEFAULT_UMT_RELATIVE_PATH,
        activeTypeId: targetTypeId,
        uniditEnabled,
      }
    }

    const panelId = 'unimap.sharedTypePanel'
    sharedPanelId = panelId
    currentSelection = sel

    const panel = ui.openSkeletonPanel({
      moduleId,
      viewType: SHARED_TYPE_EDITOR_VIEW_TYPE,
      title: uniditEnabled ? '类型编辑器' : 'UniMap 节点类型编辑器（本地回退）',
      html: '<html></html>',
    })
    sharedPanel = panel
    panel.webview.options = { enableScripts: true }

    if (panel.webview.onDidReceiveMessage) {
      sharedPanelDisposables.push(
        panel.webview.onDidReceiveMessage(raw => handlePanelMessage(raw)),
      )
    }
    sharedPanelDisposables.push(
      panel.onDidDispose(() => {
        clearSharedPanelResources()
      }),
    )

    if (capabilities.getModule(api.id)?.state === 'active') {
      sharedPanelFocusReg = commands.registerCommand({
        id: SHARED_TYPE_PANEL_COMMAND,
        ownerModuleId: api.id,
        handler: async (rawSel?: unknown) => openOrFocusSharedPanel(rawSel),
      })
    }

    updatePanelHtmlBanner()

    return {
      ok: true,
      reused: false,
      panelId,
      ownerModuleId: api.id,
      providerMode: effectiveMode(),
      ...(uniditEnabled ? {} : { fallbackReason: 'UNIDIT_DISABLED', inlineFallbackAvailable: true }),
      sourceFilePath: DEFAULT_UMT_RELATIVE_PATH,
      activeTypeId: targetTypeId,
      uniditEnabled,
    }
  }

  const registerCmd = (id: string, handler: (...args: unknown[]) => unknown | Promise<unknown>) => {
    const wrapped = (...args: unknown[]) => {
      ensureBusCommandsRegistered()
      return handler(...args)
    }
    api.registerContribution('command', id, wrapped)
    registeredBusCommandHandlers.set(id, wrapped)
  }

  // ---------- Views & CustomEditors ----------
  const code = tryGetVscodeApi()
  const refreshMaps = () => {
    editors.refreshSidebarName()
    ui.refreshTreeView?.('unimap.maps')
  }
  const tree = (() => {
    if (!code?.workspace?.registerFileSystemProvider) return
    const fs = createMapFileSystem(code, getGatewayClient, refreshMaps)
    api.registerDisposable(fs)
    const binding = ui.bindMapFileSystem?.(fs.provider)
    if (binding) api.registerDisposable({ dispose() { binding.dispose() } })
    else void code.window.showWarningMessage('UniMap 资料库文件服务不可用，请检查旧版 UniMap 是否仍在运行。')
    return createMapTree(code, getGatewayClient, fs.provider, refreshMaps)
  })()
  const logical = code && tree ? createLogicalTree(code, getGatewayClient, refreshMaps, tree.open) : undefined
  if (logical) {
    const drop = ui.bindMapDrop?.(async (source, target) => {
      const fromOriginals = !logical.active()
      const result = await logical.drop(source, target)
      if (fromOriginals && result.ok && 'viewId' in result && logical.selected()?.viewId === result.viewId) {
        await ui.setMapView?.(logical.selected())
      }
      return result
    })
    if (drop) api.registerDisposable({ dispose() { drop.dispose() } })
    api.registerDisposable({ dispose() { logical.clear() } })
  }
  // Lazily restore only inside the same Vault. No connection or module activation on startup.
  let restoring: Promise<unknown> | undefined
  function restoreMapView() {
    if (!logical || restoring) return restoring
    const saved = ui.getMapView?.()
    restoring = typeof saved?.viewId === 'string' && saved.viewId && typeof saved.scope === 'string' && saved.scope
      ? logical.select(saved.viewId, saved.scope) : Promise.resolve()
    return restoring
  }
  const isLogicalRow = (row: unknown) => typeof (row as {viewId?: unknown})?.viewId === 'string'
  api.registerContribution('view', 'unimap.maps', async (parent?: unknown) => {
    await restoreMapView()
    if (logical?.active()) {
      const rows = await logical.children(parent)
      if (parent == null) editors.refreshSidebarName()
      return rows
    }
    return isLogicalRow(parent) ? [] : tree?.children(parent) ?? []
  })

  for (const webviewId of ['unimap.toolbar', 'unimap.bottomShelf']) {
    api.registerContribution('view', webviewId, (rawView: unknown) => {
      const wv = rawView as VscodeWebviewViewLike
      editors.sidebar(webviewId, wv)
      return { ok: true, viewId: webviewId }
    })
  }

  for (const ceType of meta.registry.customEditors) {
    api.registerContribution('customEditor', ceType, (rawPayload: unknown) => {
      const payload = rawPayload as Parameters<UniMapEditors['resolve']>[1]
      const result = editors.resolve(ceType, payload)
      if (payload.document?.uri?.scheme === 'unimap-vault') void restoreMapView()
      return result
    })
  }

  for (const langId of meta.registry.languages) {
    api.registerContribution('language', langId, (docUri?: unknown) => ({
      ok: true,
      moduleId,
      languageId: langId,
      uri: typeof docUri === 'string' ? docUri : null,
    }))
  }

  // ---------- Shared Type Editor & Fallback Commands ----------
  registerCmd('unimap.editNodeTypes', async (arg?: unknown) => openOrFocusSharedPanel(arg))
  registerCmd('unimap.saveSharedType', async () => {
    if (sharedPanel) {
      postToPanel({ type: 'save-active' })
      return { ok: true, moduleId, posted: true }
    }
    return { ok: false, moduleId, reason: 'NO_ACTIVE_SHARED_PANEL' }
  })
  registerCmd('unimap.openNodeTypesConfig', async () => {
    const wsRoot = bus.getActiveWorkspace()?.workspaceRoot
    const targetPath = wsRoot ? path.join(wsRoot, DEFAULT_UMT_RELATIVE_PATH) : DEFAULT_UMT_RELATIVE_PATH
    if (fs.existsSync(targetPath) && ui.openWithDefaultEditor) {
      await ui.openWithDefaultEditor(targetPath)
    }
    return {
      ok: true,
      moduleId,
      filePath: DEFAULT_UMT_RELATIVE_PATH,
      absPath: targetPath,
      exists: fs.existsSync(targetPath),
      uniditEnabled: isUniditEnabled(),
    }
  })
  registerCmd('unimap.projectFromUnidit', async () => {
    if (!isUniditEnabled()) {
      return {
        ok: false,
        moduleId,
        reason: 'UNIDIT_DISABLED',
        fallbackPath: DEFAULT_UMT_RELATIVE_PATH,
        message: 'UniDit 在当前工作区已停用，请使用本地基本编辑或打开 .umt 源码。',
      }
    }
    const snap = await refreshCatalog()
    return { ok: true, moduleId, typesCount: snap.types.length }
  })
  registerCmd('unimap.extractToUnidit', async (arg?: unknown) => {
    if (!isUniditEnabled()) {
      return {
        ok: false,
        moduleId,
        reason: 'UNIDIT_DISABLED',
        message: 'UniDit 在当前工作区已停用，无法提取至 UniDit 标准型目录。',
      }
    }
    return {
      ok: true,
      moduleId,
      typeId: typeof arg === 'string' ? arg : (arg as { typeId?: string } | undefined)?.typeId,
    }
  })
  registerCmd('unimap.toggleEmptyEdgeTypes', async () => {
    showEmptyEdgeTypes = !showEmptyEdgeTypes
    return { ok: true, moduleId, showEmptyEdgeTypes }
  })

  registerCmd('unimap.inspectPointer', async (arg?: unknown) => {
    const rawUri = typeof arg === 'string' ? arg : (arg as { uri?: string } | undefined)?.uri ?? ''
    const serverUrl = typeof arg === 'object' && arg !== null ? (arg as { serverUrl?: string }).serverUrl : undefined
    const query = normalizePointerInput(rawUri)
    const parsedCell = parseCellPointerUri(query)
    if (parsedCell) {
      if (!isUniStorageEnabled()) {
        return {
          ok: false,
          moduleId,
          query,
          fallback: true,
          reason: 'UNISTORAGE_DISABLED',
          message: 'UniStorage 在当前工作区已停用，无法解析实时单元格指针。',
        }
      }
      if (serverUrl || resolveServerUrl() !== 'auto') {
        const res = await readDatasetWithTensor(parsedCell.datasetId, serverUrl)
        if (!res.ok) {
          return {
            ok: false,
            moduleId,
            query,
            code: res.code,
            status: res.code,
            message: res.message,
          }
        }
        const ds = res.dataset
        const row = ds.rows.find(r => r.id === parsedCell.rowId)
        const col = ds.columns.find(c => c.id === parsedCell.columnId)
        const bound = ds.tensorBinding?.elements.find(
          e => e.rowId === parsedCell.rowId && e.columnId === parsedCell.columnId,
        )
        const hasCell = Boolean(row && col && Object.prototype.hasOwnProperty.call(row.cells, col.id))
        const elementMatches = !parsedCell.elementId || (bound && bound.elementId === parsedCell.elementId)
        if (!hasCell || !bound || !elementMatches) {
          return {
            ok: false,
            moduleId,
            query,
            code: 'MISSING_SOURCE',
            status: 'MISSING_SOURCE',
            message: '目标单元格已被删除或元素 ID 不匹配，拒绝静默重定向',
          }
        }
        const sourceValue = String(row!.cells[col!.id] ?? '')
        const cellType = row!.cellTypes?.[col!.id]
        return {
          ok: true,
          moduleId,
          query,
          status: 'resolved',
          mode: parsedCell.mode,
          pinnedRevision: parsedCell.pinnedRevision,
          sourceRevision: ds.tensorBinding?.revision ?? 1,
          elementId: bound.elementId,
          value: sourceValue,
          ...(cellType ? { cellType } : {}),
          markdown: formatPointerInspectMarkdown({
            query,
            decomposed: {
              root: {
                id: bound.elementId,
                kind: 'unidataset.cell',
                label: `${col!.name}: ${parsedCell.rowId}`,
                props: {
                  datasetId: parsedCell.datasetId,
                  rowId: parsedCell.rowId,
                  columnId: parsedCell.columnId,
                  revision: ds.tensorBinding?.revision ?? 1,
                  mode: parsedCell.mode,
                },
                contentHash: null,
                createdAt: 0,
                updatedAt: 0,
              },
              members: [],
              internalEdges: [],
            },
            whereUsed: [],
            serverUrl: resolveServerUrl(serverUrl),
          }),
        }
      }
    }
    return {
      ok: true,
      moduleId,
      query,
      markdown: query
        ? formatPointerInspectMarkdown({
            query,
            decomposed: {
              root: { id: query, kind: 'unimap.node', label: query, props: {}, contentHash: null, createdAt: 0, updatedAt: 0 },
              members: [],
              internalEdges: [],
            },
            whereUsed: [],
          })
        : '',
    }
  })

  const editorCommands = ['unimap.openAsText', 'unimap.openAsPlainText', 'unimap.openAsMap', 'unimap.openAsMermaidPreview']
  for (const id of editorCommands) {
    registerCmd(id, async (arg?: unknown) => {
      const resource = (arg as { resourceUri?: unknown })?.resourceUri ?? arg
      const uri = typeof resource === 'string' ? resource
        : code?.Uri && resource instanceof code.Uri ? resource.toString()
        : code?.window.activeTextEditor?.document.uri.toString() ?? bus.getActiveDocument()?.uri
      if (!uri) return { ok: false, reason: 'NO_ACTIVE_DOCUMENT' }
      if (id === 'unimap.openAsText' || id === 'unimap.openAsPlainText') await ui.openWithDefaultEditor?.(uri)
      else await code?.commands.executeCommand('vscode.openWith', code.Uri.parse(uri),
        id === 'unimap.openAsMap' ? 'unimap.editor' : 'unimap.mermaidEditor')
      return { ok: true, moduleId, uri }
    })
  }

  const openMap = async (create: boolean) => {
    const code = tryGetVscodeApi()
    if (!code?.window.showOpenDialog || !code.window.showSaveDialog) return { ok: false, reason: 'NO_FILE_PICKER' }
    const filters = { UniMap: ['um', 'olook'] }
    const target = create ? await code.window.showSaveDialog({ filters })
      : (await code.window.showOpenDialog({ filters, canSelectMany: false }))?.[0]
    if (!target) return { ok: false, reason: 'CANCELLED' }
    if (create) {
      const edit = new code.WorkspaceEdit()
      edit.createFile(target, { overwrite: false, contents: Buffer.from(serializeUmFile(createMindMapDocument())) })
      if (!await code.workspace.applyEdit(edit)) return { ok: false, reason: 'CREATE_FAILED' }
    }
    await code.commands.executeCommand('vscode.openWith', target, 'unimap.editor')
    return { ok: true, uri: target.toString() }
  }
  const logicalCommands = [
    'unimap.selectStorageView', 'unimap.restoreStorageRef', 'unimap.renameMap', 'unimap.renameFolder',
    'unimap.selectForMove', 'unimap.moveToTargetFolder', 'unimap.cancelMove', 'unimap.deleteMap', 'unimap.deleteFolder',
  ]
  for (const id of [...mapTreeCommands, ...logicalCommands]) {
    registerCmd(id, async (arg?: unknown, scope?: unknown) => {
      if (tree && logical) {
        if (id === 'unimap.selectStorageView') {
          restoring = Promise.resolve()
          const { baseViewId, vaultScope } = (arg ?? {}) as { baseViewId?: unknown; vaultScope?: unknown }
          if (baseViewId && typeof vaultScope !== 'string') {
            void code?.window.showWarningMessage('无法确认 UniStorage 的资料库，请更新资料库服务并刷新侧栏。')
            return { ok: false, reason: 'MISSING_VAULT_SCOPE' }
          }
          const result = await logical.select(typeof arg === 'string' ? arg
            : typeof baseViewId === 'string' ? baseViewId : undefined,
            typeof vaultScope === 'string' ? vaultScope : undefined)
          if (baseViewId && 'reason' in result && result.reason === 'CANCELLED') {
            void code?.window.showWarningMessage('UniStorage 和 UniMap 的资料库不一致，请刷新后重新选择。')
          }
          if (result.ok) {
            await ui.setMapView?.(logical.selected())
            if (baseViewId) await code?.commands.executeCommand('unimap.maps.focus')
          }
          return result
        }
        await restoreMapView()
        const useSelection = id.startsWith('unimap.new') || id === 'unimap.selectForMove' ||
          id === 'unimap.moveToTargetFolder' || id === 'unimap.renameMap' || id === 'unimap.renameFolder' ||
          id === 'unimap.deleteMap' || id === 'unimap.deleteFolder'
        const target = arg ?? (useSelection ? ui.selectedTreeItem?.('unimap.maps') : undefined)
        if (logical.active() && id !== 'unimap.checkServer' && id !== 'unimap.vaultInfo') {
          return logical.run(id, target)
        }
        if (isLogicalRow(target) || logicalCommands.includes(id)) {
          void code?.window.showWarningMessage('请先在 UniMap 选择 UniStorage 逻辑视图。')
          return { ok: false, reason: 'NO_LOGICAL_VIEW' }
        }
        return tree.run(id, target, id === 'unimap.openMap' ? scope : undefined)
      }
      if (id === 'unimap.newMap' || id === 'unimap.quickOpenMap') return openMap(id === 'unimap.newMap')
      return { ok: false, reason: 'NO_VSCODE' }
    })
  }
  registerCmd('unimap.open', async () => {
    const nonce = randomBytes(16).toString('hex')
    const panel = ui.openSkeletonPanel({ moduleId, viewType: 'unimap', title: 'UniMap', html: '' })
    panel.webview.options = { enableScripts: true }
    const listener = panel.webview.onDidReceiveMessage?.(async raw => {
      if (raw === 'create' || raw === 'open') await openMap(raw === 'create')
      if (raw === 'types') await openOrFocusSharedPanel()
    })
    panel.webview.html = `<!doctype html><html lang="zh-CN"><head>
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
      <style nonce="${nonce}">main{max-width:480px;margin:12vh auto}button{font:inherit;padding:8px 14px;margin:4px;border:none;color:var(--vscode-button-foreground);background:var(--vscode-button-background);cursor:pointer}button:hover{background:var(--vscode-button-hoverBackground)}</style>
      </head><body><main><h1>UniMap</h1><p>新建思维导图，或打开本地 .um 和 .olook 文件。</p>
      <button id="create">新建导图</button><button id="open">打开导图</button><button id="types">编辑节点类型</button></main>
      <script nonce="${nonce}">const api=acquireVsCodeApi(); for(const button of document.querySelectorAll('button'))button.onclick=()=>api.postMessage(button.id)</script></body></html>`
    extraPanels.add(panel)
    panel.onDidDispose(() => { listener?.dispose(); extraPanels.delete(panel) })
    return { ok: true, moduleId, panelTitle: panel.title }
  })

  const handled = new Set<string>([
    'unimap.editNodeTypes',
    'unimap.saveSharedType',
    'unimap.openNodeTypesConfig',
    'unimap.projectFromUnidit',
    'unimap.extractToUnidit',
    'unimap.toggleEmptyEdgeTypes',
    'unimap.inspectPointer',
    ...editorCommands,
    ...mapTreeCommands,
    ...logicalCommands,
    'unimap.open',
  ])

  for (const cmdId of meta.registry.commands) {
    if (handled.has(cmdId)) continue
    const action = mapActions[cmdId.slice('unimap.'.length)]
    registerCmd(cmdId, async (arg?: unknown) => {
      if (!action) void ui.showNotification('当前单宿主尚未支持此 UniMap 命令 (' + cmdId + ')。')
      return {
        moduleId, canonicalId: api.id, commandId: cmdId,
        ...(action ? await editors.action(action, arg) : { ok: false, reason: 'UNSUPPORTED_COMMAND' }),
      }
    })
  }

  // ---------- Programmatic Session Event Bridge ----------
  api.registerContribution('event', 'unimap.typeSession', async (rawAction?: unknown) => {
    const req = (rawAction && typeof rawAction === 'object' ? rawAction : { action: 'getState' }) as {
      readonly action?: string
      readonly typeId?: string
      readonly entry?: SharedTypeSchema
      readonly version?: number
      readonly revision?: string
      readonly retry?: boolean
      readonly instances?: readonly SharedTypeInstance[]
      readonly docKey?: string
      readonly render?: Parameters<DocumentsFacade['requestPreview']>[0]['render']
    }
    switch (req.action) {
      case 'setInstances': {
        cachedInstances = [...(req.instances ?? [])]
        return { ok: true, count: cachedInstances.length }
      }
      case 'openEditor':
        return openOrFocusSharedPanel({ typeId: req.typeId })
      case 'getCatalog': {
        const snap = await refreshCatalog(req.typeId)
        return {
          ...snap,
          effectiveProviderMode: effectiveMode(),
          uniditEnabled: isUniditEnabled(),
        }
      }
      case 'validateEntry':
        return validateSharedTypeEntry(req.entry!, {
          catalog: (cachedCatalog?.types ?? []) as unknown as SharedTypeSchema[],
          instances: req.instances ?? cachedInstances,
        })
      case 'stageDraft': {
        const entry = req.entry!
        const validation = validateSharedTypeEntry(entry, {
          catalog: (cachedCatalog?.types ?? []) as unknown as SharedTypeSchema[],
          instances: req.instances ?? cachedInstances,
        })
        if (validation.invalid) {
          return { ok: false, validation }
        }
        typeEditor.selectType(req.typeId ?? entry.id, sharedPanelId)
        const saved = typeEditor.stageDraft({
          typeId: req.typeId ?? entry.id,
          entry: roundtripTypeEntry(entry) as unknown as TypeSchema,
          version: req.version ?? 1,
          revision: req.revision,
        })
        return { ok: true, draft: saved }
      }
      case 'saveType': {
        const targetId = req.typeId ?? currentSelection.typeId ?? cachedCatalog?.types[0]?.id ?? ''
        const draft = typeEditor.getDraft(targetId)
        if (draft) {
          const validation = validateSharedTypeEntry(draft.payload.entry as unknown as SharedTypeSchema, {
            catalog: (cachedCatalog?.types ?? []) as unknown as SharedTypeSchema[],
            instances: req.instances ?? cachedInstances,
          })
          if (validation.invalid) {
            return { ok: false, validation }
          }
        }
        const receipt = await typeEditor.saveType({
          typeId: targetId,
          panelId: sharedPanelId,
          retry: req.retry,
          preferFallback: !isUniditEnabled(),
        })
        cachedCatalog = receipt.catalog
        editors.updateCatalog(cachedCatalog.types)
        return { ok: true, receipt, effectiveProviderMode: effectiveMode() }
      }
      case 'getDraft':
        return typeEditor.getDraft(req.typeId!)
      case 'discardDraft':
        return typeEditor.discardDraft(req.typeId!)
      case 'requestDocPreview': {
        return documents.requestPreview({
          moduleId: api.id,
          docKey: req.docKey!,
          panelId: sharedPanelId,
          render: req.render ?? (async (_sig, d) => ({ html: `<p>${escapeHtml(d.content)}</p>` })),
        })
      }
      case 'dispatchPanelMessage': {
        await handlePanelMessage(req)
        return { ok: true }
      }
      case 'getState':
      default:
        return {
          moduleId,
          canonicalId: api.id,
          uniditEnabled: isUniditEnabled(),
          providerMode: effectiveMode(),
          fallbackReason: isUniditEnabled() ? undefined : 'UNIDIT_DISABLED',
          panelOpen: Boolean(sharedPanel),
          panelId: sharedPanelId,
          showEmptyEdgeTypes,
          cachedTypeCount: cachedCatalog?.types.length ?? 0,
        }
    }
  })

  // ---------- Cross-Module Cell Pointer, Embedded View & Writeback Session Bridge ----------
  api.registerContribution('event', 'unimap.cellSession', async (rawReq?: unknown) => {
    const req = (rawReq && typeof rawReq === 'object' ? rawReq : { action: 'getState' }) as Record<string, unknown>
    const docId = typeof req.docId === 'string' && req.docId.trim() ? req.docId.trim() : 'default-map'
    const serverUrl = typeof req.serverUrl === 'string' ? req.serverUrl : undefined

    switch (req.action) {
      case 'createMapDoc': {
        const doc = getOrCreateMapDoc(
          docId,
          typeof req.name === 'string' ? req.name : docId,
          typeof req.rootText === 'string' ? req.rootText : undefined,
        )
        return {
          ok: true,
          docId: doc.id,
          name: doc.name,
          unistorageEnabled: isUniStorageEnabled(),
          uniditEnabled: isUniditEnabled(),
        }
      }

      case 'mountCellPointer': {
        if (!isUniStorageEnabled()) {
          return {
            ok: false,
            fallback: true,
            reason: 'UNISTORAGE_DISABLED',
            message: 'UniStorage 在当前工作区已停用，无法挂载新的源单元格指针。',
          }
        }
        const pointerUri = String(req.pointerUri ?? '')
        const parsed = parseCellPointerUri(pointerUri)
        if (!parsed) {
          return {
            ok: false,
            code: 'INVALID_POINTER_URI',
            message: `无效的单元格指针 URI: ${pointerUri}`,
          }
        }
        const res = await readDatasetWithTensor(parsed.datasetId, serverUrl)
        if (!res.ok) {
          return {
            ok: false,
            code: res.code,
            status: res.code,
            message: res.message,
          }
        }
        const ds = res.dataset
        const row = ds.rows.find(r => r.id === parsed.rowId)
        const col = ds.columns.find(c => c.id === parsed.columnId)
        const bound = ds.tensorBinding?.elements.find(
          e => e.rowId === parsed.rowId && e.columnId === parsed.columnId,
        )
        const hasCell = Boolean(row && col && Object.prototype.hasOwnProperty.call(row.cells, col.id))
        const elementMatches = !parsed.elementId || (bound && bound.elementId === parsed.elementId)
        if (!hasCell || !bound || !elementMatches) {
          return {
            ok: false,
            code: 'MISSING_SOURCE',
            status: 'MISSING_SOURCE',
            message: '目标单元格不存在或元素 ID 不匹配，拒绝静默重定向',
          }
        }

        const sourceRev = ds.tensorBinding?.revision ?? 1
        const mode: 'live' | 'frozen' = req.pinRevision === true ? 'frozen' : parsed.mode
        const pinnedRevision = mode === 'frozen' ? (parsed.pinnedRevision ?? sourceRev) : undefined
        const rawValue = String(row!.cells[col!.id] ?? '')
        const cellType = row!.cellTypes?.[col!.id]
        const renderedHtml = renderCellPreviewHtml(rawValue, cellType)

        const doc = getOrCreateMapDoc(docId)
        const nodeId = typeof req.nodeId === 'string' && req.nodeId.trim() ? req.nodeId.trim() : `node-${doc.root.children.length + 1}`
        const tableView = {
          datasetId: parsed.datasetId,
          rowIds: [parsed.rowId],
          columnIds: [parsed.columnId],
          cell: true as const,
          elements: [[bound.elementId]],
          ...(mode === 'frozen' && pinnedRevision !== undefined ? { revision: pinnedRevision } : {}),
        }
        const engineCellType = cellType
          ? cellType.kind === 'code'
            ? ({ kind: 'code' as const, language: cellType.language || 'plaintext' })
            : ({ kind: 'formula' as const })
          : undefined
        const tableData = {
          header: [col!.name],
          rows: [[rawValue]],
          ...(engineCellType ? { cellTypes: [[engineCellType]] } : {}),
        }
        const nodeData: MindMapNode['data'] = {
          tableView,
          table: tableData,
        }

        const existingNode = findNodeInMindMap(doc.root, nodeId)
        if (existingNode) {
          existingNode.text = typeof req.label === 'string' ? req.label : existingNode.text
          existingNode.data = nodeData
        } else {
          doc.root.children.push(
            createMindMapNode({
              id: nodeId,
              parentId: doc.root.id,
              text: typeof req.label === 'string' ? req.label : `${col!.name}:${parsed.rowId}`,
              data: nodeData,
            }),
          )
        }

        const mountedMap = getDocMountedMap(docId)
        const state: MountedCellState = {
          docId,
          nodeId,
          pointerUri,
          datasetId: parsed.datasetId,
          rowId: parsed.rowId,
          columnId: parsed.columnId,
          elementId: bound.elementId,
          mode,
          ...(pinnedRevision !== undefined ? { pinnedRevision } : {}),
          sourceRevision: sourceRev,
          status: mode === 'frozen' && pinnedRevision !== sourceRev ? 'frozen-pinned' : 'resolved',
          stale: mode === 'frozen' && pinnedRevision !== sourceRev,
          cachedValue: rawValue,
          ...(cellType ? { cachedCellType: { ...cellType } } : {}),
          renderedHtml,
        }
        mountedMap.set(nodeId, state)

        selectionSvc.emitSelection({
          kind: 'node',
          itemIds: [nodeId],
          primaryId: nodeId,
          metadata: {
            docId,
            pointerUri,
            elementId: bound.elementId,
            mode,
          },
        })

        return {
          ok: true,
          docId,
          nodeId,
          state: { ...state },
          tableView,
          table: tableData,
        }
      }

      case 'syncMapViews': {
        const mountedMap = getDocMountedMap(docId)
        const doc = getOrCreateMapDoc(docId)
        if (!isUniStorageEnabled()) {
          const warnings: Array<{ nodeId: string; code: string; message: string; preservedCache: boolean }> = []
          for (const st of mountedMap.values()) {
            st.status = 'UNISTORAGE_DISABLED'
            st.warning = 'UniStorage 已停用，保留已缓存视图并暂停源同步'
            warnings.push({
              nodeId: st.nodeId,
              code: 'UNISTORAGE_DISABLED',
              message: st.warning,
              preservedCache: true,
            })
          }
          return {
            ok: false,
            fallback: true,
            reason: 'UNISTORAGE_DISABLED',
            docId,
            preservedCachedViews: mountedMap.size,
            nodes: [...mountedMap.values()].map(s => ({ ...s })),
            warnings,
          }
        }

        const warnings: Array<{ nodeId: string; code: string; message: string; preservedCache: boolean }> = []
        const datasetCache = new Map<string, Awaited<ReturnType<typeof readDatasetWithTensor>>>()
        for (const st of mountedMap.values()) {
          let dsRes = datasetCache.get(st.datasetId)
          if (!dsRes) {
            dsRes = await readDatasetWithTensor(st.datasetId, serverUrl)
            datasetCache.set(st.datasetId, dsRes)
          }
          if (!dsRes.ok) {
            st.status = 'MISSING_SOURCE'
            st.warning = dsRes.message
            warnings.push({
              nodeId: st.nodeId,
              code: 'MISSING_SOURCE',
              message: dsRes.message,
              preservedCache: true,
            })
            continue
          }

          const ds = dsRes.dataset
          const row = ds.rows.find(r => r.id === st.rowId)
          const col = ds.columns.find(c => c.id === st.columnId)
          const bound = ds.tensorBinding?.elements.find(
            e => e.rowId === st.rowId && e.columnId === st.columnId,
          )
          const hasCell = Boolean(row && col && Object.prototype.hasOwnProperty.call(row.cells, col.id))
          if (!hasCell || !bound || bound.elementId !== st.elementId) {
            st.status = 'MISSING_SOURCE'
            st.warning = '源单元格已被删除或元素 ID 不匹配，拒绝静默重定向至其他位置'
            warnings.push({
              nodeId: st.nodeId,
              code: 'MISSING_SOURCE',
              message: st.warning,
              preservedCache: true,
            })
            continue
          }

          const currentRev = ds.tensorBinding?.revision ?? 1
          st.sourceRevision = currentRev
          st.warning = undefined

          if (st.mode === 'frozen' && st.pinnedRevision !== undefined) {
            st.stale = currentRev !== st.pinnedRevision
            st.status = st.stale ? 'frozen-pinned' : 'resolved'
            continue
          }

          const nextValue = String(row!.cells[col!.id] ?? '')
          const nextCellType = row!.cellTypes?.[col!.id]
          st.cachedValue = nextValue
          st.cachedCellType = nextCellType ? { ...nextCellType } : undefined
          st.renderedHtml = renderCellPreviewHtml(nextValue, nextCellType)
          st.stale = false
          st.status = 'resolved'

          const node = findNodeInMindMap(doc.root, st.nodeId)
          if (node) {
            const engineCellType = nextCellType
              ? nextCellType.kind === 'code'
                ? ({ kind: 'code' as const, language: nextCellType.language || 'plaintext' })
                : ({ kind: 'formula' as const })
              : undefined
            node.data = {
              ...(node.data ?? {}),
              table: {
                header: [col!.name],
                rows: [[nextValue]],
                ...(engineCellType ? { cellTypes: [[engineCellType]] } : {}),
              },
            }
          }
        }

        return {
          ok: true,
          docId,
          nodes: [...mountedMap.values()].map(s => ({ ...s })),
          warnings,
        }
      }

      case 'prepareWriteback': {
        if (!isUniStorageEnabled()) {
          return {
            ok: false,
            fallback: true,
            reason: 'UNISTORAGE_DISABLED',
            targetUnchanged: true,
            message: 'UniStorage 已停用，禁止提交源表写回。',
          }
        }
        const nodeId = String(req.nodeId ?? '')
        const proposedValue = String(req.editedText ?? '')
        const idempotencyKey =
          typeof req.idempotencyKey === 'string' && req.idempotencyKey.trim()
            ? req.idempotencyKey.trim()
            : undefined
        if (idempotencyKey && cancelledWritebacks.has(idempotencyKey)) {
          return {
            ok: false,
            code: 'CANCELLED',
            cancelled: true,
            idempotencyKey,
            targetUnchanged: true,
            writesPerformed: 0,
            message: `写回操作 ${idempotencyKey} 已取消，拒绝重新入队`,
          }
        }
        if (idempotencyKey) {
          const priorCommit = committedWritebacks.get(`idem:${idempotencyKey}`)
          if (priorCommit) {
            return {
              ok: true,
              deduplicated: true,
              alreadyCommitted: true,
              operationId: priorCommit.operationId,
              idempotencyKey,
              newRevision: priorCommit.newRevision,
              value: priorCommit.value,
              writesPerformed: 0,
            }
          }
          const existingPreview = [...writebackPreviews.values()].find(
            (p) => p.idempotencyKey === idempotencyKey,
          )
          if (existingPreview) {
            return {
              ok: true,
              deduplicated: true,
              preview: existingPreview,
            }
          }
        }
        const st = getDocMountedMap(docId).get(nodeId)
        if (!st) {
          return { ok: false, code: 'NOT_FOUND', message: `未找到已挂载节点: ${nodeId}` }
        }
        const dsRes = await readDatasetWithTensor(st.datasetId, serverUrl)
        if (!dsRes.ok) {
          return {
            ok: false,
            code: dsRes.code === 'GATEWAY_ERROR' ? 'OFFLINE_RETRYABLE' : 'MISSING_SOURCE',
            retryable: dsRes.code === 'GATEWAY_ERROR',
            message: dsRes.message,
            targetUnchanged: true,
          }
        }
        const ds = dsRes.dataset
        const row = ds.rows.find(r => r.id === st.rowId)
        const col = ds.columns.find(c => c.id === st.columnId)
        const bound = ds.tensorBinding?.elements.find(
          e => e.rowId === st.rowId && e.columnId === st.columnId,
        )
        if (!row || !col || !bound || bound.elementId !== st.elementId) {
          return { ok: false, code: 'MISSING_SOURCE', message: '目标单元格缺失或元素 ID 不匹配', targetUnchanged: true }
        }

        const baseRevision = ds.tensorBinding?.revision ?? 1
        const currentValue = String(row.cells[col.id] ?? '')
        const docKey = writebackDocKeyFor(docId, nodeId)
        const docSnap = documents.openDocument({
          uri: docKey,
          scheme: 'unimap-wb',
          viewType: 'unimap.writeback',
          ownerModuleId: api.id,
          content: currentValue,
          activate: false,
        })
        const staged = documents.stageDocumentDraft({
          moduleId: api.id,
          docKey: docSnap.docKey,
          content: proposedValue,
        })
        const operationId = `wb_${++writebackSeq}_${createHash('sha256').update(`${docId}:${nodeId}:${proposedValue}`).digest('hex').slice(0, 8)}`
        const preview: WritebackPreviewState = {
          operationId,
          ...(idempotencyKey ? { idempotencyKey } : {}),
          docId,
          nodeId,
          docKey: docSnap.docKey,
          workspaceId: docSnap.workspaceId,
          datasetId: st.datasetId,
          rowId: st.rowId,
          columnId: st.columnId,
          elementId: st.elementId,
          baseRevision,
          currentValue,
          proposedValue,
          createdAt: Date.now(),
        }
        writebackPreviews.set(operationId, preview)
        return {
          ok: true,
          preview,
          draftVersion: staged.draftVersion,
        }
      }

      case 'cancelWriteback': {
        const operationId = String(req.operationId ?? '')
        const idempotencyKey =
          typeof req.idempotencyKey === 'string' && req.idempotencyKey.trim()
            ? req.idempotencyKey.trim()
            : undefined
        const preview =
          writebackPreviews.get(operationId) ??
          (idempotencyKey
            ? [...writebackPreviews.values()].find((p) => p.idempotencyKey === idempotencyKey)
            : undefined)
        if (!preview) {
          if (operationId) cancelledWritebacks.add(operationId)
          if (idempotencyKey) cancelledWritebacks.add(idempotencyKey)
          return {
            ok: false,
            code: 'NOT_FOUND',
            message: `未找到待写回预览: ${operationId || idempotencyKey || ''}`,
          }
        }
        writebackPreviews.delete(preview.operationId)
        cancelledWritebacks.add(preview.operationId)
        if (preview.idempotencyKey) cancelledWritebacks.add(preview.idempotencyKey)
        if (idempotencyKey) cancelledWritebacks.add(idempotencyKey)
        const recovered = documents.recoverDraft<{ content: string }>({
          workspaceId: preview.workspaceId,
          docKey: preview.docKey,
          moduleId: api.id,
          kind: 'document',
        })
        return {
          ok: true,
          cancelled: true,
          operationId: preview.operationId,
          ...(preview.idempotencyKey ? { idempotencyKey: preview.idempotencyKey } : {}),
          targetUnchanged: true,
          writesPerformed: 0,
          draftPreserved: Boolean(recovered),
          preservedContent: recovered?.payload?.content,
        }
      }

      case 'commitWriteback': {
        if (!isUniStorageEnabled()) {
          return {
            ok: false,
            fallback: true,
            reason: 'UNISTORAGE_DISABLED',
            targetUnchanged: true,
            writesPerformed: 0,
          }
        }
        const operationId = String(req.operationId ?? '')
        const idempotencyKey =
          typeof req.idempotencyKey === 'string' && req.idempotencyKey.trim()
            ? req.idempotencyKey.trim()
            : undefined

        if (
          (operationId && cancelledWritebacks.has(operationId)) ||
          (idempotencyKey && cancelledWritebacks.has(idempotencyKey))
        ) {
          return {
            ok: false,
            code: 'CANCELLED',
            cancelled: true,
            operationId: operationId || undefined,
            ...(idempotencyKey ? { idempotencyKey } : {}),
            targetUnchanged: true,
            writesPerformed: 0,
            message: '该写回操作已取消，离线重试不会执行写入',
          }
        }

        const existingReceipt =
          (operationId ? committedWritebacks.get(`op:${operationId}`) : undefined) ??
          (idempotencyKey ? committedWritebacks.get(`idem:${idempotencyKey}`) : undefined)
        if (existingReceipt) {
          return {
            ok: true,
            committed: true,
            deduplicated: true,
            operationId: existingReceipt.operationId,
            ...(existingReceipt.idempotencyKey ? { idempotencyKey: existingReceipt.idempotencyKey } : {}),
            newRevision: existingReceipt.newRevision,
            value: existingReceipt.value,
            writesPerformed: 0,
          }
        }

        const preview =
          writebackPreviews.get(operationId) ??
          (idempotencyKey
            ? [...writebackPreviews.values()].find((p) => p.idempotencyKey === idempotencyKey)
            : undefined)
        if (!preview) {
          return {
            ok: false,
            code: 'NOT_FOUND',
            writesPerformed: 0,
            message: `未找到待写回预览: ${operationId || idempotencyKey || ''}`,
          }
        }

        const effectiveIdem = idempotencyKey ?? preview.idempotencyKey
        if (
          cancelledWritebacks.has(preview.operationId) ||
          (effectiveIdem && cancelledWritebacks.has(effectiveIdem))
        ) {
          return {
            ok: false,
            code: 'CANCELLED',
            cancelled: true,
            operationId: preview.operationId,
            ...(effectiveIdem ? { idempotencyKey: effectiveIdem } : {}),
            targetUnchanged: true,
            writesPerformed: 0,
            message: '该写回操作已取消，离线重试不会执行写入',
          }
        }

        const flightKey = effectiveIdem ? `idem:${effectiveIdem}` : `op:${preview.operationId}`
        const activeFlight = inFlightWritebacks.get(flightKey)
        if (activeFlight) {
          return activeFlight
        }

        const runCommit = (async () => {
          const dsRes = await readDatasetWithTensor(preview.datasetId, serverUrl)
          if (!dsRes.ok) {
            return {
              ok: false,
              code: dsRes.code === 'GATEWAY_ERROR' ? 'OFFLINE_RETRYABLE' : 'MISSING_SOURCE',
              retryable: dsRes.code === 'GATEWAY_ERROR',
              queuedForRetry: dsRes.code === 'GATEWAY_ERROR',
              message: dsRes.message,
              targetUnchanged: true,
              draftPreserved: true,
              writesPerformed: 0,
            }
          }
          const ds = dsRes.dataset
          const currentRevision = ds.tensorBinding?.revision ?? 1
          const bound = ds.tensorBinding?.elements.find(
            e => e.rowId === preview.rowId && e.columnId === preview.columnId,
          )
          if (!bound || bound.elementId !== preview.elementId) {
            return {
              ok: false,
              code: 'MISSING_SOURCE',
              message: '目标元素已不存在或变更，拒绝写回',
              targetUnchanged: true,
              draftPreserved: true,
              writesPerformed: 0,
            }
          }
          const expectedRevision = typeof req.expectedRevision === 'number' ? req.expectedRevision : preview.baseRevision
          if (currentRevision !== expectedRevision) {
            return {
              ok: false,
              code: 'CONFLICT',
              baseRevision: expectedRevision,
              currentRevision,
              message: `写回冲突（预期 @rev:${expectedRevision}，当前 @rev:${currentRevision}），已保留本地草稿`,
              targetUnchanged: true,
              draftPreserved: true,
              writesPerformed: 0,
            }
          }

          if (
            cancelledWritebacks.has(preview.operationId) ||
            (effectiveIdem && cancelledWritebacks.has(effectiveIdem))
          ) {
            return {
              ok: false,
              code: 'CANCELLED',
              cancelled: true,
              operationId: preview.operationId,
              ...(effectiveIdem ? { idempotencyKey: effectiveIdem } : {}),
              targetUnchanged: true,
              writesPerformed: 0,
              message: '该写回操作已取消，拒绝提交写入',
            }
          }

          const nextRows = ds.rows.map(r =>
            r.id === preview.rowId
              ? { ...r, cells: { ...r.cells, [preview.columnId]: preview.proposedValue } }
              : r,
          )
          const client = getGatewayClient(serverUrl)
          let saveRes: { tensorBinding?: TensorBindingModel } | undefined
          try {
            saveRes = await client.call<{ tensorBinding?: TensorBindingModel }>('dataset', 'save', {
              category: 'tables',
              id: preview.datasetId,
              data: {
                ...ds,
                id: preview.datasetId,
                rows: nextRows,
                updatedAt: Date.now(),
              },
              includeTensor: true,
            })
          } catch (err) {
            return {
              ok: false,
              code: 'OFFLINE_RETRYABLE',
              retryable: true,
              queuedForRetry: true,
              operationId: preview.operationId,
              ...(effectiveIdem ? { idempotencyKey: effectiveIdem } : {}),
              message: err instanceof Error ? err.message : String(err),
              targetUnchanged: true,
              draftPreserved: true,
              writesPerformed: 0,
            }
          }
          const newRevision = saveRes?.tensorBinding?.revision ?? currentRevision + 1
          await documents.saveDocument({
            moduleId: api.id,
            docKey: preview.docKey,
            persist: async () => ({ revision: String(newRevision) }),
          })
          writebackPreviews.delete(preview.operationId)

          const receipt: CommittedWritebackReceipt = {
            operationId: preview.operationId,
            ...(effectiveIdem ? { idempotencyKey: effectiveIdem } : {}),
            newRevision,
            value: preview.proposedValue,
            committedAt: Date.now(),
          }
          committedWritebacks.set(`op:${preview.operationId}`, receipt)
          if (effectiveIdem) {
            committedWritebacks.set(`idem:${effectiveIdem}`, receipt)
          }

          const st = getDocMountedMap(preview.docId).get(preview.nodeId)
          if (st && st.mode === 'live') {
            st.cachedValue = preview.proposedValue
            st.sourceRevision = newRevision
            st.renderedHtml = renderCellPreviewHtml(preview.proposedValue, st.cachedCellType)
          }
          return {
            ok: true,
            committed: true,
            deduplicated: false,
            operationId: preview.operationId,
            ...(effectiveIdem ? { idempotencyKey: effectiveIdem } : {}),
            newRevision,
            value: preview.proposedValue,
            writesPerformed: 1,
          }
        })()

        inFlightWritebacks.set(flightKey, runCommit)
        try {
          return await runCommit
        } finally {
          inFlightWritebacks.delete(flightKey)
        }
      }

      case 'getWritebackDraft': {
        const nodeId = String(req.nodeId ?? '')
        const wsId = bus.getActiveWorkspace()?.workspaceId || 'empty-window'
        const rawUri = writebackDocKeyFor(docId, nodeId)
        const existingDoc = documents.getDocument({ uri: rawUri })
        if (existingDoc) {
          const rec = documents.recoverDraft<{ content: string; uri?: string }>({
            workspaceId: wsId,
            docKey: existingDoc.docKey,
            moduleId: api.id,
            kind: 'document',
          })
          return {
            ok: Boolean(rec),
            docKey: existingDoc.docKey,
            draft: rec?.payload,
            draftVersion: rec?.draftVersion,
          }
        }
        const matches = documents.listRecoverableDrafts({ workspaceId: wsId, moduleId: api.id })
        const hit = matches.find(d => {
          const p = d.payload as { readonly uri?: unknown } | undefined
          return p && p.uri === rawUri
        })
        return {
          ok: Boolean(hit),
          docKey: hit?.docKey ?? rawUri,
          draft: hit?.payload,
          draftVersion: hit?.draftVersion,
        }
      }

      case 'getDocSnapshot': {
        const doc = getOrCreateMapDoc(docId)
        const mounted = [...getDocMountedMap(docId).values()].map(s => ({ ...s }))
        return {
          ok: true,
          docId: doc.id,
          document: doc,
          mounted,
          unistorageEnabled: isUniStorageEnabled(),
          uniditEnabled: isUniditEnabled(),
        }
      }

      case 'exportUm': {
        const doc = getOrCreateMapDoc(docId)
        const raw = serializeUmFile(doc, { format: 'json', modified: 0 })
        return { ok: true, docId: doc.id, content: raw }
      }

      case 'openOfflineUm': {
        const rawContent = String(req.content ?? '')
        if (!rawContent.trim()) {
          return { ok: false, code: 'READBACK_FAILED', message: '离线 .um 内容为空' }
        }
        try {
          const parsed = parseUmFile(rawContent, 'offline.um')
          if (!isMindMapDocument(parsed.document)) {
            return { ok: false, code: 'READBACK_FAILED', message: '离线 .um 文档结构无效' }
          }
          const nodes = parsed.document.root.children.map(child => ({
            id: child.id,
            kind: inferCellKindFromNode(child),
            text: child.text,
            data: child.data,
          }))
          return {
            ok: true,
            offlineVerified: true,
            docId: parsed.document.id,
            title: parsed.document.name,
            nodes,
          }
        } catch (err) {
          return {
            ok: false,
            code: 'READBACK_FAILED',
            message: err instanceof Error ? err.message : String(err),
          }
        }
      }

      case 'getState':
      default:
        return {
          ok: true,
          moduleId,
          canonicalId: api.id,
          unistorageEnabled: isUniStorageEnabled(),
          uniditEnabled: isUniditEnabled(),
          docCount: mapDocs.size,
          pendingWritebacks: writebackPreviews.size,
        }
    }
  })
}
