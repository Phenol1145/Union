import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Medium, Pin } from '@uni/unidataset/medium';
import { DbKernel, PointerKernel } from '../dist/kernels/index.js';
import { buildTypedViewsFixture } from '../../../scripts/workflow/typed-views.fixture.mjs';

const { graph, snapshots } = buildTypedViewsFixture();
const m1 = graph.alias.before;
const m5 = graph.alias.after;
const measurement = snapshots.measurement.content;
const pair = graph.pair;
const pin = (id: string, revision = '1'): Pin => ({ workspace: m1.workspace, id, revision });
const create = (pin: Pin, content: Medium) => ({ pin, content, expectedHead: null });
const ref = (target: Pin): Medium => ({ v: 1, kind: 'ref', target, selection: { kind: 'object' } });
const link = (target: Pin): Medium => ({
  v: 1, kind: 'record', schema: pin('Link'),
  fields: [{ occurrenceId: 'next', roleId: 'next', order: 0, input: ref(target) }],
});

function open(t: TestContext, path = ':memory:') {
  const db = new DbKernel({ path });
  t.after(() => db.close());
  return new PointerKernel(db);
}

function databaseFile(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'typed-graph-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'graph.db');
}

test('two positions survive reopen, a selective upgrade leaves both original positions intact', t => {
  const path = databaseFile(t);
  const first = open(t, path);
  const owner = pin('comparison');
  first.composeTyped(create(m1, measurement));
  first.composeTyped(create(owner, pair));
  first.db.close();

  const next = open(t, path);
  assert.deepEqual(next.usesOf(m1).map(x => x.role).sort(), ['current', 'reference']);
  assert.deepEqual(next.whereUsed(m1), next.usesOf(m1));
  assert.deepEqual(next.usesOf(m1).map(x => [x.owner, x.occurrenceId, x.order]), [
    [owner, 'a', 0], [owner, 'b', 1],
  ]);

  const newer = pin(m1.id, '2');
  const owner2 = pin(owner.id, '2');
  const edit = structuredClone(pair);
  edit.fields[1].input = ref(newer);
  next.composeTyped({ pin: newer, content: measurement, expectedHead: '1' });
  next.composeTyped({ pin: owner2, content: edit, expectedHead: '1' });
  edit.fields.length = 0;
  next.db.close();

  const reopened = open(t, path);
  assert.deepEqual(reopened.typed.read(owner), pair);
  assert.deepEqual(reopened.typed.head(owner), owner2);
  assert.deepEqual(reopened.usesOf(m1).map(x => [x.owner, x.occurrenceId]), [
    [owner, 'a'], [owner, 'b'], [owner2, 'a'],
  ]);
  assert.deepEqual(reopened.usesOf(newer).map(x => [x.owner, x.occurrenceId]), [[owner2, 'b']]);
  assert.throws(() => reopened.composeTyped({ pin: owner, content: edit, expectedHead: '2' }), {
    code: 'REVISION_EXISTS',
  });
  assert.deepEqual(reopened.typed.read(owner), pair);
  assert.deepEqual(reopened.typed.head(owner), owner2);
});

test('equal roles retain stable IDs and order across owned values and ordinary references', t => {
  const p = open(t);
  const repeated = structuredClone(pair);
  repeated.fields[1].roleId = repeated.fields[0].roleId;
  repeated.fields.reverse();
  p.composeTyped([
    create(m1, measurement), create(m5, measurement),
    { ...create(pin('report'), repeated), contains: ['b'] },
  ]);
  assert.deepEqual(p.whereUsed(m1).map(x => [x.occurrenceId, x.role, x.order, x.relation]), [
    ['a', 'reference', 0, 'uses'], ['b', 'reference', 1, 'contains'],
  ]);
  assert.deepEqual(p.whereUsed(m5), []);
  assert.deepEqual(p.typed.read(m5), p.typed.read(m1));
  const invalid = structuredClone(pair);
  invalid.fields[1].occurrenceId = 'a';
  assert.throws(() => p.composeTyped(create(pin('bad'), invalid)), { code: 'DUPLICATE_ID' });
  assert.equal(p.typed.read(pin('bad')), undefined);
});

test('nested fields and table cells with reused local IDs have distinct paths', t => {
  const p = open(t);
  const table = structuredClone(snapshots.table.content);
  table.block.rows[0].cells = [link(m1), link(m1)];
  p.composeTyped([create(m1, measurement), create(pin('table'), table)]);
  assert.deepEqual(p.usesOf(m1).map(x => x.path).sort(), [
    [['r1', 'k1'], 'next'], [['r1', 'k2'], 'next'],
  ]);
});

test('position queries recover containment and inline fields independently of their payloads', t => {
  const p = open(t);
  const report = pin('report');
  p.composeTyped([create(m1, measurement), { ...create(report, pair), contains: ['a'] }]);
  const positions = p.typed.fieldsOf(report);
  assert.deepEqual(positions.map(x => [x.occurrenceId, x.relation, x.target]), [
    ['a', 'contains', m1], ['b', 'uses', m1],
  ]);
  assert.deepEqual(p.typed.fieldsOf(m1).filter(x => x.role === 'atom').map(x => [x.order, x.target]), [
    [0, null], [1, null], [2, null], [3, null],
  ]);
  assert.throws(() => p.composeTyped({ ...create(pin('bad'), pair), contains: ['absent'] }), {
    code: 'INVALID_CONTAINMENT',
  });
  assert.throws(() => p.composeTyped({ ...create(pin('bad'), pair), contains: ['a', 'a'] }), {
    code: 'INVALID_CONTAINMENT',
  });
  assert.throws(() => p.composeTyped(create(pin('bad\0id'), pair)), { code: 'INVALID_ID' });
});

test('structural cycles fail atomically, reference cycles stop at the visited revision or depth limit', t => {
  const p = open(t);
  const a = pin('a'), b = pin('b'), c = pin('c');
  const cycle = [create(a, link(b)), create(b, link(c)), create(c, link(a))];
  assert.throws(() => p.composeTyped(cycle.map(x => ({ ...x, contains: ['next'] }))), {
    code: 'CONTAINMENT_CYCLE',
  });
  assert.equal(p.typed.head(a), undefined);
  assert.equal(p.typed.read(b), undefined);
  assert.deepEqual(p.usesOf(c), []);
  assert.throws(() => p.composeTyped({ ...create(a, link(a)), contains: ['next'] }), {
    code: 'CONTAINMENT_CYCLE',
  });
  p.composeTyped(cycle);
  assert.deepEqual(p.typed.walk(a, 1), [a, b]);
  assert.deepEqual(p.typed.walk(a), [a, b, c]);
  const a2 = pin(a.id, '2');
  p.composeTyped({ pin: a2, content: link(a), expectedHead: '1' });
  assert.deepEqual(p.typed.walk(a2), [a2, a, b, c]);
  const long = Array.from({ length: 100 }, (_, i) => ({
    ...create(pin('n' + i), link(pin('n' + ((i + 1) % 100)))), contains: ['next'],
  }));
  assert.throws(() => p.composeTyped(long), { code: 'CONTAINMENT_CYCLE' });
});

test('a peer advancing the dependency just before BEGIN invalidates the checked result', t => {
  const path = databaseFile(t);
  const p = open(t, path), peer = open(t, path);
  p.composeTyped(create(m1, measurement));
  const begin = p.db.transaction.bind(p.db);
  p.db.transaction = fn => {
    peer.composeTyped({ pin: pin(m1.id, '2'), content: measurement, expectedHead: '1' });
    return begin(fn);
  };
  assert.throws(() => p.composeTyped(create(pin('report'), pair), { dependencies: [m1] }), {
    code: 'STALE_DEPENDENCY',
  });
  assert.deepEqual(p.usesOf(m1), []);
});

test('two SQLite connections cannot publish stale heads, dependencies or rebound aliases', t => {
  const path = databaseFile(t);
  const p = open(t, path), peer = open(t, path);
  const owner = pin('report');
  p.composeTyped([create(m1, measurement), create(m5, measurement), create(owner, pair)]);
  const binding = p.typed.bindAlias(graph.alias.name, m1);
  const edit = { pin: pin(owner.id, '2'), content: pair, expectedHead: '1' };
  const guard = { dependencies: [m1], aliases: [binding] };
  peer.typed.bindAlias(graph.alias.name, m5);
  assert.throws(() => p.composeTyped(edit, guard), { code: 'STALE_ALIAS' });
  peer.typed.bindAlias(graph.alias.name, m1);
  assert.throws(() => p.composeTyped(edit, guard), { code: 'STALE_ALIAS' });
  assert.equal(p.typed.read(edit.pin), undefined);

  const current = p.typed.resolveAlias(m1.workspace, graph.alias.name)!;
  peer.composeTyped({ pin: pin(m1.id, '2'), content: measurement, expectedHead: '1' });
  assert.throws(() => p.composeTyped(edit, { dependencies: [m1], aliases: [current] }), {
    code: 'STALE_DEPENDENCY',
  });
  assert.deepEqual(p.typed.head(owner), owner);
  assert.deepEqual(p.typed.resolveAlias(m1.workspace, graph.alias.name)?.target, m1);
  peer.composeTyped({ ...edit, pin: pin(owner.id, '3') }, { dependencies: [m5], aliases: [current] });
  assert.throws(() => p.composeTyped(edit), { code: 'STALE_HEAD' });
  assert.equal(p.typed.read(edit.pin), undefined);
  assert.deepEqual(p.typed.read(owner), pair);
  assert.deepEqual(p.typed.head(owner), pin(owner.id, '3'));
});

test('cross-workspace references and absent revisions cannot leave partial graph data', t => {
  const p = open(t);
  const other = { ...m1, workspace: 'other' };
  p.composeTyped(create(other, measurement));
  p.typed.bindAlias('current', other);
  assert.equal(p.typed.resolveAlias(m1.workspace, 'current'), undefined);
  assert.equal(p.typed.read(m1), undefined);
  assert.throws(() => p.composeTyped(create(pin('bad'), link(other))), { code: 'WORKSPACE_MISMATCH' });
  assert.throws(() => p.composeTyped([create(m5, measurement), create(pin('bad'), link(m1))]), {
    code: 'MISSING_TARGET',
  });
  assert.equal(p.typed.read(m5), undefined);
  assert.equal(p.typed.head(pin('bad')), undefined);
});

test('ordered snapshot dependencies persist independently of visible fields and live head guards', t => {
  const path = databaseFile(t);
  const p = open(t, path);
  const crystal = graph.crystal;
  const oldCrystal = pin(crystal.id);
  p.composeTyped(create(oldCrystal, { v: 1, kind: 'value', type: 'text', value: 'v1' }));
  p.composeTyped({
    pin: crystal, expectedHead: oldCrystal.revision,
    content: { v: 1, kind: 'value', type: 'text', value: 'v2' },
  });
  p.composeTyped([
    { ...create(m1, measurement), dependencies: snapshots.measurement.dependencies },
    { ...create(m5, measurement), dependencies: [crystal, oldCrystal, crystal] },
  ], { dependencies: [crystal] });
  p.db.close();

  const reopened = open(t, path);
  assert.deepEqual(reopened.typed.dependenciesOf(m1), snapshots.measurement.dependencies);
  assert.deepEqual(reopened.typed.dependenciesOf(m5), [crystal, oldCrystal, crystal]);
  assert.deepEqual(reopened.typed.dependentsOf(crystal), [m1, m5]);
  assert.deepEqual(reopened.typed.dependentsOf(oldCrystal), [m5]);
  assert.deepEqual(reopened.usesOf(crystal), []);
  const edit = { pin: pin(m1.id, '2'), expectedHead: m1.revision, content: measurement };
  assert.throws(() => reopened.composeTyped({ ...edit, dependencies: [pin('missing')] }), {
    code: 'MISSING_TARGET',
  });
  assert.throws(() => reopened.composeTyped({ ...edit, dependencies: [{ ...crystal, workspace: 'other' }] }), {
    code: 'WORKSPACE_MISMATCH',
  });
  assert.equal(reopened.typed.read(edit.pin), undefined);
  assert.deepEqual(reopened.typed.head(m1), m1);
  assert.deepEqual(reopened.typed.dependentsOf(crystal), [m1, m5]);
});

test('a failed COMMIT rolls back the revision, its positions and head, then releases the writer', t => {
  const p = open(t);
  const db = p.db;
  db.sqlExec('CREATE TABLE pending (id INTEGER REFERENCES absent(id) DEFERRABLE INITIALLY DEFERRED)');
  db.sqlExec('CREATE TABLE absent (id INTEGER PRIMARY KEY)');
  assert.throws(() => db.transaction(() => db.sqlExec('INSERT INTO pending VALUES (1)')), /FOREIGN KEY/);
  assert.equal(db.transaction(() => db.sqlQuery('SELECT * FROM pending').length), 0);
  p.composeTyped(create(m1, measurement));
  db.sqlExec('CREATE TRIGGER reject_head AFTER INSERT ON typed_heads BEGIN INSERT INTO pending VALUES (1); END');
  assert.throws(() => p.composeTyped(create(pin('report'), pair)), /FOREIGN KEY/);
  assert.equal(p.typed.read(pin('report')), undefined);
  assert.equal(p.typed.head(pin('report')), undefined);
  assert.deepEqual(p.usesOf(m1), []);
  db.sqlExec('DROP TRIGGER reject_head');
  p.composeTyped(create(pin('report'), pair));
  assert.equal(p.usesOf(m1).length, 2);
});

test('legacy compose and string lookups retain the single-edge behavior', t => {
  const p = open(t);
  const atom = p.createAtom({ kind: 'item', label: 'measurement' });
  const root = p.compose({ kind: 'record', label: 'pair', members: [atom.id, atom.id] });
  assert.equal(p.decompose(root.id).members.length, 1);
  assert.deepEqual(p.whereUsed(atom.id).map(x => x.id), [root.id]);
  p.composeTyped(create(pin(atom.id), measurement));
  assert.deepEqual(p.usesOf(pin(atom.id)), []);
  assert.deepEqual(p.whereUsed(atom.id).map(x => x.id), [root.id]);
});
