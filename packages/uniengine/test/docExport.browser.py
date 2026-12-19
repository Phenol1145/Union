"""Reopen just the published files, outside the host, without scripts or network."""
from pathlib import Path
from subprocess import run
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright

fixture = Path(__file__).with_name('docExport.fixture.mjs')
with TemporaryDirectory(prefix='union-delivery-') as tmp, sync_playwright() as p:
    root = Path(tmp)
    run(['node', str(fixture), tmp], check=True)
    (root / 'HOST_ONLY').rename(root / 'detached')
    files = root / 'out'
    assert sorted(f.name for f in files.iterdir()) == ['report.html', 'report.svg']
    for file in files.iterdir():
        data = file.read_text()
        assert all(word not in data for word in ['HOST_ONLY', 'SENTINEL', 'sampleImage', 'sample-table', 'field-0', tmp])

    browser = p.chromium.launch(headless=True, chromium_sandbox=True)
    try:
        context = browser.new_context(offline=True, java_script_enabled=False, service_workers='block')
        page = context.new_page()
        requests = []
        page.on('request', lambda req: requests.append(req.url) if req.url.startswith(('http:', 'https:')) else None)
        page.goto((files / 'report.html').as_uri())
        assert page.locator('table th').all_text_contents() == ['编号', '编号']
        assert page.locator('table td').all_text_contents() == ['0', '007']
        assert page.locator('pre code').text_content() == '  A\r\n\r\nB\r\n'
        assert page.locator('img').evaluate('i => i.complete && i.naturalWidth') == 1
        assert page.locator('summary').text_content().startswith('A–B–C–D')
        assert not page.locator('.answer').is_visible()
        page.locator('summary').press('Enter')
        assert page.locator('.answer').is_visible()
        assert '−45.00°' in page.locator('.answer').text_content()
        assert page.locator('.angle svg path').count() >= 2
        page.locator('summary').press('Space')
        assert not page.locator('.answer').is_visible()
        page.goto((files / 'report.svg').as_uri())
        assert not page.locator('parsererror, script, foreignObject').count()
        assert page.locator('image').get_attribute('href').startswith('data:image/png;base64,')
        for word in ['A–B–C–D', '−45.00°', '编号', '007']:
            assert word in page.locator('svg').first.text_content()
        assert page.locator('.question').is_visible() and page.locator('.answer').is_visible()
        assert page.evaluate("""() => {
          const canvas = document.documentElement.getBoundingClientRect()
          return [...document.querySelectorAll('text')].every(node => {
            if (!node.textContent) return true
            const r = node.getBoundingClientRect()
            return r.left >= canvas.left && r.top >= canvas.top && r.right <= canvas.right && r.bottom <= canvas.bottom
          })
        }""")
        assert not requests, requests
        print('Chromium', browser.version, 'offline HTML and SVG passed, no external requests')
    finally:
        browser.close()
