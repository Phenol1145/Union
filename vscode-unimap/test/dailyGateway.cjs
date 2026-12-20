// Temporary local integration fixture. Parent owns its temporary directory.
const path = require('node:path')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')

async function main() {
  if (!process.argv[2]) throw Error('Pass the temporary test directory')
  const home = fs.mkdtempSync(path.resolve(process.argv[2], 'fixture-'))
  const vault = path.join(home, 'workspace')
  process.chdir(home)
  for (const k of Object.keys(process.env)) if (!['PATH','LANG'].includes(k)) delete process.env[k]
  Object.assign(process.env, {HOME: home, TMPDIR: home, CFFIXED_USER_HOME: home,
    UNI_STATE_DIR: path.join(home,'state'), SHELL:'/bin/sh'})
  const load = p => import(pathToFileURL(path.resolve(__dirname,'../../packages',p)).href)
  const { UniGateway, UniGatewayClient } = await load('uniengine/dist/gateway/index.js')
  const { startGatewayServer } = await load('uniengine/dist/gateway/server.js')
  const { mountThinClientNamespaces } = await load('uniengine/dist/gateway/extend.js')
  const { GatewayRemoteClient } = await load('gateway-client/dist/index.js')
  const gateway = await UniGateway.createDefault({ workspaceRoot:vault, materialsRoot:path.join(home,'materials'),
    productRoot:path.join(home,'product'), registryPath:path.join(home,'registry.json'), kernelsDbPath:':memory:' })
  let server, client
  try {
    mountThinClientNamespaces(gateway)
    const slots = ['text','integer','number','boolean','date','null'].map((valueType,i) => ({
      role:['subject','count','ratio','verified','observed','missing'][i],
      label:['观察对象','样本数','比率','已核对','观察日期','空值示例'][i],
      multiplicity: i%2 ? '?' : '1', valueType
    }))
    const config = {kind:'unimap.types',version:1,types:[{id:'observation',name:'观察记录',slots}]}
    const direct = UniGatewayClient.direct(gateway)
    const initial = await direct.unidit.umt.save({config})
    const umt = path.resolve(vault,initial.filePath)
    assert.equal(umt, path.join(vault,'UniMap/node-types.umt'))
    const allowed = new Set(['vault.info','vault.list','vault.listEntries','vault.read','vault.readText','vault.write',
      'vault.writeText','vault.writeConflictCopy','unidit.umt.get','unidit.umt.save','unidit.types.list','unidit.listShelf','unidit.shelf.list'])
    const handle = gateway.handle.bind(gateway)
    gateway.handle = request => {
      const op = request.ns+'.'+request.method
      if (!allowed.has(op)) return Promise.resolve({ id:request.id, ns:request.ns,method:request.method,ok:false,
        error:{ code:'METHOD_NOT_FOUND', message:'Unavailable in isolated test fixture' }})
      return handle(request)
    }
    server = await startGatewayServer({gateway,host:'127.0.0.1',port:0,maxBodyBytes:2*1024*1024})
    const url = 'http://127.0.0.1:'+server.port
    client = new GatewayRemoteClient({serverUrl:url,client:'test-fixture'})
    await client.ping()
    const info = await client.vault.info()
    assert.equal(info.root, vault)
    const sample = 'UniMap/temporary.um'
    const text = '---\napp: Unimap\nid: vault-sample\n---\n\nmindmap\n  root((VaultMap))::id(vr)\n    InVault::id(vc)\n'
    await client.vault.writeText({file:sample, text})
    assert.match(fs.readFileSync(path.join(vault, sample), 'utf8'), /InVault/)
    const read = await client.call('unidit','umt.get',{})
    assert.deepEqual(read.config.types[0].slots.map(s=>s.valueType),slots.map(s=>s.valueType))
    await client.call('unidit','umt.save',{config:read.config})
    assert.deepEqual(JSON.parse(fs.readFileSync(umt,'utf8')).types[0].slots.map(s=>s.valueType),slots.map(s=>s.valueType))
    process.stdout.write(JSON.stringify({url, vault, umt})+'\n')
    const done = new Promise(resolve => {
      process.once('SIGTERM',resolve)
      process.once('SIGINT',resolve)
      process.stdin.once('end',resolve)
      process.stdin.resume()
    })
    await done
  } finally {
    process.stdin.pause()
    client?.dispose()
    await server?.dispose()
    await gateway.dispose()
  }
}
if (require.main === module) {
  main().catch(error => { console.error(error); process.exitCode = 1 })
}
