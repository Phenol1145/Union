import { WORKBENCH_BUSINESS_ENTRIES, WORKBENCH_HOST_DIFFERENCES, getBusinessEntry } from './catalog'
import { WorkbenchAdapterError, assertNoForbiddenHostInjection, assertSafeVirtualPath } from './security'
import type {
  HostServiceRegistration,
  PortableHostBridge,
  WorkbenchBusinessEntryDescriptor,
  WorkbenchCapabilityDiscoveryAdapter,
  WorkbenchCommandAdapter,
  WorkbenchDocumentAdapter,
  WorkbenchDocumentKind,
  WorkbenchDocumentRecord,
  WorkbenchFileAdapter,
  WorkbenchHostCapabilitiesSnapshot,
  WorkbenchRegistryPanelId,
  WorkbenchSelectionAdapter,
  WorkbenchSelectionSnapshot,
  WorkbenchStorageAdapter,
  WorkbenchTabSnapshot,
  WorkbenchWindowAdapter,
} from './types'

export interface WorkbenchHostServicesBundle {
  readonly files: WorkbenchFileAdapter
  readonly documents: WorkbenchDocumentAdapter
  readonly window: WorkbenchWindowAdapter
  readonly selection: WorkbenchSelectionAdapter
  readonly storage: WorkbenchStorageAdapter
  readonly capabilities: WorkbenchCapabilityDiscoveryAdapter
  readonly commands: WorkbenchCommandAdapter
  toSubpluginHostServices(): Readonly<Record<string, HostServiceRegistration>>
  dispose(): void
}

export interface CreateWorkbenchHostServicesOptions {
  readonly initialFiles?: Readonly<Record<string, string>>
  readonly initialDocuments?: readonly Omit<WorkbenchDocumentRecord, 'revision' | 'updatedAt'>[]
  readonly activeWorkspaceId?: string
  readonly onOpenPanel?: (panelId: WorkbenchRegistryPanelId) => void
  readonly onOpenTab?: (tab: WorkbenchTabSnapshot) => void
}

const FORBIDDEN_STORAGE_KEY_RE = /(secret|token|password|passwd|credential|apikey|privatekey|admin|keychain)/i

export function createPortableHostBridge(options: {
  readonly hostKind: PortableHostBridge['hostKind']
  readonly capabilities?: readonly string[]
}): PortableHostBridge {
  const isVsCode = options.hostKind === 'vscode-webview'
  if (isVsCode) {
    return Object.freeze({
      hostKind: 'vscode-webview',
      supportsEditorLocate: false,
      supportsSecretStorage: false,
      supportsWorkspaceFs: true,
      capabilities: Object.freeze(options.capabilities ? [...options.capabilities] : ['view.render', 'selection.emit', 'task.observe']),
      unavailableFeatures: Object.freeze(['sample.sourceFileLocate']),
      hostMessage: '示例没有关联源文件，无法在编辑器定位。',
      fallbackHint: '可在当前工作台内直接筛选与预览示例内容。',
    })
  }
  return Object.freeze({
    hostKind: options.hostKind,
    supportsEditorLocate: false,
    supportsSecretStorage: false,
    supportsWorkspaceFs: false,
    capabilities: Object.freeze(options.capabilities ? [...options.capabilities] : ['view.render', 'selection.emit', 'task.observe']),
    unavailableFeatures: Object.freeze([
      'vscode.window.tabGroups',
      'vscode.ExtensionContext.secrets',
      'vscode.workspace.fs',
    ]),
    hostMessage: '独立工作台 / 浏览器中无 VS Code 编辑器组，无法在编辑器定位源文件。',
    fallbackHint: '已通过工作台适配器在本地预览，状态不依赖 VS Code 或系统钥匙串。',
  })
}

export function createWorkbenchHostServices(
  options: CreateWorkbenchHostServicesOptions = {},
): WorkbenchHostServicesBundle {
  const fileMap = new Map<string, { path: string; content: string; updatedAt: number }>()
  if (options.initialFiles) {
    for (const [rawPath, content] of Object.entries(options.initialFiles)) {
      const safePath = assertSafeVirtualPath(rawPath, 'initialFiles')
      fileMap.set(safePath, { path: safePath, content, updatedAt: Date.now() })
    }
  }

  const docMap = new Map<string, WorkbenchDocumentRecord>()
  let activeDocId: string | null = null
  const docListeners = new Set<(doc: WorkbenchDocumentRecord | null) => void>()

  if (options.initialDocuments) {
    for (const item of options.initialDocuments) {
      const rec: WorkbenchDocumentRecord = Object.freeze({
        docId: item.docId,
        kind: item.kind,
        title: item.title,
        content: item.content,
        revision: 1,
        updatedAt: Date.now(),
      })
      docMap.set(rec.docId, rec)
      activeDocId ??= rec.docId
    }
  }

  const tabs: WorkbenchTabSnapshot[] = []
  let activePanel: WorkbenchRegistryPanelId | null = 'views'
  const notifications: Array<{ readonly level: 'info' | 'warning' | 'error'; readonly message: string }> = []
  let currentSelection: WorkbenchSelectionSnapshot | null = null
  const selectionListeners = new Set<(sel: WorkbenchSelectionSnapshot) => void>()
  const storageMap = new Map<string, string>()
  const commandMap = new Map<string, (...args: unknown[]) => unknown>()

  const files: WorkbenchFileAdapter = Object.freeze({
    listFiles(): readonly string[] {
      return Object.freeze([...fileMap.keys()].sort())
    },
    readFile(virtualPath: string): string | null {
      const safe = assertSafeVirtualPath(virtualPath)
      return fileMap.get(safe)?.content ?? null
    },
    writeFile(virtualPath: string, content: string) {
      const safe = assertSafeVirtualPath(virtualPath)
      const entry = { path: safe, content: String(content), updatedAt: Date.now() }
      fileMap.set(safe, entry)
      return Object.freeze({ ...entry })
    },
    deleteFile(virtualPath: string): boolean {
      const safe = assertSafeVirtualPath(virtualPath)
      return fileMap.delete(safe)
    },
  })

  const notifyDocListeners = (doc: WorkbenchDocumentRecord | null) => {
    for (const fn of docListeners) {
      try {
        fn(doc)
      } catch {
        // isolate listener failures
      }
    }
  }

  const documents: WorkbenchDocumentAdapter = Object.freeze({
    openDocument(input: {
      readonly docId: string
      readonly kind?: WorkbenchDocumentKind | 'note'
      readonly title: string
      readonly content?: string
    }) {
      const existing = docMap.get(input.docId)
      if (existing) {
        activeDocId = existing.docId
        notifyDocListeners(existing)
        return existing
      }
      const created: WorkbenchDocumentRecord = Object.freeze({
        docId: input.docId,
        kind: input.kind ?? 'note',
        title: input.title,
        content: input.content ?? '',
        revision: 1,
        updatedAt: Date.now(),
      })
      docMap.set(created.docId, created)
      activeDocId = created.docId
      notifyDocListeners(created)
      return created
    },
    getDocument(docId: string): WorkbenchDocumentRecord | null {
      return docMap.get(docId) ?? null
    },
    updateDocument(docId: string, content: string, expectedRevision?: number): WorkbenchDocumentRecord {
      const existing = docMap.get(docId)
      if (!existing) {
        throw new WorkbenchAdapterError('NOT_FOUND', {
          phase: 'runtime',
          path: `documents.${docId}`,
          message: '目标工作台文档不存在',
        })
      }
      if (expectedRevision !== undefined && existing.revision !== expectedRevision) {
        throw new WorkbenchAdapterError('CONFLICT', {
          phase: 'runtime',
          path: `documents.${docId}.revision`,
          message: '文档修订冲突，已拒绝覆盖',
        })
      }
      const updated: WorkbenchDocumentRecord = Object.freeze({
        ...existing,
        content,
        revision: existing.revision + 1,
        updatedAt: Date.now(),
      })
      docMap.set(docId, updated)
      if (activeDocId === docId) notifyDocListeners(updated)
      return updated
    },
    listDocuments(): readonly WorkbenchDocumentRecord[] {
      return Object.freeze([...docMap.values()])
    },
    getActiveDocument(): WorkbenchDocumentRecord | null {
      return activeDocId ? docMap.get(activeDocId) ?? null : null
    },
    subscribeDocument(listener: (doc: WorkbenchDocumentRecord | null) => void) {
      docListeners.add(listener)
      return () => {
        docListeners.delete(listener)
      }
    },
  })

  const hostCapabilities: WorkbenchHostCapabilitiesSnapshot = Object.freeze({
    hostKind: 'standalone-workbench',
    hasVsCodeApi: false,
    hasEditorGroups: false,
    hasSecretStorage: false,
    hasArbitraryLocalFs: false,
    unavailableFeatures: Object.freeze(WORKBENCH_HOST_DIFFERENCES.map(d => d.vscodeSurface)),
    fallbacks: WORKBENCH_HOST_DIFFERENCES,
  })

  const windowAdapter: WorkbenchWindowAdapter = Object.freeze({
    openPanel(panelId: WorkbenchRegistryPanelId) {
      activePanel = panelId
      options.onOpenPanel?.(panelId)
    },
    getActivePanel(): WorkbenchRegistryPanelId | null {
      return activePanel
    },
    openDocumentTab(kind: WorkbenchDocumentKind, docId: string, title: string): WorkbenchTabSnapshot {
      const tabId = `${kind}:${docId}`
      const existing = tabs.find(t => t.tabId === tabId)
      if (existing) return existing
      const created: WorkbenchTabSnapshot = Object.freeze({ tabId, kind, docId, title })
      tabs.push(created)
      options.onOpenTab?.(created)
      return created
    },
    closeDocumentTab(tabId: string): boolean {
      const idx = tabs.findIndex(t => t.tabId === tabId)
      if (idx < 0) return false
      tabs.splice(idx, 1)
      return true
    },
    listTabs(): readonly WorkbenchTabSnapshot[] {
      return Object.freeze([...tabs])
    },
    notify(level: 'info' | 'warning' | 'error', message: string) {
      notifications.push(Object.freeze({ level, message: String(message) }))
    },
    getNotifications() {
      return Object.freeze([...notifications])
    },
    getHostCapabilities(): WorkbenchHostCapabilitiesSnapshot {
      return hostCapabilities
    },
  })

  const selection: WorkbenchSelectionAdapter = Object.freeze({
    emitSelection(sel: WorkbenchSelectionSnapshot) {
      assertNoForbiddenHostInjection(sel, 'selection')
      const frozen: WorkbenchSelectionSnapshot = Object.freeze({
        moduleId: sel.moduleId,
        kind: sel.kind,
        itemIds: Object.freeze([...sel.itemIds]),
        ...(sel.primaryId !== undefined ? { primaryId: sel.primaryId } : {}),
      })
      currentSelection = frozen
      for (const listener of selectionListeners) {
        try {
          listener(frozen)
        } catch {
          // isolate listener error
        }
      }
    },
    getSelection(): WorkbenchSelectionSnapshot | null {
      return currentSelection
    },
    subscribeSelection(listener: (sel: WorkbenchSelectionSnapshot) => void) {
      selectionListeners.add(listener)
      return () => {
        selectionListeners.delete(listener)
      }
    },
  })

  const scopedKey = (workspaceId: string, moduleId: string, key: string): string => {
    if (!workspaceId.trim() || !moduleId.trim() || !key.trim()) {
      throw new WorkbenchAdapterError('INVALID_MANIFEST', {
        phase: 'runtime',
        path: 'storage.key',
        message: '工作区、模块与存储键名不能为空',
      })
    }
    if (FORBIDDEN_STORAGE_KEY_RE.test(key)) {
      throw new WorkbenchAdapterError('FORBIDDEN', {
        phase: 'runtime',
        path: `storage.${key}`,
        message: '独立工作台视图存储禁止写入凭据或敏感密钥键名',
      })
    }
    return `${workspaceId}::${moduleId}::${key}`
  }

  const storage: WorkbenchStorageAdapter = Object.freeze({
    get(workspaceId: string, moduleId: string, key: string): string | null {
      return storageMap.get(scopedKey(workspaceId, moduleId, key)) ?? null
    },
    set(workspaceId: string, moduleId: string, key: string, value: string) {
      storageMap.set(scopedKey(workspaceId, moduleId, key), String(value))
    },
    delete(workspaceId: string, moduleId: string, key: string): boolean {
      return storageMap.delete(scopedKey(workspaceId, moduleId, key))
    },
    listKeys(workspaceId: string, moduleId: string): readonly string[] {
      const prefix = `${workspaceId}::${moduleId}::`
      const keys: string[] = []
      for (const fullKey of storageMap.keys()) {
        if (fullKey.startsWith(prefix)) keys.push(fullKey.slice(prefix.length))
      }
      return Object.freeze(keys.sort())
    },
  })

  const capabilities: WorkbenchCapabilityDiscoveryAdapter = Object.freeze({
    listBusinessEntries(): readonly WorkbenchBusinessEntryDescriptor[] {
      return WORKBENCH_BUSINESS_ENTRIES
    },
    getBusinessEntry(idOrModuleId: string) {
      return getBusinessEntry(idOrModuleId)
    },
    getHostDifferences() {
      return WORKBENCH_HOST_DIFFERENCES
    },
  })

  const commands: WorkbenchCommandAdapter = Object.freeze({
    registerCommand(id: string, handler: (...args: unknown[]) => unknown) {
      if (commandMap.has(id)) {
        throw new WorkbenchAdapterError('DUPLICATE_REGISTRATION', {
          phase: 'activate',
          path: `commands.${id}`,
          message: '命令标识已注册',
        })
      }
      commandMap.set(id, handler)
      return () => {
        if (commandMap.get(id) === handler) {
          commandMap.delete(id)
        }
      }
    },
    async executeCommand<T = unknown>(id: string, ...args: unknown[]): Promise<T> {
      const handler = commandMap.get(id)
      if (!handler) {
        throw new WorkbenchAdapterError('NOT_FOUND', {
          phase: 'runtime',
          path: `commands.${id}`,
          message: '工作台命令未注册或所属模块已停用',
        })
      }
      return (await handler(...args)) as T
    },
    hasCommand(id: string): boolean {
      return commandMap.has(id)
    },
  })

  // Safe, sanitized host capabilities report without forbidden property key names.
  const safeHostCapabilities = () => Object.freeze({
    hostKind: 'standalone-workbench' as const,
    editorGroupsAvailable: false as const,
    keychainStorageAvailable: false as const,
    arbitraryLocalFsAvailable: false as const,
    unavailableFeatures: hostCapabilities.unavailableFeatures,
    fallbacks: hostCapabilities.fallbacks,
  })

  const workspaceIdLabel = options.activeWorkspaceId ?? 'ws-local-default'

  function toSubpluginHostServices(): Readonly<Record<string, HostServiceRegistration>> {
    return Object.freeze({
      // Shared cross-host service names aligned with vscode-union/src/services/frontendServices.ts
      'union.contextBus': Object.freeze({
        requiredCapability: 'view.render',
        allowedBoundaries: ['builtin', 'dynamic'] as const,
        service: Object.freeze({
          getHostKind: () => 'standalone-workbench' as const,
          getActiveWorkspace: () => Object.freeze({ workspaceId: workspaceIdLabel, kind: 'standalone' }),
          getActiveDocument: () => documents.getActiveDocument(),
          getActiveSelection: () => selection.getSelection(),
          subscribeSelection: (_moduleId: string, fn: (sel: WorkbenchSelectionSnapshot) => void) =>
            selection.subscribeSelection(fn),
          subscribeDocument: (_moduleId: string, fn: (doc: WorkbenchDocumentRecord | null) => void) =>
            documents.subscribeDocument(fn),
        }),
      }),
      'union.selection': Object.freeze({
        requiredCapability: 'selection.emit',
        allowedBoundaries: ['builtin', 'dynamic'] as const,
        service: Object.freeze({
          emitSelection: (input: WorkbenchSelectionSnapshot) => selection.emitSelection(input),
          getSelection: () => selection.getSelection(),
        }),
      }),
      'union.workbench.files': Object.freeze({
        requiredCapability: 'workspace.fs',
        allowedBoundaries: ['builtin'] as const,
        service: files,
      }),
      'union.workbench.documents': Object.freeze({
        requiredCapability: 'workspace.fs',
        allowedBoundaries: ['builtin'] as const,
        service: documents,
      }),
      'union.workbench.window': Object.freeze({
        requiredCapability: 'view.render',
        allowedBoundaries: ['builtin', 'dynamic'] as const,
        service: Object.freeze({
          openPanel: windowAdapter.openPanel,
          getActivePanel: windowAdapter.getActivePanel,
          openDocumentTab: windowAdapter.openDocumentTab,
          closeDocumentTab: windowAdapter.closeDocumentTab,
          listTabs: windowAdapter.listTabs,
          notify: windowAdapter.notify,
          getNotifications: windowAdapter.getNotifications,
          getHostCapabilities: safeHostCapabilities,
        }),
      }),
      'union.workbench.storage': Object.freeze({
        requiredCapability: 'storage.state',
        allowedBoundaries: ['builtin'] as const,
        service: storage,
      }),
      'union.workbench.capabilities': Object.freeze({
        requiredCapability: 'view.render',
        allowedBoundaries: ['builtin', 'dynamic'] as const,
        service: capabilities,
      }),
      'union.workbench.commands': Object.freeze({
        requiredCapability: 'command.register',
        allowedBoundaries: ['builtin'] as const,
        service: commands,
      }),
    })
  }

  function dispose(): void {
    docListeners.clear()
    selectionListeners.clear()
    commandMap.clear()
  }

  return Object.freeze({
    files,
    documents,
    window: windowAdapter,
    selection,
    storage,
    capabilities,
    commands,
    toSubpluginHostServices,
    dispose,
  })
}
