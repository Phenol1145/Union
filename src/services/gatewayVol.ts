import { ref } from 'vue'
import type { AnyDocument, PolymorphicProjection } from '@/types'
import { makeWrapper, parseOlook, type OLookFile } from './olookFile'
import { createVolBackend, type VolBackend } from './volBackend'
import { isDesktopStandalone } from './vscodeVol'
import {
    WorkbenchBusinessSession,
    WorkbenchSessionError,
    assertNoAdminOrManagementToken,
    assertSafeBusinessGatewayUrl,
    createWorkbenchBusinessSession,
    rejectManagementSigning,
    sanitizeWorkbenchData,
    sanitizeWorkbenchText,
    type BusinessEngineSnapshot,
    type BusinessPermission,
    type BusinessSessionDiagnosticsExport,
    type BusinessSessionStatus,
    type BusinessSessionViewSnapshot,
    type BusinessTokenKind,
    type StorageLike,
} from './workbenchSession'

export {
    WorkbenchBusinessSession,
    createWorkbenchBusinessSession,
    type BusinessEngineSnapshot,
    type BusinessPermission,
    type BusinessSessionDiagnosticsExport,
    type BusinessSessionStatus,
    type BusinessSessionViewSnapshot,
    type BusinessTokenKind,
}

/**
 * UniGateway 纯浏览器存储与 RPC 客户端（gatewayVol）
 *
 * - 零 Node 依赖，纯标准 `fetch` + `AbortController` 实现，浏览器 / Desktop / Vitest 通用；
 * - 线协议严格对齐 `packages/uniengine/src/gateway/server.ts` 与 `packages/gateway-client`：
 *   - `GET  ${url}/health`：健康探测（服务版本、活跃 Vault 路径与名称、已挂载方法数）
 *   - `POST ${url}/rpc`：JSON 请求 `{ id, ns, method, params, auth?, client?, ts }`
 *     与 `Authorization: Bearer <token>` 请求头双轨鉴权；
 * - 配置来源优先级：
 *   1. 运行时显式调用 `configureGateway({ url, token })`
 *   2. URL Query 参数 `?gateway=http://127.0.0.1:47290&token=...`
 *   3. `localStorage` 持久化键（`union:gateway:url` / `union:gateway:token`）
 *   4. Desktop 独立模式下默认自动探测 `http://127.0.0.1:47290`
 */

export const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:47290'
export const GATEWAY_URL_STORAGE_KEY = 'union:gateway:url'
export const GATEWAY_TOKEN_STORAGE_KEY = 'union:gateway:token'

const DEFAULT_PROBE_TIMEOUT_MS = 1200
const DEFAULT_RPC_TIMEOUT_MS = 30_000

export type GatewayDatasetCategory =
    | 'tables'
    | 'graphs'
    | 'docs'
    | 'code'
    | 'literature'
    | 'web'
    | 'materials'
    | 'mixed'

export interface GatewayHealthInfo {
    displayName?: string
    ok: boolean
    service?: string
    version?: string
    workspaceRoot?: string
    vaultRoot?: string
    vaultName?: string | null
    productRoot?: string
    methods?: number
    ts?: number
}

export interface AvailableProjectionsResult {
    pointerId: string
    kind: string
    label: string
    defaultProjection: PolymorphicProjection
    available: PolymorphicProjection[]
}

export interface PointerProjectionResult {
    pointerId: string
    kind: string
    label: string
    canonicalHash: string | null
    projection: PolymorphicProjection
    availableProjections: PolymorphicProjection[]
    summaryText: string
    markdown: string
    payload: Record<string, unknown>
    resolvedAt: number
}

export type ProductBakeFormat = 'markdown' | 'mermaid' | 'json' | 'html'

export interface ProductInfoResult {
    workspaceRoot: string
    vaultRoot: string
    productRoot: string
    exists: boolean
    artifactCount: number
}

export interface ProductBakeInput {
    targetType: 'pointer' | 'unimap_file' | 'unimap_doc'
    target?: string
    idOrAlias?: string
    file?: string
    document?: Record<string, unknown>
    projection?: PolymorphicProjection
    params?: Record<string, unknown>
    format?: ProductBakeFormat
    outRelPath?: string
    writeManifest?: boolean
    strict?: boolean
}

export interface ProductBakeManifest {
    workspaceRoot: string
    productRoot: string
    outRelPath: string
    absPath: string
    format: ProductBakeFormat
    sourceType: 'pointer' | 'unimap_file' | 'unimap_doc'
    sourceId: string
    canonicalHash: string | null
    resolvedRefsCount: number
    bakedAt: number
    contentHash: string
}

export interface ProductBakeResult {
    content: string
    outRelPath: string
    absPath: string
    manifest: ProductBakeManifest
}

// ---------- unidit.* 跨制品多态片段 Sidecar 与绑定契约 ----------

export type UniditAnchorMode = 'semantic' | 'slot'

export type UniditBindingPolicy =
    | 'one-way-auto'
    | 'one-way-manual'
    | 'two-way-lens'
    | 'pinned'

export type UniditBindingStatus =
    | 'clean'
    | 'stale'
    | 'conflict'
    | 'pinned'
    | 'detached'

export type UniditTargetSyntax =
    | '.md'
    | '.ts'
    | '.js'
    | '.tex'
    | '.um'
    | '.udoc'
    | '.txt'

export interface UniditSemanticAnchorSpec {
    kind: 'ast_symbol' | 'md_heading' | 'unimap_node' | 'udoc_block'
    path: string
    nodeId?: string
    docId?: string
    startLine?: number
    endLine?: number
}

export interface UniditSlotAnchorSpec {
    kind: 'slot'
    slotId: string
    syntax: UniditTargetSyntax
}

export type UniditAnchorSpec = UniditSemanticAnchorSpec | UniditSlotAnchorSpec

export interface UniditBindingRecord {
    id: string
    pointerId: string
    srcPointerId: string
    srcKind: string
    dstFilePointerId: string
    dstRelPath?: string
    dstSyntax: UniditTargetSyntax
    anchorMode: UniditAnchorMode
    anchorSpec: UniditAnchorSpec
    projection: string
    projectionParams: Record<string, unknown>
    policy: UniditBindingPolicy
    status: UniditBindingStatus
    srcCanonicalHash: string
    dstCanonicalHash: string | null
    snapshotId: string | null
    createdAt: number
    updatedAt: number
}

export interface UniditListBindingsFilter {
    dstFilePointerId?: string
    dstRelPath?: string
    srcPointerId?: string
    status?: UniditBindingStatus
    policy?: UniditBindingPolicy
    includeDetached?: boolean
}

export interface UniditCheckStaleInput {
    bindingId?: string
    dstRelPath?: string
    dstFilePointerId?: string
    srcPointerId?: string
}

export interface UniditStaleEntry {
    binding: UniditBindingRecord
    previousStatus: UniditBindingStatus
    currentStatus: UniditBindingStatus
    srcChanged: boolean
    dstChanged: boolean
    currentSrcHash: string
    currentDstHash: string | null
    reason: string
    snapshotRenderedText?: string
    nextRenderedText?: string
}

export interface UniditCheckStaleResult {
    checkedCount: number
    staleCount: number
    conflictCount: number
    cleanCount: number
    pinnedCount: number
    entries: UniditStaleEntry[]
}

export interface UniditSyncInput {
    bindingId?: string
    dstRelPath?: string
    dstFilePointerId?: string
    dryRun?: boolean
    force?: boolean
}

export interface UniditSyncedItem {
    bindingId: string
    dstRelPath: string
    status: UniditBindingStatus
    changed: boolean
    previousHash: string
    nextHash: string
    previousText?: string
    nextText: string
    skippedReason?: string
}

export interface UniditSyncResult {
    dryRun: boolean
    syncedCount: number
    skippedCount: number
    conflictCount: number
    items: UniditSyncedItem[]
}

export interface UniditDetachInput {
    bindingId: string
    stripSlotMarkers?: boolean
}

export interface UniditDetachResult {
    binding: UniditBindingRecord
    dstRelPath?: string
    strippedMarkersCount: number
}

export interface UniditClusterMember {
    key: string
    docId: string
    nodeId: string
    relPath: string
    docName: string
    text: string
    isRef: boolean
    ref?: { docId: string; nodeId: string; docName?: string }
    bindingId?: string
    policy?: UniditBindingPolicy
    status?: UniditBindingStatus
}

export interface UniditClusterGroup {
    rootKey: string
    size: number
    members: UniditClusterMember[]
}

export interface UniditPropagateUnimapInput {
    file?: string
    docId?: string
    authorNodeId?: string
    dryRun?: boolean
}

export interface UniditPropagateUnimapResult {
    authorDocId: string
    authorFile?: string
    dryRun: boolean
    clustersEvaluated: number
    updatedFiles: string[]
    updatedNodeCount: number
    staleBindings: string[]
    skippedPinnedCount: number
    skippedDetachedCount: number
    docNameSyncedFiles: string[]
}

export interface UniditUpdatePolicyInput {
    bindingId: string
    policy: UniditBindingPolicy
}

export type UniditShelfTier = 'current' | 'pinned'

export type UniditShelfScope = 'node' | 'tree'

export interface UniditShelfItem {
    id: string
    tier: UniditShelfTier
    kind: string
    label: string
    pointerId: string | null
    docId: string | null
    docName: string | null
    nodeId: string | null
    relPath: string | null
    scope: UniditShelfScope
    nodeCount: number | null
    previewText: string
    meta: Record<string, unknown>
    createdAt: number
    updatedAt: number
}

export interface UniditStageShelfInput {
    tier?: UniditShelfTier
    kind: string
    label: string
    pointerId?: string | null
    docId?: string | null
    docName?: string | null
    nodeId?: string | null
    relPath?: string | null
    scope?: UniditShelfScope
    nodeCount?: number | null
    previewText?: string
    meta?: Record<string, unknown>
}

export interface UniditStageShelfResult {
    item: UniditShelfItem
    created: boolean
}

export interface UniditListShelfInput {
    tier?: UniditShelfTier | 'all'
}

export interface UniditPinShelfInput {
    id: string
    pinned?: boolean
}

export interface UniditPinShelfResult {
    item: UniditShelfItem
}

export interface UniditRemoveShelfInput {
    id: string
}

export interface UniditRemoveShelfResult {
    removed: boolean
    id: string
}

export interface UniditClearShelfInput {
    tier?: UniditShelfTier | 'all'
}

export interface UniditClearShelfResult {
    removedCount: number
    tier: UniditShelfTier | 'all'
}

export type UniditShelfUpdateAction = 'stage' | 'pin' | 'unpin' | 'remove' | 'clear'

export interface UniditShelfUpdatedPayload {
    action: UniditShelfUpdateAction
    tier: UniditShelfTier | 'all'
    itemId?: string
}

export interface GatewayRequestEnvelope {
    id: string
    ns: string
    method: string
    params: Record<string, unknown>
    auth?: { token: string }
    client?: string
    ts: number
}

export interface GatewayErrorBody {
    code: string
    message: string
    details?: unknown
}

export interface GatewayResponseEnvelope {
    id?: string
    ns?: string
    method?: string
    ok: boolean
    result?: unknown
    error?: GatewayErrorBody
    durationMs?: number
}

export interface GatewayConfigOptions {
    url?: string
    token?: string
    tokenKind?: BusinessTokenKind | string
    workspaceId?: string
    userId?: string
    moduleId?: string
    taskId?: string
    grants?: Record<string, readonly BusinessPermission[]> | readonly string[]
    managementUrl?: string
    client?: string
    /** 是否写入 localStorage（默认 true） */
    persist?: boolean
    /** 可注入自定义 fetch（单元测试用） */
    fetchFn?: typeof fetch
}

export interface VaultInfoResult {
    root: string
    name: string
    initialized: boolean
    mapCount: number
}

export interface SyncPointersResult {
    rootPointerId: string
    dirsSynced: number
    filesSynced: number
    created: number
    updated: number
    healedRenames: Array<{ pointerId: string; from: string; to: string; contentHash: string }>
    removedAliases: string[]
}

export class GatewayRpcError extends Error {
    public readonly code: string
    public readonly status?: number
    public readonly details?: unknown

    constructor(code: string, message: string, status?: number, details?: unknown) {
        super(message)
        this.name = 'GatewayRpcError'
        this.code = code
        this.status = status
        this.details = details
    }
}

/** 规范化 Gateway HTTP 基址（去末尾斜杠，缺省协议补 http://） */
export function normalizeGatewayUrl(raw: string): string {
    const trimmed = raw.trim()
    if (!trimmed) return ''
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
    return withProto.replace(/\/+$/, '')
}

function safeStorageGet(key: string): string {
    try {
        if (typeof localStorage === 'undefined') return ''
        return localStorage.getItem(key) ?? ''
    } catch {
        return ''
    }
}

function safeStorageSet(key: string, value: string): void {
    try {
        if (typeof localStorage === 'undefined') return
        if (value) localStorage.setItem(key, value)
        else localStorage.removeItem(key)
    } catch {
        // 隐私模式或无存储环境静默忽略
    }
}

function readQueryConfig(): { url: string; hasExplicitUrl: boolean; rejectedUrlToken: boolean } {
    try {
        if (typeof window === 'undefined' || !window.location?.search) {
            return { url: '', hasExplicitUrl: false, rejectedUrlToken: false }
        }
        const params = new URLSearchParams(window.location.search)
        const rawUrl = params.get('gateway') ?? params.get('gatewayUrl') ?? params.get('serverUrl') ?? ''
        const rejectedUrlToken = params.has('token') || params.has('gatewayToken')
        if (!rawUrl.trim()) {
            return { url: '', hasExplicitUrl: false, rejectedUrlToken }
        }
        try {
            const safeUrl = assertSafeBusinessGatewayUrl(rawUrl)
            return {
                url: safeUrl,
                hasExplicitUrl: safeUrl.length > 0,
                rejectedUrlToken,
            }
        } catch {
            return { url: '', hasExplicitUrl: false, rejectedUrlToken: true }
        }
    } catch {
        return { url: '', hasExplicitUrl: false, rejectedUrlToken: false }
    }
}

const gatewayStorageAdapter: StorageLike = {
    getItem: (k: string) => safeStorageGet(k) || null,
    setItem: (k: string, v: string) => safeStorageSet(k, v),
    removeItem: (k: string) => safeStorageSet(k, ''),
}

export const gatewayBusinessSession = new WorkbenchBusinessSession({
    storage: gatewayStorageAdapter,
})

function resolveInitialConfig(): { url: string; token: string; explicit: boolean; rejectedUrlToken: boolean } {
    const query = readQueryConfig()
    const storedUrlRaw = safeStorageGet(GATEWAY_URL_STORAGE_KEY)
    let storedUrl = ''
    if (storedUrlRaw) {
        try {
            storedUrl = assertSafeBusinessGatewayUrl(storedUrlRaw)
        } catch {
            storedUrl = ''
        }
    }

    if (query.hasExplicitUrl) {
        gatewayBusinessSession.configure({ url: query.url, persist: false })
        return {
            url: query.url,
            token: gatewayBusinessSession.getActiveToken(),
            explicit: true,
            rejectedUrlToken: query.rejectedUrlToken,
        }
    }
    if (storedUrl) {
        gatewayBusinessSession.configure({ url: storedUrl, persist: false })
        return {
            url: storedUrl,
            token: gatewayBusinessSession.getActiveToken(),
            explicit: true,
            rejectedUrlToken: query.rejectedUrlToken,
        }
    }
    if (isDesktopStandalone()) {
        gatewayBusinessSession.configure({ url: DEFAULT_GATEWAY_URL, persist: false })
        return {
            url: DEFAULT_GATEWAY_URL,
            token: gatewayBusinessSession.getActiveToken(),
            explicit: false,
            rejectedUrlToken: query.rejectedUrlToken,
        }
    }
    return {
        url: '',
        token: '',
        explicit: false,
        rejectedUrlToken: query.rejectedUrlToken,
    }
}

const initial = resolveInitialConfig()

/** 当前配置的 Gateway HTTP 基址（响应式，供工作台状态栏展示） */
export const gatewayUrl = ref<string>(initial.url || DEFAULT_GATEWAY_URL)
/** 当前配置的受限业务 Bearer Token（仅内存与按实例/工作区隔离的存储持有，严禁外泄至视图/URL/日志） */
export const gatewayToken = ref<string>(initial.token)
/** Gateway 是否在线激活 */
export const gatewayConnected = ref<boolean>(false)
/** 当前业务会话状态 */
export const gatewaySessionState = ref<BusinessSessionStatus>('disconnected')
/** 当前双引擎独立健康快照 */
export const gatewayEngineHealth = ref<{
    unidataengine: BusinessEngineSnapshot
    uniflowengine: BusinessEngineSnapshot
}>(gatewayBusinessSession.toViewSnapshot().engines)
/** 最近一次 /health 返回的元数据（含活跃 Vault 路径与名称） */
export const gatewayHealth = ref<GatewayHealthInfo | null>(null)
/** 最近一次连接或探测错误信息（已脱敏） */
export const gatewayLastError = ref<string | null>(
    initial.rejectedUrlToken ? '安全策略禁止从 URL 查询参数读取业务授权令牌，已忽略 URL 中的 token' : null,
)

let configuredExplicitly = initial.explicit
let currentClientId = 'union-desktop'
let customFetchFn: typeof fetch | null = null
let active = false
let probing: Promise<boolean> | null = null
let reqCounter = 0

function getFetch(): typeof fetch {
    if (customFetchFn) return customFetchFn
    if (typeof globalThis.fetch !== 'function') {
        throw new GatewayRpcError('NETWORK_ERROR', '当前运行环境不支持 fetch API')
    }
    return globalThis.fetch.bind(globalThis) as typeof fetch
}

function nextRequestId(): string {
    reqCounter += 1
    return `gw_${Date.now().toString(36)}_${reqCounter}`
}

/** 是否已具备可探测的 Gateway 端点（显式配置或 Desktop 独立默认模式） */
export function isGatewayConfigured(): boolean {
    if (configuredExplicitly && normalizeGatewayUrl(gatewayUrl.value).length > 0) return true
    if (isDesktopStandalone()) return true
    const query = readQueryConfig()
    if (query.hasExplicitUrl) return true
    return normalizeGatewayUrl(safeStorageGet(GATEWAY_URL_STORAGE_KEY)).length > 0
}

function syncReactiveSessionRefs(): void {
    const snap = gatewayBusinessSession.toViewSnapshot()
    gatewaySessionState.value = snap.status
    gatewayEngineHealth.value = snap.engines
    gatewayToken.value = gatewayBusinessSession.getActiveToken()
}

function wrapSessionError(err: unknown): never {
    if (err instanceof WorkbenchSessionError) {
        throw new GatewayRpcError(err.code, err.message, err.status, err.details)
    }
    throw err
}

/** 更新 Gateway 地址与受限业务令牌；按实例/工作区隔离凭据，禁止管理令牌与 URL 传参 */
export function configureGateway(options: GatewayConfigOptions): void {
    const persist = options.persist !== false
    try {
        const res = gatewayBusinessSession.configure({
            ...options,
            persist,
        })
        if (options.url !== undefined) {
            gatewayUrl.value = res.baseUrl || DEFAULT_GATEWAY_URL
            configuredExplicitly = res.baseUrl.length > 0
            if (persist) {
                safeStorageSet(GATEWAY_URL_STORAGE_KEY, res.baseUrl)
            }
            if (res.urlChanged) {
                active = false
                gatewayConnected.value = false
                gatewayHealth.value = null
            }
        }
        // Clear any legacy un-scoped global token key to prevent cross-instance token bleed
        if (persist && options.token !== undefined) {
            safeStorageSet(GATEWAY_TOKEN_STORAGE_KEY, '')
        }
    } catch (err) {
        wrapSessionError(err)
    }
    if (options.client !== undefined && options.client.trim()) {
        currentClientId = options.client.trim()
    }
    if (options.fetchFn !== undefined) {
        customFetchFn = options.fetchFn
    }
    syncReactiveSessionRefs()
    probing = null
    backend.invalidateIndex()
}

function effectiveBaseUrl(overrideUrl?: string): string {
    if (overrideUrl !== undefined) {
        try {
            return assertSafeBusinessGatewayUrl(overrideUrl)
        } catch (err) {
            wrapSessionError(err)
        }
    }
    const query = readQueryConfig()
    let rejectedUrlToken = query.rejectedUrlToken
    if (query.rejectedUrlToken) {
        gatewayLastError.value = '安全策略禁止从 URL 查询参数读取业务授权令牌，已忽略 URL 中的 token'
    }
    if (!configuredExplicitly && query.hasExplicitUrl) {
        gatewayUrl.value = query.url
        gatewayBusinessSession.configure({ url: query.url, persist: false })
        configuredExplicitly = true
        syncReactiveSessionRefs()
    }
    if (rejectedUrlToken) {
        // Keep warning visible even after /health succeeds
        gatewayLastError.value = '安全策略禁止从 URL 查询参数读取业务授权令牌，已忽略 URL 中的 token'
    }
    return normalizeGatewayUrl(gatewayUrl.value) || DEFAULT_GATEWAY_URL
}

/** 健康探测：GET /health（成功返回健康快照，失败返回 null，永不抛错） */
export async function probeGatewayHealth(
    overrideUrl?: string,
    timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
): Promise<GatewayHealthInfo | null> {
    let baseUrl = ''
    try {
        baseUrl = effectiveBaseUrl(overrideUrl)
    } catch (err) {
        gatewayLastError.value = err instanceof Error ? err.message : String(err)
        return null
    }
    if (!baseUrl) return null

    const controller = new AbortController()
    const untrack = gatewayBusinessSession.trackAbortController(controller)
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
        const res = await getFetch()(`${baseUrl}/health`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: controller.signal,
        })
        if (!res.ok) {
            gatewayLastError.value = `Gateway /health 返回 HTTP ${res.status}`
            gatewayBusinessSession.updateHealthFromGateway(null)
            syncReactiveSessionRefs()
            return null
        }
        const data = (await res.json()) as GatewayHealthInfo
        if (data?.ok === true) {
            gatewayHealth.value = data
            if (!readQueryConfig().rejectedUrlToken) {
                gatewayLastError.value = null
            }
            gatewayBusinessSession.updateHealthFromGateway(data as unknown as Record<string, unknown>)
            syncReactiveSessionRefs()
            return data
        }
        gatewayLastError.value = 'Gateway /health 响应状态异常'
        gatewayBusinessSession.updateHealthFromGateway(null)
        syncReactiveSessionRefs()
        return null
    } catch (err) {
        const rawReason = err instanceof Error ? err.message : String(err)
        const reason = sanitizeWorkbenchText(
            rawReason,
            gatewayBusinessSession.getSecretsForRedaction(),
            gatewayBusinessSession.getPersonalPathsForRedaction(),
        )
        gatewayLastError.value = /abort/i.test(rawReason)
            ? `连接 Gateway 超时 (${baseUrl})`
            : `无法连接 Gateway (${baseUrl}): ${reason}`
        gatewayBusinessSession.updateHealthFromGateway(null)
        syncReactiveSessionRefs()
        return null
    } finally {
        clearTimeout(timer)
        untrack()
    }
}

/** 通用 UniGateway RPC 调用：POST /rpc */
export async function gatewayRpc<T = unknown>(
    ns: string,
    method: string,
    params: Record<string, unknown> = {},
    options: { timeoutMs?: number; url?: string; token?: string; operationId?: string } = {},
): Promise<T> {
    const operationId = options.operationId ?? `${ns}.${method}`
    let baseUrl = ''
    try {
        baseUrl = effectiveBaseUrl(options.url)
        if (options.token !== undefined) {
            assertNoAdminOrManagementToken(options.token, 'business-session', gatewayBusinessSession.getSecretsForRedaction())
        }
        gatewayBusinessSession.assertOperationPermitted(operationId)
    } catch (err) {
        wrapSessionError(err)
    }

    const token = options.token !== undefined ? options.token.trim() : gatewayToken.value.trim()
    const timeoutMs = options.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS
    const startGeneration = gatewayBusinessSession.getGeneration()

    const payload: GatewayRequestEnvelope = {
        id: nextRequestId(),
        ns,
        method,
        params,
        client: currentClientId,
        ts: Date.now(),
    }
    if (token) {
        payload.auth = { token }
    }

    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
    }
    if (token) {
        headers['Authorization'] = `Bearer ${token}`
    }

    const controller = new AbortController()
    const untrack = gatewayBusinessSession.trackAbortController(controller)
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let res: Response
    try {
        res = await getFetch()(`${baseUrl}/rpc`, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload),
            signal: controller.signal,
        })
    } catch (err) {
        clearTimeout(timer)
        untrack()
        const sessStatus = gatewayBusinessSession.getStatus()
        if (gatewayBusinessSession.getGeneration() !== startGeneration) {
            if (sessStatus === 'revoked') {
                throw new GatewayRpcError('SESSION_REVOKED', '业务会话授权已撤销，在途请求已终止')
            }
            if (sessStatus === 'switched') {
                throw new GatewayRpcError('WORKSPACE_SWITCHED', '工作区或连接实例已切换，旧会话请求已中止')
            }
            throw new GatewayRpcError('DISCONNECTED', '连接已断开，旧请求已中止')
        }
        const rawReason = err instanceof Error ? err.message : String(err)
        const reason = sanitizeWorkbenchText(
            rawReason,
            [...gatewayBusinessSession.getSecretsForRedaction(), token],
            gatewayBusinessSession.getPersonalPathsForRedaction(),
        )
        const code = /abort/i.test(rawReason) ? 'TIMEOUT' : 'NETWORK_ERROR'
        throw new GatewayRpcError(code, `Gateway RPC 连接失败 (${ns}.${method}): ${reason}`)
    }
    clearTimeout(timer)
    untrack()

    if (gatewayBusinessSession.getGeneration() !== startGeneration) {
        const sessStatus = gatewayBusinessSession.getStatus()
        if (sessStatus === 'revoked') {
            throw new GatewayRpcError('SESSION_REVOKED', '请求返回前会话授权已被撤销')
        }
        if (sessStatus === 'switched') {
            throw new GatewayRpcError('WORKSPACE_SWITCHED', '请求返回前工作区或连接实例已切换')
        }
        throw new GatewayRpcError('DISCONNECTED', '请求返回前连接已断开')
    }

    let body: GatewayResponseEnvelope | null = null
    try {
        body = (await res.json()) as GatewayResponseEnvelope
    } catch {
        body = null
    }

    if (!res.ok) {
        const errCode = body?.error?.code ?? (res.status === 401 ? 'UNAUTHORIZED' : 'NETWORK_ERROR')
        const rawMsg = body?.error?.message ?? `Gateway HTTP ${res.status} (${ns}.${method})`
        const errMsg = sanitizeWorkbenchText(
            rawMsg,
            [...gatewayBusinessSession.getSecretsForRedaction(), token],
            gatewayBusinessSession.getPersonalPathsForRedaction(),
        )
        if (res.status === 401 || errCode === 'UNAUTHORIZED') {
            if (token) {
                gatewayBusinessSession.revoke('服务端拒绝当前业务会话令牌 (401 UNAUTHORIZED)')
                active = false
                gatewayConnected.value = false
                syncReactiveSessionRefs()
            }
        }
        throw new GatewayRpcError(errCode, errMsg, res.status, body?.error?.details)
    }

    if (!body || typeof body !== 'object') {
        throw new GatewayRpcError('NETWORK_ERROR', `Gateway 响应不可解析 (${ns}.${method})`, res.status)
    }

    if (!body.ok) {
        const code = body.error?.code ?? 'INTERNAL'
        const errMsg = sanitizeWorkbenchText(
            body.error?.message ?? `Gateway 调用失败 (${ns}.${method})`,
            [...gatewayBusinessSession.getSecretsForRedaction(), token],
            gatewayBusinessSession.getPersonalPathsForRedaction(),
        )
        if (code === 'UNAUTHORIZED' && token) {
            gatewayBusinessSession.revoke('服务端撤销业务会话授权')
            active = false
            gatewayConnected.value = false
            syncReactiveSessionRefs()
        }
        throw new GatewayRpcError(code, errMsg, res.status, body.error?.details)
    }

    return body.result as T
}

function isUmWrapper(input: AnyDocument | OLookFile): input is OLookFile {
    const candidate = input as Partial<OLookFile>
    return (
        typeof candidate === 'object' &&
        candidate !== null &&
        typeof candidate.app === 'string' &&
        typeof candidate.document === 'object' &&
        candidate.document !== null
    )
}

const io = {
    async list(): Promise<string[]> {
        const result = await gatewayRpc<unknown>('vault', 'list', {})
        return Array.isArray(result) ? result.filter((x): x is string => typeof x === 'string') : []
    },

    async readFile(file: string): Promise<OLookFile> {
        const raw = await gatewayRpc<unknown>('vault', 'read', { file })
        if (typeof raw === 'string') {
            return parseOlook(raw, file)
        }
        return parseOlook(JSON.stringify(raw), file)
    },

    async writeFile(file: string, wrapper: OLookFile): Promise<void> {
        await gatewayRpc<{ file: string; hash: string }>('vault', 'write', {
            file,
            document: wrapper,
        })
    },

    async removeFile(file: string): Promise<void> {
        try {
            await gatewayRpc<{ file: string; deleted: boolean }>('vault', 'delete', { file })
        } catch (err) {
            if (err instanceof GatewayRpcError && err.code === 'NOT_FOUND') return
            throw err
        }
    },
}

const backend = createVolBackend(io)

export interface GatewayVolBackend extends VolBackend {
    /** 通用 RPC 入口（供工作台 Pointer / Cards / Quote / Agents 等模块面板调用） */
    rpc<T = unknown>(
        ns: string,
        method: string,
        params?: Record<string, unknown>,
        options?: { timeoutMs?: number; operationId?: string },
    ): Promise<T>
    /** 探测健康状态（永不抛错） */
    probeHealth(overrideUrl?: string, timeoutMs?: number): Promise<GatewayHealthInfo | null>
    /** 主动连接或重连指定 Gateway（可同时更新 URL / Token） */
    connect(options?: GatewayConfigOptions & { timeoutMs?: number }): Promise<boolean>
    /** 断开 Gateway 连接并回退离线模式 */
    disconnect(): void
    /** 撤销当前业务会话授权并中止在途请求与订阅 */
    revokeSession(reason?: string): void
    /** 撤销单个操作授权 */
    revokeGrant(operationId: string, reason?: string): boolean
    /** 切换工作区（按实例+工作区隔离令牌，失效旧会话） */
    switchWorkspace(next: {
        workspaceId: string
        url?: string
        token?: string
        tokenKind?: BusinessTokenKind | string
        grants?: Record<string, readonly BusinessPermission[]> | readonly string[]
        moduleId?: string
        persist?: boolean
    }): { generation: number; instanceKey: string; workspaceId: string }
    /** 获取面向视图的脱敏会话快照（绝不含凭据或个人路径） */
    getSessionSnapshot(): BusinessSessionViewSnapshot
    /** 导出脱敏诊断快照与日志 */
    exportDiagnostics(): BusinessSessionDiagnosticsExport
    /** 明确拒绝管理端代签 */
    requestManagementSigning(action?: string): never
    // ---------- Vault 导图直连接口 ----------
    listMaps(dir?: string): Promise<string[]>
    readMap(file: string): Promise<OLookFile>
    writeMap(file: string, doc: AnyDocument | OLookFile): Promise<{ file: string; hash: string }>
    deleteMap(file: string): Promise<{ file: string; deleted: boolean }>
    renameMap(file: string, newName: string): Promise<{ from: string; to: string }>
    vaultInfo(): Promise<VaultInfoResult>
    syncPointers(options?: { ignore?: string[]; replaceDefaultIgnore?: boolean }): Promise<SyncPointersResult>
    // ---------- Dataset 数据集直连接口 ----------
    listDatasets<T = unknown>(category: GatewayDatasetCategory): Promise<T[]>
    readDataset<T = unknown>(category: GatewayDatasetCategory, id: string): Promise<T>
    saveDataset(category: GatewayDatasetCategory, id: string, data: unknown): Promise<{ id: string }>
    deleteDataset(category: GatewayDatasetCategory, id: string): Promise<{ id: string; deleted: boolean }>
}

export const gatewayVol: GatewayVolBackend = {
    get active(): boolean {
        return active
    },

    /** 探测 UniGateway `/health`；结果缓存，永不抛错 */
    probe(): Promise<boolean> {
        if (probing) return probing
        probing = (async () => {
            if (!isGatewayConfigured()) {
                active = false
                gatewayConnected.value = false
                return false
            }
            const health = await probeGatewayHealth()
            active = health !== null
            gatewayConnected.value = active
            return active
        })()
        return probing
    },

    async connect(options?: GatewayConfigOptions & { timeoutMs?: number }): Promise<boolean> {
        if (options) {
            configureGateway(options)
        } else {
            probing = null
        }
        const health = await probeGatewayHealth(undefined, options?.timeoutMs)
        active = health !== null
        gatewayConnected.value = active
        if (!active) {
            gatewayHealth.value = null
        }
        backend.invalidateIndex()
        probing = Promise.resolve(active)
        return active
    },

    disconnect(): void {
        active = false
        probing = Promise.resolve(false)
        gatewayConnected.value = false
        gatewayHealth.value = null
        gatewayBusinessSession.disconnect()
        syncReactiveSessionRefs()
        backend.invalidateIndex()
    },

    revokeSession(reason = '业务会话授权已被撤销'): void {
        active = false
        probing = Promise.resolve(false)
        gatewayConnected.value = false
        gatewayHealth.value = null
        gatewayBusinessSession.revoke(reason)
        syncReactiveSessionRefs()
        backend.invalidateIndex()
    },

    revokeGrant(operationId: string, reason?: string): boolean {
        const removed = gatewayBusinessSession.revokeGrant(operationId, reason)
        syncReactiveSessionRefs()
        return removed
    },

    switchWorkspace(next: {
        workspaceId: string
        url?: string
        token?: string
        tokenKind?: BusinessTokenKind | string
        grants?: Record<string, readonly BusinessPermission[]> | readonly string[]
        moduleId?: string
        persist?: boolean
    }): { generation: number; instanceKey: string; workspaceId: string } {
        let switched: { generation: number; scope: { workspaceId: string }; instanceKey: string }
        try {
            switched = gatewayBusinessSession.switchWorkspace(next)
        } catch (err) {
            wrapSessionError(err)
        }
        active = false
        probing = null
        gatewayConnected.value = false
        gatewayHealth.value = null
        if (next.url !== undefined) {
            gatewayUrl.value = gatewayBusinessSession.getBaseUrl() || DEFAULT_GATEWAY_URL
        }
        syncReactiveSessionRefs()
        backend.invalidateIndex()
        return {
            generation: switched.generation,
            instanceKey: switched.instanceKey,
            workspaceId: switched.scope.workspaceId,
        }
    },

    getSessionSnapshot(): BusinessSessionViewSnapshot {
        return gatewayBusinessSession.toViewSnapshot()
    },

    exportDiagnostics(): BusinessSessionDiagnosticsExport {
        return gatewayBusinessSession.exportDiagnostics()
    },

    requestManagementSigning(action = 'signManagementToken'): never {
        try {
            rejectManagementSigning(action)
        } catch (err) {
            wrapSessionError(err)
        }
    },

    async write(doc: AnyDocument): Promise<string> {
        const file = await backend.write(doc)
        if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
            window.dispatchEvent(new CustomEvent('onelook:doc-saved', { detail: { id: doc.id, doc } }))
        }
        return file
    },

    get: backend.get,
    getAll: backend.getAll,
    delete: backend.delete,
    index: backend.index,
    invalidateIndex: backend.invalidateIndex,

    rpc: gatewayRpc,
    probeHealth: probeGatewayHealth,

    // ---------- Vault 导图直连 ----------

    async listMaps(dir?: string): Promise<string[]> {
        return gatewayRpc<string[]>('vault', 'list', dir ? { dir } : {})
    },

    async readMap(file: string): Promise<OLookFile> {
        return io.readFile(file)
    },

    async writeMap(file: string, doc: AnyDocument | OLookFile): Promise<{ file: string; hash: string }> {
        const wrapper = isUmWrapper(doc) ? doc : makeWrapper(doc)
        const result = await gatewayRpc<{ file: string; hash: string }>('vault', 'write', {
            file,
            document: wrapper,
        })
        backend.invalidateIndex()
        return result
    },

    async deleteMap(file: string): Promise<{ file: string; deleted: boolean }> {
        const result = await gatewayRpc<{ file: string; deleted: boolean }>('vault', 'delete', { file })
        backend.invalidateIndex()
        return result
    },

    async renameMap(file: string, newName: string): Promise<{ from: string; to: string }> {
        const result = await gatewayRpc<{ from: string; to: string }>('vault', 'rename', { file, newName })
        backend.invalidateIndex()
        return result
    },

    async vaultInfo(): Promise<VaultInfoResult> {
        return gatewayRpc<VaultInfoResult>('vault', 'info', {})
    },

    async syncPointers(options?: { ignore?: string[]; replaceDefaultIgnore?: boolean }): Promise<SyncPointersResult> {
        return gatewayRpc<SyncPointersResult>('vault', 'syncPointers', options ?? {})
    },

    // ---------- Dataset 数据集直连 ----------

    async listDatasets<T = unknown>(category: GatewayDatasetCategory): Promise<T[]> {
        const list = await gatewayRpc<unknown>('dataset', 'list', { category, ...(category === 'tables' && {includeTensor: true}) })
        return Array.isArray(list) ? (list as T[]) : []
    },

    async readDataset<T = unknown>(category: GatewayDatasetCategory, id: string): Promise<T> {
        return gatewayRpc<T>('dataset', 'read', { category, id })
    },

    async saveDataset(category: GatewayDatasetCategory, id: string, data: unknown): Promise<{ id: string }> {
        return gatewayRpc<{ id: string }>('dataset', 'save', { category, id, data })
    },

    async deleteDataset(category: GatewayDatasetCategory, id: string): Promise<{ id: string; deleted: boolean }> {
        return gatewayRpc<{ id: string; deleted: boolean }>('dataset', 'delete', { category, id })
    },
}

/** 将指定 Pointer 投影为目标多态视图（POST /rpc pointer.project） */
export async function projectPointerRpc(
    idOrAlias: string,
    projection?: PolymorphicProjection,
    params?: Record<string, unknown>,
): Promise<PointerProjectionResult> {
    const key = String(idOrAlias ?? '').trim()
    if (!key) {
        throw new GatewayRpcError('INVALID_PARAMS', 'Pointer ID 或别名不能为空')
    }
    return gatewayRpc<PointerProjectionResult>('pointer', 'project', {
        idOrAlias: key,
        ...(projection !== undefined ? { projection } : {}),
        ...(params !== undefined ? { params } : {}),
    })
}

/** 列出指定 Pointer 可用的多态投影视图（POST /rpc pointer.listProjections） */
export async function listPointerProjectionsRpc(idOrAlias: string): Promise<AvailableProjectionsResult> {
    const key = String(idOrAlias ?? '').trim()
    if (!key) {
        throw new GatewayRpcError('INVALID_PARAMS', 'Pointer ID 或别名不能为空')
    }
    return gatewayRpc<AvailableProjectionsResult>('pointer', 'listProjections', { idOrAlias: key })
}

/** 查询当前非纳管产物目录 productRoot 状态（POST /rpc product.info） */
export async function getProductInfoRpc(): Promise<ProductInfoResult> {
    return gatewayRpc<ProductInfoResult>('product', 'info', {})
}

/** 将 Pointer 或导图固化导出到 productRoot（POST /rpc product.bake） */
export async function bakeProductRpc(input: ProductBakeInput): Promise<ProductBakeResult> {
    return gatewayRpc<ProductBakeResult>('product', 'bake', input as unknown as Record<string, unknown>)
}

// ---------- Unidit Sidecar & Cluster RPCs ----------

/** 列出 Unidit Sidecar 绑定记录（POST /rpc unidit.listBindings） */
export async function uniditListBindingsRpc(filter?: UniditListBindingsFilter): Promise<UniditBindingRecord[]> {
    const res = await gatewayRpc<unknown>(
        'unidit',
        'listBindings',
        (filter ?? {}) as unknown as Record<string, unknown>,
    )
    return Array.isArray(res) ? (res as UniditBindingRecord[]) : []
}

/** 列出 Unidit 同步集群拓扑（POST /rpc unidit.listClusters） */
export async function uniditListClustersRpc(): Promise<UniditClusterGroup[]> {
    const res = await gatewayRpc<unknown>('unidit', 'listClusters', {})
    return Array.isArray(res) ? (res as UniditClusterGroup[]) : []
}

/** 触发服务端 Unimap Cluster 权威负载传播（POST /rpc unidit.propagateUnimap） */
export async function uniditPropagateUnimapRpc(
    input?: UniditPropagateUnimapInput,
): Promise<UniditPropagateUnimapResult> {
    return gatewayRpc<UniditPropagateUnimapResult>(
        'unidit',
        'propagateUnimap',
        (input ?? {}) as unknown as Record<string, unknown>,
    )
}

/** 更新指定 Unidit 绑定的同步策略（POST /rpc unidit.updatePolicy） */
export async function uniditUpdatePolicyRpc(input: UniditUpdatePolicyInput): Promise<UniditBindingRecord> {
    const bindingId = String(input.bindingId ?? '').trim()
    if (!bindingId) {
        throw new GatewayRpcError('INVALID_PARAMS', 'bindingId 不能为空')
    }
    return gatewayRpc<UniditBindingRecord>('unidit', 'updatePolicy', {
        bindingId,
        policy: input.policy,
    })
}

/** 检查 Unidit 绑定陈旧/冲突状态（POST /rpc unidit.checkStale） */
export async function uniditCheckStaleRpc(input?: UniditCheckStaleInput): Promise<UniditCheckStaleResult> {
    return gatewayRpc<UniditCheckStaleResult>(
        'unidit',
        'checkStale',
        (input ?? {}) as unknown as Record<string, unknown>,
    )
}

/** 手动同步指定范围的 Unidit 绑定（POST /rpc unidit.sync） */
export async function uniditSyncRpc(input?: UniditSyncInput): Promise<UniditSyncResult> {
    return gatewayRpc<UniditSyncResult>(
        'unidit',
        'sync',
        (input ?? {}) as unknown as Record<string, unknown>,
    )
}

/** 解除指定 Unidit 绑定（POST /rpc unidit.detach） */
export async function uniditDetachRpc(input: UniditDetachInput): Promise<UniditDetachResult> {
    const bindingId = String(input.bindingId ?? '').trim()
    if (!bindingId) {
        throw new GatewayRpcError('INVALID_PARAMS', 'bindingId 不能为空')
    }
    return gatewayRpc<UniditDetachResult>('unidit', 'detach', {
        bindingId,
        ...(input.stripSlotMarkers !== undefined ? { stripSlotMarkers: input.stripSlotMarkers } : {}),
    })
}

/** 列出 Unidit Two-Tier 缓存项（POST /rpc unidit.listShelf） */
export async function uniditListShelfRpc(input?: UniditListShelfInput): Promise<UniditShelfItem[]> {
    const res = await gatewayRpc<unknown>(
        'unidit',
        'listShelf',
        (input ?? {}) as unknown as Record<string, unknown>,
    )
    return Array.isArray(res) ? (res as UniditShelfItem[]) : []
}

/** 暂存节点/片段到 Unidit 持久化缓存（POST /rpc unidit.stageShelf） */
export async function uniditStageShelfRpc(input: UniditStageShelfInput): Promise<UniditStageShelfResult> {
    const kind = String(input.kind ?? '').trim()
    const label = String(input.label ?? '').trim()
    if (!kind) {
        throw new GatewayRpcError('INVALID_PARAMS', 'kind 不能为空')
    }
    if (!label) {
        throw new GatewayRpcError('INVALID_PARAMS', 'label 不能为空')
    }
    return gatewayRpc<UniditStageShelfResult>(
        'unidit',
        'stageShelf',
        input as unknown as Record<string, unknown>,
    )
}

/** 固定或取消固定 Unidit 缓存项（POST /rpc unidit.pinShelf） */
export async function uniditPinShelfRpc(input: UniditPinShelfInput): Promise<UniditPinShelfResult> {
    const id = String(input.id ?? '').trim()
    if (!id) {
        throw new GatewayRpcError('INVALID_PARAMS', 'id 不能为空')
    }
    return gatewayRpc<UniditPinShelfResult>('unidit', 'pinShelf', {
        id,
        ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
    })
}

/** 移除指定 Unidit 缓存项（POST /rpc unidit.removeShelf） */
export async function uniditRemoveShelfRpc(input: UniditRemoveShelfInput): Promise<UniditRemoveShelfResult> {
    const id = String(input.id ?? '').trim()
    if (!id) {
        throw new GatewayRpcError('INVALID_PARAMS', 'id 不能为空')
    }
    return gatewayRpc<UniditRemoveShelfResult>('unidit', 'removeShelf', { id })
}

/** 清空指定层级的 Unidit 缓存（POST /rpc unidit.clearShelf；默认仅清空 current） */
export async function uniditClearShelfRpc(input?: UniditClearShelfInput): Promise<UniditClearShelfResult> {
    return gatewayRpc<UniditClearShelfResult>(
        'unidit',
        'clearShelf',
        (input ?? {}) as unknown as Record<string, unknown>,
    )
}

/** 订阅 Gateway WebSocket 服务端推送事件（浏览器 / Desktop 独立模式用；绝不在 WS URL 拼接 token） */
export function subscribeGatewayEvents(
    onEvent: (ev: { type: string; payload?: unknown; [key: string]: unknown }) => void,
    options?: { url?: string; token?: string },
): () => void {
    if (typeof WebSocket !== 'function') {
        return () => undefined
    }
    let baseUrl = ''
    try {
        baseUrl = effectiveBaseUrl(options?.url)
        if (options?.token !== undefined) {
            assertNoAdminOrManagementToken(options.token, 'business-session', gatewayBusinessSession.getSecretsForRedaction())
        }
    } catch {
        return () => undefined
    }
    if (!baseUrl) {
        return () => undefined
    }
    const wsUrl = gatewayBusinessSession.buildCleanWebSocketUrl(baseUrl)
    const startGeneration = gatewayBusinessSession.getGeneration()
    const currentWorkspaceId = gatewayBusinessSession.getScope().workspaceId

    let closed = false
    let ws: WebSocket | null = null
    let untrackWs: () => void = () => undefined

    const dispose = () => {
        if (closed) return
        closed = true
        untrackWs()
        try {
            ws?.close()
        } catch {
            // ignore
        }
        ws = null
    }

    try {
        ws = new WebSocket(wsUrl)
        untrackWs = gatewayBusinessSession.registerWsDisposer(dispose)
        ws.addEventListener('message', (msgEv: MessageEvent) => {
            if (closed || typeof msgEv.data !== 'string') return
            if (gatewayBusinessSession.getGeneration() !== startGeneration) {
                dispose()
                return
            }
            try {
                const parsed = JSON.parse(msgEv.data) as { type?: unknown; payload?: unknown; [key: string]: unknown }
                if (parsed && typeof parsed.type === 'string') {
                    const payloadObj =
                        parsed.payload && typeof parsed.payload === 'object'
                            ? (parsed.payload as Record<string, unknown>)
                            : null
                    if (
                        payloadObj &&
                        typeof payloadObj.workspaceId === 'string' &&
                        payloadObj.workspaceId !== currentWorkspaceId
                    ) {
                        return
                    }
                    const sanitized = sanitizeWorkbenchData(
                        parsed,
                        gatewayBusinessSession.getSecretsForRedaction(),
                        gatewayBusinessSession.getPersonalPathsForRedaction(),
                    ) as { type: string; payload?: unknown; [key: string]: unknown }
                    onEvent(sanitized)
                }
            } catch {
                // 忽略非 JSON 消息
            }
        })
    } catch {
        untrackWs()
        return () => undefined
    }

    return dispose
}

/** 仅供单元测试重置模块状态 */
export function _resetGatewayStateForTest(): void {
    active = false
    probing = null
    configuredExplicitly = false
    currentClientId = 'union-desktop'
    customFetchFn = null
    reqCounter = 0
    gatewayBusinessSession.resetForTest()
    gatewayUrl.value = DEFAULT_GATEWAY_URL
    gatewayToken.value = ''
    gatewayConnected.value = false
    gatewaySessionState.value = 'disconnected'
    gatewayEngineHealth.value = gatewayBusinessSession.toViewSnapshot().engines
    gatewayHealth.value = null
    gatewayLastError.value = null
    backend.invalidateIndex()
}
