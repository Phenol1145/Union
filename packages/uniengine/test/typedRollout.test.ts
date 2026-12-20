import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngineKernels, UniGateway } from '../dist/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import * as unidit from '../dist/unidit/index.js';

const denied = { code: 'FEATURE_DISABLED' };
const sealed = { code: 'READ_ONLY' };
const accepted = { 'graph.revisions': true, 'editor.shared': true, 'export.pdf': true, 'export.docx': true } as const;

test('opt-ins apply to one workspace, stable type ID and target, with no implicit grants', () => {
  assert.equal(typeof unidit.TypedRollout, 'function');
  const rollout = new unidit.TypedRollout('copy', accepted);
  assert.throws(() => rollout.enable('record', 'workflow.roundtrip'), denied);
  assert.throws(() => new unidit.TypedRollout('copy').enable('record', 'editor.shared'), denied);
  const targets = Object.keys(accepted);
  for (const target of targets) {
    assert.throws(() => rollout.require('copy', 'record', target), denied);
    rollout.enable('record', target);
    assert.equal(rollout.allows('copy', 'record', target), true);
    assert.equal(rollout.allows('copy/', 'record', target), false);
    assert.equal(rollout.allows('copy', 'record-2', target), false);
  }
  rollout.enable('record-2', 'export.pdf');
  rollout.disable('record', 'export.pdf');
  assert.throws(() => rollout.require('copy', 'record', 'export.pdf'), denied);
  rollout.require('copy', 'record', 'export.docx');
  rollout.require('copy', 'record-2', 'export.pdf');
  rollout.downgrade();
  rollout.downgrade();
  for (const target of targets) assert.equal(rollout.allows('copy', 'record', target), false);
  assert.equal(rollout.allows('copy', 'record-2', 'export.pdf'), false);
  assert.throws(() => rollout.enable('record', 'editor.shared'), sealed);
});

test('a malformed identity or an unknown target never opens a capability', () => {
  assert.equal(typeof unidit.TypedRollout, 'function');
  assert.throws(() => new unidit.TypedRollout('  '));
  const rollout = new unidit.TypedRollout('copy', accepted);
  for (const id of ['*', 'record ', 'Record', '../record', '', null]) {
    assert.throws(() => rollout.enable(id, 'editor.shared'));
  }
  for (const target of ['*', 'Editor', 'html ', 'unknown', null]) {
    assert.throws(() => rollout.enable('record', target));
  }
  assert.equal(rollout.allows('copy', 'record', 'editor.shared'), false);
});

test('guarded workspaces never initialize a missing catalog or bypass editor checks via legacy commands', t => {
  const workspace = mkdtempSync(join(tmpdir(), 'union-rollout-'));
  const kernels = createEngineKernels({ vaultRoot: workspace, dbPath: ':memory:' });
  t.after(() => { kernels.dispose(); rmSync(workspace, { recursive: true, force: true }); });
  const rollout = new unidit.TypedRollout(workspace, accepted);
  const engine = new unidit.UniditSidecarEngine(kernels, { rollout });
  const type = { id: 'record', name: '记录', slots: [{ role: 'title', label: '标题' }] };
  const save = { type, typeId: type.id, workspace, revision: 'new', requestId: 'trial', generation: 1 };
  assert.deepEqual(engine.listTypes().types, []);
  assert.throws(() => engine.getUmtConfig(), denied);
  assert.equal(kernels.vault.exists('UniMap/node-types.umt'), false);
  assert.throws(() => engine.editor.save(save), denied);
  rollout.enable(type.id, 'editor.shared');
  assert.throws(() => engine.editor.save(save), denied);
  rollout.enable(type.id, 'graph.revisions');
  assert.throws(() => engine.upsertType({ type }), denied);
  assert.throws(() => engine.types.upsertSemantic(type, true), denied);
  assert.throws(() => engine.editor.save({ ...save, typeId: 'other', type: { ...type, id: 'other' } }), denied);
  const result = engine.editor.save(save);
  assert.equal(result.status, 'saved');
  rollout.disable(type.id, 'graph.revisions');
  assert.throws(() => engine.editor.retry(result), denied);
  rollout.downgrade();
  const before = kernels.vault.readText('UniMap/node-types.umt');
  for (const mutate of [
    () => engine.types.upsertSemantic(type, true),
    () => engine.resetBuiltinTypes(),
    () => engine.types.syncAllUdFiles(),
    () => engine.types.deleteType(type.id),
    () => engine.projectType({ typeId: type.id, target: 'uat', writeToWorkspace: true }),
    () => engine.saveUmtConfig({ config: { kind: 'unimap.types', version: 1, types: [] } }),
    () => engine.editor.save({ ...save, revision: result.revision }),
    () => engine.editor.retry(result),
  ]) assert.throws(mutate, sealed);
  assert.equal(engine.getType({ id: type.id }).type.name, type.name);
  assert.equal(engine.getUmtConfig().config.types[0].name, type.name);
  assert.equal(kernels.vault.readText('UniMap/node-types.umt'), before);
  assert.equal(engine.editor.get().revisions[type.id], result.revision);
});

async function switchingHost(t: TestContext, options: (workspace: string) => unidit.UniditSidecarEngineOptions) {
  const root = mkdtempSync(join(tmpdir(), 'union-switch-'));
  const workspace = join(root, 'first');
  const kernels = createEngineKernels({ vaultRoot: workspace, dbPath: ':memory:' });
  const gateway = await UniGateway.createDefault({
    kernels, workspaceRoot: workspace, materialsRoot: join(root, 'materials'),
    productRoot: join(root, 'products'), registryPath: join(root, 'registry.json'),
    unidit: new unidit.UniditSidecarEngine(kernels, options(workspace)),
  });
  t.after(async () => { await gateway.dispose(); rmSync(root, { recursive: true, force: true }); });
  mountThinClientNamespaces(gateway);
  return async (name: 'first' | 'second') => {
    const path = join(root, name);
    const reply = await gateway.handle({ ns: 'vault', method: 'switchVault', params: { path } });
    assert.equal(reply.ok, true, reply.error?.message);
    const engine = gateway.services.unidit!;
    assert.equal(engine.editor.get().workspace, path);
    return engine;
  };
}

test('vault switches keep type gates bound to the original workspace and discard instance grants', async t => {
  let reads = 0;
  let rollout!: unidit.TypedRollout;
  const change = await switchingHost(t, workspace => {
    rollout = new unidit.TypedRollout(workspace, accepted);
    rollout.enable('record', 'editor.shared');
    rollout.enable('record', 'graph.revisions');
    return {
      rollout,
      editorScope: { generation: 1, grants: [], currentGeneration: () => ++reads, read: () => assert.fail() },
    };
  });
  const second = await change('second');
  const type = { id: 'record', name: '记录', slots: [] };
  const request = { type, typeId: type.id, revision: 'new', requestId: 'save', generation: 1 };
  assert.throws(() => second.editor.save({ ...request, workspace: second.editor.get().workspace }), denied);
  assert.deepEqual(second.listTypes().types, []);
  assert.throws(() => second.getUmtConfig(), denied);
  rollout.downgrade();
  const first = await change('first');
  assert.throws(() => first.editor.save({ ...request, workspace: first.editor.get().workspace }), sealed);
  assert.throws(() => first.resetBuiltinTypes(), sealed);
  assert.equal(reads, 0);
});

test('a vault switch preserves the host’s editor-only read-only and feature settings', async t => {
  for (const options of [{ readOnly: true }, { features: {} }]) {
    const change = await switchingHost(t, () => options);
    const engine = await change('second');
    const request = { typeId: 'record', workspace: engine.editor.get().workspace,
      revision: 'new', requestId: 'retry', generation: 1 };
    assert.throws(() => engine.editor.retry(request), options.readOnly ? sealed : denied);
  }
});

test('explicit host flags cannot be widened by a rollout permitting graph revisions', t => {
  const workspace = mkdtempSync(join(tmpdir(), 'union-flags-'));
  const kernels = createEngineKernels({ vaultRoot: workspace, dbPath: ':memory:' });
  t.after(() => { kernels.dispose(); rmSync(workspace, { recursive: true, force: true }); });
  const rollout = new unidit.TypedRollout(workspace, accepted);
  rollout.enable('record', 'editor.shared');
  rollout.enable('record', 'graph.revisions');
  const engine = new unidit.UniditSidecarEngine(kernels, { rollout, features: { 'editor.shared': true } });
  const type = { id: 'record', name: '记录', slots: [] };
  const request = { workspace, typeId: type.id, type, revision: 'new', requestId: 'blocked', generation: 1 };
  assert.throws(() => engine.editor.save(request), denied);
  assert.throws(() => engine.editor.retry(request), denied);
  assert.deepEqual(engine.listTypes().types, []);
});
