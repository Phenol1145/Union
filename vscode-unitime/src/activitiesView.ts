import * as vscode from 'vscode'
import { formatDuration } from './helpers'
import type { ActivityTreeNode, TimeActivity } from './types'

export class ActivityTreeItem extends vscode.TreeItem {
    public readonly node: ActivityTreeNode
    public readonly isDefaultChild: boolean

    constructor(node: ActivityTreeNode, parentDefaultChildId: string | null) {
        const hasChildren = Array.isArray(node.children) && node.children.length > 0
        super(
            node.name,
            hasChildren
                ? vscode.TreeItemCollapsibleState.Expanded
                : vscode.TreeItemCollapsibleState.None,
        )
        this.id = node.id
        this.node = node
        this.isDefaultChild = Boolean(
            node.parentId && (node.isDefaultBucket || parentDefaultChildId === node.id),
        )

        const todayStr = formatDuration(node.todaySec)
        const totalStr = formatDuration(node.totalSec)
        const defaultTag = this.isDefaultChild ? '(默认) ' : ''
        this.description = `${defaultTag}今日 ${todayStr} · 总 ${totalStr}`

        if (!node.parentId) {
            this.contextValue = 'activity:root'
        } else if (this.isDefaultChild) {
            this.contextValue = 'activity:defaultChild'
        } else {
            this.contextValue = 'activity:child'
        }

        if (this.isDefaultChild) {
            this.iconPath = new vscode.ThemeIcon('pin')
        } else if (hasChildren) {
            this.iconPath = new vscode.ThemeIcon('folder')
        } else {
            this.iconPath = new vscode.ThemeIcon('circle-outline')
        }

        const tooltipLines = [
            node.name + (this.isDefaultChild ? ' (默认落点)' : ''),
            `今日累计: ${todayStr}（自身 ${formatDuration(node.ownTodaySec)}）`,
            `历史总计: ${totalStr}（自身 ${formatDuration(node.ownTotalSec)}）`,
            `记录次数: ${node.sessionCount}`,
        ]
        if (node.filePath) {
            tooltipLines.push(`源文件: ${node.filePath}`)
        } else if (!node.parentId) {
            tooltipLines.push(`源文件: UniTime/issues/${node.id}.uti`)
        }
        if (node.description) {
            tooltipLines.push('', node.description)
        }
        this.tooltip = tooltipLines.join('\n')
    }
}

export class ActivitiesTreeProvider implements vscode.TreeDataProvider<ActivityTreeItem> {
    private readonly _onDidChangeTreeData = new vscode.EventEmitter<ActivityTreeItem | undefined | void>()
    public readonly onDidChangeTreeData = this._onDidChangeTreeData.event

    private tree: ActivityTreeNode[] = []
    private flat: TimeActivity[] = []
    private defaultChildByParent = new Map<string, string | null>()

    public updateData(tree: ActivityTreeNode[], flat: TimeActivity[]): void {
        this.tree = Array.isArray(tree) ? tree : []
        this.flat = Array.isArray(flat) ? flat : []
        this.defaultChildByParent.clear()
        for (const item of this.flat) {
            if (item && item.id) {
                this.defaultChildByParent.set(item.id, item.defaultChildId ?? null)
            }
        }
        this._onDidChangeTreeData.fire()
    }

    public getTree(): ActivityTreeNode[] {
        return this.tree
    }

    public getFlat(): TimeActivity[] {
        return this.flat
    }

    public getTreeItem(element: ActivityTreeItem): vscode.TreeItem {
        return element
    }

    public getChildren(element?: ActivityTreeItem): ActivityTreeItem[] {
        if (!element) {
            return this.tree.map((node) => new ActivityTreeItem(node, null))
        }
        const parentDefaultId =
            element.node.defaultChildId ?? this.defaultChildByParent.get(element.node.id) ?? null
        const children = Array.isArray(element.node.children) ? element.node.children : []
        return children.map((child) => new ActivityTreeItem(child, parentDefaultId))
    }

    public dispose(): void {
        this._onDidChangeTreeData.dispose()
    }
}
