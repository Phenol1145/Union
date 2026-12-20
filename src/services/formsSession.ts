import { computed, reactive } from 'vue'
import { makeMapPointerUri, makeTableCellPointerUri, parsePointerUri } from '@uni/unidataset/pointer'
import {
  formatBasic, parseBasic, readSelectionMedium, type BasicType, type BasicValue, type ValueMedium,
} from '@uni/unidataset/medium'

export const sampleColumns = {
  label: { title: '名称', type: 'text' },
  count: { title: '计数', type: 'integer' },
  ratio: { title: '比率', type: 'number' },
  verified: { title: '已核对', type: 'boolean' },
  observed: { title: '观察日期', type: 'date' },
  missing: { title: '显式空值', type: 'null' },
} as const satisfies Record<string, { title: string; type: BasicType }>
type Column = keyof typeof sampleColumns

interface Content {
  text: string
  kind: string
  medium: ValueMedium & { source: NonNullable<ValueMedium['source']> }
}
interface Item extends Content { id: string }
interface Note extends Item { source: string; operation: string }
interface Cell extends Item { version: string }
interface Artifact extends Content {
  raw: string; converter: string; sha256: string; source: string; version: string; losses: string[]
}
interface Preview extends Content {
  operation: string
  target: 'notes'
  intent: 'insert'
  version: string
  inputVersion: string
  source: string
  nodeId: string
  losses: string[]
}
interface Receipt { id: string; operation: string; replayed?: boolean }

const pendingKey = 'union:workflow:pending'

function validBody(text: string) {
  return !!text.trim() && !text.includes('\0') && text.length <= 32768
}

// The display text and legacy kind must agree with a concrete, sourced value.
function validContent(item: Content) {
  try {
    const medium = readSelectionMedium(item.medium)
    return 'value' in medium && !!medium.source && item.kind === (medium.typeId ?? medium.value.type)
      && item.text === formatBasic(medium.value) && validBody(item.text)
  } catch { return false }
}

function validItems<T extends Item>(items: T[], check: (item: T) => boolean) {
  return Array.isArray(items)
    && items.every(item => validContent(item) && typeof item.id === 'string' && item.id.trim() && check(item))
    && new Set(items.map(item => item.id)).size === items.length
}

function sameValue(a: BasicValue, b: BasicValue) {
  return a.type === b.type && a.value === b.value
}

function validLosses(losses: string[]) {
  return Array.isArray(losses) && losses.every(value => typeof value === 'string')
}

async function sha256(raw: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('')
}

function pendingOperation() {
  try {
    const id = sessionStorage.getItem(pendingKey)
    return id && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ? id : ''
  } catch { return '' }
}

function mapSource(uri: string, nodeId: string) {
  const parsed = parsePointerUri(uri)
  return !!parsed && makeMapPointerUri(parsed.containerId, nodeId) === uri
}

function validReview(review: Preview, operation: string) {
  return validContent(review) && review.operation === operation && review.target === 'notes' && review.intent === 'insert'
    && [review.nodeId, review.source, review.version, review.inputVersion]
      .every(value => typeof value === 'string' && value.trim())
    && mapSource(review.source, review.nodeId) && review.source === review.medium.source.uri
    && review.inputVersion === review.medium.source.version
    && validLosses(review.losses)
}

const messages: Record<string, string> = {
  INVALID_FILE: '请选择 UTF-8 编码的 .um 文件，最大 1 MiB。',
  INVALID_INPUT: '请检查导图格式、节点正文和目标集合。',
  INVALID_VALUE: '内容与基本类型或来源不符，请核对原件和输入格式。',
  STALE_SOURCE: '来源已更新，请重新检索并选择单元格。',
  STALE_TARGET: '目标集合已更新，草稿已保留。请重新预览。',
  OPERATION_CONFLICT: '操作编号冲突，请核对目标记录后再重新预览。',
  NOT_FOUND: '未找到相应数据，请重新选择。',
  UNVERIFIED: '未查回与原操作一致的记录，请核对目标集合。',
  NO_STORAGE: '浏览器无法暂存操作号。请启用会话存储后再确认，本次未发送请求。',
  MANUAL_CHECK: '服务未找到上次确认。请按操作号人工核对 notes 中的记录，避免重复新增。',
  MANUAL_STALE: '上次写入因目标版本过期而被拒绝。请人工核对后结束恢复，重新打开导图并预览。',
  MANUAL_UNKNOWN: '回执与当前记录无法匹配，记录可能已被修改或删除。请按操作号人工核对 notes。',
  OUTCOME_UNKNOWN: '尚未收到有效回执。请保留此页面，用原操作号重试确认。',
  UNAVAILABLE: '无法连接本地工作流服务，请检查服务是否已启动。',
}

async function post<T>(action: string, body: object): Promise<T> {
  const response = await fetch('/workflow/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    mode: 'same-origin', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(100000),
  })
  const value = await response.json()
  if (!response.ok) throw new Error(value?.error)
  return value
}

export function createFormsSession() {
  const pending = pendingOperation()
  const state = reactive({
    pending, manual: false,
    direction: (pending ? 'produce' : 'ingest') as 'ingest' | 'produce',
    busy: '', error: '', notice: '', query: '', column: 'label' as Column,
    cells: null as Cell[] | null, cell: null as Cell | null,
    generated: null as Artifact | null,
    revision: 0, name: '', nodes: [] as Item[], node: null as Item | null, text: '', target: '',
    review: null as Preview | null, uncertain: false,
    receipt: null as Receipt | null, found: null as Note | null,
  })
  let original = ''
  let edited = ''
  const record = computed(() => {
    if (!state.generated) return null
    const { source, version, converter, kind, sha256, losses, medium } = state.generated
    return { source, version, converter, kind, basicType: medium.value.type, typeId: medium.typeId, sha256, losses }
  })

  // The plugin and the built-in editor supply only a string. Neither can change its type.
  const draft = computed(() => {
    if (!state.node || !validBody(state.text)) return null
    try { return parseBasic(state.node.medium.value.type, state.text) }
    catch { return null }
  })

  async function run<T>(label: string, job: () => Promise<T>) {
    if (state.busy) return
    state.busy = label
    state.error = state.notice = ''
    try {
      return await job()
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      state.error = Object.prototype.hasOwnProperty.call(messages, code) ? messages[code] : messages.UNAVAILABLE
      if (code === 'STALE_SOURCE') {
        state.cells = state.cell = null
      }
    } finally {
      state.busy = ''
    }
  }

  function chooseColumn(column: string) {
    if (state.busy || column === state.column || !Object.prototype.hasOwnProperty.call(sampleColumns, column)) return
    state.column = column as Column
    state.query = state.error = state.notice = ''
    state.cells = state.cell = state.generated = null
  }

  function columnParam() {
    return state.column === 'label' ? {} : { column: state.column }
  }

  function search(query: string) {
    return run('正在检索单元格', async () => {
      state.cells = state.cell = state.generated = null
      const cells = await post<Cell[]>('search', { query, ...columnParam() })
      if (!validItems(cells, cell => cell.medium.value.type === sampleColumns[state.column].type
        && cell.medium.source.uri === makeTableCellPointerUri('terms', cell.id + ':' + state.column)
        && cell.medium.source.version === cell.version)) throw new Error('INVALID_VALUE')
      state.cells = cells
    })
  }

  function selectCell(id: string) {
    if (state.busy || state.cell?.id === id) return
    state.cell = state.cells?.find(item => item.id === id) ?? null
    state.generated = null
  }

  function ingest() {
    const cell = state.cell
    if (!cell) return
    return run('正在生成独立导图', async () => {
      const artifact = await post<Artifact>('ingest', { id: cell.id, version: cell.version, ...columnParam() })
      if (!validContent(artifact) || !sameValue(artifact.medium.value, cell.medium.value)
        || artifact.medium.typeId !== cell.medium.typeId || artifact.source !== cell.medium.source.uri
        || artifact.version !== cell.version || artifact.medium.source.uri !== artifact.source
        || artifact.medium.source.version !== cell.version || typeof artifact.raw !== 'string' || !artifact.raw
        || !validLosses(artifact.losses) || typeof artifact.converter !== 'string' || !artifact.converter.trim()
        || artifact.sha256 !== await sha256(artifact.raw)) throw new Error('INVALID_VALUE')
      state.generated = artifact
    })
  }

  function openMap(input: File | Artifact) {
    if (state.review || state.pending) return
    return run('正在读取导图', async () => {
      let raw: string
      if ('raw' in input) raw = input.raw
      else {
        if (!/\.um$/i.test(input.name) || input.size > 1024 * 1024) throw new Error('INVALID_FILE')
        try { raw = new TextDecoder('utf-8', { fatal: true }).decode(await input.arrayBuffer()) }
        catch { throw new Error('INVALID_FILE') }
      }
      const nodes = await post<Item[]>('nodes', { raw })
      const version = await sha256(raw)
      if (!validItems(nodes, node => mapSource(node.medium.source.uri, node.id)
        && node.medium.source.version === version)) throw new Error('INVALID_VALUE')
      original = raw
      state.revision++
      state.nodes = nodes
      state.name = 'raw' in input ? 'selection.um' : input.name
      state.node = null
      state.text = state.target = edited = ''
      state.direction = 'produce'
    })
  }

  function selectNode(id: string, approvedText?: string) {
    if (state.busy || state.review || state.node?.id === id) return
    const node = state.nodes.find(item => item.id === id)
    if (!node) return
    state.node = node
    state.text = approvedText ?? node.text
    state.target = edited = ''
  }

  function edit(id: string, text: string) {
    if (state.busy || state.review || state.node?.id !== id || text.length > 32768) return
    state.text = text
    edited = ''
  }

  // Keep the precise bytes delivered to the user for the subsequent preview.
  async function materialize(node: Item) {
    if (!draft.value) throw new Error('INVALID_VALUE')
    if (state.text === node.text) return original
    if (!edited) {
      const result = await post<{ raw: string }>('edit', { raw: original, nodeId: node.id, text: state.text })
      if (typeof result?.raw !== 'string' || !result.raw) throw new Error('INVALID_INPUT')
      edited = result.raw
    }
    return edited
  }

  function copy() {
    const node = state.node
    if (node && !state.review) return run('正在生成副本', () => materialize(node))
  }

  function preview() {
    const node = state.node
    if (!node || state.review || state.pending || state.target !== 'notes') return
    return run('正在创建写入预览', async () => {
      const raw = await materialize(node)
      const operation = crypto.randomUUID()
      const review = await post<Preview>('preview', { raw, nodeId: node.id, target: 'notes', operation })
      if (!validReview(review, operation) || review.nodeId !== node.id || review.source !== node.medium.source.uri
        || review.inputVersion !== await sha256(raw) || review.medium.typeId !== node.medium.typeId
        || !draft.value || !sameValue(review.medium.value, draft.value)) {
        throw new Error('INVALID_VALUE')
      }
      state.review = review
    })
  }

  function cancel() {
    if (!state.review || state.receipt || state.uncertain) return
    const { operation } = state.review
    return run('正在取消预览', async () => {
      try {
        const result = await post<{ cancelled: boolean }>('cancel', { operation })
        if (!result.cancelled) throw new Error('UNAVAILABLE')
      } catch (error) {
        // Cancellation is never offered after a submission. A lost cancellation reply can be retried.
        if (!(error instanceof Error && error.message === 'NOT_FOUND')) throw error
      }
      state.review = null
      state.notice = '已取消预览，未写入。'
    })
  }

  function clearPending() {
    try { sessionStorage.removeItem(pendingKey) }
    catch { state.notice = '无法清除浏览器中的操作号，刷新后请按原操作号核对。' }
    state.pending = ''
    state.manual = state.uncertain = false
  }

  function requireManualCheck(code: string): never {
    state.review = null
    state.manual = true
    if (code === 'STALE_TARGET') throw new Error('MANUAL_STALE')
    if (code === 'OUTCOME_UNKNOWN') throw new Error('MANUAL_UNKNOWN')
    throw new Error('MANUAL_CHECK')
  }

  function recover() {
    const operation = state.pending
    if (!operation || state.review) return
    return run('正在恢复上次确认', async () => {
      try {
        const review = await post<Preview>('recover', { operation })
        if (!validReview(review, operation)) throw new Error('INVALID_VALUE')
        state.review = review
        state.manual = false
        state.uncertain = true
      } catch (error) {
        if (error instanceof Error && ['NOT_FOUND', 'STALE_TARGET', 'OUTCOME_UNKNOWN'].includes(error.message)) {
          requireManualCheck(error.message)
        }
        throw error
      }
    })
  }

  function endRecovery() {
    if (state.busy || !state.manual) return
    clearPending()
    state.error = ''
  }

  function confirm() {
    if (!state.review || state.receipt) return
    const { operation } = state.review
    return run('正在确认写入', async () => {
      // Only the operation ID survives a reload. Persist it before any request can reach the server.
      try { sessionStorage.setItem(pendingKey, operation) }
      catch { throw new Error('NO_STORAGE') }
      state.pending = operation
      try {
        const result = await post<Receipt>('confirm', { operation })
        if (result.operation !== operation || typeof result.id !== 'string' || !result.id.trim()
          || typeof result.replayed !== 'boolean') {
          throw new Error('OUTCOME_UNKNOWN')
        }
        state.receipt = result
        clearPending()
      } catch (error) {
        if (error instanceof Error && (error.message === 'NOT_FOUND' || (!state.node && error.message === 'STALE_TARGET'))) {
          requireManualCheck(error.message)
        }
        if (error instanceof Error && ['STALE_TARGET', 'OPERATION_CONFLICT'].includes(error.message)) {
          state.review = null
          clearPending()
          throw error
        }
        // A dropped response might hide a successful insert. Never mint a new operation here.
        state.uncertain = true
        throw new Error('OUTCOME_UNKNOWN')
      }
    })
  }

  function lookup() {
    if (!state.review || (!state.receipt && !state.uncertain)) return
    const { medium, source, operation } = state.review
    const id = state.receipt?.id
    return run('正在核对目标记录', async () => {
      state.found = null
      const rows = await post<Note[]>('lookup', { operation })
      if (!Array.isArray(rows)) throw new Error('UNVERIFIED')
      const matches = rows.filter(item => validContent(item) && typeof item.id === 'string' && item.id.trim()
        && (!id || item.id === id) && item.operation === operation && item.source === source
        && item.medium.source.uri === source && item.medium.source.version === medium.source.version
        && item.medium.typeId === medium.typeId && sameValue(item.medium.value, medium.value))
      if (matches.length !== 1) throw new Error('UNVERIFIED')
      const [match] = matches
      state.found = match
      if (!state.receipt) {
        state.receipt = { id: match.id, operation }
        clearPending()
      }
    })
  }

  function finish() {
    if (state.busy || !state.receipt) return
    state.review = state.receipt = state.found = state.node = null
    state.text = state.target = state.error = edited = ''
  }

  return {
    state, draft, record, chooseColumn, search, selectCell, ingest, openMap, selectNode, edit, copy, preview,
    cancel, confirm, recover, endRecovery, lookup, finish,
  }
}

// The shell owns jobs, previews and operation IDs. Closing a drawer revokes only its view.
export const formsSession = createFormsSession()
