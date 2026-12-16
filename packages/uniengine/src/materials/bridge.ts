/**
 * UniMaterials Legacy Bridge — 存量 QuoteSubengine 与 KernelDatasetStore 兼容桥接层
 *
 * 严格遵循 DESCRIPTION.md 副作用边界：零裸 node:fs、零裸 fetch。
 */
import { KernelDatasetStore, type DatasetRecord } from '../dataset/index.js';
import type { EngineKernels, PointerNode } from '../kernels/index.js';
import { QUOTE_EXCERPT_KIND, QUOTE_PAPER_KIND, type QuoteSubengine } from '../quote/index.js';
import type { MaterialsPipeline } from './ingest.js';
import type { MaterialsStore } from './store.js';
import {
  MATERIAL_ASSET_TYPES,
  type MaterialAssetType,
  type MaterialMigrateLegacyInput,
  type MaterialMigrateLegacyResult,
} from './types.js';

export const MATERIALS_LEGACY_MIGRATED_META_KEY = 'materials.migrated_legacy_refs';

export type LegacyDatasetCategory = 'literature' | 'web' | 'materials';

const DEFAULT_LEGACY_CATEGORIES: readonly LegacyDatasetCategory[] = [
  'literature',
  'web',
  'materials',
];

export interface LegacyBridgedSnapshot {
  quotePapers: PointerNode[];
  quoteExcerpts: PointerNode[];
  datasets: DatasetRecord[];
}

interface RawNodeRow {
  id: string;
  kind: string;
  label: string;
  props_json: string;
  content_hash: string | null;
  canonical_hash: string | null;
  created_at: number;
  updated_at: number;
}

function parseNodeRow(row: RawNodeRow): PointerNode {
  let props: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.props_json);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      props = parsed as Record<string, unknown>;
    }
  } catch {
    props = {};
  }
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    props,
    contentHash: row.content_hash ?? null,
    canonicalHash: row.canonical_hash ?? null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export class MaterialsBridge {
  private readonly datasetStore: KernelDatasetStore;

  constructor(
    private readonly kernels: EngineKernels,
    private readonly store: MaterialsStore,
    private readonly pipeline: MaterialsPipeline,
    private readonly quote?: QuoteSubengine,
    datasetStore?: KernelDatasetStore
  ) {
    this.datasetStore = datasetStore ?? new KernelDatasetStore(kernels);
  }

  /** 双读取视图：列出存量 quote.paper / quote.excerpt 与遗留 dataset.{literature,web,materials} 记录 */
  public listLegacyRecords(
    categories: readonly LegacyDatasetCategory[] = DEFAULT_LEGACY_CATEGORIES
  ): LegacyBridgedSnapshot {
    const quotePaperRows = this.kernels.db.sqlQuery<RawNodeRow>(
      `SELECT id, kind, label, props_json, content_hash, canonical_hash, created_at, updated_at
       FROM nodes WHERE kind = ? ORDER BY created_at ASC`,
      [QUOTE_PAPER_KIND]
    );
    const quoteExcerptRows = this.kernels.db.sqlQuery<RawNodeRow>(
      `SELECT id, kind, label, props_json, content_hash, canonical_hash, created_at, updated_at
       FROM nodes WHERE kind = ? ORDER BY created_at ASC`,
      [QUOTE_EXCERPT_KIND]
    );

    const datasets: DatasetRecord[] = [];
    for (const cat of categories) {
      for (const rec of this.datasetStore.listEntries(cat)) {
        datasets.push(rec);
      }
    }

    return {
      quotePapers: quotePaperRows.map(parseNodeRow),
      quoteExcerpts: quoteExcerptRows.map(parseNodeRow),
      datasets,
    };
  }

  /**
   * 幂等迁移 KernelDatasetStore 历史桶（literature / web / materials，含 Zotero papers）至 material.item。
   */
  public migrateLegacyDatasets(
    input: MaterialMigrateLegacyInput = {}
  ): MaterialMigrateLegacyResult {
    const categories: LegacyDatasetCategory[] =
      input.categories && input.categories.length > 0
        ? input.categories.filter((c): c is LegacyDatasetCategory =>
            (DEFAULT_LEGACY_CATEGORIES as readonly string[]).includes(c)
          )
        : [...DEFAULT_LEGACY_CATEGORIES];

    const existingRefsRaw = this.kernels.db.getMeta<string[]>(MATERIALS_LEGACY_MIGRATED_META_KEY);
    const migratedRefs = new Set<string>(Array.isArray(existingRefsRaw) ? existingRefsRaw : []);

    let migrated = 0;
    let skipped = 0;
    const itemIds: string[] = [];

    const markAndCount = (legacyRef: string, itemId: string): void => {
      migratedRefs.add(legacyRef);
      migrated += 1;
      itemIds.push(itemId);
    };

    const alreadyMigrated = (legacyRef: string): boolean =>
      migratedRefs.has(legacyRef) || this.store.findItemByLegacyRef(legacyRef) !== null;

    for (const category of categories) {
      const entries = this.datasetStore.listEntries(category);
      for (const entry of entries) {
        const obj =
          entry.data && typeof entry.data === 'object' && !Array.isArray(entry.data)
            ? (entry.data as Record<string, unknown>)
            : {};
        const meta =
          obj.meta && typeof obj.meta === 'object' && !Array.isArray(obj.meta)
            ? (obj.meta as Record<string, unknown>)
            : {};
        const payload =
          obj.payload && typeof obj.payload === 'object' && !Array.isArray(obj.payload)
            ? (obj.payload as Record<string, unknown>)
            : obj;
        const metaTags = Array.isArray(meta.tags) ? meta.tags.map(String) : [];

        if (category === 'literature' && entry.id === 'papers' && Array.isArray(payload.papers)) {
          for (const rawPaper of payload.papers as Array<Record<string, unknown>>) {
            const zKey =
              typeof rawPaper.zoteroKey === 'string' && rawPaper.zoteroKey
                ? rawPaper.zoteroKey
                : typeof rawPaper.id === 'string'
                  ? rawPaper.id
                  : '';
            const title =
              typeof rawPaper.title === 'string' && rawPaper.title.trim()
                ? rawPaper.title.trim()
                : 'Untitled Paper';
            const legacyRef = `literature/papers:${zKey || title}`;
            if (alreadyMigrated(legacyRef)) {
              skipped += 1;
              continue;
            }
            const sourceKey = zKey ? `zotero:${zKey}` : undefined;
            const paperTags = Array.isArray(rawPaper.tags) ? rawPaper.tags.map(String) : [];
            const res = this.pipeline.upsertPaperMaterial(
              {
                title,
                authors: Array.isArray(rawPaper.creators) ? rawPaper.creators.map(String) : [],
                year: typeof rawPaper.year === 'number' ? rawPaper.year : undefined,
                venue:
                  typeof rawPaper.publicationTitle === 'string'
                    ? rawPaper.publicationTitle
                    : undefined,
                itemType:
                  typeof rawPaper.itemType === 'string' ? rawPaper.itemType : 'journalArticle',
                doi: typeof rawPaper.doi === 'string' ? rawPaper.doi : undefined,
                url: typeof rawPaper.url === 'string' ? rawPaper.url : undefined,
                abstract: typeof rawPaper.abstract === 'string' ? rawPaper.abstract : undefined,
                citeKey: typeof rawPaper.citekey === 'string' ? rawPaper.citekey : undefined,
                tags: Array.from(new Set([...paperTags, ...metaTags])),
                sourceKey,
              },
              {
                triageStatus: 'curated',
                sourceKey,
                customFields: {
                  legacyRef,
                  legacyCategory: category,
                  legacyDatasetId: entry.id,
                  zoteroKey: zKey || undefined,
                  zoteroAttachments: Array.isArray(rawPaper.attachments)
                    ? rawPaper.attachments
                    : undefined,
                },
              }
            );
            if (Array.isArray(rawPaper.collections)) {
              for (const colName of rawPaper.collections.map(String)) {
                if (!colName.trim()) continue;
                const col = this.store.findOrCreateCollectionByName(colName);
                this.store.collectionAddItems({
                  collectionId: col.id,
                  itemIds: [res.item.id],
                });
              }
            }
            if (Array.isArray(rawPaper.clips)) {
              for (const clip of rawPaper.clips as Array<Record<string, unknown>>) {
                const quoteText = typeof clip.quote === 'string' ? clip.quote.trim() : '';
                if (!quoteText) continue;
                this.store.annotate({
                  materialId: res.item.id,
                  quoteText,
                  note: typeof clip.note === 'string' ? clip.note : undefined,
                  tags: Array.isArray(clip.tags) ? clip.tags.map(String) : [],
                });
              }
            }
            markAndCount(legacyRef, res.item.id);
          }
          continue;
        }

        const legacyRef = `${category}/${entry.id}`;
        if (alreadyMigrated(legacyRef)) {
          skipped += 1;
          continue;
        }

        if (category === 'literature') {
          const citation =
            payload.citation && typeof payload.citation === 'object' && !Array.isArray(payload.citation)
              ? (payload.citation as Record<string, unknown>)
              : {};
          const title =
            (typeof citation.title === 'string' && citation.title.trim()) ||
            (typeof meta.title === 'string' && meta.title.trim()) ||
            entry.name;
          const res = this.pipeline.upsertPaperMaterial(
            {
              title,
              authors: Array.isArray(citation.authors) ? citation.authors.map(String) : [],
              year: typeof citation.year === 'number' ? citation.year : undefined,
              venue: typeof citation.venue === 'string' ? citation.venue : undefined,
              doi: typeof citation.doi === 'string' ? citation.doi : undefined,
              url: typeof citation.url === 'string' ? citation.url : undefined,
              tags: metaTags,
            },
            {
              triageStatus: 'curated',
              customFields: { legacyRef, legacyCategory: category, legacyDatasetId: entry.id },
            }
          );
          if (Array.isArray(payload.clips)) {
            for (const clip of payload.clips as Array<Record<string, unknown>>) {
              const quoteText =
                typeof clip.quote === 'string'
                  ? clip.quote.trim()
                  : typeof clip.quoteText === 'string'
                    ? clip.quoteText.trim()
                    : '';
              if (!quoteText) continue;
              this.store.annotate({
                materialId: res.item.id,
                quoteText,
                note: typeof clip.note === 'string' ? clip.note : undefined,
                locator:
                  typeof clip.page === 'number' ? { page: clip.page, quoteText } : undefined,
                tags: Array.isArray(clip.tags) ? clip.tags.map(String) : [],
              });
            }
          }
          markAndCount(legacyRef, res.item.id);
        } else if (category === 'web') {
          const title =
            (typeof payload.title === 'string' && payload.title.trim()) ||
            (typeof meta.title === 'string' && meta.title.trim()) ||
            entry.name;
          const sourceUrl =
            typeof payload.url === 'string'
              ? payload.url
              : typeof payload.sourceUrl === 'string'
                ? payload.sourceUrl
                : undefined;
          const { item } = this.store.upsertItem({
            assetType: 'webpage',
            title,
            triageStatus: 'curated',
            sourceUrl,
            customFields: {
              legacyRef,
              legacyCategory: category,
              legacyDatasetId: entry.id,
              legacyPayload: payload,
            },
          });
          if (metaTags.length > 0) {
            this.store.tagAssign({
              itemId: item.id,
              tagIdsOrSlugs: metaTags,
              createIfMissing: true,
            });
          }
          markAndCount(legacyRef, item.id);
        } else {
          // category === 'materials'
          const title =
            (typeof payload.title === 'string' && payload.title.trim()) ||
            (typeof meta.title === 'string' && meta.title.trim()) ||
            entry.name;
          const rawAsset = typeof payload.assetType === 'string' ? payload.assetType : 'document';
          const assetType: MaterialAssetType = (MATERIAL_ASSET_TYPES as readonly string[]).includes(
            rawAsset
          )
            ? (rawAsset as MaterialAssetType)
            : 'document';
          const sourceUrl =
            typeof payload.url === 'string'
              ? payload.url
              : typeof payload.sourceUrl === 'string'
                ? payload.sourceUrl
                : undefined;
          const vaultRelPath =
            typeof payload.vaultRelPath === 'string' ? payload.vaultRelPath : undefined;
          const { item } = this.store.upsertItem({
            assetType,
            title,
            triageStatus: 'curated',
            sourceUrl,
            vaultRelPath,
            customFields: {
              legacyRef,
              legacyCategory: category,
              legacyDatasetId: entry.id,
              legacyPayload: payload,
            },
          });
          if (metaTags.length > 0) {
            this.store.tagAssign({
              itemId: item.id,
              tagIdsOrSlugs: metaTags,
              createIfMissing: true,
            });
          }
          markAndCount(legacyRef, item.id);
        }
      }
    }

    this.kernels.db.setMeta(MATERIALS_LEGACY_MIGRATED_META_KEY, Array.from(migratedRefs));

    return {
      migrated,
      skipped,
      itemIds,
    };
  }
}
