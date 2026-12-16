import { BaseWorker } from './base.js';
import { AgentTaskRequest, WorkerType } from '../types.js';

export class UnionAgent implements BaseWorker {
  name = 'UnionAgent';
  type: WorkerType = 'union';

  async execute(task: { id: string; request: AgentTaskRequest }) {
    return {
      ok: true,
      summary: `[UnionAgent] Completed objective: ${task.request.objective}`,
      outputPointers: [
        ...(task.request.contextPointers || []),
        `unidoc://generated_${task.id}.md`
      ],
    };
  }
}
