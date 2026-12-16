import * as vscode from 'vscode'
import { GhostTextEngine } from './ghostPredictor'
import { MacroRegistry } from './macroRegistry'

export class UniditInlineCompletionProvider implements vscode.InlineCompletionItemProvider {
    private engine: GhostTextEngine
    private macroRegistry: MacroRegistry

    constructor() {
        this.macroRegistry = new MacroRegistry()
        this.engine = new GhostTextEngine(this.macroRegistry)
    }

    public updateConfig(customMacros?: Record<string, string>): void {
        this.macroRegistry.reset(customMacros)
    }

    public provideInlineCompletionItems(
        document: vscode.TextDocument,
        position: vscode.Position,
        _context: vscode.InlineCompletionContext,
        _token: vscode.CancellationToken,
    ): vscode.ProviderResult<vscode.InlineCompletionList | vscode.InlineCompletionItem[]> {
        const enabled = vscode.workspace.getConfiguration('unidit').get<boolean>('enableGhostText', true)
        if (!enabled) return []

        const lineText = document.lineAt(position.line).text
        const cursorChar = position.character

        // 获取前 5 行作为上下文辅助分析
        const startLine = Math.max(0, position.line - 5)
        const recentLines: string[] = []
        for (let l = startLine; l < position.line; l++) {
            recentLines.push(document.lineAt(l).text)
        }

        const prediction = this.engine.predict(lineText, cursorChar, recentLines, document.languageId)
        if (!prediction) return []

        let range: vscode.Range
        if (prediction.replaceRange) {
            range = new vscode.Range(
                new vscode.Position(position.line, prediction.replaceRange.startColumn),
                new vscode.Position(position.line, prediction.replaceRange.endColumn),
            )
        } else {
            range = new vscode.Range(position, position)
        }

        const item = new vscode.InlineCompletionItem(prediction.text, range)
        return new vscode.InlineCompletionList([item])
    }
}
