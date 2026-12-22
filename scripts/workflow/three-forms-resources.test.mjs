import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { DbKernel } from '../../packages/uniengine/dist/kernels/db/index.js'
import { PointerKernel } from '../../packages/uniengine/dist/kernels/pointer/index.js'
import {
  createMindMapDocument, createMindMapNode, parseUmFile, serializeUmFile,
} from '../../packages/unimap-engine/dist/index.js'
import { createStore } from './three-forms-resources.fixture.mjs'

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'union-resources-'))
  const connections = []
  t.after(() => {
    for (const db of connections) if (!db.isClosed()) db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const open = (name, grants, seed) => {
    const db = new DbKernel({ path: join(dir, name) })
    connections.push(db)
    return { db, ...createStore(db, grants, seed) }
  }
  const file = join(dir, 'local.txt')
  writeFileSync(file, '本地正文')
  const grants = { read: new Set(['local-1', 'web-7']), export: new Set(['local-1', 'web-7']), write: new Set() }
  const source = open('source.sqlite', grants, [
    { id: 'local-1', revision: 1, kind: 'local', locator: file, title: '观测笔记',
      body: readFileSync(file, 'utf8'), privateNote: '本地私密信息' },
    { id: 'web-7', revision: 3, kind: 'web', locator: 'https://example.invalid/private',
      title: '观测简报', body: '夜间晴朗', privateNote: '网页内部备注' },
    { id: 'blocked', revision: 1, kind: 'local', locator: 'restricted.txt',
      title: '观测保密', body: '无权读取', privateNote: '' },
  ])
  const output = { read: new Set(['note', 'other']), export: new Set(), write: new Set(['note', 'other']) }
  return { dir, grants, source, output, target: () => open('target.sqlite', output) }
}

test('摄入 · 在授权索引中选取网页，图与单元格共用修订，制品只含有序选区', t => {
  const { source } = sandbox(t)
  const results = source.search('观测')
  assert.deepEqual(results, [
    { id: 'local-1', revision: 1, kind: 'local' },
    { id: 'web-7', revision: 3, kind: 'web' },
  ])
  assert.deepEqual(source.search('内部备注'), [])
  const selected = source.select(results[1], ['body', 'title'])
  const pointer = new PointerKernel(source.db)
  const record = pointer.typed.read(selected.record)
  assert.equal(record.kind, 'record')
  assert.deepEqual(record.fields.map(f => f.roleId), ['body', 'title'])
  const table = pointer.typed.read(selected.table).block
  assert.deepEqual(table.columns.map(c => c.id), ['body', 'title'])
  assert.deepEqual(table.rows[0].cells.map(c => c.target), record.fields.map(f => f.input.target))
  assert.equal(pointer.usesOf(record.fields[0].input.target).length, 2)
  assert.equal(selected.snapshot.origin.target.revision, '3')
  assert.deepEqual(selected.snapshot.content.block.rows[0].cells.map(c => c.value), ['夜间晴朗', '观测简报'])
  const raw = selected.publish()
  assert.doesNotMatch(raw, /本地|内部备注|保密|无权读取|example\.invalid|source\.sqlite|web-7/)
  const { root } = parseUmFile(raw).document
  assert.deepEqual(root.children.map(c => [c.id, c.data.typeId, c.text]),
    [['body', 'text', '夜间晴朗'], ['title', 'text', '观测简报']])
  const local = source.select(results[0], ['body']).publish()
  assert.doesNotMatch(local, /观测笔记|观测简报|私密|local\.txt|夜间晴朗/)
  assert.equal(parseUmFile(local).document.root.children[0].text, '本地正文')
})

test('摄入 · 拒绝越权、过期、缺失、重复和空选区。冻结前再次检查授权', t => {
  const { source, grants } = sandbox(t)
  const [web] = source.search('简报')
  assert.throws(() => source.select({ id: 'blocked', revision: 1 }, ['body']), /denied/)
  assert.throws(() => source.select({ ...web, revision: 2 }, ['body']), /stale/)
  for (const fields of [[], ['body', 'body'], ['privateNote'], ['missing']]) {
    assert.throws(() => source.select(web, fields), /selection/)
  }
  assert.equal(source.db.sqlQuery('SELECT * FROM typed_revisions').length, 0)
  const chosen = source.select(web, ['body'])
  grants.read.delete('web-7')
  assert.throws(() => chosen.publish(), /denied/)
  assert.deepEqual(source.search('简报'), [])
})

test('摄入 · 可读未必能交付，指针缺少正文或版本变化时不能冻结', t => {
  const { source, grants } = sandbox(t)
  const [web] = source.search('简报')
  const selected = source.select(web, ['body'])
  grants.export.delete('web-7')
  assert.throws(() => selected.publish(), /Export denied/)
  assert.equal(source.search('简报').length, 1)
  grants.export.add('web-7')
  source.db.sqlExec("UPDATE resources SET revision=4 WHERE id='web-7'")
  assert.throws(() => selected.publish(), /stale/)
  source.db.sqlExec("UPDATE resources SET body=' ' WHERE id='local-1'")
  assert.throws(() => source.select(source.search('笔记')[0], ['body']).publish(), /text/)
})

// Only the trusted browser codec and the file's bytes enter this fresh JS context.
function offlineEdit(raw) {
  const bundle = buildSync({
    entryPoints: [fileURLToPath(new URL('../../packages/unimap-engine/dist/codec/um.js', import.meta.url))],
    platform: 'browser', bundle: true, write: false, format: 'iife', globalName: 'codec',
  })
  return runInNewContext(bundle.outputFiles[0].text + `
    if (typeof fetch !== 'undefined' || typeof WebSocket !== 'undefined' ||
        typeof process !== 'undefined' || typeof require !== 'undefined') throw Error('Expected offline context')
    const { document } = codec.parseUmFile(raw)
    const body = document.root.children.find(c => c.id === 'body')
    if (body.text !== '夜间晴朗' || body.data.typeId !== 'text') throw Error('Missing offline content')
    body.text = '离线修订后多云'
    codec.serializeUmFile(document)
  `, { raw }, { timeout: 2000 })
}

const request = { node: 'body', operation: 'op-1', target: 'note', expectedRevision: null }

function external(text = '外来正文', typeId) {
  const root = createMindMapNode({ id: 'body', text, data: typeId ? { typeId } : undefined,
    children: [createMindMapNode({ text: '不发布的子节点' })] })
  return serializeUmFile(createMindMapDocument({ id: 'independent', root }), { format: 'json' })
}

function counts(db) {
  return ['resources', 'resource_index', 'receipts'].map(table => db.sqlQuery('SELECT count(*) AS n FROM ' + table)[0].n)
}

test('双向 · 断源离线编辑，仅生产指定节点，关闭目标库再重放仍然只写一次', t => {
  const { source, dir, target } = sandbox(t)
  const [web] = source.search('简报')
  const file = join(dir, 'report.um')
  writeFileSync(file, source.select(web, ['body', 'title']).publish())
  source.db.close()
  writeFileSync(file, offlineEdit(readFileSync(file, 'utf8')))
  const raw = readFileSync(file, 'utf8')
  const first = target()
  const plan = first.preview(raw, request)
  assert.equal(plan.snapshot.content.value, '离线修订后多云')
  assert.deepEqual(counts(first.db), [0, 0, 0])
  const receipt = { operation: 'op-1', target: 'note', revision: 1 }
  assert.deepEqual(plan.confirm(), receipt)
  first.db.close()
  const fresh = target()
  assert.deepEqual(fresh.preview(raw, request).confirm(), receipt)
  assert.deepEqual(counts(fresh.db), [1, 1, 1])
  assert.deepEqual(fresh.search('多云'), [{ id: 'note', revision: 1, kind: 'text' }])
  assert.deepEqual(fresh.search('简报'), [])
  for (const table of ['resources', 'resource_index', 'receipts']) {
    assert.doesNotMatch(JSON.stringify(fresh.db.sqlQuery('SELECT * FROM ' + table)), /观测简报|夜间晴朗|web-7/)
  }
})

test('生产 · 外来文件不需要原库指针，取消和撤权不写入', t => {
  const { target, output } = sandbox(t)
  const store = target()
  const raw = external()
  const plan = store.preview(raw, request)
  assert.match(plan.snapshot.origin.artifactDigest, /^[a-f0-9]{64}$/)
  assert.equal(plan.snapshot.origin.target, undefined)
  plan.cancel()
  assert.throws(() => plan.confirm(), /cancelled/)
  const second = store.preview(raw, request)
  output.write.delete('note')
  assert.throws(() => second.confirm(), /denied/)
  assert.throws(() => store.preview(raw, request), /denied/)
  assert.deepEqual(counts(store.db), [0, 0, 0])
  output.write.add('note')
  store.preview(raw, request).confirm()
  const [row] = store.db.sqlQuery('SELECT * FROM resources')
  assert.equal(row.body, '外来正文')
  assert.match(row.origin, /unimap:\/\/doc\/independent\?node=body/)
  assert.doesNotMatch(JSON.stringify(row), /不发布的子节点/)
})

test('生产 · 禁止空正文、类型不符、未知节点或空操作标识进入预览', t => {
  const store = sandbox(t).target()
  assert.throws(() => store.preview(external(' '), request), /text/)
  assert.throws(() => store.preview(external('42', 'integer'), request), /text/)
  assert.throws(() => store.preview(external(), { ...request, node: 'absent' }), /not found/)
  assert.throws(() => store.preview(external(), { ...request, operation: ' ' }), /operation/)
  assert.throws(() => store.preview(external('丢失\u0000后缀'), request), /text/)
  assert.throws(() => store.preview(external(), { ...request, expectedRevision: undefined }), /revision/)
  assert.deepEqual(counts(store.db), [0, 0, 0])
})

test('生产 · 同号改目标或内容均拒绝，过期更新不能覆盖新版，重放返回原始修订', t => {
  const store = sandbox(t).target()
  const raw = external()
  const first = store.preview(raw, request)
  first.confirm()
  assert.throws(() => store.preview(raw, { ...request, target: 'other' }).confirm(), /Operation conflict/)
  assert.throws(() => store.preview(external('不同正文'), request).confirm(), /Operation conflict/)
  assert.throws(() => store.preview(raw, { ...request, expectedRevision: 1 }).confirm(), /Operation conflict/)
  const stale = store.preview(raw, { ...request, operation: 'op-3', expectedRevision: 1 })
  const next = store.preview(external('修订二'), { ...request, operation: 'op-2', expectedRevision: 1 })
  assert.equal(next.confirm().revision, 2)
  assert.throws(() => stale.confirm(), /Version conflict/)
  assert.equal(first.confirm().revision, 1)
  assert.deepEqual(store.search('外来正文'), [])
  assert.deepEqual(store.search('修订二'), [{ id: 'note', revision: 2, kind: 'text' }])
  assert.deepEqual(counts(store.db), [1, 1, 2])
})

test('恢复 · 索引重建失败回滚全部变更，原操作可重新确认', t => {
  const store = sandbox(t).target()
  const plan = store.preview(external(), request)
  store.db.sqlExec(`CREATE TRIGGER reject_index BEFORE INSERT ON resource_index
    BEGIN SELECT RAISE(ABORT, 'index unavailable'); END`)
  assert.throws(() => plan.confirm(), /index unavailable/)
  assert.deepEqual(counts(store.db), [0, 0, 0])
  store.db.sqlExec('DROP TRIGGER reject_index')
  assert.equal(plan.confirm().revision, 1)
  assert.deepEqual(store.search('外来正文'), [{ id: 'note', revision: 1, kind: 'text' }])
})

test('恢复 · SQL 未报错却漏建索引时，读回失败保留原资源、旧索引和原回执', t => {
  const store = sandbox(t).target()
  store.preview(external(), request).confirm()
  const next = store.preview(external('待更新'), { ...request, operation: 'op-2', expectedRevision: 1 })
  store.db.sqlExec(`CREATE TRIGGER omit_index BEFORE INSERT ON resource_index
    BEGIN SELECT RAISE(IGNORE); END`)
  assert.throws(() => next.confirm(), /readback/)
  assert.equal(store.db.sqlQuery('SELECT body FROM resources')[0].body, '外来正文')
  assert.deepEqual(store.search('外来正文'), [{ id: 'note', revision: 1, kind: 'text' }])
  assert.deepEqual(counts(store.db), [1, 1, 1])
})
