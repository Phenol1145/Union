import { AgentTaskRecord, AgentTaskRequest, TaskStatus } from './types.js';

export class AgentTaskManager {
  private tasks = new Map<string, AgentTaskRecord>();
  private statusListeners: Array<(task: AgentTaskRecord) => void> = [];

  public createTask(request: AgentTaskRequest): AgentTaskRecord {
    const id = `task_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const pointer = `unisess://agent_task/${id}`;

    const record: AgentTaskRecord = {
      id,
      pointer,
      request,
      status: 'PENDING',
      createdAt: Date.now(),
      outputPointers: [],
      summary: '',
      progressPercent: 0
    };

    this.tasks.set(id, record);
    this.notifyStatus(record);
    return record;
  }

  public updateStatus(
    id: string,
    status: TaskStatus,
    patch?: { summary?: string; error?: string; outputPointers?: string[]; progressPercent?: number }
  ): AgentTaskRecord | undefined {
    const record = this.tasks.get(id);
    if (!record) return undefined;

    record.status = status;
    if (status === 'RUNNING' && !record.startedAt) {
      record.startedAt = Date.now();
    }
    if ((status === 'COMPLETED' || status === 'FAILED' || status === 'CANCELLED') && !record.endedAt) {
      record.endedAt = Date.now();
    }

    if (patch?.summary !== undefined) record.summary = patch.summary;
    if (patch?.error !== undefined) record.error = patch.error;
    if (patch?.outputPointers !== undefined) record.outputPointers = patch.outputPointers;
    if (patch?.progressPercent !== undefined) record.progressPercent = patch.progressPercent;

    this.notifyStatus(record);
    return record;
  }

  public getTask(id: string): AgentTaskRecord | undefined {
    return this.tasks.get(id);
  }

  public listTasks(): AgentTaskRecord[] {
    return Array.from(this.tasks.values());
  }

  public onStatusChange(listener: (task: AgentTaskRecord) => void): void {
    this.statusListeners.push(listener);
  }

  private notifyStatus(task: AgentTaskRecord) {
    for (const listener of this.statusListeners) {
      try {
        listener(task);
      } catch (err) {
        console.error('[AgentTaskManager] status listener error:', err);
      }
    }
  }
}
