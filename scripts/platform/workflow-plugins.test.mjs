import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import test from 'node:test'
import { createGateway } from '../../packages/unigateway/src/index.mjs'
import { openTrace } from '../../packages/gateway-console/src/trace.mjs'
import { createEngineHost } from '../../packages/engine-host/dist/index.js'
import { createEngineKernels } from '../../packages/uniengine/dist/kernels/index.js'
import { KernelDatasetStore, createTensorPlugin } from '../../packages/uniengine/dist/dataset/index.js'
import { ResourceIndex, createStoragePlugin } from '../../packages/uniengine/dist/storage/index.js'
import { createLabResultsPlugin } from '../../packages/uniengine/dist/lab/index.js'
import { parseOfficeDocumentBuffer } from '../../packages/uniengine/dist/office/parsers/index.js'
import { parseSvgToNodes } from '../../packages/uniengine/dist/design/index.js'
import { createFlowPlugin, createNetworkPlugin, javascriptFlow } from '../../packages/uniflowengine/src/index.mjs'
import { openProfessional } from '../workflow/professional.mjs'
import { openResearch } from '../workflow/research.mjs'
import catalog from '../../examples/workflow-views/catalog.json' with { type:'json' }
import { buildView } from '../../examples/workflow-views/build.mjs'
import { authorizeView } from '../../packages/view-sdk/dist/index.js'
import * as desk from './workflow-plugins.mjs'

const actor = { userId:'pilot', workspaceId:'trial', taskId:'demo' }
const authorize = candidate => Object.keys(actor).every(k=>candidate[k]===actor[k])
async function site(t) {
  const urls = []
  const http = createServer((req,res) => {
    urls.push(req.url)
    if (req.url.startsWith('/web/search?')) return res.writeHead(200,{'content-type':'application/json'})
      .end(JSON.stringify({results:[{title:'Demo',url:origin+'/web/page'}]}))
    if (req.url === '/web/page') return res.writeHead(200,{'content-type':'text/html'})
      .end('<title>Leaf demo</title><article>Stored chlorophyll absorbs blue light.</article>')
    res.writeHead(404).end()
  })
  http.listen(0,'127.0.0.1')
  await once(http,'listening')
  t.after(() => { http.closeAllConnections(); http.close() })
  const origin = 'http://127.0.0.1:' + http.address().port
  return { provider:{origin,prefix:'/web/'}, urls }
}

async function fixture(t,{provider}={}) {
  const directory = mkdtempSync(join(tmpdir(),'union-workflow-'))
  const audit = []
  const trace = openTrace(directory)
  const gateway = createGateway({
    approved:desk.approved, delegations:desk.delegations, audit:e=>audit.push(e), onTrace:trace.record,
  })
  const data = createEngineHost({ id:'unidataengine', approved:desk.approved, gateway })
  const flow = createEngineHost({ id:'uniflowengine', approved:desk.approved, gateway })
  const kernels = createEngineKernels({ vaultRoot:directory, dbPath:join(directory,'data.sqlite') })
  const workspace = actor.workspaceId
  const index = new ResourceIndex({ db:kernels.db, workspace, authorize })
  const store = new KernelDatasetStore(kernels)
  const research = openResearch({directory}), professional = openProfessional({directory})
  t.after(async () => {
    await flow.stop()
    await data.stop()
    gateway.close()
    professional.close()
    research.close()
    kernels.dispose()
    rmSync(directory,{recursive:true, force:true})
  })
  await data.start([
    createStoragePlugin(index), createTensorPlugin({store,workspace,authorize}),
    createLabResultsPlugin({store,workspace,authorize}),
    ...desk.createViewPlugins({research, professional, authorize, directory, provider}),
  ])
  const flows = {'cell.book':javascriptFlow({projectId:'p',tensorId:'book',timeoutMs:1000})}
  const plugins = [createFlowPlugin({flows,dbPath:join(directory,'jobs.sqlite')})]
  if (provider) plugins.push(createNetworkPlugin({providers:{search:{...actor,...provider}}}))
  await flow.start(plugins)
  for (const op of gateway.operations()) {
    if (op.permissions.includes('local-admin')) continue
    gateway.grant({id:op.id, operationId:op.id, ...actor, permissions:op.permissions})
  }
  const open = entry => gateway.open({...actor,entry})
  const mount = (key,entry='workflow',options={}) => desk.mountViewEntry(key,{
    session:open(entry), allow:gateway.operations().map(op=>op.id), ...options,
  })
  return { directory, gateway, flow, open, mount, store, audit, trace }
}

test('the 12 real view IDs and original commands stay addressable. Replacement leaves one registration per action', async t => {
  const { mount } = await fixture(t)
  const occupied = new Set()
  const commands = { registerCommand(id) {
    assert(!occupied.has(id)); occupied.add(id)
    return {dispose(){ occupied.delete(id) }}
  } }
  assert.equal(Object.keys(catalog).length,12)
  for (const [key, spec] of Object.entries(catalog)) {
    const config = JSON.parse(readFileSync(new URL('../../vscode-'+spec.folder+'/package.json',import.meta.url)))
    assert.equal(config.publisher+'.'+config.name,'union.'+key)
    assert(config.contributes.commands.some(command=>command.command===desk.originals[key]))
    const { manifest,source } = await buildView(key)
    const approved = await authorizeView(manifest,source,{
      id:'union.'+key+'.workflow',version:'1.0.0',sha256:manifest.sha256,allow:manifest.capabilities,
    })
    assert.equal(approved.id,manifest.id)
    for (const entry of ['vscode','workflow','mcp']) {
      for (let i=0; i<2; i++) {
        const adapter = mount(key,entry,{commands})
        assert.equal(adapter.operations.length===0,key==='unikeys',key)
        if (entry==='vscode') assert.equal(adapter.operations.length,occupied.size)
        if (entry==='workflow') assert.equal(adapter.nodes.size,adapter.operations.length)
        if (entry==='mcp') {
          const {result} = await adapter.dispatcher.handleMessage({jsonrpc:'2.0',id:1,method:'tools/list'})
          assert.deepEqual(result.tools.map(tool=>tool.name),adapter.operations.map(op=>op.id))
        }
        await assert.rejects(adapter.invoke('storage.resources.rebuild',{}),{code:'FORBIDDEN'})
        adapter.dispose()
        assert.equal(occupied.size,0)
      }
    }
  }
})

test('network selection persists a versioned Storage snapshot. With Flow stopped the same page feeds a card and CSV', async t => {
  const remote = await site(t)
  const { mount,flow,audit,trace } = await fixture(t,remote)
  const search = mount('unisearch')
  const {eventId,results} = await search.invoke('unisearch.query.v1',{query:'leaf'})
  const url = results[0].url
  await assert.rejects(search.invoke('unisearch.capture.v1',{eventId,url:url+'-unknown'}))
  const hit = await search.invoke('unisearch.capture.v1',{eventId,url})
  assert.equal(hit.revision,'1')
  assert.deepEqual(await search.invoke('unisearch.capture.v1',{eventId,url}),hit)
  assert(audit.some(e=>e.operationId==='flow.network.request.v1'))
  assert(audit.some(e=>e.operationId==='storage.resources.ingestWeb'))
  const records = trace.match(actor)
  const query = records.find(row=>row.operationId==='unisearch.query.v1')
  assert(records.some(row=>row.operationId==='flow.network.request.v1' && row.chainId===query.chainId))
  assert.deepEqual(trace.match({...actor,taskId:'other'}),[])
  assert(!JSON.stringify(records).includes(url))
  const prior = remote.urls.length
  await flow.stop()
  await assert.rejects(search.invoke('unisearch.query.v1',{query:'next'}))
  const [stored] = await search.invoke('storage.resources.search',{query:'chlorophyll'})
  assert.equal(stored.id,hit.id)
  const target = {id:hit.id,revision:hit.revision}
  const imported = await mount('unidata').invoke('unidata.import.v1',target)
  assert.equal(imported.resourceId,hit.id)
  assert.equal(imported.revision,hit.revision)
  const [row] = await mount('unidata').invoke('unidata.rows.v1',{query:'blue light'})
  const {selection,slots,text} = await mount('unidit').invoke('unidit.fields.v1',{id:row.id,version:row.version})
  assert.equal(slots.find(field=>field.role==='page').valueType,'integer')
  const memo = await mount('unipapers').invoke('unipapers.annotate.v1',{selection,text:'Light spectrum'})
  const input = {selection, front:'What absorbs blue light?',back:text}
  const card = await mount('unianki').invoke('unianki.card.v1',input)
  assert.deepEqual(await mount('unianki').invoke('unianki.card.v1',input),card)
  for (const item of [memo,card]) {
    const exported = await mount('unioffice').invoke('unioffice.csv.v1',item)
    const parsed = parseOfficeDocumentBuffer(Buffer.from(exported.raw),exported.filename)
    assert.match(parsed.sheets[0].rows[1][3],/chlorophyll/)
    assert.equal(parsed.sheets[0].rows[1][8],row.version)
  }
  assert.equal(remote.urls.length,prior)
})

test('design SVG, chemistry distance, timer and manager use scoped operations and stable receipts', async t => {
  const { mount } = await fixture(t)
  const design = mount('unidesign')
  const operation = randomUUID()
  const input = {operation,title:'Leaf chart',width:620,height:360}
  await design.invoke('unidesign.save.v1',input)
  const {svg} = await design.invoke('unidesign.svg.v1',{operation})
  assert.equal(parseSvgToNodes(svg).nodes.find(n=>n.type==='text').text,input.title)
  const measured = await mount('unichem').invoke('unichem.measure.v1',{operation:randomUUID(),sample:'nacl',a:0,b:4})
  assert.ok(Math.abs(measured.distance-2.82)<0.00001)
  const clock = mount('unitime')
  const task = {operation:randomUUID()}
  await clock.invoke('unitime.start.v1',{...task,title:'Observation',seconds:5})
  clock.dispose()
  assert.equal((await mount('unitime').invoke('unitime.cancel.v1',task)).status,'cancelled')
  const second = {operation:randomUUID()}
  await mount('unitime').invoke('unitime.start.v1',{...second,title:'Observation',seconds:1})
  const manager = mount('unimanager')
  const create = {operation:randomUUID(),title:'Check source'}
  const issue = await manager.invoke('unimanager.create.v1',create)
  assert.match(issue.identifier,/^PRO-/)
  assert.deepEqual(await manager.invoke('unimanager.create.v1',create),issue)
  await assert.rejects(mount('unitime').invoke('unitime.cancel.v1',{operation:create.operation}),{code:'FORBIDDEN'})
  await wait(1100)
  assert.equal((await mount('unitime').invoke('unitime.status.v1',second)).status,'succeeded')
})

test('cell runs on Flow behind a separate worker. Data retains the result across disconnect, cancel and executor stop', async t => {
  const { store,open,mount,flow,audit,trace } = await fixture(t)
  store.save('tables','book',{id:'book',name:'Cells',columns:[{id:'a',name:'code'}],
    rows:[{id:'r',cells:{a:'const sum = 23 + 19\nconsole.log(sum)'},cellTypes:{a:{kind:'code',language:'js'}}}]})
  const tensor = store.tensors.read('book')
  const ref = tensor.ref(tensor.at(0,0).id,'pinned')
  const operationId = randomUUID()
  const args = {operationId,projectId:'p',revision:String(ref.revision),flowId:'cell.book',inputRef:ref.elementId}
  const session = open('workflow')
  const view = mount('unilab','workflow',{session})
  const submitted = await view.invoke('flow.submit.v1',args)
  const worker = open('workflow')
  const running = worker.call({ns:'flow',method:'runCell',params:{operationId}})
  view.dispose()
  session.close()
  const result = await running
  assert.equal(result.status,'committed')
  const reopened = mount('unilab')
  assert.equal((await reopened.invoke('flow.status.v1',{operationId})).jobId,submitted.jobId)
  const read = () => reopened.invoke('lab.findResult.v1',{operationId,projectId:'p'})
  assert.equal((await read()).stdout,'42\n')
  const other = randomUUID()
  await reopened.invoke('flow.submit.v1',{...args,operationId:other})
  assert.equal((await reopened.invoke('flow.cancel.v1',{operationId:other})).status,'cancelled')
  assert.equal((await worker.call({ns:'flow',method:'runCell',params:{operationId:other}})).status,'cancelled')
  assert.equal(audit.filter(e=>e.operationId==='lab.saveResult.v1').length,1)
  const records = trace.match(actor)
  const saved = records.find(row=>row.operationId==='lab.saveResult.v1')
  assert.deepEqual(records.filter(row=>row.chainId===saved.chainId).map(row=>row.operationId),
    ['flow.runCell.v1','lab.saveResult.v1','tensor.resolve.v1'])
  assert(!JSON.stringify(records).includes('console.log'))
  await flow.stop()
  assert.equal((await read()).receiptId,result.receiptId)
  await assert.rejects(reopened.invoke('flow.submit.v1',{...args,operationId:randomUUID()}),{code:'METHOD_NOT_FOUND'})
})

test('a foreign task or read-only MCP tool list cannot acquire workspace actions', async t => {
  const {gateway,mount} = await fixture(t)
  const op = gateway.operations().find(op=>op.id==='unimanager.create.v1')
  gateway.grant({...actor,taskId:'foreign',id:'foreign',operationId:op.id,permissions:op.permissions})
  const other = gateway.open({...actor,taskId:'foreign',entry:'workflow'})
  const input = { operation:randomUUID(), title:'Denied' }
  await assert.rejects(mount('unimanager','workflow',{session:other}).invoke(op.id,input),{code:'FORBIDDEN'})
  const mcp = mount('unimanager','mcp',{policy:{readOnly:true}})
  assert.deepEqual(mcp.operations,[])
  await assert.rejects(mcp.invoke(op.id,input),{code:'FORBIDDEN'})
  assert.deepEqual(mount('unisearch','mcp').operations.map(op=>op.id),['storage.resources.search'])
})

test('selecting a captured revision is idempotent and a replaced head cannot be imported silently', async t => {
  const { mount,open } = await fixture(t)
  const worker = open('workflow')
  const ingest = html => worker.call({ns:'storage.resources',method:'ingestWeb',params:{url:'https://example.org/page', html}})
  const first = await ingest('<title>Leaf</title><article>Light</article>')
  const select = hit => mount('unidata').invoke('unidata.import.v1',{id:hit.id,revision:hit.revision})
  const prior = await select(first)
  assert.deepEqual(await select(first),prior)
  const second = await ingest('<title>Leaf</title><article>Light and water</article>')
  await assert.rejects(select(first),{code:'CONFLICT'})
  assert.notEqual((await select(second)).id,prior.id)
  const rows = await mount('unidata').invoke('unidata.rows.v1',{query:'Light'})
  assert.equal(rows.length,2)
  assert.equal(new Set(rows.map(row=>row.source)).size,2)
})
