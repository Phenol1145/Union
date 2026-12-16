import * as vscode from 'vscode'
import { UnikeysEngine, type UnikeysHost, type FeedOutcome } from '../../src/services/unikeys/engine'
import { loadUnikeysFiles, watchUnikeysFiles } from './unikeysConfig'
import type { UnikeysActionStep, UnikeysModeDef } from '../../src/services/unikeys/schema'
import type { ContextDispatcher } from './vectorState'

/**
 * Unikeys 插件端 FSM 状态机与自定义模式中枢 (FsmManager)
 *
 * 职责：
 * 1. 托管 UnikeysEngine 状态机引擎，加载全局与项目级 unikeys.json 中的 modes 定义；
 * 2. 负责模式生命周期事件广播与 VSCode when 上下文同步（unikeys.active, unikeys.activeMode, unikeys.activeState）；
 * 3. 消费按键并调度原子元语到 VSCode 原生命令（如 unimap.nav*, unimap.addChildNode, editor.*）；
 * 4. 监听 unikeys.json 变更实现热重载，并暴露状态栏提示与逃逸机制。
 */
export class FsmManager {
    private engine: UnikeysEngine | null = null
    private readonly dispatcher: ContextDispatcher
    private statusBarItem?: vscode.StatusBarItem
    private unwatchFiles?: () => void

    constructor(dispatcher: ContextDispatcher) {
        this.dispatcher = dispatcher
    }

    get isRunning(): boolean {
        return this.engine !== null && this.engine.activeModeId !== null
    }

    get activeModeId(): string | null {
        return this.engine?.activeModeId ?? null
    }

    get activeState(): string {
        return this.engine?.activeState ?? ''
    }

    setStatusBar(item: vscode.StatusBarItem): void {
        this.statusBarItem = item
        this.updateStatusBar()
    }

    /** 初始化并挂载文件监听 */
    init(): void {
        this.reload()
        this.unwatchFiles = watchUnikeysFiles(() => this.reload())
    }

    dispose(): void {
        this.unwatchFiles?.call(undefined)
        this.engine?.exit('disposed')
        this.engine = null
    }

    /** 重载 unikeys.json 配置并更新引擎 */
    reload(): void {
        try {
            const files = loadUnikeysFiles()
            const modes = files.merged.modes ?? []
            const host: UnikeysHost = {
                exec: (step: UnikeysActionStep) => this.executeAction(step),
                enterBuiltin: () => {
                    void this.syncContext()
                    this.updateStatusBar()
                },
            }

            if (!this.engine) {
                this.engine = new UnikeysEngine(host, modes, {
                    onEvent: () => {
                        void this.syncContext()
                        this.updateStatusBar()
                    },
                })
            } else {
                this.engine.replaceModes(modes)
            }
            void this.syncContext()
            this.updateStatusBar()
        } catch (err) {
            console.error('FsmManager failed to reload config:', err)
        }
    }

    /** 检查当前键是否为某自定义模式的入口键 */
    matchEntry(builtin: 'observe' | 'layout', token: string): string | null {
        return this.engine?.matchEntry(builtin, token) ?? null
    }

    /** 启动一个自定义模式 */
    startMode(modeId: string, from: 'observe' | 'layout' = 'layout'): boolean {
        if (!this.engine) return false
        const ok = this.engine.start(modeId, from)
        if (ok) {
            void this.syncContext()
            this.updateStatusBar()
        }
        return ok
    }

    /** 喂入按键 token */
    feed(token: string): FeedOutcome {
        if (!this.engine) return { kind: 'inactive' }
        const outcome = this.engine.feed(token)
        void this.syncContext()
        this.updateStatusBar()
        return outcome
    }

    /** 退出活跃状态机 */
    exit(reason = 'escape'): void {
        if (!this.engine || !this.engine.activeModeId) return
        this.engine.exit(reason)
        void this.syncContext()
        this.updateStatusBar()
    }

    /** 同步 VSCode Context 上下文 */
    private async syncContext(): Promise<void> {
        const active = this.isRunning
        await this.dispatcher.setContext('unikeys.active', active)
        await this.dispatcher.setContext('unikeys.activeMode', this.activeModeId ?? '')
        await this.dispatcher.setContext('unikeys.activeState', this.activeState)
    }

    private updateStatusBar(): void {
        if (!this.statusBarItem) return
        if (this.isRunning) {
            this.statusBarItem.text = `$(pulse) [${this.activeModeId}:${this.activeState}]`
            this.statusBarItem.tooltip = `UniKeys FSM: 当前模式 ${this.activeModeId}，状态 ${this.activeState}（按 Esc 退出）`
            this.statusBarItem.show()
        } else {
            this.statusBarItem.text = '$(keyboard) UniKeys'
            this.statusBarItem.tooltip = 'UniKeys 快捷键配置工坊'
        }
    }

    /** 执行原子元语 */
    private executeAction(step: UnikeysActionStep): void {
        const { op, args } = step
        // 1. 树与导图操作映射到统一的 unimap VSCode 命令
        const unimapCommandMap: Record<string, string> = {
            'tree.insertChild': 'unimap.addChildNode',
            'tree.insertSibling': 'unimap.addSiblingNode',
            'tree.delete': 'unimap.deleteNode',
            'cursor.parent': 'unimap.navLeft',
            'cursor.child': 'unimap.navRight',
            'cursor.prev': 'unimap.navUp',
            'cursor.next': 'unimap.navDown',
            'edit.begin': 'unimap.editNode',
            'view.zoomIn': 'unimap.zoomIn',
            'view.zoomOut': 'unimap.zoomOut',
            'view.zoomReset': 'unimap.zoomReset',
            'view.undo': 'unimap.undo',
            'view.redo': 'unimap.redo',
        }

        const cmd = unimapCommandMap[op]
        if (cmd) {
            void vscode.commands.executeCommand(cmd)
            return
        }

        // 2. 外部命令逃逸通道
        if (op === 'cmd.vscode' && typeof args?.id === 'string') {
            void vscode.commands.executeCommand(args.id)
            return
        }

        if (op === 'cmd.app' && typeof args?.action === 'string') {
            void vscode.commands.executeCommand(args.action)
            return
        }

        console.warn(`UniKeys FsmManager: 未知或未绑定的原子元语 "${op}"`)
    }
}
