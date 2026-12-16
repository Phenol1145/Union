import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, inject, name, resolveGatewayToken, resolveGatewayUrl } from '../lib/index.js';

test('Cordis plugin metadata and mount/dispose lifecycle for tool-unianki', () => {
  assert.equal(name, 'tool-unianki');
  assert.deepEqual(inject, ['tools']);

  const registered = new Map();
  const cleanups = [];
  const ctx = {
    tools: {
      register(def) {
        registered.set(def.name, def);
        return () => registered.delete(def.name);
      },
    },
    effect(fn) {
      const cleanup = fn();
      cleanups.push(cleanup);
      return cleanup;
    },
  };

  apply(ctx, { serverUrl: 'http://127.0.0.1:47290' });
  assert.deepEqual([...registered.keys()].sort(), ["unianki_get_queue","unianki_list_decks","unianki_upsert_note"]);

  assert.equal(resolveGatewayUrl({ serverUrl: 'http://127.0.0.1:41234/' }, {}), 'http://127.0.0.1:41234');
  assert.equal(resolveGatewayToken({ token: 'tok' }, {}), 'tok');

  for (const cleanup of cleanups) cleanup();
  assert.equal(registered.size, 0);
});
