import { BaseWorker } from './base.js';
import { AgentTaskRequest } from '../types.js';

export class DesignWorker implements BaseWorker {
  name = 'DesignWorker';
  type = 'design';

  async execute(task: { id: string; request: AgentTaskRequest }) {
    // 模拟文档生成、Word/Sheet/PPT 报告制作
    return {
      ok: true,
      summary: `[DesignWorker] Generated presentation and doc for: ${task.request.objective}`,
      outputPointers: [...(task.request.contextPointers || []), `unidoc://doc/report_${task.id}.udoc`]
    };
  }
}
