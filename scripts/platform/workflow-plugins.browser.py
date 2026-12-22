"""Two mount/replace cycles per independently built view, offline in a fresh SDK host."""
import json
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[2]
sdk = root / 'packages/view-sdk/dist'

def route(request):
    path = request.request.url.removeprefix('https://union.test/')
    if not path:
        request.fulfill(content_type='text/html',body='<main></main>')
    elif Path(path).name == path and path.endswith('.js') and (sdk / path).is_file():
        request.fulfill(content_type='application/javascript',body=(sdk / path).read_text())
    else:
        request.abort()

with TemporaryDirectory() as temporary, sync_playwright() as playwright:
    directory = Path(temporary) / 'sample'
    shutil.copytree(root / 'examples/workflow-views', directory, ignore=shutil.ignore_patterns('dist','node_modules'))
    catalog = json.loads((directory / 'catalog.json').read_text())
    assert len(catalog) == 12
    browser = playwright.chromium.launch()
    page = browser.new_page()
    page.route('**/*', route)
    page.goto('https://union.test/')
    page.set_default_timeout(3000)
    page.evaluate("""async () => {
      const { ViewHost } = await import('/index.js')
      const host = new ViewHost()
      window.watchers = 0
      window.exercise = async options => {
        window.selected = []
        window.edits = []
        window.handle = await host.mount(document.querySelector('main'), {
          ...options, input:{ title:options.approval.id, items:[{id:'choice',label:'issue'}] },
          onSelection:({id})=>selected.push(id),
          onEdit:event=>edits.push(event),
          observeTask:notify=>{
            watchers++
            notify('running')
            return ()=>watchers--
          },
        })
      }
    }""")
    for key, spec in catalog.items():
        subprocess.run(['node','build.mjs',key],cwd=directory,check=True,stdout=subprocess.DEVNULL)
        build = directory / 'dist' / key
        manifest = json.loads((build / 'manifest.json').read_text())
        source = (build / 'view.js').read_text()
        capabilities = ['selection.emit']
        if spec.get('edit'):
            capabilities.append('edit.emit')
        if spec.get('task'):
            capabilities.append('task.observe')
        approval = dict(id='union.'+key+'.workflow',version='1.0.0',allow=capabilities,sha256=manifest['sha256'])
        for cycle in range(2):
            page.evaluate('options=>exercise(options)',dict(manifest=manifest,source=source,approval=approval))
            frame = page.frame_locator('iframe')
            assert page.locator('iframe').get_attribute('sandbox') == 'allow-scripts'
            if spec.get('edit'):
                frame.locator('input,textarea').fill('host review')
            frame.locator('button').first.click()
            page.wait_for_function('() => selected.length')
            assert page.evaluate('selected') == ['choice']
            if spec.get('edit'):
                page.wait_for_function('() => edits.length')
                assert page.evaluate('edits') == [dict(id='choice',text='host review')]
            assert page.evaluate('watchers') == int(bool(spec.get('task')))
            page.evaluate('handle.dispose()')
            assert page.locator('iframe').count() == 0
            assert page.evaluate('watchers') == 0
        print(key, 'mounted twice, no listener retained')
    browser.close()
