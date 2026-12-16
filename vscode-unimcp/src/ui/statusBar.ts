import * as vscode from 'vscode';
import { CompanionContextManager } from '../companion/contextManager';
import type { GatewayHealthSnapshot, RpcMonitorStats } from '../console/rpcMonitor';

export class UniMcpStatusBar implements vscode.Disposable {
  private item: vscode.StatusBarItem;
  private companion: CompanionContextManager;
  private port: number;
  private gatewayPort: number | undefined;
  private gatewayOnline: boolean | undefined;
  private rpcStats: RpcMonitorStats | undefined;

  constructor(companion: CompanionContextManager, port: number) {
    this.companion = companion;
    this.port = port;
    this.item = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Right,
      100
    );
    this.item.command = 'uniconsole.open';
    void this.update();
    this.item.show();
  }

  public setPort(port: number): void {
    this.port = port;
    void this.update();
  }

  public setGatewayHealth(health: GatewayHealthSnapshot): void {
    this.gatewayOnline = health.online;
    this.gatewayPort = health.port;
    void this.update();
  }

  public setRpcStats(stats: RpcMonitorStats): void {
    this.rpcStats = stats;
    void this.update();
  }

  public async update(): Promise<void> {
    const portSuffix = this.gatewayPort ? ` :${this.gatewayPort}` : '';
    this.item.text = `$(terminal) UniConsole${portSuffix}`;

    const tooltip = new vscode.MarkdownString();
    tooltip.isTrusted = true;
    tooltip.appendMarkdown(`**UniConsole (Gateway / CLI / IDE Companion)**\n\n`);
    if (this.gatewayOnline !== undefined) {
      tooltip.appendMarkdown(
        `- **UniEngine Gateway**: ${this.gatewayOnline ? 'Online' : 'Offline'}${this.gatewayPort ? ` (port \`${this.gatewayPort}\`)` : ''}\n`
      );
    }
    if (this.rpcStats) {
      tooltip.appendMarkdown(
        `- **Live RPC Events**: ${this.rpcStats.totalEvents} (Errors: ${this.rpcStats.errorCount})\n`
      );
    }
    tooltip.appendMarkdown(`- **MCP Bridge Port**: \`${this.port}\`\n`);

    try {
      const snapshot = await this.companion.getSnapshot();
      if (snapshot.activeDocument) {
        tooltip.appendMarkdown(`- **Active File**: \`${snapshot.activeDocument.fileName}\`\n`);
      }
      tooltip.appendMarkdown(`- **Git Branch**: \`${snapshot.git.branch ?? 'N/A'}\` (${snapshot.git.isClean ? 'Clean' : 'Modified'})\n`);
    } catch {
      tooltip.appendMarkdown(`- Companion Observer Active\n`);
    }

    tooltip.appendMarkdown(`\n_Click to open UniConsole Workbench_`);
    this.item.tooltip = tooltip;
  }

  public dispose(): void {
    this.item.dispose();
  }
}
