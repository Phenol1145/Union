// Run after compiling @uni/uniengine. Only synthetic data and an ephemeral
// loopback port are used. Do not discover the desktop user's active Vault.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const plugins = {
  unianki: ['cards.listDecks', 'cards.getQueue', 'cards.upsertNote'],
  unidesign: ['design.fileList', 'design.boardList', 'design.tokensList'],
  unilab: ['lab.ptc.exec', 'lab.listTraces', 'lab.openNotebook', 'lab.executeCell'],
  unimanager: ['manager.projectList', 'manager.issueList', 'manager.issueCreate',
    'manager.issueUpdate', 'manager.cycleList', 'manager.moduleList'],
  unimap: ['vault.list', 'vault.readText', 'vault.writeText', 'unidit.umt.get'],
  unioffice: ['office.health', 'office.inspect', 'office.convert'],
  unipapers: ['dataset.get', 'materials.list', 'materials.search', 'pointer.search'],
  unisearch: ['search.query', 'search.fetch', 'search.clip'],
  unistorage: ['storage.views.list', 'storage.views.query', 'storage.systemTables.list',
    'storage.systemTables.query', 'storage.meta.patchField', 'storage.mounts.list'],
};

test('DSH clients use authenticated UniEngine RPC in an isolated temporary Vault', async t => {
  const base = await mkdtemp(join(tmpdir(), 'union-dsh-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const workspaceRoot = join(base, 'vault');
  await mkdir(workspaceRoot);
  const token = randomUUID();
  const { startUniEngineServer } = await import('../../packages/uniengine/dist/gateway/server.js');
  const running = await startUniEngineServer({
    isolated: true, host: '127.0.0.1', port: 0, token,
    workspaceRoot, materialsRoot: join(base, 'materials'), productRoot: join(base, 'product'),
    kernelsDbPath: join(base, 'test.sqlite'), registryPath: join(base, 'registry.json'),
  });
  const { gateway } = running;
  const serverUrl = 'http://127.0.0.1:' + running.port;
  const config = { serverUrl, token };
  const tools = new Map();
  try {
    for (const [key, names] of Object.entries(plugins)) {
      const mod = await import('../../packages/dsh-plugin-' + key + '/lib/index.js');
      for (const method of names) assert.ok(gateway.listMethods().includes(method), method);
      const info = await mod.callGatewayRpc('vault.info', {}, { config, env: {} });
      assert.equal(info.root, workspaceRoot);
      await assert.rejects(
        mod.callGatewayRpc('vault.info', {}, { config: { serverUrl }, env: {} }),
        /HTTP 401, UNAUTHORIZED/,
      );
      await assert.rejects(
        mod.callGatewayRpc('missing.method', {}, { config, env: {} }),
        /HTTP 200, METHOD_NOT_FOUND/,
      );
      mod.apply({
        tools: { register(def) { tools.set(def.name, def); return () => tools.delete(def.name); } },
        effect(fn) { return fn(); },
      }, config);
    }
    assert.equal(tools.size, 35);
    // Neither transport field can be dropped when the gateway has a token.
    for (const headerOnly of [true, false]) {
      const auth = headerOnly ? { authorization: 'Bearer ' + token } : {};
      const response = await fetch(serverUrl + '/rpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...auth },
        body: JSON.stringify({
          ns: 'vault', method: 'info', params: {}, ...(!headerOnly && { auth: { token } }),
        }),
      });
      assert.equal(response.status, 401);
      assert.equal((await response.json()).ok, false);
    }
    // Invalid JSON shapes must never reach handlers or bring down the server.
    const invalid = [null, [], true, 7, 'bad'];
    const requests = invalid.map(params => ({ ns: 'vault', method: 'info', auth: { token }, params }));
    const auditCount = gateway.getAuditLog().length;
    for (const body of [...invalid, ...requests]) {
      const response = await fetch(serverUrl + '/rpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 400);
      const payload = await response.json();
      assert.equal(payload.ok, false);
      assert.equal(payload.error.code, 'INVALID_PARAMS');
    }
    assert.equal(gateway.getAuditLog().length, auditCount);
    const run = (tool, args) => tools.get(tool).execute(args);
    const file = 'roundtrip.um';
    const text = JSON.stringify({
      app: 'Unimap', document: { id: 'd1', name: 'Example', layout: 'mind',
        root: { id: 'n1', text: 'Independent map', children: [] } },
    });
    const before = await run('unimap_vault_list', {});
    assert.ok(Array.isArray(before.result));
    const write = await run('unimap_vault_write_text', { file, text });
    assert.equal(write.result.file, file);
    assert.equal(await readFile(join(workspaceRoot, file), 'utf8'), text);
    const read = await run('unimap_vault_read_text', { file });
    assert.deepEqual(read.result, { file, text });
    await assert.rejects(run('unimap_vault_write_text', { file, text: '{bad' }), /HTTP 200, INVALID_PARAMS/);
    assert.equal((await run('unimap_vault_read_text', { file })).result.text, text);
    const { callGatewayRpc } = await import('../../packages/dsh-plugin-unimap/lib/index.js');
    await assert.rejects(
      callGatewayRpc('vault.writeText', { file, text: '{}' }, {
        config: { serverUrl, token: randomUUID() }, env: {},
      }), /HTTP 401, UNAUTHORIZED/,
    );
    assert.equal(await readFile(join(workspaceRoot, file), 'utf8'), text);

    // This lookup returns identities only and treats wildcards as literal text.
    const node = gateway.services.kernels.pointer.createAtom({
      label: 'Synthetic report', kind: 'doc.section', props: { text: 'not included in search' },
    });
    const search = args => run('unipapers_pointer_search', args);
    assert.deepEqual((await search({ query: 'REPORT', kind: node.kind })).result.matches,
      [{ id: node.id, label: node.label, kind: node.kind }]);
    assert.deepEqual((await search({ query: '%', kind: node.kind })).result.matches, []);
    await assert.rejects(search({ query: 'report', limit: 101 }), /INVALID_PARAMS/);
    const traces = await run('unilab_traces', { limit: 1 });
    assert.ok(Array.isArray(traces.result.traces));
    await run('unistorage_views_list', {});
    await run('unimanager_project_list', {});
    await run('unidesign_file_list', {});
    await run('unianki_list_decks', {});
    assert.ok(!JSON.stringify(gateway.getAuditLog()).includes(token));
  } finally {
    await running.dispose();
    await gateway.dispose();
  }
});
