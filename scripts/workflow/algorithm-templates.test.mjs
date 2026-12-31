import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createEngineKernels, UniditSidecarEngine } from '../../packages/uniengine/dist/index.js'
import { algorithmTemplateIds as ids, algorithmTemplates } from '../../packages/uniengine/dist/algorithms/index.js'
import { runAlgorithmDemo } from './algorithm-catalog.mjs'

function open(root) {
  const kernels = createEngineKernels({ vaultRoot: root, dbPath: join(root, '.unimap', 'kernels.db') })
  const { editor, types } = new UniditSidecarEngine(kernels)
  function save(type) {
    return editor.save({
      workspace: editor.get().workspace, requestId: 'save-' + type.id, generation: 1,
      typeId: type.id, revision: 'new', type,
    })
  }
  return { ...kernels, editor, types, save }
}

function prepare(t) {
  const root = mkdtempSync(join(tmpdir(), 'union-algorithm-templates-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const first = open(root)
  try {
    for (const type of algorithmTemplates) assert.equal(first.save(type).status, 'saved')
  } finally {
    first.dispose()
  }
  const reopened = open(root)
  t.after(() => reopened.dispose())
  return { ...reopened, root }
}

test('shared editor compiles the catalog in dependency order and reopens views and type projections', t => {
  const roles = {
    Topic: ['id', 'name'],
    AlgorithmProblem: ['id', 'title', 'statement', 'input', 'output', 'constraints', 'topicIds', 'variantOf'],
    Listing: ['id', 'site', 'externalId', 'problemId', 'url', 'difficulty', 'contest'],
    Progress: ['accountId', 'listingId', 'state', 'review', 'notes'],
    Submission: ['id', 'accountId', 'listingId', 'verdict', 'submittedAt', 'language', 'sourceRef'],
  }
  assert.deepEqual(algorithmTemplates.map(type => type.id), Object.keys(roles).map(key => ids[key]))
  const { editor, root, vault, pointer, types } = prepare(t)
  const { config, revisions } = editor.get()
  for (const [name, fields] of Object.entries(roles)) {
    const id = ids[name]
    const type = config.types.find(entry => entry.id === id)
    assert.deepEqual(type.template.fields.map(f => f.role), fields)
    assert.deepEqual(type.entityViews, algorithmTemplates.find(entry => entry.id === id).entityViews)
    assert.ok(type.entityViews.length >= 2)
    assert.equal(type.entityViews[1].kind, 'table')
    assert.deepEqual(types.getType(id).slots.map(slot => slot.role), fields)
    assert.ok(vault.readText('UniDit/types/' + id + '.ud'))
    const schema = pointer.typed.read({ workspace: root, id: 'unidit.type:' + id, revision: revisions[id] })
    assert.deepEqual(schema.fields.map(f => f.roleId), ['definition', ...fields])
  }
})

const text = (role, value, typeId) => ({ role, value: { type: 'text', value }, ...(typeId && { typeId }) })

test('every persisted demo field passes the reopened editor schema with its actual target type',t=>{
  const {pointer,db,types}=prepare(t)
  const {snapshot}=runAlgorithmDemo(db)
  const read=pin=>pointer.typed.read(pin)
  const root=read({workspace:snapshot.workspace,id:'algorithm-catalog/root',revision:String(snapshot.revision)})
  const seen=new Set()
  for (const {input:ref} of root.fields) {
    const row=read(ref.target)
    const slots=row.fields.map(({roleId:role,input})=>{
      if (input.kind==='ref') return text(role,input.target.id,read(input.target).schema.id)
      assert.equal(input.kind,'value')
      return {role,value:{type:input.type,value:input.value}}
    })
    types.validateInstance(row.schema.id,slots)
    seen.add(row.schema.id)
  }
  assert.deepEqual(seen,new Set(Object.values(ids)))
})

test('instance checking preserves repeated fields, typed references, optional variants and review flags', t => {
  const { types } = prepare(t)
  const problem = [text('id', 'p'), text('title', 'Demo')]
  const validate = (...more) => types.validateInstance(ids.AlgorithmProblem, [...problem, ...more])
  validate()
  validate(text('topicIds', 'a', ids.Topic), text('topicIds', 'b', ids.Topic),
    text('constraints', 'n > 0'), text('constraints', 'n < 100'), text('variantOf', 'base', ids.AlgorithmProblem))
  assert.throws(() => validate(text('topicIds', 'x', ids.Listing)), /topicIds/)
  assert.throws(() => validate(text('variantOf', 'x', ids.Topic)), /variantOf/)
  assert.throws(() => validate(text('title', 'Duplicate')), /title/)
  assert.throws(() => types.validateInstance(ids.AlgorithmProblem, []), /id/)
  const progress = [text('accountId', 'me'), text('listingId', 'l', ids.Listing), text('state', 'attempted')]
  types.validateInstance(ids.Progress, [...progress, { role: 'review', value: { type: 'boolean', value: false } }])
  assert.throws(() => types.validateInstance(ids.Progress, [...progress, text('review', 'false')]), /review/)
})

test('listings retain numeric, textual, explicit null and absent difficulty, linked to one problem', t => {
  const { types } = prepare(t)
  const listing = [
    text('id', 'l'), text('site', 'codeforces'), text('externalId', '001A'), text('url', 'https://example.invalid/a'),
  ]
  const problem = text('problemId', 'p', ids.AlgorithmProblem)
  types.validateInstance(ids.Listing, [...listing, problem])
  for (const value of [{ type: 'text', value: 'Easy' }, { type: 'integer', value: 0 }, { type: 'null', value: null }]) {
    const result = types.validateInstance(ids.Listing, [...listing, problem, { role: 'difficulty', value }])
    assert.deepEqual(result.slots.at(-1).value, value)
  }
  assert.throws(() => types.validateInstance(ids.Listing, [...listing, text('problemId', 't', ids.Topic)]), /problemId/)
  const submission = [
    text('id', 's'), text('accountId', 'a'), text('verdict', 'AC'), text('submittedAt', '2024-02-29T13:05:31Z'),
  ]
  types.validateInstance(ids.Submission, [...submission, text('listingId', 'l', ids.Listing)])
  assert.throws(() => types.validateInstance(ids.Submission, [...submission, text('listingId', 'p', ids.AlgorithmProblem)]), /listingId/)
})

test('UniMap renders the same saved problem as a summary, a table and Markdown without changing data', async t => {
  const { tsImport } = await import('tsx/esm/api')
  const options = { parentURL: import.meta.url, tsconfig: fileURLToPath(new URL('../../tsconfig.json', import.meta.url)) }
  const { projectEntity, entityRender } = await tsImport('../../src/utils/entityViews.ts', options)
  const { assignNodeType } = await tsImport('../../src/utils/typedNodes.ts', options)
  const { editor } = prepare(t)
  const schema = editor.get().config.types.find(type => type.id === ids.AlgorithmProblem)
  const root = { id: 'root', text: 'Original', children: [] }
  assignNodeType(root, schema)
  function add(role, text, data = { valueType: 'text' }) {
    const hub = root.children.find(n => n.data.edgeRole === role)
    hub.children.push({ id: role + hub.children.length, parentId: hub.id, text, data, children: [] })
  }
  add('id', 'p')
  add('title', 'Split')
  add('statement', '**Example**')
  add('constraints', 'n > 0')
  add('constraints', 'n < 100')
  add('topicIds', 'Arithmetic', { nodeKind: 'block', typeId: ids.Topic })
  const original = structuredClone(root)
  assert.equal(projectEntity(root, schema).text, 'Split')
  const statement = projectEntity(root, schema, 'statement')
  assert.equal(entityRender(statement).kind, 'markdown')
  assert.equal(statement.text, '**Example**')
  const details = projectEntity(root, schema, 'details')
  assert.equal(entityRender(details).kind, 'table')
  assert.deepEqual(details.data.table.rows.slice(-3), [['约束', 'n > 0'], ['约束', 'n < 100'], ['算法主题', 'Arithmetic']])
  assert.deepEqual(root, original)
})
