import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  ONBOARDING_SCHEMA_VERSION,
  ONBOARDING_SURFACES,
  ONBOARDING_JOURNEYS,
  ONBOARDING_COMBINATIONS,
  ONBOARDING_PROFILES,
  ONBOARDING_STATES,
  ONBOARDING_EVENTS,
  ONBOARDING_APPLY_STEPS,
  ONBOARDING_ERROR_CODES,
  ONBOARDING_ERROR_CATALOG,
  ONBOARDING_COMPONENTS,
  ONBOARDING_OPTIONAL_DEPENDENCIES,
  ONBOARDING_PROFILE_SPECS,
  ONBOARDING_TRANSITIONS,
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
} from '../dist/onboarding.js'

const NOW = 1_766_400_000_000
const DIGEST_A = 'a'.repeat(64)
const DIGEST_B = 'b'.repeat(64)
const SECRET_CANARY = 'tok_secret_never_leak_onboarding_canary'

function baseDetection(overrides = {}) {
  return {
    platformId: 'macos-arm64',
    displayMode: 'desktop',
    nodeMajor: 24,
    runtimeVerified: true,
    browserAvailable: true,
    availableDiskBytes: 2 * 1024 * 1024 * 1024,
    networkAvailable: true,
    proxyHealthy: true,
    offlineCatalogAvailable: true,
    offlineCatalogDigest: DIGEST_A,
    existingGatewayRunning: false,
    installedComponentIds: [],
    existingWorkspaceCount: 0,
    interruptedCheckpointPresent: false,
    optionalToolchainAvailable: { lean: false, 'docker-activepieces': false },
    ...overrides,
  }
}

function assertNoSecretLeak(error) {
  const serialized = JSON.stringify(error)
  assert(!error.message.includes(SECRET_CANARY), 'error.message must not leak canary')
  assert(!serialized.includes(SECRET_CANARY), 'serialized error must not leak canary')
}

test('onboarding constants, screen-by-screen inventory, and error catalog are frozen and complete', () => {
  assert.equal(ONBOARDING_SCHEMA_VERSION, 1)
  assert.deepEqual([...ONBOARDING_SURFACES], ['cli-wizard', 'gui-first-launch', 'unattended-script'])
  assert.deepEqual([...ONBOARDING_JOURNEYS], [
    'fresh-install',
    'add-component',
    'attach-existing',
    'remote-attach',
    'resume-recovery',
  ])
  assert.deepEqual([...ONBOARDING_COMBINATIONS], [
    'cli-only',
    'cli-plus-ui',
    'cli-plus-workbench',
    'cli-plus-ui-workbench',
    'skip-for-now',
  ])
  assert.equal(Object.isFrozen(ONBOARDING_COMPONENTS), true)
  assert.equal(Object.isFrozen(ONBOARDING_OPTIONAL_DEPENDENCIES), true)
  assert.equal(Object.isFrozen(ONBOARDING_PROFILE_SPECS), true)
  assert.equal(Object.isFrozen(ONBOARDING_TRANSITIONS), true)
  assert.equal(Object.isFrozen(ONBOARDING_SCREENS), true)
  assert.equal(Object.isFrozen(ONBOARDING_ERROR_CATALOG), true)

  // Every state has a corresponding screen specification with full required fields
  const screenStates = new Set(ONBOARDING_SCREENS.map(s => s.state))
  assert.equal(ONBOARDING_SCREENS.length, ONBOARDING_STATES.length)
  for (const state of ONBOARDING_STATES) {
    assert(screenStates.has(state), `missing screen spec for state ${state}`)
  }
  for (const screen of ONBOARDING_SCREENS) {
    assert(screen.detectedDisplay.length > 0)
    assert(screen.downloadsDisplay.length > 0)
    assert(screen.versionDisplay.length > 0)
    assert(screen.spaceDisplay.length > 0)
    assert(screen.installPathDisplay.length > 0)
    assert(screen.permissionsDisplay.length > 0)
    assert(screen.optionalDepsDisplay.length > 0)
    assert(screen.recoveryEntry.length > 0)
    assert(screen.backBehavior.length > 0)
    assert(screen.cancelBehavior.length > 0)
    assert(screen.reentryBehavior.length > 0)
    assert(screen.accessibility.role.length > 0)
    assert(screen.accessibility.nonColorCue.length > 0)
  }

  // Every error code is cataloged with actionable recovery and a11y alert
  for (const code of ONBOARDING_ERROR_CODES) {
    const spec = ONBOARDING_ERROR_CATALOG[code]
    assert(spec, `missing error catalog entry for ${code}`)
    assert.equal(spec.code, code)
    assert(spec.recoverySteps.length >= 1)
    assert(spec.a11yAlert.length > 0)
  }
})

test('shared plan model produces identical planDigest across CLI, GUI, and unattended surfaces and matches Node SHA-256', () => {
  const selection = {
    combination: 'cli-plus-ui-workbench',
    profile: 'research',
    selectedEngineIds: ['unidataengine', 'uniflowengine'],
    includeManagementUi: true,
    includeWorkbench: true,
    selectedFrontendIds: ['unistorage.cell-picker'],
    skippedComponentIds: ['unimap.node-editor'],
  }
  const common = {
    planId: 'plan-shared-001',
    journey: 'fresh-install',
    detection: baseDetection(),
    selection,
    installPath: '/tmp/union 测试目录/console-home',
  }

  const cliPlan = buildOnboardingPlan({ ...common, surface: 'cli-wizard' }, NOW)
  const guiPlan = buildOnboardingPlan({ ...common, surface: 'gui-first-launch' }, NOW)
  const scriptPlan = buildOnboardingPlan({ ...common, surface: 'unattended-script' }, NOW)

  assert.equal(cliPlan.planDigest, guiPlan.planDigest)
  assert.equal(guiPlan.planDigest, scriptPlan.planDigest)
  assert.match(cliPlan.planDigest, /^[0-9a-f]{64}$/)

  // Independently verify our pure-TS SHA-256 matches Node crypto SHA-256 on identical canonical JSON
  const expectedCanonical = JSON.stringify({
    schemaVersion: ONBOARDING_SCHEMA_VERSION,
    planId: cliPlan.planId,
    journey: cliPlan.journey,
    combination: cliPlan.combination,
    profile: cliPlan.profile,
    instanceId: cliPlan.instanceId,
    installPath: cliPlan.installPath,
    platformId: cliPlan.platformId,
    items: cliPlan.items,
    requiredPermissions: cliPlan.requiredPermissions,
    totalDownloadBytes: cliPlan.totalDownloadBytes,
    totalDiskRequiredBytes: cliPlan.totalDiskRequiredBytes,
  })
  const nodeSha256 = createHash('sha256').update(expectedCanonical, 'utf8').digest('hex')
  assert.equal(cliPlan.planDigest, nodeSha256)

  // Unselected optional frontend remains uninstalled
  assert(cliPlan.unselectedComponents.includes('unimap.node-editor'))
  assert.equal(cliPlan.modifiesVsCode, false)
  assert.equal(cliPlan.preservesExistingWorkspaces, true)
  // Missing optional Lean is reported as degraded, not fatal
  const leanStatus = cliPlan.optionalDependencyStatus.find(d => d.id === 'lean')
  assert.equal(leanStatus.available, false)
  assert(leanStatus.degradedBehavior.includes('部分能力不可用'))
})

test('all 4 combinations + skip-for-now keep unselected components uninstalled and align firstResultTarget', () => {
  const cases = [
    {
      combination: 'cli-only',
      includeManagementUi: false,
      includeWorkbench: false,
      selectedEngineIds: ['unidataengine'],
      expectedPrimary: 'cli-query',
      mustExclude: ['unigateway.management-ui', 'union.workbench'],
    },
    {
      combination: 'cli-plus-ui',
      includeManagementUi: true,
      includeWorkbench: false,
      selectedEngineIds: ['unidataengine'],
      expectedPrimary: 'management-ui-health',
      mustExclude: ['union.workbench'],
    },
    {
      combination: 'cli-plus-workbench',
      includeManagementUi: false,
      includeWorkbench: true,
      selectedEngineIds: ['unidataengine', 'uniflowengine'],
      expectedPrimary: 'workbench-document',
      mustExclude: ['unigateway.management-ui'],
    },
    {
      combination: 'cli-plus-ui-workbench',
      includeManagementUi: true,
      includeWorkbench: true,
      selectedEngineIds: ['uniflowengine'],
      expectedPrimary: 'workbench-document',
      mustExclude: [],
    },
    {
      combination: 'skip-for-now',
      includeManagementUi: false,
      includeWorkbench: false,
      selectedEngineIds: [],
      expectedPrimary: 'none',
      mustExclude: ['unidataengine', 'uniflowengine', 'unigateway.management-ui', 'union.workbench'],
    },
  ]

  for (const c of cases) {
    const plan = buildOnboardingPlan(
      {
        planId: `plan-${c.combination}`,
        surface: 'cli-wizard',
        journey: 'fresh-install',
        detection: baseDetection({ displayMode: 'headless', browserAvailable: false }),
        selection: {
          combination: c.combination,
          profile: c.selectedEngineIds.length === 2 ? 'research' : 'custom',
          selectedEngineIds: c.selectedEngineIds,
          includeManagementUi: c.includeManagementUi,
          includeWorkbench: c.includeWorkbench,
          selectedFrontendIds: [],
          skippedComponentIds: c.mustExclude,
        },
        installPath: '/tmp/union-combo/console',
      },
      NOW,
    )
    assert.equal(plan.firstResultTarget.primaryKind, c.expectedPrimary)
    assert.equal(plan.firstResultTarget.reversible, true)
    assert.equal(plan.firstResultTarget.usesPersonalData, false)
    for (const excluded of c.mustExclude) {
      assert(plan.unselectedComponents.includes(excluded), `${excluded} must stay unselected for ${c.combination}`)
      assert(!plan.items.some(i => i.id === excluded), `${excluded} must not appear in install items`)
    }
  }
})

test('covers add-component, attach-existing, and remote-attach journeys with confirmation guards', () => {
  // 1. Add component on existing CLI + UniDataEngine install
  const addPlan = buildOnboardingPlan(
    {
      planId: 'plan-add-ui',
      surface: 'cli-wizard',
      journey: 'add-component',
      detection: baseDetection({
        existingGatewayRunning: true,
        existingInstanceId: 'inst-local-existing',
        installedComponentIds: ['unigateway', 'unidataengine'],
        installedVersions: { unigateway: '2.1.0', unidataengine: '2.1.0' },
        existingWorkspaceCount: 3,
      }),
      selection: {
        combination: 'cli-plus-ui',
        profile: 'knowledge',
        selectedEngineIds: ['unidataengine'],
        includeManagementUi: true,
        includeWorkbench: false,
        selectedFrontendIds: [],
        skippedComponentIds: ['union.workbench'],
      },
      installPath: '~/.union/console',
    },
    NOW,
  )
  assert.equal(addPlan.instanceId, 'inst-local-existing')
  assert.equal(addPlan.requiresExistingStateAck, true)
  assert.equal(addPlan.items.find(i => i.id === 'unigateway').action, 'reuse')
  assert.equal(addPlan.items.find(i => i.id === 'unidataengine').action, 'reuse')
  assert.equal(addPlan.items.find(i => i.id === 'unigateway.management-ui').action, 'install')

  // Confirmation succeeds with acknowledgedExistingState: true
  const addConf = validateOnboardingPlanConfirmation(
    addPlan,
    {
      planId: addPlan.planId,
      planDigest: addPlan.planDigest,
      instanceId: addPlan.instanceId,
      surface: 'cli-wizard',
      confirmed: true,
      acceptedInstallPath: addPlan.installPath,
      acceptedPermissions: addPlan.requiredPermissions,
      acknowledgedExistingState: true,
    },
    NOW + 1000,
  )
  assert.equal(addConf.valid, true)

  // 2. Attach existing service
  const attachPlan = buildOnboardingPlan(
    {
      planId: 'plan-attach-1',
      surface: 'gui-first-launch',
      journey: 'attach-existing',
      detection: baseDetection({
        existingGatewayRunning: true,
        existingInstanceId: 'inst-running-77',
        installedComponentIds: ['unigateway', 'unidataengine'],
        existingWorkspaceCount: 2,
      }),
      selection: {
        combination: 'cli-plus-ui',
        profile: 'knowledge',
        selectedEngineIds: ['unidataengine'],
        includeManagementUi: true,
        includeWorkbench: false,
        selectedFrontendIds: [],
        skippedComponentIds: [],
        attachExistingInstanceId: 'inst-running-77',
      },
      installPath: '/tmp/union-existing/console',
    },
    NOW,
  )
  assert.equal(attachPlan.instanceId, 'inst-running-77')
  assert.equal(attachPlan.requiresExistingStateAck, true)

  // 3. Remote attach without local engine installation
  const remotePlan = buildOnboardingPlan(
    {
      planId: 'plan-remote-1',
      surface: 'unattended-script',
      journey: 'remote-attach',
      detection: baseDetection({ displayMode: 'headless', browserAvailable: false }),
      selection: {
        combination: 'cli-only',
        profile: 'custom',
        selectedEngineIds: [],
        includeManagementUi: false,
        includeWorkbench: false,
        selectedFrontendIds: [],
        skippedComponentIds: ['unidataengine', 'uniflowengine', 'unigateway.management-ui', 'union.workbench'],
        remoteTarget: {
          remoteId: 'lab-cluster-1',
          endpointUrl: 'https://gateway.internal.example:47290',
          reachable: true,
          tlsVerified: true,
          apiVersion: 1,
        },
      },
      installPath: '/tmp/union-remote/console',
    },
    NOW,
  )
  assert.equal(remotePlan.firstResultTarget.primaryKind, 'remote-probe')
  assert.equal(remotePlan.firstResultTarget.cliCommand, './unigateway probe lab-cluster-1')
})

test('valid state machine supports back, cancel without writes, unattended path, and CLI fallback', () => {
  const plan = buildOnboardingPlan(
    {
      planId: 'plan-sm-1',
      surface: 'cli-wizard',
      journey: 'fresh-install',
      detection: baseDetection({ displayMode: 'headless', browserAvailable: false }),
      selection: {
        combination: 'cli-only',
        profile: 'knowledge',
        selectedEngineIds: ['unidataengine'],
        includeManagementUi: false,
        includeWorkbench: false,
        selectedFrontendIds: [],
        skippedComponentIds: [],
      },
      installPath: '/tmp/union-sm/console',
    },
    NOW,
  )

  // Interactive path with Back -> re-forward -> Confirm -> Apply -> Verify -> Completed
  let s = createOnboardingSession({
    sessionId: 'sess-1',
    surface: 'cli-wizard',
    journey: 'fresh-install',
    nowMs: NOW,
  })
  s = transitionOnboardingState(s, 'start', undefined, NOW + 10)
  s = transitionOnboardingState(s, 'detected-clean', undefined, NOW + 20)
  s = transitionOnboardingState(s, 'select-purpose', undefined, NOW + 30)
  s = transitionOnboardingState(s, 'back', undefined, NOW + 40)
  assert.equal(s.state, 'purpose-selection')
  s = transitionOnboardingState(s, 'select-purpose', undefined, NOW + 50)
  s = transitionOnboardingState(s, 'select-components', undefined, NOW + 60)
  s = transitionOnboardingState(s, 'confirm-path', { plan }, NOW + 70)
  assert.equal(s.state, 'plan-review')
  assert.equal(s.writesPerformed, false)
  assert.equal(s.downloadsPerformed, false)

  s = transitionOnboardingState(s, 'request-confirm', undefined, NOW + 80)
  assert.equal(s.state, 'confirming')
  s = transitionOnboardingState(s, 'back', undefined, NOW + 90)
  assert.equal(s.state, 'plan-review')
  assert.equal(s.writesPerformed, false)

  s = transitionOnboardingState(s, 'request-confirm', undefined, NOW + 100)
  s = transitionOnboardingState(
    s,
    'confirm-apply',
    {
      confirmation: {
        planId: plan.planId,
        planDigest: plan.planDigest,
        instanceId: plan.instanceId,
        surface: 'cli-wizard',
        confirmed: true,
        acceptedInstallPath: plan.installPath,
        acceptedPermissions: plan.requiredPermissions,
      },
    },
    NOW + 110,
  )
  assert.equal(s.state, 'applying')
  assert.equal(s.writesPerformed, true)

  for (const step of ONBOARDING_APPLY_STEPS) {
    s = transitionOnboardingState(s, 'step-progress', { step }, NOW + 120)
  }
  s = transitionOnboardingState(s, 'apply-succeeded', undefined, NOW + 130)
  assert.equal(s.state, 'verifying-first-result')

  s = transitionOnboardingState(
    s,
    'verify-succeeded',
    {
      firstResult: {
        kind: 'cli-query',
        verified: true,
        reversible: true,
        usesPersonalData: false,
        detail: 'probe unidataengine ok',
      },
    },
    NOW + 140,
  )
  assert.equal(s.state, 'completed')

  // Pre-apply cancel guarantees zero writes and zero downloads
  let cancelled = createOnboardingSession({
    sessionId: 'sess-cancel',
    surface: 'gui-first-launch',
    journey: 'fresh-install',
    nowMs: NOW,
  })
  cancelled = transitionOnboardingState(cancelled, 'start', undefined, NOW + 10)
  cancelled = transitionOnboardingState(cancelled, 'detected-clean', undefined, NOW + 20)
  cancelled = transitionOnboardingState(cancelled, 'select-purpose', undefined, NOW + 30)
  cancelled = transitionOnboardingState(cancelled, 'select-components', undefined, NOW + 40)
  cancelled = transitionOnboardingState(cancelled, 'confirm-path', { plan }, NOW + 50)
  cancelled = transitionOnboardingState(cancelled, 'cancel', undefined, NOW + 60)
  assert.equal(cancelled.state, 'cancelled')
  assert.equal(cancelled.writesPerformed, false)
  assert.equal(cancelled.downloadsPerformed, false)

  // GUI fallback to CLI on display failure
  let gui = createOnboardingSession({
    sessionId: 'sess-gui-fallback',
    surface: 'gui-first-launch',
    journey: 'fresh-install',
    nowMs: NOW,
  })
  gui = transitionOnboardingState(gui, 'start', undefined, NOW + 10)
  gui = transitionOnboardingState(gui, 'detected-error', { errorCode: 'GUI_DISPLAY_UNAVAILABLE' }, NOW + 20)
  assert.equal(gui.state, 'failed')
  assert.equal(gui.lastErrorCode, 'GUI_DISPLAY_UNAVAILABLE')
  gui = transitionOnboardingState(gui, 'fallback-cli', undefined, NOW + 30)
  assert.equal(gui.state, 'entry')
  assert.equal(gui.surface, 'cli-wizard')

  // Unattended script direct plan-review -> confirm-apply
  const unattendedPlan = buildOnboardingPlan(
    {
      planId: 'plan-unattended',
      surface: 'unattended-script',
      journey: 'fresh-install',
      detection: baseDetection({ displayMode: 'headless', browserAvailable: false }),
      selection: {
        combination: 'cli-only',
        profile: 'automation',
        selectedEngineIds: ['uniflowengine'],
        includeManagementUi: false,
        includeWorkbench: false,
        selectedFrontendIds: [],
        skippedComponentIds: [],
      },
      installPath: '/tmp/union-script/console',
    },
    NOW,
  )
  let scriptSess = createOnboardingSession({
    sessionId: 'sess-script',
    surface: 'unattended-script',
    journey: 'fresh-install',
    nowMs: NOW,
  })
  scriptSess = transitionOnboardingState(scriptSess, 'start', undefined, NOW + 10)
  scriptSess = transitionOnboardingState(scriptSess, 'preview-plan', { plan: unattendedPlan }, NOW + 20)
  scriptSess = transitionOnboardingState(
    scriptSess,
    'confirm-apply',
    {
      confirmation: {
        planId: unattendedPlan.planId,
        planDigest: unattendedPlan.planDigest,
        instanceId: unattendedPlan.instanceId,
        surface: 'unattended-script',
        confirmed: true,
        acceptedInstallPath: unattendedPlan.installPath,
        acceptedPermissions: unattendedPlan.requiredPermissions,
        nonInteractiveFlag: true,
      },
    },
    NOW + 30,
  )
  assert.equal(scriptSess.state, 'applying')
})

test('resume checkpoints recover from interrupted apply without repeating completed steps or rebuilding workspaces', () => {
  const plan = buildOnboardingPlan(
    {
      planId: 'plan-resume-1',
      surface: 'cli-wizard',
      journey: 'resume-recovery',
      detection: baseDetection({
        interruptedCheckpointPresent: true,
        existingWorkspaceCount: 2,
      }),
      selection: {
        combination: 'cli-plus-ui',
        profile: 'knowledge',
        selectedEngineIds: ['unidataengine'],
        includeManagementUi: true,
        includeWorkbench: false,
        selectedFrontendIds: [],
        skippedComponentIds: [],
      },
      installPath: '/tmp/union-resume/console',
    },
    NOW,
  )

  let sess = createOnboardingSession({
    sessionId: 'sess-resume',
    surface: 'cli-wizard',
    journey: 'resume-recovery',
    nowMs: NOW,
  })
  sess = transitionOnboardingState(sess, 'start', undefined, NOW + 10)
  sess = transitionOnboardingState(sess, 'detected-interrupted', undefined, NOW + 20)
  assert.equal(sess.state, 'recovery-prompt')
  sess = transitionOnboardingState(sess, 'choose-resume', { plan }, NOW + 30)
  // Wait: recovery-prompt -> choose-resume leads to plan-review (preserving plan context)
  sess = transitionOnboardingState(
    { ...sess, plan },
    'confirm-apply',
    {
      plan,
      confirmation: {
        planId: plan.planId,
        planDigest: plan.planDigest,
        instanceId: plan.instanceId,
        surface: 'cli-wizard',
        confirmed: true,
        acceptedInstallPath: plan.installPath,
        acceptedPermissions: plan.requiredPermissions,
        acknowledgedExistingState: true,
      },
    },
    NOW + 40,
  )
  sess = transitionOnboardingState(sess, 'step-progress', { step: 'verify-source' }, NOW + 50)
  sess = transitionOnboardingState(sess, 'step-progress', { step: 'prepare-dirs' }, NOW + 60)
  sess = transitionOnboardingState(sess, 'fail', { errorCode: 'INSTALL_INTERRUPTED' }, NOW + 70)
  assert.equal(sess.state, 'failed')

  const cp = createOnboardingCheckpoint(sess, NOW + 80)
  const verifiedCp = validateOnboardingCheckpoint(cp, {
    planId: plan.planId,
    planDigest: plan.planDigest,
    installPath: plan.installPath,
  })
  assert.deepEqual([...verifiedCp.completedSteps], ['verify-source', 'prepare-dirs'])

  const resumed = resolveOnboardingResume(cp, {
    planId: plan.planId,
    planDigest: plan.planDigest,
    installPath: plan.installPath,
  })
  assert.equal(resumed.resumeFromStep, 'install-packages')
  assert.deepEqual([...resumed.skippedCompletedSteps], ['verify-source', 'prepare-dirs'])
  assert.deepEqual([...resumed.remainingApplySteps], ['install-packages', 'configure-services', 'probe-health'])
  assert.equal(resumed.preservesExistingWorkspaces, true)
  assert.equal(resumed.repeatOnboarding, false)
})

test('negative: rejects invalid state transitions, expired/replayed plans, missing confirmations, and unsafe paths', () => {
  const plan = buildOnboardingPlan(
    {
      planId: 'plan-neg-1',
      surface: 'cli-wizard',
      journey: 'fresh-install',
      detection: baseDetection(),
      selection: {
        combination: 'cli-only',
        profile: 'knowledge',
        selectedEngineIds: ['unidataengine'],
        includeManagementUi: false,
        includeWorkbench: false,
        selectedFrontendIds: [],
        skippedComponentIds: [],
      },
      installPath: '/tmp/union-neg/console',
      ttlMs: 5000,
    },
    NOW,
  )

  const validConf = {
    planId: plan.planId,
    planDigest: plan.planDigest,
    instanceId: plan.instanceId,
    surface: 'cli-wizard',
    confirmed: true,
    acceptedInstallPath: plan.installPath,
    acceptedPermissions: plan.requiredPermissions,
  }

  // 1. Invalid transitions
  const entry = createOnboardingSession({
    sessionId: 'sess-neg',
    surface: 'cli-wizard',
    journey: 'fresh-install',
    nowMs: NOW,
  })
  for (const badEvent of ['confirm-apply', 'apply-succeeded', 'verify-succeeded', 'back']) {
    assert.throws(
      () => transitionOnboardingState(entry, badEvent, undefined, NOW + 10),
      err => err instanceof OnboardingContractError && err.code === 'INVALID_TRANSITION',
    )
  }

  // Cannot cancel after writes began in applying
  let applying = transitionOnboardingState(entry, 'start', undefined, NOW + 10)
  applying = transitionOnboardingState(applying, 'detected-clean', undefined, NOW + 20)
  applying = transitionOnboardingState(applying, 'select-purpose', undefined, NOW + 30)
  applying = transitionOnboardingState(applying, 'select-components', undefined, NOW + 40)
  applying = transitionOnboardingState(applying, 'confirm-path', { plan }, NOW + 50)
  applying = transitionOnboardingState(applying, 'request-confirm', undefined, NOW + 60)
  applying = transitionOnboardingState(applying, 'confirm-apply', { confirmation: validConf }, NOW + 70)
  assert.throws(
    () => transitionOnboardingState(applying, 'cancel', undefined, NOW + 80),
    err => err instanceof OnboardingContractError && err.code === 'INVALID_TRANSITION',
  )

  // Cannot verify first result if personal data is touched or unverified
  let verifying = transitionOnboardingState(applying, 'apply-succeeded', undefined, NOW + 90)
  assert.throws(
    () =>
      transitionOnboardingState(
        verifying,
        'verify-succeeded',
        { firstResult: { kind: 'cli-query', verified: false, reversible: true, usesPersonalData: false } },
        NOW + 100,
      ),
    err => err instanceof OnboardingContractError && err.code === 'INVALID_TRANSITION',
  )
  assert.throws(
    () =>
      transitionOnboardingState(
        verifying,
        'verify-succeeded',
        { firstResult: { kind: 'cli-query', verified: true, reversible: true, usesPersonalData: true } },
        NOW + 100,
      ),
    err => err instanceof OnboardingContractError && err.code === 'INVALID_ONBOARDING_INPUT',
  )

  // 2. Expired plan (at boundary and past expiry)
  assert.throws(
    () => validateOnboardingPlanConfirmation(plan, validConf, plan.expiresAt),
    err => err instanceof OnboardingContractError && err.code === 'PLAN_EXPIRED',
  )
  assert.throws(
    () => validateOnboardingPlanConfirmation(plan, validConf, plan.expiresAt + 1),
    err => err instanceof OnboardingContractError && err.code === 'PLAN_EXPIRED',
  )

  // 3. Replayed plan
  assert.throws(
    () => validateOnboardingPlanConfirmation(plan, validConf, NOW + 100, { usedPlanIds: [plan.planId] }),
    err => err instanceof OnboardingContractError && err.code === 'PLAN_CONFLICT',
  )

  // 4. Digest mismatch & plan conflict
  assert.throws(
    () => validateOnboardingPlanConfirmation(plan, { ...validConf, planDigest: DIGEST_B }, NOW + 100),
    err => err instanceof OnboardingContractError && err.code === 'PLAN_DIGEST_MISMATCH',
  )
  assert.throws(
    () => validateOnboardingPlanConfirmation(plan, { ...validConf, instanceId: 'inst-other' }, NOW + 100),
    err => err instanceof OnboardingContractError && err.code === 'PLAN_CONFLICT',
  )

  // 5. Missing confirmation / missing permission / missing unattended flag / missing existing ack
  assert.throws(
    () => validateOnboardingPlanConfirmation(plan, { ...validConf, confirmed: false }, NOW + 100),
    err => err instanceof OnboardingContractError && err.code === 'MISSING_CONFIRMATION',
  )
  assert.throws(
    () => validateOnboardingPlanConfirmation(plan, { ...validConf, acceptedPermissions: ['read'] }, NOW + 100),
    err => err instanceof OnboardingContractError && err.code === 'MISSING_CONFIRMATION',
  )
  assert.throws(
    () => validateOnboardingPlanConfirmation(plan, { ...validConf, acceptedInstallPath: '/tmp/other' }, NOW + 100),
    err => err instanceof OnboardingContractError && err.code === 'MISSING_CONFIRMATION',
  )
  assert.throws(
    () => validateOnboardingPlanConfirmation(plan, { ...validConf, surface: 'unattended-script' }, NOW + 100),
    err => err instanceof OnboardingContractError && err.code === 'MISSING_CONFIRMATION',
  )

  // 6. Unsafe / unverified install paths
  const badPaths = [
    '',
    'relative/path',
    '~',
    '/',
    '/System/Library/Union',
    '/usr/local/union',
    'C:\\Windows\\System32\\union',
    '/tmp/union/../escape',
    '/tmp/union/CON/data',
    '/tmp/union/trailing.',
    '/tmp/union/bad\0path',
    '/Users/alice/.vscode/extensions/union',
    '/Users/alice/Zotero/storage',
    '/tmp/bad\uD800surrogate',
    `/tmp/../${SECRET_CANARY}`,
  ]
  for (const p of badPaths) {
    assert.throws(
      () => validateInstallPath(p),
      err => {
        assert(err instanceof OnboardingContractError)
        assert.equal(err.code, 'UNSAFE_INSTALL_PATH')
        assertNoSecretLeak(err)
        return true
      },
    )
  }
  assert.throws(
    () => validateInstallPath('/tmp/valid-dir', 'installPath', { isSymlink: true }),
    err => err instanceof OnboardingContractError && err.code === 'UNSAFE_INSTALL_PATH',
  )
  assert.throws(
    () => validateInstallPath('/tmp/valid-dir', 'installPath', { writable: false }),
    err => err instanceof OnboardingContractError && err.code === 'UNSAFE_INSTALL_PATH',
  )
  assert.throws(
    () => validateInstallPath('/tmp/valid-dir', 'installPath', { ownerMatchesCurrentUser: false }),
    err => err instanceof OnboardingContractError && err.code === 'PERMISSION_DENIED',
  )
  // Valid non-ASCII & space paths succeed
  const okSpacePath = validateInstallPath('/tmp/测试 用户/Union 目录')
  assert.equal(okSpacePath.supportsSpacesAndNonAscii, true)
  const okWinPath = validateInstallPath('C:\\Users\\张三\\AppData\\Local\\Union\\console')
  assert.equal(okWinPath.style, 'windows')

  // 7. Environment, disk, network, proxy, artifact, and prototype-pollution failures
  assert.throws(
    () =>
      buildOnboardingPlan(
        {
          planId: 'plan-headless-gui',
          surface: 'gui-first-launch',
          journey: 'fresh-install',
          detection: baseDetection({ displayMode: 'headless', browserAvailable: false }),
          selection: {
            combination: 'cli-plus-ui',
            profile: 'knowledge',
            selectedEngineIds: ['unidataengine'],
            includeManagementUi: true,
            includeWorkbench: false,
            selectedFrontendIds: [],
            skippedComponentIds: [],
          },
          installPath: '/tmp/union-a/console',
        },
        NOW,
      ),
    err => err instanceof OnboardingContractError && err.code === 'GUI_DISPLAY_UNAVAILABLE',
  )

  assert.throws(
    () =>
      buildOnboardingPlan(
        {
          planId: 'plan-low-disk',
          surface: 'cli-wizard',
          journey: 'fresh-install',
          detection: baseDetection({ availableDiskBytes: 1024 }),
          selection: {
            combination: 'cli-only',
            profile: 'knowledge',
            selectedEngineIds: ['unidataengine'],
            includeManagementUi: false,
            includeWorkbench: false,
            selectedFrontendIds: [],
            skippedComponentIds: [],
          },
          installPath: '/tmp/union-a/console',
        },
        NOW,
      ),
    err => err instanceof OnboardingContractError && err.code === 'DISK_SPACE_INSUFFICIENT',
  )

  assert.throws(
    () =>
      buildOnboardingPlan(
        {
          planId: 'plan-offline-no-net',
          surface: 'cli-wizard',
          journey: 'fresh-install',
          detection: baseDetection({ offlineCatalogAvailable: false, networkAvailable: false }),
          selection: {
            combination: 'cli-only',
            profile: 'knowledge',
            selectedEngineIds: ['unidataengine'],
            includeManagementUi: false,
            includeWorkbench: false,
            selectedFrontendIds: [],
            skippedComponentIds: [],
          },
          installPath: '/tmp/union-a/console',
        },
        NOW,
      ),
    err => err instanceof OnboardingContractError && err.code === 'NETWORK_UNAVAILABLE',
  )

  assert.throws(
    () =>
      buildOnboardingPlan(
        {
          planId: 'plan-bad-sig',
          surface: 'cli-wizard',
          journey: 'fresh-install',
          detection: baseDetection({
            catalogItems: [
              {
                id: 'unidataengine',
                version: '2.1.0',
                publisher: 'union',
                sha256: DIGEST_A,
                signatureVerified: false,
                sourceType: 'bundled-offline',
                downloadBytes: 0,
                diskRequiredBytes: 1024,
              },
            ],
          }),
          selection: {
            combination: 'cli-only',
            profile: 'knowledge',
            selectedEngineIds: ['unidataengine'],
            includeManagementUi: false,
            includeWorkbench: false,
            selectedFrontendIds: [],
            skippedComponentIds: [],
          },
          installPath: '/tmp/union-a/console',
        },
        NOW,
      ),
    err => err instanceof OnboardingContractError && err.code === 'UNVERIFIED_ARTIFACT',
  )

  // Getter trap must NOT execute during validation
  let getterFired = false
  const trap = {
    planId: 'plan-trap',
    get surface() {
      getterFired = true
      return 'cli-wizard'
    },
  }
  assert.throws(
    () => buildOnboardingPlan(trap, NOW),
    err => err instanceof OnboardingContractError && err.code === 'INVALID_ONBOARDING_INPUT',
  )
  assert.equal(getterFired, false)

  // Resume conflict check
  assert.throws(
    () =>
      validateOnboardingCheckpoint(
        {
          schemaVersion: 1,
          sessionId: 'sess-x',
          journey: 'resume-recovery',
          surface: 'cli-wizard',
          state: 'failed',
          installPath: '/tmp/other/console',
          planId: 'plan-resume-1',
          planDigest: DIGEST_A,
          completedSteps: ['verify-source'],
          activeStep: 'prepare-dirs',
          writesPerformed: true,
          existingWorkspacePreserved: true,
          savedAt: NOW,
        },
        { installPath: '/tmp/expected/console' },
      ),
    err => err instanceof OnboardingContractError && err.code === 'RESUME_CONFLICT',
  )

  // Proxy error, missing Node 24 toolchain, version incompatibility, remote unreachable, instance not found, missing existing-state ack
  assert.throws(
    () =>
      buildOnboardingPlan(
        {
          planId: 'plan-proxy-fail',
          surface: 'cli-wizard',
          journey: 'fresh-install',
          detection: baseDetection({ offlineCatalogAvailable: false, proxyHealthy: false }),
          selection: {
            combination: 'cli-only',
            profile: 'knowledge',
            selectedEngineIds: ['unidataengine'],
            includeManagementUi: false,
            includeWorkbench: false,
            selectedFrontendIds: [],
            skippedComponentIds: [],
          },
          installPath: '/tmp/union-a/console',
        },
        NOW,
      ),
    err => err instanceof OnboardingContractError && err.code === 'PROXY_ERROR',
  )
  assert.throws(
    () =>
      buildOnboardingPlan(
        {
          planId: 'plan-node20',
          surface: 'cli-wizard',
          journey: 'fresh-install',
          detection: baseDetection({ nodeMajor: 20 }),
          selection: {
            combination: 'cli-only',
            profile: 'knowledge',
            selectedEngineIds: ['unidataengine'],
            includeManagementUi: false,
            includeWorkbench: false,
            selectedFrontendIds: [],
            skippedComponentIds: [],
          },
          installPath: '/tmp/union-a/console',
        },
        NOW,
      ),
    err => err instanceof OnboardingContractError && err.code === 'MISSING_TOOLCHAIN',
  )
  assert.throws(
    () =>
      buildOnboardingPlan(
        {
          planId: 'plan-bad-arch',
          surface: 'cli-wizard',
          journey: 'fresh-install',
          detection: baseDetection({
            catalogItems: [
              {
                id: 'unidataengine',
                version: '2.1.0',
                publisher: 'union',
                sha256: DIGEST_A,
                signatureVerified: true,
                sourceType: 'bundled-offline',
                downloadBytes: 0,
                diskRequiredBytes: 1024,
                compatiblePlatforms: ['linux-x64'],
              },
            ],
          }),
          selection: {
            combination: 'cli-only',
            profile: 'knowledge',
            selectedEngineIds: ['unidataengine'],
            includeManagementUi: false,
            includeWorkbench: false,
            selectedFrontendIds: [],
            skippedComponentIds: [],
          },
          installPath: '/tmp/union-a/console',
        },
        NOW,
      ),
    err => err instanceof OnboardingContractError && err.code === 'VERSION_INCOMPATIBLE',
  )
  assert.throws(
    () =>
      buildOnboardingPlan(
        {
          planId: 'plan-remote-down',
          surface: 'cli-wizard',
          journey: 'remote-attach',
          detection: baseDetection(),
          selection: {
            combination: 'cli-only',
            profile: 'custom',
            selectedEngineIds: [],
            includeManagementUi: false,
            includeWorkbench: false,
            selectedFrontendIds: [],
            skippedComponentIds: [],
            remoteTarget: {
              remoteId: 'remote-1',
              endpointUrl: 'https://remote.example:47290',
              reachable: false,
              tlsVerified: true,
              apiVersion: 1,
            },
          },
          installPath: '/tmp/union-a/console',
        },
        NOW,
      ),
    err => err instanceof OnboardingContractError && err.code === 'REMOTE_UNREACHABLE',
  )
  assert.throws(
    () =>
      buildOnboardingPlan(
        {
          planId: 'plan-attach-missing',
          surface: 'cli-wizard',
          journey: 'attach-existing',
          detection: baseDetection({ existingGatewayRunning: false, installedComponentIds: [] }),
          selection: {
            combination: 'cli-only',
            profile: 'custom',
            selectedEngineIds: [],
            includeManagementUi: false,
            includeWorkbench: false,
            selectedFrontendIds: [],
            skippedComponentIds: [],
          },
          installPath: '/tmp/union-a/console',
        },
        NOW,
      ),
    err => err instanceof OnboardingContractError && err.code === 'INSTANCE_NOT_FOUND',
  )
  const existingPlan = buildOnboardingPlan(
    {
      planId: 'plan-existing-ack',
      surface: 'cli-wizard',
      journey: 'attach-existing',
      detection: baseDetection({
        existingGatewayRunning: true,
        existingInstanceId: 'inst-existing-99',
        installedComponentIds: ['unigateway'],
        existingWorkspaceCount: 1,
      }),
      selection: {
        combination: 'cli-only',
        profile: 'custom',
        selectedEngineIds: [],
        includeManagementUi: false,
        includeWorkbench: false,
        selectedFrontendIds: [],
        skippedComponentIds: [],
        attachExistingInstanceId: 'inst-existing-99',
      },
      installPath: '/tmp/union-a/console',
    },
    NOW,
  )
  assert.throws(
    () =>
      validateOnboardingPlanConfirmation(
        existingPlan,
        {
          planId: existingPlan.planId,
          planDigest: existingPlan.planDigest,
          instanceId: existingPlan.instanceId,
          surface: 'cli-wizard',
          confirmed: true,
          acceptedInstallPath: existingPlan.installPath,
          acceptedPermissions: existingPlan.requiredPermissions,
        },
        NOW + 10,
      ),
    err => err instanceof OnboardingContractError && err.code === 'MISSING_CONFIRMATION',
  )
})
