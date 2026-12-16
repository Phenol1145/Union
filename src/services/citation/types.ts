/**
 * 信息源（文献）库的统一条目模型。
 * 各种格式（BibTeX / RIS / CSL-JSON / CrossRef / arXiv）都归一化为 SourceEntry；
 * 原始记录随条目保留，便于再导出与排错。
 */

export type SourceType =
  | 'article'
  | 'book'
  | 'chapter'
  | 'conference'
  | 'thesis'
  | 'preprint'
  | 'other'

export interface SourceAuthor {
  /** 解析出的姓；解析失败时为空、full 兜底 */
  family: string
  given: string
  /** 原始作者字符串 */
  full: string
}

export interface SourceEntry {
  id: string
  /** 导入时的引用键（bib key / RIS 无 / 生成） */
  key: string
  type: SourceType
  title: string
  authors: SourceAuthor[]
  year: number | null
  venue: string
  doi: string
  arxivId: string
  url: string
  abstract: string
  /** 归一化来源：bibtex | ris | csl-json | crossref | arxiv */
  origin: string
  /** 原始记录（按 origin 解释） */
  raw: string
  createdAt: number
  updatedAt: number
}

/** 画布角标的短引用文本："(Rudin, 1976)" / "(Knuth 等, 1997)" */
export function shortCitation(entry: Pick<SourceEntry, 'authors' | 'year'>): string {
  const first = entry.authors[0]
  const family = first?.family || first?.full || ''
  if (!family) return entry.year ? `(${entry.year})` : '(来源)'
  if (entry.authors.length > 1) return `(${family} 等, ${entry.year ?? 'n.d.'})`
  return `(${family}, ${entry.year ?? 'n.d.'})`
}
