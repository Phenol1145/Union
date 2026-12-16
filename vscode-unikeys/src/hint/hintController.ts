import * as vscode from 'vscode'
import { assignHintCodes, HintStateMachine, scanVisibleAnchors } from './hintEngine'
import { DEFAULT_HINT_DECORATION_STYLES, HintDecorationStyles, HintTarget } from './types'

/**
 * 字母飞梭跳转控制器（自 vscode-unidit 迁移）
 * 负责 VSCode 装饰渲染、状态栏提示、按键派发与光标瞬间跳跃
 */
export class HintController {
    private active = false
    private targets: HintTarget[] = []
    private stateMachine: HintStateMachine | null = null
    private timeoutTimer: NodeJS.Timeout | null = null
    private readonly styles: HintDecorationStyles = DEFAULT_HINT_DECORATION_STYLES

    private primaryDecorationType: vscode.TextEditorDecorationType | null = null
    private pendingDecorationType: vscode.TextEditorDecorationType | null = null
    private statusBarItem: vscode.StatusBarItem

    constructor() {
        this.statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 150)
        this.statusBarItem.name = 'UniKeys Hint'
    }

    public isActive(): boolean {
        return this.active
    }

    private initDecorations(): void {
        this.disposeDecorations()

        // 飞梭全览标签装饰（高对比金黄底色、黑色粗体）
        this.primaryDecorationType = vscode.window.createTextEditorDecorationType({
            after: {
                margin: '0 1px 0 1px',
            },
        })

        // 一击后的次态标签装饰（亮绿色高亮剩余字母）
        this.pendingDecorationType = vscode.window.createTextEditorDecorationType({
            after: {
                margin: '0 1px 0 1px',
            },
        })
    }

    private disposeDecorations(): void {
        if (this.primaryDecorationType) {
            this.primaryDecorationType.dispose()
            this.primaryDecorationType = null
        }
        if (this.pendingDecorationType) {
            this.pendingDecorationType.dispose()
            this.pendingDecorationType = null
        }
    }

    /**
     * 启动飞梭跳转模式 (Alt+J)
     */
    public start(editor: vscode.TextEditor): void {
        const enabled = vscode.workspace.getConfiguration('unikeys').get<boolean>('enableHintJump', true)
        if (!enabled) return

        this.exit() // 清理上一次残留
        this.initDecorations()

        // 收集当前可见范围内的所有文本行
        const visibleRanges = editor.visibleRanges
        const lines: { line: number; text: string }[] = []
        const lineSet = new Set<number>()

        for (const r of visibleRanges) {
            for (let l = r.start.line; l <= r.end.line; l++) {
                if (!lineSet.has(l) && l < editor.document.lineCount) {
                    lineSet.add(l)
                    lines.push({ line: l, text: editor.document.lineAt(l).text })
                }
            }
        }

        if (lines.length === 0) return

        const cursor = editor.selection.active
        const anchors = scanVisibleAnchors(lines, { line: cursor.line, character: cursor.character })
        if (anchors.length === 0) return

        const customAlphabet = vscode.workspace.getConfiguration('unikeys').get<string>('hintAlphabet')
        const alphabet = customAlphabet ? customAlphabet.split('') : undefined
        this.targets = assignHintCodes(anchors, alphabet)
        this.stateMachine = new HintStateMachine(this.targets)
        this.active = true

        void vscode.commands.executeCommand('setContext', 'unikeys.hintModeActive', true)

        this.renderDecorations(editor, this.targets, '')

        this.statusBarItem.text = `$(zap) UniKeys 飞梭 [${this.targets.length} 锚点]：键入 2 字母瞬间跳转 (Esc 退出)`
        this.statusBarItem.show()

        // 5 秒超时保护
        this.resetTimeout()
    }

    /**
     * 处理键盘输入字符
     */
    public handleKey(editor: vscode.TextEditor, key: string): boolean {
        if (!this.active || !this.stateMachine) return false

        const res = this.stateMachine.feed(key)

        if (res.status === 'matched' && res.target) {
            // 命中飞梭锚点，瞬间移动光标
            const targetPos = new vscode.Position(res.target.line, res.target.character)
            editor.selection = new vscode.Selection(targetPos, targetPos)
            editor.revealRange(
                new vscode.Range(targetPos, targetPos),
                vscode.TextEditorRevealType.InCenterIfOutsideViewport,
            )
            this.exit()
            return true
        }

        if (res.status === 'pending') {
            this.renderDecorations(editor, res.candidates, res.buffer)
            this.statusBarItem.text = `$(zap) UniKeys 飞梭 [已按 "${res.buffer.toUpperCase()}"]：键入第 2 字母`
            this.resetTimeout()
            return true
        }

        // 失配 (miss)
        this.flashMiss()
        this.exit()
        return true
    }

    private renderDecorations(editor: vscode.TextEditor, candidates: HintTarget[], prefix: string): void {
        if (!this.primaryDecorationType || !editor) return

        const normalOptions: vscode.DecorationOptions[] = []

        for (const t of candidates) {
            const range = new vscode.Range(t.line, t.character, t.line, t.character + 1)
            const remainingCode = prefix.length > 0 ? t.code.slice(prefix.length) : t.code

            normalOptions.push({
                range,
                renderOptions: {
                    after: {
                        contentText: remainingCode.toUpperCase(),
                        backgroundColor: prefix.length > 0
                            ? this.styles.pendingBackground
                            : this.styles.primaryBackground,
                        color: this.styles.foreground,
                        fontWeight: this.styles.fontWeight,
                        border: this.styles.border,
                    },
                },
            })
        }

        editor.setDecorations(this.primaryDecorationType, normalOptions)
    }

    private resetTimeout(): void {
        if (this.timeoutTimer) clearTimeout(this.timeoutTimer)
        this.timeoutTimer = setTimeout(() => {
            this.exit()
        }, 5000)
    }

    private flashMiss(): void {
        this.statusBarItem.text = '$(error) UniKeys 飞梭：无对应跳转标签'
        this.statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground')
        this.statusBarItem.show()
        setTimeout(() => {
            this.statusBarItem.backgroundColor = undefined
            this.statusBarItem.hide()
        }, 1200)
    }

    /**
     * 退出飞梭跳转模式
     */
    public exit(editor?: vscode.TextEditor): void {
        if (this.timeoutTimer) {
            clearTimeout(this.timeoutTimer)
            this.timeoutTimer = null
        }
        this.active = false
        this.stateMachine = null
        this.targets = []

        const activeEd = editor || vscode.window.activeTextEditor
        if (activeEd && this.primaryDecorationType) {
            activeEd.setDecorations(this.primaryDecorationType, [])
        }
        if (activeEd && this.pendingDecorationType) {
            activeEd.setDecorations(this.pendingDecorationType, [])
        }

        this.disposeDecorations()
        void vscode.commands.executeCommand('setContext', 'unikeys.hintModeActive', false)
        this.statusBarItem.hide()
    }

    public dispose(): void {
        this.exit()
        this.statusBarItem.dispose()
    }
}
