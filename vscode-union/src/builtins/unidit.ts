import { randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { SubpluginApi } from '@uni/subplugin-sdk'
import { listAllMacros, normalizeMacroPrefix, removeCustomMacroKey } from '../../../vscode-unidit/src/ghost/macroRegistry'
import {
  DEFAULT_SHARED_COMPONENTS,
  roundtripTypeEntry,
  validateSharedTypeEntry,
  type SharedTypeInstance,
  type SharedTypeSchema,
} from '../../../vscode-unidit/src/types/sharedTypeModel'
import {
  applyTypeMetadataEdit,
  deriveTypeSlug,
  formatSlotDescription,
  formatTypeSourceRelPath,
  inferArtifactSourceFromPath,
  parseSlotSpecs,
  removeSlotFromList,
  renderTypeMarkdownTemplate,
  validateSlotInput,
  type UnionTypeSchema,
} from '../../../vscode-unidit/src/types/typeHelpers'
import { buildTypesTreeNodes } from '../../../vscode-unidit/src/types/typesTreeView'
import { renderSharedTypeEditorHtml } from '../../../vscode-unimap/src/sharedTypeEditorView'
import type {
  ManifestModuleRegistryEntry,
  VscodeDisposable,
  VscodeWebviewPanelLike,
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

export const moduleId = 'unidit'
export const canonicalId = 'union.unidit'
export const SHARED_TYPE_PANEL_COMMAND = 'union.sharedTypePanel.openOrFocus'
export const SHARED_TYPE_EDITOR_VIEW_TYPE = 'unimap.sharedTypeEditor'

interface VscodeUiHostFacade {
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
  openSession(input: { readonly moduleId: string; readonly workspaceId: string }): unknown
}

interface TypePanelSelection {
  readonly typeId?: string
  readonly create?: boolean
  readonly addSlot?: boolean
  readonly role?: string
}

function getVscodeApi(): typeof import('vscode') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('vscode') as typeof import('vscode')
  } catch {
    return null
  }
}

function escapeHtml(text: string): string {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function injectHostBanner(html: string, opts: { readonly providerMode: string; readonly message: string }): string {
  const banner = `<div id="union-host-mode-banner" data-provider-mode="${escapeHtml(opts.providerMode)}" style="padding:8px 14px;border-bottom:1px solid var(--border);font-size:12px;">${escapeHtml(opts.message)}</div>`
  return html.replace('<body>', `<body>\n${banner}`)
}

function isModuleEnabledInHost(capabilities: CapabilitiesFacade, targetId: string): boolean {
  const mod = capabilities.getModule(targetId)
  return Boolean(mod && mod.enabled && mod.state !== 'disabled')
}

function extractSelectionArg(arg?: unknown, action?: 'create' | 'edit' | 'addSlot' | 'editSlot'): TypePanelSelection {
  if (typeof arg === 'string' && arg.trim()) {
    return {
      typeId: arg.trim(),
      create: action === 'create',
      addSlot: action === 'addSlot',
    }
  }
  const obj = (arg && typeof arg === 'object' ? arg : {}) as {
    readonly id?: string
    readonly typeId?: string
    readonly type?: { readonly id?: string }
    readonly slot?: { readonly role?: string }
    readonly role?: string
    readonly create?: boolean
    readonly addSlot?: boolean
  }
  return {
    typeId: obj.type?.id ?? obj.typeId ?? obj.id,
    create: obj.create === true || action === 'create',
    addSlot: obj.addSlot === true || action === 'addSlot',
    role: obj.slot?.role ?? obj.role,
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
  const vscodeApi = getVscodeApi()

  let sessionSummary = 'gateway-session:deferred'
  try {
    const bridge = api.hostService<SessionBridgeFacade>('union.sessionBridge')
    const wsId = bus.getActiveWorkspace()?.workspaceId || 'empty-window'
    bridge.openSession({ moduleId, workspaceId: wsId })
    sessionSummary = `gateway-session:scoped(${wsId})`
  } catch {
    // Optional gateway.client capability boundary.
  }

  let ghostTextEnabled = true
  let cachedTypes: UnionTypeSchema[] = []
  let cachedCatalog: TypeCatalogSnapshot | undefined
  let cachedInstances: SharedTypeInstance[] = []
  let activePanel: VscodeWebviewPanelLike | null = null
  let activePanelId: string | undefined
  let activePanelFocusReg: DisposableHandle | undefined
  let activeSelection: TypePanelSelection = {}
  const customMacros: Record<string, string> = {}
  const shelfItems: Array<{ id: string; label: string; tier: 'pinned' | 'current'; pointerId?: string }> = []
  const bindings: Array<{ id: string; srcPointerId?: string; dstRelPath?: string; status: string }> = []
  const panelDisposables: VscodeDisposable[] = []
  const lateDisposables: DisposableHandle[] = []
  const registeredBusCommandHandlers = new Map<string, (...args: unknown[]) => unknown | Promise<unknown>>()
  let busCommandsRegistered = false

  const isUnimapEnabled = (): boolean => isModuleEnabledInHost(capabilities, 'union.unimap')
  const providerModeForHost = (): 'shared-gateway' | 'local-fallback' =>
    isUnimapEnabled() ? (cachedCatalog?.providerMode ?? 'shared-gateway') : 'local-fallback'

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

  const clearPanelResources = () => {
    for (const d of panelDisposables.splice(0).reverse()) {
      try {
        d.dispose()
      } catch {
        // ignore
      }
    }
    if (activePanelFocusReg) {
      try {
        activePanelFocusReg.dispose()
      } catch {
        // ignore
      }
      activePanelFocusReg = undefined
    }
    activePanel = null
    activePanelId = undefined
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
    if (activePanel) {
      const panelToClose = activePanel
      clearPanelResources()
      try {
        panelToClose.dispose()
      } catch {
        // ignore
      }
    } else {
      clearPanelResources()
    }
  })

  const refreshCatalogFromHost = async (typeId?: string): Promise<TypeCatalogSnapshot> => {
    const preferFallback = !isUnimapEnabled()
    const snap = await typeEditor.openOrRefresh({
      typeId,
      panelId: activePanelId,
      preferFallback,
    })
    cachedCatalog = snap
    cachedTypes = snap.types as unknown as UnionTypeSchema[]
    return snap
  }

  const postToPanel = (message: unknown): void => {
    if (!activePanel) return
    void activePanel.webview.postMessage?.(message)
  }

  // Subscribe to SharedTypeEditorService events on behalf of union.unidit; cleaned up on disable.
  // Never call openOrRefresh() inside 'catalog-loaded' (that would recurse infinitely).
  api.registerDisposable(
    typeEditor.subscribe(api.id, evt => {
      if (evt.type === 'catalog-updated' && evt.catalog) {
        cachedCatalog = evt.catalog
        cachedTypes = evt.catalog.types as unknown as UnionTypeSchema[]
        if (activePanel) {
          postToPanel({
            type: 'catalog',
            entries: cachedCatalog.types,
            components: DEFAULT_SHARED_COMPONENTS,
            instances: cachedInstances,
            pending: cachedCatalog.pending,
            revisions: cachedCatalog.revisions,
            providerMode: providerModeForHost(),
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
      cachedTypes = []
      if (activePanel) {
        void refreshCatalogFromHost(activeSelection.typeId).then(snap => {
          postToPanel({
            type: 'catalog',
            entries: snap.types,
            components: DEFAULT_SHARED_COMPONENTS,
            instances: cachedInstances,
            pending: snap.pending,
            revisions: snap.revisions,
            providerMode: providerModeForHost(),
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
      const snap = await refreshCatalogFromHost(activeSelection.typeId)
      const typeId = activeSelection.typeId ?? snap.types[0]?.id
      const drafts = typeEditor.listDrafts()
      postToPanel({
        type: 'init',
        typeId,
        create: activeSelection.create,
        role: activeSelection.role,
        addSlot: activeSelection.addSlot,
        entries: snap.types,
        components: DEFAULT_SHARED_COMPONENTS,
        instances: cachedInstances,
        pending: snap.pending,
        revisions: snap.revisions,
        versions: typeEditor.generations(),
        drafts,
        providerMode: providerModeForHost(),
      })
      activeSelection = {}
      return
    }

    if (msg.type === 'open-source') {
      const targetId = msg.typeId ?? activeSelection.typeId ?? cachedTypes[0]?.id ?? 'concept'
      const rel = formatTypeSourceRelPath({ id: targetId })
      const wsRoot = bus.getActiveWorkspace()?.workspaceRoot
      const fullPath = wsRoot ? path.join(wsRoot, rel) : rel
      if (ui.openWithDefaultEditor) {
        await ui.openWithDefaultEditor(fullPath)
      }
      return
    }

    if (!msg.typeId) return

    if (msg.type === 'select') {
      typeEditor.selectType(msg.typeId, activePanelId)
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
          panelId: activePanelId,
          preferFallback: !isUnimapEnabled(),
        })
        cachedCatalog = receipt.catalog
        cachedTypes = receipt.catalog.types as unknown as UnionTypeSchema[]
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
          providerMode: receipt.catalog.providerMode,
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
          panelId: activePanelId,
          retry: true,
          preferFallback: !isUnimapEnabled(),
        })
        cachedCatalog = receipt.catalog
        cachedTypes = receipt.catalog.types as unknown as UnionTypeSchema[]
        postToPanel({
          type: 'saved',
          typeId: msg.typeId,
          version: receipt.generation,
          entry: receipt.catalog.types.find(t => t.id === msg.typeId),
          revision: receipt.revision,
          providerMode: receipt.catalog.providerMode,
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

  const openOrFocusLocalTypePanel = async (
    selection: TypePanelSelection,
  ): Promise<{
    readonly ok: boolean
    readonly reused: boolean
    readonly panelId: string
    readonly ownerModuleId: string
    readonly providerMode: 'shared-gateway' | 'local-fallback'
    readonly fallbackReason?: string
    readonly activeTypeId?: string
  }> => {
    const unimapEnabled = isUnimapEnabled()
    const snap = await refreshCatalogFromHost(selection.typeId)
    const targetTypeId = selection.typeId ?? snap.types[0]?.id
    if (targetTypeId) {
      typeEditor.selectType(targetTypeId, activePanelId)
      selectionSvc.emitSelection({
        kind: 'type',
        typeId: targetTypeId,
        itemIds: [targetTypeId],
        primaryId: targetTypeId,
      })
    }

    const modeBanner = unimapEnabled
      ? snap.providerMode === 'local-fallback' ? '共享类型编辑器 · 保存在本机当前工作区的独立类型目录' : `共享类型编辑器 · ${sessionSummary}`
      : 'UniMap 在当前工作区已停用：已切换至 UniDit 本地回退编辑模式 (local-fallback)'
    if (activePanel) {
      postToPanel({ type: 'host-mode', providerMode: unimapEnabled ? snap.providerMode : 'local-fallback',
        message: modeBanner, fallbackReason: unimapEnabled ? undefined : 'UNIMAP_DISABLED' })
      activeSelection = selection
      activePanel.reveal?.(undefined, false)
      postToPanel({ type: 'catalog', entries: snap.types, instances: cachedInstances, revisions: snap.revisions,
        pending: snap.pending, versions: typeEditor.generations(), components: DEFAULT_SHARED_COMPONENTS })
      postToPanel({
        type: 'select',
        typeId: targetTypeId,
        create: selection.create,
        addSlot: selection.addSlot,
        role: selection.role,
      })
      return {
        ok: true,
        reused: true,
        panelId: activePanelId!,
        ownerModuleId: api.id,
        providerMode: unimapEnabled ? snap.providerMode : 'local-fallback',
        ...(unimapEnabled ? {} : { fallbackReason: 'UNIMAP_DISABLED' }),
        activeTypeId: targetTypeId,
      }
    }

    const panelId = 'unidit.sharedTypePanel'
    activePanelId = panelId
    activeSelection = selection

    const panel = ui.openSkeletonPanel({
      moduleId,
      viewType: SHARED_TYPE_EDITOR_VIEW_TYPE,
      title: unimapEnabled ? '类型编辑器' : '类型编辑器（UniDit 本地回退）',
      html: '<html></html>',
    })
    activePanel = panel
    panel.webview.options = { enableScripts: true }

    if (panel.webview.onDidReceiveMessage) {
      panelDisposables.push(
        panel.webview.onDidReceiveMessage(raw => handlePanelMessage(raw)),
      )
    }
    panelDisposables.push(
      panel.onDidDispose(() => {
        clearPanelResources()
      }),
    )

    if (capabilities.getModule(api.id)?.state === 'active') {
      activePanelFocusReg = commands.registerCommand({
        id: SHARED_TYPE_PANEL_COMMAND,
        ownerModuleId: api.id,
        handler: async (rawSel?: unknown) => openOrFocusLocalTypePanel(extractSelectionArg(rawSel)),
      })
    }

    const nonce = randomBytes(16).toString('base64')
    const baseHtml = renderSharedTypeEditorHtml({ nonce })
    panel.webview.html = injectHostBanner(baseHtml, {
      providerMode: unimapEnabled ? snap.providerMode : 'local-fallback',
      message: modeBanner,
    })

    return {
      ok: true,
      reused: false,
      panelId,
      ownerModuleId: api.id,
      providerMode: unimapEnabled ? snap.providerMode : 'local-fallback',
      ...(unimapEnabled ? {} : { fallbackReason: 'UNIMAP_DISABLED' }),
      activeTypeId: targetTypeId,
    }
  }

  const openSharedOrFallbackEditor = async (
    arg?: unknown,
    action: 'create' | 'edit' | 'addSlot' | 'editSlot' = 'edit',
  ) => {
    ensureBusCommandsRegistered()
    const selection = extractSelectionArg(arg, action)
    const unimapMod = capabilities.getModule('union.unimap')
    if (unimapMod && unimapMod.enabled && unimapMod.state !== 'disabled') {
      const focusRes = await commands.forwardCommand<{
        readonly ok: boolean
        readonly reused: boolean
        readonly panelId: string
        readonly ownerModuleId: string
        readonly providerMode: 'shared-gateway' | 'local-fallback'
        readonly activeTypeId?: string
      }>(api.id, SHARED_TYPE_PANEL_COMMAND, [selection], { allowFallback: false })
      if (focusRes.ok && focusRes.value) {
        return { ...focusRes.value, delegatedTo: focusRes.value.ownerModuleId }
      }

      if (unimapMod.state === 'active') {
        const fwd = await commands.forwardCommand<Record<string, unknown>>(
          api.id,
          'unimap.editNodeTypes',
          [selection],
          { allowFallback: false },
        )
        if (fwd.ok && fwd.value) {
          return { ...fwd.value, delegatedTo: 'union.unimap' }
        }
      }

      if (vscodeApi?.commands?.executeCommand) {
        const res = await vscodeApi.commands.executeCommand('unimap.editNodeTypes', selection)
        return {
          ok: true,
          delegatedTo: 'union.unimap',
          result: res,
        }
      }
    }

    return openOrFocusLocalTypePanel(selection)
  }

  const registerCmd = (id: string, handler: (...args: unknown[]) => unknown | Promise<unknown>) => {
    const wrapped = (...args: unknown[]) => {
      ensureBusCommandsRegistered()
      return handler(...args)
    }
    api.registerContribution('command', id, wrapped)
    registeredBusCommandHandlers.set(id, wrapped)
  }

  // ---------- Views ----------
  api.registerContribution('view', 'unidit.types', async (element?: unknown) => {
    const node = element as { readonly children?: unknown[] } | undefined
    if (node && Array.isArray(node.children)) {
      return node.children
    }
    const snap = await refreshCatalogFromHost()
    return buildTypesTreeNodes(snap.types as unknown as UnionTypeSchema[], 'online')
  })

  api.registerContribution('view', 'unidit.pinnedShelf', () => {
    if (shelfItems.length === 0) {
      return [{ id: 'unidit.pinnedShelf:empty', label: '暂无暂存条目', description: sessionSummary }]
    }
    return shelfItems.map(item => ({
      id: `shelf:${item.id}`,
      label: item.label,
      description: item.tier,
      contextValue: `shelf:${item.tier}`,
    }))
  })

  api.registerContribution('view', 'unidit.bindings', () => {
    if (bindings.length === 0) {
      return [{ id: 'unidit.bindings:empty', label: '暂无活动绑定', description: sessionSummary }]
    }
    return bindings.map(b => ({
      id: `binding:${b.id}`,
      label: b.dstRelPath ?? b.id,
      description: b.status,
      contextValue: 'binding:two-way-lens',
    }))
  })

  api.registerContribution('view', 'unidit.macros', () =>
    listAllMacros(customMacros).map(m => ({
      id: `macro:${m.prefix}`,
      label: m.name,
      description: m.prefix,
      contextValue: m.isCustom ? 'macro:custom' : 'macro:builtin',
    })),
  )

  // ---------- Languages ----------
  for (const langId of meta.registry.languages) {
    api.registerContribution('language', langId, (docUri?: unknown) => ({
      ok: true,
      moduleId,
      languageId: langId,
      uri: typeof docUri === 'string' ? docUri : null,
      providerMode: providerModeForHost(),
    }))
  }

  // ---------- Type Editor & Hub Commands ----------
  registerCmd('unidit.types.refresh', async () => {
    const snap = await refreshCatalogFromHost()
    return {
      ok: true,
      moduleId,
      types: snap.types,
      revisions: snap.revisions,
      pending: snap.pending,
      providerMode: providerModeForHost(),
    }
  })

  registerCmd('unidit.types.create', async (arg?: unknown) => openSharedOrFallbackEditor(arg, 'create'))
  registerCmd('unidit.types.edit', async (arg?: unknown) => openSharedOrFallbackEditor(arg, 'edit'))
  registerCmd('unidit.types.addSlot', async (arg?: unknown) => openSharedOrFallbackEditor(arg, 'addSlot'))
  registerCmd('unidit.types.editSlot', async (arg?: unknown) => openSharedOrFallbackEditor(arg, 'editSlot'))

  registerCmd('unidit.types.removeSlot', async (arg?: unknown) => {
    const req = (arg && typeof arg === 'object' ? arg : {}) as {
      readonly typeId?: string
      readonly role?: string
      readonly version?: number
    }
    const snap = await refreshCatalogFromHost(req.typeId)
    const target = snap.types.find(t => t.id === (req.typeId ?? snap.types[0]?.id))
    if (!target || !req.role) {
      return { ok: false, reason: 'MISSING_TARGET_OR_ROLE', moduleId }
    }
    const nextSlots = removeSlotFromList(target.slots as unknown as UnionTypeSchema['slots'], req.role)
    const nextEntry: TypeSchema = {
      ...target,
      slots: nextSlots as unknown as TypeSchema['slots'],
    }
    const prevDraft = typeEditor.getDraft(target.id)
    const nextVersion = req.version ?? (prevDraft ? prevDraft.payload.version + 1 : 1)
    typeEditor.selectType(target.id, activePanelId)
    typeEditor.stageDraft({
      typeId: target.id,
      entry: nextEntry,
      version: nextVersion,
    })
    const receipt = await typeEditor.saveType({
      typeId: target.id,
      panelId: activePanelId,
      preferFallback: !isUnimapEnabled(),
    })
    return { ok: true, moduleId, receipt }
  })

  registerCmd('unidit.types.delete', async (arg?: unknown) => ({
    ok: true,
    moduleId,
    commandId: 'unidit.types.delete',
    typeId: typeof arg === 'string' ? arg : (arg as { id?: string } | undefined)?.id,
  }))

  registerCmd('unidit.types.resetBuiltins', async () => {
    const snap = await refreshCatalogFromHost()
    return { ok: true, moduleId, commandId: 'unidit.types.resetBuiltins', types: snap.types }
  })

  registerCmd('unidit.types.insertTemplate', async (arg?: unknown) => {
    const snap = await refreshCatalogFromHost()
    const targetId = typeof arg === 'string' ? arg : (arg as { type?: { id?: string }; id?: string } | undefined)?.type?.id ?? (arg as { id?: string } | undefined)?.id ?? snap.types[0]?.id
    const found = (snap.types as unknown as UnionTypeSchema[]).find(t => t.id === targetId)
    if (!found) return { ok: false, reason: 'TYPE_NOT_FOUND', moduleId }
    return {
      ok: true,
      moduleId,
      typeId: found.id,
      markdown: renderTypeMarkdownTemplate(found),
    }
  })

  registerCmd('unidit.types.projectToAnki', async (arg?: unknown) => ({
    ok: true,
    moduleId,
    target: 'uat',
    typeId: typeof arg === 'string' ? arg : (arg as { id?: string } | undefined)?.id,
  }))

  registerCmd('unidit.types.projectToUniMap', async (arg?: unknown) => ({
    ok: true,
    moduleId,
    target: 'umt',
    typeId: typeof arg === 'string' ? arg : (arg as { id?: string } | undefined)?.id,
  }))

  registerCmd('unidit.types.extractFromArtifact', async (arg?: unknown) => {
    const filePath = typeof arg === 'string' ? arg : (arg as { filePath?: string } | undefined)?.filePath ?? ''
    return {
      ok: true,
      moduleId,
      source: inferArtifactSourceFromPath(filePath),
      filePath,
    }
  })

  registerCmd('unidit.types.openSourceFile', async (arg?: unknown) => {
    const typeId = typeof arg === 'string' ? arg : (arg as { id?: string; type?: { id?: string } } | undefined)?.type?.id ?? (arg as { id?: string } | undefined)?.id ?? cachedTypes[0]?.id ?? 'concept'
    const relPath = formatTypeSourceRelPath({ id: typeId })
    const wsRoot = bus.getActiveWorkspace()?.workspaceRoot
    const absPath = wsRoot ? path.join(wsRoot, relPath) : relPath
    if (fs.existsSync(absPath) && ui.openWithDefaultEditor) {
      await ui.openWithDefaultEditor(absPath)
    }
    return { ok: true, moduleId, relPath, absPath, exists: fs.existsSync(absPath) }
  })

  // ---------- Remaining Declared Commands ----------
  const handled = new Set<string>([
    'unidit.types.refresh',
    'unidit.types.create',
    'unidit.types.edit',
    'unidit.types.addSlot',
    'unidit.types.editSlot',
    'unidit.types.removeSlot',
    'unidit.types.delete',
    'unidit.types.resetBuiltins',
    'unidit.types.insertTemplate',
    'unidit.types.projectToAnki',
    'unidit.types.projectToUniMap',
    'unidit.types.extractFromArtifact',
    'unidit.types.openSourceFile',
  ])

  registerCmd('unidit.toggleGhostText', async () => {
    ghostTextEnabled = !ghostTextEnabled
    return { ok: true, moduleId, ghostTextEnabled }
  })
  handled.add('unidit.toggleGhostText')

  registerCmd('unidit.macros.add', async (prefix?: unknown, template?: unknown) => {
    if (typeof prefix === 'string' && prefix.trim() && typeof template === 'string') {
      const normalized = normalizeMacroPrefix(prefix)
      customMacros[normalized] = template
      return { ok: true, moduleId, prefix: normalized }
    }
    return { ok: true, moduleId, macros: listAllMacros(customMacros) }
  })
  handled.add('unidit.macros.add')

  registerCmd('unidit.macros.delete', async (prefix?: unknown) => {
    if (typeof prefix === 'string' && prefix.trim()) {
      const next = removeCustomMacroKey(customMacros, normalizeMacroPrefix(prefix))
      for (const k of Object.keys(customMacros)) delete customMacros[k]
      Object.assign(customMacros, next)
    }
    return { ok: true, moduleId, macros: listAllMacros(customMacros) }
  })
  handled.add('unidit.macros.delete')

  for (const cmdId of meta.registry.commands) {
    if (handled.has(cmdId)) continue
    registerCmd(cmdId, async (...args: unknown[]) => ({
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: cmdId,
      argsCount: args.length,
      providerMode: providerModeForHost(),
      sessionSummary,
    }))
  }

  // ---------- Programmatic Session Event Bridge ----------
  api.registerContribution('event', 'unidit.typeSession', async (rawAction?: unknown) => {
    const req = (rawAction && typeof rawAction === 'object' ? rawAction : { action: 'getState' }) as {
      readonly action?: string
      readonly typeId?: string
      readonly entry?: SharedTypeSchema
      readonly version?: number
      readonly revision?: string
      readonly retry?: boolean
      readonly metadataEdit?: { readonly name: string; readonly description?: string }
      readonly slotSpecs?: string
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
        return openSharedOrFallbackEditor({ typeId: req.typeId }, 'edit')
      case 'getCatalog': {
        const snap = await refreshCatalogFromHost(req.typeId)
        return { ...snap, effectiveProviderMode: providerModeForHost(), unimapEnabled: isUnimapEnabled() }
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
        if (activePanelId || req.typeId || entry.id) {
          typeEditor.selectType(req.typeId ?? entry.id, activePanelId)
        }
        const saved = typeEditor.stageDraft({
          typeId: req.typeId ?? entry.id,
          entry: roundtripTypeEntry(entry) as unknown as TypeSchema,
          version: req.version ?? 1,
          revision: req.revision,
        })
        return { ok: true, draft: saved }
      }
      case 'saveType': {
        const targetId = req.typeId ?? activeSelection.typeId ?? cachedTypes[0]?.id ?? ''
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
          panelId: activePanelId,
          retry: req.retry,
          preferFallback: !isUnimapEnabled(),
        })
        cachedCatalog = receipt.catalog
        cachedTypes = receipt.catalog.types as unknown as UnionTypeSchema[]
        return { ok: true, receipt }
      }
      case 'getDraft':
        return typeEditor.getDraft(req.typeId!)
      case 'discardDraft':
        return typeEditor.discardDraft(req.typeId!)
      case 'parseSlots':
        return {
          error: req.slotSpecs ? validateSlotInput(req.slotSpecs, true) : undefined,
          slots: req.slotSpecs ? parseSlotSpecs(req.slotSpecs) : [],
        }
      case 'applyMetadataEdit': {
        const base = cachedTypes.find(t => t.id === req.typeId)
        if (!base || !req.metadataEdit) return { ok: false }
        return { ok: true, updated: applyTypeMetadataEdit(base, req.metadataEdit), slotDesc: base.slots[0] ? formatSlotDescription(base.slots[0]) : undefined }
      }
      case 'requestDocPreview': {
        return documents.requestPreview({
          moduleId: api.id,
          docKey: req.docKey!,
          panelId: activePanelId,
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
          unimapEnabled: isUnimapEnabled(),
          providerMode: providerModeForHost(),
          fallbackReason: isUnimapEnabled() ? undefined : 'UNIMAP_DISABLED',
          panelOpen: Boolean(activePanel),
          panelId: activePanelId,
          ghostTextEnabled,
          deriveTypeSlugExample: deriveTypeSlug('Concept'),
          cachedTypeCount: cachedTypes.length,
        }
    }
  })
}
