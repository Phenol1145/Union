export type CompanionEventType =
  | 'document_activated'
  | 'document_changed'
  | 'selection_changed'
  | 'visible_editors_changed'
  | 'terminal_opened'
  | 'terminal_closed'
  | 'terminal_command_ended'
  | 'debug_started'
  | 'debug_terminated'
  | 'git_changed'
  | 'command_executed';

export interface CompanionEvent {
  id: string;
  type: CompanionEventType;
  timestamp: number;
  description: string;
  details?: Record<string, unknown>;
}

export interface PositionPoint {
  line: number;
  character: number;
}

export interface RangeBox {
  start: PositionPoint;
  end: PositionPoint;
}

export interface ActiveDocumentInfo {
  uri: string;
  fileName: string;
  relativePath: string;
  languageId: string;
  isDirty: boolean;
  lineCount: number;
  cursorPosition: PositionPoint;
  selectionText?: string;
  selectionRange?: RangeBox;
  visibleRange?: {
    startLine: number;
    endLine: number;
  };
}

export interface EditorLayoutInfo {
  visibleDocuments: string[];
  activeViewColumn?: number;
  editorCount: number;
}

export interface TerminalInfo {
  name: string;
  processId?: number;
  exitCode?: number;
  lastCommand?: string;
}

export interface DebugInfo {
  isDebugging: boolean;
  sessionName?: string;
  sessionType?: string;
}

export interface GitStatusInfo {
  branch?: string;
  modifiedFiles: string[];
  stagedFiles: string[];
  untrackedFiles: string[];
  isClean: boolean;
}

export interface CompanionSnapshot {
  timestamp: number;
  workspaceName: string;
  workspacePath: string;
  activeDocument?: ActiveDocumentInfo;
  layout: EditorLayoutInfo;
  debug: DebugInfo;
  git: GitStatusInfo;
  activeTerminal?: TerminalInfo;
  recentEvents: CompanionEvent[];
}

export interface CompanionAssistance {
  title: string;
  description: string;
  command?: string;
  args?: unknown[];
}
