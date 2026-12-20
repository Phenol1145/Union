import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, type TestContext } from 'node:test';
import { createEngineKernels } from '../dist/kernels/index.js';
import { UniAnkiArtifactStore } from '../dist/cards/artifacts.js';
import {
  UniditSidecarEngine, type UnionTypeSlotValue, type UnionTypeUpsertInput,
  projectTypeToUat, extractStandardTypeFromUat,
} from '../dist/unidit/index.js';

function openWorkspace(t: TestContext) {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'unidit-medium-'));
  const options = { workspaceRoot, dbPath: join(workspaceRoot, 'test.sqlite') };
  let kernels = createEngineKernels(options);
  t.after(() => {
    kernels.dispose();
    rmSync(workspaceRoot, { recursive: true, force: true });
  });
  return {
    engine: new UniditSidecarEngine(kernels),
    reopen() {
      kernels.dispose();
      kernels = createEngineKernels(options);
      return new UniditSidecarEngine(kernels);
    },
  };
}

const measurement = {
  id: 'measurement',
  name: '测量记录',
  slots: [
    { role: 'subject', label: '对象', targetType: 'concept', valueType: 'text', multiplicity: '1' },
    { role: 'reading', label: '读数', valueType: 'number', multiplicity: '+' },
    { role: 'checked', label: '复核', valueType: 'boolean', multiplicity: '?' },
    { role: 'note', label: '备注', targetType: 'none', valueType: 'text', multiplicity: '*' },
  ],
} satisfies UnionTypeUpsertInput;

const subject = { role: 'subject', typeId: 'concept', value: { type: 'text', value: '温度' } } as const;
const zero = { role: 'reading', value: { type: 'number', value: 0 } } as const;
const unchecked = { role: 'checked', value: { type: 'boolean', value: false } } as const;

it('preserves domain and value constraints in .ud and the reopened registry', t => {
  const { engine, reopen } = openWorkspace(t);
  engine.upsertType({ type: measurement });
  const ud = engine.kernels.vault.readTextIfExists('UniDit/types/measurement.ud');
  assert.ok(ud);
  assert.deepEqual(JSON.parse(ud).slots, measurement.slots);
  assert.deepEqual(reopen().types.getType('measurement')?.slots, measurement.slots);
});

it('rejects unknown value types before replacing a saved template or its .ud file', t => {
  const { engine } = openWorkspace(t);
  const saved = engine.types.upsertType(measurement);
  const file = engine.types.getUdRelPath(saved.id);
  const before = engine.kernels.vault.readTextIfExists(file);
  for (const valueType of ['concept', '', null, 'none']) {
    assert.throws(() => engine.types.upsertType({
      ...measurement,
      slots: [{ role: 'subject', label: '对象', valueType: valueType as never }],
    }), /valueType/);
  }
  assert.deepEqual(engine.types.getType(saved.id), saved);
  assert.equal(engine.kernels.vault.readTextIfExists(file), before);
});

for (const target of ['umt', 'uat'] as const) {
  it(`round-trips typed slots through a saved .${target} without relying on the registry`, async t => {
    const { engine, reopen } = openWorkspace(t);
    engine.upsertType({ type: measurement });
    const { filePath, artifact } = engine.projectType({
      target, typeId: measurement.id, writeToWorkspace: true,
    });
    if ('fields' in artifact) {
      const cards = new UniAnkiArtifactStore(engine.kernels.vault);
      await cards.upsert({ kind: 'uat', artifact: { ...artifact, css: '.card {}' } });
    }
    engine.types.deleteType(measurement.id);
    const { type } = reopen().extractType({ source: target, filePath, typeId: measurement.id, save: true });
    assert.deepEqual(type.slots, measurement.slots);
  });
}

it('matches typed Anki fields by name after reordering, even when labels collide', () => {
  const uat = projectTypeToUat({
    id: 'event',
    name: '事件',
    slots: [
      { role: 'start', label: '日期', valueType: 'date' },
      { role: 'count', label: '日期', valueType: 'integer' },
    ],
  });
  uat.fields = ['Title', '日期 (2)', '日期'];
  assert.deepEqual(extractStandardTypeFromUat(uat).slots, [
    { role: 'count', label: '日期', valueType: 'integer' },
    { role: 'start', label: '日期', valueType: 'date' },
  ]);
});

it('rejects invalid projected constraints instead of silently removing them', t => {
  const { engine } = openWorkspace(t);
  const entry = { id: 'broken', name: '错误', slots: [{ role: 'a', label: 'A', valueType: 'concept' as never }] };
  assert.throws(() => engine.extractType({ source: 'umt', payload: entry }), /valueType/);
  assert.throws(() => engine.saveUmtConfig({
    config: { kind: 'unimap.types', version: 1, types: [entry], updatedAt: 0 },
  }), /valueType/);
  assert.equal(engine.kernels.vault.readTextIfExists('UniMap/node-types.umt'), null);
});

it('rejects ambiguous Anki field mappings and stale names during preview', t => {
  const { engine } = openWorkspace(t);
  const uat = projectTypeToUat(measurement);
  const extract = (fields: string[]) => engine.extractType({
    source: 'uat', payload: { ...uat, fields },
  });
  assert.throws(() => extract([...uat.fields, '读数']), /sourceSlots/);
  assert.throws(() => extract(uat.fields.filter(field => field !== '读数')), /sourceSlots/);
  assert.equal(engine.types.getType('measurement'), null);
});

it('an invalid multiplicity must not turn a typed slot into an unconstrained list', t => {
  const { engine } = openWorkspace(t);
  const slot = { role: 'count', label: '计数', valueType: 'integer', multiplicity: 'constructor' } as const;
  const type = { id: 'counting', name: '计数记录', slots: [slot] };
  assert.throws(() => engine.types.upsertType(type as never), /multiplicity/);
  assert.throws(() => engine.extractType({ source: 'umt', payload: type, save: true }), /multiplicity/);
  assert.equal(engine.types.getType('counting'), null);
});

it('distinguishes an explicit null from absence and keeps untyped slots open to basic values', t => {
  const { engine } = openWorkspace(t);
  engine.types.upsertType({
    id: 'missing-result',
    name: '未测量',
    slots: [
      { role: 'result', label: '结果', valueType: 'null', multiplicity: '1' },
      { role: 'detail', label: '说明', targetType: '*' },
    ],
  });
  const slots: UnionTypeSlotValue[] = [
    { role: 'result', value: { type: 'null', value: null } },
    { role: 'detail', typeId: 'task', value: { type: 'integer', value: 1 } },
    { role: 'detail', value: { type: 'text', value: '未采集' } },
  ];
  assert.deepEqual(engine.types.validateInstance('missing-result', slots).slots, slots);
  assert.throws(() => engine.types.validateInstance('missing-result', []), /result/);
  assert.throws(() => engine.types.validateInstance('missing-result', [
    { role: 'result', value: { type: 'text', value: 'null' } },
  ]), /result/);
});

it('assembles a measurement from actual values and preserves zero, false and repeated readings', t => {
  const { engine, reopen } = openWorkspace(t);
  engine.types.upsertType(measurement);
  const slots: UnionTypeSlotValue[] = [
    subject, zero, unchecked, { role: 'reading', value: { type: 'number', value: 3.25 } },
    { role: 'note', value: { type: 'text', value: '' } },
    { role: 'sorry', value: { type: 'date', value: '2024-02-29' } },
  ];
  const instance = reopen().types.validateInstance('measurement', slots);
  assert.deepEqual(instance, { typeId: 'measurement', slots });
});

it('checks every occurrence and keeps child type, value type and multiplicity independent', t => {
  const { engine } = openWorkspace(t);
  const registry = engine.types;
  registry.upsertType(measurement);
  const validate = (slots: unknown[]) => registry.validateInstance('measurement', slots as UnionTypeSlotValue[]);
  assert.throws(() => registry.validateInstance('missing', []), /missing/);
  assert.throws(() => validate([subject, zero, { ...zero, role: 'extra' }]), /extra/);
  assert.throws(() => validate([zero]), /subject/);
  assert.throws(() => validate([subject, subject, zero]), /subject/);
  assert.throws(() => validate([subject, { ...zero, role: 'sorry' }]), /reading/);
  assert.throws(() => validate([subject, zero, unchecked, unchecked]), /checked/);
  assert.throws(() => validate([{ ...subject, typeId: 'task' }, zero]), /concept/);
  assert.throws(() => validate([{ ...subject, value: zero.value }, zero]), /subject/);
  for (const invalid of ['number', { type: 'number' }, { type: 'number', value: '0' }, subject.value]) {
    assert.throws(() => validate([subject, zero, { role: 'reading', value: invalid }]), /reading/);
  }
});

it('rechecks persisted constraints and never treats a broken schema as having no required fields', t => {
  const { engine } = openWorkspace(t);
  engine.types.upsertType(measurement);
  const setSlots = (raw: string) => engine.kernels.db.sqlExec(
    'UPDATE unidit_types SET slots_json = ? WHERE id = ?', [raw, measurement.id]
  );
  const slot = measurement.slots[0];
  setSlots(JSON.stringify([{ ...slot, multiplicity: 'one' }]));
  assert.throws(() => engine.types.validateInstance(measurement.id, []), /subject/);
  assert.deepEqual(engine.types.validateInstance(measurement.id, [subject]).slots, [subject]);
  for (const raw of ['{', 'null', JSON.stringify([{ ...slot, multiplicity: 'REQUIRED' }]),
    JSON.stringify([{ ...slot, valueType: 'concept' }])]) {
    setSlots(raw);
    assert.throws(() => engine.types.validateInstance(measurement.id, []), /measurement/);
  }
});

it('never drops or renames a required typed role during .umt import or save', t => {
  const { engine } = openWorkspace(t);
  const slot = measurement.slots[0];
  for (const slots of [
    [{ ...slot, label: ' ' }], [{ ...slot, role: '' }], [{ ...slot, role: 'Sorry' }],
    [slot, { role: slot.role, label: '复用' }], [slot, slot],
  ]) {
    const entry = { id: 'invalid-role', name: '必填项', slots };
    assert.throws(() => engine.extractType({ source: 'umt', payload: entry, save: true }), /槽位/);
    assert.throws(() => engine.saveUmtConfig({
      config: { kind: 'unimap.types', version: 1, types: [entry], updatedAt: 0 },
    }), /槽位/);
    assert.equal(engine.types.getType(entry.id), null);
    assert.equal(engine.kernels.vault.readTextIfExists('UniMap/node-types.umt'), null);
  }
});
