import { randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { SubpluginApi } from '@uni/subplugin-sdk'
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
import type { TypeDraftPayload, TypeSessionEvent } from '../services/typeEditorService.js'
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
  getDraft(typeId: string): DraftRecord<TypeDraftPayload> | undefined
  saveType(input: {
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

function renderSimplePanelHtml(title: string, lines: readonly string[]): string {
  const items = lines.map(l => `<li>${escapeHtml(l)}</li>`).join('')
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,sans-serif;padding:16px;">
  <h2>${escapeHtml(title)}</h2>
  <ul>${items}</ul>
</body>
</html>`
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
  try {
    const bridge = api.hostService<SessionBridgeFacade>('union.sessionBridge')
    const wsId = bus.getActiveWorkspace()?.workspaceId || 'empty-window'
    bridge.openSession({ moduleId, workspaceId: wsId })
    sessionSummary = `gateway-session:scoped(${wsId})`
  } catch {
    // Optional gateway.client capability boundary.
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

  const buildDraftsForInit = (catalog: TypeCatalogSnapshot) => {
    const ids = new Set<string>(catalog.types.map(t => t.id))
    if (currentSelection.typeId) ids.add(currentSelection.typeId)
    const out: Array<TypeDraftPayload & { draftVersion: number }> = []
    for (const id of ids) {
      const rec = typeEditor.getDraft(id)
      if (rec) {
        out.push({ ...rec.payload, draftVersion: rec.draftVersion })
      }
    }
    return out
  }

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
      message: `UniMap · UniDit 共享类型编辑会话 (${sessionSummary})`,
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
      if (evt.type === 'saved' || evt.type === 'catalog-updated') {
        if (cachedCatalog && sharedPanel) {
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
      readonly revision?: string
    }

    if (msg.type === 'ready') {
      const snap = await refreshCatalog(currentSelection.typeId)
      const typeId = currentSelection.typeId ?? snap.types[0]?.id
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
        versions: {},
        drafts: buildDraftsForInit(snap),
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
      const existing = typeEditor.getDraft(msg.typeId)
      const normalized = roundtripTypeEntry(msg.entry) as unknown as TypeSchema
      if (!existing || msg.version > existing.payload.version) {
        typeEditor.stageDraft({
          typeId: msg.typeId,
          entry: normalized,
          version: msg.version,
          revision: msg.revision,
        })
      } else if (
        existing.payload.version === msg.version &&
        !isDeepStrictEqual(existing.payload.entry, normalized)
      ) {
        postToPanel({
          type: 'status',
          typeId: msg.typeId,
          version: msg.version,
          state: 'error',
          code: 'CONFLICT',
          message: '相同草稿版本存在不一致内容',
        })
        return
      }

      try {
        const receipt = await typeEditor.saveType({
          typeId: msg.typeId,
          panelId: sharedPanelId,
          preferFallback: !isUniditEnabled(),
        })
        cachedCatalog = receipt.catalog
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
        postToPanel({
          type: 'saved',
          typeId: msg.typeId,
          version: msg.version ?? 0,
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
      // Update banner if UniDit enablement state changed since panel creation
      updatePanelHtmlBanner()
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
  api.registerContribution('view', 'unimap.maps', () => [
    {
      id: 'unimap.maps:root',
      label: 'UniMap Vault',
      description: isUniditEnabled() ? 'Shared Types Ready' : 'Local Fallback Mode',
    },
  ])

  for (const webviewId of ['unimap.toolbar', 'unimap.bottomShelf']) {
    api.registerContribution('view', webviewId, (rawView: unknown) => {
      const wv = rawView as VscodeWebviewViewLike
      wv.webview.options = { enableScripts: false }
      wv.webview.html = renderSimplePanelHtml(`UniMap · ${webviewId}`, [
        `canonicalId: ${api.id}`,
        `uniditEnabled: ${String(isUniditEnabled())}`,
        sessionSummary,
      ])
      return { ok: true, viewId: webviewId }
    })
  }

  for (const ceType of meta.registry.customEditors) {
    api.registerContribution('customEditor', ceType, (rawPayload: unknown) => {
      const payload = rawPayload as { readonly uri: string; readonly webviewPanel: VscodeWebviewPanelLike }
      payload.webviewPanel.webview.options = { enableScripts: false }
      payload.webviewPanel.webview.html = renderSimplePanelHtml(`UniMap · ${ceType}`, [
        `uri: ${payload.uri}`,
        `providerMode: ${effectiveMode()}`,
        sessionSummary,
      ])
      return { ok: true, viewType: ceType, uri: payload.uri }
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
    const query = normalizePointerInput(typeof arg === 'string' ? arg : '')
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

  registerCmd('unimap.openAsText', async (arg?: unknown) => {
    const uri = typeof arg === 'string' ? arg : bus.getActiveDocument()?.uri
    if (uri && ui.openWithDefaultEditor) {
      await ui.openWithDefaultEditor(uri)
    }
    return { ok: true, moduleId, uri }
  })

  registerCmd('unimap.open', async () => {
    const panel = ui.openSkeletonPanel({
      moduleId,
      viewType: 'unimap',
      title: 'UniMap',
      html: renderSimplePanelHtml('UniMap', [
        `canonicalId: ${api.id}`,
        `uniditEnabled: ${String(isUniditEnabled())}`,
        sessionSummary,
      ]),
    })
    extraPanels.add(panel)
    panel.onDidDispose(() => extraPanels.delete(panel))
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
    'unimap.openAsText',
    'unimap.open',
  ])

  for (const cmdId of meta.registry.commands) {
    if (handled.has(cmdId)) continue
    registerCmd(cmdId, async (...args: unknown[]) => ({
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: cmdId,
      argsCount: args.length,
      providerMode: effectiveMode(),
      uniditEnabled: isUniditEnabled(),
      sessionSummary,
    }))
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
}
