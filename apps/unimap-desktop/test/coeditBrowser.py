"""Browser file API regression using disposable Origin Private File System handles."""
import functools
import http.server
import json
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def run():
    dist = Path(__file__).resolve().parents[1] / 'dist'
    assert (dist / 'index.html').is_file(), 'Build the workbench first'
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(dist))
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(headless=True, args=[
            '--password-store=basic', '--use-mock-keychain', '--disable-background-networking', '--disable-sync'])
        try:
            context = browser.new_context(service_workers='block', permissions=[])
            origin = f'http://127.0.0.1:{server.server_port}/'
            context.route('**/*', lambda route: route.continue_()
                          if route.request.url.startswith(origin) else route.abort())
            page = context.new_page()
            page.set_default_timeout(8_000)
            page.add_init_script('window.showOpenFilePicker = async () => [window.fixture]')
            page.goto(origin, wait_until='networkidle')
            page.evaluate("""async () => {
              const dir = await navigator.storage.getDirectory()
              window.fixture = await dir.getFileHandle('same.um', {create:true})
              window.writeVersion = async text => {
                const out = await fixture.createWritable()
                await out.write(JSON.stringify({document:{root:{text,custom:7}}}))
                await out.close()
              }
              window.readVersion = async () => JSON.parse(await (await fixture.getFile()).text()).document.root
              await writeVersion('first')
            }""")
            ui = page.get_by_test_id
            for name in ['handoff-complete-btn', 'toggle-all-modules-btn', 'catalog-module-unidit',
                         'toggle-coedit-guard-btn', 'coedit-file-open']:
                ui(name).click()
            draft = ui('coedit-file-text')
            expect(draft).to_have_value('first')
            draft.fill('draft')
            page.evaluate("writeVersion('external')")
            ui('coedit-file-save').click()
            expect(ui('coedit-file-conflict')).to_be_visible()
            expect(draft).to_have_value('draft')
            assert page.evaluate('readVersion()') == {'text': 'external', 'custom': 7}
            with page.expect_download() as d:
                ui('coedit-file-export').click()
            assert json.loads(d.value.path().read_bytes())['document']['root'] == {'text': 'draft', 'custom': 7}
            page.once('dialog', lambda dialog: dialog.dismiss())
            ui('coedit-file-reload').click()
            expect(draft).to_have_value('draft')
            page.once('dialog', lambda dialog: dialog.accept())
            ui('coedit-file-reload').click()
            expect(draft).to_have_value('external')
            draft.fill('saved')
            ui('coedit-file-save').click()
            expect(ui('coedit-file-status')).to_have_text('已保存')
            assert page.evaluate('readVersion()') == {'text': 'saved', 'custom': 7}
            print('PASS', browser.version, 'OPFS conflict, draft export, cancel, reload and clean save')
        finally:
            browser.close()
            server.shutdown()


if __name__ == '__main__':
    run()
