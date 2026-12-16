/**
 * UniSearch — Workspace Artifacts & `.uswl` Web Link Collections Store
 *
 * Strictly zero bare `node:fs` and zero bare `fetch`:
 * All filesystem operations flow through `VaultKernel` (`kernels.vault`).
 *
 * Workspace layout under `<workspaceRoot>/UniSearch/`:
 * - `UniSearch/links/<slug>.uswl`      — Web Link Collections JSON (`kind: 'unisearch.weblinks'`, `version: 1`)
 * - `UniSearch/snapshots/<slug>.snap.md` — Saved page snapshots (Markdown with frontmatter)
 * - `UniSearch/extracts/<slug>.extract.md` — Extracted structured readings (Markdown with frontmatter)
 */
import * as crypto from 'node:crypto';
import type { VaultKernel } from '../kernels/index.js';
import { assertHttpUrl } from './reader.js';
import type {
  SearchArtifactFileEntry,
  SearchArtifactsListResult,
  SearchSnapshotSaveInput,
  SearchSnapshotSaveResult,
  UswlAddLinkInput,
  UswlCollection,
  UswlDeleteInput,
  UswlDeleteResult,
  UswlLinkItem,
  UswlMutationResult,
  UswlRemoveLinkInput,
  UswlUpsertInput,
} from './types.js';

const LINKS_DIR = 'UniSearch/links';
const SNAPSHOTS_DIR = 'UniSearch/snapshots';
const EXTRACTS_DIR = 'UniSearch/extracts';
const DEFAULT_COLLECTION_ID = 'reading-list';
const DEFAULT_COLLECTION_NAME = 'Reading List';
const DEFAULT_COLLECTION_FILE = `${LINKS_DIR}/${DEFAULT_COLLECTION_ID}.uswl`;

function slugify(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

function normalizeTags(tags?: string[]): string[] | undefined {
  if (!tags || tags.length === 0) return undefined;
  const deduped = Array.from(
    new Set(
      tags
        .map((t) => (typeof t === 'string' ? t.trim() : ''))
        .filter((t) => t.length > 0)
    )
  );
  return deduped.length > 0 ? deduped : undefined;
}

function makeLinkId(): string {
  return `link_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function escapeYamlString(value: string): string {
  return JSON.stringify(value);
}

function parseUswlJson(raw: string, fallbackId: string): UswlCollection | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    const id =
      typeof parsed.id === 'string' && parsed.id.trim().length > 0
        ? parsed.id.trim()
        : fallbackId;
    const name =
      typeof parsed.name === 'string' && parsed.name.trim().length > 0
        ? parsed.name.trim()
        : id;
    const description =
      typeof parsed.description === 'string' && parsed.description.trim().length > 0
        ? parsed.description.trim()
        : undefined;
    const updatedAt =
      typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)
        ? parsed.updatedAt
        : Date.now();
    const rawLinks = Array.isArray(parsed.links) ? parsed.links : [];
    const links: UswlLinkItem[] = [];
    for (const item of rawLinks) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const url = typeof rec.url === 'string' ? rec.url.trim() : '';
      const title = typeof rec.title === 'string' ? rec.title.trim() : '';
      if (!url || !title) continue;
      const itemId =
        typeof rec.id === 'string' && rec.id.trim().length > 0 ? rec.id.trim() : makeLinkId();
      const note =
        typeof rec.note === 'string' && rec.note.trim().length > 0 ? rec.note.trim() : undefined;
      const tags = Array.isArray(rec.tags)
        ? normalizeTags(rec.tags.filter((t): t is string => typeof t === 'string'))
        : undefined;
      const addedAt =
        typeof rec.addedAt === 'number' && Number.isFinite(rec.addedAt) ? rec.addedAt : updatedAt;
      links.push({
        id: itemId,
        url,
        title,
        ...(note ? { note } : {}),
        ...(tags ? { tags } : {}),
        addedAt,
      });
    }
    return {
      kind: 'unisearch.weblinks',
      version: 1,
      id,
      name,
      ...(description ? { description } : {}),
      links,
      updatedAt,
    };
  } catch {
    return null;
  }
}

export class SearchArtifactsStore {
  private readonly vault: VaultKernel;

  constructor(vault: VaultKernel) {
    this.vault = vault;
  }

  private scanUswlFiles(): Array<{ filePath: string; collection: UswlCollection }> {
    const entries = this.vault.listDir(LINKS_DIR);
    const results: Array<{ filePath: string; collection: UswlCollection }> = [];
    for (const entry of entries) {
      if (entry.type !== 'file' || !entry.name.toLowerCase().endsWith('.uswl')) continue;
      const raw = this.vault.readTextIfExists(entry.relPath);
      if (raw === null) continue;
      const stem = entry.name.slice(0, -'.uswl'.length);
      const parsed = parseUswlJson(raw, stem);
      if (parsed) {
        results.push({ filePath: entry.relPath, collection: parsed });
      }
    }
    return results;
  }

  private seedDefaultCollection(): { filePath: string; collection: UswlCollection } {
    const collection: UswlCollection = {
      kind: 'unisearch.weblinks',
      version: 1,
      id: DEFAULT_COLLECTION_ID,
      name: DEFAULT_COLLECTION_NAME,
      description: 'Default UniSearch web link collection',
      links: [],
      updatedAt: Date.now(),
    };
    this.writeCollection(DEFAULT_COLLECTION_FILE, collection);
    return { filePath: DEFAULT_COLLECTION_FILE, collection };
  }

  private writeCollection(filePath: string, collection: UswlCollection): void {
    this.vault.writeTextAtomic(filePath, `${JSON.stringify(collection, null, 2)}\n`);
  }

  private findCollectionById(
    id: string
  ): { filePath: string; collection: UswlCollection } | undefined {
    const target = id.trim();
    if (!target) return undefined;
    const all = this.scanUswlFiles();
    const exact = all.find((item) => item.collection.id === target);
    if (exact) return exact;
    const slug = slugify(target, '');
    if (slug) {
      return all.find((item) => item.filePath === `${LINKS_DIR}/${slug}.uswl`);
    }
    return undefined;
  }

  private listMarkdownDir(relDir: string): SearchArtifactFileEntry[] {
    const entries = this.vault.listDir(relDir);
    const items: SearchArtifactFileEntry[] = [];
    for (const entry of entries) {
      if (entry.type !== 'file' || !entry.name.toLowerCase().endsWith('.md')) continue;
      items.push({
        name: entry.name,
        relPath: entry.relPath,
        mtimeMs: typeof entry.mtimeMs === 'number' ? Math.floor(entry.mtimeMs) : 0,
      });
    }
    items.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
    return items;
  }

  public listArtifacts(): SearchArtifactsListResult {
    let uswlEntries = this.scanUswlFiles();
    if (uswlEntries.length === 0) {
      uswlEntries = [this.seedDefaultCollection()];
    }
    const links = uswlEntries
      .map((entry) => entry.collection)
      .sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));

    const snapshots = this.listMarkdownDir(SNAPSHOTS_DIR);
    const extracts = this.listMarkdownDir(EXTRACTS_DIR);

    return { links, snapshots, extracts };
  }

  public upsertUswl(input: UswlUpsertInput): UswlMutationResult {
    const rawCol = input.collection;
    if (!rawCol || typeof rawCol !== 'object') {
      throw new Error('Parameter `collection` must be an object');
    }
    const name = typeof rawCol.name === 'string' ? rawCol.name.trim() : '';
    if (!name) {
      throw new Error('Collection `name` must be a non-empty string');
    }

    const id =
      typeof rawCol.id === 'string' && rawCol.id.trim().length > 0
        ? rawCol.id.trim()
        : slugify(name, 'collection');
    const description =
      typeof rawCol.description === 'string' && rawCol.description.trim().length > 0
        ? rawCol.description.trim()
        : undefined;

    const now = Date.now();
    const existing = this.findCollectionById(id);

    const normalizedLinks: UswlLinkItem[] = [];
    if (Array.isArray(rawCol.links)) {
      for (const link of rawCol.links) {
        if (!link || typeof link !== 'object') continue;
        const parsedUrl = assertHttpUrl(link.url);
        const title = typeof link.title === 'string' ? link.title.trim() : '';
        if (!title) {
          throw new Error('Link `title` must be a non-empty string');
        }
        const note =
          typeof link.note === 'string' && link.note.trim().length > 0
            ? link.note.trim()
            : undefined;
        const tags = normalizeTags(link.tags);
        normalizedLinks.push({
          id:
            typeof link.id === 'string' && link.id.trim().length > 0
              ? link.id.trim()
              : makeLinkId(),
          url: parsedUrl.toString(),
          title,
          ...(note ? { note } : {}),
          ...(tags ? { tags } : {}),
          addedAt:
            typeof link.addedAt === 'number' && Number.isFinite(link.addedAt)
              ? link.addedAt
              : now,
        });
      }
    } else if (existing) {
      normalizedLinks.push(...existing.collection.links);
    }

    const collection: UswlCollection = {
      kind: 'unisearch.weblinks',
      version: 1,
      id,
      name,
      ...(description ? { description } : {}),
      links: normalizedLinks,
      updatedAt: now,
    };

    const filePath = existing?.filePath ?? `${LINKS_DIR}/${slugify(id, 'collection')}.uswl`;
    this.writeCollection(filePath, collection);
    return { collection, filePath };
  }

  public addUswlLink(input: UswlAddLinkInput): UswlMutationResult {
    const collectionId = (input.collectionId ?? '').trim();
    if (!collectionId) {
      throw new Error('Parameter `collectionId` must be a non-empty string');
    }
    if (!input.link || typeof input.link !== 'object') {
      throw new Error('Parameter `link` must be an object');
    }
    const parsedUrl = assertHttpUrl(input.link.url);
    const title = typeof input.link.title === 'string' ? input.link.title.trim() : '';
    if (!title) {
      throw new Error('Link `title` must be a non-empty string');
    }

    let found = this.findCollectionById(collectionId);
    if (!found && collectionId === DEFAULT_COLLECTION_ID && this.scanUswlFiles().length === 0) {
      found = this.seedDefaultCollection();
    }
    if (!found) {
      throw new Error(`Collection not found: ${collectionId}`);
    }

    const note =
      typeof input.link.note === 'string' && input.link.note.trim().length > 0
        ? input.link.note.trim()
        : undefined;
    const tags = normalizeTags(input.link.tags);
    const now = Date.now();

    const newItem: UswlLinkItem = {
      id: makeLinkId(),
      url: parsedUrl.toString(),
      title,
      ...(note ? { note } : {}),
      ...(tags ? { tags } : {}),
      addedAt: now,
    };

    const updated: UswlCollection = {
      ...found.collection,
      links: [...found.collection.links, newItem],
      updatedAt: now,
    };
    this.writeCollection(found.filePath, updated);
    return { collection: updated, filePath: found.filePath };
  }

  public removeUswlLink(input: UswlRemoveLinkInput): UswlMutationResult {
    const collectionId = (input.collectionId ?? '').trim();
    const linkId = (input.linkId ?? '').trim();
    if (!collectionId) {
      throw new Error('Parameter `collectionId` must be a non-empty string');
    }
    if (!linkId) {
      throw new Error('Parameter `linkId` must be a non-empty string');
    }

    const found = this.findCollectionById(collectionId);
    if (!found) {
      throw new Error(`Collection not found: ${collectionId}`);
    }

    const updated: UswlCollection = {
      ...found.collection,
      links: found.collection.links.filter((item) => item.id !== linkId),
      updatedAt: Date.now(),
    };
    this.writeCollection(found.filePath, updated);
    return { collection: updated, filePath: found.filePath };
  }

  public deleteUswl(input: UswlDeleteInput): UswlDeleteResult {
    const id = (input.id ?? '').trim();
    if (!id) {
      throw new Error('Parameter `id` must be a non-empty string');
    }
    const found = this.findCollectionById(id);
    if (!found) {
      return { ok: false };
    }
    const deleted = this.vault.deleteIfExists(found.filePath);
    return { ok: deleted };
  }

  public saveSnapshot(input: SearchSnapshotSaveInput): SearchSnapshotSaveResult {
    const parsedUrl = assertHttpUrl(input.url);
    const normalizedUrl = parsedUrl.toString();
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!title) {
      throw new Error('Snapshot `title` must be a non-empty string');
    }
    if (typeof input.content !== 'string') {
      throw new Error('Snapshot `content` must be a string');
    }
    const kind = input.kind;
    if (kind !== 'snapshot' && kind !== 'extract') {
      throw new Error("Snapshot `kind` must be 'snapshot' or 'extract'");
    }

    const dir = kind === 'extract' ? EXTRACTS_DIR : SNAPSHOTS_DIR;
    const suffix = kind === 'extract' ? '.extract.md' : '.snap.md';
    const slug = slugify(title, kind === 'extract' ? 'extract' : 'snapshot');
    const filePath = `${dir}/${slug}${suffix}`;

    const trimmedContent = input.content.trim();
    const body = trimmedContent.startsWith('---')
      ? `${trimmedContent}\n`
      : [
          '---',
          `title: ${escapeYamlString(title)}`,
          `url: ${escapeYamlString(normalizedUrl)}`,
          `kind: ${kind}`,
          `savedAt: ${escapeYamlString(new Date().toISOString())}`,
          '---',
          '',
          trimmedContent,
          '',
        ].join('\n');

    this.vault.writeTextAtomic(filePath, body);
    return { filePath };
  }
}
