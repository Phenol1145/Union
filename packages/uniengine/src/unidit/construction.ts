import { isDeepStrictEqual as equal } from 'node:util';
import { readMedium, readPin, type Pin, type Snapshot } from '@uni/unidataset/medium';
import { checkInputDigest, kernel, policyDigest, type CheckRequest, type CheckResult, type Evidence } from '@uni/type-kernel';

export interface ConstructionDraft {
  id: string;
  version: number;
  document: Pin;
  roleId: string;
  path: string[];
  expected: CheckRequest['expected'];
}

export function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

/** Keep the editor's mutable state out of the worker request and the commit guard. */
export function readDraft(input: ConstructionDraft): ConstructionDraft {
  const { id, version, roleId, path, expected } = input;
  const document = readPin(input.document);
  const crystal = readPin(expected.crystal);
  const hole = readMedium({ v: 1, kind: 'hole', expected: expected.schema, path });
  if (typeof id !== 'string' || !id.trim() || typeof roleId !== 'string' || !roleId.trim() ||
      !Number.isSafeInteger(version) || version < 0 || hole.kind !== 'hole' || !hole.path.length ||
      hole.expected.workspace !== document.workspace || crystal.workspace !== document.workspace ||
      hole.expected.id !== 'Torsion' || hole.expected.revision !== '1') fail('INVALID_GOAL');
  return { id, version, document, roleId, path: hole.path, expected: { schema: hole.expected, crystal } };
}

export function openGoal(draft: ConstructionDraft) {
  return {
    draftId: draft.id, version: draft.version, roleId: draft.roleId,
    goals: [{ path: draft.path, expected: draft.expected }],
    // Constructors prepare a draft. Neither the method nor the unfilled goal is an instance.
    methods: [{ kind: 'constructor' as const, schema: draft.expected.schema, roles: ['atom', 'hundredths', 'unit'] }],
  };
}

/** Keep mismatched crystal revisions available for a precise diagnostic. */
export function matchesGoal(draft: ConstructionDraft, schema: Pin, dependencies: readonly Pin[], roleId?: string) {
  const crystal = dependencies[0];
  return roleId === draft.roleId && equal(schema, draft.expected.schema) &&
    dependencies.length === 1 && crystal.workspace === draft.expected.crystal.workspace &&
    crystal.id === draft.expected.crystal.id;
}

/** Kernel diagnostics are relative to its measurement root. Preserve the editor's field prefix. */
export function describeCandidate(draft: ConstructionDraft, pin: Pin, label: string, result: CheckResult) {
  const locate = <T extends { path: string[] }>(item: T) => ({
    ...item, path: [...draft.path, ...item.path.slice(1)],
  });
  const { schema, crystal } = draft.expected;
  const reason = result.status === 'valid'
    ? `${draft.roleId} · ${schema.id}@${schema.revision} · ${crystal.id}@${crystal.revision}`
    : result.diagnostics.map(d => d.code).join(', ');
  return {
    kind: 'instance' as const, pin, label, roleId: draft.roleId, reason, status: result.status,
    diagnostics: result.diagnostics.map(locate), goals: result.goals.map(locate),
  };
}

/** Recompute the binding, never a proof of successful validation on its own. */
export function expectedEvidence(snapshot: Snapshot): Evidence {
  const { schema, origin, dependencies } = snapshot;
  if (dependencies.length !== 1) fail('EVIDENCE_MISMATCH');
  const expected = { schema, crystal: dependencies[0] };
  return { ...kernel, policyDigest, expected, origin, dependencies, inputDigest: checkInputDigest(expected, snapshot) };
}
