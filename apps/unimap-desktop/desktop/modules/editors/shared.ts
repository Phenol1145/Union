import type {
  SubpluginApi,
  SubpluginCapability,
  WorkbenchCommandAdapter,
  WorkbenchDocumentAdapter,
  WorkbenchFileAdapter,
  WorkbenchSelectionAdapter,
  WorkbenchStorageAdapter,
  WorkbenchWindowAdapter,
} from '../../adapters/types'
import {
  canonicalContentDigest,
  sanitizeWorkbenchText,
  sha256Hex,
  type StorageLike,
} from '../../../../../src/services/workbenchSession'

export interface EditorsHostBridge {
  readonly api: SubpluginApi
  readonly workspaceId: string
  readonly moduleId: string
  readonly storage: WorkbenchStorageAdapter | null
  readonly storageLike: StorageLike
  readonly files: WorkbenchFileAdapter | null
  readonly documents: WorkbenchDocumentAdapter | null
  readonly window: WorkbenchWindowAdapter | null
  readonly selection: WorkbenchSelectionAdapter | null
  readonly commands: WorkbenchCommandAdapter | null
  hasCapability(cap: SubpluginCapability): boolean
}

function tryHostService<T>(api: SubpluginApi, name: string): T | null {
  try {
    return api.hostService<T>(name)
  } catch {
    return null
  }
}

export function createScopedStorageLike(
  storage: WorkbenchStorageAdapter | null,
  workspaceId: string,
  moduleId: string,
  fallbackMap: Map<string, string>,
): StorageLike {
  return {
    getItem(key: string): string | null {
      if (storage) {
        try {
          const val = storage.get(workspaceId, moduleId, key)
          if (val !== null) return val
        } catch {
          // ignore and check fallback
        }
      }
      return fallbackMap.get(`${workspaceId}::${moduleId}::${key}`) ?? null
    },
    setItem(key: string, value: string): void {
      const str = String(value)
      fallbackMap.set(`${workspaceId}::${moduleId}::${key}`, str)
      if (storage) {
        try {
          storage.set(workspaceId, moduleId, key, str)
        } catch {
          // ignore if storage capability is revoked/unavailable
        }
      }
    },
    removeItem(key: string): void {
      fallbackMap.delete(`${workspaceId}::${moduleId}::${key}`)
      if (storage) {
        try {
          storage.delete(workspaceId, moduleId, key)
        } catch {
          // ignore
        }
      }
    },
  }
}

export function createEditorsHostBridge(
  api: SubpluginApi,
  moduleId: string,
  fallbackStorageMap: Map<string, string> = new Map(),
): EditorsHostBridge {
  const contextBus = tryHostService<{
    getActiveWorkspace?: () => { workspaceId?: string }
  }>(api, 'union.contextBus')
  const workspaceId = contextBus?.getActiveWorkspace?.()?.workspaceId || 'ws-local-default'

  const storage = tryHostService<WorkbenchStorageAdapter>(api, 'union.workbench.storage')
  const files = tryHostService<WorkbenchFileAdapter>(api, 'union.workbench.files')
  const documents = tryHostService<WorkbenchDocumentAdapter>(api, 'union.workbench.documents')
  const windowSvc = tryHostService<WorkbenchWindowAdapter>(api, 'union.workbench.window')
  const selection = tryHostService<WorkbenchSelectionAdapter>(api, 'union.selection')
  const commands = tryHostService<WorkbenchCommandAdapter>(api, 'union.workbench.commands')
  const storageLike = createScopedStorageLike(storage, workspaceId, moduleId, fallbackStorageMap)

  return Object.freeze({
    api,
    workspaceId,
    moduleId,
    storage,
    storageLike,
    files,
    documents,
    window: windowSvc,
    selection,
    commands,
    hasCapability(cap: SubpluginCapability): boolean {
      return api.grantedOptionalCapabilities.includes(cap) || (cap === 'view.render' || cap === 'command.register')
    },
  })
}

export function safeDigest(value: unknown): string {
  return canonicalContentDigest(value)
}

export function safeTextDigest(text: string): string {
  return sha256Hex(text)
}

export function sanitizeEditorError(err: unknown, fallback = '工作台编辑器操作失败'): string {
  const raw = err instanceof Error ? err.message : String(err ?? '')
  return sanitizeWorkbenchText(raw || fallback)
}
