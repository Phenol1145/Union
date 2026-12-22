/**
 * UniEngine Gateway - UniSearch (`search.*`) RPC namespace mount & WS event bridge.
 *
 * Mounted methods:
 * - `search.health`
 * - `search.query`
 * - `search.fetch`
 * - `search.events.list`, `search.events.get`, `search.events.clear`
 * - `search.tabs.list`, `search.tabs.open`, `search.tabs.close`
 * - `search.bookmarks.list`, `search.bookmarks.add`, `search.bookmarks.delete`
 * - `search.clip`
 * - `search.artifacts.list`, `search.uswl.upsert`, `search.uswl.addLink`,
 *   `search.uswl.removeLink`, `search.uswl.delete`, `search.snapshot.save`
 * - `search.cdp.status`, `search.cdp.start`, `search.cdp.stop`,
 *   `search.cdp.navigate`, `search.cdp.back`, `search.cdp.forward`, `search.cdp.reload`,
 *   `search.cdp.resize`, `search.cdp.input`, `search.cdp.screenshot`, `search.cdp.extract`
 *
 * Broadcasts `{ type: 'search.event', event, ts }` over Gateway WS whenever a
 * user or Agent performs `query`, `fetch`, or `clip`, plus `{ type: 'search.cdp.frame', frame, ts }`
 * and `{ type: 'search.cdp.state', state, ts }` for the embedded CDP browser viewport.
 */
import { WebKernelError } from '../kernels/index.js';
import type {
  CdpInputEvent,
  SearchActor,
  SearchClipMaterialsInput,
  SearchClipMaterialsResult,
  SearchEventKind,
  SearchFetchMode,
  SearchProvider,
  SearchSnapshotKind,
  SearchSubengine,
  SearchTabMode,
  UswlUpsertCollectionInput,
} from '../search/index.js';
import { GatewayError, type UniGateway } from './index.js';

const hookedSearchSubengines = new WeakSet<SearchSubengine>();

function reqStr(p: Record<string, unknown>, key: string, ...aliases: string[]): string {
  for (const k of [key, ...aliases]) {
    const v = p[k];
    if (typeof v === 'string' && v.trim().length > 0) return v.trim();
  }
  throw GatewayError.invalidParams(`Parameter \`${key}\` must be a non-empty string`);
}

function optStr(p: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = p[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string') {
      throw GatewayError.invalidParams(`Parameter \`${k}\` must be a string`);
    }
    const trimmed = v.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return undefined;
}

function optNum(p: Record<string, unknown>, key: string): number | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw GatewayError.invalidParams(`Parameter \`${key}\` must be a finite number`);
  }
  return v;
}

function optStrArray(p: Record<string, unknown>, key: string): string[] | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || !v.every((item) => typeof item === 'string')) {
    throw GatewayError.invalidParams(`Parameter \`${key}\` must be a string array`);
  }
  return v;
}

function parseActor(raw: unknown): SearchActor | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (raw === 'user' || raw === 'agent') return raw;
  throw GatewayError.invalidParams("Parameter `actor` must be 'user' or 'agent'");
}

function parseKind(raw: unknown): SearchEventKind | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (raw === 'query' || raw === 'fetch' || raw === 'clip') return raw;
  throw GatewayError.invalidParams("Parameter `kind` must be 'query', 'fetch', or 'clip'");
}

function parseProvider(raw: unknown): SearchProvider | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (raw === 'duckduckgo' || raw === 'searxng') return raw;
  throw GatewayError.invalidParams("Parameter `provider` must be 'duckduckgo' or 'searxng'");
}

function parseFetchMode(raw: unknown): SearchFetchMode | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (raw === 'readable' || raw === 'markdown' || raw === 'raw') return raw;
  throw GatewayError.invalidParams("Parameter `mode` must be 'readable', 'markdown', or 'raw'");
}

function parseTabMode(raw: unknown): SearchTabMode | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (raw === 'reader' || raw === 'search') return raw;
  throw GatewayError.invalidParams("Parameter `mode` must be 'reader' or 'search'");
}

function mapSearchError(err: unknown): GatewayError {
  if (err instanceof GatewayError) return err;
  if (err instanceof WebKernelError) {
    if (err.code === 'POLICY_BLOCKED') return new GatewayError('FORBIDDEN', err.message);
    if (err.code === 'INVALID_URL') return GatewayError.invalidParams(err.message);
    if (err.code === 'TIMEOUT') return new GatewayError('TIMEOUT', err.message);
    if (err.code === 'HTTP_ERROR' && err.status === 404) return GatewayError.notFound(err.message);
    return GatewayError.internal(err.message);
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.toLowerCase().includes('not found')) {
    return GatewayError.notFound(msg);
  }
  if (msg.includes('must be') || msg.includes('Invalid') || msg.includes('Unsupported')) {
    return GatewayError.invalidParams(msg);
  }
  return GatewayError.internal(msg);
}

/**
 * Builds an injected `clipToMaterials` callback that forwards clipped pages
 * into `MaterialsSubengine.ingest` when available on the Gateway.
 */
export function createSearchClipToMaterials(
  getGateway: () => UniGateway | undefined
): (input: SearchClipMaterialsInput) => Promise<SearchClipMaterialsResult> {
  return async (input) => {
    const gateway = getGateway();
    if (!gateway) return {};

    const payloadText = [
      `# ${input.title}`,
      `Source: ${input.url}`,
      input.excerpt ? `\n> ${input.excerpt}` : '',
      input.content ? `\n${input.content}` : '',
    ]
      .filter((part) => part.length > 0)
      .join('\n');

    const meta: Record<string, unknown> = {
      sourceUrl: input.url,
      searchPointerId: input.pointerId,
      clippedBy: input.actor,
      ...(input.agentSlotId ? { agentSlotId: input.agentSlotId } : {}),
      ...(input.excerpt ? { excerpt: input.excerpt } : {}),
    };

    if (gateway.services.materials) {
      try {
        const res = await gateway.services.materials.ingest({
          sourceType: 'text',
          payload: payloadText,
          title: input.title,
          assetType: 'webpage',
          tags: input.tags,
          meta,
        });
        return { materialId: res.item.id, warning: res.warning };
      } catch (e) {
        return { warning: e instanceof Error ? e.message : String(e) };
      }
    }

    if (gateway.hasMethod('materials', 'ingest')) {
      try {
        const rpcRes = await gateway.handle({
          id: `unisearch-clip-${Date.now()}`,
          ns: 'materials',
          method: 'ingest',
          params: {
            sourceType: 'text',
            payload: payloadText,
            title: input.title,
            assetType: 'webpage',
            tags: input.tags,
            meta,
          },
          client: 'unisearch',
        });
        if (rpcRes.ok && rpcRes.result && typeof rpcRes.result === 'object') {
          const item = (rpcRes.result as { item?: { id?: string } }).item;
          return { materialId: item?.id };
        }
        return { warning: rpcRes.error?.message };
      } catch (e) {
        return { warning: e instanceof Error ? e.message : String(e) };
      }
    }

    return {};
  };
}

function reqNum(p: Record<string, unknown>, key: string): number {
  const v = p[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw GatewayError.invalidParams(`Parameter \`${key}\` must be a finite number`);
  }
  return v;
}

function optRawStr(p: Record<string, unknown>, key: string): string | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') {
    throw GatewayError.invalidParams(`Parameter \`${key}\` must be a string`);
  }
  return v;
}

function parseCdpInput(p: Record<string, unknown>): CdpInputEvent {
  const type = reqStr(p, 'type');
  if (type === 'insertText') {
    const text = optRawStr(p, 'text');
    if (text === undefined) {
      throw GatewayError.invalidParams('Parameter `text` must be a string for insertText');
    }
    return { type: 'insertText', text };
  }
  if (
    type === 'mousePressed' ||
    type === 'mouseReleased' ||
    type === 'mouseMoved' ||
    type === 'mouseWheel'
  ) {
    const x = reqNum(p, 'x');
    const y = reqNum(p, 'y');
    const rawButton = optStr(p, 'button');
    let button: 'left' | 'right' | 'middle' | 'none' | undefined;
    if (rawButton !== undefined) {
      if (rawButton === 'left' || rawButton === 'right' || rawButton === 'middle' || rawButton === 'none') {
        button = rawButton;
      } else {
        throw GatewayError.invalidParams("Parameter `button` must be 'left', 'right', 'middle', or 'none'");
      }
    }
    return {
      type,
      x,
      y,
      button,
      buttons: optNum(p, 'buttons'),
      clickCount: optNum(p, 'clickCount'),
      deltaX: optNum(p, 'deltaX'),
      deltaY: optNum(p, 'deltaY'),
      modifiers: optNum(p, 'modifiers'),
    };
  }
  if (type === 'keyDown' || type === 'keyUp' || type === 'char') {
    return {
      type,
      key: optRawStr(p, 'key'),
      code: optRawStr(p, 'code'),
      text: optRawStr(p, 'text'),
      unmodifiedText: optRawStr(p, 'unmodifiedText'),
      windowsVirtualKeyCode: optNum(p, 'windowsVirtualKeyCode'),
      nativeVirtualKeyCode: optNum(p, 'nativeVirtualKeyCode'),
      modifiers: optNum(p, 'modifiers'),
    };
  }
  throw GatewayError.invalidParams(`Unsupported CDP input event type: ${type}`);
}

export function attachSearchEventBridge(gateway: UniGateway): void {
  const search = gateway.services.search;
  if (!search || hookedSearchSubengines.has(search)) return;
  hookedSearchSubengines.add(search);
  const offEvent = search.onEvent((event) => {
    gateway.emitGatewayEvent({
      type: 'search.event',
      event,
      ts: Date.now(),
    });
  });
  const offFrame = search.cdp.onFrame((frame) => {
    gateway.emitGatewayEvent({
      type: 'search.cdp.frame',
      frame,
      ts: Date.now(),
    });
  });
  const offState = search.cdp.onState((state) => {
    gateway.emitGatewayEvent({
      type: 'search.cdp.state',
      state,
      ts: Date.now(),
    });
  });
  gateway.onDispose(async () => {
    offEvent();
    offFrame();
    offState();
    await search.dispose();
  });
}

export function mountSearchNamespace(gateway: UniGateway): void {
  const requireSearch = (): SearchSubengine => {
    const svc = gateway.services.search;
    if (!svc) {
      throw GatewayError.internal('UniSearch subengine is not initialized on this gateway');
    }
    attachSearchEventBridge(gateway);
    return svc;
  };

  attachSearchEventBridge(gateway);

  gateway.registerNamespace('search', {
    health: async () => {
      try {
        return requireSearch().health();
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    query: async (p) => {
      const q = reqStr(p, 'q', 'query');
      const provider = parseProvider(p.provider);
      const limit = optNum(p, 'limit');
      const sessionId = optStr(p, 'sessionId');
      const actor = parseActor(p.actor);
      const agentSlotId = optStr(p, 'agentSlotId');
      try {
        return await requireSearch().query({
          q,
          provider,
          limit,
          sessionId,
          actor,
          agentSlotId,
        });
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    capture: async p => {
      try { return await requireSearch().capture({eventId:reqStr(p,'eventId'),url:reqStr(p,'url')}); }
      catch (e) { throw mapSearchError(e); }
    },
    readStored: p => requireSearch().readStored(reqStr(p,'url')),
    searchStored: p => requireSearch().searchStored(optStr(p,'query') ?? ''),
    fetch: async (p) => {
      const url = reqStr(p, 'url');
      const mode = parseFetchMode(p.mode);
      const maxChars = optNum(p, 'maxChars');
      const sessionId = optStr(p, 'sessionId');
      const actor = parseActor(p.actor);
      const agentSlotId = optStr(p, 'agentSlotId');
      try {
        return await requireSearch().fetch({
          url,
          mode,
          maxChars,
          sessionId,
          actor,
          agentSlotId,
        });
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    clip: async (p) => {
      const url = reqStr(p, 'url');
      const title = reqStr(p, 'title');
      const excerpt = optStr(p, 'excerpt');
      const content = optStr(p, 'content', 'markdown');
      const tags = optStrArray(p, 'tags');
      const actor = parseActor(p.actor);
      const agentSlotId = optStr(p, 'agentSlotId');
      const sessionId = optStr(p, 'sessionId');
      try {
        return await requireSearch().clip({
          url,
          title,
          excerpt,
          content,
          tags,
          actor,
          agentSlotId,
          sessionId,
        });
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'events.list': async (p) => {
      const actor = parseActor(p.actor);
      const agentSlotId = optStr(p, 'agentSlotId');
      const kind = parseKind(p.kind);
      const limit = optNum(p, 'limit');
      try {
        return requireSearch().eventsList({ actor, agentSlotId, kind, limit });
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'events.get': async (p) => {
      const id = reqStr(p, 'id');
      try {
        return requireSearch().eventsGet({ id });
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'events.clear': async () => {
      try {
        return requireSearch().eventsClear();
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'tabs.list': async () => {
      try {
        return requireSearch().tabsList();
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'tabs.open': async (p) => {
      const url = optStr(p, 'url');
      const query = optStr(p, 'query', 'q');
      const title = optStr(p, 'title');
      const mode = parseTabMode(p.mode);
      try {
        return requireSearch().tabsOpen({ url, query, title, mode });
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'tabs.close': async (p) => {
      const id = reqStr(p, 'id');
      try {
        return requireSearch().tabsClose({ id });
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'bookmarks.list': async () => {
      try {
        return requireSearch().bookmarksList();
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'bookmarks.add': async (p) => {
      const url = reqStr(p, 'url');
      const title = reqStr(p, 'title');
      const tags = optStrArray(p, 'tags');
      const note = optStr(p, 'note');
      try {
        return requireSearch().bookmarksAdd({ url, title, tags, note });
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'bookmarks.delete': async (p) => {
      const id = reqStr(p, 'id');
      try {
        return requireSearch().bookmarksDelete({ id });
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'cdp.status': async () => {
      try {
        return requireSearch().cdp.status();
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'cdp.doctor': async () => {
      try {
        return requireSearch().cdp.doctor();
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'cdp.start': async (p) => {
      const width = optNum(p, 'width');
      const height = optNum(p, 'height');
      const deviceScaleFactor = optNum(p, 'deviceScaleFactor');
      const url = optStr(p, 'url');
      try {
        return await requireSearch().cdp.start({ width, height, deviceScaleFactor, url });
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'cdp.stop': async () => {
      try {
        return await requireSearch().cdp.stop();
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'cdp.navigate': async (p) => {
      const url = reqStr(p, 'url');
      const actor = parseActor(p.actor);
      const agentSlotId = optStr(p, 'agentSlotId');
      const sessionId = optStr(p, 'sessionId');
      try {
        return await requireSearch().cdp.navigate({ url, actor, agentSlotId, sessionId });
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'cdp.back': async () => {
      try {
        return await requireSearch().cdp.back();
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'cdp.forward': async () => {
      try {
        return await requireSearch().cdp.forward();
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'cdp.reload': async () => {
      try {
        return await requireSearch().cdp.reload();
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'cdp.resize': async (p) => {
      const width = reqNum(p, 'width');
      const height = reqNum(p, 'height');
      const deviceScaleFactor = optNum(p, 'deviceScaleFactor');
      try {
        return await requireSearch().cdp.resize({ width, height, deviceScaleFactor });
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'cdp.input': async (p) => {
      const input = parseCdpInput(p);
      try {
        return await requireSearch().cdp.dispatchInput(input);
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'cdp.screenshot': async () => {
      try {
        return await requireSearch().cdp.screenshot();
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'cdp.extract': async (p) => {
      const maxChars = optNum(p, 'maxChars');
      try {
        return await requireSearch().cdp.extract({ maxChars });
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'artifacts.list': async () => {
      try {
        return requireSearch().artifactsList();
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'uswl.upsert': async (p) => {
      const collection = p.collection;
      if (!collection || typeof collection !== 'object' || Array.isArray(collection)) {
        throw GatewayError.invalidParams('Parameter `collection` must be an object');
      }
      try {
        return requireSearch().uswlUpsert({
          collection: collection as UswlUpsertCollectionInput,
        });
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'uswl.addLink': async (p) => {
      const collectionId = reqStr(p, 'collectionId');
      const rawLink = p.link;
      if (!rawLink || typeof rawLink !== 'object' || Array.isArray(rawLink)) {
        throw GatewayError.invalidParams('Parameter `link` must be an object');
      }
      const linkObj = rawLink as Record<string, unknown>;
      const url = reqStr(linkObj, 'url');
      const title = reqStr(linkObj, 'title');
      const note = optStr(linkObj, 'note');
      const tags = optStrArray(linkObj, 'tags');
      try {
        return requireSearch().uswlAddLink({
          collectionId,
          link: { url, title, note, tags },
        });
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'uswl.removeLink': async (p) => {
      const collectionId = reqStr(p, 'collectionId');
      const linkId = reqStr(p, 'linkId');
      try {
        return requireSearch().uswlRemoveLink({ collectionId, linkId });
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'uswl.delete': async (p) => {
      const id = reqStr(p, 'id');
      try {
        return requireSearch().uswlDelete({ id });
      } catch (e) {
        throw mapSearchError(e);
      }
    },

    'snapshot.save': async (p) => {
      const url = reqStr(p, 'url');
      const title = reqStr(p, 'title');
      const content = optRawStr(p, 'content');
      if (content === undefined) {
        throw GatewayError.invalidParams('Parameter `content` must be a string');
      }
      const rawKind = reqStr(p, 'kind');
      if (rawKind !== 'snapshot' && rawKind !== 'extract') {
        throw GatewayError.invalidParams("Parameter `kind` must be 'snapshot' or 'extract'");
      }
      const kind: SearchSnapshotKind = rawKind;
      try {
        return requireSearch().snapshotSave({ url, title, content, kind });
      } catch (e) {
        throw mapSearchError(e);
      }
    },
  });
}
