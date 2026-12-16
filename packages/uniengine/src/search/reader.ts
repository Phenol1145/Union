/**
 * UniSearch — Pure HTML Reader, Markdown Converter & Search Result Parsers
 *
 * Zero external dependencies, zero bare `fetch`, zero bare `node:fs`.
 * - Decodes HTML entities (named, decimal, hex)
 * - Strips `<script>`, `<style>`, `<noscript>`, `<svg>`, `<iframe>`, comments
 * - Extracts `<title>`, readable text, clean Markdown, links, and excerpt
 * - Parses DuckDuckGo HTML search results (unwrapping `/l/?uddg=...` redirects)
 * - Parses SearXNG JSON search results
 */
import type { ExtractedReadablePage, SearchPageLink, SearchResultItem } from './types.js';

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '-',
  mdash: '--',
  hellip: '...',
  lsquo: "'",
  rsquo: "'",
  ldquo: '"',
  rdquo: '"',
  copy: '(c)',
  reg: '(R)',
  trade: '(TM)',
};

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, code: string) => {
    if (code.startsWith('#x') || code.startsWith('#X')) {
      const cp = Number.parseInt(code.slice(2), 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    if (code.startsWith('#')) {
      const cp = Number.parseInt(code.slice(1), 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    const lower = code.toLowerCase();
    return lower in NAMED_ENTITIES ? NAMED_ENTITIES[lower] : match;
  });
}

export function stripTags(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<\/?(?:b|strong|i|em|u|s|span|code|mark|small|sub|sup|a)\b[^>]*>/gi, '')
      .replace(/<[^>]*>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

export function assertHttpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}": only http and https are allowed`);
  }
  return parsed;
}

export function extractDomain(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function resolveHttpHref(href: string, baseUrl?: string): string | null {
  const trimmed = decodeHtmlEntities(href).trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('javascript:') || trimmed.startsWith('mailto:')) {
    return null;
  }
  try {
    const resolved = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

function stripNoiseBlocks(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, '')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, '')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '');
}

function extractTitleFromHtml(html: string): string {
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch) {
    const t = stripTags(titleMatch[1]);
    if (t) return t;
  }
  const ogMatch =
    html.match(/<meta\b[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["'][^>]*>/i) ??
    html.match(/<meta\b[^>]*content=["']([^"']+)["'][^>]*property=["']og:title["'][^>]*>/i);
  if (ogMatch) {
    const t = decodeHtmlEntities(ogMatch[1]).trim();
    if (t) return t;
  }
  const h1Match = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1Match) {
    const t = stripTags(h1Match[1]);
    if (t) return t;
  }
  return '';
}

function selectMainHtml(cleaned: string): string {
  const mainMatch = cleaned.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  if (mainMatch && stripTags(mainMatch[1]).length >= 40) {
    return mainMatch[1];
  }
  const articleMatch = cleaned.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  if (articleMatch && stripTags(articleMatch[1]).length >= 40) {
    return articleMatch[1];
  }
  const bodyMatch = cleaned.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const base = bodyMatch ? bodyMatch[1] : cleaned;
  const withoutChrome = base
    .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, '')
    .replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, '')
    .replace(/<aside\b[^>]*>[\s\S]*?<\/aside>/gi, '');
  return stripTags(withoutChrome).length >= 20 ? withoutChrome : base;
}

function extractLinksFromHtml(html: string, baseUrl?: string, maxLinks = 100): SearchPageLink[] {
  const links: SearchPageLink[] = [];
  const seen = new Set<string>();
  const re = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const rawHref = m[1] ?? m[2] ?? m[3] ?? '';
    const resolved = resolveHttpHref(rawHref, baseUrl);
    if (!resolved || seen.has(resolved)) continue;
    const text = stripTags(m[4]);
    seen.add(resolved);
    links.push({ text: text || resolved, url: resolved });
    if (links.length >= maxLinks) break;
  }
  return links;
}

function normalizeWhitespaceLines(raw: string): string {
  const lines = raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim());

  const out: string[] = [];
  let blankRun = 0;
  for (const line of lines) {
    if (line.length === 0) {
      blankRun += 1;
      if (blankRun <= 1 && out.length > 0) out.push('');
    } else {
      blankRun = 0;
      out.push(line);
    }
  }
  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return out.join('\n');
}

function htmlToMarkdown(fragment: string, baseUrl?: string): string {
  let md = fragment;

  md = md.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner: string) => {
    const code = decodeHtmlEntities(inner.replace(/<[^>]*>/g, '')).trim();
    return `\n\n\`\`\`\n${code}\n\`\`\`\n\n`;
  });

  md = md.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner: string) => {
    const code = stripTags(inner);
    return code ? `\`${code}\`` : '';
  });

  md = md.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level: string, inner: string) => {
    const text = stripTags(inner);
    if (!text) return '';
    return `\n\n${'#'.repeat(Number(level))} ${text}\n\n`;
  });

  md = md.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner: string) => {
    const text = stripTags(inner);
    if (!text) return '';
    return `\n\n> ${text}\n\n`;
  });

  md = md.replace(
    /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi,
    (_m, h1: string, h2: string, h3: string, inner: string) => {
      const text = stripTags(inner);
      const resolved = resolveHttpHref(h1 ?? h2 ?? h3 ?? '', baseUrl);
      if (!text && !resolved) return '';
      if (!resolved) return text;
      return `[${text || resolved}](${resolved})`;
    }
  );

  md = md.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner: string) => {
    const text = decodeHtmlEntities(inner.replace(/<[^>]*>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();
    return text ? `\n- ${text}` : '';
  });

  md = md
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|header|tr|ul|ol|dl|dt|dd|table|figure|figcaption)>/gi, '\n\n')
    .replace(/<(p|div|section|article|hr)\b[^>]*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '');

  return normalizeWhitespaceLines(decodeHtmlEntities(md));
}

function htmlToReadableText(fragment: string): string {
  const withBreaks = fragment
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(h[1-6]|p|div|section|article|li|blockquote|pre|tr|ul|ol)>/gi, '\n\n')
    .replace(/<[^>]*>/g, ' ');
  return normalizeWhitespaceLines(decodeHtmlEntities(withBreaks));
}

function truncateText(input: string, maxChars?: number): string {
  if (!maxChars || maxChars <= 0 || input.length <= maxChars) return input;
  return `${input.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
}

export function extractReadablePage(
  body: string,
  options: { url?: string; contentType?: string; maxChars?: number } = {}
): ExtractedReadablePage {
  const ct = (options.contentType ?? 'text/html').toLowerCase();
  const isHtml =
    ct.includes('html') ||
    ct.includes('xhtml') ||
    /<!doctype\s+html|<html\b|<body\b|<p\b|<h[1-6]\b/i.test(body.slice(0, 1024));

  if (!isHtml) {
    const plain = normalizeWhitespaceLines(body);
    const trimmed = truncateText(plain, options.maxChars);
    const fallbackTitle = options.url ? extractDomain(options.url) || options.url : 'Document';
    return {
      title: fallbackTitle,
      text: trimmed,
      markdown: trimmed,
      links: [],
      excerpt: truncateText(plain.replace(/\s+/g, ' ').trim(), 280),
    };
  }

  const cleaned = stripNoiseBlocks(body);
  const title = extractTitleFromHtml(cleaned) || (options.url ? extractDomain(options.url) : 'Untitled');
  const mainHtml = selectMainHtml(cleaned);
  const links = extractLinksFromHtml(mainHtml, options.url);
  const rawText = htmlToReadableText(mainHtml);
  const rawMarkdown = htmlToMarkdown(mainHtml, options.url);
  const excerpt = truncateText(rawText.replace(/\s+/g, ' ').trim(), 280);

  return {
    title,
    text: truncateText(rawText, options.maxChars),
    markdown: truncateText(rawMarkdown, options.maxChars),
    links,
    excerpt,
  };
}

export function unwrapDuckDuckGoUrl(rawHref: string): string | null {
  const decoded = decodeHtmlEntities(rawHref).trim();
  if (!decoded) return null;

  let candidate = decoded;
  if (candidate.startsWith('//')) {
    candidate = `https:${candidate}`;
  } else if (candidate.startsWith('/')) {
    candidate = `https://duckduckgo.com${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    if (
      (parsed.hostname === 'duckduckgo.com' || parsed.hostname.endsWith('.duckduckgo.com')) &&
      parsed.pathname.startsWith('/l/')
    ) {
      const uddg = parsed.searchParams.get('uddg');
      if (uddg) {
        const target = new URL(uddg);
        if (target.protocol === 'http:' || target.protocol === 'https:') {
          return target.toString();
        }
      }
      return null;
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function parseDuckDuckGoHtml(html: string, limit = 10): SearchResultItem[] {
  const cleaned = stripNoiseBlocks(html);
  const results: SearchResultItem[] = [];
  const seen = new Set<string>();

  const linkRe =
    /<a\b[^>]*class\s*=\s*["'][^"']*\b(?:result__a|result-link)\b[^"']*["'][^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
  const linkReAlt =
    /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*class\s*=\s*["'][^"']*\b(?:result__a|result-link)\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;

  interface RawAnchorMatch {
    index: number;
    endIndex: number;
    href: string;
    title: string;
  }

  const anchors: RawAnchorMatch[] = [];
  const collectAnchors = (re: RegExp): void => {
    let m: RegExpExecArray | null;
    while ((m = re.exec(cleaned)) !== null) {
      const href = m[1] ?? m[2] ?? m[3] ?? '';
      const title = stripTags(m[4]);
      anchors.push({
        index: m.index,
        endIndex: m.index + m[0].length,
        href,
        title,
      });
    }
  };
  collectAnchors(linkRe);
  collectAnchors(linkReAlt);
  anchors.sort((a, b) => a.index - b.index);

  const uniqueAnchors: RawAnchorMatch[] = [];
  for (const a of anchors) {
    if (uniqueAnchors.length === 0 || a.index !== uniqueAnchors[uniqueAnchors.length - 1].index) {
      uniqueAnchors.push(a);
    }
  }

  const snippetRe =
    /<(?:a|div|span|td)\b[^>]*class\s*=\s*["'][^"']*\b(?:result__snippet|result-snippet)\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|span|td)>/i;

  for (let i = 0; i < uniqueAnchors.length; i += 1) {
    const anchor = uniqueAnchors[i];
    const url = unwrapDuckDuckGoUrl(anchor.href);
    if (!url || seen.has(url)) continue;

    const nextStart = i + 1 < uniqueAnchors.length ? uniqueAnchors[i + 1].index : cleaned.length;
    const windowHtml = cleaned.slice(anchor.endIndex, Math.min(nextStart, anchor.endIndex + 4000));
    const snippetMatch = windowHtml.match(snippetRe);
    const snippet = snippetMatch ? stripTags(snippetMatch[1]) : '';

    seen.add(url);
    results.push({
      title: anchor.title || url,
      url,
      snippet,
      domain: extractDomain(url),
    });
    if (results.length >= limit) break;
  }

  return results;
}

export function parseSearxngJson(raw: unknown, limit = 10): SearchResultItem[] {
  if (!raw || typeof raw !== 'object') return [];
  const list = (raw as { results?: unknown }).results;
  if (!Array.isArray(list)) return [];

  const results: SearchResultItem[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const rawUrl = typeof rec.url === 'string' ? rec.url.trim() : '';
    if (!rawUrl) continue;
    let validUrl: string;
    try {
      validUrl = assertHttpUrl(rawUrl).toString();
    } catch {
      continue;
    }
    if (seen.has(validUrl)) continue;
    seen.add(validUrl);

    const title =
      typeof rec.title === 'string' && rec.title.trim().length > 0
        ? decodeHtmlEntities(rec.title.trim())
        : validUrl;
    const snippet =
      typeof rec.content === 'string'
        ? stripTags(rec.content)
        : typeof rec.snippet === 'string'
          ? stripTags(rec.snippet)
          : '';
    results.push({
      title,
      url: validUrl,
      snippet,
      domain: extractDomain(validUrl),
    });
    if (results.length >= limit) break;
  }
  return results;
}
