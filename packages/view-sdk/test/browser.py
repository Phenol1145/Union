"""Exercise an out-of-tree view build in an ephemeral Chromium context, with no server."""
from pathlib import Path
import shutil
import subprocess
import tempfile
from playwright.sync_api import sync_playwright

sdk = Path(__file__).resolve().parents[1]
examples = sdk.parents[1] / 'examples'


def build(name):
    with tempfile.TemporaryDirectory(prefix='union-sdk-') as tmp:
        view = Path(tmp) / name
        shutil.copytree(examples / name, view, ignore=shutil.ignore_patterns('dist', 'node_modules'))
        subprocess.run(['node', 'build.mjs'], cwd=view, check=True)
        return [(view / 'dist/manifest.json').read_text(), (view / 'dist/view.js').read_text()]


hello = build('hello-view')
picker = build('unistorage-cell-picker')
editor = build('unimap-node-editor')
block = build('block-view')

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
        checks = page.evaluate((sdk / 'test/browser.mjs').read_text(), hello)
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
        }""", hello)
        frame = page.frame_locator('iframe')
        frame.get_by_role('searchbox').fill('Two')
        frame.get_by_role('button', name='Two').click()
        page.wait_for_function('selected.length === 1')
        assert page.evaluate('selected') == [{'id': 'y'}]
        assert frame.get_by_role('button').count() == 1
        assert frame.locator('output').text_content() == '后台任务进行中'
        page.evaluate('demo.dispose()')
        assert page.locator('iframe').count() == 0
        checks.append('example filter, click and task update')
        page.evaluate("""async ([json, source]) => {
          const {scenario} = await import('/blocks-browser.js')
          window.testHost = scenario(JSON.parse(json), source)
          await testHost.mount()
        }""", block)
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

        def mount(bundle, grants):
            page.evaluate("""async ([json, source, allow]) => {
              const {ViewHost} = await import('/index.js')
              window.host ??= new ViewHost()
              window.changes = []
              const manifest = JSON.parse(json)
              window.demo = await host.mount(document.querySelector('main'), {
                source, manifest, approval: { ...manifest, allow },
                input: {title: 'Catalog', items: [{id:'x', label:'<b>Alpha</b>'}, {id:'y', label:'Two'}]},
                onSelection: value => changes.push(value),
                onEdit: value => changes.push(value),
              })
            }""", [*bundle, grants])
            assert frame.locator('button b').count() == 0

        for _ in range(2):
            mount(picker, ['selection.emit'])
            search = frame.get_by_role('searchbox')
            search.fill('no-match')
            assert frame.get_by_role('button').count() == 0
            search.fill('  TWO ')
            assert frame.get_by_role('button').count() == 1
            assert page.evaluate('changes') == []
            frame.locator('button[data-id="y"]').click()
            page.wait_for_function('changes.length > 0')
            page.evaluate('demo.dispose()')
            assert page.evaluate('changes') == [{'id': 'y'}]
            assert page.locator('iframe').count() == 0

            mount(editor, ['selection.emit', 'edit.emit'])
            text = frame.get_by_label('节点正文', exact=True)
            assert text.is_disabled()
            node = frame.locator('button[data-id="x"]')
            node.click()
            assert text.input_value() == '<b>Alpha</b>'
            text.fill('新正文\nTwo')
            text.dispatch_event('input')  # multiline insertions can notify repeatedly with identical text
            node.click()
            assert text.input_value() == '新正文\nTwo'
            frame.locator('button[data-id="y"]').click()
            assert text.input_value() == 'Two'
            page.wait_for_function('changes.at(-1)?.id === "y"')
            page.evaluate('demo.dispose()')
            changes = page.evaluate('changes')
            assert changes == [{'id': 'x'}, {'id': 'x', 'text': '新正文\nTwo'}, {'id': 'y'}], changes
            assert page.locator('iframe').count() == 0
        checks.append('replace and remount cell picker and node editor without duplicate events')
        assert not requests, 'unexpected external request'
        print('Chromium', browser.version, 'passed:', ', '.join(checks))
    finally:
        browser.close()
