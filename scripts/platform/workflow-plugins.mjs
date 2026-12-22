import { mountCommands, workflowNodes } from '../../packages/operation-entries/src/index.mjs'
import { createMcpEntry } from '../../packages/operation-entries/src/mcp.mjs'
import { flowManifest, networkManifest } from '../../packages/uniflowengine/src/index.mjs'
import { storageManifest } from '../../packages/uniengine/dist/storage/resourcePlugin.js'
import { tensorManifest } from '../../packages/uniengine/dist/dataset/tensorPlugin.js'
import { labResultsManifest } from '../../packages/uniengine/dist/lab/results.js'
import { viewDelegations, viewManifests } from './workflow-providers.mjs'

export { createViewPlugins } from './workflow-providers.mjs'
export const approved = [...viewManifests, storageManifest,tensorManifest,labResultsManifest,flowManifest,networkManifest]
export const delegations = {
  ...viewDelegations,
  'flow.runCell.v1':['tensor.resolve.v1','lab.saveResult.v1'],
  'flow.reconcile.v1':['lab.findResult.v1'],
}

export const originals = Object.freeze({
  unidata:'unidataset.openQueryConsole', unidit:'unidit.extractAndBind', unikeys:'unikeys.hintJump',
  unisearch:'unisearch.openBrowser', unipapers:'unipapers.insertExcerptToEditor', unianki:'unianki.openBrowser',
  unioffice:'unidoc.openOfficeFile', unidesign:'unidesign.openStudio', unichem:'unichem.openWorkbench',
  unilab:'unilab.openWorkbench', unitime:'unitime.openWorkbench', unimanager:'unimanager.openWorkbench',
})

export function mountViewEntry(key,{session,allow=[],commands,policy}) {
  if (!Object.hasOwn(originals,key)) throw Error('Unknown view')
  const ids = new Set(viewManifests.find(m=>m.id==='desk.'+key)?.operations.map(op=>op.id))
  if (key==='unisearch') ids.add('storage.resources.search')
  if (key==='unilab') {
    for (const id of ['flow.submit.v1','flow.status.v1','flow.cancel.v1','flow.reconcile.v1','lab.findResult.v1']) ids.add(id)
  }
  const options = {session,allow:allow.filter(id=>ids.has(id)),manifests:approved}
  switch (session.entry) {
    case 'vscode': return mountCommands({...options,commands})
    case 'workflow': return workflowNodes(options)
    case 'mcp': return createMcpEntry({...options,policy})
    default: throw Error('Unknown entry')
  }
}
