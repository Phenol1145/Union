import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UniMcpServer } from '../dist/index.js';

const bin = fileURLToPath(new URL('../bin/uni-mcp.mjs', import.meta.url));
const token = randomBytes(32).toString('hex');
const ref = { category: 'tables', id: 'demo' };
const call = (method: string, args: object = ref) => ({
  method: 'tools/call', params: { name: 'union_dataset_' + method, arguments: args },
});
const list = { method: 'tools/list' };

async function session(url: string, requests: object[], credential: string | null = token, args: string[] = []) {
  const home = await mkdtemp(join(tmpdir(), 'agent-mcp-'));
  const proc = spawn(process.execPath, [bin, '--url', url, ...args], {
    cwd: home, env: { HOME: home, TMPDIR: home, UNI_STATE_DIR: home, UNION_AGENT_TOKEN: credential ?? undefined,
      UNION_GATEWAY_TOKEN: 'wrong-gateway-secret' }, timeout: 5000,
  });
  try {
    let stderr = '', stdout = '';
    proc.stdout.on('data', chunk => { stdout += chunk; });
    proc.stderr.on('data', chunk => { stderr += chunk; });
    const closed = once(proc, 'close');
    const messages = [{ method: 'initialize', params: { protocolVersion: '2025-06-18' } }, ...requests];
    for (const [id, request] of messages.entries()) {
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, ...request }) + '\n');
    }
    proc.stdin.end();
    const [status] = await closed;
    assert.ok(!(stdout + stderr).includes(token));
    assert.ok(!(stdout + stderr).includes('wrong-gateway-secret'));
    if (status !== 0) return { status, stderr, replies: [] };
    const frames = stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(frames.length, messages.length);
    return { status, stderr, replies: frames.sort((a,b) => a.id - b.id).slice(1) };
  } finally {
    if (proc.exitCode === null) proc.kill();
    await rm(home, { recursive: true, force: true });
  }
}

// Capture the actual HTTP boundary. No active-server discovery or shared vault.
async function fixture(t: import('node:test').TestContext, handler: (req: any, n: number) => object) {
  const seen: any[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const rpc = JSON.parse(body);
    seen.push({ url: req.url, headers: req.headers, rpc });
    const { ns, id, method } = rpc;
    const response = handler(rpc, seen.length);
    if ('redirect' in response && req.url === '/rpc') {
      res.writeHead(307, { Location: '/redirected' });
      res.end();
    } else {
      res.end(JSON.stringify({ ns, id, method, ok: !('error' in response), ...response }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return { url: 'http://127.0.0.1:' + address.port, seen };
}

test('Agent stdio exposes only six versioned dataset RPCs, the registered identity and no resources', async t => {
  const { url, seen } = await fixture(t, rpc => ({
    result: rpc.method === 'list' ? { items: [ref] } : { ...ref, revision: 1, data: {} },
  }));
  const { replies, status } = await session(url, [
    list, { method: 'resources/list' }, call('list', { category: 'tables' }), call('read'),
    call('save', { ...ref, expectedRevision: 0, data: {}, taskId: 'init' }),
    call('patch', { ...ref, expectedRevision: 1, operations: [{ op: 'setCell', rowId: 'r', columnId: 'c', value: 7 }] }),
    { method: 'resources/read', params: { uri: 'union://vault/maps' } },
    { method: 'tools/call', params: { name: 'union_pointer_sql', arguments: { sql: 'SELECT 1' } } },
    call('sync_zotero'),
  ], token, ['--client', 'spoofed', '--allow', 'dataset,vault,pointer']);
  assert.equal(status, 0);
  assert.deepEqual(replies[0].result.tools.map((x: any) => x.name).sort(),
    ['union_agent_whoami', ...['audit', 'changes', 'list', 'patch', 'read', 'save'].map(method => 'union_dataset_' + method)]);
  assert.deepEqual(replies[1].result.resources, []);
  assert.ok(replies.slice(6).every(x => x.error || x.result.isError));
  assert.deepEqual(seen.map(x => x.rpc.method), ['list','read','save','patch']);
  for (const { headers, rpc, url: path } of seen) {
    assert.equal(path, '/rpc');
    assert.ok(headers['x-union-agent-token'] === token);
    assert.equal(headers.authorization, undefined);
    assert.equal(rpc.ns, 'agentDataset');
    assert.equal(rpc.auth, undefined);
    assert.notEqual(rpc.client, 'spoofed');
    assert.ok(!JSON.stringify(rpc).includes(token));
  }
  assert.equal(seen[2].rpc.params.taskId, 'init');
});

test('whoami accepts no claims and returns only public identity fields', async t => {
  const identity = { id: 'managed', typeId: 'model', type: { model: 'X', hardwareOwner: 'lab', softwareOwner: 'local' },
    createdAt: 7, status: 'active', assignments: [{ issueId: 'task', role: 'review' }] };
  const { url, seen } = await fixture(t, () => ({ result: {
    ...identity, sha256: 'not-public', type: { ...identity.type, sha256: 'secret' },
    assignments: [{ ...identity.assignments[0], grant: 'secret' }],
  } }));
  const whoami = (args: object) => ({ method: 'tools/call', params: { name: 'union_agent_whoami', arguments: args } });
  const { replies } = await session(url, [whoami({ id: 'spoofed' }), whoami({})], token, ['--read-only', '--allow', 'dataset']);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].rpc.method, 'whoami');
  assert.deepEqual(seen[0].rpc.params, {});
  assert.equal(replies[0].result.isError, true);
  assert.deepEqual(replies[1].result.structuredContent, identity);
});

test('invalid writes and spoofed identities never reach the engine; conflicts are structured with no retry', async t => {
  const details = { expectedRevision: 1, currentRevision: 2 };
  const { url, seen } = await fixture(t, () => ({ error: { code: 'CONFLICT', message: 'stale', details } }));
  const { replies } = await session(url, [
    call('save', { ...ref, data: {} }), call('save', { ...ref, data: {}, expectedRevision: -1 }),
    call('read', { ...ref, agentId: 'other' }), call('read', { ...ref, category: 'docs' }),
    call('patch', { ...ref, expectedRevision: 0, operations: [] }),
    call('changes', { ...ref, waitMs: { toString: true } }),
    call('changes', { ...ref, waitMs: 15001 }), call('audit', { ...ref, limit: 101 }),
    call('save', { ...ref, data: {}, expectedRevision: 1 }),
  ]);
  assert.equal(seen.length, 1);
  assert.ok(replies.every(x => x.result.isError));
  assert.deepEqual(replies.at(-1).result.structuredContent, { error: 'CONFLICT', message: 'stale', details });
});

test('cursor wait yields new events without fetching the dataset and immediately returns on denial', async t => {
  const event = { ...ref, cursor: 7, revision: 4, agentId: 'a', action: 'patch', ts: 42 };
  let changes = 0;
  const { url, seen } = await fixture(t, rpc => rpc.method === 'audit'
    ? { error: { code: 'FORBIDDEN', message: 'forbidden' } }
    : { result: { events: ++changes === 1 ? [] : [event], cursor: changes === 1 ? 6 : 7, revision: 4 } });
  const { replies } = await session(url, [
    call('changes', { ...ref, after: 6, limit: 1, waitMs: 1000 }),
    call('audit', { ...ref, after: 7, waitMs: 1000 }),
  ]);
  assert.deepEqual(seen.map(x => x.rpc.method).sort(), ['audit', 'changes', 'changes']);
  assert.deepEqual(seen.filter(x => x.rpc.method === 'changes')[1].rpc.params, { ...ref, after: 6, limit: 1 });
  assert.deepEqual(replies[0].result.structuredContent.events, [event]);
  assert.equal(replies[0].result.structuredContent.cursor, 7);
  assert.equal(replies[1].result.structuredContent.error, 'FORBIDDEN');
});

test('waiting for a change does not block a second read on the same stdio connection', async t => {
  let ready = false;
  const { url, seen } = await fixture(t, rpc => {
    if (rpc.method === 'read') {
      ready = true;
      return { result: { ...ref, revision: 2, data: {} } };
    }
    return { result: { events: ready ? [{ ...ref, cursor: 2 }] : [], cursor: ready ? 2 : 1, revision: 2 } };
  });
  const { replies } = await session(url, [call('changes', { ...ref, after: 1, waitMs: 1000 }), call('read')]);
  assert.equal(replies[0].result.structuredContent.cursor, 2);
  assert.equal(replies[1].result.structuredContent.revision, 2);
  assert.ok(seen.length <= 3);
});

test('default embedded catalog also denies writes without an explicit trusted tool set', async () => {
  const server = new UniMcpServer({ client: {} as never, policy: { readOnly: false, allowedNamespaces: ['vault'] } });
  assert.equal(server.getPolicy().readOnly, true);
  const tools = server.listTools().tools;
  assert.ok(tools.length > 0 && tools.every(tool => tool.annotations?.readOnlyHint && tool.name.startsWith('union_vault_')));
  const denied = await server.callTool('union_vault_write', {});
  assert.equal(JSON.parse(denied.content[0].text).error, 'READ_ONLY_VIOLATION');
});

test('legacy stdio drains large JSON responses on EOF and never advertises a writable tool', async t => {
  const { url } = await fixture(t, () => ({ result: {} }));
  const { replies } = await session(url, Array(6).fill(list), null);
  assert.ok(replies[0].result.tools.length > 20);
  assert.ok(replies[0].result.tools.every((x: any) => x.annotations.readOnlyHint));
});

test('no credentials keeps legacy reads only even with --no-read-only; Agent can opt into stricter reads', async t => {
  const { url, seen } = await fixture(t, () => ({ result: { id: 'demo' } }));
  const old = await session(url, [list, call('read'), call('save', { ...ref, data: {} })], null,
    ['--allow','dataset','--no-read-only']);
  assert.deepEqual(old.replies[0].result.tools.map((x: any) => x.name).sort(), ['union_dataset_list', 'union_dataset_read']);
  assert.ok(old.replies[2].error || old.replies[2].result.isError);
  const ro = await session(url, [list, call('save', { ...ref, expectedRevision: 0, data: {} })], token, ['--read-only']);
  assert.ok(ro.replies[0].result.tools.every((x: any) => x.annotations.readOnlyHint));
  assert.ok(ro.replies[1].result.isError);
  assert.deepEqual(seen.map(x => [x.rpc.ns, x.rpc.method]), [['dataset','read']]);
});

test('malformed agent credentials, untrusted endpoints, redirects and old engines fail closed', async t => {
  const { url, seen } = await fixture(t, (_, n) => n === 1 ? { redirect: true }
    : { error: { code: 'METHOD_NOT_FOUND', message: 'old engine' } });
  for (const endpoint of ['https://example.invalid', url + '/rpc', url + '?secret=not_a_real_credential']) {
    assert.notEqual((await session(endpoint, [list])).status, 0);
  }
  assert.notEqual((await session(url, [list], 'bad')).status, 0);
  const { replies } = await session(url, [call('read'), call('read')]);
  assert.equal(seen.length, 2);
  assert.ok(replies.every(x => x.result.isError));
  assert.equal(replies[1].result.structuredContent.error, 'METHOD_NOT_FOUND');
});
