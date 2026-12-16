export interface ToolchainStatus {
  name: string;
  command: string;
  installed: boolean;
  version?: string;
  path?: string;
  requiredForWorkspace: boolean;
  recommendations: string[];
}

export interface VsCodeConfigFileStatus {
  fileName: string;
  exists: boolean;
  isValidJson: boolean;
  parsedContent?: Record<string, unknown>;
  issues: string[];
  suggestions: string[];
}

export interface EnvironmentDiagnosisReport {
  timestamp: number;
  workspacePath: string;
  workspaceName: string;
  detectedLanguages: string[];
  toolchains: ToolchainStatus[];
  vscodeConfigs: VsCodeConfigFileStatus[];
  extensions: {
    recommended: string[];
    missing: string[];
    installed: string[];
  };
  overallScore: number;
  summary: string;
}

export interface SettingsUpdateItem {
  key: string;
  value: unknown;
  target?: 'Global' | 'Workspace' | 'WorkspaceFolder';
}

export interface ConfigPreset {
  id: string;
  label: string;
  description: string;
  settings: Record<string, unknown>;
  recommendedExtensions?: string[];
}
