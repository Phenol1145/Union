import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngineKernels, TypedRollout, UniditSidecarEngine } from '../dist/index.js';
import { UniGateway } from '../dist/gateway/index.js';
import { startUniEngineServer } from '../dist/gateway/server.js';
import { buildTypedViewsFixture } from '../../../scripts/workflow/typed-views.fixture.mjs';

const umt = 'UniMap/node-types.umt';
const ud = 'UniDit/types/sample.ud';
const sample = { id: 'sample', name: '记录', slots: [{ role: 'title', label: '标题', targetType: 'text', multiplicity: 'one' }] };
const sibling = { id: 'other', name: '其他', slots: [], extension: ['keep'] };
const catalog = (types = [sample]) => ({ kind: 'unimap.types', version: 1, theme: 'custom', types });
const request = { requestId: 'save-1', generation: 5 };
const save = (state, type = sample) => ({
  ...request, workspace: state.workspace, typeId: type.id, type, revision: state.revisions[type.id] ?? 'new',
});
const retry = ({ workspace, revision, typeId }) => ({ ...request, requestId: 'retry-1', workspace, revision, typeId });

const entityViews = [
  { id: 'formula', label: '公式', kind: 'math', role: 'title' },
  { id: 'summary', label: '说明', kind: 'markdown' },
  { id: 'plain', label: '原文', kind: 'source' },
  { id: 'cpp', label: '代码', kind: 'code', language: 'c++' },
  { id: 'grid', label: '表格', kind: 'table' },
];

function workspace(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'shared-type-editor-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function open(t: TestContext, root = workspace(t), scope?) {
  const kernels = createEngineKernels({ vaultRoot: root, dbPath: join(root, '.unimap', 'kernels.db') });
  const engine = new UniditSidecarEngine(kernels, { editorScope: scope });
  t.after(() => kernels.dispose());
  return { ...kernels, engine, editor: engine.editor, root };
}

test('ordered .umt views survive reopen without replacing logical fields or their source', t => {
  const { editor, root, pointer, vault, engine, dispose } = open(t);
  const input = { kind: 'value', value: '\\frac{x}{y} & <original>' };
  const type = { ...sample, extension: { keep: true }, slots: [{ ...sample.slots[0], input }] };
  const initial = editor.save(save(editor.get(), type));
  const read = revision => pointer.typed.read({ workspace: root, id: 'unidit.type:sample', revision });
  const before = read(initial.revision);
  const neutral = vault.readText(ud);
  const updated = editor.save({ ...save(initial, { ...type, entityViews }), requestId: 'views' });
  assert.equal(updated.status, 'saved');
  assert.deepEqual(JSON.parse(vault.readText(umt)).types[0].entityViews, entityViews);
  assert.deepEqual(read(updated.revision).fields, before.fields);
  assert.equal(vault.readText(ud), neutral);
  assert.equal('entityViews' in engine.types.getType('sample'), false);
  dispose();
  const reopened = open(t, root);
  const current = reopened.editor.get();
  const entry = current.config.types.find(t => t.id === sample.id);
  assert.deepEqual(entry.entityViews, entityViews);
  assert.deepEqual(entry.slots[0].input, input);
  assert.deepEqual(entry.extension, { keep: true });
  const legacy = reopened.editor.save({ ...save(current, type), requestId: 'legacy' });
  assert.deepEqual(legacy.config.types.find(t => t.id === sample.id).entityViews, entityViews);
  assert.throws(() => reopened.editor.save({
    ...save(legacy, { ...type, slots: [] }), requestId: 'dangling',
  }), /显示/);
  const cleared = reopened.editor.save({ ...save(legacy, { ...type, entityViews: [] }), requestId: 'clear' });
  assert.equal(cleared.status, 'saved');
  assert.deepEqual(JSON.parse(reopened.vault.readText(umt)).types[0].entityViews, []);
  assert.equal(reopened.vault.readText(ud), neutral);
});

test('invalid entity views cannot publish, inject rendering code or refer to a missing field', t => {
  const { editor, engine, vault } = open(t);
  const state = editor.get();
  const one = entityViews[0];
  const valid = Array.from({ length: 16 }, (_, i) => ({
    id: 'a'.repeat(46) + String(i), label: '📚'.repeat(46) + String(i), kind: 'code',
  }));
  for (const invalid of [
    null, {}, 'html', [null], [false], [one, { ...one, label: '其他' }], [one, { ...one, id: 'new' }],
    [...valid, { id: 'extra', label: '超限', kind: 'code' }],
    ...[
      { id: '1abc' }, { id: 'a'.repeat(49) }, { id: 'Upper' }, { id: null }, { id: 'a b' },
      { label: '' }, { label: ' 公式' }, { label: '公式 ' }, { label: '项'.repeat(49) },
      { role: '' }, { role: 'sorry' }, { role: 'missing' }, { role: null }, { kind: 'html' },
      { language: 'cpp' }, { kind: 'code', language: '' }, { kind: 'code', language: 'a'.repeat(33) },
      { kind: 'code', language: 'x<script>' }, { kind: 'code', language: 123 },
      { html: '<b>payload</b>' }, { source: 'replaced' }, { template: '{{untrusted}}' },
    ].map(patch => [{ ...one, ...patch }]),
  ]) {
    assert.throws(() => editor.save(save(state, { ...sample, entityViews: invalid })), /显示/, JSON.stringify(invalid));
  }
  assert.equal(engine.types.getType(sample.id), null);
  assert.equal(vault.exists(umt), false);
  assert.equal(vault.exists(ud), false);
  const accepted = editor.save(save(state, { ...sample, entityViews: valid }));
  assert.equal(accepted.status, 'saved');
  assert.deepEqual(JSON.parse(vault.readText(umt)).types[0].entityViews, valid);
});

test('legacy .umt updates and re-projection preserve views but cannot import stale bindings', t => {
  const { engine, vault } = open(t);
  engine.upsertType({ type: sample });
  const entry = { ...sample, entityViews };
  const write = type => engine.saveUmtConfig({ config: catalog([type]) });
  write(entry);
  assert.deepEqual(engine.getUmtConfig().config.types[0].entityViews, entityViews);
  write(sample);
  assert.deepEqual(engine.getUmtConfig().config.types[0].entityViews, entityViews);
  const projected = engine.projectType({ typeId: sample.id, target: 'umt', writeToWorkspace: true });
  assert.deepEqual(projected.artifact.entityViews, entityViews);
  const raw = vault.readText(umt);
  assert.deepEqual(JSON.parse(raw).types[0].entityViews, entityViews);
  const bad = { ...entry, slots: [] };
  assert.throws(() => write(bad), /显示/);
  assert.throws(() => engine.extractType({ source: 'umt', payload: bad, save: true }), /显示/);
  assert.equal(vault.readText(umt), raw);
  assert.equal(engine.types.getType(sample.id).slots[0].role, 'title');
  write({ ...sample, entityViews: [] });
  assert.deepEqual(engine.getUmtConfig().config.types[0].entityViews, []);
});

test('views found in a neutral .ud trigger a conflict and leave its bytes intact', t => {
  const { editor, vault } = open(t);
  const text = JSON.stringify({ ...sample, kind: 'unidit.type', version: 1, entityViews });
  vault.writeTextAtomic(ud, text);
  const state = editor.get();
  assert.ok(state.diagnostics[sample.id]);
  assert.equal(editor.save(save(state)).status, 'conflict');
  assert.equal(vault.readText(ud), text);
  assert.equal(vault.exists(umt), false);
});

test('editor reads the union of .ud, .umt and registry without initializing absent files', t => {
  const { editor, vault, root } = open(t);
  assert.ok(editor, 'shared editor should be registered on the sidecar');
  assert.equal(editor.get().workspace, root);
  assert.equal(vault.exists(umt), false);
  assert.equal(vault.exists('UniDit/types/concept.ud'), false);
  vault.writeTextAtomic(ud, JSON.stringify({ ...sample, kind: 'unidit.type', version: 1 }));
  vault.writeTextAtomic(umt, JSON.stringify(catalog([sibling])));
  const { config, revisions } = editor.get();
  assert.deepEqual(config.types.map(item => item.id).sort(), ['argument','concept','other','paper-note','sample','task']);
  assert.equal(config.types.find(item => item.id === 'sample').slots[0].multiplicity, '1');
  assert.ok(revisions.sample && revisions.other && revisions.task);
  assert.deepEqual(editor.get().revisions, revisions);
});

test('editor keeps basic constraints separate from domain targets across save, reopen and removal', t => {
  const { editor, root, dispose, vault, pointer, engine } = open(t);
  const input = { kind: 'value', value: '42' };
  const field = { role: 'title', targetType: 'concept', valueType: 'integer', multiplicity: '1', input };
  const type = { ...sample, slots: [{ ...field, label: '读数' }], template: { version: 1, fields: [field] } };
  const state = editor.get();
  for (const patch of [
    { valueType: 'invalid' }, { valueType: null },
    { input: { ...input, value: '1.5' } }, { input: { ...input, value: '007' } },
  ]) {
    assert.throws(() => editor.save(save(state, { ...sample, slots: [{ ...type.slots[0], ...patch }] })));
  }
  const mismatch = { version: 1, fields: [{ ...field, valueType: 'text' }] };
  assert.throws(() => editor.save(save(state, { ...type, template: mismatch })), /模板/);
  assert.equal(engine.types.getType('sample'), null);
  const result = editor.save(save(state, type));
  assert.equal(result.status, 'saved');
  const graph = pointer.typed.read({ workspace: root, id: 'unidit.type:sample', revision: result.revision });
  for (const slot of [
    JSON.parse(graph.fields[1].input.value), engine.types.getType('sample').slots[0],
    JSON.parse(vault.readText(ud)).slots[0], JSON.parse(vault.readText(umt)).types[0].slots[0],
  ]) {
    assert.equal(slot.targetType, 'concept');
    assert.equal(slot.valueType, 'integer');
  }
  dispose();
  const reopened = open(t, root);
  const current = reopened.editor.get();
  const entry = current.config.types.find(x => x.id === type.id);
  assert.deepEqual(entry.template, type.template);
  const changed = { ...entry, slots: [{ role: 'title', label: '读数', targetType: 'text',
    multiplicity: '1', input }], template: undefined };
  const cleared = reopened.editor.save({ ...save(current, changed), requestId: 'clear' });
  assert.equal(cleared.status, 'saved');
  for (const slot of [
    reopened.engine.types.getType('sample').slots[0], JSON.parse(reopened.vault.readText(ud)).slots[0],
    JSON.parse(reopened.vault.readText(umt)).types[0].slots[0],
  ]) assert.equal(slot.valueType, undefined);
});

test('malformed basic constraints do not block opening the editor or get rewritten on save', t => {
  const { editor, vault } = open(t);
  const invalid = { ...sample, slots: [{ ...sample.slots[0], valueType: 'invalid' }] };
  for (const [path, text] of [
    [umt, JSON.stringify(catalog([invalid]))],
    [ud, JSON.stringify({ ...invalid, kind: 'unidit.type', version: 1 })],
  ]) {
    vault.writeTextAtomic(path, text);
    const state = editor.get();
    assert.ok(state.diagnostics[path === umt ? '*' : sample.id]);
    assert.equal(editor.save(save(state)).status, 'conflict');
    assert.equal(vault.readText(path), text);
    vault.deleteIfExists(path);
  }
});

test('references satisfy both declared domain and basic constraints using the authorized snapshot', t => {
  const root = workspace(t);
  const origin = { target: { workspace: root, id: 'reading', revision: '1' }, selection: { kind: 'object' } };
  const schema = { workspace: root, id: 'concept', revision: '1' };
  const scope = {
    generation: 1, currentGeneration: () => 1, grants: [{ operation: 'read', origin, schema, dependencies: [] }],
    read: () => ({ origin, schema, dependencies: [], content: { v: 1, kind: 'value', type: 'integer', value: 42 } }),
  };
  const { editor } = open(t, root, scope);
  const state = editor.get();
  const [instance] = state.instances;
  assert.equal(instance.valueType, 'integer');
  const command = (targetType, valueType) => save(state, { ...sample, slots: [{
    ...sample.slots[0], targetType, valueType, input: { kind: 'ref', instanceId: instance.id },
  }] });
  assert.throws(() => editor.save(command('task', 'integer')));
  assert.throws(() => editor.save(command('*', 'text')));
  assert.equal(editor.save(command('concept', 'integer')).status, 'saved');
});

test('save commits a fixed graph revision, merges by role, preserves mapping, styles, extensions and concurrent sibling edits', t => {
  const { editor, engine, vault, pointer, root } = open(t);
  const projection = { frontTemplate: '{{Title}}', backTemplate: '{{Back}}' };
  engine.upsertType({ type: { ...sample, slots: [{ ...sample.slots[0], ankiField: 'Back' }], ankiProjection: projection } });
  const before = { ...JSON.parse(vault.readText(ud)), plugin: 'keep' };
  before.slots[0].extra = 3;
  const rawUd = JSON.stringify(before) + '\r\n';
  vault.writeTextAtomic(ud, rawUd);
  const map = { ...sample, badgeColor: '#fff', edgeStyle: 'dotted', plugin: { a: 3 },
    slots: [{ ...sample.slots[0], color: '#123456', widget: 'special' }] };
  vault.writeTextAtomic(umt, JSON.stringify(catalog([map, sibling])));
  const state = editor.get();
  const changedSibling = { ...sibling, name: '并发' };
  const rawUmt = JSON.stringify(catalog([map, changedSibling]));
  vault.writeTextAtomic(umt, rawUmt);
  const component = { id: 'builtin.quiz', version: '1' };
  const input = { kind: 'value', value: '007' };
  const template = { version: 1, fields: [{ role: 'title', targetType: 'text', multiplicity: '1', input }] };
  const payload = save(state, { ...sample, name: '记录 2', slots: [{ ...sample.slots[0], label: '题目', input }], component, template });
  const result = editor.save(payload);
  assert.equal(result.status, 'saved');
  assert.equal(result.generation, 5);
  assert.equal(result.requestId, 'save-1');
  assert.deepEqual(result.pending, []);
  assert.notEqual(result.revision, payload.revision);
  assert.equal(editor.get().revisions.sample, result.revision);
  assert.deepEqual(engine.types.getType('sample').ankiProjection, projection);
  assert.equal(engine.types.getType('sample').slots[0].ankiField, 'Back');
  const file = JSON.parse(vault.readText(umt));
  assert.equal(file.theme, 'custom');
  assert.deepEqual(file.types[1], changedSibling);
  const entry = file.types[0];
  assert.equal(entry.name, '记录 2');
  assert.equal(entry.slots[0].label, '题目');
  assert.equal(entry.slots[0].color, '#123456');
  assert.equal(entry.slots[0].widget, 'special');
  assert.equal(entry.badgeColor, '#fff');
  assert.equal(entry.edgeStyle, 'dotted');
  assert.deepEqual(entry.plugin, { a: 3 });
  assert.deepEqual(entry.component, component);
  assert.deepEqual(entry.template, template);
  assert.deepEqual(entry.slots[0].input, input);
  const canonical = JSON.parse(vault.readText(ud));
  assert.equal(canonical.plugin, 'keep');
  assert.equal(canonical.slots[0].extra, 3);
  assert.equal(canonical.name, '记录 2');
  assert.equal(canonical.slots[0].color, undefined);
  assert.equal(canonical.component, undefined);
  const graphObject = { workspace: root, id: 'unidit.type:sample', revision: result.revision };
  const original = pointer.typed.read(graphObject);
  assert.ok(original);
  // Existing graph revisions include the original .umt spelling, even when the registry uses "1".
  assert.equal(JSON.parse(original.fields[1].input.value).multiplicity, 'one');
  assert.ok(JSON.stringify(original).includes('记录 2'));
  assert.equal(JSON.stringify(original).includes('#123456'), false);
  for (const [path, text] of [[umt, rawUmt], [ud, rawUd]]) {
    const backup = result.backups.find(b => b.target === path);
    assert.equal(vault.readText(backup.path), text);
    assert.equal(vault.computeFileHash(backup.path), backup.sha256);
  }
  const again = editor.save({ ...save(result, { ...entry, name: '记录 3' }), requestId: 'save-2' });
  assert.equal(again.status, 'saved');
  assert.deepEqual(pointer.typed.read(graphObject), original);
  assert.equal(pointer.typed.head(graphObject).revision, again.revision);
});

test('malformed, duplicate or symlinked targets cannot be reset by opening or saving', t => {
  const { editor, vault, engine, root } = open(t);
  for (const corrupt of ['{', '{}', JSON.stringify(catalog([sample, sample])), JSON.stringify(catalog([{ ...sample, slots: null }]))]) {
    vault.writeTextAtomic(umt, corrupt);
    const state = editor.get();
    assert.ok(state.diagnostics['*']);
    assert.equal(editor.save(save(state)).status, 'conflict');
    assert.equal(vault.readText(umt), corrupt);
    assert.equal(engine.types.getType('sample'), null);
  }
  vault.writeTextAtomic(umt, JSON.stringify(catalog()));
  vault.writeTextAtomic(ud, 'malformed');
  assert.equal(editor.save(save(editor.get())).status, 'conflict');
  assert.equal(vault.readText(ud), 'malformed');
  vault.deleteIfExists(ud);
  vault.writeTextAtomic('unrelated', 'must not read or overwrite');
  symlinkSync(join(root, 'unrelated'), join(root, ud));
  assert.equal(editor.save(save(editor.get())).status, 'conflict');
  assert.equal(vault.readText('unrelated'), 'must not read or overwrite');
  assert.equal(engine.types.getType('sample'), null);
});

test('workspace, type id, generation and per-type file and registry baselines guard every save', t => {
  const { editor, engine, vault } = open(t);
  vault.writeTextAtomic(umt, JSON.stringify(catalog()));
  const stale = save(editor.get());
  for (const patch of [{ workspace: '/different' }, { typeId: 'task' }, { generation: -1 }, { requestId: '' }]) {
    assert.throws(() => editor.save({ ...stale, ...patch }));
  }
  const foreign = JSON.stringify(catalog([{ ...sample, name: '外部编辑' }]));
  vault.writeTextAtomic(umt, foreign);
  assert.equal(editor.save(stale).status, 'conflict');
  assert.equal(vault.readText(umt), foreign);
  assert.equal(engine.types.getType('sample'), null);
  const baseline = save(editor.get());
  engine.upsertType({ type: { ...sample, name: '并发编辑' } });
  assert.equal(editor.save(baseline).status, 'conflict');
  assert.equal(engine.types.getType('sample').name, '并发编辑');
  assert.equal(vault.readText(umt), foreign);
});

test('DB rollback cannot publish a file or leave a projection task behind', t => {
  const { editor, db, engine, vault } = open(t);
  db.sqlExec("CREATE TRIGGER reject_revision BEFORE INSERT ON typed_revisions BEGIN SELECT RAISE(ABORT, 'denied'); END");
  assert.throws(() => editor.save(save(editor.get())), /denied/);
  assert.equal(engine.types.getType('sample'), null);
  assert.equal(vault.exists(umt), false);
  assert.equal(vault.exists(ud), false);
  assert.deepEqual(editor.get().pending, []);
});

for (const target of [umt, ud]) {
  test('projection failure for ' + target + ' persists after restart and retry never rewrites the other file or advances the revision', t => {
    const { editor, vault, engine, root, dispose } = open(t);
    const write = vault.writeTextAtomic.bind(vault);
    vault.writeTextAtomic = (path, ...args) => {
      if (path === target) throw Error('disk full');
      return write(path, ...args);
    };
    const cmd = save(editor.get());
    const result = editor.save(cmd);
    assert.equal(result.status, 'pending');
    assert.match(result.message, /语义已保存，文件待修复/);
    assert.equal(engine.types.getType('sample').name, '记录');
    assert.equal(vault.exists(target), false);
    const other = target === ud ? umt : ud;
    const otherFile = vault.stat(other);
    assert.ok(otherFile);
    dispose();
    const reopened = open(t, root);
    const reloaded = reopened.editor.get();
    assert.deepEqual(reloaded.pending, ['sample']);
    assert.equal(reloaded.revisions.sample, result.revision);
    assert.equal(reloaded.config.types.find(x => x.id === 'sample').name, '记录');
    assert.equal(reopened.editor.save({ ...cmd, requestId: 'different' }).status, 'conflict');
    const fixed = reopened.editor.retry(retry(result));
    assert.equal(fixed.status, 'saved');
    assert.equal(fixed.requestId, 'retry-1');
    assert.equal(fixed.generation, 5);
    assert.equal(fixed.revision, result.revision);
    assert.equal(reopened.vault.stat(other).ino, otherFile.ino);
    const projected = reopened.vault.stat(target);
    assert.ok(projected);
    assert.equal(reopened.editor.retry(retry(result)).status, 'saved');
    assert.equal(reopened.vault.stat(target).ino, projected.ino);
    assert.equal(reopened.editor.save(cmd).revision, result.revision);
    const changed = reopened.editor.save({ ...save(fixed, { ...sample, name: 'new' }), requestId: 'latest' });
    assert.notEqual(result.revision, changed.revision);
    assert.equal(reopened.editor.retry(retry(result)).status, 'conflict');
    assert.equal(reopened.engine.types.getType('sample').name, 'new');
  });
}

test('retry refuses external target edits while merging unrelated siblings after partial writes', t => {
  const { editor, vault } = open(t);
  vault.writeTextAtomic(umt, JSON.stringify(catalog()));
  const originalWrite = vault.writeTextAtomic.bind(vault);
  vault.writeTextAtomic = (path, ...args) => {
    if (path === umt) throw Error('offline');
    return originalWrite(path, ...args);
  };
  const result = editor.save(save(editor.get(), { ...sample, name: 'new' }));
  vault.writeTextAtomic = originalWrite;
  const external = JSON.stringify(catalog([{ ...sample, name: 'external' }]));
  vault.writeTextAtomic(umt, external);
  assert.equal(editor.retry(retry(result)).status, 'pending');
  assert.equal(vault.readText(umt), external);
  vault.writeTextAtomic(umt, JSON.stringify(catalog([sample, sibling])));
  assert.equal(editor.retry(retry(result)).status, 'saved');
  assert.deepEqual(JSON.parse(vault.readText(umt)).types[1], sibling);
});

test('slot values, targets, template and component choices are checked by the engine before writes', t => {
  const { editor, vault } = open(t);
  const state = editor.get();
  const slot = sample.slots[0];
  for (const [targetType, value] of [['integer', '2.5'], ['number', 'Infinity'], ['boolean', '1'], ['date', '2023-02-29'], ['unknown', 'x']]) {
    assert.throws(() => editor.save(save(state, { ...sample, slots: [{ ...slot, targetType, input: { kind: 'value', value } }] })));
  }
  for (const patch of [
    { slots: [{ ...slot, role: 'sorry' }] }, { slots: [slot, slot] }, { slots: [{ ...slot, targetType: 'absent' }] },
    { slots: [{ ...slot, input: { kind: 'ref', instanceId: 'unapproved' } }] },
    { component: { id: 'builtin.table', version: '1' } }, { component: { id: 'builtin.record', version: '2' } },
    { template: { version: 1, fields: [{ role: 'ghost', targetType: 'text', multiplicity: '1' }] } },
  ]) assert.throws(() => editor.save(save(state, { ...sample, ...patch })));
  assert.equal(vault.exists(umt), false);
  const inputs = [['integer', '0'], ['boolean', 'false'], ['date', '2024-02-29'], ['number', '-4.5'], ['text', ''], ['null', 'null']];
  assert.equal(editor.save(save(state, { ...sample, slots: inputs.map(([targetType, value]) => ({
    role: targetType, label: targetType, targetType, input: { kind: 'value', value },
  })) })).status, 'saved');
});

test('RPC distinguishes disabled and read-only type edits from internal errors', async t => {
  const root = workspace(t);
  const vaultRoot = join(root, 'vault');
  const kernels = createEngineKernels({ vaultRoot, dbPath: ':memory:' });
  const rollout = new TypedRollout(vaultRoot, { 'editor.shared': true, 'graph.revisions': true });
  const unidit = new UniditSidecarEngine(kernels, { rollout });
  const gateway = await UniGateway.createDefault({
    kernels, unidit, vaultRoot, workspaceRoot: vaultRoot, registryPath: join(root, 'registry.json'),
    productRoot: join(root, 'products'), materialsRoot: join(root, 'materials'),
  });
  try {
    const before = unidit.editor.get();
    for (const typedFeatureCode of ['FEATURE_DISABLED', 'READ_ONLY']) {
      if (typedFeatureCode === 'READ_ONLY') rollout.downgrade();
      for (const method of ['save', 'retry']) {
        const reply = await gateway.handle({ id: method, ns: 'unidit.editor', method, params: save(before) });
        assert.equal(reply.ok, false);
        assert.equal(reply.error?.code, 'FORBIDDEN');
        assert.deepEqual(reply.error?.details, { typedFeatureCode });
      }
    }
    assert.deepEqual(unidit.editor.get(), before);
  } finally {
    await gateway.dispose();
  }
});

test('real loopback RPC returns the same scoped catalog, rejection and save receipt to either client', async t => {
  const root = mkdtempSync(join(tmpdir(), 'shared-editor-rpc-'));
  const running = await startUniEngineServer({
    host: '127.0.0.1', port: 0, workspaceRoot: join(root, 'vault'), productRoot: join(root, 'products'), materialsRoot: join(root, 'materials'), registryPath: join(root, 'registry.json'), isolated: true,
  });
  t.after(async () => {
    await running.dispose();
    await running.gateway.dispose();
    rmSync(root, { recursive: true, force: true });
  });
  async function rpc(client, method, params) {
    const response = await fetch('http://127.0.0.1:' + running.port + '/rpc', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ns: 'unidit.editor', client, method, params }),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  const one = await rpc('unimap', 'get', { grants: ['everything'] });
  assert.equal(one.ok, true, JSON.stringify(one.error));
  assert.deepEqual(one.result.instances, []);
  const two = await rpc('unidit', 'get', {});
  assert.deepEqual(two.result.revisions, one.result.revisions);
  const cmd = save(one.result);
  assert.equal((await rpc('unidit', 'save', { ...cmd, workspace: 'bad' })).ok, false);
  const saved = await rpc('unimap', 'save', cmd);
  assert.equal(saved.ok, true, JSON.stringify(saved.error));
  assert.equal(saved.result.status, 'saved');
  assert.equal((await rpc('unidit', 'retry', retry(saved.result))).result.revision, saved.result.revision);
  const old = await rpc('unidit', 'save', { ...cmd, requestId: 'other' });
  assert.equal(old.result.status, 'conflict');
  assert.equal(old.result.config.types.find(type => type.id === 'sample').name, '记录');
});

test('instance previews use server grants, fixed IDs and T3 suggestions, and recheck authorization on save', t => {
  const source = buildTypedViewsFixture().snapshots.measurement;
  const root = workspace(t);
  const selected = JSON.parse(JSON.stringify(source).replaceAll(source.schema.workspace, root));
  const { origin, schema, dependencies, content } = selected;
  let generation = 1;
  const scope = { generation, currentGeneration: () => generation, grants: [
    { operation: 'read', origin, schema, dependencies, unit: '0.01 degree', label: '观测' },
  ], read: () => selected };
  const { editor } = open(t, root, scope);
  const state = editor.get();
  assert.equal(state.instances.length, 1);
  const [candidate] = state.instances;
  assert.equal(candidate.label, '观测');
  assert.match(candidate.preview, /-4500/);
  assert.equal(candidate.preview.includes(root), false);
  assert.ok(candidate.id.includes(origin.target.revision));
  assert.equal(candidate.shape.filter(f => f.role === 'atom').length, 4);
  assert.equal(candidate.shape.some(f => 'value' in f || 'content' in f || 'input' in f), false);
  assert.equal(JSON.stringify(candidate.shape).includes(root), false);
  assert.ok(candidate.suggestions.some(s => s.role === 'atom' && s.multiplicity === '+'));
  const type = { ...sample, slots: [{ role: 'measurement', label: '观测', targetType: candidate.typeId,
    input: { kind: 'ref', instanceId: candidate.id } }] };
  generation++;
  assert.deepEqual(editor.get().instances, []);
  assert.throws(() => editor.save(save(state, type)));
});

test('legacy .umt reads keep initialization for absences but cannot replace malformed bytes', t => {
  const { vault, engine } = open(t);
  assert.equal(engine.getUmtConfig().config.types.length, 4);
  for (const raw of ['{', JSON.stringify(catalog([{ ...sample, slots: false }]))]) {
    vault.writeTextAtomic(umt, raw);
    assert.throws(() => engine.getUmtConfig());
    assert.equal(vault.readText(umt), raw);
  }
});

test('save can explicitly remap a card field and clear its component without discarding registry extensions', t => {
  const { editor, engine, db, vault } = open(t);
  engine.upsertType({ type: sample });
  const ankiProjection = { frontTemplate: '{{A}}', plugin: { hidden: 'extra' } };
  db.sqlExec("UPDATE unidit_types SET slots_json=?, anki_projection_json=? WHERE id='sample'",
    [JSON.stringify([{ ...sample.slots[0], ankiField: 'A', cardPlugin: 12 }]), JSON.stringify(ankiProjection)]);
  vault.writeTextAtomic(umt, JSON.stringify(catalog([{ ...sample, component: { id: 'builtin.quiz', version: '1' } }])));
  const state = editor.get();
  const result = editor.save(save(state, {
    ...sample, component: null, slots: [{ ...sample.slots[0], ankiField: 'B' }],
  }));
  assert.equal(result.status, 'saved');
  const row = engine.types.getType('sample');
  assert.equal(row.slots[0].ankiField, 'B');
  assert.equal(row.slots[0].cardPlugin, 12);
  assert.deepEqual(row.ankiProjection, ankiProjection);
  const file = JSON.parse(vault.readText(umt)).types[0];
  assert.equal(file.component, undefined);
  assert.equal(file.ankiProjection, undefined);
  assert.equal(file.slots[0].cardPlugin, undefined);
  assert.equal(file.slots[0].ankiField, 'B');
  const clear = editor.save({ ...save(result, { ...sample, slots: [{ ...sample.slots[0], ankiField: '' }] }), requestId: 'clear' });
  assert.equal(clear.status, 'saved');
  assert.equal(engine.types.getType('sample').slots[0].ankiField, undefined);
});

test('incompatible legacy versions refuse to discard unmatched roles while editing their common title', t => {
  const { editor, vault, engine } = open(t);
  engine.upsertType({ type: sample });
  const raw = JSON.stringify(catalog([{ ...sample, slots: [...sample.slots, { role: 'body', label: '正文', color: 'red' }] }]));
  vault.writeTextAtomic(umt, raw);
  const state = editor.get();
  assert.ok(state.diagnostics.sample);
  assert.equal(editor.save(save(state, { ...sample, name: 'renamed' })).status, 'conflict');
  assert.equal(vault.readText(umt), raw);
  assert.equal(engine.types.getType('sample').name, '记录');
});

test('failed backup verification prevents publication and readback conflicts never erase new external bytes', t => {
  const { editor, vault } = open(t);
  const raw = JSON.stringify(catalog());
  vault.writeTextAtomic(umt, raw);
  const write = vault.writeTextAtomic.bind(vault);
  vault.writeTextAtomic = (path, value, expected) => write(path, path.endsWith('.bak') ? 'truncated' : value, expected);
  const first = editor.save(save(editor.get(), { ...sample, name: 'revised' }));
  assert.equal(first.status, 'pending');
  assert.equal(vault.readText(umt), raw);
  assert.match(first.message, /备份/);
  const siblingEdit = JSON.stringify(catalog([sample, sibling]));
  vault.writeTextAtomic = (path, value, expected) => {
    if (path === umt) write(path, siblingEdit);
    return write(path, value, expected);
  };
  write(umt, raw + '\n');
  assert.equal(editor.retry(retry(first)).status, 'pending');
  assert.equal(vault.readText(umt), siblingEdit);
  vault.writeTextAtomic = write;
  assert.equal(editor.retry(retry(first)).status, 'saved');
  assert.deepEqual(JSON.parse(vault.readText(umt)).types[1], sibling);
});

test('shared field defaults and numeric forms accepted by the webview survive template confirmation', t => {
  const { editor } = open(t);
  const slots = [['integer', '+007'], ['number', '.23'], ['real', '-1.e3']].map(([targetType, value]) => ({
    role: targetType, label: targetType, targetType, input: { kind: 'value', value },
  }));
  const template = { version: 1, fields: slots.map(({ label, ...field }) => ({ ...field, multiplicity: '*' })) };
  const result = editor.save(save(editor.get(), { ...sample, slots, template }));
  assert.equal(result.status, 'saved');
  assert.deepEqual(result.config.types.find(t => t.id === 'sample').template, template);
});

test('a duplicate read grant produces one instance and revisions sharing a label remain distinct', t => {
  const root = workspace(t);
  const sample = buildTypedViewsFixture().snapshots.measurement;
  const one = JSON.parse(JSON.stringify(sample).replaceAll(sample.schema.workspace, root));
  const two = structuredClone(one);
  two.origin.target.revision = 'other';
  const scope = { generation: 1, currentGeneration: () => 1,
    grants: [one, one, two].map(({ origin, schema, dependencies }) => ({
      operation: 'read', origin, schema, dependencies, unit: '0.01 degree', label: '同名',
    })),
    read: origin => origin.target.revision === 'other' ? two : one,
  };
  const { editor } = open(t, root, scope);
  const state = editor.get();
  assert.equal(state.instances.length, 2);
  assert.notEqual(state.instances[0].id, state.instances[1].id);
});

test('symlinked .ud directory cannot expose unrelated names or content through diagnostics', t => {
  const root = workspace(t);
  const other = open(t);
  other.vault.writeTextAtomic('external.ud', 'secret');
  const { editor, vault } = open(t, root);
  vault.ensureDir('UniDit');
  symlinkSync(other.root, join(root, 'UniDit/types'));
  const state = editor.get();
  assert.ok(!JSON.stringify(state).includes('external'));
  assert.equal(editor.save(save(state)).status, 'conflict');
  assert.equal(other.vault.exists('sample.ud'), false);
});

test('failure recording projection completion after rename can recover with no draft and no second write', t => {
  const { editor, db, vault } = open(t);
  db.sqlExec("CREATE TRIGGER refuse_marker BEFORE UPDATE ON unidit_editor_jobs BEGIN SELECT RAISE(ABORT, 'marker'); END");
  const first = editor.save(save(editor.get()));
  assert.equal(first.status, 'pending');
  const old = vault.stat(ud);
  assert.ok(old);
  db.sqlExec('DROP TRIGGER refuse_marker');
  const recovered = editor.retry({ ...retry(first), generation: 0 });
  assert.equal(recovered.status, 'saved');
  assert.equal(recovered.generation, 0);
  assert.equal(recovered.revision, first.revision);
  assert.equal(vault.stat(ud).ino, old.ino);
});

test('unchanged table component cannot survive a field change which makes it incompatible', t => {
  const { editor } = open(t);
  const component = { id: 'builtin.table', version: '1' };
  const initial = editor.save(save(editor.get(), {
    ...sample, component, slots: [{ ...sample.slots[0], targetType: 'table' }],
  }));
  assert.equal(initial.status, 'saved');
  assert.throws(() => editor.save({ ...save(initial, { ...sample, component }), requestId: 'incompatible' }));
});

test('legacy registry malformed JSON is not silently normalized into an empty replacement', t => {
  const { editor, db, engine } = open(t);
  engine.upsertType({ type: sample });
  db.sqlExec("UPDATE unidit_types SET anki_projection_json='broken' WHERE id='sample'");
  const state = editor.get();
  assert.ok(state.diagnostics.sample);
  assert.equal(editor.save(save(state)).status, 'conflict');
  assert.equal(db.sqlQuery("SELECT anki_projection_json FROM unidit_types WHERE id='sample'")[0].anki_projection_json, 'broken');
});

test('a pending projection cannot override its fixed graph definition or redirect to another file', t => {
  const { editor, vault, db } = open(t);
  const write = vault.writeTextAtomic.bind(vault);
  vault.writeTextAtomic = () => { throw Error('offline'); };
  const result = editor.save(save(editor.get()));
  assert.equal(result.status, 'pending');
  vault.writeTextAtomic = write;
  db.sqlExec(`UPDATE unidit_editor_jobs SET tasks=json_set(tasks, '$.ud.path', 'unrelated.txt',
    '$.umt.entry.name', 'other name')`);
  const catalog = editor.get();
  assert.equal(catalog.config.types.find(t => t.id === 'sample').name, '记录');
  assert.equal(editor.retry(retry(result)).status, 'conflict');
  assert.equal(vault.exists('unrelated.txt'), false);
  assert.equal(vault.exists(umt), false);
});

test('retry cannot bypass entity view validation via a queued .umt or write views into a .ud', t => {
  const { editor, vault, db } = open(t);
  const write = vault.writeTextAtomic.bind(vault);
  vault.writeTextAtomic = () => { throw Error('offline'); };
  const result = editor.save(save(editor.get(), { ...sample, entityViews }));
  assert.equal(result.status, 'pending');
  vault.writeTextAtomic = write;
  const [{ tasks }] = db.sqlQuery('SELECT tasks FROM unidit_editor_jobs');
  for (const target of ['umt', 'ud']) {
    const job = JSON.parse(tasks);
    job[target].entry.entityViews = target === 'umt' ? [{ ...entityViews[0], role: 'missing' }] : entityViews;
    db.sqlExec('UPDATE unidit_editor_jobs SET tasks=?', [JSON.stringify(job)]);
    assert.equal(editor.retry(retry(result)).status, 'conflict');
    assert.equal(vault.exists(umt), false);
    assert.equal(vault.exists(ud), false);
    assert.equal(editor.get().config.types.find(t => t.id === sample.id).entityViews, undefined);
  }
  db.sqlExec('UPDATE unidit_editor_jobs SET tasks=?', [tasks]);
  assert.equal(editor.retry(retry(result)).status, 'saved');
  assert.deepEqual(JSON.parse(vault.readText(umt)).types[0].entityViews, entityViews);
  assert.equal('entityViews' in JSON.parse(vault.readText(ud)), false);
});

test('template confirmation uses the same initial value as the slot the user reviewed', t => {
  const { editor } = open(t);
  const slots = [{ ...sample.slots[0], input: { kind: 'value', value: 'reviewed' } }];
  const template = { version: 1, fields: [{ role: 'title', targetType: 'text', multiplicity: '1', input: { kind: 'value', value: 'stale' } }] };
  assert.throws(() => editor.save(save(editor.get(), { ...sample, slots, template })));
});

test('legacy reads cannot initialize a missing .umt over a committed editor revision', t => {
  const { engine, editor, vault } = open(t);
  const write = vault.writeTextAtomic.bind(vault);
  vault.writeTextAtomic = (path, ...args) => {
    if (path === umt) throw Error('offline');
    return write(path, ...args);
  };
  const payload = save(editor.get(), { ...sample, component: null });
  const result = editor.save(payload);
  assert.equal(result.status, 'pending');
  vault.writeTextAtomic = write;
  assert.throws(() => engine.getUmtConfig());
  assert.equal(vault.exists(umt), false);
  assert.equal(editor.save(payload).status, 'saved');
  assert.equal(editor.get().revisions.sample, result.revision);
});

test('a component-only save mints a new typed revision whose definition fields are identical', t => {
  const { editor, pointer, root } = open(t);
  // The legacy spelling must survive normalization on the second save.
  const first = editor.save(save(editor.get(), sample));
  assert.equal(first.status, 'saved');
  const opened = first.config.types.find(type => type.id === 'sample');
  const pin = revision => ({ workspace: root, id: 'unidit.type:sample', revision });
  const before = pointer.typed.read(pin(first.revision));
  assert.ok(before?.kind === 'record' && before.fields.length > 0);
  const component = { id: 'builtin.quiz', version: '1' };
  const second = editor.save({ ...save(first, { ...opened, component }), requestId: 'component-only' });
  assert.equal(second.status, 'saved');
  assert.deepEqual(second.config.types.find(type => type.id === 'sample').component, component);
  // Revision policy is unchanged: every committed save gets a fresh pin, even when only the view moves.
  assert.notEqual(second.revision, first.revision);
  assert.equal(pointer.typed.head(pin(first.revision)).revision, second.revision);
  const after = pointer.typed.read(pin(second.revision));
  assert.deepEqual(after.fields, before.fields);
  assert.deepEqual(after.schema, before.schema);
  assert.equal(JSON.stringify(after).includes('builtin.quiz'), false);
  assert.deepEqual(pointer.typed.read(pin(first.revision)), before);
});

test('normalized editor inputs keep legacy one and many spellings in .umt when roles move', t => {
  const { editor, vault } = open(t);
  const right = { ...sample.slots[0], role: 'also', multiplicity: 'many' };
  vault.writeTextAtomic(umt, JSON.stringify(catalog([{ ...sample, slots: [...sample.slots, right] }])));
  const state = editor.get();
  const entry = state.config.types.find(t => t.id === sample.id);
  assert.deepEqual(entry.slots.map(s => s.multiplicity), ['1', '*']);
  const result = editor.save(save(state, { ...entry, slots: entry.slots.toReversed() }));
  assert.equal(result.status, 'saved');
  assert.deepEqual(JSON.parse(vault.readText(umt)).types[0].slots.map(s => s.multiplicity), ['many', 'one']);
  assert.deepEqual(JSON.parse(vault.readText(ud)).slots.map(s => s.multiplicity), ['*', '1']);
});
