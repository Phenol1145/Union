/**
 * RIS 解析器：标签式格式（TY  - / AU  - / TI  - / ... / ER  -）。
 * 一条记录从 TY 开始到 ER 结束；常见标签映射到 SourceEntry。
 */
import type { SourceAuthor, SourceEntry, SourceType } from './types'

const RIS_TYPE_MAP: Record<string, SourceType> = {
  JOUR: 'article', JFULL: 'article', MGZN: 'article', NEWS: 'article',
  BOOK: 'book', SER: 'book',
  CHAP: 'chapter',
  CONF: 'conference', CPAPER: 'conference',
  THES: 'thesis',
  EJOUR: 'preprint', EPRINT: 'preprint', PREPRINT: 'preprint',
  GEN: 'other', ADVS: 'other', MAP: 'other', VIDEO: 'other', POD: 'other',
}

interface RisRecord {
  type: string
  tags: Record<string, string[]>
}

function pushTag(record: RisRecord, tag: string, value: string) {
  ;(record.tags[tag] ??= []).push(value.trim())
}

/** RIS 行格式：`TAG  - value`（两个空格 + 连字符）；续行以空格开头 */
export function parseRis(text: string): RisRecord[] {
  const records: RisRecord[] = []
  let current: RisRecord | null = null
  let lastTag: string | null = null

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\r$/, '')
    const m = /^([A-Z][A-Z0-9])  - ?(.*)$/.exec(line)
    if (m) {
      const tag = m[1]
      const value = m[2]
      if (tag === 'TY') {
        current = { type: value.trim().toUpperCase(), tags: {} }
        lastTag = null
        continue
      }
      if (!current) continue
      if (tag === 'ER') {
        records.push(current)
        current = null
        lastTag = null
        continue
      }
      pushTag(current, tag, value)
      lastTag = tag
      continue
    }
    // 续行
    if (current && lastTag && line.startsWith('  ') && line.trim()) {
      const list = current.tags[lastTag]
      if (list) list[list.length - 1] += ' ' + line.trim()
    }
  }
  if (current) records.push(current) // 缺 ER 的容错
  return records
}

function first(record: RisRecord, ...tags: string[]): string {
  for (const t of tags) {
    const v = record.tags[t]?.[0]
    if (v && v.trim()) return v.trim()
  }
  return ''
}

function all(record: RisRecord, ...tags: string[]): string[] {
  for (const t of tags) {
    const list = record.tags[t]
    if (list?.length) return list
  }
  return []
}

function risAuthor(raw: string): SourceAuthor {
  const cleaned = raw.trim()
  if (cleaned.includes(',')) {
    const idx = cleaned.indexOf(',')
    return { family: cleaned.slice(0, idx).trim(), given: cleaned.slice(idx + 1).trim(), full: cleaned }
  }
  const tokens = cleaned.split(' ').filter(Boolean)
  if (tokens.length <= 1) return { family: cleaned, given: '', full: cleaned }
  return { family: tokens[tokens.length - 1], given: tokens.slice(0, -1).join(' '), full: cleaned }
}

export function risToSource(record: RisRecord, makeId: () => string): Omit<SourceEntry, 'createdAt' | 'updatedAt'> {
  const yearText = first(record, 'PY', 'Y1', 'DA').match(/\d{4}/)?.[0]
  const doi = first(record, 'DO').replace(/^https?:\/\/doi\.org\//i, '')
  return {
    id: makeId(),
    key: first(record, 'ID') || '',
    type: RIS_TYPE_MAP[record.type] ?? 'other',
    title: first(record, 'T1', 'TI', 'CT'),
    authors: all(record, 'AU', 'A1').map(risAuthor),
    year: yearText ? Number(yearText) : null,
    venue: first(record, 'JF', 'JO', 'JA', 'T2', 'PB', 'CY'),
    doi,
    arxivId: '',
    url: first(record, 'UR'),
    abstract: first(record, 'N2', 'AB'),
    origin: 'ris',
    raw: JSON.stringify(record),
  }
}

export function looksLikeRis(text: string): boolean {
  return /^(TY  -|TY - )/m.test(text)
}
