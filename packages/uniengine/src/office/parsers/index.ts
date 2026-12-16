import * as crypto from 'node:crypto';
import * as path from 'node:path';
import type { OfficeDocHeading, OfficeSheetData, OfficeSlideItem } from '../libreoffice.js';
import { parseCsv, serializeCsv } from './csvParser.js';
import { parseDocxBuffer, type ParsedDocSection } from './docxParser.js';
import { parsePptxBuffer } from './pptxParser.js';
import { parseXlsxBuffer } from './xlsxParser.js';
import { SimpleZipReader, type ZipEntry } from './zipReader.js';

export {
  SimpleZipReader,
  parseCsv,
  serializeCsv,
  parseDocxBuffer,
  parseXlsxBuffer,
  parsePptxBuffer,
};
export type { ZipEntry, ParsedDocSection };

export type OfficeParsedKind = 'docx' | 'xlsx' | 'pptx' | 'csv';

export type OfficeDocumentSection = ParsedDocSection;

export interface OfficeParsedDocumentBase {
  ok: true;
  kind: OfficeParsedKind;
  /** 原始文件扩展名（docx/doc/rtf/odt/xlsx/xls/ods/csv/pptx/ppt/odp） */
  format: string;
  fileName: string;
  filePath?: string;
  contentHash: string;
  title: string;
  /** 纯文本摘要（上限 320 字符） */
  summary: string;
  /** 纯文本全文 */
  rawText: string;
  headings: OfficeDocHeading[];
  paragraphs: string[];
  sections: OfficeDocumentSection[];
  sheets: OfficeSheetData[];
  slides: OfficeSlideItem[];
  backend: 'pure-js';
  durationMs: number;
}

export const PARSEABLE_OFFICE_EXTENSIONS: ReadonlySet<string> = new Set([
  'docx', 'doc', 'rtf', 'odt',
  'xlsx', 'xls', 'ods', 'csv', 'tsv',
  'pptx', 'ppt', 'odp',
]);

export function detectParsedOfficeKind(fileName: string): { kind: OfficeParsedKind; ext: string } | null {
  const base = path.basename(fileName.trim());
  const dot = base.lastIndexOf('.');
  if (dot < 0) return null;
  const ext = base.slice(dot + 1).toLowerCase();
  if (!PARSEABLE_OFFICE_EXTENSIONS.has(ext)) return null;
  if (ext === 'csv' || ext === 'tsv') return { kind: 'csv', ext };
  if (ext === 'xlsx' || ext === 'xls' || ext === 'ods') return { kind: 'xlsx', ext };
  if (ext === 'pptx' || ext === 'ppt' || ext === 'odp') return { kind: 'pptx', ext };
  return { kind: 'docx', ext };
}

function buildSummary(rawText: string, maxChars = 320): string {
  const compact = rawText.replace(/\s+/g, ' ').trim();
  if (!compact) return '';
  return compact.length > maxChars ? `${compact.slice(0, maxChars - 1)}…` : compact;
}

function sheetsToPlainText(sheets: OfficeSheetData[]): string {
  const parts: string[] = [];
  for (const sheet of sheets) {
    const lines = sheet.rows.map((row) => row.join('\t')).filter((line) => line.trim().length > 0);
    parts.push(`[${sheet.name}]\n${lines.join('\n')}`);
  }
  return parts.join('\n\n').trim();
}

function slidesToPlainText(slides: OfficeSlideItem[]): string {
  const parts: string[] = [];
  for (const slide of slides) {
    const lines = [`Slide ${slide.index}: ${slide.title}`, ...slide.bullets];
    if (slide.notes) lines.push(`Notes: ${slide.notes}`);
    parts.push(lines.join('\n'));
  }
  return parts.join('\n\n').trim();
}

/**
 * 纯 JS Office 统一结构化文档解析（零 VSCode / 零 LibreOffice 依赖）
 */
export function parseOfficeDocumentBuffer(
  buffer: Buffer,
  fileName: string,
  options: { filePath?: string } = {}
): OfficeParsedDocumentBase {
  const started = Date.now();
  const detected = detectParsedOfficeKind(fileName);
  if (!detected) {
    throw new Error(
      `不支持的 Office 解析格式: ${fileName}（支持: ${Array.from(PARSEABLE_OFFICE_EXTENSIONS).join('/')}）`
    );
  }

  const baseName = path.basename(fileName.trim());
  const contentHash = crypto.createHash('sha256').update(buffer).digest('hex');

  if (detected.kind === 'csv') {
    const text = buffer.toString('utf8');
    const rows = parseCsv(text, detected.ext === 'tsv' ? '\t' : undefined);
    const sheetName = path.basename(baseName, path.extname(baseName)) || 'CSV';
    const sheets: OfficeSheetData[] = [{ name: sheetName, rows }];
    const rawText = sheetsToPlainText(sheets);
    return {
      ok: true,
      kind: 'csv',
      format: detected.ext,
      fileName: baseName,
      filePath: options.filePath,
      contentHash,
      title: sheetName,
      summary: buildSummary(rawText),
      rawText,
      headings: [],
      paragraphs: [],
      sections: [],
      sheets,
      slides: [],
      backend: 'pure-js',
      durationMs: Date.now() - started,
    };
  }

  if (detected.kind === 'xlsx') {
    const parsed = parseXlsxBuffer(buffer, baseName);
    const rawText = sheetsToPlainText(parsed.sheets);
    const stem = path.basename(baseName, path.extname(baseName)) || baseName;
    return {
      ok: true,
      kind: 'xlsx',
      format: detected.ext,
      fileName: baseName,
      filePath: options.filePath,
      contentHash,
      title: stem,
      summary: buildSummary(rawText),
      rawText,
      headings: [],
      paragraphs: [],
      sections: [],
      sheets: parsed.sheets,
      slides: [],
      backend: 'pure-js',
      durationMs: Date.now() - started,
    };
  }

  if (detected.kind === 'pptx') {
    const parsed = parsePptxBuffer(buffer, baseName);
    const rawText = slidesToPlainText(parsed.slides);
    return {
      ok: true,
      kind: 'pptx',
      format: detected.ext,
      fileName: baseName,
      filePath: options.filePath,
      contentHash,
      title: parsed.title || baseName,
      summary: buildSummary(rawText),
      rawText,
      headings: [],
      paragraphs: [],
      sections: [],
      sheets: [],
      slides: parsed.slides,
      backend: 'pure-js',
      durationMs: Date.now() - started,
    };
  }

  // docx / odt / rtf / doc
  const parsed = parseDocxBuffer(buffer, baseName);
  return {
    ok: true,
    kind: 'docx',
    format: detected.ext,
    fileName: baseName,
    filePath: options.filePath,
    contentHash,
    title: parsed.title || baseName,
    summary: buildSummary(parsed.rawText),
    rawText: parsed.rawText,
    headings: parsed.headings,
    paragraphs: parsed.paragraphs,
    sections: parsed.sections,
    sheets: [],
    slides: [],
    backend: 'pure-js',
    durationMs: Date.now() - started,
  };
}
