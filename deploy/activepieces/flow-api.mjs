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
  const listed = await poll('HTTP and Webhook pieces', async () => {
    const entries = await api('/pieces')
    const versions = new Map(entries.map(({ name, version }) => [name, version]))
    return names.every(name => versions.get(name)) && versions
  }, 600)
  for (const name of names) {
    const version = steps.find(step => step.settings.pieceName === name).settings.pieceVersion
    console.log('Checking', name, version, '(catalog', listed.get(name) + ')')
    const path = '/pieces/' + encodeURIComponent(name) + '?version=' + encodeURIComponent(version)
    const piece = await poll(name + ' metadata', () => api(path).catch(error => {
      if (error.status !== 404) throw error
      if (listed.get(name) !== version) {
        throw new Error('Missing pinned ' + name + '@' + version + '. Catalog lists ' + listed.get(name) +
          '. Verify both actions and the template before changing the pin.')
      }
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
  return publish(api, projectId, template)
}

async function publish(api, projectId, template) {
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

// These flows exist only in the disposable stack, which opts into synthetic writes.
// Reuse the exact same webhook and response actions as the read-only fixture.
export async function verifyReplay(baseUrl, email, password, restartWorker) {
  const { api, projectId } = await session(baseUrl, email, password, false)
  const template = JSON.parse(await readFile(new URL('./flow.json', import.meta.url), 'utf8'))
  const webhook = client(baseUrl)
  async function action(name) {
    const copy = structuredClone(template)
    copy.displayName = 'Union replay check – ' + name
    copy.trigger.nextAction.displayName = name
    copy.trigger.nextAction.settings.input.url = 'http://adapter:8787/v1/issues/' + name
    const id = await publish(api, projectId, copy)
    return (body, code = 200) => webhook('/webhooks/' + encodeURIComponent(id) + '/sync', body, code)
  }
  const target = await action('target')
  const create = await action('create')
  const status = await action('status')
  const { targetVersion } = await target({})
  const operationId = crypto.randomUUID()
  const title = 'Synthetic retry'
  const command = { title, operationId, targetVersion, inputVersion: 'b'.repeat(64) }
  const expected = { identifier: 'FLOW-2', title }
  const first = await create(command)
  if (!isDeepStrictEqual(first, expected)) throw new Error('Unexpected workflow write result')
  const after = await target({})
  if (after.targetVersion === targetVersion) throw new Error('Expected sequence to advance')
  await restartWorker()
  // Wait for the local service to return before replaying the same delivery.
  await session(baseUrl, email, password, false)
  const receipt = await status({ operationId })
  if (receipt.status !== 'committed' || receipt.identifier !== expected.identifier || receipt.operationId !== operationId) {
    throw new Error('Cannot reconcile the original write')
  }
  const replay = await create(command)
  if (!isDeepStrictEqual(replay, expected)) throw new Error('Workflow replay changed the result')
  await create({ ...command, title: 'Different input' }, 500)
  await create({ ...command, operationId: crypto.randomUUID() }, 500)
  if (!isDeepStrictEqual(await target({}), after)) throw new Error('Replay or conflict modified the project')
}

// Use the verified public HTTP/Webhook pieces. Neither template embeds credentials
// nor accepts a user-supplied destination or RPC method.
export async function formsTemplate(direction) {
  if (!['ingest','produce'].includes(direction)) throw new Error('Unknown workflow')
  const template = JSON.parse(await readFile(new URL('./flow.json', import.meta.url), 'utf8'))
  template.displayName = direction === 'ingest' ? 'Union – Cell to independent map' : 'Union – Approved node to notes'
  const action = template.trigger.nextAction
  action.displayName = direction === 'ingest' ? 'Project the selected cell' : 'Commit the approved node'
  action.settings.input.url = 'http://adapter:8787/v1/forms/' + direction
  return template
}

export async function provisionForms(baseUrl, email, password, {issues = false} = {}) {
  const {api,projectId} = await session(baseUrl,email,password,true)
  const ingest = await formsTemplate('ingest')
  await checkVersions(api,ingest.trigger)
  const ids = {
    ingest:await publish(api,projectId,ingest),
    produce:await publish(api,projectId,await formsTemplate('produce')),
  }
  if (issues) {
    const template = JSON.parse(await readFile(new URL('./flow.json',import.meta.url),'utf8'))
    ids.read = await publish(api,projectId,template)
    template.displayName = 'Union – Run an approved issue submission'
    template.trigger.nextAction.displayName = 'Commit the approved issue'
    template.trigger.nextAction.settings.input.url = 'http://adapter:8787/v1/issues/create'
    ids.issue = await publish(api,projectId,template)
  }
  async function completed(direction,expected) {
    const flowId = ids[direction]
    const query = new URLSearchParams({projectId,flowId,limit:'20'})
    await poll('verified ' + direction + ' runs',async () => {
      const {data} = await api('/flow-runs?' + query)
      const success = data.filter(run => run.flowId === flowId && run.status === 'SUCCEEDED')
      if (success.length < expected) return false
      for (const {id} of success) {
        const run = await api('/flow-runs/' + encodeURIComponent(id))
        if (/光合作用|改写|隐藏备注|细胞呼吸|Independent note|UNSELECTED_SIBLING|PRIVATE_ANNOTATION|source\.sqlite/.test(JSON.stringify(run))) {
          throw new Error('Unexpected document data in a worker run')
        }
      }
      return true
    })
  }
  return {ids,completed}
}
