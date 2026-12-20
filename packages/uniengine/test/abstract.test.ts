import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { readMedium, readSnapshot, type Pin } from '@uni/unidataset/medium';
import { DbKernel, TypedGraph } from '../dist/kernels/index.js';
import * as gateway from '../dist/gateway/index.js';
import type { ConstructionGrant } from '../dist/gateway/index.js';
import { buildTypedViewsFixture } from '../../../scripts/workflow/typed-views.fixture.mjs';
import { backupLegacy, restoreLegacy } from '../../../scripts/workflow/inspect-legacy-copy.mjs';

const { graph, snapshots } = buildTypedViewsFixture();
const { schema } = snapshots.measurement;
const pin = (id: string, revision = '1'): Pin => ({ workspace: 'sample', id, revision });
const origin = (target: Pin) => ({ target, selection: { kind: 'object' as const } });
const [m1, m2, m3] = graph.candidates.map(c => c.target);
const document = pin('document');
const view = pin('view');
const third = pin('third');
const save = { definition: pin('observation'), method: pin('observe') };
const text = { v: 1, kind: 'value', type: 'text', value: 'synthetic' } as const;
const choices = { atom: 'reference', hundredths: 'abstract', unit: 'keep', crystal: 'abstract' } as const;

function example(index: number) {
  const item = graph.candidates[index];
  const row = structuredClone(snapshots.measurement);
  row.origin = origin(item.target);
  row.dependencies = [item.crystal];
  row.content.fields[4].input.value = item.hundredths;
  return row;
}

function fixture(t: TestContext, path = ':memory:') {
  const db = new DbKernel({ path });
  t.after(() => db.close());
  const store = new TypedGraph(db);
  const grants: ConstructionGrant[] = [];
  const state = {
    generation: 1, blocked: '',
    draft: {
      id: 'abstract', version: 1, document, roleId: 'measurement', path: ['measurement'],
      expected: { schema, crystal: graph.crystal },
    },
  };
  const host = {
    scope: { generation: 1, currentGeneration: () => state.generation, grants },
    currentDraft: () => state.draft,
    canWrite: (p: Pin) => p.id !== state.blocked && p.workspace === 'sample',
  };
  const service = new gateway.TypedConstruction(db, host);
  for (const p of [pin('7'), graph.crystal, pin('8'), schema, document]) {
    store.compose({ pin: p, content: text, expectedHead: store.head(p)?.revision ?? null });
  }
  function grant(p: Pin) {
    const record = store.read(p);
    assert.equal(record?.kind, 'record');
    grants.push({
      operation: 'read', origin: origin(p), schema: record.schema, dependencies: store.dependenciesOf(p),
      ...(record.schema.id === 'Torsion' ? { roleId: 'measurement', unit: '0.01 degree' } : {}),
    });
  }
  function add(row: ReturnType<typeof example>) {
    const { origin: { target }, content, dependencies } = row;
    store.compose({ pin: target, content: readMedium(content), dependencies, expectedHead: store.head(target)?.revision ?? null });
    grant(target);
  }
  for (const i of [0, 1, 2]) add(example(i));
  store.compose({ pin: view, expectedHead: null, content: readMedium(graph.pair) });
  const changes = () => db.sqlQuery<{ writes: number }>('SELECT total_changes() AS writes')[0].writes;
  return { store, db, state, grants, host, service, grant, add, changes };
}

test('align repeated roles by order and expose equal values as editable suggestions', () => {
  assert.equal(typeof gateway.proposeType, 'function');
  const other = example(1);
  other.content.fields.reverse();
  other.content.fields.forEach((f, i) => { f.occurrenceId = 'other-' + i; });
  const examples = [readSnapshot(example(0)), readSnapshot(other)];
  const p = gateway.proposeType(examples);
  assert.ok(p.parameters.includes('crystal'));
  assert.ok(p.parameters.includes('hundredths'));
  assert.deepEqual(p.fixed, ['unit']);
  assert.deepEqual(p.differences, ['crystal']);
  assert.deepEqual(p.dependencies, [{ roleId: 'measurement', schema, parameter: 'crystal' }]);
  assert.deepEqual(p.roles.find(r => r.roleId === 'crystal')?.samples, [[graph.crystal], [pin('7')]]);
  assert.deepEqual(p.roles.find(r => r.roleId === 'atom')?.samples[1].map(v => 'value' in v && v.value), ['A', 'B', 'C', 'D']);
  assert.ok(p.counterexamples.some(c => c.code === 'OUT_OF_RANGE' && c.hundredths > 18000));
  const one = gateway.proposeType([examples[0]], { hundredths: 'keep', atom: 'reference' });
  assert.deepEqual(one.fixed, ['hundredths', 'unit']);
  assert.ok(one.parameters.includes('crystal'));
  assert.throws(() => gateway.proposeType(examples, { crystal: 'keep' }), { code: 'INCONSISTENT_BINDING' });
});

test('missing, null and false stay distinct, ignored annotations are omitted explicitly', async t => {
  const { service, store, add } = fixture(t);
  const annotated = example(0);
  annotated.origin = origin(pin('annotated'));
  annotated.content.fields.push(
    { roleId: 'memo', occurrenceId: 'note', order: 6, input: { v: 1, kind: 'value', type: 'null', value: null } },
    { roleId: 'ok', occurrenceId: 'okay', order: 7, input: { v: 1, kind: 'value', type: 'boolean', value: false } },
  );
  add(annotated);
  const p = service.proposeType([pin('annotated'), m2], { memo: 'ignore', ok: 'ignore' });
  const memo = p.roles.find(r => r.roleId === 'memo');
  assert.equal(memo?.optional, true);
  assert.deepEqual(memo?.samples, [[{ v: 1, kind: 'value', type: 'null', value: null }], []]);
  assert.deepEqual(p.roles.find(r => r.roleId === 'ok')?.samples[0], [{ v: 1, kind: 'value', type: 'boolean', value: false }]);
  assert.deepEqual([...p.differences].sort(), ['crystal', 'memo', 'ok']);
  assert.equal((await service.confirmType(p, save)).status, 'committed');
  assert.deepEqual(store.read(pin('annotated')), annotated.content);
});

test('previews, rejection, cancellation and forged or reused proposals write nothing', async t => {
  const { service, db, host, changes } = fixture(t);
  const initial = changes();
  const rejected = service.proposeType([m1]);
  service.discardType(rejected);
  assert.equal((await service.confirmType(rejected, save)).status, 'denied');
  const p = service.proposeType([m1, m2]);
  assert.equal((await new gateway.TypedConstruction(db, host).confirmType(p, save)).status, 'denied');
  assert.equal((await service.confirmType(structuredClone(p), save)).status, 'denied');
  p.parameters.length = 0;
  assert.equal((await service.confirmType(p, save)).status, 'denied');
  const cancel = service.proposeType([m1]);
  assert.equal((await service.confirmType(cancel, save, { signal: AbortSignal.abort() })).status, 'unavailable');
  assert.equal((await service.confirmType(cancel, save)).status, 'denied');
  assert.equal(changes(), initial);
});

test('only granted, local graph pins can become samples or destinations', async t => {
  const { service, store, grants, state, changes } = fixture(t);
  const foreign = { ...m1, workspace: 'outside' };
  grants.push({ ...grants[0], origin: origin(foreign) });
  const initial = changes();
  assert.throws(() => service.proposeType([foreign]), { code: 'ACCESS_DENIED' });
  assert.throws(() => service.proposeType([example(0)]));
  assert.throws(() => service.proposeType([m1, pin('private')]), { code: 'ACCESS_DENIED' });
  assert.throws(() => service.proposeType([m1], { unit: 'ignore' }));
  assert.throws(() => service.proposeType([m1], { ghost: 'abstract' }));
  assert.throws(() => service.proposeType([]));
  assert.throws(() => service.proposeType([m1, m1]));
  assert.equal((await service.confirmType(service.proposeType([m1]), { ...save, method: foreign })).status, 'denied');
  state.blocked = save.method.id;
  assert.equal((await service.confirmType(service.proposeType([m1]), save)).status, 'denied');
  grants[0].fields = ['field-0'];
  assert.throws(() => service.proposeType([m1]), { code: 'ACCESS_DENIED' });
  assert.equal(store.head(save.definition), undefined);
  assert.equal(changes(), initial);
});

test('positive examples and counterexample checked by Lean, then an authorized third measurement can reuse the method', async t => {
  const { service, store, db, host, grant } = fixture(t);
  const old = [m1, m2, view].map(p => store.read(p));
  const proposal = service.proposeType([m1, m2], choices);
  const saved = await service.confirmType(proposal, save);
  assert.equal(saved.status, 'committed');
  assert.equal((await service.confirmType(proposal, save)).status, 'denied');
  assert.deepEqual(saved.examples.map(r => r.status), ['valid', 'valid']);
  assert.deepEqual(saved.examples.map(r => r.evidence.expected.crystal), [graph.crystal, pin('7')]);
  assert.equal(saved.examples[0].evidence.toolchain, 'leanprover/lean4:v4.36.0');
  assert.deepEqual(saved.counterexamples.map(r => r.diagnostics[0].code), proposal.counterexamples.map(c => c.code));
  assert.deepEqual(store.dependenciesOf(save.definition), [m1, m2]);
  assert.deepEqual(store.dependenciesOf(save.method), [save.definition]);
  const next = new gateway.TypedConstruction(db, host);
  const args = { crystal: graph.crystal, hundredths: 1250 };
  await assert.rejects(next.construct(save.method, args, third), { code: 'ACCESS_DENIED' });
  grant(save.method);
  grant(save.definition);
  await assert.rejects(next.construct(save.method, { ...args, atom: ['X'] }, third));
  const mismatch = await next.construct(save.method, { ...args, crystal: pin('7') }, third);
  assert.equal(mismatch.result?.diagnostics[0].code, 'TYPE_MISMATCH');
  assert.equal((await next.registerChecked(mismatch)).status, 'denied');
  const bad = await next.construct(save.method, { ...args, hundredths: 18001 }, third);
  assert.equal(bad.result?.diagnostics[0].code, 'OUT_OF_RANGE');
  assert.equal((await next.registerChecked(bad)).status, 'denied');
  assert.equal(store.head(third), undefined);
  const reply = await next.construct(save.method, args, third);
  assert.equal(reply.result?.status, 'valid');
  assert.equal((await next.registerChecked(reply)).status, 'committed');
  grant(third);
  assert.equal((await next.replay(third)).status, 'valid');
  const record = store.read(third);
  assert.equal(record?.kind, 'record');
  assert.deepEqual(record.fields.map(f => f.input.kind === 'value' && f.input.value), ['A', 'B', 'C', 'D', 1250, '0.01 degree']);
  assert.deepEqual(store.dependenciesOf(third), [graph.crystal]);
  assert.deepEqual([m1, m2, view].map(p => store.read(p)), old);
  assert.deepEqual([m1, m2, view].map(p => store.head(p)), [m1, m2, view]);
  assert.equal(db.sqlQuery('SELECT * FROM typed_checks').length, 1);
});

test('a restored copy replays a checked instance and reuses its constructor only after authorization', async t => {
  const root = mkdtempSync(join(tmpdir(), 'union-proof-restore-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = mkdtempSync(join(root, 'source-'));
  const { service, grant, grants, db, host } = fixture(t, join(source, 'proofs.sqlite'));
  const proposal = service.proposeType([m1, m2], choices);
  assert.equal((await service.confirmType(proposal, save)).status, 'committed');
  grant(save.method);
  grant(save.definition);
  const args = { crystal: graph.crystal, hundredths: 1250 };
  const reply = await service.construct(save.method, args, third);
  assert.equal((await service.registerChecked(reply)).status, 'committed');
  grant(third);
  db.close();

  const archive = join(root, 'archive');
  const copy = join(root, 'restored');
  await backupLegacy(source, archive);
  await restoreLegacy(archive, copy);
  const restored = new DbKernel({ path: join(copy, 'proofs.sqlite') });
  t.after(() => restored.close());
  const authorized: ConstructionGrant[] = [];
  const next = new gateway.TypedConstruction(restored, {
    ...host, scope: { generation: 2, currentGeneration: () => 2, grants: authorized },
  });
  const fourth = pin('fourth');
  await assert.rejects(next.replay(third), { code: 'ACCESS_DENIED' });
  await assert.rejects(next.construct(save.method, args, fourth), { code: 'ACCESS_DENIED' });
  authorized.push(...structuredClone(grants));
  const replay = await next.replay(third);
  assert.equal(replay.status, 'valid');
  assert.deepEqual(replay.evidence, reply.result.evidence);
  const fresh = await next.construct(save.method, { ...args, hundredths: -4500 }, fourth);
  assert.equal((await next.registerChecked(fresh)).status, 'committed');
  const store = new TypedGraph(restored);
  assert.equal(store.read(third).fields[4].input.value, 1250);
  assert.equal(store.read(fourth).fields[4].input.value, -4500);
  assert.deepEqual(store.dependenciesOf(fourth), [graph.crystal]);
});

test('an out-of-range positive example cannot mint a constructor', async t => {
  const { service, changes } = fixture(t);
  const initial = changes();
  const result = await service.confirmType(service.proposeType([m3]), save);
  assert.equal(result.status, 'invalid');
  assert.equal(result.diagnostics[0].code, 'OUT_OF_RANGE');
  assert.equal(changes(), initial);
});

for (const change of ['draft', 'source', 'crystal', 'competing proposal', 'grant', 'write', 'discard']) {
  test('confirmation rechecks authority and freshness after Lean starts: ' + change, async t => {
    const { service, store, state, grants, add } = fixture(t);
    const preview = service.proposeType([m1, m2]);
    const result = service.confirmType(preview, save);
    if (change === 'draft') state.draft.version++;
    if (change === 'source') add({ ...example(1), origin: origin(pin('M2', '2')) });
    if (change === 'crystal') store.compose({ pin: pin('7', '3'), content: text, expectedHead: '2' });
    if (change === 'competing proposal') service.proposeType([m1]);
    if (change === 'grant') grants.splice(1, 1);
    if (change === 'write') state.blocked = save.definition.id;
    if (change === 'discard') service.discardType(preview);
    assert.equal((await result).status, ['grant', 'write', 'discard'].includes(change) ? 'denied' : 'stale');
    assert.equal(store.head(save.definition), undefined);
    assert.equal(store.head(save.method), undefined);
  });
}

test('the preview already guards document, dependencies and authorization generation', async t => {
  const { service, state, store, changes } = fixture(t);
  const preview = service.proposeType([m1]);
  store.compose({ pin: pin('document', '2'), content: text, expectedHead: '1' });
  const initial = changes();
  assert.equal((await service.confirmType(preview, save)).status, 'stale');
  state.draft.document = pin('document', '2');
  const second = service.proposeType([m1]);
  state.generation++;
  assert.equal((await service.confirmType(second, save)).status, 'denied');
  assert.equal(changes(), initial);
});

test('definition and constructor are atomic if storage refuses the second insert', async t => {
  const { service, store, db } = fixture(t);
  db.sqlExec("CREATE TRIGGER fail_method BEFORE INSERT ON typed_revisions WHEN NEW.object_id='observe' BEGIN SELECT RAISE(ABORT,'stop'); END");
  await assert.rejects(service.confirmType(service.proposeType([m1]), save), /stop/);
  assert.equal(store.head(save.definition), undefined);
  assert.equal(store.head(save.method), undefined);
});

test('reference bindings are reverse-indexed and authorized again at construction and commit', async t => {
  const { service, grant, grants, store } = fixture(t);
  assert.equal((await service.confirmType(service.proposeType([m1, m2], choices), save)).status, 'committed');
  assert.deepEqual(store.usesOf(m1).filter(x => x.owner.id === save.definition.id).map(x => x.occurrenceId), ['atom']);
  grant(save.method);
  grant(save.definition);
  const args = { crystal: graph.crystal, hundredths: 500 };
  const reply = await service.construct(save.method, args, third);
  grants.shift();
  assert.equal((await service.registerChecked(reply)).status, 'denied');
  await assert.rejects(service.construct(save.method, args, third), { code: 'ACCESS_DENIED' });
  assert.equal(store.head(third), undefined);
});

test('changing just the binding policy cannot reuse a genuine measurement proof', async t => {
  const { service, grant, db, store } = fixture(t);
  const preview = service.proposeType([m1], { atom: 'keep' });
  assert.equal((await service.confirmType(preview, save)).status, 'committed');
  grant(save.method);
  grant(save.definition);
  const content = store.read(save.definition);
  assert.equal(content?.kind, 'record');
  const atom = content.fields.find(f => f.occurrenceId === 'atom')!;
  atom.roleId = 'reference';
  atom.input = { v: 1, kind: 'ref', ...origin(m1) };
  db.sqlExec('UPDATE typed_revisions SET content_json=? WHERE object_id=?', [JSON.stringify(content), save.definition.id]);
  await assert.rejects(service.construct(save.method, { crystal: graph.crystal, hundredths: 500 }, third),
    { code: 'EVIDENCE_MISMATCH' });
  assert.equal(store.head(third), undefined);
});

test('a persisted constructor can target a different authorized crystal and rejects a late method change', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'typed-abstraction-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'synthetic.sqlite');
  const { service, grant, db, host, state } = fixture(t, path);
  assert.equal((await service.confirmType(service.proposeType([m1, m2]), save)).status, 'committed');
  grant(save.method);
  grant(save.definition);
  db.close();
  const reopened = new DbKernel({ path });
  t.after(() => reopened.close());
  const next = new gateway.TypedConstruction(reopened, host);
  const store = new TypedGraph(reopened);
  state.draft.expected.crystal = pin('8');
  const args = { crystal: pin('8'), atom: ['Z', 'Y', 'X', 'W'], hundredths: 0 };
  const reply = await next.construct(save.method, args, third);
  assert.equal(reply.result?.status, 'valid');
  assert.equal((await next.registerChecked(reply)).status, 'committed');
  assert.deepEqual(store.dependenciesOf(third), [pin('8')]);
  const record = store.read(third);
  assert.equal(record?.kind, 'record');
  assert.deepEqual(record.fields.map(f => f.input.kind === 'value' && f.input.value), ['Z', 'Y', 'X', 'W', 0, '0.01 degree']);
  const pending = next.construct(save.method, args, pin('late'));
  store.compose({ pin: { ...save.method, revision: '2' }, expectedHead: '1', content: text });
  assert.equal((await next.registerChecked(await pending)).status, 'stale');
  assert.equal(store.head(pin('late')), undefined);
});

test('a fixed crystal has a pin instead of a parameter and cannot be replaced by a hidden argument', async t => {
  const { service, grant, state } = fixture(t);
  const preview = service.proposeType([m1], { crystal: 'keep', atom: 'keep', hundredths: 'keep' });
  assert.deepEqual(preview.parameters, []);
  assert.deepEqual(preview.dependencies, [{ roleId: 'measurement', schema, bound: graph.crystal }]);
  assert.equal((await service.confirmType(preview, save)).status, 'committed');
  grant(save.method);
  grant(save.definition);
  state.draft.expected.crystal = pin('8');
  const hidden = Object.defineProperty({}, 'crystal', { value: pin('8') });
  await assert.rejects(service.construct(save.method, hidden, third), { code: 'INVALID_ARGUMENTS' });
  const mismatch = await service.construct(save.method, {}, third);
  assert.equal(mismatch.result?.diagnostics[0].code, 'TYPE_MISMATCH');
  assert.equal((await service.registerChecked(mismatch)).status, 'denied');
});

test('choice and argument getters never execute while decoding the request', async t => {
  const { service, grant } = fixture(t);
  let executed = false;
  const getter = () => { executed = true; return 'keep'; };
  const choice = Object.defineProperty({}, 'hundredths', { enumerable: true, get: getter });
  assert.throws(() => service.proposeType([m1], choice), { code: 'INVALID_CHOICE' });
  assert.equal((await service.confirmType(service.proposeType([m1], choices), save)).status, 'committed');
  grant(save.method);
  grant(save.definition);
  const args = Object.defineProperty({ crystal: graph.crystal }, 'hundredths', { enumerable: true, get: getter });
  await assert.rejects(service.construct(save.method, args, third), { code: 'INVALID_ARGUMENTS' });
  assert.equal(executed, false);
});

test('an unrelated grant for the same pin neither shadows nor replaces the required role', async t => {
  const { service, grants } = fixture(t);
  grants.unshift({ ...grants[0], roleId: 'other' });
  const preview = service.proposeType([m1]);
  assert.deepEqual(preview.examples, [m1]);
  grants.splice(1, 1);
  assert.equal((await service.confirmType(preview, save)).status, 'denied');
  assert.throws(() => service.proposeType([m1]), { code: 'ACCESS_DENIED' });
});

test('a partial grant for an unrelated role cannot shadow the reference inside a method', async t => {
  const { service, grant, grants } = fixture(t);
  assert.equal((await service.confirmType(service.proposeType([m1], choices), save)).status, 'committed');
  grant(save.method);
  grant(save.definition);
  grants.unshift({ ...grants[0], roleId: 'other', fields: ['field-1'] });
  const reply = await service.construct(save.method, { crystal: graph.crystal, hundredths: -5 }, third);
  assert.equal(reply.result?.status, 'valid');
});
