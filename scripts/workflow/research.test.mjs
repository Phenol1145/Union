import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createEngineKernels } from '../../packages/uniengine/dist/kernels/index.js'
import { QuoteSubengine } from '../../packages/uniengine/dist/quote/index.js'
import { UniCardsStore } from '../../packages/uniengine/dist/cards/index.js'
import { SearchStore } from '../../packages/uniengine/dist/search/index.js'
import { parseOfficeDocumentBuffer } from '../../packages/uniengine/dist/office/parsers/index.js'
import { openResearch } from './research.mjs'

function sandbox(t, seed = true) {
  const directory = mkdtempSync(join(tmpdir(), 'union-research-'))
  const root = join(directory, 'research-vault')
  const dbPath = join(directory, 'research.sqlite')
  const cleanup = []
  t.after(() => {
    for (const dispose of cleanup.reverse()) dispose()
    rmSync(directory, { recursive: true, force: true })
  })
  const open = (seed = false) => {
    const api = openResearch({ directory, seed })
    cleanup.push(api.close)
    return api
  }
  const inspect = () => {
    const kernels = createEngineKernels({ dbPath, vaultRoot: root })
    cleanup.push(kernels.dispose)
    return kernels
  }
  return { api: open(seed), open, inspect, directory, dbPath, root }
}

const ref = ({ id, version }) => ({ id, version })
const choose = api => api.select(ref(api.search('化学能')[0]))
const flash = selection => ({ selection, front: '叶片如何储能？', back: '光能转化为化学能' })

test('索引仅投影获准的片段，按文本检索，保留页码、精确锚点和 UniDit 约束', t => {
  const { api, inspect, open } = sandbox(t, false)
  assert.deepEqual(api.search(''), [])
  api.close()
  const seeded = open(true)
  const kernels = inspect()
  const store = new SearchStore(kernels.db)
  store.addBookmark({ title: '未授权收藏', url: 'https://private.invalid/', note: '私有正文' })
  assert.equal(seeded.search('').length, 3)
  for (const key of ['私有正文', '内部备注', '%', "' OR 1=1"]) assert.deepEqual(seeded.search(key), [])
  const hits = seeded.search('光合作用')
  assert.equal(hits.length, 2)
  assert.equal(new Set(hits.map(item => item.source)).size, 2)
  assert.ok(store.listEvents().some(event => event.query === '光合作用' && event.resultCount === 2))
  const item = seeded.select(ref(hits[1]))
  assert.equal(item.page, 8)
  assert.equal(item.source, 'unidataset://literature/leaves#clip=leaves-8')
  assert.deepEqual(item.medium, { version: 1, value: { type: 'text', value: '叶绿素吸收红光和蓝光。' },
    source: { uri: item.source, version: item.version } })
  assert.deepEqual(item.slots.map(s => [s.role, s.valueType, s.multiplicity]), [
    ['title', 'text', '1'], ['quote', 'text', '1'], ['page', 'integer', '1'],
  ])
  assert.doesNotMatch(JSON.stringify(item), /禁止投影|未授权收藏/)
})

test('选区来自最近一次检索，不能跨实例、改写来源、换源后重用或超时后写入', async t => {
  const { api, open } = sandbox(t)
  const other = open()
  const rows = api.search('')
  const denied = { code: 'INVALID_SELECTION' }
  assert.throws(() => other.select(ref(rows[0])), denied)
  assert.throws(() => api.select({ id: rows[0].id, version: rows[1].version }), denied)
  const selection = api.select(ref(rows[0])).selection
  assert.throws(() => api.annotate({ selection, text: '测试', source: rows[1].source }), { code: 'INVALID_INPUT' })
  assert.throws(() => other.annotate({ selection, text: '跨实例' }), denied)
  assert.throws(() => api.annotate({ selection: rows[0].source, text: '只持有 URI' }), denied)
  const next = api.select(ref(rows[1]))
  await assert.rejects(api.makeCard(flash(selection)), denied)
  api.search('细胞呼吸')
  assert.throws(() => api.annotate({ selection: next.selection, text: '重搜' }), denied)
  assert.throws(() => api.select(ref(rows[0])), denied)
  const final = choose(api)
  t.mock.timers.enable({ apis: ['Date'], now: final.expiresAt })
  assert.throws(() => api.annotate({ selection: final.selection, text: '过期' }), denied)
  assert.deepEqual(api.lookup(''), [])
})

test('UniPapers、UniAnki 生成可溯源记录，关闭后按批注、问题、答案或摘录查回', async t => {
  const { api, open, inspect, root } = sandbox(t)
  const item = choose(api)
  const { selection } = item
  item.text = '伪造的投影'
  const annotation = api.annotate({ selection, text: '补记：观察对照组' })
  const card = await api.makeCard(flash(selection))
  api.close()
  const next = open(true)
  assert.equal(next.search('').length, 3)
  assert.deepEqual(next.lookup('观察对照组'), [annotation])
  assert.deepEqual(next.lookup('如何储能'), [card])
  assert.deepEqual(next.lookup('转化'), [card, annotation])
  assert.deepEqual(next.lookup('伪造'), [])
  assert.throws(() => next.annotate({ selection, text: '上次会话' }), { code: 'INVALID_SELECTION' })
  const kernels = inspect()
  const [excerpt] = new QuoteSubengine(kernels).listExcerpts({ query: '观察对照组' })
  assert.equal(excerpt.id, annotation.id)
  assert.equal(excerpt.locator, item.source)
  assert.equal(excerpt.quoteText, item.medium.value.value)
  assert.equal(excerpt.page, '3')
  const cards = new UniCardsStore(root, { kernels })
  const [row] = await cards.listCards({ query: '储能' })
  assert.equal(row.note.id, card.id)
  assert.equal(row.note.fields.Back, card.back)
  assert.equal(row.note.sourcePointer, item.source)
  const noteId = kernels.pointer.resolve('unicard://note/' + card.id).id
  const clipId = kernels.pointer.resolve(item.source).id
  assert.equal(kernels.db.sqlQuery("SELECT 1 FROM edges WHERE rel_type='DERIVED_FROM' AND src_id=? AND dst_id=?",
    [noteId, clipId]).length, 1)
})

test('双击、并发连接与重开后重试共用一个结果，不覆盖不同的内容', async t => {
  const { api, open, inspect } = sandbox(t)
  const other = open()
  const { selection } = choose(api)
  const input = { selection, text: '相同的批注' }
  assert.deepEqual(api.annotate(input), api.annotate(input))
  assert.notEqual(api.annotate({ ...input, text: '另一条' }).id, api.annotate(input).id)
  const [first, duplicate, rival] = await Promise.all([
    api.makeCard(flash(selection)), api.makeCard(flash(selection)), other.makeCard(flash(choose(other).selection)),
  ])
  assert.deepEqual(first, duplicate)
  assert.deepEqual(first, rival)
  api.close()
  other.close()
  const again = open()
  assert.deepEqual(await again.makeCard(flash(choose(again).selection)), first)
  assert.equal(again.lookup('').length, 3)
  const { db } = inspect()
  assert.equal(db.sqlQuery('SELECT * FROM cards_cards').length, 1)
  assert.equal(db.sqlQuery('SELECT * FROM cards_notes').length, 1)
})

test('换源或另一个连接改写后撤销，连已排队的制卡、指针和回执也一起回滚', async t => {
  const { api, inspect } = sandbox(t)
  const { db } = inspect()
  const selection = choose(api).selection
  const pending = api.makeCard(flash(selection))
  api.search('')
  await assert.rejects(pending, { code: 'INVALID_SELECTION' })
  const second = choose(api).selection
  const another = api.makeCard(flash(second))
  for (const page of [42, 3]) {
    db.sqlExec("UPDATE datasets SET json=json_set(json, '$.payload.clips[0].page', ?) WHERE id='leaves'", [page])
  }
  await assert.rejects(another, { code: 'STALE_SOURCE' })
  assert.throws(() => api.annotate({ selection: second, text: '过期' }), { code: 'STALE_SOURCE' })
  assert.deepEqual(api.lookup(''), [])
  assert.equal(db.sqlQuery('SELECT * FROM cards_notes').length, 0)
  assert.equal(db.sqlQuery('SELECT * FROM cards_cards').length, 0)
  assert.equal(db.sqlQuery("SELECT * FROM nodes WHERE kind='card.note'").length, 0)
  const now = choose(api).selection
  assert.equal((await api.makeCard(flash(now))).kind, 'card')
  db.sqlExec("UPDATE unidit_types SET slots_json='[]' WHERE id='research-evidence'")
  assert.throws(() => api.annotate({ selection: now, text: '缺失约束' }), { code: 'STALE_SOURCE' })
})

test('CSV 仅含当前选择，原库移走后可独立读取，保留引号换行，防止公式执行', async t => {
  const { api, dbPath, directory } = sandbox(t)
  const { selection, source, version } = choose(api)
  const memo = api.annotate({ selection, text: '引号 "a", 下一行\n新行' })
  const card = await api.makeCard({ selection, front: '=1+1', back: '@example' })
  const outputs = [memo, card].map(item => api.export(ref(item)))
  assert.throws(() => api.export({ id: card.id, version: memo.version }), { code: 'STALE_SOURCE' })
  assert.throws(() => api.export({ ...ref(memo), path: '../unrelated' }), { code: 'INVALID_INPUT' })
  api.close()
  renameSync(dbPath, dbPath + '.offline')
  const rows = outputs.map(output => {
    const file = join(directory, output.filename)
    writeFileSync(file, output.raw)
    const bytes = readFileSync(file)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), output.sha256)
    assert.doesNotMatch(output.raw, /禁止投影|细胞呼吸|叶绿素|research\.sqlite/)
    assert.ok(!output.raw.includes(selection) && !output.raw.includes(directory))
    const [header, row] = parseOfficeDocumentBuffer(bytes, output.filename).sheets[0].rows
    assert.equal(header[7], '原件位置')
    assert.equal(row[7], source)
    assert.equal(row[8], version)
    assert.equal(row[9], output.losses.join('、'))
    return row
  })
  assert.deepEqual(rows[0].slice(4, 7), [memo.text, '', ''])
  assert.deepEqual(rows[1].slice(4, 7), ['', "'=1+1", "'@example"])
})

test('拒绝被改写的结果或缺失的目标，禁止以旧回执再次写入', async t => {
  const { api, inspect } = sandbox(t)
  const { selection } = choose(api)
  const annotation = api.annotate({ selection, text: '原批注' })
  const card = await api.makeCard(flash(selection))
  const { db } = inspect()
  db.sqlExec("UPDATE nodes SET props_json=json_set(props_json,'$.note','已被改写') WHERE id=?", [annotation.id])
  db.sqlExec('DELETE FROM cards_cards')
  for (const item of [annotation, card]) assert.throws(() => api.export(ref(item)), { code: 'STALE_SOURCE' })
  await assert.rejects(api.makeCard(flash(selection)), { code: 'STALE_SOURCE' })
  assert.equal(db.sqlQuery('SELECT * FROM cards_notes').length, 1)
})

test('UniCards 普通写入保持原调用，带同步检查的更新失败时还原卡片和附属写入', async t => {
  const { root, inspect } = sandbox(t, false)
  const kernels = inspect()
  const cards = new UniCardsStore(root, { kernels })
  const { note } = await cards.upsertNote({ modelId: 'basic', fields: { Front: '原问题', Back: '原答案' } })
  const edit = { id: note.id, modelId: 'basic', fields: { Front: '新问题', Back: '新答案' } }
  await assert.rejects(cards.upsertNoteChecked(edit, saved => {
    assert.deepEqual(saved.note.fields, edit.fields)
    kernels.db.setMeta('test-write', true)
    throw new Error('abort')
  }), /abort/)
  assert.equal(kernels.db.getMeta('test-write'), undefined)
  await assert.rejects(cards.upsertNoteChecked(edit, async () => {}), /must be synchronous/)
  const [row] = await cards.listCards({})
  assert.deepEqual(row.note.fields, note.fields)
})
