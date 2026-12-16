import * as vscode from 'vscode'
import { listArtifacts } from './artifactsClient'
import {
    formatPresetSummary,
    formatTemplateSummary,
    type UniAnkiPresetArtifact,
    type UniAnkiTemplateArtifact,
} from './artifactsHelpers'

/**
 * UniAnki 侧边栏视图：模板与预设（unianki.templates）
 *
 * 两个根分组：
 * - 模板 (.uat)：点击打开独立模板编辑器；右键支持打开编辑页、提取为 UniDit 标准型 (.ud)、打开源文件、删除
 * - 预设 (.uap)：点击打开独立预设编辑器；右键支持打开编辑页、打开源文件、删除
 */

export type TemplateTreeNode =
    | { kind: 'group'; group: 'uat' | 'uap'; count: number }
    | { kind: 'uat'; artifact: UniAnkiTemplateArtifact }
    | { kind: 'uap'; artifact: UniAnkiPresetArtifact }

export class TemplatesTreeView implements vscode.TreeDataProvider<TemplateTreeNode> {
    private readonly emitter = new vscode.EventEmitter<TemplateTreeNode | undefined | null>()
    public readonly onDidChangeTreeData = this.emitter.event

    private templates: UniAnkiTemplateArtifact[] = []
    private presets: UniAnkiPresetArtifact[] = []
    private loaded = false

    public refresh(): void {
        this.loaded = false
        this.emitter.fire(undefined)
    }

    public getSnapshot(): { templates: UniAnkiTemplateArtifact[]; presets: UniAnkiPresetArtifact[] } {
        return { templates: this.templates, presets: this.presets }
    }

    public getTreeItem(node: TemplateTreeNode): vscode.TreeItem {
        if (node.kind === 'group') {
            const label = node.group === 'uat' ? '模板 (.uat)' : '预设 (.uap)'
            const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.Expanded)
            item.description = String(node.count)
            item.iconPath = new vscode.ThemeIcon(node.group === 'uat' ? 'symbol-structure' : 'sliders')
            item.contextValue = node.group === 'uat' ? 'unianki.templateGroup' : 'unianki.presetGroup'
            item.tooltip = node.group === 'uat'
                ? `卡片模板 (.uat) · 共 ${node.count} 项`
                : `学习与牌组预设 (.uap) · 共 ${node.count} 项`
            return item
        }

        if (node.kind === 'uat') {
            const tpl = node.artifact
            const item = new vscode.TreeItem(tpl.name, vscode.TreeItemCollapsibleState.None)
            item.description = formatTemplateSummary(tpl)
            item.iconPath = new vscode.ThemeIcon(tpl.type === 'cloze' ? 'bracket' : 'file-code')
            item.contextValue = 'unianki.templateItem'
            const pathLine = tpl.filePath ? tpl.filePath : '内置或尚未落盘 (.uat)'
            item.tooltip = `${tpl.name}\n类型：${tpl.type === 'cloze' ? 'Cloze' : 'Basic'}\n字段：${tpl.fields.join('、')}\n路径：${pathLine}`
            item.command = {
                command: 'unianki.openTemplateStudio',
                title: '打开模板编辑页',
                arguments: [{ kind: 'uat', id: tpl.id }],
            }
            return item
        }

        const preset = node.artifact
        const item = new vscode.TreeItem(preset.name, vscode.TreeItemCollapsibleState.None)
        item.description = formatPresetSummary(preset)
        item.iconPath = new vscode.ThemeIcon('settings-gear')
        item.contextValue = 'unianki.presetItem'
        const descLine = preset.description ? `\n${preset.description}` : ''
        const tagsLine = preset.tags.length > 0 ? `\n标签：${preset.tags.join('、')}` : ''
        const pathLine = preset.filePath ? preset.filePath : '默认预设或尚未落盘 (.uap)'
        item.tooltip = `${preset.name}${descLine}\n默认模板：${preset.defaultTemplateId}\n每日新卡 ${preset.dailyNewLimit} · 每日复习 ${preset.dailyReviewLimit} · 目标保留率 ${Math.round(preset.desiredRetention * 100)}%${tagsLine}\n路径：${pathLine}`
        item.command = {
            command: 'unianki.openTemplateStudio',
            title: '打开预设编辑页',
            arguments: [{ kind: 'uap', id: preset.id }],
        }
        return item
    }

    public async getChildren(parent?: TemplateTreeNode): Promise<TemplateTreeNode[]> {
        if (!this.loaded) {
            try {
                const res = await listArtifacts()
                this.templates = res.templates
                this.presets = res.presets
            } catch {
                this.templates = []
                this.presets = []
            }
            this.loaded = true
        }

        if (!parent) {
            return [
                { kind: 'group', group: 'uat', count: this.templates.length },
                { kind: 'group', group: 'uap', count: this.presets.length },
            ]
        }

        if (parent.kind === 'group') {
            if (parent.group === 'uat') {
                return this.templates.map((artifact) => ({ kind: 'uat', artifact }))
            }
            return this.presets.map((artifact) => ({ kind: 'uap', artifact }))
        }

        return []
    }
}
