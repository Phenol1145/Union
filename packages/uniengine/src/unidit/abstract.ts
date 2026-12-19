import { isDeepStrictEqual as equal } from 'node:util';
import { readPin, readSnapshot, type Pin, type Snapshot } from '@uni/unidataset/medium';
import { fail } from './construction.js';

export type Choice = 'keep' | 'abstract' | 'reference' | 'ignore';
export type Choices = Readonly<Record<string, Choice>>;
type Observation = Pin | Snapshot['content'];
export interface RoleSuggestion {
  roleId: string;
  choice: Choice;
  /** Empty means absent. A present null is a v1 value and repeated fields remain ordered. */
  samples: Observation[][];
  optional: boolean;
  same: boolean;
}
export interface Proposal {
  examples: Pin[];
  roles: RoleSuggestion[];
  parameters: string[];
  fixed: string[];
  differences: string[];
  dependencies: ({ roleId: 'measurement'; schema: Pin } & ({ parameter: 'crystal' } | { bound: Pin }))[];
  counterexamples: { code: 'OUT_OF_RANGE'; hundredths: number }[];
}
export interface Arguments {
  crystal?: Pin;
  atom?: readonly string[];
  hundredths?: number;
  unit?: string;
}

function dataObject(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (proto === Object.prototype || proto === null) && Reflect.ownKeys(value).every(key => {
    const item = Object.getOwnPropertyDescriptor(value, key);
    return typeof key === 'string' && item?.enumerable && 'value' in item;
  });
}

export function dataList(value: readonly unknown[]) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      Reflect.ownKeys(value).length !== value.length + 1) return false;
  for (let i = 0; i < value.length; i++) {
    const item = Object.getOwnPropertyDescriptor(value, i);
    if (!item?.enumerable || !('value' in item)) return false;
  }
  return true;
}

const required = ['crystal', 'atom', 'hundredths', 'unit'];
const isUnit = (value: Observation) =>
  'kind' in value && value.kind === 'value' && value.type === 'text' && value.value === '0.01 degree';

/** Compare detached snapshots only. The gateway selects trusted samples and owns confirmation. */
export function proposeType(examples: readonly Snapshot[], choices: Choices = {}): Proposal {
  if (!dataList(examples) || !examples.length) fail('NO_EXAMPLES');
  const sources: Pin[] = [];
  const columns = new Map<string, Observation[][]>();
  function append(role: string, index: number, value: Observation) {
    let samples = columns.get(role);
    if (!samples) {
      samples = Array.from({ length: examples.length }, () => []);
      columns.set(role, samples);
    }
    samples[index].push(value);
  }

  for (const [index, example] of examples.entries()) {
    const { origin, content, schema, dependencies } = readSnapshot(example);
    if (!('target' in origin) || origin.selection.kind !== 'object' || content.kind !== 'record' ||
        schema.id !== 'Torsion' || schema.revision !== '1' || dependencies.length !== 1) fail('INVALID_EXAMPLE');
    const workspace = schema.workspace;
    if (origin.target.workspace !== workspace || dependencies[0].workspace !== workspace ||
        (index && sources[0].workspace !== workspace)) fail('WORKSPACE_MISMATCH');
    if (sources.some(pin => equal(pin, origin.target))) fail('DUPLICATE_EXAMPLE');
    sources.push(origin.target);
    append('crystal', index, dependencies[0]);
    for (const field of [...content.fields].sort((a, b) => a.order - b.order)) {
      if (field.roleId === 'crystal') fail('AMBIGUOUS_ROLE');
      append(field.roleId, index, field.input);
    }
  }

  if (!dataObject(choices)) fail('INVALID_CHOICE');
  if (Object.keys(choices).some(role => !columns.has(role))) fail('UNKNOWN_ROLE');
  const roles: RoleSuggestion[] = [];
  for (const [roleId, samples] of columns) {
    const same = samples.every(row => equal(row, samples[0]));
    // The only implicit constant comes from the approved Torsion@1 schema.
    const unit = roleId === 'unit' && same && samples[0].length === 1 && isUnit(samples[0][0]);
    const choice = Object.hasOwn(choices, roleId) ? choices[roleId] : unit ? 'keep' : 'abstract';
    if (!['keep', 'abstract', 'reference', 'ignore'].includes(choice) ||
        (choice === 'ignore' && required.includes(roleId))) fail('INVALID_CHOICE');
    if (!same && (choice === 'keep' || choice === 'reference')) fail('INCONSISTENT_BINDING');
    roles.push({ roleId, choice, samples, same, optional: samples.some(row => !row.length) });
  }

  const parameters = roles.filter(r => r.choice === 'abstract').map(r => r.roleId);
  const crystal = parameters.includes('crystal') ? { parameter: 'crystal' as const } : { bound: examples[0].dependencies[0] };
  return {
    examples: sources, roles, parameters,
    fixed: roles.filter(r => r.choice === 'keep').map(r => r.roleId),
    differences: roles.filter(r => !r.same).map(r => r.roleId),
    dependencies: [{ roleId: 'measurement', schema: readPin(examples[0].schema), ...crystal }],
    counterexamples: [{ code: 'OUT_OF_RANGE', hundredths: 18001 }],
  };
}

/** Replay the actual ordered fields, including their occurrence IDs, except explicitly ignored annotations. */
export function replayCases(proposal: Proposal, examples: readonly Snapshot[]): { positive: Snapshot[]; negative: Snapshot[] } {
  const ignored = new Set(proposal.roles.filter(r => r.choice === 'ignore').map(r => r.roleId));
  const positive = examples.map(sample => {
    const { content } = sample;
    if (content.kind !== 'record') fail('INVALID_EXAMPLE');
    const fields = content.fields.filter(f => !ignored.has(f.roleId));
    return readSnapshot({ ...sample, content: { ...content, fields } });
  });
  const first = positive[0];
  const negative = proposal.counterexamples.map(({ hundredths }) => {
    const { content } = first;
    if (content.kind !== 'record') fail('INVALID_EXAMPLE');
    const fields = content.fields.map(field => field.roleId !== 'hundredths' ? field : {
      ...field, input: { v: 1, kind: 'value', type: 'integer', value: hundredths },
    });
    return readSnapshot({ ...first, content: { ...content, fields } });
  });
  return { positive, negative };
}

/** Only the declared parameters may replace parts of the authorized template. */
export function instantiate(proposal: Proposal, template: Snapshot, input: Arguments, destination: Pin): Snapshot {
  if (!dataObject(input) ||
      !equal(Object.keys(input).sort(), [...proposal.parameters].sort())) fail('INVALID_ARGUMENTS');
  const { content, schema } = template;
  if (content.kind !== 'record') fail('INVALID_EXAMPLE');
  const crystal = proposal.parameters.includes('crystal') ? readPin(input.crystal) : template.dependencies[0];
  if (crystal.workspace !== destination.workspace) fail('ACCESS_DENIED');
  if (proposal.parameters.includes('atom') &&
      (!input.atom || !dataList(input.atom) || input.atom.length !== 4)) fail('INVALID_ARGUMENTS');
  let atom = 0;
  const fields = [...content.fields].sort((a, b) => a.order - b.order).map(field => {
    const role = field.roleId;
    if (!proposal.parameters.includes(role)) return field;
    const value = role === 'atom' ? input.atom![atom++] : role === 'unit' ? input.unit : input.hundredths;
    return { ...field, input: { v: 1, kind: 'value', type: role === 'hundredths' ? 'integer' : 'text', value } };
  });
  return readSnapshot({ content: { ...content, fields }, schema, dependencies: [crystal],
    origin: { target: destination, selection: { kind: 'object' } } });
}
