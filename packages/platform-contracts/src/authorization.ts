import { ContractError, conflict, id, invalid, record, unique } from './checks.js'
import { entry, permission, type EntryPoint, type OperationDefinition, type Permission } from './manifest.js'
import { resolveOperation, validateParams } from './operations.js'

export interface Scope {
  userId: string
  workspaceId?: string
  taskId?: string
}

export interface Grant extends Scope {
  id: string
  /** The operation definition, independent of a workflow submission's legacy params.operationId. */
  operationId: string
  permissions: readonly Permission[]
}

/** Derived from trusted transport and session state. Never construct from RPC data. */
export interface Caller extends Scope {
  entry: EntryPoint
  local?: boolean
  delegatedPermissions?: readonly Permission[]
}

export interface PreparedCall {
  operation: OperationDefinition
  params: Record<string, unknown>
  requestId?: string
  idempotencyKey?: string
  taskId?: string
  traceId?: string
}

function identity(raw: unknown, path: string) {
  if (typeof raw !== 'string' || !raw.trim() || raw.trim() !== raw || raw.includes('\0')) invalid(path)
  return raw
}

function scope(raw: Record<string, unknown>, prefix: string): Scope {
  const userId = identity(raw.userId, prefix + 'userId')
  const workspaceId = 'workspaceId' in raw ? identity(raw.workspaceId, prefix + 'workspaceId') : undefined
  const taskId = 'taskId' in raw ? identity(raw.taskId, prefix + 'taskId') : undefined
  if (taskId && !workspaceId) invalid(prefix + 'workspaceId', '任务必须绑定工作区')
  return { userId, workspaceId, taskId }
}

function forbidden(path: string): never {
  throw new ContractError('FORBIDDEN', path, '调用不在授权范围内')
}

export class GrantStore {
  readonly #grants = new Map<string, Grant>()

  grant(input: Grant): void {
    const raw = record(input, 'grant', ['id', 'operationId', 'userId', 'workspaceId', 'taskId', 'permissions'])
    const grant: Grant = {
      id: identity(raw.id, 'grant.id'),
      operationId: id(raw.operationId, 'grant.operationId'),
      ...scope(raw, 'grant.'),
      permissions: unique(raw.permissions, 'grant.permissions', permission),
    }
    if (this.#grants.has(grant.id)) conflict('grant.id', '授权 ID 已存在')
    this.#grants.set(grant.id, grant)
  }

  revoke(grantId: string): boolean {
    return this.#grants.delete(grantId)
  }

  authorize(op: OperationDefinition, caller: Caller): void {
    const raw = record(caller, 'caller', [
      'userId', 'workspaceId', 'taskId', 'entry', 'local', 'delegatedPermissions',
    ])
    if (!raw.userId) throw new ContractError('UNAUTHORIZED', 'userId', '缺少已认证的用户')
    const subject = scope(raw, '')
    const source = entry(raw.entry, 'entry')
    if ('local' in raw && typeof raw.local !== 'boolean') invalid('local')
    const delegated = 'delegatedPermissions' in raw
      ? unique(raw.delegatedPermissions, 'delegatedPermissions', permission, true) : undefined

    const operation = record(op, 'operation')
    const operationId = id(operation.id, 'operation.id')
    const needed = unique(operation.permissions, 'operation.permissions', permission)
    if (!unique(operation.entries, 'operation.entries', entry).includes(source)) forbidden('entry')
    if ((source === 'local-admin') !== needed.includes('local-admin')) forbidden('entry')
    if (source === 'local-admin' && (raw.local !== true || delegated)) forbidden('entry')

    const granted = new Set<Permission>()
    for (const grant of this.#grants.values()) {
      if (grant.operationId !== operationId || grant.userId !== subject.userId) continue
      if (grant.workspaceId && grant.workspaceId !== subject.workspaceId) continue
      if (grant.taskId && grant.taskId !== subject.taskId) continue
      for (const access of grant.permissions) granted.add(access)
    }
    if (delegated?.some(access => access === 'local-admin' || !granted.has(access))) {
      forbidden('delegatedPermissions')
    }
    if (!needed.every(access => granted.has(access) && (!delegated || delegated.includes(access)))) {
      forbidden('permissions')
    }
  }

  /** Resolve against a trusted, validated catalog. No request credentials enter the provider call. */
  prepare(operations: readonly OperationDefinition[], request: unknown, caller: Caller): PreparedCall {
    const raw = record(request, '')
    const operation = resolveOperation(operations, raw)
    this.authorize(operation, caller)
    const result: PreparedCall = { operation, params: validateParams(operation, raw.params) }
    if ('id' in raw) result.requestId = identity(raw.id, 'id')
    if ('idempotencyKey' in raw) result.idempotencyKey = identity(raw.idempotencyKey, 'idempotencyKey')
    if ('traceId' in raw) result.traceId = identity(raw.traceId, 'traceId')
    if (Object.hasOwn(caller, 'taskId')) result.taskId = caller.taskId
    return result
  }
}
