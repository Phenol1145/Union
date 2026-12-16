// Lightweight mock of the 'vscode' API for running unit tests in standalone Node

const mockDisposables = {
  dispose: () => {},
};

const mockVscode = {
  ConfigurationTarget: {
    Global: 1,
    Workspace: 2,
    WorkspaceFolder: 3,
  },
  StatusBarAlignment: {
    Left: 1,
    Right: 2,
  },
  ViewColumn: {
    Active: -1,
    Beside: -2,
    One: 1,
    Two: 2,
    Three: 3,
  },
  ProgressLocation: {
    SourceControl: 1,
    Window: 10,
    Notification: 15,
  },
  MarkdownString: class {
    public value: string = '';
    public isTrusted: boolean = false;
    appendMarkdown(val: string) {
      this.value += val;
      return this;
    }
  },
  Disposable: {
    from: (...disposables: { dispose: () => void }[]) => ({
      dispose: () => {
        for (const d of disposables) d.dispose();
      },
    }),
  },
  workspace: {
    workspaceFolders: [
      {
        uri: { fsPath: process.cwd() },
        name: 'test-workspace',
        index: 0,
      },
    ],
    getConfiguration: (section?: string) => ({
      get: <T>(key: string, defaultValue?: T): T => defaultValue as T,
      update: async () => {},
      has: () => true,
      inspect: () => undefined,
    }),
    getWorkspaceFolder: () => ({
      uri: { fsPath: process.cwd() },
      name: 'test-workspace',
      index: 0,
    }),
    onDidSaveTextDocument: () => mockDisposables,
    openTextDocument: async (options: { content?: string; language?: string }) => ({
      getText: () => options.content ?? '',
      languageId: options.language ?? 'plaintext',
    }),
  },
  window: {
    activeTextEditor: undefined,
    visibleTextEditors: [],
    activeTerminal: undefined,
    createStatusBarItem: () => ({
      text: '',
      tooltip: '',
      command: '',
      show: () => {},
      hide: () => {},
      dispose: () => {},
    }),
    showQuickPick: async <T>(items: T[]) => items[0],
    showInformationMessage: async () => {},
    showErrorMessage: async () => {},
    withProgress: async (_options: unknown, task: () => Promise<unknown>) => task(),
    showTextDocument: async () => {},
    onDidChangeActiveTextEditor: () => mockDisposables,
    onDidChangeTextEditorSelection: () => mockDisposables,
    onDidChangeVisibleTextEditors: () => mockDisposables,
    onDidOpenTerminal: () => mockDisposables,
    onDidCloseTerminal: () => mockDisposables,
  },
  debug: {
    activeDebugSession: undefined,
    onDidStartDebugSession: () => mockDisposables,
    onDidTerminateDebugSession: () => mockDisposables,
  },
  commands: {
    registerCommand: () => mockDisposables,
    executeCommand: async (cmd: string, ...args: unknown[]) => {
      return `Executed mock ${cmd} with ${JSON.stringify(args)}`;
    },
  },
  extensions: {
    getExtension: (id: string) => undefined,
    all: [],
  },
  env: {
    clipboard: {
      writeText: async () => {},
      readText: async () => '',
    },
  },
};

// Inject into Node require cache
const Module = require('module');
const originalRequire = Module.prototype.require;

Module.prototype.require = function (pathStr: string) {
  if (pathStr === 'vscode') {
    return mockVscode;
  }
  if (pathStr === '@uni/uniengine') {
    return require('../../../packages/uniengine/dist/index.js');
  }
  return originalRequire.apply(this, arguments);
};

export { mockVscode };
