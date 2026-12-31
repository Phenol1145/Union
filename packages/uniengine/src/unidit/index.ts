/**
 * UniditSidecarEngine — 跨制品多态片段 Sidecar、更新绑定与集群传播主引擎
 *
 * 严格遵循副作用边界：
 * - 零裸 `node:fs` 导入：所有读写经 `VaultKernel`，所有元数据与图边经 `DbKernel` + `PointerKernel`；
 * - 统一编排 Track 1（语义锚点）与 Track 2（可剥离槽位）、L1-L3 抗噪 `canonical_hash` Diff、
 *   `whereUsed` 扇出、可逆透镜 `pushBack`、Unimap cluster 传播与 `product.bake` 标记剥离。
 */
import { generateUlid, normalizeRelPath, toVaultUri } from '../kernels/index.js';
import type { EngineKernels } from '../kernels/index.js';
import {
  buildSlotBlock,
  findSlotRange,
  inferTargetSyntaxFromPath,
  locateAstSymbol,
  locateMarkdownHeading,
  normalizeLineEndings,
  replaceAstSymbol,
  replaceMarkdownHeadingSection,
  replaceSlotBlock,
  sliceLineRange,
  stripSlotMarkers,
} from './anchoring.js';
import type { StripSlotMarkersResult } from './anchoring.js';
import {
  applyPushBackToSource,
  computeFragmentCanonicalHash,
  ensureVaultFilePointer,
  extractPrimitive,
  projectPrimitiveToSyntax,
} from './primitives.js';
import { UniditShelfStore } from './shelf.js';
import { UniditStore } from './store.js';
import { readCatalog } from './sharedTypeProjection.js';
import type { TypedRollout } from './typedRollout.js';
import { SharedTypeEditor } from './sharedTypeEditor.js';
import type { EditorRequest, EditorSave } from './sharedTypeEditor.js';
import type { EditorScope } from './sharedTypeValidation.js';
import { TypedFeatureError, readTypedFeatures } from './typedFeatures.js';
import type { TypedFeature, TypedFeatureErrorCode, TypedFeatureFlags } from './typedFeatures.js';
import { UniditTypeRegistry } from './typeRegistry.js';
import { UnimapClusterCoordinator } from './unimapCluster.js';
import type { UnimapWriteSuppressor } from './unimapCluster.js';
import {
  UNIANKI_TEMPLATES_DIR,
  UNIDIT_CLUSTERS_DIR,
  UNIMAP_TYPES_FILE,
  canonicalTypeSlot,
  checkEntityViews,
  checkTypedUmtSlots,
  extractStandardTypeFromUat,
  extractStandardTypeFromUmt,
  projectTypeToUat,
  projectTypeToUmtEntry,
  slugifyArtifactId,
} from './projection.js';
import type {
  UniAnkiTemplateArtifact,
  UniMapNodeTypeConfig,
  UniMapTypesArtifact,
  UniditClusterArtifact,
  UniditExportUdcInput,
  UniditExportUdcResult,
  UniditExtractTypeInput,
  UniditExtractTypeResult,
  UniditProjectTypeInput,
  UniditProjectTypeResult,
  UniditUmtResult,
  UniditUmtSaveInput,
} from './projection.js';
import type {
  UniditAnchorMode,
  UniditAnchorSpec,
  UniditBindInput,
  UniditBindResult,
  UniditBindingPolicy,
  UniditBindingRecord,
  UniditBindingStatus,
  UniditCheckStaleInput,
  UniditCheckStaleResult,
  UniditClearShelfInput,
  UniditClearShelfResult,
  UniditClusterGroup,
  UniditDeleteTypeInput,
  UniditDeleteTypeResult,
  UniditResetBuiltinTypesResult,
  UniditDetachInput,
  UniditDetachResult,
  UniditEvent,
  UniditExportSidecarInput,
  UniditExportSidecarResult,
  UniditExtractInput,
  UniditExtractResult,
  UniditGetTypeInput,
  UniditGetTypeResult,
  UniditListBindingsFilter,
  UniditListShelfInput,
  UniditListTypesInput,
  UniditListTypesResult,
  UniditPinShelfInput,
  UniditPinShelfResult,
  UniditPropagateUnimapInput,
  UniditPropagateUnimapResult,
  UniditPushBackInput,
  UniditPushBackResult,
  UniditRemoveShelfInput,
  UniditRemoveShelfResult,
  UniditShelfItem,
  UniditStageShelfInput,
  UniditStageShelfResult,
  UniditStaleEntry,
  UniditSyncInput,
  UniditSyncResult,
  UniditSyncedItem,
  UniditTargetSyntax,
  UniditUpdatePolicyInput,
  UniditUpsertTypeInput,
  UniditUpsertTypeResult,
} from './types.js';
import { ALL_UNIDIT_TARGET_SYNTAXES } from './types.js';

export * from './types.js';
export * from './projection.js';
export * from './sharedTypeEditor.js';
export * from './typedFeatures.js';
export { TypedRollout } from './typedRollout.js';
export type { EditorScope, EditorType } from './sharedTypeValidation.js';
export {
  buildSlotBlock,
  buildSlotMarkers,
  findMindMapNode,
  findMindMapNodePath,
  findSlotRange,
  inferTargetSyntaxFromPath,
  locateAstSymbol,
  locateMarkdownHeading,
  replaceAstSymbol,
  replaceMarkdownHeadingSection,
  replaceSlotBlock,
  sliceLineRange,
  stripSlotMarkers,
} from './anchoring.js';
export type {
  LocatedAstSymbol,
  LocatedMarkdownHeading,
  LocatedSlotRange,
  SlotMarkers,
  StripSlotMarkersResult,
} from './anchoring.js';
export {
  applyPushBackToSource,
  computeFragmentCanonicalHash,
  ensureVaultFilePointer,
  extractPrimitive,
  isProjectionReversible,
  projectPrimitiveToSyntax,
} from './primitives.js';
export {
  UNIDIT_BINDING_NODE_KIND,
  UNIDIT_BINDS_FROM_REL,
  UNIDIT_BINDS_TO_REL,
  UniditStore,
  bindingAliasUri,
} from './store.js';
export { UniditShelfStore } from './shelf.js';
export {
  BUILTIN_UNION_TYPES,
  SORRY_SLOT_ROLE,
  UNION_TYPE_ID_RE,
  UniditTypeRegistry,
} from './typeRegistry.js';
export {
  UnimapClusterCoordinator,
  computeUnimapClusterGroups,
  computeUnimapNodePayloadSignature,
  copyUnimapNodePayload,
  pickAuthoritativeMember,
} from './unimapCluster.js';
export type { LoadedUnimapDoc, UnimapWriteSuppressor } from './unimapCluster.js';

export interface UniditSidecarEngineOptions {
  /** Extra per-type restrictions for a staged workspace, never taken from RPC input. */
  rollout?: TypedRollout;
  editorScope?: EditorScope;
  suppressor?: UnimapWriteSuppressor;
  /**
   * Typed-views switches, usually from `resolveTypedFeatures`. When omitted the
   * existing behavior is kept. When present, a closed `editor.shared` refuses writes.
   */
  features?: Partial<Record<TypedFeature, boolean>>;
  /** Degrade the new editor to reads only, e.g. after a failed check or revoked permission. */
  readOnly?: boolean;
}

/** Reads remain available. Writes stop before any database or file change. */
class ClosedTypeEditor extends SharedTypeEditor {
  private readonly closedCode: TypedFeatureErrorCode;
  constructor(args: ConstructorParameters<typeof SharedTypeEditor>, code: TypedFeatureErrorCode) {
    super(...args);
    this.closedCode = code;
  }
  override save(_input: EditorSave): never {
    throw new TypedFeatureError(this.closedCode);
  }
  override retry(_input: EditorRequest): never {
    throw new TypedFeatureError(this.closedCode);
  }
}

export class UniditPushBackConflict extends Error {}

export class UniditSidecarEngine {
  public readonly store: UniditStore;
  public readonly shelf: UniditShelfStore;
  public readonly types: UniditTypeRegistry;
  public readonly editor: SharedTypeEditor;
  private readonly rollout?: TypedRollout;
  private readonly readOnly: boolean;
  public readonly clusters: UnimapClusterCoordinator;
  /** Resolved switches, or null for callers that predate the typed-views rollout. */
  public readonly features: TypedFeatureFlags | null;
  private readonly eventListeners = new Set<(ev: UniditEvent) => void>();

  constructor(
    public readonly kernels: EngineKernels,
    options: UniditSidecarEngineOptions = {}
  ) {
    // Validate switches before any table or file is created.
    this.features = options.features === undefined ? options.rollout?.features ?? null : readTypedFeatures(options.features);
    this.store = new UniditStore(kernels);
    this.shelf = new UniditShelfStore(kernels);
    this.rollout = options.rollout;
    this.readOnly = options.readOnly === true;
    const writer = Symbol('versioned editor');
    this.types = new UniditTypeRegistry(kernels, this.rollout, writer);
    const editorArgs: ConstructorParameters<typeof SharedTypeEditor> = [kernels, this.types, typeId => this.emitEvent({
      type: 'unidit.types.updated', payload: { action: 'upsert', typeId }, ts: Date.now(),
    }), options.editorScope, writer];
    // A guarded save writes both a registry entry and a graph revision. Neither
    // per-type grants nor workspace switches may override an explicit host veto.
    const disabled = this.features && (!this.features['editor.shared'] ||
      (this.rollout && !this.features['graph.revisions']));
    const closed: TypedFeatureErrorCode | null = this.readOnly ? 'READ_ONLY' : disabled ? 'FEATURE_DISABLED' : null;
    this.editor = closed ? new ClosedTypeEditor(editorArgs, closed) : new SharedTypeEditor(...editorArgs);
    this.clusters = new UnimapClusterCoordinator(kernels, this.store, {
      suppressor: options.suppressor,
      emitEvent: (ev) => this.emitEvent(ev),
    });
  }

  /** Retain host restrictions. Rollout grants still require the original root.
   * Instance grants and their readers belong to the old session and must be reissued. */
  public forWorkspace(kernels: EngineKernels, suppressor?: UnimapWriteSuppressor): UniditSidecarEngine {
    return new UniditSidecarEngine(kernels, {
      suppressor, features: this.features ?? undefined, readOnly: this.readOnly, rollout: this.rollout,
    });
  }

  public onEvent(listener: (ev: UniditEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  private emitEvent(ev: UniditEvent): void {
    for (const listener of Array.from(this.eventListeners)) {
      try {
        listener(ev);
      } catch {
        // 单个订阅者异常不影响主流程
      }
    }
  }

  public stripSlotMarkers(
    content: string,
    syntax?: UniditTargetSyntax
  ): StripSlotMarkersResult {
    return stripSlotMarkers(content, syntax);
  }

  public extract(input: UniditExtractInput): UniditExtractResult {
    const primitive = extractPrimitive(this.kernels, input);
    const availableSyntaxes = [...ALL_UNIDIT_TARGET_SYNTAXES];
    if (input.targetSyntax) {
      const projected = projectPrimitiveToSyntax(
        primitive,
        input.targetSyntax,
        input.projection,
        input.params ?? {}
      );
      return {
        primitive,
        availableSyntaxes,
        projected: {
          syntax: input.targetSyntax,
          projection: projected.projection,
          fragment: projected.fragment,
          reversible: projected.reversible,
        },
      };
    }
    return { primitive, availableSyntaxes };
  }

  public bind(input: UniditBindInput): UniditBindResult {
    const dstRelPath = normalizeRelPath(input.dstRelPath);
    if (!dstRelPath) {
      throw new Error('bind: dstRelPath 不能为空');
    }
    const dstSyntax = input.dstSyntax ?? inferTargetSyntaxFromPath(dstRelPath);
    const policy: UniditBindingPolicy = input.policy ?? 'one-way-manual';
    const anchorMode: UniditAnchorMode = input.anchorMode ?? 'slot';

    const primitive = extractPrimitive(this.kernels, {
      pointerId: input.srcPointerId,
      idOrAlias: input.srcIdOrAlias,
      vaultRelPath: input.srcVaultRelPath,
      symbol: input.symbol,
      heading: input.heading,
      nodeId: input.nodeId,
      startLine: input.startLine,
      endLine: input.endLine,
      level: input.level,
    });

    const projected = projectPrimitiveToSyntax(
      primitive,
      dstSyntax,
      input.projection,
      input.projectionParams ?? {}
    );

    const dstFileNode = ensureVaultFilePointer(this.kernels, dstRelPath);
    const bindingId = `b_${generateUlid()}`;

    let anchorSpec: UniditAnchorSpec;
    let insertedText = projected.fragment;

    if (anchorMode === 'slot') {
      const slotId = input.slotId ?? input.anchorSpec?.slotId ?? bindingId;
      anchorSpec = {
        kind: 'slot',
        slotId,
        syntax: dstSyntax,
      };
      insertedText = buildSlotBlock(slotId, dstSyntax, projected.fragment);
    } else {
      const specKind =
        (input.anchorSpec?.kind as 'ast_symbol' | 'md_heading' | 'unimap_node' | 'udoc_block') ??
        (dstSyntax === '.ts' || dstSyntax === '.js'
          ? 'ast_symbol'
          : dstSyntax === '.um'
            ? 'unimap_node'
            : dstSyntax === '.udoc'
              ? 'udoc_block'
              : 'md_heading');
      anchorSpec = {
        kind: specKind,
        path: input.anchorSpec?.path ?? dstRelPath,
        ...(input.anchorSpec?.nodeId ? { nodeId: input.anchorSpec.nodeId } : {}),
        ...(input.anchorSpec?.docId ? { docId: input.anchorSpec.docId } : {}),
        ...(input.anchorSpec?.startLine !== undefined
          ? { startLine: input.anchorSpec.startLine }
          : {}),
        ...(input.anchorSpec?.endLine !== undefined
          ? { endLine: input.anchorSpec.endLine }
          : {}),
      };
    }

    let applied = false;
    let dstContentHash: string | undefined;

    if (input.applyToFile !== false) {
      const existingText = this.kernels.vault.readTextIfExists(dstRelPath);
      let nextFileText: string;

      if (anchorSpec.kind === 'slot') {
        if (existingText === null) {
          nextFileText = `${insertedText}\n`;
        } else {
          const rep = replaceSlotBlock(
            existingText,
            anchorSpec.slotId,
            dstSyntax,
            projected.fragment
          );
          if (rep.replaced) {
            nextFileText = rep.content.endsWith('\n') ? rep.content : `${rep.content}\n`;
          } else {
            const norm = normalizeLineEndings(existingText);
            const sep = norm.length === 0 ? '' : norm.endsWith('\n\n') ? '' : norm.endsWith('\n') ? '\n' : '\n\n';
            nextFileText = `${norm}${sep}${insertedText}\n`;
          }
        }
      } else if (anchorSpec.kind === 'md_heading' && existingText !== null) {
        const headingTarget =
          anchorSpec.path && anchorSpec.path !== dstRelPath ? anchorSpec.path : '';
        if (headingTarget) {
          const rep = replaceMarkdownHeadingSection(
            existingText,
            headingTarget,
            projected.fragment
          );
          if (rep.replaced) {
            nextFileText = rep.content.endsWith('\n') ? rep.content : `${rep.content}\n`;
          } else {
            const norm = normalizeLineEndings(existingText);
            const sep = norm.length === 0 ? '' : norm.endsWith('\n') ? '\n' : '\n\n';
            nextFileText = `${norm}${sep}${projected.fragment}\n`;
          }
        } else if (anchorSpec.startLine !== undefined) {
          const sliced = sliceLineRange(
            existingText,
            anchorSpec.startLine,
            anchorSpec.endLine
          );
          nextFileText =
            existingText.slice(0, sliced.startOffset) +
            projected.fragment +
            existingText.slice(sliced.endOffset);
        } else {
          const norm = normalizeLineEndings(existingText);
          const sep = norm.length === 0 ? '' : norm.endsWith('\n') ? '\n' : '\n\n';
          nextFileText = `${norm}${sep}${projected.fragment}\n`;
        }
      } else if (anchorSpec.kind === 'ast_symbol' && existingText !== null) {
        const symTarget =
          anchorSpec.path && anchorSpec.path !== dstRelPath ? anchorSpec.path : '';
        if (symTarget) {
          const lang = dstSyntax === '.js' ? 'js' : 'ts';
          const rep = replaceAstSymbol(existingText, symTarget, projected.fragment, lang);
          if (rep.replaced) {
            nextFileText = rep.content.endsWith('\n') ? rep.content : `${rep.content}\n`;
          } else {
            const norm = normalizeLineEndings(existingText);
            const sep = norm.length === 0 ? '' : norm.endsWith('\n') ? '\n' : '\n\n';
            nextFileText = `${norm}${sep}${projected.fragment}\n`;
          }
        } else {
          const norm = normalizeLineEndings(existingText);
          const sep = norm.length === 0 ? '' : norm.endsWith('\n') ? '\n' : '\n\n';
          nextFileText = `${norm}${sep}${projected.fragment}\n`;
        }
      } else {
        const norm = normalizeLineEndings(existingText ?? '');
        const sep = norm.length === 0 ? '' : norm.endsWith('\n') ? '\n' : '\n\n';
        nextFileText = `${norm}${sep}${insertedText}\n`;
      }

      const writeRes = this.kernels.vault.writeTextAtomic(dstRelPath, nextFileText);
      dstContentHash = writeRes.contentHash;
      applied = true;
      ensureVaultFilePointer(this.kernels, dstRelPath);
    }

    const dstCanonicalHash = computeFragmentCanonicalHash(projected.fragment, dstSyntax);
    const status: UniditBindingStatus = policy === 'pinned' ? 'pinned' : 'clean';

    const { binding, snapshot } = this.store.createOrUpdateBindingWithSnapshot({
      id: bindingId,
      srcPointerId: primitive.pointerId,
      srcKind: primitive.srcKind,
      dstFilePointerId: dstFileNode.id,
      dstRelPath,
      dstSyntax,
      anchorMode,
      anchorSpec,
      projection: projected.projection,
      projectionParams: input.projectionParams ?? {},
      policy,
      status,
      srcCanonicalHash: primitive.canonicalHash,
      dstCanonicalHash,
      canonicalJson: primitive.canonicalJson,
      renderedText: projected.fragment,
    });

    return {
      binding,
      snapshot,
      fragment: projected.fragment,
      insertedText,
      applied,
      dstContentHash,
    };
  }

  public listBindings(filter: UniditListBindingsFilter = {}): UniditBindingRecord[] {
    return this.store.listBindings(filter);
  }

  public updatePolicy(input: UniditUpdatePolicyInput): UniditBindingRecord {
    const current = this.store.getBinding(input.bindingId);
    if (!current) {
      throw new Error(`Unidit binding 不存在: ${input.bindingId}`);
    }
    const nextStatus: UniditBindingStatus =
      current.status === 'detached'
        ? 'detached'
        : input.policy === 'pinned'
          ? 'pinned'
          : current.status === 'pinned'
            ? 'clean'
            : current.status;
    return this.store.updateBindingState(input.bindingId, {
      policy: input.policy,
      status: nextStatus,
    });
  }

  private readTargetFragment(binding: UniditBindingRecord): string | null {
    const dstRelPath = binding.dstRelPath;
    if (!dstRelPath) return null;
    const content = this.kernels.vault.readTextIfExists(dstRelPath);
    if (content === null) return null;

    if (binding.anchorSpec.kind === 'slot') {
      const located = findSlotRange(content, binding.anchorSpec.slotId);
      return located ? located.body : null;
    }
    if (binding.anchorSpec.kind === 'md_heading') {
      if (binding.anchorSpec.path && binding.anchorSpec.path !== dstRelPath) {
        const located = locateMarkdownHeading(content, binding.anchorSpec.path);
        return located ? located.sectionText : null;
      }
      if (binding.anchorSpec.startLine !== undefined) {
        return sliceLineRange(
          content,
          binding.anchorSpec.startLine,
          binding.anchorSpec.endLine
        ).text;
      }
      return content;
    }
    if (binding.anchorSpec.kind === 'ast_symbol') {
      if (binding.anchorSpec.path && binding.anchorSpec.path !== dstRelPath) {
        const lang = binding.dstSyntax === '.js' ? 'js' : 'ts';
        const located = locateAstSymbol(content, binding.anchorSpec.path, lang);
        return located ? located.text : null;
      }
      if (binding.anchorSpec.startLine !== undefined) {
        return sliceLineRange(
          content,
          binding.anchorSpec.startLine,
          binding.anchorSpec.endLine
        ).text;
      }
      return content;
    }
    if (binding.anchorSpec.kind === 'unimap_node' && binding.anchorSpec.nodeId) {
      try {
        const prim = extractPrimitive(
          this.kernels,
          { vaultRelPath: dstRelPath, nodeId: binding.anchorSpec.nodeId },
          { readOnly: true }
        );
        return prim.text;
      } catch {
        return null;
      }
    }
    return content;
  }

  private writeTargetFragment(
    binding: UniditBindingRecord,
    nextFragment: string
  ): { written: boolean; dstRelPath: string } {
    const dstRelPath = binding.dstRelPath;
    if (!dstRelPath) {
      throw new Error(`绑定缺少目标文件路径: ${binding.id}`);
    }
    const existing = this.kernels.vault.readTextIfExists(dstRelPath);

    let nextContent: string;
    if (binding.anchorSpec.kind === 'slot') {
      if (existing === null) {
        nextContent = `${buildSlotBlock(binding.anchorSpec.slotId, binding.dstSyntax, nextFragment)}\n`;
      } else {
        const rep = replaceSlotBlock(
          existing,
          binding.anchorSpec.slotId,
          binding.dstSyntax,
          nextFragment
        );
        if (!rep.replaced) {
          throw new Error(
            `目标文件 ${dstRelPath} 中未找到槽位标记 "${binding.anchorSpec.slotId}"`
          );
        }
        nextContent = rep.content.endsWith('\n') ? rep.content : `${rep.content}\n`;
      }
    } else if (binding.anchorSpec.kind === 'md_heading') {
      if (existing === null) {
        nextContent = `${nextFragment}\n`;
      } else if (binding.anchorSpec.path && binding.anchorSpec.path !== dstRelPath) {
        const rep = replaceMarkdownHeadingSection(
          existing,
          binding.anchorSpec.path,
          nextFragment
        );
        if (!rep.replaced) {
          throw new Error(
            `目标文件 ${dstRelPath} 中未找到 Markdown 标题 "${binding.anchorSpec.path}"`
          );
        }
        nextContent = rep.content.endsWith('\n') ? rep.content : `${rep.content}\n`;
      } else if (binding.anchorSpec.startLine !== undefined) {
        const sliced = sliceLineRange(
          existing,
          binding.anchorSpec.startLine,
          binding.anchorSpec.endLine
        );
        nextContent =
          existing.slice(0, sliced.startOffset) +
          normalizeLineEndings(nextFragment).replace(/\n+$/, '') +
          existing.slice(sliced.endOffset);
      } else {
        nextContent = nextFragment.endsWith('\n') ? nextFragment : `${nextFragment}\n`;
      }
    } else if (binding.anchorSpec.kind === 'ast_symbol') {
      if (existing === null) {
        nextContent = `${nextFragment}\n`;
      } else if (binding.anchorSpec.path && binding.anchorSpec.path !== dstRelPath) {
        const lang = binding.dstSyntax === '.js' ? 'js' : 'ts';
        const rep = replaceAstSymbol(existing, binding.anchorSpec.path, nextFragment, lang);
        if (!rep.replaced) {
          throw new Error(
            `目标文件 ${dstRelPath} 中未找到符号 "${binding.anchorSpec.path}"`
          );
        }
        nextContent = rep.content.endsWith('\n') ? rep.content : `${rep.content}\n`;
      } else if (binding.anchorSpec.startLine !== undefined) {
        const sliced = sliceLineRange(
          existing,
          binding.anchorSpec.startLine,
          binding.anchorSpec.endLine
        );
        nextContent =
          existing.slice(0, sliced.startOffset) +
          normalizeLineEndings(nextFragment).replace(/\n+$/, '') +
          existing.slice(sliced.endOffset);
      } else {
        nextContent = nextFragment.endsWith('\n') ? nextFragment : `${nextFragment}\n`;
      }
    } else {
      nextContent = nextFragment.endsWith('\n') ? nextFragment : `${nextFragment}\n`;
    }

    this.kernels.vault.writeTextAtomic(dstRelPath, nextContent);
    ensureVaultFilePointer(this.kernels, dstRelPath);
    return { written: true, dstRelPath };
  }

  private selectBindingsForScope(scope: {
    bindingId?: string;
    dstRelPath?: string;
    dstFilePointerId?: string;
    srcPointerId?: string;
  }): UniditBindingRecord[] {
    if (scope.bindingId) {
      const b = this.store.getBinding(scope.bindingId);
      if (!b) throw new Error(`Unidit binding 不存在: ${scope.bindingId}`);
      return [b];
    }
    return this.store.listBindings({
      dstRelPath: scope.dstRelPath ? normalizeRelPath(scope.dstRelPath) : undefined,
      dstFilePointerId: scope.dstFilePointerId,
      srcPointerId: scope.srcPointerId,
      includeDetached: false,
    });
  }

  public checkStale(input: UniditCheckStaleInput = {}): UniditCheckStaleResult {
    const candidates = this.selectBindingsForScope(input);
    const entries: UniditStaleEntry[] = [];
    let staleCount = 0;
    let conflictCount = 0;
    let cleanCount = 0;
    let pinnedCount = 0;

    for (const binding of candidates) {
      if (binding.status === 'detached') continue;
      const previousStatus = binding.status;
      const snap = this.store.getLatestSnapshot(binding.id);

      let currentSrcHash = binding.srcCanonicalHash;
      let nextRenderedText: string | undefined;
      try {
        const livePrim = extractPrimitive(
          this.kernels,
          { pointerId: binding.srcPointerId },
          { readOnly: true }
        );
        currentSrcHash = livePrim.canonicalHash;
        nextRenderedText = projectPrimitiveToSyntax(
          livePrim,
          binding.dstSyntax,
          binding.projection,
          binding.projectionParams
        ).fragment;
      } catch {
        // 若源暂不可达，沿用既有快照指纹
      }

      const srcChanged = currentSrcHash !== binding.srcCanonicalHash;
      const dstBody = this.readTargetFragment(binding);
      const currentDstHash =
        dstBody !== null
          ? computeFragmentCanonicalHash(dstBody, binding.dstSyntax)
          : null;
      const dstChanged =
        binding.dstCanonicalHash !== null &&
        currentDstHash !== null &&
        currentDstHash !== binding.dstCanonicalHash;

      let nextStatus: UniditBindingStatus;
      let reason = 'clean';

      if (binding.policy === 'pinned') {
        nextStatus = 'pinned';
        pinnedCount += 1;
        reason = srcChanged ? 'pinned (upstream has newer version)' : 'pinned';
      } else if (srcChanged && dstChanged) {
        nextStatus = 'conflict';
        conflictCount += 1;
        reason = 'both upstream and target fragment modified';
      } else if (srcChanged) {
        nextStatus = 'stale';
        staleCount += 1;
        reason = 'upstream canonical_hash changed';
      } else if (dstChanged) {
        nextStatus = binding.policy === 'two-way-lens' ? 'stale' : 'clean';
        if (nextStatus === 'stale') {
          staleCount += 1;
          reason = 'target fragment edited (two-way-lens pending pushBack)';
        } else {
          cleanCount += 1;
          reason = 'target locally overridden (upstream unchanged)';
        }
      } else {
        nextStatus = 'clean';
        cleanCount += 1;
      }

      let updatedBinding = binding;
      if (nextStatus !== previousStatus) {
        updatedBinding = this.store.updateBindingState(binding.id, { status: nextStatus });
        if (nextStatus === 'stale' || nextStatus === 'conflict') {
          this.emitEvent({
            type: 'unidit.binding.stale',
            bindingId: updatedBinding.id,
            srcPointerId: updatedBinding.srcPointerId,
            dstFilePointerId: updatedBinding.dstFilePointerId,
            dstRelPath: updatedBinding.dstRelPath,
            status: nextStatus,
            canonicalHash: currentSrcHash,
            ts: Date.now(),
          });
        }
      }

      entries.push({
        binding: updatedBinding,
        previousStatus,
        currentStatus: nextStatus,
        srcChanged,
        dstChanged,
        currentSrcHash,
        currentDstHash,
        reason,
        snapshotRenderedText: snap?.renderedText,
        nextRenderedText,
      });
    }

    return {
      checkedCount: entries.length,
      staleCount,
      conflictCount,
      cleanCount,
      pinnedCount,
      entries,
    };
  }

  public sync(input: UniditSyncInput = {}): UniditSyncResult {
    const dryRun = input.dryRun === true;
    const force = input.force === true;
    const candidates = this.selectBindingsForScope(input);

    const items: UniditSyncedItem[] = [];
    let syncedCount = 0;
    let skippedCount = 0;
    let conflictCount = 0;

    for (const binding of candidates) {
      if (binding.status === 'detached') {
        skippedCount += 1;
        continue;
      }
      const dstRelPath = binding.dstRelPath ?? '';
      if (binding.policy === 'pinned') {
        skippedCount += 1;
        items.push({
          bindingId: binding.id,
          dstRelPath,
          status: 'pinned',
          changed: false,
          previousHash: binding.srcCanonicalHash,
          nextHash: binding.srcCanonicalHash,
          nextText: '',
          skippedReason: 'binding is pinned',
        });
        continue;
      }

      const livePrim = extractPrimitive(
        this.kernels,
        { pointerId: binding.srcPointerId },
        { readOnly: dryRun }
      );
      const projected = projectPrimitiveToSyntax(
        livePrim,
        binding.dstSyntax,
        binding.projection,
        binding.projectionParams
      );
      const previousText = this.readTargetFragment(binding) ?? undefined;
      const currentDstHash =
        previousText !== undefined
          ? computeFragmentCanonicalHash(previousText, binding.dstSyntax)
          : null;
      const srcChanged = livePrim.canonicalHash !== binding.srcCanonicalHash;
      const dstChanged =
        binding.dstCanonicalHash !== null &&
        currentDstHash !== null &&
        currentDstHash !== binding.dstCanonicalHash;

      if (dstChanged && !force && (srcChanged || binding.policy === 'two-way-lens')) {
        // A pending reverse edit must survive an ordinary forward refresh.
        const status = srcChanged ? 'conflict' : 'stale';
        if (srcChanged) conflictCount += 1;
        else skippedCount += 1;
        if (!dryRun && binding.status !== status) {
          this.store.updateBindingState(binding.id, { status });
        }
        items.push({
          bindingId: binding.id,
          dstRelPath,
          status,
          changed: false,
          previousHash: binding.srcCanonicalHash,
          nextHash: livePrim.canonicalHash,
          previousText,
          nextText: projected.fragment,
          skippedReason: srcChanged
            ? 'conflict: both upstream and target modified (use force to overwrite)'
            : 'target has a pending pushBack (use force to overwrite)',
        });
        continue;
      }

      const nextDstHash = computeFragmentCanonicalHash(projected.fragment, binding.dstSyntax);
      const changed =
        srcChanged ||
        force ||
        (currentDstHash !== null && currentDstHash !== nextDstHash);

      if (!dryRun) {
        if (binding.dstSyntax === '.um' && binding.srcKind === 'unimap.node') {
          this.propagateUnimap({
            docId:
              typeof binding.projectionParams.srcDocId === 'string'
                ? binding.projectionParams.srcDocId
                : undefined,
            authorNodeId:
              typeof binding.projectionParams.srcNodeId === 'string'
                ? binding.projectionParams.srcNodeId
                : undefined,
          });
        } else {
          this.writeTargetFragment(binding, projected.fragment);
        }
        const snap = this.store.recordSnapshot({
          bindingId: binding.id,
          canonicalHash: livePrim.canonicalHash,
          canonicalJson: livePrim.canonicalJson,
          renderedText: projected.fragment,
        });
        const updated = this.store.updateBindingState(binding.id, {
          status: 'clean',
          srcCanonicalHash: livePrim.canonicalHash,
          dstCanonicalHash: nextDstHash,
          snapshotId: snap.id,
        });
        this.emitEvent({
          type: 'unidit.binding.synced',
          bindingId: updated.id,
          srcPointerId: updated.srcPointerId,
          dstFilePointerId: updated.dstFilePointerId,
          dstRelPath: updated.dstRelPath,
          status: 'clean',
          canonicalHash: updated.srcCanonicalHash,
          ts: Date.now(),
        });
      }

      syncedCount += 1;
      items.push({
        bindingId: binding.id,
        dstRelPath,
        status: 'clean',
        changed,
        previousHash: binding.srcCanonicalHash,
        nextHash: livePrim.canonicalHash,
        previousText,
        nextText: projected.fragment,
      });
    }

    return {
      dryRun,
      syncedCount,
      skippedCount,
      conflictCount,
      items,
    };
  }

  public pushBack(input: UniditPushBackInput): UniditPushBackResult {
    const binding = this.store.getBinding(input.bindingId);
    if (!binding) {
      throw new Error(`Unidit binding 不存在: ${input.bindingId}`);
    }
    if (binding.status === 'detached') {
      throw new Error(`Unidit binding 已解除 (detached): ${input.bindingId}`);
    }

    // Reject non-writable bindings before conflict handling can alter their status.
    if (binding.policy !== 'two-way-lens') {
      throw new Error(`pushBack 仅允许 policy='two-way-lens' 的绑定（当前为 ${binding.policy}）`);
    }

    const diskFragment = this.readTargetFragment(binding);
    const fragment = input.editedFragment ?? diskFragment;
    if (fragment === null || fragment === undefined) {
      throw new Error(`无法从目标文件读取已编辑片段: ${binding.dstRelPath ?? binding.id}`);
    }

    const dryRun = input.dryRun === true;
    const live = extractPrimitive(this.kernels, { pointerId: binding.srcPointerId }, { readOnly: true });
    const diskHash = diskFragment === null ? null : computeFragmentCanonicalHash(diskFragment, binding.dstSyntax);
    const nextDstHash = computeFragmentCanonicalHash(fragment, binding.dstSyntax);
    const srcChanged = live.canonicalHash !== binding.srcCanonicalHash;
    const dstChanged = binding.dstCanonicalHash !== null && diskHash !== binding.dstCanonicalHash;
    const separateEdit = nextDstHash !== diskHash;
    if (srcChanged || (dstChanged && separateEdit)) {
      const status = dstChanged ? 'conflict' : 'stale';
      if (!dryRun && binding.status !== status) this.store.updateBindingState(binding.id, { status });
      throw new UniditPushBackConflict(
        srcChanged ? 'Unidit pushBack 冲突，源片段已更新，请核对草稿后同步。'
          : 'Unidit pushBack 冲突，指定的片段与已修改的草稿不同。'
      );
    }

    const res = applyPushBackToSource(this.kernels, binding, fragment, dryRun);
    let finalBinding = binding;
    if (!dryRun && separateEdit) {
      // An explicit fragment edits the source only. Keep the last *shared*
      // snapshot until sync refreshes the unchanged draft on disk.
      finalBinding = this.store.updateBindingState(binding.id, { status: 'stale' });
    } else if (!dryRun) {
      const snap = this.store.recordSnapshot({
        bindingId: binding.id,
        canonicalHash: res.nextSrcHash,
        canonicalJson: JSON.stringify({ pushedBack: true, srcHash: res.nextSrcHash }),
        renderedText: fragment,
      });
      finalBinding = this.store.updateBindingState(binding.id, {
        status: 'clean',
        srcCanonicalHash: res.nextSrcHash,
        dstCanonicalHash: nextDstHash,
        snapshotId: snap.id,
      });
    }
    if (!dryRun) {
      this.emitEvent({
        type: separateEdit ? 'unidit.binding.stale' : 'unidit.binding.synced',
        bindingId: finalBinding.id,
        srcPointerId: finalBinding.srcPointerId,
        dstFilePointerId: finalBinding.dstFilePointerId,
        dstRelPath: finalBinding.dstRelPath,
        status: finalBinding.status,
        canonicalHash: res.nextSrcHash,
        ts: Date.now(),
      });
    }

    return {
      binding: finalBinding,
      srcRelPath: res.srcRelPath,
      applied: res.applied,
      reversible: true,
      previousSrcHash: res.previousSrcHash,
      nextSrcHash: res.nextSrcHash,
      updatedSourceText: res.updatedSourceText,
    };
  }

  public detach(input: UniditDetachInput): UniditDetachResult {
    const binding = this.store.getBinding(input.bindingId);
    if (!binding) {
      throw new Error(`Unidit binding 不存在: ${input.bindingId}`);
    }

    let strippedMarkersCount = 0;
    const shouldStrip = input.stripSlotMarkers !== false;
    if (shouldStrip && binding.anchorSpec.kind === 'slot' && binding.dstRelPath) {
      const existing = this.kernels.vault.readTextIfExists(binding.dstRelPath);
      if (existing !== null) {
        const located = findSlotRange(existing, binding.anchorSpec.slotId);
        if (located) {
          const cleanBody = normalizeLineEndings(located.body);
          const nextContent =
            existing.slice(0, located.startOffset) +
            cleanBody +
            existing.slice(located.endOffset);
          this.kernels.vault.writeTextAtomic(binding.dstRelPath, nextContent);
          strippedMarkersCount = 2;
        }
      }
    }

    const updated = this.store.updateBindingState(binding.id, { status: 'detached' });
    return {
      binding: updated,
      dstRelPath: updated.dstRelPath,
      strippedMarkersCount,
    };
  }

  public exportSidecar(input: UniditExportSidecarInput = {}): UniditExportSidecarResult {
    const bindings = this.store.listBindings({
      dstRelPath: input.dstRelPath ? normalizeRelPath(input.dstRelPath) : undefined,
      dstFilePointerId: input.dstFilePointerId,
      includeDetached: input.includeDetached !== false,
    });
    const snapshots = this.store.listSnapshotsForBindings(bindings.map((b) => b.id));
    return {
      version: '1.0.0',
      exportedAt: Date.now(),
      bindingCount: bindings.length,
      snapshotCount: snapshots.length,
      bindings,
      snapshots,
    };
  }

  public listClusters(): UniditClusterGroup[] {
    return this.clusters.listUnimapClusters();
  }

  public propagateUnimap(
    input: UniditPropagateUnimapInput = {}
  ): UniditPropagateUnimapResult {
    return this.clusters.propagateUnimapUpdate(input);
  }

  public listShelf(input: UniditListShelfInput = {}): UniditShelfItem[] {
    return this.shelf.list(input);
  }

  public stageShelf(input: UniditStageShelfInput): UniditStageShelfResult {
    const res = this.shelf.stage(input);
    this.emitEvent({
      type: 'unidit.shelf.updated',
      payload: {
        action: 'stage',
        tier: res.item.tier,
        itemId: res.item.id,
      },
      ts: Date.now(),
    });
    return res;
  }

  public pinShelf(input: UniditPinShelfInput): UniditPinShelfResult {
    const res = this.shelf.pin(input);
    this.emitEvent({
      type: 'unidit.shelf.updated',
      payload: {
        action: input.pinned === false ? 'unpin' : 'pin',
        tier: res.item.tier,
        itemId: res.item.id,
      },
      ts: Date.now(),
    });
    return res;
  }

  public removeShelf(input: UniditRemoveShelfInput): UniditRemoveShelfResult {
    const existing = this.shelf.get(input.id);
    const res = this.shelf.remove(input);
    if (res.removed) {
      this.emitEvent({
        type: 'unidit.shelf.updated',
        payload: {
          action: 'remove',
          tier: existing?.tier ?? 'current',
          itemId: res.id,
        },
        ts: Date.now(),
      });
    }
    return res;
  }

  public clearShelf(input: UniditClearShelfInput = {}): UniditClearShelfResult {
    const res = this.shelf.clear(input);
    if (res.removedCount > 0) {
      this.emitEvent({
        type: 'unidit.shelf.updated',
        payload: {
          action: 'clear',
          tier: res.tier,
        },
        ts: Date.now(),
      });
    }
    return res;
  }

  public listTypes(input: UniditListTypesInput = {}): UniditListTypesResult {
    return { types: this.types.listTypes(input.query) };
  }

  public getType(input: UniditGetTypeInput): UniditGetTypeResult {
    return { type: this.types.getType(input.id) };
  }

  public upsertType(input: UniditUpsertTypeInput): UniditUpsertTypeResult {
    const saved = this.types.upsertType(input.type);
    this.emitEvent({
      type: 'unidit.types.updated',
      payload: {
        action: 'upsert',
        typeId: saved.id,
      },
      ts: Date.now(),
    });
    return { type: saved };
  }

  public deleteType(input: UniditDeleteTypeInput): UniditDeleteTypeResult {
    const res = this.types.deleteType(input.id);
    if (res.ok) {
      this.emitEvent({
        type: 'unidit.types.updated',
        payload: {
          action: 'delete',
          typeId: res.id,
        },
        ts: Date.now(),
      });
    }
    return res;
  }

  public resetBuiltinTypes(): UniditResetBuiltinTypesResult {
    const res = this.types.resetBuiltinTypes();
    for (const schema of res.restored) {
      this.emitEvent({
        type: 'unidit.types.updated',
        payload: {
          action: 'upsert',
          typeId: schema.id,
        },
        ts: Date.now(),
      });
    }
    return res;
  }

  public getUmtConfig(): UniditUmtResult {
    const existingRaw = this.kernels.vault.readProjectionText(UNIMAP_TYPES_FILE);
    if (existingRaw !== null) {
      const parsed = readCatalog(existingRaw);
      return {
        filePath: UNIMAP_TYPES_FILE,
        config: { ...parsed, updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now() },
      };
    }

    this.rollout?.rejectLegacyWrite();
    if (this.editor.hasManagedCatalog()) {
      throw new Error('共享编辑器已保存语义，.umt 文件缺失，请先检查投影状态。');
    }
    const canonicalTypes = this.types.listTypes();
    const config: UniMapTypesArtifact = {
      kind: 'unimap.types',
      version: 1,
      types: canonicalTypes.map((schema) => projectTypeToUmtEntry(schema)),
      updatedAt: Date.now(),
    };
    this.kernels.vault.writeTextAtomic(UNIMAP_TYPES_FILE, `${JSON.stringify(config, null, 2)}\n`, null);
    return { filePath: UNIMAP_TYPES_FILE, config };
  }

  public saveUmtConfig(input: UniditUmtSaveInput): UniditUmtResult {
    this.rollout?.rejectLegacyWrite();
    if (!input || !input.config || typeof input.config !== 'object') {
      throw new Error('saveUmtConfig: config 必须为对象');
    }
    if (!Array.isArray(input.config.types)) {
      throw new Error('saveUmtConfig: config.types 必须为数组');
    }
    // Legacy clients may not send views. Only an explicit [] clears the current list.
    const raw = this.kernels.vault.readProjectionText(UNIMAP_TYPES_FILE);
    const previous = new Map(readCatalog(raw).types.map(t => [t.id, t.entityViews]));
    const normalizedTypes: UniMapNodeTypeConfig[] = input.config.types.map((entry, idx) => {
      if (!entry || typeof entry !== 'object') {
        throw new Error(`saveUmtConfig: types[${idx}] 必须为对象`);
      }
      const id = typeof entry.id === 'string' ? entry.id.trim() : '';
      const name = typeof entry.name === 'string' ? entry.name.trim() : '';
      if (!id) throw new Error(`saveUmtConfig: types[${idx}].id 不能为空`);
      if (!name) throw new Error(`saveUmtConfig: types[${idx}].name 不能为空`);
      const slots = Array.isArray(entry.slots) ? entry.slots : [];
      checkTypedUmtSlots(slots);
      const out: UniMapNodeTypeConfig = {
        id,
        name,
        slots: slots.map((s) => ({
          ...canonicalTypeSlot(s),
          role: String(s.role ?? '').trim(),
          label: String(s.label ?? '').trim(),
          ...(s.color ? { color: s.color } : {}),
        })),
      };
      const views = entry.entityViews === undefined ? previous.get(id) : entry.entityViews;
      checkEntityViews(views, out.slots);
      if (views !== undefined) out.entityViews = views;
      if (entry.description) out.description = entry.description;
      if (entry.badgeColor) out.badgeColor = entry.badgeColor;
      if (
        entry.edgeStyle === 'solid' ||
        entry.edgeStyle === 'dashed' ||
        entry.edgeStyle === 'dotted'
      ) {
        out.edgeStyle = entry.edgeStyle;
      }
      return out;
    });

    const config: UniMapTypesArtifact = {
      kind: 'unimap.types',
      version: 1,
      types: normalizedTypes,
      updatedAt: Date.now(),
    };
    this.kernels.vault.writeTextAtomic(UNIMAP_TYPES_FILE, `${JSON.stringify(config, null, 2)}\n`, raw);
    return { filePath: UNIMAP_TYPES_FILE, config };
  }

  public projectType(input: UniditProjectTypeInput): UniditProjectTypeResult {
    if (input?.writeToWorkspace) this.rollout?.rejectLegacyWrite();
    if (!input || typeof input.typeId !== 'string' || !input.typeId.trim()) {
      throw new Error('projectType: typeId 不能为空');
    }
    const target = input.target;
    if (target !== 'uat' && target !== 'umt') {
      throw new Error(`projectType: 不支持的目标 "${String(target)}"（仅支持 uat / umt）`);
    }
    const schema = this.types.getType(input.typeId.trim());
    if (!schema) {
      throw new Error(`projectType: 类型不存在 (${input.typeId})`);
    }

    if (target === 'uat') {
      const artifact = projectTypeToUat(schema);
      if (input.writeToWorkspace) {
        const filePath = `${UNIANKI_TEMPLATES_DIR}/${artifact.id}.uat`;
        this.kernels.vault.writeTextAtomic(filePath, `${JSON.stringify(artifact, null, 2)}\n`);
        return { target: 'uat', artifact, filePath, synced: true };
      }
      return { target: 'uat', artifact };
    }

    const artifact = projectTypeToUmtEntry(schema);
    if (input.writeToWorkspace) {
      const current = this.getUmtConfig().config;
      const nextTypes = current.types.filter((t) => t.id !== artifact.id);
      nextTypes.push(artifact);
      const saved = this.saveUmtConfig({
        config: {
          kind: 'unimap.types',
          version: 1,
          types: nextTypes,
          updatedAt: Date.now(),
        },
      });
      return { target: 'umt', artifact: saved.config.types.at(-1)!, filePath: saved.filePath, synced: true };
    }
    return { target: 'umt', artifact };
  }

  public extractType(input: UniditExtractTypeInput): UniditExtractTypeResult {
    if (input?.save) this.rollout?.rejectLegacyWrite();
    if (!input || (input.source !== 'uat' && input.source !== 'umt')) {
      throw new Error(`extractType: 不支持的源类型 "${String(input?.source)}"（仅支持 uat / umt）`);
    }

    let extracted;
    if (input.source === 'uat') {
      let uat: UniAnkiTemplateArtifact;
      if (input.payload && typeof input.payload === 'object') {
        uat = input.payload as UniAnkiTemplateArtifact;
      } else {
        const relPath =
          (typeof input.filePath === 'string' && input.filePath.trim()) ||
          (input.typeId ? `${UNIANKI_TEMPLATES_DIR}/${slugifyArtifactId(input.typeId)}.uat` : '');
        if (!relPath) {
          throw new Error('extractType(uat): 必须提供 payload 或 filePath');
        }
        const raw = this.kernels.vault.readTextIfExists(relPath);
        if (raw === null) {
          throw new Error(`extractType(uat): 文件不存在 (${relPath})`);
        }
        uat = JSON.parse(raw) as UniAnkiTemplateArtifact;
      }
      extracted = extractStandardTypeFromUat(uat, { typeId: input.typeId });
    } else {
      let umtEntry: UniMapNodeTypeConfig | undefined;
      if (input.payload && typeof input.payload === 'object') {
        const maybeArtifact = input.payload as Partial<UniMapTypesArtifact>;
        if (maybeArtifact.kind === 'unimap.types' && Array.isArray(maybeArtifact.types)) {
          umtEntry = input.typeId
            ? maybeArtifact.types.find((t) => t.id === input.typeId)
            : maybeArtifact.types[0];
        } else {
          umtEntry = input.payload as UniMapNodeTypeConfig;
        }
      } else {
        const relPath =
          (typeof input.filePath === 'string' && input.filePath.trim()) || UNIMAP_TYPES_FILE;
        const raw = this.kernels.vault.readTextIfExists(relPath);
        if (raw === null) {
          throw new Error(`extractType(umt): 文件不存在 (${relPath})`);
        }
        const parsed = JSON.parse(raw) as Partial<UniMapTypesArtifact> | UniMapNodeTypeConfig;
        if (
          parsed &&
          typeof parsed === 'object' &&
          'types' in parsed &&
          Array.isArray(parsed.types)
        ) {
          umtEntry = input.typeId
            ? parsed.types.find((t) => t.id === input.typeId)
            : parsed.types[0];
        } else {
          umtEntry = parsed as UniMapNodeTypeConfig;
        }
      }
      if (!umtEntry) {
        throw new Error(`extractType(umt): 未找到指定的 UniMap 类型 (${input.typeId ?? ''})`);
      }
      extracted = extractStandardTypeFromUmt(umtEntry, { typeId: input.typeId });
    }

    if (input.save) {
      const saved = this.upsertType({ type: extracted }).type;
      return {
        type: saved,
        filePath: this.types.getUdRelPath(saved.id),
      };
    }

    return { type: extracted };
  }

  public exportClusterUdc(input: UniditExportUdcInput = {}): UniditExportUdcResult {
    const clusters = this.listClusters();
    const now = Date.now();
    const requestedId = typeof input.clusterId === 'string' ? input.clusterId.trim() : '';

    if (requestedId) {
      const matched = clusters.find((c) => c.rootKey === requestedId);
      if (!matched) {
        throw new Error(`exportClusterUdc: 集群不存在 (${requestedId})`);
      }
      const slug = slugifyArtifactId(requestedId, 'cluster');
      const filePath = `${UNIDIT_CLUSTERS_DIR}/${slug}.udc`;
      const cluster: UniditClusterArtifact = {
        kind: 'unidit.cluster',
        version: 1,
        id: requestedId,
        exportedAt: now,
        rootKey: matched.rootKey,
        size: matched.size,
        members: matched.members,
      };
      this.kernels.vault.writeTextAtomic(filePath, `${JSON.stringify(cluster, null, 2)}\n`);
      return { filePath, cluster };
    }

    const filePath = `${UNIDIT_CLUSTERS_DIR}/all.udc`;
    const cluster: UniditClusterArtifact = {
      kind: 'unidit.cluster',
      version: 1,
      id: 'all',
      exportedAt: now,
      size: clusters.length,
      clusters,
    };
    this.kernels.vault.writeTextAtomic(filePath, `${JSON.stringify(cluster, null, 2)}\n`);
    return { filePath, cluster };
  }

  /**
   * 工作区文件保存钩子：
   * 1. 若为 .um / .olook，触发 Unimap cluster 传播（带防循环护栏）；
   * 2. 对直接/间接绑定到该文件的所有下游绑定执行 `canonical_hash` Diff，
   *    对 `one-way-auto` 自动同步，对 `one-way-manual` 标 `stale` 并经 WS 广播。
   */
  public async onWorkspaceFileSaved(rawRelPath: string): Promise<{
    relPath: string;
    unimapResult?: UniditPropagateUnimapResult;
    checkedCount: number;
    autoSyncedCount: number;
    staleCount: number;
  }> {
    const relPath = normalizeRelPath(rawRelPath);
    if (!relPath || this.clusters.isPropagating(relPath)) {
      return { relPath, checkedCount: 0, autoSyncedCount: 0, staleCount: 0 };
    }

    let unimapResult: UniditPropagateUnimapResult | undefined;
    if (/\.(um|olook)$/i.test(relPath)) {
      try {
        unimapResult = this.propagateUnimap({ file: relPath });
      } catch {
        // 非 MindMap（如 flowchart）不阻断
      }
    }

    // 找到与该文件关联的全部上游绑定（file pointer + 文件内提取的子原语）
    const impactedIds = new Set<string>();
    const filePtr = this.kernels.pointer.resolve(toVaultUri(relPath));
    if (filePtr) {
      for (const b of this.store.findBindingsUsingSource(filePtr.id)) {
        impactedIds.add(b.id);
      }
    }
    const allActive = this.store.listBindings({ includeDetached: false });
    for (const b of allActive) {
      if (b.dstSyntax === '.um' && b.srcKind === 'unimap.node') continue; // 已由 propagateUnimap 处理
      const srcNode = this.kernels.pointer.getNode(b.srcPointerId);
      if (srcNode?.props?.relPath === relPath) {
        impactedIds.add(b.id);
      }
    }

    let checkedCount = 0;
    let autoSyncedCount = 0;
    let staleCount = 0;

    for (const bindingId of impactedIds) {
      const check = this.checkStale({ bindingId });
      checkedCount += check.checkedCount;
      for (const entry of check.entries) {
        if (entry.currentStatus === 'stale' && entry.binding.policy === 'one-way-auto') {
          const syncRes = this.sync({ bindingId });
          if (syncRes.syncedCount > 0) autoSyncedCount += 1;
        } else if (entry.currentStatus === 'stale' || entry.currentStatus === 'conflict') {
          staleCount += 1;
        }
      }
    }

    return {
      relPath,
      unimapResult,
      checkedCount,
      autoSyncedCount,
      staleCount,
    };
  }
}
