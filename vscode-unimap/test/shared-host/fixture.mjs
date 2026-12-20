// The launcher owns stdin. No feature management endpoint is exposed to the extensions.
import assert from 'node:assert/strict'
import { mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { createInterface } from 'node:readline'
import { buildTypedViewsFixture } from '../../../scripts/workflow/typed-views.fixture.mjs'
import { createEngineKernels } from '../../../packages/uniengine/dist/index.js'
import { UniGateway } from '../../../packages/uniengine/dist/gateway/index.js'
import { startGatewayServer } from '../../../packages/uniengine/dist/gateway/server.js'
import { resolveTypedFeatures, TypedRollout, UniditSidecarEngine } from '../../../packages/uniengine/dist/unidit/index.js'

const home = process.cwd()
const token = process.env.UNION_GATEWAY_TOKEN
assert(/^union-shared-host-/.test(basename(home)) && /^[0-9a-f]{48}$/.test(token))
for (const key of ['HOME', 'TMPDIR', 'CFFIXED_USER_HOME']) assert.equal(realpathSync(process.env[key]), home)
const vault = join(home, 'vault')
mkdirSync(vault)
mkdirSync(join(vault, 'UniMap'))
mkdirSync(join(vault, '.unimap'))
writeFileSync(join(vault, 'UniMap/node-types.umt'), JSON.stringify({
  kind: 'unimap.types', version: 1, types: [
    { id: 'alpha', name: 'Alpha', badgeColor: '#abcd12', edgeStyle: 'dashed',
      slots: [{ role: 'title', targetType: 'text', label: '标题', multiplicity: 'one', ankiField: 'Front' }] },
    { id: 'beta', name: 'Beta', slots: [] },
  ],
}))
const sample = buildTypedViewsFixture().snapshots.measurement
const selected = JSON.parse(JSON.stringify(sample, (key, value) => key === 'workspace' ? vault : value))
const { origin, schema, dependencies } = selected
const editorScope = {
  generation: 1, currentGeneration: () => 1, read: () => selected,
  grants: [{ operation: 'read', origin, schema, dependencies, unit: '0.01 degree', label: 'Example observation' }],
}
const features = resolveTypedFeatures({ 'editor.shared': true, 'graph.revisions': true }, [
  { id: 'editor.shared', status: 'pass' }, { id: 'graph.revisions', status: 'pass' },
])
const rollout = new TypedRollout(vault, features)
for (const id of ['alpha', 'beta']) {
  rollout.enable(id, 'editor.shared')
  rollout.enable(id, 'graph.revisions')
}
const kernels = createEngineKernels({ vaultRoot: vault, dbPath: join(vault, '.unimap/kernels.db') })
const unidit = new UniditSidecarEngine(kernels, { editorScope, features, rollout })
const gateway = await UniGateway.createDefault({
  kernels, unidit, workspaceRoot: vault, vaultRoot: vault, productRoot: join(home, 'products'),
  materialsRoot: join(home, 'materials'), registryPath: join(home, 'registry.json'),
})
const handle = gateway.handle.bind(gateway)
const writes = []
gateway.handle = async req => {
  const { ns, method, id } = req
  const editor = ns === 'unidit.editor' && ['get', 'save', 'retry'].includes(method)
  if (!editor && !/^(info|list\w*|get\w*|read\w*|status)$/.test(method)) {
    return { ns, method, id, ok: false, error: { code: 'FORBIDDEN', message: 'test fixture' } }
  }
  const reply = await handle(req)
  if (editor && method !== 'get') {
    if (!reply.ok) {
      assert.equal(reply.error.code, 'FORBIDDEN')
      assert.equal(reply.error.details.typedFeatureCode, 'FEATURE_DISABLED')
    }
    writes.push(reply.ok ? reply.result.status : 'denied')
  }
  return reply
}
const server = await startGatewayServer({ gateway, token, host: '127.0.0.1', port: 0 })
let seq = 0
function publish() {
  const { pending, revisions, config } = unidit.editor.get()
  const alpha = config.types.find(type => type.id === 'alpha')
  writeFileSync('staged', JSON.stringify({ port: server.port, pending, revision: revisions.alpha, alpha, writes }))
  renameSync('staged', 'state-' + seq++)
}
try {
  publish()
  for await (const command of createInterface({ input: process.stdin })) {
    if (command === 'off') rollout.disable('alpha', 'editor.shared')
    else if (command === 'on') rollout.enable('alpha', 'editor.shared')
    else assert.equal(command, 'inspect')
    publish()
  }
} finally {
  await server.dispose()
  await gateway.dispose()
}
