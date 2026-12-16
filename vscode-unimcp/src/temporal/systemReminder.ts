import { ReminderPayload } from './types';

export class SystemReminder {
  public static formatReminder(payload: ReminderPayload): string {
    const lines: string[] = [
      '==================================================',
      '[INFO] UniMCP System Reminder (Active State & Tool Libs)',
      '=================================================='
    ];

    if (payload.reminderText) {
      lines.push(`Trigger: ${payload.reminderText}`);
      lines.push('--------------------------------------------------');
    }

    if (payload.activeSessionPointers.length > 0) {
      lines.push(`Active Stateful REPL Kernels:`);
      for (const p of payload.activeSessionPointers) {
        lines.push(`  - ${p}`);
      }
    } else {
      lines.push(`Active Stateful REPL Kernels: None`);
    }

    if (payload.backgroundJobs.length > 0) {
      lines.push(`Background Asynchronous Jobs:`);
      for (const j of payload.backgroundJobs) {
        const status = j.isAlive ? 'RUNNING' : `EXITED (code: ${j.exitCode ?? 0})`;
        lines.push(`  - ${j.pointer} [${status}]`);
      }
    }

    if (payload.availableLibraries.length > 0) {
      lines.push(`Available Self-Evolved Tool Libraries:`);
      for (const lib of payload.availableLibraries) {
        lines.push(`  - [${lib.tier.toUpperCase()}] ${lib.name}:`);
        for (const sig of lib.signatures) {
          lines.push(`      - ${sig}`);
        }
      }
    }

    lines.push('==================================================');
    return lines.join('\n');
  }
}
