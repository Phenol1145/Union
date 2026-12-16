export interface ScheduledTask {
  id: string;
  type: 'delay' | 'cron';
  delayMs?: number;
  cronExpr?: string;
  targetPointer?: string;
  prompt: string;
  createdAt: number;
  dueAt: number;
  isExecuted: boolean;
  isCancelled: boolean;
}

export interface ReminderPayload {
  activeSessionPointers: string[];
  backgroundJobs: Array<{ id: string; pointer: string; isAlive: boolean; exitCode?: number }>;
  availableLibraries: Array<{ name: string; tier: string; signatures: string[] }>;
  reminderText?: string;
}
