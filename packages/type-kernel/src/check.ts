import { isDeepStrictEqual } from 'node:util';
import { readMedium, readPin, readSnapshot, MediumError } from '@uni/unidataset/medium';
import type { Medium, Pin, Snapshot } from '@uni/unidataset/medium';
import { kernel, policyDigest, run, sha256 } from './worker.js';
import type { CheckOptions, ServiceError } from './worker.js';

export { kernel, policyDigest, type CheckOptions };

type Target = { schema: Pin; crystal: Pin };
export type CheckRequest = {
  requestId: string;
  expected: Target;
  kernel: typeof kernel;
  snapshot: Snapshot | Extract<Medium, { kind: 'hole' }>;
};
export type Goal = { path: string[]; expected: Target | Pin | string };
export type Diagnostic = Goal & {
  code: ServiceError | 'INCOMPLETE' | 'INVALID_INPUT' | 'POLICY_DENIED' | 'TYPE_MISMATCH' | 'OUT_OF_RANGE';
  actual?: string | number | Pin;
};
export type Evidence = typeof kernel & {
  policyDigest: string;
  inputDigest: string;
  dependencies: Snapshot['dependencies'];
  origin: Snapshot['origin'];
  expected: Target;
};
export type CheckResult = { requestId: string; diagnostics: Diagnostic[]; goals: Goal[] } & (
  | { status: 'valid'; evidence: Readonly<Evidence> }
  | { status: 'incomplete' | 'invalid' | 'unavailable' }
);

function exact(value: unknown, ...keys: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (proto === Object.prototype || proto === null) && Reflect.ownKeys(value).length === keys.length &&
    keys.every(k => {
      const d = Object.getOwnPropertyDescriptor(value, k);
      return d?.enumerable && 'value' in d;
    });
}

function matches(list: readonly string[], approved: readonly string[]): boolean {
  return Array.isArray(list) && list.length === approved.length &&
    Reflect.ownKeys(list).length === approved.length + 1 && approved.every((name, index) => {
      const entry = Object.getOwnPropertyDescriptor(list, index);
      return entry?.enumerable && entry.value === name;
    });
}

function approved(manifest: typeof kernel): boolean {
  return exact(manifest, ...Object.keys(kernel)) &&
    manifest.toolchain === kernel.toolchain && manifest.commit === kernel.commit &&
    manifest.moduleDigest === kernel.moduleDigest &&
    matches(manifest.imports, kernel.imports) && matches(manifest.axioms, kernel.axioms);
}

const at = (field: string, expected: Goal['expected']): Goal => ({
  path: field ? ['measurement', field] : ['measurement'], expected,
});

function reject(requestId: string, code: Diagnostic['code'], goal: Goal, actual?: Diagnostic['actual']): CheckResult {
  const unavailable = ['TIMEOUT', 'CANCELLED', 'BUSY', 'KERNEL_UNAVAILABLE'].includes(code);
  return {
    requestId, status: unavailable ? 'unavailable' : code === 'INCOMPLETE' ? 'incomplete' : 'invalid',
    diagnostics: [{ code, ...goal, ...(actual === undefined ? {} : { actual }) }],
    goals: code === 'INCOMPLETE' ? [goal] : [],
  };
}

/** Both arguments must be in decoder order. This fingerprint conveys no validation or authority. */
export function checkInputDigest(expected: Target, snapshot: Snapshot): string {
  return sha256(JSON.stringify({ expected, snapshot }));
}

/** T1 is a closed constructor for Torsion@1. The caller retains ownership of all drafts. */
export async function check(input: CheckRequest, options: CheckOptions = {}): Promise<CheckResult> {
  if (!exact(input, 'requestId', 'expected', 'snapshot', 'kernel')) {
    return reject('', 'POLICY_DENIED', at('', 'CheckRequest'));
  }
  const { requestId, expected: raw, snapshot: data } = input;
  if (typeof requestId !== 'string' || !requestId.trim() || requestId.length > 256) {
    return reject('', 'INVALID_INPUT', at('', 'requestId'));
  }
  if (!approved(input.kernel)) {
    return reject(requestId, 'POLICY_DENIED', at('', 'kernel'));
  }
  if (!exact(raw, 'schema', 'crystal')) return reject(requestId, 'INVALID_INPUT', at('', 'Torsion'));
  let expected: Target;
  let snapshot: Snapshot;
  try {
    expected = Object.freeze({
      schema: Object.freeze(readPin(raw.schema)), crystal: Object.freeze(readPin(raw.crystal)),
    });
    if (expected.schema.id !== 'Torsion' || expected.schema.revision !== '1') {
      return reject(requestId, 'TYPE_MISMATCH', at('', 'Torsion@1'), expected.schema);
    }
    if (exact(data, 'v', 'kind', 'expected', 'path')) {
      const draft = readMedium(data);
      if (draft.kind !== 'hole' || !isDeepStrictEqual(draft.expected, expected.schema)) {
        return reject(requestId, 'TYPE_MISMATCH', at('', expected.schema));
      }
      return reject(requestId, 'INCOMPLETE', { path: draft.path, expected });
    }
    snapshot = readSnapshot(data);
  } catch (error) {
    const goal = at('', 'Snapshot');
    if (error instanceof MediumError) goal.path.push(...error.path.map(String));
    return reject(requestId, 'INVALID_INPUT', goal);
  }

  const { content, dependencies, origin, schema } = snapshot;
  if (content.kind !== 'record' || !isDeepStrictEqual(schema, expected.schema) || origin.selection.kind !== 'object') {
    return reject(requestId, 'TYPE_MISMATCH', at('', expected), schema);
  }
  if ('target' in origin && origin.target.workspace !== expected.crystal.workspace) {
    return reject(requestId, 'TYPE_MISMATCH', at('origin', expected.crystal.workspace), origin.target.workspace);
  }
  const crystal = at('crystal', expected.crystal);
  const atoms = content.fields.filter(f => f.roleId === 'atom');
  const angles = content.fields.filter(f => f.roleId === 'hundredths');
  const units = content.fields.filter(f => f.roleId === 'unit');
  if (atoms.length + angles.length + units.length !== content.fields.length) {
    return reject(requestId, 'TYPE_MISMATCH', at('', expected));
  }
  const atom = at('atom', 'text');
  const angle = at('hundredths', 'integer');
  const unit = at('unit', '0.01 degree');
  const goals: Goal[] = [];
  const mistakes: Diagnostic[] = [];
  function mismatch(goal: Goal, actual?: Diagnostic['actual']) {
    mistakes.push({ code: 'TYPE_MISMATCH', ...goal, ...(actual === undefined ? {} : { actual }) });
  }
  for (const [fields, count, goal] of [
    [dependencies, 1, crystal], [atoms, 4, atom], [angles, 1, angle], [units, 1, unit],
  ] as const) {
    if (fields.length < count) goals.push(goal);
    if (fields.length > count) mismatch(goal, fields.length);
  }
  for (const { input: value, occurrenceId } of atoms) {
    if (value.kind !== 'value' || value.type !== 'text' || !value.value.trim()) {
      mismatch({ ...atom, path: [...atom.path, occurrenceId] });
    }
  }
  const u = units[0]?.input;
  if (u && (u.kind !== 'value' || u.type !== 'text' || u.value !== unit.expected)) mismatch(unit);
  const n = angles[0]?.input;
  const hundredths = n?.kind === 'value' && n.type === 'integer' ? n.value : undefined;
  if (n && hundredths === undefined) mismatch(angle, n.kind === 'value' ? n.type : n.kind);
  if (goals.length || mistakes.length || hundredths === undefined) {
    const diagnostics = mistakes.concat(goals.map(goal => ({ code: 'INCOMPLETE' as const, ...goal })));
    return { requestId, status: mistakes.length ? 'invalid' : 'incomplete', goals, diagnostics };
  }
  const inputDigest = checkInputDigest(expected, snapshot);
  const actual = dependencies[0];
  const code = await run({ digest: inputDigest, expected: expected.crystal, actual, hundredths }, options);
  // Even a successful response cannot conflate two pins across different JSON runtimes.
  if (code === 'TYPE_MISMATCH' || (code === 'VALID' && !isDeepStrictEqual(actual, expected.crystal))) {
    return reject(requestId, 'TYPE_MISMATCH', crystal, actual);
  }
  if (code === 'OUT_OF_RANGE') return reject(requestId, code, at('hundredths', '[-18000, 18000]'), hundredths);
  if (code !== 'VALID') return reject(requestId, code, at('', expected));
  return {
    requestId, status: 'valid', goals: [], diagnostics: [],
    evidence: Object.freeze({ ...kernel, policyDigest, inputDigest, origin, dependencies, expected }),
  };
}
