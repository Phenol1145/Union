import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createGatewayRemoteClient } from '../dist/index.js'

test('the SDK exposes user folders and no longer offers a second Vault index', () => {
  const client = createGatewayRemoteClient({ serverUrl: 'http://127.0.0.1:1' })
  assert.equal(typeof client.dataset.listVirtualFolders, 'function')
  assert.equal(typeof client.dataset.createVirtualFolder, 'function')
  assert.equal(typeof client.storage.systemTables.query, 'function')
  assert.equal('rebuildVaultIndex' in client.dataset, false)
})
