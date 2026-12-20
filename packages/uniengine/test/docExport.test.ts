import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderDoc } from '@uni/presentation';
import { buildTypedViewsFixture } from '../../../scripts/workflow/typed-views.fixture.mjs';
import * as product from '../dist/product/index.js';

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { parseDocument, DomUtils } from 'htmlparser2';

const { snapshots } = buildTypedViewsFixture();
const field = (roleId: string) => ({ path: [{ roleId }] });
const angle = {
  component: 'Angle', key: 'angle',
  props: { hundredths: field('hundredths'), unit: field('unit') },
};
const quiz = {
  component: 'Quiz', key: 'quiz',
  slots: {
    question: [
      { component: 'Sequence', key: 'atoms', props: { items: field('atom'), separator: '–' } },
      { component: 'Text', key: 'prompt', props: { value: ' 的有向二面角是多少？' } },
    ],
    answer: [angle],
  },
};
function render(root: any, input = snapshots.measurement) {
  return renderDoc({ v: 1, id: 'lab', revision: '1', input: input.schema, root }, input);
}

test('public bake opens an offline quiz with a signed answer and an angle diagram', () => {
  const doc = render(quiz);
  assert.equal(typeof product.bake, 'function');
  const artifact = product.bake(doc, 'html');
  assert.equal(product.reopenOffline(artifact).answer, '−45.00°');
  assert.match(artifact.content, /<details>.*?<summary>.*?A–B–C–D.*?<\/summary>.*?<svg.*?<path/s);
  assert.deepEqual(artifact.losses, []);
});

const block = (component: string, key: string) => ({ component, key, props: { block: field(key) } });
function report() {
  const input = structuredClone(snapshots.measurement);
  for (const roleId of ['table', 'code']) {
    const fields = input.content.fields;
    fields.push({ roleId, occurrenceId: roleId, order: fields.length, input: snapshots[roleId].content });
  }
  return render({
    component: 'Report', key: 'private-report',
    slots: {
      title: [{ component: 'Text', key: 'title', props: { value: '测量报告' } }],
      body: [quiz, block('Table', 'table'), block('Code', 'code')],
    },
  }, input);
}
const figure = {
  component: 'Figure', key: 'figure', props: { resource: 'private-plot', alt: '数据图' },
  slots: { fallback: [angle] },
};
const image = { width: 1, height: 1, revision: 'private-v3', rgba: Uint8Array.of(42, 23, 12, 255) };
const resources = { 'private-plot': image };
const staticOptions = { confirmLosses: ['quiz.expand', 'table.structure', 'code.layout'] as const };

test('HTML keeps selected rows, duplicate labels and CRLF source without leaking keys or hidden columns', () => {
  const artifact = product.bake(report(), 'html');
  const document = parseDocument(artifact.content);
  const texts = (name: string) => DomUtils.getElementsByTagName(name, document).map(DomUtils.textContent);
  assert.deepEqual(texts('th'), ['编号', '编号']);
  assert.deepEqual(texts('td'), ['0', '007']);
  assert.deepEqual(texts('code'), ['  A\r\n\r\nB\r\n']);
  assert.equal(texts('table').length, 1);
  assert.equal(texts('pre').length, 1);
  assert.doesNotMatch(artifact.content, /private-report|sample|HIDDEN_CELL_SENTINEL|workspace|k[123]|内部/);
  assert.equal(artifact.contentHash, createHash('sha256').update(artifact.content).digest('hex'));
});

test('escaping keeps raw code inert, with leading blank lines and trailing mixed line endings', () => {
  const input = structuredClone(snapshots.code);
  const source = '\n  </code></pre><script>bad()</script>\r&<img src=x onerror=bad()>\r\n';
  input.content.block = { kind: 'code', language: 'x" onload="alert(1)', source, firstLine: 7 };
  const doc = render({ key: 'source', component: 'Code', props: { block: { path: [] } } }, input);
  for (const target of ['html', 'svg'] as const) {
    const { content } = product.bake(doc, target, staticOptions);
    const dom = parseDocument(content, { xmlMode: target === 'svg' });
    assert.equal(DomUtils.findAll(node => ['script', 'img'].includes(node.name) ||
      Object.keys(node.attribs).some(name => /^on/i.test(name)), dom.children).length, 0);
    if (target === 'html') {
      assert.equal(DomUtils.textContent(DomUtils.getElementsByTagName('code', dom)[0]), source);
      assert.match(content, /Content-Security-Policy/);
    } else assert.match(content, /&lt;script&gt;bad\(\)&lt;\/script&gt;/);
  }
});

test('static SVG requires all losses, retains both quiz sides and draws a signed arc with a readable table', () => {
  const doc = report();
  assert.throws(() => product.bake(doc, 'svg'), { code: 'LOSS_NOT_CONFIRMED' });
  assert.throws(() => product.bake(doc, 'svg', { confirmLosses: ['quiz.expand'] }), { code: 'LOSS_NOT_CONFIRMED' });
  const artifact = product.bake(doc, 'svg', staticOptions);
  assert.deepEqual(artifact.losses.map(loss => loss.code), ['quiz.expand', 'table.structure', 'code.layout']);
  assert.ok(artifact.losses.every(loss => loss.confirmed && loss.key && loss.reason && loss.replacement));
  const svg = parseDocument(artifact.content, { xmlMode: true });
  const texts = DomUtils.getElementsByTagName('text', svg).map(DomUtils.textContent);
  assert.ok(texts.join('').includes('A–B–C–D 的有向二面角是多少？'));
  assert.ok(texts.includes('−45.00°'));
  assert.match(texts.join(''), /编号编号0007/);
  assert.ok(DomUtils.getElementsByTagName('path', svg).some(p => /A\s*\d/.test(p.attribs.d)));
  assert.doesNotMatch(artifact.content, /<script|<foreignObject|private-report|HIDDEN_CELL_SENTINEL/);
});

test('no fallback silently replaces a missing, remote or malformed figure', () => {
  const doc = render(figure);
  for (const target of ['html', 'svg'] as const) {
    assert.throws(() => product.bake(doc, target), { code: 'MISSING_RESOURCE' });
    for (const bad of ['https://example.invalid/a', { ...image, rgba: Uint8Array.of(1) }]) {
      assert.throws(() => product.bake(doc, target, { resources: { 'private-plot': bad } }), { code: 'INVALID_RESOURCE' });
    }
    const marked = { resources: { 'private-plot': { ...image, interactive3d: true } } };
    assert.throws(() => product.bake(doc, target, marked), { code: 'LOSS_NOT_CONFIRMED' });
    const result = product.bake(doc, target, { ...marked, confirmLosses: ['figure.3d'] });
    assert.deepEqual(result.losses.map(item => item.code), ['figure.3d']);
    assert.throws(() => product.bake(doc, target, { ...marked, confirmLosses: ['figure.3d'],
      requiredInteractions: ['rotate3d'] }), { code: 'UNSUPPORTED_INTERACTION' });
  }
  assert.throws(() => product.bake(render(quiz), 'svg', { ...staticOptions, requiredInteractions: ['quiz.expand'] }),
    { code: 'UNSUPPORTED_INTERACTION' });
});

test('only approved referenced pixels survive as an embedded PNG and the receipt stays private', () => {
  const doc = render(figure);
  for (const target of ['html', 'svg'] as const) {
    const artifact = product.bake(doc, target, { resources: { ...resources, unused: image } });
    assert.equal(artifact.resources.length, 1);
    assert.equal(artifact.resources[0].revision, 'private-v3');
    assert.doesNotMatch(artifact.content, /private-plot|unused|private-v3|https:|file:/);
    const bytes = Buffer.from(artifact.content.match(/data:image\/png;base64,([^"]+)"/)![1], 'base64');
    assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
    assert.equal(bytes.subarray(37, 41).toString(), 'IDAT');
    assert.deepEqual(Array.from(inflateSync(bytes.subarray(41, 41 + bytes.readUInt32BE(33)))), [0, 42, 23, 12, 255]);
    assert.equal(artifact.resources[0].digest, createHash('sha256').update(bytes).digest('hex'));
  }
});

test('bad trees, pointers, private paths and internal anchors fail closed before serialization', () => {
  const doc = report();
  const text = doc.children[0].children[0];
  for (const value of ['ptr:secret', 'unimap://doc/x', 'unidataset://code/x', 'vault://secret', 'file:///secret',
    '/Users/private/workspace', 'C:\\Users\\private', '<!-- unidit:slot secret -->', 'unpaired\uD800']) {
    assert.throws(() => product.bake({ ...text, attrs: { text: value } }, 'html'));
  }
  for (const bad of [
    { kind: 'ref', target: {} }, { kind: 'hole' }, { ...text, pointerRef: 'secret' },
    { ...text, attrs: { text: { kind: 'ref' } } }, { ...render(quiz), children: [] },
    { ...render(angle), alt: '+45°' }, { ...render(angle), attrs: { hundredths: -4500, unit: 'radians' } },
  ]) assert.throws(() => product.bake(bad, 'html'));
  const malformed = structuredClone(doc);
  malformed.children[1].children[1].attrs.rows[0].cells.push({ type: 'text', value: 'secret' });
  assert.throws(() => product.bake(malformed, 'html'));
  let called = false;
  const accessor = { ...text, get attrs() { called = true; return { text: 'bad' }; } };
  assert.throws(() => product.bake(accessor, 'html'));
  assert.equal(called, false);
  assert.throws(() => product.bake(doc, 'rtf'), { code: 'UNSUPPORTED_TARGET' });
});

function localProduct(t: import('node:test').TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'union-doc-export-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspaceRoot = path.join(root, 'private');
  const productRoot = path.join(root, 'product');
  fs.mkdirSync(workspaceRoot);
  return new product.ProductExportService({ workspaceRoot, productRoot });
}

test('publish atomically, close the source, then reopen just the deliverables', t => {
  const service = localProduct(t);
  const doc = report();
  for (const target of ['html', 'svg'] as const) {
    service.publishDoc(doc, target, 'reports/lab.' + target, staticOptions);
  }
  fs.renameSync(service.workspaceRoot, service.workspaceRoot + '-offline');
  const reports = path.join(service.productRoot, 'reports');
  assert.deepEqual(fs.readdirSync(reports).sort(), ['lab.html', 'lab.svg']);
  for (const target of ['html', 'svg'] as const) {
    const content = fs.readFileSync(path.join(reports, 'lab.' + target), 'utf8');
    assert.equal(product.reopenOffline({ target, content }).answer, '−45.00°');
    assert.ok(!content.includes(service.workspaceRoot));
  }
});

for (const target of ['html', 'svg'] as const) {
  test(target + ' keeps the previous delivery on missing resources, revocation or temporary file damage', t => {
    const service = localProduct(t);
    const name = 'last.' + target;
    const previous = service.publishDoc(render(quiz), target, name, staticOptions);
    assert.throws(() => service.publishDoc(render(figure), target, name, staticOptions), { code: 'MISSING_RESOURCE' });
    let authorized = true;
    assert.throws(() => service.publishDoc(report(), target, name, {
      ...staticOptions,
      authorize() {
        const allowed = authorized;
        authorized = false;
        return allowed;
      },
    }), { code: 'EXPORT_DENIED' });
    assert.throws(() => service.publishDoc(report(), target, name, {
      ...staticOptions,
      authorize() {
        for (const file of fs.readdirSync(service.productRoot)) {
          if (file !== name) fs.writeFileSync(path.join(service.productRoot, file), 'truncated');
        }
        return true;
      },
    }), { code: 'READBACK_FAILED' });
    assert.deepEqual(fs.readdirSync(service.productRoot), [name]);
    assert.equal(fs.readFileSync(previous.absPath, 'utf8'), previous.content);
  });
}

test('output path cannot escape through absolute names, mismatched extensions or symlinked folders', t => {
  const service = localProduct(t);
  fs.mkdirSync(service.productRoot);
  fs.symlinkSync(service.workspaceRoot, path.join(service.productRoot, 'shortcut'), 'dir');
  for (const name of ['../escape.html', '/absolute.html', 'path.svg', 'shortcut/leak.html']) {
    assert.throws(() => service.publishDoc(render(quiz), 'html', name), { code: 'INVALID_OUTPUT_PATH' });
  }
  assert.deepEqual(fs.readdirSync(service.workspaceRoot), []);
  assert.deepEqual(fs.readdirSync(service.productRoot), ['shortcut']);
});

test('URL literals in inert code survive, but cannot create a remote request or activate a script', () => {
  const input = structuredClone(snapshots.code);
  const source = '// https://example.org/guide\n<script src="http://example.invalid/a.js"></script>\n';
  input.content.block.source = source;
  const doc = render({ key: 'sample', component: 'Code', props: { block: { path: [] } } }, input);
  for (const target of ['html', 'svg'] as const) {
    const artifact = product.bake(doc, target, staticOptions);
    assert.deepEqual(product.reopenOffline(artifact).values, [['code', source]]);
    assert.doesNotMatch(artifact.content, /<script|<a\s|<img|<image\b/);
  }
});

test('SVG breaks long lines into positioned runs without dropping tabs or splitting user-perceived characters', () => {
  const input = structuredClone(snapshots.code);
  const source = '\t' + '角e\u0301'.repeat(200) + '\t末\r\n';
  input.content.block.source = source;
  const doc = render({ key: 'sample', component: 'Code', props: { block: { path: [] } } }, input);
  const artifact = product.bake(doc, 'svg', staticOptions);
  const dom = parseDocument(artifact.content, { xmlMode: true });
  const runs = DomUtils.getElementsByTagName('tspan', dom);
  assert.ok(runs.length > 2);
  assert.ok(runs.every(node => !DomUtils.textContent(node).startsWith('\u0301')));
  assert.ok(Number(DomUtils.getElementsByTagName('svg', dom)[0].attribs.width) < 1400);
  assert.deepEqual(product.reopenOffline(artifact).values, [['code', source.replace('\r\n', '\n')]]);
});

test('malformed permission options do not grant export or silently accept losses', () => {
  const doc = render(quiz);
  assert.throws(() => product.bake(doc, 'html', { authorize: false }), { code: 'EXPORT_DENIED' });
  assert.throws(() => product.bake(doc, 'svg', { confirmLosses: 'quiz.expand' }), { code: 'LOSS_NOT_CONFIRMED' });
  assert.throws(() => product.bake(doc, 'html', { requiredInteractions: null }), { code: 'UNSUPPORTED_INTERACTION' });
});

test('resources cannot run accessors or provide a remote URL alongside approved pixels', () => {
  const doc = render(figure);
  let called = false;
  const bad = { ...image, get rgba() { called = true; return image.rgba; } };
  for (const payload of [bad, { ...image, url: 'https://example.invalid/data' }]) {
    assert.throws(() => product.bake(doc, 'html', { resources: { 'private-plot': payload } }), { code: 'INVALID_RESOURCE' });
  }
  assert.equal(called, false);
});

test('a product directory cannot be the parent of the managed workspace', t => {
  const local = localProduct(t);
  const service = new product.ProductExportService({
    workspaceRoot: local.workspaceRoot, productRoot: path.dirname(local.workspaceRoot),
  });
  assert.throws(() => service.publishDoc(render(quiz), 'html', 'private/leak.html'), { code: 'INVALID_OUTPUT_PATH' });
  assert.deepEqual(fs.readdirSync(service.workspaceRoot), []);
});

test('preflight identifies every missing confirmation and prioritizes an unsatisfied required capability', () => {
  assert.throws(() => product.bake(report(), 'svg', { confirmLosses: ['code.layout'] }), (error: any) => {
    assert.equal(error.code, 'LOSS_NOT_CONFIRMED');
    assert.deepEqual(error.losses.map(({ code, key, confirmed }) => [code, key, confirmed]), [
      ['quiz.expand', 'quiz', false], ['table.structure', 'table', false], ['code.layout', 'code', true],
    ]);
    return true;
  });
  assert.throws(() => product.bake(report(), 'svg', { requiredInteractions: ['quiz.expand'] }),
    { code: 'UNSUPPORTED_INTERACTION' });
});

test('internal anchor attributes and empty figure fallbacks are refused even when the tree bypasses Vue', () => {
  const text = report().children[0].children[0];
  for (const value of ['<p data-ptr="internal">', 'data-pointer-id="x"', '<!-- @unidit:owner secret -->']) {
    assert.throws(() => product.bake({ ...text, attrs: { text: value } }, 'html'), { code: 'PRIVATE_CONTENT' });
  }
  const doc = structuredClone(render(figure));
  doc.children[0].children = [{ ...text, attrs: { text: '  ' } }];
  assert.throws(() => product.bake(doc, 'svg', { resources }), { code: 'INVALID_DOCUMENT' });
});

for (const useLink of [false, true]) {
  test('refuse productRoot inside workspaceRoot' + (useLink ? ' via a symlinked parent' : ''), t => {
    const { workspaceRoot } = localProduct(t);
    const parent = useLink ? path.join(path.dirname(workspaceRoot), 'shortcut') : workspaceRoot;
    if (useLink) fs.symlinkSync(workspaceRoot, parent, 'dir');
    const productRoot = path.join(parent, 'nested', 'new');
    const service = new product.ProductExportService({ workspaceRoot, productRoot });
    assert.throws(() => service.publishDoc(render(quiz), 'html', 'leak.html'), { code: 'INVALID_OUTPUT_PATH' });
    assert.deepEqual(fs.readdirSync(workspaceRoot), []);
  });
}

test('a symlinked temporary parent may contain separate source and product roots', t => {
  const local = localProduct(t);
  const parent = path.dirname(local.productRoot);
  const sibling = path.join(parent, 'shared');
  fs.mkdirSync(sibling);
  const shortcut = path.join(parent, 'tmp');
  fs.symlinkSync(sibling, shortcut, 'dir');
  const service = new product.ProductExportService({
    workspaceRoot: path.join(shortcut, 'source'), productRoot: path.join(shortcut, 'product'),
  });
  service.publishDoc(render(quiz), 'html', 'report.html');
  assert.match(fs.readFileSync(path.join(sibling, 'product', 'report.html'), 'utf8'), /−45.00°/);
});

test('SVG pairs the question and answer at equal heights and aligns full-width report panels', () => {
  const artifact = product.bake(report(), 'svg', staticOptions);
  const rects = DomUtils.getElementsByTagName('rect', parseDocument(artifact.content, { xmlMode: true }).children);
  const panels = rects.map(rect => ({ width: Number(rect.attribs.width), height: Number(rect.attribs.height) }));
  const [page, title, question, answer] = panels;
  assert.equal(question.height, answer.height);
  assert.equal(title.width, page.width - 32);
  assert.equal(question.width + answer.width + 12, title.width);
  assert.equal(panels.at(-1)!.width, title.width);
});
