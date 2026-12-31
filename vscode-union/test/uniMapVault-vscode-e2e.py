"""Exercise the installed UniMap tree and custom document against a temporary real Vault.

Build packages/uniengine first, then run with Python 3, Node 24 and a local VSIX.
The server, its three storage roots and VS Code profile are disposable.
"""
import argparse
import importlib.util
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time


spec = importlib.util.spec_from_file_location('fixture', Path(__file__).with_name('candidate96-vscode-e2e.py'))
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
SERVER = fixture.REPO_ROOT / 'packages' / 'uniengine' / 'bin' / 'uniengine-server.mjs'

fixture.E2E_RUNNER_JS = r"""
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createHash } = require('node:crypto')
const path = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const vscode = require('vscode')

exports.run = async () => {
  const report = { vscode: vscode.version }
  const cmd = vscode.commands.executeCommand
  const until = async (predicate, message) => {
    for (let i = 0; i < 200; i++) {
      if (predicate()) return
      await sleep(50)
    }
    throw new Error(message)
  }
  const vault = process.env.UNION_TEST_VAULT
  const folder = 'QA 图集'
  const rel = folder + '/sample.um'
  const file = path.join(vault, rel)
  const other = path.join(vault, 'sample.um')
  const read = name => fs.readFileSync(name, 'utf8')
  try {
    if (process.env.UNION_TEST_LAUNCH === '0') {
      // VS Code can request a restored editor before activating a sidebar.
      const query = 'vault=' + createHash('sha256').update(vault).digest('hex')
      const target = vscode.Uri.from({ scheme: 'unimap-vault', path: '/' + rel, query })
      const data = await vscode.workspace.fs.readFile(target)
      assert.match(Buffer.from(data).toString(), /NESTED-ROOT/)
      report.coldRead = true
      return
    }
    const original = read(other)
    const api = await vscode.extensions.getExtension('union.union').activate()
    assert.equal(api.hostKind, 'single-host')
    assert.equal(vscode.workspace.getConfiguration('unimap').get('serverUrl'), process.env.UNI_SERVER_URL)
    // Open the real view first. Invoking vscode.openWith directly would miss the tree dispatch path.
    await cmd('unimap.maps.focus')
    await until(() => api.isModuleActive('unimap'), 'UniMap did not activate when showing the tree')
    const entries = parent => api.invokeContribution('view', 'unimap.maps', parent)
    // Read fresh rows after every revision change, including discovery of an external file.
    const directory = async () => {
      const roots = await entries()
      const dir = roots.find(item => item.kind === 'folder' && item.path === folder)
      assert.ok(dir, 'Vault folder missing from unimap.maps: ' + JSON.stringify(roots.map(r => r.label)))
      assert.equal(dir.viewId, 'all-files')
      assert.equal(dir.contextValue, 'unimap.folder', 'VFS folders must support the inline creation menu')
      return dir
    }
    const nested = async () => entries(await directory())
    const map = (await nested()).find(item => item.kind === 'file' && item.path === rel)
    assert.ok(map?.resourceId && map.id && map.command?.command, 'No clickable nested logical map')
    assert.equal(map.viewId, 'all-files')
    assert.equal(map.relPath, rel)
    report.defaultView = map.viewId
    report.treeCommand = map.command.command

    const refreshFile = path.join(vault, 'fresh.um')
    fs.copyFileSync(other, refreshFile)
    const refresh = await cmd('unimap.refreshMaps')
    assert.equal(refresh?.ok, true)
    assert.notEqual(refresh.value?.ok, false, JSON.stringify(refresh.value))
    const fresh = (await entries()).find(item => item.kind === 'file' && item.path === 'fresh.um')
    assert.ok(fresh?.resourceId, 'Refresh did not include the new file')
    assert.notEqual(fresh.resourceId, map.resourceId)
    report.refresh = true
    assert.equal((await cmd('unimap.checkServer'))?.value?.ok, true)
    // Drive the real InputBox from this workbench only. A new isolated Vault
    // guarantees that the supplied default name does not already exist.
    async function runInput(accept, command, ...args) {
      const response = cmd(command, ...args)
      const action = accept ? 'workbench.action.acceptSelectedQuickOpenItem' : 'workbench.action.closeQuickOpen'
      const pending = Symbol('pending')
      for (let i = 0; i < 30; i++) {
        const result = await Promise.race([response, sleep(250, pending)])
        if (result !== pending) return result
        await cmd(action)
      }
      throw new Error('InputBox command did not complete: ' + action)
    }
    const contents = subdir => {
      const dir = path.join(vault, subdir)
      return fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => name.endsWith('.um')).sort() : []
    }
    const beforeRoot = contents('')
    const before = contents(folder)
    const beforeObjects = contents('UniMap')
    const beforeEntries = (await entries()).filter(e => e.kind === 'file').map(e => e.id).sort()
    const createRow = (await entries()).find(item => item.command?.command === 'unimap.newMap')
    assert.ok(createRow?.command, 'A populated VFS must still show the New Map action')
    assert.equal(createRow.command.arguments[0].logicalRoot, true)
    const cancelled = await runInput(false, createRow.command.command, ...createRow.command.arguments)
    report.rootCreationVisible = true
    assert.equal(cancelled?.value?.reason, 'CANCELLED')
    assert.deepEqual(contents(''), beforeRoot, 'Cancelling newMap still created a file')
    assert.deepEqual(contents('UniMap'), beforeObjects)
    assert.deepEqual((await entries()).filter(e => e.kind === 'file').map(e => e.id).sort(), beforeEntries)
    const oldIds = new Set((await nested()).map(e => e.id))
    const created = await runInput(true, 'unimap.newMapInFolder', await directory())
    assert.equal(created?.ok, true)
    assert.notEqual(created.value?.ok, false, JSON.stringify(created.value))
    const additions = (await nested()).filter(e => !oldIds.has(e.id))
    assert.equal(additions.length, 1, 'Expected one new logical map in the selected folder')
    const entry = additions[0]
    assert.ok(entry.id && entry.resourceId && entry.command?.command)
    assert.notEqual(entry.resourceId, map.resourceId)
    assert.notEqual(entry.resourceId, fresh.resourceId)
    assert.equal(entry.kind, 'file')
    assert.equal(entry.viewId, 'all-files')
    assert.equal(entry.path, folder + '/' + entry.name)
    assert.equal(entry.label, entry.name)
    assert.match(entry.name, /^.+\.um$/)
    assert.match(entry.relPath, /^UniMap\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.um$/i)
    assert.notEqual(entry.name, path.basename(entry.relPath))
    assert.deepEqual(contents('UniMap').filter(name => !beforeObjects.includes(name)), [path.basename(entry.relPath)])
    assert.ok(read(path.join(vault, entry.relPath)).trim())
    assert.deepEqual(contents(folder), before)
    assert.deepEqual(contents(''), beforeRoot)
    assert.equal(fs.existsSync(path.join(vault, entry.path)), false)
    const active = () => vscode.window.tabGroups.activeTabGroup.activeTab?.input
    const createdActive = () => active()?.viewType === 'unimap.editor' && active().uri?.scheme === 'unimap-vault'
      && active().uri.path === '/' + entry.relPath && new URLSearchParams(active().uri.query).get('resource') === entry.resourceId
    await until(createdActive, 'New file did not open by its storage identity')
    report.created = entry.path
    report.objectPath = entry.relPath
    await cmd('workbench.action.closeActiveEditor')
    const reopen = (await nested()).find(e => e.id === entry.id)
    assert.equal(reopen?.resourceId, entry.resourceId)
    await cmd(reopen.command.command, ...(reopen.command.arguments || []))
    await until(createdActive, 'Tree could not reopen the new map by its logical name')
    report.createdReopened = true
    await cmd('workbench.action.closeActiveEditor')

    const current = (await nested()).find(e => e.id === map.id)
    assert.equal(current?.resourceId, map.resourceId)
    await cmd(current.command.command, ...(current.command.arguments || []))
    const document = () => vscode.workspace.textDocuments.find(d =>
      d.uri.scheme === 'unimap-vault' && d.uri.path === '/' + rel)
    await until(() => document() && active()?.viewType === 'unimap.editor',
      'Tree click did not open the nested unimap-vault document in the UniMap editor')
    assert.ok(document().getText().includes('NESTED-ROOT'))
    const uri = document().uri
    const digest = createHash('sha256').update(vault).digest('hex')
    assert.equal(new URLSearchParams(uri.query).get('vault'), digest)
    assert.equal(new URLSearchParams(uri.query).get('resource'), map.resourceId)
    report.uri = uri.toString()
    const child = 'QA-VAULT-CHILD'
    const added = await cmd('unimap.addChildNode', child)
    assert.equal(added?.value?.ok, true, JSON.stringify(added?.value))
    await until(() => document()?.getText().includes(child), 'Canvas edit did not reach the Vault document')
    await cmd('workbench.action.files.save')
    await until(() => read(file).includes(child) && !document()?.isDirty, 'Save did not reach the Vault file')
    assert.ok(read(file).includes('NESTED-ROOT'))
    assert.equal(read(other), original, 'Changed the wrong same-named file')
    assert.equal(read(refreshFile), original)
    report.saved = true
    // The same path from another Vault must not silently resolve to this document.
    const foreign = uri.with({ query: 'vault=' + '0'.repeat(64) })
    await assert.rejects(async () => vscode.workspace.fs.readFile(foreign), 'Accepted a mismatched Vault URI')
    const swapped = uri.with({ query: 'vault=' + digest + '&resource=' + fresh.resourceId })
    await assert.rejects(async () => vscode.workspace.fs.readFile(swapped), 'Accepted a different file identity')
    report.foreignVaultRejected = true
  } catch (err) {
    report.error = err.stack
  } finally {
    fs.writeFileSync(path.join(process.env.UNION_E2E_ROOT, 'result.json'), JSON.stringify(report))
  }
}
"""


def write_map(target: Path, text: str):
    target.parent.mkdir(parents=True, exist_ok=True)
    body = {
        'app': 'Unimap', 'version': '1.0.0', 'created': 1, 'modified': 2,
        'document': {
            'id': 'doc-' + text, 'name': text, 'type': 'mindmap', 'layout': 'mind',
            'theme': 'light', 'version': '1.0.0', 'createdAt': 1, 'updatedAt': 2,
            'root': {'id': 'root', 'text': text, 'children': [], 'isExpanded': True},
        },
    }
    target.write_text(json.dumps(body), encoding='utf-8')


def run(args):
    with tempfile.TemporaryDirectory(prefix='union-unimap-vault-') as tmp:
        root = Path(tmp).resolve()
        vault = root / 'vault'
        write_map(vault / 'sample.um', 'TOP-ROOT')
        write_map(vault / 'QA 图集' / 'sample.um', 'NESTED-ROOT')
        # This entry point binds an ephemeral loopback port without registering
        # itself as the user's active server. No data paths are inherited.
        command = [
            args.node, str(SERVER), '--host', '127.0.0.1', '--port', '0',
            '--vault', str(vault), '--materials', str(root / 'materials'), '--product', str(root / 'product'),
        ]
        log = root / 'server.log'
        with log.open('wb') as out:
            server = subprocess.Popen(command, cwd=root, env=fixture.make_isolated_env(root),
                                      stdout=out, stderr=subprocess.STDOUT)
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

            def configure(profile_root, env):
                env.update(UNI_SERVER_URL=endpoint, UNION_TEST_VAULT=str(vault))
                target = profile_root / 'profile' / 'User' / 'settings.json'
                settings = json.loads(target.read_text(encoding='utf-8'))
                settings['unimap.serverUrl'] = endpoint
                target.write_text(json.dumps(settings), encoding='utf-8')

            return fixture.run_single_host_e2e(args.vsix.resolve(), args.cli, args.code, setup=configure, launches=2)
        finally:
            if server.poll() is None:
                server.terminate()
                try:
                    server.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('vsix', type=Path, nargs='?', default=fixture.DEFAULT_VSIX)
    parser.add_argument('--node', default=shutil.which('node') or 'node')
    parser.add_argument('--code', type=Path, default=Path(fixture.DEFAULT_CODE))
    parser.add_argument('--cli', type=Path, default=Path(fixture.DEFAULT_CLI))
    print(json.dumps(run(parser.parse_args()), indent=2, ensure_ascii=False))
