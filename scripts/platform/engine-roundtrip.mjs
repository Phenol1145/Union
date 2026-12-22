// Usage: node scripts/platform/engine-roundtrip.mjs /path/to/a/separately-built-6e747ee
// Only imports code from the trusted build supplied by the developer. Never reads a live vault.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const current = fileURLToPath(new URL('../../', import.meta.url))
if (!process.argv[2]) throw Error('Pass a separate build of 6e747ee')
const old = resolve(process.argv[2])
assert.notEqual(resolve(current), old)
async function build(dir, name) {
  const load = file => import(pathToFileURL(join(dir, file)))
  const pkg = JSON.parse(await readFile(join(dir, 'packages/uniengine/package.json'), 'utf8'))
  assert.equal(pkg.name, name)
  return {
    engine: await load('packages/uniengine/dist/index.js'),
    codec: await load('packages/unimap-engine/dist/index.js'),
    draft: (await load('vscode-unimap/src/localDraft.ts')).LocalDraft,
    client: (await load('packages/gateway-client/dist/index.js')).GatewayRemoteClient,
  }
}

const root = await mkdtemp(join(tmpdir(), 'union-engine-compat-'))
const vaultRoot = join(root, 'vault')
const storage = join(root, 'extensionStorage')
const file = join(vaultRoot, 'types.um')
const options = {
  host: '127.0.0.1', port: 0, isolated: true, token: randomUUID(),
  vaultRoot, materialsRoot: join(root, 'materials'), productRoot: join(root, 'products'),
  registryPath: join(root, 'registry.json'), kernelsDbPath: join(root, 'data.sqlite'),
}
const draft = { content: 'keep this unsaved revision', base: 'types.um' }
let operation, receipt, nodeId, documentId, original
try {
  process.env.HOME = root
  process.env.UNI_STATE_DIR = join(root, 'state')
  await mkdir(vaultRoot)
  const v1 = await build(old, '@uni/uniengine')
  const v2 = await build(current, '@uni/unidataengine')
  assert.notEqual(v1.engine.UniGateway, v2.engine.UniGateway)
  for (const [label, backend, front] of [['baseline',v1,v1],['upgrade',v2,v1],['rollback',v1,v2]]) {
    const start = backend === v2
      ? backend.engine.GatewayServer.startUniDataEngineServer
      : backend.engine.GatewayServer.startUniEngineServer
    const service = await start(options)
    const client = new front.client({ serverUrl: 'http://127.0.0.1:' + service.port, token: options.token })
    try {
      const ping = await client.ping()
      assert.equal(ping.service, 'uniengine-gateway')
      if (backend === v2) assert.deepEqual(ping.services.map(s => s.id), ['unigateway','unidataengine'])
      assert.equal((await client.vault.info()).root, vaultRoot)
      const kernels = service.gateway.services.kernels
      const call = (method, input) => client.call('manager', method, input)
      const local = new backend.draft(storage, file)
      if (label === 'baseline') {
        kernels.vault.writeTextAtomic('note.md', '# Revision\n\n## A\nA typed pointer\n')
        const graph = backend.engine.materializeCategorizedFile(kernels.vault, kernels.pointer, 'note.md')
        nodeId = graph.decomposed.members[0].node.id
        const node = backend.codec.createMindMapNode({ text: 'Version 1' })
        documentId = node.id
        original = backend.codec.serializeUmFile(backend.codec.createMindMapDocument({root:node}), {format:'json'})
        await writeFile(file, original)
        local.write(draft)
        const project = await call('projectCreate', { name: 'Roundtrip', key: 'PRE' })
        const scope = { projectId: project.id, projectKey:'PRE', flowId:'compat' }
        const { targetVersion } = await call('workflowTarget', scope)
        operation = { ...scope, targetVersion, inputVersion:'1'.repeat(64), title:'Preserve', operationId:randomUUID() }
        receipt = await call('workflowIssueCreate', operation)
        assert.equal(receipt.status, 'committed')
      } else {
        const replay = await call('workflowIssueCreate', operation)
        assert.deepEqual(replay, { ...receipt, replayed:true })
      }
      assert.equal(kernels.pointer.getNode(nodeId)?.id, nodeId)
      assert.equal(kernels.db.sqlQuery('SELECT * FROM manager_workflow_operations').length, 1)
      assert.equal(kernels.db.sqlQuery('SELECT * FROM manager_issues').length, 1)
      assert.deepEqual(local.read(), draft)
      const reopened = await readFile(file, 'utf8')
      assert.equal(reopened, original)
      assert.equal(backend.codec.parseUmFile(reopened).document.root.id, documentId)
      console.log(label, 'OK: HTTP, .um, pointer, SQLite, workflow receipt, draft')
    } finally {
      client.dispose()
      await service.dispose()
      await service.gateway.dispose()
    }
  }
  assert.equal((await readdir(join(storage,'recovery-v1'))).length, 1)
} finally {
  await rm(root, { recursive:true, force:true })
}
