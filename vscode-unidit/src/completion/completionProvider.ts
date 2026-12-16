import * as vscode from 'vscode'
import { TurboCompletionEngine } from './completionEngine'
import { DatasetCategory } from './types'
import { VaultIndex } from './vaultIndex'

export { CandidateItem, mapAbbrToCategory, parseMatchContext, TurboCompletionEngine } from './completionEngine'

/**
 * VSCode CompletionItemProvider 适配器
 */
export class UnidatasetCompletionProvider implements vscode.CompletionItemProvider {
    private engine: TurboCompletionEngine

    constructor(private readonly vaultIndex: VaultIndex) {
        this.engine = new TurboCompletionEngine(vaultIndex)
    }

    public provideCompletionItems(
        document: vscode.TextDocument,
        position: vscode.Position,
        _token: vscode.CancellationToken,
        _context: vscode.CompletionContext,
    ): vscode.ProviderResult<vscode.CompletionItem[] | vscode.CompletionList> {
        const lineText = document.lineAt(position.line).text
        const candidates = this.engine.computeCandidates(lineText, position.character)

        if (candidates.length === 0) return []

        const items: vscode.CompletionItem[] = candidates.map(c => {
            const item = new vscode.CompletionItem(c.label, this.getKind(c.category))
            item.detail = c.detail
            const md = new vscode.MarkdownString(c.documentation)
            md.supportThemeIcons = true
            item.documentation = md
            item.insertText = c.insertText
            item.sortText = c.sortText

            // 精准计算覆盖替换区间（把 [[query 或 #tag 或 @cite 完整替换为格式化 Markdown 链接）
            const range = new vscode.Range(
                new vscode.Position(position.line, c.startColumn),
                new vscode.Position(position.line, c.endColumn),
            )
            item.range = range

            return item
        })

        return new vscode.CompletionList(items, false)
    }

    private getKind(cat: DatasetCategory): vscode.CompletionItemKind {
        switch (cat) {
            case 'graphs':
                return vscode.CompletionItemKind.Reference
            case 'docs':
                return vscode.CompletionItemKind.File
            case 'tables':
                return vscode.CompletionItemKind.Struct
            case 'code':
                return vscode.CompletionItemKind.Snippet
            case 'literature':
            case 'papers':
                return vscode.CompletionItemKind.Class
            case 'cards':
                return vscode.CompletionItemKind.Folder
            default:
                return vscode.CompletionItemKind.Value
        }
    }
}
