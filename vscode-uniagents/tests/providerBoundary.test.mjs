import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transformSync } from 'esbuild'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

// Exercise the actual webview handler and settings module without loading VS Code or making external requests.
function fixture(mode) {
  const requests = [], rpc = [], notices = []
  const client = {
    currentServerUrl:'http://127.0.0.1:1234',
    async ping() { if (mode==='offline') throw Error('offline') },
    async call(ns, method, params) {
      rpc.push({ns,method,params})
      if (method==='listProviders') return []
      if (mode==='success') return {ok:true,latencyMs:12}
      if (mode==='invalid') return {}
      throw Object.assign(Error('unknown method'),{code:'METHOD_NOT_FOUND'})
    },
  }
  const modules = {'./telemetryStore':{gatewayClient:()=>client}}
  const context = {secrets:{get:async ()=>'sample-credential'}}
  function load(file, suffix='') {
    const source = readFileSync(new URL('../src/'+file+'.ts',import.meta.url),'utf8')
    const {code} = transformSync(source+suffix,{format:'cjs',loader:'ts',target:'node18'})
    const module = {exports:{}}
    runInNewContext(code,{
      module, require:name=>modules[name] ?? {}, process:{env:{}}, AbortController,setTimeout,clearTimeout,
      fetch: async (...args)=>{ requests.push(args); return {ok:true,status:200} },
    })
    return module.exports
  }
  const settings = modules['./settingsStore'] = load('settingsStore')
  const panel = load('extension',`
    export const send = async (context, message, postMessage) => {
      dashboardPanel = {webview:{postMessage}}
      await handleWebviewMessage(context,message,'dashboard')
    }
  `)
  const target = {provider:'openai-compatible',modelId:'local',baseUrl:'https://example.invalid'}
  return {
    requests, rpc,
    async dashboard() {
      await panel.send(context,{command:'dshProbeProvider',...target},data=>notices.push(data))
      return notices.at(-1)
    },
    async readiness() { return (await settings.runReadinessCheck(context,target)).steps },
  }
}

for (const mode of ['offline','missing','invalid','success']) {
  test('provider probe remains gateway-only in readiness and dashboard when ' + mode, async () => {
    const {requests,rpc,readiness,dashboard} = fixture(mode)
    const steps = await readiness()
    const result = await dashboard()
    assert.equal(requests.length,0)
    assert.equal(steps.length,4)
    assert.equal(steps[3].status,mode==='success'?'PASS':'FAIL')
    assert.equal(result.type,'dshProbeResult')
    assert.equal(result.ok, mode==='success')
    if (result.ok) assert.equal(result.latencyMs,12)
    else assert.match(result.error,/不可用/)
    assert(!JSON.stringify({rpc,steps,result}).includes('sample-credential'))
    assert(!JSON.stringify(rpc).includes('example.invalid'))
  })
}
