"""Browser acceptance on a disposable pilot. No external network or real user profile."""
from pathlib import Path
import re
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[2]


def exercise(browser, base, tmp, views):
    page = browser.new_page(viewport={'width': 1440, 'height': 920})
    page.context.route('**/*', lambda route: route.continue_()
                       if route.request.url.startswith(base + '/') else route.abort())
    errors = []
    page.on('pageerror', lambda error: errors.append(error.message))
    page.goto(base)
    page.set_default_timeout(9000)
    ui = lambda name: page.get_by_test_id('forms-' + name)

    def install(name):
        bundle = views[name]
        ui('view-files').set_input_files([bundle / 'manifest.json', bundle / 'view.js'])
        ui('view-approve').click()
        expect(ui('view-unload')).to_be_visible()
        expect(page.locator('iframe')).to_have_count(1)
        return page.frame_locator('iframe')

    def saved(name, filename):
        with page.expect_download() as download:
            ui(name).click()
        path = tmp / filename
        download.value.save_as(path)
        return path

    ui('open').click()
    ui('search').click()
    expect(ui('cell')).to_have_count(2)
    for attempt in range(2):
        frame = install('unistorage-cell-picker')
        frame.get_by_role('searchbox').fill('光合')
        frame.locator('button[data-id="r1"]').click()
        expect(ui('selection')).to_have_text('光合作用')
        if attempt == 0:
            ui('view-unload').click()
            expect(page.locator('iframe')).to_have_count(0)
    # Hold the HTTP request until the view has actually been disposed.
    held = []
    page.route('**/workflow/ingest',lambda route: held.append(route),times=1)
    with page.expect_request('**/workflow/ingest'):
        ui('ingest').click()
    ui('open').click()
    expect(page.locator('iframe')).to_have_count(0)
    assert len(held) == 1
    held[0].continue_()
    ui('open').click()
    expect(ui('download')).to_be_visible(timeout=105000)
    selected = saved('download','selection.um')
    record = saved('record','selection.json')
    info = json.loads(record.read_text())
    assert info['sha256'] == hashlib.sha256(selected.read_bytes()).hexdigest()
    assert info['converter'] == 'union.cell-to-um@2' and '光合作用' not in record.read_text()
    raw = selected.read_text()
    assert '光合作用' in raw and '细胞呼吸' not in raw and '隐藏备注' not in raw
    ui('produce').click()
    ui('file').set_input_files(selected)
    expect(ui('node')).to_have_count(1)
    editor = install('unimap-node-editor')
    editor.locator('button[data-id]').click()
    editor.get_by_label('节点正文',exact=True).fill('离线编辑的光合作用')
    expect(ui('draft')).to_have_text('离线编辑的光合作用')
    ui('view-unload').click()
    expect(ui('text')).to_have_value('离线编辑的光合作用')
    editor = install('unimap-node-editor')
    editor.locator('button[data-id]').click()
    expect(editor.get_by_label('节点正文',exact=True)).to_have_value('离线编辑的光合作用')
    edited = saved('copy','edited.um')
    assert '离线编辑的光合作用' in edited.read_text() and selected.read_text() == raw
    ui('target').fill('notes')
    ui('preview').click()
    expect(ui('review')).to_contain_text('离线编辑的光合作用')
    expect(page.locator('iframe')).to_have_count(0)
    ui('cancel').click()
    expect(ui('notice')).to_contain_text('未写入')
    ui('preview').click()
    # Lose the response AFTER commit. A refresh must not lose the original operation.
    submitted = []
    def lose_response(route):
        reply = route.fetch(timeout=105000)
        assert reply.status == 200
        submitted.append(reply.json())
        route.abort('failed')
    page.route('**/workflow/confirm',lose_response,times=1)
    ui('confirm').click()
    expect(ui('error')).to_contain_text('回执',timeout=105000)
    assert len(submitted) == 1 and not submitted[0]['replayed']
    page.reload()
    ui('open').click()
    ui('recover').click()
    expect(ui('review')).to_contain_text('离线编辑的光合作用')
    ui('confirm').click()
    expect(ui('receipt')).to_contain_text(submitted[0]['id'],timeout=105000)
    expect(ui('review')).to_contain_text('已核对原回执')
    ui('lookup').click()
    expect(ui('result')).to_contain_text('离线编辑的光合作用')
    # A fresh selection of a numeric column must preserve zero and reject a fractional count.
    page.reload()
    ui('open').click()
    ui('column').select_option('count')
    ui('search').click()
    ui('cell').first.click()
    expect(ui('cell-medium')).to_contain_text('integer')
    expect(ui('selection')).to_have_text('0')
    ui('ingest').click()
    expect(ui('download')).to_be_visible(timeout=105000)
    ui('use').click()
    ui('node').click()
    expect(ui('node-medium')).to_contain_text('integer')
    ui('target').fill('notes')
    ui('text').fill('1.25')
    expect(ui('draft-error')).to_be_visible()
    expect(ui('preview')).to_be_disabled()
    expect(ui('copy')).to_be_disabled()
    ui('text').fill('7')
    expect(ui('draft-value')).to_have_text('7')
    ui('preview').click()
    expect(ui('review-medium')).to_contain_text('integer')
    ui('confirm').click()
    expect(ui('receipt')).to_be_visible(timeout=105000)
    ui('lookup').click()
    expect(ui('result-medium')).to_contain_text('integer')
    expect(ui('result').locator('blockquote')).to_have_text('7')
    assert errors == [], errors
    page.close()
    return [selected,edited]


def offline(browser, maps):
    # A new, unmodified reader. No cookies, pilot meta tag, gateway or database.
    page = browser.new_page(viewport={'width': 1440, 'height': 920})
    dist = root / 'dist'
    base = 'https://offline-reader.test/'
    assets = {base + p.relative_to(dist).as_posix(): p for p in dist.rglob('*') if p.is_file()}
    assets[base] = dist / 'index.html'
    page.route('**/*', lambda route: route.fulfill(path=assets[route.request.url])
               if route.request.url in assets else route.abort())
    page.goto(base)
    expect(page.get_by_test_id('forms-open')).to_have_count(0)
    for path, text in zip(maps,['光合作用','离线编辑的光合作用']):
        with page.expect_file_chooser(timeout=6000) as choice:
            page.locator('button[title="导入"]').click(timeout=5000)
        choice.value.set_files(path)
        expect(page.get_by_text(text, exact=True).first).to_be_visible()
    # A composite observation remains readable after its template registry and source are gone.
    observation = tmp / 'observation.um'
    observation.write_bytes(subprocess.check_output(['node', 'scripts/workflow/medium-observation.mjs'], cwd=root))
    with page.expect_file_chooser(timeout=6000) as choice:
        page.locator('button[title="导入"]').click(timeout=5000)
    choice.value.set_files(observation)
    for expected in ['光合作用', '0', '0.125', 'false', '2024-02-29', 'null']:
        expect(page.get_by_text(expected, exact=True).first).to_be_visible()
    page.close()


with tempfile.TemporaryDirectory(prefix='union-web-') as folder, sync_playwright() as engine:
    tmp = Path(folder)
    views = {}
    for name in ['unistorage-cell-picker','unimap-node-editor']:
        bundle = tmp / name
        shutil.copytree(root/'examples'/name,bundle,ignore=shutil.ignore_patterns('dist','node_modules'))
        subprocess.run(['node','build.mjs'],cwd=bundle,check=True)
        views[name] = bundle/'dist'
    process = None
    browser = engine.chromium.launch(headless=True,chromium_sandbox=True,args=['--use-mock-keychain'])
    try:
        if len(sys.argv) == 1:
            process = subprocess.Popen(['node','scripts/workflow/forms-app.mjs'],cwd=root,
                                       stdout=subprocess.PIPE,text=True)
            base = process.stdout.readline().strip().removeprefix('Union pilot ')
        else:
            base = sys.argv[1]
        assert re.fullmatch(r'http://127\.0\.0\.1:[0-9]{1,5}',base)
        maps = exercise(browser,base,tmp,views)
        if process:
            process.terminate()
            assert process.wait(timeout=10) == 0
        offline(browser,maps)
        print('Chromium',browser.version,'passed two independent views, detach, preview, cancel, lost response, reload, replay, lookup and offline import')
    finally:
        if process and process.poll() is None:
            process.terminate()
            process.wait(timeout=10)
        browser.close()
