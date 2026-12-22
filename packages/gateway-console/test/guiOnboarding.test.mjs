import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { spawn } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { buildOnboardingPlan } from '@uni/platform-contracts'
import { getDaemonStatus, startDaemon, stopDaemon } from '../src/daemon.mjs'
import {
  DEFAULT_DIST_ONBOARDING_DIR,
  DEFAULT_WORKBENCH_DIST_DIR,
  OnboardingContractError,
  detectGuiAvailability,
  launchGuiOnboarding,
  loadOnboardingUiBundle,
  startGuiOnboardingServer,
  startWorkbenchStaticServer,
} from '../src/guiOnboarding.mjs'
import {
  ONBOARDING_STATE_FILENAME,
  CHECKPOINT_FILENAME,
  RESUME_CONTEXT_FILENAME,
  detectOnboardingEnvironment,
  onboardingPaths,
  runNonInteractiveOnboarding,
} from '../src/onboardingWizard.mjs'
import { DEFAULT_DIST_UI_DIR } from '../src/uiLoader.mjs'
import { buildWorkbenchSplitArtifact } from '../../../scripts/platform/split-packages/pack-split.mjs'
import { verifyBuiltOnboardingUi } from '../ui-onboarding/build.mjs'
import { data, deployment, environment, flow } from './fixture.mjs'

const SECRET_CANARY = 'tok_secret_canary_gui_140'

function makeSignedDataBundle(t) {
  const dir = mkdtempSync(join(tmpdir(), 'union-gui-onb-'))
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
        return { deleted: records.delete(params.id) };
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
  const bundlePath = join(dir, 'offline-data-bundle.json')
  writeFileSync(
    bundlePath,
    JSON.stringify({
      catalog: { publisher: 'test', payload, signature },
      files: { [sha256]: bytes.toString('base64') },
    }),
  )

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
  function signedWorkbench() {
    const result = buildWorkbenchSplitArtifact({
      outDir: dir, candidateSha: 'a'.repeat(40), publisher: 'test', privateKey, publicKey,
      workbenchDistDir: DEFAULT_WORKBENCH_DIST_DIR,
    })
    return join(result.artifactDir, 'payload')
  }
  return { dir, bundlePath, configFile, config, sha256, publicKey, signedWorkbench }
}

function assertNoSecretsInStateDir(stateDir, extraSecrets = []) {
  const paths = [
    join(stateDir, ONBOARDING_STATE_FILENAME),
    join(stateDir, CHECKPOINT_FILENAME),
    join(stateDir, RESUME_CONTEXT_FILENAME),
    join(stateDir, 'logs', 'console.log'),
  ]
  const forbidden = [SECRET_CANARY, ...extraSecrets].filter(Boolean)
  for (const file of paths) {
    if (!existsSync(file)) continue
    const text = readFileSync(file, 'utf8')
    assert.doesNotMatch(text, /#[A-Za-z0-9_-]{20,}/, `Nonce fragment leaked in ${file}`)
    assert.doesNotMatch(text, /Bearer\s+[A-Za-z0-9._~+/-]{10,}/i, `Bearer token leaked in ${file}`)
    for (const s of forbidden) {
      assert.ok(!text.includes(s), `Secret leaked in ${file}`)
    }
  }
}

async function runPythonPlaywright(scriptBody, payload) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn('python3', ['-I', '-B', '-'], {
      env: {
        ...process.env,
        GUI_ONB_PAYLOAD: JSON.stringify(payload),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => {
      stdout += chunk
    })
    child.stderr.setEncoding('utf8').on('data', chunk => {
      stderr += chunk
    })
    child.on('error', rejectRun)
    child.on('close', code => {
      resolveRun({ code, stdout: stdout.trim(), stderr: stderr.trim() })
    })
    child.stdin.write(scriptBody)
    child.stdin.end()
  })
}

test('dist-onboarding self-contained hygiene check, tamper rejection, and zero dependency on dist-ui', async t => {
  const verified = verifyBuiltOnboardingUi({ outDir: DEFAULT_DIST_ONBOARDING_DIR })
  assert.equal(verified.verified, true)
  assert.equal(verified.manifest.requiresManagementUi, false)

  const dir = mkdtempSync(join(tmpdir(), 'union-gui-tamper-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const copied = join(dir, 'dist-onboarding-copy')
  cpSync(DEFAULT_DIST_ONBOARDING_DIR, copied, { recursive: true })
  writeFileSync(join(copied, 'app.js'), '// tampered\n')
  assert.throws(() => loadOnboardingUiBundle(copied), { code: 'DIGEST_MISMATCH' })

  // Launching GUI onboarding server works even when dist-ui does NOT exist (no chicken-and-egg!)
  const missingUiDir = join(dir, 'does-not-exist-dist-ui')
  const stateDir = join(dir, 'state-no-ui')
  const server = await startGuiOnboardingServer({
    stateDir,
    uiSourceDir: missingUiDir,
    onboardingUiDir: DEFAULT_DIST_ONBOARDING_DIR,
  })
  t.after(() => server.close())

  // Single-use nonce exchange + security headers + CSP + origin/host checks
  const htmlRes = await fetch(server.origin + '/')
  assert.equal(htmlRes.status, 200)
  assert.equal(htmlRes.headers.get('cache-control'), 'no-store')
  assert.equal(htmlRes.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff')
  assert.match(htmlRes.headers.get('content-security-policy') || '', /default-src 'self'/)

  const badOriginRes = await fetch(server.origin + '/api/session', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + server.nonce, origin: 'http://evil.invalid' },
  })
  assert.equal(badOriginRes.status, 403)

  const sessRes = await fetch(server.origin + '/api/session', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + server.nonce, origin: server.origin },
  })
  assert.equal(sessRes.status, 200)
  const { token } = await sessRes.json()
  assert.ok(token)

  // Replay nonce must be rejected
  const replayRes = await fetch(server.origin + '/api/session', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + server.nonce, origin: server.origin },
  })
  assert.equal(replayRes.status, 401)

  const detectRes = await fetch(server.origin + '/api/detect', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(detectRes.status, 200)
  const detectBody = await detectRes.json()
  assert.equal(detectBody.ok, true)
  assert.equal(detectBody.uiAvailable, false)
  assert.equal(existsSync(stateDir), false, 'detect must perform zero disk writes')
})

test('GUI onboarding consumes exact same @uni/platform-contracts planDigest as CLI & rejects tampering/replay/unsafe paths', async t => {
  const fixture = makeSignedDataBundle(t)
  const stateDir = join(fixture.dir, 'state-parity')

  const server = await startGuiOnboardingServer({
    stateDir,
    config: fixture.config,
    configFile: fixture.configFile,
    bundlePath: fixture.bundlePath,
    uiSourceDir: DEFAULT_DIST_UI_DIR,
  })
  t.after(() => server.close())

  const sessRes = await fetch(server.origin + '/api/session', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + server.nonce },
  })
  const { token } = await sessRes.json()
  const postApi = async (route, body) => {
    const res = await fetch(server.origin + route, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: res.status, body: await res.json() }
  }

  // Build plan via GUI API with deterministic planId
  const planId = 'plan-parity-140'
  const guiPlanRes = await postApi('/api/plan', {
    planId,
    journey: 'fresh-install',
    profile: 'knowledge',
    combination: 'cli-plus-ui',
    engines: ['unidataengine'],
    installPath: stateDir,
  })
  assert.equal(guiPlanRes.status, 200)
  const guiPlan = guiPlanRes.body.plan

  // Build plan directly using @uni/platform-contracts with surface='cli-wizard' -> planDigest MUST match identically!
  const det = await detectOnboardingEnvironment({
    stateDir,
    config: fixture.config,
    configFile: fixture.configFile,
    bundlePath: fixture.bundlePath,
    uiSourceDir: DEFAULT_DIST_UI_DIR,
  })
  const cliContractPlan = buildOnboardingPlan({
    planId,
    surface: 'cli-wizard',
    journey: 'fresh-install',
    detection: det.snapshot,
    selection: {
      combination: 'cli-plus-ui',
      profile: 'knowledge',
      selectedEngineIds: ['unidataengine'],
      includeManagementUi: true,
      includeWorkbench: false,
      selectedFrontendIds: [],
      skippedComponentIds: ['uniflowengine', 'union.workbench', 'unistorage.cell-picker', 'unimap.node-editor'],
    },
    installPath: stateDir,
  })
  assert.equal(guiPlan.planDigest, cliContractPlan.planDigest)
  assert.deepEqual(guiPlan.requiredPermissions, cliContractPlan.requiredPermissions)

  // Negative: wrong planDigest -> PLAN_DIGEST_MISMATCH (zero writes)
  const badDigestRes = await postApi('/api/apply', {
    planId,
    planDigest: '0'.repeat(64),
    confirmed: true,
    acceptedInstallPath: stateDir,
    acceptedPermissions: guiPlan.requiredPermissions,
    acknowledgedExistingState: false,
  })
  assert.equal(badDigestRes.status, 400)
  assert.equal(badDigestRes.body.code, 'PLAN_DIGEST_MISMATCH')
  assert.equal(existsSync(stateDir), false)

  // Negative: missing confirmation -> MISSING_CONFIRMATION (zero writes)
  const noConfirmRes = await postApi('/api/apply', {
    planId,
    planDigest: guiPlan.planDigest,
    confirmed: false,
    acceptedInstallPath: stateDir,
    acceptedPermissions: guiPlan.requiredPermissions,
  })
  assert.equal(noConfirmRes.status, 400)
  assert.equal(noConfirmRes.body.code, 'MISSING_CONFIRMATION')
  assert.equal(existsSync(stateDir), false)

  // Negative: tampered offline bundle upload -> UNVERIFIED_ARTIFACT (zero writes)
  const tamperedBytes = Buffer.from(
    JSON.stringify({
      ...JSON.parse(readFileSync(fixture.bundlePath, 'utf8')),
      catalog: {
        ...JSON.parse(readFileSync(fixture.bundlePath, 'utf8')).catalog,
        signature: Buffer.from('0'.repeat(64)).toString('base64'),
      },
    }),
  )
  const badUploadRes = await fetch(server.origin + '/api/import-bundle', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + token,
      'content-type': 'application/octet-stream',
      'x-bundle-filename': 'tampered.json',
    },
    body: tamperedBytes,
  })
  assert.equal(badUploadRes.status, 400)
  const badUploadBody = await badUploadRes.json()
  assert.equal(badUploadBody.code, 'UNVERIFIED_ARTIFACT')
  assert.equal(existsSync(stateDir), false)

  // Negative: unsafe install path -> UNSAFE_INSTALL_PATH
  const unsafePathRes = await postApi('/api/validate-path', { installPath: '../relative/escape' })
  assert.equal(unsafePathRes.status, 200)
  assert.equal(unsafePathRes.body.valid, false)
  assert.equal(unsafePathRes.body.code, 'UNSAFE_INSTALL_PATH')
})

test('negative: headless DISPLAY="" and browser-unavailable automatically fall back to CLI wizard (GUI_DISPLAY_UNAVAILABLE) with zero partial writes', async t => {
  const env = environment(t)
  const stateHeadless = join(env.dir, 'state-headless-fallback')
  const stateNoBrowser = join(env.dir, 'state-no-browser-fallback')
  const stateCliAuto = join(env.dir, 'state-auto-cli-fallback')
  t.after(async () => {
    for (const d of [stateHeadless, stateNoBrowser, stateCliAuto]) {
      try {
        await stopDaemon(d)
      } catch {
        /* ignore */
      }
    }
  })

  // 1. Explicit DISPLAY="" triggers GUI_DISPLAY_UNAVAILABLE
  const availEmptyDisplay = detectGuiAvailability({ env: { DISPLAY: '' } })
  assert.equal(availEmptyDisplay.available, false)
  assert.equal(availEmptyDisplay.displayMode, 'headless')
  assert.equal(availEmptyDisplay.code, 'GUI_DISPLAY_UNAVAILABLE')
  assert.equal(availEmptyDisplay.cliFallback, './unigateway quickstart --cli')

  let stderrBuf1 = ''
  const headlessRes = await launchGuiOnboarding({
    stateDir: stateHeadless,
    configFile: env.configFile,
    env: { DISPLAY: '' },
    stderr: { write: chunk => { stderrBuf1 += chunk } },
  })
  assert.equal(headlessRes.launched, false)
  assert.equal(headlessRes.fallbackToCli, true)
  assert.equal(headlessRes.code, 'GUI_DISPLAY_UNAVAILABLE')
  assert.equal(headlessRes.session.surface, 'cli-wizard')
  assert.equal(headlessRes.writesPerformed, false)
  assert.match(stderrBuf1, /GUI_DISPLAY_UNAVAILABLE/)
  assert.equal(existsSync(stateHeadless), false)

  // 2. Browser opener failure triggers clean CLI fallback and closes temporary server
  const openFailRes = await launchGuiOnboarding({
    stateDir: stateNoBrowser,
    configFile: env.configFile,
    probeOverrides: { displayMode: 'desktop', browserAvailable: true },
    openUrl: async () => ({ opened: false, error: 'xdg-open missing' }),
    stderr: { write: () => {} },
  })
  assert.equal(openFailRes.launched, false)
  assert.equal(openFailRes.fallbackToCli, true)
  assert.equal(openFailRes.code, 'GUI_DISPLAY_UNAVAILABLE')
  assert.equal(existsSync(stateNoBrowser), false)

  // 3. Automatic CLI interactive fallback succeeds end-to-end when DISPLAY=""
  const stdin = new PassThrough()
  stdin.isTTY = true
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  queueMicrotask(() => {
    for (const line of ['2', '1', '', '', 'y']) stdin.write(`${line}\n`)
    stdin.end()
  })
  const autoRes = await launchGuiOnboarding({
    stateDir: stateCliAuto,
    configFile: env.configFile,
    env: { DISPLAY: '' },
    autoFallbackCli: true,
    cliIo: { stdin, stdout, stderr },
    probeOverrides: { leanAvailable: false },
  })
  assert.equal(autoRes.fallbackToCli, true)
  assert.equal(autoRes.code, 'GUI_DISPLAY_UNAVAILABLE')
  assert.equal(autoRes.cliResult.completed, true)
  assert.equal(autoRes.cliResult.serviceOnline, true)
  assert.equal(autoRes.cliResult.enginesReady, true)
})

test('real Playwright Chromium E2E: offline import, cli-plus-ui-workbench, live handoff to real Management UI & Union Workbench (create/save/reopen), zero CDN/secrets', { timeout: 90000 }, async t => {
  assert.equal(existsSync(join(DEFAULT_DIST_UI_DIR, 'manifest.json')), true, 'dist-ui must exist')
  assert.equal(existsSync(join(DEFAULT_WORKBENCH_DIST_DIR, 'index.html')), true, 'apps/unimap-desktop/dist must exist')

  const fixture = makeSignedDataBundle(t)
  const stateDir = join(fixture.dir, 'state-pw-full')
  t.after(async () => {
    try {
      await stopDaemon(stateDir)
    } catch {
      /* ignore */
    }
  })

  // Start without pre-configuring bundlePath on server to test real GUI offline bundle import!
  const server = await startGuiOnboardingServer({
    stateDir,
    config: { keys: fixture.config.keys, engines: fixture.config.engines },
    uiSourceDir: DEFAULT_DIST_UI_DIR,
    workbenchDir: fixture.signedWorkbench(),
    probeOverrides: { leanAvailable: false, networkAvailable: false },
  })
  t.after(() => server.close({ stopWorkbench: true }))

  const pyScript = `
import json, os
from playwright.sync_api import sync_playwright

payload = json.loads(os.environ["GUI_ONB_PAYLOAD"])
launch_url = payload["launchUrl"]
bundle_path = payload["bundlePath"]
origin = payload["origin"]

page_errors = []
console_errors = []
external_requests = []

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    context = browser.new_context(viewport={"width": 1360, "height": 900})

    def handle_route(route):
        url = route.request.url
        if url.startswith("http://127.0.0.1:") or url.startswith(("data:", "blob:")):
            route.continue_()
        else:
            external_requests.append(url)
            route.abort()

    context.route("**/*", handle_route)
    page = context.new_page()
    page.set_default_timeout(15000)
    allow_expected_400 = [False]
    expected_400_count = [0]
    def on_console(msg):
        if msg.type == "error":
            if allow_expected_400[0] and "status of 400" in msg.text:
                expected_400_count[0] += 1
                return
            console_errors.append(msg.text)
    page.on("pageerror", lambda err: page_errors.append(str(err)))
    page.on("console", on_console)

    # 1. Open GUI onboarding with #nonce and verify #nonce is immediately stripped from URL & DOM
    page.goto(launch_url, wait_until="networkidle")
    page.get_by_test_id("screen-entry").wait_for(state="visible")
    assert "#" not in page.url, f"Nonce leaked in URL: {page.url}"
    assert payload["nonce"] not in page.content(), "Nonce leaked in DOM"

    # Mobile narrow viewport check (no horizontal scroll)
    page.set_viewport_size({"width": 390, "height": 844})
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "Horizontal overflow on 390px viewport"
    page.set_viewport_size({"width": 1360, "height": 900})

    # 2. Entry -> Purpose & offline bundle file import
    page.get_by_test_id("begin-setup-btn").click()
    page.get_by_test_id("screen-purpose").wait_for(state="visible")
    page.get_by_test_id("purpose-card-knowledge").click()
    page.get_by_test_id("bundle-file-input").set_input_files(bundle_path)
    page.get_by_test_id("bundle-status-pill").get_by_text("已导入离线包").wait_for(state="visible")
    page.get_by_test_id("next-purpose-btn").click()

    # 3. Combination: cli-plus-ui-workbench
    page.get_by_test_id("screen-components").wait_for(state="visible")
    page.get_by_test_id("combo-card-cli-plus-ui-workbench").click()
    page.get_by_test_id("next-components-btn").click()

    # 4. Path validation -> Plan review
    page.get_by_test_id("screen-path").wait_for(state="visible")
    page.get_by_test_id("validate-path-btn").click()
    page.get_by_test_id("path-validation-status").get_by_text("[安全可写]").wait_for(state="visible")
    page.get_by_test_id("preview-plan-btn").click()

    # 5. Negative: try confirming without checking confirm box -> MISSING_CONFIRMATION
    page.get_by_test_id("screen-plan-review").wait_for(state="visible")
    plan_id = page.get_by_test_id("plan-id").inner_text()
    plan_digest = page.get_by_test_id("plan-digest").inner_text()
    assert len(plan_digest) == 64
    allow_expected_400[0] = True
    page.get_by_test_id("confirm-apply-btn").click()
    page.get_by_test_id("onboarding-error-banner").wait_for(state="visible")
    allow_expected_400[0] = False
    assert expected_400_count[0] == 1
    assert "MISSING_CONFIRMATION" in page.get_by_test_id("onboarding-error-banner").inner_text()

    # 6. Check confirm box and apply
    page.get_by_test_id("confirm-plan-checkbox").check()
    page.get_by_test_id("confirm-apply-btn").click()
    page.get_by_test_id("screen-completed").wait_for(state="visible", timeout=25000)
    assert page.get_by_test_id("completed-combination").inner_text() == "cli-plus-ui-workbench"

    # 7. Live Handoff 1 -> REAL Management UI (dist-ui)
    with context.expect_page() as ui_popup_info:
        page.get_by_test_id("handoff-open-ui-btn").click()
    ui_page = ui_popup_info.value
    ui_page.set_default_timeout(15000)
    ui_page.on("pageerror", lambda err: page_errors.append("UI:" + str(err)))
    ui_page.wait_for_load_state("networkidle")
    ui_page.get_by_text("已连接", exact=False).first.wait_for(state="visible")
    assert "#" not in ui_page.url, "Management UI #nonce not stripped"
    ui_page.get_by_role("tab", name="服务与健康").click()
    ui_page.get_by_text("UniDataEngine", exact=True).first.wait_for(state="visible")
    ui_page.get_by_text("部分能力不可用", exact=True).first.wait_for(state="visible")
    ui_page.close()

    # 8. Live Handoff 2 -> REAL Union Standalone Workbench (workspace switch + create + save + reopen)
    with context.expect_page() as wb_popup_info:
        page.get_by_test_id("handoff-open-workbench-btn").click()
    wb_page = wb_popup_info.value
    wb_page.set_default_timeout(15000)
    wb_page.on("pageerror", lambda err: page_errors.append("WB:" + str(err)))
    wb_page.wait_for_load_state("networkidle")
    wb_page.get_by_test_id("first-launch-handoff").wait_for(state="visible")
    wb_page.get_by_test_id("handoff-complete-btn").click()

    # Select / create workspace in Workbench
    wb_page.get_by_test_id("workspace-switcher-btn").click()
    wb_page.get_by_test_id("new-workspace-name-input").fill("GUI首开研究工作区")
    wb_page.get_by_test_id("create-workspace-submit-btn").click()
    assert "GUI首开研究工作区" in wb_page.get_by_test_id("workspace-switcher-btn").inner_text()

    # Create a new Table document (no MindMap forced), save & reload to reopen
    wb_page.get_by_test_id("new-table-btn").click()
    wb_page.get_by_test_id("table-doc-workspace").wait_for(state="visible")
    wb_page.reload(wait_until="networkidle")
    wb_page.get_by_test_id("table-doc-workspace").wait_for(state="visible")
    assert "GUI首开研究工作区" in wb_page.get_by_test_id("workspace-switcher-btn").inner_text()
    wb_page.close()

    assert not external_requests, f"External requests detected: {external_requests}"
    assert not page_errors, f"Page errors: {page_errors}"
    assert not console_errors, f"Console errors: {console_errors}"
    browser.close()
    print(json.dumps({"ok": True, "planId": plan_id, "planDigest": plan_digest}))
`

  const res = await runPythonPlaywright(pyScript, {
    launchUrl: server.launchUrl,
    origin: server.origin,
    nonce: server.nonce,
    bundlePath: fixture.bundlePath,
  })
  assert.equal(res.code, 0, `Playwright E2E #1 failed:\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`)

  // Closing the onboarding launcher must NOT stop the running daemon or Management UI
  await server.close({ stopWorkbench: false })
  const daemonStatus = await getDaemonStatus(stateDir)
  assert.equal(daemonStatus.running, true)
  assert.equal(daemonStatus.mode, 'with-ui')
  assert.equal(daemonStatus.uiAttached, true)
  assert.ok(daemonStatus.installed.some(p => p.id === data))
  assert.equal(existsSync(onboardingPaths(stateDir).workbenchStateFile), true)
  assert.equal(existsSync(onboardingPaths(stateDir).stateFile), true)
  assert.equal(statSync(onboardingPaths(stateDir).stateFile).mode & 0o077, 0)
  assertNoSecretsInStateDir(stateDir, [server.nonce])
})

test('real Playwright Chromium E2E: back/cancel zero writes, cli-only, cli-plus-workbench without dist-ui, attach-existing, re-open, and checkpoint resume', { timeout: 90000 }, async t => {
  const fixture = makeSignedDataBundle(t)
  const cancelDir = join(fixture.dir, 'state-cancel')
  const cliOnlyDir = join(fixture.dir, 'state-cli-only')
  const wbOnlyDir = join(fixture.dir, 'state-wb-no-ui')
  const attachDir = join(fixture.dir, 'state-attach')
  const resumeDir = join(fixture.dir, 'state-resume')

  t.after(async () => {
    for (const d of [cliOnlyDir, wbOnlyDir, attachDir, resumeDir]) {
      try {
        await stopDaemon(d)
      } catch {
        /* ignore */
      }
    }
  })

  // 1. Pre-apply Back & Cancel in Chromium -> ZERO writes, ZERO files
  const cancelServer = await startGuiOnboardingServer({
    stateDir: cancelDir,
    config: fixture.config,
    configFile: fixture.configFile,
    bundlePath: fixture.bundlePath,
    uiSourceDir: join(fixture.dir, 'missing-ui'),
  })
  t.after(() => cancelServer.close())

  // 2. cli-plus-workbench WITHOUT Management UI (no dist-ui chicken-and-egg!)
  const wbServer = await startGuiOnboardingServer({
    stateDir: wbOnlyDir,
    config: fixture.config,
    configFile: fixture.configFile,
    bundlePath: fixture.bundlePath,
    uiSourceDir: join(fixture.dir, 'missing-ui'),
    workbenchDir: fixture.signedWorkbench(),
    probeOverrides: { leanAvailable: false },
  })
  t.after(() => wbServer.close({ stopWorkbench: true }))

  // 3. cli-only via Playwright Chromium
  const cliServer = await startGuiOnboardingServer({
    stateDir: cliOnlyDir,
    config: fixture.config,
    configFile: fixture.configFile,
    bundlePath: fixture.bundlePath,
    uiSourceDir: join(fixture.dir, 'missing-ui'),
    probeOverrides: { leanAvailable: false },
  })
  t.after(() => cliServer.close())

  // 4. attach-existing: pre-start daemon and write existing workspace marker
  const started = await startDaemon({ stateDir: attachDir, configFile: fixture.configFile })
  const initialConsoleJson = readFileSync(join(attachDir, 'console.json'), 'utf8')
  const existingWsDir = join(attachDir, 'data', data)
  mkdirSync(existingWsDir, { recursive: true, mode: 0o700 })
  writeFileSync(join(existingWsDir, 'preserve-me.txt'), 'keep-existing-workspace')
  const attachServer = await startGuiOnboardingServer({
    stateDir: attachDir,
    config: fixture.config,
    configFile: fixture.configFile,
    bundlePath: fixture.bundlePath,
    uiSourceDir: DEFAULT_DIST_UI_DIR,
    probeOverrides: { leanAvailable: false },
  })
  t.after(() => attachServer.close())

  // 5. Interrupted installation -> 0600 checkpoint -> GUI S03 resume in Chromium
  await assert.rejects(
    runNonInteractiveOnboarding({
      stateDir: resumeDir,
      configFile: fixture.configFile,
      profile: 'knowledge',
      combination: 'cli-only',
      yes: true,
      hooks: { faultAfterStep: 'prepare-dirs' },
    }),
    err => err instanceof OnboardingContractError && err.code === 'INSTALL_INTERRUPTED',
  )
  assert.equal(existsSync(onboardingPaths(resumeDir).checkpointFile), true)
  const resumeServer = await startGuiOnboardingServer({
    stateDir: resumeDir,
    config: fixture.config,
    configFile: fixture.configFile,
    bundlePath: fixture.bundlePath,
    probeOverrides: { leanAvailable: false },
  })
  t.after(() => resumeServer.close())

  const pyScript2 = `
import json, os
from playwright.sync_api import sync_playwright

payload = json.loads(os.environ["GUI_ONB_PAYLOAD"])
page_errors = []

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    context = browser.new_context(viewport={"width": 1280, "height": 840})
    page = context.new_page()
    page.set_default_timeout(15000)
    page.on("pageerror", lambda err: page_errors.append(str(err)))

    # A. Back & Cancel flow -> screen-cancelled, zero writes
    page.goto(payload["cancelUrl"], wait_until="networkidle")
    page.get_by_test_id("begin-setup-btn").click()
    page.get_by_test_id("purpose-card-knowledge").click()
    page.get_by_test_id("next-purpose-btn").click()
    page.get_by_test_id("combo-card-cli-only").click()
    page.get_by_test_id("next-components-btn").click()
    page.get_by_test_id("preview-plan-btn").click()
    page.get_by_test_id("screen-plan-review").wait_for(state="visible")
    page.get_by_test_id("back-btn").click()
    page.get_by_test_id("screen-path").wait_for(state="visible")
    page.get_by_test_id("cancel-btn").click()
    page.get_by_test_id("screen-cancelled").wait_for(state="visible")

    # B. cli-only combination
    page.goto(payload["cliUrl"], wait_until="networkidle")
    page.get_by_test_id("begin-setup-btn").click()
    page.get_by_test_id("purpose-card-knowledge").click()
    page.get_by_test_id("next-purpose-btn").click()
    page.get_by_test_id("combo-card-cli-only").click()
    page.get_by_test_id("next-components-btn").click()
    page.get_by_test_id("preview-plan-btn").click()
    page.get_by_test_id("confirm-plan-checkbox").check()
    page.get_by_test_id("confirm-apply-btn").click()
    page.get_by_test_id("screen-completed").wait_for(state="visible", timeout=25000)
    assert page.get_by_test_id("completed-combination").inner_text() == "cli-only"
    assert page.get_by_test_id("handoff-open-ui-btn").count() == 0
    assert page.get_by_test_id("handoff-open-workbench-btn").count() == 0

    # C. cli-plus-workbench without dist-ui (proves no chicken-and-egg requirement!)
    page.goto(payload["wbUrl"], wait_until="networkidle")
    page.get_by_test_id("begin-setup-btn").click()
    page.get_by_test_id("purpose-card-knowledge").click()
    page.get_by_test_id("next-purpose-btn").click()
    page.get_by_test_id("combo-card-cli-plus-workbench").click()
    page.get_by_test_id("next-components-btn").click()
    page.get_by_test_id("preview-plan-btn").click()
    page.get_by_test_id("confirm-plan-checkbox").check()
    page.get_by_test_id("confirm-apply-btn").click()
    page.get_by_test_id("screen-completed").wait_for(state="visible", timeout=25000)
    assert page.get_by_test_id("completed-combination").inner_text() == "cli-plus-workbench"
    assert page.get_by_test_id("handoff-open-ui-btn").count() == 0
    with context.expect_page() as wb_pop:
        page.get_by_test_id("handoff-open-workbench-btn").click()
    wb_page = wb_pop.value
    wb_page.wait_for_load_state("networkidle")
    wb_page.get_by_test_id("first-launch-handoff").wait_for(state="visible")
    wb_page.close()

    # D. attach-existing preserves running instance & workspace
    page.goto(payload["attachUrl"], wait_until="networkidle")
    page.get_by_test_id("begin-setup-btn").click()
    page.get_by_test_id("purpose-card-attach-existing").click()
    page.get_by_test_id("next-purpose-btn").click()
    page.get_by_test_id("combo-card-cli-only").click()
    page.get_by_test_id("next-components-btn").click()
    page.get_by_test_id("preview-plan-btn").click()
    page.get_by_test_id("confirm-plan-checkbox").check()
    page.get_by_test_id("confirm-existing-checkbox").check()
    page.get_by_test_id("confirm-apply-btn").click()
    page.get_by_test_id("screen-completed").wait_for(state="visible", timeout=25000)
    assert page.get_by_test_id("completed-instance-id").inner_text() == payload["attachInstanceId"]

    # E. S03 checkpoint resume in Chromium after mid-apply crash
    page.goto(payload["resumeUrl"], wait_until="networkidle")
    page.get_by_test_id("begin-setup-btn").click()
    page.get_by_test_id("screen-recovery").wait_for(state="visible")
    page.get_by_test_id("recovery-resume-btn").click()
    page.get_by_test_id("screen-plan-review").wait_for(state="visible")
    page.get_by_test_id("confirm-apply-btn").click()
    page.get_by_test_id("screen-completed").wait_for(state="visible", timeout=25000)

    assert not page_errors, f"Page errors: {page_errors}"
    browser.close()
    print(json.dumps({"ok": True}))
`

  const res = await runPythonPlaywright(pyScript2, {
    cancelUrl: cancelServer.launchUrl,
    cliUrl: cliServer.launchUrl,
    wbUrl: wbServer.launchUrl,
    attachUrl: attachServer.launchUrl,
    attachInstanceId: started.instanceId,
    resumeUrl: resumeServer.launchUrl,
  })
  assert.equal(res.code, 0, `Playwright E2E #2 failed:\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`)

  // Verify A: zero writes on cancel
  assert.equal(existsSync(cancelDir), false, 'cancelDir must not exist')

  // Verify B: cli-only is headless with zero UI/workbench
  const cliStatus = await getDaemonStatus(cliOnlyDir)
  assert.equal(cliStatus.mode, 'headless')
  assert.equal(cliStatus.uiAttached, false)
  assert.equal(existsSync(onboardingPaths(cliOnlyDir).workbenchStateFile), false)

  // Verify C: cli-plus-workbench works with headless daemon (no UI) + workbench state persisted
  const wbStatus = await getDaemonStatus(wbOnlyDir)
  assert.equal(wbStatus.mode, 'headless')
  assert.equal(wbStatus.uiAttached, false)
  assert.equal(existsSync(onboardingPaths(wbOnlyDir).workbenchStateFile), true)

  // Verify D: attach-existing preserved 0600 console.json & existing workspace file, and re-open shows reentry-banner!
  assert.equal(readFileSync(join(attachDir, 'console.json'), 'utf8'), initialConsoleJson)
  assert.equal(readFileSync(join(existingWsDir, 'preserve-me.txt'), 'utf8'), 'keep-existing-workspace')

  const reentryServer = await startGuiOnboardingServer({
    stateDir: attachDir,
    config: fixture.config,
    configFile: fixture.configFile,
    uiSourceDir: DEFAULT_DIST_UI_DIR,
  })
  t.after(() => reentryServer.close())
  const reentryRes = await runPythonPlaywright(
    `
import json, os
from playwright.sync_api import sync_playwright
payload = json.loads(os.environ["GUI_ONB_PAYLOAD"])
with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page()
    page.goto(payload["reentryUrl"], wait_until="networkidle")
    page.get_by_test_id("reentry-banner").wait_for(state="visible")
    b.close()
    print(json.dumps({"ok": True}))
`,
    { reentryUrl: reentryServer.launchUrl },
  )
  assert.equal(reentryRes.code, 0, `Reentry check failed: ${reentryRes.stderr}`)

  // Verify E: checkpoint removed after resume completion
  assert.equal(existsSync(onboardingPaths(resumeDir).checkpointFile), false)
  const resumedStatus = await getDaemonStatus(resumeDir)
  assert.equal(resumedStatus.running, true)
  assertNoSecretsInStateDir(resumeDir)
})

test('Gate 2 regressions: fail closed on empty config.keys, workbench Host/URI hardening, and package.json dist-onboarding packaging', async t => {
  // 1. package.json files must include dist-onboarding
  const pkgJson = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  )
  assert.ok(Array.isArray(pkgJson.files) && pkgJson.files.includes('dist-onboarding'))

  // 2. Empty config.keys must fail closed with UNVERIFIED_ARTIFACT in /api/import-bundle and /api/import-bundle-path
  const fixture = makeSignedDataBundle(t)
  const stateDir = join(fixture.dir, 'state-empty-keys')
  const serverNoKeys = await startGuiOnboardingServer({
    stateDir,
    config: { keys: {}, engines: fixture.config.engines },
    uiSourceDir: DEFAULT_DIST_UI_DIR,
  })
  t.after(() => serverNoKeys.close())

  const sessRes = await fetch(serverNoKeys.origin + '/api/session', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + serverNoKeys.nonce },
  })
  const { token } = await sessRes.json()

  const uploadRes = await fetch(serverNoKeys.origin + '/api/import-bundle', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + token,
      'content-type': 'application/octet-stream',
      'x-bundle-filename': 'offline-data-bundle.json',
    },
    body: readFileSync(fixture.bundlePath),
  })
  assert.equal(uploadRes.status, 400)
  const uploadBody = await uploadRes.json()
  assert.equal(uploadBody.code, 'UNVERIFIED_ARTIFACT')

  const pathImportRes = await fetch(serverNoKeys.origin + '/api/import-bundle-path', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ bundlePath: fixture.bundlePath }),
  })
  assert.equal(pathImportRes.status, 400)
  const pathImportBody = await pathImportRes.json()
  assert.equal(pathImportBody.code, 'UNVERIFIED_ARTIFACT')
  assert.equal(existsSync(stateDir), false)

  // 3. startWorkbenchStaticServer enforces exact Host match and handles malformed % URI cleanly (400)
  const wbDir = join(fixture.dir, 'wb-dist')
  mkdirSync(wbDir, { recursive: true })
  writeFileSync(join(wbDir, 'index.html'), '<!doctype html><html><body>OK</body></html>\n')
  const wbServer = await startWorkbenchStaticServer({ workbenchDir: wbDir })
  t.after(() => wbServer.close())

  const okRes = await fetch(wbServer.url)
  assert.equal(okRes.status, 200)

  const wbUrl = new URL(wbServer.origin)
  const http = await import('node:http')

  const spoofHostRes = await new Promise((resolveReq, rejectReq) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: Number(wbUrl.port),
        path: '/index.html',
        method: 'GET',
        headers: { Host: `127.0.0.1:${wbUrl.port}.evil.com` },
      },
      res => {
        res.resume()
        res.on('end', () => resolveReq(res.statusCode))
      },
    )
    req.on('error', rejectReq)
    req.end()
  })
  assert.equal(spoofHostRes, 403)

  const badUriRes = await fetch(wbServer.origin + '/%E0%A4%A')
  assert.equal(badUriRes.status, 400)
  assert.equal((await badUriRes.json()).error, 'INVALID_REQUEST')
})
