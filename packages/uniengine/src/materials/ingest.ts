/**
 * UniMaterials — 统一摄取管线（Ingest / Folder Import / Zotero Sync / Product Exports）
 *
 * 严格遵循副作用边界：零 `node:fs` 导入、零裸 `fetch` 导入。
 * 所有磁盘读写走 `VaultKernel` 或宿主注入的 `writeProductFile`；
 * 所有网络请求走 `WebKernel` / `QuoteSubengine`；
 * Zotero 同步复用 `ZoteroLocalAdapter` / 注入 `ZoteroPaperSource`。
 */
import { ZoteroLocalAdapter, type ZoteroPaperSource } from '../dataset/zoteroAdapter.js';
import { computeSha256, sha256Hex, type EngineKernels } from '../kernels/index.js';
import {
  buildCiteKey,
  extractArxivId,
  formatPaperCitation,
  normalizeDoi,
  parseYear,
  stripArxivVersion,
  type QuotePaperInput,
  type QuoteSubengine,
} from '../quote/index.js';
import {
  computeMaterialCanonicalHash,
  MaterialsStore,
  normalizeCreators,
} from './store.js';
import type {
  MaterialAssetType,
  MaterialCreator,
  MaterialExportAnnotationsInput,
  MaterialExportAnnotationsResult,
  MaterialExportBibliographyInput,
  MaterialExportBibliographyResult,
  MaterialImportFolderInput,
  MaterialImportFolderResult,
  MaterialIngestInput,
  MaterialIngestResult,
  MaterialItemRecord,
  MaterialStorageAdapter,
  MaterialSyncZoteroInput,
  MaterialSyncZoteroResult,
  MaterialTriageStatus,
  ProductFileWriter,
} from './types.js';

const EXT_ASSET_MAP: Record<string, { assetType: MaterialAssetType; mimeType: string }> = {
  '.pdf': { assetType: 'pdf', mimeType: 'application/pdf' },
  '.png': { assetType: 'image', mimeType: 'image/png' },
  '.jpg': { assetType: 'image', mimeType: 'image/jpeg' },
  '.jpeg': { assetType: 'image', mimeType: 'image/jpeg' },
  '.gif': { assetType: 'image', mimeType: 'image/gif' },
  '.webp': { assetType: 'image', mimeType: 'image/webp' },
  '.svg': { assetType: 'image', mimeType: 'image/svg+xml' },
  '.bmp': { assetType: 'image', mimeType: 'image/bmp' },
  '.avif': { assetType: 'image', mimeType: 'image/avif' },
  '.mp4': { assetType: 'video', mimeType: 'video/mp4' },
  '.mov': { assetType: 'video', mimeType: 'video/quicktime' },
  '.webm': { assetType: 'video', mimeType: 'video/webm' },
  '.mkv': { assetType: 'video', mimeType: 'video/x-matroska' },
  '.mp3': { assetType: 'audio', mimeType: 'audio/mpeg' },
  '.wav': { assetType: 'audio', mimeType: 'audio/wav' },
  '.flac': { assetType: 'audio', mimeType: 'audio/flac' },
  '.ogg': { assetType: 'audio', mimeType: 'audio/ogg' },
  '.m4a': { assetType: 'audio', mimeType: 'audio/mp4' },
  '.html': { assetType: 'webpage', mimeType: 'text/html' },
  '.htm': { assetType: 'webpage', mimeType: 'text/html' },
  '.mhtml': { assetType: 'webpage', mimeType: 'multipart/related' },
  '.ts': { assetType: 'code', mimeType: 'text/typescript' },
  '.tsx': { assetType: 'code', mimeType: 'text/tsx' },
  '.js': { assetType: 'code', mimeType: 'text/javascript' },
  '.jsx': { assetType: 'code', mimeType: 'text/jsx' },
  '.mjs': { assetType: 'code', mimeType: 'text/javascript' },
  '.cjs': { assetType: 'code', mimeType: 'text/javascript' },
  '.py': { assetType: 'code', mimeType: 'text/x-python' },
  '.rs': { assetType: 'code', mimeType: 'text/rust' },
  '.go': { assetType: 'code', mimeType: 'text/x-go' },
  '.java': { assetType: 'code', mimeType: 'text/x-java-source' },
  '.c': { assetType: 'code', mimeType: 'text/x-c' },
  '.cpp': { assetType: 'code', mimeType: 'text/x-c++' },
  '.h': { assetType: 'code', mimeType: 'text/x-c' },
  '.sh': { assetType: 'code', mimeType: 'application/x-sh' },
  '.sql': { assetType: 'code', mimeType: 'application/sql' },
  '.json': { assetType: 'code', mimeType: 'application/json' },
  '.yaml': { assetType: 'code', mimeType: 'application/yaml' },
  '.yml': { assetType: 'code', mimeType: 'application/yaml' },
  '.md': { assetType: 'document', mimeType: 'text/markdown' },
  '.markdown': { assetType: 'document', mimeType: 'text/markdown' },
  '.txt': { assetType: 'document', mimeType: 'text/plain' },
  '.tex': { assetType: 'document', mimeType: 'application/x-tex' },
  '.docx': {
    assetType: 'document',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  },
  '.doc': { assetType: 'document', mimeType: 'application/msword' },
  '.rtf': { assetType: 'document', mimeType: 'application/rtf' },
  '.odt': { assetType: 'document', mimeType: 'application/vnd.oasis.opendocument.text' },
  '.um': { assetType: 'document', mimeType: 'application/x-unimap' },
  '.olook': { assetType: 'document', mimeType: 'application/x-unimap' },
  '.ttf': { assetType: 'font', mimeType: 'font/ttf' },
  '.otf': { assetType: 'font', mimeType: 'font/otf' },
  '.woff': { assetType: 'font', mimeType: 'font/woff' },
  '.woff2': { assetType: 'font', mimeType: 'font/woff2' },
  '.zip': { assetType: 'archive', mimeType: 'application/zip' },
  '.tar': { assetType: 'archive', mimeType: 'application/x-tar' },
  '.gz': { assetType: 'archive', mimeType: 'application/gzip' },
  '.7z': { assetType: 'archive', mimeType: 'application/x-7z-compressed' },
  '.rar': { assetType: 'archive', mimeType: 'application/vnd.rar' },
};

export function inferAssetFromPath(filePath: string): {
  assetType: MaterialAssetType;
  mimeType: string;
} {
  const clean = filePath.split('?')[0] ?? filePath;
  const dot = clean.lastIndexOf('.');
  if (dot >= 0) {
    const ext = clean.slice(dot).toLowerCase();
    if (ext in EXT_ASSET_MAP) {
      return EXT_ASSET_MAP[ext]!;
    }
  }
  return { assetType: 'other', mimeType: 'application/octet-stream' };
}

export function assertSafeProductRelPath(relPath: string): string {
  const trimmed = relPath.trim();
  if (!trimmed) {
    throw new Error('安全错误：outRelPath 不能为空');
  }
  if (trimmed.includes('\0')) {
    throw new Error(`安全错误：outRelPath 包含非法空字符 (${relPath})`);
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new Error(`安全错误：outRelPath 必须为相对 productRoot 的路径，禁止绝对路径 (${relPath})`);
  }
  const posix = trimmed.replace(/\\/g, '/');
  const parts = posix.split('/').filter((seg) => seg && seg !== '.');
  if (parts.length === 0 || parts.some((seg) => seg === '..')) {
    throw new Error(`安全错误：outRelPath 不允许包含 ".." 目录穿越 (${relPath})`);
  }
  return parts.join('/');
}

function slugifyFilename(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (cleaned || 'material').slice(0, 64);
}

// ---------- BibTeX / RIS 纯函数解析 ----------

export interface ParsedBibEntry {
  entryType: string;
  citeKey: string;
  title: string;
  authors: string[];
  year?: number;
  venue?: string;
  doi?: string;
  arxivId?: string;
  url?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  publisher?: string;
  abstract?: string;
  tags: string[];
}

function stripOuterDelimiters(val: string): string {
  let s = val.trim();
  if (s.startsWith('{') && s.endsWith('}')) {
    s = s.slice(1, -1);
  } else if (s.startsWith('"') && s.endsWith('"')) {
    s = s.slice(1, -1);
  }
  return s.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
}

export function parseBibtexEntries(raw: string): ParsedBibEntry[] {
  const entries: ParsedBibEntry[] = [];
  const text = raw.trim();
  let i = 0;

  while (i < text.length) {
    const atIdx = text.indexOf('@', i);
    if (atIdx === -1) break;
    const headerMatch = text.slice(atIdx + 1).match(/^([a-zA-Z]+)\s*([{(])/);
    if (!headerMatch) {
      i = atIdx + 1;
      continue;
    }
    const entryType = headerMatch[1]!.toLowerCase();
    const openChar = headerMatch[2]!;
    const closeChar = openChar === '{' ? '}' : ')';
    const bodyStart = atIdx + 1 + headerMatch[0].length;

    let depth = 1;
    let inQuote = false;
    let j = bodyStart;
    while (j < text.length && depth > 0) {
      const ch = text[j]!;
      const prev = j > 0 ? text[j - 1]! : '';
      if (ch === '"' && prev !== '\\') {
        inQuote = !inQuote;
      } else if (!inQuote) {
        if (ch === openChar) depth += 1;
        else if (ch === closeChar) depth -= 1;
      }
      j += 1;
    }
    const body = text.slice(bodyStart, depth === 0 ? j - 1 : j).trim();
    i = j;

    if (entryType === 'comment' || entryType === 'preamble' || entryType === 'string') {
      continue;
    }

    const firstComma = body.indexOf(',');
    if (firstComma === -1) continue;
    const citeKey = body.slice(0, firstComma).trim();
    const fieldsRaw = body.slice(firstComma + 1);

    const fields: Record<string, string> = {};
    let k = 0;
    while (k < fieldsRaw.length) {
      while (k < fieldsRaw.length && /[\s,]/.test(fieldsRaw[k]!)) k += 1;
      if (k >= fieldsRaw.length) break;
      const eqIdx = fieldsRaw.indexOf('=', k);
      if (eqIdx === -1) break;
      const fieldName = fieldsRaw.slice(k, eqIdx).trim().toLowerCase();
      let vIdx = eqIdx + 1;
      while (vIdx < fieldsRaw.length && /\s/.test(fieldsRaw[vIdx]!)) vIdx += 1;
      if (vIdx >= fieldsRaw.length) break;

      let valueStr = '';
      if (fieldsRaw[vIdx] === '{') {
        let bDepth = 0;
        const start = vIdx;
        while (vIdx < fieldsRaw.length) {
          if (fieldsRaw[vIdx] === '{') bDepth += 1;
          else if (fieldsRaw[vIdx] === '}') {
            bDepth -= 1;
            if (bDepth === 0) {
              vIdx += 1;
              break;
            }
          }
          vIdx += 1;
        }
        valueStr = fieldsRaw.slice(start, vIdx);
      } else if (fieldsRaw[vIdx] === '"') {
        const start = vIdx;
        vIdx += 1;
        while (vIdx < fieldsRaw.length) {
          if (fieldsRaw[vIdx] === '"' && fieldsRaw[vIdx - 1] !== '\\') {
            vIdx += 1;
            break;
          }
          vIdx += 1;
        }
        valueStr = fieldsRaw.slice(start, vIdx);
      } else {
        const start = vIdx;
        while (vIdx < fieldsRaw.length && fieldsRaw[vIdx] !== ',') vIdx += 1;
        valueStr = fieldsRaw.slice(start, vIdx);
      }

      if (fieldName) {
        fields[fieldName] = stripOuterDelimiters(valueStr);
      }
      k = vIdx;
    }

    const title = fields.title || citeKey;
    if (!title) continue;

    const authors = fields.author
      ? fields.author
          .split(/\s+and\s+/i)
          .map((a) => {
            const trimmed = a.trim();
            if (trimmed.includes(',')) {
              const [last, ...rest] = trimmed.split(',');
              return `${rest.join(' ').trim()} ${last!.trim()}`.trim();
            }
            return trimmed;
          })
          .filter(Boolean)
      : [];

    const keywords = fields.keywords
      ? fields.keywords
          .split(/[,;]/)
          .map((t) => t.trim())
          .filter(Boolean)
      : [];

    const doi = fields.doi ? normalizeDoi(fields.doi) ?? fields.doi : undefined;
    const arxivRaw = fields.eprint || (fields.arxivid ? fields.arxivid : undefined);
    const arxivId = arxivRaw
      ? stripArxivVersion(extractArxivId(arxivRaw) ?? arxivRaw)
      : undefined;

    entries.push({
      entryType,
      citeKey,
      title,
      authors,
      year: parseYear(fields.year),
      venue: fields.journal || fields.booktitle || fields.howpublished || undefined,
      doi,
      arxivId,
      url: fields.url || (doi ? `https://doi.org/${doi}` : undefined),
      volume: fields.volume || undefined,
      issue: fields.number || undefined,
      pages: fields.pages || undefined,
      publisher: fields.publisher || undefined,
      abstract: fields.abstract || undefined,
      tags: keywords,
    });
  }

  return entries;
}

export function parseRisEntries(raw: string): ParsedBibEntry[] {
  const lines = raw.split(/\r?\n/);
  const entries: ParsedBibEntry[] = [];
  let current: {
    ty?: string;
    titles: string[];
    authors: string[];
    year?: number;
    venues: string[];
    doi?: string;
    url?: string;
    volume?: string;
    issue?: string;
    sp?: string;
    ep?: string;
    publisher?: string;
    abstracts: string[];
    tags: string[];
  } | null = null;

  const ensure = () => {
    if (!current) {
      current = {
        titles: [],
        authors: [],
        venues: [],
        abstracts: [],
        tags: [],
      };
    }
    return current;
  };

  const flush = () => {
    if (!current) return;
    const title = current.titles[0];
    if (title) {
      const ty = (current.ty ?? 'JOUR').toUpperCase();
      const entryType =
        ty === 'CONF' || ty === 'CPAPER'
          ? 'inproceedings'
          : ty === 'BOOK'
            ? 'book'
            : 'article';
      const pages =
        current.sp && current.ep
          ? `${current.sp}-${current.ep}`
          : current.sp || current.ep || undefined;
      const doi = current.doi ? normalizeDoi(current.doi) ?? current.doi : undefined;
      const citeKey = buildCiteKey({
        title,
        authors: current.authors,
        year: current.year,
      });
      entries.push({
        entryType,
        citeKey,
        title,
        authors: current.authors,
        year: current.year,
        venue: current.venues[0],
        doi,
        url: current.url || (doi ? `https://doi.org/${doi}` : undefined),
        volume: current.volume,
        issue: current.issue,
        pages,
        publisher: current.publisher,
        abstract: current.abstracts.join(' ').trim() || undefined,
        tags: Array.from(new Set(current.tags)),
      });
    }
    current = null;
  };

  for (const line of lines) {
    const match = line.match(/^([A-Z0-9]{2})\s{1,2}-\s?(.*)$/);
    if (!match) continue;
    const tag = match[1]!;
    const val = match[2]!.trim();

    if (tag === 'TY') {
      flush();
      ensure().ty = val;
      continue;
    }
    if (tag === 'ER') {
      flush();
      continue;
    }

    const rec = ensure();
    switch (tag) {
      case 'TI':
      case 'T1':
        if (val) rec.titles.push(val);
        break;
      case 'AU':
      case 'A1':
        if (val) {
          if (val.includes(',')) {
            const [last, ...rest] = val.split(',');
            rec.authors.push(`${rest.join(' ').trim()} ${last!.trim()}`.trim());
          } else {
            rec.authors.push(val);
          }
        }
        break;
      case 'PY':
      case 'Y1':
        if (rec.year === undefined) rec.year = parseYear(val);
        break;
      case 'JO':
      case 'JF':
      case 'T2':
      case 'BT':
        if (val) rec.venues.push(val);
        break;
      case 'DO':
        if (val) rec.doi = val;
        break;
      case 'UR':
      case 'L1':
        if (val && !rec.url) rec.url = val;
        break;
      case 'VL':
        if (val) rec.volume = val;
        break;
      case 'IS':
        if (val) rec.issue = val;
        break;
      case 'SP':
        if (val) rec.sp = val;
        break;
      case 'EP':
        if (val) rec.ep = val;
        break;
      case 'PB':
        if (val) rec.publisher = val;
        break;
      case 'AB':
      case 'N2':
        if (val) rec.abstracts.push(val);
        break;
      case 'KW':
        if (val) rec.tags.push(val);
        break;
    }
  }
  flush();
  return entries;
}

function itemToQuotePaperInput(item: MaterialItemRecord): QuotePaperInput {
  const cf = item.customFields ?? {};
  return {
    title: item.title,
    authors: item.creators.map((c) => c.name),
    year: item.year,
    venue: item.venue,
    itemType: typeof cf.itemType === 'string' ? cf.itemType : undefined,
    doi: item.doi,
    arxivId: item.arxivId,
    url: item.sourceUrl,
    abstract: typeof cf.abstract === 'string' ? cf.abstract : undefined,
    citeKey: typeof cf.citeKey === 'string' ? cf.citeKey : undefined,
    volume: typeof cf.volume === 'string' ? cf.volume : undefined,
    issue: typeof cf.issue === 'string' ? cf.issue : undefined,
    pages: typeof cf.pages === 'string' ? cf.pages : undefined,
    publisher: typeof cf.publisher === 'string' ? cf.publisher : undefined,
    tags: item.tags.map((t) => t.name),
  };
}

function formatItemRis(item: MaterialItemRecord): string {
  const cf = item.customFields ?? {};
  const itemType = String(cf.itemType ?? '').toLowerCase();
  const ty =
    itemType.includes('conference') || itemType.includes('proceeding')
      ? 'CONF'
      : itemType === 'book'
        ? 'BOOK'
        : 'JOUR';
  const lines: string[] = [`TY  - ${ty}`, `TI  - ${item.title}`];
  for (const c of item.creators) {
    lines.push(`AU  - ${c.name}`);
  }
  if (item.year !== undefined) lines.push(`PY  - ${item.year}`);
  if (item.venue) lines.push(`JO  - ${item.venue}`);
  if (typeof cf.volume === 'string' && cf.volume) lines.push(`VL  - ${cf.volume}`);
  if (typeof cf.issue === 'string' && cf.issue) lines.push(`IS  - ${cf.issue}`);
  if (typeof cf.pages === 'string' && cf.pages) {
    const [sp, ep] = cf.pages.split(/[-–]+/);
    if (sp?.trim()) lines.push(`SP  - ${sp.trim()}`);
    if (ep?.trim()) lines.push(`EP  - ${ep.trim()}`);
  }
  if (typeof cf.publisher === 'string' && cf.publisher) {
    lines.push(`PB  - ${cf.publisher}`);
  }
  if (item.doi) lines.push(`DO  - ${item.doi}`);
  if (item.sourceUrl) lines.push(`UR  - ${item.sourceUrl}`);
  if (typeof cf.abstract === 'string' && cf.abstract) {
    lines.push(`AB  - ${cf.abstract.replace(/\r?\n/g, ' ')}`);
  }
  for (const tag of item.tags) {
    lines.push(`KW  - ${tag.name}`);
  }
  lines.push('ER  - ');
  return lines.join('\n');
}

function formatItemCslJson(item: MaterialItemRecord): Record<string, unknown> {
  const cf = item.customFields ?? {};
  const itemType = String(cf.itemType ?? '').toLowerCase();
  const cslType =
    itemType.includes('conference') || itemType.includes('proceeding')
      ? 'paper-conference'
      : itemType === 'book'
        ? 'book'
        : item.assetType === 'webpage'
          ? 'webpage'
          : 'article-journal';
  const authors = item.creators.map((c) => {
    const parts = c.name.trim().split(/\s+/);
    if (parts.length >= 2) {
      return {
        given: parts.slice(0, -1).join(' '),
        family: parts[parts.length - 1]!,
      };
    }
    return { literal: c.name };
  });
  const obj: Record<string, unknown> = {
    id: (typeof cf.citeKey === 'string' && cf.citeKey) || item.id,
    type: cslType,
    title: item.title,
  };
  if (authors.length > 0) obj.author = authors;
  if (item.year !== undefined) obj.issued = { 'date-parts': [[item.year]] };
  if (item.venue) obj['container-title'] = item.venue;
  if (item.doi) obj.DOI = item.doi;
  if (item.sourceUrl) obj.URL = item.sourceUrl;
  if (typeof cf.volume === 'string' && cf.volume) obj.volume = cf.volume;
  if (typeof cf.issue === 'string' && cf.issue) obj.issue = cf.issue;
  if (typeof cf.pages === 'string' && cf.pages) obj.page = cf.pages;
  if (typeof cf.publisher === 'string' && cf.publisher) obj.publisher = cf.publisher;
  if (typeof cf.abstract === 'string' && cf.abstract) obj.abstract = cf.abstract;
  return obj;
}

// ---------- Ingest / Export / Sync 管线 ----------

export class MaterialsPipeline {
  constructor(
    private readonly kernels: EngineKernels,
    private readonly store: MaterialsStore,
    private readonly quote?: QuoteSubengine,
    private readonly writeProductFile?: ProductFileWriter,
    private readonly zoteroAdapter?: ZoteroPaperSource,
    private readonly materialStorage?: MaterialStorageAdapter
  ) {}

  private requireProductWriter(): ProductFileWriter {
    if (!this.writeProductFile) {
      throw new Error('MaterialsSubengine 未配置 writeProductFile 写入器，无法导出至 productRoot');
    }
    return this.writeProductFile;
  }

  private applyTagsAndCollection(
    item: MaterialItemRecord,
    tags?: string[],
    collectionId?: string
  ): MaterialItemRecord {
    let current = item;
    if (tags && tags.length > 0) {
      current = this.store.tagAssign({
        itemId: current.id,
        tagIdsOrSlugs: tags,
        createIfMissing: true,
      });
    }
    if (collectionId) {
      this.store.collectionAddItems({
        collectionId,
        itemIds: [current.id],
      });
      current = this.store.get(current.id) ?? current;
    }
    return current;
  }

  private findClusterMatches(
    canonicalHash: string | null | undefined,
    excludeId: string
  ): MaterialItemRecord[] {
    if (!canonicalHash) return [];
    return this.store
      .findItemsByCanonicalHash(canonicalHash)
      .filter((n) => n.id !== excludeId)
      .map((n) => this.store.hydrateItem(n));
  }

  public upsertPaperMaterial(
    paperInput: QuotePaperInput & { partial?: boolean; resolveError?: string },
    opts: {
      triageStatus?: MaterialTriageStatus;
      tags?: string[];
      collectionId?: string;
      sourceKey?: string;
      customFields?: Record<string, unknown>;
    } = {}
  ): { item: MaterialItemRecord; created: boolean; deduplicated: boolean } {
    const creators = normalizeCreators(paperInput.authors);
    const year = parseYear(paperInput.year, paperInput.date);
    const doi = paperInput.doi ? normalizeDoi(paperInput.doi) ?? paperInput.doi.trim() : undefined;
    const arxivId = paperInput.arxivId
      ? stripArxivVersion(extractArxivId(paperInput.arxivId) ?? paperInput.arxivId.trim())
      : undefined;
    const canonicalHash = computeMaterialCanonicalHash({
      assetType: 'paper',
      title: paperInput.title,
      creators,
      year,
      doi,
      arxivId,
    });

    const sourceKey = opts.sourceKey ?? paperInput.sourceKey;
    const legacyRef =
      typeof opts.customFields?.legacyRef === 'string'
        ? opts.customFields.legacyRef
        : undefined;

    const existing =
      this.store.findItemByDoiOrArxiv(doi, arxivId) ??
      (sourceKey ? this.store.findItemBySourceKey(sourceKey) : null) ??
      (legacyRef ? this.store.findItemByLegacyRef(legacyRef) : null) ??
      this.store.findItemsByCanonicalHash(canonicalHash)[0] ??
      null;

    let quotePaperId: string | undefined;
    if (this.quote) {
      const qp = this.quote.upsertPaper({
        ...paperInput,
        doi,
        arxivId,
        year,
        sourceKey,
      });
      quotePaperId = qp.id;
    }

    const customFields: Record<string, unknown> = {
      ...(paperInput.extra ?? {}),
      ...(opts.customFields ?? {}),
    };
    if (paperInput.itemType) customFields.itemType = paperInput.itemType;
    if (paperInput.citeKey) customFields.citeKey = paperInput.citeKey;
    if (paperInput.abstract) customFields.abstract = paperInput.abstract;
    if (paperInput.volume) customFields.volume = paperInput.volume;
    if (paperInput.issue) customFields.issue = paperInput.issue;
    if (paperInput.pages) customFields.pages = paperInput.pages;
    if (paperInput.publisher) customFields.publisher = paperInput.publisher;
    if (paperInput.pdfUrl) customFields.pdfUrl = paperInput.pdfUrl;
    if (sourceKey) customFields.sourceKey = sourceKey;
    if (paperInput.partial) customFields.partial = true;
    if (paperInput.resolveError) customFields.resolveError = paperInput.resolveError;

    const mergedTags = Array.from(
      new Set([...(paperInput.tags ?? []), ...(opts.tags ?? [])])
    );

    const upserted = this.store.upsertItem({
      existingId: existing?.id,
      assetType: 'paper',
      title: paperInput.title,
      triageStatus: opts.triageStatus ?? 'inbox',
      creators,
      year,
      venue: paperInput.venue,
      doi,
      arxivId,
      sourceUrl:
        paperInput.url ??
        (doi ? `https://doi.org/${doi}` : arxivId ? `https://arxiv.org/abs/${arxivId}` : undefined),
      canonicalHash,
      quotePaperId,
      customFields,
    });

    const item = this.applyTagsAndCollection(upserted.item, mergedTags, opts.collectionId);
    return {
      item,
      created: upserted.created,
      deduplicated: !upserted.created,
    };
  }

  public async ingest(input: MaterialIngestInput): Promise<MaterialIngestResult> {
    const payload = typeof input.payload === 'string' ? input.payload : '';
    switch (input.sourceType) {
      case 'doi':
        return await this.ingestDoi(input, payload);
      case 'arxiv':
        return await this.ingestArxiv(input, payload);
      case 'bibtex':
        return this.ingestBibtex(input, payload);
      case 'ris':
        return this.ingestRis(input, payload);
      case 'file':
        return this.ingestFile(input, payload);
      case 'url':
        return await this.ingestUrl(input, payload);
      case 'text':
        return this.ingestText(input, payload);
      case 'zotero': {
        let zOpts: MaterialSyncZoteroInput = {};
        if (payload.trim().startsWith('{')) {
          try {
            zOpts = JSON.parse(payload) as MaterialSyncZoteroInput;
          } catch {
            // ignore
          }
        } else if (payload.trim()) {
          zOpts = { collection: payload.trim() };
        }
        const synced = await this.syncZotero(zOpts);
        if (synced.items.length === 0) {
          throw new Error('Zotero 同步未返回任何文献条目');
        }
        return {
          item: synced.items[0]!,
          items: synced.items,
          created: synced.createdCount > 0,
          deduplicated: synced.updatedCount > 0 && synced.createdCount === 0,
          clusterMatches: [],
        };
      }
      default:
        throw new Error(`不支持的 sourceType: ${String(input.sourceType)}`);
    }
  }

  private async ingestDoi(
    input: MaterialIngestInput,
    rawPayload: string
  ): Promise<MaterialIngestResult> {
    let parsedJson: Record<string, unknown> | undefined;
    let doiCandidate = rawPayload.trim();
    if (doiCandidate.startsWith('{')) {
      try {
        parsedJson = JSON.parse(doiCandidate) as Record<string, unknown>;
        if (typeof parsedJson.doi === 'string') {
          doiCandidate = parsedJson.doi;
        }
      } catch {
        // treat as raw string
      }
    }
    const doi = normalizeDoi(doiCandidate);
    if (!doi) {
      throw new Error(`无效的 DOI: ${rawPayload}`);
    }

    const fallbackTitle =
      input.title?.trim() ||
      (typeof input.meta?.title === 'string' ? input.meta.title.trim() : '') ||
      (typeof parsedJson?.title === 'string' ? parsedJson.title.trim() : '');

    let paperInput: QuotePaperInput | undefined;
    let warning: string | undefined;

    if (this.quote) {
      try {
        paperInput = await this.store.quote!.resolveDoi(doi);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        warning = `DOI 在线解析失败，已使用离线元数据回退 (${msg})`;
      }
    } else {
      try {
        const data = await this.kernels.web.getJson<{ message?: Record<string, unknown> }>(
          `https://api.crossref.org/works/${encodeURIComponent(doi)}`
        );
        const w = data.message ?? (data as unknown as Record<string, unknown>);
        const titles = Array.isArray(w.title) ? (w.title as string[]) : [];
        paperInput = {
          title: titles[0] || fallbackTitle || `DOI:${doi}`,
          doi,
          url: `https://doi.org/${doi}`,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        warning = `DOI 在线解析失败，已使用离线元数据回退 (${msg})`;
      }
    }

    const finalPaper: QuotePaperInput & { partial?: boolean; resolveError?: string } =
      paperInput
        ? {
            ...paperInput,
            ...(fallbackTitle ? { title: fallbackTitle } : {}),
            doi,
          }
        : {
            title: fallbackTitle || `DOI:${doi}`,
            authors: Array.isArray(input.meta?.authors)
              ? (input.meta.authors as string[])
              : Array.isArray(parsedJson?.authors)
                ? (parsedJson.authors as string[])
                : undefined,
            year:
              (input.meta?.year as number | string | undefined) ??
              (parsedJson?.year as number | string | undefined),
            venue:
              (typeof input.meta?.venue === 'string' ? input.meta.venue : undefined) ??
              (typeof parsedJson?.venue === 'string' ? parsedJson.venue : undefined),
            doi,
            url: `https://doi.org/${doi}`,
            partial: true,
            resolveError: warning,
          };

    const res = this.upsertPaperMaterial(finalPaper, {
      triageStatus: input.triageStatus,
      tags: input.tags,
      collectionId: input.collectionId,
      customFields: input.meta,
    });
    return {
      item: res.item,
      items: [res.item],
      created: res.created,
      deduplicated: res.deduplicated,
      clusterMatches: this.findClusterMatches(res.item.canonicalHash, res.item.id),
      ...(warning ? { warning } : {}),
    };
  }

  private async ingestArxiv(
    input: MaterialIngestInput,
    rawPayload: string
  ): Promise<MaterialIngestResult> {
    let parsedJson: Record<string, unknown> | undefined;
    let arxivCandidate = rawPayload.trim();
    if (arxivCandidate.startsWith('{')) {
      try {
        parsedJson = JSON.parse(arxivCandidate) as Record<string, unknown>;
        if (typeof parsedJson.arxivId === 'string') {
          arxivCandidate = parsedJson.arxivId;
        }
      } catch {
        // treat as raw string
      }
    }
    const extracted = extractArxivId(arxivCandidate);
    if (!extracted) {
      throw new Error(`无效的 arXiv ID: ${rawPayload}`);
    }
    const cleanId = stripArxivVersion(extracted);
    const fallbackTitle =
      input.title?.trim() ||
      (typeof input.meta?.title === 'string' ? input.meta.title.trim() : '') ||
      (typeof parsedJson?.title === 'string' ? parsedJson.title.trim() : '');

    let paperInput: QuotePaperInput | undefined;
    let warning: string | undefined;

    if (this.quote) {
      try {
        paperInput = await this.quote.resolveArxiv(cleanId);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        warning = `arXiv 在线解析失败，已使用离线元数据回退 (${msg})`;
      }
    }

    const finalPaper: QuotePaperInput & { partial?: boolean; resolveError?: string } =
      paperInput
        ? {
            ...paperInput,
            ...(fallbackTitle ? { title: fallbackTitle } : {}),
            arxivId: cleanId,
          }
        : {
            title: fallbackTitle || `arXiv:${cleanId}`,
            authors: Array.isArray(input.meta?.authors)
              ? (input.meta.authors as string[])
              : Array.isArray(parsedJson?.authors)
                ? (parsedJson.authors as string[])
                : undefined,
            year:
              (input.meta?.year as number | string | undefined) ??
              (parsedJson?.year as number | string | undefined),
            venue:
              (typeof input.meta?.venue === 'string' ? input.meta.venue : undefined) ??
              'arXiv',
            arxivId: cleanId,
            url: `https://arxiv.org/abs/${cleanId}`,
            pdfUrl: `https://arxiv.org/pdf/${cleanId}.pdf`,
            partial: true,
            resolveError: warning,
          };

    const res = this.upsertPaperMaterial(finalPaper, {
      triageStatus: input.triageStatus,
      tags: input.tags,
      collectionId: input.collectionId,
      customFields: input.meta,
    });
    return {
      item: res.item,
      items: [res.item],
      created: res.created,
      deduplicated: res.deduplicated,
      clusterMatches: this.findClusterMatches(res.item.canonicalHash, res.item.id),
      ...(warning ? { warning } : {}),
    };
  }

  private ingestBibtex(
    input: MaterialIngestInput,
    rawPayload: string
  ): MaterialIngestResult {
    const entries = parseBibtexEntries(rawPayload);
    if (entries.length === 0) {
      throw new Error('BibTeX 解析失败：未检测到有效条目');
    }
    const items: MaterialItemRecord[] = [];
    let anyCreated = false;
    let allDedup = true;
    for (const entry of entries) {
      const itemType =
        entry.entryType === 'inproceedings'
          ? 'conferencePaper'
          : entry.entryType === 'book'
            ? 'book'
            : entry.entryType === 'misc' && entry.arxivId
              ? 'preprint'
              : 'journalArticle';
      const res = this.upsertPaperMaterial(
        {
          title: entry.title,
          authors: entry.authors,
          year: entry.year,
          venue: entry.venue,
          itemType,
          doi: entry.doi,
          arxivId: entry.arxivId,
          url: entry.url,
          citeKey: entry.citeKey,
          volume: entry.volume,
          issue: entry.issue,
          pages: entry.pages,
          publisher: entry.publisher,
          abstract: entry.abstract,
          tags: entry.tags,
        },
        {
          triageStatus: input.triageStatus,
          tags: input.tags,
          collectionId: input.collectionId,
          customFields: input.meta,
        }
      );
      items.push(res.item);
      if (res.created) anyCreated = true;
      if (!res.deduplicated) allDedup = false;
    }
    const first = items[0]!;
    return {
      item: first,
      items,
      created: anyCreated,
      deduplicated: allDedup,
      clusterMatches: this.findClusterMatches(first.canonicalHash, first.id),
    };
  }

  private ingestRis(
    input: MaterialIngestInput,
    rawPayload: string
  ): MaterialIngestResult {
    const entries = parseRisEntries(rawPayload);
    if (entries.length === 0) {
      throw new Error('RIS 解析失败：未检测到有效条目');
    }
    const items: MaterialItemRecord[] = [];
    let anyCreated = false;
    let allDedup = true;
    for (const entry of entries) {
      const itemType =
        entry.entryType === 'inproceedings'
          ? 'conferencePaper'
          : entry.entryType === 'book'
            ? 'book'
            : 'journalArticle';
      const res = this.upsertPaperMaterial(
        {
          title: entry.title,
          authors: entry.authors,
          year: entry.year,
          venue: entry.venue,
          itemType,
          doi: entry.doi,
          url: entry.url,
          citeKey: entry.citeKey,
          volume: entry.volume,
          issue: entry.issue,
          pages: entry.pages,
          publisher: entry.publisher,
          abstract: entry.abstract,
          tags: entry.tags,
        },
        {
          triageStatus: input.triageStatus,
          tags: input.tags,
          collectionId: input.collectionId,
          customFields: input.meta,
        }
      );
      items.push(res.item);
      if (res.created) anyCreated = true;
      if (!res.deduplicated) allDedup = false;
    }
    const first = items[0]!;
    return {
      item: first,
      items,
      created: anyCreated,
      deduplicated: allDedup,
      clusterMatches: this.findClusterMatches(first.canonicalHash, first.id),
    };
  }

  private ingestFile(
    input: MaterialIngestInput,
    rawPayload: string
  ): MaterialIngestResult {
    const meta = input.meta ?? {};
    const trimmed = rawPayload.trim();
    let vaultRelPath: string | undefined;
    let materialsRelPath: string | undefined;

    if (typeof meta.contentBase64 === 'string') {
      const buf = Buffer.from(meta.contentBase64, 'base64');
      const rawHash = computeSha256(buf);
      const dup = this.store.findItemByContentHash(rawHash);
      if (dup && meta.allowDuplicate !== true) {
        let item = this.store.hydrateItem(dup);
        item = this.applyTagsAndCollection(item, input.tags, input.collectionId);
        return {
          item,
          items: [item],
          created: false,
          deduplicated: true,
          clusterMatches: this.findClusterMatches(item.canonicalHash, item.id),
        };
      }
      if (this.materialStorage && typeof meta.vaultRelPath !== 'string') {
        const cleanTarget =
          trimmed
            .replace(/^materials:\/\/(?:file\/)?/i, '')
            .replace(/^vault:\/\//i, '')
            .replace(/^\/+/, '') || `uploads/${Date.now().toString(36)}.bin`;
        const targetRel = this.uniqueMaterialTarget(cleanTarget, rawHash);
        if (!this.materialStorage.exists(targetRel)) {
          this.materialStorage.writeMaterialBinary(targetRel, buf);
        }
        materialsRelPath = targetRel;
      } else {
        const rel =
          trimmed.replace(/^vault:\/\//i, '').replace(/^\/+/, '') ||
          `materials/${Date.now().toString(36)}.bin`;
        const written = this.kernels.vault.writeBytesAtomic(rel, buf);
        vaultRelPath = written.relPath;
      }
    } else if (typeof meta.contentText === 'string') {
      const buf = Buffer.from(meta.contentText, 'utf8');
      const rawHash = computeSha256(buf);
      const dup = this.store.findItemByContentHash(rawHash);
      if (dup && meta.allowDuplicate !== true) {
        let item = this.store.hydrateItem(dup);
        item = this.applyTagsAndCollection(item, input.tags, input.collectionId);
        return {
          item,
          items: [item],
          created: false,
          deduplicated: true,
          clusterMatches: this.findClusterMatches(item.canonicalHash, item.id),
        };
      }
      if (this.materialStorage && typeof meta.vaultRelPath !== 'string') {
        const cleanTarget =
          trimmed
            .replace(/^materials:\/\/(?:file\/)?/i, '')
            .replace(/^vault:\/\//i, '')
            .replace(/^\/+/, '') || `uploads/${Date.now().toString(36)}.txt`;
        const targetRel = this.uniqueMaterialTarget(cleanTarget, rawHash);
        if (!this.materialStorage.exists(targetRel)) {
          this.materialStorage.writeMaterialText(targetRel, meta.contentText);
        }
        materialsRelPath = targetRel;
      } else {
        const rel =
          trimmed.replace(/^vault:\/\//i, '').replace(/^\/+/, '') ||
          `materials/${Date.now().toString(36)}.txt`;
        const written = this.kernels.vault.writeTextAtomic(rel, meta.contentText);
        vaultRelPath = written.relPath;
      }
    } else if (/^materials:\/\//i.test(trimmed)) {
      if (!this.materialStorage) {
        throw new Error('MaterialsSubengine 未配置 materialStorage，无法解析 materials:// 路径');
      }
      materialsRelPath = trimmed
        .replace(/^materials:\/\/(?:file\/)?/i, '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '');
    } else if (/^vault:\/\//i.test(trimmed)) {
      vaultRelPath = trimmed
        .replace(/^vault:\/\//i, '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '');
    } else if (trimmed.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(trimmed)) {
      const inMaterials = this.materialStorage?.isInsideMaterialsRoot?.(trimmed) ?? null;
      if (inMaterials !== null && inMaterials !== '') {
        materialsRelPath = inMaterials;
      } else {
        const wsRootNorm = this.kernels.vault.vaultRoot.replace(/\\/g, '/').replace(/\/+$/, '');
        const trimmedNorm = trimmed.replace(/\\/g, '/');
        if (trimmedNorm.startsWith(`${wsRootNorm}/`)) {
          vaultRelPath = trimmedNorm.slice(wsRootNorm.length + 1);
        } else {
          const extFile = this.kernels.vault.readExternalFile(trimmed);
          const dupByHash = this.store.findItemByContentHash(extFile.contentHash);
          if (dupByHash && meta.allowDuplicate !== true) {
            let item = this.store.hydrateItem(dupByHash);
            item = this.applyTagsAndCollection(item, input.tags, input.collectionId);
            return {
              item,
              items: [item],
              created: false,
              deduplicated: true,
              clusterMatches: this.findClusterMatches(item.canonicalHash, item.id),
            };
          }
          if (this.materialStorage) {
            const rawSubdir =
              typeof meta.subdir === 'string' && meta.subdir.trim()
                ? meta.subdir.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
                : 'files';
            const baseRel = rawSubdir ? `${rawSubdir}/${extFile.name}` : extFile.name;
            const targetRel = this.uniqueMaterialTarget(baseRel, extFile.contentHash);
            if (!this.materialStorage.exists(targetRel)) {
              this.materialStorage.writeMaterialBinary(targetRel, extFile.bytes);
            }
            materialsRelPath = targetRel;
          } else {
            const targetRel = this.uniqueVaultTarget(`materials/${extFile.name}`, extFile.contentHash);
            if (!this.kernels.vault.exists(targetRel)) {
              this.kernels.vault.writeBytesAtomic(targetRel, extFile.bytes);
            }
            vaultRelPath = targetRel;
          }
        }
      }
    } else {
      const rel = trimmed.replace(/\\/g, '/').replace(/^\/+/, '');
      if (rel && this.kernels.vault.exists(rel)) {
        vaultRelPath = rel;
      } else if (rel && this.materialStorage?.exists(rel)) {
        materialsRelPath = rel;
      } else {
        throw new Error(`文件不存在于受控工作区或原料库: ${rawPayload}`);
      }
    }

    if (materialsRelPath !== undefined) {
      if (!this.materialStorage) {
        throw new Error('MaterialsSubengine 未配置 materialStorage，无法读取 materialsRoot 文件');
      }
      const st = this.materialStorage.stat(materialsRelPath);
      if (!st || !st.isFile) {
        throw new Error(`目标路径不是常规文件 (materialsRoot): ${materialsRelPath}`);
      }
      const fileInfo = this.materialStorage.readMaterialFile(materialsRelPath);
      const detected = inferAssetFromPath(materialsRelPath);
      const assetType = input.assetType ?? detected.assetType;
      const mimeType =
        (typeof meta.mimeType === 'string' && meta.mimeType) || detected.mimeType;

      const existingByPath = this.store.findItemByMaterialsRelPath(materialsRelPath);
      if (existingByPath) {
        let item = this.store.hydrateItem(existingByPath);
        item = this.applyTagsAndCollection(item, input.tags, input.collectionId);
        return {
          item,
          items: [item],
          created: false,
          deduplicated: true,
          clusterMatches: this.findClusterMatches(item.canonicalHash, item.id),
        };
      }

      const existingByHash = this.store.findItemByContentHash(fileInfo.contentHash);
      if (existingByHash && meta.allowDuplicate !== true) {
        let item = this.store.hydrateItem(existingByHash);
        item = this.applyTagsAndCollection(item, input.tags, input.collectionId);
        return {
          item,
          items: [item],
          created: false,
          deduplicated: true,
          clusterMatches: this.findClusterMatches(item.canonicalHash, item.id),
        };
      }

      const textContentForHash =
        assetType === 'code' || assetType === 'document'
          ? fileInfo.bytes.toString('utf8')
          : undefined;
      const fileName = materialsRelPath.split('/').pop() || materialsRelPath;
      const title = input.title?.trim() || fileName;
      const canonicalHash = computeMaterialCanonicalHash({
        assetType,
        title,
        textContent: textContentForHash,
        contentHash: fileInfo.contentHash,
      });

      const upserted = this.store.upsertItem({
        assetType,
        title,
        triageStatus: input.triageStatus ?? 'inbox',
        creators: Array.isArray(meta.creators) ? (meta.creators as MaterialCreator[]) : undefined,
        materialsRelPath,
        mimeType,
        byteSize: fileInfo.byteSize,
        contentHash: fileInfo.contentHash,
        canonicalHash,
        customFields: meta,
      });
      this.store.attach({
        materialId: upserted.item.id,
        role: 'primary',
        label: fileName,
        mimeType,
        materialsRelPath,
      });
      let item = this.store.get(upserted.item.id) ?? upserted.item;
      item = this.applyTagsAndCollection(item, input.tags, input.collectionId);
      return {
        item,
        items: [item],
        created: true,
        deduplicated: false,
        clusterMatches: this.findClusterMatches(item.canonicalHash, item.id),
      };
    }

    if (!vaultRelPath || !this.kernels.vault.exists(vaultRelPath)) {
      throw new Error(`文件不存在于受控工作区: ${rawPayload}`);
    }

    const st = this.kernels.vault.stat(vaultRelPath);
    if (!st || !st.isFile) {
      throw new Error(`目标路径不是常规文件: ${vaultRelPath}`);
    }
    const bytes = this.kernels.vault.readBytes(vaultRelPath);
    const contentHash = this.kernels.vault.computeFileHash(vaultRelPath);
    const detected = inferAssetFromPath(vaultRelPath);
    const assetType = input.assetType ?? detected.assetType;
    const mimeType =
      (typeof meta.mimeType === 'string' && meta.mimeType) || detected.mimeType;

    const existingByPath = this.store.findItemByVaultRelPath(vaultRelPath);
    if (existingByPath) {
      let item = this.store.hydrateItem(existingByPath);
      item = this.applyTagsAndCollection(item, input.tags, input.collectionId);
      return {
        item,
        items: [item],
        created: false,
        deduplicated: true,
        clusterMatches: this.findClusterMatches(item.canonicalHash, item.id),
      };
    }

    const existingByHash = this.store.findItemByContentHash(contentHash);
    if (existingByHash && meta.allowDuplicate !== true) {
      let item = this.store.hydrateItem(existingByHash);
      item = this.applyTagsAndCollection(item, input.tags, input.collectionId);
      return {
        item,
        items: [item],
        created: false,
        deduplicated: true,
        clusterMatches: this.findClusterMatches(item.canonicalHash, item.id),
      };
    }

    let vfNode = this.kernels.pointer.resolve(`vault://${vaultRelPath}`);
    if (!vfNode) {
      this.kernels.vault.syncVaultToPointers();
      vfNode = this.kernels.pointer.resolve(`vault://${vaultRelPath}`);
    }

    const textContentForHash =
      assetType === 'code' || assetType === 'document'
        ? bytes.toString('utf8')
        : undefined;
    const fileName = vaultRelPath.split('/').pop() || vaultRelPath;
    const title = input.title?.trim() || fileName;
    const canonicalHash = computeMaterialCanonicalHash({
      assetType,
      title,
      vaultRelPath,
      textContent: textContentForHash,
      contentHash,
    });

    const upserted = this.store.upsertItem({
      assetType,
      title,
      triageStatus: input.triageStatus ?? 'inbox',
      creators: Array.isArray(meta.creators) ? (meta.creators as MaterialCreator[]) : undefined,
      vaultRelPath,
      vaultPointerId: vfNode?.id,
      mimeType,
      byteSize: st.size,
      contentHash,
      canonicalHash,
      customFields: meta,
    });
    this.store.attach({
      materialId: upserted.item.id,
      role: 'primary',
      label: fileName,
      mimeType,
      vaultRelPath,
    });
    let item = this.store.get(upserted.item.id) ?? upserted.item;
    item = this.applyTagsAndCollection(item, input.tags, input.collectionId);
    return {
      item,
      items: [item],
      created: true,
      deduplicated: false,
      clusterMatches: this.findClusterMatches(item.canonicalHash, item.id),
    };
  }

  private async ingestUrl(
    input: MaterialIngestInput,
    rawPayload: string
  ): Promise<MaterialIngestResult> {
    const url = rawPayload.trim();
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      throw new Error(`无效 URL: ${rawPayload}`);
    }

    let fetchedTitle = '';
    let contentType = 'text/html';
    let snapshotText = '';
    let rawBodyText = '';
    let warning: string | undefined;

    try {
      const res = await this.kernels.web.fetchRaw(url, {
        headers: { accept: 'text/html,application/xhtml+xml,application/pdf,*/*' },
      });
      contentType = res.headers['content-type'] ?? contentType;
      if (res.ok && res.bodyText) {
        rawBodyText = res.bodyText;
        if (contentType.toLowerCase().includes('html')) {
          const titleMatch = res.bodyText.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
          if (titleMatch?.[1]) {
            fetchedTitle = titleMatch[1].replace(/\s+/g, ' ').trim();
          }
          snapshotText = res.bodyText
            .replace(/<script[\s\S]*?<\/script>/gi, ' ')
            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 4000);
        } else {
          snapshotText = res.bodyText.slice(0, 4000);
        }
      }
    } catch (err) {
      warning = `URL 抓取失败，已保留基础链接记录 (${err instanceof Error ? err.message : String(err)})`;
    }

    const isPdf =
      contentType.toLowerCase().includes('application/pdf') ||
      parsedUrl.pathname.toLowerCase().endsWith('.pdf');
    const assetType: MaterialAssetType = input.assetType ?? (isPdf ? 'pdf' : 'webpage');
    const title =
      input.title?.trim() ||
      fetchedTitle ||
      parsedUrl.pathname.split('/').filter(Boolean).pop() ||
      parsedUrl.hostname;

    const canonicalHash = computeMaterialCanonicalHash({
      assetType,
      title,
      sourceUrl: url,
    });
    const existing = this.store.findItemsByCanonicalHash(canonicalHash)[0];
    if (existing) {
      let item = this.store.hydrateItem(existing);
      item = this.applyTagsAndCollection(item, input.tags, input.collectionId);
      return {
        item,
        items: [item],
        created: false,
        deduplicated: true,
        clusterMatches: [],
        ...(warning ? { warning } : {}),
      };
    }

    let snapshotMaterialsRelPath: string | undefined;
    if (this.materialStorage && rawBodyText) {
      const ext = isPdf ? 'pdf' : 'html';
      const baseRel = `web/${slugifyFilename(title)}-${sha256Hex(url).slice(0, 8)}.${ext}`;
      const bodyHash = sha256Hex(rawBodyText);
      const targetRel = this.uniqueMaterialTarget(baseRel, bodyHash);
      if (!this.materialStorage.exists(targetRel)) {
        this.materialStorage.writeMaterialText(targetRel, rawBodyText);
      }
      snapshotMaterialsRelPath = targetRel;
    }

    const upserted = this.store.upsertItem({
      assetType,
      title,
      triageStatus: input.triageStatus ?? 'inbox',
      sourceUrl: url,
      ...(snapshotMaterialsRelPath ? { materialsRelPath: snapshotMaterialsRelPath } : {}),
      mimeType: contentType.split(';')[0]?.trim(),
      canonicalHash,
      contentHash: snapshotText ? sha256Hex(snapshotText) : null,
      customFields: {
        ...(input.meta ?? {}),
        ...(snapshotText ? { snapshotExcerpt: snapshotText } : {}),
      },
    });
    this.store.attach({
      materialId: upserted.item.id,
      role: 'snapshot',
      label: title,
      mimeType: contentType.split(';')[0]?.trim(),
      ...(snapshotMaterialsRelPath ? { materialsRelPath: snapshotMaterialsRelPath } : {}),
      sourceUrl: url,
    });
    let item = this.store.get(upserted.item.id) ?? upserted.item;
    item = this.applyTagsAndCollection(item, input.tags, input.collectionId);
    return {
      item,
      items: [item],
      created: true,
      deduplicated: false,
      clusterMatches: this.findClusterMatches(item.canonicalHash, item.id),
      ...(warning ? { warning } : {}),
    };
  }

  private ingestText(
    input: MaterialIngestInput,
    rawPayload: string
  ): MaterialIngestResult {
    const content = rawPayload;
    if (!content.trim() && !input.title?.trim()) {
      throw new Error('ingest(text): payload 与 title 不能同时为空');
    }
    const assetType = input.assetType ?? 'document';
    const firstLine = content.trim().split(/\r?\n/)[0]?.replace(/^#+\s*/, '').trim() ?? '';
    const title = input.title?.trim() || firstLine.slice(0, 80) || 'Untitled Note';
    const contentHash = sha256Hex(content);

    const existing = this.store.findItemByContentHash(contentHash);
    if (existing && input.meta?.allowDuplicate !== true) {
      let item = this.store.hydrateItem(existing);
      item = this.applyTagsAndCollection(item, input.tags, input.collectionId);
      return {
        item,
        items: [item],
        created: false,
        deduplicated: true,
        clusterMatches: this.findClusterMatches(item.canonicalHash, item.id),
      };
    }

    let vaultRelPath: string | undefined;
    let materialsRelPath: string | undefined;
    if (
      this.materialStorage &&
      typeof input.meta?.materialsRelPath === 'string' &&
      input.meta.materialsRelPath.trim()
    ) {
      const written = this.materialStorage.writeMaterialText(
        input.meta.materialsRelPath.trim(),
        content
      );
      materialsRelPath = written.relPath;
    } else if (typeof input.meta?.vaultRelPath === 'string' && input.meta.vaultRelPath.trim()) {
      const written = this.kernels.vault.writeTextAtomic(
        input.meta.vaultRelPath.trim(),
        content
      );
      vaultRelPath = written.relPath;
    }

    const canonicalHash = computeMaterialCanonicalHash({
      assetType,
      title,
      vaultRelPath,
      textContent: content,
      contentHash,
    });

    const upserted = this.store.upsertItem({
      assetType,
      title,
      triageStatus: input.triageStatus ?? 'inbox',
      vaultRelPath,
      materialsRelPath,
      mimeType: assetType === 'code' ? 'text/plain' : 'text/markdown',
      byteSize: Buffer.byteLength(content, 'utf8'),
      contentHash,
      canonicalHash,
      customFields: {
        ...(input.meta ?? {}),
        text: content,
      },
    });
    const item = this.applyTagsAndCollection(upserted.item, input.tags, input.collectionId);
    return {
      item,
      items: [item],
      created: true,
      deduplicated: false,
      clusterMatches: this.findClusterMatches(item.canonicalHash, item.id),
    };
  }

  private uniqueMaterialTarget(baseRel: string, contentHash: string): string {
    if (!this.materialStorage) {
      return this.uniqueVaultTarget(baseRel, contentHash);
    }
    const norm = baseRel.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!this.materialStorage.exists(norm)) return norm;
    const existingHash = this.materialStorage.computeFileHash(norm);
    if (existingHash === contentHash) return norm;
    const dot = norm.lastIndexOf('.');
    const stem = dot >= 0 ? norm.slice(0, dot) : norm;
    const ext = dot >= 0 ? norm.slice(dot) : '';
    let n = 1;
    let candidate = `${stem}-${n}${ext}`;
    while (this.materialStorage.exists(candidate)) {
      if (this.materialStorage.computeFileHash(candidate) === contentHash) {
        return candidate;
      }
      n += 1;
      candidate = `${stem}-${n}${ext}`;
    }
    return candidate;
  }

  private uniqueVaultTarget(baseRel: string, contentHash: string): string {
    const norm = baseRel.replace(/^\/+/, '');
    if (!this.kernels.vault.exists(norm)) return norm;
    const existingHash = this.kernels.vault.computeFileHash(norm);
    if (existingHash === contentHash) return norm;
    const dot = norm.lastIndexOf('.');
    const stem = dot >= 0 ? norm.slice(0, dot) : norm;
    const ext = dot >= 0 ? norm.slice(dot) : '';
    let n = 1;
    let candidate = `${stem}-${n}${ext}`;
    while (this.kernels.vault.exists(candidate)) {
      if (this.kernels.vault.computeFileHash(candidate) === contentHash) {
        return candidate;
      }
      n += 1;
      candidate = `${stem}-${n}${ext}`;
    }
    return candidate;
  }

  public async importFolder(
    input: MaterialImportFolderInput = {}
  ): Promise<MaterialImportFolderResult> {
    const importedItems: MaterialItemRecord[] = [];
    let createdCount = 0;
    let updatedCount = 0;
    let deduplicatedCount = 0;

    if (input.dirPath && input.dirPath.trim()) {
      const dirPath = input.dirPath.trim();
      const inMaterialsSub = this.materialStorage?.isInsideMaterialsRoot?.(dirPath) ?? null;
      if (inMaterialsSub !== null) {
        return await this.importFolder({
          ...input,
          dirPath: undefined,
          materialsSubdir: inMaterialsSub,
        });
      }

      const vaultRoot = this.kernels.vault.vaultRoot;
      const isInsideVault =
        dirPath === vaultRoot ||
        dirPath.startsWith(`${vaultRoot}/`) ||
        dirPath.startsWith(`${vaultRoot}\\`);

      if (isInsideVault) {
        const sub = dirPath
          .slice(vaultRoot.length)
          .replace(/\\/g, '/')
          .replace(/^\/+|\/+$/g, '');
        return await this.importFolder({
          ...input,
          dirPath: undefined,
          vaultSubdir: sub,
        });
      }

      const files = this.kernels.vault.listExternalDir(dirPath, {
        recursive: input.recursive !== false,
      });
      const dirBase = dirPath.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || 'imported';
      for (const f of files) {
        const extFile = this.kernels.vault.readExternalFile(f.absPath);
        const dupByHash = this.store.findItemByContentHash(extFile.contentHash);
        let res: MaterialIngestResult;
        if (dupByHash) {
          let item = this.store.hydrateItem(dupByHash);
          item = this.applyTagsAndCollection(item, input.tags, input.collectionId);
          res = {
            item,
            items: [item],
            created: false,
            deduplicated: true,
            clusterMatches: this.findClusterMatches(item.canonicalHash, item.id),
          };
        } else if (this.materialStorage) {
          const relDest = this.uniqueMaterialTarget(
            `imports/${dirBase}/${f.relPath}`,
            extFile.contentHash
          );
          if (!this.materialStorage.exists(relDest)) {
            this.materialStorage.writeMaterialBinary(relDest, extFile.bytes);
          }
          res = this.ingestFile(
            {
              sourceType: 'file',
              payload: `materials://file/${relDest}`,
              collectionId: input.collectionId,
              tags: input.tags,
            },
            `materials://file/${relDest}`
          );
        } else {
          const relDest = this.uniqueVaultTarget(
            `materials/${dirBase}/${f.relPath}`,
            extFile.contentHash
          );
          if (!this.kernels.vault.exists(relDest)) {
            this.kernels.vault.writeBytesAtomic(relDest, extFile.bytes);
          }
          res = this.ingestFile(
            {
              sourceType: 'file',
              payload: relDest,
              collectionId: input.collectionId,
              tags: input.tags,
            },
            relDest
          );
        }
        importedItems.push(res.item);
        if (res.created) createdCount += 1;
        else updatedCount += 1;
        if (res.deduplicated) deduplicatedCount += 1;
      }
      return {
        importedCount: importedItems.length,
        createdCount,
        updatedCount,
        deduplicatedCount,
        items: importedItems,
      };
    }

    if (input.materialsSubdir !== undefined) {
      if (!this.materialStorage) {
        throw new Error('MaterialsSubengine 未配置 materialStorage，无法扫描 materialsRoot');
      }
      const subNorm = input.materialsSubdir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      const entries = this.materialStorage.listMaterialsDir(subNorm, {
        recursive: input.recursive !== false,
      });
      for (const entry of entries) {
        if (entry.type !== 'file') continue;
        const payloadUri = `materials://file/${entry.relPath}`;
        const res = this.ingestFile(
          {
            sourceType: 'file',
            payload: payloadUri,
            collectionId: input.collectionId,
            tags: input.tags,
          },
          payloadUri
        );
        importedItems.push(res.item);
        if (res.created) createdCount += 1;
        else updatedCount += 1;
        if (res.deduplicated) deduplicatedCount += 1;
      }
      return {
        importedCount: importedItems.length,
        createdCount,
        updatedCount,
        deduplicatedCount,
        items: importedItems,
      };
    }

    // 非破坏性原位索引 workspaceRoot（或 vaultSubdir）
    const subNorm = input.vaultSubdir
      ? input.vaultSubdir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      : '';
    this.kernels.vault.syncVaultToPointers();
    const tree = this.kernels.vault.listTree();
    for (const entry of tree) {
      if (entry.type !== 'file') continue;
      if (subNorm && entry.relPath !== subNorm && !entry.relPath.startsWith(`${subNorm}/`)) {
        continue;
      }
      if (!input.recursive && subNorm) {
        const rest = entry.relPath.slice(subNorm.length).replace(/^\/+/, '');
        if (rest.includes('/')) continue;
      } else if (input.recursive === false && !subNorm && entry.relPath.includes('/')) {
        continue;
      }
      const res = this.ingestFile(
        {
          sourceType: 'file',
          payload: entry.relPath,
          collectionId: input.collectionId,
          tags: input.tags,
        },
        entry.relPath
      );
      importedItems.push(res.item);
      if (res.created) createdCount += 1;
      else updatedCount += 1;
      if (res.deduplicated) deduplicatedCount += 1;
    }

    return {
      importedCount: importedItems.length,
      createdCount,
      updatedCount,
      deduplicatedCount,
      items: importedItems,
    };
  }

  public async syncZotero(
    input: MaterialSyncZoteroInput = {}
  ): Promise<MaterialSyncZoteroResult> {
    const adapter = this.zoteroAdapter ?? new ZoteroLocalAdapter({web:this.kernels.web});
    const result = await adapter.readPapers({
      collection: input.collection,
      limit: input.limit,
    });

    const items: MaterialItemRecord[] = [];
    let createdCount = 0;
    let updatedCount = 0;

    for (const paper of result.papers) {
      const sourceKey = `zotero:${paper.key}`;
      const upserted = this.upsertPaperMaterial(
        {
          title: paper.title,
          authors: paper.creators,
          year: paper.year,
          venue: paper.publicationTitle,
          itemType: paper.itemType,
          doi: paper.doi,
          url: paper.url,
          abstract: paper.abstract,
          citeKey: paper.citekey,
          tags: paper.tags,
          sourceKey,
          date: paper.dateAdded,
          extra: {
            zoteroKey: paper.key,
            zoteroAttachments: paper.attachments,
          },
        },
        { sourceKey }
      );
      let current = upserted.item;

      for (const colName of paper.collections) {
        const cleanCol = colName.trim();
        if (!cleanCol) continue;
        const col = this.store.findOrCreateCollectionByName(cleanCol);
        this.store.collectionAddItems({
          collectionId: col.id,
          itemIds: [current.id],
        });
      }

      for (const att of paper.attachments) {
        const attLabel = att.path.split(/[/\\]/).pop() || att.path;
        const alreadyHasAtt = current.attachments.some(
          (a) => a.label === attLabel || a.sourceUrl === att.path
        );
        if (!alreadyHasAtt && att.path) {
          this.store.attach({
            materialId: current.id,
            role: 'primary',
            label: attLabel,
            mimeType: att.contentType ?? 'application/pdf',
            sourceUrl: att.path,
          });
        }
      }

      current = this.store.get(current.id) ?? current;
      items.push(current);
      if (upserted.created) createdCount += 1;
      else updatedCount += 1;
    }

    return {
      syncedCount: items.length,
      createdCount,
      updatedCount,
      mode: result.mode,
      collection: result.collection ?? input.collection,
      items,
    };
  }

  public exportBibliography(
    input: MaterialExportBibliographyInput
  ): MaterialExportBibliographyResult {
    const format = input.format;
    if (!['bibtex', 'csl-json', 'ris', 'markdown'].includes(format)) {
      throw new Error(`不支持的参考文献导出格式: ${String(format)}`);
    }

    let items: MaterialItemRecord[];
    if (input.itemIds && input.itemIds.length > 0) {
      items = input.itemIds
        .map((id) => this.store.get(id))
        .filter((it): it is NonNullable<typeof it> => it !== null);
    } else if (input.collectionId) {
      items = this.store.list({ collectionId: input.collectionId });
    } else {
      items = this.store.list();
    }

    let content = '';
    if (format === 'bibtex') {
      content = items
        .map((item) => formatPaperCitation(itemToQuotePaperInput(item), 'bibtex'))
        .join('\n\n');
      if (content) content += '\n';
    } else if (format === 'csl-json') {
      content = `${JSON.stringify(items.map(formatItemCslJson), null, 2)}\n`;
    } else if (format === 'ris') {
      content = items.map(formatItemRis).join('\n\n');
      if (content) content += '\n';
    } else {
      const lines = ['# Bibliography', ''];
      for (const item of items) {
        const cite = formatPaperCitation(itemToQuotePaperInput(item), 'apa');
        const tags = item.tags.length > 0 ? ` [${item.tags.map((t) => t.name).join(', ')}]` : '';
        lines.push(`- ${cite}${tags}`);
      }
      content = `${lines.join('\n')}\n`;
    }

    const result: MaterialExportBibliographyResult = {
      content,
      count: items.length,
      format,
    };

    if (input.outRelPath || input.writeToProduct) {
      const defaultExt =
        format === 'bibtex'
          ? 'bib'
          : format === 'csl-json'
            ? 'csl.json'
            : format === 'ris'
              ? 'ris'
              : 'md';
      const rel = assertSafeProductRelPath(
        input.outRelPath ?? `bibliographies/bibliography.${defaultExt}`
      );
      const written = this.requireProductWriter()(rel, content);
      result.outRelPath = written.outRelPath;
      result.outPath = written.absPath;
    }

    return result;
  }

  public exportAnnotationsProduct(
    input: MaterialExportAnnotationsInput = {}
  ): MaterialExportAnnotationsResult {
    const format = input.format ?? 'markdown';
    if (!['markdown', 'json', 'both'].includes(format)) {
      throw new Error(`不支持的批注导出格式: ${String(format)}`);
    }

    let items: MaterialItemRecord[] = [];
    if (input.materialId) {
      const found = this.store.get(input.materialId);
      if (!found) {
        throw new Error(`Material item 不存在 (${input.materialId})`);
      }
      items = [found];
    } else if (input.pdfPath) {
      const cleanPdf = input.pdfPath
        .trim()
        .replace(/^(?:vault:\/\/|materials:\/\/(?:file\/)?)/i, '')
        .replace(/^\/+/, '');
      const all = this.store.list();
      items = all.filter(
        (it) =>
          it.vaultRelPath === cleanPdf ||
          it.materialsRelPath === cleanPdf ||
          it.attachments.some(
            (a) =>
              a.vaultRelPath === cleanPdf ||
              a.materialsRelPath === cleanPdf ||
              a.sourceUrl === input.pdfPath
          )
      );
      if (items.length === 0) {
        throw new Error(`未找到匹配 PDF 路径的原料条目 (${input.pdfPath})`);
      }
    } else {
      items = this.store.list();
    }

    const allAnnotations = items.flatMap((it) =>
      it.annotations.map((ann) => ({ item: it, ann }))
    );

    const baseTitle =
      items.length === 1
        ? items[0]!.title
        : input.pdfPath
          ? input.pdfPath.split('/').pop() || 'annotations'
          : 'materials-annotations';
    const slug = slugifyFilename(baseTitle);

    const mdLines: string[] = [
      `# Annotations: ${baseTitle}`,
      '',
      `- Exported Items: ${items.length}`,
      `- Total Annotations: ${allAnnotations.length}`,
      '',
    ];

    for (const item of items) {
      if (item.annotations.length === 0 && items.length > 1) continue;
      mdLines.push(`## ${item.title}`);
      mdLines.push('');
      const metaParts: string[] = [`Type: \`${item.assetType}\``];
      if (item.creators.length > 0) {
        metaParts.push(`Creators: ${item.creators.map((c) => c.name).join(', ')}`);
      }
      if (item.year !== undefined) metaParts.push(`Year: ${item.year}`);
      if (item.doi) metaParts.push(`DOI: ${item.doi}`);
      if (item.vaultRelPath) metaParts.push(`File: \`${item.vaultRelPath}\``);
      mdLines.push(`- ${metaParts.join(' | ')}`);
      mdLines.push('');

      if (item.annotations.length === 0) {
        mdLines.push('_No annotations._');
        mdLines.push('');
        continue;
      }

      for (const ann of item.annotations) {
        const locParts: string[] = [];
        if (ann.locator?.page !== undefined) locParts.push(`p. ${ann.locator.page}`);
        if (ann.locator?.timestampMs !== undefined) {
          locParts.push(`${ann.locator.timestampMs}ms`);
        }
        if (ann.locator?.rect) {
          locParts.push(`rect [${ann.locator.rect.join(', ')}]`);
        }
        const locHeader = locParts.length > 0 ? ` (${locParts.join(', ')})` : '';
        const colorPart = ann.color ? ` [${ann.color}]` : '';
        mdLines.push(`### Annotation \`${ann.id}\`${locHeader}${colorPart}`);
        if (ann.quoteText) {
          mdLines.push('');
          mdLines.push(`> ${ann.quoteText.replace(/\r?\n/g, '\n> ')}`);
        }
        if (ann.note) {
          mdLines.push('');
          mdLines.push(`Note: ${ann.note}`);
        }
        if (ann.tags.length > 0) {
          mdLines.push('');
          mdLines.push(`Tags: ${ann.tags.map((t) => `\`${t}\``).join(', ')}`);
        }
        mdLines.push('');
      }
    }

    const markdown = `${mdLines.join('\n').trimEnd()}\n`;
    const jsonPayload = `${JSON.stringify(
      {
        title: baseTitle,
        itemCount: items.length,
        annotationCount: allAnnotations.length,
        items: items.map((it) => ({
          id: it.id,
          title: it.title,
          assetType: it.assetType,
          doi: it.doi,
          vaultRelPath: it.vaultRelPath,
          annotations: it.annotations,
        })),
      },
      null,
      2
    )}\n`;

    const writer = this.requireProductWriter();

    if (format === 'json') {
      const jsonRel = assertSafeProductRelPath(
        input.outRelPath ?? `annotations/${slug}.annotations.json`
      );
      const writtenJson = writer(jsonRel, jsonPayload);
      return {
        outPath: writtenJson.absPath,
        outRelPath: writtenJson.outRelPath,
        markdown,
        jsonPath: writtenJson.absPath,
        jsonRelPath: writtenJson.outRelPath,
        count: allAnnotations.length,
      };
    }

    const mdRel = assertSafeProductRelPath(
      input.outRelPath ?? `annotations/${slug}.annotations.md`
    );
    const writtenMd = writer(mdRel, markdown);

    if (format === 'both') {
      const jsonRel = mdRel.endsWith('.md')
        ? `${mdRel.slice(0, -3)}.json`
        : `${mdRel}.json`;
      const writtenJson = writer(jsonRel, jsonPayload);
      return {
        outPath: writtenMd.absPath,
        outRelPath: writtenMd.outRelPath,
        markdown,
        jsonPath: writtenJson.absPath,
        jsonRelPath: writtenJson.outRelPath,
        count: allAnnotations.length,
      };
    }

    return {
      outPath: writtenMd.absPath,
      outRelPath: writtenMd.outRelPath,
      markdown,
      count: allAnnotations.length,
    };
  }
}
