"""Real Playwright Chromium + real bin/console.mjs CLI cross-client E2E suite (#109 / #102)."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from playwright.sync_api import sync_playwright

PKG_DIR = Path(__file__).resolve().parents[1]
CONSOLE_BIN = PKG_DIR / "bin" / "console.mjs"
DIST_UI_DIR = PKG_DIR / "dist-ui"


def run_cli(state_dir: str, args: list[str], *, env_extra: dict | None = None, expect_ok: bool = True):
    env = {**os.environ, **(env_extra or {})}
    proc = subprocess.run(
        ["node", str(CONSOLE_BIN), "--state-dir", state_dir, *args],
        cwd=PKG_DIR,
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
    )
    out = proc.stdout.strip()
    err = proc.stderr.strip()
    out_json = None
    err_json = None
    if out:
        try:
            out_json = json.loads(out)
        except json.JSONDecodeError:
            pass
    if err:
        try:
            err_json = json.loads(err.splitlines()[-1])
        except json.JSONDecodeError:
            pass
    if expect_ok and proc.returncode != 0:
        raise AssertionError(
            f"CLI failed (rc={proc.returncode}) for {args}: stdout={out!r} stderr={err!r}"
        )
    return {
        "code": proc.returncode,
        "stdout": out,
        "stderr": err,
        "json": out_json,
        "errorJson": err_json,
    }


def fetch_json(url: str, *, headers: dict | None = None):
    req = urllib.request.Request(url, headers=headers or {}, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8")
        try:
            return exc.code, json.loads(body)
        except json.JSONDecodeError:
            return exc.code, {"raw": body}


def bootstrap_fixture_if_needed(tmp_dir: Path):
    fixture_env = os.environ.get("CROSS_CLIENT_FIXTURE")
    if fixture_env:
        return json.loads(fixture_env), None

    # Standalone execution fallback: spawn a helper Node process that keeps the
    # loopback HTTP repo server & synthetic remote gateway alive for this run.
    ready_file = tmp_dir / "fixture-ready.json"
    helper_code = r"""
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { createGateway, serveGateway } from '@uni/unigateway'
import { data, deployment, flow } from './test/fixture.mjs'

const dir = process.argv[1]
const readyFile = process.argv[2]
const stateDir = join(dir, 'state')
const { privateKey, publicKey } = generateKeyPairSync('ed25519')

function makeArtifact(id, version, codeBody) {
  const bytes = Buffer.from(codeBody)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const manifest = {
    schemaVersion: 1,
    kind: 'runtime',
    id,
    host: id,
    version,
    platforms: ['*'],
    dependencies: {},
    conflicts: [],
    operations: [],
  }
  const pkg = { manifest, files: [{ executable: true, size: bytes.length, path: 'bin/entry.mjs', sha256 }] }
  const payload = JSON.stringify({ version: 1, packages: [pkg] })
  const signature = sign(null, Buffer.from(payload), privateKey).toString('base64')
  return {
    sha256,
    bytes,
    pkg,
    bundle: Buffer.from(JSON.stringify({ catalog: { publisher: 'test', payload, signature }, files: { [sha256]: bytes.toString('base64') } })),
  }
}

const dataV1 = makeArtifact(
  data,
  '1.0.0',
  'export function createPlugins({approved,options}){if(!options.dataRoot)throw Error("missing");return approved.map(m=>({manifest:m,setup:()=>()=>"1.0.0"}))}\nexport function probe(){return {library:true,lean:false}}',
)
const dataV2 = makeArtifact(
  data,
  '2.0.0',
  'export function createPlugins({approved,options}){if(!options.dataRoot)throw Error("missing");return approved.map(m=>({manifest:m,setup:()=>()=>"2.0.0"}))}\nexport function probe(){return {library:true,lean:true}}',
)
const flowV1 = makeArtifact(
  flow,
  '1.0.0',
  'export function createPlugins({approved}){return approved.map(m=>({manifest:m,setup:()=>()=>"flow-1.0.0"}))}\nexport function probe(){return {executor:true}}',
)

const repoServer = createServer((req, res) => {
  if (req.url === '/catalog.json') {
    const payload = JSON.stringify({ version: 1, packages: [dataV1.pkg, dataV2.pkg, flowV1.pkg] })
    const signature = sign(null, Buffer.from(payload), privateKey).toString('base64')
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ publisher: 'test', payload, signature }))
    return
  }
  for (const item of [dataV1, dataV2, flowV1]) {
    if (req.url === `/files/${item.sha256}`) {
      res.writeHead(200, { 'content-length': String(item.bytes.length) })
      res.end(item.bytes)
      return
    }
  }
  res.writeHead(404)
  res.end()
})
await new Promise(resolve => repoServer.listen(0, '127.0.0.1', resolve))
const sourceUrl = `http://127.0.0.1:${repoServer.address().port}`

const remoteCaller = { userId: 'remote-e2e', workspaceId: 'ws-remote', taskId: 'task-e2e', entry: 'workflow' }
const approved = [{
  schemaVersion: 1,
  kind: 'plugin',
  id: 'demo.remote-host',
  host: flow,
  version: '1.0.0',
  platforms: ['*'],
  dependencies: {},
  conflicts: [],
  operations: [{
    id: 'ping.v1',
    contractVersion: '1.0.0',
    ns: 'remote',
    method: 'ping',
    permissions: ['read'],
    entries: ['workflow'],
    mode: 'sync',
    provider: 'demo.remote-host',
    input: { type: 'object', properties: {} },
    output: { type: 'string' },
  }],
}]
const remoteGw = createGateway({ approved })
remoteGw.grant({ id: 'remote-allow', operationId: 'ping.v1', permissions: ['read'], userId: remoteCaller.userId, workspaceId: remoteCaller.workspaceId, taskId: remoteCaller.taskId })
remoteGw.register(approved[0], () => 'remote-ok')
const remoteServer = await serveGateway({ gateway: remoteGw, port: 0 })
const remoteToken = remoteServer.connect(remoteCaller).token

const v1Payload = JSON.stringify({ version: 1, packages: [dataV1.pkg, flowV1.pkg] })
const v1Signature = sign(null, Buffer.from(v1Payload), privateKey).toString('base64')
const v1BundlePath = join(dir, 'v1-bundle.json')
writeFileSync(
  v1BundlePath,
  JSON.stringify({
    catalog: { publisher: 'test', payload: v1Payload, signature: v1Signature },
    files: {
      [dataV1.sha256]: dataV1.bytes.toString('base64'),
      [flowV1.sha256]: flowV1.bytes.toString('base64'),
    },
  }),
)

const dataDep = deployment(data)
dataDep.optionalCapabilities = ['lean']
dataDep.capabilityMap = { 'edit.v1': ['library', 'lean'] }

const configFile = join(dir, 'config.json')
writeFileSync(
  configFile,
  JSON.stringify({
    keys: { test: publicKey.export({ type: 'spki', format: 'pem' }) },
    source: sourceUrl,
    offline: v1BundlePath,
    engines: [dataDep, deployment(flow)],
    remote: [{ id: 'lab-remote', url: remoteServer.url, token: remoteToken, caller: remoteCaller, approved }],
  }),
)

mkdirSync(stateDir, { recursive: true, mode: 0o700 })
writeFileSync(
  readyFile,
  JSON.stringify({
    dir,
    stateDir,
    configFile,
    v1BundlePath,
    sourceUrl,
    remoteUrl: remoteServer.url,
    remoteToken,
    remoteCaller,
  }),
)
process.stdin.resume()
process.on('SIGTERM', async () => {
  await new Promise(r => repoServer.close(r))
  await remoteServer.close()
  remoteGw.close()
  process.exit(0)
})
"""
    helper = subprocess.Popen(
        ["node", "--input-type=module", "-e", helper_code, str(tmp_dir), str(ready_file)],
        cwd=PKG_DIR,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    deadline = time.time() + 10
    while not ready_file.exists():
        if helper.poll() is not None:
            raise RuntimeError(
                f"Helper exited early ({helper.returncode}): {helper.stderr.read().decode('utf-8')}"
            )
        if time.time() > deadline:
            helper.terminate()
            raise TimeoutError("Timed out waiting for standalone fixture helper")
        time.sleep(0.05)
    return json.loads(ready_file.read_text("utf-8")), helper


def run_e2e():
    with tempfile.TemporaryDirectory(prefix="union-e2e-py-") as tmp:
        tmp_path = Path(tmp)
        fixture, helper = bootstrap_fixture_if_needed(tmp_path)
        state_dir = fixture["stateDir"]
        config_file = fixture["configFile"]
        work_dir = Path(fixture["dir"])
        isolated_env = {"HOME": str(work_dir), "TMPDIR": str(work_dir)}
        results = {"scenarios": {}}

        try:
            # ------------------------------------------------------------------
            # Scenario 1: Single Daemon Bootstrap (Headless -> ui install -> link)
            # ------------------------------------------------------------------
            started = run_cli(state_dir, ["start", "--config", config_file], env_extra=isolated_env)["json"]
            assert started["daemon"] is True
            assert started["mode"] == "headless"
            assert started["uiAttached"] is False
            daemon_pid = started["pid"]
            daemon_instance_id = started["instanceId"]
            origin = started["origin"]

            health_code, health_headless = fetch_json(f"{origin}/health")
            assert health_code == 200
            assert health_headless["mode"] == "headless"
            assert health_headless["uiAttached"] is False
            assert health_headless["capabilities"]["ui"]["available"] is False
            assert health_headless["capabilities"]["ui"]["reason"] == "HEADLESS_MODE"

            root_code, _ = fetch_json(f"{origin}/")
            assert root_code == 404

            # Post-install optional dist-ui onto the SAME running daemon
            ui_inst = run_cli(state_dir, ["ui", "install", str(DIST_UI_DIR), "--yes"], env_extra=isolated_env)["json"]
            assert ui_inst["applied"] is True
            assert ui_inst["uiAttached"] is True
            assert ui_inst["mode"] == "with-ui"

            st_after_ui = run_cli(state_dir, ["status"], env_extra=isolated_env)["json"]
            assert st_after_ui["pid"] == daemon_pid, "Must NOT launch a second daemon"
            assert st_after_ui["instanceId"] == daemon_instance_id
            assert st_after_ui["uiAttached"] is True

            health_code2, health_ui = fetch_json(f"{origin}/health")
            assert health_code2 == 200
            assert health_ui["mode"] == "with-ui"
            assert health_ui["uiAttached"] is True
            assert health_ui["capabilities"]["ui"]["available"] is True

            link_res = run_cli(state_dir, ["link"], env_extra=isolated_env)["json"]
            launch_url = link_res["url"]

            results["scenarios"]["single_daemon_attach"] = {
                "pid": daemon_pid,
                "instanceId": daemon_instance_id,
                "uiVersion": ui_inst["version"],
            }

            with sync_playwright() as p:
                browser = p.chromium.launch()
                context = browser.new_context(viewport={"width": 1360, "height": 880}, accept_downloads=True)
                page = context.new_page()
                page.set_default_timeout(10000)

                page_errors = []
                external_requests = []
                allowed_origins = {origin}
                page.on("pageerror", lambda err: page_errors.append(str(err)))
                page.on(
                    "request",
                    lambda req: external_requests.append(req.url)
                    if not any(req.url.startswith(ao) for ao in allowed_origins) and not req.url.startswith("blob:")
                    else None,
                )

                page.goto(launch_url)
                page.locator('[data-ui-state="engine-not-installed"]').wait_for()
                assert "#" not in page.url, "Nonce hash must be stripped from URL after exchange"

                # Single-use nonce replay in second page MUST fail with restricted (never empty table)
                replay_page = context.new_page()
                replay_page.set_default_timeout(8000)
                replay_page.goto(launch_url)
                replay_page.locator('[data-ui-state="restricted"]').wait_for()
                assert "当前没有记录" not in replay_page.locator("#content").inner_text()
                assert "unigateway link" in replay_page.locator("#content").inner_text()
                replay_page.close()

                # --------------------------------------------------------------
                # Scenario 2: CLI creates plan -> UI inspects & confirms SAME planId
                # --------------------------------------------------------------
                cli_plan = run_cli(
                    state_dir,
                    ["plan", "install", "unidataengine@1.0.0"],
                    env_extra=isolated_env,
                )["json"]
                cli_plan_id = cli_plan["id"]
                cli_plan_digest = cli_plan["planDigest"]

                page.locator("#refresh").click()
                page.locator(f'#pending-plan-panel[data-plan-id="{cli_plan_id}"]').wait_for()
                assert cli_plan_id in page.locator("#pending-plan-id").inner_text()
                assert "CLI 发起" in page.locator("#pending-plan-panel").inner_text()

                page.get_by_role("button", name="检查并确认计划", exact=True).click()
                page.locator("dialog[open]").wait_for()
                assert page.locator("#dialog-plan-id").inner_text() == cli_plan_id
                assert page.locator("#dialog-plan-digest").inner_text() == cli_plan_digest
                assert "unidataengine" in page.locator("#details").inner_text()

                page.get_by_role("button", name="确认安装并启动", exact=True).click()
                page.locator("dialog[open]").wait_for(state="hidden")
                # 1.0.0 has lean:false -> degraded state
                page.locator('[data-ui-state="degraded"]').wait_for()
                assert page.locator("#pending-plan-panel").count() == 0

                cli_status_2 = run_cli(state_dir, ["status"], env_extra=isolated_env)["json"]
                cli_pkgs_2 = run_cli(state_dir, ["packages"], env_extra=isolated_env)["json"]
                assert cli_status_2["pid"] == daemon_pid
                assert cli_status_2["pendingPlan"] is None
                assert cli_pkgs_2["installed"][0]["id"] == "unidataengine"
                assert cli_pkgs_2["installed"][0]["version"] == "1.0.0"

                # Verify degraded capability UI markers on 服务与健康
                page.get_by_role("tab", name="服务与健康", exact=True).click()
                page.locator(".cap-badge", has_text="只读诊断").wait_for()
                page.locator(".cap-badge", has_text="控制仅限 CLI").wait_for()
                page.locator(".badge.failed", has_text="不可用").wait_for()
                assert "Lean 类型核" in page.locator("#content").inner_text()

                results["scenarios"]["cli_plan_to_ui_confirm"] = {
                    "planId": cli_plan_id,
                    "installedVersion": cli_pkgs_2["installed"][0]["version"],
                    "uiState": "degraded",
                }

                # --------------------------------------------------------------
                # Scenario 3: UI creates plan -> CLI inspects & applies SAME planId
                #            + Stale Browser Page vs Newer CLI Apply (PLAN_CONFLICT)
                # --------------------------------------------------------------
                # Sync catalog from loopback release server so 2.0.0 is available
                page.get_by_role("tab", name="更新", exact=True).click()
                page.get_by_role("button", name="同步发行源", exact=True).click()
                page.locator("article", has_text="发行源").wait_for()

                # UI previews upgrade unidataengine -> 2.0.0
                page.get_by_role("button", name="升级", exact=True).click()
                page.locator("dialog[open]").wait_for()
                ui_plan_id = page.locator("#dialog-plan-id").inner_text()
                ui_plan_digest = page.locator("#dialog-plan-digest").inner_text()
                assert "2.0.0" in page.locator("#details").inner_text()

                # CLI inspects pending plan from daemon WITHOUT creating a new one
                cli_pending = run_cli(state_dir, ["plan", "pending"], env_extra=isolated_env)["json"]
                assert cli_pending["pending"] is True
                assert cli_pending["pendingPlan"]["id"] == ui_plan_id
                assert cli_pending["pendingPlan"]["planDigest"] == ui_plan_digest
                assert cli_pending["pendingPlan"]["createdBy"] == "browser-ui"
                assert cli_pending["pendingPlan"]["changes"][0]["to"] == "2.0.0"

                # CLI confirms & applies the SAME planId with --plan-digest
                cli_apply_ui = run_cli(
                    state_dir,
                    ["apply", ui_plan_id, "--plan-digest", ui_plan_digest],
                    env_extra=isolated_env,
                )["json"]
                assert cli_apply_ui["installed"][0]["version"] == "2.0.0"

                # Stale browser page still has dialog open for ui_plan_id -> click accept!
                # MUST hit PLAN_CONFLICT (409), MUST NOT re-apply, and MUST auto-refresh to 2.0.0 connected!
                page.locator("#accept").click()
                page.locator("dialog[open]").wait_for(state="hidden")
                page.locator('[data-ui-state="connected"]').wait_for()
                assert "已被替换、消费或与目标实例不匹配" in page.locator("#notice").inner_text()
                assert "2.0.0" in page.locator("#content").inner_text()
                assert page.locator("#pending-plan-panel").count() == 0

                # CLI replay of already-consumed ui_plan_id MUST fail with exit 7 (PLAN_CONFLICT)
                cli_replay = run_cli(
                    state_dir,
                    ["apply", ui_plan_id],
                    env_extra=isolated_env,
                    expect_ok=False,
                )
                assert cli_replay["code"] == 7
                assert cli_replay["errorJson"]["error"] == "PLAN_CONFLICT"

                results["scenarios"]["ui_plan_to_cli_confirm_and_stale_conflict"] = {
                    "planId": ui_plan_id,
                    "staleBrowserConvergedTo": "2.0.0",
                    "cliReplayError": cli_replay["errorJson"]["error"],
                }

                # --------------------------------------------------------------
                # Scenario 4: Concurrent Preview Replacement, Cancel, Rollback,
                #             Duplicate Submit Idempotency, Busy Bar, Timeout Recovery
                # --------------------------------------------------------------
                # 4a. Browser previews uniflowengine install, CLI replaces pending with rollback plan
                page.get_by_role("tab", name="软件包", exact=True).click()
                page.locator('button[data-action="plan"][data-id="install uniflowengine@1.0.0"]').click()
                page.locator("dialog[open]").wait_for()
                replaced_plan_id = page.locator("#dialog-plan-id").inner_text()

                cli_rb_plan = run_cli(
                    state_dir,
                    ["plan", "rollback", "unidataengine"],
                    env_extra=isolated_env,
                )["json"]
                assert cli_rb_plan["id"] != replaced_plan_id

                # Stale browser confirms replaced_plan_id -> PLAN_CONFLICT, uniflowengine NOT installed,
                # and UI refreshes to show cli_rb_plan in #pending-plan-panel
                page.locator("#accept").click()
                page.locator("dialog[open]").wait_for(state="hidden")
                page.locator(f'#pending-plan-panel[data-plan-id="{cli_rb_plan["id"]}"]').wait_for()
                assert "已被替换、消费" in page.locator("#notice").inner_text()

                # 4b. UI cancels/discards pending plan -> CLI cannot apply cancelled plan (PLAN_CONFLICT)
                page.get_by_role("button", name="放弃待确认计划", exact=True).click()
                page.locator("#pending-plan-panel").wait_for(state="detached")
                cli_pending_after_cancel = run_cli(state_dir, ["plan", "pending"], env_extra=isolated_env)["json"]
                assert cli_pending_after_cancel["pending"] is False
                cli_apply_cancelled = run_cli(
                    state_dir,
                    ["apply", cli_rb_plan["id"]],
                    env_extra=isolated_env,
                    expect_ok=False,
                )
                assert cli_apply_cancelled["code"] == 7
                assert cli_apply_cancelled["errorJson"]["error"] == "PLAN_CONFLICT"

                # 4c. UI rollback flow (2.0.0 -> 1.0.0) and back to 2.0.0
                page.get_by_role("tab", name="更新", exact=True).click()
                page.get_by_role("button", name="回退", exact=True).click()
                page.locator("dialog[open]").wait_for()
                assert "1.0.0" in page.locator("#details").inner_text()
                page.locator("#accept").click()
                page.locator("dialog[open]").wait_for(state="hidden")
                page.locator('[data-ui-state="degraded"]').wait_for()
                assert run_cli(state_dir, ["status"], env_extra=isolated_env)["json"]["installed"][0]["version"] == "1.0.0"

                # Upgrade back to 2.0.0 via CLI so engine is healthy for grant/remote tests
                rb_up = run_cli(state_dir, ["upgrade", "unidataengine", "--yes"], env_extra=isolated_env)["json"]
                assert rb_up["applied"] is True
                page.locator("#refresh").click()
                page.locator('[data-ui-state="connected"]').wait_for()

                # 4d. Duplicate submit idempotency + busy bar on slow apply (750ms)
                page.get_by_role("tab", name="软件包", exact=True).click()
                page.locator('button[data-action="plan"][data-id="install uniflowengine@1.0.0"]').click()
                page.locator("dialog[open]").wait_for()
                flow_plan_id = page.locator("#dialog-plan-id").inner_text()

                apply_requests = []

                def slow_apply_handler(route):
                    req_body = route.request.post_data or "{}"
                    if '"apply"' in req_body:
                        apply_requests.append(req_body)
                        time.sleep(0.75)
                    route.continue_()

                page.route(f"{origin}/manage", slow_apply_handler)
                page.evaluate(
                    "() => { const b = document.querySelector('#accept'); b.click(); b.click(); }"
                )
                page.locator('#busy-bar[data-busy="true"]').wait_for()
                page.locator('[data-ui-state="connected"]').wait_for()
                page.unroute(f"{origin}/manage", slow_apply_handler)
                assert len(apply_requests) == 1, f"Duplicate submit sent {len(apply_requests)} requests"
                assert len(run_cli(state_dir, ["packages"], env_extra=isolated_env)["json"]["installed"]) == 2

                # Direct duplicate HTTP replay with browser session token must also return 409 PLAN_CONFLICT
                browser_token = page.evaluate("() => sessionStorage.getItem('local-session')")
                dup_status = page.evaluate(
                    """async ([token, pid]) => {
                        const r = await fetch('/manage', {
                            method: 'POST',
                            headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
                            body: JSON.stringify({ action: 'apply', args: [pid], apiVersion: 1, callerSurface: 'browser-ui' })
                        });
                        return { status: r.status, body: await r.json() };
                    }""",
                    [browser_token, flow_plan_id],
                )
                assert dup_status["status"] == 409
                assert dup_status["body"]["error"] == "PLAN_CONFLICT"

                # 4e. Timeout / network abort recovery (never masks error as empty data)
                def abort_once_handler(route):
                    route.abort("timedout")

                page.route(f"{origin}/manage", abort_once_handler)
                page.locator("#refresh").click()
                page.locator('[data-ui-state="disconnected"]').wait_for()
                assert "当前没有记录" not in page.locator("#content").inner_text()
                page.unroute(f"{origin}/manage", abort_once_handler)
                page.get_by_role("button", name="重新连接", exact=True).click()
                page.locator('[data-ui-state="connected"]').wait_for()

                results["scenarios"]["concurrent_cancel_idempotency_busy_timeout"] = {
                    "replacedPlanId": replaced_plan_id,
                    "cancelledPlanId": cli_rb_plan["id"],
                    "duplicateApplyRequestsSent": len(apply_requests),
                    "replayHttpStatus": dup_status["status"],
                }

                # --------------------------------------------------------------
                # Scenario 5: Routes & Grants Inspection, CLI-Only Enforcement,
                #             Redacted Log Export, Remote Attach/Disconnect,
                #             Session Revoke, Daemon Offline & Reconnect
                # --------------------------------------------------------------
                grant_user = "alice-canary-user"
                grant_ws = "ws-canary-99"
                run_cli(
                    state_dir,
                    [
                        "grant",
                        json.dumps({
                            "id": "g-e2e-1",
                            "operationId": "edit.v1",
                            "permissions": ["read"],
                            "userId": grant_user,
                            "workspaceId": grant_ws,
                        }),
                    ],
                    env_extra=isolated_env,
                )
                cred_file = work_dir / "biz-client.json"
                run_cli(
                    state_dir,
                    [
                        "client",
                        json.dumps({"userId": grant_user, "workspaceId": grant_ws, "entry": "workflow"}),
                        "--output",
                        str(cred_file),
                    ],
                    env_extra=isolated_env,
                )
                assert (cred_file.stat().st_mode & 0o077) == 0
                cred = json.loads(cred_file.read_text("utf-8"))

                # Business RPC works before revoke
                rpc_req = urllib.request.Request(
                    cred["url"] + "/rpc",
                    data=json.dumps({
                        "ns": "demo",
                        "method": "edit",
                        "params": {},
                        "auth": {"token": cred["token"]},
                    }).encode("utf-8"),
                    headers={"Authorization": "Bearer " + cred["token"], "Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(rpc_req, timeout=5) as rpc_resp:
                    assert json.loads(rpc_resp.read().decode("utf-8"))["result"] == "2.0.0"

                # Inspect Routes & Grants in UI
                page.get_by_role("tab", name="路由", exact=True).click()
                page.locator(".cap-badge", has_text="只读视图").wait_for()
                assert "demo.edit" in page.locator("#content").inner_text()

                page.get_by_role("tab", name="权限", exact=True).click()
                page.locator("#refresh").click()
                page.locator(".cap-badge", has_text="签发/撤销仅限本机 CLI").wait_for()
                page.locator(".cap-badge", has_text="只读视图").wait_for()
                page.get_by_text(grant_user, exact=True).wait_for()

                # Clicking revoke in UI MUST be blocked by server (403 LOCAL_CLI_ONLY)
                page.get_by_role("button", name="撤销", exact=True).first.click()
                page.locator('[data-ui-state="restricted"]').wait_for()
                assert "仅限本机 CLI" in page.locator("#content").inner_text()
                page.get_by_role("button", name="返回当前视图", exact=True).click()
                page.locator('[data-ui-state="connected"]').wait_for()

                # CLI revokes grant -> UI sees removal + business RPC now FORBIDDEN
                run_cli(state_dir, ["revoke", "g-e2e-1"], env_extra=isolated_env)
                page.locator("#refresh").click()
                page.get_by_text(grant_user, exact=True).wait_for(state="hidden")

                try:
                    with urllib.request.urlopen(rpc_req, timeout=5) as rpc_resp_after:
                        body_after = json.loads(rpc_resp_after.read().decode("utf-8"))
                        assert body_after.get("ok") is False
                except urllib.error.HTTPError as err_rpc:
                    assert err_rpc.code in (401, 403)

                # Redacted log export via UI
                page.get_by_role("tab", name="日志", exact=True).click()
                with page.expect_download() as dl_info:
                    page.get_by_role("button", name="导出日志", exact=True).click()
                exported_text = Path(dl_info.value.path()).read_text("utf-8")
                exported_json = json.loads(exported_text)
                assert len(exported_json) > 0
                console_secret = json.loads((Path(state_dir) / "console.json").read_text("utf-8"))["secret"]
                for secret_val in [console_secret, browser_token, cred["token"], grant_user, grant_ws, str(work_dir)]:
                    assert secret_val not in exported_text, f"Secret/PII leaked in UI log export: {secret_val}"

                # Remote attach/disconnect via CLI, inspection & probe via UI
                page.get_by_role("tab", name="远端连接", exact=True).click()
                page.locator(".cap-badge", has_text="接入/断开仅限本机 CLI").wait_for()
                assert "未接入" in page.locator("#content").inner_text()

                # UI probe works; UI connect is rejected with LOCAL_CLI_ONLY
                page.get_by_role("button", name="探测", exact=True).click()
                page.locator('[data-ui-state="connected"]').wait_for()
                page.get_by_role("button", name="连接", exact=True).click()
                page.locator('[data-ui-state="restricted"]').wait_for()
                page.get_by_role("button", name="返回当前视图", exact=True).click()
                page.locator('[data-ui-state="connected"]').wait_for()

                run_cli(state_dir, ["connect", "lab-remote"], env_extra=isolated_env)
                page.locator("#refresh").click()
                page.get_by_text("已接入", exact=True).wait_for()
                page.get_by_role("tab", name="路由", exact=True).click()
                page.get_by_text("remote.ping", exact=True).wait_for()

                run_cli(state_dir, ["disconnect", "lab-remote"], env_extra=isolated_env)
                page.get_by_role("tab", name="远端连接", exact=True).click()
                page.locator("#refresh").click()
                page.get_by_text("未接入", exact=True).wait_for()

                # Session revoke via CLI -> UI shows restricted (never empty table), CLI still works!
                rev_res = run_cli(state_dir, ["ui", "revoke", "--yes"], env_extra=isolated_env)["json"]
                assert rev_res["revoked"] is True
                page.locator("#refresh").click()
                page.locator('[data-ui-state="restricted"]').wait_for()
                assert "unigateway link" in page.locator("#content").inner_text()
                assert "当前没有记录" not in page.locator("#content").inner_text()

                # Re-link and verify recovery
                link_res2 = run_cli(state_dir, ["link"], env_extra=isolated_env)["json"]
                page.goto(link_res2["url"])
                page.locator('[data-ui-state="connected"]').wait_for()

                # Daemon offline -> UI displays disconnected (never empty table) -> start --with-ui -> reconnect
                run_cli(state_dir, ["stop"], env_extra=isolated_env)
                page.locator("#refresh").click()
                page.locator('[data-ui-state="disconnected"]').wait_for()
                assert "当前没有记录" not in page.locator("#content").inner_text()

                restarted = run_cli(
                    state_dir,
                    ["start", "--config", config_file, "--with-ui"],
                    env_extra=isolated_env,
                )["json"]
                assert restarted["daemon"] is True
                assert restarted["mode"] == "with-ui"
                allowed_origins.add(restarted["origin"])
                link_res3 = run_cli(state_dir, ["link"], env_extra=isolated_env)["json"]
                page.goto(link_res3["url"])
                page.locator('[data-ui-state="connected"]').wait_for()

                # Narrow viewport check on live daemon state
                page.set_viewport_size({"width": 375, "height": 812})
                for tab_name in ["概览", "软件包", "服务与健康", "路由", "权限", "日志", "更新", "远端连接"]:
                    page.get_by_role("tab", name=tab_name, exact=True).click()
                    assert page.evaluate(
                        "document.documentElement.scrollWidth <= window.innerWidth"
                    ), f"Horizontal overflow on {tab_name} at 375px"

                assert not page_errors, f"Unexpected page errors: {page_errors}"
                assert not external_requests, f"Unexpected external requests: {external_requests}"
                results["scenarios"]["ui_flows_grants_remote_revoke_offline_reconnect"] = {
                    "redactedLogEntries": len(exported_json),
                    "remoteCycle": "attached->detached",
                    "sessionRevokeAndOfflineVerified": True,
                    "restartedPid": restarted["pid"],
                }

                browser.close()
        finally:
            run_cli(state_dir, ["stop"], env_extra=isolated_env, expect_ok=False)
            if helper is not None:
                helper.terminate()
                helper.wait(timeout=5)

    results["ok"] = True
    print(json.dumps(results))


if __name__ == "__main__":
    run_e2e()
