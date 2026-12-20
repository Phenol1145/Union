// A real combination of six independent selections, checked by the UniDit registry.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { formatBasic, readSelectionMedium, requireValue } from '../../packages/unidataset/dist/medium/index.js'
import { createEngineKernels } from '../../packages/uniengine/dist/kernels/index.js'
import { UniditSidecarEngine } from '../../packages/uniengine/dist/unidit/index.js'
import {
  assignNodeType, createMindMapDocument, createMindMapNode, createTypedBlockForEdge, ensureEdgeTypeChild,
  serializeUmFile,
} from '../../packages/unimap-engine/dist/index.js'
import { openForms } from './forms-core.mjs'

export const observationType = {
  id: 'observation', name: '观察记录',
  slots: [
    {role:'label', label:'观察对象', valueType:'text', multiplicity:'1'},
    {role:'count', label:'计数', valueType:'integer', multiplicity:'1'},
    {role:'ratio', label:'比率', valueType:'number', multiplicity:'1'},
    {role:'verified', label:'已核对', valueType:'boolean', multiplicity:'1'},
    {role:'observed', label:'观察日期', valueType:'date', multiplicity:'1'},
    {role:'missing', label:'无补充说明', valueType:'null', multiplicity:'1'},
  ],
}

export function observationMap(registry, entries) {
  const schema = registry.getType(observationType.id)
  const selections = entries.map(({role,medium}) => {
    const item = readSelectionMedium(medium)
    return {role,typeId:item.typeId,value:requireValue(item)}
  })
  const {slots} = registry.validateInstance(observationType.id,selections)
  // Do not silently drop unassigned material in a fixed-format export.
  if (slots.some(slot => !schema.slots.some(spec => spec.role === slot.role))) {
    throw new Error('An observation requires explicit roles')
  }
  const byRole = new Map(slots.map(slot => [slot.role,slot.value]))
  const root = createMindMapNode({text:formatBasic(byRole.get('label'))})
  assignNodeType(root,schema)
  for (const spec of schema.slots) {
    const value = byRole.get(spec.role)
    const edge = ensureEdgeTypeChild(root,spec)
    const child = createTypedBlockForEdge(edge,formatBasic(value))
    child.data = {...child.data,valueType:value.type}
    edge.children.push(child)
  }
  return serializeUmFile(createMindMapDocument({name:schema.name,root}))
}

export function sampleObservation() {
  const directory = mkdtempSync(join(tmpdir(),'union-observation-'))
  const kernels = createEngineKernels({workspaceRoot:directory,dbPath:join(directory,'types.sqlite')})
  const forms = openForms({directory,seed:true})
  try {
    const engine = new UniditSidecarEngine(kernels)
    engine.types.upsertType(observationType)
    const selected = observationType.slots.map(({role}) => {
      const cell = forms.search('',role).find(cell => cell.id === 'r1')
      return {role,medium:cell.medium}
    })
    return observationMap(engine.types,selected)
  } finally {
    forms.close()
    kernels.dispose()
    rmSync(directory,{recursive:true,force:true})
  }
}

if (import.meta.main) process.stdout.write(sampleObservation())
