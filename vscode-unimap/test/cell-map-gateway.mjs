// Isolated, synthetic data only. The extension receives a loopback RPC origin.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import { UniGateway } from '../../packages/uniengine/dist/gateway/index.js'
import { mountThinClientNamespaces } from '../../packages/uniengine/dist/gateway/extend.js'
import { parseUmFile } from '../../packages/unimap-engine/dist/index.js'

const base = process.cwd()
assert.equal(base, process.env.HOME)
assert.match(base, /[\\/]uni-cell-[a-zA-Z0-9_-]+$/)
const table = JSON.parse(readFileSync('source.json', 'utf8'))
if (process.argv[2] === 'verify') {
  const doc = parseUmFile(readFileSync('A/note.um','utf8')).document
  const child = doc.root.children.filter(node=>node.data?.tableView?.cell)
  assert.equal(child.length, 2)
  for (const c of ['c1','c2']) {
    const item = child.find(entry=>entry.data.tableView.columnIds[0]===c)
    assert.deepEqual(item.data.tableView, { datasetId: table.id, rowIds: ['r1'], columnIds:[c], cell:true, elements:[[JSON.parse(readFileSync('bindings.json','utf8'))[c]]] })
    assert.deepEqual(item.data.table.rows, [[table.rows[0].cells[c]]])
    assert.deepEqual(item.data.table.cellTypes, [[table.rows[0].cellTypes[c]]])
  }
  console.log("PASS two stable IDs, exact code, language and formula in parsed .um file")
  process.exit(0)
}
const workspaceRoot=join(base,'workspace')
const gateway = await UniGateway.createDefault({
  workspaceRoot, materialsRoot: join(base, 'materials'), productRoot: join(base, 'products'),
  kernelsDbPath: join(base, 'test.sqlite'), registryPath: join(base, 'registry.json'),
})
mountThinClientNamespaces(gateway)
const seed = await gateway.handle({ ns:'dataset',method:'save',params:{category:'tables',id:table.id,data:table} })
assert.ok(seed.ok, JSON.stringify(seed.error))
const sample = await gateway.handle({ ns:'dataset',method:'list',params:{category:'tables',includeTensor:true} })
assert.ok(sample.ok,JSON.stringify(sample.error))
assert.deepEqual(sample.result.find(x=>x.id===table.id)?.rows, table.rows)
const {elements}=sample.result.find(x=>x.id===table.id).tensorBinding
writeFileSync('bindings.json',JSON.stringify(Object.fromEntries(elements.map(e=>[e.columnId,e.elementId]))))
const allow = new Set(['system.ping','vault.info','vault.list','vault.listEntries','dataset.list','dataset.read',
  'unidit.umt.get','unidit.types.list','unidit.listShelf','unidit.shelf.list'])
const server = createServer(async (req,res)=>{
  res.setHeader('Content-Type','application/json')
  if (req.headers.origin) return res.writeHead(403).end()
  if (req.url==='/health') return res.end(JSON.stringify({ok:true,vaultRoot:workspaceRoot}))
  if (req.url!=='/rpc'||req.method!=='POST') return res.writeHead(404).end()
  let body=''
  try {
    for await(const chunk of req) { body+=chunk; if(body.length>1024*1024)return res.writeHead(413).end() }
    const {ns,method,params,id}=JSON.parse(body)
    const name=ns+'.'+method
    const result=allow.has(name) ? await gateway.handle({ns,method,params,id}) : {ns,method,id,ok:false,error:{code:'METHOD_NOT_FOUND',message:'Offline: '+name}}
    appendFileSync('rpc.jsonl',JSON.stringify({name,category:params?.category,ok:result.ok})+'\n')
    res.end(JSON.stringify(result))
  }catch{res.writeHead(400).end()}
})
server.on('upgrade',(_,socket)=>socket.destroy())
server.listen(0,'127.0.0.1')
await once(server,'listening')
console.log('http://127.0.0.1:'+server.address().port)
process.stdin.resume()
await once(process.stdin,'end')
server.close()
server.closeAllConnections()
await gateway.dispose()
