import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  classifyWorkspaceEntry,
  createEngineKernels,
  extractReadablePage,
  parseDuckDuckGoHtml,
  parseSearxngJson,
  SearchSubengine,
  UniGateway,
  type SearchArtifactsListResult,
  type SearchEventRecord,
  type UswlCollection,
  type WebTransport,
} from '../dist/index.js';

const MOCK_DDG_HTML = `<!doctype html>
<html>
  <head><title>DuckDuckGo Results</title></head>
  <body>
    <div class="results">
      <div class="result">
        <a class="result__a" href="/l/?uddg=https%3A%2F%2Fdocs.union.dev%2Farchitecture&amp;rut=abc">Union Engine Architecture &amp; Kernels</a>
        <a class="result__snippet">Micro-kernel architecture with DbKernel, PointerKernel, VaultKernel, and WebKernel.</a>
      </div>
      <div class="result">
        <a class="result__a" href="https://research.example.org/agents">Observable Agent Retrieval</a>
        <div class="result__snippet">Real-time event ledger for watching agent web searches inside the editor.</div>
      </div>
    </div>
  </body>
</html>`;

const MOCK_PAGE_HTML = `<!doctype html>
<html>
  <head>
    <title>UniSearch Design Note &amp; Spec</title>
    <style>body { color: #333; }</style>
    <script>window.__secret = "must-be-stripped";</script>
  </head>
  <body>
    <nav><a href="/home">Home</a></nav>
    <main>
      <h1>UniSearch Architecture</h1>
      <p>UniSearch lets users browse &amp; research inside the editor while observing agent web queries.</p>
      <h2>Core Guarantees</h2>
      <ul>
        <li>Zero bare fetch calls</li>
        <li>All HTTP flows through <a href="/kernels/web">WebKernel</a></li>
      </ul>
      <p>See <a href="https://example.org/spec">Full Spec</a> for details.</p>
    </main>
    <footer>Copyright 2026</footer>
  </body>
</html>`;

const MOCK_SEARXNG_JSON = {
  results: [
    {
      title: 'SearXNG Result One',
      url: 'https://searx.example.com/doc-1',
      content: 'Structured JSON search result from <b>SearXNG</b>.',
    },
    {
      title: 'SearXNG Result Two',
      url: 'https://searx.example.com/doc-2',
      snippet: 'Second result snippet.',
    },
  ],
};

function createMockTransport(): { transport: WebTransport; calls: string[] } {
  const calls: string[] = [];
  const transport: WebTransport = async (input) => {
    calls.push(input);
    if (input.startsWith('https://html.duckduckgo.com/html/')) {
      return new Response(MOCK_DDG_HTML, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    if (input.startsWith('https://searx.local/search')) {
      return new Response(JSON.stringify(MOCK_SEARXNG_JSON), {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }
    if (input === 'https://docs.union.dev/unisearch') {
      return new Response(MOCK_PAGE_HTML, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    if (input === 'https://docs.union.dev/404') {
      return new Response('Not Found', {
        status: 404,
        headers: { 'content-type': 'text/plain' },
      });
    }
    return new Response('<html><title>Fallback</title><body><p>Hello world</p></body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  };
  return { transport, calls };
}

describe('UniSearch reader & parsers', () => {
  it('extractReadablePage strips script/style and extracts title, text, markdown, links, excerpt', () => {
    const page = extractReadablePage(MOCK_PAGE_HTML, {
      url: 'https://docs.union.dev/unisearch',
    });
    assert.equal(page.title, 'UniSearch Design Note & Spec');
    assert.ok(!page.text.includes('must-be-stripped'));
    assert.ok(!page.text.includes('color: #333'));
    assert.ok(page.text.includes('UniSearch Architecture'));
    assert.ok(page.text.includes('browse & research inside the editor'));
    assert.ok(page.markdown.includes('# UniSearch Architecture'));
    assert.ok(page.markdown.includes('## Core Guarantees'));
    assert.ok(page.markdown.includes('[Full Spec](https://example.org/spec)'));
    assert.ok(page.excerpt.length > 0 && page.excerpt.length <= 280);
    assert.deepEqual(
      page.links.map((l) => l.url),
      ['https://docs.union.dev/kernels/web', 'https://example.org/spec']
    );

    const truncated = extractReadablePage(MOCK_PAGE_HTML, {
      url: 'https://docs.union.dev/unisearch',
      maxChars: 40,
    });
    assert.ok(truncated.text.length <= 40);
    assert.ok(truncated.markdown.length <= 40);
  });

  it('parseDuckDuckGoHtml unwraps uddg redirects and parses snippets & domains', () => {
    const items = parseDuckDuckGoHtml(MOCK_DDG_HTML, 10);
    assert.equal(items.length, 2);
    assert.deepEqual(items[0], {
      title: 'Union Engine Architecture & Kernels',
      url: 'https://docs.union.dev/architecture',
      snippet: 'Micro-kernel architecture with DbKernel, PointerKernel, VaultKernel, and WebKernel.',
      domain: 'docs.union.dev',
    });
    assert.equal(items[1].url, 'https://research.example.org/agents');
    assert.equal(items[1].domain, 'research.example.org');
  });

  it('parseSearxngJson extracts valid http/https results', () => {
    const items = parseSearxngJson(MOCK_SEARXNG_JSON, 10);
    assert.equal(items.length, 2);
    assert.equal(items[0].title, 'SearXNG Result One');
    assert.equal(items[0].domain, 'searx.example.com');
    assert.equal(items[0].snippet, 'Structured JSON search result from SearXNG.');
  });
});

describe('SearchSubengine (mock WebKernel + temp DB)', () => {
  it('supports query, fetch, agent vs user attribution, tabs, bookmarks, clip, and events', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'unisearch-sub-'));
    const { transport, calls } = createMockTransport();
    const kernels = createEngineKernels({
      dbPath: path.join(tmpDir, 'kernels.db'),
      workspaceRoot: tmpDir,
      webPolicy: { transport },
    });

    const emitted: SearchEventRecord[] = [];
    const clippedMaterials: Array<{ url: string; title: string; pointerId: string }> = [];

    const search = new SearchSubengine({
      kernels,
      searxngUrl: 'https://searx.local',
      defaultProvider: 'duckduckgo',
      onEvent: (ev) => emitted.push(ev),
      clipToMaterials: async (input) => {
        clippedMaterials.push({ url: input.url, title: input.title, pointerId: input.pointerId });
        return { materialId: 'mat_test_001' };
      },
    });

    try {
      const h0 = search.health();
      assert.equal(h0.ok, true);
      assert.equal(h0.engine, 'unisearch');
      assert.equal(h0.provider, 'duckduckgo');
      assert.equal(h0.eventCount, 0);

      // 1. User query via DuckDuckGo
      const qUser = await search.query({ q: 'union engine', actor: 'user', sessionId: 'sess-u1' });
      assert.equal(qUser.provider, 'duckduckgo');
      assert.equal(qUser.results.length, 2);
      assert.ok(qUser.eventId.startsWith('sevt_'));

      // 2. Agent query via SearXNG
      const qAgent = await search.query({
        q: 'agent observability',
        provider: 'searxng',
        actor: 'agent',
        agentSlotId: 'slot-research-1',
        sessionId: 'sess-a1',
      });
      assert.equal(qAgent.provider, 'searxng');
      assert.equal(qAgent.results.length, 2);

      // 3. Agent page fetch
      const fetched = await search.fetch({
        url: 'https://docs.union.dev/unisearch',
        mode: 'markdown',
        actor: 'agent',
        agentSlotId: 'slot-research-1',
      });
      assert.equal(fetched.title, 'UniSearch Design Note & Spec');
      assert.ok(fetched.markdown.includes('# UniSearch Architecture'));
      assert.equal(fetched.links.length, 2);

      // Invalid protocol rejected
      await assert.rejects(() => search.fetch({ url: 'file:///etc/passwd' }), /Unsupported URL protocol/);

      // HTTP 404 records error event
      await assert.rejects(() => search.fetch({ url: 'https://docs.union.dev/404' }), /HTTP 404/);

      // 4. Events filtering (agent vs user, kind, get, clear)
      const agentEvents = search.eventsList({ actor: 'agent', agentSlotId: 'slot-research-1' });
      assert.equal(agentEvents.length, 2);
      assert.ok(agentEvents.every((e) => e.actor === 'agent' && e.agentSlotId === 'slot-research-1'));

      const userEvents = search.eventsList({ actor: 'user' });
      assert.equal(userEvents.length, 2); // 1 query + 1 failed 404 fetch

      const detail = search.eventsGet({ id: qAgent.eventId });
      assert.ok(detail);
      assert.equal(detail.status, 'ok');
      assert.equal(detail.resultCount, 2);

      // 5. Tabs CRUD
      const tab1 = search.tabsOpen({ query: 'union engine' });
      assert.equal(tab1.active, true);
      assert.equal(tab1.mode, 'search');
      const tab2 = search.tabsOpen({ url: 'https://docs.union.dev/unisearch', title: 'Spec' });
      assert.equal(tab2.active, true);
      assert.equal(tab2.mode, 'reader');
      const tabs = search.tabsList();
      assert.equal(tabs.length, 2);
      assert.equal(tabs.find((t) => t.id === tab1.id)?.active, false);
      const closed = search.tabsClose({ id: tab2.id });
      assert.equal(closed.closed, true);
      assert.equal(search.tabsList()[0].active, true);

      // 6. Bookmarks CRUD
      const bmk = search.bookmarksAdd({
        url: 'https://docs.union.dev/unisearch',
        title: 'UniSearch Spec',
        tags: ['architecture', 'search'],
        note: 'Primary design doc',
      });
      assert.equal(search.bookmarksList().length, 1);
      assert.deepEqual(bmk.tags, ['architecture', 'search']);
      assert.equal(search.bookmarksDelete({ id: bmk.id }).deleted, true);
      assert.equal(search.bookmarksList().length, 0);

      // 7. Clip to PointerKernel + Materials
      const clipped = await search.clip({
        url: 'https://docs.union.dev/unisearch',
        title: 'UniSearch Spec',
        excerpt: 'Observable browser and web tools',
        content: fetched.markdown,
        tags: ['unisearch'],
        actor: 'agent',
        agentSlotId: 'slot-research-1',
      });
      assert.equal(clipped.clippedToMaterials, true);
      assert.equal(clipped.materialId, 'mat_test_001');
      assert.ok(clipped.pointerId.startsWith('ptr:'));
      assert.equal(clippedMaterials.length, 1);
      assert.ok(kernels.pointer.resolve('search:clip:https://docs.union.dev/unisearch'));

      // Check onEvent callbacks fired for running + ok/error transitions
      assert.ok(emitted.some((e) => e.kind === 'query' && e.status === 'running'));
      assert.ok(emitted.some((e) => e.kind === 'query' && e.status === 'ok' && e.actor === 'agent'));
      assert.ok(emitted.some((e) => e.kind === 'clip' && e.status === 'ok'));
      assert.ok(calls.length >= 3);

      // Clear events
      const cleared = search.eventsClear();
      assert.ok(cleared.cleared >= 4);
      assert.equal(search.eventsList().length, 0);
    } finally {
      kernels.dispose();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('UniGateway search.* RPC & WS event broadcast', () => {
  it('routes all search.* RPC methods and emits search.event over gateway events', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'unisearch-gw-'));
    const { transport } = createMockTransport();
    const gateway = await UniGateway.createDefault({
      workspaceRoot: tmpDir,
      kernelsDbPath: ':memory:',
      webPolicy: { transport },
    });

    const wsEvents: Array<Record<string, unknown>> = [];
    const off = gateway.onGatewayEvent((ev) => wsEvents.push(ev));

    try {
      const call = async (method: string, params: Record<string, unknown> = {}) => {
        const res = await gateway.handle({
          id: `req_${method}`,
          ns: 'search',
          method,
          params,
        });
        assert.equal(res.ok, true, `search.${method} failed: ${res.error?.message}`);
        return res.result;
      };

      const health = (await call('health')) as { ok: boolean; engine: string };
      assert.equal(health.ok, true);
      assert.equal(health.engine, 'unisearch');

      const qRes = (await call('query', {
        q: 'union kernels',
        actor: 'agent',
        agentSlotId: 'slot-gw-1',
      })) as { eventId: string; results: unknown[] };
      assert.equal(qRes.results.length, 2);

      const fRes = (await call('fetch', {
        url: 'https://docs.union.dev/unisearch',
        actor: 'user',
      })) as { title: string };
      assert.equal(fRes.title, 'UniSearch Design Note & Spec');

      const events = (await call('events.list', { actor: 'agent' })) as Array<{ id: string }>;
      assert.equal(events.length, 1);
      assert.equal(events[0].id, qRes.eventId);

      const got = (await call('events.get', { id: qRes.eventId })) as { id: string } | null;
      assert.equal(got?.id, qRes.eventId);

      const tab = (await call('tabs.open', { url: 'https://docs.union.dev/unisearch' })) as { id: string };
      assert.equal(((await call('tabs.list')) as unknown[]).length, 1);
      await call('tabs.close', { id: tab.id });
      assert.equal(((await call('tabs.list')) as unknown[]).length, 0);

      const bmk = (await call('bookmarks.add', {
        url: 'https://docs.union.dev/unisearch',
        title: 'Docs',
      })) as { id: string };
      assert.equal(((await call('bookmarks.list')) as unknown[]).length, 1);
      await call('bookmarks.delete', { id: bmk.id });
      assert.equal(((await call('bookmarks.list')) as unknown[]).length, 0);

      const clip = (await call('clip', {
        url: 'https://docs.union.dev/unisearch',
        title: 'Clipped Doc',
        excerpt: 'Summary excerpt',
      })) as { pointerId: string };
      assert.ok(clip.pointerId.startsWith('ptr:'));

      await call('events.clear');
      assert.equal(((await call('events.list')) as unknown[]).length, 0);

      const searchWsEvents = wsEvents.filter((e) => e.type === 'search.event');
      assert.ok(searchWsEvents.length >= 6);

      // Artifacts & .uswl Web Link Collections RPCs
      const initialArtifacts = (await call('artifacts.list')) as SearchArtifactsListResult;
      assert.equal(initialArtifacts.links.length, 1);
      assert.equal(initialArtifacts.links[0].id, 'reading-list');
      assert.equal(initialArtifacts.links[0].kind, 'unisearch.weblinks');
      assert.equal(initialArtifacts.links[0].version, 1);

      // Upsert new .uswl collection
      const upserted = (await call('uswl.upsert', {
        collection: {
          id: 'ai-papers',
          name: 'AI Papers',
          description: 'Core architecture links',
          links: [
            {
              url: 'https://docs.union.dev/unisearch',
              title: 'UniSearch Spec',
              tags: ['union', 'search'],
            },
          ],
        },
      })) as { collection: UswlCollection; filePath: string };
      assert.equal(upserted.filePath, 'UniSearch/links/ai-papers.uswl');
      assert.equal(upserted.collection.links.length, 1);

      // Add a link to the collection
      const added = (await call('uswl.addLink', {
        collectionId: 'ai-papers',
        link: {
          url: 'https://example.org/agents',
          title: 'Agent Workflows',
          note: 'Great reference',
          tags: ['agents'],
        },
      })) as { collection: UswlCollection; filePath: string };
      assert.equal(added.collection.links.length, 2);
      const addedLinkId = added.collection.links[1].id;

      // Remove the added link
      const removed = (await call('uswl.removeLink', {
        collectionId: 'ai-papers',
        linkId: addedLinkId,
      })) as { collection: UswlCollection; filePath: string };
      assert.equal(removed.collection.links.length, 1);

      // Save snapshot & extract markdown files
      const snapRes = (await call('snapshot.save', {
        url: 'https://docs.union.dev/unisearch',
        title: 'UniSearch Architecture Snapshot',
        content: '# Snapshot Body\nCaptured content.',
        kind: 'snapshot',
      })) as { filePath: string };
      assert.equal(snapRes.filePath, 'UniSearch/snapshots/unisearch-architecture-snapshot.snap.md');

      const extractRes = (await call('snapshot.save', {
        url: 'https://docs.union.dev/unisearch',
        title: 'UniSearch Key Takeaways',
        content: '## Takeaways\n- Crisp Retina CDP\n- VaultKernel artifacts',
        kind: 'extract',
      })) as { filePath: string };
      assert.equal(extractRes.filePath, 'UniSearch/extracts/unisearch-key-takeaways.extract.md');

      const listedArtifacts = (await call('artifacts.list')) as SearchArtifactsListResult;
      assert.equal(listedArtifacts.links.length, 2);
      assert.equal(listedArtifacts.snapshots.length, 1);
      assert.equal(listedArtifacts.snapshots[0].relPath, snapRes.filePath);
      assert.equal(listedArtifacts.extracts.length, 1);
      assert.equal(listedArtifacts.extracts[0].relPath, extractRes.filePath);

      const savedSnapText = await fs.readFile(path.join(tmpDir, snapRes.filePath), 'utf8');
      assert.ok(savedSnapText.includes('kind: snapshot'));
      assert.ok(savedSnapText.includes('# Snapshot Body'));

      // Delete .uswl collection
      const deletedRes = (await call('uswl.delete', { id: 'ai-papers' })) as { ok: boolean };
      assert.equal(deletedRes.ok, true);
      const afterDelete = (await call('artifacts.list')) as SearchArtifactsListResult;
      assert.equal(afterDelete.links.length, 1);
      assert.equal(afterDelete.links[0].id, 'reading-list');

      // UniStorage extension classification for .uswl
      assert.equal(classifyWorkspaceEntry(tmpDir, 'reading-list.uswl', false), 'unisearch');
    } finally {
      off();
      await gateway.dispose();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces architecture boundary: zero bare fetch, zero node:fs, and zero colored emojis in src/search/', async () => {
    const EMOJI_RE = /\p{Extended_Pictographic}/u;
    const searchDir = path.resolve(import.meta.dirname, '../src/search');
    const files = (await fs.readdir(searchDir)).filter((f) => f.endsWith('.ts'));
    assert.ok(files.length >= 5);
    for (const file of files) {
      const content = await fs.readFile(path.join(searchDir, file), 'utf8');
      assert.ok(!/from\s+['"]node:fs/.test(content), `${file} must not import node:fs`);
      assert.ok(!/\bglobalThis\.fetch\b/.test(content), `${file} must not call globalThis.fetch`);
      assert.equal(EMOJI_RE.test(content), false, `${file} must not contain colored emojis`);
      const withoutMethodDecl = content.replace(/\basync\s+fetch\s*\(/g, '');
      assert.ok(!/(?<![.\w])fetch\s*\(/.test(withoutMethodDecl), `${file} must not call bare fetch()`);
    }
  });
});
