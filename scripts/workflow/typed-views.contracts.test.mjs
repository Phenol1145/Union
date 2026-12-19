import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DbKernel, PointerKernel } from '../../packages/uniengine/dist/kernels/index.js'
import { freezeSelection } from '../../packages/uniengine/dist/gateway/index.js'
import { check, kernel } from '../../packages/type-kernel/dist/check.js'
import { renderDoc } from '../../packages/presentation/dist/index.js'
import { buildTypedViewsFixture } from './typed-views.fixture.mjs'

test('a graph revision keeps its crystal through selection, Lean and a Vue angle binding', async t => {
  const { graph, snapshots: { measurement } } = buildTypedViewsFixture()
  const { schema, origin, content, dependencies } = measurement
  const dir = mkdtempSync(join(tmpdir(), 'union-contracts-'))
  const path = join(dir, 'graph.db')
  const first = new DbKernel({ path })
  try {
    new PointerKernel(first).composeTyped([
      { pin: graph.crystal, content: { v: 1, kind: 'value', type: 'text', value: '7' }, expectedHead: null },
      { pin: origin.target, content, dependencies, expectedHead: null },
    ])
  } finally {
    first.close()
  }
  const db = new DbKernel({ path })
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const pointer = new PointerKernel(db)
  assert.deepEqual(pointer.typed.dependentsOf(graph.crystal), [origin.target])
  const snapshot = freezeSelection(origin, {
    generation: 1, currentGeneration: () => 1,
    grants: [{ operation: 'read', origin, schema, dependencies, unit: '0.01 degree' }],
    read(source) {
      const record = pointer.typed.read(source.target)
      return {
        origin: source, schema: record.schema, content: record,
        dependencies: pointer.typed.dependenciesOf(source.target),
      }
    },
  })
  assert.deepEqual(snapshot, measurement)
  const result = await check({
    requestId: 'contracts', expected: { schema, crystal: graph.crystal }, snapshot, kernel,
  })
  assert.equal(result.status, 'valid')
  assert.deepEqual(result.evidence.origin, origin)
  assert.deepEqual(result.evidence.dependencies, [graph.crystal])
  const field = roleId => ({ path: [{ roleId }] })
  const doc = renderDoc({
    v: 1, id: 'angle', revision: '1', input: schema,
    root: {
      key: 'angle', component: 'Angle',
      props: { hundredths: field('hundredths'), unit: field('unit') },
    },
  }, snapshot)
  assert.equal(doc.alt, '−45.00°')
  assert.doesNotMatch(JSON.stringify(doc), /workspace|dependencies|origin/)
})
