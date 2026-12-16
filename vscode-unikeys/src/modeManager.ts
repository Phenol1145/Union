import * as vscode from 'vscode'
import { ContextDispatcher, DefaultContextDispatcher, VectorState, VectorStateTracker } from './vectorState'

export type EditorMode = 'normal' | 'insert'

export type CommandRunner = (command: string, ...args: any[]) => Thenable<unknown> | Promise<unknown>

export const defaultCommandRunner: CommandRunner = (command, ...args) => {
    return vscode.commands.executeCommand(command, ...args)
}

export interface KeyActionMap {
    [key: string]: {
        command: string
        args?: unknown
        description?: string
    }
}

/**
 * 现代模态引擎与上下文按键分派器 (ModeManager)
 *
 * 职责：
 * 1. 管理编辑器在聚焦态（W1=2 或 W2=2）时的模态切换（Normal vs Insert）；
 * 2. 负责基于 7 维视窗向量状态进行按键分流：
 *    - W1=2 / W2=2: Normal 下模式切换与光标控制
 *    - W3=2: 侧边栏/目录树大纲导航 (h/j/k/l)
 *    - W7=2: 导图画布节点 AST 遍历与编辑
 *    - W5=2: 绝对安全隔离——终端聚焦时完全放行，零干扰
 */
export class ModeManager {
    private mode: EditorMode = 'normal'
    private tracker: VectorStateTracker
    private dispatcher: ContextDispatcher
    private commandRunner: CommandRunner
    private statusBarItem?: vscode.StatusBarItem

    constructor(
        tracker: VectorStateTracker,
        dispatcher: ContextDispatcher = new DefaultContextDispatcher(),
        commandRunner: CommandRunner = defaultCommandRunner,
    ) {
        this.tracker = tracker
        this.dispatcher = dispatcher
        this.commandRunner = commandRunner
        void this.syncModeContext()
    }

    get currentMode(): EditorMode {
        return this.mode
    }

    setStatusBar(item: vscode.StatusBarItem): void {
        this.statusBarItem = item
        this.updateStatusBar()
    }

    /** 设置并同步当前模式 */
    setMode(newMode: EditorMode): void {
        if (this.mode === newMode) return
        this.mode = newMode
        void this.syncModeContext()
        this.updateStatusBar()
    }

    enterNormalMode(): void {
        this.setMode('normal')
    }

    enterInsertMode(): void {
        this.setMode('insert')
    }

    toggleMode(): void {
        this.setMode(this.mode === 'normal' ? 'insert' : 'normal')
    }

    /** 核心安全断言：是否处于终端绝对隔离保护态 */
    isTerminalIsolated(): boolean {
        const state = this.tracker.currentState
        return state.W5 === 2
    }

    /**
     * 按键处理分流引擎
     * @returns 是否已被模态引擎拦截并消费（返回 false 表示不拦截，放行原生按键）
     */
    async handleKey(key: string): Promise<boolean> {
        const state = this.tracker.currentState

        // 1. 终端绝对隔离卫兵：W5=2 时无论任何按键均不拦截，保障终端原生零干扰
        if (state.W5 === 2) {
            return false
        }

        const normalizedKey = key.toLowerCase()

        // 2. 主编辑器或分栏编辑器聚焦态 (W1=2 或 W2=2)
        if (state.W1 === 2 || state.W2 === 2) {
            if (this.mode === 'insert') {
                if (normalizedKey === 'escape') {
                    this.enterNormalMode()
                    return true
                }
                // Insert 态下其余按键完全透传原生输入
                return false
            }

            // Normal 态下的按键分流
            if (normalizedKey === 'i') {
                this.enterInsertMode()
                return true
            }

            const normalActions: Record<string, string> = {
                h: 'cursorLeft',
                j: 'cursorDown',
                k: 'cursorUp',
                l: 'cursorRight',
                w: 'cursorWordStartRight',
                b: 'cursorWordStartLeft',
                x: 'deleteRight',
                u: 'undo',
                r: 'redo',
            }

            const cmd = normalActions[normalizedKey]
            if (cmd) {
                await this.commandRunner(cmd)
                return true
            }
            return false
        }

        // 3. 主侧边栏目录树聚焦态 (W3=2)
        if (state.W3 === 2) {
            const sidebarActions: Record<string, string> = {
                j: 'list.focusDown',
                k: 'list.focusUp',
                h: 'list.collapse',
                l: 'list.select',
            }
            const cmd = sidebarActions[normalizedKey]
            if (cmd) {
                await this.commandRunner(cmd)
                return true
            }
            return false
        }

        // 4. 导图画布聚焦态 (W7=2)
        if (state.W7 === 2) {
            const mindmapActions: Record<string, string> = {
                h: 'unimap.navLeft',
                j: 'unimap.navDown',
                k: 'unimap.navUp',
                l: 'unimap.navRight',
                tab: 'unimap.addChildNode',
                enter: 'unimap.addSiblingNode',
                space: 'unimap.editNode',
                f2: 'unimap.editNode',
            }
            const cmd = mindmapActions[normalizedKey]
            if (cmd) {
                await this.commandRunner(cmd)
                return true
            }
            return false
        }

        return false
    }

    /** 注册相关 VSCode 命令并同步初始化状态 */
    registerCommands(context: vscode.ExtensionContext): void {
        context.subscriptions.push(
            vscode.commands.registerCommand('unikeys.enterNormalMode', () => this.enterNormalMode()),
            vscode.commands.registerCommand('unikeys.enterInsertMode', () => this.enterInsertMode()),
            vscode.commands.registerCommand('unikeys.toggleEditorMode', () => this.toggleMode()),

            // 侧边栏大纲与文件树导航代理命令
            vscode.commands.registerCommand('unikeys.sidebarNavDown', () => vscode.commands.executeCommand('list.focusDown')),
            vscode.commands.registerCommand('unikeys.sidebarNavUp', () => vscode.commands.executeCommand('list.focusUp')),
            vscode.commands.registerCommand('unikeys.sidebarNavCollapse', () => vscode.commands.executeCommand('list.collapse')),
            vscode.commands.registerCommand('unikeys.sidebarNavExpand', () => vscode.commands.executeCommand('list.select')),

            // 导图 AST 导航与编辑代理命令
            vscode.commands.registerCommand('unikeys.mindmapNavLeft', () => vscode.commands.executeCommand('unimap.navLeft')),
            vscode.commands.registerCommand('unikeys.mindmapNavRight', () => vscode.commands.executeCommand('unimap.navRight')),
            vscode.commands.registerCommand('unikeys.mindmapNavUp', () => vscode.commands.executeCommand('unimap.navUp')),
            vscode.commands.registerCommand('unikeys.mindmapNavDown', () => vscode.commands.executeCommand('unimap.navDown')),
            vscode.commands.registerCommand('unikeys.mindmapAddChild', () => vscode.commands.executeCommand('unimap.addChildNode')),
            vscode.commands.registerCommand('unikeys.mindmapAddSibling', () => vscode.commands.executeCommand('unimap.addSiblingNode')),
            vscode.commands.registerCommand('unikeys.mindmapEditNode', () => vscode.commands.executeCommand('unimap.editNode')),

            // 视窗宏观穿梭与开闭命令 (Browse Mode Commands)
            vscode.commands.registerCommand('unikeys.browse.left', async () => {
                const s = this.tracker.currentState
                if (s.W4 === 2 || s.W2 === 2) {
                    await vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup')
                } else if (s.W1 === 2) {
                    await vscode.commands.executeCommand('workbench.action.focusSideBar')
                } else if (s.W5 === 2) {
                    await vscode.commands.executeCommand('workbench.action.focusSideBar')
                }
            }),
            vscode.commands.registerCommand('unikeys.browse.right', async () => {
                const s = this.tracker.currentState
                if (s.W3 === 2) {
                    await vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup')
                } else if (s.W1 === 2) {
                    if (s.W2 > 0) {
                        await vscode.commands.executeCommand('workbench.action.focusSecondEditorGroup')
                    } else if (s.W4 > 0) {
                        await vscode.commands.executeCommand('workbench.action.focusAuxiliaryBar')
                    }
                }
            }),
            vscode.commands.registerCommand('unikeys.browse.down', () => vscode.commands.executeCommand('workbench.action.terminal.focus')),
            vscode.commands.registerCommand('unikeys.browse.up', () => vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup')),
            vscode.commands.registerCommand('unikeys.browse.toggleSidebar', () => vscode.commands.executeCommand('workbench.action.toggleSidebarVisibility')),
            vscode.commands.registerCommand('unikeys.browse.togglePanel', () => vscode.commands.executeCommand('workbench.action.togglePanel')),
            vscode.commands.registerCommand('unikeys.browse.toggleAuxbar', () => vscode.commands.executeCommand('workbench.action.toggleAuxiliaryBar')),
            vscode.commands.registerCommand('unikeys.browse.zen', () => vscode.commands.executeCommand('workbench.action.toggleZenMode')),
        )

        void this.syncModeContext()
    }

    private async syncModeContext(): Promise<void> {
        await this.dispatcher.setContext('unikeys.mode', this.mode)
        await this.dispatcher.setContext('unikeys.isNormal', this.mode === 'normal')
        await this.dispatcher.setContext('unikeys.isInsert', this.mode === 'insert')
    }

    private updateStatusBar(): void {
        if (!this.statusBarItem) return
        if (this.mode === 'normal') {
            this.statusBarItem.text = '$(record) NORMAL'
            this.statusBarItem.tooltip = 'UniKeys 编辑器模式：NORMAL（按 i 进入 INSERT）'
        } else {
            this.statusBarItem.text = '$(edit) INSERT'
            this.statusBarItem.tooltip = 'UniKeys 编辑器模式：INSERT（按 Esc 进入 NORMAL）'
        }
    }
}
