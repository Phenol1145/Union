import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DbKernel } from '../../packages/uniengine/dist/kernels/db/index.js'
import {
  createMindMapDocument, createMindMapNode, parseUmFile, serializeUmFile,
} from '../../packages/unimap-engine/dist/index.js'
import { selectCell, emitMap, selectNode, preview, confirm } from './three-forms.fixture.mjs'

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'union-forms-'))
  const connections = []
  t.after(() => {
    for (const db of connections) if (!db.isClosed()) db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const open = (name) => {
    const db = new DbKernel({ path: join(dir, name) })
    connections.push(db)
    return db
  }
  const destination = open('target.sqlite')
  destination.sqlExec('CREATE TABLE collection (operation TEXT PRIMARY KEY, source TEXT, kind TEXT, body TEXT)')
  return { dir, open, destination }
}

test('摄入 S → M → U · 只交付选中的单元格，关闭原库后独立读取', (t) => {
  const { dir, open } = sandbox(t)
  const db = open('source.sqlite')
  db.sqlExec('CREATE TABLE terms (id TEXT PRIMARY KEY, label TEXT, private_note TEXT)')
  db.sqlExec("INSERT INTO terms VALUES ('r1','未选条目','无关内容'),('r2','选中的定义','私有字段')")
  const m = selectCell(db, 'r2')
  assert.equal(m.pointer.uri, 'unidataset://tables/terms#cell=r2:label')
  assert.equal(m.text, '选中的定义')
  assert.throws(() => emitMap({ ...m, text: '' }), /reference alone/)
  assert.throws(() => selectCell(db, 'missing'), /not found/)
  const artifact = join(dir, 'selected.um')
  writeFileSync(artifact, emitMap(m))
  db.close()
  const raw = readFileSync(artifact, 'utf8')
  assert.doesNotMatch(raw, /未选条目|私有字段|无关内容|source\.sqlite/)
  const { document } = parseUmFile(raw)
  assert.equal(document.root.text, m.text)
  assert.equal(document.root.data.typeId, m.kind)
  assert.equal(document.root.data.pointerRef.pointerId, m.pointer.uri)
})

test('生产 U → M → S · 无摄入历史也能选择，取消零写入，重开后重试不重复', (t) => {
  const { destination, open } = sandbox(t)
  const other = createMindMapNode({ id: 'other', text: '不要导入' })
  const doc = createMindMapDocument({
    id: 'independent',
    root: createMindMapNode({ id: 'selected', text: '外来制品正文', children: [other] }),
  })
  const raw = serializeUmFile(doc)
  assert.throws(() => selectNode(raw, 'missing'), /not found/)
  const m = selectNode(raw, 'selected')
  assert.equal(selectNode(raw, 'other').text, '不要导入')
  assert.equal(m.pointer.kind, 'map_node')
  const request = preview(m, 'op-external')
  assert.equal(request.body, '外来制品正文')
  assert.equal(destination.sqlQuery('SELECT * FROM collection').length, 0)
  assert.equal(confirm(destination, request), 'inserted')
  destination.close()
  const fresh = open('target.sqlite')
  assert.equal(confirm(fresh, request), 'replayed')
  assert.throws(() => confirm(fresh, { ...request, body: 'changed' }), /conflict/)
  assert.deepEqual(fresh.sqlQuery('SELECT body FROM collection').map(r => r.body), ['外来制品正文'])
})

test('两向联测 · 离线编辑后的节点写入另一集合，原件与未选行不变', (t) => {
  const { open, destination } = sandbox(t)
  const db = open('source.sqlite')
  db.sqlExec('CREATE TABLE terms (id TEXT PRIMARY KEY, label TEXT)')
  db.sqlExec("INSERT INTO terms VALUES ('r1','原文'), ('r2','邻行')")
  const raw = emitMap(selectCell(db, 'r1'))
  db.close()
  const doc = parseUmFile(raw).document
  doc.root.text = '离线修改'
  const m = selectNode(serializeUmFile(doc), doc.root.id)
  assert.equal(m.kind, 'text')
  assert.equal(confirm(destination, preview(m, 'op-edited')), 'inserted')
  assert.equal(destination.sqlQuery('SELECT body FROM collection WHERE operation = ?', ['op-edited'])[0].body, '离线修改')
  assert.deepEqual(open('source.sqlite').sqlQuery('SELECT label FROM terms ORDER BY id').map(r => r.label), ['原文', '邻行'])
})

test('歧义输入 · 重复节点 ID 和空操作标识不能进入写入阶段', () => {
  const doc = createMindMapDocument({
    root: createMindMapNode({
      id: 'duplicated', text: '甲',
      children: [createMindMapNode({ id: 'duplicated', text: '乙' })],
    }),
  })
  const raw = serializeUmFile(doc, { format: 'json' })
  assert.throws(() => selectNode(raw, 'duplicated'), /Ambiguous/)
  assert.throws(() => preview({ text: '甲' }, '  '), /operation ID/)
})
