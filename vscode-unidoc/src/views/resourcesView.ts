import * as vscode from 'vscode'
import { ReferencedResource, UnidocDocument } from '../core/types'
import { extractReferencedResources } from '../core/document'
import { UnidocEditorProvider } from '../editor/unidocEditor'
import { VaultManager } from '../core/vaultWatcher'
import { type ResolvedDatasetResult } from '../core/protocol'

export class ResourceCategoryItem extends vscode.TreeItem {
    constructor(
        public readonly category: string,
        public readonly labelText: string,
        public readonly resources: ReferencedResource[]
    ) {
        super(labelText, vscode.TreeItemCollapsibleState.Expanded)
        this.description = `(${resources.length})`
        this.contextValue = 'resourceCategory'

        switch (category) {
            case 'tables':
                this.iconPath = new vscode.ThemeIcon('table')
                break
            case 'graphs':
            case 'map':
                this.iconPath = new vscode.ThemeIcon('type-hierarchy')
                break
            case 'code':
                this.iconPath = new vscode.ThemeIcon('file-code')
                break
            case 'literature':
                this.iconPath = new vscode.ThemeIcon('library')
                break
            default:
                this.iconPath = new vscode.ThemeIcon('link')
                break
        }
    }
}

export class ResourceLeafItem extends vscode.TreeItem {
    constructor(public readonly resource: ReferencedResource, resolved: ResolvedDatasetResult | null) {
        super(resource.targetId || resource.protocolUri, vscode.TreeItemCollapsibleState.None)

        const exists = resolved?.exists === true
        const sourceLabel =
            resolved?.source === 'gateway'
                ? 'Active (Gateway)'
                : resolved?.source === 'local'
                ? 'Active (Local)'
                : 'Unsaved / Missing'

        this.description = sourceLabel
        const locationDesc =
            resolved?.source === 'gateway'
                ? 'UniDataEngine KernelDatasetStore (kernels.db)'
                : resolved?.filePath || 'N/A'
        this.tooltip = `Protocol URI: ${resource.protocolUri}\nCategory: ${resource.category}\nTarget: ${resource.targetId}\nAnchor: ${resource.anchor || 'None'}\nSource: ${sourceLabel}\nLocation: ${locationDesc}`

        this.iconPath = exists
            ? new vscode.ThemeIcon('check', new vscode.ThemeColor('charts.green'))
            : new vscode.ThemeIcon('warning', new vscode.ThemeColor('charts.orange'))

        this.command = {
            command: 'unidoc.openResourceFile',
            title: '查看资源',
            arguments: [resolved?.filePath, resource.protocolUri]
        }
    }
}

type TreeElement = ResourceCategoryItem | ResourceLeafItem

export class ResourcesViewProvider implements vscode.TreeDataProvider<TreeElement>, vscode.Disposable {
    private _onDidChangeTreeData = new vscode.EventEmitter<TreeElement | undefined | void>()
    public readonly onDidChangeTreeData = this._onDidChangeTreeData.event

    private currentDoc: UnidocDocument | null = null
    private readonly disposables: vscode.Disposable[] = []

    constructor(private readonly context: vscode.ExtensionContext) {
        this.disposables.push(
            UnidocEditorProvider.onDidChangeActiveDoc((doc) => {
                this.currentDoc = doc
                this.refresh()
            }),
            VaultManager.getInstance().onDidChangeDataset(() => {
                this.refresh()
            })
        )
        this.currentDoc = UnidocEditorProvider.getCurrentActiveDoc()
    }

    public refresh(): void {
        this._onDidChangeTreeData.fire()
    }

    public getTreeItem(element: TreeElement): vscode.TreeItem {
        return element
    }

    public async getChildren(element?: TreeElement): Promise<TreeElement[]> {
        const vm = VaultManager.getInstance()
        const vaultRoot = vm.resolveVaultRoot()

        if (!element) {
            if (!this.currentDoc) {
                return []
            }

            const allRes = extractReferencedResources(this.currentDoc)
            if (allRes.length === 0) {
                return []
            }

            const map = new Map<string, ReferencedResource[]>()
            allRes.forEach((r) => {
                const list = map.get(r.category) || []
                list.push(r)
                map.set(r.category, list)
            })

            const categoryLabels: Record<string, string> = {
                tables: '多维表格 (Tables)',
                graphs: '图谱网络 (Graphs)',
                code: '代码切片 (Code Slices)',
                literature: '文献摘录 (Literature)',
                docs: '知识文档 (Docs)',
                web: '网页快照 (Web)',
                materials: '创意素材 (Materials)',
                mixed: '混合库 (Mixed)',
                block: '文档引用 (Doc Blocks)',
                map: '思维导图 (UniMap)',
                custom: '通用活块 (Custom)'
            }

            const categories: ResourceCategoryItem[] = []
            map.forEach((items, cat) => {
                categories.push(new ResourceCategoryItem(cat, categoryLabels[cat] || cat, items))
            })

            return categories
        }

        if (element instanceof ResourceCategoryItem) {
            const items = await Promise.all(
                element.resources.map(async (r) => {
                    const resolved = await vm.resolveDatasetWithSource(vaultRoot, r.protocolUri)
                    return new ResourceLeafItem(r, resolved)
                })
            )
            return items
        }

        return []
    }

    public dispose(): void {
        this.disposables.forEach((d) => d.dispose())
        this._onDidChangeTreeData.dispose()
    }
}
