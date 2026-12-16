import type {
    DecomposeResult,
    PointerNode,
    SyncVaultResult,
} from '@uni/gateway-client'

/**
 * Pointer / Vault 对齐辅助与报告格式化（纯函数，无 vscode 依赖）
 */

/** 将 vault 相对路径归一化为 `vault://<relPath>` 别名 */
export function toVaultAlias(relPath: string): string {
    const norm = String(relPath ?? '')
        .trim()
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .replace(/\/+$/, '')
    return `vault://${norm}`
}

/**
 * 归一化用户输入的 Pointer ID 或别名：
 * - `ptr:...` 或已带协议头（`vault://`、`unimap://`、`unidataset://`、`unidoc://`、`quote://` 等）原样保留
 * - 裸相对路径自动补全为 `vault://<relPath>`
 */
export function normalizePointerInput(raw: string): string {
    const trimmed = String(raw ?? '').trim()
    if (!trimmed) return ''
    if (/^ptr:/i.test(trimmed) || /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
        return trimmed
    }
    return toVaultAlias(trimmed)
}

/** 格式化 `vault.syncPointers` 通知栏摘要 */
export function formatSyncPointersSummary(res: SyncVaultResult): string {
    const healed = res.healedRenames.length
    const removed = res.removedAliases.length
    const parts = [
        `目录 ${res.dirsSynced} 个`,
        `文件 ${res.filesSynced} 个`,
        `新增 ${res.created} / 更新 ${res.updated}`,
        `自愈重命名 ${healed} 处`,
    ]
    if (removed > 0) parts.push(`清理失效别名 ${removed} 条`)
    return `UniMap: Vault 已同步至 Pointer Kernel（${parts.join(' · ')}）`
}

/** 格式化 `vault.syncPointers` 详细日志报告（OutputChannel） */
export function formatSyncPointersReport(res: SyncVaultResult, serverUrl?: string): string {
    const lines: string[] = [
        `[${new Date().toISOString()}] Vault → Pointer Kernel 同步完成`,
        ...(serverUrl ? [`  Server: ${serverUrl}`] : []),
        `  Root Pointer: ${res.rootPointerId}`,
        `  目录数 (dirsSynced): ${res.dirsSynced}`,
        `  文件数 (filesSynced): ${res.filesSynced}`,
        `  新增节点 (created): ${res.created}`,
        `  更新节点 (updated): ${res.updated}`,
        `  自愈重命名 (healedRenames): ${res.healedRenames.length}`,
        `  清理失效别名 (removedAliases): ${res.removedAliases.length}`,
    ]
    if (res.healedRenames.length > 0) {
        lines.push('  自愈重命名明细:')
        for (const h of res.healedRenames) {
            lines.push(`    - ${h.from} → ${h.to} (${h.pointerId}, sha256:${h.contentHash.slice(0, 12)})`)
        }
    }
    if (res.removedAliases.length > 0) {
        lines.push('  已清理失效别名:')
        for (const a of res.removedAliases) {
            lines.push(`    - ${a}`)
        }
    }
    return lines.join('\n')
}

function formatTs(ts: number | undefined): string {
    if (!ts || !Number.isFinite(ts)) return '—'
    try {
        return new Date(ts).toLocaleString()
    } catch {
        return String(ts)
    }
}

function escapeCell(value: unknown): string {
    return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

function collectNodeLabels(res: DecomposeResult, out: Map<string, PointerNode>): void {
    out.set(res.root.id, res.root)
    for (const m of res.members) {
        out.set(m.node.id, m.node)
        const sub = res.children?.[m.node.id]
        if (sub) collectNodeLabels(sub, out)
    }
}

function renderDecomposeTree(res: DecomposeResult, indent: string, lines: string[], visited: Set<string>): void {
    for (const m of res.members) {
        const sub = res.children?.[m.node.id]
        const hashSuffix = m.node.contentHash ? ` · \`${m.node.contentHash.slice(0, 10)}\`` : ''
        const subCount = sub && sub.members.length > 0 ? ` _(${sub.members.length} 项子成员)_` : ''
        lines.push(`${indent}- **[${m.orderIndex}]** \`${m.node.kind}\` **${m.node.label || '(无标题)'}** — \`${m.node.id}\`${hashSuffix}${subCount}`)
        if (sub && sub.members.length > 0 && !visited.has(m.node.id)) {
            visited.add(m.node.id)
            renderDecomposeTree(sub, `${indent}  `, lines, visited)
        }
    }
}

export interface PointerInspectReportInput {
    query: string
    decomposed: DecomposeResult
    whereUsed: PointerNode[]
    ancestors?: PointerNode[]
    serverUrl?: string
}

/** 将 `pointer.decompose` 与 `pointer.whereUsed` 结果渲染为只读 Markdown 预览文档 */
export function formatPointerInspectMarkdown(input: PointerInspectReportInput): string {
    const { query, decomposed, whereUsed, ancestors = [], serverUrl } = input
    const { root, members, internalEdges } = decomposed

    const nodeMap = new Map<string, PointerNode>()
    collectNodeLabels(decomposed, nodeMap)

    const lines: string[] = [
        `# Pointer 结构与跨模态复用检视`,
        '',
        `> 查询标识：\`${query}\`${serverUrl ? ` · Gateway：\`${serverUrl}\`` : ''}`,
        '',
        '## 基本信息',
        '',
        '| 字段 | 值 |',
        '| --- | --- |',
        `| Pointer ID | \`${escapeCell(root.id)}\` |`,
        `| 节点类型 (kind) | \`${escapeCell(root.kind)}\` |`,
        `| 标签 (label) | ${escapeCell(root.label || '(无标题)')} |`,
        `| 内容指纹 (contentHash) | ${root.contentHash ? `\`${escapeCell(root.contentHash)}\`` : '—'} |`,
        `| 创建时间 | ${escapeCell(formatTs(root.createdAt))} |`,
        `| 更新时间 | ${escapeCell(formatTs(root.updatedAt))} |`,
        `| 直接子成员数 | ${members.length} |`,
        `| 内部语义边数 | ${internalEdges.length} |`,
        `| 直接复用方 (WhereUsed) | ${whereUsed.length} |`,
        '',
    ]

    const propKeys = Object.keys(root.props ?? {})
    if (propKeys.length > 0) {
        lines.push('### 节点属性 (props)', '', '```json', JSON.stringify(root.props, null, 2), '```', '')
    }

    lines.push(`## 1. 结构组成 (Decompose · ${members.length} 项直接成员)`, '')
    if (members.length === 0) {
        lines.push('_该 Pointer 当前为原子节点，或尚未展开子图成员。_', '')
    } else {
        const visited = new Set<string>([root.id])
        renderDecomposeTree(decomposed, '', lines, visited)
        lines.push('')
    }

    if (internalEdges.length > 0) {
        lines.push(`### 内部拓扑边 (${internalEdges.length})`, '')
        lines.push('| 起点 | 关系 (relType) | 终点 | 顺序 | Edge ID |')
        lines.push('| --- | --- | --- | --- | --- |')
        for (const edge of internalEdges) {
            const srcNode = nodeMap.get(edge.srcId)
            const dstNode = nodeMap.get(edge.dstId)
            const srcText = srcNode ? `${escapeCell(srcNode.label)} (\`${edge.srcId}\`)` : `\`${edge.srcId}\``
            const dstText = dstNode ? `${escapeCell(dstNode.label)} (\`${edge.dstId}\`)` : `\`${edge.dstId}\``
            lines.push(`| ${srcText} | \`${escapeCell(edge.relType)}\` | ${dstText} | ${edge.orderIndex ?? '—'} | \`${escapeCell(edge.id)}\` |`)
        }
        lines.push('')
    }

    lines.push(`## 2. 跨模态复用关系 (WhereUsed · ${whereUsed.length} 处直接引用)`, '')
    if (whereUsed.length === 0) {
        lines.push('_当前暂无上层复合节点直接复用此 Pointer。_', '')
    } else {
        lines.push('| 节点类型 (kind) | 标签 (label) | Pointer ID | 更新时间 |')
        lines.push('| --- | --- | --- | --- |')
        for (const parent of whereUsed) {
            lines.push(
                `| \`${escapeCell(parent.kind)}\` | ${escapeCell(parent.label || '(无标题)')} | \`${escapeCell(parent.id)}\` | ${escapeCell(formatTs(parent.updatedAt))} |`,
            )
        }
        lines.push('')
    }

    const directIds = new Set(whereUsed.map(n => n.id))
    const transitiveAncestors = ancestors.filter(a => !directIds.has(a.id) && a.id !== root.id)
    if (transitiveAncestors.length > 0) {
        lines.push(`### 传递祖先链 (Ancestors · 额外 ${transitiveAncestors.length} 处)`, '')
        lines.push('| 节点类型 (kind) | 标签 (label) | Pointer ID | 更新时间 |')
        lines.push('| --- | --- | --- | --- |')
        for (const anc of transitiveAncestors) {
            lines.push(
                `| \`${escapeCell(anc.kind)}\` | ${escapeCell(anc.label || '(无标题)')} | \`${escapeCell(anc.id)}\` | ${escapeCell(formatTs(anc.updatedAt))} |`,
            )
        }
        lines.push('')
    }

    lines.push(
        '## 3. 原始 JSON 快照',
        '',
        '```json',
        JSON.stringify({ query, decomposed, whereUsed, ancestors }, null, 2),
        '```',
        '',
    )

    return lines.join('\n')
}
