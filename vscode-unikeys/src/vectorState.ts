import * as vscode from 'vscode'
import {
    INITIAL_VECTOR_STATE,
    WINDOW_DIMENSIONS,
    getFocusedDimension,
    getVectorHash,
    normalizeVector,
    parseVectorHash,
    type TriState,
    type VectorState,
    type WindowDimension,
} from './vectorMath'

export {
    INITIAL_VECTOR_STATE,
    WINDOW_DIMENSIONS,
    getFocusedDimension,
    getVectorHash,
    normalizeVector,
    parseVectorHash,
    type TriState,
    type VectorState,
    type WindowDimension,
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
