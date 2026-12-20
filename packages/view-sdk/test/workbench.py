"""Test Union Desktop or the web build with local assets and no external requests."""
import argparse
import json
import shutil
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright

repo = Path(__file__).resolve().parents[3]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--web', action='store_true', help='Test the root Vite build instead of Union Desktop')
web = parser.parse_args().web
dist = repo / ('dist' if web else 'apps/unimap-desktop/dist')
origin = 'https://web.test/' if web else 'https://desktop.test/'
if not (dist / 'index.html').is_file():
    raise RuntimeError(f'Build {dist} before running this test')
assets = {origin + path.relative_to(dist).as_posix(): path for path in dist.rglob('*') if path.is_file()}
assets[origin] = dist / 'index.html'


def serve(route):
    asset = assets.get(route.request.url)
    if asset:
        route.fulfill(path=asset)
    else:
        route.abort()


with TemporaryDirectory(prefix='union-desktop-') as tmp, sync_playwright() as playwright:
    view = Path(tmp) / 'hello'
    shutil.copytree(repo / 'examples/hello-view', view, ignore=shutil.ignore_patterns('dist', 'node_modules'))
    script = view / 'src/view.js'
    source = script.read_text()
    browser = playwright.chromium.launch(headless=True, chromium_sandbox=True)
    # A fresh context has no service workers. Playwright's service_workers='block'
    # init script probes navigator.serviceWorker inside opaque sandbox frames.
    page = browser.new_page()
    page.context.route('**/*', serve)
    errors = []
    page.on('pageerror', lambda error: errors.append(error.message))
    page.goto(origin)
    page.set_default_timeout(5000)

    def element(name):
        return page.get_by_test_id('union-views-' + name)

    def upload():
        element('files').set_input_files([view / 'dist/manifest.json', view / 'dist/view.js'])

    def build(content):
        script.write_text(content)
        subprocess.run(['node', 'build.mjs'], cwd=view, check=True)

    def count(n):
        expect(element('state')).to_have_attribute('data-subscribers', str(n))

    element('open').click()
    expect(element('builtin')).to_be_visible()
    element('builtin').get_by_role('button', name='一目导图').click()
    expect(element('preview')).to_contain_text('一目导图')
    expect(element('host')).to_contain_text('浏览器中无法在 VS Code 定位源文件')
    count(0)
    for version in ['1.0.0', '1.0.1']:
        manifest = json.loads((view / 'manifest.json').read_text())
        manifest['version'] = version
        (view / 'manifest.json').write_text(json.dumps(manifest))
        build(source.replace('筛选标题', '筛选 ' + version))
        upload()
        expect(element('approve')).to_be_visible()
        expect(page.locator('iframe')).to_have_count(0)
        element('approve').click()
        count(1)
        expect(page.locator('iframe')).to_have_count(1)
        frame = page.frame_locator('iframe')
        frame.get_by_role('searchbox', name='筛选 ' + version).fill('研究')
        expect(frame.get_by_role('button')).to_have_count(1)
        frame.get_by_role('button', name='研究笔记').click()
        expect(element('preview')).to_contain_text('研究笔记')
        expect(element('preview')).to_contain_text('文献')
        if version == '1.0.0':
            # Revoke while the host still awaits its asynchronous digest.
            element('unload').evaluate('''button => {
                const panel = button.closest('section')
                const task = [...panel.querySelectorAll('button')].find(b => b.textContent.includes('计算正文摘要'))
                task.click()
                button.click()
            }''')
            expect(element('preview')).to_contain_text('SHA-256')
        else:
            expect(frame.locator('output')).to_have_text('后台任务已完成')
            element('unload').click()
        count(0)
        expect(page.locator('iframe')).to_have_count(0)
        expect(element('builtin')).to_be_visible()

    (view / 'dist/view.js').write_text(source + '\n')
    upload()
    expect(element('error')).to_contain_text('摘要')
    expect(element('approve')).to_have_count(0)
    expect(element('builtin')).to_be_visible()
    build('window.mountUnionView = () => { throw new Error("private") }')
    upload()
    element('approve').click()
    expect(element('error')).to_contain_text('加载失败')
    expect(element('error')).not_to_contain_text('private')
    expect(element('builtin')).to_be_visible()
    count(0)
    element('builtin').get_by_role('button', name='一目导图').click()
    expect(element('preview')).to_contain_text('拆成分支')
    build(source)
    upload()
    element('approve').click()
    count(1)
    element('open').click()
    expect(page.locator('iframe')).to_have_count(0)
    element('open').click()
    count(0)
    expect(element('builtin')).to_be_visible()
    assert not errors, errors
    print('Chromium', browser.version, origin, 'PASS: built-in search, approval, two builds, selection, preview, '
          'background work, subscription cleanup, corrupt files, failed mount, panel teardown')
    browser.close()
