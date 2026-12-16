import { AgentTaskRequest, AgentTaskResult } from '../types.js';

export interface BaseWorker {
  name: string;
  type: string;
  execute(task: { id: string; request: AgentTaskRequest }): Promise<{ summary: string; outputPointers: string[]; ok: boolean; error?: string }>;
}
