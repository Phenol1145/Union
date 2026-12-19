import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { docxParts, pdfLayout, type DocNode } from '@uni/presentation';
import { DocExportError } from './docErrors.js';

export type PagedTarget = 'docx' | 'pdf';
export type Paper = 'a4' | 'a5';
interface Row { cells: { text: string }[] }
interface WordDocument {
  paragraphs: string[];
  tables: { header: Row; dataRows: Row[]; repeatHeader: boolean }[];
  images: string[];
  order: ('table' | 'image' | 'paragraph')[];
}
interface PdfDocument {
  pages: { width: number; height: number; text: string; images: number }[];
}

// The engine already packages bin/ with its distribution. No render dependency
// is started during ordinary HTML/SVG use. Neither source paths nor a shell are involved.
function worker(operation: PagedTarget | 'read-docx' | 'read-pdf', input: string | Buffer, paper?: Paper) {
  const path = fileURLToPath(new URL('../../bin/paged-export.py', import.meta.url));
  const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
    ['-I', '-B', path, operation, ...(paper ? [paper] : [])],
    { input, timeout: 45_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  if (result.error || result.status === 69 || result.status === 2) throw new DocExportError('PAGED_ENGINE_UNAVAILABLE');
  if (result.status !== 0) throw new DocExportError(operation.startsWith('read-') ? 'READBACK_FAILED' : 'PAGED_LAYOUT_FAILED');
  return result.stdout;
}

function invalid(): never { throw new DocExportError('READBACK_FAILED'); }

/** Read the bytes independently. The reader receives no view tree, pins or original document. */
export function openDocx({ content }: { content: Buffer }): WordDocument {
  return JSON.parse(worker('read-docx', content).toString('utf8'));
}

export function openPdf({ content }: { content: Buffer }): PdfDocument {
  return JSON.parse(worker('read-pdf', content).toString('utf8'));
}

type Values = [string, string][];
function checkWord(view: WordDocument, values: Values) {
  const actual: Values = [];
  let p = 0, i = 0, t = 0;
  for (const kind of view.order) {
    if (kind === 'paragraph') actual.push(['paragraph', view.paragraphs[p++]]);
    if (kind === 'image') actual.push(['image', view.images[i++]]);
    if (kind === 'table') {
      const { header, dataRows, repeatHeader } = view.tables[t++];
      if (!repeatHeader) invalid();
      for (const { text } of header.cells) actual.push(['header', text]);
      for (const row of dataRows) {
        if (row.cells.length !== header.cells.length) invalid();
        for (const { text } of row.cells) actual.push(['cell', text]);
      }
    }
  }
  const expected = values.map(([kind, value]) => {
    if (kind === 'image') return [kind, createHash('sha256').update(Buffer.from(value.split(',')[1], 'base64')).digest('hex')];
    return [kind === 'cell' || kind === 'header' ? kind : 'paragraph', value.replace(/\r\n?/g, '\n')];
  });
  if (!isDeepStrictEqual(actual, expected)) invalid();
}

// PDF readers reconstruct whitespace from positioning. Check all other characters
// in order, allowing a table header to repeat only at a page boundary inside that table.
function checkPdf(view: PdfDocument, values: Values, paper: Paper) {
  const compact = (s: string) => s.replace(/\s/gu, '');
  let expected = '', images = 0;
  const tables: { start: number; end: number; heading: string }[] = [];
  for (let i = 0; i < values.length; i++) {
    const [kind, value] = values[i];
    if (kind === 'image') { images++; continue; }
    if (kind === 'header' && values[i - 1]?.[0] !== 'header') {
      tables.push({ start: expected.length, end: 0, heading: '' });
    }
    const s = compact(value);
    expected += s;
    if (kind === 'header') tables.at(-1)!.heading += s;
    if (kind === 'cell') tables.at(-1)!.end = expected.length;
  }
  let offset = 0;
  const [width, height] = paper === 'a5' ? [420, 595] : [595, 842];
  for (const page of view.pages) {
    if (Math.abs(page.width - width) > 2 || Math.abs(page.height - height) > 2) invalid();
    let text = compact(page.text);
    const table = tables.find(t => offset > t.start && offset < t.end);
    if (table) {
      if (!text.startsWith(table.heading)) invalid();
      text = text.slice(table.heading.length);
    }
    if (!expected.startsWith(text, offset)) invalid();
    offset += text.length;
    images -= page.images;
  }
  if (offset !== expected.length || images > 0) invalid();
}

export function renderPaged(doc: DocNode, target: PagedTarget, images: ReadonlyMap<string, string>,
    values: Values, paper: Paper = 'a4') {
  if (target === 'docx') {
    const content = worker(target, JSON.stringify(docxParts(doc, images, paper)));
    checkWord(openDocx({ content }), values);
    return content;
  }
  const content = worker(target, pdfLayout(doc, images, paper), paper);
  checkPdf(openPdf({ content }), values, paper);
  return content;
}
