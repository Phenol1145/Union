// This is an explicitly selected local test entry. No startup options are read from RPCs.
import { DatabaseSync } from 'node:sqlite'
import { access, constants } from 'node:fs/promises'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'

export async function createPlugins({ approved, options }) {
  if (options.hang) await new Promise(() => {})
  if (options.port) {
    const server = createServer().listen(options.port, '127.0.0.1')
    await once(server, 'listening')
  }
  if (options.crashAfter) setTimeout(() => process.exit(3), options.crashAfter)
  return approved.map(manifest => ({
    manifest,
    setup() {
      return async (operation, params, ctx) => {
        if (params.text === 'halt') return new Promise(() => {})
        if (params.text === 'slow') await wait(250)
        if (params.text === 'crash') process.exit(2)
        if (params.text === 'event') ctx.publish({ type: 'updated', taskId: ctx.taskId })
        if (params.text === 'delegate') {
          return ctx.call({ ns: 'demo', method: 'local', params: { text: 'delegated' } }, ['read'])
        }
        if (params.text === 'illegal') return ctx.call({}, ['local-admin'])
        if (params.text === 'receipt') return ctx.idempotencyKey
        if (params.text === 'pid') return String(process.pid)
        return [options.label, ctx.userId, ctx.workspaceId, ctx.traceId, params.text].join('/')
      }
    },
  }))
}

let probeCount = 0
export async function probe({ options }) {
  probeCount++
  if (options.failProbe === probeCount) throw Error("private diagnostic")
  if (options.freezeProbe === probeCount) await new Promise(() => {})
  const checks = { ...options.checks }
  if (options.database) {
    try {
      const db = new DatabaseSync(options.database, { readOnly: true })
      db.close()
      checks.library = true
    } catch { checks.library = false }
  }
  for (const name of ['lean', 'executor']) {
    if (!options[name]) continue
    try {
      await access(options[name], constants.X_OK)
      checks[name] = true
    } catch { checks[name] = false }
  }
  return checks
}
