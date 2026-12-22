"""Run the real UniMap canvas against an isolated VSIX and temporary files."""
import argparse
import importlib.util
import json
from pathlib import Path

spec = importlib.util.spec_from_file_location('fixture', Path(__file__).with_name('candidate96-vscode-e2e.py'))
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)

# Reuse the isolated CLI install, mock keychain, offline settings and disposable
# workspace. Assertions read VS Code's own document and the actual saved file.
fixture.E2E_RUNNER_JS = r"""
const fs = require('node:fs')
const assert = require('node:assert/strict')
const path = require('node:path')
const vscode = require('vscode')
const { setTimeout: sleep } = require('node:timers/promises')
exports.run = async () => {
  const root = fs.realpathSync(process.env.UNION_E2E_ROOT)
  const report = {}
  const cmd = vscode.commands.executeCommand
  const active = () => vscode.window.tabGroups.activeTabGroup.activeTab
  const wait = async (predicate, label) => {
    for (let i = 0; i < 160; i++) {
      if (predicate()) return
      await sleep(50)
    }
    throw new Error(label + ' ' + JSON.stringify(report))
  }
  try {
    const ext = vscode.extensions.getExtension('union.union')
    await ext.activate()
    const make = (dir, body) => {
      const file = path.join(root, 'workspace', dir, 'same.um')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, JSON.stringify(body))
      return vscode.Uri.file(file)
    }
    const a = make('a', {root:{data:{text:'QA-MAP-ROOT', custom:'preserved'},children:[]}, template:'default',theme:'fresh-blue',version:'1.4.43'})
    const b = make('b', {app:'Unimap',version:'1.0.0',created:1,modified:2,document:{id:'doc-b',name:'QA-B',type:'mindmap',layout:'mind',theme:'light',version:'1.0.0',createdAt:1,updatedAt:2,root:{id:'main',text:'QA-B',children:[],isExpanded:true}}})
    const text = uri => vscode.workspace.textDocuments.find(doc => doc.uri.toString() === uri.toString())?.getText() || ''
    const read = uri => fs.readFileSync(uri.fsPath, 'utf8')
    for (const [uri, child] of [[a, 'QA-CHILD-A'], [b, 'QA-CHILD-B']]) {
      await cmd('vscode.openWith', uri, 'unimap.editor', { preview:false })
      await sleep(700)
      const result = await cmd('unimap.addChildNode', child)
      report[child] = { view: active()?.input?.viewType, command: result?.value }
      await wait(() => text(uri).includes(child), 'add-child did not reach TextDocument')
      report[child].dirty = active()?.isDirty
      await cmd('workbench.action.files.save')
      await wait(() => read(uri).includes(child), 'save failed')
      await cmd('unimap.undo')
      await wait(() => !text(uri).includes(child), 'undo failed')
      await cmd('unimap.redo')
      await wait(() => text(uri).includes(child), 'redo failed')
      await cmd('workbench.action.files.save')
      await wait(() => read(uri).includes(child) && !active()?.isDirty, 'save after redo failed')
      report[child].undoRedo = true
    }
    assert.equal(JSON.parse(read(a)).root.data.custom, 'preserved')
    assert.equal(JSON.parse(read(a)).root.children[0].data.text, 'QA-CHILD-A')
    assert.equal(JSON.parse(read(b)).document.root.children[0].text, 'QA-CHILD-B')
    await cmd('workbench.action.closeActiveEditor')
    await cmd('vscode.openWith', b, 'unimap.editor', { preview:false })
    await sleep(700)
    await cmd('unimap.addChildNode', 'QA-REOPEN')
    await wait(() => text(b).includes('QA-REOPEN'), 'reopened document did not accept input')
    await cmd('workbench.action.files.save')
    await wait(() => read(b).includes('QA-REOPEN'), 'reopened save failed')
    assert.ok(read(b).includes('QA-CHILD-B'))
    assert.ok(!read(a).includes('QA-REOPEN'))
    report.reopened = true
  } catch (e) {
    report.error = e.stack
  } finally {
    fs.writeFileSync(path.join(root,'result.json'), JSON.stringify(report))
  }
}
"""

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('vsix', type=Path, nargs='?', default=fixture.DEFAULT_VSIX)
    parser.add_argument('--code', type=Path, default=Path(fixture.DEFAULT_CODE))
    parser.add_argument('--cli', type=Path, default=Path(fixture.DEFAULT_CLI))
    args = parser.parse_args()
    print(json.dumps(fixture.run_single_host_e2e(args.vsix.resolve(), args.cli, args.code), indent=2))
