// Isolated CE + Union trial. Only synthetic services, a random project and fresh volumes.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { createMindMapDocument, createMindMapNode, parseUmFile, serializeUmFile } from '../../packages/unimap-engine/dist/index.js'
import { formsTemplate, provisionForms } from './flow-api.mjs'
import './build.mjs'

const execute = promisify(execFile)
const cwd = import.meta.dirname
const project = 'union-forms-' + randomUUID()
const serve = process.argv.includes('--serve')
const web = new URL('../../dist/',import.meta.url)
await mkdir(web,{recursive:true})
if ((serve || process.argv.includes('--browser')) && !(await readFile(new URL('index.html',web),'utf8')).includes('<head>')) {
  throw new Error('Build the browser workbench first')
}
for (const name of ['ingest','produce']) {
  await writeFile(new URL('./dist/' + name + '.json',import.meta.url), JSON.stringify(await formsTemplate(name),null,2))
}
if (process.argv.includes('--export')) process.exit(0)

const sockets = [createServer(),createServer()]
for (const socket of sockets) {
  socket.listen(0,'127.0.0.1')
  await once(socket,'listening')
}
const [apPort,port] = sockets.map(socket => String(socket.address().port))
await Promise.all(sockets.map(socket => new Promise(resolve => socket.close(resolve))))
const base = 'http://127.0.0.1:' + port
const env = {
  ...process.env, UNION_AP_PORT:apPort, WORKBENCH_PORT:port,
  AP_ENCRYPTION_KEY:randomBytes(16).toString('hex'),
  AP_JWT_SECRET:randomBytes(32).toString('hex'),
}
async function compose(...args) {
  try {
    const {stdout} = await execute('docker',[
      'compose','-p',project,'-f','compose.yaml','-f','forms.yaml',...args,
    ],{env,cwd,maxBuffer:8*1024*1024})
    return stdout.trim()
  } catch {
    throw new Error('Compose ' + args[0] + ' failed for ' + project + '. Check the pinned images and subnet.')
  }
}

async function post(action,input,status=200) {
  const response = await fetch(base + '/workflow/' + action,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input),
    redirect:'error',signal:AbortSignal.timeout(120000),
  })
  assert.equal(response.status,status,'Unexpected HTTP ' + response.status + ' for ' + action)
  return response.json()
}

async function ready() {
  for (let i=0; i<60; i++) {
    try {
      await post('search',{query:''})
      return
    } catch (error) {
      if (i === 59) throw error
      await sleep(500)
    }
  }
}

async function verify(completed) {
  const before = await post('search',{query:''})
  const [{id,version}] = await post('search',{query:'光合'})
  const {raw,converter,sha256} = await post('ingest',{id,version})
  assert.equal(converter,'union.cell-to-um@2')
  assert.equal(sha256,createHash('sha256').update(raw).digest('hex'))
  assert.doesNotMatch(raw,/隐藏备注|细胞呼吸|sqlite/)
  const {document} = parseUmFile(raw)
  assert.equal(document.root.text,'光合作用')
  assert.equal(document.root.data.valueType,'text')
  await completed('ingest',1)
  console.log('Ingest flow verified. One selected cell with type and offline content.')
  document.root.text = '改写后的术语'
  const selected = {raw:serializeUmFile(document),nodeId:document.root.id,target:'notes'}
  const preview = () => post('preview',{...selected,operation:randomUUID()})
  const {operation:cancel} = await preview()
  await post('cancel',{operation:cancel})
  await post('confirm',{operation:cancel},404)
  assert.deepEqual(await post('lookup',{query:''}),[])
  const {operation} = await preview()
  const {operation:stale} = await preview()
  const original = await post('confirm',{operation})
  assert.equal(original.replayed,false)
  assert.deepEqual(await post('confirm',{operation}),{...original,replayed:true})
  assert.deepEqual(await post('confirm',{operation:stale},409),{error:'STALE_TARGET'})
  const rows = await post('lookup',{query:''})
  assert.equal(rows.length,1)
  assert.equal(rows[0].id,original.id)
  assert.equal(rows[0].text,'改写后的术语')
  assert.equal((await post('search',{query:'光合'}))[0].version,version)
  await completed('produce',2)
  console.log('Production flow verified. Cancel, redelivery and stale preview left one note and an unchanged source.')
  for (const [column,type,value] of [
    ['count','integer',0], ['ratio','number',0.125], ['verified','boolean',false],
    ['observed','date','2024-02-29'], ['missing','null',null],
  ]) {
    const [cell] = await post('search',{column,query:''})
    const artifact = await post('ingest',{column,id:cell.id,version:cell.version})
    assert.deepEqual(artifact.medium.value,{type,value})
    const [node] = await post('nodes',{raw:artifact.raw})
    const operation = randomUUID()
    const plan = await post('preview',{raw:artifact.raw,nodeId:node.id,target:'notes',operation})
    assert.deepEqual(plan.medium.value,{type,value})
    const receipt = await post('confirm',{operation})
    const [saved] = await post('lookup',{operation})
    assert.equal(saved.id,receipt.id)
    assert.deepEqual(saved.medium.value,{type,value})
  }
  assert.equal((await post('lookup',{query:''})).length,6)
  await completed('ingest',6)
  await completed('produce',7)
  console.log('All six basic types made the round trip with their declared types and native values.')

  // No ingestion history or source pointer. Only the selected child is authorized.
  const foreign = serializeUmFile(createMindMapDocument({
    root:createMindMapNode({text:'UNSELECTED_SIBLING',children:[
      createMindMapNode({id:'chosen',text:'Independent note',data:{note:'PRIVATE_ANNOTATION'}}),
    ]}),
  }),{format:'json'})
  const external = randomUUID()
  const plan = await post('preview',{operation:external,nodeId:'chosen',target:'notes',raw:foreign})
  assert.doesNotMatch(JSON.stringify(plan),/UNSELECTED_SIBLING|PRIVATE_ANNOTATION/)
  const saved = await post('confirm',{operation:external})
  assert.equal(saved.replayed,false)
  const records = await post('lookup',{query:''})
  assert.equal(records.length,7)
  assert.doesNotMatch(JSON.stringify(records),/UNSELECTED_SIBLING|PRIVATE_ANNOTATION/)
  const {operation:pending} = await preview()
  await compose('restart','-t','20','adapter')
  await ready()
  assert.deepEqual(await post('search',{query:''}),before)
  // A late confirmation must not be able to bind a cancelled or pending ID to a different node.
  for (const held of [cancel,pending]) {
    const rebound = {operation:held,nodeId:'chosen',target:'notes',raw:foreign}
    assert.deepEqual(await post('preview',rebound,409),{error:'OPERATION_CONFLICT'})
    assert.deepEqual(await post('confirm',{operation:held},404),{error:'NOT_FOUND'})
  }
  assert.deepEqual(await post('recover',{operation:external}),plan)
  assert.deepEqual(await post('confirm',{operation:external}),{...saved,replayed:true})
  assert.deepEqual(await post('confirm',{operation}),{...original,replayed:true})
  assert.deepEqual(await post('confirm',{operation:stale},409),{error:'STALE_TARGET'})
  assert.deepEqual(await post('lookup',{query:''}),records)
  const [found] = await post('lookup',{operation:external})
  assert.equal(found.id,saved.id)
  assert.equal(found.text,'Independent note')
  await completed('produce',10)
  console.log('Adapter restarted. Both databases reopened, seven records unchanged, original IDs recovered.')
}

try {
  console.log('Starting ' + project)
  await compose('up','--pull','never','-d','--wait','activepieces')
  assert.equal(await compose('port','activepieces','80'),'127.0.0.1:' + apPort)
  const {ids,completed} = await provisionForms('http://127.0.0.1:' + apPort,
    project + '@example.com','Union1!' + randomBytes(16).toString('hex'))
  console.log('Published both independent webhooks.')
  env.INGEST_FLOW = ids.ingest
  env.PRODUCE_FLOW = ids.produce
  await compose('up','--pull','never','-d','--wait','adapter')
  assert.equal(await compose('port','adapter','8788'),'127.0.0.1:' + port)
  await ready()
  if (serve) {
    console.log('Workbench ' + base)
    await Promise.race([once(process,'SIGINT'),once(process,'SIGTERM')])
  } else {
    await verify(completed)
    if (process.argv.includes('--browser')) {
      const {stdout} = await execute('python3',['../../scripts/workflow/forms-browser.py',base],{cwd})
      console.log(stdout.trim())
      await completed('ingest',8)
      await completed('produce',13)
    }
  }
} finally {
  await compose('down','--volumes')
  console.log('Removed disposable project and volume.')
}
