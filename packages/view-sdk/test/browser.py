"""Exercise an out-of-tree view build in an ephemeral Chromium context, with no server."""
from pathlib import Path
import shutil
import subprocess
import tempfile
from playwright.sync_api import sync_playwright

sdk = Path(__file__).resolve().parents[1]
example = sdk.parents[1] / 'examples' / 'hello-view'

with tempfile.TemporaryDirectory(prefix='union-sdk-') as tmp:
    view = Path(tmp) / 'hello-view'
    shutil.copytree(example, view, ignore=shutil.ignore_patterns('dist', 'node_modules'))
    subprocess.run(['node', 'build.mjs'], cwd=view, check=True)
    source = (view / 'dist/view.js').read_text()
    manifest = (view / 'dist/manifest.json').read_text()

with tempfile.TemporaryDirectory(prefix='union-block-') as tmp:
    guest = Path(tmp) / 'block-view'
    shutil.copytree(example.parent / 'block-view', guest, ignore=shutil.ignore_patterns('dist', 'node_modules'))
    subprocess.run(['node', 'build.mjs'], cwd=guest, check=True)
    block_source = (guest / 'dist/view.js').read_text()
    block_manifest = (guest / 'dist/manifest.json').read_text()
    # Use the workspace's esbuild to package only the test host.
    entry = sdk / 'test/block-browser.mjs'
    host_bundle = subprocess.check_output([
        str(sdk.parents[1] / 'node_modules/.bin/esbuild'), str(entry),
        '--bundle', '--format=esm', '--platform=browser', '--minify',
    ], text=True)

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True, chromium_sandbox=True)
    page = browser.new_page(service_workers='block')
    origin = 'https://workbench.test/'
    files = {origin + p.name: p.read_text() for p in (sdk / 'dist').glob('*.js')}
    files[origin + 'blocks-browser.js'] = host_bundle
    requests = []

    def serve(route):
        url = route.request.url
        if url == origin:
            route.fulfill(content_type='text/html', body='<main></main>')
        elif url in files:
            route.fulfill(content_type='text/javascript', body=files[url])
        else:
            requests.append(url)
            route.abort()

    page.route('**/*', serve)
    page.goto(origin)
    try:
        checks = page.evaluate((sdk / 'test/browser.mjs').read_text(), [manifest, source])
        page.evaluate("""async ([json, source]) => {
          const {ViewHost} = await import('/index.js')
          const manifest = JSON.parse(json)
          window.selected = []
          window.demo = await new ViewHost().mount(document.querySelector('main'), {
            source, manifest,
            approval: {id: manifest.id, version: manifest.version, sha256: manifest.sha256,
              allow: ['selection.emit', 'task.observe']},
            input: {title: 'Example', items: [{id:'x', label:'One'}, {id:'y', label:'Two'}]},
            onSelection: output => selected.push(output),
            observeTask: listener => { listener('running'); return () => {} },
          })
        }""", [manifest, source])
        frame = page.frame_locator('iframe')
        frame.get_by_role('searchbox').fill('Two')
        frame.get_by_role('button', name='Two').click()
        page.wait_for_function('selected.length === 1')
        assert page.evaluate('selected') == [{'id': 'y'}]
        assert frame.get_by_role('button').count() == 1
        assert frame.locator('output').text_content() == 'running'
        page.evaluate('demo.dispose()')
        assert page.locator('iframe').count() == 0
        checks.append('example filter, click and task update')
        page.evaluate("""async ([json, source]) => {
          const {scenario} = await import('/blocks-browser.js')
          window.testHost = scenario(JSON.parse(json), source)
          await testHost.mount()
        }""", [block_manifest, block_source])
        assert frame.locator('code').text_content() == '  <script>throw Error("unsafe")</script>\r\n\r\n'
        assert frame.locator('code script').count() == 0
        frame.get_by_role('button').click()
        page.wait_for_function('testHost.events.length === 1')
        assert page.evaluate('testHost.events[0]') == {
            'documentId': 'first', 'revision': '1', 'generation': 2, 'event': 'select', 'key': 'block'}
        page.evaluate("testHost.scope.documentId = 'second'")
        frame.get_by_role('button').click()
        page.wait_for_function('!document.querySelector("iframe")')
        assert page.evaluate('testHost.errors') == ['STALE_SESSION']
        assert page.evaluate('testHost.events.length') == 1
        assert page.evaluate('testHost.cancelPending()') == 'MOUNT_CANCELLED'
        page.evaluate('testHost.mount(true)')
        page.evaluate('testHost.abort()')
        page.wait_for_function('!document.querySelector("iframe")')
        assert page.evaluate('testHost.events.length') == 1
        page.evaluate('testHost.mount(true)')
        frame.get_by_role('button').click()
        page.wait_for_function('testHost.events.length === 2')
        page.evaluate('testHost.unmount()')
        assert page.locator('iframe').count() == 0
        assert page.evaluate('testHost.events.map(e => e.documentId)') == ['first', 'second']
        checks.append('v2 guest, scoped intents, navigation, revocation, cancellation and remount')
        assert not requests, 'unexpected external request'
        print('Chromium', browser.version, 'passed:', ', '.join(checks))
    finally:
        browser.close()
