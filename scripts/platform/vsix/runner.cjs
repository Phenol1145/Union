// Runs only in the isolated desktop extension host created by check-host.py.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vscode = require('vscode')
const { setTimeout: delay } = require('node:timers/promises')

const targets = {
  uniidentity: ['uniidentity.openStudio', 'uniidentity.studio', 'UniIdentity Studio'],
  uniskills: ['uniskills.openBrowser', 'uniskills.browser', 'UniSkills Browser'],
  uniagents: ['uniagents.openDashboard', 'uniagents.dashboard', 'UniAgents'],
  unimcp: ['uniconsole.open', 'unimcp.dashboard', 'UniConsole']
}

exports.run = async function () {
  const result = { vscode: vscode.version, entries: [], active: [] }
  try {
    const root = fs.realpathSync(__dirname)
    const cases = JSON.parse(fs.readFileSync(path.join(root, 'entries.json')))
    assert.equal(fs.realpathSync(process.env.HOME), root)
    assert.equal(vscode.workspace.workspaceFolders.length, 1)
    assert.equal(fs.realpathSync(vscode.workspace.workspaceFolders[0].uri.fsPath), path.join(root, 'workspace'))
    assert.equal(vscode.workspace.getConfiguration('unimcp').get('enableIpcServer'), false)
    const declared = new Set()
    for (const [name, item] of Object.entries(cases)) {
      const extension = vscode.extensions.getExtension(item.id)
      assert.ok(extension, 'Not loaded ' + item.id)
      assert.equal(fs.realpathSync(extension.extensionPath), item.directory)
      assert.equal(extension.packageJSON.version, item.version)
      await extension.activate()
      assert.equal(extension.isActive, true)
      for (const { command } of extension.packageJSON.contributes.commands || []) {
        assert.ok(!declared.has(command), 'Duplicate command ' + command)
        declared.add(command)
      }
      result.active.push(name)
    }
    const available = new Set(await vscode.commands.getCommands(true))
    assert.deepEqual([...declared].filter(id => !available.has(id)), [], 'Missing declared commands')
    result.commands = declared.size
    for (const [name, [command, type, title]] of Object.entries(targets)) {
      const item = cases[name]
      const extension = vscode.extensions.getExtension(item.id)
      assert.ok(extension.packageJSON.contributes.commands.some(c => c.command === command))
      assert.ok(available.has(command))
      await vscode.commands.executeCommand(command)
      let found
      for (let n = 0; n < 120 && !found; n++) {
        await delay(50)
        found = vscode.window.tabGroups.all.flatMap(g => g.tabs).find(tab =>
          tab.isActive && tab.label.startsWith(title) &&
          tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith(type))
      }
      assert.ok(found, 'No active Webview for ' + command + ' (' +
        vscode.window.tabGroups.all.flatMap(g => g.tabs).map(t => [t.label, t.input?.viewType]).join(' ') + ')')
      result.entries.push({ id: item.id, version: item.version, command, label: found.label, viewType: found.input.viewType })
    }
  } catch (e) {
    result.error = e.message
    throw e
  } finally {
    fs.writeFileSync(path.join(__dirname, 'result.json'), JSON.stringify(result))
  }
}
