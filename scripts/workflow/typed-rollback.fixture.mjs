// This fixture uses only legacy entry points. A trusted test harness may supply the baseline build.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import * as engine from '../../packages/uniengine/dist/index.js'
import * as map from '../../packages/unimap-engine/dist/index.js'
import { dbFile } from './inspect-legacy-copy.mjs'

export const current = { engine, map }
export const typeId = 'sample'
export const catalog = 'UniMap/node-types.umt'
export const canonical = 'UniDit/types/sample.ud'
export const renamed = '测量记录'
export const draftName = '待确认的名称'
const title = '实验记录'
const role = { role: 'title', label: '标题', targetType: 'text' }
const projection = { modelName: 'sample', frontTemplate: '{{Front}}', backTemplate: '{{FrontSide}}' }
const template = {
  kind: 'unianki.template', version: 1, id: typeId, name: '样例卡', sourceTypeId: typeId,
  modelType: 'basic', fields: ['Front'], updatedAt: 1, css: '.card { color: navy }',
  templates: [{ name: 'Card', qfmt: projection.frontTemplate, afmt: projection.backTemplate }],
}
const code = 'mindmap\r\n  root((Title))\r\n    ' + '\x60\x60\x60python\r\n       print("007")\r\n\r\n    \x60\x60\x60\r\n'

export function openCopy(root, api = engine) {
  return api.createEngineKernels({ vaultRoot: root, dbPath: join(root, dbFile) })
}

export async function seedLegacy(root, { engine, map } = current) {
  await mkdir(join(root, 'empty'), { recursive: true })
  const k = openCopy(root, engine)
  try {
    const legacy = new engine.UniditSidecarEngine(k)
    legacy.upsertType({ type: {
      id: typeId, name: title, slots: [{ ...role, multiplicity: '1', ankiField: 'Front' }],
      ankiProjection: projection,
    } })
    const write = (file, data) => k.vault.writeTextAtomic(file, JSON.stringify(data) + '\n')
    write(catalog, {
      kind: 'unimap.types', version: 1, updatedAt: 1, types: [{
        id: typeId, name: title, badgeColor: '#317ACA', edgeStyle: 'dotted',
        slots: [{ ...role, multiplicity: 'one', color: '#FFEEDD' }],
      }],
    })
    write('UniAnki/templates/sample.uat', template)
    const node = map.createMindMapNode({
      id: 'origin', text: title, data: { typeId, nodeKind: 'block' },
      children: [map.createMindMapNode({
        text: 'Sorry', data: { edgeRole: 'sorry', nodeKind: 'edge-type' },
        children: [map.createMindMapNode({ text: '未归类' })],
      })],
    })
    k.vault.writeTextAtomic('sample.um', map.serializeUmFile(map.createMindMapDocument({ root: node }), { format: 'json' }))
    k.vault.writeTextAtomic('code.um', code)
    const value = k.pointer.createAtom({ kind: 'text', label: '007' })
    const record = k.pointer.compose({
      kind: 'record', label: title, props: { typeId },
      members: [{ id: value.id, orderIndex: 0, props: { role: role.role } }],
    })
    return { record: record.id, value: value.id }
  } finally { k.dispose() }
}

// Check semantics independently of I0 aliases. Never call constructors against the original or the archive.
export async function compareLegacy(k, legacy, ids, expected, api = current) {
  const type = legacy.getType({ id: typeId }).type
  assert.equal(type.name, expected)
  assert.deepEqual(type.ankiProjection, projection)
  assert.deepEqual(type.slots, [{ ...role, multiplicity: '1', ankiField: 'Front' }])
  const ud = JSON.parse(k.vault.readText(canonical))
  assert.equal(ud.name, expected)
  assert.deepEqual(ud.slots, [{ ...role, multiplicity: '1' }])
  const entry = legacy.getUmtConfig().config.types.find(t => t.id === typeId)
  assert.equal(entry.name, expected)
  assert.equal(entry.badgeColor, '#317ACA')
  assert.equal(entry.edgeStyle, 'dotted')
  assert.equal(entry.slots[0].color, '#FFEEDD')
  assert.equal(entry.slots[0].multiplicity, 'one')
  const card = await new api.engine.UniAnkiArtifactStore(k.vault).get({ kind: 'uat', id: typeId })
  assert.deepEqual(card.artifact, template)
  const node = api.map.parseUmFile(k.vault.readText('sample.um')).document.root
  assert.equal(node.data.typeId, typeId)
  assert.equal(node.children[0].children[0].text, '未归类')
  assert.equal(k.vault.readText('code.um'), code)
  assert.equal(api.map.parseUmFile(code).document.root.data.codeBlock.language, 'python')
  const { members } = k.pointer.decompose(ids.record)
  assert.equal(members.length, 1)
  assert.equal(members[0].node.id, ids.value)
  assert.equal(members[0].props.role, role.role)
  assert.equal(members[0].node.label, '007')
  return members[0].node.label
}

export async function reopenLegacy(root, ids, api = current) {
  const k = openCopy(root, api.engine)
  try {
    const legacy = new api.engine.UniditSidecarEngine(k)
    await compareLegacy(k, legacy, ids, title, api)
  } finally { k.dispose() }
}
