/**
 * `ue agent sessions|trim|compact|fork-at` CLI mocked RPC tests.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'node:http';
import { runCli } from '../dist/cli.js';

interface RecordedRpc {
  namespace: string;
  method: string;
  params: Record<string, unknown>;
}

describe('ue agent sessions|trim|compact|fork-at (mocked RPC)', () => {
  let server: http.Server;
  let serverUrl = '';
  const calls: RecordedRpc[] = [];

  before(async () => {
    server = http.createServer(async (req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, status: 'healthy' }));
        return;
      }
      if (req.url === '/rpc' && req.method === 'POST') {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.from(c));
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          id?: string;
          ns: string;
          method: string;
          params?: Record<string, unknown>;
        };
        const rpc: RecordedRpc = {
          namespace: body.ns,
          method: body.method,
          params: body.params ?? {},
        };
        calls.push(rpc);

        let result: unknown = {};
        if (rpc.namespace === 'agents.sessions' && rpc.method === 'list') {
          result = {
            total: 2,
            nextCursor: null,
            sessions: [
              {
                slotId: 'slot_root',
                name: 'Root Session',
                parentSlotId: null,
                rootSlotId: 'slot_root',
                depth: 0,
                status: 'IDLE',
                archived: false,
                activeEpochId: 'ep_1',
                activeEpochNumber: 1,
                epochCount: 1,
                archivedEpochCount: 0,
                messageCount: 4,
                totalTokensEstimate: 120,
                lastMessagePreview: 'Last message preview',
                lastMessageAt: Date.now(),
                modelLabel: 'deepseek/deepseek-reasoner',
                createdAt: Date.now(),
                updatedAt: Date.now(),
              },
              {
                slotId: 'slot_child',
                name: 'Child Session',
                parentSlotId: 'slot_root',
                rootSlotId: 'slot_root',
                depth: 1,
                status: 'TERMINATED',
                archived: true,
                activeEpochId: 'ep_2',
                activeEpochNumber: 2,
                epochCount: 2,
                archivedEpochCount: 1,
                messageCount: 2,
                totalTokensEstimate: 60,
                lastMessagePreview: 'Archived child',
                lastMessageAt: Date.now(),
                modelLabel: 'openai/gpt-4o-mini',
                createdAt: Date.now(),
                updatedAt: Date.now(),
              },
            ],
          };
        } else if (rpc.namespace === 'agents' && rpc.method === 'metaTrim') {
          result = {
            slot: { slotId: String(rpc.params.slotId), name: 'Root Session' },
            activeEpoch: { epochId: 'ep_2', epochNumber: 2 },
            previousEpoch: { epochId: 'ep_1', epochNumber: 1, archived: true },
            keptCount: 2,
            droppedCount: 2,
            tokensBefore: 120,
            tokensAfter: 55,
          };
        } else if (rpc.namespace === 'agents' && rpc.method === 'metaCompactRange') {
          result = {
            slotId: String(rpc.params.slotId),
            sourceEpochId: 'ep_1',
            strategy: String(rpc.params.strategy ?? 'agentic'),
            dryRun: rpc.params.dryRun === true,
            summary: 'Mocked compact summary preserving key decisions',
            compactedCount: 3,
            keptBeforeCount: 0,
            keptAfterCount: 1,
            tokensBefore: 120,
            tokensAfter: 40,
            preservedPointers: [],
            activeEpoch: rpc.params.dryRun === true ? undefined : { epochId: 'ep_3', epochNumber: 3 },
          };
        } else if (rpc.namespace === 'agents' && rpc.method === 'metaForkAt') {
          result = {
            slot: { slotId: 'slot_fork_1', name: String(rpc.params.name ?? 'Root Session (Fork @#2)') },
            epoch: { epochId: 'ep_fork_1', epochNumber: 1 },
            sourceEpochId: 'ep_1',
            forkedAtMessageId: String(rpc.params.messageId),
            keptMessageCount: 2,
          };
        }

        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: body.id ?? '1', ok: true, result }));
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    serverUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function run(argv: string[]): Promise<{ code: number; out: string; err: string }> {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli([...argv, '--url', serverUrl], {
      stdout: (l) => out.push(l),
      stderr: (l) => err.push(l),
      progName: 'ue',
    });
    return { code, out: out.join('\n'), err: err.join('\n') };
  }

  it('ue agent sessions lists stored sessions with query/archived/limit flags', async () => {
    calls.length = 0;
    const res = await run(['agent', 'sessions', '--query', 'Root', '--archived', '--limit', '20']);
    assert.equal(res.code, 0, res.err);
    assert.ok(res.out.includes('Root Session'));
    assert.ok(res.out.includes('ARCHIVED'));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].namespace, 'agents.sessions');
    assert.equal(calls[0].method, 'list');
    assert.equal(calls[0].params.query, 'Root');
    assert.equal(calls[0].params.includeArchived, true);
    assert.equal(calls[0].params.limit, 20);
  });

  it('ue agent trim supports --until and --drop-from/--drop-to and rejects missing range', async () => {
    calls.length = 0;
    const bad = await run(['agent', 'trim', 'slot_root']);
    assert.equal(bad.code, 1);

    const r1 = await run(['agent', 'trim', 'slot_root', '--until', 'msg_2']);
    assert.equal(r1.code, 0, r1.err);
    assert.ok(r1.out.includes('Epoch #2'));
    assert.equal(calls[0].method, 'metaTrim');
    assert.equal(calls[0].params.keepUntilMessageId, 'msg_2');

    const r2 = await run(['agent', 'trim', 'slot_root', '--drop-from', 'msg_2', '--drop-to', 'msg_3', '--json']);
    assert.equal(r2.code, 0, r2.err);
    const parsed = JSON.parse(r2.out);
    assert.equal(parsed.keptCount, 2);
    assert.deepEqual(calls[1].params.dropRange, { fromId: 'msg_2', toId: 'msg_3' });
  });

  it('ue agent compact supports --dry-run preview and apply with strategy & instruction', async () => {
    calls.length = 0;
    const dry = await run([
      'agent',
      'compact',
      'slot_root',
      '--from',
      'msg_1',
      '--to',
      'msg_3',
      '--strategy',
      'pointer_fold',
      '--instruction',
      'keep architecture',
      '--dry-run',
    ]);
    assert.equal(dry.code, 0, dry.err);
    assert.ok(dry.out.includes('[DRY-RUN]'));
    assert.ok(dry.out.includes('Mocked compact summary'));
    assert.equal(calls[0].method, 'metaCompactRange');
    assert.equal(calls[0].params.dryRun, true);
    assert.equal(calls[0].params.strategy, 'pointer_fold');
    assert.equal(calls[0].params.instruction, 'keep architecture');

    const apply = await run(['agent', 'compact', 'slot_root', '--strategy', 'agentic']);
    assert.equal(apply.code, 0, apply.err);
    assert.ok(apply.out.includes('Epoch #3'));
    assert.equal(calls[1].params.dryRun, false);
  });

  it('ue agent fork-at forks from a target message', async () => {
    calls.length = 0;
    const res = await run(['agent', 'fork-at', 'slot_root', 'msg_2', '--name', 'Branch B', '--strategy', 'identity']);
    assert.equal(res.code, 0, res.err);
    assert.ok(res.out.includes('Branch B'));
    assert.ok(res.out.includes('at=msg_2'));
    assert.equal(calls[0].method, 'metaForkAt');
    assert.equal(calls[0].params.slotId, 'slot_root');
    assert.equal(calls[0].params.messageId, 'msg_2');
    assert.equal(calls[0].params.name, 'Branch B');
    assert.equal(calls[0].params.compactStrategy, 'identity');
  });
});
