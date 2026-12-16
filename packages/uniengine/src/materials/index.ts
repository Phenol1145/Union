/**
 * UniMaterials — 复合原料库子引擎（MaterialsSubengine）
 *
 * 严格遵循 DESCRIPTION.md 副作用边界（零裸 node:fs、零裸 fetch）：
 * - 存储与图谱索引：`DbKernel` + `PointerKernel`
 * - 受控工作区文件：`VaultKernel`
 * - 网络请求：`WebKernel` / `QuoteSubengine`
 * - 终端产物写入：宿主注入 `ProductFileWriter`
 */
import type { EngineKernels } from '../kernels/index.js';
import { MaterialsBridge } from './bridge.js';
import {
  MaterialsPipeline,
  assertSafeProductRelPath,
  inferAssetFromPath,
  parseBibtexEntries,
  parseRisEntries,
} from './ingest.js';
import {
  MaterialsStore,
  assertSafeReadOnlySql,
  computeMaterialCanonicalHash,
  normalizeCreators,
  normalizeTagSlug,
} from './store.js';
import type {
  MaterialAnnotateInput,
  MaterialAnnotationRecord,
  MaterialAttachInput,
  MaterialAttachmentRecord,
  MaterialCollectionCreateInput,
  MaterialCollectionRecord,
  MaterialCollectionTreeNode,
  MaterialCollectionUpdateInput,
  MaterialExportAnnotationsInput,
  MaterialExportAnnotationsResult,
  MaterialExportBibliographyInput,
  MaterialExportBibliographyResult,
  MaterialImportFolderInput,
  MaterialImportFolderResult,
  MaterialIngestInput,
  MaterialIngestResult,
  MaterialItemDetail,
  MaterialItemRecord,
  MaterialListAnnotationsInput,
  MaterialListInput,
  MaterialMigrateLegacyInput,
  MaterialMigrateLegacyResult,
  MaterialSearchInput,
  MaterialSmartCollectionCreateInput,
  MaterialSmartCollectionEvalResult,
  MaterialSmartCollectionRecord,
  MaterialSyncZoteroInput,
  MaterialSyncZoteroResult,
  MaterialTagCreateInput,
  MaterialTagRecord,
  MaterialTagTreeNode,
  MaterialTagUpdateInput,
  MaterialUpdateMetaInput,
  MaterialsInfoResult,
  MaterialsSubengineOptions,
} from './types.js';

export * from './types.js';
export {
  MaterialsStore,
  assertSafeReadOnlySql,
  computeMaterialCanonicalHash,
  materialFileAlias,
  normalizeCreators,
  normalizeTagSlug,
} from './store.js';
export {
  MaterialsPipeline,
  assertSafeProductRelPath,
  inferAssetFromPath,
  parseBibtexEntries,
  parseRisEntries,
} from './ingest.js';
export { MaterialsBridge, MATERIALS_LEGACY_MIGRATED_META_KEY } from './bridge.js';

export class MaterialsSubengine {
  public readonly kernels: EngineKernels;
  public readonly store: MaterialsStore;
  public readonly pipeline: MaterialsPipeline;
  public readonly bridge: MaterialsBridge;
  public readonly materialsRoot: string;
  public readonly workspaceRoot: string;
  public readonly productRoot: string;

  constructor(options: MaterialsSubengineOptions) {
    this.kernels = options.kernels;
    this.materialsRoot = options.materialsRoot ?? options.materialStorage?.materialsRoot ?? '';
    this.workspaceRoot = options.workspaceRoot ?? options.kernels.vault.vaultRoot;
    this.productRoot = options.productRoot ?? '';
    this.store = new MaterialsStore(options.kernels, options.quote, options.materialStorage);
    this.pipeline = new MaterialsPipeline(
      options.kernels,
      this.store,
      options.quote,
      options.writeProductFile,
      options.zoteroAdapter,
      options.materialStorage
    );
    this.bridge = new MaterialsBridge(
      options.kernels,
      this.store,
      this.pipeline,
      options.quote,
      options.datasetStore
    );
  }

  public info(): MaterialsInfoResult {
    return {
      materialsRoot: this.materialsRoot,
      workspaceRoot: this.workspaceRoot,
      productRoot: this.productRoot,
      exists: this.store.materialStorage?.rootExists?.() ?? Boolean(this.materialsRoot),
      counts: this.store.getCounts(),
    };
  }

  public async ingest(input: MaterialIngestInput): Promise<MaterialIngestResult> {
    return await this.pipeline.ingest(input);
  }

  public list(options?: MaterialListInput): MaterialItemRecord[] {
    return this.store.list(options);
  }

  public search(options?: MaterialSearchInput): MaterialItemRecord[] {
    return this.store.search(options);
  }

  public get(idOrAlias: string): MaterialItemDetail | null {
    return this.store.get(idOrAlias);
  }

  public updateMeta(input: MaterialUpdateMetaInput): MaterialItemRecord {
    return this.store.updateMeta(input);
  }

  public delete(idOrAlias: string): { id: string; deleted: boolean } {
    return this.store.delete(idOrAlias);
  }

  public attach(input: MaterialAttachInput): MaterialAttachmentRecord {
    return this.store.attach(input);
  }

  public annotate(input: MaterialAnnotateInput): MaterialAnnotationRecord {
    return this.store.annotate(input);
  }

  public listAnnotations(input?: MaterialListAnnotationsInput): MaterialAnnotationRecord[] {
    return this.store.listAnnotations(input);
  }

  public deleteAnnotation(annotationId: string): { id: string; deleted: boolean } {
    return this.store.deleteAnnotation(annotationId);
  }

  public exportBibliography(
    input: MaterialExportBibliographyInput
  ): MaterialExportBibliographyResult {
    return this.pipeline.exportBibliography(input);
  }

  public exportAnnotationsProduct(
    input?: MaterialExportAnnotationsInput
  ): MaterialExportAnnotationsResult {
    return this.pipeline.exportAnnotationsProduct(input);
  }

  public async importFolder(
    input?: MaterialImportFolderInput
  ): Promise<MaterialImportFolderResult> {
    return await this.pipeline.importFolder(input);
  }

  public async syncZotero(input?: MaterialSyncZoteroInput): Promise<MaterialSyncZoteroResult> {
    return await this.pipeline.syncZotero(input);
  }

  public migrateLegacyDatasets(
    input?: MaterialMigrateLegacyInput
  ): MaterialMigrateLegacyResult {
    return this.bridge.migrateLegacyDatasets(input);
  }

  public tagCreate(input: MaterialTagCreateInput): MaterialTagRecord {
    return this.store.tagCreate(input);
  }

  public tagUpdate(input: MaterialTagUpdateInput): MaterialTagRecord {
    return this.store.tagUpdate(input);
  }

  public tagDelete(idOrSlug: string): { id: string; deleted: boolean } {
    return this.store.tagDelete(idOrSlug);
  }

  public tagAssign(input: {
    itemId: string;
    tagIdsOrSlugs: string[];
    createIfMissing?: boolean;
  }): MaterialItemRecord {
    return this.store.tagAssign(input);
  }

  public tagUnassign(input: {
    itemId: string;
    tagIdsOrSlugs: string[];
  }): MaterialItemRecord {
    return this.store.tagUnassign(input);
  }

  public tagTree(): MaterialTagTreeNode[] {
    return this.store.tagTree();
  }

  public collectionCreate(input: MaterialCollectionCreateInput): MaterialCollectionRecord {
    return this.store.collectionCreate(input);
  }

  public collectionUpdate(input: MaterialCollectionUpdateInput): MaterialCollectionRecord {
    return this.store.collectionUpdate(input);
  }

  public collectionDelete(id: string): { id: string; deleted: boolean } {
    return this.store.collectionDelete(id);
  }

  public collectionAddItems(input: {
    collectionId: string;
    itemIds: string[];
  }): MaterialCollectionRecord {
    return this.store.collectionAddItems(input);
  }

  public collectionRemoveItems(input: {
    collectionId: string;
    itemIds: string[];
  }): MaterialCollectionRecord {
    return this.store.collectionRemoveItems(input);
  }

  public collectionTree(): MaterialCollectionTreeNode[] {
    return this.store.collectionTree();
  }

  public smartCollectionCreate(
    input: MaterialSmartCollectionCreateInput
  ): MaterialSmartCollectionRecord {
    return this.store.smartCollectionCreate(input);
  }

  public smartCollectionDelete(id: string): { id: string; deleted: boolean } {
    return this.store.smartCollectionDelete(id);
  }

  public smartCollectionEval(id: string): MaterialSmartCollectionEvalResult {
    const res = this.store.smartCollectionEval(id);
    return {
      collection: res.smartCollection,
      items: res.items,
      count: res.total,
    };
  }
}
