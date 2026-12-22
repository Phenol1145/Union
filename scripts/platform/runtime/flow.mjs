import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import { createFlowPlugin, flowManifest, createNetworkPlugin, networkManifest } from '../../../packages/uniflowengine/src/index.mjs'

export const approved = [networkManifest,flowManifest]
let ready=false
export function createPlugins({options}) {
  const plugins=[]
  if (Object.keys(options.providers ?? {}).length) plugins.push(createNetworkPlugin({providers:options.providers}))
  if (options.flows) plugins.push(createFlowPlugin({dbPath:join(options.dataRoot,'jobs.sqlite'),flows:options.flows}))
  ready = true
  return plugins
}

// Verify the separate WASM runtime with fixed input. No user cell is read during health checks.
export async function probe() {
  if (!ready) return {executor:false}
  const worker=new Worker(new URL('./lab-worker.mjs',import.meta.url),{
    workerData:{source:'print(6*7)',timeoutMs:300},env:{},execArgv:[],
  })
  try {
    return await new Promise(resolve=>{
      const done=executor=>{clearTimeout(timer);resolve({executor})}
      const timer=setTimeout(()=>done(false),2000)
      worker.once('error',()=>done(false))
      worker.once('exit',()=>done(false))
      worker.on('message',value=>{if (!value.ready) done(value.stdout==='42\n' && value.exitCode===0)})
    })
  } finally {await worker.terminate()}
}

// The supervisor checks the bundled error class before forwarding an allowlisted code.
export { ContractError } from '../../../packages/platform-contracts/dist/index.js'
