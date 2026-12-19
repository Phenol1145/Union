import { isDeepStrictEqual as equal } from 'node:util';
import { codeLines, SelectionError } from '@uni/unidataset';
import {
  MediumError, readMedium, readOrigin, readPin, readSnapshot,
  type Medium, type MediumSelection, type Origin, type Pin, type Snapshot,
} from '@uni/unidataset/medium';

export { SelectionError };

/** Issued by the host for one exact, ordered selection, never accepted over RPC. */
export interface SelectionGrant {
  operation: 'read' | 'produce';
  origin: Snapshot['origin'];
  schema: Pin;
  dependencies: readonly Pin[];
  /** If limited, the adapter must project exactly these record occurrences before returning. */
  fields?: readonly string[];
  unit?: string;
}

/** No default head, ambient path or cached pointer is available to this resolver. */
export interface Scope {
  generation: number;
  currentGeneration(): number;
  grants: readonly SelectionGrant[];
  read(origin: Origin): Snapshot | null;
}

function parseChoice(input: Snapshot['origin']): Origin {
  try {
    return readOrigin(input);
  } catch (error) {
    if (error instanceof MediumError && ['INVALID_RANGE', 'DUPLICATE_ID'].includes(error.code)) {
      throw new SelectionError('OUT_OF_RANGE');
    }
    throw new SelectionError('UNSUPPORTED_RANGE');
  }
}

function verifyRange(selection: MediumSelection, content: Medium, grant: SelectionGrant): void {
  if (selection.kind === 'cells') {
    if (content.kind !== 'block' || content.block.kind !== 'table') throw new SelectionError('SOURCE_MISMATCH');
    const { rows, columns } = content.block;
    if (!equal(selection.rows, rows.map(row => row.id)) ||
        !equal(selection.columns, columns.map(column => column.id)) ||
        !equal(grant.dependencies, columns.map(column => column.schema))) {
      throw new SelectionError('SOURCE_MISMATCH');
    }
  } else if (selection.kind === 'lines') {
    if (content.kind !== 'block' || content.block.kind !== 'code' ||
        content.block.firstLine !== selection.start ||
        codeLines(content.block.source).length !== selection.end - selection.start + 1) {
      throw new SelectionError('SOURCE_MISMATCH');
    }
  }
  if (grant.fields && (content.kind !== 'record' ||
      !equal(content.fields.map(field => field.occurrenceId), grant.fields))) {
    throw new SelectionError('ACCESS_DENIED');
  }
  const units = content.kind === 'record' ? content.fields.filter(field => field.roleId === 'unit') : [];
  if (grant.unit !== undefined || units.length > 0) {
    const value = units[0]?.input;
    if (units.length !== 1 || value.kind !== 'value' || value.type !== 'text' || value.value !== grant.unit) {
      throw new SelectionError('UNIT_MISMATCH');
    }
  }
}

function readSelected(access: Scope, origin: Origin): Snapshot {
  try {
    // Give the adapter a detached request so it cannot change the expected selection.
    const result = access.read(readOrigin(origin));
    if (result) return result;
  } catch (error) {
    if (error instanceof SelectionError) throw new SelectionError(error.code);
    if (error instanceof MediumError) throw new SelectionError('SOURCE_MISMATCH');
  }
  throw new SelectionError('SOURCE_UNAVAILABLE');
}

/**
 * Materialize an authorized reference graph. No partial snapshot escapes, even when
 * a nested source is missing, a cycle is encountered or the host revokes the grant.
 */
export function freezeSelection(source: Snapshot['origin'], access: Scope): Snapshot {
  const origin = parseChoice(source);
  const generation = access.generation;
  // All grants must describe the same decision, even if a nested reader mutates its host.
  let grants: readonly SelectionGrant[];
  try {
    grants = structuredClone(access.grants);
  } catch {
    throw new SelectionError('ACCESS_DENIED');
  }
  const active = new Set<string>();
  let reads = 0;
  const dependencies: Pin[] = [];
  const known = new Set<string>();

  function checkAccess(): void {
    try {
      if (Number.isSafeInteger(generation) && generation >= 0 && access.currentGeneration() === generation) return;
    } catch { /* no way to revalidate */ }
    throw new SelectionError('ACCESS_REVOKED');
  }

  function remember(pin: Pin, positional = false): void {
    const normalized = readPin(pin);
    const key = JSON.stringify(normalized);
    // Root parameters are positional. Only collapse repeated transitive dependencies.
    if (positional || !known.has(key)) dependencies.push(normalized);
    known.add(key);
  }

  function materialize(value: Medium, depth: number): Medium {
    if (depth > 64) throw new SelectionError('SELECTION_LIMIT');
    if (value.kind === 'hole') throw new SelectionError('UNRESOLVED');
    if (value.kind === 'ref') {
      const { target, selection } = value;
      remember(target);
      return resolve({ target, selection }, depth + 1).content;
    }
    if (value.kind === 'record') {
      for (const field of value.fields) field.input = materialize(field.input, depth + 1);
    } else if (value.kind === 'block' && value.block.kind === 'table') {
      for (const row of value.block.rows) row.cells = row.cells.map(cell => materialize(cell, depth + 1));
    }
    return value;
  }

  function resolve(choice: Origin, depth: number): { schema: Pin; content: Medium } {
    const key = JSON.stringify(choice);
    if (active.has(key)) throw new SelectionError('CYCLIC_REFERENCE');
    active.add(key);
    checkAccess();
    const operation = 'target' in choice ? 'read' : 'produce';
    const grant = grants.find(g => g.operation === operation && equal(g.origin, choice));
    if (!grant) throw new SelectionError('ACCESS_DENIED');
    // Acyclic graphs can grow exponentially even at a modest depth.
    if (++reads > 256) throw new SelectionError('SELECTION_LIMIT');
    const result = readSelected(access, choice);
    checkAccess();

    const actual = readOrigin(result.origin);
    if ('target' in actual && 'target' in choice && actual.target.revision !== choice.target.revision) {
      throw new SelectionError('REVISION_MISMATCH');
    }
    const schema = readPin(result.schema);
    if (!equal(actual, choice) || !equal(schema, grant.schema) || !equal(result.dependencies, grant.dependencies)) {
      throw new SelectionError('SOURCE_MISMATCH');
    }
    const content = readMedium(result.content);
    if (content.kind === 'record' && !equal(content.schema, schema)) throw new SelectionError('SOURCE_MISMATCH');
    verifyRange(choice.selection, content, grant);
    for (const dependency of grant.dependencies) remember(dependency, depth === 0);
    const resolved = materialize(content, depth);
    active.delete(key);
    return { schema, content: resolved };
  }

  try {
    const { schema, content } = resolve(origin, 0);
    const snapshot = readSnapshot({ origin, schema, content, dependencies });
    checkAccess();
    return snapshot;
  } catch (error) {
    if (error instanceof SelectionError) throw new SelectionError(error.code);
    throw new SelectionError('SOURCE_MISMATCH');
  }
}
