"""Real desktop Extension Host and Webviews, one original extension per window."""
import argparse
from contextlib import contextmanager
import csv
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import traceback

from playwright.sync_api import Error as PlaywrightError, expect, sync_playwright

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
CODE = os.getenv('VSCODE_EXECUTABLE', '/Applications/Visual Studio Code.app/Contents/MacOS/Code')
# Original extension ID suffix -> repository directory suffix and public command.
CASES = {
    'unistorage': ('unimaterials', 'unistorage.openDataset'),
    'unidata': ('unidataset', 'unidataset.openQueryConsole'),
    'unidit': ('unidit', 'unidit.extractAndBind'),
    'unikeys': ('unikeys', 'unikeys.hintJump'),
    'unisearch': ('unisearch', 'unisearch.openBrowser'),
    'unipapers': ('unipapers', 'unipapers.insertExcerptToEditor'),
    'unianki': ('unicards', 'unianki.openBrowser'),
    'unioffice': ('unidoc', 'unidoc.openOfficeFile'),
    'unidesign': ('unidesign', 'unidesign.openStudio'),
    'unichem': ('unichem', 'unichem.openWorkbench'),
    'unilab': ('unilab', 'unilab.openWorkbench'),
    'unitime': ('unitime', 'unitime.openWorkbench'),
    'unimanager': ('unimanager', 'unimanager.openWorkbench'),
}
REQUIRED_CALLS = {
    'unistorage': {'dataset.read', 'dataset.save'},
    'unidata': {'dataset.queryConsole'},
    'unidit': {'unidit.extract', 'unidit.bind'},
    'unisearch': {'search.query', 'search.fetch'},
    'unianki': {'cards.listCards', 'cards.upsertNote'},
    'unidesign': {'design.boardGet', 'design.boardUpsert'},
    'unichem': {'chem.samples.get', 'chem.analyze'},
    'unilab': {'lab.listTraces', 'lab.analytics'},
    'unitime': {'time.activities.tree', 'time.clock.status'},
    'unimanager': {'manager.projectList', 'manager.issueList'},
}


def environment(root):
    env = {k: os.environ[k] for k in ('PATH', 'LANG', 'DISPLAY', 'XDG_RUNTIME_DIR') if k in os.environ}
    env.update(HOME=str(root), CFFIXED_USER_HOME=str(root), SHELL='/bin/sh', TMPDIR=str(root),
               UNI_STATE_DIR=str(root / 'state'), UNION_HOST_ROOT=str(root))
    return env


@contextmanager
def process(root, args, env, log):
    with log.open('w') as output:
        child = subprocess.Popen(args, cwd=root, env=env, stdout=output, stderr=output, stdin=subprocess.PIPE)
        try:
            yield child
        finally:
            child.stdin.close()
            try:
                child.wait(8)
            except subprocess.TimeoutExpired:
                child.terminate()
                try:
                    child.wait(5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()


def wait_for(child, file, timeout=60):
    until = time.monotonic() + timeout
    while time.monotonic() < until and child.poll() is None:
        if file.is_file() and file.stat().st_size:
            return file.read_text()
        time.sleep(.05)
    raise RuntimeError(f'Could not read {file.name}, process status {child.poll()}')


def launch(root, folder, case, endpoint):
    directory, command = CASES[case]
    extension = ROOT / ('vscode-' + directory)
    manifest = json.loads((extension / 'package.json').read_text())
    if not (extension / manifest['main']).is_file():
        raise RuntimeError(f'Compile {extension.name} before launching')
    profile = folder / 'profile'
    workspace = root / 'workspace'
    (profile / 'User').mkdir(parents=True)
    (folder / 'extensions').mkdir()
    shutil.copyfile(HERE / 'runner.cjs', folder / 'runner.cjs')
    (profile / 'User/settings.json').write_text(json.dumps({
        **{cmd.split('.')[0] + '.serverUrl': endpoint for _, cmd in CASES.values()},
        'unistorage.serverUrl': endpoint,
        'unimap.serverUrl': endpoint, 'unidit.vaultPath': str(workspace),
        'unidit.enableGhostText': False, 'unidit.enableTurboCompletion': False,
        'unidoc.vaultPath': str(workspace), 'unidoc.libreofficeBackend': 'off',
        'unipapers.apiBaseUrl': 'http://127.0.0.1:1', 'unipapers.zoteroDataDir': str(root / 'empty'),
        'chat.disableAIFeatures': True, 'git.enabled': False, 'workbench.enableExperiments': False,
        'extensions.autoUpdate': False, 'extensions.autoCheckUpdates': False, 'update.mode': 'none',
        'telemetry.telemetryLevel': 'off', 'window.restoreWindows': 'none',
        'workbench.startupEditor': 'none', 'workbench.secondarySideBar.defaultVisibility': 'hidden',
    }))
    env = environment(root)
    env.update(UNI_SERVER_URL=endpoint, UNION_CASE=json.dumps({
        'id': 'union.' + case, 'folder': str(extension), 'command': command,
    }))
    args = [
        CODE, '--use-inmemory-secretstorage', '--disable-extensions',
        '--user-data-dir=' + str(profile), '--extensions-dir=' + str(folder / 'extensions'),
        '--extensionDevelopmentPath=' + str(extension), '--extensionTestsPath=' + str(folder / 'runner.cjs'),
        '--disable-telemetry', '--disable-updates', '--disable-background-networking',
        '--proxy-server=http://127.0.0.1:1', '--skip-welcome', '--skip-release-notes', '--locale=en',
        '--disable-workspace-trust', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
        '--new-window', str(workspace),
    ]
    if sys.platform == 'darwin':
        args.insert(1, '--use-mock-keychain')
    return process(root, args, env, folder / 'host.log')


def webview(page, selector):
    for _ in range(100):
        for frame in page.frames:
            try:
                if frame.url.startswith('vscode-webview://') and frame.locator(selector).count():
                    if not frame.evaluate('typeof acquireVsCodeApi === "function"'):
                        raise AssertionError('Missing VS Code Webview API')
                    return frame.locator
            except PlaywrightError:
                # The old Webview can disappear between enumeration and lookup.
                if not frame.is_detached():
                    raise
        page.wait_for_timeout(100)
    raise AssertionError('Missing webview element ' + selector)


def check_table_swaps(page, find):
    # Identify the same underlying row and column after each re-render.
    current = find('input.cell[data-r="r1"][data-c="c1"]')
    rows = find('.ds-grid tbody tr')
    cols = find('.ds-col-head')
    heads = find('[data-row-head]')

    def swap(key, target):
        page.keyboard.press('Shift+Arrow' + key)
        expect(target).to_be_focused()
        expect(rows).to_have_count(2)
        expect(cols).to_have_count(2)

    # Text selection during editing must never swap a row or column.
    current.dblclick()
    current.evaluate('(el) => el.setSelectionRange(2, 2)')
    page.keyboard.press('Shift+ArrowLeft')
    assert current.evaluate('(el) => [el.selectionStart, el.selectionEnd]') == [1, 2]
    page.keyboard.press('Escape')
    swap('Left', current)
    swap('Up', current)
    expect(current).to_have_value('first')
    expect(cols.first).to_have_attribute('data-col-head', 'c1')
    expect(heads.first).to_have_attribute('data-row-head', 'r1')

    swap('Right', rows.first.locator('input.cell').last)
    expect(current).to_be_focused()
    expect(rows.last.locator('input.cell').first).to_have_value('right 2')
    swap('Down', rows.last.locator('input.cell').last)
    expect(current).to_be_focused()
    expect(rows.first.locator('input.cell').first).to_have_value('right 2')
    swap('Left', rows.last.locator('input.cell').first)
    swap('Up', rows.first.locator('input.cell').first)
    expect(current).to_be_focused()

    # Swap from headers and read the new order back through the gateway.
    cols.first.focus()
    page.keyboard.press('Space')
    swap('Right', cols.last)
    expect(cols.last).to_have_attribute('data-col-head', 'c1')
    heads.first.focus()
    page.keyboard.press('Space')
    swap('Down', heads.last)
    expect(heads.last).to_have_attribute('data-row-head', 'r1')
    expect(find('#status')).to_contain_text('已自动同步')
    find('#reloadBtn').click()
    expect(find('#status')).to_have_text('已同步远端变更')
    expect(rows.first.locator('input.cell').first).to_have_value('right 2')
    expect(rows.last.locator('input.cell').last).to_have_value('first')
    expect(rows.first.locator('input.cell').last).to_have_css('text-align', 'center')
    expect(rows.last.locator('input.cell').first).to_have_css('text-align', 'center')
    cols.last.focus()
    swap('Left', cols.first)
    heads.last.focus()
    swap('Up', heads.first)
    expect(rows.first.locator('input.cell').first).to_have_value('first')


def check_table_rows_and_preview(page, find):
    rows = find('.ds-grid tbody tr')
    preview = find('.ds-math-preview')

    def cell(r, c):
        return rows.nth(r).locator('input.cell').nth(c)

    cell(0, 5).dblclick()
    expect(preview).to_be_hidden()
    cell(0, 5).fill(r'Price \$5 and $10')
    expect(preview).to_be_hidden()
    cell(0, 5).fill(r'<img> $x_1^2$')
    expect(preview).to_be_visible()
    expect(preview.locator('.ds-preview-cell')).to_have_text('F1')
    expect(preview.locator('img')).to_have_count(0)
    # KaTeX draws scripts with positioned spans. Check the actual baselines.
    expect(preview.locator('.msupsub')).to_be_visible()
    assert preview.evaluate('''el => {
        const at = ch => [...el.querySelectorAll('.katex-html span')].find(s =>
          !s.children.length && s.textContent === ch).getBoundingClientRect().top
        return at("2") < at("x") && at("x") < at("1")
    }''')
    formula = r'能量 $$\frac{E}{mc^2}$$'
    cell(0, 5).fill(formula)
    expect(preview.locator('.mfrac')).to_contain_text('E')
    assert preview.evaluate('''el => {
        const at = ch => [...el.querySelectorAll('.mfrac span')].find(s =>
          !s.children.length && s.textContent === ch).getBoundingClientRect().top
        return at("E") < at("m") && at("E") < at("c") && at("2") < at("c")
    }''')
    expect(cell(0, 5)).to_be_focused()
    assert preview.evaluate("""el => {
        const box = el.getBoundingClientRect()
        const footer = el.closest('.ds-editor-footer').getBoundingClientRect()
        return footer.right - box.right < 20 && innerHeight - box.bottom < 24 &&
            document.activeElement.getBoundingClientRect().bottom <= box.top
    }""")
    page.keyboard.press('Enter')
    expect(rows).to_have_count(4)
    expect(cell(1, 5)).to_be_focused()
    expect(cell(1, 5)).to_have_value('')
    expect(cell(0, 5)).to_have_value(formula)
    expect(cell(2, 5)).to_have_value('edited right')
    expect(preview).to_be_hidden()

    page.keyboard.press('ArrowUp')
    expect(cell(0, 5)).to_be_focused()
    page.keyboard.press('F2')
    expect(preview.locator('.mfrac')).to_contain_text('E')
    cell(0, 5).fill('plain')
    expect(preview).to_be_hidden()
    page.keyboard.press('Escape')
    expect(cell(0, 5)).to_have_value(formula)
    page.keyboard.press('Shift+Enter')
    expect(rows).to_have_count(5)
    expect(cell(0, 5)).to_be_focused()
    expect(cell(0, 5)).to_have_value('')
    expect(cell(1, 5)).to_have_value(formula)

    cell(3, 1).dblclick()
    cell(3, 1).fill('$a^2$')
    expect(preview).to_be_visible()
    page.keyboard.press('Shift+Enter')
    expect(rows).to_have_count(6)
    expect(cell(3, 1)).to_be_focused()
    expect(preview).to_be_hidden()
    expect(find('#status')).to_contain_text('已自动同步')
    find('#reloadBtn').click()
    expect(find('#status')).to_have_text('已同步远端变更')
    expect(rows).to_have_count(6)
    expect(find('.ds-col-head')).to_have_count(7)
    expect(cell(1, 5)).to_have_value(formula)
    expect(cell(4, 1)).to_have_value('$a^2$')
    expect(cell(4, 5)).to_have_value('edited right')
    for r in [0, 2, 3, 5]:
        assert rows.nth(r).locator('input.cell').evaluate_all('cells => cells.every(c => !c.value)')

    # A preview may stay open across an automatic save. Escape must restore the saved formula too.
    cell(4, 1).dblclick()
    cell(4, 1).fill('$z^9$')
    expect(find('#status')).to_contain_text('已自动同步')
    expect(preview.locator('.ds-preview-cell')).to_have_text('B5')
    expect(preview.locator('.msupsub')).to_contain_text('9')
    page.keyboard.press('Escape')
    expect(preview).to_be_hidden()
    expect(cell(4, 1)).to_have_value('$a^2$')
    expect(find('#status')).to_contain_text('已自动同步')
    find('#reloadBtn').click()
    expect(find('#status')).to_have_text('已同步远端变更')
    expect(cell(4, 1)).to_have_value('$a^2$')


def exercise(page, case, folder):
    if case == 'unidata':
        find = webview(page, '#queryInput')
        find('#queryInput').fill('SELECT 6 * 7 AS computed')
        find('#runBtn').click()
        expect(find('#resultHost td').last).to_have_text('42')
        expect(find('#saveAsTableBtn')).to_be_enabled()
    elif case == 'unistorage':
        find = webview(page, 'input.cell')
        rows = find('.ds-grid tbody tr')
        cols = find('.ds-col-head')
        first = rows.first.locator('input.cell')
        second = rows.last.locator('input.cell')
        expect(rows).to_have_count(2)
        expect(cols).to_have_count(2)
        check_table_swaps(page, find)
        # Insert even when the next cell already exists.
        first.first.click()
        page.keyboard.press('Tab')
        expect(cols).to_have_count(3)
        expect(first.nth(1)).to_be_focused()
        expect(first.nth(1)).to_have_value('')
        expect(second.nth(1)).to_have_value('')
        expect(first.nth(2)).to_have_value('right 1')
        # Commit before rebuilding the grid and keep the same row.
        second.nth(1).dblclick()
        second.nth(1).fill('保存此格')
        page.keyboard.press('Tab')
        expect(cols).to_have_count(4)
        expect(second.nth(2)).to_be_focused()
        expect(second.nth(1)).to_have_value('保存此格')
        expect(second.nth(3)).to_have_value('right 2')
        # Shift+Tab inserts on the left, both in an edit and at column A.
        second.last.dblclick()
        second.last.fill('edited right')
        page.keyboard.press('Shift+Tab')
        expect(cols).to_have_count(5)
        expect(second.nth(3)).to_be_focused()
        expect(second.nth(3)).to_have_value('')
        expect(second.last).to_have_value('edited right')
        first.first.click()
        page.keyboard.press('Shift+Tab')
        expect(cols).to_have_count(6)
        expect(first.first).to_be_focused()
        expect(first.first).to_have_value('')
        expect(first.nth(1)).to_have_value('first')
        second.last.click()
        page.keyboard.press('Tab')
        expect(cols).to_have_count(7)
        expect(rows).to_have_count(2)
        expect(second.last).to_be_focused()
        expect(find('#status')).to_contain_text('已自动同步')
        find('#reloadBtn').click()
        expect(find('#status')).to_have_text('已同步远端变更')
        expect(cols).to_have_count(7)
        expect(rows).to_have_count(2)
        for row, values in [(first, ['', 'first', '', '', '', 'right 1', '']),
                            (second, ['', 'second', '保存此格', '', '', 'edited right', ''])]:
            for i, value in enumerate(values):
                expect(row.nth(i)).to_have_value(value)
        # IME, OS shortcuts and non-cell controls must never insert rows or columns.
        second.last.click()
        for key in ['Enter', 'Tab']:
            for flags in [{'isComposing': True}, {'keyCode': 229}, {'ctrlKey': True}, {'metaKey': True}]:
                assert second.last.evaluate("""(input, flags) => input.dispatchEvent(new KeyboardEvent(
                    'keydown', { bubbles: true, cancelable: true, shiftKey: true, ...flags }))""", dict(key=key, **flags))
        find('#name').focus()
        page.keyboard.press('Enter')
        page.keyboard.press('Enter')
        expect(rows).to_have_count(2)
        find('#saveBtn').focus()
        page.keyboard.press('Tab')
        expect(find('#reloadBtn')).to_be_focused()
        expect(cols).to_have_count(7)
        second.last.click()
        page.keyboard.press('Enter')
        expect(rows).to_have_count(3)
        expect(cols).to_have_count(7)
        check_table_rows_and_preview(page, find)
    elif case == 'unidit':
        quick = page.locator('.quick-input-widget:visible')
        quick.get_by_text('Extract from active file / selection', exact=True).click()
        field = quick.locator('input').first
        expect(field).to_have_attribute('placeholder', 'docs/target.md')
        field.fill('bound.md')
        field.press('Enter')
        quick.get_by_text('Track 2: Removable Slot Anchor (slot)', exact=True).click()
        quick.get_by_text('one-way-manual', exact=True).click()
    elif case == 'unisearch':
        find = webview(page, '#omniboxInput')
        find('#omniboxInput').fill('local probe')
        find('#omniboxInput').press('Enter')
        expect(find('.result-title')).to_have_text('Synthetic article')
        find('.result-title').click()
        expect(find('#browserContent strong')).to_have_text('Offline excerpt')
    elif case == 'unianki':
        find = webview(page, '#ucNewBtn')
        expect(find('#ucEmptyTable')).to_be_visible()
        find('#ucNewBtn').click()
        fields = find('#ucFields textarea')
        fields.nth(0).fill('Synthetic question')
        fields.nth(1).fill('Sample answer')
        find('#ucSaveBtn').click()
        expect(find('#ucTBody')).to_contain_text('Synthetic question')
        find('#ucSearch').fill('no-match-here')
        expect(find('#ucTBody tr')).to_have_count(0)
        find('#ucSearch').fill('Synthetic')
        expect(find('#ucTBody tr')).to_have_count(1)
        expect(find('#ucTBody')).to_contain_text('Synthetic question')
    elif case == 'unioffice':
        def edit_formula(label):
            find = webview(page, f'td.cell-data:text-is("{label}")')
            cell = find('td.cell-data[data-r="1"][data-c="1"]')
            expect(cell).to_have_text('42')
            cell.dblclick()
            find('.cell-inline-input').fill('=7*8')
            find('.cell-inline-input').press('Enter')
            expect(cell).to_have_text('56')
            find('button[title^="保存并写回磁盘"]').click()

        edit_formula('Synthetic')
        for _ in range(50):
            with (folder.parent / 'workspace/probe.csv').open(encoding='utf-8-sig') as saved:
                if list(csv.reader(saved)) == [['Name', 'Value'], ['Synthetic', '=7*8']]:
                    break
            page.wait_for_timeout(100)
        else:
            raise AssertionError('Formula did not persist')
        (folder / 'xlsx').touch()
        edit_formula('Workbook')
    elif case == 'unidesign':
        find = webview(page, '#boardNameInput')
        expect(find('#boardNameInput')).to_have_value('Fixture board')
        find('#boardNameInput').fill('Saved board')
        find('#btnSaveBoardMeta').click()
        expect(find('#boardSelect')).to_contain_text('Saved board')
    elif case == 'unichem':
        find = webview(page, '#hud-formula')
        expect(find('#hud-formula')).to_contain_text('SrTiO3 · P m -3 m · 5 原子')
        expect(find('#info-grid')).to_contain_text('5.117')
        find('#btn-preset-222').click()
        expect(find('#bnd-xmax')).to_have_value('2.05')
        find('[data-tab="planes"]').click()
        expect(find('#xrd-svg .xrd-stick').first).to_be_attached()
        expect(find('#xrd-table-body tr').first).to_contain_text('(')
    elif case == 'unilab':
        find = webview(page, '#tracesTbody')
        expect(find('#tracesTbody')).to_contain_text('synthetic_probe')
        find('#tabBtnAnalytics').click()
        expect(find('#kpiTotalCalls')).to_be_visible()
        expect(find('#kpiTotalCalls')).to_have_text('1')
    elif case == 'unitime':
        find = webview(page, '#ut-conn-text')
        expect(find('#ut-wc-time')).to_be_visible()
        find('[data-tab="activities"]').click()
        expect(find('#ut-panel-activities')).to_be_visible()
        expect(find('#ut-panel-activities')).to_contain_text('Sample activity')
        expect(find('#ut-panel-clock')).to_be_hidden()
    elif case == 'unimanager':
        find = webview(page, '#wbProjectSelect')
        expect(find('#kanbanBoard')).to_contain_text('Synthetic review')
        find('#tabBtnList').click()
        expect(find('#paneList')).to_be_visible()
        expect(find('#paneList')).to_contain_text('Synthetic review')


def check(pw, app, folder, case):
    version = wait_for(app, folder / 'ready')
    port, path = wait_for(app, folder / 'profile/DevToolsActivePort').splitlines()[:2]
    if not path.startswith('/devtools/browser/'):
        raise AssertionError('Missing isolated DevTools WebSocket')
    browser = pw.chromium.connect_over_cdp(f'ws://127.0.0.1:{int(port)}{path}')
    page = next(p for p in browser.contexts[0].pages if '/workbench' in p.url)
    page.set_default_timeout(12000)
    errors = []
    page.on('pageerror', lambda error: errors.append(error.message))
    workspace = folder.parent / 'workspace'
    try:
        (folder / 'open').touch()
        exercise(page, case, folder)
        wait_for(app, folder / 'opened', 20)
        if case == 'unidit':
            text = (workspace / 'bound.md').read_text()
            if 'Selected span' not in text or 'Before' in text or 'After' in text:
                raise AssertionError(text)
        if errors:
            raise AssertionError(errors)
    except Exception:
        for frame in page.frames:
            if frame.url.startswith('vscode-webview://') and not frame.is_detached():
                print(frame.locator('body').inner_text(timeout=1000)[:500])
        print(page.locator('.notifications-toasts').all_inner_texts())
        raise
    finally:
        (folder / 'done').touch()
        browser.close()
    return version


def main(cases):
    failures = []
    # Darwin limits the byte length of the editor's profile-relative IPC socket.
    parent = '/private/tmp' if sys.platform == 'darwin' else None
    with tempfile.TemporaryDirectory(prefix='native-union-', dir=parent) as directory, sync_playwright() as pw:
        root = Path(directory).resolve()
        workspace = root / 'workspace'
        workspace.mkdir()
        for case in ('unidit', 'unipapers', 'unikeys'):
            (workspace / f'union.{case}.md').write_text('Before\nSelected span\nAfter')
        (workspace / 'probe.csv').write_text('Name,Value\nSynthetic,=6*7\n')
        with process(root, ['node', str(HERE / 'fixture.mjs')], environment(root), root / 'gateway.log') as gateway:
            try:
                endpoint = wait_for(gateway, root / 'endpoint')
            except RuntimeError:
                print((root / 'gateway.log').read_text())
                raise
            for case in cases:
                print('Running', case, CASES[case][1], flush=True)
                folder = root / case
                folder.mkdir()
                rpc = root / 'rpc.jsonl'
                offset = rpc.stat().st_size if rpc.exists() else 0
                try:
                    with launch(root, folder, case, endpoint) as app:
                        try:
                            version = check(pw, app, folder, case)
                        finally:
                            (folder / 'done').touch()
                    if app.returncode or (folder / 'failed').exists():
                        raise AssertionError(f'Host failed ({app.returncode})')
                    if case in REQUIRED_CALLS:
                        calls = [json.loads(line) for line in rpc.read_bytes()[offset:].splitlines()]
                        missing = REQUIRED_CALLS[case] - {c['name'] for c in calls if c['ok']}
                        if missing:
                            raise AssertionError(f'Missing successful requests: {missing}')
                    print('PASS', case, version, flush=True)
                except Exception:
                    failures.append(case)
                    traceback.print_exc()
                    for file in ('failed', 'host.log'):
                        if (folder / file).exists():
                            print((folder / file).read_text()[-2000:], flush=True)
                    if rpc.exists():
                        print(rpc.read_bytes()[offset:].decode()[-1800:], flush=True)
    if failures:
        raise SystemExit('Failed: ' + ', '.join(failures))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('cases', nargs='*', choices=CASES)
    main(parser.parse_args().cases or CASES)
