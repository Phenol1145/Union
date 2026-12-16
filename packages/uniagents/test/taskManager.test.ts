import { describe, it } from 'node:test';
import assert from 'node:assert';
import { AgentTaskManager } from '../src/taskManager.js';

describe('AgentTaskManager Lifecycle Tests', () => {
  it('creates task with unisess pointer and pending status', () => {
    const tm = new AgentTaskManager();
    const task = tm.createTask({
      worker: 'union',
      objective: 'Refactor module'
    });

    assert.ok(task.id.startsWith('task_'));
    assert.strictEqual(task.pointer, `unisess://agent_task/${task.id}`);
    assert.strictEqual(task.status, 'PENDING');
    assert.strictEqual(task.request.worker, 'union');
  });

  it('updates task status through running to completed', () => {
    const tm = new AgentTaskManager();
    const task = tm.createTask({
      worker: 'design',
      objective: 'Search literature'
    });

    tm.updateStatus(task.id, 'RUNNING', { progressPercent: 30 });
    const running = tm.getTask(task.id);
    assert.strictEqual(running?.status, 'RUNNING');
    assert.ok(running?.startedAt);

    tm.updateStatus(task.id, 'COMPLETED', {
      summary: 'Found 3 papers',
      outputPointers: ['unidataset://literature/p1', 'unidataset://literature/p2']
    });

    const completed = tm.getTask(task.id);
    assert.strictEqual(completed?.status, 'COMPLETED');
    assert.ok(completed?.endedAt);
    assert.strictEqual(completed?.outputPointers.length, 2);
    assert.strictEqual(completed?.summary, 'Found 3 papers');
  });
});
