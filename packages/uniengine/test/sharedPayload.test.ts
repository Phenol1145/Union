import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMindMapDocument, parseUmFile, serializeUmFile, type MindMapNode, type NodeData } from '@uni/unimap-engine';
import type { Medium } from '@uni/unidataset/medium';
import { DbKernel, TypedGraph } from '../dist/kernels/index.js';
import { projectSharedPayload, sharedPayload, templateSharedPayload } from '../dist/unidit/sharedPayload.js';

const node = (text: string, data: NodeData = {}): MindMapNode =>
  ({ id: 'local', text, data, children: [], isExpanded: true });

function field(content: Medium, role: string) {
  assert.equal(content.kind, 'record');
  const match = content.fields.find(f => f.roleId === role);
  assert.ok(match, role);
  return match.input;
}

test('typed graph indexes the parsed value and round-trips its original spelling', t => {
  const db = new DbKernel({ path: ':memory:' });
  t.after(() => db.close());
  const graph = new TypedGraph(db);
  for (const [valueType, text, value] of [
    ['text', '007', '007'], ['integer', '-0', 0], ['number', '1.00e2', 100],
    ['date', '2024-02-29', '2024-02-29'], ['boolean', 'false', false], ['null', 'null', null],
  ] as const) {
    const pin = { workspace: 'test', id: valueType, revision: '1' };
    const content = sharedPayload(node(text, { valueType }), pin.workspace, false);
    assert.equal(content.kind, 'record');
    graph.compose({ pin, expectedHead: null, content });
    const read = graph.read(pin)!;
    assert.deepEqual(field(read, 'value'), { v: 1, kind: 'value', type: valueType, value });
    assert.ok(graph.fieldsOf(pin).some(f => f.role === 'value'));
    assert.equal(JSON.stringify(read), JSON.stringify(content));
    const target = node('before');
    projectSharedPayload(target, read, false);
    assert.deepEqual(target, node(text, { valueType }));
  }
});

test('projection shares only content and preserves bindings, children, layout and display choice', () => {
  const data: NodeData = {
    typeId: 'concept', note: 'notes', hyperlink: 'https://example.org', icon: 'icon', priority: 2,
    progress: 0, image: 'image.png', imageWidth: 120, imageAspectRatio: 1.5, tags: ['β', 'α'],
    math: { display: false }, table: {
      header: ['formula', 'code'], rows: [['x^2', 'line1\nline2'], ['', '4']],
      cellTypes: [[{ kind: 'formula' }, { kind: 'code', language: 'ts' }], [null, null]],
    },
  };
  const source = node('new', { ...data, entityView: { id: 'other' }, classes: ['source'] });
  source.style = { color: 'green' };
  const content = sharedPayload(source, 'test', false);
  assert.equal(field(content, 'table').kind, 'block');
  const target = node('old', {
    typeId: 'concept', nodeKind: 'block', ref: { docId: 'old', nodeId: 'source' },
    shared: { id: 'shared', mode: 'follow' }, entityView: { id: 'custom' }, classes: ['local'],
  });
  target.children = [node('local child')];
  target.position = { x: 10, y: 20 };
  target.style = { color: 'red' };
  target.isExpanded = false;
  const original = structuredClone(target);
  projectSharedPayload(target, content, false);
  assert.deepEqual(target, { ...original, text: 'new', data: { ...original.data, ...data } });
  assert.equal(JSON.stringify(sharedPayload(target, 'test', false)), JSON.stringify(content));
  target.data!.table!.rows[0][0] = 'local edit';
  assert.equal(data.table!.rows[0][0], 'x^2');
  assert.deepEqual(content, sharedPayload(source, 'test', false));

  projectSharedPayload(target, sharedPayload(node('empty', { typeId: 'concept' }), 'test', false), false);
  assert.deepEqual(target, { ...original, text: 'empty' });
});

test('style sync is explicit, order independent and propagates removal', () => {
  const source = node('x\ny', { code: { language: 'ts' } });
  source.style = { color: '#222', fontSize: 12, shape: 'rect', fontWeight: 'normal' };
  const content = sharedPayload(source, 'test', true);
  assert.equal(field(content, 'code').kind, 'block');
  source.style = { fontWeight: 'normal', shape: 'rect', fontSize: 12, color: '#222' };
  assert.equal(JSON.stringify(sharedPayload(source, 'test', true)), JSON.stringify(content));
  const target = node('before');
  assert.throws(() => projectSharedPayload(target, content, false));
  assert.deepEqual(target, node('before'));
  projectSharedPayload(target, content, true);
  assert.deepEqual(target, source);
  projectSharedPayload(target, sharedPayload(node('plain'), 'test', true), true);
  assert.deepEqual(target, node('plain'));
});

test('pointer snapshots and derived views cannot be shared or overwritten', () => {
  const content = sharedPayload(node('update'), 'test', false);
  for (const key of ['query', 'pointerRef', 'tableView', 'graphView', 'codeView', 'excerptView',
    'excerpt', 'codeBlock', 'codeFence', 'nodeKind']) {
    const target = node('old', { [key]: key === 'nodeKind' ? 'edge-type' : {} });
    assert.throws(() => sharedPayload(target, 'test', false), key);
    const before = structuredClone(target);
    assert.throws(() => projectSharedPayload(target, content, false), key);
    assert.deepEqual(target, before);
  }
});

test('invalid source fields are rejected without invoking getters or accepting hidden keys', () => {
  let calls = 0;
  const unread = { get text() { calls++; return 'attacker'; } };
  for (const bad of [
    { text: 2 },
    { data: { valueType: 'integer' } }, { data: { valueType: 'unknown' } }, { data: { progress: Infinity } },
    { data: { tags: [1] } }, { data: { math: { display: 1 } } }, { data: { code: { language: '' } } },
    { data: { table: { header: ['x'], rows: [[]] } } },
    { data: { table: { header: ['x'], rows: [['1']], cellTypes: [[{ kind: 'other' }]] } } },
    { style: { color: 123 } }, { style: { shape: 'invalid' } },
    { style: JSON.parse('{"__proto__":{"poisoned":true}}') },
    { data: JSON.parse('{"constructor":{"prototype":{"poisoned":true}}}') },
    { data: { code: Object.create({ language: 'inherited' }) } },
  ]) assert.throws(() => sharedPayload({ ...node('x'), ...bad } as MindMapNode, 'test', true));
  assert.throws(() => sharedPayload(unread as MindMapNode, 'test', false));
  assert.equal(calls, 0);
});

test('mismatched logical type, forged schema, payload keys and contradictory primitives are atomic failures', () => {
  const content = sharedPayload(node('1.25', { typeId: 'concept', valueType: 'number' }), 'test', false);
  for (const target of [node('x'), node('x', { typeId: 'task' })]) {
    const before = structuredClone(target);
    assert.throws(() => projectSharedPayload(target, content, false));
    assert.deepEqual(target, before);
  }
  assert.equal(content.kind, 'record');
  const target = node('old', { typeId: 'concept' });
  for (const key of ['__proto__', 'entityView', 'typeId', 'constructor']) {
    const forged = structuredClone(content);
    forged.fields.push({ roleId: key, occurrenceId: key + '-extra', order: 42, input: field(content, 'text') });
    assert.throws(() => projectSharedPayload(target, forged, false));
  }
  const wrong = structuredClone(content);
  wrong.schema.id = 'different-kind';
  assert.throws(() => projectSharedPayload(target, wrong, false));
  Object.assign(field(content, 'value'), { value: 7 });
  assert.throws(() => projectSharedPayload(target, content, false));
  assert.deepEqual(target, node('old', { typeId: 'concept' }));
});

test('templates start with the logical type and no binding, occurrence view or descendants', () => {
  const source = node('42', { typeId: 'concept', valueType: 'integer', entityView: { id: 'math' } });
  source.children.push(node('local'));
  source.style = { color: 'blue' };
  const content = sharedPayload(source, 'test', false);
  const template = templateSharedPayload(content, false);
  assert.deepEqual(template, { ...node('42', { typeId: 'concept', valueType: 'integer' }), id: 'template' });
});

test('raw DSL fields cannot escape their directives, while balanced CSS and code labels round-trip', () => {
  for (const language of ['ts)::collapsed::code(js', 'ts\n  child', 'bad"label', 'ts(']) {
    assert.throws(() => sharedPayload(node('x', { code: { language } }), 'test', false));
  }
  for (const color of ['red; fontSize: 9', 'red)::collapsed::style(color:green', 'red\r\n  sibling']) {
    const source = { ...node('x'), style: { color } };
    assert.throws(() => sharedPayload(source, 'test', true));
    assert.doesNotThrow(() => sharedPayload(source, 'test', false));
  }
  const source = node('x', { code: { language: 'C++ (clang)' } });
  source.style = { background: 'rgba(20,30,40,0.5)', color: 'var(--accent, rgb(0, 0, 0))' };
  const target = node('old');
  projectSharedPayload(target, sharedPayload(source, 'test', true), true);
  assert.deepEqual(target, source);
  const map = parseUmFile(serializeUmFile(createMindMapDocument({ root: target }))).document;
  assert.ok('root' in map);
  assert.deepEqual(map.root, source);
});
