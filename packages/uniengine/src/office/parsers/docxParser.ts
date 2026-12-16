import type { OfficeDocHeading } from '../libreoffice.js';
import { SimpleZipReader } from './zipReader.js';

export interface ParsedDocSection {
  index: number;
  title: string;
  level: number;
  paragraphs: string[];
  text: string;
}

export interface ParsedDocResult {
  format: string;
  fileName: string;
  title: string;
  headings: OfficeDocHeading[];
  paragraphs: string[];
  sections: ParsedDocSection[];
  rawText: string;
}

interface RawBlock {
  text: string;
  headingLevel?: number;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function buildSectionsFromBlocks(blocks: RawBlock[], fallbackTitle: string): ParsedDocSection[] {
  const sections: ParsedDocSection[] = [];
  const introParagraphs: string[] = [];
  let current: { title: string; level: number; paragraphs: string[] } | null = null;

  for (const block of blocks) {
    if (block.headingLevel !== undefined) {
      if (current) {
        sections.push({
          index: sections.length + 1,
          title: current.title,
          level: current.level,
          paragraphs: current.paragraphs,
          text: [current.title, ...current.paragraphs].filter(Boolean).join('\n\n'),
        });
      }
      current = { title: block.text, level: block.headingLevel, paragraphs: [] };
    } else if (current) {
      current.paragraphs.push(block.text);
    } else {
      introParagraphs.push(block.text);
    }
  }

  if (current) {
    sections.push({
      index: sections.length + 1,
      title: current.title,
      level: current.level,
      paragraphs: current.paragraphs,
      text: [current.title, ...current.paragraphs].filter(Boolean).join('\n\n'),
    });
  }

  if (introParagraphs.length > 0) {
    const introSection: ParsedDocSection = {
      index: 1,
      title: sections.length === 0 ? fallbackTitle : '导言',
      level: 0,
      paragraphs: introParagraphs,
      text: introParagraphs.join('\n\n'),
    };
    const merged = [introSection, ...sections];
    return merged.map((sec, idx) => ({ ...sec, index: idx + 1 }));
  }

  return sections;
}

/**
 * 纯 JS 文档结构解析（.docx / .odt / .rtf / .doc 兜底）
 */
export function parseDocxBuffer(buffer: Buffer, fileName: string): ParsedDocResult {
  const dot = fileName.lastIndexOf('.');
  const ext = dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : 'docx';

  if (ext === 'rtf') {
    return parseRtf(buffer.toString('utf8'), fileName);
  }
  if (ext === 'odt') {
    return parseOdt(buffer, fileName);
  }

  try {
    const zip = new SimpleZipReader(buffer);
    const docXml = zip.readText('word/document.xml');

    if (!docXml) {
      return fallbackParseDoc(buffer, fileName, ext || 'docx');
    }

    const paragraphs: string[] = [];
    const headings: OfficeDocHeading[] = [];
    const blocks: RawBlock[] = [];

    const pMatches = docXml.match(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g);
    if (pMatches) {
      for (const pXml of pMatches) {
        const tMatches = pXml.match(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g);
        let text = '';
        if (tMatches) {
          text = tMatches.map((t) => t.replace(/<[^>]+>/g, '')).join('');
        }
        text = decodeXmlEntities(text.trim());
        if (!text) continue;

        let headingLevel: number | undefined;
        const styleMatch = pXml.match(/<w:pStyle\b[^>]*w:val="([^"]*)"/);
        if (styleMatch) {
          const styleVal = styleMatch[1].toLowerCase();
          const headingMatch = styleVal.match(/heading\s*(\d)|标题\s*(\d)/);
          if (headingMatch) {
            headingLevel = Math.min(6, Math.max(1, parseInt(headingMatch[1] || headingMatch[2] || '1', 10)));
            headings.push({ level: headingLevel, text });
          }
        }

        paragraphs.push(text);
        blocks.push({ text, headingLevel });
      }
    }

    const title = headings[0]?.text || paragraphs[0]?.slice(0, 60) || fileName;
    const sections = buildSectionsFromBlocks(blocks, title);

    return {
      format: ext || 'docx',
      fileName,
      title,
      headings,
      paragraphs: paragraphs.length > 0 ? paragraphs : ['(空文档)'],
      sections,
      rawText: paragraphs.join('\n\n'),
    };
  } catch {
    return fallbackParseDoc(buffer, fileName, ext || 'docx');
  }
}

function parseOdt(buffer: Buffer, fileName: string): ParsedDocResult {
  try {
    const zip = new SimpleZipReader(buffer);
    const xml = zip.readText('content.xml');
    if (!xml) return fallbackParseDoc(buffer, fileName, 'odt');

    const paragraphs: string[] = [];
    const headings: OfficeDocHeading[] = [];
    const blocks: RawBlock[] = [];

    const matches = xml.match(/<(text:h|text:p)\b[^>]*>([\s\S]*?)<\/\1>/g);
    if (matches) {
      for (const m of matches) {
        const isHeading = m.startsWith('<text:h');
        const text = decodeXmlEntities(m.replace(/<[^>]+>/g, '').trim());
        if (!text) continue;

        let headingLevel: number | undefined;
        if (isHeading) {
          const levelMatch = m.match(/text:outline-level="(\d+)"/);
          headingLevel = Math.min(6, Math.max(1, levelMatch ? parseInt(levelMatch[1], 10) : 1));
          headings.push({ level: headingLevel, text });
        }
        paragraphs.push(text);
        blocks.push({ text, headingLevel });
      }
    }

    const title = headings[0]?.text || paragraphs[0]?.slice(0, 60) || fileName;
    const sections = buildSectionsFromBlocks(blocks, title);

    return {
      format: 'odt',
      fileName,
      title,
      headings,
      paragraphs,
      sections,
      rawText: paragraphs.join('\n\n'),
    };
  } catch {
    return fallbackParseDoc(buffer, fileName, 'odt');
  }
}

function parseRtf(text: string, fileName: string): ParsedDocResult {
  const stripped = text
    .replace(/\\par\b/gi, '\n')
    .replace(/\\tab\b/gi, '\t')
    .replace(/\\[a-z0-9-]+\s?/gi, '')
    .replace(/[{}]/g, '')
    .trim();

  const paragraphs = stripped
    .split('\n')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  const title = paragraphs[0]?.slice(0, 60) || fileName;
  const sections = buildSectionsFromBlocks(
    paragraphs.map((p) => ({ text: p })),
    title
  );

  return {
    format: 'rtf',
    fileName,
    title,
    headings: [],
    paragraphs: paragraphs.length > 0 ? paragraphs : ['(空 RTF 文档)'],
    sections,
    rawText: stripped,
  };
}

function fallbackParseDoc(buffer: Buffer, fileName: string, format: string): ParsedDocResult {
  const str = buffer.toString('utf8').replace(/[^\x20-\x7E\u4e00-\u9fa5\r\n\t]/g, ' ');
  const lines = str
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 4);

  const paragraphs = lines.length > 0 ? lines.slice(0, 50) : ['(二进制 Office 文档，已载入)'];
  const sections = buildSectionsFromBlocks(
    paragraphs.map((p) => ({ text: p })),
    fileName
  );

  return {
    format,
    fileName,
    title: fileName,
    headings: [],
    paragraphs,
    sections,
    rawText: lines.join('\n\n'),
  };
}
