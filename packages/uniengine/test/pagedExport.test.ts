import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as product from '../dist/product/index.js';
import { sampleReport, projection, source } from './pagedExport.fixture.mjs';

const targets = ['pdf', 'docx'] as const;
const approved = {
  confirmLosses: ['page.layout', 'code.layout', 'figure.3d', 'quiz.expand', 'table.structure'] as const,
  resources: { view3d: projection },
};
const narrow = { ...approved, paper: 'a5' as const };
function service(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'paged-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return new product.ProductExportService({ workspaceRoot: join(root, 'host'), productRoot: join(root, 'out') });
}

test('DOCX keeps editable paragraphs, selected typed cells, duplicate headers, code and the approved PNG', () => {
  const doc = product.bake(sampleReport(), 'docx', approved);
  assert.equal(doc.content.subarray(0, 2).toString(), 'PK');
  const view = product.openDocx(doc);
  assert.deepEqual(view.tables[0].header.cells.map(c => c.text), ['编号', '编号']);
  assert.deepEqual(view.tables[0].dataRows[0].cells.map(c => c.text), ['0', '007']);
  assert.equal(view.tables[0].repeatHeader, true);
  assert.ok(view.paragraphs.includes('−45.00°'));
  assert.ok(view.paragraphs.includes(source.replace(/\r\n?/g, '\n')));
  assert.deepEqual(view.images, [doc.resources[0].digest]);
  assert.doesNotMatch(JSON.stringify(view), /view3d|SENTINEL|sample-table|HIDDEN|private-/);
  assert.equal(doc.losses.some(loss => loss.code === 'table.structure'), false);
});

test('PDF reopens with Chinese, signed unit, both quiz sides and repeated headers on narrow pages', () => {
  const doc = product.bake(sampleReport(100, true), 'pdf', narrow);
  assert.equal(doc.content.subarray(0, 5).toString(), '%PDF-');
  const view = product.openPdf(doc);
  assert.ok(view.pages.length >= 3);
  const pages = view.pages.map(page => page.text.replace(/\s/g, ''));
  assert.match(pages.join(''), /晶体测量报告.*问题.*A–B–C–D.*有向二面角是多少？.*答案.*−45\.00°/s);
  assert.ok(pages.filter(page => page.includes('编号编号')).length >= 2);
  assert.match(pages.join(''), /编号编号.*0007.*R099.*END_OF_SAMPLE/s);
  assert.ok(view.pages.every(p => p.width < 425 && p.height < 600 && p.text.trim()));
  assert.ok(view.pages.some(p => p.images > 0));
  assert.ok(doc.losses.some(loss => loss.code === 'table.structure'));
});

test('wide editable Word tables preserve every row and column in source order', () => {
  const doc = product.openDocx(product.bake(sampleReport(75, true), 'docx', narrow));
  const { header, dataRows } = doc.tables[0];
  assert.equal(header.cells.length, 8);
  assert.equal(dataRows.length, 75);
  assert.deepEqual(dataRows[74].cells.slice(0, 3).map(c => c.text), ['74', 'R074', 'A']);
});

for (const target of targets) {
  test(target + ' reports layout, interaction and 3D losses separately, before rendering', () => {
    const root = sampleReport();
    assert.throws(() => product.bake(root, target, { resources: approved.resources }), err => {
      const e = err as product.DocExportError;
      assert.equal(e.code, 'LOSS_NOT_CONFIRMED');
      const codes = e.losses!.map(l => l.code).sort();
      assert.deepEqual(codes, approved.confirmLosses.filter(c => c !== 'table.structure' || target === 'pdf').sort());
      return e.losses!.every(l => !l.confirmed && !!l.key && !!l.replacement);
    });
    for (const action of ['rotate3d', 'quiz.expand']) {
      assert.throws(() => product.bake(root, target, { ...approved, requiredInteractions: [action] }),
        { code: 'UNSUPPORTED_INTERACTION' });
    }
    assert.throws(() => product.bake(root, target), { code: 'MISSING_RESOURCE' });
    assert.throws(() => product.bake(root, target, { ...approved, paper: 'unknown' }), { code: 'INVALID_PAPER' });
    assert.throws(() => product.bake(root, target, { ...approved, authorize: () => false }), { code: 'EXPORT_DENIED' });
    assert.throws(() => product.bake({ kind: 'hole' }, target, approved), { code: 'UNRESOLVED' });
  });

  test(target + ' publishes binary bytes atomically and preserves the last good artifact on failure', t => {
    const host = service(t);
    const name = 'last.' + target;
    const doc = host.publishDoc(sampleReport(), target, name, approved);
    const bytes = readFileSync(doc.absPath);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), doc.contentHash);
    assert.deepEqual(bytes, doc.content);
    const read = target === 'pdf' ? product.openPdf : product.openDocx;
    assert.throws(() => read({ target, content: bytes.subarray(0, 24) }), { code: 'READBACK_FAILED' });
    let calls = 0;
    assert.throws(() => host.publishDoc(sampleReport(), target, name, {
      ...approved, authorize: () => ++calls === 1,
    }), { code: 'EXPORT_DENIED' });
    assert.deepEqual(readFileSync(doc.absPath), bytes);
    assert.deepEqual(readdirSync(host.productRoot), [name]);
  });
}

test('PDF and DOCX reopen from the product folder alone after the source workspace is moved away', t => {
  const host = service(t);
  mkdirSync(host.workspaceRoot, { recursive: true });
  for (const target of targets) host.publishDoc(sampleReport(), target, 'reports/lab.' + target, approved);
  renameSync(host.workspaceRoot, host.workspaceRoot + '-offline');
  const reports = join(host.productRoot, 'reports');
  assert.deepEqual(readdirSync(reports).sort(), ['lab.docx', 'lab.pdf']);
  const pdf = readFileSync(join(reports, 'lab.pdf'));
  const pages = product.openPdf({ target: 'pdf', content: pdf }).pages.map(page => page.text.replace(/\s/g, ''));
  assert.match(pages.join(''), /−45\.00°/);
  const docx = product.openDocx({ target: 'docx', content: readFileSync(join(reports, 'lab.docx')) });
  assert.deepEqual(docx.tables[0].dataRows[0].cells.map(c => c.text), ['0', '007']);
  assert.ok(docx.paragraphs.includes('−45.00°'));
  for (const bytes of [pdf, readFileSync(join(reports, 'lab.docx'))]) {
    assert.ok(!bytes.includes(host.workspaceRoot));
  }
});

for (const target of targets) {
  test('a damaged temporary ' + target + ' never replaces the previous file', t => {
    const host = service(t);
    const name = 'report.' + target;
    const previous = host.publishDoc(sampleReport(), target, name, approved);
    assert.throws(() => host.publishDoc(sampleReport(), target, name, {
      ...approved, authorize() {
        const tmp = readdirSync(host.productRoot).find(f => f.includes('.tmp.'));
        if (tmp) writeFileSync(join(host.productRoot, tmp), 'truncated');
        return true;
      },
    }), { code: 'READBACK_FAILED' });
    assert.deepEqual(readFileSync(previous.absPath), previous.content);
    assert.deepEqual(readdirSync(host.productRoot), [name]);
  });
}

test('the format matrix distinguishes editable tables, static answers and native interactivity', () => {
  assert.equal(product.docCapabilities.html.quiz, 'expand');
  assert.equal(product.docCapabilities.svg.table, 'drawing');
  assert.equal(product.docCapabilities.pdf.table, 'printed');
  assert.equal(product.docCapabilities.docx.table, 'editable');
  for (const target of targets) {
    assert.equal(product.docCapabilities[target].quiz, 'both');
    assert.equal(product.docCapabilities[target].figure, 'static');
  }
});

test('a row wider than the printable area is rejected without truncating its cells', () => {
  const attrs = { columns: Array.from({ length: 60 }, (_, i) => ({ id: 'k' + i, label: '值' })), rows: [] };
  for (const target of targets) {
    assert.throws(() => product.bake({ kind: 'table', key: 't', children: [], attrs }, target, narrow),
      { code: 'PAGED_LAYOUT_FAILED' });
  }
});
