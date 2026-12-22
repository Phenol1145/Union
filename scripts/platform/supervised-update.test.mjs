import assert from 'node:assert/strict'
import test from 'node:test'
import {join} from 'node:path'
import {createSupervisor} from '../../packages/gateway-supervisor/src/index.mjs'
import {data,instance} from '../../packages/gateway-supervisor/test/helpers.mjs'
import {sandbox,release,offline,install} from '../../packages/gateway-packages/test/fixtures.mjs'
import {createUpdater} from '../../packages/gateway-packages/src/update.mjs'
import {createGateway} from '../../packages/unigateway/src/index.mjs'

test('offline signed update switches the real IPC provider and rolls back a bad capability', async t => {
  const {root,open,pack} = sandbox(t)
  const manager = open()
  const verified = (version, usable) => release(data, version, {}, 'bin/entry.mjs',
    'export function createPlugins({approved}) { return approved.map(manifest=>({manifest,setup:()=>()=>' +
    JSON.stringify(version) + '})) }\nexport function probe(){return {library:' + usable + '}}')
  await install(manager,pack(verified('1.0.0',true)),data)
  const spec = instance()
  const gateway = createGateway({approved:spec.approved})
  gateway.grant({id:'grant',userId:'user',permissions:['read'],operationId:'demo.local.v1'})
  const session = gateway.open({entry:'workflow',userId:'user'})
  const invoke = () => session.call({ns:'demo',method:'local',params:{text:'x'}})
  const fromSlot = ({directory}) => ({...spec,entry:join(directory,'bin/entry.mjs')})
  const sup = createSupervisor({gateway,instances:manager.list().map(fromSlot)})
  try {
    await sup.start(data)
    assert.equal(await invoke(),'1.0.0')
    const hooks=sup.updates({resolveSlots:({slots})=>slots.map(fromSlot)})
    const updater=createUpdater({manager,root,...hooks})
    async function update(version,usable) {
      const catalog=await manager.catalog(offline(pack(verified(version,usable))))
      const plan=manager.plan(catalog,[{id:data}])
      return updater.update(plan,{confirm:plan.id})
    }
    await update('2.0.0',true)
    assert.equal(await invoke(),'2.0.0')
    await assert.rejects(update('3.0.0',false),{code:'CAPABILITY_FAILED'})
    assert.equal(manager.list()[0].manifest.version,'2.0.0')
    assert.equal(await invoke(),'2.0.0')
    assert.equal(gateway.operations().length,1)
  } finally {
    await sup.close()
    gateway.close()
  }
})
