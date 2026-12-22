// Runs inside VS Code's Extension Host. Only the current development extension
// is registered. Every file edited here belongs to the disposable workspace.
const vscode = require('vscode')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const root = process.env.UNION_HOST_ROOT
const workspace = path.join(root, 'workspace')
const signal = (name, value = '') => fs.writeFileSync(path.join(__dirname, name), value)
const requested = name => fs.existsSync(path.join(__dirname, name))
const run = (name, ...args) => vscode.commands.executeCommand(name, ...args)

async function waitFor(check) {
  for (let n = 0; n < 1200; n++) {
    if (check()) return
    if (requested('done')) throw Error('Host test stopped')
    await delay(50)
  }
  throw Error('Host timed out')
}

async function exercise() {
  const { id, folder, command } = JSON.parse(process.env.UNION_CASE)
  const extension = vscode.extensions.getExtension(id)
  assert.equal(extension?.extensionPath, folder)
  assert.equal(process.env.HOME, root)
  assert.deepEqual(vscode.workspace.workspaceFolders.map(f => f.uri.fsPath), [workspace])
  assert.equal(vscode.workspace.getConfiguration('chat').get('disableAIFeatures'), true)
  if (id !== 'union.unikeys') {
    const section = id === 'union.unistorage' ? 'unistorage' : command.split('.')[0]
    assert.equal(vscode.workspace.getConfiguration(section).get('serverUrl'), process.env.UNI_SERVER_URL)
  }
  assert.ok(extension.packageJSON.contributes.commands.some(c => c.command === command))
  await extension.activate()
  signal('ready', vscode.version)
  await waitFor(() => requested('open'))
  if (['union.unidit', 'union.unipapers', 'union.unikeys'].includes(id)) {
    const file = path.join(workspace, id + '.md')
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file))
    const editor = await vscode.window.showTextDocument(doc)
    await waitFor(() => editor.visibleRanges.length)
    assert.equal(vscode.window.activeTextEditor, editor)
    if (id === 'union.unikeys') {
      const original = doc.getText()
      await run(command)
      await run('type', { text: 'a' })
      assert.equal(doc.getText(), original)
      await run('unikeys.hintExit')
      await run('type', { text: 'z' })
      await waitFor(() => doc.getText() === 'z' + original)
    } else {
      editor.selection = new vscode.Selection(1, 0, 1, doc.lineAt(1).text.length)
      if (id === 'union.unipapers') {
        await run(command, { quoteText: 'Local excerpt', note: 'Review', page: 7, title: 'Sample' })
        assert.equal(doc.getText(), 'Before\n> "Local excerpt" (p. 7) — *Sample*\n> 批注: Review\n\nAfter')
      } else {
        await run(command)
      }
    }
    if (doc.isDirty) assert.equal(await doc.save(), true)
  } else if (id === 'union.unistorage') {
    await run(command, { category: 'tables', id: 'tab-probe', name: 'Table' })
  } else if (id === 'union.unioffice') {
    await run(command, path.join(workspace, 'probe.csv'))
    await waitFor(() => requested('xlsx'))
    await run('workbench.action.closeActiveEditor')
    // Compiled by vscode-unidoc's own test command.
    const { createXlsxFromSheets } = require(path.join(folder, 'out/src/office/officeTemplates.js'))
    const { parseXlsx } = require(path.join(folder, 'out/src/office/parsers/xlsxParser.js'))
    const file = path.join(workspace, 'probe.xlsx')
    const sheets = [
      { name: 'Data', rows: [['Name', 'Value'], ['Workbook', '=6*7']] },
      { name: 'Unchanged', rows: [['Control']] },
    ]
    const original = createXlsxFromSheets(sheets)
    fs.writeFileSync(file, original)
    await run(command, file)
    await waitFor(() => fs.existsSync(file) && !fs.readFileSync(file).equals(original))
    sheets[0].rows[1][1] = '=7*8'
    assert.deepEqual(parseXlsx(fs.readFileSync(file), file).sheets, sheets)
  } else {
    await run(command)
  }
  signal('opened', 'ok')
  await waitFor(() => requested('done'))
}

exports.run = async () => {
  try {
    await exercise()
  } catch (error) {
    signal('failed', String(error.stack))
    throw error
  }
}
