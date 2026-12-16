import * as path from 'path'
import * as vscode from 'vscode'
import { chemGateway } from './gateway'
import type { ChemSampleSummary } from './types'

export const OFFLINE_FALLBACK_SAMPLES: ChemSampleSummary[] = [
    {
        id: 'srtio3',
        name: 'SrTiO3 钙钛矿',
        formula: 'SrTiO3',
        spaceGroup: 'Pm-3m',
        description: '经典立方钙钛矿结构（TiO6 配位八面体）',
    },
    {
        id: 'nacl',
        name: 'NaCl 岩盐',
        formula: 'NaCl',
        spaceGroup: 'Fm-3m',
        description: '面心立方岩盐离子晶体',
    },
    {
        id: 'si',
        name: 'Si 金刚石立方',
        formula: 'Si',
        spaceGroup: 'Fd-3m',
        description: '共价四面体金刚石结构硅',
    },
    {
        id: 'graphene',
        name: 'Graphene 石墨烯',
        formula: 'C2',
        spaceGroup: 'P6/mmm',
        description: '二维蜂窝状 sp2 碳单层',
    },
]

type ExplorerNode =
    | { kind: 'group'; groupId: 'samples' | 'workspace'; label: string }
    | { kind: 'sample'; sample: ChemSampleSummary }
    | { kind: 'file'; uri: vscode.Uri; relativePath: string }
    | { kind: 'empty'; label: string }

export class UniChemExplorerProvider implements vscode.TreeDataProvider<ExplorerNode> {
    private readonly _onDidChangeTreeData = new vscode.EventEmitter<ExplorerNode | undefined | null | void>()
    public readonly onDidChangeTreeData = this._onDidChangeTreeData.event

    private samples: ChemSampleSummary[] = OFFLINE_FALLBACK_SAMPLES
    private workspaceFiles: Array<{ uri: vscode.Uri; relativePath: string }> = []
    private loadedOnce = false

    public async refresh(): Promise<void> {
        await Promise.all([this.loadSamples(), this.scanWorkspaceFiles()])
        this.loadedOnce = true
        this._onDidChangeTreeData.fire()
    }

    public getSamples(): ChemSampleSummary[] {
        return this.samples
    }

    private async loadSamples(): Promise<void> {
        try {
            const res = await chemGateway().samplesList()
            if (Array.isArray(res?.samples) && res.samples.length > 0) {
                this.samples = res.samples
                return
            }
        } catch {
            // Fallback to built-in offline sample catalog
        }
        this.samples = OFFLINE_FALLBACK_SAMPLES
    }

    private async scanWorkspaceFiles(): Promise<void> {
        if (!vscode.workspace.workspaceFolders || vscode.workspace.workspaceFolders.length === 0) {
            this.workspaceFiles = []
            return
        }

        const exclude = '{**/node_modules/**,**/.git/**,**/dist/**,**/out/**}'
        const [extFiles, poscarFiles, contcarFiles] = await Promise.all([
            vscode.workspace.findFiles('**/*.{cif,vasp,xyz}', exclude, 50),
            vscode.workspace.findFiles('**/POSCAR', exclude, 50),
            vscode.workspace.findFiles('**/CONTCAR', exclude, 50),
        ])

        const seen = new Set<string>()
        const merged: Array<{ uri: vscode.Uri; relativePath: string }> = []
        for (const uri of [...extFiles, ...poscarFiles, ...contcarFiles]) {
            const key = uri.toString()
            if (seen.has(key)) continue
            seen.add(key)
            merged.push({
                uri,
                relativePath: vscode.workspace.asRelativePath(uri, false),
            })
            if (merged.length >= 50) break
        }
        merged.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
        this.workspaceFiles = merged
    }

    public getTreeItem(element: ExplorerNode): vscode.TreeItem {
        if (element.kind === 'group') {
            const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.Expanded)
            item.contextValue = `group:${element.groupId}`
            item.iconPath = new vscode.ThemeIcon(
                element.groupId === 'samples' ? 'beaker' : 'folder-library',
            )
            return item
        }

        if (element.kind === 'sample') {
            const item = new vscode.TreeItem(element.sample.name, vscode.TreeItemCollapsibleState.None)
            item.description = `${element.sample.formula} · ${element.sample.spaceGroup}`
            item.tooltip = new vscode.MarkdownString(
                `**${element.sample.name}**\n\n- 化学式: \`${element.sample.formula}\`\n- 空间群: \`${element.sample.spaceGroup}\`\n- 说明: ${element.sample.description}`,
            )
            item.contextValue = 'sample'
            item.iconPath = new vscode.ThemeIcon('symbol-structure')
            item.command = {
                command: 'unichem.openSample',
                title: '打开示例晶体',
                arguments: [element.sample.id],
            }
            return item
        }

        if (element.kind === 'file') {
            const base = path.basename(element.uri.fsPath)
            const dir = path.dirname(element.relativePath)
            const item = new vscode.TreeItem(base, vscode.TreeItemCollapsibleState.None)
            item.description = dir === '.' ? '' : dir
            item.tooltip = element.uri.fsPath
            item.resourceUri = element.uri
            item.contextValue = 'crystalFile'
            item.iconPath = new vscode.ThemeIcon('file-code')
            item.command = {
                command: 'vscode.openWith',
                title: '使用 UniChem 3D 晶体工作台打开',
                arguments: [element.uri, 'unichem.structureEditor'],
            }
            return item
        }

        const empty = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None)
        empty.contextValue = 'empty'
        return empty
    }

    public async getChildren(element?: ExplorerNode): Promise<ExplorerNode[]> {
        if (!this.loadedOnce) {
            await this.refresh()
        }

        if (!element) {
            return [
                { kind: 'group', groupId: 'samples', label: '内置经典晶体样例' },
                { kind: 'group', groupId: 'workspace', label: '工作区晶体文件' },
            ]
        }

        if (element.kind === 'group') {
            if (element.groupId === 'samples') {
                return this.samples.map((sample) => ({ kind: 'sample', sample }))
            }
            if (this.workspaceFiles.length === 0) {
                return [{ kind: 'empty', label: '当前工作区未发现 .cif / .vasp / .xyz / POSCAR' }]
            }
            return this.workspaceFiles.map((f) => ({
                kind: 'file',
                uri: f.uri,
                relativePath: f.relativePath,
            }))
        }

        return []
    }
}
