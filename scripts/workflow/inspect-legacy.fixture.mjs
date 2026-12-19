// Synthetic legacy workspace shared by the I0 inventory and the I4 rollback drill.
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createEngineKernels, UniditSidecarEngine } from '../../packages/uniengine/dist/index.js'
import { createMindMapDocument, createMindMapNode, serializeUmFile } from '../../packages/unimap-engine/dist/index.js'

export const umt = 'UniMap/node-types.umt'
export const ud = 'UniDit/types/secret-pair.ud'
export const uat = 'UniAnki/templates/secret-template.uat'
export const dbFile = '.unimap/kernels.db'
export const fence = 'mindmap\r\n  root((Title))\r\n    ```python\r\n       print("secret")\r\n\r\n    ```\r\n'

export async function put(root, file, value) {
  const path = join(root, file)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value))
}

// Independent byte comparison including empty directories and SQLite sidecars.
export async function listBytes(root) {
  const paths = await readdir(root, { recursive: true, withFileTypes: true })
  return (await Promise.all(paths.map(async entry => {
    const path = join(entry.parentPath, entry.name)
    const content = entry.isFile() ? createHash('sha256').update(await readFile(path)).digest('hex') : 'directory'
    return [path.slice(root.length), content]
  }))).sort((a, b) => a[0].localeCompare(b[0]))
}

export function kernelsFor(root) {
  return createEngineKernels({ workspaceRoot: root, dbPath: join(root, dbFile) })
}

export async function seed(root) {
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
