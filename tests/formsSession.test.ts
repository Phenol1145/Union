import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createFormsSession } from '@/services/formsSession'

const digest = (input: string) => createHash('sha256').update(input).digest('hex')
const version = digest('terms')
const source = 'unimap://doc/doc1?node=n1'
const inputVersion = digest('edited map')
const cellSource = { uri: 'unidataset://tables/terms#cell=c1:label', version }
const cell = {
  id: 'c1', text: '光合作用', kind: 'text', version,
  medium: { version: 1, value: { type: 'text', value: '光合作用' }, source: cellSource },
}
const artifact = {
  raw: 'map', text: cell.text, source: cellSource.uri, version, kind: 'text', medium: cell.medium,
  converter: 'union.cell-to-um@2', sha256: digest('map'), losses: ['隐藏列'],
}
function mapItem(text: string, id = 'n1', raw = 'local map') {
  return {
    id, text, kind: 'text',
    medium: {
      version: 1, value: { type: 'text', value: text },
      source: { uri: 'unimap://doc/doc1?node=' + id, version: digest(raw) },
    },
  }
}
const node = mapItem('独立节点')
const file = new File(['local map'], 'example.um')
const note = { ...mapItem('修改后的正文', 'n1', 'edited map'), id: 'r2' }

// No real service, filesystem or vault. Exercise the host through its HTTP boundary.
function transport(replies: Record<string, unknown>) {
  const calls: [string, Record<string, string>][] = []
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    const body = JSON.parse(options.body as string)
    calls.push([url, body])
    const result = replies[url]
    if (result === undefined) throw new Error('Unexpected request')
    if (result instanceof Error) throw result
    const value = typeof result === 'function' ? await result(body) : result
    return Response.json(value, { status: value.error ? 409 : 200 })
  })
  return calls
}

function production(text = note.text) {
  const replies: Record<string, unknown> = {
    '/workflow/nodes': [node],
    '/workflow/edit': { raw: 'edited map' },
    '/workflow/preview': ({ operation }: { operation: string }) => ({
      operation, source, target: 'notes', version: 'v2', inputVersion,
      intent: 'insert', nodeId: node.id, text, kind: 'text', losses: ['布局'],
      medium: mapItem(text, 'n1', 'edited map').medium,
    }),
    '/workflow/cancel': { cancelled: true },
    '/workflow/confirm': ({ operation }: { operation: string }) => ({ operation, id: note.id, replayed: false }),

  }
  return { ...createFormsSession(), calls: transport(replies), replies }
}

const saved = new Map<string, string>()
beforeEach(() => {
  saved.clear()
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('双向工作流宿主', () => {
  it('requires an explicit cell selection and binds the selection to the search version', async () => {
    let finish!: (value: unknown) => void
    const calls = transport({
      '/workflow/search': [cell],
      '/workflow/ingest': () => new Promise(resolve => { finish = resolve }),
    })
    const flow = createFormsSession()
    expect(calls).toHaveLength(0)
    await flow.search('光合')
    await flow.ingest()
    expect(calls).toHaveLength(1)
    flow.selectCell(cell.id)
    const running = flow.ingest()
    expect(flow.state.busy).toBeTruthy()
    await flow.search('不同的选择')
    finish(artifact)
    await running
    expect(calls).toEqual([
      ['/workflow/search', { query: '光合' }],
      ['/workflow/ingest', { id: 'c1', version }],
    ])
    expect(flow.state.generated?.raw).toBe('map')
  })

  it('releases the previous selector on a stale source and reopens a fresh artifact without reading a file', async () => {
    const replies = {
      '/workflow/search': [cell],
      '/workflow/ingest': { error: 'STALE_SOURCE' } as unknown,
      '/workflow/nodes': [mapItem(cell.text, 'n1', 'map')],
    }
    const calls = transport(replies)
    const flow = createFormsSession()
    await flow.search('')
    flow.selectCell(cell.id)
    await flow.ingest()
    expect(flow.state.cells).toBeNull()
    expect(flow.state.cell).toBeNull()
    expect(flow.state.generated).toBeNull()
    replies['/workflow/ingest'] = artifact
    await flow.search('')
    flow.selectCell(cell.id)
    await flow.ingest()
    await flow.openMap(flow.state.generated!)
    expect(flow.state.direction).toBe('produce')
    expect(flow.state.node).toBeNull()
    expect(calls[calls.length - 1]).toEqual(['/workflow/nodes', { raw: 'map' }])
  })

  it('never writes on cancel, even with a late edit from a view', async () => {
    const flow = production()
    await flow.openMap(file)
    flow.selectNode('n1')
    flow.edit('n1', note.text)
    await flow.preview()
    expect(flow.calls).toEqual([['/workflow/nodes', { raw: 'local map' }]])
    flow.state.target = 'notes'
    await flow.preview()
    const operation = flow.state.review!.operation
    expect(flow.calls[flow.calls.length - 1]).toEqual(['/workflow/preview', {
      raw: 'edited map', nodeId: 'n1', target: 'notes', operation,
    }])
    flow.edit('n1', 'late edit')
    expect(flow.state.text).toBe(note.text)
    await flow.cancel()
    expect(saved.size).toBe(0)
    await flow.confirm()
    expect(flow.calls[flow.calls.length - 1]).toEqual(['/workflow/cancel', { operation }])
    expect(flow.state.review).toBeNull()
    await flow.preview()
    expect(flow.state.review!.operation).not.toBe(operation)
  })

  it('can finish cancelling after the service already discarded the preview', async () => {
    const flow = production()
    await flow.openMap(file)
    flow.selectNode(node.id)
    flow.edit(node.id, note.text)
    flow.state.target = 'notes'
    await flow.preview()
    flow.replies['/workflow/cancel'] = { error: 'NOT_FOUND' }
    await flow.cancel()
    expect(flow.state.review).toBeNull()
    expect(flow.state.notice).toContain('未写入')
  })

  it('retries the same operation after a lost reply and locates its exact record', async () => {
    const flow = production()
    await flow.openMap(file)
    flow.selectNode(node.id)
    flow.edit('other', 'invalid')
    expect(flow.state.text).toBe(node.text)
    flow.edit(node.id, note.text)
    flow.state.target = 'notes'
    await flow.preview()
    const operation = flow.state.review!.operation
    flow.replies['/workflow/confirm'] = new Error('private service details')
    await flow.confirm()
    expect(flow.state.error).not.toContain('private')
    expect(flow.state.uncertain).toBe(true)
    await flow.cancel()
    await flow.preview()
    flow.replies['/workflow/confirm'] = { id: note.id, operation, replayed: true }
    await flow.confirm()
    expect(flow.calls.slice(-2)).toEqual([
      ['/workflow/confirm', { operation }], ['/workflow/confirm', { operation }],
    ])
    expect(flow.state.receipt?.replayed).toBe(true)
    const stored = { ...note, operation, source }
    flow.replies['/workflow/lookup'] = [{ ...stored, id: 'r1' }, stored]
    await flow.lookup()
    expect(flow.state.found).toEqual(stored)
  })

  it('queries by operation without disclosing the text again and verifies the source too', async () => {
    const text = 'X'.repeat(255) + '🌱'
    const flow = production(text)
    await flow.openMap(file)
    flow.selectNode(node.id)
    flow.edit(node.id, text)
    flow.state.target = 'notes'
    await flow.preview()
    await flow.confirm()
    const operation = flow.state.receipt!.operation
    flow.replies['/workflow/lookup'] = [
      { ...note, text, medium: flow.state.review!.medium, operation: 'unrelated', source },
      { ...note, text, medium: flow.state.review!.medium, operation, source: 'unimap://doc/doc2?node=n1' },
    ]
    await flow.lookup()
    expect(flow.state.found).toBeNull()
    expect(flow.state.error).toBeTruthy()
    expect(flow.calls[flow.calls.length - 1]).toEqual(['/workflow/lookup', { operation }])
  })

  it('invalidates stale previews and keeps the draft for a new review', async () => {
    const flow = production()
    await flow.openMap(file)
    flow.selectNode(node.id)
    flow.edit(node.id, note.text)
    flow.state.target = 'notes'
    await flow.preview()
    flow.replies['/workflow/confirm'] = { error: 'STALE_TARGET' }
    await flow.confirm()
    expect(flow.state.review).toBeNull()
    expect(flow.state.text).toBe(note.text)
    expect(flow.state.error).toContain('重新预览')
    expect(saved.size).toBe(0)
  })

  it('blocks oversized files and refuses a preview for a different node', async () => {
    const flow = production()
    await flow.openMap(new File(['中'.repeat(400000)], 'big.um'))
    expect(flow.calls).toEqual([])
    expect(flow.state.error).toBeTruthy()
    await flow.openMap(file)
    flow.selectNode(node.id)
    flow.state.target = 'notes'
    flow.replies['/workflow/preview'] = { operation: 'untrusted', nodeId: 'n2' }
    await flow.preview()
    await flow.confirm()
    expect(flow.state.review).toBeNull()
    expect(flow.calls[flow.calls.length - 1]?.[0]).toBe('/workflow/preview')
  })
})

describe('单元格的基本类型', () => {
  const countSource = { uri: 'unidataset://tables/terms#cell=c1:count', version }
  const count = {
    id: 'c1', text: '0', kind: 'integer', version,
    medium: { version: 1, value: { type: 'integer', value: 0 }, source: countSource },
  }
  const counted = { ...artifact, source: countSource.uri, text: '0', kind: 'integer', medium: count.medium }

  it('invalidates the previous choice on a column change and binds the same column to both requests', async () => {
    const flow = production()
    expect(flow.state.column).toBe('label')
    flow.replies['/workflow/search'] = [cell]
    flow.replies['/workflow/ingest'] = artifact
    await flow.search('')
    flow.selectCell('c1')
    await flow.ingest()
    expect(flow.state.generated?.medium.value.value).toBe('光合作用')
    flow.chooseColumn('count')
    expect(flow.state.cells).toBeNull()
    expect(flow.state.cell).toBeNull()
    expect(flow.state.generated).toBeNull()
    flow.replies['/workflow/search'] = [count]
    flow.replies['/workflow/ingest'] = counted
    const loading = flow.search('0')
    flow.chooseColumn('ratio')
    await loading
    flow.selectCell('c1')
    await flow.ingest()
    expect(flow.calls.slice(-2)).toEqual([
      ['/workflow/search', { query: '0', column: 'count' }],
      ['/workflow/ingest', { id: 'c1', version, column: 'count' }],
    ])
    expect(flow.state.generated?.medium.value).toEqual({ type: 'integer', value: 0 })
  })

  it('rejects missing values, false type labels and responses from a different cell or revision', async () => {
    const flow = production()
    for (const row of [
      { ...cell, medium: { version: 1, ref: cellSource.uri } },
      { ...cell, medium: { ...cell.medium, value: { type: 'text', value: false } } },
      { ...cell, kind: 'number' }, { ...cell, id: 'another' }, { ...cell, version: digest('old') },
      { ...count, medium: { ...count.medium, source: cellSource } },
    ]) {
      flow.replies['/workflow/search'] = [row]
      await flow.search('')
      expect(flow.state.cells).toBeNull()
      expect(flow.state.error).toBeTruthy()
    }
  })

  it('rejects a generated artifact with a different value, source or digest', async () => {
    const flow = production()
    flow.replies['/workflow/search'] = [cell]
    await flow.search('')
    flow.selectCell('c1')
    for (const result of [
      { ...artifact, text: 'x', medium: { ...artifact.medium, value: { type: 'text', value: 'x' } } },
      { ...artifact, source: countSource.uri }, { ...artifact, raw: 'unrelated map' },
      { ...artifact, losses: '隐藏列' }, { ...artifact, converter: null },
    ]) {
      flow.replies['/workflow/ingest'] = result
      await flow.ingest()
      expect(flow.state.generated).toBeNull()
      expect(flow.state.error).toBeTruthy()
    }
  })

  it('downloads type and provenance without copying any value, source body or full Medium', async () => {
    const flow = production()
    const medium = { ...cell.medium, typeId: 'concept' }
    flow.replies['/workflow/search'] = [{ ...cell, kind: 'concept', medium }]
    flow.replies['/workflow/ingest'] = { ...artifact, kind: 'concept', medium }
    await flow.search('')
    flow.selectCell('c1')
    await flow.ingest()
    expect(flow.record.value).toEqual({
      source: cellSource.uri, version, converter: 'union.cell-to-um@2', kind: 'concept',
      basicType: 'text', typeId: 'concept', sha256: digest('map'), losses: ['隐藏列'],
    })
  })
})

describe('独立导图中选定的值', () => {
  it('does not expose malformed values, misleading text or unrelated pointers to the editor', async () => {
    const flow = production()
    for (const item of [
      { ...node, medium: { version: 1, ref: source } },
      { ...node, text: '1' }, { ...node, id: 'n2' },
      { ...node, medium: { ...node.medium, source: { uri: source, version: digest('other') } } },
    ]) {
      flow.replies['/workflow/nodes'] = [item]
      await flow.openMap(file)
      expect(flow.state.nodes).toEqual([])
      expect(flow.state.error).toBeTruthy()
    }
  })

  it.each([
    ['integer', 1, '1', '1.0'], ['number', 1, '1', '2kg'],
    ['boolean', false, 'false', '0'], ['date', '2024-02-29', '2024-02-29', '2025-02-29'],
    ['null', null, 'null', ''], ['text', 'false', 'false', '   '],
  ] as const)('keeps %s distinct and blocks invalid drafts from either view', async (type, value, text, invalid) => {
    const flow = production()
    flow.replies['/workflow/nodes'] = [{ ...node, kind: type, text, medium: { ...node.medium, value: { type, value } } }]
    await flow.openMap(file)
    flow.selectNode(node.id, invalid)
    flow.state.target = 'notes'
    await flow.preview()
    expect(flow.calls).toHaveLength(1)
    expect(flow.state.error).toContain('基本类型')
    flow.edit(node.id, text)
    expect(flow.draft.value).toEqual({ type, value })
    expect(await flow.copy()).toBe('local map')
    flow.edit(node.id, invalid)
    expect(flow.draft.value).toBeNull()
    await flow.copy()
    expect(flow.calls).toHaveLength(1)
  })

  async function measurement() {
    const flow = production()
    const kind = 'measurement'
    const medium = { ...node.medium, typeId: kind, value: { type: 'number', value: 0.5 } }
    flow.replies['/workflow/nodes'] = [{ ...node, kind, text: '0.5', medium }]
    await flow.openMap(file)
    flow.selectNode('n1')
    flow.edit('n1', '1.0')
    flow.state.target = 'notes'
    const measured = { version: 1, typeId: kind, value: { type: 'number', value: 1 }, source: { uri: source, version: inputVersion } }
    const preview = {
      target: 'notes', intent: 'insert', source, inputVersion, version: 'v2', nodeId: 'n1',
      text: '1', kind, medium: measured, losses: ['布局'],
    }
    flow.replies['/workflow/preview'] = ({ operation }: { operation: string }) => ({ ...preview, operation })
    return { ...flow, previewData: preview }
  }

  it('shows the normalized value while preserving the original draft through cancellation', async () => {
    const flow = await measurement()
    await flow.preview()
    expect(flow.state.review?.medium).toEqual(flow.previewData.medium)
    expect(flow.calls[1]).toEqual(['/workflow/edit', { raw: 'local map', nodeId: 'n1', text: '1.0' }])
    await flow.cancel()
    expect(flow.state.text).toBe('1.0')
    expect(flow.state.review).toBeNull()
    expect(saved.size).toBe(0)
    expect(flow.calls.map(([url]) => url)).not.toContain('/workflow/confirm')
  })

  it('blocks a preview that substitutes the type or source even with the same display and domain label', async () => {
    const flow = await measurement()
    const { medium } = flow.previewData
    const other = 'unimap://doc/other?node=n1'
    for (const change of [
      { medium: { ...medium, value: { type: 'integer', value: 1 } } },
      { medium: { ...medium, value: { type: 'number', value: 2 } }, text: '2' },
      { medium: { ...medium, source: { ...medium.source, uri: other } }, source: other },
      { medium: { ...medium, source: { uri: source, version: digest('other') } }, inputVersion: digest('other') },
    ]) {
      flow.replies['/workflow/preview'] = ({ operation }: { operation: string }) => ({ ...flow.previewData, ...change, operation })
      await flow.preview()
      expect(flow.state.review).toBeNull()
      expect(flow.state.error).toContain('基本类型')
    }
  })

  it('keeps a typed preview after a malformed receipt and retries only the original operation', async () => {
    const flow = await measurement()
    await flow.preview()
    const { operation, medium } = flow.state.review!
    flow.replies['/workflow/confirm'] = { operation, id: 42, replayed: false }
    await flow.confirm()
    expect(flow.state.uncertain).toBe(true)
    expect([...saved.values()]).toEqual([operation])
    flow.edit('n1', '2')
    await flow.cancel()
    flow.replies['/workflow/confirm'] = { operation, id: 'r2', replayed: true }
    await flow.confirm()
    expect(flow.calls.slice(-2)).toEqual([
      ['/workflow/confirm', { operation }], ['/workflow/confirm', { operation }],
    ])
    expect(flow.state.review?.medium).toEqual(medium)
    expect(flow.state.receipt?.replayed).toBe(true)
    expect(saved.size).toBe(0)
  })

  it('recovers by ID and verifies actual value, basic type, domain and revision before releasing the ID', async () => {
    const flow = await measurement()
    await flow.preview()
    const snapshot = flow.state.review!
    expect(snapshot).toBeTruthy()
    flow.replies['/workflow/confirm'] = new Error('response lost')
    await flow.confirm()
    const reload = production()
    const { operation, medium } = snapshot
    reload.replies['/workflow/recover'] = { ...snapshot, medium: { ...medium, value: { type: 'number', value: '1' } } }
    await reload.recover()
    expect(reload.state.review).toBeNull()
    reload.replies['/workflow/recover'] = snapshot
    await reload.recover()
    expect(reload.state.review?.medium).toEqual(medium)
    const stored = { id: 'r2', text: '1', kind: 'measurement', medium, source, operation }
    for (const change of [
      { medium: { ...medium, value: { type: 'integer', value: 1 } } },
      { medium: { ...medium, value: { type: 'number', value: 2 } } },
      { medium: { ...medium, typeId: undefined } },
      { medium: { ...medium, source: { uri: source, version: digest('other') } } },
    ]) {
      reload.replies['/workflow/lookup'] = [{ ...stored, ...change }]
      await reload.lookup()
      expect(reload.state.found).toBeNull()
      expect([...saved.values()]).toEqual([operation])
    }
    reload.replies['/workflow/lookup'] = [stored, { ...stored, id: 'different' }]
    await reload.lookup()
    expect(reload.state.found).toBeNull()
    expect([...saved.values()]).toEqual([operation])
    reload.replies['/workflow/lookup'] = [stored]
    await reload.lookup()
    expect(reload.state.found).toEqual(stored)
    expect(saved.size).toBe(0)
  })
})

describe('可替换视图', () => {
  it('isolates a replacement artifact and uses the approved draft on re-selection', async () => {
    const flow = production()
    flow.replies['/workflow/nodes'] = [node, mapItem(node.text, 'n2')]
    await flow.openMap(file)
    const firstView = flow.state.revision
    flow.selectNode('n1')
    flow.edit('n1', '已批准的草稿')
    flow.selectNode('n2')
    flow.selectNode('n1', '已批准的草稿')
    expect(flow.state.text).toBe('已批准的草稿')
    await flow.openMap(file)
    expect(flow.state.revision).not.toBe(firstView)
    expect(flow.state.node).toBeNull()
  })

  it('creates a copy once and previews those same bytes even after unloading the view', async () => {
    const flow = production()
    await flow.openMap(file)
    flow.selectNode('n1')
    flow.edit('n1', note.text)
    expect(await flow.copy()).toBe('edited map')
    flow.replies['/workflow/edit'] = new Error('a second edit would change the map')
    flow.state.target = 'notes'
    await flow.preview()
    expect(flow.state.review?.text).toBe(note.text)
    await flow.confirm()
    flow.finish()
    expect(flow.state.review).toBeNull()
    expect(flow.state.node).toBeNull()
    expect(flow.state.target).toBe('')
  })
})

describe('刷新后的确认恢复', () => {
  async function prepared() {
    const flow = production()
    await flow.openMap(file)
    flow.selectNode(node.id)
    flow.edit(node.id, note.text)
    flow.state.target = 'notes'
    await flow.preview()
    expect(saved.size).toBe(0)
    return flow
  }

  it('stores only the UUID before dispatch, reloads without requests, and retries the original operation', async () => {
    const flow = await prepared()
    const preview = flow.state.review!
    const { operation } = preview
    let atDispatch: string[] = []
    flow.replies['/workflow/confirm'] = () => {
      atDispatch = [...saved.values()]
      return { error: 'OUTCOME_UNKNOWN' }
    }
    await flow.confirm()
    expect(atDispatch).toEqual([operation])
    expect([...saved.values()]).toEqual([operation])
    const reload = production()
    await reload.openMap(file)
    expect(reload.calls).toEqual([])
    expect(reload.state.pending).toBe(operation)
    reload.replies['/workflow/recover'] = preview
    await reload.recover()
    expect(reload.state.review).toEqual(preview)
    await reload.cancel()
    reload.replies['/workflow/confirm'] = { operation, id: note.id, replayed: true }
    await reload.confirm()
    expect(reload.calls).toEqual([
      ['/workflow/recover', { operation }], ['/workflow/confirm', { operation }],
    ])
    expect(reload.state.receipt?.replayed).toBe(true)
    expect(saved.size).toBe(0)
  })

  it('can verify an already committed record by operation without submitting again', async () => {
    const flow = await prepared()
    const preview = flow.state.review!
    const { operation, source } = preview
    flow.replies['/workflow/confirm'] = new Error('response lost')
    await flow.confirm()
    const reload = production()
    reload.replies['/workflow/recover'] = preview
    await reload.recover()
    reload.replies['/workflow/lookup'] = []
    await reload.lookup()
    expect([...saved.values()]).toEqual([operation])
    reload.replies['/workflow/lookup'] = [{ ...note, operation, source }]
    await reload.lookup()
    expect(reload.state.found?.id).toBe(note.id)
    expect(saved.size).toBe(0)
    await reload.confirm()
    expect(reload.calls.map(([url]) => url)).toEqual(['/workflow/recover', '/workflow/lookup', '/workflow/lookup'])
  })

  it('rejects another operation and only allows manual closure after a missing preview', async () => {
    const flow = await prepared()
    const preview = flow.state.review!
    flow.replies['/workflow/confirm'] = new Error('response lost')
    await flow.confirm()
    const reload = production()
    reload.replies['/workflow/recover'] = { ...preview, operation: crypto.randomUUID() }
    await reload.recover()
    await reload.confirm()
    reload.endRecovery()
    expect(reload.state.review).toBeNull()
    expect([...saved.values()]).toEqual([preview.operation])
    reload.replies['/workflow/recover'] = { error: 'NOT_FOUND' }
    await reload.recover()
    expect(reload.state.error).toContain('人工核对')
    expect([...saved.values()]).toEqual([preview.operation])
    reload.endRecovery()
    expect(saved.size).toBe(0)
    expect(reload.state.pending).toBe('')
    expect(reload.calls.map(([url]) => url)).toEqual(['/workflow/recover', '/workflow/recover'])
  })

  it('reports a known stale operation after reload without claiming a local draft', async () => {
    const flow = await prepared()
    flow.replies['/workflow/confirm'] = new Error('response lost')
    await flow.confirm()
    const reload = production()
    reload.replies['/workflow/recover'] = { error: 'STALE_TARGET' }
    await reload.recover()
    expect(saved.size).toBe(1)
    expect(reload.state.error).toContain('过期')
    expect(reload.state.error).toContain('人工核对')
    expect(reload.state.review).toBeNull()
    reload.endRecovery()
    expect(saved.size).toBe(0)
  })

  it('keeps an unverifiable saved record until the user finishes manual reconciliation', async () => {
    const flow = await prepared()
    flow.replies['/workflow/confirm'] = new Error('response lost')
    await flow.confirm()
    const reload = production()
    reload.replies['/workflow/recover'] = { error: 'OUTCOME_UNKNOWN' }
    await reload.recover()
    expect(saved.size).toBe(1)
    expect(reload.state.error).toContain('人工核对')
    reload.endRecovery()
    expect(saved.size).toBe(0)
  })

  it('does not dispatch an untraceable confirmation if session storage is unavailable', async () => {
    const flow = await prepared()
    vi.stubGlobal('sessionStorage', { setItem() { throw new Error('unavailable') } })
    await flow.confirm()
    expect(flow.state.error).toContain('操作号')
    expect(flow.state.uncertain).toBe(false)
    expect(flow.calls[flow.calls.length - 1][0]).toBe('/workflow/preview')
  })
})
