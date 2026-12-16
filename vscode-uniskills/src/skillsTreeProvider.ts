import * as vscode from 'vscode'
import { type SkillRecord } from './skillsStore'

export class SkillsTreeProvider implements vscode.TreeDataProvider<SkillRecord> {
  private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<
    SkillRecord | undefined | void
  >()
  public readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event

  private skills: SkillRecord[] = []

  public setSkills(skills: SkillRecord[]): void {
    this.skills = skills
    this.onDidChangeTreeDataEmitter.fire()
  }

  public getSkills(): SkillRecord[] {
    return this.skills
  }

  public getTreeItem(skill: SkillRecord): vscode.TreeItem {
    const item = new vscode.TreeItem(skill.name, vscode.TreeItemCollapsibleState.None)
    item.id = `skill:${skill.skillFile}`
    item.description = skill.sourceLabel
    item.tooltip = new vscode.MarkdownString(
      `**${skill.name}** \`[${skill.sourceLabel}]\`\n\n` +
        (skill.description ? `${skill.description}\n\n` : '') +
        `File: \`${skill.skillFile}\``,
    )
    item.iconPath = new vscode.ThemeIcon('book')
    item.contextValue = 'uniskills.skill'
    item.command = {
      command: 'vscode.open',
      title: 'Open SKILL.md',
      arguments: [vscode.Uri.file(skill.skillFile)],
    }
    return item
  }

  public getChildren(element?: SkillRecord): SkillRecord[] {
    if (element) return []
    return this.skills
  }

  public dispose(): void {
    this.onDidChangeTreeDataEmitter.dispose()
  }
}
