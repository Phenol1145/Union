/**
 * UniStorage 物理唯一标识（Physical Unique ID）与 Obsidian Bases 风格逻辑视图（Logical Views）
 *
 * 设计核心：
 * - 物理层：每个磁盘文件以规范化 POSIX 相对路径构成全局唯一 ID：
 *   `physicalId = `${space}://${relPath}``
 *   例如：`workspace://Science&Tech/Engineer/信号系统.um`、`materials://Papers/foo.pdf`、`product://UniOffice/report.pdf`
 * - 逻辑层：`StorageBaseView` 是声明式视角（类似 Obsidian `.base` 文件），持久化在 `DbKernel` 的 `storage_views` 表中，
 *   可跨 `materials` / `workspace` / `product` 三大物理空间按分区、扩展名、标签、分拣状态、评分与关键字做筛选、分组与排序，
 *   并可选融合 `MaterialsSubengine` 索引元数据，绝不移动或修改物理文件。
 *
 * 副作用边界：本模块封装所有与视图查询相关的 `node:fs` 同步只读遍历，
 * 上层 `gateway/extend.ts`、`gateway/index.ts` 及纯子引擎模块不得直接导入 `node:fs`。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { StorageVfsStore } from './vfs.js';
import { MapObjectIndex, type VaultDirent } from '@uni/unidataset';
import type { IDbKernel } from '../kernels/index.js';
import type { MaterialItemRecord, MaterialsSubengine } from '../materials/index.js';
import {
  CANONICAL_MATERIAL_TYPE_ZONES,
  CANONICAL_PLUGIN_ZONES,
  STORAGE_SPACE_KEYS,
  canonicalZonesForSpace,
  classifyWorkspaceEntry,
  isStorageSpaceKey,
  type StorageSpaceKey,
  type StorageSpaceRoots,
} from './zones.js';
import type {
  StorageEntriesMetaStore,
  StorageEntryMeta,
  StoragePropertyValue,
} from './meta.js';
import type { StorageMountDeclaration } from './mounts.js';

export type BaseViewLayout = 'table' | 'cards' | 'list' | 'board';
export type BaseViewGroupBy = 'none' | 'space' | 'zone' | 'triageStatus' | 'ext';
export type BaseViewSortBy = 'mtimeDesc' | 'nameAsc' | 'ratingDesc' | 'yearDesc';

export type StoragePropertyFilterOp = 'eq' | 'contains' | 'exists';

export interface StoragePropertyFilterRule {
  key: string;
  op: StoragePropertyFilterOp;
  value?: string;
}

export type FilterOperator =
  | 'eq'
  | 'neq'
  | 'contains'
  | 'notContains'
  | 'matches'
  | 'notMatches'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'exists'
  | 'notExists';

export interface BaseFilterRule {
  /** Field path:
   *  - Metadata: 'file.name' | 'file.path' | 'file.relPath' | 'file.space' | 'file.zone' | 'file.ext' | 'file.size' | 'file.mtime' | 'file.tags'
   *  - Entry annotations: 'note' | 'status' | 'rating'
   *  - Custom property: 'prop.<key>'
   */
  field: string;
  op: FilterOperator;
  value?: string;
}

export interface BaseFilterGroup {
  combinator: 'and' | 'or';
  negate?: boolean;
  rules: BaseFilterRule[];
}

export interface BaseFormConfig {
  id: string;
  name: string;
  type: BaseViewLayout;
  columns?: string[];
  groupBy?: BaseViewGroupBy;
  sortBy?: BaseViewSortBy;
}

export interface StorageViewsStoreOptions {
  workspaceRoot?: string;
}

export const UNIMATERIALS_ZONE_DIR = 'UniMaterials';
export const USV_FILE_EXT = '.usv';
export const USV_KIND = 'unistorage.view' as const;
export const USV_VERSION = 1 as const;
/** Legacy logical view file extension retained for backward-compatible read/cleanup */
export const UBASE_FILE_EXT = '.ubase.json';
const MAX_REGEX_PATTERN_LENGTH = 256;

export interface UniStorageViewScope {
  roles: StorageSpaceKey[]; // empty = all 3 ('materials' | 'workspace' | 'product')
  mountIds?: string[];
  zoneSlugs?: string[];
  collectionId?: string;
  includeFolders?: boolean;
}

export interface StorageViewPinRef {
  physicalId: string;
  access: 'ro' | 'rw';
  label?: string;
  absPath?: string;
  relPath?: string;
  addedAt?: number;
}

export interface UniStorageViewFileV1 {
  kind: 'unistorage.view';
  version: 1;
  id: string;
  name: string;
  description?: string;
  plugin?: string;
  writableRoots?: string[];
  pins?: StorageViewPinRef[];
  scope: UniStorageViewScope;
  filter: BaseFilterGroup;
  forms: BaseFormConfig[];
  activeFormId: string;
  updatedAt: number;
}

export interface UsvValidationResult {
  ok: boolean;
  errors: string[];
}

export interface StorageEntryRecord {
  physicalId: string;
  space: StorageSpaceKey;
  relPath: string;
  name: string;
  ext: string;
  zoneSlug?: string;
  zoneName?: string;
  kind: 'file' | 'folder' | 'material';
  sizeBytes?: number;
  mtimeMs?: number;
  absPath?: string;
  mountId?: string;
  materialId?: string;
  materialType?: string;
  title?: string;
  year?: number;
  venue?: string;
  triageStatus?: string;
  rating?: number;
  tags?: string[];
  collections?: string[];
  note?: string;
  status?: string;
  properties?: Record<string, StoragePropertyValue>;
}

export interface StorageBaseViewSource {
  spaces: StorageSpaceKey[]; // empty = all 3
  mountIds?: string[];
  zoneSlugs?: string[];
  collectionId?: string;
  includeFolders?: boolean;
}

export interface StorageBaseViewFilter {
  query?: string;
  exts?: string[];
  tags?: string[];
  triageStatus?: string;
  minRating?: number;
  properties?: StoragePropertyFilterRule[];
  hasNote?: boolean;
}

export interface StorageBaseView {
  id: string; // ^[a-z0-9][a-z0-9-]*$
  name: string;
  description?: string;
  builtin?: boolean;
  plugin?: string;
  writableRoots?: string[];
  pins?: StorageViewPinRef[];
  source: StorageBaseViewSource;
  filter?: StorageBaseViewFilter;
  filterGroup?: BaseFilterGroup;
  layout: BaseViewLayout;
  columns?: string[];
  groupBy?: BaseViewGroupBy;
  sortBy?: BaseViewSortBy;
  forms?: BaseFormConfig[];
  activeFormId?: string;
  filePath?: string;
  createdAt: number;
  updatedAt: number;
}

export interface StorageBaseViewUpsertInput {
  id: string;
  name: string;
  description?: string;
  builtin?: boolean;
  plugin?: string;
  writableRoots?: string[];
  pins?: StorageViewPinRef[];
  source: StorageBaseViewSource;
  filter?: StorageBaseViewFilter;
  filterGroup?: BaseFilterGroup;
  layout: BaseViewLayout;
  columns?: string[];
  groupBy?: BaseViewGroupBy;
  sortBy?: BaseViewSortBy;
  forms?: BaseFormConfig[];
  activeFormId?: string;
}

export interface StorageBaseViewDeleteResult {
  ok: boolean;
  id: string;
}

export interface StorageBaseViewQueryOptions {
  materialsSubengine?: Pick<MaterialsSubengine, 'list'>;
  metaStore?: Pick<StorageEntriesMetaStore, 'listAll'>;
  mounts?: readonly StorageMountDeclaration[];
  limit?: number;
  maxFiles?: number;
  maxDepth?: number;
  /** Filter before collecting metadata or descending into a directory. */
  acceptEntry?: (relative: string, entry: VaultDirent) => boolean;
}

export interface StorageBaseViewQueryResult {
  view: StorageBaseView;
  total: number;
  items: StorageEntryRecord[];
}

export const STORAGE_VIEW_ID_RE = /^[a-z0-9][a-z0-9-]*$/;

const VALID_LAYOUTS = new Set<BaseViewLayout>(['table', 'cards', 'list', 'board']);
const VALID_GROUP_BYS = new Set<BaseViewGroupBy>(['none', 'space', 'zone', 'triageStatus', 'ext']);
const VALID_SORT_BYS = new Set<BaseViewSortBy>(['mtimeDesc', 'nameAsc', 'ratingDesc', 'yearDesc']);

const DEFAULT_MAX_FILES = 2000;
const DEFAULT_MAX_DEPTH = 16;

const CREATE_STORAGE_VIEWS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS storage_views (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  builtin INTEGER NOT NULL DEFAULT 0,
  source_json TEXT NOT NULL,
  filter_json TEXT,
  filter_group_json TEXT,
  layout TEXT NOT NULL,
  columns_json TEXT,
  group_by TEXT,
  sort_by TEXT,
  forms_json TEXT,
  active_form_id TEXT,
  file_path TEXT,
  bindings_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
)
`;

const CREATE_STORAGE_VIEWS_INDEX_SQL = `
CREATE INDEX IF NOT EXISTS idx_storage_views_updated ON storage_views(updated_at DESC)
`;

interface RawStorageViewRow {
  id: string;
  name: string;
  description: string | null;
  builtin: number;
  source_json: string;
  filter_json: string | null;
  filter_group_json: string | null;
  layout: string;
  columns_json: string | null;
  group_by: string | null;
  sort_by: string | null;
  forms_json: string | null;
  active_form_id: string | null;
  file_path: string | null;
  bindings_json: string | null;
  created_at: number;
  updated_at: number;
}

export const BUILTIN_STORAGE_VIEWS: readonly StorageBaseViewUpsertInput[] = [
  {
    id: 'all-files',
    name: '全部文件',
    description: '跨三大物理空间统一浏览全部文件',
    builtin: true,
    source: { spaces: [] },
    layout: 'table',
    columns: ['name', 'space', 'zone', 'ext', 'mtime'],
    groupBy: 'none',
    sortBy: 'mtimeDesc',
  },
  {
    id: 'recent-activity',
    name: '最近修改',
    description: '按最近修改时间倒序展示跨空间活动文件',
    builtin: true,
    source: { spaces: [] },
    layout: 'list',
    groupBy: 'none',
    sortBy: 'mtimeDesc',
  },
  {
    id: 'inbox-triage',
    name: '收件箱整理',
    description: '待分拣与整理的原料库条目看板',
    builtin: true,
    source: { spaces: ['materials'] },
    filter: { triageStatus: 'inbox' },
    layout: 'board',
    groupBy: 'triageStatus',
    sortBy: 'mtimeDesc',
  },
  {
    id: 'zotero-papers',
    name: 'Zotero 文献视图',
    description: '聚合原料库与工作区中的学术文献与 Zotero 资料',
    builtin: true,
    source: { spaces: ['materials', 'workspace'], zoneSlugs: ['papers', 'unipapers'] },
    layout: 'cards',
    groupBy: 'none',
    sortBy: 'yearDesc',
  },
  {
    id: 'mindmaps-base',
    name: '全部导图',
    description: '工作区思维导图与 Mermaid 图谱汇总',
    builtin: true,
    source: { spaces: ['workspace'], zoneSlugs: ['unimap'] },
    filter: { exts: ['.um', '.mmd'] },
    layout: 'table',
    columns: ['name', 'zone', 'ext', 'mtime'],
    groupBy: 'none',
    sortBy: 'mtimeDesc',
  },
];

const BUILTIN_VIEW_ORDER: ReadonlyMap<string, number> = new Map(
  BUILTIN_STORAGE_VIEWS.map((v, idx) => [v.id, idx])
);

const PLUGIN_NAME_BY_SLUG: ReadonlyMap<string, string> = new Map(
  CANONICAL_PLUGIN_ZONES.map((z) => [z.slug, z.name])
);

const MATERIAL_ZONE_NAME_BY_SLUG: ReadonlyMap<string, string> = new Map(
  CANONICAL_MATERIAL_TYPE_ZONES.map((z) => [z.slug, z.name])
);

const MATERIAL_ASSET_TYPE_TO_ZONE_SLUG: Readonly<Record<string, string>> = {
  paper: 'papers',
  pdf: 'papers',
  document: 'documents',
  image: 'media',
  video: 'media',
  audio: 'media',
  webpage: 'web',
  code: 'code',
  font: 'other',
  archive: 'other',
  other: 'other',
};

/** 归一化 POSIX 相对路径（斜杠统一为 `/`，去除首尾斜杠与 `./`） */
export function normalizePhysicalRelPath(rawRelPath: string): string {
  const unified = rawRelPath.replace(/\\/g, '/').trim();
  const parts: string[] = [];
  for (const seg of unified.split('/')) {
    if (!seg || seg === '.') continue;
    parts.push(seg);
  }
  return parts.join('/');
}

/** 构造物理唯一 ID：`${space}://${normalizedRelPath}` */
export function formatPhysicalId(space: StorageSpaceKey, relPath: string): string {
  return `${space}://${normalizePhysicalRelPath(relPath)}`;
}

/** 解析物理唯一 ID；格式非法时返回 `null` */
export function parsePhysicalId(
  physicalId: string
): { space: StorageSpaceKey; relPath: string } | null {
  if (typeof physicalId !== 'string') return null;
  const idx = physicalId.indexOf('://');
  if (idx <= 0) return null;
  const space = physicalId.slice(0, idx);
  if (!isStorageSpaceKey(space)) return null;
  const relPath = normalizePhysicalRelPath(physicalId.slice(idx + 3));
  if (!relPath) return null;
  return { space, relPath };
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function normalizeOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeStringArray(
  raw: unknown,
  fieldName: string,
  transform?: (s: string) => string
): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error(`${fieldName} 必须为字符串数组`);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new Error(`${fieldName} 的每个元素必须为字符串`);
    }
    const trimmed = item.trim();
    if (!trimmed) continue;
    const finalVal = transform ? transform(trimmed) : trimmed;
    if (!finalVal || seen.has(finalVal)) continue;
    seen.add(finalVal);
    out.push(finalVal);
  }
  return out.length > 0 ? out : undefined;
}

function normalizeExt(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (!lower) return '';
  return lower.startsWith('.') ? lower : `.${lower}`;
}

function normalizeSource(raw: unknown): StorageBaseViewSource {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('source 必须为对象');
  }
  const obj = raw as Record<string, unknown>;
  let spaces: StorageSpaceKey[] = [];
  if (obj.spaces !== undefined && obj.spaces !== null) {
    if (!Array.isArray(obj.spaces)) {
      throw new Error('source.spaces 必须为数组');
    }
    const seen = new Set<StorageSpaceKey>();
    for (const s of obj.spaces) {
      if (!isStorageSpaceKey(s)) {
        throw new Error(
          `source.spaces 包含非法空间 "${String(s)}"（仅支持 materials | workspace | product）`
        );
      }
      if (!seen.has(s)) {
        seen.add(s);
        spaces.push(s);
      }
    }
  }
  const mountIds = normalizeStringArray(obj.mountIds, 'source.mountIds');
  const zoneSlugs = normalizeStringArray(obj.zoneSlugs, 'source.zoneSlugs', (s) =>
    s.toLowerCase()
  );
  const collectionId = normalizeOptionalString(obj.collectionId);
  const out: StorageBaseViewSource = { spaces };
  if (mountIds) out.mountIds = mountIds;
  if (zoneSlugs) out.zoneSlugs = zoneSlugs;
  if (collectionId) out.collectionId = collectionId;
  if (obj.includeFolders === true) out.includeFolders = true;
  return out;
}

const VALID_PROP_FILTER_OPS = new Set<StoragePropertyFilterOp>(['eq', 'contains', 'exists']);

function normalizePropertyFilterRules(raw: unknown): StoragePropertyFilterRule[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error('filter.properties 必须为数组');
  }
  const out: StoragePropertyFilterRule[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`filter.properties[${i}] 必须为对象`);
    }
    const r = item as Record<string, unknown>;
    const key = typeof r.key === 'string' ? r.key.trim() : '';
    if (!key) {
      throw new Error(`filter.properties[${i}].key 不能为空`);
    }
    const op = r.op;
    if (typeof op !== 'string' || !VALID_PROP_FILTER_OPS.has(op as StoragePropertyFilterOp)) {
      throw new Error(
        `filter.properties[${i}].op 无效: "${String(op)}"（仅支持 eq | contains | exists）`
      );
    }
    const rule: StoragePropertyFilterRule = {
      key,
      op: op as StoragePropertyFilterOp,
    };
    if (r.value !== undefined && r.value !== null) {
      rule.value = String(r.value);
    }
    out.push(rule);
  }
  return out.length > 0 ? out : undefined;
}

function normalizeFilter(raw: unknown): StorageBaseViewFilter | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('filter 必须为对象');
  }
  const obj = raw as Record<string, unknown>;
  const out: StorageBaseViewFilter = {};

  const query = normalizeOptionalString(obj.query);
  if (query !== undefined) out.query = query;

  const exts = normalizeStringArray(obj.exts, 'filter.exts', normalizeExt);
  if (exts !== undefined) out.exts = exts;

  const tags = normalizeStringArray(obj.tags, 'filter.tags', (s) => s.toLowerCase());
  if (tags !== undefined) out.tags = tags;

  const triageStatus = normalizeOptionalString(obj.triageStatus);
  if (triageStatus !== undefined) out.triageStatus = triageStatus;

  if (obj.minRating !== undefined && obj.minRating !== null) {
    if (typeof obj.minRating !== 'number' || !Number.isFinite(obj.minRating)) {
      throw new Error('filter.minRating 必须为有限数字');
    }
    out.minRating = obj.minRating;
  }

  const properties = normalizePropertyFilterRules(obj.properties);
  if (properties !== undefined) out.properties = properties;

  if (typeof obj.hasNote === 'boolean') {
    out.hasNote = obj.hasNote;
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeLayout(raw: unknown): BaseViewLayout {
  if (typeof raw !== 'string' || !VALID_LAYOUTS.has(raw as BaseViewLayout)) {
    throw new Error(
      `layout 无效: "${String(raw)}"（仅支持 table | cards | list | board）`
    );
  }
  return raw as BaseViewLayout;
}

function normalizeGroupBy(raw: unknown): BaseViewGroupBy | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string' || !VALID_GROUP_BYS.has(raw as BaseViewGroupBy)) {
    throw new Error(
      `groupBy 无效: "${String(raw)}"（仅支持 none | space | zone | triageStatus | ext）`
    );
  }
  return raw as BaseViewGroupBy;
}

function normalizeSortBy(raw: unknown): BaseViewSortBy | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string' || !VALID_SORT_BYS.has(raw as BaseViewSortBy)) {
    throw new Error(
      `sortBy 无效: "${String(raw)}"（仅支持 mtimeDesc | nameAsc | ratingDesc | yearDesc）`
    );
  }
  return raw as BaseViewSortBy;
}

const VALID_FILTER_OPS = new Set<FilterOperator>([
  'eq',
  'neq',
  'contains',
  'notContains',
  'matches',
  'notMatches',
  'gt',
  'gte',
  'lt',
  'lte',
  'exists',
  'notExists',
]);

function normalizeFilterGroup(raw: unknown): BaseFilterGroup | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('filterGroup 必须为对象');
  }
  const obj = raw as Record<string, unknown>;
  const combinator = obj.combinator;
  if (combinator !== 'and' && combinator !== 'or') {
    throw new Error(`filterGroup.combinator 无效: "${String(combinator)}"（仅支持 and | or）`);
  }
  if (!Array.isArray(obj.rules)) {
    throw new Error('filterGroup.rules 必须为数组');
  }
  const rules: BaseFilterRule[] = [];
  for (let i = 0; i < obj.rules.length; i += 1) {
    const item = obj.rules[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`filterGroup.rules[${i}] 必须为对象`);
    }
    const r = item as Record<string, unknown>;
    const field = typeof r.field === 'string' ? r.field.trim() : '';
    if (!field) {
      throw new Error(`filterGroup.rules[${i}].field 不能为空`);
    }
    const op = r.op;
    if (typeof op !== 'string' || !VALID_FILTER_OPS.has(op as FilterOperator)) {
      throw new Error(`filterGroup.rules[${i}].op 无效: "${String(op)}"`);
    }
    const rule: BaseFilterRule = {
      field,
      op: op as FilterOperator,
    };
    if (r.value !== undefined && r.value !== null) {
      rule.value = String(r.value);
    }
    rules.push(rule);
  }
  const out: BaseFilterGroup = { combinator, rules };
  if (obj.negate === true) {
    out.negate = true;
  }
  return out;
}

function normalizeForms(raw: unknown): BaseFormConfig[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error('forms 必须为数组');
  }
  const seenIds = new Set<string>();
  const out: BaseFormConfig[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`forms[${i}] 必须为对象`);
    }
    const f = item as Record<string, unknown>;
    const id = typeof f.id === 'string' ? f.id.trim() : '';
    if (!id) {
      throw new Error(`forms[${i}].id 不能为空`);
    }
    if (seenIds.has(id)) {
      throw new Error(`forms[${i}].id 重复: "${id}"`);
    }
    seenIds.add(id);
    const name = typeof f.name === 'string' ? f.name.trim() : '';
    if (!name) {
      throw new Error(`forms[${i}].name 不能为空`);
    }
    const type = normalizeLayout(f.type);
    const columns = normalizeStringArray(f.columns, `forms[${i}].columns`);
    const groupBy = normalizeGroupBy(f.groupBy);
    const sortBy = normalizeSortBy(f.sortBy);
    const form: BaseFormConfig = { id, name, type };
    if (columns !== undefined) form.columns = columns;
    if (groupBy !== undefined) form.groupBy = groupBy;
    if (sortBy !== undefined) form.sortBy = sortBy;
    out.push(form);
  }
  return out.length > 0 ? out : undefined;
}

function viewFileRelPath(id: string): string {
  return `${UNIMATERIALS_ZONE_DIR}/${id}${USV_FILE_EXT}`;
}

function escapeRegexLiteral(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function defaultFormNameForLayout(layout: BaseViewLayout): string {
  switch (layout) {
    case 'cards':
      return '卡片视图';
    case 'list':
      return '列表视图';
    case 'board':
      return '看板视图';
    case 'table':
    default:
      return '表格视图';
  }
}

function legacyFilterToFilterGroup(filter: StorageBaseViewFilter | undefined): BaseFilterGroup {
  const rules: BaseFilterRule[] = [];
  if (filter) {
    if (filter.exts && filter.exts.length > 0) {
      const normalizedExts = filter.exts.map(normalizeExt).filter(Boolean);
      if (normalizedExts.length === 1) {
        rules.push({ field: 'file.ext', op: 'eq', value: normalizedExts[0] });
      } else if (normalizedExts.length > 1) {
        const pattern = `^(${normalizedExts.map(escapeRegexLiteral).join('|')})$`;
        rules.push({ field: 'file.ext', op: 'matches', value: pattern });
      }
    }
    if (filter.tags && filter.tags.length > 0) {
      for (const tag of filter.tags) {
        const trimmed = tag.trim();
        if (trimmed) {
          rules.push({ field: 'file.tags', op: 'eq', value: trimmed });
        }
      }
    }
    if (filter.triageStatus) {
      rules.push({ field: 'status', op: 'eq', value: filter.triageStatus });
    }
    if (typeof filter.minRating === 'number' && Number.isFinite(filter.minRating)) {
      rules.push({ field: 'rating', op: 'gte', value: String(filter.minRating) });
    }
    if (typeof filter.hasNote === 'boolean') {
      rules.push({ field: 'note', op: filter.hasNote ? 'exists' : 'notExists' });
    }
    if (filter.properties && filter.properties.length > 0) {
      for (const propRule of filter.properties) {
        const rule: BaseFilterRule = {
          field: `prop.${propRule.key}`,
          op: propRule.op,
        };
        if (propRule.value !== undefined) {
          rule.value = propRule.value;
        }
        rules.push(rule);
      }
    }
    if (filter.query && filter.query.trim()) {
      rules.push({ field: 'file.name', op: 'contains', value: filter.query.trim() });
    }
  }
  return { combinator: 'and', rules };
}

type ViewBindings = Pick<StorageBaseView, 'plugin' | 'writableRoots' | 'pins'>;

function validateViewBindings(obj: Partial<Record<keyof ViewBindings, unknown>>, errors: string[]): void {
  if (obj.plugin !== undefined && (typeof obj.plugin !== 'string' || obj.plugin.trim().length === 0)) {
    errors.push('plugin must be a non-empty string when provided');
  }
  if (obj.writableRoots !== undefined) {
    if (
      !Array.isArray(obj.writableRoots) ||
      obj.writableRoots.some((r) => typeof r !== 'string' || r.trim().length === 0)
    ) {
      errors.push('writableRoots must be an array of non-empty strings when provided');
    }
  }
  if (obj.pins !== undefined) {
    if (!Array.isArray(obj.pins)) {
      errors.push('pins must be an array when provided');
    } else {
      for (let i = 0; i < obj.pins.length; i += 1) {
        const pin = obj.pins[i];
        if (!pin || typeof pin !== 'object' || Array.isArray(pin)) {
          errors.push(`pins[${i}] must be an object`);
          continue;
        }
        const p = pin as Record<string, unknown>;
        if (typeof p.physicalId !== 'string' || p.physicalId.trim().length === 0) {
          errors.push(`pins[${i}].physicalId must be a non-empty string`);
        }
        if (p.access !== 'ro' && p.access !== 'rw') {
          errors.push(`pins[${i}].access must be "ro" or "rw"`);
        }
        if (p.label !== undefined && typeof p.label !== 'string') {
          errors.push(`pins[${i}].label must be a string when provided`);
        }
        if (p.absPath !== undefined && typeof p.absPath !== 'string') {
          errors.push(`pins[${i}].absPath must be a string when provided`);
        }
        if (p.relPath !== undefined && typeof p.relPath !== 'string') {
          errors.push(`pins[${i}].relPath must be a string when provided`);
        }
        if (p.addedAt !== undefined && (typeof p.addedAt !== 'number' || !Number.isFinite(p.addedAt))) {
          errors.push(`pins[${i}].addedAt must be a finite number when provided`);
        }
      }
    }
  }
}

function normalizeViewBindings(input: ViewBindings, existing?: ViewBindings): ViewBindings {
  const errors: string[] = [];
  validateViewBindings(input, errors);
  if (errors.length) throw new Error(errors.join('; '));
  // Older clients send no binding fields. Empty arrays are explicit revocations.
  const plugin = input.plugin ?? existing?.plugin;
  const roots = input.writableRoots ?? existing?.writableRoots;
  const pins = input.pins ?? existing?.pins;
  const bindings: ViewBindings = {};
  if (plugin !== undefined) bindings.plugin = plugin.trim();
  if (roots !== undefined) bindings.writableRoots = roots.map(root => root.trim());
  if (pins !== undefined) {
    bindings.pins = pins.map(pin => ({
      physicalId: pin.physicalId.trim(),
      access: pin.access,
      ...(pin.label !== undefined ? { label: pin.label } : {}),
      ...(pin.absPath !== undefined ? { absPath: pin.absPath } : {}),
      ...(pin.relPath !== undefined ? { relPath: pin.relPath } : {}),
      ...(pin.addedAt !== undefined ? { addedAt: pin.addedAt } : {}),
    }));
  }
  return bindings;
}

/**
 * 校验任意解析后的对象是否符合标准 `.usv`（`UniStorageViewFileV1`）规范。
 */
export function validateUsv(doc: unknown): UsvValidationResult {
  const errors: string[] = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, errors: ['document must be a JSON object'] };
  }
  const obj = doc as Record<string, unknown>;

  if (obj.kind !== USV_KIND) {
    errors.push(`kind must be "${USV_KIND}"`);
  }
  if (obj.version !== USV_VERSION) {
    errors.push(`version must be ${USV_VERSION}`);
  }
  if (typeof obj.id !== 'string' || !STORAGE_VIEW_ID_RE.test(obj.id.trim())) {
    errors.push('id must be a non-empty string matching ^[a-z0-9][a-z0-9-]*$');
  }
  if (typeof obj.name !== 'string' || obj.name.trim().length === 0) {
    errors.push('name must be a non-empty string');
  }
  if (obj.description !== undefined && typeof obj.description !== 'string') {
    errors.push('description must be a string when provided');
  }
  validateViewBindings(obj, errors);

  // scope
  if (!obj.scope || typeof obj.scope !== 'object' || Array.isArray(obj.scope)) {
    errors.push('scope must be an object');
  } else {
    const scope = obj.scope as Record<string, unknown>;
    if (!Array.isArray(scope.roles)) {
      errors.push('scope.roles must be an array');
    } else {
      for (let i = 0; i < scope.roles.length; i += 1) {
        if (!isStorageSpaceKey(scope.roles[i])) {
          errors.push(
            `scope.roles[${i}] is invalid ("${String(scope.roles[i])}"; expected materials | workspace | product)`
          );
        }
      }
    }
    if (scope.mountIds !== undefined) {
      if (
        !Array.isArray(scope.mountIds) ||
        scope.mountIds.some((m) => typeof m !== 'string' || m.trim().length === 0)
      ) {
        errors.push('scope.mountIds must be an array of non-empty strings');
      }
    }
    if (scope.zoneSlugs !== undefined) {
      if (
        !Array.isArray(scope.zoneSlugs) ||
        scope.zoneSlugs.some((z) => typeof z !== 'string' || z.trim().length === 0)
      ) {
        errors.push('scope.zoneSlugs must be an array of non-empty strings');
      }
    }
    if (scope.collectionId !== undefined && typeof scope.collectionId !== 'string') {
      errors.push('scope.collectionId must be a string when provided');
    }
    if (scope.includeFolders !== undefined && typeof scope.includeFolders !== 'boolean') {
      errors.push('scope.includeFolders must be a boolean when provided');
    }
  }

  // filter (BaseFilterGroup)
  if (!obj.filter || typeof obj.filter !== 'object' || Array.isArray(obj.filter)) {
    errors.push('filter must be an object');
  } else {
    const filter = obj.filter as Record<string, unknown>;
    if (filter.combinator !== 'and' && filter.combinator !== 'or') {
      errors.push('filter.combinator must be "and" or "or"');
    }
    if (filter.negate !== undefined && typeof filter.negate !== 'boolean') {
      errors.push('filter.negate must be a boolean when provided');
    }
    if (!Array.isArray(filter.rules)) {
      errors.push('filter.rules must be an array');
    } else {
      for (let i = 0; i < filter.rules.length; i += 1) {
        const rule = filter.rules[i];
        if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
          errors.push(`filter.rules[${i}] must be an object`);
          continue;
        }
        const r = rule as Record<string, unknown>;
        if (typeof r.field !== 'string' || r.field.trim().length === 0) {
          errors.push(`filter.rules[${i}].field must be a non-empty string`);
        }
        if (typeof r.op !== 'string' || !VALID_FILTER_OPS.has(r.op as FilterOperator)) {
          errors.push(`filter.rules[${i}].op is invalid ("${String(r.op)}")`);
        }
        if (r.value !== undefined && typeof r.value !== 'string') {
          errors.push(`filter.rules[${i}].value must be a string when provided`);
        }
      }
    }
  }

  // forms
  const formIds = new Set<string>();
  if (!Array.isArray(obj.forms) || obj.forms.length === 0) {
    errors.push('forms must be a non-empty array');
  } else {
    for (let i = 0; i < obj.forms.length; i += 1) {
      const form = obj.forms[i];
      if (!form || typeof form !== 'object' || Array.isArray(form)) {
        errors.push(`forms[${i}] must be an object`);
        continue;
      }
      const f = form as Record<string, unknown>;
      const fid = typeof f.id === 'string' ? f.id.trim() : '';
      if (!fid) {
        errors.push(`forms[${i}].id must be a non-empty string`);
      } else if (formIds.has(fid)) {
        errors.push(`forms[${i}].id is duplicated ("${fid}")`);
      } else {
        formIds.add(fid);
      }
      if (typeof f.name !== 'string' || f.name.trim().length === 0) {
        errors.push(`forms[${i}].name must be a non-empty string`);
      }
      if (typeof f.type !== 'string' || !VALID_LAYOUTS.has(f.type as BaseViewLayout)) {
        errors.push(`forms[${i}].type is invalid ("${String(f.type)}")`);
      }
      if (f.columns !== undefined) {
        if (
          !Array.isArray(f.columns) ||
          f.columns.some((c) => typeof c !== 'string' || c.trim().length === 0)
        ) {
          errors.push(`forms[${i}].columns must be an array of non-empty strings`);
        }
      }
      if (
        f.groupBy !== undefined &&
        (typeof f.groupBy !== 'string' || !VALID_GROUP_BYS.has(f.groupBy as BaseViewGroupBy))
      ) {
        errors.push(`forms[${i}].groupBy is invalid ("${String(f.groupBy)}")`);
      }
      if (
        f.sortBy !== undefined &&
        (typeof f.sortBy !== 'string' || !VALID_SORT_BYS.has(f.sortBy as BaseViewSortBy))
      ) {
        errors.push(`forms[${i}].sortBy is invalid ("${String(f.sortBy)}")`);
      }
    }
  }

  // activeFormId
  if (typeof obj.activeFormId !== 'string' || obj.activeFormId.trim().length === 0) {
    errors.push('activeFormId must be a non-empty string');
  } else if (formIds.size > 0 && !formIds.has(obj.activeFormId.trim())) {
    errors.push(`activeFormId "${obj.activeFormId}" does not match any form id in forms`);
  }

  // updatedAt
  if (typeof obj.updatedAt !== 'number' || !Number.isFinite(obj.updatedAt)) {
    errors.push('updatedAt must be a finite number');
  }

  return { ok: errors.length === 0, errors };
}

/**
 * 将内存中的 `StorageBaseView` 序列化为规范 `.usv`（`UniStorageViewFileV1`）pretty-printed JSON 文本。
 */
export function serializeUsv(view: StorageBaseView): string {
  const id = typeof view.id === 'string' ? view.id.trim() : '';
  if (!id || !STORAGE_VIEW_ID_RE.test(id)) {
    throw new Error(`serializeUsv: 无效的视图 id "${id}"（必须匹配 ^[a-z0-9][a-z0-9-]*$）`);
  }
  const name = typeof view.name === 'string' && view.name.trim() ? view.name.trim() : id;
  const description = normalizeOptionalString(view.description);

  const roles: StorageSpaceKey[] = [];
  const seenRoles = new Set<StorageSpaceKey>();
  for (const s of view.source?.spaces ?? []) {
    if (isStorageSpaceKey(s) && !seenRoles.has(s)) {
      seenRoles.add(s);
      roles.push(s);
    }
  }
  const scope: UniStorageViewScope = { roles };
  if (view.source?.mountIds && view.source.mountIds.length > 0) {
    scope.mountIds = [...view.source.mountIds];
  }
  if (view.source?.zoneSlugs && view.source.zoneSlugs.length > 0) {
    scope.zoneSlugs = [...view.source.zoneSlugs];
  }
  if (view.source?.collectionId) {
    scope.collectionId = view.source.collectionId;
  }
  if (view.source?.includeFolders === true) {
    scope.includeFolders = true;
  }

  const filter: BaseFilterGroup = view.filterGroup
    ? {
        combinator: view.filterGroup.combinator,
        ...(view.filterGroup.negate === true ? { negate: true } : {}),
        rules: view.filterGroup.rules.map((r) => ({
          field: r.field,
          op: r.op,
          ...(r.value !== undefined ? { value: r.value } : {}),
        })),
      }
    : legacyFilterToFilterGroup(view.filter);

  const layout: BaseViewLayout = VALID_LAYOUTS.has(view.layout) ? view.layout : 'table';
  const forms: BaseFormConfig[] =
    view.forms && view.forms.length > 0
      ? view.forms.map((f) => ({
          id: f.id,
          name: f.name,
          type: f.type,
          ...(f.columns && f.columns.length > 0 ? { columns: [...f.columns] } : {}),
          ...(f.groupBy !== undefined ? { groupBy: f.groupBy } : {}),
          ...(f.sortBy !== undefined ? { sortBy: f.sortBy } : {}),
        }))
      : [
          {
            id: normalizeOptionalString(view.activeFormId) ?? 'default',
            name: defaultFormNameForLayout(layout),
            type: layout,
            ...(view.columns && view.columns.length > 0 ? { columns: [...view.columns] } : {}),
            ...(view.groupBy !== undefined ? { groupBy: view.groupBy } : {}),
            ...(view.sortBy !== undefined ? { sortBy: view.sortBy } : {}),
          },
        ];

  const activeFormId =
    view.activeFormId && forms.some((f) => f.id === view.activeFormId)
      ? view.activeFormId
      : forms[0].id;

  const updatedAt =
    typeof view.updatedAt === 'number' && Number.isFinite(view.updatedAt)
      ? view.updatedAt
      : Date.now();

  const doc: UniStorageViewFileV1 = {
    kind: USV_KIND,
    version: USV_VERSION,
    id,
    name,
    ...(description !== undefined ? { description } : {}),
    ...normalizeViewBindings(view),
    scope,
    filter,
    forms,
    activeFormId,
    updatedAt,
  };

  return `${JSON.stringify(doc, null, 2)}\n`;
}

/**
 * 解析标准 `.usv`（`UniStorageViewFileV1`）JSON 文本为 `StorageBaseView`。
 * 若文件省略 `id` 字段且提供了 `fallbackId`，自动回退至 `fallbackId`。
 */
export function parseUsv(raw: string, fallbackId?: string): StorageBaseView {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `parseUsv: invalid JSON (${err instanceof Error ? err.message : String(err)})`
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('parseUsv: document must be a JSON object');
  }

  const candidate: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };
  if (
    (candidate.id === undefined ||
      candidate.id === null ||
      (typeof candidate.id === 'string' && candidate.id.trim().length === 0)) &&
    typeof fallbackId === 'string' &&
    fallbackId.trim().length > 0
  ) {
    candidate.id = fallbackId.trim();
  }

  const validation = validateUsv(candidate);
  if (!validation.ok) {
    throw new Error(`parseUsv: invalid .usv document: ${validation.errors.join('; ')}`);
  }

  const doc = candidate as unknown as UniStorageViewFileV1;
  const id = doc.id.trim();
  const name = doc.name.trim();
  const description = normalizeOptionalString(doc.description);
  const source = normalizeSource({
    spaces: doc.scope.roles,
    mountIds: doc.scope.mountIds,
    zoneSlugs: doc.scope.zoneSlugs,
    collectionId: doc.scope.collectionId,
    includeFolders: doc.scope.includeFolders,
  });
  const filterGroup = normalizeFilterGroup(doc.filter)!;
  const forms = normalizeForms(doc.forms)!;
  const activeFormId = doc.activeFormId.trim();
  const activeForm = forms.find((f) => f.id === activeFormId) ?? forms[0];

  const createdAt =
    typeof (candidate as Record<string, unknown>).createdAt === 'number' &&
    Number.isFinite((candidate as Record<string, unknown>).createdAt as number)
      ? ((candidate as Record<string, unknown>).createdAt as number)
      : doc.updatedAt;

  const view: StorageBaseView = {
    id,
    name,
    builtin: false,
    source,
    filterGroup,
    layout: activeForm.type,
    forms,
    activeFormId,
    filePath: viewFileRelPath(id),
    createdAt,
    updatedAt: doc.updatedAt,
  };
  if (description !== undefined) view.description = description;
  Object.assign(view, normalizeViewBindings(doc));
  if (activeForm.columns !== undefined) view.columns = activeForm.columns;
  if (activeForm.groupBy !== undefined) view.groupBy = activeForm.groupBy;
  if (activeForm.sortBy !== undefined) view.sortBy = activeForm.sortBy;
  return view;
}

/** 校验并归一化临时（ad-hoc）或持久化的视图定义 */
export function normalizeAdHocBaseView(raw: unknown): StorageBaseView {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('view 必须为对象');
  }
  const obj = raw as Record<string, unknown>;
  const id = normalizeOptionalString(obj.id) ?? 'adhoc';
  if (!STORAGE_VIEW_ID_RE.test(id)) {
    throw new Error(`无效的视图 id "${id}"（必须匹配 ^[a-z0-9][a-z0-9-]*$）`);
  }
  const name = normalizeOptionalString(obj.name) ?? id;
  const description = normalizeOptionalString(obj.description);
  const source = obj.source !== undefined ? normalizeSource(obj.source) : { spaces: [] };
  const filter = normalizeFilter(obj.filter);
  const filterGroup = normalizeFilterGroup(obj.filterGroup);
  const layout = obj.layout !== undefined ? normalizeLayout(obj.layout) : 'table';
  const columns = normalizeStringArray(obj.columns, 'columns');
  const groupBy = normalizeGroupBy(obj.groupBy);
  const sortBy = normalizeSortBy(obj.sortBy);
  const forms = normalizeForms(obj.forms);
  const activeFormId = normalizeOptionalString(obj.activeFormId);
  const filePath = normalizeOptionalString(obj.filePath);
  const now = Date.now();
  const view: StorageBaseView = {
    id,
    name,
    ...normalizeViewBindings(obj),
    source,
    layout,
    createdAt: typeof obj.createdAt === 'number' ? obj.createdAt : now,
    updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : now,
  };
  if (description !== undefined) view.description = description;
  if (obj.builtin === true) view.builtin = true;
  if (filter !== undefined) view.filter = filter;
  if (filterGroup !== undefined) view.filterGroup = filterGroup;
  if (columns !== undefined) view.columns = columns;
  if (groupBy !== undefined) view.groupBy = groupBy;
  if (sortBy !== undefined) view.sortBy = sortBy;
  if (forms !== undefined) view.forms = forms;
  if (activeFormId !== undefined) view.activeFormId = activeFormId;
  if (filePath !== undefined) view.filePath = filePath;
  return view;
}

function resolveDb(
  dbOrKernels: IDbKernel | { db: IDbKernel; vault?: { vaultRoot?: string } }
): IDbKernel {
  return 'sqlQuery' in dbOrKernels ? dbOrKernels : dbOrKernels.db;
}

function resolveWorkspaceRoot(
  dbOrKernels: IDbKernel | { db: IDbKernel; vault?: { vaultRoot?: string } },
  options?: StorageViewsStoreOptions
): string | undefined {
  const fromOpt = normalizeOptionalString(options?.workspaceRoot);
  if (fromOpt) return path.resolve(fromOpt);
  if (!('sqlQuery' in dbOrKernels)) {
    const fromVault = normalizeOptionalString(dbOrKernels.vault?.vaultRoot);
    if (fromVault) return path.resolve(fromVault);
  }
  return undefined;
}

/**
 * UniStorage Base Views 持久化存储（基于 `DbKernel` 的 `storage_views` 表 +
 * 可选同步至 `<workspaceRoot>/UniMaterials/<id>.usv` 标准逻辑视图文件，兼容读取历史 `.ubase.json`）
 */
export class StorageViewsStore {
  private readonly db: IDbKernel;
  private readonly workspaceRoot?: string;
  private readonly syncedFileStatCache = new Map<
    string,
    { mtimeMs: number; size: number; viewId: string }
  >();

  constructor(
    dbOrKernels: IDbKernel | { db: IDbKernel; vault?: { vaultRoot?: string } },
    options?: StorageViewsStoreOptions
  ) {
    this.db = resolveDb(dbOrKernels);
    this.workspaceRoot = resolveWorkspaceRoot(dbOrKernels, options);
    this.ensureSchema();
    this.seedBuiltins();
  }

  private ensureSchema(): void {
    this.db.sqlExec(CREATE_STORAGE_VIEWS_TABLE_SQL);
    const cols = this.db.sqlQuery<{ name: string }>('PRAGMA table_info(storage_views)');
    const colNames = new Set(cols.map((c) => c.name));
    if (!colNames.has('filter_group_json')) {
      this.db.sqlExec('ALTER TABLE storage_views ADD COLUMN filter_group_json TEXT');
    }
    if (!colNames.has('forms_json')) {
      this.db.sqlExec('ALTER TABLE storage_views ADD COLUMN forms_json TEXT');
    }
    if (!colNames.has('active_form_id')) {
      this.db.sqlExec('ALTER TABLE storage_views ADD COLUMN active_form_id TEXT');
    }
    if (!colNames.has('file_path')) {
      this.db.sqlExec('ALTER TABLE storage_views ADD COLUMN file_path TEXT');
    }
    if (!colNames.has('bindings_json')) {
      this.db.sqlExec('ALTER TABLE storage_views ADD COLUMN bindings_json TEXT');
    }
    this.db.sqlExec(CREATE_STORAGE_VIEWS_INDEX_SQL);
  }

  private viewsDirAbs(): string | undefined {
    if (!this.workspaceRoot) return undefined;
    return path.join(this.workspaceRoot, UNIMATERIALS_ZONE_DIR);
  }

  private viewFileAbsPath(id: string): string | undefined {
    const dir = this.viewsDirAbs();
    if (!dir) return undefined;
    return path.join(dir, `${id}${USV_FILE_EXT}`);
  }

  private legacyViewFileAbsPath(id: string): string | undefined {
    const dir = this.viewsDirAbs();
    if (!dir) return undefined;
    return path.join(dir, `${id}${UBASE_FILE_EXT}`);
  }

  private writeViewFile(view: StorageBaseView): void {
    if (view.builtin) return;
    const dir = this.viewsDirAbs();
    const absPath = this.viewFileAbsPath(view.id);
    if (!dir || !absPath) return;

    const payload = serializeUsv(view);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${absPath}.tmp-${process.pid}-${Date.now()}`;
    try {
      fs.writeFileSync(tmpPath, payload, 'utf8');
      fs.renameSync(tmpPath, absPath);
    } catch {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // 忽略临时文件清理异常
      }
      fs.writeFileSync(absPath, payload, 'utf8');
    }

    try {
      const st = fs.statSync(absPath);
      this.syncedFileStatCache.set(absPath, {
        mtimeMs: st.mtimeMs,
        size: st.size,
        viewId: view.id,
      });
    } catch {
      // 忽略统计失败
    }
  }

  private removeViewFile(id: string, filePath?: string): void {
    const candidates = new Set<string>();
    const defaultAbs = this.viewFileAbsPath(id);
    if (defaultAbs) candidates.add(defaultAbs);
    const legacyAbs = this.legacyViewFileAbsPath(id);
    if (legacyAbs) candidates.add(legacyAbs);
    if (this.workspaceRoot && filePath) {
      const resolved = path.resolve(this.workspaceRoot, filePath);
      const zoneDir = this.viewsDirAbs();
      if (zoneDir && (resolved === zoneDir || resolved.startsWith(`${zoneDir}${path.sep}`))) {
        candidates.add(resolved);
      }
    }
    for (const absPath of candidates) {
      this.syncedFileStatCache.delete(absPath);
      try {
        fs.unlinkSync(absPath);
      } catch (e: unknown) {
        if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          throw e;
        }
      }
    }
  }

  private upsertSyncedDiskView(normalized: StorageBaseView): void {
    const existingRows = this.db.sqlQuery<{ builtin: number; created_at: number }>(
      'SELECT builtin, created_at FROM storage_views WHERE id = ?',
      [normalized.id]
    );
    if (existingRows.length > 0 && existingRows[0].builtin === 1) {
      return;
    }

    const bindings = JSON.stringify(normalizeViewBindings(normalized));
    if (existingRows.length > 0) {
      this.db.sqlExec(
        `UPDATE storage_views
         SET name = ?, description = ?, builtin = 0, source_json = ?, filter_json = ?,
             filter_group_json = ?, layout = ?, columns_json = ?, group_by = ?, sort_by = ?,
             forms_json = ?, active_form_id = ?, file_path = ?, bindings_json = ?, updated_at = ?
         WHERE id = ?`,
        [
          normalized.name,
          normalized.description ?? null,
          JSON.stringify(normalized.source),
          normalized.filter ? JSON.stringify(normalized.filter) : null,
          normalized.filterGroup ? JSON.stringify(normalized.filterGroup) : null,
          normalized.layout,
          normalized.columns ? JSON.stringify(normalized.columns) : null,
          normalized.groupBy ?? null,
          normalized.sortBy ?? null,
          normalized.forms ? JSON.stringify(normalized.forms) : null,
          normalized.activeFormId ?? null,
          normalized.filePath ?? viewFileRelPath(normalized.id),
          bindings,
          normalized.updatedAt,
          normalized.id,
        ]
      );
    } else {
      this.db.sqlExec(
        `INSERT INTO storage_views (
          id, name, description, builtin, source_json, filter_json, filter_group_json,
          layout, columns_json, group_by, sort_by, forms_json, active_form_id, file_path,
          bindings_json, created_at, updated_at
        ) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          normalized.id,
          normalized.name,
          normalized.description ?? null,
          JSON.stringify(normalized.source),
          normalized.filter ? JSON.stringify(normalized.filter) : null,
          normalized.filterGroup ? JSON.stringify(normalized.filterGroup) : null,
          normalized.layout,
          normalized.columns ? JSON.stringify(normalized.columns) : null,
          normalized.groupBy ?? null,
          normalized.sortBy ?? null,
          normalized.forms ? JSON.stringify(normalized.forms) : null,
          normalized.activeFormId ?? null,
          normalized.filePath ?? viewFileRelPath(normalized.id),
          bindings,
          normalized.createdAt,
          normalized.updatedAt,
        ]
      );
    }
  }

  private syncDiskViewsToDb(): void {
    const dir = this.viewsDirAbs();
    if (!dir) return;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    const usvEntries: fs.Dirent[] = [];
    const legacyEntries: fs.Dirent[] = [];
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const lower = entry.name.toLowerCase();
      if (lower.endsWith(USV_FILE_EXT)) {
        usvEntries.push(entry);
      } else if (lower.endsWith(UBASE_FILE_EXT)) {
        legacyEntries.push(entry);
      }
    }

    const usvClaimedIds = new Set<string>();

    // 1. 优先发现标准 *.usv 文件
    for (const entry of usvEntries) {
      const absPath = path.join(dir, entry.name);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(absPath);
      } catch {
        continue;
      }
      if (!stat.isFile()) continue;

      const cached = this.syncedFileStatCache.get(absPath);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        usvClaimedIds.add(cached.viewId);
        continue;
      }

      let rawText: string;
      try {
        rawText = fs.readFileSync(absPath, 'utf8');
      } catch {
        continue;
      }

      const fileStem = entry.name.slice(0, -USV_FILE_EXT.length);
      let normalized: StorageBaseView;
      try {
        normalized = parseUsv(rawText, STORAGE_VIEW_ID_RE.test(fileStem) ? fileStem : undefined);
      } catch {
        continue;
      }
      if (BUILTIN_VIEW_ORDER.has(normalized.id)) continue;

      normalized.filePath = `${UNIMATERIALS_ZONE_DIR}/${entry.name}`;
      normalized.builtin = false;
      usvClaimedIds.add(normalized.id);

      this.upsertSyncedDiskView(normalized);
      this.syncedFileStatCache.set(absPath, {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        viewId: normalized.id,
      });
    }

    // 2. 兼容发现历史 *.ubase.json 文件（若同名 ID 已有 .usv，则以 .usv 为准）
    for (const entry of legacyEntries) {
      const absPath = path.join(dir, entry.name);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(absPath);
      } catch {
        continue;
      }
      if (!stat.isFile()) continue;

      const cached = this.syncedFileStatCache.get(absPath);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        continue;
      }

      let rawText: string;
      try {
        rawText = fs.readFileSync(absPath, 'utf8');
      } catch {
        continue;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const obj = parsed as Record<string, unknown>;

      const fileStem = entry.name.slice(0, -UBASE_FILE_EXT.length);
      const rawId =
        typeof obj.id === 'string' && STORAGE_VIEW_ID_RE.test(obj.id.trim())
          ? obj.id.trim()
          : STORAGE_VIEW_ID_RE.test(fileStem)
            ? fileStem
            : '';
      if (!rawId || BUILTIN_VIEW_ORDER.has(rawId) || usvClaimedIds.has(rawId)) continue;

      let normalized: StorageBaseView;
      try {
        normalized = normalizeAdHocBaseView({
          ...obj,
          id: rawId,
          builtin: false,
          filePath: `${UNIMATERIALS_ZONE_DIR}/${entry.name}`,
          createdAt:
            typeof obj.createdAt === 'number'
              ? obj.createdAt
              : Math.floor(stat.birthtimeMs || stat.mtimeMs),
          updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : Math.floor(stat.mtimeMs),
        });
      } catch {
        continue;
      }

      this.upsertSyncedDiskView(normalized);
      this.syncedFileStatCache.set(absPath, {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        viewId: normalized.id,
      });
    }
  }

  private seedBuiltins(): void {
    const now = Date.now();
    this.db.transaction(() => {
      for (const spec of BUILTIN_STORAGE_VIEWS) {
        const existing = this.db.sqlQuery<{ id: string }>(
          'SELECT id FROM storage_views WHERE id = ?',
          [spec.id]
        );
        if (existing.length > 0) continue;
        this.db.sqlExec(
          `INSERT INTO storage_views (
            id, name, description, builtin, source_json, filter_json, filter_group_json,
            layout, columns_json, group_by, sort_by, forms_json, active_form_id, file_path,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            spec.id,
            spec.name,
            spec.description ?? null,
            1,
            JSON.stringify(spec.source),
            spec.filter ? JSON.stringify(spec.filter) : null,
            spec.filterGroup ? JSON.stringify(spec.filterGroup) : null,
            spec.layout,
            spec.columns ? JSON.stringify(spec.columns) : null,
            spec.groupBy ?? null,
            spec.sortBy ?? null,
            spec.forms ? JSON.stringify(spec.forms) : null,
            spec.activeFormId ?? null,
            null,
            now,
            now,
          ]
        );
      }
    });
  }

  private mapRow(row: RawStorageViewRow): StorageBaseView {
    const view: StorageBaseView = {
      id: row.id,
      name: row.name,
      ...(row.bindings_json ? normalizeViewBindings(JSON.parse(row.bindings_json)) : {}),
      builtin: row.builtin === 1,
      source: parseJsonSafe<StorageBaseViewSource>(row.source_json, { spaces: [] }),
      layout: VALID_LAYOUTS.has(row.layout as BaseViewLayout)
        ? (row.layout as BaseViewLayout)
        : 'table',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
    if (row.description !== null && row.description !== undefined && row.description !== '') {
      view.description = row.description;
    }
    if (row.filter_json) {
      const parsedFilter = parseJsonSafe<StorageBaseViewFilter | undefined>(
        row.filter_json,
        undefined
      );
      if (parsedFilter && Object.keys(parsedFilter).length > 0) {
        view.filter = parsedFilter;
      }
    }
    if (row.filter_group_json) {
      const parsedGroup = parseJsonSafe<BaseFilterGroup | undefined>(
        row.filter_group_json,
        undefined
      );
      if (parsedGroup && Array.isArray(parsedGroup.rules)) {
        view.filterGroup = parsedGroup;
      }
    }
    if (row.columns_json) {
      const parsedCols = parseJsonSafe<string[] | undefined>(row.columns_json, undefined);
      if (parsedCols && parsedCols.length > 0) {
        view.columns = parsedCols;
      }
    }
    if (row.group_by && VALID_GROUP_BYS.has(row.group_by as BaseViewGroupBy)) {
      view.groupBy = row.group_by as BaseViewGroupBy;
    }
    if (row.sort_by && VALID_SORT_BYS.has(row.sort_by as BaseViewSortBy)) {
      view.sortBy = row.sort_by as BaseViewSortBy;
    }
    if (row.forms_json) {
      const parsedForms = parseJsonSafe<BaseFormConfig[] | undefined>(row.forms_json, undefined);
      if (parsedForms && parsedForms.length > 0) {
        view.forms = parsedForms;
      }
    }
    if (row.active_form_id) {
      view.activeFormId = row.active_form_id;
    }
    if (row.file_path) {
      view.filePath = row.file_path;
    }
    return view;
  }

  private getViewFromDb(normalizedId: string): StorageBaseView | null {
    const rows = this.db.sqlQuery<RawStorageViewRow>(
      'SELECT * FROM storage_views WHERE id = ?',
      [normalizedId]
    );
    return rows.length > 0 ? this.mapRow(rows[0]) : null;
  }

  public listViews(): StorageBaseView[] {
    this.syncDiskViewsToDb();
    const rows = this.db.sqlQuery<RawStorageViewRow>(
      'SELECT * FROM storage_views ORDER BY builtin DESC, id ASC'
    );
    const views = rows.map((row) => this.mapRow(row));
    views.sort((a, b) => {
      const aBuiltin = a.builtin ? 1 : 0;
      const bBuiltin = b.builtin ? 1 : 0;
      if (aBuiltin !== bBuiltin) return bBuiltin - aBuiltin;
      if (aBuiltin === 1) {
        const ao = BUILTIN_VIEW_ORDER.get(a.id) ?? Number.MAX_SAFE_INTEGER;
        const bo = BUILTIN_VIEW_ORDER.get(b.id) ?? Number.MAX_SAFE_INTEGER;
        if (ao !== bo) return ao - bo;
      }
      return a.id.localeCompare(b.id);
    });
    return views;
  }

  public getView(id: string): StorageBaseView | null {
    const normalizedId = typeof id === 'string' ? id.trim() : '';
    if (!normalizedId) return null;
    if (this.workspaceRoot) {
      this.syncDiskViewsToDb();
    }
    return this.getViewFromDb(normalizedId);
  }

  public upsertView(input: StorageBaseViewUpsertInput): StorageBaseView {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('upsertView: view 必须为对象');
    }
    const id = typeof input.id === 'string' ? input.id.trim() : '';
    if (!id || !STORAGE_VIEW_ID_RE.test(id)) {
      throw new Error(
        `upsertView: 无效的视图 id "${id}"（必须匹配 ^[a-z0-9][a-z0-9-]*$）`
      );
    }
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) {
      throw new Error('upsertView: name 不能为空');
    }
    const description = normalizeOptionalString(input.description);
    const source = normalizeSource(input.source);
    const filter = normalizeFilter(input.filter);
    const filterGroup = normalizeFilterGroup(input.filterGroup);
    const layout = normalizeLayout(input.layout);
    const columns = normalizeStringArray(input.columns, 'columns');
    const groupBy = normalizeGroupBy(input.groupBy);
    const sortBy = normalizeSortBy(input.sortBy);
    const forms = normalizeForms(input.forms);
    const activeFormId = normalizeOptionalString(input.activeFormId);

    // The first request after a restart can be an edit from an older client.
    // Read the current .usv before merging any omitted access settings.
    this.syncDiskViewsToDb();
    const now = Date.now();
    const saved = this.db.transaction(() => {
      const existing = this.getViewFromDb(id);
      const bindings = JSON.stringify(normalizeViewBindings(input, existing ?? undefined));
      const createdAt = existing?.createdAt ?? now;
      const builtin = existing?.builtin ? 1 : input.builtin ? 1 : 0;
      const filePath =
        builtin === 0 && this.workspaceRoot ? viewFileRelPath(id) : existing?.filePath ?? null;

      if (existing) {
        this.db.sqlExec(
          `UPDATE storage_views
           SET name = ?, description = ?, builtin = ?, source_json = ?, filter_json = ?,
               filter_group_json = ?, layout = ?, columns_json = ?, group_by = ?, sort_by = ?,
               forms_json = ?, active_form_id = ?, file_path = ?, bindings_json = ?, updated_at = ?
           WHERE id = ?`,
          [
            name,
            description ?? null,
            builtin,
            JSON.stringify(source),
            filter ? JSON.stringify(filter) : null,
            filterGroup ? JSON.stringify(filterGroup) : null,
            layout,
            columns ? JSON.stringify(columns) : null,
            groupBy ?? null,
            sortBy ?? null,
            forms ? JSON.stringify(forms) : null,
            activeFormId ?? null,
            filePath,
            bindings,
            now,
            id,
          ]
        );
      } else {
        this.db.sqlExec(
          `INSERT INTO storage_views (
            id, name, description, builtin, source_json, filter_json, filter_group_json,
            layout, columns_json, group_by, sort_by, forms_json, active_form_id, file_path,
            bindings_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            name,
            description ?? null,
            builtin,
            JSON.stringify(source),
            filter ? JSON.stringify(filter) : null,
            filterGroup ? JSON.stringify(filterGroup) : null,
            layout,
            columns ? JSON.stringify(columns) : null,
            groupBy ?? null,
            sortBy ?? null,
            forms ? JSON.stringify(forms) : null,
            activeFormId ?? null,
            filePath,
            bindings,
            createdAt,
            now,
          ]
        );
      }

      return this.getViewFromDb(id)!;
    });

    if (!saved.builtin && this.workspaceRoot) {
      this.writeViewFile(saved);
    }

    return saved;
  }

  public deleteView(id: string): StorageBaseViewDeleteResult {
    const normalizedId = typeof id === 'string' ? id.trim() : '';
    if (!normalizedId) {
      throw new Error('deleteView: id 不能为空');
    }
    const existing = this.getView(normalizedId);
    if (!existing) {
      return { ok: false, id: normalizedId };
    }
    if (existing.builtin) {
      throw new Error(`deleteView: 不能删除内置视图 "${normalizedId}"`);
    }
    const res = this.db.transaction(() => {
      const result = this.db.sqlExec('DELETE FROM storage_views WHERE id = ?', [normalizedId]);
      if (result.changes) new StorageVfsStore(this.db).removeView(normalizedId);
      return result;
    });
    if (this.workspaceRoot) {
      this.removeViewFile(normalizedId, existing.filePath);
    }
    return {
      ok: Number(res.changes) > 0,
      id: normalizedId,
    };
  }
}

function rootForSpace(roots: StorageSpaceRoots, space: StorageSpaceKey): string {
  switch (space) {
    case 'materials':
      return path.resolve(roots.materialsRoot);
    case 'workspace':
      return path.resolve(roots.workspaceRoot);
    case 'product':
      return path.resolve(roots.productRoot);
  }
}

function resolveZoneForFile(
  space: StorageSpaceKey,
  spaceRoot: string,
  relPath: string,
  workspaceTopDirCache: Map<string, string | null>
): { zoneSlug?: string; zoneName?: string } {
  const slashIdx = relPath.indexOf('/');
  const topSeg = slashIdx >= 0 ? relPath.slice(0, slashIdx) : relPath;
  const isInsideTopDir = slashIdx >= 0;

  if (space === 'workspace') {
    let slug: string | null;
    if (isInsideTopDir) {
      if (workspaceTopDirCache.has(topSeg)) {
        slug = workspaceTopDirCache.get(topSeg) ?? null;
      } else {
        slug = classifyWorkspaceEntry(spaceRoot, topSeg, true);
        workspaceTopDirCache.set(topSeg, slug);
      }
    } else {
      slug = classifyWorkspaceEntry(spaceRoot, topSeg, false);
    }
    if (!slug) return {};
    return {
      zoneSlug: slug,
      zoneName: PLUGIN_NAME_BY_SLUG.get(slug) ?? slug,
    };
  }

  if (!isInsideTopDir) return {};

  const defs = canonicalZonesForSpace(space);
  const lowerTop = topSeg.toLowerCase();
  const matched = defs.find(
    (d) => d.name === topSeg || d.slug === lowerTop || d.name.toLowerCase() === lowerTop
  );
  if (matched) {
    return { zoneSlug: matched.slug, zoneName: matched.name };
  }
  return { zoneSlug: lowerTop, zoneName: topSeg };
}

interface MountWalkContext {
  mountId: string;
  zoneSlug?: string;
}

function resolveCanonicalZoneName(
  space: StorageSpaceKey,
  zoneSlug: string,
  fallbackName?: string
): string {
  const lower = zoneSlug.toLowerCase();
  if (space === 'materials') {
    return MATERIAL_ZONE_NAME_BY_SLUG.get(lower) ?? fallbackName ?? zoneSlug;
  }
  return PLUGIN_NAME_BY_SLUG.get(lower) ?? fallbackName ?? zoneSlug;
}

function formatEntryPhysicalId(
  space: StorageSpaceKey,
  relPath: string,
  mountContext?: MountWalkContext
): string {
  const norm = normalizePhysicalRelPath(relPath);
  if (mountContext) {
    return `${space}://mount/${mountContext.mountId}/${norm}`;
  }
  return formatPhysicalId(space, norm);
}

function walkPhysicalSpace(
  space: StorageSpaceKey,
  spaceRoot: string,
  maxFiles: number,
  maxDepth: number,
  includeFolders: boolean,
  recordsByPhysicalId: Map<string, StorageEntryRecord>,
  mountContext?: MountWalkContext,
  acceptEntry?: StorageBaseViewQueryOptions['acceptEntry']
): void {
  let rootStat: fs.Stats;
  try {
    rootStat = fs.statSync(spaceRoot);
  } catch {
    return;
  }
  if (!rootStat.isDirectory()) return;

  const objects = space === 'workspace' && !mountContext ? new MapObjectIndex(spaceRoot) : undefined;
  const workspaceTopDirCache = new Map<string, string | null>();
  const stack: Array<{ absDir: string; relDir: string; depth: number }> = [
    { absDir: spaceRoot, relDir: '', depth: 0 },
  ];

  while (stack.length > 0 && recordsByPhysicalId.size < maxFiles) {
    const current = stack.pop()!;
    let entries: VaultDirent[];
    try {
      entries = objects ? objects.children(current.relDir) : fs.readdirSync(current.absDir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'MAP_INDEX_CONFLICT') throw err;
      continue;
    }

    for (const entry of entries) {
      if (recordsByPhysicalId.size >= maxFiles) break;
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;

      const relEntry = current.relDir ? `${current.relDir}/${entry.name}` : entry.name;

      if (acceptEntry && !acceptEntry(relEntry, entry)) continue;
      const absEntry = objects ? path.join(spaceRoot, objects.diskKey(relEntry)) : path.join(current.absDir, entry.name);
      let fileStat: fs.Stats | null = null;
      if (entry.isSymbolicLink()) {
        // 允许指向常规文件的符号链接（例如 UniPapers/zotero/papers.json），跳过目录符号链接避免环路
        try {
          const st = fs.statSync(absEntry);
          if (st.isFile()) {
            fileStat = st;
          }
        } catch {
          // 忽略悬空符号链接
        }
      } else if (entry.isDirectory()) {
        if (includeFolders) {
          const relPath = normalizePhysicalRelPath(relEntry);
          if (relPath) {
            let dirMtimeMs: number | undefined;
            try {
              dirMtimeMs = fs.statSync(absEntry).mtimeMs;
            } catch {
              dirMtimeMs = undefined;
            }
            const physicalId = formatEntryPhysicalId(space, relPath, mountContext);
            const name = path.posix.basename(relPath);
            const inferredZone = resolveZoneForFile(
              space,
              spaceRoot,
              `${relPath}/_`,
              workspaceTopDirCache
            );
            const effectiveZoneSlug = mountContext?.zoneSlug || inferredZone.zoneSlug;
            const effectiveZoneName = effectiveZoneSlug
              ? resolveCanonicalZoneName(space, effectiveZoneSlug, inferredZone.zoneName)
              : inferredZone.zoneName;
            const folderRec: StorageEntryRecord = {
              physicalId,
              space,
              relPath,
              name,
              ext: '',
              kind: 'folder',
              absPath: absEntry,
              ...(mountContext ? { mountId: mountContext.mountId } : {}),
              ...(dirMtimeMs !== undefined ? { mtimeMs: dirMtimeMs } : {}),
              ...(effectiveZoneSlug !== undefined ? { zoneSlug: effectiveZoneSlug } : {}),
              ...(effectiveZoneName !== undefined ? { zoneName: effectiveZoneName } : {}),
            };
            recordsByPhysicalId.set(physicalId, folderRec);
          }
        }
        if (current.depth < maxDepth) {
          stack.push({ absDir: absEntry, relDir: relEntry, depth: current.depth + 1 });
        }
        continue;
      } else if (entry.isFile()) {
        try {
          fileStat = fs.statSync(absEntry);
        } catch {
          continue;
        }
      }

      if (!fileStat) continue;

      const relPath = normalizePhysicalRelPath(relEntry);
      if (!relPath) continue;
      const physicalId = formatEntryPhysicalId(space, relPath, mountContext);
      const name = path.posix.basename(relPath);
      const ext = path.posix.extname(name).toLowerCase();
      const inferredZone = resolveZoneForFile(space, spaceRoot, relPath, workspaceTopDirCache);
      const effectiveZoneSlug = mountContext?.zoneSlug || inferredZone.zoneSlug;
      const effectiveZoneName = effectiveZoneSlug
        ? resolveCanonicalZoneName(space, effectiveZoneSlug, inferredZone.zoneName)
        : inferredZone.zoneName;

      const record: StorageEntryRecord = {
        physicalId,
        space,
        relPath,
        name,
        ext,
        kind: 'file',
        sizeBytes: fileStat.size,
        mtimeMs: fileStat.mtimeMs,
        absPath: absEntry,
        ...(mountContext ? { mountId: mountContext.mountId } : {}),
      };
      if (effectiveZoneSlug !== undefined) record.zoneSlug = effectiveZoneSlug;
      if (effectiveZoneName !== undefined) record.zoneName = effectiveZoneName;

      recordsByPhysicalId.set(physicalId, record);
    }
  }
}

function applyMaterialMetadata(record: StorageEntryRecord, mat: MaterialItemRecord): void {
  record.kind = 'material';
  record.materialId = mat.id;
  record.materialType = mat.assetType;
  if (mat.title) record.title = mat.title;
  if (mat.year !== undefined) record.year = mat.year;
  if (mat.venue) record.venue = mat.venue;
  if (mat.triageStatus) record.triageStatus = mat.triageStatus;
  if (typeof mat.rating === 'number') record.rating = mat.rating;
  if (Array.isArray(mat.tags) && mat.tags.length > 0) {
    record.tags = mat.tags.map((t) => t.slug || t.name);
  }
  if (Array.isArray(mat.collectionIds) && mat.collectionIds.length > 0) {
    record.collections = [...mat.collectionIds];
  }
}

function mergeMaterialsMetadata(
  recordsByPhysicalId: Map<string, StorageEntryRecord>,
  targetSpaces: ReadonlySet<StorageSpaceKey>,
  materialsSubengine: Pick<MaterialsSubengine, 'list'>
): void {
  let materials: MaterialItemRecord[];
  try {
    materials = materialsSubengine.list({ limit: 5000 });
  } catch {
    return;
  }

  for (const mat of materials) {
    const candidatePhysicalIds: string[] = [];
    if (mat.materialsRelPath) {
      const norm = normalizePhysicalRelPath(mat.materialsRelPath);
      if (norm) candidatePhysicalIds.push(formatPhysicalId('materials', norm));
    }
    if (mat.vaultRelPath) {
      const norm = normalizePhysicalRelPath(mat.vaultRelPath);
      if (norm) candidatePhysicalIds.push(formatPhysicalId('workspace', norm));
    }
    if (Array.isArray(mat.attachments)) {
      for (const att of mat.attachments) {
        if (att.materialsRelPath) {
          const norm = normalizePhysicalRelPath(att.materialsRelPath);
          if (norm) candidatePhysicalIds.push(formatPhysicalId('materials', norm));
        }
        if (att.vaultRelPath) {
          const norm = normalizePhysicalRelPath(att.vaultRelPath);
          if (norm) candidatePhysicalIds.push(formatPhysicalId('workspace', norm));
        }
      }
    }

    let matchedRecord: StorageEntryRecord | undefined;
    for (const pid of candidatePhysicalIds) {
      const hit = recordsByPhysicalId.get(pid);
      if (hit) {
        matchedRecord = hit;
        break;
      }
    }

    if (matchedRecord) {
      applyMaterialMetadata(matchedRecord, mat);
      continue;
    }

    // 元数据型原料（如仅经 DOI/URL/BibTeX 入库，尚未落盘实体附件）在查询包含 materials 空间时仍可投影呈现
    if (!targetSpaces.has('materials')) continue;

    const relPath = mat.materialsRelPath
      ? normalizePhysicalRelPath(mat.materialsRelPath)
      : `_indexed/${mat.id}`;
    const physicalId = formatPhysicalId('materials', relPath);
    if (recordsByPhysicalId.has(physicalId)) {
      applyMaterialMetadata(recordsByPhysicalId.get(physicalId)!, mat);
      continue;
    }

    const name = mat.materialsRelPath ? path.posix.basename(relPath) : mat.title || mat.id;
    const ext = mat.materialsRelPath ? path.posix.extname(name).toLowerCase() : '';
    const zoneSlug = MATERIAL_ASSET_TYPE_TO_ZONE_SLUG[mat.assetType] ?? 'other';
    const zoneName = MATERIAL_ZONE_NAME_BY_SLUG.get(zoneSlug) ?? 'Other';

    const virtualRec: StorageEntryRecord = {
      physicalId,
      space: 'materials',
      relPath,
      name,
      ext,
      zoneSlug,
      zoneName,
      kind: 'material',
      sizeBytes: mat.byteSize,
      mtimeMs: mat.updatedAt ?? mat.createdAt,
    };
    applyMaterialMetadata(virtualRec, mat);
    recordsByPhysicalId.set(physicalId, virtualRec);
  }
}

function applySidecarMetadata(record: StorageEntryRecord, meta: StorageEntryMeta): void {
  if (meta.note !== undefined) record.note = meta.note;
  if (meta.status !== undefined) record.status = meta.status;
  if (meta.rating !== undefined) record.rating = meta.rating;
  if (meta.tags && meta.tags.length > 0) {
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const tag of [...(record.tags ?? []), ...meta.tags]) {
      const k = tag.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        merged.push(tag);
      }
    }
    record.tags = merged;
  }
  if (meta.properties && Object.keys(meta.properties).length > 0) {
    record.properties = {
      ...(record.properties ?? {}),
      ...meta.properties,
    };
  }
}

function mergeSidecarMetadata(
  recordsByPhysicalId: Map<string, StorageEntryRecord>,
  targetSpacesList: readonly StorageSpaceKey[],
  targetSpaces: ReadonlySet<StorageSpaceKey>,
  dirs: StorageSpaceRoots,
  metaStore: Pick<StorageEntriesMetaStore, 'listAll'>
): void {
  let metas: StorageEntryMeta[];
  try {
    metas = metaStore.listAll(targetSpacesList);
  } catch {
    return;
  }

  const workspaceTopDirCache = new Map<string, string | null>();
  for (const meta of metas) {
    if (!targetSpaces.has(meta.space)) continue;
    const existing = recordsByPhysicalId.get(meta.physicalId);
    if (existing) {
      applySidecarMetadata(existing, meta);
      continue;
    }

    // 带自定义元数据的文件夹即使视图未开启 source.includeFolders，也纳入视图结果
    if (meta.entryKind === 'folder') {
      const spaceRoot = rootForSpace(dirs, meta.space);
      const absFolder = path.join(spaceRoot, meta.relPath);
      let mtimeMs: number = meta.updatedAt;
      try {
        const st = fs.statSync(absFolder);
        if (st.isDirectory()) {
          mtimeMs = st.mtimeMs;
        }
      } catch {
        // 文件夹尚未创建或已移动，保留 meta.updatedAt
      }
      const zone = resolveZoneForFile(
        meta.space,
        spaceRoot,
        `${meta.relPath}/_`,
        workspaceTopDirCache
      );
      const folderRec: StorageEntryRecord = {
        physicalId: meta.physicalId,
        space: meta.space,
        relPath: meta.relPath,
        name: path.posix.basename(meta.relPath),
        ext: '',
        kind: 'folder',
        mtimeMs,
        ...(zone.zoneSlug !== undefined ? { zoneSlug: zone.zoneSlug } : {}),
        ...(zone.zoneName !== undefined ? { zoneName: zone.zoneName } : {}),
      };
      applySidecarMetadata(folderRec, meta);
      recordsByPhysicalId.set(meta.physicalId, folderRec);
    }
  }
}

function compileSafeRegex(pattern: string): RegExp | null {
  if (typeof pattern !== 'string') return null;
  if (pattern.length === 0 || pattern.length > MAX_REGEX_PATTERN_LENGTH) {
    return null;
  }
  try {
    if (pattern.startsWith('/')) {
      const lastSlash = pattern.lastIndexOf('/');
      if (lastSlash > 0) {
        const body = pattern.slice(1, lastSlash);
        const rawFlags = pattern.slice(lastSlash + 1);
        if (/^[gimsuyv]*$/.test(rawFlags)) {
          const safeFlags = rawFlags.replace(/[gy]/g, '');
          return new RegExp(body, safeFlags);
        }
      }
    }
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}

function resolveFilterFieldValue(
  record: StorageEntryRecord,
  field: string
): StoragePropertyValue | undefined {
  const f = field.trim();
  if (f.startsWith('prop.')) {
    const key = f.slice('prop.'.length);
    return key ? record.properties?.[key] : undefined;
  }
  switch (f) {
    case 'file.name':
      return record.name;
    case 'file.path':
      return record.physicalId;
    case 'file.relPath':
      return record.relPath;
    case 'file.space':
      return record.space;
    case 'file.zone':
      return record.zoneSlug ?? record.zoneName;
    case 'file.ext':
      return record.ext;
    case 'file.size':
      return record.sizeBytes;
    case 'file.mtime':
      return record.mtimeMs;
    case 'file.tags':
      return record.tags;
    case 'note':
      return record.note;
    case 'status':
      return record.status ?? record.triageStatus;
    case 'rating':
      return record.rating;
    case 'title':
      return record.title;
    case 'year':
      return record.year;
    case 'venue':
      return record.venue;
    default:
      return undefined;
  }
}

function isEmptyFilterValue(val: StoragePropertyValue | undefined): boolean {
  if (val === undefined || val === null) return true;
  if (typeof val === 'string') return val.trim().length === 0;
  if (Array.isArray(val)) return val.length === 0;
  return false;
}

/**
 * 纯函数：对单条 `StorageEntryRecord` 求值单条统一过滤规则（元数据 `file.*`、批注 `note`/`status`/`rating`、自定义属性 `prop.*` 及安全正则）。
 */
export function evaluateFilterRule(
  record: StorageEntryRecord,
  rule: BaseFilterRule
): boolean {
  const val = resolveFilterFieldValue(record, rule.field);
  const op = rule.op;

  if (op === 'exists') {
    return !isEmptyFilterValue(val);
  }
  if (op === 'notExists') {
    return isEmptyFilterValue(val);
  }

  if (op === 'matches' || op === 'notMatches') {
    const re = compileSafeRegex(rule.value ?? '');
    if (!re) return false;
    if (val === undefined || val === null) {
      return op === 'notMatches';
    }
    const matched = Array.isArray(val)
      ? val.some((item) => re.test(String(item)))
      : re.test(String(val));
    return op === 'matches' ? matched : !matched;
  }

  if (op === 'eq' || op === 'neq') {
    if (val === undefined || val === null) {
      return op === 'neq';
    }
    const rawTarget = (rule.value ?? '').toLowerCase();
    const isExtField = rule.field.trim() === 'file.ext';
    const targetLower = isExtField && rawTarget ? normalizeExt(rawTarget) : rawTarget;
    const eqMatched = Array.isArray(val)
      ? val.some((item) => String(item).toLowerCase() === targetLower)
      : (isExtField ? normalizeExt(String(val)) : String(val).toLowerCase()) === targetLower;
    return op === 'eq' ? eqMatched : !eqMatched;
  }

  if (op === 'contains' || op === 'notContains') {
    if (val === undefined || val === null) {
      return op === 'notContains';
    }
    const targetLower = (rule.value ?? '').toLowerCase();
    const containsMatched = Array.isArray(val)
      ? val.some((item) => String(item).toLowerCase().includes(targetLower))
      : String(val).toLowerCase().includes(targetLower);
    return op === 'contains' ? containsMatched : !containsMatched;
  }

  if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
    if (val === undefined || val === null || Array.isArray(val)) return false;
    const rawTarget = rule.value;
    if (rawTarget === undefined || rawTarget.trim() === '') return false;

    const numVal = typeof val === 'number' ? val : Number(val);
    const numTarget = Number(rawTarget);
    if (Number.isFinite(numVal) && Number.isFinite(numTarget)) {
      switch (op) {
        case 'gt':
          return numVal > numTarget;
        case 'gte':
          return numVal >= numTarget;
        case 'lt':
          return numVal < numTarget;
        case 'lte':
          return numVal <= numTarget;
      }
    }

    if (typeof val === 'string') {
      const cmp = val.localeCompare(rawTarget);
      switch (op) {
        case 'gt':
          return cmp > 0;
        case 'gte':
          return cmp >= 0;
        case 'lt':
          return cmp < 0;
        case 'lte':
          return cmp <= 0;
      }
    }
    return false;
  }

  return false;
}

/**
 * 纯函数：对单条 `StorageEntryRecord` 求值统一过滤规则组（支持 `and` / `or` 与可选 `negate`）。
 */
export function evaluateFilterGroup(
  record: StorageEntryRecord,
  group: BaseFilterGroup
): boolean {
  if (!group || !Array.isArray(group.rules) || group.rules.length === 0) {
    return true;
  }
  const matched =
    group.combinator === 'or'
      ? group.rules.some((rule) => evaluateFilterRule(record, rule))
      : group.rules.every((rule) => evaluateFilterRule(record, rule));
  return group.negate ? !matched : matched;
}

function matchesPropertyRule(
  properties: Record<string, StoragePropertyValue> | undefined,
  rule: StoragePropertyFilterRule
): boolean {
  const val = properties ? properties[rule.key] : undefined;
  if (rule.op === 'exists') {
    if (val === undefined || val === null) return false;
    if (typeof val === 'string') return val.trim().length > 0;
    if (Array.isArray(val)) return val.length > 0;
    return true;
  }
  if (val === undefined || val === null) return false;
  const target = (rule.value ?? '').toLowerCase();
  if (rule.op === 'eq') {
    if (Array.isArray(val)) {
      return val.some((v) => String(v).toLowerCase() === target);
    }
    return String(val).toLowerCase() === target;
  }
  // contains
  if (Array.isArray(val)) {
    return val.some((v) => String(v).toLowerCase().includes(target));
  }
  return String(val).toLowerCase().includes(target);
}

function matchesView(
  rec: StorageEntryRecord,
  view: StorageBaseView,
  allowedSpaces: ReadonlySet<StorageSpaceKey>,
  allowedMountIds: ReadonlySet<string> | null,
  allowedZoneSlugs: ReadonlySet<string> | null,
  allowedExts: ReadonlySet<string> | null,
  requiredTags: readonly string[] | null,
  queryLower: string | null
): boolean {
  if (!allowedSpaces.has(rec.space)) return false;

  if (allowedMountIds) {
    const effectiveMountId = rec.mountId ?? `builtin-${rec.space}`;
    if (!allowedMountIds.has(effectiveMountId)) return false;
  }

  if (allowedZoneSlugs) {
    const slug = rec.zoneSlug?.toLowerCase();
    if (!slug || !allowedZoneSlugs.has(slug)) return false;
  }

  if (view.source.collectionId) {
    if (!rec.collections || !rec.collections.includes(view.source.collectionId)) {
      return false;
    }
  }

  const filter = view.filter;
  if (filter) {
    if (allowedExts) {
      if (!rec.ext || !allowedExts.has(rec.ext.toLowerCase())) return false;
    }
    if (filter.triageStatus) {
      if (rec.triageStatus !== filter.triageStatus) return false;
    }
    if (filter.minRating !== undefined) {
      if ((rec.rating ?? 0) < filter.minRating) return false;
    }
    if (typeof filter.hasNote === 'boolean') {
      const hasNote = Boolean(rec.note && rec.note.trim().length > 0);
      if (hasNote !== filter.hasNote) return false;
    }
    if (filter.properties && filter.properties.length > 0) {
      for (const rule of filter.properties) {
        if (!matchesPropertyRule(rec.properties, rule)) return false;
      }
    }
    if (requiredTags && requiredTags.length > 0) {
      const recTags = new Set((rec.tags ?? []).map((t) => t.toLowerCase()));
      for (const reqTag of requiredTags) {
        if (!recTags.has(reqTag)) return false;
      }
    }
    if (queryLower) {
      const propStrings: string[] = [];
      if (rec.properties) {
        for (const [k, v] of Object.entries(rec.properties)) {
          propStrings.push(k);
          if (Array.isArray(v)) {
            for (const item of v) propStrings.push(String(item));
          } else {
            propStrings.push(String(v));
          }
        }
      }
      const haystacks: Array<string | undefined> = [
        rec.name,
        rec.relPath,
        rec.physicalId,
        rec.title,
        rec.venue,
        rec.zoneName,
        rec.zoneSlug,
        rec.note,
        rec.status,
        ...(rec.tags ?? []),
        ...propStrings,
      ];
      const hit = haystacks.some((h) => typeof h === 'string' && h.toLowerCase().includes(queryLower));
      if (!hit) return false;
    }
  }

  if (view.filterGroup && !evaluateFilterGroup(rec, view.filterGroup)) {
    return false;
  }

  return true;
}

function sortRecords(items: StorageEntryRecord[], sortBy: BaseViewSortBy): void {
  switch (sortBy) {
    case 'nameAsc':
      items.sort(
        (a, b) => a.name.localeCompare(b.name) || a.physicalId.localeCompare(b.physicalId)
      );
      break;
    case 'ratingDesc':
      items.sort(
        (a, b) =>
          (b.rating ?? -1) - (a.rating ?? -1) ||
          (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0) ||
          a.name.localeCompare(b.name)
      );
      break;
    case 'yearDesc':
      items.sort(
        (a, b) =>
          (b.year ?? -1) - (a.year ?? -1) ||
          (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0) ||
          a.name.localeCompare(b.name)
      );
      break;
    case 'mtimeDesc':
    default:
      items.sort(
        (a, b) =>
          (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0) ||
          a.name.localeCompare(b.name) ||
          a.physicalId.localeCompare(b.physicalId)
      );
      break;
  }
}

/**
 * 执行声明式 Base View 查询：
 * 1. 有界遍历视图指定的物理空间（`materialsRoot` / `workspaceRoot` / `productRoot`），生成唯一 `physicalId`；
 * 2. 若注入 `materialsSubengine`，按 `physicalId` / `relPath` 融合原料库元数据（标题、年份、评分、标签、集合、分拣状态）；
 * 3. 应用 `source.*` 与 `filter.*` 条件并按 `sortBy` 排序，返回 `{ view, total, items }`。
 */
export function queryBaseView(
  dirs: StorageSpaceRoots,
  view: StorageBaseView,
  options?: StorageBaseViewQueryOptions
): StorageBaseViewQueryResult {
  const maxFiles = options?.maxFiles ?? DEFAULT_MAX_FILES;
  const maxDepth = options?.maxDepth ?? DEFAULT_MAX_DEPTH;
  const targetSpacesList: readonly StorageSpaceKey[] =
    view.source.spaces && view.source.spaces.length > 0
      ? view.source.spaces
      : STORAGE_SPACE_KEYS;
  const targetSpaces = new Set<StorageSpaceKey>(targetSpacesList);

  const includeFolders = view.source.includeFolders === true;
  const recordsByPhysicalId = new Map<string, StorageEntryRecord>();
  const userMounts = options?.mounts ?? [];
  for (const space of targetSpacesList) {
    if (recordsByPhysicalId.size >= maxFiles) break;
    const defaultSpaceRoot = rootForSpace(dirs, space);
    walkPhysicalSpace(
      space,
      defaultSpaceRoot,
      maxFiles,
      maxDepth,
      includeFolders,
      recordsByPhysicalId,
      undefined,
      options?.acceptEntry
    );
    const walkedRoots = new Set<string>([defaultSpaceRoot]);
    for (const mount of userMounts) {
      if (recordsByPhysicalId.size >= maxFiles) break;
      if (mount.role !== space || mount.builtin || mount.enabled === false) continue;
      const resolvedMountRoot = path.resolve(mount.absPath);
      if (walkedRoots.has(resolvedMountRoot)) continue;
      walkedRoots.add(resolvedMountRoot);
      walkPhysicalSpace(
        space,
        resolvedMountRoot,
        maxFiles,
        maxDepth,
        includeFolders,
        recordsByPhysicalId,
        {
          mountId: mount.id,
          zoneSlug: mount.zoneSlug,
        },
        options?.acceptEntry
      );
    }
  }

  if (options?.materialsSubengine) {
    mergeMaterialsMetadata(recordsByPhysicalId, targetSpaces, options.materialsSubengine);
  }

  if (options?.metaStore) {
    mergeSidecarMetadata(
      recordsByPhysicalId,
      targetSpacesList,
      targetSpaces,
      dirs,
      options.metaStore
    );
  }

  const matched = Array.from(recordsByPhysicalId.values()).filter(compileBaseViewFilter(view, userMounts));
  const activeForm =
    view.forms && view.forms.length > 0
      ? view.forms.find((f) => f.id === view.activeFormId) ?? view.forms[0]
      : undefined;
  sortRecords(matched, activeForm?.sortBy ?? view.sortBy ?? 'mtimeDesc');

  const total = matched.length;
  const limit =
    typeof options?.limit === 'number' && Number.isFinite(options.limit) && options.limit > 0
      ? Math.floor(options.limit)
      : undefined;
  const items = limit !== undefined ? matched.slice(0, limit) : matched;
  return { view, total, items };
}

/** Apply the same selectors to a logical directory without walking its originals a second time. */
export function compileBaseViewFilter(
  view: StorageBaseView,
  userMounts: readonly StorageMountDeclaration[] = [],
): (rec: StorageEntryRecord) => boolean {
  const targetSpaces = new Set(view.source.spaces?.length ? view.source.spaces : STORAGE_SPACE_KEYS);
  const allowedMountIds =
    view.source.mountIds && view.source.mountIds.length > 0
      ? new Set(view.source.mountIds)
      : null;
  const allowedZoneSlugs =
    view.source.zoneSlugs && view.source.zoneSlugs.length > 0
      ? new Set(view.source.zoneSlugs.map((z) => z.toLowerCase()))
      : null;
  const allowedExts =
    view.filter?.exts && view.filter.exts.length > 0
      ? new Set(view.filter.exts.map(normalizeExt).filter(Boolean))
      : null;
  const requiredTags =
    view.filter?.tags && view.filter.tags.length > 0
      ? view.filter.tags.map((t) => t.trim().toLowerCase()).filter(Boolean)
      : null;
  const queryLower = view.filter?.query?.trim()
    ? view.filter.query.trim().toLowerCase()
    : null;

  // Material and folder metadata can produce entries independently of the
  // filesystem walk, including records without an explicit mountId.
  const disabledMounts = new Set(userMounts.filter(m => !m.builtin && m.enabled === false).map(m => m.id));
  return rec => {
    if (disabledMounts.size) {
      const id = rec.mountId ?? /^[^:]+:\/\/mount\/([^/]+)(?:\/|$)/.exec(rec.physicalId)?.[1];
      if (id && disabledMounts.has(id)) return false;
    }
    return matchesView(rec, view, targetSpaces, allowedMountIds, allowedZoneSlugs, allowedExts, requiredTags, queryLower);
  };
}
