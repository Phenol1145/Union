import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import * as contracts from '@uni/platform-contracts'
import {
  SYNTHETIC_SECRET_MARKER,
  SAMPLE_INSTANCE_ID,
  SAMPLE_NOW_MS,
  SAMPLE_PLAN_ID,
  validHeadlessStatus,
  validWithUiStatus,
  validPlan,
  validConfirmation,
  validCliStatusRequest,
  validBrowserStatusRequest,
  validBrowserPlanConfirmRequest,
  validCliLocalOnlyRequest,
  validContext,
  validPlanConfirmContext,
  negativeRequestFixtures,
  negativeChannelIsolationFixtures,
  negativePlanConfirmationFixtures,
  reservedCliCollisionFixtures,
} from './gatewayManagement.fixtures.mjs'

const {
  ContractError,
  ManagementContractError,
  RESERVED_DATA_ENGINE_COMMANDS,
  UNIGATEWAY_CLI_CANONICAL,
  CLI_EXECUTABLE_REGISTRY,
  GATEWAY_ENV_VARS,
  MANAGEMENT_API_VERSION,
  SUPPORTED_MANAGEMENT_API_VERSIONS,
  MANAGEMENT_ERROR_CODES,
  MANAGEMENT_SCOPES,
  MANAGEMENT_ACTIONS,
  BROWSER_ALLOWED_MANAGEMENT_ACTIONS,
  LOCAL_CLI_ONLY_MANAGEMENT_ACTIONS,
  assertNoCliNameConflict,
  negotiateManagementApiVersion,
  validateChannelIsolation,
  validateManagementRequest,
  validateManagementStatusPayload,
  validatePlanConfirmation,
} = contracts

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const readJson = rel => JSON.parse(readFileSync(join(repoRoot, rel), 'utf8'))
const readText = rel => readFileSync(join(repoRoot, rel), 'utf8')

function assertNoSecretLeaked(error) {
  const serialized = JSON.stringify(error)
  assert(!error.message.includes(SYNTHETIC_SECRET_MARKER), 'error.message must not leak secret')
  assert(!serialized.includes(SYNTHETIC_SECRET_MARKER), 'serialized error must not leak secret')
}

test('CLI ownership registry freezes reserved data-engine commands and detects all collisions', () => {
  assert.deepEqual([...RESERVED_DATA_ENGINE_COMMANDS], ['uni', 'ue', 'unidataengine', 'uniengine'])
  assert.equal(Object.isFrozen(RESERVED_DATA_ENGINE_COMMANDS), true)
  assert.equal(UNIGATEWAY_CLI_CANONICAL.primaryCommand, 'unigateway')
  assert.equal(UNIGATEWAY_CLI_CANONICAL.legacyManagementAlias, 'unigateway-console')
  assert.equal(UNIGATEWAY_CLI_CANONICAL.defaultManagementStateDir, '~/.union/console')
  assert.equal(UNIGATEWAY_CLI_CANONICAL.defaultDataEngineStateDir, '~/.union')

  assert.deepEqual(
    [...assertNoCliNameConflict(['unigateway', 'unigateway-console'])],
    ['unigateway', 'unigateway-console'],
  )
  assert.deepEqual(
    [...assertNoCliNameConflict({ unigateway: 'bin/unigateway.mjs' })],
    ['unigateway'],
  )

  for (const fixture of reservedCliCollisionFixtures) {
    assert.throws(
      () => assertNoCliNameConflict(fixture.input),
      error => {
        assert(error instanceof ContractError, `expected ContractError for ${fixture.name}`)
        assert.equal(error.code, 'CONFLICT')
        assert.equal(error.path, fixture.expectedPath)
        return true
      },
    )
  }

  // Rejects duplicate bin names and malformed inputs without echoing raw values.
  assert.throws(() => assertNoCliNameConflict(['unigateway', 'unigateway']), {
    code: 'CONFLICT',
    path: 'bin[1]',
  })
  assert.throws(() => assertNoCliNameConflict(['../' + SYNTHETIC_SECRET_MARKER]), error => {
    assert(error instanceof ContractError)
    assert.equal(error.code, 'INVALID_PARAMS')
    assertNoSecretLeaked(error)
    return true
  })
})

test('live repo consistency: package.json bins and package-release.mjs match frozen CLI ownership table', () => {
  const unigatewayPkg = readJson('packages/unigateway/package.json')
  const consolePkg = readJson('packages/gateway-console/package.json')
  const uniCliPkg = readJson('packages/uni-cli/package.json')
  const releaseScript = readText('scripts/platform/package-release.mjs')
  const unigatewayBinSrc = readText('packages/unigateway/bin/unigateway.mjs')
  const consoleBinSrc = readText('packages/gateway-console/bin/console.mjs')
  const uniRegistrySrc = readText('packages/uni-cli/src/registry.ts')
  const uniServerMgrSrc = readText('packages/uni-cli/src/serverManager.ts')

  const byId = new Map(CLI_EXECUTABLE_REGISTRY.map(entry => [entry.id, entry]))
  assert.equal(byId.size, CLI_EXECUTABLE_REGISTRY.length)

  const rpcEntry = byId.get('unigateway-standalone-rpc')
  const consoleEntry = byId.get('unigateway-console-cli')
  const releaseEntry = byId.get('unigateway-release-wrapper')
  const dataCliEntry = byId.get('unidataengine-control-cli')
  assert(rpcEntry && consoleEntry && releaseEntry && dataCliEntry)

  // Verify declared bins in each package.json match the registry 1:1.
  assert.equal(unigatewayPkg.name, rpcEntry.packageName)
  assert.deepEqual(Object.keys(unigatewayPkg.bin), [...rpcEntry.commands])
  assert.equal(unigatewayPkg.bin.unigateway, rpcEntry.binTarget)
  assert.doesNotThrow(() => assertNoCliNameConflict(unigatewayPkg.bin))

  assert.equal(consolePkg.name, consoleEntry.packageName)
  assert.deepEqual(Object.keys(consolePkg.bin), [...consoleEntry.commands])
  assert.equal(consolePkg.bin['unigateway-console'], consoleEntry.binTarget)
  assert.doesNotThrow(() => assertNoCliNameConflict(consolePkg.bin))

  assert.equal(uniCliPkg.name, dataCliEntry.packageName)
  assert.deepEqual(Object.keys(uniCliPkg.bin).sort(), [...dataCliEntry.commands].sort())
  assert.deepEqual(Object.keys(uniCliPkg.bin).sort(), [...RESERVED_DATA_ENGINE_COMMANDS].sort())
  assert.throws(() => assertNoCliNameConflict(uniCliPkg.bin), { code: 'CONFLICT' })

  // Verify portable release wrapper in package-release.mjs matches registry and has zero reserved-name collisions.
  assert(releaseScript.includes("put('unigateway',bootstrap,0o755)"))
  assert(releaseScript.includes("put('UniGateway.command'"))
  assert(releaseScript.includes("put('bin/console.mjs'"))
  assert(releaseScript.includes('UNI_GATEWAY_CONFIG'))
  assert.doesNotThrow(() => assertNoCliNameConflict(releaseEntry.commands))

  // Verify documented environment variables actually exist in real entrypoints.
  assert(unigatewayBinSrc.includes('UNI_STATE_DIR'))
  assert(consoleBinSrc.includes('UNI_CONSOLE_STATE_DIR'))
  assert(consoleBinSrc.includes('UNI_GATEWAY_CONFIG'))
  assert(uniRegistrySrc.includes('UNI_STATE_DIR'))
  assert(uniServerMgrSrc.includes('UNI_VAULTS_REGISTRY'))
  assert(uniServerMgrSrc.includes('UNI_MATERIALS_ROOT'))
  const envNames = new Set(GATEWAY_ENV_VARS.map(item => item.name))
  for (const required of [
    'UNI_STATE_DIR',
    'UNI_CONSOLE_STATE_DIR',
    'UNI_GATEWAY_CONFIG',
    'UNI_SERVER_URL',
    'UNI_VAULTS_REGISTRY',
    'UNI_MATERIALS_ROOT',
  ]) {
    assert(envNames.has(required), `missing documented env var ${required}`)
  }

  // Every UniGateway-owned entry must pass conflict checks and never touch active-server.json.
  for (const entry of CLI_EXECUTABLE_REGISTRY) {
    if (entry.owner === 'unigateway') {
      assert.doesNotThrow(() => assertNoCliNameConflict(entry.commands))
      assert.equal(entry.touchesActiveServerPointer, false)
    }
  }
})

test('management API version negotiation accepts supported v1 and rejects unknown versions cleanly', () => {
  assert.equal(MANAGEMENT_API_VERSION, 1)
  assert.deepEqual([...SUPPORTED_MANAGEMENT_API_VERSIONS], [1])

  const single = negotiateManagementApiVersion(1)
  assert.equal(single.negotiatedVersion, 1)
  assert.deepEqual([...single.supportedVersions], [1])
  assert.equal(Object.isFrozen(single), true)

  const multi = negotiateManagementApiVersion([1, 2])
  assert.equal(multi.negotiatedVersion, 1)
  assert.deepEqual([...multi.supportedVersions], [1])

  for (const bad of [0, -1, 2, 99, 1.5, NaN, '1', null, undefined, [], [2, 3], SYNTHETIC_SECRET_MARKER]) {
    assert.throws(
      () => negotiateManagementApiVersion(bad),
      error => {
        assert(error instanceof ContractError)
        assert(error instanceof ManagementContractError)
        assert.equal(error.code, 'UNSUPPORTED_API_VERSION')
        assert.equal(error.path, 'apiVersion')
        assert.deepEqual([...error.details.supportedVersions], [1])
        assertNoSecretLeaked(error)
        return true
      },
    )
  }
})

test('management error codes and action catalog enforce strict browser vs local-cli-only boundaries', () => {
  const expectedErrorCodes = [
    'UNSUPPORTED_API_VERSION',
    'INSTANCE_MISMATCH',
    'UNAUTHORIZED',
    'FORBIDDEN',
    'LOCAL_CLI_ONLY',
    'BUSINESS_RPC_FORBIDDEN',
    'SCOPE_VIOLATION',
    'PLAN_EXPIRED',
    'PLAN_INVALID',
    'PLAN_CONFLICT',
    'INVALID_REQUEST',
    'NOT_FOUND',
    'TIMEOUT',
    'INTERNAL',
  ]
  assert.deepEqual([...MANAGEMENT_ERROR_CODES], expectedErrorCodes)
  assert(MANAGEMENT_SCOPES.includes('management:read'))
  assert(MANAGEMENT_SCOPES.includes('management:plan'))

  const requiredBrowserAllowed = [
    'status.read',
    'capabilities.read',
    'health.read',
    'logs.read',
    'engines.status',
    'plan.preview',
    'plan.confirm',
    'packages.list',
    'grants.list',
  ]
  const requiredLocalCliOnly = [
    'service.bootstrap',
    'service.start',
    'service.stop',
    'service.repair',
    'credentials.rotate',
    'grants.issue',
    'grants.revoke-all',
    'ui.install',
    'ui.remove',
    'rollback.apply-offline-dir',
    'raw-path.import',
  ]

  for (const id of requiredBrowserAllowed) {
    const spec = MANAGEMENT_ACTIONS[id]
    assert(spec, `missing browser-allowed action ${id}`)
    assert.equal(spec.surface, 'cli-and-browser')
    assert.equal(spec.transport, 'management-api')
    assert(BROWSER_ALLOWED_MANAGEMENT_ACTIONS.includes(id))
    assert(!LOCAL_CLI_ONLY_MANAGEMENT_ACTIONS.includes(id))
  }
  assert.equal(MANAGEMENT_ACTIONS['plan.confirm'].requiresPlanConfirmation, true)

  for (const id of requiredLocalCliOnly) {
    const spec = MANAGEMENT_ACTIONS[id]
    assert(spec, `missing local-cli-only action ${id}`)
    assert.equal(spec.surface, 'local-cli-only')
    assert.equal(spec.transport, 'management-api')
    assert(LOCAL_CLI_ONLY_MANAGEMENT_ACTIONS.includes(id))
    assert(!BROWSER_ALLOWED_MANAGEMENT_ACTIONS.includes(id))
  }
})

test('validateChannelIsolation strictly separates business RPC and management API channels', () => {
  // Positive paths
  const biz = validateChannelIsolation('business-rpc', 'search.local', 'business-session')
  assert.equal(biz.allowed, true)
  assert.equal(biz.channel, 'business-rpc')

  const mgmtCli = validateChannelIsolation('management-api', 'credentials.rotate', 'management-cli')
  assert.equal(mgmtCli.allowed, true)
  assert.equal(mgmtCli.action.id, 'credentials.rotate')

  const mgmtBrowser = validateChannelIsolation('management-api', 'status.read', 'management-browser')
  assert.equal(mgmtBrowser.allowed, true)
  assert.equal(mgmtBrowser.action.id, 'status.read')

  // Negative fixtures
  for (const [name, fixture] of Object.entries(negativeChannelIsolationFixtures)) {
    assert.throws(
      () => validateChannelIsolation(fixture.channel, fixture.actionOrMethod, fixture.tokenKind),
      error => {
        assert(error instanceof ContractError, `expected ContractError for ${name}`)
        assert.equal(error.code, fixture.expectedCode, `mismatch for ${name}`)
        assertNoSecretLeaked(error)
        return true
      },
    )
  }

  // Every local-cli-only action must be rejected for browser tokens and every management action rejected on business RPC.
  for (const actionId of LOCAL_CLI_ONLY_MANAGEMENT_ACTIONS) {
    assert.throws(
      () => validateChannelIsolation('management-api', actionId, 'management-browser'),
      { code: 'LOCAL_CLI_ONLY' },
    )
  }
  for (const actionId of Object.keys(MANAGEMENT_ACTIONS)) {
    assert.throws(
      () => validateChannelIsolation('business-rpc', actionId, 'business-session'),
      { code: 'BUSINESS_RPC_FORBIDDEN' },
    )
  }
})

test('validateManagementRequest validates positive CLI and browser requests and rejects all negative fixtures', () => {
  const cliReq = validateManagementRequest(validCliStatusRequest, validContext)
  assert.equal(cliReq.apiVersion, 1)
  assert.equal(cliReq.instanceId, SAMPLE_INSTANCE_ID)
  assert.equal(cliReq.action, 'status.read')
  assert.equal(cliReq.callerSurface, 'cli')
  assert.equal(Object.isFrozen(cliReq), true)

  const uiReq = validateManagementRequest(validBrowserStatusRequest, validContext)
  assert.equal(uiReq.callerSurface, 'browser-ui')

  const localOnlyReq = validateManagementRequest(validCliLocalOnlyRequest, validContext)
  assert.equal(localOnlyReq.action, 'credentials.rotate')

  const confirmedReq = validateManagementRequest(validBrowserPlanConfirmRequest, validPlanConfirmContext)
  assert.equal(confirmedReq.action, 'plan.confirm')
  assert.equal(confirmedReq.confirmation?.planId, SAMPLE_PLAN_ID)

  for (const [name, fixture] of Object.entries(negativeRequestFixtures)) {
    assert.throws(
      () => validateManagementRequest(fixture.request, fixture.context),
      error => {
        assert(error instanceof ContractError, `expected ContractError for ${name}`)
        assert.equal(error.code, fixture.expectedCode, `wrong error code for ${name}`)
        assert.equal(error.path, fixture.expectedPath, `wrong error path for ${name}`)
        assertNoSecretLeaked(error)
        return true
      },
    )
  }

  // Prototype pollution and getters must be rejected without invoking getters.
  let invoked = false
  const withGetter = {
    ...validCliStatusRequest,
    get action() {
      invoked = true
      return 'status.read'
    },
  }
  const withParamGetter = {
    ...validCliStatusRequest,
    params: {
      get nested() {
        invoked = true
        return 'boom'
      },
    },
  }
  const inherited = Object.create(validCliStatusRequest)
  const polluted = JSON.parse(
    JSON.stringify(validCliStatusRequest).replace('}', ',"__proto__":{"admin":true}}'),
  )
  for (const bad of [withGetter, withParamGetter, inherited, polluted, null, []]) {
    assert.throws(() => validateManagementRequest(bad, validContext), { code: 'INVALID_REQUEST' })
  }
  assert.equal(invoked, false)

  // Missing confirmation on plan-requiring action fails with PLAN_INVALID.
  assert.throws(
    () =>
      validateManagementRequest(
        {
          ...validBrowserPlanConfirmRequest,
          confirmation: undefined,
        },
        validPlanConfirmContext,
      ),
    { code: 'PLAN_INVALID', path: 'confirmation' },
  )

  // Spoofing tokenKind against transport-authenticated context.tokenKind fails with FORBIDDEN.
  assert.throws(
    () =>
      validateManagementRequest(validCliStatusRequest, {
        ...validContext,
        tokenKind: 'management-browser',
      }),
    { code: 'FORBIDDEN', path: 'tokenKind' },
  )

  // CLI surface claiming management-browser token fails with FORBIDDEN.
  assert.throws(
    () =>
      validateManagementRequest(
        { ...validCliStatusRequest, tokenKind: 'management-browser' },
        validContext,
      ),
    { code: 'FORBIDDEN', path: 'tokenKind' },
  )

  // Omitted request scopes fall back to trusted context.grantedScopes and params snapshot is immutable.
  const mutableParams = { filter: ['unidataengine'] }
  const fromGranted = validateManagementRequest(
    {
      apiVersion: 1,
      instanceId: SAMPLE_INSTANCE_ID,
      action: 'status.read',
      callerSurface: 'cli',
      params: mutableParams,
    },
    {
      instanceId: SAMPLE_INSTANCE_ID,
      tokenKind: 'management-cli',
      grantedScopes: ['management:read'],
    },
  )
  mutableParams.filter.push('mutated')
  assert.deepEqual(fromGranted.params, { filter: ['unidataengine'] })
  assert.throws(() => {
    fromGranted.params.filter.push('nope')
  }, TypeError)
})

test('validatePlanConfirmation enforces digest, instance, action, expiry and single-use replay protection', () => {
  const ok = validatePlanConfirmation(validPlan, validConfirmation, SAMPLE_NOW_MS, new Set())
  assert.equal(ok.valid, true)
  assert.equal(ok.planId, SAMPLE_PLAN_ID)
  assert.equal(ok.instanceId, SAMPLE_INSTANCE_ID)
  assert.equal(ok.remainingMs, 120_000)
  assert.equal(Object.isFrozen(ok), true)

  // ISO-8601 UTC timestamp strings are accepted as valid plan expiry timestamps.
  const isoOk = validatePlanConfirmation(
    { ...validPlan, createdAt: '2026-12-22T09:59:55Z', expiresAt: '2026-12-22T10:02:00Z' },
    { ...validConfirmation, confirmedAt: '2026-12-22T10:00:00Z' },
    Date.parse('2026-12-22T10:00:00Z'),
  )
  assert.equal(isoOk.valid, true)
  assert.equal(isoOk.remainingMs, 120_000)

  for (const [name, fixture] of Object.entries(negativePlanConfirmationFixtures)) {
    assert.throws(
      () => validatePlanConfirmation(fixture.plan, fixture.confirmation, fixture.nowMs, fixture.usedPlanIds),
      error => {
        assert(error instanceof ContractError, `expected ContractError for ${name}`)
        assert.equal(error.code, fixture.expectedCode, `wrong error code for ${name}`)
        assert.equal(error.path, fixture.expectedPath, `wrong error path for ${name}`)
        assertNoSecretLeaked(error)
        return true
      },
    )
  }

  // Uppercase hex digest, inverted timestamps, and getter traps fail with PLAN_INVALID.
  assert.throws(
    () =>
      validatePlanConfirmation(
        validPlan,
        { ...validConfirmation, planDigest: validPlan.planDigest.toUpperCase() },
        SAMPLE_NOW_MS,
      ),
    { code: 'PLAN_INVALID', path: 'confirmation.planDigest' },
  )
  assert.throws(
    () =>
      validatePlanConfirmation(
        { ...validPlan, createdAt: validPlan.expiresAt + 1 },
        validConfirmation,
        SAMPLE_NOW_MS,
      ),
    { code: 'PLAN_INVALID', path: 'plan.createdAt' },
  )
  let getterCalled = false
  assert.throws(
    () =>
      validatePlanConfirmation(
        {
          ...validPlan,
          get planDigest() {
            getterCalled = true
            return validPlan.planDigest
          },
        },
        validConfirmation,
        SAMPLE_NOW_MS,
      ),
    { code: 'PLAN_INVALID', path: 'plan.planDigest' },
  )
  assert.equal(getterCalled, false)

  // Browser confirmation for a local-cli-only plan action is blocked with LOCAL_CLI_ONLY.
  assert.throws(
    () =>
      validatePlanConfirmation(
        { ...validPlan, action: 'ui.install' },
        { ...validConfirmation, action: 'ui.install', callerSurface: 'browser-ui' },
        SAMPLE_NOW_MS,
      ),
    { code: 'LOCAL_CLI_ONLY', path: 'confirmation.action' },
  )

  // Used plan IDs also accepted as options object.
  assert.throws(
    () =>
      validatePlanConfirmation(validPlan, validConfirmation, SAMPLE_NOW_MS, {
        usedPlanIds: new Set([SAMPLE_PLAN_ID]),
      }),
    { code: 'PLAN_CONFLICT', path: 'confirmation.planId' },
  )
})

test('validateManagementStatusPayload accepts headless and with-ui snapshots and rejects inconsistent state', () => {
  const headless = validateManagementStatusPayload(validHeadlessStatus)
  assert.equal(headless.mode, 'headless')
  assert.equal(headless.uiAttached, false)
  assert.equal(headless.apiVersion, 1)
  assert.equal(Object.isFrozen(headless), true)

  const withUi = validateManagementStatusPayload(validWithUiStatus)
  assert.equal(withUi.mode, 'with-ui')
  assert.equal(withUi.uiAttached, true)

  // Contradictory mode vs uiAttached must be rejected.
  assert.throws(
    () => validateManagementStatusPayload({ ...validHeadlessStatus, uiAttached: true }),
    { code: 'INVALID_REQUEST', path: 'uiAttached' },
  )
  assert.throws(
    () => validateManagementStatusPayload({ ...validWithUiStatus, uiAttached: false }),
    { code: 'INVALID_REQUEST', path: 'uiAttached' },
  )
  // Unsupported apiVersion inside status payload must fail with UNSUPPORTED_API_VERSION.
  assert.throws(
    () => validateManagementStatusPayload({ ...validHeadlessStatus, apiVersion: 2 }),
    { code: 'UNSUPPORTED_API_VERSION', path: 'apiVersion' },
  )
  // Malformed pid, unknown engine status, or missing apiVersion in supportedApiVersions fail with INVALID_REQUEST.
  assert.throws(
    () => validateManagementStatusPayload({ ...validHeadlessStatus, pid: 0 }),
    { code: 'INVALID_REQUEST', path: 'pid' },
  )
  assert.throws(
    () =>
      validateManagementStatusPayload({
        ...validHeadlessStatus,
        engines: [{ id: 'unidataengine', status: 'mystery', alive: false, ready: false }],
      }),
    { code: 'INVALID_REQUEST', path: 'engines[0].status' },
  )
  assert.throws(
    () => validateManagementStatusPayload({ ...validHeadlessStatus, supportedApiVersions: [2] }),
    { code: 'INVALID_REQUEST', path: 'supportedApiVersions' },
  )
})
