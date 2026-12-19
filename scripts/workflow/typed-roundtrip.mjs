// Host-side adapter. Only the short-lived job and its acknowledgement cross the orchestration boundary.
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual as equal } from 'node:util'
import { GatewayRemoteClient } from '../../packages/gateway-client/dist/index.js'
import { UniGatewayClient } from '../../packages/uniengine/dist/gateway/index.js'
import { ingestSelection, selectNode } from '../../packages/uniengine/dist/gateway/typedProduction.js'
export { nodeGrant, selectNode } from '../../packages/uniengine/dist/gateway/typedProduction.js'

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const digest = /^[0-9a-f]{64}$/
const valid = (pattern, value) => typeof value === 'string' && pattern.test(value)
const losses = Object.freeze([
  { field: '布局与主题', reason: '任务标题仅支持纯文本', replacement: '保留节点正文' },
  { field: '其他节点和批注', reason: '超出选区', replacement: '只在原导图中保留' },
  { field: '来源链接与原有授权', reason: '制品不能授予写入权限', replacement: '保留输入摘要，按目标项目重新授权' },
].map(Object.freeze))
const mapping = 'um.node.text → manager.issue.title@1'
const local = (body, run) => run(body)

function check(ok, code = 'INVALID_RESULT') {
  if (!ok) throw Object.assign(new Error(code), { code })
}

function connect(gatewayUrl, gatewayToken, gateway) {
  check(valid(/^[!-~]{24,256}$/, gatewayToken), 'INVALID_GATEWAY')
  if (gateway !== undefined) {
    check(typeof gateway?.handle === 'function' && gatewayUrl === undefined, 'INVALID_GATEWAY')
    return UniGatewayClient.direct(gateway, { token: gatewayToken, client: 'typed-roundtrip' })
  }
  let url
  try { url = new URL(gatewayUrl) } catch { check(false, 'INVALID_GATEWAY') }
  check(!url.username && !url.password &&
    !url.search && !url.hash && url.pathname === '/' &&
    (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname))),
    'INVALID_GATEWAY')
  return new GatewayRemoteClient({
    serverUrl: url.origin, token: gatewayToken, client: 'typed-roundtrip', timeoutMs: 8000,
    fetchFn: (url, init) => fetch(url, {
      ...init, redirect: 'error', signal: AbortSignal.any([init.signal, AbortSignal.timeout(8000)]),
    }),
  })
}

// The worker can invoke only this job, never the generic gateway client or a different operation.
async function submit(dispatch, execute, failure) {
  const job = randomUUID()
  let attempt
  let open = true
  async function run(body) {
    check(open && equal(body, { job }), 'ACCESS_DENIED')
    attempt ??= Promise.resolve().then(execute)
    await attempt
    return { job, done: true }
  }
  try {
    const ack = await dispatch({ job }, run)
    check(attempt && equal(ack, { job, done: true }), failure)
    return await attempt
  } catch {
    if (attempt) await attempt // Preserve the gateway's own rejection, even if dispatch lost the response.
    check(false, failure)
  } finally {
    open = false
  }
}

/** Source selection and export stay inside the host, including during task retries. */
export async function ingest(source, scope, dispatch = local) {
  const generation = scope.generation
  const selection = structuredClone(source)
  const result = await submit(dispatch, () => {
    check(scope.generation === generation, 'ACCESS_REVOKED')
    return ingestSelection(selection, scope)
  }, 'UNAVAILABLE')
  check(scope.authorizeExport(result.snapshot.origin) === true &&
    generation === scope.generation && generation === scope.currentGeneration(), 'ACCESS_REVOKED')
  return result
}

/** Bind the target and permissions in the trusted host. The worker never supplies grants or RPC parameters. */
export function createRoundtrip({
  gatewayUrl, gatewayToken, gateway, projectId, projectKey, flowId, authorize, scope,
  dispatch = local,
}) {
  const client = connect(gatewayUrl, gatewayToken, gateway)
  check(valid(/^proj_[0-9A-HJKMNP-TV-Z]{26}$/, projectId) &&
    valid(/^[A-Z][A-Z0-9_]{0,15}$/, projectKey) && valid(/^[A-Za-z0-9_-]{1,64}$/, flowId), 'INVALID_TARGET')
  const target = Object.freeze({ projectId, projectKey, flowId })
  const identifier = new RegExp('^' + projectKey + '-[1-9][0-9]{0,14}$')
  const generation = scope.generation
  const previews = new WeakSet()
  function permit(method) {
    // #11 groups target and status with the create grant. issueGet has its own read grant.
    const action = method === 'issueGet' ? 'read' : 'create'
    try {
      if (Number.isSafeInteger(generation) && generation >= 0 && authorize(action, target, method) === true &&
          generation === scope.generation && scope.currentGeneration() === generation) return
    } catch { /* authorization unavailable */ }
    check(false, 'ACCESS_DENIED')
  }
  async function rpc(method, params) {
    permit(method)
    let result
    try {
      result = await client.call('manager', method, params)
    } catch (error) {
      if (error.code === 'CONFLICT' && ['OPERATION_CONFLICT', 'STALE_TARGET', 'OUTCOME_UNKNOWN'].includes(error.message)) {
        check(false, error.message)
      }
      check(false, method === 'workflowIssueCreate' ? 'OUTCOME_UNKNOWN' : 'GATEWAY_FAILURE')
    }
    permit(method)
    check(result?.projectId === projectId && result.projectKey === projectKey &&
      (method === 'issueGet' || result.flowId === flowId))
    return result
  }
  async function preview(input) {
    permit('issueGet')
    check(input && Object.keys(input).length === 4 &&
      ['format', 'raw', 'nodeId', 'operationId'].every(key => Object.hasOwn(input, key)), 'INVALID_INPUT')
    const { format, raw, nodeId, operationId } = input
    check(valid(uuid, operationId), 'INVALID_OPERATION')
    const snapshot = selectNode({ format, raw, nodeId }, scope)
    const title = snapshot.content.block.rows[0].cells[0].value
    check(title && title.length <= 200 && title === title.trim() && !/[\r\n\0\uD800-\uDFFF]/u.test(title), 'INVALID_TITLE')
    const inputVersion = createHash('sha256').update(JSON.stringify([mapping, snapshot])).digest('hex')
    const { targetVersion } = await rpc('workflowTarget', target)
    check(valid(digest, targetVersion))
    const plan = Object.freeze({
      ...target, operationId, targetVersion, inputVersion, mapping, origin: snapshot.origin,
      diff: Object.freeze({ intent: 'insert', title }), losses,
    })
    previews.add(plan)
    return plan
  }
  function verifyReceipt(row, operationId) {
    check(row.operationId === operationId && row.status === 'committed' &&
      valid(identifier, row.identifier) && valid(/^iss_[0-9A-HJKMNP-TV-Z]{26}$/, row.issueId) &&
      valid(digest, row.inputVersion) && valid(digest, row.targetVersion), 'OUTCOME_UNKNOWN')
  }
  async function reconcile(operationId) {
    check(valid(uuid, operationId), 'INVALID_OPERATION')
    const row = await rpc('workflowStatus', { ...target, operationId })
    check(row.operationId === operationId)
    if (['unknown', 'not_found', 'stale'].includes(row.status)) return { operationId, status: row.status }
    verifyReceipt(row, operationId)
    const item = await rpc('issueGet', { idOrIdentifier: row.identifier })
    check(item.id === row.issueId && item.identifier === row.identifier && typeof item.title === 'string', 'OUTCOME_UNKNOWN')
    return {
      ...target, operationId, status: row.status, issueId: row.issueId, identifier: row.identifier,
      inputVersion: row.inputVersion, targetVersion: row.targetVersion, title: item.title,
    }
  }
  function confirm(plan) {
    check(previews.delete(plan), 'ACCESS_DENIED')
    permit('workflowIssueCreate')
    const { operationId, targetVersion, inputVersion, diff: { title } } = plan
    const input = Object.freeze({ ...target, operationId, inputVersion, targetVersion, title })
    async function execute() {
      permit('issueGet')
      const result = await rpc('workflowIssueCreate', input)
      verifyReceipt(result, operationId)
      check(typeof result.replayed === 'boolean' && result.inputVersion === inputVersion && result.targetVersion === targetVersion)
      const receipt = await reconcile(operationId)
      check(equal(receipt, { ...input, status: 'committed', issueId: result.issueId, identifier: result.identifier }), 'OUTCOME_UNKNOWN')
      return { receipt, replayed: result.replayed }
    }
    async function deliver() {
      permit('workflowIssueCreate')
      permit('workflowStatus')
      permit('issueGet')
      const result = await submit(dispatch, execute, 'OUTCOME_UNKNOWN')
      // The worker may delay the acknowledgement after the gateway has already committed.
      permit('workflowStatus')
      permit('issueGet')
      return result
    }
    return Object.freeze({ ...target, operationId, targetVersion, inputVersion, deliver })
  }
  return { preview, confirm, cancel: plan => previews.delete(plan), reconcile }
}

export async function deliverTwice(op) {
  const first = await op.deliver()
  const second = await op.deliver()
  check(second.replayed && equal(first.receipt, second.receipt) &&
    ['operationId', 'inputVersion', 'targetVersion', 'projectId', 'projectKey', 'flowId']
      .every(key => second.receipt[key] === op[key]))
  return { newRecords: first.replayed ? 0 : 1, receipt: second.receipt }
}
