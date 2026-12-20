import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DbKernel } from '../../packages/uniengine/dist/kernels/db/index.js'
import {
  createMindMapDocument, createMindMapNode, parseUmFile, serializeUmFile,
} from '../../packages/unimap-engine/dist/index.js'
import { openForms, pilotSnapshot } from './forms-core.mjs'

function sandbox(t, seed = false) {
  const directory = mkdtempSync(join(tmpdir(), 'union-forms-core-'))
  const cleanup = []
  t.after(() => {
    for (const resource of cleanup.reverse()) resource.close()
    rmSync(directory, { recursive: true, force: true })
  })
  function track(resource) {
    cleanup.push(resource)
    return resource
  }
  const open = () => track(openForms({ directory, seed }))
  const db = name => track(new DbKernel({ path: join(directory, name + '.sqlite') }))
  return { directory, forms: open(), open, db }
}

test('只检索获准列，选中单元格在源库移走后仍可独立读取', t => {
  const { forms, directory, db } = sandbox(t, true)
  assert.equal(forms.search('').length, 2)
  assert.deepEqual(forms.search('隐藏备注'), [])
  assert.deepEqual(forms.search('%'), [])
  const [row] = forms.search('光合')
  assert.deepEqual(row, { id: 'r1', text: '光合作用', kind: 'text', version: row.version,
    medium: { version:1, value:{ type:'text',value:'光合作用' },
      source:{ uri:'unidataset://tables/terms#cell=r1:label', version:row.version } } })
  assert.match(row.version, /^[a-f0-9]{64}$/)
  const source = db('source')
  assert.match(source.sqlQuery("SELECT json FROM datasets WHERE id='terms'")[0].json, /隐藏备注/)
  assert.equal(source.sqlQuery("SELECT alias_uri FROM pointer_aliases WHERE alias_uri='unidataset://tables/terms'").length, 1)
  const { raw, version, losses } = forms.ingest({ id: row.id, version: row.version })
  assert.equal(version, row.version)
  assert.ok(losses.includes('隐藏列'))
  const file = join(directory, 'selected.um')
  writeFileSync(file, raw)
  source.close()
  forms.close()
  renameSync(join(directory, 'source.sqlite'), join(directory, 'detached.sqlite'))
  const offline = readFileSync(file, 'utf8')
  assert.doesNotMatch(offline, /细胞呼吸|隐藏备注|source\.sqlite/)
  assert.ok(!offline.includes(directory))
  const { document: { root } } = parseUmFile(offline)
  assert.equal(root.text, '光合作用')
  assert.equal(root.data.valueType, 'text')
  assert.equal(root.data.pointerRef.pointerId, 'unidataset://tables/terms#cell=r1:label')
  assert.deepEqual(root.children, [])
})

test('拒绝未授权列、歧义选择以及修改又撤销后的过期版本', t => {
  const { forms, db } = sandbox(t, true)
  const { id, version } = forms.search('光合')[0]
  assert.throws(() => forms.ingest({ id, version, column: 'private' }), { code: 'INVALID_INPUT' })
  assert.throws(() => forms.ingest({ id: 'missing', version }), { code: 'NOT_FOUND' })
  assert.throws(() => forms.ingest({ id: 'r2', version }), { code: 'STALE_SOURCE' })
  const source = db('source')
  for (const text of ['改写', '光合作用']) {
    source.sqlExec("UPDATE datasets SET json=json_set(json, '$.payload.rows[0].cells.label', ?) WHERE id='terms'", [text])
  }
  assert.throws(() => forms.ingest({ id, version }), { code: 'STALE_SOURCE' })
  const fresh = forms.search('光合')[0]
  source.sqlExec("UPDATE datasets SET json=json_set(json, '$.payload.rows[1].id', 'r1') WHERE id='terms'")
  assert.throws(() => forms.ingest({ id, version: fresh.version }), { code: 'INVALID_INPUT' })
})

test('文本列中的对象不能被静默转成一段 JSON 交付', t => {
  const { forms, db } = sandbox(t, true)
  const source = db('source')
  source.sqlExec("UPDATE datasets SET json=json_set(json, '$.payload.rows[0].cells.label', json_object('private', '内部属性'))")
  assert.throws(() => forms.search('内部属性'), { code: 'INVALID_INPUT' })
})

function external(format = 'dsl') {
  const child = createMindMapNode({
    id: 'chosen', text: '外来正文', parentId: 'parent',
    data: { typeId: 'concept', note: '附注' }, position: { x: 12, y: 9 },
  })
  return serializeUmFile(createMindMapDocument({
    id: 'foreign', name: '外来制品', theme: 'dark',
    root: createMindMapNode({ id: 'parent', text: '无关节点', children: [child] }),
  }), { format })
}

test('离线编辑只替换选中节点的正文，保留其余字段和节点', t => {
  const { forms } = sandbox(t)
  for (const format of ['dsl', 'json']) {
    const raw = external(format)
    const version = createHash('sha256').update(raw).digest('hex')
    assert.deepEqual(forms.nodes(raw), [
      { id: 'parent', text: '无关节点', kind: 'text', medium: {
        version:1,value:{type:'text',value:'无关节点'},source:{uri:'unimap://doc/foreign?node=parent',version},
      } },
      { id: 'chosen', text: '外来正文', kind: 'concept', medium: {
        version:1,typeId:'concept',value:{type:'text',value:'外来正文'},source:{uri:'unimap://doc/foreign?node=chosen',version},
      } },
    ])
    const text = ' 第一行\n第二行 ::id(other) 🎼  '
    const result = forms.edit({ raw, nodeId: 'chosen', text })
    const expected = parseUmFile(raw).document
    expected.root.children[0].text = text
    assert.deepEqual(parseUmFile(result.raw).document, expected)
    assert.equal(forms.nodes(raw)[1].text, '外来正文')
  }
})

test('无显式 ID 的外来导图可稳定重选并保存', t => {
  const { forms } = sandbox(t)
  const raw = 'mindmap\n  root((独立制品))\n    外来正文'
  const nodes = forms.nodes(raw)
  assert.deepEqual(forms.nodes(raw), nodes)
  const saved = forms.edit({ raw, nodeId: nodes[1].id, text: '改写后' })
  assert.deepEqual(forms.nodes(saved.raw)[1], { ...nodes[1], text: '改写后', medium: {
    version:1,value:{type:'text',value:'改写后'},
    source:{uri:nodes[1].medium.source.uri,version:createHash('sha256').update(saved.raw).digest('hex')},
  } })
  const doc = parseUmFile(saved.raw).document
  assert.equal(doc.root.children[0].parentId, doc.root.id)
})

test('拒绝超限、非导图、歧义和畸形输入，错误不反射正文', t => {
  const { forms } = sandbox(t)
  const raw = external('json')
  const oversized = Array.from({ length: 2048 }, (_, i) => ({ id: 'n' + i, text: '节点', children: [] }))
  const invalid = [
    null, '保密', 'flowchart TD\n  A --> B', '中'.repeat(350_000),
    raw.replace('"chosen"', '"parent"'), raw.replace('"concept"', '42'),
    raw.replace('"Unimap"', '["Unimap"]'), raw.replace('"data":{', '"data":false,"other":{'),
    raw.replace('"外来正文"', '"\\u0000"'), raw.replace('"外来正文"', '""'),
    raw.replace('"children":[]', '"children":{}'),
    raw.replace('"children":[]', '"children":' + JSON.stringify(oversized)),
  ]
  for (const item of invalid) {
    assert.throws(() => forms.nodes(item), { code: 'INVALID_INPUT', message: 'INVALID_INPUT' })
  }
  for (const text of [' ', 'x'.repeat(32_769), '\0', '\ud800']) {
    assert.throws(() => forms.edit({ raw, nodeId: 'chosen', text }), { code: 'INVALID_INPUT' })
  }
  assert.throws(() => forms.edit({ raw, nodeId: 'missing', text: '修改' }), { code: 'NOT_FOUND' })
})

function selection(operation = 'op-external') {
  return { operation, target: 'notes', nodeId: 'chosen', raw: external() }
}

test('外来导图的预览只包含选中内容，取消时没有笔记、回执或审计写入', t => {
  const { forms, directory, db } = sandbox(t)
  const other = db('target')
  const version = () => other.sqlQuery('PRAGMA data_version')[0].data_version
  const before = version()
  const input = selection()
  const preview = forms.preview(input)
  assert.equal(preview.text, '外来正文')
  assert.equal(preview.kind, 'concept')
  assert.equal(preview.intent, 'insert')
  assert.equal(preview.source, 'unimap://doc/foreign?node=chosen')
  assert.equal(preview.inputVersion, createHash('sha256').update(input.raw).digest('hex'))
  assert.match(preview.version, /^[a-f0-9]{64}$/)
  assert.ok(preview.losses.includes('布局'))
  assert.doesNotMatch(JSON.stringify(preview), /附注|无关节点|dark/)
  assert.deepEqual(forms.cancel({ operation: input.operation }), { cancelled: true })
  assert.deepEqual(forms.lookup(''), [])
  assert.equal(version(), before)
  assert.ok(!existsSync(join(directory, 'source.sqlite')))
})

test('旧预览和被取消的操作号不能跨连接换正文或复用，保护记录不含原文', t => {
  const { forms, open, db, directory } = sandbox(t)
  const peer = open()
  const input = selection('private-preview-id')
  const plan = forms.preview(input)
  const alternate = { ...input, nodeId: 'parent' }
  assert.throws(() => peer.preview(alternate), { code: 'OPERATION_CONFLICT' })
  const other = peer.preview({ ...alternate, operation: 'another-preview' })
  assert.throws(() => peer.confirm({ ...other, operation: input.operation }), { code: 'OPERATION_CONFLICT' })
  assert.deepEqual(peer.cancel({ operation: input.operation }), { cancelled: true })
  assert.throws(() => forms.confirm(plan), { code: 'NOT_FOUND' })
  assert.throws(() => forms.preview(input), { code: 'OPERATION_CONFLICT' })
  const target = db('target')
  for (const table of ['notes', 'forms_operations', 'forms_audit']) {
    assert.deepEqual(target.sqlQuery('SELECT * FROM ' + table), [])
  }
  assert.doesNotMatch(readFileSync(join(directory, 'approvals.sqlite')).toString(),
    /正文|附注|节点|unimap:|private-preview-id|another-preview/)
})

test('未确认的同一选区重开后不能自动改用新目标版本，已落库的操作不能取消', t => {
  const { forms, open } = sandbox(t)
  const input = selection('held')
  const preview = forms.preview(input)
  const winner = forms.preview(selection('winner'))
  forms.confirm(winner)
  forms.close()
  const next = open()
  assert.throws(() => next.preview(input), { code: 'STALE_TARGET' })
  assert.throws(() => next.confirm(preview), { code: 'STALE_TARGET' })
  assert.throws(() => next.cancel({operation: 'winner'}), { code: 'OPERATION_CONFLICT' })
  assert.equal(next.confirm(winner).replayed, true)
  assert.equal(next.lookup('').length, 1)
})

test('两个进程同时用同一操作号预览不同节点时只能绑定其中一个', async t => {
  const { forms, directory } = sandbox(t)
  const runner = `
    const { openForms } = await import(process.argv[1])
    const forms = openForms({directory: process.argv[2]})
    process.once('message', input => {
      let result
      try { result = forms.preview(input) }
      catch (error) { result = {error:error.code} }
      finally { forms.close() }
      process.send(result, () => process.disconnect())
    })
    process.send('ready')
  `
  async function worker() {
    const child = spawn(process.execPath, ['--input-type=module', '-e', runner,
      new URL('./forms-core.mjs', import.meta.url).href, directory], {
      stdio: ['ignore','ignore','inherit','ipc'], timeout: 15000,
    })
    t.after(() => { if (child.connected) child.kill() })
    const exit = once(child, 'exit').then(([code]) => { throw Error('worker exited early: ' + code) })
    const read = () => Promise.race([once(child, 'message').then(([value]) => value), exit])
    assert.equal(await read(), 'ready')
    return input => {
      const result = read()
      child.send(input)
      return result
    }
  }
  const [left, right] = await Promise.all([worker(), worker()])
  const selected = selection()
  const results = await Promise.all([left(selected), right({ ...selected, nodeId: 'parent' })])
  assert.deepEqual(results.filter(row => row.error), [{ error: 'OPERATION_CONFLICT' }])
  const winner = results.find(row => !row.error)
  assert.deepEqual(forms.preview({ ...selected, nodeId: winner.nodeId }), winner)
  assert.equal(forms.confirm(winner).replayed, false)
  assert.deepEqual(forms.lookup('').map(row => row.text), [winner.text])
})

test('确认后重启进程，原预览与同一输入重建的预览都能对账，不重复写入', t => {
  const { forms, directory, open } = sandbox(t)
  const input = selection()
  const preview = forms.preview(input)
  const saved = forms.confirm(JSON.parse(JSON.stringify(preview)))
  assert.equal(saved.replayed, false)
  assert.equal(saved.operation, input.operation)
  assert.equal(typeof saved.id, 'string')
  forms.close()
  const runner = [
    'import { readFileSync } from "node:fs"',
    'const { openForms } = await import(process.argv[1])',
    'const forms = openForms({ directory: process.argv[2] })',
    'const result = forms.confirm(JSON.parse(readFileSync(0, "utf8")))',
    'forms.close()',
    'console.log(JSON.stringify(result))',
  ].join('\n')
  const out = execFileSync(process.execPath, [
    '--input-type=module', '-e', runner, new URL('./forms-core.mjs', import.meta.url).href, directory,
  ], { input: JSON.stringify(preview), encoding: 'utf8' })
  assert.deepEqual(JSON.parse(out), { ...saved, replayed: true })
  const fresh = open()
  assert.deepEqual(fresh.preview(input), preview)
  assert.deepEqual(fresh.confirm(preview), { ...saved, replayed: true })
  assert.deepEqual(fresh.lookup('来正'), [{
    id: saved.id, operation: input.operation, source: preview.source, text: '外来正文', kind: 'concept', medium: preview.medium,
  }])
  assert.deepEqual(fresh.lookup('无关节点'), [])
  assert.deepEqual(fresh.lookup("%' OR 1=1 --"), [])
})

test('同操作号换输入或目标报冲突，过期目标不写，审计不含正文', t => {
  const { forms, open, db } = sandbox(t)
  const competitor = open()
  const input = selection()
  const first = forms.preview(input)
  const secondInput = selection('op-other')
  const second = competitor.preview(secondInput)
  assert.equal(first.version, second.version)
  forms.confirm(first)
  assert.throws(() => competitor.confirm(second), { code: 'STALE_TARGET' })
  assert.throws(() => competitor.preview(secondInput), { code: 'STALE_TARGET' })
  assert.throws(() => competitor.preview({ ...secondInput, nodeId: 'parent' }), { code: 'OPERATION_CONFLICT' })
  assert.throws(() => forms.preview({ ...input, nodeId: 'parent' }), { code: 'OPERATION_CONFLICT' })
  for (const change of [{ text: '另一正文' }, { target: 'terms' }, { kind: 'text' }, { version: '0'.repeat(64) }]) {
    assert.throws(() => forms.confirm({ ...first, ...change }), { code: 'OPERATION_CONFLICT' })
  }
  assert.equal(forms.lookup('').length, 1)
  const target = db('target')
  const audit = target.sqlQuery('SELECT * FROM forms_audit ORDER BY rowid')
  assert.deepEqual(audit.map(row => row.outcome).slice(0, 3), ['committed', 'stale', 'conflict'])
  assert.doesNotMatch(JSON.stringify([audit, target.sqlQuery('SELECT * FROM forms_operations')]), /正文|附注|节点|unimap:|sqlite/)
})

test('事务故障不留笔记或回执，成功后即使笔记被删除也不重建', t => {
  const { forms, db } = sandbox(t)
  const target = db('target')
  const preview = forms.preview(selection())
  target.sqlExec("CREATE TRIGGER fail_audit BEFORE INSERT ON forms_audit BEGIN SELECT RAISE(ABORT,'simulated'); END")
  assert.throws(() => forms.confirm(preview), /simulated/)
  assert.deepEqual(forms.lookup(''), [])
  assert.equal(target.sqlQuery('SELECT * FROM forms_operations').length, 0)
  target.sqlExec('DROP TRIGGER fail_audit')
  assert.equal(forms.confirm(preview).replayed, false)
  target.sqlExec('DELETE FROM notes')
  assert.throws(() => forms.confirm(preview), { code: 'OUTCOME_UNKNOWN' })
  assert.deepEqual(forms.lookup(''), [])
})

test('首次写入读回不一致则回滚，不把错误内容或虚假回执留在目标库', t => {
  const { forms, db } = sandbox(t)
  const target = db('target')
  const preview = forms.preview(selection())
  target.sqlExec("CREATE TRIGGER alter_body AFTER INSERT ON notes BEGIN UPDATE notes SET text='不一致' WHERE id=NEW.id; END")
  assert.throws(() => forms.confirm(preview), { code: 'OUTCOME_UNKNOWN' })
  assert.deepEqual(forms.lookup(''), [])
  assert.equal(target.sqlQuery('SELECT * FROM forms_operations').length, 0)
  target.sqlExec('DROP TRIGGER alter_body')
  assert.equal(forms.confirm(preview).replayed, false)
  const [receipt] = target.sqlQuery('SELECT * FROM forms_operations')
  assert.equal(receipt.input_version, preview.inputVersion)
  assert.equal(receipt.version, preview.version)
})

test('未获准的目标、操作标识、来源或字段在写入前被拒绝', t => {
  const { forms } = sandbox(t)
  const input = selection()
  for (const change of [{ target: 'terms' }, { operation: ' ' }, { operation: 'op/2' }, { body: '伪造' }]) {
    assert.throws(() => forms.preview({ ...input, ...change }), { code: 'INVALID_INPUT' })
  }
  const preview = forms.preview(input)
  for (const change of [{ source: 'file:///tmp/file' }, { nodeId: 'parent' }, { text: '' }, { intent: 'update' },
    { target: 'other' }, { inputVersion: 1 }, { version: null }, { extra: 2 }]) {
    assert.throws(() => forms.confirm({ ...preview, ...change }), { code: 'INVALID_INPUT' })
  }
  assert.deepEqual(forms.lookup(''), [])
})

test('原始导图的指针不授权回写，查询长度与操作类型均受限', t => {
  const { forms } = sandbox(t, true)
  const [{ id, version }] = forms.search('光合')
  const { raw } = forms.ingest({ id, version })
  const [{ id: nodeId }] = forms.nodes(raw)
  const edited = forms.edit({ raw, nodeId, text: '重新整理' })
  const preview = forms.preview({ raw: edited.raw, nodeId, target: 'notes', operation: 'revision' })
  assert.match(preview.source, /^unimap:\/\/doc\//)
  assert.doesNotMatch(JSON.stringify(preview), /unidataset|光合/)
  for (const query of [undefined, {}, 'x'.repeat(257), '\0']) {
    assert.throws(() => forms.search(query), { code: 'INVALID_INPUT' })
    assert.throws(() => forms.lookup(query), { code: 'INVALID_INPUT' })
  }
  assert.throws(() => forms.confirm({ ...preview, target: 9n }), { code: 'INVALID_INPUT' })
  forms.confirm(preview)
  assert.equal(forms.lookup('重新整理')[0].source, preview.source)
  assert.equal(forms.ingest({ id, version }).source, 'unidataset://tables/terms#cell=r1:label')
})

test('按操作号精确检索，重开后不依赖源库和原件即可恢复原预览并重放', t => {
  const { forms, open, directory, db } = sandbox(t)
  const first = forms.preview(selection('op-1'))
  const saved = forms.confirm(first)
  forms.confirm(forms.preview(selection('op-11')))
  forms.close()
  const fresh = open()
  const target = db('target')
  const version = () => target.sqlQuery('PRAGMA data_version')[0].data_version
  const before = version()
  const key = { operation: 'op-1' }
  assert.deepEqual(fresh.find(key), [{
    id: saved.id, operation: 'op-1', source: 'unimap://doc/foreign?node=chosen', text: '外来正文', kind: 'concept', medium: first.medium,
  }])
  assert.deepEqual(fresh.find({ operation: 'op' }), [])
  const recovered = fresh.recover(key)
  assert.deepEqual(recovered, first)
  assert.equal(version(), before)
  assert.deepEqual(fresh.confirm(recovered), { ...saved, replayed: true })
  assert.equal(fresh.lookup('').length, 2)
  assert.ok(!existsSync(join(directory, 'source.sqlite')))
})

test('未提交、过期和无效操作号不能恢复为可提交预览', t => {
  const { forms } = sandbox(t)
  const key = { operation: 'op-stale' }
  const stale = forms.preview(selection(key.operation))
  assert.deepEqual(forms.find(key), [])
  assert.throws(() => forms.recover(key), { code: 'NOT_FOUND' })
  forms.confirm(forms.preview(selection('winner')))
  assert.throws(() => forms.confirm(stale), { code: 'STALE_TARGET' })
  assert.deepEqual(forms.find(key), [])
  assert.throws(() => forms.recover(key), { code: 'STALE_TARGET' })
  for (const input of [null, {}, { operation: '' }, { operation: "op' OR 1=1" }, { ...key, text: '伪造' }]) {
    assert.throws(() => forms.find(input), { code: 'INVALID_INPUT' })
    assert.throws(() => forms.recover(input), { code: 'INVALID_INPUT' })
  }
})

test('删除或修改笔记、损坏回执均中止恢复，不重建原件或笔记', t => {
  const { forms, db } = sandbox(t)
  const target = db('target')
  const changes = [
    "UPDATE notes SET text='替换正文'",
    "UPDATE notes SET source='file:///tmp/changed'",
    "UPDATE notes SET kind='other'",
    "UPDATE forms_operations SET request_hash='invalid'",
    "UPDATE forms_operations SET input_version=lower(hex(randomblob(32)))",
    "UPDATE forms_operations SET version=lower(hex(randomblob(32)))",
    'DELETE FROM notes',
  ]
  for (const [index, sql] of changes.entries()) {
    const key = { operation: 'damaged-' + index }
    forms.confirm(forms.preview(selection(key.operation)))
    target.sqlExec(sql + ' WHERE operation=?', [key.operation])
    assert.throws(() => forms.recover(key), { code: 'OUTCOME_UNKNOWN' })
  }
  assert.deepEqual(forms.find({ operation: 'damaged-6' }), [])
  assert.equal(forms.lookup('').length, changes.length - 1)
})

test('六种基本值经源列、独立导图、预览、数据库和回执往返，类型和值均不丢失', t => {
  const {forms,open,db} = sandbox(t,true)
  const plans = []
  const samples = [
    ['label','text','光合作用'],['count','integer',0],['ratio','number',0.125],
    ['verified','boolean',false],['observed','date','2024-02-29'],['missing','null',null],
  ]
  for (const [column,type,value] of samples) {
    const [cell] = forms.search(String(value),column)
    const expected = {type,value}
    assert.deepEqual(cell.medium.value,expected)
    assert.equal(cell.medium.source.uri,'unidataset://tables/terms#cell=r1:' + column)
    const artifact = forms.ingest({id:cell.id,version:cell.version,column})
    assert.deepEqual(artifact.medium,cell.medium)
    const {document:{root}} = parseUmFile(artifact.raw)
    assert.equal(root.data.valueType,type)
    assert.equal(root.data.typeId,undefined)
    assert.equal(root.text,String(value))
    if (column !== 'label') assert.doesNotMatch(artifact.raw,/光合作用|细胞呼吸|隐藏备注/)
    const [node] = forms.nodes(artifact.raw)
    assert.deepEqual(node.medium.value,expected)
    const plan = forms.preview({raw:artifact.raw,nodeId:node.id,target:'notes',operation:'type-' + type})
    assert.deepEqual(plan.medium,node.medium)
    assert.equal(plan.medium.source.uri,plan.source)
    assert.equal(plan.medium.source.version,artifact.sha256)
    assert.equal(forms.confirm(plan).replayed,false)
    plans.push(plan)
  }
  forms.close()
  const fresh = open()
  for (const plan of plans) {
    const key = {operation:plan.operation}
    assert.deepEqual(fresh.find(key)[0].medium,plan.medium)
    assert.deepEqual(fresh.recover(key),plan)
    assert.equal(fresh.confirm(plan).replayed,true)
  }
  const target = db('target')
  assert.equal(target.sqlQuery('SELECT COUNT(*) AS n FROM notes')[0].n,6)
  assert.doesNotMatch(JSON.stringify(target.sqlQuery('SELECT * FROM forms_audit')), /光合作用|2024-02-29|0\.125/)
})

test('缺字段、错列、隐式强转、手工损坏的值与伪造预览均不能写入',t=>{
  const {forms,db} = sandbox(t,true)
  assert.throws(()=>forms.search('','private'),{code:'INVALID_INPUT'})
  const [{id,version}] = forms.search('','count')
  assert.throws(()=>forms.ingest({id,version,column:'ratio'}),{code:'STALE_SOURCE'})
  const {raw} = forms.ingest({id,version,column:'count'})
  const [{id:nodeId}] = forms.nodes(raw)
  for(const text of ['1.25','1e2','9007199254740992','false',' ']) {
    assert.throws(()=>forms.edit({raw,nodeId,text}),{code:'INVALID_VALUE'})
  }
  const valid = forms.edit({raw,nodeId,text:'17'})
  const plan = forms.preview({raw:valid.raw,nodeId,target:'notes',operation:'edited'})
  assert.deepEqual(plan.medium.value,{type:'integer',value:17})
  for(const medium of [{version:1,ref:plan.source},{...plan.medium,value:{type:'integer',value:'17'}},
    {...plan.medium,value:{type:'integer',value:18}},{...plan.medium,source:{uri:plan.source,version:'other'}}]) {
    assert.throws(()=>forms.confirm({...plan,medium}))
  }
  assert.deepEqual(forms.lookup(''),[])
  const source = db('source')
  source.sqlExec("UPDATE datasets SET json=json_remove(json,'$.payload.rows[0].cells.missing')")
  assert.throws(()=>forms.search('','missing'),{code:'INVALID_VALUE'})
  source.sqlExec("UPDATE datasets SET json=json_set(json,'$.payload.rows[0].cells.verified',0)")
  assert.throws(()=>forms.search('','verified'),{code:'INVALID_VALUE'})
})

test('旧 typeId 只表示领域标签，未声明基本类型的数字形正文仍是文本',t=>{
  const {forms} = sandbox(t)
  const doc = createMindMapDocument({root:createMindMapNode({text:'007',data:{typeId:'integer'}})})
  const [item] = forms.nodes(serializeUmFile(doc))
  assert.deepEqual(item.medium.value,{type:'text',value:'007'})
  assert.equal(item.medium.typeId,'integer')
  doc.root.data.valueType = 'integer'
  assert.throws(()=>forms.nodes(serializeUmFile(doc)),{code:'INVALID_VALUE'})
  doc.root.data.valueType = 'concept'
  assert.throws(()=>forms.nodes(serializeUmFile(doc)),{code:'INVALID_VALUE'})
  doc.root.data = {typeId:'task',valueType:'boolean'}
  doc.root.text = 'false'
  const [task] = forms.nodes(serializeUmFile(doc))
  assert.equal(task.medium.typeId,'task')
  assert.deepEqual(task.medium.value,{type:'boolean',value:false})
})

test('旧表和旧回执重开后仍可恢复，不猜测标签或把字符串变成整数',t=>{
  const {forms,directory} = sandbox(t)
  const target = new DbKernel({path:join(directory,'legacy.sqlite')})
  const version = 'a'.repeat(64)
  const inputVersion = 'b'.repeat(64)
  const source = 'unimap://doc/foreign?node=chosen'
  const hash = createHash('sha256').update(JSON.stringify([
    'legacy','notes',version,'insert',inputVersion,source,'chosen','007','integer',
  ])).digest('hex')
  target.sqlExec('CREATE TABLE notes(id TEXT PRIMARY KEY, operation TEXT UNIQUE,source TEXT,text TEXT,kind TEXT)')
  target.sqlExec('CREATE TABLE forms_operations(operation TEXT PRIMARY KEY,request_hash TEXT,input_version TEXT,version TEXT,note_id TEXT)')
  target.sqlExec("INSERT INTO notes VALUES('id','legacy',?,'007','integer')",[source])
  target.sqlExec("INSERT INTO forms_operations VALUES('legacy',?,?,?,'id')",[hash,inputVersion,version])
  target.close()
  forms.close()
  const old=join(directory,'old')
  mkdirSync(old)
  renameSync(join(directory,'legacy.sqlite'),join(old,'target.sqlite'))
  const migrated = openForms({directory:old})
  t.after(()=>migrated.close())
  const plan=migrated.recover({operation:'legacy'})
  assert.deepEqual(plan.medium.value,{type:'text',value:'007'})
  assert.equal(plan.medium.typeId,'integer')
  assert.equal(migrated.confirm(plan).replayed,true)
  assert.equal(migrated.lookup('').length,1)
})

test('文本相同但基本类型被篡改时，查回和恢复均不能确认成功', t=>{
  const {forms,db} = sandbox(t,true)
  const [{id,version}] = forms.search('','count')
  const {raw} = forms.ingest({id,version,column:'count'})
  const [{id:nodeId}] = forms.nodes(raw)
  const plan = forms.preview({raw,nodeId,operation:'swapped',target:'notes'})
  forms.confirm(plan)
  const target = db('target')
  target.sqlExec("UPDATE notes SET medium_json=json_set(medium_json,'$.value.type','number')")
  assert.throws(()=>forms.recover({operation:'swapped'}),{code:'OUTCOME_UNKNOWN'})
  assert.throws(()=>forms.find({operation:'swapped'}),{code:'OUTCOME_UNKNOWN'})
  assert.throws(()=>forms.confirm(plan),{code:'OUTCOME_UNKNOWN'})
  assert.equal(forms.lookup('')[0].integrity,'conflict')
  // A nominal label can mask an altered primitive in the old summary columns.
  target.sqlExec("UPDATE notes SET medium_json=json_set(medium_json,'$.typeId','integer')")
  assert.throws(()=>forms.find({operation:'swapped'}),{code:'OUTCOME_UNKNOWN'})
  assert.equal(forms.lookup('')[0].integrity,'conflict')
  assert.equal(forms.lookup('')[0].medium, undefined)
})

test('旧选区与新内核共享冻结单元格，独立制品不继承源表身份', t => {
  const { forms } = sandbox(t, true)
  for (const column of ['label','count','ratio','verified','observed','missing']) {
    const [selected] = forms.search('', column)
    const snapshot = pilotSnapshot(selected.medium)
    const cell = snapshot.content.block.rows[0].cells[0]
    assert.equal(Object.isFrozen(cell), true)
    assert.deepEqual(cell, { v: 1, kind: 'value', ...selected.medium.value })
    assert.equal(snapshot.dependencies[0].id, cell.type)
    assert.equal(snapshot.origin.target.revision, selected.version)
    assert.deepEqual(snapshot.origin.selection, { kind: 'cells', rows: ['r1'], columns: [column] })
    const file = forms.ingest({ column, id: selected.id, version: selected.version })
    const [node] = forms.nodes(file.raw)
    const detached = pilotSnapshot(node.medium)
    assert.deepEqual(detached.origin, {
      artifactDigest: file.sha256, selection: { kind: 'cells', rows: [node.id], columns: ['text'] },
    })
    assert.deepEqual(detached.content.block.rows[0].cells[0], cell)
    assert.doesNotMatch(JSON.stringify(detached), /隐藏备注|细胞呼吸|unidataset:|pointerRef/)
  }
  const { medium } = forms.search('光合')[0]
  for (const uri of ['unidataset://tables/terms#cell=r1:private','unidataset://tables/other#cell=r1:label',
    'unidataset://tables/terms#cell=r1:count','unimap://doc/doc?tree=root']) {
    assert.throws(() => pilotSnapshot({ ...medium, source: { ...medium.source, uri } }), { code: 'INVALID_VALUE' })
  }
  assert.throws(() => pilotSnapshot({version:1,ref:medium.source.uri}), {code:'INVALID_VALUE'})
})
