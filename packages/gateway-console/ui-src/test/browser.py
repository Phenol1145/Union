"""Standalone UniGateway UI Playwright acceptance test using isolated dist-ui and synthetic responses."""
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import shutil
import tempfile
import threading
import time
from playwright.sync_api import sync_playwright

DIST_UI = Path(__file__).resolve().parents[2] / "dist-ui"

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
}

PROFILES = {
    "knowledge": ["unidataengine"],
    "research": ["unidataengine", "uniflowengine"],
    "automation": ["uniflowengine"],
}

CATALOG = [
    {
        "id": "unidataengine",
        "version": "2.0.0",
        "kind": "runtime",
        "publisher": "union",
        "permissions": ["read", "write"],
        "dependencies": {},
        "bytes": 1024 * 1024 * 4,
    },
    {
        "id": "uniflowengine",
        "version": "2.0.0",
        "kind": "runtime",
        "publisher": "union",
        "permissions": ["network", "execute"],
        "dependencies": {},
        "bytes": 1024 * 1024 * 3,
    },
]


class SyntheticState:
    def __init__(self, static_root: Path):
        self.static_root = static_root
        self.scenario = "disconnected"
        self.delay_actions = {}
        self.installed = []
        self.grants = []
        self.history = [{"at": int(time.time() * 1000), "event": "bootstrap", "code": "OK"}]
        self.nonce = "synthetic-nonce-1"
        self.session_token = "synthetic-browser-session-1"

    def status_payload(self):
        if self.scenario == "version-incompatible":
            return 200, {
                "status": "ready",
                "instanceId": "inst-synth-1",
                "pid": 1001,
                "apiVersion": 2,
                "supportedApiVersions": [2],
                "mode": "with-ui",
                "uiAttached": True,
                "profiles": PROFILES,
                "installed": [],
                "catalog": CATALOG,
                "engines": [],
                "routes": [],
                "grants": [],
                "remote": [],
                "history": self.history,
            }

        if self.scenario == "engine-not-installed":
            return 200, {
                "status": "ready",
                "instanceId": "inst-synth-1",
                "pid": 1001,
                "apiVersion": 1,
                "supportedApiVersions": [1],
                "mode": "with-ui",
                "uiAttached": True,
                "profiles": PROFILES,
                "installed": [],
                "catalog": CATALOG,
                "catalogError": None,
                "engines": [
                    {"id": "unidataengine", "status": "not-installed", "alive": False, "ready": False},
                    {"id": "uniflowengine", "status": "not-installed", "alive": False, "ready": False},
                ],
                "routes": [],
                "grants": [],
                "remote": [],
                "history": self.history,
                "capabilities": {"management:read": {"available": True}},
            }

        if self.scenario == "degraded":
            return 200, {
                "status": "degraded",
                "instanceId": "inst-synth-1",
                "pid": 1001,
                "apiVersion": 1,
                "supportedApiVersions": [1],
                "mode": "with-ui",
                "uiAttached": True,
                "profiles": PROFILES,
                "installed": [{"id": "unidataengine", "kind": "runtime", "version": "2.0.0", "previous": "1.99.0"}],
                "catalog": CATALOG,
                "catalogError": "INVALID_RELEASE",
                "engines": [
                    {
                        "id": "unidataengine",
                        "status": "degraded",
                        "alive": True,
                        "ready": False,
                        "version": "2.0.0",
                        "pending": 0,
                        "restarts": 1,
                        "capabilities": {
                            "library": {"available": True},
                            "lean": {
                                "available": False,
                                "reason": "Lean 4.36.0 toolchain missing",
                                "recovery": "安装 Lean 4.36.0 后重试类型校验",
                            },
                        },
                    },
                    {"id": "uniflowengine", "status": "not-installed", "alive": False, "ready": False},
                ],
                "routes": [
                    {
                        "id": "storage.resources.search",
                        "ns": "storage.resources",
                        "method": "search",
                        "contractVersion": "1.0.0",
                        "provider": "unidataengine",
                        "entries": ["workflow"],
                        "permissions": ["read"],
                    }
                ],
                "grants": self.grants,
                "remote": [{"id": "lab-remote", "connected": False, "attached": False}],
                "history": self.history,
                "capabilities": {"management:read": {"available": True}},
            }

        # connected
        return 200, {
            "status": "ready",
            "instanceId": "inst-synth-1",
            "pid": 1001,
            "apiVersion": 1,
            "supportedApiVersions": [1],
            "mode": "with-ui",
            "uiAttached": True,
            "profiles": PROFILES,
            "installed": [{"id": "unidataengine", "kind": "runtime", "version": "2.0.0", "previous": "1.99.0"}],
            "catalog": CATALOG,
            "catalogError": None,
            "engines": [
                {
                    "id": "unidataengine",
                    "status": "ready",
                    "alive": True,
                    "ready": True,
                    "version": "2.0.0",
                    "pending": 0,
                    "restarts": 0,
                    "capabilities": {"library": {"available": True}, "lean": {"available": True}},
                },
                {"id": "uniflowengine", "status": "not-installed", "alive": False, "ready": False},
            ],
            "routes": [
                {
                    "id": "storage.resources.search",
                    "ns": "storage.resources",
                    "method": "search",
                    "contractVersion": "1.0.0",
                    "provider": "unidataengine",
                    "entries": ["workflow"],
                    "permissions": ["read"],
                }
            ],
            "grants": self.grants,
            "remote": [{"id": "lab-remote", "connected": True, "attached": False}],
            "history": self.history,
            "capabilities": {"management:read": {"available": True}},
        }


def make_handler(state: SyntheticState):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def _send_json(self, code, payload):
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            rel = "index.html" if self.path == "/" else self.path.lstrip("/").split("?")[0]
            target = (state.static_root / rel).resolve()
            if not str(target).startswith(str(state.static_root.resolve())) or not target.is_file():
                self._send_json(404, {"error": "NOT_FOUND"})
                return
            data = target.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", MIME.get(target.suffix, "application/octet-stream"))
            self.send_header("Cache-Control", "no-store")
            self.send_header(
                "Content-Security-Policy",
                "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
            )
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            raw_body = self.rfile.read(length) if length else b"{}"
            auth = self.headers.get("Authorization", "")

            if self.path == "/session":
                if auth == "Bearer " + state.nonce:
                    self._send_json(200, {"token": state.session_token})
                else:
                    self._send_json(401, {"error": "UNAUTHORIZED"})
                return

            if auth != "Bearer " + state.session_token:
                self._send_json(401, {"error": "UNAUTHORIZED"})
                return

            if self.path != "/manage":
                self._send_json(404, {"error": "NOT_FOUND"})
                return

            req = json.loads(raw_body.decode("utf-8"))
            action = req.get("action")
            args = req.get("args") or []

            delay = state.delay_actions.get(action, 0)
            if delay:
                time.sleep(delay)

            if state.scenario == "disconnected":
                self._send_json(503, {"error": "HTTP_ERROR"})
                return
            if state.scenario == "unauthorized":
                self._send_json(401, {"error": "UNAUTHORIZED"})
                return
            if state.scenario == "version-incompatible-err":
                self._send_json(426, {"error": "UNSUPPORTED_API_VERSION", "details": {"supportedVersions": [2]}})
                return

            if action == "status":
                code, payload = state.status_payload()
                self._send_json(code, payload)
                return

            if action == "plan":
                self._send_json(
                    200,
                    {
                        "id": "plan-synth-1",
                        "mode": "install",
                        "bytes": 4 * 1024 * 1024,
                        "affected": ["unidataengine"],
                        "changes": [
                            {
                                "id": "unidataengine",
                                "from": None,
                                "to": "2.0.0",
                                "dependencies": {},
                                "permissions": ["read", "write"],
                            }
                        ],
                    },
                )
                return

            if action == "apply":
                state.scenario = "connected"
                state.history.insert(0, {"at": int(time.time() * 1000), "event": "apply", "code": "OK", "id": "unidataengine"})
                _, payload = state.status_payload()
                self._send_json(200, payload)
                return

            if action == "probe":
                if state.scenario == "restricted-action":
                    self._send_json(403, {"error": "LOCAL_CLI_ONLY"})
                    return
                self._send_json(200, {"alive": True, "ready": True})
                return

            if action == "grant":
                item = dict(args[0])
                item["id"] = "grant-synth-1"
                state.grants.append(item)
                self._send_json(200, {"id": item["id"]})
                return

            if action == "revoke":
                state.grants = [g for g in state.grants if g["id"] != args[0]]
                self._send_json(200, {"revoked": True})
                return

            if action == "logs":
                self._send_json(200, state.history)
                return

            self._send_json(200, {"ok": True})

    return Handler


def run_browser_acceptance():
    manifest = json.loads((DIST_UI / "manifest.json").read_text("utf-8"))
    assert manifest["id"] == "unigateway.management-ui"
    assert manifest["managementApiCompat"]["supportedVersions"] == [1]

    with tempfile.TemporaryDirectory() as tmp:
        isolated_ui = Path(tmp) / "isolated-dist-ui"
        shutil.copytree(DIST_UI, isolated_ui)

        state = SyntheticState(isolated_ui)
        server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(state))
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        origin = f"http://127.0.0.1:{port}"

        try:
            with sync_playwright() as p:
                browser = p.chromium.launch()
                page = browser.new_page(viewport={"width": 1360, "height": 880})
                page.set_default_timeout(6000)

                page_errors = []
                external_requests = []
                page.on("pageerror", lambda err: page_errors.append(str(err)))
                page.on(
                    "request",
                    lambda req: external_requests.append(req.url)
                    if not req.url.startswith(origin) and not req.url.startswith("blob:")
                    else None,
                )

                # 1. Disconnected initial state (503) — must NOT render empty table data
                state.scenario = "disconnected"
                page.goto(f"{origin}/#{state.nonce}")
                page.locator('[data-ui-state="disconnected"]').wait_for()
                assert "当前没有记录" not in page.locator("#content").inner_text()
                assert "unigateway start" in page.locator("#content").inner_text()

                # 2. Failure & Retry -> transition to engine-not-installed
                state.scenario = "engine-not-installed"
                page.get_by_role("button", name="重新连接", exact=True).click()
                page.locator('[data-ui-state="engine-not-installed"]').wait_for()
                page.get_by_text("知识管理", exact=True).wait_for()

                # 3. Long-task feedback on slow plan & apply (>650ms) -> connected
                state.delay_actions["plan"] = 0.7
                state.delay_actions["apply"] = 0.7
                page.get_by_role("button", name="查看安装计划", exact=True).click()
                page.locator('#busy-bar[data-busy="true"]').wait_for()
                assert "生成变更计划预览" in page.locator("#busy-text").inner_text()
                page.get_by_role("button", name="确认安装并启动", exact=True).wait_for()
                page.get_by_role("button", name="确认安装并启动", exact=True).click()
                page.locator('#busy-bar[data-busy="true"]').wait_for()
                page.locator('[data-ui-state="connected"]').wait_for()
                state.delay_actions.clear()

                # 4. Connected state: verify grant/revoke & redacted log export
                page.get_by_role("tab", name="权限", exact=True).click()
                page.get_by_label("用户 ID").fill("alice")
                page.get_by_role("button", name="授予权限", exact=True).click()
                page.get_by_text("alice", exact=True).wait_for()
                page.get_by_role("button", name="撤销", exact=True).click()
                page.get_by_text("alice", exact=True).wait_for(state="hidden")
                page.get_by_role("tab", name="日志", exact=True).click()
                with page.expect_download() as download:
                    page.get_by_role("button", name="导出日志", exact=True).click()
                assert "alice" not in Path(download.value.path()).read_text("utf-8")

                # 5. Degraded state
                state.scenario = "degraded"
                page.get_by_role("button", name="刷新状态", exact=True).click()
                page.locator('[data-ui-state="degraded"]').wait_for()
                assert "安装 Lean 4.36.0 后重试类型校验" in page.locator("#content").inner_text()
                assert "INVALID_RELEASE" in page.locator("#content").inner_text()

                # 6. Keyboard navigation across tabs
                first_tab = page.get_by_role("tab", name="概览", exact=True)
                first_tab.focus()
                page.keyboard.press("ArrowDown")
                page.locator('button[role="tab"][aria-selected="true"]', has_text="软件包").wait_for()
                page.keyboard.press("End")
                page.locator('button[role="tab"][aria-selected="true"]', has_text="远端连接").wait_for()
                page.keyboard.press("Home")
                page.locator('button[role="tab"][aria-selected="true"]', has_text="概览").wait_for()

                # 7. Restricted state (LOCAL_CLI_ONLY action failure, then UNAUTHORIZED)
                state.scenario = "restricted-action"
                page.get_by_role("button", name="探测", exact=True).click()
                page.locator('[data-ui-state="restricted"]').wait_for()
                assert "仅限本机 CLI" in page.locator("#content").inner_text()
                page.get_by_role("button", name="返回当前视图", exact=True).click()
                page.locator('[data-ui-state="degraded"]').wait_for()

                state.scenario = "connected"
                page.locator("#refresh").click()
                page.locator('[data-ui-state="connected"]').wait_for()

                state.scenario = "unauthorized"
                page.locator("#refresh").click()
                page.locator('[data-ui-state="restricted"]').wait_for()
                assert "unigateway link" in page.locator("#content").inner_text()
                assert "当前没有记录" not in page.locator("#content").inner_text()

                # 8. Version-incompatible state (HTTP 426 & payload apiVersion: 2)
                state.scenario = "version-incompatible-err"
                page.locator('.blocked-card button[data-action="retry"]').click()
                page.locator('[data-ui-state="version-incompatible"]').wait_for()
                assert "unigateway ui update" in page.locator("#content").inner_text()

                state.scenario = "version-incompatible"
                page.locator('.blocked-card button[data-action="retry"]').click()
                page.locator('[data-ui-state="version-incompatible"]').wait_for()

                # 9. Narrow viewport (375x812) across all states and all 8 nav tabs
                page.set_viewport_size({"width": 375, "height": 812})
                assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), "version-incompatible narrow overflow"
                state.scenario = "connected"
                page.locator('.blocked-card button[data-action="retry"]').click()
                page.locator('[data-ui-state="connected"]').wait_for()

                for tab_name in ["概览", "软件包", "服务与健康", "路由", "权限", "日志", "更新", "远端连接"]:
                    page.get_by_role("tab", name=tab_name, exact=True).click()
                    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), f"overflow on {tab_name} at 375px"

                # Verify dialog keyboard Escape closes modal cleanly on narrow viewport
                page.get_by_role("tab", name="软件包", exact=True).click()
                plan_btn = page.get_by_role("button", name="查看计划", exact=True).first
                plan_btn.focus()
                plan_btn.click()
                page.locator("dialog[open]").wait_for()
                page.keyboard.press("Escape")
                page.locator("dialog[open]").wait_for(state="hidden")

                assert not page_errors, f"Unexpected page errors: {page_errors}"
                assert not external_requests, f"Unexpected external requests: {external_requests}"
                browser.close()
                print("All 6 states, retry, long-task feedback, keyboard nav, zero external requests, and 375px narrow viewport passed")
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    run_browser_acceptance()
