"""Run the minified shared type editor offline in a temporary Chromium context."""
from pathlib import Path
from subprocess import check_output
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright


def render():
    root = Path(__file__).resolve().parents[1]
    with TemporaryDirectory() as tmp:
        module = str(Path(tmp, 'editor.cjs'))
        check_output(['node_modules/.bin/esbuild', 'src/sharedTypeEditorView.ts', '--bundle', '--platform=node',
                      '--minify', '--target=node18', '--outfile=' + module], cwd=root)
        return check_output(['node', '-e', "process.stdout.write(require(process.argv[1]).renderSharedTypeEditorHtml({nonce:'test'}))",
                             module], cwd=root, text=True)


entry = dict(id='lab', name='实验', slots=[dict(role='mass', label='质量', valueType='number', targetType='*', multiplicity='1')])
other = dict(id='report', name='报告', slots=[dict(role='sample', label='样本', targetType='lab', multiplicity='?')])
markup = render()
with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True, chromium_sandbox=True)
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
        page.set_content(markup.replace('<body>', '<body><div id="union-host-mode-banner"></div>'))

        def send(**data):
            page.evaluate("m => window.dispatchEvent(new MessageEvent('message', {data:m}))", data)

        assert not errors, errors
        send(type='init', entries=[entry, other], typeId='lab', revisions=dict(lab='a1', report='b1'))
        assert page.is_disabled('#save')
        page.click('#recompile')
        assert page.input_value('#compile-mode') == 'strict' and not page.is_checked('#compile-keep')
        page.select_option('#compile-scope', 'dependents')
        expect(page.locator('#compile-summary')).to_contain_text('2 个类型')
        page.click('#cancel-compile')
        page.fill('[name=role]', 'amount')
        send(type='host-mode', providerMode='local-fallback', fallbackReason='UNIDIT_DISABLED', message='本地模式')
        expect(page.locator('#union-host-mode-banner')).to_have_text('本地模式')
        expect(page.locator('#union-host-mode-banner')).to_have_attribute('data-fallback-reason', 'UNIDIT_DISABLED')
        expect(page.locator('[name=role]')).to_have_value('amount')
        page.click('#recompile')
        expect(page.locator('#confirm-compile')).to_be_disabled()
        page.select_option('#compile-mode', 'relaxed')
        page.select_option('#compile-scope', 'all')
        page.select_option('#compile-instances', 'visible')
        expect(page.locator('#compile-coverage')).to_contain_text('当前目录没有提供可见实例')
        page.check('#compile-keep')
        page.keyboard.press('Control+s')
        assert page.evaluate("sent.at(-1).type") == 'draft'
        page.click('#confirm-compile')
        saved = page.evaluate('sent.at(-1)')
        assert saved['type'] == 'save' and saved['revision'] == 'a1'
        assert saved['compile'] == dict(strict=False, scope='all', instances='visible', keep=True)
        send(type='saved', typeId='lab', version=saved['version'], revision='a2', entry=saved['entry'],
             compileMessage='已保留 /tmp/<img src=x>.olean')
        assert '<img src=x>.olean' in page.inner_text('body') and not page.locator('img').count()
        assert page.is_disabled('#save') and page.is_enabled('#recompile')
        page.set_viewport_size(dict(width=370, height=720))
        page.click('#recompile')
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        send(type='catalog', entries=[saved['entry'], other], revisions=dict(lab='a2', report='b2'))
        expect(page.locator('#compile-dialog')).to_be_hidden()
        assert not errors, errors
    finally:
        browser.close()
