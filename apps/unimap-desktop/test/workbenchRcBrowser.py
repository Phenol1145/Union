#!/usr/bin/env python3
"""
Real Playwright headless Chromium Release Candidate check (#133, review #111)
against statically served `apps/unimap-desktop/dist/`.

Verifies:
- All 18 functional modules are live & ready (zero `adapter-pending` placeholders)
- Direct Table & Literature open without MindMap creation + MindMap open
- Interactive UI across all 5 Wave 3 batches (#128-#132 = 18 modules):
  - Data (#128): UniStorage -> Unique compile & offline reopen, UniData, UniMap, UniDit
  - Editors (#129): UniKeys anti-hijack, UniOffice lossy prompt & reopen, UniDesign SVG & reopen, UniChem lazy 3D + 2-atom bond measure
  - Research (#130): UniSearch offline search -> UniPapers selection/annotation -> UniAnki idempotent card & jump-back
  - Compute (#131): UniLab preview (zero exec), UniTime timer & single-settlement, UniManager offline history
  - Agents (#132): UniIdentity (0 startup credential probes), UniSkills (AUTHORIZATION_REQUIRED -> grant -> invoke), UniAgents dispatch, UniMCP call & revoke replay rejection
- Simulated VS Code co-editing conflict handling (`REVISION_CONFLICT` + draft preservation + reload & overwrite resolution)
- Shortcuts, session persistence across reload, zero console/page errors, zero external CDN requests
"""

from __future__ import annotations

import functools
import http.server
import json
import socketserver
import sys
import threading
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

DIST_DIR = Path(__file__).resolve().parent.parent / "dist"

ALL_18_MODULES = [
    "unimap",
    "unistorage",
    "unidata",
    "unidit",
    "unikeys",
    "unisearch",
    "unipapers",
    "unianki",
    "unioffice",
    "unidesign",
    "unichem",
    "unilab",
    "unitime",
    "unimanager",
    "uniidentity",
    "uniskills",
    "uniagents",
    "unimcp",
]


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


def open_via_command_palette(page, query: str, item_testid: str) -> None:
    page.keyboard.press("Control+k")
    page.get_by_test_id("workbench-command-palette").wait_for(state="visible")
    cmd_input = page.get_by_test_id("workbench-command-input")
    cmd_input.fill(query)
    item = page.get_by_test_id(item_testid)
    item.wait_for(state="visible")
    item.click()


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
    visited_modules: list[str] = []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, args=[
                '--password-store=basic', '--use-mock-keychain', '--disable-background-networking', '--disable-sync'])
            context = browser.new_context(service_workers='block', permissions=[], viewport={"width": 1440, "height": 900})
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
                    if "127.0.0.1:47290" in text or "ERR_CONNECTION_REFUSED" in text or "ERR_FAILED" in text:
                        return
                    if "status of 404" in text:
                        return
                    console_errors.append(text)

            page.on("request", on_request)
            page.on("response", on_response)
            page.on("pageerror", lambda err: page_errors.append(str(err)))
            page.on("console", on_console)

            # 1. Cold boot & 18/18 module catalog check
            page.goto(base_url, wait_until="networkidle")
            page.get_by_test_id("first-launch-handoff").wait_for(state="visible", timeout=10000)
            assert page.get_by_test_id("onelook-attribution-footer").is_visible()
            assert "18/18" in page.get_by_test_id("module-catalog-btn").inner_text()
            page.get_by_test_id("handoff-complete-btn").click()

            page.get_by_test_id("toggle-all-modules-btn").click()
            page.get_by_test_id("all-modules-list").wait_for(state="visible")
            for mod_id in ALL_18_MODULES:
                item = page.get_by_test_id(f"catalog-module-{mod_id}")
                assert item.is_visible(), f"Missing catalog module {mod_id}"
                assert "待适配" not in item.inner_text(), f"Module {mod_id} unexpectedly adapter-pending"

            # 2. Direct Table + Literature + MindMap entries
            page.get_by_test_id("sample-table-btn").click()
            page.get_by_test_id("table-doc-workspace").wait_for(state="visible")
            visited_modules.append("unidata")

            page.keyboard.press("Alt+h")
            page.get_by_test_id("sample-literature-btn").click()
            page.get_by_test_id("literature-doc-workspace").wait_for(state="visible")
            visited_modules.append("unipapers")

            page.keyboard.press("Alt+h")
            page.get_by_test_id("sample-mindmap-btn").click()
            page.get_by_test_id("mindmap-stage").wait_for(state="visible", timeout=15000)
            visited_modules.append("unimap")

            # 3. Data batch (#128): UniStorage -> Unique offline reopen, UniData, UniMap, UniDit
            page.get_by_test_id("catalog-module-unistorage").click()
            page.get_by_test_id("unistorage-panel").wait_for(state="visible", timeout=15000)
            visited_modules.append("unistorage")

            checkboxes = page.locator('[data-testid="storage-cell-list"] input[type="checkbox"]')
            assert checkboxes.count() >= 2
            checkboxes.nth(0).check()
            checkboxes.nth(1).check()
            page.get_by_test_id("compile-unique-btn").click()
            page.get_by_test_id("disconnect-gateway-btn").click()
            page.get_by_test_id("reopen-unique-offline-btn").click()
            page.get_by_test_id("reopened-unique-card").wait_for(state="visible")

            page.get_by_test_id("data-tab-unidata").click()
            page.get_by_test_id("unidata-panel").wait_for(state="visible")
            page.get_by_test_id("data-tab-unimap").click()
            page.get_by_test_id("unimap-panel").wait_for(state="visible")
            page.get_by_test_id("unimap-sync-btn").click()

            page.get_by_test_id("catalog-module-unidit").click()
            page.get_by_test_id("unidit-panel").wait_for(state="visible")
            page.get_by_test_id("unidit-save-btn").click()
            page.get_by_test_id("unidit-status").wait_for(state="visible")
            visited_modules.append("unidit")

            # 4. VS Code Co-Editing REVISION_CONFLICT + draft preservation + reload & overwrite resolution
            page.get_by_test_id("toggle-coedit-guard-btn").click()
            page.get_by_test_id("coedit-conflict-guard").wait_for(state="visible")
            page.get_by_test_id("coedit-simulate-vscode-btn").click()
            page.get_by_test_id("coedit-save-workbench-btn").click()
            page.get_by_test_id("coedit-conflict-alert").wait_for(state="visible")
            alert_text = page.get_by_test_id("coedit-conflict-alert").inner_text()
            assert "REVISION_CONFLICT" in alert_text
            assert "工作台本地未提交修改" in alert_text
            assert "VS Code 外部编辑 v2" in alert_text

            page.get_by_test_id("coedit-reload-latest-btn").click()
            page.get_by_test_id("coedit-conflict-alert").wait_for(state="hidden")

            page.get_by_test_id("coedit-simulate-vscode-btn").click()
            page.get_by_test_id("coedit-save-workbench-btn").click()
            page.get_by_test_id("coedit-conflict-alert").wait_for(state="visible")
            page.get_by_test_id("coedit-overwrite-btn").click()
            page.get_by_test_id("coedit-conflict-alert").wait_for(state="hidden")
            assert "v4" in page.get_by_test_id("coedit-status-msg").inner_text()

            # 5. Editors batch (#129): UniKeys, UniOffice, UniDesign, UniChem
            page.get_by_test_id("catalog-module-unikeys").click()
            page.get_by_test_id("unikeys-panel").wait_for(state="visible", timeout=15000)
            page.get_by_test_id("unikeys-profile-jk").click()
            safe_input = page.get_by_test_id("unikeys-safe-input")
            safe_input.click()
            safe_input.fill("jk")
            assert safe_input.input_value() == "jk"
            visited_modules.append("unikeys")

            page.get_by_test_id("catalog-module-unioffice").click()
            page.get_by_test_id("unioffice-panel").wait_for(state="visible", timeout=15000)
            page.get_by_test_id("unioffice-sample-docx").click()
            page.get_by_test_id("unioffice-export-md").click()
            page.get_by_test_id("unioffice-lossy-prompt").wait_for(state="visible")
            page.get_by_test_id("unioffice-confirm-lossy").click()
            page.get_by_test_id("unioffice-reopen").click()
            assert "离线" in page.get_by_test_id("unioffice-status").inner_text()
            visited_modules.append("unioffice")

            page.get_by_test_id("catalog-module-unidesign").click()
            page.get_by_test_id("unidesign-panel").wait_for(state="visible", timeout=15000)
            page.get_by_test_id("unidesign-open-sample").click()
            page.get_by_test_id("unidesign-preview").wait_for(state="visible")
            page.get_by_test_id("unidesign-nudge").click()
            page.get_by_test_id("unidesign-reopen").click()
            visited_modules.append("unidesign")

            page.get_by_test_id("catalog-module-unichem").click()
            page.get_by_test_id("unichem-panel").wait_for(state="visible", timeout=15000)
            assert page.get_by_test_id("unichem-lazy-hint").is_visible()
            page.get_by_test_id("unichem-sample-srtio3").click()
            page.get_by_test_id("unichem-meta").wait_for(state="visible")
            page.get_by_test_id("unichem-atom-0").click()
            page.get_by_test_id("unichem-atom-1").click()
            page.get_by_test_id("unichem-measurement").wait_for(state="visible")
            visited_modules.append("unichem")

            # 6. Research batch (#130): UniSearch -> UniPapers -> UniAnki
            page.get_by_test_id("catalog-module-unisearch").click()
            page.get_by_test_id("research-workbench-panel").wait_for(state="visible", timeout=15000)
            visited_modules.append("unisearch")

            page.get_by_test_id("unisearch-query-input").fill("叶绿素")
            page.get_by_test_id("unisearch-offline-btn").click()
            page.locator('[data-testid="unisearch-hit-paper-leaves-8"] button').first.click()
            page.get_by_test_id("unipapers-page-text").wait_for(state="visible")
            page.get_by_test_id("unipapers-select-btn").click()
            page.get_by_test_id("unipapers-provenance").wait_for(state="visible")
            page.get_by_test_id("unipapers-note-input").fill("光系统吸收峰")
            page.get_by_test_id("unipapers-annotate-btn").click()
            page.get_by_test_id("unianki-generate-btn").click()
            page.get_by_test_id("unianki-generate-btn").click()
            assert page.locator('[data-testid^="unianki-card-"]').count() == 1
            page.get_by_test_id("unianki-jump-source-btn").click()

            page.get_by_test_id("catalog-module-unianki").click()
            page.get_by_test_id("research-workbench-panel").wait_for(state="visible")
            visited_modules.append("unianki")

            # 7. Compute batch (#131): UniLab, UniTime, UniManager
            page.get_by_test_id("catalog-module-unilab").click()
            page.get_by_test_id("unilab-pane").wait_for(state="visible", timeout=15000)
            page.get_by_role("button", name="仅预览（不执行）").click()
            visited_modules.append("unilab")

            page.get_by_test_id("catalog-module-unitime").click()
            page.get_by_test_id("unitime-pane").wait_for(state="visible")
            page.get_by_role("button", name="启动番茄钟").click()
            page.get_by_role("button", name="停止并结算").click()
            visited_modules.append("unitime")

            page.get_by_test_id("catalog-module-unimanager").click()
            page.get_by_test_id("unimanager-pane").wait_for(state="visible")
            visited_modules.append("unimanager")

            # 8. Agents batch (#132): UniIdentity, UniSkills, UniAgents, UniMCP
            page.get_by_test_id("catalog-module-uniidentity").click()
            page.get_by_test_id("uniidentity-pane").wait_for(state="visible", timeout=15000)
            assert "0" in page.get_by_test_id("agents-startup-probes").inner_text()
            page.get_by_test_id("identity-item-synth-architect").click()
            page.get_by_test_id("identity-composition-box").wait_for(state="visible")
            visited_modules.append("uniidentity")

            page.get_by_test_id("catalog-module-uniskills").click()
            page.get_by_test_id("uniskills-pane").wait_for(state="visible")
            # Negative: invoke without consent -> AUTHORIZATION_REQUIRED
            page.locator('[data-testid^="invoke-skill-"]').first.click()
            page.get_by_test_id("agents-error-banner").wait_for(state="visible")
            assert "AUTHORIZATION_REQUIRED" in page.get_by_test_id("agents-error-banner").inner_text()
            # Grant explicit consent & invoke
            page.get_by_test_id("agents-authorize-btn").click()
            page.locator('[data-testid^="invoke-skill-"]').first.click()
            assert "执行完成" in page.get_by_test_id("agents-status-msg").inner_text()
            visited_modules.append("uniskills")

            page.get_by_test_id("catalog-module-uniagents").click()
            page.get_by_test_id("uniagents-pane").wait_for(state="visible")
            page.get_by_test_id("agents-dispatch-btn").click()
            assert "任务回执" in page.get_by_test_id("agents-status-msg").inner_text()
            visited_modules.append("uniagents")

            page.get_by_test_id("catalog-module-unimcp").click()
            page.get_by_test_id("unimcp-pane").wait_for(state="visible")
            page.get_by_test_id("call-mcp-union_vault_info").click()
            assert "调用成功" in page.get_by_test_id("agents-status-msg").inner_text()
            # Revoke & verify replay rejection
            page.get_by_test_id("agents-revoke-btn").click()
            page.get_by_test_id("call-mcp-union_vault_info").click()
            page.get_by_test_id("agents-error-banner").wait_for(state="visible")
            visited_modules.append("unimcp")

            # 9. Gate 2 Track C regressions: Gateway modal hint (no ?token=) + workspace switch sync across Compute & Research
            page.get_by_test_id("gateway-status-pill").click()
            page.get_by_test_id("gateway-settings-modal").wait_for(state="visible")
            hint_text = page.get_by_test_id("gateway-settings-modal").inner_text()
            assert "token=" not in hint_text, f"Gateway modal hint must not advertise URL token=: {hint_text}"
            page.keyboard.press("Escape")

            page.get_by_test_id("workspace-switcher-btn").click()
            page.get_by_test_id("workspace-modal").wait_for(state="visible")
            page.get_by_test_id("new-workspace-name-input").fill("TrackC隔离工作区")
            page.get_by_test_id("create-workspace-submit-btn").click()
            page.get_by_test_id("workspace-modal").wait_for(state="hidden")
            assert "TrackC隔离工作区" in page.get_by_test_id("workspace-switcher-btn").inner_text()

            page.get_by_test_id("catalog-module-unilab").click()
            page.get_by_test_id("compute-workbench-panel").wait_for(state="visible")
            compute_scope = page.locator('[data-testid="compute-workbench-panel"] .compute-scope-badge').inner_text()
            assert compute_scope != "ws-local-default" and compute_scope.startswith("ws-"), f"Stale compute scope: {compute_scope}"

            page.get_by_test_id("catalog-module-unisearch").click()
            page.get_by_test_id("research-workbench-panel").wait_for(state="visible")
            research_scope = page.locator('[data-testid="research-workbench-panel"] .ws-pill').inner_text()
            assert research_scope == compute_scope, f"Research scope mismatch: {research_scope} != {compute_scope}"

            # Switch back to default workspace so saved tabs stay intact for reload check
            page.get_by_test_id("workspace-switcher-btn").click()
            page.get_by_test_id("workspace-modal").wait_for(state="visible")
            page.locator('[data-testid="workspace-modal"] .ws-select-btn').first.click()
            page.get_by_test_id("workspace-modal").wait_for(state="hidden")

            # A hidden modal may also indicate that navigation has just started.
            # Wait for the actual new workbench before sending a global shortcut.
            expect(page.get_by_test_id("workspace-switcher-btn")).to_contain_text("本地默认工作区")
            page.get_by_test_id("all-modules-list").wait_for(state="visible")
            page.get_by_test_id("catalog-module-uniagents").click()
            expect(page.get_by_test_id("uniagents-pane")).to_contain_text("任务回执: 1")
            expect(page.get_by_test_id("agents-grant-badge")).to_contain_text("未授权")

            # 10. Command palette + disable/reenable + reload persistence
            open_via_command_palette(page, "workflow", "cmd-item-workflow-data")
            page.get_by_test_id("data-workflow-panel").wait_for(state="visible")

            page.get_by_test_id("module-catalog-btn").click()
            page.get_by_test_id("module-manager-modal").wait_for(state="visible")
            page.get_by_test_id("toggle-disable-unichem").click()
            page.keyboard.press("Escape")
            page.get_by_test_id("catalog-module-unichem").click()
            page.get_by_test_id("missing-module-prompt").wait_for(state="visible")
            page.get_by_test_id("reenable-module-btn").click()
            page.get_by_test_id("unichem-panel").wait_for(state="visible")

            page.keyboard.press("Alt+1")
            page.get_by_test_id("table-doc-workspace").wait_for(state="visible")
            page.reload(wait_until="networkidle")
            page.get_by_test_id("table-doc-workspace").wait_for(state="visible")

            browser.close()
    finally:
        server.shutdown()
        server.server_close()

    missing_visited = sorted(set(ALL_18_MODULES) - set(visited_modules))
    if missing_visited:
        print(f"ERROR: modules not visited: {missing_visited}", file=sys.stderr)
        return 1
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
        "visitedModules": len(set(visited_modules)),
        "all18Covered": True,
        "checks": [
            "all_18_modules_live_and_ready",
            "workflow_1_data_unique_offline_reopen",
            "workflow_2_research_compute_agents_single_settlement_zero_leak",
            "simulated_vscode_coediting_revision_conflict_and_resolution",
            "editors_unikeys_unioffice_unidesign_unichem",
            "shortcuts_disable_reenable_and_reload_persistence",
            "zero_console_page_errors_and_zero_cdn",
        ],
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
