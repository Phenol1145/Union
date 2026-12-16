import { DatasetCategory, MatchContext, ScoredEntity, TriggerKind, VaultEntity } from './types'
import { formatMarkdownReference } from './unidatasetProtocol'
import { VaultIndex } from './vaultIndex'

/**
 * 前缀解析纯逻辑（支持独立单测，不依赖 vscode 运行时）
 */
export function parseMatchContext(lineText: string, cursorChar: number): MatchContext | null {
    if (cursorChar <= 0) return null
    const textBefore = lineText.slice(0, cursorChar)

    // 1. 双中括号 Wikilink: [[query 或 [[category:query
    const wikilinkMatch = textBefore.match(/\[\[([^\]]*)$/)
    if (wikilinkMatch && wikilinkMatch.index !== undefined) {
        const fullInside = wikilinkMatch[1]
        let categoryFilter: DatasetCategory | undefined
        let query = fullInside

        // 检查内部是否有分类前缀，如 [[grp:attention 或 [[lit:vaswani
        const colonIdx = fullInside.indexOf(':')
        if (colonIdx > 0) {
            const prefix = fullInside.slice(0, colonIdx).toLowerCase()
            const rest = fullInside.slice(colonIdx + 1)
            const mapped = mapAbbrToCategory(prefix)
            if (mapped) {
                categoryFilter = mapped
                query = rest
            }
        }

        return {
            triggerKind: 'wikilink',
            query,
            categoryFilter,
            startColumn: wikilinkMatch.index,
            endColumn: cursorChar,
        }
    }

    // 2. 标签与大纲触发: #tag
    const tagMatch = textBefore.match(/#([a-zA-Z0-9_\u4e00-\u9fa5\-]*)$/)
    if (tagMatch && tagMatch.index !== undefined) {
        // 确保前面不是字母或转义符
        const charBefore = tagMatch.index > 0 ? textBefore[tagMatch.index - 1] : ' '
        if (/\s|[\(\[\{<]/.test(charBefore) || tagMatch.index === 0) {
            return {
                triggerKind: 'tag',
                query: tagMatch[1],
                categoryFilter: undefined,
                startColumn: tagMatch.index,
                endColumn: cursorChar,
            }
        }
    }

    // 3. 学术引文与人物/文献触发: @citekey
    const citeMatch = textBefore.match(/@([a-zA-Z0-9_\u4e00-\u9fa5\-]*)$/)
    if (citeMatch && citeMatch.index !== undefined) {
        const charBefore = citeMatch.index > 0 ? textBefore[citeMatch.index - 1] : ' '
        if (/\s|[\(\[\{<]/.test(charBefore) || citeMatch.index === 0) {
            return {
                triggerKind: 'citation',
                query: citeMatch[1],
                categoryFilter: 'literature',
                startColumn: citeMatch.index,
                endColumn: cursorChar,
            }
        }
    }

    // 4. 特殊分类缩写触发: grp:query, doc:query, tbl:query, code:query, lit:query, paper:query, card:query, deck:query
    const abbrMatch = textBefore.match(/\b(grp|doc|tbl|table|graph|code|lit|paper|card|deck):([a-zA-Z0-9_\u4e00-\u9fa5\-]*)$/i)
    if (abbrMatch && abbrMatch.index !== undefined) {
        const cat = mapAbbrToCategory(abbrMatch[1])
        if (cat) {
            return {
                triggerKind: 'abbreviation',
                query: abbrMatch[2],
                categoryFilter: cat,
                startColumn: abbrMatch.index,
                endColumn: cursorChar,
            }
        }
    }

    return null
}

export function mapAbbrToCategory(prefix: string): DatasetCategory | undefined {
    const p = prefix.toLowerCase()
    switch (p) {
        case 'grp':
        case 'graph':
        case 'graphs':
            return 'graphs'
        case 'doc':
        case 'docs':
            return 'docs'
        case 'tbl':
        case 'table':
        case 'tables':
            return 'tables'
        case 'code':
            return 'code'
        case 'lit':
        case 'literature':
        case 'paper':
        case 'papers':
            return 'literature'
        case 'card':
        case 'cards':
        case 'deck':
        case 'decks':
            return 'cards'
        default:
            return undefined
    }
}

export interface CandidateItem {
    label: string
    category: DatasetCategory
    insertText: string
    detail: string
    documentation: string
    filterText: string
    sortText: string
    entity: VaultEntity
    startColumn: number
    endColumn: number
}

/**
 * 补全计算核心引擎（独立于 vscode）
 */
export class TurboCompletionEngine {
    constructor(private readonly vaultIndex: VaultIndex) {}

    public computeCandidates(lineText: string, cursorChar: number): CandidateItem[] {
        const match = parseMatchContext(lineText, cursorChar)
        if (!match) return []

        const scored = this.vaultIndex.search(match.query, match.categoryFilter)
        return scored.map((item, idx) => {
            const ent = item.entity
            const insertText = formatMarkdownReference(ent)
            const sortKey = (1000 - item.score).toString().padStart(4, '0') + `_${idx}`

            const docLines = [
                `### [${ent.category.toUpperCase()}] ${ent.title}`,
                ``,
                `**URI**: \`${ent.uri}\``,
                ent.subtitle ? `> ${ent.subtitle}` : '',
                ent.tags && ent.tags.length > 0 ? `**Tags**: ${ent.tags.map(t => '`#' + t + '`').join(' ')}` : '',
                ``,
                `*UniDit 极速实体绑定引用*`,
            ].filter(Boolean)

            return {
                label: ent.title,
                category: ent.category,
                insertText,
                detail: `[${ent.category}] ${ent.uri}`,
                documentation: docLines.join('\n'),
                filterText: `${match.query} ${ent.title} ${ent.tags?.join(' ') || ''}`,
                sortText: sortKey,
                entity: ent,
                startColumn: match.startColumn,
                endColumn: match.endColumn,
            }
        })
    }
}
