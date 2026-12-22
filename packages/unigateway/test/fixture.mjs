import { randomUUID } from 'node:crypto'
import { createGateway } from '../src/index.mjs'

export const actor = {userId:'a', workspaceId:'work', taskId:'task', entry:'workflow'}
export function pkg(host, method, permissions) {
  const id = 'search.' + host
  return {
    schemaVersion:1, id, kind:'plugin', version:'1.0.0', host, platforms:['*'], dependencies:{}, conflicts:[],
    operations:[{
      id:'search.'+method+'.v1', ns:'search', method, provider:id, contractVersion:'1.0.0',
      input:{type:'object',properties:{q:{type:'string'}},required:['q']}, output:{type:'string'},
      mode:'sync', permissions, entries:['vscode','mcp','workflow'],
    }],
  }
}
export const data = pkg('unidataengine','local',['read'])
export const flow = pkg('uniflowengine','web',['network','read'])
export const request = (method = 'local') => ({ns:'search', method, params:{q:'sensitive input'}})
export function grant(gw, who=actor, manifest=data) {
  const id = randomUUID()
  const {entry, ...scope} = who
  const op = manifest.operations[0]
  gw.grant({id,...scope,operationId:op.id,permissions:op.permissions})
  return id
}
export function fixture(t, opts={}) {
  const audit = []
  const gw = createGateway({approved:[data, flow], audit:e=>audit.push(e), ...opts})
  t.after(()=>gw.close())
  const key = grant(gw)
  grant(gw,actor,flow)
  return {gw, audit, session:gw.open(actor), key}
}
