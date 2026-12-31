"""Optional offline interaction test. Run with Python Playwright and a local Chromium."""
from pathlib import Path
from subprocess import check_output
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright


def render():
    root = Path(__file__).resolve().parents[1]
    with TemporaryDirectory() as tmp:
        module = str(Path(tmp, 'editor.cjs'))
        check_output(['node_modules/.bin/esbuild', 'src/nodeTypesEditorHtml.ts', '--bundle', '--platform=node',
                      '--minify', '--target=node18', '--outfile=' + module], cwd=root)
        return check_output(['node', '-e', "process.stdout.write(require(process.argv[1]).renderSharedTypeEditorHtml({nonce:'test'}))",
                             module], cwd=root, text=True)


entry = dict(id='lab', name='实验', badgeColor='#ccddee', slots=[
    dict(role='title', label='标题', targetType='text', multiplicity='one', ankiField='Front')
])
other = dict(id='card', name='卡片', slots=[])
markup = render()
with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True, chromium_sandbox=True,
                                 args=['--use-mock-keychain', '--password-store=basic', '--disable-background-networking'])
    try:
        context = browser.new_context(offline=True, service_workers='block')
        page = context.new_page()
        page.set_default_timeout(3000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        page.evaluate('''() => {
            window.sent = [];
            window.acquireVsCodeApi = () => ({ postMessage: m => sent.push(structuredClone(m)) })
        }''')
        page.set_content(markup)

        def send(**data):
            page.evaluate("m => window.dispatchEvent(new MessageEvent('message', {data:m}))", data)

        assert not errors, errors
        assert page.evaluate('sent') == [{'type': 'ready'}]
        send(type='init', entries=[entry, other], typeId='lab',
             drafts=[dict(typeId='card', version=4, entry={**other, 'name': '未完成'})],
             instances=[dict(id='old', typeId='text', label='示例', reason='匹配文本', preview='<img src=x onerror=alert(1)>',
                             suggestions=[dict(role='atom', targetType='text', multiplicity='+')])],
             components=[dict(id='report', version='1', label='报告', reason='适用所有记录', targets=['*'])])
        page.fill('#name', '新的实验')
        page.click('[data-type-id="card"]')
        assert page.input_value('#name') == '卡片' and page.is_disabled('#name')
        page.click('#recover')
        assert page.input_value('#name') == '未完成'
        send(type='select', typeId='lab', role='title')
        assert page.evaluate("document.activeElement.closest('[data-slot]').dataset.slot") == '0'
        assert page.input_value('#name') == '新的实验'
        page.fill('[name=role]', 'sorry')
        assert page.is_disabled('#save') and '保留' in page.inner_text('[data-slot="0"]')
        page.fill('[name=role]', 'title')
        page.locator('[name=role]').press('ArrowLeft')
        send(type='catalog', entries=[entry, other], pending=[])
        assert page.evaluate("document.activeElement.name === 'role' && document.activeElement.selectionStart === 4")
        assert page.input_value('#name') == '新的实验'
        page.select_option('[name=kind]', 'ref')
        page.select_option('[name=instanceId]', 'old')
        assert '<img' in page.inner_text('body') and page.locator('img').count() == 0
        page.select_option('#component', 'report@1')
        assert '适用所有记录' in page.inner_text('body')
        page.click('#add-view')
        page.fill('[name=view-label]', ' 公式 ')
        page.select_option('[name=view-kind]', 'math')
        page.select_option('[name=view-role]', 'title')
        formula = page.evaluate('sent.at(-1).entry.entityViews[0]')
        assert formula['label'] == '公式' and formula['role'] == 'title'
        page.click('#add-view')
        page.locator('[name=view-label]').last.fill('公式')
        assert page.is_disabled('#save') and page.is_disabled('#recompile')
        page.locator('[name=view-label]').last.fill('正文')
        page.locator('[name=view-kind]').last.select_option('code')
        page.fill('[name=view-language]', 'x y')
        assert page.is_disabled('#save')
        page.fill('[name=view-language]', 'C++')
        assert page.is_enabled('#save')
        page.locator('[name=view-kind]').last.select_option('table')
        assert 'language' not in page.evaluate('sent.at(-1).entry.entityViews[1]')
        assert '全部字段' in page.locator('[name=view-role]').last.inner_text()
        page.locator('[name=view-kind]').last.select_option('markdown')
        page.get_by_role('button', name='设为默认').click()
        page.fill('[name=role]', 'caption')
        assert page.is_disabled('#save') and '字段' in page.inner_text('#views-error')
        page.locator('[name=view-role]').last.select_option('caption')
        assert page.is_enabled('#save')
        page.fill('[name=role]', 'title')
        page.locator('[name=view-role]').last.select_option('title')
        assert page.is_enabled('#save')
        page.click('#extract')
        page.select_option('#template-source', 'old')
        assert 'atom' in page.inner_text('#preview')
        page.click('#cancel-template')
        assert 'template' not in page.evaluate("sent.at(-1).entry")
        assert page.locator('[data-slot]').count() == 1
        page.click('#extract')
        page.select_option('#template-source', 'old')
        page.click('#confirm-template')
        page.keyboard.press('Meta+s')
        saved = page.evaluate('sent.at(-1)')
        assert saved['type'] == 'save' and saved['typeId'] == 'lab'
        assert saved['entry']['slots'][0]['ankiField'] == 'Front'
        assert saved['entry']['badgeColor'] == '#ccddee'
        assert saved['entry']['entityViews'][0]['kind'] == 'markdown'
        assert saved['entry']['entityViews'][1] == formula
        assert saved['entry']['component'] == dict(id='report', version='1')
        assert saved['entry']['slots'][1]['role'] == 'atom'
        assert saved['entry']['template']['fields'][0]['input']['instanceId'] == 'old'
        send(type='status', state='pending', typeId='lab', version=saved['version'], message='文件待修复')
        assert '待修复' in page.inner_text('#status')
        page.click('#retry')
        assert page.evaluate("sent.at(-1)") == dict(type='retry', typeId='lab')
        send(type='saved', typeId='lab', version=saved['version'], entry=saved['entry'])
        page.fill('#name', '再次修改')
        page.keyboard.press('Control+s')
        version = page.evaluate('sent.at(-1).version')
        send(type='status', typeId='lab', state='conflict', message='检测到并发编辑', remote=entry, version=version)
        assert page.is_disabled('#save') and page.input_value('#name') == '再次修改'
        page.click('#discard')
        assert page.input_value('#name') == '实验'
        page.set_viewport_size(dict(width=370, height=720))
        page.click('#add-view')
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        page.locator('#views').get_by_role('button', name='移除').click()
        assert page.evaluate('sent.at(-1).entry.entityViews') == []
        page.click('#add-slot')
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        page.fill('[data-slot="1"] [name=label]', '刚改名')
        page.locator('[data-slot="1"]').get_by_text('上移').click()
        assert page.input_value('[data-slot="0"] [name=label]') == '刚改名'
        page.locator('[data-slot="0"]').get_by_text('查找类型或实例').click()
        page.fill('#candidate-search', '表格')
        page.locator('#candidates button').first.click()
        assert page.input_value('[data-slot="0"] [name=targetType]') == 'table'
        page.select_option('#component', 'report@1')
        page.select_option('#component', '')
        assert page.evaluate('sent.at(-1).entry.component === null')
        row = page.locator('[data-slot="0"]')
        picker = row.locator('[name=targetType]')
        assert picker.count() == 1 and row.locator('[name=valueType]').count() == 0
        picker.select_option('value:integer')
        row.locator('[name=kind]').select_option('value')
        row.locator('[name=value]').fill('007')
        assert page.is_disabled('#save') and '整数' in row.inner_text()
        row.locator('[name=value]').fill('7')
        assert page.is_enabled('#save')
        assert page.evaluate('sent.at(-1).entry.slots[0].valueType') == 'integer'
        assert page.evaluate('sent.at(-1).entry.slots[0].targetType') == '*'
        page.click('#extract')
        assert '整数' in page.inner_text('#preview')
        page.click('#cancel-template')
        row.get_by_text('查找类型或实例').click()
        page.fill('#candidate-search', '显式空值')
        page.locator('#candidates button').first.click()
        assert picker.input_value() == 'value:null'
        assert page.is_disabled('#save')
        row.locator('[name=value]').fill('null')
        assert page.is_enabled('#save')
        row.locator('[name=kind]').select_option('hole')
        picker.select_option('card')
        assert 'valueType' not in page.evaluate('sent.at(-1).entry.slots[0]')
        assert not errors, errors
        print('Chromium', browser.version, 'shared webview interactions passed offline')
    finally:
        browser.close()
