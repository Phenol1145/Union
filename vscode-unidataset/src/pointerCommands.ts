import * as vscode from 'vscode'
import type { DecomposeResult, PointerEdge, PointerNode } from '@uni/gateway-client'
import type { DatasetNode } from './datasetsView'
import { getActiveDatasetSession } from './datasetEditor'
import { gatewayClient, gatewayErrorMessage } from './gateway'

/**
 * Pointer Kernel 交互能力（Phase 5 双范式检索 + 解构/复用溯源）
 *
 * - `unidataset.queryPointer`：Cypher / SQL 双范式检索（预设模板 + 自定义语句）
 * - `unidataset.decomposePointer`：解构复合 Pointer（depth=2 成员树与内部边）+ WhereUsed 跨模态复用溯源
 * - 结果统一渲染为只读虚拟 Markdown 文档（scheme: `unidata-pointer:`，关闭不弹保存提示），
 *   并同步在「UniData Pointer」OutputChannel 留存简洁摘要。
 */

export const POINTER_DOC_SCHEME = 'unidata-pointer'

export type PointerQueryParadigm = 'cypher' | 'sql'

export interface PointerQueryPreset {
    paradigm: PointerQueryParadigm
    label: string
    description: string
    detail: string
    query: string
}

export const POINTER_QUERY_PRESETS: readonly PointerQueryPreset[] = [
    {
        paradigm: 'cypher',
        label: '$(type-hierarchy) Cypher · 浏览最新 Pointer 节点 (LIMIT 20)',
        description: 'Cypher',
        detail: 'MATCH (n) RETURN n.id, n.kind, n.label LIMIT 20',
        query: 'MATCH (n) RETURN n.id, n.kind, n.label LIMIT 20',
    },
    {
        paradigm: 'cypher',
        label: '$(database) Cypher · 检索全部数据集节点 (dataset.*)',
        description: 'Cypher',
        detail: "MATCH (n) WHERE n.kind STARTS WITH 'dataset.' RETURN n.id, n.kind, n.label LIMIT 50",
        query: "MATCH (n) WHERE n.kind STARTS WITH 'dataset.' RETURN n.id, n.kind, n.label LIMIT 50",
    },
    {
        paradigm: 'cypher',
        label: '$(symbol-folder) Cypher · 检索虚拟文件夹与组合归属 (CONTAINS)',
        description: 'Cypher',
        detail: 'MATCH (f)-[r:CONTAINS]->(m) RETURN f.id, f.label, r.orderIndex, m.kind, m.label LIMIT 50',
        query: 'MATCH (f)-[r:CONTAINS]->(m) RETURN f.id, f.label, r.orderIndex, m.kind, m.label LIMIT 50',
    },
    {
        paradigm: 'cypher',
        label: '$(edit) Cypher · 自定义 openCypher 查询…',
        description: 'Cypher',
        detail: '在下一步输入框编写任意 openCypher 图模式检索语句',
        query: 'MATCH (n) RETURN n.id, n.kind, n.label LIMIT 20',
    },
    {
        paradigm: 'sql',
        label: '$(table) SQL · 查询 Pointer 节点表 (nodes LIMIT 20)',
        description: 'SQL',
        detail: 'SELECT id, kind, label FROM nodes LIMIT 20',
        query: 'SELECT id, kind, label FROM nodes LIMIT 20',
    },
    {
        paradigm: 'sql',
        label: '$(link) SQL · 查询外部 URI 别名映射 (pointer_aliases)',
        description: 'SQL',
        detail: 'SELECT alias_uri, pointer_id FROM pointer_aliases ORDER BY alias_uri ASC LIMIT 50',
        query: 'SELECT alias_uri, pointer_id FROM pointer_aliases ORDER BY alias_uri ASC LIMIT 50',
    },
    {
        paradigm: 'sql',
        label: '$(graph) SQL · 按 kind 统计 Pointer 分布',
        description: 'SQL',
        detail: 'SELECT kind, COUNT(*) AS count FROM nodes GROUP BY kind ORDER BY count DESC',
        query: 'SELECT kind, COUNT(*) AS count FROM nodes GROUP BY kind ORDER BY count DESC',
    },
    {
        paradigm: 'sql',
        label: '$(edit) SQL · 自定义关系型 SQL 查询…',
        description: 'SQL',
        detail: '在下一步输入框编写针对 nodes / edges / pointer_aliases 的只读 SQL',
        query: 'SELECT id, kind, label FROM nodes LIMIT 20',
    },
]

// ---------- 纯函数：目标解析与 Markdown 报告渲染（供测试复用） ----------

export interface ResolvedPointerTarget {
    idOrAlias: string
    displayName: string
}

/**
 * 从树节点或显式字符串拼装 Pointer ID / 别名：
 * - 数据集项（item / virtualFolderItem）→ `unidataset://<category>/<id>`
 * - 虚拟文件夹（virtualFolder，含 `.sort`）→ `unidataset://folder/<folderId>`
 * - 显式字符串 → 原样去空白
 */
export function resolvePointerTarget(node?: DatasetNode | string): ResolvedPointerTarget | null {
    if (typeof node === 'string') {
        const trimmed = node.trim()
        return trimmed ? { idOrAlias: trimmed, displayName: trimmed } : null
    }
    if (!node || typeof node !== 'object') return null

    if (node.kind === 'item' || node.kind === 'virtualFolderItem') {
        const alias = `unidataset://${node.category}/${node.id}`
        return {
            idOrAlias: alias,
            displayName: `${node.name} (${alias})`,
        }
    }

    if (node.kind === 'virtualFolder') {
        const alias = `unidataset://folder/${node.id}`
        return {
            idOrAlias: alias,
            displayName: `虚拟文件夹「${node.name}」 (${alias})`,
        }
    }

    return null
}

function escapeMdCell(value: unknown): string {
    if (value === null || value === undefined) return ''
    const raw = typeof value === 'string' ? value : JSON.stringify(value)
    const compact = raw.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|')
    return compact.length > 120 ? `${compact.slice(0, 117)}…` : compact
}

function formatTs(ts?: number): string {
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '-'
    return new Date(ts).toISOString()
}

export function formatPointerQueryMarkdown(options: {
    paradigm: PointerQueryParadigm
    query: string
    rows: Array<Record<string, unknown>>
    durationMs: number
    serverUrl?: string
}): string {
    const { paradigm, query, rows, durationMs, serverUrl } = options
    const langTag = paradigm === 'cypher' ? 'cypher' : 'sql'
    const lines: string[] = [
        `# Pointer ${paradigm.toUpperCase()} 检索结果`,
        '',
        `- **范式**：\`${paradigm.toUpperCase()}\``,
        `- **返回行数**：${rows.length}`,
        `- **耗时**：${durationMs} ms`,
    ]
    if (serverUrl) {
        lines.push(`- **UniEngine Server**：\`${serverUrl}\``)
    }
    lines.push('', '## 查询语句', '', `\`\`\`${langTag}`, query, '```', '', '## 结果预览', '')

    if (rows.length === 0) {
        lines.push('_未匹配到任何记录（0 行）。_')
    } else {
        const colSet = new Set<string>()
        for (const row of rows.slice(0, 50)) {
            if (row && typeof row === 'object') {
                for (const key of Object.keys(row)) colSet.add(key)
            }
        }
        const cols = Array.from(colSet)
        if (cols.length > 0) {
            lines.push(`| # | ${cols.map(escapeMdCell).join(' | ')} |`)
            lines.push(`| --- | ${cols.map(() => '---').join(' | ')} |`)
            rows.slice(0, 50).forEach((row, idx) => {
                const cells = cols.map(c => escapeMdCell((row as Record<string, unknown>)[c]))
                lines.push(`| ${idx + 1} | ${cells.join(' | ')} |`)
            })
            if (rows.length > 50) {
                lines.push('', `_预览已截断至前 50 行（共 ${rows.length} 行），完整数据见下方 JSON。_`)
            }
        } else {
            lines.push('_结果行为标量或空对象，见下方 JSON。_')
        }
    }

    lines.push('', '## 完整 JSON', '', '```json', JSON.stringify(rows, null, 2), '```', '')
    return lines.join('\n')
}

function renderDecomposeTree(result: DecomposeResult, indent = ''): string[] {
    const out: string[] = []
    if (!result.members || result.members.length === 0) {
        out.push(`${indent}- _（原子节点，无下级 CONTAINS 成员）_`)
        return out
    }
    for (const member of result.members) {
        const node = member.node
        const orderTag = typeof member.orderIndex === 'number' ? `#${member.orderIndex} ` : ''
        out.push(
            `${indent}- ${orderTag}**${escapeMdCell(node.label || node.id)}** (\`${node.kind}\`) — \`${node.id}\` _(edge: \`${member.edgeId}\`)_`,
        )
        const sub = result.children?.[node.id]
        if (sub && sub.members && sub.members.length > 0) {
            out.push(...renderDecomposeTree(sub, `${indent}  `))
        }
    }
    return out
}

function collectAllInternalEdges(result: DecomposeResult): Array<{ scopeLabel: string; edge: PointerEdge }> {
    const out: Array<{ scopeLabel: string; edge: PointerEdge }> = []
    const scopeLabel = `${result.root.label || result.root.id} (${result.root.id})`
    for (const edge of result.internalEdges ?? []) {
        out.push({ scopeLabel, edge })
    }
    if (result.children) {
        for (const child of Object.values(result.children)) {
            out.push(...collectAllInternalEdges(child))
        }
    }
    return out
}

export function formatPointerDecomposeMarkdown(options: {
    idOrAlias: string
    decomposed: DecomposeResult | null
    whereUsed: PointerNode[]
    decomposeError?: string
    whereUsedError?: string
    durationMs: number
    serverUrl?: string
}): string {
    const { idOrAlias, decomposed, whereUsed, decomposeError, whereUsedError, durationMs, serverUrl } = options
    const lines: string[] = [
        `# Pointer 解构与复用溯源：\`${idOrAlias}\``,
        '',
        `- **查询目标**：\`${idOrAlias}\``,
        `- **解构深度**：\`depth = 2\``,
        `- **耗时**：${durationMs} ms`,
    ]
    if (serverUrl) {
        lines.push(`- **UniEngine Server**：\`${serverUrl}\``)
    }

    lines.push('', '## 1. 根节点元信息 (Root Pointer)', '')
    if (decomposed?.root) {
        const root = decomposed.root
        lines.push(
            '| 字段 | 值 |',
            '| --- | --- |',
            `| ID | \`${escapeMdCell(root.id)}\` |`,
            `| Kind | \`${escapeMdCell(root.kind)}\` |`,
            `| Label | ${escapeMdCell(root.label)} |`,
            `| Content Hash | \`${escapeMdCell(root.contentHash ?? '-')}\` |`,
            `| Created At | ${formatTs(root.createdAt)} |`,
            `| Updated At | ${formatTs(root.updatedAt)} |`,
        )
        if (root.props && Object.keys(root.props).length > 0) {
            lines.push('', '### 节点属性 (`props`)', '', '```json', JSON.stringify(root.props, null, 2), '```')
        }
    } else {
        lines.push(`_无法解构根节点${decomposeError ? `：${decomposeError}` : ''}。_`)
    }

    lines.push('', '## 2. 成员结构树 (Decompose Members · depth=2)', '')
    if (decomposed) {
        lines.push(...renderDecomposeTree(decomposed))
    } else {
        lines.push('_无成员信息。_')
    }

    lines.push('', '## 3. 内部语义边 (Internal Edges)', '')
    const allEdges = decomposed ? collectAllInternalEdges(decomposed) : []
    if (allEdges.length === 0) {
        lines.push('_无内部边（0 条）。_')
    } else {
        lines.push('| # | 作用域 | 起点 (`srcId`) | 关系 (`relType`) | 终点 (`dstId`) | 序 (`order`) | 属性 (`props`) |')
        lines.push('| --- | --- | --- | --- | --- | --- | --- |')
        allEdges.forEach(({ scopeLabel, edge }, idx) => {
            lines.push(
                `| ${idx + 1} | ${escapeMdCell(scopeLabel)} | \`${escapeMdCell(edge.srcId)}\` | \`${escapeMdCell(edge.relType)}\` | \`${escapeMdCell(edge.dstId)}\` | ${edge.orderIndex ?? '-'} | ${escapeMdCell(edge.props)} |`,
            )
        })
    }

    lines.push('', `## 4. 跨模态复用溯源 (WhereUsed · ${whereUsed.length} 个直接引用者)`, '')
    if (whereUsedError) {
        lines.push(`_WhereUsed 查询异常：${whereUsedError}_`)
    } else if (whereUsed.length === 0) {
        lines.push('_当前 Pointer 尚未被其他复合节点直接复用（0 个引用者）。_')
    } else {
        lines.push('| # | 引用者 ID | 类型 (`kind`) | 标签 (`label`) | 更新时间 |')
        lines.push('| --- | --- | --- | --- | --- |')
        whereUsed.forEach((parent, idx) => {
            lines.push(
                `| ${idx + 1} | \`${escapeMdCell(parent.id)}\` | \`${escapeMdCell(parent.kind)}\` | ${escapeMdCell(parent.label)} | ${formatTs(parent.updatedAt)} |`,
            )
        })
    }

    lines.push(
        '',
        '## 5. 原始 JSON 快照',
        '',
        '```json',
        JSON.stringify({ idOrAlias, decomposed, whereUsed }, null, 2),
        '```',
        '',
    )
    return lines.join('\n')
}

// ---------- 只读虚拟 Markdown 文档提供器与输出通道 ----------

const MAX_VIRTUAL_DOCS = 20

export class PointerDocumentProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
    private readonly contents = new Map<string, string>()
    private readonly emitter = new vscode.EventEmitter<vscode.Uri>()
    public readonly onDidChange = this.emitter.event

    public provideTextDocumentContent(uri: vscode.Uri): string {
        return this.contents.get(uri.toString()) ?? '# UniData Pointer\n\n_暂无内容。_\n'
    }

    public async openMarkdown(slug: string, content: string): Promise<vscode.Uri> {
        const safeSlug = slug.replace(/[^A-Za-z0-9_.\-\u4e00-\u9fa5]/g, '_').slice(0, 80) || 'result'
        const uri = vscode.Uri.parse(`${POINTER_DOC_SCHEME}:/${safeSlug}.md`)
        const key = uri.toString()
        this.contents.set(key, content)
        // 控制缓存上限，防止长期会话内存累积
        while (this.contents.size > MAX_VIRTUAL_DOCS) {
            const oldest = this.contents.keys().next().value
            if (!oldest || oldest === key) break
            this.contents.delete(oldest)
        }
        this.emitter.fire(uri)
        const doc = await vscode.workspace.openTextDocument(uri)
        await vscode.window.showTextDocument(doc, { preview: true, preserveFocus: false })
        return uri
    }

    public dispose(): void {
        this.contents.clear()
        this.emitter.dispose()
    }
}

let docProvider: PointerDocumentProvider | null = null
let outputChannel: vscode.OutputChannel | null = null

export function getPointerDocumentProvider(): PointerDocumentProvider {
    if (!docProvider) {
        docProvider = new PointerDocumentProvider()
    }
    return docProvider
}

function getPointerOutputChannel(): vscode.OutputChannel {
    if (!outputChannel) {
        outputChannel = vscode.window.createOutputChannel('UniData Pointer')
    }
    return outputChannel
}

export function disposePointerResources(): void {
    docProvider?.dispose()
    docProvider = null
    outputChannel?.dispose()
    outputChannel = null
}

// ---------- 命令实现 ----------

/** unidataset.queryPointer：Cypher / SQL 双范式检索 */
export async function queryPointerCommand(): Promise<void> {
    const picked = await vscode.window.showQuickPick(
        POINTER_QUERY_PRESETS.map(p => ({
            label: p.label,
            description: p.description,
            detail: p.detail,
            preset: p,
        })),
        {
            placeHolder: '选择 Pointer Kernel 检索范式（Cypher / SQL）与预设模板',
            matchOnDescription: true,
            matchOnDetail: true,
        },
    )
    if (!picked) return

    const paradigm = picked.preset.paradigm
    const rawQuery = await vscode.window.showInputBox({
        prompt: paradigm === 'cypher'
            ? '输入 openCypher 查询语句（可直接回车运行模板）'
            : '输入关系型 SQL 查询语句（表：nodes / edges / pointer_aliases）',
        value: picked.preset.query,
        validateInput: val => (val.trim() ? undefined : '查询语句不能为空'),
    })
    if (!rawQuery || !rawQuery.trim()) return

    const query = rawQuery.trim()
    const started = Date.now()
    try {
        const client = gatewayClient()
        const rows = await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: `UniData：正在执行 Pointer ${paradigm.toUpperCase()} 检索…`,
            },
            async () =>
                paradigm === 'cypher'
                    ? client.pointer.cypher<Record<string, unknown>>({ query })
                    : client.pointer.sql<Record<string, unknown>>({ sql: query }),
        )
        const safeRows = Array.isArray(rows) ? rows : []
        const durationMs = Date.now() - started
        const md = formatPointerQueryMarkdown({
            paradigm,
            query,
            rows: safeRows,
            durationMs,
            serverUrl: client.currentServerUrl,
        })

        const channel = getPointerOutputChannel()
        channel.appendLine(`[${new Date().toISOString()}] pointer.${paradigm} (${durationMs}ms, ${safeRows.length} rows): ${query}`)

        await getPointerDocumentProvider().openMarkdown(`pointer-${paradigm}-${Date.now().toString(36)}`, md)
    } catch (err) {
        const msg = gatewayErrorMessage(err)
        getPointerOutputChannel().appendLine(`[${new Date().toISOString()}] pointer.${paradigm} FAILED: ${msg}`)
        void vscode.window.showWarningMessage(
            `UniData：Pointer ${paradigm.toUpperCase()} 检索失败——${msg}`,
            '重连服务端',
        ).then(action => {
            if (action === '重连服务端') void vscode.commands.executeCommand('unidataset.checkServer')
        })
    }
}

/** unidataset.decomposePointer：解构 Pointer 结构（depth=2）与 WhereUsed 跨模态复用溯源 */
export async function decomposePointerCommand(node?: DatasetNode | string): Promise<void> {
    const resolved = resolvePointerTarget(node)
    let idOrAlias = resolved?.idOrAlias

    if (!idOrAlias) {
        const active = getActiveDatasetSession()
        const defaultValue = active ? `unidataset://${active.category}/${active.id}` : ''
        const entered = await vscode.window.showInputBox({
            prompt: '输入要解构与溯源的 Pointer ID 或别名 URI',
            value: defaultValue,
            placeHolder: '例如 unidataset://tables/<id>、unidataset://folder/.sort 或 ptr:<ulid>',
            validateInput: val => (val.trim() ? undefined : 'Pointer ID 或别名不能为空'),
        })
        if (!entered || !entered.trim()) return
        idOrAlias = entered.trim()
    }

    const target = idOrAlias
    const started = Date.now()
    const client = gatewayClient()

    const [decompOutcome, whereOutcome] = await vscode.window.withProgress(
        {
            location: vscode.ProgressLocation.Notification,
            title: `UniData：正在解构 Pointer「${target}」并检索复用溯源…`,
        },
        () =>
            Promise.allSettled([
                client.pointer.decompose({ idOrAlias: target, depth: 2 }),
                client.pointer.whereUsed({ idOrAlias: target }),
            ]),
    )

    const durationMs = Date.now() - started
    const decomposed = decompOutcome.status === 'fulfilled' ? decompOutcome.value : null
    const decomposeError = decompOutcome.status === 'rejected' ? gatewayErrorMessage(decompOutcome.reason) : undefined
    const whereUsed = whereOutcome.status === 'fulfilled' && Array.isArray(whereOutcome.value)
        ? whereOutcome.value
        : []
    const whereUsedError = whereOutcome.status === 'rejected' ? gatewayErrorMessage(whereOutcome.reason) : undefined

    if (!decomposed && whereUsed.length === 0) {
        const reason = decomposeError ?? whereUsedError ?? '未找到对应 Pointer 节点'
        getPointerOutputChannel().appendLine(`[${new Date().toISOString()}] pointer.decompose(${target}) FAILED: ${reason}`)
        void vscode.window.showWarningMessage(
            `UniData：解构 Pointer「${target}」失败——${reason}`,
            '重连服务端',
        ).then(action => {
            if (action === '重连服务端') void vscode.commands.executeCommand('unidataset.checkServer')
        })
        return
    }

    const md = formatPointerDecomposeMarkdown({
        idOrAlias: target,
        decomposed,
        whereUsed,
        decomposeError,
        whereUsedError,
        durationMs,
        serverUrl: client.currentServerUrl,
    })

    const memberCount = decomposed?.members?.length ?? 0
    const edgeCount = decomposed ? collectAllInternalEdges(decomposed).length : 0
    getPointerOutputChannel().appendLine(
        `[${new Date().toISOString()}] pointer.decompose(${target}) (${durationMs}ms): ${memberCount} members, ${edgeCount} internalEdges, ${whereUsed.length} whereUsed`,
    )

    await getPointerDocumentProvider().openMarkdown(`decompose-${target.replace(/^unidataset:\/\//, '')}`, md)
}
