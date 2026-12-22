import {
  assertNoAdminOrManagementToken,
  assertNoForbiddenSessionOptions,
  canonicalContentDigest,
  rejectManagementSigning,
  sanitizeWorkbenchData,
  sanitizeWorkbenchText,
  sha256Hex,
} from '@/services/workbenchSession'
import {
  WorkbenchAdapterError,
  assertNoForbiddenHostInjection,
} from '../../adapters/security'

export type AgentsBatchErrorCode =
  | 'AUTHORIZATION_REQUIRED'
  | 'REVOKED'
  | 'SESSION_EXPIRED'
  | 'WORKSPACE_MISMATCH'
  | 'IDENTITY_MISMATCH'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'INVALID_PARAMS'
  | 'CONFLICT'

export class AgentsBatchError extends Error {
  readonly code: AgentsBatchErrorCode
  readonly moduleId: string
  readonly details?: Record<string, unknown>

  constructor(
    code: AgentsBatchErrorCode,
    moduleId: string,
    message: string,
    options: {
      readonly details?: Record<string, unknown>
      readonly secrets?: Iterable<string>
      readonly personalPaths?: Iterable<string>
    } = {},
  ) {
    const safeMsg = sanitizeAgentsText(message, options.secrets, options.personalPaths)
    super(safeMsg)
    this.name = 'AgentsBatchError'
    this.code = code
    this.moduleId = moduleId
    this.details = options.details
      ? (sanitizeAgentsData(options.details, options.secrets, options.personalPaths) as Record<string, unknown>)
      : undefined
  }
}

export type AgentExecutionPermission = 'skill.invoke' | 'agent.dispatch' | 'mcp.read' | 'mcp.write' | 'mcp.execute'

export interface ExplicitAuthorizationInput {
  readonly workspaceId: string
  readonly identityId: string
  readonly explicitUserConsent: boolean
  readonly permissions: readonly AgentExecutionPermission[]
  readonly allowedSkills?: readonly string[]
  readonly allowedNamespaces?: readonly string[]
  readonly deniedTools?: readonly string[]
  readonly readOnly?: boolean
  readonly ttlMs?: number
  readonly reason?: string
  readonly [key: string]: unknown
}

export interface AuthorizationGrant {
  readonly grantId: string
  readonly workspaceId: string
  readonly identityId: string
  readonly generation: number
  readonly permissions: readonly AgentExecutionPermission[]
  readonly allowedSkills: readonly string[]
  readonly allowedNamespaces: readonly string[]
  readonly deniedTools: readonly string[]
  readonly readOnly: boolean
  readonly grantedAt: number
  readonly expiresAt: number | null
  readonly revokedAt: number | null
  readonly revocationReason?: string
  readonly reason: string
}

export interface AuditLogEntry {
  readonly ts: number
  readonly moduleId: string
  readonly event: string
  readonly workspaceId: string
  readonly identityId: string | null
  readonly generation: number
  readonly outcome: 'allowed' | 'denied' | 'revoked' | 'info'
  readonly code?: string
  readonly message: string
}

const DEFAULT_CANARY_PATTERNS: readonly RegExp[] = [
  /\b(?:sk|pk|rk|ak|pat|ghp|gho|ghu|ghs|ghr|xox[baprs])[-_][A-Za-z0-9_-]{8,}\b/g,
  /\bAIza[A-Za-z0-9_-]{20,}\b/g,
  /(?:^|(?<=[\s'"`(=,:]))\/(?:Users|home)\/[^\s'"`,;)}\]]+/g,
  /(?:^|(?<=[\s'"`(=,:]))[A-Za-z]:\\Users\\[^\s'"`,;)}\]]+/gi,
]

const FORBIDDEN_AGENT_KEYS = new Set([
  'adminToken',
  'admin_token',
  'managementToken',
  'management_token',
  'managementSession',
  'management_session',
  'managementUrl',
  'management_url',
  'localAdmin',
  'local_admin',
  'secretStorage',
  'secrets',
  'rawSecrets',
  'apiKey',
  'api_key',
  'privateKey',
  'private_key',
  'vscode',
])

const EXTRA_SENSITIVE_KEY_RE =
  /^(?:api[_-]?key|secret|token|password|passwd|credential|credentials|private[_-]?key|access[_-]?token|auth[_-]?token|admin[_-]?token|management[_-]?token|bearer|canarySecret|personalPath|homeDir|keychain)$/i

export function sanitizeAgentsText(
  raw: string,
  extraSecrets: Iterable<string> = [],
  extraPersonalPaths: Iterable<string> = [],
  maxLength = 400,
): string {
  let text = sanitizeWorkbenchText(raw, extraSecrets, extraPersonalPaths, maxLength * 2)
  for (const pattern of DEFAULT_CANARY_PATTERNS) {
    pattern.lastIndex = 0
    text = text.replace(pattern, match => (match.startsWith('/') || /^[A-Za-z]:\\/.test(match) ? '<redacted-path>' : '[REDACTED]'))
  }
  if (text.length > maxLength) {
    text = `${text.slice(0, maxLength - 3)}...`
  }
  return text
}

export function sanitizeAgentsData<T = unknown>(
  value: T,
  extraSecrets: Iterable<string> = [],
  extraPersonalPaths: Iterable<string> = [],
  depth = 0,
): T {
  if (depth > 8) return '[TRUNCATED]' as unknown as T
  if (value === null || value === undefined) return value
  if (typeof value === 'string') {
    return sanitizeAgentsText(value, extraSecrets, extraPersonalPaths, 500) as unknown as T
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) {
    return value.map(item => sanitizeAgentsData(item, extraSecrets, extraPersonalPaths, depth + 1)) as unknown as T
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (EXTRA_SENSITIVE_KEY_RE.test(k)) {
        out[k] = /path|dir|root/i.test(k) ? '<redacted-path>' : '[REDACTED]'
      } else {
        out[k] = sanitizeAgentsData(v, extraSecrets, extraPersonalPaths, depth + 1)
      }
    }
    return sanitizeWorkbenchData(out, extraSecrets, extraPersonalPaths, depth) as T
  }
  return String(value) as unknown as T
}

export function assertNoManagementOrSecretBypass(
  input: Record<string, unknown>,
  moduleId: string,
  extraSecrets: Iterable<string> = [],
): void {
  try {
    assertNoForbiddenHostInjection(input, `${moduleId}.input`)
    assertNoForbiddenSessionOptions(input)
  } catch (err) {
    throw new AgentsBatchError('FORBIDDEN', moduleId, err instanceof Error ? err.message : '禁止传入特权或宿主对象', {
      secrets: extraSecrets,
    })
  }

  for (const key of Reflect.ownKeys(input)) {
    if (typeof key === 'string' && FORBIDDEN_AGENT_KEYS.has(key)) {
      throw new AgentsBatchError('FORBIDDEN', moduleId, `独立工作台 ${moduleId} 禁止传入管理端或凭据字段: ${key}`, {
        secrets: extraSecrets,
      })
    }
  }

  const token = typeof input.token === 'string' ? input.token : undefined
  const tokenKind = typeof input.tokenKind === 'string' ? input.tokenKind : undefined
  try {
    assertNoAdminOrManagementToken(token, tokenKind, extraSecrets)
  } catch (err) {
    throw new AgentsBatchError('FORBIDDEN', moduleId, err instanceof Error ? err.message : '禁止管理令牌', {
      secrets: extraSecrets,
    })
  }

  if (input.useManagementUi === true || input.proxyViaManagementUi === true) {
    throw new AgentsBatchError('FORBIDDEN', moduleId, '独立工作台业务执行不依赖且禁止通过管理 UI 代签或代理')
  }
}

export function rejectManagementUiAuthorizationProxy(moduleId: string): never {
  try {
    rejectManagementSigning(`${moduleId}.authorize`)
  } catch {
    throw new AgentsBatchError('FORBIDDEN', moduleId, '业务模块禁止调用管理 UI 授权代签入口')
  }
}

export class AuthorizationGrantLedger {
  private activeWorkspaceId: string
  private activeIdentityId: string | null
  private generation = 1
  private nowFn: () => number
  private startupCredentialProbes = 0
  private grants = new Map<string, AuthorizationGrant>()
  private retiredGrantIds = new Set<string>()
  private auditLogs: AuditLogEntry[] = []
  private canarySecrets = new Set<string>()
  private canaryPaths = new Set<string>()

  constructor(options: {
    readonly workspaceId?: string
    readonly identityId?: string | null
    readonly nowFn?: () => number
  } = {}) {
    this.activeWorkspaceId = (options.workspaceId ?? 'ws-local-default').trim() || 'ws-local-default'
    this.activeIdentityId = options.identityId ?? null
    this.nowFn = options.nowFn ?? (() => Date.now())
  }

  registerCanary(secretOrPath: string, kind: 'secret' | 'path' = 'secret'): void {
    const clean = secretOrPath.trim()
    if (!clean) return
    if (kind === 'path') {
      this.canaryPaths.add(clean)
    } else {
      this.canarySecrets.add(clean)
    }
  }

  getCanarySecrets(): readonly string[] {
    return Object.freeze([...this.canarySecrets])
  }

  getCanaryPaths(): readonly string[] {
    return Object.freeze([...this.canaryPaths])
  }

  /**
   * Startup invariant: must remain strictly 0. Any attempt to probe OS keychain or
   * SecretStorage on startup is counted, blocked, and logged.
   */
  getStartupCredentialProbes(): number {
    return this.startupCredentialProbes
  }

  blockStartupCredentialProbe(moduleId: string, source: string): never {
    this.startupCredentialProbes += 1
    this.recordAudit({
      moduleId,
      event: 'credential-probe-blocked',
      workspaceId: this.activeWorkspaceId,
      identityId: this.activeIdentityId,
      outcome: 'denied',
      code: 'FORBIDDEN',
      message: `已拦截启动或被动枚举阶段的凭据探测 (${source})`,
    })
    throw new AgentsBatchError('FORBIDDEN', moduleId, '独立工作台启动与列表阶段禁止探测个人凭据或系统钥匙串', {
      secrets: this.canarySecrets,
      personalPaths: this.canaryPaths,
    })
  }

  getActiveScope(): {
    readonly workspaceId: string
    readonly identityId: string | null
    readonly generation: number
  } {
    return Object.freeze({
      workspaceId: this.activeWorkspaceId,
      identityId: this.activeIdentityId,
      generation: this.generation,
    })
  }

  setNowProvider(nowFn: () => number): void {
    this.nowFn = nowFn
  }

  now(): number {
    return this.nowFn()
  }

  grantAuthorization(input: ExplicitAuthorizationInput): AuthorizationGrant {
    assertNoManagementOrSecretBypass(input, 'uniidentity', this.canarySecrets)

    if (input.explicitUserConsent !== true) {
      this.recordAudit({
        moduleId: 'uniidentity',
        event: 'grant-denied',
        workspaceId: input.workspaceId,
        identityId: input.identityId,
        outcome: 'denied',
        code: 'AUTHORIZATION_REQUIRED',
        message: '缺少用户显式授权确认，已拒绝授予执行或工具权限',
      })
      throw new AgentsBatchError('AUTHORIZATION_REQUIRED', 'uniidentity', '需要用户显式确认后才能授予执行或工具权限')
    }

    const ws = input.workspaceId?.trim()
    const id = input.identityId?.trim()
    if (!ws || !id) {
      throw new AgentsBatchError('INVALID_PARAMS', 'uniidentity', '授权作用域必须包含有效的 workspaceId 与 identityId')
    }
    if (ws !== this.activeWorkspaceId) {
      throw new AgentsBatchError(
        'WORKSPACE_MISMATCH',
        'uniidentity',
        `授权工作区不匹配：当前工作区为 ${this.activeWorkspaceId}，请求为 ${ws}`,
      )
    }
    if (this.activeIdentityId && id !== this.activeIdentityId) {
      throw new AgentsBatchError(
        'IDENTITY_MISMATCH',
        'uniidentity',
        `授权身份不匹配：当前身份为 ${this.activeIdentityId}，请求为 ${id}`,
      )
    }
    if (!this.activeIdentityId) {
      this.activeIdentityId = id
    }

    const permissions = Array.from(new Set(input.permissions ?? []))
    if (permissions.length === 0) {
      throw new AgentsBatchError('INVALID_PARAMS', 'uniidentity', '显式授权至少需声明一项权限')
    }

    const now = this.nowFn()
    const ttlMs = typeof input.ttlMs === 'number' && Number.isFinite(input.ttlMs) && input.ttlMs > 0 ? input.ttlMs : null
    const grantId = `grant_${sha256Hex(`${ws}:${id}:${this.generation}:${now}:${Math.random()}`).slice(0, 16)}`

    const grant: AuthorizationGrant = Object.freeze({
      grantId,
      workspaceId: ws,
      identityId: id,
      generation: this.generation,
      permissions: Object.freeze(permissions),
      allowedSkills: Object.freeze([...(input.allowedSkills ?? ['*'])]),
      allowedNamespaces: Object.freeze([...(input.allowedNamespaces ?? [])]),
      deniedTools: Object.freeze([...(input.deniedTools ?? [])]),
      readOnly: input.readOnly === true,
      grantedAt: now,
      expiresAt: ttlMs !== null ? now + ttlMs : null,
      revokedAt: null,
      reason: sanitizeAgentsText(input.reason ?? '用户显式授权当前工作台会话', this.canarySecrets, this.canaryPaths),
    })

    this.grants.set(grantId, grant)
    this.recordAudit({
      moduleId: 'uniidentity',
      event: 'grant-issued',
      workspaceId: ws,
      identityId: id,
      outcome: 'allowed',
      message: `已为身份 ${id} 签发显式作用域授权 ${grantId} (${permissions.join(', ')})`,
    })
    return grant
  }

  verifyGrant(options: {
    readonly grantId?: string | null
    readonly moduleId: string
    readonly workspaceId?: string
    readonly identityId?: string
    readonly requiredPermission: AgentExecutionPermission
    readonly skillId?: string
    readonly mcpNamespace?: string
    readonly mcpToolName?: string
  }): AuthorizationGrant {
    const reqWs = options.workspaceId ?? this.activeWorkspaceId
    if (reqWs !== this.activeWorkspaceId) {
      this.recordAudit({
        moduleId: options.moduleId,
        event: 'workspace-mismatch',
        workspaceId: reqWs,
        identityId: options.identityId ?? this.activeIdentityId,
        outcome: 'denied',
        code: 'WORKSPACE_MISMATCH',
        message: `拒绝跨工作区调用/重放 (request=${reqWs}, active=${this.activeWorkspaceId})`,
      })
      throw new AgentsBatchError(
        'WORKSPACE_MISMATCH',
        options.moduleId,
        `工作区已切换或请求工作区不匹配 (${reqWs} != ${this.activeWorkspaceId})`,
      )
    }

    if (options.identityId && this.activeIdentityId && options.identityId !== this.activeIdentityId) {
      this.recordAudit({
        moduleId: options.moduleId,
        event: 'identity-mismatch',
        workspaceId: reqWs,
        identityId: options.identityId,
        outcome: 'denied',
        code: 'IDENTITY_MISMATCH',
        message: `拒绝旧身份调用/重放 (request=${options.identityId}, active=${this.activeIdentityId})`,
      })
      throw new AgentsBatchError(
        'IDENTITY_MISMATCH',
        options.moduleId,
        `当前身份已切换，拒绝旧身份请求 (${options.identityId})`,
      )
    }

    if (!options.grantId) {
      this.recordAudit({
        moduleId: options.moduleId,
        event: 'missing-authorization',
        workspaceId: reqWs,
        identityId: this.activeIdentityId,
        outcome: 'denied',
        code: 'AUTHORIZATION_REQUIRED',
        message: `未提供显式用户授权凭据，禁止执行 ${options.requiredPermission}`,
      })
      throw new AgentsBatchError(
        'AUTHORIZATION_REQUIRED',
        options.moduleId,
        `展示身份或技能不授予执行权限，请先完成用户显式授权 (${options.requiredPermission})`,
      )
    }

    const grant = this.grants.get(options.grantId)
    if (!grant) {
      const code: AgentsBatchErrorCode = this.retiredGrantIds.has(options.grantId) ? 'REVOKED' : 'AUTHORIZATION_REQUIRED'
      throw new AgentsBatchError(code, options.moduleId, '授权凭据不存在或已失效')
    }

    if (grant.workspaceId !== this.activeWorkspaceId) {
      this.recordAudit({
        moduleId: options.moduleId,
        event: 'grant-workspace-mismatch',
        workspaceId: grant.workspaceId,
        identityId: grant.identityId,
        outcome: 'denied',
        code: 'WORKSPACE_MISMATCH',
        message: `拒绝跨工作区重放授权 ${grant.grantId}`,
      })
      throw new AgentsBatchError(
        'WORKSPACE_MISMATCH',
        options.moduleId,
        `授权 ${grant.grantId} 属于已隔离工作区 ${grant.workspaceId}，无法在 ${this.activeWorkspaceId} 使用`,
      )
    }

    if (grant.revokedAt !== null) {
      this.recordAudit({
        moduleId: options.moduleId,
        event: 'grant-revoked-replay',
        workspaceId: grant.workspaceId,
        identityId: grant.identityId,
        outcome: 'denied',
        code: 'REVOKED',
        message: `拒绝使用已撤销授权 ${grant.grantId}`,
      })
      throw new AgentsBatchError('REVOKED', options.moduleId, `授权 ${grant.grantId} 已被撤销`)
    }

    if (this.activeIdentityId && grant.identityId !== this.activeIdentityId) {
      this.recordAudit({
        moduleId: options.moduleId,
        event: 'grant-identity-mismatch',
        workspaceId: grant.workspaceId,
        identityId: grant.identityId,
        outcome: 'denied',
        code: 'IDENTITY_MISMATCH',
        message: `拒绝使用旧身份授权 ${grant.grantId}`,
      })
      throw new AgentsBatchError(
        'IDENTITY_MISMATCH',
        options.moduleId,
        `授权 ${grant.grantId} 属于旧身份 ${grant.identityId}，当前身份为 ${this.activeIdentityId}`,
      )
    }

    if (grant.generation !== this.generation) {
      throw new AgentsBatchError('REVOKED', options.moduleId, `授权 ${grant.grantId} 所属会话代际已失效`)
    }

    const now = this.nowFn()
    if (grant.expiresAt !== null && now >= grant.expiresAt) {
      this.recordAudit({
        moduleId: options.moduleId,
        event: 'grant-expired',
        workspaceId: grant.workspaceId,
        identityId: grant.identityId,
        outcome: 'denied',
        code: 'SESSION_EXPIRED',
        message: `授权 ${grant.grantId} 已过期`,
      })
      throw new AgentsBatchError('SESSION_EXPIRED', options.moduleId, `授权 ${grant.grantId} 已过期，请重新显式授权`)
    }

    if (!grant.permissions.includes(options.requiredPermission)) {
      throw new AgentsBatchError(
        'FORBIDDEN',
        options.moduleId,
        `当前授权未包含权限 ${options.requiredPermission}`,
      )
    }

    if (
      options.skillId &&
      !grant.allowedSkills.includes('*') &&
      !grant.allowedSkills.includes(options.skillId)
    ) {
      throw new AgentsBatchError('FORBIDDEN', options.moduleId, `当前授权未允许调用技能 ${options.skillId}`)
    }

    if (options.mcpToolName && grant.deniedTools.includes(options.mcpToolName)) {
      throw new AgentsBatchError('FORBIDDEN', options.moduleId, `当前授权策略禁止调用 MCP 工具 ${options.mcpToolName}`, {
        details: { policyCode: 'TOOL_DENIED', tool: options.mcpToolName },
      })
    }

    if (
      options.mcpNamespace &&
      grant.allowedNamespaces.length > 0 &&
      !grant.allowedNamespaces.includes(options.mcpNamespace.toLowerCase())
    ) {
      throw new AgentsBatchError(
        'FORBIDDEN',
        options.moduleId,
        `当前授权未允许访问 MCP 命名空间 ${options.mcpNamespace}`,
        { details: { policyCode: 'NAMESPACE_NOT_ALLOWED', namespace: options.mcpNamespace } },
      )
    }

    return grant
  }

  revokeGrant(grantId: string, reason = '用户撤销授权'): boolean {
    const existing = this.grants.get(grantId)
    if (!existing || existing.revokedAt !== null) return false
    const updated: AuthorizationGrant = Object.freeze({
      ...existing,
      revokedAt: this.nowFn(),
      revocationReason: sanitizeAgentsText(reason, this.canarySecrets, this.canaryPaths),
    })
    this.grants.set(grantId, updated)
    this.retiredGrantIds.add(grantId)
    this.generation += 1
    this.recordAudit({
      moduleId: 'uniidentity',
      event: 'grant-revoked',
      workspaceId: existing.workspaceId,
      identityId: existing.identityId,
      outcome: 'revoked',
      code: 'REVOKED',
      message: `已撤销授权 ${grantId}: ${updated.revocationReason}`,
    })
    return true
  }

  revokeAllActiveGrants(reason = '会话撤权或过期'): number {
    let count = 0
    const now = this.nowFn()
    for (const [grantId, grant] of this.grants.entries()) {
      if (grant.revokedAt === null) {
        this.grants.set(
          grantId,
          Object.freeze({
            ...grant,
            revokedAt: now,
            revocationReason: sanitizeAgentsText(reason, this.canarySecrets, this.canaryPaths),
          }),
        )
        this.retiredGrantIds.add(grantId)
        count += 1
      }
    }
    this.generation += 1
    this.recordAudit({
      moduleId: 'uniidentity',
      event: 'all-grants-revoked',
      workspaceId: this.activeWorkspaceId,
      identityId: this.activeIdentityId,
      outcome: 'revoked',
      code: 'REVOKED',
      message: `已撤销全部活跃授权 (${count} 项): ${reason}`,
    })
    return count
  }

  switchWorkspace(nextWorkspaceId: string): {
    readonly previousWorkspaceId: string
    readonly workspaceId: string
    readonly generation: number
    readonly invalidatedGrants: number
  } {
    const clean = nextWorkspaceId.trim()
    if (!clean) {
      throw new AgentsBatchError('INVALID_PARAMS', 'uniidentity', '目标 workspaceId 不能为空')
    }
    const previousWorkspaceId = this.activeWorkspaceId
    const invalidatedGrants = this.revokeAllActiveGrants(`工作区切换 ${previousWorkspaceId} -> ${clean}`)
    this.activeWorkspaceId = clean
    this.activeIdentityId = null
    this.recordAudit({
      moduleId: 'uniidentity',
      event: 'workspace-switched',
      workspaceId: clean,
      identityId: null,
      outcome: 'info',
      message: `工作区已切换至 ${clean}，原工作区 ${previousWorkspaceId} 授权已全部隔离失效`,
    })
    return Object.freeze({
      previousWorkspaceId,
      workspaceId: clean,
      generation: this.generation,
      invalidatedGrants,
    })
  }

  switchIdentity(nextIdentityId: string | null): {
    readonly previousIdentityId: string | null
    readonly identityId: string | null
    readonly generation: number
    readonly invalidatedGrants: number
  } {
    const clean = nextIdentityId === null ? null : nextIdentityId.trim() || null
    const previousIdentityId = this.activeIdentityId
    const invalidatedGrants = this.revokeAllActiveGrants(
      `身份切换 ${previousIdentityId ?? 'none'} -> ${clean ?? 'none'}`,
    )
    this.activeIdentityId = clean
    this.recordAudit({
      moduleId: 'uniidentity',
      event: 'identity-switched',
      workspaceId: this.activeWorkspaceId,
      identityId: clean,
      outcome: 'info',
      message: `当前身份已切换至 ${clean ?? '未选择'}，旧身份授权已失效`,
    })
    return Object.freeze({
      previousIdentityId,
      identityId: clean,
      generation: this.generation,
      invalidatedGrants,
    })
  }

  listGrants(workspaceId?: string): readonly AuthorizationGrant[] {
    const ws = workspaceId ?? this.activeWorkspaceId
    return Object.freeze(
      Array.from(this.grants.values())
        .filter(g => g.workspaceId === ws)
        .map(g => sanitizeAgentsData(g, this.canarySecrets, this.canaryPaths)),
    )
  }

  getGrant(grantId: string): AuthorizationGrant | undefined {
    const g = this.grants.get(grantId)
    return g ? sanitizeAgentsData(g, this.canarySecrets, this.canaryPaths) : undefined
  }

  recordAudit(entry: Omit<AuditLogEntry, 'ts' | 'generation'>): void {
    const cleanEntry: AuditLogEntry = Object.freeze({
      ts: this.nowFn(),
      moduleId: entry.moduleId,
      event: entry.event,
      workspaceId: entry.workspaceId,
      identityId: entry.identityId,
      generation: this.generation,
      outcome: entry.outcome,
      ...(entry.code ? { code: entry.code } : {}),
      message: sanitizeAgentsText(entry.message, this.canarySecrets, this.canaryPaths),
    })
    this.auditLogs.push(cleanEntry)
    if (this.auditLogs.length > 500) {
      this.auditLogs.splice(0, this.auditLogs.length - 500)
    }
  }

  getAuditLogs(limit = 100): readonly AuditLogEntry[] {
    const slice = this.auditLogs.slice(-Math.max(1, limit))
    return Object.freeze(slice.map(item => sanitizeAgentsData(item, this.canarySecrets, this.canaryPaths)))
  }

  sanitizeText(raw: string): string {
    return sanitizeAgentsText(raw, this.canarySecrets, this.canaryPaths)
  }

  sanitizeValue<T>(value: T): T {
    return sanitizeAgentsData(value, this.canarySecrets, this.canaryPaths)
  }

  digest(value: unknown): string {
    return canonicalContentDigest(value)
  }
}

export { WorkbenchAdapterError }
