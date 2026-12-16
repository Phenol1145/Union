import { test, describe } from 'node:test';
import assert from 'node:assert';
import type { DatasetEvent } from '../dist/index.js';
import {
  WriteSuppressor,
  KeyedDebouncer,
  MemoryEventGateway,
} from '../dist/index.js';

describe('watcher/events suppressor, debouncer & gateway', () => {
  test('WriteSuppressor suppresses matching write echoes and cleans up', () => {
    const suppressor = new WriteSuppressor(1000);

    const path = '.unidataset/datasets/tables/t1.json';
    const hash = 'a1b2c3d4';

    suppressor.recordWrite(path, hash);

    // Mismatched hash -> not suppressed
    assert.strictEqual(suppressor.isSuppressed(path, 'different_hash'), false);

    // Matching hash -> suppressed (and consumed)
    assert.strictEqual(suppressor.isSuppressed(path, hash), true);

    // Second check -> already consumed, not suppressed
    assert.strictEqual(suppressor.isSuppressed(path, hash), false);
  });

  test('KeyedDebouncer coalesces rapid calls into a single invocation', async () => {
    const debouncer = new KeyedDebouncer();
    let callCount = 0;

    const action = async () => {
      callCount++;
      return `count_${callCount}`;
    };

    const p1 = debouncer.debounce('test-key', action, 50);
    const p2 = debouncer.debounce('test-key', action, 50);
    const p3 = debouncer.debounce('test-key', action, 50);

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);

    assert.strictEqual(callCount, 1);
    assert.strictEqual(r1, 'count_1');
    assert.strictEqual(r2, 'count_1');
    assert.strictEqual(r3, 'count_1');
  });

  test('MemoryEventGateway broadcasts across subscribers', () => {
    MemoryEventGateway.resetShared();
    const gw1 = new MemoryEventGateway(true);
    const gw2 = new MemoryEventGateway(true);

    const received: DatasetEvent[] = [];
    const sub = gw2.subscribe((e) => received.push(e));

    const sampleEvent: DatasetEvent = {
      type: 'dataset:updated',
      category: 'code',
      id: 'comm',
      version: 2,
      contentHash: 'hash1',
      sourceId: 'client_1',
      timestamp: Date.now(),
    };

    gw1.broadcast(sampleEvent);
    assert.strictEqual(received.length, 1);
    assert.deepStrictEqual(received[0], sampleEvent);

    sub.dispose();
    gw1.broadcast(sampleEvent);
    assert.strictEqual(received.length, 1); // No new events after dispose
  });
});
