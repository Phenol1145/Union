"""Headless .umt Webview regression. Run python3 vscode-unimap/test/nodeTypesBrowser.py [screenshot.png]."""
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

# Render the actual panel without VS Code, a gateway or any files from a vault.
RENDER = """
import { renderNodeTypesEditorHtml } from './src/nodeTypesEditorHtml.ts'
const types = [
  { id: 'observation', name: '观察记录', description: '记录一次观察的对象、数据和核对结果。', slots: [
    { role: 'subject', label: '观察对象', targetType: 'concept', valueType: 'text', multiplicity: '1' },
    { role: 'count', label: '样本数', valueType: 'integer', multiplicity: '1' },
    { role: 'ratio', label: '比率', valueType: 'number', multiplicity: '?' },
    { role: 'verified', label: '已核对', valueType: 'boolean', multiplicity: '1' },
    { role: 'observed', label: '观察日期', valueType: 'date', multiplicity: '1' },
    { role: 'missing', label: '空值示例', valueType: 'null', multiplicity: '?' }
  ] },
  { id: 'concept', name: '概念', slots: [{ label: '定义', role: 'definition' }] },
]
process.stdout.write(renderNodeTypesEditorHtml({
  nonce: 'testOnlyHost', initialConfig: { kind: 'unimap.types', version: 1, types }
}))
"""

# The real host supplies theme variables and acquireVsCodeApi at startup.
HOST = """
<style nonce="testOnlyHost">
  :root {
    --vscode-font-family: system-ui, sans-serif; --vscode-editor-font-family: Menlo, monospace;
    --vscode-editor-background: #1f1f1f; --vscode-sideBar-background: #181818;
    --vscode-panel-border: #343434; --vscode-foreground: #d4d4d4;
    --vscode-input-background: #313131; --vscode-input-foreground: #eee;
    --vscode-badge-background: #404040; --vscode-badge-foreground: white;
    --vscode-button-background: #0078d4; --vscode-button-foreground: white;
    --vscode-button-secondaryBackground: #383838; --vscode-button-secondaryForeground: #eee;
    --vscode-list-activeSelectionBackground: #04395e; --vscode-list-activeSelectionForeground: white;
    --vscode-focusBorder: #0078d4; --vscode-descriptionForeground: #aaa;
    --vscode-charts-green: #89d185; --vscode-errorForeground: #f48771;
    color-scheme: dark;
  }
</style>
<script nonce="testOnlyHost">
  window.messages = [];
  window.acquireVsCodeApi = () => ({ postMessage: msg => messages.push(structuredClone(msg)) });
</script>
"""


def exercise(page, screenshot):
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('console', lambda message: errors.append(message.text) if message.type == 'error' else None)
    html = subprocess.check_output(
        ['node', '--import', 'tsx', '--input-type=module', '-e', RENDER],
        cwd=Path(__file__).resolve().parents[1], text=True,
    )
    page.set_content(html.replace('</head>', HOST + '</head>'))
    page.set_default_timeout(2500)
    values = page.locator('[data-slot-field="valueType"]')
    expect(values).to_have_count(6)
    assert values.evaluate_all('(fields) => fields.map(f => f.value)') == [
        'text', 'integer', 'number', 'boolean', 'date', 'null']
    expect(values.first.locator('option')).to_have_count(7)

    def receive(msg):
        page.evaluate("msg => window.dispatchEvent(new MessageEvent('message', {data: msg}))", msg)

    def last():
        return page.evaluate('messages.at(-1)')

    def check_width(width):
        page.set_viewport_size({'width': width, 'height': 820})
        overflow = page.evaluate("""() => Array.from(document.querySelectorAll(
            'body, .nte-app, .nte-toolbar, .nte-main, .nte-slot-row, .nte-form-grid'
        )).filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className)""")
        assert not overflow, (width, overflow)

    for width in (320, 390, 560, 720, 940, 1001, 1280):
        check_width(width)
    if screenshot:
        page.screenshot(path=screenshot)

    save = page.locator('#btn-save')
    status = page.locator('#nte-status')
    values.first.select_option('')
    assert last() == {'type': 'dirty', 'value': True}
    expect(page.locator('#btn-extract')).to_be_disabled()
    save.click()
    submitted = last()
    assert submitted['type'] == 'save'
    assert submitted['config']['types'][0]['slots'][0] == {
        'role': 'subject', 'label': '观察对象', 'targetType': 'concept', 'multiplicity': '1'}
    expect(save).to_be_disabled()
    values.first.select_option('null')
    page.keyboard.press('Control+s')
    assert page.evaluate('messages.filter(msg => msg.type === "save").length') == 1
    receive({**submitted, 'type': 'save-result', 'ok': True})
    expect(values.first).to_have_value('null')
    expect(status).to_have_attribute('data-level', 'dirty')

    check_width(390)
    save.click()
    receive({'type': 'save-result', 'requestId': last()['requestId'], 'ok': False, 'message': '保存失败，连接中断'})
    expect(status).to_have_attribute('data-level', 'error')
    expect(save).to_be_enabled()
    save.click()
    assert last()['config']['types'][0]['slots'][0]['valueType'] == 'null'
    receive({**last(), 'type': 'save-result', 'ok': True, 'message': '已保存'})
    assert last() == {'type': 'dirty', 'value': False}
    expect(status).to_have_attribute('data-level', 'ok')
    expect(save).to_be_disabled()

    values.first.select_option('integer')
    receive({**submitted, 'type': 'reload', 'source': 'external'})
    expect(values.first).to_have_value('integer')
    page.locator('#btn-keep-draft').click()
    expect(values.first).to_have_value('integer')
    page.locator('#btn-refresh').click()
    assert last()['type'] == 'refresh'
    receive({**submitted, 'type': 'reload', 'source': 'manual'})
    page.locator('#btn-discard-draft').click()
    expect(values.first).to_have_value('')
    page.locator('#btn-new-type').click()
    page.locator('#field-id').fill('concept')
    page.locator('#field-id').fill('concept-detail')
    page.locator('#field-name').fill('细节')
    save.click()
    assert last()['type'] == 'save', 'Temporary duplicate ID must be editable'
    types = last()['config']['types']
    assert [(t['id'], t['name']) for t in types[1:]] == [('concept', '概念'), ('concept-detail', '细节')]
    assert not errors, errors


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, chromium_sandbox=True,
            args=['--use-mock-keychain', '--disable-background-networking'])
        context = browser.new_context(offline=True, service_workers='block')
        context.route('**/*', lambda route: route.abort())
        try:
            exercise(context.new_page(), sys.argv[1] if len(sys.argv) > 1 else None)
            print('PASS: .umt editing, save and retry, refresh, ID collisions, widths 320–1280')
        finally:
            browser.close()
