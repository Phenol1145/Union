import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as dataset from '../dist/index.js';

const { readMedium, readSnapshot } = dataset;
const pin = { workspace: 'lab', id: 'M1', revision: '2' };
const value = (type: string, data: unknown) => ({ v: 1, kind: 'value', type, value: data });
const ref = { v: 1, kind: 'ref', target: pin, selection: { kind: 'object' } };
const hole = { v: 1, kind: 'hole', expected: pin, path: ['measurement'] };
const field = (id: string, order: number, input: unknown) => ({
  occurrenceId: id, roleId: 'reading', order, input,
});
const record = (...fields: unknown[]) => ({ v: 1, kind: 'record', schema: pin, fields });
const block = (data: unknown) => ({ v: 1, kind: 'block', block: data });

test('v1 preserves lexical text, 0, false, empty text, calendar days and explicit null on the wire', () => {
  assert.equal(typeof readMedium, 'function', 'missing public Medium decoder');
  for (const input of [
    value('text', '007'), value('text', ''), value('text', ' \t🌱\n'),
    value('integer', 0), value('integer', Number.MIN_SAFE_INTEGER),
    value('number', -4.25), value('number', 0), value('boolean', false),
    value('date', '2000-02-29'), value('date', '0001-01-01'), value('null', null),
  ]) {
    const wire = JSON.stringify(readMedium(input));
    assert.deepEqual(readMedium(JSON.parse(wire)), input);
  }
});

test('v1 never coerces numeric strings, invalid calendar days or non-JSON numbers', () => {
  for (const input of [
    value('integer', '007'), value('integer', 1.5), value('integer', 2 ** 53),
    value('number', NaN), value('number', Infinity), value('number', -Infinity),
    value('text', 0), value('boolean', 1), value('null', 'null'), value('null', undefined),
    value('decimal', 42), ...['2023-02-29', '1900-02-29', '2024-04-31', '2024-13-01',
      '0000-12-31', '2024-2-9', '2024-01-01T00:00Z'].map(s => value('date', s)),
  ]) assert.throws(() => readMedium(input), { code: 'INVALID_VALUE' });
});

test('reject unknown versions and kinds, ambiguous references, missing values and extra payloads', () => {
  assert.throws(() => readMedium({ ...ref, v: 2 }), { code: 'UNSUPPORTED_VERSION', path: ['v'] });
  assert.throws(() => readMedium({ ...ref, kind: 'url' }), { code: 'UNKNOWN_KIND' });
  for (const input of [
    null, {}, [], { v: 1, kind: 'value', type: 'null' },
    { ...ref, value: null }, { ...value('integer', 0), ref },
    { ...value('integer', 0), target: pin }, { ...hole, value: '' },
    { ...ref, target: { ...pin, revision: '' } },
    { ...ref, target: { ...pin, alias: 'latest' } },
    { ...ref, payload: { hidden: 'SENTINEL' } },
  ]) assert.throws(() => readMedium(input), dataset.MediumError);
});

test('missing field, draft goal and explicit null remain distinct; repeated roles can share a pin', () => {
  const draft = record(field('a', 0, ref), field('b', 1, ref), field('c', 2, hole), field('d', 3, value('null', null)));
  assert.deepEqual(readMedium(record()), record());
  assert.deepEqual(readMedium(draft), draft);
  assert.throws(() => readMedium(record(field('a', 0, ref), field('a', 1, ref))), { code: 'DUPLICATE_ID' });
  assert.throws(() => readMedium(record(field('a', 0, ref), field('b', 0, ref))), { code: 'DUPLICATE_ID' });
  assert.throws(() => readMedium(record(field('a', -1, ref))), dataset.MediumError);
  assert.throws(() => readMedium({ ...hole, path: ['a', ' '] }), dataset.MediumError);
});

test('selection keeps ordered IDs and 1-based inclusive lines without accepting malformed ranges', () => {
  for (const selection of [
    { kind: 'cells', rows: ['r2', 'r1'], columns: ['b', 'a'] },
    { kind: 'lines', start: 1, end: 1 },
  ]) assert.deepEqual(readMedium({ ...ref, selection }), { ...ref, selection });
  for (const selection of [
    { kind: 'slice' }, { kind: 'object', rows: ['r1'] },
    { kind: 'cells', rows: [], columns: ['a'] }, { kind: 'cells', rows: ['r1'], columns: ['a', 'a'] },
    { kind: 'lines', start: 0, end: 1 }, { kind: 'lines', start: 2, end: 1 },
  ]) assert.throws(() => readMedium({ ...ref, selection }), dataset.MediumError);
});

test('tables preserve duplicate labels and typed cells, rejecting duplicate IDs and ragged rows', () => {
  const columns = ['k2', 'k1'].map(id => ({ id, label: '编号', schema: pin }));
  const row = { id: 'r1', cells: [value('integer', 0), value('text', '007')] };
  const table = { kind: 'table', columns, rows: [row] };
  assert.deepEqual(readMedium(block(table)), block(table));
  for (const data of [
    { ...table, columns: [columns[0], columns[0]] },
    { ...table, rows: [row, row] }, { ...table, rows: [{ ...row, cells: [row.cells[0]] }] },
  ]) assert.throws(() => readMedium(block(data)), dataset.MediumError);
});

test('code preserves blank lines, indentation and the exact last newline', () => {
  const code = { kind: 'code', language: 'text', source: '  A\r\n\r\nB\r\n', firstLine: 3 };
  assert.deepEqual(readMedium(block(code)), block(code));
  assert.throws(() => readMedium(block({ ...code, firstLine: 0 })), dataset.MediumError);
});

test('diagnostics locate the nested field without echoing its contents', () => {
  const input = record(field('a', 0, value('integer', 'PRIVATE-VALUE')));
  assert.throws(() => readMedium(input), (error: unknown) => {
    assert.ok(error instanceof dataset.MediumError);
    assert.equal(error.code, 'INVALID_VALUE');
    assert.deepEqual(error.path, ['fields', 0, 'input', 'value']);
    assert.doesNotMatch(String(error) + JSON.stringify(error), /PRIVATE-VALUE/);
    return true;
  });
});

test('cycles, sparse lists, accessors and excessive depth cannot escape the wire contract', () => {
  const cyclic = record();
  cyclic.fields.push(field('a', 0, cyclic));
  assert.throws(() => readMedium(cyclic), dataset.MediumError);
  let nested: unknown = value('integer', 1);
  for (let i = 0; i < 200; i++) nested = record(field('a', 0, nested));
  assert.throws(() => readMedium(nested), { code: 'TOO_DEEP' });
  assert.throws(() => readMedium({ ...hole, path: new Array(1) }), dataset.MediumError);
  let read = false;
  const unsafe = { ...value('text', ''), get value() { read = true; return 'secret'; } };
  assert.throws(() => readMedium(unsafe), dataset.MediumError);
  assert.equal(read, false);
});

test('snapshots detach and freeze a concrete value and its provenance, including external origins', () => {
  const input = {
    content: record(field('a', 0, value('boolean', false))), dependencies: [pin],
    schema: pin, origin: { target: { ...pin }, selection: { kind: 'object' } },
  };
  const saved = readSnapshot(input);
  assert.deepEqual(input, saved);
  assert.ok('target' in saved.origin && saved.content.kind === 'record');
  input.origin.target.id = 'moved';
  input.content.fields.length = 0;
  assert.equal(saved.origin.target.id, 'M1');
  assert.equal(saved.content.fields.length, 1);
  assert.ok(Object.isFrozen(saved.content.fields[0].input));
  assert.ok(Object.isFrozen(saved.dependencies[0]));
  assert.ok(!Object.isFrozen(pin));
  const origin = { artifactDigest: 'synthetic-1', selection: { kind: 'object' } };
  assert.deepEqual(readSnapshot({ ...input, origin }).origin, origin);
  assert.throws(() => readSnapshot({ ...input, origin: { ...origin, target: pin } }), dataset.MediumError);
  for (const content of [ref, record(field('x', 0, hole))]) {
    assert.throws(() => readSnapshot({ ...input, content }), { code: 'UNRESOLVED' });
  }
});

test('the existing UniPointer interface remains readable and never silently becomes a v1 reference', () => {
  const old = dataset.fromTableCell('terms', 'Terms', 'r1:k1', '007');
  assert.deepEqual(dataset.normalizeUniPointer(old), old);
  assert.throws(() => readMedium(old), dataset.MediumError);
});

test('the browser-safe entry decodes the same values as the package root', async () => {
  const medium = await import('@uni/unidataset/medium');
  assert.deepEqual(medium.readMedium(value('boolean', false)), value('boolean', false));
});

test('a concrete snapshot cannot relabel the content or silently expand a table slice', () => {
  const origin = { target: pin, selection: { kind: 'object' } };
  const raw = { origin, schema: { ...pin, revision: '1' }, dependencies: [], content: record() };
  assert.throws(() => readSnapshot(raw), { code: 'SCHEMA_MISMATCH', path: ['content', 'schema'] });

  const columns = ['a', 'b'].map(id => ({ id, label: '编号', schema: pin }));
  const rows = [{ id: 'r', cells: [value('text', '007'), value('integer', 0)] }];
  const content = block({ kind: 'table', columns, rows });
  for (const selection of [
    { kind: 'cells', rows: ['r'], columns: ['a'] },
    { kind: 'cells', rows: ['r'], columns: ['b','a'] },
    { kind: 'cells', rows: ['other'], columns: ['a','b'] },
  ]) {
    assert.throws(() => readSnapshot({ ...raw, content, origin: { target: pin, selection } }),
      { code: 'SELECTION_MISMATCH' });
  }
});
