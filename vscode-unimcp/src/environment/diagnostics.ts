import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs/promises';
import * as cp from 'child_process';
import { EnvironmentConfigManager } from './configManager';
import {
  EnvironmentDiagnosisReport,
  ToolchainStatus,
  VsCodeConfigFileStatus,
} from './types';

export class EnvironmentDiagnostics {
  private configManager: EnvironmentConfigManager;

  constructor(configManager: EnvironmentConfigManager) {
    this.configManager = configManager;
  }

  public async runFullDiagnosis(): Promise<EnvironmentDiagnosisReport> {
    const folders = vscode.workspace.workspaceFolders;
    const wsName = folders && folders.length > 0 ? folders[0].name : 'No Workspace';
    const wsPath = folders && folders.length > 0 ? folders[0].uri.fsPath : '';

    const detectedLanguages = await this.detectLanguages(wsPath);
    const toolchains = await this.diagnoseToolchains(detectedLanguages, wsPath);
    const vscodeConfigs = await this.diagnoseVsCodeFiles(wsPath);
    const extensions = await this.diagnoseExtensions();

    // Calculate score
    let score = 100;

    for (const tool of toolchains) {
      if (tool.requiredForWorkspace && !tool.installed) {
        score -= 20;
      }
    }

    for (const conf of vscodeConfigs) {
      if (conf.exists && !conf.isValidJson) {
        score -= 15;
      }
    }

    if (extensions.missing.length > 0) {
      score -= Math.min(20, extensions.missing.length * 5);
    }

    score = Math.max(0, Math.min(100, score));

    let summary = `Environment Health Score: ${score}/100. `;
    if (score >= 90) {
      summary += 'All required toolchains, VSCode configs, and extensions are in excellent condition.';
    } else if (score >= 70) {
      summary += 'Workspace is mostly ready, but has minor configuration or extension gaps.';
    } else {
      summary += 'Critical toolchain or configuration issues detected. Recommendations available below.';
    }

    return {
      timestamp: Date.now(),
      workspaceName: wsName,
      workspacePath: wsPath,
      detectedLanguages,
      toolchains,
      vscodeConfigs,
      extensions,
      overallScore: score,
      summary,
    };
  }

  private async detectLanguages(wsPath: string): Promise<string[]> {
    if (!wsPath) {
      return [];
    }

    const detected: string[] = [];

    const checks: [string, string][] = [
      ['package.json', 'JavaScript / Node.js'],
      ['tsconfig.json', 'TypeScript'],
      ['Cargo.toml', 'Rust'],
      ['go.mod', 'Go'],
      ['pyproject.toml', 'Python'],
      ['requirements.txt', 'Python'],
      ['Dockerfile', 'Docker Container'],
      ['docker-compose.yml', 'Docker Compose'],
      ['.devcontainer/devcontainer.json', 'Dev Containers'],
    ];

    for (const [file, lang] of checks) {
      try {
        const fullPath = path.join(wsPath, file);
        await fs.access(fullPath);
        if (!detected.includes(lang)) {
          detected.push(lang);
        }
      } catch {
        // Not found
      }
    }

    return detected;
  }

  private async checkCommand(
    name: string,
    command: string,
    versionFlag: string,
    isRequired: boolean,
    wsPath: string
  ): Promise<ToolchainStatus> {
    return new Promise((resolve) => {
      cp.exec(
        `${command} ${versionFlag}`,
        { timeout: 3000, cwd: wsPath || undefined },
        (err, stdout, stderr) => {
          if (err) {
            resolve({
              name,
              command,
              installed: false,
              requiredForWorkspace: isRequired,
              recommendations: isRequired
                ? [`Install ${name} to enable complete build and debugging support for this project.`]
                : [],
            });
            return;
          }

          const versionOutput = (stdout || stderr).trim().split('\n')[0];
          resolve({
            name,
            command,
            installed: true,
            version: versionOutput,
            requiredForWorkspace: isRequired,
            recommendations: [],
          });
        }
      );
    });
  }

  private async diagnoseToolchains(
    detectedLanguages: string[],
    wsPath: string
  ): Promise<ToolchainStatus[]> {
    const isNodeProject = detectedLanguages.some((l) => l.includes('Node') || l.includes('TypeScript'));
    const isPythonProject = detectedLanguages.includes('Python');
    const isRustProject = detectedLanguages.includes('Rust');
    const isGoProject = detectedLanguages.includes('Go');
    const isDocker = detectedLanguages.some((l) => l.includes('Docker'));

    const checks = [
      this.checkCommand('Git', 'git', '--version', true, wsPath),
      this.checkCommand('Node.js', 'node', '-v', isNodeProject, wsPath),
      this.checkCommand('pnpm', 'pnpm', '-v', isNodeProject, wsPath),
      this.checkCommand('npm', 'npm', '-v', isNodeProject, wsPath),
      this.checkCommand('TypeScript', 'tsc', '-v', detectedLanguages.includes('TypeScript'), wsPath),
      this.checkCommand('Python 3', 'python3', '--version', isPythonProject, wsPath),
      this.checkCommand('Docker', 'docker', '--version', isDocker, wsPath),
      this.checkCommand('Rust (rustc)', 'rustc', '--version', isRustProject, wsPath),
      this.checkCommand('Go', 'go', 'version', isGoProject, wsPath),
    ];

    const results = await Promise.all(checks);
    return results;
  }

  private async diagnoseVsCodeFiles(wsPath: string): Promise<VsCodeConfigFileStatus[]> {
    if (!wsPath) {
      return [];
    }

    const filesToTest = [
      '.vscode/settings.json',
      '.vscode/extensions.json',
      '.vscode/tasks.json',
      '.vscode/launch.json',
      '.devcontainer/devcontainer.json',
    ];

    const statuses: VsCodeConfigFileStatus[] = [];

    for (const rel of filesToTest) {
      const fullPath = path.join(wsPath, rel);
      let exists = false;
      let isValidJson = false;
      let parsed: Record<string, unknown> | undefined;
      const issues: string[] = [];
      const suggestions: string[] = [];

      try {
        const raw = await fs.readFile(fullPath, 'utf-8');
        exists = true;
        try {
          const stripped = raw.replace(/\/\*[\s\S]*?\*\/|([^\\:]|^)\/\/.*$/gm, '$1');
          parsed = JSON.parse(stripped);
          isValidJson = true;
        } catch (jsonErr) {
          issues.push(`Syntax error in JSON: ${jsonErr instanceof Error ? jsonErr.message : String(jsonErr)}`);
        }
      } catch {
        exists = false;
      }

      if (!exists) {
        if (rel === '.vscode/extensions.json') {
          suggestions.push('Create .vscode/extensions.json to recommend team plugins.');
        } else if (rel === '.vscode/settings.json') {
          suggestions.push('Create .vscode/settings.json to enforce consistent workspace formatting.');
        }
      }

      statuses.push({
        fileName: rel,
        exists,
        isValidJson,
        parsedContent: parsed,
        issues,
        suggestions,
      });
    }

    return statuses;
  }

  private async diagnoseExtensions(): Promise<{
    recommended: string[];
    missing: string[];
    installed: string[];
  }> {
    const extFile = await this.configManager.readVsCodeJsonFile<{ recommendations?: string[] }>('extensions.json');
    const recommended = extFile.content?.recommendations ?? [];

    const installed: string[] = [];
    const missing: string[] = [];

    for (const recId of recommended) {
      const ext = vscode.extensions.getExtension(recId);
      if (ext) {
        installed.push(recId);
      } else {
        missing.push(recId);
      }
    }

    return {
      recommended,
      missing,
      installed,
    };
  }

  public formatReportMarkdown(report: EnvironmentDiagnosisReport): string {
    const lines: string[] = [];

    lines.push(`# UniMCP Environment & Toolchain Diagnosis`);
    lines.push(`- **Score**: **${report.overallScore} / 100**`);
    lines.push(`- **Workspace**: ${report.workspaceName}`);
    lines.push(`- **Detected Stacks**: ${report.detectedLanguages.join(', ') || 'General / Unspecified'}`);
    lines.push(`- **Summary**: ${report.summary}`);
    lines.push('');

    // Toolchains
    lines.push(`## Toolchains & CLIs`);
    for (const tool of report.toolchains) {
      const statusTag = tool.installed ? '[OK]' : tool.requiredForWorkspace ? '[ERR]' : '[INFO]';
      const statusText = tool.installed ? `Installed (\`${tool.version}\`)` : 'Not Found';
      lines.push(`- ${statusTag} **${tool.name}** (\`${tool.command}\`): ${statusText}${tool.requiredForWorkspace ? ' _[Required]_' : ''}`);
      for (const rec of tool.recommendations) {
        lines.push(`  - [INFO] _Recommendation_: ${rec}`);
      }
    }
    lines.push('');

    // VSCode Configurations
    lines.push(`## .vscode Configuration Files`);
    for (const conf of report.vscodeConfigs) {
      const statusTag = !conf.exists ? '[INFO]' : conf.isValidJson ? '[OK]' : '[ERR]';
      const desc = !conf.exists ? 'Missing' : conf.isValidJson ? 'Valid' : 'Invalid JSON';
      lines.push(`- ${statusTag} **\`${conf.fileName}\`**: ${desc}`);
      for (const iss of conf.issues) {
        lines.push(`  - [WARN] Issue: ${iss}`);
      }
      for (const sug of conf.suggestions) {
        lines.push(`  - [INFO] Suggestion: ${sug}`);
      }
    }
    lines.push('');

    // Recommended Extensions
    lines.push(`## Extensions Health`);
    if (report.extensions.recommended.length === 0) {
      lines.push(`_No team recommended extensions specified in .vscode/extensions.json._`);
    } else {
      lines.push(`- Installed: ${report.extensions.installed.length}/${report.extensions.recommended.length}`);
      if (report.extensions.missing.length > 0) {
        lines.push(`- [WARN] Missing recommended extensions: \`${report.extensions.missing.join('`, `')}\``);
      }
    }

    return lines.join('\n');
  }
}
