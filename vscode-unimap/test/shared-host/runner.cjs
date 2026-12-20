// Runs in the isolated VS Code extension host. Only the two development extensions may be selected.
const vscode = require('vscode')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

exports.run = async () => {
  const { HOME, UNION_TEST_ROOT, UNION_TEST_SESSION, UNI_SERVER_URL } = process.env
  assert.equal(path.dirname(UNION_TEST_SESSION), HOME)
  assert.match(UNI_SERVER_URL, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.ok(!vscode.workspace.workspaceFolders?.length)
  const file = name => path.join(UNION_TEST_SESSION, name)
  const commands = { map: ['unimap.editNodeTypes', 'alpha'], dit: ['unidit.types.edit', 'alpha'],
    beta: ['unidit.types.edit', 'beta'] }
  for (const id of ['unimap', 'unidit']) {
    const ext = vscode.extensions.getExtension('union.' + id)
    assert.equal(ext?.extensionPath, path.join(UNION_TEST_ROOT, 'vscode-' + id))
    assert.equal(vscode.workspace.getConfiguration(id).get('serverUrl'), UNI_SERVER_URL)
    await ext.activate()
  }
  fs.writeFileSync(file('ready'), vscode.version)
  for (let i = 1; i <= 12; ++i) {
    const request = file('command-' + i)
    for (let n = 0; !fs.existsSync(request); ++n) {
      if (fs.existsSync(file('done'))) return
      assert.ok(n < 2400, 'Timed out waiting for launcher')
      await pause(25)
    }
    const command = fs.readFileSync(request, 'utf8')
    assert.ok(Object.hasOwn(commands, command))
    await vscode.commands.executeCommand(...commands[command])
    const panels = () => vscode.window.tabGroups.all.flatMap(group => group.tabs)
      .filter(tab => tab.input?.viewType?.includes('unimap.sharedTypeEditor'))
    for (let n = 0; n < 100 && !panels().length; ++n) await pause(25)
    assert.equal(panels().length, 1, 'Expected exactly one shared type editor')
    fs.writeFileSync(file('opened-' + i), '')
  }
  assert.fail('Unexpected command count')
}
