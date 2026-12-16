import * as vscode from 'vscode';
import { CompanionObserver } from './observer';
import { CompanionEventBus } from './eventBus';
import {
  CompanionSnapshot,
  CompanionEvent,
  CompanionAssistance,
} from './types';

export class CompanionContextManager {
  private observer: CompanionObserver;
  private eventBus: CompanionEventBus;

  constructor(observer: CompanionObserver, eventBus: CompanionEventBus) {
    this.observer = observer;
    this.eventBus = eventBus;
  }

  public async getSnapshot(): Promise<CompanionSnapshot> {
    const folders = vscode.workspace.workspaceFolders;
    const wsName = folders && folders.length > 0 ? folders[0].name : 'No Workspace';
    const wsPath = folders && folders.length > 0 ? folders[0].uri.fsPath : '';

    const activeDoc = this.observer.getActiveDocumentInfo();
    const layout = this.observer.getLayoutInfo();
    const debug = this.observer.getDebugInfo();
    const git = await this.observer.getGitStatus();
    const activeTerminal = this.observer.getActiveTerminalInfo();
    const recentEvents = this.eventBus.getRecentEvents();

    return {
      timestamp: Date.now(),
      workspaceName: wsName,
      workspacePath: wsPath,
      activeDocument: activeDoc,
      layout,
      debug,
      git,
      activeTerminal,
      recentEvents,
    };
  }

  public getRecentEvents(limit?: number): CompanionEvent[] {
    return this.eventBus.getRecentEvents(limit);
  }

  public async formatContextMarkdown(): Promise<string> {
    const snapshot = await this.getSnapshot();
    const lines: string[] = [];

    lines.push(`# UniMCP Companion Context Snapshot`);
    lines.push(`- **Time**: ${new Date(snapshot.timestamp).toLocaleTimeString()}`);
    lines.push(`- **Workspace**: ${snapshot.workspaceName} (\`${snapshot.workspacePath || 'None'}\`)`);
    lines.push('');

    // Active document
    lines.push(`## Active Editor`);
    if (snapshot.activeDocument) {
      const doc = snapshot.activeDocument;
      lines.push(`- **File**: \`${doc.relativePath}\` (${doc.languageId})`);
      lines.push(`- **Status**: ${doc.isDirty ? '[WARN] Unsaved (Dirty)' : '[OK] Saved'}, Lines: ${doc.lineCount}`);
      lines.push(`- **Cursor**: Line ${doc.cursorPosition.line}, Column ${doc.cursorPosition.character}`);
      if (doc.selectionText) {
        lines.push(`- **Selection** (${doc.selectionText.length} chars):`);
        lines.push('```' + doc.languageId);
        lines.push(doc.selectionText);
        lines.push('```');
      }
    } else {
      lines.push(`_No active editor focused._`);
    }
    lines.push('');

    // Layout
    lines.push(`## Windows & Layout`);
    lines.push(`- **Open Documents (${snapshot.layout.editorCount})**: ${snapshot.layout.visibleDocuments.join(', ') || 'None'}`);
    lines.push(`- **Active View Column**: ${snapshot.layout.activeViewColumn ?? 'Default'}`);
    lines.push('');

    // Git
    lines.push(`## Git State`);
    lines.push(`- **Branch**: \`${snapshot.git.branch ?? 'N/A'}\``);
    lines.push(`- **Status**: ${snapshot.git.isClean ? 'Clean' : 'Modified'}`);
    if (snapshot.git.modifiedFiles.length > 0) {
      lines.push(`  - Modified (${snapshot.git.modifiedFiles.length}): ${snapshot.git.modifiedFiles.slice(0, 5).join(', ')}${snapshot.git.modifiedFiles.length > 5 ? '...' : ''}`);
    }
    if (snapshot.git.stagedFiles.length > 0) {
      lines.push(`  - Staged (${snapshot.git.stagedFiles.length}): ${snapshot.git.stagedFiles.slice(0, 5).join(', ')}${snapshot.git.stagedFiles.length > 5 ? '...' : ''}`);
    }
    if (snapshot.git.untrackedFiles.length > 0) {
      lines.push(`  - Untracked (${snapshot.git.untrackedFiles.length}): ${snapshot.git.untrackedFiles.slice(0, 5).join(', ')}${snapshot.git.untrackedFiles.length > 5 ? '...' : ''}`);
    }
    lines.push('');

    // Debug & Terminal
    lines.push(`## Runtime & Debug`);
    lines.push(`- **Debugging**: ${snapshot.debug.isDebugging ? `Active (${snapshot.debug.sessionName} / ${snapshot.debug.sessionType})` : 'Idle'}`);
    lines.push(`- **Active Terminal**: ${snapshot.activeTerminal ? snapshot.activeTerminal.name : 'None'}`);
    lines.push('');

    // Recent events
    lines.push(`## Recent Companion Events (${snapshot.recentEvents.length})`);
    if (snapshot.recentEvents.length === 0) {
      lines.push(`_No recent events recorded._`);
    } else {
      const displayEvents = snapshot.recentEvents.slice(-10).reverse();
      for (const ev of displayEvents) {
        const timeStr = new Date(ev.timestamp).toLocaleTimeString();
        lines.push(`- \`[${timeStr}]\` **[${ev.type}]** ${ev.description}`);
      }
    }

    return lines.join('\n');
  }

  public async getAssistanceSuggestions(): Promise<CompanionAssistance[]> {
    const snapshot = await this.getSnapshot();
    const suggestions: CompanionAssistance[] = [];

    if (snapshot.activeDocument) {
      if (snapshot.activeDocument.isDirty) {
        suggestions.push({
          title: 'Save Active Document',
          description: `Save ${snapshot.activeDocument.fileName} to disk.`,
          command: 'workbench.action.files.save',
        });
      }
      suggestions.push({
        title: 'Format Document',
        description: `Format code in ${snapshot.activeDocument.fileName}.`,
        command: 'editor.action.formatDocument',
      });
    }

    if (!snapshot.git.isClean) {
      suggestions.push({
        title: 'View Git Working Tree Changes',
        description: `${snapshot.git.modifiedFiles.length + snapshot.git.stagedFiles.length} files modified. Open Source Control view.`,
        command: 'workbench.view.scm',
      });
    }

    suggestions.push({
      title: 'Diagnose Environment & Toolchains',
      description: 'Run full diagnostics on compiler, runtimes, package managers and .vscode configuration.',
      command: 'unimcp.diagnoseEnvironment',
    });

    suggestions.push({
      title: 'Tune Settings & Apply Presets',
      description: 'Optimize editor settings, formatters, and linting rules.',
      command: 'unimcp.tuneSettings',
    });

    return suggestions;
  }
}
