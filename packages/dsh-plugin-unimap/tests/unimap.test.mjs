import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, inject, name, resolveGatewayToken, resolveGatewayUrl } from '../lib/index.js';

test('Cordis plugin metadata and mount/dispose lifecycle for tool-unimap', () => {
  assert.equal(name, 'tool-unimap');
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
  assert.deepEqual([...registered.keys()].sort(), ["unimap_umt_get","unimap_vault_list","unimap_vault_read_text","unimap_vault_write_text"]);

  assert.equal(resolveGatewayUrl({ serverUrl: 'http://127.0.0.1:41234/' }, {}), 'http://127.0.0.1:41234');
  assert.equal(resolveGatewayToken({ token: 'tok' }, {}), 'tok');

  for (const cleanup of cleanups) cleanup();
  assert.equal(registered.size, 0);
});
