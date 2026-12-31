import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startUniDataEngineServer } from '../../uniengine/dist/gateway/server.js';
import { StdioMcpTestClient } from './stdioClient.ts';

const scenarios = [
  {
    category: 'tables', id: 'observations',
    data: { id: 'observations', name: 'Measurements', columns: [{ id: 'c', name: 'Result' }],
      rows: [{ id: 'r', cells: { c: 'initial' } }] },
    operations: [{ op: 'setCell', rowId: 'r', columnId: 'c', value: 'changed' }],
    check: (data: any) => assert.equal(data.rows[0].cells.c, 'changed'),
  },
  {
    category: 'graphs', id: 'experiments',
    data: { id: 'experiments', name: 'Experiments', nodes: [{ id: 'n1', label: 'Initial' }], edges: [] },
    operations: [{ op: 'addNode', id: 'n2', label: 'Changed' },
      { op: 'addEdge', id: 'relation', source: 'n1', target: 'n2', kind: 'depends' }],
    check: (data: any) => {
      assert.equal(data.nodes[1].label, 'Changed');
      assert.equal(data.edges[0].target, 'n2');
    },
  },
];

const key = () => randomBytes(32).toString('hex');

// Optional: point UNION_TEST_MCP_ENTRY at the built VSIX's standalone Node bridge.
test('three isolated stdio Agents share revisions, pointers, task receipts and revocable cursor feeds', async t => {
  const base = await mkdtemp(join(tmpdir(), 'union-agent-e2e-'));
  const vaultRoot = join(base, 'vault');
  const agentGrantsFile = join(base, 'grants.json');
  const clients: StdioMcpTestClient[] = [];
  const server = await startUniDataEngineServer({
    isolated: true, host: '127.0.0.1', port: 0, token: key(), agentGrantsFile,
    vaultRoot, registryPath: join(base, 'registry.json'),
  });
  t.after(async () => {
    await Promise.all(clients.map(client => client.close()));
    await server.dispose();
    await server.gateway.dispose();
    await rm(base, { recursive: true, force: true });
  });
  const manager = server.gateway.services.manager!.store;
  manager.createProject({ key: 'MCP', name: 'Synthetic lab' });
  const issue = manager.createIssue({ projectIdOrKey: 'MCP', title: 'Review updates' });
  const secrets = { author: key(), observer: key(), editor: key() };
  const admin = async (method: string, params: Record<string, unknown>) => {
    const response = await server.gateway.handle({ ns: 'manager.agents', method, params });
    assert.ok(response.ok, JSON.stringify(response.error));
    return response.result as { typeId: string };
  };
  const type = { model: 'synthetic', hardwareOwner: 'lab', softwareOwner: 'test' };
  const { typeId } = await admin('registerType', type);
  for (const id of Object.keys(secrets)) await admin('registerInstance', { id, typeId });
  await admin('assign', { id: 'author', issueId: issue.id, role: 'implementer' });
  const grants = Object.entries(secrets).map(([id, credential]) => ({
    id, sha256: createHash('sha256').update(credential).digest('hex'),
    grants: scenarios.map(s => ({
      category: s.category, id: s.id,
      allow: id === 'author' ? ['read', 'create', 'replace', 'audit', ...s.operations.map(op => op.op)]
        : id === 'editor' ? ['read', 'replace'] : ['read'],
      ...(id === 'author' ? { taskIds: [issue.id] } : {}),
    })),
  }));
  const publish = async (agents = grants) => writeFile(agentGrantsFile,
    JSON.stringify({ version: 1, vaultRoot, agents }), { mode: 0o600 });
  await publish();

  async function connect(id: keyof typeof secrets) {
    const home = join(base, id);
    await mkdir(home);
    const entry = process.env.UNION_TEST_MCP_ENTRY;
    const client = new StdioMcpTestClient([], {
      HOME: home, TMPDIR: home, CFFIXED_USER_HOME: home, UNI_STATE_DIR: join(home, '.union'),
      UNION_GATEWAY_URL: 'http://127.0.0.1:' + server.port,
      UNION_AGENT_TOKEN: secrets[id],
    }, entry ? resolve(entry) : undefined);
    clients.push(client);
    const init = await client.request('initialize', { protocolVersion: '2025-06-18',
      capabilities: {}, clientInfo: { name: 'untrusted-identity', version: '1' } });
    assert.equal((init.result as any)?.protocolVersion, '2025-06-18');
    client.notify('notifications/initialized');
    const whoami = await client.request('tools/call', { name: 'union_agent_whoami', arguments: {} });
    const identity = (whoami.result as any).structuredContent;
    assert.equal(identity.id, id);
    assert.equal(identity.typeId, typeId);
    assert.deepEqual(identity.type, type);
    assert.deepEqual(identity.assignments, id === 'author' ? [{ issueId: issue.id, role: 'implementer' }] : []);
    assert.ok(!('sha256' in identity));
    return async (method: string, args: object, expectedError?: string) => {
      const response = await client.request('tools/call', { name: 'union_dataset_' + method, arguments: args });
      assert.equal(response.error, undefined);
      const result = response.result as any;
      assert.ok(!JSON.stringify(result).includes(secrets[id]));
      const json = JSON.parse(result.content[0].text);
      assert.deepEqual(result.structuredContent, json);
      assert.equal(json.error, expectedError, method + ' ' + JSON.stringify(json));
      assert.equal(!!result.isError, !!expectedError);
      return json;
    };
  }
  const [author, observer, editor] = await Promise.all([connect('author'), connect('observer'), connect('editor')]);
  for (const { category, id, data, operations, check } of scenarios) {
    const ref = { category, id };
    const created = await author('save', { ...ref, data, expectedRevision: 0 });
    assert.equal(created.revision, 1);
    assert.match(created.pointerId, /^ptr:/);
    const listing = await observer('list', { category });
    assert.deepEqual(listing.items, [{ ...ref, name: data.name, revision: 1, pointerId: created.pointerId }]);
    const stale = await editor('read', ref);
    assert.deepEqual(stale.data, data);
    await observer('save', { ...ref, data, expectedRevision: 1 }, 'FORBIDDEN');
    await observer('audit', ref, 'FORBIDDEN');
    await editor('patch', { ...ref, operations, expectedRevision: 1 }, 'FORBIDDEN');
    await editor('save', { ...ref, data, expectedRevision: 1, taskId: issue.id }, 'FORBIDDEN');
    const first = await observer('changes', { ...ref, after: 0, limit: 1 });
    assert.equal(first.events.length, 1);
    assert.equal(first.events[0].agentId, 'author');
    const [feed, applied] = await Promise.all([
      observer('changes', { ...ref, after: first.cursor, waitMs: 3000 }),
      delay(100).then(() => author('patch', { ...ref, operations, expectedRevision: 1, taskId: issue.id })),
    ]);
    assert.equal(applied.revision, 2);
    assert.equal(applied.pointerId, created.pointerId);
    assert.equal(applied.taskId, issue.id);
    assert.equal(feed.events.length, 1);
    assert.equal(feed.events[0].revision, 2);
    assert.ok(feed.cursor > first.cursor);
    assert.equal(feed.events[0].taskId, undefined);
    assert.equal((await author('changes', { ...ref, after: first.cursor })).events[0].taskId, issue.id);
    const conflict = await editor('save', { ...ref, data: stale.data, expectedRevision: stale.revision }, 'CONFLICT');
    assert.deepEqual(conflict.details, { expectedRevision: 1, currentRevision: 2 });
    const latest = await observer('read', ref);
    assert.equal(latest.revision, 2);
    assert.equal(latest.pointerId, created.pointerId);
    check(latest.data);
    assert.deepEqual((await observer('changes', { ...ref, after: feed.cursor })).events, []);
    const audit = await author('audit', ref);
    assert.ok(audit.events.some((e: any) => e.outcome === 'CONFLICT' && e.agentId === 'editor'));
    const receipts = manager.listComments(issue.id).filter(c => c.bodyMd.includes(created.pointerId));
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].authorRef, 'agent:author');
    assert.ok(!receipts[0].bodyMd.includes('changed'));
    await publish(grants.filter(agent => agent.id !== 'observer'));
    await observer('read', ref, 'UNAUTHORIZED');
    await observer('changes', { ...ref, after: feed.cursor, waitMs: 1500 }, 'UNAUTHORIZED');
    await publish();
    assert.equal((await observer('read', ref)).revision, 2);
  }
  assert.equal(manager.listComments(issue.id).length, 2);
  for (const client of clients) {
    for (const secret of Object.values(secrets)) assert.ok(!client.stderrChunks.join('').includes(secret));
  }
});
