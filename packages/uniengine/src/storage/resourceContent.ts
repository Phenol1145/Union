import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { Parser } from 'htmlparser2'
import { ContractError } from '@uni/platform-contracts'
import type { DatasetItem, TableColumnType, TableRow } from '@uni/unidataset'

export type ResourceKind = 'web' | 'file' | 'table' | 'note'
export type Content = { title: string; description: string; body: string }
const maxBytes = 8 * 1024 * 1024

export function valid(condition: unknown, path: string): asserts condition {
  if (!condition) throw new ContractError('INVALID_PARAMS', path, '资源参数无效')
}

export function validText(text: string, path: string, limit = maxBytes) {
  valid(typeof text === 'string' && text.trim() && !/[\0\ud800-\udfff]/u.test(text) &&
    Buffer.byteLength(text) <= limit, path)
}

export function hash(text: string) {
  return createHash('sha256').update(text).digest('hex')
}

export function webLocator(input: string) {
  validText(input, 'url', 8192)
  valid(URL.canParse(input), 'url')
  const url = new URL(input)
  valid(['https:', 'http:'].includes(url.protocol) && !url.username && !url.password, 'url')
  url.hash = ''
  return url.href
}

function html(text: string): Content {
  const hidden = new Set(['script', 'style', 'template', 'noscript', 'svg', 'iframe'])
  const segments: string[] = []
  const title: string[] = []
  let ignored = 0, inHead = false, inTitle = false, description = ''
  const parser = new Parser({
    onopentag(name, attrs) {
      if (ignored || hidden.has(name) || 'hidden' in attrs || attrs['aria-hidden'] === 'true') { ignored++; return }
      if (name === 'head') inHead = true
      if (name === 'title') inTitle = true
      if (name === 'meta' && attrs.name?.toLowerCase() === 'description') description = attrs.content ?? ''
    },
    ontext(value) {
      if (ignored) return
      if (inTitle) title.push(value)
      else if (!inHead) segments.push(value)
    },
    onclosetag(name) {
      if (ignored) { ignored--; return }
      if (name === 'head') inHead = false
      if (name === 'title') inTitle = false
      if (['p', 'br', 'div', 'li', 'tr', 'td', 'h1', 'h2', 'h3', 'section'].includes(name)) segments.push(' ')
    },
  })
  parser.end(text)
  return { title: title.join('').trim(), body: segments.join('').replace(/\s+/g, ' ').trim(), description }
}

// Keep ambiguous tables readable as original bytes. Resolve only explicit, stable row and column IDs.
function tableEnvelope(raw: string) {
  let doc
  try { doc = JSON.parse(raw) } catch { valid(false, 'table') }
  valid(doc?.kind === 'unistorage.table-db' && doc.version === 1 && doc.category === 'tables' &&
    !doc.systemTable && typeof doc.id === 'string' && doc.data && typeof doc.data === 'object', 'table')
  const title = doc.data.meta?.title ?? doc.name ?? doc.data.name ?? doc.id
  validText(title, 'table.title', 2048)
  return { id: doc.id, title, data: doc.data }
}

export function legacyTable(raw: string, selectedRows: string[]): DatasetItem<'tables'> {
  const { id, title, data } = tableEnvelope(raw)
  const payload = data.payload ?? data
  valid(Array.isArray(payload?.columns) && Array.isArray(payload?.rows), 'table.columns')
  if (data.meta) {
    valid(data.meta.category === 'tables' && data.meta.id === id, 'table.id')
    return data
  }
  const rows: TableRow[] = payload.rows.map((row: TableRow) => {
    valid(typeof row?.id === 'string' && row.id.trim(), 'table.rows')
    return { id: row.id, cells: row.cells ?? row, cellTypes: row.cellTypes }
  })
  const selected = new Set(selectedRows)
  const columns = payload.columns.map((column: { id: string; name?: string; key?: string; type?: TableColumnType } | string) => {
    const col = typeof column === 'string' ? { id: column } : column
    valid(typeof col?.id === 'string' && col.id.trim(), 'table.columns')
    const key = col.key ?? col.id
    const sample = rows.find(r => selected.has(r.id) && r.cells[key] != null)?.cells[key]
    const type = col.type ?? (typeof sample === 'number' ? 'number' : typeof sample === 'boolean' ? 'boolean' : 'text')
    return { id: col.id, label: col.name ?? col.id, type, key }
  })
  return {
    meta: { id, category: 'tables', title, version: 1, createdAt: 0, updatedAt: 0, schemaVersion: '1.0.0' },
    payload: { columns, rows },
  }
}

export type CellFormat = { row: string; column: string; kind: 'formula' | 'code'; language?: string }

export function selectedFormats({ payload }: DatasetItem<'tables'>, rows: string[], columns: string[]) {
  const result: CellFormat[] = []
  const records = new Map(payload.rows.map(row => [row.id, row]))
  const keys = new Map(payload.columns.map(column => [column.id, column.key]))
  for (const row of rows) {
    for (const column of columns) {
      const format = records.get(row)?.cellTypes?.[keys.get(column)!]
      if (format?.kind === 'formula') result.push({ row, column, kind: 'formula' })
      if (format?.kind === 'code' && typeof format.language === 'string') {
        result.push({ row, column, kind: 'code', language: format.language })
      }
    }
  }
  return result
}

export function parseContent(kind: ResourceKind, source: string, original: string, label: string): Content {
  if (kind === 'web' || (kind === 'file' && /\.html?$/i.test(source))) return html(original)
  if (kind === 'table') return { title: tableEnvelope(original).title, body: '', description: '' }
  return { title: kind === 'note' ? label : basename(source), body: original, description: '' }
}

export function localFile(root: string, path: string) {
  const forbidden = new ContractError('FORBIDDEN', 'path', '仅允许已授权目录内的普通文本文件')
  if (!/\.(?:md|txt|html?|ustd|um)$/i.test(path) || /[\\:\0]/.test(path) ||
    path.split('/').some(part => !part || part === '.' || part === '..')) throw forbidden
  try {
    const name = join(root, path)
    let stat
    try { stat = lstatSync(name) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
    if (!stat.isFile() || stat.nlink !== 1 || realpathSync(name) !== name || stat.size > maxBytes) throw forbidden
    const fd = openSync(name, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const before = fstatSync(fd, { bigint: true })
      if (Number(before.dev) !== stat.dev || Number(before.ino) !== stat.ino || before.nlink !== 1n) throw forbidden
      const bytes = readFileSync(fd)
      const after = fstatSync(fd, { bigint: true })
      if (after.mtimeNs !== before.mtimeNs || after.size !== BigInt(bytes.length)) throw forbidden
      const original = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      return {
        original, identity: [before.dev, before.ino, before.birthtimeNs].join(':'),
        kind: extname(path).toLowerCase() === '.ustd' ? 'table' as const : 'file' as const,
      }
    } finally { closeSync(fd) }
  } catch { throw forbidden }
}
