import * as assert from 'node:assert';
import { CONFIG_PRESETS } from '../src/environment/presets';
import { EnvironmentDiagnostics } from '../src/environment/diagnostics';
import { EnvironmentConfigManager } from '../src/environment/configManager';
import { EnvironmentDiagnosisReport } from '../src/environment/types';

export async function runEnvironmentTests() {
  console.log('--- Testing Environment Diagnostics & Presets ---');

  // Test 1: Presets validity
  assert.ok(CONFIG_PRESETS.length >= 4, 'Should define at least 4 presets');
  for (const preset of CONFIG_PRESETS) {
    assert.ok(preset.id && typeof preset.id === 'string', 'Preset must have an ID');
    assert.ok(preset.label && typeof preset.label === 'string', 'Preset must have a label');
    assert.ok(Object.keys(preset.settings).length > 0, 'Preset must define settings');
  }

  const tsPreset = CONFIG_PRESETS.find((p) => p.id === 'typescript-pro');
  assert.ok(tsPreset, 'Must have typescript-pro preset');
  assert.strictEqual(tsPreset?.settings['editor.formatOnSave'], true);

  // Test 2: Diagnosis Report formatting & calculation
  const mockConfigManager = new EnvironmentConfigManager();
  const diagnostics = new EnvironmentDiagnostics(mockConfigManager);

  const mockReport: EnvironmentDiagnosisReport = {
    timestamp: Date.now(),
    workspaceName: 'TestWorkspace',
    workspacePath: '/tmp/test-ws',
    detectedLanguages: ['TypeScript', 'Node.js'],
    toolchains: [
      {
        name: 'Node.js',
        command: 'node',
        installed: true,
        version: 'v20.0.0',
        requiredForWorkspace: true,
        recommendations: [],
      },
      {
        name: 'Docker',
        command: 'docker',
        installed: false,
        requiredForWorkspace: false,
        recommendations: ['Install Docker for containerized runs'],
      },
    ],
    vscodeConfigs: [
      {
        fileName: '.vscode/settings.json',
        exists: true,
        isValidJson: true,
        issues: [],
        suggestions: [],
      },
      {
        fileName: '.vscode/extensions.json',
        exists: false,
        isValidJson: false,
        issues: [],
        suggestions: ['Create .vscode/extensions.json'],
      },
    ],
    extensions: {
      recommended: ['dbaeumer.vscode-eslint'],
      missing: ['dbaeumer.vscode-eslint'],
      installed: [],
    },
    overallScore: 85,
    summary: 'Mostly ready with minor extension gap.',
  };

  const markdown = diagnostics.formatReportMarkdown(mockReport);
  assert.ok(markdown.includes('85 / 100'), 'Markdown must include the score');
  assert.ok(markdown.includes('Node.js'), 'Markdown must include toolchain name');
  assert.ok(markdown.includes('.vscode/settings.json'), 'Markdown must include vscode config file');
  assert.ok(markdown.includes('dbaeumer.vscode-eslint'), 'Markdown must include missing extension');

  console.log('✅ Environment tests passed.');
}
