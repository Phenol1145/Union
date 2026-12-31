"""Exercise the shared type editor of an installed VSIX across isolated VS Code launches."""
import argparse
import importlib.util
import json
import os
from pathlib import Path

spec = importlib.util.spec_from_file_location('fixture', Path(__file__).with_name('candidate96-vscode-e2e.py'))
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)

fixture.E2E_RUNNER_JS = r"""
const fs = require('node:fs')
const assert = require('node:assert/strict')
const path = require('node:path')
const vscode = require('vscode')

exports.run = async () => {
  const root = fs.realpathSync(process.env.UNION_E2E_ROOT)
  const launch = Number(process.env.UNION_TEST_LAUNCH)
  const report = { vscode: vscode.version, launch }
  try {
    const api = await vscode.extensions.getExtension('union.union').activate()
    const typeId = 'Sample'
    const entityViews = [
      { id:'mass', label:'质量', kind:'math', role:'mass' },
      { id:'grid', label:'参数表', kind:'table' },
      { id:'script', label:'程序', kind:'code', language:'python' },
    ]
    const old = { id: typeId, name: '样本', entityViews,
      slots: [{ role: 'mass', label: '质量', valueType: 'number', multiplicity:'1' }] }
    const next = { ...old, name: '改名的新修订', slots: [{ ...old.slots[0], valueType: 'integer' }],
      entityViews: [entityViews[1], entityViews[0], entityViews[2]] }
    const invoke = (action, extra = {}) => api.invokeContribution('event', 'unimap.typeSession', {action, typeId, ...extra})
    await vscode.commands.executeCommand('unimap.editNodeTypes', { typeId })
    const send = (type, data) => invoke('dispatchPanelMessage', { type, ...data })
    await send('ready')
    const catalog = await invoke('getCatalog')
    const draft = () => invoke('getDraft')
    const first = path.join(root, 'first.json')
    // VS Code 1.85 embeds an older Node 18 without recursive readdirSync.
    const archive = (dir = path.join(root, 'profile', 'User', 'globalStorage', 'union.union')) =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
        const target = path.join(dir, e.name)
        return e.isDirectory() ? archive(target) : e.isFile() && e.name.endsWith('.olean') ? [target] : []
      })
    if (launch === 0) {
      await send('save',{entry:old, version:1, revision:'new'})
      const saved = await invoke('getCatalog')
      assert.equal(saved.types[0]?.name,old.name)
      assert.deepEqual(saved.types[0].entityViews, old.entityViews)
      assert.ok(saved.revisions[typeId])
      fs.writeFileSync(first, JSON.stringify(saved.revisions[typeId]))
    } else if (launch === 1) {
      assert.equal(catalog.types[0]?.name,old.name,'lost original after restart')
      assert.deepEqual(catalog.types[0].entityViews, old.entityViews)
      assert.equal(catalog.revisions[typeId], JSON.parse(fs.readFileSync(first,'utf8')))
      await vscode.commands.executeCommand('unidit.types.edit', { id:typeId })
      const update = { entry:next, revision:catalog.revisions[typeId] }
      const compile = { scope:'dependents', instances:'references', strict:true, keep:true }
      await send('save',{...update, version:1, compile})
      assert.equal((await draft()).payload.entry.name,next.name)
      assert.deepEqual((await draft()).payload.entry.entityViews, next.entityViews)
      assert.deepEqual((await invoke('getCatalog')).types[0].entityViews, old.entityViews)
      assert.equal((await invoke('getCatalog')).revisions[typeId],catalog.revisions[typeId])
      assert.equal(archive().length,0)
      await send('save',{...update, version:2, compile:{...compile,strict:false}})
      const rec = await draft()
      assert.equal(rec, undefined, rec?.lastSaveError)
      const saved = await invoke('getCatalog')
      assert.equal(saved.types[0].slots[0].valueType,'integer')
      assert.deepEqual(saved.types[0].entityViews, next.entityViews)
      assert.notEqual(saved.revisions[typeId],catalog.revisions[typeId])
      assert.equal(archive().length,1)
      report.recompiled = true
    } else {
      assert.equal(catalog.types[0]?.name,next.name, 'lost recompiled definition after restart')
      assert.equal(catalog.types[0].slots[0].valueType,'integer')
      assert.deepEqual(catalog.types[0].entityViews, next.entityViews)
      report.defaultView = catalog.types[0].entityViews[0].id
      assert.equal(archive().length,1)
      assert.equal(await draft(),undefined)
      report.reopened = true
    }
  } catch (error) {
    report.error = error.stack
  } finally {
    fs.writeFileSync(path.join(root,'result.json'), JSON.stringify(report))
  }
}
"""


def setup(root, env):
    env['ELAN_HOME'] = os.environ.get('ELAN_HOME') or str(Path.home() / '.elan')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('vsix', type=Path, nargs='?', default=fixture.DEFAULT_VSIX)
    parser.add_argument('--code', type=Path, default=Path(fixture.DEFAULT_CODE))
    parser.add_argument('--cli', type=Path, default=Path(fixture.DEFAULT_CLI))
    args = parser.parse_args()
    report = fixture.run_single_host_e2e(args.vsix.resolve(), args.cli, args.code, setup=setup, launches=3)
    print(json.dumps(report, indent=2))
