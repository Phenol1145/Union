/** A browser handle is kept in memory only for the explicitly selected file. */
export interface MapBaseline {
  handle: FileSystemFileHandle
  source: string
  text: string
  start: number
  end: number
}

export class MapConflict extends Error {
  constructor() { super('REVISION_CONFLICT · 文件已变化，请导出草稿或重新载入。') }
}

async function read(handle: FileSystemFileHandle) {
  const file = await handle.getFile()
  // Keep any original BOM and reject invalid UTF-8 instead of rewriting it.
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())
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
  const source = await read(handle)
  const map = JSON.parse(source.replace(/^\uFEFF/, ''))
  const root = (map?.document ?? map)?.root
  const text = (root?.data ?? root)?.text
  if (typeof text !== 'string') throw new Error('无法识别导图根节点')
  const keys = [...(map.document ? ['document'] : []), 'root', ...(root.data ? ['data'] : []), 'text']
  const start = keys.reduce((pos, key) => property(source, pos, key), source.indexOf('{'))
  const match = /^"(?:\\.|[^"\\])*"/.exec(source.slice(start))
  if (!match || JSON.parse(match[0]) !== text) throw new Error('无法定位导图根节点')
  return { handle, source, text, start, end: start + match[0].length }
}

export function renderDraft(base: MapBaseline, text: string) {
  return base.source.slice(0, base.start) + JSON.stringify(text) + base.source.slice(base.end)
}

export async function saveMap(base: MapBaseline, text: string) {
  const { handle, source } = base
  const draft = renderDraft(base, text)
  if (await read(handle) !== source) throw new MapConflict()
  // The browser lock protects against other browser writers, not native tools.
  // Verify the original again after staging, immediately before the swap.
  const options = { keepExistingData: false, mode: 'exclusive' as const }
  const stream = await handle.createWritable(options)
  try {
    await stream.write(draft)
    if (await read(handle) !== source) throw new MapConflict()
    await stream.close()
  } catch (error) {
    await stream.abort().catch(() => undefined)
    throw error
  }
  const saved = await openMap(handle)
  if (saved.source !== draft) throw new MapConflict()
  return saved
}
