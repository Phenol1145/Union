import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import {
  RpcMonitor,
  fetchGatewayHealth,
  type GatewayHealthSnapshot,
  type RpcMonitorStats,
} from '../console/rpcMonitor';
import { CliRunner } from '../console/cliRunner';
import { SessionRestoreCoordinator } from '../console/sessionOps';
import type { DashboardTab, UniMcpDashboardProvider } from './dashboard';
import { svgIcon } from './icons';

export class UniConsoleSidebarProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  public static readonly viewType = 'uniconsole.sidebar';

  private view: vscode.WebviewView | undefined;
  private lastHealth: GatewayHealthSnapshot | undefined;
  private healthTimer: ReturnType<typeof setInterval> | null = null;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly rpcMonitor: RpcMonitor,
    private readonly cliRunner: CliRunner,
    private readonly dashboard: UniMcpDashboardProvider,
    private readonly sessionCoordinator: SessionRestoreCoordinator = new SessionRestoreCoordinator()
  ) {
    const unsubStats = this.rpcMonitor.onStats((stats) => {
      this.pushStats(stats);
    });
    const unsubCli = this.cliRunner.onStateChange((state) => {
      this.postMessage({ type: 'cliState', running: state.running });
    });
    this.disposables.push({ dispose: unsubStats }, { dispose: unsubCli });
  }

  public resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
    };

    // Attach message listener BEFORE setting webview.html
    this.disposables.push(
      webviewView.webview.onDidReceiveMessage((msg) => {
        this.handleMessage(msg).catch((err) => {
          console.error('[UniConsole Sidebar] Message error:', err);
        });
      })
    );

    webviewView.webview.html = this.renderHtml(webviewView.webview.cspSource);

    webviewView.onDidDispose(
      () => {
        this.view = undefined;
        this.stopHealthPolling();
      },
      null,
      this.disposables
    );

    this.startHealthPolling();
  }

  public async refreshHealth(): Promise<GatewayHealthSnapshot> {
    const health = await fetchGatewayHealth();
    this.lastHealth = health;
    this.postMessage({ type: 'health', health });
    return health;
  }

  public dispose(): void {
    this.stopHealthPolling();
    this.view = undefined;
    for (const d of this.disposables) {
      try {
        d.dispose();
      } catch {
        // ignore
      }
    }
    this.disposables.length = 0;
  }

  private startHealthPolling(): void {
    if (this.healthTimer) return;
    this.healthTimer = setInterval(() => {
      if (this.view && this.view.visible) {
        this.refreshHealth().catch(() => {});
      }
    }, 10000);
  }

  private stopHealthPolling(): void {
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
  }

  private async handleMessage(msg: { type: string; [key: string]: unknown }): Promise<void> {
    switch (msg.type) {
      case 'ready':
        this.pushStats(this.rpcMonitor.getStats());
        this.postMessage({ type: 'cliState', running: this.cliRunner.isRunning() });
        if (this.lastHealth) {
          this.postMessage({ type: 'health', health: this.lastHealth });
        }
        await this.refreshHealth();
        break;
      case 'openTab': {
        const tab = (msg.tab as DashboardTab) || 'rpc';
        await this.dashboard.show(tab);
        break;
      }
      case 'refreshHealth':
        await this.refreshHealth();
        this.pushStats(this.rpcMonitor.getStats());
        break;
      case 'quickCli': {
        const presetId = String(msg.presetId ?? '');
        if (presetId !== 'lifecycle.health' && presetId !== 'lifecycle.restart') {
          return;
        }
        try {
          this.postMessage({
            type: 'quickCliResult',
            ok: true,
            running: true,
            label: presetId === 'lifecycle.health' ? 'ue health' : 'ue restart',
            text: '执行中...',
          });
          const res = await this.cliRunner.runPreset(presetId);
          const combined = (res.stdout || res.stderr || '').trim();
          this.postMessage({
            type: 'quickCliResult',
            ok: !!res.ok,
            running: false,
            label: res.commandDisplay,
            text: combined ? combined.slice(0, 800) : `退出码 ${res.exitCode ?? '-'}`,
          });
          await this.refreshHealth();
        } catch (err) {
          this.postMessage({
            type: 'quickCliResult',
            ok: false,
            running: false,
            label: presetId,
            text: err instanceof Error ? err.message : String(err),
          });
        }
        break;
      }
      case 'safeRestart': {
        this.postMessage({
          type: 'quickCliResult',
          ok: true,
          running: true,
          label: '安全保存并重启',
          text: '正在落盘状态并重启 UniGateway...',
        });
        this.postMessage({ type: 'cliState', running: true });
        try {
          const res = await this.sessionCoordinator.safeSaveAndRestart(this.cliRunner, this.rpcMonitor);
          const summary = res.ok
            ? `重启完成 | 落盘:${res.prepared ? '是' : '回退'} | 恢复页面:${res.restoredCount}`
            : `重启未完成: ${res.error || '未知错误'}`;
          this.postMessage({
            type: 'quickCliResult',
            ok: res.ok,
            running: false,
            label: '安全保存并重启',
            text: summary,
          });
          await this.refreshHealth();
        } catch (err) {
          this.postMessage({
            type: 'quickCliResult',
            ok: false,
            running: false,
            label: '安全保存并重启',
            text: err instanceof Error ? err.message : String(err),
          });
        } finally {
          this.postMessage({ type: 'cliState', running: this.cliRunner.isRunning() });
        }
        break;
      }
      default:
        break;
    }
  }

  private pushStats(stats: RpcMonitorStats): void {
    this.postMessage({ type: 'rpcStats', stats });
  }

  private postMessage(msg: unknown): void {
    if (this.view) {
      void this.view.webview.postMessage(msg).then(undefined, () => {});
    }
  }

  public renderHtml(cspSource: string = ''): string {
    const nonce = crypto.randomBytes(16).toString('hex');
    const csp = [
      "default-src 'none'",
      `style-src ${cspSource} 'unsafe-inline'`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  :root {
    --bg: var(--vscode-sideBar-background, var(--vscode-editor-background));
    --fg: var(--vscode-foreground);
    --muted: var(--vscode-descriptionForeground);
    --border: var(--vscode-panel-border, rgba(128,128,128,0.25));
    --hover: var(--vscode-list-hoverBackground, rgba(128,128,128,0.1));
    --accent: var(--vscode-button-background);
    --accent-fg: var(--vscode-button-foreground);
    --accent-hover: var(--vscode-button-hoverBackground);
    --sec-bg: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.15));
    --sec-fg: var(--vscode-button-secondaryForeground, var(--fg));
    --sec-hover: var(--vscode-button-secondaryHoverBackground, var(--hover));
    --ok: var(--vscode-testing-iconPassed, var(--vscode-charts-green));
    --err: var(--vscode-errorForeground, var(--vscode-charts-red));
    --code-bg: var(--vscode-textCodeBlock-background, rgba(128,128,128,0.12));
    --focus: var(--vscode-focusBorder);
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    background: var(--bg); color: var(--fg);
    font-family: var(--vscode-font-family); font-size: var(--vscode-font-size, 13px); line-height: 1.45;
    padding: 10px 12px 16px;
  }
  .section { margin-bottom: 14px; }
  .sec-head {
    display: flex; align-items: center; justify-content: space-between;
    font-size: 11px; text-transform: uppercase; letter-spacing: .04em;
    color: var(--muted); font-weight: 600; margin-bottom: 6px;
  }
  .card {
    border: 1px solid var(--border); border-radius: 4px; padding: 8px 10px;
  }
  .status-line { display: flex; align-items: center; gap: 6px; font-weight: 600; margin-bottom: 6px; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--muted); flex: none; }
  .dot.on { background: var(--ok); }
  .dot.off { background: var(--err); }
  .metrics {
    display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: 6px;
  }
  .metric {
    background: var(--code-bg); border-radius: 3px; padding: 5px 7px;
  }
  .metric .k { font-size: 11px; color: var(--muted); }
  .metric .v { font-size: 13px; font-weight: 600; font-family: var(--vscode-editor-font-family, monospace); }
  .metric .v.err { color: var(--err); }
  .nav-list { display: flex; flex-direction: column; gap: 5px; }
  .btn {
    width: 100%; text-align: left; border: none; border-radius: 3px;
    padding: 6px 10px; font-size: 12px; cursor: pointer; font-family: inherit;
    background: var(--sec-bg); color: var(--sec-fg);
    display: flex; align-items: center; justify-content: space-between;
  }
  .btn:hover { background: var(--sec-hover); }
  .btn.primary { background: var(--accent); color: var(--accent-fg); }
  .btn.primary:hover { background: var(--accent-hover); }
  .btn:disabled { opacity: .55; cursor: default; }
  .btn:focus-visible { outline: 1px solid var(--focus); outline-offset: 1px; }
  .row-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
  .row-2 .btn { justify-content: center; text-align: center; }
  .link-btn {
    background: none; border: none; color: var(--vscode-textLink-foreground);
    cursor: pointer; font-size: 11px; padding: 0; font-family: inherit;
  }
  .link-btn:hover { text-decoration: underline; }
  .sub { font-size: 11px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  pre.out {
    margin: 8px 0 0; padding: 6px 8px; border-radius: 3px; background: var(--code-bg);
    font-family: var(--vscode-editor-font-family, monospace); font-size: 11px;
    white-space: pre-wrap; word-break: break-all; max-height: 150px; overflow: auto;
    display: none;
  }
  pre.out.show { display: block; }
  pre.out.err { color: var(--err); }
  .uc-ico {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
    fill: currentColor;
    vertical-align: -2px;
  }
  .uc-ico-sm {
    width: 12px;
    height: 12px;
  }
  .uc-btn-ico {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
</style>
</head>
<body>
  <div class="section">
    <div class="sec-head">
      <span>Gateway 状态</span>
      <button class="link-btn uc-btn-ico" id="btn-refresh">${svgIcon('refresh', 'uc-ico-sm')}<span>刷新</span></button>
    </div>
    <div class="card">
      <div class="status-line">
        <span class="dot" id="gw-dot"></span>
        <span id="gw-status">检测中...</span>
      </div>
      <div class="sub" id="gw-url">-</div>
      <div class="metrics">
        <div class="metric"><div class="k">端口</div><div class="v" id="m-port">-</div></div>
        <div class="metric"><div class="k">RPC 方法</div><div class="v" id="m-methods">-</div></div>
        <div class="metric"><div class="k">实时事件</div><div class="v" id="m-events">0</div></div>
        <div class="metric"><div class="k">错误数</div><div class="v" id="m-errors">0</div></div>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="sec-head"><span>打开工作台</span></div>
    <div class="nav-list">
      <button class="btn primary" data-open-tab="rpc"><span class="uc-btn-ico">${svgIcon('pulse')}<span>RPC 实时监控</span></span>${svgIcon('chevron-right', 'uc-ico-sm')}</button>
      <button class="btn" data-open-tab="cli"><span class="uc-btn-ico">${svgIcon('terminal')}<span>ue CLI 图形终端</span></span>${svgIcon('chevron-right', 'uc-ico-sm')}</button>
      <button class="btn" data-open-tab="context"><span class="uc-btn-ico">${svgIcon('eye')}<span>IDE 伴侣与诊断</span></span>${svgIcon('chevron-right', 'uc-ico-sm')}</button>
      <button class="btn" data-open-tab="mcp"><span class="uc-btn-ico">${svgIcon('plug')}<span>MCP 桥接与工具</span></span>${svgIcon('chevron-right', 'uc-ico-sm')}</button>
      <button class="btn" data-open-tab="protocol"><span class="uc-btn-ico">${svgIcon('book')}<span>连接协议参考</span></span>${svgIcon('chevron-right', 'uc-ico-sm')}</button>
      <button class="btn" data-open-tab="cost"><span class="uc-btn-ico">${svgIcon('chart')}<span>成本与用量</span></span>${svgIcon('chevron-right', 'uc-ico-sm')}</button>
    </div>
  </div>

  <div class="section">
    <div class="sec-head"><span>快捷运维</span></div>
    <div class="nav-list" style="margin-bottom:6px;">
      <button class="btn primary uc-btn-ico" id="btn-safe-restart" style="justify-content:center;">${svgIcon('restart', 'uc-ico-sm')}<span>安全保存并重启</span></button>
    </div>
    <div class="row-2">
      <button class="btn uc-btn-ico" id="btn-ue-health">${svgIcon('pulse', 'uc-ico-sm')}<span>ue health</span></button>
      <button class="btn uc-btn-ico" id="btn-ue-restart">${svgIcon('restart', 'uc-ico-sm')}<span>ue restart</span></button>
    </div>
    <pre class="out" id="quick-out"></pre>
  </div>

<script nonce="${nonce}">
(function () {
  'use strict';
  function boot() {
    var vscode = acquireVsCodeApi();
    function el(id) { return document.getElementById(id); }

    function renderHealth(h) {
      if (!h) return;
      var dot = el('gw-dot');
      dot.className = 'dot ' + (h.online ? 'on' : 'off');
      el('gw-status').textContent = h.online ? 'Online' : 'Offline';
      el('gw-url').textContent = h.serverUrl || '-';
      el('gw-url').title = h.vaultRoot || h.serverUrl || '';
      el('m-port').textContent = h.port ? String(h.port) : '-';
      el('m-methods').textContent = h.online ? String(h.methodsCount || 0) : '-';
    }

    function renderStats(s) {
      if (!s) return;
      el('m-events').textContent = String(s.totalEvents || 0);
      var errEl = el('m-errors');
      errEl.textContent = String(s.errorCount || 0);
      errEl.classList.toggle('err', (s.errorCount || 0) > 0);
    }

    el('btn-refresh').addEventListener('click', function () {
      vscode.postMessage({ type: 'refreshHealth' });
    });

    var navBtns = Array.prototype.slice.call(document.querySelectorAll('[data-open-tab]'));
    navBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        vscode.postMessage({ type: 'openTab', tab: btn.getAttribute('data-open-tab') });
      });
    });

    el('btn-ue-health').addEventListener('click', function () {
      vscode.postMessage({ type: 'quickCli', presetId: 'lifecycle.health' });
    });
    el('btn-ue-restart').addEventListener('click', function () {
      vscode.postMessage({ type: 'quickCli', presetId: 'lifecycle.restart' });
    });
    el('btn-safe-restart').addEventListener('click', function () {
      vscode.postMessage({ type: 'safeRestart' });
    });

    window.addEventListener('message', function (ev) {
      var msg = ev.data || {};
      switch (msg.type) {
        case 'health':
          renderHealth(msg.health);
          break;
        case 'rpcStats':
          renderStats(msg.stats);
          break;
        case 'cliState':
          el('btn-ue-health').disabled = !!msg.running;
          el('btn-ue-restart').disabled = !!msg.running;
          el('btn-safe-restart').disabled = !!msg.running;
          break;
        case 'quickCliResult': {
          var out = el('quick-out');
          out.textContent = (msg.label ? msg.label + '\\n' : '') + (msg.text || '');
          out.className = 'out show' + (msg.ok === false ? ' err' : '');
          break;
        }
        default:
          break;
      }
    });

    vscode.postMessage({ type: 'ready' });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
</script>
</body>
</html>`;
  }
}
