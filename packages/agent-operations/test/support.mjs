import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createEngineKernels } from '@uni/unidataengine/kernels'
import { composeSessionSystemPrompt } from '@uni/unidataengine/agents'
import { ManagerSubengine } from '@uni/unidataengine/manager'
import { SearchSubengine } from '@uni/unidataengine/search'
import { createGateway } from '@uni/unigateway'
import { createEngineHost } from '@uni/engine-host'
import * as agents from '@uni/agent-operations'

export const scope = { workspaceId: 'lab', taskId: 'review', userId: 'ada' }
export const spec = {
  model: { provider: 'local', modelId: 'reviewer', thinking: 'low' },
  env: { identityId:'editor', skills:['check'], plugins:['unknown'], tools:['exec'], mcpServers:['network'] },
  systemPrompt: 'be concise',
}

export function materials(t) {
  const root = mkdtempSync(join(tmpdir(), 'union-persona-'))
  const write = (rel, text) => {
    const path = join(root, rel)
    mkdirSync(join(path, '..'), { recursive:true })
    writeFileSync(path, text)
  }
  write('Identities/editor/SYSTEM.md', 'editor instructions')
  write('Identities/editor/SOUL.md', 'hidden identity')
  write('Identities/editor/identity.json', JSON.stringify({ enabledFiles:{ 'SOUL.md':false } }))
  write('Skills/check/SKILL.md', '---\nignored: true\n---\nverify')
  const urls = []
  const kernels = createEngineKernels({
    workspaceRoot:root, dbPath:join(root,'db.sqlite'),
    webPolicy:{transport: async url => {
      urls.push(url)
      return Response.json({ results:[{title:'source', url:'https://docs.example/a', content:'summary'}] })
    }},
  })
  t.after(() => { kernels.dispose(); rmSync(root, { recursive:true, force:true }) })
  const roots = { materialsRoot:root, workspaceRoot:root, homeDir:root }
  const options = { db:kernels.db, workspaceId:scope.workspaceId, composeSessionSystemPrompt, roots }
  return { roots, options, kernels, urls, write }
}

export async function fixture(t, { run = async () => 'answer', network = false, extra = {} } = {}) {
  const { options, kernels, urls, write } = materials(t)
  const catalog = agents.createCatalog(options)
  const ref = catalog.importSession('reviewer', spec)
  const manager = new ManagerSubengine({ kernels })
  const search = new SearchSubengine({ kernels, defaultProvider:'searxng', searxngUrl:'https://search.example' })
  t.after(() => search.dispose())
  manager.createProject({ key:'TEST', name:'Agent review' })
  const issue = manager.createIssue({ projectIdOrKey:'TEST', title:'Verify notes', descriptionMd:'private project details' })
  const requests = []
  const model = { provider:'local', modelId:'reviewer', network, run(input,signal) {
    requests.push(input)
    return run(input,signal)
  }}
  const audit = []
  const { dataManifest, flowManifest, delegations, delegatedOnly } = agents
  const gateway = createGateway({ approved:[dataManifest,flowManifest], delegations, delegatedOnly,
    audit:event=>audit.push(event), ...extra })
  t.after(() => gateway.close())
  for (const plugin of [agents.createDataPlugin({ catalog, manager, search }), agents.createFlowPlugin({ model })]) {
    const host = createEngineHost({ id:plugin.manifest.host, approved:[plugin.manifest], gateway })
    await host.start([plugin])
    t.after(() => host.stop())
  }
  const authorize = (op, p) => gateway.grant({ ...scope, operationId:op.id, permissions:[p], id:op.id + '/' + p })
  const operations = [...dataManifest.operations,...flowManifest.operations]
  for (const op of operations) for (const p of op.permissions) authorize(op,p)
  const mount = (entry, config = {}) => agents.mountAgents({ session:gateway.open({ ...scope, entry }),
    allow:flowManifest.operations.map(op => op.id), ...config })
  const input = { ...ref, issueId:issue.id, message:'review' }
  const report = { ...input, query:'public query' }
  const comments = () => manager.listComments(issue.id)
  return { mount,ref,catalog,input,report,requests,audit,urls,comments,write,gateway,authorize,operations }
}
