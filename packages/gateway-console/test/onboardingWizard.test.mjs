import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { createGateway, serveGateway } from '@uni/unigateway'
import { startDaemon, stopDaemon } from '../src/daemon.mjs'
import {
  CHECKPOINT_FILENAME,
  ONBOARDING_STATE_FILENAME,
  OnboardingContractError,
  RESUME_CONTEXT_FILENAME,
  detectOnboardingEnvironment,
  onboardingPaths,
  runInteractiveWizard,
  runNonInteractiveOnboarding,
  runOnboardingWizard,
} from '../src/onboardingWizard.mjs'
import { DEFAULT_DIST_UI_DIR } from '../src/uiLoader.mjs'
import { data, deployment, environment, flow } from './fixture.mjs'

const SECRET_CANARY = 'tok_secret_canary_never_leak_139'

function makeStorageResourceBundle(t) {
  const dir = mkdtempSync(join(tmpdir(), 'union-onb-storage-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')

  const codeBody = `
const records = new Map();
export function createPlugins({ approved, options }) {
  if (!options.dataRoot) throw new Error('missing dataRoot');
  return approved.map(manifest => ({
    manifest,
    setup: () => (op, params) => {
      if (op.method === 'storeText') {
        const id = params.key || 'item-1';
        records.set(id, { id, revision: '1', title: params.title, body: params.body });
        return { id, revision: '1' };
      }
      if (op.method === 'search') {
        return [...records.values()]
          .filter(r => !params.query || r.title.includes(params.query))
          .map(r => ({ id: r.id }));
      }
      if (op.method === 'delete') {
        const existed = records.delete(params.id);
        return { deleted: existed };
      }
      return { ok: true };
    },
  }));
}
export function probe() {
  return { library: true, lean: false };
}
`
  const bytes = Buffer.from(codeBody, 'utf8')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const runtimeManifest = {
    schemaVersion: 1,
    kind: 'runtime',
    id: data,
    host: data,
    version: '2.1.0',
    platforms: ['*'],
    dependencies: {},
    conflicts: [],
    operations: [],
  }
  const pkg = {
    manifest: runtimeManifest,
    files: [{ executable: true, size: bytes.length, path: 'bin/entry.mjs', sha256 }],
  }
  const payload = JSON.stringify({ version: 1, packages: [pkg] })
  const signature = sign(null, Buffer.from(payload), privateKey).toString('base64')
  const bundleBytes = Buffer.from(
    JSON.stringify({
      catalog: { publisher: 'test', payload, signature },
      files: { [sha256]: bytes.toString('base64') },
    }),
  )
  const bundlePath = join(dir, 'storage-bundle.json')
  writeFileSync(bundlePath, bundleBytes)

  const storageOpManifest = {
    schemaVersion: 1,
    kind: 'plugin',
    id: 'storage.resources',
    host: data,
    version: '1.0.0',
    platforms: ['*'],
    dependencies: {},
    conflicts: [],
    operations: [
      {
        id: 'storage.resources.storeText',
        ns: 'storage.resources',
        method: 'storeText',
        contractVersion: '1.0.0',
        provider: 'storage.resources',
        permissions: ['write'],
        entries: ['workflow'],
        mode: 'sync',
        input: {
          type: 'object',
          properties: {
            key: { type: 'string' },
            title: { type: 'string' },
            body: { type: 'string' },
            expectedRevision: { type: 'string' },
          },
          required: ['key', 'title', 'body', 'expectedRevision'],
        },
        output: {
          type: 'object',
          properties: { id: { type: 'string' }, revision: { type: 'string' } },
          required: ['id', 'revision'],
        },
      },
      {
        id: 'storage.resources.search',
        ns: 'storage.resources',
        method: 'search',
        contractVersion: '1.0.0',
        provider: 'storage.resources',
        permissions: ['read'],
        entries: ['workflow'],
        mode: 'sync',
        input: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        output: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' } } } },
      },
      {
        id: 'storage.resources.delete',
        ns: 'storage.resources',
        method: 'delete',
        contractVersion: '1.0.0',
        provider: 'storage.resources',
        permissions: ['write'],
        entries: ['workflow'],
        mode: 'sync',
        input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        output: { type: 'object', properties: { deleted: { type: 'boolean' } }, required: ['deleted'] },
      },
    ],
  }

  const config = {
    keys: { test: publicKey.export({ type: 'spki', format: 'pem' }) },
    engines: [
      {
        id: data,
        approved: [storageOpManifest],
        autoStart: true,
        optionalCapabilities: ['lean'],
      },
    ],
    offline: bundlePath,
  }
  const configFile = join(dir, 'config.json')
  writeFileSync(configFile, JSON.stringify(config))

  return { dir, bundlePath, configFile, config, privateKey, publicKey, pkg, bytes, sha256 }
}

function makeInteractiveStreams(inputs, { isTTY = true } = {}) {
  const stdin = new PassThrough()
  stdin.isTTY = isTTY
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  let outText = ''
  let errText = ''
  stdout.setEncoding('utf8').on('data', chunk => {
    outText += chunk
  })
  stderr.setEncoding('utf8').on('data', chunk => {
    errText += chunk
  })

  // Feed inputs sequentially as lines
  queueMicrotask(() => {
    for (const line of inputs) {
      stdin.write(`${line}\n`)
    }
    stdin.end()
  })

  return {
    stdin,
    stdout,
    stderr,
    getOutput: () => outText,
    getError: () => errText,
  }
}

function assertNoSecretsInDir(rootDir, secrets) {
  const files = [
    join(rootDir, ONBOARDING_STATE_FILENAME),
    join(rootDir, CHECKPOINT_FILENAME),
    join(rootDir, RESUME_CONTEXT_FILENAME),
    join(rootDir, 'logs', 'console.log'),
  ]
  for (const file of files) {
    if (existsSync(file)) {
      const content = readFileSync(file, 'utf8')
      for (const secret of secrets) {
        assert.ok(!content.includes(secret), `Secret leaked in ${file}`)
      }
    }
  }
}

test('interactive wizard: local 1-engine with keyboard back navigation, reversible storage.resources sample, and live /health', async t => {
  const fixture = makeStorageResourceBundle(t)
  const stateDir = join(fixture.dir, 'state-interactive-空间')
  t.after(async () => {
    try {
      await stopDaemon(stateDir)
    } catch {
      /* ignore */
    }
  })

  // Sequence:
  // S04 purpose: '2' (knowledge -> unidataengine)
  // S05 components: '1' (cli-only)
  // S06 path: '' (use default stateDir)
  // S07 plan-review: '' (proceed to confirm)
  // S08 confirming: 'b' (back to plan-review!)
  // S07 plan-review: 'b' (back to target-and-path!)
  // S06 path: 'b' (back to component-selection!)
  // S05 components: '1' (cli-only)
  // S06 path: '' (confirm path)
  // S07 plan-review: '' (proceed to confirm)
  // S08 confirming: 'y' (confirm apply!)
  const io = makeInteractiveStreams(['2', '1', '', '', 'b', 'b', 'b', '1', '', '', 'y'])

  const result = await runOnboardingWizard(
    ['--state-dir', stateDir, '--config', fixture.configFile, '--bundle', fixture.bundlePath],
    {
      stdin: io.stdin,
      stdout: io.stdout,
      stderr: io.stderr,
      overrides: {
        probeOverrides: { leanAvailable: false },
      },
    },
  )

  assert.equal(result.cancelled, false)
  assert.equal(result.completed, true)
  assert.equal(result.session.state, 'completed')
  assert.equal(result.serviceOnline, true)
  assert.equal(result.enginesReady, true)
  assert.equal(result.sampleOperation.executed, true)
  assert.equal(result.sampleOperation.kind, 'storage.resources')
  assert.deepEqual(result.sampleOperation.operations, [
    'storage.resources.storeText',
    'storage.resources.search',
    'storage.resources.delete',
  ])
  assert.equal(result.sampleOperation.deleted, true)
  assert.equal(result.sampleOperation.reversible, true)
  assert.equal(result.sampleOperation.cleanedUp, true)

  // Optional lean missing is reported cleanly as non-fatal degraded capability
  assert.ok(result.optionalCapabilitiesMissing.some(c => c.capability === 'lean' && c.required === false))

  // State file exists with 0600, checkpoint removed after completion
  const paths = onboardingPaths(stateDir)
  assert.equal(existsSync(paths.stateFile), true)
  assert.equal(statSync(paths.stateFile).mode & 0o077, 0)
  assert.equal(existsSync(paths.checkpointFile), false)

  // Temporary grants were revoked (0 remaining grants)
  const out = io.getOutput()
  assert.match(out, /\[S01\]/)
  assert.match(out, /\[S07\]/)
  assert.match(out, /\[安全可写\]/)
  assert.match(out, /\[S11\] 引导完成/)

  const statePayload = JSON.parse(readFileSync(paths.stateFile, 'utf8'))
  assert.equal(statePayload.completed, true)
  assert.equal(statePayload.firstResultVerified, true)
  assert.ok(statePayload.unselectedComponents.includes('uniflowengine'))
  assert.ok(statePayload.unselectedComponents.includes('unigateway.management-ui'))

  // Temporary sample grants must be revoked after verification (zero lingering grants)
  const { getDaemonStatus } = await import('../src/daemon.mjs')
  const liveAfter = await getDaemonStatus(stateDir)
  assert.equal(liveAfter.grants.length, 0, 'temporary verification grants must be revoked')
})

test('non-interactive scripted mode: 2-engine cli-only and cli-plus-ui combinations, dry-run, and zero secret leakage', async t => {
  const env = environment(t)
  const stateCliOnly = join(env.dir, 'state-2engine-cli')
  const stateWithUi = join(env.dir, 'state-with-ui')
  t.after(async () => {
    for (const dir of [stateCliOnly, stateWithUi]) {
      try {
        await stopDaemon(dir)
      } catch {
        /* ignore */
      }
    }
  })

  // 1) Dry-run leaves zero files or directories
  const dry = await runNonInteractiveOnboarding({
    stateDir: stateCliOnly,
    configFile: env.configFile,
    profile: 'cli-only',
    engines: ['unidataengine', 'uniflowengine'],
    dryRun: true,
  })
  assert.equal(dry.ok, true)
  assert.equal(dry.dryRun, true)
  assert.equal(dry.applied, false)
  assert.equal(existsSync(stateCliOnly), false)

  // 2) Scripted 2-engine cli-only (--non-interactive --yes --profile cli-only)
  const cliOnlyRes = await runOnboardingWizard([
    '--non-interactive',
    '--yes',
    '--state-dir',
    stateCliOnly,
    '--config',
    env.configFile,
    '--profile',
    'cli-only',
    '--engines',
    'unidataengine,uniflowengine',
  ])
  assert.equal(cliOnlyRes.ok, true)
  assert.equal(cliOnlyRes.applied, true)
  assert.equal(cliOnlyRes.serviceOnline, true)
  assert.equal(cliOnlyRes.enginesReady, true)
  assert.equal(cliOnlyRes.health.mode, 'headless')
  assert.equal(cliOnlyRes.health.uiAttached, false)
  assert.equal(cliOnlyRes.health.engines.length, 2)
  assert.ok(cliOnlyRes.health.engines.every(e => e.alive && e.ready))
  assert.ok(cliOnlyRes.plan.unselectedComponents.includes('unigateway.management-ui'))
  assert.ok(cliOnlyRes.plan.unselectedComponents.includes('union.workbench'))

  const consoleSecret = JSON.parse(readFileSync(join(stateCliOnly, 'console.json'), 'utf8')).secret
  assertNoSecretsInDir(stateCliOnly, [consoleSecret, SECRET_CANARY])

  // 3) Re-entry after completion detects existing installation without duplicating workspaces
  const reentryDetection = await detectOnboardingEnvironment({
    stateDir: stateCliOnly,
    configFile: env.configFile,
  })
  assert.equal(reentryDetection.onboardingCompleted, true)
  assert.equal(reentryDetection.snapshot.existingGatewayRunning, true)
  assert.equal(reentryDetection.snapshot.interruptedCheckpointPresent, false)
  assert.equal(reentryDetection.snapshot.existingWorkspaceCount, 2)

  // 4) Scripted cli-plus-ui using real DEFAULT_DIST_UI_DIR (#108)
  if (existsSync(DEFAULT_DIST_UI_DIR)) {
    const uiRes = await runOnboardingWizard([
      '--non-interactive',
      '--yes',
      '--state-dir',
      stateWithUi,
      '--config',
      env.configFile,
      '--profile',
      'cli-plus-ui',
      '--engines',
      'unidataengine',
      '--ui-dir',
      DEFAULT_DIST_UI_DIR,
    ])
    assert.equal(uiRes.ok, true)
    assert.equal(uiRes.health.mode, 'with-ui')
    assert.equal(uiRes.health.uiAttached, true)
    assert.ok(uiRes.plan.unselectedComponents.includes('union.workbench'))
  }
})

test('attach-existing journey reuses running daemon instanceId without overwriting 0600 credentials or workspaces', async t => {
  const env = environment(t)
  const stateDir = env.stateDir
  t.after(async () => {
    try {
      await stopDaemon(stateDir)
    } catch {
      /* ignore */
    }
  })

  const started = await startDaemon({ stateDir, configFile: env.configFile })
  const initialDiscovery = readFileSync(join(stateDir, 'console.json'), 'utf8')
  const existingDataMarker = join(stateDir, 'data', data, 'existing-note.txt')
  mkdirSync(join(stateDir, 'data', data), { recursive: true, mode: 0o700 })
  writeFileSync(existingDataMarker, 'keep-existing-workspace')

  const attached = await runNonInteractiveOnboarding({
    stateDir,
    configFile: env.configFile,
    attachExisting: true,
    profile: 'cli-only',
    engines: [],
    yes: true,
  })
  assert.equal(attached.ok, true)
  assert.equal(attached.plan.journey, 'attach-existing')
  assert.equal(attached.plan.requiresExistingStateAck, true)
  assert.equal(attached.health.instanceId, started.instanceId)
  assert.equal(readFileSync(join(stateDir, 'console.json'), 'utf8'), initialDiscovery)
  assert.equal(readFileSync(existingDataMarker, 'utf8'), 'keep-existing-workspace')
})

test('remote-attach journey connects and probes live remote gateway without forcing local engine install', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'union-onb-remote-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const stateDir = join(dir, 'state-remote')

  const { approved } = deployment(flow)
  const remoteGw = createGateway({ approved })
  const remoteServer = await serveGateway({ gateway: remoteGw, port: 0 })
  t.after(async () => {
    await remoteServer.close()
    remoteGw.close()
  })

  const remoteRes = await runNonInteractiveOnboarding({
    stateDir,
    profile: 'cli-only',
    engines: [],
    remoteTarget: {
      remoteId: 'lab-remote',
      endpointUrl: remoteServer.url,
    },
    yes: true,
  })

  assert.equal(remoteRes.ok, true)
  assert.equal(remoteRes.plan.journey, 'remote-attach')
  assert.equal(remoteRes.serviceOnline, true)
  assert.equal(remoteRes.sampleOperation.kind, 'remote-probe')
  assert.equal(remoteRes.sampleOperation.remoteId, 'lab-remote')
  // No local engines installed
  assert.equal(existsSync(join(stateDir, 'packages', 'installed.sqlite')), false)
  // Secret token not written
  assertNoSecretsInDir(stateDir, [SECRET_CANARY])
})

test('pre-apply cancel leaves zero files, zero directories, and zero downloads (interactive & scripted)', async t => {
  const env = environment(t)

  // 1) Interactive cancel at purpose-selection, plan-review, and confirming
  for (const [label, inputs] of [
    ['purpose-cancel', ['c']],
    ['plan-review-cancel', ['1', '1', '', 'c']],
    ['confirm-cancel', ['1', '1', '', '', 'n']],
    ['esc-cancel', ['\x1b']],
  ]) {
    const targetDir = join(env.dir, `cancel-${label}`)
    const io = makeInteractiveStreams(inputs)
    const res = await runInteractiveWizard({
      stdin: io.stdin,
      stdout: io.stdout,
      stderr: io.stderr,
      stateDir: targetDir,
      configFile: env.configFile,
    })
    assert.equal(res.cancelled, true, `${label} must return cancelled=true`)
    assert.equal(res.writesPerformed, false)
    assert.equal(res.downloadsPerformed, false)
    assert.equal(existsSync(targetDir), false, `${label} must create zero directories/files`)
  }

  // 2) Non-interactive --no / --cancel
  const scriptedTarget = join(env.dir, 'cancel-scripted')
  const scripted = await runOnboardingWizard([
    '--non-interactive',
    '--no',
    '--state-dir',
    scriptedTarget,
    '--config',
    env.configFile,
    '--profile',
    'cli-only',
  ])
  assert.equal(scripted.cancelled, true)
  assert.equal(scripted.writesPerformed, false)
  assert.equal(existsSync(scriptedTarget), false)
})

test('negative: missing --yes in non-interactive mode fails immediately with MISSING_CONFIRMATION and zero writes', async t => {
  const env = environment(t)
  const targetDir = join(env.dir, 'no-yes-dir')

  await assert.rejects(
    runOnboardingWizard([
      '--non-interactive',
      '--state-dir',
      targetDir,
      '--config',
      env.configFile,
      '--profile',
      'cli-only',
    ]),
    err => err instanceof OnboardingContractError && err.code === 'MISSING_CONFIRMATION',
  )
  assert.equal(existsSync(targetDir), false)
})

test('negative: offline/network failure and insufficient disk space fail cleanly with zero writes', async t => {
  const env = environment(t)

  // 1) Offline / network failure without offline bundle
  const offlineDir = join(env.dir, 'offline-fail')
  await assert.rejects(
    runNonInteractiveOnboarding({
      stateDir: offlineDir,
      profile: 'research',
      yes: true,
      probeOverrides: {
        networkAvailable: false,
        offlineCatalogAvailable: false,
      },
    }),
    err => err instanceof OnboardingContractError && err.code === 'NETWORK_UNAVAILABLE',
  )
  assert.equal(existsSync(offlineDir), false)

  // 2) Insufficient disk space
  const diskDir = join(env.dir, 'disk-full-fail')
  await assert.rejects(
    runNonInteractiveOnboarding({
      stateDir: diskDir,
      configFile: env.configFile,
      profile: 'research',
      yes: true,
      probeOverrides: {
        availableDiskBytes: 1024,
      },
    }),
    err => err instanceof OnboardingContractError && err.code === 'DISK_SPACE_INSUFFICIENT',
  )
  assert.equal(existsSync(diskDir), false)
})

test('negative: bad SHA-256 and bad Ed25519 signature reject bundle with UNVERIFIED_ARTIFACT', async t => {
  const fixture = makeStorageResourceBundle(t)

  // 1) Bad signature
  const badSigPath = join(fixture.dir, 'bad-sig-bundle.json')
  const parsed = JSON.parse(readFileSync(fixture.bundlePath, 'utf8'))
  parsed.catalog.signature = Buffer.from('0'.repeat(64)).toString('base64')
  writeFileSync(badSigPath, JSON.stringify(parsed))

  const badSigState = join(fixture.dir, 'state-bad-sig')
  await assert.rejects(
    runNonInteractiveOnboarding({
      stateDir: badSigState,
      config: { ...fixture.config, offline: badSigPath },
      bundlePath: badSigPath,
      profile: 'knowledge',
      yes: true,
    }),
    err => err instanceof OnboardingContractError && err.code === 'UNVERIFIED_ARTIFACT',
  )
  assert.equal(existsSync(badSigState), false)

  // 2) Bad SHA-256 / tampered file bytes
  const badHashPath = join(fixture.dir, 'bad-hash-bundle.json')
  const parsed2 = JSON.parse(readFileSync(fixture.bundlePath, 'utf8'))
  parsed2.files[fixture.sha256] = Buffer.from('tampered bytes').toString('base64')
  writeFileSync(badHashPath, JSON.stringify(parsed2))

  const badHashState = join(fixture.dir, 'state-bad-hash')
  await assert.rejects(
    runNonInteractiveOnboarding({
      stateDir: badHashState,
      config: { ...fixture.config, offline: badHashPath },
      bundlePath: badHashPath,
      profile: 'knowledge',
      yes: true,
    }),
    err => err instanceof OnboardingContractError && err.code === 'UNVERIFIED_ARTIFACT',
  )
  assert.equal(existsSync(badHashState), false)

  // 3) Empty config.keys must fail closed with UNVERIFIED_ARTIFACT (never report signatureVerified: true)
  const noKeysState = join(fixture.dir, 'state-no-keys')
  await assert.rejects(
    detectOnboardingEnvironment({
      stateDir: noKeysState,
      config: { engines: fixture.config.engines, keys: {} },
      bundlePath: fixture.bundlePath,
    }),
    err => err instanceof OnboardingContractError && err.code === 'UNVERIFIED_ARTIFACT',
  )
  await assert.rejects(
    runNonInteractiveOnboarding({
      stateDir: noKeysState,
      config: { engines: fixture.config.engines, keys: {} },
      bundlePath: fixture.bundlePath,
      profile: 'knowledge',
      yes: true,
    }),
    err => err instanceof OnboardingContractError && err.code === 'UNVERIFIED_ARTIFACT',
  )
  assert.equal(existsSync(noKeysState), false)
})

test('negative & recovery: mid-apply crash writes 0600 checkpoint and resume skips already-verified steps', async t => {
  const env = environment(t)
  const stateDir = join(env.dir, 'state-crash-resume')
  t.after(async () => {
    try {
      await stopDaemon(stateDir)
    } catch {
      /* ignore */
    }
  })

  // 1) Crash right after prepare-dirs (2 steps done: verify-source, prepare-dirs)
  await assert.rejects(
    runNonInteractiveOnboarding({
      stateDir,
      configFile: env.configFile,
      profile: 'knowledge',
      yes: true,
      hooks: { faultAfterStep: 'prepare-dirs' },
    }),
    err => err instanceof OnboardingContractError && err.code === 'INSTALL_INTERRUPTED',
  )

  const paths = onboardingPaths(stateDir)
  assert.equal(existsSync(paths.checkpointFile), true)
  assert.equal(statSync(paths.checkpointFile).mode & 0o077, 0, 'checkpoint must be 0600')
  const cp = JSON.parse(readFileSync(paths.checkpointFile, 'utf8'))
  assert.deepEqual(cp.completedSteps, ['verify-source', 'prepare-dirs'])
  assert.equal(cp.activeStep, 'install-packages')
  assert.equal(cp.existingWorkspacePreserved, true)

  // 2) Resume via --resume --yes and spy on skipped vs executed steps
  const skippedSpy = []
  const executedSpy = []
  const resumed = await runNonInteractiveOnboarding({
    stateDir,
    configFile: env.configFile,
    resume: true,
    yes: true,
    hooks: {
      onStepSkipped: step => skippedSpy.push(step),
      onStepStart: step => executedSpy.push(step),
    },
  })

  assert.equal(resumed.ok, true)
  assert.equal(resumed.resumed, true)
  assert.deepEqual(skippedSpy, ['verify-source', 'prepare-dirs'])
  assert.deepEqual(resumed.skippedCompletedSteps, ['verify-source', 'prepare-dirs'])
  assert.deepEqual(executedSpy, ['install-packages', 'configure-services', 'probe-health'])
  assert.equal(resumed.serviceOnline, true)
  assert.equal(resumed.enginesReady, true)
  assert.equal(existsSync(paths.checkpointFile), false)

  // 3) Negative: tampered checkpoint (bad digest or insecure 0644 permissions) is rejected
  const stateBadCp = join(env.dir, 'state-bad-cp')
  await assert.rejects(
    runNonInteractiveOnboarding({
      stateDir: stateBadCp,
      configFile: env.configFile,
      profile: 'knowledge',
      yes: true,
      hooks: { faultAfterStep: 'prepare-dirs' },
    }),
    { code: 'INSTALL_INTERRUPTED' },
  )
  const badCpPath = onboardingPaths(stateBadCp).checkpointFile
  const rawCp = JSON.parse(readFileSync(badCpPath, 'utf8'))
  rawCp.planDigest = 'f'.repeat(64)
  writeFileSync(badCpPath, JSON.stringify(rawCp))
  await assert.rejects(
    runNonInteractiveOnboarding({ stateDir: stateBadCp, configFile: env.configFile, resume: true, yes: true }),
    err => err instanceof OnboardingContractError && err.code === 'RESUME_CONFLICT',
  )

  if (process.platform !== 'win32') {
    chmodSync(badCpPath, 0o644)
    await assert.rejects(
      runNonInteractiveOnboarding({ stateDir: stateBadCp, configFile: env.configFile, resume: true, yes: true }),
      err => err instanceof OnboardingContractError && err.code === 'PERMISSION_DENIED',
    )
  }

  // 4) Interactive S03 recovery-prompt resume after mid-apply crash
  const interactiveResumeDir = join(env.dir, 'state-interactive-resume')
  t.after(async () => {
    try {
      await stopDaemon(interactiveResumeDir)
    } catch {
      /* ignore */
    }
  })
  await assert.rejects(
    runNonInteractiveOnboarding({
      stateDir: interactiveResumeDir,
      configFile: env.configFile,
      profile: 'knowledge',
      yes: true,
      hooks: { faultAfterStep: 'install-packages' },
    }),
    { code: 'INSTALL_INTERRUPTED' },
  )
  const resumeSkipped = []
  const resumeIo = makeInteractiveStreams(['1', '', 'y'])
  const interactiveResumed = await runInteractiveWizard({
    stdin: resumeIo.stdin,
    stdout: resumeIo.stdout,
    stderr: resumeIo.stderr,
    stateDir: interactiveResumeDir,
    configFile: env.configFile,
    hooks: {
      onStepSkipped: step => resumeSkipped.push(step),
    },
  })
  assert.equal(interactiveResumed.completed, true)
  assert.deepEqual(resumeSkipped, ['verify-source', 'prepare-dirs', 'install-packages'])
  assert.match(resumeIo.getOutput(), /\[S03\] 检测到未完成的安装检查点/)
})

test('negative: invalid/unsafe paths and unreachable/unverified remote targets are rejected cleanly', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'union-onb-unsafe-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const realTarget = join(dir, 'real-dir')
  mkdirSync(realTarget, { recursive: true })
  const symTarget = join(dir, 'symlink-dir')
  symlinkSync(realTarget, symTarget)

  const unsafePaths = [
    './relative/path',
    `${dir}/../escape`,
    join(dir, 'bad\x00null'),
    '/usr/local/union-bad',
    '/System/Library/union-bad',
    symTarget,
    join(dir, '.vscode', 'extensions', 'union'),
    join(dir, 'Zotero', 'vault'),
  ]

  for (const unsafe of unsafePaths) {
    await assert.rejects(
      runNonInteractiveOnboarding({
        stateDir: unsafe,
        profile: 'cli-only',
        engines: [],
        yes: true,
      }),
      err => err instanceof OnboardingContractError && err.code === 'UNSAFE_INSTALL_PATH',
      `Expected UNSAFE_INSTALL_PATH for ${unsafe}`,
    )
  }

  // Unreachable remote (closed ephemeral loopback port)
  const closedServer = createServer()
  await new Promise(resolveListen => closedServer.listen(0, '127.0.0.1', resolveListen))
  const unusedPort = closedServer.address().port
  await new Promise(resolveClose => closedServer.close(resolveClose))

  const remoteFailDir = join(dir, 'remote-unreachable')
  await assert.rejects(
    runNonInteractiveOnboarding({
      stateDir: remoteFailDir,
      profile: 'cli-only',
      engines: [],
      remoteTarget: { remoteId: 'dead-remote', endpointUrl: `http://127.0.0.1:${unusedPort}` },
      yes: true,
    }),
    err => err instanceof OnboardingContractError && err.code === 'REMOTE_UNREACHABLE',
  )
  assert.equal(existsSync(remoteFailDir), false)

  // Non-HTTPS non-loopback remote rejected
  await assert.rejects(
    runNonInteractiveOnboarding({
      stateDir: join(dir, 'remote-insecure'),
      profile: 'cli-only',
      engines: [],
      remoteTarget: { remoteId: 'plain-http', endpointUrl: 'http://remote.example.invalid:8443' },
      yes: true,
    }),
    err => err instanceof OnboardingContractError && err.code === 'UNVERIFIED_ARTIFACT',
  )
})

test('script preview binds the selection and original deadline without creating a state directory', async t => {
  const { stateDir, configFile } = environment(t)
  let time = 1700000000000
  const options = { stateDir, configFile, ttlMs: 1000, dryRun: true, now: () => time }
  const { plan } = await runNonInteractiveOnboarding(options)
  const confirm = { ...options, planDigest: plan.planDigest }
  time = plan.expiresAt - 1
  const valid = await runNonInteractiveOnboarding(confirm)
  for (const key of ['planId', 'planDigest', 'createdAt', 'expiresAt']) assert.equal(valid.plan[key], plan[key])
  await assert.rejects(runNonInteractiveOnboarding({ ...confirm, ttlMs: 5000 }), { code: 'PLAN_DIGEST_MISMATCH' })
  await assert.rejects(runNonInteractiveOnboarding({ ...confirm, skipSample: true }), { code: 'PLAN_DIGEST_MISMATCH' })
  time = plan.expiresAt
  await assert.rejects(runNonInteractiveOnboarding({ ...confirm, dryRun: false, yes: true }), { code: 'PLAN_EXPIRED' })
  assert.equal(existsSync(stateDir), false)
})
