/**
 * UniSearch — Domain Types & Contracts
 *
 * Strictly zero bare `node:fs` and zero bare `fetch` inside `packages/uniengine/src/search/`.
 * All HTTP goes through `WebKernel`, SQLite through `DbKernel`, clipped page anchoring
 * through `PointerKernel`, and material ingestion through injected `clipToMaterials`.
 */
import type { EngineKernels } from '../kernels/index.js';
import type { CdpBrowserManager, CdpBrowserManagerOptions } from '../kernels/cdpBrowser.js';

export type SearchEventKind = 'query' | 'fetch' | 'clip';
export type SearchActor = 'user' | 'agent';
export type SearchEventStatus = 'running' | 'ok' | 'error';
export type SearchProvider = 'duckduckgo' | 'searxng';
export type SearchFetchMode = 'readable' | 'markdown' | 'raw';
export type SearchTabMode = 'reader' | 'search';

export interface SearchEventRecord {
  id: string;
  kind: SearchEventKind;
  actor: SearchActor;
  agentSlotId: string | null;
  sessionId: string | null;
  query: string | null;
  url: string | null;
  title: string | null;
  status: SearchEventStatus;
  resultCount: number | null;
  latencyMs: number | null;
  summary: string | null;
  payload: Record<string, unknown> | null;
  createdAt: number;
}

export interface SearchTabRecord {
  id: string;
  title: string;
  url: string | null;
  lastQuery: string | null;
  mode: SearchTabMode;
  active: boolean;
  updatedAt: number;
}

export interface SearchBookmarkRecord {
  id: string;
  url: string;
  title: string;
  tags: string[];
  note: string | null;
  createdAt: number;
}

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
  domain: string;
}

export interface SearchPageLink {
  text: string;
  url: string;
}

export interface ExtractedReadablePage {
  title: string;
  text: string;
  markdown: string;
  links: SearchPageLink[];
  excerpt: string;
}

export interface SearchHealthResult {
  ok: true;
  engine: 'unisearch';
  eventCount: number;
  tabCount: number;
  bookmarkCount: number;
  provider: SearchProvider;
}

export interface SearchQueryInput {
  q: string;
  provider?: SearchProvider;
  limit?: number;
  sessionId?: string;
  actor?: SearchActor;
  agentSlotId?: string;
}

export interface SearchQueryResult {
  eventId: string;
  query: string;
  provider: SearchProvider;
  latencyMs: number;
  results: SearchResultItem[];
}

export interface SearchFetchInput {
  url: string;
  mode?: SearchFetchMode;
  maxChars?: number;
  sessionId?: string;
  actor?: SearchActor;
  agentSlotId?: string;
}

export interface SearchFetchResult {
  eventId: string;
  url: string;
  finalUrl: string;
  contentType: string;
  title: string;
  text: string;
  markdown: string;
  links: SearchPageLink[];
  excerpt: string;
  latencyMs: number;
  fromCache: boolean;
}

export interface SearchEventsListInput {
  actor?: SearchActor;
  agentSlotId?: string;
  kind?: SearchEventKind;
  limit?: number;
}

export interface SearchEventsGetInput {
  id: string;
}

export interface SearchEventsClearResult {
  cleared: number;
}

export interface SearchTabsOpenInput {
  url?: string;
  query?: string;
  title?: string;
  mode?: SearchTabMode;
}

export interface SearchTabsCloseInput {
  id: string;
}

export interface SearchTabsCloseResult {
  id: string;
  closed: boolean;
}

export interface SearchBookmarksAddInput {
  url: string;
  title: string;
  tags?: string[];
  note?: string;
}

export interface SearchBookmarksDeleteInput {
  id: string;
}

export interface SearchBookmarksDeleteResult {
  id: string;
  deleted: boolean;
}

export interface SearchClipInput {
  url: string;
  title: string;
  excerpt?: string;
  content?: string;
  tags?: string[];
  actor?: SearchActor;
  agentSlotId?: string;
  sessionId?: string;
}

export interface SearchClipMaterialsInput {
  url: string;
  title: string;
  excerpt?: string;
  content?: string;
  tags?: string[];
  pointerId: string;
  actor: SearchActor;
  agentSlotId?: string;
}

export interface SearchClipMaterialsResult {
  materialId?: string;
  warning?: string;
}

export interface SearchClipResult {
  eventId: string;
  pointerId: string;
  materialId?: string;
  url: string;
  title: string;
  tags: string[];
  clippedToMaterials: boolean;
  warning?: string;
}

export type SearchEventListener = (event: SearchEventRecord) => void;

export interface UswlLinkItem {
  id: string;
  url: string;
  title: string;
  note?: string;
  tags?: string[];
  addedAt: number;
}

export interface UswlCollection {
  kind: 'unisearch.weblinks';
  version: 1;
  id: string;
  name: string;
  description?: string;
  links: UswlLinkItem[];
  updatedAt: number;
}

export interface SearchArtifactFileEntry {
  name: string;
  relPath: string;
  mtimeMs: number;
}

export interface SearchArtifactsListResult {
  links: UswlCollection[];
  snapshots: SearchArtifactFileEntry[];
  extracts: SearchArtifactFileEntry[];
}

export interface UswlUpsertCollectionInput {
  id?: string;
  name: string;
  description?: string;
  links?: Array<{
    id?: string;
    url: string;
    title: string;
    note?: string;
    tags?: string[];
    addedAt?: number;
  }>;
}

export interface UswlUpsertInput {
  collection: UswlUpsertCollectionInput;
}

export interface UswlAddLinkInput {
  collectionId: string;
  link: {
    url: string;
    title: string;
    note?: string;
    tags?: string[];
  };
}

export interface UswlRemoveLinkInput {
  collectionId: string;
  linkId: string;
}

export interface UswlDeleteInput {
  id: string;
}

export interface UswlMutationResult {
  collection: UswlCollection;
  filePath: string;
}

export interface UswlDeleteResult {
  ok: boolean;
}

export type SearchSnapshotKind = 'snapshot' | 'extract';

export interface SearchSnapshotSaveInput {
  url: string;
  title: string;
  content: string;
  kind: SearchSnapshotKind;
}

export interface SearchSnapshotSaveResult {
  filePath: string;
}

export interface SearchSubengineOptions {
  kernels: EngineKernels;
  /** Default search provider override */
  defaultProvider?: SearchProvider;
  /** Optional SearXNG base URL (defaults to process.env.UNI_SEARCH_SEARXNG_URL) */
  searxngUrl?: string;
  /** Optional listener invoked whenever an event is created or updated */
  onEvent?: SearchEventListener;
  /** Optional injected writer to ingest clipped pages into UniMaterials */
  clipToMaterials?: (input: SearchClipMaterialsInput) => Promise<SearchClipMaterialsResult>;
  /** Optional pre-constructed CDP browser manager (useful for dependency injection / testing) */
  cdpBrowser?: CdpBrowserManager;
  /** Optional configuration for the default CdpBrowserManager */
  cdpOptions?: CdpBrowserManagerOptions;
}
