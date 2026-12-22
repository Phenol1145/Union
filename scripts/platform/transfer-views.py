"""Two unprivileged, independently built guests. Only IDs and selected text cross this pipe."""
from pathlib import Path
import json
import shutil
import subprocess
import sys
import tempfile
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[2]


def build(name):
    with tempfile.TemporaryDirectory(prefix='union-guest-') as tmp:
        view = Path(tmp) / name
        shutil.copytree(root / 'examples' / name, view, ignore=shutil.ignore_patterns('dist', 'node_modules'))
        subprocess.run(['node', 'build.mjs'], cwd=view, check=True, stdout=sys.stderr)
        return [(view / 'dist/manifest.json').read_text(), (view / 'dist/view.js').read_text()]


bundles = {'picker': build('unistorage-cell-picker'), 'editor': build('unimap-node-editor')}
origin = 'https://workbench.test/'
files = {origin + p.name: p.read_text() for p in (root / 'packages/view-sdk/dist').glob('*.js')}
blocked = []


def serve(route):
    url = route.request.url
    if url == origin:
        route.fulfill(content_type='text/html', body='<main></main>')
    elif url in files:
        route.fulfill(content_type='text/javascript', body=files[url])
    else:
        blocked.append(url)
        route.abort()


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True, chromium_sandbox=True, args=['--use-mock-keychain'])
    page = browser.new_page(service_workers='block')
    page.set_default_timeout(6000)
    page.route('**/*', serve)
    page.goto(origin)
    frame = page.frame_locator('iframe')
    for line in sys.stdin:
        request = json.loads(line)
        if request.get('dispose'):
            page.evaluate('demo.dispose()')
            assert page.locator('iframe').count() == 0
            assert page.evaluate('changes') == expected
            assert not blocked
            print('true', flush=True)
            continue
        kind, item, label = request['kind'], request['id'], request['label']
        changes = ['selection.emit'] + (['edit.emit'] if kind == 'editor' else [])
        page.evaluate("""async ([json, source, allow, id, label]) => {
          const { ViewHost } = await import('/index.js')
          window.host ??= new ViewHost()
          window.changes = []
          const manifest = JSON.parse(json)
          window.demo = await host.mount(document.querySelector('main'), {
            source, manifest, approval:{...manifest, allow}, input:{title:'Selection', items:[{id, label}]},
            onSelection:value=>changes.push(value), onEdit:value=>changes.push(value)
          })
        }""", [*bundles[kind], changes, item, label])
        if kind == 'picker':
            frame.get_by_role('searchbox').fill(label)
        frame.locator('button[data-id]').click()
        expected = [{'id': item}]
        if kind == 'editor':
            field = frame.get_by_label('节点正文', exact=True)
            assert field.input_value() == label
            if 'text' in request:
                field.fill(request['text'])
                field.dispatch_event('input')
                expected.append({'id': item, 'text': request['text']})
        page.wait_for_function('n => changes.length >= n', arg=len(expected))
        assert page.evaluate('changes') == expected
        print(json.dumps(page.evaluate('changes.at(-1)')), flush=True)
    browser.close()
