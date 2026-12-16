import type { CardsDeckSummary, LectureSummary } from '@uni/gateway-client'

/**
 * Lecture / 牌组层级树构建（纯函数，无 vscode 依赖，可被单测与 scripts/verify-html.mjs 直接校验）
 *
 * 任意 `Course::Lecture 01` / `Parent::Child` 层级无缝展开——即使祖先记录缺失，
 * 也合成虚拟分组节点并 rollup 后代计数。
 * M:N 共享卡片场景下，subtractCounts 使用非负夹紧，避免同一张卡归属多个子 Lecture 时出现负数。
 */

export interface DeckTreeNode {
    /** 真实 Lecture / 牌组为服务端 summary；虚拟分组为合成对象（id 为空串 + 后代 rollup 计数） */
    deck: CardsDeckSummary
    /** 若由 LectureSummary 构建，保留完整 Lecture 元数据（noteCount / description 等） */
    lecture?: LectureSummary
    children: DeckTreeNode[]
    /** true = 祖先记录缺失时合成的虚拟分组（无服务端记录，不可直接复习/建卡） */
    virtual: boolean
    /** 'expanded'（有子节点） / 'none'（叶子），由 DecksView 映射为 TreeItemCollapsibleState */
    collapsibleState: 'expanded' | 'none'
}

export type LectureTreeNode = DeckTreeNode

interface DeckCounts {
    newCount: number
    learningCount: number
    dueCount: number
    totalCount: number
}

const ZERO: DeckCounts = { newCount: 0, learningCount: 0, dueCount: 0, totalCount: 0 }

function addCounts(a: DeckCounts, b: DeckCounts): DeckCounts {
    return {
        newCount: a.newCount + b.newCount,
        learningCount: a.learningCount + b.learningCount,
        dueCount: a.dueCount + b.dueCount,
        totalCount: a.totalCount + b.totalCount,
    }
}

function subtractCounts(a: DeckCounts, b: DeckCounts): DeckCounts {
    return {
        newCount: Math.max(0, a.newCount - b.newCount),
        learningCount: Math.max(0, a.learningCount - b.learningCount),
        dueCount: Math.max(0, a.dueCount - b.dueCount),
        totalCount: Math.max(0, a.totalCount - b.totalCount),
    }
}

/** 向上逐段回溯，找到 name 的最近真实祖先全名（不含自身） */
function nearestRealAncestorName(byName: Map<string, CardsDeckSummary>, name: string): string | null {
    const segments = name.split('::')
    for (let i = segments.length - 1; i >= 1; i -= 1) {
        const prefix = segments.slice(0, i).join('::')
        if (byName.has(prefix)) return prefix
    }
    return null
}

/** 真实节点自有计数：summary（子树汇总）扣除其真实后代的自有计数（避免嵌套重复累计） */
function ownCountsOf(items: CardsDeckSummary[]): Map<string, DeckCounts> {
    const byName = new Map(items.map((d) => [d.name, d]))
    const own = new Map<string, DeckCounts>()
    const sorted = [...items].sort((a, b) => b.name.split('::').length - a.name.split('::').length)
    for (const item of sorted) {
        let ownCounts: DeckCounts = {
            newCount: item.newCount,
            learningCount: item.learningCount,
            dueCount: item.dueCount,
            totalCount: item.totalCount,
        }
        for (const [name, counts] of own) {
            if (!name.startsWith(`${item.name}::`)) continue
            const nearestAncestor = nearestRealAncestorName(byName, name)
            if (nearestAncestor === item.name) ownCounts = subtractCounts(ownCounts, counts)
        }
        own.set(item.name, ownCounts)
    }
    return own
}

/** 由扁平 Lecture 清单构建层级树（Lecture-First 主路径） */
export function buildLectureTree(lectures: LectureSummary[]): LectureTreeNode[] {
    const byName = new Map(lectures.map((l) => [l.name, l]))
    const tree = buildDeckTree(lectures)
    const attachLectures = (nodes: DeckTreeNode[]): void => {
        for (const node of nodes) {
            if (!node.virtual) {
                const matched = byName.get(node.deck.name)
                if (matched) node.lecture = { ...matched }
            }
            attachLectures(node.children)
        }
    }
    attachLectures(tree)
    return tree
}

/** 由扁平牌组/Lecture 清单构建层级树：缺失祖先合成虚拟分组节点（计数 rollup 后代） */
export function buildDeckTree(decks: CardsDeckSummary[]): DeckTreeNode[] {
    const own = ownCountsOf(decks)
    const nodes = new Map<string, DeckTreeNode>()

    const ensureNode = (path: string): DeckTreeNode => {
        const existing = nodes.get(path)
        if (existing) return existing
        const node: DeckTreeNode = {
            deck: virtualSummary(path, ZERO),
            children: [],
            virtual: true,
            collapsibleState: 'none',
        }
        nodes.set(path, node)
        return node
    }

    // 先注册全部真实节点（服务端 summary 已含子树 rollup）
    for (const deck of decks) {
        const node = ensureNode(deck.name)
        node.deck = { ...deck }
        node.virtual = false
    }
    // 再为每个层级路径补齐祖先虚拟节点并 rollup 计数
    for (const deck of decks) {
        const segments = deck.name.split('::')
        for (let i = 1; i < segments.length; i += 1) {
            const ancestorPath = segments.slice(0, i).join('::')
            const ancestor = ensureNode(ancestorPath)
            const deckOwn = own.get(deck.name) ?? ZERO
            if (ancestor.virtual) {
                ancestor.deck = virtualSummary(ancestorPath, addCounts(countsOf(ancestor.deck), deckOwn))
            }
        }
    }
    // 挂接父子关系（根 = 单段节点）
    const roots: DeckTreeNode[] = []
    for (const [path, node] of nodes) {
        const segments = path.split('::')
        if (segments.length === 1) {
            roots.push(node)
            continue
        }
        const parent = ensureNode(segments.slice(0, -1).join('::'))
        parent.children.push(node)
    }
    // 排序 + 展开态
    const sortNodes = (list: DeckTreeNode[]): void => {
        list.sort((a, b) => a.deck.name.localeCompare(b.deck.name, 'zh-Hans-CN'))
        for (const node of list) {
            node.collapsibleState = node.children.length > 0 ? 'expanded' : 'none'
            sortNodes(node.children)
        }
    }
    sortNodes(roots)
    return roots
}

function countsOf(deck: CardsDeckSummary): DeckCounts {
    return {
        newCount: deck.newCount,
        learningCount: deck.learningCount,
        dueCount: deck.dueCount,
        totalCount: deck.totalCount,
    }
}

function virtualSummary(name: string, counts: DeckCounts): CardsDeckSummary {
    return {
        id: '',
        name,
        dailyNewLimit: 0,
        dailyReviewLimit: 0,
        desiredRetention: 0.9,
        createdAt: 0,
        updatedAt: 0,
        ...counts,
    }
}
