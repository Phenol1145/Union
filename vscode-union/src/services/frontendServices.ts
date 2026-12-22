import * as os from 'node:os'
import * as path from 'node:path'
import { WorkspaceDocumentBus } from './contextBus.js'
import { DraftRecoveryService } from './draftRecovery.js'
import { KeybindingPriorityService } from './keybindingService.js'
import { ModuleCapabilityRegistry } from './moduleRegistry.js'
import {
  SharedDocumentPreviewService,
  SharedTypeEditorService,
  type TypeSessionEvent,
} from './typeEditorService.js'
import { WebviewOperationFence, type IssueFenceOptions } from './webviewFence.js'
import {
  FrontendServiceError,
  sanitizeServiceMessage,
  type CommandForwardResult,
  type CommandRegistrationInput,
  type DisableImpactReport,
  type DisposableHandle,
  type DocumentIdentityInput,
  type DocumentOpenInput,
  type DocumentSnapshot,
  type DraftRecord,
  type DraftScope,
  type FenceCheckOptions,
  type FenceDecision,
  type FenceToken,
  type FocusInput,
  type FocusSnapshot,
  type HostServiceRegistration,
  type KeybindingContext,
  type KeybindingRegistrationInput,
  type KeyPressInput,
  type KeyResolutionResult,
  type ModuleLifecycleState,
  type ModuleManifestDescriptor,
  type ModuleRuntimeSnapshot,
  type PanelOpenInput,
  type PanelRestoreResult,
  type PanelSnapshot,
  type SelectionInput,
  type SelectionSnapshot,
  type SharedTypeBackend,
  type SharedTypeSaveReceipt,
  type SubpluginCapability,
  type TypeCatalogSnapshot,
  type TypeSchema,
  type WorkspaceInput,
  type WorkspaceSnapshot,
} from './types.js'

export * from './types.js'
export { WorkspaceDocumentBus, canonicalDocIdentity, extractFileName } from './contextBus.js'
export { DraftRecoveryService } from './draftRecovery.js'
export { KeybindingPriorityService, normalizeKeyChord } from './keybindingService.js'
export { ModuleCapabilityRegistry } from './moduleRegistry.js'
export {
  SharedDocumentPreviewService,
  SharedTypeEditorService,
  type PreviewRenderPayload,
  type TypeDraftPayload,
  type TypeSessionEvent,
} from './typeEditorService.js'
export { WebviewOperationFence, type FencedExecutionResult, type IssueFenceOptions } from './webviewFence.js'

export interface CreateFrontendServicesOptions {
  readonly initialWorkspace?: WorkspaceInput
  readonly draftStorageDir?: string
  readonly typeBackend?: SharedTypeBackend
  readonly typeFallbackBackend?: SharedTypeBackend
  readonly endpoint?: string
}

export interface FrontendHostServicesBundle {
  readonly bus: WorkspaceDocumentBus
  readonly fence: WebviewOperationFence
  readonly drafts: DraftRecoveryService
  readonly keybindings: KeybindingPriorityService
  readonly modules: ModuleCapabilityRegistry
  readonly typeEditor: SharedTypeEditorService
  readonly documents: SharedDocumentPreviewService
  toSubpluginHostServices(): Readonly<Record<string, HostServiceRegistration>>
  dispose(): Promise<void>
}

function createDefaultTypeBackend(): SharedTypeBackend {
  const catalogs = new Map<string, TypeCatalogSnapshot>()
  return {
    async getCatalog(workspaceId: string, endpoint: string): Promise<TypeCatalogSnapshot> {
      const key = `${endpoint}::${workspaceId}`
      const existing = catalogs.get(key)
      if (existing) return existing
      const initial: TypeCatalogSnapshot = {
        workspaceId,
        endpoint,
        filePath: 'UniMap/node-types.umt',
        types: [],
        revisions: {},
        pending: [],
        diagnostics: {},
        providerMode: 'local-fallback',
      }
      catalogs.set(key, initial)
      return initial
    },
    async saveType(params): Promise<SharedTypeSaveReceipt> {
      const key = `${params.endpoint}::${params.workspaceId}`
      const current = await this.getCatalog(params.workspaceId, params.endpoint)
      const head = Object.hasOwn(current.revisions, params.typeId) ? current.revisions[params.typeId] : 'new'
      if (head !== params.revision) {
        return {
          status: 'conflict',
          workspaceId: params.workspaceId,
          endpoint: params.endpoint,
          typeId: params.typeId,
          requestId: params.requestId,
          generation: params.generation,
          revision: head,
          catalog: current,
          message: '类型版本冲突，已保留本地草稿',
        }
      }
      const nextRev = `rev-${Date.now()}-${params.generation}`
      const nextTypes = params.type
        ? [...current.types.filter(t => t.id !== params.typeId), params.type]
        : [...current.types]
      const nextCatalog: TypeCatalogSnapshot = {
        ...current,
        types: nextTypes,
        revisions: { ...current.revisions, [params.typeId]: nextRev },
        pending: current.pending.filter(id => id !== params.typeId),
      }
      catalogs.set(key, nextCatalog)
      return {
        status: 'saved',
        workspaceId: params.workspaceId,
        endpoint: params.endpoint,
        typeId: params.typeId,
        requestId: params.requestId,
        generation: params.generation,
        revision: nextRev,
        catalog: nextCatalog,
      }
    },
  }
}

export function createFrontendServices(
  options: CreateFrontendServicesOptions = {},
): FrontendHostServicesBundle {
  const bus = new WorkspaceDocumentBus(options.initialWorkspace)
  const draftDir = options.draftStorageDir ?? path.join(os.tmpdir(), `union-frontend-drafts-${process.pid}`)
  const drafts = new DraftRecoveryService(draftDir)

  let modulesRef: ModuleCapabilityRegistry | undefined
  const isModuleActive = (moduleId: string): boolean => {
    if (moduleId === 'host' || moduleId === 'union.sharedTypeEditor') return true
    return modulesRef ? modulesRef.isModuleActive(moduleId) : true
  }

  const fence = new WebviewOperationFence(bus, isModuleActive)
  const keybindings = new KeybindingPriorityService(isModuleActive)
  const modules = new ModuleCapabilityRegistry({ bus, fence, keybindings, drafts })
  modulesRef = modules

  const typeEditor = new SharedTypeEditorService({
    bus,
    drafts,
    backend: options.typeBackend ?? createDefaultTypeBackend(),
    fallbackBackend: options.typeFallbackBackend,
    endpoint: options.endpoint,
  })
  modules.addCleanupHook(moduleId => {
    typeEditor.disposeByModule(moduleId)
  })

  const documents = new SharedDocumentPreviewService({ bus, fence, drafts })

  /**
   * Build capability-gated host service registrations consumable directly by
   * `@uni/subplugin-sdk`'s `createFrontendHost({ hostServices })`.
   * Zero admin tokens, secrets, Cordis Contexts, or backend engines are ever exposed.
   */
  function toSubpluginHostServices(): Readonly<Record<string, HostServiceRegistration>> {
    return Object.freeze({
      'union.contextBus': Object.freeze({
        requiredCapability: 'view.render' as SubpluginCapability,
        allowedBoundaries: ['builtin', 'dynamic'] as const,
        service: Object.freeze({
          getActiveWorkspace: () => bus.activeWorkspace,
          getActiveDocument: () => bus.activeDocument,
          getActiveSelection: () => bus.activeSelection,
          getActiveFocus: () => bus.activeFocus,
          subscribeWorkspace: (moduleId: string, fn: (ws: WorkspaceSnapshot) => void) =>
            bus.subscribeWorkspace(moduleId, fn),
          subscribeDocument: (
            moduleId: string,
            fn: (evt: { event: string; document: DocumentSnapshot; activeEpoch: number }) => void,
          ) => bus.subscribeDocument(moduleId, fn),
          subscribeSelection: (moduleId: string, fn: (sel: SelectionSnapshot) => void) =>
            bus.subscribeSelection(moduleId, fn),
          subscribeFocus: (moduleId: string, fn: (focus: FocusSnapshot) => void) =>
            bus.subscribeFocus(moduleId, fn),
        }),
      }),
      'union.selection': Object.freeze({
        requiredCapability: 'selection.emit' as SubpluginCapability,
        allowedBoundaries: ['builtin', 'dynamic'] as const,
        service: Object.freeze({
          emitSelection: (input: SelectionInput) => bus.setSelection(input),
          getSelection: () => bus.activeSelection,
        }),
      }),
      'union.webviewFence': Object.freeze({
        requiredCapability: 'view.render' as SubpluginCapability,
        allowedBoundaries: ['builtin', 'dynamic'] as const,
        service: Object.freeze({
          issueToken: (opts: IssueFenceOptions) => fence.issueToken(opts),
          validateToken: (token: FenceToken, opts?: FenceCheckOptions) => fence.validateToken(token, opts),
          cancel: (requestId: string, reason?: string) => fence.cancel(requestId, reason),
          guardAsync: <T, R = T>(
            token: FenceToken,
            work: (signal: AbortSignal) => Promise<T>,
            commit: (value: T) => R | Promise<R>,
            opts?: FenceCheckOptions,
          ) => fence.guardAsync(token, work, commit, opts),
        }),
      }),
      'union.capabilities': Object.freeze({
        requiredCapability: 'view.render' as SubpluginCapability,
        allowedBoundaries: ['builtin', 'dynamic'] as const,
        service: Object.freeze({
          discoverModules: (filter?: { state?: ModuleLifecycleState; boundary?: 'builtin' | 'dynamic'; capability?: SubpluginCapability }) =>
            modules.discoverModules(filter),
          getModule: (moduleId: string) => modules.getModule(moduleId),
          hasCapability: (moduleId: string, cap: SubpluginCapability) => modules.hasCapability(moduleId, cap),
          findModulesWithCapability: (cap: SubpluginCapability, opts?: { activeOnly?: boolean }) =>
            modules.findModulesWithCapability(cap, opts),
        }),
      }),
      'union.commands': Object.freeze({
        requiredCapability: 'command.register' as SubpluginCapability,
        allowedBoundaries: ['builtin'] as const,
        service: Object.freeze({
          registerCommand: (input: CommandRegistrationInput) => modules.registerCommand(input),
          forwardCommand: <T = unknown>(
            callerModuleId: string,
            commandId: string,
            args?: readonly unknown[],
            opts?: { readonly fenceToken?: FenceToken; readonly allowFallback?: boolean },
          ) => modules.forwardCommand<T>(callerModuleId, commandId, args, opts),
        }),
      }),
      'union.keybindings': Object.freeze({
        requiredCapability: 'command.register' as SubpluginCapability,
        allowedBoundaries: ['builtin'] as const,
        service: Object.freeze({
          registerKeybinding: (input: KeybindingRegistrationInput) => keybindings.registerKeybinding(input),
          resolveKeyPress: (ctx: KeybindingContext, press: KeyPressInput) => keybindings.resolveKeyPress(ctx, press),
        }),
      }),
      'union.documents': Object.freeze({
        requiredCapability: 'workspace.fs' as SubpluginCapability,
        allowedBoundaries: ['builtin'] as const,
        service: Object.freeze({
          openDocument: (input: DocumentOpenInput) => bus.openDocument(input),
          getDocument: (docKeyOrInput: string | DocumentIdentityInput) => bus.getDocument(docKeyOrInput),
          setActiveDocument: (docKeyOrInput: string | DocumentIdentityInput) => bus.setActiveDocument(docKeyOrInput),
          stageDocumentDraft: (opts: { moduleId: string; docKey: string; content: string }) =>
            documents.stageDocumentDraft(opts),
          saveDocument: (opts: {
            moduleId: string
            docKey: string
            panelId?: string
            persist: (doc: { docKey: string; content: string; version: number; revision: string }) => Promise<{ revision: string }>
          }) => documents.saveDocument(opts),
          requestPreview: (opts: {
            moduleId: string
            docKey: string
            panelId?: string
            requireSameFocus?: boolean
            requireActiveDocument?: boolean
            render: (signal: AbortSignal, doc: { docKey: string; uri: string; content: string; version: number }) => Promise<{ html: string; summary?: string }>
          }) => documents.requestPreview(opts),
          listRecoverableDrafts: (filter?: { workspaceId?: string; moduleId?: string; docKey?: string }) =>
            drafts.listRecoverableDrafts(filter),
          recoverDraft: <T = unknown>(scope: DraftScope) => drafts.recoverDraft<T>(scope),
          discardDraft: (scope: DraftScope) => drafts.discardDraft(scope),
        }),
      }),
      'union.typeEditor': Object.freeze({
        requiredCapability: 'service.export' as SubpluginCapability,
        allowedBoundaries: ['builtin'] as const,
        service: Object.freeze({
          openOrRefresh: (opts?: { typeId?: string; panelId?: string; preferFallback?: boolean }) =>
            typeEditor.openOrRefresh(opts),
          selectType: (typeId: string, panelId?: string) => typeEditor.selectType(typeId, panelId),
          stageDraft: (input: { typeId: string; entry: TypeSchema; version: number; revision?: string }) =>
            typeEditor.stageDraft(input),
          getDraft: (typeId: string) => typeEditor.getDraft(typeId),
          saveType: (input: { typeId: string; panelId?: string; retry?: boolean; preferFallback?: boolean }) =>
            typeEditor.saveType(input),
          discardDraft: (typeId: string) => typeEditor.discardDraft(typeId),
          subscribe: (moduleId: string, fn: (evt: TypeSessionEvent) => void) =>
            typeEditor.subscribe(moduleId, fn),
        }),
      }),
    })
  }

  return Object.freeze({
    bus,
    fence,
    drafts,
    keybindings,
    modules,
    typeEditor,
    documents,
    toSubpluginHostServices,
    async dispose(): Promise<void> {
      for (const mod of modules.discoverModules()) {
        if (mod.state === 'active' || mod.state === 'activating') {
          await modules.disableModule(mod.id, { cascade: true }).catch(() => {})
        }
      }
    },
  })
}

export type {
  CommandForwardResult,
  DisableImpactReport,
  DisposableHandle,
  DocumentSnapshot,
  DraftRecord,
  DraftScope,
  FenceCheckOptions,
  FenceDecision,
  FenceToken,
  FocusInput,
  FocusSnapshot,
  HostServiceRegistration,
  KeybindingContext,
  KeybindingRegistrationInput,
  KeyPressInput,
  KeyResolutionResult,
  ModuleLifecycleState,
  ModuleManifestDescriptor,
  ModuleRuntimeSnapshot,
  PanelOpenInput,
  PanelRestoreResult,
  PanelSnapshot,
  SelectionInput,
  SelectionSnapshot,
  SharedTypeBackend,
  SharedTypeSaveReceipt,
  TypeCatalogSnapshot,
  TypeSchema,
  WorkspaceInput,
  WorkspaceSnapshot,
}
export { FrontendServiceError, sanitizeServiceMessage }
