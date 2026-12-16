/**
 * 标识符在线抓取：DOI → UniEngine Gateway (`quote.resolveDoi`) 优先，离线回退 CrossRef；
 * arXiv ID → UniEngine Gateway (`quote.resolveArxiv`) 优先，离线回退 arXiv API。
 * fetch 与 parse 分离，parse 是纯函数便于离线测试。
 */
import type { SourceAuthor, SourceEntry, SourceType } from './types'
import { gatewayVol } from '@/services/gatewayVol'

interface GatewayQuotePaper {
  title?: string
  authors?: string[]
  year?: number | string
  venue?: string
  itemType?: string
  doi?: string
  arxivId?: string
  url?: string
  abstract?: string
  citeKey?: string
}

const DIRECT_SOURCE_TYPES = new Set<SourceType>([
  'article',
  'book',
  'chapter',
  'conference',
  'thesis',
  'preprint',
  'other',
])

function parseAuthorName(raw: string): SourceAuthor {
  const full = raw.trim()
  if (!full) return { family: '', given: '', full: '' }
  if (full.includes(',')) {
    const [family, ...rest] = full.split(',')
    return { family: family.trim(), given: rest.join(',').trim(), full }
  }
  const tokens = full.split(/\s+/).filter(Boolean)
  if (tokens.length > 1) {
    return { family: tokens[tokens.length - 1], given: tokens.slice(0, -1).join(' '), full }
  }
  return { family: full, given: '', full }
}

/** UniEngine `quote.resolveDoi` / `quote.resolveArxiv` 响应 → SourceEntry */
export function parseGatewayQuotePaper(
  paper: GatewayQuotePaper,
  fallback: { doi?: string; arxivId?: string; origin: string },
  makeId: () => string,
): Omit<SourceEntry, 'createdAt' | 'updatedAt'> {
  const title = (paper.title ?? '').trim()
  if (!title) throw new Error('Gateway quote 响应缺少标题')
  const rawType = (paper.itemType ?? '').trim()
  const mappedType: SourceType = DIRECT_SOURCE_TYPES.has(rawType as SourceType)
    ? (rawType as SourceType)
    : CROSSREF_TYPE_MAP[rawType] ?? (fallback.arxivId ? 'preprint' : 'other')
  const parsedYear = typeof paper.year === 'number'
    ? paper.year
    : typeof paper.year === 'string' && /^\d{4}$/.test(paper.year.trim())
      ? Number(paper.year.trim())
      : null
  const doi = paper.doi ? normalizeDoi(paper.doi) : (fallback.doi ?? '')
  const arxivId = paper.arxivId ? normalizeArxivId(paper.arxivId) : (fallback.arxivId ?? '')
  const defaultUrl = doi
    ? `https://doi.org/${doi}`
    : arxivId
      ? `https://arxiv.org/abs/${arxivId}`
      : ''
  return {
    id: makeId(),
    key: (paper.citeKey ?? arxivId ?? '').trim(),
    type: mappedType,
    title,
    authors: Array.isArray(paper.authors) ? paper.authors.map(parseAuthorName).filter(a => a.full.length > 0) : [],
    year: typeof parsedYear === 'number' && Number.isFinite(parsedYear) && parsedYear > 0 ? parsedYear : null,
    venue: (paper.venue ?? '').trim(),
    doi,
    arxivId,
    url: (paper.url ?? defaultUrl).trim(),
    abstract: (paper.abstract ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
    origin: fallback.origin,
    raw: JSON.stringify(paper),
  }
}

// ---------- DOI ----------

export function normalizeDoi(input: string): string {
  return input
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[.。]+$/g, '')
}

/** 从任意文本里识别 DOI（供粘贴板/未来 PDF 文本流使用） */
export function extractDoi(text: string): string | null {
  const m = /\b10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+/.exec(text)
  return m ? normalizeDoi(m[0]) : null
}

interface CrossRefMessage {
  type?: string
  title?: string[]
  author?: Array<{ family?: string; given?: string }>
  issued?: { 'date-parts'?: number[][] }
  'container-title'?: string[]
  DOI?: string
  URL?: string
  abstract?: string
}

const CROSSREF_TYPE_MAP: Record<string, SourceType> = {
  'journal-article': 'article', 'journal-issue': 'article',
  book: 'book', 'book-series': 'book', 'book-set': 'book', 'monograph': 'book',
  'book-chapter': 'chapter', 'book-section': 'chapter',
  'proceedings-article': 'conference', 'proceedings': 'conference',
  dissertation: 'thesis', thesis: 'thesis',
  'posted-content': 'preprint',
}

/** CrossRef /works/{doi} 响应 → SourceEntry（message 字段直取） */
export function parseCrossRefWork(json: unknown, doi: string, makeId: () => string): Omit<SourceEntry, 'createdAt' | 'updatedAt'> {
  const msg = (json as { message?: CrossRefMessage }).message ?? {}
  const authors: SourceAuthor[] = (msg.author ?? []).map(a => ({
    family: a.family ?? '',
    given: a.given ?? '',
    full: `${a.family ?? ''}${a.given ? ' ' + a.given : ''}`.trim(),
  }))
  const year = msg.issued?.['date-parts']?.[0]?.[0]
  const title = (msg.title?.[0] ?? '').trim()
  if (!title) throw new Error('CrossRef 响应缺少标题（DOI 可能无效）')
  // CrossRef abstract 常带 JATS 标签（<jats:p> 等），剥掉
  const abstract = (msg.abstract ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  return {
    id: makeId(),
    key: '',
    type: CROSSREF_TYPE_MAP[msg.type ?? ''] ?? 'other',
    title,
    authors,
    year: typeof year === 'number' && year > 0 ? year : null,
    venue: (msg['container-title']?.[0] ?? '').trim(),
    doi: msg.DOI ?? doi,
    arxivId: '',
    url: msg.URL ?? `https://doi.org/${doi}`,
    abstract,
    origin: 'crossref',
    raw: JSON.stringify(msg),
  }
}

export async function fetchDoiMetadata(doi: string, makeId: () => string): Promise<Omit<SourceEntry, 'createdAt' | 'updatedAt'>> {
  const normalized = normalizeDoi(doi)
  if (!normalized) throw new Error('DOI 为空')
  if (gatewayVol.active) {
    try {
      const resolved = await gatewayVol.rpc<GatewayQuotePaper>('quote', 'resolveDoi', { doi: normalized })
      if (resolved && typeof resolved.title === 'string' && resolved.title.trim()) {
        return parseGatewayQuotePaper(resolved, { doi: normalized, origin: 'gateway-quote' }, makeId)
      }
    } catch {
      // Gateway 解析失败时回退直连 CrossRef
    }
  }
  const response = await fetch(`https://api.crossref.org/works/${encodeURIComponent(normalized)}`, {
    headers: { Accept: 'application/json' },
  })
  if (!response.ok) throw new Error(`CrossRef ${response.status}：DOI 未找到或网络异常`)
  return parseCrossRefWork(await response.json(), normalized, makeId)
}

// ---------- arXiv ----------

export function normalizeArxivId(input: string): string {
  return input
    .trim()
    .replace(/^https?:\/\/arxiv\.org\/(abs|pdf)\//i, '')
    .replace(/\.pdf$/i, '')
    .replace(/^arxiv:\s*/i, '')
    .replace(/v\d+$/i, '')
}

/** arXiv Atom 响应解析（正则式，浏览器/Node 通用，避免 DOMParser 依赖） */
export function parseArxivFeed(xml: string, makeId: () => string): Omit<SourceEntry, 'createdAt' | 'updatedAt'> {
  const entry = /<entry>([\s\S]*?)<\/entry>/.exec(xml)?.[1]
  if (!entry) throw new Error('arXiv 响应中没有 entry（ID 可能无效）')
  const tag = (name: string): string =>
    new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(entry)?.[1]?.trim() ?? ''
  const idUrl = tag('id') // https://arxiv.org/abs/2401.12345v2
  const rawId = idUrl.split('/abs/')[1] ?? ''
  const arxivId = rawId.replace(/v\d+$/, '')
  const title = tag('title').replace(/\s+/g, ' ').trim()
  const authors = [...entry.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>\s*<\/author>/g)]
    .map(m => {
      const full = m[1].trim()
      const tokens = full.split(' ').filter(Boolean)
      return tokens.length > 1
        ? { family: tokens[tokens.length - 1], given: tokens.slice(0, -1).join(' '), full }
        : { family: full, given: '', full }
    })
  const published = tag('published').slice(0, 4)
  const year = /^\d{4}$/.test(published) ? Number(published) : null
  const summary = tag('summary').replace(/\s+/g, ' ').trim()
  const comment = tag('arxiv:comment') || tag('comment')
  const journalRef = tag('arxiv:journal_ref') || tag('journal_ref')
  return {
    id: makeId(),
    key: arxivId,
    type: 'preprint',
    title,
    authors,
    year,
    venue: journalRef || comment || 'arXiv',
    doi: '',
    arxivId,
    url: idUrl || `https://arxiv.org/abs/${arxivId}`,
    abstract: summary,
    origin: 'arxiv',
    raw: xml.slice(0, 20000),
  }
}

export async function fetchArxivMetadata(arxivId: string, makeId: () => string): Promise<Omit<SourceEntry, 'createdAt' | 'updatedAt'>> {
  const normalized = normalizeArxivId(arxivId)
  if (!normalized) throw new Error('arXiv ID 为空')
  if (gatewayVol.active) {
    try {
      const resolved = await gatewayVol.rpc<GatewayQuotePaper>('quote', 'resolveArxiv', { arxivId: normalized })
      if (resolved && typeof resolved.title === 'string' && resolved.title.trim()) {
        return parseGatewayQuotePaper(resolved, { arxivId: normalized, origin: 'gateway-quote' }, makeId)
      }
    } catch {
      // Gateway 解析失败时回退直连 arXiv
    }
  }
  const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(normalized)}`
  const response = await fetch(url)
  if (!response.ok) throw new Error(`arXiv API ${response.status}`)
  return parseArxivFeed(await response.text(), makeId)
}
