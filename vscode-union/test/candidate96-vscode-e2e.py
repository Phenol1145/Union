#!/usr/bin/env python3
"""
Real isolated VS Code 1.151.1 offline single-host candidate E2E & v2.0.0 benchmark (#96, #76).

Verifies:
1. Offline single-VSIX (`union.union-2.1.0.vsix`) install in isolated VS Code
   (`--user-data-dir`, `--extensions-dir`, `--proxy-server=http://127.0.0.1:1`,
   `code --list-extensions` == `['union.union@2.1.0']`).
2. Empty-window startup loads 0/18 functional modules (`totalLoadCount === 0`,
   `startupSecretProbeCount === 0`) and registers all 353 declared commands.
3. Pre-activation `setModuleEnabled(id, false)` fix (`#89`/`#90`/`#91`): disabling
   a still-'registered' module immediately sets `frontendServices.modules`
   `enabled: false` and intercepts invocations with `MODULE_DISABLED`.
4. All 18 real migrated builtin modules activate & deactivate INDIVIDUALLY
   (`loadCount === 1`, `setupCount === 1`, zero sibling leaks) AND TOGETHER
   in the same window (`activatedModules.length === 18`, zero duplicate commands),
   with clean teardown & re-activation (`loadCount === 1`, `setupCount === 2`).
5. Repeatable startup & lazy-load benchmark comparing single-host `union.union`
   VSIX against the `v2.0.0` `18+1` multi-VSIX baseline (`pack.py`).

Usage:
  python3 -I -B vscode-union/test/candidate96-vscode-e2e.py
  python3 -I -B vscode-union/test/candidate96-vscode-e2e.py vscode-union/dist/union.union-2.1.0.vsix --samples 3
"""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
import zipfile
import io

DEFAULT_CODE = '/Applications/Visual Studio Code.app/Contents/MacOS/Code'
DEFAULT_CLI = shutil.which('code') or '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'
REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_VSIX = REPO_ROOT / 'vscode-union' / 'dist' / 'union.union-2.1.0.vsix'

E2E_RUNNER_JS = r"""
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vscode = require('vscode')
const { setTimeout: delay } = require('node:timers/promises')

const ALL_18_COMMANDS = [
  ['uniagents', 'uniagents.openDashboard'],
  ['unianki', 'unianki.refresh'],
  ['unichem', 'unichem.openWorkbench'],
  ['unidata', 'unidataset.refresh'],
  ['unidesign', 'unidesign.openStudio'],
  ['unidit', 'unidit.refreshVaultIndex'],
  ['uniidentity', 'uniidentity.openStudio'],
  ['unikeys', 'unikeys.openStudio'],
  ['unilab', 'unilab.openWorkbench'],
  ['unimanager', 'unimanager.openWorkbench'],
  ['unimap', 'unimap.open'],
  ['unimcp', 'uniconsole.open'],
  ['unioffice', 'unidoc.refreshOfficeWorkspace'],
  ['unipapers', 'unipapers.openPdfForAnnotation'],
  ['unisearch', 'unisearch.openBrowser'],
  ['uniskills', 'uniskills.openBrowser'],
  ['unistorage', 'unistorage.openWorkbench'],
  ['unitime', 'unitime.openWorkbench'],
]

exports.run = async function () {
  const root = fs.realpathSync(process.env.UNION_E2E_ROOT)
  const expectedExtPrefix = fs.realpathSync(process.env.UNION_E2E_EXT_DIR)
  const report = {
    vscode: vscode.version,
    extensionId: 'union.union',
    phases: {},
  }

  try {
    // 1. Verify ONLY union.union is installed under union.*
    const unionExts = vscode.extensions.all.filter((e) => e.id.toLowerCase().startsWith('union.'))
    assert.deepEqual(
      unionExts.map((e) => e.id.toLowerCase()),
      ['union.union'],
      'Expected ONLY union.union installed',
    )

    const ext = vscode.extensions.getExtension('union.union')
    assert.ok(ext, 'union.union must be installed')
    assert.ok(
      fs.realpathSync(ext.extensionPath).startsWith(expectedExtPrefix),
      `Expected extensionPath under isolated extensions dir, got ${ext.extensionPath}`,
    )
    assert.equal(ext.packageJSON.main, './dist/extension.js')
    assert.equal(ext.packageJSON.extensionPack, undefined)
    assert.equal(ext.packageJSON.unionHost?.kind, 'single-host')
    assert.equal(
      (ext.packageJSON.activationEvents || []).includes('onCommand:type'),
      false,
      'Single-host extension must NOT declare onCommand:type',
    )

    const api = await ext.activate()
    assert.equal(ext.isActive, true)
    assert.equal(api.hostKind, 'single-host')

    // 2. Empty startup: 0 functional modules loaded, 353 declared commands present
    const startupDiag = api.getDiagnostics()
    assert.deepEqual(startupDiag.activatedModules, [], 'Empty window must load 0 modules')
    assert.equal(startupDiag.registeredModules.length, 18)
    assert.equal(startupDiag.loadedBuiltinFiles.length, 0)
    assert.equal(startupDiag.totalLoadCount, 0)
    assert.equal(startupDiag.totalSetupCount, 0)
    assert.equal(startupDiag.startupSecretProbeCount, 0)

    const declaredCmds = (ext.packageJSON.contributes?.commands || []).map((c) => c.command)
    assert.equal(declaredCmds.length, 353, 'Expected 353 declared commands in single-host manifest')
    assert.ok(!declaredCmds.includes('unidataset.rebuildVaultIndex'))
    const liveCommands = new Set(await vscode.commands.getCommands(true))
    const missingCmds = declaredCmds.filter((id) => !liveCommands.has(id))
    assert.deepEqual(missingCmds, [], `Missing declared commands: ${missingCmds.slice(0, 10).join(', ')}`)

    report.phases.emptyStartup = {
      ok: true,
      registeredCount: startupDiag.registeredModules.length,
      declaredCommands: declaredCmds.length,
      totalLoadCount: startupDiag.totalLoadCount,
      startupMs: startupDiag.startupMs,
    }

    // 3. Pre-activation setModuleEnabled(false) fix (#89/#90/#91)
    const preMod = api.frontendServices.modules.getModule('union.unistorage')
    assert.equal(preMod?.state, 'registered')
    assert.equal(preMod?.enabled, true)

    await vscode.commands.executeCommand('union.host.setModuleEnabled', 'unistorage', false)
    assert.equal(api.isModuleEnabled('unistorage'), false)
    assert.equal(api.getLoadStats('unistorage').loadCount, 0)
    const disabledPreMod = api.frontendServices.modules.getModule('union.unistorage')
    assert.equal(disabledPreMod?.state, 'disabled', 'Pre-activation disable must set state=disabled')
    assert.equal(disabledPreMod?.enabled, false, 'Pre-activation disable must set enabled=false')
    assert.equal(api.frontendServices.modules.hasCapability('union.unistorage', 'view.render'), false)

    const blockedPre = await vscode.commands.executeCommand('unistorage.openWorkbench')
    assert.equal(blockedPre.ok, false)
    assert.equal(blockedPre.intercepted, true)
    assert.equal(blockedPre.reason, 'MODULE_DISABLED')
    assert.equal(api.getLoadStats('unistorage').loadCount, 0)

    await vscode.commands.executeCommand('union.host.setModuleEnabled', 'unistorage', true)
    const reEnabledPre = api.frontendServices.modules.getModule('union.unistorage')
    assert.equal(reEnabledPre?.state, 'registered')
    assert.equal(reEnabledPre?.enabled, true)
    report.phases.preActivationDisableFix = {
      ok: true,
      disabledBeforeActivation: true,
      interceptedReason: blockedPre.reason,
      loadCountWhileDisabled: 0,
    }

    // 4. Individual activate + deactivate for ALL 18 modules
    const individualResults = []
    for (const [shortId, cmdId] of ALL_18_COMMANDS) {
      assert.equal(api.isModuleActive(shortId), false, `${shortId} must be inactive before trigger`)
      const res = await vscode.commands.executeCommand(cmdId)
      assert.equal(res.ok, true, `Individual activation failed for ${shortId} (${cmdId}): ${JSON.stringify(res)}`)
      assert.equal(api.isModuleActive(shortId), true)
      const stats = api.getLoadStats(shortId)
      assert.equal(stats.loadCount, 1, `${shortId} loadCount should be 1`)
      assert.equal(stats.setupCount, 1, `${shortId} setupCount should be 1`)
      assert.deepEqual(
        api.getDiagnostics().activatedModules,
        [`union.${shortId}`],
        `Expected ONLY union.${shortId} active during individual test`,
      )

      const dec = await api.deactivateModule(shortId)
      assert.deepEqual(dec, [`union.${shortId}`])
      assert.equal(api.isModuleActive(shortId), false)
      assert.deepEqual(api.getDiagnostics().activatedModules, [])
      individualResults.push({ moduleId: shortId, commandId: cmdId, loadCount: stats.loadCount, deactivated: true })
    }
    report.phases.individualAll18 = {
      ok: true,
      count: individualResults.length,
      modules: individualResults,
    }

    // 5. Co-activate ALL 18 modules together in the same VS Code window
    for (const [shortId, cmdId] of ALL_18_COMMANDS) {
      const res = await vscode.commands.executeCommand(cmdId)
      assert.equal(res.ok, true, `Co-activation failed for ${shortId} (${cmdId})`)
      assert.equal(api.isModuleActive(shortId), true)
      assert.equal(api.getLoadStats(shortId).loadCount, 1, `${shortId} bundle must only load once across host lifetime`)
      assert.equal(api.getLoadStats(shortId).setupCount, 2, `${shortId} setupCount should be 2 on 2nd activation`)
    }
    const coDiag = api.getDiagnostics()
    assert.equal(coDiag.activatedModules.length, 18)
    assert.equal(coDiag.loadedBuiltinFiles.length, 18)
    assert.equal(coDiag.totalLoadCount, 18)
    assert.equal(coDiag.totalSetupCount, 36)
    assert.equal(coDiag.failedModules.length, 0)

    const mgrStatus = await vscode.commands.executeCommand('union.manager.getStatus')
    assert.equal(mgrStatus.summary.total, 18)
    assert.equal(mgrStatus.summary.activeCount, 18)
    assert.equal(mgrStatus.summary.failedCount, 0)

    // Negative controls while all 18 active: unknown command + active disable + fault isolation
    const unknownOut = await api.dispatchCommand('union.nonexistent.command.96')
    assert.equal(unknownOut.ok, false)
    assert.equal(unknownOut.errorCode, 'NOT_FOUND')

    await api.setModuleEnabled('unichem', false)
    assert.equal(api.isModuleActive('unichem'), false)
    assert.equal(api.frontendServices.modules.getModule('union.unichem')?.enabled, false)
    const blockedChem = await vscode.commands.executeCommand('unichem.openWorkbench')
    assert.equal(blockedChem.ok, false)
    assert.equal(blockedChem.intercepted, true)
    assert.equal(blockedChem.reason, 'MODULE_DISABLED')
    await api.setModuleEnabled('unichem', true)
    const reChem = await vscode.commands.executeCommand('unichem.openWorkbench')
    assert.equal(reChem.ok, true)
    assert.equal(api.getLoadStats('unichem').loadCount, 1)

    // Deactivate all 18 together, then re-activate unimap cleanly
    for (const [shortId] of ALL_18_COMMANDS) {
      await api.deactivateModule(shortId)
      assert.equal(api.isModuleActive(shortId), false)
    }
    assert.deepEqual(api.getDiagnostics().activatedModules, [])

    const reMap = await vscode.commands.executeCommand('unimap.open')
    assert.equal(reMap.ok, true)
    assert.equal(api.isModuleActive('unimap'), true)
    assert.equal(api.getLoadStats('unimap').loadCount, 1)

    await api.deactivateModule('unimap')
    assert.deepEqual(api.getDiagnostics().activatedModules, [])

    // 6. Real VS Code editor typing test (Gate 2 Finding 1: `type` command must never be hijacked/swallowed)
    const typingDoc = await vscode.workspace.openTextDocument({ language: 'plaintext', content: '' })
    await vscode.window.showTextDocument(typingDoc)
    assert.equal(api.isModuleActive('unikeys'), false, 'unikeys must remain inactive before typing')
    await vscode.commands.executeCommand('type', { text: 'abc' })
    assert.equal(typingDoc.getText(), 'abc', 'Normal typing must insert abc before unikeys activation')
    assert.equal(api.isModuleActive('unikeys'), false, 'Typing must NOT force-activate unikeys')

    // Enable/activate unikeys, then type again
    const ukOpen = await vscode.commands.executeCommand('unikeys.openStudio')
    assert.equal(ukOpen.ok, true)
    await vscode.window.showTextDocument(typingDoc)
    await vscode.commands.executeCommand('type', { text: 'def' })
    assert.equal(typingDoc.getText(), 'abcdef', 'Normal typing must pass through when unikeys is active')

    // Disable unikeys, then type again -> must NOT swallow or emit MODULE_DISABLED
    await api.setModuleEnabled('unikeys', false)
    await vscode.window.showTextDocument(typingDoc)
    await vscode.commands.executeCommand('type', { text: 'ghi' })
    assert.equal(typingDoc.getText(), 'abcdefghi', 'Normal typing must still work when unikeys is disabled')
    await api.setModuleEnabled('unikeys', true)
    await api.deactivateModule('unikeys').catch(() => {})

    await delay(50)
    report.phases.editorTyping = {
      ok: true,
      finalText: typingDoc.getText(),
      onCommandTypeDeclared: (ext.packageJSON.activationEvents || []).includes('onCommand:type'),
    }
    report.phases.coActivateAll18 = {
      ok: true,
      activeCount: coDiag.activatedModules.length,
      loadedBuiltinFiles: coDiag.loadedBuiltinFiles.length,
      totalLoadCount: coDiag.totalLoadCount,
      failedCount: coDiag.failedModules.length,
      negativeUnknownCode: unknownOut.errorCode,
      negativeDisabledReason: blockedChem.reason,
      cleanTeardownAndReactivate: true,
    }
  } catch (err) {
    report.error = err && err.stack ? err.stack : String(err)
    throw err
  } finally {
    fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report, null, 2))
  }
}
"""

BENCH_SINGLE_RUNNER_JS = r"""
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vscode = require('vscode')
const { setTimeout: delay } = require('node:timers/promises')

const CORE_4_COMMANDS = [
  'uniidentity.openStudio',
  'uniskills.openBrowser',
  'uniagents.openDashboard',
  'uniconsole.open',
]

const ALL_18_COMMANDS = [
  'uniagents.openDashboard',
  'unianki.refresh',
  'unichem.openWorkbench',
  'unidataset.refresh',
  'unidesign.openStudio',
  'unidit.refreshVaultIndex',
  'uniidentity.openStudio',
  'unikeys.openStudio',
  'unilab.openWorkbench',
  'unimanager.openWorkbench',
  'unimap.open',
  'uniconsole.open',
  'unidoc.refreshOfficeWorkspace',
  'unipapers.openPdfForAnnotation',
  'unisearch.openBrowser',
  'uniskills.openBrowser',
  'unistorage.openWorkbench',
  'unitime.openWorkbench',
]

exports.run = async function () {
  const outPath = process.env.UNION_BENCH_OUT
  try {
    const launchStartedEpochMs = Number(process.env.UNION_BENCH_LAUNCH_MS)
    const runnerEnteredEpochMs = Date.now()
    const wallLaunchToReadyMs = Math.max(0, runnerEnteredEpochMs - launchStartedEpochMs)

    const ext = vscode.extensions.getExtension('union.union')
    assert.ok(ext, 'union.union must be present')

    const tAct0 = performance.now()
    const api = await ext.activate()
    const emptyWindowActivateMs = performance.now() - tAct0

    // Allow any pending onStartupFinished microtasks to settle
    await delay(150)
    const emptyDiag = api.getDiagnostics()
    assert.deepEqual(emptyDiag.activatedModules, [], 'Single-host must load 0 functional modules on empty window')

    const tFirst0 = performance.now()
    const firstRes = await vscode.commands.executeCommand('uniidentity.openStudio')
    const firstModuleLoadMs = performance.now() - tFirst0
    assert.equal(firstRes.ok, true)
    assert.equal(api.getDiagnostics().totalLoadCount, 1)

    const tCore0 = performance.now()
    for (const cmd of CORE_4_COMMANDS.slice(1)) {
      const r = await vscode.commands.executeCommand(cmd)
      assert.equal(r.ok, true)
    }
    const fourCoreRestMs = performance.now() - tCore0
    const fourCoreModulesActivationMs = firstModuleLoadMs + fourCoreRestMs

    const tRest0 = performance.now()
    for (const cmd of ALL_18_COMMANDS) {
      if (CORE_4_COMMANDS.includes(cmd)) continue
      const r = await vscode.commands.executeCommand(cmd)
      assert.equal(r.ok, true)
    }
    const all18RestMs = performance.now() - tRest0
    const all18ModulesActivationMs = fourCoreModulesActivationMs + all18RestMs

    assert.equal(api.getDiagnostics().activatedModules.length, 18)

    fs.writeFileSync(
      outPath,
      JSON.stringify({
        mode: 'single-host',
        vscode: vscode.version,
        wallLaunchToReadyMs,
        emptyWindowActivateMs,
        kernelStartupMs: emptyDiag.startupMs,
        unusedModulesLoadedOnEmptyWindow: emptyDiag.activatedModules.length,
        modulesLoadedAfterFirstTrigger: 1,
        firstModuleLoadMs,
        fourCoreModulesActivationMs,
        all18ModulesActivationMs,
      }),
    )
  } catch (err) {
    fs.writeFileSync(outPath, JSON.stringify({ error: err && err.stack ? err.stack : String(err) }))
    throw err
  }
}
"""

BENCH_V200_RUNNER_JS = r"""
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vscode = require('vscode')
const { setTimeout: delay } = require('node:timers/promises')

const FUNCTIONAL_18 = [
  'union.uniagents',
  'union.unianki',
  'union.unichem',
  'union.unidata',
  'union.unidesign',
  'union.unidit',
  'union.unioffice',
  'union.uniidentity',
  'union.unikeys',
  'union.unilab',
  'union.unimanager',
  'union.unimap',
  'union.unistorage',
  'union.unimcp',
  'union.unipapers',
  'union.unisearch',
  'union.uniskills',
  'union.unitime',
]

const CORE_4_ENTRIES = [
  ['union.uniidentity', 'uniidentity.openStudio'],
  ['union.uniskills', 'uniskills.openBrowser'],
  ['union.uniagents', 'uniagents.openDashboard'],
  ['union.unimcp', 'uniconsole.open'],
]

exports.run = async function () {
  const outPath = process.env.UNION_BENCH_OUT
  try {
    const launchStartedEpochMs = Number(process.env.UNION_BENCH_LAUNCH_MS)
    const runnerEnteredEpochMs = Date.now()
    const wallLaunchToReadyMs = Math.max(0, runnerEnteredEpochMs - launchStartedEpochMs)

    // Allow VS Code onStartupFinished to settle as in real empty-window startup
    await delay(150)

    const loadedExts = FUNCTIONAL_18.map((id) => vscode.extensions.getExtension(id)).filter(Boolean)
    assert.equal(loadedExts.length, 18, `Expected all 18 v2.0.0 extensions, got ${loadedExts.length}`)
    const unusedModulesLoadedOnEmptyWindow = loadedExts.filter((e) => e.isActive).length

    const tFirst0 = performance.now()
    const idExt = vscode.extensions.getExtension('union.uniidentity')
    await idExt.activate()
    await vscode.commands.executeCommand('uniidentity.openStudio')
    const firstModuleLoadMs = performance.now() - tFirst0

    const tCore0 = performance.now()
    for (const [extId, cmd] of CORE_4_ENTRIES.slice(1)) {
      const e = vscode.extensions.getExtension(extId)
      await e.activate()
      await vscode.commands.executeCommand(cmd)
    }
    const fourCoreModulesActivationMs = firstModuleLoadMs + (performance.now() - tCore0)

    const activationErrors = []
    const tRest0 = performance.now()
    for (const extId of FUNCTIONAL_18) {
      const e = vscode.extensions.getExtension(extId)
      if (!e.isActive) {
        try {
          await e.activate()
        } catch (err) {
          activationErrors.push({ extId, message: err && err.message ? err.message : String(err) })
        }
      }
    }
    const all18ModulesActivationMs = fourCoreModulesActivationMs + (performance.now() - tRest0)

    fs.writeFileSync(
      outPath,
      JSON.stringify({
        mode: 'v2.0.0-multi-vsix',
        vscode: vscode.version,
        wallLaunchToReadyMs,
        emptyWindowActivateMs: wallLaunchToReadyMs,
        unusedModulesLoadedOnEmptyWindow,
        modulesLoadedAfterFirstTrigger: loadedExts.filter((e) => e.isActive).length,
        firstModuleLoadMs,
        fourCoreModulesActivationMs,
        all18ModulesActivationMs,
        activationErrors,
      }),
    )
  } catch (err) {
    fs.writeFileSync(outPath, JSON.stringify({ error: err && err.stack ? err.stack : String(err) }))
    throw err
  }
}
"""


def compute_stats(values):
    vals = [float(v) for v in values]
    s = sorted(vals)
    n = len(s)
    if n == 0:
        return {'samples': 0, 'min': 0, 'median': 0, 'mean': 0, 'p95': 0, 'max': 0, 'stddev': 0}
    idx = (n - 1) * 0.95
    lo = math.floor(idx)
    hi = math.ceil(idx)
    p95 = s[lo] if lo == hi else s[lo] * (1 - (idx - lo)) + s[hi] * (idx - lo)
    return {
        'samples': n,
        'min': round(s[0], 2),
        'median': round(statistics.median(s), 2),
        'mean': round(statistics.mean(s), 2),
        'p95': round(p95, 2),
        'max': round(s[-1], 2),
        'stddev': round(statistics.pstdev(s), 2),
    }


def make_isolated_env(root: Path, extra: dict | None = None) -> dict[str, str]:
    env = {
        k: os.environ[k]
        for k in ['PATH', 'LANG', 'DISPLAY', 'XDG_RUNTIME_DIR', 'WAYLAND_DISPLAY']
        if k in os.environ
    }
    env.update(
        HOME=str(root),
        CFFIXED_USER_HOME=str(root),
        TMPDIR=str(root),
        SHELL='/bin/sh',
        HTTP_PROXY='http://127.0.0.1:1',
        HTTPS_PROXY='http://127.0.0.1:1',
        UNI_STATE_DIR=str(root / 'state'),
        UNI_SERVER_URL='http://127.0.0.1:1',
    )
    if extra:
        env.update(extra)
    return env


def write_offline_settings(profile_dir: Path, workspace_dir: Path):
    (profile_dir / 'User').mkdir(parents=True, exist_ok=True)
    settings = {
        'workbench.startupEditor': 'none',
        'git.enabled': False,
        'chat.disableAIFeatures': True,
        'telemetry.telemetryLevel': 'off',
        'update.mode': 'none',
        'extensions.autoUpdate': False,
        'extensions.autoCheckUpdates': False,
        'workbench.enableExperiments': False,
        'window.restoreWindows': 'none',
        'security.workspace.trust.enabled': False,
        'unimcp.enableCompanion': False,
        'unimcp.enableIpcServer': False,
        'unidit.enableGhostText': False,
        'unidit.enableTurboCompletion': False,
        'unidit.vaultPath': str(workspace_dir),
        'unidoc.vaultPath': str(workspace_dir),
        'unidoc.libreofficeBackend': 'off',
        'unidoc.liveBlockSync': False,
        'unimap.unikeys.autoReload': False,
        'unipapers.zoteroDataDir': str(profile_dir / 'empty-zotero'),
        'unidataset.autoSync': False,
        'unipapers.apiBaseUrl': 'http://127.0.0.1:1',
    }
    for name in [
        'uniidentity', 'uniskills', 'uniagents', 'unimcp', 'unimap',
        'unimaterials', 'unidataset', 'unidoc', 'unistorage', 'unichem',
        'unidit', 'unianki', 'unipapers', 'unisearch', 'unilab',
        'unitime', 'unimanager', 'unidesign',
    ]:
        settings[f'{name}.serverUrl'] = 'http://127.0.0.1:1'
    (profile_dir / 'User' / 'settings.json').write_text(json.dumps(settings), encoding='utf-8')


def run_cli(cli: Path, profile: Path, ext_dir: Path, cwd: Path, env: dict[str, str], *cli_args: str) -> str:
    common = [
        f'--user-data-dir={profile}',
        f'--extensions-dir={ext_dir}',
        '--disable-telemetry',
        '--disable-updates',
        '--use-inmemory-secretstorage',
    ]
    if sys.platform == 'darwin':
        common.append('--use-mock-keychain')
    proc = subprocess.run(
        [str(cli), *common, *cli_args],
        cwd=cwd,
        env=env,
        timeout=120,
        capture_output=True,
        text=True,
    )
    if proc.returncode != 0:
        raise RuntimeError(f'VS Code CLI failed ({cli_args}):\n{proc.stdout}\n{proc.stderr}')
    return proc.stdout.strip()


def run_single_host_e2e(vsix_path: Path, cli: Path, code: Path, *, setup=None, launches=1) -> dict:
    with tempfile.TemporaryDirectory(prefix='union-96-e2e-', dir='/tmp' if sys.platform == 'darwin' else None) as tmp:
        root = Path(tmp).resolve()
        profile = root / 'profile'
        ext_dir = root / 'extensions'
        workspace = root / 'workspace'
        ext_dir.mkdir(parents=True)
        workspace.mkdir(parents=True)
        write_offline_settings(profile, workspace)
        trace_file = root / 'host-trace.jsonl'
        env = make_isolated_env(
            root,
            {
                'UNION_E2E_ROOT': str(root),
                'UNION_E2E_EXT_DIR': str(ext_dir),
                'UNION_HOST_TRACE_FILE': str(trace_file),
            },
        )

        initial = [x for x in run_cli(cli, profile, ext_dir, root, env, '--list-extensions').splitlines() if x.strip()]
        assert initial == [], f'Expected empty extensions dir, got {initial}'

        run_cli(cli, profile, ext_dir, root, env, '--install-extension', str(vsix_path), '--force')
        installed = [
            x for x in run_cli(cli, profile, ext_dir, root, env, '--list-extensions', '--show-versions').splitlines() if x.strip()
        ]
        assert installed == ['union.union@2.1.0'], f'Expected ONLY union.union@2.1.0, got {installed}'

        installed_dirs = [p for p in ext_dir.iterdir() if p.is_dir() and p.name.startswith('union.union-')]
        assert len(installed_dirs) == 1, f'Expected 1 union.union dir in {ext_dir}, got {installed_dirs}'
        runner_dst = root / 'runner.cjs'
        runner_dst.write_text(E2E_RUNNER_JS, encoding='utf-8')

        args = [
            str(code),
            f'--user-data-dir={profile}',
            f'--extensions-dir={ext_dir}',
            '--disable-telemetry',
            '--disable-updates',
            '--use-inmemory-secretstorage',
            f'--extensionDevelopmentPath={installed_dirs[0]}',
            f'--extensionTestsPath={runner_dst}',
            '--disable-background-networking',
            '--proxy-server=http://127.0.0.1:1',
            '--skip-welcome',
            '--skip-release-notes',
            '--disable-workspace-trust',
            '--locale=en',
            '--new-window',
            str(workspace),
        ]
        if sys.platform == 'darwin':
            args.insert(1, '--use-mock-keychain')

        if setup:
            setup(root, env)
        reports = []
        for launch in range(launches):
            (root / 'result.json').unlink(missing_ok=True)
            env['UNION_TEST_LAUNCH'] = str(launch)
            proc = subprocess.run(args, cwd=root, env=env, capture_output=True, text=True, timeout=120)
            result_path = root / 'result.json'
            if not result_path.is_file():
                raise RuntimeError(
                    f'Missing result.json from single-host E2E (rc={proc.returncode}):\n'
                    f'STDOUT:\n{proc.stdout[-1500:]}\nSTDERR:\n{proc.stderr[-1500:]}'
                )
            report = json.loads(result_path.read_text(encoding='utf-8'))
            if proc.returncode != 0 or 'error' in report:
                raise RuntimeError(f'Single-host E2E failed on launch {launch + 1} (rc={proc.returncode}): {report.get("error")}\n'
                                   f'STDERR:\n{proc.stderr[-1200:]}')
            reports.append(report)
        if launches > 1:
            report = {'sessions': reports, 'vscode': report['vscode']}
        trace_lines = [l for l in trace_file.read_text(encoding='utf-8').splitlines() if l.strip()] if trace_file.is_file() else []
        report['installedExtensions'] = installed
        report['traceEntries'] = len(trace_lines)
        return report


def run_bench_iteration(
    code: Path,
    root: Path,
    ext_dir: Path,
    dev_paths: list[Path],
    runner_js: str,
    iter_tag: str,
) -> dict:
    run_root = root / f'run-{iter_tag}'
    profile = run_root / 'profile'
    workspace = run_root / 'workspace'
    workspace.mkdir(parents=True, exist_ok=True)
    write_offline_settings(profile, workspace)
    runner_path = run_root / 'runner.cjs'
    runner_path.write_text(runner_js, encoding='utf-8')
    out_path = run_root / 'bench.json'

    launch_ms = int(time.time() * 1000)
    env = make_isolated_env(
        run_root,
        {
            'UNION_BENCH_OUT': str(out_path),
            'UNION_BENCH_LAUNCH_MS': str(launch_ms),
        },
    )
    args = [
        str(code),
        f'--user-data-dir={profile}',
        f'--extensions-dir={ext_dir}',
        '--disable-telemetry',
        '--disable-updates',
        '--use-inmemory-secretstorage',
        *[f'--extensionDevelopmentPath={p}' for p in dev_paths],
        f'--extensionTestsPath={runner_path}',
        '--disable-background-networking',
        '--proxy-server=http://127.0.0.1:1',
        '--skip-welcome',
        '--skip-release-notes',
        '--disable-workspace-trust',
        '--locale=en',
        '--new-window',
        str(workspace),
    ]
    if sys.platform == 'darwin':
        args.insert(1, '--use-mock-keychain')

    proc = subprocess.run(args, cwd=run_root, env=env, capture_output=True, text=True, timeout=120)
    if proc.returncode != 0 or not out_path.is_file():
        raise RuntimeError(
            f'Benchmark run {iter_tag} failed (rc={proc.returncode}):\n'
            f'STDOUT:\n{proc.stdout[-1200:]}\nSTDERR:\n{proc.stderr[-1200:]}'
        )
    return json.loads(out_path.read_text(encoding='utf-8'))


# Phenol1145/Union v2.0.0 release asset Union-VSIX-2.0.0.zip.
V2_SHA256 = '8f721986b47b18d0a254deeea7b62c5a5bf45585ccc6c3697de10173e35a5526'


def extract_v2_release(archive: Path, dest: Path) -> dict:
    data = archive.read_bytes()
    if hashlib.sha256(data).hexdigest() != V2_SHA256:
        raise ValueError('Expected the original Union-VSIX-2.0.0.zip release digest')
    dest.mkdir()
    with zipfile.ZipFile(io.BytesIO(data)) as release:
        records = json.loads(release.read('extensions.json'))
        for record in records.values():
            name = record['file']
            content = release.read(name)
            if Path(name).name != name or not name.endswith('.vsix') or hashlib.sha256(content).hexdigest() != record['sha256']:
                raise ValueError('Invalid VSIX in the v2.0.0 baseline')
            (dest / name).write_bytes(content)
    return records


def run_benchmark(vsix_path: Path, cli: Path, code: Path, samples: int, v2_zip: Path | None = None) -> dict:
    sys.path.insert(0, str(REPO_ROOT / 'scripts' / 'platform' / 'vsix'))
    import pack

    with tempfile.TemporaryDirectory(prefix='union-96-bench-', dir='/tmp' if sys.platform == 'darwin' else None) as tmp:
        root = Path(tmp).resolve()

        # Setup A: Single-host union.union VSIX
        sh_root = root / 'single-host'
        sh_ext_dir = sh_root / 'extensions'
        sh_cli_profile = sh_root / 'cli-profile'
        sh_ext_dir.mkdir(parents=True)
        sh_cli_profile.mkdir(parents=True)
        sh_env = make_isolated_env(sh_root)
        run_cli(cli, sh_cli_profile, sh_ext_dir, sh_root, sh_env, '--install-extension', str(vsix_path), '--force')
        sh_installed = [x for x in run_cli(cli, sh_cli_profile, sh_ext_dir, sh_root, sh_env, '--list-extensions', '--show-versions').splitlines() if x.strip()]
        assert sh_installed == ['union.union@2.1.0']
        sh_dev_paths = [p for p in sh_ext_dir.iterdir() if p.is_dir() and p.name.startswith('union.union-')]

        # Setup B: v2.0.0 18+1 multi-VSIX baseline via pack.py
        v2_pack_tmp = root / 'v2-pack-work'
        v2_pack_out = root / 'v2-pack-out'
        v2_pack_tmp.mkdir()
        v2_pack_out.mkdir()
        v2_pack_env = pack.environment(v2_pack_tmp)
        v2_records = (extract_v2_release(v2_zip, v2_pack_out / 'release') if v2_zip
                      else pack.package(REPO_ROOT, v2_pack_out, False, v2_pack_env, v2_pack_tmp))
        assert len(v2_records) == 19

        v2_vsix_dir = v2_pack_out / 'release'
        v2_total_bytes = sum((v2_vsix_dir / rec['file']).stat().st_size for rec in v2_records.values())

        v2_root = root / 'v2-host'
        v2_ext_dir = v2_root / 'extensions'
        v2_cli_profile = v2_root / 'cli-profile'
        v2_ext_dir.mkdir(parents=True)
        v2_cli_profile.mkdir(parents=True)
        v2_env = make_isolated_env(v2_root)
        install_args = ['--force', '--do-not-include-pack-dependencies']
        for name in sorted(v2_records, key=lambda n: (n == 'union', n)):
            install_args.extend(['--install-extension', str(v2_vsix_dir / v2_records[name]['file'])])
        run_cli(cli, v2_cli_profile, v2_ext_dir, v2_root, v2_env, *install_args)
        v2_installed = [x for x in run_cli(cli, v2_cli_profile, v2_ext_dir, v2_root, v2_env, '--list-extensions', '--show-versions').splitlines() if x.strip()]
        assert len(v2_installed) == 19, f'Expected 19 v2.0.0 extensions, got {len(v2_installed)}'

        v2_dev_paths = sorted(
            p for p in v2_ext_dir.iterdir()
            if p.is_dir() and p.name.startswith('union.') and not p.name.startswith('union.union-')
        )
        assert len(v2_dev_paths) == 18

        # Warmup (1 per mode, discarded from sample statistics)
        run_bench_iteration(code, sh_root, sh_ext_dir, sh_dev_paths, BENCH_SINGLE_RUNNER_JS, 'warmup')
        run_bench_iteration(code, v2_root, v2_ext_dir, v2_dev_paths, BENCH_V200_RUNNER_JS, 'warmup')

        # Measured samples (interleaved to cancel thermal/OS drift)
        sh_runs = []
        v2_runs = []
        for idx in range(samples):
            sh_runs.append(run_bench_iteration(code, sh_root, sh_ext_dir, sh_dev_paths, BENCH_SINGLE_RUNNER_JS, f's{idx}'))
            v2_runs.append(run_bench_iteration(code, v2_root, v2_ext_dir, v2_dev_paths, BENCH_V200_RUNNER_JS, f's{idx}'))

        sh_stats = {
            'wallLaunchToReadyMs': compute_stats([r['wallLaunchToReadyMs'] for r in sh_runs]),
            'emptyWindowActivateMs': compute_stats([r['emptyWindowActivateMs'] for r in sh_runs]),
            'kernelStartupMs': compute_stats([r['kernelStartupMs'] for r in sh_runs]),
            'firstModuleLoadMs': compute_stats([r['firstModuleLoadMs'] for r in sh_runs]),
            'fourCoreModulesActivationMs': compute_stats([r['fourCoreModulesActivationMs'] for r in sh_runs]),
            'all18ModulesActivationMs': compute_stats([r['all18ModulesActivationMs'] for r in sh_runs]),
            'unusedModulesLoadedOnEmptyWindow': sh_runs[0]['unusedModulesLoadedOnEmptyWindow'],
            'modulesLoadedAfterFirstTrigger': sh_runs[0]['modulesLoadedAfterFirstTrigger'],
        }
        v2_stats = {
            'wallLaunchToReadyMs': compute_stats([r['wallLaunchToReadyMs'] for r in v2_runs]),
            'emptyWindowActivateMs': compute_stats([r['emptyWindowActivateMs'] for r in v2_runs]),
            'firstModuleLoadMs': compute_stats([r['firstModuleLoadMs'] for r in v2_runs]),
            'fourCoreModulesActivationMs': compute_stats([r['fourCoreModulesActivationMs'] for r in v2_runs]),
            'all18ModulesActivationMs': compute_stats([r['all18ModulesActivationMs'] for r in v2_runs]),
            'unusedModulesLoadedOnEmptyWindow': v2_runs[0]['unusedModulesLoadedOnEmptyWindow'],
            'modulesLoadedAfterFirstTrigger': v2_runs[0]['modulesLoadedAfterFirstTrigger'],
        }

        return {
            'platform': f'{sys.platform}-{os.uname().machine}',
            'vscodeVersion': sh_runs[0]['vscode'],
            'baseline': {'source': 'v2.0.0-release', 'sha256': V2_SHA256} if v2_zip else {'source': 'workspace-rebuild'},
            'warmupRuns': 1,
            'measuredSamples': samples,
            'packaging': {
                'singleHostExtensionCount': 1,
                'singleHostVsixBytes': vsix_path.stat().st_size,
                'v200ExtensionCount': len(v2_records),
                'v200TotalVsixBytes': v2_total_bytes,
                'sizeReductionPct': round((1 - vsix_path.stat().st_size / v2_total_bytes) * 100, 2),
            },
            'singleHost': sh_stats,
            'v200MultiVsix': v2_stats,
            'comparison': {
                'unusedEmptyWindowModulesSaved': v2_stats['unusedModulesLoadedOnEmptyWindow'] - sh_stats['unusedModulesLoadedOnEmptyWindow'],
                'wallLaunchMedianDeltaMs': round(v2_stats['wallLaunchToReadyMs']['median'] - sh_stats['wallLaunchToReadyMs']['median'], 2),
                'firstModuleLoadMedianRatio': round(
                    v2_stats['firstModuleLoadMs']['median'] / max(0.01, sh_stats['firstModuleLoadMs']['median']),
                    2,
                ),
            },
            'rawSamples': {
                'singleHost': sh_runs,
                'v200MultiVsix': v2_runs,
            },
        }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('vsix', nargs='?', type=Path, default=DEFAULT_VSIX)
    parser.add_argument('--cli', type=Path, default=Path(os.getenv('VSCODE_CLI', DEFAULT_CLI)))
    parser.add_argument('--code', type=Path, default=Path(os.getenv('VSCODE_EXECUTABLE', DEFAULT_CODE)))
    parser.add_argument('--samples', type=int, default=3)
    parser.add_argument('--v2-zip', type=Path, help='Use the original, digest-pinned Union-VSIX-2.0.0.zip')
    parser.add_argument('--skip-benchmark', action='store_true')
    parser.add_argument('--out', type=Path, default=None)
    opts = parser.parse_args()

    vsix_path = opts.vsix.resolve()
    if not vsix_path.is_file():
        raise FileNotFoundError(f'VSIX not found: {vsix_path}')
    if not opts.cli.exists():
        raise FileNotFoundError(f'VS Code CLI not found: {opts.cli}')
    if not opts.code.exists():
        raise FileNotFoundError(f'VS Code executable not found: {opts.code}')

    vsix_sha256 = hashlib.sha256(vsix_path.read_bytes()).hexdigest()
    e2e_report = run_single_host_e2e(vsix_path, opts.cli, opts.code)
    bench_report = None if opts.skip_benchmark else run_benchmark(vsix_path, opts.cli, opts.code, max(1, opts.samples), opts.v2_zip)

    output = {
        'ok': True,
        'vsixFile': vsix_path.name,
        'vsixBytes': vsix_path.stat().st_size,
        'vsixSha256': vsix_sha256,
        'e2e': e2e_report,
        'benchmark': bench_report,
    }
    serialized = json.dumps(output, indent=2, ensure_ascii=False)
    if opts.out:
        opts.out.parent.mkdir(parents=True, exist_ok=True)
        opts.out.write_text(serialized + '\n', encoding='utf-8')
    print(serialized, flush=True)


if __name__ == '__main__':
    main()
