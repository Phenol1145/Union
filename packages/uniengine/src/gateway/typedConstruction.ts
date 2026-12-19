import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import {
  check, checkInputDigest, kernel, policyDigest,
  type CheckOptions, type CheckRequest, type CheckResult, type Evidence,
} from '@uni/type-kernel';
import { readMedium, readPin, readSnapshot, type Pin, type Snapshot } from '@uni/unidataset/medium';
import type { IDbKernel } from '../kernels/db/index.js';
import { TypedGraph, type TypedAlias, type Use } from '../kernels/pointer/typedGraph.js';
import {
  describeCandidate, fail, matchesGoal, openGoal, readDraft, type ConstructionDraft,
} from '../unidit/construction.js';
import { freezeSelection, SelectionError, type Scope, type SelectionGrant } from './typedSelection.js';

export type { ConstructionDraft };
export type ConstructionGrant = SelectionGrant & { label?: string; roleId?: string };
export interface ConstructionHost {
  scope: Pick<Scope, 'generation' | 'currentGeneration'> & { grants: readonly ConstructionGrant[] };
  currentDraft(): ConstructionDraft;
  canWrite(pin: Pin): boolean;
}

type Destination = { pin: Pin; expectedHead: string | null };
type Options = CheckOptions & { alias?: string; saveAs?: Destination };
type Request = CheckRequest & { snapshot: Snapshot };
type Proof = { request: Request; evidence: Readonly<Evidence> };
export type CheckReply = { requestId: string; result: CheckResult | null };
export type Receipt =
  | { status: 'committed'; pin: Pin; requestId: string; inputDigest: string }
  | { status: 'stale'; code: 'STALE_INPUT' }
  | { status: 'denied'; code: 'ACCESS_DENIED' };

type Pending = {
  draft: ConstructionDraft;
  generation: number;
  source: Pin;
  alias?: TypedAlias;
  destination?: Destination;
  heads: (Pin | undefined)[];
  request: Request;
  result: CheckResult;
};

const origin = (target: Pin) => ({ target, selection: { kind: 'object' as const } });
const key = (pin: Pin) => [pin.workspace, pin.id, pin.revision];
const denied = Object.freeze({ status: 'denied', code: 'ACCESS_DENIED' } as const);
const stale = Object.freeze({ status: 'stale', code: 'STALE_INPUT' } as const);

/** One trusted host session per editor. No credentials or grant decisions come from RPC. */
export class TypedConstruction {
  readonly #db: IDbKernel;
  readonly #graph: TypedGraph;
  readonly #host: ConstructionHost;
  readonly #pending = new WeakMap<CheckReply, Pending>();
  #latest = '';

  constructor(db: IDbKernel, host: ConstructionHost) {
    this.#db = db;
    this.#graph = new TypedGraph(db);
    this.#host = host;
    db.sqlExec(`CREATE TABLE IF NOT EXISTS typed_checks (
      workspace TEXT NOT NULL, object_id TEXT NOT NULL, revision TEXT NOT NULL,
      request_id TEXT PRIMARY KEY, proof_json TEXT NOT NULL,
      FOREIGN KEY(workspace, object_id, revision) REFERENCES typed_revisions
    )`);
    db.sqlExec('CREATE INDEX IF NOT EXISTS idx_typed_checks ON typed_checks(workspace, object_id, revision)');
  }

  #active(generation = this.#host.scope.generation) {
    const scope = this.#host.scope;
    try {
      if (Number.isSafeInteger(generation) && generation >= 0 &&
          generation === scope.generation && scope.currentGeneration() === generation) return;
    } catch { /* unavailable authorization fails closed */ }
    fail('ACCESS_REVOKED');
  }

  #grant(pin: Pin, draft?: ConstructionDraft) {
    this.#active();
    return this.#host.scope.grants.find(g => g.operation === 'read' && equal(g.origin, origin(pin)) &&
      (!draft || matchesGoal(draft, g.schema, g.dependencies, g.roleId)));
  }

  #snapshot(pin: Pin, draft?: ConstructionDraft): Snapshot {
    const grant = this.#grant(pin, draft);
    if (!grant || (draft && pin.workspace !== draft.document.workspace)) fail('ACCESS_DENIED');
    const scope = this.#host.scope;
    return freezeSelection(origin(pin), {
      grants: draft ? [grant] : [grant, ...scope.grants],
      generation: scope.generation, currentGeneration: () => scope.currentGeneration(),
      read: selected => {
        if (!('target' in selected) || selected.selection.kind !== 'object') return null;
        const content = this.#graph.read(selected.target);
        if (content?.kind !== 'record') return null;
        return {
          origin: origin(selected.target), content, schema: content.schema,
          dependencies: this.#graph.dependenciesOf(selected.target),
        };
      },
    });
  }

  #write(pin: Pin) {
    this.#active();
    if (this.#host.canWrite({ ...pin }) !== true) fail('ACCESS_DENIED');
  }

  openGoal() {
    this.#active();
    return openGoal(readDraft(this.#host.currentDraft()));
  }

  /** Discovery never mints a commit token. Recheck the actual selection on confirmation. */
  async candidates(only?: Pin, options: CheckOptions = {}) {
    const { generation } = this.#host.scope;
    this.#active(generation);
    const draft = readDraft(this.#host.currentDraft());
    const rows: ReturnType<typeof describeCandidate>[] = [];
    for (const grant of structuredClone(this.#host.scope.grants)) {
      if (grant.operation !== 'read' || !('target' in grant.origin) || grant.origin.selection.kind !== 'object' ||
          !matchesGoal(draft, grant.schema, grant.dependencies, grant.roleId)) continue;
      const pin = grant.origin.target;
      if (pin.workspace !== draft.document.workspace || (only && !equal(pin, only))) continue;
      const snapshot = this.#snapshot(pin, draft);
      const result = await check({ requestId: randomUUID(), kernel, snapshot, expected: draft.expected }, options);
      this.#active(generation);
      if (!equal(draft, this.#host.currentDraft())) fail('STALE_INPUT');
      rows.push(describeCandidate(draft, pin, grant.label ?? pin.id, result));
    }
    return rows;
  }

  #heads(document: Pin, source: Pin, snapshot: Snapshot, destination?: Destination) {
    const pins = [document, source, snapshot.schema, ...snapshot.dependencies];
    if (destination) pins.push(destination.pin);
    return pins.map(p => this.#graph.head(p));
  }

  async check(input: Pin, options: Options = {}): Promise<CheckReply> {
    const generation = this.#host.scope.generation;
    this.#active(generation);
    const draft = readDraft(this.#host.currentDraft());
    const source = readPin(input);
    const selected = this.#snapshot(source, draft);
    const alias = options.alias === undefined ? undefined : this.#graph.resolveAlias(source.workspace, options.alias);
    if (options.alias !== undefined && !equal(alias?.target, source)) fail('ACCESS_DENIED');
    const destination = options.saveAs && {
      pin: readPin(options.saveAs.pin), expectedHead: options.saveAs.expectedHead,
    };
    if (destination && destination.pin.workspace !== source.workspace) fail('ACCESS_DENIED');
    if (destination) this.#write(destination.pin);
    const snapshot = destination ? readSnapshot({ ...selected, origin: origin(destination.pin) }) : selected;
    const heads = this.#heads(draft.document, source, snapshot, destination);
    const requestId = this.#latest = randomUUID();
    const request = { requestId, kernel, snapshot, expected: draft.expected };
    // Lean only sees the immutable request. No SQLite transaction spans this await.
    const result = await check(request, options);
    try { this.#active(generation); } catch { return { requestId, result: null }; }
    const reply = { requestId, result: structuredClone(result) };
    this.#pending.set(reply, { draft, generation, source, alias, destination, heads, request, result });
    return reply;
  }

  async registerChecked(reply: CheckReply): Promise<Receipt> {
    const pending = this.#pending.get(reply);
    if (!pending) return denied;
    this.#pending.delete(reply);
    const { request, result, draft, source, alias, destination, generation, heads } = pending;
    const { requestId, snapshot } = request;
    const pin = destination?.pin ?? source;
    if (result.status !== 'valid' || result.goals.length || result.diagnostics.length ||
        result.requestId !== requestId || reply.requestId !== requestId || !equal(reply.result, result)) return denied;
    try {
      return this.#db.transaction(() => {
        this.#active(generation);
        this.#write(pin);
        if (this.#latest !== requestId || !equal(draft, this.#host.currentDraft()) ||
            !equal(draft.document, this.#graph.head(draft.document)) ||
            !equal(heads, this.#heads(draft.document, source, snapshot, destination)) ||
            (alias && !equal(alias, this.#graph.resolveAlias(source.workspace, alias.name)))) return stale;
        const selected = this.#snapshot(source, draft);
        if (!equal({ ...selected, origin: snapshot.origin }, snapshot)) return stale;
        if (destination) {
          this.#graph.compose({ ...destination, content: snapshot.content, dependencies: snapshot.dependencies });
        }
        const proof: Proof = { request, evidence: result.evidence };
        this.#db.sqlExec('INSERT INTO typed_checks VALUES (?, ?, ?, ?, ?)', [
          ...key(pin), requestId, JSON.stringify(proof),
        ]);
        this.#active(generation);
        return { status: 'committed', pin, requestId, inputDigest: result.evidence.inputDigest };
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'STALE_HEAD' || code === 'REVISION_EXISTS') return stale;
      if (code === 'ACCESS_REVOKED' || code === 'ACCESS_DENIED') return denied;
      throw error;
    }
  }

  #proof(pin: Pin): Proof {
    const snapshot = this.#snapshot(pin);
    const row = this.#db.sqlQuery<{ request_id: string; proof_json: string }>(
      `SELECT request_id, proof_json FROM typed_checks WHERE workspace = ? AND object_id = ? AND revision = ?
       ORDER BY rowid DESC LIMIT 1`, key(pin),
    )[0];
    if (!row) fail('UNCHECKED');
    const { schema, origin, dependencies } = snapshot;
    if (dependencies.length !== 1) fail('EVIDENCE_MISMATCH');
    const expected = { schema, crystal: dependencies[0] };
    const proof: Proof = {
      request: { requestId: row.request_id, expected, kernel, snapshot },
      evidence: { ...kernel, policyDigest, expected, origin, dependencies, inputDigest: checkInputDigest(expected, snapshot) },
    };
    let stored: unknown;
    try { stored = JSON.parse(row.proof_json); } catch { fail('EVIDENCE_MISMATCH'); }
    if (!equal(stored, proof)) fail('EVIDENCE_MISMATCH');
    return proof;
  }

  async replay(input: Pin, options: CheckOptions = {}) {
    const generation = this.#host.scope.generation;
    const { request, evidence } = this.#proof(readPin(input));
    const result = await check(request, options);
    this.#active(generation);
    if (result.status === 'unavailable') return result;
    if (result.status !== 'valid' || !equal(result.evidence, evidence)) fail('EVIDENCE_MISMATCH');
    return result;
  }

  /** Create a record of pinned references. The record itself acquires no proof. */
  reuse(input: Pin, value: unknown) {
    const pin = readPin(input);
    const content = readMedium(value);
    this.#db.transaction(() => {
      this.#write(pin);
      if (content.kind !== 'record' || !content.fields.length) fail('INVALID_REFERENCE');
      for (const { input } of content.fields) {
        if (input.kind !== 'ref' || input.selection.kind !== 'object') fail('INVALID_REFERENCE');
        this.#proof(input.target);
      }
      this.#graph.compose({ pin, expectedHead: null, content });
      this.#active();
    });
  }

  #visibleOwner(owner: Pin) {
    const grant = this.#grant(owner);
    if (!grant || grant.fields) return false;
    try {
      this.#snapshot(owner);
      return true;
    } catch (error) {
      if (error instanceof SelectionError && error.code !== 'ACCESS_REVOKED') return false;
      throw error;
    }
  }

  impacts(input: Pin): Use[] {
    const pin = readPin(input);
    this.#proof(pin);
    const visible = new Map<string, boolean>();
    const uses = this.#graph.usesOf(pin).filter(({ owner }) => {
      const id = JSON.stringify(key(owner));
      if (!visible.has(id)) visible.set(id, this.#visibleOwner(owner) && equal(this.#graph.head(owner), owner));
      return visible.get(id);
    });
    this.#active();
    return uses;
  }

  /** Explicitly upgrade one whole-object, top-level reference in a visible owner. */
  upgrade(input: Pin, occurrenceId: string, replacement: Pin, revision: string) {
    const owner = readPin(input);
    const target = readPin(replacement);
    const pin = readPin({ ...owner, revision });
    this.#db.transaction(() => {
      this.#write(pin);
      if (!this.#visibleOwner(owner)) fail('ACCESS_DENIED');
      const content = this.#graph.read(owner);
      if (content?.kind !== 'record') fail('INVALID_REFERENCE');
      const field = content.fields.find(f => f.occurrenceId === occurrenceId);
      if (field?.input.kind !== 'ref' || field.input.selection.kind !== 'object') fail('INVALID_REFERENCE');
      const previous = field.input.target;
      if (previous.id !== target.id || previous.workspace !== target.workspace || equal(previous, target) ||
          !equal(this.#proof(previous).request.expected, this.#proof(target).request.expected)) fail('INVALID_REFERENCE');
      field.input.target = target;
      const contains = this.#graph.fieldsOf(owner).filter(f => f.relation === 'contains').map(f => f.occurrenceId);
      this.#graph.compose({
        pin, expectedHead: owner.revision, content, contains, dependencies: this.#graph.dependenciesOf(owner),
      });
      this.#active();
    });
  }
}
