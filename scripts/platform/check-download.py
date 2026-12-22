"""Smoke test the actual macOS download with an empty state directory, PATH and blocked external browser traffic."""
from pathlib import Path
import hashlib
import json
import subprocess
import sys
import tempfile
from playwright.sync_api import sync_playwright


def check(folder, home):
    cli = str(folder / 'unigateway')
    env = dict(HOME=str(home), TMPDIR=str(home), PATH=str(home / 'empty'),
               UNI_CONSOLE_STATE_DIR=str(home / 'management'))
    listing = (folder / 'SHA256SUMS').read_text().splitlines()
    for item in listing:
        digest, name = item.split('  ', 1)
        assert hashlib.sha256((folder / name).read_bytes()).hexdigest() == digest
    assert len(listing) + 1 == len([p for p in folder.rglob('*') if p.is_file()])
    assert (folder / 'README.md').is_file() and (folder / 'UniGateway.command').stat().st_mode & 0o111
    assert not list(folder.rglob('*.pem'))

    def run(*args):
        return json.loads(subprocess.check_output([cli, *args], env=env, cwd=home, timeout=30))

    errors = []
    child = subprocess.Popen([cli, 'serve'], env=env, cwd=home, stdout=subprocess.PIPE)
    try:
        launch = json.loads(child.stdout.readline())['url']
        initial = run('status')
        assert not initial['installed']
        assert len(initial['catalog']) == 4
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, chromium_sandbox=True, args=['--use-mock-keychain'])
            page = browser.new_page(viewport={'width': 1320, 'height': 1050}, service_workers='block')
            page.set_default_timeout(12000)
            page.on('pageerror', lambda error: errors.append(str(error)))
            origin = launch.split('/#')[0] + '/'
            page.route('**/*', lambda route: route.continue_() if route.request.url.startswith(origin) else route.abort())
            page.goto(launch)

            def click(label):
                page.get_by_role('button', name=label, exact=True).first.click()

            def snapshot(name):
                if len(sys.argv) > 2:
                    page.screenshot(path=str(Path(sys.argv[2]) / name))

            page.get_by_text('科研计算', exact=True).click()
            page.get_by_text('UniStorage 选区面板', exact=True).click()
            snapshot('install.png')
            click('查看安装计划')
            page.locator('dialog').get_by_text('unistorage.cell-picker', exact=True).wait_for()
            click('确认安装并启动')
            page.get_by_text('部分能力不可用', exact=True).first.wait_for()
            click('服务与健康')
            page.get_by_text('运行中', exact=True).first.wait_for()
            current = run('status')
            assert [v['status'] for v in current['engines']] == ['degraded', 'ready']
            assert not current['engines'][0]['capabilities']['lean']['available']
            assert current['engines'][1]['capabilities']['executor']['available']
            assert len(current['installed']) == 3
            assert not current['grants']
            assert '2.0.0' in page.locator('main').inner_text()
            snapshot('health.png')
            click('软件包')
            page.get_by_role('row').filter(has_text='UniMap 节点编辑器').get_by_role('button',name='查看计划').click()
            click('确认安装')
            page.get_by_role('row').filter(has_text='UniMap 节点编辑器').get_by_role('button',name='卸载').wait_for()
            assert len(run('status')['installed']) == 4
            click('日志')
            with page.expect_download() as download:
                click('导出日志')
            assert json.loads(Path(download.value.path()).read_text()) == run('logs')
            assert not errors
            browser.close()
    finally:
        child.terminate()
        child.wait(timeout=15)
    assert not (home / '.vscode').exists()
    assert not (home / 'management/console.json').exists()
    print('Download verified including checksums, GUI, CLI, signed engine and frontend installation, and optional Lean status')


with tempfile.TemporaryDirectory(prefix='union-download-') as tmp:
    folder = Path(tmp) / 'unpacked'
    subprocess.run(['/usr/bin/unzip', '-q', sys.argv[1], '-d', str(folder)], check=True)
    [gateway] = folder.iterdir()
    check(gateway, Path(tmp))
