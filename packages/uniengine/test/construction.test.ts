import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { readMedium, type Pin } from '@uni/unidataset/medium';
import { DbKernel, TypedGraph } from '../dist/kernels/index.js';
import { TypedConstruction, type ConstructionGrant } from '../dist/gateway/index.js';
import { buildTypedViewsFixture } from '../../../scripts/workflow/typed-views.fixture.mjs';

const { graph, snapshots } = buildTypedViewsFixture();
const { content, schema } = snapshots.measurement;
const { before: m1, after: m5, name: alias } = graph.alias;
const pin = (id: string, revision = '1'): Pin => ({ workspace: 'sample', id, revision });
const origin = (target: Pin) => ({ target, selection: { kind: 'object' as const } });
const grant = (target: Pin, crystal = graph.crystal): ConstructionGrant => ({
  operation: 'read', origin: origin(target), schema, dependencies: [crystal],
  unit: '0.01 degree', label: 'angle', roleId: 'measurement',
});
const ownerGrant = (target: Pin): ConstructionGrant => ({
  operation: 'read', origin: origin(target), schema: graph.pair.schema, dependencies: [],
});
const document = pin('document');
const literal = { v: 1, kind: 'value', type: 'text', value: 'synthetic' } as const;
const saved = pin('confirmed');
const saveAs = { pin: saved, expectedHead: null };
const stale = { status: 'stale', code: 'STALE_INPUT' };

function fixture(t: TestContext, path = ':memory:') {
  const db = new DbKernel({ path });
  t.after(() => db.close());
  const store = new TypedGraph(db);
  const grants: ConstructionGrant[] = [];
  const state = {
    generation: 1, writable: true,
    draft: {
      id: 'draft-1', version: 1, document, roleId: 'measurement', path: ['sample', 'measurement'],
      expected: { schema, crystal: graph.crystal },
    },
  };
  const host = {
    scope: { generation: 1, currentGeneration: () => state.generation, grants },
    currentDraft: () => state.draft,
    canWrite: (target: Pin) => state.writable && target.workspace === 'sample',
  };
  const service = new TypedConstruction(db, host);
  for (const target of [pin('7'), graph.crystal, pin('8', '2'), document, schema]) {
    store.compose({ pin: target, expectedHead: store.head(target)?.revision ?? null, content: literal });
  }
  function add(target: Pin, dependency = graph.crystal, angle: unknown = -4500) {
    const value = structuredClone(content);
    value.fields[4].input = { ...value.fields[4].input, value: angle, type: typeof angle === 'string' ? 'text' : 'integer' };
    store.compose({ pin: target, content: readMedium(value), expectedHead: store.head(target)?.revision ?? null, dependencies: [dependency] });
  }
  for (const candidate of graph.candidates) {
    add(candidate.target, candidate.crystal, candidate.hundredths);
    grants.push(grant(candidate.target, candidate.crystal));
  }
  store.bindAlias(alias, m1);
  const count = () => db.sqlQuery('SELECT * FROM typed_checks').length;
  return { db, store, state, grants, service, host, add, count };
}

test('goal and graph shortlist respect role, exact schema and workspace, and retain field diagnostics', async t => {
  const logs = ['log', 'warn', 'error', 'info', 'debug'].map(key => t.mock.method(console, key, () => {}));
  const { service, add, grants, db } = fixture(t);
  const other = pin('8', '2');
  add(pin('M4'), other);
  add(pin('unauthorized-name'));
  add(pin('unauthorized-sentinel'), graph.crystal, 'UNAUTHORIZED_SENTINEL');
  add(pin('other-role'));
  add(pin('bad-angle'), graph.crystal, '007');
  grants.push(grant(pin('M4'), other), { ...grant(pin('other-role')), roleId: 'ignored' },
    grant(pin('bad-angle')), { ...grant(pin('wrong-schema')), schema: pin('Torsion', '2') });
  assert.deepEqual(service.openGoal().goals, [
    { path: ['sample', 'measurement'], expected: { schema, crystal: graph.crystal } },
  ]);
  const results = await service.candidates();
  assert.deepEqual(results.map(x => [x.pin.id, x.status]), [
    ['M1', 'valid'], ['M2', 'invalid'], ['M3', 'invalid'], ['bad-angle', 'invalid'],
  ]);
  assert.match(results[0].reason, /7@2/);
  assert.deepEqual(results.slice(1).map(x => [x.diagnostics[0].code, x.diagnostics[0].path]), [
    ['TYPE_MISMATCH', ['sample', 'measurement', 'crystal']],
    ['OUT_OF_RANGE', ['sample', 'measurement', 'hundredths']],
    ['TYPE_MISMATCH', ['sample', 'measurement', 'hundredths']],
  ]);
  assert.doesNotMatch(JSON.stringify(results), /unauthorized-name|other-role|wrong-schema/);
  for (const name of ['unauthorized-name', 'unauthorized-sentinel', 'other-role', 'M4']) {
    await assert.rejects(service.check(pin(name)), err => !String((err as Error).message).includes('SENTINEL') &&
      (err as { code?: string }).code === 'ACCESS_DENIED');
  }
  // The ungranted value never reaches Lean, diagnostics, stored checks or the console.
  assert.doesNotMatch(JSON.stringify(results), /SENTINEL/);
  assert.doesNotMatch(JSON.stringify(db.sqlQuery('SELECT * FROM typed_checks')), /SENTINEL/);
  assert.ok(logs.every(log => log.mock.callCount() === 0));
});

test('candidate identity survives equal labels, historical pins and equal values', async t => {
  const { service, add, grants } = fixture(t);
  const newer = pin('M1', '2');
  add(newer);
  add(m5);
  grants.splice(1, 2, grant(newer), grant(m5));
  const rows = await service.candidates();
  assert.deepEqual(rows.map(x => [x.label, x.pin]), [['angle', m1], ['angle', newer], ['angle', m5]]);
  assert.deepEqual((await service.candidates(newer)).map(x => x.pin), [newer]);
});

test('G3 rejects partial grants and a generation change during discovery with no partial list', async t => {
  const { service, grants, state } = fixture(t);
  grants[0].fields = ['field-4'];
  await assert.rejects(service.check(m1), { code: 'ACCESS_DENIED' });
  delete grants[0].fields;
  const discovery = service.candidates();
  state.generation++;
  await assert.rejects(discovery, { code: 'ACCESS_REVOKED' });
});

for (const change of ['crystal', 'schema', 'document', 'draft id', 'draft version', 'candidate', 'alias', 'output']) {
  test('registration discards a late check after changing ' + change, async t => {
    const { service, state, store, count, add } = fixture(t);
    const pending = service.check(m1, { alias, saveAs });
    if (change === 'draft id') state.draft.id = 'another';
    if (change === 'draft version') state.draft.version++;
    if (change === 'candidate') add(pin('M1', '2'));
    if (change === 'alias') {
      add(m5);
      store.bindAlias(alias, m5);
      store.bindAlias(alias, m1);
    }
    if (change === 'output') add(pin('confirmed', 'other'));
    if (['crystal', 'schema', 'document'].includes(change)) {
      const base = change === 'schema' ? schema : change === 'document' ? document : graph.crystal;
      store.compose({ pin: pin(base.id, 'next'), expectedHead: base.revision, content: literal });
    }
    const reply = await pending;
    assert.equal(reply.result?.status, 'valid');
    assert.deepEqual(await service.registerChecked(reply), stale);
    assert.equal(count(), 0);
    assert.equal(store.read(saved), undefined);
  });
}

test('an expired grant cannot disclose a pending result or authorize a commit', async t => {
  const { service, state, store, count } = fixture(t);
  const pending = service.check(m1, { saveAs });
  state.generation++;
  const reply = await pending;
  assert.equal(reply.result, null);
  assert.equal((await service.registerChecked(reply)).status, 'denied');
  assert.equal(count(), 0);
  assert.equal(store.head(saved), undefined);
});

test('only a live server reply can commit once, even across identical requests', async t => {
  const { service, count, store, host, db } = fixture(t);
  const prior = await service.check(m1);
  const latest = await service.check(m1);
  assert.deepEqual(await service.registerChecked(prior), stale);
  assert.equal((await service.registerChecked(structuredClone(latest))).status, 'denied');
  assert.equal((await service.registerChecked({ ...latest, requestId: prior.requestId })).status, 'denied');
  assert.equal((await new TypedConstruction(db, host).registerChecked(latest)).status, 'denied');
  assert.equal(count(), 0);
  store.bindAlias('unused', m1);
  const receipt = await service.registerChecked(latest);
  assert.equal(receipt.status, 'committed');
  assert.deepEqual([receipt.pin, receipt.requestId], [m1, latest.requestId]);
  assert.equal((await service.registerChecked(latest)).status, 'denied');
  assert.equal(count(), 1);
});

test('invalid, cancelled and unauthorized checks cannot become evidence or revisions', async t => {
  const { service, count, state, store } = fixture(t);
  const invalid = await service.check(pin('M3'), { saveAs });
  assert.equal(invalid.result?.status, 'invalid');
  const forged = JSON.parse(JSON.stringify({ ...invalid, result: { status: 'valid' } }));
  assert.equal((await service.registerChecked(forged)).status, 'denied');
  assert.equal((await service.registerChecked(invalid)).status, 'denied');
  const cancelled = await service.check(m1, { saveAs, signal: AbortSignal.abort() });
  assert.equal(cancelled.result?.status, 'unavailable');
  assert.equal((await service.registerChecked(cancelled)).status, 'denied');
  const pending = await service.check(m1, { saveAs });
  state.writable = false;
  assert.equal((await service.registerChecked(pending)).status, 'denied');
  assert.equal(count(), 0);
  assert.equal(store.head(saved), undefined);
});

test('the revision and its evidence roll back together on a failed insert', async t => {
  const { service, count, db, store } = fixture(t);
  const reply = await service.check(m1, { saveAs });
  db.sqlExec("CREATE TRIGGER fail_proof BEFORE INSERT ON typed_checks BEGIN SELECT RAISE(ABORT, 'stop'); END");
  await assert.rejects(service.registerChecked(reply), /stop/);
  assert.equal(count(), 0);
  assert.equal(store.read(saved), undefined);
  assert.equal(store.head(saved), undefined);
});

test('a saved, independently pinned instance replays after reopen and requires fresh read access', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'construction-'));
  const path = join(dir, 'db.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { service, host, db, grants, store, state } = fixture(t, path);
  const reply = await service.check(m1, { saveAs });
  assert.equal((await service.registerChecked(reply)).status, 'committed');
  assert.deepEqual(store.read(saved), content);
  assert.deepEqual(store.dependenciesOf(saved), [graph.crystal]);
  db.close();
  const next = new DbKernel({ path });
  t.after(() => next.close());
  const reopened = new TypedConstruction(next, host);
  await assert.rejects(reopened.replay(saved), { code: 'ACCESS_DENIED' });
  grants.push(grant(saved));
  const result = await reopened.replay(saved);
  assert.equal(result.status, 'valid');
  assert.equal(reply.result?.status, 'valid');
  assert.deepEqual(result.evidence, reply.result.evidence);
  assert.deepEqual(result.evidence.origin, origin(saved));
  assert.equal(result.evidence.toolchain, 'leanprover/lean4:v4.36.0');
  state.generation++;
  await assert.rejects(reopened.replay(saved), { code: 'ACCESS_REVOKED' });
});

test('reuse and explicit upgrade preserve both old positions and exclude ungranted owners', async t => {
  const { service, grants, store, add, state } = fixture(t);
  const owner = pin('comparison');
  const updated = pin('comparison', '2');
  const next = pin('M1', '2');
  assert.throws(() => service.reuse(owner, graph.pair), { code: 'UNCHECKED' });
  assert.equal((await service.registerChecked(await service.check(m1))).status, 'committed');
  service.reuse(owner, graph.pair);
  store.compose({ pin: pin('private-owner'), expectedHead: null, content: readMedium(graph.pair) });
  assert.deepEqual(service.impacts(m1), []);
  grants.push(ownerGrant(owner));
  assert.deepEqual(service.impacts(m1).map(x => [x.owner, x.occurrenceId, x.role]), [
    [owner, 'a', 'reference'], [owner, 'b', 'current'],
  ]);
  add(next, graph.crystal, -4600);
  grants.push(grant(next));
  assert.throws(() => service.upgrade(owner, 'b', next, '2'), { code: 'UNCHECKED' });
  assert.equal((await service.registerChecked(await service.check(next))).status, 'committed');
  service.upgrade(owner, 'b', next, '2');
  grants.push(ownerGrant(updated));
  assert.deepEqual(store.read(owner), graph.pair);
  const record = store.read(updated);
  assert.equal(record?.kind, 'record');
  assert.deepEqual(record.fields.map(x => x.input.kind === 'ref' && x.input.target), [m1, next]);
  assert.deepEqual(service.impacts(m1).map(x => x.occurrenceId), ['a']);
  assert.deepEqual(service.impacts(next).map(x => x.occurrenceId), ['b']);
  assert.equal((await service.replay(m1)).status, 'valid');
  state.generation++;
  assert.throws(() => service.impacts(next), { code: 'ACCESS_REVOKED' });
  assert.throws(() => service.reuse(pin('new'), graph.pair), { code: 'ACCESS_REVOKED' });
});

test('a draft based on a displaced document cannot publish a newly checked result', async t => {
  const { service, store, count } = fixture(t);
  store.compose({ pin: pin('document', 'other'), content: literal, expectedHead: document.revision });
  const reply = await service.check(m1, { saveAs });
  assert.deepEqual(await service.registerChecked(reply), stale);
  assert.equal(count(), 0);
  assert.equal(store.head(saved), undefined);
});

test('a target head that only became current mid-check cannot satisfy the original precondition', async t => {
  const { service, add, store } = fixture(t);
  const pending = service.check(m1, { saveAs: { pin: saved, expectedHead: 'other' } });
  add(pin('confirmed', 'other'));
  assert.deepEqual(await service.registerChecked(await pending), stale);
  assert.equal(store.read(saved), undefined);
});

test('a malformed owner grant cannot reveal a use or authorize an upgrade', async t => {
  const { service, grants, store, add } = fixture(t);
  const owner = pin('comparison');
  const next = pin('M1', '2');
  assert.equal((await service.registerChecked(await service.check(m1))).status, 'committed');
  service.reuse(owner, graph.pair);
  add(next);
  grants.push(grant(next), { ...ownerGrant(owner), dependencies: [graph.crystal] });
  assert.equal((await service.registerChecked(await service.check(next))).status, 'committed');
  assert.deepEqual(service.impacts(m1), []);
  assert.throws(() => service.upgrade(owner, 'a', next, '2'), { code: 'ACCESS_DENIED' });
  assert.deepEqual(store.head(owner), owner);
});

test('replacing fields of the actual reply and revoking access after Lean both prevent registration', async t => {
  const { service, count, state } = fixture(t);
  const reply = await service.check(m1);
  assert.equal(reply.result?.status, 'valid');
  Object.assign(reply.result.evidence.dependencies[0], { revision: 'new' });
  assert.equal((await service.registerChecked(reply)).status, 'denied');
  const second = await service.check(m1);
  state.generation++;
  assert.equal((await service.registerChecked(second)).status, 'denied');
  assert.equal(count(), 0);
});

test('reuse and upgrades verify persisted evidence digests before trusting a checked pin', async t => {
  const { db, store, service, add, grants } = fixture(t);
  const owner = pin('comparison');
  const next = pin('M1', '2');
  const reply = await service.check(m1);
  await service.registerChecked(reply);
  service.reuse(owner, graph.pair);
  add(next);
  grants.push(ownerGrant(owner), grant(next));
  await service.registerChecked(await service.check(next));
  const [row] = db.sqlQuery<{ proof_json: string }>('SELECT proof_json FROM typed_checks WHERE request_id=?', [reply.requestId]);
  for (const field of ['inputDigest', 'policyDigest', 'moduleDigest', 'dependencies']) {
    const altered = JSON.parse(row.proof_json);
    altered.evidence[field] = 'changed';
    db.sqlExec('UPDATE typed_checks SET proof_json=? WHERE request_id=?', [JSON.stringify(altered), reply.requestId]);
    assert.throws(() => service.reuse(pin('new'), graph.pair), { code: 'EVIDENCE_MISMATCH' });
    assert.throws(() => service.upgrade(owner, 'b', next, '2'), { code: 'EVIDENCE_MISMATCH' });
    await assert.rejects(service.replay(m1), { code: 'EVIDENCE_MISMATCH' });
  }
  assert.equal(store.head(pin('new')), undefined);
  assert.deepEqual(store.head(owner), owner);
});

test('a document revision that only appears during Lean cannot become a draft baseline', async t => {
  const { service, store, state } = fixture(t);
  state.draft.document = pin('document', 'next');
  const pending = service.check(m1, { saveAs });
  store.compose({ pin: state.draft.document, content: literal, expectedHead: document.revision });
  assert.deepEqual(await service.registerChecked(await pending), stale);
  assert.equal(store.read(saved), undefined);
});
