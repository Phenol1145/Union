import * as vscode from 'vscode';
import { CompanionEventBus } from './companion/eventBus';
import { CompanionObserver } from './companion/observer';
import { CompanionContextManager } from './companion/contextManager';
import { EnvironmentConfigManager } from './environment/configManager';
import { EnvironmentDiagnostics } from './environment/diagnostics';
import { McpToolsRegistry } from './mcp/tools';
import { McpBridge } from './mcp/bridge';
import { resetGatewayClient } from './mcp/agentGateway';
import { MatrixRunner } from './execution/matrixRunner';
import { UniMcpScheduler } from './temporal/scheduler';
import { ToolLibraryManager } from './evolution/toolLibraryManager';
import { RpcMonitor, fetchGatewayHealth } from './console/rpcMonitor';
import { CliRunner } from './console/cliRunner';
import { SessionRestoreCoordinator } from './console/sessionOps';
import { UniMcpStatusBar } from './ui/statusBar';
import { UniMcpQuickMenu } from './ui/quickPick';
import { UniMcpDashboardProvider } from './ui/dashboard';
import { UniConsoleSidebarProvider } from './ui/sidebarProvider';

let mcpBridge: McpBridge | undefined;
let statusBar: UniMcpStatusBar | undefined;
let quickMenu: UniMcpQuickMenu | undefined;
let rpcMonitor: RpcMonitor | undefined;
let cliRunner: CliRunner | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  console.log('[UniConsole] Activating UniConsole (Gateway Monitor, ue CLI & IDE Companion)...');

  const config = vscode.workspace.getConfiguration('unimcp');
  const enableCompanion = config.get<boolean>('enableCompanion', true);
  const enableIpc = config.get<boolean>('enableIpcServer', true);
  const ipcPort = config.get<number>('ipcPort', 47291);
  const maxEvents = config.get<number>('maxRecentEvents', 30);

  // 1. Companion Module
  const eventBus = new CompanionEventBus(maxEvents);
  const observer = new CompanionObserver(eventBus);
  const companion = new CompanionContextManager(observer, eventBus);

  if (enableCompanion) {
    context.subscriptions.push(observer);
  }

  // 2. Environment Module
  const configManager = new EnvironmentConfigManager();
  const diagnostics = new EnvironmentDiagnostics(configManager);

  // 3. MCP Tools Registry & Bridge (with PTC Execution, Scheduler and ToolLibrary)
  const matrixRunner = new MatrixRunner();
  const scheduler = new UniMcpScheduler();
  const toolLibraryManager = new ToolLibraryManager(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath);

  const mcpRegistry = new McpToolsRegistry(
    companion,
    diagnostics,
    configManager,
    matrixRunner,
    scheduler,
    toolLibraryManager
  );
  mcpBridge = new McpBridge(mcpRegistry, ipcPort);
  context.subscriptions.push(mcpBridge);

  // Auto push notification when scheduled task due
  scheduler.onTaskDue((task) => {
    void vscode.window.showInformationMessage(`[UniConsole Scheduler] 定时任务到期: ${task.prompt}`);
  });

  // 4. UniConsole Core: Real-time RPC Monitor, ue CLI Runner & Session Restore Coordinator
  rpcMonitor = new RpcMonitor();
  cliRunner = new CliRunner(() => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath);
  const sessionCoordinator = new SessionRestoreCoordinator();
  context.subscriptions.push(rpcMonitor, cliRunner, sessionCoordinator.attachToMonitor(rpcMonitor));
  rpcMonitor.start();

  // Delayed auto-restore on activation (1.2s) so sibling extensions finish registering commands
  const startupRestoreTimer = setTimeout(() => {
    void sessionCoordinator.restorePendingPages().catch(() => {});
  }, 1200);
  context.subscriptions.push({
    dispose: () => clearTimeout(startupRestoreTimer),
  });

  if (typeof vscode.workspace.onDidChangeConfiguration === 'function') {
    context.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('unimcp.serverUrl') || e.affectsConfiguration('unimap.serverUrl')) {
          resetGatewayClient();
          rpcMonitor?.reconnect();
        }
      })
    );
  }

  // 5. UI Layer
  statusBar = new UniMcpStatusBar(companion, ipcPort);
  context.subscriptions.push(statusBar);

  const dashboard = new UniMcpDashboardProvider(
    companion,
    diagnostics,
    configManager,
    mcpBridge,
    eventBus,
    rpcMonitor,
    cliRunner,
    sessionCoordinator
  );
  context.subscriptions.push(dashboard);

  const sidebar = new UniConsoleSidebarProvider(rpcMonitor, cliRunner, dashboard, sessionCoordinator);
  context.subscriptions.push(sidebar);
  if (typeof vscode.window.registerWebviewViewProvider === 'function') {
    context.subscriptions.push(
      vscode.window.registerWebviewViewProvider(UniConsoleSidebarProvider.viewType, sidebar, {
        webviewOptions: { retainContextWhenHidden: true },
      })
    );
  }

  quickMenu = new UniMcpQuickMenu(companion, diagnostics, configManager, ipcPort, dashboard);

  // Update status bar on companion & RPC monitor events
  eventBus.subscribe(() => {
    statusBar?.update().catch(() => {});
  });
  const unsubStatusStats = rpcMonitor.onStats((stats) => {
    statusBar?.setRpcStats(stats);
  });
  context.subscriptions.push({ dispose: unsubStatusStats });

  // Initial non-blocking Gateway health probe for StatusBar
  void fetchGatewayHealth().then((health) => {
    statusBar?.setGatewayHealth(health);
  }).catch(() => {});

  // 6. Register UI Commands (UniConsole + backward-compatible unimcp.* commands)
  context.subscriptions.push(
    vscode.commands.registerCommand('uniconsole.open', async () => {
      await dashboard.show('rpc');
    }),
    vscode.commands.registerCommand('uniconsole.openRpcMonitor', async () => {
      await dashboard.show('rpc');
    }),
    vscode.commands.registerCommand('uniconsole.openCli', async () => {
      await dashboard.show('cli');
    }),
    vscode.commands.registerCommand('uniconsole.openProtocolRef', async () => {
      await dashboard.show('protocol');
    }),
    vscode.commands.registerCommand('uniconsole.openCostUsage', async () => {
      await dashboard.show('cost');
    }),
    vscode.commands.registerCommand('uniconsole.safeRestart', async () => {
      if (!cliRunner || !rpcMonitor) return;
      const res = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'UniConsole: 正在安全保存并重启 UniGateway...',
          cancellable: false,
        },
        async () => sessionCoordinator.safeSaveAndRestart(cliRunner!, rpcMonitor)
      );
      if (res.ok) {
        void vscode.window.showInformationMessage(
          `UniGateway 安全重启完成（已恢复 ${res.restoredCount} 个页面）`
        );
      } else {
        void vscode.window.showErrorMessage(
          `UniGateway 安全重启未完全成功: ${res.error || '未知错误'}`
        );
      }
    }),
    vscode.commands.registerCommand('unimcp.openDashboard', async () => {
      await dashboard.show('rpc');
    }),
    vscode.commands.registerCommand('unimcp.quickMenu', async () => {
      await quickMenu?.showQuickMenu();
    }),
    vscode.commands.registerCommand('unimcp.inspectCompanionContext', async () => {
      await quickMenu?.inspectCompanionContext();
    }),
    vscode.commands.registerCommand('unimcp.diagnoseEnvironment', async () => {
      await quickMenu?.diagnoseEnvironment();
    }),
    vscode.commands.registerCommand('unimcp.tuneSettings', async () => {
      await quickMenu?.tuneSettingsMenu();
    }),
    vscode.commands.registerCommand('unimcp.applyPreset', async () => {
      await quickMenu?.selectAndApplyPreset();
    })
  );

  // 7. Start Local IPC Server if enabled
  if (enableIpc) {
    try {
      const activePort = await mcpBridge.startServer();
      statusBar.setPort(activePort);
      quickMenu.setMcpPort(activePort);
      console.log(`[UniConsole] Local MCP IPC server running on port ${activePort}`);
    } catch (err) {
      console.error('[UniConsole] Failed to start MCP IPC server:', err);
    }
  }

  console.log('[UniConsole] Activated successfully.');
}

export async function deactivate(): Promise<void> {
  console.log('[UniConsole] Deactivating UniConsole...');
  rpcMonitor?.dispose();
  cliRunner?.dispose();
  if (mcpBridge) {
    await mcpBridge.stopServer();
  }
}
