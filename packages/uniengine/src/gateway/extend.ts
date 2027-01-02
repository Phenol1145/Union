/**
 * UniEngine Gateway 薄客户端服务端扩展命名空间
 *
 * 严格遵循 DESCRIPTION.md 副作用边界（零裸 node:fs 导入）：
 * - Vault 目录/移动/文件夹/重命名/源码切片 → `VaultKernel`
 * - 数据集 CRUD / 虚拟文件夹 / Zotero 文献同步 → `KernelDatasetStore`（`DB Kernel` + `Pointer Kernel` + `Vault Kernel`）
 * - Unicards 间隔重复记忆卡（`cards.*`）→ `UniCardsStore`（共享 `gateway.services.kernels`）
 * - 多知识库切换（`listVaults` / `switchVault` / `importFolder`）自动联动重建全部 Kernel 与子引擎实例。
 */
import * as os from 'node:os';
import * as path from 'node:path';
import { codeLines } from '@uni/unidataset';
import { isAlgorithmQueryFilter } from '@uni/unimap-engine';
import { queryPublicProblems } from '../algorithms/publicQuery.js';
import {
  isDatasetPage, isVirtualDatasetId, listVirtualDatasets, virtualDatasetPage,
} from '../algorithms/virtualDatasets.js';
import {
  DatasetStoreError,
  KERNEL_DATASET_CATEGORY_SET,
  KernelDatasetStore,
  ZoteroLocalAdapter,
  ZoteroUnavailableError,
  computeContentHash,
  sanitizeDatasetId,
  syncDatasetDbFiles,
} from '../dataset/index.js';
import { importFolderAsVault } from '../dataset/vaultIndex.js';
import {
  DbMemoryPersistenceAdapter,
  DshManagementError,
  DshManager,
  DshSlotManager,
  SessionMetaEngine,
  SessionMetaError,
  composeSessionSystemPrompt,
  getProviderEnvVars,
  listDshProvidersSummary,
  loadDshProviderCatalog,
  probeDshProvider,
  setDshCredential,
  type DshSlotId,
} from '../agents/index.js';
import {
  UniAnkiArtifactStore,
  createUniAnkiStore,
  type UniAnkiArtifactKind,
  type UniAnkiArtifactUpsertInput,
  type UniAnkiStore,
} from '../cards/index.js';
import { UniDatabase } from '../db/index.js';
import { UniVault, VaultRegistry } from '../vault/index.js';
import { StorageVfsResources } from '../storage/vfsResources.js';
import { SharedInstances } from '../unidit/sharedInstances.js';
import { mapDirectory, type VfsAction, type VfsMutation } from '../storage/vfs.js';
import { parseUmFile } from '../map/index.js';
import { mountOfficeNamespace, UniOfficeService } from '../office/index.js';
import { computeSha256, createEngineKernels, type EngineKernels } from '../kernels/index.js';
import {
  MaterialsStorageService,
  ProductExportService,
  resolveInstanceDirectories,
} from '../product/index.js';
import { QuoteSubengine } from '../quote/index.js';
import {
  MaterialsSubengine,
  assertSafeReadOnlySql,
  type MaterialAnnotateInput,
  type MaterialAssetType,
  type MaterialAttachInput,
  type MaterialBibliographyFormat,
  type MaterialCollectionCreateInput,
  type MaterialCollectionUpdateInput,
  type MaterialFilterAst,
  type MaterialIngestInput,
  type MaterialIngestSourceType,
  type MaterialListAnnotationsOptions,
  type MaterialListOptions,
  type MaterialSearchOptions,
  type MaterialSmartCollectionCreateInput,
  type MaterialTagCreateInput,
  type MaterialTagUpdateInput,
  type MaterialTriageStatus,
  type MaterialUpdateMetaInput,
} from '../materials/index.js';
import { LabService } from '../lab/index.js';
import { DesignSubengine } from '../design/index.js';
import { ManagerSubengine } from '../manager/index.js';
import { SearchSubengine } from '../search/index.js';
import { TimeSubengine } from '../time/index.js';
import { createSearchClipToMaterials, mountSearchNamespace } from './searchNamespace.js';
import { mountTimeNamespace } from './timeNamespace.js';
import {
  StorageEntriesMetaStore,
  StorageFieldSchemaStore,
  StorageMountsStore,
  StorageSystemTablesService,
  StorageViewsStore,
  ensureAllZones,
  initProjectClosure,
  inspectProjectClosures,
  isStorageSpaceKey,
  isStorageSystemTableId,
  listZones,
  normalizeAdHocBaseView,
  pinClosureRef,
  queryBaseView,
  resolveProjectClosure,
  unpinClosureRef,
  type StorageAppendableFieldUpsertInput,
  type StorageBaseView,
  type StorageBaseViewUpsertInput,
  type StorageEntryFieldPatchInput,
  type StorageEntryMetaUpsertInput,
  type StorageMountUpdateInput,
  type StorageMountUpsertInput,
  type StorageSpaceKey,
} from '../storage/index.js';
import {
  createManagerAgentDispatch,
  mountDesignNamespace,
  mountManagerNamespace,
} from './designManagerNamespaces.js';
import type { UniGateway } from './index.js';
import { GatewayError, UniPointerService, attachLabTraceListeners, mountLabNamespace } from './index.js';
import { mountSystemNamespace } from './sessionRestore.js';
import { mountUsageNamespaces } from './usageNamespaces.js';

const MAX_SLICE_BYTES = 2 * 1024 * 1024;
const MAX_SLICE_LINES = 2000;

/** vault.listVaults 返回项：全局注册表已知 Vault + current 标记 */
export interface VaultListItem {
  id: string;
  name: string;
  /** 服务端本地绝对路径 */
  path: string;
  lastOpened: number;
  /** 是否为服务端当前挂载的 Vault */
  current: boolean;
}

/** vault.switchVault 返回项 */
export interface VaultSwitchResult {
  root: string;
  workspaceRoot?: string;
  materialsRoot?: string;
  productRoot?: string;
  name: string;
  mapCount: number;
}

/** 归一化 vault 相对路径（正斜杠、去首尾空白与斜杠）；逃逸/绝对路径直接拒绝 */
function normalizeInside(raw: unknown, key: string): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw GatewayError.invalidParams(`参数 \`${key}\` 必须为非空字符串`);
  }
  let p = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  const parts: string[] = [];
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') throw GatewayError.invalidParams(`路径不允许逃逸 vault 根: ${raw}`);
    if (/[\0]/.test(seg)) throw GatewayError.invalidParams('路径包含非法字符');
    parts.push(seg);
  }
  p = parts.join('/');
  if (!p) throw GatewayError.invalidParams(`路径不能为 vault 根本身: ${raw}`);
  return p;
}

/** 校验简单名称（新文件名 / 文件夹名） */
function cleanName(raw: unknown, key = 'newName'): string {
  if (typeof raw !== 'string') throw GatewayError.invalidParams(`参数 \`${key}\` 必须为字符串`);
  const trimmed = raw.trim().replace(/[/\\:]/g, '');
  if (!trimmed || trimmed === '.' || trimmed === '..' || /[\0]/.test(trimmed)) {
    throw GatewayError.invalidParams(`非法${key}名称: ${raw}`);
  }
  return trimmed;
}

function mapDatasetError(e: unknown): GatewayError {
  if (e instanceof GatewayError) return e;
  const msg = e instanceof Error ? e.message : String(e);
  if (e instanceof DatasetStoreError) {
    if (e.kind === 'not-found') return GatewayError.notFound(msg);
    if (e.kind === 'conflict') return GatewayError.conflict(msg);
    return GatewayError.invalidParams(msg);
  }
  return GatewayError.internal(msg);
}

/** 挂载薄客户端补充命名空间（vault.* 扩展 + dataset.* + cards.* + office.*） */
export function mountThinClientNamespaces(gateway: UniGateway): void {
  // office.*（LibreOffice 后端）与 system.*（优雅停机/会话快照/协议元信息）不依赖 vault 服务：无条件挂载
  mountOfficeNamespace(gateway);
  if (!gateway.hasMethod('system', 'prepareShutdown')) {
    mountSystemNamespace(gateway);
  }
  if (!gateway.hasMethod('agents.usage', 'query')) {
    mountUsageNamespaces(gateway);
  }

  const initialVault = gateway.services.vault;
  if (!initialVault) return;

  // 可变挂载状态：vault.switchVault 动态替换 vault 引用与根路径，全部处理器经 state 读当前 vault
  const state: { vault: UniVault; rootAbs: string } = {
    vault: initialVault,
    rootAbs: path.resolve(initialVault.root),
  };
  // 全局注册表：vault 自带注册表优先；缺省回退 ~/.config/unimap/vaults.json（与 VSCode 扩展生态共享）
  const registry = initialVault.registry ?? new VaultRegistry();

  // 共享 Kernel 访问器：优先使用 gateway.services.kernels；若轻量模式未注入则按需懒创建并在销毁/切库时释放
  let fallbackKernels: EngineKernels | null = null;
  let fallbackKernelsRoot = '';
  const kernelsFor = (): EngineKernels => {
    if (gateway.services.kernels) return gateway.services.kernels;
    if (!fallbackKernels || fallbackKernelsRoot !== state.rootAbs) {
      fallbackKernels?.dispose();
      const dirs = resolveInstanceDirectories({
        workspaceRoot: state.rootAbs,
        materialsRoot: gateway.services.materialsRootExplicit
          ? gateway.services.materialsRoot
          : undefined,
        productRoot: gateway.services.productRootExplicit ? gateway.services.productRoot : undefined,
      });
      const extraIgnore = [dirs.materialsIgnoreRelPath, dirs.productIgnoreRelPath].filter(
        (item): item is string => Boolean(item)
      );
      fallbackKernels = createEngineKernels({
        dbPath: path.join(state.rootAbs, '.unimap', 'kernels.db'),
        vaultRoot: state.rootAbs,
        vaultExtraIgnore: extraIgnore.length > 0 ? extraIgnore : undefined,
      });
      fallbackKernelsRoot = state.rootAbs;
    }
    return fallbackKernels;
  };

  // KernelDatasetStore 访问器：与当前活跃 EngineKernels 绑定（单一权威真相源）
  let cachedDatasetStore: KernelDatasetStore | null = null;
  let cachedDatasetKernels: EngineKernels | undefined;
  const datasetStoreFor = (): KernelDatasetStore => {
    const kernels = kernelsFor();
    if (gateway.services.datasetStore && gateway.services.datasetStore.kernels === kernels) {
      return gateway.services.datasetStore;
    }
    if (!cachedDatasetStore || cachedDatasetKernels !== kernels) {
      cachedDatasetStore = new KernelDatasetStore(kernels);
      cachedDatasetKernels = kernels;
    }
    return cachedDatasetStore;
  };

  // Cards / Anki 存储访问器：共享当前活跃 EngineKernels，vault.switchVault 后自动跟随 nextKernels
  let cardsStore: UniAnkiStore | null = null;
  let cardsStoreRoot = '';
  let cardsStoreKernels: EngineKernels | undefined;
  let cardsStoreProductRoot = '';
  const cardsStoreFor = (): UniAnkiStore => {
    const kernels = kernelsFor();
    const productRoot = gateway.services.product?.productRoot ?? gateway.services.productRoot ?? '';
    if (
      !cardsStore ||
      cardsStoreRoot !== state.rootAbs ||
      cardsStoreKernels !== kernels ||
      cardsStoreProductRoot !== productRoot
    ) {
      void cardsStore?.dispose();
      cardsStore = createUniAnkiStore(state.rootAbs, {
        kernels,
        productRoot: productRoot || undefined,
      });
      cardsStoreRoot = state.rootAbs;
      cardsStoreKernels = kernels;
      cardsStoreProductRoot = productRoot;
    }
    return cardsStore;
  };

  // MaterialsSubengine 访问器：绑定当前活跃 kernels / quote / datasetStore / materialsRoot / productRoot
  let materialsSubengine: MaterialsSubengine | null = null;
  let materialsRoot = '';
  let materialsDirRoot = '';
  let materialsKernels: EngineKernels | undefined;
  let materialsProductRoot = '';
  let fallbackProduct: ProductExportService | null = null;
  let fallbackProductWs = '';
  let fallbackProductRoot = '';
  const productServiceFor = (): ProductExportService => {
    if (gateway.services.product) return gateway.services.product;
    const dirs = resolveInstanceDirectories({
      workspaceRoot: state.rootAbs,
      materialsRoot: gateway.services.materialsRootExplicit
        ? gateway.services.materialsRoot
        : undefined,
      productRoot: gateway.services.productRootExplicit ? gateway.services.productRoot : undefined,
    });
    if (
      !fallbackProduct ||
      fallbackProductWs !== dirs.workspaceRoot ||
      fallbackProductRoot !== dirs.productRoot
    ) {
      fallbackProduct = new ProductExportService({
        workspaceRoot: dirs.workspaceRoot,
        productRoot: dirs.productRoot,
      });
      fallbackProductWs = dirs.workspaceRoot;
      fallbackProductRoot = dirs.productRoot;
    }
    return fallbackProduct;
  };

  const materialsStoreFor = (): MaterialsSubengine => {
    const kernels = kernelsFor();
    const product = productServiceFor();
    const dirs = resolveInstanceDirectories({
      workspaceRoot: state.rootAbs,
      materialsRoot: gateway.services.materialsRoot || undefined,
      productRoot: product.productRoot,
    });
    if (!gateway.services.materialsRoot) {
      gateway.services.materialsRoot = dirs.materialsRoot;
    }
    if (
      gateway.services.materials &&
      gateway.services.materials.store.kernels === kernels &&
      gateway.services.materials.materialsRoot === dirs.materialsRoot
    ) {
      return gateway.services.materials;
    }
    if (
      !materialsSubengine ||
      materialsRoot !== state.rootAbs ||
      materialsDirRoot !== dirs.materialsRoot ||
      materialsKernels !== kernels ||
      materialsProductRoot !== product.productRoot
    ) {
      const quote =
        gateway.services.quote ?? new QuoteSubengine(kernels);
      materialsSubengine = new MaterialsSubengine({
        kernels,
        quote,
        datasetStore: datasetStoreFor(),
        writeProductFile: (relPath, content) => product.writeText(relPath, content),
        materialsRoot: dirs.materialsRoot,
        workspaceRoot: dirs.workspaceRoot,
        productRoot: product.productRoot,
        materialStorage: new MaterialsStorageService({ materialsRoot: dirs.materialsRoot }),
      });
      materialsRoot = state.rootAbs;
      materialsDirRoot = dirs.materialsRoot;
      materialsKernels = kernels;
      materialsProductRoot = product.productRoot;
      gateway.services.materials = materialsSubengine;
    }
    return materialsSubengine;
  };

  // dataset.syncZotero 依赖 UniDatabase：优先复用 gateway.services.db（随 switchVault 重建）
  let ephemeralDb: UniDatabase | null = null;
  let ephemeralDbRoot = '';
  const resolveDbForSync = (): UniDatabase => {
    if (gateway.services.db) return gateway.services.db;
    if (!ephemeralDb || ephemeralDbRoot !== state.rootAbs) {
      ephemeralDb?.dispose();
      ephemeralDb = new UniDatabase({
        fs: state.vault.vaultFs,
        datasetStore: datasetStoreFor(),
      });
      ephemeralDbRoot = state.rootAbs;
    }
    return ephemeralDb;
  };

  // 注册销毁清理钩子，确保轻量模式下懒创建的内核/DB/Anki worker/CDP 浏览器句柄不会泄漏
  gateway.onDispose(async () => {
    await gateway.services.search?.dispose();
    await cardsStore?.dispose();
    cardsStore = null;
    cardsStoreRoot = '';
    cardsStoreKernels = undefined;
    cardsStoreProductRoot = '';
    materialsSubengine = null;
    materialsRoot = '';
    materialsDirRoot = '';
    materialsKernels = undefined;
    materialsProductRoot = '';
    fallbackProduct = null;
    fallbackProductWs = '';
    fallbackProductRoot = '';
    cachedDatasetStore = null;
    cachedDatasetKernels = undefined;
    ephemeralDb?.dispose();
    ephemeralDb = null;
    ephemeralDbRoot = '';
    fallbackKernels?.dispose();
    fallbackKernels = null;
    fallbackKernelsRoot = '';
  });

  /** 当前活跃 Vault 展示名（.unimap/vault.json 优先，缺省根目录名） */
  const activeVaultName = async (): Promise<string> => {
    try {
      const meta = await state.vault.readMetadata();
      if (meta?.name?.trim()) return meta.name.trim();
    } catch { /* ignore */ }
    return path.basename(state.rootAbs);
  };

  const currentStorageRoots = () => {
    const resolved = resolveInstanceDirectories({
      workspaceRoot: state.rootAbs,
      materialsRoot: gateway.services.materialsRootExplicit
        ? gateway.services.materialsRoot
        : undefined,
      productRoot: gateway.services.productRootExplicit
        ? gateway.services.productRoot
        : undefined,
    });
    return {
      materialsRoot: gateway.services.materialsRoot ?? resolved.materialsRoot,
      workspaceRoot: gateway.services.workspaceRoot ?? resolved.workspaceRoot,
      productRoot:
        gateway.services.productRoot ??
        gateway.services.product?.productRoot ??
        resolved.productRoot,
    };
  };

  // 启动挂载即补齐 Materials（按资料类型）/ Workspace & Product（按插件）全部空目录
  try {
    ensureAllZones(currentStorageRoots());
  } catch { /* ignore */ }

  if (!gateway.hasMethod('storage.zones', 'list')) {
    const parseSpace = (p: Record<string, unknown>): StorageSpaceKey | undefined => {
      if (p.space === undefined || p.space === null) return undefined;
      if (!isStorageSpaceKey(p.space)) {
        throw GatewayError.invalidParams(
          `参数 \`space\` 必须为 materials | workspace | product，收到: ${String(p.space)}`
        );
      }
      return p.space;
    };
    gateway.registerNamespace('storage.zones', {
      list: async (p) => listZones(currentStorageRoots(), parseSpace(p)),
      ensure: async (p) => ensureAllZones(currentStorageRoots(), parseSpace(p)),
    });
  }

  let cachedStorageViewsStore: StorageViewsStore | null = null;
  let cachedStorageViewsKernels: EngineKernels | undefined;
  const storageViewsStoreFor = (): StorageViewsStore => {
    const kernels = kernelsFor();
    if (!cachedStorageViewsStore || cachedStorageViewsKernels !== kernels) {
      cachedStorageViewsStore = new StorageViewsStore(kernels);
      cachedStorageViewsKernels = kernels;
    }
    return cachedStorageViewsStore;
  };
  let cachedStorageMetaStore: StorageEntriesMetaStore | null = null;
  let cachedStorageMetaKernels: EngineKernels | undefined;
  const storageMetaStoreFor = (): StorageEntriesMetaStore => {
    const kernels = kernelsFor();
    if (!cachedStorageMetaStore || cachedStorageMetaKernels !== kernels) {
      cachedStorageMetaStore = new StorageEntriesMetaStore(kernels);
      cachedStorageMetaKernels = kernels;
    }
    return cachedStorageMetaStore;
  };
  let cachedStorageMountsStore: StorageMountsStore | null = null;
  let cachedStorageMountsKernels: EngineKernels | undefined;
  const storageMountsStoreFor = (): StorageMountsStore => {
    const kernels = kernelsFor();
    if (!cachedStorageMountsStore || cachedStorageMountsKernels !== kernels) {
      cachedStorageMountsStore = new StorageMountsStore(kernels);
      cachedStorageMountsKernels = kernels;
    }
    return cachedStorageMountsStore;
  };
  let cachedStorageSchemaStore: StorageFieldSchemaStore | null = null;
  let cachedStorageSchemaKernels: EngineKernels | undefined;
  const storageSchemaStoreFor = (): StorageFieldSchemaStore => {
    const kernels = kernelsFor();
    if (!cachedStorageSchemaStore || cachedStorageSchemaKernels !== kernels) {
      cachedStorageSchemaStore = new StorageFieldSchemaStore(kernels);
      cachedStorageSchemaKernels = kernels;
    }
    return cachedStorageSchemaStore;
  };
  let cachedStorageSystemTables: StorageSystemTablesService | null = null;
  let cachedStorageSystemTablesKernels: EngineKernels | undefined;
  const storageSystemTablesFor = (): StorageSystemTablesService => {
    const kernels = kernelsFor();
    if (!cachedStorageSystemTables || cachedStorageSystemTablesKernels !== kernels) {
      cachedStorageSystemTables = new StorageSystemTablesService({
        db: kernels.db,
        mountsStore: storageMountsStoreFor(),
        metaStore: storageMetaStoreFor(),
        schemaStore: storageSchemaStoreFor(),
        pointer: kernels.pointer,
        vault: kernels.vault,
      });
      cachedStorageSystemTablesKernels = kernels;
    }
    return cachedStorageSystemTables;
  };
  const mapStorageViewError = (e: unknown): GatewayError => {
    if (e instanceof GatewayError) return e;
    return GatewayError.invalidParams(e instanceof Error ? e.message : String(e));
  };
  gateway.registerNamespace('storage.views', {
    list: async () => ({
      views: storageViewsStoreFor().listViews(),
      vaultScope: 'vault=' + computeSha256(state.vault.root),
    }),
    get: async (p) => {
      if (typeof p.id !== 'string' || !p.id.trim()) {
        throw GatewayError.invalidParams('参数 `id` 必须为非空字符串');
      }
      return { view: storageViewsStoreFor().getView(p.id.trim()) };
    },
    upsert: async (p) => {
      if (!p.view || typeof p.view !== 'object' || Array.isArray(p.view)) {
        throw GatewayError.invalidParams('参数 `view` 必须为对象');
      }
      try {
        return {
          view: storageViewsStoreFor().upsertView(p.view as StorageBaseViewUpsertInput),
        };
      } catch (e) {
        throw mapStorageViewError(e);
      }
    },
    delete: async (p) => {
      if (typeof p.id !== 'string' || !p.id.trim()) {
        throw GatewayError.invalidParams('参数 `id` 必须为非空字符串');
      }
      try {
        return storageViewsStoreFor().deleteView(p.id.trim());
      } catch (e) {
        throw mapStorageViewError(e);
      }
    },
    query: async (p) => {
      const store = storageViewsStoreFor();
      const viewId = typeof p.viewId === 'string' && p.viewId.trim() ? p.viewId.trim() : undefined;
      const rawView = p.view;
      let limit: number | undefined;
      if (p.limit !== undefined && p.limit !== null) {
        if (typeof p.limit !== 'number' || !Number.isFinite(p.limit) || p.limit <= 0) {
          throw GatewayError.invalidParams('参数 `limit` 必须为正整数');
        }
        limit = Math.floor(p.limit);
      }

      let targetView: StorageBaseView;
      if (rawView !== undefined && rawView !== null) {
        try {
          targetView = normalizeAdHocBaseView(rawView);
        } catch (e) {
          throw mapStorageViewError(e);
        }
      } else {
        const resolvedId = viewId ?? 'all-files';
        const found = store.getView(resolvedId);
        if (!found) {
          throw GatewayError.notFound(`未找到视图: ${resolvedId}`);
        }
        targetView = found;
      }

      let materialsSubengine: MaterialsSubengine | undefined;
      try {
        materialsSubengine = materialsStoreFor();
      } catch {
        materialsSubengine = gateway.services.materials;
      }

      const dirs = currentStorageRoots();
      return queryBaseView(dirs, targetView, {
        materialsSubengine,
        metaStore: storageMetaStoreFor(),
        mounts: storageMountsStoreFor().listMounts(dirs),
        limit,
      });
    },
  });

  gateway.registerNamespace('storage.meta', {
    get: async (p) => {
      if (typeof p.physicalId !== 'string' || !p.physicalId.trim()) {
        throw GatewayError.invalidParams('参数 `physicalId` 必须为非空字符串');
      }
      return { meta: storageMetaStoreFor().getMeta(p.physicalId.trim()) };
    },
    upsert: async (p) => {
      const payload =
        p.meta && typeof p.meta === 'object' && !Array.isArray(p.meta)
          ? (p.meta as StorageEntryMetaUpsertInput)
          : (p as unknown as StorageEntryMetaUpsertInput);
      try {
        return { meta: storageMetaStoreFor().upsertMeta(payload) };
      } catch (e) {
        throw mapStorageViewError(e);
      }
    },
    delete: async (p) => {
      if (typeof p.physicalId !== 'string' || !p.physicalId.trim()) {
        throw GatewayError.invalidParams('参数 `physicalId` 必须为非空字符串');
      }
      try {
        return storageMetaStoreFor().deleteMeta(p.physicalId.trim());
      } catch (e) {
        throw mapStorageViewError(e);
      }
    },
    listKeys: async () => ({
      keys: storageMetaStoreFor().listPropertyKeys(),
    }),
    patchField: async (p) => {
      if (typeof p.physicalId !== 'string' || !p.physicalId.trim()) {
        throw GatewayError.invalidParams('参数 `physicalId` 必须为非空字符串');
      }
      if (typeof p.field !== 'string' || !p.field.trim()) {
        throw GatewayError.invalidParams('参数 `field` 必须为非空字符串');
      }
      try {
        return {
          meta: storageMetaStoreFor().patchEntryField({
            physicalId: p.physicalId.trim(),
            field: p.field.trim(),
            value: p.value,
            entryKind: p.entryKind as StorageEntryFieldPatchInput['entryKind'],
          }),
        };
      } catch (e) {
        throw mapStorageViewError(e);
      }
    },
  });

  gateway.registerNamespace('storage.schema', {
    get: async () => storageSchemaStoreFor().getSchema(),
    upsertField: async (p) => {
      const payload =
        p.field && typeof p.field === 'object' && !Array.isArray(p.field)
          ? (p.field as StorageAppendableFieldUpsertInput)
          : (p as unknown as StorageAppendableFieldUpsertInput);
      try {
        return {
          field: storageSchemaStoreFor().upsertAppendableField(payload),
        };
      } catch (e) {
        throw mapStorageViewError(e);
      }
    },
    deleteField: async (p) => {
      if (typeof p.key !== 'string' || !p.key.trim()) {
        throw GatewayError.invalidParams('参数 `key` 必须为非空字符串');
      }
      try {
        return storageSchemaStoreFor().deleteAppendableField(p.key.trim());
      } catch (e) {
        throw mapStorageViewError(e);
      }
    },
  });

  gateway.registerNamespace('storage.mounts', {
    list: async (p) => {
      let role: StorageSpaceKey | undefined;
      if (p.role !== undefined && p.role !== null) {
        if (!isStorageSpaceKey(p.role)) {
          throw GatewayError.invalidParams(
            `参数 \`role\` 必须为 materials | workspace | product，收到: ${String(p.role)}`
          );
        }
        role = p.role;
      }
      return {
        mounts: storageMountsStoreFor().listMounts(currentStorageRoots(), role),
      };
    },
    upsert: async (p) => {
      const payload =
        p.mount && typeof p.mount === 'object' && !Array.isArray(p.mount)
          ? (p.mount as StorageMountUpsertInput)
          : (p as unknown as StorageMountUpsertInput);
      try {
        return {
          mount: storageMountsStoreFor().upsertMount(payload),
        };
      } catch (e) {
        throw mapStorageViewError(e);
      }
    },
    add: async (p) => {
      const payload =
        p.mount && typeof p.mount === 'object' && !Array.isArray(p.mount)
          ? (p.mount as StorageMountUpsertInput)
          : (p as unknown as StorageMountUpsertInput);
      try {
        return {
          mount: storageMountsStoreFor().upsertMount(payload),
        };
      } catch (e) {
        throw mapStorageViewError(e);
      }
    },
    update: async (p) => {
      const payload =
        p.mount && typeof p.mount === 'object' && !Array.isArray(p.mount)
          ? (p.mount as StorageMountUpdateInput)
          : (p as unknown as StorageMountUpdateInput);
      try {
        return {
          mount: storageMountsStoreFor().updateMount(payload),
        };
      } catch (e) {
        throw mapStorageViewError(e);
      }
    },
    delete: async (p) => {
      if (typeof p.id !== 'string' || !p.id.trim()) {
        throw GatewayError.invalidParams('参数 `id` 必须为非空字符串');
      }
      try {
        return storageMountsStoreFor().deleteMount(p.id.trim());
      } catch (e) {
        throw mapStorageViewError(e);
      }
    },
  });

  gateway.registerNamespace('storage.systemTables', {
    list: async () => ({
      tables: storageSystemTablesFor().listSystemTables(currentStorageRoots()),
    }),
    query: async (p) => {
      if (!isStorageSystemTableId(p.tableId)) {
        throw GatewayError.invalidParams(
          `参数 \`tableId\` 必须为 vault_plugin_mounts | vault_files，收到: ${String(p.tableId)}`
        );
      }
      try {
        return storageSystemTablesFor().querySystemTable(currentStorageRoots(), {
          tableId: p.tableId,
          search: typeof p.search === 'string' ? p.search : undefined,
          limit: typeof p.limit === 'number' ? p.limit : undefined,
          offset: typeof p.offset === 'number' ? p.offset : undefined,
          syncFile: typeof p.syncFile === 'boolean' ? p.syncFile : undefined,
        });
      } catch (e) {
        throw mapStorageViewError(e);
      }
    },
    patchRow: async (p) => {
      if (!isStorageSystemTableId(p.tableId)) {
        throw GatewayError.invalidParams(
          `参数 \`tableId\` 必须为 vault_plugin_mounts | vault_files，收到: ${String(p.tableId)}`
        );
      }
      if (typeof p.rowKey !== 'string' || !p.rowKey.trim()) {
        throw GatewayError.invalidParams('参数 `rowKey` 必须为非空字符串');
      }
      if (typeof p.field !== 'string' || !p.field.trim()) {
        throw GatewayError.invalidParams('参数 `field` 必须为非空字符串');
      }
      try {
        return storageSystemTablesFor().patchSystemTableRow(currentStorageRoots(), {
          tableId: p.tableId,
          rowKey: p.rowKey.trim(),
          field: p.field.trim(),
          value: p.value,
        });
      } catch (e) {
        throw mapStorageViewError(e);
      }
    },
  });

  gateway.registerNamespace('storage.closure', {
    init: async (p) => {
      if (typeof p.projectDir !== 'string' || !p.projectDir.trim()) {
        throw GatewayError.invalidParams('参数 `projectDir` 必须为非空字符串');
      }
      const roots = currentStorageRoots();
      try {
        return initProjectClosure({
          projectDir: p.projectDir.trim(),
          plugin: typeof p.plugin === 'string' && p.plugin.trim() ? p.plugin.trim() : undefined,
          name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : undefined,
          workspaceRoot:
            typeof p.workspaceRoot === 'string' && p.workspaceRoot.trim()
              ? p.workspaceRoot.trim()
              : roots.workspaceRoot,
          mountsStore: storageMountsStoreFor(),
        });
      } catch (e) {
        throw mapStorageViewError(e);
      }
    },
    inspect: async (p) => {
      if (typeof p.projectDir !== 'string' || !p.projectDir.trim()) {
        throw GatewayError.invalidParams('参数 `projectDir` 必须为非空字符串');
      }
      try {
        return inspectProjectClosures({
          projectDir: p.projectDir.trim(),
          storageRoots: currentStorageRoots(),
        });
      } catch (e) {
        throw mapStorageViewError(e);
      }
    },
    resolve: async (p) => {
      const viewPath =
        typeof p.viewPath === 'string' && p.viewPath.trim() ? p.viewPath.trim() : undefined;
      const projectDir =
        typeof p.projectDir === 'string' && p.projectDir.trim() ? p.projectDir.trim() : undefined;
      if (!viewPath && !projectDir) {
        throw GatewayError.invalidParams('参数 `projectDir` 或 `viewPath` 至少提供一个');
      }
      try {
        return resolveProjectClosure({
          viewPath,
          projectDir,
          plugin: typeof p.plugin === 'string' && p.plugin.trim() ? p.plugin.trim() : undefined,
          storageRoots: currentStorageRoots(),
        });
      } catch (e) {
        throw mapStorageViewError(e);
      }
    },
    pin: async (p) => {
      const viewPath =
        typeof p.viewPath === 'string' && p.viewPath.trim() ? p.viewPath.trim() : undefined;
      const projectDir =
        typeof p.projectDir === 'string' && p.projectDir.trim() ? p.projectDir.trim() : undefined;
      if (!viewPath && !projectDir) {
        throw GatewayError.invalidParams('参数 `projectDir` 或 `viewPath` 至少提供一个');
      }
      if (typeof p.physicalId !== 'string' || !p.physicalId.trim()) {
        throw GatewayError.invalidParams('参数 `physicalId` 必须为非空字符串');
      }
      const rawAccess =
        typeof p.access === 'string' && p.access.trim() ? p.access.trim() : undefined;
      if (rawAccess !== undefined && rawAccess !== 'ro' && rawAccess !== 'rw') {
        throw GatewayError.invalidParams(`参数 \`access\` 必须为 ro | rw，收到: ${rawAccess}`);
      }
      try {
        return pinClosureRef({
          viewPath,
          projectDir,
          plugin: typeof p.plugin === 'string' && p.plugin.trim() ? p.plugin.trim() : undefined,
          physicalId: p.physicalId.trim(),
          absPath: typeof p.absPath === 'string' && p.absPath.trim() ? p.absPath.trim() : undefined,
          relPath: typeof p.relPath === 'string' && p.relPath.trim() ? p.relPath.trim() : undefined,
          label: typeof p.label === 'string' && p.label.trim() ? p.label.trim() : undefined,
          access: rawAccess,
          storageRoots: currentStorageRoots(),
        });
      } catch (e) {
        throw mapStorageViewError(e);
      }
    },
    unpin: async (p) => {
      const viewPath =
        typeof p.viewPath === 'string' && p.viewPath.trim() ? p.viewPath.trim() : undefined;
      const projectDir =
        typeof p.projectDir === 'string' && p.projectDir.trim() ? p.projectDir.trim() : undefined;
      if (!viewPath && !projectDir) {
        throw GatewayError.invalidParams('参数 `projectDir` 或 `viewPath` 至少提供一个');
      }
      if (typeof p.physicalId !== 'string' || !p.physicalId.trim()) {
        throw GatewayError.invalidParams('参数 `physicalId` 必须为非空字符串');
      }
      try {
        return unpinClosureRef({
          viewPath,
          projectDir,
          plugin: typeof p.plugin === 'string' && p.plugin.trim() ? p.plugin.trim() : undefined,
          physicalId: p.physicalId.trim(),
          storageRoots: currentStorageRoots(),
        });
      } catch (e) {
        throw mapStorageViewError(e);
      }
    },
  });

  /**
   * 动态切换活跃 Vault（vault.switchVault 与 vault.importFolder 共用）：
   * UniVault.open（必要时初始化）→ kernels / datasetStore / db / pointer / quote / office / product / cards 全链路联动重建。
   */
  const performVaultSwitch = async (
    targetRoot: string,
    name?: string,
    overrides?: { materialsRoot?: string; productRoot?: string }
  ): Promise<VaultSwitchResult> => {
    let nextDirs;
    try {
      nextDirs = resolveInstanceDirectories({
        workspaceRoot: targetRoot,
        materialsRoot:
          overrides?.materialsRoot ??
          (gateway.services.materialsRootExplicit ? gateway.services.materialsRoot : undefined),
        productRoot:
          overrides?.productRoot ??
          (gateway.services.productRootExplicit ? gateway.services.productRoot : undefined),
      });
    } catch (e) {
      throw GatewayError.invalidParams(e instanceof Error ? e.message : String(e));
    }
    const nextVault = await UniVault.open({ root: nextDirs.workspaceRoot, registry, name });

    // db / pointer / kernels / datasetStore / quote / office / product / sessionMeta 跟随新 Vault 重建；agents 保留实体与遥测状态
    const previousDb = gateway.services.db;
    const previousKernels = gateway.services.kernels;
    const previousSessionMeta = gateway.services.sessionMeta;
    const previousSearch = gateway.services.search;
    const nextExtraIgnore = [
      nextDirs.materialsIgnoreRelPath,
      nextDirs.productIgnoreRelPath,
    ].filter((item): item is string => Boolean(item));
    const nextKernels = previousKernels
      ? createEngineKernels({
          dbPath:
            previousKernels.db.dbPath === ':memory:'
              ? ':memory:'
              : path.join(nextVault.root, '.unimap', 'kernels.db'),
          vaultRoot: nextVault.root,
          vaultExtraIgnore: nextExtraIgnore.length > 0 ? nextExtraIgnore : undefined,
        })
      : undefined;
    if (nextKernels) nextVault.vaultFs.managedWrite = (key, bytes) => {
      nextKernels.vault.writeBytesAtomic(key, bytes);
    };
    const nextDatasetStore = nextKernels ? new KernelDatasetStore(nextKernels) : undefined;
    const nextDb = gateway.services.db
      ? new UniDatabase({
          fs: nextVault.vaultFs,
          memoryPersistence: nextKernels
            ? new DbMemoryPersistenceAdapter(nextKernels.db, nextKernels.pointer)
            : undefined,
          datasetStore: nextDatasetStore,
        })
      : undefined;
    const nextPointer = nextDb
      ? new UniPointerService({ vault: nextVault, vaultFs: nextDb.hub.fs, db: nextDb })
      : undefined;
    const nextQuote =
      nextKernels && gateway.services.quote ? new QuoteSubengine(nextKernels) : undefined;
    const nextOffice = gateway.services.office
      ? new UniOfficeService({ kernels: nextKernels, core: gateway.services.office.core })
      : undefined;
    const nextSessionMeta =
      nextKernels && previousSessionMeta
        ? new SessionMetaEngine(nextKernels, {
            resolveSystemPrompt: (spec) =>
              composeSessionSystemPrompt({
                materialsRoot: gateway.services.materialsRoot ?? nextDirs.materialsRoot,
                workspaceRoot: gateway.services.workspaceRoot ?? nextDirs.workspaceRoot,
                identityId: spec.env?.identityId,
                skills: spec.env?.skills,
                baseSystemPrompt: spec.systemPrompt,
              }).systemPrompt,
          })
        : undefined;
    const nextProduct = new ProductExportService({
      workspaceRoot: nextDirs.workspaceRoot,
      productRoot: nextDirs.productRoot,
    });
    const nextUnidit = nextKernels
      ? gateway.services.unidit?.forWorkspace(nextKernels, nextVault.suppressor)
      : undefined;
    if (nextUnidit) {
      nextUnidit.onEvent((ev) =>
        gateway.emitGatewayEvent(ev as unknown as Record<string, unknown>)
      );
    }

    // 网关服务引用与薄客户端闭包状态一起切换（默认命名空间处理器动态读取 services）
    if (gateway.services.ptc) {
      await gateway.services.ptc.dispose();
    }
    const nextLab =
      nextKernels && gateway.services.ptc
        ? new LabService({
            kernels: nextKernels,
            ptc: gateway.services.ptc,
            product: nextProduct,
          })
        : undefined;
    const nextDesign =
      nextKernels && gateway.services.design
        ? new DesignSubengine({
            kernels: nextKernels,
            writeProductFile: (relPath, content) => nextProduct.writeText(relPath, content),
            materialsRoot: nextDirs.materialsRoot,
            workspaceRoot: nextDirs.workspaceRoot,
            productRoot: nextDirs.productRoot,
          })
        : undefined;
    const nextManager =
      nextKernels && gateway.services.manager
        ? new ManagerSubengine({
            kernels: nextKernels,
            writeProductFile: (relPath, content) => nextProduct.writeText(relPath, content),
            dispatchToAgent: createManagerAgentDispatch({
              getSessionMeta: () => gateway.services.sessionMeta,
              getAgents: () => gateway.services.agents,
            }),
            workspaceRoot: nextDirs.workspaceRoot,
            materialsRoot: nextDirs.materialsRoot,
            productRoot: nextDirs.productRoot,
          })
        : undefined;
    const nextSearch =
      nextKernels && gateway.services.search
        ? new SearchSubengine({
            kernels: nextKernels,
            clipToMaterials: createSearchClipToMaterials(() => gateway),
          })
        : undefined;
    const nextTime =
      nextKernels && gateway.services.time
        ? new TimeSubengine({ db: nextKernels.db, vault: nextKernels.vault })
        : undefined;
    gateway.services.vault = nextVault;
    if (nextDb) gateway.services.db = nextDb;
    if (nextPointer) gateway.services.pointer = nextPointer;
    if (nextKernels) gateway.services.kernels = nextKernels;
    if (nextDatasetStore) gateway.services.datasetStore = nextDatasetStore;
    if (nextQuote) gateway.services.quote = nextQuote;
    if (nextOffice) gateway.services.office = nextOffice;
    if (nextSessionMeta) gateway.services.sessionMeta = nextSessionMeta;
    if (nextUnidit) gateway.services.unidit = nextUnidit;
    if (nextLab) gateway.services.lab = nextLab;
    if (nextDesign) gateway.services.design = nextDesign;
    if (nextManager) gateway.services.manager = nextManager;
    if (nextSearch) gateway.services.search = nextSearch;
    if (nextTime) gateway.services.time = nextTime;
    gateway.services.product = nextProduct;
    if (nextLab || nextSessionMeta) {
      attachLabTraceListeners(gateway);
    }
    if (nextLab && !gateway.hasMethod('lab', 'health')) {
      mountLabNamespace(gateway);
    }
    if (nextDesign && !gateway.hasMethod('design', 'health')) {
      mountDesignNamespace(gateway);
    }
    if (nextManager && !gateway.hasMethod('manager', 'health')) {
      mountManagerNamespace(gateway);
    }
    if (nextSearch) {
      mountSearchNamespace(gateway);
    }
    if (nextTime) {
      mountTimeNamespace(gateway);
    }
    gateway.services.workspaceRoot = nextDirs.workspaceRoot;
    gateway.services.materialsRoot = nextDirs.materialsRoot;
    if (overrides?.materialsRoot !== undefined) {
      gateway.services.materialsRootExplicit = true;
    }
    gateway.services.productRoot = nextDirs.productRoot;
    if (overrides?.productRoot !== undefined) {
      gateway.services.productRootExplicit = true;
    }
    state.vault = nextVault;
    state.rootAbs = path.resolve(nextVault.root);

    // 清空缓存的子引擎绑定，确保下次访问自动切换至新 Vault 的 nextKernels
    await cardsStore?.dispose();
    cardsStore = null;
    cardsStoreRoot = '';
    cardsStoreKernels = undefined;
    cardsStoreProductRoot = '';
    materialsSubengine = null;
    materialsRoot = '';
    materialsDirRoot = '';
    materialsKernels = undefined;
    materialsProductRoot = '';
    gateway.services.materials = undefined;
    fallbackProduct = null;
    fallbackProductWs = '';
    fallbackProductRoot = '';
    cachedDatasetStore = null;
    cachedDatasetKernels = undefined;
    if (fallbackKernels) {
      fallbackKernels.dispose();
      fallbackKernels = null;
      fallbackKernelsRoot = '';
    }
    if (ephemeralDb) {
      ephemeralDb.dispose();
      ephemeralDb = null;
      ephemeralDbRoot = '';
    }

    // 释放旧 search CDP 浏览器、旧 sessionMeta、旧 db 与旧 kernels 的文件句柄
    if (previousSearch && previousSearch !== nextSearch) {
      try {
        await previousSearch.dispose();
      } catch { /* ignore */ }
    }
    if (previousSessionMeta && previousSessionMeta !== nextSessionMeta) {
      try {
        await previousSessionMeta.dispose();
      } catch { /* ignore */ }
    }
    if (previousDb && previousDb !== nextDb) {
      try {
        previousDb.dispose();
      } catch { /* ignore */ }
    }
    if (previousKernels && previousKernels !== nextKernels) {
      try {
        previousKernels.dispose();
      } catch { /* ignore */ }
    }

    const meta = await nextVault.readMetadata();
    let mapCount = 0;
    try {
      mapCount = (await nextVault.listMaps()).length;
    } catch { /* ignore */ }

    // 切换 Vault 后自动确保新三大空间全部规范分区目录落位
    ensureAllZones({
      materialsRoot: nextDirs.materialsRoot,
      workspaceRoot: nextDirs.workspaceRoot,
      productRoot: nextDirs.productRoot,
    });

    return {
      root: nextVault.root,
      workspaceRoot: nextDirs.workspaceRoot,
      materialsRoot: nextDirs.materialsRoot,
      productRoot: nextDirs.productRoot,
      name: meta?.name ?? path.basename(nextVault.root),
      mapCount,
    };
  };

  const wrap = (e: unknown): GatewayError => {
    if (e instanceof GatewayError) return e;
    const msg = e instanceof Error ? e.message : String(e);
    if (/ENOENT|not found|不存在/i.test(msg)) return GatewayError.notFound(msg);
    if (/EEXIST|已存在/.test(msg)) return GatewayError.conflict(msg);
    if (/安全错误|越界|不允许|不能将/.test(msg)) return GatewayError.invalidParams(msg);
    return GatewayError.internal(msg);
  };

  function validateMapText(file: string, text: unknown): asserts text is string {
    if (!/\.(um|olook|mmd|mermaid)$/i.test(file)) {
      throw GatewayError.invalidParams('`file` 仅支持 .um / .olook / .mmd / .mermaid 导图文件');
    }
    if (typeof text !== 'string' || !text.trim()) {
      throw GatewayError.invalidParams('`text` 必须为非空字符串');
    }
    if (!/\.(mmd|mermaid)$/i.test(file)) {
      try {
        parseUmFile(text, file);
      } catch (e) {
        throw GatewayError.invalidParams(
          `文本不是有效的 .um 内容（${e instanceof Error ? e.message : String(e)}）`
        );
      }
    }
  }

  let vfsCache: { kernels: EngineKernels; resources: StorageVfsResources } | undefined;
  const vfsFor = () => {
    const kernels = kernelsFor();
    if (vfsCache?.kernels !== kernels) vfsCache = { kernels, resources: new StorageVfsResources(kernels) };
    return vfsCache.resources;
  };

  type VfsRequest = Record<string, unknown>;
  const currentScope = () => 'vault=' + computeSha256(kernelsFor().vault.vaultRoot);
  const virtualDatasets = () => {
    try {
      return listVirtualDatasets(kernelsFor(), currentScope());
    } catch {
      throw GatewayError.internal('题库目录读取失败，请检查当前资料库');
    }
  };
  const checkedVfs = (p: VfsRequest) => {
    if (p.expectedVaultRoot !== state.vault.root || kernelsFor().vault.vaultRoot !== state.vault.root) {
      throw GatewayError.conflict('当前资料库已切换，请重新选择视图');
    }
    return vfsFor();
  };
  const syncView = (p: VfsRequest, mutation?: VfsMutation) => {
    const resources = checkedVfs(p);
    if (typeof p.viewId !== 'string' || !p.viewId.trim()) throw GatewayError.invalidParams('请选择视图');
    const view = storageViewsStoreFor().getView(p.viewId);
    if (!view) throw GatewayError.notFound('UniStorage 视图不存在');
    if (p.projection === 'datasets') {
      const snapshot = resources.syncDatasets(currentStorageRoots(), view, storageMetaStoreFor(), datasetStoreFor(), mutation);
      // Derived views have no mutable relPath, identity or file mirror. Never
      // inject them into raw map listings or user-filtered dataset views.
      if (!mutation && view.id === mapDirectory && p.includeVirtual === true) {
        return { ...snapshot, virtual: virtualDatasets() };
      }
      return snapshot;
    }
    if (p.projection !== undefined && p.projection !== 'maps') throw GatewayError.invalidParams('未知的视图类型');
    return resources.syncMaps(currentStorageRoots(), view, storageMetaStoreFor(), mutation);
  };
  const checkedDataset = (p: VfsRequest) => {
    const resources = checkedVfs(p);
    const { category, id } = p;
    if ((category !== 'tables' && category !== 'graphs') ||
        typeof id !== 'string' || !id.trim() || sanitizeDatasetId(id) !== id) {
      throw GatewayError.invalidParams('请提供原始数据集分类与 ID');
    }
    const entry = datasetStoreFor().readEntry(category, id, {visibleOnly: true});
    if (!entry || entry.pointerId !== p.resourceId || !resources.verifiedDataset(entry)) {
      throw GatewayError.conflict('数据集原件已变更或镜像不一致，请核对原件后重新打开');
    }
    return { entry, hash: computeSha256(JSON.stringify(entry.data)) };
  };
  const readResource = (p: VfsRequest) => {
    const resources = checkedVfs(p);
    const file = normalizeInside(p.file, 'file');
    if (p.file !== file || !/\.(um|olook|mmd|mermaid)$/i.test(file) ||
        typeof p.resourceId !== 'string' || !resources.verified(file, p.resourceId)) {
      throw GatewayError.conflict('导图原件已移走或被替换，请刷新后重新打开');
    }
    const text = kernelsFor().vault.readProjectionText(file);
    if (text === null) throw GatewayError.conflict('导图原件已不存在');
    return { file, text, resourceId:p.resourceId };
  };

  const projectionError = (error: unknown) => {
    if (error instanceof Error && 'code' in error) {
      if (error.code === 'CONFLICT') return GatewayError.conflict(error.message);
      if (error.code === 'INVALID_PARAMS') return GatewayError.invalidParams(error.message);
      if (error.code === 'NOT_FOUND') return GatewayError.notFound(error.message);
    }
    return wrap(error);
  };
  const changeProjection = (p: VfsRequest) => {
    const { expectedRevision, action } = p;
    if (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) ||
        !action || typeof action !== 'object' || Array.isArray(action)) {
      throw GatewayError.invalidParams('请提供视图版本和逻辑操作');
    }
    try {
      return syncView(p, { expectedRevision, action: action as VfsAction });
    } catch (error) {
      throw projectionError(error);
    }
  };

  const mapDirectoryView = (p: VfsRequest) => {
    if (p.projection !== undefined && p.projection !== 'maps') throw GatewayError.invalidParams('请选择导图目录');
    const view = storageViewsStoreFor().getView(mapDirectory);
    if (!view) throw GatewayError.notFound('导图目录不存在');
    return view;
  };

  // Rearrangements only update SQLite. Content creation and writes use an original
  // bound independently of the current filter, display name and parent.
  gateway.registerNamespace('storage.vfs', {
    list: async p => syncView(p),
    locate: async p => {
      const resources = checkedVfs(p);
      const file = normalizeInside(p.file, 'file');
      if (file !== p.file || !/\.(um|olook|mmd|mermaid)$/i.test(file)) throw GatewayError.invalidParams('无效的导图路径');
      const result = resources.locate(currentStorageRoots(), mapDirectoryView(p), storageMetaStoreFor(), file);
      if (!result) throw GatewayError.conflict('导图原件未登记或已替换，请在逻辑目录中重新打开');
      return result;
    },
    createMap: async p => {
      const resources = checkedVfs(p);
      const { name, parentId, expectedRevision } = p;
      if (p.viewId !== mapDirectory || typeof name !== 'string' ||
          (parentId !== null && typeof parentId !== 'string') ||
          typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision <= 0) {
        throw GatewayError.invalidParams('请指定全部文件中的目标目录、文件名和当前版本');
      }
      validateMapText(name, p.text);
      if (SharedInstances.hasSnapshot(name,p.text)) throw GatewayError.conflict('请先创建独立导图，再从共享实例插入引用');
      const view = mapDirectoryView(p);
      try {
        const created = resources.createMap(currentStorageRoots(), view, storageMetaStoreFor(),
          expectedRevision, parentId, name, p.text);
        state.vault.suppressor.recordWrite(created.entry.relPath!, computeContentHash(p.text));
        return created;
      } catch (error) {
        throw projectionError(error);
      }
    },
    resolve: async p => {
      const entry = syncView(p).entries.find(item => item.kind === 'file' && item.id === p.id &&
        item.resourceId === p.resourceId);
      if (!entry) throw GatewayError.conflict('视图中的引用已变更，请刷新');
      return p.projection === 'datasets' ? entry : { ...entry, directory: mapDirectory };
    },
    change: async p => {
      if (p.projection === 'datasets') throw GatewayError.invalidParams('请使用数据集目录操作');
      return changeProjection(p);
    },
    // Old map-only servers ignore the projection field. Never send them a dataset mkdir.
    changeDatasets: async p => {
      if (p.projection !== 'datasets') throw GatewayError.invalidParams('请选择数据集视图');
      return changeProjection(p);
    },
    readDataset: async p => {
      const { entry, hash } = checkedDataset(p);
      return { data: presentDataset(entry, p.includeTensor), hash };
    },
    saveDataset: async p => {
      const { entry, hash } = checkedDataset(p);
      if (hash !== p.expectedHash) throw GatewayError.conflict('数据集内容已更新，请先核对并重新打开');
      const {data} = p;
      if (!data || typeof data !== 'object' || Array.isArray(data) ||
          ('id' in data && data.id !== entry.id) || 'tensorBinding' in data || 'filePath' in data) {
        throw GatewayError.invalidParams('无效的数据集内容或原件 ID 不一致');
      }
      datasetStoreFor().save(entry.category, entry.id, data);
      return { hash: computeSha256(JSON.stringify(data)),
        ...(entry.category === 'tables' && p.includeTensor === true ? { tensorBinding: tensorBinding(entry.id) } : {}) };
    },
    sharedList: async p => {
      const {file} = readResource(p);
      if (!/\.(um|olook)$/i.test(file)) throw GatewayError.invalidParams('请选择导图');
      return new SharedInstances(kernelsFor()).list();
    },
    read: async p => {
      const source = readResource(p);
      try { return new SharedInstances(kernelsFor()).project(source); }
      catch (error) { throw projectionError(error); }
    },
    write: async p => {
      const {db,vault} = kernelsFor();
      const shared = new SharedInstances(kernelsFor());
      const text = p.text;
      validateMapText(normalizeInside(p.file,'file'),text);
      let undo: (() => void) | undefined;
      try {
        const {file,hash,peers} = db.transaction(() => {
          const source = readResource(p);
          if (shared.project(source).hash !== p.expectedHash) {
            throw GatewayError.conflict('导图或共享实例已变更，请保留草稿并重新打开');
          }
          const {file,resourceId} = source;
          const peers = shared.stage({file,resourceId,text});
          const {hash} = shared.project({file,resourceId,text});
          const before = vault.projectionIdentity(file);
          vault.writeTextAtomic(file,text,source.text);
          const after = vault.projectionIdentity(file);
          // SQLite may still fail to commit after the atomic rename. Never adopt a third-party edit.
          undo = () => db.transaction(() => {
            if (!after || vault.projectionIdentity(file) !== after || vault.readProjectionText(file) !== text ||
                !db.sqlExec('UPDATE storage_vfs_resources SET identity=? WHERE resource_id=? AND rel_path=? AND identity=?',
                  [after,resourceId,file,before]).changes) throw GatewayError.conflict('导图已在外部修改，请检查原件');
            vault.writeTextAtomic(file,source.text,text);
          });
          vfsFor().saved(file,resourceId);
          return {file,hash,peers};
        });
        undo = undefined;
        state.vault.suppressor.recordWrite(file, computeContentHash(text));
        for (const peer of peers) gateway.emitGatewayEvent({
          type:'rpc',ns:'storage.vfs',method:'write',ok:true,client:null,detail:{file:peer},ts:Date.now(),
        });
        return {file,hash};
      } catch (error) {
        undo?.();
        if (error instanceof Error && error.message.includes('投影目标已变更')) {
          throw GatewayError.conflict('导图内容已变更，请先重新打开');
        }
        throw projectionError(error);
      }
    },
  });

  gateway.registerNamespace('vault', {
    listEntries: async (p) => {
      const dirRel = typeof p.dir === 'string' && p.dir.trim() ? normalizeInside(p.dir, 'dir') : '';
      const vk = kernelsFor().vault;
      const dirStat = vk.stat(dirRel);
      if (!dirStat || !dirStat.isDirectory) {
        throw GatewayError.notFound(`目录不存在: ${dirRel || '.'}`);
      }
      const entries = vk.listDir(dirRel);
      const folders: Array<{ name: string; path: string; kind: 'folder'; mtimeMs: number }> = [];
      const maps: Array<{ name: string; path: string; kind: 'map'; mtimeMs: number }> = [];
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const mtimeMs = entry.mtimeMs ?? 0;
        if (entry.type === 'dir') {
          folders.push({ name: entry.name, path: entry.relPath, kind: 'folder', mtimeMs });
        } else if (
          entry.type === 'file' &&
          /\.(um|olook|mmd|mermaid)$/i.test(entry.name)
        ) {
          maps.push({ name: entry.name, path: entry.relPath, kind: 'map', mtimeMs });
        }
      }
      folders.sort((a, b) => a.name.localeCompare(b.name));
      maps.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
      return [...folders, ...maps];
    },

    move: async (p) => {
      const file = normalizeInside(p.file, 'file');
      // targetDir 允许空串 = vault 根目录
      const targetDir =
        typeof p.targetDir === 'string' && p.targetDir.trim() === ''
          ? ''
          : normalizeInside(p.targetDir, 'targetDir');
      const isMap = /\.(um|olook|mmd|mermaid)$/i.test(file);
      if (!isMap && (targetDir === file || targetDir.startsWith(`${file}/`))) {
        throw GatewayError.invalidParams('不能将文件夹移入自身或其子目录下');
      }
      const toRelPath = targetDir ? `${targetDir}/${path.posix.basename(file)}` : path.posix.basename(file);
      if (file === toRelPath) return { from: file, to: file };
      const vk = kernelsFor().vault;
      if (vk.exists(toRelPath)) throw GatewayError.conflict(`目标已存在: ${toRelPath}`);
      try {
        vk.movePath(file, toRelPath);
      } catch (e) {
        throw wrap(e);
      }
      return { from: file, to: toRelPath };
    },

    writeConflictCopy: async (p) => {
      const file = normalizeInside(p.file, 'file');
      if (p.document === undefined) throw GatewayError.invalidParams('`document` 必填');
      try {
        return await state.vault.writeConflictCopy(file, p.document as never);
      } catch (e) {
        throw wrap(e);
      }
    },

    /**
     * 直读 .um / .olook / .mmd 文件原始文本（DSL、旧版 JSON 或 Mermaid 图源原样返回）：
     * 供 VS Code FileSystemProvider / 纯文本编辑模式直接展示与保存。
     */
    readText: async (p) => {
      const file = normalizeInside(p.file, 'file');
      if (!/\.(um|olook|mmd|mermaid)$/i.test(file)) {
        throw GatewayError.invalidParams('`file` 仅支持 .um / .olook / .mmd / .mermaid 导图文件');
      }
      let text: string;
      try {
        text = await state.vault.vaultFs.readText(file);
      } catch (e) {
        throw wrap(e);
      }
      return { file, text };
    },

    /**
     * 直写 .um / .olook / .mmd / .mermaid 文件文本：
     * - .um / .olook：先经 parseUmFile 结构校验（DSL 与旧版 JSON 均可）
     * - .mmd / .mermaid：纯 Mermaid 图源，不做 .um 结构校验（非空字符串即可）
     * 校验通过后原子落盘并登记 WriteSuppressor 自写抑制，返回内容哈希。
     */
    writeText: async (p) => {
      const file = normalizeInside(p.file, 'file');
      validateMapText(file, p.text);
      const vault = state.vault;
      if (p.expectedVaultRoot !== undefined) {
        if (typeof p.expectedVaultRoot !== 'string' || !p.expectedVaultRoot.trim()) {
          throw GatewayError.invalidParams('`expectedVaultRoot` 必须为非空字符串');
        }
        if (p.expectedVaultRoot !== vault.root) {
          throw GatewayError.conflict('当前资料库已切换，请重新打开导图');
        }
      }
      for (const option of ['create', 'overwrite']) {
        if (p[option] !== undefined && typeof p[option] !== 'boolean') {
          throw GatewayError.invalidParams(`参数 \`${option}\` 必须为布尔值`);
        }
      }
      const hash = computeContentHash(p.text);
      if (new SharedInstances(kernelsFor()).protects(file) || SharedInstances.hasSnapshot(file,p.text)) {
        throw GatewayError.conflict('含共享节点的导图必须通过 VFS 核对版本后保存');
      }
      try {
        const boundResource = vfsFor().verified(file);
        if (p.create === false || p.overwrite === false || boundResource) {
          // 同步检查并原子替换，避免两个新建请求在 await 期间都判定文件不存在。
          const kernel = kernelsFor().vault;
          if (kernel.vaultRoot !== vault.root) throw GatewayError.conflict('当前资料库已切换');
          const previous = kernel.readProjectionText(file);
          if (previous === null && p.create === false) throw GatewayError.notFound(`文件不存在: ${file}`);
          if (previous !== null && p.overwrite === false) throw GatewayError.conflict(`文件已存在: ${file}`);
          kernel.writeTextAtomic(file, p.text, previous);
          if (boundResource) vfsFor().saved(file, boundResource);
          vault.suppressor.recordWrite(file, hash);
        } else {
          vault.suppressor.recordWrite(file, hash);
          await vault.vaultFs.writeText(file, p.text);
        }
      } catch (e) {
        if (e instanceof Error && e.message.includes('投影目标已变更')) {
          throw GatewayError.conflict(`文件已变更: ${file}`);
        }
        throw wrap(e);
      }
      return { file, hash };
    },

    ensureFolder: async (p) => {
      const dir = normalizeInside(p.dir, 'dir');
      const vk = kernelsFor().vault;
      if (vk.exists(dir)) throw GatewayError.conflict(`文件夹已存在: ${dir}`);
      vk.ensureDir(dir);
      return { dir };
    },

    deleteFolder: async (p) => {
      const dir = normalizeInside(p.dir, 'dir');
      const vk = kernelsFor().vault;
      const deleted = vk.deleteIfExists(dir, { recursive: true });
      return { dir, deleted };
    },

    renameEntry: async (p) => {
      const target = normalizeInside(p.path, 'path');
      const requestedName = cleanName(p.newName);
      const vk = kernelsFor().vault;
      const fromStat = vk.stat(target);
      if (!fromStat) throw GatewayError.notFound(`条目不存在: ${target}`);
      const parentRel = path.posix.dirname(target) === '.' ? '' : path.posix.dirname(target);
      const toRelPath = parentRel ? `${parentRel}/${requestedName}` : requestedName;
      if (target !== toRelPath) {
        const toStat = vk.stat(toRelPath);
        if (toStat) {
          const samePhysicalEntry = fromStat.dev === toStat.dev && fromStat.ino === toStat.ino;
          if (!samePhysicalEntry) {
            throw GatewayError.conflict(`目标已存在: ${toRelPath}`);
          }
        }
      }
      try {
        vk.movePath(target, toRelPath, { overwrite: true });
      } catch (e) {
        throw wrap(e);
      }
      return { from: target, to: toRelPath };
    },

    info: async () => {
      const vault = state.vault;
      const meta = await vault.readMetadata();
      let mapCount = 0;
      try {
        mapCount = (await vault.listMaps()).length;
      } catch { /* ignore */ }
      return {
        root: vault.root,
        workspaceRoot: gateway.services.workspaceRoot ?? vault.root,
        materialsRoot: gateway.services.materialsRoot,
        productRoot: gateway.services.productRoot ?? gateway.services.product?.productRoot,
        name: meta?.name ?? path.basename(vault.root),
        initialized: meta !== null,
        mapCount,
      };
    },

    listVaults: async (): Promise<VaultListItem[]> => {
      const currentRoot = state.rootAbs;
      const known = await registry.list();
      const items: VaultListItem[] = known.map((v) => ({
        id: v.id,
        name: v.name,
        path: v.path,
        lastOpened: v.lastOpened,
        current: path.resolve(v.path) === currentRoot,
      }));
      if (!items.some((item) => path.resolve(item.path) === currentRoot)) {
        let meta: { id?: string; name?: string } | null = null;
        try {
          meta = await state.vault.readMetadata();
        } catch { /* ignore */ }
        items.unshift({
          id: meta?.id ?? '',
          name: meta?.name ?? path.basename(currentRoot),
          path: currentRoot,
          lastOpened: 0,
          current: true,
        });
      }
      items.sort(
        (a, b) => Number(b.current) - Number(a.current) || (b.lastOpened || 0) - (a.lastOpened || 0)
      );
      return items;
    },

    switchVault: async (p): Promise<VaultSwitchResult> => {
      const rawPath =
        typeof p.path === 'string' && p.path.trim()
          ? p.path.trim()
          : typeof p.root === 'string' && p.root.trim()
            ? p.root.trim()
            : '';
      if (!rawPath) {
        throw GatewayError.invalidParams('`path` 或 `root` 必须为非空字符串（目标 Vault 根目录，服务端本地绝对路径）');
      }
      const expandTilde = (val: string): string =>
        val.startsWith('~/') ? path.join(os.homedir(), val.slice(2)) : val;
      const targetRoot = path.resolve(expandTilde(rawPath));
      const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : undefined;
      const materialsRoot =
        typeof p.materialsRoot === 'string' && p.materialsRoot.trim()
          ? path.resolve(expandTilde(p.materialsRoot.trim()))
          : undefined;
      const productRoot =
        typeof p.productRoot === 'string' && p.productRoot.trim()
          ? path.resolve(expandTilde(p.productRoot.trim()))
          : undefined;

      return performVaultSwitch(targetRoot, name, {
        ...(materialsRoot ? { materialsRoot } : {}),
        ...(productRoot ? { productRoot } : {}),
      });
    },

    /**
     * 基于文件夹导入 Vault：校验目录 → UniVault.open 初始化（登记注册表）→
     * 可选根概览导图、统计目录与数据集数量。
     * switchTo !== false 时复用 switchVault 的动态切换逻辑（服务端全端联动 + vault-switched 广播）。
     */
    importFolder: async (p) => {
      const rawPath = typeof p.path === 'string' ? p.path.trim() : '';
      if (!rawPath) {
        throw GatewayError.invalidParams('`path` 必须为非空字符串（待导入文件夹，服务端本地绝对路径）');
      }
      const expanded = rawPath.startsWith('~/')
        ? path.join(os.homedir(), rawPath.slice(2))
        : rawPath;
      const targetRoot = path.resolve(expanded);
      const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : undefined;

      let imported;
      try {
        imported = await importFolderAsVault(targetRoot, {
          name,
          createRootMap: p.createRootMap !== false,
          registry,
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (/文件夹不存在/.test(msg)) throw GatewayError.notFound(msg);
        if (/目标不是文件夹/.test(msg)) throw GatewayError.invalidParams(msg);
        throw GatewayError.internal(msg);
      }

      const switchTo = p.switchTo !== false;
      if (switchTo) {
        await performVaultSwitch(imported.root, imported.vaultName);
      }
      return {
        root: imported.root,
        name: imported.vaultName,
        mapCount: imported.mapCount,
        indexedItems: imported.indexedItems,
        createdRootMap: imported.createdRootMap,
        switched: switchTo,
      };
    },

    readSourceSlice: async (p) => {
      const target = normalizeInside(p.path, 'path');
      const start = Math.max(1, Math.floor(Number(p.startLine)) || 1);
      const requestedEnd = Math.floor(Number(p.endLine)) || start;
      const end = Math.min(start + MAX_SLICE_LINES - 1, Math.max(start, requestedEnd));
      const vk = kernelsFor().vault;
      const stat = vk.stat(target);
      if (!stat || !stat.isFile || stat.size > MAX_SLICE_BYTES) {
        throw GatewayError.notFound(`源文件不存在或不可读: ${target}`);
      }
      const content = vk.readText(target);
      const selected = codeLines(content).slice(start - 1, end);
      const lines = selected.map(line => line.replace(/(?:\r\n?|\n)$/, ''));
      return { lines, source: selected.join(''), mtimeMs: stat.mtimeMs };
    },
  });

  const readAlgorithmPage = (params: Record<string, unknown>) => {
    if (!isDatasetPage(params)) throw GatewayError.invalidParams('无效的题库视图或分页条件');
    let page;
    try {
      page = virtualDatasetPage(kernelsFor(), currentScope(), params);
    } catch {
      throw GatewayError.internal('题库索引读取失败，请检查当前资料库');
    }
    if (page === 'conflict') throw GatewayError.conflict('题库或资料库已切换，请刷新后重试');
    if (page === 'not_found') throw GatewayError.notFound('当前题库修订尚无该索引');
    return page;
  };
  const readVirtual = ({category, ...params}: Record<string, unknown>) => {
    if (category !== (params.id === 'algorithm.problems' ? 'graphs' : 'tables')) {
      throw GatewayError.invalidParams('题库视图分类不匹配');
    }
    return readAlgorithmPage({offset:0, limit:25, ...params});
  };
  gateway.registerNamespace('algorithm', {
    datasets: (params) => {
      if (Object.keys(params).length) throw GatewayError.invalidParams('题库目录不接受参数');
      return virtualDatasets();
    },
    dataset: readAlgorithmPage,
    query: (params) => {
      if (Object.keys(params).length !== 1 || !Object.hasOwn(params, 'filter') || !isAlgorithmQueryFilter(params.filter)) {
        throw GatewayError.invalidParams('无效的算法题查询条件，按赛事或难度筛选时请指定站点');
      }
      try {
        return queryPublicProblems(kernelsFor(), params.filter);
      } catch {
        throw GatewayError.internal('算法题库读取失败，请检查当前资料库');
      }
    },
  });

  // ---------- dataset.* 命名空间（唯一权威真相源：KernelDatasetStore = DB + Pointer + Vault Kernel） ----------

  const attachDatasetFilePath = (data: unknown, filePath?: string): unknown => {
    if (!filePath || !data || typeof data !== 'object' || Array.isArray(data)) {
      return data;
    }
    return { ...(data as Record<string, unknown>), filePath };
  };

  // Transport-only metadata. Never persist these client hints as part of a TableDB payload.
  const tensorBinding = (id: string) => {
    const tensor = datasetStoreFor().tensors.read(id);
    return tensor ? {
      revision: tensor.revision,
      elements: tensor.toJSON().cells.map(({ id: elementId, at: [rowId, columnId] }) =>
        ({ elementId, rowId, columnId })),
    } : null;
  };
  const presentDataset = (entry: {id:string; category:string; data:unknown; filePath?:string}, include:unknown) => {
    const data = attachDatasetFilePath(entry.data, entry.filePath);
    if (include !== true || entry.category !== 'tables' || !data || typeof data !== 'object' || Array.isArray(data)) return data;
    return { ...data, tensorBinding: tensorBinding(entry.id) };
  };

  gateway.registerNamespace('dataset', {
    list: async (p) => {
      try {
        const category = p.category === undefined ? undefined : String(p.category);
        if (category !== undefined && !KERNEL_DATASET_CATEGORY_SET.has(category)) {
          throw GatewayError.invalidParams(`未知数据集分类: ${category}`);
        }
        const items = datasetStoreFor()
          .listEntries(category)
          .map((entry) => presentDataset(entry, p.includeTensor));
        if (p.includeVirtual === true && (!category || category === 'tables' || category === 'graphs')) {
          const {revision, vaultScope, datasets} = virtualDatasets();
          for (const d of datasets) {
            if (!category || category === d.category) items.push({...d, revision, vaultScope, readMethod: 'algorithm.dataset'});
          }
        }
        return items;
      } catch (e) {
        throw mapDatasetError(e);
      }
    },

    read: async (p) => {
      const category = String(p.category ?? '');
      if (isVirtualDatasetId(p.id)) return readVirtual(p);
      if (!KERNEL_DATASET_CATEGORY_SET.has(category)) {
        throw GatewayError.invalidParams(`未知数据集分类: ${category}`);
      }
      try {
        const id = sanitizeDatasetId(typeof p.id === 'string' ? p.id : '');
        const entry = datasetStoreFor().readEntry(category, id);
        if (entry === null) {
          throw GatewayError.notFound(`数据集不存在: ${category}/${id}`);
        }
        return presentDataset(entry, p.includeTensor);
      } catch (e) {
        throw mapDatasetError(e);
      }
    },

    get: async (p) => {
      const category = String(p.category ?? '');
      if (isVirtualDatasetId(p.id)) return readVirtual(p);
      if (!KERNEL_DATASET_CATEGORY_SET.has(category)) {
        throw GatewayError.invalidParams(`未知数据集分类: ${category}`);
      }
      try {
        const id = sanitizeDatasetId(typeof p.id === 'string' ? p.id : '');
        const entry = datasetStoreFor().readEntry(category, id);
        if (entry === null) {
          throw GatewayError.notFound(`数据集不存在: ${category}/${id}`);
        }
        return presentDataset(entry, p.includeTensor);
      } catch (e) {
        throw mapDatasetError(e);
      }
    },

    save: async (p) => {
      const category = String(p.category ?? '');
      if (isVirtualDatasetId(p.id)) throw GatewayError.invalidParams('题库索引为只读视图');
      if (!KERNEL_DATASET_CATEGORY_SET.has(category)) {
        throw GatewayError.invalidParams(`未知数据集分类: ${category}`);
      }
      if (p.data === undefined) throw GatewayError.invalidParams('`data` 必填');
      try {
        const id = sanitizeDatasetId(typeof p.id === 'string' ? p.id : '');
        const saved = datasetStoreFor().save(category, id, p.data);
        return {
          id: saved.id,
          pointerId: saved.pointerId,
          ...(category === 'tables' && p.includeTensor === true ? { tensorBinding: tensorBinding(id) } : {}),
          ...(saved.filePath ? { filePath: saved.filePath } : {}),
        };
      } catch (e) {
        throw mapDatasetError(e);
      }
    },

    delete: async (p) => {
      const category = String(p.category ?? '');
      if (isVirtualDatasetId(p.id)) throw GatewayError.invalidParams('题库索引为只读视图');
      if (!KERNEL_DATASET_CATEGORY_SET.has(category)) {
        throw GatewayError.invalidParams(`未知数据集分类: ${category}`);
      }
      try {
        const id = sanitizeDatasetId(typeof p.id === 'string' ? p.id : '');
        return datasetStoreFor().delete(category, id);
      } catch (e) {
        throw mapDatasetError(e);
      }
    },

    /** 双向同步 SQLite tables/graphs 与磁盘 .ustd/.usgd 拆分文件产物 */
    syncFiles: async () => {
      try {
        return syncDatasetDbFiles(datasetStoreFor(), state.rootAbs);
      } catch (e) {
        throw mapDatasetError(e);
      }
    },

    /**
     * Zotero → PapersDataset 同步：
     * Local API（localhost:23119）优先，未启动自动降级 ~/Zotero/zotero.sqlite 直读；
     * 规范化为 literature 强模式数据集（id: 'papers'），写入 KernelDatasetStore 并对齐 Pointer Kernel。
     */
    syncZotero: async (p) => {
      const collection =
        typeof p.collection === 'string' && p.collection.trim() ? p.collection.trim() : undefined;
      const limit =
        p.limit === undefined
          ? undefined
          : typeof p.limit === 'number' && Number.isFinite(p.limit) && p.limit > 0
            ? Math.floor(p.limit)
            : (() => {
                throw GatewayError.invalidParams('`limit` 必须为正数');
              })();

      const db = resolveDbForSync();
      try {
        return await db.syncZoteroToPapers({
          collection,
          limit,
          datasetStore: datasetStoreFor(),
        });
      } catch (e) {
        if (e instanceof ZoteroUnavailableError) {
          throw GatewayError.internal(`Zotero 同步不可用：${e.message}`);
        }
        const msg = e instanceof Error ? e.message : String(e);
        if (/Zotero 分类不存在/.test(msg)) {
          throw GatewayError.invalidParams(msg);
        }
        throw GatewayError.internal(`Zotero 同步失败: ${msg}`);
      }
    },

    /** Zotero 双通道健康探活（Local API / sqlite 可用性报告） */
    zoteroHealth: async () => new ZoteroLocalAdapter({web:kernelsFor().web}).checkHealth(),

    /** Only the attachment key crosses the VS Code boundary. Outbound transport is installed by the host. */
    zoteroAnnotations: async (p) => {
      const { attachmentKey } = p;
      if (Object.keys(p).length !== 1 || typeof attachmentKey !== 'string' || !/^[A-Z0-9]{8}$/.test(attachmentKey)) {
        throw GatewayError.invalidParams('需要有效的 Zotero 附件标识');
      }
      const url = 'http://127.0.0.1:23119/api/users/0/items/' + attachmentKey + '/children?itemType=annotation&limit=500';
      try {
        const rows = await kernelsFor().web.getJson<unknown>(url, {timeoutMs:1500, retries:0, cacheTtlMs:false});
        if (!Array.isArray(rows)) throw new Error('invalid annotations');
        const fields = ['annotationText', 'annotationComment', 'annotationColor', 'annotationPageLabel',
          'annotationSortIndex', 'annotationPosition', 'annotationType'];
        return rows.slice(0, 500).flatMap(row => {
          if (row?.data?.itemType !== 'annotation' || row.data.parentItem !== attachmentKey ||
              typeof row.key !== 'string' || !/^[A-Z0-9]{8}$/.test(row.key)) return [];
          const key = row.key;
          const version = Number.isSafeInteger(row.version) ? row.version : 0;
          const data: Record<string, unknown> = {key, version, itemType:'annotation'};
          for (const field of fields) if (typeof row.data[field] === 'string') data[field] = row.data[field];
          return [{key, version, data}];
        });
      } catch {
        throw GatewayError.internal('Zotero 批注读取不可用，请检查 UniFlowEngine 服务和授权。');
      }
    },

    // ---------- 用户虚拟文件夹（DB + Pointer Kernel 权威存储） ----------

    listVirtualFolders: async () => ({
      vaultName: await activeVaultName(),
      folders: datasetStoreFor().listVirtualFolders(),
    }),

    /** 新建用户虚拟文件夹（拒绝空名 / 重名 / 系统保留 .sort） */
    createVirtualFolder: async (p) => {
      try {
        const folder = datasetStoreFor().createVirtualFolder(
          typeof p.name === 'string' ? p.name : ''
        );
        return { folder };
      } catch (e) {
        throw mapDatasetError(e);
      }
    },

    /** 把 DB/Vault 数据项放入虚拟文件夹（幂等，同步刷新 Pointer Kernel compose 成员） */
    assignVirtualFolder: async (p) => {
      const folderId = typeof p.folderId === 'string' ? p.folderId : '';
      const category = String(p.category ?? '');
      const id = typeof p.id === 'string' ? p.id : '';
      try {
        const folders = datasetStoreFor().assignVirtualFolder(folderId, category, id);
        return { folders };
      } catch (e) {
        throw mapDatasetError(e);
      }
    },

    /** 从虚拟文件夹移除数据项引用（不删除数据项本身，同步刷新 Pointer Kernel compose 成员） */
    removeFromVirtualFolder: async (p) => {
      const folderId = typeof p.folderId === 'string' ? p.folderId : '';
      const category = String(p.category ?? '');
      const id = typeof p.id === 'string' ? p.id : '';
      try {
        const folders = datasetStoreFor().removeFromVirtualFolder(folderId, category, id);
        return { folders };
      } catch (e) {
        throw mapDatasetError(e);
      }
    },

    // 旧客户端仍可能调用这个入口。明确告知替代查询，避免改写任何旧数据。
    rebuildVaultIndex: async () => {
      throw GatewayError.methodNotFound(
        'dataset.rebuildVaultIndex 已废弃，请使用 storage.systemTables.query 查询 vault_files。'
      );
    },

    /**
     * Unidata SQL / openCypher 只读查询控制台：
     * 强制只读边界（仅允许 SELECT / WITH / EXPLAIN / 只读 PRAGMA），禁止写操作与 DDL。
     */
    queryConsole: async (p) => {
      const mode = p.mode === 'cypher' ? 'cypher' : p.mode === 'sql' ? 'sql' : null;
      if (!mode) {
        throw GatewayError.invalidParams('`mode` 必须为 "sql" 或 "cypher"');
      }
      const query = typeof p.query === 'string' ? p.query.trim() : '';
      if (!query) {
        throw GatewayError.invalidParams('`query` 必须为非空字符串');
      }
      const rawLimit = typeof p.limit === 'number' && Number.isFinite(p.limit) && p.limit > 0
        ? Math.min(Math.floor(p.limit), 2000)
        : 200;
      const db = kernelsFor().db;
      const startedAt = Date.now();

      try {
        let records: Array<Record<string, unknown>>;
        if (mode === 'sql') {
          const safeSql = assertSafeReadOnlySql(query);
          const params = p.params as Parameters<typeof db.sqlQuery>[1];
          records = db.sqlQuery<Record<string, unknown>>(safeSql, params);
        } else {
          const params =
            p.params && typeof p.params === 'object' && !Array.isArray(p.params)
              ? (p.params as Record<string, unknown>)
              : {};
          records = db.cypher<Record<string, unknown>>(query, params);
        }

        const sliced = records.slice(0, rawLimit);
        const columns = sliced.length > 0 ? Object.keys(sliced[0]!) : [];
        const rows = sliced.map((rec) => columns.map((col) => rec[col]));
        return {
          columns,
          rows,
          rowCount: rows.length,
          durationMs: Date.now() - startedAt,
          mode,
        };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (/禁止|拒绝|仅允许|不能为空|语法错误|只读/.test(msg)) {
          throw GatewayError.invalidParams(msg);
        }
        throw GatewayError.internal(msg);
      }
    },
  });

  // ---------- cards.* 间隔重复记忆卡命名空间 ----------
  const mapCardsError = (e: unknown): GatewayError => {
    if (e instanceof GatewayError) return e;
    const msg = e instanceof Error ? e.message : String(e);
    if (e instanceof Error && e.name === 'CardsStoreError') {
      const kind = (e as { kind?: unknown }).kind;
      return kind === 'not-found' ? GatewayError.notFound(msg) : GatewayError.invalidParams(msg);
    }
    return GatewayError.internal(msg);
  };

  const cardsHandlers: Record<string, (params: Record<string, unknown>) => Promise<unknown>> = {
    backendInfo: async () => {
      try {
        return await cardsStoreFor().backendInfo();
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    listDecks: async () => {
      try {
        return await cardsStoreFor().listDecks();
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    upsertDeck: async (p) => {
      const name = typeof p.name === 'string' ? p.name : '';
      if (!name.trim()) throw GatewayError.invalidParams('`name` 必须为非空字符串（支持 Parent::Child 层级）');
      try {
        return await cardsStoreFor().upsertDeck({
          id: typeof p.id === 'string' && p.id ? p.id : undefined,
          name,
          dailyNewLimit: typeof p.dailyNewLimit === 'number' ? p.dailyNewLimit : undefined,
          dailyReviewLimit: typeof p.dailyReviewLimit === 'number' ? p.dailyReviewLimit : undefined,
          desiredRetention: typeof p.desiredRetention === 'number' ? p.desiredRetention : undefined,
        });
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    deleteDeck: async (p) => {
      const id = typeof p.id === 'string' && p.id ? p.id : '';
      if (!id) throw GatewayError.invalidParams('`id` 必须为非空字符串');
      try {
        return await cardsStoreFor().deleteDeck({ id });
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    listModels: async () => {
      try {
        return await cardsStoreFor().listModels();
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    upsertModel: async (p) => {
      const name = typeof p?.name === 'string' ? p.name : '';
      if (!name.trim()) throw GatewayError.invalidParams('`name` 必须为非空字符串');
      if (!Array.isArray(p?.fields) || p.fields.length === 0) {
        throw GatewayError.invalidParams('`fields` 必须为非空字符串数组');
      }
      if (!Array.isArray(p?.templates) || p.templates.length === 0) {
        throw GatewayError.invalidParams('`templates` 必须为非空数组');
      }
      try {
        return await cardsStoreFor().upsertModel({
          id: typeof p.id === 'string' && p.id.trim() ? p.id.trim() : undefined,
          name,
          type: p.type === 'cloze' ? 'cloze' : p.type === 'standard' || p.type === undefined ? 'standard' : (p.type as 'standard' | 'cloze'),
          fields: p.fields as string[],
          templates: p.templates as Array<{ name?: string; front: string; back: string }>,
          css: typeof p.css === 'string' ? p.css : undefined,
        });
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    deleteModel: async (p) => {
      const id = typeof p?.id === 'string' && p.id.trim() ? p.id.trim() : '';
      if (!id) throw GatewayError.invalidParams('`id` 必须为非空字符串');
      try {
        return await cardsStoreFor().deleteModel({ id });
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    listLectures: async () => {
      try {
        return await cardsStoreFor().listLectures();
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    upsertLecture: async (p) => {
      const name = typeof p?.name === 'string' ? p.name : '';
      if (!name.trim()) throw GatewayError.invalidParams('`name` 必须为非空字符串（支持 Parent::Child 层级）');
      try {
        return await cardsStoreFor().upsertLecture({
          id: typeof p.id === 'string' && p.id.trim() ? p.id.trim() : undefined,
          name,
          description: typeof p.description === 'string' ? p.description : undefined,
          sourcePointer: typeof p.sourcePointer === 'string' ? p.sourcePointer : undefined,
          dailyNewLimit: typeof p.dailyNewLimit === 'number' ? p.dailyNewLimit : undefined,
          dailyReviewLimit: typeof p.dailyReviewLimit === 'number' ? p.dailyReviewLimit : undefined,
          desiredRetention: typeof p.desiredRetention === 'number' ? p.desiredRetention : undefined,
        });
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    deleteLecture: async (p) => {
      const id = typeof p?.id === 'string' && p.id.trim() ? p.id.trim() : '';
      if (!id) throw GatewayError.invalidParams('`id` 必须为非空字符串');
      try {
        return await cardsStoreFor().deleteLecture({
          id,
          deleteOrphanNotes: typeof p.deleteOrphanNotes === 'boolean' ? p.deleteOrphanNotes : undefined,
        });
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    setNoteLectures: async (p) => {
      const noteId = typeof p?.noteId === 'string' && p.noteId.trim() ? p.noteId.trim() : '';
      if (!noteId) throw GatewayError.invalidParams('`noteId` 必须为非空字符串');
      if (!Array.isArray(p?.lectureIds)) throw GatewayError.invalidParams('`lectureIds` 必须为字符串数组');
      try {
        return await cardsStoreFor().setNoteLectures({
          noteId,
          lectureIds: p.lectureIds as string[],
        });
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    addNotesToLecture: async (p) => {
      const lectureId = typeof p?.lectureId === 'string' && p.lectureId.trim() ? p.lectureId.trim() : '';
      if (!lectureId) throw GatewayError.invalidParams('`lectureId` 必须为非空字符串');
      if (!Array.isArray(p?.noteIds)) throw GatewayError.invalidParams('`noteIds` 必须为字符串数组');
      try {
        return await cardsStoreFor().addNotesToLecture({
          lectureId,
          noteIds: p.noteIds as string[],
        });
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    removeNotesFromLecture: async (p) => {
      const lectureId = typeof p?.lectureId === 'string' && p.lectureId.trim() ? p.lectureId.trim() : '';
      if (!lectureId) throw GatewayError.invalidParams('`lectureId` 必须为非空字符串');
      if (!Array.isArray(p?.noteIds)) throw GatewayError.invalidParams('`noteIds` 必须为字符串数组');
      try {
        return await cardsStoreFor().removeNotesFromLecture({
          lectureId,
          noteIds: p.noteIds as string[],
        });
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    listCards: async (p) => {
      try {
        return await cardsStoreFor().listCards({
          query: typeof p.query === 'string' && p.query.trim() ? p.query : undefined,
          deckId: typeof p.deckId === 'string' && p.deckId ? p.deckId : undefined,
          lectureId: typeof p.lectureId === 'string' && p.lectureId ? p.lectureId : undefined,
          limit: typeof p.limit === 'number' ? p.limit : undefined,
        });
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    upsertNote: async (p) => {
      if (!p || typeof p.modelId !== 'string' || !p.modelId) {
        throw GatewayError.invalidParams('`modelId` 必填（basic / basic-reversed / cloze 或自定义模型 id）');
      }
      if (p.lectureIds !== undefined && !Array.isArray(p.lectureIds)) {
        throw GatewayError.invalidParams('`lectureIds` 必须为字符串数组');
      }
      try {
        return await cardsStoreFor().upsertNote({
          id: typeof p.id === 'string' && p.id ? p.id : undefined,
          modelId: p.modelId,
          deckId: typeof p.deckId === 'string' && p.deckId ? p.deckId : undefined,
          lectureIds: Array.isArray(p.lectureIds) ? (p.lectureIds as string[]) : undefined,
          fields: (p.fields ?? {}) as Record<string, string>,
          tags: Array.isArray(p.tags) ? (p.tags as string[]) : [],
          sourcePointer: typeof p.sourcePointer === 'string' ? p.sourcePointer : undefined,
        });
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    deleteNotes: async (p) => {
      if (!Array.isArray(p?.noteIds)) throw GatewayError.invalidParams('`noteIds` 必须为字符串数组');
      try {
        return await cardsStoreFor().deleteNotes({ noteIds: p.noteIds as string[] });
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    getQueue: async (p) => {
      try {
        return await cardsStoreFor().getQueue({
          deckId: typeof p.deckId === 'string' && p.deckId ? p.deckId : undefined,
          lectureId: typeof p.lectureId === 'string' && p.lectureId ? p.lectureId : undefined,
          limit: typeof p.limit === 'number' ? p.limit : undefined,
        });
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    answer: async (p) => {
      const rating = Number(p.rating);
      if (![1, 2, 3, 4].includes(rating)) throw GatewayError.invalidParams('`rating` 必须为 1(Again)/2(Hard)/3(Good)/4(Easy)');
      if (typeof p.cardId !== 'string' || !p.cardId) throw GatewayError.invalidParams('`cardId` 必填');
      try {
        return await cardsStoreFor().answer({
          cardId: p.cardId,
          rating: rating as 1 | 2 | 3 | 4,
          elapsedMs: typeof p.elapsedMs === 'number' ? p.elapsedMs : undefined,
        });
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    undo: async () => {
      try {
        return await cardsStoreFor().undo();
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    setCardState: async (p) => {
      if (!Array.isArray(p?.cardIds) || p.cardIds.length === 0) {
        throw GatewayError.invalidParams('`cardIds` 必须为非空字符串数组');
      }
      try {
        return await cardsStoreFor().setCardState({
          cardIds: p.cardIds as string[],
          suspended: typeof p.suspended === 'boolean' ? p.suspended : undefined,
          buried: typeof p.buried === 'boolean' ? p.buried : undefined,
          flag: typeof p.flag === 'number' ? p.flag : undefined,
          deckId: typeof p.deckId === 'string' && p.deckId ? p.deckId : undefined,
        });
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    stats: async (p) => {
      try {
        return await cardsStoreFor().stats({
          deckId: typeof p?.deckId === 'string' && p.deckId ? p.deckId : undefined,
          lectureId: typeof p?.lectureId === 'string' && p.lectureId ? p.lectureId : undefined,
          days: typeof p?.days === 'number' ? p.days : undefined,
        });
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    previewNote: async (p) => {
      if (typeof p?.modelId !== 'string' || !p.modelId) throw GatewayError.invalidParams('`modelId` 必填');
      try {
        return await cardsStoreFor().previewNote({
          modelId: p.modelId,
          fields: (p.fields ?? {}) as Record<string, string>,
          ord: typeof p.ord === 'number' ? p.ord : undefined,
        });
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    seedDemo: async () => {
      try {
        return await cardsStoreFor().seedDemo();
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    importApkg: async (p) => {
      const filePath = typeof p.filePath === 'string' ? p.filePath : '';
      if (!filePath.trim()) throw GatewayError.invalidParams('`filePath` 必须为非空路径');
      try {
        return await cardsStoreFor().importApkg({ filePath });
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    exportApkg: async (p) => {
      try {
        return await cardsStoreFor().exportApkg({
          outPath: typeof p.outPath === 'string' && p.outPath.trim() ? p.outPath : undefined,
          deckId: typeof p.deckId === 'string' && p.deckId.trim() ? p.deckId : undefined,
          includeScheduling: typeof p.includeScheduling === 'boolean' ? p.includeScheduling : undefined,
          includeMedia: typeof p.includeMedia === 'boolean' ? p.includeMedia : undefined,
        });
      } catch (e) {
        throw mapCardsError(e);
      }
    },

    optimizeFsrs: async (p) => {
      try {
        return await cardsStoreFor().optimizeFsrs({
          deckId: typeof p?.deckId === 'string' && p.deckId.trim() ? p.deckId : undefined,
          healthCheck: typeof p?.healthCheck === 'boolean' ? p.healthCheck : undefined,
        });
      } catch (e) {
        throw mapCardsError(e);
      }
    },
  };

  gateway.registerNamespace('cards', cardsHandlers);
  gateway.registerNamespace('anki', cardsHandlers);

  const mapCardsArtifactError = (e: unknown): GatewayError => {
    if (e instanceof GatewayError) return e;
    const msg = e instanceof Error ? e.message : String(e);
    if (/不存在|ENOENT|not found/i.test(msg)) return GatewayError.notFound(msg);
    if (/无效|必须|不能为空|重复|仅支持|安全错误|越界/.test(msg)) {
      return GatewayError.invalidParams(msg);
    }
    return mapCardsError(e);
  };

  const cardsArtifactStoreFor = (): UniAnkiArtifactStore =>
    new UniAnkiArtifactStore(kernelsFor().vault, cardsStoreFor());

  const cardsArtifactsHandlers: Record<
    string,
    (params: Record<string, unknown>) => Promise<unknown>
  > = {
    list: async () => {
      try {
        return await cardsArtifactStoreFor().list();
      } catch (e) {
        throw mapCardsArtifactError(e);
      }
    },
    get: async (p) => {
      const kind = typeof p.kind === 'string' ? (p.kind as UniAnkiArtifactKind) : ('' as UniAnkiArtifactKind);
      const id = typeof p.id === 'string' ? p.id : '';
      if (!kind || !id.trim()) {
        throw GatewayError.invalidParams('`kind` 与 `id` 必须为非空字符串');
      }
      try {
        return await cardsArtifactStoreFor().get({ kind, id });
      } catch (e) {
        throw mapCardsArtifactError(e);
      }
    },
    upsert: async (p) => {
      const kind = typeof p.kind === 'string' ? (p.kind as UniAnkiArtifactKind) : ('' as UniAnkiArtifactKind);
      const artifact = p.artifact;
      if (!kind) throw GatewayError.invalidParams('`kind` 必须为 uat 或 uap');
      if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) {
        throw GatewayError.invalidParams('`artifact` 必须为对象');
      }
      try {
        return await cardsArtifactStoreFor().upsert({
          kind,
          artifact: artifact as UniAnkiArtifactUpsertInput['artifact'],
        });
      } catch (e) {
        throw mapCardsArtifactError(e);
      }
    },
    delete: async (p) => {
      const kind = typeof p.kind === 'string' ? (p.kind as UniAnkiArtifactKind) : ('' as UniAnkiArtifactKind);
      const id = typeof p.id === 'string' ? p.id : '';
      if (!kind || !id.trim()) {
        throw GatewayError.invalidParams('`kind` 与 `id` 必须为非空字符串');
      }
      try {
        return await cardsArtifactStoreFor().delete({ kind, id });
      } catch (e) {
        throw mapCardsArtifactError(e);
      }
    },
  };

  gateway.registerNamespace('cards.artifacts', cardsArtifactsHandlers);
  gateway.registerNamespace('anki.artifacts', cardsArtifactsHandlers);

  // ---------- materials.* UniMaterials 复合原料库命名空间 ----------
  const mapMaterialsError = (e: unknown): GatewayError => {
    if (e instanceof GatewayError) return e;
    if (e instanceof ZoteroUnavailableError) {
      return GatewayError.internal(`Zotero 同步不可用：${e.message}`);
    }
    const msg = e instanceof Error ? e.message : String(e);
    if (/不存在|ENOENT|not found/i.test(msg)) return GatewayError.notFound(msg);
    if (/已存在|已被占用|环路冲突|conflict/i.test(msg)) return GatewayError.conflict(msg);
    if (
      /无效|必须|不能为空|不支持|安全错误|越界|禁止|不允许|失败/.test(msg)
    ) {
      return GatewayError.invalidParams(msg);
    }
    return GatewayError.internal(msg);
  };

  gateway.registerNamespace('materials', {
    info: async () => {
      try {
        return materialsStoreFor().info();
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    ingest: async (p) => {
      const sourceType = typeof p.sourceType === 'string' ? p.sourceType : '';
      if (!sourceType) throw GatewayError.invalidParams('`sourceType` 必填');
      const payload = typeof p.payload === 'string' ? p.payload : '';
      try {
        return await materialsStoreFor().ingest({
          sourceType: sourceType as MaterialIngestSourceType,
          payload,
          title: typeof p.title === 'string' ? p.title : undefined,
          assetType: typeof p.assetType === 'string' ? (p.assetType as MaterialAssetType) : undefined,
          collectionId: typeof p.collectionId === 'string' ? p.collectionId : undefined,
          tags: Array.isArray(p.tags) ? (p.tags as string[]) : undefined,
          triageStatus:
            typeof p.triageStatus === 'string'
              ? (p.triageStatus as MaterialTriageStatus)
              : undefined,
          meta:
            p.meta && typeof p.meta === 'object' && !Array.isArray(p.meta)
              ? (p.meta as Record<string, unknown>)
              : undefined,
        } satisfies MaterialIngestInput);
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    list: async (p) => {
      try {
        return materialsStoreFor().list({
          assetType: typeof p.assetType === 'string' ? (p.assetType as MaterialAssetType) : undefined,
          triageStatus:
            typeof p.triageStatus === 'string'
              ? (p.triageStatus as MaterialTriageStatus)
              : undefined,
          collectionId: typeof p.collectionId === 'string' ? p.collectionId : undefined,
          vaultDir: typeof p.vaultDir === 'string' ? p.vaultDir : undefined,
          minRating: typeof p.minRating === 'number' ? p.minRating : undefined,
          yearFrom: typeof p.yearFrom === 'number' ? p.yearFrom : undefined,
          yearTo: typeof p.yearTo === 'number' ? p.yearTo : undefined,
          sortBy: typeof p.sortBy === 'string' ? (p.sortBy as MaterialListOptions['sortBy']) : undefined,
          sortDir: typeof p.sortDir === 'string' ? (p.sortDir as MaterialListOptions['sortDir']) : undefined,
          limit: typeof p.limit === 'number' ? p.limit : undefined,
          offset: typeof p.offset === 'number' ? p.offset : undefined,
        });
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    search: async (p) => {
      try {
        return materialsStoreFor().search({
          query: typeof p.query === 'string' ? p.query : undefined,
          assetTypes: Array.isArray(p.assetTypes) ? (p.assetTypes as MaterialAssetType[]) : undefined,
          triageStatuses: Array.isArray(p.triageStatuses)
            ? (p.triageStatuses as MaterialTriageStatus[])
            : undefined,
          tagSlugs: Array.isArray(p.tagSlugs) ? (p.tagSlugs as string[]) : undefined,
          includeSubtags: typeof p.includeSubtags === 'boolean' ? p.includeSubtags : undefined,
          collectionId: typeof p.collectionId === 'string' ? p.collectionId : undefined,
          vaultDir: typeof p.vaultDir === 'string' ? p.vaultDir : undefined,
          minRating: typeof p.minRating === 'number' ? p.minRating : undefined,
          yearFrom: typeof p.yearFrom === 'number' ? p.yearFrom : undefined,
          yearTo: typeof p.yearTo === 'number' ? p.yearTo : undefined,
          sortBy: typeof p.sortBy === 'string' ? (p.sortBy as MaterialSearchOptions['sortBy']) : undefined,
          sortDir: typeof p.sortDir === 'string' ? (p.sortDir as MaterialSearchOptions['sortDir']) : undefined,
          limit: typeof p.limit === 'number' ? p.limit : undefined,
          offset: typeof p.offset === 'number' ? p.offset : undefined,
        });
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    get: async (p) => {
      const id = typeof p.id === 'string' ? p.id : typeof p.idOrAlias === 'string' ? p.idOrAlias : '';
      if (!id.trim()) throw GatewayError.invalidParams('`id` 必填');
      try {
        return materialsStoreFor().get(id);
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    updateMeta: async (p) => {
      const id = typeof p.id === 'string' ? p.id : '';
      if (!id.trim()) throw GatewayError.invalidParams('`id` 必填');
      try {
        return materialsStoreFor().updateMeta({
          id,
          title: typeof p.title === 'string' ? p.title : undefined,
          assetType: typeof p.assetType === 'string' ? (p.assetType as MaterialAssetType) : undefined,
          triageStatus:
            typeof p.triageStatus === 'string'
              ? (p.triageStatus as MaterialTriageStatus)
              : undefined,
          rating: typeof p.rating === 'number' ? p.rating : undefined,
          creators: Array.isArray(p.creators)
            ? (p.creators as MaterialUpdateMetaInput['creators'])
            : undefined,
          year: p.year === null ? null : typeof p.year === 'number' ? p.year : undefined,
          venue: p.venue === null ? null : typeof p.venue === 'string' ? p.venue : undefined,
          doi: p.doi === null ? null : typeof p.doi === 'string' ? p.doi : undefined,
          arxivId:
            p.arxivId === null ? null : typeof p.arxivId === 'string' ? p.arxivId : undefined,
          sourceUrl:
            p.sourceUrl === null ? null : typeof p.sourceUrl === 'string' ? p.sourceUrl : undefined,
          customFields:
            p.customFields && typeof p.customFields === 'object' && !Array.isArray(p.customFields)
              ? (p.customFields as Record<string, unknown>)
              : undefined,
          replaceCustomFields:
            typeof p.replaceCustomFields === 'boolean' ? p.replaceCustomFields : undefined,
        });
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    delete: async (p) => {
      const id = typeof p.id === 'string' ? p.id : '';
      if (!id.trim()) throw GatewayError.invalidParams('`id` 必填');
      try {
        return materialsStoreFor().delete(id);
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    attach: async (p) => {
      const materialId = typeof p.materialId === 'string' ? p.materialId : '';
      if (!materialId.trim()) throw GatewayError.invalidParams('`materialId` 必填');
      try {
        return materialsStoreFor().attach({
          materialId,
          role: typeof p.role === 'string' ? (p.role as MaterialAttachInput['role']) : undefined,
          label: typeof p.label === 'string' ? p.label : undefined,
          mimeType: typeof p.mimeType === 'string' ? p.mimeType : undefined,
          vaultRelPath: typeof p.vaultRelPath === 'string' ? p.vaultRelPath : undefined,
          materialsRelPath: typeof p.materialsRelPath === 'string' ? p.materialsRelPath : undefined,
          sourceUrl: typeof p.sourceUrl === 'string' ? p.sourceUrl : undefined,
          contentText: typeof p.contentText === 'string' ? p.contentText : undefined,
          contentBase64: typeof p.contentBase64 === 'string' ? p.contentBase64 : undefined,
        });
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    annotate: async (p) => {
      const materialId = typeof p.materialId === 'string' ? p.materialId : '';
      if (!materialId.trim()) throw GatewayError.invalidParams('`materialId` 必填');
      try {
        return materialsStoreFor().annotate({
          materialId,
          targetAttachmentId:
            typeof p.targetAttachmentId === 'string' ? p.targetAttachmentId : undefined,
          quoteText: typeof p.quoteText === 'string' ? p.quoteText : undefined,
          note: typeof p.note === 'string' ? p.note : undefined,
          locator:
            p.locator && typeof p.locator === 'object' && !Array.isArray(p.locator)
              ? (p.locator as MaterialAnnotateInput['locator'])
              : undefined,
          color: typeof p.color === 'string' ? p.color : undefined,
          tags: Array.isArray(p.tags) ? (p.tags as string[]) : undefined,
        });
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    listAnnotations: async (p) => {
      try {
        return materialsStoreFor().listAnnotations({
          materialId: typeof p.materialId === 'string' ? p.materialId : undefined,
          targetAttachmentId:
            typeof p.targetAttachmentId === 'string' ? p.targetAttachmentId : undefined,
          query: typeof p.query === 'string' ? p.query : undefined,
          limit: typeof p.limit === 'number' ? p.limit : undefined,
        } satisfies MaterialListAnnotationsOptions);
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    deleteAnnotation: async (p) => {
      const id =
        typeof p.annotationId === 'string'
          ? p.annotationId
          : typeof p.id === 'string'
            ? p.id
            : '';
      if (!id.trim()) throw GatewayError.invalidParams('`annotationId` 必填');
      try {
        return materialsStoreFor().deleteAnnotation(id);
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    exportBibliography: async (p) => {
      const format = typeof p.format === 'string' ? p.format : 'bibtex';
      try {
        return materialsStoreFor().exportBibliography({
          itemIds: Array.isArray(p.itemIds) ? (p.itemIds as string[]) : undefined,
          collectionId: typeof p.collectionId === 'string' ? p.collectionId : undefined,
          format: format as MaterialBibliographyFormat,
          outRelPath: typeof p.outRelPath === 'string' ? p.outRelPath : undefined,
          writeToProduct: typeof p.writeToProduct === 'boolean' ? p.writeToProduct : undefined,
        });
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    exportAnnotationsProduct: async (p) => {
      try {
        return materialsStoreFor().exportAnnotationsProduct({
          materialId: typeof p.materialId === 'string' ? p.materialId : undefined,
          pdfPath: typeof p.pdfPath === 'string' ? p.pdfPath : undefined,
          format:
            typeof p.format === 'string'
              ? (p.format as 'markdown' | 'json' | 'both')
              : undefined,
          outRelPath: typeof p.outRelPath === 'string' ? p.outRelPath : undefined,
        });
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    importFolder: async (p) => {
      try {
        return await materialsStoreFor().importFolder({
          dirPath: typeof p.dirPath === 'string' ? p.dirPath : undefined,
          vaultSubdir: typeof p.vaultSubdir === 'string' ? p.vaultSubdir : undefined,
          materialsSubdir:
            typeof p.materialsSubdir === 'string' ? p.materialsSubdir : undefined,
          collectionId: typeof p.collectionId === 'string' ? p.collectionId : undefined,
          tags: Array.isArray(p.tags) ? (p.tags as string[]) : undefined,
          recursive: typeof p.recursive === 'boolean' ? p.recursive : undefined,
        });
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    syncZotero: async (p) => {
      try {
        return await materialsStoreFor().syncZotero({
          collection: typeof p.collection === 'string' ? p.collection : undefined,
          limit: typeof p.limit === 'number' ? p.limit : undefined,
        });
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    migrateLegacyDatasets: async (p) => {
      try {
        return materialsStoreFor().migrateLegacyDatasets({
          categories: Array.isArray(p.categories)
            ? (p.categories as Array<'literature' | 'web' | 'materials'>)
            : undefined,
        });
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    tagCreate: async (p) => {
      const name = typeof p.name === 'string' ? p.name : '';
      if (!name.trim()) throw GatewayError.invalidParams('`name` 必填');
      try {
        return materialsStoreFor().tagCreate({
          name,
          slug: typeof p.slug === 'string' ? p.slug : undefined,
          parentTagId: typeof p.parentTagId === 'string' ? p.parentTagId : undefined,
          aliases: Array.isArray(p.aliases) ? (p.aliases as string[]) : undefined,
          color: typeof p.color === 'string' ? p.color : undefined,
          group: typeof p.group === 'string' ? p.group : undefined,
          description: typeof p.description === 'string' ? p.description : undefined,
        } satisfies MaterialTagCreateInput);
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    tagUpdate: async (p) => {
      const idOrSlug =
        typeof p.idOrSlug === 'string'
          ? p.idOrSlug
          : typeof p.id === 'string'
            ? p.id
            : '';
      if (!idOrSlug.trim()) throw GatewayError.invalidParams('`idOrSlug` 必填');
      try {
        return materialsStoreFor().tagUpdate({
          idOrSlug,
          name: typeof p.name === 'string' ? p.name : undefined,
          slug: typeof p.slug === 'string' ? p.slug : undefined,
          parentTagId:
            p.parentTagId === null
              ? null
              : typeof p.parentTagId === 'string'
                ? p.parentTagId
                : undefined,
          aliases: Array.isArray(p.aliases) ? (p.aliases as string[]) : undefined,
          color: p.color === null ? null : typeof p.color === 'string' ? p.color : undefined,
          group: p.group === null ? null : typeof p.group === 'string' ? p.group : undefined,
          description:
            p.description === null
              ? null
              : typeof p.description === 'string'
                ? p.description
                : undefined,
        } satisfies MaterialTagUpdateInput);
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    tagDelete: async (p) => {
      const idOrSlug =
        typeof p.idOrSlug === 'string'
          ? p.idOrSlug
          : typeof p.id === 'string'
            ? p.id
            : '';
      if (!idOrSlug.trim()) throw GatewayError.invalidParams('`idOrSlug` 必填');
      try {
        return materialsStoreFor().tagDelete(idOrSlug);
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    tagAssign: async (p) => {
      const itemId = typeof p.itemId === 'string' ? p.itemId : '';
      if (!itemId.trim()) throw GatewayError.invalidParams('`itemId` 必填');
      const tagIdsOrSlugs = Array.isArray(p.tagIdsOrSlugs)
        ? (p.tagIdsOrSlugs as string[])
        : Array.isArray(p.tags)
          ? (p.tags as string[])
          : null;
      if (!tagIdsOrSlugs) throw GatewayError.invalidParams('`tagIdsOrSlugs` 必须为数组');
      try {
        return materialsStoreFor().tagAssign({
          itemId,
          tagIdsOrSlugs,
          createIfMissing:
            typeof p.createIfMissing === 'boolean' ? p.createIfMissing : undefined,
        });
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    tagUnassign: async (p) => {
      const itemId = typeof p.itemId === 'string' ? p.itemId : '';
      if (!itemId.trim()) throw GatewayError.invalidParams('`itemId` 必填');
      const tagIdsOrSlugs = Array.isArray(p.tagIdsOrSlugs)
        ? (p.tagIdsOrSlugs as string[])
        : Array.isArray(p.tags)
          ? (p.tags as string[])
          : null;
      if (!tagIdsOrSlugs) throw GatewayError.invalidParams('`tagIdsOrSlugs` 必须为数组');
      try {
        return materialsStoreFor().tagUnassign({ itemId, tagIdsOrSlugs });
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    tagTree: async () => {
      try {
        return materialsStoreFor().tagTree();
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    collectionCreate: async (p) => {
      const name = typeof p.name === 'string' ? p.name : '';
      if (!name.trim()) throw GatewayError.invalidParams('`name` 必填');
      try {
        return materialsStoreFor().collectionCreate({
          name,
          description: typeof p.description === 'string' ? p.description : undefined,
          icon: typeof p.icon === 'string' ? p.icon : undefined,
          sortOrder: typeof p.sortOrder === 'number' ? p.sortOrder : undefined,
          parentCollectionId:
            typeof p.parentCollectionId === 'string' ? p.parentCollectionId : undefined,
        } satisfies MaterialCollectionCreateInput);
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    collectionUpdate: async (p) => {
      const id = typeof p.id === 'string' ? p.id : '';
      if (!id.trim()) throw GatewayError.invalidParams('`id` 必填');
      try {
        return materialsStoreFor().collectionUpdate({
          id,
          name: typeof p.name === 'string' ? p.name : undefined,
          description:
            p.description === null
              ? null
              : typeof p.description === 'string'
                ? p.description
                : undefined,
          icon: p.icon === null ? null : typeof p.icon === 'string' ? p.icon : undefined,
          sortOrder: typeof p.sortOrder === 'number' ? p.sortOrder : undefined,
          parentCollectionId:
            p.parentCollectionId === null
              ? null
              : typeof p.parentCollectionId === 'string'
                ? p.parentCollectionId
                : undefined,
        } satisfies MaterialCollectionUpdateInput);
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    collectionDelete: async (p) => {
      const id = typeof p.id === 'string' ? p.id : '';
      if (!id.trim()) throw GatewayError.invalidParams('`id` 必填');
      try {
        return materialsStoreFor().collectionDelete(id);
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    collectionAddItems: async (p) => {
      const collectionId = typeof p.collectionId === 'string' ? p.collectionId : '';
      if (!collectionId.trim()) throw GatewayError.invalidParams('`collectionId` 必填');
      if (!Array.isArray(p.itemIds)) throw GatewayError.invalidParams('`itemIds` 必须为数组');
      try {
        return materialsStoreFor().collectionAddItems({
          collectionId,
          itemIds: p.itemIds as string[],
        });
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    collectionRemoveItems: async (p) => {
      const collectionId = typeof p.collectionId === 'string' ? p.collectionId : '';
      if (!collectionId.trim()) throw GatewayError.invalidParams('`collectionId` 必填');
      if (!Array.isArray(p.itemIds)) throw GatewayError.invalidParams('`itemIds` 必须为数组');
      try {
        return materialsStoreFor().collectionRemoveItems({
          collectionId,
          itemIds: p.itemIds as string[],
        });
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    collectionTree: async () => {
      try {
        return materialsStoreFor().collectionTree();
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    smartCollectionCreate: async (p) => {
      const name = typeof p.name === 'string' ? p.name : '';
      if (!name.trim()) throw GatewayError.invalidParams('`name` 必填');
      try {
        return materialsStoreFor().smartCollectionCreate({
          name,
          description: typeof p.description === 'string' ? p.description : undefined,
          filterAst:
            p.filterAst && typeof p.filterAst === 'object' && !Array.isArray(p.filterAst)
              ? (p.filterAst as MaterialFilterAst)
              : undefined,
          mode:
            p.mode === 'sql' || p.mode === 'cypher' || p.mode === 'ast' ? p.mode : undefined,
          compiledQuery: typeof p.compiledQuery === 'string' ? p.compiledQuery : undefined,
        } satisfies MaterialSmartCollectionCreateInput);
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    smartCollectionDelete: async (p) => {
      const id = typeof p.id === 'string' ? p.id : '';
      if (!id.trim()) throw GatewayError.invalidParams('`id` 必填');
      try {
        return materialsStoreFor().smartCollectionDelete(id);
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },

    smartCollectionEval: async (p) => {
      const id = typeof p.id === 'string' ? p.id : '';
      if (!id.trim()) throw GatewayError.invalidParams('`id` 必填');
      try {
        return materialsStoreFor().smartCollectionEval(id);
      } catch (e) {
        throw mapMaterialsError(e);
      }
    },
  });

  // ---------- agents.meta.* DSH Micro-Kernel 与监督树结构编辑 / .um 互操作 ----------
  const fallbackSlotManager = new DshSlotManager();
  const mapAgentMetaError = (err: unknown): GatewayError => {
    if (err instanceof GatewayError) return err;
    if (err instanceof SessionMetaError) {
      if (err.code === 'NOT_FOUND') return GatewayError.notFound(err.message);
      if (err.code === 'INVALID_PARAMS') return GatewayError.invalidParams(err.message, err.details);
      if (err.code === 'APPROVAL_REQUIRED') {
        return new GatewayError('FORBIDDEN', err.message, {
          sessionMetaCode: err.code,
          ...(err.details ?? {}),
        });
      }
      return new GatewayError('CONFLICT', err.message, {
        sessionMetaCode: err.code,
        ...(err.details ?? {}),
      });
    }
    const msg = err instanceof Error ? err.message : String(err);
    return GatewayError.internal(msg);
  };
  const requireSessionMeta = (): SessionMetaEngine => {
    if (!gateway.services.sessionMeta) {
      throw GatewayError.internal('SessionMetaEngine 未挂载');
    }
    return gateway.services.sessionMeta;
  };
  const parseDshSlotId = (raw: unknown, required: boolean): DshSlotId | undefined => {
    if (raw === undefined || raw === null || raw === '') {
      if (required) throw GatewayError.invalidParams('`targetSlot` 必须为 slot-a 或 slot-b');
      return undefined;
    }
    if (raw === 'slot-a' || raw === 'slot-b') return raw;
    throw GatewayError.invalidParams(`无效 DSH 槽位 ID: ${String(raw)}（仅支持 slot-a / slot-b）`);
  };

  gateway.registerNamespace('agents.meta', {
    dshInfo: async () => {
      try {
        return gateway.services.sessionMeta
          ? gateway.services.sessionMeta.getDshStatus()
          : fallbackSlotManager.getStatus();
      } catch (e) {
        throw mapAgentMetaError(e);
      }
    },

    dshProbe: async (p) => {
      try {
        const slot = parseDshSlotId(p.slot ?? p.slotId, false);
        const force = p.force !== false;
        if (gateway.services.sessionMeta) {
          return gateway.services.sessionMeta.probeDshSlot(slot, force);
        }
        const target = slot ?? fallbackSlotManager.readActiveSlotId();
        const probe = fallbackSlotManager.probeSlot(target, { force });
        const status = fallbackSlotManager.getStatus();
        return { ok: probe.healthy, slot: target, probe, status };
      } catch (e) {
        throw mapAgentMetaError(e);
      }
    },

    dshSwitchSlot: async (p) => {
      try {
        const targetSlot = parseDshSlotId(p.targetSlot ?? p.slot, true)!;
        return gateway.services.sessionMeta
          ? gateway.services.sessionMeta.switchDshSlot(targetSlot)
          : fallbackSlotManager.switchSlot(targetSlot);
      } catch (e) {
        throw mapAgentMetaError(e);
      }
    },

    dshCatalog: async (p) => {
      try {
        const provider =
          typeof p.provider === 'string' && p.provider.trim() ? p.provider.trim() : undefined;
        const forceReload = p.forceReload === true;
        const slotManager = gateway.services.sessionMeta
          ? gateway.services.sessionMeta.getDshSlotManager()
          : fallbackSlotManager;
        return await loadDshProviderCatalog({
          slotManager,
          provider,
          forceReload,
        });
      } catch (e) {
        throw mapAgentMetaError(e);
      }
    },

    renameSlot: async (p) => {
      const slotId = typeof p.slotId === 'string' ? p.slotId : '';
      const name = typeof p.name === 'string' ? p.name : '';
      if (!slotId.trim()) throw GatewayError.invalidParams('`slotId` 必须为非空字符串');
      if (!name.trim()) throw GatewayError.invalidParams('`name` 必须为非空字符串');
      try {
        return requireSessionMeta().renameSlot(slotId, name);
      } catch (e) {
        throw mapAgentMetaError(e);
      }
    },

    reparentSlot: async (p) => {
      const slotId = typeof p.slotId === 'string' ? p.slotId : '';
      if (!slotId.trim()) throw GatewayError.invalidParams('`slotId` 必须为非空字符串');
      const parentSlotId =
        p.parentSlotId === null || p.parentSlotId === undefined
          ? null
          : typeof p.parentSlotId === 'string'
            ? p.parentSlotId
            : (() => {
                throw GatewayError.invalidParams('`parentSlotId` 必须为字符串或 null');
              })();
      try {
        return requireSessionMeta().reparentSlot(slotId, parentSlotId);
      } catch (e) {
        throw mapAgentMetaError(e);
      }
    },

    exportSupervisionUm: async () => {
      try {
        const engine = requireSessionMeta();
        const umText = engine.exportSupervisionUm();
        const slotCount = engine.listSlots().length;
        return { umText, slotCount };
      } catch (e) {
        throw mapAgentMetaError(e);
      }
    },

    syncSupervisionFromUm: async (p) => {
      const umText = typeof p.umText === 'string' ? p.umText : '';
      try {
        return await requireSessionMeta().syncSupervisionFromUm(umText);
      } catch (e) {
        throw mapAgentMetaError(e);
      }
    },
  });

  // ---------- agents.dsh.* DSH 预设 / 插件 / 技能 / 内核管理 ----------
  const dshSlots = (): DshSlotManager =>
    gateway.services.sessionMeta ? gateway.services.sessionMeta.getDshSlotManager() : fallbackSlotManager;
  const dshManager = (): DshManager => new DshManager(dshSlots());
  const mapDshError = (err: unknown): GatewayError => {
    if (err instanceof GatewayError) return err;
    if (err instanceof DshManagementError) {
      if (err.code === 'NOT_FOUND') return GatewayError.notFound(err.message);
      if (err.code === 'INVALID_PARAMS') return GatewayError.invalidParams(err.message);
      return GatewayError.internal(err.message);
    }
    return mapAgentMetaError(err);
  };
  const wrapDsh = <T>(fn: (p: Record<string, unknown>) => Promise<T> | T) =>
    async (p: Record<string, unknown>): Promise<T> => {
      try {
        return await fn(p ?? {});
      } catch (e) {
        throw mapDshError(e);
      }
    };

  gateway.registerNamespace('agents.dsh', {
    status: wrapDsh((p) => ({
      ...dshSlots().getStatus({ force: p.force === true }),
      patchPath: dshSlots().getProfilePatchPath(),
    })),
    probe: wrapDsh((p) => {
      const slots = dshSlots();
      const target = parseDshSlotId(p.slot ?? p.slotId, false) ?? slots.readActiveSlotId();
      const probe = slots.probeSlot(target, { force: p.force !== false });
      return { ok: probe.healthy, slot: target, probe, status: slots.getStatus() };
    }),
    switchSlot: wrapDsh((p) => dshSlots().switchSlot(parseDshSlotId(p.targetSlot ?? p.slot, true)!)),
    rollback: wrapDsh(() => dshManager().rollback()),
    install: wrapDsh((p) =>
      dshManager().install({
        version: p.version ?? p.tag,
        slot: parseDshSlotId(p.slot, false),
        activate: p.activate === true,
      })
    ),
    update: wrapDsh((p) =>
      dshManager().update({
        tag: p.tag,
        version: p.version,
        checkOnly: p.checkOnly === true,
        activate: p.activate === true,
      })
    ),
    doctor: wrapDsh((p) => dshManager().doctor(parseDshSlotId(p.slot, false))),
    listProviders: wrapDsh(() =>
      listDshProvidersSummary({ dshHome: dshSlots().resolveDshHome() })
    ),
    setCredential: wrapDsh((p) => {
      const dshHome = dshSlots().resolveDshHome();
      const rawEnvVar = typeof p.envVar === 'string' ? p.envVar.trim() : '';
      const rawProviderId = typeof p.providerId === 'string' ? p.providerId.trim() : '';
      const targetEnvVar =
        rawEnvVar || (rawProviderId ? getProviderEnvVars(rawProviderId, { dshHome })[0] ?? '' : '');
      if (!targetEnvVar) {
        throw GatewayError.invalidParams('providerId or envVar is required');
      }
      const apiKey = typeof p.apiKey === 'string' ? p.apiKey : '';
      const res = setDshCredential(targetEnvVar, apiKey);
      return {
        ok: true as const,
        envVar: res.envVar,
        configured: res.configured,
        masked: res.masked,
      };
    }),
    probeProvider: wrapDsh(async (p) => {
      const providerId = typeof p.providerId === 'string' ? p.providerId.trim() : '';
      if (!providerId) {
        throw GatewayError.invalidParams('providerId is required');
      }
      const modelId = typeof p.modelId === 'string' && p.modelId.trim() ? p.modelId.trim() : undefined;
      const res = await probeDshProvider({
        web: kernelsFor().web,
        providerId,
        modelId,
        dshHome: dshSlots().resolveDshHome(),
      });
      return {
        ok: res.ok,
        status: res.status,
        latencyMs: res.latencyMs,
        message: res.message,
      };
    }),
  });

  gateway.registerNamespace('agents.dsh.patch', {
    get: wrapDsh(() => dshManager().getPatch()),
    reset: wrapDsh((p) => dshManager().resetPatch(p.all === true)),
  });

  gateway.registerNamespace('agents.dsh.presets', {
    list: wrapDsh(() => dshManager().listPresets()),
    upsert: wrapDsh((p) => ({ preset: dshManager().upsertPreset(p.preset) })),
    delete: wrapDsh((p) => dshManager().deletePreset(typeof p.id === 'string' ? p.id : '')),
    setDefault: wrapDsh((p) =>
      dshManager().setDefaultPreset(typeof p.id === 'string' ? p.id : null)
    ),
  });

  gateway.registerNamespace('agents.dsh.plugins', {
    list: wrapDsh(() => dshManager().listPlugins()),
    install: wrapDsh((p) => dshManager().installPlugin(p.spec)),
    remove: wrapDsh((p) => dshManager().removePlugin(p.name)),
    setEnabled: wrapDsh((p) => dshManager().setPluginEnabled(p.name, p.enabled)),
  });

  gateway.registerNamespace('agents.dsh.skills', {
    list: wrapDsh((p) =>
      dshManager().listSkills(typeof p.workspaceRoot === 'string' ? p.workspaceRoot : undefined)
    ),
  });
}
