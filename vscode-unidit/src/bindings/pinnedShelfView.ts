import type * as vscode from 'vscode'
import type {
    UniditClusterGroup,
    UniditExtractInput,
    UniditShelfItem,
    UniditShelfTier,
    UniditTargetSyntax,
} from '@uni/gateway-client'
import type { UniditBindingManager } from './manager'

function getVscode(): typeof vscode | undefined {
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return require('vscode') as typeof vscode
    } catch {
        return undefined
    }
}

export interface ShelfItemTreeNode {
    kind: 'shelf-item'
    item: UniditShelfItem
    label: string
    description: string
    tooltip: string
    icon: 'pin' | 'layers'
    contextValue: 'shelf:pinned' | 'shelf:current'
}

export interface ShelfPlaceholderTreeNode {
    kind: 'shelf-placeholder'
    tier: UniditShelfTier
    label: string
    description?: string
    contextValue: 'shelf:placeholder'
}

export interface ShelfGroupTreeNode {
    kind: 'group-pinned' | 'group-current'
    tier: UniditShelfTier
    label: string
    description: string
    icon: 'pin' | 'layers'
    contextValue: 'shelfGroup:pinned' | 'shelfGroup:current'
    children: Array<ShelfItemTreeNode | ShelfPlaceholderTreeNode>
}

export type PinnedShelfTreeNode =
    | ShelfGroupTreeNode
    | ShelfItemTreeNode
    | ShelfPlaceholderTreeNode

function buildShelfItemTooltip(item: UniditShelfItem): string {
    const lines: string[] = [
        `${item.label} [${item.tier}]`,
        `Kind: ${item.kind} (${item.scope}${item.nodeCount !== null ? `, ${item.nodeCount} nodes` : ''})`,
    ]
    if (item.docName) lines.push(`Doc: ${item.docName}`)
    if (item.relPath) lines.push(`File: ${item.relPath}`)
    if (item.previewText.trim()) {
        lines.push('', 'Preview:', item.previewText)
    }
    return lines.join('\n')
}

function baseName(p: string | null | undefined): string {
    if (!p) return ''
    const parts = p.split(/[\\/]/).filter(Boolean)
    return parts[parts.length - 1] ?? p
}

function toShelfItemNode(item: UniditShelfItem): ShelfItemTreeNode {
    const label = item.label || item.docName || baseName(item.relPath) || item.id
    const description = item.docName || item.kind || baseName(item.relPath)
    const isPinned = item.tier === 'pinned'
    return {
        kind: 'shelf-item',
        item,
        label,
        description,
        tooltip: buildShelfItemTooltip(item),
        icon: isPinned ? 'pin' : 'layers',
        contextValue: isPinned ? 'shelf:pinned' : 'shelf:current',
    }
}

/**
 * Pure helper (unit-testable without VSCode runtime) that constructs the two-tier
 * Long-Term Sidecar Cache tree model:
 * 1. Pinned (long-term)
 * 2. Session (current staging)
 */
export function buildPinnedShelfNodes(
    pinnedItems: readonly UniditShelfItem[],
    currentItems: readonly UniditShelfItem[],
    online: boolean,
): ShelfGroupTreeNode[] {
    const pinnedChildren: Array<ShelfItemTreeNode | ShelfPlaceholderTreeNode> =
        pinnedItems.length > 0
            ? pinnedItems.map(toShelfItemNode)
            : [
                  {
                      kind: 'shelf-placeholder',
                      tier: 'pinned',
                      label: online ? 'No pinned items' : 'Refresh to reconnect',
                      contextValue: 'shelf:placeholder',
                  },
              ]

    const currentChildren: Array<ShelfItemTreeNode | ShelfPlaceholderTreeNode> =
        currentItems.length > 0
            ? currentItems.map(toShelfItemNode)
            : [
                  {
                      kind: 'shelf-placeholder',
                      tier: 'current',
                      label: online ? 'Nothing staged' : 'Refresh to reconnect',
                      contextValue: 'shelf:placeholder',
                  },
              ]

    return [
        {
            kind: 'group-pinned',
            tier: 'pinned',
            label: 'Pinned',
            description: online ? `${pinnedItems.length}` : 'offline',
            icon: 'pin',
            contextValue: 'shelfGroup:pinned',
            children: pinnedChildren,
        },
        {
            kind: 'group-current',
            tier: 'current',
            label: 'Session',
            description: online ? `${currentItems.length}` : 'offline',
            icon: 'layers',
            contextValue: 'shelfGroup:current',
            children: currentChildren,
        },
    ]
}

/**
 * Resolve `UniditExtractInput` from a cached `UniditShelfItem`, preferring explicit
 * `pointerId`, then `relPath` (+ optional `nodeId`/meta range), and falling back to
 * cluster lookup or `unidit://um/<docId>#<nodeId>` alias when only `docId`+`nodeId` exist.
 */
export function buildExtractInputFromShelfItem(
    item: UniditShelfItem,
    targetSyntax?: UniditTargetSyntax,
    clusters: readonly UniditClusterGroup[] = [],
): UniditExtractInput {
    const input: UniditExtractInput = {}
    if (targetSyntax) {
        input.targetSyntax = targetSyntax
    }

    if (item.pointerId) {
        input.pointerId = item.pointerId
    } else if (item.relPath) {
        input.vaultRelPath = item.relPath
        if (item.nodeId) {
            input.nodeId = item.nodeId
        }
    } else if (item.docId && item.nodeId) {
        let resolvedRelPath: string | undefined
        for (const cluster of clusters) {
            const match = cluster.members.find(m => m.docId === item.docId && m.relPath)
            if (match) {
                resolvedRelPath = match.relPath
                break
            }
        }
        if (resolvedRelPath) {
            input.vaultRelPath = resolvedRelPath
            input.nodeId = item.nodeId
        } else {
            input.idOrAlias = `unidit://um/${item.docId}#${item.nodeId}`
            input.nodeId = item.nodeId
        }
    } else if (item.docId) {
        let resolvedRelPath: string | undefined
        for (const cluster of clusters) {
            const match = cluster.members.find(m => m.docId === item.docId && m.relPath)
            if (match) {
                resolvedRelPath = match.relPath
                break
            }
        }
        if (resolvedRelPath) {
            input.vaultRelPath = resolvedRelPath
        } else {
            input.idOrAlias = `unidit://um/${item.docId}`
        }
    }

    const meta = item.meta ?? {}
    if (typeof meta.symbol === 'string' && meta.symbol.trim()) {
        input.symbol = meta.symbol.trim()
    }
    if (typeof meta.heading === 'string' && meta.heading.trim()) {
        input.heading = meta.heading.trim()
    }
    if (typeof meta.startLine === 'number' && Number.isFinite(meta.startLine)) {
        input.startLine = meta.startLine
    }
    if (typeof meta.endLine === 'number' && Number.isFinite(meta.endLine)) {
        input.endLine = meta.endLine
    }

    return input
}

export class UniditPinnedShelfTreeProvider
    implements vscode.TreeDataProvider<PinnedShelfTreeNode>, vscode.Disposable
{
    private readonly changeEmitter: vscode.EventEmitter<PinnedShelfTreeNode | undefined | void>
    public readonly onDidChangeTreeData: vscode.Event<PinnedShelfTreeNode | undefined | void>
    private readonly sub: vscode.Disposable

    constructor(private readonly manager: UniditBindingManager) {
        const vs = getVscode()
        if (!vs) {
            throw new Error('UniditPinnedShelfTreeProvider requires VSCode runtime')
        }
        this.changeEmitter = new vs.EventEmitter<PinnedShelfTreeNode | undefined | void>()
        this.onDidChangeTreeData = this.changeEmitter.event
        this.sub = this.manager.onDidChangeBindings(() => {
            this.refresh()
        })
    }

    public refresh(): void {
        this.changeEmitter.fire()
    }

    public getTreeItem(element: PinnedShelfTreeNode): vscode.TreeItem {
        const vs = getVscode()!
        if (element.kind === 'group-pinned' || element.kind === 'group-current') {
            const item = new vs.TreeItem(element.label, vs.TreeItemCollapsibleState.Expanded)
            item.description = element.description
            item.iconPath = new vs.ThemeIcon(element.icon)
            item.contextValue = element.contextValue
            return item
        }

        if (element.kind === 'shelf-item') {
            const item = new vs.TreeItem(element.label, vs.TreeItemCollapsibleState.None)
            item.description = element.description
            item.tooltip = element.tooltip
            item.iconPath = new vs.ThemeIcon(element.icon)
            item.contextValue = element.contextValue
            item.command = {
                command: 'unidit.bindShelfItem',
                title: 'Bind into Active Editor',
                arguments: [element],
            }
            return item
        }

        const placeholder = new vs.TreeItem(element.label, vs.TreeItemCollapsibleState.None)
        placeholder.description = element.description
        placeholder.contextValue = element.contextValue
        return placeholder
    }

    public getChildren(element?: PinnedShelfTreeNode): PinnedShelfTreeNode[] {
        if (!element) {
            return buildPinnedShelfNodes(
                this.manager.getPinnedShelfItems(),
                this.manager.getCurrentShelfItems(),
                this.manager.isOnline(),
            )
        }
        if (element.kind === 'group-pinned' || element.kind === 'group-current') {
            return element.children
        }
        return []
    }

    public dispose(): void {
        this.sub.dispose()
        this.changeEmitter.dispose()
    }
}
