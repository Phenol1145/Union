/**
 * UniDesign Engine — 领域类型与契约定义
 *
 * 严格遵循副作用边界：零裸 `node:fs` 导入、零裸 `fetch` 导入。
 * 将 Penpot 开放 Web 标准原语（SVG、CSS Flex/Grid、W3C Design Tokens）
 * 映射至 Union 四大内核与 M_dir -> W -> P 三目录绑定体系。
 */
import type { EngineKernels, PointerNode } from '../kernels/index.js';
import type { MaterialStorageAdapter } from '../materials/types.js';

export const DESIGN_FILE_KIND = 'design.file' as const;
export const DESIGN_PAGE_KIND = 'design.page' as const;
export const DESIGN_BOARD_KIND = 'design.board' as const;
export const DESIGN_COMPONENT_KIND = 'design.component' as const;
export const DESIGN_TOKEN_SET_KIND = 'design.token_set' as const;

export const DESIGN_KINDS = [
  DESIGN_FILE_KIND,
  DESIGN_PAGE_KIND,
  DESIGN_BOARD_KIND,
  DESIGN_COMPONENT_KIND,
  DESIGN_TOKEN_SET_KIND,
] as const;

export type DesignPointerKind = (typeof DESIGN_KINDS)[number];

export const DESIGN_INSTANTIATES_REL = 'INSTANTIATES' as const;
export const DESIGN_USES_TOKENS_REL = 'USES_TOKENS' as const;
export const DESIGN_USES_MATERIAL_REL = 'USES_MATERIAL' as const;
export const DESIGN_DERIVED_FROM_REL = 'DERIVED_FROM' as const;
export const DESIGN_EXTENDS_REL = 'EXTENDS' as const;

export type DesignShapeType =
  | 'frame'
  | 'rect'
  | 'ellipse'
  | 'text'
  | 'path'
  | 'line'
  | 'image'
  | 'component_instance';

export type DesignLayoutMode = 'none' | 'flex' | 'grid';

export interface DesignShapeNode {
  id: string;
  name: string;
  type: DesignShapeType;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  opacity?: number;
  visible?: boolean;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  rx?: number;
  text?: string;
  fontSize?: number;
  fontFamily?: string;
  fontWeight?: string | number;
  textAlign?: 'left' | 'center' | 'right' | 'justify' | string;
  pathData?: string;
  x2?: number;
  y2?: number;
  materialPtrId?: string;
  componentId?: string;
  overrides?: Record<string, unknown>;
  tokenBindings?: Record<string, string>;
  layoutMode?: DesignLayoutMode;
  cssLayoutProps?: Record<string, string | number>;
  children?: DesignShapeNode[];
}

export type DesignSyncMode = 'local' | 'penpot-pull' | 'penpot-bidi';

export interface DesignExportPreset {
  format: 'svg' | 'png' | 'pdf' | 'css' | 'json';
  scale?: number;
  suffix?: string;
}

export interface DesignFileRecord {
  id: string;
  pointerId: string;
  name: string;
  schemaVersion: string;
  syncMode: DesignSyncMode;
  penpotFileId?: string;
  penpotTeamId?: string;
  lastSyncedRev?: string;
  defaultTokenSetId?: string;
  vaultRelPath?: string;
  canonicalHash: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface DesignPageRecord {
  id: string;
  pointerId: string;
  fileId: string;
  name: string;
  index: number;
  background?: string;
  penpotPageId?: string;
  boardCount: number;
  canonicalHash: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface DesignBoardRecord {
  id: string;
  pointerId: string;
  fileId: string;
  pageId: string;
  name: string;
  width: number;
  height: number;
  x?: number;
  y?: number;
  background?: string;
  layoutMode: DesignLayoutMode;
  cssLayoutProps: Record<string, string | number>;
  nodes: DesignShapeNode[];
  tokenSetId?: string;
  materialPtrIds?: string[];
  exportPresets?: DesignExportPreset[];
  penpotBoardId?: string;
  canonicalHash: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface DesignComponentVariant {
  name: string;
  props: Record<string, unknown>;
  nodes?: DesignShapeNode[];
  cssRules?: Record<string, string | number>;
}

export interface DesignComponentPropSchema {
  type: string;
  default?: unknown;
  description?: string;
}

export interface DesignComponentRecord {
  id: string;
  pointerId: string;
  fileId: string;
  name: string;
  variantGroup?: string;
  variants: DesignComponentVariant[];
  propsSchema: Record<string, DesignComponentPropSchema>;
  nodes: DesignShapeNode[];
  cssRules: Record<string, string | number>;
  penpotComponentId?: string;
  canonicalHash: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface W3CTokenLeaf {
  $value: unknown;
  $type?: string;
  $description?: string;
  $extensions?: Record<string, unknown>;
}

export interface W3CTokenTree {
  [key: string]: W3CTokenLeaf | W3CTokenTree | unknown;
}

export interface W3CTokenSetRecord {
  id: string;
  pointerId: string;
  fileId: string;
  slug: string;
  name: string;
  format: 'w3c-dtcg';
  tokens: W3CTokenTree;
  parentSetId?: string;
  themeGroup?: string;
  canonicalHash: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ResolvedDesignToken {
  path: string;
  kebabName: string;
  value: unknown;
  rawValue: unknown;
  type?: string;
  description?: string;
  sourceSetId: string;
  aliasChain: string[];
}

export interface WcagContrastResult {
  ratio: number;
  aa: boolean;
  aaa: boolean;
  aaLarge: boolean;
}

export interface WcagContrastPair extends WcagContrastResult {
  foregroundPath: string;
  backgroundPath: string;
  foregroundHex: string;
  backgroundHex: string;
}

export interface DesignTokenResolveResult {
  setId: string;
  tokens: Record<string, ResolvedDesignToken>;
  flatValues: Record<string, unknown>;
  warnings: string[];
  contrastPairs: WcagContrastPair[];
}

export type DesignTokenCompileFormat = 'w3c' | 'css' | 'tailwind' | 'ts';

export interface PenpotBridgeConfig {
  baseUrl?: string;
  accessToken?: string;
  mcpUrl?: string;
  pluginWsUrl?: string;
  teamId?: string;
  timeoutMs?: number;
}

export interface PenpotStatusResult {
  configured: boolean;
  reachability: 'unconfigured' | 'reachable' | 'unreachable' | 'auth_error';
  baseUrl?: string;
  mcpUrl?: string;
  pluginWsUrl?: string;
  latencyMs?: number;
  serverVersion?: string;
  profile?: Record<string, unknown>;
  error?: string;
}

export interface PenpotPullInput {
  penpotFileId: string;
  fileId?: string;
  name?: string;
}

export interface PenpotPullResult {
  ok: boolean;
  configured: boolean;
  reachability: PenpotStatusResult['reachability'];
  file?: DesignFileRecord;
  pagesImported: number;
  boardsImported: number;
  componentsImported: number;
  tokenSetsImported: number;
  rev?: string;
  error?: string;
}

export interface PenpotPushInput {
  fileId: string;
  penpotFileId?: string;
  comment?: string;
}

export interface PenpotPushResult {
  ok: boolean;
  configured: boolean;
  reachability: PenpotStatusResult['reachability'];
  fileId: string;
  penpotFileId?: string;
  rev?: string;
  error?: string;
}

export type DesignBakeTarget =
  | 'svg'
  | 'tokens-json'
  | 'tokens-css'
  | 'tailwind'
  | 'ts'
  | 'html';

export interface DesignBakeInput {
  fileId: string;
  boardIds?: string[];
  tokenSetId?: string;
  outDirRelPath?: string;
  targets?: DesignBakeTarget[];
  title?: string;
  stripAnchors?: boolean;
}

export interface DesignBakeArtifact {
  kind: string;
  relPath: string;
  absPath: string;
  contentHash: string;
  byteSize: number;
}

export interface DesignBakeResult {
  fileId: string;
  outDirRelPath: string;
  artifacts: DesignBakeArtifact[];
  strippedAnchorsCount: number;
  bakedAt: number;
}

export interface ProductFileWriteResult {
  outRelPath: string;
  absPath: string;
  contentHash: string;
}

export type ProductFileWriter = (relPath: string, content: string) => ProductFileWriteResult;

export interface DesignSubengineOptions {
  kernels: EngineKernels;
  writeProductFile?: ProductFileWriter;
  materialStorage?: MaterialStorageAdapter;
  materialsRoot?: string;
  workspaceRoot?: string;
  productRoot?: string;
  penpotConfig?: PenpotBridgeConfig;
}

export interface DesignWhereUsedUsage {
  pointerId: string;
  kind: string;
  label: string;
  relType: string;
  node: PointerNode;
}

export interface DesignWhereUsedResult {
  target: PointerNode | null;
  usages: DesignWhereUsedUsage[];
}

export interface DesignCounts {
  files: number;
  pages: number;
  boards: number;
  components: number;
  tokenSets: number;
}

export interface DesignInfoResult {
  materialsRoot: string;
  workspaceRoot: string;
  productRoot: string;
  counts: DesignCounts;
  penpotConfigured: boolean;
}

export interface DesignHealthResult {
  ok: boolean;
  dbOpen: boolean;
  counts: DesignCounts;
  penpotConfigured: boolean;
}
