"""Acceptance against built desktop assets, a scoped loopback gateway and temporary storage."""
import functools
import http.server
import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading

from playwright.sync_api import sync_playwright, expect

HERE = Path(__file__).resolve().parent


class Static(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def start(context, site):
    page = context.new_page()
    page.set_default_timeout(8000)
    page.goto(site + '/index.html', wait_until='networkidle')
    if page.get_by_test_id('handoff-complete-btn').is_visible():
        page.get_by_test_id('handoff-complete-btn').click()
    if not page.get_by_test_id('all-modules-list').is_visible():
        page.get_by_test_id('toggle-all-modules-btn').click()
    return page


def lab(context, site, config):
    page = start(context, site)
    t = page.get_by_test_id
    t('gateway-status-pill').click()
    dialog = t('gateway-settings-modal')
    dialog.locator('input[type=text]').fill(config['url'])
    dialog.locator('input[type=password]').fill(config['token'])
    dialog.get_by_role('button', name='连接 / 重连').click()
    expect(t('gateway-status-pill')).to_contain_text('已连接')
    page.keyboard.press('Escape')
    t('catalog-module-unilab').click()
    form = t('unilab-pane')
    for i, value in enumerate(['p', 'book', config['elementId'], str(config['revision'])]):
        form.locator('input').nth(i).fill(value)
    form.get_by_role('button', name='仅预览（不执行）').click()
    expect(t('unilab-preview')).to_contain_text(config['elementId'])
    form.get_by_role('button', name='按固定修订提交 FlowEngine').click()
    expect(form.locator('li code')).to_have_count(1)
    operation = form.locator('li code').inner_text()
    page.close()
    page = start(context, site)
    t = page.get_by_test_id
    t('catalog-module-unilab').click()
    form = t('unilab-pane')
    expect(form.locator('li code')).to_have_text(operation)
    form.get_by_role('button', name='按操作号对账').click()
    expect(form).to_contain_text('committed')
    expect(form).to_contain_text('workbench-result 42')
    t('gateway-status-pill').click()
    t('gateway-settings-modal').get_by_role('button', name='断开').click()
    page.keyboard.press('Escape')
    expect(form.get_by_role('button', name='按固定修订提交 FlowEngine')).to_be_disabled()
    page.close()
    print('PASS pinned Flow submission, independent worker, exit, reconcile, output and disconnect', flush=True)


def documents(context, site):
    page = start(context, site)
    t = page.get_by_test_id
    t('nav-item-home').click()
    t('new-literature-btn').click()
    body = page.locator('.lep-text')
    body.fill('Local-reference-527')
    body.blur()
    doc = page.locator('.doc-side-item.active').get_attribute('data-testid')
    t('catalog-module-unisearch').click()
    t('unisearch-query-input').fill('Local-reference-527')
    t('unisearch-offline-btn').click()
    expect(t('unisearch-section')).to_contain_text('Local-reference-527')
    t('unisearch-section').get_by_text('打开文献页').click()
    t('unipapers-select-btn').click()
    t('unipapers-note-input').fill('annotation527')
    t('unipapers-annotate-btn').click()
    expect(t('annotations-list')).to_contain_text('annotation527')
    t('unianki-front-input').fill('what is 527?')
    t('unianki-back-input').fill('reference')
    t('unianki-generate-btn').click()
    t('unianki-jump-source-btn').wait_for()
    page.reload()
    if not t('all-modules-list').is_visible():
        t('toggle-all-modules-btn').click()
    t('catalog-module-unianki').click()
    t('unianki-jump-source-btn').click()
    expect(t('unipapers-page-text')).to_have_text('Local-reference-527')
    expect(t('annotations-list')).to_contain_text('annotation527')
    print('PASS native excerpt search, annotation, card and provenance after reload', flush=True)
    t('catalog-module-unistorage').click()
    t('data-tab-unidata').click()
    cell = t('unidata-panel').locator('textarea').first
    cell.fill('Unique-source-527')
    cell.blur()
    t('data-tab-unidit').click()
    field = t('unidit-panel').locator('input').first
    field.fill('Field-527')
    t('unidit-save-btn').click()
    expect(t('unidit-status')).to_contain_text('@rev:2')
    t('data-tab-unistorage').click()
    t('storage-search-input').fill('Unique-source-527')
    t('storage-cell-list').locator('[type=checkbox]').check()
    t('compile-unique-btn').click()
    t('workspace-switcher-btn').click()
    t('new-workspace-name-input').fill('Empty second workspace')
    t('create-workspace-submit-btn').click()
    expect(t('workspace-switcher-btn')).to_contain_text('Empty second workspace')
    t('nav-item-unipapers').click()
    expect(t('literature-doc-workspace')).to_contain_text('文献摘录 (0)')
    expect(t(doc)).to_have_count(0)
    t('catalog-module-unisearch').click()
    t('unisearch-query-input').fill('Local-reference-527')
    t('unisearch-offline-btn').click()
    expect(t('unisearch-section')).not_to_contain_text('Local-reference-527')
    expect(t('unianki-jump-source-btn')).to_have_count(0)
    t('catalog-module-unistorage').click()
    t('reopen-unique-offline-btn').click()
    expect(t('unistorage-error')).to_contain_text('暂无')
    t('workspace-switcher-btn').click()
    t('workspace-modal').locator('.ws-select-btn').first.click()
    expect(t('workspace-switcher-btn')).to_contain_text('本地默认工作区')
    t('catalog-module-unistorage').click()
    t('reopen-unique-offline-btn').click()
    expect(t('reopened-unique-card')).to_contain_text('Unique-source-527')
    t('data-tab-unidata').click()
    expect(cell).to_have_value('Unique-source-527')
    t('data-tab-unidit').click()
    expect(field).to_have_value('Field-527')
    t('module-catalog-btn').click()
    t('toggle-disable-unidata').click()
    page.keyboard.press('Escape')
    expect(t('data-tab-unidata')).to_be_disabled()
    t('nav-item-unipapers').click()
    t(doc).click()
    expect(body).to_have_value('Local-reference-527')
    second = start(context, site)
    expect(second.locator('.lep-text')).to_have_value('Local-reference-527')
    body.fill('First writer')
    body.blur()
    page.wait_for_function("!Object.keys(localStorage).some(k=>k.startsWith('union:workbench:draft:'))")
    second.locator('.lep-text').fill('Rejected stale writer')
    expect(second.get_by_test_id('native-save-error')).to_contain_text('REVISION_CONFLICT')
    second.close()
    page.reload()
    expect(body).to_have_value('First writer')
    with page.expect_download() as draft:
        t('native-save-error').get_by_text('下载草稿').click()
    assert json.loads(draft.value.path().read_text())['text'] == 'Rejected stale writer'
    print('PASS workspace isolation, UM, table, type, disable, two windows, durable conflict draft', flush=True)
    t('catalog-module-unioffice').click()
    t('unioffice-sample-docx').click()
    t('unioffice-editor').fill('Office-527')
    t('unioffice-save').click()
    t('unioffice-export-md').click()
    with page.expect_download() as office:
        t('unioffice-confirm-lossy').click()
    assert 'Office-527' in office.value.path().read_text()
    t('catalog-module-unidesign').click()
    t('unidesign-open-sample').click()
    t('unidesign-nudge').click()
    src = t('unidesign-preview').get_attribute('src')
    with page.expect_download() as design:
        t('unidesign-export-json').click()
        if t('unidesign-confirm-lossy').is_visible():
            t('unidesign-confirm-lossy').click()
    assert json.loads(design.value.path().read_text())['provenance']['revision'] == 2
    page.reload()
    t('catalog-module-unidesign').click()
    expect(t('unidesign-preview')).to_have_attribute('src', src)
    t('catalog-module-unioffice').click()
    expect(t('unioffice-editor')).to_have_value('Office-527')
    t('catalog-module-unichem').click()
    t('unichem-sample-srtio3').click()
    for atom in [0, 8, 9, 11]:
        t('unichem-atom-' + str(atom)).click()
    for result in ['3.3818 Å', '54.74°', '-45.00°']:
        expect(t('unichem-measurement')).to_contain_text(result)
    assert t('unichem-structure').locator('circle').count() >= 12
    page.close()
    print('PASS Office/Design downloads and reopen, interactive crystal projection and geometry', flush=True)


def transfer(context, site, site2):
    page = start(context, site)
    t = page.get_by_test_id
    page.evaluate("""() => {
        localStorage.setItem('union:workbench:data:v1:other:table', '"other-workspace-823"')
        localStorage.setItem('gatewayToken', 'private-marker-823')
    }""")
    t('nav-item-home').click()
    t('new-literature-btn').click()
    page.locator('.lep-text').fill('Excerpt-823')
    page.locator('.lep-text').blur()
    doc = page.locator('.doc-side-item.active').get_attribute('data-testid')
    t('catalog-module-unistorage').click()
    t('data-tab-unidata').click()
    cell = t('unidata-panel').locator('textarea').first
    cell.fill('Cell-823')
    cell.blur()
    t('data-tab-unidit').click()
    t('unidit-panel').locator('input').first.fill('Field-823')
    t('unidit-save-btn').click()
    expect(t('unidit-status')).to_contain_text('@rev:2')
    t('workspace-switcher-btn').click()
    with page.expect_download(timeout=9000) as download:
        t('workspace-export-btn').click()
    data = download.value.path().read_bytes()
    assert b'private-marker-823' not in data and b'other-workspace-823' not in data
    assert b'Excerpt-823' in data and b'Cell-823' in data and b'Field-823' in data
    page.close()

    page = start(context, site2)
    t = page.get_by_test_id
    t('nav-item-home').click()
    t('new-literature-btn').click()
    body = page.locator('.lep-text')
    body.fill('Existing-823')
    body.blur()
    other = page.locator('.doc-side-item.active').get_attribute('data-testid')
    t('workspace-switcher-btn').click()
    def load(content):
        t('workspace-import-file').set_input_files({'name': 'sample.json', 'mimeType': 'application/json', 'buffer': content})
    load(data.replace(b'Cell-823', b'Cell-000'))
    expect(t('workspace-backup-error')).to_be_visible()
    expect(t('workspace-import-confirm')).to_have_count(0)
    load(data)
    expect(t('workspace-import-preview')).to_contain_text('本地默认工作区')
    t('workspace-import-cancel').click()
    expect(t('workspace-import-preview')).to_have_count(0)
    expect(t('workspace-modal').locator('.ws-select-btn')).to_have_count(1)
    load(data)
    t('workspace-import-confirm').click()
    expect(t('workspace-switcher-btn')).to_contain_text('副本')
    t('nav-item-unipapers').click()
    t(doc).click()
    expect(body).to_have_value('Excerpt-823')
    expect(t(other)).to_have_count(0)
    t('catalog-module-unistorage').click()
    t('data-tab-unidata').click()
    expect(t('unidata-panel').locator('textarea').first).to_have_value('Cell-823')
    t('data-tab-unidit').click()
    expect(t('unidit-panel').locator('input').first).to_have_value('Field-823')
    t('workspace-switcher-btn').click()
    t('workspace-modal').locator('.ws-select-btn').first.click()
    expect(t('workspace-switcher-btn')).to_have_text('本地默认工作区')
    t('nav-item-unipapers').click()
    t(other).click()
    expect(body).to_have_value('Existing-823')
    expect(t(doc)).to_have_count(0)
    page.close()
    print('PASS cross-port backup, checksum, cancel, new workspace and original retained', flush=True)


def main():
    static = functools.partial(Static, directory=str(HERE.parent / 'dist'))
    with tempfile.TemporaryDirectory() as tmp, http.server.ThreadingHTTPServer(('127.0.0.1', 0), static) as server:
        site = 'http://127.0.0.1:' + str(server.server_port)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        env = {**os.environ, 'HOME': tmp, 'TMPDIR': tmp, 'XDG_CONFIG_HOME': tmp}
        with subprocess.Popen(['node', str(HERE / 'isolatedLab.mjs'), str(Path(tmp) / 'lab'), site],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env, text=True) as engine:
            try:
                config = json.loads(engine.stdout.readline())
                errors = []
                with sync_playwright() as pw:
                    browser = pw.chromium.launch(headless=os.environ.get("UNION_TEST_HEADED") != "1", args=[
                        '--password-store=basic', '--use-mock-keychain', '--disable-background-networking', '--disable-sync'])
                    for check in [lab, documents]:
                        ctx = browser.new_context(viewport={'width': 1440, 'height': 950}, permissions=[], service_workers='block')
                        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((site+'/', config['url']+'/')) else r.abort())
                        ctx.on('page', lambda p: p.on('pageerror', lambda exc: errors.append(str(exc))))
                        if check is lab:
                            check(ctx, site, config)
                        else:
                            check(ctx, site)
                        ctx.close()
                    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), static) as second:
                        site2 = 'http://127.0.0.1:' + str(second.server_port)
                        threading.Thread(target=second.serve_forever, daemon=True).start()
                        ctx = browser.new_context(viewport={'width': 1440, 'height': 950}, permissions=[], service_workers='block')
                        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((site+'/', site2+'/')) else r.abort())
                        ctx.on('page', lambda p: p.on('pageerror', lambda exc: errors.append(str(exc))))
                        transfer(ctx, site, site2)
                        ctx.close()
                        second.shutdown()
                    browser.close()
                    assert not errors, errors
            finally:
                log, _ = engine.communicate('stop\n', timeout=10)
                server.shutdown()
            calls = json.loads(log.strip())
            for op in ('flow.submit.v1', 'flow.runCell.v1', 'tensor.resolve.v1', 'lab.saveResult.v1'):
                assert calls.count(op) == 1, calls
            assert 'flow.status.v1' in calls
            print('PASS gateway audit', calls)


if __name__ == '__main__':
    main()
