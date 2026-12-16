import * as vscode from 'vscode'
import { OutlineItem, UnidocDocument } from '../core/types'
import { extractOutline } from '../core/document'
import { UnidocEditorProvider } from '../editor/unidocEditor'

export class OutlineTreeItem extends vscode.TreeItem {
    constructor(public readonly item: OutlineItem) {
        super(
            item.title,
            item.isLiveBlock
                ? vscode.TreeItemCollapsibleState.None
                : vscode.TreeItemCollapsibleState.None
        )

        this.description = item.isLiveBlock ? 'Live Block' : `H${item.level}`
        this.tooltip = `${item.title} (Block Index: ${item.blockIndex})`

        if (item.isLiveBlock) {
            this.iconPath = new vscode.ThemeIcon('symbol-event', new vscode.ThemeColor('charts.red'))
        } else if (item.level === 1) {
            this.iconPath = new vscode.ThemeIcon('bookmark', new vscode.ThemeColor('charts.purple'))
        } else {
            this.iconPath = new vscode.ThemeIcon('symbol-string', new vscode.ThemeColor('charts.blue'))
        }
    }
}

export class OutlineViewProvider implements vscode.TreeDataProvider<OutlineTreeItem> {
    private _onDidChangeTreeData = new vscode.EventEmitter<OutlineTreeItem | undefined | void>()
    public readonly onDidChangeTreeData = this._onDidChangeTreeData.event

    private currentDoc: UnidocDocument | null = null

    constructor(context: vscode.ExtensionContext) {
        UnidocEditorProvider.onDidChangeActiveDoc((doc) => {
            this.currentDoc = doc
            this.refresh()
        })
        this.currentDoc = UnidocEditorProvider.getCurrentActiveDoc()
    }

    public refresh(): void {
        this._onDidChangeTreeData.fire()
    }

    public getTreeItem(element: OutlineTreeItem): vscode.TreeItem {
        return element
    }

    public getChildren(element?: OutlineTreeItem): Thenable<OutlineTreeItem[]> {
        if (element) {
            return Promise.resolve([])
        }

        if (!this.currentDoc) {
            return Promise.resolve([])
        }

        const items = extractOutline(this.currentDoc)
        return Promise.resolve(items.map((it) => new OutlineTreeItem(it)))
    }
}
