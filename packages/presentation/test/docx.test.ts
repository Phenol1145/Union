import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DocNode } from '../src/contracts.ts';
import { docxParts } from '../dist/targets/docx.js';

let sequence = 0;
const text = (value: string): DocNode => ({ kind: 'text', key: 'private-' + ++sequence, attrs: { text: value }, children: [] });
const angle: DocNode = {
  kind: 'angle', key: 'private-angle', attrs: { hundredths: -4500, unit: '0.01 degree' }, children: [], alt: '−45.00°',
};
const group = (kind: 'report' | 'title' | 'body' | 'quiz' | 'question' | 'answer' | 'fallback',
  ...children: DocNode[]): DocNode => ({ kind, key: 'private-' + kind, attrs: {}, children });
const report = (...body: DocNode[]) => group('report', group('title', text('有向角度')), group('body', ...body));
const main = 'word/document.xml';

test('DOCX uses native styled paragraphs in contract order with no host metadata', () => {
  const quiz = group('quiz', group('question', text('A–B–C–D 的有向二面角是多少？')), group('answer', angle));
  const doc = report(quiz, text('实验结束'));
  const parts = docxParts(doc, new Map());
  assert.deepEqual(docxParts(doc, new Map(), 'a4'), parts);
  assert.match(parts['_rels/.rels'], /Target="word\/document.xml"/);
  assert.match(parts['word/_rels/document.xml.rels'], /Target="styles.xml"/);
  assert.match(parts['[Content_Types].xml'], /wordprocessingml.document.main\+xml/);
  assert.match(parts['word/styles.xml'], /w:styleId="Heading1".*?<w:outlineLvl w:val="0"/s);
  assert.deepEqual([...parts[main].matchAll(/<w:pStyle w:val="(\w+)"/g)].map(m => m[1]),
    ['Heading1', 'Question', 'Normal', 'Answer', 'Angle', 'Normal']);
  assert.match(parts[main], /有向角度.*问题.*A–B–C–D 的有向二面角是多少？.*答案.*−45\.00°.*实验结束/s);
  assert.doesNotMatch(JSON.stringify(parts), /private-|TargetMode|w:vanish|w:instrText|w:fldSimple|w:altChunk/);
});

test('an angle used as the title stays a native heading', () => {
  const doc = group('report', group('title', angle), group('body', text('测量结果')));
  assert.match(docxParts(doc, new Map())[main], /w:pStyle w:val="Heading1".*−45\.00°.*测量结果/s);
});

test('editable code keeps significant whitespace, inert XML and long tokens without inserting line wraps', () => {
  const token = 'A'.repeat(600) + '中文';
  const source = '\t  </w:t>&<w:fldSimple>\r\n\r\n' + token + '\r_x0041_ _x005F_x0042_   \n';
  const parts = docxParts({
    kind: 'code', key: 'private-source', attrs: { language: 'x<y', source, firstLine: 7 }, children: [],
  }, new Map(), 'a5');
  const xml = parts[main];
  assert.match(xml, /CodeLabel.*x&lt;y · 7.*w:pStyle w:val="Code"/s);
  assert.match(xml, /<w:tab\/><w:t xml:space="preserve">  &lt;\/w:t&gt;&amp;&lt;w:fldSimple&gt;/);
  assert.equal(xml.match(/<w:br\/>/g)?.length, 4);
  assert.ok(xml.includes(token));
  assert.doesNotMatch(xml, /_x0041_|_x005F_|<w:fldSimple/);
  assert.ok(xml.replace(/<[^>]+>/g, '').includes('_x0041_ _x005F_x0042_   '));
  assert.match(parts['word/styles.xml'], /<w:wordWrap w:val="0"/);
});

test('wide native tables fit both page widths and preserve duplicate labels, selected order and values', () => {
  const columns = ['k2', 'k1', 'k3', 'k4', 'k5', 'k6', 'k7', 'k8'].map(id => ({ id, label: '编号' }));
  const rows = Array.from({ length: 80 }, (_, i) => ({
    id: 'private-row' + i, cells: [{ type: 'integer' as const, value: i },
      ...['007', '', ' A ', '甲', '乙', '丙', '末'].map(value => ({ type: 'text' as const, value }))],
  }));
  const table: DocNode = { kind: 'table', key: 'private-table', attrs: { columns, rows }, children: [] };
  for (const paper of ['a4', 'a5'] as const) {
    const xml = docxParts(table, new Map(), paper)[main];
    const width = Number(xml.match(/<w:pgSz w:w="(\d+)"/)![1]);
    assert.equal(width, paper === 'a4' ? 11906 : 8391);
    const margins = [...xml.match(/<w:pgMar [^>]+>/)![0].matchAll(/w:(?:left|right)="(\d+)"/g)];
    const grid = [...xml.matchAll(/<w:gridCol w:w="(\d+)"/g)].map(m => Number(m[1]));
    assert.equal(grid.length, 8);
    assert.equal(grid.reduce((sum, w) => sum + w), width - margins.reduce((sum, m) => sum + Number(m[1]), 0));
    assert.equal(xml.match(/<w:tr>/g)?.length, 81);
    assert.equal(xml.match(/<w:tblHeader\/>/g)?.length, 1);
    assert.equal(xml.match(/>编号</g)?.length, 8);
    const row = (i: number) => [...xml.split('<w:tr>')[i + 1].matchAll(/<w:tc>(.*?)<\/w:tc>/gs)]
      .map(cell => cell[1].replace(/<[^>]+>/g, ''));
    assert.deepEqual(row(1), ['0', '007', '', ' A ', '甲', '乙', '丙', '末']);
    assert.deepEqual(row(80), ['79', '007', '', ' A ', '甲', '乙', '丙', '末']);
    assert.doesNotMatch(xml, /private-|k[1-8]|w:noWrap|w:trHeight/);
  }
});

test('inline pictures share only referenced media, retain alt and visible fallback, and preserve aspect ratio', () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAYAAACddGYaAAAAEUlEQVR4nGMQLSr4D8MMyBwAkNoLxXfhDqQAAAAASUVORK5CYII=';
  const figure = (id: string): DocNode => ({
    kind: 'figure', key: 'private-' + id, attrs: {}, alt: '图 "' + id + '" & 读数', resourceKey: 'private-plot',
    children: [group('fallback', text('图注 ' + id))],
  });
  const doc = report(figure('甲'), figure('乙'));
  const parts = docxParts(doc, new Map([['unused', 'IGNORE'], ['private-plot', 'data:image/png;base64,' + png]]), 'a5');
  assert.equal(parts['word/media/image1.png'], png);
  assert.equal(Object.keys(parts).filter(path => path.startsWith('word/media/')).length, 1);
  assert.match(parts['word/_rels/document.xml.rels'], /Target="media\/image1.png"/);
  assert.match(parts[main], /descr="图 &quot;甲&quot; &amp; 读数".*?图注 甲.*?图注 乙/s);
  assert.equal(parts[main].match(/<wp:inline[ >]/g)?.length, 2);
  assert.equal(parts[main].match(/<a:blip r:embed=/g)?.length, 2);
  const [, x, y] = parts[main].match(/<wp:extent cx="(\d+)" cy="(\d+)"/)!;
  assert.equal(Number(x) / Number(y), 1.5);
  assert.doesNotMatch(JSON.stringify(parts), /private-|IGNORE|TargetMode|data:image/);
  assert.throws(() => docxParts(doc, new Map()));
  assert.throws(() => docxParts(doc, new Map([['private-plot', 'https://example.invalid/plot']])));
});

test('Word keeps code lines together when a full block fits on the next page', () => {
  const style = docxParts(report(text('样例')), new Map())['word/styles.xml'];
  const code = style.match(/<w:style [^>]*w:styleId="Code">([\s\S]*?)<\/w:style>/)![1];
  assert.match(code, /<w:keepLines\/>/);
});
