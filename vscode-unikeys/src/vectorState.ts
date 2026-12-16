import * as vscode from 'vscode'

/**
 * 7 维视窗状态向量与感知器
 *
 * S = [W1(主编辑器), W2(分栏编辑器), W3(主侧边栏), W4(辅助侧边栏), W5(底部终端/面板), W6(浮动覆盖层), W7(导图画布)]
 * 取值三态：
 * 0 = 不可见 (Hidden)
 * 1 = 可见非焦点 (Visible, unfocused)
 * 2 = 可见且聚焦 (Visible and focused)
 *
 * 核心公理：状态 2 唯一性约束（在任意时刻，全系统中至多有 1 个视窗分量处于聚焦态 2）。
 */

export const WINDOW_DIMENSIONS = ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7'] as const
export type WindowDimension = typeof WINDOW_DIMENSIONS[number]

export type TriState = 0 | 1 | 2

export type VectorState = Record<WindowDimension, TriState>

export const INITIAL_VECTOR_STATE: Readonly<VectorState> = Object.freeze({
    W1: 0,
    W2: 0,
    W3: 0,
    W4: 0,
    W5: 0,
    W6: 0,
    W7: 0,
})

/** 计算 7 位向量紧凑哈希（如 "2000000"） */
export function getVectorHash(state: VectorState): string {
    return `${state.W1}${state.W2}${state.W3}${state.W4}${state.W5}${state.W6}${state.W7}`
}

/** 从 7 位哈希反解向量 */
export function parseVectorHash(hash: string): VectorState {
    const chars = hash.trim().slice(0, 7).split('')
    const state: VectorState = { ...INITIAL_VECTOR_STATE }
    WINDOW_DIMENSIONS.forEach((dim, idx) => {
        const val = parseInt(chars[idx] ?? '0', 10)
        state[dim] = (val === 1 ? 1 : val === 2 ? 2 : 0) as TriState
    })
    return normalizeVector(state)
}

/** 获取当前处于聚焦态 (2) 的视窗，若均未聚焦则返回 null */
export function getFocusedDimension(state: VectorState): WindowDimension | null {
    for (const dim of WINDOW_DIMENSIONS) {
        if (state[dim] === 2) return dim
    }
    return null
}

/**
 * 状态 2 唯一性约束归一化：
 * 确保全向量中最多只有 1 个分量为 2。
 * 若出现多个 2，优先保留 preferredFocused（若有），否则保留优先级最高者，其余退化为 1（可见非聚焦）。
 */
export function normalizeVector(
    state: VectorState,
    preferredFocused?: WindowDimension | null,
): VectorState {
    const result: VectorState = { ...state }
    const focusedDims = WINDOW_DIMENSIONS.filter(d => result[d] === 2)

    if (focusedDims.length <= 1) {
        // 如果只有一个或没有 2，只需确保取值为合法三态
        for (const dim of WINDOW_DIMENSIONS) {
            const v = result[dim]
            result[dim] = v === 2 ? 2 : v === 1 ? 1 : 0
        }
        return result
    }

    // 存在多个 2，需要仲裁
    const winner = (preferredFocused && result[preferredFocused] === 2)
        ? preferredFocused
        : focusedDims[0]

    for (const dim of WINDOW_DIMENSIONS) {
        if (dim === winner) {
            result[dim] = 2
        } else if (result[dim] === 2) {
            // 其余原本聚焦的视窗退化为可见非聚焦
            result[dim] = 1
        } else {
            result[dim] = result[dim] === 1 ? 1 : 0
        }
    }

    return result
}

export type VectorStateChangeListener = (current: VectorState, prev: VectorState, hash: string) => void

/** 上下文写回适配接口，允许无头模式与 VSCode 真实环境切换 */
export interface ContextDispatcher {
    setContext(key: string, value: unknown): Thenable<void> | void
}

export class DefaultContextDispatcher implements ContextDispatcher {
    setContext(key: string, value: unknown): Thenable<void> {
        return vscode.commands.executeCommand('setContext', key, value)
    }
}

/**
 * 视窗状态向量感知器 (LayoutObserver / VectorStateTracker)
 */
export class VectorStateTracker {
    private state: VectorState = { ...INITIAL_VECTOR_STATE }
    private listeners: Set<VectorStateChangeListener> = new Set()
    private disposables: vscode.Disposable[] = []
    private dispatcher: ContextDispatcher

    // 辅助追踪记录：外部插件/组件显式汇报的状态缓存
    private explicitStates: Partial<Record<WindowDimension, { visible: boolean; focused: boolean }>> = {}

    constructor(dispatcher: ContextDispatcher = new DefaultContextDispatcher()) {
        this.dispatcher = dispatcher
    }

    get currentState(): Readonly<VectorState> {
        return { ...this.state }
    }

    get currentHash(): string {
        return getVectorHash(this.state)
    }

    get currentFocusTarget(): WindowDimension | null {
        return getFocusedDimension(this.state)
    }

    /** 订阅向量状态变更事件 */
    onDidChangeVectorState(listener: VectorStateChangeListener): vscode.Disposable {
        this.listeners.add(listener)
        return {
            dispose: () => this.listeners.delete(listener),
        }
    }

    /** 启动监听 VSCode 原生事件 */
    startObserving(context?: vscode.ExtensionContext): void {
        this.disposables.push(
            vscode.window.onDidChangeActiveTextEditor(() => this.recomputeFromVsCode()),
            vscode.window.onDidChangeVisibleTextEditors(() => this.recomputeFromVsCode()),
            vscode.window.onDidChangeActiveTerminal(() => this.recomputeFromVsCode()),
            vscode.window.onDidOpenTerminal(() => this.recomputeFromVsCode()),
            vscode.window.onDidCloseTerminal(() => this.recomputeFromVsCode()),
        )

        // 监听 VSCode Tab 组变更（VSCode 1.85+ 原生支持）
        if (vscode.window.tabGroups) {
            this.disposables.push(
                vscode.window.tabGroups.onDidChangeTabs(() => this.recomputeFromVsCode()),
                vscode.window.tabGroups.onDidChangeTabGroups(() => this.recomputeFromVsCode()),
            )
        }

        if (context) {
            context.subscriptions.push(this)
        }

        // 初始化首次计算
        this.recomputeFromVsCode()
    }

    /**
     * 显式汇报视窗状态（用于无法仅通过 TextEditor 监听捕获的视窗，如 W7 导图画布、W3/W4 侧边栏大纲、W6 覆盖层）
     */
    reportComponentState(dim: WindowDimension, visible: boolean, focused: boolean): void {
        this.explicitStates[dim] = { visible, focused }
        this.recomputeFromVsCode(dim)
    }

    /**
     * 直接注入或更新向量（主要用于自测模拟与精确调试）
     */
    applyVector(partial: Partial<VectorState>, preferredFocused?: WindowDimension | null): VectorState {
        const next: VectorState = { ...this.state, ...partial }
        const normalized = normalizeVector(next, preferredFocused)
        this.commitState(normalized)
        return this.state
    }

    /** 依据 VSCode 原生环境及汇报状态重新计算向量 */
    recomputeFromVsCode(hintFocused?: WindowDimension | null): void {
        const next: VectorState = { ...INITIAL_VECTOR_STATE }

        const activeEditor = vscode.window.activeTextEditor
        const visibleEditors = vscode.window.visibleTextEditors ?? []
        const activeTerminal = vscode.window.activeTerminal
        const hasTerminals = (vscode.window.terminals?.length ?? 0) > 0

        // 1. 终端判断 (W5)
        // 注意：若终端是当前活动终端且活跃，可能持有焦点；若有显式通知优先使用显式通知
        const explicitW5 = this.explicitStates['W5']
        if (explicitW5) {
            next.W5 = explicitW5.focused ? 2 : explicitW5.visible ? 1 : 0
        } else if (hasTerminals) {
            // 如果 activeTerminal 存在且此时没有 activeTextEditor 且没有其他聚焦视窗
            next.W5 = 1
        }

        // 2. 编辑器可见性与焦点 (W1 / W2)
        let hasCol1 = false
        let hasCol2Plus = false

        for (const ed of visibleEditors) {
            const col = ed.viewColumn ?? vscode.ViewColumn.One
            if (col === vscode.ViewColumn.One) {
                hasCol1 = true
            } else {
                hasCol2Plus = true
            }
        }

        if (hasCol1) next.W1 = 1
        if (hasCol2Plus) next.W2 = 1

        if (activeEditor) {
            const activeCol = activeEditor.viewColumn ?? vscode.ViewColumn.One
            if (activeCol === vscode.ViewColumn.One) {
                next.W1 = 2
            } else {
                next.W2 = 2
            }
        }

        // 3. 显式组件合并 (W3 主侧边栏, W4 辅助侧边栏, W6 浮动层, W7 导图画布)
        for (const dim of ['W3', 'W4', 'W6', 'W7', 'W5'] as const) {
            const exp = this.explicitStates[dim]
            if (exp !== undefined) {
                next[dim] = exp.focused ? 2 : exp.visible ? 1 : 0
            }
        }

        // 4. 状态 2 唯一性归一化
        const normalized = normalizeVector(next, hintFocused ?? (activeEditor ? (next.W2 === 2 ? 'W2' : 'W1') : undefined))
        this.commitState(normalized)
    }

    /** 提交状态更新，广播事件并写回 VSCode 上下文 */
    private commitState(normalized: VectorState): void {
        const prev = this.state
        const prevHash = getVectorHash(prev)
        const nextHash = getVectorHash(normalized)

        if (prevHash === nextHash) return

        this.state = normalized
        const focusTarget = getFocusedDimension(normalized)
        const focusTargetKey = focusTarget ? focusTarget.toLowerCase() : 'none'

        // 异步派发 setContext，保证 VSCode when 语句立即生效
        void this.dispatcher.setContext('unikeys.vectorState', nextHash)
        void this.dispatcher.setContext('unikeys.focusTarget', focusTargetKey)
        void this.dispatcher.setContext('unikeys.terminalFocused', normalized.W5 === 2)
        void this.dispatcher.setContext('unikeys.terminalIsolated', normalized.W5 === 2)
        void this.dispatcher.setContext('unikeys.editorFocused', normalized.W1 === 2 || normalized.W2 === 2)
        void this.dispatcher.setContext('unikeys.sidebarFocused', normalized.W3 === 2)
        void this.dispatcher.setContext('unikeys.mindmapFocused', normalized.W7 === 2)

        // 单独回写各个维度数值 (0, 1, 2)
        for (const dim of WINDOW_DIMENSIONS) {
            void this.dispatcher.setContext(`unikeys.${dim.toLowerCase()}`, normalized[dim])
        }

        // 广播变更通知
        for (const listener of this.listeners) {
            try {
                listener(normalized, prev, nextHash)
            } catch (err) {
                console.error('VectorStateTracker listener error:', err)
            }
        }
    }

    dispose(): void {
        for (const d of this.disposables) {
            try {
                d.dispose()
            } catch { /* ignore */ }
        }
        this.disposables = []
        this.listeners.clear()
    }
}
