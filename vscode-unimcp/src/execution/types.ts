export type ExecutionLanguage = 'bash' | 'typescript' | 'python';

export type ExecutionArchetype = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export interface ExecutionOptions {
  language: ExecutionLanguage;
  code: string;
  stateful: boolean;
  batch: boolean;
  blocking: boolean;
  sessionId?: string;
  timeoutMs?: number;
  workdir?: string;
  env?: Record<string, string>;
}

export interface ExecutionResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode?: number;
  sessionPointer?: string;
  durationMs: number;
  isAsyncRunning?: boolean;
  archetype: ExecutionArchetype;
}

export interface SessionHistoryEntry {
  code: string;
  stdout: string;
  stderr: string;
  timestamp: number;
}

export interface SessionState {
  id: string;
  language: ExecutionLanguage;
  createdAt: number;
  lastActiveAt: number;
  pid?: number;
  isAlive: boolean;
  history: SessionHistoryEntry[];
}
