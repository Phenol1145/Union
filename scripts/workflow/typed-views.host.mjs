// This process owns SQLite, Lean calls, Vue and the publisher. No runtime handles cross to the reader.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual as equal } from 'node:util'
import { applyTheme, renderDoc } from '../../packages/presentation/dist/index.js'
import { check, checkInputDigest, kernel } from '../../packages/type-kernel/dist/check.js'
import { TypedConstruction, freezeSelection } from '../../packages/uniengine/dist/gateway/index.js'
import { DbKernel, TypedGraph } from '../../packages/uniengine/dist/kernels/index.js'
import { ProductExportService } from '../../packages/uniengine/dist/product/index.js'
import { buildPilotInputs, buildTypedViewsFixture } from './typed-views.fixture.mjs'

const origin = target => ({ target, selection: { kind: 'object' } })
const scalar = (record, role) => record.fields.find(f => f.roleId === role).input.value
const themes = [
  { id: 'paper', revision: '1', accent: '#0f766e', gap: 12 },
  { id: 'slides', revision: '1', accent: '#4338ca', gap: 24 },
]

function template(owner, input, crystal) {
  const field = roleId => ({ path: [{ roleId: 'measurement' }, { roleId }] })
  const text = (key, value) => ({ key, component: 'Text', props: { value } })
  const sample = text('sample', `晶体 ${crystal.id} · 第 ${crystal.revision} 版　｜　合成样本\n`)
  const atoms = { key: 'atoms', component: 'Sequence', props: { items: field('atom'), separator: '–' } }
  const angle = {
    key: 'angle', component: 'Angle', props: { hundredths: field('hundredths'), unit: field('unit') },
  }
  const report = {
    key: 'report', component: 'Report', slots: {
      title: [text('title', '有向二面角测量报告')],
      body: [
        sample, atoms, angle,
        text('sign', '\n以虚线为零度方向，顺时针为负。\n记录步长为 0.01°，取值范围为 −180° 至 180°。'),
      ],
    },
  }
  const quiz = {
    key: 'quiz', component: 'Quiz', slots: {
      question: [sample, atoms, text('prompt', ' → 有向二面角是多少？')],
      answer: [angle],
    },
  }
  return { v: 1, id: owner.id, revision: owner.revision, input, root: owner.id === 'quiz' ? quiz : report }
}

async function register(service, target, options) {
  const reply = await service.check(target, options)
  if (reply.result?.status !== 'valid') throw new Error(reply.result?.diagnostics[0]?.code ?? 'ACCESS_DENIED')
  const receipt = await service.registerChecked(reply)
  if (receipt.status !== 'committed') throw new Error(receipt.code)
  return receipt
}

async function discover(service, hole, expected, restricted, selection) {
  const { goals } = service.openGoal()
  const missing = await check({ requestId: 'open', kernel, snapshot: hole, expected })
  assert.equal(missing.status, 'incomplete')
  assert.deepEqual(missing.goals, goals)
  await assert.rejects(service.check(restricted), { code: 'ACCESS_DENIED' })
  const rows = await service.candidates()
  const unavailable = rows.find(row => row.status === 'unavailable')
  if (unavailable) throw new Error(unavailable.diagnostics[0].code)
  const hits = rows.map(row => row.pin.id)
  const diagnostics = { missing: missing.diagnostics[0] }
  for (const row of rows) if (row.diagnostics.length) diagnostics[row.pin.id] = row.diagnostics[0]
  const accepted = rows.filter(row => row.status === 'valid').map(row => row.pin.id)
  const choice = rows.find(row => row.status === 'valid' && equal(row.pin, selection))
  assert.ok(choice, 'No valid candidate for the selected revision')
  return { hits, accepted, goals, diagnostics, choice }
}

// Everything a view could plausibly disturb: the view input type, the owner record, its dependencies
// and the record schemas they point at (e.g. Torsion), each with head, content and field index.
function typeSnapshot(store, owner, input) {
  const pins = [input.schema, owner, ...input.dependencies]
  for (const dep of input.dependencies) {
    const schema = store.read(dep)?.schema
    if (schema) pins.push(schema)
  }
  return pins.map(pin => ({
    pin, head: store.head(pin) ?? null, read: store.read(pin) ?? null, fields: store.fieldsOf(pin),
  }))
}

function publish(publisher, store, owner, input, authorize) {
  const before = typeSnapshot(store, owner, input)
  assert.ok(before.some(row => row.read?.kind === 'record'), 'snapshot must include a stored typed record')
  const files = {}
  const view = template(owner, input.schema, input.dependencies[1])
  const preview = applyTheme(renderDoc(view, input), themes[0])
  for (const target of ['html', 'svg']) {
    const name = owner.id + '.' + target
    const { contentHash, losses } = publisher.publishDoc(preview.doc, target, name, {
      authorize, confirmLosses: name === 'quiz.svg' ? ['quiz.expand'] : [],
    })
    files[name] = { contentHash, losses: losses.map(loss => loss.code) }
  }
  const slides = applyTheme(preview.doc, themes[1])
  assert.notDeepEqual(preview.theme, slides.theme)
  assert.deepEqual(slides.doc, renderDoc(view, input))
  // Choosing a theme or an output target is a view decision; it must not touch the type definition.
  assert.deepEqual(typeSnapshot(store, owner, input), before)
  return files
}

async function demonstrate(db, publisher) {
  const { graph, draft } = buildTypedViewsFixture()
  const { candidates, twin, replacement } = buildPilotInputs()
  const { crystal, alias } = graph
  const pin = (id, revision = '1') => ({ workspace: crystal.workspace, id, revision })
  const document = pin('draft')
  const owners = [pin('report'), pin('quiz')]
  const upgraded = pin('quiz', '2')
  const viewInput = pin('MeasurementView')
  const expected = { schema: draft.expected, crystal }
  const store = new TypedGraph(db)
  store.compose({ pin: document, content: draft, expectedHead: null })
  const crystals = candidates.map(row => row.dependencies[0]).sort((a, b) => a.revision.localeCompare(b.revision))
  for (const target of crystals) {
    if (store.read(target)) continue
    const content = { v: 1, kind: 'value', type: 'text', value: target.id }
    store.compose({ pin: target, content, expectedHead: store.head(target)?.revision ?? null })
  }
  function seed({ origin, content, dependencies }, expectedHead = null) {
    store.compose({ pin: origin.target, content, dependencies, expectedHead })
  }
  for (const row of [...candidates, twin]) seed(row)
  store.bindAlias(alias.name, alias.before)

  const grant = ({ origin, schema, dependencies }) => ({
    operation: 'read', origin, schema, dependencies, roleId: 'measurement', unit: '0.01 degree',
  })
  const grantOwner = owner => ({ operation: 'read', origin: origin(owner), schema: viewInput, dependencies: [] })
  const scope = {
    generation: 1, currentGeneration: () => scope.generation,
    grants: [...candidates.map(grant), ...owners.map(grantOwner)],
    read(source) {
      const content = store.read(source.target)
      if (content?.kind !== 'record') return null
      return { origin: source, content, schema: content.schema, dependencies: store.dependenciesOf(source.target) }
    },
  }
  const writes = [alias.before, replacement.origin.target, ...owners, upgraded]
  const service = new TypedConstruction(db, {
    scope, canWrite: target => writes.some(p => equal(p, target)),
    currentDraft: () => ({ id: document.id, version: 1, document, path: draft.path, roleId: 'measurement', expected }),
  })

  const { hits, accepted, goals, diagnostics, choice } = await discover(
    service, store.read(document), expected, twin.origin.target, alias.before,
  )
  const receipt = await register(service, choice.pin, { alias: alias.name })
  const selected = receipt.pin
  const measurement = freezeSelection(origin(selected), scope)
  assert.equal(checkInputDigest(expected, measurement), receipt.inputDigest)

  for (const owner of owners) {
    service.reuse(owner, {
      v: 1, kind: 'record', schema: viewInput, fields: [{
        occurrenceId: owner.id + '-angle', roleId: 'measurement', order: 0,
        input: { v: 1, kind: 'ref', ...origin(selected) },
      }],
    })
  }
  const uses = service.impacts(selected)
  assert.equal(uses.length, 2)
  const files = {}
  for (const owner of owners) {
    // Render through the actual owner occurrence. An equal-valued twin must not pass the pin check.
    const input = freezeSelection(origin(owner), scope)
    assert.deepEqual(input.dependencies, [selected, crystal])
    assert.deepEqual(input.content.fields[0].input, measurement.content)
    const authorize = () => service.impacts(selected).some(use => equal(owner, use.owner))
    Object.assign(files, publish(publisher, store, owner, input, authorize))
  }

  // Give the old measurement a new name and free the original alias for a different identity.
  const renamed = store.bindAlias('archived-measurement', selected)
  const rebound = store.bindAlias(alias.name, alias.after)
  const aliasChanged = equal(renamed.target, selected) && !equal(rebound.target, selected)
  assert.deepEqual(service.impacts(selected), uses)
  seed(replacement, selected.revision)
  scope.grants.push(grant(replacement), grantOwner(upgraded))
  scope.generation++
  const newer = await register(service, replacement.origin.target)
  const quiz = uses.find(use => use.owner.id === 'quiz')
  service.upgrade(quiz.owner, quiz.occurrenceId, newer.pin, upgraded.revision)
  const updated = freezeSelection(origin(upgraded), scope)
  assert.deepEqual(updated.dependencies, [newer.pin, crystal])
  const after = {
    hundredths: scalar(updated.content.fields[0].input, 'hundredths'),
    aliasChanged, pin: newer.pin, original: service.impacts(selected),
    replacement: service.impacts(newer.pin), historical: store.usesOf(selected),
  }
  assert.deepEqual(after.historical, uses)
  assert.deepEqual(after.original.map(u => u.owner), [pin('report')])
  assert.deepEqual(after.replacement.map(u => u.owner), [upgraded])
  assert.ok(aliasChanged)
  const replay = await service.replay(selected)
  if (replay.status !== 'valid') throw new Error(replay.diagnostics[0].code)
  const checked = {
    toolchain: replay.evidence.toolchain, crystal: replay.evidence.expected.crystal,
    hundredths: scalar(measurement.content, 'hundredths'), unit: scalar(measurement.content, 'unit'),
    goals: replay.goals,
  }
  return { hits, accepted, goals, diagnostics, selected, checked, uses, after, themes, files }
}

const workspaceRoot = join(process.argv[2], 'source')
const productRoot = join(process.argv[2], 'files')
mkdirSync(workspaceRoot)
mkdirSync(productRoot)
const db = new DbKernel({ path: join(workspaceRoot, 'graph.sqlite') })
try {
  const result = await demonstrate(db, new ProductExportService({ workspaceRoot, productRoot }))
  console.log(JSON.stringify(result))
} finally {
  db.close()
}
