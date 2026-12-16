/**
 * Quote Subengine — 纯函数文献标识符归一化、CiteKey 派生与 6 种学术引用格式化引擎
 *
 * 零外部 IO / 零副作用：
 * - 标识符提取：extractDoi / extractArxivId / normalizeDoi / normalizeArxivId
 * - 论文元数据归一化与确定性 citeKey 派生：normalizePaperInput / buildCiteKey
 * - 六种学术引用格式：bibtex | apa | ieee | mla | chicago | gbt7714
 */
import {
  QUOTE_CITATION_STYLES,
  type NormalizedQuotePaper,
  type QuoteCitationStyle,
  type QuotePaperInput,
} from './types.js';

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'of', 'in', 'on', 'at', 'to', 'for', 'by', 'with',
  'from', 'that', 'this', 'into', 'over', 'and', 'or', 'as', 'is', 'are',
  'via', 'towards', 'toward', 'using', 'based',
]);

export function isQuoteCitationStyle(value: unknown): value is QuoteCitationStyle {
  return (
    typeof value === 'string' &&
    (QUOTE_CITATION_STYLES as readonly string[]).includes(value)
  );
}

/** 从任意 URL / 文本 / 前缀字符串提取 DOI */
export function extractDoi(input: string): string | undefined {
  const s = input.trim();
  const match = s.match(/(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)/i);
  if (!match) return undefined;
  return match[1].replace(/[.,;)\]/]+$/, '');
}

/** 规范化 DOI（去除 doi: / https://doi.org/ 前缀与尾标点） */
export function normalizeDoi(input: string): string | undefined {
  const extracted = extractDoi(input);
  if (!extracted) return undefined;
  return extracted.trim();
}

/** 从任意 arXiv URL / 前缀 / 裸 ID 提取 arXiv 标识符 */
export function extractArxivId(input: string): string | undefined {
  const s = input.trim();
  const urlMatch = s.match(
    /arxiv\.org\/(?:abs|pdf)\/([0-9]{4}\.[0-9]{4,5}(?:v\d+)?|[a-z-]+\/[0-9]{7}(?:v\d+)?)/i
  );
  if (urlMatch) {
    return urlMatch[1].replace(/\.pdf$/i, '');
  }
  const prefixMatch = s.match(
    /^arxiv:\s*([0-9]{4}\.[0-9]{4,5}(?:v\d+)?|[a-z-]+\/[0-9]{7}(?:v\d+)?)$/i
  );
  if (prefixMatch) {
    return prefixMatch[1];
  }
  const bareMatch = s.match(/^([0-9]{4}\.[0-9]{4,5}(?:v\d+)?|[a-z-]+\/[0-9]{7}(?:v\d+)?)$/i);
  if (bareMatch) {
    return bareMatch[1];
  }
  return undefined;
}

/** 去除 arXiv 版本号后缀（v1/v2...）得到稳定主 ID */
export function stripArxivVersion(arxivId: string): string {
  return arxivId.trim().replace(/v\d+$/i, '');
}

/** 解码 XML 常见实体 */
export function decodeXmlEntities(str: string): string {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

interface ParsedAuthor {
  raw: string;
  first: string;
  last: string;
  isCjk: boolean;
  isSingle: boolean;
}

const CJK_REGEX = /[\u3400-\u9FFF\uF900-\uFAFF]/;

function normalizeAuthorEntry(entry: unknown): string {
  if (typeof entry === 'string') {
    return entry.replace(/\s+/g, ' ').trim();
  }
  if (entry && typeof entry === 'object') {
    const obj = entry as { firstName?: unknown; lastName?: unknown; name?: unknown; given?: unknown; family?: unknown };
    if (typeof obj.name === 'string' && obj.name.trim()) {
      return obj.name.replace(/\s+/g, ' ').trim();
    }
    const first = typeof obj.firstName === 'string' ? obj.firstName : typeof obj.given === 'string' ? obj.given : '';
    const last = typeof obj.lastName === 'string' ? obj.lastName : typeof obj.family === 'string' ? obj.family : '';
    return [first.trim(), last.trim()].filter(Boolean).join(' ').trim();
  }
  return '';
}

function parseAuthorName(rawInput: string): ParsedAuthor {
  const raw = rawInput.replace(/\s+/g, ' ').trim();
  if (!raw) {
    return { raw: 'Anonymous', first: '', last: 'Anonymous', isCjk: false, isSingle: true };
  }
  const isCjk = CJK_REGEX.test(raw);
  if (raw.includes(',')) {
    const [lastPart, ...rest] = raw.split(',');
    const last = lastPart.trim();
    const first = rest.join(' ').replace(/\s+/g, ' ').trim();
    return { raw, first, last: last || raw, isCjk, isSingle: !first };
  }
  if (isCjk && !raw.includes(' ')) {
    return { raw, first: '', last: raw, isCjk: true, isSingle: true };
  }
  const parts = raw.split(' ').filter(Boolean);
  if (parts.length <= 1) {
    return { raw, first: '', last: raw, isCjk, isSingle: true };
  }
  const last = parts[parts.length - 1];
  const first = parts.slice(0, -1).join(' ');
  return { raw, first, last, isCjk, isSingle: false };
}

function extractInitials(firstName: string, withDots: boolean): string {
  if (!firstName.trim()) return '';
  const tokens = firstName.trim().split(/\s+/).filter(Boolean);
  return tokens
    .map((tok) => {
      if (tok.includes('-')) {
        return tok
          .split('-')
          .filter(Boolean)
          .map((seg) => {
            const ch = seg.replace(/[^A-Za-z\u00C0-\u024F]/g, '').charAt(0).toUpperCase();
            return ch ? (withDots ? `${ch}.` : ch) : '';
          })
          .filter(Boolean)
          .join('-');
      }
      const ch = tok.replace(/[^A-Za-z\u00C0-\u024F]/g, '').charAt(0).toUpperCase();
      return ch ? (withDots ? `${ch}.` : ch) : '';
    })
    .filter(Boolean)
    .join(withDots ? ' ' : ' ');
}

/** 提取 4 位年份数字 */
export function parseYear(year?: number | string, date?: string): number | undefined {
  if (typeof year === 'number' && Number.isFinite(year) && year >= 1000 && year <= 9999) {
    return Math.floor(year);
  }
  const raw = year !== undefined ? String(year) : date ?? '';
  const m = raw.match(/\b(\d{4})\b/);
  return m ? Number(m[1]) : undefined;
}

/** 构造确定性、ASCII 安全的 BibTeX citeKey（如 vaswani2017attention） */
export function buildCiteKey(paper: Pick<QuotePaperInput, 'authors' | 'year' | 'date' | 'title' | 'citeKey'>): string {
  if (typeof paper.citeKey === 'string' && paper.citeKey.trim()) {
    const cleaned = paper.citeKey.trim().replace(/[^A-Za-z0-9_.:-]+/g, '');
    if (cleaned) return cleaned;
  }
  const authors = (paper.authors ?? []).map(normalizeAuthorEntry).filter(Boolean);
  const firstAuthor = authors.length > 0 ? parseAuthorName(authors[0]) : undefined;
  const authorSlug = (firstAuthor?.last ?? 'anon')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '') || 'anon';

  const year = parseYear(paper.year, paper.date);
  const yearSlug = year !== undefined ? String(year) : 'nd';

  const titleWords = String(paper.title ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const significantWord =
    titleWords.find((w) => w.length > 2 && !STOP_WORDS.has(w)) ??
    titleWords[0] ??
    'paper';

  return `${authorSlug}${yearSlug}${significantWord}`;
}

/** 归一化论文输入载荷 */
export function normalizePaperInput(input: QuotePaperInput): NormalizedQuotePaper {
  const title = typeof input.title === 'string' ? input.title.replace(/\s+/g, ' ').trim() : '';
  if (!title) {
    throw new Error('论文 title 必须为非空字符串');
  }
  const authors = Array.isArray(input.authors)
    ? input.authors.map(normalizeAuthorEntry).filter(Boolean)
    : [];
  const year = parseYear(input.year, input.date);
  const doi = input.doi ? normalizeDoi(input.doi) ?? input.doi.trim() : undefined;
  const rawArxiv = input.arxivId ? extractArxivId(input.arxivId) ?? input.arxivId.trim() : undefined;
  const arxivId = rawArxiv ? stripArxivVersion(rawArxiv) : undefined;
  const venue = input.venue?.trim() || undefined;
  const itemType =
    input.itemType?.trim() ||
    (arxivId && !venue ? 'preprint' : 'journalArticle');
  const url =
    input.url?.trim() ||
    (doi ? `https://doi.org/${doi}` : arxivId ? `https://arxiv.org/abs/${arxivId}` : undefined);
  const tags = Array.isArray(input.tags)
    ? Array.from(new Set(input.tags.map((t) => String(t).trim()).filter(Boolean)))
    : [];
  const citeKey = buildCiteKey({
    title,
    authors,
    year,
    date: input.date,
    citeKey: input.citeKey,
  });

  const normalized: NormalizedQuotePaper = {
    title,
    authors,
    itemType,
    citeKey,
    tags,
  };
  if (year !== undefined) normalized.year = year;
  if (venue) normalized.venue = venue;
  if (doi) normalized.doi = doi;
  if (arxivId) normalized.arxivId = arxivId;
  if (url) normalized.url = url;
  if (input.pdfUrl?.trim()) normalized.pdfUrl = input.pdfUrl.trim();
  if (input.abstract?.trim()) normalized.abstract = input.abstract.trim();
  if (input.volume?.trim()) normalized.volume = input.volume.trim();
  if (input.issue?.trim()) normalized.issue = input.issue.trim();
  if (input.pages?.trim()) normalized.pages = input.pages.trim();
  if (input.publisher?.trim()) normalized.publisher = input.publisher.trim();
  if (input.date?.trim()) normalized.date = input.date.trim();
  if (input.sourceKey?.trim()) normalized.sourceKey = input.sourceKey.trim();
  if (input.extra && typeof input.extra === 'object' && !Array.isArray(input.extra)) {
    normalized.extra = { ...input.extra };
  }
  return normalized;
}

// ---------- 六种学术引用格式实现 ----------

function escapeBibtexValue(val: string): string {
  return val.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
}

function formatBibtex(paper: NormalizedQuotePaper): string {
  const t = paper.itemType.toLowerCase();
  let entryType = 'article';
  if (t.includes('conference') || t.includes('proceeding')) {
    entryType = 'inproceedings';
  } else if (t === 'book' || t === 'monograph') {
    entryType = 'book';
  } else if (t === 'preprint' || (paper.arxivId && !paper.venue)) {
    entryType = 'misc';
  }

  const fields: Array<[string, string]> = [];
  if (paper.authors.length > 0) {
    const authorField = paper.authors
      .map((a) => {
        const p = parseAuthorName(a);
        return p.isSingle ? p.last : `${p.last}, ${p.first}`;
      })
      .join(' and ');
    fields.push(['author', authorField]);
  }
  fields.push(['title', `{${escapeBibtexValue(paper.title)}}`]);

  if (paper.venue) {
    if (entryType === 'inproceedings') {
      fields.push(['booktitle', escapeBibtexValue(paper.venue)]);
    } else if (entryType === 'article') {
      fields.push(['journal', escapeBibtexValue(paper.venue)]);
    } else if (entryType === 'misc') {
      fields.push(['howpublished', escapeBibtexValue(paper.venue)]);
    }
  }
  if (paper.publisher) {
    fields.push(['publisher', escapeBibtexValue(paper.publisher)]);
  }
  if (paper.year !== undefined) {
    fields.push(['year', String(paper.year)]);
  }
  if (paper.volume) {
    fields.push(['volume', escapeBibtexValue(paper.volume)]);
  }
  if (paper.issue) {
    fields.push(['number', escapeBibtexValue(paper.issue)]);
  }
  if (paper.pages) {
    fields.push(['pages', escapeBibtexValue(paper.pages)]);
  }
  if (paper.doi) {
    fields.push(['doi', escapeBibtexValue(paper.doi)]);
  }
  if (paper.arxivId) {
    fields.push(['eprint', escapeBibtexValue(paper.arxivId)]);
    fields.push(['archiveprefix', 'arXiv']);
  }
  if (paper.url) {
    fields.push(['url', escapeBibtexValue(paper.url)]);
  }

  const body = fields.map(([k, v]) => `  ${k} = {${v}}`).join(',\n');
  return `@${entryType}{${paper.citeKey},\n${body}\n}`;
}

function formatApaAuthors(authors: ParsedAuthor[]): string {
  if (authors.length === 0) return 'Anonymous';
  const fmt = (a: ParsedAuthor): string => {
    if (a.isSingle) return a.last;
    const init = extractInitials(a.first, true);
    return init ? `${a.last}, ${init}` : a.last;
  };
  const formatted = authors.map(fmt);
  if (formatted.length === 1) return formatted[0];
  if (formatted.length === 2) return `${formatted[0]}, & ${formatted[1]}`;
  if (formatted.length <= 20) {
    return `${formatted.slice(0, -1).join(', ')}, & ${formatted[formatted.length - 1]}`;
  }
  return `${formatted.slice(0, 19).join(', ')}, ... ${formatted[formatted.length - 1]}`;
}

function formatApa(paper: NormalizedQuotePaper): string {
  const parsedAuthors = paper.authors.map(parseAuthorName);
  const authorStr = formatApaAuthors(parsedAuthors);
  const yearStr = paper.year !== undefined ? `(${paper.year})` : '(n.d.)';
  const parts: string[] = [`${authorStr} ${yearStr}.`, `${paper.title}.`];

  if (paper.venue) {
    let venueSeg = paper.venue;
    if (paper.volume) {
      venueSeg += `, ${paper.volume}`;
      if (paper.issue) venueSeg += `(${paper.issue})`;
    }
    if (paper.pages) {
      venueSeg += `, ${paper.pages}`;
    }
    parts.push(`${venueSeg}.`);
  } else if (paper.publisher) {
    parts.push(`${paper.publisher}.`);
  }

  if (paper.doi) {
    parts.push(`https://doi.org/${paper.doi}`);
  } else if (paper.url) {
    parts.push(paper.url);
  }
  return parts.join(' ');
}

function formatIeeeAuthors(authors: ParsedAuthor[]): string {
  if (authors.length === 0) return 'Anonymous';
  const fmt = (a: ParsedAuthor): string => {
    if (a.isSingle) return a.last;
    const init = extractInitials(a.first, true);
    return init ? `${init} ${a.last}` : a.last;
  };
  if (authors.length > 6) {
    return `${fmt(authors[0])} et al.`;
  }
  const formatted = authors.map(fmt);
  if (formatted.length === 1) return formatted[0];
  if (formatted.length === 2) return `${formatted[0]} and ${formatted[1]}`;
  return `${formatted.slice(0, -1).join(', ')}, and ${formatted[formatted.length - 1]}`;
}

function formatIeee(paper: NormalizedQuotePaper): string {
  const parsedAuthors = paper.authors.map(parseAuthorName);
  const authorStr = formatIeeeAuthors(parsedAuthors);
  const isConf =
    paper.itemType.toLowerCase().includes('conference') ||
    paper.itemType.toLowerCase().includes('proceeding');

  const segments: string[] = [`${authorStr}, "${paper.title},"`];
  const tail: string[] = [];
  if (paper.venue) {
    tail.push(isConf ? `in ${paper.venue}` : paper.venue);
  } else if (paper.publisher) {
    tail.push(paper.publisher);
  }
  if (paper.volume) tail.push(`vol. ${paper.volume}`);
  if (paper.issue) tail.push(`no. ${paper.issue}`);
  if (paper.pages) tail.push(`pp. ${paper.pages}`);
  if (paper.year !== undefined) tail.push(String(paper.year));
  if (paper.doi) {
    tail.push(`doi: ${paper.doi}`);
  } else if (paper.arxivId) {
    tail.push(`arXiv:${paper.arxivId}`);
  }
  if (tail.length > 0) {
    segments.push(`${tail.join(', ')}.`);
  }
  return segments.join(' ');
}

function formatMlaAuthors(authors: ParsedAuthor[]): string {
  if (authors.length === 0) return 'Anonymous';
  const firstFmt = (a: ParsedAuthor): string => (a.isSingle ? a.last : `${a.last}, ${a.first}`);
  const normalFmt = (a: ParsedAuthor): string => (a.isSingle ? a.last : `${a.first} ${a.last}`);
  if (authors.length === 1) return firstFmt(authors[0]);
  if (authors.length === 2) return `${firstFmt(authors[0])}, and ${normalFmt(authors[1])}`;
  return `${firstFmt(authors[0])}, et al.`;
}

function formatMla(paper: NormalizedQuotePaper): string {
  const parsedAuthors = paper.authors.map(parseAuthorName);
  const authorStr = formatMlaAuthors(parsedAuthors).replace(/\.$/, '');
  const parts: string[] = [`${authorStr}.`, `"${paper.title}."`];

  const meta: string[] = [];
  if (paper.venue) meta.push(paper.venue);
  if (paper.volume) meta.push(`vol. ${paper.volume}`);
  if (paper.issue) meta.push(`no. ${paper.issue}`);
  if (paper.year !== undefined) meta.push(String(paper.year));
  if (paper.pages) meta.push(`pp. ${paper.pages}`);
  if (paper.doi) meta.push(`https://doi.org/${paper.doi}`);
  else if (paper.url) meta.push(paper.url);

  if (meta.length > 0) {
    parts.push(`${meta.join(', ')}.`);
  }
  return parts.join(' ');
}

function formatChicagoAuthors(authors: ParsedAuthor[]): string {
  if (authors.length === 0) return 'Anonymous';
  const firstFmt = (a: ParsedAuthor): string => (a.isSingle ? a.last : `${a.last}, ${a.first}`);
  const normalFmt = (a: ParsedAuthor): string => (a.isSingle ? a.last : `${a.first} ${a.last}`);
  if (authors.length === 1) return firstFmt(authors[0]);
  if (authors.length === 2) return `${firstFmt(authors[0])}, and ${normalFmt(authors[1])}`;
  if (authors.length <= 10) {
    const rest = authors.slice(1, -1).map(normalFmt);
    return `${firstFmt(authors[0])}, ${rest.join(', ')}, and ${normalFmt(authors[authors.length - 1])}`;
  }
  const head = [firstFmt(authors[0]), ...authors.slice(1, 7).map(normalFmt)];
  return `${head.join(', ')}, et al.`;
}

function formatChicago(paper: NormalizedQuotePaper): string {
  const parsedAuthors = paper.authors.map(parseAuthorName);
  const authorStr = formatChicagoAuthors(parsedAuthors).replace(/\.$/, '');
  const parts: string[] = [`${authorStr}.`];
  if (paper.year !== undefined) {
    parts.push(`${paper.year}.`);
  }
  parts.push(`"${paper.title}."`);

  if (paper.venue) {
    let venueStr = paper.venue;
    if (paper.volume) {
      venueStr += ` ${paper.volume}`;
      if (paper.issue) venueStr += `, no. ${paper.issue}`;
    }
    if (paper.pages) {
      venueStr += `: ${paper.pages}`;
    }
    parts.push(`${venueStr}.`);
  } else if (paper.publisher) {
    parts.push(`${paper.publisher}.`);
  }

  if (paper.doi) {
    parts.push(`https://doi.org/${paper.doi}.`);
  } else if (paper.url) {
    parts.push(`${paper.url}.`);
  }
  return parts.join(' ');
}

function formatGbt7714Authors(authors: ParsedAuthor[]): string {
  if (authors.length === 0) return '佚名';
  const hasCjk = authors.some((a) => a.isCjk);
  const fmt = (a: ParsedAuthor): string => {
    if (a.isCjk || a.isSingle) return a.raw;
    const init = extractInitials(a.first, false);
    return init ? `${a.last.toUpperCase()} ${init}` : a.last.toUpperCase();
  };
  const listed = authors.slice(0, 3).map(fmt);
  if (authors.length > 3) {
    listed.push(hasCjk ? '等' : 'et al');
  }
  return listed.join(', ');
}

function gbt7714TypeTag(paper: NormalizedQuotePaper): string {
  const t = paper.itemType.toLowerCase();
  if (t.includes('conference') || t.includes('proceeding')) return '[C]';
  if (t === 'book' || t === 'monograph') return '[M]';
  if (t === 'preprint' || (paper.arxivId && !paper.venue)) return '[EB/OL]';
  return '[J]';
}

function formatGbt7714(paper: NormalizedQuotePaper): string {
  const parsedAuthors = paper.authors.map(parseAuthorName);
  const authorStr = formatGbt7714Authors(parsedAuthors);
  const typeTag = gbt7714TypeTag(paper);
  const parts: string[] = [`${authorStr}. ${paper.title}${typeTag}.`];

  const pubParts: string[] = [];
  if (paper.venue) {
    pubParts.push(paper.venue);
  } else if (paper.publisher) {
    pubParts.push(paper.publisher);
  } else if (paper.arxivId) {
    pubParts.push(`arXiv:${paper.arxivId}`);
  }
  if (paper.year !== undefined) {
    let yr = String(paper.year);
    if (paper.volume) {
      yr += `, ${paper.volume}`;
      if (paper.issue) yr += `(${paper.issue})`;
    }
    if (paper.pages) yr += `: ${paper.pages}`;
    pubParts.push(yr);
  }
  if (pubParts.length > 0) {
    parts.push(`${pubParts.join(', ')}.`);
  }
  if (paper.doi) {
    parts.push(`DOI:${paper.doi}.`);
  } else if (paper.url) {
    parts.push(paper.url);
  }
  return parts.join(' ');
}

/** 格式化单篇论文为指定学术引用样式 */
export function formatPaperCitation(
  paperInput: QuotePaperInput | NormalizedQuotePaper,
  style: QuoteCitationStyle
): string {
  if (!isQuoteCitationStyle(style)) {
    throw new Error(
      `不支持的引用格式 "${String(style)}"，支持: ${QUOTE_CITATION_STYLES.join(' | ')}`
    );
  }
  const paper = normalizePaperInput(paperInput);
  switch (style) {
    case 'bibtex':
      return formatBibtex(paper);
    case 'apa':
      return formatApa(paper);
    case 'ieee':
      return formatIeee(paper);
    case 'mla':
      return formatMla(paper);
    case 'chicago':
      return formatChicago(paper);
    case 'gbt7714':
      return formatGbt7714(paper);
  }
}
