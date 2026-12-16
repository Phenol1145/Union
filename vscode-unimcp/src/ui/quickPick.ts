import * as vscode from 'vscode';
import * as path from 'path';
import { CompanionContextManager } from '../companion/contextManager';
import { EnvironmentDiagnostics } from '../environment/diagnostics';
import { EnvironmentConfigManager } from '../environment/configManager';
import { CONFIG_PRESETS } from '../environment/presets';
import { UniMcpDashboardProvider } from './dashboard';

export class UniMcpQuickMenu {
  private companion: CompanionContextManager;
  private diagnostics: EnvironmentDiagnostics;
  private configManager: EnvironmentConfigManager;
  private mcpPort: number;
  private dashboard: UniMcpDashboardProvider;

  constructor(
    companion: CompanionContextManager,
    diagnostics: EnvironmentDiagnostics,
    configManager: EnvironmentConfigManager,
    mcpPort: number,
    dashboard: UniMcpDashboardProvider
  ) {
    this.companion = companion;
    this.diagnostics = diagnostics;
    this.configManager = configManager;
    this.mcpPort = mcpPort;
    this.dashboard = dashboard;
  }

  public setMcpPort(port: number): void {
    this.mcpPort = port;
  }

  public async showQuickMenu(): Promise<void> {
    const items: (vscode.QuickPickItem & { action: () => Promise<void> })[] = [
      {
        label: '$(pulse) Open UniConsole: RPC Monitor',
        description: 'Live Gateway WS events, server log tail, and RPC debugger',
        action: async () => this.dashboard.show('rpc'),
      },
      {
        label: '$(terminal) Open UniConsole: ue CLI Runner',
        description: 'Graphical ue CLI presets, custom command runner, and run history',
        action: async () => this.dashboard.show('cli'),
      },
      {
        label: '$(eye) Inspect Companion Context',
        description: 'View active editor, selection, layout, git, diagnostics, and presets',
        action: async () => this.inspectCompanionContext(),
      },
      {
        label: '$(checklist) Diagnose Environment & Toolchains',
        description: 'Run full diagnosis on toolchains, compilers, .vscode configs',
        action: async () => this.diagnoseEnvironment(),
      },
      {
        label: '$(sparkle) Apply Recommended Workspace Preset',
        description: 'Optimize VSCode settings for TypeScript, Zen focus, AI pair programming',
        action: async () => this.selectAndApplyPreset(),
      },
      {
        label: '$(gear) Tune VSCode Settings',
        description: 'Quickly toggle or adjust common workspace/global settings',
        action: async () => this.tuneSettingsMenu(),
      },
      {
        label: '$(plug) Copy MCP Configuration for LLM Agents',
        description: 'Get ready-to-paste MCP config snippet for Claude Desktop / Kilo / Cursor',
        action: async () => this.copyMcpConfig(),
      },
    ];

    const pick = await vscode.window.showQuickPick(items, {
      placeHolder: 'UniConsole: Gateway RPC Monitor, ue CLI & IDE Companion',
    });

    if (pick) {
      await pick.action();
    }
  }

  public async inspectCompanionContext(): Promise<void> {
    await this.dashboard.show('context');
  }

  public async diagnoseEnvironment(): Promise<void> {
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'UniConsole: Running Environment & Toolchain Diagnostics...',
        cancellable: false,
      },
      async () => {
        const report = await this.diagnostics.runFullDiagnosis();
        this.dashboard.setDiagnosis(report);
        await this.dashboard.show('context');
        vscode.window.showInformationMessage(`UniConsole Diagnosis Complete: Score ${report.overallScore}/100.`);
      }
    );
  }

  public async selectAndApplyPreset(): Promise<void> {
    const items = CONFIG_PRESETS.map((p) => ({
      label: `$(gear) ${p.label}`,
      description: p.description,
      presetId: p.id,
    }));

    const pick = await vscode.window.showQuickPick(items, {
      placeHolder: 'Select a developer configuration preset to apply',
    });

    if (!pick) {
      return;
    }

    const scopePick = await vscode.window.showQuickPick(
      [
        { label: 'Workspace', description: 'Apply only to current workspace (.vscode/settings.json)' },
        { label: 'Global', description: 'Apply to user-level global configuration' },
      ],
      { placeHolder: 'Select configuration target scope' }
    );

    if (!scopePick) {
      return;
    }

    const target = scopePick.label === 'Global' ? vscode.ConfigurationTarget.Global : vscode.ConfigurationTarget.Workspace;

    try {
      const res = await this.configManager.applyPreset(pick.presetId, target);
      vscode.window.showInformationMessage(
        `Applied preset "${res.preset.label}" (${res.updatedKeys.length} settings updated in ${scopePick.label} scope).`
      );
    } catch (err) {
      vscode.window.showErrorMessage(`Failed to apply preset: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  public async tuneSettingsMenu(): Promise<void> {
    const options: (vscode.QuickPickItem & { key: string; toggle: () => Promise<void> })[] = [
      {
        label: 'Format on Save',
        key: 'editor.formatOnSave',
        description: `Current: ${this.configManager.getSetting('editor.formatOnSave') ? 'ON' : 'OFF'}`,
        toggle: async () => {
          const cur = !!this.configManager.getSetting('editor.formatOnSave');
          await this.configManager.updateSetting('editor.formatOnSave', !cur);
          vscode.window.showInformationMessage(`editor.formatOnSave set to ${!cur}`);
        },
      },
      {
        label: 'TypeScript Inlay Hints',
        key: 'typescript.inlayHints.parameterNames.enabled',
        description: `Current: ${this.configManager.getSetting('typescript.inlayHints.parameterNames.enabled') ?? 'none'}`,
        toggle: async () => {
          const cur = this.configManager.getSetting('typescript.inlayHints.parameterNames.enabled');
          const next = cur === 'all' ? 'none' : 'all';
          await this.configManager.updateSetting('typescript.inlayHints.parameterNames.enabled', next);
          vscode.window.showInformationMessage(`typescript.inlayHints.parameterNames.enabled set to ${next}`);
        },
      },
      {
        label: 'Bracket Pair Colorization',
        key: 'editor.bracketPairColorization.enabled',
        description: `Current: ${this.configManager.getSetting('editor.bracketPairColorization.enabled') ? 'ON' : 'OFF'}`,
        toggle: async () => {
          const cur = !!this.configManager.getSetting('editor.bracketPairColorization.enabled');
          await this.configManager.updateSetting('editor.bracketPairColorization.enabled', !cur);
          vscode.window.showInformationMessage(`editor.bracketPairColorization.enabled set to ${!cur}`);
        },
      },
      {
        label: 'Editor Word Wrap',
        key: 'editor.wordWrap',
        description: `Current: ${this.configManager.getSetting('editor.wordWrap') ?? 'off'}`,
        toggle: async () => {
          const cur = this.configManager.getSetting('editor.wordWrap');
          const next = cur === 'on' ? 'off' : 'on';
          await this.configManager.updateSetting('editor.wordWrap', next);
          vscode.window.showInformationMessage(`editor.wordWrap set to ${next}`);
        },
      },
    ];

    const pick = await vscode.window.showQuickPick(options, {
      placeHolder: 'Toggle common VSCode settings',
    });

    if (pick) {
      await pick.toggle();
    }
  }

  public async copyMcpConfig(): Promise<void> {
    const extensionPath = path.resolve(__dirname, '..', '..');
    const binPath = path.join(extensionPath, 'bin', 'unimcp-mcp-server.js');

    const configSnippet = {
      mcpServers: {
        unimcp: {
          command: 'node',
          args: [binPath],
          env: {},
        },
      },
    };

    const text = JSON.stringify(configSnippet, null, 2);
    await vscode.env.clipboard.writeText(text);
    vscode.window.showInformationMessage(
      `UniConsole MCP configuration copied to clipboard! (Bridge port: ${this.mcpPort})`
    );
  }
}
