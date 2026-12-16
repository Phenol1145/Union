import { computed, reactive, readonly } from 'vue'
import { notifyEditSessionChanged } from './vscodeVol'

/**
 * Unimap 前端唯一编辑会话状态机（EditSession）
 *
 * 根治多套编辑态并存、焦点判断脆弱、快捷键穿透、IME 组合态误提交及宿主上下文不同步问题：
 * - 单会话互斥：任意时刻至多一个活跃会话；开启新会话前自动安全 commit 上一个文本会话（或 cancel 模态）
 * - 统一派生状态：isTextEditing / isModalOpen / isAnyEditing / isBlockingCanvasShortcuts
 * - 统一 IME 与 DOM 文本输入判定：绝不因 <svg>/<foreignObject> 豁免输入框
 * - 宿主同步协议：isTextEditing || isModalOpen 变化时同步通知 VSCode Webview 宿主
 */

export type EditSessionKind =
    | 'none'
    | 'node-text'      // NodeEditor 普通文本
    | 'node-code'      // NodeEditor 代码块
    | 'node-math'      // NodeEditor 公式节点
    | 'code-lang'      // 代码块语言框
    | 'table-cell'     // 表格节点单元格编辑
    | 'graph-canvas'   // GraphViewNode 交互编辑态
    | 'graph-label'    // GraphViewNode 粒子标签内联编辑
    | 'graph-yaml'     // GraphViewPreview YAML 定义编辑
    | 'outline-node'   // OutlineNode 大纲内联编辑
    | 'property-form'  // NodeProperties 右侧属性栏表单聚焦
    | 'diagram-source' // MermaidDiagramCanvas 源码编辑器聚焦
    | 'flow-node'      // FlowCanvas 流程图节点编辑
    | 'modal'          // CommandPalette / SearchDialog / ContextMenu / Picker / Keymap / Help

export type ActiveEditSessionKind = Exclude<EditSessionKind, 'none'>

export interface EditSessionDescriptor {
    kind: ActiveEditSessionKind
    /** 同一 kind 下用于区分具体编辑对象（如 nodeId、cell 坐标、属性字段或 modal id） */
    targetId?: string
    /** 可选来源组件标识，便于排错 */
    source?: string
}

export interface EditSessionHooks {
    commit?: (next?: EditSessionDescriptor) => void
    cancel?: (next?: EditSessionDescriptor) => void
}

export interface EditSessionState {
    kind: EditSessionKind
    targetId: string | null
    source: string | null
    token: number
}

const TEXT_EDITING_KINDS = new Set<EditSessionKind>([
    'node-text',
    'node-code',
    'node-math',
    'code-lang',
    'table-cell',
    'graph-label',
    'graph-yaml',
    'outline-node',
    'property-form',
    'diagram-source',
    'flow-node',
])

const state = reactive<EditSessionState>({
    kind: 'none',
    targetId: null,
    source: null,
    token: 0,
})

let nextToken = 1
let activeHooks: EditSessionHooks | null = null
let hostSyncDepth = 0
let lastHostActive = false

const isTextEditing = computed(() => TEXT_EDITING_KINDS.has(state.kind))
const isModalOpen = computed(() => state.kind === 'modal')
const isAnyEditing = computed(() => state.kind !== 'none')
const isBlockingCanvasShortcuts = computed(() => state.kind !== 'none')

function syncHostEditSession(): void {
    const active = isTextEditing.value || isModalOpen.value
    if (active === lastHostActive) return
    lastHostActive = active
    notifyEditSessionChanged(active, state.kind)
}

function runWithHostSyncBatched<T>(fn: () => T): T {
    hostSyncDepth++
    try {
        return fn()
    } finally {
        hostSyncDepth--
        if (hostSyncDepth === 0) {
            syncHostEditSession()
        }
    }
}

function normalizeDescriptor(next: ActiveEditSessionKind | EditSessionDescriptor): EditSessionDescriptor {
    return typeof next === 'string' ? { kind: next } : next
}

function isSameSession(next: EditSessionDescriptor): boolean {
    if (state.kind !== next.kind) return false
    const nextTarget = next.targetId ?? null
    return state.targetId === nextTarget
}

function clearCurrentState(): void {
    state.kind = 'none'
    state.targetId = null
    state.source = null
    state.token = 0
    activeHooks = null
}

/**
 * 开启一个新编辑会话。
 * - 若与当前活跃会话相同（kind 与 targetId 一致）：仅刷新 hooks，不重复触发 commit。
 * - 若当前已有其他活跃会话：先自动调用旧会话的 commit()（模态会话调用 cancel()）后再切换，
 *   并在切换期间合并宿主通知，避免中间态闪烁。
 * - 返回该会话唯一 token，供组件精确调用 endSession(kind, token)。
 */
export function beginSession(
    next: ActiveEditSessionKind | EditSessionDescriptor,
    hooks?: EditSessionHooks,
): number {
    const descriptor = normalizeDescriptor(next)

    return runWithHostSyncBatched(() => {
        if (isSameSession(descriptor)) {
            if (descriptor.source !== undefined) state.source = descriptor.source
            if (hooks) activeHooks = hooks
            return state.token
        }

        if (state.kind !== 'none') {
            const prevKind = state.kind
            const prevHooks = activeHooks
            clearCurrentState()
            try {
                if (prevKind === 'modal') {
                    prevHooks?.cancel?.(descriptor)
                } else {
                    prevHooks?.commit?.(descriptor)
                }
            } catch (err) {
                console.warn('[editSession] previous session transition hook failed:', err)
            }
        }

        const token = nextToken++
        state.kind = descriptor.kind
        state.targetId = descriptor.targetId ?? null
        state.source = descriptor.source ?? null
        state.token = token
        activeHooks = hooks ?? null
        return token
    })
}

/** 提交当前活跃会话并退出到 none */
export function commitSession(expectedKind?: EditSessionKind): boolean {
    if (state.kind === 'none') return false
    if (expectedKind !== undefined && state.kind !== expectedKind) return false

    return runWithHostSyncBatched(() => {
        const prevHooks = activeHooks
        clearCurrentState()
        try {
            prevHooks?.commit?.()
        } catch (err) {
            console.warn('[editSession] commit hook failed:', err)
        }
        return true
    })
}

/** 取消当前活跃会话并退出到 none */
export function cancelSession(expectedKind?: EditSessionKind): boolean {
    if (state.kind === 'none') return false
    if (expectedKind !== undefined && state.kind !== expectedKind) return false

    return runWithHostSyncBatched(() => {
        const prevHooks = activeHooks
        clearCurrentState()
        try {
            prevHooks?.cancel?.()
        } catch (err) {
            console.warn('[editSession] cancel hook failed:', err)
        }
        return true
    })
}

/**
 * 结束当前活跃会话（不触发 commit/cancel 回调，用于组件自行完成保存或关闭后归零状态）。
 * 指定 expectedKind / expectedToken 时仅在精确匹配时才结束，防止晚到的 blur 误关新会话。
 */
export function endSession(expectedKind?: EditSessionKind, expectedToken?: number): boolean {
    if (state.kind === 'none') return false
    if (expectedKind !== undefined && state.kind !== expectedKind) return false
    if (expectedToken !== undefined && state.token !== expectedToken) return false

    return runWithHostSyncBatched(() => {
        clearCurrentState()
        return true
    })
}

/** 仅供单元测试重置状态机与宿主同步基线 */
export function resetEditSessionForTest(): void {
    clearCurrentState()
    nextToken = 1
    hostSyncDepth = 0
    lastHostActive = false
}

// ---------- 统一 IME 与 DOM 文本输入判定 ----------

export interface KeyboardEventLike {
    isComposing?: boolean
    keyCode?: number
}

/** 统一 IME 组合态守卫：isComposing 或经典 keyCode === 229 一律视作组合输入中 */
export function isImeComposing(event: KeyboardEventLike | null | undefined): boolean {
    if (!event) return false
    return Boolean(event.isComposing || event.keyCode === 229)
}

const TEXT_INPUT_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT'])

interface DomNodeLike {
    nodeType?: number
    tagName?: string
    isContentEditable?: boolean
    getAttribute?: (name: string) => string | null
    hasAttribute?: (name: string) => boolean
    parentElement?: DomNodeLike | null
    parentNode?: DomNodeLike | null
}

function isEditableElement(node: DomNodeLike): boolean {
    if (node.isContentEditable === true) return true
    if (typeof node.getAttribute === 'function') {
        const attr = node.getAttribute('contenteditable')
        if (attr !== null && attr !== undefined) {
            const normalized = attr.trim().toLowerCase()
            return normalized === '' || normalized === 'true' || normalized === 'plaintext-only'
        }
        return false
    }
    if (typeof node.hasAttribute === 'function' && node.hasAttribute('contenteditable')) {
        return true
    }
    return false
}

/**
 * 判断事件目标或焦点节点是否属于文本输入控件（INPUT / TEXTAREA / SELECT / contenteditable）。
 * 绝不因为位于 <svg> / <foreignObject> 内而豁免，彻底修复画布内嵌输入框快捷键泄漏漏洞。
 */
export function isDomTextInput(target: EventTarget | null | undefined): boolean {
    if (!target || typeof target !== 'object') return false
    let current = target as DomNodeLike
    if (current.nodeType === 3 && current.parentElement) {
        current = current.parentElement
    }
    const tag = typeof current.tagName === 'string' ? current.tagName.toUpperCase() : ''
    if (TEXT_INPUT_TAGS.has(tag)) return true
    if (isEditableElement(current)) return true

    let parent: DomNodeLike | null | undefined = current.parentElement ?? current.parentNode
    let guard = 0
    while (parent && typeof parent === 'object' && guard < 64) {
        guard++
        if (isEditableElement(parent)) return true
        parent = parent.parentElement ?? parent.parentNode
    }
    return false
}

// ---------- 节点编辑器统一按键契约 ----------

export type NodeEditorKeyAction =
    | 'ignore-ime'
    | 'submit'
    | 'newline'
    | 'cancel'
    | 'indent'
    | 'outdent'
    | 'format-bold'
    | 'format-italic'
    | 'save-doc'
    | 'passthrough'

export interface NodeEditorKeyInput extends KeyboardEventLike {
    key: string
    shiftKey?: boolean
    ctrlKey?: boolean
    metaKey?: boolean
    altKey?: boolean
}

/**
 * NodeEditor 统一按键契约（纯函数，可直接单测）：
 * - IME 组合态：一律忽略（ignore-ime）
 * - node-text：Enter 提交 / Shift+Enter 换行 / Esc 取消
 * - node-code：Enter 换行 / Cmd|Ctrl+Enter 与 Shift+Enter 均可提交保存 / Esc 取消
 * - 跨平台修饰键：同时支持 Ctrl 与 macOS Cmd (metaKey) 触发 B / I / S
 */
export function resolveNodeEditorKeyAction(
    mode: 'text' | 'code' | 'math',
    event: NodeEditorKeyInput,
): NodeEditorKeyAction {
    if (isImeComposing(event)) return 'ignore-ime'

    const primaryMod = Boolean(event.ctrlKey || event.metaKey)
    const shift = Boolean(event.shiftKey)
    const alt = Boolean(event.altKey)
    const lowerKey = (event.key || '').toLowerCase()

    if (primaryMod && !alt && lowerKey === 's') {
        return 'save-doc'
    }

    if (event.key === 'Escape') {
        return 'cancel'
    }

    if (event.key === 'Tab' && !primaryMod && !alt) {
        return shift ? 'outdent' : 'indent'
    }

    if (event.key === 'Enter') {
        if (mode === 'code') {
            return (primaryMod || shift) ? 'submit' : 'newline'
        }
        if (mode === 'math') {
            return primaryMod ? 'submit' : 'newline'
        }
        return (shift && !primaryMod) ? 'newline' : 'submit'
    }

    if (primaryMod && !alt && !shift && lowerKey === 'b') {
        return 'format-bold'
    }
    if (primaryMod && !alt && !shift && lowerKey === 'i') {
        return 'format-italic'
    }

    return 'passthrough'
}

// ---------- 外部宿主转发命令白名单（文本编辑态防护） ----------

const TEXT_EDIT_ALLOWED_EXTERNAL_ACTIONS = new Set<string>([
    'save',
    'flush-save',
    'request-state',
    'zoom-in',
    'unimap.zoomIn',
    'zoom-out',
    'unimap.zoomOut',
    'zoom-reset',
    'unimap.zoomReset',
    'fullscreen',
    'outline',
    'properties',
])

/**
 * 文本编辑态下宿主转发命令的放行白名单：
 * 仅允许 save / flush-save / format-* 及非结构篡改视图命令，
 * 拒绝 split-node / paste-bind / delete / add-child / undo 等树变更动作。
 */
export function isExternalActionAllowedDuringTextEdit(action: string): boolean {
    if (!action) return false
    if (TEXT_EDIT_ALLOWED_EXTERNAL_ACTIONS.has(action)) return true
    if (action.startsWith('format-')) return true
    return false
}

/** 全局唯一响应式 EditSession 句柄 */
export const editSession = {
    get kind(): EditSessionKind {
        return state.kind
    },
    get targetId(): string | null {
        return state.targetId
    },
    get source(): string | null {
        return state.source
    },
    get token(): number {
        return state.token
    },
    get isTextEditing(): boolean {
        return isTextEditing.value
    },
    get isModalOpen(): boolean {
        return isModalOpen.value
    },
    get isAnyEditing(): boolean {
        return isAnyEditing.value
    },
    get isBlockingCanvasShortcuts(): boolean {
        return isBlockingCanvasShortcuts.value
    },
    state: readonly(state),
    isTextEditingRef: isTextEditing,
    isModalOpenRef: isModalOpen,
    isAnyEditingRef: isAnyEditing,
    isBlockingCanvasShortcutsRef: isBlockingCanvasShortcuts,
    beginSession,
    commitSession,
    cancelSession,
    endSession,
}
