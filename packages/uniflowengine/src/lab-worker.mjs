// One disposable QuickJS runtime per cell. No module loader, filesystem,
// timer, environment, network or process API is installed in the guest.
import { parentPort,workerData } from 'node:worker_threads'
import variant from '@jitl/quickjs-singlefile-cjs-release-sync'
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'

const wasm = await newQuickJSWASMModuleFromVariant(variant)
const vm = wasm.newContext()
const output = {stdout:'',stderr:'',exitCode:0}
let bytes = 0
let reason
try {
  vm.runtime.setMemoryLimit(8*1024*1024)
  vm.runtime.setMaxStackSize(256*1024)
  for (const channel of ['stdout','stderr']) {
    const write = vm.newFunction(channel,value=>{
      if (reason || !value || vm.typeof(value)!=='string') return
      const line = vm.getString(value)
      bytes += Buffer.byteLength(line)
      if (bytes>65536) reason = 'output-limit'
      else output[channel] += line
    })
    vm.setProp(vm.global,channel,write)
    write.dispose()
  }
  const initialize = vm.evalCode(`
    const console = Object.freeze({
      log: (...args) => stdout(args.map(String).join(" ")+"\\n"),
      error: (...args) => stderr(args.map(String).join(" ")+"\\n"),
    })
    const print = console.log
  `)
  vm.unwrapResult(initialize).dispose()
  parentPort.postMessage({ready:true})
  const end = performance.now()+workerData.timeoutMs
  vm.runtime.setInterruptHandler(()=>{
    if (performance.now()>=end) reason ??= 'timeout'
    return Boolean(reason)
  })
  const result = vm.evalCode(workerData.source,'cell.js',{type:'global'})
  if (result.error) {
    result.error.dispose()
    reason ??= 'execution-error'
  } else {
    result.value.dispose()
  }
  // A cell cannot schedule work after returning its result.
  if (vm.runtime.hasPendingJob()) reason ??= 'async-unsupported'
} catch {
  reason ??= 'execution-error'
} finally {
  vm.dispose()
}
parentPort.postMessage(reason ? {reason} : output)
