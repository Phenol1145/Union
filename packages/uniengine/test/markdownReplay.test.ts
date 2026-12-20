import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createEngineKernels, materializeCategorizedFile, UniGateway, UniditSidecarEngine,
  type EngineKernels,
} from '../dist/index.js';

const source = '# Topics\n\n## Note\nOriginal [[Other]] [@book].\n\n## Next\nKeep this section.\n';

function temporary(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'union-markdown-replay-'));
  const workspaceRoot = join(root, 'workspace');
  mkdirSync(workspaceRoot);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, workspaceRoot, dbPath: join(root, 'test.sqlite') };
}

function state(k: EngineKernels) {
  return ['nodes', 'edges', 'pointer_aliases', 'kv_meta'].map(table =>
    k.db.sqlQuery('SELECT * FROM ' + table + ' ORDER BY 1'));
}

test('replaying a Markdown graph keeps identities and hash lookups stable across reopen', t => {
  const options = temporary(t);
  let k = createEngineKernels(options);
  t.after(() => k.dispose());
  k.vault.writeTextAtomic('src.md', source);
  const apply = () => materializeCategorizedFile(k.vault, k.pointer, 'src.md');
  const first = apply();
  assert.ok(first.nodeCount > 2 && first.edgeCount > 2);
  const original = state(k);
  apply();
  k.dispose();
  k = createEngineKernels(options);
  const again = apply();
  assert.deepEqual(state(k), original);
  assert.deepEqual(again.decomposed, first.decomposed);

  // Replacing one graph should leave no stale rows in SQLite or either hash index.
  const oldIds = first.decomposed.members.map(m => m.node.id);
  k.vault.writeTextAtomic('src.md', '# Replacement\nCompletely new.\n');
  const next = apply();
  assert.equal(next.filePointerId, first.filePointerId);
  assert.equal(next.decomposed.root.contentHash, k.vault.computeFileHash('src.md'));
  for (const { node } of first.decomposed.members) {
    assert.equal(k.pointer.getNode(node.id), null);
    assert.ok(!k.pointer.findByCanonicalHash(node.canonicalHash!).some(n => oldIds.includes(n.id)));
    assert.deepEqual(k.db.sqlQuery('SELECT id FROM nodes WHERE content_hash = ?', [node.contentHash]), []);
  }
  assert.equal(k.db.sqlQuery('SELECT id FROM edges').length, next.nodeCount + next.edgeCount + 1);
  assert.deepEqual(k.db.sqlQuery('PRAGMA foreign_key_check'), []);
  assert.deepEqual(k.db.sqlQuery('PRAGMA integrity_check').map(row => row.integrity_check), ['ok']);
});

test('legacy graphs without receipts require an exact, unambiguous match before adoption', t => {
  const k = createEngineKernels(temporary(t));
  t.after(() => k.dispose());
  const { db, vault, pointer } = k;
  const apply = () => materializeCategorizedFile(vault, pointer, 'src.md');
  vault.writeTextAtomic('src.md', source);
  const first = apply();
  const { members, internalEdges } = first.decomposed;
  const external = pointer.createAtom({ kind: 'review', label: 'Existing review' });
  const review = pointer.link(external.id, members[0].node.id, 'REVIEW');
  const dropReceipt = () => db.sqlExec('DELETE FROM kv_meta WHERE key = ?',
    ['categorized-graph:v1:' + first.filePointerId]);
  assert.equal(dropReceipt().changes, 1);
  const initial = state(k).slice(0, 3);
  assert.deepEqual(apply().decomposed, first.decomposed);
  assert.deepEqual(state(k).slice(0, 3), initial);
  assert.equal(dropReceipt().changes, 1);

  // Even if all member hashes match, a different topology is not safe to retire.
  const custom = internalEdges[0].id;
  db.sqlExec("UPDATE edges SET rel_type = 'CUSTOM' WHERE id = ?", [custom]);
  const rebuilt = apply();
  assert.ok(rebuilt.decomposed.internalEdges.some(e => e.id === custom && e.relType === 'CUSTOM'));
  vault.writeTextAtomic('src.md', '# Replacement\nDifferent content.\n');
  apply();
  for (const id of [custom, review.id]) {
    assert.equal(db.sqlQuery('SELECT id FROM edges WHERE id = ?', [id]).length, 1);
  }
  for (const m of members) assert.ok(pointer.getNode(m.node.id));
});

test('replacing a graph preserves user members, scoped links, aliases and edited nodes', t => {
  const k = createEngineKernels(temporary(t));
  t.after(() => k.dispose());
  const { vault, pointer, db } = k;
  vault.writeTextAtomic('src.md', source);
  vault.syncVaultToPointers();
  const file = pointer.resolve('vault://src.md')!;
  const manual = pointer.createAtom({ kind: 'doc.section', label: 'User section' });
  const membership = pointer.link(file.id, manual.id, 'CONTAINS');
  const apply = () => materializeCategorizedFile(vault, pointer, 'src.md');
  const first = apply();
  const generated = first.decomposed.members.filter(m => m.node.id !== manual.id);
  const [linked, aliased, edited, external, scoped, shelved] = generated.map(m => m.node);
  const review = pointer.link(manual.id, linked.id, 'REVIEW', {}, { scopePointerId: file.id });
  const citation = pointer.link(external.id, manual.id, 'CITES');
  const scopedLink = pointer.link(manual.id, file.id, 'ANNOTATES', {}, { scopePointerId: scoped.id });
  new UniditSidecarEngine(k).stageShelf({ kind: shelved.kind, label: shelved.label, pointerId: shelved.id });
  pointer.bindAlias(aliased.id, 'my://note');
  pointer.updateNode(edited.id, { label: 'Human correction' });

  vault.writeTextAtomic('src.md', '# Replacement\nCompletely new.\n');
  apply();
  const after = state(k);
  apply();
  assert.deepEqual(state(k), after);
  assert.ok(pointer.getNode(scoped.id));
  assert.ok(pointer.getNode(shelved.id));
  for (const edge of [membership, review, citation, scopedLink]) {
    assert.equal(db.sqlQuery('SELECT id FROM edges WHERE id = ?', [edge.id]).length, 1);
  }
  assert.equal(pointer.resolve('my://note')?.id, aliased.id);
  assert.equal(pointer.getNode(edited.id)?.label, 'Human correction');
  assert.equal(pointer.getNode(manual.id)?.label, 'User section');
  assert.equal(pointer.getNode(generated.at(-1)!.node.id), null);
});

test('a replacement may link directly to a pointer from its preceding graph', t => {
  const k = createEngineKernels(temporary(t));
  t.after(() => k.dispose());
  k.vault.writeTextAtomic('src.md', source);
  const apply = () => materializeCategorizedFile(k.vault, k.pointer, 'src.md');
  const id = apply().decomposed.members[0].node.id;
  k.vault.writeTextAtomic('src.md', '# Previous version\n[[' + id + ']]\n');
  const next = apply();
  assert.ok(k.pointer.getNode(id));
  assert.ok(next.decomposed.internalEdges.some(e => e.relType === 'LINKS_TO' && e.dstId === id));
  assert.deepEqual(apply().decomposed, next.decomposed);
});

test('a failed graph refresh rolls back old members, edges, hashes and ownership', t => {
  const k = createEngineKernels(temporary(t));
  t.after(() => k.dispose());
  k.vault.writeTextAtomic('src.md', source);
  const apply = () => materializeCategorizedFile(k.vault, k.pointer, 'src.md');
  apply();
  const prior = state(k);
  k.vault.writeTextAtomic('src.md', '# New\nChanged.\n');
  k.db.sqlExec("CREATE TEMP TRIGGER reject_materialize BEFORE INSERT ON nodes BEGIN SELECT RAISE(ABORT, 'injected'); END");
  assert.throws(apply, /injected/);
  assert.deepEqual(state(k), prior);
  k.db.sqlExec('DROP TRIGGER reject_materialize');
  assert.equal(apply().decomposed.root.contentHash, k.vault.computeFileHash('src.md'));
});

function bind(u: UniditSidecarEngine, heading = 'Note') {
  return u.bind({
    srcVaultRelPath: 'src.md', heading: 'Topics > ' + heading, dstRelPath: 'draft.md',
    anchorMode: 'slot', policy: 'two-way-lens', slotId: heading,
  }).binding;
}

test('a direct edit leaves the old draft stale and a blind push cannot undo the edit', async t => {
  const { root, workspaceRoot, dbPath } = temporary(t);
  const gateway = await UniGateway.createDefault({
    workspaceRoot, kernelsDbPath: dbPath, materialsRoot: join(root, 'materials'),
    productRoot: join(root, 'product'), registryPath: join(root, 'registry.json'),
  });
  t.after(async () => { await gateway.dispose(); });
  const { vault } = gateway.services.kernels!;
  const u = gateway.services.unidit!;
  vault.writeTextAtomic('src.md', source);
  const b = bind(u);
  const other = bind(u, 'Next');
  const before = vault.readText('draft.md');
  const scope = { bindingId: b.id };
  const direct = u.pushBack({ ...scope, editedFragment: '## Note\nNew source.' });
  assert.equal(direct.applied, true);
  assert.equal(direct.binding.status, 'stale');
  assert.equal(direct.binding.snapshotId, b.snapshotId);
  assert.equal(vault.readText('draft.md'), before);
  assert.equal(u.checkStale(scope).staleCount, 1);
  const after = vault.readText('src.md');
  assert.match(after, /New source/);
  const reply = await gateway.handle({ id: 'retry', ns: 'unidit', method: 'pushBack', params: scope });
  assert.equal(reply.ok, false);
  assert.equal(reply.error?.code, 'CONFLICT');
  assert.equal(vault.readText('src.md'), after);
  assert.equal(vault.readText('draft.md'), before);
  assert.equal(u.sync(scope).syncedCount, 1);
  assert.match(vault.readText('draft.md'), /New source/);
  assert.match(vault.readText('draft.md'), /Keep this section/);
  assert.equal(u.checkStale(scope).cleanCount, 1);
  assert.deepEqual(u.store.getBinding(other.id), other);
});

test('edited stale drafts and live source survive both push and sync, including after reopen', t => {
  const options = temporary(t);
  let k = createEngineKernels(options);
  t.after(() => k.dispose());
  k.vault.writeTextAtomic('src.md', source);
  let u = new UniditSidecarEngine(k);
  const b = bind(u);
  const scope = { bindingId: b.id };
  u.pushBack({ ...scope, editedFragment: '## Note\nDirect change.' });
  const draft = k.vault.readText('draft.md').replace('Original', 'Local change');
  k.vault.writeTextAtomic('draft.md', draft);
  const live = k.vault.readText('src.md');
  k.dispose();
  k = createEngineKernels(options);
  u = new UniditSidecarEngine(k);
  const beforePreview = state(k);
  assert.throws(() => u.pushBack({ ...scope, dryRun: true }), /冲突/);
  assert.deepEqual(state(k), beforePreview);
  assert.throws(() => u.pushBack(scope), /冲突/);
  assert.equal(u.store.getBinding(b.id)?.status, 'conflict');
  assert.equal(u.sync(scope).conflictCount, 1);
  assert.equal(u.checkStale(scope).conflictCount, 1);
  assert.equal(u.store.getBinding(b.id)?.snapshotId, b.snapshotId);
  assert.equal(k.vault.readText('src.md'), live);
  assert.equal(k.vault.readText('draft.md'), draft);
});

test('a saved local edit may be pushed when the source version still matches', t => {
  const k = createEngineKernels(temporary(t));
  t.after(() => k.dispose());
  k.vault.writeTextAtomic('src.md', source);
  const u = new UniditSidecarEngine(k);
  const b = bind(u);
  const scope = { bindingId: b.id };
  const draft = k.vault.readText('draft.md').replace('Original', 'Local change');
  k.vault.writeTextAtomic('draft.md', draft);
  assert.throws(() => u.pushBack({ ...scope, editedFragment: '## Note\nDifferent edit.' }), /冲突/);
  assert.equal(k.vault.readText('src.md'), source);
  assert.equal(k.vault.readText('draft.md'), draft);
  assert.equal(u.sync(scope).skippedCount, 1);
  assert.equal(k.vault.readText('draft.md'), draft);
  assert.equal(u.pushBack(scope).binding.status, 'clean');
  assert.match(k.vault.readText('src.md'), /Local change/);
  assert.equal(u.checkStale(scope).cleanCount, 1);
});

test('a rejected push never downgrades a pinned binding when the source has changed', t => {
  const k = createEngineKernels(temporary(t));
  t.after(() => k.dispose());
  k.vault.writeTextAtomic('src.md', source);
  const u = new UniditSidecarEngine(k);
  const scope = { bindingId: bind(u).id };
  const pinned = u.updatePolicy({ ...scope, policy: 'pinned' });
  k.vault.writeTextAtomic('src.md', source.replace('Original', 'Revised'));
  assert.throws(() => u.pushBack(scope), /two-way-lens/);
  assert.deepEqual(u.store.getBinding(pinned.id), pinned);
});
