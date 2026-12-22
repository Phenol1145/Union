"""Verify a real VS Code write while the browser holds an older .um draft.

The file picker receives a Chromium FileSystemFileHandle from a test file
drop. Only the VS Code custom editor writes the shared temporary file.
"""
import argparse
import concurrent.futures
import functools
import http.server
import importlib.util
import json
import tempfile
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('fixture', HERE / 'candidate96-vscode-e2e.py')
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)

RUN = r"""
const fs = require('node:fs')
const vscode = require('vscode')
const path = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
exports.run = async () => {
  const report = {}
  const root = fs.realpathSync(process.env.UNION_E2E_ROOT)
  const file = __TEMP_FILE__
  const uri = vscode.Uri.file(file)
  const cmd = vscode.commands.executeCommand
  try {
    await vscode.extensions.getExtension('union.union').activate()
    await cmd('vscode.openWith', uri, 'unimap.editor', {preview: false})
    await sleep(700)
    report.view = vscode.window.tabGroups.activeTabGroup.activeTab?.input?.viewType
    await cmd('unimap.addChildNode', 'SAVED-BY-VSCODE')
    for (let i = 0; i < 200; i++) {
      if (vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString())?.getText().includes('SAVED-BY-VSCODE')) break
      await sleep(50)
    }
    await cmd('workbench.action.files.save')
    if (!fs.readFileSync(file, 'utf8').includes('SAVED-BY-VSCODE')) throw new Error('Missing VS Code change')
    fs.writeFileSync(file + '.ready', '')
    for (let i = 0; i < 450; i++) {
      if (fs.existsSync(file + '.done')) break
      await sleep(100)
    }
    report.saved = fs.readFileSync(file, 'utf8').includes('SAVED-BY-VSCODE')
  } catch (e) {
    report.error = e.stack
  } finally {
    fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report))
  }
}
"""


class Static(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def attach_file(page, file):
    # A real local read handle without a native file picker or a permission
    # prompt. No replacement for getFile(), text() or the app's conflict logic.
    page.evaluate("""() => {
      window.addEventListener('dragover', e => e.preventDefault(), true)
      window.addEventListener('drop', e => {
        e.preventDefault()
        e.stopImmediatePropagation()
        window.qaHandle = e.dataTransfer.items[0].getAsFileSystemHandle()
      }, true)
    }""")
    cdp = page.context.new_cdp_session(page)
    try:
        for kind in ['dragEnter', 'dragOver', 'drop']:
            cdp.send('Input.dispatchDragEvent', {
                'type': kind, 'x': 120, 'y': 150,
                'data': {'items': [], 'files': [str(file)], 'dragOperationsMask': 1},
            })
        page.wait_for_function('!!window.qaHandle')
        page.evaluate("""async () => {
          const handle = await window.qaHandle
          if (handle.kind !== 'file') throw Error('file required')
          window.showOpenFilePicker = async () => [handle]
        }""")
    finally:
        cdp.detach()


def check(site, file, args):
    file.write_text(json.dumps({
        'app': 'Unimap', 'version': '1.0.0', 'created': 1, 'modified': 2,
        'document': {'id': 'doc-b', 'name': 'QA-B', 'type': 'mindmap', 'layout': 'mind',
                     'theme': 'light', 'version': '1.0.0', 'createdAt': 1, 'updatedAt': 2,
                     'root': {'id': 'main', 'text': 'BASE', 'children': [], 'isExpanded': True}},
    }), encoding='utf-8')
    fixture.E2E_RUNNER_JS = RUN.replace('__TEMP_FILE__', json.dumps(str(file)))
    with sync_playwright() as pw, concurrent.futures.ThreadPoolExecutor(max_workers=1) as executor:
        browser = pw.chromium.launch(args=[
            '--password-store=basic', '--use-mock-keychain', '--disable-background-networking', '--disable-sync',
        ])
        page = browser.new_page()
        page.set_default_timeout(10000)
        try:
            page.goto(site, wait_until='networkidle')
            t = page.get_by_test_id
            if t('handoff-complete-btn').is_visible():
                t('handoff-complete-btn').click()
            if not t('all-modules-list').is_visible():
                t('toggle-all-modules-btn').click()
            t('catalog-module-unidit').click()
            attach_file(page, file)
            t('toggle-coedit-guard-btn').click()
            t('coedit-file-open').click()
            expect(t('coedit-file-text')).to_have_value('BASE')
            t('coedit-file-text').fill('LOCAL-DRAFT')
            run = executor.submit(fixture.run_single_host_e2e, args.vsix.resolve(), args.cli, args.code)
            for _ in range(600):
                if Path(str(file) + '.ready').exists():
                    break
                if run.done():
                    raise AssertionError(run.result())
                page.wait_for_timeout(100)
            assert Path(str(file) + '.ready').exists(), 'VS Code did not save'
            saved = file.read_bytes()
            assert b'SAVED-BY-VSCODE' in saved
            t('coedit-file-save').click()
            expect(t('coedit-file-conflict')).to_be_visible()
            expect(t('coedit-file-text')).to_have_value('LOCAL-DRAFT')
            assert file.read_bytes() == saved
            with page.expect_download() as event:
                t('coedit-file-export').click()
            assert b'LOCAL-DRAFT' in event.value.path().read_bytes()
            page.once('dialog', lambda dialog: dialog.accept())
            t('coedit-file-reload').click()
            expect(t('coedit-file-text')).to_have_value('BASE')
            expect(t('coedit-file-conflict')).to_be_hidden()
            assert file.read_bytes() == saved
        finally:
            Path(str(file) + '.done').touch()
            browser.close()
        report = run.result()
        assert report['view'] == 'unimap.editor' and report['saved']
        print('PASS real VS Code .um save, stale browser draft refused, exported and reloaded', report)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--assets', type=Path, default=fixture.REPO_ROOT / 'apps/unimap-desktop/dist')
    parser.add_argument('--vsix', type=Path, default=fixture.DEFAULT_VSIX)
    parser.add_argument('--code', type=Path, default=Path(fixture.DEFAULT_CODE))
    parser.add_argument('--cli', type=Path, default=Path(fixture.DEFAULT_CLI))
    args = parser.parse_args()
    assert (args.assets / 'index.html').is_file()
    with tempfile.TemporaryDirectory() as tmp, http.server.ThreadingHTTPServer(
        ('127.0.0.1', 0), functools.partial(Static, directory=str(args.assets.resolve()))
    ) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            check(f'http://127.0.0.1:{server.server_port}/index.html', Path(tmp).resolve() / 'same.um', args)
        finally:
            server.shutdown()
