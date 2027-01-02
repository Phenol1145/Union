/**
 * Unimap 服务端集群同步与跨导图绑定镜像（Unimap Cluster & data.ref Propagation）
 *
 * 与前端参考实现 `src/services/vault.ts`（pickAuthoritative / copyPayload）及
 * `src/services/clusters.ts`（computeClusterGroups 并查集连通分量）保持 100% 语义对齐：
 * - 零裸 `node:fs` 导入：所有 .um / .olook 文件列举与读写均经 `VaultKernel` 完成；
 * - 将 `data.ref`（{ docId, nodeId, docName? }）边镜像写入 `unidit_bindings`
 *   （默认 `policy = 'two-way-lens'`），并严格尊重用户已定制的 `one-way-manual` / `pinned` / `detached`；
 * - 集群扇出时按成员策略决定传播、标记 stale 或跳过，携带 `propagatingFiles` 防循环递归保护。
 */
import {
  isMindMapDocument,
  parseUmFile,
  serializeUmFile,
} from '@uni/unimap-engine';
import type { MindMapDocument, MindMapNode, UmFile } from '@uni/unimap-engine';
import {
  canonicalizeUnimap,
  computeSha256,
  normalizeRelPath,
  stableCanonicalJson,
  toVaultUri,
} from '../kernels/index.js';
import type { EngineKernels, PointerNode } from '../kernels/index.js';
import { findMindMapNode } from './anchoring.js';
import { UniditStore } from './store.js';
import type {
  UniditBindingPolicy,
  UniditBindingRecord,
  UniditBindingStatus,
  UniditClusterGroup,
  UniditClusterMember,
  UniditEvent,
  UniditPropagateUnimapInput,
  UniditPropagateUnimapResult,
} from './types.js';

export interface LoadedUnimapDoc {
  relPath: string;
  wrapper: UmFile;
  doc: MindMapDocument;
  filePointer: PointerNode;
}

export interface UnimapWriteSuppressor {
  recordWrite(file: string, hash: string): void;
}

function clusterKey(docId: string, nodeId: string): string {
  return `${docId}:${nodeId}`;
}

function splitClusterKey(key: string): { docId: string; nodeId: string } | null {
  const sep = key.lastIndexOf(':');
  if (sep <= 0) return null;
  return {
    docId: key.slice(0, sep),
    nodeId: key.slice(sep + 1),
  };
}

function umRefBindingId(
  srcDocId: string,
  srcNodeId: string,
  dstDocId: string,
  dstNodeId: string
): string {
  return `umref:${srcDocId}:${srcNodeId}::${dstDocId}:${dstNodeId}`;
}

function umNodeAlias(docId: string, nodeId: string): string {
  return `unidit://um/${docId}#${nodeId}`;
}

const PAYLOAD_DATA_KEYS = [
  'note',
  'hyperlink',
  'image',
  'imageWidth',
  'imageAspectRatio',
  'icon',
  'priority',
  'progress',
  'tags',
  'code',
  'table',
] as const;

/** 与 src/services/vault.ts payloadSignature 保持一致 */
export function computeUnimapNodePayloadSignature(node: MindMapNode): string {
  const data = node.data ?? {};
  return JSON.stringify([
    node.text,
    data.note,
    data.hyperlink,
    data.image,
    data.imageWidth,
    data.imageAspectRatio,
    data.icon,
    data.priority,
    data.progress,
    data.tags,
    data.code,
    data.table,
    node.style,
  ]);
}

/** 与 src/services/vault.ts copyPayload 保持 100% 语义一致（保留目标节点本地 children / summary / position） */
export function copyUnimapNodePayload(source: MindMapNode, target: MindMapNode): boolean {
  let changed = false;
  if (source.text !== target.text) {
    target.text = source.text;
    changed = true;
  }
  const sourceData = (source.data ?? {}) as Record<string, unknown>;
  const targetData = (target.data ?? {}) as Record<string, unknown>;
  for (const key of PAYLOAD_DATA_KEYS) {
    if (JSON.stringify(sourceData[key]) !== JSON.stringify(targetData[key])) {
      if (sourceData[key] === undefined) {
        delete targetData[key];
      } else {
        targetData[key] = JSON.parse(JSON.stringify(sourceData[key]));
      }
      changed = true;
    }
  }
  if (target.data === undefined && Object.keys(targetData).length > 0) {
    target.data = targetData as MindMapNode['data'];
  }
  if (source.style && JSON.stringify(source.style) !== JSON.stringify(target.style)) {
    target.style = JSON.parse(JSON.stringify(source.style));
    changed = true;
  }
  return changed;
}

/** 与 src/services/clusters.ts computeClusterGroups 保持 100% 语义一致 */
export function computeUnimapClusterGroups(docs: MindMapDocument[], shared = new Set<string>()): Map<string, string[]> {
  const parent = new Map<string, string>();

  const ensure = (key: string): void => {
    if (!parent.has(key)) parent.set(key, key);
  };
  const find = (key: string): string => {
    let root = key;
    while (parent.get(root) !== root) {
      root = parent.get(root)!;
    }
    let cursor = key;
    while (parent.get(cursor) !== root) {
      const next = parent.get(cursor)!;
      parent.set(cursor, root);
      cursor = next;
    }
    return root;
  };
  const union = (a: string, b: string): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (ra < rb) parent.set(rb, ra);
    else parent.set(ra, rb);
  };

  for (const doc of docs) {
    const walk = (node: MindMapNode): void => {
      const key = clusterKey(doc.id, node.id);
      ensure(key);
      const ref = node.data?.ref;
      if (ref?.docId && ref?.nodeId && !shared.has(key) && !shared.has(clusterKey(ref.docId,ref.nodeId))) {
        const refKey = clusterKey(ref.docId, ref.nodeId);
        ensure(refKey);
        union(key, refKey);
      }
      for (const child of node.children ?? []) {
        walk(child);
      }
    };
    walk(doc.root);
  }

  const groups = new Map<string, string[]>();
  for (const key of parent.keys()) {
    const root = find(key);
    const list = groups.get(root);
    if (list) list.push(key);
    else groups.set(root, [key]);
  }
  return groups;
}

function nodeAtDocMap(docById: Map<string, LoadedUnimapDoc>, key: string): MindMapNode | null {
  const parts = splitClusterKey(key);
  if (!parts) return null;
  const loaded = docById.get(parts.docId);
  return loaded ? findMindMapNode(loaded.doc, parts.nodeId) : null;
}

/** 与 src/services/vault.ts pickAuthoritative 保持 100% 语义一致 */
export function pickAuthoritativeMember(
  members: string[],
  authorDocId: string,
  docById: Map<string, LoadedUnimapDoc>,
  authorNodeId?: string
): string | null {
  if (authorNodeId) {
    const explicitKey = clusterKey(authorDocId, authorNodeId);
    if (members.includes(explicitKey)) return explicitKey;
  }
  const inAuthor = members.filter((m) => m.startsWith(`${authorDocId}:`));
  if (inAuthor.length === 0) return null;
  if (inAuthor.length === 1) return inAuthor[0];

  const nodes = inAuthor.map((k) => nodeAtDocMap(docById, k));
  const sigs = nodes.map((n) => (n ? computeUnimapNodePayloadSignature(n) : ''));
  for (let i = 0; i < nodes.length; i += 1) {
    if (!nodes[i]) continue;
    const sameAsMe = sigs.filter((sig, j) => j !== i && sig === sigs[i]).length;
    if (sameAsMe === 0 && new Set(sigs).size > 1) return inAuthor[i];
  }
  const nonRefIndex = nodes.findIndex((n) => n && !n.data?.ref);
  return nonRefIndex >= 0 ? inAuthor[nonRefIndex] : inAuthor[0];
}

export class UnimapClusterCoordinator {
  private readonly propagatingFiles = new Set<string>();

  constructor(
    private readonly kernels: EngineKernels,
    private readonly store: UniditStore,
    private readonly options: {
      suppressor?: UnimapWriteSuppressor;
      emitEvent?: (ev: UniditEvent) => void;
    } = {}
  ) {}

  public isPropagating(relPath: string): boolean {
    try {
      return this.propagatingFiles.has(normalizeRelPath(relPath));
    } catch {
      return false;
    }
  }

  private ensureFilePointer(relPath: string, content: string): PointerNode {
    const uri = toVaultUri(relPath);
    const hash = computeSha256(content);
    const existing = this.kernels.pointer.resolve(uri);
    if (existing) {
      if (existing.contentHash !== hash) {
        return this.kernels.pointer.updateNode(existing.id, {
          contentHash: hash,
          props: { relPath, name: relPath.split('/').pop() ?? relPath },
        });
      }
      return existing;
    }
    return this.kernels.pointer.createAtom({
      kind: 'vault.file',
      label: relPath.split('/').pop() ?? relPath,
      alias: uri,
      contentHash: hash,
      props: { relPath, name: relPath.split('/').pop() ?? relPath },
    });
  }

  private ensureUmNodePointer(
    docId: string,
    nodeId: string,
    node: MindMapNode | null,
    relPath: string | undefined,
    docName: string | undefined
  ): PointerNode {
    const alias = umNodeAlias(docId, nodeId);
    const existing = this.kernels.pointer.resolve(alias);
    const canonicalHash = node
      ? canonicalizeUnimap({
          id: docId,
          name: docName ?? docId,
          layout: 'mind',
          theme: 'fresh',
          createdAt: 0,
          updatedAt: 0,
          version: '1.0.0',
          root: node,
        }).canonicalHash
      : null;

    const props: Record<string, unknown> = {
      docId,
      nodeId,
      ...(docName ? { docName } : {}),
      ...(relPath ? { relPath } : {}),
      ...(node ? { text: node.text, node } : {}),
    };

    if (existing) {
      return this.kernels.pointer.updateNode(existing.id, {
        kind: 'unimap.node',
        label: node?.text ?? `${docId}:${nodeId}`,
        canonicalHash,
        props,
      });
    }
    return this.kernels.pointer.createAtom({
      kind: 'unimap.node',
      label: node?.text ?? `${docId}:${nodeId}`,
      alias,
      canonicalHash,
      props,
    });
  }

  /** 通过 VaultKernel 加载全部有效 MindMapDocument（.um / .olook） */
  public loadAllUnimapDocs(): LoadedUnimapDoc[] {
    const entries = this.kernels.vault.listTree();
    const docs: LoadedUnimapDoc[] = [];

    for (const entry of entries) {
      if (entry.type !== 'file') continue;
      if (!/\.(um|olook)$/i.test(entry.name)) continue;
      try {
        const raw = this.kernels.vault.readText(entry.relPath);
        const wrapper = parseUmFile(raw, entry.relPath);
        if (!isMindMapDocument(wrapper.document)) continue;
        const filePointer = this.ensureFilePointer(entry.relPath, raw);
        docs.push({
          relPath: entry.relPath,
          wrapper,
          doc: wrapper.document,
          filePointer,
        });
      } catch {
        // 忽略损坏或非 MindMap 的导图文件
      }
    }
    return docs;
  }

  /**
   * 扫描全部 .um 文档并将 `data.ref` 边镜像到 `unidit_bindings`：
   * - 新边默认使用 `policy = 'two-way-lens'`, `anchor_mode = 'semantic'`, `dst_syntax = '.um'`；
   * - 已存在的绑定严格保留用户修改的 `policy` 与 `pinned`/`detached` 状态！
   */
  private sharedKeys() {
    const {db,vault} = this.kernels;
    if (!db.sqlQuery("SELECT 1 FROM sqlite_master WHERE type='table' AND name='unimap_shared_uses'").length) {
      return new Set<string>();
    }
    return new Set(db.sqlQuery<{doc_id:string;node_id:string}>(
      'SELECT doc_id,node_id FROM unimap_shared_uses WHERE workspace=?',[vault.vaultRoot],
    ).map(row=>clusterKey(row.doc_id,row.node_id)));
  }

  public indexUnimapRefs(loadedDocs?: LoadedUnimapDoc[]): {
    docs: LoadedUnimapDoc[];
    docById: Map<string, LoadedUnimapDoc>;
    bindingsByEdgeKey: Map<string, UniditBindingRecord>;
  } {
    const docs = loadedDocs ?? this.loadAllUnimapDocs();
    const docById = new Map<string, LoadedUnimapDoc>();
    for (const item of docs) {
      docById.set(item.doc.id, item);
    }

    const bindingsByEdgeKey = new Map<string, UniditBindingRecord>();
    const shared = this.sharedKeys();

    for (const dstLoaded of docs) {
      const walk = (node: MindMapNode): void => {
        const ref = node.data?.ref;
        if (ref?.docId && ref?.nodeId && !shared.has(clusterKey(dstLoaded.doc.id,node.id)) &&
            !shared.has(clusterKey(ref.docId,ref.nodeId))) {
          const srcLoaded = docById.get(ref.docId);
          const srcNode = srcLoaded ? findMindMapNode(srcLoaded.doc, ref.nodeId) : null;
          const srcPtr = this.ensureUmNodePointer(
            ref.docId,
            ref.nodeId,
            srcNode,
            srcLoaded?.relPath,
            srcLoaded?.doc.name ?? ref.docName
          );
          const srcHash =
            srcPtr.canonicalHash ??
            computeSha256(stableCanonicalJson({ docId: ref.docId, nodeId: ref.nodeId }));
          const dstHash = canonicalizeUnimap({
            id: dstLoaded.doc.id,
            name: dstLoaded.doc.name,
            layout: 'mind',
            theme: 'fresh',
            createdAt: 0,
            updatedAt: 0,
            version: '1.0.0',
            root: node,
          }).canonicalHash;

          const bindingId = umRefBindingId(ref.docId, ref.nodeId, dstLoaded.doc.id, node.id);
          const existing = this.store.getBinding(bindingId);
          const edgeKey = `${clusterKey(ref.docId, ref.nodeId)}->${clusterKey(dstLoaded.doc.id, node.id)}`;

          if (existing) {
            bindingsByEdgeKey.set(edgeKey, existing);
          } else {
            const { binding } = this.store.createOrUpdateBindingWithSnapshot({
              id: bindingId,
              srcPointerId: srcPtr.id,
              srcKind: 'unimap.node',
              dstFilePointerId: dstLoaded.filePointer.id,
              dstRelPath: dstLoaded.relPath,
              dstSyntax: '.um',
              anchorMode: 'semantic',
              anchorSpec: {
                kind: 'unimap_node',
                path: dstLoaded.relPath,
                docId: dstLoaded.doc.id,
                nodeId: node.id,
              },
              projection: 'unimap.node',
              projectionParams: {
                srcDocId: ref.docId,
                srcNodeId: ref.nodeId,
                dstDocId: dstLoaded.doc.id,
                dstNodeId: node.id,
              },
              policy: 'two-way-lens',
              status: 'clean',
              srcCanonicalHash: srcHash,
              dstCanonicalHash: dstHash,
              canonicalJson: stableCanonicalJson({ docId: ref.docId, nodeId: ref.nodeId, text: srcNode?.text ?? node.text }),
              renderedText: node.text,
            });
            bindingsByEdgeKey.set(edgeKey, binding);
          }
        }
        for (const child of node.children ?? []) {
          walk(child);
        }
      };
      walk(dstLoaded.doc.root);
    }

    return { docs, docById, bindingsByEdgeKey };
  }

  public listUnimapClusters(): UniditClusterGroup[] {
    const { docs, docById, bindingsByEdgeKey } = this.indexUnimapRefs();
    const groups = computeUnimapClusterGroups(docs.map((d) => d.doc),this.sharedKeys());

    const result: UniditClusterGroup[] = [];
    const sortedRoots = Array.from(groups.keys()).sort();

    for (const rootKey of sortedRoots) {
      const memberKeys = groups.get(rootKey)!;
      if (memberKeys.length < 2) continue;
      const sortedMemberKeys = memberKeys.slice().sort();

      const members: UniditClusterMember[] = [];
      for (const key of sortedMemberKeys) {
        const parts = splitClusterKey(key);
        if (!parts) continue;
        const loaded = docById.get(parts.docId);
        const node = loaded ? findMindMapNode(loaded.doc, parts.nodeId) : null;
        const ref = node?.data?.ref;
        const refBinding = ref?.docId && ref?.nodeId
          ? bindingsByEdgeKey.get(
              `${clusterKey(ref.docId, ref.nodeId)}->${key}`
            )
          : undefined;
        members.push({
          key,
          docId: parts.docId,
          nodeId: parts.nodeId,
          relPath: loaded?.relPath ?? '',
          docName: loaded?.doc.name ?? '',
          text: node?.text ?? '',
          isRef: Boolean(ref?.docId && ref?.nodeId),
          ...(ref ? { ref } : {}),
          ...(refBinding
            ? {
                bindingId: refBinding.id,
                policy: refBinding.policy,
                status: refBinding.status,
              }
            : {}),
        });
      }

      result.push({
        rootKey,
        size: members.length,
        members,
      });
    }

    return result;
  }

  private resolveEdgePolicy(
    authorKey: string,
    memberKey: string,
    authorNode: MindMapNode,
    memberNode: MindMapNode,
    bindingsByEdgeKey: Map<string, UniditBindingRecord>
  ): {
    binding?: UniditBindingRecord;
    policy: UniditBindingPolicy;
    status: UniditBindingStatus;
    direction: 'src_to_dst' | 'dst_to_src' | 'peer';
  } {
    const forward = bindingsByEdgeKey.get(`${authorKey}->${memberKey}`);
    if (forward) {
      return {
        binding: forward,
        policy: forward.policy,
        status: forward.status,
        direction: 'src_to_dst',
      };
    }
    const reverse = bindingsByEdgeKey.get(`${memberKey}->${authorKey}`);
    if (reverse) {
      return {
        binding: reverse,
        policy: reverse.policy,
        status: reverse.status,
        direction: 'dst_to_src',
      };
    }
    // 链式间接连通分量：检查成员自身的直接 ref 绑定与作者自身的直接 ref 绑定
    const mRef = memberNode.data?.ref;
    if (mRef?.docId && mRef?.nodeId) {
      const mBind = bindingsByEdgeKey.get(
        `${clusterKey(mRef.docId, mRef.nodeId)}->${memberKey}`
      );
      if (mBind) {
        return {
          binding: mBind,
          policy: mBind.policy,
          status: mBind.status,
          direction: 'src_to_dst',
        };
      }
    }
    const aRef = authorNode.data?.ref;
    if (aRef?.docId && aRef?.nodeId) {
      const aBind = bindingsByEdgeKey.get(
        `${clusterKey(aRef.docId, aRef.nodeId)}->${authorKey}`
      );
      if (aBind) {
        return {
          binding: aBind,
          policy: aBind.policy,
          status: aBind.status,
          direction: 'dst_to_src',
        };
      }
    }
    return { policy: 'two-way-lens', status: 'clean', direction: 'peer' };
  }

  /**
   * 服务端 Unimap cluster 负载传播：
   * - 权威节点选择与负载复制与 `src/services/vault.ts` 一致；
   * - 严格遵守每条绑定的 `policy`（`pinned` / `detached` 跳过、`one-way-manual` 标 `stale` 不覆写、`one-way-auto` 仅正向覆写、`two-way-lens` 双向自动同步）；
   * - 更新落盘走 `VaultKernel.writeTextAtomic` + `serializeUmFile`，受 `propagatingFiles` 防递归保护。
   */
  public propagateUnimapUpdate(
    input: UniditPropagateUnimapInput = {}
  ): UniditPropagateUnimapResult {
    const dryRun = input.dryRun === true;
    let targetRelPath = input.file ? normalizeRelPath(input.file) : undefined;
    if (targetRelPath && this.propagatingFiles.has(targetRelPath)) {
      return {
        authorDocId: input.docId ?? '',
        authorFile: targetRelPath,
        dryRun,
        clustersEvaluated: 0,
        updatedFiles: [],
        updatedNodeCount: 0,
        staleBindings: [],
        skippedPinnedCount: 0,
        skippedDetachedCount: 0,
        docNameSyncedFiles: [],
      };
    }

    const { docs, docById, bindingsByEdgeKey } = this.indexUnimapRefs();

    let authorLoaded: LoadedUnimapDoc | undefined;
    if (input.docId) {
      authorLoaded = docById.get(input.docId);
    }
    if (!authorLoaded && targetRelPath) {
      authorLoaded = docs.find((d) => d.relPath === targetRelPath);
    }
    if (!authorLoaded) {
      throw new Error(
        `propagateUnimap: 未找到源导图 (${input.file ?? input.docId ?? '<empty>'})`
      );
    }

    const authorDocId = authorLoaded.doc.id;
    targetRelPath = authorLoaded.relPath;
    const shared = this.sharedKeys();
    const groups = computeUnimapClusterGroups(docs.map((d) => d.doc),shared);

    const dirtyDocIds = new Set<string>();
    const docNameSyncedDocIds = new Set<string>();
    const staleBindings: string[] = [];
    const syncedBindingIds = new Set<string>();
    let clustersEvaluated = 0;
    let updatedNodeCount = 0;
    let skippedPinnedCount = 0;
    let skippedDetachedCount = 0;

    for (const members of groups.values()) {
      if (members.length < 2) continue;
      const authorKey = pickAuthoritativeMember(
        members,
        authorDocId,
        docById,
        input.authorNodeId
      );
      if (!authorKey) continue;
      const authorNode = nodeAtDocMap(docById, authorKey);
      if (!authorNode) continue;

      clustersEvaluated += 1;

      for (const memberKey of members) {
        if (memberKey === authorKey) continue;
        const targetNode = nodeAtDocMap(docById, memberKey);
        if (!targetNode) continue;
        const memberParts = splitClusterKey(memberKey);
        if (!memberParts) continue;

        const edgeInfo = this.resolveEdgePolicy(
          authorKey,
          memberKey,
          authorNode,
          targetNode,
          bindingsByEdgeKey
        );

        if (edgeInfo.status === 'detached') {
          skippedDetachedCount += 1;
          continue;
        }
        if (edgeInfo.policy === 'pinned' || edgeInfo.status === 'pinned') {
          skippedPinnedCount += 1;
          continue;
        }

        const payloadDiffers =
          computeUnimapNodePayloadSignature(authorNode) !==
          computeUnimapNodePayloadSignature(targetNode);
        if (!payloadDiffers) {
          continue;
        }

        // one-way-manual 或 one-way-auto 反向写回：标记 stale 但不覆盖目标节点
        const blocksAutoWrite =
          edgeInfo.policy === 'one-way-manual' ||
          (edgeInfo.policy === 'one-way-auto' && edgeInfo.direction === 'dst_to_src');

        if (blocksAutoWrite) {
          if (edgeInfo.binding) {
            staleBindings.push(edgeInfo.binding.id);
            if (!dryRun) {
              const updated = this.store.updateBindingState(edgeInfo.binding.id, {
                status: 'stale',
              });
              this.options.emitEvent?.({
                type: 'unidit.binding.stale',
                bindingId: updated.id,
                srcPointerId: updated.srcPointerId,
                dstFilePointerId: updated.dstFilePointerId,
                dstRelPath: updated.dstRelPath,
                status: updated.status,
                canonicalHash: updated.srcCanonicalHash,
                ts: Date.now(),
              });
            }
          }
          continue;
        }

        if (copyUnimapNodePayload(authorNode, targetNode)) {
          updatedNodeCount += 1;
          dirtyDocIds.add(memberParts.docId);
          if (edgeInfo.binding) {
            syncedBindingIds.add(edgeInfo.binding.id);
          }
        }
      }
    }

    // 同步 docName（匹配 src/services/vault.ts lines 174-186，跳过 pinned / detached）
    for (const loaded of docs) {
      let nameChanged = false;
      const walkName = (node: MindMapNode): void => {
        const ref = node.data?.ref;
        if (ref && ref.docId === authorDocId && ref.docName !== authorLoaded!.doc.name &&
            !shared.has(clusterKey(loaded.doc.id,node.id)) && !shared.has(clusterKey(ref.docId,ref.nodeId))) {
          const edgeKey = `${clusterKey(ref.docId, ref.nodeId)}->${clusterKey(loaded.doc.id, node.id)}`;
          const b = bindingsByEdgeKey.get(edgeKey);
          if (!b || (b.policy !== 'pinned' && b.status !== 'pinned' && b.status !== 'detached')) {
            ref.docName = authorLoaded!.doc.name;
            nameChanged = true;
          }
        }
        for (const child of node.children ?? []) {
          walkName(child);
        }
      };
      walkName(loaded.doc.root);
      if (nameChanged) {
        dirtyDocIds.add(loaded.doc.id);
        docNameSyncedDocIds.add(loaded.doc.id);
      }
    }

    const updatedFiles: string[] = [];
    const docNameSyncedFiles: string[] = [];

    for (const docId of docNameSyncedDocIds) {
      const targetLoaded = docById.get(docId);
      if (targetLoaded) docNameSyncedFiles.push(targetLoaded.relPath);
    }

    for (const docId of dirtyDocIds) {
      const targetLoaded = docById.get(docId);
      if (!targetLoaded) continue;
      updatedFiles.push(targetLoaded.relPath);

      if (dryRun) continue;

      targetLoaded.doc.updatedAt = Date.now();
      const app: 'Unimap' | 'OneLook' =
        targetLoaded.wrapper.app === 'OneLook' ||
        targetLoaded.relPath.toLowerCase().endsWith('.olook')
          ? 'OneLook'
          : 'Unimap';
      const serialized = serializeUmFile(targetLoaded.doc, {
        app,
        version: targetLoaded.wrapper.version,
        modified: targetLoaded.doc.updatedAt,
      });

      this.propagatingFiles.add(targetLoaded.relPath);
      try {
        const writeRes = this.kernels.vault.writeTextAtomic(
          targetLoaded.relPath,
          serialized
        );
        this.options.suppressor?.recordWrite(writeRes.relPath, writeRes.contentHash);
      } finally {
        this.propagatingFiles.delete(targetLoaded.relPath);
      }
    }

    if (!dryRun) {
      // 刷新全部受影响绑定水位线与快照
      for (const bindingId of syncedBindingIds) {
        const binding = this.store.getBinding(bindingId);
        if (!binding) continue;
        const srcDocId =
          typeof binding.projectionParams.srcDocId === 'string'
            ? binding.projectionParams.srcDocId
            : '';
        const srcNodeId =
          typeof binding.projectionParams.srcNodeId === 'string'
            ? binding.projectionParams.srcNodeId
            : '';
        const dstDocId =
          typeof binding.projectionParams.dstDocId === 'string'
            ? binding.projectionParams.dstDocId
            : '';
        const dstNodeId =
          typeof binding.projectionParams.dstNodeId === 'string'
            ? binding.projectionParams.dstNodeId
            : '';

        const srcLoaded = docById.get(srcDocId);
        const dstLoaded = docById.get(dstDocId);
        const srcNode = srcLoaded ? findMindMapNode(srcLoaded.doc, srcNodeId) : null;
        const dstNode = dstLoaded ? findMindMapNode(dstLoaded.doc, dstNodeId) : null;
        if (!srcNode || !dstNode) continue;

        const nextSrcHash = canonicalizeUnimap({
          id: srcDocId,
          name: srcLoaded!.doc.name,
          layout: 'mind',
          theme: 'fresh',
          createdAt: 0,
          updatedAt: 0,
          version: '1.0.0',
          root: srcNode,
        }).canonicalHash;
        const nextDstHash = canonicalizeUnimap({
          id: dstDocId,
          name: dstLoaded!.doc.name,
          layout: 'mind',
          theme: 'fresh',
          createdAt: 0,
          updatedAt: 0,
          version: '1.0.0',
          root: dstNode,
        }).canonicalHash;

        const snap = this.store.recordSnapshot({
          bindingId: binding.id,
          canonicalHash: nextSrcHash,
          canonicalJson: stableCanonicalJson({ docId: srcDocId, nodeId: srcNodeId, text: srcNode.text }),
          renderedText: dstNode.text,
        });
        const updated = this.store.updateBindingState(binding.id, {
          status: 'clean',
          srcCanonicalHash: nextSrcHash,
          dstCanonicalHash: nextDstHash,
          snapshotId: snap.id,
        });
        this.options.emitEvent?.({
          type: 'unidit.binding.synced',
          bindingId: updated.id,
          srcPointerId: updated.srcPointerId,
          dstFilePointerId: updated.dstFilePointerId,
          dstRelPath: updated.dstRelPath,
          status: updated.status,
          canonicalHash: updated.srcCanonicalHash,
          ts: Date.now(),
        });
      }
    }

    return {
      authorDocId,
      authorFile: targetRelPath,
      dryRun,
      clustersEvaluated,
      updatedFiles: updatedFiles.sort(),
      updatedNodeCount,
      staleBindings: staleBindings.sort(),
      skippedPinnedCount,
      skippedDetachedCount,
      docNameSyncedFiles: docNameSyncedFiles.sort(),
    };
  }
}
