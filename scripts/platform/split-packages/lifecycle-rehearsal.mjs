#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { validateChannelIsolation } from '../../../packages/platform-contracts/dist/index.js'
import { computeUiBundleDigest, inspectUiInstallation } from '../../../packages/gateway-packages/src/uiInstall.mjs'
import { requestConsole, startConsole, stopDaemon } from '../../../packages/gateway-console/src/index.mjs'
import {
  DEFAULT_DIST_UI_DIR,
  DEFAULT_PUBLISHER,
  SPLIT_SCHEMA_VERSION,
  computeBundleDigest,
  packSplitRelease,
  packTarGz,
  resolveCandidateSha,
  sha256Hex,
} from './pack-split.mjs'
import { assertCliHasZeroUiAssets, extractAndVerifySplitArchive } from './verify-split.mjs'

import {
  collectRegularFiles,
  inspectWorkbenchInstallation,
  installWorkbench,
  planWorkbenchInstall,
  recoverWorkbench,
  removeWorkbench,
  rollbackWorkbench,
  wbCheck,
  workbenchStatePaths,
} from '../../../packages/gateway-console/src/workbenchInstall.mjs'
export * from '../../../packages/gateway-console/src/workbenchInstall.mjs'

const execFileAsync = promisify(execFile)
const __dirname = dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = resolve(__dirname, '../../..')
export const LIVE_CONSOLE_BIN = join(REPO_ROOT, 'packages/gateway-console/bin/console.mjs')

export function fetchNoKeepAlive(url, init = {}) {
  const headers = new Headers(init.headers ?? {})
  if (!headers.has('connection')) headers.set('connection', 'close')
  return fetch(url, { ...init, headers })
}

export async function startWorkbenchStaticServer({ stateDir, hostCompat = {} } = {}) {
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: 'METHOD_NOT_ALLOWED' }))
    }

    const inspected = inspectWorkbenchInstallation(stateDir, { verify: true, hostCompat })
    if (!inspected.installed) {
      res.writeHead(404, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: 'WORKBENCH_NOT_INSTALLED' }))
    }
    if (!inspected.verified || !inspected.assetsByPath) {
      res.writeHead(403, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: inspected.error ?? 'DIGEST_MISMATCH' }))
    }

    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    const rel = reqUrl.pathname === '/' ? 'index.html' : reqUrl.pathname.replace(/^\/+/, '')
    const asset = inspected.assetsByPath.get(rel)
    if (!asset) {
      res.writeHead(404, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: 'NOT_FOUND' }))
    }

    try {
      const stat = lstatSync(asset.absPath, { throwIfNoEntry: false })
      wbCheck(Boolean(stat) && stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, 'DIGEST_MISMATCH', 'Unsafe slot asset')
      const bytes = readFileSync(asset.absPath)
      wbCheck(bytes.length === asset.size && sha256Hex(bytes) === asset.sha256, 'DIGEST_MISMATCH', `Asset tampered: ${rel}`)
      res.writeHead(200, { 'content-type': asset.contentType })
      return res.end(req.method === 'HEAD' ? undefined : bytes)
    } catch (error) {
      res.writeHead(403, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: error?.code ?? 'DIGEST_MISMATCH' }))
    }
  })

  server.keepAliveTimeout = 60_000
  server.headersTimeout = 65_000

  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
  const port = server.address().port
  return {
    origin: `http://127.0.0.1:${port}`,
    port,
    close: () =>
      new Promise(resolveClose => {
        server.close(resolveClose)
        server.closeAllConnections?.()
      }),
  }
}

function buildFilesListForDir(rootDir) {
  const files = []
  for (const rel of collectRegularFiles(rootDir)) {
    const abs = join(rootDir, ...rel.split('/'))
    const bytes = readFileSync(abs)
    const stat = lstatSync(abs)
    files.push({
      path: rel,
      size: bytes.length,
      sha256: sha256Hex(bytes),
      executable: (stat.mode & 0o111) !== 0,
    })
  }
  return files
}

export function resignSplitArtifactDirectory(artifactDir, manifest, { publisher = DEFAULT_PUBLISHER, signingKey }) {
  const { privateKey, publicKey } = signingKey
  const payloadDir = join(artifactDir, 'payload')
  const payloadFiles = buildFilesListForDir(payloadDir).map(f => ({ ...f, path: `payload/${f.path}` }))
  manifest.files = payloadFiles
  manifest.bundleDigest = computeBundleDigest(payloadFiles)

  const manifestText = JSON.stringify(manifest, null, 2) + '\n'
  const manifestBytes = Buffer.from(manifestText, 'utf8')
  const sigEnvelope = {
    schemaVersion: SPLIT_SCHEMA_VERSION,
    algorithm: 'ed25519',
    publisher,
    keyId: sha256Hex(publicKey.export({ type: 'spki', format: 'der' })),
    manifestSha256: sha256Hex(manifestBytes),
    payload: manifestText,
    signature: sign(null, manifestBytes, privateKey).toString('base64'),
  }
  writeFileSync(join(artifactDir, 'split-manifest.json'), manifestBytes, { mode: 0o644 })
  writeFileSync(join(artifactDir, 'split-manifest.sig.json'), JSON.stringify(sigEnvelope, null, 2) + '\n', { mode: 0o644 })

  const allFiles = buildFilesListForDir(artifactDir).filter(f => f.path !== 'SHA256SUMS')
  writeFileSync(
    join(artifactDir, 'SHA256SUMS'),
    allFiles.map(f => `${f.sha256}  ${f.path}\n`).join(''),
    { mode: 0o644 },
  )
  return manifest
}

export function buildManagementUiUpgradeSource(
  outDir,
  {
    baseDistUiDir = DEFAULT_DIST_UI_DIR,
    version = '2.1.1',
    apiVersions = [1],
    minApiVersion = Math.min(...apiVersions),
    maxApiVersion = Math.max(...apiVersions),
    extraAppJsTail = '',
  } = {},
) {
  rmSync(outDir, { recursive: true, force: true })
  cpSync(baseDistUiDir, outDir, { recursive: true })

  let appJs = readFileSync(join(outDir, 'app.js'), 'utf8')
  appJs = appJs.replace(/version:\s*'2\.1\.0'/, `version: ${JSON.stringify(version)}`)
  if (apiVersions.join(',') !== '1') {
    appJs = appJs
      .replace(/minVersion:\s*1,/, `minVersion: ${minApiVersion},`)
      .replace(/maxVersion:\s*1,/, `maxVersion: ${maxApiVersion},`)
      .replace(/supportedVersions:\s*Object\.freeze\(\[1\]\),/, `supportedVersions: Object.freeze(${JSON.stringify(apiVersions)}),`)
  }
  if (extraAppJsTail) {
    appJs += '\n' + extraAppJsTail + '\n'
  }
  writeFileSync(join(outDir, 'app.js'), appJs, { mode: 0o644 })

  const manifest = JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8'))
  manifest.version = version
  manifest.managementApiCompat = {
    ...manifest.managementApiCompat,
    minVersion: minApiVersion,
    maxVersion: maxApiVersion,
    supportedVersions: [...apiVersions],
    range: `>=${minApiVersion} <${maxApiVersion + 1}`,
  }
  for (const asset of manifest.assets) {
    const bytes = readFileSync(join(outDir, ...asset.path.split('/')))
    asset.size = bytes.length
    asset.sha256 = sha256Hex(bytes)
  }
  manifest.bundleDigest = computeUiBundleDigest(manifest.assets)
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o644 })
  return { dir: outDir, manifest }
}

export async function buildWorkbenchUpgradeArtifact(
  outDir,
  {
    baseArtifactDir,
    version = '2.1.1',
    signingKey,
    publisher = DEFAULT_PUBLISHER,
    businessRpcVersions = [1],
    minHostVersion = '2.1.0',
    maxHostVersion = '2.1.99',
    permissions = ['read', 'write'],
    forbidsManagementPrivileges = true,
    injectForbiddenMarker = false,
  } = {},
) {
  const artifactDir = join(outDir, 'union-workbench')
  rmSync(artifactDir, { recursive: true, force: true })
  cpSync(baseArtifactDir, artifactDir, { recursive: true })

  const payloadDir = join(artifactDir, 'payload')
  let html = readFileSync(join(payloadDir, 'index.html'), 'utf8')
  html = html.replace(
    '</head>',
    `  <meta name="workbench-version" content="${version}" />\n</head>`,
  )
  if (injectForbiddenMarker) {
    html += '\n<!-- console.json management-admin leak -->\n'
  }
  writeFileSync(join(payloadDir, 'index.html'), html, { mode: 0o644 })

  const wbManifestPath = join(payloadDir, 'workbench-manifest.json')
  const wbManifest = JSON.parse(readFileSync(wbManifestPath, 'utf8'))
  wbManifest.version = version
  wbManifest.permissions = [...permissions]
  wbManifest.forbidsManagementPrivileges = forbidsManagementPrivileges
  wbManifest.gatewayClientCompat = {
    ...wbManifest.gatewayClientCompat,
    minVersion: Math.min(...businessRpcVersions),
    maxVersion: Math.max(...businessRpcVersions),
    supportedVersions: [...businessRpcVersions],
    range: `>=${Math.min(...businessRpcVersions)} <${Math.max(...businessRpcVersions) + 1}`,
  }
  wbManifest.hostApiCompat = {
    ...wbManifest.hostApiCompat,
    minVersion: minHostVersion,
    maxVersion: maxHostVersion,
    range: `>=${minHostVersion} <3.0.0`,
  }
  for (const asset of wbManifest.assets) {
    const bytes = readFileSync(join(payloadDir, ...asset.path.split('/')))
    asset.size = bytes.length
    asset.sha256 = sha256Hex(bytes)
  }
  wbManifest.bundleDigest = computeUiBundleDigest(wbManifest.assets)
  writeFileSync(wbManifestPath, JSON.stringify(wbManifest, null, 2) + '\n', { mode: 0o644 })

  const splitManifest = JSON.parse(readFileSync(join(artifactDir, 'split-manifest.json'), 'utf8'))
  splitManifest.version = version
  splitManifest.publisher = publisher
  splitManifest.workbenchBundleDigest = wbManifest.bundleDigest
  splitManifest.compat = {
    ...splitManifest.compat,
    gatewayClientCompat: wbManifest.gatewayClientCompat,
    hostApiCompat: wbManifest.hostApiCompat,
  }
  splitManifest.ownership = {
    ...splitManifest.ownership,
    forbidsManagementPrivileges,
    businessPermissions: [...permissions],
  }

  resignSplitArtifactDirectory(artifactDir, splitManifest, { publisher, signingKey })
  const archive = packTarGz(artifactDir, join(outDir, 'union-workbench.tar.gz'))
  return { artifactDir, manifest: splitManifest, workbenchManifest: wbManifest, archive }
}

async function runCli(binPath, args, { cwd, env } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [binPath, ...args], {
      cwd,
      env: { ...process.env, ...env },
      maxBuffer: 10 * 1024 * 1024,
    })
    return {
      code: 0,
      stdout: stdout.trim(),
      stderr: stderr.trim(),
      json: stdout.trim() ? JSON.parse(stdout.trim()) : null,
    }
  } catch (error) {
    let errorJson = null
    try {
      if (error.stderr?.trim()) errorJson = JSON.parse(error.stderr.trim().split('\n').at(-1))
    } catch {
      /* ignore */
    }
    return {
      code: error.code ?? 1,
      stdout: error.stdout?.trim() ?? '',
      stderr: error.stderr?.trim() ?? '',
      errorJson,
    }
  }
}

async function runShellCli(cliBin, args, { cwd, env } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(cliBin, args, {
      cwd,
      env,
      maxBuffer: 10 * 1024 * 1024,
    })
    return {
      code: 0,
      stdout: stdout.trim(),
      stderr: stderr.trim(),
      json: stdout.trim() ? JSON.parse(stdout.trim()) : null,
    }
  } catch (error) {
    let errorJson = null
    try {
      if (error.stderr?.trim()) errorJson = JSON.parse(error.stderr.trim().split('\n').at(-1))
    } catch {
      /* ignore */
    }
    return {
      code: error.code ?? 1,
      stdout: error.stdout?.trim() ?? '',
      stderr: error.stderr?.trim() ?? '',
      errorJson,
    }
  }
}

const PLAYWRIGHT_DRIVER_PY = `
import json
import sys
from playwright.sync_api import sync_playwright

def handle_cmd(browser, state, cmd):
    op = cmd["op"]
    if op == "workbench_init_v210":
        wb_origin = cmd["origin"]
        ctx = browser.new_context(viewport={"width": 1360, "height": 860})
        ctx.route("http://127.0.0.1:47290/**", lambda route: route.abort())
        page = ctx.new_page()
        page_errors = []
        console_errors = []
        external_reqs = []
        def on_req(req):
            if not req.url.startswith(wb_origin) and not req.url.startswith(("data:", "blob:", "http://127.0.0.1:47290")):
                external_reqs.append(req.url)
        def on_console(msg):
            if msg.type == "error":
                t = msg.text
                if "127.0.0.1:47290" in t or "ERR_CONNECTION_REFUSED" in t or "ERR_FAILED" in t or "status of 404" in t:
                    return
                console_errors.append(t)
        page.on("request", on_req)
        page.on("pageerror", lambda e: page_errors.append(str(e)))
        page.on("console", on_console)
        page.goto(wb_origin + "/index.html", wait_until="networkidle")
        page.get_by_test_id("first-launch-handoff").wait_for(state="visible", timeout=15000)
        assert page.get_by_test_id("onelook-attribution-footer").is_visible()
        assert page.locator('meta[name="workbench-version"]').count() == 0
        page.get_by_test_id("handoff-complete-btn").click()
        page.get_by_test_id("first-launch-handoff").wait_for(state="hidden")
        page.get_by_test_id("sample-table-btn").click()
        page.get_by_test_id("table-doc-workspace").wait_for(state="visible")
        assert page.get_by_test_id("doc-tab-table-union-sample-table").is_visible()
        assert not page_errors, page_errors
        assert not console_errors, console_errors
        assert not external_reqs, external_reqs
        state["wb_ctx"] = ctx
        state["wb_page"] = page
        state["wb_errors"] = page_errors
        state["wb_console_errors"] = console_errors
        state["wb_external"] = external_reqs
        return {"ok": True, "versionMeta": None, "tabs": ["table:union-sample-table"]}

    if op == "workbench_verify_v211":
        page = state["wb_page"]
        page.reload(wait_until="networkidle")
        assert page.locator('meta[name="workbench-version"]').get_attribute("content") == "2.1.1"
        page.get_by_test_id("doc-tab-table-union-sample-table").wait_for(state="visible", timeout=15000)
        page.keyboard.press("Alt+h")
        page.get_by_test_id("workbench-launcher").wait_for(state="visible")
        page.get_by_test_id("sample-literature-btn").click()
        page.get_by_test_id("literature-doc-workspace").wait_for(state="visible")
        assert page.get_by_test_id("doc-tab-literature-union-sample-literature").is_visible()
        assert not state["wb_errors"], state["wb_errors"]
        assert not state["wb_console_errors"], state["wb_console_errors"]
        assert not state["wb_external"], state["wb_external"]
        return {"ok": True, "versionMeta": "2.1.1", "tabs": ["table:union-sample-table", "literature:union-sample-literature"]}

    if op == "workbench_check_status":
        resp = state["wb_ctx"].request.get(cmd["origin"] + cmd.get("path", "/index.html"))
        body = None
        try:
            body = resp.json()
        except Exception:
            body = resp.text()
        return {"ok": True, "status": resp.status, "body": body}

    if op == "workbench_verify_recovered":
        page = state["wb_page"]
        page.reload(wait_until="networkidle")
        assert page.locator('meta[name="workbench-version"]').count() == 0
        page.get_by_test_id("doc-tab-table-union-sample-table").wait_for(state="visible", timeout=15000)
        page.get_by_test_id("doc-tab-literature-union-sample-literature").wait_for(state="visible", timeout=15000)
        page.get_by_test_id("doc-tab-table-union-sample-table").click()
        page.get_by_test_id("table-doc-workspace").wait_for(state="visible")
        page.get_by_test_id("doc-tab-literature-union-sample-literature").click()
        page.get_by_test_id("literature-doc-workspace").wait_for(state="visible")
        assert not state["wb_errors"], state["wb_errors"]
        assert not state["wb_console_errors"], state["wb_console_errors"]
        assert not state["wb_external"], state["wb_external"]
        return {"ok": True, "recoveredVersion": "2.1.0", "tabsRecovered": ["table:union-sample-table", "literature:union-sample-literature"]}

    if op == "mgmt_verify_connected":
        link_url = cmd["linkUrl"]
        origin = cmd["origin"]
        expected_version = cmd["expectedVersion"]
        ctx = browser.new_context(viewport={"width": 1360, "height": 860})
        page = ctx.new_page()
        page_errors = []
        external_reqs = []
        page.on("request", lambda req: external_reqs.append(req.url) if not req.url.startswith(origin) and not req.url.startswith(("data:", "blob:")) else None)
        page.on("pageerror", lambda e: page_errors.append(str(e)))
        page.goto(link_url, wait_until="networkidle")
        panel = page.locator("#state-panel")
        panel.wait_for(state="visible", timeout=15000)
        page.wait_for_function(
            "() => ['connected', 'degraded'].includes(document.querySelector('#state-panel')?.dataset?.uiState || '')",
            timeout=10000,
        )
        ui_state = panel.get_attribute("data-ui-state")
        api_tag = page.locator(".api-tag").inner_text()
        assert f"UI v{expected_version}" in api_tag, api_tag
        page.get_by_text("UniDataEngine", exact=True).first.wait_for(state="visible")
        page.get_by_text("UniFlowEngine", exact=True).first.wait_for(state="visible")
        page.get_by_role("tab", name="权限", exact=True).click()
        grants_panel = page.locator("article", has_text="当前授权")
        grants_panel.wait_for(state="visible")
        grants_text = grants_panel.inner_text()
        assert "local" in grants_text, grants_text
        assert "storage.resources.storeText" in grants_text, grants_text
        assert "storage.resources.snapshot" not in grants_text, f"Revoked operation leaked into grants UI: {grants_text}"
        assert "g-revoke-me" not in grants_text, grants_text
        assert not page_errors, page_errors
        assert not external_reqs, external_reqs
        ctx.close()
        return {"ok": True, "uiState": ui_state, "apiTag": api_tag, "activeUserVisible": "local", "revokedOpAbsent": "storage.resources.snapshot"}

    if op == "mgmt_check_corrupted":
        origin = cmd["origin"]
        ctx = browser.new_context(viewport={"width": 1360, "height": 860})
        r_asset = ctx.request.get(origin + "/app.js")
        asset_body = r_asset.json()
        r_index = ctx.request.get(origin + "/")
        index_body = r_index.json()
        r_health = ctx.request.get(origin + "/health")
        health_body = r_health.json()
        ctx.close()
        return {
            "ok": True,
            "corruptedAssetStatus": r_asset.status,
            "corruptedAssetError": asset_body.get("error"),
            "detachedIndexStatus": r_index.status,
            "detachedIndexError": index_body.get("error"),
            "healthMode": health_body.get("mode"),
            "healthUiAttached": health_body.get("uiAttached"),
            "healthUiReason": health_body.get("capabilities", {}).get("ui", {}).get("reason"),
        }

    raise ValueError(f"Unknown op: {op}")

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    state = {}
    try:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            cmd = json.loads(line)
            if cmd.get("op") == "quit":
                print(json.dumps({"ok": True}), flush=True)
                break
            try:
                res = handle_cmd(browser, state, cmd)
                print(json.dumps(res), flush=True)
            except Exception as exc:
                print(json.dumps({"ok": False, "error": str(exc)}), flush=True)
    finally:
        for key in ("wb_ctx",):
            if key in state:
                try:
                    state[key].close()
                except Exception:
                    pass
        browser.close()
`

export function startPlaywrightSession() {
  const proc = spawn('python3', ['-I', '-B', '-c', PLAYWRIGHT_DRIVER_PY], {
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const rl = createInterface({ input: proc.stdout })
  let stderr = ''
  proc.stderr.setEncoding('utf8').on('data', chunk => {
    stderr += chunk
  })
  const pending = []
  rl.on('line', line => {
    const next = pending.shift()
    if (!next) return
    try {
      const parsed = JSON.parse(line)
      if (!parsed.ok) next.reject(new Error(`Playwright check failed: ${parsed.error}`))
      else next.resolve(parsed)
    } catch (err) {
      next.reject(err)
    }
  })
  proc.on('exit', code => {
    while (pending.length) {
      pending.shift().reject(new Error(`Playwright driver exited (${code}): ${stderr}`))
    }
  })

  function send(cmd) {
    return new Promise((resolveCmd, rejectCmd) => {
      pending.push({ resolve: resolveCmd, reject: rejectCmd })
      proc.stdin.write(JSON.stringify(cmd) + '\n')
    })
  }

  return {
    send,
    async close() {
      try {
        await send({ op: 'quit' })
      } catch {
        /* ignore */
      }
      rl.close()
      if (proc.exitCode === null) proc.kill('SIGTERM')
    },
  }
}

async function callRpc(client, ns, method, params, idempotencyKey) {
  const res = await fetchNoKeepAlive(client.url + '/rpc', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + client.token,
    },
    body: JSON.stringify({
      ns,
      method,
      params,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      auth: { token: client.token },
    }),
  })
  return res.json()
}

export async function runSplitUiWorkbenchLifecycleRehearsal({
  outDir,
  candidateSha,
  withPlaywright = true,
  hostCompat = { hostVersion: '2.1.0', supportedManagementApiVersions: [1], supportedBusinessRpcVersions: [1] },
} = {}) {
  const work = outDir ? resolve(outDir) : mkdtempSync(join(tmpdir(), 'union-split-ui-lifecycle-'))
  mkdirSync(work, { recursive: true, mode: 0o755 })
  const createdTemp = !outDir

  const trustedKey = generateKeyPairSync('ed25519')
  const attackerKey = generateKeyPairSync('ed25519')
  const keys = { [DEFAULT_PUBLISHER]: trustedKey.publicKey }
  const resolvedSha = resolveCandidateSha(candidateSha)

  const releaseV210Dir = join(work, 'release-v210')
  const uiV211Dir = join(work, 'ui-v211-src')
  const uiIncompatDir = join(work, 'ui-incompat-src')
  const uiPoisonDir = join(work, 'ui-poison-src')
  const uiTamperDir = join(work, 'ui-tamper-archive')
  const wbV211Out = join(work, 'wb-v211-out')
  const wbIncompatRpcOut = join(work, 'wb-incompat-rpc')
  const wbIncompatHostOut = join(work, 'wb-incompat-host')
  const wbEscalateOut = join(work, 'wb-escalate')
  const wbForgedOut = join(work, 'wb-forged')
  const cliRoot = join(work, 'cli-root')
  const uiV210Extract = join(work, 'ui-v210-extract')
  const wbV210Extract = join(work, 'wb-v210-extract')
  const stateDir = join(work, 'console-state')

  const env = {
    HOME: join(work, 'fake-home'),
    TMPDIR: join(work, 'fake-tmp'),
    PATH: join(work, 'empty-path'),
    UNI_NODE_BIN: process.execPath,
    UNI_CONSOLE_STATE_DIR: stateDir,
  }
  mkdirSync(env.HOME, { recursive: true })
  mkdirSync(env.TMPDIR, { recursive: true })

  const cliBin = join(cliRoot, 'payload/unigateway')
  let wbServer = null
  let pw = null
  let daemonStopped = false

  const evidence = {
    candidateSha: resolvedSha,
    versions: {
      cli: '2.1.0',
      managementUi: ['2.1.0', '2.1.1'],
      workbench: ['2.1.0', '2.1.1'],
    },
    positiveChecks: [],
    negativeChecks: [],
    playwright: { enabled: withPlaywright, checks: {} },
    invariants: {
      revokedGrantNeverRestored: false,
      invalidatedSessionsStayRejected: false,
      enginesAndCliUninterrupted: false,
      workspaceDataPreservedAcrossRemovals: false,
    },
  }

  try {
    // 1. Build v2.1.0 signed split artifacts + v2.1.1 independent UI & Workbench upgrades
    const packedV210 = await packSplitRelease({
      outDir: releaseV210Dir,
      candidateSha: resolvedSha,
      signingKey: trustedKey,
      rehearsal: true,
    })

    const uiV211 = buildManagementUiUpgradeSource(uiV211Dir, { version: '2.1.1' })
    buildManagementUiUpgradeSource(uiIncompatDir, { version: '2.2.0', apiVersions: [2] })
    buildManagementUiUpgradeSource(uiPoisonDir, {
      version: '2.1.9',
      extraAppJsTail: 'const stolen = "management-admin"; const cfg = "console.json";',
    })

    const wbV211 = await buildWorkbenchUpgradeArtifact(wbV211Out, {
      baseArtifactDir: join(releaseV210Dir, 'union-workbench'),
      version: '2.1.1',
      signingKey: trustedKey,
    })
    await buildWorkbenchUpgradeArtifact(wbIncompatRpcOut, {
      baseArtifactDir: join(releaseV210Dir, 'union-workbench'),
      version: '2.2.0',
      signingKey: trustedKey,
      businessRpcVersions: [2],
    })
    await buildWorkbenchUpgradeArtifact(wbIncompatHostOut, {
      baseArtifactDir: join(releaseV210Dir, 'union-workbench'),
      version: '2.2.1',
      signingKey: trustedKey,
      minHostVersion: '3.0.0',
      maxHostVersion: '3.9.9',
    })
    await buildWorkbenchUpgradeArtifact(wbEscalateOut, {
      baseArtifactDir: join(releaseV210Dir, 'union-workbench'),
      version: '2.1.9',
      signingKey: trustedKey,
      permissions: ['read', 'write', 'local-admin'],
      forbidsManagementPrivileges: false,
      injectForbiddenMarker: true,
    })
    await buildWorkbenchUpgradeArtifact(wbForgedOut, {
      baseArtifactDir: join(releaseV210Dir, 'union-workbench'),
      version: '2.1.8',
      signingKey: attackerKey,
    })

    // Extract & verify pure CLI + v2.1.0 Management UI + v2.1.0 Workbench
    const cliExtracted = extractAndVerifySplitArchive(join(releaseV210Dir, 'unigateway-cli.tar.gz'), cliRoot, {
      keys,
      hostCompat,
    })
    assert.equal(cliExtracted.verified, true)
    assertCliHasZeroUiAssets(cliRoot, cliExtracted.manifest)

    const uiV210Extracted = extractAndVerifySplitArchive(join(releaseV210Dir, 'unigateway-ui.tar.gz'), uiV210Extract, {
      keys,
      hostCompat,
    })
    assert.equal(uiV210Extracted.verified, true)

    const wbV210Extracted = extractAndVerifySplitArchive(join(releaseV210Dir, 'union-workbench.tar.gz'), wbV210Extract, {
      keys,
      hostCompat,
    })
    assert.equal(wbV210Extracted.verified, true)

    // 2. Start headless CLI daemon + install dual engines + seed grants & workspace data + REVOKE one grant
    const quick = await runShellCli(cliBin, ['quickstart', '--profile', 'research', '--yes', '--json'], { cwd: work, env })
    assert.equal(quick.code, 0, quick.stderr)
    assert.equal(quick.json.daemon.mode, 'headless')
    assert.equal(quick.json.daemon.uiAttached, false)
    const initialInstanceId = quick.json.daemon.instanceId
    const initialPid = quick.json.daemon.pid

    // Active grants for local + temporary grant g-revoke-me that succeeds first and is then REVOKED
    const localScope = { userId: 'local', workspaceId: 'local' }
    const localActor = { ...localScope, entry: 'workflow' }
    assert.equal(
      (await runShellCli(cliBin, ['grant', JSON.stringify({ ...localScope, id: 'g-store', operationId: 'storage.resources.storeText', permissions: ['write'] })], { cwd: work, env })).code,
      0,
    )
    assert.equal(
      (await runShellCli(cliBin, ['grant', JSON.stringify({ ...localScope, id: 'g-search', operationId: 'storage.resources.search', permissions: ['read'] })], { cwd: work, env })).code,
      0,
    )
    assert.equal(
      (await runShellCli(cliBin, ['grant', JSON.stringify({ ...localScope, id: 'g-revoke-me', operationId: 'storage.resources.snapshot', permissions: ['read'] })], { cwd: work, env })).code,
      0,
    )

    const aliceClientFile = join(work, 'alice-client.json')
    assert.equal((await runShellCli(cliBin, ['client', JSON.stringify(localActor), '--output', aliceClientFile], { cwd: work, env })).code, 0)
    const aliceClient = JSON.parse(readFileSync(aliceClientFile, 'utf8'))

    const seedWrite = await callRpc(aliceClient, 'storage.resources', 'storeText', {
      key: 'lifecycle-doc-v1',
      title: 'Lifecycle Baseline Doc',
      body: 'baseline data before UI installs',
      expectedRevision: '',
    }, 'lifecycle-seed-1')
    assert.equal(seedWrite.ok, true, JSON.stringify(seedWrite))
    const preRevokeSnapshot = await callRpc(aliceClient, 'storage.resources', 'snapshot', {
      id: seedWrite.result.id,
      revision: seedWrite.result.revision,
    })
    assert.equal(preRevokeSnapshot.ok, true, JSON.stringify(preRevokeSnapshot))

    const revokeRes = await runShellCli(cliBin, ['revoke', 'g-revoke-me'], { cwd: work, env })
    assert.equal(revokeRes.code, 0, revokeRes.stderr)
    assert.equal(revokeRes.json.revoked, true)

    const assertGrantsInvariant = async stage => {
      const gRes = await runShellCli(cliBin, ['grants'], { cwd: work, env })
      assert.equal(gRes.code, 0, `${stage}: grants read failed`)
      const ids = gRes.json.map(g => g.id)
      assert.ok(ids.includes('g-store') && ids.includes('g-search'), `${stage}: active grants missing`)
      assert.ok(!ids.includes('g-revoke-me'), `${stage}: revoked grant g-revoke-me MUST NOT be restored!`)

      const revokedCall = await callRpc(aliceClient, 'storage.resources', 'snapshot', {
        id: seedWrite.result.id,
        revision: seedWrite.result.revision,
      })
      assert.equal(revokedCall.ok, false, `${stage}: revoked snapshot grant must fail`)
      assert.equal(revokedCall.error?.code, 'FORBIDDEN')
    }

    const assertEnginesUninterrupted = async stage => {
      const st = await runShellCli(cliBin, ['status'], { cwd: work, env })
      assert.equal(st.code, 0, `${stage}: status failed`)
      assert.equal(st.json.instanceId, initialInstanceId, `${stage}: daemon instanceId changed!`)
      assert.equal(st.json.pid, initialPid, `${stage}: daemon PID changed!`)
      const probeFlow = await runShellCli(cliBin, ['probe', 'uniflowengine', '--strict'], { cwd: work, env })
      assert.equal(probeFlow.code, 0, `${stage}: uniflowengine probe failed`)
      assert.equal(probeFlow.json.status, 'ready')
    }

    await assertGrantsInvariant('baseline-headless')
    evidence.positiveChecks.push('headless_dual_engines_and_grants_baseline')

    // 3. Independently install ONLY unigateway.management-ui v2.1.0 (union.workbench stays uninstalled)
    const uiInstallV210 = await runShellCli(cliBin, ['ui', 'install', join(uiV210Extract, 'payload'), '--yes'], { cwd: work, env })
    assert.equal(uiInstallV210.code, 0, uiInstallV210.stderr)
    assert.equal(uiInstallV210.json.version, '2.1.0')
    assert.equal(inspectWorkbenchInstallation(stateDir, { verify: false }).installed, false)
    await assertGrantsInvariant('after-ui-2.1.0-install')
    await assertEnginesUninterrupted('after-ui-2.1.0-install')

    // Issue Management UI session + unused nonce before upgrading Management UI
    const linkV210 = await runShellCli(cliBin, ['link'], { cwd: work, env })
    const unusedLinkV210 = await runShellCli(cliBin, ['link'], { cwd: work, env })
    const mgmtOrigin = new URL(linkV210.json.url).origin
    const sessV210Resp = await fetchNoKeepAlive(mgmtOrigin + '/session', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + new URL(linkV210.json.url).hash.slice(1), origin: mgmtOrigin },
    })
    assert.equal(sessV210Resp.status, 200)
    const { token: mgmtSessV210 } = await sessV210Resp.json()

    // 4. Independently install ONLY union.workbench v2.1.0 (Management UI v2.1.0 & its session stay untouched!)
    const wbInstallV210 = installWorkbench({ stateDir, artifactDir: wbV210Extract, keys, hostCompat })
    assert.equal(wbInstallV210.version, '2.1.0')
    writeFileSync(
      join(workbenchStatePaths(stateDir).dataDir, 'workspace-notes.json'),
      JSON.stringify({ workspace: 'ws-alpha', notes: ['v2.1.0-note'] }),
      { mode: 0o600 },
    )
    wbServer = await startWorkbenchStaticServer({ stateDir, hostCompat })

    // Verify Management UI v2.1.0 session was NOT invalidated by Workbench installation
    assert.equal(
      (await fetchNoKeepAlive(mgmtOrigin + '/manage', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + mgmtSessV210, origin: mgmtOrigin, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'status', args: [] }),
      })).status,
      200,
    )
    evidence.positiveChecks.push('independent_install_ui_and_workbench_v2.1.0')

    if (withPlaywright) {
      pw = startPlaywrightSession()
      evidence.playwright.checks.workbenchInitV210 = await pw.send({
        op: 'workbench_init_v210',
        origin: wbServer.origin,
      })
    }

    // 5. Upgrade ONLY Management UI (2.1.0 -> 2.1.1) while union.workbench stays 2.1.0
    const uiUpgrade = await runShellCli(cliBin, ['ui', 'install', uiV211Dir, '--yes'], { cwd: work, env })
    assert.equal(uiUpgrade.code, 0, uiUpgrade.stderr)
    assert.equal(uiUpgrade.json.version, '2.1.1')
    assert.equal(uiUpgrade.json.invalidatedSessions, 1)
    assert.equal(inspectWorkbenchInstallation(stateDir, { verify: true, hostCompat }).version, '2.1.0')

    // Old Management UI session & unused nonce MUST be invalidated
    assert.equal(
      (await fetchNoKeepAlive(mgmtOrigin + '/manage', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + mgmtSessV210, origin: mgmtOrigin, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'status', args: [] }),
      })).status,
      401,
    )
    assert.equal(
      (await fetchNoKeepAlive(mgmtOrigin + '/session', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + new URL(unusedLinkV210.json.url).hash.slice(1), origin: mgmtOrigin },
      })).status,
      401,
    )
    evidence.invariants.invalidatedSessionsStayRejected = true
    await assertGrantsInvariant('after-ui-upgrade-2.1.1')
    await assertEnginesUninterrupted('after-ui-upgrade-2.1.1')
    evidence.positiveChecks.push('upgrade_management_ui_only_2.1.0_to_2.1.1')

    // 6. Negative tests on Management UI (corruption, incompatible API, privilege escalation, interrupted staging)
    // 6a. Archive/payload corruption + forged signature
    mkdirSync(uiTamperDir, { recursive: true })
    cpSync(join(uiV210Extract, 'payload'), uiTamperDir, { recursive: true })
    writeFileSync(join(uiTamperDir, 'app.js'), readFileSync(join(uiTamperDir, 'app.js'), 'utf8') + '\n// tampered\n')
    const badDigestInstall = await runShellCli(cliBin, ['ui', 'install', uiTamperDir, '--yes'], { cwd: work, env })
    assert.notEqual(badDigestInstall.code, 0)
    assert.equal(badDigestInstall.errorJson.error, 'DIGEST_MISMATCH')
    evidence.negativeChecks.push('management_ui_tampered_payload_rejected:DIGEST_MISMATCH')

    // 6b. Incompatible Management API v2
    const incompatInstall = await runShellCli(cliBin, ['ui', 'install', uiIncompatDir, '--yes'], { cwd: work, env })
    assert.notEqual(incompatInstall.code, 0)
    assert.equal(incompatInstall.errorJson.error, 'UNSUPPORTED_API_VERSION')
    evidence.negativeChecks.push('management_ui_incompatible_api_rejected:UNSUPPORTED_API_VERSION')

    // 6c. Hygiene / permission escalation + cross-package rejection + browser local-cli-only boundary
    const poisonInstall = await runShellCli(cliBin, ['ui', 'install', uiPoisonDir, '--yes'], { cwd: work, env })
    assert.notEqual(poisonInstall.code, 0)
    assert.equal(poisonInstall.errorJson.error, 'UNTRUSTED_UI_PACKAGE')
    const crossPkgInstall = await runShellCli(cliBin, ['ui', 'install', join(wbV210Extract, 'payload'), '--yes'], { cwd: work, env })
    assert.notEqual(crossPkgInstall.code, 0)
    assert.equal(crossPkgInstall.errorJson.error, 'UI_ASSETS_MISSING')

    const linkV211 = await runShellCli(cliBin, ['link'], { cwd: work, env })
    const { token: mgmtSessV211 } = await (
      await fetchNoKeepAlive(mgmtOrigin + '/session', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + new URL(linkV211.json.url).hash.slice(1), origin: mgmtOrigin },
      })
    ).json()
    const browserEscalateResp = await fetchNoKeepAlive(mgmtOrigin + '/manage', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + mgmtSessV211, origin: mgmtOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'ui.rollback', args: [{ confirm: true }], apiVersion: 1, callerSurface: 'browser-ui' }),
    })
    assert.equal(browserEscalateResp.status, 403)
    assert.equal((await browserEscalateResp.json()).error, 'LOCAL_CLI_ONLY')
    evidence.negativeChecks.push('management_ui_privilege_escalation_rejected:UNTRUSTED_UI_PACKAGE,LOCAL_CLI_ONLY')

    // 6d. Interrupted Management UI upgrade (incomplete staged bundle + unconfirmed plan) leaves v2.1.1 intact
    const partialUiDir = join(work, 'ui-partial-interrupted')
    mkdirSync(partialUiDir, { recursive: true })
    cpSync(uiV211Dir, partialUiDir, { recursive: true })
    unlinkSync(join(partialUiDir, 'style.css'))
    const interruptedUiInstall = await runShellCli(cliBin, ['ui', 'install', partialUiDir, '--yes'], { cwd: work, env })
    assert.notEqual(interruptedUiInstall.code, 0)
    assert.equal(interruptedUiInstall.errorJson.error, 'UI_ASSETS_MISSING')
    assert.equal((await runShellCli(cliBin, ['ui', 'status'], { cwd: work, env })).json.version, '2.1.1')
    evidence.negativeChecks.push('management_ui_interrupted_upgrade_preserves_active_slot')

    // 6e. Runtime slot corruption on active Management UI v2.1.1 -> 403 DIGEST_MISMATCH + safe headless fallback -> rollback recovers v2.1.0!
    const activeUiBeforeCorrupt = inspectUiInstallation(stateDir, { verify: true })
    assert.equal(activeUiBeforeCorrupt.version, '2.1.1')
    writeFileSync(join(activeUiBeforeCorrupt.slotDir, 'app.js'), '// runtime disk corruption\n')
    if (pw) {
      const corruptCheck = await pw.send({ op: 'mgmt_check_corrupted', origin: mgmtOrigin })
      assert.equal(corruptCheck.corruptedAssetStatus, 403)
      assert.equal(corruptCheck.corruptedAssetError, 'DIGEST_MISMATCH')
      assert.equal(corruptCheck.detachedIndexStatus, 404)
      assert.equal(corruptCheck.healthMode, 'headless')
      assert.equal(corruptCheck.healthUiAttached, false)
      assert.equal(corruptCheck.healthUiReason, 'DIGEST_MISMATCH')
      evidence.playwright.checks.mgmtCorruptedFallback = corruptCheck
    } else {
      const rAsset = await fetchNoKeepAlive(mgmtOrigin + '/app.js')
      assert.equal(rAsset.status, 403)
      assert.equal((await rAsset.json()).error, 'DIGEST_MISMATCH')
      assert.equal((await fetchNoKeepAlive(mgmtOrigin + '/')).status, 404)
    }
    // Invalidated v2.1.1 session stays rejected after corruption detach
    assert.equal(
      (await fetchNoKeepAlive(mgmtOrigin + '/manage', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + mgmtSessV211, origin: mgmtOrigin, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'status', args: [] }),
      })).status,
      401,
    )
    evidence.negativeChecks.push('management_ui_slot_corruption_403_DIGEST_MISMATCH_and_headless_fallback')

    // Rollback Management UI to v2.1.0 -> recovers live UI!
    const uiRollback = await runShellCli(cliBin, ['ui', 'rollback', '--yes'], { cwd: work, env })
    assert.equal(uiRollback.code, 0, uiRollback.stderr)
    assert.equal(uiRollback.json.version, '2.1.0')
    assert.equal(uiRollback.json.uiAttached, true)
    assert.equal(inspectWorkbenchInstallation(stateDir, { verify: true, hostCompat }).version, '2.1.0')
    await assertGrantsInvariant('after-ui-rollback-2.1.0')
    await assertEnginesUninterrupted('after-ui-rollback-2.1.0')
    evidence.positiveChecks.push('rollback_management_ui_recovers_to_2.1.0')

    // Verify recovered Management UI v2.1.0 renders cleanly in real Playwright & revoked grant is ABSENT
    if (pw) {
      const recoveredLink = await runShellCli(cliBin, ['link'], { cwd: work, env })
      assert.equal(recoveredLink.code, 0)
      evidence.playwright.checks.mgmtRecoveredV210 = await pw.send({
        op: 'mgmt_verify_connected',
        origin: mgmtOrigin,
        linkUrl: recoveredLink.json.url,
        expectedVersion: '2.1.0',
      })
    }

    // 7. Upgrade ONLY Union Workbench (2.1.0 -> 2.1.1) while Management UI stays at 2.1.0
    const linkStayV210 = await runShellCli(cliBin, ['link'], { cwd: work, env })
    const { token: mgmtStaySess } = await (
      await fetchNoKeepAlive(mgmtOrigin + '/session', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + new URL(linkStayV210.json.url).hash.slice(1), origin: mgmtOrigin },
      })
    ).json()

    const wbPlan211 = planWorkbenchInstall({ stateDir, artifactDir: wbV211.artifactDir, keys, hostCompat })
    const wbInstall211 = installWorkbench({
      stateDir,
      artifactDir: wbV211.artifactDir,
      keys,
      hostCompat,
      plan: wbPlan211,
      confirm: wbPlan211.planId,
    })
    assert.equal(wbInstall211.version, '2.1.1')
    assert.equal((await runShellCli(cliBin, ['ui', 'status'], { cwd: work, env })).json.version, '2.1.0')
    // Management UI session MUST remain alive when only Workbench upgrades
    assert.equal(
      (await fetchNoKeepAlive(mgmtOrigin + '/manage', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + mgmtStaySess, origin: mgmtOrigin, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'status', args: [] }),
      })).status,
      200,
    )
    // Seed new workbench data created under v2.1.1
    writeFileSync(
      join(workbenchStatePaths(stateDir).dataDir, 'workspace-notes-v211.json'),
      JSON.stringify({ workspace: 'ws-alpha', notes: ['v2.1.1-added-note'] }),
      { mode: 0o600 },
    )
    if (pw) {
      evidence.playwright.checks.workbenchVerifyV211 = await pw.send({
        op: 'workbench_verify_v211',
        origin: wbServer.origin,
      })
    }
    await assertGrantsInvariant('after-workbench-upgrade-2.1.1')
    await assertEnginesUninterrupted('after-workbench-upgrade-2.1.1')
    evidence.positiveChecks.push('upgrade_workbench_only_2.1.0_to_2.1.1')

    // 8. Negative tests on Union Workbench (forged sig, incompatible RPC/host, privilege escalation, interrupted upgrade, slot corruption)
    assert.throws(
      () => installWorkbench({ stateDir, artifactDir: join(wbForgedOut, 'union-workbench'), keys, hostCompat }),
      err => err.code === 'BAD_SIGNATURE',
    )
    assert.throws(
      () => installWorkbench({ stateDir, artifactDir: join(wbIncompatRpcOut, 'union-workbench'), keys, hostCompat }),
      err => err.code === 'UNSUPPORTED_API_VERSION',
    )
    assert.throws(
      () => installWorkbench({ stateDir, artifactDir: join(wbIncompatHostOut, 'union-workbench'), keys, hostCompat }),
      err => err.code === 'INCOMPATIBLE_HOST_VERSION',
    )
    assert.throws(
      () => installWorkbench({ stateDir, artifactDir: join(wbEscalateOut, 'union-workbench'), keys, hostCompat }),
      err => err.code === 'OWNERSHIP_VIOLATION',
    )
    // Channel isolation: Workbench business token cannot access /manage
    const bizManageReject = await fetchNoKeepAlive(mgmtOrigin + '/manage', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + aliceClient.token, origin: mgmtOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'status', args: [] }),
    })
    assert.equal(bizManageReject.status, 403)
    assert.throws(() => validateChannelIsolation('business-rpc', 'ui.install', 'business-session'), {
      code: 'BUSINESS_RPC_FORBIDDEN',
    })
    evidence.negativeChecks.push('workbench_forged_sig_incompat_and_privilege_escalation_rejected')

    // 8b. Interrupted upgrade on Workbench -> recoverWorkbench cleans journal & orphan slot, preserves v2.1.1 & data
    assert.throws(
      () =>
        installWorkbench({
          stateDir,
          artifactDir: wbV211.artifactDir,
          keys,
          hostCompat,
          fault: 'interrupt-after-stage',
        }),
      err => err.code === 'INSTALL_INTERRUPTED',
    )
    assert.ok(existsSync(workbenchStatePaths(stateDir).journalFile))
    const wbRecoveredJournal = recoverWorkbench(stateDir, { hostCompat })
    assert.equal(wbRecoveredJournal.hadInterruptedJournal, true)
    assert.equal(wbRecoveredJournal.cleanedOrphans.length, 1)
    assert.equal(wbRecoveredJournal.state.version, '2.1.1')
    assert.equal(wbRecoveredJournal.state.verified, true)
    evidence.negativeChecks.push('workbench_interrupted_upgrade_recovered')

    // 8c. Runtime slot corruption on active Workbench v2.1.1 -> HTTP 403 DIGEST_MISMATCH -> rollback to v2.1.0!
    const wbActiveBeforeCorrupt = inspectWorkbenchInstallation(stateDir, { verify: true, hostCompat })
    writeFileSync(join(wbActiveBeforeCorrupt.slotDir, 'index.html'), '<html><body>corrupted</body></html>')
    if (pw) {
      const wbCorrupt = await pw.send({ op: 'workbench_check_status', origin: wbServer.origin, path: '/index.html' })
      assert.equal(wbCorrupt.status, 403)
      assert.equal(wbCorrupt.body.error, 'DIGEST_MISMATCH')
      evidence.playwright.checks.workbenchCorrupted = wbCorrupt
    } else {
      const rWbBad = await fetchNoKeepAlive(wbServer.origin + '/index.html')
      assert.equal(rWbBad.status, 403)
      assert.equal((await rWbBad.json()).error, 'DIGEST_MISMATCH')
    }
    evidence.negativeChecks.push('workbench_slot_corruption_403_DIGEST_MISMATCH')

    const wbRollback = rollbackWorkbench({ stateDir, hostCompat })
    assert.equal(wbRollback.version, '2.1.0')
    assert.equal((await runShellCli(cliBin, ['ui', 'status'], { cwd: work, env })).json.version, '2.1.0')
    if (pw) {
      evidence.playwright.checks.workbenchRecoveredAfterRollback = await pw.send({
        op: 'workbench_verify_recovered',
        origin: wbServer.origin,
      })
    }
    await assertGrantsInvariant('after-workbench-rollback-2.1.0')
    await assertEnginesUninterrupted('after-workbench-rollback-2.1.0')
    evidence.positiveChecks.push('rollback_workbench_recovers_to_2.1.0_with_old_and_new_data')

    // 9. Independently remove Management UI -> CLI & engines & Workbench keep working, add content headless, reinstall UI
    const uiRemove = await runShellCli(cliBin, ['ui', 'remove', '--yes'], { cwd: work, env })
    assert.equal(uiRemove.code, 0, uiRemove.stderr)
    assert.equal(uiRemove.json.installed, false)
    assert.equal(uiRemove.json.uiAttached, false)
    assert.equal((await fetchNoKeepAlive(mgmtOrigin + '/')).status, 404)
    assert.equal(
      (await fetchNoKeepAlive(mgmtOrigin + '/manage', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + mgmtStaySess, origin: mgmtOrigin, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'status', args: [] }),
      })).status,
      401,
    )
    assert.equal(inspectWorkbenchInstallation(stateDir, { verify: true, hostCompat }).version, '2.1.0')
    await assertEnginesUninterrupted('after-ui-removed-headless')
    await assertGrantsInvariant('after-ui-removed-headless')

    const headlessAddedWrite = await callRpc(aliceClient, 'storage.resources', 'storeText', {
      key: 'lifecycle-doc-headless-added',
      title: 'Added While UI Removed',
      body: 'created during headless CLI phase',
      expectedRevision: '',
    }, 'lifecycle-headless-2')
    assert.equal(headlessAddedWrite.ok, true, JSON.stringify(headlessAddedWrite))

    // Reinstall Management UI v2.1.0 -> data intact, revoked grant stays revoked!
    const uiReinstall = await runShellCli(cliBin, ['ui', 'install', join(uiV210Extract, 'payload'), '--yes'], { cwd: work, env })
    assert.equal(uiReinstall.code, 0, uiReinstall.stderr)
    assert.equal(uiReinstall.json.version, '2.1.0')
    await assertGrantsInvariant('after-ui-reinstall-2.1.0')
    evidence.positiveChecks.push('remove_and_reinstall_management_ui_independently')

    // 10. Independently remove Union Workbench -> CLI & Management UI & data preserved -> reinstall Workbench
    const wbRemove = removeWorkbench({ stateDir })
    assert.equal(wbRemove.installed, false)
    assert.equal(wbRemove.dataDirPreserved, true)
    assert.equal((await runShellCli(cliBin, ['ui', 'status'], { cwd: work, env })).json.version, '2.1.0')
    if (pw) {
      const wbRemovedResp = await pw.send({ op: 'workbench_check_status', origin: wbServer.origin, path: '/index.html' })
      assert.equal(wbRemovedResp.status, 404)
      assert.equal(wbRemovedResp.body.error, 'WORKBENCH_NOT_INSTALLED')
    } else {
      assert.equal((await fetchNoKeepAlive(wbServer.origin + '/index.html')).status, 404)
    }
    await assertEnginesUninterrupted('after-workbench-removed')
    await assertGrantsInvariant('after-workbench-removed')

    const wbReinstall = installWorkbench({ stateDir, artifactDir: wbV210Extract, keys, hostCompat })
    assert.equal(wbReinstall.version, '2.1.0')
    if (pw) {
      evidence.playwright.checks.workbenchRecoveredAfterReinstall = await pw.send({
        op: 'workbench_verify_recovered',
        origin: wbServer.origin,
      })
      const finalMgmtLink = await runShellCli(cliBin, ['link'], { cwd: work, env })
      evidence.playwright.checks.mgmtFinalAfterReinstall = await pw.send({
        op: 'mgmt_verify_connected',
        origin: mgmtOrigin,
        linkUrl: finalMgmtLink.json.url,
        expectedVersion: '2.1.0',
      })
    }

    // Verify both pre-existing and newly added engine + workbench data survived all upgrades/rollbacks/removals
    const searchOld = await callRpc(aliceClient, 'storage.resources', 'search', { query: 'baseline data before UI installs' })
    const searchNew = await callRpc(aliceClient, 'storage.resources', 'search', { query: 'created during headless CLI phase' })
    assert.equal(searchOld.ok, true)
    assert.equal(searchOld.result.length, 1)
    assert.equal(searchNew.ok, true)
    assert.equal(searchNew.result.length, 1)

    const oldWbNote = JSON.parse(readFileSync(join(workbenchStatePaths(stateDir).dataDir, 'workspace-notes.json'), 'utf8'))
    const newWbNote = JSON.parse(readFileSync(join(workbenchStatePaths(stateDir).dataDir, 'workspace-notes-v211.json'), 'utf8'))
    assert.deepEqual(oldWbNote.notes, ['v2.1.0-note'])
    assert.deepEqual(newWbNote.notes, ['v2.1.1-added-note'])
    await assertGrantsInvariant('final-after-all-lifecycle-cycles')

    evidence.invariants.revokedGrantNeverRestored = true
    evidence.invariants.enginesAndCliUninterrupted = true
    evidence.invariants.workspaceDataPreservedAcrossRemovals = true
    evidence.positiveChecks.push('remove_and_reinstall_workbench_independently_with_full_data_recovery')

    // Stop daemon cleanly via CLI
    const stopRes = await runShellCli(cliBin, ['stop'], { cwd: work, env })
    assert.equal(stopRes.code, 0, stopRes.stderr)
    daemonStopped = true

    // Verify live packages/gateway-console/bin/console.mjs directly accepts headless status check on stopped state
    const directCliStatus = await runCli(LIVE_CONSOLE_BIN, ['--state-dir', stateDir, 'status'], { cwd: work, env })
    assert.equal(directCliStatus.code, 0)
    assert.equal(directCliStatus.json.running, false)
    assert.equal(directCliStatus.json.optionalUi.installed, true)
    assert.equal(directCliStatus.json.optionalUi.uiVersion, '2.1.0')

    return {
      ok: true,
      ...evidence,
    }
  } finally {
    if (pw) {
      await pw.close()
    }
    if (wbServer) {
      await wbServer.close()
    }
    if (!daemonStopped) {
      try {
        await stopDaemon(stateDir)
      } catch {
        /* ignore */
      }
    }
    if (createdTemp) {
      rmSync(work, { recursive: true, force: true })
    }
  }
}

export async function runLiveConsoleServerRollbackCheck({ stateDir, config }) {
  const daemon = await startConsole({ stateDir, config })
  try {
    const plan = await requestConsole(stateDir, 'plan.preview', ['ui-install', DEFAULT_DIST_UI_DIR])
    const installed = await requestConsole(stateDir, 'ui.install', [{ planId: plan.planId, sourceDir: DEFAULT_DIST_UI_DIR }])
    assert.equal(installed.version, '2.1.0')
    assert.equal(daemon.uiAttached, true)
    return {
      instanceId: daemon.instanceId,
      uiAttached: daemon.uiAttached,
      mode: daemon.mode,
    }
  } finally {
    await daemon.close()
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      'out-dir': { type: 'string' },
      'candidate-sha': { type: 'string' },
      'no-playwright': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  })
  const report = await runSplitUiWorkbenchLifecycleRehearsal({
    outDir: values['out-dir'],
    candidateSha: values['candidate-sha'],
    withPlaywright: !values['no-playwright'],
  })
  if (values.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(
      `Split UI & Workbench lifecycle rehearsal passed (candidateSha=${report.candidateSha}, positive=${report.positiveChecks.length}, negative=${report.negativeChecks.length}, playwright=${report.playwright.enabled})`,
    )
  }
}
