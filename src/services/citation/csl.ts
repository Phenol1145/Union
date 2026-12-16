/**
 * CSL-JSON 解析器：Zotero/Mendeley 导出的 citation-style-language 数组格式，字段直取。
 */
import type { SourceAuthor, SourceEntry, SourceType } from './types'

const CSL_TYPE_MAP: Record<string, SourceType> = {
  'article-journal': 'article', 'article-magazine': 'article', 'article-newspaper': 'article',
  book: 'book', 'book-series': 'book',
  chapter: 'chapter',
  'paper-conference': 'conference', speech: 'conference',
  thesis: 'thesis',
  'article-eprint': 'preprint', manuscript: 'preprint', report: 'preprint',
}

interface CslAuthor { family?: string; given?: string; literal?: string }
interface CslDate { 'date-parts'?: number[][] }

export interface CslItem {
  id?: string | number
  type?: string
  title?: string
  author?: CslAuthor[]
  editor?: CslAuthor[]
  issued?: CslDate
  'container-title'?: string
  'publisher-place'?: string
  publisher?: string
  DOI?: string
  URL?: string
  abstract?: string
  genre?: string
}

function toAuthor(a: CslAuthor): SourceAuthor {
  if (a.literal) {
    const cleaned = a.literal.trim()
    const tokens = cleaned.split(' ').filter(Boolean)
    return tokens.length > 1
      ? { family: tokens[tokens.length - 1], given: tokens.slice(0, -1).join(' '), full: cleaned }
      : { family: cleaned, given: '', full: cleaned }
  }
  const family = (a.family ?? '').trim()
  const given = (a.given ?? '').trim()
  return { family, given, full: `${family}${given ? ' ' + given : ''}`.trim() }
}

function yearOf(issued?: CslDate): number | null {
  const y = issued?.['date-parts']?.[0]?.[0]
  return typeof y === 'number' && y > 0 ? y : null
}

export function cslToSource(item: CslItem, makeId: () => string): Omit<SourceEntry, 'createdAt' | 'updatedAt'> {
  const people = item.author?.length ? item.author : item.editor ?? []
  const doi = (item.DOI ?? '').replace(/^https?:\/\/doi\.org\//i, '')
  return {
    id: makeId(),
    key: String(item.id ?? ''),
    type: CSL_TYPE_MAP[item.type ?? ''] ?? 'other',
    title: (item.title ?? '').trim(),
    authors: (people ?? []).map(toAuthor),
    year: yearOf(item.issued),
    venue: (item['container-title'] ?? item.publisher ?? '').trim(),
    doi,
    arxivId: '',
    url: (item.URL ?? '').trim(),
    abstract: (item.abstract ?? '').trim(),
    origin: 'csl-json',
    raw: JSON.stringify(item),
  }
}

export function parseCslJson(text: string): CslItem[] {
  const parsed = JSON.parse(text)
  if (Array.isArray(parsed)) return parsed as CslItem[]
  if (parsed && Array.isArray((parsed as { items?: CslItem[] }).items)) {
    return (parsed as { items: CslItem[] }).items
  }
  throw new Error('不是 CSL-JSON（期望数组或 {items: [...]}）')
}

export function looksLikeCslJson(text: string): boolean {
  const t = text.trimStart()
  if (!t.startsWith('[') && !t.startsWith('{')) return false
  try {
    const parsed = JSON.parse(t)
    const items = Array.isArray(parsed) ? parsed : parsed?.items
    return Array.isArray(items) && items.length > 0 && typeof items[0] === 'object' && 'type' in items[0]
  } catch {
    return false
  }
}
