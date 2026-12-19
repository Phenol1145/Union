"""Optional reader test. It needs only the four files and a local Playwright Chromium."""
from pathlib import Path
import sys

from playwright.sync_api import sync_playwright

delivery = Path(sys.argv[1]).resolve()
with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True, chromium_sandbox=True)
    try:
        context = browser.new_context(offline=True, java_script_enabled=False, service_workers='block')
        page = context.new_page()
        external = []
        page.on('request', lambda r: external.append(r.url) if r.url.startswith(('http:', 'https:')) else None)
        for name in ['report.html', 'quiz.html', 'report.svg', 'quiz.svg']:
            page.goto((delivery / name).as_uri())
            assert not page.locator('parsererror, script, foreignObject').count()
            if name == 'quiz.html':
                assert not page.locator('.answer').is_visible()
                page.locator('summary').press('Enter')
                assert page.locator('.answer').is_visible()
            if name == 'quiz.svg':
                assert page.locator('.question').is_visible() and page.locator('.answer').is_visible()
            if name.endswith('.svg'):
                assert page.evaluate("""() => {
                  const canvas = document.documentElement.getBoundingClientRect()
                  return [...document.querySelectorAll('text')].every(node => {
                    if (!node.textContent) return true
                    const r = node.getBoundingClientRect()
                    return r.left >= canvas.left && r.top >= canvas.top &&
                           r.right <= canvas.right && r.bottom <= canvas.bottom
                  })
                }""")
            angle = page.locator('.angle')
            assert angle.is_visible() and angle.text_content() == '−45.00°'
            text = page.locator('body' if name.endswith('.html') else 'svg').first.text_content()
            assert '晶体 7' in text and '第 2 版' in text and text.index('A–B–C–D') < text.index('−45.00°')
        assert not external, external
        print('Chromium', browser.version, 'read all four views offline with no external requests')
    finally:
        browser.close()
