import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readSnapshot } from '@uni/unidataset/medium';
import { buildTypedViewsFixture } from '../../../scripts/workflow/typed-views.fixture.mjs';
import {
  applyTheme, createPreview, parseTemplate, printTemplate, renderDoc, ViewError,
} from '../dist/index.js';

const { snapshots } = buildTypedViewsFixture();
const m1 = readSnapshot(snapshots.measurement);
const field = (roleId: string, occurrenceId?: string) => ({
  path: [occurrenceId ? { roleId, occurrenceId } : { roleId }],
});
const text = (key: string, value: unknown) => ({ component: 'Text', key, props: { value } });
const atoms = { component: 'Sequence', key: 'atoms', props: { items: field('atom'), separator: '–' } };
const angle = {
  component: 'Angle', key: 'angle', event: 'proposeEdit',
  props: { hundredths: field('hundredths'), unit: field('unit') },
};
const view = (root: any, input = m1.schema) => ({ v: 1, id: 'lab.view', revision: '1', input, root });
const quiz = view({
  component: 'Quiz', key: 'quiz', event: 'select',
  slots: { answer: [angle], question: [atoms, text('prompt', '的有向二面角是多少？')] },
});
const report = view({
  component: 'Report', key: 'report',
  slots: { title: [text('label', '测量报告')], body: [atoms, angle] },
});

function portable(node: any) {
  assert.deepEqual(JSON.parse(JSON.stringify(node)), node);
  assert.deepEqual(structuredClone(node), node);
  assert.doesNotMatch(JSON.stringify(node), /sample|origin|workspace|dependencies|on[A-Z]|proposeEdit|SENTINEL/);
  function frozen(value: any) {
    if (value && typeof value === 'object') {
      assert.ok(Object.isFrozen(value));
      Object.values(value).forEach(frozen);
    }
  }
  frozen(node);
}

test('render quiz and report from one immutable M1 with named slots and exact signed degrees', () => {
  assert.equal(typeof document, 'undefined');
  const before = structuredClone(m1);
  const card = renderDoc(quiz, m1);
  const page = renderDoc(report, m1);
  assert.deepEqual(card.children.map(n => n.kind), ['question', 'answer']);
  assert.deepEqual(card.children[0].children.map(n => n.attrs.text), ['A–B–C–D', '的有向二面角是多少？']);
  const result = card.children[1].children[0];
  assert.deepEqual(result.attrs, { hundredths: -4500, unit: '0.01 degree' });
  assert.equal(result.alt, '−45.00°');
  assert.deepEqual(page.children.map(n => n.kind), ['title', 'body']);
  assert.deepEqual(page.children[1].children[1], result);
  portable(card);
  portable(page);

  const paper = applyTheme(card, { id: 'paper', revision: '1', accent: '#ff00cc', gap: 8 });
  const slides = applyTheme(card, { id: 'slides', revision: '2', accent: '#222222', gap: 32 });
  assert.equal(paper.doc, slides.doc);
  assert.notDeepEqual(paper.theme, slides.theme);
  assert.deepEqual(renderDoc(quiz, m1), card);
  assert.deepEqual(m1, before);
  assert.throws(() => applyTheme(card, { ...paper.theme, content: 'changed' }), ViewError);
  assert.throws(() => applyTheme(card, { ...paper.theme, accent: 'url(https://example.test)' }), ViewError);
});

test('visual and text edits preserve role and occurrence paths, schema revision and rendering order', () => {
  const edited = structuredClone(parseTemplate(printTemplate(quiz)));
  edited.root.slots.question[0] = text('first', field('atom', 'field-0'));
  const parsed = parseTemplate(printTemplate(edited));
  assert.deepEqual(parsed, edited);
  const input = structuredClone(m1);
  input.content.fields.reverse();
  assert.equal(renderDoc(parsed, input).children[0].children[0].attrs.text, 'A');
  assert.deepEqual(renderDoc(quiz, input), renderDoc(quiz, m1));
  assert.throws(() => renderDoc(view(text('x', field('atom'))), m1), { code: 'AMBIGUOUS_FIELD' });
  assert.throws(() => renderDoc(view(text('x', field('unit', 'field-0'))), m1), { code: 'MISSING_FIELD' });
  for (const key of ['workspace', 'id', 'revision']) {
    assert.throws(() => renderDoc({ ...quiz, input: { ...quiz.input, [key]: 'old' } }, m1),
      { code: 'SCHEMA_MISMATCH', path: ['input', key] });
  }
});

test('mismatched props and slots, unknown components, duplicate keys and invalid events have source locations', () => {
  const wrong = view({ ...angle, props: { ...angle.props, hundredths: field('unit') } });
  const src = JSON.stringify(wrong);
  assert.throws(() => renderDoc(parseTemplate(src), m1), (err: any) => {
    assert.equal(err.code, 'INVALID_PROP');
    assert.deepEqual(err.path, ['root', 'props', 'hundredths']);
    assert.equal(src.slice(err.range.offset, err.range.offset + err.range.length), JSON.stringify(field('unit')));
    return true;
  });
  for (const [root, code, path] of [
    [{ ...angle, props: { ...angle.props, hundredths: '-4500' } }, 'INVALID_PROP', ['props', 'hundredths']],
    [{ ...quiz.root, slots: { question: [angle] } }, 'INVALID_SLOT', ['slots', 'answer']],
    [{ ...quiz.root, slots: { ...quiz.root.slots, answer: [report.root] } }, 'INVALID_SLOT', ['slots', 'answer', 0]],
    [{ ...quiz.root, slots: { ...quiz.root.slots, extra: [] } }, 'INVALID_SLOT', ['slots', 'extra']],
    [{ ...quiz.root, component: 'Unknown' }, 'UNKNOWN_COMPONENT', ['component']],
    [{ ...quiz.root, component: 'constructor' }, 'UNKNOWN_COMPONENT', ['component']],
    [{ ...quiz.root, key: 'angle' }, 'DUPLICATE_KEY', ['slots', 'answer', 0, 'key']],
    [{ ...angle, event: 'delete' }, 'INVALID_EVENT', ['event']],
  ] as const) {
    assert.throws(() => parseTemplate(JSON.stringify(view(root))), (err: any) => {
      assert.equal(err.code, code);
      assert.deepEqual(err.path, ['root', ...path]);
      assert.ok(err.range.length > 0);
      return true;
    });
  }
});

test('restricted templates reject scripts, imports, executable expressions, URLs, getters and ambiguous JSON', () => {
  const base = text('safe', 'ok');
  const injection = 'globalThis.pwned = 1';
  for (const root of [
    { ...base, script: injection }, { ...base, onClick: injection },
    { ...base, import: 'https://example.test' }, { ...base, props: { innerHTML: '<img>' } },
    text('x', '<script>' + injection + '</script>'), text('x', '{{ import("x") }}'),
    text('x', { expression: injection }), text('x', { path: ['constructor.constructor()'] }),
  ]) assert.throws(() => parseTemplate(JSON.stringify(view(root))), ViewError);
  for (const src of ['<script>bad()</script>', '{} //comment', '{"v":1,"v":1}', '['.repeat(10000)]) {
    assert.throws(() => parseTemplate(src), ViewError);
  }
  let called = false;
  const accessor = Object.defineProperty({}, 'value', { enumerable: true, get() { called = true; } });
  assert.throws(() => renderDoc(view({ ...base, props: accessor }), m1), ViewError);
  assert.throws(() => printTemplate(view({ ...base, toJSON: () => { called = true; } })), ViewError);
  assert.equal(called, false);
  assert.equal(globalThis.pwned, undefined);
});

test('only declared Vue proposals reach the host and disposal disables old callbacks', () => {
  const events: any[] = [];
  const preview = createPreview(quiz, m1, event => events.push(event));
  assert.deepEqual(preview.doc, renderDoc(quiz, m1));
  assert.equal(preview.trigger('quiz'), true);
  assert.equal(preview.trigger('angle'), true);
  assert.equal(preview.trigger('prompt'), false);
  assert.equal(preview.trigger('unknown'), false);
  preview.dispose();
  preview.dispose();
  assert.equal(preview.trigger('quiz'), false);
  assert.deepEqual(events, [{ key: 'quiz', event: 'select' }, { key: 'angle', event: 'proposeEdit' }]);
  portable(preview.doc);
});

test('resource keys are local, a figure needs accessible text and a static fallback', () => {
  const figure = { component: 'Figure', key: 'fig', props: { resource: 'torsion-1', alt: '有向二面角' } };
  assert.throws(() => renderDoc(view(figure), m1),
    { code: 'MISSING_FALLBACK', path: ['root', 'slots', 'fallback'] });
  const complete = { ...figure, slots: { fallback: [angle] } };
  const doc = renderDoc(view(complete), m1);
  assert.equal(doc.kind, 'figure');
  assert.equal(doc.resourceKey, 'torsion-1');
  assert.equal(doc.alt, figure.props.alt);
  assert.equal(doc.children[0].children[0].alt, '−45.00°');
  portable(doc);
  for (const props of [{ alt: '' }, { resource: '../private' }, { resource: 'https://example.test/a' }]) {
    assert.throws(() => renderDoc(view({ ...complete, props: { ...figure.props, ...props } }), m1), ViewError);
  }
});

test('code and selected table stay structured and contain only approved content', () => {
  const blockView = (component: string, schema: any) =>
    view({ component, key: 'example', props: { block: { path: [] } } }, schema);
  const table = renderDoc(blockView('Table', snapshots.table.schema), snapshots.table);
  assert.deepEqual(table.attrs.columns, [{ id: 'k2', label: '编号' }, { id: 'k1', label: '编号' }]);
  assert.deepEqual(table.attrs.rows, [{
    id: 'r1', cells: [{ type: 'integer', value: 0 }, { type: 'text', value: '007' }],
  }]);
  const code = renderDoc(blockView('Code', snapshots.code.schema), snapshots.code);
  assert.equal(code.kind, 'code');
  assert.equal(code.attrs.source, '  A\r\n\r\nB\r\n');
  assert.equal(code.attrs.language, 'text');
  assert.throws(() => renderDoc(blockView('Table', snapshots.code.schema), snapshots.code), { code: 'INVALID_PROP' });
  portable(table);
  portable(code);
});

test('nested role paths preserve units, missing bindings and the smallest negative angle', () => {
  const nested = structuredClone(m1);
  nested.content.fields = [{
    roleId: 'reading', occurrenceId: 'one', order: 0, input: structuredClone(m1.content),
  }];
  const props = Object.fromEntries(['hundredths', 'unit'].map(roleId =>
    [roleId, { path: [{ roleId: 'reading' }, { roleId }] }]));
  const bound = view({ ...angle, props });
  const fields = nested.content.fields[0].input.fields;
  fields.find(field => field.roleId === 'hundredths').input.value = -1;
  assert.equal(renderDoc(bound, nested).alt, '−0.01°');
  fields.find(field => field.roleId === 'unit').input.value = 'rad';
  assert.throws(() => renderDoc(bound, nested), { code: 'INVALID_PROP', path: ['root', 'props', 'unit'] });
  // A template must not be able to relabel this as a degree measurement.
  assert.throws(() => renderDoc(view({ ...angle, props: { ...props, unit: '0.01 degree' } }), nested),
    { code: 'INVALID_PROP', path: ['root', 'props', 'unit'] });
  fields.pop();
  assert.throws(() => renderDoc(bound, nested),
    { code: 'MISSING_FIELD', path: ['root', 'props', 'unit', 'path', 1] });
});

test('a present but blank static replacement still fails delivery', () => {
  const empty = view({
    component: 'Figure', key: 'fig', props: { resource: 'fig', alt: '角度图' },
    slots: { fallback: [text('blank', '  ')] },
  });
  assert.throws(() => renderDoc(empty, m1), { code: 'MISSING_FALLBACK', path: ['root', 'slots', 'fallback'] });
});
