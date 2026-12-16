import * as vscode from 'vscode';
import { McpToolsRegistry } from './tools';
import { McpIpcServer } from './ipcServer';
import { McpToolCallResult, McpToolDefinition } from './protocol';

export class McpBridge implements vscode.Disposable {
  private registry: McpToolsRegistry;
  private ipcServer: McpIpcServer;
  private disposables: vscode.Disposable[] = [];

  constructor(registry: McpToolsRegistry, port: number = 47291) {
    this.registry = registry;
    this.ipcServer = new McpIpcServer(registry, port);
    this.registerCommands();
  }

  private registerCommands(): void {
    // unimcp.mcpListTools
    this.disposables.push(
      vscode.commands.registerCommand('unimcp.mcpListTools', async (): Promise<McpToolDefinition[]> => {
        return this.registry.getToolDefinitions();
      })
    );

    // unimcp.mcpCallTool
    this.disposables.push(
      vscode.commands.registerCommand(
        'unimcp.mcpCallTool',
        async (nameOrOptions: string | { name: string; arguments?: Record<string, unknown> }, args?: Record<string, unknown>): Promise<McpToolCallResult> => {
          let toolName: string;
          let toolArgs: Record<string, unknown>;

          if (typeof nameOrOptions === 'object' && nameOrOptions !== null) {
            toolName = nameOrOptions.name;
            toolArgs = nameOrOptions.arguments || {};
          } else {
            toolName = nameOrOptions;
            toolArgs = args || {};
          }

          return this.registry.callTool(toolName, toolArgs);
        }
      )
    );
  }

  public async startServer(): Promise<number> {
    return this.ipcServer.start();
  }

  public async stopServer(): Promise<void> {
    await this.ipcServer.stop();
  }

  public getPort(): number {
    return this.ipcServer.getPort();
  }

  public getConnectionCount(): number {
    return this.ipcServer.getConnectionCount();
  }

  public getRegistry(): McpToolsRegistry {
    return this.registry;
  }

  public dispose(): void {
    this.stopServer().catch(() => {});
    for (const d of this.disposables) {
      try {
        d.dispose();
      } catch {
        // Ignore
      }
    }
    this.disposables = [];
  }
}
