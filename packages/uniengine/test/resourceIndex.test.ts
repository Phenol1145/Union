import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { createEngineHost } from '@uni/engine-host'
import { createGateway } from '../../unigateway/src/router.mjs'
import { readMedium } from '@uni/unidataset/medium'
import { DbKernel, PointerKernel } from '../dist/kernels/index.js'
import * as storage from '@uni/unidataengine/storage'

const alice = { userId: 'alice', workspaceId: 'w' }
const other = { userId: 'alice', workspaceId: 'other' }
const page = {
  url: 'https://EXAMPLE.invalid:443/news#section',
  html: '<head><title>快报 &amp; 天气</title><meta name="description" content="摘要"></head>' +
    '<body><p>晴朗</p><script>secret()</script><style>private</style><div hidden>隐藏</div>' +
    '<p>温度 18℃</p><img src="https://example.invalid/tracker"></body>',
}
const denied = { code: 'FORBIDDEN' }

function sandbox(t: TestContext) {
  const vaultRoot = mkdtempSync(join(tmpdir(), 'union-resource-'))
  const db = new DbKernel({ path: join(vaultRoot, 'source.sqlite') })
  t.after(() => {
    if (!db.isClosed()) db.close()
    rmSync(vaultRoot, { force: true, recursive: true })
  })
  const blocked = new Set<string>()
  function open(workspace = 'w', connection = db) {
    return new storage.ResourceIndex({
      workspace, vaultRoot, db: connection,
      authorize: ({ userId, id, revision, fields }) => userId === 'alice' && !blocked.has(id) &&
        !blocked.has(id + '@' + revision) && !fields?.some(f => blocked.has(f)),
    })
  }
  return { blocked, vaultRoot, db, open, index: open() }
}

test('网页去重与追溯 · 同 URL 不同片段复用身份，变更产生独立修订，查询不回源', t => {
  const { index, db, vaultRoot, open } = sandbox(t)
  const hit = index.ingestWeb(alice, page)
  assert.equal(hit.revision, '1')
  assert.equal(hit.digest, createHash('sha256').update(page.html).digest('hex'))
  assert.equal(hit.title, '快报 & 天气')
  assert.deepEqual(index.ingestWeb(alice, { ...page, url: 'https://example.invalid/news#two' }), hit)
  const first = index.snapshot(alice, hit)
  assert.equal(first.source, 'https://example.invalid/news')
  assert.equal(first.original, page.html)
  assert.equal(first.body, '晴朗 温度 18℃')
  assert.equal(first.description, '摘要')
  assert.deepEqual(index.search(alice, { query: '隐藏' }), [])
  const second = index.ingestWeb(alice, { ...page, html: '<title>预报</title><p>降雨</p>' })
  assert.equal(second.id, hit.id)
  assert.equal(second.revision, '2')
  assert.notEqual(second.digest, hit.digest)
  assert.deepEqual(index.search(alice, { query: '晴朗' }), [])
  assert.throws(() => index.select(alice, { ...hit, fields: ['body'] }), { code: 'CONFLICT' })
  assert.throws(() => index.ingestWeb(alice, { ...page, expectedRevision: '1' }), { code: 'CONFLICT' })
  db.close()
  const fresh = new DbKernel({ path: join(vaultRoot, 'source.sqlite') })
  try {
    const detached = open('w', fresh)
    assert.deepEqual(detached.search(alice, { query: '降雨' }), [second])
    assert.deepEqual(detached.snapshot(alice, hit), first)
    assert.deepEqual(detached.refresh(alice, second), { available: false, reason: 'FLOW_UNAVAILABLE' })
  } finally { fresh.close() }
})

test('权限按用户、工作区、资源、快照与选区复查，不返回未知字段或未选内容', t => {
  const { index, blocked, open } = sandbox(t)
  const hit = index.ingestWeb(alice, page)
  const another = open('other').ingestWeb(other, page)
  assert.notEqual(hit.id, another.id)
  assert.throws(() => index.search(other, { query: '' }), denied)
  assert.throws(() => index.ingestWeb(other, page), denied)
  assert.deepEqual(index.search({ ...alice, userId: 'guest' }, { query: '' }), [])
  const fragment = index.select(alice, { ...hit, fields: ['body'] })
  assert.deepEqual(readMedium(fragment.reference), {
    v: 1, kind: 'ref', target: { workspace: 'w', id: hit.id, revision: '1' },
    selection: { kind: 'cells', rows: [hit.id], columns: ['body'] },
  })
  assert.deepEqual(fragment.values, [{ field: 'body', type: 'text', value: '晴朗 温度 18℃' }])
  assert.doesNotMatch(JSON.stringify(fragment), /隐藏|example|快报|private|摘要/)
  for (const fields of [[], ['body', 'body'], ['original'], ['unknown']]) {
    assert.throws(() => index.select(alice, { ...hit, fields }), { code: 'INVALID_PARAMS' })
  }
  blocked.add('body')
  assert.throws(() => index.select(alice, { ...hit, fields: ['body'] }), denied)
  blocked.add(hit.id + '@1')
  assert.throws(() => index.snapshot(alice, hit), denied)
  blocked.add(hit.id)
  assert.deepEqual(index.search(alice, { query: '' }), [])
  assert.throws(() => index.ingestWeb(alice, page), denied)
})

test('本地文件改名保留身份，移除后保留可解释的历史快照，禁止越界与软链接', t => {
  const { index, vaultRoot } = sandbox(t)
  const path = join(vaultRoot, 'old.txt')
  writeFileSync(path, '本地文本')
  const old = index.indexFile(alice, { path: 'old.txt' })
  const next = join(vaultRoot, 'new.txt')
  renameSync(path, next)
  const renamed = index.indexFile(alice, { path: 'new.txt' })
  assert.equal(old.id, renamed.id)
  assert.equal(old.digest, renamed.digest)
  assert.equal(renamed.revision, '2')
  assert.equal(index.snapshot(alice, old).source, 'vault://old.txt')
  assert.equal(index.snapshot(alice, renamed).source, 'vault://new.txt')
  writeFileSync(path, '本地文本')
  assert.notEqual(index.indexFile(alice, { path: 'old.txt' }).id, old.id)
  symlinkSync(path, join(vaultRoot, 'alias.txt'))
  for (const path of ['../secret.txt', '/tmp/file.txt', 'alias.txt', 'source.sqlite']) {
    assert.throws(() => index.indexFile(alice, { path }), { code: 'FORBIDDEN' })
  }
  unlinkSync(next)
  const missing = index.indexFile(alice, { path: 'new.txt' })
  assert.equal(missing.status, 'missing')
  assert.equal(index.snapshot(alice, renamed).original, '本地文本')
  assert.doesNotMatch(JSON.stringify(index.search(alice, { query: '' })), /union-resource-|sqlite/)
})

test('重建仅处理当前工作区的索引，保留图、二维表格、制品与其他工作区', t => {
  const { index, open, db, vaultRoot } = sandbox(t)
  const page1 = index.ingestWeb(alice, page)
  const page2 = open('other').ingestWeb(other, page)
  const pointer = new PointerKernel(db)
  const pin = (id: string) => ({ workspace: 'w', id, revision: '1' })
  const graph = { v: 1, kind: 'value', type: 'text', value: '内容' }
  const table = { v: 1, kind: 'block', block: { kind: 'table',
    columns: [{ id: 'body', label: '正文', schema: pin('text') }], rows: [{ id: 'r1', cells: [graph] }] } }
  pointer.composeTyped([{ pin: pin('graph'), expectedHead: null, content: graph },
    { pin: pin('table'), expectedHead: null, content: table }])
  const file = join(vaultRoot, 'saved.um')
  writeFileSync(file, 'mindmap\n  root((历史制品))')
  db.sqlExec("DELETE FROM storage_resource_index WHERE workspace='w'")
  assert.deepEqual(index.search(alice, { query: '晴朗' }), [])
  index.rebuild(alice)
  assert.deepEqual(index.search(alice, { query: '晴朗' }), [page1])
  assert.deepEqual(open('other').search(other, { query: '晴朗' }), [page2])
  assert.deepEqual(pointer.typed.read(pin('graph')), graph)
  assert.deepEqual(pointer.typed.read(pin('table')), table)
  assert.equal(readFileSync(file, 'utf8'), 'mindmap\n  root((历史制品))')
})

test('TableDB 保留原始备份，按稳定行列 ID 选择并保留值类型', t => {
  const { index, vaultRoot } = sandbox(t)
  const data = { meta: { id: 'terms', category: 'tables', version: 4, title: '术语表' }, payload: {
    columns: [{ id: 'c1', key: 'name', type: 'text', label: '名称' }, { id: 'c2', key: 'count', type: 'number', label: '数' }],
    rows: [{ id: 'a', cells: { name: '007', count: 0 } }, { id: 'b', cells: { name: '未选', count: 9 } }],
  } }
  const raw = JSON.stringify({ kind: 'unistorage.table-db', version: 1, id: 'terms', category: 'tables', data })
  const file = join(vaultRoot, 'terms.ustd')
  writeFileSync(file, raw)
  const hit = index.indexFile(alice, { path: 'terms.ustd' })
  const slice = index.selectTable(alice, { ...hit, rows: ['a'], columns: ['c2', 'c1'] })
  assert.deepEqual(slice.snapshot.content.block.rows[0].cells.map(c => c.value), [0, '007'])
  assert.deepEqual(slice.reference.target, { workspace: 'w', id: hit.id, revision: '1' })
  assert.deepEqual(slice.reference.selection.columns, ['c2', 'c1'])
  assert.doesNotMatch(JSON.stringify(slice), /未选/)
  assert.equal(readFileSync(file, 'utf8'), raw)
  writeFileSync(file, raw.replace('007', '008'))
  index.indexFile(alice, { path: 'terms.ustd' })
  assert.equal(index.snapshot(alice, hit).original, raw)
})

test('生产 · 重启后按同号对账，拒绝同号换目标或版本，索引写入失败整笔回滚', t => {
  const { db, index, open, vaultRoot } = sandbox(t)
  const actor = { ...alice, idempotencyKey: 'write-1' }
  const note = { key: 'note', title: '标题', body: '选中的正文', expectedRevision: '' }
  assert.throws(() => index.storeText(alice, note), { code: 'INVALID_PARAMS' })
  index.storeText(actor, note)
  db.close()
  const fresh = new DbKernel({ path: join(vaultRoot, 'source.sqlite') })
  try {
    const reopened = open('w', fresh)
    const hit = reopened.storeText(actor, note)
    assert.equal(hit.revision, '1')
    assert.deepEqual(reopened.receipt(actor, { key: actor.idempotencyKey }), hit)
    assert.deepEqual(reopened.search(alice, { query: '正文' }), [hit])
    for (const changed of [{ key: 'other' }, { body: '改动' }, { expectedRevision: '1' }]) {
      assert.throws(() => reopened.storeText(actor, { ...note, ...changed }), { code: 'CONFLICT' })
    }
    const next = { ...actor, idempotencyKey: 'write-2' }
    const updated = { ...note, expectedRevision: '1', body: '第二版' }
    assert.throws(() => reopened.storeText(next, note), { code: 'CONFLICT' })
    fresh.sqlExec(`CREATE TRIGGER block_index BEFORE INSERT ON storage_resource_index
      BEGIN SELECT RAISE(IGNORE); END`)
    assert.throws(() => reopened.storeText(next, updated), { code: 'INTERNAL' })
    assert.deepEqual(reopened.search(alice, { query: '正文' }), [hit])
    assert.throws(() => reopened.receipt(next, { key: next.idempotencyKey }), { code: 'NOT_FOUND' })
    fresh.sqlExec('DROP TRIGGER block_index')
    assert.equal(reopened.storeText(next, updated).revision, '2')
    assert.deepEqual(reopened.storeText(actor, note), hit)
    assert.deepEqual(reopened.search(alice, { query: '正文' }), [])
    assert.equal(reopened.snapshot(actor, hit).original, note.body)
  } finally { fresh.close() }
})

test('网页再次投递旧响应不会覆盖新页面，失败不覆盖上次成功内容', t => {
  const { index } = sandbox(t)
  const actor = { ...alice, idempotencyKey: 'fetch-1' }
  const original = index.ingestWeb(actor, page)
  const updated = index.ingestWeb({ ...actor, idempotencyKey: 'fetch-2' }, { ...page, html: '新正文' })
  assert.deepEqual(index.ingestWeb(actor, page), original)
  assert.throws(() => index.ingestWeb(actor, { ...page, html: '替换' }), { code: 'CONFLICT' })
  assert.throws(() => index.ingestWeb(alice, { ...page, html: '' }), { code: 'INVALID_PARAMS' })
  assert.throws(() => index.ingestWeb(alice, { ...page, url: 'https://name:pw@example.invalid/a' }),
    { code: 'INVALID_PARAMS' })
  assert.deepEqual(index.search(alice, { query: '新正文' }), [updated])
})

test('Cordis · 真实插件挂载、选区、拒绝跨工作区写入与卸载重挂', async t => {
  const { index } = sandbox(t)
  const manifest = storage.storageManifest
  const gateway = createGateway({ approved: [manifest] })
  const host = createEngineHost({ id: 'unidataengine', approved: [manifest], gateway })
  const session = gateway.open({ ...alice, entry: 'workflow' })
  const deniedSession = gateway.open({ ...other, entry: 'workflow' })
  const call = (method, params, key?) => session.call({
    ns: 'storage.resources', method, params, ...(key && { idempotencyKey: key }),
  })
  try {
    await host.start([storage.createStoragePlugin(index)])
    await assert.rejects(call('ingestWeb', page), denied)
    for (const op of manifest.operations) {
      gateway.grant({ ...alice, id: op.id, operationId: op.id, permissions: op.permissions })
    }
    await assert.rejects(deniedSession.call({ ns: 'storage.resources', method: 'ingestWeb', params: page }), denied)
    const { id, revision } = await call('ingestWeb', page)
    assert.equal((await call('select', { id, revision, fields: ['body'] })).values[0].value, '晴朗 温度 18℃')
    assert.equal((await call('snapshot', { id, revision })).original, page.html)
    const note = await call('storeText', { key: 'one', expectedRevision: '', body: '写入', title: '卡片' }, 'op')
    assert.deepEqual(await call('receipt', { key: 'op' }), note)
    await host.unload(manifest.id)
    await assert.rejects(call('search', { query: '' }), { code: 'METHOD_NOT_FOUND' })
    await host.mount([storage.createStoragePlugin(index)])
    assert.equal((await call('search', { query: '晴朗' }))[0].id, id)
    gateway.revoke('storage.resources.search')
    await assert.rejects(call('search', { query: '' }), denied)
  } finally { await host.stop(); gateway.close() }
})

test('旧版 TableDB · 兼容扁平行和单元格对象，保留公式与文本，缺少稳定 ID 时保留备份并拒绝猜测', t => {
  const { index, vaultRoot } = sandbox(t)
  const file = join(vaultRoot, 'legacy.ustd')
  const save = data => {
    const raw = JSON.stringify({ kind: 'unistorage.table-db', version: 1, category: 'tables', id: 't', name: '历史表', data })
    writeFileSync(file, raw)
    const hit = index.indexFile(alice, { path: 'legacy.ustd' })
    assert.equal(index.snapshot(alice, hit).original, raw)
    return hit
  }
  const plain = save({ columns: ['id', 'score'], rows: [{ id: 'r1', score: 95 }] })
  const plainCell = index.selectTable(alice, { ...plain, rows: ['r1'], columns: ['score'] })
  assert.equal(plainCell.snapshot.content.block.rows[0].cells[0].value, 95)
  const rich = save({
    columns: [{ id: 'a:b', name: '公式' }, { id: 'c', name: '数' }, { id: 'h', name: '未选' }],
    rows: [{ id: 'r:1', cells: { 'a:b': 'x^2', c: '007', h: '未选' }, cellTypes: { 'a:b': { kind: 'formula' } } }],
  })
  const selected = index.selectTable(alice, { ...rich, rows: ['r:1'], columns: ['a:b', 'c'] })
  assert.deepEqual(selected.snapshot.content.block.rows[0].cells.map(c => c.value), ['x^2', '007'])
  assert.deepEqual(selected.formats, [{ row: 'r:1', column: 'a:b', kind: 'formula' }])
  assert.doesNotMatch(JSON.stringify(selected), /未选/)
  const broken = save({ rows: [{ a: 1 }] })
  assert.throws(() => index.selectTable(alice, { ...broken, rows: ['r1'], columns: ['a'] }), { code: 'INVALID_PARAMS' })
})

test('回执限定用户与任务，静默漏记回执不会提交正文', t => {
  const { index, db } = sandbox(t)
  const first = { ...alice, idempotencyKey: 'retry', taskId: 'task-1' }
  const second = { ...first, taskId: 'task-2' }
  const note = { key: 'one', title: '卡片', body: '第一条', expectedRevision: '' }
  const saved = index.storeText(first, note)
  assert.throws(() => index.receipt(second, { key: 'retry' }), { code: 'NOT_FOUND' })
  assert.throws(() => index.receipt({ ...first, userId: 'bob' }, { key: 'retry' }), { code: 'NOT_FOUND' })
  db.sqlExec(`CREATE TRIGGER omit_receipt BEFORE INSERT ON storage_resource_receipts
    BEGIN SELECT RAISE(IGNORE); END`)
  assert.throws(() => index.storeText(second, { ...note, key: 'two' }), { code: 'INTERNAL' })
  assert.deepEqual(index.search(first, { query: '卡片' }), [saved])
})
