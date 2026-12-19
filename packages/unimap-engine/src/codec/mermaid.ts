/**
 * 类 Mermaid 纯文本导图 DSL 编解码器（MermaidCodec）
 *
 * 统一 .um 存储格式：YAML Frontmatter + `mindmap` 缩进树 + `::directive(...)` 属性注解。
 * - 语法与 vscode-unimap/syntaxes/unimap.tmLanguage.json 高亮规则保持兼容
 * - 零外部运行时依赖（纯 TypeScript），引擎 / Node 服务端 / 浏览器通用
 * - `::id(...)` 等尾注保证 AST 100% 无损往返；手工新增节点缺省自动生成 UUID
 */
import type {
    AnyDocument,
    FlowDocument,
    FlowEdge,
    FlowNode,
    FlowNodeKind,
    MermaidDiagramDocument,
    MindMapDocument,
    MindMapNode,
    NodeShape,
    NodeStyle,
    PointerRefSpec,
    PolymorphicProjection,
} from '../model/index.js'
import { isFlowDocument, isMermaidDiagramDocument, isPolymorphicProjection } from '../model/index.js'
import type { UmFile } from './um.js'

/** DSL 序列化选项（与 SerializeUmOptions 字段兼容的子集） */
export interface SerializeUmDslOptions {
    app?: 'Unimap' | 'OneLook'
    version?: string
    modified?: number
}

const VALID_DSL_APPS = new Set(['Unimap', 'OneLook'])

// ---------- Mermaid 多图类型表 ----------

/** Mermaid 图类型规格（Diagram SDK kind ↔ 官方头关键字） */
export interface MermaidDiagramKindSpec {
    /** Diagram SDK kind（如 sequence / gantt / pie / c4） */
    kind: string
    /** 展示名 */
    displayName: string
    /** 官方 Mermaid 头关键字（按「长者优先」参与匹配） */
    headers: string[]
}

/** 内建 Mermaid 图类型注册表（mindmap / flowchart 为原生文档类型，亦纳入检测） */
export const MERMAID_DIAGRAM_KINDS: readonly MermaidDiagramKindSpec[] = [
    { kind: 'mindmap', displayName: '思维导图', headers: ['mindmap', 'unimap'] },
    { kind: 'flowchart', displayName: '流程图', headers: ['flowchart', 'graph'] },
    { kind: 'sequence', displayName: '时序图', headers: ['sequenceDiagram'] },
    { kind: 'gantt', displayName: '甘特图', headers: ['gantt'] },
    { kind: 'timeline', displayName: '时间线', headers: ['timeline'] },
    { kind: 'git', displayName: 'Git 图', headers: ['gitGraph'] },
    { kind: 'journey', displayName: '用户旅程', headers: ['journey'] },
    { kind: 'class', displayName: '类图', headers: ['classDiagram'] },
    { kind: 'state', displayName: '状态图', headers: ['stateDiagram-v2', 'stateDiagram'] },
    { kind: 'er', displayName: 'ER 图', headers: ['erDiagram'] },
    { kind: 'architecture', displayName: '架构图', headers: ['architecture-beta'] },
    { kind: 'c4', displayName: 'C4 图', headers: ['C4Context', 'C4Container', 'C4Component', 'C4Dynamic', 'C4Deployment'] },
    { kind: 'block', displayName: '块图', headers: ['block-beta'] },
    { kind: 'packet', displayName: '网络包图', headers: ['packet-beta'] },
    { kind: 'requirement', displayName: '需求图', headers: ['requirementDiagram'] },
    { kind: 'ishikawa', displayName: '鱼骨图', headers: ['ishikawa-beta'] },
    { kind: 'pie', displayName: '饼图', headers: ['pie'] },
    { kind: 'xychart', displayName: 'XY 图表', headers: ['xychart-beta'] },
    { kind: 'quadrant', displayName: '四象限图', headers: ['quadrantChart'] },
    { kind: 'kanban', displayName: '看板', headers: ['kanban'] },
    { kind: 'sankey', displayName: '桑基图', headers: ['sankey-beta'] },
    { kind: 'radar', displayName: '雷达图', headers: ['radar-beta'] },
    { kind: 'treemap', displayName: '矩形树图', headers: ['treemap-beta'] },
]

const HEADER_TO_KIND = new Map<string, string>()
for (const spec of MERMAID_DIAGRAM_KINDS) {
    for (const header of spec.headers) HEADER_TO_KIND.set(header, spec.kind)
}

/** 头关键字按长度降序的交替正则（长者优先，保证 stateDiagram-v2 先于 stateDiagram 命中） */
const DIAGRAM_HEADER_RE = new RegExp(
    `^(${Array.from(HEADER_TO_KIND.keys())
        .sort((a, b) => b.length - a.length)
        .map(h => h.replace(/[-]/g, '\\-'))
        .join('|')})\\b`,
)

/** 单行文本（已 trim）是否为受支持的 Mermaid 图头；返回对应 kind */
export function matchMermaidDiagramHeader(line: string): string | null {
    const m = DIAGRAM_HEADER_RE.exec(line.trim())
    return m ? HEADER_TO_KIND.get(m[1]!)! : null
}

/** 根据 kind 取规格（含 displayName） */
export function mermaidDiagramKindSpec(kind: string): MermaidDiagramKindSpec | undefined {
    return MERMAID_DIAGRAM_KINDS.find(s => s.kind === kind)
}

/** 提取首个非空、非 `%%` 整行注释的内容行（已 trim）；无则返回 null */
function firstContentLine(text: string): string | null {
    for (const raw of text.split(/\r\n?|\n/)) {
        const t = raw.trim()
        if (!t || t.startsWith('%%')) continue
        return t
    }
    return null
}

// ---------- 基础工具 ----------

function genUuid(): string {
    const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
    if (cryptoObj && typeof cryptoObj.randomUUID === 'function') return cryptoObj.randomUUID()
    return `node_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

/**
 * 判断内容是否为统一 DSL：
 * - frontmatter `---` 开头
 * - `mindmap` 头
 * - 任意受支持的 Mermaid 图头（flowchart / graph / sequenceDiagram / …）
 * - `%%` 注释开头
 * `{` 开头视为旧版 JSON。
 */
export function isUmDsl(raw: string): boolean {
    const t = (raw ?? '').replace(/^\uFEFF/, '')
    const lead = t.trimStart()
    if (lead.startsWith('---') || lead.startsWith('%%')) return true
    const first = firstContentLine(t)
    return first !== null && matchMermaidDiagramHeader(first) !== null
}

// ---------- 迷你 YAML（扁平 key: value） ----------

function yamlQuote(s: string): string {
    const escaped = s
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r')
        .replace(/\t/g, '\\t')
    return `"${escaped}"`
}

/** 标量输出：仅对 YAML 不安全或歧义（数字/布尔字形）的字符串加双引号 */
function yamlScalar(v: unknown): string {
    if (typeof v === 'number' || typeof v === 'boolean' || v === null) return String(v)
    const s = String(v)
    if (s === '') return '""'
    if (/[\n\r\t]/.test(s)) return yamlQuote(s)
    if (s !== s.trim()) return yamlQuote(s)
    if (/[:#"']/.test(s) || s.includes('\\')) return yamlQuote(s)
    if (/^[-?:,\[\]{}#&*!|>'"%@`]/.test(s)) return yamlQuote(s)
    if (/^(true|false|null|yes|no|on|off|-?\d+(\.\d+)?)$/i.test(s)) return yamlQuote(s)
    return s
}

function yamlUnquote(raw: string): unknown {
    const v = raw.trim()
    if (v === '') return ''
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
        const inner = v.slice(1, -1)
        return inner.replace(/\\[\\nrt"]/g, (seq) => {
            switch (seq) {
                case '\\\\': return '\\'
                case '\\n': return '\n'
                case '\\r': return '\r'
                case '\\t': return '\t'
                default: return '"'
            }
        })
    }
    if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) {
        return v.slice(1, -1).replace(/''/g, "'")
    }
    // 裸标量：剥离行内注释（空格 + # 开头）
    const noComment = v.replace(/\s+#.*$/, '').trim()
    if (/^(true|yes)$/i.test(noComment)) return true
    if (/^(false|no)$/i.test(noComment)) return false
    if (/^null$/i.test(noComment) || noComment === '~') return null
    if (/^-?\d+$/.test(noComment)) return parseInt(noComment, 10)
    if (/^-?\d+\.\d+$/.test(noComment)) return parseFloat(noComment)
    return noComment
}

/** 解析 frontmatter 行集合为扁平记录 */
function parseFrontmatter(lines: string[]): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const line of lines) {
        if (!line.trim() || line.trimStart().startsWith('#')) continue
        const m = /^([A-Za-z][\w.-]*)[ \t]*:[ \t]*(.*)$/.exec(line)
        if (!m) continue
        out[m[1]] = yamlUnquote(m[2])
    }
    return out
}

// ---------- 文本转义 ----------

/** 官方 Mermaid mindmap 原生括号形态（shape -> [open, close]） */
const NATIVE_SHAPE_DELIMS: Readonly<Record<string, readonly [string, string]>> = {
    circle: ['((', '))'],
    hexagon: ['{{', '}}'],
    bang: ['))', '(('],
    cloud: [')', '('],
    rect: ['[', ']'],
    round: ['(', ')'],
}

/** 括号开启符按「长者优先」排序，用于行解析时的形态匹配 */
const SHAPE_OPENERS: ReadonlyArray<readonly [string, string, string]> = [
    ['((', '))', 'circle'],
    ['{{', '}}', 'hexagon'],
    ['))', '((', 'bang'],
    [')', '(', 'cloud'],
    ['[', ']', 'rect'],
    ['(', ')', 'round'],
]

/** 整行命中某种节点形态包裹（inner 可能为空）时返回内部文本 */
function matchFullShape(body: string): string | null {
    for (const [open, close] of Object.values(NATIVE_SHAPE_DELIMS)) {
        if (body.length >= open.length + close.length && body.startsWith(open) && body.endsWith(close)) {
            return body.slice(open.length, body.length - close.length)
        }
    }
    return null
}

function escapeQuoted(text: string): string {
    return text
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r')
}

function unescapeQuoted(text: string): string {
    let out = ''
    for (let i = 0; i < text.length; i++) {
        const ch = text[i]
        if (ch === '\\' && i + 1 < text.length) {
            const next = text[i + 1]
            if (next === '\\' || next === '"') { out += next; i++; continue }
            if (next === 'n') { out += '\n'; i++; continue }
            if (next === 'r') { out += '\r'; i++; continue }
            if (next === 't') { out += '\t'; i++; continue }
        }
        out += ch
    }
    return out
}

/** 裸文本通用安全条件（不含换行/引号/反斜杠/指令符/注释头/围栏头） */
function isBareSafeText(text: string): boolean {
    if (text === '' || text !== text.trim()) return false
    if (/[\n\r"\\]/.test(text)) return false
    if (text.includes('::')) return false
    if (text.includes('%%')) return false
    if (/^(%%|#)/.test(text) || text.startsWith('```')) return false
    return true
}

/**
 * 官方 Mermaid 语义下的裸文本安全条件（不含 `%%`/`::` 等，
 * 但允许形态括号字符 —— 由调用方按形态分隔符另行排除）。
 */
function isMermaidBareText(text: string): boolean {
    if (text === '' || text !== text.trim()) return false
    if (/[\n\r"\\]/.test(text)) return false
    if (text.includes('::')) return false
    if (text.includes('%%')) return false
    if (text.startsWith('```')) return false
    return true
}

/** 原生形态裸内文本是否安全（不含任何形态分隔符字符，避免官方 Mermaid 误解析） */
function isNativeBareShapeSafe(text: string, shape: string): boolean {
    if (!(shape in NATIVE_SHAPE_DELIMS)) return false
    if (!isMermaidBareText(text)) return false
    return !/[()[\]{}]/.test(text)
}

/** 根节点文本是否可安全写入 `root((...))` 形态（括号会破坏闭合配对） */
function isSimpleRootText(text: string): boolean {
    return isBareSafeText(text) && !/[()]/.test(text) && !/^root[ \t]*\(\(/.test(text)
}

/** 子节点文本是否可作为裸文本行（官方 Mermaid 会把括号/花括号解释为形态分隔符，需引用） */
function isSimpleChildText(text: string): boolean {
    return isBareSafeText(text) && !/[()[\]{}]/.test(text) && matchFullShape(text) === null
}

function rootTextToLine(text: string): string {
    return isSimpleRootText(text) ? `root((${text}))` : `root(["${escapeQuoted(text)}"])`
}

function childTextToLine(text: string): string {
    return isSimpleChildText(text) ? text : `["${escapeQuoted(text)}"]`
}

// ---------- 序列化 ----------

function styleToDsl(style: NodeStyle): string {
    const order: Array<{ key: keyof NodeStyle; num?: boolean }> = [
        { key: 'background' },
        { key: 'color' },
        { key: 'fontSize', num: true },
        { key: 'fontWeight' },
        { key: 'shape' },
        { key: 'borderColor' },
        { key: 'borderWidth', num: true },
    ]
    const parts: string[] = []
    for (const { key, num } of order) {
        const v = (style as Record<string, unknown>)[key]
        if (v === undefined || v === null) continue
        parts.push(`${key}: ${num && typeof v !== 'number' ? String(v) : String(v)}`)
    }
    // 保留未知键，保证零丢失
    for (const [k, v] of Object.entries(style)) {
        if ((order as Array<{ key: keyof NodeStyle }>).some(o => o.key === k)) continue
        if (v === undefined || v === null) continue
        parts.push(`${k}: ${String(v)}`)
    }
    return parts.join('; ')
}

/** 形态已用原生括号输出时，从 ::style 中剥离 shape 键 */
function styleWithoutShape(style: NodeStyle): NodeStyle {
    if (style.shape === undefined) return style
    const clone: Record<string, unknown> = { ...style }
    delete clone.shape
    return clone as NodeStyle
}

const KNOWN_DATA_DIRECTIVE_KEYS = new Set([
    'code', 'progress', 'ref', 'pointerRef', 'note', 'hyperlink', 'icon', 'priority', 'tags', 'math',
])

function encodePrefComponent(value: string): string {
    return encodeURIComponent(value).replace(/[()]/g, ch => (ch === '(' ? '%28' : '%29'))
}

function decodePrefComponent(raw: string): string {
    try {
        return decodeURIComponent(raw)
    } catch {
        return raw
    }
}

/** classes 是否可安全用 `:::c1 c2` 形态输出（无空白/冒号/括号 token） */
function isClassesTailwindSafe(classes: unknown): classes is string[] {
    return Array.isArray(classes) && classes.length > 0
        && classes.every(c => typeof c === 'string' && /^[\w.-]+$/.test(c))
}

function nodeDirectives(node: MindMapNode, nativeShapeEmitted = false): string {
    const parts: string[] = []
    parts.push(`::id(${node.id})`)
    if (node.isExpanded === false) parts.push('::collapsed')
    if (node.position && typeof node.position.x === 'number' && typeof node.position.y === 'number') {
        parts.push(`::pos(${node.position.x},${node.position.y})`)
    }
    if (node.style !== undefined) {
        const styleForDsl = nativeShapeEmitted ? styleWithoutShape(node.style) : node.style
        const dsl = styleToDsl(styleForDsl)
        // 非原生形态路径保留旧行为：空样式也输出 `::style()` 以维持 { } 往返
        if (dsl || !nativeShapeEmitted) parts.push(`::style(${dsl})`)
    }
    const data = node.data as Record<string, unknown> | undefined
    if (data) {
        const code = data.code as { language?: unknown } | undefined
        if (code && typeof code === 'object' && typeof code.language === 'string') {
            parts.push(`::code(${code.language})`)
        }
        const math = data.math
        if (math && typeof math === 'object') {
            const mode = (math as { display?: unknown }).display === false ? 'inline' : 'display'
            parts.push(`::math(${mode})`)
        } else if (typeof math === 'string') {
            parts.push(`::math(${encodeURIComponent(math)})`)
        }
        if (typeof data.progress === 'number') parts.push(`::progress(${data.progress}%)`)
        const ref = data.ref as Record<string, unknown> | undefined
        if (ref && typeof ref === 'object') {
            const pairs = Object.entries(ref)
                .filter(([, v]) => v !== undefined)
                .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
            if (pairs.length) parts.push(`::ref(${pairs.join('; ')})`)
        }
        const pointerRef = data.pointerRef as Partial<PointerRefSpec> | undefined
        if (pointerRef && typeof pointerRef === 'object' && typeof pointerRef.pointerId === 'string' && pointerRef.pointerId !== '') {
            const projection = isPolymorphicProjection(pointerRef.projection) ? pointerRef.projection : 'card'
            const prefPairs: string[] = [
                `id=${encodePrefComponent(pointerRef.pointerId)}`,
                `projection=${encodePrefComponent(projection)}`,
            ]
            if (typeof pointerRef.alias === 'string') {
                prefPairs.push(`alias=${encodePrefComponent(pointerRef.alias)}`)
            }
            if (pointerRef.params && typeof pointerRef.params === 'object' && !Array.isArray(pointerRef.params)) {
                prefPairs.push(`params=${encodePrefComponent(JSON.stringify(pointerRef.params))}`)
            }
            parts.push(`::pref(${prefPairs.join('; ')})`)
        }
        if (typeof data.note === 'string') parts.push(`::note(${encodeURIComponent(data.note)})`)
        if (typeof data.hyperlink === 'string') parts.push(`::link(${encodeURIComponent(data.hyperlink)})`)
        if (typeof data.icon === 'string') parts.push(`::icon(${encodeURIComponent(data.icon)})`)
        if (typeof data.priority === 'number') parts.push(`::priority(${data.priority})`)
        if (Array.isArray(data.tags)) {
            parts.push(`::tags(${data.tags.map(t => encodeURIComponent(String(t))).join(',')})`)
        }
    }
    if (node.summary) {
        const { startIndex, endIndex, text } = node.summary
        if (Number.isInteger(startIndex) && Number.isInteger(endIndex)) {
            parts.push(`::summary(${startIndex}-${endIndex}:${encodeURIComponent(text ?? '')})`)
        }
    }
    if (data) {
        const classesEmitted = isClassesTailwindSafe(data.classes)
        const rest: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(data)) {
            if (KNOWN_DATA_DIRECTIVE_KEYS.has(k)) continue
            if (k === 'classes' && classesEmitted) continue
            rest[k] = v
        }
        if (Object.keys(rest).length) parts.push(`::data(${JSON.stringify(rest)})`)
    }
    return parts.join('')
}

/**
 * 节点文本部分的序列化形态。
 * - 6 种官方 Mermaid 形状尽量用原生括号输出（nativeShape=true 时 ::style 剥离 shape 键）
 * - diamond / ellipse / 自定义形状保持 `::style(shape: ...)` 显式输出
 * - 根节点 `root((x))` 在解析端是「无形状根标记」，circle 根需显式 ::style 保留形状
 */
function nodeBodyForm(node: MindMapNode, isRoot: boolean): { body: string; nativeShape: boolean } {
    const text = node.text ?? ''
    const shape = node.style?.shape
    const prefix = isRoot ? 'root' : ''
    if (typeof shape !== 'string' || !(shape in NATIVE_SHAPE_DELIMS)) {
        return { body: isRoot ? rootTextToLine(text) : childTextToLine(text), nativeShape: false }
    }
    const [open, close] = NATIVE_SHAPE_DELIMS[shape]!
    if (isRoot && shape === 'circle') {
        // root((x)) / root(["x"]) 均为解析端的无形状根形态：circle 须显式 ::style 保留
        return { body: rootTextToLine(text), nativeShape: false }
    }
    if (isNativeBareShapeSafe(text, shape)) {
        return { body: `${prefix}${open}${text}${close}`, nativeShape: true }
    }
    if (shape === 'rect' && !isRoot) {
        // 无 id 的 `["..."]` 是 Unimap 引用转义（无形状），rect 子节点需显式 ::style 保留
        return { body: `["${escapeQuoted(text)}"]`, nativeShape: false }
    }
    return { body: `${prefix}${open}"${escapeQuoted(text)}"${close}`, nativeShape: true }
}

/** `:::c1 c2` 类注解（紧跟文本形态之后、其它指令之前） */
function nodeClassesPart(node: MindMapNode): string {
    const classes = node.data?.classes
    if (!isClassesTailwindSafe(classes)) return ''
    return `:::${classes.join(' ')}`
}

function serializeTree(node: MindMapNode, depth: number, out: string[]): void {
    const indent = '  '.repeat(depth + 1)
    const { body, nativeShape } = nodeBodyForm(node, depth === 0)
    out.push(indent + body + nodeClassesPart(node) + nodeDirectives(node, nativeShape))
    for (const child of node.children ?? []) serializeTree(child, depth + 1, out)
}

function serializePureTree(node: MindMapNode, depth: number, out: string[]): void {
    const indent = '  '.repeat(depth + 1)
    const { body } = nodeBodyForm(node, depth === 0)
    out.push(indent + body)
    for (const child of node.children ?? []) serializePureTree(child, depth + 1, out)
}

/**
 * 序列化 MindMapDocument（或包含 MindMapDocument 的 UmFile 包装）为纯净标准 Mermaid `mindmap` 文本：
 * - 不含 YAML frontmatter（`--- ... ---`）
 * - 不含任何 Unimap 扩展尾注（`::id(...)` / `::pos(...)` / `::style(...)` / `::collapsed` 等）
 * - 节点保留干净 2 空格缩进与官方 Mermaid 原生形状括号；特殊字符节点自动使用标准引号包裹
 */
export function serializePureMermaidMindmap(input: MindMapDocument | UmFile): string {
    const doc = (isUmWrapper(input) ? input.document : input) as MindMapDocument
    const tree: string[] = []
    if (doc?.root) serializePureTree(doc.root, 0, tree)
    return tree.length ? `mindmap\n${tree.join('\n')}\n` : 'mindmap\n'
}

function isUmWrapper(input: unknown): input is UmFile {
    const w = input as Partial<UmFile> | null
    return !!w && typeof w === 'object'
        && typeof w.app === 'string' && !!w.app
        && !!w.document && typeof w.document === 'object'
}

// ---------- Mermaid flowchart 标准语法编解码（FlowDocument ↔ `flowchart TD` 体） ----------

function escapeFlowQuoted(text: string): string {
    return (text ?? '')
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r')
}

function unescapeFlowQuoted(text: string): string {
    let out = ''
    for (let i = 0; i < text.length; i++) {
        const ch = text[i]
        if (ch === '\\' && i + 1 < text.length) {
            const next = text[i + 1]
            if (next === '\\' || next === '"') { out += next; i++; continue }
            if (next === 'n') { out += '\n'; i++; continue }
            if (next === 'r') { out += '\r'; i++; continue }
            if (next === 't') { out += '\t'; i++; continue }
        }
        out += ch
    }
    return out
}

/** 节点行形态：start/end → `id([text])`，process → `id[text]`，decision → `id{text}`，io → `id[/text/]`，note → `id>text]` */
function flowNodeLine(node: FlowNode): string {
    const text = escapeFlowQuoted(node.text ?? '')
    switch (node.kind) {
        case 'start':
        case 'end':
            return `${node.id}(["${text}"])`
        case 'decision':
            return `${node.id}{"${text}"}`
        case 'io':
            return `${node.id}[/"${text}"\/]`
        case 'note':
            return `${node.id}>"${text}"]`
        case 'process':
        default:
            return `${node.id}["${text}"]`
    }
}

function flowEdgeLine(edge: FlowEdge): string {
    const label = edge.label !== undefined && edge.label !== ''
        ? `-->|"${escapeFlowQuoted(edge.label)}"|`
        : '-->'
    return `${edge.from} ${label} ${edge.to}`
}

/** 序列化 FlowDocument 为标准 Mermaid `flowchart TD` 体（`%% @pos` / `%% @kind` / `%% @edge` 尾注保留身份与布局） */
export function serializeFlowchartBody(doc: FlowDocument): string {
    const lines: string[] = ['flowchart TD']
    for (const node of doc.nodes ?? []) {
        let tail = ''
        if (node.position && Number.isFinite(node.position.x) && Number.isFinite(node.position.y)) {
            tail += ` %% @pos(${node.id}: ${node.position.x}, ${node.position.y})`
        }
        if (node.kind === 'end') tail += ` %% @kind(${node.id}: end)`
        lines.push(`  ${flowNodeLine(node)}${tail}`)
    }
    for (const edge of doc.edges ?? []) {
        lines.push(`  ${flowEdgeLine(edge)} %% @edge(${edge.id})`)
    }
    return `${lines.join('\n')}\n`
}

interface FlowAnnotations {
    pos: Map<string, { x: number; y: number }>
    kinds: Map<string, FlowNodeKind>
    edgeIds: string[]
}

/** 解析 `%% ...` 注释尾中的全部 `@pos(id: x, y)` / `@kind(id: kind)` / `@edge(id)` 标记 */
function parseFlowAnnotations(comment: string, out: FlowAnnotations): void {
    for (const m of comment.matchAll(/@pos\(\s*([\w-]+)\s*:\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)/g)) {
        const x = parseFloat(m[2]!)
        const y = parseFloat(m[3]!)
        if (Number.isFinite(x) && Number.isFinite(y)) out.pos.set(m[1]!, { x, y })
    }
    for (const m of comment.matchAll(/@kind\(\s*([\w-]+)\s*:\s*(start|end|process|decision|io|note)\s*\)/g)) {
        out.kinds.set(m[1]!, m[2] as FlowNodeKind)
    }
    for (const m of comment.matchAll(/@edge\(\s*([\w-]+)\s*\)/g)) {
        out.edgeIds.push(m[1]!)
    }
}

/** 剥离行尾 `%%` 注释（引号区域内保留），返回 [语句, 注释] */
function splitFlowLineComment(line: string): [string, string] {
    let inQuote = false
    for (let i = 0; i < line.length; i++) {
        const ch = line[i]
        if (inQuote) {
            if (ch === '\\') { i++; continue }
            if (ch === '"') inQuote = false
            continue
        }
        if (ch === '"') { inQuote = true; continue }
        if (ch === '%' && line[i + 1] === '%') {
            return [line.slice(0, i).trim(), line.slice(i)]
        }
    }
    return [line.trim(), '']
}

const FLOW_ARROW_TOKEN = /-\.->|-->|==>|=>|->|---|--/g

/** 在引号外切分箭头记号：返回 [片段...]，片段为引号外箭头之间的文本 */
function splitFlowStatement(stmt: string): string[] {
    const parts: string[] = []
    let inQuote = false
    let last = 0
    FLOW_ARROW_TOKEN.lastIndex = 0
    for (let i = 0; i < stmt.length; i++) {
        const ch = stmt[i]
        if (inQuote) {
            if (ch === '\\') { i++; continue }
            if (ch === '"') inQuote = false
            continue
        }
        if (ch === '"') { inQuote = true; continue }
        FLOW_ARROW_TOKEN.lastIndex = i
        const m = FLOW_ARROW_TOKEN.exec(stmt)
        if (m && m.index === i) {
            parts.push(stmt.slice(last, i))
            i += m[0].length - 1
            last = i + 1
        }
    }
    parts.push(stmt.slice(last))
    return parts
}

interface FlowNodeDesc {
    id: string
    kind: FlowNodeKind | null
    text: string | null
    quoted: boolean
}

const FLOW_ID_RE = /^[A-Za-z0-9_][\w-]*/

/** 解析单个节点描述：`id(["text"])` / `id["text"]` / `id{"text"}` / `id[/"text"\/]` / `id>"text"]` / 裸 `id` */
function parseFlowNodeDesc(part: string): FlowNodeDesc | null {
    const s = part.trim()
    if (!s) return null
    const idMatch = FLOW_ID_RE.exec(s)
    if (!idMatch) return null
    const id = idMatch[0]
    const rest = s.slice(id.length).trim()

    const unquote = (inner: string): string => {
        const q = /^"((?:[^"\\]|\\.)*)"$/.exec(inner.trim())
        return q ? unescapeFlowQuoted(q[1]!) : inner.trim()
    }

    if (rest === '') return { id, kind: null, text: null, quoted: false }

    // 体育场形 id([text])（start/end）
    let m = /^\(\[(.*)\]\)$/.exec(rest)
    if (m) return { id, kind: 'start', text: unquote(m[1]!), quoted: true }
    m = /^\((.*)\)$/.exec(rest)
    if (m) return { id, kind: 'start', text: unquote(m[1]!), quoted: true }
    // 菱形 id{text}
    m = /^\{(.*)\}$/.exec(rest)
    if (m) return { id, kind: 'decision', text: unquote(m[1]!), quoted: true }
    // 平行四边形 id[/text/] 与 id[\text\]
    m = /^\[\/(.*)\/\]$/.exec(rest)
    if (m) return { id, kind: 'io', text: unquote(m[1]!), quoted: true }
    m = /^\\\[(.*?)\\\]$/.exec(rest)
    if (m) return { id, kind: 'io', text: unquote(m[1]!), quoted: true }
    // 旗形 id>text]
    m = /^>(.*)\]$/.exec(rest)
    if (m) return { id, kind: 'note', text: unquote(m[1]!), quoted: true }
    // 矩形 id[text]
    m = /^\[(.*)\]$/.exec(rest)
    if (m) return { id, kind: 'process', text: unquote(m[1]!), quoted: true }
    // 带引号裸文本（无形态）按官方语义仍属节点文本，保守忽略
    return null
}

const FLOW_SKIP_LINE_RE = /^(classDef|class|style|linkStyle|linkstyle|click|direction|initialize|init|autonumber|rect|loop|critical|option|par|and|end|accTitle|accDescr|title)\b/

/** 解析标准 Mermaid flowchart/graph 体为 FlowDocument（subgraph 壳、样式行忽略；`%%` 尾注保留身份） */
export function parseFlowchartBody(
    bodyLines: string[],
    meta: Record<string, unknown>,
    file: string,
): FlowDocument {
    const ann: FlowAnnotations = { pos: new Map(), kinds: new Map(), edgeIds: [] }
    const nodes: FlowNode[] = []
    const nodeIndex = new Map<string, FlowNode>()
    const edges: FlowEdge[] = []

    const ensureNode = (desc: FlowNodeDesc): FlowNode => {
        const existing = nodeIndex.get(desc.id)
        if (existing) {
            // 后到的显式形态定义可补全裸引用节点
            if (desc.kind !== null && (existing.kind === 'process') && existing.text === existing.id) {
                existing.kind = desc.kind
                if (desc.text !== null) existing.text = desc.text
            }
            return existing
        }
        const node: FlowNode = {
            id: desc.id,
            kind: desc.kind ?? 'process',
            text: desc.text ?? desc.id,
        }
        nodes.push(node)
        nodeIndex.set(desc.id, node)
        return node
    }

    let headerSeen = false
    let subgraphDepth = 0

    for (let idx = 0; idx < bodyLines.length; idx++) {
        const rawLine = bodyLines[idx]!.replace(/\t/g, '  ')
        const trimmed = rawLine.trim()
        if (!trimmed) continue

        // 整行 `%%` 注释：仅消费 @pos/@kind/@edge 标记
        if (trimmed.startsWith('%%')) {
            parseFlowAnnotations(trimmed, ann)
            continue
        }

        const [stmt, comment] = splitFlowLineComment(rawLine)
        if (comment) parseFlowAnnotations(comment, ann)
        if (!stmt) continue

        // 图头：flowchart <dir> / graph <dir>（可缺省方向）
        if (!headerSeen && /^(flowchart|graph)\b/.test(stmt)) {
            headerSeen = true
            continue
        }
        if (/^subgraph\b/.test(stmt)) {
            subgraphDepth++
            continue
        }
        if (/^end\b/.test(stmt)) {
            if (subgraphDepth > 0) subgraphDepth--
            continue
        }
        if (FLOW_SKIP_LINE_RE.test(stmt)) continue

        // 标签箭头规整：`-- label -->` → `-->|label|`（引号内不处理）
        const normalized = normalizeLabeledArrows(stmt)

        const parts = splitFlowStatement(normalized)
        if (parts.length <= 1) {
            const desc = parseFlowNodeDesc(parts[0] ?? '')
            if (desc) ensureNode(desc)
            continue
        }

        let prevNode: FlowNode | null = null
        let pendingLabel: string | undefined
        for (const partRaw of parts) {
            let part = partRaw
            let label: string | undefined
            // 片段前置 `|label|`（上一条箭头的标签）
            const pipe = /^\|\s*(.*?)\s*\|/.exec(part)
            if (pipe) {
                const inner = pipe[1] ?? ''
                label = inner.startsWith('"') && inner.endsWith('"') && inner.length >= 2
                    ? unescapeFlowQuoted(inner.slice(1, -1))
                    : inner
                part = part.slice(pipe[0].length)
            }
            const effectiveLabel = label ?? pendingLabel
            pendingLabel = undefined
            const desc = parseFlowNodeDesc(part)
            if (!desc) continue
            const node = ensureNode(desc)
            if (prevNode) {
                edges.push({ id: '', from: prevNode.id, to: node.id, ...(effectiveLabel !== undefined && effectiveLabel !== '' ? { label: effectiveLabel } : {}) })
            }
            prevNode = node
        }
    }

    // 应用尾注身份
    for (const node of nodes) {
        const pos = ann.pos.get(node.id)
        if (pos) node.position = { x: pos.x, y: pos.y }
        const kind = ann.kinds.get(node.id)
        if (kind) node.kind = kind
    }
    let edgeIdIdx = 0
    for (const edge of edges) {
        const annotated = ann.edgeIds[edgeIdIdx]
        edge.id = annotated ?? genUuid()
        edgeIdIdx++
    }

    if (nodes.length === 0) {
        throw new Error(`无效的 Unimap 文件（flowchart 缺少节点）: ${file}`)
    }

    // 文档组装（与 mindmap 相同的自愈规则）
    const theme = strOf(meta.theme)
    if (theme && !['light', 'dark', 'fresh'].includes(theme)) {
        throw new Error(`无效的 Unimap 文件（theme 非法: ${theme}）: ${file}`)
    }
    const now = Date.now()
    const createdAt = numOf(meta.createdAt, now)
    const updatedAt = numOf(meta.updatedAt, createdAt)
    const version = strOf(meta.version)
    let docVersion = version ?? '1.0.0'
    if ('docVersion' in meta) {
        const dv = meta.docVersion
        docVersion = dv === null || dv === undefined ? '' : String(dv)
    }
    const doc: FlowDocument = {
        id: strOf(meta.id) ?? genUuid(),
        type: 'flowchart',
        name: strOf(meta.name) ?? (nodes[0]?.text ?? '未命名流程图'),
        nodes,
        edges,
        createdAt,
        updatedAt,
        version: docVersion,
    }
    if (docVersion === '') delete (doc as Partial<FlowDocument>).version
    if (theme && ['light', 'dark', 'fresh'].includes(theme)) doc.theme = theme as FlowDocument['theme']
    return doc
}

/** `-- label -->` / `-. label .->` / `== label ==>` 规整为带 `|label|` 形态（含引号的行不处理，避免破坏节点文本） */
function normalizeLabeledArrows(stmt: string): string {
    if (stmt.includes('"')) return stmt
    const quoteLabel = (label: string): string => `"${label.trim().replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
    let out = stmt
    out = out.replace(/(^|\s)--+\s+([^|]+?)\s+-+->/g, (_all, lead, label) => `${lead}-->|${quoteLabel(label)}|`)
    out = out.replace(/(^|\s)=+\s+([^|]+?)\s+=+>/g, (_all, lead, label) => `${lead}==>|${quoteLabel(label)}|`)
    out = out.replace(/(^|\s)\.-\s+([^|]+?)\s+\.->/g, (_all, lead, label) => `${lead}-.->|${quoteLabel(label)}|`)
    return out
}

// ---------- Mermaid 多图文档（MermaidDiagramDocument） ----------

/** 抽取 frontmatter 之后的 DSL 体（保留内部原文，仅剥离首部空行与尾部空白） */
function extractDslBody(lines: string[], bodyStart: number): string {
    return lines.slice(bodyStart).join('\n').replace(/^[ \t]*\n+/, '').replace(/\s+$/, '')
}

/** 从 DSL 体提取 `title <文本>` 行（含 `pie/gantt/journey/quadrantChart title <文本>` 头行内联形态）作为缺省文档名 */
function extractDiagramTitle(dsl: string): string | undefined {
    let m = /^\s*(?:accTitle\s+(?:\S.*)|title\s+(?:\S.*))$/m.exec(dsl)
    if (!m) {
        m = /^\s*(?:pie|gantt|journey|quadrantChart)\s+title\s+(\S.*)$/m.exec(dsl)
        if (m) {
            const text = m[1]!.trim()
            const unquoted = /^"(.*)"$/.exec(text)
            return (unquoted ? unquoted[1]! : text).trim() || undefined
        }
        return undefined
    }
    const line = m[0].trim()
    const text = line.startsWith('accTitle') ? line.slice('accTitle'.length).trim() : line.slice('title'.length).trim()
    const unquoted = /^"(.*)"$/.exec(text)
    return (unquoted ? unquoted[1]! : text).trim() || undefined
}

/** 组装 MermaidDiagramDocument（dsl 体保留原文） */
function buildMermaidDiagramDoc(
    dsl: string,
    kind: string,
    meta: Record<string, unknown>,
    file: string,
): MermaidDiagramDocument {
    const theme = strOf(meta.theme)
    if (theme && !['light', 'dark', 'fresh'].includes(theme)) {
        throw new Error(`无效的 Unimap 文件（theme 非法: ${theme}）: ${file}`)
    }
    const spec = mermaidDiagramKindSpec(kind)
    const now = Date.now()
    const createdAt = numOf(meta.createdAt, now)
    const updatedAt = numOf(meta.updatedAt, createdAt)
    const version = strOf(meta.version)
    let docVersion = version ?? '1.0.0'
    if ('docVersion' in meta) {
        const dv = meta.docVersion
        docVersion = dv === null || dv === undefined ? '' : String(dv)
    }
    const name = strOf(meta.name) ?? extractDiagramTitle(dsl) ?? spec?.displayName ?? kind
    const doc: MermaidDiagramDocument = {
        id: strOf(meta.id) ?? genUuid(),
        type: 'diagram',
        diagramKind: kind,
        name,
        dsl,
        createdAt,
        updatedAt,
        version: docVersion,
    }
    if (docVersion === '') delete (doc as Partial<MermaidDiagramDocument>).version
    if (theme && ['light', 'dark', 'fresh'].includes(theme)) doc.theme = theme as MermaidDiagramDocument['theme']
    return doc
}


/** 将导图文档（或完整包装）序列化为统一 DSL 文本 */
export function serializeUmDsl(
    input: AnyDocument | UmFile,
    options: SerializeUmDslOptions = {}
): string {
    const wrapper = isUmWrapper(input)
    const doc = (wrapper ? input.document : input) as AnyDocument
    const app = options.app ?? (wrapper ? input.app : undefined) ?? 'Unimap'
    const version = options.version ?? (wrapper ? input.version : undefined) ?? '1.0.0'
    const wrapperCreated = wrapper ? input.created : (doc as MindMapDocument).createdAt
    const modified = options.modified ?? (wrapper ? input.modified : (doc as MindMapDocument).updatedAt)

    const fm: Array<[string, unknown]> = [
        ['app', app],
        ['version', version],
    ]

    if (isFlowDocument(doc)) {
        fm.push(
            ['type', 'flowchart'],
            ['id', doc.id],
            ['name', doc.name],
        )
        if (doc.theme !== undefined) fm.push(['theme', doc.theme])
        fm.push(
            ['createdAt', doc.createdAt],
            ['updatedAt', doc.updatedAt],
        )
        if (doc.version !== undefined && doc.version !== version) {
            fm.push(['docVersion', doc.version === undefined ? null : doc.version])
        }
        if (wrapperCreated !== doc.createdAt) fm.push(['created', wrapperCreated])
        if (modified !== doc.updatedAt) fm.push(['modified', modified])
        const head = fm.map(([k, v]) => `${k}: ${yamlScalar(v)}`).join('\n')
        return `---\n${head}\n---\n\n${serializeFlowchartBody(doc)}`
    }

    if (isMermaidDiagramDocument(doc)) {
        fm.push(
            ['type', 'diagram'],
            ['diagramKind', doc.diagramKind],
            ['id', doc.id],
            ['name', doc.name],
        )
        if (doc.theme !== undefined) fm.push(['theme', doc.theme])
        fm.push(
            ['createdAt', doc.createdAt],
            ['updatedAt', doc.updatedAt],
        )
        if (doc.version !== undefined && doc.version !== version) {
            fm.push(['docVersion', doc.version === undefined ? null : doc.version])
        }
        if (wrapperCreated !== doc.createdAt) fm.push(['created', wrapperCreated])
        if (modified !== doc.updatedAt) fm.push(['modified', modified])
        const head = fm.map(([k, v]) => `${k}: ${yamlScalar(v)}`).join('\n')
        const body = doc.dsl ? `${doc.dsl.replace(/\s+$/, '')}\n` : ''
        return `---\n${head}\n---\n\n${body}`
    }

    const mind = doc as MindMapDocument
    if (mind.type !== undefined) fm.push(['type', 'mindmap'])
    fm.push(['id', mind.id])
    if (mind.root?.id !== undefined) fm.push(['rootId', mind.root.id])
    if (mind.name !== undefined) fm.push(['name', mind.name])
    if (mind.layout !== undefined) fm.push(['layout', mind.layout])
    if (mind.theme !== undefined) fm.push(['theme', mind.theme])
    if (mind.connectionStyle !== undefined) fm.push(['connectionStyle', mind.connectionStyle])
    if (mind.rainbowBranch !== undefined) fm.push(['rainbowBranch', mind.rainbowBranch])
    if (mind.lastCodeLanguage !== undefined) fm.push(['lastCodeLanguage', mind.lastCodeLanguage])
    // 文档版本与包装版本不一致（或缺失）时显式落盘，保证 100% 无损往返
    if (mind.version !== version) fm.push(['docVersion', mind.version === undefined ? null : mind.version])
    if (mind.createdAt !== undefined) fm.push(['createdAt', mind.createdAt])
    if (mind.updatedAt !== undefined) fm.push(['updatedAt', mind.updatedAt])
    if (wrapperCreated !== mind.createdAt) fm.push(['created', wrapperCreated])
    if (modified !== mind.updatedAt) fm.push(['modified', modified])

    const head = fm.map(([k, v]) => `${k}: ${yamlScalar(v)}`).join('\n')
    const tree: string[] = []
    if (mind.root) serializeTree(mind.root, 0, tree)
    const body = tree.length ? `\nmindmap\n${tree.join('\n')}\n` : '\nmindmap\n'
    return `---\n${head}\n---\n${body}`
}

// ---------- 解析 ----------

interface RawDirective {
    name: string
    params: string | null
}

/** 从 openIdx（指向 `(`）扫描平衡括号参数（跳过字符串字面量内容） */
function scanBalanced(s: string, openIdx: number): { params: string; next: number } {
    let depth = 0
    let inString = false
    for (let i = openIdx; i < s.length; i++) {
        const ch = s[i]
        if (inString) {
            if (ch === '\\') { i++; continue }
            if (ch === '"') inString = false
            continue
        }
        if (ch === '"') { inString = true; continue }
        if (ch === '(') { depth++; continue }
        if (ch === ')') {
            depth--
            if (depth === 0) return { params: s.slice(openIdx + 1, i), next: i + 1 }
            continue
        }
    }
    return { params: s.slice(openIdx + 1), next: s.length }
}

function parseStyleDsl(params: string): NodeStyle {
    const style: Record<string, unknown> = {}
    const numKeys = new Set(['fontSize', 'borderWidth'])
    for (const seg of params.split(';')) {
        const piece = seg.trim()
        if (!piece) continue
        const eq = piece.indexOf(':')
        if (eq <= 0) continue
        const key = piece.slice(0, eq).trim()
        const value = piece.slice(eq + 1).trim()
        if (!key || value === '') continue
        if (numKeys.has(key) && /^-?\d+(\.\d+)?$/.test(value)) {
            style[key] = parseFloat(value)
        } else {
            style[key] = value
        }
    }
    return style as NodeStyle
}

function parseRefDsl(params: string, file: string): Record<string, unknown> {
    const trimmed = params.trim()
    if (!trimmed) throw new Error(`无效的 Unimap 文件（::ref 参数为空）: ${file}`)
    if (!trimmed.includes('=')) {
        // 裸 URI / 路径：规范化为 unidataset:// 指针
        const uri = /^[a-zA-Z][\w+.-]*:\/\//.test(trimmed) ? trimmed : `unidataset://${trimmed}`
        return { uri }
    }
    const ref: Record<string, unknown> = {}
    for (const seg of trimmed.split(';')) {
        const piece = seg.trim()
        if (!piece) continue
        const eq = piece.indexOf('=')
        if (eq <= 0) continue
        const key = piece.slice(0, eq).trim()
        if (!key) continue
        ref[key] = decodeURIComponent(piece.slice(eq + 1).trim())
    }
    return ref
}

export function parsePointerRefDsl(params: string, file: string): PointerRefSpec {
    const trimmed = params.trim()
    if (!trimmed) throw new Error(`无效的 Unimap 文件（::pref 参数为空）: ${file}`)
    if (!trimmed.includes('=')) {
        const pointerId = decodePrefComponent(trimmed)
        if (!pointerId) throw new Error(`无效的 Unimap 文件（::pref 缺少 pointerId）: ${file}`)
        return { pointerId, projection: 'card' }
    }

    let pointerId = ''
    let projection: PolymorphicProjection = 'card'
    let alias: string | undefined
    let parsedParams: Record<string, unknown> | undefined

    for (const seg of trimmed.split(';')) {
        const piece = seg.trim()
        if (!piece) continue
        const eq = piece.indexOf('=')
        if (eq <= 0) continue
        const key = piece.slice(0, eq).trim()
        if (!key) continue
        const rawVal = piece.slice(eq + 1).trim()
        const val = decodePrefComponent(rawVal)
        switch (key) {
            case 'id':
            case 'pointerId':
                pointerId = val
                break
            case 'projection':
                projection = isPolymorphicProjection(val) ? val : 'card'
                break
            case 'alias':
                alias = val
                break
            case 'params': {
                if (val) {
                    try {
                        const parsed = JSON.parse(val) as unknown
                        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                            parsedParams = parsed as Record<string, unknown>
                        }
                    } catch {
                        // 忽略非法 JSON params，保持容错解析
                    }
                }
                break
            }
        }
    }

    if (!pointerId) {
        throw new Error(`无效的 Unimap 文件（::pref 缺少 pointerId）: ${file}`)
    }
    const spec: PointerRefSpec = { pointerId, projection }
    if (alias !== undefined) spec.alias = alias
    if (parsedParams !== undefined) spec.params = parsedParams
    return spec
}

function ensureData(node: MindMapNode): Record<string, unknown> {
    if (!node.data) node.data = {}
    return node.data as Record<string, unknown>
}

function applyDirective(node: MindMapNode, d: RawDirective, file: string): void {
    const params = d.params
    switch (d.name) {
        case 'id': {
            const id = (params ?? '').trim()
            if (id) node.id = id
            break
        }
        case 'collapsed':
            node.isExpanded = false
            break
        case 'pos': {
            const m = /^\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*$/.exec(params ?? '')
            if (!m) throw new Error(`无效的 Unimap 文件（::pos 参数非法）: ${file}`)
            const x = parseFloat(m[1])
            const y = parseFloat(m[2])
            if (Number.isFinite(x) && Number.isFinite(y)) node.position = { x, y }
            break
        }
        case 'style':
            node.style = parseStyleDsl(params ?? '')
            break
        case 'code': {
            const language = (params ?? '').trim() || 'text'
            ensureData(node).code = { language }
            break
        }
        case 'math': {
            const trimmed = (params ?? '').trim()
            if (trimmed === '' || trimmed === 'display') {
                ensureData(node).math = { display: true }
            } else if (trimmed === 'inline') {
                ensureData(node).math = { display: false }
            } else {
                ensureData(node).math = decodeURIComponent(trimmed)
            }
            break
        }
        case 'progress': {
            const n = parseFloat((params ?? '').replace(/%$/, '').trim())
            if (Number.isFinite(n)) ensureData(node).progress = n
            break
        }
        case 'ref':
            ensureData(node).ref = parseRefDsl(params ?? '', file) as never
            break
        case 'pref':
            ensureData(node).pointerRef = parsePointerRefDsl(params ?? '', file)
            break
        case 'note':
            ensureData(node).note = decodeURIComponent((params ?? '').trim())
            break
        case 'link':
            ensureData(node).hyperlink = decodeURIComponent((params ?? '').trim())
            break
        case 'icon':
            ensureData(node).icon = decodeURIComponent((params ?? '').trim())
            break
        case 'priority': {
            const n = parseFloat((params ?? '').trim())
            if (Number.isFinite(n)) ensureData(node).priority = n
            break
        }
        case 'tags': {
            const raw = (params ?? '').trim()
            ensureData(node).tags = raw ? raw.split(',').map(t => decodeURIComponent(t.trim())) : []
            break
        }
        case 'summary': {
            const m = /^\s*(\d+)\s*-\s*(\d+)\s*:\s*([\s\S]*)$/.exec(params ?? '')
            if (m) node.summary = {
                startIndex: parseInt(m[1], 10),
                endIndex: parseInt(m[2], 10),
                text: decodeURIComponent(m[3]),
            }
            break
        }
        case 'data': {
            try {
                const extra = JSON.parse((params ?? '').trim()) as unknown
                if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
                    Object.assign(ensureData(node), extra)
                }
            } catch {
                throw new Error(`无效的 Unimap 文件（::data JSON 非法）: ${file}`)
            }
            break
        }
        default:
            // 未知指令忽略（向前兼容）
            break
    }
}

// ---------- 节点行解析（官方 Mermaid mindmap 语法超集） ----------

/** 剥离行内 `%%` 注释（引号与括号区域内不剥离；`a(a) %% comment` 仅顶层生效） */
function stripInlineComment(line: string): string {
    let depth = 0
    let inQuote = false
    for (let i = 0; i < line.length; i++) {
        const ch = line[i]
        if (inQuote) {
            if (ch === '\\') { i++; continue }
            if (ch === '"') inQuote = false
            continue
        }
        if (ch === '"') { inQuote = true; continue }
        if (ch === '(' || ch === '[' || ch === '{') { depth++; continue }
        if ((ch === ')' || ch === ']' || ch === '}') && depth > 0) { depth--; continue }
        if (ch === '%' && line[i + 1] === '%' && depth === 0) return line.slice(0, i).trimEnd()
    }
    return line
}

/** 找到第一个指令/类注解边界（`::name` / `:::`），跳过 `"..."` 引号字面量 */
function findTailStart(body: string): number {
    let inQuote = false
    for (let i = 0; i < body.length; i++) {
        const ch = body[i]
        if (inQuote) {
            if (ch === '\\') { i++; continue }
            if (ch === '"') inQuote = false
            continue
        }
        if (ch === '"') { inQuote = true; continue }
        if (ch === ':' && body[i + 1] === ':') return i
    }
    return body.length
}

interface ParsedTail {
    directives: RawDirective[]
    classes: string[]
}

/** 解析节点行尾注：`::directive(...)` 序列与 `:::class1 class2` 类注解 */
function parseTail(tail: string): ParsedTail {
    const directives: RawDirective[] = []
    const classes: string[] = []
    let i = 0
    while (i < tail.length) {
        while (i < tail.length && /\s/.test(tail[i])) i++
        if (i + 1 >= tail.length || tail[i] !== ':' || tail[i + 1] !== ':') break
        if (tail.startsWith(':::', i)) {
            const rest = tail.slice(i + 3)
            const next = rest.search(/::/) // 类名 token 不含冒号
            const tokenStr = next < 0 ? rest : rest.slice(0, next)
            for (const t of tokenStr.split(/\s+/)) if (t) classes.push(t)
            i = next < 0 ? tail.length : i + 3 + next
            continue
        }
        const m = /^::([a-zA-Z][\w-]*)/.exec(tail.slice(i))
        if (!m) break
        let j = i + m[0].length
        let params: string | null = null
        if (tail[j] === '(') {
            const scanned = scanBalanced(tail, j)
            params = scanned.params
            j = scanned.next
        }
        directives.push({ name: m[1]!, params })
        i = j
    }
    return { directives, classes }
}

/** 括号形态串匹配（open/close 整体包裹），返回形态名与内部文本 */
function matchShapeDelims(s: string): { shape: string; inner: string } | null {
    if (s === '') return null
    for (const [open, close, shape] of SHAPE_OPENERS) {
        if (s.length >= open.length + close.length && s.startsWith(open) && s.endsWith(close)) {
            return { shape, inner: s.slice(open.length, s.length - close.length) }
        }
    }
    return null
}

/** 形态内部文本解包：`"..."` 引用转义 + `` "`markdown`" `` 外层反引号剥离 */
function unquoteShapeInner(inner: string): string {
    const q = /^"((?:[^"\\]|\\.)*)"$/.exec(inner)
    if (!q) return inner
    let out = unescapeQuoted(q[1]!)
    const md = /^`([^`"]*)`$/.exec(out)
    if (md) out = md[1]!
    return out
}

interface NodeHead {
    text: string
    /** 括号形态隐含的 shape（rect/round/circle/cloud/bang/hexagon） */
    bracketShape?: NodeShape
    /** nodeWithId 提供的 id（`root` 字面量除外——它是 Unimap 根标记） */
    parsedId?: string
    /** id 是否为字面量 `root` */
    rootLiteral: boolean
}

/** 解析节点行文本部分：Unimap 引用转义优先，其后按官方 nodeWithId/nodeWithoutId 语法 */
function parseNodeHead(head: string): NodeHead {
    // 1. Unimap 引用转义形态（保持既有 .um 文件 100% 无损往返）
    let m = /^root[ \t]*\(\["((?:[^"\\]|\\.)*)"\]\)$/.exec(head)
    if (m) return { text: unescapeQuoted(m[1]!), rootLiteral: true }
    m = /^\["((?:[^"\\]|\\.)*)"\]$/.exec(head)
    if (m) return { text: unescapeQuoted(m[1]!), rootLiteral: false }
    // 2. 通用 nodeWithId：id + 括号形态（id 与形态起始符直接相邻，不含空白）
    const idMatch = /^[^\s()[\]{}"]+/.exec(head)
    if (idMatch) {
        const id = idMatch[0]!
        const shapeHit = matchShapeDelims(head.slice(id.length))
        if (shapeHit) {
            return {
                text: unquoteShapeInner(shapeHit.inner),
                bracketShape: shapeHit.shape as NodeShape,
                parsedId: id,
                rootLiteral: id === 'root',
            }
        }
        // 裸词（无括号形态）：整行即文本（Unimap 语义，不占用节点 id）
        return { text: head, rootLiteral: false }
    }
    // 3. nodeWithoutId：整行括号形态
    const shapeOnly = matchShapeDelims(head)
    if (shapeOnly) {
        return {
            text: unquoteShapeInner(shapeOnly.inner),
            bracketShape: shapeOnly.shape as NodeShape,
            rootLiteral: false,
        }
    }
    return { text: head, rootLiteral: false }
}

interface FencedBlock {
    lang: string
    lines: string[]
}

/** 收集全部围栏代码块 */
function collectFences(lines: string[]): Map<number, FencedBlock> {
    const byEnd = new Map<number, FencedBlock>()
    let i = 0
    while (i < lines.length) {
        const open = /^[ \t]*```(\S*)\s*$/.exec(lines[i])
        if (open) {
            const block: string[] = []
            let j = i + 1
            while (j < lines.length && !/^[ \t]*```+\s*$/.test(lines[j])) {
                block.push(lines[j])
                j++
            }
            byEnd.set(j, { lang: open[1] ?? '', lines: block })
            i = j + 1
        } else {
            i++
        }
    }
    return byEnd
}

function numOf(v: unknown, fallback: number): number {
    if (typeof v === 'number' && Number.isFinite(v)) return v
    if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v)
    return fallback
}

function strOf(v: unknown): string | undefined {
    return typeof v === 'string' && v !== '' ? v : undefined
}

/** 解析统一 DSL 文本为 .um 包装（含结构校验与身份自愈） */
export function parseUmDsl(raw: string, file = '<unknown>'): UmFile {
    const text = (raw ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
    const lines = text.split('\n')

    // 1. frontmatter 抽取
    let start = 0
    while (start < lines.length && !lines[start].trim()) start++
    let meta: Record<string, unknown> = {}
    let bodyStart = start
    if (lines[start] === '---') {
        let end = start + 1
        while (end < lines.length && lines[end] !== '---' && lines[end] !== '...') end++
        if (end >= lines.length) throw new Error(`无效的 Unimap 文件（frontmatter 未闭合）: ${file}`)
        meta = parseFrontmatter(lines.slice(start + 1, end))
        bodyStart = end + 1
    }

    const app = strOf(meta.app) ?? 'Unimap'
    if (!VALID_DSL_APPS.has(app)) {
        throw new Error(`无效的 Unimap 文件（app 仅支持 Unimap / OneLook）: ${file}`)
    }
    const version = strOf(meta.version) ?? '1.0.0'
    const docType = strOf(meta.type)

    // 2. 流程图：frontmatter type=flowchart（标准 Mermaid 体；旧版 json 围栏向下兼容）
    if (docType === 'flowchart') {
        const fences = collectFences(lines.slice(bodyStart))
        const jsonFence = Array.from(fences.values()).find(f => f.lang === 'json') ??
            Array.from(fences.values())[0]
        if (jsonFence) {
            try {
                const flow = JSON.parse(jsonFence.lines.join('\n')) as FlowDocument
                if (isFlowDocument(flow)) {
                    return {
                        version,
                        app,
                        created: numOf(meta.created, flow.createdAt),
                        modified: numOf(meta.modified, flow.updatedAt),
                        document: flow,
                    }
                }
            } catch {
                // 围栏内容非法 → 回落标准 Mermaid 体解析
            }
        }
        const flowDoc = parseFlowchartBody(lines.slice(bodyStart), meta, file)
        return {
            version,
            app,
            created: numOf(meta.created, flowDoc.createdAt),
            modified: numOf(meta.modified, flowDoc.updatedAt),
            document: flowDoc,
        }
    }

    // 2b. 通用 Mermaid 多图：frontmatter type=diagram（diagramKind 显式或从体探测）
    if (docType === 'diagram') {
        const dsl = extractDslBody(lines, bodyStart)
        const kind = strOf(meta.diagramKind)
            ?? (dsl ? matchMermaidDiagramHeader(dsl.split('\n').find(l => l.trim() && !l.trim().startsWith('%%')) ?? '') : null)
        if (!kind || !mermaidDiagramKindSpec(kind)) {
            throw new Error(`无效的 Unimap 文件（未知 diagramKind）: ${file}`)
        }
        const diagramDoc = buildMermaidDiagramDoc(dsl, kind, meta, file)
        return {
            version,
            app,
            created: numOf(meta.created, diagramDoc.createdAt),
            modified: numOf(meta.modified, diagramDoc.updatedAt),
            document: diagramDoc,
        }
    }

    // 3. 图头定位与路由（mindmap / flowchart / 其它 Mermaid 多图）
    let i = bodyStart
    while (i < lines.length) {
        const t = lines[i].trim()
        if (!t || t.startsWith('%%') || t.startsWith('#')) { i++; continue }
        break
    }
    const headerLine = i < lines.length ? lines[i].trim() : ''
    const headerKind = headerLine ? matchMermaidDiagramHeader(headerLine) : null
    if (headerKind === 'flowchart') {
        const flowDoc = parseFlowchartBody(lines.slice(i), meta, file)
        return {
            version,
            app,
            created: numOf(meta.created, flowDoc.createdAt),
            modified: numOf(meta.modified, flowDoc.updatedAt),
            document: flowDoc,
        }
    }
    if (headerKind !== null && headerKind !== 'mindmap') {
        const diagramDoc = buildMermaidDiagramDoc(extractDslBody(lines, bodyStart), headerKind, meta, file)
        return {
            version,
            app,
            created: numOf(meta.created, diagramDoc.createdAt),
            modified: numOf(meta.modified, diagramDoc.updatedAt),
            document: diagramDoc,
        }
    }
    if (headerKind !== 'mindmap') {
        throw new Error(`无效的 Unimap 文件（缺少 mindmap 声明）: ${file}`)
    }
    i++

    // 4. 缩进栈建树（官方 Mermaid mindmap 语法超集：形态括号 / 装饰行 / 行内注释 / 混合缩进 / 围栏）
    type Fence = { marker: string; lang: string; start: number; indent: string }
    let pendingFence: Fence | null = null
    let originalLines: string[] | undefined

    const stack: Array<{ indent: number; node: MindMapNode }> = []
    let root: MindMapNode | null = null
    let rootHasExplicitId = false
    let lastNode: MindMapNode | null = null
    /** 文档内已占用的节点 id（::id 值与 nodeWithId id），保证 nodeWithId id 唯一 */
    const usedIds = new Set<string>()

    const attachFence = ({ start, lang, indent }: Fence, end: number): void => {
        if (!lastNode) return
        const data = ensureData(lastNode)
        const code = data.code as { language?: string } | undefined
        const language = code?.language ?? (lang || 'text')
        data.code = { language }
        originalLines ??= raw.replace(/^\uFEFF/, '').match(/[^\r\n]*(?:\r\n?|\n)|[^\r\n]+$/g) ?? []
        data.codeFence = originalLines.slice(start, end + 1).join('')
        // Keep an independently supplied cache for conflict inspection. The node text is its title.
        data.codeBlock ??= {
            path: '<inline>', language, startLine: 1,
            lines: lines.slice(start + 1, end).map(line => line.startsWith(indent) ? line.slice(indent.length) : line),
        }
    }

    for (; i < lines.length; i++) {
        const line = lines[i]
        const rawTrim = line.trim()
        if (!rawTrim) continue

        // 行首 tab 展开为 2 空格后计缩进
        const expanded = line.replace(/^\t+/, m => '  '.repeat(m.length))
        const indent = expanded.match(/^ */)![0].length

        if (pendingFence) {
            const marker = pendingFence.marker
            if (rawTrim.startsWith(marker) && [...rawTrim].every(ch => ch === marker[0])) {
                attachFence(pendingFence, i)
                pendingFence = null
            }
            continue
        }
        const opening = /^([ \t]*)(`{3,}|~{3,})[ \t]*(\S*)/.exec(line)
        if (opening) {
            pendingFence = { marker: opening[2], lang: opening[3], start: i, indent: opening[1] }
            continue
        }

        // 行内 `%%` 注释剥离（引号/括号区域内保留；`%%` 整行注释剥离后为空）
        const content = stripInlineComment(rawTrim)
        if (!content) continue
        if (content.startsWith('#')) continue

        // 独立装饰行：::icon(...) / :::class1 class2 / ::directive(...)
        // 附加到 lastNode，不创建节点、不动缩进栈（更深的子节点仍挂 lastNode）
        if (content.startsWith('::')) {
            if (lastNode) {
                const deco = parseTail(content)
                for (const d of deco.directives) applyDirective(lastNode, d, file)
                if (deco.classes.length) ensureData(lastNode).classes = deco.classes
            }
            continue
        }

        const tailStart = findTailStart(content)
        const head = content.slice(0, tailStart)
        const { directives, classes } = parseTail(content.slice(tailStart))
        const parsed = parseNodeHead(head)

        const node: MindMapNode = {
            id: genUuid(),
            text: parsed.text,
            children: [],
            isExpanded: true,
        }
        const hasIdDirective = directives.some(d => d.name === 'id')
        const styleDirective = directives.find(d => d.name === 'style')
        const explicitShape = styleDirective !== undefined
            && 'shape' in parseStyleDsl(styleDirective.params ?? '')
        for (const d of directives) applyDirective(node, d, file)
        if (classes.length) ensureData(node).classes = classes

        // 括号形态 → style.shape；根节点 root((x)) 的 circle 是 Unimap 根标记，抑制为无形状
        if (parsed.bracketShape && node.style?.shape === undefined) {
            const suppress = !stack.length && parsed.rootLiteral
                && parsed.bracketShape === 'circle' && !explicitShape
            if (!suppress) node.style = { ...(node.style ?? {}), shape: parsed.bracketShape }
        }

        // nodeWithId 的 id 落位：::id 优先；`root` 字面量为根标记不占用；文档内唯一
        let idAssigned = false
        if (!hasIdDirective && parsed.parsedId && !parsed.rootLiteral && !usedIds.has(parsed.parsedId)) {
            node.id = parsed.parsedId
            idAssigned = true
        }
        usedIds.add(node.id)

        while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop()
        if (!stack.length) {
            if (root) throw new Error(`无效的 Unimap 文件（存在多个根节点）: ${file}`)
            root = node
            rootHasExplicitId = hasIdDirective || idAssigned
        } else {
            const parent = stack[stack.length - 1].node
            node.parentId = parent.id
            parent.children.push(node)
        }
        stack.push({ indent, node })
        lastNode = node
    }
    if (pendingFence) {
        attachFence(pendingFence, lines.length)
    }

    if (!root) throw new Error(`无效的 Unimap 文件（mindmap 缺少根节点）: ${file}`)

    // 5. 文档组装与自愈
    const layout = strOf(meta.layout) ?? 'mind'
    const theme = strOf(meta.theme) ?? 'light'
    const connectionStyle = strOf(meta.connectionStyle)
    if (!['mind', 'tree', 'fishbone', 'org'].includes(layout)) {
        throw new Error(`无效的 Unimap 文件（layout 非法: ${layout}）: ${file}`)
    }
    if (!['light', 'dark', 'fresh'].includes(theme)) {
        throw new Error(`无效的 Unimap 文件（theme 非法: ${theme}）: ${file}`)
    }
    if (connectionStyle && !['curve', 'straight', 'polyline'].includes(connectionStyle)) {
        throw new Error(`无效的 Unimap 文件（connectionStyle 非法: ${connectionStyle}）: ${file}`)
    }
    // rootId 仅在根节点未显式携带 ::id(...) 时兜底（::id 优先级更高）
    const rootId = strOf(meta.rootId)
    if (rootId && !rootHasExplicitId) root.id = rootId

    const now = Date.now()
    const createdAt = numOf(meta.createdAt, now)
    const updatedAt = numOf(meta.updatedAt, createdAt)
    // 文档版本：docVersion 显式存在（含 null = 原文档缺失该字段）时以其为准
    let docVersion = version
    if ('docVersion' in meta) {
        const dv = meta.docVersion
        docVersion = dv === null || dv === undefined ? '' : String(dv)
    }
    const doc: MindMapDocument = {
        id: strOf(meta.id) ?? genUuid(),
        name: strOf(meta.name) ?? (root.text || '未命名导图'),
        root,
        layout: layout as MindMapDocument['layout'],
        theme: theme as MindMapDocument['theme'],
        createdAt,
        updatedAt,
        version: docVersion,
    }
    if (docVersion === '') delete (doc as Partial<MindMapDocument>).version
    if (docType === 'mindmap') doc.type = 'mindmap'
    if (connectionStyle) doc.connectionStyle = connectionStyle as MindMapDocument['connectionStyle']
    if (meta.rainbowBranch !== undefined) doc.rainbowBranch = Boolean(meta.rainbowBranch)
    const lastCodeLanguage = strOf(meta.lastCodeLanguage)
    if (lastCodeLanguage) doc.lastCodeLanguage = lastCodeLanguage

    return {
        version,
        app,
        created: numOf(meta.created, createdAt),
        modified: numOf(meta.modified, updatedAt),
        document: doc,
    }
}
