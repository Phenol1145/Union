"""Offline UniMap interaction test. Run with Python Playwright, Chromium and a single-host VSIX path."""
import argparse
import json
import mimetypes
from pathlib import Path
from urllib.parse import urlsplit
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright


ORIGIN = 'http://entity-views.invalid'
BODY = '**Thin lens**'
UPDATED = '**Revised lens**'
POWER = r'\frac{1}{f}'
SCHEMA = {
    'id': 'lens', 'name': '透镜',
    'slots': [{'role': 'power', 'label': '光焦度', 'valueType': 'text', 'multiplicity': '1'}],
    'entityViews': [
        {'id': 'power-formula', 'label': '光焦度公式', 'kind': 'math', 'role': 'power'},
        {'id': 'fields', 'label': '参数一览', 'kind': 'table'},
        {'id': 'program', 'label': '程序', 'kind': 'code', 'language': 'python'},
        {'id': 'description', 'label': '描述', 'kind': 'markdown'},
        {'id': 'raw', 'label': '源码', 'kind': 'source'},
    ],
}


def document():
    value = dict(id='value', parentId='hub', isExpanded=True, text=POWER,
                 data={'valueType': 'text'}, children=[])
    hub = dict(id='hub', parentId='subject', isExpanded=True, text='光焦度',
               data={'nodeKind': 'edge-type', 'edgeRole': 'power'}, children=[value])
    subject = dict(id='subject', text=BODY, data={'nodeKind': 'block', 'typeId': 'lens'},
                   isExpanded=True, children=[hub])
    return dict(id='synthetic-lens', name='Demo', type='mindmap', layout='mind', theme='light',
                version='1.0.0', createdAt=1, updatedAt=2, root=subject)


# Only the extension host boundary is simulated. The executable, CSS and fonts are all from the VSIX.
HOST = """
(() => {
    const {doc, schema} = __FIXTURE__
    const file = 'fixture.um'
    const wrapper = {app:'Unimap', version:'1.0.0', document:doc}
    const types = [schema]
    const responses = {
        config: {ok:true, vol:'VS Code'},
        init: {mode:'editor', file, inVault:true, colorKind:'light', document:wrapper, typeCatalog:types},
        'unidit.types.list': {types}, list:[file], read:wrapper, datasetList:[], unikeysRead:null
    }
    window.writes = []
    window.acquireVsCodeApi = () => ({
        getState(){ return null }, setState(){},
        postMessage(m) {
            if (!m.__onelookRpc) return
            if (m.op === 'write') {
                if (m.args.file !== file) throw new Error('Unexpected write target')
                window.writes.push(structuredClone(m.args.content.document))
            }
            const result = structuredClone(responses[m.op])
            queueMicrotask(() => window.dispatchEvent(new MessageEvent('message', {
                data:{__onelookRpc:true, id:m.id, ok:true, result}
            })))
        }
    })
})()
"""


def open_map(context, doc, errors):
    page = context.new_page()
    page.set_default_timeout(5000)
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.add_init_script(HOST.replace('__FIXTURE__', json.dumps(dict(doc=doc, schema=SCHEMA))))
    page.goto(ORIGIN + '/index.html')
    subject = page.locator('.nodes-layer > g.node.root.node-typed-block')
    expect(subject).to_be_visible()
    return page, subject


def choose(page, subject, view_id):
    subject.click(button='right')
    page.locator('.context-menu').get_by_text('显示方式…', exact=True).click()
    dialog = page.locator('dialog.entity-views')
    expect(dialog).to_be_visible()
    for view in SCHEMA['entityViews']:
        expect(dialog.locator('button[data-view-id="' + view['id'] + '"]')).to_contain_text(view['label'])
    dialog.locator('button[data-view-id="' + view_id + '"]').click()
    expect(dialog).not_to_be_visible()


def autosaved(page, view_id):
    page.wait_for_function("""([text, id]) => {
        const node = window.writes.at(-1)?.root
        return node?.text === text && (node.data.entityView?.id ?? '') === id
    }""", arg=[UPDATED, view_id], timeout=8000)
    saved = page.evaluate('window.writes.at(-1)')
    root = saved['root']
    original = document()['root']
    expected = dict(original['data'])
    if view_id:
        expected['entityView'] = {'id': view_id}
    assert root['id'] == original['id'] and root['data'] == expected, root
    assert root['text'] == UPDATED and root['children'] == original['children'], root
    return saved


def exercise(context, errors):
    page, subject = open_map(context, document(), errors)
    # The formula comes from the field. Opening the editor must never edit that projection.
    expect(subject.locator('.math-node-view .katex .mfrac'),
           'default lens view should typeset the power field').to_be_visible()
    subject.dblclick()
    editor = page.locator('.node-editor textarea')
    expect(editor).to_have_value(BODY)
    editor.fill(UPDATED)
    editor.press('Enter')
    expect(editor).not_to_be_visible()
    expect(subject.locator('.math-node-view .mfrac')).to_be_visible()

    choose(page, subject, 'fields')
    table = subject.locator('.linked-table')
    expect(table).to_be_visible()
    expect(table).to_contain_text('光焦度')
    expect(table).to_contain_text(POWER)
    expect(table).to_contain_text(UPDATED)
    autosaved(page, 'fields')
    choose(page, subject, 'program')
    expect(subject.locator('.cbv-code')).to_have_text(UPDATED)
    expect(subject.locator('.cbv-lang')).to_contain_text('Python')
    autosaved(page, 'program')
    page.keyboard.press('F2')
    expect(editor).to_have_value(UPDATED)
    editor.press('Escape')
    expect(editor).not_to_be_visible()
    expect(subject.locator('.cbv-code')).to_have_text(UPDATED)
    choose(page, subject, 'description')
    expect(subject.locator('.node-markdown-body strong')).to_have_text('Revised lens')
    choose(page, subject, 'raw')
    expect(subject.locator('.entity-source')).to_have_text(UPDATED)
    saved = autosaved(page, 'raw')
    page.close()

    # Reopen from the actual serialized host RPC payload with a fresh webview.
    page, subject = open_map(context, saved, errors)
    expect(subject.locator('.entity-source')).to_have_text(UPDATED)
    choose(page, subject, '')
    expect(subject.locator('.math-node-view .mfrac')).to_be_visible()
    autosaved(page, '')

    # A node following its type should redraw immediately after a new default is published.
    choices = SCHEMA['entityViews']
    refreshed = dict(SCHEMA, entityViews=choices[1:] + choices[:1])
    page.evaluate("""schema => window.dispatchEvent(new MessageEvent('message', {
        data: {__onelookHost:true, typeCatalog:[schema]}
    }))""", refreshed)
    expect(subject.locator('.linked-table')).to_contain_text(POWER)
    page.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('vsix', type=Path)
    args = parser.parse_args()
    errors = []
    with ZipFile(args.vsix) as archive, sync_playwright() as pw:
        def serve(route):
            parsed = urlsplit(route.request.url)
            if (parsed.scheme, parsed.netloc) != (origin.scheme, origin.netloc):
                errors.append('Unexpected network access outside the VSIX')
                return route.abort()
            path = 'extension/dist/map/' + parsed.path.lstrip('/')
            try:
                body = archive.read(path)
            except KeyError:
                return route.fulfill(status=404, body='')
            return route.fulfill(body=body, content_type=mimetypes.guess_type(path)[0] or 'application/octet-stream')

        origin = urlsplit(ORIGIN)
        browser = pw.chromium.launch(args=['--use-mock-keychain', '--password-store=basic',
                                           '--disable-background-networking', '--disable-sync'])
        try:
            context = browser.new_context(offline=True, viewport={'width': 1440, 'height': 960},
                                          service_workers='block')
            context.route('**/*', serve)
            exercise(context, errors)
            assert not errors, errors
            print('PASS: five display choices, double-click and F2, autosave, reopen and live default update')
        finally:
            browser.close()


if __name__ == '__main__':
    main()
