"""Check an independently built SDK bundle in a new Chromium context with offline module routes."""
from pathlib import Path
import json
import shutil
import subprocess
import tempfile
from playwright.sync_api import sync_playwright

base = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as directory, sync_playwright() as playwright:
    root = Path(directory) / "sample"
    shutil.copytree(base / "examples", root)
    subprocess.run(["node", "build.mjs", "view"], cwd=root, check=True)
    view = root / "dist/view"
    fixture = {
        "manifest": json.loads((root / "manifest.json").read_text()),
        "bundle": json.loads((view / "manifest.json").read_text()),
        "source": (view / "view.js").read_text(),
    }
    modules = {
        "entry": base / "src",
        "sdk": base / "node_modules/@uni/view-sdk/dist",
        "contract": base / "node_modules/@uni/platform-contracts/dist",
    }
    def route(request):
        path = request.request.url.removeprefix("https://view.test/")
        if not path:
            request.fulfill(content_type="text/html", body="""
              <script type="importmap">{"imports":{"@uni/view-sdk":"/sdk/index.js",
                "@uni/platform-contracts":"/contract/index.js"}}</script>
              <main></main>""")
        else:
            kind, _, file = path.partition("/")
            if kind in modules and Path(file).name == file:
                request.fulfill(content_type="application/javascript", body=(modules[kind] / file).read_text())
            else:
                request.abort()
    browser = playwright.chromium.launch()
    page = browser.new_page()
    page.set_default_timeout(3000)
    page.route("**/*", route)
    page.goto("https://view.test/")
    page.evaluate("""async ({manifest, bundle, source}) => {
      const { createEntry } = await import('/entry/index.mjs')
      const { createOperationViews } = await import('/entry/view.mjs')
      const host = createOperationViews()
      window.calls = []
      window.confirmed = false
      window.results = []
      const target = document.querySelector('main')
      window.mount = async connected => {
        const entry = createEntry({ entry: 'vscode', manifests: [manifest],
          allow: ['notes.read.v1','notes.write.v1'],
          session: connected ? {entry: 'vscode', async call(req) {
            calls.push(req.method)
            return req.method === 'readNote' ? 'text' : true
          }} : undefined })
        window.view = await host.mount(target, {
          manifest: bundle, source, approval: {
            id: 'example.operations', version: '1.0.0', sha256: bundle.sha256, allow: ['selection.emit']
          }, entry, actions: [
            { id: 'notes.read.v1', label: 'Read', params: { key: 'n' } },
            { id: 'notes.write.v1', label: 'Write', params: { key: 'n', text: 'edit' } }
          ],
          confirm: async () => confirmed,
          onResult: (id, value) => results.push(value),
          onError: error => results.push(error.code)
        })
      }
      await mount(false)
    }""", fixture)
    assert "不可用" in page.locator("main").inner_text()
    page.evaluate("view.dispose()")
    for cycle in range(2):
        page.evaluate("mount(true)")
        panel = page.frame_locator("iframe")
        panel.get_by_text("Read").click()
        page.wait_for_function("n => calls.length === n", arg=2 * cycle + 1)
        page.evaluate("window.confirmed = false")
        panel.get_by_text("Write").click()
        page.wait_for_function("n => results.length === n", arg=3 * cycle + 2)
        assert page.evaluate("results.at(-1)") == "FORBIDDEN"
        page.evaluate("window.confirmed = true")
        panel.get_by_text("Write").click()
        page.wait_for_function("n => calls.length === n", arg=2 * cycle + 2)
        page.evaluate("view.dispose()")
        assert page.locator("iframe").count() == 0
    assert page.evaluate("calls") == ["readNote", "writeNote", "readNote", "writeNote"]
    browser.close()
    print("Independent view, missing provider, host confirmation and remount passed")
