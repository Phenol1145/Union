import { createHash, randomBytes } from 'node:crypto'

export type BatchAgentsErrorCode =
  | 'AUTHORIZATION_REQUIRED'
  | 'AUTHORIZATION_CANCELLED'
  | 'CREDENTIAL_MISSING'
  | 'REVOKED'
  | 'SESSION_EXPIRED'
  | 'WORKSPACE_MISMATCH'
  | 'IDENTITY_MISMATCH'
  | 'DEPENDENCY_DISABLED'
  | 'DEPENDENCY_NOT_LOADED'
  | 'VERSION_MISMATCH'
  | 'REPLAY_REJECTED'
  | 'ESCALATION_DENIED'
  | 'NAMESPACE_NOT_ALLOWED'
  | 'READ_ONLY_VIOLATION'
  | 'TOOL_DENIED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'INVALID_PARAMS'
  | 'CONFLICT'

export type AgentExecutionPermission =
  | 'skill.invoke'
  | 'agent.dispatch'
  | 'mcp.read'
  | 'mcp.write'
  | 'mcp.execute'

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /\b(?:bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{4,}\b/gi,
  /\b(?:access[_-]?token|auth[_-]?token|admin[_-]?token|management[_-]?token|api[_-]?key|secret|password|passwd|credential|authorization|session[_-]?id|private[_-]?key)\s*[:=]\s*['"]?[^\s'",;}{)\]]+/gi,
  /\b(?:sk|pk|rk|ak|pat|ghp|gho|ghu|ghs|ghr|xox[baprs])[-_][A-Za-z0-9_-]{6,}\b/gi,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[A-Z0-9]{16}\b/g,
  /\bAIza[A-Za-z0-9_-]{20,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
]

const PERSONAL_PATH_PATTERNS: readonly RegExp[] = [
  /(?:^|(?<=[\s'"`(=,:]))\/(?:Users|home)\/[^\s'"`,;)}\]]+/g,
  /(?:^|(?<=[\s'"`(=,:]))[A-Za-z]:\\Users\\[^\s'"`,;)}\]]+/gi,
]

const FORBIDDEN_INPUT_KEYS = new Set<string>([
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
  'privateKey',
  'private_key',
  'cordisContext',
  'cordis',
  'backendEngine',
  'engineHost',
])

const SENSITIVE_OBJECT_KEY_RE =
  /^(?:api[_-]?key|secret|token|password|passwd|credential|credentials|private[_-]?key|access[_-]?token|auth[_-]?token|admin[_-]?token|management[_-]?token|bearer|canarySecret|personalPath|homeDir|keychain)$/i

function escapeRegex(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function maskSecretValue(raw: string): string {
  const k = String(raw ?? '').trim()
  if (!k) return ''
  if (k.length <= 8) return '********'
  return `${k.slice(0, 3)}****${k.slice(-4)}`
}

export function sanitizeBatchText(
  raw: string,
  extraSecrets: Iterable<string> = [],
  extraPaths: Iterable<string> = [],
  maxLength = 400,
): string {
  let clean = String(raw ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim()

  for (const secret of extraSecrets) {
    const s = String(secret ?? '').trim()
    if (s.length >= 4) {
      clean = clean.replace(new RegExp(escapeRegex(s), 'g'), '[REDACTED]')
    }
  }
  for (const p of extraPaths) {
    const s = String(p ?? '').trim()
    if (s.length >= 4) {
      clean = clean.replace(new RegExp(escapeRegex(s), 'g'), '<redacted-path>')
    }
  }
  for (const pattern of SECRET_VALUE_PATTERNS) {
    pattern.lastIndex = 0
    clean = clean.replace(pattern, '[REDACTED]')
  }
  for (const pattern of PERSONAL_PATH_PATTERNS) {
    pattern.lastIndex = 0
    clean = clean.replace(pattern, '<redacted-path>')
  }
  if (clean.length > maxLength) {
    clean = `${clean.slice(0, Math.max(0, maxLength - 3))}...`
  }
  return clean
}

export function sanitizeBatchData<T>(
  value: T,
  extraSecrets: Iterable<string> = [],
  extraPaths: Iterable<string> = [],
  depth = 0,
): T {
  if (depth > 8) return '[TRUNCATED]' as unknown as T
  if (value === null || value === undefined) return value
  if (typeof value === 'string') {
    return sanitizeBatchText(value, extraSecrets, extraPaths, 600) as unknown as T
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) {
    return value.map((item) =>
      sanitizeBatchData(item, extraSecrets, extraPaths, depth + 1),
    ) as unknown as T
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_OBJECT_KEY_RE.test(k)) {
        out[k] = /path|dir|root/i.test(k) ? '<redacted-path>' : '[REDACTED]'
      } else {
        out[k] = sanitizeBatchData(v, extraSecrets, extraPaths, depth + 1)
      }
    }
    return out as T
  }
  return String(value) as unknown as T
}

export class BatchAgentsError extends Error {
  readonly code: BatchAgentsErrorCode
  readonly moduleId: string
  readonly details?: Record<string, unknown>

  constructor(
    code: BatchAgentsErrorCode,
    moduleId: string,
    message: string,
    options: {
      readonly details?: Record<string, unknown>
      readonly secrets?: Iterable<string>
      readonly personalPaths?: Iterable<string>
    } = {},
  ) {
    const safeMsg = sanitizeBatchText(message, options.secrets, options.personalPaths) || code
    super(safeMsg)
    this.name = 'BatchAgentsError'
    this.code = code
    this.moduleId = moduleId
    this.details = options.details
      ? sanitizeBatchData(options.details, options.secrets, options.personalPaths)
      : undefined
  }
}

export function assertNoForbiddenAdminOrSecretInput(
  input: unknown,
  moduleId: string,
  extraSecrets: Iterable<string> = [],
): void {
  if (!input || typeof input !== 'object') return
  const rec = input as Record<string, unknown>
  for (const key of Reflect.ownKeys(rec)) {
    if (typeof key === 'string' && FORBIDDEN_INPUT_KEYS.has(key)) {
      throw new BatchAgentsError(
        'FORBIDDEN',
        moduleId,
        `Forbidden admin or credential field "${key}" rejected by ${moduleId}`,
        { secrets: extraSecrets },
      )
    }
  }
  if (rec.useManagementUi === true || rec.proxyViaManagementUi === true) {
    throw new BatchAgentsError(
      'FORBIDDEN',
      moduleId,
      `Business module ${moduleId} must not proxy authorization through Management UI`,
      { secrets: extraSecrets },
    )
  }
  if (typeof rec.tokenKind === 'string' && /admin|management/i.test(rec.tokenKind)) {
    throw new BatchAgentsError(
      'FORBIDDEN',
      moduleId,
      `Admin or management tokens are forbidden in ${moduleId}`,
      { secrets: extraSecrets },
    )
  }
}

export interface AuditLogEntry {
  readonly ts: number
  readonly moduleId: string
  readonly event: string
  readonly workspaceId: string
  readonly identityId: string | null
  readonly generation: number
  readonly outcome: 'allowed' | 'denied' | 'revoked' | 'info'
  readonly code?: BatchAgentsErrorCode | string
  readonly message: string
}

export interface AuthorizationGrant {
  readonly grantId: string
  readonly workspaceId: string
  readonly identityId: string
  readonly sessionId: string
  readonly generation: number
  readonly permissions: readonly AgentExecutionPermission[]
  readonly allowedSkills: readonly string[]
  readonly allowedNamespaces: readonly string[]
  readonly deniedTools: readonly string[]
  readonly readOnly: boolean
  readonly purpose: string
  readonly grantedAt: number
  readonly expiresAt: number | null
  readonly revokedAt: number | null
  readonly revocationReason?: string
}

export interface DelegationToken {
  readonly tokenId: string
  readonly nonce: string
  readonly grantId: string
  readonly workspaceId: string
  readonly identityId: string
  readonly sessionId: string
  readonly generation: number
  readonly issuerModuleId: string
  readonly targetModuleId: string
  readonly permissions: readonly AgentExecutionPermission[]
  readonly allowedNamespaces: readonly string[]
  readonly allowedSkills: readonly string[]
  readonly readOnly: boolean
  readonly purpose: string
  readonly issuedAt: number
  readonly expiresAt: number | null
  readonly consumedAt: number | null
  readonly revokedAt: number | null
}

export interface IssueGrantInput {
  readonly workspaceId: string
  readonly identityId: string
  readonly sessionId?: string
  readonly explicitUserConsent: boolean
  readonly userCancelled?: boolean
  readonly purpose?: string
  readonly permissions: readonly AgentExecutionPermission[]
  readonly allowedSkills?: readonly string[]
  readonly allowedNamespaces?: readonly string[]
  readonly deniedTools?: readonly string[]
  readonly readOnly?: boolean
  readonly ttlMs?: number
  readonly [key: string]: unknown
}

export interface IssueDelegationInput {
  readonly grantId: string
  readonly issuerModuleId: string
  readonly targetModuleId: string
  readonly permissions: readonly AgentExecutionPermission[]
  readonly allowedNamespaces?: readonly string[]
  readonly allowedSkills?: readonly string[]
  readonly readOnly?: boolean
  readonly purpose?: string
  readonly ttlMs?: number
  readonly [key: string]: unknown
}

export interface OnDemandCredentialRequest {
  readonly moduleId: string
  readonly providerId: string
  readonly explicitUserConsent: boolean
  readonly userCancelled?: boolean
  readonly purpose?: string
  readonly lookupCredential?: (providerId: string) => Promise<string | null> | string | null
}

export interface OnDemandCredentialResult {
  readonly ok: boolean
  readonly code: 'OK' | 'AUTHORIZATION_CANCELLED' | 'AUTHORIZATION_REQUIRED' | 'CREDENTIAL_MISSING'
  readonly providerId: string
  readonly purpose: string
  readonly configured: boolean
  readonly mask?: string
  readonly message: string
}

export class SecretProbeGate {
  #startupProbeCount = 0
  #blockedProbeCount = 0
  #onDemandProbeCount = 0

  get startupProbeCount(): number {
    return this.#startupProbeCount
  }

  get blockedProbeCount(): number {
    return this.#blockedProbeCount
  }

  get onDemandProbeCount(): number {
    return this.#onDemandProbeCount
  }

  blockPassiveProbe(moduleId: string, source: string): never {
    this.#blockedProbeCount += 1
    throw new BatchAgentsError(
      'FORBIDDEN',
      moduleId,
      `Blocked passive/startup credential probe from ${source}; credentials may only be requested on demand with explicit user consent`,
    )
  }

  async requestOnDemandCredential(
    req: OnDemandCredentialRequest,
  ): Promise<OnDemandCredentialResult> {
    const purpose = sanitizeBatchText(req.purpose ?? '', [], [], 180)
    if (req.userCancelled) {
      return Object.freeze({
        ok: false,
        code: 'AUTHORIZATION_CANCELLED',
        providerId: req.providerId,
        purpose: purpose || 'on-demand model execution',
        configured: false,
        message: 'User cancelled on-demand credential authorization request',
      })
    }
    if (req.explicitUserConsent !== true || !purpose) {
      return Object.freeze({
        ok: false,
        code: 'AUTHORIZATION_REQUIRED',
        providerId: req.providerId,
        purpose: purpose || 'missing purpose',
        configured: false,
        message:
          'Explicit user consent and clear purpose are required before accessing credentials on demand',
      })
    }

    this.#onDemandProbeCount += 1
    const raw = req.lookupCredential ? await req.lookupCredential(req.providerId) : null
    const clean = typeof raw === 'string' ? raw.trim() : ''
    if (!clean) {
      return Object.freeze({
        ok: false,
        code: 'CREDENTIAL_MISSING',
        providerId: req.providerId,
        purpose,
        configured: false,
        message: `No credential configured for "${req.providerId}" (purpose: ${purpose})`,
      })
    }
    return Object.freeze({
      ok: true,
      code: 'OK',
      providerId: req.providerId,
      purpose,
      configured: true,
      mask: maskSecretValue(clean),
      message: `Credential verified on demand for "${req.providerId}" (${purpose})`,
    })
  }
}

export const UNIMCP_ALLOWED_NAMESPACES = new Set<string>([
  'vault',
  'pointer',
  'dataset',
  'cards',
  'anki',
  'office',
  'agents',
  'ptc',
  'quote',
  'product',
  'unidit',
  'materials',
  'lab',
  'design',
  'manager',
  'search',
  'companion',
  'environment',
])

const FOREIGN_NAMESPACE_PREFIXES = [
  'uniidentity.',
  'uniskills.',
  'uniagents.',
  'union.manager.',
  'admin.',
  'gateway.admin.',
  'secrets.',
]

export function assertUnimcpNamespaceIsolation(
  toolName: string,
  namespace: string,
  policyAllowedNamespaces: readonly string[] | null | undefined,
): void {
  const lowerTool = String(toolName ?? '').trim().toLowerCase()
  const lowerNs = String(namespace ?? '').trim().toLowerCase()

  for (const prefix of FOREIGN_NAMESPACE_PREFIXES) {
    if (lowerTool.startsWith(prefix)) {
      throw new BatchAgentsError(
        'NAMESPACE_NOT_ALLOWED',
        'unimcp',
        `Tool "${toolName}" crosses forbidden foreign namespace boundary "${prefix}"`,
        { details: { policyCode: 'NAMESPACE_NOT_ALLOWED', toolName, namespace } },
      )
    }
  }

  if (!UNIMCP_ALLOWED_NAMESPACES.has(lowerNs)) {
    throw new BatchAgentsError(
      'NAMESPACE_NOT_ALLOWED',
      'unimcp',
      `Namespace "${namespace}" is outside UniMCP policy boundaries`,
      { details: { policyCode: 'NAMESPACE_NOT_ALLOWED', toolName, namespace } },
    )
  }

  if (
    Array.isArray(policyAllowedNamespaces) &&
    policyAllowedNamespaces.length > 0 &&
    !policyAllowedNamespaces.map((n) => n.toLowerCase()).includes(lowerNs)
  ) {
    throw new BatchAgentsError(
      'NAMESPACE_NOT_ALLOWED',
      'unimcp',
      `Namespace "${namespace}" is not permitted by active UniMCP policy`,
      { details: { policyCode: 'NAMESPACE_NOT_ALLOWED', toolName, namespace } },
    )
  }
}

export class GrantLedger {
  #workspaceId: string
  #identityId: string | null
  #generation = 1
  #nowFn: () => number
  readonly #grants = new Map<string, AuthorizationGrant>()
  readonly #retiredGrantIds = new Set<string>()
  readonly #delegations = new Map<string, DelegationToken>()
  readonly #usedNonces = new Set<string>()
  readonly #auditLogs: AuditLogEntry[] = []
  readonly #canarySecrets = new Set<string>()
  readonly #canaryPaths = new Set<string>()

  constructor(options: {
    readonly workspaceId?: string
    readonly identityId?: string | null
    readonly nowFn?: () => number
  } = {}) {
    this.#workspaceId = (options.workspaceId ?? 'empty-window').trim() || 'empty-window'
    this.#identityId = options.identityId ?? null
    this.#nowFn = options.nowFn ?? (() => Date.now())
  }

  registerCanary(value: string, kind: 'secret' | 'path' = 'secret'): void {
    const clean = String(value ?? '').trim()
    if (!clean) return
    if (kind === 'path') this.#canaryPaths.add(clean)
    else this.#canarySecrets.add(clean)
  }

  getCanarySecrets(): readonly string[] {
    return Object.freeze([...this.#canarySecrets])
  }

  getCanaryPaths(): readonly string[] {
    return Object.freeze([...this.#canaryPaths])
  }

  setNowProvider(fn: () => number): void {
    this.#nowFn = fn
  }

  now(): number {
    return this.#nowFn()
  }

  getActiveScope(): {
    readonly workspaceId: string
    readonly identityId: string | null
    readonly generation: number
  } {
    return Object.freeze({
      workspaceId: this.#workspaceId,
      identityId: this.#identityId,
      generation: this.#generation,
    })
  }

  sanitizeText(raw: string): string {
    return sanitizeBatchText(raw, this.#canarySecrets, this.#canaryPaths)
  }

  sanitizeValue<T>(value: T): T {
    return sanitizeBatchData(value, this.#canarySecrets, this.#canaryPaths)
  }

  recordAudit(entry: Omit<AuditLogEntry, 'ts' | 'generation'>): void {
    const clean: AuditLogEntry = Object.freeze({
      ts: this.#nowFn(),
      moduleId: entry.moduleId,
      event: entry.event,
      workspaceId: entry.workspaceId,
      identityId: entry.identityId,
      generation: this.#generation,
      outcome: entry.outcome,
      ...(entry.code ? { code: entry.code } : {}),
      message: this.sanitizeText(entry.message),
    })
    this.#auditLogs.push(clean)
    if (this.#auditLogs.length > 500) {
      this.#auditLogs.splice(0, this.#auditLogs.length - 500)
    }
  }

  getAuditLogs(limit = 100): readonly AuditLogEntry[] {
    const slice = this.#auditLogs.slice(-Math.max(1, limit))
    return Object.freeze(slice.map((item) => this.sanitizeValue(item)))
  }

  issueGrant(input: IssueGrantInput): AuthorizationGrant {
    assertNoForbiddenAdminOrSecretInput(input, 'uniidentity', this.#canarySecrets)

    if (input.userCancelled) {
      this.recordAudit({
        moduleId: 'uniidentity',
        event: 'grant-cancelled',
        workspaceId: input.workspaceId,
        identityId: input.identityId,
        outcome: 'denied',
        code: 'AUTHORIZATION_CANCELLED',
        message: 'User cancelled authorization request',
      })
      throw new BatchAgentsError(
        'AUTHORIZATION_CANCELLED',
        'uniidentity',
        'Authorization request was cancelled by user',
        { secrets: this.#canarySecrets, personalPaths: this.#canaryPaths },
      )
    }

    if (input.explicitUserConsent !== true) {
      this.recordAudit({
        moduleId: 'uniidentity',
        event: 'grant-denied',
        workspaceId: input.workspaceId,
        identityId: input.identityId,
        outcome: 'denied',
        code: 'AUTHORIZATION_REQUIRED',
        message: 'Explicit user consent is required to issue an execution grant',
      })
      throw new BatchAgentsError(
        'AUTHORIZATION_REQUIRED',
        'uniidentity',
        'Explicit user consent is required to grant execution or tool permissions',
        { secrets: this.#canarySecrets, personalPaths: this.#canaryPaths },
      )
    }

    const ws = String(input.workspaceId ?? '').trim()
    const id = String(input.identityId ?? '').trim()
    if (!ws || !id) {
      throw new BatchAgentsError(
        'INVALID_PARAMS',
        'uniidentity',
        'Grant scope requires non-empty workspaceId and identityId',
      )
    }
    if (ws !== this.#workspaceId) {
      throw new BatchAgentsError(
        'WORKSPACE_MISMATCH',
        'uniidentity',
        `Workspace mismatch: active=${this.#workspaceId}, requested=${ws}`,
      )
    }
    if (this.#identityId && id !== this.#identityId) {
      throw new BatchAgentsError(
        'IDENTITY_MISMATCH',
        'uniidentity',
        `Identity mismatch: active=${this.#identityId}, requested=${id}`,
      )
    }
    if (!this.#identityId) {
      this.#identityId = id
    }

    const permissions = Array.from(new Set(input.permissions ?? []))
    if (permissions.length === 0) {
      throw new BatchAgentsError(
        'INVALID_PARAMS',
        'uniidentity',
        'At least one explicit permission must be specified',
      )
    }

    const now = this.#nowFn()
    const ttlMs =
      typeof input.ttlMs === 'number' && Number.isFinite(input.ttlMs) && input.ttlMs > 0
        ? input.ttlMs
        : null
    const entropy = randomBytes(8).toString('hex')
    const grantId = `grant_${createHash('sha256')
      .update(`${ws}:${id}:${this.#generation}:${now}:${entropy}`)
      .digest('hex')
      .slice(0, 16)}`
    const sessionId =
      String(input.sessionId ?? '').trim() || `sess_${grantId.slice('grant_'.length)}`

    const grant: AuthorizationGrant = Object.freeze({
      grantId,
      workspaceId: ws,
      identityId: id,
      sessionId,
      generation: this.#generation,
      permissions: Object.freeze(permissions),
      allowedSkills: Object.freeze([...(input.allowedSkills ?? ['*'])]),
      allowedNamespaces: Object.freeze(
        (input.allowedNamespaces ?? []).map((n) => n.trim().toLowerCase()).filter(Boolean),
      ),
      deniedTools: Object.freeze(
        (input.deniedTools ?? []).map((t) => t.trim()).filter(Boolean),
      ),
      readOnly: input.readOnly === true,
      purpose: this.sanitizeText(input.purpose ?? 'Explicit workspace-scoped user authorization'),
      grantedAt: now,
      expiresAt: ttlMs !== null ? now + ttlMs : null,
      revokedAt: null,
    })

    this.#grants.set(grantId, grant)
    this.recordAudit({
      moduleId: 'uniidentity',
      event: 'grant-issued',
      workspaceId: ws,
      identityId: id,
      outcome: 'allowed',
      message: `Issued grant ${grantId} (${permissions.join(', ')}) for "${grant.purpose}"`,
    })
    return grant
  }

  verifyGrant(options: {
    readonly grantId?: string | null
    readonly moduleId: string
    readonly workspaceId?: string
    readonly identityId?: string
    readonly sessionId?: string
    readonly requiredPermission: AgentExecutionPermission
    readonly skillId?: string
    readonly mcpNamespace?: string
    readonly mcpToolName?: string
  }): AuthorizationGrant {
    const reqWs = (options.workspaceId ?? this.#workspaceId).trim()
    if (reqWs !== this.#workspaceId) {
      this.recordAudit({
        moduleId: options.moduleId,
        event: 'workspace-mismatch',
        workspaceId: reqWs,
        identityId: options.identityId ?? this.#identityId,
        outcome: 'denied',
        code: 'WORKSPACE_MISMATCH',
        message: `Rejected cross-workspace call (${reqWs} != ${this.#workspaceId})`,
      })
      throw new BatchAgentsError(
        'WORKSPACE_MISMATCH',
        options.moduleId,
        `Workspace mismatch (${reqWs} != ${this.#workspaceId})`,
      )
    }

    if (options.identityId && this.#identityId && options.identityId !== this.#identityId) {
      this.recordAudit({
        moduleId: options.moduleId,
        event: 'identity-mismatch',
        workspaceId: reqWs,
        identityId: options.identityId,
        outcome: 'denied',
        code: 'IDENTITY_MISMATCH',
        message: `Rejected stale identity request (${options.identityId} != ${this.#identityId})`,
      })
      throw new BatchAgentsError(
        'IDENTITY_MISMATCH',
        options.moduleId,
        `Identity mismatch (${options.identityId} != ${this.#identityId})`,
      )
    }

    if (!options.grantId) {
      this.recordAudit({
        moduleId: options.moduleId,
        event: 'missing-authorization',
        workspaceId: reqWs,
        identityId: this.#identityId,
        outcome: 'denied',
        code: 'AUTHORIZATION_REQUIRED',
        message: `Missing explicit authorization for ${options.requiredPermission}`,
      })
      throw new BatchAgentsError(
        'AUTHORIZATION_REQUIRED',
        options.moduleId,
        `Identity or skill selection does not grant execution permission (${options.requiredPermission})`,
      )
    }

    const grant = this.#grants.get(options.grantId)
    if (!grant) {
      const code: BatchAgentsErrorCode = this.#retiredGrantIds.has(options.grantId)
        ? 'REVOKED'
        : 'AUTHORIZATION_REQUIRED'
      throw new BatchAgentsError(code, options.moduleId, 'Authorization grant is missing or retired')
    }

    if (grant.workspaceId !== this.#workspaceId) {
      this.recordAudit({
        moduleId: options.moduleId,
        event: 'grant-workspace-mismatch',
        workspaceId: grant.workspaceId,
        identityId: grant.identityId,
        outcome: 'denied',
        code: 'WORKSPACE_MISMATCH',
        message: `Rejected cross-workspace replay for grant ${grant.grantId}`,
      })
      throw new BatchAgentsError(
        'WORKSPACE_MISMATCH',
        options.moduleId,
        `Grant ${grant.grantId} belongs to workspace "${grant.workspaceId}", not "${this.#workspaceId}"`,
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
        message: `Rejected revoked grant replay ${grant.grantId}`,
      })
      throw new BatchAgentsError('REVOKED', options.moduleId, `Grant ${grant.grantId} has been revoked`)
    }

    if (this.#identityId && grant.identityId !== this.#identityId) {
      this.recordAudit({
        moduleId: options.moduleId,
        event: 'grant-identity-mismatch',
        workspaceId: grant.workspaceId,
        identityId: grant.identityId,
        outcome: 'denied',
        code: 'IDENTITY_MISMATCH',
        message: `Rejected grant ${grant.grantId} belonging to previous identity ${grant.identityId}`,
      })
      throw new BatchAgentsError(
        'IDENTITY_MISMATCH',
        options.moduleId,
        `Grant ${grant.grantId} belongs to identity "${grant.identityId}"`,
      )
    }

    if (grant.generation !== this.#generation) {
      throw new BatchAgentsError(
        'REVOKED',
        options.moduleId,
        `Grant ${grant.grantId} belongs to superseded session generation`,
      )
    }

    if (options.sessionId && options.sessionId !== grant.sessionId) {
      throw new BatchAgentsError(
        'REVOKED',
        options.moduleId,
        `Session mismatch for grant ${grant.grantId}`,
      )
    }

    const now = this.#nowFn()
    if (grant.expiresAt !== null && now >= grant.expiresAt) {
      this.recordAudit({
        moduleId: options.moduleId,
        event: 'grant-expired',
        workspaceId: grant.workspaceId,
        identityId: grant.identityId,
        outcome: 'denied',
        code: 'SESSION_EXPIRED',
        message: `Grant ${grant.grantId} expired`,
      })
      throw new BatchAgentsError(
        'SESSION_EXPIRED',
        options.moduleId,
        `Grant ${grant.grantId} has expired`,
      )
    }

    if (!grant.permissions.includes(options.requiredPermission)) {
      throw new BatchAgentsError(
        'FORBIDDEN',
        options.moduleId,
        `Grant ${grant.grantId} does not include permission "${options.requiredPermission}"`,
      )
    }

    if (
      options.skillId &&
      !grant.allowedSkills.includes('*') &&
      !grant.allowedSkills.includes(options.skillId)
    ) {
      throw new BatchAgentsError(
        'FORBIDDEN',
        options.moduleId,
        `Grant ${grant.grantId} does not permit skill "${options.skillId}"`,
      )
    }

    if (options.mcpToolName && grant.deniedTools.includes(options.mcpToolName)) {
      throw new BatchAgentsError(
        'TOOL_DENIED',
        options.moduleId,
        `Tool "${options.mcpToolName}" is denied by grant policy`,
        { details: { policyCode: 'TOOL_DENIED', tool: options.mcpToolName } },
      )
    }

    if (
      options.mcpNamespace &&
      grant.allowedNamespaces.length > 0 &&
      !grant.allowedNamespaces.includes(options.mcpNamespace.toLowerCase())
    ) {
      throw new BatchAgentsError(
        'NAMESPACE_NOT_ALLOWED',
        options.moduleId,
        `MCP namespace "${options.mcpNamespace}" is not allowed by grant`,
        { details: { policyCode: 'NAMESPACE_NOT_ALLOWED', namespace: options.mcpNamespace } },
      )
    }

    return grant
  }

  issueDelegation(input: IssueDelegationInput): DelegationToken {
    assertNoForbiddenAdminOrSecretInput(input, input.issuerModuleId, this.#canarySecrets)
    const parent = this.#grants.get(input.grantId)
    if (!parent) {
      const code: BatchAgentsErrorCode = this.#retiredGrantIds.has(input.grantId)
        ? 'REVOKED'
        : 'AUTHORIZATION_REQUIRED'
      throw new BatchAgentsError(code, input.issuerModuleId, 'Parent grant not found for delegation')
    }
    if (!parent.permissions.includes(input.permissions[0] ?? 'agent.dispatch')) {
      throw new BatchAgentsError(
        'ESCALATION_DENIED',
        input.issuerModuleId,
        `Delegation cannot escalate permission "${input.permissions[0]}" beyond parent grant`,
      )
    }
    this.verifyGrant({
      grantId: parent.grantId,
      moduleId: input.issuerModuleId,
      requiredPermission: parent.permissions[0] ?? 'agent.dispatch',
    })

    for (const perm of input.permissions) {
      if (!parent.permissions.includes(perm)) {
        throw new BatchAgentsError(
          'ESCALATION_DENIED',
          input.issuerModuleId,
          `Delegation cannot escalate permission "${perm}" beyond parent grant`,
        )
      }
    }

    const reqNamespaces = (input.allowedNamespaces ?? [])
      .map((n) => n.trim().toLowerCase())
      .filter(Boolean)
    if (parent.allowedNamespaces.length > 0) {
      if (reqNamespaces.length === 0) {
        throw new BatchAgentsError(
          'ESCALATION_DENIED',
          input.issuerModuleId,
          'Delegation cannot broaden namespaces beyond restricted parent grant',
        )
      }
      for (const ns of reqNamespaces) {
        if (!parent.allowedNamespaces.includes(ns)) {
          throw new BatchAgentsError(
            'ESCALATION_DENIED',
            input.issuerModuleId,
            `Delegation cannot add namespace "${ns}" outside parent grant`,
          )
        }
      }
    }

    const reqSkills = (input.allowedSkills ?? []).map((s) => s.trim()).filter(Boolean)
    if (!parent.allowedSkills.includes('*')) {
      for (const s of reqSkills) {
        if (s === '*' || !parent.allowedSkills.includes(s)) {
          throw new BatchAgentsError(
            'ESCALATION_DENIED',
            input.issuerModuleId,
            `Delegation cannot add skill "${s}" outside parent grant`,
          )
        }
      }
    }

    if (parent.readOnly && input.readOnly === false) {
      throw new BatchAgentsError(
        'ESCALATION_DENIED',
        input.issuerModuleId,
        'Delegation cannot relax parent grant readOnly constraint',
      )
    }

    const now = this.#nowFn()
    const nonce = randomBytes(12).toString('hex')
    const tokenId = `dlg_${createHash('sha256')
      .update(`${parent.grantId}:${input.targetModuleId}:${nonce}:${now}`)
      .digest('hex')
      .slice(0, 16)}`
    const ttlMs =
      typeof input.ttlMs === 'number' && Number.isFinite(input.ttlMs) && input.ttlMs > 0
        ? input.ttlMs
        : null
    const candidateExpiry = ttlMs !== null ? now + ttlMs : parent.expiresAt
    const expiresAt =
      parent.expiresAt !== null && candidateExpiry !== null
        ? Math.min(parent.expiresAt, candidateExpiry)
        : (candidateExpiry ?? parent.expiresAt)

    const token: DelegationToken = Object.freeze({
      tokenId,
      nonce,
      grantId: parent.grantId,
      workspaceId: parent.workspaceId,
      identityId: parent.identityId,
      sessionId: parent.sessionId,
      generation: parent.generation,
      issuerModuleId: input.issuerModuleId,
      targetModuleId: input.targetModuleId,
      permissions: Object.freeze([...new Set(input.permissions)]),
      allowedNamespaces: Object.freeze(
        reqNamespaces.length > 0 ? reqNamespaces : [...parent.allowedNamespaces],
      ),
      allowedSkills: Object.freeze(
        reqSkills.length > 0 ? reqSkills : [...parent.allowedSkills],
      ),
      readOnly: parent.readOnly || input.readOnly === true,
      purpose: this.sanitizeText(input.purpose ?? parent.purpose),
      issuedAt: now,
      expiresAt,
      consumedAt: null,
      revokedAt: null,
    })

    this.#delegations.set(tokenId, token)
    this.recordAudit({
      moduleId: input.issuerModuleId,
      event: 'delegation-issued',
      workspaceId: parent.workspaceId,
      identityId: parent.identityId,
      outcome: 'allowed',
      message: `Issued delegation ${tokenId} -> ${input.targetModuleId} (${token.permissions.join(', ')})`,
    })
    return token
  }

  consumeDelegation(
    tokenId: string,
    options: {
      readonly targetModuleId: string
      readonly requiredPermission: AgentExecutionPermission
      readonly workspaceId?: string
      readonly mcpNamespace?: string
      readonly mcpToolName?: string
      readonly skillId?: string
      readonly singleUse?: boolean
    },
  ): DelegationToken {
    const token = this.#delegations.get(tokenId)
    if (!token) {
      throw new BatchAgentsError('REVOKED', options.targetModuleId, 'Delegation token not found or retired')
    }

    const reqWs = (options.workspaceId ?? this.#workspaceId).trim()
    if (reqWs !== this.#workspaceId || token.workspaceId !== this.#workspaceId) {
      this.recordAudit({
        moduleId: options.targetModuleId,
        event: 'delegation-workspace-mismatch',
        workspaceId: reqWs,
        identityId: token.identityId,
        outcome: 'denied',
        code: 'WORKSPACE_MISMATCH',
        message: `Rejected cross-workspace delegation ${tokenId}`,
      })
      throw new BatchAgentsError(
        'WORKSPACE_MISMATCH',
        options.targetModuleId,
        `Delegation ${tokenId} belongs to workspace "${token.workspaceId}", not "${this.#workspaceId}"`,
      )
    }

    if (token.revokedAt !== null || token.generation !== this.#generation) {
      this.recordAudit({
        moduleId: options.targetModuleId,
        event: 'delegation-revoked',
        workspaceId: token.workspaceId,
        identityId: token.identityId,
        outcome: 'denied',
        code: 'REVOKED',
        message: `Rejected revoked delegation ${tokenId}`,
      })
      throw new BatchAgentsError('REVOKED', options.targetModuleId, `Delegation ${tokenId} has been revoked`)
    }

    if (this.#usedNonces.has(token.nonce)) {
      this.recordAudit({
        moduleId: options.targetModuleId,
        event: 'delegation-replay-rejected',
        workspaceId: token.workspaceId,
        identityId: token.identityId,
        outcome: 'denied',
        code: 'REVOKED',
        message: `Rejected replayed delegation nonce for ${tokenId}`,
      })
      throw new BatchAgentsError(
        'REVOKED',
        options.targetModuleId,
        `Replay rejected: delegation token ${tokenId} was already consumed`,
      )
    }

    if (token.targetModuleId !== options.targetModuleId) {
      throw new BatchAgentsError(
        'FORBIDDEN',
        options.targetModuleId,
        `Delegation ${tokenId} is scoped to "${token.targetModuleId}", not "${options.targetModuleId}"`,
      )
    }

    this.verifyGrant({
      grantId: token.grantId,
      moduleId: options.targetModuleId,
      workspaceId: options.workspaceId,
      sessionId: token.sessionId,
      requiredPermission: options.requiredPermission,
      skillId: options.skillId,
      mcpNamespace: options.mcpNamespace,
      mcpToolName: options.mcpToolName,
    })

    const now = this.#nowFn()
    if (token.expiresAt !== null && now >= token.expiresAt) {
      throw new BatchAgentsError('SESSION_EXPIRED', options.targetModuleId, `Delegation ${tokenId} expired`)
    }

    if (!token.permissions.includes(options.requiredPermission)) {
      throw new BatchAgentsError(
        'FORBIDDEN',
        options.targetModuleId,
        `Delegation ${tokenId} lacks permission "${options.requiredPermission}"`,
      )
    }

    if (
      options.mcpNamespace &&
      token.allowedNamespaces.length > 0 &&
      !token.allowedNamespaces.includes(options.mcpNamespace.toLowerCase())
    ) {
      throw new BatchAgentsError(
        'NAMESPACE_NOT_ALLOWED',
        options.targetModuleId,
        `Delegation ${tokenId} excludes namespace "${options.mcpNamespace}"`,
        { details: { policyCode: 'NAMESPACE_NOT_ALLOWED', namespace: options.mcpNamespace } },
      )
    }

    if (options.singleUse !== false) {
      this.#usedNonces.add(token.nonce)
      this.#delegations.set(
        tokenId,
        Object.freeze({
          ...token,
          consumedAt: now,
        }),
      )
    }
    return this.#delegations.get(tokenId)!
  }

  revokeGrant(grantId: string, reason = 'User revoked authorization'): boolean {
    const existing = this.#grants.get(grantId)
    if (!existing || existing.revokedAt !== null) return false
    const now = this.#nowFn()
    const cleanReason = this.sanitizeText(reason)
    this.#grants.set(
      grantId,
      Object.freeze({
        ...existing,
        revokedAt: now,
        revocationReason: cleanReason,
      }),
    )
    this.#retiredGrantIds.add(grantId)
    for (const [tid, tok] of this.#delegations.entries()) {
      if (tok.grantId === grantId && tok.revokedAt === null) {
        this.#delegations.set(tid, Object.freeze({ ...tok, revokedAt: now }))
      }
    }
    this.#generation += 1
    this.recordAudit({
      moduleId: 'uniidentity',
      event: 'grant-revoked',
      workspaceId: existing.workspaceId,
      identityId: existing.identityId,
      outcome: 'revoked',
      code: 'REVOKED',
      message: `Revoked grant ${grantId}: ${cleanReason}`,
    })
    return true
  }

  revokeAll(reason = 'Session revoked'): number {
    let count = 0
    const now = this.#nowFn()
    const cleanReason = this.sanitizeText(reason)
    for (const [grantId, grant] of this.#grants.entries()) {
      if (grant.revokedAt === null) {
        this.#grants.set(
          grantId,
          Object.freeze({
            ...grant,
            revokedAt: now,
            revocationReason: cleanReason,
          }),
        )
        this.#retiredGrantIds.add(grantId)
        count += 1
      }
    }
    for (const [tid, tok] of this.#delegations.entries()) {
      if (tok.revokedAt === null) {
        this.#delegations.set(tid, Object.freeze({ ...tok, revokedAt: now }))
      }
    }
    this.#generation += 1
    this.recordAudit({
      moduleId: 'uniidentity',
      event: 'all-grants-revoked',
      workspaceId: this.#workspaceId,
      identityId: this.#identityId,
      outcome: 'revoked',
      code: 'REVOKED',
      message: `Revoked all active grants (${count}): ${cleanReason}`,
    })
    return count
  }

  switchWorkspace(nextWorkspaceId: string): {
    readonly previousWorkspaceId: string
    readonly workspaceId: string
    readonly generation: number
    readonly invalidatedGrants: number
  } {
    const clean = String(nextWorkspaceId ?? '').trim()
    if (!clean) {
      throw new BatchAgentsError('INVALID_PARAMS', 'uniidentity', 'Target workspaceId must not be empty')
    }
    const previousWorkspaceId = this.#workspaceId
    const invalidatedGrants =
      previousWorkspaceId === clean
        ? 0
        : this.revokeAll(`Workspace switched ${previousWorkspaceId} -> ${clean}`)
    this.#workspaceId = clean
    if (previousWorkspaceId !== clean) {
      this.#identityId = null
    }
    return Object.freeze({
      previousWorkspaceId,
      workspaceId: clean,
      generation: this.#generation,
      invalidatedGrants,
    })
  }

  switchIdentity(nextIdentityId: string | null): {
    readonly previousIdentityId: string | null
    readonly identityId: string | null
    readonly generation: number
    readonly invalidatedGrants: number
  } {
    const clean = nextIdentityId === null ? null : String(nextIdentityId).trim() || null
    const previousIdentityId = this.#identityId
    const invalidatedGrants =
      previousIdentityId && previousIdentityId !== clean
        ? this.revokeAll(`Identity switched ${previousIdentityId} -> ${clean ?? 'none'}`)
        : 0
    this.#identityId = clean
    return Object.freeze({
      previousIdentityId,
      identityId: clean,
      generation: this.#generation,
      invalidatedGrants,
    })
  }

  listGrants(workspaceId?: string): readonly AuthorizationGrant[] {
    const ws = workspaceId ?? this.#workspaceId
    return Object.freeze(
      Array.from(this.#grants.values())
        .filter((g) => g.workspaceId === ws)
        .map((g) => this.sanitizeValue(g)),
    )
  }
}
