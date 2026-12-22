import type { AnyDocument, MindMapDocument } from '@/types'
import {
  assertNoAdminOrManagementToken,
  canonicalContentDigest,
  defaultBrowserStorage,
  sanitizeWorkbenchData,
  sanitizeWorkbenchText,
  sha256Hex,
  type StorageLike,
  type WorkbenchBusinessSession,
} from '@/services/workbenchSession'
import { assertNoForbiddenHostInjection } from '../../adapters/security'

export type ComputeModuleId = 'unilab' | 'unitime' | 'unimanager'

export type ComputeErrorCode =
  | 'INVALID_INPUT'
  | 'PINNED_REVISION_REQUIRED'
  | 'UNSUPPORTED_LANGUAGE'
  | 'FLOW_ENGINE_UNAVAILABLE'
  | 'GATEWAY_DISCONNECTED'
  | 'OFFLINE_READ_ONLY'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'OPERATION_CONFLICT'
  | 'STALE_EDIT_CONFLICT'
  | 'ALREADY_SETTLED'
  | 'UNAVAILABLE'

export class ComputeModuleError extends Error {
  public readonly code: ComputeErrorCode
  public readonly moduleId: ComputeModuleId
  public readonly details?: Record<string, unknown>

  constructor(
    code: ComputeErrorCode,
    moduleId: ComputeModuleId,
    message: string,
    options: {
      readonly details?: Record<string, unknown>
      readonly secrets?: Iterable<string>
      readonly personalPaths?: Iterable<string>
    } = {},
  ) {
    super(sanitizeWorkbenchText(message, options.secrets, options.personalPaths))
    this.name = 'ComputeModuleError'
    this.code = code
    this.moduleId = moduleId
    this.details = options.details
      ? (sanitizeWorkbenchData(options.details, options.secrets, options.personalPaths) as Record<string, unknown>)
      : undefined
  }
}

export interface ComputeWorkspaceScope {
  readonly instanceKey: string
  readonly workspaceId: string
  readonly userId: string
  readonly taskId?: string
}

export function resolveComputeScope(
  session?: WorkbenchBusinessSession | null,
  overrides?: Partial<ComputeWorkspaceScope>,
): ComputeWorkspaceScope {
  const sessionScope = session?.getScope()
  const instanceKey = (overrides?.instanceKey ?? session?.getInstanceKey() ?? 'local-offline').trim() || 'local-offline'
  const workspaceId = (overrides?.workspaceId ?? sessionScope?.workspaceId ?? 'ws-local-default').trim() || 'ws-local-default'
  const userId = (overrides?.userId ?? sessionScope?.userId ?? 'workbench-local-user').trim() || 'workbench-local-user'
  const taskId = (overrides?.taskId ?? sessionScope?.taskId)?.trim() || undefined
  return Object.freeze({ instanceKey, workspaceId, userId, ...(taskId ? { taskId } : {}) })
}

export function assertComputeSessionAuthorized(
  moduleId: ComputeModuleId,
  session?: WorkbenchBusinessSession | null,
): void {
  if (!session) return
  const status = session.getStatus()
  if (status === 'revoked' || status === 'logged_out') {
    throw new ComputeModuleError('FORBIDDEN', moduleId, `业务会话已失效 (${status})，请重新授权后再执行操作`)
  }
  const token = session.getActiveToken()
  if (token) {
    try {
      assertNoAdminOrManagementToken(token, 'business-session', session.getSecretsForRedaction())
    } catch (err) {
      throw new ComputeModuleError(
        'FORBIDDEN',
        moduleId,
        err instanceof Error ? err.message : '拒绝非业务会话凭据',
        { secrets: session.getSecretsForRedaction(), personalPaths: session.getPersonalPathsForRedaction() },
      )
    }
  }
}

export function assertSafeComputeInput(
  moduleId: ComputeModuleId,
  value: unknown,
  path: string,
): void {
  try {
    assertNoForbiddenHostInjection(value, path)
  } catch (err) {
    throw new ComputeModuleError(
      'FORBIDDEN',
      moduleId,
      err instanceof Error ? err.message : '禁止向计算模块传入特权宿主或管理凭据对象',
    )
  }
}

const FORBIDDEN_STORAGE_KEY_RE = /(secret|token|password|passwd|credential|apikey|privatekey|admin|keychain)/i

export function createWorkspaceScopedStorage(
  baseStorage: StorageLike | null | undefined,
  scope: ComputeWorkspaceScope,
  moduleId: ComputeModuleId,
): StorageLike {
  const memory = new Map<string, string>()
  const backing = baseStorage === undefined ? defaultBrowserStorage() : baseStorage
  const scopeDigest = sha256Hex(JSON.stringify([scope.instanceKey, scope.workspaceId, moduleId])).slice(0, 20)
  const prefix = `union:compute:${moduleId}:${scopeDigest}:`

  const assertAllowedKey = (key: string): string => {
    const clean = String(key ?? '').trim()
    if (!clean) {
      throw new ComputeModuleError('INVALID_INPUT', moduleId, '存储键名不能为空')
    }
    if (FORBIDDEN_STORAGE_KEY_RE.test(clean)) {
      throw new ComputeModuleError('FORBIDDEN', moduleId, '独立工作台计算模块禁止持久化密钥或凭据字段')
    }
    return `${prefix}${clean}`
  }

  return {
    getItem(key: string): string | null {
      const scoped = assertAllowedKey(key)
      if (backing) {
        try {
          const val = backing.getItem(scoped)
          if (val !== null) return val
        } catch {
          // fallback to in-memory store
        }
      }
      return memory.get(scoped) ?? null
    },
    setItem(key: string, value: string): void {
      const scoped = assertAllowedKey(key)
      const str = String(value)
      memory.set(scoped, str)
      if (backing) {
        try {
          backing.setItem(scoped, str)
        } catch {
          // ignore storage quota errors
        }
      }
    },
    removeItem(key: string): void {
      const scoped = assertAllowedKey(key)
      memory.delete(scoped)
      if (backing?.removeItem) {
        try {
          backing.removeItem(scoped)
        } catch {
          // ignore
        }
      }
    },
  }
}

export function computeMirrorDocId(moduleId: ComputeModuleId, workspaceId: string): string {
  return `compute:${moduleId}:${workspaceId}`
}

export function buildComputeMirrorDocument<TPayload extends Record<string, unknown>>(params: {
  readonly moduleId: ComputeModuleId
  readonly workspaceId: string
  readonly title: string
  readonly payload: TPayload
  readonly updatedAt?: number
}): MindMapDocument {
  const now = params.updatedAt ?? Date.now()
  const docId = computeMirrorDocId(params.moduleId, params.workspaceId)
  const serialized = JSON.stringify(sanitizeWorkbenchData(params.payload))
  return {
    id: docId,
    name: params.title,
    type: 'mindmap',
    version: '1.0.0',
    layout: 'mind',
    theme: 'light',
    connectionStyle: 'curve',
    root: {
      id: `${docId}:root`,
      text: params.title,
      isExpanded: true,
      data: {
        note: serialized,
      },
      children: [],
    },
    createdAt: now,
    updatedAt: now,
  }
}

export function readComputeMirrorDocument<TPayload>(
  doc: AnyDocument | undefined,
): TPayload | null {
  if (!doc || doc.type !== 'mindmap') return null
  const note = doc.root?.data?.note
  if (typeof note !== 'string' || !note.trim()) return null
  try {
    return JSON.parse(note) as TPayload
  } catch {
    return null
  }
}

export function computePayloadDigest(value: unknown): string {
  return canonicalContentDigest(value)
}

export function generateComputeOperationId(prefix = 'op'): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  const rand = Math.random().toString(16).slice(2, 10)
  return `${prefix}-${Date.now().toString(36)}-${rand}`
}
