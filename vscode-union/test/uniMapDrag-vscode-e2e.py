"""Drag a real VS Code tree row against an isolated Vault. Requires Python Playwright.

Run with the VSIX path to test a filtered view. The legacy --original flag
starts in all-files, verifies direct drag without a picker, switches to the
filter and checks the shared entry after a restart.
"""
import argparse
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

from playwright.sync_api import sync_playwright

spec = importlib.util.spec_from_file_location('views', Path(__file__).with_name('uniMapViews-vscode-e2e.py'))
views = importlib.util.module_from_spec(spec)
spec.loader.exec_module(views)
fixture = views.fixture

RUNNER = r"""
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const vscode = require('vscode')
exports.activate = context => {
  const root = process.env.UNION_E2E_ROOT
  assert.equal(context.extensionPath, path.join(root, 'runner'))
  assert.equal(vscode.workspace.workspaceFolders[0].uri.fsPath, path.join(root, 'workspace'))
  setImmediate(async () => {
    await run(root)
    await vscode.commands.executeCommand('workbench.action.quit')
  })
}

async function run(root) {
  const original = process.env.UNION_TEST_ORIGINAL === '1'
  const restart = process.env.UNION_TEST_LAUNCH === '1'
  const endpoint = process.env.UNI_SERVER_URL
  const vault = path.join(root, '..', 'vault')
  const cmd = vscode.commands.executeCommand
  const report = { vscode: vscode.version, original, restart }
  try {
    assert.match(endpoint, /^http:\/\/127\.0\.0\.1:[1-9]\d*$/)
    assert.equal(vscode.workspace.getConfiguration('unimap').get('serverUrl'), endpoint)
    const api = await vscode.extensions.getExtension('union.union').activate()
    assert.equal(api.hostKind, 'single-host')
    let seq = 0
    const rpc = async (ns, method, params) => {
      const response = await fetch(endpoint + '/rpc', {
        method: 'POST', redirect: 'error', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({ id: 'drag-' + (++seq), client: 'drag-e2e', ns, method, params }),
      })
      const body = await response.json()
      assert.ok(body.ok, JSON.stringify(body.error))
      return body.result
    }
    const all = 'all-files'
    const filtered = 'qa-course'
    const viewId = original && !restart ? all : filtered
    if (!restart) {
      await rpc('storage.views', 'upsert', {view: {
        id: filtered, name: filtered, source: {spaces: ['workspace']}, layout: 'list', filter: {exts: ['um']},
      }})
    }
    const snapshot = (id = viewId) => rpc('storage.vfs', 'list', {viewId: id, expectedVaultRoot: vault})
    const start = await snapshot()
    assert.equal(start.directory, all)
    assert.equal(start.viewId, viewId)
    const source = start.entries.find(e => e.path === (restart ? 'B' : 'A') + '/signal.um')
    assert.ok(source?.resourceId)
    report.identity = [source.id, source.resourceId]
    await cmd('unimap.maps.focus')
    for (let i = 0; i < 150 && !api.isModuleActive('unimap'); i++) await sleep(50)
    assert.ok(api.isModuleActive('unimap'))
    const children = parent => api.invokeContribution('view', 'unimap.maps', parent)
    const select = async id => {
      const selected = await cmd('unimap.selectStorageView', id)
      assert.equal(selected.value?.ok, true, JSON.stringify(selected))
    }
    const checkMoved = async id => {
      const target = (await children()).find(e => e.path === 'B' && e.viewId === id)
      assert.ok(target, 'Expected selected logical view ' + id)
      const file = (await children(target)).find(e => e.path === 'B/signal.um')
      assert.equal(file?.viewId, id)
      assert.equal(file?.resourceId, source.resourceId)
      assert.equal(file?.id, source.id)
      assert.equal(file?.relPath, 'A/signal.um')
    }
    if (restart) {
      await checkMoved(filtered)
      await select('')
      await checkMoved(all)
      report.restored = true
      return
    }
    if (!original) {
      await select(filtered)
      await cmd('unimap.maps.focus')
    }
    const parent = (await children()).find(e => e.path === 'A' && e.viewId === viewId)
    assert.ok(parent, 'Missing source folder in ' + viewId)
    const item = (await children(parent)).find(e => e.kind === 'file' && e.path === 'A/signal.um')
    assert.equal(item?.id, source.id)
    assert.equal(item?.resourceId, source.resourceId)
    report.dragView = viewId
    fs.writeFileSync(path.join(root, 'ready'), '1')
    for (let i = 0; !fs.existsSync(path.join(root, 'dropped')); i++) {
      assert.ok(i < 900, 'No drag from workbench')
      await sleep(50)
    }
    for (let i = 0; i < 70; i++) {
      const updated = await snapshot()
      const moved = updated.entries.find(e => e.id === source.id)
      if (moved?.path === 'B/signal.um') {
        assert.equal(moved.relPath, 'A/signal.um')
        assert.equal(moved.resourceId, source.resourceId)
        report.moved = true
        report.revisionDelta = updated.revision - start.revision
        break
      }
      await sleep(100)
    }
    assert.ok(report.moved, 'Drag did not move the source to B')
    assert.equal(report.revisionDelta, 1, 'A single drop should commit one move')
    await checkMoved(viewId)
    fs.writeFileSync(path.join(root, 'moved'), '1')
    for (let i = 0; !fs.existsSync(path.join(root, 'checked')); i++) {
      assert.ok(i < 300, 'Workbench did not acknowledge the drop')
      await sleep(50)
    }
    const other = original ? filtered : all
    await select(other)
    await checkMoved(other)
    const shared = await snapshot(other)
    assert.equal(shared.directory, all)
    assert.equal(shared.revision, start.revision + 1)
    report.sharedView = other
  } catch (err) {
    report.error = err.stack
  } finally {
    fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report))
  }
}
"""


def drive(root, app, original):
    port = root / 'profile' / 'DevToolsActivePort'
    for _ in range(300):
        if app.poll() is not None or (root / 'result.json').exists():
            return {}
        if port.exists() and (root / 'ready').exists():
            break
        time.sleep(.1)
    else:
        raise TimeoutError('Isolated workbench did not start')
    number, endpoint = port.read_text().splitlines()[:2]
    assert endpoint.startswith('/devtools/browser/')
    with sync_playwright() as pw:
        browser = pw.chromium.connect_over_cdp(f'ws://127.0.0.1:{int(number)}{endpoint}', timeout=10000)
        page = next(p for p in browser.contexts[0].pages if '/workbench' in p.url)
        page.set_default_timeout(6500)
        rows = page.locator('.customview-tree .monaco-list-row:visible')
        chooser = page.locator('.quick-input-widget:visible')

        def row(label):
            return rows.filter(has=page.get_by_text(label, exact=True))
        try:
            title = '全部文件' if original else 'qa-course'
            row(title + ' · 切换视图').wait_for()
            row('A').locator('.monaco-tl-twistie').click()
            source = row('signal.um').get_by_text('signal.um', exact=True)
            target = row('B').get_by_text('B', exact=True)
            source.wait_for()
            target.wait_for()
            page.evaluate("""() => {
              window.dragLog = []
              for (const type of ['dragstart', 'dragenter', 'drop', 'dragend']) {
                window.addEventListener(type, e => {
                  const row = e.target.closest('.monaco-list-row')
                  if (row) window.dragLog.push({type, trusted: e.isTrusted,
                    label: row.innerText, mime: Array.from(e.dataTransfer.types)})
                }, true)
              }
            }""")
            # Exercise VS Code's native MIME transfer, not an injected drop or a move command.
            source.drag_to(target)
            result = {'events': page.evaluate('window.dragLog')}
            (root / 'dropped').touch()
            # Keep the workbench alive until the VFS confirms the asynchronous drop.
            # No implicit view switch, picker acceptance or command-based move.
            for _ in range(120):
                assert not chooser.count(), 'Unexpected view picker during a direct drag'
                if (root / 'moved').exists():
                    break
                if (root / 'result.json').exists():
                    return result
                page.wait_for_timeout(80)
            else:
                raise TimeoutError('No VFS move after a native drop')
            row(title + ' · 切换视图').wait_for()
            result['directDrag'] = True
            (root / 'checked').touch()
            return result
        except Exception:
            print('Visible tree rows:', rows.all_inner_texts(), file=sys.stderr)
            print('Drag events:', page.evaluate('window.dragLog'), file=sys.stderr)
            print('Quick pick rows:', chooser.all_inner_texts(), file=sys.stderr)
            raise
        finally:
            browser.close()


def run_workspace(args, root, endpoint, phase):
    profile = root / 'profile'
    ext = root / 'extensions'
    workspace = root / 'workspace'
    workspace.mkdir()
    ext.mkdir()
    fixture.write_offline_settings(profile, workspace)
    settings_path = profile / 'User' / 'settings.json'
    settings = json.loads(settings_path.read_text())
    settings['unimap.serverUrl'] = settings['unistorage.serverUrl'] = endpoint
    settings_path.write_text(json.dumps(settings))
    env = fixture.make_isolated_env(root, {
        'UNION_E2E_ROOT': str(root), 'UNI_SERVER_URL': endpoint, 'UNION_TEST_ORIGINAL': str(int(args.original)),
    })
    cli = args.cli.resolve(), profile, ext, root, env
    fixture.run_cli(*cli, '--install-extension', str(args.vsix.resolve()), '--force')
    installed = fixture.run_cli(*cli, '--list-extensions', '--show-versions')
    assert installed == 'union.union@2.1.0', installed
    # Do not use --extensionTestsPath. It would discard workspace state on exit.
    runner = root / 'runner'
    runner.mkdir()
    (runner / 'package.json').write_text(json.dumps({
        'name': 'drag-test', 'publisher': 'local', 'version': '0.0.1', 'engines': {'vscode': '^1.85.0'},
        'activationEvents': ['onStartupFinished'], 'main': './runner.cjs',
    }))
    (runner / 'runner.cjs').write_text(RUNNER)
    command = [
        str(args.code.resolve()), f'--user-data-dir={profile}', f'--extensions-dir={ext}',
        f'--extensionDevelopmentPath={runner}',
        '--use-inmemory-secretstorage', '--disable-updates', '--disable-telemetry',
        '--disable-background-networking', '--proxy-server=http://127.0.0.1:1',
        '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust', '--locale=en',
        '--new-window', str(workspace),
    ]
    if sys.platform == 'darwin':
        command.insert(1, '--use-mock-keychain')
    debug = ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0']
    env['UNION_TEST_LAUNCH'] = '0'
    with (root / 'code.log').open('wb') as log:
        app = subprocess.Popen(command[:-1] + debug + command[-1:], cwd=root, env=env, stdout=log, stderr=subprocess.STDOUT)
    try:
        evidence = drive(root, app, args.original)
        rc = app.wait(timeout=20)
        result = root / 'result.json'
        if rc or not result.exists():
            raise RuntimeError((root / 'code.log').read_text(errors='replace')[-1500:])
        report = {**json.loads(result.read_text()), **evidence}
        assert 'error' not in report, report
        assert report.get('directDrag'), report
        events = evidence['events']
        assert any(e['type'] == 'dragstart' and e['label'] == 'signal.um' and e['trusted'] for e in events), events
        assert any(e['type'] == 'drop' and e['label'] == 'B' and e['trusted']
                   and 'application/vnd.code.tree.unimap.maps' in e['mime'] for e in events), events
        if args.original:
            env['UNION_TEST_LAUNCH'] = '1'
            result.unlink()
            subprocess.run(command, cwd=root, env=env, capture_output=True, timeout=45, check=True)
            restarted = json.loads(result.read_text())
            assert restarted.get('restored'), restarted
            assert restarted['identity'] == report['identity']
            report['restored'] = True
        return report
    finally:
        if app.poll() is None:
            app.terminate()
            try:
                app.wait(timeout=8)
            except subprocess.TimeoutExpired:
                app.kill()
                app.wait()


def run(args):
    with tempfile.TemporaryDirectory(prefix='union-drag-', dir='/tmp' if sys.platform == 'darwin' else None) as tmp:
        root = Path(tmp).resolve()
        files = (root / 'vault' / 'A/signal.um', root / 'vault' / 'B/other.um')
        for f in files:
            views.vault_test.write_map(f, f.name)

        def fingerprint():
            return [(f.stat().st_ino, f.stat().st_mtime_ns, f.read_bytes()) for f in files]

        before = fingerprint()
        # Isolate startup just as in the view test, but let Playwright drive the workspace.
        views.run_workspace = run_workspace
        report = views.boot(args, root, 0)
        assert fingerprint() == before and not (root / 'vault' / 'B/signal.um').exists()
        return {**report, 'physicalUnchanged': True}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('vsix', type=Path)
    parser.add_argument('--original', action='store_true')
    parser.add_argument('--node', default=shutil.which('node') or 'node')
    parser.add_argument('--code', type=Path, default=Path(fixture.DEFAULT_CODE))
    parser.add_argument('--cli', type=Path, default=Path(fixture.DEFAULT_CLI))
    print(json.dumps(run(parser.parse_args()), indent=2, ensure_ascii=False))
