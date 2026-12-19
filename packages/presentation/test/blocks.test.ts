import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readSnapshot } from '@uni/unidataset/medium';
import { buildTypedViewsFixture } from '../../../scripts/workflow/typed-views.fixture.mjs';
import * as views from '../dist/index.js';

const { snapshots } = buildTypedViewsFixture();
const { compileBlock, inspectBlock, BlockRegistry } = views;
const code = { kind: 'code', language: 'typescript', source: '  A\r\n\r\n\tB\nC\r' } as const;
const cached = { path: 'private/path', startLine: 7, language: 'typescript', lines: ['older'] };
const map = (data: object, text = '标题') => ({ kind: 'unimap', node: { text, data } } as const);

test('the block API is available to hosts', () => {
  assert.equal(typeof compileBlock, 'function');
  assert.equal(typeof inspectBlock, 'function');
  assert.equal(typeof BlockRegistry, 'function');
});

test('direct code and old UniMap code nodes preserve mixed endings and blank lines without evaluation', () => {
  assert.deepEqual(compileBlock({ ...code, title: 'Title' }), code);
  const source = '<script>globalThis.ran = true</script>\n\n';
  const block = compileBlock(map({ code: { language: 'html' } }, source));
  assert.deepEqual(block, { kind: 'code', language: 'html', source });
  assert.equal(globalThis.ran, undefined);
  assert.equal(compileBlock({ ...code, source: '' }).source, '');
  assert.throws(() => compileBlock({ ...code, firstLine: 0 }));
});

test('unknown fences retain the complete original, body, language and independent title', () => {
  const source = '~~~~strange-v2 options\r\n  x\r\n\r\n~~~\n\tB\r~~~~\r\n';
  const report = inspectBlock({ kind: 'fence', source, title: 'Name' });
  assert.equal(report.rawFence, source);
  assert.equal(report.title, 'Name');
  assert.deepEqual(report.block, { kind: 'code', language: 'strange-v2', source: '  x\r\n\r\n~~~\n\tB\r' });
  assert.deepEqual(new BlockRegistry([]).select(report.block, 'preview'), { status: 'fallback' });
  assert.equal(compileBlock({ kind: 'fence', source: '~~~\r\n~~~' }).source, '');
  assert.throws(() => compileBlock({ kind: 'fence', source: '~~~js\nx\n~~~\nextra' }));
  assert.throws(() => compileBlock({ kind: 'fence', source: 'title' }));
});

test('UniMap uses the actual inline fence body and reports an independent stale cache', () => {
  const codeFence = '    ~~~lang\r\n      x\r\n    \r\n    ~~~\r\n';
  const codeBlock = { ...cached, path: '<inline>', startLine: 1, language: 'lang' };
  const input = map({ code: { language: 'lang' }, codeFence, codeBlock });
  const result = inspectBlock(input);
  assert.equal(result.title, '标题');
  assert.equal(result.rawFence, codeFence);
  assert.equal(result.block.source, '  x\r\n\r\n');
  assert.equal(result.cache?.source, 'older');
  assert.deepEqual(result.diagnostics, ['CACHE_CONFLICT']);
  assert.doesNotMatch(JSON.stringify(compileBlock(input)), /标题|older|inline/);
  const old = inspectBlock(map({ code: { language: 'lang' }, codeBlock }));
  assert.equal(old.block.source, 'older');
  assert.deepEqual(old.diagnostics, ['LEGACY_LINES']);
  assert.equal(compileBlock(map({ codeFence })).language, 'lang');
});

test('code selections require the actual slice, preserve raw source and isolate mismatching cache', () => {
  const node = map({ codeView: { codeId: 'c1' }, codeBlock: cached });
  const slice = { ...cached, id: 'c1', lines: ['  x', '', 'y'], source: '  x\r\n\r\ny\n', endLine: 9 };
  const input = { ...node, slice };
  const report = inspectBlock(input);
  assert.deepEqual(report.block, { kind: 'code', language: 'typescript', firstLine: 7, source: '  x\r\n\r\ny\n' });
  assert.deepEqual(report.diagnostics, ['CACHE_CONFLICT']);
  assert.equal(report.cache?.source, 'older');
  assert.doesNotMatch(JSON.stringify(compileBlock(input)), /private|older|标题/);
  assert.throws(() => compileBlock(node), { code: 'SOURCE_UNAVAILABLE' });
  assert.throws(() => compileBlock({ ...input, slice: { ...slice, id: 'c2' } }));
  assert.throws(() => compileBlock({ ...input, slice: { ...slice, endLine: 12 } }));
  assert.throws(() => compileBlock({ ...input, slice: { ...slice, lines: [], source: undefined } }));
  const legacy = inspectBlock({ ...input, slice: { ...slice, source: undefined } });
  assert.equal(legacy.block.source, '  x\n\ny');
  assert.ok(legacy.diagnostics.includes('LEGACY_LINES'));
});

test('free tables keep all strings verbatim, with unique positional IDs even when labels repeat', () => {
  const table = { header: ['编号', '编号'], rows: [['007', '  '], ['', '0']] };
  const block = compileBlock(map({ table }));
  table.rows[0][0] = 'changed';
  assert.deepEqual(block.columns.map(c => [c.id, c.label, c.schema.id]),
    [['c1', '编号', 'text'], ['c2', '编号', 'text']]);
  assert.deepEqual(block.rows.map(r => [r.id, ...r.cells.map(c => c.value)]), [['r1', '007', '  '], ['r2', '', '0']]);
  assert.ok(Object.isFrozen(block.rows[0].cells));
  assert.throws(() => compileBlock(map({ table: { ...table, rows: [['partial']] } })));
  assert.throws(() => compileBlock(map({ table: { ...table, rows: [[0, '']] } })));
});

const dataset = {
  id: 'd1',
  columns: [{ id: 'k1', name: '编号' }, { id: 'k2', name: '编号', type: 'integer' }, { id: 'k3', name: 'hidden' }],
  rows: [{ id: 'r1', cells: { k1: '001', k2: 1, k3: 'HIDDEN' } }, { id: 'r2', cells: { k1: '007', k2: 0 } }],
};
const tableView = { datasetId: 'd1', columnIds: ['k2', 'k1'], rowIds: ['r2', 'r1'] };
const table = { header: ['编号', '编号'], rows: [['0', '007'], ['1', '001']] };

test('linked tables use selected IDs in the requested order, never the cached display or a wider set', () => {
  const request = { ...map({ tableView, table }), dataset };
  const block = compileBlock(request);
  assert.deepEqual(block.columns.map(c => [c.id, c.label, c.schema.id]),
    [['k2', '编号', 'integer'], ['k1', '编号', 'text']]);
  assert.deepEqual(block.rows.map(r => [r.id, ...r.cells.map(c => c.value)]), [['r2', 0, '007'], ['r1', 1, '001']]);
  assert.doesNotMatch(JSON.stringify(block), /HIDDEN|k3/);
  assert.deepEqual(inspectBlock(request).diagnostics, []);
  const stale = inspectBlock({ ...map({ tableView, table: { ...table, rows: [['old', '007']] } }), dataset });
  assert.deepEqual(stale.diagnostics, ['CACHE_CONFLICT']);
  assert.equal(stale.cache.rows[0].cells[0].value, 'old');
  assert.throws(() => compileBlock(map({ tableView, table })), { code: 'SOURCE_UNAVAILABLE' });
  for (const patch of [{ columnIds: ['absent'] }, { rowIds: ['r2', 'r2'] }, { rowIds: [] }, { datasetId: 'other' }]) {
    assert.throws(() => compileBlock({ ...map({ tableView: { ...tableView, ...patch }, table }), dataset }));
  }
  assert.throws(() => compileBlock({ ...request, dataset: { ...dataset, rows: [dataset.rows[0], dataset.rows[0]] } }));
});

test('frozen selection to compiled block to Vue keeps the same typed values and contains no host metadata', () => {
  for (const [snapshot, component] of [[snapshots.code, 'Code'], [snapshots.table, 'Table']] as const) {
    const block = compileBlock({ kind: 'snapshot', snapshot });
    assert.deepEqual(block, snapshot.content.block);
    const doc = views.renderDoc({
      v: 1, id: 'block', revision: '1', input: snapshot.schema,
      root: { component, key: 'block', props: { block: { path: [] } } },
    }, readSnapshot({ ...snapshot, content: { v: 1, kind: 'block', block } }));
    assert.doesNotMatch(JSON.stringify(doc), /HIDDEN|origin|workspace/);
    if (component === 'Code') assert.equal(doc.attrs.source, '  A\r\n\r\nB\r\n');
    else assert.deepEqual(doc.attrs.rows[0].cells.map(c => c.value), [0, '007']);
  }
  assert.throws(() => compileBlock({ kind: 'snapshot', snapshot: snapshots.measurement }));
  const snapshot = structuredClone(snapshots.code);
  snapshot.origin.selection = { kind: 'lines', start: 2, end: 3 };
  assert.throws(() => compileBlock({ kind: 'snapshot', snapshot }));
});

const a = { id: 'org.union.block-view', version: '1.0.0' };
const b = { id: 'org.union.block-view', version: '2.0.0' };
const registration = { ...a, kind: 'code', languages: ['typescript'], targets: ['preview', 'html'] };

test('registry requests a choice for every collision and requires exact pins on subsequent use', () => {
  const entry = structuredClone(registration);
  const registry = new BlockRegistry([entry, { ...entry, ...b, targets: ['preview'] }]);
  entry.languages[0] = 'tampered';
  assert.deepEqual(registry.select(code, 'preview'), { status: 'choice', candidates: [a, b] });
  assert.deepEqual(registry.select(code, 'preview', a), { status: 'selected', pin: a });
  assert.deepEqual(registry.select(code, 'html'), { status: 'selected', pin: a });
  assert.deepEqual(registry.select(code, 'svg'), { status: 'fallback' });
  assert.deepEqual(registry.select({ ...code, language: 'go' }, 'preview'), { status: 'fallback' });
  const grid = compileBlock(map({ table }));
  assert.deepEqual(registry.select(grid, 'preview'), { status: 'fallback' });
  const tableRegistry = new BlockRegistry([{ ...a, kind: 'table', targets: ['pdf'] }]);
  assert.deepEqual(tableRegistry.select(grid, 'pdf'), { status: 'selected', pin: a });
  assert.throws(() => registry.select(code, 'html', b), { code: 'PIN_UNAVAILABLE' });
  assert.throws(() => registry.select(code, 'preview', { ...a, version: '3.0.0' }), { code: 'PIN_UNAVAILABLE' });
  assert.throws(() => new BlockRegistry([registration, registration]), { code: 'DUPLICATE_REGISTRATION' });
});

test('unsupported registrations and executable properties fail before invoking any code', () => {
  let called = false;
  const accessor = { get source() { called = true; return 'bad' }, language: 'js', kind: 'code' };
  assert.throws(() => compileBlock(accessor), { code: 'INVALID_BLOCK' });
  for (const patch of [{ kind: 'script' }, { targets: ['execute'] }, { targets: [] }, { version: 'latest' },
    { languages: [] }, { kind: 'table' }, { run() { called = true } }]) {
    assert.throws(() => new BlockRegistry([{ ...registration, ...patch }]), { code: 'INVALID_REGISTRATION' });
  }
  assert.equal(called, false);
});
