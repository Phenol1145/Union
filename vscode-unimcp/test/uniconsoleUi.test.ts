import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { CompanionEventBus } from '../src/companion/eventBus';
import { CompanionObserver } from '../src/companion/observer';
import { CompanionContextManager } from '../src/companion/contextManager';
import { EnvironmentConfigManager } from '../src/environment/configManager';
import { EnvironmentDiagnostics } from '../src/environment/diagnostics';
import { McpToolsRegistry } from '../src/mcp/tools';
import { McpBridge } from '../src/mcp/bridge';
import { RpcMonitor } from '../src/console/rpcMonitor';
import { CliRunner } from '../src/console/cliRunner';
import { UniMcpDashboardProvider } from '../src/ui/dashboard';
import { UniConsoleSidebarProvider } from '../src/ui/sidebarProvider';

// Matches colored Unicode emoji ranges (Extended Pictographics / Dingbats / Emoticons / Misc Symbols)
const COLORED_EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u;

function assertStrictWebviewHtml(label: string, html: string): string {
  // 1. Strict CSP with nonce
  const cspMatch = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
  assert.ok(cspMatch, `${label}: missing Content-Security-Policy meta tag`);
  const csp = cspMatch![1];
  assert.ok(csp.includes("default-src 'none'"), `${label}: CSP must include default-src 'none'`);
  const nonceMatch = csp.match(/script-src\s+'nonce-([a-f0-9]+)'/);
  assert.ok(nonceMatch, `${label}: CSP must include cryptographic script-src nonce`);
  const nonce = nonceMatch![1];
  assert.ok(nonce.length >= 16, `${label}: nonce should be at least 16 hex chars`);

  // 2. Zero inline on* event attributes
  const inlineHandler = html.match(/\son[a-z]{2,}\s*=\s*["']/i);
  assert.strictEqual(inlineHandler, null, `${label}: forbidden inline event handler found: ${inlineHandler?.[0]}`);

  // 3. Balanced structural tags
  for (const tag of ['div', 'script', 'style', 'table', 'head', 'body']) {
    const opens = (html.match(new RegExp(`<${tag}(?:\\s|>)`, 'gi')) || []).length;
    const closes = (html.match(new RegExp(`</${tag}>`, 'gi')) || []).length;
    assert.strictEqual(opens, closes, `${label}: unbalanced <${tag}> tags (${opens} open vs ${closes} close)`);
  }

  // 4. Script tag nonce match, DOMContentLoaded boot guard, and V8 vm.Script syntax validation
  const scriptMatches = [...html.matchAll(/<script\s+nonce="([^"]+)">([\s\S]*?)<\/script>/gi)];
  assert.ok(scriptMatches.length >= 1, `${label}: expected at least one nonce-guarded <script>`);
  for (const m of scriptMatches) {
    assert.strictEqual(m[1], nonce, `${label}: script nonce must match CSP nonce`);
    const code = m[2];
    assert.ok(code.includes('DOMContentLoaded'), `${label}: script must contain DOMContentLoaded boot guard`);
    // Throws SyntaxError if invalid JS
    new vm.Script(code, { filename: `${label}.inline.js` });
  }

  // 5. Zero colored Unicode emojis
  const emojiMatch = html.match(COLORED_EMOJI_RE);
  assert.strictEqual(emojiMatch, null, `${label}: forbidden colored Unicode emoji found in HTML: ${emojiMatch?.[0]}`);

  return nonce;
}

export async function runUniConsoleUiTests(): Promise<void> {
  console.log('[Test] Running UniConsole UI & Security Tests...');

  const eventBus = new CompanionEventBus(10);
  const observer = new CompanionObserver(eventBus);
  const companion = new CompanionContextManager(observer, eventBus);
  const configManager = new EnvironmentConfigManager();
  const diagnostics = new EnvironmentDiagnostics(configManager);
  const registry = new McpToolsRegistry(companion, diagnostics, configManager);
  const bridge = new McpBridge(registry, 47299);
  const rpcMonitor = new RpcMonitor();
  const cliRunner = new CliRunner();

  const dashboard = new UniMcpDashboardProvider(
    companion,
    diagnostics,
    configManager,
    bridge,
    eventBus,
    rpcMonitor,
    cliRunner
  );
  const sidebar = new UniConsoleSidebarProvider(rpcMonitor, cliRunner, dashboard);

  // Dashboard HTML checks & unique nonce per render
  const dashHtml1 = dashboard.renderHtml('rpc', 'vscode-webview://test');
  const dashHtml2 = dashboard.renderHtml('cli', 'vscode-webview://test');
  const dashHtml3 = dashboard.renderHtml('protocol', 'vscode-webview://test');
  const dashHtml4 = dashboard.renderHtml('cost', 'vscode-webview://test');
  const dashNonce1 = assertStrictWebviewHtml('Dashboard(rpc)', dashHtml1);
  const dashNonce2 = assertStrictWebviewHtml('Dashboard(cli)', dashHtml2);
  const dashNonce3 = assertStrictWebviewHtml('Dashboard(protocol)', dashHtml3);
  const dashNonce4 = assertStrictWebviewHtml('Dashboard(cost)', dashHtml4);
  assert.notStrictEqual(dashNonce1, dashNonce2, 'Dashboard must generate a fresh nonce per render');
  assert.notStrictEqual(dashNonce2, dashNonce3, 'Dashboard(protocol) must generate a fresh nonce');
  assert.notStrictEqual(dashNonce3, dashNonce4, 'Dashboard(cost) must generate a fresh nonce');
  assert.ok(dashHtml1.includes('data-tab="rpc"'));
  assert.ok(dashHtml1.includes('data-tab="cli"'));
  assert.ok(dashHtml1.includes('data-tab="context"'));
  assert.ok(dashHtml1.includes('data-tab="mcp"'));
  assert.ok(dashHtml1.includes('data-tab="protocol"'), 'Dashboard should include 5th protocol tab');
  assert.ok(dashHtml1.includes('data-tab="cost"'), 'Dashboard should include 6th cost tab');
  assert.ok(dashHtml1.includes('id="tab-protocol"'), 'Dashboard should include #tab-protocol pane');
  assert.ok(dashHtml1.includes('id="tab-cost"'), 'Dashboard should include #tab-cost pane');
  assert.ok(dashHtml1.includes('id="protocol-network-tbody"'), 'Dashboard should include network protocol reference table');
  assert.ok(dashHtml1.includes('id="protocol-assets-tbody"'), 'Dashboard should include asset file protocol table');
  assert.ok(dashHtml1.includes('id="btn-rpc-safe-restart"'), 'Dashboard should include safe restart button in RPC tab');
  assert.ok(dashHtml1.includes('安全保存并重启'), 'Dashboard should include 安全保存并重启 label');

  // Verify Cost & Usage tab controls, pure SVG curve chart, breakdown table & inline pricing editor
  assert.ok(dashHtml4.includes('id="costCurveSvg"'), 'Dashboard should include #costCurveSvg pure SVG chart');
  assert.ok(dashHtml4.includes('id="costRange"'), 'Dashboard should include #costRange selector');
  assert.ok(dashHtml4.includes('id="costGroupBy"'), 'Dashboard should include #costGroupBy selector');
  assert.ok(dashHtml4.includes('id="costMetric"'), 'Dashboard should include #costMetric selector');
  assert.ok(dashHtml4.includes('id="costBreakdownBody"'), 'Dashboard should include #costBreakdownBody table');
  assert.ok(dashHtml4.includes('id="costPricingEditor"'), 'Dashboard should include #costPricingEditor inline form');
  assert.ok(dashHtml4.includes('id="btn-pricing-zero"'), 'Dashboard should include Coding Plan $0 preset button');

  // Verify RPC real-time line chart controls & cumulative stats table
  assert.ok(dashHtml1.includes('id="rpcChartGroupBy"'), 'Dashboard should include #rpcChartGroupBy selector');
  assert.ok(dashHtml1.includes('id="rpcChartWindow"'), 'Dashboard should include #rpcChartWindow selector');
  assert.ok(dashHtml1.includes('id="rpcLineChartSvg"'), 'Dashboard should include #rpcLineChartSvg pure SVG chart');
  assert.ok(dashHtml1.includes('id="rpcChartLegend"'), 'Dashboard should include #rpcChartLegend');
  assert.ok(dashHtml1.includes('id="rpcCumulativeSection"'), 'Dashboard should include #rpcCumulativeSection');
  assert.ok(dashHtml1.includes('id="rpcCumGroupBy"'), 'Dashboard should include #rpcCumGroupBy selector');
  assert.ok(dashHtml1.includes('id="rpcCumTableBody"'), 'Dashboard should include #rpcCumTableBody');
  assert.ok(dashHtml1.includes('原始服务端日志 (低频诊断)'), 'Dashboard should demote raw server tail log to collapsed details');

  // Sidebar HTML checks & unique nonce per render
  const sideHtml1 = sidebar.renderHtml('vscode-webview://test');
  const sideHtml2 = sidebar.renderHtml('vscode-webview://test');
  const sideNonce1 = assertStrictWebviewHtml('Sidebar(1)', sideHtml1);
  const sideNonce2 = assertStrictWebviewHtml('Sidebar(2)', sideHtml2);
  assert.notStrictEqual(sideNonce1, sideNonce2, 'Sidebar must generate a fresh nonce per render');
  assert.ok(sideHtml1.includes('btn-ue-health'));
  assert.ok(sideHtml1.includes('btn-ue-restart'));
  assert.ok(sideHtml1.includes('btn-safe-restart'), 'Sidebar should include safe restart button');
  assert.ok(sideHtml1.includes('data-open-tab="protocol"'), 'Sidebar should include protocol tab navigation');
  assert.ok(sideHtml1.includes('data-open-tab="cost"'), 'Sidebar should include cost tab navigation');

  // Verify zero colored Unicode emojis across all new/updated UniConsole source files
  const rootDir = path.resolve(__dirname, '..', '..');
  const checkedFiles = [
    'src/console/rpcMonitor.ts',
    'src/console/cliRunner.ts',
    'src/console/sessionOps.ts',
    'src/ui/dashboard.ts',
    'src/ui/icons.ts',
    'src/ui/sidebarProvider.ts',
    'src/ui/statusBar.ts',
    'src/ui/quickPick.ts',
    'src/extension.ts',
    'package.json',
    'media/uniconsole.svg',
  ];
  for (const rel of checkedFiles) {
    const full = path.join(rootDir, rel);
    const text = fs.readFileSync(full, 'utf8');
    const found = text.match(COLORED_EMOJI_RE);
    assert.strictEqual(found, null, `${rel} contains forbidden colored Unicode emoji: ${found?.[0]}`);
  }

  sidebar.dispose();
  dashboard.dispose();
  rpcMonitor.dispose();
  cliRunner.dispose();
  observer.dispose();
  console.log('[Test] UniConsole UI & Security Tests Passed!');
}
