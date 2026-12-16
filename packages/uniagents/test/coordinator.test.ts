import { describe, it } from 'node:test';
import assert from 'node:assert';
import { AgentCoordinator } from '../src/coordinator.js';

describe('AgentCoordinator Dispatch Tests', () => {
  it('dispatches blocking task to union agent synchronously', async () => {
    const coordinator = new AgentCoordinator();
    const task = await coordinator.dispatch({
      worker: 'union',
      objective: 'Implement feature X',
      blocking: true
    });

    assert.strictEqual(task.status, 'COMPLETED');
    assert.ok(task.summary.includes('UnionAgent'));
    assert.strictEqual(task.request.worker, 'union');
  });

  it('dispatches non-blocking task asynchronously and returns running task', async () => {
    const coordinator = new AgentCoordinator();
    const task = await coordinator.dispatch({
      worker: 'design',
      objective: 'Paper survey',
      blocking: false
    });

    assert.ok(task.pointer.startsWith('unisess://agent_task/'));
    // Wait brief microtask for async completion
    await new Promise((r) => setTimeout(r, 50));
    const status = coordinator.getTaskStatus(task.pointer);
    assert.strictEqual(status?.status, 'COMPLETED');
    assert.ok(status?.outputPointers.length > 0);
  });

  it('handles verification worker correctly', async () => {
    const coordinator = new AgentCoordinator();
    const task = await coordinator.dispatch({
      worker: 'verification',
      objective: 'Run test suites',
      blocking: true
    });

    assert.strictEqual(task.status, 'COMPLETED');
    assert.ok(task.summary.includes('VerificationWorker'));
  });
});
