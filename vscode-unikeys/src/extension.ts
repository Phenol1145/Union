import * as vscode from 'vscode'
import {
    KeymapEditorPanel,
    newProfileCommand,
    quickBind,
    setCommandAliasCommand,
    switchProfileCommand,
    unapplyProfileCommand,
} from './editor'
import { ensureUnikeysFile } from './unikeysConfig'
import { BUILTIN_PRESETS, type ShortcutProfile } from './shortcuts/types'
import {
    applyProfileToVSCode,
    cleanUnikeysFromVSCode,
    loadProfile,
    resolveProjectShortcutsPath,
    restoreBackup,
} from './shortcuts/storage'
import { VectorStateTracker, WindowDimension, parseVectorHash, DefaultContextDispatcher } from './vectorState'
import { ModeManager } from './modeManager'
import { FsmManager } from './fsmManager'
import { HintController } from './hint/hintController'

/**
 * Unikeys —— VSCode Command 浏览器与 Shortcuts 可视化配置 Studio
 *
 * 核心架构定位：
 * 1. 彻底摆脱按键拦截 runtime 与 `type` 命令 override 负担；
 * 2. 全面拥抱 VSCode 原生快捷键体系（Chord 组合键、when 条件上下文与 Command 调度）；
 * 3. 方案驱动（Profile-based）：支持内置预设（unimap-chords、vim-navigation、minimalist）与项目级 .unimap/shortcuts.json；
 * 4. 安全合并：写入 VSCode 用户 keybindings.json 时精准标记与隔离，零破坏用户私人键位；
 * 5. 集中式控制状态机（FSM）：接管跨端/导图自定义模式流转与动作原子元语分派。
 */

export function activate(context: vscode.ExtensionContext): void {
    const dispatcher = new DefaultContextDispatcher()

    // 1. 初始化 7 维状态向量感知器与模态命令
    const tracker = new VectorStateTracker(dispatcher)
    tracker.startObserving(context)

    const modeManager = new ModeManager(tracker, dispatcher)
    modeManager.registerCommands(context)

    // 2. 初始化 FSM 自定义状态机引擎
    const fsmManager = new FsmManager(dispatcher)
    fsmManager.init()
    context.subscriptions.push({ dispose: () => fsmManager.dispose() })

    // 3. 字母飞梭跳转（Hint Jump Navigation，自 Unidit 迁移接管）
    const hintController = new HintController()
    context.subscriptions.push(hintController)

    context.subscriptions.push(
        vscode.commands.registerCommand('unikeys.hintJump', () => {
            const editor = vscode.window.activeTextEditor
            if (editor) {
                hintController.start(editor)
            }
        }),
        vscode.commands.registerCommand('unikeys.hintExit', () => {
            hintController.exit()
        }),
        vscode.commands.registerCommand('unikeys._hintKey', (args?: { key?: string }) => {
            const editor = vscode.window.activeTextEditor
            if (editor && typeof args?.key === 'string') {
                hintController.handleKey(editor, args.key)
            }
        }),
    )

    // 拦截编辑区可打印键输入：飞梭模式激活时优先派发给跳转状态机，否则透传 default:type
    context.subscriptions.push(
        vscode.commands.registerCommand('type', (args: { text?: string }) => {
            const editor = vscode.window.activeTextEditor
            if (hintController.isActive() && editor && typeof args?.text === 'string' && args.text.length > 0) {
                for (const char of args.text) {
                    const consumed = hintController.handleKey(editor, char)
                    if (consumed) return
                }
            }
            return vscode.commands.executeCommand('default:type', args)
        }),
    )

    // 状态栏快捷入口：UniKeys Studio 与 FSM
    const studioStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 200)
    studioStatus.name = 'UniKeys Shortcuts Studio'
    studioStatus.text = '$(keyboard) UniKeys Studio'
    studioStatus.tooltip = '打开 UniKeys 快捷键工坊'
    studioStatus.command = 'unikeys.openStudio'
    studioStatus.show()
    context.subscriptions.push(studioStatus)
    fsmManager.setStatusBar(studioStatus)

    // 侧边栏方案总览视图
    const overviewTree = vscode.window.createTreeView('unikeys.overview', {
        treeDataProvider: {
            getTreeItem(element: { label: string; desc: string; cmd?: string; icon: string }): vscode.TreeItem {
                const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None)
                item.tooltip = element.desc
                item.iconPath = new vscode.ThemeIcon(element.icon)
                if (element.cmd) {
                    item.command = { command: element.cmd, title: element.label }
                }
                return item
            },
            getChildren(): Array<{ label: string; desc: string; cmd?: string; icon: string }> {
                return [
                    { label: '快捷键工坊', desc: 'Shortcuts Studio：可视化命令浏览与键位绑定', cmd: 'unikeys.openStudio', icon: 'layout' },
                    { label: '切换方案', desc: '切换快捷键方案（Vim / UniMap / 原生）', cmd: 'unikeys.switchProfile', icon: 'settings' },
                    { label: '新建方案', desc: '新建项目级方案 .unimap/shortcuts.json', cmd: 'unikeys.newProfile', icon: 'add' },
                    { label: '字母跳转', desc: 'Hint Jump：全键盘字符跳转', cmd: 'unikeys.hintJump', icon: 'zap' },
                    { label: '重载配置', desc: '重新读取键位与 FSM 状态机定义', cmd: 'unikeys.reloadConfig', icon: 'refresh' },
                ]
            },
        },
    })
    context.subscriptions.push(overviewTree)

    // 4. 注册命令体系
    context.subscriptions.push(
        // 工作区与界面调控
        vscode.commands.registerCommand('unikeys.openStudio', () => KeymapEditorPanel.open(context)),
        vscode.commands.registerCommand('unikeys.openEditor', () => KeymapEditorPanel.open(context)),
        vscode.commands.registerCommand('unikeys.toggleStudio', () => KeymapEditorPanel.toggle(context)),

        // 方案即时切换与应用
        vscode.commands.registerCommand('unikeys.applyProfile', () => void switchProfileCommand()),
        vscode.commands.registerCommand('unikeys.switchProfile', () => void switchProfileCommand()),
        vscode.commands.registerCommand('unikeys.unapplyProfile', () => void unapplyProfileCommand()),
        vscode.commands.registerCommand('unikeys.newProfile', () => void newProfileCommand()),

        // 快速绑键与别名管理
        vscode.commands.registerCommand('unikeys.quickBind', () => void quickBind()),
        vscode.commands.registerCommand('unikeys.recordKeybinding', () => void quickBind()),
        vscode.commands.registerCommand('unikeys.setCommandAlias', () => void setCommandAliasCommand()),

        // 备份与还原
        vscode.commands.registerCommand('unikeys.restoreBackup', () => {
            const ok = restoreBackup(resolveProjectShortcutsPath(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || ''))
            if (ok) {
                void vscode.window.showInformationMessage('UniKeys: 已从备份还原 keybindings.json！')
            } else {
                void vscode.window.showWarningMessage('UniKeys: 未找到备份文件')
            }
        }),

        vscode.commands.registerCommand('unikeys.cleanKeybindings', () => {
            const ok = cleanUnikeysFromVSCode()
            if (ok) {
                void vscode.window.showInformationMessage('UniKeys: 已清除全部 UniKeys 快捷键')
            }
        }),

        vscode.commands.registerCommand('unikeys.openGlobalConfig', () => {
            void vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(ensureUnikeysFile('global')), 'default')
        }),
        vscode.commands.registerCommand('unikeys.openProjectConfig', () => {
            void vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(ensureUnikeysFile('project')), 'default')
        }),
        vscode.commands.registerCommand('unikeys.reloadConfig', () => {
            fsmManager.reload()
            void vscode.window.showInformationMessage('UniKeys: 状态机与快捷键配置已重载！')
        }),

        // FSM 状态机控制与按键透传命令
        vscode.commands.registerCommand('unikeys.cancel', () => fsmManager.exit('escape')),
        vscode.commands.registerCommand('unikeys._key', (args?: { key?: string }) => {
            if (args?.key) fsmManager.feed(args.key)
        }),
        vscode.commands.registerCommand('unikeys.startMode', (args?: { modeId?: string; from?: 'observe' | 'layout' }) => {
            if (args?.modeId) fsmManager.startMode(args.modeId, args.from)
        }),

        // 视窗状态向量感知与注入接口
        vscode.commands.registerCommand('unikeys.getVectorState', () => ({
            state: tracker.currentState,
            hash: tracker.currentHash,
            focusTarget: tracker.currentFocusTarget,
        })),
        vscode.commands.registerCommand('unikeys.setVectorState', (arg: unknown) => {
            if (typeof arg === 'string') {
                return tracker.applyVector(parseVectorHash(arg))
            } else if (arg && typeof arg === 'object') {
                return tracker.applyVector(arg as Partial<import('./vectorState').VectorState>)
            }
            return tracker.currentState
        }),
        vscode.commands.registerCommand('unikeys.reportComponentState', (args: { dim: WindowDimension; visible: boolean; focused: boolean }) => {
            if (args?.dim) {
                tracker.reportComponentState(args.dim, !!args.visible, !!args.focused)
            }
        }),
    )
}

export function deactivate(): void { /* 订阅由 context.subscriptions 托管 */ }
