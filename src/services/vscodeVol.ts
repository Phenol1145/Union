import { ref } from 'vue'
import type { AnyDocument, PolymorphicProjection } from '@/types'
import type {
    AvailableProjectionsResult,
    PointerProjectionResult,
    ProductBakeInput,
    ProductBakeResult,
    ProductInfoResult,
    UniditBindingRecord,
    UniditCheckStaleInput,
    UniditCheckStaleResult,
    UniditClearShelfInput,
    UniditClearShelfResult,
    UniditClusterGroup,
    UniditDetachInput,
    UniditDetachResult,
    UniditListBindingsFilter,
    UniditListShelfInput,
    UniditPinShelfInput,
    UniditPinShelfResult,
    UniditPropagateUnimapInput,
    UniditPropagateUnimapResult,
    UniditRemoveShelfInput,
    UniditRemoveShelfResult,
    UniditShelfItem,
    UniditStageShelfInput,
    UniditStageShelfResult,
    UniditSyncInput,
    UniditSyncResult,
    UniditUpdatePolicyInput,
} from './gatewayVol'
import { filenameFor, makeWrapper, parseOlook, type OLookFile } from './olookFile'
import { createVolBackend, type VolBackend } from './volBackend'
import { vscodeHostSettings, vscodeThemeOverride, type UnimapHostSettings } from './vscodeSettings'
import type { UnionTypeSchema } from '@/utils/typedNodes'
import type { SharedItem } from './sharedInstances'
import { setTypeCatalog, catalogEpoch } from './typeCatalog'

/**
 * VSCode 扩展宿主（Unimap）卷存储后端
 *
 * 当 UI 运行在 Unimap VSCode 扩展的 webview 里时，通过 acquireVsCodeApi()
 * 的 postMessage 与扩展宿主通信。三种宿主模式：
 * - panel：命令面板打开的面板，文档落在 unimap.vaultPath 卷目录
 * - editor（自定义文本编辑器）：用户从资源管理器点开 .olook 文件，
 *   该文档被“锁定”写回其原始绝对路径（可能在卷目录之外）
 * - dataset：数据集标签页（unimap-dataset:/ 虚拟文档），全屏数据集编辑器
 *
 * 非 webview 环境（浏览器/triple host）探测失败，一切照旧。
 * 桌面独立版（Desktop Standalone）可通过编译期常量 `__UNION_DESKTOP_STANDALONE__`
 * 或 `setDesktopStandalone(true)` 显式关闭 VSCode 宿主探测，使 `isVsCodeEnv()`
 * 恒为 false，跳过 VSCode 宿主并进入 Gateway / 本地持久化链路。
 */

declare const __UNION_DESKTOP_STANDALONE__: boolean | undefined

const PROBE_TIMEOUT_MS = 10000

function detectInitialDesktopStandalone(): boolean {
    try {
        if (typeof __UNION_DESKTOP_STANDALONE__ !== 'undefined' && __UNION_DESKTOP_STANDALONE__ === true) {
            return true
        }
    } catch {
        // 未通过构建常量注入时忽略
    }
    if (typeof globalThis !== 'undefined' && (globalThis as { __UNION_DESKTOP_STANDALONE__?: boolean }).__UNION_DESKTOP_STANDALONE__ === true) {
        return true
    }
    return false
}

let desktopStandalone = detectInitialDesktopStandalone()

/** 是否运行在 Desktop 独立模式（不探测 VSCode Webview 宿主） */
export function isDesktopStandalone(): boolean {
    return desktopStandalone
}

/** 运行时切换 Desktop 独立模式开关（Desktop 壳入口与单元测试用） */
export function setDesktopStandalone(enabled: boolean): void {
    desktopStandalone = enabled
    if (enabled) {
        api = null
        active = false
        probing = null
        inited = false
        vscodeHostMode.value = 'standalone'
    }
}

export type VscodeHostMode = 'standalone' | 'panel' | 'editor' | 'dataset'

export type VscodeDatasetCategory = 'tables' | 'graphs' | 'docs' | 'code' | 'literature'

export interface VscodeBootDataset {
    kind: 'table' | 'graph' | 'code' | 'literature'
    id: string
}

/** App 层据此刻画宿主 UI（如 editor 模式隐藏文件管理器/标签栏） */
export const vscodeHostMode = ref<VscodeHostMode>('standalone')

/** editor 模式下宿主注入的初始文档（App 启动时 loadDocument） */
export const vscodeBootDocument = ref<AnyDocument | null>(null)

/** dataset 模式下宿主注入的数据集定位（kind + id） */
export const vscodeBootDataset = ref<VscodeBootDataset | null>(null)

/**
 * 初次加载（从存储或宿主取回文档）完成前不落盘门锁。
 * 冷启动慢时，防止把临时默认文档/空模板先保存，或覆盖当前正在打开的文件。
 */
export const initialLoadDone = ref<boolean>(false)

interface VsCodeApi {
    postMessage(msg: unknown): void
}

declare function acquireVsCodeApi(): VsCodeApi

/**
 * 同步检测当前运行环境是否为 VSCode webview 宿主。
 * 只要检测到 acquireVsCodeApi、宿主注入标识、或者已缓存的 API / 激活状态，同步返回 true。
 */
export function isVsCodeEnv(): boolean {
    if (desktopStandalone) return false
    if (api !== null) return true
    if (vscodeHostMode.value !== 'standalone') return true
    if (active) return true
    if (typeof window !== 'undefined' && !!(window as any).__onelookVsCodeApi) return true
    if (typeof globalThis !== 'undefined' && !!(globalThis as any).__onelookVsCodeApi) return true
    try {
        if (typeof acquireVsCodeApi === 'function') return true
    } catch {
        // ReferenceError if undeclared
    }
    if (typeof window !== 'undefined' && typeof (window as any).acquireVsCodeApi === 'function') return true
    if (typeof globalThis !== 'undefined' && typeof (globalThis as any).acquireVsCodeApi === 'function') return true
    return false
}

interface RpcRequest {
    __onelookRpc: true
    id: number
    op:
        | 'config'
        | 'init'
        | 'list'
        | 'read'
        | 'write'
        | 'delete'
        | 'writeCopy'
        | 'openDataset'
        | 'datasetList'
        | 'algorithm.query'
        | 'shared.list'
        | 'datasetSave'
        | 'datasetDelete'
        | 'openSourceFile'
        | 'codeSliceRead'
        | 'unikeysRead'
        | 'unikeysWrite'
        | 'splitNodeToFolder'
        | 'pointer.project'
        | 'pointer.listProjections'
        | 'product.info'
        | 'product.bake'
        | 'unidit.listBindings'
        | 'unidit.listClusters'
        | 'unidit.propagateUnimap'
        | 'unidit.updatePolicy'
        | 'unidit.checkStale'
        | 'unidit.sync'
        | 'unidit.detach'
        | 'unidit.listShelf'
        | 'unidit.stageShelf'
        | 'unidit.pinShelf'
        | 'unidit.removeShelf'
        | 'unidit.clearShelf'
        | 'unidit.types.list'
    args?: Record<string, unknown>
}

interface RpcResponse {
    __onelookRpc: true
    id: number
    ok: boolean
    result?: unknown
    error?: string
}

/** 宿主主动推送（非 RPC 应答）：VSCode 颜色主题变化、.umt 类型目录热重载等 */
interface HostPush {
    __onelookHost: true
    colorKind?: 'light' | 'dark'
    settings?: UnimapHostSettings
    /** unikeys.json 变更（宿主 FileSystemWatcher）→ webview 热重载 */
    unikeysChanged?: boolean
    /** UniMap/node-types.umt 变更或 UniDit 投影完成 → webview 节点类型目录热重载 */
    typeCatalog?: UnionTypeSchema[]
}

/** 宿主命令（侧边栏/宿主触发）：转发给 App 层命令路由 */
interface HostCommand {
    __onelookCommand: true
    action: string
    payload?: unknown
}

/** 是否处于 Vault 作用域内（如果是外部脱机打开的单个文件则为 false） */
export const isInVault = ref<boolean>(true)

type HostInit = {
    mode: 'panel'
    inVault?: boolean
    colorKind?: 'light' | 'dark'
    settings?: UnimapHostSettings
    typeCatalog?: UnionTypeSchema[]
} | {
    mode: 'editor'
    /** 打开的 .um / .olook 绝对路径；该文档写回此路径而非卷内派生名 */
    file: string
    inVault?: boolean
    document: OLookFile
    unsaved?: boolean
    recovery?: AnyDocument
    colorKind?: 'light' | 'dark'
    settings?: UnimapHostSettings
    typeCatalog?: UnionTypeSchema[]
} | {
    mode: 'dataset'
    kind: 'table' | 'graph' | 'code' | 'literature'
    id: string
    inVault?: boolean
    colorKind?: 'light' | 'dark'
    settings?: UnimapHostSettings
    typeCatalog?: UnionTypeSchema[]
}

let api: VsCodeApi | null = null
let listenerInstalled = false
let nextId = 1
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()

/** webview 里 acquireVsCodeApi 只能调用一次；非 webview 环境不存在 */
function vsApi(): VsCodeApi | null {
    if (desktopStandalone) return null
    if (api) return api
    try {
        if (typeof acquireVsCodeApi === 'function') {
            api = acquireVsCodeApi()
        }
    } catch {
        // 重复调用等异常：当作不可用
    }
    if (!api && typeof window !== 'undefined' && (window as any).__onelookVsCodeApi) {
        api = (window as any).__onelookVsCodeApi
    }
    if (!api && typeof globalThis !== 'undefined' && (globalThis as any).__onelookVsCodeApi) {
        api = (globalThis as any).__onelookVsCodeApi
    }
    if (api && !listenerInstalled) {
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('message', (ev: MessageEvent) => {
                // Sandboxed view messages are accepted exclusively over their MessagePort.
                // VS Code dispatches from its same-origin wrapper or as an event without a source.
                if ((ev.source || ev.origin) && ev.origin !== window.origin) return
                const data = ev.data as RpcResponse | HostPush | HostCommand | undefined
                if (!data) return
                // 宿主主动推送：主题跟随（VSCode 颜色主题变化）
                if ((data as HostPush).__onelookHost === true) {
                    applyHostPush(data as HostPush)
                    return
                }
                // 宿主主动推送：Unidit Shelf 持久化变更（跨端同步置顶/暂存项）
                if ((data as { type?: string }).type === 'unidit-shelf-updated') {
                    window.dispatchEvent(new CustomEvent('onelook:unidit-shelf-updated', {
                        detail: (data as { payload?: unknown }).payload,
                    }))
                    return
                }
                // 宿主命令：侧边栏/外部扩展动作（工具栏/缓存栏/unimap.stageToActiveShelf）→ App 层命令路由
                if (
                    (data as HostCommand).__onelookCommand === true ||
                    ((data as { type?: string; action?: unknown }).type === 'action' &&
                        typeof (data as { action?: unknown }).action === 'string')
                ) {
                    const cmd = data as HostCommand
                    window.dispatchEvent(new CustomEvent('onelook:command', { detail: { action: cmd.action, payload: cmd.payload } }))
                    return
                }
                const resp = data as RpcResponse
                if (resp.__onelookRpc !== true) return
                const wait = pending.get(resp.id)
                if (!wait) return
                pending.delete(resp.id)
                if (resp.ok) wait.resolve(resp.result)
                else wait.reject(new Error(resp.error ?? `rpc ${resp.id} failed`))
            })
            listenerInstalled = true
        }
    }
    return api
}

/** 仅供单元测试重置模块状态 */
export function _resetVsCodeStateForTest(): void {
    desktopStandalone = detectInitialDesktopStandalone()
    api = null
    active = false
    probing = null
    inited = false
    listenerInstalled = false
    pending.clear()
    vscodeHostMode.value = 'standalone'
    vscodeBootDocument.value = null
    vscodeBootDataset.value = null
    initialLoadDone.value = false
    pinned.clear()
    editorChange.value = null
    editorRevision.value++
    isInVault.value = true
}

/**
 * 推送 UI 状态快照给宿主（侧边栏工具栏/缓存栏显示用）。
 * 仅 VSCode 宿主有意义；其他环境静默忽略。
 * 强制经过 JSON 深拷贝清洗，杜绝 Vue 响应式 Proxy、函数等导致 DataCloneError
 */
export function pushUiState(state: Record<string, unknown>): void {
    try {
        const cleanState = JSON.parse(JSON.stringify(state))
        vsApi()?.postMessage({ __onelookState: true, state: cleanState })
    } catch (e) {
        console.warn('[vscodeVol] pushUiState serialization failed:', e)
    }
}

export function replyToImport(requestId: string, document?: AnyDocument, error?: string): void {
    vsApi()?.postMessage({ __onelookConverted: true, requestId, document, error })
}

/** Recovery snapshots go only to the extension's local storage, never to the gateway. */
export function publishCanvasDraft(document: AnyDocument | null): void {
    vsApi()?.postMessage({ __onelookDraft: true, document })
}

export function acknowledgeFlush(requestId: string, ok: boolean): void {
    vsApi()?.postMessage({ __onelookFlush: true, requestId, ok })
}

/**
 * 通知 VSCode 宿主当前编辑会话状态变化（文本编辑 / 模态弹窗），
 * 供宿主同步 `unimap.editing` 上下文键并隔离宿主全局快捷键。
 * 非 VSCode Webview 或测试无宿主环境下静默空操作。
 */
export function notifyEditSessionChanged(active: boolean, kind: string): void {
    try {
        vsApi()?.postMessage({ type: 'edit-session-changed', active, kind })
    } catch {
        // 非宿主或通道未就绪时静默忽略
    }
}

/** 应用宿主推送/握手携带的主题、设置与节点类型目录快照 */
function applyHostPush(push: {
    colorKind?: 'light' | 'dark'
    settings?: UnimapHostSettings
    unikeysChanged?: boolean
    typeCatalog?: UnionTypeSchema[]
}): void {
    if (push.unikeysChanged) {
        window.dispatchEvent(new CustomEvent('onelook:unikeys-changed'))
    }
    if (Array.isArray(push.typeCatalog)) {
        setTypeCatalog(push.typeCatalog)
    }
    if (push.settings) vscodeHostSettings.value = push.settings
    const settings = vscodeHostSettings.value
    if (push.colorKind && settings?.theme === 'auto') {
        vscodeThemeOverride.value = push.colorKind
    } else if (push.settings && push.settings.theme !== 'auto') {
        vscodeThemeOverride.value = null
    }
}

/** 请求宿主在新的编辑器标签页中打开数据集（表/图/代码切片/文献摘录） */
export function openDatasetInTab(kind: 'table' | 'graph' | 'code' | 'literature', id: string, name: string): void {
    void call('openDataset', { kind, id, name }).catch(() => {
        // 宿主不支持（旧版扩展）时静默失败
    })
}

/**
 * 请求宿主在编辑器中打开源文件并选中行区间（CodeBlock View 一键定位）。
 * 只读定位：宿主经作用域守卫解析 Vault 内相对路径，绝不写源文件。
 */
export function openSourceFileInEditor(path: string, startLine: number, endLine: number): Promise<void> {
    return call<void>('openSourceFile', { path, startLine, endLine })
}

/**
 * 只读重读源文件切片（CodeBlock View 刷新快照）。
 * 非 VSCode 宿主或文件缺失/路径越界时返回 null。
 */
export async function readCodeSliceSource(
    path: string,
    startLine: number,
    endLine: number,
): Promise<{ lines: string[]; source?: string; mtimeMs: number } | null> {
    if (!vsApi()) return null
    try {
        return await call<{ lines: string[]; source?: string; mtimeMs: number }>('codeSliceRead', { path, startLine, endLine })
    } catch {
        return null
    }
}

export async function splitNodeToFolderRpc(node: unknown): Promise<{ folderPath: string; createdFiles: string[] }> {
    return call<{ folderPath: string; createdFiles: string[] }>('splitNodeToFolder', { node })
}

/** 经 VSCode 扩展宿主投影指定 Pointer 为目标多态视图 */
export async function projectPointer(
    idOrAlias: string,
    projection?: PolymorphicProjection,
    params?: Record<string, unknown>,
): Promise<PointerProjectionResult> {
    if (!vscodeVol.active) {
        throw new Error('VSCode 扩展宿主未激活')
    }
    return call<PointerProjectionResult>('pointer.project', {
        idOrAlias,
        ...(projection !== undefined ? { projection } : {}),
        ...(params !== undefined ? { params } : {}),
    })
}

/** 经 VSCode 扩展宿主列出指定 Pointer 可用的多态投影视图 */
export async function listPointerProjections(idOrAlias: string): Promise<AvailableProjectionsResult> {
    if (!vscodeVol.active) {
        throw new Error('VSCode 扩展宿主未激活')
    }
    return call<AvailableProjectionsResult>('pointer.listProjections', { idOrAlias })
}

/** 经 VSCode 扩展宿主查询 productRoot 状态 */
export async function getProductInfo(): Promise<ProductInfoResult> {
    if (!vscodeVol.active) {
        throw new Error('VSCode 扩展宿主未激活')
    }
    return call<ProductInfoResult>('product.info')
}

/** 经 VSCode 扩展宿主固化导出到 productRoot */
export async function bakeProduct(input: ProductBakeInput): Promise<ProductBakeResult> {
    if (!vscodeVol.active) {
        throw new Error('VSCode 扩展宿主未激活')
    }
    return call<ProductBakeResult>('product.bake', input as unknown as Record<string, unknown>)
}

// ---------- Unidit Sidecar & Cluster 桥接 ----------

/** 经 VSCode 扩展宿主列出 Unidit 绑定记录 */
export async function uniditListBindings(filter?: UniditListBindingsFilter): Promise<UniditBindingRecord[]> {
    if (!vscodeVol.active) {
        throw new Error('VSCode 扩展宿主未激活')
    }
    return call<UniditBindingRecord[]>('unidit.listBindings', (filter ?? {}) as unknown as Record<string, unknown>)
}

/** 经 VSCode 扩展宿主列出 Unidit 同步集群拓扑 */
export async function uniditListClusters(): Promise<UniditClusterGroup[]> {
    if (!vscodeVol.active) {
        throw new Error('VSCode 扩展宿主未激活')
    }
    return call<UniditClusterGroup[]>('unidit.listClusters', {})
}

/** 经 VSCode 扩展宿主触发 Unimap Cluster 负载传播 */
export async function uniditPropagateUnimap(
    input?: UniditPropagateUnimapInput,
): Promise<UniditPropagateUnimapResult> {
    if (!vscodeVol.active) {
        throw new Error('VSCode 扩展宿主未激活')
    }
    return call<UniditPropagateUnimapResult>(
        'unidit.propagateUnimap',
        (input ?? {}) as unknown as Record<string, unknown>,
    )
}

/** 经 VSCode 扩展宿主更新 Unidit 绑定同步策略 */
export async function uniditUpdatePolicy(input: UniditUpdatePolicyInput): Promise<UniditBindingRecord> {
    if (!vscodeVol.active) {
        throw new Error('VSCode 扩展宿主未激活')
    }
    return call<UniditBindingRecord>('unidit.updatePolicy', input as unknown as Record<string, unknown>)
}

/** 经 VSCode 扩展宿主检查 Unidit 绑定陈旧/冲突状态 */
export async function uniditCheckStale(input?: UniditCheckStaleInput): Promise<UniditCheckStaleResult> {
    if (!vscodeVol.active) {
        throw new Error('VSCode 扩展宿主未激活')
    }
    return call<UniditCheckStaleResult>('unidit.checkStale', (input ?? {}) as unknown as Record<string, unknown>)
}

/** 经 VSCode 扩展宿主手动同步 Unidit 绑定 */
export async function uniditSync(input?: UniditSyncInput): Promise<UniditSyncResult> {
    if (!vscodeVol.active) {
        throw new Error('VSCode 扩展宿主未激活')
    }
    return call<UniditSyncResult>('unidit.sync', (input ?? {}) as unknown as Record<string, unknown>)
}

/** 经 VSCode 扩展宿主解除 Unidit 绑定 */
export async function uniditDetach(input: UniditDetachInput): Promise<UniditDetachResult> {
    if (!vscodeVol.active) {
        throw new Error('VSCode 扩展宿主未激活')
    }
    return call<UniditDetachResult>('unidit.detach', input as unknown as Record<string, unknown>)
}

/** 经 VSCode 扩展宿主列出 Unidit 持久化缓存项 */
export async function uniditListShelf(input?: UniditListShelfInput): Promise<UniditShelfItem[]> {
    if (!vscodeVol.active) {
        throw new Error('VSCode 扩展宿主未激活')
    }
    return call<UniditShelfItem[]>('unidit.listShelf', (input ?? {}) as unknown as Record<string, unknown>)
}

/** 经 VSCode 扩展宿主暂存节点/片段到 Unidit 缓存 */
export async function uniditStageShelf(input: UniditStageShelfInput): Promise<UniditStageShelfResult> {
    if (!vscodeVol.active) {
        throw new Error('VSCode 扩展宿主未激活')
    }
    return call<UniditStageShelfResult>('unidit.stageShelf', input as unknown as Record<string, unknown>)
}

/** 经 VSCode 扩展宿主固定或取消固定 Unidit 缓存项 */
export async function uniditPinShelf(input: UniditPinShelfInput): Promise<UniditPinShelfResult> {
    if (!vscodeVol.active) {
        throw new Error('VSCode 扩展宿主未激活')
    }
    return call<UniditPinShelfResult>('unidit.pinShelf', input as unknown as Record<string, unknown>)
}

/** 经 VSCode 扩展宿主移除 Unidit 缓存项 */
export async function uniditRemoveShelf(input: UniditRemoveShelfInput): Promise<UniditRemoveShelfResult> {
    if (!vscodeVol.active) {
        throw new Error('VSCode 扩展宿主未激活')
    }
    return call<UniditRemoveShelfResult>('unidit.removeShelf', input as unknown as Record<string, unknown>)
}

/** 经 VSCode 扩展宿主清空指定层级的 Unidit 缓存 */
export async function uniditClearShelf(input?: UniditClearShelfInput): Promise<UniditClearShelfResult> {
    if (!vscodeVol.active) {
        throw new Error('VSCode 扩展宿主未激活')
    }
    return call<UniditClearShelfResult>('unidit.clearShelf', (input ?? {}) as unknown as Record<string, unknown>)
}

export function algorithmQueryRpc<T>(filter: Record<string, unknown>): Promise<T> {
    return call<T>('algorithm.query', { filter })
}

/** 经 VSCode 扩展宿主拉取 Union 类型目录（unidit.types.list，离线由宿主回退内置 4 模板） */
export async function uniditListTypesRpc(): Promise<UnionTypeSchema[]> {
    if (!vscodeVol.active) {
        return []
    }
    const res = await call<{ types?: UnionTypeSchema[] }>('unidit.types.list', {})
    return Array.isArray(res?.types) ? res.types : []
}

/** 获取当前 editor 模式文档对应的 Vault 相对路径（非 editor 或 vault 外文件返回 null） */
export function getCurrentEditorFilePath(docId?: string): string | null {
    if (!isInVault.value) return null
    if (docId) {
        const entry = pinned.get(docId)
        return entry?.file ?? null
    }
    const first = pinned.values().next()
    return first.done ? null : first.value.file
}

export async function listSharedInstances(): Promise<SharedItem[]> {
    if (!vscodeVol.active || !isInVault.value) throw new Error('请从当前资料库打开导图')
    const result = await call<{ items: SharedItem[] }>('shared.list', {})
    if (!Array.isArray(result?.items)) throw new Error('读取公共实例失败，请检查资料库服务')
    return result.items
}

function call<T>(op: RpcRequest['op'], args?: Record<string, unknown>): Promise<T> {
    const host = vsApi()
    if (!host) return Promise.reject(new Error('不在 VSCode webview 中'))
    const id = nextId++
    const response = new Promise<T>((resolve, reject) => {
        pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
        host.postMessage({ __onelookRpc: true, id, op, args } satisfies RpcRequest)
    })
    // Stop before the host's 15 s flush deadline. A timeout cannot cancel a
    // disk write, so hold auto-save until the user has reconciled the file.
    const binding = pinned.values().next().value
    if (op !== 'algorithm.query' && op !== 'shared.list' && (!binding || binding.file !== args?.file || !['read', 'write', 'writeCopy'].includes(op))) {
        return response
    }
    const timer = setTimeout(() => {
        const wait = pending.get(id)
        if (!wait) return
        pending.delete(id)
        if (op === 'algorithm.query') return wait.reject(new Error('算法题查询超时'))
        if (op === 'shared.list') return wait.reject(new Error('读取公共实例超时，请重试'))
        if (op === 'write' && pinned.values().next().value === binding) {
            editorRevision.value++
            editorChange.value = 'unconfirmed'
        }
        wait.reject(new Error(op === 'read' ? '读取原文件超时' : '保存超时，请核对磁盘内容'))
    }, op === 'algorithm.query' ? 30_000 : 12_000)
    return response.finally(() => clearTimeout(timer))
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout')), ms)
        p.then(
            v => { clearTimeout(timer); resolve(v) },
            e => { clearTimeout(timer); reject(e) },
        )
    })
}

/** editor 模式锁定的文档：id → { 绝对路径, 最新内容 } */
const pinned = new Map<string, { file: string; doc: AnyDocument }>()

let active = false
let probing: Promise<boolean> | null = null
let inited = false

async function initHost(): Promise<void> {
    if (inited) return
    const initialCatalog = catalogEpoch()
    const info = await withTimeout(call<HostInit>('init'), PROBE_TIMEOUT_MS)
    if (!info || (info.mode === 'editor' && (!info.file || !info.document?.document))) {
        throw new Error('宿主没有提供可编辑的文档')
    }
    inited = true
    applyHostPush({ colorKind: info.colorKind, settings: info.settings })
    if (Array.isArray(info.typeCatalog) && initialCatalog === catalogEpoch()) {
        setTypeCatalog(info.typeCatalog)
    }
    if (info?.mode === 'editor' && typeof info.file === 'string' && info.document?.document) {
        const recovered = info.unsaved ? undefined : info.recovery
        const doc = recovered ?? info.document.document
        pinned.set(doc.id, { file: info.file, doc: structuredClone(doc) })
        if (recovered) editorChange.value = 'recovered'
        else if (info.unsaved) editorChange.value = 'unsaved'
        vscodeBootDocument.value = doc
        vscodeHostMode.value = 'editor'
        isInVault.value = info.inVault !== false
    } else if (info?.mode === 'dataset' && (info.kind === 'table' || info.kind === 'graph' || info.kind === 'code' || info.kind === 'literature')) {
        vscodeBootDataset.value = { kind: info.kind, id: String(info.id ?? '') }
        vscodeHostMode.value = 'dataset'
        isInVault.value = true
    } else {
        vscodeHostMode.value = 'panel'
        isInVault.value = true
    }
}

const io = {
    async list(): Promise<string[]> {
        return call<string[]>('list')
    },

    async readFile(file: string): Promise<OLookFile> {
        // 扩展宿主返回已解析的 JSON 对象；在 webview 侧统一校验格式
        const raw = await call<unknown>('read', { file })
        return parseOlook(JSON.stringify(raw), file)
    },

    async writeFile(file: string, wrapper: OLookFile): Promise<void> {
        await call<void>('write', { file, content: wrapper })
    },

    async removeFile(file: string): Promise<void> {
        await call<void>('delete', { file })
    },
}

const backend = createVolBackend(io, {
    resolveFile: doc => pinned.get(doc.id)?.file ?? filenameFor(doc),
})

export interface VscodeVolBackend extends VolBackend {
    listDatasets<T = unknown>(category: VscodeDatasetCategory): Promise<T[]>
    saveDataset(category: VscodeDatasetCategory, id: string, data: unknown): Promise<void>
    deleteDataset(category: VscodeDatasetCategory, id: string): Promise<void>
    /** Unikeys 配置跨端同步（宿主读写 unikeys.json；旧版宿主返回 null/false） */
    unikeysRead(): Promise<UnikeysHostFiles | null>
    unikeysWrite(scope: 'project' | 'global', content: string): Promise<boolean>
}

export const vscodeVol: VscodeVolBackend = {
    get active(): boolean {
        return active
    },

    /** 探测扩展宿主 RPC + 拉取宿主初始化信息；结果缓存，永不抛错 */
    probe(): Promise<boolean> {
        if (probing) return probing
        probing = (async () => {
            if (!vsApi()) return false
            try {
                const config = await withTimeout(call<{ ok?: boolean; vol?: string; colorKind?: 'light' | 'dark'; settings?: UnimapHostSettings }>('config'), PROBE_TIMEOUT_MS)
                active = config?.ok === true && typeof config.vol === 'string' && config.vol.length > 0
                applyHostPush({ colorKind: config?.colorKind, settings: config?.settings })
                await initHost()
                // External files belong to the local editor even with the gateway offline.
                if (vscodeHostMode.value === 'editor' && !isInVault.value) active = true
            } catch {
                active = false
            }
            return active
        })()
        return probing
    },

    async write(doc: AnyDocument): Promise<string> {
        // editor 模式锁定的文档：直接写回原物理路径，不做派生名去重/改名/删除旧文件，
        // 保证 resolveFile 与磁盘文件名 100% 一致（杜绝“文件已删除”误判）
        const p = pinned.get(doc.id)
        if (p) {
            await io.writeFile(p.file, makeWrapper(doc))
            p.doc = structuredClone(doc)
            window.dispatchEvent(new CustomEvent('onelook:doc-saved', { detail: { id: doc.id, doc } }))
            return p.file
        }
        const file = await backend.write(doc)
        // 落盘成功 → 广播文档已同步事件（App 层据此维护 dirty 洁净状态快照）
        window.dispatchEvent(new CustomEvent('onelook:doc-saved', { detail: { id: doc.id, doc } }))
        return file
    },

    async get(id: string): Promise<AnyDocument | undefined> {
        // editor 模式锁定的文档可能不在卷目录里，优先返回内存副本
        const p = pinned.get(id)
        if (p) return structuredClone(p.doc)
        return backend.get(id)
    },

    async getAll(): Promise<AnyDocument[]> {
        const docs = await backend.getAll()
        const byId = new Map(docs.map(d => [d.id, d]))
        for (const [id, p] of pinned) byId.set(id, structuredClone(p.doc))
        return Array.from(byId.values()).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    },

    async delete(id: string): Promise<void> {
        const p = pinned.get(id)
        if (p) {
            await io.removeFile(p.file)
            pinned.delete(id)
            return
        }
        return backend.delete(id)
    },

    invalidateIndex: backend.invalidateIndex,
    index: backend.index,

    // ---------- Vault 数据集持久化 ----------
    async listDatasets<T = unknown>(category: VscodeDatasetCategory): Promise<T[]> {
        if (!vsApi()) return []
        return call<T[]>('datasetList', { category })
    },

    async saveDataset(category: VscodeDatasetCategory, id: string, data: unknown): Promise<void> {
        if (!vsApi()) return
        await call<void>('datasetSave', { category, id, data })
    },

    async deleteDataset(category: VscodeDatasetCategory, id: string): Promise<void> {
        if (!vsApi()) return
        await call<void>('datasetDelete', { category, id })
    },

    // ---------- Unikeys 配置文件（跨端双向同步） ----------

    /** 读宿主侧 unikeys 配置（全局 + 项目级 + 实际路径）；旧版宿主返回 null */
    async unikeysRead(): Promise<UnikeysHostFiles | null> {
        if (!vsApi()) return null
        try {
            return await call<UnikeysHostFiles>('unikeysRead')
        } catch {
            return null
        }
    },

    /** 写宿主侧 unikeys 配置（scope: project→<vault>/.unimap/unikeys.json；global→~/.config/unimap/unikeys.json） */
    async unikeysWrite(scope: 'project' | 'global', content: string): Promise<boolean> {
        if (!vsApi()) return false
        try {
            await call<void>('unikeysWrite', { scope, content })
            return true
        } catch {
            return false
        }
    },
}

export interface UnikeysHostFiles {
    global: unknown
    project: unknown
    paths: { global: string | null; project: string | null }
}

// ---------- 外部文件变更：热重载与冲突防护支持 ----------

export function notifyEditorRenamed(oldPath: string, newPath: string): void {
    const entry = pinned.values().next().value
    if (!entry || entry.file !== oldPath || !newPath) return
    editorRevision.value++
    if (editorChange.value === 'reading') editorChange.value = 'conflict'
    entry.file = newPath
}

// An editor's URI is bound for the lifetime of its Webview. A delayed read
// must neither repin the editor nor replace edits made while awaiting the host.
export const editorChange = ref<'reading' | 'conflict' | 'unavailable' | 'unsaved' | 'unconfirmed' | 'recovered' | null>(null)
export const editorRevision = ref(0)

export async function reloadEditorDocument(
    targetFile?: string, canApply: () => boolean = () => true,
): Promise<AnyDocument | null> {
    const first = pinned.values().next()
    if (first.done || (targetFile && targetFile !== first.value.file)) return null
    const file = first.value.file
    const revision = ++editorRevision.value
    if (!canApply()) {
        editorChange.value = 'conflict'
        return null
    }
    editorChange.value = 'reading'
    try {
        const wrapper = await io.readFile(file)
        if (revision !== editorRevision.value || file !== first.value.file) return null
        if (!canApply()) {
            editorChange.value = 'conflict'
            return null
        }
        const doc = wrapper.document
        pinned.clear()
        pinned.set(doc.id, { file, doc: structuredClone(doc) })
        editorChange.value = null
        return doc
    } catch (error) {
        if (revision !== editorRevision.value) return null
        editorChange.value = 'unavailable'
        throw error
    }
}

/**
 * 冲突防护「另存副本」：把本地文档写到原文件旁的 `.conflict-<时间戳>` 副本，
 * 返回副本绝对路径（宿主负责生成唯一文件名并原子写入）。
 */
export async function writeConflictCopy(doc: AnyDocument): Promise<string> {
    const p = pinned.get(doc.id)
    if (!p) throw new Error('当前文档未锁定磁盘文件')
    return call<string>('writeCopy', { file: p.file, content: makeWrapper(doc) })
}
