import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import {
  createEngineKernels, UniAnkiArtifactStore, UniditSidecarEngine,
} from '../../packages/uniengine/dist/index.js'
import {
  createMindMapDocument, createMindMapNode, parseUmFile, serializeUmFile,
} from '../../packages/unimap-engine/dist/index.js'

const umt = 'UniMap/node-types.umt'
const ud = 'UniDit/types/secret-pair.ud'
const uat = 'UniAnki/templates/secret-template.uat'
const dbFile = '.unimap/kernels.db'
const fence = 'mindmap\r\n  root((Title))\r\n    ```python\r\n       print("secret")\r\n\r\n    ```\r\n'

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'union-inventory-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, 'copy')
  await mkdir(join(root, 'empty'), { recursive: true })
  return { root, backup: join(dir, 'backup'), restored: join(dir, 'restored') }
}

async function put(root, file, value) {
  const path = join(root, file)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value))
}

// Independent byte comparison including empty directories and SQLite sidecars.
async function listBytes(root) {
  const paths = await readdir(root, { recursive: true, withFileTypes: true })
  return (await Promise.all(paths.map(async entry => {
    const path = join(entry.parentPath, entry.name)
    const content = entry.isFile() ? createHash('sha256').update(await readFile(path)).digest('hex') : 'directory'
    return [path.slice(root.length), content]
  }))).sort((a, b) => a[0].localeCompare(b[0]))
}

for (const [expected, data] of [
  ['missing', undefined], ['damaged', '{"bad"'], ['damaged', {kind: 'unimap.types', version: 1, types: [null]}],
  ['empty', { kind: 'unimap.types', version: 1, types: [], updatedAt: 1 }],
]) {
  test('inventory does not initialize or repair ' + expected + ' type catalog', async t => {
    const { root } = await workspace(t)
    if (data !== undefined) await put(root, umt, data)
    const before = await listBytes(root)
    const { inspectLegacy } = await import('./inspect-legacy.mjs')
    const report = await inspectLegacy(root)
    assert.deepEqual(await listBytes(root), before)
    assert.equal(report.catalog, expected)
    assert.equal(report.missing.includes('umt'), expected === 'missing')
    assert.ok(report.missing.includes('registry'))
    assert.deepEqual(report.irreversible, [])
  })
}

function kernelsFor(root) {
  return createEngineKernels({ workspaceRoot: root, dbPath: join(root, dbFile) })
}

async function seed(root) {
  const kernels = kernelsFor(root)
  try {
    const sidecar = new UniditSidecarEngine(kernels)
    const type = sidecar.types.upsertType({
      id: 'secret-pair', name: 'Secret type',
      slots: [
        { role: 'secret-left', label: 'Left', multiplicity: '1', ankiField: 'Secret field' },
        { role: 'secret-right', label: 'Right', multiplicity: '*' },
      ],
      ankiProjection: { modelName: 'secret-model', frontTemplate: '{{Secret field}}' },
    })
    const config = {
      kind: 'unimap.types', version: 1, updatedAt: 2,
      types: [{
        id: type.id, name: 'Secret local variant', badgeColor: '#339977', edgeStyle: 'dotted',
        slots: [
          { role: 'secret-left', label: 'Left', multiplicity: 'one', color: '#112233' },
          { role: 'secret-right', label: 'Right', multiplicity: 'many' },
        ],
      }],
    }
    await put(root, umt, config)
    const template = {
      kind: 'unianki.template', version: 1, id: 'secret-template', name: 'Secret customized',
      sourceTypeId: type.id, modelType: 'basic', fields: ['Title', 'Secret field'],
      templates: [{ name: 'Card', qfmt: '{{Title}}', afmt: '<p>{{Secret field}}</p>' }],
      css: '.secret { color: red }', updatedAt: 3,
    }
    await put(root, uat, template)
    const rootNode = createMindMapNode({
      text: 'Secret', data: { typeId: type.id, nodeKind: 'block' },
      children: [createMindMapNode({
        text: 'Sorry', data: { edgeRole: 'sorry', nodeKind: 'edge-type' },
        children: [createMindMapNode({ text: 'Secret original text' })],
      })],
    })
    await put(root, 'secret-map.um', serializeUmFile(createMindMapDocument({ root: rootNode }), { format: 'json' }))
    await put(root, 'secret-code.um', fence)
    const value = kernels.pointer.createAtom({ kind: 'sample', label: 'Secret instance' })
    const pair = kernels.pointer.compose({
      kind: 'pair', label: 'Secret pair', props: { typeId: type.id },
      members: type.slots.map((slot, orderIndex) => ({
        id: value.id, orderIndex, props: { role: slot.role },
      })),
    })
    return { type, template, config, pair, value }
  } finally {
    kernels.dispose()
  }
}

test('inventory separates alias spelling, plugin fields and unresolved positions without exposing private values', async t => {
  const { root } = await workspace(t)
  await seed(root)
  const before = await listBytes(root)
  const { inspectLegacy } = await import('./inspect-legacy.mjs')
  const report = await inspectLegacy(root)
  assert.deepEqual(await listBytes(root), before)
  assert.deepEqual(await inspectLegacy(root), report)
  assert.doesNotMatch(JSON.stringify(report), /secret|#339977|#112233|ptr:|\\|\.um|\/Users/i)
  assert.deepEqual(report.missing, [])
  assert.equal(report.catalog, 'populated')
  const dbType = report.types.find(item => item.projection)
  const local = report.types.find(item => item.format === 'umt')
  const canonical = report.types.find(item => item.format === 'ud')
  assert.deepEqual(local.slots.map(x => x.multiplicity), ['one', 'many'])
  assert.deepEqual(local.slots.map(x => x.role), canonical.slots.map(x => x.role))
  assert.deepEqual(canonical.slots.map(x => x.multiplicity), ['1', '*'])
  assert.equal(dbType.id, canonical.id)
  assert.equal(local.styled, true)
  assert.equal(report.templates[0].source, dbType.id)
  assert.equal(report.templates[0].fields[1], dbType.slots[0].ankiField)
  assert.equal(report.templates[0].faces, 1)
  assert.equal(report.templates[0].css, true)
  assert.equal(report.maps.reduce((sum, m) => sum + m.unclassified, 0), 1)
  assert.equal(report.maps.reduce((sum, m) => sum + m.codeBlocks, 0), 1)
  assert.ok(report.review.some(x => x.code === 'TYPE_DIVERGENCE'))
  assert.equal(report.graph.nodes, 2)
  assert.equal(report.graph.contains, 1)
  assert.deepEqual(report.irreversible.map(x => x.code), ['AMBIGUOUS_POSITION'])
  assert.equal(report.irreversible[0].order, 1)
})

test('database errors and active sidecars never cause schema initialization or a stale success', async t => {
  const { root } = await workspace(t)
  const { inspectLegacy } = await import('./inspect-legacy.mjs')
  await put(root, dbFile, 'invalid database')
  let before = await listBytes(root)
  assert.ok((await inspectLegacy(root)).review.some(x => x.code === 'DAMAGED_DATABASE'))
  assert.deepEqual(await listBytes(root), before)
  await put(root, dbFile + '-wal', 'not a checkpoint')
  before = await listBytes(root)
  assert.ok((await inspectLegacy(root)).review.some(x => x.code === 'DATABASE_SIDECAR'))
  assert.deepEqual(await listBytes(root), before)
})

test('restore checks every byte and empty directory before opening old interfaces on a fresh copy', async t => {
  const { root, backup, restored } = await workspace(t)
  const { type, template, config, pair, value } = await seed(root)
  const before = await listBytes(root)
  const { backupLegacy, restoreLegacy, inspectLegacy } = await import('./inspect-legacy.mjs')
  await backupLegacy(root, backup)
  await restoreLegacy(backup, restored)
  assert.deepEqual(await listBytes(restored), before)
  assert.deepEqual(await inspectLegacy(restored), await inspectLegacy(root))
  const kernels = kernelsFor(restored)
  try {
    const sidecar = new UniditSidecarEngine(kernels)
    assert.deepEqual(sidecar.getUmtConfig().config, config)
    assert.deepEqual(sidecar.getType({ id: type.id }).type, type)
    const card = await new UniAnkiArtifactStore(kernels.vault).get({ kind: 'uat', id: template.id })
    assert.deepEqual(card.artifact, template)
    assert.equal(JSON.parse(kernels.vault.readText(ud)).slots[1].role, 'secret-right')
    const map = parseUmFile(kernels.vault.readText('secret-map.um')).document
    assert.equal(map.root.children[0].children[0].text, 'Secret original text')
    assert.equal(kernels.vault.readText('secret-code.um'), fence)
    assert.equal(parseUmFile(fence).document.root.data.codeBlock.language, 'python')
    const { members } = kernels.pointer.decompose(pair.id)
    assert.equal(members.length, 1)
    assert.equal(members[0].node.id, value.id)
    assert.equal(members[0].props.role, 'secret-right')
  } finally {
    kernels.dispose()
  }
  assert.deepEqual(await listBytes(root), before)
})

test('copies reject nested destinations, existing paths, links, active WAL and altered backups', async t => {
  const { root, backup, restored } = await workspace(t)
  const { inspectLegacy, backupLegacy, restoreLegacy } = await import('./inspect-legacy.mjs')
  await put(root, umt, '{')
  await assert.rejects(backupLegacy(root, join(root, 'inside')), /NESTED_DESTINATION/)
  await symlink(tmpdir(), join(root, 'escape'))
  await assert.rejects(inspectLegacy(root), /UNSAFE_ENTRY/)
  await assert.rejects(backupLegacy(root, backup), /UNSAFE_ENTRY/)
  await rm(join(root, 'escape'))
  await put(root, dbFile + '-wal', 'dirty')
  await assert.rejects(backupLegacy(root, backup), /DATABASE_SIDECAR/)
  await rm(join(root, dbFile + '-wal'))
  await backupLegacy(root, backup)
  await assert.rejects(restoreLegacy(backup, root), { code: 'EEXIST' })
  await put(backup, 'snapshot/' + umt, 'different')
  await assert.rejects(restoreLegacy(backup, restored), /BACKUP_MISMATCH/)
  await assert.rejects(readdir(restored), { code: 'ENOENT' })
  assert.equal(await readFile(join(root, umt), 'utf8'), '{')
})

test('a missing role with no index gap is a review item, never guessed from the last child', async t => {
  const { root } = await workspace(t)
  const { pair, value } = await seed(root)
  const kernels = kernelsFor(root)
  try {
    kernels.db.sqlExec('UPDATE edges SET order_index = 0 WHERE src_id = ? AND dst_id = ?', [pair.id, value.id])
  } finally {
    kernels.dispose()
  }
  const { inspectLegacy } = await import('./inspect-legacy.mjs')
  const report = await inspectLegacy(root)
  const type = report.types.find(item => item.format === 'ud')
  assert.ok(report.review.some(x => x.code === 'MISSING_ROLE' && x.role === type.slots[0].role))
  assert.deepEqual(report.graph.positions.map(x => x.role), [type.slots[1].role])
  assert.deepEqual(report.irreversible, [])
})

test('a malformed order index cannot leak text into the CLI report', async t => {
  const { root } = await workspace(t)
  await seed(root)
  const kernels = kernelsFor(root)
  try {
    kernels.db.sqlExec('UPDATE edges SET order_index = ?', ['secret-position'])
  } finally {
    kernels.dispose()
  }
  const { execFileSync } = await import('node:child_process')
  const output = execFileSync(process.execPath, [join(import.meta.dirname, 'inspect-legacy.mjs'), 'inspect', root], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  })
  assert.doesNotMatch(output, /secret|ptr:|\/Users/i)
  assert.equal(JSON.parse(output).irreversible[0].order, null)
})

test('a plain journal name is not a WAL sidecar and empty SQLite tables are distinguishable from missing tables', async t => {
  const { root, backup } = await workspace(t)
  const kernels = kernelsFor(root)
  kernels.db.sqlExec('CREATE TABLE unidit_types (id TEXT, name TEXT, description TEXT, slots_json TEXT, anki_projection_json TEXT)')
  kernels.dispose()
  await put(root, 'my-journal', 'secret')
  const { inspectLegacy, backupLegacy } = await import('./inspect-legacy.mjs')
  const report = await inspectLegacy(root)
  assert.equal(report.graph.nodes, 0)
  assert.equal(report.missing.includes('registry'), false)
  assert.deepEqual(report.types, [])
  assert.deepEqual(report.review, [])
  await backupLegacy(root, backup)
})

test('preserve unknown sourceSlots in full and never infer a mapping from them', async t => {
  const { root, backup, restored } = await workspace(t)
  const { template, type } = await seed(root)
  template.fields.push('Secret right')
  template.sourceSlots = [
    { ...type.slots[0], field: 'Secret field' },
    { ...type.slots[1], field: 'Secret right' },
  ]
  await put(root, uat, template)
  const { inspectLegacy, backupLegacy, restoreLegacy } = await import('./inspect-legacy.mjs')
  const report = await inspectLegacy(root)
  assert.equal(report.templates[0].sourceSlots, true)
  assert.ok(report.review.some(x => x.code === 'FIELD_MAPPING_REVIEW'))
  assert.doesNotMatch(JSON.stringify(report), /secret/i)
  await backupLegacy(root, backup)
  await restoreLegacy(backup, restored)
  assert.deepEqual(JSON.parse(await readFile(join(restored, uat), 'utf8')), template)
})

test('typed nodes without outgoing edges and edges without roles still require review', async t => {
  const { root } = await workspace(t)
  const { type, value } = await seed(root)
  const kernels = kernelsFor(root)
  try {
    const definition = { kind: 'pair', label: 'Private name', props: { typeId: type.id } }
    kernels.pointer.compose({ ...definition, members: [] })
    kernels.pointer.compose({ ...definition, members: [value.id] })
  } finally {
    kernels.dispose()
  }
  const { inspectLegacy } = await import('./inspect-legacy.mjs')
  const before = await listBytes(root)
  const report = await inspectLegacy(root)
  const gaps = report.review.filter(x => x.code === 'MISSING_ROLE')
  assert.equal(new Set(gaps.map(x => x.owner)).size, 3)
  assert.equal(report.graph.contains, 2)
  assert.equal(report.graph.positions.length, 2)
  const unnamed = report.graph.positions.find(x => x.role === null)
  assert.equal(unnamed.order, 0)
  assert.equal(unnamed.target, report.graph.positions.find(x => x.role !== null).target)
  assert.deepEqual(await listBytes(root), before)
})

test('duplicate card field names after trimming are incompatible with the old writer', async t => {
  const { root, backup, restored } = await workspace(t)
  const { template } = await seed(root)
  template.fields.push(' Secret field ')
  await put(root, uat, template)
  const { inspectLegacy, backupLegacy, restoreLegacy } = await import('./inspect-legacy.mjs')
  const report = await inspectLegacy(root)
  const file = report.artifacts.find(entry => entry.format === 'uat')
  assert.equal(file.status, 'damaged')
  assert.ok(report.review.some(item => item.code === 'DAMAGED_ARTIFACT' && item.file === file.file))
  await backupLegacy(root, backup)
  await restoreLegacy(backup, restored)
  assert.deepEqual(JSON.parse(await readFile(join(restored, uat), 'utf8')), template)
})
