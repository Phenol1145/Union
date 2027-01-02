import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { compileFunction } from 'node:vm'
import { build } from 'esbuild'

// Expose the file codec only to this suite, keeping the host API and VS Code sessions unchanged.
const source = new URL('../src/builtins/unimapEditors.ts', import.meta.url)
const bundle = await build({
  stdin: { contents: readFileSync(source, 'utf8') + '\nexport { decode }\n',
    resolveDir: fileURLToPath(new URL('.', source)), loader: 'ts' },
  bundle: true, write: false, platform: 'node', format: 'cjs', external: ['vscode'],
})
const module = { exports: {} }
compileFunction(bundle.outputFiles[0].text, ['module', 'require'])(module, createRequire(import.meta.url))
const open = file => module.exports.decode(JSON.stringify(file), 'sample.um')
const save = codec => JSON.parse(codec.encode(codec.wrapper.document))
const legacy = () => ({
  version: '1.4.43', template: 'default', custom: { tags: ['preserve'] },
  root: { data: { text: '\\frac{x}{y}', marker: 8, typeId: 'other-plugin' },
    children: [{ data: { text: 'slot', expandState: 'collapse' }, children: [] }] },
})

test('Kity keeps raw content and stable IDs through typed views, role nodes, edits and removal', () => {
  const original = legacy()
  const codec = open(original)
  const { root } = codec.wrapper.document
  assert.equal(root.data, undefined)
  assert.deepEqual(save(codec), original)
  const typed = { nodeKind: 'block', typeId: 'relation', valueType: 'text',
    math: { display: false }, entityView: { id: 'formula' } }
  const role = { nodeKind: 'edge-type', edgeRole: 'example', targetType: 'formula' }
  root.data = structuredClone(typed)
  root.children[0].data = structuredClone(role)
  const encoded = save(codec)
  assert.deepEqual(encoded, {
    ...original,
    root: {
      data: { ...original.root.data, id: root.id, unionEntityV1: typed },
      children: [{ data: { ...original.root.children[0].data, id: root.children[0].id, unionEntityV1: role }, children: [] }],
    },
  })
  const second = open(encoded)
  const loaded = second.wrapper.document.root
  assert.deepEqual(loaded.data, typed)
  assert.equal(loaded.children[0].parentId, root.id)
  assert.deepEqual(loaded.children[0].data, role)
  delete loaded.data.entityView
  assert.equal(save(second).root.data.unionEntityV1.entityView, undefined)
  delete loaded.data
  const cleared = save(second)
  assert.deepEqual(cleared.root.data, { ...original.root.data, id: root.id })
  assert.equal(open(cleared).wrapper.document.root.data, undefined)
  delete root.data
  assert.equal(save(codec).root.data.id, root.id, 'an ID minted on the first edit survives clearing in the same session')
})

test('Kity preserves local builtin choices without admitting unregistered special IDs', () => {
  const codec = open(legacy())
  for (const id of ['@native','@math','@code','@source','@markdown','@table','@unknown']) {
    codec.wrapper.document.root.data = {nodeKind:'block', typeId:'lens', entityView:{id}}
    const current = open(save(codec)).wrapper.document.root.data
    assert.equal(current.entityView?.id, id === '@unknown' ? undefined : id)
  }
})

test('Kity reads only entity metadata and never imports or writes arbitrary editor state', () => {
  const file = legacy()
  file.root.data.id = 'stable'
  file.root.data.unionEntityV1 = {
    nodeKind: 'block', typeId: 'snippet', entityView: { id: 'code', html: 'untrusted' },
    code: { language: 'c++', source: 'replaced' }, pointerRef: { uri: 'secret' }, unknown: 'legacy',
  }
  const codec = open(file)
  const { root } = codec.wrapper.document
  assert.deepEqual(root.data, {
    nodeKind: 'block', typeId: 'snippet', entityView: { id: 'code' }, code: { language: 'c++' },
  })
  assert.equal(root.text, '\\frac{x}{y}')
  assert.deepEqual(save(codec), file, 'an unchanged extension round-trips unknown legacy fields')
  root.data.note = 'transient'
  root.data.code = { language: 'lean', source: 'must not write' }
  root.data.entityView = { id: 'source', html: 'must not write' }
  root.data.pointerRef = { uri: 'must not write' }
  const updated = save(codec)
  assert.equal(updated.root.data.id, 'stable')
  assert.equal(updated.root.data.unionEntityV1.unknown, 'legacy')
  assert.equal(JSON.stringify(updated).includes('must not write'), false)
  assert.equal(JSON.stringify(updated).includes('transient'), false)
  const reopened = open(updated).wrapper.document.root
  assert.deepEqual(reopened.data.code, { language: 'lean' })
  assert.deepEqual(reopened.data.entityView, { id: 'source' })
})

test('Kity malformed or foreign data does not become a display choice', () => {
  for (const invalid of ['foreign', [], { nodeKind: 'html', valueType: 'render',
    entityView: { id: '../bad' }, math: { display: 'true' }, code: { language: '<script>' } }]) {
    const file = legacy()
    file.root.data.unionEntityV1 = invalid
    const codec = open(file)
    assert.equal(codec.wrapper.document.root.data, undefined)
    assert.deepEqual(save(codec), file)
    if (typeof invalid !== 'object' || Array.isArray(invalid)) {
      codec.wrapper.document.root.data = { math: { display: true } }
      assert.throws(() => save(codec), /另存/, 'an opaque plugin payload cannot be overwritten')
    }
  }
})

test('Kity saves grids and pasted cells before the first view switch', () => {
  const table = { header:['value'], rows:[['x']] }
  const tableView = {datasetId:'t',rowIds:['r'],columnIds:['c'],cell:true}
  for (const data of [{table},{table,tableView},{graphView:{graphId:'g'}}]) {
    const codec=open(legacy())
    codec.wrapper.document.root.data=data
    const source=data.graphView ? 'graph' : data.tableView ? 'table' : 'inline'
    const query={version:1,source,view:data.graphView ? 'graph' : 'table'}
    assert.deepEqual(open(save(codec)).wrapper.document.root.data,{...data,query})
  }
})

test('Kity retains a validated query selector and its original table or graph binding only', () => {
  const table = { header:['value'], rows:[['x']], cellTypes:[[{kind:'formula'}]] }
  for (const data of [
    {query:{version:1,source:'algorithms',filter:{site:'luogu'},view:'graph'}},
    {query:{version:1,source:'table',view:'list'},table,
      tableView:{datasetId:'t',rowIds:['r'],columnIds:['c'],elements:[['a']],revision:1}},
    {query:{version:1,source:'graph',view:'table'},graphView:{graphId:'g',definition:'domain: {}',width:400}},
    {query:{version:1,source:'inline',view:'list'},table},
  ]) {
    const codec=open(legacy())
    codec.wrapper.document.root.data={...data,rows:['private']}
    assert.deepEqual(open(save(codec)).wrapper.document.root.data,data)
  }
  const codec=open(legacy())
  codec.wrapper.document.root.data={query:{version:1,source:'algorithms',view:'graph',filter:{accountId:'no'}}}
  assert.deepEqual(save(codec),legacy())
})

test('Kity cannot silently drop a new shared instance on a child', () => {
  const codec = open(legacy())
  codec.wrapper.document.root.children[0].data = { shared: { id: 'shared', mode: 'follow' } }
  assert.throws(() => save(codec), /另存/)
})
