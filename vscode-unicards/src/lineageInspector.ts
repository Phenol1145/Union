import * as vscode from 'vscode'
import type { CardsCardRow, PointerEdge, PointerNode } from '@uni/gateway-client'
import { gatewayClient, gatewayErrorMessage } from './gateway'

/**
 * UniAnki Phase 5 跨模态血缘溯源检视器（Pointer Lineage）
 *
 * 经 UniEngine Gateway Pointer Kernel 查询卡片笔记的：
 * 1. `pointer.resolvePointer` — 解析 `unianki://note/<id>`（兼容 `unicard://note/<id>`）或 `ptr:...` 节点本体
 * 2. `pointer.whereUsed` — 反查归属牌组（`card.deck` via `compose`）及上层复用结构
 * 3. `pointer.cypher` — 遍历 `DERIVED_FROM` 跨模态血缘边（源摘录 / 论文 / 导图 / 文档节点）
 *
 * 结果同步展示于只读 Markdown 预览文档与专用 OutputChannel。
 */

export interface LineageInspectTarget {
    noteId?: string
    idOrAlias?: string
    sourcePointer?: string
}

interface DerivedRow {
    src?: PointerNode
    r?: PointerEdge
}

let outputChannel: vscode.OutputChannel | null = null

function lineageChannel(): vscode.OutputChannel {
    if (!outputChannel) {
        outputChannel = vscode.window.createOutputChannel('UniAnki Pointer Lineage')
    }
    return outputChannel
}

export function disposeLineageOutput(): void {
    outputChannel?.dispose()
    outputChannel = null
}

/** 规范化用户输入为 Pointer ID 或 `unianki://note/<id>` 别名 */
export function normalizeCardPointerQuery(raw: string): string {
    const trimmed = raw.trim()
    if (!trimmed) return ''
    if (trimmed.startsWith('ptr:') || /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
        return trimmed
    }
    return `unianki://note/${trimmed}`
}

function stripHtmlPreview(html: string, maxLen = 48): string {
    const plain = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    if (!plain) return '（无正面预览）'
    return plain.length > maxLen ? `${plain.slice(0, maxLen)}…` : plain
}

function formatTs(ts: unknown): string {
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '—'
    try {
        return new Date(ts).toLocaleString()
    } catch {
        return String(ts)
    }
}

function truncateText(text: string, maxLen = 180): string {
    const clean = text.replace(/\s+/g, ' ').trim()
    return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean
}

/** 交互式选择含 sourcePointer 或近期笔记，或手动输入 `unicard://note/<id>` */
async function promptTargetNote(): Promise<LineageInspectTarget | null> {
    const client = gatewayClient()
    let rows: CardsCardRow[] = []
    try {
        rows = await client.cards.listCards({ limit: 200 })
    } catch {
        // 列表拉取失败时退化为手动输入 Pointer URI
    }

    // 按 noteId 去重，含 sourcePointer 的笔记排在最前，其余按更新时间倒序
    const byNote = new Map<string, CardsCardRow>()
    for (const row of rows) {
        const prev = byNote.get(row.note.id)
        if (!prev || (row.note.sourcePointer && !prev.note.sourcePointer)) {
            byNote.set(row.note.id, row)
        }
    }
    const notes = Array.from(byNote.values()).sort((a, b) => {
        const aHas = a.note.sourcePointer ? 1 : 0
        const bHas = b.note.sourcePointer ? 1 : 0
        if (aHas !== bHas) return bHas - aHas
        return (b.note.updatedAt ?? 0) - (a.note.updatedAt ?? 0)
    })

    if (notes.length > 0) {
        type NotePick = vscode.QuickPickItem & { manual?: boolean; target?: LineageInspectTarget }
        const items: NotePick[] = [
            {
                label: '$(edit) 手动输入 Note ID 或 Pointer URI (unianki://note/<id>)…',
                description: '支持 unianki://note/<id>、unicard://note/<id> 或 ptr:…',
                manual: true,
            },
            ...notes.slice(0, 60).map((row): NotePick => {
                const hasSrc = Boolean(row.note.sourcePointer)
                return {
                    label: `${hasSrc ? '$(link) ' : '$(note) '}${stripHtmlPreview(row.frontPreview)}`,
                    description: `${row.deckName} · unianki://note/${row.note.id}`,
                    detail: hasSrc
                        ? `sourcePointer: ${row.note.sourcePointer}`
                        : `标签: ${row.note.tags.length > 0 ? row.note.tags.join(', ') : '无'} · 未绑定 sourcePointer`,
                    target: {
                        noteId: row.note.id,
                        idOrAlias: `unianki://note/${row.note.id}`,
                        sourcePointer: row.note.sourcePointer,
                    },
                }
            }),
        ]

        const picked = await vscode.window.showQuickPick(items, {
            title: 'UniAnki: 选择要溯源的记忆卡笔记 (Pointer Lineage)',
            placeHolder: '含 sourcePointer 的笔记优先列出；也可选择第一项手动输入 unianki://note/<id>',
            matchOnDescription: true,
            matchOnDetail: true,
        })
        if (!picked) return null
        if (!picked.manual && picked.target) return picked.target
    }

    const input = await vscode.window.showInputBox({
        title: 'UniAnki: 输入记忆卡 Pointer URI 或 Note ID',
        prompt: '输入 unianki://note/<noteId>（兼容 unicard://note/<noteId>）、裸 noteId 或 ptr:<ulid>',
        placeHolder: 'unianki://note/note_xxx',
        validateInput: val => (val.trim() ? undefined : '请输入有效的 Note ID 或 Pointer URI'),
    })
    if (!input) return null
    const trimmed = input.trim()
    const extractedNoteId = trimmed.startsWith('unianki://note/')
        ? trimmed.slice('unianki://note/'.length)
        : trimmed.startsWith('unicard://note/')
            ? trimmed.slice('unicard://note/'.length)
            : undefined
    return {
        noteId: extractedNoteId,
        idOrAlias: normalizeCardPointerQuery(trimmed),
    }
}

/** 构造只读 Markdown 血缘报告 */
function buildLineageReport(params: {
    query: string
    serverUrl: string
    noteNode: PointerNode | null
    whereUsed: PointerNode[]
    derivedEdges: Array<{ src: PointerNode; edge?: PointerEdge; srcContainers: PointerNode[] }>
    fallbackSourcePointer?: string
    fallbackSourceNode?: PointerNode | null
    warnings: string[]
}): string {
    const {
        query,
        serverUrl,
        noteNode,
        whereUsed,
        derivedEdges,
        fallbackSourcePointer,
        fallbackSourceNode,
        warnings,
    } = params

    const lines: string[] = [
        '# UniAnki 跨模态血缘溯源报告 (Pointer Lineage)',
        '',
        `- **查询目标**: \`${query}\``,
        `- **UniEngine Server**: \`${serverUrl}\``,
        `- **生成时间**: ${new Date().toLocaleString()}`,
        '',
    ]

    if (warnings.length > 0) {
        lines.push('## 提示与诊断', '')
        for (const w of warnings) lines.push(`- ${w}`)
        lines.push('')
    }

    lines.push('## 1. 卡片笔记 Pointer 节点 (`pointer.resolvePointer`)', '')
    if (!noteNode) {
        lines.push('> 未在 Pointer Kernel 中解析到该节点。请确认笔记已通过 Phase 5 `cards.upsertNote` 落库，或检查 URI 是否正确。', '')
    } else {
        const props = noteNode.props ?? {}
        const tags = Array.isArray(props.tags) ? (props.tags as unknown[]).map(String) : []
        const srcPtr = typeof props.sourcePointer === 'string' && props.sourcePointer ? props.sourcePointer : fallbackSourcePointer
        lines.push(
            `| 字段 | 值 |`,
            `| --- | --- |`,
            `| Pointer ID | \`${noteNode.id}\` |`,
            `| Kind | \`${noteNode.kind}\` |`,
            `| Label | ${noteNode.label || '（无标题）'} |`,
            `| Note ID | \`${String(props.noteId ?? '—')}\` |`,
            `| Deck ID | \`${String(props.deckId ?? '—')}\` |`,
            `| Model | \`${String(props.modelId ?? '—')}\` |`,
            `| Tags | ${tags.length > 0 ? tags.map(t => `\`#${t}\``).join(' ') : '—'} |`,
            `| sourcePointer | ${srcPtr ? `\`${srcPtr}\`` : '（未设置）'} |`,
            `| Content Hash | \`${noteNode.contentHash ?? '—'}\` |`,
            `| Updated At | ${formatTs(noteNode.updatedAt)} |`,
            '',
        )

        if (props.fields && typeof props.fields === 'object') {
            lines.push('### 笔记字段快照', '')
            for (const [k, v] of Object.entries(props.fields as Record<string, unknown>)) {
                lines.push(`- **${k}**: ${truncateText(String(v ?? ''), 240)}`)
            }
            lines.push('')
        }
    }

    lines.push('## 2. 归属牌组与上层复合容器 (`pointer.whereUsed`)', '')
    if (whereUsed.length === 0) {
        lines.push('> 暂未查到上层 `CONTAINS` 归属容器（如 `card.deck`）。', '')
    } else {
        for (const parent of whereUsed) {
            const deckId = typeof parent.props?.deckId === 'string' ? parent.props.deckId : undefined
            const aliasHint = deckId ? ` (\`unianki://deck/${deckId}\`)` : ''
            lines.push(`- **[${parent.kind}]** ${parent.label}${aliasHint}`)
            lines.push(`  - Pointer ID: \`${parent.id}\``)
            if (parent.props && Object.keys(parent.props).length > 0) {
                const summary = Object.entries(parent.props)
                    .filter(([k]) => ['deckId', 'name', 'dailyNewLimit', 'dailyReviewLimit', 'desiredRetention'].includes(k))
                    .map(([k, v]) => `${k}=${String(v)}`)
                    .join(', ')
                if (summary) lines.push(`  - 元数据: ${summary}`)
            }
        }
        lines.push('')
    }

    lines.push('## 3. 源摘录与跨模态血缘 (`DERIVED_FROM` via `pointer.cypher`)', '')
    if (derivedEdges.length === 0) {
        if (fallbackSourceNode) {
            lines.push(
                '> 当前节点上未查到显式 `DERIVED_FROM` 边，但通过 `sourcePointer` 直接解析到源节点：',
                '',
                `- **[${fallbackSourceNode.kind}]** ${fallbackSourceNode.label}`,
                `  - Pointer ID: \`${fallbackSourceNode.id}\``,
                `  - sourcePointer: \`${fallbackSourcePointer ?? '—'}\``,
                '',
            )
        } else if (fallbackSourcePointer) {
            lines.push(
                `> 未查到 \`DERIVED_FROM\` 血缘边。笔记记录的原始 \`sourcePointer\` 为 \`${fallbackSourcePointer}\`（可能为本地相对路径或尚未在 Pointer Kernel 注册的外部标识）。`,
                '',
            )
        } else {
            lines.push('> 该记忆卡暂无 `DERIVED_FROM` 跨模态血缘边（未绑定可解析的 `sourcePointer`）。', '')
        }
    } else {
        for (const item of derivedEdges) {
            const { src, edge, srcContainers } = item
            const sp = src.props ?? {}
            lines.push(`### 源节点: [${src.kind}] ${src.label}`)
            lines.push('')
            lines.push(`- **Pointer ID**: \`${src.id}\``)
            lines.push(`- **关系类型**: \`${edge?.relType ?? 'DERIVED_FROM'}\``)
            if (edge?.props && typeof edge.props.sourcePointer === 'string') {
                lines.push(`- **绑定 sourcePointer**: \`${edge.props.sourcePointer}\``)
            }
            if (typeof sp.quoteText === 'string' && sp.quoteText) {
                lines.push(`- **摘录原文**: > ${truncateText(sp.quoteText, 300)}`)
            }
            if (typeof sp.paperTitle === 'string' && sp.paperTitle) {
                lines.push(`- **所属文献**: ${sp.paperTitle}${sp.page ? ` (p. ${String(sp.page)})` : ''}`)
            }
            if (typeof sp.citeKey === 'string' && sp.citeKey) {
                lines.push(`- **CiteKey**: \`${sp.citeKey}\``)
            }
            if (typeof sp.filePath === 'string' && sp.filePath) {
                lines.push(`- **源路径**: \`${sp.filePath}\``)
            }
            if (typeof sp.note === 'string' && sp.note) {
                lines.push(`- **批注**: ${truncateText(sp.note, 200)}`)
            }
            if (srcContainers.length > 0) {
                lines.push('- **源节点归属上层结构 (`whereUsed`)**:')
                for (const c of srcContainers) {
                    lines.push(`  - [${c.kind}] ${c.label} (\`${c.id}\`)`)
                }
            }
            lines.push('')
        }
    }

    return lines.join('\n')
}

/**
 * 查看卡片跨模态血缘溯源（Pointer Lineage）
 *
 * 可由命令面板直接触发，也可由 ReviewPanel / BrowserPanel 点击来源指针复用。
 */
export async function inspectCardLineage(arg?: string | LineageInspectTarget): Promise<void> {
    let target: LineageInspectTarget | null = null
    if (typeof arg === 'string' && arg.trim()) {
        target = { idOrAlias: normalizeCardPointerQuery(arg) }
    } else if (arg && typeof arg === 'object' && (arg.idOrAlias || arg.noteId || arg.sourcePointer)) {
        const raw = arg.idOrAlias ?? (arg.noteId ? `unianki://note/${arg.noteId}` : arg.sourcePointer ?? '')
        target = {
            noteId: arg.noteId,
            idOrAlias: normalizeCardPointerQuery(raw),
            sourcePointer: arg.sourcePointer,
        }
    } else {
        target = await promptTargetNote()
    }

    if (!target || !target.idOrAlias) return

    const client = gatewayClient()
    const query = target.idOrAlias
    const warnings: string[] = []

    let noteNode: PointerNode | null = null
    try {
        noteNode = await client.pointer.resolvePointer({ idOrAlias: query })
        if (!noteNode && target.noteId && query !== target.noteId) {
            noteNode = await client.pointer.resolvePointer({ idOrAlias: target.noteId })
        }
    } catch (err) {
        const msg = gatewayErrorMessage(err)
        warnings.push(`pointer.resolvePointer 失败：${msg}`)
        void vscode.window.showWarningMessage(`UniAnki 血缘溯源失败：${msg}`)
    }

    const effectiveId = noteNode?.id ?? query
    let whereUsed: PointerNode[] = []
    try {
        whereUsed = await client.pointer.whereUsed({ idOrAlias: effectiveId })
    } catch (err) {
        if (noteNode) warnings.push(`pointer.whereUsed 查询失败：${gatewayErrorMessage(err)}`)
    }

    const derivedEdges: Array<{ src: PointerNode; edge?: PointerEdge; srcContainers: PointerNode[] }> = []
    if (noteNode) {
        try {
            const rows = await client.pointer.cypher<DerivedRow>({
                query: 'MATCH (n)-[r:DERIVED_FROM]->(src) WHERE n.id = $id RETURN src, r',
                params: { id: noteNode.id },
            })
            for (const row of rows) {
                const src = row.src
                if (!src || typeof src !== 'object' || !src.id) continue
                let srcContainers: PointerNode[] = []
                try {
                    srcContainers = await client.pointer.whereUsed({ idOrAlias: src.id })
                } catch {
                    // 源节点上层容器为增强信息，失败不阻塞展示
                }
                derivedEdges.push({ src, edge: row.r, srcContainers })
            }
        } catch (err) {
            warnings.push(`pointer.cypher (DERIVED_FROM) 查询失败：${gatewayErrorMessage(err)}`)
        }
    }

    const fallbackSourcePointer =
        (typeof noteNode?.props?.sourcePointer === 'string' && noteNode.props.sourcePointer) ||
        target.sourcePointer ||
        undefined
    let fallbackSourceNode: PointerNode | null = null
    if (derivedEdges.length === 0 && fallbackSourcePointer) {
        try {
            fallbackSourceNode = await client.pointer.resolvePointer({ idOrAlias: fallbackSourcePointer })
        } catch {
            // 仅在可解析为 Pointer 节点时补充
        }
    }

    const report = buildLineageReport({
        query,
        serverUrl: client.currentServerUrl,
        noteNode,
        whereUsed,
        derivedEdges,
        fallbackSourcePointer,
        fallbackSourceNode,
        warnings,
    })

    const channel = lineageChannel()
    channel.clear()
    channel.appendLine(report)

    const doc = await vscode.workspace.openTextDocument({
        content: report,
        language: 'markdown',
    })
    await vscode.window.showTextDocument(doc, {
        preview: true,
        viewColumn: vscode.ViewColumn.Beside,
    })
}
