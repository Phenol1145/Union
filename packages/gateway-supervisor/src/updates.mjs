import { setTimeout as wait } from 'node:timers/promises'
import { EngineProcess } from './process.mjs'
import { failure } from './ipc.mjs'

// A deployment-supplied resolver maps verified slots to trusted entry points.
// Neither package metadata nor an incoming RPC can supply executable paths.
export function updateHooks({ resolveSlots, select, gateway, start, stop, refresh, onCrash, staged }) {
  const transactions = new WeakMap()

  function transaction(context) {
    const tx = transactions.get(context.plan)
    if (!tx) throw failure('CONFLICT', 'plan')
    return tx
  }

  async function prepare(context) {
    const targets = (await resolveSlots(context)).map(select)
    if (transactions.has(context.plan) || !targets.length ||
        new Set(targets.map(t => t.row)).size !== targets.length) throw failure('CONFLICT', 'targets')
    const tx = { targets, phase: 'draining' }
    transactions.set(context.plan, tx)
    for (const { row } of targets) {
      row.updating = true
      if (row.worker) row.worker.paused = true
    }
    // Let accepted work finish. On a busy timeout rollback merely unpauses the old process.
    const deadline = Date.now() + Math.min(...targets.map(t => t.previous.stopTimeoutMs))
    while (targets.some(({ row }) => row.worker?.calls.size)) {
      if (Date.now() >= deadline) throw failure('TIMEOUT', 'drain')
      await wait(10)
    }
    for (const { row } of targets) {
      const result = await stop(row.id, true)
      if (result.forced) throw failure('TIMEOUT', 'shutdown')
    }
    tx.phase = 'drained'
    return { drained: true }
  }

  async function probe(context) {
    const tx = transaction(context)
    if (tx.phase !== 'drained') throw failure('CONFLICT', 'prepare')
    tx.phase = 'probing'
    for (const target of tx.targets) {
      const candidate = new EngineProcess(target.next, () => onCrash(target.row, candidate))
      staged.add(candidate)
      target.candidate = candidate
      await candidate.boot()
    }
    const ready = tx.targets.every(t => t.candidate.ready)
    const capabilities = tx.targets.every(t => Object.entries(t.candidate.capabilities).every(
      ([name, c]) => c.available || t.next.optionalCapabilities.includes(name)))
    if (ready && capabilities) tx.phase = 'healthy'
    return { ready, capabilities }
  }

  async function activate(context) {
    const tx = transaction(context)
    if (tx.phase !== 'healthy') throw failure('CONFLICT', 'probe')
    for (const { candidate } of tx.targets) candidate.register(gateway)
    for (const { row, next, candidate } of tx.targets) {
      staged.delete(candidate)
      row.spec = next
      row.worker = candidate
      row.updating = false
      row.restarts = 0
      refresh(row)
    }
    tx.phase = 'switched'
  }

  async function stopCandidate(context) {
    const tx = transactions.get(context.plan)
    if (!tx || tx.phase === 'released') return
    for (const { candidate } of tx.targets) {
      if (candidate?.alive) await candidate.stop()
      staged.delete(candidate)
    }
    tx.phase = 'released'
  }

  async function rollback(context) {
    const tx = transactions.get(context.plan)
    if (!tx) return
    await stopCandidate(context)
    const restore = []
    for (const { row, previous, original, running } of tx.targets) {
      row.spec = previous
      row.updating = false
      row.worker = original
      if (original?.alive) original.paused = false
      else if (running) restore.push(start(row.id))
      else row.status = 'stopped'
    }
    await Promise.all(restore)
    transactions.delete(context.plan)
  }

  return { prepare, probe, switch: activate, stopCandidate, rollback }
}
