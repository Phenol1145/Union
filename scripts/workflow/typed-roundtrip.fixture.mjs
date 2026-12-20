// Synthetic data and isolated storage. RPCs use the same manager namespace as UniGateway.createDefault.
import { randomUUID } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createEngineKernels } from '../../packages/uniengine/dist/kernels/index.js'
import { KernelDatasetStore } from '../../packages/uniengine/dist/dataset/store.js'
import { resolveStrictSlice } from '../../packages/unidataset/dist/index.js'
import { mountManagerNamespace } from '../../packages/uniengine/dist/gateway/designManagerNamespaces.js'
import { UniGateway } from '../../packages/uniengine/dist/gateway/index.js'
import { startGatewayServer } from '../../packages/uniengine/dist/gateway/server.js'
import { ManagerSubengine } from '../../packages/uniengine/dist/manager/index.js'
import sample from '../../docs/superpowers/specs/typed-views/measurement.json' with { type: 'json' }
import { createRoundtrip, ingest } from './typed-roundtrip.mjs'

export function sourceFixture(directory, authorizeExport = () => true) {
  const kernels = createEngineKernels({ dbPath: join(directory, 'source.sqlite'), vaultRoot: join(directory, 'source') })
  const store = new KernelDatasetStore(kernels)
  const pin = id => ({ id, workspace: 'sample', revision: '1' })
  const target = pin('sample-table')
  const schema = pin('Table')
  const columns = sample.table.columns.map(([id, label]) => ({ id, key: id, label, type: sample.table.types[id] }))
  store.save('tables', target.id, {
    meta: { id: target.id, category: 'tables', version: 1, title: 'Sample' },
    payload: { columns, rows: [
      { id: 'r1', cells: Object.fromEntries(columns.map(({ id }, i) => [id, sample.table.row[i]])) },
      { id: 'r2', cells: { k1: 'NEIGHBOR_SENTINEL' } },
    ] },
  }, { skipFileMirror: true })
  const origin = { target, selection: { kind: 'cells', rows: ['r1'], columns: ['k1'] } }
  const scope = {
    generation: 1, currentGeneration: () => 1, authorizeExport,
    grants: [{ operation: 'read', origin, schema, dependencies: [pin('text')] }],
    read({ selection }) {
      const item = store.read('tables', target.id)
      return item && resolveStrictSlice(item, target.workspace, selection, schema, new Map([['k1', pin('text')]]))
    },
  }
  return {
    search: query => kernels.db.sqlQuery(`
      SELECT 1 FROM datasets d, json_each(d.json, '$.payload.rows') r
      WHERE d.category='tables' AND d.id=? AND r.value ->> '$.id'='r1'
        AND instr(r.value ->> '$.cells.k1', ?) > 0`, [target.id, query]).map(() => structuredClone(origin)),
    ingest: (choice, dispatch) => ingest(choice, scope, dispatch),
    close: () => kernels.dispose(),
  }
}

export async function startFixture(directory) {
  const kernels = createEngineKernels({ dbPath: join(directory, 'target.sqlite'), vaultRoot: join(directory, 'target') })
  const { db } = kernels
  const manager = new ManagerSubengine({ kernels })
  const project = manager.getProject('FLOW') ?? manager.createProject({ key: 'FLOW', name: 'Synthetic' })
  const target = { projectId: project.id, projectKey: project.key, flowId: 'typed-roundtrip' }
  const token = randomUUID()
  const gateway = new UniGateway({ services: { kernels, manager }, auth: { required: true, tokens: [token] } })
  mountManagerNamespace(gateway)
  let server
  try {
    server = await startGatewayServer({ gateway, port: 0, host: '127.0.0.1', maxBodyBytes: 16 * 1024, token })
  } catch (error) {
    await gateway.dispose()
    throw error
  }
  return {
    gateway,
    config: { ...target, gatewayUrl: 'http://127.0.0.1:' + server.port, gatewayToken: token },
    counts: () => ({
      issues: manager.listIssues().length,
      receipts: db.sqlQuery('SELECT count(*) AS n FROM manager_workflow_operations')[0].n,
    }),
    async close() {
      if (db.isClosed()) return
      await server.dispose()
      await gateway.dispose()
    },
  }
}

// Process-restart probe. The first gateway, all DB connections and all previews are gone.
if (import.meta.main && process.send) {
  const directory = realpathSync(process.argv[2])
  if (dirname(directory) !== realpathSync(tmpdir()) || !/^typed-roundtrip-[a-zA-Z0-9]{6}$/.test(basename(directory))) {
    throw new Error('Expected the disposable test directory')
  }
  const server = await startFixture(directory)
  try {
    const workflow = createRoundtrip({
      ...server.config, scope: { generation: 2, currentGeneration: () => 2, grants: [] },
      authorize: (action, target, method) => action === 'read' || method === 'workflowStatus',
    })
    process.send(await workflow.reconcile(process.argv[3]))
  } finally {
    await server.close()
    process.disconnect()
  }
}
