/**
 * UniMaterials — 复合原料库管理器领域类型契约
 *
 * 严格遵循零裸 `node:fs` / 零裸 `fetch` 副作用边界。
 */
import type { PointerNode } from '../kernels/index.js';
import type { KernelDatasetStore, ZoteroPaperSource } from '../dataset/index.js';
import type { EngineKernels } from '../kernels/index.js';
import type { QuoteSubengine } from '../quote/index.js';

export const MATERIAL_ITEM_KIND = 'material.item' as const;
export const MATERIAL_ATTACHMENT_KIND = 'material.attachment' as const;
export const MATERIAL_ANNOTATION_KIND = 'material.annotation' as const;
export const MATERIAL_TAG_KIND = 'material.tag' as const;
export const MATERIAL_COLLECTION_KIND = 'material.collection' as const;
export const MATERIAL_SMART_COLLECTION_KIND = 'material.smart_collection' as const;

export const MATERIAL_HAS_TAG_REL = 'HAS_TAG' as const;
export const MATERIAL_SUBTAG_OF_REL = 'SUBTAG_OF' as const;
export const MATERIAL_BACKED_BY_REL = 'BACKED_BY' as const;
export const MATERIAL_ANNOTATES_REL = 'ANNOTATES' as const;
export const MATERIAL_BRIDGES_QUOTE_REL = 'BRIDGES_QUOTE' as const;
export const MATERIAL_MIRRORS_EXCERPT_REL = 'MIRRORS_EXCERPT' as const;

export const MATERIAL_ASSET_TYPES = [
  'paper',
  'image',
  'video',
  'audio',
  'pdf',
  'webpage',
  'code',
  'document',
  'font',
  'archive',
  'other',
] as const;

export type MaterialAssetType = (typeof MATERIAL_ASSET_TYPES)[number];

export const MATERIAL_TRIAGE_STATUSES = ['inbox', 'curated', 'archived'] as const;

export type MaterialTriageStatus = (typeof MATERIAL_TRIAGE_STATUSES)[number];

export const MATERIAL_ATTACHMENT_ROLES = [
  'primary',
  'supplement',
  'transcript',
  'thumbnail',
  'snapshot',
] as const;

export type MaterialAttachmentRole = (typeof MATERIAL_ATTACHMENT_ROLES)[number];

export interface MaterialCreator {
  name: string;
  role?: string;
  affiliation?: string;
  orcid?: string;
}

export interface MaterialAnnotationLocator {
  page?: number;
  quoteText?: string;
  rect?: [number, number, number, number];
  timestampMs?: number;
}

export interface MaterialAttachmentRecord {
  id: string;
  pointerId?: string;
  materialId: string;
  role: MaterialAttachmentRole;
  label: string;
  mimeType?: string;
  vaultRelPath?: string;
  materialsRelPath?: string;
  sourceUrl?: string;
  byteSize?: number;
  contentHash?: string | null;
  vaultPointerId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface MaterialAnnotationRecord {
  id: string;
  pointerId?: string;
  materialId: string;
  targetAttachmentId?: string;
  quoteText?: string;
  note?: string;
  locator?: MaterialAnnotationLocator;
  color?: string;
  tags: string[];
  quoteExcerptId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface MaterialTagRecord {
  id: string;
  slug: string;
  name: string;
  parentTagId?: string;
  aliases: string[];
  color?: string;
  group?: string;
  description?: string;
  createdAt: number;
  updatedAt: number;
}

export interface MaterialTagTreeNode extends MaterialTagRecord {
  children: MaterialTagTreeNode[];
}

export interface MaterialCollectionRecord {
  id: string;
  pointerId?: string;
  name: string;
  description?: string;
  icon?: string;
  sortOrder?: number;
  parentCollectionId?: string;
  itemIds: string[];
  createdAt: number;
  updatedAt: number;
}

export interface MaterialCollectionTreeNode extends MaterialCollectionRecord {
  children: MaterialCollectionTreeNode[];
}

export interface MaterialFilterAst {
  query?: string;
  assetTypes?: MaterialAssetType[];
  triageStatuses?: MaterialTriageStatus[];
  tagSlugs?: string[];
  includeSubtags?: boolean;
  collectionId?: string;
  vaultDir?: string;
  minRating?: number;
  yearFrom?: number;
  yearTo?: number;
}

export type MaterialSmartCollectionMode = 'ast' | 'sql' | 'cypher';

export interface MaterialSmartCollectionRecord {
  id: string;
  pointerId: string;
  name: string;
  description?: string;
  filterAst: MaterialFilterAst;
  mode: MaterialSmartCollectionMode;
  compiledQuery?: string;
  createdAt: number;
  updatedAt: number;
}

export interface MaterialItemRecord {
  pointerId: string;
  id: string;
  assetType: MaterialAssetType;
  title: string;
  triageStatus: MaterialTriageStatus;
  rating: number;
  creators: MaterialCreator[];
  year?: number;
  venue?: string;
  doi?: string;
  arxivId?: string;
  sourceUrl?: string;
  vaultRelPath?: string;
  materialsRelPath?: string;
  mimeType?: string;
  byteSize?: number;
  contentHash?: string | null;
  canonicalHash?: string | null;
  customFields: Record<string, unknown>;
  tags: MaterialTagRecord[];
  collectionIds: string[];
  attachments: MaterialAttachmentRecord[];
  annotations: MaterialAnnotationRecord[];
  quotePaperId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface MaterialItemDetail extends MaterialItemRecord {
  whereUsed: PointerNode[];
}

export type MaterialIngestSourceType =
  | 'file'
  | 'url'
  | 'doi'
  | 'arxiv'
  | 'bibtex'
  | 'ris'
  | 'text'
  | 'zotero';

export interface MaterialIngestInput {
  sourceType: MaterialIngestSourceType;
  payload: string;
  title?: string;
  assetType?: MaterialAssetType;
  collectionId?: string;
  tags?: string[];
  triageStatus?: MaterialTriageStatus;
  meta?: Record<string, unknown>;
}

export interface MaterialIngestResult {
  item: MaterialItemRecord;
  items: MaterialItemRecord[];
  created: boolean;
  deduplicated: boolean;
  clusterMatches: MaterialItemRecord[];
  warning?: string;
}

export interface MaterialListOptions {
  assetType?: MaterialAssetType;
  triageStatus?: MaterialTriageStatus;
  collectionId?: string;
  vaultDir?: string;
  minRating?: number;
  yearFrom?: number;
  yearTo?: number;
  sortBy?: 'createdAt' | 'updatedAt' | 'title' | 'rating' | 'year';
  sortDir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

export type MaterialListInput = MaterialListOptions;

export interface MaterialSearchOptions extends MaterialFilterAst {
  sortBy?: 'createdAt' | 'updatedAt' | 'title' | 'rating' | 'year';
  sortDir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

export type MaterialSearchInput = MaterialSearchOptions;

export interface MaterialUpdateMetaInput {
  id: string;
  title?: string;
  assetType?: MaterialAssetType;
  triageStatus?: MaterialTriageStatus;
  rating?: number;
  creators?: Array<MaterialCreator | string>;
  year?: number | null;
  venue?: string | null;
  doi?: string | null;
  arxivId?: string | null;
  sourceUrl?: string | null;
  customFields?: Record<string, unknown>;
  replaceCustomFields?: boolean;
}

export interface MaterialAttachInput {
  materialId: string;
  role?: MaterialAttachmentRole;
  label?: string;
  mimeType?: string;
  vaultRelPath?: string;
  materialsRelPath?: string;
  sourceUrl?: string;
  contentText?: string;
  contentBase64?: string;
}

export interface MaterialAnnotateInput {
  materialId: string;
  targetAttachmentId?: string;
  quoteText?: string;
  note?: string;
  locator?: MaterialAnnotationLocator;
  color?: string;
  tags?: string[];
}

export interface MaterialListAnnotationsOptions {
  materialId?: string;
  targetAttachmentId?: string;
  query?: string;
  limit?: number;
}

export type MaterialListAnnotationsInput = MaterialListAnnotationsOptions;

export interface MaterialTagCreateInput {
  name: string;
  slug?: string;
  parentTagId?: string;
  aliases?: string[];
  color?: string;
  group?: string;
  description?: string;
}

export interface MaterialTagUpdateInput {
  idOrSlug: string;
  name?: string;
  slug?: string;
  parentTagId?: string | null;
  aliases?: string[];
  color?: string | null;
  group?: string | null;
  description?: string | null;
}

export interface MaterialCollectionCreateInput {
  name: string;
  description?: string;
  icon?: string;
  sortOrder?: number;
  parentCollectionId?: string;
}

export interface MaterialCollectionUpdateInput {
  id: string;
  name?: string;
  description?: string | null;
  icon?: string | null;
  sortOrder?: number;
  parentCollectionId?: string | null;
}

export interface MaterialSmartCollectionCreateInput {
  name: string;
  description?: string;
  filterAst?: MaterialFilterAst;
  mode?: MaterialSmartCollectionMode;
  compiledQuery?: string;
}

export interface MaterialSmartCollectionEvalResult {
  collection: MaterialSmartCollectionRecord;
  items: MaterialItemRecord[];
  count: number;
}

export type MaterialBibliographyFormat = 'bibtex' | 'csl-json' | 'ris' | 'markdown';

export interface MaterialExportBibliographyInput {
  itemIds?: string[];
  collectionId?: string;
  format: MaterialBibliographyFormat;
  outRelPath?: string;
  writeToProduct?: boolean;
}

export interface MaterialExportBibliographyResult {
  content: string;
  count: number;
  format: MaterialBibliographyFormat;
  outPath?: string;
  outRelPath?: string;
}

export type MaterialAnnotationsExportFormat = 'markdown' | 'json' | 'both';

export interface MaterialExportAnnotationsInput {
  materialId?: string;
  pdfPath?: string;
  format?: MaterialAnnotationsExportFormat;
  outRelPath?: string;
}

export interface MaterialExportAnnotationsResult {
  outPath: string;
  outRelPath: string;
  markdown: string;
  jsonPath?: string;
  jsonRelPath?: string;
  count: number;
}

export interface MaterialImportFolderInput {
  dirPath?: string;
  vaultSubdir?: string;
  materialsSubdir?: string;
  collectionId?: string;
  tags?: string[];
  recursive?: boolean;
}

export interface MaterialImportFolderResult {
  importedCount: number;
  createdCount: number;
  updatedCount: number;
  deduplicatedCount: number;
  items: MaterialItemRecord[];
}

export interface MaterialSyncZoteroInput {
  collection?: string;
  limit?: number;
}

export interface MaterialSyncZoteroResult {
  syncedCount: number;
  createdCount: number;
  updatedCount: number;
  mode: string;
  collection?: string;
  items: MaterialItemRecord[];
}

export interface MaterialMigrateLegacyInput {
  categories?: Array<'literature' | 'web' | 'materials'>;
}

export interface MaterialMigrateLegacyResult {
  migrated: number;
  skipped: number;
  itemIds: string[];
}

export interface ProductFileWriteResult {
  outRelPath: string;
  absPath: string;
  contentHash: string;
}

export type ProductFileWriter = (relPath: string, content: string) => ProductFileWriteResult;

export interface MaterialStorageFileInfo {
  relPath: string;
  bytes: Buffer;
  byteSize: number;
  contentHash: string;
}

export interface MaterialStorageWriteResult {
  relPath: string;
  absPath: string;
  byteSize: number;
  contentHash: string;
}

export interface MaterialStorageStat {
  relPath: string;
  isFile: boolean;
  isDirectory: boolean;
  size: number;
  mtimeMs: number;
}

export interface MaterialStorageListEntry {
  name: string;
  relPath: string;
  type: 'dir' | 'file';
  size?: number;
  mtimeMs?: number;
  contentHash?: string;
}

export interface MaterialStorageAdapter {
  readonly materialsRoot: string;
  exists(relPath: string): boolean;
  rootExists?(): boolean;
  stat(relPath: string): MaterialStorageStat | null;
  readMaterialFile(relPath: string): MaterialStorageFileInfo;
  writeMaterialBinary(relPath: string, data: Buffer): MaterialStorageWriteResult;
  writeMaterialText(relPath: string, content: string): MaterialStorageWriteResult;
  listMaterialsDir(subpath?: string, options?: { recursive?: boolean }): MaterialStorageListEntry[];
  computeFileHash(relPath: string): string;
  isInsideMaterialsRoot?(absPath: string): string | null;
}

export interface MaterialsInfoResult {
  materialsRoot: string;
  workspaceRoot: string;
  productRoot: string;
  exists: boolean;
  counts: {
    items: number;
    attachments: number;
    annotations: number;
    tags: number;
    collections: number;
    smartCollections: number;
  };
}

export interface MaterialsSubengineOptions {
  kernels: EngineKernels;
  quote?: QuoteSubengine;
  datasetStore?: KernelDatasetStore;
  writeProductFile?: ProductFileWriter;
  zoteroAdapter?: ZoteroPaperSource;
  materialsRoot?: string;
  workspaceRoot?: string;
  productRoot?: string;
  materialStorage?: MaterialStorageAdapter;
}
