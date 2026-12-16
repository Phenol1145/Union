import { describe, it, expect, afterAll } from 'vitest';
import { MatrixRunner } from '../src/execution/matrixRunner';

describe('UniMCP 8-Archetype Execution Matrix Tests', () => {
  const runner = new MatrixRunner();

  afterAll(() => {
    runner.dispose();
  });

  it('Type 1: Stateless Single Synchronous (echo)', async () => {
    const res = await runner.execute({
      language: 'bash',
      code: 'echo "hello type 1"',
      stateful: false,
      batch: false,
      blocking: true
    });

    expect(res.archetype).toBe(1);
    expect(res.ok).toBe(true);
    expect(res.stdout).toBe('hello type 1');
  });

  it('Type 3: Stateless Batch Synchronous (multi-line node script)', async () => {
    const res = await runner.execute({
      language: 'typescript',
      code: 'const a = 10; const b = 25; console.log(a + b);',
      stateful: false,
      batch: true,
      blocking: true
    });

    expect(res.archetype).toBe(3);
    expect(res.ok).toBe(true);
    expect(res.stdout).toBe('35');
  });

  it('Type 4: Stateless Batch Asynchronous (Background Job)', async () => {
    const res = await runner.execute({
      language: 'bash',
      code: 'sleep 0.1 && echo "job done"',
      stateful: false,
      batch: true,
      blocking: false
    });

    expect(res.archetype).toBe(4);
    expect(res.ok).toBe(true);
    expect(res.isAsyncRunning).toBe(true);
    expect(res.sessionPointer).toContain('unisess://job/');
  });

  it('Type 5 & Type 7: Stateful Persistent REPL Context Sharing', async () => {
    const sessionName = 'test_py_session';

    // Step 1: Type 5/7 declare variable in Python REPL
    const step1 = await runner.execute({
      language: 'python',
      code: 'val_x = 42\nprint("SET_OK")',
      stateful: true,
      batch: true,
      blocking: true,
      sessionId: sessionName
    });

    expect(step1.archetype).toBe(7);
    expect(step1.ok).toBe(true);
    expect(step1.stdout).toContain('SET_OK');
    expect(step1.sessionPointer).toBe(`unisess://repl/${sessionName}`);

    // Step 2: Use previously declared val_x in the SAME session!
    const step2 = await runner.execute({
      language: 'python',
      code: 'print(val_x + 10)',
      stateful: true,
      batch: false,
      blocking: true,
      sessionId: sessionName
    });

    expect(step2.archetype).toBe(5);
    expect(step2.ok).toBe(true);
    expect(step2.stdout).toBe('52');
  });
});
