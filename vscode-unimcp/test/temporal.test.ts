import { describe, it, expect } from 'vitest';
import { UniMcpScheduler } from '../src/temporal/scheduler';
import { SystemReminder } from '../src/temporal/systemReminder';

describe('UniMCP Temporal Scheduler & SystemReminder Tests', () => {
  it('parses duration strings accurately', () => {
    const s = new UniMcpScheduler();
    expect(s.parseDuration('10s')).toBe(10000);
    expect(s.parseDuration('2m')).toBe(120000);
    expect(s.parseDuration('1h')).toBe(3600000);
    expect(s.parseDuration('15')).toBe(15000);
    s.dispose();
  });

  it('schedules a delay task and fires callback', async () => {
    const s = new UniMcpScheduler();
    let fired = false;
    let firedTask: any = null;

    s.onTaskDue((t) => {
      fired = true;
      firedTask = t;
    });

    const task = s.scheduleOnce(50, 'Wake up and check build', 'unisess://job/job_123');
    expect(task.isExecuted).toBe(false);

    await new Promise((r) => setTimeout(r, 80));
    expect(fired).toBe(true);
    expect(firedTask?.id).toBe(task.id);
    expect(firedTask?.targetPointer).toBe('unisess://job/job_123');
    s.dispose();
  });

  it('cancels pending task successfully', async () => {
    const s = new UniMcpScheduler();
    let fired = false;

    s.onTaskDue(() => { fired = true; });
    const task = s.scheduleOnce(50, 'Should not fire');
    const ok = s.cancel(task.id);
    expect(ok).toBe(true);

    await new Promise((r) => setTimeout(r, 80));
    expect(fired).toBe(false);
    s.dispose();
  });

  it('formats SystemReminder cleanly', () => {
    const text = SystemReminder.formatReminder({
      activeSessionPointers: ['unisess://repl/sess_1'],
      backgroundJobs: [{ id: 'job_1', pointer: 'unisess://job/job_1', isAlive: true }],
      availableLibraries: [{
        name: 'crawler',
        tier: 'tier2_network',
        signatures: ['fetch_paper(id: str) -> dict']
      }],
      reminderText: 'Task job_1 completed'
    });

    expect(text).toContain('[INFO] UniMCP System Reminder');
    expect(text).toContain('unisess://repl/sess_1');
    expect(text).toContain('unisess://job/job_1 [RUNNING]');
    expect(text).toContain('[TIER2_NETWORK] crawler');
  });
});
