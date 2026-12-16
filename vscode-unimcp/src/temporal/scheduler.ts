import { ScheduledTask } from './types';

export class UniMcpScheduler {
  private tasks = new Map<string, ScheduledTask>();
  private timers = new Map<string, NodeJS.Timeout>();
  private onTaskDueListeners: Array<(task: ScheduledTask) => void> = [];

  public scheduleOnce(delay: string | number, prompt: string, targetPointer?: string): ScheduledTask {
    const id = `sched_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const delayMs = typeof delay === 'number' ? delay : this.parseDuration(delay);
    const now = Date.now();
    const dueAt = now + delayMs;

    const task: ScheduledTask = {
      id,
      type: 'delay',
      delayMs,
      targetPointer,
      prompt,
      createdAt: now,
      dueAt,
      isExecuted: false,
      isCancelled: false
    };

    const timer = setTimeout(() => {
      if (!task.isCancelled) {
        task.isExecuted = true;
        this.emitTaskDue(task);
      }
      this.timers.delete(id);
    }, delayMs);

    this.tasks.set(id, task);
    this.timers.set(id, timer);
    return task;
  }

  public cancel(id: string): boolean {
    const task = this.tasks.get(id);
    if (!task) return false;

    task.isCancelled = true;
    const timer = this.timers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(id);
    }
    return true;
  }

  public listTasks(): ScheduledTask[] {
    return Array.from(this.tasks.values());
  }

  public onTaskDue(listener: (task: ScheduledTask) => void): void {
    this.onTaskDueListeners.push(listener);
  }

  private emitTaskDue(task: ScheduledTask) {
    for (const listener of this.onTaskDueListeners) {
      try {
        listener(task);
      } catch (e) {
        console.error('[Scheduler] listener error:', e);
      }
    }
  }

  public parseDuration(str: string): number {
    const s = str.trim().toLowerCase();
    if (/^\d+$/.test(s)) return parseInt(s, 10) * 1000;
    const match = s.match(/^(\d+)(s|m|h|d)$/);
    if (!match) return 30000; // 默认 30s
    const val = parseInt(match[1], 10);
    const unit = match[2];
    if (unit === 's') return val * 1000;
    if (unit === 'm') return val * 60 * 1000;
    if (unit === 'h') return val * 3600 * 1000;
    if (unit === 'd') return val * 86400 * 1000;
    return 30000;
  }

  public dispose(): void {
    for (const [, timer] of this.timers) {
      clearTimeout(timer);
    }
    this.timers.clear();
    this.tasks.clear();
  }
}
