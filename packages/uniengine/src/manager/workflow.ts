import { sha256Hex } from '../kernels/index.js';
import type { ManagerStore } from './store.js';

interface Scope {
  projectId: string;
  projectKey: string;
  flowId: string;
}
interface Operation extends Scope {
  operationId: string;
}
interface Row {
  project_id: string;
  project_key: string;
  flow_id: string;
  input_hash: string;
  input_version: string;
  target_version: string;
  issue_id: string | null;
  identifier: string | null;
  status: 'committed' | 'stale';
}
type Receipt = Operation & (
  | { status: 'not_found' | 'unknown' | 'stale' }
  | { status: 'committed'; inputVersion: string; targetVersion: string; issueId: string; identifier: string }
);
type Failure = 'STALE_TARGET' | 'OPERATION_CONFLICT' | 'OUTCOME_UNKNOWN';

export class WorkflowConflict extends Error {
  constructor(public readonly reason: Failure) { super(reason); }
}

const scopeKeys = ['projectId', 'projectKey', 'flowId'] as const;
const operationKeys = [...scopeKeys, 'operationId'] as const;
const writeKeys = [...operationKeys, 'inputVersion', 'targetVersion', 'title'] as const;
const digest = /^[0-9a-f]{64}$/;

function validate<K extends string>(
  p: Record<string, unknown>, keys: readonly K[]
): asserts p is Record<string, unknown> & Record<K, string> {
  if (Object.keys(p).length !== keys.length ||
      keys.some(k => !Object.hasOwn(p, k) || typeof p[k] !== 'string')) {
    throw new Error('Invalid workflow parameters');
  }
  const v = p as Record<string, string>;
  if (!/^proj_[0-9A-HJKMNP-TV-Z]{26}$/.test(v.projectId) ||
      !/^[A-Z][A-Z0-9_]{0,15}$/.test(v.projectKey) ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(v.flowId) ||
      (Object.hasOwn(p, 'operationId') && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v.operationId)) ||
      (Object.hasOwn(p, 'title') && (!digest.test(v.inputVersion) || !digest.test(v.targetVersion) ||
        !v.title || v.title !== v.title.trim() || v.title.length > 200 || /[\r\n\0]/.test(v.title)))) {
    throw new Error('Invalid workflow parameters');
  }
}

function scopeOf(p: Scope): Scope {
  return { projectId: p.projectId, projectKey: p.projectKey, flowId: p.flowId };
}

function sameScope(row: Row, input: Scope): boolean {
  return row.project_id === input.projectId && row.project_key === input.projectKey && row.flow_id === input.flowId;
}

/** One ledger per manager database. Never cascade receipts on project or issue deletion. */
export class WorkflowIssueWriter {
  private readonly db;

  constructor(private readonly store: ManagerStore) {
    this.db = store.kernels.db;
    this.db.sqlExec(`CREATE TABLE IF NOT EXISTS manager_workflow_operations (
      operation_id TEXT PRIMARY KEY, flow_id TEXT NOT NULL, project_id TEXT NOT NULL, project_key TEXT NOT NULL,
      input_version TEXT NOT NULL, input_hash TEXT NOT NULL, target_version TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('committed', 'stale')), issue_id TEXT, identifier TEXT,
      created_at INTEGER NOT NULL
    )`);
    this.db.sqlExec(`CREATE TABLE IF NOT EXISTS manager_workflow_audit (
      operation_id TEXT NOT NULL, flow_id TEXT NOT NULL, project_id TEXT NOT NULL, project_key TEXT NOT NULL,
      outcome TEXT NOT NULL, recorded_at INTEGER NOT NULL
    )`);
    this.db.sqlExec('CREATE INDEX IF NOT EXISTS idx_manager_workflow_audit ON manager_workflow_audit(operation_id)');
    // Project edits and issue sequence allocation (including legacy clients) invalidate previews,
    // even if a change is undone within the same millisecond.
    this.db.sqlExec(`CREATE TABLE IF NOT EXISTS manager_workflow_revisions (
      project_id TEXT PRIMARY KEY REFERENCES manager_projects(id) ON DELETE CASCADE, revision INTEGER NOT NULL
    )`);
    this.db.sqlExec(`CREATE TRIGGER IF NOT EXISTS update_manager_workflow_revision AFTER UPDATE ON manager_projects
      BEGIN
        INSERT INTO manager_workflow_revisions(project_id, revision) VALUES (NEW.id, 1)
        ON CONFLICT(project_id) DO UPDATE SET revision = revision + 1;
      END`);
  }

  private version(input: Scope): string | null {
    const row = this.db.sqlQuery<{ revision: number; issue_seq_counter: number }>(
      `SELECT COALESCE(r.revision, 0) AS revision, p.issue_seq_counter FROM manager_projects p
       LEFT JOIN manager_workflow_revisions r ON r.project_id = p.id WHERE p.id = ? AND p.key = ?`,
      [input.projectId, input.projectKey]
    )[0];
    return row ? sha256Hex(JSON.stringify([input.projectId, input.projectKey, row.revision, row.issue_seq_counter])) : null;
  }

  public target(params: Record<string, unknown>) {
    validate(params, scopeKeys);
    const scope = scopeOf(params);
    const targetVersion = this.version(scope);
    if (!targetVersion) throw new WorkflowConflict('STALE_TARGET');
    return { ...scope, targetVersion };
  }

  private lookup(id: string) {
    return this.db.sqlQuery<Row>('SELECT * FROM manager_workflow_operations WHERE operation_id = ?', [id])[0];
  }

  private receipt(input: Operation, row?: Row): Receipt {
    const op = { ...scopeOf(input), operationId: input.operationId };
    if (!row) return { ...op, status: 'not_found' };
    if (!sameScope(row, input)) throw new WorkflowConflict('OPERATION_CONFLICT');
    if (row.status === 'stale') return { ...op, status: 'stale' };
    // A missing result is not permission to recreate a deleted task.
    if (!row.issue_id || !row.identifier || !this.db.sqlQuery(
      'SELECT 1 FROM manager_issues WHERE id = ? AND project_id = ? AND identifier = ?',
      [row.issue_id, input.projectId, row.identifier]
    ).length) return { ...op, status: 'unknown' };
    return { ...op, status: 'committed', issueId: row.issue_id, identifier: row.identifier,
      inputVersion: row.input_version, targetVersion: row.target_version };
  }

  public status(params: Record<string, unknown>): Receipt {
    validate(params, operationKeys);
    return this.db.transaction(() => this.receipt(params, this.lookup(params.operationId)));
  }

  public create(input: Record<string, unknown>) {
    validate(input, writeKeys);
    const { operationId, projectId, projectKey, flowId, title, inputVersion, targetVersion } = input;
    const hash = sha256Hex(JSON.stringify(['manager.issueCreate.v1', title]));
    // BEGIN IMMEDIATE serializes both the lookup and allocation across processes.
    // Store.createIssue uses a savepoint on this same database connection.
    const result = this.db.transaction(() => {
      const record = (outcome: string) => this.db.sqlExec(
        `INSERT INTO manager_workflow_audit(operation_id, flow_id, project_id, project_key, outcome, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?)`, [operationId, flowId, projectId, projectKey, outcome, Date.now()]);
      const previous = this.lookup(operationId);
      if (previous && (!sameScope(previous, input) || previous.input_hash !== hash ||
          previous.target_version !== targetVersion || previous.input_version !== inputVersion)) {
        record('conflict');
        return 'OPERATION_CONFLICT' as const;
      }
      if (!previous) {
        const issue = this.version(input) === targetVersion
          ? this.store.createIssue({ projectIdOrKey: projectId, expectedProjectKey: projectKey, title })
          : null;
        this.db.sqlExec(
          `INSERT INTO manager_workflow_operations(operation_id, flow_id, project_id, project_key,
           input_version, input_hash, target_version, status, issue_id, identifier, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [operationId, flowId, projectId, projectKey, inputVersion, hash, targetVersion,
            issue ? 'committed' : 'stale', issue?.id ?? null, issue?.identifier ?? null, Date.now()]);
      }
      const receipt = this.receipt(input, previous ?? this.lookup(operationId));
      if (receipt.status === 'committed') {
        record(previous ? 'replayed' : 'committed');
        return { ...receipt, replayed: Boolean(previous) };
      }
      record(receipt.status);
      return receipt.status === 'stale' ? 'STALE_TARGET' as const : 'OUTCOME_UNKNOWN' as const;
    });
    // Commit a rejected attempt's audit row before surfacing the conflict.
    if (typeof result === 'string') throw new WorkflowConflict(result);
    return result;
  }
}
