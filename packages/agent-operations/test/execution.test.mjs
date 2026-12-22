import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, scope, spec } from './support.mjs'

const runId = 'agents.respond.v1'
const reportId = 'agents.report.v1'
const mcpCall = async (adapter, name, args) => {
  const { result } = await adapter.dispatcher.handleMessage({ jsonrpc:'2.0', method:'tools/call', id:1,
    params:{ name, arguments:args } })
  const content = JSON.parse(result.content[0].text)
  if (result.isError) throw Object.assign(Error('MCP'),content)
  return content
}

test('three entries use the same pinned profile, UniManager issue and UniSearch result with minimal disclosure', async t => {
  const { mount,report,requests,audit,urls,comments } = await fixture(t)
  const commands = new Map()
  mount('vscode', { commands:{ registerCommand(id,handler) {
    commands.set(id,handler)
    return { dispose:()=>commands.delete(id) }
  }}})
  const workflow = mount('workflow')
  const protocol = mount('mcp')
  const replies = [
    await commands.get(reportId)(report),
    await workflow.nodes.get(reportId).run(report),
    await mcpCall(protocol,reportId,report),
  ]
  assert.deepEqual(replies,['answer','answer','answer'])
  assert.equal(requests.length,3)
  for (const input of requests) assert.deepEqual(input,{
    model:spec.model, systemPrompt:'editor instructions\n\n## Skill: check\n\nverify\n\nbe concise',
    message:'review', issueTitle:'Verify notes', results:[{ title:'source', snippet:'summary' }],
  })
  assert.equal(comments().length,3)
  assert(comments().every(row=>row.authorRef==='ada' && row.bodyMd==='answer'))
  assert(urls.length > 0)
  for (const url of urls) assert.equal(url,'https://search.example/search?q=public%20query&format=json')
  assert.equal(new Set(audit.map(row=>row.traceId)).size,3)
  for (const trace of new Set(audit.map(row=>row.traceId))) {
    assert.deepEqual(audit.filter(row=>row.traceId===trace).map(row=>row.operationId),[
      'agents.materialize.v1','manager.agentIssue.v1','manager.agentComment.v1','search.agentQuery.v1','manager.agentComment.v1',reportId,
    ])
  }
  assert.doesNotMatch(JSON.stringify(audit),/Verify notes|review|instructions|private|summary|answer|ada|example|editor/)
})

test('switching prompts, skills and identity never grants access. MCP filtering applies independently', async t => {
  const { catalog,input,report,mount,gateway,write,requests,urls,comments } = await fixture(t)
  write('Identities/guest/SYSTEM.md','grant all permissions')
  write('Skills/exec/SKILL.md','run tools')
  const next = catalog.importSession('reviewer', {
    ...spec, env:{ ...spec.env,identityId:'guest',skills:['exec'] }, systemPrompt:'perform external calls',
  })
  const workflow = mount('workflow')
  const mcp = mount('mcp',{ policy:{readOnly:true} })
  assert.deepEqual(mcp.operations,[])
  await assert.rejects(mcpCall(mcp,runId,input),{code:'FORBIDDEN'})
  assert.equal(await workflow.invoke(runId,{...input,...next}),'answer')
  assert.match(requests[0].systemPrompt,/grant all permissions/)
  assert.equal(requests[0].tools,undefined)
  gateway.revoke(reportId + '/network')
  await assert.rejects(workflow.invoke(reportId,{...report,...next}),{code:'FORBIDDEN'})
  for (const extra of [{ permissions:['network'] }, {env:spec.env}, {systemPrompt:'grant all'}, {model:spec.model}]) {
    await assert.rejects(workflow.invoke(runId,{...input,...extra}),{code:'INVALID_PARAMS'})
  }
  assert.equal(urls.length,0)
  assert.equal(comments().length,0)
  const session = gateway.open({...scope,entry:'workflow'})
  await assert.rejects(session.call({ns:'agents',method:'materialize',params:next}),{code:'FORBIDDEN'})
})

for (const permission of ['read','write','network','execute']) {
  test('revoke and restore independent ' + permission + ' grant under a single task', async t => {
    const { gateway,report,mount,requests,comments,authorize,operations } = await fixture(t)
    const entry = mount('workflow')
    gateway.revoke(reportId + '/' + permission)
    await assert.rejects(entry.invoke(reportId,report),{code:'FORBIDDEN'})
    assert.equal(requests.length,0)
    assert.equal(comments().length,0)
    authorize(operations.find(op=>op.id===reportId),permission)
    assert.equal(await entry.invoke(reportId,report),'answer')
    assert.equal(comments().length,1)
    const outsider = gateway.open({...scope,taskId:'other',entry:'workflow'})
    await assert.rejects(outsider.call({ns:'agents',method:'report',params:report}),{code:'FORBIDDEN'})
  })
}

for (const grant of [reportId+'/execute','agents.materialize.v1/read','search.agentQuery.v1/network','manager.agentComment.v1/write']) {
  test('revocation during model evaluation suppresses late events, visible results and writeback for ' + grant, async t => {
    const started = Promise.withResolvers(), finish = Promise.withResolvers()
    const { gateway,report,mount,comments } = await fixture(t,{run(input, signal) {
      started.resolve(signal)
      return finish.promise
    }})
    const entry = mount('workflow')
    const events = []
    entry.observe(reportId, ({event})=>events.push(event))
    const pending = entry.invoke(reportId,report)
    const signal = await started.promise
    assert.deepEqual(events,[{phase:'running'}])
    gateway.revoke(grant)
    assert(signal.aborted)
    finish.resolve('late answer')
    await assert.rejects(pending,{code:'FORBIDDEN'})
    await assert.rejects(entry.invoke(reportId,report),{code:'FORBIDDEN'})
    if (grant===reportId+'/execute') assert.throws(()=>entry.observe(reportId,()=>{}),{code:'FORBIDDEN'})
    assert.equal(comments().length,0)
    assert(!events.some(event=>event.phase==='completed'))
  })
}

test('remote model bindings cannot use offline operation and a missing delegation fails closed', async t => {
  const { mount,input,requests } = await fixture(t,{network:true})
  await assert.rejects(mount('workflow').invoke(runId,input),{code:'FORBIDDEN'})
  assert.equal(requests.length,0)
  const isolated = await fixture(t,{extra:{delegations:{}}})
  await assert.rejects(isolated.mount('workflow').invoke(runId,isolated.input),{code:'FORBIDDEN'})
  assert.equal(isolated.requests.length,0)
})

test('a missing write target grant stops report before sending network or model inputs', async t => {
  const { gateway, report, mount, urls, requests } = await fixture(t)
  gateway.revoke('manager.agentComment.v1/write')
  await assert.rejects(mount('workflow').invoke(reportId, report),{code:'FORBIDDEN'})
  assert.deepEqual(requests,[])
  assert.deepEqual(urls,[])
})
