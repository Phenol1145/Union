import { validateManifest } from '@uni/platform-contracts'

const text = { type:'string' }
const array = items => ({ type:'array', items })
const object = (properties, required = Object.keys(properties)) => ({ type:'object', properties, required })
const profile = { profileId:text, revision:{type:'integer'} }
const input = { ...profile, issueId:text, message:text }
const model = object({ provider:text, modelId:text, thinking:text }, ['provider','modelId'])
const entries = ['vscode','workflow','mcp']

function operation(ns, method, permissions, properties, output = text) {
  return { id:ns + '.' + method + '.v1', ns, method, contractVersion:'1.0.0', mode:'sync',
    entries, permissions, input:object(properties), output }
}
function plugin(id, host, operations) {
  return validateManifest({
    schemaVersion:1, id, host, kind:'plugin', version:'1.0.0', platforms:['*'], dependencies:{}, conflicts:[],
    operations:operations.map(op => ({ ...op, provider:id })),
  })
}

export const dataManifest = plugin('agents.data','unidataengine',[
  operation('agents','materialize',['read'],profile,object({ model, sections:array(text) })),
  operation('manager','agentIssue',['read'],{ issueId:text },object({id:text,title:text})),
  operation('search','agentQuery',['network'],{ query:text },array(object({ title:text, snippet:text }))),
  operation('manager','agentComment',['write'],{ issueId:text, preflight:{type:'boolean'}, body:text }),
])
export const flowManifest = plugin('agents.flow','uniflowengine',[
  operation('agents','respond',['read','execute'],input),
  operation('agents','annotate',['read','execute','write'],input),
  operation('agents','research',['read','execute','network'],{ ...input, query:text }),
  operation('agents','report',['read','execute','network','write'],{ ...input, query:text }),
])

export const delegatedOnly = Object.freeze(dataManifest.operations.map(op => op.id))
export const delegations = Object.freeze(Object.fromEntries(flowManifest.operations.map(op => [
  op.id, Object.freeze(dataManifest.operations
    .filter(target => target.permissions.every(permission => op.permissions.includes(permission)))
    .map(target => target.id)),
])))
