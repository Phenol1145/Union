"""Test TableDB and GraphDB logical paths across VS Code and server restarts.

Use python3 -I -B and pass a single-host VSIX. The UniMap VFS fixture supplies
the temporary loopback server, offline profiles, mock keychain and clean exit.
"""
import argparse
import importlib.util
import json
from pathlib import Path
import shutil
import sys
import tempfile


spec = importlib.util.spec_from_file_location('view_fixture', Path(__file__).with_name('uniMapViews-vscode-e2e.py'))
views = importlib.util.module_from_spec(spec)
spec.loader.exec_module(views)

views.RUNNER = r"""
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const vscode = require('vscode')

exports.activate = context => {
  const root = process.env.UNION_E2E_ROOT
  // Quit only this disposable development instance.
  assert.equal(context.extensionPath, path.join(root, 'runner'))
  assert.equal(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath, path.join(root, 'workspace'))
  setImmediate(async () => {
    const report = { vscode: vscode.version }
    try {
      await run(report)
    } catch (err) {
      report.error = err?.stack || String(err)
    } finally {
      fs.writeFileSync(path.join(root,'result.json'), JSON.stringify(report))
      await vscode.commands.executeCommand('workbench.action.quit')
    }
  })
}

async function run(report) {
  const endpoint = process.env.UNI_SERVER_URL
  assert.match(endpoint, /^http:\/\/127\.0\.0\.1:[1-9]\d*$/)
  const vault = process.env.UNION_TEST_VAULT
  const restored = process.env.UNION_TEST_LAUNCH === '1'
  const first = process.env.UNION_VFS_BOOT === '0' && !restored
  Object.assign(report, { first, restored })
  const cmd = vscode.commands.executeCommand
  const until = async (condition, message) => {
    for (let i = 0; i < 200; i++) {
      if (condition()) return
      await sleep(50)
    }
    throw new Error(message)
  }
  const invoke = async (command, ...args) => {
    const result = await cmd(command,...args)
    assert.equal(result?.ok,true, command + ': ' + JSON.stringify(result))
    assert.notEqual(result.value?.ok,false, command + ': ' + JSON.stringify(result.value))
    return result.value
  }
  let seq = 0
  const rpc = async (ns,method,params) => {
    const res = await fetch(endpoint + '/rpc', {
      method:'POST', redirect:'error', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({id:'dataset-' + (++seq),client:'dataset-view-e2e',ns,method,params}),
    })
    assert.equal(res.status,200)
    const body = await res.json()
    assert.ok(body.ok, JSON.stringify(body.error))
    return body.result
  }
  const api = await vscode.extensions.getExtension('union.union').activate()
  assert.equal(api.hostKind,'single-host')
  assert.equal(vscode.workspace.getConfiguration('unistorage').get('serverUrl'),endpoint)
  await cmd('unistorage.datasets.focus')
  await until(() => api.isModuleActive('unistorage'),'UniStorage did not activate')
  assert.ok((await vscode.commands.getCommands(true)).includes('unistorage.selectDatasetView'),
    'UniStorage cannot select a TableDB / GraphDB logical view')
  const id = 'same-id'
  const name = 'Shared name'
  const categories = ['tables','graphs']
  const extensions = { tables:'.ustd', graphs:'.usgd' }
  const original = category => 'UniMaterials/' + category + '/' + id + extensions[category]
  const alias = category => 'Alias' + extensions[category]
  const course = 'qa-course'
  const research = 'qa-research'
  const read = category => rpc('dataset','read',{category,id,includeTensor:true})
  const saved = {}
  if (first) {
    saved.tables = await rpc('dataset','save',{category:'tables',id,data:{
      id,name,columns:[{id:'c1',name:'A'}],rows:[{id:'r1',cells:{c1:'Original cell'}}],
    }})
    saved.graphs = await rpc('dataset','save',{category:'graphs',id,data:{
      id,name,nodeTypes:[],edgeTypes:[],nodes:[{id:'n1',name:'Original node'}],edges:[],
    }})
    for (const key of [course,research]) {
      await rpc('storage.views','upsert',{view:{
        id:key,name:key,source:{spaces:['workspace']},layout:'list',filter:{exts:['um','ustd','usgd']},
      }})
    }
  }
  const source = {}
  for (const category of categories) {
    source[category] = await read(category)
    assert.equal(source[category].name,name)
    assert.equal(source[category].id,id)
  }
  assert.equal(source.tables.rows[0].cells.c1,'Original cell')
  assert.equal(source.graphs.nodes[0].id,'n1')
  report.elementId = source.tables.tensorBinding?.elements[0]?.elementId
  assert.ok(report.elementId)
  // Resolve the original UniMap cell link directly through the vault on every boot.
  const checkCellLink = async (expected = 'Original cell') => {
    const uri = 'unidataset://tables/' + id + '#cell=r1:c1'
    const cell = await rpc('pointer','resolve',{uri})
    assert.equal(cell.status,'resolved')
    assert.equal(cell.source,'vault')
    assert.equal(cell.data,expected)
  }
  await checkCellLink()
  const maps = async () => (await rpc('storage.vfs','list',{
    projection:'maps',viewId:course,expectedVaultRoot:vault,
  })).entries
  const mapEntries = await maps()
  assert.deepEqual(mapEntries.map(row => row.path),['signal.um'])
  const fingerprint = category => {
    const file = path.join(vault,original(category))
    const {dev,ino,mtimeNs} = fs.statSync(file,{bigint:true})
    return [dev.toString(),ino.toString(),mtimeNs.toString(),
      require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex')]
  }
  const before = categories.map(fingerprint)
  const children = parent => api.invokeContribution('view','unistorage.datasets',parent)
  const select = arg => invoke('unistorage.selectDatasetView',arg)
  const checkOriginals = async () => {
    const root = await children()
    for (const category of categories) {
      const parent = root.find(row => row.id === 'unistorage.datasets:' + category)
      assert.ok(parent, 'Missing original ' + category)
      const item = (await children(parent)).find(row => row.datasetId === id)
      assert.equal(item?.name,name)
      assert.equal(item?.command?.command,'unistorage.openDataset')
      if (first) saved[category].editorUri = await open(category,item)
    }
  }
  const folder = async dir => {
    let current
    for (const part of dir.split('/')) {
      const rows = await children(current)
      current = rows.find(row => row.kind === 'folder' && row.name === part)
      assert.ok(current, 'Missing ' + dir + ' among ' + JSON.stringify(rows.map(row => row.label)))
    }
    return current
  }
  const file = async (category,viewId,dir) => {
    const rows = await children(await folder(dir))
    const row = rows.find(item => item.relPath === original(category))
    assert.equal(row?.kind,'file', 'Missing ' + category + '/' + id + ' in ' + dir)
    assert.equal(row.viewId,viewId)
    assert.ok(row.id && row.resourceId)
    assert.equal(row.command?.command,'unistorage.openLogicalDataset')
    return row
  }
  const session = (sessionId,action,value) => api.invokeContribution('event','unistorage.session',{
    action,sessionId,id,category:'tables',rowId:'r1',colId:'c1',value,
  })
  const rejectDeletes = async sessionId => {
    const actions = ['deleteCell','deleteRow','deleteDataset']
    const rejected = {}
    for (const action of actions) {
      const { ok, reason } = await session(sessionId,action)
      rejected[action] = {ok,reason}
    }
    for (const action of actions) {
      assert.deepEqual(rejected[action],{ok:false,reason:'LOGICAL_VIEW'},JSON.stringify(rejected))
    }
    report.blockedSessionDeletes = actions
  }
  const open = async (category,item,inspect) => {
    const result = await invoke(item.command.command,...(item.command.arguments ?? []))
    await until(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input?.viewType?.endsWith('unistorage.dataset-editor'),
      'Logical entry did not open the UniStorage editor')
    assert.equal(result?.snapshot?.id,id)
    assert.equal(result?.snapshot?.category,category)
    assert.equal(result?.snapshot?.name,name)
    assert.ok(result.snapshot.uri)
    if (category === 'tables') {
      assert.equal(result.snapshot.rows[0].cells.c1,'Original cell')
      assert.equal(result.snapshot.binding?.elements[0]?.elementId,report.elementId)
      assert.ok(result.sessionId)
      if (inspect) await inspect(result.sessionId)
    }
    await cmd('workbench.action.closeActiveEditor')
    return result.snapshot.uri
  }
  if (!restored) await checkOriginals()
  if (first) {
    await invoke('unistorage.refresh')
    const nav = parent => api.invokeContribution('view','unistorage.nav',parent)
    const bases = (await nav()).find(item => item.id === 'unistorage.nav:bases')
    assert.ok(bases)
    const row = (await nav(bases)).find(item => item.baseViewId === course)
    assert.ok(row)
    await select(row)
    const creating = invoke('unistorage.newLogicalFolder',await folder('UniMaterials'))
    const pending = Symbol('waiting')
    let result = pending
    for (let i = 0; i < 32 && result === pending; ++i) {
      result = await Promise.race([creating,sleep(250,pending)])
      if (result === pending) await cmd('workbench.action.acceptSelectedQuickOpenItem')
    }
    assert.equal(result?.ok,true,'Logical folder creation failed')
  } else if (!restored) {
    await select(course)
  }
  const destination = (await children(await folder('UniMaterials'))).find(row =>
    row.kind === 'folder' && !categories.includes(row.name))
  assert.ok(destination?.path?.startsWith('UniMaterials/'))
  assert.ok(!fs.existsSync(path.join(vault,destination.path)))
  report.folderId = destination.id
  for (const category of categories) {
    if (first) {
      const initial = await file(category,course,'UniMaterials/' + category)
      assert.equal(initial.resourceId,saved[category].pointerId)
      assert.equal(initial.relPath,saved[category].filePath)
      assert.equal(initial.name,name + extensions[category])
      const logicalUri = await open(category,initial)
      assert.notEqual(logicalUri,saved[category].editorUri,'Drafts must use a separate VFS binding')
      assert.match(logicalUri,/\?id=same-id&vfs=[a-f0-9]{64}$/)
      assert.ok(!logicalUri.includes(vault))
      saved[category].logicalUri = logicalUri
      await invoke('unistorage.selectLogicalMove',initial)
      await invoke('unistorage.moveLogicalHere',await folder(destination.path))
      const moved = await file(category,course,destination.path)
      assert.equal(moved.id,initial.id)
      assert.equal(moved.resourceId,initial.resourceId)
      await rpc('storage.vfs','changeDatasets',{
        projection:'datasets',viewId:course,expectedVaultRoot:vault,expectedRevision:moved.revision,
        action:{type:'rename',id:moved.id,name:alias(category)},
      })
      await invoke('unistorage.refreshDatasets')
    }
    const row = await file(category,course,destination.path)
    assert.equal(row.path,destination.path + '/' + alias(category))
    if (first) assert.equal(row.resourceId,saved[category].pointerId)
    const editorUri = await open(category,row,rejectDeletes)
    if (first) assert.equal(editorUri,saved[category].logicalUri)
    report[category] = {entryId:row.id,resourceId:row.resourceId,editorUri}
  }
  assert.notEqual(report.tables.resourceId,report.graphs.resourceId)
  assert.notEqual(report.tables.entryId,report.graphs.entryId)
  assert.deepEqual(await maps(),mapEntries,'Dataset paths leaked into the UniMap projection')
  await select(research)
  for (const category of categories) {
    const row = await file(category,research,'UniMaterials/' + category)
    assert.equal(row.resourceId,report[category].resourceId)
    assert.notEqual(row.id,report[category].entryId)
    assert.notEqual(row.name,alias(category))
    assert.deepEqual(await read(category),source[category])
  }
  assert.ok(!(await children(await folder('UniMaterials'))).some(row => row.path === destination.path))
  await select(course)
  const logicalRows = {}
  for (const category of categories) {
    const row = await file(category,course,destination.path)
    assert.equal(row.id,report[category].entryId)
    assert.equal(row.name,alias(category))
    logicalRows[category] = row
  }
  // Also reject a stale logical row after switching back to physical groups.
  if (!first) {
    await select('')
    await checkOriginals()
  }
  for (const category of categories) {
    for (const command of ['unistorage.deleteDatasetItem','unistorage.renameDatasetItem']) {
      const result = await cmd(command,logicalRows[category])
      assert.equal(result?.ok,true,command)
      assert.equal(result.value?.ok,false,command)
      assert.equal(result.value.reason,'LOGICAL_VIEW',command)
    }
    assert.deepEqual(await read(category),source[category])
  }
  report.blockedPhysicalCommands = first ? 'active' : 'stale'
  await checkCellLink()
  assert.ok(!fs.existsSync(path.join(vault,destination.path)))
  assert.deepEqual(categories.map(fingerprint),before)
  const stamps = path.join(process.env.UNION_E2E_ROOT,'..','originals.json')
  if (first) fs.writeFileSync(stamps,JSON.stringify(before),{flag:'wx'})
  else assert.deepEqual(before,JSON.parse(fs.readFileSync(stamps,'utf8')))

  // Only the final, clean profile may edit content, after all immutable checks.
  if (process.env.UNION_VFS_BOOT !== '1') return
  await select(course)
  const value = 'Edited through the logical table'
  const table = await file('tables',course,destination.path)
  const editorUri = await open('tables',table,async sessionId => {
    const draft = await session(sessionId,'setCellValue',value)
    assert.equal(draft.rows[0].cells.c1,value)
    const result = await session(sessionId,'saveToGateway')
    assert.equal(result.ok,true)
    assert.equal(result.binding.elements[0].elementId,report.elementId)
  })
  assert.equal(editorUri,report.tables.editorUri)
  await checkCellLink(value)
  const updated = await read('tables')
  assert.equal(updated.rows[0].cells.c1,value)
  assert.equal(updated.tensorBinding.elements[0].elementId,report.elementId)
  assert.equal(updated.filePath,original('tables'))
  assert.equal(updated.name,name)
  assert.notEqual(fingerprint('tables')[3],before[0][3])
  assert.deepEqual(await read('graphs'),source.graphs)
  assert.deepEqual(fingerprint('graphs'),before[1])
  await invoke('unistorage.refreshDatasets')
  for (const category of categories) {
    const row = await file(category,course,destination.path)
    assert.equal(row.path,destination.path + '/' + alias(category))
    assert.equal(row.id,report[category].entryId)
    assert.equal(row.resourceId,report[category].resourceId)
  }
  assert.ok(!fs.existsSync(path.join(vault,destination.path)))
  report.savedThroughAlias = true
}
"""


def run(args):
    with tempfile.TemporaryDirectory(prefix='union-data-views-', dir='/tmp' if sys.platform == 'darwin' else None) as tmp:
        root = Path(tmp).resolve()
        views.vault_test.write_map(root / 'vault' / 'signal.um', 'SIGNAL-ROOT')
        reports = views.boot(args, root, 0) + views.boot(args, root, 1)
        for field in ('tables', 'graphs', 'folderId', 'elementId'):
            assert all(item[field] == reports[0][field] for item in reports), field + ' changed across restart'
        assert [item.get('savedThroughAlias', False) for item in reports] == [False, False, True]
        return {'boots': reports, 'restartStable': True, 'originalsUnchangedByPathEdits': True}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('vsix', type=Path, nargs='?', default=views.fixture.DEFAULT_VSIX)
    parser.add_argument('--node', default=shutil.which('node') or 'node')
    parser.add_argument('--code', type=Path, default=Path(views.fixture.DEFAULT_CODE))
    parser.add_argument('--cli', type=Path, default=Path(views.fixture.DEFAULT_CLI))
    print(json.dumps(run(parser.parse_args()), indent=2, ensure_ascii=False))
