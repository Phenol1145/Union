"""Exercise real single-host UniStorage sidebars using a disposable loopback Gateway and VS Code profile.

Build packages/uniengine first. Run with python3 -I -B and the local VSIX as argument.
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
  const active = () => vscode.window.tabGroups.activeTabGroup.activeTab
  const endpoint = process.env.UNI_SERVER_URL
  const save = async (ns, method, params) => {
    assert.match(endpoint, /^http:\/\/127\.0\.0\.1:[1-9]\d*$/)
    const response = await fetch(endpoint + '/rpc', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error',
      body: JSON.stringify({ id: 'sidebar-' + Date.now(), client: 'sidebar-e2e', ns, method, params }),
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.ok(body.ok, JSON.stringify(body.error))
  }
  const runItem = async (item, viewType) => {
    assert.ok(item?.command?.command, 'Inert tree row ' + item?.id)
    const response = await cmd(item.command.command, ...(item.command.arguments ?? []))
    assert.equal(response?.ok, true, JSON.stringify(response))
    assert.notEqual(response.value?.ok, false, JSON.stringify(response.value))
    // WebviewPanel and custom editor types have different prefixes across VS Code versions.
    await until(() => active()?.input?.viewType?.endsWith(viewType),
      item.id + ' did not open ' + viewType)
    return response.value
  }
  try {
    const api = await vscode.extensions.getExtension('union.union').activate()
    assert.equal(api.hostKind, 'single-host')
    assert.equal(vscode.workspace.getConfiguration('unistorage').get('serverUrl'), endpoint)
    await cmd('unistorage.nav.focus')
    await until(() => api.isModuleActive('unistorage'), 'Opening the navigation tree did not activate UniStorage')
    const nav = parent => api.invokeContribution('view', 'unistorage.nav', parent)
    const datasets = parent => api.invokeContribution('view', 'unistorage.datasets', parent)
    const resolutions = id => api.getDiagnostics().loadTrace.filter(entry =>
      entry.trigger === 'view:' + id && entry.action === 'view-resolved').length
    const refreshView = async (id, command) => {
      await cmd(id + '.focus')
      await until(() => resolutions(id) > 0, id + ' was never rendered')
      const initial = resolutions(id)
      const reply = await cmd(command)
      assert.equal(reply?.ok, true)
      assert.notEqual(reply.value?.ok, false)
      await until(() => resolutions(id) > initial, command + ' did not invalidate the live VS Code tree')
    }
    const roots = await nav()
    const groups = await datasets()
    const byId = (items, id) => items.find(item => item.id === id)
    const bases = byId(roots, 'unistorage.nav:bases')
    const spaces = ['materials','workspace','product'].map(tab => byId(roots, 'unistorage.nav:' + tab))
    const [system, tables, graphs] = ['systemTables','tables','graphs'].map(k => byId(groups, 'unistorage.datasets:' + k))
    const inert = [bases, system, tables, graphs].filter(item => !item?.collapsibleState)
      .concat(spaces.filter(item => !item?.command?.command)).map(item => item?.id ?? 'missing')
    assert.deepEqual(inert, [], 'Inert UniStorage sidebar roots: ' + JSON.stringify(inert))
    report.rootCount = roots.length + groups.length

    const views = await nav(bases)
    assert.ok(views.length && views.some(item => item.command?.command), 'Logical views did not load')
    await save('storage.views', 'upsert', {view: {
      id: 'sidebar-qa', name: 'QA View', source: {spaces: ['workspace']}, layout: 'table',
    }})
    await refreshView('unistorage.nav', 'unistorage.refresh')
    const custom = (await nav(bases)).find(item => item.baseViewId === 'sidebar-qa')
    assert.ok(custom, 'Refresh did not include the new logical view')
    assert.equal(custom.command?.arguments?.[0]?.baseViewId, 'sidebar-qa')
    await runItem(custom, 'unistorage.workbench')
    await cmd('workbench.action.closeActiveEditor')
    report.viewCommand = custom.command.command
    // Exercise both native prompts in this isolated workbench, then reload the saved definition.
    const creating = cmd('unistorage.views.create')
    const pending = Symbol('waiting')
    let created = pending
    for (let i = 0; i < 32 && created === pending; ++i) {
      created = await Promise.race([creating,sleep(250,pending)])
      if (created === pending) await cmd('workbench.action.acceptSelectedQuickOpenItem')
    }
    assert.equal(created?.value?.ok, true, 'View creation failed or was cancelled')
    const id = created.value.baseViewId
    assert.match(id, /^view-[a-z0-9-]+$/)
    assert.ok((await nav(bases)).some(row => row.baseViewId === id))
    await until(() => active()?.input?.viewType?.endsWith('unistorage.workbench'), 'New view did not open')
    report.createdView = id
    await cmd('workbench.action.closeActiveEditor')
    for (const space of spaces) {
      assert.equal(space.command?.arguments?.[0]?.tab, space.id.split(':').pop())
      await runItem(space, 'unistorage.workbench')
      await cmd('workbench.action.closeActiveEditor')
    }
    report.spaces = spaces.map(item => item.id)
    const targets = async item => (await nav(item)).map(row => row.command?.arguments?.[0])
    assert.ok((await targets(spaces[0])).some(args => args?.materialZone), 'No material zones exposed')
    const source = (await nav(spaces[1])).find(item => item.command?.arguments?.[0]?.workspaceDir === 'QA Source')
    assert.ok(source?.collapsibleState, 'Nested workspace folder missing')
    assert.ok((await targets(source)).some(args => args?.workspaceFile === 'QA Source/diagram.mmd'))
    assert.ok((await targets(spaces[2])).some(args => args?.productFile === 'QA_EXPORT.md'))

    await cmd('unistorage.datasets.focus')
    const systemRows = await datasets(system)
    const files = systemRows.find(item => item.tableId === 'vault_files')
    assert.ok(systemRows.some(item => item.tableId === 'vault_plugin_mounts'))
    await runItem(files, 'unistorage.workbench')
    await cmd('workbench.action.closeActiveEditor')
    report.systemTable = files.tableId

    const tableId = 'qa_sidebar_table'
    const label = 'QA Table'
    assert.ok(!(await datasets(tables)).some(item => item.datasetId === tableId))
    await save('dataset', 'save', { category:'tables', id:tableId, data: {
      id:tableId, name: label, columns:[{id:'c1', name:'A'}],
      rows:[{id:'r1',cells:{c1:'QA-ROW'}}],
    }})
    await refreshView('unistorage.datasets', 'unistorage.refreshDatasets')
    const table = (await datasets(tables)).find(item => item.datasetId === tableId)
    assert.ok(table, 'Refresh did not include the new TableDB entry')
    assert.ok(!(await datasets(graphs)).some(item => item.datasetId === tableId))
    const result = await runItem(table, 'unistorage.dataset-editor')
    assert.equal(result.snapshot?.id, tableId)
    assert.equal(result.snapshot?.category, 'tables')
    assert.equal(result.snapshot?.rows[0]?.cells?.c1, 'QA-ROW')
    report.loadedTable = tableId
    await cmd('workbench.action.closeActiveEditor')

    const graphId = 'qa_sidebar_graph'
    await save('dataset', 'save', { category:'graphs', id:graphId, data: {
      id:graphId, name:label, nodeTypes:[], edgeTypes:[], nodes:[], edges:[],
    }})
    await refreshView('unistorage.datasets', 'unistorage.refreshDatasets')
    const graph = (await datasets(graphs)).find(item => item.datasetId === graphId)
    assert.ok(graph, 'New GraphDB entry missing')
    assert.notEqual(graph.id, table.id)
    const opened = await runItem(graph, 'unistorage.dataset-editor')
    assert.equal(opened.snapshot?.id, graphId)
    assert.equal(opened.snapshot?.category, 'graphs')
    report.loadedGraph = graphId
  } catch (err) {
    report.error = err.stack
  } finally {
    fs.writeFileSync(path.join(process.env.UNION_E2E_ROOT, 'result.json'), JSON.stringify(report))
  }
}
"""


def run(args):
    with tempfile.TemporaryDirectory(prefix='union-storage-sidebar-') as tmp:
        root = Path(tmp).resolve()
        source = root / 'vault' / 'QA Source' / 'diagram.mmd'
        product = root / 'product' / 'QA_EXPORT.md'
        for file, content in [(source, 'flowchart TD\n A --> B\n'), (product, '# QA\n')]:
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text(content, encoding='utf-8')
        original = [(file, file.stat().st_ino, file.read_bytes()) for file in (source, product)]

        # Independent roots and HOME keep all writes inside this fixture.
        command = [
            args.node, str(SERVER), '--host', '127.0.0.1', '--port', '0',
            '--vault', str(root / 'vault'), '--materials', str(root / 'materials'), '--product', str(root / 'product'),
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
                env.update(UNI_SERVER_URL=endpoint)
                target = profile_root / 'profile' / 'User' / 'settings.json'
                settings = json.loads(target.read_text(encoding='utf-8'))
                settings['unistorage.serverUrl'] = endpoint
                target.write_text(json.dumps(settings), encoding='utf-8')

            report = fixture.run_single_host_e2e(args.vsix.resolve(), args.cli.absolute(), args.code.absolute(), setup=configure)
            for file, inode, contents in original:
                assert file.stat().st_ino == inode and file.read_bytes() == contents, 'Sidebar changed a physical file'
            view_file = root / 'vault' / 'UniMaterials' / (report['createdView'] + '.usv')
            assert json.loads(view_file.read_text(encoding='utf-8'))['id'] == report['createdView']
            report['sourcesUnchanged'] = True
            return report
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
