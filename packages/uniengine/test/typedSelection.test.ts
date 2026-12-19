import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  fromCodeSlice, fromTableCell, fromTableSlice, parseFragment, resolvePointerTarget,
  resolveReferenceSlice, resolveStrictSlice, strictPointerSource, MemoryVaultFs,
} from '@uni/unidataset';
import { freezeSelection } from '../dist/gateway/typedSelection.js';
import { buildTypedViewsFixture } from '../../../scripts/workflow/typed-views.fixture.mjs';
import sample from '../../../docs/superpowers/specs/typed-views/measurement.json' with { type: 'json' };

const { snapshots, graph } = buildTypedViewsFixture();
const { table, code, measurement } = snapshots;
const { target, selection } = table.origin;
const pin = (id: string) => ({ ...target, id });
const columns = sample.table.columns.map(([id, label]) => ({
  id, key: 'key-' + id, label, type: id === 'k2' ? 'number' : 'text',
}));
const schemas = new Map(columns.map(({ id }) => [id, pin(sample.table.types[id])]));
const secrets = /SENTINEL/;

function dataset() {
  return {
    meta: { id: target.id, version: 1, category: 'tables', title: 'PATH_SENTINEL' },
    payload: {
      columns: structuredClone(columns),
      rows: [
        { id: 'r1', cells: Object.fromEntries(columns.map(({ key }, i) => [key, sample.table.row[i]])) },
        { id: 'r2', cells: { 'key-k1': '009', 'key-k2': 1, 'key-k3': 'SENTINEL' } },
        { id: 'r3', cells: { 'key-k1': 'NEIGHBOR_SENTINEL' } },
      ],
    },
  };
}

function access(snapshot = table, read = () => snapshot) {
  const { origin, schema, dependencies } = snapshot;
  return {
    grants: [{ operation: 'read', origin, schema, dependencies }],
    generation: 1, currentGeneration: () => 1, read,
  };
}

test('selects only the requested cells in ID order, preserving duplicate labels and scalar types', t => {
  const logs = ['log', 'warn', 'error', 'info', 'debug'].map(key => t.mock.method(console, key, () => {}));
  const item = dataset();
  Object.defineProperty(item.payload.rows[0].cells, 'key-k3', { get() { throw Error('HIDDEN_SENTINEL'); } });
  const scope = access(table, ({ selection }) =>
    resolveStrictSlice(item, target.workspace, selection, table.schema, schemas));
  const frozen = freezeSelection(table.origin, scope);
  assert.deepEqual(frozen, table);
  assert.ok(Object.isFrozen(frozen.content.block.rows[0].cells[0]));
  assert.doesNotMatch(JSON.stringify(frozen), secrets);
  const both = { target, selection: { ...selection, rows: ['r2', 'r1'] } };
  scope.grants[0].origin = both;
  const rows = freezeSelection(both, scope).content.block.rows;
  assert.deepEqual(rows.map(r => [r.id, ...r.cells.map(c => c.value)]), [['r2', 1, '009'], ['r1', 0, '007']]);
  assert.ok(logs.every(log => log.mock.callCount() === 0));
});

test('strict UniPointer maps a column key to a stable ID and never falls back to a cached snapshot', () => {
  const pointer = fromTableCell(target.id, 'PATH_SENTINEL', 'r1:key-k2', 'CACHE_SENTINEL');
  const origin = strictPointerSource(pointer, target, columns);
  assert.deepEqual(origin, { target, selection: { kind: 'cells', rows: ['r1'], columns: ['k2'] } });
  assert.throws(() => strictPointerSource(pointer, pin('other'), columns), { code: 'SOURCE_MISMATCH' });
  assert.throws(() => strictPointerSource(pointer, target, [...columns, columns[1]]), { code: 'OUT_OF_RANGE' });
  assert.throws(() => freezeSelection(origin, access({ ...table, origin }, () => null)), { code: 'SOURCE_UNAVAILABLE' });
});

test('unknown, broken, extra and ambiguous fragments fail closed before a read', () => {
  let reads = 0;
  const scope = access(table, () => { reads++; return table; });
  for (const fragment of ['#slice=PATH_SENTINEL', '#row=r1', '#cell=a:b:c', '#cell=%ff:key-k2', '#']) {
    assert.throws(() => strictPointerSource(fromTableSlice(target.id, '', fragment, ''), target, columns),
      { code: 'UNSUPPORTED_RANGE' });
  }
  for (const bad of ['#slice=PATH_SENTINEL', parseFragment('#slice=unknown'), { kind: 'unknown' }]) {
    assert.throws(() => freezeSelection({ target, selection: bad }, scope), { code: 'UNSUPPORTED_RANGE' });
  }
  for (const bad of [{ ...selection, rows: [] }, { ...selection, columns: ['k1', 'k1'] }]) {
    assert.throws(() => freezeSelection({ target, selection: bad }, scope), { code: 'OUT_OF_RANGE' });
  }
  assert.equal(reads, 0);
});

test('validates workspace, pin, operation, range and access generation before reading', () => {
  let reads = 0;
  const scope = access(table, () => { reads++; return table; });
  for (const origin of [
    { target: { ...target, workspace: 'other' }, selection },
    { target: { ...target, revision: '2' }, selection },
    { target, selection: { kind: 'object' } },
    { target, selection: { ...selection, columns: ['k3'] } },
  ]) {
    assert.throws(() => freezeSelection(origin, scope), { code: 'ACCESS_DENIED' });
  }
  assert.throws(() => freezeSelection(table.origin, { ...scope, currentGeneration: () => 2 }), { code: 'ACCESS_REVOKED' });
  scope.grants[0].operation = 'produce';
  assert.throws(() => freezeSelection(table.origin, scope), { code: 'ACCESS_DENIED' });
  assert.equal(reads, 0);
});

test('refuses substituted IDs, reordered or expanded rows, changed schema and unapproved dependencies', () => {
  const changes = [
    [['rows', [{ id: 'r3', cells: [] }]]],
    [['columns', [...table.content.block.columns].reverse()]],
    [['rows', [...table.content.block.rows, { id: 'r3', cells: table.content.block.rows[0].cells }]]],
  ];
  const alternatives = [
    ...changes.map(entries => ({ ...table, content: { ...table.content, block: {
      ...table.content.block, ...Object.fromEntries(entries),
    } } })),
    { ...table, origin: { target: pin('other'), selection } },
    { ...table, origin: { target, selection: { ...selection, rows: ['r2'] } } },
    { ...table, content: code.content },
    { ...table, schema: pin('wrong') },
    { ...table, dependencies: [...table.dependencies, pin('SENTINEL')] },
  ];
  for (const result of alternatives) {
    assert.throws(() => freezeSelection(table.origin, access(table, () => result)), { code: 'SOURCE_MISMATCH' });
  }
});

test('unavailable source, missing cell, revoked access during read all return fixed, value-free diagnostics', t => {
  const logs = ['error', 'log', 'warn'].map(key => t.mock.method(console, key, () => {}));
  const item = dataset();
  delete item.payload.rows[0].cells['key-k2'];
  let generation = 1;
  for (const [read, code] of [
    [() => { throw Error('/PATH_SENTINEL/NEIGHBOR_SENTINEL'); }, 'SOURCE_UNAVAILABLE'],
    [() => resolveStrictSlice(item, target.workspace, selection, table.schema, schemas), 'OUT_OF_RANGE'],
    [() => { generation++; return table; }, 'ACCESS_REVOKED'],
  ] as const) {
    const scope = { ...access(table, read), currentGeneration: () => generation };
    assert.throws(() => freezeSelection(table.origin, scope), err => {
      assert.equal(err.code, code);
      assert.equal(err.message, code);
      assert.doesNotMatch(JSON.stringify(err) + err.stack, secrets);
      return true;
    });
  }
  assert.ok(logs.every(log => log.mock.callCount() === 0));
});

test('one-based inclusive code slices preserve the original terminators and reject clipped or changed ranges', () => {
  const source = code.origin.target;
  const item = { meta: { id: source.id, category: 'code', version: 1 },
    payload: { language: 'text', code: sample.code.source + 'NEIGHBOR_SENTINEL' } };
  const pointer = fromCodeSlice(source.id, 'PATH_SENTINEL', 'text', [1, 2], 'CACHE_SENTINEL');
  const origin = strictPointerSource(pointer, source);
  const scope = access({ ...code, origin }, ({ selection }) =>
    resolveStrictSlice(item, source.workspace, selection, code.schema));
  const selected = freezeSelection(origin, scope);
  assert.deepEqual(selected.content.block, { kind: 'code', language: 'text', firstLine: 1, source: '  A\r\n\r\n' });
  for (const changed of [{ firstLine: 2 }, { source: 'a' }, { source: 'a\nb\nNEIGHBOR_SENTINEL' }]) {
    assert.throws(() => freezeSelection(origin, { ...scope, read: () => ({
      ...selected, content: { ...selected.content, block: { ...selected.content.block, ...changed } },
    }) }), { code: 'SOURCE_MISMATCH' });
  }
  for (const fragment of ['#line=1oops', '#line=1,2,3', '#L2-L1', '#L0', '#L99999999999999999999']) {
    assert.throws(() => strictPointerSource({ ...pointer, uri: pointer.uri.split('#')[0] + fragment }, source));
  }
  const extended = { target: source, selection: { kind: 'lines', start: 1, end: 5 } };
  scope.grants[0].origin = extended;
  assert.throws(() => freezeSelection(extended, scope), { code: 'OUT_OF_RANGE' });
});

test('a live reference cannot auto-follow a head, and a frozen copy stays at the old revision', () => {
  const item = dataset();
  const scope = access(table, ({ selection }) =>
    resolveStrictSlice(item, target.workspace, selection, table.schema, schemas));
  const old = freezeSelection(table.origin, scope);
  item.meta.version++;
  item.payload.rows[0].cells['key-k2'] = 9;
  assert.throws(() => freezeSelection(table.origin, scope), { code: 'REVISION_MISMATCH' });
  const next = { target: { ...target, revision: '2' }, selection };
  assert.throws(() => freezeSelection(next, scope), { code: 'ACCESS_DENIED' });
  scope.grants[0].origin = next;
  assert.equal(freezeSelection(next, scope).content.block.rows[0].cells[0].value, 9);
  assert.deepEqual(old, table);
});

test('selected records preserve the exact crystal, constrain unit and visible occurrences, and materialize references', () => {
  const scope = access(measurement);
  const grant = scope.grants[0];
  grant.unit = sample.selection.unit;
  grant.fields = measurement.content.fields.map(f => f.occurrenceId);
  assert.deepEqual(freezeSelection(measurement.origin, scope), measurement);
  assert.throws(() => freezeSelection(measurement.origin, {
    ...scope, grants: [{ ...grant, unit: 'radian' }],
  }), { code: 'UNIT_MISMATCH' });
  assert.throws(() => freezeSelection(measurement.origin, {
    ...scope, grants: [{ ...grant, fields: grant.fields.slice(1) }],
  }), { code: 'ACCESS_DENIED' });
  const pair = { schema: graph.pair.schema, content: graph.pair, dependencies: [],
    origin: { target: pin('pair'), selection: { kind: 'object' } } };
  const pairScope = access(pair, source => source.target.id === 'pair' ? pair : measurement);
  assert.throws(() => freezeSelection(pair.origin, pairScope), { code: 'ACCESS_DENIED' });
  pairScope.grants.push(grant);
  const result = freezeSelection(pair.origin, pairScope);
  assert.deepEqual(result.dependencies, [measurement.origin.target, graph.crystal]);
  assert.deepEqual(result.content.fields.map(f => f.input), [measurement.content, measurement.content]);
  const loop = structuredClone(pair);
  loop.content.fields[0].input.target = pair.origin.target;
  assert.throws(() => freezeSelection(pair.origin, { ...pairScope, read: () => loop }), { code: 'CYCLIC_REFERENCE' });
});

test('production can start from an explicitly selected external artifact without a historical graph target', () => {
  const external = { ...code, origin: { artifactDigest: 'sha256:sample', selection: { kind: 'object' } } };
  const scope = access(external);
  assert.throws(() => freezeSelection(external.origin, scope), { code: 'ACCESS_DENIED' });
  scope.grants[0].operation = 'produce';
  assert.deepEqual(freezeSelection(external.origin, scope), external);
});

test('legacy preview still resolves generic fragments, clips code and falls back offline', async () => {
  const item = dataset();
  assert.equal(resolveReferenceSlice(item, parseFragment('#slice=legacy')).slice, item.payload);
  const oldCode = { meta: { category: 'code' }, payload: { code: 'A\nB' } };
  assert.equal(resolveReferenceSlice(oldCode, parseFragment('#L2-L9')).slice.code, 'B');
  const pointer = fromTableSlice(target.id, 'test', 'slice=legacy', 'offline');
  assert.equal((await resolvePointerTarget(pointer, new MemoryVaultFs())).status, 'offline');
});

test('the host fixes all grants before the adapter can alter the visible fields, schema or dependencies', () => {
  const scope = access(measurement, () => {
    const grant = scope.grants[0];
    grant.fields.push('private');
    grant.dependencies.push(pin('PATH_SENTINEL'));
    const hidden = { occurrenceId: 'private', roleId: 'private', order: 99,
      input: { v: 1, kind: 'value', type: 'text', value: 'PRIVATE_SENTINEL' } };
    return { ...measurement, dependencies: grant.dependencies, content: {
      ...measurement.content, fields: [...measurement.content.fields, hidden],
    } };
  });
  scope.grants[0].fields = measurement.content.fields.map(f => f.occurrenceId);
  scope.grants[0].dependencies = structuredClone(measurement.dependencies);
  scope.grants[0].unit = sample.selection.unit;
  assert.throws(() => freezeSelection(measurement.origin, scope), { code: 'SOURCE_MISMATCH' });
});

test('storage errors cannot convey paths as forged runtime error codes', async () => {
  const { SelectionError } = await import('@uni/unidataset');
  const scope = access(table, () => {
    const error = new SelectionError('OUT_OF_RANGE');
    error.code = '/PATH_SENTINEL';
    throw error;
  });
  assert.throws(() => freezeSelection(table.origin, scope), err => {
    assert.equal(err.code, 'SOURCE_UNAVAILABLE');
    assert.doesNotMatch(err.stack + JSON.stringify(err), secrets);
    return true;
  });
});

test('limits fan-out even for acyclic dependency graphs', () => {
  const origins = Array.from({ length: 12 }, (_, i) => ({ target: pin(String(i)), selection: { kind: 'object' } }));
  const nodes = origins.map((origin, i) => {
    const content = structuredClone(graph.pair);
    for (const field of content.fields) {
      field.input = i + 1 < origins.length ? { v: 1, kind: 'ref', ...origins[i + 1] } :
        { v: 1, kind: 'value', type: 'null', value: null };
    }
    return { origin, schema: content.schema, dependencies: [], content };
  });
  let reads = 0;
  const scope = access(nodes[0], ({ target }) => { reads++; return nodes[Number(target.id)]; });
  scope.grants = nodes.map(node => access(node).grants[0]);
  assert.throws(() => freezeSelection(origins[0], scope), { code: 'SELECTION_LIMIT' });
  assert.ok(reads <= 256);
});

test('a pinned choice works against the real dataset kernel and fails after its source is deleted', async t => {
  const { createEngineKernels, KernelDatasetStore } = await import('../dist/index.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const temp = mkdtempSync(join(tmpdir(), 'typed-selection-'));
  const kernels = createEngineKernels({ dbPath: ':memory:', vaultRoot: temp });
  t.after(() => { kernels.dispose(); rmSync(temp, { recursive: true, force: true }); });
  const store = new KernelDatasetStore(kernels);
  store.save('tables', target.id, dataset(), { skipFileMirror: true });
  const scope = access(table, source => {
    const item = store.read('tables', source.target.id);
    return item && resolveStrictSlice(item, target.workspace, source.selection, table.schema, schemas);
  });
  const snapshot = freezeSelection(table.origin, scope);
  store.delete('tables', target.id);
  assert.throws(() => freezeSelection(table.origin, scope), { code: 'SOURCE_UNAVAILABLE' });
  assert.deepEqual(snapshot, table);
});

test('root dependency order and multiplicity survive identical column types and repeated measurement parameters', () => {
  const bothText = structuredClone(table);
  bothText.dependencies[0] = bothText.dependencies[1];
  bothText.content.block.columns[0].schema = bothText.dependencies[0];
  bothText.content.block.rows[0].cells[0] = { v: 1, kind: 'value', type: 'text', value: 'zero' };
  assert.deepEqual(freezeSelection(bothText.origin, access(bothText)), bothText);

  const repeated = { ...measurement, dependencies: [graph.crystal, graph.crystal] };
  const scope = access(repeated);
  scope.grants[0].unit = sample.selection.unit;
  assert.deepEqual(freezeSelection(repeated.origin, scope), repeated);
});

test('only identifiers that round-trip between JavaScript, SQLite and Lean are admissible', () => {
  for (const revision of ['1\0other', '1\ud800', '1\udfff']) {
    const origin = { target: { ...target, revision }, selection };
    const altered = { ...table, origin };
    let reads = 0;
    assert.throws(() => freezeSelection(origin, access(altered, () => { reads++; return altered; })),
      { code: 'UNSUPPORTED_RANGE' });
    assert.equal(reads, 0);
  }
});
