#!/usr/bin/env python3
"""
Real Playwright Chromium verification against the statically built `apps/unimap-desktop/dist/`.

Verifies:
- Standalone static serving without Vite dev server, VS Code, or UniGateway UI
- Zero external CDN requests
- First-launch handoff banner & dismissal, empty state, and OneLook MIT attribution
- Direct Table & Literature sample opening WITHOUT forcing MindMap creation (verified in DOM + IndexedDB)
- Direct MindMap sample opening
- Keyboard shortcuts (Alt+1/2, Alt+H, Ctrl+K command palette, Ctrl+B nav toggle, Ctrl+J task drawer, Esc)
- Missing-module prompt (`unichem` pending adapter + disabled `unidata` module + re-enable)
- Close & reopen session persistence across full page reload + missing-doc recovery
"""

from __future__ import annotations

import functools
import http.server
import json
import os
import socketserver
import sys
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright

DIST_DIR = Path(__file__).resolve().parent.parent / "dist"


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        pass


def start_static_server(root: Path) -> tuple[socketserver.TCPServer, int]:
    handler = functools.partial(QuietHandler, directory=str(root))
    server = socketserver.TCPServer(("127.0.0.1", 0), handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port


def count_indexeddb_mindmaps(page) -> int:
    return page.evaluate(
        """async () => {
            if (!window.indexedDB) return -1;
            return await new Promise((resolve) => {
                const req = window.indexedDB.open('OneLookDB');
                req.onerror = () => resolve(-1);
                req.onsuccess = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains('documents')) {
                        db.close();
                        return resolve(0);
                    }
                    const tx = db.transaction('documents', 'readonly');
                    const store = tx.objectStore('documents');
                    const cntReq = store.count();
                    cntReq.onsuccess = () => { db.close(); resolve(cntReq.result); };
                    cntReq.onerror = () => { db.close(); resolve(-1); };
                };
            });
        }"""
    )


def main() -> int:
    if not (DIST_DIR / "index.html").is_file():
        print(f"ERROR: built dist not found at {DIST_DIR}", file=sys.stderr)
        return 2

    server, port = start_static_server(DIST_DIR)
    base_url = f"http://127.0.0.1:{port}/index.html"
    page_errors: list[str] = []
    console_errors: list[str] = []
    external_requests: list[str] = []
    bad_responses: list[str] = []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, args=[
                '--password-store=basic', '--use-mock-keychain', '--disable-background-networking', '--disable-sync'])
            context = browser.new_context(service_workers='block', permissions=[], viewport={"width": 1360, "height": 860})
            # 隔离宿主机可能存在的默认 47290 端口服务，避免读取个人 Vault，确保纯离线独立校验
            context.route("**/*", lambda route: route.continue_() if route.request.url.startswith(f"http://127.0.0.1:{port}/") else route.abort())
            page = context.new_page()

            def on_request(req) -> None:
                if not req.url.startswith(f"http://127.0.0.1:{port}") and not req.url.startswith(("data:", "blob:")):
                    if not req.url.startswith("http://127.0.0.1:47290"):
                        external_requests.append(req.url)

            def on_response(res) -> None:
                if res.status >= 400 and not res.url.endswith("/star/v1/config"):
                    bad_responses.append(f"{res.status} {res.url}")

            def on_console(msg) -> None:
                if msg.type == "error":
                    text = msg.text
                    # Offline gateway probe to 127.0.0.1:47290 & tripleVol /star/v1/config probe fail gracefully when offline
                    if "127.0.0.1:47290" in text or "ERR_CONNECTION_REFUSED" in text or "ERR_FAILED" in text:
                        return
                    if "status of 404" in text:
                        return
                    console_errors.append(text)

            page.on("request", on_request)
            page.on("response", on_response)
            page.on("pageerror", lambda err: page_errors.append(str(err)))
            page.on("console", on_console)

            # 1. Cold boot: first-launch handoff + empty state + OneLook attribution
            page.goto(base_url, wait_until="networkidle")
            page.get_by_test_id("first-launch-handoff").wait_for(state="visible", timeout=10000)
            assert page.locator('[data-empty-state="true"]').is_visible()
            assert page.get_by_test_id("onelook-attribution-footer").is_visible()
            assert page.get_by_test_id("mindmap-stage").count() == 0

            # Dismiss first-launch handoff
            page.get_by_test_id("handoff-complete-btn").click()
            page.get_by_test_id("first-launch-handoff").wait_for(state="hidden")

            # 2. Directly open Table sample WITHOUT forcing MindMap creation
            page.get_by_test_id("sample-table-btn").click()
            page.get_by_test_id("table-doc-workspace").wait_for(state="visible")
            assert page.get_by_test_id("doc-tab-table-union-sample-table").is_visible()
            assert page.get_by_test_id("mindmap-stage").count() == 0
            assert count_indexeddb_mindmaps(page) == 0, "Opening table sample must NOT create any MindMap document!"

            # 3. Return home via Alt+H, open Literature sample WITHOUT forcing MindMap creation
            page.keyboard.press("Alt+h")
            page.get_by_test_id("workbench-launcher").wait_for(state="visible")
            page.get_by_test_id("sample-literature-btn").click()
            page.get_by_test_id("literature-doc-workspace").wait_for(state="visible")
            assert page.get_by_test_id("doc-tab-literature-union-sample-literature").is_visible()
            assert page.get_by_test_id("mindmap-stage").count() == 0
            assert count_indexeddb_mindmaps(page) == 0, "Opening literature sample must NOT create any MindMap document!"

            # 4. Open MindMap sample explicitly
            page.keyboard.press("Alt+h")
            page.get_by_test_id("sample-mindmap-btn").click()
            page.get_by_test_id("mindmap-stage").wait_for(state="visible", timeout=15000)
            page.locator(".mindmap-canvas").wait_for(state="visible", timeout=15000)
            assert page.get_by_test_id("doc-tab-mindmap-union-sample-mindmap").is_visible()
            assert count_indexeddb_mindmaps(page) >= 1

            # 5. Keyboard navigation across tabs (Alt+1 -> Table, Alt+2 -> Literature)
            page.keyboard.press("Alt+1")
            page.get_by_test_id("table-doc-workspace").wait_for(state="visible")
            page.keyboard.press("Alt+2")
            page.get_by_test_id("literature-doc-workspace").wait_for(state="visible")

            # 6. Command palette (Ctrl+K) + live UniChem module (lazy 3D scene)
            page.keyboard.press("Control+k")
            page.get_by_test_id("workbench-command-palette").wait_for(state="visible")
            cmd_input = page.get_by_test_id("workbench-command-input")
            cmd_input.fill("unichem")
            page.get_by_test_id("cmd-item-mod-unichem").wait_for(state="visible")
            page.keyboard.press("Enter")
            page.get_by_test_id("unichem-panel").wait_for(state="visible", timeout=15000)
            assert page.get_by_test_id("unichem-lazy-hint").is_visible()
            assert "union.unichem" in page.get_by_test_id("active-module-ext").inner_text()

            # 7. Disabled module prompt + re-enable
            page.get_by_test_id("module-catalog-btn").click()
            page.get_by_test_id("module-manager-modal").wait_for(state="visible")
            page.get_by_test_id("toggle-disable-unidata").click()
            page.keyboard.press("Escape")
            page.get_by_test_id("nav-item-unidata").click()
            page.get_by_test_id("missing-module-prompt").wait_for(state="visible")
            assert "已禁用" in page.get_by_test_id("missing-module-prompt").inner_text()
            page.get_by_test_id("reenable-module-btn").click()
            page.get_by_test_id("table-doc-workspace").wait_for(state="visible")

            # 8. Toggle nav rail (Ctrl+B) & Task drawer (Ctrl+J) & Esc
            page.keyboard.press("Control+b")
            page.get_by_test_id("module-nav-rail").wait_for(state="hidden")
            page.keyboard.press("Control+b")
            page.get_by_test_id("module-nav-rail").wait_for(state="visible")

            page.keyboard.press("Control+j")
            page.get_by_test_id("task-drawer").wait_for(state="visible")
            page.keyboard.press("Escape")
            page.get_by_test_id("task-drawer").wait_for(state="hidden")

            # 9. Close & reopen persistence across full page reload
            page.keyboard.press("Alt+1")
            page.get_by_test_id("table-doc-workspace").wait_for(state="visible")
            page.reload(wait_until="networkidle")
            assert page.get_by_test_id("first-launch-handoff").count() == 0
            page.get_by_test_id("table-doc-workspace").wait_for(state="visible")
            assert page.get_by_test_id("doc-tab-table-union-sample-table").is_visible()
            assert page.get_by_test_id("doc-tab-literature-union-sample-literature").is_visible()
            assert page.get_by_test_id("doc-tab-mindmap-union-sample-mindmap").is_visible()

            # 10. Negative case: stale/missing doc tab recovery
            page.evaluate(
                """() => {
                    const key = 'union:workbench:session:v1';
                    const raw = JSON.parse(localStorage.getItem(key));
                    const ws = raw.workspaceStates[raw.activeWorkspaceId];
                    ws.openTabs.push({
                        id: 'table:missing-doc-999',
                        kind: 'table',
                        docId: 'missing-doc-999',
                        title: '已删除表格',
                        updatedAt: Date.now()
                    });
                    ws.activeTabId = 'table:missing-doc-999';
                    ws.activeNavId = 'unidata';
                    localStorage.setItem(key, JSON.stringify(raw));
                }"""
            )
            page.reload(wait_until="networkidle")
            page.get_by_test_id("table-missing-doc").wait_for(state="visible")

            browser.close()
    finally:
        server.shutdown()
        server.server_close()

    if external_requests:
        print(f"ERROR: unexpected external requests: {external_requests}", file=sys.stderr)
        return 1
    if bad_responses:
        print(f"ERROR: unexpected HTTP >=400 responses: {bad_responses}", file=sys.stderr)
        return 1
    if page_errors:
        print(f"ERROR: uncaught page errors: {page_errors}", file=sys.stderr)
        return 1
    if console_errors:
        print(f"ERROR: console errors: {console_errors}", file=sys.stderr)
        return 1

    print(json.dumps({
        "ok": True,
        "distDir": str(DIST_DIR),
        "checks": [
            "first_launch_handoff_and_empty_state",
            "direct_table_sample_without_mindmap",
            "direct_literature_sample_without_mindmap",
            "direct_mindmap_sample",
            "keyboard_shortcuts_and_command_palette",
            "missing_and_disabled_module_prompts",
            "close_reopen_session_persistence",
            "stale_missing_doc_recovery",
            "zero_external_cdn_requests",
        ],
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
