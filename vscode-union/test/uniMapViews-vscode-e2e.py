"""Restart VS Code in place, then reopen the temporary Vault with a clean profile and server.

Build packages/uniengine and a single-host VSIX, then run this script with
python3 -I -B and the local VSIX as its argument. No personal profile is read.
"""
import argparse
import importlib.util
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time


spec = importlib.util.spec_from_file_location('vault_test', Path(__file__).with_name('uniMapVault-vscode-e2e.py'))
vault_test = importlib.util.module_from_spec(spec)
spec.loader.exec_module(vault_test)
fixture = vault_test.fixture

RUNNER = r"""
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const vscode = require('vscode')

exports.activate = context => {
  const root = process.env.UNION_E2E_ROOT
  // Run and close ONLY the extension-development instance in this temporary profile.
  assert.equal(context.extensionPath, path.join(root, 'runner'))
  assert.equal(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath, path.join(root, 'workspace'))
  setImmediate(async () => {
    await run()
    await vscode.commands.executeCommand('workbench.action.quit')
  })
}

async function run() {
  const endpoint = process.env.UNI_SERVER_URL
  const vault = process.env.UNION_TEST_VAULT
  const sameWorkspace = process.env.UNION_TEST_LAUNCH === '1'
  const firstBoot = process.env.UNION_VFS_BOOT === '0' && !sameWorkspace
  const report = { vscode: vscode.version, firstBoot, sameWorkspace }
  const cmd = vscode.commands.executeCommand
  const actual = path.join(vault, 'A/signal.um')
  const phantom = path.join(vault, 'B/signal.um')
  const other = path.join(vault, 'B/other.um')
  const diagram = path.join(vault, 'B/diagram.mmd')
  const child = 'QA-LOGICAL-CHILD'
  const fingerprint = file => {
    const { dev, ino, mtimeNs } = fs.statSync(file, {bigint:true})
    return [dev, ino, mtimeNs, fs.readFileSync(file, 'utf8')]
  }
  const until = async (predicate, message) => {
    for (let i = 0; i < 200; i++) {
      if (predicate()) return
      await sleep(50)
    }
    throw new Error(message)
  }
  const invoke = async (id, ...args) => {
    const response = await cmd(id, ...args)
    assert.equal(response?.ok, true, id + ': ' + JSON.stringify(response))
    assert.notEqual(response.value?.ok, false, id + ': ' + JSON.stringify(response.value))
    return response.value
  }
  let seq = 0
  const rpc = async (ns, method, params, expectedError) => {
    assert.match(endpoint, /^http:\/\/127\.0\.0\.1:[1-9]\d*$/)
    const response = await fetch(endpoint + '/rpc', {
      method:'POST', redirect:'error', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ id:'view-' + (++seq), client:'vfs-e2e', ns, method, params }),
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    if (expectedError) {
      assert.equal(body.ok, false)
      assert.equal(body.error?.code, expectedError, JSON.stringify(body.error))
      return
    }
    assert.ok(body.ok, JSON.stringify(body.error))
    return body.result
  }
  try {
    const original = fingerprint(actual)
    const unrelated = fingerprint(other)
    const filteredOut = fingerprint(diagram)
    const api = await vscode.extensions.getExtension('union.union').activate()
    assert.equal(api.hostKind, 'single-host')
    assert.equal(vscode.workspace.getConfiguration('unimap').get('serverUrl'), endpoint)
    assert.equal(vscode.workspace.getConfiguration('unistorage').get('serverUrl'), endpoint)
    await cmd('unimap.maps.focus')
    await until(() => api.isModuleActive('unimap'), 'UniMap did not activate')
    // Observe the same host messages as the live shelf without taking focus away from the editor.
    let shelf
    await api.invokeContribution('view','unimap.bottomShelf',{
      webview:{ async postMessage(message) {
        if (message.__onelookSidebarState) shelf = message
        return true
      }},
    })
    assert.ok((await vscode.commands.getCommands(true)).includes('unimap.selectStorageView'),
      'UniMap cannot select a UniStorage view')
    const all = 'all-files'
    const views = ['qa-course','qa-research']
    const physicalId = 'workspace://A/signal.um'
    if (firstBoot) {
      for (const id of views) {
        await rpc('storage.views', 'upsert', {view:{
          id, name:id, source:{spaces:['workspace']}, layout:'list', filter:{exts:['um']},
        }})
      }
      await rpc('storage.meta','upsert',{physicalId,note:'Keep on the original'})
    }
    const children = parent => api.invokeContribution('view','unimap.maps',parent)
    const folder = async name => {
      const roots = await children()
      const dir = roots.find(item => item.kind === 'folder' && item.path === name)
      assert.ok(dir, 'Missing folder ' + name + ': ' + JSON.stringify(roots.map(r => r.label)))
      return dir
    }
    const findFile = async (dir, viewId, name = 'signal.um') => {
      const entries = await children(await folder(dir))
      const file = entries.find(item => item.path === dir + '/' + name)
      assert.equal(file?.kind, 'file', 'Missing ' + viewId + '/' + dir + '/' + name)
      assert.equal(file.viewId, viewId)
      assert.ok(file.resourceId && file.id && file.command?.command)
      assert.equal(file.relPath,'A/signal.um')
      return file
    }
    const open = async item => {
      await invoke(item.command.command, ...(item.command.arguments || []))
      const active = () => vscode.window.tabGroups.activeTabGroup.activeTab?.input
      const doc = () => vscode.workspace.textDocuments.find(d =>
        d.uri.scheme === 'unimap-vault' && d.uri.toString() === active()?.uri?.toString())
      await until(() => active()?.viewType === 'unimap.editor' && doc()?.getText().includes('SIGNAL-ROOT'),
        'Logical item did not open the original map')
      assert.equal(doc().uri.path, '/A/signal.um')
      assert.equal(new URLSearchParams(doc().uri.query).get('resource'), item.resourceId)
      return doc()
    }
    const select = id => invoke('unimap.selectStorageView', id)
    const checkAll = async (dir, name) => {
      const file = await findFile(dir, all, name)
      const rows = await children(await folder('B'))
      assert.ok(rows.some(item => item.kind === 'file' && item.path === 'B/diagram.mmd'))
      return file
    }
    // A fresh profile always starts in the shared directory, even after another
    // profile moved the file. The existing workspace should restore its filter.
    const initial = sameWorkspace ? await findFile('B',views[0]) : await checkAll(firstBoot ? 'A' : 'B')
    report.initialView = initial.viewId
    if (firstBoot) {
      await cmd('unistorage.nav.focus')
      await until(() => api.isModuleActive('unistorage'), 'UniStorage did not activate')
      const nav = parent => api.invokeContribution('view', 'unistorage.nav', parent)
      const bases = (await nav()).find(item => item.id === 'unistorage.nav:bases')
      assert.ok(bases)
      const row = (await nav(bases)).find(item => item.baseViewId === views[0])
      assert.ok(row, 'UniStorage is missing the new workspace view')
      assert.match(row.vaultScope, /^vault=[0-9a-f]{64}$/)
      const foreign = await cmd('unimap.selectStorageView', { baseViewId: row.baseViewId, vaultScope: 'vault=' + '0'.repeat(64) })
      assert.equal(foreign.value?.ok, false, 'A different Vault must not select a same-named view here')
      assert.equal((await checkAll('A')).id, initial.id)
      report.foreignViewRejected = true
      await select(row)
      report.fromStorage = true
    } else if (!sameWorkspace) {
      await select(views[0])
    }
    // Accept the default name in this isolated workbench. A logical folder
    // must survive both restarts without appearing as a directory on disk.
    if (firstBoot) {
      // A filtered view may create logical folders but must never create an
      // object that might not pass its own filter. See uniMapVault for all-files.
      const restricted = await cmd('unimap.newMapInFolder', await folder('B'))
      assert.equal(restricted.value?.reason, 'MAP_FILTER_ACTIVE', JSON.stringify(restricted))
      report.filteredCreateBlocked = true
      const filtered = await children()
      assert.ok(!filtered.some(item => item.command?.command === 'unimap.newMap'))
      const reset = filtered.find(item => item.command?.command === 'unimap.selectStorageView' &&
        item.command.arguments?.[0] === all)
      assert.ok(reset, 'Missing action to return to the full directory')
      await invoke(reset.command.command, ...reset.command.arguments)
      assert.equal((await folder('B')).viewId, all)
      assert.ok((await children()).some(item => item.command?.command === 'unimap.newMap'))
      await select(views[0])
      assert.equal((await folder('B')).viewId, views[0])
      report.filteredReset = true
      const creating = invoke('unimap.newFolder', await folder('B'))
      const pending = Symbol('waiting')
      let created = pending
      for (let i = 0; i < 32 && created === pending; ++i) {
        created = await Promise.race([creating, sleep(250,pending)])
        if (created === pending) await cmd('workbench.action.acceptSelectedQuickOpenItem')
      }
      assert.equal(created?.ok, true, 'New logical folder prompt failed')
    }
    const empty = (await children(await folder('B'))).find(item => item.kind === 'folder')
    assert.ok(empty?.path?.startsWith('B/'), 'Manual folder missing from view one')
    assert.equal(fs.existsSync(path.join(vault,empty.path)),false)
    report.folderId = empty.id
    const source = await findFile(firstBoot ? 'A' : 'B',views[0])
    assert.equal(source.id,initial.id)
    assert.equal(source.resourceId,initial.resourceId)
    report.resourceId = source.resourceId
    report.entryId = source.id
    const document = await open(source)
    await until(() => shelf?.active === 'signal.um', 'Expected a decoded name without the Vault URI or query')
    const initialTarget = shelf.targetId
    assert.ok(initialTarget)
    if (firstBoot) {
      await invoke('unimap.selectForMove',source)
      await invoke('unimap.moveToTargetFolder',await folder('B'))
    }
    const moved = await findFile('B',views[0])
    assert.equal(moved.id, source.id)
    assert.equal(moved.resourceId, source.resourceId)
    if (firstBoot) {
      const rename = (row, name, viewId = views[0], expectedError) => rpc('storage.vfs','change',{
        viewId, expectedVaultRoot:vault, expectedRevision:row.revision,
        action:{ type:'rename', id:row.id, name },
      }, expectedError)
      await rename(moved,'光学 讲义.um')
      await rename(moved,'outdated.um',views[1],'CONFLICT')
      report.staleWriteRejected = true
      const alias = await findFile('B',views[0],'光学 讲义.um')
      assert.equal(alias?.id,moved.id)
      assert.equal(alias.relPath,'A/signal.um')
      assert.equal(fs.existsSync(path.join(vault,'B','光学 讲义.um')),false)
      assert.equal(shelf.active, '光学 讲义.um')
      await select(views[1])
      const secondAlias = await findFile('B',views[1],'光学 讲义.um')
      assert.equal(secondAlias.id,alias.id)
      assert.equal(secondAlias.resourceId,alias.resourceId)
      assert.equal(shelf.active,'光学 讲义.um')
      await select('')
      assert.equal((await checkAll('B','光学 讲义.um')).id,alias.id)
      assert.equal(shelf.active,'光学 讲义.um')
      await select(views[0])
      assert.equal(shelf.active,'光学 讲义.um')
      assert.equal(shelf.targetId,initialTarget)
      report.sidebarAlias = shelf.active
      await rename(secondAlias,'signal.um',views[1])
      report.aliasReversed = true
    }
    const oldDir = (await children()).find(item => item.kind === 'folder' && item.path === 'A')
    assert.equal(shelf.active,'signal.um')
    assert.equal(shelf.targetId,initialTarget)
    if (oldDir) assert.ok(!(await children(oldDir)).some(item => item.resourceId === source.resourceId))
    await select(views[1])
    const shared = await findFile('B',views[1])
    assert.equal(shared.id,source.id)
    assert.equal(shared.resourceId,source.resourceId)
    const secondB = await children(await folder('B'))
    assert.ok(secondB.some(item => item.kind === 'folder' && item.path === empty.path && item.id === empty.id))
    assert.ok(!secondB.some(item => item.relPath === 'B/diagram.mmd'))
    await select('')
    assert.equal((await checkAll('B')).id,source.id)
    assert.ok((await children(await folder('B'))).some(item => item.id === empty.id))
    await select(views[0])
    assert.equal((await findFile('B',views[0])).id,source.id)
    assert.ok(!(await children(await folder('B'))).some(item => item.relPath === 'B/diagram.mmd'))
    assert.deepEqual(fingerprint(actual),original,'View operations touched the source')
    assert.deepEqual(fingerprint(other),unrelated)
    assert.ok(!fs.existsSync(phantom))
    report.sharedPaths = true
    report.filterApplied = true

    if (firstBoot) {
      // The document was opened before the move. Save with its original binding.
      assert.equal(document.isClosed,false)
      await invoke('unimap.addChildNode', child)
      await until(() => document.getText().includes(child), 'Map edit did not reach the open editor')
      await cmd('workbench.action.files.save')
      await until(() => !document.isDirty && fs.readFileSync(actual,'utf8').includes(child),
        'Saving from the moved entry did not update A/signal.um')
    }
    assert.ok(document.getText().includes(child))
    const originalUri = document.uri.toString()
    await cmd('workbench.action.closeActiveEditor')
    const reopened = await open(await findFile('B',views[0]))
    assert.equal(reopened.uri.toString(), originalUri)
    assert.ok(reopened.getText().includes(child))
    await cmd('workbench.action.closeActiveEditor')
    // Leave the first workspace on its chosen logical view. The next VS Code
    // process must restore it without receiving a select command.
    if (!firstBoot) {
      await select('')
      assert.equal((await checkAll('B')).id, source.id)
    }
    const {meta} = await rpc('storage.meta','get',{physicalId})
    assert.equal(meta?.note,'Keep on the original')
    assert.ok(!fs.existsSync(phantom))
    assert.deepEqual(fingerprint(other),unrelated)
    assert.deepEqual(fingerprint(diagram),filteredOut)
    report.originalSaved = true
  } catch (error) {
    report.error = error?.stack || String(error)
  } finally {
    fs.writeFileSync(path.join(process.env.UNION_E2E_ROOT,'result.json'), JSON.stringify(report))
  }
}
"""


def run_workspace(args, root, endpoint, phase):
    # --extensionTestsPath forces VS Code to store workspaceState in memory.
    # Use a disposable development extension to test real cross-process persistence.
    profile = root / 'profile'
    workspace = root / 'workspace'
    extensions = root / 'extensions'
    runner = root / 'runner'
    for directory in (workspace, extensions, runner):
        directory.mkdir()
    fixture.write_offline_settings(profile, workspace)
    target = profile / 'User' / 'settings.json'
    settings = json.loads(target.read_text(encoding='utf-8'))
    for module in ['unimap', 'unistorage']:
        settings[module + '.serverUrl'] = endpoint
    target.write_text(json.dumps(settings), encoding='utf-8')
    env = fixture.make_isolated_env(root, {
        'UNION_E2E_ROOT': str(root), 'UNI_SERVER_URL': endpoint, 'UNION_VFS_BOOT': str(phase),
        'UNION_TEST_VAULT': str(root.parent / 'vault'),
    })
    cli = args.cli.resolve(), profile, extensions, root, env
    fixture.run_cli(*cli, '--install-extension', str(args.vsix.resolve()), '--force')
    installed = fixture.run_cli(*cli, '--list-extensions', '--show-versions')
    assert installed == 'union.union@2.1.0', installed
    (runner / 'package.json').write_text(json.dumps({
        'name': 'test-vfs', 'publisher': 'local', 'version': '0.0.1', 'engines': {'vscode': '^1.85.0'},
        'activationEvents': ['onStartupFinished'], 'main': './runner.cjs',
    }), encoding='utf-8')
    (runner / 'runner.cjs').write_text(RUNNER, encoding='utf-8')
    command = [
        str(args.code.resolve()), f'--user-data-dir={profile}', f'--extensions-dir={extensions}',
        f'--extensionDevelopmentPath={runner}', '--use-inmemory-secretstorage', '--disable-updates',
        '--disable-telemetry', '--disable-background-networking', '--proxy-server=http://127.0.0.1:1',
        '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust', '--locale=en',
        '--new-window', str(workspace),
    ]
    if sys.platform == 'darwin':
        command.insert(1, '--use-mock-keychain')
    reports = []
    result = root / 'result.json'
    for launch in range(2 if phase == 0 else 1):
        result.unlink(missing_ok=True)
        env['UNION_TEST_LAUNCH'] = str(launch)
        process = subprocess.run(command, cwd=root, env=env, capture_output=True, text=True, timeout=90)
        if process.returncode or not result.is_file():
            raise RuntimeError(f'VS Code failed ({process.returncode}): ' + process.stderr[-1800:])
        report = json.loads(result.read_text(encoding='utf-8'))
        if 'error' in report:
            raise RuntimeError(f'VS Code phase {phase}, launch {launch}: ' + report['error'])
        reports.append(report)
    return reports


def boot(args, root, phase):
    vault = root / 'vault'
    log = root / 'server.log'
    with log.open('wb') as out:
        server = subprocess.Popen([
            args.node, str(vault_test.SERVER), '--host', '127.0.0.1', '--port', '0',
            '--vault', str(vault), '--materials', str(root / 'materials'), '--product', str(root / 'product'),
        ], cwd=root, env=fixture.make_isolated_env(root), stdout=out, stderr=subprocess.STDOUT)
    try:
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline and server.poll() is None:
            line = re.search(rb'RPC\s+: (http://127\.0\.0\.1:[1-9][0-9]*)/rpc', log.read_bytes())
            if line:
                endpoint = line.group(1).decode('ascii')
                break
            time.sleep(0.05)
        else:
            raise RuntimeError('Temporary Vault failed to start: ' + log.read_text(errors='replace')[-1200:])

        instance = root / f'code-{phase}'
        instance.mkdir()
        return run_workspace(args, instance, endpoint, phase)
    finally:
        if server.poll() is None:
            server.terminate()
            try:
                server.wait(timeout=8)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait()


def run(args):
    with tempfile.TemporaryDirectory(prefix='union-vfs-', dir='/tmp' if sys.platform == 'darwin' else None) as tmp:
        root = Path(tmp).resolve()
        vault = root / 'vault'
        vault_test.write_map(vault / 'A/signal.um', 'SIGNAL-ROOT')
        vault_test.write_map(vault / 'B/other.um', 'OTHER-ROOT')
        (vault / 'B/diagram.mmd').write_text('graph LR\nA --> B\n', encoding='utf-8')
        reports = boot(args, root, 0) + boot(args, root, 1)
        for key in ['resourceId','entryId','folderId']:
            assert len({report[key] for report in reports}) == 1, key + ' changed across restart'
        assert not (vault / 'B/signal.um').exists()
        return {'boots': reports, 'restartStable': True}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('vsix', type=Path, nargs='?', default=fixture.DEFAULT_VSIX)
    parser.add_argument('--node', default=shutil.which('node') or 'node')
    parser.add_argument('--code', type=Path, default=Path(fixture.DEFAULT_CODE))
    parser.add_argument('--cli', type=Path, default=Path(fixture.DEFAULT_CLI))
    print(json.dumps(run(parser.parse_args()), indent=2, ensure_ascii=False))
