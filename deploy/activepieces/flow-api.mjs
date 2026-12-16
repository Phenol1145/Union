import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'

// Activepieces CE 0.95.0 user session, following its benchmark/setup.ts.
// Keep credentials in memory and never include response payloads in diagnostics.
function client(baseUrl, token) {
  const url = new URL(baseUrl)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password) {
    throw new Error('The sample requires a local Activepieces instance on 127.0.0.1')
  }
  return async (path, body, expected) => {
    const headers = { Accept: 'application/json' }
    if (token) headers.Authorization = 'Bearer ' + token
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const response = await fetch(url.origin + '/api/v1' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers, body: JSON.stringify(body), redirect: 'error',
      signal: AbortSignal.timeout(120_000),
    })
    if (expected === undefined ? !response.ok : response.status !== expected) {
      await response.body?.cancel()
      const error = new Error('Activepieces ' + path.split('?')[0] + ' returned HTTP ' + response.status)
      error.status = response.status
      throw error
    }
    if (response.status === 204) return null
    return response.json().catch(() => { throw new Error('Invalid JSON from Activepieces') })
  }
}

async function poll(label, read, seconds = 90) {
  const deadline = Date.now() + seconds * 1000
  do {
    const result = await read()
    if (result) return result
    await sleep(1000)
  } while (Date.now() < deadline)
  throw new Error('Timed out waiting for ' + label)
}

async function session(baseUrl, email, password, register) {
  const api = client(baseUrl)
  await poll('Activepieces startup', async () => {
    try {
      await api('/flags')
      return true
    } catch (error) {
      if (error.status && error.status < 500) throw error
      return false
    }
  }, 180)
  const user = register
    ? await api('/authentication/sign-up', {
        email, password, firstName: 'Union', lastName: 'Sample', trackEvents: false, newsLetter: false,
      })
    : await api('/authentication/sign-in', { email, password })
  if (!user?.token || !user.projectId) throw new Error('Local user session has no project')
  return { api: client(baseUrl, user.token), projectId: user.projectId }
}

async function checkVersions(api, trigger) {
  const steps = [trigger, trigger.nextAction, trigger.nextAction.nextAction]
  const names = [...new Set(steps.map(step => step.settings.pieceName))]
  await poll('HTTP and Webhook pieces', async () => {
    const entries = await api('/pieces')
    const versions = new Map(entries.map(({ name, version }) => [name, version]))
    return names.every(name => versions.get(name)) && versions
  }, 600)
  for (const name of names) {
    const version = steps.find(step => step.settings.pieceName === name).settings.pieceVersion
    const path = '/pieces/' + encodeURIComponent(name) + '?version=' + encodeURIComponent(version)
    const piece = await poll(name + ' metadata', () => api(path).catch(error => {
      if (error.status !== 404) throw error
      return false
    }))
    for (const { settings } of steps.filter(step => step.settings.pieceName === name)) {
      const operation = settings.triggerName
        ? piece.triggers?.[settings.triggerName]
        : piece.actions?.[settings.actionName]
      if (!operation || piece.version !== version) throw new Error('Incompatible piece ' + name + '@' + version)
      if (settings.pieceVersion !== version) throw new Error('Inconsistent piece version: ' + name)
    }
  }
}

export async function provision(baseUrl, email, password) {
  const { api, projectId } = await session(baseUrl, email, password, true)
  // Schema 17 deliberately uses bare references. The importer adds .output in schema 22.
  const template = JSON.parse(await readFile(new URL('./flow.json', import.meta.url), 'utf8'))
  await checkVersions(api, template.trigger)
  const { id } = await api('/flows', { projectId, displayName: template.displayName })
  if (!id) throw new Error('Activepieces returned no flow ID')
  const path = '/flows/' + encodeURIComponent(id)
  await api(path, { type: 'IMPORT_FLOW', request: template })
  await api(path, { type: 'LOCK_AND_PUBLISH', request: {} })
  if ((await api(path)).status !== 'ENABLED') {
    await api(path, { type: 'CHANGE_STATUS', request: { status: 'ENABLED' } })
  }
  await poll('flow activation', async () => (await api(path)).status === 'ENABLED')
  return id
}

export async function verify(baseUrl, email, password, flowId, previousId) {
  const { api, projectId } = await session(baseUrl, email, password, false)
  const getRun = id => api('/flow-runs/' + encodeURIComponent(id))
  const query = new URLSearchParams({ projectId, flowId, limit: '20' })
  const listRuns = async () => (await api('/flow-runs?' + query)).data
  if (previousId) {
    const previous = await getRun(previousId)
    if (previous.id !== previousId || previous.flowId !== flowId || previous.status !== 'SUCCEEDED') {
      throw new Error('The previous successful run did not survive restart')
    }
  }

  // Webhook requests must never inherit the administrative session.
  const webhook = client(baseUrl)
  const path = '/webhooks/' + encodeURIComponent(flowId) + '/sync'
  async function exercise(identifier, expectedStatus) {
    const before = new Set((await listRuns()).map(run => run.id))
    const success = expectedStatus === 'SUCCEEDED'
    const body = await webhook(path, { identifier }, success ? 200 : 500)
    if (success && !isDeepStrictEqual(body, { identifier, title: 'Union sample' })) {
      throw new Error('Unexpected issue returned by the sample flow')
    }
    return poll('a new ' + expectedStatus + ' run', async () => {
      const match = (await listRuns()).find(run => run.flowId === flowId && !before.has(run.id))
      if (!match || ['QUEUED', 'RUNNING'].includes(match.status)) return false
      const run = await getRun(match.id)
      if (run.status !== expectedStatus) throw new Error('Unexpected run status ' + run.status)
      if (!success && (run.failedStep?.name !== 'step_1' ||
          !/\b403\b/.test(run.failedStep.message) || !run.failedStep.message.includes('WRONG_TARGET'))) {
        throw new Error('Expected the adapter to reject this target with HTTP 403')
      }
      return run.id
    })
  }
  const successId = await exercise('FLOW-1', 'SUCCEEDED')
  await exercise('OTHER-1', 'FAILED')
  return successId
}
