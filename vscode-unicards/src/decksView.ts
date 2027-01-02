import * as vscode from 'vscode'
import { gatewayClient } from './gateway'
import { buildLectureTree, type DeckTreeNode } from './deckTree'
import type { LectureSummary } from '@uni/gateway-client'

/**
 * Lecture 侧边栏树（unianki.decks）· Lecture-First 主视图
 *
 * - 数据源：`client.cards.listLectures()`（M:N 讲义/课程单元，支持 `Course::Lecture 01` 层级）
 * - 缺失祖先自动合成虚拟分组（rollup 后代计数）
 * - 有子节点 → Expanded / 叶子 → None；真实 Lecture 单击即进入 scoped ReviewPanel
 * - 描述行仅展示非零的可行动计数 `新 N · 学 L · 复 D`（总数与配置收进 tooltip）
 */

/** 紧凑计数描述：只保留非零项，全零时为空串（避免整列 `0 · 0 · 0` 噪声） */
export function compactCounts(c: { newCount: number; learningCount: number; dueCount: number }): string {
    const parts: string[] = []
    if (c.newCount > 0) parts.push(`新 ${c.newCount}`)
    if (c.learningCount > 0) parts.push(`学 ${c.learningCount}`)
    if (c.dueCount > 0) parts.push(`复 ${c.dueCount}`)
    return parts.join(' · ')
}

export type DeckNode = DeckTreeNode

/** Lecture / 层级名校验（命令输入框 / 浏览器内新建共用）：非空 + 无空层级段 */
export function validateDeckName(value: string): string | undefined {
    const trimmed = value.trim()
    if (!trimmed) return '名称不能为空'
    if (trimmed.split('::').some((seg) => !seg.trim())) return '层级段不能为空（应为 Course::Lecture 形式，不允许 A::::B / A::）'
    return undefined
}

export const validateLectureName = validateDeckName

export class DecksView implements vscode.TreeDataProvider<DeckNode> {
    private readonly emitter = new vscode.EventEmitter<DeckNode | undefined | null>()
    public readonly onDidChangeTreeData = this.emitter.event
    private tree: DeckNode[] | null = null

    public refresh(): void {
        this.tree = null
        this.emitter.fire(undefined)
    }

    public getTreeItem(node: DeckNode): vscode.TreeItem {
        const summary = node.lecture ?? node.deck
        const label = summary.name.split('::').pop()!
        const item = new vscode.TreeItem(
            label,
            node.children.length > 0 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None,
        )
        item.description = compactCounts(summary)
        const noteCount = node.lecture?.noteCount
        const descLine = node.lecture?.description ? `\n${node.lecture.description}` : ''
        item.tooltip = node.virtual
            ? `${summary.name}（分组）\n共 ${summary.totalCount} 张 · 新 ${summary.newCount} · 学习 ${summary.learningCount} · 待复习 ${summary.dueCount}`
            : `${summary.name}${descLine}\n共 ${summary.totalCount} 张${noteCount !== undefined ? ` · 笔记 ${noteCount}` : ''} · 新 ${summary.newCount} · 学习 ${summary.learningCount} · 待复习 ${summary.dueCount}\n每日新卡 ${summary.dailyNewLimit} · 每日复习 ${summary.dailyReviewLimit} · 目标保留率 ${(summary.desiredRetention * 100).toFixed(0)}%`
        item.iconPath = new vscode.ThemeIcon(node.virtual ? 'folder' : 'book')
        item.contextValue = node.virtual ? 'unianki.deckGroup' : 'unianki.deck'
        if (!node.virtual) {
            item.command = {
                command: 'unianki.reviewDeck',
                title: '开始复习 Lecture',
                arguments: [node],
            }
        }
        return item
    }

    public async getChildren(parent?: DeckNode): Promise<DeckNode[]> {
        if (parent) return parent.children
        if (this.tree) return this.tree
        // Propagate connection failures to the view. An offline result must not
        // be cached as a successfully loaded empty library.
        const lectures = await gatewayClient().cards.listLectures()
        this.tree = buildLectureTree(lectures)
        return this.tree
    }
}

/** QuickPick 选择 Lecture（供命令面板与编辑入口复用；末尾固定提供「新建 Lecture…」入口） */
export async function pickLecture(placeHolder = '选择 Lecture'): Promise<LectureSummary | undefined> {
    let lectures: LectureSummary[]
    try {
        lectures = await gatewayClient().cards.listLectures()
    } catch (err) {
        void vscode.window.showWarningMessage(`UniAnki：无法连接 UniGateway（${(err as Error).message}）`)
        return undefined
    }
    if (lectures.length === 0) {
        const pick = await vscode.window.showInformationMessage(
            'UniAnki：还没有 Lecture',
            '导入演示牌组',
            '新建 Lecture',
        )
        if (pick === '导入演示牌组') await vscode.commands.executeCommand('unianki.seedDemo')
        else if (pick === '新建 Lecture') await vscode.commands.executeCommand('unianki.createLecture')
        return undefined
    }
    const sorted = [...lectures].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
    const CREATE_ITEM = '$(add) 新建 Lecture…'
    const picked = await vscode.window.showQuickPick(
        [
            ...sorted.map((lec) => {
                const depth = lec.name.split('::').length - 1
                return {
                    label: `${'    '.repeat(depth)}${lec.name.split('::').pop()!}`,
                    description: compactCounts(lec),
                    lecture: lec,
                }
            }),
            { label: CREATE_ITEM, description: '', lecture: undefined },
        ],
        { placeHolder, matchOnDescription: false },
    )
    if (!picked) return undefined
    if (!picked.lecture) {
        await vscode.commands.executeCommand('unianki.createLecture')
        return undefined
    }
    return picked.lecture
}

/** 兼容旧导出名 */
export const pickDeck = pickLecture
