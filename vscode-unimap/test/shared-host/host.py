"""macOS only. After building the packages and both extensions, run with Python Playwright.

    python3 -I vscode-unimap/test/shared-host/host.py

VSCODE_EXECUTABLE may point to another local Code executable. Only the new test
profile's loopback DevTools endpoint is used. No OS input or screenshots.
"""
import ctypes as c
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import contextmanager
from pathlib import Path

BASE = Path(__file__).resolve().parent
ROOT = BASE.parents[2]
CODE = Path(os.environ.get('VSCODE_EXECUTABLE', '/Applications/Visual Studio Code.app/Contents/MacOS/Code'))
EXTENSIONS = [ROOT / ('vscode-' + name) for name in ('unimap', 'unidit')]


def window_guard():
    # Inspect only owner names. Fail closed if metadata disappears or a dialog is visible.
    cf = c.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    cg = c.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
    ptr = c.c_void_p

    def bind(lib, name, result, *args):
        func = getattr(lib, name)
        func.restype, func.argtypes = result, args
        return func

    visible = bind(cg, 'CGWindowListCopyWindowInfo', ptr, c.c_uint32, c.c_uint32)
    count = bind(cf, 'CFArrayGetCount', c.c_long, ptr)
    at = bind(cf, 'CFArrayGetValueAtIndex', ptr, ptr, c.c_long)
    lookup = bind(cf, 'CFDictionaryGetValue', ptr, ptr, ptr)
    read = bind(cf, 'CFStringGetCString', c.c_bool, ptr, ptr, c.c_long, c.c_uint32)
    release = bind(cf, 'CFRelease', None, ptr)
    owner = ptr.in_dll(cg, 'kCGWindowOwnerName')
    dialog = re.compile(r'securityagent|securityui|authenticationagent|authhost|keychain|coreauth|'
                        r'authorizationhost|securitydialog|钥匙串|认证助理|安全代理|UserNotificationCenter|'
                        r'CoreServicesUIAgent', re.I)

    def clear():
        windows = visible(1 | 16, 0)
        if not windows:
            return False
        try:
            seen = 0
            buf = c.create_string_buffer(1024)
            for i in range(count(windows)):
                name = lookup(at(windows, i), owner)
                if name and read(name, buf, len(buf), 0x08000100):
                    seen += 1
                    if dialog.search(buf.value.decode('utf8')):
                        return False
            return seen > 0
        finally:
            release(windows)

    return clear


def wait(proc, check, stage, timeout=10):
    deadline = time.monotonic() + timeout
    while proc.poll() is None and time.monotonic() < deadline:
        result = check()
        if result:
            return result
        time.sleep(.05)
    raise RuntimeError(f'{stage} failed (exit {proc.poll()})')


@contextmanager
def child(args, home, env, **kwargs):
    with subprocess.Popen(args, cwd=home, env=env, stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL, **kwargs) as proc:
        try:
            yield proc
        finally:
            if proc.stdin:
                proc.stdin.close()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()


@contextmanager
def desktop(home, env, session, clear, pw):
    session.mkdir()
    profile = home / 'profile'
    port_file = profile / 'DevToolsActivePort'
    port_file.unlink(missing_ok=True)
    args = [str(CODE), '--use-inmemory-secretstorage', '--use-mock-keychain', '--new-window',
            '--user-data-dir=' + str(profile), '--extensions-dir=' + str(home / 'extensions'),
            *['--extensionDevelopmentPath=' + str(ext) for ext in EXTENSIONS],
            '--extensionTestsPath=' + str(BASE / 'runner.cjs'), '--disable-extensions',
            '--disable-telemetry', '--disable-updates', '--disable-background-networking',
            '--proxy-server=http://127.0.0.1:1', '--skip-welcome', '--skip-release-notes',
            '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0']
    stop, aborted = threading.Event(), threading.Event()

    def monitor():
        try:
            while clear():
                if stop.wait(.15):
                    return
        except Exception:
            pass
        aborted.set()
        proc.terminate()

    if not clear():
        raise RuntimeError('System dialog or missing window metadata before launch')
    with child(args, home, dict(env, UNION_TEST_SESSION=str(session)), stdin=subprocess.DEVNULL) as proc:
        watch = threading.Thread(target=monitor, daemon=True)
        watch.start()
        try:
            ready = session / 'ready'
            wait(proc, lambda: ready.exists() and port_file.exists(), 'Extension host startup', 35)
            port, endpoint = port_file.read_text().splitlines()
            assert re.fullmatch(r'/devtools/browser/[a-f0-9-]+', endpoint)
            browser = pw.chromium.connect_over_cdp(f'ws://127.0.0.1:{int(port)}{endpoint}', timeout=10000)
            page = next(p for p in browser.contexts[0].pages if '/workbench' in p.url)
            page.set_default_timeout(6000)
            seq = 0

            def show(command, expected):
                nonlocal seq
                seq += 1
                staged = session / 'request'
                staged.write_text(command)
                staged.rename(session / f'command-{seq}')
                wait(proc, (session / f'opened-{seq}').exists, command)
                for _ in range(100):
                    for frame in page.frames:
                        if frame.url.startswith('vscode-webview://') and frame.locator('#name').is_visible():
                            expect(frame.locator('#name')).to_have_value(expected)
                            return frame
                    page.wait_for_timeout(100)
                raise RuntimeError('Missing shared editor frame')

            print('VS Code', ready.read_text(), flush=True)
            yield proc, show
        finally:
            (session / 'done').touch()
            try:
                proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=3)
            stop.set()
            watch.join(timeout=2)
            if watch.is_alive() or aborted.is_set() or not clear():
                raise RuntimeError('Stopped for system dialog or missing window metadata')


def exercise(home, env, server, pw):
    clear = window_guard()
    profile = home / 'profile'
    vault = home / 'vault'
    seq = 0

    def inspect(command='inspect'):
        nonlocal seq
        if command:
            seq += 1
            server.stdin.write((command + '\n').encode())
            server.stdin.flush()
        result = home / f'state-{seq}'
        wait(server, result.exists, 'Gateway ' + command)
        return json.loads(result.read_text())

    def drafts():
        return [json.loads(p.read_text())['entry']['name'] for p in profile.rglob('type-drafts-v1/*/*.json')]

    def projected():
        data = json.loads((vault / 'UniMap/node-types.umt').read_text())
        return next(row for row in data['types'] if row['id'] == 'alpha')

    port = inspect('')['port']
    assert 0 < port < 65536
    url = f'http://127.0.0.1:{port}'
    env.update(UNI_SERVER_URL=url, UNION_TEST_ROOT=str(ROOT))
    (profile / 'User').mkdir(parents=True)
    (home / 'extensions').mkdir()
    (profile / 'User/settings.json').write_text(json.dumps({
        'unimap.serverUrl': url, 'unidit.serverUrl': url, 'unimap.unikeys.enabled': False,
        'extensions.autoUpdate': False, 'extensions.autoCheckUpdates': False, 'update.mode': 'none',
        'telemetry.telemetryLevel': 'off', 'window.restoreWindows': 'none', 'git.enabled': False,
        'workbench.enableExperiments': False, 'workbench.startupEditor': 'none', 'chat.disableAIFeatures': True,
    }))
    barrier = vault / '.unimap/type-editor-backups'
    barrier.write_text('synthetic projection failure')
    with desktop(home, env, home / 'first', clear, pw) as (proc, show):
        frame = show('map', 'Alpha')
        frame.fill('#name', 'Renamed')
        wait(proc, lambda: drafts() == ['Renamed'], 'Local draft')
        show('dit', 'Renamed')
        show('beta', 'Beta')
        frame = show('map', 'Renamed')
        # A text field cannot use the authorized torsion. Use a new field for the reference.
        frame.locator('[data-slot="0"]').get_by_text('查找类型或实例').click()
        frame.fill('#candidate-search', 'Example observation')
        expect(frame.locator('#candidates')).to_contain_text('没有匹配')
        frame.click('#close-search')
        frame.click('#add-slot')
        field = frame.locator('[data-slot="1"]')
        field.locator('[name=role]').fill('sorry')
        expect(field.get_by_role('alert')).to_contain_text('保留')
        expect(frame.locator('#save')).to_be_disabled()
        field.locator('[name=role]').fill('measurement')
        expect(field.locator('[role=alert]')).to_be_empty()
        expect(frame.locator('#save')).to_be_enabled()
        field.locator('[name=targetType]').select_option('Torsion')
        field.get_by_text('查找类型或实例').click()
        frame.fill('#candidate-search', 'Example observation')
        candidate = frame.locator('#candidates button')
        expect(candidate).to_have_count(1)
        expect(candidate).to_contain_text('已授权的 Torsion @1')
        expect(candidate).to_contain_text('-4500')
        candidate.click()
        expect(field.locator('[name=instanceId]')).to_have_value('M1@1')
        expect(frame.locator('#save')).to_be_enabled()
        print('PASS field diagnostic, compatible instance search, reason, preview and reference', flush=True)
        frame.select_option('#component', 'builtin.report@1')
        frame.click('#extract')
        expect(frame.locator('#template-source option')).to_have_count(2)
        frame.select_option('#template-source', 'M1@1')
        expect(frame.locator('#preview')).to_contain_text('atom')
        expect(frame.locator('#preview')).to_contain_text('M1@1')
        frame.click('#cancel-template')
        expect(frame.locator('[data-slot]')).to_have_count(2)
        frame.click('#extract')
        frame.select_option('#template-source', 'M1@1')
        frame.click('#confirm-template')
        assert inspect()['writes'] == []
        frame.click('#save')
        expect(frame.locator('#retry')).to_be_visible()
        pending = inspect()
        assert pending['pending'] == ['alpha'] and pending['writes'] == ['pending']
        assert projected()['name'] == 'Alpha' and drafts() == ['Renamed']
        barrier.rename(home / 'barrier-used')
        frame.click('#retry')
        wait(proc, lambda: not drafts(), 'Projection repair')
        saved = inspect('off')
        assert saved['revision'] == pending['revision'] and saved['pending'] == []
        assert projected()['badgeColor'] == '#abcd12' and projected()['edgeStyle'] == 'dashed'
        assert saved['alpha']['slots'][0]['ankiField'] == 'Front'
        assert saved['alpha']['component']['id'] == 'builtin.report'
        reference = {'kind': 'ref', 'instanceId': 'M1@1'}
        assert saved['alpha']['slots'][1]['input'] == reference
        assert saved['alpha']['template']['fields'][1]['input'] == reference
        assert any(field['role'] == 'atom' for field in saved['alpha']['template']['fields'])
        print('PASS shared tab, type switch, template, pending write and same-revision repair', flush=True)
        frame.fill('#name', 'Recovered')
        wait(proc, lambda: drafts() == ['Recovered'], 'Draft before blocked save')
        frame.click('#save')
        expect(frame.locator('#status.error')).to_contain_text('新入口已关闭')
        blocked = inspect()
        assert blocked['writes'] == ['pending', 'saved', 'denied']
        assert blocked['revision'] == saved['revision'] and blocked['alpha'] == saved['alpha']
        assert projected()['name'] == 'Renamed' and drafts() == ['Recovered']
        show('dit', 'Recovered')
        print('PASS disabled editor, read still available, draft retained', flush=True)
        proc.kill()
        proc.wait(timeout=5)
    with desktop(home, env, home / 'second', clear, pw) as (proc, show):
        frame = show('dit', 'Renamed')
        frame.click('#recover')
        expect(frame.locator('#name')).to_have_value('Recovered')
        assert inspect('on')['revision'] == saved['revision']
        frame.click('#save')
        wait(proc, lambda: not drafts(), 'Recovered save')
        final = inspect()
        assert final['writes'] == [*blocked['writes'], 'saved'] and not final['pending']
        assert final['revision'] != saved['revision'] and final['alpha']['name'] == projected()['name'] == 'Recovered'
        assert projected()['slots'][1]['input'] == reference
        assert json.loads((vault / 'UniDit/types/alpha.ud').read_text())['name'] == 'Recovered'
    assert proc.returncode == 0


if __name__ == '__main__':
    if sys.platform != 'darwin' or not __debug__ or not CODE.is_file():
        sys.exit('Requires macOS, Python assertions and a local VS Code executable')
    for extension in EXTENSIONS:
        assert (extension / json.loads((extension / 'package.json').read_text())['main']).is_file()
    node = Path(shutil.which('node')).resolve()
    with tempfile.TemporaryDirectory(dir='/private/tmp', prefix='union-shared-host-') as folder:
        home = Path(folder).resolve()
        os.environ.clear()
        os.environ.update(HOME=str(home), TMPDIR=str(home), CFFIXED_USER_HOME=str(home), SHELL='/bin/sh',
                          PATH=f'{node.parent}:/usr/bin:/bin:/usr/sbin:/sbin', LANG='en_US.UTF-8')
        from playwright.sync_api import expect, sync_playwright
        env = dict(os.environ, UNI_STATE_DIR=str(home / 'state'), UNION_GATEWAY_TOKEN=secrets.token_hex(24))
        with child([node, BASE / 'fixture.mjs'], home, env, stdin=subprocess.PIPE) as server, sync_playwright() as pw:
            exercise(home, env, server, pw)
        print('PASS forced restart, explicit recovery, re-enable, projection and draft cleanup')
