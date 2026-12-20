import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { createEngineKernels } from '../../packages/uniengine/dist/kernels/index.js'
import { check, checkId, createActions, deadline, Fault, fields, readSubmission } from './professional-actions.mjs'

function operationOf(input) {
  fields(input, ['operation'])
  checkId(input.operation)
  return input.operation
}

function current(job) {
  if (job.kind === 'time' && job.status === 'running') {
    const elapsed = Math.max(0, Date.now() - job.createdAt)
    job.progress = Math.min(99, Math.floor(100 * elapsed / (1000 * job.input.seconds)))
  }
  return job
}

function openQueue(kernels) {
  const { db } = kernels
  db.sqlExec('PRAGMA synchronous = FULL')
  const actions = createActions(kernels)
  const timers = new Map()
  db.sqlExec(`CREATE TABLE IF NOT EXISTS professional_jobs (
    operation TEXT PRIMARY KEY, state TEXT NOT NULL, status TEXT NOT NULL
  )`)
  db.sqlExec(`CREATE TABLE IF NOT EXISTS professional_batches (
    operation TEXT NOT NULL REFERENCES professional_jobs(operation), completed INTEGER NOT NULL,
    means TEXT NOT NULL, PRIMARY KEY (operation, completed)
  )`)

  function find(operation) {
    const [row] = db.sqlQuery('SELECT state FROM professional_jobs WHERE operation = ?', [operation])
    return row && current(JSON.parse(row.state))
  }

  function status(input) {
    const job = find(operationOf(input))
    check(job, 'NOT_FOUND')
    return job
  }

  // Called under BEGIN IMMEDIATE, including the first receipt lookup. Each action
  // runs under a savepoint so a domain failure leaves just the failed receipt.
  function step(job, action) {
    let state
    try {
      state = db.transaction(() => {
        const next = action === 'submit' ? actions.begin(job) : actions.advance(job, action === 'cancel')
        const status = next.result ? 'succeeded' : action === 'cancel' ? 'cancelled' : 'running'
        const updated = { ...job, ...next, status, updatedAt: Date.now() }
        if (status === 'succeeded') updated.progress = 100
        if (job.kind === 'lab' && status !== 'running') actions.recordLab(updated)
        return updated
      })
    } catch (error) {
      // If entry insertion failed, the savepoint restored the active clock.
      // Only discard this job's own session. A replaced clock must stay intact.
      if (job.kind === 'time' && action === 'advance' && !(error instanceof Fault)) {
        actions.advance(job, true)
      }
      const code = error instanceof Fault ? error.code : 'ENGINE_ERROR'
      state = { ...job, status: 'failed', error: code, updatedAt: Date.now() }
    }
    if (job.kind === 'lab' && state.status !== 'running') {
      db.sqlExec('DELETE FROM professional_batches WHERE operation = ?', [job.operation])
    }
    db.sqlExec(`INSERT INTO professional_jobs(operation, state, status) VALUES (?, ?, ?)
      ON CONFLICT(operation) DO UPDATE SET state = excluded.state, status = excluded.status`,
      [job.operation, JSON.stringify(state), state.status])
    return state
  }

  function advance(operation) {
    timers.delete(operation)
    try {
      const updated = db.transaction(() => {
        const live = find(operation)
        if (!live || live.status !== 'running') return live
        if (live.kind === 'time' && Date.now() < deadline(live)) return live
        return step(live, 'advance')
      })
      if (updated) schedule(updated)
    } catch {
      // A storage failure can prevent committing even a failure receipt. Retry
      // from SQLite, never from a stale callback's in-memory result.
      timers.set(operation, setTimeout(advance, 1000, operation))
    }
  }

  function schedule(job) {
    const { operation } = job
    if (job.status !== 'running') {
      clearTimeout(timers.get(operation))
      timers.delete(operation)
      return job
    }
    if (timers.has(operation)) return job
    const delay = job.kind === 'time' ? Math.max(0, deadline(job) - Date.now()) : 10
    timers.set(operation, setTimeout(advance, delay, operation))
    return job
  }

  function submit(body) {
    const request = readSubmission(body)
    return schedule(db.transaction(() => {
      const prior = find(request.operation)
      if (prior) {
        check(prior.kind === request.kind && isDeepStrictEqual(prior.input, request.input), 'OPERATION_CONFLICT')
        return prior
      }
      return step({ ...request, createdAt: Date.now(), progress: 0, result: null, error: null }, 'submit')
    }))
  }

  function cancel(body) {
    return schedule(db.transaction(() => {
      const job = status(body)
      if (job.status !== 'running') return job
      const elapsed = job.kind === 'time' && Date.now() >= deadline(job)
      return step(job, elapsed ? 'advance' : 'cancel')
    }))
  }

  function list(body = {}) {
    fields(body, [])
    const rows = db.sqlQuery('SELECT state FROM professional_jobs ORDER BY rowid DESC')
    return { jobs: rows.map(row => current(JSON.parse(row.state))) }
  }

  function close() {
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    kernels.dispose()
  }

  for (const row of db.sqlQuery("SELECT state FROM professional_jobs WHERE status = 'running'")) {
    const job = JSON.parse(row.state)
    if (job.kind === 'time' && Date.now() >= deadline(job)) advance(job.operation)
    else schedule(job)
  }
  return {
    submit, status, list, cancel, close,
    reopen: input => actions.reopen(status(input)),
    exportSvg: input => actions.exportSvg(status(input)),
  }
}

// This lifetime belongs to the host. A view can unsubscribe without stopping any work.
export function openProfessional({ directory }) {
  check(typeof directory === 'string' && directory.trim())
  const kernels = createEngineKernels({
    workspaceRoot: join(directory, 'professional'), dbPath: join(directory, 'professional.sqlite'),
  })
  try {
    return openQueue(kernels)
  } catch (error) {
    kernels.dispose()
    throw error
  }
}
