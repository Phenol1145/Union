/**
 * Union Workbench 受限业务会话内核（纯浏览器/ES2020 实现，零 Node 原生依赖）
 *
 * 职责与安全边界（#126 / #111）：
 * 1. 建立按 `(instanceKey, workspaceId, userId, moduleId)` 隔离的受限业务会话：
 *    - 严禁传入管理端凭据（`mgmt_*`、`admin_*`、`management-*`、`local-admin`、`tokenKind !== 'business-session'`）
 *    - 严禁把业务授权放入 URL（Query 参数 `?token=`、`?gatewayToken=` 或 `user:pass@host`），
 *      亦不在 WebSocket URL 中拼接 `?token=`
 *    - 严禁复用管理端口/管理路径（`/management`、`/console`、`/admin`）或代签管理端会话
 * 2. 状态转换与代际隔离：
 *    - 明确区分 `disconnected`、`connecting`、`connected`、`degraded`、`revoked`、`logged_out`、`switched`
 *    - 撤权（`revoke` / HTTP 401）、退出（`logout`）、切换端口（`switchConnection`）或切换工作区（`switchWorkspace`）时，
 *      立即递增代际、中止全部在途请求（AbortController）并释放 WS 订阅，绝不向视图或日志泄露敏感凭据与个人路径
 * 3. 双引擎独立状态（`unidataengine` / `uniflowengine`）解析与脱敏诊断导出
 */

export type BusinessSessionStatus =
    | 'disconnected'
    | 'connecting'
    | 'connected'
    | 'degraded'
    | 'revoked'
    | 'logged_out'
    | 'switched'

export type BusinessTokenKind = 'business-session'
export type BusinessPermission = 'read' | 'write' | 'network' | 'execute'
export type BusinessEngineId = 'unidataengine' | 'uniflowengine'
export type BusinessEngineHealthState = 'unknown' | 'healthy' | 'degraded' | 'unavailable'

export interface StorageLike {
    getItem(key: string): string | null
    setItem(key: string, value: string): void
    removeItem?(key: string): void
}

export interface BusinessSessionScope {
    userId: string
    workspaceId: string
    moduleId: string
    taskId?: string
}

export interface BusinessEngineSnapshot {
    engine: BusinessEngineId
    status: BusinessEngineHealthState
    available: boolean
    reason?: string
    lastCheckedAt: number | null
}

export interface BusinessSessionLogEntry {
    ts: number
    level: 'info' | 'warn' | 'error'
    event: string
    generation: number
    instanceKey: string
    workspaceId: string
    code?: string
    message: string
}

export interface BusinessSessionViewSnapshot {
    sessionId: string
    generation: number
    status: BusinessSessionStatus
    instanceKey: string
    endpointDisplay: string | null
    scope: BusinessSessionScope
    hasToken: boolean
    grantedOperations: string[]
    engines: {
        unidataengine: BusinessEngineSnapshot
        uniflowengine: BusinessEngineSnapshot
    }
    invalidationReason?: string
    updatedAt: number
}

export interface BusinessSessionDiagnosticsExport {
    snapshot: BusinessSessionViewSnapshot
    logs: BusinessSessionLogEntry[]
}

export interface BusinessSessionConnectOptions {
    url: string
    token?: string
    tokenKind?: BusinessTokenKind | string
    workspaceId?: string
    userId?: string
    moduleId?: string
    taskId?: string
    grants?: Record<string, readonly BusinessPermission[]> | readonly string[]
    managementUrl?: string
    persist?: boolean
    timeoutMs?: number
    fetchFn?: typeof fetch
    [key: string]: unknown
}

export type WorkbenchSessionErrorCode =
    | 'FORBIDDEN'
    | 'UNAUTHORIZED'
    | 'INVALID_PARAMS'
    | 'SESSION_REVOKED'
    | 'SESSION_LOGGED_OUT'
    | 'WORKSPACE_SWITCHED'
    | 'DISCONNECTED'
    | 'NETWORK_ERROR'
    | 'TIMEOUT'
    | 'INTERNAL'

// ---------- Pure-TS synchronous SHA-256 (zero Node deps) ----------

const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function rotr(n: number, x: number): number {
    return (x >>> n) | (x << (32 - n))
}

export function sha256Hex(input: string): string {
    const data = new TextEncoder().encode(input)
    const bitLen = data.length * 8
    const paddedLen = Math.ceil((data.length + 9) / 64) * 64
    const padded = new Uint8Array(paddedLen)
    padded.set(data)
    padded[data.length] = 0x80
    const view = new DataView(padded.buffer)
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
    view.setUint32(paddedLen - 4, bitLen >>> 0, false)

    let h0 = 0x6a09e667
    let h1 = 0xbb67ae85
    let h2 = 0x3c6ef372
    let h3 = 0xa54ff53a
    let h4 = 0x510e527f
    let h5 = 0x9b05688c
    let h6 = 0x1f83d9ab
    let h7 = 0x5be0cd19

    const w = new Uint32Array(64)
    for (let offset = 0; offset < paddedLen; offset += 64) {
        for (let i = 0; i < 16; i++) {
            w[i] = view.getUint32(offset + i * 4, false)
        }
        for (let i = 16; i < 64; i++) {
            const s0 = rotr(7, w[i - 15]) ^ rotr(18, w[i - 15]) ^ (w[i - 15] >>> 3)
            const s1 = rotr(17, w[i - 2]) ^ rotr(19, w[i - 2]) ^ (w[i - 2] >>> 10)
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
        }

        let a = h0
        let b = h1
        let c = h2
        let d = h3
        let e = h4
        let f = h5
        let g = h6
        let h = h7

        for (let i = 0; i < 64; i++) {
            const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e)
            const ch = (e & f) ^ (~e & g)
            const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0
            const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a)
            const maj = (a & b) ^ (a & c) ^ (b & c)
            const temp2 = (S0 + maj) >>> 0

            h = g
            g = f
            f = e
            e = (d + temp1) >>> 0
            d = c
            c = b
            b = a
            a = (temp1 + temp2) >>> 0
        }

        h0 = (h0 + a) >>> 0
        h1 = (h1 + b) >>> 0
        h2 = (h2 + c) >>> 0
        h3 = (h3 + d) >>> 0
        h4 = (h4 + e) >>> 0
        h5 = (h5 + f) >>> 0
        h6 = (h6 + g) >>> 0
        h7 = (h7 + h) >>> 0
    }

    return [h0, h1, h2, h3, h4, h5, h6, h7]
        .map(x => x.toString(16).padStart(8, '0'))
        .join('')
}

export function canonicalizeForDigest(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(canonicalizeForDigest)
    }
    if (value !== null && typeof value === 'object') {
        const record = value as Record<string, unknown>
        const out: Record<string, unknown> = {}
        for (const key of Object.keys(record).sort()) {
            const v = record[key]
            if (v !== undefined) {
                out[key] = canonicalizeForDigest(v)
            }
        }
        return out
    }
    return value
}

export function canonicalContentDigest(value: unknown): string {
    return sha256Hex(JSON.stringify(canonicalizeForDigest(value)))
}

// ---------- Sanitization & Security Guards ----------

const FORBIDDEN_OPTION_KEYS = new Set([
    'adminToken',
    'admin_token',
    'managementToken',
    'management_token',
    'managementSession',
    'management_session',
    'localAdmin',
    'local_admin',
    'backendEngine',
    'engineHost',
    'cordisContext',
    'secrets',
    'rawSecrets',
])

const ADMIN_TOKEN_PREFIX_RE = /^(?:mgmt[_-]|admin[_-]|management[_-]|local-admin\b|root[_-]admin)/i

const SENSITIVE_KEY_RE =
    /^(?:token|auth|adminToken|admin_token|managementToken|management_token|managementSession|secret|secretBody|secret_body|password|passwd|apiKey|api_key|privateKey|private_key|authorization|cookie|credentials|vaultRoot|workspaceRoot|materialsRoot|productRoot|filePath|absPath)$/i

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
    /\b(?:bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{4,}\b/gi,
    /\b(?:access[_-]?token|auth[_-]?token|admin[_-]?token|management[_-]?token|gateway[_-]?token|api[_-]?key|secret(?:[_-]?body)?|password|passwd|credential|authorization|cookie|private[_-]?key)\s*[:=]\s*['"]?[^\s'",;}{)\]]+/gi,
    /\b(?:sk|pk|ghp|gho|ghu|ghs|ghr|pat|xox[baprs]|mgmt|admin)[_-][A-Za-z0-9_-]{3,}\b/gi,
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    /([?&](?:token|gatewayToken|auth|secret|password|key)=)[^&\s#'"]+/gi,
]

const PERSONAL_PATH_PATTERNS: readonly RegExp[] = [
    /file:\/\/\/(?:Users|home)\/[^\s'"`,;)}\]]+/gi,
    /file:\/\/\/[A-Za-z]:\/Users\/[^\s'"`,;)}\]]+/gi,
    /(?:^|(?<=[\s'"`(=,:]))\/(?:Users|home)\/[^\s'"`,;)}\]]+/g,
    /(?:^|(?<=[\s'"`(=,:]))[A-Za-z]:\\Users\\[^\s'"`,;)}\]]+/gi,
]

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function sanitizeWorkbenchText(
    raw: string,
    extraSecrets: Iterable<string> = [],
    extraPersonalPaths: Iterable<string> = [],
    maxLength = 320,
): string {
    let clean = String(raw ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim()
    for (const pathItem of extraPersonalPaths) {
        if (typeof pathItem === 'string' && pathItem.trim().length >= 3) {
            clean = clean.replace(new RegExp(escapeRegExp(pathItem.trim()), 'g'), '<redacted-path>')
        }
    }
    for (const pattern of PERSONAL_PATH_PATTERNS) {
        pattern.lastIndex = 0
        clean = clean.replace(pattern, '<redacted-path>')
    }
    for (const secret of extraSecrets) {
        if (typeof secret === 'string' && secret.trim().length >= 4) {
            clean = clean.replace(new RegExp(escapeRegExp(secret.trim()), 'g'), '[REDACTED]')
        }
    }
    for (const pattern of SECRET_VALUE_PATTERNS) {
        pattern.lastIndex = 0
        clean = clean.replace(pattern, (_m, prefix) => (prefix ? `${prefix}[REDACTED]` : '[REDACTED]'))
    }
    if (clean.length > maxLength) {
        clean = `${clean.slice(0, maxLength - 3)}...`
    }
    return clean || '会话操作未完成'
}

export function sanitizeWorkbenchData(
    value: unknown,
    extraSecrets: Iterable<string> = [],
    extraPersonalPaths: Iterable<string> = [],
    depth = 0,
): unknown {
    if (depth > 8) return '[TRUNCATED]'
    if (value === null || value === undefined) return value
    if (typeof value === 'string') {
        return sanitizeWorkbenchText(value, extraSecrets, extraPersonalPaths, 500)
    }
    if (typeof value === 'number' || typeof value === 'boolean') return value
    if (Array.isArray(value)) {
        return value.map(item => sanitizeWorkbenchData(item, extraSecrets, extraPersonalPaths, depth + 1))
    }
    if (typeof value === 'object') {
        const out: Record<string, unknown> = {}
        for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
            if (SENSITIVE_KEY_RE.test(key)) {
                out[key] = /path|root|dir/i.test(key) ? '<redacted-path>' : '[REDACTED]'
            } else {
                out[key] = sanitizeWorkbenchData(val, extraSecrets, extraPersonalPaths, depth + 1)
            }
        }
        return out
    }
    return String(value)
}

export function sanitizeEndpointForDisplay(rawUrl: string | null | undefined): string | null {
    if (!rawUrl || !rawUrl.trim()) return null
    try {
        const withProto = /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `http://${rawUrl.trim()}`
        const parsed = new URL(withProto)
        return `${parsed.protocol}//${parsed.host}`
    } catch {
        return '<invalid-endpoint>'
    }
}

export class WorkbenchSessionError extends Error {
    public readonly code: WorkbenchSessionErrorCode
    public readonly status?: number
    public readonly details?: Record<string, unknown>

    constructor(
        code: WorkbenchSessionErrorCode,
        message: string,
        options: {
            status?: number
            details?: Record<string, unknown>
            secrets?: Iterable<string>
            personalPaths?: Iterable<string>
        } = {},
    ) {
        super(sanitizeWorkbenchText(message, options.secrets, options.personalPaths))
        this.name = 'WorkbenchSessionError'
        this.code = code
        this.status = options.status
        this.details = options.details
            ? (sanitizeWorkbenchData(options.details, options.secrets, options.personalPaths) as Record<string, unknown>)
            : undefined
    }
}

export function assertNoAdminOrManagementToken(
    token: string | undefined,
    tokenKind?: string,
    secrets: Iterable<string> = [],
): void {
    if (tokenKind !== undefined && tokenKind !== 'business-session') {
        throw new WorkbenchSessionError(
            'FORBIDDEN',
            `业务会话仅接受 business-session 令牌类型，拒绝: ${tokenKind}`,
            { secrets },
        )
    }
    if (typeof token === 'string') {
        const clean = token.trim()
        if (clean && ADMIN_TOKEN_PREFIX_RE.test(clean)) {
            throw new WorkbenchSessionError('FORBIDDEN', '业务会话禁止使用管理端或管理员令牌', {
                secrets: [...secrets, clean],
            })
        }
    }
}

export function assertNoForbiddenSessionOptions(raw: Record<string, unknown>): void {
    for (const key of Object.keys(raw)) {
        if (FORBIDDEN_OPTION_KEYS.has(key)) {
            throw new WorkbenchSessionError('FORBIDDEN', `业务会话禁止传入管理或特权参数: ${key}`)
        }
    }
    if (raw.local === true || raw.entry === 'local-admin') {
        throw new WorkbenchSessionError('FORBIDDEN', '业务会话禁止以 local-admin 身份接入')
    }
    if (raw.channel === 'management-api') {
        throw new WorkbenchSessionError('FORBIDDEN', '业务会话禁止使用 management-api 控制面通道')
    }
}

export function assertSafeBusinessGatewayUrl(
    rawUrl: string,
    managementUrl?: string,
    secrets: Iterable<string> = [],
): string {
    const trimmed = rawUrl.trim()
    if (!trimmed) {
        throw new WorkbenchSessionError('INVALID_PARAMS', 'Gateway URL 不能为空', { secrets })
    }
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
    let parsed: URL
    try {
        parsed = new URL(withProto)
    } catch {
        throw new WorkbenchSessionError('INVALID_PARAMS', 'Gateway URL 格式无效', { secrets })
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new WorkbenchSessionError('FORBIDDEN', `不支持的 Gateway 协议: ${parsed.protocol}`, { secrets })
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw new WorkbenchSessionError(
            'FORBIDDEN',
            'Gateway URL 禁止携带用户凭据、查询参数(?token=)或锚点片段',
            { secrets },
        )
    }
    if (/\/(?:management|console|admin)(?:\/|$)/i.test(parsed.pathname)) {
        throw new WorkbenchSessionError('FORBIDDEN', '业务会话禁止连接 UniGateway 管理端路径', { secrets })
    }
    const cleanBase = `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`.replace(/\/+$/, '')
    if (managementUrl && managementUrl.trim()) {
        const mgmtWithProto = /^https?:\/\//i.test(managementUrl.trim())
            ? managementUrl.trim()
            : `http://${managementUrl.trim()}`
        try {
            const mgmtParsed = new URL(mgmtWithProto)
            if (mgmtParsed.origin === parsed.origin) {
                throw new WorkbenchSessionError('FORBIDDEN', '业务会话不得复用 UniGateway 管理台端口', { secrets })
            }
        } catch (err) {
            if (err instanceof WorkbenchSessionError) throw err
        }
    }
    return cleanBase
}

export function rejectManagementSigning(action = 'signManagementToken'): never {
    throw new WorkbenchSessionError('FORBIDDEN', `工作台业务视图无权执行管理端代签 (${action})`)
}

export function instanceKeyForUrl(rawUrl: string): string {
    const clean = sanitizeEndpointForDisplay(rawUrl)
    return clean && clean !== '<invalid-endpoint>' ? clean : 'unconfigured'
}

export const SCOPED_TOKEN_STORAGE_PREFIX = 'union:gateway:business-token:v2:'

export function scopedTokenStorageKey(instanceKey: string, workspaceId: string): string {
    const digest = sha256Hex(JSON.stringify([instanceKey, workspaceId])).slice(0, 24)
    return `${SCOPED_TOKEN_STORAGE_PREFIX}${digest}`
}

export function defaultBrowserStorage(): StorageLike | null {
    try {
        if (typeof localStorage !== 'undefined') return localStorage
    } catch {
        // ignore
    }
    return null
}

// ---------- Scoped Business Session Manager ----------

export interface WorkbenchBusinessSessionOptions {
    storage?: StorageLike | null
    fetchFn?: typeof fetch
    defaultUrl?: string
    workspaceId?: string
    userId?: string
    moduleId?: string
}

export class WorkbenchBusinessSession {
    public readonly sessionId: string
    private storage: StorageLike | null
    private customFetchFn: typeof fetch | null
    private generation = 0
    private status: BusinessSessionStatus = 'disconnected'
    private scope: BusinessSessionScope
    private instanceKey: string
    private baseUrl: string
    private token = ''
    private invalidationReason: string | undefined
    private grants: Record<string, readonly BusinessPermission[]> | readonly string[] | undefined
    private managementUrl: string | undefined
    private inFlight = new Set<AbortController>()
    private wsDisposers = new Set<() => void>()
    private secrets = new Set<string>()
    private personalPaths = new Set<string>()
    private logs: BusinessSessionLogEntry[] = []
    private engines: { unidataengine: BusinessEngineSnapshot; uniflowengine: BusinessEngineSnapshot } = {
        unidataengine: { engine: 'unidataengine', status: 'unknown', available: false, lastCheckedAt: null },
        uniflowengine: { engine: 'uniflowengine', status: 'unknown', available: false, lastCheckedAt: null },
    }
    private updatedAt = Date.now()

    constructor(options: WorkbenchBusinessSessionOptions = {}) {
        this.sessionId = `wb_sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
        this.storage = options.storage !== undefined ? options.storage : defaultBrowserStorage()
        this.customFetchFn = options.fetchFn ?? null
        this.baseUrl = options.defaultUrl ? assertSafeBusinessGatewayUrl(options.defaultUrl) : ''
        this.instanceKey = this.baseUrl ? instanceKeyForUrl(this.baseUrl) : 'unconfigured'
        this.scope = {
            userId: options.userId ?? 'workbench-local-user',
            workspaceId: options.workspaceId ?? 'ws-local-default',
            moduleId: options.moduleId ?? 'workbench',
        }
    }

    public getGeneration(): number {
        return this.generation
    }

    public getStatus(): BusinessSessionStatus {
        return this.status
    }

    public getScope(): BusinessSessionScope {
        return { ...this.scope }
    }

    public getInstanceKey(): string {
        return this.instanceKey
    }

    public getBaseUrl(): string {
        return this.baseUrl
    }

    public hasToken(): boolean {
        return this.token.length > 0
    }

    public getInvalidationReason(): string | undefined {
        return this.invalidationReason
    }

    public addPersonalPath(p: string): void {
        if (typeof p === 'string' && p.trim().length >= 3) {
            this.personalPaths.add(p.trim())
        }
    }

    public getSecretsForRedaction(): ReadonlySet<string> {
        return this.secrets
    }

    public getPersonalPathsForRedaction(): ReadonlySet<string> {
        return this.personalPaths
    }

    public registerWsDisposer(dispose: () => void): () => void {
        this.wsDisposers.add(dispose)
        return () => {
            this.wsDisposers.delete(dispose)
        }
    }

    private abortAllInFlight(reason: string): void {
        for (const ctrl of Array.from(this.inFlight)) {
            try {
                ctrl.abort(new Error(reason))
            } catch {
                // ignore
            }
        }
        this.inFlight.clear()
        for (const dispose of Array.from(this.wsDisposers)) {
            try {
                dispose()
            } catch {
                // ignore
            }
        }
        this.wsDisposers.clear()
    }

    private recordLog(
        level: 'info' | 'warn' | 'error',
        event: string,
        message: string,
        code?: string,
    ): void {
        if (this.logs.length >= 256) {
            this.logs.shift()
        }
        this.logs.push({
            ts: Date.now(),
            level,
            event,
            generation: this.generation,
            instanceKey: this.instanceKey,
            workspaceId: this.scope.workspaceId,
            ...(code ? { code } : {}),
            message: sanitizeWorkbenchText(message, this.secrets, this.personalPaths),
        })
    }

    private loadScopedToken(instanceKey: string, workspaceId: string): string {
        if (!this.storage) return ''
        try {
            return (this.storage.getItem(scopedTokenStorageKey(instanceKey, workspaceId)) ?? '').trim()
        } catch {
            return ''
        }
    }

    private saveScopedToken(instanceKey: string, workspaceId: string, token: string): void {
        if (!this.storage) return
        const key = scopedTokenStorageKey(instanceKey, workspaceId)
        try {
            if (token) {
                this.storage.setItem(key, token)
            } else {
                this.storage.removeItem?.(key)
            }
        } catch {
            // ignore storage quota / privacy mode errors
        }
    }

    public configure(options: Partial<BusinessSessionConnectOptions>): {
        baseUrl: string
        instanceKey: string
        tokenChanged: boolean
        urlChanged: boolean
    } {
        assertNoForbiddenSessionOptions(options as Record<string, unknown>)
        if (options.managementUrl !== undefined) {
            this.managementUrl = options.managementUrl
        }
        assertNoAdminOrManagementToken(
            typeof options.token === 'string' ? options.token : undefined,
            typeof options.tokenKind === 'string' ? options.tokenKind : undefined,
            this.secrets,
        )

        if (options.fetchFn !== undefined) {
            this.customFetchFn = options.fetchFn
        }
        if (options.userId !== undefined && options.userId.trim()) {
            this.scope = { ...this.scope, userId: options.userId.trim() }
        }
        if (options.moduleId !== undefined && options.moduleId.trim()) {
            this.scope = { ...this.scope, moduleId: options.moduleId.trim() }
        }
        if (options.taskId !== undefined) {
            this.scope = { ...this.scope, taskId: options.taskId.trim() || undefined }
        }
        if (options.grants !== undefined) {
            this.grants = options.grants
        }

        let urlChanged = false
        let tokenChanged = false
        const prevInstanceKey = this.instanceKey

        if (options.url !== undefined) {
            const safeUrl = assertSafeBusinessGatewayUrl(options.url, this.managementUrl, this.secrets)
            const nextKey = instanceKeyForUrl(safeUrl)
            urlChanged = safeUrl !== this.baseUrl || nextKey !== prevInstanceKey
            if (urlChanged) {
                this.generation += 1
                this.abortAllInFlight(`endpoint-changed:${nextKey}`)
                this.baseUrl = safeUrl
                this.instanceKey = nextKey
                // Isolate token per instance: NEVER carry over old instance's token when URL changes!
                if (options.token === undefined) {
                    const loaded = this.loadScopedToken(nextKey, this.scope.workspaceId)
                    if (loaded !== this.token) {
                        this.token = loaded
                        tokenChanged = true
                    }
                }
                this.recordLog('info', 'session.endpoint_changed', `endpoint switched to ${nextKey}`)
            }
        }

        if (options.workspaceId !== undefined && options.workspaceId.trim()) {
            const nextWs = options.workspaceId.trim()
            if (nextWs !== this.scope.workspaceId) {
                this.switchWorkspace({ workspaceId: nextWs, token: options.token, persist: options.persist })
                return { baseUrl: this.baseUrl, instanceKey: this.instanceKey, tokenChanged: true, urlChanged }
            }
        }

        if (options.token !== undefined) {
            const clean = options.token.trim()
            if (clean) {
                this.secrets.add(clean)
                if (this.status === 'revoked' || this.status === 'logged_out') {
                    this.status = 'disconnected'
                    this.invalidationReason = undefined
                }
            }
            if (clean !== this.token) {
                this.token = clean
                tokenChanged = true
            }
            if (options.persist !== false && this.instanceKey !== 'unconfigured') {
                this.saveScopedToken(this.instanceKey, this.scope.workspaceId, clean)
            }
        }

        this.updatedAt = Date.now()
        return { baseUrl: this.baseUrl, instanceKey: this.instanceKey, tokenChanged, urlChanged }
    }

    public getActiveToken(): string {
        return this.token
    }

    public updateHealthFromGateway(health: Record<string, unknown> | null): void {
        const now = Date.now()
        if (!health || health.ok !== true) {
            this.engines = {
                unidataengine: {
                    engine: 'unidataengine',
                    status: 'unavailable',
                    available: false,
                    reason: 'gateway-unreachable',
                    lastCheckedAt: now,
                },
                uniflowengine: {
                    engine: 'uniflowengine',
                    status: 'unavailable',
                    available: false,
                    reason: 'gateway-unreachable',
                    lastCheckedAt: now,
                },
            }
            if (this.status === 'connected' || this.status === 'connecting') {
                this.status = 'degraded'
            }
            this.updatedAt = now
            return
        }

        for (const pathKey of ['vaultRoot', 'workspaceRoot', 'materialsRoot', 'productRoot'] as const) {
            const val = health[pathKey]
            if (typeof val === 'string') this.addPersonalPath(val)
        }

        const services = Array.isArray(health.services)
            ? (health.services as Array<{ id?: string; status?: string; available?: boolean }>)
            : null

        if (services) {
            const dataSvc = services.find(s => s.id === 'unidataengine')
            const flowSvc = services.find(s => s.id === 'uniflowengine')
            const dataOk = Boolean(dataSvc && dataSvc.available !== false && dataSvc.status !== 'unavailable')
            const flowOk = Boolean(flowSvc && flowSvc.available !== false && flowSvc.status !== 'unavailable')
            this.engines = {
                unidataengine: {
                    engine: 'unidataengine',
                    status: dataOk ? 'healthy' : 'unavailable',
                    available: dataOk,
                    reason: dataOk ? undefined : 'unidataengine-unavailable',
                    lastCheckedAt: now,
                },
                uniflowengine: {
                    engine: 'uniflowengine',
                    status: flowOk ? 'healthy' : 'unavailable',
                    available: flowOk,
                    reason: flowOk ? undefined : 'uniflowengine-unavailable',
                    lastCheckedAt: now,
                },
            }
            this.status = dataOk && flowOk ? 'connected' : 'degraded'
        } else {
            this.engines = {
                unidataengine: { engine: 'unidataengine', status: 'healthy', available: true, lastCheckedAt: now },
                uniflowengine: { engine: 'uniflowengine', status: 'unknown', available: false, lastCheckedAt: now },
            }
            this.status = 'connected'
        }
        this.invalidationReason = undefined
        this.updatedAt = now
        this.recordLog('info', 'session.health_updated', `status=${this.status}`)
    }

    public async connect(options: BusinessSessionConnectOptions): Promise<boolean> {
        this.configure(options)
        this.status = 'connecting'
        this.invalidationReason = undefined
        this.generation += 1
        const gen = this.generation

        const fetchFn = this.customFetchFn ?? globalThis.fetch?.bind(globalThis)
        if (typeof fetchFn !== 'function') {
            this.status = 'disconnected'
            throw new WorkbenchSessionError('NETWORK_ERROR', '当前运行环境不支持 fetch API')
        }

        const ctrl = new AbortController()
        this.inFlight.add(ctrl)
        const timer = setTimeout(() => ctrl.abort(), options.timeoutMs ?? 1500)
        try {
            const res = await fetchFn(`${this.baseUrl}/health`, {
                method: 'GET',
                headers: { Accept: 'application/json' },
                signal: ctrl.signal,
            })
            if (gen !== this.generation) {
                return false
            }
            if (!res.ok) {
                this.status = 'disconnected'
                this.recordLog('warn', 'session.connect_failed', `HTTP ${res.status}`)
                return false
            }
            const health = (await res.json()) as Record<string, unknown>
            if (health?.ok === true) {
                this.updateHealthFromGateway(health)
                return true
            }
            this.status = 'disconnected'
            return false
        } catch (err) {
            if (this.status === 'connecting') {
                this.status = 'disconnected'
            }
            const reason = err instanceof Error ? err.message : String(err)
            this.recordLog('warn', 'session.connect_error', reason)
            return false
        } finally {
            clearTimeout(timer)
            this.inFlight.delete(ctrl)
        }
    }

    public disconnect(reason = '用户断开网关连接，切换为离线模式'): void {
        this.generation += 1
        this.status = 'disconnected'
        this.invalidationReason = sanitizeWorkbenchText(reason, this.secrets, this.personalPaths)
        this.abortAllInFlight(this.invalidationReason)
        this.engines = {
            unidataengine: { engine: 'unidataengine', status: 'unavailable', available: false, lastCheckedAt: Date.now() },
            uniflowengine: { engine: 'uniflowengine', status: 'unavailable', available: false, lastCheckedAt: Date.now() },
        }
        this.updatedAt = Date.now()
        this.recordLog('info', 'session.disconnected', this.invalidationReason)
    }

    public revoke(reason = '业务会话授权已被撤销'): void {
        this.generation += 1
        this.status = 'revoked'
        this.invalidationReason = sanitizeWorkbenchText(reason, this.secrets, this.personalPaths)
        const oldToken = this.token
        if (oldToken) this.secrets.add(oldToken)
        this.token = ''
        if (this.instanceKey !== 'unconfigured') {
            this.saveScopedToken(this.instanceKey, this.scope.workspaceId, '')
        }
        this.abortAllInFlight(this.invalidationReason)
        this.updatedAt = Date.now()
        this.recordLog('warn', 'session.revoked', this.invalidationReason, 'SESSION_REVOKED')
    }

    public logout(reason = '用户已退出业务会话'): void {
        this.generation += 1
        this.status = 'logged_out'
        this.invalidationReason = sanitizeWorkbenchText(reason, this.secrets, this.personalPaths)
        if (this.token) this.secrets.add(this.token)
        this.token = ''
        if (this.instanceKey !== 'unconfigured') {
            this.saveScopedToken(this.instanceKey, this.scope.workspaceId, '')
        }
        this.abortAllInFlight(this.invalidationReason)
        this.updatedAt = Date.now()
        this.recordLog('info', 'session.logged_out', this.invalidationReason, 'SESSION_LOGGED_OUT')
    }

    public revokeGrant(operationId: string, reason = '操作授权已被撤销'): boolean {
        if (!this.grants) return false
        let removed = false
        if (Array.isArray(this.grants)) {
            const next = this.grants.filter(id => id !== operationId)
            removed = next.length !== this.grants.length
            if (removed) this.grants = next
        } else {
            const copy = { ...(this.grants as Record<string, readonly BusinessPermission[]>) }
            if (Object.prototype.hasOwnProperty.call(copy, operationId)) {
                delete copy[operationId]
                this.grants = copy
                removed = true
            }
        }
        if (removed) {
            this.recordLog('warn', 'grant.revoked', `${operationId}: ${reason}`, 'FORBIDDEN')
            this.updatedAt = Date.now()
        }
        return removed
    }

    public switchWorkspace(next: {
        workspaceId: string
        url?: string
        token?: string
        tokenKind?: BusinessTokenKind | string
        grants?: Record<string, readonly BusinessPermission[]> | readonly string[]
        moduleId?: string
        persist?: boolean
    }): { generation: number; scope: BusinessSessionScope; instanceKey: string } {
        const nextWs = next.workspaceId.trim()
        if (!nextWs) {
            throw new WorkbenchSessionError('INVALID_PARAMS', 'workspaceId 不能为空')
        }
        assertNoAdminOrManagementToken(next.token, next.tokenKind, this.secrets)

        const prevWs = this.scope.workspaceId
        this.generation += 1
        const switchReason = `工作区已从 ${prevWs} 切换至 ${nextWs}`
        this.abortAllInFlight(switchReason)

        if (next.url !== undefined) {
            const safeUrl = assertSafeBusinessGatewayUrl(next.url, this.managementUrl, this.secrets)
            this.baseUrl = safeUrl
            this.instanceKey = instanceKeyForUrl(safeUrl)
        }

        this.scope = {
            ...this.scope,
            workspaceId: nextWs,
            ...(next.moduleId?.trim() ? { moduleId: next.moduleId.trim() } : {}),
        }

        if (next.grants !== undefined) {
            this.grants = next.grants
        }

        // Strict per-(instance, workspace) token isolation: never leak previous workspace's token
        if (next.token !== undefined) {
            const clean = next.token.trim()
            if (clean) this.secrets.add(clean)
            this.token = clean
            if (next.persist !== false && this.instanceKey !== 'unconfigured') {
                this.saveScopedToken(this.instanceKey, nextWs, clean)
            }
        } else {
            this.token =
                this.instanceKey !== 'unconfigured'
                    ? this.loadScopedToken(this.instanceKey, nextWs)
                    : ''
        }

        this.status = 'switched'
        this.invalidationReason = switchReason
        this.updatedAt = Date.now()
        this.recordLog('info', 'workspace.switched', switchReason, 'WORKSPACE_SWITCHED')
        return {
            generation: this.generation,
            scope: { ...this.scope },
            instanceKey: this.instanceKey,
        }
    }

    public assertOperationPermitted(operationId: string): void {
        if (this.status === 'revoked') {
            throw new WorkbenchSessionError('SESSION_REVOKED', this.invalidationReason || '业务会话授权已被撤销', {
                secrets: this.secrets,
                personalPaths: this.personalPaths,
            })
        }
        if (this.status === 'logged_out') {
            throw new WorkbenchSessionError('SESSION_LOGGED_OUT', this.invalidationReason || '业务会话已退出', {
                secrets: this.secrets,
                personalPaths: this.personalPaths,
            })
        }
        if (!this.grants) return
        if (Array.isArray(this.grants)) {
            if (!this.grants.includes(operationId)) {
                throw new WorkbenchSessionError('FORBIDDEN', `操作 ${operationId} 未在当前会话授权中`, {
                    secrets: this.secrets,
                    personalPaths: this.personalPaths,
                })
            }
            return
        }
        const map = this.grants as Record<string, readonly BusinessPermission[]>
        if (!Object.prototype.hasOwnProperty.call(map, operationId) || map[operationId].length === 0) {
            throw new WorkbenchSessionError('FORBIDDEN', `操作 ${operationId} 未获授权或权限已撤销`, {
                secrets: this.secrets,
                personalPaths: this.personalPaths,
            })
        }
    }

    public trackAbortController(ctrl: AbortController): () => void {
        this.inFlight.add(ctrl)
        return () => {
            this.inFlight.delete(ctrl)
        }
    }

    public buildCleanWebSocketUrl(baseUrlOverride?: string): string {
        const raw = baseUrlOverride ? assertSafeBusinessGatewayUrl(baseUrlOverride, this.managementUrl, this.secrets) : this.baseUrl
        const clean = raw || 'http://127.0.0.1:47290'
        const wsBase = clean.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:')
        // NEVER attach ?token= to WebSocket URL!
        return `${wsBase}/ws`
    }

    public toViewSnapshot(): BusinessSessionViewSnapshot {
        const grantedOperations = !this.grants
            ? []
            : Array.isArray(this.grants)
                ? [...this.grants]
                : Object.keys(this.grants)
        return {
            sessionId: this.sessionId,
            generation: this.generation,
            status: this.status,
            instanceKey: this.instanceKey,
            endpointDisplay: sanitizeEndpointForDisplay(this.baseUrl),
            scope: { ...this.scope },
            hasToken: this.token.length > 0,
            grantedOperations,
            engines: {
                unidataengine: { ...this.engines.unidataengine },
                uniflowengine: { ...this.engines.uniflowengine },
            },
            ...(this.invalidationReason ? { invalidationReason: this.invalidationReason } : {}),
            updatedAt: this.updatedAt,
        }
    }

    public getSanitizedLogs(): BusinessSessionLogEntry[] {
        return this.logs.map(entry => ({ ...entry }))
    }

    public exportDiagnostics(): BusinessSessionDiagnosticsExport {
        return {
            snapshot: this.toViewSnapshot(),
            logs: this.getSanitizedLogs(),
        }
    }

    public resetForTest(): void {
        this.generation = 0
        this.status = 'disconnected'
        this.invalidationReason = undefined
        this.abortAllInFlight('test-reset')
        this.baseUrl = ''
        this.instanceKey = 'unconfigured'
        this.token = ''
        this.grants = undefined
        this.managementUrl = undefined
        this.customFetchFn = null
        this.scope = {
            userId: 'workbench-local-user',
            workspaceId: 'ws-local-default',
            moduleId: 'workbench',
        }
        this.secrets.clear()
        this.personalPaths.clear()
        this.logs = []
        this.engines = {
            unidataengine: { engine: 'unidataengine', status: 'unknown', available: false, lastCheckedAt: null },
            uniflowengine: { engine: 'uniflowengine', status: 'unknown', available: false, lastCheckedAt: null },
        }
        this.updatedAt = Date.now()
    }
}

export function createWorkbenchBusinessSession(
    options?: WorkbenchBusinessSessionOptions,
): WorkbenchBusinessSession {
    return new WorkbenchBusinessSession(options)
}
