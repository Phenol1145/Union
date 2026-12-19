// Disposable fixtures only. These four handlers are never mounted on the user's gateway.
import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createEngineKernels } from '../../packages/uniengine/dist/kernels/index.js'
import { KernelDatasetStore } from '../../packages/uniengine/dist/dataset/store.js'
import { resolveStrictSlice } from '../../packages/unidataset/dist/index.js'
import { GatewayError, UniGateway } from '../../packages/uniengine/dist/gateway/index.js'
import { startGatewayServer } from '../../packages/uniengine/dist/gateway/server.js'
import { ManagerStore } from '../../packages/uniengine/dist/manager/store.js'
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

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

// A synthetic #11 receipt protocol over a real ManagerStore. It is opt-in at fixture creation,
// never a fallback when an upstream call fails or a deployed server lacks the three methods.
export async function startFixture(directory) {
  const kernels = createEngineKernels({ dbPath: join(directory, 'target.sqlite'), vaultRoot: join(directory, 'target') })
  const { db } = kernels
  const store = new ManagerStore(kernels)
  const project = store.getProject('FLOW') ?? store.createProject({ key: 'FLOW', name: 'Synthetic' })
  const target = { projectId: project.id, projectKey: project.key, flowId: 'typed-roundtrip' }
  db.sqlExec(`CREATE TABLE IF NOT EXISTS synthetic_receipts (
    operation TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, receipt TEXT NOT NULL)`)
  const token = randomUUID()
  const gateway = new UniGateway({ auth: { required: true, tokens: [token] } })
  const revision = () => hash(store.getProject(project.id))
  function read(operationId) {
    return db.sqlQuery('SELECT fingerprint, receipt FROM synthetic_receipts WHERE operation = ?', [operationId])[0]
  }
  function status({ operationId }) {
    const saved = read(operationId)
    if (!saved) return { ...target, operationId, status: 'not_found' }
    const row = JSON.parse(saved.receipt)
    if (row.status === 'committed' && !store.getIssue(row.issueId)) return { ...target, operationId, status: 'unknown' }
    return row
  }
  function create(input) {
    const { operationId, targetVersion, inputVersion, title } = input
    const fingerprint = hash([target, operationId, inputVersion, targetVersion, title])
    const result = db.transaction(() => {
      const prior = read(operationId)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw GatewayError.conflict('OPERATION_CONFLICT')
        return { ...status(input), replayed: true }
      }
      const row = { ...target, operationId, inputVersion, targetVersion, status: 'stale' }
      if (revision() === targetVersion) {
        const issue = store.createIssue({ projectIdOrKey: project.id, expectedProjectKey: project.key, title })
        Object.assign(row, { status: 'committed', issueId: issue.id, identifier: issue.identifier })
      }
      db.sqlExec('INSERT INTO synthetic_receipts VALUES (?, ?, ?)', [operationId, fingerprint, JSON.stringify(row)])
      return { ...row, replayed: false }
    })
    if (result.status !== 'committed') throw GatewayError.conflict(result.status === 'stale' ? 'STALE_TARGET' : 'OUTCOME_UNKNOWN')
    return result
  }
  function scoped(extra, handler) {
    return params => {
      if (!Object.entries(target).every(([key, value]) => params[key] === value) ||
          Object.keys(params).length !== 3 + extra.length || !extra.every(key => typeof params[key] === 'string')) {
        throw GatewayError.invalidParams('WRONG_TARGET')
      }
      return handler(params)
    }
  }
  gateway.registerNamespace('manager', {
    workflowTarget: scoped([], () => ({ ...target, targetVersion: revision() })),
    workflowIssueCreate: scoped(['operationId', 'targetVersion', 'inputVersion', 'title'], create),
    workflowStatus: scoped(['operationId'], status),
    issueGet({ idOrIdentifier }) {
      const row = store.getIssue(idOrIdentifier)
      return row?.projectId === project.id && row.identifier === idOrIdentifier ? row : null
    },
  })
  let server
  try {
    server = await startGatewayServer({ gateway, port: 0, host: '127.0.0.1', maxBodyBytes: 16 * 1024, token })
  } catch (error) {
    await gateway.dispose()
    kernels.dispose()
    throw error
  }
  return {
    gateway,
    config: { ...target, gatewayUrl: 'http://127.0.0.1:' + server.port, gatewayToken: token },
    counts: () => ({
      issues: store.listIssues().length,
      receipts: db.sqlQuery('SELECT count(*) AS n FROM synthetic_receipts')[0].n,
    }),
    async close() {
      if (db.isClosed()) return
      await server.dispose()
      await gateway.dispose()
      kernels.dispose()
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
