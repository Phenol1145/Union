/**
 * Quote Subengine — For Human 文献、摘录与引用溯源子引擎
 *
 * 严格遵循 DESCRIPTION.md 副作用边界：
 * - 严禁直接调用裸 fetch 或 node:fs；
 * - 外部 DOI / arXiv 元数据解析一律走 `kernels.web`（Web Kernel）；
 * - 论文（`quote.paper`）与摘录（`quote.excerpt`）持久化、组合归属（`compose`）、
 *   展开查阅（`decompose`）与双范式检索一律走 `kernels.pointer` + `kernels.db`；
 * - BibTeX 文件导出落盘一律走 `kernels.vault`（Vault Kernel）。
 */
import * as crypto from 'node:crypto';
import type { EngineKernels, PointerNode } from '../kernels/index.js';
import {
  buildCiteKey,
  decodeXmlEntities,
  extractArxivId,
  formatPaperCitation,
  isQuoteCitationStyle,
  normalizeDoi,
  normalizePaperInput,
  parseYear,
  stripArxivVersion,
} from './citations.js';
import {
  QUOTE_CITATION_STYLES,
  QUOTE_EXCERPT_KIND,
  QUOTE_PAPER_KIND,
  type CreateExcerptInput,
  type CreateExcerptResult,
  type ExportBibtexOptions,
  type ExportBibtexResult,
  type FormatCitationResult,
  type ListExcerptsOptions,
  type NormalizedQuotePaper,
  type QuoteCitationStyle,
  type QuoteExcerptRecord,
  type QuoteHealthResult,
  type QuotePaperDetail,
  type QuotePaperInput,
  type QuotePaperRecord,
} from './types.js';

export * from './types.js';
export {
  buildCiteKey,
  decodeXmlEntities,
  extractArxivId,
  extractDoi,
  formatPaperCitation,
  isQuoteCitationStyle,
  normalizeDoi,
  normalizePaperInput,
  parseYear,
  stripArxivVersion,
} from './citations.js';

interface CrossrefAuthor {
  given?: string;
  family?: string;
  name?: string;
}

interface CrossrefLink {
  URL?: string;
  'content-type'?: string;
}

interface CrossrefWork {
  DOI?: string;
  URL?: string;
  type?: string;
  title?: string[];
  'container-title'?: string[];
  'short-container-title'?: string[];
  author?: CrossrefAuthor[];
  published?: { 'date-parts'?: number[][] };
  'published-print'?: { 'date-parts'?: number[][] };
  'published-online'?: { 'date-parts'?: number[][] };
  issued?: { 'date-parts'?: number[][] };
  created?: { 'date-parts'?: number[][] };
  abstract?: string;
  publisher?: string;
  volume?: string | number;
  issue?: string | number;
  page?: string;
  link?: CrossrefLink[];
  subject?: string[];
}

interface RawNodeRow {
  id: string;
  kind: string;
  label: string;
  props_json: string;
  content_hash: string | null;
  canonical_hash?: string | null;
  created_at: number;
  updated_at: number;
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function mapRawRowToPointerNode(row: RawNodeRow): PointerNode {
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
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function extractPaperFromNode(node: PointerNode): NormalizedQuotePaper {
  const p = node.props ?? {};
  return normalizePaperInput({
    title: typeof p.title === 'string' && p.title.trim() ? p.title : node.label,
    authors: Array.isArray(p.authors) ? (p.authors as string[]) : [],
    year: typeof p.year === 'number' || typeof p.year === 'string' ? p.year : undefined,
    venue: typeof p.venue === 'string' ? p.venue : undefined,
    itemType: typeof p.itemType === 'string' ? p.itemType : undefined,
    doi: typeof p.doi === 'string' ? p.doi : undefined,
    arxivId: typeof p.arxivId === 'string' ? p.arxivId : undefined,
    url: typeof p.url === 'string' ? p.url : undefined,
    pdfUrl: typeof p.pdfUrl === 'string' ? p.pdfUrl : undefined,
    abstract: typeof p.abstract === 'string' ? p.abstract : undefined,
    citeKey: typeof p.citeKey === 'string' ? p.citeKey : undefined,
    volume: typeof p.volume === 'string' ? p.volume : undefined,
    issue: typeof p.issue === 'string' ? p.issue : undefined,
    pages: typeof p.pages === 'string' ? p.pages : undefined,
    publisher: typeof p.publisher === 'string' ? p.publisher : undefined,
    date: typeof p.date === 'string' ? p.date : undefined,
    tags: Array.isArray(p.tags) ? (p.tags as string[]) : [],
    sourceKey: typeof p.sourceKey === 'string' ? p.sourceKey : undefined,
    extra:
      p.extra && typeof p.extra === 'object' && !Array.isArray(p.extra)
        ? (p.extra as Record<string, unknown>)
        : undefined,
  });
}

function mergeNormalizedPaper(
  existing: NormalizedQuotePaper,
  incoming: QuotePaperInput
): NormalizedQuotePaper {
  const mergedTags = Array.from(
    new Set([
      ...(existing.tags ?? []),
      ...(Array.isArray(incoming.tags) ? incoming.tags.map((t) => String(t).trim()).filter(Boolean) : []),
    ])
  );
  const incomingAuthors =
    Array.isArray(incoming.authors) && incoming.authors.length > 0
      ? incoming.authors
      : existing.authors;

  return normalizePaperInput({
    title: incoming.title?.trim() || existing.title,
    authors: incomingAuthors,
    year: incoming.year !== undefined ? incoming.year : existing.year,
    venue: incoming.venue?.trim() || existing.venue,
    itemType: incoming.itemType?.trim() || existing.itemType,
    doi: incoming.doi?.trim() || existing.doi,
    arxivId: incoming.arxivId?.trim() || existing.arxivId,
    url: incoming.url?.trim() || existing.url,
    pdfUrl: incoming.pdfUrl?.trim() || existing.pdfUrl,
    abstract: incoming.abstract?.trim() || existing.abstract,
    citeKey: incoming.citeKey?.trim() || existing.citeKey,
    volume: incoming.volume?.trim() || existing.volume,
    issue: incoming.issue?.trim() || existing.issue,
    pages: incoming.pages?.trim() || existing.pages,
    publisher: incoming.publisher?.trim() || existing.publisher,
    date: incoming.date?.trim() || existing.date,
    tags: mergedTags,
    sourceKey: incoming.sourceKey?.trim() || existing.sourceKey,
    extra:
      existing.extra || incoming.extra
        ? { ...(existing.extra ?? {}), ...(incoming.extra ?? {}) }
        : undefined,
  });
}

function buildPaperAliases(paper: NormalizedQuotePaper, explicitAliases?: string[]): string[] {
  const set = new Set<string>();
  if (paper.sourceKey) {
    const uri = paper.sourceKey.startsWith('unipapers://')
      ? paper.sourceKey
      : `unipapers://${paper.sourceKey}`;
    set.add(uri);
  }
  if (paper.doi) {
    set.add(`doi:${paper.doi.toLowerCase()}`);
  }
  if (paper.arxivId) {
    set.add(`arxiv:${stripArxivVersion(paper.arxivId).toLowerCase()}`);
  }
  if (explicitAliases) {
    for (const raw of explicitAliases) {
      const cleaned = raw.trim();
      if (cleaned) set.add(cleaned);
    }
  }
  return Array.from(set);
}

function mapCrossrefType(rawType: string): string {
  const lower = rawType.toLowerCase();
  if (lower.includes('proceedings') || lower.includes('conference')) return 'conferencePaper';
  if (lower === 'book' || lower === 'monograph') return 'book';
  if (lower === 'posted-content') return 'preprint';
  return 'journalArticle';
}

function buildExcerptLabel(quoteText: string, page?: string): string {
  const compact = quoteText.replace(/\s+/g, ' ').trim();
  const snippet = compact.length > 72 ? `${compact.slice(0, 72)}...` : compact;
  return page ? `${snippet} (p. ${page})` : snippet;
}

export class QuoteSubengine {
  constructor(private readonly kernels: EngineKernels) {}

  /**
   * 经 Web Kernel 调用 Crossref API 解析 DOI 元数据为标准化 QuotePaperInput
   */
  public async resolveDoi(doiRaw: string): Promise<QuotePaperInput> {
    const doi = normalizeDoi(doiRaw);
    if (!doi) {
      throw new Error(`无效的 DOI: ${doiRaw}`);
    }
    const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
    const payload = await this.kernels.web.getJson<{ message?: CrossrefWork } & CrossrefWork>(url, {
      headers: {
        accept: 'application/json',
        'user-agent': 'Union-QuoteSubengine/1.0',
      },
    });
    const work: CrossrefWork = payload?.message ?? payload ?? {};
    const rawTitle = Array.isArray(work.title) && work.title[0] ? String(work.title[0]).trim() : '';
    if (!rawTitle && !work.DOI) {
      throw new Error(`Crossref 未返回有效的 DOI 元数据 (${doi})`);
    }
    const title = rawTitle || doi;

    const authors: string[] = Array.isArray(work.author)
      ? work.author
          .map((a) => {
            if (a.given || a.family) {
              return [a.given?.trim(), a.family?.trim()].filter(Boolean).join(' ');
            }
            return a.name?.trim() || '';
          })
          .filter(Boolean)
      : [];

    const dateParts =
      work.published?.['date-parts']?.[0] ??
      work['published-print']?.['date-parts']?.[0] ??
      work['published-online']?.['date-parts']?.[0] ??
      work.issued?.['date-parts']?.[0] ??
      work.created?.['date-parts']?.[0] ??
      [];
    const date = Array.isArray(dateParts) && dateParts.length > 0
      ? dateParts.map((n, idx) => (idx === 0 ? String(n) : String(n).padStart(2, '0'))).join('-')
      : undefined;
    const year = parseYear(dateParts?.[0], date);

    const venue =
      (Array.isArray(work['container-title']) && work['container-title'][0]
        ? String(work['container-title'][0]).trim()
        : '') ||
      (Array.isArray(work['short-container-title']) && work['short-container-title'][0]
        ? String(work['short-container-title'][0]).trim()
        : '') ||
      undefined;

    const itemType = mapCrossrefType(String(work.type || ''));
    const abstract = work.abstract
      ? decodeXmlEntities(String(work.abstract).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
      : undefined;

    const links = Array.isArray(work.link) ? work.link : [];
    const pdfLink = links.find(
      (l) =>
        typeof l.URL === 'string' &&
        (String(l['content-type'] || '').toLowerCase().includes('pdf') ||
          l.URL.toLowerCase().endsWith('.pdf'))
    );

    const resolvedDoi = work.DOI?.trim() || doi;
    const resolvedUrl = work.URL?.trim() || `https://doi.org/${resolvedDoi}`;
    const tags = Array.isArray(work.subject)
      ? work.subject.map((s) => String(s).trim()).filter(Boolean).slice(0, 8)
      : undefined;

    const paper: QuotePaperInput = {
      title,
      authors,
      year,
      venue,
      itemType,
      doi: resolvedDoi,
      url: resolvedUrl,
      pdfUrl: pdfLink?.URL,
      abstract,
      volume: work.volume !== undefined ? String(work.volume) : undefined,
      issue: work.issue !== undefined ? String(work.issue) : undefined,
      pages: work.page ? String(work.page) : undefined,
      publisher: work.publisher?.trim() || undefined,
      date,
      tags,
    };
    paper.citeKey = buildCiteKey(paper);
    return paper;
  }

  /**
   * 经 Web Kernel 调用 arXiv Atom API 解析论文元数据为标准化 QuotePaperInput
   */
  public async resolveArxiv(arxivIdRaw: string): Promise<QuotePaperInput> {
    const extracted = extractArxivId(arxivIdRaw);
    if (!extracted) {
      throw new Error(`无效的 arXiv ID: ${arxivIdRaw}`);
    }
    const cleanId = stripArxivVersion(extracted);
    const apiUrl = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(extracted)}`;
    const res = await this.kernels.web.fetchRaw(apiUrl, {
      headers: {
        accept: 'application/atom+xml, application/xml, text/xml',
        'user-agent': 'Union-QuoteSubengine/1.0',
      },
    });
    if (!res.ok) {
      throw new Error(`arXiv API 请求失败: HTTP ${res.status}`);
    }

    const xml = res.bodyText;
    const entryMatch = xml.match(/<entry>([\s\S]*?)<\/entry>/i);
    if (!entryMatch) {
      throw new Error(`未在 arXiv 找到 ID 为 ${arxivIdRaw} 的论文`);
    }
    const entry = entryMatch[1];

    const titleMatch = entry.match(/<title>([\s\S]*?)<\/title>/i);
    const summaryMatch = entry.match(/<summary>([\s\S]*?)<\/summary>/i);
    const publishedMatch = entry.match(/<published>([\s\S]*?)<\/published>/i);
    const doiMatch = entry.match(/<arxiv:doi[^>]*>([\s\S]*?)<\/arxiv:doi>/i);
    const journalMatch = entry.match(/<arxiv:journal_ref[^>]*>([\s\S]*?)<\/arxiv:journal_ref>/i);

    const title = decodeXmlEntities((titleMatch?.[1] || '').replace(/\s+/g, ' ').trim());
    if (!title || title.toLowerCase() === 'error') {
      throw new Error(`无效的 arXiv ID: ${arxivIdRaw}`);
    }

    const abstract = decodeXmlEntities((summaryMatch?.[1] || '').replace(/\s+/g, ' ').trim()) || undefined;
    const date = (publishedMatch?.[1] || '').trim().slice(0, 10) || undefined;
    const year = parseYear(undefined, date);
    const doi = doiMatch?.[1] ? normalizeDoi(doiMatch[1]) : undefined;
    const journalRef = decodeXmlEntities((journalMatch?.[1] || '').replace(/\s+/g, ' ').trim()) || undefined;

    const authors: string[] = [];
    const authorRegex = /<author>\s*<name>([\s\S]*?)<\/name>/gi;
    let m: RegExpExecArray | null;
    while ((m = authorRegex.exec(entry)) !== null) {
      const name = decodeXmlEntities(m[1]).replace(/\s+/g, ' ').trim();
      if (name) authors.push(name);
    }

    const tags: string[] = [];
    const catRegex = /<category[^>]*term="([^"]+)"/gi;
    while ((m = catRegex.exec(entry)) !== null) {
      if (m[1] && !tags.includes(m[1])) tags.push(m[1]);
    }

    const paper: QuotePaperInput = {
      title,
      authors,
      year,
      venue: journalRef || 'arXiv',
      itemType: journalRef ? 'journalArticle' : 'preprint',
      doi,
      arxivId: cleanId,
      url: `https://arxiv.org/abs/${cleanId}`,
      pdfUrl: `https://arxiv.org/pdf/${cleanId}.pdf`,
      abstract,
      date,
      tags: tags.slice(0, 8),
    };
    paper.citeKey = buildCiteKey(paper);
    return paper;
  }

  /**
   * 格式化论文引用（支持传入 QuotePaperInput 或已索引论文 Pointer ID / 别名）
   */
  public formatCitation(
    paperOrId: QuotePaperInput | string,
    style: QuoteCitationStyle
  ): FormatCitationResult {
    if (!isQuoteCitationStyle(style)) {
      throw new Error(
        `不支持的引用格式 "${String(style)}"，支持: ${QUOTE_CITATION_STYLES.join(' | ')}`
      );
    }
    let normalized: NormalizedQuotePaper;
    if (typeof paperOrId === 'string') {
      const node = this.kernels.pointer.resolve(paperOrId);
      if (!node || node.kind !== QUOTE_PAPER_KIND) {
        throw new Error(`论文节点不存在 (${paperOrId})`);
      }
      normalized = extractPaperFromNode(node);
    } else {
      normalized = normalizePaperInput(paperOrId);
    }

    return {
      style,
      citeKey: normalized.citeKey,
      text: formatPaperCitation(normalized, style),
    };
  }

  /**
   * 在 Pointer Kernel 中注册或幂等更新 `quote.paper` 节点，自动绑定强别名
   * （unipapers://<sourceKey> / doi:<doi> / arxiv:<id> 及显式别名）。
   */
  public upsertPaper(paperInput: QuotePaperInput): QuotePaperRecord {
    const normalized = normalizePaperInput(paperInput);
    const aliases = buildPaperAliases(normalized, paperInput.aliases);

    return this.kernels.db.transaction(() => {
      const existing = this.findExistingPaperNode(normalized, aliases);

      if (existing) {
        const prevPaper = extractPaperFromNode(existing);
        const merged = mergeNormalizedPaper(prevPaper, paperInput);
        const mergedAliases = buildPaperAliases(merged, [
          ...this.kernels.pointer.listAliases(existing.id),
          ...aliases,
        ]);
        const contentHash = sha256(
          JSON.stringify({
            title: merged.title,
            authors: merged.authors,
            year: merged.year ?? null,
            doi: merged.doi ?? null,
            arxivId: merged.arxivId ?? null,
            venue: merged.venue ?? null,
          })
        );
        const updatedNode = this.kernels.pointer.updateNode(existing.id, {
          kind: QUOTE_PAPER_KIND,
          label: merged.title,
          props: merged as unknown as Record<string, unknown>,
          replaceProps: true,
          contentHash,
        });
        for (const alias of mergedAliases) {
          this.kernels.pointer.bindAlias(updatedNode.id, alias);
        }
        return this.nodeToPaperRecord(updatedNode, false);
      }

      const contentHash = sha256(
        JSON.stringify({
          title: normalized.title,
          authors: normalized.authors,
          year: normalized.year ?? null,
          doi: normalized.doi ?? null,
          arxivId: normalized.arxivId ?? null,
          venue: normalized.venue ?? null,
        })
      );
      const createdNode = this.kernels.pointer.createAtom({
        kind: QUOTE_PAPER_KIND,
        label: normalized.title,
        props: normalized as unknown as Record<string, unknown>,
        contentHash,
        aliases,
      });
      return this.nodeToPaperRecord(createdNode, true);
    });
  }

  /**
   * 创建摘录原子节点（`quote.excerpt`），并通过 `PointerKernel.compose` 增量追加归属到论文节点下：
   * - 论文 `decompose(P_paper, { depth: 1 })` 即可展开其下全部摘录；
   * - `whereUsed(P_excerpt)` 可同时反向溯源到所属论文以及后续引用它的 map / card / office 复合结构。
   */
  public createExcerpt(input: CreateExcerptInput): CreateExcerptResult {
    const quoteText = typeof input.quoteText === 'string' ? input.quoteText.trim() : '';
    if (!quoteText) {
      throw new Error('createExcerpt: quoteText 必须为非空字符串');
    }
    if (!input.paperIdOrAlias && !input.paper) {
      throw new Error('createExcerpt: 必须提供 paperIdOrAlias 或 paper 之一');
    }

    return this.kernels.db.transaction(() => {
      let paperRecord: QuotePaperRecord;

      if (input.paperIdOrAlias) {
        const resolved = this.kernels.pointer.resolve(input.paperIdOrAlias);
        if (resolved) {
          if (resolved.kind !== QUOTE_PAPER_KIND) {
            throw new Error(
              `createExcerpt: 目标 Pointer 不是论文节点 (${input.paperIdOrAlias}, kind=${resolved.kind})`
            );
          }
          if (input.paper) {
            const merged = mergeNormalizedPaper(extractPaperFromNode(resolved), input.paper);
            const extraAliases = buildPaperAliases(merged, input.paper.aliases);
            const updated = this.kernels.pointer.updateNode(resolved.id, {
              label: merged.title,
              props: merged as unknown as Record<string, unknown>,
              replaceProps: true,
            });
            for (const alias of extraAliases) {
              this.kernels.pointer.bindAlias(updated.id, alias);
            }
            paperRecord = this.nodeToPaperRecord(updated, false);
          } else {
            paperRecord = this.nodeToPaperRecord(resolved, false);
          }
        } else if (input.paper) {
          const explicitAliases = [...(input.paper.aliases ?? [])];
          if (!input.paperIdOrAlias.startsWith('ptr:')) {
            explicitAliases.push(input.paperIdOrAlias);
          }
          paperRecord = this.upsertPaper({ ...input.paper, aliases: explicitAliases });
        } else {
          throw new Error(`createExcerpt: 论文节点不存在 (${input.paperIdOrAlias})`);
        }
      } else {
        paperRecord = this.upsertPaper(input.paper!);
      }

      const page =
        input.page !== undefined && input.page !== null && String(input.page).trim() !== ''
          ? String(input.page).trim()
          : undefined;
      const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim() : undefined;
      const color = typeof input.color === 'string' && input.color.trim() ? input.color.trim() : undefined;
      const locator =
        typeof input.locator === 'string' && input.locator.trim() ? input.locator.trim() : undefined;
      const tags = Array.isArray(input.tags)
        ? Array.from(new Set(input.tags.map((t) => String(t).trim()).filter(Boolean)))
        : [];

      const excerptProps: Record<string, unknown> = {
        paperId: paperRecord.id,
        paperTitle: paperRecord.paper.title,
        citeKey: paperRecord.paper.citeKey,
        quoteText,
        tags,
      };
      if (note !== undefined) excerptProps.note = note;
      if (page !== undefined) excerptProps.page = page;
      if (color !== undefined) excerptProps.color = color;
      if (locator !== undefined) excerptProps.locator = locator;
      if (input.extra && typeof input.extra === 'object' && !Array.isArray(input.extra)) {
        excerptProps.extra = { ...input.extra };
      }

      const excerptNode = this.kernels.pointer.createAtom({
        kind: QUOTE_EXCERPT_KIND,
        label: buildExcerptLabel(quoteText, page),
        props: excerptProps,
        contentHash: sha256(`${paperRecord.id}\n${quoteText}\n${page ?? ''}`),
        alias: input.alias,
        aliases: input.aliases,
      });

      // 通过 Pointer Kernel compose（增量追加模式）将摘录归属到论文节点下
      const composedPaperNode = this.kernels.pointer.compose({
        existingId: paperRecord.id,
        kind: QUOTE_PAPER_KIND,
        label: paperRecord.label,
        members: [
          {
            id: excerptNode.id,
            props: {
              role: 'excerpt',
              ...(page ? { page } : {}),
            },
          },
        ],
        replaceMembers: false,
      });

      const refreshedPaper = this.nodeToPaperRecord(composedPaperNode, paperRecord.created);
      const excerptRecord = this.nodeToExcerptRecord(excerptNode, composedPaperNode);

      return {
        paper: refreshedPaper,
        excerpt: excerptRecord,
      };
    });
  }

  /**
   * 经 PointerKernel.decompose(idOrAlias, { depth: 1 }) 获取论文元数据 + 全部下属摘录
   */
  public getPaper(idOrAlias: string): QuotePaperDetail | null {
    const resolved = this.kernels.pointer.resolve(idOrAlias);
    if (!resolved || resolved.kind !== QUOTE_PAPER_KIND) {
      return null;
    }
    const decomposed = this.kernels.pointer.decompose(resolved.id, { depth: 1 });
    const excerpts = decomposed.members
      .filter((m) => m.node.kind === QUOTE_EXCERPT_KIND)
      .map((m) => this.nodeToExcerptRecord(m.node, decomposed.root));

    return {
      ...this.nodeToPaperRecord(decomposed.root, false),
      excerpts,
      excerptCount: excerpts.length,
      decomposed,
    };
  }

  /**
   * 检索摘录列表（指定论文时经 Cypher 沿 CONTAINS 边检索，全局检索经 DbKernel SQL）
   */
  public listExcerpts(options: ListExcerptsOptions = {}): QuoteExcerptRecord[] {
    const query = options.query?.trim().toLowerCase() || '';
    const limit =
      typeof options.limit === 'number' && Number.isFinite(options.limit) && options.limit > 0
        ? Math.floor(options.limit)
        : 100;

    let nodes: PointerNode[] = [];
    let parentPaperNode: PointerNode | undefined;

    if (options.paperIdOrAlias) {
      const resolved = this.kernels.pointer.resolve(options.paperIdOrAlias);
      if (!resolved || resolved.kind !== QUOTE_PAPER_KIND) {
        return [];
      }
      parentPaperNode = resolved;
      const rows = this.kernels.pointer.queryCypher<{ e: PointerNode }>(
        'MATCH (p {id: $paperId})-[:CONTAINS]->(e:quote.excerpt) RETURN e ORDER BY e.createdAt DESC',
        { paperId: resolved.id }
      );
      nodes = rows.map((r) => r.e);
    } else {
      const rows = this.kernels.db.sqlQuery<RawNodeRow>(
        `SELECT id, kind, label, props_json, content_hash, canonical_hash, created_at, updated_at
         FROM nodes
         WHERE kind = ?
         ORDER BY created_at DESC`,
        [QUOTE_EXCERPT_KIND]
      );
      nodes = rows.map(mapRawRowToPointerNode);
    }

    const records = nodes.map((n) => this.nodeToExcerptRecord(n, parentPaperNode));
    const filtered = query
      ? records.filter((rec) => {
          const haystack = [
            rec.quoteText,
            rec.note ?? '',
            rec.paperTitle,
            rec.citeKey ?? '',
            rec.page ?? '',
            rec.tags.join(' '),
          ]
            .join('\n')
            .toLowerCase();
          return haystack.includes(query);
        })
      : records;

    return filtered.slice(0, limit);
  }

  /**
   * 导出 BibTeX 文本；若指定 targetVaultPath，则经 Vault Kernel 原子写入 Vault 文件
   */
  public exportBibtex(options: ExportBibtexOptions = {}): ExportBibtexResult {
    const paperNodes: PointerNode[] = [];
    const seen = new Set<string>();

    if (options.paperIds !== undefined) {
      for (const idOrAlias of options.paperIds) {
        const node = this.kernels.pointer.resolve(idOrAlias);
        if (!node || node.kind !== QUOTE_PAPER_KIND) {
          throw new Error(`exportBibtex: 论文节点不存在 (${idOrAlias})`);
        }
        if (!seen.has(node.id)) {
          seen.add(node.id);
          paperNodes.push(node);
        }
      }
    } else {
      const rows = this.kernels.db.sqlQuery<RawNodeRow>(
        `SELECT id, kind, label, props_json, content_hash, canonical_hash, created_at, updated_at
         FROM nodes
         WHERE kind = ?
         ORDER BY created_at ASC`,
        [QUOTE_PAPER_KIND]
      );
      for (const row of rows) {
        const node = mapRawRowToPointerNode(row);
        if (!seen.has(node.id)) {
          seen.add(node.id);
          paperNodes.push(node);
        }
      }
    }

    const entries = paperNodes.map((node) =>
      formatPaperCitation(extractPaperFromNode(node), 'bibtex')
    );
    const bibtex = entries.length > 0 ? `${entries.join('\n\n')}\n` : '';

    const result: ExportBibtexResult = {
      bibtex,
      count: paperNodes.length,
      paperIds: paperNodes.map((n) => n.id),
    };

    if (options.targetVaultPath && options.targetVaultPath.trim()) {
      const written = this.kernels.vault.writeTextAtomic(options.targetVaultPath.trim(), bibtex);
      result.writtenPath = written.relPath;
      result.contentHash = written.contentHash;
    }

    return result;
  }

  /** 返回已索引论文数与摘录数健康统计 */
  public health(): QuoteHealthResult {
    const rows = this.kernels.db.sqlQuery<{ kind: string; cnt: number }>(
      `SELECT kind, COUNT(1) AS cnt
       FROM nodes
       WHERE kind IN (?, ?)
       GROUP BY kind`,
      [QUOTE_PAPER_KIND, QUOTE_EXCERPT_KIND]
    );
    let paperCount = 0;
    let excerptCount = 0;
    for (const row of rows) {
      if (row.kind === QUOTE_PAPER_KIND) paperCount = Number(row.cnt);
      else if (row.kind === QUOTE_EXCERPT_KIND) excerptCount = Number(row.cnt);
    }
    return {
      ok: true,
      paperCount,
      excerptCount,
      supportedStyles: [...QUOTE_CITATION_STYLES],
    };
  }

  // ---------- 内部辅助 ----------

  private findExistingPaperNode(
    normalized: NormalizedQuotePaper,
    aliases: string[]
  ): PointerNode | null {
    // 1. 强别名精确匹配（unipapers:// / doi: / arxiv: / 显式别名）
    for (const alias of aliases) {
      const found = this.kernels.pointer.resolve(alias);
      if (found && found.kind === QUOTE_PAPER_KIND) {
        return found;
      }
    }

    // 2. 弱匹配兜底：当新论文无冲突强标识符时，按归一化 (title + year) 幂等复用
    const normTitle = normalized.title.toLowerCase();
    const candidates = this.kernels.db.sqlQuery<RawNodeRow>(
      `SELECT id, kind, label, props_json, content_hash, canonical_hash, created_at, updated_at
       FROM nodes
       WHERE kind = ? AND LOWER(label) = ?`,
      [QUOTE_PAPER_KIND, normTitle]
    );
    for (const row of candidates) {
      const node = mapRawRowToPointerNode(row);
      const existing = extractPaperFromNode(node);
      // 若双方均携带了不同的 DOI / arXiv / sourceKey，则属于不同论文，禁止误合并
      if (normalized.doi && existing.doi && normalized.doi.toLowerCase() !== existing.doi.toLowerCase()) {
        continue;
      }
      if (
        normalized.arxivId &&
        existing.arxivId &&
        normalized.arxivId.toLowerCase() !== existing.arxivId.toLowerCase()
      ) {
        continue;
      }
      if (
        normalized.sourceKey &&
        existing.sourceKey &&
        normalized.sourceKey !== existing.sourceKey
      ) {
        continue;
      }
      if (
        normalized.year !== undefined &&
        existing.year !== undefined &&
        normalized.year !== existing.year
      ) {
        continue;
      }
      return node;
    }

    return null;
  }

  private nodeToPaperRecord(node: PointerNode, created: boolean): QuotePaperRecord {
    return {
      id: node.id,
      kind: QUOTE_PAPER_KIND,
      label: node.label,
      aliases: this.kernels.pointer.listAliases(node.id),
      paper: extractPaperFromNode(node),
      node,
      created,
    };
  }

  private nodeToExcerptRecord(node: PointerNode, parentPaper?: PointerNode): QuoteExcerptRecord {
    const p = node.props ?? {};
    const paperId =
      typeof p.paperId === 'string' && p.paperId
        ? p.paperId
        : parentPaper?.id ?? '';
    const paperTitle =
      typeof p.paperTitle === 'string' && p.paperTitle
        ? p.paperTitle
        : parentPaper?.label ?? '';
    const citeKey =
      typeof p.citeKey === 'string'
        ? p.citeKey
        : typeof parentPaper?.props?.citeKey === 'string'
          ? (parentPaper.props.citeKey as string)
          : undefined;
    const quoteText = typeof p.quoteText === 'string' ? p.quoteText : node.label;
    const note = typeof p.note === 'string' && p.note ? p.note : undefined;
    const page = typeof p.page === 'string' && p.page ? p.page : undefined;
    const color = typeof p.color === 'string' && p.color ? p.color : undefined;
    const locator = typeof p.locator === 'string' && p.locator ? p.locator : undefined;
    const tags = Array.isArray(p.tags)
      ? p.tags.map((t) => String(t)).filter(Boolean)
      : [];

    const record: QuoteExcerptRecord = {
      id: node.id,
      kind: QUOTE_EXCERPT_KIND,
      label: node.label,
      paperId,
      paperTitle,
      quoteText,
      tags,
      aliases: this.kernels.pointer.listAliases(node.id),
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
      node,
    };
    if (citeKey) record.citeKey = citeKey;
    if (note) record.note = note;
    if (page) record.page = page;
    if (color) record.color = color;
    if (locator) record.locator = locator;
    return record;
  }
}
