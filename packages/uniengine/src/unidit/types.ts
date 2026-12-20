/**
 * Unidit Sidecar & Binding Engine — 类型契约
 *
 * 对照 docs/design/unidit-sidecar-architecture.md 定义：
 * - 双轨锚定：Track 1 零侵入语义锚点（semantic）与 Track 2 可剥离轻量槽位（slot）
 * - 更新绑定契约：one-way-auto / one-way-manual / two-way-lens / pinned
 * - 集中式 Sidecar 双表记录（unidit_bindings / unidit_snapshots）
 * - 服务端 Unimap cluster 传播与 RPC/CLI/MCP 协议类型
 */

import type { BasicType, BasicValue } from '@uni/unidataset/medium';

export type UniditAnchorMode = 'semantic' | 'slot';

export type UniditBindingPolicy =
  | 'one-way-auto'
  | 'one-way-manual'
  | 'two-way-lens'
  | 'pinned';

export type UniditBindingStatus =
  | 'clean'
  | 'stale'
  | 'conflict'
  | 'pinned'
  | 'detached';

export type UniditTargetSyntax =
  | '.md'
  | '.ts'
  | '.js'
  | '.tex'
  | '.um'
  | '.udoc'
  | '.txt';

export const ALL_UNIDIT_TARGET_SYNTAXES: readonly UniditTargetSyntax[] = [
  '.md',
  '.ts',
  '.js',
  '.tex',
  '.um',
  '.udoc',
  '.txt',
];

export const ALL_UNIDIT_BINDING_POLICIES: readonly UniditBindingPolicy[] = [
  'one-way-auto',
  'one-way-manual',
  'two-way-lens',
  'pinned',
];

export const ALL_UNIDIT_BINDING_STATUSES: readonly UniditBindingStatus[] = [
  'clean',
  'stale',
  'conflict',
  'pinned',
  'detached',
];

export interface UniditSemanticAnchorSpec {
  kind: 'ast_symbol' | 'md_heading' | 'unimap_node' | 'udoc_block';
  path: string;
  nodeId?: string;
  docId?: string;
  startLine?: number;
  endLine?: number;
}

export interface UniditSlotAnchorSpec {
  kind: 'slot';
  slotId: string;
  syntax: UniditTargetSyntax;
}

export type UniditAnchorSpec = UniditSemanticAnchorSpec | UniditSlotAnchorSpec;

export interface UniditBindingRecord {
  id: string;
  pointerId: string;
  srcPointerId: string;
  srcKind: string;
  dstFilePointerId: string;
  dstRelPath?: string;
  dstSyntax: UniditTargetSyntax;
  anchorMode: UniditAnchorMode;
  anchorSpec: UniditAnchorSpec;
  projection: string;
  projectionParams: Record<string, unknown>;
  policy: UniditBindingPolicy;
  status: UniditBindingStatus;
  srcCanonicalHash: string;
  dstCanonicalHash: string | null;
  snapshotId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface UniditSnapshotRecord {
  id: string;
  bindingId: string;
  canonicalHash: string;
  canonicalJson: string;
  renderedText: string;
  createdAt: number;
}

export interface UniditExtractedPrimitive {
  pointerId: string;
  srcKind: string;
  label: string;
  relPath?: string;
  canonicalKind: string;
  canonicalHash: string;
  canonicalJson: string;
  canonicalForm: unknown;
  text: string;
  language?: string;
  headingPath?: string;
  symbol?: string;
  nodeId?: string;
  docId?: string;
  startLine?: number;
  endLine?: number;
  data?: Record<string, unknown>;
}

export interface UniditExtractInput {
  pointerId?: string;
  idOrAlias?: string;
  vaultRelPath?: string;
  symbol?: string;
  heading?: string;
  nodeId?: string;
  startLine?: number;
  endLine?: number;
  targetSyntax?: UniditTargetSyntax;
  projection?: string;
  params?: Record<string, unknown>;
  level?: 'L1' | 'L2' | 'L3';
}

export interface UniditExtractResult {
  primitive: UniditExtractedPrimitive;
  availableSyntaxes: UniditTargetSyntax[];
  projected?: {
    syntax: UniditTargetSyntax;
    projection: string;
    fragment: string;
    reversible: boolean;
  };
}

export interface UniditBindInput {
  srcPointerId?: string;
  srcIdOrAlias?: string;
  srcVaultRelPath?: string;
  symbol?: string;
  heading?: string;
  nodeId?: string;
  startLine?: number;
  endLine?: number;
  dstRelPath: string;
  dstSyntax?: UniditTargetSyntax;
  anchorMode?: UniditAnchorMode;
  anchorSpec?: Partial<UniditSemanticAnchorSpec> & {
    kind?: string;
    slotId?: string;
    syntax?: UniditTargetSyntax;
  };
  projection?: string;
  projectionParams?: Record<string, unknown>;
  policy?: UniditBindingPolicy;
  slotId?: string;
  applyToFile?: boolean;
  level?: 'L1' | 'L2' | 'L3';
}

export interface UniditBindResult {
  binding: UniditBindingRecord;
  snapshot: UniditSnapshotRecord;
  fragment: string;
  insertedText: string;
  applied: boolean;
  dstContentHash?: string;
}

export interface UniditListBindingsFilter {
  dstFilePointerId?: string;
  dstRelPath?: string;
  srcPointerId?: string;
  status?: UniditBindingStatus;
  policy?: UniditBindingPolicy;
  includeDetached?: boolean;
}

export interface UniditCheckStaleInput {
  bindingId?: string;
  dstRelPath?: string;
  dstFilePointerId?: string;
  srcPointerId?: string;
}

export interface UniditStaleEntry {
  binding: UniditBindingRecord;
  previousStatus: UniditBindingStatus;
  currentStatus: UniditBindingStatus;
  srcChanged: boolean;
  dstChanged: boolean;
  currentSrcHash: string;
  currentDstHash: string | null;
  reason: string;
  snapshotRenderedText?: string;
  nextRenderedText?: string;
}

export interface UniditCheckStaleResult {
  checkedCount: number;
  staleCount: number;
  conflictCount: number;
  cleanCount: number;
  pinnedCount: number;
  entries: UniditStaleEntry[];
}

export interface UniditSyncInput {
  bindingId?: string;
  dstRelPath?: string;
  dstFilePointerId?: string;
  dryRun?: boolean;
  force?: boolean;
}

export interface UniditSyncedItem {
  bindingId: string;
  dstRelPath: string;
  status: UniditBindingStatus;
  changed: boolean;
  previousHash: string;
  nextHash: string;
  previousText?: string;
  nextText: string;
  skippedReason?: string;
}

export interface UniditSyncResult {
  dryRun: boolean;
  syncedCount: number;
  skippedCount: number;
  conflictCount: number;
  items: UniditSyncedItem[];
}

export interface UniditPushBackInput {
  bindingId: string;
  editedFragment?: string;
  dryRun?: boolean;
}

export interface UniditPushBackResult {
  binding: UniditBindingRecord;
  srcRelPath: string;
  applied: boolean;
  reversible: boolean;
  previousSrcHash: string;
  nextSrcHash: string;
  updatedSourceText?: string;
}

export interface UniditDetachInput {
  bindingId: string;
  stripSlotMarkers?: boolean;
}

export interface UniditDetachResult {
  binding: UniditBindingRecord;
  dstRelPath?: string;
  strippedMarkersCount: number;
}

export interface UniditExportSidecarInput {
  dstRelPath?: string;
  dstFilePointerId?: string;
  includeDetached?: boolean;
}

export interface UniditExportSidecarResult {
  version: string;
  exportedAt: number;
  bindingCount: number;
  snapshotCount: number;
  bindings: UniditBindingRecord[];
  snapshots: UniditSnapshotRecord[];
}

export interface UniditClusterMember {
  key: string;
  docId: string;
  nodeId: string;
  relPath: string;
  docName: string;
  text: string;
  isRef: boolean;
  ref?: { docId: string; nodeId: string; docName?: string };
  bindingId?: string;
  policy?: UniditBindingPolicy;
  status?: UniditBindingStatus;
}

export interface UniditClusterGroup {
  rootKey: string;
  size: number;
  members: UniditClusterMember[];
}

export interface UniditPropagateUnimapInput {
  file?: string;
  docId?: string;
  authorNodeId?: string;
  dryRun?: boolean;
}

export interface UniditPropagateUnimapResult {
  authorDocId: string;
  authorFile?: string;
  dryRun: boolean;
  clustersEvaluated: number;
  updatedFiles: string[];
  updatedNodeCount: number;
  staleBindings: string[];
  skippedPinnedCount: number;
  skippedDetachedCount: number;
  docNameSyncedFiles: string[];
}

export interface UniditUpdatePolicyInput {
  bindingId: string;
  policy: UniditBindingPolicy;
}

export type UniditShelfTier = 'current' | 'pinned';

export type UniditShelfScope = 'node' | 'tree';

export interface UniditShelfItem {
  id: string;
  tier: UniditShelfTier;
  kind: string;
  label: string;
  pointerId: string | null;
  docId: string | null;
  docName: string | null;
  nodeId: string | null;
  relPath: string | null;
  scope: UniditShelfScope;
  nodeCount: number | null;
  previewText: string;
  meta: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface UniditStageShelfInput {
  tier?: UniditShelfTier;
  kind: string;
  label: string;
  pointerId?: string | null;
  docId?: string | null;
  docName?: string | null;
  nodeId?: string | null;
  relPath?: string | null;
  scope?: UniditShelfScope;
  nodeCount?: number | null;
  previewText?: string;
  meta?: Record<string, unknown>;
}

export interface UniditStageShelfResult {
  item: UniditShelfItem;
  created: boolean;
}

export interface UniditListShelfInput {
  tier?: UniditShelfTier | 'all';
}

export interface UniditPinShelfInput {
  id: string;
  pinned?: boolean;
}

export interface UniditPinShelfResult {
  item: UniditShelfItem;
}

export interface UniditRemoveShelfInput {
  id: string;
}

export interface UniditRemoveShelfResult {
  removed: boolean;
  id: string;
}

export interface UniditClearShelfInput {
  tier?: UniditShelfTier | 'all';
}

export interface UniditClearShelfResult {
  removedCount: number;
  tier: UniditShelfTier | 'all';
}

export type UniditShelfUpdateAction = 'stage' | 'pin' | 'unpin' | 'remove' | 'clear';

// ---------- UniDit Union Type & Template Registry ----------

export type UnionTypeMultiplicity = '1' | '?' | '*' | '+';

export interface UnionTypeSlot {
  role: string;           // unique within type; 'sorry' is reserved & always implicit
  label: string;          // display label
  targetType?: string;    // expected child block typeId; omitted/'*'/'none' = unconstrained
  valueType?: BasicType;  // constraint on each selected value, independent of the block's typeId
  multiplicity?: UnionTypeMultiplicity;
  ankiField?: string;     // optional Anki field mapping for future projection
}

export interface UnionTypeSlotValue {
  role: string;
  typeId?: string;
  value: BasicValue;
}

export interface UnionTypeInstance {
  typeId: string;
  slots: UnionTypeSlotValue[];
}

export interface UnionTypeAnkiProjection {
  modelName?: string;
  frontTemplate?: string;
  backTemplate?: string;
}

export interface UnionTypeSchema {
  id: string;             // ^[a-z0-9][a-z0-9-]*$
  name: string;
  description?: string;
  builtin?: boolean;
  slots: UnionTypeSlot[];
  ankiProjection?: UnionTypeAnkiProjection;
  createdAt: number;
  updatedAt: number;
}

export interface UnionTypeUpsertInput {
  id: string;
  name: string;
  description?: string;
  builtin?: boolean;
  slots: UnionTypeSlot[];
  ankiProjection?: UnionTypeAnkiProjection;
}

export interface UniditListTypesInput {
  query?: string;
}

export interface UniditListTypesResult {
  types: UnionTypeSchema[];
}

export interface UniditGetTypeInput {
  id: string;
}

export interface UniditGetTypeResult {
  type: UnionTypeSchema | null;
}

export interface UniditUpsertTypeInput {
  type: UnionTypeUpsertInput;
}

export interface UniditUpsertTypeResult {
  type: UnionTypeSchema;
}

export interface UniditDeleteTypeInput {
  id: string;
}

export interface UniditDeleteTypeResult {
  ok: boolean;
  id: string;
}

export interface UniditResetBuiltinTypesResult {
  restored: UnionTypeSchema[];
  total: number;
}

export type UniditEvent =
  | {
      type: 'unidit.binding.stale' | 'unidit.binding.synced';
      bindingId: string;
      srcPointerId: string;
      dstFilePointerId: string;
      dstRelPath?: string;
      status: UniditBindingStatus;
      canonicalHash: string;
      ts: number;
    }
  | {
      type: 'unidit.shelf.updated';
      payload: {
        action: UniditShelfUpdateAction;
        tier: UniditShelfTier | 'all';
        itemId?: string;
      };
      ts: number;
    }
  | {
      type: 'unidit.types.updated';
      payload: {
        action: 'upsert' | 'delete';
        typeId: string;
      };
      ts: number;
    };
