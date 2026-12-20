"""Exercise a disposable macOS VS Code with local sample documents.

Run python3 vscode-unimap/test/dailyHost.py after building the extension,
Webview and UniEngine packages. Requires Python Playwright. Add --crash
to also forcibly stop only this test process and verify draft recovery.
"""
import argparse
import contextlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time

from playwright.sync_api import expect, sync_playwright

if __package__:
    from .macWindowMonitor import observe
else:
    from macWindowMonitor import observe

BASE = Path(__file__).resolve().parent
EXT = BASE.parent
CODE = '/Applications/Visual Studio Code.app/Contents/MacOS/Code'
PROXY = 'http://127.0.0.1:1'
ERROR = r'(?:error|failed|denied|missing|not found)'
SECRET = r'(?:keychain|safe storage|secretstorage)'
CREDENTIAL_ERROR = re.compile(
    ERROR + '.{0,180}' + SECRET + '|' + SECRET + '.{0,180}' + ERROR, re.I
)


def log(*args):
    print(*args, flush=True)


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def isolated_env(home):
    env = {k: os.environ[k] for k in ('PATH', 'TMPDIR', 'LANG') if k in os.environ}
    env.update(HOME=str(home), CFFIXED_USER_HOME=str(home), SHELL='/bin/sh',
               UNI_STATE_DIR=str(home / 'state'))
    return env


@contextlib.contextmanager
def gateway(home):
    server = subprocess.Popen(
        ['node', str(BASE / 'dailyGateway.cjs'), str(home)],
        env=isolated_env(home), cwd=home, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
    )
    try:
        info = json.loads(server.stdout.readline())
        if not (re.fullmatch(r'http://127\.0\.0\.1:\d+', info['url'])
                and Path(info['umt']).resolve().is_relative_to(home.resolve())):
            raise RuntimeError('Expected a disposable loopback gateway')
        yield info
    finally:
        server.stdin.close()
        try:
            server.wait(timeout=8)
        except subprocess.TimeoutExpired:
            server.terminate()
            server.wait(timeout=4)
        if server.returncode:
            raise RuntimeError('Test gateway exited with an error')


class DailyHost:
    def __init__(self, home, info):
        self.home = home
        self.info = info
        self.abort = threading.Event()
        self.profile = home / 'profile'
        (self.profile / 'User').mkdir(parents=True)
        (home / 'extensions').mkdir()
        shutil.copyfile(BASE / 'dailyRunner.cjs', home / 'runner.cjs')
        settings = {
            'unimap.serverUrl': info['url'], 'unimap.unikeys.enabled': False,
            'extensions.autoUpdate': False, 'extensions.autoCheckUpdates': False,
            'update.mode': 'none', 'telemetry.telemetryLevel': 'off',
            'workbench.startupEditor': 'none', 'window.restoreWindows': 'none',
            'git.enabled': False, 'chat.disableAIFeatures': True,
            'workbench.enableExperiments': False, 'workbench.editor.enablePreview': False,
        }
        (self.profile / 'User/settings.json').write_text(json.dumps(settings))
        names = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta', 'Theta']
        for key, title in zip('ABCDEFGH', names):
            self.doc(key).parent.mkdir()
            self.doc(key).write_text(
                f'---\napp: Unimap\nid: example{key}\nname: {title}\nlayout: mind\ntheme: light\n---\n\n'
                f'mindmap\n  root(({title}))::id(root{key})\n    Branch{key}::id(child{key})\n'
            )

    @contextlib.contextmanager
    def launch(self, pw):
        n, alerts, _ = observe()
        if not n or alerts or self.abort.is_set():
            raise RuntimeError('System dialog or monitoring unavailable before test')
        env = isolated_env(self.home)
        env.update(UNI_SERVER_URL=self.info['url'], UNION_TEST_EXTENSION=str(EXT))
        args = [
            CODE, '--use-inmemory-secretstorage', '--use-mock-keychain',
            '--user-data-dir=' + str(self.profile), '--extensions-dir=' + str(self.home / 'extensions'),
            '--extensionDevelopmentPath=' + str(EXT),
            '--extensionTestsPath=' + str(self.home / 'runner.cjs'),
            '--disable-extensions', '--disable-telemetry', '--disable-updates',
            '--disable-background-networking', '--proxy-server=' + PROXY,
            '--skip-welcome', '--skip-release-notes', '--new-window',
            '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
        ]
        self.seq = 0
        self.killed = False
        markers = [self.home / 'ready', self.home / 'done', self.profile / 'DevToolsActivePort']
        for file in [*markers, *self.home.glob('cmd-*'), *self.home.glob('reply-*')]:
            file.unlink(missing_ok=True)
        stop = threading.Event()
        self.proc = subprocess.Popen(
            args, env=env, cwd=self.home, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        watch = threading.Thread(target=self.monitor, args=(self.proc, stop), daemon=True)
        watch.start()
        try:
            self.page = self.connect(pw, self.proc)
            yield
        finally:
            (self.home / 'done').touch()
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.proc.terminate()
                try:
                    self.proc.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    self.proc.kill()
                    self.proc.wait(timeout=4)
            time.sleep(.65)
            stop.set()
            watch.join(timeout=2)
            if self.abort.is_set() or watch.is_alive():
                raise RuntimeError('Stopped at system prompt or monitor failure')
            if self.proc.returncode != (-signal.SIGKILL if self.killed else 0):
                raise RuntimeError(f'Unexpected VS Code exit {self.proc.returncode}')
            errors = sum(
                bool(CREDENTIAL_ERROR.search(f.read_text(errors='ignore')))
                for f in (self.profile / 'logs').rglob('*.log')
            )
            log('test exit', self.proc.returncode, 'log files reporting credential errors', errors)
            if errors:
                raise RuntimeError('Credential errors detected in temporary profile')

    def wait(self, fn, seconds=5, label='condition'):
        start = time.monotonic()
        while time.monotonic() - start < seconds:
            if self.abort.is_set():
                raise RuntimeError('System dialog: test stopped')
            result = fn()
            if result:
                return result
            time.sleep(0.025)
        raise RuntimeError('Timed out: ' + label)

    def monitor(self, proc, stop):
        samples = 0
        while not stop.is_set():
            try:
                n, alerts, _ = observe(proc.pid)
                if not n or alerts:
                    log('STOP: dialog or missing metadata', len(alerts))
                    self.abort.set()
                    if proc.poll() is None:
                        proc.terminate()
                    break
                samples += 1
            except Exception as e:
                self.abort.set()
                if proc.poll() is None:
                    proc.terminate()
                log('monitor failed:', type(e).__name__)
                break
            stop.wait(0.15)
        log('window checks', samples, 'aborted', self.abort.is_set())

    def doc(self, key):
        return self.home / key / ('note.olook' if key == 'H' else 'note.um')

    def command(self, action):
        self.seq += 1
        result = self.home / ('reply-' + str(self.seq))
        (self.home / 'cmd').write_text(action)
        (self.home / 'cmd').rename(self.home / ('cmd-' + str(self.seq)))
        self.wait(result.exists, 12, action)
        data = json.loads(result.read_text())
        if 'error' in data:
            raise RuntimeError(str(data)[:220])
        log(action, data.get('tab'), data.get('uri'), 'dirty', data.get('dirty'))
        return data

    def connect(self, pw, proc):
        port = self.home / 'profile/DevToolsActivePort'
        self.wait(lambda: proc.poll() is not None or (port.exists() and (self.home / 'ready').exists()), 26, 'VS Code startup')
        if proc.poll() is not None:
            raise RuntimeError('VS Code exited during startup')
        lines = port.read_text().splitlines()
        if not lines[1].startswith('/devtools/browser/'):
            raise RuntimeError('Unexpected test debugging endpoint')
        log('Extension Host', (self.home / 'ready').read_text())
        browser = pw.chromium.connect_over_cdp('ws://127.0.0.1:' + str(int(lines[0])) + lines[1], timeout=10000)
        page = next((p for p in browser.contexts[0].pages if '/workbench' in p.url))
        page.set_default_timeout(3500)
        page.on('pageerror', lambda e: log('Page error', str(e)[:120]))
        return page

    def frame(self, selector, seconds=9):
        until = time.monotonic() + seconds
        while time.monotonic() < until and not self.abort.is_set():
            for f in self.page.frames:
                if not f.url.startswith('vscode-webview://'):
                    continue
                try:
                    if f.locator(selector).first.is_visible():
                        return f
                except Exception:
                    pass
            self.page.wait_for_timeout(100)
        raise RuntimeError('Missing frame ' + selector)

    def canvas(self, label):
        return self.frame('text="' + label + '"')

    def sidebar(self):
        return self.frame('#sidebar-root.um-view-toolbar')

    def edit(self, label, replacement, finish='Enter'):
        f = self.canvas(label)
        node = f.get_by_text(label, exact=True).first
        node.locator('..').locator(':scope > rect').first.dblclick()
        field = f.locator('.node-editor textarea')
        field.fill(replacement)
        expect(field).to_have_value(replacement)
        if finish:
            field.press(finish)
        return f

    def diagnostics(self):
        try:
            self.command('state')
            log('tabs', self.page.locator('.tab.active').all_text_contents()[:3])
            log('alerts', self.page.locator('.notifications-toasts .notification-list-item-message').all_text_contents()[:3])
            for f in self.page.frames:
                if f.url.startswith('vscode-webview://'):
                    try:
                        log('webview', f.locator('body').inner_text(timeout=350)[:100].replace('\n', ' '))
                    except Exception:
                        pass
        except Exception:
            pass

    def basic(self):
        self.command('A')
        self.canvas('Alpha')
        self.command('toolbar')
        bar = self.sidebar()
        log('Toolbar active')
        expect(bar.locator('.um-target-name')).to_contain_text('A/note.um', timeout=3500)
        self.command('B')
        self.canvas('Beta')
        expect(bar.locator('.um-target-name')).to_contain_text('B/note.um', timeout=3500)
        log('PASS same name different folders')
        self.command('focus')
        original = self.doc('A').read_bytes()
        self.edit('BranchB', 'AutoSaved')
        expect(bar.locator('.um-unsaved')).to_be_visible(timeout=1500)
        self.wait(lambda: 'AutoSaved' in self.doc('B').read_text(), 5, 'auto save B')
        expect(bar.locator('.um-unsaved')).to_have_count(0)
        require(original == self.doc('A').read_bytes(), 'Editing B changed A')
        log('PASS auto-save B, A unchanged')
        self.command('A')
        expect(bar.locator('.um-target-name')).to_contain_text('A/note.um', timeout=3500)
        self.edit('BranchA', 'SavedNow', None)
        t = time.monotonic()
        self.page.keyboard.press('Meta+s')
        self.wait(lambda: 'SavedNow' in self.doc('A').read_text(), 1.55, 'Cmd+S')
        log('PASS Cmd+S', round(time.monotonic() - t, 3), 's')
        require('SavedNow' not in self.doc('B').read_text(), 'Saving A changed B')
        bar.get_by_role('button', name='纯文本显示', exact=True).click()
        expect(bar.locator('.um-textmode-badge')).to_have_text('导图源码', timeout=5000)
        state = self.command('state')
        require(state['uri'] == 'A/note.um' and state['text'], 'Wrong file or stale text in native editor')
        require(self.command('editText')['dirty'], 'Text edit did not mark A dirty')
        bar.get_by_role('button', name='进入导图模式', exact=True).click()
        self.canvas('FromText')
        require('FromText' in self.doc('A').read_text(), 'Text edit missing after switching to map')
        log('PASS native text -> map roundtrip')

    def drafts(self):
        return list(self.profile.rglob('recovery-v1/*.json'))

    def clean(self):
        self.wait(lambda: not self.drafts(), 2, 'remove saved drafts')

    def early_close(self):
        self.command('C')
        f = self.edit('BranchC', 'DraftClose')
        t = time.monotonic()
        expect(f.get_by_text('DraftClose', exact=True).first).to_be_visible(timeout=700)
        self.command('state')
        self.command('close')
        log('close latency', round(time.monotonic() - t, 3), 's', 'saved to disk', 'DraftClose' in self.doc('C').read_text())
        self.command('C')
        f = self.canvas('Gamma')
        self.page.wait_for_timeout(400)
        expect(f.get_by_text('DraftClose', exact=True).first).to_be_visible()
        expect(f.get_by_test_id('file-notice')).to_contain_text('已恢复本机草稿')
        require('DraftClose' not in self.doc('C').read_text(), 'Reopening wrote the draft without confirmation')
        f.get_by_role('button', name='覆盖原文件', exact=True).click()
        f.get_by_role('button', name='确认', exact=True).click()
        self.wait(lambda: 'DraftClose' in self.doc('C').read_text(), 3, 'saved recovered draft')
        self.clean()
        self.command('close')
        self.command('C')
        expect(self.canvas('DraftClose').get_by_test_id('file-notice')).to_have_count(0)
        log('PASS immediate close, recovered, confirmed write and cleanup')

    def types(self):
        def stored_value():
            config = json.loads(Path(self.info['umt']).read_text())
            return config['types'][0]['slots'][0]['valueType']

        self.command('types')
        f = self.frame('#btn-save')
        fields = f.locator('[data-slot-field="valueType"]')
        values = fields.evaluate_all('(fields)=>fields.map(f=>f.value)')
        log('Initial types', values)
        require(values == ['text', 'integer', 'number', 'boolean', 'date', 'null'], 'Missing or reordered primitive types')
        fields.first.select_option('integer')
        self.page.wait_for_timeout(150)
        self.command('close')
        self.command('types')
        f = self.frame('#btn-save')
        fields = f.locator('[data-slot-field="valueType"]')
        expect(f.locator('#nte-status')).to_contain_text('已恢复本地草稿')
        expect(fields.first).to_have_value('integer')
        require(stored_value() == 'text', 'Unconfirmed draft altered the .umt file')
        log('PASS reopened local type draft, original unchanged')
        f.locator('#btn-refresh').click()
        f.locator('#btn-keep-draft').click()
        expect(fields.first).to_have_value('integer')
        log('PASS manual refresh keeps draft')
        self.page.keyboard.press('Meta+s')

        self.wait(lambda: stored_value() == 'integer', 2, 'Cmd+S type')
        log('PASS Cmd+S type')
        expect(f.locator('#nte-status')).to_have_attribute('data-level', 'ok')
        self.command('close')
        self.command('types')
        f = self.frame('#btn-save')
        expect(f.locator('[data-slot-field="valueType"]').first).to_have_value('integer')
        self.clean()
        log('PASS typed slot persisted on disk and reopened')
        self.command('close')

    def failure(self):
        self.command('E')
        self.canvas('Epsilon')
        self.doc('E').chmod(0o400)
        try:
            f = self.edit('BranchE', 'TryAgain', 'Meta+s')
            retry = f.get_by_role('button', name='重试保存')
            expect(retry).to_be_visible(timeout=3000)
            require('TryAgain' not in self.doc('E').read_text(), 'Write to a read-only file succeeded')
            require(self.command('text').get('tab') == 'unimap.editor', 'Failed save did not block mode switch')
            expect(f.get_by_text('TryAgain', exact=True).first).to_be_visible()
        finally:
            self.doc('E').chmod(0o600)
        retry.click()
        self.wait(lambda: 'TryAgain' in self.doc('E').read_text(), 4, 'retry')
        expect(f.get_by_test_id('file-notice')).to_have_count(0)
        log('PASS read-only write blocked, switch blocked, retry saved')

    def collision(self):
        self.command('F')
        self.canvas('Zeta')
        f = self.edit('BranchF', 'KeepCopy')
        self.command('otherSave')
        copy = f.get_by_role('button', name='另存副本并重载')
        expect(copy).to_be_visible(timeout=3000)
        expect(f.get_by_text('KeepCopy', exact=True).first).to_be_visible()
        require('OtherVersion' in self.doc('F').read_text(), 'Other edit missing from disk')
        copy.click()
        expect(f.get_by_text('OtherVersion', exact=True).first).to_be_visible()
        files = list(self.doc('F').parent.glob('note.conflict-*.um'))
        require(len(files) == 1 and 'KeepCopy' in files[0].read_text() and ('KeepCopy' not in self.doc('F').read_text()), 'Conflict copy is missing or overwrote the original')
        log('PASS external save while dirty, copy + reload')

    def controls(self):
        self.command('G')
        self.edit('BranchG', 'StableSave', 'Meta+s')
        self.wait(lambda: 'StableSave' in self.doc('G').read_text(), 1.5, 'stable save')
        self.command('close')
        self.command('G')
        self.canvas('StableSave')
        log('PASS saved and reopened')
        self.command('B')
        self.canvas('Beta')
        self.command('shelf')
        bar = self.frame('#sidebar-root.um-view-shelf')
        expect(bar.locator('.um-target-name')).to_contain_text('B/note.um', timeout=3500)
        self.command('G')
        expect(bar.locator('.um-target-name')).to_contain_text('G/note.um', timeout=3500)
        log('PASS bottom shelf tracks B -> G')

    def cancel(self):
        self.command('H')
        f = self.edit('BranchH', 'NotCommitted', None)
        self.page.wait_for_timeout(220)
        require(any(('NotCommitted' in file.read_text() for file in self.drafts())), 'Live input was not backed up')
        self.page.keyboard.press('Escape')
        expect(f.get_by_text('BranchH', exact=True).first).to_be_visible()
        self.clean()
        log('PASS captured live text, Esc removed draft')

    def vault(self):
        original = Path(self.info['vault']) / 'UniMap/temporary.um'
        self.command('vault')
        self.edit('InVault', 'VaultDraft')
        self.wait(lambda: any('VaultDraft' in f.read_text() for f in self.drafts()), 1, 'Vault draft')
        self.command('close')
        self.command('vault')
        f = self.canvas('VaultDraft')
        expect(f.get_by_test_id('file-notice')).to_contain_text('已恢复本机草稿')
        require('VaultDraft' not in original.read_text(), 'Vault source changed before confirmation')
        f.get_by_role('button', name='覆盖原文件', exact=True).click()
        f.get_by_role('button', name='确认', exact=True).click()
        self.wait(lambda: 'VaultDraft' in original.read_text(), 5, 'Vault save')
        self.clean()
        log('PASS temporary Vault, local recovery and explicit save')

    def crash_draft(self):
        proc = self.proc
        self.command('D')
        f = self.edit('BranchD', 'DraftCrash')
        t = time.monotonic()
        expect(f.get_by_text('DraftCrash', exact=True).first).to_be_visible(timeout=650)
        self.command('H')
        active = self.edit('BranchH', 'TypingAtExit', None)
        self.page.wait_for_timeout(220)
        expect(active.locator('.node-editor textarea')).to_have_value('TypingAtExit')
        require('TypingAtExit' not in self.doc('H').read_text(), 'Typing test saved too soon')
        require('DraftCrash' not in self.doc('D').read_text(), 'Crash test ran too late, draft already saved')
        require(proc.poll() is None and not self.abort.is_set(), 'Test instance unavailable')
        require(any(('DraftCrash' in file.read_text() for file in self.drafts())), 'No on-disk recovery draft before termination')
        require(any('TypingAtExit' in file.read_text() for file in self.drafts()), 'Missing live text snapshot')
        proc.kill()
        self.killed = True
        proc.wait(timeout=5)
        log('terminated isolated instance', round(time.monotonic() - t, 3), 's after edit')

    def restore(self):
        self.command('G')
        self.canvas('StableSave')
        log('PASS previously saved control after termination')
        self.command('H')
        typed = self.canvas('TypingAtExit')
        expect(typed.get_by_test_id('file-notice')).to_contain_text('已恢复本机草稿')
        typed.get_by_role('button', name='放弃草稿并重载').click()
        typed.get_by_role('button', name='确认', exact=True).click()
        expect(typed.get_by_text('BranchH', exact=True).first).to_be_visible()
        require('TypingAtExit' not in self.doc('H').read_text(), 'Discarded text reached source')
        log('PASS uncommitted .olook input recovered after crash and discarded')
        self.command('D')
        f = self.canvas('Delta')
        self.page.wait_for_timeout(400)
        expect(f.get_by_text('DraftCrash', exact=True).first).to_be_visible()
        expect(f.get_by_test_id('file-notice')).to_contain_text('已恢复本机草稿')
        self.page.wait_for_timeout(2250)
        require('DraftCrash' not in self.doc('D').read_text(), 'Recovered draft overwrote the original')
        f.get_by_role('button', name='另存副本并重载').click()
        expect(f.get_by_text('BranchD', exact=True).first).to_be_visible()
        require('DraftCrash' in next(self.doc('D').parent.glob('note.conflict-*.um')).read_text(), 'Recovered value missing from conflict copy')
        self.clean()
        require('DraftCrash' not in self.doc('D').read_text(), 'Saving a copy modified the original')
        expect(f.get_by_test_id('file-notice')).to_have_count(0)
        log('PASS forced exit, recovered after restart, original unchanged, copy and cleanup')

    def run(self, pw, crash):
        checks = (
            self.basic, self.early_close, self.types, self.failure,
            self.collision, self.controls, self.cancel, self.vault,
        )
        with self.launch(pw):
            for check in checks:
                log('Running', check.__name__)
                try:
                    check()
                except Exception:
                    if not self.abort.is_set():
                        self.diagnostics()
                    raise
            if crash:
                self.crash_draft()
        if crash:
            with self.launch(pw):
                self.restore()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--crash', action='store_true',
                        help='Also kill the disposable test instance and check recovery after restart')
    options = parser.parse_args()
    if sys.platform != 'darwin':
        parser.error('This test requires macOS')
    with tempfile.TemporaryDirectory(prefix='union-daily-') as directory:
        home = Path(directory)
        with gateway(home) as info, sync_playwright() as pw:
            DailyHost(home, info).run(pw, options.crash)
    log('PASS VS Code daily editing', 'including forced-exit recovery' if options.crash else '')


if __name__ == '__main__':
    main()
