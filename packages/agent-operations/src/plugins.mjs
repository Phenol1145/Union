import { ContractError } from '@uni/platform-contracts'
import { dataManifest, flowManifest } from './manifests.mjs'
export * from './manifests.mjs'
export { createCatalog } from './catalog.mjs'

function forbidden(field) {
  throw new ContractError('FORBIDDEN', field, '此操作超出会话授权范围')
}
function check(value, field, max = 8192) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new ContractError('INVALID_PARAMS', field, '输入为空或超出长度限制')
  }
  return value
}

export function createDataPlugin({ catalog, manager, search }) {
  return {
    manifest:dataManifest,
    setup:() => async (op, params, context) => {
      if (context.workspaceId !== catalog.workspaceId) forbidden('workspaceId')
      if (op.method === 'materialize') return catalog.resolve(params)
      if (op.method === 'agentQuery') {
        const page = await search.query({ q:check(params.query,'query',512), actor:'agent', limit:5 })
        return page.results.slice(0,5).map(row => ({title:row.title.slice(0,256),snippet:(row.snippet || '').slice(0,512)}))
      }
      const issue = manager.getIssue(check(params.issueId,'issueId',256))
      if (!issue) throw new ContractError('NOT_FOUND','issueId','找不到此工作区中的事项')
      if (op.method === 'agentIssue') return { id:issue.id, title:issue.title }
      if (op.method !== 'agentComment' || context.signal.aborted) forbidden('operation')
      if (params.preflight) return issue.id
      return manager.addComment({
        issueIdOrIdentifier:issue.id, authorRef:context.userId, bodyMd:check(params.body,'body',32768),
      }).id
    },
  }
}

function delegate(context, method, params) {
  const { ns, contractVersion, permissions } = dataManifest.operations.find(op => op.method === method)
  return context.call({ ns, method, contractVersion, params }, permissions)
}

// The trusted model adapter has no gateway session. Tool choice is fixed by the approved operation.
export function createFlowPlugin({ model }) {
  const { provider, modelId, network } = model
  if (typeof model.run !== 'function' || typeof network !== 'boolean') forbidden('model')
  const run = model.run.bind(model)
  return {
    manifest:flowManifest,
    setup:() => async (op, { profileId, revision, issueId, message, query }, context) => {
      if (network && !op.permissions.includes('network')) forbidden('network')
      check(message,'message')
      const profile = await delegate(context,'materialize',{profileId,revision})
      if (profile.model.provider !== provider || profile.model.modelId !== modelId) forbidden('model')
      const issue = await delegate(context,'agentIssue',{issueId})
      const writing = op.permissions.includes('write')
      // Hold the write grant as part of this call before releasing anything to a model or search.
      if (writing) await delegate(context,'agentComment',{issueId:issue.id, preflight:true, body:''})
      const results = op.permissions.includes('network') ? await delegate(context,'agentQuery',{query}) : []
      context.publish({phase:'running'})
      const answer = await run({
        model:profile.model, systemPrompt:profile.sections.join('\n\n'), message, issueTitle:issue.title, results,
      }, context.signal)
      if (context.signal.aborted) forbidden('operation')
      check(answer,'answer',32768)
      if (writing) await delegate(context,'agentComment',{issueId:issue.id,preflight:false,body:answer})
      context.publish({phase:'completed'})
      return answer
    },
  }
}
