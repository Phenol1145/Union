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
  PLATFORM_MATRIX_SCHEMA_VERSION,
  SUPPORTED_PLATFORM_IDS,
  PLATFORM_TARGETS,
  PLATFORM_ENVIRONMENT_PROFILES,
  CI_CAPABILITY_MATRIX,
  PlatformContractError,
  isSupportedPlatformId,
  isSupportedEnvironmentId,
  getPlatformTarget,
  getEnvironmentProfile,
  validatePlatformTarget,
  validateRuntimeProvenance,
  validatePlatformPath,
  validatePermissionAssertion,
  classifyCiCapability,
  assertCiResultSemantics,
  buildCiGroupsPlatformMatrix,
  type SupportedPlatformId,
  type PlatformEnvironmentId,
  type DisplayMode,
  type CiApplicabilityStatus,
  type CiCheckOutcome,
  type PlatformContractErrorCode,
  type PlatformEnvironmentProfile,
  type CiGroupsPlatformMatrix,
  ONBOARDING_SCHEMA_VERSION,
  ONBOARDING_SURFACES,
  ONBOARDING_JOURNEYS,
  ONBOARDING_COMBINATIONS,
  ONBOARDING_STATES,
  ONBOARDING_ERROR_CODES,
  ONBOARDING_SCREENS,
  OnboardingContractError,
  validateInstallPath,
  buildOnboardingPlan,
  validateOnboardingPlanConfirmation,
  createOnboardingSession,
  transitionOnboardingState,
  createOnboardingCheckpoint,
  validateOnboardingCheckpoint,
  resolveOnboardingResume,
  type OnboardingSurface,
  type OnboardingJourney,
  type OnboardingCombination,
  type OnboardingState,
  type OnboardingErrorCode,
  type OnboardingPlan,
  type OnboardingPlanConfirmation,
  type OnboardingSession,
  type OnboardingCheckpoint,
  type ResumePlanOutcome,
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

// Multi-platform matrix public types (#141)
const platformSchemaVer: 1 = PLATFORM_MATRIX_SCHEMA_VERSION
const platformId: SupportedPlatformId = SUPPORTED_PLATFORM_IDS[0]
const envId: PlatformEnvironmentId = 'linux-x64:headless'
const envProfile: PlatformEnvironmentProfile = getEnvironmentProfile(envId)
const displayMode: DisplayMode = envProfile.displayMode
const targetSummary = getPlatformTarget(platformId)
const validatedTarget = validatePlatformTarget({ os: 'linux', arch: 'x64', displayMode: 'headless', nodeMajor: 24 })
const provenance = validateRuntimeProvenance({
  platformId: 'macos-arm64',
  executableFormat: 'Mach-O-arm64',
  binaryArch: 'arm64',
  nodeVersion: '24.14.1',
  distributionMode: 'portable-bundled-node24',
  sha256: 'a'.repeat(64),
  signatureVerified: true,
  nodeLicensePresent: true,
})
const safeRelPath: string = validatePlatformPath('windows-x64', 'bin/entry.mjs')
const permCheck = validatePermissionAssertion('macos-arm64', { kind: 'posix-mode', mode: 0o600, role: 'private-file' })
const capRule = classifyCiCapability(CI_CAPABILITY_MATRIX[0].id, envId)
const capStatus: CiApplicabilityStatus = capRule.status
const ciRecord = assertCiResultSemantics({ capabilityId: 'platform-contracts', environmentId: envId, status: 'passed', passed: true })
const ciOutcome: CiCheckOutcome = ciRecord.status
const ciMatrix: CiGroupsPlatformMatrix = buildCiGroupsPlatformMatrix()
const platErr = new PlatformContractError('UNSUPPORTED_PLATFORM', 'target', 'unsupported')
const platErrCode: PlatformContractErrorCode = platErr.code
const isPlat = isSupportedPlatformId(platformId)
const isEnv = isSupportedEnvironmentId(envId)
const targetsCount: number = Object.keys(PLATFORM_TARGETS).length + Object.keys(PLATFORM_ENVIRONMENT_PROFILES).length
// @ts-expect-error SupportedPlatformId rejects unsupported linux-arm64.
const badPlatform: SupportedPlatformId = 'linux-arm64'
// @ts-expect-error PlatformContractErrorCode rejects arbitrary error codes.
const badPlatErr: PlatformContractErrorCode = 'NOT_A_PLATFORM_ERROR'

// Onboarding contract public types (#138)
const onboardingSchemaVer: 1 = ONBOARDING_SCHEMA_VERSION
const onboardingSurface: OnboardingSurface = ONBOARDING_SURFACES[0]
const onboardingJourney: OnboardingJourney = ONBOARDING_JOURNEYS[0]
const onboardingCombo: OnboardingCombination = ONBOARDING_COMBINATIONS[0]
const onboardingState: OnboardingState = ONBOARDING_STATES[0]
const onboardingErrCode: OnboardingErrorCode = ONBOARDING_ERROR_CODES[0]
const onboardingScreenCount: number = ONBOARDING_SCREENS.length
const validatedPath = validateInstallPath('~/.union/console')
const onboardingPlan: OnboardingPlan = buildOnboardingPlan({
  planId: 'plan-pt-1',
  surface: onboardingSurface,
  journey: onboardingJourney,
  detection: {
    platformId: 'macos-arm64',
    displayMode: 'desktop',
    nodeMajor: 24,
    runtimeVerified: true,
    browserAvailable: true,
    availableDiskBytes: 2_000_000_000,
    networkAvailable: true,
    proxyHealthy: true,
    offlineCatalogAvailable: true,
    existingGatewayRunning: false,
    installedComponentIds: [],
    existingWorkspaceCount: 0,
    interruptedCheckpointPresent: false,
  },
  selection: {
    combination: onboardingCombo,
    profile: 'knowledge',
    selectedEngineIds: ['unidataengine'],
    includeManagementUi: false,
    includeWorkbench: false,
    selectedFrontendIds: [],
    skippedComponentIds: [],
  },
  installPath: validatedPath.path,
})
const onboardingConf: OnboardingPlanConfirmation = {
  planId: onboardingPlan.planId,
  planDigest: onboardingPlan.planDigest,
  instanceId: onboardingPlan.instanceId,
  surface: onboardingSurface,
  confirmed: true,
  acceptedInstallPath: onboardingPlan.installPath,
  acceptedPermissions: onboardingPlan.requiredPermissions,
}
const validConf = validateOnboardingPlanConfirmation(onboardingPlan, onboardingConf)
let onboardingSession: OnboardingSession = createOnboardingSession({
  sessionId: 'sess-pt-1',
  surface: onboardingSurface,
  journey: onboardingJourney,
})
onboardingSession = transitionOnboardingState(onboardingSession, 'start')
const onboardingCp: OnboardingCheckpoint = createOnboardingCheckpoint({ ...onboardingSession, plan: onboardingPlan })
const checkedCp = validateOnboardingCheckpoint(onboardingCp)
const resumeOutcome: ResumePlanOutcome = resolveOnboardingResume(checkedCp)
const onboardingErr = new OnboardingContractError(onboardingErrCode, 'plan', 'err')
// @ts-expect-error OnboardingCombination rejects invalid combination names.
const badCombo: OnboardingCombination = 'cli-plus-vscode'
// @ts-expect-error OnboardingState rejects undeclared states.
const badOnboardingState: OnboardingState = 'unknown-step'

void [
  query, limit, first, reservedCmd, errCode, actionSpec, bins, negotiatedVersion, isoAllowed, reqAction, confirmedPlanId, statusMode,
  platformSchemaVer, displayMode, targetSummary, validatedTarget, provenance, safeRelPath, permCheck, capStatus, ciOutcome, ciMatrix,
  platErrCode, isPlat, isEnv, targetsCount,
  onboardingSchemaVer, onboardingState, onboardingScreenCount, validConf, resumeOutcome, onboardingErr,
]

