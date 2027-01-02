import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import type { Signature, OpenGraph } from '@uni/type-kernel/graph';
import type { Pin } from '@uni/unidataset/medium';
import { GraphProjection } from '../dist/graphConstruction/projection.js';

const pin: Pin = { workspace: 'lab', id: 'example', revision: '1' };
const sig: Signature = {
  pin: { workspace: 'lab', id: 'logic', revision: 'v1' }, types: ['bit', 'pair'],
  ops: [
    { id: 'zero', inputs: [], output: 'bit' },
    { id: 'and', inputs: ['bit', 'bit'], output: 'bit' },
    { id: 'pack', inputs: ['bit', 'bit'], output: 'pair' },
  ],
};
const graph: OpenGraph = {
  signature: sig.pin,
  inputs: [{ id: 'x', type: 'bit' }, { id: 'y', type: 'bit' }],
  nodes: [
    { id: 'z', op: 'pack', args: ['a', 'x'] },
    { id: 'a', op: 'and', args: ['x', 'x'] },
    { id: 'outputs', op: 'zero', args: [] },
  ],
  outputs: [
    { source: 'x', type: 'bit' }, { source: 'z', type: 'pair' }, { source: 'x', type: 'bit' },
  ],
};
const empty: OpenGraph = { signature: sig.pin, inputs: [], nodes: [], outputs: [] };

function open(t: TestContext, path = ':memory:') {
  const db = new DatabaseSync(path);
  t.after(() => { if (db.isOpen) db.close(); });
  return { db, cache: new GraphProjection(db) };
}

function file(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'union-graph-projection-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'projection.db');
}

test('source identity, argument order, repeated uses and ordered outputs survive reopen', t => {
  const path = file(t);
  const first = open(t, path);
  first.cache.rebuild(pin, sig, graph);
  first.db.close();

  const { cache } = open(t, path);
  assert.deepEqual(cache.signature(pin), sig.pin);
  assert.deepEqual(cache.read(pin, 'x'), { kind: 'input', id: 'x', type: 'bit', index: 0 });
  assert.deepEqual(cache.read(pin, 'y'), { kind: 'input', id: 'y', type: 'bit', index: 1 });
  assert.deepEqual(cache.read(pin, 'z'), { kind: 'node', type: 'pair', ...graph.nodes[0] });
  assert.deepEqual(cache.read(pin, 'a'), { kind: 'node', type: 'bit', ...graph.nodes[1] });
  assert.deepEqual(cache.read(pin, 'outputs'), { kind: 'node', type: 'bit', ...graph.nodes[2] });
  assert.deepEqual(cache.byType(pin, 'bit'), ['a', 'outputs', 'x', 'y']);
  assert.deepEqual(cache.byType(pin, 'pair'), ['z']);
  assert.deepEqual(cache.uses(pin, 'x'), [
    { kind: 'node', owner: 'a', slot: 0 }, { kind: 'node', owner: 'a', slot: 1 },
    { kind: 'node', owner: 'z', slot: 1 }, { kind: 'output', slot: 0 }, { kind: 'output', slot: 2 },
  ]);
  assert.deepEqual(cache.uses(pin, 'z'), [{ kind: 'output', slot: 1 }]);
  assert.deepEqual(cache.uses(pin, 'y'), []);
  assert.deepEqual(cache.outputs(pin), graph.outputs);
});

test('a second connection sees a rebuild only when the enclosing transaction commits', t => {
  const path = file(t);
  const { db, cache } = open(t, path);
  cache.rebuild(pin, sig, graph);
  const reader = open(t, path).cache;
  db.exec('BEGIN');
  cache.rebuild(pin, sig, empty);
  assert.deepEqual(cache.outputs(pin), []);
  assert.deepEqual(reader.outputs(pin), graph.outputs);
  db.exec('COMMIT');
  assert.deepEqual(reader.outputs(pin), []);
  assert.deepEqual(reader.signature(pin), sig.pin);
});

test('unindexed snapshots are distinguishable from all forms of empty results', t => {
  const { cache } = open(t);
  assert.equal(cache.signature(pin), undefined);
  assert.throws(() => cache.read(pin, 'x'), { code: 'NOT_INDEXED' });
  assert.throws(() => cache.byType(pin, 'bit'), { code: 'NOT_INDEXED' });
  assert.throws(() => cache.uses(pin, 'x'), { code: 'NOT_INDEXED' });
  assert.throws(() => cache.outputs(pin), { code: 'NOT_INDEXED' });
  cache.rebuild(pin, sig, empty);
  assert.deepEqual(cache.signature(pin), sig.pin);
  assert.equal(cache.read(pin, 'x'), undefined);
  assert.deepEqual(cache.byType(pin, 'bit'), []);
  assert.deepEqual(cache.uses(pin, 'x'), []);
  assert.deepEqual(cache.outputs(pin), []);
});

test('each component of the graph pin scopes every lookup and rebuild', t => {
  const { cache } = open(t);
  const pins = [pin, { ...pin, workspace: 'other' }, { ...pin, id: 'other' }, { ...pin, revision: '2' }];
  const fixtures = pins.map(({ workspace }, i) => {
    const signature = { ...sig.pin, workspace, revision: 'v' + i };
    const id = 'local-' + i;
    const inputs = [{ id, type: 'bit' }, { id: 'x', type: 'bit' }];
    const nodes = [{ id: 'z', op: 'and', args: [id, 'x'] }];
    const outputs = [{ source: id, type: 'bit' }];
    return { signature, inputs, nodes, outputs };
  });
  pins.forEach((p, i) => cache.rebuild(p, { ...sig, pin: fixtures[i].signature }, fixtures[i]));
  function check(p: Pin, i: number) {
    const { signature, nodes, outputs } = fixtures[i];
    assert.deepEqual(cache.signature(p), signature);
    assert.deepEqual(cache.read(p, 'z'), { kind: 'node', type: 'bit', ...nodes[0] });
    assert.deepEqual(cache.byType(p, 'bit'), ['local-' + i, 'x', 'z']);
    assert.deepEqual(cache.uses(p, 'local-' + i), [{ kind: 'node', owner: 'z', slot: 0 }, { kind: 'output', slot: 0 }]);
    assert.deepEqual(cache.uses(p, 'local-' + (i + 1) % pins.length), []);
    assert.deepEqual(cache.outputs(p), outputs);
  }
  pins.forEach(check);
  cache.rebuild(pin, { ...sig, pin: fixtures[0].signature }, { ...empty, signature: fixtures[0].signature });
  assert.equal(cache.read(pin, 'z'), undefined);
  assert.deepEqual(cache.uses(pin, 'x'), []);
  assert.deepEqual(cache.outputs(pin), []);
  pins.forEach((p, i) => { if (i) check(p, i); });
});

test('invalid signatures and unreachable malformed nodes cannot replace a valid snapshot', t => {
  const { cache } = open(t);
  cache.rebuild(pin, sig, graph);
  const bad = (code: string, patch: Partial<OpenGraph>) =>
    assert.throws(() => cache.rebuild(pin, sig, { ...graph, ...patch }), { code });
  bad('STALE_SIGNATURE', { signature: { ...sig.pin, revision: 'v2' } });
  bad('CYCLE', { nodes: [...graph.nodes, { id: 'loop', op: 'and', args: ['loop', 'x'] }] });
  bad('DUPLICATE', { nodes: [...graph.nodes, { id: 'x', op: 'zero', args: [] }] });
  bad('TYPE', { outputs: [{ source: 'x', type: 'pair' }] });
  bad('MISSING', { outputs: [{ source: 'absent', type: 'bit' }] });
  const foreign = { ...pin, workspace: 'other' };
  assert.throws(() => cache.rebuild(foreign, sig, graph), { code: 'WORKSPACE_MISMATCH' });
  assert.equal(cache.signature(foreign), undefined);
  assert.deepEqual(cache.outputs(pin), graph.outputs);
});

test('a SQLite failure after replacement has begun restores all prior rows and coverage', t => {
  const { db, cache } = open(t);
  cache.rebuild(pin, sig, graph);
  const signature = { ...sig.pin, revision: 'v2' };
  const replacement = {
    ...graph, signature, inputs: [...graph.inputs].reverse(), nodes: graph.nodes.slice(0, 2),
    outputs: [{ source: 'a', type: 'bit' }],
  };
  db.exec(`CREATE TEMP TRIGGER interrupt_build BEFORE INSERT ON graph_slot
    WHEN NEW.owner = '' BEGIN SELECT RAISE(ABORT, 'interrupt build'); END`);
  const next = { ...pin, revision: '2' };
  for (const p of [pin, next]) {
    assert.throws(() => cache.rebuild(p, { ...sig, pin: signature }, replacement), /interrupt build/);
    assert.equal(db.isTransaction, false);
  }
  assert.equal(cache.signature(next), undefined);
  assert.deepEqual(cache.signature(pin), sig.pin);
  assert.deepEqual(cache.read(pin, 'x'), { kind: 'input', id: 'x', type: 'bit', index: 0 });
  assert.deepEqual(cache.byType(pin, 'bit'), ['a', 'outputs', 'x', 'y']);
  assert.deepEqual(cache.outputs(pin), graph.outputs);
  db.exec('DROP TRIGGER interrupt_build');
  cache.rebuild(pin, sig, graph);
  assert.equal(cache.uses(pin, 'x').length, 5);
});

test('lossy strings cannot alias a pin, stored declaration or query key', t => {
  const { cache } = open(t);
  const id = '🔬�';
  cache.rebuild(pin, sig, { ...empty, inputs: [{ id, type: 'bit' }] });
  assert.deepEqual(cache.byType(pin, 'bit'), [id]);
  for (const invalid of ['🔬\ud800', '🔬\udfff', id + '\0suffix']) {
    assert.throws(() => cache.signature({ ...pin, id: invalid }), { code: 'INVALID_VALUE' });
    assert.throws(() => cache.read(pin, invalid), { code: 'INVALID_ID' });
    assert.throws(() => cache.uses(pin, invalid), { code: 'INVALID_ID' });
    assert.throws(() => cache.byType(pin, invalid), { code: 'INVALID_ID' });
    assert.throws(() => cache.rebuild(pin, sig, { ...empty, inputs: [{ id: invalid, type: 'bit' }] }), { code: 'INVALID_ID' });
    assert.throws(() => cache.rebuild(pin, { ...sig, types: [...sig.types, invalid] }, empty), { code: 'INVALID_ID' });
    const op = { id: invalid, inputs: [], output: 'bit' };
    assert.throws(() => cache.rebuild(pin, { ...sig, ops: [op] }, empty), { code: 'INVALID_ID' });
  }
  assert.deepEqual(cache.read(pin, id), { kind: 'input', id, type: 'bit', index: 0 });
});

test('an unrelated database is left untouched and disabled cascades cannot corrupt the cache', t => {
  const other = new DatabaseSync(':memory:');
  t.after(() => other.close());
  other.exec('CREATE TABLE typed_revisions (id TEXT)');
  assert.throws(() => new GraphProjection(other), { code: 'INVALID_PROJECTION_DB' });
  assert.deepEqual(other.prepare('SELECT name FROM sqlite_schema').all().map(row => row.name), ['typed_revisions']);
  const { db, cache } = open(t);
  cache.rebuild(pin, sig, graph);
  db.exec('PRAGMA foreign_keys = OFF');
  assert.throws(() => cache.rebuild(pin, sig, empty), { code: 'FOREIGN_KEYS_REQUIRED' });
  assert.deepEqual(cache.outputs(pin), graph.outputs);
});
