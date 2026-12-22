#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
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
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import {
  MANAGEMENT_API_VERSION,
  RESERVED_DATA_ENGINE_COMMANDS,
  SUPPORTED_MANAGEMENT_API_VERSIONS,
  assertNoCliNameConflict,
  validateChannelIsolation,
} from '../../../packages/platform-contracts/dist/index.js'
import { stopDaemon } from '../../../packages/gateway-console/src/daemon.mjs'
import {
  DEFAULT_DIST_UI_DIR,
  DEFAULT_PUBLISHER,
  DEFAULT_WORKBENCH_DIST_DIR,
  SPLIT_RELEASE_VERSION,
  packSplitRelease,
  resolveCandidateSha,
  sha256Hex,
} from './pack-split.mjs'
import {
  assertCliHasZeroUiAssets,
  extractAndVerifySplitArchive,
  verifySplitDirectory,
  verifySplitRelease,
} from './verify-split.mjs'
import {
  buildManagementUiUpgradeSource,
  buildWorkbenchUpgradeArtifact,
  inspectWorkbenchInstallation,
  installWorkbench,
  removeWorkbench,
  rollbackWorkbench,
  startWorkbenchStaticServer,
  workbenchStatePaths,
} from './lifecycle-rehearsal.mjs'
import { DEFAULT_SYNTHETIC_NOW_MS, buildScenarioFixture } from '../upgrade-rehearsal/fixtures.mjs'
import {
  BASELINE_COMMIT,
  BASELINE_TAG,
  SCENARIO_SPECS,
  TARGET_UPGRADE_VERSION,
} from '../upgrade-rehearsal/matrix.mjs'
import {
  computeUpgradePlan,
  createBaselineBackup,
  preserveAndRollback,
  simulateUpgrade,
  verifyAndRestoreBackup,
} from '../upgrade-rehearsal/rollback.mjs'
import { verifyFixtureIntegrity } from '../upgrade-rehearsal/verifier.mjs'

const execFileAsync = promisify(execFile)
const __dirname = dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = resolve(__dirname, '../../..')

export const COMBINATION_SPECS = Object.freeze([
  Object.freeze({
    id: 'cli-only',
    label: 'CLI Only (Headless)',
    includeUi: false,
    includeWorkbench: false,
    expectedPackages: Object.freeze(['unigateway.cli']),
  }),
  Object.freeze({
    id: 'cli+ui',
    label: 'CLI + Management UI',
    includeUi: true,
    includeWorkbench: false,
    expectedPackages: Object.freeze(['unigateway.cli', 'unigateway.management-ui']),
  }),
  Object.freeze({
    id: 'cli+workbench',
    label: 'CLI + Union Workbench',
    includeUi: false,
    includeWorkbench: true,
    expectedPackages: Object.freeze(['unigateway.cli', 'union.workbench']),
  }),
  Object.freeze({
    id: 'cli+ui+workbench',
    label: 'CLI + Management UI + Union Workbench',
    includeUi: true,
    includeWorkbench: true,
    expectedPackages: Object.freeze(['unigateway.cli', 'unigateway.management-ui', 'union.workbench']),
  }),
])

export const ORIGIN_KINDS = Object.freeze(['blank', 'v2.0.0-upgrade'])

export function getMatrixCellDefinitions() {
  const cells = []
  let index = 0
  for (const origin of ORIGIN_KINDS) {
    for (const combo of COMBINATION_SPECS) {
      index += 1
      cells.push({
        cellNumber: index,
        cellId: `${origin}:${combo.id}`,
        origin,
        combination: combo.id,
        label: `${origin === 'blank' ? 'Blank Install' : 'v2.0.0 Upgrade'} -> ${combo.id}`,
        includeUi: combo.includeUi,
        includeWorkbench: combo.includeWorkbench,
        expectedPackages: combo.expectedPackages,
      })
    }
  }
  return cells
}

async function runShellCli(cliBin, args, { cwd, env } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(cliBin, args, {
      cwd,
      env,
      maxBuffer: 16 * 1024 * 1024,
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
      /* ignore non-JSON stderr */
    }
    return {
      code: error.code ?? 1,
      stdout: error.stdout?.trim() ?? '',
      stderr: error.stderr?.trim() ?? '',
      errorJson,
    }
  }
}

async function callRpc(client, ns, method, params, idempotencyKey) {
  const res = await fetch(client.url + '/rpc', {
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

const MATRIX_PLAYWRIGHT_PY = `
import json
import sys
from playwright.sync_api import sync_playwright

def handle_cmd(browser, cmd):
    op = cmd["op"]

    if op == "cli_only_check_404":
        origin = cmd["origin"]
        ctx = browser.new_context(viewport={"width": 1280, "height": 800})
        try:
            r_root = ctx.request.get(origin + "/")
            r_app = ctx.request.get(origin + "/app.js")
            r_health = ctx.request.get(origin + "/health")
            health = r_health.json()
            assert r_root.status == 404, r_root.status
            assert r_app.status == 404, r_app.status
            assert health.get("mode") == "headless", health
            assert health.get("uiAttached") is False, health
            return {
                "ok": True,
                "rootStatus": r_root.status,
                "appStatus": r_app.status,
                "healthMode": health.get("mode"),
                "uiAttached": health.get("uiAttached"),
            }
        finally:
            ctx.close()

    if op == "mgmt_verify_connected":
        link_url = cmd["linkUrl"]
        origin = cmd["origin"]
        expected_version = cmd["expectedVersion"]
        ctx = browser.new_context(viewport={"width": 1360, "height": 860})
        try:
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
            assert "storage.resources.storeText" in grants_text, grants_text
            assert "storage.resources.snapshot" not in grants_text, f"Revoked operation leaked: {grants_text}"
            assert "g-revoke-me" not in grants_text, grants_text
            assert not page_errors, page_errors
            assert not external_reqs, external_reqs
            return {
                "ok": True,
                "uiState": ui_state,
                "apiTag": api_tag,
                "activeGrantVisible": "storage.resources.storeText",
                "revokedOpAbsent": "storage.resources.snapshot",
            }
        finally:
            ctx.close()

    if op == "workbench_verify_render_and_reopen":
        wb_origin = cmd["origin"]
        ctx = browser.new_context(viewport={"width": 1360, "height": 860})
        try:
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
            page.get_by_test_id("handoff-complete-btn").click()
            page.get_by_test_id("first-launch-handoff").wait_for(state="hidden")
            page.get_by_test_id("sample-table-btn").click()
            page.get_by_test_id("table-doc-workspace").wait_for(state="visible")
            page.keyboard.press("Alt+h")
            page.get_by_test_id("workbench-launcher").wait_for(state="visible")
            page.get_by_test_id("sample-literature-btn").click()
            page.get_by_test_id("literature-doc-workspace").wait_for(state="visible")
            # Reload to confirm persistent reopen without dev server or VS Code
            page.reload(wait_until="networkidle")
            page.get_by_test_id("doc-tab-table-union-sample-table").wait_for(state="visible", timeout=15000)
            page.get_by_test_id("doc-tab-literature-union-sample-literature").wait_for(state="visible", timeout=15000)
            assert not page_errors, page_errors
            assert not console_errors, console_errors
            assert not external_reqs, external_reqs
            return {
                "ok": True,
                "onelookAttributionVisible": True,
                "tabsRecovered": ["table:union-sample-table", "literature:union-sample-literature"],
            }
        finally:
            ctx.close()

    raise ValueError(f"Unknown op: {op}")

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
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
                res = handle_cmd(browser, cmd)
                print(json.dumps(res), flush=True)
            except Exception as exc:
                print(json.dumps({"ok": False, "error": str(exc)}), flush=True)
    finally:
        browser.close()
`

export function startMatrixPlaywrightSession() {
  const proc = spawn('python3', ['-I', '-B', '-c', MATRIX_PLAYWRIGHT_PY], {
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

function buildCompatMatrix(releaseIndex) {
  const cli = releaseIndex.artifacts['unigateway-cli']
  const ui = releaseIndex.artifacts['unigateway-ui']
  const wb = releaseIndex.artifacts['union-workbench']
  return {
    schemaVersion: 1,
    candidateSha: releaseIndex.candidateSha,
    requiresVsCode: false,
    managementApiVersion: MANAGEMENT_API_VERSION,
    supportedManagementApiVersions: [...SUPPORTED_MANAGEMENT_API_VERSIONS],
    reservedDataEngineCommands: [...RESERVED_DATA_ENGINE_COMMANDS],
    artifacts: {
      'unigateway.cli': {
        version: cli.version,
        primaryDownload: true,
        compat: cli.compat,
        forbidsManagementUiAssets: true,
        forbidsWorkbenchAssets: true,
      },
      'unigateway.management-ui': {
        version: ui.version,
        primaryDownload: false,
        compat: ui.compat,
        requiresCliDaemon: true,
        forbidsWorkbenchAssets: true,
      },
      'union.workbench': {
        version: wb.version,
        primaryDownload: false,
        compat: wb.compat,
        requiresManagementUi: false,
        forbidsManagementPrivileges: true,
      },
    },
    combinations: COMBINATION_SPECS.map(c => ({
      id: c.id,
      packages: [...c.expectedPackages],
      managementUiAttached: c.includeUi,
      workbenchInstalled: c.includeWorkbench,
      requiresVsCode: false,
    })),
  }
}

function buildRollbackInstructions(candidateSha) {
  return {
    codeRevert: 'git revert <commit-sha>',
    candidateSha,
    cliAndEngines: {
      engineRollback: './unigateway rollback <unidataengine|uniflowengine> --yes',
      stopDaemon: './unigateway stop',
    },
    managementUi: {
      rollbackToPrevious: './unigateway ui rollback --yes',
      removeToHeadless: './unigateway ui remove --yes',
      reinstallVerified: './unigateway ui install <verified-unigateway-ui>/payload --yes',
    },
    unionWorkbench: {
      recoverInterrupted: 'recoverWorkbench(stateDir, { hostCompat })',
      rollbackToPrevious: 'rollbackWorkbench({ stateDir, hostCompat })',
      removePreservingData: 'removeWorkbench({ stateDir })',
    },
    v2Baseline: {
      procedure: 'createBaselineBackup(v2Dir, baselineDir) -> preserveAndRollback({ baselineBackupDir, candidateDir, retainedBackupDir, restoredDir })',
      invariant: 'Never overwrite active data in place; archive post-upgrade 2.1 additions in retained/ before restoring v2.0.0 baseline into clean restored/.',
    },
  }
}

async function waitForPidExit(pid, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0)
    } catch {
      return true
    }
    await new Promise(r => setTimeout(r, 50))
  }
  return false
}

async function verifyV2DataAndReceiptsPreserved(
  rootDir,
  expectedManifest,
  stage,
  { checkJobsSqlite = false } = {},
) {
  const dataDbPath = join(rootDir, 'state/data/unidataengine/data.sqlite')
  const jobsDbPath = join(rootDir, 'state/data/uniflowengine/jobs.sqlite')
  const kernelsDbPath = join(rootDir, 'workspace/.unimap/kernels.db')

  assert.equal(existsSync(dataDbPath), true, `${stage}: missing data.sqlite`)
  assert.equal(existsSync(jobsDbPath), true, `${stage}: missing jobs.sqlite`)
  assert.equal(existsSync(kernelsDbPath), true, `${stage}: missing kernels.db`)

  const dataDb = new DatabaseSync(dataDbPath, { readOnly: true, timeout: 5000 })
  try {
    const resRow = dataDb
      .prepare('SELECT id, revision, status FROM storage_resources WHERE workspace = ? AND id = ?')
      .get('local', expectedManifest.dataReceipt.resourceId)
    assert.ok(resRow, `${stage}: missing v2.0.0 resource ${expectedManifest.dataReceipt.resourceId}`)
    assert.equal(resRow.revision, expectedManifest.dataReceipt.revision)
    const recRow = dataDb
      .prepare('SELECT result FROM storage_resource_receipts WHERE workspace = ? AND operation = ?')
      .get('local', expectedManifest.dataReceipt.receiptOperation)
    assert.ok(recRow, `${stage}: missing v2.0.0 storage receipt ${expectedManifest.dataReceipt.receiptOperation}`)
  } finally {
    dataDb.close()
  }

  if (checkJobsSqlite) {
    // Note: uniflowengine holds PRAGMA locking_mode=EXCLUSIVE while running; inspect SQLite rows after clean stop.
    const jobsDb = new DatabaseSync(jobsDbPath, { readOnly: true, timeout: 5000 })
    try {
      for (const expectedJob of expectedManifest.flowReceipts) {
        const row = jobsDb
          .prepare('SELECT jobId, status, receiptId FROM flow_jobs WHERE operationId = ?')
          .get(expectedJob.operationId)
        assert.ok(row, `${stage}: missing v2.0.0 flow job ${expectedJob.operationId}`)
        assert.equal(row.jobId, expectedJob.jobId)
        assert.equal(row.status, expectedJob.status)
      }
    } finally {
      jobsDb.close()
    }
  }

  const sourceMdBytes = readFileSync(join(rootDir, 'workspace/source.md'))
  assert.equal(sourceMdBytes.includes(Buffer.from('\r\n')), true, `${stage}: v2.0.0 CRLF line endings corrupted`)
  assert.equal(existsSync(join(rootDir, 'workspace/document.um')), true)
  assert.equal(existsSync(join(rootDir, 'workspace/products/old.um')), true)
  assert.equal(existsSync(join(rootDir, 'workspace/profile/local-draft.json')), true)
  assert.equal(existsSync(join(rootDir, 'config-home/unimap/vaults.json')), true)
  for (const reserved of RESERVED_DATA_ENGINE_COMMANDS) {
    assert.equal(existsSync(join(rootDir, 'shortcuts/bin', reserved)), true, `${stage}: lost shortcut ${reserved}`)
  }
}

async function runSingleMatrixCell({
  cell,
  workDir,
  releaseDir,
  signingKey,
  keys,
  resolvedSha,
  hostCompat,
  pw,
}) {
  const cellRoot = join(workDir, cell.cellId.replace(/[:+]/g, '_'))
  mkdirSync(cellRoot, { recursive: true, mode: 0o755 })

  const cliRoot = join(cellRoot, 'cli')
  const uiRoot = join(cellRoot, 'ui-pkg')
  const wbRoot = join(cellRoot, 'wb-pkg')
  const fakeHome = join(cellRoot, 'home')
  const fakeTmp = join(cellRoot, 'tmp')
  const emptyPath = join(cellRoot, 'empty-path')
  mkdirSync(fakeHome, { recursive: true, mode: 0o700 })
  mkdirSync(fakeTmp, { recursive: true, mode: 0o700 })
  mkdirSync(emptyPath, { recursive: true, mode: 0o755 })

  // 1. Extract ONLY the artifacts belonging to this combination on the unified candidate SHA
  const cliExtract = extractAndVerifySplitArchive(join(releaseDir, 'unigateway-cli.tar.gz'), cliRoot, {
    keys,
    expectedCandidateSha: resolvedSha,
    hostCompat,
  })
  assert.equal(cliExtract.verified, true)
  assert.equal(cliExtract.candidateSha, resolvedSha)
  assertCliHasZeroUiAssets(cliRoot, cliExtract.manifest)
  assertNoCliNameConflict(cliExtract.manifest.commands)

  if (cell.includeUi) {
    const uiExtract = extractAndVerifySplitArchive(join(releaseDir, 'unigateway-ui.tar.gz'), uiRoot, {
      keys,
      expectedCandidateSha: resolvedSha,
      hostCompat,
    })
    assert.equal(uiExtract.verified, true)
    assert.equal(uiExtract.candidateSha, resolvedSha)
  }

  if (cell.includeWorkbench) {
    const wbExtract = extractAndVerifySplitArchive(join(releaseDir, 'union-workbench.tar.gz'), wbRoot, {
      keys,
      expectedCandidateSha: resolvedSha,
      hostCompat,
    })
    assert.equal(wbExtract.verified, true)
    assert.equal(wbExtract.candidateSha, resolvedSha)
  }

  const cliBin = join(cliRoot, 'payload/unigateway')
  let stateDir
  let v2BaselineDir = null
  let v2BackupDir = null
  let v2BackupInventory = null
  let v2Manifest = null
  let v2UpgradePlan = null
  let liveRoot = join(cellRoot, 'live')
  mkdirSync(liveRoot, { recursive: true, mode: 0o700 })

  const envFor = targetStateDir => ({
    HOME: fakeHome,
    TMPDIR: fakeTmp,
    PATH: emptyPath, // proves zero VS Code (`code`) or external PATH dependencies
    UNI_NODE_BIN: process.execPath,
    UNI_CONSOLE_STATE_DIR: targetStateDir,
  })

  let env
  let wbServer = null
  let daemonStopped = false

  try {
    // 2. Initialize from Blank Install OR synthetic v2.0.0 State (#134)
    if (cell.origin === 'blank') {
      stateDir = join(liveRoot, 'state')
      env = envFor(stateDir)

      const quick = await runShellCli(cliBin, ['quickstart', '--profile', 'research', '--yes', '--json'], {
        cwd: cellRoot,
        env,
      })
      assert.equal(quick.code, 0, `${cell.cellId} quickstart failed: ${quick.stderr}`)
      assert.equal(quick.json.ok, true)
      assert.equal(quick.json.daemon.mode, 'headless')
      assert.equal(quick.json.daemon.uiAttached, false)
    } else {
      v2BaselineDir = join(cellRoot, 'v2-baseline')
      v2BackupDir = join(cellRoot, 'v2-backup')
      const v2RehearsalDir = join(cellRoot, 'v2-rehearsal-sim')

      v2Manifest = buildScenarioFixture({
        scenario: 'existing-workspace-data',
        outDir: v2BaselineDir,
        nowMs: DEFAULT_SYNTHETIC_NOW_MS,
      })
      const verifiedOrig = await verifyFixtureIntegrity(v2BaselineDir, { nowMs: DEFAULT_SYNTHETIC_NOW_MS })
      assert.equal(verifiedOrig.verifiedDataReceipts >= 1, true)
      assert.equal(verifiedOrig.verifiedFlowReceipts >= 2, true)

      const backup = await createBaselineBackup(v2BaselineDir, v2BackupDir)
      v2BackupInventory = backup.inventory
      v2UpgradePlan = computeUpgradePlan({
        scenario: 'existing-workspace-data',
        baselineManifest: v2Manifest,
        targetVersion: TARGET_UPGRADE_VERSION,
        splitPackages: cell.expectedPackages,
        nowMs: DEFAULT_SYNTHETIC_NOW_MS,
      })
      await simulateUpgrade({
        baselineBackupDir: backup.backupDir,
        candidateDir: v2RehearsalDir,
        expectedBaselineInventory: backup.inventory,
        plan: v2UpgradePlan,
        confirmPlanDigest: v2UpgradePlan.planDigest,
      })

      // Restore verified v2.0.0 baseline into liveRoot and execute REAL CLI v2.0.0 -> v2.1.0 upgrade
      liveRoot = join(cellRoot, 'live-upgraded')
      await verifyAndRestoreBackup(backup.backupDir, liveRoot, backup.inventory)
      stateDir = join(liveRoot, 'state')
      env = envFor(stateDir)

      // Purge non-recoverable expired v2.0.0 artifacts per #134 matrix before daemon start
      for (const rel of [
        'state/sessions/temp-grants.json',
        'state/sessions/session-expired.json',
        'state/sessions/launch-links.json',
        'uni-state/instances/999992.json',
      ]) {
        rmSync(join(liveRoot, rel), { force: true })
      }

      const startV2 = await runShellCli(cliBin, ['start'], { cwd: liveRoot, env })
      assert.equal(startV2.code, 0, `${cell.cellId} v2 start failed: ${startV2.stderr}`)

      const upg = await runShellCli(
        cliBin,
        ['upgrade', 'unidataengine@2.1.0', 'uniflowengine@2.1.0', '--yes'],
        { cwd: liveRoot, env },
      )
      assert.equal(upg.code, 0, `${cell.cellId} engine upgrade failed: ${upg.stderr}`)
      assert.equal(upg.json.applied, true)

      const rmOldViews = await runShellCli(
        cliBin,
        ['remove', 'unistorage.cell-picker', 'unimap.node-editor', '--yes'],
        { cwd: liveRoot, env },
      )
      assert.equal(rmOldViews.code, 0, `${cell.cellId} remove v2 views failed: ${rmOldViews.stderr}`)

      await verifyV2DataAndReceiptsPreserved(liveRoot, v2Manifest, `${cell.cellId}:post-upgrade`)

      // Confirm expired v2.0.0 temp grant was NOT inherited
      const preGrants = await runShellCli(cliBin, ['grants'], { cwd: liveRoot, env })
      assert.equal(preGrants.code, 0)
      assert.equal(
        preGrants.json.some(g => g.id === 'temp-grant-existing-workspace-data-expired'),
        false,
        `${cell.cellId}: expired v2.0.0 grant must not inherit`,
      )
    }

    // 3. Verify dual engines running, normal client probe, grants & revoked grant invariant
    const stBase = await runShellCli(cliBin, ['status'], { cwd: liveRoot, env })
    assert.equal(stBase.code, 0)
    assert.deepEqual(
      stBase.json.installed.map(p => p.id).sort(),
      ['unidataengine', 'uniflowengine'],
    )

    const probeFlow = await runShellCli(cliBin, ['probe', 'uniflowengine', '--strict'], { cwd: liveRoot, env })
    assert.equal(probeFlow.code, 0, probeFlow.stderr)
    assert.equal(probeFlow.json.status, 'ready')

    const probeData = await runShellCli(cliBin, ['probe', 'unidataengine'], { cwd: liveRoot, env })
    assert.equal(probeData.code, 0, probeData.stderr)
    assert.equal(probeData.json.capabilities.library.available, true)

    const probeAll = await runShellCli(cliBin, ['probe'], { cwd: liveRoot, env })
    assert.equal(probeAll.code, 0)
    assert.equal(probeAll.json.serviceOnline, true)

    const localScope = { userId: 'local', workspaceId: 'local' }
    const localActor = { ...localScope, entry: 'workflow' }
    assert.equal(
      (await runShellCli(
        cliBin,
        ['grant', JSON.stringify({ ...localScope, id: 'g-store', operationId: 'storage.resources.storeText', permissions: ['write'] })],
        { cwd: liveRoot, env },
      )).code,
      0,
    )
    assert.equal(
      (await runShellCli(
        cliBin,
        ['grant', JSON.stringify({ ...localScope, id: 'g-search', operationId: 'storage.resources.search', permissions: ['read'] })],
        { cwd: liveRoot, env },
      )).code,
      0,
    )
    assert.equal(
      (await runShellCli(
        cliBin,
        ['grant', JSON.stringify({ ...localScope, id: 'g-revoke-me', operationId: 'storage.resources.snapshot', permissions: ['read'] })],
        { cwd: liveRoot, env },
      )).code,
      0,
    )

    const clientFile = join(cellRoot, 'client-local.json')
    const clientIssue = await runShellCli(
      cliBin,
      ['client', JSON.stringify(localActor), '--output', clientFile],
      { cwd: liveRoot, env },
    )
    assert.equal(clientIssue.code, 0, clientIssue.stderr)
    assert.equal(statSync(clientFile).mode & 0o077, 0)
    const client = JSON.parse(readFileSync(clientFile, 'utf8'))

    const writeDoc = await callRpc(
      client,
      'storage.resources',
      'storeText',
      {
        key: `matrix-${cell.cellId}`,
        title: `Matrix ${cell.cellId}`,
        body: `verified on ${resolvedSha}`,
        expectedRevision: '',
      },
      `idem-${cell.cellId}`,
    )
    assert.equal(writeDoc.ok, true, JSON.stringify(writeDoc))

    const snapBefore = await callRpc(client, 'storage.resources', 'snapshot', {
      id: writeDoc.result.id,
      revision: writeDoc.result.revision,
    })
    assert.equal(snapBefore.ok, true, JSON.stringify(snapBefore))

    const revokeRes = await runShellCli(cliBin, ['revoke', 'g-revoke-me'], { cwd: liveRoot, env })
    assert.equal(revokeRes.code, 0)
    assert.equal(revokeRes.json.revoked, true)

    const assertRevokedAndDataIntact = async stage => {
      const gList = await runShellCli(cliBin, ['grants'], { cwd: liveRoot, env })
      assert.equal(gList.code, 0, `${stage}: grants failed`)
      assert.equal(gList.json.some(g => g.id === 'g-revoke-me'), false, `${stage}: g-revoke-me resurrected`)
      const snapDenied = await callRpc(client, 'storage.resources', 'snapshot', {
        id: writeDoc.result.id,
        revision: writeDoc.result.revision,
      })
      assert.equal(snapDenied.ok, false, `${stage}: revoked grant succeeded`)
      assert.equal(snapDenied.error?.code, 'FORBIDDEN')
      const searchOk = await callRpc(client, 'storage.resources', 'search', {
        query: resolvedSha,
      })
      assert.equal(searchOk.ok, true, `${stage}: search failed`)
      assert.equal(searchOk.result.length, 1, `${stage}: stored resource lost`)
    }
    await assertRevokedAndDataIntact(`${cell.cellId}:initial`)

    // 4. Configure & verify UI and/or Workbench according to combination
    const playwrightResults = {}
    if (cell.includeUi) {
      const uiInstall = await runShellCli(cliBin, ['ui', 'install', join(uiRoot, 'payload'), '--yes'], {
        cwd: liveRoot,
        env,
      })
      assert.equal(uiInstall.code, 0, `${cell.cellId} ui install failed: ${uiInstall.stderr}`)
      assert.equal(uiInstall.json.installed, true)
      assert.equal(uiInstall.json.uiAttached, true)
      assert.equal(uiInstall.json.mode, 'with-ui')

      const uiStat = await runShellCli(cliBin, ['ui', 'status'], { cwd: liveRoot, env })
      assert.equal(uiStat.code, 0)
      assert.equal(uiStat.json.installed, true)
      assert.equal(uiStat.json.attached, true)

      const linkRes = await runShellCli(cliBin, ['link'], { cwd: liveRoot, env })
      assert.equal(linkRes.code, 0, linkRes.stderr)
      const launchUrl = new URL(linkRes.json.url)

      // Browser-surface escalation check
      const sessRes = await fetch(launchUrl.origin + '/session', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + launchUrl.hash.slice(1), origin: launchUrl.origin },
      })
      assert.equal(sessRes.status, 200)
      const { token: mgmtToken } = await sessRes.json()
      const escalate = await fetch(launchUrl.origin + '/manage', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + mgmtToken, origin: launchUrl.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'ui.rollback', args: [{ confirm: true }], apiVersion: 1, callerSurface: 'browser-ui' }),
      })
      assert.equal(escalate.status, 403)
      assert.equal((await escalate.json()).error, 'LOCAL_CLI_ONLY')

      if (pw) {
        const pwLink = await runShellCli(cliBin, ['link'], { cwd: liveRoot, env })
        assert.equal(pwLink.code, 0)
        playwrightResults.managementUi = await pw.send({
          op: 'mgmt_verify_connected',
          origin: launchUrl.origin,
          linkUrl: pwLink.json.url,
          expectedVersion: SPLIT_RELEASE_VERSION,
        })
      }
    } else {
      const uiStat = await runShellCli(cliBin, ['ui', 'status'], { cwd: liveRoot, env })
      assert.equal(uiStat.code, 0)
      assert.equal(uiStat.json.installed, false)
      assert.equal(uiStat.json.attached, false)
      assert.equal(uiStat.json.mode, 'headless')

      const noLink = await runShellCli(cliBin, ['link'], { cwd: liveRoot, env })
      assert.equal(noLink.code, 8)
      assert.equal(noLink.errorJson.error, 'UI_NOT_ATTACHED')

      const noUiEnable = await runShellCli(cliBin, ['ui', 'enable', '--yes'], { cwd: liveRoot, env })
      assert.equal(noUiEnable.code, 8)
      assert.equal(noUiEnable.errorJson.error, 'UI_NOT_INSTALLED')

      const st = await runShellCli(cliBin, ['status'], { cwd: liveRoot, env })
      if (pw) {
        playwrightResults.cliOnlyHeadless = await pw.send({
          op: 'cli_only_check_404',
          origin: st.json.origin,
        })
      } else {
        assert.equal((await fetch(st.json.origin + '/')).status, 404)
        assert.equal((await fetch(st.json.origin + '/app.js')).status, 404)
      }
    }

    // Exercise the downloaded onboarding entry in every cell. Verify its own slot
    // before invoking any of the independent remove/reinstall rehearsal helpers.
    const combination = cell.combination === 'cli-only' ? 'cli-only' : cell.combination.replace('cli+', 'cli-plus-').replace('+', '-')
    const firstRun = await runShellCli(cliBin, [
      'quickstart', '--cli', '--combination', combination, '--yes', '--json',
      ...(cell.includeUi ? ['--ui-dir', join(uiRoot, 'payload')] : []),
      ...(cell.includeWorkbench ? ['--workbench-dir', join(wbRoot, 'payload')] : []),
    ], { cwd: liveRoot, env })
    assert.equal(firstRun.code, 0, firstRun.stderr)
    assert.equal(firstRun.json.health.uiAttached, cell.includeUi)
    assert.equal(firstRun.json.sampleOperation.executed, true)
    assert.equal(firstRun.json.sampleOperation.cleanedUp, true)
    await assertRevokedAndDataIntact(cell.cellId + ':after-onboarding')
    if (cell.includeWorkbench) {
      const wbInst = inspectWorkbenchInstallation(stateDir, { hostCompat })
      assert.equal(wbInst.verified, true)
      assert.equal(wbInst.installed, true)
      assert.equal(wbInst.version, SPLIT_RELEASE_VERSION)
      writeFileSync(
        join(workbenchStatePaths(stateDir).dataDir, 'cell-workspace.json'),
        JSON.stringify({ cellId: cell.cellId, candidateSha: resolvedSha }),
        { mode: 0o600 },
      )
      wbServer = await startWorkbenchStaticServer({ stateDir, hostCompat })

      // Verify privilege isolation: business token cannot access /manage
      const st = await runShellCli(cliBin, ['status'], { cwd: liveRoot, env })
      const bizOnManage = await fetch(st.json.origin + '/manage', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + client.token, origin: st.json.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'status', args: [] }),
      })
      assert.equal(bizOnManage.status, 403)
      assert.throws(() => validateChannelIsolation('business-rpc', 'ui.install', 'business-session'), {
        code: 'BUSINESS_RPC_FORBIDDEN',
      })

      if (pw) {
        playwrightResults.workbench = await pw.send({
          op: 'workbench_verify_render_and_reopen',
          origin: wbServer.origin,
        })
      }
    } else {
      assert.equal(inspectWorkbenchInstallation(stateDir, { verify: false }).installed, false)
      const emptyWbServer = await startWorkbenchStaticServer({ stateDir, hostCompat })
      try {
        const res = await fetch(emptyWbServer.origin + '/index.html')
        assert.equal(res.status, 404)
        assert.equal((await res.json()).error, 'WORKBENCH_NOT_INSTALLED')
      } finally {
        await emptyWbServer.close()
      }
    }

    // 5. Abnormal exit (SIGKILL) + stale lock recovery + data/grant preservation
    const beforeCrash = await runShellCli(cliBin, ['status'], { cwd: liveRoot, env })
    assert.equal(beforeCrash.code, 0)
    process.kill(beforeCrash.json.pid, 'SIGKILL')
    await waitForPidExit(beforeCrash.json.pid)

    const afterCrashStatus = await runShellCli(cliBin, ['status'], { cwd: liveRoot, env })
    assert.equal(afterCrashStatus.code, 0)
    assert.equal(afterCrashStatus.json.running, false)
    assert.equal(afterCrashStatus.json.staleCleaned, true)

    const restarted = await runShellCli(cliBin, ['start'], { cwd: liveRoot, env })
    assert.equal(restarted.code, 0, restarted.stderr)
    assert.equal(restarted.json.daemon, true)
    assert.ok(Number.isInteger(restarted.json.pid) && restarted.json.pid > 0)

    // Re-issue client & re-apply active grants? Wait: grants are in-memory on gateway or persisted?
    // Wait: let's check if grants survive daemon restart or if management.mjs stores grants in memory!
    // NOTE: In management.mjs, `grants = new Map()` is in-memory per daemon process!
    // Let's re-issue active grants (g-store, g-search) after daemon crash restart, and verify g-revoke-me NEVER comes back!
    assert.equal(
      (await runShellCli(
        cliBin,
        ['grant', JSON.stringify({ ...localScope, id: 'g-store', operationId: 'storage.resources.storeText', permissions: ['write'] })],
        { cwd: liveRoot, env },
      )).code,
      0,
    )
    assert.equal(
      (await runShellCli(
        cliBin,
        ['grant', JSON.stringify({ ...localScope, id: 'g-search', operationId: 'storage.resources.search', permissions: ['read'] })],
        { cwd: liveRoot, env },
      )).code,
      0,
    )
    const clientAfterCrash = join(cellRoot, 'client-after-crash.json')
    await runShellCli(cliBin, ['client', JSON.stringify(localActor), '--output', clientAfterCrash], { cwd: liveRoot, env })
    const client2 = JSON.parse(readFileSync(clientAfterCrash, 'utf8'))
    const searchAfterCrash = await callRpc(client2, 'storage.resources', 'search', { query: resolvedSha })
    assert.equal(searchAfterCrash.ok, true)
    assert.equal(searchAfterCrash.result.length, 1)
    const revokedAfterCrash = await callRpc(client2, 'storage.resources', 'snapshot', {
      id: writeDoc.result.id,
      revision: writeDoc.result.revision,
    })
    assert.equal(revokedAfterCrash.ok, false)
    assert.equal(revokedAfterCrash.error?.code, 'FORBIDDEN')

    if (cell.origin === 'v2.0.0-upgrade') {
      await verifyV2DataAndReceiptsPreserved(liveRoot, v2Manifest, `${cell.cellId}:after-crash`)
    }

    // 6. Combination switching & uninstall/reinstall preservation
    let switchedVerified = false
    if (cell.combination === 'cli-only') {
      // Extract UI temporarily, switch cli-only -> cli+ui -> back to cli-only
      extractAndVerifySplitArchive(join(releaseDir, 'unigateway-ui.tar.gz'), uiRoot, {
        keys,
        expectedCandidateSha: resolvedSha,
        hostCompat,
      })
      assert.equal((await runShellCli(cliBin, ['ui', 'install', join(uiRoot, 'payload'), '--yes'], { cwd: liveRoot, env })).code, 0)
      assert.equal((await runShellCli(cliBin, ['ui', 'status'], { cwd: liveRoot, env })).json.attached, true)
      assert.equal((await runShellCli(cliBin, ['ui', 'remove', '--yes'], { cwd: liveRoot, env })).code, 0)
      assert.equal((await runShellCli(cliBin, ['ui', 'status'], { cwd: liveRoot, env })).json.installed, false)
      switchedVerified = true
    } else if (cell.combination === 'cli+ui') {
      assert.equal((await runShellCli(cliBin, ['ui', 'remove', '--yes'], { cwd: liveRoot, env })).code, 0)
      assert.equal((await runShellCli(cliBin, ['ui', 'status'], { cwd: liveRoot, env })).json.installed, false)
      assert.equal((await callRpc(client2, 'storage.resources', 'search', { query: resolvedSha })).result.length, 1)
      assert.equal((await runShellCli(cliBin, ['ui', 'install', join(uiRoot, 'payload'), '--yes'], { cwd: liveRoot, env })).code, 0)
      assert.equal((await runShellCli(cliBin, ['ui', 'status'], { cwd: liveRoot, env })).json.attached, true)
      switchedVerified = true
    } else if (cell.combination === 'cli+workbench') {
      const rmWb = removeWorkbench({ stateDir })
      assert.equal(rmWb.installed, false)
      assert.equal(rmWb.dataDirPreserved, true)
      assert.equal((await fetch(wbServer.origin + '/index.html')).status, 404)
      installWorkbench({ stateDir, artifactDir: wbRoot, keys, hostCompat })
      assert.equal((await fetch(wbServer.origin + '/index.html')).status, 200)
      assert.equal(existsSync(join(workbenchStatePaths(stateDir).dataDir, 'cell-workspace.json')), true)
      switchedVerified = true
    } else if (cell.combination === 'cli+ui+workbench') {
      assert.equal((await runShellCli(cliBin, ['ui', 'remove', '--yes'], { cwd: liveRoot, env })).code, 0)
      const rmWb = removeWorkbench({ stateDir })
      assert.equal(rmWb.dataDirPreserved, true)
      assert.equal((await callRpc(client2, 'storage.resources', 'search', { query: resolvedSha })).result.length, 1)
      assert.equal((await runShellCli(cliBin, ['ui', 'install', join(uiRoot, 'payload'), '--yes'], { cwd: liveRoot, env })).code, 0)
      installWorkbench({ stateDir, artifactDir: wbRoot, keys, hostCompat })
      assert.equal(existsSync(join(workbenchStatePaths(stateDir).dataDir, 'cell-workspace.json')), true)
      switchedVerified = true
    }

    // 7. Upgrade failure & rollback verification for v2.0.0-upgrade cells (plus real 2.0.0->2.1.0->rollback on blank:cli-only)
    let rollbackReport = null
    if (cell.cellId === 'blank:cli-only') {
      // Prove live engine slot rollback using real 2.0.0 & 2.1.0 runtimes from offline.json
      const downgrade = await runShellCli(cliBin, ['upgrade', 'unidataengine@2.0.0', '--yes'], { cwd: liveRoot, env })
      assert.equal(downgrade.code, 0, downgrade.stderr)
      const rbTo210 = await runShellCli(cliBin, ['rollback', 'unidataengine', '--yes'], { cwd: liveRoot, env })
      assert.equal(rbTo210.code, 0, rbTo210.stderr)
      assert.equal((await runShellCli(cliBin, ['status'], { cwd: liveRoot, env })).json.installed.find(p => p.id === 'unidataengine').version, '2.1.0')
    }
    if (cell.origin === 'v2.0.0-upgrade') {
      // Failed upgrade target (non-existent version) & cancelled rollback must leave 2.1.0 + v2.0.0 data intact
      const failedUpgrade = await runShellCli(cliBin, ['upgrade', 'unidataengine@9.9.9', '--yes'], { cwd: liveRoot, env })
      assert.notEqual(failedUpgrade.code, 0)
      const cancelledRb = await runShellCli(cliBin, ['rollback', 'unidataengine', '--no'], { cwd: liveRoot, env })
      assert.equal(cancelledRb.code, 6)
      await verifyV2DataAndReceiptsPreserved(liveRoot, v2Manifest, `${cell.cellId}:after-failed-upgrade`)

      // Baseline backup -> candidate -> retained + restored byte-for-byte v2.0.0 recovery
      const retainedDir = join(cellRoot, 'v2-retained')
      const restoredDir = join(cellRoot, 'v2-restored')
      const simCandidate = join(cellRoot, 'v2-rehearsal-sim')
      const origVerify = await verifyFixtureIntegrity(v2BaselineDir, { nowMs: DEFAULT_SYNTHETIC_NOW_MS })
      const rbRes = await preserveAndRollback({
        baselineBackupDir: v2BackupDir,
        candidateDir: simCandidate,
        retainedBackupDir: retainedDir,
        restoredDir,
        expectedBaselineInventory: v2BackupInventory,
      })
      assert.equal(rbRes.baselineRestoredByteForByte, true)
      const restVerify = await verifyFixtureIntegrity(restoredDir, { nowMs: DEFAULT_SYNTHETIC_NOW_MS })
      assert.equal(restVerify.verifiedDataReceipts, origVerify.verifiedDataReceipts)
      assert.equal(restVerify.verifiedFlowReceipts, origVerify.verifiedFlowReceipts)
      assert.equal(existsSync(join(retainedDir, 'snapshot/post-upgrade-2.1-note.json')), true)

      rollbackReport = {
        failedUpgradePreservedState: true,
        baselineRestoredByteForByte: true,
        verifiedDataReceipts: restVerify.verifiedDataReceipts,
        verifiedFlowReceipts: restVerify.verifiedFlowReceipts,
        retainedPostUpgradeArchived: true,
      }
    }

    // 8. Clean shutdown & verify zero dependency on VS Code
    const stopRes = await runShellCli(cliBin, ['stop'], { cwd: liveRoot, env })
    assert.equal(stopRes.code, 0, stopRes.stderr)
    daemonStopped = true
    const finalStatus = await runShellCli(cliBin, ['status'], { cwd: liveRoot, env })
    assert.equal(finalStatus.code, 0)
    assert.equal(finalStatus.json.running, false)

    if (cell.origin === 'v2.0.0-upgrade') {
      await verifyV2DataAndReceiptsPreserved(liveRoot, v2Manifest, `${cell.cellId}:after-stop`, {
        checkJobsSqlite: true,
      })
    }

    return {
      cellNumber: cell.cellNumber,
      cellId: cell.cellId,
      origin: cell.origin,
      combination: cell.combination,
      candidateSha: resolvedSha,
      status: 'passed',
      requiresVsCode: false,
      installedPackages: cell.expectedPackages,
      switchedVerified,
      revokedGrantNeverResurrected: true,
      abnormalExitRecovered: true,
      playwright: playwrightResults,
      ...(rollbackReport ? { rollback: rollbackReport } : {}),
    }
  } finally {
    if (wbServer) {
      await wbServer.close()
    }
    if (!daemonStopped && stateDir) {
      try {
        await stopDaemon(stateDir)
      } catch {
        /* ignore */
      }
    }
  }
}

export async function runNegativeMatrixChecks({
  workDir,
  releaseDir,
  trustedKey,
  keys,
  resolvedSha,
  hostCompat,
}) {
  const negDir = join(workDir, 'negative-checks')
  mkdirSync(negDir, { recursive: true, mode: 0o755 })
  const attackerKey = generateKeyPairSync('ed25519')
  const results = {}

  // 1. Mixed candidate SHA rejection (CANDIDATE_SHA_MISMATCH)
  const mismatchSha = resolvedSha === 'f'.repeat(40) ? 'e'.repeat(40) : 'f'.repeat(40)
  const mismatchReleaseDir = join(negDir, 'mismatch-release')
  await packSplitRelease({ outDir: mismatchReleaseDir, candidateSha: mismatchSha, signingKey: trustedKey })
  const mixedDir = join(negDir, 'mixed-release')
  cpSync(releaseDir, mixedDir, { recursive: true })
  cpSync(join(mismatchReleaseDir, 'unigateway-ui'), join(mixedDir, 'unigateway-ui'), { recursive: true })
  cpSync(join(mismatchReleaseDir, 'unigateway-ui.tar.gz'), join(mixedDir, 'unigateway-ui.tar.gz'))
  let mixedCode = null
  try {
    verifySplitRelease(mixedDir, { keys, hostCompat })
  } catch (err) {
    mixedCode = err.code
  }
  assert.equal(mixedCode, 'CANDIDATE_SHA_MISMATCH')
  results.mixedCandidateSha = { rejected: true, code: mixedCode }

  // 2. Tampered artifact digest & forged Ed25519 signature rejection
  const tamperExtract = join(negDir, 'tamper-ui')
  let tamperArchiveCode = null
  try {
    extractAndVerifySplitArchive(join(releaseDir, 'unigateway-ui.tar.gz'), tamperExtract, {
      keys,
      expectedArchiveSha256: '0'.repeat(64),
      expectedCandidateSha: resolvedSha,
      hostCompat,
    })
  } catch (err) {
    tamperArchiveCode = err.code
  }
  assert.equal(tamperArchiveCode, 'DIGEST_MISMATCH')

  const forgedWbDir = join(negDir, 'forged-wb')
  await buildWorkbenchUpgradeArtifact(forgedWbDir, {
    baseArtifactDir: join(releaseDir, 'union-workbench'),
    version: '2.1.9',
    signingKey: attackerKey,
  })
  let forgedSigCode = null
  try {
    verifySplitDirectory(join(forgedWbDir, 'union-workbench'), { keys, hostCompat })
  } catch (err) {
    forgedSigCode = err.code
  }
  assert.equal(forgedSigCode, 'BAD_SIGNATURE')
  results.tamperedDigestAndSignature = {
    rejected: true,
    archiveDigestCode: tamperArchiveCode,
    forgedSignatureCode: forgedSigCode,
  }

  // 3. Incompatible API version rejection (Management API v2 & Business RPC v2)
  const incompatUiDir = join(negDir, 'incompat-ui')
  mkdirSync(incompatUiDir, { recursive: true })
  buildManagementUiUpgradeSource(incompatUiDir, { version: '2.2.0', apiVersions: [2] })
  let uiIncompatCode = null
  try {
    verifySplitDirectory(join(releaseDir, 'unigateway-ui'), {
      keys,
      hostCompat: { ...hostCompat, supportedManagementApiVersions: [2] },
    })
  } catch (err) {
    uiIncompatCode = err.code
  }
  assert.equal(uiIncompatCode, 'UNSUPPORTED_API_VERSION')

  const incompatWbDir = join(negDir, 'incompat-wb')
  await buildWorkbenchUpgradeArtifact(incompatWbDir, {
    baseArtifactDir: join(releaseDir, 'union-workbench'),
    version: '2.2.0',
    signingKey: trustedKey,
    businessRpcVersions: [2],
  })
  let wbIncompatCode = null
  try {
    verifySplitDirectory(join(incompatWbDir, 'union-workbench'), { keys, hostCompat })
  } catch (err) {
    wbIncompatCode = err.code
  }
  assert.equal(wbIncompatCode, 'UNSUPPORTED_API_VERSION')
  results.incompatibleApiVersion = {
    rejected: true,
    managementUiCode: uiIncompatCode,
    workbenchCode: wbIncompatCode,
  }

  // 4. Revoked / expired v2.0.0 grant resurrection rejection
  const v2NegDir = join(negDir, 'v2-expired-grant')
  const v2NegBackup = join(negDir, 'v2-expired-backup')
  const v2NegSim = join(negDir, 'v2-expired-sim')
  const v2Manifest = buildScenarioFixture({
    scenario: 'expired-temp-grants',
    outDir: v2NegDir,
    nowMs: DEFAULT_SYNTHETIC_NOW_MS,
  })
  const backup = await createBaselineBackup(v2NegDir, v2NegBackup)
  const plan = computeUpgradePlan({
    scenario: 'expired-temp-grants',
    baselineManifest: v2Manifest,
    targetVersion: TARGET_UPGRADE_VERSION,
    splitPackages: ['unigateway.cli'],
    nowMs: DEFAULT_SYNTHETIC_NOW_MS,
  })
  let expiredInheritCode = null
  try {
    await simulateUpgrade({
      baselineBackupDir: backup.backupDir,
      candidateDir: v2NegSim,
      expectedBaselineInventory: backup.inventory,
      plan,
      confirmPlanDigest: plan.planDigest,
      attemptInheritExpiredGrants: true,
    })
  } catch (err) {
    expiredInheritCode = err.code
  }
  assert.equal(expiredInheritCode, 'EXPIRED_GRANT_MUST_NOT_INHERIT')
  results.revokedGrantResurrection = {
    rejected: true,
    code: expiredInheritCode,
  }

  return results
}

export async function runCombosMatrix({
  outDir,
  candidateSha,
  withPlaywright = true,
  hostCompat = {
    hostVersion: '2.1.0',
    supportedManagementApiVersions: [...SUPPORTED_MANAGEMENT_API_VERSIONS],
    supportedBusinessRpcVersions: [1],
  },
} = {}) {
  const workDir = outDir ? resolve(outDir) : mkdtempSync(join(tmpdir(), 'union-combos-matrix-'))
  mkdirSync(workDir, { recursive: true, mode: 0o755 })
  const createdTemp = !outDir

  const resolvedSha = resolveCandidateSha(candidateSha)
  const trustedKey = generateKeyPairSync('ed25519')
  const keys = { [DEFAULT_PUBLISHER]: trustedKey.publicKey }
  const publicKeyPem = trustedKey.publicKey.export({ type: 'spki', format: 'pem' })
  const keyId = sha256Hex(trustedKey.publicKey.export({ type: 'spki', format: 'der' }))
  const releaseDir = join(workDir, 'release')
  const verifiedExtractDir = join(workDir, 'verified-extract')

  let pw = null
  try {
    const packed = await packSplitRelease({
      outDir: releaseDir,
      candidateSha: resolvedSha,
      signingKey: trustedKey,
      rehearsal: true,
    })
    const verifiedRelease = verifySplitRelease(releaseDir, {
      keys,
      extractBaseDir: verifiedExtractDir,
      hostCompat,
      distUiDir: DEFAULT_DIST_UI_DIR,
      workbenchDistDir: DEFAULT_WORKBENCH_DIST_DIR,
    })
    assert.equal(verifiedRelease.verified, true)
    assert.equal(verifiedRelease.candidateSha, resolvedSha)

    if (withPlaywright) {
      pw = startMatrixPlaywrightSession()
    }

    const cellDefinitions = getMatrixCellDefinitions()
    const cells = []
    for (const cell of cellDefinitions) {
      cells.push(
        await runSingleMatrixCell({
          cell,
          workDir,
          releaseDir,
          signingKey: trustedKey,
          keys,
          resolvedSha,
          hostCompat,
          pw,
        }),
      )
    }

    const negativeChecks = await runNegativeMatrixChecks({
      workDir,
      releaseDir,
      trustedKey,
      keys,
      resolvedSha,
      hostCompat,
    })

    const report = {
      ok: true,
      candidateSha: resolvedSha,
      baselineTag: BASELINE_TAG,
      baselineCommit: BASELINE_COMMIT,
      releaseVersion: SPLIT_RELEASE_VERSION,
      platform: `${process.platform}-${process.arch}`,
      nodeVersion: process.version,
      playwrightEnabled: withPlaywright,
      signingSource: {
        publisher: DEFAULT_PUBLISHER,
        algorithm: 'ed25519',
        keyId,
        publicKeyPem,
      },
      artifacts: packed.releaseIndex.artifacts,
      compatMatrix: buildCompatMatrix(packed.releaseIndex),
      rollbackInstructions: buildRollbackInstructions(resolvedSha),
      cellsTotal: cells.length,
      cellsPassed: cells.filter(c => c.status === 'passed').length,
      cells,
      negativeChecks,
    }

    if (!createdTemp) {
      writeFileSync(join(workDir, 'combos-matrix-report.json'), JSON.stringify(report, null, 2) + '\n', {
        mode: 0o600,
      })
    }

    return report
  } finally {
    if (pw) {
      await pw.close()
    }
    if (createdTemp) {
      rmSync(workDir, { recursive: true, force: true })
    }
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
  const report = await runCombosMatrix({
    outDir: values['out-dir'],
    candidateSha: values['candidate-sha'],
    withPlaywright: !values['no-playwright'],
  })
  if (values.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(
      `Verified ${report.cellsPassed}/${report.cellsTotal} combination matrix cells on candidateSha=${report.candidateSha} (playwright=${report.playwrightEnabled})`,
    )
    for (const [name, info] of Object.entries(report.artifacts)) {
      console.log(`  ${name} (${info.id}@${info.version}) sha256=${info.archiveSha256}`)
    }
  }
}
