import * as vscode from 'vscode';
import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { CompanionContextManager } from '../companion/contextManager';
import { CompanionEventBus } from '../companion/eventBus';
import { EnvironmentDiagnostics } from '../environment/diagnostics';
import { EnvironmentConfigManager } from '../environment/configManager';
import { CONFIG_PRESETS } from '../environment/presets';
import { McpBridge } from '../mcp/bridge';
import { EnvironmentDiagnosisReport } from '../environment/types';
import {
  RpcMonitor,
  callGatewayRpc,
  fetchGatewayHealth,
  readServerTailLogs,
  type GatewayHealthSnapshot,
  type RpcChartGroupBy,
  type RpcChartSnapshot,
  type RpcChartWindowSec,
  type RpcCumulativeGroupBy,
} from '../console/rpcMonitor';
import { CliRunner, UE_CLI_PRESETS } from '../console/cliRunner';
import {
  SessionRestoreCoordinator,
  fetchProtocolReference,
  registerOpenPage,
  unregisterOpenPage,
} from '../console/sessionOps';
import { ICON_PATHS, svgIcon } from './icons';

export type DashboardTab = 'rpc' | 'cli' | 'context' | 'mcp' | 'protocol' | 'cost';
export type LegacyDashboardTab = DashboardTab | 'diagnostics' | 'presets' | 'tools';

type CostRange = '24h' | '7d' | '30d' | 'all';
type CostGroupBy = 'total' | 'provider' | 'model';
type CostMetric = 'cost' | 'tokens';

interface QuickToggleDef {
  key: string;
  label: string;
}

const QUICK_TOGGLES: QuickToggleDef[] = [
  { key: 'editor.formatOnSave', label: '保存时格式化' },
  { key: 'typescript.inlayHints.parameterNames.enabled', label: 'TS 参数名提示' },
  { key: 'editor.bracketPairColorization.enabled', label: '括号配对着色' },
  { key: 'editor.wordWrap', label: '自动换行' },
];

export function normalizeDashboardTab(tab?: LegacyDashboardTab): DashboardTab {
  switch (tab) {
    case 'rpc':
    case 'cli':
    case 'context':
    case 'mcp':
    case 'protocol':
    case 'cost':
      return tab;
    case 'diagnostics':
    case 'presets':
      return 'context';
    case 'tools':
      return 'mcp';
    default:
      return 'rpc';
  }
}

export class UniMcpDashboardProvider implements vscode.Disposable {
  public static readonly viewType = 'unimcp.dashboard';

  private panel: vscode.WebviewPanel | undefined;
  private lastDiagnosis: EnvironmentDiagnosisReport | undefined;
  private lastHealth: GatewayHealthSnapshot | undefined;
  private isDiagnosing: boolean = false;
  private lastActivityPush: number = 0;
  private lastChartPush: number = 0;
  private chartWindowSec: RpcChartWindowSec = 60;
  private chartGroupBy: RpcChartGroupBy = 'total';
  private cumGroupBy: RpcCumulativeGroupBy = 'type';
  private costRange: CostRange = '7d';
  private costGroupBy: CostGroupBy = 'total';
  private costMetric: CostMetric = 'cost';
  private chartTickTimer: ReturnType<typeof setInterval> | null = null;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly companion: CompanionContextManager,
    private readonly diagnostics: EnvironmentDiagnostics,
    private readonly configManager: EnvironmentConfigManager,
    private readonly bridge: McpBridge,
    eventBus: CompanionEventBus,
    private readonly rpcMonitor: RpcMonitor = new RpcMonitor(),
    private readonly cliRunner: CliRunner = new CliRunner(),
    private readonly sessionCoordinator: SessionRestoreCoordinator = new SessionRestoreCoordinator()
  ) {
    // Live context updates (throttled) while the dashboard is visible.
    const unsubscribe = eventBus.subscribe(() => {
      const now = Date.now();
      if (this.panel && this.panel.visible && now - this.lastActivityPush > 800) {
        this.lastActivityPush = now;
        this.pushContext().catch(() => {});
      }
    });

    // Incremental WS RPC event & stats push (NEVER rebuilds HTML).
    const unsubRpcEvent = this.rpcMonitor.onEvent((event) => {
      this.postMessage({ type: 'rpcEvent', event });
      const now = Date.now();
      if (this.panel && this.panel.visible && now - this.lastChartPush >= 250) {
        this.lastChartPush = now;
        this.pushRpcChartTick();
      }
    });
    const unsubRpcStats = this.rpcMonitor.onStats((stats) => {
      this.postMessage({ type: 'rpcStats', stats });
    });

    // Incremental CLI output streaming & state push.
    const unsubCliChunk = this.cliRunner.onChunk((chunk) => {
      this.postMessage({ type: 'cliChunk', chunk });
    });
    const unsubCliState = this.cliRunner.onStateChange((state) => {
      this.postMessage({
        type: 'cliState',
        running: state.running,
        activeRun: state.activeRun,
        history: this.cliRunner.getHistory(),
      });
    });

    this.disposables.push(
      { dispose: unsubscribe },
      { dispose: unsubRpcEvent },
      { dispose: unsubRpcStats },
      { dispose: unsubCliChunk },
      { dispose: unsubCliState }
    );
  }

  public async show(tab: LegacyDashboardTab = 'rpc'): Promise<void> {
    const normalizedTab = normalizeDashboardTab(tab);

    if (this.panel) {
      this.panel.reveal(undefined);
      this.postMessage({ type: 'setTab', tab: normalizedTab });
      await this.pushAll();
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      UniMcpDashboardProvider.viewType,
      'UniConsole',
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
      }
    );

    this.panel = panel;

    // Attach onDidReceiveMessage BEFORE setting webview.html
    this.disposables.push(
      panel.webview.onDidReceiveMessage((msg) => {
        this.handleMessage(msg).catch((err) => {
          console.error('[UniConsole] Message handling failed:', err);
        });
      })
    );
    panel.webview.html = this.renderHtml(normalizedTab, panel.webview.cspSource);
    this.startChartTickTimer();
    void registerOpenPage({
      id: 'uniconsole.dashboard',
      title: 'UniConsole',
      command: 'uniconsole.open',
      args: [],
      plugin: 'uniconsole',
    });

    panel.onDidDispose(
      () => {
        this.stopChartTickTimer();
        this.panel = undefined;
        this.isDiagnosing = false;
        void unregisterOpenPage('uniconsole.dashboard');
      },
      null,
      this.disposables
    );
  }

  public dispose(): void {
    this.stopChartTickTimer();
    if (this.panel) {
      void unregisterOpenPage('uniconsole.dashboard');
    }
    this.panel?.dispose();
    this.panel = undefined;
    for (const d of this.disposables) {
      try {
        d.dispose();
      } catch {
        // Ignore
      }
    }
    this.disposables.length = 0;
  }

  private startChartTickTimer(): void {
    this.stopChartTickTimer();
    this.chartTickTimer = setInterval(() => {
      if (this.panel && this.panel.visible && !this.rpcMonitor.isPaused()) {
        this.pushRpcChartTick();
      }
    }, 1000);
  }

  private stopChartTickTimer(): void {
    if (this.chartTickTimer) {
      clearInterval(this.chartTickTimer);
      this.chartTickTimer = null;
    }
  }

  private getRpcChartSnapshot(): RpcChartSnapshot {
    return this.rpcMonitor.getChartSnapshot({
      windowSec: this.chartWindowSec,
      chartGroupBy: this.chartGroupBy,
      cumGroupBy: this.cumGroupBy,
    });
  }

  private pushRpcChartTick(): void {
    this.postMessage({
      type: 'rpcChartTick',
      snapshot: this.getRpcChartSnapshot(),
    });
  }

  public setDiagnosis(report: EnvironmentDiagnosisReport): void {
    this.lastDiagnosis = report;
    this.postMessage({ type: 'diagnosis', report });
    this.pushStatus().catch(() => {});
  }

  // ------------------------------------------------------------------
  // Message handling
  // ------------------------------------------------------------------

  private async handleMessage(msg: { type: string; [key: string]: unknown }): Promise<void> {
    switch (msg.type) {
      case 'ready':
        await this.pushAll();
        break;
      case 'refreshAll':
        await this.pushAll();
        this.postMessage({ type: 'notify', kind: 'info', text: '已刷新' });
        break;
      case 'refreshHealth':
        await this.pushGatewayHealth();
        break;
      case 'rpcPauseToggle': {
        const nextPaused = typeof msg.paused === 'boolean' ? msg.paused : !this.rpcMonitor.isPaused();
        this.rpcMonitor.setPaused(nextPaused);
        if (!nextPaused) {
          this.pushRpcChartTick();
        }
        break;
      }
      case 'rpcClear':
        this.rpcMonitor.clear();
        this.postMessage({
          type: 'rpcInit',
          events: [],
          stats: this.rpcMonitor.getStats(),
          chartSnapshot: this.getRpcChartSnapshot(),
        });
        break;
      case 'rpcChartConfig': {
        const w = Number(msg.windowSec);
        if (w === 60 || w === 120 || w === 300) {
          this.chartWindowSec = w;
        }
        const g = String(msg.chartGroupBy ?? '');
        if (g === 'total' || g === 'ns' || g === 'client' || g === 'method' || g === 'status' || g === 'type') {
          this.chartGroupBy = g;
        }
        const cg = String(msg.cumGroupBy ?? '');
        if (cg === 'ns' || cg === 'client' || cg === 'method' || cg === 'type' || cg === 'status') {
          this.cumGroupBy = cg;
        }
        this.pushRpcChartTick();
        break;
      }
      case 'rpcReconnect':
        this.rpcMonitor.reconnect();
        await this.pushGatewayHealth();
        break;
      case 'rpcLoadLogs': {
        const lines = typeof msg.lines === 'number' ? msg.lines : Number(msg.lines) || 120;
        const result = await readServerTailLogs(lines);
        this.postMessage({ type: 'rpcLogs', result });
        break;
      }
      case 'rpcCall': {
        const ns = String(msg.ns ?? '').trim();
        const method = String(msg.method ?? '').trim();
        const paramsJson = typeof msg.paramsJson === 'string' ? msg.paramsJson : '{}';
        const res = await callGatewayRpc(ns, method, paramsJson);
        this.postMessage({ type: 'rpcCallResult', ns, method, result: res });
        break;
      }
      case 'cliRunPreset': {
        const presetId = String(msg.presetId ?? '');
        const fieldValues =
          msg.fieldValues && typeof msg.fieldValues === 'object'
            ? (msg.fieldValues as Record<string, string>)
            : {};
        try {
          const rec = await this.cliRunner.runPreset(presetId, fieldValues);
          this.postMessage({ type: 'cliDone', record: rec, history: this.cliRunner.getHistory() });
        } catch (err) {
          this.postMessage({
            type: 'notify',
            kind: 'error',
            text: `CLI 执行失败: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
        break;
      }
      case 'cliRunCustom': {
        const command = String(msg.command ?? '');
        try {
          const rec = await this.cliRunner.runCustom(command);
          this.postMessage({ type: 'cliDone', record: rec, history: this.cliRunner.getHistory() });
        } catch (err) {
          this.postMessage({
            type: 'notify',
            kind: 'error',
            text: `CLI 执行失败: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
        break;
      }
      case 'cliCancel':
        this.cliRunner.cancel();
        break;
      case 'refreshContext':
        await this.pushContext();
        break;
      case 'runDiagnosis':
        await this.runAndPushDiagnosis();
        break;
      case 'applyPreset': {
        const presetId = msg.presetId as string;
        const target =
          msg.target === 'Global' ? vscode.ConfigurationTarget.Global : vscode.ConfigurationTarget.Workspace;
        try {
          const res = await this.configManager.applyPreset(presetId, target);
          this.postMessage({
            type: 'applyResult',
            kind: 'info',
            text: `已应用预设 "${res.preset.label}"（${res.updatedKeys.length} 项设置更新至${msg.target === 'Global' ? '全局' : '工作区'}）`,
          });
          await this.pushPresets();
        } catch (err) {
          this.postMessage({
            type: 'applyResult',
            kind: 'error',
            text: `应用预设失败: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
        break;
      }
      case 'toggleSetting': {
        const key = msg.key as string;
        try {
          const next = this.cycleSettingValue(key);
          if (next === undefined) {
            throw new Error(`Unsupported setting: ${key}`);
          }
          await this.configManager.updateSetting(key, next.value);
          this.postMessage({ type: 'toggleResult', key, value: next.value, text: `${key} -> ${String(next.value)}` });
        } catch (err) {
          this.postMessage({
            type: 'applyResult',
            kind: 'error',
            text: `切换设置失败: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
        break;
      }
      case 'refreshTools':
        await this.pushTools();
        await this.pushStatus();
        break;
      case 'copyMcpConfig': {
        const extensionPath = path.resolve(__dirname, '..', '..');
        const binPath = path.join(extensionPath, 'bin', 'unimcp-mcp-server.js');
        const snippet = {
          mcpServers: {
            unimcp: {
              command: 'node',
              args: [binPath],
              env: {},
            },
          },
        };
        await vscode.env.clipboard.writeText(JSON.stringify(snippet, null, 2));
        this.postMessage({
          type: 'notify',
          kind: 'info',
          text: 'MCP 配置已复制',
        });
        break;
      }
      case 'copyText': {
        const text = String(msg.text ?? '');
        const label = typeof msg.label === 'string' && msg.label.trim() ? msg.label.trim() : '';
        if (text) {
          await vscode.env.clipboard.writeText(text);
          this.postMessage({
            type: 'notify',
            kind: 'info',
            text: label ? `已复制 ${label}` : '已复制到剪贴板',
          });
        }
        break;
      }
      case 'refreshProtocol':
        await this.pushGatewayHealth();
        await this.pushProtocolInfo();
        break;
      case 'costQuery': {
        const rawRange = String(msg.range ?? '');
        if (rawRange === '24h' || rawRange === '7d' || rawRange === '30d' || rawRange === 'all') {
          this.costRange = rawRange;
        }
        const rawGroup = String(msg.groupBy ?? '');
        if (rawGroup === 'total' || rawGroup === 'provider' || rawGroup === 'model') {
          this.costGroupBy = rawGroup;
        }
        const rawMetric = String(msg.metric ?? '');
        if (rawMetric === 'cost' || rawMetric === 'tokens') {
          this.costMetric = rawMetric;
        }
        await this.pushCostUsage();
        break;
      }
      case 'costSetPricing': {
        const key = String(msg.key ?? '').trim();
        const inputPerM = Number(msg.inputPerM);
        const outputPerM = Number(msg.outputPerM);
        const cacheReadPerM = Number(msg.cacheReadPerM ?? 0);
        const cacheWritePerM = Number(msg.cacheWritePerM ?? 0);
        if (!key || !Number.isFinite(inputPerM) || !Number.isFinite(outputPerM) || inputPerM < 0 || outputPerM < 0) {
          this.postMessage({ type: 'notify', kind: 'error', text: '单价配置参数无效，请填写非负数值与匹配键' });
          break;
        }
        const res = await callGatewayRpc(
          'agents.usage',
          'setPricing',
          JSON.stringify({
            key,
            inputPerM,
            outputPerM,
            cacheReadPerM: Number.isFinite(cacheReadPerM) && cacheReadPerM >= 0 ? cacheReadPerM : 0,
            cacheWritePerM: Number.isFinite(cacheWritePerM) && cacheWritePerM >= 0 ? cacheWritePerM : 0,
          })
        );
        if (res.ok) {
          this.postMessage({ type: 'notify', kind: 'info', text: `已保存单价规则: ${key}` });
          await this.pushCostUsage();
        } else {
          this.postMessage({
            type: 'notify',
            kind: 'error',
            text: `保存单价失败: ${res.error || 'Gateway 不可达'}`,
          });
        }
        break;
      }
      case 'costDeletePricing': {
        const key = String(msg.key ?? '').trim();
        if (!key) break;
        const res = await callGatewayRpc('agents.usage', 'deletePricing', JSON.stringify({ key }));
        if (res.ok) {
          this.postMessage({ type: 'notify', kind: 'info', text: `已移除自定义单价: ${key}` });
          await this.pushCostUsage();
        } else {
          this.postMessage({
            type: 'notify',
            kind: 'error',
            text: `恢复默认单价失败: ${res.error || 'Gateway 不可达'}`,
          });
        }
        break;
      }
      case 'safeRestart': {
        this.postMessage({ type: 'safeRestartState', running: true });
        this.postMessage({
          type: 'notify',
          kind: 'info',
          text: '正在落盘状态并安全重启 UniGateway...',
        });
        const res = await this.sessionCoordinator.safeSaveAndRestart(this.cliRunner, this.rpcMonitor);
        await this.pushGatewayHealth();
        await this.pushProtocolInfo();
        this.postMessage({ type: 'safeRestartState', running: false, result: res });
        this.postMessage({
          type: 'notify',
          kind: res.ok ? 'info' : 'error',
          text: res.ok
            ? `安全重启完成（已恢复 ${res.restoredCount} 个页面）`
            : `安全重启未完全成功: ${res.error || '未知错误'}`,
        });
        break;
      }
      default:
        break;
    }
  }

  // ------------------------------------------------------------------
  // Data pushers
  // ------------------------------------------------------------------

  private async pushAll(): Promise<void> {
    this.postMessage({
      type: 'rpcInit',
      events: this.rpcMonitor.getEvents(),
      stats: this.rpcMonitor.getStats(),
      chartSnapshot: this.getRpcChartSnapshot(),
    });
    this.postMessage({
      type: 'cliInit',
      presets: UE_CLI_PRESETS,
      running: this.cliRunner.isRunning(),
      history: this.cliRunner.getHistory(),
    });
    await Promise.all([
      this.pushGatewayHealth(),
      this.pushStatus(),
      this.pushContext(),
      this.pushPresets(),
      this.pushTools(),
    ]);
    await this.pushProtocolInfo();
    await this.pushCostUsage();
    if (this.lastDiagnosis) {
      this.postMessage({ type: 'diagnosis', report: this.lastDiagnosis });
    } else {
      this.postMessage({ type: 'diagnosis', report: null });
    }
  }

  private async pushProtocolInfo(): Promise<void> {
    const data = await fetchProtocolReference({
      ipcPort: this.bridge.getPort(),
      health: this.lastHealth,
    });
    this.postMessage({ type: 'protocolInfo', data });
  }

  private async pushCostUsage(): Promise<void> {
    const queryParams = JSON.stringify({
      range: this.costRange,
      groupBy: this.costGroupBy,
      metric: this.costMetric,
    });
    const [queryRes, pricingRes] = await Promise.all([
      callGatewayRpc('agents.usage', 'query', queryParams),
      callGatewayRpc('agents.usage', 'getPricing', '{}'),
    ]);
    this.postMessage({
      type: 'costData',
      ok: queryRes.ok,
      range: this.costRange,
      groupBy: this.costGroupBy,
      metric: this.costMetric,
      data: queryRes.ok ? queryRes.result : null,
      pricing: pricingRes.ok ? pricingRes.result : null,
      error: queryRes.ok ? undefined : queryRes.error || 'Gateway 不可达或尚未加载 agents.usage 命名空间',
    });
  }

  private async pushGatewayHealth(): Promise<void> {
    const health = await fetchGatewayHealth();
    this.lastHealth = health;
    this.postMessage({ type: 'gatewayHealth', health });
  }

  private async pushStatus(): Promise<void> {
    const folders = vscode.workspace.workspaceFolders;
    const workspaceName = folders && folders.length > 0 ? folders[0].name : '未打开工作区';
    let score: number | undefined;
    if (this.lastDiagnosis) {
      score = this.lastDiagnosis.overallScore;
    }
    this.postMessage({
      type: 'status',
      port: this.bridge.getPort(),
      workspaceName,
      agentConnections: this.bridge.getConnectionCount(),
      score,
      scoreSummary: this.lastDiagnosis?.summary,
      diagnosisTime: this.lastDiagnosis?.timestamp,
    });
  }

  private async pushContext(): Promise<void> {
    try {
      const snapshot = await this.companion.getSnapshot();
      this.postMessage({ type: 'context', snapshot });
    } catch (err) {
      console.error('[UniConsole] Failed to get companion snapshot:', err);
    }
  }

  private async pushPresets(): Promise<void> {
    const toggles = QUICK_TOGGLES.map((t) => ({
      key: t.key,
      label: t.label,
      value: this.configManager.getSetting(t.key),
    }));
    const presets = CONFIG_PRESETS.map((p) => ({
      id: p.id,
      label: p.label,
      description: p.description,
      settingCount: Object.keys(p.settings).length,
      recommendedExtensions: p.recommendedExtensions ?? [],
    }));
    this.postMessage({ type: 'presets', presets, toggles });
  }

  private async pushTools(): Promise<void> {
    const registry = this.bridge.getRegistry();
    const defs = registry.getToolDefinitions();
    const stats = registry.getToolCallStats();
    const tools = defs.map((d) => {
      const last = stats.lastCalls[d.name];
      return {
        name: d.name,
        description: d.description,
        calls: stats.counts[d.name] ?? 0,
        lastCalledAt: last?.timestamp,
        lastDurationMs: last?.durationMs,
        lastOk: last ? last.ok : undefined,
      };
    });
    this.postMessage({ type: 'tools', tools, totalCalls: stats.totalCalls });
  }

  private async runAndPushDiagnosis(): Promise<void> {
    if (this.isDiagnosing) {
      return;
    }
    this.isDiagnosing = true;
    this.postMessage({ type: 'diagnosisStarted' });
    try {
      const report = await this.diagnostics.runFullDiagnosis();
      this.lastDiagnosis = report;
      this.postMessage({ type: 'diagnosis', report });
      await this.pushStatus();
    } catch (err) {
      this.postMessage({
        type: 'notify',
        kind: 'error',
        text: `诊断失败: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      this.isDiagnosing = false;
    }
  }

  private cycleSettingValue(key: string): { value: unknown } | undefined {
    switch (key) {
      case 'editor.formatOnSave':
      case 'editor.bracketPairColorization.enabled': {
        const cur = !!this.configManager.getSetting(key);
        return { value: !cur };
      }
      case 'typescript.inlayHints.parameterNames.enabled': {
        const cur = this.configManager.getSetting(key);
        return { value: cur === 'all' ? 'none' : 'all' };
      }
      case 'editor.wordWrap': {
        const cur = this.configManager.getSetting(key);
        return { value: cur === 'on' ? 'off' : 'on' };
      }
      default:
        return undefined;
    }
  }

  private postMessage(msg: unknown): void {
    if (this.panel) {
      void this.panel.webview.postMessage(msg).then(undefined, () => {});
    }
  }

  // ------------------------------------------------------------------
  // HTML rendering (public for unit-test verification)
  // ------------------------------------------------------------------

  public renderHtml(initialTab: DashboardTab = 'rpc', cspSource: string = ''): string {
    const safeTab = normalizeDashboardTab(initialTab);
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
    --bg: var(--vscode-editor-background);
    --fg: var(--vscode-foreground);
    --muted: var(--vscode-descriptionForeground);
    --border: var(--vscode-panel-border, rgba(128,128,128,0.25));
    --hover: var(--vscode-list-hoverBackground, rgba(128,128,128,0.08));
    --active-bg: var(--vscode-list-activeSelectionBackground, rgba(128,128,128,0.2));
    --active-fg: var(--vscode-list-activeSelectionForeground, var(--fg));
    --accent: var(--vscode-button-background);
    --accent-fg: var(--vscode-button-foreground);
    --accent-hover: var(--vscode-button-hoverBackground);
    --sec-bg: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.14));
    --sec-fg: var(--vscode-button-secondaryForeground, var(--fg));
    --sec-hover: var(--vscode-button-secondaryHoverBackground, var(--hover));
    --focus: var(--vscode-focusBorder);
    --ok: var(--vscode-testing-iconPassed, var(--vscode-charts-green));
    --err: var(--vscode-errorForeground, var(--vscode-charts-red));
    --warn: var(--vscode-editorWarning-foreground, var(--vscode-charts-yellow));
    --code-bg: var(--vscode-textCodeBlock-background, rgba(128,128,128,0.12));
    --input-bg: var(--vscode-input-background);
    --input-fg: var(--vscode-input-foreground, var(--fg));
    --input-border: var(--vscode-input-border, var(--border));
    --chart-c0: var(--vscode-charts-blue, var(--focus));
    --chart-c1: var(--vscode-charts-green, var(--ok));
    --chart-c2: var(--vscode-charts-orange, var(--warn));
    --chart-c3: var(--vscode-charts-purple, var(--focus));
    --chart-c4: var(--vscode-charts-red, var(--err));
    --chart-c5: var(--vscode-charts-yellow, var(--warn));
  }
  * { box-sizing: border-box; }
  html, body { padding: 0; margin: 0; }
  body {
    background: var(--bg); color: var(--fg);
    font-family: var(--vscode-font-family); font-size: var(--vscode-font-size, 13px); line-height: 1.5;
  }
  .wrap { max-width: 1200px; margin: 0 auto; padding: 14px 22px 32px; }

  /* Header */
  .header { display: flex; align-items: center; gap: 8px; padding-bottom: 10px; }
  .title { font-size: 15px; font-weight: 600; margin: 0; }
  .header .spacer { flex: 1; }
  .status { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); }
  .status .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); flex: none; }
  .status.on .dot { background: var(--ok); }
  .status.off .dot { background: var(--err); }
  .sep { color: var(--muted); opacity: .5; font-size: 12px; }

  /* Buttons & Inputs */
  .btn {
    background: var(--accent); color: var(--accent-fg); border: none; border-radius: 3px;
    padding: 4px 12px; font-size: 12px; cursor: pointer; font-family: inherit;
  }
  .btn:hover { background: var(--accent-hover); }
  .btn.secondary { background: var(--sec-bg); color: var(--sec-fg); }
  .btn.secondary:hover { background: var(--sec-hover); }
  .btn.danger { background: var(--err); color: var(--bg); }
  .btn.link { background: none; color: var(--vscode-textLink-foreground); padding: 4px 6px; }
  .btn.link:hover { text-decoration: underline; background: none; }
  .btn:disabled { opacity: .5; cursor: default; }
  .icon-btn {
    background: none; border: none; color: var(--muted); cursor: pointer; padding: 4px; border-radius: 3px;
    display: inline-flex; align-items: center; justify-content: center;
  }
  .icon-btn:hover { color: var(--fg); background: var(--hover); }
  .icon-btn svg { width: 16px; height: 16px; fill: currentColor; }
  button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible {
    outline: 1px solid var(--focus); outline-offset: 1px;
  }
  .input, .select, .textarea {
    background: var(--input-bg); color: var(--input-fg);
    border: 1px solid var(--input-border); border-radius: 3px;
    padding: 4px 8px; font-size: 12px; font-family: inherit;
  }
  .textarea {
    font-family: var(--vscode-editor-font-family, monospace);
    resize: vertical; width: 100%; min-height: 64px;
  }

  /* Tabs */
  .tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--border); }
  .tab-btn {
    background: none; border: none; color: var(--muted); font-size: 13px; padding: 6px 14px;
    cursor: pointer; border-bottom: 2px solid transparent; margin-bottom: -1px; font-family: inherit;
  }
  .tab-btn:hover { color: var(--fg); }
  .tab-btn.active { color: var(--fg); border-bottom-color: var(--focus); font-weight: 600; }
  .tab-pane { display: none; padding-top: 14px; }
  .tab-pane.active { display: block; }

  /* Layout */
  .kpi-strip {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(126px, 1fr));
    gap: 8px; margin-bottom: 12px;
  }
  .kpi {
    border: 1px solid var(--border); border-radius: 4px; padding: 7px 10px;
  }
  .kpi .k { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: .03em; }
  .kpi .v { font-size: 15px; font-weight: 600; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .kpi .v.mono { font-family: var(--vscode-editor-font-family, monospace); font-size: 13px; }
  .kpi .sub { font-size: 11px; color: var(--muted); margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  /* Real-Time Chart & Cumulative Stats */
  .chart-card {
    border: 1px solid var(--border); border-radius: 4px; padding: 12px 14px; margin-bottom: 14px;
  }
  .chart-header {
    display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 10px;
  }
  .chart-title {
    font-size: 12px; font-weight: 600; color: var(--fg); margin-right: 4px;
  }
  .chart-controls {
    display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px;
  }
  .chart-actions {
    margin-left: auto; display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px;
  }
  .chart-svg-wrap {
    width: 100%; overflow: hidden;
  }
  #rpcLineChartSvg {
    width: 100%; height: 220px; display: block;
  }
  .chart-grid-line { stroke: var(--border); stroke-width: 1; stroke-dasharray: 3 3; }
  .chart-axis-line { stroke: var(--border); stroke-width: 1; }
  .chart-axis-text { fill: var(--muted); font-size: 10px; font-family: var(--vscode-editor-font-family, monospace); }
  .chart-legend {
    display: flex; flex-wrap: wrap; gap: 8px 14px; margin-top: 8px; padding-top: 8px;
    border-top: 1px solid var(--border); font-size: 11px;
  }
  .legend-item {
    display: inline-flex; align-items: center; gap: 6px; cursor: pointer;
    padding: 2px 6px; border-radius: 3px; border: 1px solid transparent;
    color: var(--fg); background: none; font-family: inherit; font-size: 11px;
  }
  .legend-item:hover { background: var(--hover); }
  .legend-item.active { border-color: var(--focus); background: var(--hover); }
  .legend-item.dim { opacity: .45; }
  .legend-swatch { width: 9px; height: 9px; border-radius: 2px; flex: none; display: inline-block; }
  .legend-meta { color: var(--muted); font-family: var(--vscode-editor-font-family, monospace); }

  .badge {
    display: inline-block; padding: 1px 7px; border-radius: 999px; font-size: 11px;
    background: var(--code-bg); border: 1px solid var(--border); color: var(--fg);
    font-family: var(--vscode-editor-font-family, monospace); text-transform: none; letter-spacing: 0;
  }
  .cum-share { display: flex; align-items: center; gap: 8px; min-width: 110px; }
  .cum-bar-track {
    flex: 1; height: 6px; border-radius: 3px; background: var(--code-bg); overflow: hidden; min-width: 54px;
  }
  .cum-bar-fill { height: 100%; border-radius: 3px; background: var(--chart-c0); }
  .cum-pct { font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; color: var(--muted); width: 42px; text-align: right; flex: none; }

  details.diag-details {
    border: 1px solid var(--border); border-radius: 4px; margin-top: 10px;
  }
  details.diag-details > summary {
    cursor: pointer; padding: 7px 12px; font-size: 12px; font-weight: 600; color: var(--muted);
    list-style: none; display: flex; align-items: center; gap: 8px; user-select: none;
  }
  details.diag-details > summary::-webkit-details-marker { display: none; }
  details.diag-details > summary::before {
    content: '+'; font-family: var(--vscode-editor-font-family, monospace); width: 12px; text-align: center;
  }
  details.diag-details[open] > summary::before { content: '-'; }
  details.diag-details[open] > summary { border-bottom: 1px solid var(--border); color: var(--fg); }
  .diag-details-body { padding: 10px 12px; }

  .toolbar {
    display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 10px;
  }
  .toolbar .grow { flex: 1; min-width: 160px; }

  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 20px; }
  .wide { grid-column: 1 / -1; }
  .section { min-width: 0; }
  .section + .section { margin-top: 18px; }
  .grid .section + .section { margin-top: 0; }
  h3 {
    margin: 0 0 8px; font-size: 11px; text-transform: uppercase; letter-spacing: .04em;
    color: var(--muted); font-weight: 600; display: flex; align-items: center; gap: 8px;
  }
  h3 .right { margin-left: auto; text-transform: none; letter-spacing: 0; font-weight: 400; display: inline-flex; gap: 6px; align-items: center; }

  /* Tables & Blocks */
  .table-wrap {
    border: 1px solid var(--border); border-radius: 4px; overflow: auto; max-height: 300px;
  }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th {
    position: sticky; top: 0; background: var(--bg);
    text-align: left; color: var(--muted); font-weight: 500;
    padding: 5px 8px; font-size: 11px; border-bottom: 1px solid var(--border);
  }
  td { padding: 4px 8px; vertical-align: top; border-bottom: 1px solid var(--border); }
  tr:last-child td { border-bottom: none; }
  tr:hover td { background: var(--hover); }
  tr.selected td { background: var(--active-bg); color: var(--active-fg); }
  .st { display: inline-block; width: 7px; height: 7px; border-radius: 50%; }
  .st.ok { background: var(--ok); }
  .st.err { background: var(--err); }
  .st.na { background: var(--muted); opacity: .5; }

  code, .mono {
    font-family: var(--vscode-editor-font-family, monospace);
    background: var(--code-bg); border-radius: 3px; padding: 0 4px; font-size: 12px;
  }
  pre.block {
    background: var(--code-bg); border: 1px solid var(--border); border-radius: 4px;
    padding: 8px 10px; overflow: auto; font-size: 12px; margin: 6px 0 0;
    white-space: pre-wrap; word-break: break-word; max-height: 240px;
    font-family: var(--vscode-editor-font-family, monospace);
  }
  pre.terminal {
    background: var(--code-bg); border: 1px solid var(--border); border-radius: 4px;
    padding: 10px 12px; overflow: auto; font-size: 12px; margin: 8px 0 0;
    white-space: pre-wrap; word-break: break-word; min-height: 180px; max-height: 340px;
    font-family: var(--vscode-editor-font-family, monospace);
  }
  .term-err { color: var(--err); }
  .term-sys { color: var(--muted); }

  /* RPC Split */
  .rpc-bottom { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-top: 14px; }
  @media (max-width: 820px) { .rpc-bottom { grid-template-columns: 1fr; } }
  .card-box { border: 1px solid var(--border); border-radius: 4px; padding: 10px 12px; }
  .form-row { display: flex; gap: 8px; margin-bottom: 8px; align-items: center; }
  .form-row .input { flex: 1; }
  .form-group { margin-bottom: 8px; }
  .form-group label { display: block; font-size: 11px; color: var(--muted); margin-bottom: 3px; }
  .form-group .input { width: 100%; }

  /* CLI Layout */
  .cli-layout { display: grid; grid-template-columns: 240px 1fr; gap: 16px; }
  @media (max-width: 760px) { .cli-layout { grid-template-columns: 1fr; } }
  .preset-cat { font-size: 11px; color: var(--muted); font-weight: 600; margin: 10px 0 4px; }
  .preset-cat:first-child { margin-top: 0; }
  .cli-preset-btn {
    width: 100%; text-align: left; background: none; border: 1px solid transparent;
    color: var(--fg); border-radius: 3px; padding: 5px 8px; font-size: 12px;
    cursor: pointer; font-family: var(--vscode-editor-font-family, monospace);
    display: block; margin-bottom: 2px;
  }
  .cli-preset-btn:hover { background: var(--hover); }
  .cli-preset-btn.active { background: var(--active-bg); color: var(--active-fg); border-color: var(--focus); }
  .cmd-preview {
    background: var(--code-bg); border: 1px solid var(--border); border-radius: 3px;
    padding: 6px 10px; font-family: var(--vscode-editor-font-family, monospace); font-size: 12px;
    margin-bottom: 10px; overflow-x: auto; white-space: nowrap;
  }
  .hist-list { list-style: none; margin: 0; padding: 0; max-height: 160px; overflow: auto; }
  .hist-item {
    display: flex; align-items: center; gap: 8px; padding: 4px 6px; border-radius: 3px;
    cursor: pointer; font-size: 12px;
  }
  .hist-item:hover { background: var(--hover); }
  .hist-item .cmd { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--vscode-editor-font-family, monospace); }
  .hist-item .meta { color: var(--muted); font-size: 11px; flex: none; }

  /* Companion / Diagnostics / Presets / MCP */
  .kv { display: grid; grid-template-columns: 72px 1fr; gap: 4px 12px; margin: 0; }
  .kv dt { color: var(--muted); font-size: 12px; }
  .kv dd { margin: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sub { color: var(--muted); font-size: 12px; }
  .chip { display: inline-block; padding: 0 8px; border-radius: 999px; font-size: 11px; border: 1px solid var(--border); color: var(--muted); margin: 0 4px 0 0; }
  .state-on { color: var(--ok); }
  .state-off { color: var(--muted); }
  .state-warn { color: var(--warn); }
  .state-err { color: var(--err); }
  .empty { color: var(--muted); font-size: 12px; }
  ul.files { margin: 4px 0 0; padding: 0; list-style: none; font-size: 12px; color: var(--muted); }
  ul.files li { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .events { list-style: none; margin: 0; padding: 0; }
  .events li { display: flex; gap: 12px; padding: 3px 0; align-items: baseline; }
  .events .t { color: var(--muted); font-size: 12px; flex: none; width: 64px; }
  .events .d { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .diag-hero { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; padding-bottom: 8px; }
  .ring { position: relative; width: 72px; height: 72px; flex: none; }
  .ring svg { transform: rotate(-90deg); }
  .ring .track { stroke: var(--border); }
  .ring .val { fill: none; stroke-linecap: round; transition: stroke-dashoffset .6s ease; }
  .ring .num { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; }
  .ring .num b { font-size: 18px; font-weight: 600; }
  .row { display: flex; align-items: baseline; gap: 12px; padding: 4px 0; }
  .row .grow { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .switch-row { display: flex; align-items: center; gap: 12px; padding: 4px 0; }
  .switch {
    width: 28px; height: 16px; border-radius: 999px; background: var(--input-bg); border: 1px solid var(--border);
    position: relative; cursor: pointer; flex: none;
  }
  .switch::after {
    content: ''; position: absolute; top: 2px; left: 2px; width: 10px; height: 10px; border-radius: 50%;
    background: var(--muted); transition: left .15s ease, background .15s ease;
  }
  .switch.on { border-color: var(--focus); }
  .switch.on::after { left: 14px; background: var(--focus); }
  .switch-row .lbl { flex: 1; }
  .switch-row .val { font-size: 12px; color: var(--muted); }
  .preset-list .item {
    display: flex; align-items: center; gap: 12px; padding: 6px 8px; margin: 0 -8px; border-radius: 3px;
  }
  .preset-list .item:hover { background: var(--hover); }
  .preset-list .main { flex: 1; min-width: 0; }
  .preset-list .name { font-weight: 600; }
  .preset-list .desc { color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .hover-actions { display: flex; gap: 4px; }
  .tool-row { display: flex; gap: 12px; align-items: baseline; padding: 4px 8px; margin: 0 -8px; border-radius: 3px; }
  .tool-row:hover { background: var(--hover); }
  .tool-row .tname { flex: 1; min-width: 0; font-family: var(--vscode-editor-font-family, monospace); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tool-row .tstat { font-size: 12px; color: var(--muted); display: flex; gap: 8px; }
  .tstat .ok { color: var(--ok); }
  .tstat .fail { color: var(--err); }

  #toast {
    position: fixed; right: 16px; bottom: 16px; max-width: 420px; padding: 8px 12px; border-radius: 3px;
    background: var(--vscode-notifications-background, var(--bg)); color: var(--vscode-notifications-foreground, var(--fg));
    border: 1px solid var(--vscode-notifications-border, var(--border)); font-size: 12px; display: none; z-index: 99;
    box-shadow: 0 2px 8px var(--vscode-widget-shadow, rgba(0,0,0,.3));
  }
  #toast.show { display: block; }
  #toast.error { border-color: var(--err); }
  .spin {
    display: inline-block; width: 10px; height: 10px; border: 2px solid var(--border);
    border-top-color: var(--focus); border-radius: 50%; vertical-align: -1px; margin-right: 4px;
    animation: spin 1s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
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
  .proto-summary-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 8px;
    margin-bottom: 14px;
  }
  .proto-ep-card {
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 8px 10px;
    background: var(--bg);
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .proto-ep-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-size: 11px;
    color: var(--muted);
  }
  .proto-ep-val {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 12px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .btn.xs {
    padding: 2px 7px;
    font-size: 11px;
  }
  .cost-pricing-editor {
    display: none;
    border: 1px solid var(--focus);
    border-radius: 4px;
    padding: 10px 12px;
    margin-bottom: 12px;
    background: var(--code-bg);
  }
  .cost-pricing-editor.show {
    display: block;
  }
  .cost-pricing-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: 8px;
    margin: 8px 0;
  }
  .cost-rate-cell {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .cost-src-tag {
    display: inline-block;
    padding: 0 5px;
    border-radius: 3px;
    font-size: 10px;
    border: 1px solid var(--border);
    color: var(--muted);
    margin-left: 4px;
  }
  .cost-src-tag.override {
    border-color: var(--focus);
    color: var(--fg);
  }
</style>
</head>
<body>
<div class="wrap">
  <div class="header">
    <h1 class="title" id="title">UniConsole</h1>
    <span class="sep">/</span>
    <span class="status" id="badge-ws">-</span>
    <span class="spacer"></span>
    <span class="status" id="badge-gw"><span class="dot"></span><span id="gw-head-text">Gateway 检测中</span></span>
    <span class="sep">|</span>
    <span class="status" id="badge-run"><span class="dot"></span><span id="run-text">Bridge 启动中</span></span>
    <span class="sep">|</span>
    <span class="status" id="badge-agent">-</span>
    <button class="icon-btn" id="btn-copy-mcp" title="复制 MCP 配置">${svgIcon('copy')}</button>
    <button class="icon-btn" id="btn-refresh-all" title="刷新全部">${svgIcon('refresh')}</button>
  </div>

  <div class="tabs">
    <button class="tab-btn uc-btn-ico" data-tab="rpc">${svgIcon('pulse')}<span>RPC 监控</span></button>
    <button class="tab-btn uc-btn-ico" data-tab="cli">${svgIcon('terminal')}<span>ue CLI</span></button>
    <button class="tab-btn uc-btn-ico" data-tab="context">${svgIcon('eye')}<span>IDE 伴侣</span></button>
    <button class="tab-btn uc-btn-ico" data-tab="mcp">${svgIcon('plug')}<span>MCP 桥接</span></button>
    <button class="tab-btn uc-btn-ico" data-tab="protocol">${svgIcon('book')}<span>连接协议</span></button>
    <button class="tab-btn uc-btn-ico" data-tab="cost">${svgIcon('chart')}<span>成本与用量</span></button>
  </div>

  <!-- Tab 1: RPC Monitor -->
  <div class="tab-pane" id="tab-rpc">
    <div class="kpi-strip">
      <div class="kpi"><div class="k">Gateway 状态</div><div class="v" id="kpi-status">检测中</div><div class="sub" id="kpi-ws">WS: -</div></div>
      <div class="kpi"><div class="k">Server URL</div><div class="v mono" id="kpi-url">-</div><div class="sub" id="kpi-vault">-</div></div>
      <div class="kpi"><div class="k">已注册方法</div><div class="v mono" id="kpi-methods">-</div><div class="sub" id="kpi-version">-</div></div>
      <div class="kpi"><div class="k">当前速率</div><div class="v mono" id="kpi-cur-rate">0 /s</div><div class="sub" id="kpi-rate">均 0.00 /s</div></div>
      <div class="kpi"><div class="k">峰值速率</div><div class="v mono" id="kpi-peak-rate">0 /s</div><div class="sub" id="kpi-window-sub">窗口: 60s</div></div>
      <div class="kpi"><div class="k">累积调用</div><div class="v mono" id="kpi-events">0</div><div class="sub" id="kpi-rpc-count">RPC: 0</div></div>
      <div class="kpi"><div class="k">错误计数</div><div class="v mono" id="kpi-errors">0</div><div class="sub" id="kpi-err-rate">错误率 0.0%</div></div>
    </div>

    <!-- Center Main Stage: Real-Time Call Frequency Line Chart -->
    <div class="chart-card">
      <div class="chart-header">
        <span class="chart-title">实时调用频率 (Calls / sec)</span>
        <div class="chart-controls">
          <select class="select" id="rpcChartGroupBy" title="统计字段">
            <option value="total" selected>总计 (Total)</option>
            <option value="ns">按命名空间 (ns)</option>
            <option value="client">按客户端 (client)</option>
            <option value="method">按方法 (ns.method)</option>
            <option value="type">按事件类型 (type)</option>
            <option value="status">按状态 (ok/error)</option>
          </select>
          <select class="select" id="rpcChartWindow" title="时间窗口">
            <option value="60" selected>60s</option>
            <option value="120">120s</option>
            <option value="300">5m</option>
          </select>
        </div>
        <div class="chart-actions">
          <button class="btn secondary uc-btn-ico" id="btn-rpc-pause">${svgIcon('pause', 'uc-ico-sm')}<span id="btn-rpc-pause-label">暂停</span></button>
          <button class="btn secondary uc-btn-ico" id="btn-rpc-clear">${svgIcon('clear', 'uc-ico-sm')}<span>清空重置</span></button>
          <button class="btn secondary uc-btn-ico" id="btn-rpc-reconnect">${svgIcon('reconnect', 'uc-ico-sm')}<span>重连 WS</span></button>
          <button class="btn secondary uc-btn-ico" id="btn-rpc-health">${svgIcon('refresh', 'uc-ico-sm')}<span>刷新健康</span></button>
          <button class="btn uc-btn-ico" id="btn-rpc-safe-restart">${svgIcon('restart', 'uc-ico-sm')}<span>安全保存并重启</span></button>
        </div>
      </div>
      <div class="chart-svg-wrap">
        <svg id="rpcLineChartSvg" viewBox="0 0 860 220" role="img" aria-label="Real-Time RPC Call Frequency Line Chart"></svg>
      </div>
      <div class="chart-legend" id="rpcChartLegend">
        <span class="empty">等待实时调用数据...</span>
      </div>
    </div>

    <!-- Bottom Main Section: Cumulative Call Frequency Stats Table -->
    <div class="card-box" id="rpcCumulativeSection">
      <h3>
        <span>按类型调用频率累积统计</span>
        <span class="badge" id="rpcCumTotalBadge">0 次</span>
        <span class="right">
          <select class="select" id="rpcCumGroupBy" title="累积统计维度">
            <option value="type" selected>按类型 (type)</option>
            <option value="ns">按命名空间 (ns)</option>
            <option value="client">按客户端 (client)</option>
            <option value="method">按方法 (ns.method)</option>
            <option value="status">按状态 (status)</option>
          </select>
        </span>
      </h3>
      <div class="table-wrap" style="max-height:280px;">
        <table>
          <thead>
            <tr>
              <th>分类 / 名称</th>
              <th style="width:86px;">累积次数</th>
              <th style="width:150px;">占比</th>
              <th style="width:96px;">实时速率 (/s)</th>
              <th style="width:72px;">错误数</th>
              <th style="width:102px;">平均耗时 (ms)</th>
              <th style="width:88px;">最近调用</th>
            </tr>
          </thead>
          <tbody id="rpcCumTableBody">
            <tr><td colspan="7" class="empty">暂无累积调用记录</td></tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Secondary Diagnostic Panels (Collapsible) -->
    <details class="diag-details" id="rpc-events-details">
      <summary>实时事件明细 <span class="badge" id="rpc-events-count-badge">0</span></summary>
      <div class="diag-details-body">
        <div class="toolbar">
          <select class="select" id="rpc-filter-ns" title="按命名空间过滤">
            <option value="all">全部命名空间</option>
          </select>
          <select class="select" id="rpc-filter-status" title="按状态过滤">
            <option value="all">全部状态</option>
            <option value="ok">仅成功</option>
            <option value="err">仅错误</option>
          </select>
          <input class="input grow" id="rpc-filter-kw" type="text" placeholder="按方法 / 客户端 / 摘要关键字搜索..." />
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th style="width:76px;">时间</th>
                <th style="width:28px;">状态</th>
                <th style="width:180px;">命名空间.方法</th>
                <th style="width:130px;">客户端</th>
                <th>摘要</th>
              </tr>
            </thead>
            <tbody id="rpc-tbody">
              <tr><td colspan="5" class="empty">等待 Gateway WS 事件...</td></tr>
            </tbody>
          </table>
        </div>
        <pre class="block" id="rpc-event-detail" style="display:none;"></pre>
      </div>
    </details>

    <details class="diag-details" id="rpc-debugger-details">
      <summary>RPC 调试器 <span class="sub" id="rpc-debug-meta"></span></summary>
      <div class="diag-details-body">
        <div class="form-row">
          <input class="input" id="rpc-dbg-ns" type="text" placeholder="ns (如 server / vault / db)" value="server" />
          <input class="input" id="rpc-dbg-method" type="text" placeholder="method (如 info)" value="info" />
          <button class="btn uc-btn-ico" id="btn-rpc-send">${svgIcon('play', 'uc-ico-sm')}<span>发送 RPC</span></button>
        </div>
        <div class="form-group">
          <label for="rpc-dbg-params">JSON 参数</label>
          <textarea class="textarea" id="rpc-dbg-params">{}</textarea>
        </div>
        <pre class="block" id="rpc-dbg-out">尚未发送请求</pre>
      </div>
    </details>

    <details class="diag-details" id="rpc-logs-details">
      <summary>原始服务端日志 (低频诊断)</summary>
      <div class="diag-details-body">
        <div class="toolbar">
          <span class="sub grow" id="log-file-path">点击“刷新日志”读取活跃 Server 日志</span>
          <select class="select" id="log-lines-select">
            <option value="80">80 行</option>
            <option value="120" selected>120 行</option>
            <option value="200">200 行</option>
          </select>
          <button class="btn secondary uc-btn-ico" id="btn-load-logs">${svgIcon('refresh', 'uc-ico-sm')}<span>刷新日志</span></button>
        </div>
        <pre class="block" id="log-tail-out">暂无日志输出</pre>
      </div>
    </details>
  </div>

  <!-- Tab 2: ue CLI -->
  <div class="tab-pane" id="tab-cli">
    <div class="cli-layout">
      <div class="card-box">
        <h3>命令目录</h3>
        <div id="cli-preset-list"><div class="empty">加载中...</div></div>
      </div>

      <div class="section">
        <div class="card-box">
          <h3 id="cli-selected-title">选择命令</h3>
          <div class="sub" id="cli-selected-desc" style="margin-bottom:8px;">-</div>
          <div id="cli-fields"></div>
          <div class="cmd-preview" id="cli-preview">$ ue status</div>
          <div class="toolbar" style="margin-bottom:8px;">
            <button class="btn uc-btn-ico" id="btn-cli-run">${svgIcon('play', 'uc-ico-sm')}<span>运行</span></button>
            <button class="btn danger uc-btn-ico" id="btn-cli-stop" disabled>${svgIcon('stop', 'uc-ico-sm')}<span>停止</span></button>
            <button class="btn secondary uc-btn-ico" id="btn-cli-clear">${svgIcon('clear', 'uc-ico-sm')}<span>清空输出</span></button>
          </div>
          <div class="form-row" style="margin-bottom:0;">
            <input class="input" id="cli-custom-input" type="text" placeholder="自定义 ue 命令，例如: status --json 或 sql &quot;SELECT 1&quot;" />
            <button class="btn secondary uc-btn-ico" id="btn-cli-run-custom">${svgIcon('play', 'uc-ico-sm')}<span>运行自定义</span></button>
          </div>
        </div>

        <div class="section">
          <h3>终端输出 <span class="right" id="cli-run-meta"></span></h3>
          <pre class="terminal" id="cli-output">就绪。</pre>
        </div>

        <div class="section">
          <h3>最近历史 <span class="right" id="cli-hist-count">0 条</span></h3>
          <div class="card-box">
            <ul class="hist-list" id="cli-history"><li class="empty">暂无执行记录</li></ul>
          </div>
        </div>
      </div>
    </div>
  </div>

  <!-- Tab 3: IDE Companion (Context + Diagnostics + Settings Tuner) -->
  <div class="tab-pane" id="tab-context">
    <div class="grid">
      <div class="section">
        <h3>编辑器</h3>
        <div id="ctx-active" class="empty">加载中...</div>
      </div>
      <div class="section">
        <h3>Git</h3>
        <div id="ctx-git" class="empty">加载中...</div>
      </div>
      <div class="section">
        <h3>运行时</h3>
        <div id="ctx-runtime" class="empty">加载中...</div>
      </div>
      <div class="section wide">
        <h3>最近开发事件 <span class="right" id="ctx-events-count"></span></h3>
        <ul class="events" id="ctx-events"><li class="empty">加载中...</li></ul>
      </div>
    </div>

    <div class="section" style="margin-top:22px; border-top:1px solid var(--border); padding-top:16px;">
      <h3>环境诊断</h3>
      <div class="diag-hero">
        <div class="ring">
          <svg width="72" height="72">
            <circle class="track" cx="36" cy="36" r="30" fill="none" stroke-width="6"></circle>
            <circle class="val" id="ring-val" cx="36" cy="36" r="30" fill="none" stroke-width="6"></circle>
          </svg>
          <div class="num"><b id="score-num">-</b></div>
        </div>
        <div style="flex:1;min-width:220px;">
          <div id="diag-summary" class="empty">尚未诊断</div>
          <div id="diag-meta" class="sub" style="margin-top:4px;"></div>
        </div>
        <button class="btn uc-btn-ico" id="btn-run-diag" title="扫描工具链、编译器与 .vscode 配置">${svgIcon('pulse', 'uc-ico-sm')}<span>立即诊断</span></button>
      </div>
      <div class="grid" style="margin-top:12px;">
        <div class="section wide">
          <h3>工具链</h3>
          <div class="table-wrap" style="max-height:220px;"><table>
            <thead><tr><th style="width:24px;"></th><th>工具</th><th>版本</th><th style="width:72px;">要求</th></tr></thead>
            <tbody id="diag-tools"><tr><td colspan="4" class="empty">-</td></tr></tbody>
          </table></div>
        </div>
        <div class="section">
          <h3>.vscode 配置</h3>
          <div id="diag-configs" class="empty">-</div>
        </div>
        <div class="section">
          <h3>推荐扩展</h3>
          <div id="diag-exts" class="empty">-</div>
        </div>
      </div>
    </div>

    <div class="section" style="margin-top:22px; border-top:1px solid var(--border); padding-top:16px;">
      <div class="grid">
        <div class="section">
          <h3>快捷开关</h3>
          <div id="preset-toggles"><div class="empty">加载中...</div></div>
        </div>
        <div class="section">
          <h3>工作区预设</h3>
          <div class="preset-list" id="preset-grid"></div>
        </div>
      </div>
    </div>
  </div>

  <!-- Tab 4: MCP Bridge -->
  <div class="tab-pane" id="tab-mcp">
    <div class="kpi-strip">
      <div class="kpi"><div class="k">IPC 桥接状态</div><div class="v" id="mcp-kpi-state">-</div><div class="sub" id="mcp-kpi-port">Port: -</div></div>
      <div class="kpi"><div class="k">已连 Agent</div><div class="v mono" id="mcp-kpi-agents">0</div><div class="sub">本地 Loopback IPC</div></div>
      <div class="kpi"><div class="k">已注册工具</div><div class="v mono" id="mcp-kpi-tool-count">0</div><div class="sub" id="mcp-kpi-calls">累计调用 0 次</div></div>
    </div>
    <div class="toolbar">
      <button class="btn uc-btn-ico" id="btn-mcp-copy-2">${svgIcon('copy', 'uc-ico-sm')}<span>复制 MCP 配置</span></button>
      <button class="btn secondary uc-btn-ico" id="btn-mcp-refresh">${svgIcon('refresh', 'uc-ico-sm')}<span>刷新工具列表</span></button>
    </div>
    <div class="section">
      <h3>MCP 工具注册表 <span class="right" id="tools-total"></span></h3>
      <div id="tools-list"><div class="empty">加载中...</div></div>
    </div>
  </div>

  <!-- Tab 5: Connection Protocol Reference -->
  <div class="tab-pane" id="tab-protocol">
    <div class="toolbar">
      <span class="sub grow" id="proto-source-meta">实时端点与 Union 协议参考</span>
      <button class="btn secondary uc-btn-ico" id="btn-proto-refresh">${svgIcon('refresh', 'uc-ico-sm')}<span>刷新协议信息</span></button>
    </div>

    <div class="proto-summary-grid" id="proto-summary-grid">
      <div class="proto-ep-card">
        <div class="proto-ep-head"><span>HTTP JSON-RPC</span><button type="button" class="btn secondary xs" id="proto-copy-http" data-copy-text="http://127.0.0.1:47290/rpc" data-copy-label="HTTP RPC">复制</button></div>
        <div class="proto-ep-val" id="proto-val-http">http://127.0.0.1:47290/rpc</div>
      </div>
      <div class="proto-ep-card">
        <div class="proto-ep-head"><span>WebSocket Events</span><button type="button" class="btn secondary xs" id="proto-copy-ws" data-copy-text="ws://127.0.0.1:47290/ws" data-copy-label="WS Events">复制</button></div>
        <div class="proto-ep-val" id="proto-val-ws">ws://127.0.0.1:47290/ws</div>
      </div>
      <div class="proto-ep-card">
        <div class="proto-ep-head"><span>Health Probe</span><button type="button" class="btn secondary xs" id="proto-copy-health" data-copy-text="http://127.0.0.1:47290/health" data-copy-label="Health URL">复制</button></div>
        <div class="proto-ep-val" id="proto-val-health">http://127.0.0.1:47290/health</div>
      </div>
      <div class="proto-ep-card">
        <div class="proto-ep-head"><span>Local MCP IPC</span><button type="button" class="btn secondary xs" id="proto-copy-ipc" data-copy-text="127.0.0.1:47291" data-copy-label="MCP IPC">复制</button></div>
        <div class="proto-ep-val" id="proto-val-ipc">127.0.0.1:47291</div>
      </div>
      <div class="proto-ep-card">
        <div class="proto-ep-head"><span>Active Vault</span><button type="button" class="btn secondary xs" id="proto-copy-vault" data-copy-text="" data-copy-label="Active Vault">复制</button></div>
        <div class="proto-ep-val" id="proto-val-vault">-</div>
      </div>
      <div class="proto-ep-card">
        <div class="proto-ep-head"><span>已注册 RPC 方法</span><span class="sub" id="proto-val-ver">-</span></div>
        <div class="proto-ep-val" id="proto-val-methods">-</div>
      </div>
    </div>

    <div class="card-box" style="margin-bottom:14px;">
      <h3><span>传输与网关协议参考表</span><span class="badge" id="proto-net-count">5</span></h3>
      <div class="table-wrap" style="max-height:320px;">
        <table>
          <thead>
            <tr>
              <th style="width:170px;">名称 / 端点</th>
              <th style="width:165px;">协议</th>
              <th>载荷 / 事件契约</th>
              <th style="width:104px;">示例</th>
            </tr>
          </thead>
          <tbody id="protocol-network-tbody">
            <tr><td colspan="4" class="empty">加载中...</td></tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="card-box">
      <h3><span>Union 资产文件协议速查表</span><span class="badge" id="proto-asset-count">11</span></h3>
      <div class="table-wrap" style="max-height:360px;">
        <table>
          <thead>
            <tr>
              <th style="width:86px;">扩展名</th>
              <th style="width:120px;">归属插件</th>
              <th style="width:200px;">典型位置</th>
              <th>用途说明</th>
            </tr>
          </thead>
          <tbody id="protocol-assets-tbody">
            <tr><td colspan="4" class="empty">加载中...</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>

  <!-- Tab 6: LLM Cost & Usage Ledger -->
  <div class="tab-pane" id="tab-cost">
    <div class="kpi-strip">
      <div class="kpi"><div class="k">总费用 (USD)</div><div class="v mono" id="cost-kpi-total-usd">$0.0000</div><div class="sub" id="cost-kpi-range-sub">近 7 天</div></div>
      <div class="kpi"><div class="k">总 Token</div><div class="v mono" id="cost-kpi-total-tokens">0</div><div class="sub">输入 + 输出 + 缓存</div></div>
      <div class="kpi"><div class="k">输入 Token</div><div class="v mono" id="cost-kpi-input-tokens">0</div><div class="sub">Prompt Tokens</div></div>
      <div class="kpi"><div class="k">输出 Token</div><div class="v mono" id="cost-kpi-output-tokens">0</div><div class="sub">Completion Tokens</div></div>
      <div class="kpi"><div class="k">缓存命中 Token</div><div class="v mono" id="cost-kpi-cache-tokens">0</div><div class="sub">Cache Read</div></div>
      <div class="kpi"><div class="k">总调用次数</div><div class="v mono" id="cost-kpi-calls">0</div><div class="sub" id="cost-kpi-status">等待数据</div></div>
    </div>

    <div class="chart-card">
      <div class="chart-header">
        <span class="chart-title">成本与 Token 用量趋势</span>
        <div class="chart-controls">
          <select class="select" id="costRange" title="统计时段">
            <option value="24h">近 24 小时 (24h)</option>
            <option value="7d" selected>近 7 天 (7d)</option>
            <option value="30d">近 30 天 (30d)</option>
            <option value="all">全部 (all)</option>
          </select>
          <select class="select" id="costGroupBy" title="分组维度">
            <option value="total" selected>总计</option>
            <option value="provider">按 Provider</option>
            <option value="model">按模型</option>
          </select>
          <select class="select" id="costMetric" title="展示指标">
            <option value="cost" selected>换算成本 (USD)</option>
            <option value="tokens">Token 用量</option>
          </select>
        </div>
        <div class="chart-actions">
          <button type="button" class="btn secondary uc-btn-ico" id="btn-cost-refresh">${svgIcon('refresh', 'uc-ico-sm')}<span>刷新</span></button>
        </div>
      </div>
      <div class="chart-svg-wrap">
        <svg id="costCurveSvg" viewBox="0 0 860 220" role="img" aria-label="LLM Cost and Token Usage Curve Chart"></svg>
      </div>
      <div class="chart-legend" id="costChartLegend">
        <span class="empty">正在加载成本与用量数据...</span>
      </div>
    </div>

    <div class="cost-pricing-editor" id="costPricingEditor">
      <h3>
        <span id="cost-pricing-editor-title">编辑单价配置 (USD / 1M Tokens)</span>
        <span class="right">
          <button type="button" class="btn secondary xs" id="btn-pricing-zero">设为 $0 (Coding Plan 包月)</button>
          <button type="button" class="btn secondary xs" id="btn-pricing-cancel">关闭</button>
        </span>
      </h3>
      <div class="cost-pricing-grid">
        <div class="form-group">
          <label for="pricing-input-key">匹配键 (provider/model 或 provider/*)</label>
          <input class="input" id="pricing-input-key" type="text" placeholder="例如 zai-coding-cn/*" />
        </div>
        <div class="form-group">
          <label for="pricing-input-in">输入单价 ($ / 1M)</label>
          <input class="input" id="pricing-input-in" type="number" step="0.0001" min="0" value="0" />
        </div>
        <div class="form-group">
          <label for="pricing-input-out">输出单价 ($ / 1M)</label>
          <input class="input" id="pricing-input-out" type="number" step="0.0001" min="0" value="0" />
        </div>
        <div class="form-group">
          <label for="pricing-input-cr">缓存读取 ($ / 1M)</label>
          <input class="input" id="pricing-input-cr" type="number" step="0.0001" min="0" value="0" />
        </div>
        <div class="form-group">
          <label for="pricing-input-cw">缓存写入 ($ / 1M)</label>
          <input class="input" id="pricing-input-cw" type="number" step="0.0001" min="0" value="0" />
        </div>
      </div>
      <div class="toolbar" style="margin-bottom:0;">
        <button type="button" class="btn" id="btn-pricing-save">保存单价</button>
        <button type="button" class="btn secondary" id="btn-pricing-delete">恢复默认单价</button>
        <span class="sub" id="cost-pricing-hint">保存后将立即按新单价重新换算历史记录费用</span>
      </div>
    </div>

    <div class="card-box">
      <h3>
        <span>Provider / 模型明细与单价配置</span>
        <span class="badge" id="costBreakdownCount">0 项</span>
        <span class="right">
          <button type="button" class="btn secondary xs" id="btn-cost-add-pricing">自定义单价规则</button>
        </span>
      </h3>
      <div class="table-wrap" style="max-height:320px;">
        <table>
          <thead>
            <tr>
              <th>Provider / 模型</th>
              <th style="width:76px;">调用次数</th>
              <th style="width:96px;">输入 Token</th>
              <th style="width:96px;">输出 Token</th>
              <th style="width:96px;">缓存 Token</th>
              <th style="width:110px;">换算成本 (USD)</th>
              <th style="width:230px;">单价配置 (每百万 Token)</th>
            </tr>
          </thead>
          <tbody id="costBreakdownBody">
            <tr><td colspan="7" class="empty">暂无调用记录</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</div>
<div id="toast"></div>

<script nonce="${nonce}">
(function () {
  'use strict';

  function boot() {
    var vscode = acquireVsCodeApi();
    var INITIAL_TAB = '${safeTab}';
    var state = {
      tab: INITIAL_TAB,
      status: null,
      toggles: {},
      diagnosisRunning: false,
      rpcEvents: [],
      rpcStats: null,
      rpcSelectedId: null,
      rpcChartSnapshot: null,
      rpcChartFocusKey: null,
      cliPresets: [],
      cliSelectedId: null,
      cliFieldValues: {},
      cliRunning: false,
      cliHistory: [],
      costData: null,
      costPricing: null,
      costFocusKey: null
    };

    function esc(v) {
      if (v === undefined || v === null) return '';
      return String(v)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function el(id) { return document.getElementById(id); }
    function base(p) {
      if (!p) return '';
      var s = String(p).replace(/[\\\\/]+$/, '');
      var i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\\\'));
      return i >= 0 ? s.slice(i + 1) : s;
    }
    function fmtTime(ts) {
      if (!ts) return '-';
      try { return new Date(ts).toLocaleTimeString(); } catch (e) { return String(ts); }
    }
    function fmtDateTime(ts) {
      if (!ts) return '-';
      try { return new Date(ts).toLocaleString(); } catch (e) { return String(ts); }
    }
    function fmtAgo(ts) {
      if (!ts) return null;
      var s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
      if (s < 5) return '刚刚';
      if (s < 60) return s + ' 秒前';
      if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
      if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
      return Math.floor(s / 86400) + ' 天前';
    }
    function boolVal(v) { return v === true || v === 'true' || v === 1; }

    var toastTimer = null;
    function toast(kind, text) {
      var t = el('toast');
      t.textContent = text;
      t.className = 'show' + (kind === 'error' ? ' error' : '');
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(function () { t.className = ''; }, 3400);
    }

    // ---------- Tabs ----------
    var tabBtns = Array.prototype.slice.call(document.querySelectorAll('.tab-btn'));
    function setTab(tab) {
      state.tab = tab;
      tabBtns.forEach(function (b) {
        b.classList.toggle('active', b.getAttribute('data-tab') === tab);
      });
      Array.prototype.slice.call(document.querySelectorAll('.tab-pane')).forEach(function (p) {
        p.classList.toggle('active', p.id === 'tab-' + tab);
      });
    }
    tabBtns.forEach(function (b) {
      b.addEventListener('click', function () { setTab(b.getAttribute('data-tab')); });
    });
    setTab(INITIAL_TAB);

    // ---------- Header & Gateway Health ----------
    function renderGatewayHealth(h) {
      if (!h) return;
      var gwBadge = el('badge-gw');
      gwBadge.classList.toggle('on', !!h.online);
      gwBadge.classList.toggle('off', !h.online);
      el('gw-head-text').textContent = h.online ? ('Gateway :' + (h.port || '')) : 'Gateway 离线';
      gwBadge.title = h.serverUrl || '';

      el('kpi-status').textContent = h.online ? 'Online' : 'Offline';
      el('kpi-status').className = 'v ' + (h.online ? 'state-on' : 'state-err');
      el('kpi-url').textContent = h.serverUrl || '-';
      el('kpi-url').title = h.serverUrl || '';
      el('kpi-vault').textContent = h.vaultName || h.vaultRoot || (h.error ? ('错误: ' + h.error) : '-');
      el('kpi-methods').textContent = h.online ? String(h.methodsCount || 0) : '-';
      el('kpi-version').textContent = h.version ? ('v' + h.version) : (h.service || '-');
    }

    function renderStatus(msg) {
      state.status = msg;
      var run = el('badge-run');
      if (msg.port) {
        run.classList.add('on');
        el('run-text').textContent = 'Bridge :' + msg.port;
        run.title = 'MCP IPC 127.0.0.1:' + msg.port;
        el('mcp-kpi-state').textContent = '运行中';
        el('mcp-kpi-state').className = 'v state-on';
        el('mcp-kpi-port').textContent = '127.0.0.1:' + msg.port;
      } else {
        run.classList.remove('on');
        el('run-text').textContent = 'Bridge 未启动';
        el('mcp-kpi-state').textContent = '未启动';
        el('mcp-kpi-state').className = 'v state-off';
        el('mcp-kpi-port').textContent = '-';
      }
      var agents = msg.agentConnections || 0;
      el('badge-agent').textContent = agents > 0 ? ('Agent ' + agents) : '无 Agent';
      el('mcp-kpi-agents').textContent = String(agents);
      el('badge-ws').textContent = msg.workspaceName || '-';
    }

    // ---------- Tab 1: RPC Monitor ----------
    function updateNamespaceFilterOptions() {
      var sel = el('rpc-filter-ns');
      var cur = sel.value || 'all';
      var seen = {};
      state.rpcEvents.forEach(function (ev) { if (ev.ns) seen[ev.ns] = true; });
      if (state.rpcStats && state.rpcStats.byNamespace) {
        Object.keys(state.rpcStats.byNamespace).forEach(function (k) { seen[k] = true; });
      }
      var keys = Object.keys(seen).sort();
      var html = '<option value="all">全部命名空间</option>' + keys.map(function (k) {
        return '<option value="' + esc(k) + '">' + esc(k) + '</option>';
      }).join('');
      sel.innerHTML = html;
      if (cur === 'all' || seen[cur]) sel.value = cur;
    }

    function renderRpcStats(stats) {
      if (!stats) return;
      state.rpcStats = stats;
      el('kpi-ws').textContent = 'WS: ' + (stats.connected ? '已连接' : '未连接') + (stats.paused ? ' (已暂停)' : '');
      var totalEv = stats.totalEvents || 0;
      var errCnt = stats.errorCount || 0;
      el('kpi-events').textContent = String(totalEv);
      var errEl = el('kpi-errors');
      errEl.textContent = String(errCnt);
      errEl.className = 'v mono' + (errCnt > 0 ? ' state-err' : '');
      var errPct = totalEv > 0 ? ((errCnt / totalEv) * 100).toFixed(1) : '0.0';
      el('kpi-err-rate').textContent = '错误率 ' + errPct + '%';
      el('kpi-rpc-count').textContent = 'RPC: ' + (stats.rpcCount || 0);
      var pauseBtn = el('btn-rpc-pause');
      var pauseLbl = el('btn-rpc-pause-label');
      if (pauseLbl) pauseLbl.textContent = stats.paused ? '恢复' : '暂停';
      var pausePath = pauseBtn ? pauseBtn.querySelector('path') : null;
      if (pausePath) pausePath.setAttribute('d', stats.paused ? ${JSON.stringify(ICON_PATHS.play)} : ${JSON.stringify(ICON_PATHS.pause)});
      updateNamespaceFilterOptions();
    }

    var CHART_COLORS = [
      'var(--chart-c0)',
      'var(--chart-c1)',
      'var(--chart-c2)',
      'var(--chart-c3)',
      'var(--chart-c4)',
      'var(--chart-c5)'
    ];

    function seriesColor(groupBy, key, idx) {
      if (groupBy === 'status') {
        if (key === 'ok') return 'var(--chart-c1)';
        if (key === 'error') return 'var(--chart-c4)';
      }
      return CHART_COLORS[idx % CHART_COLORS.length];
    }

    function fmtWindowLabel(sec) {
      if (sec >= 300) return '5m';
      return sec + 's';
    }

    function buildSmoothPath(pts, minY, maxY) {
      if (!pts.length) return '';
      if (pts.length === 1) return 'M ' + pts[0].x.toFixed(1) + ' ' + pts[0].y.toFixed(1);
      var d = 'M ' + pts[0].x.toFixed(1) + ' ' + pts[0].y.toFixed(1);
      for (var i = 0; i < pts.length - 1; i++) {
        var p0 = pts[i > 0 ? i - 1 : i];
        var p1 = pts[i];
        var p2 = pts[i + 1];
        var p3 = pts[i + 2 < pts.length ? i + 2 : i + 1];
        var c1x = p1.x + (p2.x - p0.x) / 6;
        var c1y = Math.max(minY, Math.min(maxY, p1.y + (p2.y - p0.y) / 6));
        var c2x = p2.x - (p3.x - p1.x) / 6;
        var c2y = Math.max(minY, Math.min(maxY, p2.y - (p3.y - p1.y) / 6));
        d += ' C ' + c1x.toFixed(1) + ' ' + c1y.toFixed(1)
          + ', ' + c2x.toFixed(1) + ' ' + c2y.toFixed(1)
          + ', ' + p2.x.toFixed(1) + ' ' + p2.y.toFixed(1);
      }
      return d;
    }

    function renderRpcChart(snapshot) {
      if (!snapshot || !snapshot.series) return;
      state.rpcChartSnapshot = snapshot;

      // Sync KPI rate cards
      var s = snapshot.series;
      var winLabel = fmtWindowLabel(snapshot.windowSec || 60);
      el('kpi-cur-rate').textContent = String(snapshot.currentRatePerSec || 0) + ' /s';
      el('kpi-rate').textContent = '均 ' + Number(s.avgPerSec || 0).toFixed(2) + ' /s';
      el('kpi-peak-rate').textContent = String(snapshot.peakRatePerSec || 0) + ' /s';
      el('kpi-window-sub').textContent = '窗口: ' + winLabel;

      // Sync selects if needed
      if (el('rpcChartGroupBy').value !== snapshot.chartGroupBy) {
        el('rpcChartGroupBy').value = snapshot.chartGroupBy;
      }
      if (String(el('rpcChartWindow').value) !== String(snapshot.windowSec)) {
        el('rpcChartWindow').value = String(snapshot.windowSec);
      }
      if (el('rpcCumGroupBy').value !== snapshot.cumGroupBy) {
        el('rpcCumGroupBy').value = snapshot.cumGroupBy;
      }

      // Render pure inline SVG line chart
      var W = 860;
      var H = 220;
      var padL = 44;
      var padR = 16;
      var padT = 16;
      var padB = 26;
      var plotW = W - padL - padR;
      var plotH = H - padT - padB;
      var baseY = padT + plotH;

      var rawMax = s.maxY || 0;
      var yMax = rawMax <= 0 ? 4 : Math.max(4, Math.ceil((rawMax * 1.15) / 4) * 4);
      var parts = [];

      // Horizontal gridlines & Y labels
      for (var g = 0; g <= 4; g++) {
        var frac = g / 4;
        var gy = baseY - frac * plotH;
        var yVal = Math.round(yMax * frac);
        var cls = g === 0 ? 'chart-axis-line' : 'chart-grid-line';
        parts.push('<line class="' + cls + '" x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + gy.toFixed(1) + '" />');
        parts.push('<text class="chart-axis-text" x="' + (padL - 8) + '" y="' + (gy + 3).toFixed(1) + '" text-anchor="end">' + yVal + '</text>');
      }

      // X-axis relative time ticks
      var winSec = snapshot.windowSec || 60;
      var midLabel = winSec === 300 ? '-2.5m' : ('-' + Math.round(winSec / 2) + 's');
      var startLabel = winSec === 300 ? '-5m' : ('-' + winSec + 's');
      var xTicks = [
        { x: padL, label: startLabel, anchor: 'start' },
        { x: padL + plotW * 0.5, label: midLabel, anchor: 'middle' },
        { x: padL + plotW, label: 'now', anchor: 'end' }
      ];
      xTicks.forEach(function (tk) {
        parts.push('<line class="chart-axis-line" x1="' + tk.x.toFixed(1) + '" y1="' + baseY + '" x2="' + tk.x.toFixed(1) + '" y2="' + (baseY + 4) + '" />');
        parts.push('<text class="chart-axis-text" x="' + tk.x.toFixed(1) + '" y="' + (baseY + 17) + '" text-anchor="' + tk.anchor + '">' + esc(tk.label) + '</text>');
      });

      var lines = Array.isArray(s.series) ? s.series : [];
      var focusKey = state.rpcChartFocusKey;
      var hasFocus = focusKey && lines.some(function (ln) { return ln.key === focusKey; });
      if (!hasFocus) {
        focusKey = null;
        state.rpcChartFocusKey = null;
      }

      if (!lines.length) {
        // Idle flat 0/s baseline
        parts.push('<line x1="' + padL + '" y1="' + baseY + '" x2="' + (W - padR) + '" y2="' + baseY + '" stroke="var(--chart-c0)" stroke-width="2" stroke-opacity="0.55" />');
      } else {
        lines.forEach(function (ln, idx) {
          var vals = ln.values || [];
          if (!vals.length) return;
          var color = seriesColor(snapshot.chartGroupBy, ln.key, idx);
          var stepX = vals.length > 1 ? plotW / (vals.length - 1) : plotW;
          var pts = vals.map(function (v, i) {
            return {
              x: padL + i * stepX,
              y: baseY - (Math.min(yMax, Math.max(0, v)) / yMax) * plotH
            };
          });
          var pathD = buildSmoothPath(pts, padT, baseY);
          var dimmed = focusKey && focusKey !== ln.key;
          var opacity = dimmed ? '0.22' : '1';
          var strokeW = focusKey === ln.key ? '2.6' : '2';

          if (snapshot.chartGroupBy === 'total' && lines.length === 1) {
            var lastPt = pts[pts.length - 1];
            var firstPt = pts[0];
            var areaD = pathD + ' L ' + lastPt.x.toFixed(1) + ' ' + baseY.toFixed(1)
              + ' L ' + firstPt.x.toFixed(1) + ' ' + baseY.toFixed(1) + ' Z';
            parts.push('<path d="' + areaD + '" fill="' + color + '" fill-opacity="0.14" stroke="none" />');
          }
          parts.push('<path d="' + pathD + '" fill="none" stroke="' + color + '" stroke-width="' + strokeW + '" stroke-opacity="' + opacity + '" stroke-linejoin="round" stroke-linecap="round" />');
          var endPt = pts[pts.length - 1];
          parts.push('<circle cx="' + endPt.x.toFixed(1) + '" cy="' + endPt.y.toFixed(1) + '" r="3" fill="' + color + '" fill-opacity="' + opacity + '" />');
        });
      }

      el('rpcLineChartSvg').innerHTML = parts.join('');

      // Interactive legend
      var legendEl = el('rpcChartLegend');
      if (!lines.length) {
        legendEl.innerHTML = '<span class="empty">当前时间窗口 (' + esc(winLabel) + ') 无调用事件 (0 /s)</span>';
      } else {
        legendEl.innerHTML = lines.map(function (ln, idx) {
          var color = seriesColor(snapshot.chartGroupBy, ln.key, idx);
          var cls = 'legend-item'
            + (focusKey === ln.key ? ' active' : '')
            + (focusKey && focusKey !== ln.key ? ' dim' : '');
          return '<button type="button" class="' + cls + '" data-series-key="' + esc(ln.key) + '">'
            + '<span class="legend-swatch" style="background:' + color + ';"></span>'
            + '<span>' + esc(ln.label) + '</span>'
            + '<span class="legend-meta">' + ln.current + '/s | peak ' + ln.peak + '/s</span>'
            + '</button>';
        }).join('');
      }
    }

    function renderRpcCumulative(snapshot) {
      if (!snapshot) return;
      var rows = Array.isArray(snapshot.cumulative) ? snapshot.cumulative : [];
      el('rpcCumTotalBadge').textContent = String(snapshot.totalCumulative || 0) + ' 次';
      var tbody = el('rpcCumTableBody');
      if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="7" class="empty">暂无累积调用记录</td></tr>';
        return;
      }
      tbody.innerHTML = rows.map(function (row, idx) {
        var color = seriesColor(snapshot.cumGroupBy, row.key, idx);
        var pct = Math.max(0, Math.min(100, Number(row.sharePct || 0)));
        var rate = Number(row.recentRatePerSec || 0).toFixed(2);
        var errCls = (row.errorCount || 0) > 0 ? 'mono state-err' : 'mono sub';
        var avgDur = row.avgDurationMs > 0 ? (Number(row.avgDurationMs).toFixed(1) + ' ms') : '-';
        var ago = row.lastSeenTs ? (fmtAgo(row.lastSeenTs) || '-') : '-';
        return '<tr>'
          + '<td class="mono">' + esc(row.label) + '</td>'
          + '<td class="mono">' + esc(row.totalCount) + '</td>'
          + '<td><div class="cum-share">'
          + '<div class="cum-bar-track"><div class="cum-bar-fill" style="width:' + pct.toFixed(1) + '%;background:' + color + ';"></div></div>'
          + '<span class="cum-pct">' + pct.toFixed(1) + '%</span>'
          + '</div></td>'
          + '<td class="mono">' + esc(rate) + ' /s</td>'
          + '<td class="' + errCls + '">' + esc(row.errorCount || 0) + '</td>'
          + '<td class="mono sub">' + esc(avgDur) + '</td>'
          + '<td class="sub" title="' + esc(fmtTime(row.lastSeenTs)) + '">' + esc(ago) + '</td>'
          + '</tr>';
      }).join('');
    }

    function sendRpcChartConfig() {
      vscode.postMessage({
        type: 'rpcChartConfig',
        windowSec: Number(el('rpcChartWindow').value) || 60,
        chartGroupBy: el('rpcChartGroupBy').value || 'total',
        cumGroupBy: el('rpcCumGroupBy').value || 'type'
      });
    }

    el('rpcChartGroupBy').addEventListener('change', function () {
      state.rpcChartFocusKey = null;
      sendRpcChartConfig();
    });
    el('rpcChartWindow').addEventListener('change', sendRpcChartConfig);
    el('rpcCumGroupBy').addEventListener('change', sendRpcChartConfig);
    el('rpcChartLegend').addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-series-key]') : null;
      if (!btn || !state.rpcChartSnapshot) return;
      var key = btn.getAttribute('data-series-key');
      state.rpcChartFocusKey = state.rpcChartFocusKey === key ? null : key;
      renderRpcChart(state.rpcChartSnapshot);
    });

    function getFilteredRpcEvents() {
      var ns = (el('rpc-filter-ns').value || 'all').toLowerCase();
      var st = el('rpc-filter-status').value || 'all';
      var kw = (el('rpc-filter-kw').value || '').trim().toLowerCase();
      return state.rpcEvents.filter(function (ev) {
        if (ns !== 'all' && String(ev.ns || '').toLowerCase() !== ns) return false;
        if (st === 'ok' && !ev.ok) return false;
        if (st === 'err' && ev.ok) return false;
        if (kw) {
          var hay = (ev.type + ' ' + ev.ns + '.' + ev.method + ' ' + ev.client + ' ' + ev.summary + ' ' + (ev.error || '')).toLowerCase();
          if (hay.indexOf(kw) === -1) return false;
        }
        return true;
      });
    }

    function renderRpcTable() {
      var list = getFilteredRpcEvents().slice(-150).reverse();
      el('rpc-events-count-badge').textContent = String(state.rpcEvents.length);
      var tbody = el('rpc-tbody');
      if (!list.length) {
        tbody.innerHTML = '<tr><td colspan="5" class="empty">暂无匹配的事件</td></tr>';
        return;
      }
      tbody.innerHTML = list.map(function (ev) {
        var selCls = state.rpcSelectedId === ev.id ? ' class="selected"' : '';
        var dur = ev.durationMs !== undefined && ev.durationMs !== null ? (' (' + ev.durationMs + 'ms)') : '';
        return '<tr data-ev-id="' + esc(ev.id) + '"' + selCls + '>'
          + '<td class="sub">' + esc(fmtTime(ev.ts)) + '</td>'
          + '<td><span class="st ' + (ev.ok ? 'ok' : 'err') + '"></span></td>'
          + '<td class="mono">' + esc(ev.ns + '.' + ev.method) + '</td>'
          + '<td class="sub">' + esc(ev.client || '-') + '</td>'
          + '<td>' + esc((ev.summary || '') + dur) + '</td>'
          + '</tr>';
      }).join('');
    }

    el('rpc-tbody').addEventListener('click', function (ev) {
      var tr = ev.target && ev.target.closest ? ev.target.closest('tr[data-ev-id]') : null;
      if (!tr) return;
      var id = tr.getAttribute('data-ev-id');
      state.rpcSelectedId = state.rpcSelectedId === id ? null : id;
      renderRpcTable();
      var detailEl = el('rpc-event-detail');
      if (!state.rpcSelectedId) {
        detailEl.style.display = 'none';
        return;
      }
      var found = state.rpcEvents.find(function (item) { return item.id === state.rpcSelectedId; });
      if (found) {
        detailEl.style.display = 'block';
        detailEl.textContent = JSON.stringify(found, null, 2);
      }
    });

    el('rpc-filter-ns').addEventListener('change', renderRpcTable);
    el('rpc-filter-status').addEventListener('change', renderRpcTable);
    el('rpc-filter-kw').addEventListener('input', renderRpcTable);
    el('btn-rpc-pause').addEventListener('click', function () {
      vscode.postMessage({ type: 'rpcPauseToggle' });
    });
    el('btn-rpc-clear').addEventListener('click', function () {
      state.rpcSelectedId = null;
      el('rpc-event-detail').style.display = 'none';
      vscode.postMessage({ type: 'rpcClear' });
    });
    el('btn-rpc-reconnect').addEventListener('click', function () {
      vscode.postMessage({ type: 'rpcReconnect' });
      toast('info', '正在重连 Gateway WebSocket...');
    });
    el('btn-rpc-health').addEventListener('click', function () {
      vscode.postMessage({ type: 'refreshHealth' });
    });
    el('btn-load-logs').addEventListener('click', function () {
      var lines = Number(el('log-lines-select').value) || 120;
      vscode.postMessage({ type: 'rpcLoadLogs', lines: lines });
    });
    el('btn-rpc-send').addEventListener('click', function () {
      var ns = el('rpc-dbg-ns').value.trim();
      var method = el('rpc-dbg-method').value.trim();
      var paramsJson = el('rpc-dbg-params').value;
      el('rpc-dbg-out').textContent = '请求中...';
      vscode.postMessage({ type: 'rpcCall', ns: ns, method: method, paramsJson: paramsJson });
    });

    // ---------- Tab 2: ue CLI ----------
    function selectedPreset() {
      return state.cliPresets.find(function (p) { return p.id === state.cliSelectedId; }) || state.cliPresets[0];
    }

    function quotePreviewArg(arg) {
      if (arg === '') return "''";
      if (/^[\\w./:@=-]+$/.test(arg)) return arg;
      return "'" + String(arg).replace(/'/g, "'\\\\''") + "'";
    }

    function updateCliPreview() {
      var p = selectedPreset();
      if (!p) return;
      var argv = p.subcommandArgs.slice();
      (p.fields || []).forEach(function (f) {
        var val = state.cliFieldValues[f.name];
        if (val === undefined) val = f.defaultValue || '';
        val = String(val).trim();
        if (!val) return;
        if (f.argPrefix) argv.push(f.argPrefix, val);
        else argv.push(val);
      });
      el('cli-preview').textContent = '$ ue ' + argv.map(quotePreviewArg).join(' ');
    }

    function renderCliPresetForm() {
      var p = selectedPreset();
      if (!p) return;
      el('cli-selected-title').textContent = p.category + ' / ' + p.label;
      el('cli-selected-desc').textContent = p.description;
      var box = el('cli-fields');
      var fields = p.fields || [];
      if (!fields.length) {
        box.innerHTML = '';
        updateCliPreview();
        return;
      }
      box.innerHTML = fields.map(function (f) {
        var val = state.cliFieldValues[f.name] !== undefined ? state.cliFieldValues[f.name] : (f.defaultValue || '');
        var ctrl = f.kind === 'textarea' || f.kind === 'json'
          ? '<textarea class="textarea" data-cli-field="' + esc(f.name) + '" placeholder="' + esc(f.placeholder || '') + '">' + esc(val) + '</textarea>'
          : '<input class="input" data-cli-field="' + esc(f.name) + '" type="' + (f.kind === 'number' ? 'number' : 'text') + '" value="' + esc(val) + '" placeholder="' + esc(f.placeholder || '') + '" />';
        return '<div class="form-group"><label>' + esc(f.label) + (f.required ? ' *' : '') + '</label>' + ctrl + '</div>';
      }).join('');

      Array.prototype.slice.call(box.querySelectorAll('[data-cli-field]')).forEach(function (inp) {
        inp.addEventListener('input', function () {
          state.cliFieldValues[inp.getAttribute('data-cli-field')] = inp.value;
          updateCliPreview();
        });
      });
      updateCliPreview();
    }

    function renderCliPresets() {
      var groups = {};
      var order = [];
      state.cliPresets.forEach(function (p) {
        if (!groups[p.category]) {
          groups[p.category] = [];
          order.push(p.category);
        }
        groups[p.category].push(p);
      });
      if (!state.cliSelectedId && state.cliPresets.length) {
        state.cliSelectedId = state.cliPresets[0].id;
      }
      var html = order.map(function (cat) {
        var btns = groups[cat].map(function (p) {
          var cls = 'cli-preset-btn' + (p.id === state.cliSelectedId ? ' active' : '');
          return '<button class="' + cls + '" data-cli-preset="' + esc(p.id) + '" title="' + esc(p.description) + '">' + esc(p.label) + '</button>';
        }).join('');
        return '<div class="preset-cat">' + esc(cat) + '</div>' + btns;
      }).join('');
      el('cli-preset-list').innerHTML = html;
      renderCliPresetForm();
    }

    el('cli-preset-list').addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-cli-preset]') : null;
      if (!btn) return;
      state.cliSelectedId = btn.getAttribute('data-cli-preset');
      state.cliFieldValues = {};
      renderCliPresets();
    });

    function renderCliHistory(history) {
      state.cliHistory = history || [];
      el('cli-hist-count').textContent = state.cliHistory.length + ' 条';
      var list = el('cli-history');
      if (!state.cliHistory.length) {
        list.innerHTML = '<li class="empty">暂无执行记录</li>';
        return;
      }
      list.innerHTML = state.cliHistory.map(function (h, idx) {
        var dot = h.ok ? 'ok' : 'err';
        var dur = h.durationMs !== undefined ? (h.durationMs + 'ms') : '';
        return '<li class="hist-item" data-hist-idx="' + idx + '" title="点击回填命令">'
          + '<span class="st ' + dot + '"></span>'
          + '<span class="cmd">' + esc(h.commandDisplay) + '</span>'
          + '<span class="meta">' + esc(dur) + '</span>'
          + '</li>';
      }).join('');
    }

    el('cli-history').addEventListener('click', function (ev) {
      var li = ev.target && ev.target.closest ? ev.target.closest('[data-hist-idx]') : null;
      if (!li) return;
      var rec = state.cliHistory[Number(li.getAttribute('data-hist-idx'))];
      if (!rec) return;
      if (rec.presetId) {
        state.cliSelectedId = rec.presetId;
        state.cliFieldValues = rec.fieldValues ? Object.assign({}, rec.fieldValues) : {};
        renderCliPresets();
      } else {
        el('cli-custom-input').value = rec.argv.join(' ');
      }
      var out = el('cli-output');
      out.textContent = (rec.commandDisplay + '\\n') + (rec.stdout || '') + (rec.stderr ? ('\\n' + rec.stderr) : '');
    });

    function setCliRunning(running) {
      state.cliRunning = !!running;
      el('btn-cli-run').disabled = state.cliRunning;
      el('btn-cli-run-custom').disabled = state.cliRunning;
      el('btn-cli-stop').disabled = !state.cliRunning;
      el('cli-run-meta').textContent = state.cliRunning ? '运行中...' : '';
    }

    el('btn-cli-run').addEventListener('click', function () {
      var p = selectedPreset();
      if (!p || state.cliRunning) return;
      el('cli-output').textContent = '';
      vscode.postMessage({ type: 'cliRunPreset', presetId: p.id, fieldValues: state.cliFieldValues });
    });
    el('btn-cli-run-custom').addEventListener('click', function () {
      var cmd = el('cli-custom-input').value.trim();
      if (!cmd || state.cliRunning) return;
      el('cli-output').textContent = '';
      vscode.postMessage({ type: 'cliRunCustom', command: cmd });
    });
    el('cli-custom-input').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') {
        el('btn-cli-run-custom').click();
      }
    });
    el('btn-cli-stop').addEventListener('click', function () {
      vscode.postMessage({ type: 'cliCancel' });
    });
    el('btn-cli-clear').addEventListener('click', function () {
      el('cli-output').textContent = '';
    });

    // ---------- Tab 3: IDE Companion ----------
    function renderActiveDoc(doc) {
      if (!doc) { el('ctx-active').innerHTML = '<div class="empty">无活动编辑器</div>'; return; }
      var full = doc.relativePath || doc.fileName;
      var html = '<dl class="kv">'
        + '<dt>文件</dt><dd title="' + esc(full) + '">' + esc(base(full))
        + (doc.isDirty ? ' <span class="state-warn">未保存</span>' : '') + '</dd>'
        + '<dt>位置</dt><dd class="sub">' + esc(doc.languageId) + ' | ' + (doc.cursorPosition.line + 1) + ':' + (doc.cursorPosition.character + 1)
        + ' / ' + esc(doc.lineCount) + ' 行</dd>';
      if (doc.selectionText) {
        var preview = doc.selectionText.length > 400 ? doc.selectionText.slice(0, 400) + '...' : doc.selectionText;
        html += '<dt>选区</dt><dd class="sub">' + doc.selectionText.length + ' 字符</dd></dl>'
          + '<pre class="block">' + esc(preview) + '</pre>';
      } else {
        html += '</dl>';
      }
      el('ctx-active').innerHTML = html;
    }

    function fileList(items) {
      if (!items || items.length === 0) return '';
      var shown = items.slice(0, 5).map(function (f) { return '<li title="' + esc(f) + '">' + esc(base(f)) + '</li>'; }).join('');
      if (items.length > 5) shown += '<li>+' + (items.length - 5) + '</li>';
      return '<ul class="files">' + shown + '</ul>';
    }

    function renderGit(git) {
      var counts = [];
      if (git.modifiedFiles.length) counts.push('修改 ' + git.modifiedFiles.length);
      if (git.stagedFiles.length) counts.push('暂存 ' + git.stagedFiles.length);
      if (git.untrackedFiles.length) counts.push('未跟踪 ' + git.untrackedFiles.length);
      var html = '<dl class="kv">'
        + '<dt>分支</dt><dd><code>' + esc(git.branch || 'N/A') + '</code></dd>'
        + '<dt>状态</dt><dd>' + (git.isClean ? '<span class="state-on">干净</span>' : '<span class="state-warn">' + esc(counts.join(' | ') || '有变更') + '</span>') + '</dd>'
        + '</dl>';
      if (!git.isClean) html += fileList([].concat(git.modifiedFiles || [], git.untrackedFiles || []));
      el('ctx-git').innerHTML = html;
    }

    function renderRuntime(snap) {
      var dbg = snap.debug && snap.debug.isDebugging
        ? '<span class="state-warn">' + esc(snap.debug.sessionName || snap.debug.sessionType || '调试中') + '</span>'
        : '<span class="state-off">空闲</span>';
      var visible = snap.layout.visibleDocuments || [];
      var html = '<dl class="kv">'
        + '<dt>编辑器</dt><dd title="' + esc(visible.join('\\n')) + '">' + esc(snap.layout.editorCount) + ' 个打开</dd>'
        + '<dt>调试</dt><dd>' + dbg + '</dd>'
        + '<dt>终端</dt><dd>' + (snap.activeTerminal ? esc(snap.activeTerminal.name) : '<span class="state-off">无</span>') + '</dd>';
      if (snap.activeTerminal && snap.activeTerminal.lastCommand) {
        var cmd = String(snap.activeTerminal.lastCommand);
        html += '<dt>命令</dt><dd title="' + esc(cmd) + '"><code>' + esc(cmd.slice(0, 80)) + '</code></dd>';
      }
      html += '</dl>';
      el('ctx-runtime').innerHTML = html;
    }

    function renderEvents(events, snapTs) {
      var list = el('ctx-events');
      var cnt = el('ctx-events-count');
      cnt.textContent = snapTs ? (fmtAgo(snapTs) || '') : '';
      cnt.title = snapTs ? ('快照 ' + fmtDateTime(snapTs) + (events.length ? ' | 共 ' + events.length + ' 条' : '')) : '';
      if (!events.length) { list.innerHTML = '<li class="empty">暂无事件</li>'; return; }
      var shown = events.slice(-10).reverse();
      list.innerHTML = shown.map(function (ev) {
        return '<li><span class="t" title="' + esc(fmtDateTime(ev.timestamp)) + '">' + esc(fmtAgo(ev.timestamp) || '-') + '</span>'
          + '<span class="d" title="' + esc(ev.type) + '">' + esc(ev.description) + '</span></li>';
      }).join('');
    }

    function renderContext(msg) {
      var snap = msg.snapshot;
      if (!snap) return;
      renderActiveDoc(snap.activeDocument);
      renderGit(snap.git);
      renderRuntime(snap);
      renderEvents(snap.recentEvents || [], snap.timestamp);
      el('badge-ws').title = snap.workspacePath || '';
    }

    function scoreColor(score) { return score >= 90 ? 'var(--ok)' : score >= 70 ? 'var(--warn)' : 'var(--err)'; }

    function renderDiagnosis(report) {
      var ring = el('ring-val');
      var c = 2 * Math.PI * 30;
      if (!report) {
        el('score-num').textContent = '-';
        el('diag-summary').innerHTML = '<span class="empty">尚未诊断</span>';
        el('diag-meta').textContent = '';
        ring.style.stroke = 'var(--border)';
        ring.setAttribute('stroke-dasharray', c + ' ' + c);
        ring.setAttribute('stroke-dashoffset', String(c));
        return;
      }
      var score = report.overallScore;
      el('score-num').textContent = String(score);
      el('score-num').style.color = scoreColor(score);
      ring.style.stroke = scoreColor(score);
      ring.setAttribute('stroke-dasharray', c + ' ' + c);
      ring.setAttribute('stroke-dashoffset', String(c * (1 - score / 100)));
      el('diag-summary').textContent = report.summary || '';
      var langs = report.detectedLanguages || [];
      var stacks = langs.slice(0, 3).map(function (l) {
        return '<span class="chip">' + esc(l) + '</span>';
      }).join('') + (langs.length > 3 ? '<span class="chip">+' + (langs.length - 3) + '</span>' : '');
      el('diag-meta').innerHTML = '<span title="' + esc(fmtDateTime(report.timestamp)) + '">' + esc(fmtAgo(report.timestamp) || '') + '</span>'
        + (stacks ? ' | ' + stacks : '');

      el('diag-tools').innerHTML = (report.toolchains || []).map(function (t) {
        var cls = t.installed ? 'ok' : (t.requiredForWorkspace ? 'err' : 'na');
        var ver = t.installed ? esc(t.version || '已安装') : '<span class="state-off">未安装</span>';
        var req = t.requiredForWorkspace
          ? (t.installed ? '必需' : '<span class="state-err">缺失</span>')
          : '<span class="state-off">可选</span>';
        return '<tr><td><span class="st ' + cls + '"></span></td>'
          + '<td title="' + esc(t.command) + '">' + esc(t.name) + '</td>'
          + '<td class="sub">' + ver + '</td><td class="sub">' + req + '</td></tr>';
      }).join('');

      el('diag-configs').innerHTML = (report.vscodeConfigs || []).map(function (cf) {
        var txt, cls;
        if (!cf.exists) { txt = '缺失'; cls = 'state-off'; }
        else if (cf.isValidJson) { txt = '有效'; cls = 'state-on'; }
        else { txt = 'JSON 无效'; cls = 'state-err'; }
        var notes = [].concat(cf.issues || [], cf.suggestions || []);
        var flag = notes.length ? ' <span class="' + ((cf.issues || []).length ? 'state-err' : 'state-warn') + '" title="' + esc(notes.join('\\n')) + '">' + notes.length + ' 条提示</span>' : '';
        return '<div class="row"><span class="grow">' + esc(cf.fileName) + '</span>'
          + '<span class="' + cls + '">' + txt + '</span>' + flag + '</div>';
      }).join('') || '<div class="empty">无工作区</div>';

      var exts = report.extensions || { recommended: [], missing: [], installed: [] };
      if (!exts.recommended.length) {
        el('diag-exts').innerHTML = '<div class="empty">未配置推荐扩展</div>';
      } else {
        var missingHtml = exts.missing.length
          ? '<ul class="files">' + exts.missing.map(function (m) { return '<li class="state-err">' + esc(m) + '</li>'; }).join('') + '</ul>'
          : '';
        el('diag-exts').innerHTML = '<div>' + exts.installed.length + ' / ' + exts.recommended.length + ' 已安装</div>' + missingHtml;
      }
    }

    function renderPresets(msg) {
      state.toggles = {};
      (msg.toggles || []).forEach(function (t) { state.toggles[t.key] = t.value; });
      el('preset-toggles').innerHTML = (msg.toggles || []).map(function (t) {
        var on = boolVal(t.value) || t.value === 'all' || t.value === 'on';
        var valText = t.value === undefined || t.value === null ? '未设置' : String(t.value);
        return '<div class="switch-row" title="' + esc(t.key) + '">'
          + '<div class="switch' + (on ? ' on' : '') + '" data-key="' + esc(t.key) + '"></div>'
          + '<span class="lbl">' + esc(t.label) + '</span>'
          + '<span class="val">' + esc(valText) + '</span></div>';
      }).join('');
      Array.prototype.slice.call(document.querySelectorAll('.switch')).forEach(function (sw) {
        sw.addEventListener('click', function () {
          vscode.postMessage({ type: 'toggleSetting', key: sw.getAttribute('data-key') });
        });
      });

      el('preset-grid').innerHTML = (msg.presets || []).map(function (p) {
        return '<div class="item">'
          + '<div class="main"><div class="name">' + esc(p.label) + '</div>'
          + '<div class="desc">' + esc(p.description) + '</div></div>'
          + '<div class="hover-actions">'
          + '<button class="btn secondary" data-preset="' + esc(p.id) + '" data-target="Workspace">工作区</button>'
          + '<button class="btn link" data-preset="' + esc(p.id) + '" data-target="Global">全局</button>'
          + '</div></div>';
      }).join('');
      Array.prototype.slice.call(document.querySelectorAll('[data-preset]')).forEach(function (btn) {
        btn.addEventListener('click', function () {
          vscode.postMessage({ type: 'applyPreset', presetId: btn.getAttribute('data-preset'), target: btn.getAttribute('data-target') });
        });
      });
    }

    function refreshToggle(key, value) {
      state.toggles[key] = value;
      var row = document.querySelector('.switch[data-key="' + key + '"]');
      if (!row) return;
      var on = boolVal(value) || value === 'all' || value === 'on';
      row.classList.toggle('on', on);
      var valEl = row.parentElement.querySelector('.val');
      if (valEl) valEl.textContent = value === undefined || value === null ? '未设置' : String(value);
    }

    // ---------- Tab 4: MCP Bridge ----------
    function renderTools(msg) {
      var list = msg.tools || [];
      el('mcp-kpi-tool-count').textContent = String(list.length);
      el('mcp-kpi-calls').textContent = '累计调用 ' + (msg.totalCalls || 0) + ' 次';
      el('tools-total').textContent = msg.totalCalls ? (msg.totalCalls + ' 次调用') : '';
      el('tools-list').innerHTML = list.map(function (t) {
        var stat;
        if (!t.calls) {
          stat = '<span>-</span>';
        } else {
          var last = t.lastOk === true ? '<span class="ok">成功</span>' : '<span class="fail">失败</span>';
          var ago = fmtAgo(t.lastCalledAt);
          stat = '<span>' + t.calls + ' 次</span>' + last + (ago ? '<span>' + esc(ago) + '</span>' : '');
        }
        return '<div class="tool-row" title="' + esc(t.description) + '">'
          + '<span class="tname">' + esc(t.name) + '</span>'
          + '<span class="tstat">' + stat + '</span>'
          + '</div>';
      }).join('');
    }

    // ---------- Tab 5: Connection Protocol Reference ----------
    function setProtoCopy(btnId, valId, text) {
      var valEl = el(valId);
      var btnEl = el(btnId);
      if (valEl) {
        valEl.textContent = text || '-';
        valEl.title = text || '';
      }
      if (btnEl) {
        btnEl.setAttribute('data-copy-text', text || '');
        btnEl.disabled = !text || text === '-';
      }
    }

    function renderProtocolInfo(data) {
      if (!data) return;
      var s = data.summary || {};
      el('proto-source-meta').textContent =
        (s.source === 'live' ? '实时覆盖 (system.protocolInfo)' : '默认协议表 + 本地健康快照')
        + (s.online ? ' | Gateway Online' : ' | Gateway Offline');

      setProtoCopy('proto-copy-http', 'proto-val-http', s.httpRpcUrl || 'http://127.0.0.1:47290/rpc');
      setProtoCopy('proto-copy-ws', 'proto-val-ws', s.wsUrl || 'ws://127.0.0.1:47290/ws');
      setProtoCopy('proto-copy-health', 'proto-val-health', s.healthUrl || 'http://127.0.0.1:47290/health');
      setProtoCopy('proto-copy-ipc', 'proto-val-ipc', s.mcpIpcEndpoint || '127.0.0.1:47291');
      setProtoCopy('proto-copy-vault', 'proto-val-vault', s.activeVault || '-');
      el('proto-val-methods').textContent = s.online ? String(s.methodsCount || 0) : '-';
      el('proto-val-ver').textContent = s.serverVersion && s.serverVersion !== '-' ? ('v' + s.serverVersion) : '-';

      var netList = Array.isArray(data.networkProtocols) ? data.networkProtocols : [];
      el('proto-net-count').textContent = String(netList.length);
      el('protocol-network-tbody').innerHTML = netList.length
        ? netList.map(function (item) {
          var copyBtn = item.example
            ? '<button type="button" class="btn secondary xs" data-copy-text="' + esc(item.example) + '" data-copy-label="' + esc(item.name) + '">复制示例</button>'
            : '<span class="sub">-</span>';
          return '<tr>'
            + '<td><div><strong>' + esc(item.name) + '</strong></div><div class="mono sub">' + esc(item.endpoint) + '</div></td>'
            + '<td class="mono sub">' + esc(item.protocol) + '</td>'
            + '<td>' + esc(item.payloadOrEvents) + '</td>'
            + '<td>' + copyBtn + '</td>'
            + '</tr>';
        }).join('')
        : '<tr><td colspan="4" class="empty">暂无传输协议信息</td></tr>';

      var assetList = Array.isArray(data.assetFileProtocols) ? data.assetFileProtocols : [];
      el('proto-asset-count').textContent = String(assetList.length);
      el('protocol-assets-tbody').innerHTML = assetList.length
        ? assetList.map(function (item) {
          return '<tr>'
            + '<td class="mono"><strong>' + esc(item.ext) + '</strong></td>'
            + '<td>' + esc(item.ownerPlugin) + '</td>'
            + '<td class="sub">' + esc(item.location) + '</td>'
            + '<td>' + esc(item.purpose) + '</td>'
            + '</tr>';
        }).join('')
        : '<tr><td colspan="4" class="empty">暂无资产文件协议信息</td></tr>';
    }

    el('tab-protocol').addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-copy-text]') : null;
      if (!btn || btn.disabled) return;
      var text = btn.getAttribute('data-copy-text') || '';
      var label = btn.getAttribute('data-copy-label') || '';
      if (!text) return;
      vscode.postMessage({ type: 'copyText', text: text, label: label });
    });

    el('btn-proto-refresh').addEventListener('click', function () {
      vscode.postMessage({ type: 'refreshProtocol' });
    });

    el('btn-rpc-safe-restart').addEventListener('click', function () {
      vscode.postMessage({ type: 'safeRestart' });
    });

    // ---------- Tab 6: LLM Cost & Usage Ledger ----------
    function fmtUsd(v) {
      var n = Number(v) || 0;
      if (n === 0) return '$0.0000';
      if (n >= 10) return '$' + n.toFixed(2);
      if (n >= 1) return '$' + n.toFixed(3);
      return '$' + n.toFixed(4);
    }
    function fmtTokens(v) {
      var n = Math.max(0, Math.round(Number(v) || 0));
      if (n >= 1000000) return (n / 1000000).toFixed(2) + 'M';
      if (n >= 10000) return (n / 1000).toFixed(1) + 'k';
      return n.toLocaleString();
    }
    function fmtCostAxisY(v, metric) {
      if (metric === 'tokens') return fmtTokens(v);
      var n = Number(v) || 0;
      if (n === 0) return '$0';
      if (n >= 10) return '$' + n.toFixed(1);
      if (n >= 1) return '$' + n.toFixed(2);
      return '$' + n.toFixed(3);
    }
    function fmtBucketLabel(ts, range) {
      if (!ts) return '';
      var d = new Date(ts);
      var mm = String(d.getMonth() + 1).padStart(2, '0');
      var dd = String(d.getDate()).padStart(2, '0');
      var hh = String(d.getHours()).padStart(2, '0');
      if (range === '24h') return hh + ':00';
      return mm + '/' + dd;
    }
    function fmtRangeSub(range) {
      if (range === '24h') return '近 24 小时';
      if (range === '30d') return '近 30 天';
      if (range === 'all') return '全部记录';
      return '近 7 天';
    }

    function sendCostQuery() {
      vscode.postMessage({
        type: 'costQuery',
        range: el('costRange').value || '7d',
        groupBy: el('costGroupBy').value || 'total',
        metric: el('costMetric').value || 'cost'
      });
    }

    function openPricingEditor(opts) {
      var editor = el('costPricingEditor');
      el('pricing-input-key').value = (opts && opts.key) || '';
      el('pricing-input-in').value = opts && opts.inputPerM !== undefined ? String(opts.inputPerM) : '0';
      el('pricing-input-out').value = opts && opts.outputPerM !== undefined ? String(opts.outputPerM) : '0';
      el('pricing-input-cr').value = opts && opts.cacheReadPerM !== undefined ? String(opts.cacheReadPerM) : '0';
      el('pricing-input-cw').value = opts && opts.cacheWritePerM !== undefined ? String(opts.cacheWritePerM) : '0';
      el('cost-pricing-editor-title').textContent = (opts && opts.key)
        ? ('编辑单价: ' + opts.key + ' (USD / 1M Tokens)')
        : '新增自定义单价规则 (USD / 1M Tokens)';
      editor.classList.add('show');
    }

    function closePricingEditor() {
      el('costPricingEditor').classList.remove('show');
    }

    function renderCostCurveChart(data) {
      var svg = el('costCurveSvg');
      var legendEl = el('costChartLegend');
      var W = 860;
      var H = 220;
      var padL = 56;
      var padR = 16;
      var padT = 16;
      var padB = 26;
      var plotW = W - padL - padR;
      var plotH = H - padT - padB;
      var baseY = padT + plotH;

      var buckets = (data && Array.isArray(data.buckets)) ? data.buckets : [];
      var seriesList = (data && Array.isArray(data.series)) ? data.series : [];
      var metric = (data && data.metric) || el('costMetric').value || 'cost';
      var range = (data && data.range) || el('costRange').value || '7d';

      var rawMax = 0;
      seriesList.forEach(function (s) {
        (s.values || []).forEach(function (v) {
          if (v > rawMax) rawMax = v;
        });
      });
      var yMax;
      if (rawMax <= 0) {
        yMax = metric === 'tokens' ? 1000 : 0.01;
      } else if (metric === 'tokens') {
        yMax = Math.max(4, Math.ceil((rawMax * 1.15) / 4) * 4);
      } else {
        yMax = rawMax * 1.15;
      }

      var parts = [];
      for (var g = 0; g <= 4; g++) {
        var frac = g / 4;
        var gy = baseY - frac * plotH;
        var yVal = yMax * frac;
        var cls = g === 0 ? 'chart-axis-line' : 'chart-grid-line';
        parts.push('<line class="' + cls + '" x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + gy.toFixed(1) + '" />');
        parts.push('<text class="chart-axis-text" x="' + (padL - 8) + '" y="' + (gy + 3).toFixed(1) + '" text-anchor="end">' + esc(fmtCostAxisY(yVal, metric)) + '</text>');
      }

      if (buckets.length > 0) {
        var tickIndices = buckets.length === 1
          ? [0]
          : [0, Math.floor((buckets.length - 1) * 0.5), buckets.length - 1];
        var seenIdx = {};
        tickIndices.forEach(function (idx, pos) {
          if (seenIdx[idx]) return;
          seenIdx[idx] = true;
          var x = buckets.length > 1 ? (padL + (idx / (buckets.length - 1)) * plotW) : (padL + plotW * 0.5);
          var anchor = pos === 0 ? 'start' : (pos === tickIndices.length - 1 ? 'end' : 'middle');
          if (tickIndices.length === 1) anchor = 'middle';
          parts.push('<line class="chart-axis-line" x1="' + x.toFixed(1) + '" y1="' + baseY + '" x2="' + x.toFixed(1) + '" y2="' + (baseY + 4) + '" />');
          parts.push('<text class="chart-axis-text" x="' + x.toFixed(1) + '" y="' + (baseY + 17) + '" text-anchor="' + anchor + '">' + esc(fmtBucketLabel(buckets[idx], range)) + '</text>');
        });
      }

      var focusKey = state.costFocusKey;
      var hasFocus = focusKey && seriesList.some(function (s) { return s.key === focusKey; });
      if (!hasFocus) {
        focusKey = null;
        state.costFocusKey = null;
      }

      if (!seriesList.length || (data && data.summary && data.summary.calls === 0)) {
        parts.push('<line x1="' + padL + '" y1="' + baseY + '" x2="' + (W - padR) + '" y2="' + baseY + '" stroke="var(--chart-c0)" stroke-width="2" stroke-opacity="0.45" />');
        parts.push('<text class="chart-axis-text" x="' + (padL + plotW * 0.5).toFixed(1) + '" y="' + (padT + plotH * 0.5).toFixed(1) + '" text-anchor="middle">当前时段暂无 LLM 调用记录</text>');
        svg.innerHTML = parts.join('');
        legendEl.innerHTML = '<span class="empty">当前时段 (' + esc(fmtRangeSub(range)) + ') 暂无 LLM 成本或 Token 记录，发起 Agent 对话后将自动累计。</span>';
        return;
      }

      seriesList.forEach(function (ln, idx) {
        var vals = ln.values || [];
        if (!vals.length) return;
        var color = CHART_COLORS[idx % CHART_COLORS.length];
        var stepX = vals.length > 1 ? plotW / (vals.length - 1) : plotW;
        var pts = vals.map(function (v, i) {
          return {
            x: vals.length > 1 ? (padL + i * stepX) : (padL + plotW * 0.5),
            y: baseY - (Math.min(yMax, Math.max(0, Number(v) || 0)) / yMax) * plotH
          };
        });
        var pathD = buildSmoothPath(pts, padT, baseY);
        var dimmed = focusKey && focusKey !== ln.key;
        var opacity = dimmed ? '0.22' : '1';
        var strokeW = focusKey === ln.key ? '2.6' : '2';

        if (seriesList.length === 1 && pts.length > 1) {
          var lastPt = pts[pts.length - 1];
          var firstPt = pts[0];
          var areaD = pathD + ' L ' + lastPt.x.toFixed(1) + ' ' + baseY.toFixed(1)
            + ' L ' + firstPt.x.toFixed(1) + ' ' + baseY.toFixed(1) + ' Z';
          parts.push('<path d="' + areaD + '" fill="' + color + '" fill-opacity="0.14" stroke="none" />');
        }
        parts.push('<path d="' + pathD + '" fill="none" stroke="' + color + '" stroke-width="' + strokeW + '" stroke-opacity="' + opacity + '" stroke-linejoin="round" stroke-linecap="round" />');
        var endPt = pts[pts.length - 1];
        parts.push('<circle cx="' + endPt.x.toFixed(1) + '" cy="' + endPt.y.toFixed(1) + '" r="3" fill="' + color + '" fill-opacity="' + opacity + '" />');
      });

      svg.innerHTML = parts.join('');

      legendEl.innerHTML = seriesList.map(function (ln, idx) {
        var color = CHART_COLORS[idx % CHART_COLORS.length];
        var cls = 'legend-item'
          + (focusKey === ln.key ? ' active' : '')
          + (focusKey && focusKey !== ln.key ? ' dim' : '');
        var meta = metric === 'cost'
          ? (fmtUsd(ln.totalCostUsd) + ' | ' + fmtTokens(ln.totalTokens) + ' tok')
          : (fmtTokens(ln.totalTokens) + ' tok | ' + fmtUsd(ln.totalCostUsd));
        return '<button type="button" class="' + cls + '" data-cost-series-key="' + esc(ln.key) + '">'
          + '<span class="legend-swatch" style="background:' + color + ';"></span>'
          + '<span>' + esc(ln.label) + '</span>'
          + '<span class="legend-meta">' + esc(meta) + '</span>'
          + '</button>';
      }).join('');
    }

    function renderCostBreakdown(data) {
      var rows = (data && Array.isArray(data.breakdown)) ? data.breakdown : [];
      el('costBreakdownCount').textContent = rows.length + ' 项';
      var tbody = el('costBreakdownBody');
      if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="7" class="empty">当前时段暂无 Provider / 模型调用记录（可点击右上角“自定义单价规则”预先配置单价）</td></tr>';
        return;
      }
      tbody.innerHTML = rows.map(function (row) {
        var p = row.pricing || { key: row.provider + '/' + row.modelId, inputPerM: 0, outputPerM: 0, cacheReadPerM: 0, cacheWritePerM: 0, source: 'default' };
        var srcLabel = p.source === 'override' ? '自定义' : (p.source === 'pi-ai' ? 'pi-ai' : '默认');
        var srcCls = 'cost-src-tag' + (p.source === 'override' ? ' override' : '');
        var rateStr = '$' + Number(p.inputPerM || 0) + ' / $' + Number(p.outputPerM || 0);
        return '<tr>'
          + '<td class="mono"><strong>' + esc(row.provider) + '</strong> / ' + esc(row.modelId) + '</td>'
          + '<td class="mono">' + esc(row.calls) + '</td>'
          + '<td class="mono">' + esc(fmtTokens(row.inputTokens)) + '</td>'
          + '<td class="mono">' + esc(fmtTokens(row.outputTokens)) + '</td>'
          + '<td class="mono sub">' + esc(fmtTokens(row.cacheReadTokens)) + '</td>'
          + '<td class="mono"><strong>' + esc(fmtUsd(row.totalCostUsd)) + '</strong></td>'
          + '<td><div class="cost-rate-cell">'
          + '<span class="mono sub" title="' + esc(p.key) + '">' + esc(rateStr) + '<span class="' + srcCls + '">' + esc(srcLabel) + '</span></span>'
          + '<button type="button" class="btn secondary xs" data-edit-pricing-key="' + esc(row.provider + '/' + row.modelId) + '" data-edit-in="' + esc(p.inputPerM) + '" data-edit-out="' + esc(p.outputPerM) + '" data-edit-cr="' + esc(p.cacheReadPerM || 0) + '" data-edit-cw="' + esc(p.cacheWritePerM || 0) + '">编辑单价</button>'
          + '</div></td>'
          + '</tr>';
      }).join('');
    }

    function renderCostUsage(msg) {
      if (!msg) return;
      state.costPricing = msg.pricing || null;
      if (msg.range && el('costRange').value !== msg.range) el('costRange').value = msg.range;
      if (msg.groupBy && el('costGroupBy').value !== msg.groupBy) el('costGroupBy').value = msg.groupBy;
      if (msg.metric && el('costMetric').value !== msg.metric) el('costMetric').value = msg.metric;

      if (!msg.ok || !msg.data) {
        state.costData = null;
        el('cost-kpi-status').textContent = msg.error ? ('离线: ' + msg.error.slice(0, 36)) : 'Gateway 未连接';
        renderCostCurveChart({ buckets: [], series: [], summary: { calls: 0 }, range: msg.range || '7d', metric: msg.metric || 'cost' });
        renderCostBreakdown({ breakdown: [] });
        return;
      }

      var data = msg.data;
      state.costData = data;
      var s = data.summary || {};
      el('cost-kpi-total-usd').textContent = fmtUsd(s.totalCostUsd || 0);
      el('cost-kpi-range-sub').textContent = fmtRangeSub(data.range || '7d');
      el('cost-kpi-total-tokens').textContent = fmtTokens(s.totalTokens || 0);
      el('cost-kpi-input-tokens').textContent = fmtTokens(s.inputTokens || 0);
      el('cost-kpi-output-tokens').textContent = fmtTokens(s.outputTokens || 0);
      el('cost-kpi-cache-tokens').textContent = fmtTokens(s.cacheReadTokens || 0);
      el('cost-kpi-calls').textContent = String(s.calls || 0);
      el('cost-kpi-status').textContent = '已同步 ' + fmtTime(Date.now());

      renderCostCurveChart(data);
      renderCostBreakdown(data);
    }

    el('costRange').addEventListener('change', function () {
      state.costFocusKey = null;
      sendCostQuery();
    });
    el('costGroupBy').addEventListener('change', function () {
      state.costFocusKey = null;
      sendCostQuery();
    });
    el('costMetric').addEventListener('change', sendCostQuery);
    el('btn-cost-refresh').addEventListener('click', sendCostQuery);
    el('costChartLegend').addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-cost-series-key]') : null;
      if (!btn || !state.costData) return;
      var key = btn.getAttribute('data-cost-series-key');
      state.costFocusKey = state.costFocusKey === key ? null : key;
      renderCostCurveChart(state.costData);
    });
    el('costBreakdownBody').addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-edit-pricing-key]') : null;
      if (!btn) return;
      openPricingEditor({
        key: btn.getAttribute('data-edit-pricing-key') || '',
        inputPerM: btn.getAttribute('data-edit-in') || '0',
        outputPerM: btn.getAttribute('data-edit-out') || '0',
        cacheReadPerM: btn.getAttribute('data-edit-cr') || '0',
        cacheWritePerM: btn.getAttribute('data-edit-cw') || '0'
      });
    });
    el('btn-cost-add-pricing').addEventListener('click', function () {
      openPricingEditor({ key: 'zai-coding-cn/*', inputPerM: 0, outputPerM: 0, cacheReadPerM: 0, cacheWritePerM: 0 });
    });
    el('btn-pricing-zero').addEventListener('click', function () {
      el('pricing-input-in').value = '0';
      el('pricing-input-out').value = '0';
      el('pricing-input-cr').value = '0';
      el('pricing-input-cw').value = '0';
    });
    el('btn-pricing-cancel').addEventListener('click', closePricingEditor);
    el('btn-pricing-save').addEventListener('click', function () {
      var key = el('pricing-input-key').value.trim();
      if (!key) {
        toast('error', '请填写匹配键 (如 zai-coding-cn/*)');
        return;
      }
      vscode.postMessage({
        type: 'costSetPricing',
        key: key,
        inputPerM: Number(el('pricing-input-in').value) || 0,
        outputPerM: Number(el('pricing-input-out').value) || 0,
        cacheReadPerM: Number(el('pricing-input-cr').value) || 0,
        cacheWritePerM: Number(el('pricing-input-cw').value) || 0
      });
      closePricingEditor();
    });
    el('btn-pricing-delete').addEventListener('click', function () {
      var key = el('pricing-input-key').value.trim();
      if (!key) return;
      vscode.postMessage({ type: 'costDeletePricing', key: key });
      closePricingEditor();
    });

    // ---------- Global Buttons ----------
    el('btn-refresh-all').addEventListener('click', function () {
      vscode.postMessage({ type: 'refreshAll' });
    });
    el('btn-run-diag').addEventListener('click', function () {
      if (state.diagnosisRunning) return;
      vscode.postMessage({ type: 'runDiagnosis' });
    });
    el('btn-copy-mcp').addEventListener('click', function () {
      vscode.postMessage({ type: 'copyMcpConfig' });
    });
    el('btn-mcp-copy-2').addEventListener('click', function () {
      vscode.postMessage({ type: 'copyMcpConfig' });
    });
    el('btn-mcp-refresh').addEventListener('click', function () {
      vscode.postMessage({ type: 'refreshTools' });
    });

    // ---------- Messages ----------
    window.addEventListener('message', function (ev) {
      var msg = ev.data || {};
      switch (msg.type) {
        case 'setTab': setTab(msg.tab); break;
        case 'gatewayHealth': renderGatewayHealth(msg.health); break;
        case 'status': renderStatus(msg); break;
        case 'rpcInit':
          state.rpcEvents = Array.isArray(msg.events) ? msg.events : [];
          renderRpcStats(msg.stats);
          renderRpcTable();
          if (msg.chartSnapshot) {
            renderRpcChart(msg.chartSnapshot);
            renderRpcCumulative(msg.chartSnapshot);
          }
          break;
        case 'rpcChartTick':
          if (msg.snapshot) {
            renderRpcChart(msg.snapshot);
            renderRpcCumulative(msg.snapshot);
          }
          break;
        case 'rpcEvent':
          if (msg.event) {
            state.rpcEvents.push(msg.event);
            if (state.rpcEvents.length > 300) {
              state.rpcEvents.splice(0, state.rpcEvents.length - 300);
            }
            renderRpcTable();
          }
          break;
        case 'rpcStats':
          renderRpcStats(msg.stats);
          break;
        case 'rpcLogs': {
          var r = msg.result || {};
          el('log-file-path').textContent = r.logFile || '-';
          if (r.ok) {
            el('log-tail-out').textContent = (r.lines && r.lines.length) ? r.lines.join('\\n') : '(日志为空)';
          } else {
            el('log-tail-out').textContent = '读取失败: ' + (r.error || '未知错误');
          }
          break;
        }
        case 'rpcCallResult': {
          var res = msg.result || {};
          el('rpc-debug-meta').textContent = (res.ok ? 'OK' : 'ERR') + ' | HTTP ' + (res.status || 0) + ' | ' + (res.durationMs || 0) + 'ms';
          el('rpc-dbg-out').textContent = JSON.stringify(res.ok ? res.result : { error: res.error, result: res.result }, null, 2);
          break;
        }
        case 'cliInit':
          state.cliPresets = Array.isArray(msg.presets) ? msg.presets : [];
          renderCliPresets();
          setCliRunning(!!msg.running);
          renderCliHistory(msg.history || []);
          break;
        case 'cliChunk':
          if (msg.chunk) {
            var span = document.createElement('span');
            if (msg.chunk.stream === 'stderr') span.className = 'term-err';
            else if (msg.chunk.stream === 'system') span.className = 'term-sys';
            span.textContent = msg.chunk.text || '';
            var out = el('cli-output');
            out.appendChild(span);
            out.scrollTop = out.scrollHeight;
          }
          break;
        case 'cliState':
          setCliRunning(!!msg.running);
          if (Array.isArray(msg.history)) renderCliHistory(msg.history);
          break;
        case 'cliDone':
          setCliRunning(false);
          if (Array.isArray(msg.history)) renderCliHistory(msg.history);
          if (msg.record) {
            el('cli-run-meta').textContent = (msg.record.ok ? '完成' : '失败')
              + ' (code ' + String(msg.record.exitCode) + ', ' + (msg.record.durationMs || 0) + 'ms)';
          }
          break;
        case 'context': renderContext(msg); break;
        case 'diagnosis':
          state.diagnosisRunning = false;
          renderDiagnosis(msg.report);
          break;
        case 'diagnosisStarted':
          state.diagnosisRunning = true;
          el('diag-summary').innerHTML = '<span class="spin" aria-hidden="true"></span>正在扫描...';
          break;
        case 'presets': renderPresets(msg); break;
        case 'tools': renderTools(msg); break;
        case 'protocolInfo': renderProtocolInfo(msg.data); break;
        case 'costData': renderCostUsage(msg); break;
        case 'safeRestartState':
          el('btn-rpc-safe-restart').disabled = !!msg.running;
          break;
        case 'toggleResult': refreshToggle(msg.key, msg.value); toast('info', msg.text); break;
        case 'applyResult': toast(msg.kind || 'info', msg.text); break;
        case 'notify': toast(msg.kind || 'info', msg.text); break;
        default: break;
      }
      if (msg.type === 'diagnosis' || msg.type === 'diagnosisStarted') {
        el('btn-run-diag').disabled = msg.type === 'diagnosisStarted';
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
