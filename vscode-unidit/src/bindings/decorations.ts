import * as vscode from 'vscode'
import type { UniditBindingStatus } from '@uni/gateway-client'
import type { UniditBindingManager } from './manager'
import { resolveBindingRange } from './rangeResolver'

type DecoratedStatus = Exclude<UniditBindingStatus, 'detached'>

export class UniditDecorationManager implements vscode.Disposable {
    private readonly decorationTypes: Record<DecoratedStatus, vscode.TextEditorDecorationType>
    private readonly disposables: vscode.Disposable[] = []

    constructor(private readonly manager: UniditBindingManager) {
        this.decorationTypes = {
            clean: vscode.window.createTextEditorDecorationType({
                isWholeLine: true,
                borderStyle: 'solid',
                borderWidth: '0 0 0 3px',
                borderColor: 'rgba(46, 160, 67, 0.45)',
                backgroundColor: 'rgba(46, 160, 67, 0.05)',
                overviewRulerColor: 'rgba(46, 160, 67, 0.6)',
                overviewRulerLane: vscode.OverviewRulerLane.Right,
            }),
            stale: vscode.window.createTextEditorDecorationType({
                isWholeLine: true,
                borderStyle: 'solid',
                borderWidth: '0 0 0 3px',
                borderColor: 'rgba(210, 153, 34, 0.7)',
                backgroundColor: 'rgba(210, 153, 34, 0.08)',
                overviewRulerColor: 'rgba(210, 153, 34, 0.85)',
                overviewRulerLane: vscode.OverviewRulerLane.Right,
            }),
            conflict: vscode.window.createTextEditorDecorationType({
                isWholeLine: true,
                borderStyle: 'solid',
                borderWidth: '0 0 0 3px',
                borderColor: 'rgba(248, 81, 73, 0.78)',
                backgroundColor: 'rgba(248, 81, 73, 0.09)',
                overviewRulerColor: 'rgba(248, 81, 73, 0.9)',
                overviewRulerLane: vscode.OverviewRulerLane.Right,
            }),
            pinned: vscode.window.createTextEditorDecorationType({
                isWholeLine: true,
                borderStyle: 'solid',
                borderWidth: '0 0 0 3px',
                borderColor: 'rgba(88, 166, 255, 0.55)',
                backgroundColor: 'rgba(88, 166, 255, 0.06)',
                overviewRulerColor: 'rgba(88, 166, 255, 0.7)',
                overviewRulerLane: vscode.OverviewRulerLane.Right,
            }),
        }

        this.disposables.push(
            this.manager.onDidChangeBindings(() => this.refreshVisibleEditors()),
            vscode.window.onDidChangeActiveTextEditor(editor => {
                if (editor) this.refreshEditor(editor)
            }),
            vscode.workspace.onDidChangeTextDocument(e => {
                for (const editor of vscode.window.visibleTextEditors) {
                    if (editor.document === e.document) {
                        this.refreshEditor(editor)
                    }
                }
            }),
        )

        this.refreshVisibleEditors()
    }

    public refreshVisibleEditors(): void {
        for (const editor of vscode.window.visibleTextEditors) {
            this.refreshEditor(editor)
        }
    }

    public refreshEditor(editor: vscode.TextEditor): void {
        const doc = editor.document
        if (doc.uri.scheme !== 'file') return

        const grouped: Record<DecoratedStatus, vscode.DecorationOptions[]> = {
            clean: [],
            stale: [],
            conflict: [],
            pinned: [],
        }

        const bindings = this.manager.getBindingsForFile(doc.uri.fsPath)
        if (bindings.length > 0) {
            const text = doc.getText()
            for (const binding of bindings) {
                if (binding.status === 'detached') continue
                const resolved = resolveBindingRange(text, binding)
                if (!resolved) continue

                const endLineTextLen = doc.lineAt(Math.min(resolved.endLine, doc.lineCount - 1)).text.length
                const range = new vscode.Range(resolved.startLine, 0, resolved.endLine, endLineTextLen)
                const bucket: DecoratedStatus =
                    binding.policy === 'pinned' || binding.status === 'pinned'
                        ? 'pinned'
                        : binding.status
                const staleInfo = this.manager.getStaleEntry(binding.id)
                const hover = new vscode.MarkdownString(
                    [
                        `**UniDit Binding** \`${binding.id}\``,
                        `- Status: \`${bucket}\``,
                        `- Policy: \`${binding.policy}\``,
                        `- Projection: \`${binding.projection}\``,
                        `- Source Pointer: \`${binding.srcPointerId}\``,
                        staleInfo?.reason ? `- Detail: ${staleInfo.reason}` : '',
                    ]
                        .filter(Boolean)
                        .join('\n'),
                )

                grouped[bucket].push({
                    range,
                    hoverMessage: hover,
                })
            }
        }

        for (const key of Object.keys(this.decorationTypes) as DecoratedStatus[]) {
            editor.setDecorations(this.decorationTypes[key], grouped[key])
        }
    }

    public dispose(): void {
        for (const d of this.disposables) {
            d.dispose()
        }
        for (const t of Object.values(this.decorationTypes)) {
            t.dispose()
        }
    }
}
