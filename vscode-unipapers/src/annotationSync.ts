import * as path from 'path';
import type {
  GatewayRemoteClient,
  MaterialAnnotationLocator,
  MaterialAnnotationRecord,
  MaterialExportAnnotationsResult,
  MaterialItemRecord,
  MaterialsInfoResult,
} from '@uni/gateway-client';
import { createExcerptViaQuote } from './datasetSync';
import type { ZoteroItem } from './types';
import type { ZoteroClient } from './zoteroClient';

export type PdfAnnotationRect = [number, number, number, number];

export interface PdfAnnotationViewItem {
  id: string;
  materialId?: string;
  quoteText: string;
  note: string;
  color: string;
  page: number; // 1-based page number
  pageIndex: number; // 0-based page index
  rect?: PdfAnnotationRect;
  rects: PdfAnnotationRect[];
  sortIndex: string;
  source: 'materials' | 'zotero';
  readOnly: boolean;
  quoteExcerptId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface WebviewAnnotationDto {
  key: string;
  version: number;
  source: 'materials' | 'zotero';
  readOnly: boolean;
  data: {
    key: string;
    itemType: 'annotation';
    annotationType: 'highlight';
    annotationText: string;
    annotationComment: string;
    annotationColor: string;
    annotationPageLabel: string;
    annotationSortIndex: string;
    annotationPosition: string;
  };
}

export interface PdfAnnotationSession {
  uriString: string;
  fsPath: string;
  title: string;
  materialId?: string;
  targetAttachmentId?: string;
  pageCount?: number;
  synced: boolean;
  syncSource: 'materials' | 'zotero-readonly' | 'local';
  annotations: PdfAnnotationViewItem[];
}

export interface RectCacheStore {
  get(annotationId: string): PdfAnnotationRect[] | undefined;
  set(annotationId: string, rects: PdfAnnotationRect[]): Promise<void> | void;
  delete(annotationId: string): Promise<void> | void;
}

export class MemoryRectCacheStore implements RectCacheStore {
  private readonly map = new Map<string, PdfAnnotationRect[]>();

  public get(annotationId: string): PdfAnnotationRect[] | undefined {
    return this.map.get(annotationId);
  }

  public set(annotationId: string, rects: PdfAnnotationRect[]): void {
    this.map.set(annotationId, rects);
  }

  public delete(annotationId: string): void {
    this.map.delete(annotationId);
  }
}

export interface CreatePdfAnnotationInput {
  quoteText?: string;
  note?: string;
  color?: string;
  pageIndex: number;
  rects: PdfAnnotationRect[];
  sortIndex?: string;
}

export interface UpdatePdfAnnotationInput {
  note?: string;
  color?: string;
}

export function normalizePosixPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+/, '');
}

export function computeBoundingRect(
  rects: PdfAnnotationRect[]
): PdfAnnotationRect | undefined {
  if (!Array.isArray(rects) || rects.length === 0) {
    return undefined;
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    if (!Array.isArray(r) || r.length < 4) continue;
    minX = Math.min(minX, r[0], r[2]);
    minY = Math.min(minY, r[1], r[3]);
    maxX = Math.max(maxX, r[0], r[2]);
    maxY = Math.max(maxY, r[1], r[3]);
  }
  if (!Number.isFinite(minX)) {
    return undefined;
  }
  return [minX, minY, maxX, maxY];
}

export function buildSortIndex(
  pageIndex: number,
  rect?: PdfAnnotationRect,
  createdAt?: number
): string {
  const pagePart = String(Math.max(0, pageIndex)).padStart(5, '0');
  const yPart = rect ? String(Math.max(0, Math.round(rect[3]))).padStart(5, '0') : '00000';
  const timePart = createdAt ? String(createdAt % 1_000_000).padStart(6, '0') : '000000';
  return `${pagePart}|${timePart}|${yPart}`;
}

export function materialAnnotationToViewItem(
  rec: MaterialAnnotationRecord,
  rectCache?: RectCacheStore
): PdfAnnotationViewItem {
  const page =
    typeof rec.locator?.page === 'number' && Number.isFinite(rec.locator.page) && rec.locator.page >= 1
      ? Math.floor(rec.locator.page)
      : 1;
  const pageIndex = page - 1;
  const cachedRects = rectCache?.get(rec.id);
  const fallbackRect =
    Array.isArray(rec.locator?.rect) && rec.locator.rect.length >= 4
      ? (rec.locator.rect as PdfAnnotationRect)
      : undefined;
  const rects: PdfAnnotationRect[] =
    cachedRects && cachedRects.length > 0
      ? cachedRects
      : fallbackRect
        ? [fallbackRect]
        : [];
  const rect = fallbackRect ?? computeBoundingRect(rects);

  return {
    id: rec.id,
    materialId: rec.materialId,
    quoteText: (rec.quoteText ?? rec.locator?.quoteText ?? '').trim(),
    note: (rec.note ?? '').trim(),
    color: rec.color || '#ffd400',
    page,
    pageIndex,
    rect,
    rects,
    sortIndex: buildSortIndex(pageIndex, rect, rec.createdAt),
    source: 'materials',
    readOnly: false,
    quoteExcerptId: rec.quoteExcerptId,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
  };
}

export function zoteroAnnotationToViewItem(item: ZoteroItem): PdfAnnotationViewItem {
  let pageIndex = 0;
  let rects: PdfAnnotationRect[] = [];
  try {
    const parsed = item.data.annotationPosition
      ? (JSON.parse(item.data.annotationPosition) as {
          pageIndex?: number;
          rects?: PdfAnnotationRect[];
        })
      : undefined;
    if (parsed && typeof parsed.pageIndex === 'number') {
      pageIndex = Math.max(0, Math.floor(parsed.pageIndex));
    }
    if (parsed && Array.isArray(parsed.rects)) {
      rects = parsed.rects.filter((r) => Array.isArray(r) && r.length >= 4);
    }
  } catch {
    // Ignore malformed position
  }
  const pageFromLabel = Number(item.data.annotationPageLabel);
  const page =
    Number.isFinite(pageFromLabel) && pageFromLabel >= 1
      ? Math.floor(pageFromLabel)
      : pageIndex + 1;
  const rect = computeBoundingRect(rects);

  return {
    id: `zotero:${item.key}`,
    quoteText: (item.data.annotationText || '').trim(),
    note: (item.data.annotationComment || '').trim(),
    color: item.data.annotationColor || '#ffd400',
    page,
    pageIndex,
    rect,
    rects,
    sortIndex: item.data.annotationSortIndex || buildSortIndex(pageIndex, rect),
    source: 'zotero',
    readOnly: true,
    createdAt: 0,
    updatedAt: 0,
  };
}

export function viewItemToWebviewDto(item: PdfAnnotationViewItem): WebviewAnnotationDto {
  return {
    key: item.id,
    version: 1,
    source: item.source,
    readOnly: item.readOnly,
    data: {
      key: item.id,
      itemType: 'annotation',
      annotationType: 'highlight',
      annotationText: item.quoteText,
      annotationComment: item.note,
      annotationColor: item.color,
      annotationPageLabel: String(item.page),
      annotationSortIndex: item.sortIndex,
      annotationPosition: JSON.stringify({
        pageIndex: item.pageIndex,
        rects: item.rects,
      }),
    },
  };
}

export function formatAnnotationExcerptMarkdown(
  item: Pick<PdfAnnotationViewItem, 'quoteText' | 'note' | 'page'>,
  opts?: { title?: string }
): string {
  const quote = item.quoteText.replace(/\s+/g, ' ').trim();
  const note = item.note.trim();
  const pageSuffix = item.page > 0 ? ` (p. ${item.page})` : '';
  const sourceSuffix = opts?.title?.trim() ? ` — *${opts.title.trim()}*` : '';

  const lines: string[] = [];
  if (quote) {
    lines.push(`> "${quote}"${pageSuffix}${sourceSuffix}`);
  } else if (note) {
    lines.push(`- 批注${pageSuffix}${sourceSuffix}: ${note}`);
  }
  if (quote && note) {
    lines.push(`> 批注: ${note}`);
  }
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

function isSubPath(targetAbs: string, rootAbs: string): string | undefined {
  if (!rootAbs) return undefined;
  const resolvedTarget = path.resolve(targetAbs);
  const resolvedRoot = path.resolve(rootAbs);
  if (resolvedTarget === resolvedRoot) return '';
  if (resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    return normalizePosixPath(path.relative(resolvedRoot, resolvedTarget));
  }
  return undefined;
}

export class AnnotationSyncService {
  constructor(
    private readonly getGateway: () => GatewayRemoteClient,
    private readonly zoteroReadOnly?: ZoteroClient,
    private readonly rectCache: RectCacheStore = new MemoryRectCacheStore(),
    private readonly excerptBridge: typeof createExcerptViaQuote = createExcerptViaQuote
  ) {}

  private async getInfoSafe(): Promise<MaterialsInfoResult | null> {
    try {
      return await this.getGateway().materials.info();
    } catch {
      return null;
    }
  }

  /**
   * 将传入的 pdfPath（绝对路径、materials://、vault:// 或相对路径）解析为本地绝对 fsPath。
   */
  public async resolvePdfFsPath(rawPdfPath: string): Promise<string> {
    const trimmed = rawPdfPath.trim();
    if (!trimmed) {
      throw new Error('pdfPath 不能为空');
    }
    if (/^materials:\/\//i.test(trimmed)) {
      const rel = normalizePosixPath(trimmed.replace(/^materials:\/\/(?:file\/)?/i, ''));
      const info = await this.getInfoSafe();
      if (!info?.materialsRoot) {
        throw new Error('无法解析 materials:// 路径：UniEngine Server 未返回 materialsRoot');
      }
      return path.resolve(info.materialsRoot, rel);
    }
    if (/^vault:\/\//i.test(trimmed)) {
      const rel = normalizePosixPath(trimmed.replace(/^vault:\/\//i, ''));
      const info = await this.getInfoSafe();
      const base = info?.workspaceRoot;
      if (!base) {
        throw new Error('无法解析 vault:// 路径：UniEngine Server 未返回 workspaceRoot');
      }
      return path.resolve(base, rel);
    }
    if (path.isAbsolute(trimmed)) {
      return path.resolve(trimmed);
    }
    const info = await this.getInfoSafe();
    if (info?.materialsRoot) {
      const inMat = path.resolve(info.materialsRoot, trimmed);
      return inMat;
    }
    if (info?.workspaceRoot) {
      return path.resolve(info.workspaceRoot, trimmed);
    }
    return path.resolve(trimmed);
  }

  /**
   * 根据 materialId 定位主 PDF 附件对应的本地绝对路径。
   */
  public async resolvePdfPathByMaterialId(materialId: string): Promise<{
    fsPath: string;
    title: string;
    materialId: string;
  }> {
    const gw = this.getGateway();
    const [detail, info] = await Promise.all([
      gw.materials.get({ id: materialId }),
      this.getInfoSafe(),
    ]);
    if (!detail) {
      throw new Error(`未找到 Material 条目: ${materialId}`);
    }
    const pdfAtt = detail.attachments.find(
      (a) =>
        a.mimeType === 'application/pdf' ||
        String(a.materialsRelPath || a.vaultRelPath || a.label || '')
          .toLowerCase()
          .endsWith('.pdf')
    );
    const matRel = pdfAtt?.materialsRelPath || detail.materialsRelPath;
    const vaultRel = pdfAtt?.vaultRelPath || detail.vaultRelPath;
    const sourceFile =
      typeof detail.customFields?.sourceFilePath === 'string'
        ? detail.customFields.sourceFilePath
        : undefined;

    if (matRel && info?.materialsRoot) {
      return {
        fsPath: path.resolve(info.materialsRoot, matRel),
        title: detail.title,
        materialId: detail.id,
      };
    }
    if (vaultRel && info?.workspaceRoot) {
      return {
        fsPath: path.resolve(info.workspaceRoot, vaultRel),
        title: detail.title,
        materialId: detail.id,
      };
    }
    if (sourceFile) {
      return {
        fsPath: path.resolve(sourceFile),
        title: detail.title,
        materialId: detail.id,
      };
    }
    throw new Error(`文献「${detail.title}」暂无可打开的本地 PDF 路径`);
  }

  public async resolveMaterialForPdf(
    fsPath: string,
    explicitMaterialId?: string
  ): Promise<{
    materialId: string;
    targetAttachmentId?: string;
    title?: string;
  } | null> {
    const gw = this.getGateway();
    const resolvedFs = path.resolve(fsPath);
    const info = await this.getInfoSafe();
    const materialsRel = info?.materialsRoot ? isSubPath(resolvedFs, info.materialsRoot) : undefined;
    const vaultRel = info?.workspaceRoot ? isSubPath(resolvedFs, info.workspaceRoot) : undefined;

    const matchAttachment = (item: MaterialItemRecord): string | undefined => {
      const hit = item.attachments.find(
        (a) =>
          (materialsRel && a.materialsRelPath === materialsRel) ||
          (vaultRel && a.vaultRelPath === vaultRel) ||
          a.sourceUrl === resolvedFs
      );
      return hit?.id;
    };

    if (explicitMaterialId) {
      const detail = await gw.materials.get({ id: explicitMaterialId });
      if (detail) {
        return {
          materialId: detail.id,
          targetAttachmentId: matchAttachment(detail),
          title: detail.title,
        };
      }
    }

    const items = await gw.materials.list({ limit: 500 });
    for (const item of items) {
      if (
        (materialsRel && item.materialsRelPath === materialsRel) ||
        (vaultRel && item.vaultRelPath === vaultRel) ||
        item.customFields?.sourceFilePath === resolvedFs
      ) {
        return {
          materialId: item.id,
          targetAttachmentId: matchAttachment(item),
          title: item.title,
        };
      }
      const attId = matchAttachment(item);
      if (attId) {
        return {
          materialId: item.id,
          targetAttachmentId: attId,
          title: item.title,
        };
      }
    }
    return null;
  }

  public async ensureMaterialForPdf(
    session: PdfAnnotationSession
  ): Promise<{ materialId: string; targetAttachmentId?: string }> {
    const existing = await this.resolveMaterialForPdf(session.fsPath, session.materialId);
    if (existing) {
      session.materialId = existing.materialId;
      session.targetAttachmentId = existing.targetAttachmentId;
      if (existing.title && !session.title) {
        session.title = existing.title;
      }
      return {
        materialId: existing.materialId,
        targetAttachmentId: existing.targetAttachmentId,
      };
    }

    const gw = this.getGateway();
    const info = await this.getInfoSafe();
    const resolvedFs = path.resolve(session.fsPath);
    const materialsRel = info?.materialsRoot ? isSubPath(resolvedFs, info.materialsRoot) : undefined;
    const vaultRel = info?.workspaceRoot ? isSubPath(resolvedFs, info.workspaceRoot) : undefined;

    const payload = materialsRel
      ? `materials://${materialsRel}`
      : vaultRel
        ? `vault://${vaultRel}`
        : resolvedFs;

    const ingested = await gw.materials.ingest({
      sourceType: 'file',
      payload,
      title: session.title || path.basename(resolvedFs, '.pdf'),
      assetType: 'pdf',
      meta: {
        sourceFilePath: resolvedFs,
      },
    });
    session.materialId = ingested.item.id;
    session.targetAttachmentId = ingested.item.attachments[0]?.id;
    return {
      materialId: ingested.item.id,
      targetAttachmentId: session.targetAttachmentId,
    };
  }

  public async loadAnnotations(session: PdfAnnotationSession): Promise<PdfAnnotationViewItem[]> {
    const items: PdfAnnotationViewItem[] = [];
    let gatewayOnline = false;

    try {
      const resolved = await this.resolveMaterialForPdf(session.fsPath, session.materialId);
      gatewayOnline = true;
      if (resolved) {
        session.materialId = resolved.materialId;
        session.targetAttachmentId = resolved.targetAttachmentId;
        if (resolved.title) {
          session.title = resolved.title;
        }
        const recs = await this.getGateway().materials.listAnnotations({
          materialId: resolved.materialId,
          limit: 500,
        });
        for (const rec of recs) {
          items.push(materialAnnotationToViewItem(rec, this.rectCache));
        }
      }
      session.synced = true;
      session.syncSource = 'materials';
    } catch {
      session.synced = false;
      session.syncSource = 'local';
    }

    // Optional read-only Zotero annotations merge ONLY if the PDF is inside zoteroDataDir and Zotero is reachable
    if (this.zoteroReadOnly) {
      const attKey = this.zoteroReadOnly.detectAttachmentKeyFromPath(session.fsPath);
      if (attKey) {
        try {
          const zAnns = await this.zoteroReadOnly.getAttachmentAnnotationsReadOnly(attKey, 1500);
          const existingFingerprints = new Set(
            items.map((a) => `${a.page}:${a.quoteText.toLowerCase()}:${a.note.toLowerCase()}`)
          );
          let mergedZotero = false;
          for (const zAnn of zAnns) {
            const viewAnn = zoteroAnnotationToViewItem(zAnn);
            const fp = `${viewAnn.page}:${viewAnn.quoteText.toLowerCase()}:${viewAnn.note.toLowerCase()}`;
            if (!existingFingerprints.has(fp)) {
              items.push(viewAnn);
              mergedZotero = true;
            }
          }
          if (mergedZotero && !gatewayOnline) {
            session.synced = true;
            session.syncSource = 'zotero-readonly';
          }
        } catch {
          // Silently ignore Zotero offline / unreachable
        }
      }
    }

    items.sort((a, b) => a.sortIndex.localeCompare(b.sortIndex));
    session.annotations = items;
    return items;
  }

  public async createAnnotation(
    session: PdfAnnotationSession,
    input: CreatePdfAnnotationInput
  ): Promise<PdfAnnotationViewItem> {
    const quoteText = (input.quoteText ?? '').trim();
    const note = (input.note ?? '').trim();
    if (!quoteText && !note) {
      throw new Error('批注文本或笔记内容不能同时为空');
    }

    const { materialId, targetAttachmentId } = await this.ensureMaterialForPdf(session);
    const page = Math.max(1, Math.floor(input.pageIndex) + 1);
    const boundingRect = computeBoundingRect(input.rects);
    const locator: MaterialAnnotationLocator = {
      page,
      ...(quoteText ? { quoteText } : {}),
      ...(boundingRect ? { rect: boundingRect } : {}),
    };

    const record = await this.getGateway().materials.annotate({
      materialId,
      targetAttachmentId,
      quoteText: quoteText || undefined,
      note: note || undefined,
      locator,
      color: input.color || '#ffd400',
    });

    if (input.rects.length > 0) {
      await this.rectCache.set(record.id, input.rects);
    }

    // Fallback QuoteSubengine excerpt bridge if backend did not attach quoteExcerptId
    if (!record.quoteExcerptId && quoteText) {
      void this.excerptBridge({
        paper: {
          title: session.title || path.basename(session.fsPath, '.pdf'),
          sourceKey: materialId,
        },
        quoteText,
        note: note || undefined,
        page: String(page),
        color: input.color || '#ffd400',
        locator: record.id,
      });
    }

    const viewItem = materialAnnotationToViewItem(record, this.rectCache);
    if (input.sortIndex) {
      viewItem.sortIndex = input.sortIndex;
    }
    session.synced = true;
    session.syncSource = 'materials';
    session.annotations = [...session.annotations, viewItem].sort((a, b) =>
      a.sortIndex.localeCompare(b.sortIndex)
    );
    return viewItem;
  }

  public async updateAnnotation(
    session: PdfAnnotationSession,
    annotationId: string,
    patch: UpdatePdfAnnotationInput
  ): Promise<PdfAnnotationViewItem> {
    const existing = session.annotations.find((a) => a.id === annotationId);
    if (!existing) {
      throw new Error(`未找到批注: ${annotationId}`);
    }
    if (existing.readOnly) {
      throw new Error('Zotero 只读回显批注不支持原地修改，请在 Zotero 或 UniMaterials 中管理');
    }

    const { materialId, targetAttachmentId } = await this.ensureMaterialForPdf(session);
    const nextNote = patch.note !== undefined ? patch.note.trim() : existing.note;
    const nextColor = patch.color !== undefined ? patch.color : existing.color;
    const quoteText = existing.quoteText;

    if (!quoteText && !nextNote) {
      throw new Error('批注文本与笔记不能同时为空');
    }

    const locator: MaterialAnnotationLocator = {
      page: existing.page,
      ...(quoteText ? { quoteText } : {}),
      ...(existing.rect ? { rect: existing.rect } : {}),
    };

    const gw = this.getGateway();
    const created = await gw.materials.annotate({
      materialId,
      targetAttachmentId,
      quoteText: quoteText || undefined,
      note: nextNote || undefined,
      locator,
      color: nextColor,
    });

    if (existing.rects.length > 0) {
      await this.rectCache.set(created.id, existing.rects);
    }
    await gw.materials.deleteAnnotation({ annotationId });
    await this.rectCache.delete(annotationId);

    const updatedView = materialAnnotationToViewItem(created, this.rectCache);
    updatedView.sortIndex = existing.sortIndex;
    session.annotations = session.annotations
      .map((a) => (a.id === annotationId ? updatedView : a))
      .sort((a, b) => a.sortIndex.localeCompare(b.sortIndex));

    return updatedView;
  }

  public async deleteAnnotation(
    session: PdfAnnotationSession,
    annotationId: string
  ): Promise<void> {
    const existing = session.annotations.find((a) => a.id === annotationId);
    if (existing?.readOnly) {
      throw new Error('Zotero 只读回显批注不能从 UniPapers 删除');
    }

    await this.getGateway().materials.deleteAnnotation({ annotationId });
    await this.rectCache.delete(annotationId);
    session.annotations = session.annotations.filter((a) => a.id !== annotationId);
  }

  public async exportAnnotationsProduct(
    session: PdfAnnotationSession,
    format: 'markdown' | 'json' | 'both' = 'both'
  ): Promise<MaterialExportAnnotationsResult> {
    if (!session.materialId) {
      const resolved = await this.resolveMaterialForPdf(session.fsPath, session.materialId);
      if (resolved) {
        session.materialId = resolved.materialId;
        session.targetAttachmentId = resolved.targetAttachmentId;
      }
    }

    const info = await this.getInfoSafe();
    const resolvedFs = path.resolve(session.fsPath);
    const materialsRel = info?.materialsRoot ? isSubPath(resolvedFs, info.materialsRoot) : undefined;
    const vaultRel = info?.workspaceRoot ? isSubPath(resolvedFs, info.workspaceRoot) : undefined;
    const pdfPath = materialsRel || vaultRel;

    if (!session.materialId && !pdfPath) {
      throw new Error('当前 PDF 尚未在 UniMaterials 中产生批注记录，请先创建至少一条批注后再导出产物');
    }

    return await this.getGateway().materials.exportAnnotationsProduct({
      ...(session.materialId ? { materialId: session.materialId } : {}),
      ...(!session.materialId && pdfPath ? { pdfPath } : {}),
      format,
    });
  }
}
