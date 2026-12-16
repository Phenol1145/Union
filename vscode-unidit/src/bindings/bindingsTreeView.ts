import * as vscode from 'vscode'
import type {
    UniditBindingRecord,
    UniditClusterGroup,
    UniditClusterMember,
} from '@uni/gateway-client'
import type { UniditBindingManager } from './manager'

export type GroupTreeNode =
    | { kind: 'group-bindings' }
    | { kind: 'group-clusters' }

export interface BindingTreeNode {
    kind: 'binding'
    binding: UniditBindingRecord
}

export interface ClusterTreeNode {
    kind: 'cluster'
    cluster: UniditClusterGroup
}

export interface ClusterMemberTreeNode {
    kind: 'cluster-member'
    cluster: UniditClusterGroup
    member: UniditClusterMember
}

export interface PlaceholderTreeNode {
    kind: 'placeholder'
    label: string
    description?: string
}

export type UniditTreeNode =
    | GroupTreeNode
    | BindingTreeNode
    | ClusterTreeNode
    | ClusterMemberTreeNode
    | PlaceholderTreeNode

function bindingIconFor(binding: UniditBindingRecord): vscode.ThemeIcon {
    if (binding.status === 'pinned' || binding.policy === 'pinned') {
        return new vscode.ThemeIcon('pin')
    }
    if (binding.status === 'stale' || binding.status === 'conflict') {
        return new vscode.ThemeIcon('warning')
    }
    return new vscode.ThemeIcon('link')
}

function baseName(p: string | null | undefined): string {
    if (!p) return ''
    const parts = p.split(/[\\/]/).filter(Boolean)
    return parts[parts.length - 1] ?? p
}

function bindingContextValue(binding: UniditBindingRecord): string {
    if (binding.status === 'pinned' || binding.policy === 'pinned') {
        return 'binding:pinned'
    }
    if (binding.policy === 'two-way-lens') {
        return 'binding:two-way-lens'
    }
    return 'binding:one-way'
}

export class UniditBindingsTreeProvider
    implements vscode.TreeDataProvider<UniditTreeNode>, vscode.Disposable
{
    private readonly changeEmitter = new vscode.EventEmitter<UniditTreeNode | undefined | void>()
    public readonly onDidChangeTreeData = this.changeEmitter.event
    private readonly sub: vscode.Disposable

    constructor(private readonly manager: UniditBindingManager) {
        this.sub = this.manager.onDidChangeBindings(() => {
            this.refresh()
        })
    }

    public refresh(): void {
        this.changeEmitter.fire()
    }

    public getTreeItem(element: UniditTreeNode): vscode.TreeItem {
        if (element.kind === 'group-bindings') {
            const count = this.manager.getAllBindings().length
            const item = new vscode.TreeItem(
                'Bindings',
                vscode.TreeItemCollapsibleState.Expanded,
            )
            item.description = this.manager.isOnline() ? `${count}` : 'offline'
            item.iconPath = new vscode.ThemeIcon('link')
            item.contextValue = 'group-bindings'
            return item
        }

        if (element.kind === 'group-clusters') {
            const count = this.manager.getClusters().length
            const item = new vscode.TreeItem(
                'Clusters',
                vscode.TreeItemCollapsibleState.Expanded,
            )
            item.description = this.manager.isOnline() ? `${count}` : 'offline'
            item.iconPath = new vscode.ThemeIcon('git-merge')
            item.contextValue = 'group-clusters'
            return item
        }

        if (element.kind === 'binding') {
            const b = element.binding
            const label = baseName(b.dstRelPath) || 'binding'
            const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None)
            // Only surface non-default state inline; full detail lives in the tooltip.
            item.description = b.status === 'clean' ? undefined : b.status
            item.iconPath = bindingIconFor(b)
            item.contextValue = bindingContextValue(b)
            item.tooltip = [
                `${b.dstRelPath ?? '(unknown)'} (${b.dstSyntax})`,
                `${b.projection} · ${b.policy} · ${b.status}`,
                `Anchor: ${b.anchorMode} (${b.anchorSpec.kind})`,
            ].join('\n')
            item.command = {
                command: 'unidit.openBinding',
                title: 'Open Binding Target',
                arguments: [b.id],
            }
            return item
        }

        if (element.kind === 'cluster') {
            const c = element.cluster
            const author = c.members.find(m => !m.isRef) ?? c.members[0]
            const label = author ? `${author.docName}: ${author.text || c.rootKey}` : c.rootKey
            const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.Collapsed)
            item.description = `${c.size}`
            item.iconPath = new vscode.ThemeIcon('git-merge')
            item.contextValue = 'unimapCluster'
            item.tooltip = `${label}\n${c.size} members · use inline Propagate to sync`
            return item
        }

        if (element.kind === 'cluster-member') {
            const m = element.member
            const item = new vscode.TreeItem(
                m.docName || m.relPath,
                vscode.TreeItemCollapsibleState.None,
            )
            item.description = m.isRef ? 'ref' : undefined
            item.iconPath = new vscode.ThemeIcon(m.isRef ? 'references' : 'symbol-class')
            item.contextValue = 'clusterMember'
            item.tooltip = [m.docName, m.relPath, m.text].filter(Boolean).join('\n')
            return item
        }

        if (element.kind === 'placeholder') {
            const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None)
            item.description = element.description
            item.contextValue = 'placeholder'
            return item
        }

        const _exhaustive: never = element
        return new vscode.TreeItem(String(_exhaustive), vscode.TreeItemCollapsibleState.None)
    }

    public getChildren(element?: UniditTreeNode): UniditTreeNode[] {
        if (!element) {
            return [{ kind: 'group-bindings' }, { kind: 'group-clusters' }]
        }

        if (element.kind === 'group-bindings') {
            const bindings = this.manager.getAllBindings()
            if (bindings.length === 0) {
                return [
                    {
                        kind: 'placeholder',
                        label: this.manager.isOnline()
                            ? 'No bindings'
                            : 'Offline - refresh to reconnect',
                    },
                ]
            }
            return bindings.map(binding => ({ kind: 'binding', binding }))
        }

        if (element.kind === 'group-clusters') {
            const clusters = this.manager.getClusters()
            if (clusters.length === 0) {
                return [
                    {
                        kind: 'placeholder',
                        label: this.manager.isOnline()
                            ? 'No clusters'
                            : 'Offline - refresh to reconnect',
                    },
                ]
            }
            return clusters.map(cluster => ({ kind: 'cluster', cluster }))
        }

        if (element.kind === 'cluster') {
            return element.cluster.members.map(member => ({
                kind: 'cluster-member',
                cluster: element.cluster,
                member,
            }))
        }

        return []
    }

    public dispose(): void {
        this.sub.dispose()
        this.changeEmitter.dispose()
    }
}
