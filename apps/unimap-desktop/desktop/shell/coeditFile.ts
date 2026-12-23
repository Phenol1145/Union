import { sha256Hex } from '@/services/workbenchSession'

/** A browser handle is kept in memory only for the explicitly selected file. */
export interface MapBaseline {
  handle: FileSystemFileHandle
  source: string
  text: string
  start: number
  end: number
  size: number
  lastModified: number | null
  digest: string
}

export interface MapConflictDiagnostic {
  readonly stage: 'pre-write' | 'pre-commit' | 'post-write'
  readonly expectedSize: number
  readonly actualSize: number
  readonly expectedDigest: string
  readonly actualDigest: string
  readonly expectedLastModified: number | null
  readonly actualLastModified: number | null
}

export interface MapHandoffDraft {
  readonly fileName: string
  readonly mimeType: 'application/json'
  readonly content: string
  readonly size: number
  readonly digest: string
  readonly baseDigest: string
}

export class MapConflict extends Error {
  readonly code = 'REVISION_CONFLICT' as const
  readonly diagnostic?: MapConflictDiagnostic

  constructor(diagnostic?: MapConflictDiagnostic) {
    super('REVISION_CONFLICT · 文件已变化，请导出草稿或重新载入。')
    this.name = 'MapConflict'
    this.diagnostic = diagnostic
  }
}

interface FileSnapshot {
  source: string
  size: number
  lastModified: number | null
  digest: string
}

async function readSnapshot(handle: FileSystemFileHandle): Promise<FileSnapshot> {
  const file = await handle.getFile()
  // Keep any original BOM and reject invalid UTF-8 instead of rewriting it.
  const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())
  const rawMtime = (file as Partial<File>).lastModified
  const lastModified = typeof rawMtime === 'number' && Number.isFinite(rawMtime) ? rawMtime : null
  return {
    source,
    size: file.size,
    lastModified,
    digest: sha256Hex(source),
  }
}

function hasExternalModification(base: MapBaseline, current: FileSnapshot): boolean {
  if (current.source !== base.source) return true
  if (current.size !== base.size) return true
  if (current.digest !== base.digest) return true
  if (base.lastModified !== null && current.lastModified !== null && current.lastModified !== base.lastModified) {
    return true
  }
  return false
}

function conflictDiagnostic(
  stage: MapConflictDiagnostic['stage'],
  base: MapBaseline,
  current: Pick<FileSnapshot, 'size' | 'digest' | 'lastModified'>,
): MapConflictDiagnostic {
  return {
    stage,
    expectedSize: base.size,
    actualSize: current.size,
    expectedDigest: base.digest,
    actualDigest: current.digest,
    expectedLastModified: base.lastModified,
    actualLastModified: current.lastModified,
  }
}

// Locate exactly one direct property in an already validated JSON object.
// Editing one string token preserves unknown fields, large integers and formatting.
function property(source: string, objectStart: number, name: string) {
  const tokens = /"(?:\\.|[^"\\])*"|[{}[\]]/g
  tokens.lastIndex = objectStart + 1
  let value = -1
  let depth = 0
  for (let token; (token = tokens.exec(source));) {
    const ch = token[0][0]
    if (ch === '{' || ch === '[') depth++
    else if (ch === '}' || ch === ']') {
      if (depth === 0) break
      depth--
    } else if (depth === 0 && JSON.parse(token[0]) === name) {
      const separator = /\s*:\s*/y
      separator.lastIndex = tokens.lastIndex
      if (!separator.test(source)) continue
      if (value >= 0) throw new Error('导图字段重复，无法安全写入')
      value = separator.lastIndex
    }
  }
  if (value < 0) throw new Error('缺少导图字段')
  return value
}

export async function openMap(handle: FileSystemFileHandle): Promise<MapBaseline> {
  if (!/\.um$/i.test(handle.name)) throw new Error('请选择 .um 文件')
  const snapshot = await readSnapshot(handle)
  const { source, size, lastModified, digest } = snapshot
  const map = JSON.parse(source.replace(/^\uFEFF/, ''))
  const root = (map?.document ?? map)?.root
  const text = (root?.data ?? root)?.text
  if (typeof text !== 'string') throw new Error('无法识别导图根节点')
  const keys = [...(map.document ? ['document'] : []), 'root', ...(root.data ? ['data'] : []), 'text']
  const start = keys.reduce((pos, key) => property(source, pos, key), source.indexOf('{'))
  const match = /^"(?:\\.|[^"\\])*"/.exec(source.slice(start))
  if (!match || JSON.parse(match[0]) !== text) throw new Error('无法定位导图根节点')
  return { handle, source, text, start, end: start + match[0].length, size, lastModified, digest }
}

export function renderDraft(base: MapBaseline, text: string) {
  return base.source.slice(0, base.start) + JSON.stringify(text) + base.source.slice(base.end)
}

/** Build an explicit manual handoff copy without modifying the underlying handle. */
export function createHandoffDraft(base: MapBaseline, text: string): MapHandoffDraft {
  const content = renderDraft(base, text)
  const size = new Blob([content]).size
  return {
    fileName: base.handle.name.replace(/\.um$/i, '-draft.um'),
    mimeType: 'application/json',
    content,
    size,
    digest: sha256Hex(content),
    baseDigest: base.digest,
  }
}

export async function saveMap(base: MapBaseline, text: string) {
  const { handle } = base
  const draft = renderDraft(base, text)
  const preWrite = await readSnapshot(handle)
  if (hasExternalModification(base, preWrite)) {
    throw new MapConflict(conflictDiagnostic('pre-write', base, preWrite))
  }
  // The browser lock protects against other browser writers, not native tools.
  // Verify the original again after staging, immediately before the swap.
  const options = { keepExistingData: false, mode: 'exclusive' as const }
  const stream = await handle.createWritable(options)
  try {
    await stream.write(draft)
    const preCommit = await readSnapshot(handle)
    if (hasExternalModification(base, preCommit)) {
      throw new MapConflict(conflictDiagnostic('pre-commit', base, preCommit))
    }
    await stream.close()
  } catch (error) {
    await stream.abort().catch(() => undefined)
    throw error
  }
  const saved = await openMap(handle)
  if (saved.source !== draft) {
    throw new MapConflict(conflictDiagnostic('post-write', base, saved))
  }
  return saved
}
