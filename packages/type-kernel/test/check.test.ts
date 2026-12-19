import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildTypedViewsFixture } from '../../../scripts/workflow/typed-views.fixture.mjs';
import { check, kernel } from '../dist/check.js';

const moduleSource = readFileSync(new URL('../Union/Check.lean', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
function sample(index = 0) {
  const { graph, snapshots: { measurement } } = buildTypedViewsFixture();
  const candidate = graph.candidates[index];
  measurement.dependencies = [candidate.crystal];
  measurement.origin.target = candidate.target;
  measurement.content.fields[4].input.value = candidate.hundredths;
  return {
    requestId: 'r1', kernel,
    expected: { schema: measurement.schema, crystal: graph.crystal },
    snapshot: measurement,
  };
}

function rejected(result, status, code, field?) {
  assert.equal(result.status, status);
  assert.equal(result.diagnostics[0].code, code);
  assert.ok(!('evidence' in result));
  if (field) {
    assert.deepEqual(result.diagnostics[0].path, ['measurement', field]);
    assert.ok(result.diagnostics[0].expected);
  }
}

test('Lean constructs −45° for the selected revision and reproduces environment and input evidence', async () => {
  const request = sample();
  const before = structuredClone(request);
  const pending = check(request);
  request.snapshot.content.fields[4].input.value = 18100;
  request.expected.crystal.revision = 'stale';
  const result = await pending;
  assert.equal(result.status, 'valid', JSON.stringify(result));
  assert.deepEqual(result, await check(before));
  assert.equal(result.requestId, 'r1');
  const { evidence } = result;
  assert.deepEqual(evidence.dependencies, before.snapshot.dependencies);
  assert.deepEqual(evidence.origin, before.snapshot.origin);
  assert.equal(evidence.toolchain, 'leanprover/lean4:v4.36.0');
  assert.equal(evidence.moduleDigest, createHash('sha256').update(moduleSource).digest('hex'));
  assert.deepEqual(evidence.axioms, []);
  for (const k of ['policyDigest', 'inputDigest']) assert.match(evidence[k], /^[a-f0-9]{64}$/);
  const copy = sample();
  copy.snapshot.origin.target.id = 'M5';
  assert.notEqual((await check(copy)).evidence.inputDigest, evidence.inputDigest);
});

test('revision, identity, workspace and signed bounds are checked by the dependent constructor', async () => {
  const old = await check(sample(1));
  rejected(old, 'invalid', 'TYPE_MISMATCH', 'crystal');
  assert.deepEqual(old.diagnostics[0].actual, sample(1).snapshot.dependencies[0]);
  assert.deepEqual(old.diagnostics[0].expected, sample().expected.crystal);
  for (const key of ['id', 'workspace']) {
    const other = sample();
    other.snapshot.dependencies[0][key] = 'another';
    rejected(await check(other), 'invalid', 'TYPE_MISMATCH', 'crystal');
  }
  for (const value of [18100, -18001, 18000, -18000, 0]) {
    const input = sample(2);
    input.snapshot.content.fields[4].input.value = value;
    const result = await check(input);
    if (Math.abs(value) > 18000) rejected(result, 'invalid', 'OUT_OF_RANGE', 'hundredths');
    else assert.equal(result.status, 'valid');
  }
});

test('a hole or missing field returns a typed goal, text and explicit null are not integers', async () => {
  const request = sample();
  const draft = buildTypedViewsFixture().draft;
  const empty = await check({ ...request, snapshot: draft });
  rejected(empty, 'incomplete', 'INCOMPLETE');
  assert.deepEqual(empty.goals[0], { path: draft.path, expected: request.expected });
  for (const [index, role, type] of [[0, 'atom', 'text'], [4, 'hundredths', 'integer'], [5, 'unit', '0.01 degree']]) {
    const missing = sample();
    missing.snapshot.content.fields.splice(index, 1);
    const result = await check(missing);
    rejected(result, 'incomplete', 'INCOMPLETE', role);
    assert.equal(result.goals[0].expected, type);
  }
  for (const [type, value] of [['text', '-4500'], ['number', -4500], ['null', null]]) {
    const bad = sample();
    Object.assign(bad.snapshot.content.fields[4].input, { type, value });
    rejected(await check(bad), 'invalid', 'TYPE_MISMATCH', 'hundredths');
  }
  const duplicate = sample();
  duplicate.snapshot.content.fields[5].roleId = 'hundredths';
  rejected(await check(duplicate), 'invalid', 'TYPE_MISMATCH', 'hundredths');
});

test('the request is closed data. No imports, axioms, executable text, or legacy sorry role become proofs', async t => {
  const logs = ['log', 'warn', 'error', 'info', 'debug'].map(key => t.mock.method(console, key, () => {}));
  const write = process.stderr.write.bind(process.stderr);
  const stderr: string[] = [];
  t.mock.method(process.stderr, 'write', (chunk, ...rest) => { stderr.push(String(chunk)); return write(chunk, ...rest); });
  for (const extra of [{ imports: ['IO'] }, { axioms: ['sorryAx'] }, { proof: 'by sorry' },
    { tactics: ['admit'] }, { kernel: { ...kernel, imports: ['Mathlib'] } },
    { kernel: { ...kernel, axioms: ['unchecked'] } }, { kernel: { ...kernel, toolchain: 'latest' } }]) {
    rejected(await check({ ...sample(), ...extra }), 'invalid', 'POLICY_DENIED');
  }
  const request = sample();
  const raw = '  sorryAx\nimport IO\r\n#eval IO.println "sentinel"\n';
  const fields = request.snapshot.content.fields;
  fields[0].input.value = raw;
  const accepted = await check(request);
  assert.equal(accepted.status, 'valid');
  // Lean stderr is never relayed: any stderr chunk turns the reply into KERNEL_UNAVAILABLE.
  assert.ok(!JSON.stringify(accepted).includes('sentinel'));
  fields[0].roleId = 'sorry';
  const original = structuredClone(request);
  const rejectedLegacy = await check(request);
  assert.equal(rejectedLegacy.status, 'invalid');
  assert.deepEqual(request, original);
  assert.ok(!JSON.stringify(rejectedLegacy).includes('sentinel'));
  assert.ok(!JSON.stringify(rejectedLegacy.diagnostics).includes('sentinel'));
  assert.ok(logs.every(log => log.mock.callCount() === 0));
  assert.ok(stderr.every(chunk => !chunk.includes('sentinel')));
});

test('Lean checks transitive axioms even when a syntactically complete proof is supplied', () => {
  for (const body of ['sorry', 'unapproved']) {
    const altered = 'axiom unapproved : False\n' + 'def bogus : False := ' + body + '\n';
    const source = moduleSource.replace('def construct ', altered + 'def construct ')
      .replace('⟨n, bounded⟩', '⟨n, And.intro bounded.1 (False.elim bogus)⟩');
    const result = spawnSync('lean', ['--stdin'], {
      input: source, cwd: new URL('..', import.meta.url), encoding: 'utf8', timeout: 15000,
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, /unapproved axiom/);
  }
});

test('timeout, cancellation, unavailable executable and saturation fail closed without receipt', async () => {
  const request = sample();
  rejected(await check(request, { timeoutMs: 1 }), 'unavailable', 'TIMEOUT');
  const controller = new AbortController();
  const pending = check(request, { signal: controller.signal });
  controller.abort();
  rejected(await pending, 'unavailable', 'CANCELLED');
  rejected(await check(request, { signal: controller.signal }), 'unavailable', 'CANCELLED');
  const path = process.env.PATH;
  try {
    process.env.PATH = '';
    rejected(await check(request), 'unavailable', 'KERNEL_UNAVAILABLE');
  } finally { process.env.PATH = path; }
  const tasks = [check(request), check(request)];
  rejected(await check(request), 'unavailable', 'BUSY');
  for (const result of await Promise.all(tasks)) assert.equal(result.status, 'valid');
});

test('missing fields are reported together, any mistyped field still blocks checking', async () => {
  const request = sample();
  request.snapshot.content.fields = [];
  request.snapshot.dependencies = [];
  const result = await check(request);
  assert.equal(result.status, 'incomplete');
  assert.deepEqual(result.goals.map(g => g.path[1]), ['crystal', 'atom', 'hundredths', 'unit']);
  const other = sample();
  other.snapshot.content.fields[0].input.value = '';
  other.snapshot.content.fields.pop();
  const invalid = await check(other);
  assert.equal(invalid.status, 'invalid');
  assert.deepEqual(invalid.diagnostics[0].path, ['measurement', 'atom', 'field-0']);
  assert.equal(invalid.goals[0].expected, '0.01 degree');
});

test('wrong schema, wrong unit, ambiguous dependencies and malformed wire data cannot issue evidence', async () => {
  const wrong = sample();
  wrong.snapshot.schema = { ...wrong.snapshot.schema, revision: '2' };
  wrong.snapshot.content.schema = wrong.snapshot.schema;
  rejected(await check(wrong), 'invalid', 'TYPE_MISMATCH');
  const noUnit = sample();
  noUnit.snapshot.content.fields[5].input.value = 'rad';
  rejected(await check(noUnit), 'invalid', 'TYPE_MISMATCH', 'unit');
  const duplicate = sample();
  duplicate.snapshot.dependencies.push(duplicate.expected.crystal);
  rejected(await check(duplicate), 'invalid', 'TYPE_MISMATCH', 'crystal');
  const malformed = sample();
  malformed.snapshot.content.fields[4].input.value = 0.25;
  rejected(await check(malformed), 'invalid', 'INVALID_INPUT');
  let calls = 0;
  Object.defineProperty(malformed.snapshot.content.fields[4].input, 'value', { get: () => ++calls });
  rejected(await check(malformed), 'invalid', 'INVALID_INPUT');
  assert.equal(calls, 0);
});

test('nonzero exit, mismatched toolchain, extra stdout and oversized replies never yield evidence',
  { skip: process.platform === 'win32' }, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'lean-test-'));
    const path = process.env.PATH;
    t.after(() => { process.env.PATH = path; rmSync(dir, { recursive: true, force: true }); });
    process.env.PATH = dir;
    for (const command of ['exit 1', 'echo broken', 'echo \'{"code":"VALID","version":"4.35.0"}\'',
      'printf "%2048s" ""']) {
      writeFileSync(join(dir, 'lean'), '#!/bin/sh\nread -r payload\n' + command + '\n', { mode: 0o700 });
      rejected(await check(sample()), 'unavailable', 'KERNEL_UNAVAILABLE');
    }
  });

test('policy checks reject accessors in import lists before executing any code', async () => {
  const imports = [...kernel.imports];
  let calls = 0;
  Object.defineProperty(imports, 0, { get: () => { calls++; return kernel.imports[0]; } });
  rejected(await check({ ...sample(), kernel: { ...kernel, imports } }), 'invalid', 'POLICY_DENIED');
  assert.equal(calls, 0);
});

test('a measurement stored in the graph must share its workspace with the pinned crystal', async () => {
  const otherOrigin = sample();
  otherOrigin.snapshot.origin.target.workspace = 'remote';
  rejected(await check(otherOrigin), 'invalid', 'TYPE_MISMATCH', 'origin');
  const otherDependency = sample();
  otherDependency.expected.crystal.workspace = 'remote';
  otherDependency.snapshot.dependencies[0].workspace = 'remote';
  rejected(await check(otherDependency), 'invalid', 'TYPE_MISMATCH', 'origin');

  const file = sample();
  file.snapshot.origin = { artifactDigest: 'external-file', selection: { kind: 'object' } };
  assert.equal((await check(file)).status, 'valid');
});

test('pins that change in UTF-8 must not become equal after the Lean JSON round trip', async () => {
  const input = sample();
  input.expected.crystal.revision = '2\ud800';
  input.snapshot.dependencies[0].revision = '2\ud801';
  rejected(await check(input), 'invalid', 'INVALID_INPUT');
  input.expected.crystal.revision = input.snapshot.dependencies[0].revision = '2🧊';
  assert.equal((await check(input)).status, 'valid');
});
