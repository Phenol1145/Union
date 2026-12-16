import * as assert from 'node:assert';
import { CompanionEventBus } from '../src/companion/eventBus';

export async function runCompanionTests() {
  console.log('--- Testing Companion Event Bus & Context ---');

  // Test 1: Event Bus emission and max rolling events
  const bus = new CompanionEventBus(5);
  let receivedCount = 0;
  const unsubscribe = bus.subscribe((evt) => {
    receivedCount++;
    assert.ok(evt.id.startsWith('evt_'));
    assert.strictEqual(typeof evt.timestamp, 'number');
  });

  bus.emit('document_activated', 'Activated file A.ts');
  bus.emit('selection_changed', 'Cursor at line 10');
  bus.emit('git_changed', 'Branch switched to main');

  assert.strictEqual(receivedCount, 3, 'All 3 emitted events should be received by subscriber');
  assert.strictEqual(bus.getRecentEvents().length, 3);

  // Push more events to trigger max limit cap of 5
  bus.emit('document_changed', 'File modified 1');
  bus.emit('document_changed', 'File modified 2');
  bus.emit('document_changed', 'File modified 3');

  assert.strictEqual(bus.getRecentEvents().length, 5, 'Recent events should be capped at maxEvents (5)');
  assert.strictEqual(bus.getRecentEvents()[4].description, 'File modified 3');

  unsubscribe();
  bus.emit('document_changed', 'Should not be received');
  assert.strictEqual(receivedCount, 6, 'Unsubscribed listener should not receive further events');

  // Test 2: Debounced emission
  await new Promise<void>((resolve) => {
    let debounceFired = 0;
    bus.subscribe((evt) => {
      if (evt.type === 'selection_changed' && evt.description.includes('Debounced')) {
        debounceFired++;
      }
    });

    // Fire 3 quick events with same key
    bus.emitDebounced('test_key', 50, 'selection_changed', 'Debounced 1');
    bus.emitDebounced('test_key', 50, 'selection_changed', 'Debounced 2');
    bus.emitDebounced('test_key', 50, 'selection_changed', 'Debounced 3');

    setTimeout(() => {
      assert.strictEqual(debounceFired, 1, 'Debounced event should only fire once for the last call');
      resolve();
    }, 120);
  });

  bus.clear();
  assert.strictEqual(bus.getRecentEvents().length, 0, 'Bus clear should wipe events');
  console.log('✅ Companion Event Bus tests passed.');
}
