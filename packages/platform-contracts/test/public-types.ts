import {
  validateParams,
  validateResult,
  assertNoCliNameConflict,
  negotiateManagementApiVersion,
  validateChannelIsolation,
  validateManagementRequest,
  validateManagementStatusPayload,
  validatePlanConfirmation,
  MANAGEMENT_API_VERSION,
  MANAGEMENT_ACTIONS,
  RESERVED_DATA_ENGINE_COMMANDS,
  type OperationDefinition,
  type ReservedDataEngineCommand,
  type ManagementApiVersion,
  type ManagementErrorCode,
  type ManagementActionId,
  type ManagementActionSpec,
  type ManagementStatusPayload,
  type ManagementPlan,
  type ManagementPlanConfirmation,
  type CallerSurface,
  type GatewayChannel,
  type TokenKind,
  type ManagementScope,
} from '@uni/platform-contracts'

const read = {
  id: 'notes.read', ns: 'notes', method: 'read', contractVersion: '1.0.0', provider: 'notes',
  mode: 'sync', entries: ['vscode', 'mcp', 'workflow'], permissions: ['read'],
  input: { type: 'object', properties: { q: { type: 'string' }, limit: { type: 'integer' } }, required: ['q'] },
  output: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
} as const satisfies OperationDefinition

const call = validateParams(read, { q: 'hello' })
const query: string = call.q
const limit: number | undefined = call.limit
// @ts-expect-error An optional parameter is not guaranteed to be present.
const count: number = call.limit
// @ts-expect-error Undeclared properties are not available to adapters.
const host = call.host
const result = validateResult(read, [])
const first: string = result[0].text
// @ts-expect-error All three entry points get the same result type.
const wrong: number = result[0].text

// UniGateway CLI ownership & shared management API public types
const apiVer: ManagementApiVersion = MANAGEMENT_API_VERSION
const reservedCmd: ReservedDataEngineCommand = RESERVED_DATA_ENGINE_COMMANDS[0]
const errCode: ManagementErrorCode = 'LOCAL_CLI_ONLY'
const actionId: ManagementActionId = 'plan.confirm'
const actionSpec: ManagementActionSpec = MANAGEMENT_ACTIONS[actionId]
const surface: CallerSurface = 'browser-ui'
const channel: GatewayChannel = 'management-api'
const tokenKind: TokenKind = 'management-browser'
const scope: ManagementScope = 'management:read'
const bins: readonly string[] = assertNoCliNameConflict(['unigateway'])
const negotiated = negotiateManagementApiVersion(apiVer)
const negotiatedVersion: ManagementApiVersion = negotiated.negotiatedVersion
const isolation = validateChannelIsolation(channel, actionId, tokenKind)
const isoAllowed: true = isolation.allowed
const validatedReq = validateManagementRequest(
  { apiVersion: 1, instanceId: 'gw_1', action: 'status.read', callerSurface: surface, tokenKind, scopes: [scope] },
  { instanceId: 'gw_1' },
)
const reqAction: ManagementActionId = validatedReq.action
const samplePlan: ManagementPlan = {
  planId: 'plan-1',
  planDigest: 'a'.repeat(64),
  instanceId: 'gw_1',
  action: 'plan.confirm',
  expiresAt: 1_800_000_000_000,
}
const sampleConfirm: ManagementPlanConfirmation = {
  planId: 'plan-1',
  planDigest: 'a'.repeat(64),
  instanceId: 'gw_1',
  action: 'plan.confirm',
}
const confirmed = validatePlanConfirmation(samplePlan, sampleConfirm, 1_799_000_000_000)
const confirmedPlanId: string = confirmed.planId
const status: ManagementStatusPayload = validateManagementStatusPayload({
  status: 'ready',
  instanceId: 'gw_1',
  pid: 1234,
  stateRoot: '/tmp/union',
  apiVersion: 1,
  supportedApiVersions: [1],
  capabilities: { packages: { available: true } },
  engines: [],
  uiAttached: false,
  mode: 'headless',
})
const statusMode: 'headless' | 'with-ui' = status.mode
// @ts-expect-error Reserved data-engine commands do not include unigateway.
const badReserved: ReservedDataEngineCommand = 'unigateway'
// @ts-expect-error ManagementErrorCode rejects arbitrary strings.
const badErrCode: ManagementErrorCode = 'UNKNOWN_ERROR'
void [query, limit, first, reservedCmd, errCode, actionSpec, bins, negotiatedVersion, isoAllowed, reqAction, confirmedPlanId, statusMode]

