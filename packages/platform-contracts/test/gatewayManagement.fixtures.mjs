// Reusable positive & negative fixtures for UniGateway CLI & optional UI management contracts.
// Safe to import from both CLI integration suites and browser/UI contract suites.

export const SAMPLE_INSTANCE_ID = 'gw_console_127_0_0_1_48120_1001'
export const OTHER_INSTANCE_ID = 'gw_console_127_0_0_1_48199_2002'
export const SAMPLE_PLAN_ID = 'plan_2026_12_22_001'
export const SAMPLE_PLAN_DIGEST =
  '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'
export const MISMATCHED_PLAN_DIGEST =
  '4b227777d4dd1fc61c6f884f48641d02b4d121d3fd328cb08b5531fcacdabf8a'
export const SAMPLE_NOW_MS = 1_797_936_000_000
export const SAMPLE_EXPIRES_AT_MS = SAMPLE_NOW_MS + 120_000
export const EXPIRED_AT_MS = SAMPLE_NOW_MS - 1_000

// Synthetic credential marker used only to prove error paths never leak secrets.
export const SYNTHETIC_SECRET_MARKER = 'tok_secret_never_leak_8f2c9a1e'

export const validHeadlessStatus = Object.freeze({
  status: 'ready',
  instanceId: SAMPLE_INSTANCE_ID,
  pid: 41234,
  stateRoot: '/var/lib/union/console',
  apiVersion: 1,
  supportedApiVersions: [1],
  capabilities: {
    packages: { available: true },
    supervisor: { available: true },
    lean: { available: false, reason: 'TOOLCHAIN_MISSING', recovery: '安装 Lean 4.36.0' },
  },
  engines: [
    {
      id: 'unidataengine',
      status: 'ready',
      alive: true,
      ready: true,
      version: '2.0.0',
      pending: 0,
      restarts: 0,
      autoStart: true,
      capabilities: {
        library: { available: true },
        lean: { available: false, recovery: '可选配置 Lean' },
      },
    },
  ],
  uiAttached: false,
  mode: 'headless',
})

export const validWithUiStatus = Object.freeze({
  ...validHeadlessStatus,
  uiAttached: true,
  mode: 'with-ui',
})

export const validPlan = Object.freeze({
  planId: SAMPLE_PLAN_ID,
  planDigest: SAMPLE_PLAN_DIGEST,
  instanceId: SAMPLE_INSTANCE_ID,
  action: 'plan.confirm',
  createdAt: SAMPLE_NOW_MS - 5_000,
  expiresAt: SAMPLE_EXPIRES_AT_MS,
})

export const validConfirmation = Object.freeze({
  planId: SAMPLE_PLAN_ID,
  planDigest: SAMPLE_PLAN_DIGEST,
  instanceId: SAMPLE_INSTANCE_ID,
  action: 'plan.confirm',
  confirmedAt: SAMPLE_NOW_MS,
  callerSurface: 'browser-ui',
})

export const validCliStatusRequest = Object.freeze({
  apiVersion: 1,
  instanceId: SAMPLE_INSTANCE_ID,
  action: 'status.read',
  callerSurface: 'cli',
  tokenKind: 'management-cli',
  scopes: ['management:read'],
  requestId: 'req-cli-status-1',
})

export const validBrowserStatusRequest = Object.freeze({
  apiVersion: 1,
  instanceId: SAMPLE_INSTANCE_ID,
  action: 'status.read',
  callerSurface: 'browser-ui',
  tokenKind: 'management-browser',
  scopes: ['management:read'],
  requestId: 'req-ui-status-1',
})

export const validBrowserPlanConfirmRequest = Object.freeze({
  apiVersion: 1,
  instanceId: SAMPLE_INSTANCE_ID,
  action: 'plan.confirm',
  callerSurface: 'browser-ui',
  tokenKind: 'management-browser',
  scopes: ['management:read', 'management:plan'],
  confirmation: validConfirmation,
  requestId: 'req-ui-confirm-1',
})

export const validCliLocalOnlyRequest = Object.freeze({
  apiVersion: 1,
  instanceId: SAMPLE_INSTANCE_ID,
  action: 'credentials.rotate',
  callerSurface: 'cli',
  tokenKind: 'management-cli',
  scopes: ['management:credentials'],
  requestId: 'req-cli-rotate-1',
})

export const validContext = Object.freeze({
  instanceId: SAMPLE_INSTANCE_ID,
  nowMs: SAMPLE_NOW_MS,
})

export const validPlanConfirmContext = Object.freeze({
  instanceId: SAMPLE_INSTANCE_ID,
  nowMs: SAMPLE_NOW_MS,
  plan: validPlan,
  usedPlanIds: [],
})

export const negativeRequestFixtures = Object.freeze({
  unknownApiVersion: Object.freeze({
    request: Object.freeze({ ...validCliStatusRequest, apiVersion: 99 }),
    context: validContext,
    expectedCode: 'UNSUPPORTED_API_VERSION',
    expectedPath: 'apiVersion',
  }),
  zeroApiVersion: Object.freeze({
    request: Object.freeze({ ...validCliStatusRequest, apiVersion: 0 }),
    context: validContext,
    expectedCode: 'UNSUPPORTED_API_VERSION',
    expectedPath: 'apiVersion',
  }),
  stringApiVersion: Object.freeze({
    request: Object.freeze({ ...validCliStatusRequest, apiVersion: '1' }),
    context: validContext,
    expectedCode: 'UNSUPPORTED_API_VERSION',
    expectedPath: 'apiVersion',
  }),
  wrongInstance: Object.freeze({
    request: Object.freeze({ ...validBrowserStatusRequest, instanceId: OTHER_INSTANCE_ID }),
    context: validContext,
    expectedCode: 'INSTANCE_MISMATCH',
    expectedPath: 'instanceId',
  }),
  missingTokenKind: Object.freeze({
    request: Object.freeze({
      apiVersion: 1,
      instanceId: SAMPLE_INSTANCE_ID,
      action: 'status.read',
      callerSurface: 'cli',
      scopes: ['management:read'],
    }),
    context: validContext,
    expectedCode: 'UNAUTHORIZED',
    expectedPath: 'tokenKind',
  }),
  businessTokenOnManagementApi: Object.freeze({
    request: Object.freeze({
      ...validCliStatusRequest,
      tokenKind: 'business-session',
    }),
    context: validContext,
    expectedCode: 'FORBIDDEN',
    expectedPath: 'tokenKind',
  }),
  browserClaimingCliToken: Object.freeze({
    request: Object.freeze({
      ...validBrowserStatusRequest,
      tokenKind: 'management-cli',
    }),
    context: validContext,
    expectedCode: 'FORBIDDEN',
    expectedPath: 'tokenKind',
  }),
  insufficientScope: Object.freeze({
    request: Object.freeze({
      ...validBrowserStatusRequest,
      action: 'plan.preview',
      scopes: ['management:read'],
    }),
    context: validContext,
    expectedCode: 'SCOPE_VIOLATION',
    expectedPath: 'scopes',
  }),
  scopeEscalationBeyondGrant: Object.freeze({
    request: Object.freeze({
      ...validCliStatusRequest,
      action: 'service.stop',
      scopes: ['management:service'],
    }),
    context: Object.freeze({
      instanceId: SAMPLE_INSTANCE_ID,
      grantedScopes: ['management:read'],
    }),
    expectedCode: 'SCOPE_VIOLATION',
    expectedPath: 'scopes[0]',
  }),
  browserCallingServiceStop: Object.freeze({
    request: Object.freeze({
      ...validBrowserStatusRequest,
      action: 'service.stop',
      scopes: ['management:service'],
    }),
    context: validContext,
    expectedCode: 'LOCAL_CLI_ONLY',
    expectedPath: 'action',
  }),
  browserCallingCredentialsRotate: Object.freeze({
    request: Object.freeze({
      ...validBrowserStatusRequest,
      action: 'credentials.rotate',
      scopes: ['management:credentials'],
    }),
    context: validContext,
    expectedCode: 'LOCAL_CLI_ONLY',
    expectedPath: 'action',
  }),
  browserCallingUiInstall: Object.freeze({
    request: Object.freeze({
      ...validBrowserStatusRequest,
      action: 'ui.install',
      scopes: ['management:ui'],
    }),
    context: validContext,
    expectedCode: 'LOCAL_CLI_ONLY',
    expectedPath: 'action',
  }),
  browserCallingRawPathImport: Object.freeze({
    request: Object.freeze({
      ...validBrowserStatusRequest,
      action: 'raw-path.import',
      scopes: ['management:recovery'],
    }),
    context: validContext,
    expectedCode: 'LOCAL_CLI_ONLY',
    expectedPath: 'action',
  }),
  unknownAction: Object.freeze({
    request: Object.freeze({
      ...validCliStatusRequest,
      action: 'system.dropEverything',
    }),
    context: validContext,
    expectedCode: 'NOT_FOUND',
    expectedPath: 'action',
  }),
  secretInInvalidRequestField: Object.freeze({
    request: Object.freeze({
      ...validCliStatusRequest,
      params: { secret: SYNTHETIC_SECRET_MARKER },
      unexpectedSecretField: SYNTHETIC_SECRET_MARKER,
    }),
    context: validContext,
    expectedCode: 'INVALID_REQUEST',
    expectedPath: 'unexpectedSecretField',
  }),
})

export const negativeChannelIsolationFixtures = Object.freeze({
  businessRpcWithManagementNamespace: Object.freeze({
    channel: 'business-rpc',
    actionOrMethod: 'management.status',
    tokenKind: 'business-session',
    expectedCode: 'BUSINESS_RPC_FORBIDDEN',
  }),
  businessRpcWithPackageManagement: Object.freeze({
    channel: 'business-rpc',
    actionOrMethod: 'packages.install',
    tokenKind: 'business-session',
    expectedCode: 'BUSINESS_RPC_FORBIDDEN',
  }),
  businessRpcWithCredentialManagement: Object.freeze({
    channel: 'business-rpc',
    actionOrMethod: 'credentials.rotate',
    tokenKind: 'business-session',
    expectedCode: 'BUSINESS_RPC_FORBIDDEN',
  }),
  businessRpcWithManagementAdminToken: Object.freeze({
    channel: 'business-rpc',
    actionOrMethod: 'search.local',
    tokenKind: 'management-admin',
    expectedCode: 'BUSINESS_RPC_FORBIDDEN',
  }),
  businessRpcWithManagementCliToken: Object.freeze({
    channel: 'business-rpc',
    actionOrMethod: 'vault.syncPointers',
    tokenKind: 'management-cli',
    expectedCode: 'BUSINESS_RPC_FORBIDDEN',
  }),
  businessRpcWithManagementBrowserToken: Object.freeze({
    channel: 'business-rpc',
    actionOrMethod: 'search.local',
    tokenKind: 'management-browser',
    expectedCode: 'BUSINESS_RPC_FORBIDDEN',
  }),
  managementApiWithBusinessToken: Object.freeze({
    channel: 'management-api',
    actionOrMethod: 'status.read',
    tokenKind: 'business-session',
    expectedCode: 'FORBIDDEN',
  }),
  managementApiBrowserLocalOnly: Object.freeze({
    channel: 'management-api',
    actionOrMethod: 'rollback.apply-offline-dir',
    tokenKind: 'management-browser',
    expectedCode: 'LOCAL_CLI_ONLY',
  }),
})

export const negativePlanConfirmationFixtures = Object.freeze({
  expiredPlan: Object.freeze({
    plan: Object.freeze({ ...validPlan, expiresAt: EXPIRED_AT_MS }),
    confirmation: validConfirmation,
    nowMs: SAMPLE_NOW_MS,
    usedPlanIds: [],
    expectedCode: 'PLAN_EXPIRED',
    expectedPath: 'plan.expiresAt',
  }),
  exactExpiryBoundary: Object.freeze({
    plan: Object.freeze({ ...validPlan, expiresAt: SAMPLE_NOW_MS }),
    confirmation: validConfirmation,
    nowMs: SAMPLE_NOW_MS,
    usedPlanIds: [],
    expectedCode: 'PLAN_EXPIRED',
    expectedPath: 'plan.expiresAt',
  }),
  mismatchedDigest: Object.freeze({
    plan: validPlan,
    confirmation: Object.freeze({ ...validConfirmation, planDigest: MISMATCHED_PLAN_DIGEST }),
    nowMs: SAMPLE_NOW_MS,
    usedPlanIds: [],
    expectedCode: 'PLAN_CONFLICT',
    expectedPath: 'confirmation.planDigest',
  }),
  mismatchedInstance: Object.freeze({
    plan: validPlan,
    confirmation: Object.freeze({ ...validConfirmation, instanceId: OTHER_INSTANCE_ID }),
    nowMs: SAMPLE_NOW_MS,
    usedPlanIds: [],
    expectedCode: 'PLAN_CONFLICT',
    expectedPath: 'confirmation.instanceId',
  }),
  mismatchedPlanId: Object.freeze({
    plan: validPlan,
    confirmation: Object.freeze({ ...validConfirmation, planId: 'plan_other_999' }),
    nowMs: SAMPLE_NOW_MS,
    usedPlanIds: [],
    expectedCode: 'PLAN_CONFLICT',
    expectedPath: 'confirmation.planId',
  }),
  replayedPlan: Object.freeze({
    plan: validPlan,
    confirmation: validConfirmation,
    nowMs: SAMPLE_NOW_MS,
    usedPlanIds: [SAMPLE_PLAN_ID],
    expectedCode: 'PLAN_CONFLICT',
    expectedPath: 'confirmation.planId',
  }),
  malformedDigestNotSha256: Object.freeze({
    plan: validPlan,
    confirmation: Object.freeze({ ...validConfirmation, planDigest: 'not-a-sha256-' + SYNTHETIC_SECRET_MARKER }),
    nowMs: SAMPLE_NOW_MS,
    usedPlanIds: [],
    expectedCode: 'PLAN_INVALID',
    expectedPath: 'confirmation.planDigest',
  }),
  missingPlanId: Object.freeze({
    plan: validPlan,
    confirmation: Object.freeze({
      planDigest: SAMPLE_PLAN_DIGEST,
      instanceId: SAMPLE_INSTANCE_ID,
      action: 'plan.confirm',
    }),
    nowMs: SAMPLE_NOW_MS,
    usedPlanIds: [],
    expectedCode: 'PLAN_INVALID',
    expectedPath: 'confirmation.planId',
  }),
})

export const reservedCliCollisionFixtures = Object.freeze([
  Object.freeze({ name: 'exact uni', input: ['unigateway', 'uni'], expectedPath: 'bin[1]' }),
  Object.freeze({ name: 'exact ue', input: ['ue'], expectedPath: 'bin[0]' }),
  Object.freeze({ name: 'exact unidataengine', input: ['unidataengine'], expectedPath: 'bin[0]' }),
  Object.freeze({ name: 'exact uniengine', input: ['unigateway-console', 'uniengine'], expectedPath: 'bin[1]' }),
  Object.freeze({ name: 'case-insensitive UNI', input: ['UNI'], expectedPath: 'bin[0]' }),
  Object.freeze({
    name: 'package.json bin map collision',
    input: { unigateway: 'bin/console.mjs', ue: 'bin/console.mjs' },
    expectedPath: 'bin.ue',
  }),
])
