/**
 * UniSearch — Research Browser & Observable Agent Web Tool Subengine
 *
 * Strictly zero bare `fetch` and zero bare `node:fs`:
 * - All HTTP requests flow through `kernels.web` (`WebKernel`)
 * - All SQLite persistence flows through `kernels.db` (`DbKernel`)
 * - Clipped pages are anchored via `kernels.pointer` (`PointerKernel`)
 * - Material ingestion uses injected `clipToMaterials` (wrapping `MaterialsSubengine.ingest`)
 */
import { createHash } from 'node:crypto';
import type { EngineKernels } from '../kernels/index.js';
import {
  assertHttpUrl,
  extractReadablePage,
  parseDuckDuckGoHtml,
  parseSearxngJson,
} from './reader.js';
import { SearchArtifactsStore } from './artifacts.js';
import { SearchStore } from './store.js';
import { CdpBrowserManager, type CdpNavigationRecordInput } from '../kernels/cdpBrowser.js';
import type {
  SearchActor,
  SearchArtifactsListResult,
  SearchBookmarkRecord,
  SearchBookmarksAddInput,
  SearchBookmarksDeleteInput,
  SearchBookmarksDeleteResult,
  SearchClipInput,
  SearchClipMaterialsInput,
  SearchClipMaterialsResult,
  SearchClipResult,
  SearchEventListener,
  SearchEventRecord,
  SearchEventsClearResult,
  SearchEventsGetInput,
  SearchEventsListInput,
  SearchFetchInput,
  SearchFetchResult,
  SearchHealthResult,
  SearchProvider,
  SearchQueryInput,
  SearchQueryResult,
  SearchSnapshotSaveInput,
  SearchSnapshotSaveResult,
  SearchSubengineOptions,
  SearchTabRecord,
  SearchTabsCloseInput,
  SearchTabsCloseResult,
  SearchTabsOpenInput,
  UswlAddLinkInput,
  UswlDeleteInput,
  UswlDeleteResult,
  UswlMutationResult,
  UswlRemoveLinkInput,
  UswlUpsertInput,
} from './types.js';

export * from './types.js';
export * from '../kernels/cdpBrowser.js';
export { SearchArtifactsStore } from './artifacts.js';
export { SearchStore } from './store.js';
export {
  assertHttpUrl,
  decodeHtmlEntities,
  extractDomain,
  extractReadablePage,
  parseDuckDuckGoHtml,
  parseSearxngJson,
  stripTags,
  unwrapDuckDuckGoUrl,
} from './reader.js';

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (compatible; UniSearch/0.1; +https://union.local/unisearch)';

export class SearchSubengine {
  public readonly kernels: EngineKernels;
  public readonly store: SearchStore;
  public readonly artifacts: SearchArtifactsStore;
  public readonly cdp: CdpBrowserManager;
  private readonly defaultProviderOverride?: SearchProvider;
  private readonly searxngUrlOverride?: string;
  private readonly clipToMaterials?: (
    input: SearchClipMaterialsInput
  ) => Promise<SearchClipMaterialsResult>;
  private readonly listeners = new Set<SearchEventListener>();

  constructor(options: SearchSubengineOptions) {
    this.kernels = options.kernels;
    this.kernels.db.sqlExec(`CREATE TABLE IF NOT EXISTS search_captures (
      url TEXT PRIMARY KEY, filePath TEXT UNIQUE NOT NULL, finalUrl TEXT NOT NULL,
      title TEXT NOT NULL, contentType TEXT NOT NULL, raw TEXT NOT NULL, body TEXT NOT NULL
    )`);
    this.store = new SearchStore(options.kernels.db);
    this.artifacts = new SearchArtifactsStore(options.kernels.vault);
    this.defaultProviderOverride = options.defaultProvider;
    this.searxngUrlOverride = options.searxngUrl;
    this.clipToMaterials = options.clipToMaterials;
    if (options.onEvent) {
      this.listeners.add(options.onEvent);
    }
    this.cdp =
      options.cdpBrowser ??
      (options.cdpOptions ? new CdpBrowserManager(options.cdpOptions) : options.kernels.web.browser);
    this.cdp.setNavigationRecorder((nav) => this.recordCdpNavigation(nav));
  }

  public async dispose(): Promise<void> {
    await this.cdp.stop();
  }

  public recordCdpNavigation(input: CdpNavigationRecordInput): string {
    const ev = this.store.createEvent({
      kind: 'fetch',
      actor: input.actor,
      agentSlotId: input.agentSlotId ?? null,
      sessionId: input.sessionId ?? null,
      url: input.url,
      title: input.title || null,
      status: input.error ? 'error' : 'ok',
      latencyMs: input.latencyMs,
      summary: input.error
        ? `CDP navigation failed: ${input.error}`
        : `CDP opened ${input.title || input.url}`,
      payload: {
        source: 'cdp',
        ...(input.error ? { error: input.error } : {}),
      },
      createdAt: Date.now(),
    });
    this.emit(ev);
    return ev.id;
  }

  public onEvent(listener: SearchEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: SearchEventRecord): void {
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(event);
      } catch {
        // listener failure must never break search operations
      }
    }
  }

  private resolveSearxngBaseUrl(): string | undefined {
    const raw = (this.searxngUrlOverride ?? process.env.UNI_SEARCH_SEARXNG_URL ?? '').trim();
    if (!raw) return undefined;
    return raw.replace(/\/+$/, '');
  }

  public resolveProvider(requested?: SearchProvider): SearchProvider {
    if (requested === 'duckduckgo' || requested === 'searxng') {
      return requested;
    }
    if (this.defaultProviderOverride) {
      return this.defaultProviderOverride;
    }
    return this.resolveSearxngBaseUrl() ? 'searxng' : 'duckduckgo';
  }

  public health(): SearchHealthResult {
    const counts = this.store.getCounts();
    return {
      ok: true,
      engine: 'unisearch',
      eventCount: counts.eventCount,
      tabCount: counts.tabCount,
      bookmarkCount: counts.bookmarkCount,
      provider: this.resolveProvider(),
    };
  }

  public async query(input: SearchQueryInput): Promise<SearchQueryResult> {
    const q = (input.q ?? '').trim();
    if (!q) {
      throw new Error('Search query `q` must be a non-empty string');
    }
    const actor: SearchActor = input.actor ?? 'user';
    const limit = Math.min(Math.max(Math.floor(input.limit ?? 10), 1), 50);
    const provider = this.resolveProvider(input.provider);

    const startedAt = Date.now();
    const runningEvent = this.store.createEvent({
      kind: 'query',
      actor,
      agentSlotId: input.agentSlotId ?? null,
      sessionId: input.sessionId ?? null,
      query: q,
      status: 'running',
      payload: { provider, limit },
      createdAt: startedAt,
    });
    this.emit(runningEvent);

    try {
      let results;
      if (provider === 'searxng') {
        const baseUrl = this.resolveSearxngBaseUrl();
        if (!baseUrl) {
          throw new Error(
            'SearXNG provider requested but UNI_SEARCH_SEARXNG_URL is not configured'
          );
        }
        const endpoint = `${baseUrl}/search?q=${encodeURIComponent(q)}&format=json`;
        const data = await this.kernels.web.getJson<unknown>(endpoint, {
          headers: { 'user-agent': DEFAULT_USER_AGENT },
        });
        results = parseSearxngJson(data, limit);
      } else {
        const endpoint = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`;
        const raw = await this.kernels.web.fetchRaw(endpoint, {
          method: 'GET',
          headers: {
            accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
            'user-agent': DEFAULT_USER_AGENT,
          },
        });
        if (!raw.ok) {
          throw new Error(`DuckDuckGo search returned HTTP ${raw.status}`);
        }
        results = parseDuckDuckGoHtml(raw.bodyText, limit);
      }

      const latencyMs = Math.max(0, Date.now() - startedAt);
      const summary =
        results.length > 0
          ? `${results.length} results for "${q}" (top: ${results[0].title})`
          : `0 results for "${q}"`;

      const finishedEvent =
        this.store.updateEvent(runningEvent.id, {
          status: 'ok',
          resultCount: results.length,
          latencyMs,
          summary,
          payload: { provider, results },
        }) ?? runningEvent;
      this.emit(finishedEvent);

      return {
        eventId: runningEvent.id,
        query: q,
        provider,
        latencyMs,
        results,
      };
    } catch (err) {
      const latencyMs = Math.max(0, Date.now() - startedAt);
      const errMsg = err instanceof Error ? err.message : String(err);
      const failedEvent =
        this.store.updateEvent(runningEvent.id, {
          status: 'error',
          latencyMs,
          summary: errMsg,
          payload: { provider, error: errMsg },
        }) ?? runningEvent;
      this.emit(failedEvent);
      throw err;
    }
  }

  public async fetch(input: SearchFetchInput): Promise<SearchFetchResult> {
    const parsedUrl = assertHttpUrl(input.url);
    const normalizedUrl = parsedUrl.toString();
    const actor: SearchActor = input.actor ?? 'user';
    const mode = input.mode ?? 'readable';
    const maxChars =
      typeof input.maxChars === 'number' && Number.isFinite(input.maxChars) && input.maxChars > 0
        ? Math.floor(input.maxChars)
        : undefined;

    const startedAt = Date.now();
    const runningEvent = this.store.createEvent({
      kind: 'fetch',
      actor,
      agentSlotId: input.agentSlotId ?? null,
      sessionId: input.sessionId ?? null,
      url: normalizedUrl,
      status: 'running',
      payload: { mode },
      createdAt: startedAt,
    });
    this.emit(runningEvent);

    try {
      const res = await this.kernels.web.fetchRaw(normalizedUrl, {
        method: 'GET',
        headers: {
          accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.8',
          'user-agent': DEFAULT_USER_AGENT,
        },
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} while fetching ${normalizedUrl}`);
      }

      const finalUrl = res.url || normalizedUrl;
      const contentType = res.headers['content-type'] ?? 'text/html; charset=utf-8';
      const extracted = extractReadablePage(res.bodyText, {
        url: finalUrl,
        contentType,
        maxChars,
      });

      const text =
        mode === 'raw'
          ? maxChars
            ? res.bodyText.slice(0, maxChars)
            : res.bodyText
          : extracted.text;
      const markdown =
        mode === 'raw'
          ? maxChars
            ? res.bodyText.slice(0, maxChars)
            : res.bodyText
          : extracted.markdown;

      const latencyMs = Math.max(0, Date.now() - startedAt);
      const finishedEvent =
        this.store.updateEvent(runningEvent.id, {
          title: extracted.title,
          status: 'ok',
          resultCount: extracted.links.length,
          latencyMs,
          summary: extracted.excerpt || extracted.title,
          payload: {
            finalUrl,
            contentType,
            mode,
            excerpt: extracted.excerpt,
            linkCount: extracted.links.length,
            fromCache: res.fromCache,
          },
        }) ?? runningEvent;
      this.emit(finishedEvent);

      return {
        eventId: runningEvent.id,
        url: normalizedUrl,
        finalUrl,
        contentType,
        title: extracted.title,
        text,
        markdown,
        links: extracted.links,
        excerpt: extracted.excerpt,
        latencyMs,
        fromCache: res.fromCache,
      };
    } catch (err) {
      const latencyMs = Math.max(0, Date.now() - startedAt);
      const errMsg = err instanceof Error ? err.message : String(err);
      const failedEvent =
        this.store.updateEvent(runningEvent.id, {
          status: 'error',
          latencyMs,
          summary: errMsg,
          payload: { mode, error: errMsg },
        }) ?? runningEvent;
      this.emit(failedEvent);
      throw err;
    }
  }

  /** Only a selected result from a completed query can create a capture. */
  public async capture({eventId, url}: {eventId: string; url: string}): Promise<SearchSnapshotSaveResult> {
    const event = this.store.getEvent(eventId);
    const results = event?.payload?.results;
    if (event?.kind !== 'query' || event.status !== 'ok' || !Array.isArray(results) ||
        !results.some(item => item?.url === url)) throw new Error('Invalid search selection');
    const page = await this.fetch({url,mode:'raw',actor:event.actor});
    const {title,text,markdown} = extractReadablePage(page.text,{url:page.finalUrl,contentType:page.contentType});
    if (!text.trim()) throw new Error('Empty document');
    // Stable by URL even when the title changes. A retry never replaces a saved page.
    const filePath = 'UniSearch/snapshots/' + createHash('sha256').update(url).digest('hex') + '.snap.md';
    const {db,vault} = this.kernels;
    return db.transaction(() => {
      const found = db.sqlQuery<{filePath:string}>('SELECT filePath FROM search_captures WHERE url=?',[url])[0];
      if (found) return {filePath:found.filePath};
      db.sqlExec('INSERT INTO search_captures (url,filePath,finalUrl,title,contentType,raw,body) VALUES (?,?,?,?,?,?,?)',
        [url,filePath,page.finalUrl,title,page.contentType,page.text,text]);
      vault.writeTextAtomic(filePath, markdown);
      return {filePath};
    });
  }

  public readStored(url: string) {
    const row = this.kernels.db.sqlQuery<{raw:string;finalUrl:string;contentType:string}>(
      'SELECT raw,finalUrl,contentType FROM search_captures WHERE url=?',[url])[0];
    if (!row) throw new Error('Stored page not found');
    return extractReadablePage(row.raw,{url:row.finalUrl,contentType:row.contentType});
  }

  public searchStored(query: string) {
    return this.kernels.db.sqlQuery<{url:string;filePath:string;title:string}>(
      `SELECT url,filePath,title FROM search_captures
       WHERE instr(title, ?) OR instr(body, ?) ORDER BY rowid DESC LIMIT 100`,[query,query]);
  }

  public tabsList(): SearchTabRecord[] {
    return this.store.listTabs();
  }

  public tabsOpen(input?: SearchTabsOpenInput): SearchTabRecord {
    if (input?.url) {
      assertHttpUrl(input.url);
    }
    return this.store.openTab(input);
  }

  public tabsClose(input: SearchTabsCloseInput): SearchTabsCloseResult {
    const id = (input.id ?? '').trim();
    if (!id) throw new Error('Tab `id` must be a non-empty string');
    return { id, closed: this.store.closeTab(id) };
  }

  public bookmarksList(): SearchBookmarkRecord[] {
    return this.store.listBookmarks();
  }

  public bookmarksAdd(input: SearchBookmarksAddInput): SearchBookmarkRecord {
    const parsedUrl = assertHttpUrl(input.url);
    const title = (input.title ?? '').trim();
    if (!title) throw new Error('Bookmark `title` must be a non-empty string');
    return this.store.addBookmark({
      url: parsedUrl.toString(),
      title,
      tags: input.tags,
      note: input.note,
    });
  }

  public bookmarksDelete(input: SearchBookmarksDeleteInput): SearchBookmarksDeleteResult {
    const id = (input.id ?? '').trim();
    if (!id) throw new Error('Bookmark `id` must be a non-empty string');
    return { id, deleted: this.store.deleteBookmark(id) };
  }

  public eventsList(input?: SearchEventsListInput): SearchEventRecord[] {
    return this.store.listEvents(input);
  }

  public eventsGet(input: SearchEventsGetInput): SearchEventRecord | null {
    const id = (input.id ?? '').trim();
    if (!id) throw new Error('Event `id` must be a non-empty string');
    return this.store.getEvent(id);
  }

  public eventsClear(): SearchEventsClearResult {
    return { cleared: this.store.clearEvents() };
  }

  public artifactsList(): SearchArtifactsListResult {
    return this.artifacts.listArtifacts();
  }

  public uswlUpsert(input: UswlUpsertInput): UswlMutationResult {
    return this.artifacts.upsertUswl(input);
  }

  public uswlAddLink(input: UswlAddLinkInput): UswlMutationResult {
    return this.artifacts.addUswlLink(input);
  }

  public uswlRemoveLink(input: UswlRemoveLinkInput): UswlMutationResult {
    return this.artifacts.removeUswlLink(input);
  }

  public uswlDelete(input: UswlDeleteInput): UswlDeleteResult {
    return this.artifacts.deleteUswl(input);
  }

  public snapshotSave(input: SearchSnapshotSaveInput): SearchSnapshotSaveResult {
    return this.artifacts.saveSnapshot(input);
  }

  public async clip(input: SearchClipInput): Promise<SearchClipResult> {
    const parsedUrl = assertHttpUrl(input.url);
    const normalizedUrl = parsedUrl.toString();
    const title = (input.title ?? '').trim();
    if (!title) {
      throw new Error('Clip `title` must be a non-empty string');
    }
    const actor: SearchActor = input.actor ?? 'user';
    const tags = Array.from(
      new Set(
        (input.tags ?? [])
          .map((t) => t.trim())
          .filter((t) => t.length > 0)
      )
    );

    const startedAt = Date.now();
    const runningEvent = this.store.createEvent({
      kind: 'clip',
      actor,
      agentSlotId: input.agentSlotId ?? null,
      sessionId: input.sessionId ?? null,
      url: normalizedUrl,
      title,
      status: 'running',
      payload: { tags },
      createdAt: startedAt,
    });
    this.emit(runningEvent);

    try {
      const clipAlias = `search:clip:${normalizedUrl}`;
      const existingPtr = this.kernels.pointer.resolve(clipAlias);
      let pointerId: string;
      if (existingPtr) {
        this.kernels.pointer.updateNode(existingPtr.id, {
          label: title,
          props: {
            url: normalizedUrl,
            excerpt: input.excerpt ?? null,
            tags,
            lastClippedBy: actor,
            agentSlotId: input.agentSlotId ?? null,
            clippedAt: Date.now(),
          },
        });
        pointerId = existingPtr.id;
      } else {
        const created = this.kernels.pointer.createAtom({
          kind: 'search.clip',
          label: title,
          alias: clipAlias,
          props: {
            url: normalizedUrl,
            excerpt: input.excerpt ?? null,
            tags,
            lastClippedBy: actor,
            agentSlotId: input.agentSlotId ?? null,
            clippedAt: Date.now(),
          },
        });
        pointerId = created.id;
      }

      let materialId: string | undefined;
      let warning: string | undefined;
      let clippedToMaterials = false;

      if (this.clipToMaterials) {
        const matRes = await this.clipToMaterials({
          url: normalizedUrl,
          title,
          excerpt: input.excerpt,
          content: input.content,
          tags,
          pointerId,
          actor,
          agentSlotId: input.agentSlotId,
        });
        materialId = matRes.materialId;
        warning = matRes.warning;
        clippedToMaterials = Boolean(materialId);
      }

      const latencyMs = Math.max(0, Date.now() - startedAt);
      const summary = materialId
        ? `Clipped "${title}" to Materials (${materialId})`
        : `Clipped "${title}" (${pointerId})`;

      const finishedEvent =
        this.store.updateEvent(runningEvent.id, {
          title,
          status: 'ok',
          latencyMs,
          summary,
          payload: {
            pointerId,
            materialId: materialId ?? null,
            tags,
            clippedToMaterials,
            ...(warning ? { warning } : {}),
          },
        }) ?? runningEvent;
      this.emit(finishedEvent);

      return {
        eventId: runningEvent.id,
        pointerId,
        materialId,
        url: normalizedUrl,
        title,
        tags,
        clippedToMaterials,
        ...(warning ? { warning } : {}),
      };
    } catch (err) {
      const latencyMs = Math.max(0, Date.now() - startedAt);
      const errMsg = err instanceof Error ? err.message : String(err);
      const failedEvent =
        this.store.updateEvent(runningEvent.id, {
          status: 'error',
          latencyMs,
          summary: errMsg,
          payload: { error: errMsg, tags },
        }) ?? runningEvent;
      this.emit(failedEvent);
      throw err;
    }
  }
}
