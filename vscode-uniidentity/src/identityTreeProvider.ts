import * as vscode from 'vscode'
import { type IdentityFragment, type IdentityRecord } from './identityStore'

export type IdentityTreeNode =
  | { kind: 'identity'; record: IdentityRecord }
  | { kind: 'fragment'; record: IdentityRecord; fragment: IdentityFragment }

export class IdentityTreeProvider implements vscode.TreeDataProvider<IdentityTreeNode> {
  private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<
    IdentityTreeNode | undefined | void
  >()
  public readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event

  private identities: IdentityRecord[] = []

  public setIdentities(identities: IdentityRecord[]): void {
    this.identities = identities
    this.onDidChangeTreeDataEmitter.fire()
  }

  public getIdentities(): IdentityRecord[] {
    return this.identities
  }

  public getTreeItem(element: IdentityTreeNode): vscode.TreeItem {
    if (element.kind === 'identity') {
      const enabledCount = element.record.files.filter((f) => f.enabled).length
      const item = new vscode.TreeItem(
        element.record.meta.name,
        vscode.TreeItemCollapsibleState.Expanded,
      )
      item.id = `identity:${element.record.dir}`
      item.description = `${enabledCount}/${element.record.files.length} active · ${element.record.sourceLabel}`
      item.tooltip = new vscode.MarkdownString(
        `**${element.record.meta.name}** (\`${element.record.meta.id}\`)\n\n` +
          (element.record.meta.description ? `${element.record.meta.description}\n\n` : '') +
          `Path: \`${element.record.dir}\``,
      )
      item.iconPath = new vscode.ThemeIcon('person')
      item.contextValue = 'uniidentity.identity'
      return item
    }

    const frag = element.fragment
    const item = new vscode.TreeItem(frag.filename, vscode.TreeItemCollapsibleState.None)
    item.id = `fragment:${frag.absPath}`
    item.description = frag.enabled ? `${frag.charCount} chars` : 'disabled'
    item.tooltip = `${frag.absPath} (${frag.enabled ? 'enabled' : 'disabled'})`
    item.iconPath = new vscode.ThemeIcon(frag.enabled ? 'markdown' : 'eye-closed')
    item.contextValue = 'uniidentity.fragment'
    item.command = {
      command: 'vscode.open',
      title: 'Open Fragment',
      arguments: [vscode.Uri.file(frag.absPath)],
    }
    return item
  }

  public getChildren(element?: IdentityTreeNode): IdentityTreeNode[] {
    if (!element) {
      return this.identities.map((record) => ({ kind: 'identity', record }))
    }
    if (element.kind === 'identity') {
      return element.record.files.map((fragment) => ({
        kind: 'fragment',
        record: element.record,
        fragment,
      }))
    }
    return []
  }

  public dispose(): void {
    this.onDidChangeTreeDataEmitter.dispose()
  }
}
