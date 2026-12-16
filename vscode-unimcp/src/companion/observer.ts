import * as vscode from 'vscode';
import * as path from 'path';
import * as cp from 'child_process';
import { CompanionEventBus } from './eventBus';
import {
  ActiveDocumentInfo,
  EditorLayoutInfo,
  DebugInfo,
  GitStatusInfo,
  TerminalInfo,
} from './types';

export class CompanionObserver implements vscode.Disposable {
  private disposables: vscode.Disposable[] = [];
  private eventBus: CompanionEventBus;
  private currentDebugSession: vscode.DebugSession | undefined;
  private cachedGitStatus: GitStatusInfo = {
    modifiedFiles: [],
    stagedFiles: [],
    untrackedFiles: [],
    isClean: true,
  };
  private lastGitCheckTime: number = 0;

  constructor(eventBus: CompanionEventBus) {
    this.eventBus = eventBus;
    this.registerListeners();
    this.refreshGitStatus();
  }

  private registerListeners(): void {
    // 1. Active Text Editor
    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (editor) {
          const fileName = path.basename(editor.document.fileName);
          this.eventBus.emit(
            'document_activated',
            `Switched active editor to ${fileName}`,
            {
              uri: editor.document.uri.toString(),
              languageId: editor.document.languageId,
              lineCount: editor.document.lineCount,
            }
          );
        }
      })
    );

    // 2. Selection changes (debounced by 300ms)
    this.disposables.push(
      vscode.window.onDidChangeTextEditorSelection((e) => {
        const docName = path.basename(e.textEditor.document.fileName);
        const pos = e.selections[0]?.active;
        const line = pos ? pos.line + 1 : 1;
        const col = pos ? pos.character + 1 : 1;
        const textSlice = e.selections[0] ? e.textEditor.document.getText(e.selections[0]) : '';
        const snippet = textSlice.length > 50 ? `${textSlice.slice(0, 47)}...` : textSlice;

        this.eventBus.emitDebounced(
          'selection_change',
          300,
          'selection_changed',
          `Cursor at ${docName}:${line}:${col}${snippet ? ` ("${snippet}")` : ''}`,
          {
            file: docName,
            line,
            character: col,
            hasSelection: !e.selections[0]?.isEmpty,
            selectionLength: textSlice.length,
          }
        );
      })
    );

    // 3. Visible Editors (layout / split windows)
    this.disposables.push(
      vscode.window.onDidChangeVisibleTextEditors((editors) => {
        const fileNames = editors.map((ed) => path.basename(ed.document.fileName));
        this.eventBus.emit(
          'visible_editors_changed',
          `Visible editors updated: [${fileNames.join(', ')}]`,
          {
            count: editors.length,
            files: fileNames,
          }
        );
      })
    );

    // 4. Document Saved
    this.disposables.push(
      vscode.workspace.onDidSaveTextDocument((doc) => {
        const fileName = path.basename(doc.fileName);
        this.eventBus.emit(
          'document_changed',
          `Saved ${fileName}`,
          {
            uri: doc.uri.toString(),
            languageId: doc.languageId,
            lineCount: doc.lineCount,
          }
        );
        this.refreshGitStatus();
      })
    );

    // 5. Terminals
    this.disposables.push(
      vscode.window.onDidOpenTerminal((term) => {
        this.eventBus.emit('terminal_opened', `Terminal opened: ${term.name}`, {
          name: term.name,
        });
      })
    );

    this.disposables.push(
      vscode.window.onDidCloseTerminal((term) => {
        this.eventBus.emit('terminal_closed', `Terminal closed: ${term.name}`, {
          name: term.name,
        });
      })
    );

    // Terminal Shell Execution if supported in current VSCode version
    const win = vscode.window as unknown as {
      onDidEndTerminalShellExecution?: (cb: (e: { terminal: vscode.Terminal; exitCode?: number }) => void) => vscode.Disposable;
    };
    if (typeof win.onDidEndTerminalShellExecution === 'function') {
      try {
        this.disposables.push(
          win.onDidEndTerminalShellExecution((e) => {
            this.eventBus.emit(
              'terminal_command_ended',
              `Terminal command finished on "${e.terminal.name}" with exit code ${e.exitCode ?? 0}`,
              {
                terminal: e.terminal.name,
                exitCode: e.exitCode,
              }
            );
          })
        );
      } catch {
        // Optional API
      }
    }

    // 6. Debug Sessions
    this.disposables.push(
      vscode.debug.onDidStartDebugSession((session) => {
        this.currentDebugSession = session;
        this.eventBus.emit(
          'debug_started',
          `Started debug session: ${session.name} (${session.type})`,
          {
            name: session.name,
            type: session.type,
          }
        );
      })
    );

    this.disposables.push(
      vscode.debug.onDidTerminateDebugSession((session) => {
        if (this.currentDebugSession?.id === session.id) {
          this.currentDebugSession = undefined;
        }
        this.eventBus.emit(
          'debug_terminated',
          `Terminated debug session: ${session.name}`,
          {
            name: session.name,
          }
        );
      })
    );

    // 7. Git integration via vscode.git extension if available
    try {
      const gitExtension = vscode.extensions.getExtension('vscode.git');
      if (gitExtension) {
        Promise.resolve(gitExtension.activate()).then((api) => {
          const git = api?.getAPI?.(1);
          if (git?.repositories?.length) {
            for (const repo of git.repositories) {
              if (repo.state?.onDidChange) {
                this.disposables.push(
                  repo.state.onDidChange(() => {
                    this.refreshGitStatus();
                  })
                );
              }
            }
          }
        }).catch(() => {
          // Ignore git extension activation failure, fallback to CLI
        });
      }
    } catch {
      // Fallback
    }
  }

  public getActiveDocumentInfo(): ActiveDocumentInfo | undefined {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      return undefined;
    }

    const doc = editor.document;
    const wsFolder = vscode.workspace.getWorkspaceFolder(doc.uri);
    const relativePath = wsFolder
      ? path.relative(wsFolder.uri.fsPath, doc.uri.fsPath)
      : path.basename(doc.fileName);

    const selection = editor.selection;
    const selectionText = editor.document.getText(selection);
    const visibleRanges = editor.visibleRanges;

    return {
      uri: doc.uri.toString(),
      fileName: path.basename(doc.fileName),
      relativePath,
      languageId: doc.languageId,
      isDirty: doc.isDirty,
      lineCount: doc.lineCount,
      cursorPosition: {
        line: selection.active.line + 1,
        character: selection.active.character + 1,
      },
      selectionText: selectionText.length > 0 ? selectionText : undefined,
      selectionRange: {
        start: { line: selection.start.line + 1, character: selection.start.character + 1 },
        end: { line: selection.end.line + 1, character: selection.end.character + 1 },
      },
      visibleRange: visibleRanges.length > 0 ? {
        startLine: visibleRanges[0].start.line + 1,
        endLine: visibleRanges[0].end.line + 1,
      } : undefined,
    };
  }

  public getLayoutInfo(): EditorLayoutInfo {
    const visible = vscode.window.visibleTextEditors;
    return {
      visibleDocuments: visible.map((ed) => path.basename(ed.document.fileName)),
      activeViewColumn: vscode.window.activeTextEditor?.viewColumn,
      editorCount: visible.length,
    };
  }

  public getDebugInfo(): DebugInfo {
    return {
      isDebugging: !!this.currentDebugSession,
      sessionName: this.currentDebugSession?.name,
      sessionType: this.currentDebugSession?.type,
    };
  }

  public getActiveTerminalInfo(): TerminalInfo | undefined {
    const term = vscode.window.activeTerminal;
    if (!term) {
      return undefined;
    }
    return {
      name: term.name,
      processId: undefined,
    };
  }

  public async getGitStatus(): Promise<GitStatusInfo> {
    const now = Date.now();
    // Cache for 3 seconds to avoid spamming child processes
    if (now - this.lastGitCheckTime < 3000) {
      return this.cachedGitStatus;
    }
    await this.refreshGitStatus();
    return this.cachedGitStatus;
  }

  public async refreshGitStatus(): Promise<void> {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      return;
    }
    const rootPath = folders[0].uri.fsPath;

    return new Promise((resolve) => {
      cp.exec('git status --porcelain=v1 -b', { cwd: rootPath, timeout: 2000 }, (err, stdout) => {
        if (err || !stdout) {
          this.cachedGitStatus = {
            branch: undefined,
            modifiedFiles: [],
            stagedFiles: [],
            untrackedFiles: [],
            isClean: true,
          };
          this.lastGitCheckTime = Date.now();
          resolve();
          return;
        }

        const lines = stdout.split('\n').filter((l) => l.trim().length > 0);
        let branch = 'unknown';
        const modified: string[] = [];
        const staged: string[] = [];
        const untracked: string[] = [];

        for (const line of lines) {
          if (line.startsWith('## ')) {
            const branchMatch = line.slice(3).split('...')[0].trim();
            branch = branchMatch;
            continue;
          }

          const indexStatus = line[0];
          const worktreeStatus = line[1];
          const file = line.slice(3).trim();

          if (indexStatus === '?' && worktreeStatus === '?') {
            untracked.push(file);
          } else {
            if (['M', 'A', 'D', 'R', 'C'].includes(indexStatus)) {
              staged.push(file);
            }
            if (['M', 'D', 'T'].includes(worktreeStatus)) {
              modified.push(file);
            }
          }
        }

        const isClean = modified.length === 0 && staged.length === 0 && untracked.length === 0;

        const previousClean = this.cachedGitStatus.isClean;
        this.cachedGitStatus = {
          branch,
          modifiedFiles: modified,
          stagedFiles: staged,
          untrackedFiles: untracked,
          isClean,
        };
        this.lastGitCheckTime = Date.now();

        if (previousClean !== isClean) {
          this.eventBus.emit(
            'git_changed',
            `Git state changed: ${branch} (${isClean ? 'Clean' : `${modified.length} modified, ${staged.length} staged`})`,
            {
              branch,
              modifiedCount: modified.length,
              stagedCount: staged.length,
              untrackedCount: untracked.length,
            }
          );
        }

        resolve();
      });
    });
  }

  public dispose(): void {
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
