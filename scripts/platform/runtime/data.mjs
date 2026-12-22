import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createEngineKernels } from '../../../packages/uniengine/dist/kernels/index.js'
import { KernelDatasetStore } from '../../../packages/uniengine/dist/dataset/store.js'
import { createTensorPlugin, tensorManifest } from '../../../packages/uniengine/dist/dataset/tensorPlugin.js'
import { createGraphPlugin, graphManifest } from '../../../packages/uniengine/dist/abstract/graph/index.js'
import { ResourceIndex } from '../../../packages/uniengine/dist/storage/resourceIndex.js'
import { createStoragePlugin, storageManifest } from '../../../packages/uniengine/dist/storage/resourcePlugin.js'

import { createTransferPlugin, transferManifest } from '../../../packages/uniengine/dist/abstract/transfer/index.js'
import { createLabResultsPlugin, labResultsManifest } from '../../../packages/uniengine/dist/lab/results.js'
import { createBookPlugin, bookManifest } from './book.mjs'

export const approved = [storageManifest, tensorManifest, graphManifest, transferManifest, labResultsManifest, bookManifest]
let store

export function createPlugins({options}) {
  const {workspace,owner,dataRoot}=options
  const authorize = ({workspaceId,userId}) => workspaceId === workspace && userId === owner
  const vaultRoot=join(dataRoot,'resources')
  mkdirSync(vaultRoot,{recursive:true,mode:0o700})
  const kernels=createEngineKernels({vaultRoot,dbPath:join(dataRoot,'data.sqlite')})
  const index=new ResourceIndex({db:kernels.db,workspace,vaultRoot,authorize})
  store=new KernelDatasetStore(kernels)
  const storage=createStoragePlugin(index)
  return [
    {...storage,setup(api){
      api.onDispose(()=>kernels.dispose())
      return storage.setup(api)
    }},
    createBookPlugin({store,authorize}),
    createTransferPlugin({store,index,workspace,authorize}),
    createLabResultsPlugin({store,workspace,authorize:req=>authorize(req) && req.projectId==='local' && req.tensorId==='book'}),
    createTensorPlugin({store,workspace,authorize}),
    createGraphPlugin({db:kernels.db,workspace,authorize,authorizeCell:authorize,
      resolveCell:(_,ref)=>store.tensors.resolve(ref),
      resolveSelection:(actor,choice)=>index.select(actor,choice)}),
  ]
}

export function probe() {
  const check=spawnSync('lean',['--version'],{encoding:'utf8',timeout:1500,env:{PATH:process.env.PATH,ELAN_NO_NET:'1'}})
  const lean=check.status===0 && check.stdout.includes('4.36.0') && check.stdout.includes('611c117bfaf7')
  return {library:store.kernels.db.sqlQuery('SELECT 1 AS ok')[0]?.ok===1,lean}
}

// The supervisor checks the bundled error class before forwarding an allowlisted code.
export { ContractError } from '../../../packages/platform-contracts/dist/index.js'
