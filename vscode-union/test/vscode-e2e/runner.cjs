// Real isolated VS Code Extension Host test runner for single-host `union.union` (#80).
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vscode = require('vscode')
const { setTimeout: delay } = require('node:timers/promises')

async function waitForActiveWebviewPanel(titleFragment) {
  for (let i = 0; i < 120; i++) {
    await delay(50)
    const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs)
    const hit = tabs.find(
      (t) =>
        t.isActive &&
        t.label.includes(titleFragment) &&
        t.input instanceof vscode.TabInputWebview,
    )
    if (hit) return hit
  }
  return undefined
}

exports.run = async function () {
  const root = fs.realpathSync(process.env.UNION_E2E_ROOT)
  const report = {
    vscode: vscode.version,
    extensionId: 'union.union',
    phases: {},
  }

  try {
    // 1. Verify ONLY union.union is installed in the isolated profile
    const unionExtensions = vscode.extensions.all.filter((e) =>
      e.id.toLowerCase().startsWith('union.'),
    )
    assert.deepEqual(
      unionExtensions.map((e) => e.id.toLowerCase()),
      ['union.union'],
      'Expected ONLY union.union installed under union.* namespace',
    )

    const ext = vscode.extensions.getExtension('union.union')
    assert.ok(ext, 'union.union extension must be installed')
    assert.equal(ext.packageJSON.main, './dist/extension.js')
    assert.equal(ext.packageJSON.extensionPack, undefined)
    assert.equal(ext.packageJSON.unionHost?.kind, 'single-host')

    const api = await ext.activate()
    assert.equal(ext.isActive, true)
    assert.equal(api.hostKind, 'single-host')

    // Verify load path is inside isolated extensions dir (not repo working tree)
    const expectedExtPrefix = fs.realpathSync(process.env.UNION_E2E_EXT_DIR)
    assert.ok(
      fs.realpathSync(ext.extensionPath).startsWith(expectedExtPrefix),
      `Expected extensionPath (${ext.extensionPath}) under ${expectedExtPrefix}`,
    )

    // Phase A: Empty window startup -> 0 functional modules loaded!
    const startupDiag = api.getDiagnostics()
    assert.deepEqual(startupDiag.activatedModules, [], 'Empty window must load 0 modules')
    assert.equal(startupDiag.registeredModules.length, 18)
    assert.equal(startupDiag.loadedBuiltinFiles.length, 0)
    assert.equal(startupDiag.totalLoadCount, 0)
    assert.equal(startupDiag.totalSetupCount, 0)
    assert.equal(startupDiag.startupSecretProbeCount, 0)
    report.phases.emptyStartup = {
      ok: true,
      activatedModules: startupDiag.activatedModules,
      registeredCount: startupDiag.registeredModules.length,
      totalLoadCount: startupDiag.totalLoadCount,
    }

    // Phase B: onCommand trigger + duplicate/concurrent trigger dedup
    const [cmd1, cmd2] = await Promise.all([
      vscode.commands.executeCommand('uniidentity.openStudio'),
      vscode.commands.executeCommand('uniidentity.refresh'),
    ])
    assert.equal(cmd1.ok, true)
    assert.equal(cmd2.ok, true)
    const panelTab = await waitForActiveWebviewPanel('uniidentity')
    assert.ok(panelTab, 'Expected active skeleton webview panel for uniidentity.openStudio')
    assert.equal(api.getLoadStats('uniidentity').loadCount, 1)
    assert.equal(api.getLoadStats('uniidentity').setupCount, 1)
    assert.deepEqual(api.getDiagnostics().activatedModules, ['union.uniidentity'])
    assert.equal(api.getLoadStats('unichem').loadCount, 0)
    assert.equal(api.getLoadStats('unimap').loadCount, 0)

    // Repeat command invocation -> still loadCount === 1
    await vscode.commands.executeCommand('uniidentity.openStudio')
    assert.equal(api.getLoadStats('uniidentity').loadCount, 1)
    report.phases.onCommand = {
      ok: true,
      moduleId: 'union.uniidentity',
      loadCount: api.getLoadStats('uniidentity').loadCount,
      tabLabel: panelTab.label,
    }

    // Phase C: onView trigger (focus TreeView)
    await vscode.commands.executeCommand('uniskills.tree.focus')
    for (let i = 0; i < 60 && !api.isModuleActive('uniskills'); i++) {
      await delay(50)
    }
    assert.equal(api.isModuleActive('uniskills'), true, 'uniskills should activate on view focus')
    assert.equal(api.getLoadStats('uniskills').loadCount, 1)
    assert.equal(api.getLoadStats('unichem').loadCount, 0)
    report.phases.onView = {
      ok: true,
      moduleId: 'union.uniskills',
      loadCount: api.getLoadStats('uniskills').loadCount,
    }

    // Phase D: onCustomEditor (file-restore / openWith) + onLanguage
    const cifPath = path.join(root, 'workspace', 'sample.cif')
    fs.writeFileSync(cifPath, 'data_sample\n_cell_length_a 5.0\n', 'utf8')
    await vscode.commands.executeCommand(
      'vscode.openWith',
      vscode.Uri.file(cifPath),
      'unichem.structureEditor',
    )
    for (let i = 0; i < 80 && !api.isModuleActive('unichem'); i++) {
      await delay(50)
    }
    assert.equal(api.isModuleActive('unichem'), true, 'unichem should activate on CustomEditor open')
    assert.equal(api.getLoadStats('unichem').loadCount, 1)
    assert.equal(api.getLoadStats('unimap').loadCount, 0)

    // Reopen same .cif customEditor -> loadCount stays 1
    await vscode.commands.executeCommand(
      'vscode.openWith',
      vscode.Uri.file(cifPath),
      'unichem.structureEditor',
    )
    assert.equal(api.getLoadStats('unichem').loadCount, 1)

    // onLanguage trigger via .utp file (unitime-plan)
    const utpPath = path.join(root, 'workspace', 'schedule.utp')
    fs.writeFileSync(utpPath, '{"plan":"demo"}\n', 'utf8')
    const utpDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(utpPath))
    await vscode.window.showTextDocument(utpDoc)
    for (let i = 0; i < 80 && !api.isModuleActive('unitime'); i++) {
      await delay(50)
    }
    assert.equal(api.isModuleActive('unitime'), true, 'unitime should activate on unitime-plan language open')
    assert.equal(api.getLoadStats('unitime').loadCount, 1)
    report.phases.onCustomEditorAndLanguage = {
      ok: true,
      unichemLoadCount: api.getLoadStats('unichem').loadCount,
      unitimeLoadCount: api.getLoadStats('unitime').loadCount,
      unimapStillUnloaded: api.getLoadStats('unimap').loadCount === 0,
    }

    // Phase E: Per-workspace disable interception
    await vscode.commands.executeCommand('union.host.setModuleEnabled', 'unipapers', false)
    assert.equal(api.isModuleEnabled('unipapers'), false)
    const blocked = await vscode.commands.executeCommand('unipapers.openPdfForAnnotation')
    assert.equal(blocked.ok, false)
    assert.equal(blocked.intercepted, true)
    assert.equal(blocked.reason, 'MODULE_DISABLED')
    assert.equal(api.getLoadStats('unipapers').loadCount, 0)

    await vscode.commands.executeCommand('union.host.setModuleEnabled', 'unipapers', true)
    const unblocked = await vscode.commands.executeCommand('unipapers.openPdfForAnnotation')
    assert.equal(unblocked.ok, true)
    assert.equal(api.getLoadStats('unipapers').loadCount, 1)
    report.phases.workspaceDisable = {
      ok: true,
      interceptedWhenDisabled: blocked.intercepted,
      activatedAfterReenable: api.getLoadStats('unipapers').loadCount === 1,
    }

    // Phase F: Failing module fault isolation + healthy sibling + retry in real VS Code
    let shouldFail = true
    api.registerSubplugin({
      manifest: {
        schemaVersion: 1,
        id: 'sample.e2e.failing',
        version: '1.0.0',
        apiVersion: 1,
        boundary: 'builtin',
        dependencies: {},
        capabilities: ['command.register'],
        resourceRoot: 'modules/unichem',
        activationTriggers: ['command:sample.e2e.failing.boom'],
      },
      load: async () => ({
        setup(subApi) {
          subApi.registerContribution('command', 'sample.e2e.failing.boom', () => 'recovered')
          if (shouldFail) {
            throw new Error('E2E synthetic module init failure')
          }
        },
      }),
    })
    api.registerSubplugin({
      manifest: {
        schemaVersion: 1,
        id: 'sample.e2e.sibling',
        version: '1.0.0',
        apiVersion: 1,
        boundary: 'builtin',
        dependencies: {},
        capabilities: ['command.register'],
        resourceRoot: 'modules/unimap',
        activationTriggers: ['command:sample.e2e.sibling.ping'],
      },
      load: async () => ({
        setup(subApi) {
          subApi.registerContribution('command', 'sample.e2e.sibling.ping', () => 'sibling-ok')
        },
      }),
    })

    const failOut = await vscode.commands.executeCommand('sample.e2e.failing.boom')
    assert.equal(failOut.ok, false)
    assert.equal(failOut.reason, 'ACTIVATION_FAILED')
    assert.equal(api.getLoadStats('sample.e2e.failing').state, 'failed')

    const siblingOut = await vscode.commands.executeCommand('sample.e2e.sibling.ping')
    assert.equal(siblingOut.ok, true)
    assert.equal(siblingOut.value, 'sibling-ok')

    shouldFail = false
    await api.retryModule('sample.e2e.failing', 'command:sample.e2e.failing.boom')
    const retryOut = await vscode.commands.executeCommand('sample.e2e.failing.boom')
    assert.equal(retryOut.ok, true)
    assert.equal(retryOut.value, 'recovered')
    report.phases.errorIsolation = {
      ok: true,
      failedStateObserved: true,
      siblingOperational: true,
      recoveredOnRetry: true,
    }

    const finalDiag = api.getDiagnostics()
    report.finalDiagnostics = {
      activatedModules: finalDiag.activatedModules,
      loadedBuiltinFiles: finalDiag.loadedBuiltinFiles,
      totalLoadCount: finalDiag.totalLoadCount,
      totalSetupCount: finalDiag.totalSetupCount,
      traceCount: finalDiag.loadTrace.length,
    }
  } catch (err) {
    report.error = err && err.stack ? err.stack : String(err)
    throw err
  } finally {
    fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report, null, 2))
  }
}
