import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs/promises';
import { CONFIG_PRESETS } from './presets';
import { ConfigPreset, SettingsUpdateItem } from './types';

export class EnvironmentConfigManager {
  public getSetting<T>(section: string, defaultValue?: T): T | undefined {
    const parts = section.split('.');
    const root = parts[0];
    const sub = parts.slice(1).join('.');
    const config = vscode.workspace.getConfiguration(root);
    return config.get<T>(sub, defaultValue as T);
  }

  public async updateSetting(
    key: string,
    value: unknown,
    target: vscode.ConfigurationTarget = vscode.ConfigurationTarget.Workspace
  ): Promise<void> {
    const parts = key.split('.');
    const root = parts[0];
    const sub = parts.slice(1).join('.');
    const config = vscode.workspace.getConfiguration(root);
    await config.update(sub, value, target);
  }

  public async batchUpdateSettings(
    items: SettingsUpdateItem[],
    defaultTarget: vscode.ConfigurationTarget = vscode.ConfigurationTarget.Workspace
  ): Promise<{ updated: string[]; errors: { key: string; error: string }[] }> {
    const updated: string[] = [];
    const errors: { key: string; error: string }[] = [];

    for (const item of items) {
      try {
        let target = defaultTarget;
        if (item.target === 'Global') {
          target = vscode.ConfigurationTarget.Global;
        } else if (item.target === 'WorkspaceFolder') {
          target = vscode.ConfigurationTarget.WorkspaceFolder;
        }

        await this.updateSetting(item.key, item.value, target);
        updated.push(item.key);
      } catch (err) {
        errors.push({
          key: item.key,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return { updated, errors };
  }

  public async applyPreset(
    presetId: string,
    target: vscode.ConfigurationTarget = vscode.ConfigurationTarget.Workspace
  ): Promise<{ preset: ConfigPreset; updatedKeys: string[] }> {
    const preset = CONFIG_PRESETS.find((p) => p.id === presetId);
    if (!preset) {
      throw new Error(`Preset "${presetId}" not found. Available presets: ${CONFIG_PRESETS.map((p) => p.id).join(', ')}`);
    }

    const updatedKeys: string[] = [];
    for (const [key, value] of Object.entries(preset.settings)) {
      await this.updateSetting(key, value, target);
      updatedKeys.push(key);
    }

    if (preset.recommendedExtensions && preset.recommendedExtensions.length > 0) {
      await this.addRecommendedExtensions(preset.recommendedExtensions);
    }

    return { preset, updatedKeys };
  }

  public async getVsCodeDirectoryPath(): Promise<string | undefined> {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      return undefined;
    }
    return path.join(folders[0].uri.fsPath, '.vscode');
  }

  public async readVsCodeJsonFile<T = Record<string, unknown>>(
    fileName: string
  ): Promise<{ exists: boolean; content?: T; error?: string }> {
    const vsCodeDir = await this.getVsCodeDirectoryPath();
    if (!vsCodeDir) {
      return { exists: false, error: 'No workspace folder open' };
    }

    const filePath = path.join(vsCodeDir, fileName);
    try {
      const raw = await fs.readFile(filePath, 'utf-8');
      // Strip comments for relaxed JSON reading (VSCode JSONC)
      const sanitized = raw.replace(/\/\*[\s\S]*?\*\/|([^\\:]|^)\/\/.*$/gm, '$1');
      const content = JSON.parse(sanitized) as T;
      return { exists: true, content };
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      if (code === 'ENOENT') {
        return { exists: false };
      }
      return { exists: true, error: err instanceof Error ? err.message : String(err) };
    }
  }

  public async writeVsCodeJsonFile(
    fileName: string,
    content: Record<string, unknown>
  ): Promise<void> {
    const vsCodeDir = await this.getVsCodeDirectoryPath();
    if (!vsCodeDir) {
      throw new Error('No workspace folder open to write .vscode file');
    }

    await fs.mkdir(vsCodeDir, { recursive: true });
    const filePath = path.join(vsCodeDir, fileName);
    await fs.writeFile(filePath, JSON.stringify(content, null, 2) + '\n', 'utf-8');
  }

  public async addRecommendedExtensions(extensionIds: string[]): Promise<string[]> {
    const current = await this.readVsCodeJsonFile<{ recommendations?: string[] }>('extensions.json');
    const existing: string[] = current.content?.recommendations ?? [];

    const newlyAdded: string[] = [];
    for (const id of extensionIds) {
      if (!existing.includes(id)) {
        existing.push(id);
        newlyAdded.push(id);
      }
    }

    if (newlyAdded.length > 0 || !current.exists) {
      await this.writeVsCodeJsonFile('extensions.json', {
        recommendations: existing,
      });
    }

    return newlyAdded;
  }
}
