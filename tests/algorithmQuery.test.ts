import {afterEach, expect, it, vi} from 'vitest'
import {mkdtempSync, rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {startUniDataEngineServer} from '../packages/uniengine/dist/gateway/server.js'
import {AlgorithmCatalog} from '../packages/uniengine/dist/algorithms/index.js'
import {_resetGatewayStateForTest, configureGateway, gatewayVol} from '@/services/gatewayVol'
import {_resetVsCodeStateForTest, vscodeVol} from '@/services/vscodeVol'
import {queryAlgorithmProblems} from '@/services/algorithmQuery'

afterEach(()=>{
  vi.useRealTimers()
  _resetGatewayStateForTest()
  _resetVsCodeStateForTest()
  vi.unstubAllGlobals()
})

it('reads a site from the connected gateway without an account or workspace selector',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'union-algorithm-browser-'))
  const live=await startUniDataEngineServer({isolated:true,port:0,vaultRoot:join(dir,'vault'),
    registryPath:join(dir,'registry.json'),kernelsDbPath:':memory:'})
  try {
    configureGateway({url:'http://127.0.0.1:'+live.port,persist:false})
    expect(await gatewayVol.probe()).toBe(true)
    const {db,vault}=live.gateway.services.kernels!
    new AlgorithmCatalog(db,vault.vaultRoot).apply({
      problems:[{id:'p',title:'Pair',topicIds:[]}],
      listings:[{id:'l',site:'leetcode',externalId:'1',url:'https://example.invalid',problemId:'p'}],
    },0)
    expect((await queryAlgorithmProblems({site:'leetcode'})).problems[0].title).toBe('Pair')
    expect(await queryAlgorithmProblems({site:'luogu'})).toEqual({revision:1,problems:[]})
  }finally{
    await live.dispose()
    await live.gateway.dispose()
    rmSync(dir,{recursive:true,force:true})
  }
})

it('webview issues a fixed query operation, rejects injected scope locally and propagates errors',async()=>{
  const target=new EventTarget()
  const requests: unknown[]=[]
  const postMessage=(msg:{id:number;op:string;args:unknown})=>{
    const query=msg.op==='algorithm.query'
    if(query) requests.push(msg.args)
    const result=query ? {revision:0,problems:[]} : msg.op==='config' ? {ok:true,vol:'fixture'} : {mode:'panel'}
    target.dispatchEvent(new MessageEvent('message',{data:{__onelookRpc:true,id:msg.id,
      ok:requests.length<=1,error:'读取失败',result}}))
  }
  vi.stubGlobal('window',Object.assign(target,{__onelookVsCodeApi:{postMessage}}))
  expect(await vscodeVol.probe()).toBe(true)
  await expect(queryAlgorithmProblems({site:'codeforces',workspace:'bad'} as never)).rejects.toThrow()
  expect(await queryAlgorithmProblems({site:'codeforces'})).toEqual({revision:0,problems:[]})
  await expect(queryAlgorithmProblems({})).rejects.toThrow('读取失败')
  expect(requests).toEqual([{filter:{site:'codeforces'}},{filter:{}}])
})

it('a disconnected page cannot silently query a default endpoint',async()=>{
  const fetch=vi.fn()
  vi.stubGlobal('fetch',fetch)
  await expect(queryAlgorithmProblems({})).rejects.toThrow('资料库')
  expect(fetch).not.toHaveBeenCalled()
})

it('a host that never replies cannot leave a query pending indefinitely',async()=>{
  const target=new EventTarget()
  const postMessage=(msg:{id:number;op:string})=>{
    if(msg.op==='algorithm.query') return
    const result=msg.op==='config' ? {ok:true,vol:'fixture'} : {mode:'panel'}
    target.dispatchEvent(new MessageEvent('message',{data:{__onelookRpc:true,id:msg.id,ok:true,result}}))
  }
  vi.stubGlobal('window',Object.assign(target,{__onelookVsCodeApi:{postMessage}}))
  expect(await vscodeVol.probe()).toBe(true)
  vi.useFakeTimers()
  let error=''
  void queryAlgorithmProblems({}).catch(reason=>{error=String(reason)})
  await vi.advanceTimersByTimeAsync(30_000)
  expect(error).toContain('查询超时')
})
