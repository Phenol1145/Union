// Launch a fresh desktop Extension Host with an empty profile and no other extensions.
// Run after compiling vscode-unimaterials and vscode-unidataset.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')

const endpoint = 'http://127.0.0.1:1'

function launch(both) {
  const code = process.env.VSCODE_EXECUTABLE || '/Applications/Visual Studio Code.app/Contents/MacOS/Code'
  const folders = { unistorage: path.resolve(__dirname, '..') }
  if (both) folders.unidata = path.resolve(__dirname, '../../vscode-unidataset')
  for (const dir of Object.values(folders)) assert.ok(fs.existsSync(path.join(dir, 'dist/extension.js')), 'Compile ' + path.basename(dir))
  const tmp = process.platform === 'darwin' ? '/tmp' : os.tmpdir()
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'union-data-')))
  try {
    for (const sub of ['profile/User', 'workspace', 'extensions']) fs.mkdirSync(path.join(root, sub), { recursive: true })
    fs.writeFileSync(path.join(root, 'profile/User/settings.json'), JSON.stringify({
      'unistorage.serverUrl': endpoint, 'unidataset.serverUrl': endpoint, 'chat.disableAIFeatures': true,
      'git.enabled': false, 'extensions.autoUpdate': false, 'extensions.autoCheckUpdates': false,
      'telemetry.telemetryLevel': 'off', 'update.mode': 'none', 'window.restoreWindows': 'none',
      'workbench.startupEditor': 'none', 'workbench.enableExperiments': false,
    }))
    fs.writeFileSync(path.join(root, 'folders.json'), JSON.stringify(folders))
    fs.copyFileSync(__filename, path.join(root, 'runner.cjs'))
    const env = {
      HOME: root, CFFIXED_USER_HOME: root, SHELL: '/bin/sh', TMPDIR: root,
      UNI_STATE_DIR: path.join(root, 'state'), UNI_SERVER_URL: endpoint,
    }
    for (const key of ['PATH', 'LANG', 'DISPLAY', 'XDG_RUNTIME_DIR']) if (process.env[key]) env[key] = process.env[key]
    const result = spawnSync(code, [
      ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
      '--use-inmemory-secretstorage', '--disable-extensions', '--disable-telemetry', '--disable-updates',
      '--disable-background-networking', '--proxy-server=' + endpoint, '--skip-welcome', '--skip-release-notes',
      '--user-data-dir=' + path.join(root, 'profile'), '--extensions-dir=' + path.join(root, 'extensions'),
      ...Object.values(folders).map(dir => '--extensionDevelopmentPath=' + dir),
      '--extensionTestsPath=' + path.join(root, 'runner.cjs'), '--disable-workspace-trust', '--new-window',
      path.join(root, 'workspace'),
    ], { cwd: root, env, encoding: 'utf8', timeout: 90000 })
    if (result.error) throw result.error
    const report = path.join(root, 'result.json')
    assert.ok(fs.existsSync(report), (result.stdout + result.stderr).slice(-1200))
    const outcome = JSON.parse(fs.readFileSync(report))
    console.log(outcome)
    assert.ifError(outcome.error)
    assert.equal(result.status, 0)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

exports.run = async () => {
  const vscode = require('vscode')
  const report = { version: vscode.version, extensions: [], tabs: [] }
  try {
    assert.equal(process.env.HOME, __dirname)
    assert.deepEqual(vscode.workspace.workspaceFolders.map(f => f.uri.fsPath), [path.join(__dirname, 'workspace')])
    const folders = JSON.parse(fs.readFileSync(path.join(__dirname, 'folders.json')))
    const both = Boolean(folders.unidata)
    assert.equal(Boolean(vscode.extensions.getExtension('union.unidata')), both)
    for (const [name, dir] of Object.entries(folders)) {
      const extension = vscode.extensions.getExtension('union.' + name)
      assert.equal(extension?.extensionPath, dir)
      assert.equal(vscode.workspace.getConfiguration(name === 'unidata' ? 'unidataset' : name).get('serverUrl'), endpoint)
      await extension.activate()
      assert.equal(extension.isActive, true)
      report.extensions.push(name)
    }
    const registered = new Set(await vscode.commands.getCommands(true))
    for (const command of ['openDataset', 'openQueryConsole', 'newDataset', 'createDatasetItem', 'refresh',
      'openDynamics', 'renameDatasetItem', 'deleteDatasetItem', 'saveDatasetItem', 'reloadDatasetItem', 'exportTableToUniOffice']) {
      assert.ok(registered.has('unidataset.' + command), command)
    }
    const open = async (command, type, ...args) => {
      await vscode.commands.executeCommand(command, ...args)
      for (let i = 0; i < 160; i++) {
        const tab = vscode.window.tabGroups.activeTabGroup.activeTab
        if (tab?.input?.viewType?.endsWith(type)) {
          report.tabs.push([command, type])
          return tab.input
        }
        await delay(50)
      }
      assert.fail('Missing tab ' + type + ' after ' + command)
    }
    await open('unimaterials.openWorkbench', 'unistorage.workbench')
    await open('unistorage.openQueryConsole', 'unistorage.queryConsole')
    await open('unidataset.openQueryConsole', both ? 'unidata.queryConsole' : 'unistorage.queryConsole')
    const probe = { category: 'tables', name: 'Example', id: 'offline-probe' }
    const storage = await open('unistorage.openDataset', 'unistorage.dataset-editor', probe)
    assert.equal(storage.uri.scheme, 'unistorage-dataset')
    const old = await open('unidataset.openDataset', both ? 'unidataset.dataset-editor' : 'unistorage.dataset-editor', probe)
    assert.equal(old.uri.scheme, both ? 'unidataset' : 'unistorage-dataset')
  } catch (e) {
    report.error = e.message
    throw e
  } finally {
    fs.writeFileSync(path.join(__dirname, 'result.json'), JSON.stringify(report))
  }
}

if (require.main === module) {
  launch(true)
  launch(false)
}
