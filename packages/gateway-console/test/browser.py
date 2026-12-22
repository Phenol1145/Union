"""Optional UI acceptance test. Requires Python Playwright and its Chromium browser."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from playwright.sync_api import sync_playwright

base = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as directory:
    fixture = subprocess.check_output([
        "node", "--input-type=module", "-e",
        "import { environment } from './test/fixture.mjs'; " +
        "const {configFile, stateDir}=environment({after(){}});console.log(JSON.stringify({configFile,stateDir}))"
    ], cwd=base, env={**os.environ, "TMPDIR": directory})
    options = json.loads(fixture)
    proc = subprocess.Popen(["node", "bin/console.mjs", "serve", "--config", options["configFile"],
                             "--state-dir", options["stateDir"]], cwd=base, stdout=subprocess.PIPE)
    try:
        address = json.loads(proc.stdout.readline())["url"]
        with sync_playwright() as p:
            browser = p.chromium.launch()
            page = browser.new_page(viewport={"width": 1360, "height": 880})
            page.set_default_timeout(5000)
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.goto(address)
            def click(label):
                page.get_by_role("button", name=label, exact=True).first.click()
            page.get_by_text("知识管理", exact=True).wait_for()
            if len(sys.argv) > 1:
                page.screenshot(path=str(Path(sys.argv[1]) / "setup.png"))
            click("查看安装计划")
            page.get_by_text("unidataengine", exact=True).first.wait_for()
            click("确认安装并启动")
            page.get_by_text("运行中", exact=True).first.wait_for()
            if len(sys.argv) > 1:
                page.screenshot(path=str(Path(sys.argv[1]) / "overview.png"))
            click("服务与健康")
            click("停止")
            page.get_by_text("已停止", exact=True).first.wait_for()
            click("启动")
            page.get_by_text("运行中", exact=True).first.wait_for()
            click("权限")
            page.get_by_label("用户 ID").fill("alice")
            click("授予权限")
            page.get_by_text("alice", exact=True).wait_for()
            click("撤销")
            page.get_by_text("alice", exact=True).wait_for(state="hidden")
            click("日志")
            with page.expect_download() as download:
                click("导出日志")
            assert "alice" not in Path(download.value.path()).read_text()
            page.set_viewport_size({"width": 390, "height": 844})
            for label in ["概览", "软件包", "服务与健康", "路由", "权限", "更新", "远端连接"]:
                click(label)
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), label
            assert not errors, errors
            browser.close()
            print("Setup, dashboard, service lifecycle, grants, redaction and mobile navigation passed")
    finally:
        proc.terminate()
        proc.wait(timeout=10)
