"""Exercise the packaged Vue entry through a real isolated VS Code Extension Host.

Run `python3 vscode-unimap/test/viewHost.py` after build:vscode and extension compilation.
Requires Python Playwright, Node, and the desktop VS Code binary (VSCODE_EXECUTABLE).
Uses a disposable user profile, empty extension directory, and offline gateway.
"""
from pathlib import Path
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from playwright.sync_api import sync_playwright, expect

ext = Path(__file__).resolve().parents[1]
code = os.environ.get('VSCODE_EXECUTABLE', '/Applications/Visual Studio Code.app/Contents/MacOS/Code')

runner = """
const vscode = require('vscode')
const fs = require('node:fs')
const path = require('node:path')
exports.run = async () => {
  const extension = vscode.extensions.getExtension('union.unimap')
  if (!extension || extension.extensionPath !== process.env.UNION_TEST_EXTENSION) throw Error('Unexpected extension')
  if (vscode.workspace.getConfiguration('unimap').get('serverUrl') !== process.env.UNI_SERVER_URL) throw Error('Unexpected server')
  if (vscode.workspace.workspaceFolders?.length) throw Error('Expected an empty workspace')
  await extension.activate()
  fs.writeFileSync(path.join(__dirname, 'ready'), vscode.version)
  for (let i = 0; !fs.existsSync(path.join(__dirname, 'open')); i++) {
    if (fs.existsSync(path.join(__dirname, 'done'))) return
    if (i >= 1200) throw Error('No request to open panel')
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  await vscode.commands.executeCommand('unimap.open')
  fs.writeFileSync(path.join(__dirname, 'opened'), vscode.version)
  const clear = path.join(__dirname, 'clear-toasts')
  for (let i = 0; i < 1200; i++) {
    if (fs.existsSync(path.join(__dirname, 'done'))) return
    if (fs.existsSync(clear)) {
      fs.unlinkSync(clear)
      await vscode.commands.executeCommand('notifications.clearAll')
    }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw Error('UI test timed out')
}
"""


def launch(tmp):
    profile = tmp / 'profile'
    (profile / 'User').mkdir(parents=True)
    (tmp / 'extensions').mkdir()
    (tmp / 'runner.cjs').write_text(runner)
    # Bypass normal Union discovery. No live gateway or user vault participates.
    endpoint = 'http://127.0.0.1:1'
    (profile / 'User/settings.json').write_text(json.dumps({
        'unimap.serverUrl': endpoint, 'unimap.unikeys.enabled': False,
        'extensions.autoUpdate': False, 'extensions.autoCheckUpdates': False,
        'update.mode': 'none', 'telemetry.telemetryLevel': 'off',
        'workbench.startupEditor': 'none', 'workbench.secondarySideBar.defaultVisibility': 'hidden',
        'window.restoreWindows': 'none', 'git.enabled': False,
        'workbench.enableExperiments': False, 'chat.disableAIFeatures': True,
    }))
    env = {k: os.environ[k] for k in ('PATH', 'TMPDIR', 'LANG', 'DISPLAY', 'XDG_RUNTIME_DIR') if k in os.environ}
    env.update(HOME=str(tmp), CFFIXED_USER_HOME=str(tmp), UNI_SERVER_URL=endpoint, UNI_STATE_DIR=str(tmp / 'state'),
               UNION_TEST_EXTENSION=str(ext), SHELL='/bin/sh')
    # A disposable user-data directory alone does not isolate OS credential storage.
    # Use volatile VS Code secrets and Chromium's mock Keychain only for this test.
    test_storage = ['--use-inmemory-secretstorage']
    if sys.platform == 'darwin':
        test_storage.append('--use-mock-keychain')
    return subprocess.Popen([
        code, *test_storage, '--user-data-dir=' + str(profile), '--extensions-dir=' + str(tmp / 'extensions'),
        '--extensionDevelopmentPath=' + str(ext), '--extensionTestsPath=' + str(tmp / 'runner.cjs'),
        '--disable-extensions', '--disable-telemetry', '--disable-updates', '--disable-background-networking',
        '--proxy-server=http://127.0.0.1:1', '--skip-welcome', '--skip-release-notes', '--new-window', '--locale=en',
        '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    ], env=env, cwd=tmp, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def exercise(webview, view):
    def element(name):
        return webview.get_by_test_id('union-views-' + name)

    def approve():
        element('files').set_input_files([view / 'manifest.json', view / 'view.js'])
        element('approve').click()

    def builtin():
        expect(element('builtin')).to_be_visible()
        expect(element('state')).to_have_attribute('data-subscribers', '0')
        expect(webview.locator('iframe')).to_have_count(0)

    if not webview.evaluate('typeof acquireVsCodeApi === "function"'):
        raise RuntimeError('The VS Code API was not available in the Webview')
    expect(webview.get_by_test_id('panel-offline')).to_contain_text('导图编辑已暂停')
    expect(webview.get_by_test_id('file-notice')).to_have_count(0)
    expect(webview.locator('.canvas-container')).to_have_count(0)
    element('open').click()
    expect(element('host')).to_contain_text('无法在编辑器定位')
    builtin()
    source = (view.parent / 'src/view.js').read_text()
    for version, label, text in [('1.0.0', '研究笔记', '记录出处'), ('1.0.1', '一目导图', '拆成分支')]:
        # Rebuild only the external copy. Keep this Webview and the host task alive.
        manifest = json.loads((view.parent / 'manifest.json').read_text())
        manifest['version'] = version
        (view.parent / 'manifest.json').write_text(json.dumps(manifest))
        script = view.parent / 'src/view.js'
        script.write_text(source.replace('筛选标题', '筛选 ' + version))
        subprocess.run(['node', 'build.mjs'], cwd=view.parent, check=True)
        print('Loading view and selecting', label, flush=True)
        approve()
        expect(element('state')).to_have_attribute('data-subscribers', '1')
        expect(webview.locator('iframe')).to_have_attribute('sandbox', 'allow-scripts')
        guest = webview.frame_locator('iframe')
        guest.get_by_role('searchbox', name='筛选 ' + version).fill(label[:2])
        expect(guest.get_by_role('button')).to_have_count(1)
        guest.get_by_role('button', name=label).click()
        expect(element('preview')).to_contain_text(label)
        expect(element('preview')).to_contain_text(text)
        if label == '研究笔记':
            # Start and detach in the same turn, before the digest promise resolves.
            webview.evaluate("""() => {
                const root = document.querySelector('[data-testid=union-views-state]').closest('section')
                const button = [...root.querySelectorAll('button')].find(b => b.textContent.includes('计算正文摘要'))
                button.click()
                root.querySelector('[data-testid=union-views-unload]').click()
            }""")
            expect(element('preview')).to_contain_text('SHA-256')
        else:
            expect(guest.locator('output')).to_have_text('后台任务已完成')
            element('unload').click()
        builtin()

    # A valid manifest with a broken mount tests fallback after explicit approval.
    broken = b'window.mountUnionView = () => { throw Error("sample") }'
    manifest = json.loads((view / 'manifest.json').read_text())
    manifest['sha256'] = hashlib.sha256(broken).hexdigest()
    (view / 'manifest.json').write_text(json.dumps(manifest))
    (view / 'view.js').write_bytes(broken)
    approve()
    expect(element('error')).to_contain_text('已恢复内置视图')
    builtin()
    element('builtin').get_by_role('button', name='研究笔记').click()
    expect(element('preview')).to_contain_text('记录出处')


def check(tmp, app):
    port = tmp / 'profile/DevToolsActivePort'
    ready = tmp / 'ready'
    for _ in range(240):
        if port.exists() and ready.exists():
            break
        if app.poll() is not None:
            break
        time.sleep(.1)
    if not port.exists() or not ready.exists():
        raise RuntimeError('The isolated VS Code test instance did not start')
    print('Extension Host', ready.read_text(), 'ready', flush=True)
    with sync_playwright() as pw:
        # This file belongs to the newly created profile, never an existing editor.
        endpoint = port.read_text().splitlines()
        address = '127.0.0.1:' + str(int(endpoint[0]))
        # Electron normally publishes the browser WebSocket in the second line.
        # Use it directly so the test does not require an HTTP discovery request.
        if len(endpoint) > 1 and endpoint[1].startswith('/devtools/browser/'):
            address = 'ws://' + address + endpoint[1]
        else:
            address = 'http://' + address
        browser = pw.chromium.connect_over_cdp(address, timeout=30000)
        page = next(p for p in browser.contexts[0].pages if '/workbench' in p.url)
        page.set_default_timeout(15000)
        errors = []
        page.on('pageerror', lambda error: errors.append(error.message))
        try:
            # Attach to the workbench before the webview's first navigation.
            (tmp / 'open').touch()
            for _ in range(150):
                webview = next((f for f in page.frames if f.url.startswith('vscode-webview://')
                                and f.get_by_test_id('union-views-open').count()), None)
                if webview:
                    break
                page.wait_for_timeout(100)
            else:
                raise RuntimeError(f"Missing UniMap view, unimap.open finished: {(tmp / 'opened').exists()}")
            expect(webview.locator('meta[name="union-view-nonce"]')).to_have_count(1)
            # The --disable-extensions toast can arrive after the first action, covering the approval button.
            page.add_locator_handler(page.locator('.notifications-toasts.visible'), lambda: (tmp / 'clear-toasts').touch())
            exercise(webview, tmp / 'hello-view/dist')
            assert not errors, errors
            print('PASS: offline panel, two independent builds, preview, unload, background work, remount, fallback')
        finally:
            (tmp / 'done').touch()
            browser.close()


def main():
    with tempfile.TemporaryDirectory(prefix='sdk-vscode-') as directory:
        tmp = Path(directory)
        if not (ext / 'out/extension.js').is_file() or not (ext / 'media/webview/index.html').is_file():
            raise RuntimeError('Build the Webview and compile the extension first')
        view = tmp / 'hello-view'
        shutil.copytree(ext.parent / 'examples/hello-view', view, ignore=shutil.ignore_patterns('node_modules', 'dist'))
        app = launch(tmp)
        try:
            check(tmp, app)
        finally:
            (tmp / 'done').touch()
            try:
                app.wait(timeout=8)
            except subprocess.TimeoutExpired:
                app.terminate()
                try:
                    app.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    # This process was created by launch() for the disposable profile.
                    app.kill()
                    app.wait(timeout=8)


if __name__ == '__main__':
    main()
