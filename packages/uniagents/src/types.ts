export type WorkerType = 'union' | 'design' | 'verification';

export type TaskStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';

export interface AgentTaskRequest {
  worker: WorkerType;
  objective: string;
  contextPointers?: string[];
  parameters?: Record<string, unknown>;
  timeoutMs?: number;
  blocking?: boolean;
}

export interface AgentTaskResult {
  taskId: string;
  taskPointer: string;
  worker: WorkerType;
  status: TaskStatus;
  outputPointers: string[];
  summary: string;
  durationMs: number;
  error?: string;
}

export interface AgentTaskRecord {
  id: string;
  pointer: string;
  request: AgentTaskRequest;
  status: TaskStatus;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  outputPointers: string[];
  summary: string;
  error?: string;
  progressPercent?: number;
}
