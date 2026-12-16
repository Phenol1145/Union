/**
 * UniSearch Agent-facing MCP tools (`union_search_web`, `union_search_fetch`, `union_search_events`)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createUnionToolCatalog, UniMcpPolicy } from '../dist/index.js';

interface RecordedCall {
  op: string;
  params: unknown;
}

function createFakeClient() {
  const calls: RecordedCall[] = [];
  const client = {
    search: {
      query: async (params: unknown) => {
        calls.push({ op: 'search.query', params });
        return {
          eventId: 'sevt_mock_1',
          query: (params as { q: string }).q,
          provider: 'duckduckgo',
          latencyMs: 12,
          results: [{ title: 'Result 1', url: 'https://example.com', snippet: 'Snippet', domain: 'example.com' }],
        };
      },
      fetch: async (params: unknown) => {
        calls.push({ op: 'search.fetch', params });
        return {
          eventId: 'sevt_mock_2',
          url: (params as { url: string }).url,
          finalUrl: (params as { url: string }).url,
          contentType: 'text/html',
          title: 'Example Page',
          text: 'Hello',
          markdown: '# Hello',
          links: [],
          excerpt: 'Hello',
          latencyMs: 8,
          fromCache: false,
        };
      },
      events: {
        list: async (params: unknown) => {
          calls.push({ op: 'search.events.list', params });
          return [{ id: 'sevt_mock_1', kind: 'query', actor: 'agent', status: 'ok' }];
        },
      },
      cdp: {
        navigate: async (params: unknown) => {
          calls.push({ op: 'search.cdp.navigate', params });
          return {
            url: (params as { url: string }).url,
            title: 'CDP Live Page',
            eventId: 'sevt_cdp_1',
          };
        },
        extract: async (params: unknown) => {
          calls.push({ op: 'search.cdp.extract', params });
          return {
            url: 'https://example.com/spa',
            title: 'CDP Live Page',
            text: 'Live SPA DOM content',
          };
        },
      },
    },
  };
  return { client: client as never, calls };
}

function getTool(name: string) {
  const tool = createUnionToolCatalog().find((t) => t.name === name);
  assert.ok(tool, `missing MCP tool: ${name}`);
  assert.equal(tool.namespace, 'search');
  assert.equal(tool.access, 'read');
  return tool;
}

describe('uni-mcp UniSearch Agent Web Tools', () => {
  it('union_search_web enforces actor="agent" and forwards query params', async () => {
    const { client, calls } = createFakeClient();
    const res = await getTool('union_search_web').handler(
      { q: 'microkernel design', provider: 'duckduckgo', limit: 5, agentSlotId: 'slot-1', sessionId: 's1' },
      client
    );
    assert.equal((res as { eventId: string }).eventId, 'sevt_mock_1');
    assert.deepEqual(calls, [
      {
        op: 'search.query',
        params: {
          q: 'microkernel design',
          provider: 'duckduckgo',
          limit: 5,
          actor: 'agent',
          agentSlotId: 'slot-1',
          sessionId: 's1',
        },
      },
    ]);
  });

  it('union_search_fetch enforces actor="agent" and forwards fetch params', async () => {
    const { client, calls } = createFakeClient();
    const res = await getTool('union_search_fetch').handler(
      { url: 'https://example.com/doc', mode: 'markdown', maxChars: 2000, agentSlotId: 'slot-2' },
      client
    );
    assert.equal((res as { title: string }).title, 'Example Page');
    assert.deepEqual(calls, [
      {
        op: 'search.fetch',
        params: {
          url: 'https://example.com/doc',
          mode: 'markdown',
          maxChars: 2000,
          actor: 'agent',
          agentSlotId: 'slot-2',
          sessionId: undefined,
        },
      },
    ]);
  });

  it('union_search_events reads the retrieval ledger with filters', async () => {
    const { client, calls } = createFakeClient();
    const res = await getTool('union_search_events').handler(
      { actor: 'agent', agentSlotId: 'slot-1', kind: 'query', limit: 20 },
      client
    );
    assert.equal((res as unknown[]).length, 1);
    assert.deepEqual(calls, [
      {
        op: 'search.events.list',
        params: { actor: 'agent', agentSlotId: 'slot-1', kind: 'query', limit: 20 },
      },
    ]);
  });

  it('union_search_cdp_open enforces actor="agent" and forwards navigate params', async () => {
    const { client, calls } = createFakeClient();
    const res = await getTool('union_search_cdp_open').handler(
      { url: 'https://example.com/spa', agentSlotId: 'slot-cdp', sessionId: 'sess-cdp' },
      client
    );
    assert.equal((res as { title: string }).title, 'CDP Live Page');
    assert.deepEqual(calls, [
      {
        op: 'search.cdp.navigate',
        params: {
          url: 'https://example.com/spa',
          actor: 'agent',
          agentSlotId: 'slot-cdp',
          sessionId: 'sess-cdp',
        },
      },
    ]);
  });

  it('union_search_cdp_extract forwards maxChars to search.cdp.extract', async () => {
    const { client, calls } = createFakeClient();
    const res = await getTool('union_search_cdp_extract').handler({ maxChars: 1500 }, client);
    assert.equal((res as { text: string }).text, 'Live SPA DOM content');
    assert.deepEqual(calls, [
      {
        op: 'search.cdp.extract',
        params: { maxChars: 1500 },
      },
    ]);
  });

  it('UniMcpPolicy allows search namespace in readOnly mode and respects namespace allowlists', () => {
    const readOnlyPolicy = new UniMcpPolicy({ readOnly: true });
    assert.equal(readOnlyPolicy.evaluateTool(getTool('union_search_web')).allowed, true);
    assert.equal(readOnlyPolicy.evaluateTool(getTool('union_search_fetch')).allowed, true);
    assert.equal(readOnlyPolicy.evaluateTool(getTool('union_search_events')).allowed, true);
    assert.equal(readOnlyPolicy.evaluateTool(getTool('union_search_cdp_open')).allowed, true);
    assert.equal(readOnlyPolicy.evaluateTool(getTool('union_search_cdp_extract')).allowed, true);

    const restricted = new UniMcpPolicy({ allowedNamespaces: ['vault'] });
    assert.equal(restricted.evaluateTool(getTool('union_search_web')).allowed, false);
    assert.equal(restricted.evaluateTool(getTool('union_search_cdp_open')).allowed, false);

    const searchAllowed = new UniMcpPolicy({ allowedNamespaces: ['search'] });
    assert.equal(searchAllowed.evaluateTool(getTool('union_search_web')).allowed, true);
    assert.equal(searchAllowed.evaluateTool(getTool('union_search_cdp_extract')).allowed, true);
  });
});
