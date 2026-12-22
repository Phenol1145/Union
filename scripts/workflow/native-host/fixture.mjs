// A disposable HTTP boundary for the unmodified extension clients. No discovery,
// WebSockets, external search, model calls, or general-purpose RPC forwarding.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { writeFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import { UniGateway } from '../../../packages/uniengine/dist/gateway/index.js'
import { mountThinClientNamespaces } from '../../../packages/uniengine/dist/gateway/extend.js'

const base = process.cwd()
assert.equal(base, process.env.UNION_HOST_ROOT)
assert.equal(base, process.env.HOME)
const workspaceRoot = join(base, 'workspace')
const gateway = await UniGateway.createDefault({
  workspaceRoot, materialsRoot: join(base, 'materials'), productRoot: join(base, 'products'),
  kernelsDbPath: join(base, 'test.sqlite'), registryPath: join(base, 'registry.json'),
})
mountThinClientNamespaces(gateway)
async function seed(ns, method, params = {}) {
  const reply = await gateway.handle({ ns, method, params })
  assert.ok(reply.ok, JSON.stringify(reply.error))
  return reply.result
}
assert.equal((await seed('vault', 'info')).root, workspaceRoot)
const file = await seed('design', 'fileCreate', { name: 'Local design' })
const page = await seed('design', 'pageUpsert', { fileId: file.id, name: 'Local page', index: 0 })
await seed('design', 'boardUpsert', {
  fileId: file.id, pageId: page.id, name: 'Fixture board', width: 320, height: 240,
})
await seed('manager', 'projectCreate', { name: 'Synthetic', key: 'HOST' })
await seed('manager', 'issueCreate', { projectKey: 'HOST', title: 'Synthetic review' })
await seed('lab', 'recordTrace', {
  source: 'notebook', toolName: 'synthetic_probe', ok: true, durationMs: 42, outputPreview: 'Local output',
})
await seed('cards', 'upsertLecture', { name: 'Local lecture' })
await seed('time', 'activities.create', { name: 'Sample activity', parentId: null })

await seed('dataset', 'save', { category: 'tables', id: 'tab-probe', data: {
  id: 'tab-probe', name: 'Table', columns: [{ id: 'c1', name: 'A' }, { id: 'c2', name: 'B' }],
  rows: [
    { id: 'r1', cells: { c1: 'first', c2: 'right 1' } },
    { id: 'r2', cells: { c1: 'second', c2: 'right 2' } },
  ],
} })

const methods = new Set(`
  system.ping vault.info vault.list
  unidit.types.list unidit.listBindings unidit.listShelf unidit.extract unidit.bind unidit.listClusters unidit.checkStale
  dataset.queryConsole dataset.list
  cards.listModels cards.listCards cards.listLectures cards.listDecks cards.upsertNote cards.previewNote
  chem.samples.list chem.samples.get chem.analyze
  design.health design.info design.fileList design.boardList design.boardGet
  design.pageList design.tokensList design.componentList design.boardUpsert design.boardRenderSvg
  lab.health lab.listTraces lab.analytics lab.analytics.changeSeries lab.listNotebooks
  manager.health manager.projectList manager.issueList manager.cycleList manager.moduleList manager.milestoneList
  time.activities.tree time.timetables.list time.clock.status time.entries.list time.stats.summary
`.trim().split(/\s+/))
const url = 'https://synthetic.invalid/paper'
async function dispatch({ ns, method, params, id }) {
  const name = ns + '.' + method
  const reply = result => ({ ok: true, ns, method, id, result })
  if (name === 'search.query' && params.q === 'local probe') {
    return reply({ query: params.q, results: [{ url, title: 'Synthetic article', snippet: 'Local only' }] })
  }
  if (name === 'search.fetch' && params.url === url) {
    return reply({ url, title: 'Synthetic article', markdown: '**Offline excerpt**' })
  }
  if (name === 'search.health') return reply({ ok: true })
  if ((name === 'dataset.read' || name === 'dataset.save') &&
      params.category === 'tables' && params.id === 'tab-probe') {
    return gateway.handle({ ns, method, params, id })
  }
  if (methods.has(name)) return gateway.handle({ ns, method, params, id })
  return { ok: false, id, ns, method, error: { code: 'METHOD_NOT_FOUND', message: 'Offline: ' + name } }
}

const prefix = '/' + randomUUID()
const server = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json')
  if (req.url === prefix + '/health') return res.end(JSON.stringify({ ok: true, vaultRoot: workspaceRoot }))
  if (req.method !== 'POST' || req.url !== prefix + '/rpc' || req.headers.origin) {
    return res.writeHead(404).end()
  }
  try {
    let body = ''
    for await (const chunk of req) {
      body += chunk
      if (body.length > 1024 * 1024) return res.writeHead(413).end()
    }
    const request = JSON.parse(body)
    const result = await dispatch(request)
    const { ns, method, params } = request
    appendFileSync('rpc.jsonl', JSON.stringify({ name: ns + '.' + method, params, ok: result.ok, error: result.error }) + '\n')
    res.end(JSON.stringify(result))
  } catch {
    res.writeHead(400).end()
  }
})
server.on('upgrade', (_req, socket) => socket.destroy())
server.listen(0, '127.0.0.1')
await once(server, 'listening')
writeFileSync('endpoint', 'http://127.0.0.1:' + server.address().port + prefix)
process.stdin.resume()
await once(process.stdin, 'end')
server.close()
server.closeAllConnections()
await gateway.dispose()
