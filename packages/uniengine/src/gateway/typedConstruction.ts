import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import {
  check, kernel,
  type CheckOptions, type CheckRequest, type CheckResult, type Evidence,
} from '@uni/type-kernel';
import { readMedium, readPin, readSnapshot, type Pin, type Snapshot } from '@uni/unidataset/medium';
import type { IDbKernel } from '../kernels/db/index.js';
import { TypedGraph, type Use } from '../kernels/pointer/typedGraph.js';
import {
  describeCandidate, expectedEvidence, fail, matchesGoal, openGoal, readDraft, type ConstructionDraft,
} from '../unidit/construction.js';
import {
  dataList, instantiate, proposeType, replayCases, type Arguments, type Choices, type Proposal,
} from '../unidit/abstract.js';
import { CheckedTypeRegistry, type TypeDestination } from '../unidit/typeRegistry.js';
import { freezeSelection, SelectionError, type Scope, type SelectionGrant } from './typedSelection.js';

export { proposeType };
export type { ConstructionDraft, Arguments as ConstructorArguments, Choices, Proposal, TypeDestination };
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
  destination?: Destination;
  current(): boolean;
  request: Request;
  result: CheckResult;
};

type Preview = {
  requestId: string;
  draft: ConstructionDraft;
  generation: number;
  proposal: Proposal;
  examples: Snapshot[];
  current(): boolean;
  confirming: boolean;
};

type Valid = Extract<CheckResult, { status: 'valid' }>;
export type TypeReceipt =
  | Exclude<Receipt, { status: 'committed' }>
  | { status: 'invalid' | 'incomplete' | 'unavailable'; diagnostics: CheckResult['diagnostics'] }
  | (TypeDestination & { status: 'committed'; requestId: string; examples: Valid[]; counterexamples: CheckResult[] });

const origin = (target: Pin) => ({ target, selection: { kind: 'object' as const } });
const key = (pin: Pin) => [pin.workspace, pin.id, pin.revision];
const denied = Object.freeze({ status: 'denied', code: 'ACCESS_DENIED' } as const);
const stale = Object.freeze({ status: 'stale', code: 'STALE_INPUT' } as const);

function refusal(error: unknown) {
  const code = (error as { code?: string }).code;
  if (code === 'STALE_HEAD' || code === 'REVISION_EXISTS' || code === 'STALE_INPUT') return stale;
  if (error instanceof SelectionError || code === 'ACCESS_REVOKED' || code === 'ACCESS_DENIED') return denied;
  throw error;
}

/** One trusted host session per editor. No credentials or grant decisions come from RPC. */
export class TypedConstruction {
  readonly #db: IDbKernel;
  readonly #graph: TypedGraph;
  readonly #host: ConstructionHost;
  readonly #registry: CheckedTypeRegistry;
  readonly #previews = new WeakMap<Proposal, Preview>();
  readonly #pending = new WeakMap<CheckReply, Pending>();
  #latest = '';

  constructor(db: IDbKernel, host: ConstructionHost) {
    this.#db = db;
    this.#graph = new TypedGraph(db);
    this.#host = host;
    this.#registry = new CheckedTypeRegistry(db, this.#graph);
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

  #grant(pin: Pin, accepts: (grant: ConstructionGrant) => boolean = () => true) {
    this.#active();
    return this.#host.scope.grants.find(g => g.operation === 'read' && equal(g.origin, origin(pin)) && accepts(g));
  }

  #snapshot(pin: Pin, draft?: ConstructionDraft, use: 'candidate' | 'example' | 'registry' = 'candidate'): Snapshot {
    if (draft && pin.workspace !== draft.document.workspace) fail('ACCESS_DENIED');
    // Abstraction varies the crystal but still requires a read grant for the exact role and schema.
    const exampleGrant = (g: ConstructionGrant) => draft && g.roleId === draft.roleId &&
      equal(g.schema, draft.expected.schema) && g.dependencies.length === 1 &&
      g.dependencies[0].workspace === draft.document.workspace;
    const grant = this.#grant(pin, g => !draft || use === 'registry' || (use === 'example'
      ? !!exampleGrant(g) : matchesGoal(draft, g.schema, g.dependencies, g.roleId)));
    if (!grant) fail('ACCESS_DENIED');
    const scope = this.#host.scope;
    const nested = !draft ? scope.grants : use === 'registry' ? scope.grants.filter(exampleGrant) : [];
    return freezeSelection(origin(pin), {
      grants: [grant, ...nested],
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

  #watch(pins: Pin[]) {
    const heads = () => pins.map(p => this.#graph.head(p));
    const before = heads();
    return () => equal(before, heads());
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
    const unchanged = this.#watch([draft.document, source, snapshot.schema, ...snapshot.dependencies,
      ...(destination ? [destination.pin] : [])]);
    const current = () => {
      if (!unchanged() || (alias && !equal(alias, this.#graph.resolveAlias(source.workspace, alias.name)))) return false;
      return equal({ ...this.#snapshot(source, draft), origin: snapshot.origin }, snapshot);
    };
    return this.#check({ draft, generation, source, destination, current }, snapshot, options);
  }

  async #check(context: Omit<Pending, 'request' | 'result'>, snapshot: Snapshot, options: CheckOptions): Promise<CheckReply> {
    const { draft, generation } = context;
    const requestId = this.#latest = randomUUID();
    const request = { requestId, kernel, snapshot, expected: draft.expected };
    // Lean only sees the immutable request. No SQLite transaction spans this await.
    const result = await check(request, options);
    try { this.#active(generation); } catch { return { requestId, result: null }; }
    const reply = { requestId, result: structuredClone(result) };
    this.#pending.set(reply, { ...context, request, result });
    return reply;
  }

  async registerChecked(reply: CheckReply): Promise<Receipt> {
    const pending = this.#pending.get(reply);
    if (!pending) return denied;
    this.#pending.delete(reply);
    const { request, result, draft, source, destination, generation, current } = pending;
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
            !current()) return stale;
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
      return refusal(error);
    }
  }

  proposeType(inputs: readonly Pin[], choices: Choices = {}): Proposal {
    const { generation } = this.#host.scope;
    this.#active(generation);
    const draft = readDraft(this.#host.currentDraft());
    if (!dataList(inputs)) fail('INVALID_EXAMPLE');
    const examples = inputs.map(pin => this.#snapshot(readPin(pin), draft, 'example'));
    const proposal = proposeType(examples, choices);
    const current = this.#watch([draft.document, draft.expected.schema, draft.expected.crystal,
      ...proposal.examples, ...examples.flatMap(e => e.dependencies)]);
    const preview = structuredClone(proposal);
    this.#previews.set(preview, {
      requestId: this.#latest = randomUUID(), draft, generation, proposal, examples, current, confirming: false,
    });
    return preview;
  }

  discardType(preview: Proposal) {
    this.#previews.delete(preview);
  }

  /** Only the server-issued preview can be confirmed once. A new edit requires a fresh preview. */
  async confirmType(preview: Proposal, output: TypeDestination, options: CheckOptions = {}): Promise<TypeReceipt> {
    const pending = this.#previews.get(preview);
    if (!pending || pending.confirming) return denied;
    pending.confirming = true;
    const { requestId, draft, generation, proposal, examples } = pending;
    try {
      const definition = readPin(output.definition);
      const method = readPin(output.method);
      if (definition.workspace !== draft.document.workspace || method.workspace !== draft.document.workspace ||
          definition.id === method.id) return denied;
      const verify = () => {
        this.#active(generation);
        if (!this.#previews.has(preview) || !equal(preview, proposal)) fail('ACCESS_DENIED');
        this.#write(definition);
        this.#write(method);
        if (this.#latest !== requestId || !equal(draft, this.#host.currentDraft()) ||
            !equal(draft.document, this.#graph.head(draft.document)) || !pending.current() ||
            this.#graph.head(definition) || this.#graph.head(method)) fail('STALE_INPUT');
        if (!equal(examples, proposal.examples.map(pin => this.#snapshot(pin, draft, 'example')))) fail('STALE_INPUT');
      };
      verify();
      const { positive, negative } = replayCases(proposal, examples);
      const accepted: Valid[] = [];
      const rejected: CheckResult[] = [];
      for (const [index, snapshot] of [...positive, ...negative].entries()) {
        const expected = { schema: draft.expected.schema, crystal: snapshot.dependencies[0] };
        const result = await check({ requestId: randomUUID(), kernel, expected, snapshot }, options);
        verify();
        if (result.status === 'unavailable') return result;
        if (index < positive.length) {
          if (result.status !== 'valid') return result;
          accepted.push(result);
        } else {
          const counter = proposal.counterexamples[index - positive.length];
          if (result.status !== 'invalid' || result.diagnostics[0]?.code !== counter.code) return denied;
          rejected.push(result);
        }
      }
      return this.#db.transaction(() => {
        verify();
        this.#registry.register({ definition, method }, proposal, accepted.map(result => result.evidence));
        this.#active(generation);
        return { status: 'committed', definition, method, requestId, examples: accepted, counterexamples: rejected };
      });
    } catch (error) {
      return refusal(error);
    } finally {
      this.discardType(preview);
    }
  }

  /** A method prepares a new measurement. Its own Lean reply must pass registerChecked. */
  async construct(input: Pin, args: Arguments, output: Pin, options: CheckOptions = {}): Promise<CheckReply> {
    const { generation } = this.#host.scope;
    this.#active(generation);
    const draft = readDraft(this.#host.currentDraft());
    const method = readPin(input);
    const pin = readPin(output);
    if (method.workspace !== draft.document.workspace || pin.workspace !== method.workspace) fail('ACCESS_DENIED');
    this.#write(pin);
    const resolve = () => this.#registry.resolve(method,
      p => this.#snapshot(p, draft, 'registry'), p => this.#snapshot(p, draft, 'example'));
    const binding = resolve();
    const { definition, proposal, examples, template } = binding;
    const snapshot = instantiate(proposal, template, args, pin);
    const unchanged = this.#watch([draft.document, method, definition, pin, draft.expected.schema, draft.expected.crystal,
      ...proposal.examples, ...examples.flatMap(e => e.dependencies)]);
    const current = () => unchanged() && equal(binding, resolve());
    return this.#check({ draft, generation, source: method, destination: { pin, expectedHead: null }, current },
      snapshot, options);
  }

  #proof(pin: Pin): Proof {
    const snapshot = this.#snapshot(pin);
    const row = this.#db.sqlQuery<{ request_id: string; proof_json: string }>(
      `SELECT request_id, proof_json FROM typed_checks WHERE workspace = ? AND object_id = ? AND revision = ?
       ORDER BY rowid DESC LIMIT 1`, key(pin),
    )[0];
    if (!row) fail('UNCHECKED');
    const evidence = expectedEvidence(snapshot);
    const proof: Proof = { request: { requestId: row.request_id, expected: evidence.expected, kernel, snapshot }, evidence };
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
