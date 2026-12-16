/**
 * UniMaterials Store — 基于 DbKernel + PointerKernel 的复合原料库存储与图谱检索
 *
 * 严格遵循 DESCRIPTION.md 副作用边界：零裸 node:fs、零裸 fetch。
 */
import {
  CONTAINS_REL,
  sha256Hex,
  type EngineKernels,
  type PointerNode,
} from '../kernels/index.js';
import type { QuoteSubengine } from '../quote/index.js';
import {
  MATERIAL_ANNOTATES_REL,
  MATERIAL_ANNOTATION_KIND,
  MATERIAL_ASSET_TYPES,
  MATERIAL_ATTACHMENT_KIND,
  MATERIAL_BACKED_BY_REL,
  MATERIAL_BRIDGES_QUOTE_REL,
  MATERIAL_COLLECTION_KIND,
  MATERIAL_HAS_TAG_REL,
  MATERIAL_ITEM_KIND,
  MATERIAL_MIRRORS_EXCERPT_REL,
  MATERIAL_SMART_COLLECTION_KIND,
  MATERIAL_SUBTAG_OF_REL,
  MATERIAL_TAG_KIND,
  MATERIAL_TRIAGE_STATUSES,
  type MaterialAnnotateInput,
  type MaterialAnnotationLocator,
  type MaterialAnnotationRecord,
  type MaterialAssetType,
  type MaterialAttachInput,
  type MaterialAttachmentRecord,
  type MaterialAttachmentRole,
  type MaterialCollectionCreateInput,
  type MaterialCollectionRecord,
  type MaterialCollectionTreeNode,
  type MaterialCollectionUpdateInput,
  type MaterialCreator,
  type MaterialFilterAst,
  type MaterialItemDetail,
  type MaterialItemRecord,
  type MaterialListAnnotationsInput,
  type MaterialListInput,
  type MaterialSearchInput,
  type MaterialSmartCollectionCreateInput,
  type MaterialSmartCollectionRecord,
  type MaterialStorageAdapter,
  type MaterialTagCreateInput,
  type MaterialTagRecord,
  type MaterialTagTreeNode,
  type MaterialTagUpdateInput,
  type MaterialTriageStatus,
  type MaterialUpdateMetaInput,
} from './types.js';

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

export function itemAlias(id: string): string {
  return `material://item/${id}`;
}

export function attachmentAlias(id: string): string {
  return `material://attachment/${id}`;
}

export function annotationAlias(id: string): string {
  return `material://annotation/${id}`;
}

export function tagAlias(slug: string): string {
  return `material://tag/${slug}`;
}

export function collectionAlias(id: string): string {
  return `material://collection/${id}`;
}

export function smartCollectionAlias(id: string): string {
  return `material://smart/${id}`;
}

export function materialFileAlias(relPath: string): string {
  const clean = relPath
    .replace(/^materials:\/\/(?:file\/)?/i, '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  return `materials://file/${clean}`;
}

export function normalizeTagSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned) {
    throw new Error(`无效的标签标识: "${raw}"`);
  }
  return cleaned;
}

export function normalizeCreators(
  creators?: Array<MaterialCreator | string>
): MaterialCreator[] {
  if (!Array.isArray(creators)) return [];
  const out: MaterialCreator[] = [];
  for (const c of creators) {
    if (typeof c === 'string') {
      const name = c.replace(/\s+/g, ' ').trim();
      if (name) out.push({ name });
    } else if (c && typeof c === 'object' && typeof c.name === 'string') {
      const name = c.name.replace(/\s+/g, ' ').trim();
      if (name) {
        const entry: MaterialCreator = { name };
        if (typeof c.role === 'string' && c.role.trim()) entry.role = c.role.trim();
        if (typeof c.affiliation === 'string' && c.affiliation.trim()) {
          entry.affiliation = c.affiliation.trim();
        }
        if (typeof c.orcid === 'string' && c.orcid.trim()) entry.orcid = c.orcid.trim();
        out.push(entry);
      }
    }
  }
  return out;
}

export function assertValidAssetType(assetType: unknown): MaterialAssetType {
  if (
    typeof assetType === 'string' &&
    (MATERIAL_ASSET_TYPES as readonly string[]).includes(assetType)
  ) {
    return assetType as MaterialAssetType;
  }
  throw new Error(
    `无效的 assetType "${String(assetType)}"，支持: ${MATERIAL_ASSET_TYPES.join(' | ')}`
  );
}

export function assertValidTriageStatus(status: unknown): MaterialTriageStatus {
  if (
    typeof status === 'string' &&
    (MATERIAL_TRIAGE_STATUSES as readonly string[]).includes(status)
  ) {
    return status as MaterialTriageStatus;
  }
  throw new Error(
    `无效的 triageStatus "${String(status)}"，支持: ${MATERIAL_TRIAGE_STATUSES.join(' | ')}`
  );
}

export function computeMaterialCanonicalHash(input: {
  assetType: MaterialAssetType;
  title: string;
  creators?: MaterialCreator[];
  year?: number;
  doi?: string;
  arxivId?: string;
  sourceUrl?: string;
  vaultRelPath?: string;
  textContent?: string;
  contentHash?: string | null;
  canonicalSeed?: string;
}): string {
  if (input.doi) {
    return sha256Hex(`paper:doi:${input.doi.trim().toLowerCase()}`);
  }
  if (input.arxivId) {
    const clean = input.arxivId.trim().replace(/v\d+$/i, '').toLowerCase();
    return sha256Hex(`paper:arxiv:${clean}`);
  }
  if (input.assetType === 'paper') {
    const normTitle = input.title.toLowerCase().replace(/\s+/g, ' ').trim();
    const firstAuthor = (input.creators?.[0]?.name ?? '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
    const yearStr = input.year !== undefined ? String(input.year) : '';
    return sha256Hex(`paper:meta:${normTitle}|${firstAuthor}|${yearStr}`);
  }
  if (input.canonicalSeed) {
    return sha256Hex(input.canonicalSeed);
  }
  if (input.contentHash) {
    return input.contentHash;
  }
  if (input.sourceUrl) {
    const normUrl = input.sourceUrl.trim().replace(/#.*$/, '').replace(/\/+$/, '');
    return sha256Hex(`url:${normUrl}`);
  }
  return sha256Hex(`${input.assetType}:${input.title.trim().toLowerCase()}`);
}

function mapRawNode(row: RawNodeRow): PointerNode {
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

export interface UpsertMaterialItemParams {
  existingId?: string;
  assetType: MaterialAssetType;
  title: string;
  triageStatus?: MaterialTriageStatus;
  rating?: number;
  creators?: Array<MaterialCreator | string>;
  year?: number;
  venue?: string;
  doi?: string;
  arxivId?: string;
  sourceUrl?: string;
  vaultRelPath?: string;
  materialsRelPath?: string;
  vaultPointerId?: string;
  mimeType?: string;
  byteSize?: number;
  contentHash?: string | null;
  canonicalHash?: string | null;
  customFields?: Record<string, unknown>;
  quotePaperId?: string;
}

export class MaterialsStore {
  constructor(
    public readonly kernels: EngineKernels,
    public readonly quote?: QuoteSubengine,
    public readonly materialStorage?: MaterialStorageAdapter
  ) {}

  // ---------- 内部节点与关系映射 ----------

  private listNodesByKind(kind: string): PointerNode[] {
    const rows = this.kernels.db.sqlQuery<RawNodeRow>(
      `SELECT id, kind, label, props_json, content_hash, canonical_hash, created_at, updated_at
       FROM nodes
       WHERE kind = ?
       ORDER BY created_at DESC`,
      [kind]
    );
    return rows.map(mapRawNode);
  }

  public resolveItemNode(idOrAlias: string): PointerNode | null {
    const direct = this.kernels.pointer.resolve(idOrAlias);
    if (direct && direct.kind === MATERIAL_ITEM_KIND) return direct;
    if (direct && direct.kind === 'quote.paper') {
      const bridged = this.findItemByQuotePaperId(direct.id);
      if (bridged) return bridged;
    }
    if (/^materials:\/\//i.test(idOrAlias)) {
      const viaMatFile = this.kernels.pointer.resolve(materialFileAlias(idOrAlias));
      if (viaMatFile && viaMatFile.kind === MATERIAL_ITEM_KIND) return viaMatFile;
    }
    const viaItemAlias = this.kernels.pointer.resolve(itemAlias(idOrAlias));
    if (viaItemAlias && viaItemAlias.kind === MATERIAL_ITEM_KIND) return viaItemAlias;
    return null;
  }

  public findItemByQuotePaperId(quotePaperId: string): PointerNode | null {
    const edges = this.kernels.db.sqlQuery<{ src_id: string }>(
      'SELECT src_id FROM edges WHERE dst_id = ? AND rel_type = ? LIMIT 1',
      [quotePaperId, MATERIAL_BRIDGES_QUOTE_REL]
    );
    if (edges.length > 0) {
      const node = this.kernels.pointer.getNode(edges[0]!.src_id);
      if (node && node.kind === MATERIAL_ITEM_KIND) return node;
    }
    const items = this.listNodesByKind(MATERIAL_ITEM_KIND);
    return items.find((n) => n.props.quotePaperId === quotePaperId) ?? null;
  }

  public findItemByContentHash(contentHash: string): PointerNode | null {
    if (!contentHash) return null;
    const rows = this.kernels.db.sqlQuery<RawNodeRow>(
      `SELECT id, kind, label, props_json, content_hash, canonical_hash, created_at, updated_at
       FROM nodes
       WHERE kind = ? AND content_hash = ?
       ORDER BY created_at ASC
       LIMIT 1`,
      [MATERIAL_ITEM_KIND, contentHash]
    );
    return rows.length > 0 ? mapRawNode(rows[0]!) : null;
  }

  public findItemsByCanonicalHash(canonicalHash: string): PointerNode[] {
    if (!canonicalHash) return [];
    return this.kernels.pointer.findByCanonicalHash(canonicalHash, {
      kind: MATERIAL_ITEM_KIND,
    });
  }

  public findItemByVaultRelPath(vaultRelPath: string): PointerNode | null {
    const clean = vaultRelPath.replace(/^vault:\/\//, '').replace(/\\/g, '/').replace(/^\/+/, '');
    const items = this.listNodesByKind(MATERIAL_ITEM_KIND);
    return items.find((n) => n.props.vaultRelPath === clean) ?? null;
  }

  public findItemByMaterialsRelPath(materialsRelPath: string): PointerNode | null {
    const clean = materialsRelPath
      .replace(/^materials:\/\/(?:file\/)?/i, '')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '');
    const items = this.listNodesByKind(MATERIAL_ITEM_KIND);
    return items.find((n) => n.props.materialsRelPath === clean) ?? null;
  }

  public findItemByDoiOrArxiv(doi?: string, arxivId?: string): PointerNode | null {
    const normDoi = doi?.trim().toLowerCase();
    const normArxiv = arxivId?.trim().replace(/v\d+$/i, '').toLowerCase();
    if (!normDoi && !normArxiv) return null;
    const items = this.listNodesByKind(MATERIAL_ITEM_KIND);
    for (const n of items) {
      const nDoi = typeof n.props.doi === 'string' ? n.props.doi.trim().toLowerCase() : undefined;
      const nArxiv =
        typeof n.props.arxivId === 'string'
          ? n.props.arxivId.trim().replace(/v\d+$/i, '').toLowerCase()
          : undefined;
      if (normDoi && nDoi && normDoi === nDoi) return n;
      if (normArxiv && nArxiv && normArxiv === nArxiv) return n;
    }
    return null;
  }

  public findItemBySourceKey(sourceKey: string): PointerNode | null {
    const items = this.listNodesByKind(MATERIAL_ITEM_KIND);
    return (
      items.find((n) => {
        const cf = n.props.customFields as Record<string, unknown> | undefined;
        return cf?.sourceKey === sourceKey || cf?.zoteroKey === sourceKey;
      }) ?? null
    );
  }

  public findItemByLegacyRef(legacyRef: string): PointerNode | null {
    const items = this.listNodesByKind(MATERIAL_ITEM_KIND);
    return (
      items.find((n) => {
        const cf = n.props.customFields as Record<string, unknown> | undefined;
        return cf?.legacyRef === legacyRef;
      }) ?? null
    );
  }

  // ---------- 实体水合 ----------

  private nodeToTagRecord(node: PointerNode): MaterialTagRecord {
    const p = node.props;
    const parentRows = this.kernels.db.sqlQuery<{ dst_id: string }>(
      'SELECT dst_id FROM edges WHERE src_id = ? AND rel_type = ? LIMIT 1',
      [node.id, MATERIAL_SUBTAG_OF_REL]
    );
    const parentTagId =
      parentRows[0]?.dst_id ??
      (typeof p.parentTagId === 'string' && p.parentTagId ? p.parentTagId : undefined);
    return {
      id: node.id,
      slug: typeof p.slug === 'string' ? p.slug : normalizeTagSlug(node.label),
      name: typeof p.name === 'string' ? p.name : node.label,
      ...(parentTagId ? { parentTagId } : {}),
      aliases: Array.isArray(p.aliases) ? p.aliases.map(String) : [],
      ...(typeof p.color === 'string' && p.color ? { color: p.color } : {}),
      ...(typeof p.group === 'string' && p.group ? { group: p.group } : {}),
      ...(typeof p.description === 'string' && p.description ? { description: p.description } : {}),
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
    };
  }

  private nodeToAttachmentRecord(node: PointerNode, materialIdFallback?: string): MaterialAttachmentRecord {
    const p = node.props;
    const backedRows = this.kernels.db.sqlQuery<{ dst_id: string }>(
      'SELECT dst_id FROM edges WHERE src_id = ? AND rel_type = ? LIMIT 1',
      [node.id, MATERIAL_BACKED_BY_REL]
    );
    return {
      id: node.id,
      materialId:
        typeof p.materialId === 'string' ? p.materialId : materialIdFallback ?? '',
      role: (typeof p.role === 'string' ? p.role : 'primary') as MaterialAttachmentRole,
      label: node.label,
      ...(typeof p.mimeType === 'string' && p.mimeType ? { mimeType: p.mimeType } : {}),
      ...(typeof p.vaultRelPath === 'string' && p.vaultRelPath
        ? { vaultRelPath: p.vaultRelPath }
        : {}),
      ...(typeof p.materialsRelPath === 'string' && p.materialsRelPath
        ? { materialsRelPath: p.materialsRelPath }
        : {}),
      ...(typeof p.sourceUrl === 'string' && p.sourceUrl ? { sourceUrl: p.sourceUrl } : {}),
      ...(typeof p.byteSize === 'number' ? { byteSize: p.byteSize } : {}),
      contentHash: node.contentHash,
      ...(backedRows[0]?.dst_id
        ? { vaultPointerId: backedRows[0].dst_id }
        : typeof p.vaultPointerId === 'string' && p.vaultPointerId
          ? { vaultPointerId: p.vaultPointerId }
          : {}),
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
    };
  }

  private nodeToAnnotationRecord(node: PointerNode, materialIdFallback?: string): MaterialAnnotationRecord {
    const p = node.props;
    const annotatesRows = this.kernels.db.sqlQuery<{ dst_id: string }>(
      'SELECT dst_id FROM edges WHERE src_id = ? AND rel_type = ? LIMIT 1',
      [node.id, MATERIAL_ANNOTATES_REL]
    );
    const locator =
      p.locator && typeof p.locator === 'object' && !Array.isArray(p.locator)
        ? (p.locator as MaterialAnnotationLocator)
        : undefined;
    return {
      id: node.id,
      materialId:
        typeof p.materialId === 'string' ? p.materialId : materialIdFallback ?? '',
      ...(annotatesRows[0]?.dst_id
        ? { targetAttachmentId: annotatesRows[0].dst_id }
        : typeof p.targetAttachmentId === 'string' && p.targetAttachmentId
          ? { targetAttachmentId: p.targetAttachmentId }
          : {}),
      ...(typeof p.quoteText === 'string' ? { quoteText: p.quoteText } : {}),
      ...(typeof p.note === 'string' ? { note: p.note } : {}),
      ...(locator ? { locator } : {}),
      ...(typeof p.color === 'string' && p.color ? { color: p.color } : {}),
      tags: Array.isArray(p.tags) ? p.tags.map(String) : [],
      ...(typeof p.quoteExcerptId === 'string' && p.quoteExcerptId
        ? { quoteExcerptId: p.quoteExcerptId }
        : {}),
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
    };
  }

  private nodeToCollectionRecord(node: PointerNode): MaterialCollectionRecord {
    const p = node.props;
    const itemRows = this.kernels.db.sqlQuery<{ dst_id: string }>(
      `SELECT e.dst_id
       FROM edges e
       JOIN nodes n ON n.id = e.dst_id
       WHERE e.src_id = ? AND e.rel_type = ? AND n.kind = ?
       ORDER BY COALESCE(e.order_index, 0) ASC, e.created_at ASC`,
      [node.id, CONTAINS_REL, MATERIAL_ITEM_KIND]
    );
    return {
      id: node.id,
      name: typeof p.name === 'string' ? p.name : node.label,
      ...(typeof p.description === 'string' ? { description: p.description } : {}),
      ...(typeof p.icon === 'string' ? { icon: p.icon } : {}),
      ...(typeof p.sortOrder === 'number' ? { sortOrder: p.sortOrder } : {}),
      ...(typeof p.parentCollectionId === 'string' && p.parentCollectionId
        ? { parentCollectionId: p.parentCollectionId }
        : {}),
      itemIds: itemRows.map((r) => r.dst_id),
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
    };
  }

  private nodeToSmartCollectionRecord(node: PointerNode): MaterialSmartCollectionRecord {
    const p = node.props;
    return {
      id: node.id,
      pointerId: node.id,
      name: typeof p.name === 'string' ? p.name : node.label,
      ...(typeof p.description === 'string' ? { description: p.description } : {}),
      filterAst:
        p.filterAst && typeof p.filterAst === 'object' && !Array.isArray(p.filterAst)
          ? (p.filterAst as MaterialFilterAst)
          : {},
      mode: (typeof p.mode === 'string' ? p.mode : 'ast') as 'ast' | 'sql' | 'cypher',
      ...(typeof p.compiledQuery === 'string' ? { compiledQuery: p.compiledQuery } : {}),
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
    };
  }

  public hydrateItem(node: PointerNode): MaterialItemRecord {
    const p = node.props;
    const tagRows = this.kernels.db.sqlQuery<RawNodeRow>(
      `SELECT t.id, t.kind, t.label, t.props_json, t.content_hash, t.canonical_hash, t.created_at, t.updated_at
       FROM edges e
       JOIN nodes t ON t.id = e.dst_id
       WHERE e.src_id = ? AND e.rel_type = ? AND t.kind = ?
       ORDER BY t.label ASC`,
      [node.id, MATERIAL_HAS_TAG_REL, MATERIAL_TAG_KIND]
    );
    const tags = tagRows.map((r) => this.nodeToTagRecord(mapRawNode(r)));

    const colRows = this.kernels.db.sqlQuery<{ src_id: string }>(
      `SELECT e.src_id
       FROM edges e
       JOIN nodes c ON c.id = e.src_id
       WHERE e.dst_id = ? AND e.rel_type = ? AND c.kind = ?
       ORDER BY c.created_at ASC`,
      [node.id, CONTAINS_REL, MATERIAL_COLLECTION_KIND]
    );
    const collectionIds = colRows.map((r) => r.src_id);

    const memberRows = this.kernels.db.sqlQuery<RawNodeRow>(
      `SELECT m.id, m.kind, m.label, m.props_json, m.content_hash, m.canonical_hash, m.created_at, m.updated_at
       FROM edges e
       JOIN nodes m ON m.id = e.dst_id
       WHERE e.src_id = ? AND e.rel_type = ?
       ORDER BY COALESCE(e.order_index, 0) ASC, m.created_at ASC`,
      [node.id, CONTAINS_REL]
    );

    const attachments: MaterialAttachmentRecord[] = [];
    const annotations: MaterialAnnotationRecord[] = [];
    const mirroredExcerptIds = new Set<string>();

    for (const r of memberRows) {
      const mNode = mapRawNode(r);
      if (mNode.kind === MATERIAL_ATTACHMENT_KIND) {
        attachments.push(this.nodeToAttachmentRecord(mNode, node.id));
      } else if (mNode.kind === MATERIAL_ANNOTATION_KIND) {
        const ann = this.nodeToAnnotationRecord(mNode, node.id);
        annotations.push(ann);
        if (ann.quoteExcerptId) mirroredExcerptIds.add(ann.quoteExcerptId);
      }
    }

    const quotePaperId =
      typeof p.quotePaperId === 'string' && p.quotePaperId ? p.quotePaperId : undefined;
    if (quotePaperId && this.quote) {
      const detail = this.quote.getPaper(quotePaperId);
      if (detail) {
        for (const ex of detail.excerpts) {
          if (!mirroredExcerptIds.has(ex.id)) {
            const pageNum = ex.page ? Number(ex.page) : undefined;
            annotations.push({
              id: ex.id,
              materialId: node.id,
              quoteText: ex.quoteText,
              note: ex.note,
              locator:
                pageNum !== undefined && Number.isFinite(pageNum)
                  ? { page: pageNum, quoteText: ex.quoteText }
                  : { quoteText: ex.quoteText },
              color: ex.color,
              tags: ex.tags,
              quoteExcerptId: ex.id,
              createdAt: ex.createdAt,
              updatedAt: ex.updatedAt,
            });
          }
        }
      }
    }

    const customFields =
      p.customFields && typeof p.customFields === 'object' && !Array.isArray(p.customFields)
        ? ({ ...(p.customFields as Record<string, unknown>) })
        : {};

    return {
      pointerId: node.id,
      id: node.id,
      assetType: (typeof p.assetType === 'string' ? p.assetType : 'other') as MaterialAssetType,
      title: typeof p.title === 'string' && p.title ? p.title : node.label,
      triageStatus: (typeof p.triageStatus === 'string'
        ? p.triageStatus
        : 'inbox') as MaterialTriageStatus,
      rating: typeof p.rating === 'number' && Number.isFinite(p.rating) ? p.rating : 0,
      creators: normalizeCreators(p.creators as Array<MaterialCreator | string> | undefined),
      ...(typeof p.year === 'number' ? { year: p.year } : {}),
      ...(typeof p.venue === 'string' && p.venue ? { venue: p.venue } : {}),
      ...(typeof p.doi === 'string' && p.doi ? { doi: p.doi } : {}),
      ...(typeof p.arxivId === 'string' && p.arxivId ? { arxivId: p.arxivId } : {}),
      ...(typeof p.sourceUrl === 'string' && p.sourceUrl ? { sourceUrl: p.sourceUrl } : {}),
      ...(typeof p.vaultRelPath === 'string' && p.vaultRelPath
        ? { vaultRelPath: p.vaultRelPath }
        : {}),
      ...(typeof p.materialsRelPath === 'string' && p.materialsRelPath
        ? { materialsRelPath: p.materialsRelPath }
        : {}),
      ...(typeof p.mimeType === 'string' && p.mimeType ? { mimeType: p.mimeType } : {}),
      ...(typeof p.byteSize === 'number' ? { byteSize: p.byteSize } : {}),
      contentHash: node.contentHash,
      canonicalHash: node.canonicalHash,
      customFields,
      tags,
      collectionIds,
      attachments,
      annotations,
      ...(quotePaperId ? { quotePaperId } : {}),
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
    };
  }

  // ---------- Item CRUD ----------

  public upsertItem(params: UpsertMaterialItemParams): { item: MaterialItemRecord; created: boolean } {
    const assetType = assertValidAssetType(params.assetType);
    const triageStatus = params.triageStatus
      ? assertValidTriageStatus(params.triageStatus)
      : 'inbox';
    const creators = normalizeCreators(params.creators);
    const title = params.title.replace(/\s+/g, ' ').trim() || 'Untitled Material';
    const canonicalHash =
      params.canonicalHash ??
      computeMaterialCanonicalHash({
        assetType,
        title,
        creators,
        year: params.year,
        doi: params.doi,
        arxivId: params.arxivId,
        sourceUrl: params.sourceUrl,
        contentHash: params.contentHash,
      });

    return this.kernels.db.transaction(() => {
      if (params.existingId) {
        const existing = this.resolveItemNode(params.existingId);
        if (existing) {
          const prevProps = existing.props;
          const prevCustom =
            prevProps.customFields &&
            typeof prevProps.customFields === 'object' &&
            !Array.isArray(prevProps.customFields)
              ? (prevProps.customFields as Record<string, unknown>)
              : {};
          const mergedCustom = {
            ...prevCustom,
            ...(params.customFields ?? {}),
          };
          const nextProps: Record<string, unknown> = {
            ...prevProps,
            assetType,
            title,
            triageStatus: params.triageStatus ?? prevProps.triageStatus ?? triageStatus,
            rating: params.rating ?? (typeof prevProps.rating === 'number' ? prevProps.rating : 0),
            creators: creators.length > 0 ? creators : (prevProps.creators ?? []),
            year: params.year ?? prevProps.year,
            venue: params.venue ?? prevProps.venue,
            doi: params.doi ?? prevProps.doi,
            arxivId: params.arxivId ?? prevProps.arxivId,
            sourceUrl: params.sourceUrl ?? prevProps.sourceUrl,
            vaultRelPath: params.vaultRelPath ?? prevProps.vaultRelPath,
            materialsRelPath: params.materialsRelPath ?? prevProps.materialsRelPath,
            vaultPointerId: params.vaultPointerId ?? prevProps.vaultPointerId,
            mimeType: params.mimeType ?? prevProps.mimeType,
            byteSize: params.byteSize ?? prevProps.byteSize,
            quotePaperId: params.quotePaperId ?? prevProps.quotePaperId,
            customFields: mergedCustom,
          };
          const updated = this.kernels.pointer.updateNode(existing.id, {
            kind: MATERIAL_ITEM_KIND,
            label: title,
            props: nextProps,
            replaceProps: true,
            contentHash: params.contentHash !== undefined ? params.contentHash : existing.contentHash,
            canonicalHash,
          });
          this.kernels.pointer.bindAlias(updated.id, itemAlias(updated.id));
          if (typeof nextProps.materialsRelPath === 'string' && nextProps.materialsRelPath) {
            this.kernels.pointer.bindAlias(updated.id, materialFileAlias(nextProps.materialsRelPath));
          }
          if (params.quotePaperId) {
            this.ensureEdge(updated.id, params.quotePaperId, MATERIAL_BRIDGES_QUOTE_REL);
          }
          return { item: this.hydrateItem(updated), created: false };
        }
      }

      const props: Record<string, unknown> = {
        assetType,
        title,
        triageStatus,
        rating: typeof params.rating === 'number' ? params.rating : 0,
        creators,
        customFields: params.customFields ?? {},
      };
      if (params.year !== undefined) props.year = params.year;
      if (params.venue !== undefined) props.venue = params.venue;
      if (params.doi !== undefined) props.doi = params.doi;
      if (params.arxivId !== undefined) props.arxivId = params.arxivId;
      if (params.sourceUrl !== undefined) props.sourceUrl = params.sourceUrl;
      if (params.vaultRelPath !== undefined) props.vaultRelPath = params.vaultRelPath;
      if (params.materialsRelPath !== undefined) props.materialsRelPath = params.materialsRelPath;
      if (params.vaultPointerId !== undefined) props.vaultPointerId = params.vaultPointerId;
      if (params.mimeType !== undefined) props.mimeType = params.mimeType;
      if (params.byteSize !== undefined) props.byteSize = params.byteSize;
      if (params.quotePaperId !== undefined) props.quotePaperId = params.quotePaperId;

      const node = this.kernels.pointer.createAtom({
        kind: MATERIAL_ITEM_KIND,
        label: title,
        props,
        contentHash: params.contentHash ?? null,
        canonicalHash,
      });
      this.kernels.pointer.bindAlias(node.id, itemAlias(node.id));
      if (params.materialsRelPath) {
        this.kernels.pointer.bindAlias(node.id, materialFileAlias(params.materialsRelPath));
      }
      if (params.quotePaperId) {
        this.ensureEdge(node.id, params.quotePaperId, MATERIAL_BRIDGES_QUOTE_REL);
      }
      return { item: this.hydrateItem(node), created: true };
    });
  }

  public get(idOrAlias: string): MaterialItemDetail | null {
    const node = this.resolveItemNode(idOrAlias);
    if (!node) return null;
    const item = this.hydrateItem(node);
    const whereUsed = this.kernels.pointer.whereUsed(node.id);
    return { ...item, whereUsed };
  }

  public updateMeta(input: MaterialUpdateMetaInput): MaterialItemRecord {
    const node = this.resolveItemNode(input.id);
    if (!node) {
      throw new Error(`原料条目不存在: ${input.id}`);
    }
    const p = node.props;
    const assetType =
      input.assetType !== undefined
        ? assertValidAssetType(input.assetType)
        : ((p.assetType as MaterialAssetType) ?? 'other');
    const title =
      input.title !== undefined ? input.title.replace(/\s+/g, ' ').trim() : (node.label || String(p.title ?? ''));
    if (!title) {
      throw new Error('原料标题不能为空');
    }
    const triageStatus =
      input.triageStatus !== undefined
        ? assertValidTriageStatus(input.triageStatus)
        : ((p.triageStatus as MaterialTriageStatus) ?? 'inbox');
    const rating =
      input.rating !== undefined
        ? Math.max(0, Math.min(5, Number(input.rating)))
        : (typeof p.rating === 'number' ? p.rating : 0);
    if (!Number.isFinite(rating)) {
      throw new Error('rating 必须为有限数字');
    }
    const creators =
      input.creators !== undefined
        ? normalizeCreators(input.creators)
        : normalizeCreators(p.creators as Array<MaterialCreator | string> | undefined);
    const year =
      input.year === null
        ? undefined
        : input.year !== undefined
          ? input.year
          : (typeof p.year === 'number' ? p.year : undefined);
    const venue =
      input.venue === null
        ? undefined
        : input.venue !== undefined
          ? input.venue
          : (typeof p.venue === 'string' ? p.venue : undefined);
    const doi =
      input.doi === null
        ? undefined
        : input.doi !== undefined
          ? input.doi
          : (typeof p.doi === 'string' ? p.doi : undefined);
    const arxivId =
      input.arxivId === null
        ? undefined
        : input.arxivId !== undefined
          ? input.arxivId
          : (typeof p.arxivId === 'string' ? p.arxivId : undefined);
    const sourceUrl =
      input.sourceUrl === null
        ? undefined
        : input.sourceUrl !== undefined
          ? input.sourceUrl
          : (typeof p.sourceUrl === 'string' ? p.sourceUrl : undefined);
    const prevCustom =
      p.customFields && typeof p.customFields === 'object' && !Array.isArray(p.customFields)
        ? (p.customFields as Record<string, unknown>)
        : {};
    const customFields =
      input.customFields !== undefined ? { ...prevCustom, ...input.customFields } : prevCustom;

    const canonicalHash = computeMaterialCanonicalHash({
      assetType,
      title,
      creators,
      year,
      doi,
      arxivId,
      sourceUrl,
      contentHash: node.contentHash,
    });

    const nextProps: Record<string, unknown> = {
      ...p,
      assetType,
      title,
      triageStatus,
      rating,
      creators,
      year,
      venue,
      doi,
      arxivId,
      sourceUrl,
      customFields,
    };

    const updated = this.kernels.pointer.updateNode(node.id, {
      label: title,
      props: nextProps,
      replaceProps: true,
      canonicalHash,
    });
    return this.hydrateItem(updated);
  }

  public delete(idOrAlias: string): { id: string; deleted: boolean } {
    const node = this.resolveItemNode(idOrAlias);
    if (!node) return { id: idOrAlias, deleted: false };
    return this.kernels.db.transaction(() => {
      const childRows = this.kernels.db.sqlQuery<{ id: string; kind: string }>(
        `SELECT m.id, m.kind
         FROM edges e
         JOIN nodes m ON m.id = e.dst_id
         WHERE e.src_id = ? AND e.rel_type = ? AND m.kind IN (?, ?)`,
        [node.id, CONTAINS_REL, MATERIAL_ATTACHMENT_KIND, MATERIAL_ANNOTATION_KIND]
      );
      for (const child of childRows) {
        this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [child.id]);
      }
      const res = this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [node.id]);
      return { id: node.id, deleted: Number(res.changes) > 0 };
    });
  }

  // ---------- 附件与批注 ----------

  public attach(input: MaterialAttachInput): MaterialAttachmentRecord {
    const itemNode = this.resolveItemNode(input.materialId);
    if (!itemNode) {
      throw new Error(`原料条目不存在: ${input.materialId}`);
    }
    const role: MaterialAttachmentRole = input.role ?? 'primary';

    return this.kernels.db.transaction(() => {
      let vaultRelPath = input.vaultRelPath?.replace(/^vault:\/\//, '').replace(/\\/g, '/').replace(/^\/+/, '');
      let materialsRelPath = input.materialsRelPath
        ?.replace(/^materials:\/\/(?:file\/)?/i, '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '');
      let contentHash: string | null = null;
      let byteSize: number | undefined;
      let vaultPointerId: string | undefined;

      const useMaterialsStorage =
        Boolean(this.materialStorage) &&
        (Boolean(materialsRelPath) ||
          (!vaultRelPath && (input.contentBase64 !== undefined || input.contentText !== undefined)));

      if (useMaterialsStorage) {
        if (!this.materialStorage) {
          throw new Error('MaterialsStore 未配置 materialStorage，无法写入 materialsRoot');
        }
        const targetRel =
          materialsRelPath ||
          `attachments/${itemNode.id}-${Date.now().toString(36)}.${input.contentBase64 !== undefined ? 'bin' : 'txt'}`;
        if (input.contentBase64 !== undefined) {
          const buf = Buffer.from(input.contentBase64, 'base64');
          const written = this.materialStorage.writeMaterialBinary(targetRel, buf);
          materialsRelPath = written.relPath;
          contentHash = written.contentHash;
          byteSize = written.byteSize;
        } else if (input.contentText !== undefined) {
          const written = this.materialStorage.writeMaterialText(targetRel, input.contentText);
          materialsRelPath = written.relPath;
          contentHash = written.contentHash;
          byteSize = written.byteSize;
        } else {
          const st = this.materialStorage.stat(targetRel);
          if (st && st.isFile) {
            byteSize = st.size;
            contentHash = this.materialStorage.computeFileHash(targetRel);
          }
          materialsRelPath = targetRel;
        }
      } else if (materialsRelPath) {
        throw new Error('MaterialsStore 未配置 materialStorage，无法解析 materialsRelPath');
      } else if (vaultRelPath && input.contentBase64 !== undefined) {
        const buf = Buffer.from(input.contentBase64, 'base64');
        const written = this.kernels.vault.writeBytesAtomic(vaultRelPath, buf);
        vaultRelPath = written.relPath;
        contentHash = written.contentHash;
        byteSize = buf.byteLength;
      } else if (vaultRelPath && input.contentText !== undefined) {
        const written = this.kernels.vault.writeTextAtomic(vaultRelPath, input.contentText);
        vaultRelPath = written.relPath;
        contentHash = written.contentHash;
        byteSize = Buffer.byteLength(input.contentText, 'utf8');
      } else if (vaultRelPath) {
        const st = this.kernels.vault.stat(vaultRelPath);
        if (st && st.isFile) {
          byteSize = st.size;
          contentHash = this.kernels.vault.computeFileHash(vaultRelPath);
        }
      }

      if (vaultRelPath) {
        const vaultUri = `vault://${vaultRelPath}`;
        let vfNode = this.kernels.pointer.resolve(vaultUri);
        if (!vfNode && this.kernels.vault.exists(vaultRelPath)) {
          this.kernels.vault.syncVaultToPointers();
          vfNode = this.kernels.pointer.resolve(vaultUri);
        }
        if (vfNode) {
          vaultPointerId = vfNode.id;
        }
      }

      const label =
        input.label?.trim() ||
        (materialsRelPath ? materialsRelPath.split('/').pop() : undefined) ||
        (vaultRelPath ? vaultRelPath.split('/').pop() : undefined) ||
        input.sourceUrl ||
        `${role}-attachment`;

      const attProps: Record<string, unknown> = {
        materialId: itemNode.id,
        role,
        ...(input.mimeType ? { mimeType: input.mimeType } : {}),
        ...(vaultRelPath ? { vaultRelPath } : {}),
        ...(materialsRelPath ? { materialsRelPath } : {}),
        ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
        ...(byteSize !== undefined ? { byteSize } : {}),
        ...(vaultPointerId ? { vaultPointerId } : {}),
      };

      const attNode = this.kernels.pointer.createAtom({
        kind: MATERIAL_ATTACHMENT_KIND,
        label,
        props: attProps,
        contentHash,
      });
      this.kernels.pointer.bindAlias(attNode.id, attachmentAlias(attNode.id));

      this.kernels.pointer.compose({
        existingId: itemNode.id,
        kind: MATERIAL_ITEM_KIND,
        label: itemNode.label,
        members: [{ id: attNode.id, props: { role } }],
        replaceMembers: false,
      });

      if (vaultPointerId) {
        this.ensureEdge(attNode.id, vaultPointerId, MATERIAL_BACKED_BY_REL);
      }

      return this.nodeToAttachmentRecord(attNode, itemNode.id);
    });
  }

  public annotate(input: MaterialAnnotateInput): MaterialAnnotationRecord {
    const itemNode = this.resolveItemNode(input.materialId);
    if (!itemNode) {
      throw new Error(`原料条目不存在: ${input.materialId}`);
    }
    const quoteText = typeof input.quoteText === 'string' ? input.quoteText.trim() : undefined;
    const note = typeof input.note === 'string' ? input.note.trim() : undefined;
    if (!quoteText && !note) {
      throw new Error('annotate: quoteText 或 note 至少须提供一项非空内容');
    }

    if (input.targetAttachmentId) {
      const att = this.kernels.pointer.resolve(input.targetAttachmentId);
      if (!att || att.kind !== MATERIAL_ATTACHMENT_KIND) {
        throw new Error(`目标附件不存在: ${input.targetAttachmentId}`);
      }
    }

    return this.kernels.db.transaction(() => {
      const itemHydrated = this.hydrateItem(itemNode);
      const tags = Array.isArray(input.tags)
        ? Array.from(new Set(input.tags.map((t) => t.trim()).filter(Boolean)))
        : [];
      const locator: MaterialAnnotationLocator | undefined = input.locator
        ? {
            ...(input.locator.page !== undefined ? { page: Number(input.locator.page) } : {}),
            ...(input.locator.quoteText
              ? { quoteText: input.locator.quoteText }
              : quoteText
                ? { quoteText }
                : {}),
            ...(Array.isArray(input.locator.rect) ? { rect: input.locator.rect } : {}),
            ...(input.locator.timestampMs !== undefined
              ? { timestampMs: Number(input.locator.timestampMs) }
              : {}),
          }
        : quoteText
          ? { quoteText }
          : undefined;

      // Mirror to QuoteSubengine for paper / pdf items when quoteText is present
      let quoteExcerptId: string | undefined;
      if (
        this.quote &&
        quoteText &&
        (itemHydrated.assetType === 'paper' || itemHydrated.assetType === 'pdf')
      ) {
        let quotePaperId = itemHydrated.quotePaperId;
        if (!quotePaperId || !this.quote.getPaper(quotePaperId)) {
          const paperRec = this.quote.upsertPaper({
            title: itemHydrated.title,
            authors: itemHydrated.creators.map((c) => c.name),
            year: itemHydrated.year,
            venue: itemHydrated.venue,
            doi: itemHydrated.doi,
            arxivId: itemHydrated.arxivId,
            url: itemHydrated.sourceUrl,
            tags: itemHydrated.tags.map((t) => t.slug),
          });
          quotePaperId = paperRec.id;
          this.kernels.pointer.updateNode(itemNode.id, {
            props: { quotePaperId },
          });
          this.ensureEdge(itemNode.id, quotePaperId, MATERIAL_BRIDGES_QUOTE_REL);
        }

        const excerptRes = this.quote.createExcerpt({
          paperIdOrAlias: quotePaperId,
          quoteText,
          note,
          page: locator?.page !== undefined ? String(locator.page) : undefined,
          color: input.color,
          tags,
          locator: locator ? JSON.stringify(locator) : undefined,
        });
        quoteExcerptId = excerptRes.excerpt.id;
      }

      const rawSummary = (quoteText || note || 'annotation').replace(/\s+/g, ' ').trim();
      const label = rawSummary.length > 72 ? `${rawSummary.slice(0, 72)}...` : rawSummary;

      const annProps: Record<string, unknown> = {
        materialId: itemNode.id,
        ...(input.targetAttachmentId ? { targetAttachmentId: input.targetAttachmentId } : {}),
        ...(quoteText ? { quoteText } : {}),
        ...(note ? { note } : {}),
        ...(locator ? { locator } : {}),
        ...(input.color ? { color: input.color } : {}),
        tags,
        ...(quoteExcerptId ? { quoteExcerptId } : {}),
      };

      const annNode = this.kernels.pointer.createAtom({
        kind: MATERIAL_ANNOTATION_KIND,
        label,
        props: annProps,
        contentHash: sha256Hex(`${itemNode.id}\n${quoteText ?? ''}\n${note ?? ''}\n${locator?.page ?? ''}`),
      });
      this.kernels.pointer.bindAlias(annNode.id, annotationAlias(annNode.id));

      this.kernels.pointer.compose({
        existingId: itemNode.id,
        kind: MATERIAL_ITEM_KIND,
        label: itemNode.label,
        members: [{ id: annNode.id, props: { role: 'annotation' } }],
        replaceMembers: false,
      });

      if (input.targetAttachmentId) {
        this.ensureEdge(annNode.id, input.targetAttachmentId, MATERIAL_ANNOTATES_REL);
      }
      if (quoteExcerptId) {
        this.ensureEdge(annNode.id, quoteExcerptId, MATERIAL_MIRRORS_EXCERPT_REL);
      }

      return this.nodeToAnnotationRecord(annNode, itemNode.id);
    });
  }

  public listAnnotations(input: MaterialListAnnotationsInput = {}): MaterialAnnotationRecord[] {
    const limit =
      typeof input.limit === 'number' && Number.isFinite(input.limit) && input.limit > 0
        ? Math.floor(input.limit)
        : 200;
    const query = input.query?.trim().toLowerCase() ?? '';

    let records: MaterialAnnotationRecord[];
    if (input.materialId) {
      const item = this.get(input.materialId);
      if (!item) return [];
      records = item.annotations;
    } else {
      const nodes = this.listNodesByKind(MATERIAL_ANNOTATION_KIND);
      records = nodes.map((n) => this.nodeToAnnotationRecord(n));
    }

    if (input.targetAttachmentId) {
      records = records.filter((a) => a.targetAttachmentId === input.targetAttachmentId);
    }
    if (query) {
      records = records.filter((a) => {
        const hay = [a.quoteText ?? '', a.note ?? '', a.tags.join(' ')].join('\n').toLowerCase();
        return hay.includes(query);
      });
    }
    return records.slice(0, limit);
  }

  public deleteAnnotation(annotationId: string): { id: string; deleted: boolean } {
    const node =
      this.kernels.pointer.resolve(annotationId) ??
      this.kernels.pointer.resolve(annotationAlias(annotationId));
    if (!node || node.kind !== MATERIAL_ANNOTATION_KIND) {
      return { id: annotationId, deleted: false };
    }
    return this.kernels.db.transaction(() => {
      const quoteExcerptId =
        typeof node.props.quoteExcerptId === 'string' ? node.props.quoteExcerptId : undefined;
      const res = this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [node.id]);
      if (quoteExcerptId) {
        this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ? AND kind = ?', [
          quoteExcerptId,
          'quote.excerpt',
        ]);
      }
      return { id: node.id, deleted: Number(res.changes) > 0 };
    });
  }

  // ---------- 标签 DAG ----------

  public resolveTagNode(idOrSlug: string): PointerNode | null {
    const direct = this.kernels.pointer.resolve(idOrSlug);
    if (direct && direct.kind === MATERIAL_TAG_KIND) return direct;

    let slugCandidate: string | null = null;
    try {
      slugCandidate = normalizeTagSlug(idOrSlug);
    } catch {
      slugCandidate = null;
    }
    if (slugCandidate) {
      const byAlias = this.kernels.pointer.resolve(tagAlias(slugCandidate));
      if (byAlias && byAlias.kind === MATERIAL_TAG_KIND) return byAlias;
    }

    const lowered = idOrSlug.trim().toLowerCase();
    const allTags = this.listNodesByKind(MATERIAL_TAG_KIND);
    for (const t of allTags) {
      const slug = typeof t.props.slug === 'string' ? t.props.slug.toLowerCase() : '';
      const name = typeof t.props.name === 'string' ? t.props.name.toLowerCase() : t.label.toLowerCase();
      const aliases = Array.isArray(t.props.aliases)
        ? t.props.aliases.map((a) => String(a).trim().toLowerCase())
        : [];
      if (
        (slugCandidate && slug === slugCandidate) ||
        name === lowered ||
        aliases.includes(lowered)
      ) {
        return t;
      }
    }
    return null;
  }

  private assertNoTagCycle(tagId: string, candidateParentId: string): void {
    if (tagId === candidateParentId) {
      throw new Error(`Tag DAG 环路冲突: 不能将标签设为自身的父标签 (${tagId})`);
    }
    // 检查 candidateParentId 沿 SUBTAG_OF 是否可达 tagId（若可达，加边 tagId -> candidateParentId 必成环）
    const cypherHit = this.kernels.db.cypher<{ id: string }>(
      `MATCH (p {id: $parentId})-[:SUBTAG_OF*1..64]->(c {id: $tagId}) RETURN c.id AS id LIMIT 1`,
      { parentId: candidateParentId, tagId }
    );
    if (cypherHit.length > 0) {
      throw new Error(`Tag DAG 环路冲突: 设置父标签 (${candidateParentId}) 会形成继承环路`);
    }
    // 深层兜底 BFS
    const visited = new Set<string>([candidateParentId]);
    const queue = [candidateParentId];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const parents = this.kernels.db.sqlQuery<{ dst_id: string }>(
        'SELECT dst_id FROM edges WHERE src_id = ? AND rel_type = ?',
        [cur, MATERIAL_SUBTAG_OF_REL]
      );
      for (const row of parents) {
        if (row.dst_id === tagId) {
          throw new Error(`Tag DAG 环路冲突: 设置父标签 (${candidateParentId}) 会形成继承环路`);
        }
        if (!visited.has(row.dst_id)) {
          visited.add(row.dst_id);
          queue.push(row.dst_id);
        }
      }
    }
  }

  public tagCreate(input: MaterialTagCreateInput): MaterialTagRecord {
    const name = input.name.trim();
    if (!name) throw new Error('标签名称不能为空');
    const slug = normalizeTagSlug(input.slug ?? name);

    const existing = this.resolveTagNode(slug);
    if (existing) {
      throw new Error(`标签已存在: ${slug}`);
    }

    return this.kernels.db.transaction(() => {
      let parentNode: PointerNode | null = null;
      if (input.parentTagId) {
        parentNode = this.resolveTagNode(input.parentTagId);
        if (!parentNode) {
          throw new Error(`父标签不存在: ${input.parentTagId}`);
        }
      }

      const aliases = Array.isArray(input.aliases)
        ? Array.from(new Set(input.aliases.map((a) => a.trim()).filter(Boolean)))
        : [];

      const props: Record<string, unknown> = {
        slug,
        name,
        aliases,
        ...(parentNode ? { parentTagId: parentNode.id } : {}),
        ...(input.color ? { color: input.color } : {}),
        ...(input.group ? { group: input.group } : {}),
        ...(input.description ? { description: input.description } : {}),
      };

      const node = this.kernels.pointer.createAtom({
        kind: MATERIAL_TAG_KIND,
        label: name,
        props,
        alias: tagAlias(slug),
      });

      if (parentNode) {
        this.ensureEdge(node.id, parentNode.id, MATERIAL_SUBTAG_OF_REL);
      }

      return this.nodeToTagRecord(node);
    });
  }

  public ensureTag(nameOrSlug: string): MaterialTagRecord {
    const existing = this.resolveTagNode(nameOrSlug);
    if (existing) return this.nodeToTagRecord(existing);
    return this.tagCreate({ name: nameOrSlug.trim(), slug: normalizeTagSlug(nameOrSlug) });
  }

  public tagUpdate(input: MaterialTagUpdateInput): MaterialTagRecord {
    const node = this.resolveTagNode(input.idOrSlug);
    if (!node) {
      throw new Error(`标签不存在: ${input.idOrSlug}`);
    }

    return this.kernels.db.transaction(() => {
      const p = node.props;
      const nextName = input.name !== undefined ? input.name.trim() : (typeof p.name === 'string' ? p.name : node.label);
      if (!nextName) throw new Error('标签名称不能为空');

      const oldSlug = typeof p.slug === 'string' ? p.slug : normalizeTagSlug(node.label);
      const nextSlug = input.slug !== undefined ? normalizeTagSlug(input.slug) : oldSlug;
      if (nextSlug !== oldSlug) {
        const conflict = this.kernels.pointer.resolve(tagAlias(nextSlug));
        if (conflict && conflict.id !== node.id) {
          throw new Error(`标签 slug 冲突: ${nextSlug}`);
        }
      }

      let nextParentTagId: string | undefined =
        typeof p.parentTagId === 'string' && p.parentTagId ? p.parentTagId : undefined;

      if (input.parentTagId !== undefined) {
        this.kernels.db.sqlExec('DELETE FROM edges WHERE src_id = ? AND rel_type = ?', [
          node.id,
          MATERIAL_SUBTAG_OF_REL,
        ]);
        if (input.parentTagId === null || input.parentTagId === '') {
          nextParentTagId = undefined;
        } else {
          const parentNode = this.resolveTagNode(input.parentTagId);
          if (!parentNode) {
            throw new Error(`父标签不存在: ${input.parentTagId}`);
          }
          this.assertNoTagCycle(node.id, parentNode.id);
          this.ensureEdge(node.id, parentNode.id, MATERIAL_SUBTAG_OF_REL);
          nextParentTagId = parentNode.id;
        }
      }

      const aliases =
        input.aliases !== undefined
          ? Array.from(new Set(input.aliases.map((a) => a.trim()).filter(Boolean)))
          : Array.isArray(p.aliases)
            ? p.aliases.map(String)
            : [];

      const nextProps: Record<string, unknown> = {
        ...p,
        slug: nextSlug,
        name: nextName,
        aliases,
        parentTagId: nextParentTagId,
        color: input.color !== undefined ? input.color : p.color,
        group: input.group !== undefined ? input.group : p.group,
        description: input.description !== undefined ? input.description : p.description,
      };
      if (nextParentTagId === undefined) delete nextProps.parentTagId;

      const updated = this.kernels.pointer.updateNode(node.id, {
        label: nextName,
        props: nextProps,
        replaceProps: true,
      });

      if (nextSlug !== oldSlug) {
        this.kernels.pointer.unbindAlias(tagAlias(oldSlug));
        this.kernels.pointer.bindAlias(updated.id, tagAlias(nextSlug));
      }

      return this.nodeToTagRecord(updated);
    });
  }

  public tagDelete(idOrSlug: string): { id: string; deleted: boolean } {
    const node = this.resolveTagNode(idOrSlug);
    if (!node) return { id: idOrSlug, deleted: false };
    return this.kernels.db.transaction(() => {
      const childRows = this.kernels.db.sqlQuery<{ src_id: string }>(
        'SELECT src_id FROM edges WHERE dst_id = ? AND rel_type = ?',
        [node.id, MATERIAL_SUBTAG_OF_REL]
      );
      for (const row of childRows) {
        const child = this.kernels.pointer.getNode(row.src_id);
        if (child && child.kind === MATERIAL_TAG_KIND) {
          const nextProps = { ...child.props };
          delete nextProps.parentTagId;
          this.kernels.pointer.updateNode(child.id, {
            props: nextProps,
            replaceProps: true,
          });
        }
      }
      const res = this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [node.id]);
      return { id: node.id, deleted: Number(res.changes) > 0 };
    });
  }

  public tagAssign(input: {
    itemId: string;
    tagIdsOrSlugs: string[];
    createIfMissing?: boolean;
  }): MaterialItemRecord {
    const itemNode = this.resolveItemNode(input.itemId);
    if (!itemNode) {
      throw new Error(`原料条目不存在: ${input.itemId}`);
    }
    this.kernels.db.transaction(() => {
      for (const raw of input.tagIdsOrSlugs) {
        const cleaned = raw.trim();
        if (!cleaned) continue;
        let tagNode = this.resolveTagNode(cleaned);
        if (!tagNode) {
          if (input.createIfMissing !== false && !cleaned.startsWith('ptr:')) {
            const created = this.ensureTag(cleaned);
            tagNode = this.kernels.pointer.getNode(created.id);
          } else {
            throw new Error(`标签不存在: ${cleaned}`);
          }
        }
        if (tagNode) {
          this.ensureEdge(itemNode.id, tagNode.id, MATERIAL_HAS_TAG_REL);
        }
      }
    });
    return this.hydrateItem(this.kernels.pointer.getNode(itemNode.id)!);
  }

  public tagUnassign(input: { itemId: string; tagIdsOrSlugs: string[] }): MaterialItemRecord {
    const itemNode = this.resolveItemNode(input.itemId);
    if (!itemNode) {
      throw new Error(`原料条目不存在: ${input.itemId}`);
    }
    this.kernels.db.transaction(() => {
      for (const raw of input.tagIdsOrSlugs) {
        const tagNode = this.resolveTagNode(raw);
        if (!tagNode) continue;
        this.kernels.db.sqlExec(
          'DELETE FROM edges WHERE src_id = ? AND dst_id = ? AND rel_type = ?',
          [itemNode.id, tagNode.id, MATERIAL_HAS_TAG_REL]
        );
      }
    });
    return this.hydrateItem(this.kernels.pointer.getNode(itemNode.id)!);
  }

  public tagTree(): MaterialTagTreeNode[] {
    const nodes = this.listNodesByKind(MATERIAL_TAG_KIND);
    const records = nodes.map((n) => this.nodeToTagRecord(n));
    const map = new Map<string, MaterialTagTreeNode>();
    for (const r of records) {
      map.set(r.id, { ...r, children: [] });
    }
    const roots: MaterialTagTreeNode[] = [];
    for (const node of map.values()) {
      if (node.parentTagId && map.has(node.parentTagId) && node.parentTagId !== node.id) {
        map.get(node.parentTagId)!.children.push(node);
      } else {
        roots.push(node);
      }
    }
    const sortRec = (list: MaterialTagTreeNode[]): void => {
      list.sort((a, b) => a.name.localeCompare(b.name));
      for (const item of list) sortRec(item.children);
    };
    sortRec(roots);
    return roots;
  }

  public expandTagClosure(idOrSlug: string): Set<string> {
    const root = this.resolveTagNode(idOrSlug);
    if (!root) return new Set();
    const result = new Set<string>([root.id]);
    const rows = this.kernels.db.cypher<{ id: string }>(
      `MATCH (child:material.tag)-[:SUBTAG_OF*1..64]->(parent {id: $parentId}) RETURN DISTINCT child.id AS id`,
      { parentId: root.id }
    );
    for (const row of rows) {
      if (row.id) result.add(row.id);
    }
    return result;
  }

  // ---------- 静态合集（Collections） ----------

  private resolveCollectionNode(idOrAlias: string): PointerNode | null {
    const direct = this.kernels.pointer.resolve(idOrAlias);
    if (direct && direct.kind === MATERIAL_COLLECTION_KIND) return direct;
    const byAlias = this.kernels.pointer.resolve(collectionAlias(idOrAlias));
    if (byAlias && byAlias.kind === MATERIAL_COLLECTION_KIND) return byAlias;
    return null;
  }

  public findOrCreateCollectionByName(name: string): MaterialCollectionRecord {
    const clean = name.trim();
    const existing = this.listNodesByKind(MATERIAL_COLLECTION_KIND).find(
      (n) => (typeof n.props.name === 'string' ? n.props.name : n.label) === clean
    );
    if (existing) return this.nodeToCollectionRecord(existing);
    return this.collectionCreate({ name: clean });
  }

  public collectionCreate(input: MaterialCollectionCreateInput): MaterialCollectionRecord {
    const name = input.name.trim();
    if (!name) throw new Error('合集名称不能为空');
    return this.kernels.db.transaction(() => {
      if (input.parentCollectionId) {
        const parent = this.resolveCollectionNode(input.parentCollectionId);
        if (!parent) {
          throw new Error(`父合集不存在: ${input.parentCollectionId}`);
        }
      }
      const props: Record<string, unknown> = {
        name,
        ...(input.description ? { description: input.description } : {}),
        ...(input.icon ? { icon: input.icon } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
        ...(input.parentCollectionId ? { parentCollectionId: input.parentCollectionId } : {}),
      };
      const node = this.kernels.pointer.createAtom({
        kind: MATERIAL_COLLECTION_KIND,
        label: name,
        props,
      });
      this.kernels.pointer.bindAlias(node.id, collectionAlias(node.id));
      return this.nodeToCollectionRecord(node);
    });
  }

  public collectionUpdate(input: MaterialCollectionUpdateInput): MaterialCollectionRecord {
    const node = this.resolveCollectionNode(input.id);
    if (!node) throw new Error(`合集不存在: ${input.id}`);
    const p = node.props;
    const name = input.name !== undefined ? input.name.trim() : (typeof p.name === 'string' ? p.name : node.label);
    if (!name) throw new Error('合集名称不能为空');

    let parentCollectionId =
      typeof p.parentCollectionId === 'string' ? p.parentCollectionId : undefined;
    if (input.parentCollectionId !== undefined) {
      if (input.parentCollectionId === null || input.parentCollectionId === '') {
        parentCollectionId = undefined;
      } else {
        if (input.parentCollectionId === node.id) {
          throw new Error('合集不能设为自身的父合集');
        }
        const parent = this.resolveCollectionNode(input.parentCollectionId);
        if (!parent) throw new Error(`父合集不存在: ${input.parentCollectionId}`);
        parentCollectionId = parent.id;
      }
    }

    const nextProps: Record<string, unknown> = {
      ...p,
      name,
      description: input.description !== undefined ? input.description : p.description,
      icon: input.icon !== undefined ? input.icon : p.icon,
      sortOrder: input.sortOrder !== undefined ? input.sortOrder : p.sortOrder,
      parentCollectionId,
    };
    if (parentCollectionId === undefined) delete nextProps.parentCollectionId;

    const updated = this.kernels.pointer.updateNode(node.id, {
      label: name,
      props: nextProps,
      replaceProps: true,
    });
    return this.nodeToCollectionRecord(updated);
  }

  public collectionDelete(id: string): { id: string; deleted: boolean } {
    const node = this.resolveCollectionNode(id);
    if (!node) return { id, deleted: false };
    const res = this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [node.id]);
    return { id: node.id, deleted: Number(res.changes) > 0 };
  }

  public collectionAddItems(input: {
    collectionId: string;
    itemIds: string[];
  }): MaterialCollectionRecord {
    const colNode = this.resolveCollectionNode(input.collectionId);
    if (!colNode) throw new Error(`合集不存在: ${input.collectionId}`);
    const resolvedItemIds: string[] = [];
    for (const rawId of input.itemIds) {
      const item = this.resolveItemNode(rawId);
      if (!item) throw new Error(`原料条目不存在: ${rawId}`);
      resolvedItemIds.push(item.id);
    }
    this.kernels.pointer.compose({
      existingId: colNode.id,
      kind: MATERIAL_COLLECTION_KIND,
      label: colNode.label,
      members: resolvedItemIds.map((id) => ({ id, props: { role: 'item' } })),
      replaceMembers: false,
    });
    return this.nodeToCollectionRecord(this.kernels.pointer.getNode(colNode.id)!);
  }

  public collectionRemoveItems(input: {
    collectionId: string;
    itemIds: string[];
  }): MaterialCollectionRecord {
    const colNode = this.resolveCollectionNode(input.collectionId);
    if (!colNode) throw new Error(`合集不存在: ${input.collectionId}`);
    this.kernels.db.transaction(() => {
      for (const rawId of input.itemIds) {
        const item = this.resolveItemNode(rawId);
        const targetId = item?.id ?? rawId;
        this.kernels.db.sqlExec(
          'DELETE FROM edges WHERE src_id = ? AND dst_id = ? AND rel_type = ?',
          [colNode.id, targetId, CONTAINS_REL]
        );
      }
    });
    return this.nodeToCollectionRecord(this.kernels.pointer.getNode(colNode.id)!);
  }

  public collectionTree(): MaterialCollectionTreeNode[] {
    const nodes = this.listNodesByKind(MATERIAL_COLLECTION_KIND);
    const records = nodes.map((n) => this.nodeToCollectionRecord(n));
    const map = new Map<string, MaterialCollectionTreeNode>();
    for (const r of records) map.set(r.id, { ...r, children: [] });
    const roots: MaterialCollectionTreeNode[] = [];
    for (const node of map.values()) {
      if (
        node.parentCollectionId &&
        map.has(node.parentCollectionId) &&
        node.parentCollectionId !== node.id
      ) {
        map.get(node.parentCollectionId)!.children.push(node);
      } else {
        roots.push(node);
      }
    }
    const sortRec = (list: MaterialCollectionTreeNode[]): void => {
      list.sort(
        (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name)
      );
      for (const c of list) sortRec(c.children);
    };
    sortRec(roots);
    return roots;
  }

  // ---------- 智能合集（Smart Collections） ----------

  public smartCollectionCreate(
    input: MaterialSmartCollectionCreateInput
  ): MaterialSmartCollectionRecord {
    const name = input.name.trim();
    if (!name) throw new Error('智能合集名称不能为空');
    const mode = input.mode ?? 'ast';
    const filterAst = input.filterAst ?? {};
    const compiledQuery =
      input.compiledQuery ??
      `SELECT id FROM nodes WHERE kind = '${MATERIAL_ITEM_KIND}' /* filterAst: ${JSON.stringify(filterAst)} */`;

    const node = this.kernels.pointer.createAtom({
      kind: MATERIAL_SMART_COLLECTION_KIND,
      label: name,
      props: {
        name,
        ...(input.description ? { description: input.description } : {}),
        filterAst,
        mode,
        compiledQuery,
      },
    });
    this.kernels.pointer.bindAlias(node.id, smartCollectionAlias(node.id));
    return this.nodeToSmartCollectionRecord(node);
  }

  public smartCollectionDelete(id: string): { id: string; deleted: boolean } {
    const node =
      this.kernels.pointer.resolve(id) ??
      this.kernels.pointer.resolve(smartCollectionAlias(id));
    if (!node || node.kind !== MATERIAL_SMART_COLLECTION_KIND) {
      return { id, deleted: false };
    }
    const res = this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [node.id]);
    return { id: node.id, deleted: Number(res.changes) > 0 };
  }

  public smartCollectionEval(id: string): {
    smartCollection: MaterialSmartCollectionRecord;
    items: MaterialItemRecord[];
    total: number;
  } {
    const node =
      this.kernels.pointer.resolve(id) ??
      this.kernels.pointer.resolve(smartCollectionAlias(id));
    if (!node || node.kind !== MATERIAL_SMART_COLLECTION_KIND) {
      throw new Error(`智能合集不存在: ${id}`);
    }
    const smart = this.nodeToSmartCollectionRecord(node);
    let items: MaterialItemRecord[];
    if (smart.mode === 'cypher' && smart.compiledQuery) {
      const rows = this.kernels.db.cypher<Record<string, unknown>>(smart.compiledQuery);
      const ids = new Set<string>();
      for (const row of rows) {
        for (const val of Object.values(row)) {
          if (typeof val === 'string' && val.startsWith('ptr:')) ids.add(val);
          else if (
            val &&
            typeof val === 'object' &&
            'id' in val &&
            typeof (val as { id?: unknown }).id === 'string'
          ) {
            ids.add((val as { id: string }).id);
          }
        }
      }
      items = Array.from(ids)
        .map((pid) => this.resolveItemNode(pid))
        .filter((n): n is PointerNode => n !== null)
        .map((n) => this.hydrateItem(n));
    } else if (smart.mode === 'sql' && smart.compiledQuery) {
      const safeSql = assertSafeReadOnlySql(smart.compiledQuery);
      const rows = this.kernels.db.sqlQuery<Record<string, unknown>>(safeSql);
      const ids = new Set<string>();
      for (const row of rows) {
        if (typeof row.id === 'string' && row.id.startsWith('ptr:')) {
          ids.add(row.id);
        }
      }
      items = Array.from(ids)
        .map((pid) => this.resolveItemNode(pid))
        .filter((n): n is PointerNode => n !== null)
        .map((n) => this.hydrateItem(n));
    } else {
      items = this.search(smart.filterAst);
    }
    return {
      smartCollection: smart,
      items,
      total: items.length,
    };
  }

  // ---------- 列表与分面检索 ----------

  public list(options: MaterialListInput = {}): MaterialItemRecord[] {
    const ast: MaterialSearchInput = {
      assetTypes: options.assetType ? [options.assetType] : undefined,
      triageStatuses: options.triageStatus ? [options.triageStatus] : undefined,
      collectionId: options.collectionId,
      minRating: options.minRating,
      yearFrom: options.yearFrom,
      yearTo: options.yearTo,
      sortBy: options.sortBy,
      sortDir: options.sortDir,
      limit: options.limit,
      offset: options.offset,
    };
    let results = this.search({ ...ast, limit: undefined, offset: undefined });
    if (options.vaultDir !== undefined) {
      const prefix = options.vaultDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      results = results.filter((it) => {
        const rel = it.vaultRelPath ?? it.materialsRelPath;
        if (!rel) return false;
        if (!prefix) return true;
        return rel === prefix || rel.startsWith(`${prefix}/`);
      });
    }
    const offset = Math.max(0, options.offset ?? 0);
    const limit =
      typeof options.limit === 'number' && options.limit > 0
        ? Math.floor(options.limit)
        : 200;
    return results.slice(offset, offset + limit);
  }

  public search(input: MaterialSearchInput = {}): MaterialItemRecord[] {
    const nodes = this.listNodesByKind(MATERIAL_ITEM_KIND);
    let items = nodes.map((n) => this.hydrateItem(n));

    if (input.assetTypes && input.assetTypes.length > 0) {
      const set = new Set(input.assetTypes);
      items = items.filter((it) => set.has(it.assetType));
    }

    if (input.triageStatuses && input.triageStatuses.length > 0) {
      const set = new Set(input.triageStatuses);
      items = items.filter((it) => set.has(it.triageStatus));
    }

    if (input.collectionId) {
      const colNode = this.resolveCollectionNode(input.collectionId);
      const colId = colNode?.id ?? input.collectionId;
      items = items.filter((it) => it.collectionIds.includes(colId));
    }

    if (typeof input.minRating === 'number' && Number.isFinite(input.minRating)) {
      items = items.filter((it) => it.rating >= input.minRating!);
    }

    if (typeof input.yearFrom === 'number' && Number.isFinite(input.yearFrom)) {
      items = items.filter((it) => it.year !== undefined && it.year >= input.yearFrom!);
    }

    if (typeof input.yearTo === 'number' && Number.isFinite(input.yearTo)) {
      items = items.filter((it) => it.year !== undefined && it.year <= input.yearTo!);
    }

    if (input.tagSlugs && input.tagSlugs.length > 0) {
      const includeSubtags = input.includeSubtags === true;
      const requiredTagSets: Array<Set<string>> = [];
      for (const rawTag of input.tagSlugs) {
        if (includeSubtags) {
          requiredTagSets.push(this.expandTagClosure(rawTag));
        } else {
          const resolved = this.resolveTagNode(rawTag);
          requiredTagSets.push(resolved ? new Set([resolved.id]) : new Set());
        }
      }
      items = items.filter((it) => {
        const itemTagIds = new Set(it.tags.map((t) => t.id));
        return requiredTagSets.every((allowed) => {
          if (allowed.size === 0) return false;
          for (const tid of allowed) {
            if (itemTagIds.has(tid)) return true;
          }
          return false;
        });
      });
    }

    if (input.query && input.query.trim()) {
      const q = input.query.trim().toLowerCase();
      items = items.filter((it) => {
        const haystack = [
          it.title,
          it.creators.map((c) => c.name).join(' '),
          it.venue ?? '',
          it.doi ?? '',
          it.arxivId ?? '',
          it.vaultRelPath ?? '',
          it.materialsRelPath ?? '',
          it.sourceUrl ?? '',
          it.tags.map((t) => `${t.slug} ${t.name} ${t.aliases.join(' ')}`).join(' '),
          it.annotations.map((a) => `${a.quoteText ?? ''} ${a.note ?? ''}`).join(' '),
          JSON.stringify(it.customFields),
        ]
          .join('\n')
          .toLowerCase();
        return haystack.includes(q);
      });
    }

    const sortBy = input.sortBy ?? 'createdAt';
    const dir = input.sortDir === 'asc' ? 1 : -1;
    items.sort((a, b) => {
      switch (sortBy) {
        case 'title':
          return dir * a.title.localeCompare(b.title);
        case 'rating':
          return dir * (a.rating - b.rating);
        case 'year':
          return dir * ((a.year ?? 0) - (b.year ?? 0));
        case 'updatedAt':
          return dir * (a.updatedAt - b.updatedAt);
        case 'createdAt':
        default:
          return dir * (a.createdAt - b.createdAt);
      }
    });

    const offset = Math.max(0, input.offset ?? 0);
    const limit =
      typeof input.limit === 'number' && input.limit > 0
        ? Math.floor(input.limit)
        : 200;
    return items.slice(offset, offset + limit);
  }

  public getCounts(): {
    items: number;
    attachments: number;
    annotations: number;
    tags: number;
    collections: number;
    smartCollections: number;
  } {
    const rows = this.kernels.db.sqlQuery<{ kind: string; cnt: number }>(
      `SELECT kind, COUNT(1) AS cnt
       FROM nodes
       WHERE kind IN (?, ?, ?, ?, ?, ?)
       GROUP BY kind`,
      [
        MATERIAL_ITEM_KIND,
        MATERIAL_ATTACHMENT_KIND,
        MATERIAL_ANNOTATION_KIND,
        MATERIAL_TAG_KIND,
        MATERIAL_COLLECTION_KIND,
        MATERIAL_SMART_COLLECTION_KIND,
      ]
    );
    const map = new Map<string, number>();
    for (const r of rows) {
      map.set(r.kind, Number(r.cnt));
    }
    return {
      items: map.get(MATERIAL_ITEM_KIND) ?? 0,
      attachments: map.get(MATERIAL_ATTACHMENT_KIND) ?? 0,
      annotations: map.get(MATERIAL_ANNOTATION_KIND) ?? 0,
      tags: map.get(MATERIAL_TAG_KIND) ?? 0,
      collections: map.get(MATERIAL_COLLECTION_KIND) ?? 0,
      smartCollections: map.get(MATERIAL_SMART_COLLECTION_KIND) ?? 0,
    };
  }

  // ---------- 辅助 ----------

  private ensureEdge(srcId: string, dstId: string, relType: string): void {
    const existing = this.kernels.db.sqlQuery<{ id: string }>(
      'SELECT id FROM edges WHERE src_id = ? AND dst_id = ? AND rel_type = ? LIMIT 1',
      [srcId, dstId, relType]
    );
    if (existing.length > 0) return;
    this.kernels.pointer.link(srcId, dstId, relType);
  }
}

/** 校验只读 SQL 查询（供 SmartCollection SQL 模式与 Query Console 共用） */
export function assertSafeReadOnlySql(sql: string): string {
  const stripped = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .trim()
    .replace(/;+\s*$/, '');
  if (!stripped) {
    throw new Error('SQL 查询语句不能为空');
  }
  if (stripped.includes(';')) {
    throw new Error('只读 SQL 控制台拒绝多语句批处理（检测到内嵌分号）');
  }
  if (!/^(SELECT|WITH|EXPLAIN|PRAGMA)\b/i.test(stripped)) {
    throw new Error('只读 SQL 控制台仅允许 SELECT / WITH / EXPLAIN / PRAGMA table_info 查询');
  }
  if (/^PRAGMA\b/i.test(stripped)) {
    if (stripped.includes('=') || !/^PRAGMA\s+(table_info|table_list|index_list|foreign_key_list)\b/i.test(stripped)) {
      throw new Error('只读 SQL 控制台仅允许只读 PRAGMA（如 PRAGMA table_info(...)）');
    }
  }
  if (
    /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|VACUUM|REINDEX|TRANSACTION|BEGIN|COMMIT|ROLLBACK)\b/i.test(
      stripped
    )
  ) {
    throw new Error('只读 SQL 控制台禁止执行任何写入或 DDL 关键字');
  }
  return stripped;
}
