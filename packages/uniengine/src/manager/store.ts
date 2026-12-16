/**
 * UniManager Store - SQLite + PointerKernel transactional CRUD, DAG enforcement, and aggregations
 *
 * Strictly zero bare `node:fs`, zero bare `fetch`, zero colored Unicode emojis.
 */
import type { SQLInputValue } from 'node:sqlite';
import {
  CONTAINS_REL,
  generateUlid,
  sha256Hex,
  stableCanonicalJson,
  type EngineKernels,
  type PointerEdge,
  type PointerNode,
} from '../kernels/index.js';
import {
  MANAGER_BLOCKS_REL,
  MANAGER_CYCLE_KIND,
  MANAGER_ISSUE_KIND,
  MANAGER_ISSUE_TYPES,
  MANAGER_MILESTONE_KIND,
  MANAGER_MODULE_KIND,
  MANAGER_PRIORITIES,
  MANAGER_PROJECT_KIND,
  MANAGER_STATE_GROUPS,
  type AddLinkInput,
  type BulkUpdateIssuesInput,
  type BulkUpdateIssuesResult,
  type CreateCommentInput,
  type CreateCycleInput,
  type CreateIssueInput,
  type CreateMilestoneInput,
  type CreateModuleInput,
  type CreateProjectInput,
  type ListIssuesFilter,
  type ManagerBurndownPoint,
  type ManagerBurndownReport,
  type ManagerComment,
  type ManagerCycle,
  type ManagerCycleStatus,
  type ManagerIssue,
  type ManagerIssueType,
  type ManagerMilestone,
  type ManagerMilestoneStatus,
  type ManagerModule,
  type ManagerModuleStatus,
  type ManagerModuleSummary,
  type ManagerPriority,
  type ManagerProject,
  type ManagerSemanticLink,
  type ManagerStateGroup,
  type ManagerSyncMode,
  type ManagerWorkflowState,
  type RemoveLinkInput,
  type UpdateCycleInput,
  type UpdateIssueInput,
  type UpdateMilestoneInput,
  type UpdateModuleInput,
  type UpdateProjectInput,
} from './types.js';

export const DEFAULT_WORKFLOW_STATES: ManagerWorkflowState[] = [
  { id: 'backlog', name: 'Backlog', group: 'backlog', color: '#a3a3a3', sequence: 1000, default: true },
  { id: 'todo', name: 'Todo', group: 'unstarted', color: '#3b82f6', sequence: 2000 },
  { id: 'in_progress', name: 'In Progress', group: 'started', color: '#f59e0b', sequence: 3000 },
  { id: 'in_review', name: 'In Review', group: 'started', color: '#8b5cf6', sequence: 3500 },
  { id: 'done', name: 'Done', group: 'completed', color: '#10b981', sequence: 4000 },
  { id: 'cancelled', name: 'Cancelled', group: 'cancelled', color: '#ef4444', sequence: 5000 },
];

export function projectAlias(key: string): string {
  return `manager://project/${key.trim().toUpperCase()}`;
}

export function issueAlias(identifier: string): string {
  return `manager://issue/${identifier.trim().toUpperCase()}`;
}

export function cycleAlias(projectKey: string, cycleId: string): string {
  return `manager://cycle/${projectKey.trim().toUpperCase()}/${cycleId}`;
}

export function moduleAlias(projectKey: string, moduleId: string): string {
  return `manager://module/${projectKey.trim().toUpperCase()}/${moduleId}`;
}

export function milestoneAlias(projectKey: string, milestoneId: string): string {
  return `manager://milestone/${projectKey.trim().toUpperCase()}/${milestoneId}`;
}

const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,15}$/;

export function normalizeProjectKey(raw: string): string {
  const clean = raw.trim().toUpperCase();
  if (!PROJECT_KEY_PATTERN.test(clean)) {
    throw new Error(
      `Invalid project key "${raw}": must start with A-Z and contain 1-16 uppercase alphanumeric or '_' chars`
    );
  }
  return clean;
}

export function assertValidStateGroup(group: unknown): ManagerStateGroup {
  if (
    typeof group === 'string' &&
    (MANAGER_STATE_GROUPS as readonly string[]).includes(group)
  ) {
    return group as ManagerStateGroup;
  }
  throw new Error(
    `Invalid stateGroup "${String(group)}": expected one of ${MANAGER_STATE_GROUPS.join(' | ')}`
  );
}

export function assertValidPriority(priority: unknown): ManagerPriority {
  if (
    typeof priority === 'string' &&
    (MANAGER_PRIORITIES as readonly string[]).includes(priority)
  ) {
    return priority as ManagerPriority;
  }
  throw new Error(
    `Invalid priority "${String(priority)}": expected one of ${MANAGER_PRIORITIES.join(' | ')}`
  );
}

export function assertValidIssueType(issueType: unknown): ManagerIssueType {
  if (
    typeof issueType === 'string' &&
    (MANAGER_ISSUE_TYPES as readonly string[]).includes(issueType)
  ) {
    return issueType as ManagerIssueType;
  }
  throw new Error(
    `Invalid issueType "${String(issueType)}": expected one of ${MANAGER_ISSUE_TYPES.join(' | ')}`
  );
}

export function inferStateGroupFromName(stateName: string): ManagerStateGroup {
  const lower = stateName.trim().toLowerCase();
  if (lower.includes('cancel')) return 'cancelled';
  if (lower.includes('done') || lower.includes('complet') || lower.includes('closed') || lower.includes('resolved')) {
    return 'completed';
  }
  if (
    lower.includes('progress') ||
    lower.includes('review') ||
    lower.includes('started') ||
    lower.includes('active') ||
    lower.includes('block') ||
    lower.includes('qa')
  ) {
    return 'started';
  }
  if (lower.includes('todo') || lower.includes('unstart') || lower.includes('ready') || lower.includes('open')) {
    return 'unstarted';
  }
  return 'backlog';
}

function normalizeStringArray(arr?: unknown): string[] {
  if (!Array.isArray(arr)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of arr) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function safeJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? normalizeStringArray(parsed) : [];
  } catch {
    return [];
  }
}

function safeWorkflowStates(raw: string | null | undefined): ManagerWorkflowState[] {
  if (!raw) return DEFAULT_WORKFLOW_STATES.map((s) => ({ ...s }));
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed as ManagerWorkflowState[];
    }
  } catch {
    // fallback to defaults
  }
  return DEFAULT_WORKFLOW_STATES.map((s) => ({ ...s }));
}

export function computeProjectCanonicalHash(input: {
  key: string;
  name: string;
  description: string;
  workflowStates: ManagerWorkflowState[];
  labels: string[];
}): string {
  return sha256Hex(
    stableCanonicalJson({
      kind: MANAGER_PROJECT_KIND,
      key: input.key,
      name: input.name.trim(),
      description: input.description.trim(),
      workflowStates: [...input.workflowStates].sort((a, b) => a.sequence - b.sequence),
      labels: [...input.labels].sort(),
    })
  );
}

export function computeIssueCanonicalHash(input: {
  projectKey: string;
  identifier: string;
  title: string;
  descriptionMd: string;
  stateGroup: ManagerStateGroup;
  stateName: string;
  priority: ManagerPriority;
  issueType?: ManagerIssueType;
  labels: string[];
  assigneeRefs: string[];
  estimatePoints: number | null;
  startDate: string | null;
  dueDate: string | null;
  parentIssueId: string | null;
  cycleId: string | null;
  moduleId: string | null;
  milestoneId: string | null;
}): string {
  return sha256Hex(
    stableCanonicalJson({
      kind: MANAGER_ISSUE_KIND,
      projectKey: input.projectKey,
      identifier: input.identifier,
      title: input.title.trim(),
      descriptionMd: input.descriptionMd.replace(/\r\n?/g, '\n').trim(),
      stateGroup: input.stateGroup,
      stateName: input.stateName.trim(),
      priority: input.priority,
      issueType: input.issueType ?? 'task',
      labels: [...input.labels].sort(),
      assigneeRefs: [...input.assigneeRefs].sort(),
      estimatePoints: input.estimatePoints ?? null,
      startDate: input.startDate ?? null,
      dueDate: input.dueDate ?? null,
      parentIssueId: input.parentIssueId ?? null,
      cycleId: input.cycleId ?? null,
      moduleId: input.moduleId ?? null,
      milestoneId: input.milestoneId ?? null,
    })
  );
}

export function computeCycleCanonicalHash(input: {
  projectKey: string;
  name: string;
  description: string;
  goal: string;
  startDate: string;
  endDate: string;
  status: ManagerCycleStatus;
}): string {
  return sha256Hex(
    stableCanonicalJson({
      kind: MANAGER_CYCLE_KIND,
      projectKey: input.projectKey,
      name: input.name.trim(),
      description: input.description.trim(),
      goal: input.goal.trim(),
      startDate: input.startDate,
      endDate: input.endDate,
      status: input.status,
    })
  );
}

export function computeModuleCanonicalHash(input: {
  projectKey: string;
  name: string;
  description: string;
  leadRef: string | null;
  status: ManagerModuleStatus;
  startDate: string | null;
  targetDate: string | null;
}): string {
  return sha256Hex(
    stableCanonicalJson({
      kind: MANAGER_MODULE_KIND,
      projectKey: input.projectKey,
      name: input.name.trim(),
      description: input.description.trim(),
      leadRef: input.leadRef ?? null,
      status: input.status,
      startDate: input.startDate ?? null,
      targetDate: input.targetDate ?? null,
    })
  );
}

export function computeMilestoneCanonicalHash(input: {
  projectKey: string;
  name: string;
  description: string;
  targetDate: string | null;
  gateCriteria: string;
  status: ManagerMilestoneStatus;
}): string {
  return sha256Hex(
    stableCanonicalJson({
      kind: MANAGER_MILESTONE_KIND,
      projectKey: input.projectKey,
      name: input.name.trim(),
      description: input.description.trim(),
      targetDate: input.targetDate ?? null,
      gateCriteria: input.gateCriteria.trim(),
      status: input.status,
    })
  );
}

function toUtcDateString(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function enumerateDateBuckets(startDate: string, endDate: string): string[] {
  const startMs = Date.parse(`${startDate.slice(0, 10)}T00:00:00.000Z`);
  const endMs = Date.parse(`${endDate.slice(0, 10)}T00:00:00.000Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    throw new Error(`Invalid cycle date range: ${startDate} .. ${endDate}`);
  }
  const dayMs = 86_400_000;
  const maxDays = 366;
  const totalDays = Math.min(Math.floor((endMs - startMs) / dayMs) + 1, maxDays);
  const dates: string[] = [];
  for (let i = 0; i < totalDays; i += 1) {
    dates.push(toUtcDateString(startMs + i * dayMs));
  }
  return dates;
}

interface ProjectRow {
  id: string;
  key: string;
  name: string;
  description: string;
  issue_seq_counter: number;
  workflow_states_json: string;
  labels_json: string;
  plane_workspace_slug: string | null;
  plane_project_id: string | null;
  sync_mode: string;
  pointer_id: string;
  canonical_hash: string;
  created_at: number;
  updated_at: number;
}

interface IssueRow {
  id: string;
  project_id: string;
  project_key?: string;
  sequence_id: number;
  identifier: string;
  title: string;
  description_md: string;
  state_group: string;
  state_name: string;
  priority: string;
  issue_type?: string;
  labels_json: string;
  assignee_refs_json: string;
  estimate_points: number | null;
  start_date: string | null;
  due_date: string | null;
  parent_issue_id: string | null;
  cycle_id: string | null;
  module_id: string | null;
  milestone_id: string | null;
  sort_order: number;
  plane_issue_id: string | null;
  pointer_id: string;
  canonical_hash: string;
  completed_at: number | null;
  created_at: number;
  updated_at: number;
}

interface CommentRow {
  id: string;
  issue_id: string;
  author_ref: string;
  body_md: string;
  plane_comment_id: string | null;
  created_at: number;
  updated_at: number;
}

interface CycleRow {
  id: string;
  project_id: string;
  project_key?: string;
  name: string;
  description: string;
  goal: string;
  start_date: string;
  end_date: string;
  status: string;
  plane_cycle_id: string | null;
  pointer_id: string;
  canonical_hash: string;
  created_at: number;
  updated_at: number;
}

interface ModuleRow {
  id: string;
  project_id: string;
  project_key?: string;
  name: string;
  description: string;
  lead_ref: string | null;
  status: string;
  start_date: string | null;
  target_date: string | null;
  plane_module_id: string | null;
  pointer_id: string;
  canonical_hash: string;
  created_at: number;
  updated_at: number;
}

interface MilestoneRow {
  id: string;
  project_id: string;
  project_key?: string;
  name: string;
  description: string;
  target_date: string | null;
  gate_criteria: string;
  status: string;
  plane_milestone_id: string | null;
  pointer_id: string;
  canonical_hash: string;
  created_at: number;
  updated_at: number;
}

export interface SyncStateRecord {
  id: string;
  projectId: string | null;
  remoteSystem: string;
  remoteId: string;
  localId: string;
  entityKind: string;
  lastCanonicalHash: string | null;
  lastSyncedAt: number;
  meta: Record<string, unknown>;
}

interface SyncStateRow {
  id: string;
  project_id: string | null;
  remote_system: string;
  remote_id: string;
  local_id: string;
  entity_kind: string;
  last_canonical_hash: string | null;
  last_synced_at: number;
  meta_json: string;
}

const MANAGER_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS manager_projects (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  issue_seq_counter INTEGER NOT NULL DEFAULT 0,
  workflow_states_json TEXT NOT NULL,
  labels_json TEXT NOT NULL DEFAULT '[]',
  plane_workspace_slug TEXT,
  plane_project_id TEXT,
  sync_mode TEXT NOT NULL DEFAULT 'local',
  pointer_id TEXT NOT NULL,
  canonical_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS manager_cycles (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES manager_projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  goal TEXT NOT NULL DEFAULT '',
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'upcoming',
  plane_cycle_id TEXT,
  pointer_id TEXT NOT NULL,
  canonical_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS manager_modules (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES manager_projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  lead_ref TEXT,
  status TEXT NOT NULL DEFAULT 'planned',
  start_date TEXT,
  target_date TEXT,
  plane_module_id TEXT,
  pointer_id TEXT NOT NULL,
  canonical_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS manager_milestones (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES manager_projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  target_date TEXT,
  gate_criteria TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'planned',
  plane_milestone_id TEXT,
  pointer_id TEXT NOT NULL,
  canonical_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS manager_issues (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES manager_projects(id) ON DELETE CASCADE,
  sequence_id INTEGER NOT NULL,
  identifier TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description_md TEXT NOT NULL DEFAULT '',
  state_group TEXT NOT NULL,
  state_name TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'none',
  issue_type TEXT NOT NULL DEFAULT 'task',
  labels_json TEXT NOT NULL DEFAULT '[]',
  assignee_refs_json TEXT NOT NULL DEFAULT '[]',
  estimate_points REAL,
  start_date TEXT,
  due_date TEXT,
  parent_issue_id TEXT,
  cycle_id TEXT,
  module_id TEXT,
  milestone_id TEXT,
  sort_order REAL NOT NULL DEFAULT 0,
  plane_issue_id TEXT,
  pointer_id TEXT NOT NULL,
  canonical_hash TEXT NOT NULL,
  completed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS manager_comments (
  id TEXT PRIMARY KEY,
  issue_id TEXT NOT NULL REFERENCES manager_issues(id) ON DELETE CASCADE,
  author_ref TEXT NOT NULL,
  body_md TEXT NOT NULL,
  plane_comment_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS manager_sync_state (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  remote_system TEXT NOT NULL,
  remote_id TEXT NOT NULL,
  local_id TEXT NOT NULL,
  entity_kind TEXT NOT NULL,
  last_canonical_hash TEXT,
  last_synced_at INTEGER NOT NULL,
  meta_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_manager_issues_project ON manager_issues(project_id, sequence_id);
CREATE INDEX IF NOT EXISTS idx_manager_issues_state_group ON manager_issues(project_id, state_group);
CREATE INDEX IF NOT EXISTS idx_manager_issues_cycle ON manager_issues(cycle_id);
CREATE INDEX IF NOT EXISTS idx_manager_issues_module ON manager_issues(module_id);
CREATE INDEX IF NOT EXISTS idx_manager_issues_milestone ON manager_issues(milestone_id);
CREATE INDEX IF NOT EXISTS idx_manager_issues_parent ON manager_issues(parent_issue_id);
CREATE INDEX IF NOT EXISTS idx_manager_issues_plane ON manager_issues(plane_issue_id);
CREATE INDEX IF NOT EXISTS idx_manager_comments_issue ON manager_comments(issue_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_manager_sync_remote ON manager_sync_state(remote_system, entity_kind, remote_id);
CREATE INDEX IF NOT EXISTS idx_manager_sync_local ON manager_sync_state(local_id);
`;

export class ManagerStore {
  constructor(public readonly kernels: EngineKernels) {
    this.initSchema();
  }

  private initSchema(): void {
    const statements = MANAGER_SCHEMA_SQL.split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const stmt of statements) {
      this.kernels.db.sqlExec(`${stmt};`);
    }
    // Idempotent migration for existing vaults created before issue_type was introduced
    const issueCols = this.kernels.db.sqlQuery<{ name: string }>('PRAGMA table_info(manager_issues);');
    if (!issueCols.some((c) => c.name === 'issue_type')) {
      this.kernels.db.sqlExec(
        "ALTER TABLE manager_issues ADD COLUMN issue_type TEXT NOT NULL DEFAULT 'task';"
      );
    }
    this.kernels.db.sqlExec(
      'CREATE INDEX IF NOT EXISTS idx_manager_issues_type ON manager_issues(project_id, issue_type);'
    );
  }

  // ---------- Row Mappers ----------

  private mapProject(row: ProjectRow): ManagerProject {
    return {
      id: row.id,
      key: row.key,
      name: row.name,
      description: row.description,
      issueSeqCounter: Number(row.issue_seq_counter),
      workflowStates: safeWorkflowStates(row.workflow_states_json),
      labels: safeJsonArray(row.labels_json),
      planeWorkspaceSlug: row.plane_workspace_slug ?? null,
      planeProjectId: row.plane_project_id ?? null,
      syncMode: (row.sync_mode as ManagerSyncMode) || 'local',
      pointerId: row.pointer_id,
      canonicalHash: row.canonical_hash,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  private mapIssue(row: IssueRow): ManagerIssue {
    const projectKey =
      row.project_key ??
      row.identifier.split('-')[0] ??
      '';
    return {
      id: row.id,
      projectId: row.project_id,
      projectKey,
      sequenceId: Number(row.sequence_id),
      identifier: row.identifier,
      title: row.title,
      descriptionMd: row.description_md,
      stateGroup: row.state_group as ManagerStateGroup,
      stateName: row.state_name,
      priority: (row.priority as ManagerPriority) || 'none',
      issueType:
        row.issue_type && (MANAGER_ISSUE_TYPES as readonly string[]).includes(row.issue_type)
          ? (row.issue_type as ManagerIssueType)
          : 'task',
      labels: safeJsonArray(row.labels_json),
      assigneeRefs: safeJsonArray(row.assignee_refs_json),
      estimatePoints: row.estimate_points === null || row.estimate_points === undefined ? null : Number(row.estimate_points),
      startDate: row.start_date ?? null,
      dueDate: row.due_date ?? null,
      parentIssueId: row.parent_issue_id ?? null,
      cycleId: row.cycle_id ?? null,
      moduleId: row.module_id ?? null,
      milestoneId: row.milestone_id ?? null,
      sortOrder: Number(row.sort_order ?? 0),
      planeIssueId: row.plane_issue_id ?? null,
      pointerId: row.pointer_id,
      canonicalHash: row.canonical_hash,
      completedAt: row.completed_at === null || row.completed_at === undefined ? null : Number(row.completed_at),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  private mapComment(row: CommentRow): ManagerComment {
    return {
      id: row.id,
      issueId: row.issue_id,
      authorRef: row.author_ref,
      bodyMd: row.body_md,
      planeCommentId: row.plane_comment_id ?? null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  private mapCycle(row: CycleRow, projectKeyFallback = ''): ManagerCycle {
    return {
      id: row.id,
      projectId: row.project_id,
      projectKey: row.project_key ?? projectKeyFallback,
      name: row.name,
      description: row.description,
      goal: row.goal,
      startDate: row.start_date,
      endDate: row.end_date,
      status: (row.status as ManagerCycleStatus) || 'upcoming',
      planeCycleId: row.plane_cycle_id ?? null,
      pointerId: row.pointer_id,
      canonicalHash: row.canonical_hash,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  private mapModule(row: ModuleRow, projectKeyFallback = ''): ManagerModule {
    return {
      id: row.id,
      projectId: row.project_id,
      projectKey: row.project_key ?? projectKeyFallback,
      name: row.name,
      description: row.description,
      leadRef: row.lead_ref ?? null,
      status: (row.status as ManagerModuleStatus) || 'planned',
      startDate: row.start_date ?? null,
      targetDate: row.target_date ?? null,
      planeModuleId: row.plane_module_id ?? null,
      pointerId: row.pointer_id,
      canonicalHash: row.canonical_hash,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  private mapMilestone(row: MilestoneRow, projectKeyFallback = ''): ManagerMilestone {
    return {
      id: row.id,
      projectId: row.project_id,
      projectKey: row.project_key ?? projectKeyFallback,
      name: row.name,
      description: row.description,
      targetDate: row.target_date ?? null,
      gateCriteria: row.gate_criteria,
      status: (row.status as ManagerMilestoneStatus) || 'planned',
      planeMilestoneId: row.plane_milestone_id ?? null,
      pointerId: row.pointer_id,
      canonicalHash: row.canonical_hash,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  // ---------- Pointer / Edge Helpers ----------

  private ensureContainsEdge(srcPointerId: string, dstPointerId: string, orderIndex?: number): void {
    const existing = this.kernels.db.sqlQuery<{ id: string }>(
      'SELECT id FROM edges WHERE src_id = ? AND dst_id = ? AND rel_type = ?',
      [srcPointerId, dstPointerId, CONTAINS_REL]
    );
    if (existing.length > 0) {
      if (orderIndex !== undefined) {
        this.kernels.db.sqlExec('UPDATE edges SET order_index = ? WHERE id = ?', [
          orderIndex,
          existing[0]!.id,
        ]);
      }
      return;
    }
    this.kernels.pointer.link(srcPointerId, dstPointerId, CONTAINS_REL, {}, { orderIndex });
  }

  private clearContainsFromKind(dstPointerId: string, srcKind: string): void {
    this.kernels.db.sqlExec(
      `DELETE FROM edges
       WHERE dst_id = ? AND rel_type = ? AND src_id IN (SELECT id FROM nodes WHERE kind = ?)`,
      [dstPointerId, CONTAINS_REL, srcKind]
    );
  }

  public resolvePointer(idOrAlias: string): PointerNode | null {
    const direct = this.kernels.pointer.resolve(idOrAlias);
    if (direct) return direct;

    const proj = this.getProject(idOrAlias);
    if (proj) return this.kernels.pointer.getNode(proj.pointerId);

    const iss = this.getIssue(idOrAlias);
    if (iss) return this.kernels.pointer.getNode(iss.pointerId);

    const cyc = this.getCycle(idOrAlias);
    if (cyc) return this.kernels.pointer.getNode(cyc.pointerId);

    const mod = this.getModule(idOrAlias);
    if (mod) return this.kernels.pointer.getNode(mod.pointerId);

    const ms = this.getMilestone(idOrAlias);
    if (ms) return this.kernels.pointer.getNode(ms.pointerId);

    return null;
  }

  // ---------- Project CRUD ----------

  public createProject(input: CreateProjectInput): ManagerProject {
    const key = normalizeProjectKey(input.key);
    const name = input.name.trim();
    if (!name) {
      throw new Error('Project name cannot be empty');
    }
    const existing = this.getProject(key);
    if (existing) {
      throw new Error(`Project with key "${key}" already exists`);
    }

    const description = (input.description ?? '').trim();
    const workflowStates =
      input.workflowStates && input.workflowStates.length > 0
        ? input.workflowStates
        : DEFAULT_WORKFLOW_STATES.map((s) => ({ ...s }));
    const labels = normalizeStringArray(input.labels);
    const syncMode: ManagerSyncMode = input.syncMode ?? 'local';
    const canonicalHash = computeProjectCanonicalHash({
      key,
      name,
      description,
      workflowStates,
      labels,
    });

    return this.kernels.db.transaction(() => {
      const id = `proj_${generateUlid()}`;
      const now = Date.now();
      const pointer = this.kernels.pointer.createAtom({
        kind: MANAGER_PROJECT_KIND,
        label: `${key}: ${name}`,
        alias: projectAlias(key),
        canonicalHash,
        props: {
          projectId: id,
          key,
          name,
          description,
          issueSeqCounter: 0,
          workflowStates,
          labels,
          planeWorkspaceSlug: input.planeWorkspaceSlug ?? null,
          planeProjectId: input.planeProjectId ?? null,
          syncMode,
        },
      });

      this.kernels.db.sqlExec(
        `INSERT INTO manager_projects (
          id, key, name, description, issue_seq_counter, workflow_states_json, labels_json,
          plane_workspace_slug, plane_project_id, sync_mode, pointer_id, canonical_hash,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          key,
          name,
          description,
          0,
          JSON.stringify(workflowStates),
          JSON.stringify(labels),
          input.planeWorkspaceSlug ?? null,
          input.planeProjectId ?? null,
          syncMode,
          pointer.id,
          canonicalHash,
          now,
          now,
        ]
      );

      return this.getProject(id)!;
    });
  }

  public getProject(idOrKeyOrAlias: string): ManagerProject | null {
    const trimmed = idOrKeyOrAlias.trim();
    if (!trimmed) return null;
    const keyCandidate = trimmed.replace(/^manager:\/\/project\//i, '').toUpperCase();
    const rows = this.kernels.db.sqlQuery<ProjectRow>(
      `SELECT * FROM manager_projects WHERE id = ? OR key = ? OR pointer_id = ? OR plane_project_id = ? LIMIT 1`,
      [trimmed, keyCandidate, trimmed, trimmed]
    );
    return rows.length > 0 ? this.mapProject(rows[0]!) : null;
  }

  public listProjects(): ManagerProject[] {
    const rows = this.kernels.db.sqlQuery<ProjectRow>(
      'SELECT * FROM manager_projects ORDER BY created_at ASC'
    );
    return rows.map((r) => this.mapProject(r));
  }

  public updateProject(input: UpdateProjectInput): ManagerProject {
    const existing = this.getProject(input.idOrKey);
    if (!existing) {
      throw new Error(`Project not found: ${input.idOrKey}`);
    }
    const name = input.name !== undefined ? input.name.trim() : existing.name;
    if (!name) throw new Error('Project name cannot be empty');
    const description = input.description !== undefined ? input.description.trim() : existing.description;
    const workflowStates =
      input.workflowStates !== undefined ? input.workflowStates : existing.workflowStates;
    const labels = input.labels !== undefined ? normalizeStringArray(input.labels) : existing.labels;
    const planeWorkspaceSlug =
      input.planeWorkspaceSlug !== undefined ? input.planeWorkspaceSlug : existing.planeWorkspaceSlug ?? null;
    const planeProjectId =
      input.planeProjectId !== undefined ? input.planeProjectId : existing.planeProjectId ?? null;
    const syncMode = input.syncMode ?? existing.syncMode;
    const canonicalHash = computeProjectCanonicalHash({
      key: existing.key,
      name,
      description,
      workflowStates,
      labels,
    });

    return this.kernels.db.transaction(() => {
      const now = Date.now();
      this.kernels.db.sqlExec(
        `UPDATE manager_projects
         SET name = ?, description = ?, workflow_states_json = ?, labels_json = ?,
             plane_workspace_slug = ?, plane_project_id = ?, sync_mode = ?,
             canonical_hash = ?, updated_at = ?
         WHERE id = ?`,
        [
          name,
          description,
          JSON.stringify(workflowStates),
          JSON.stringify(labels),
          planeWorkspaceSlug,
          planeProjectId,
          syncMode,
          canonicalHash,
          now,
          existing.id,
        ]
      );
      this.kernels.pointer.updateNode(existing.pointerId, {
        label: `${existing.key}: ${name}`,
        canonicalHash,
        props: {
          name,
          description,
          workflowStates,
          labels,
          planeWorkspaceSlug,
          planeProjectId,
          syncMode,
        },
      });
      return this.getProject(existing.id)!;
    });
  }

  public deleteProject(idOrKey: string): { id: string; deleted: boolean } {
    const existing = this.getProject(idOrKey);
    if (!existing) return { id: idOrKey, deleted: false };
    return this.kernels.db.transaction(() => {
      const issues = this.listIssues({ projectId: existing.id, limit: 10000 });
      const cycles = this.listCycles(existing.id);
      const modules = this.listModules(existing.id);
      const milestones = this.listMilestones(existing.id);
      this.kernels.db.sqlExec('DELETE FROM manager_projects WHERE id = ?', [existing.id]);
      for (const iss of issues) {
        this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [iss.pointerId]);
      }
      for (const cyc of cycles) {
        this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [cyc.pointerId]);
      }
      for (const mod of modules) {
        this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [mod.pointerId]);
      }
      for (const ms of milestones) {
        this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [ms.pointerId]);
      }
      this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [existing.pointerId]);
      return { id: existing.id, deleted: true };
    });
  }

  // ---------- Workflow State Resolution ----------

  private resolveState(
    project: ManagerProject,
    requestedGroup?: ManagerStateGroup,
    requestedName?: string
  ): { stateGroup: ManagerStateGroup; stateName: string } {
    const states = project.workflowStates.length > 0 ? project.workflowStates : DEFAULT_WORKFLOW_STATES;
    if (requestedName !== undefined) {
      const trimmedName = requestedName.trim();
      const matched = states.find((s) => s.name.toLowerCase() === trimmedName.toLowerCase());
      if (matched) {
        return {
          stateGroup: requestedGroup ? assertValidStateGroup(requestedGroup) : matched.group,
          stateName: matched.name,
        };
      }
      return {
        stateGroup: requestedGroup
          ? assertValidStateGroup(requestedGroup)
          : inferStateGroupFromName(trimmedName),
        stateName: trimmedName,
      };
    }

    if (requestedGroup !== undefined) {
      const validGroup = assertValidStateGroup(requestedGroup);
      const matched = states.find((s) => s.group === validGroup);
      return {
        stateGroup: validGroup,
        stateName: matched ? matched.name : validGroup,
      };
    }

    const defaultState = states.find((s) => s.default) ?? states[0]!;
    return {
      stateGroup: defaultState.group,
      stateName: defaultState.name,
    };
  }

  // ---------- Parent-Child DAG Validation ----------

  private assertNoParentIssueCycle(issueId: string, parentIssueId: string): void {
    if (issueId === parentIssueId) {
      throw new Error(`Parent-child DAG cycle detected: issue ${issueId} cannot be its own parent`);
    }
    const visited = new Set<string>([issueId]);
    let curr: string | null = parentIssueId;
    while (curr) {
      if (visited.has(curr)) {
        throw new Error(
          `Parent-child DAG cycle detected: setting parent ${parentIssueId} on ${issueId} creates a cycle`
        );
      }
      visited.add(curr);
      const rows: Array<{ parent_issue_id: string | null }> = this.kernels.db.sqlQuery<{
        parent_issue_id: string | null;
      }>('SELECT parent_issue_id FROM manager_issues WHERE id = ? LIMIT 1', [curr]);
      curr = rows[0]?.parent_issue_id ?? null;
    }
  }

  // ---------- Issue CRUD ----------

  public createIssue(input: CreateIssueInput): ManagerIssue {
    const guarded = Object.hasOwn(input, 'expectedProjectKey');
    const expectedKey = input.expectedProjectKey;
    if (guarded && (typeof expectedKey !== 'string' || !PROJECT_KEY_PATTERN.test(expectedKey))) {
      throw new Error('Invalid expectedProjectKey');
    }
    const project = this.getProject(input.projectIdOrKey);
    // The normal lookup also accepts aliases, pointer IDs and external project IDs.
    if (guarded && (project?.id !== input.projectIdOrKey || project?.key !== expectedKey)) {
      throw new Error('Project identity conflict');
    }
    if (!project) {
      throw new Error(`Project not found: ${input.projectIdOrKey}`);
    }
    const title = input.title.trim();
    if (!title) {
      throw new Error('Issue title cannot be empty');
    }

    const priority = input.priority ? assertValidPriority(input.priority) : 'none';
    const issueType = input.issueType !== undefined ? assertValidIssueType(input.issueType) : 'task';
    const { stateGroup, stateName } = this.resolveState(project, input.stateGroup, input.stateName);
    const labels = normalizeStringArray(input.labels);
    const assigneeRefs = normalizeStringArray(input.assigneeRefs);
    const descriptionMd = input.descriptionMd ?? '';
    const estimatePoints =
      input.estimatePoints === undefined || input.estimatePoints === null
        ? null
        : Number(input.estimatePoints);
    if (estimatePoints !== null && (!Number.isFinite(estimatePoints) || estimatePoints < 0)) {
      throw new Error(`Invalid estimatePoints: ${String(input.estimatePoints)}`);
    }

    return this.kernels.db.transaction(() => {
      const now = Date.now();
      const id = `iss_${generateUlid()}`;

      // Validate relational links before incrementing sequence counter
      let parentIssue: ManagerIssue | null = null;
      if (input.parentIssueId) {
        parentIssue = this.getIssue(input.parentIssueId);
        if (!parentIssue) {
          throw new Error(`Parent issue not found: ${input.parentIssueId}`);
        }
        if (parentIssue.projectId !== project.id) {
          throw new Error(`Parent issue ${parentIssue.identifier} belongs to a different project`);
        }
        this.assertNoParentIssueCycle(id, parentIssue.id);
      }

      let cycle: ManagerCycle | null = null;
      if (input.cycleId) {
        cycle = this.getCycle(input.cycleId);
        if (!cycle || cycle.projectId !== project.id) {
          throw new Error(`Cycle not found in project ${project.key}: ${input.cycleId}`);
        }
      }

      let mod: ManagerModule | null = null;
      if (input.moduleId) {
        mod = this.getModule(input.moduleId);
        if (!mod || mod.projectId !== project.id) {
          throw new Error(`Module not found in project ${project.key}: ${input.moduleId}`);
        }
      }

      let milestone: ManagerMilestone | null = null;
      if (input.milestoneId) {
        milestone = this.getMilestone(input.milestoneId);
        if (!milestone || milestone.projectId !== project.id) {
          throw new Error(`Milestone not found in project ${project.key}: ${input.milestoneId}`);
        }
      }

      // Transactional sequential KEY-N numbering
      const seqRows = this.kernels.db.sqlQuery<{ issue_seq_counter: number; key: string }>(
        'SELECT issue_seq_counter, key FROM manager_projects WHERE id = ? LIMIT 1',
        [project.id]
      );
      // Recheck the bound target in the numbering transaction before any writes.
      if (guarded && seqRows[0]?.key !== expectedKey) throw new Error('Project identity conflict');
      const nextSeq = Number(seqRows[0]?.issue_seq_counter ?? 0) + 1;
      const identifier = `${project.key}-${nextSeq}`;

      this.kernels.db.sqlExec(
        'UPDATE manager_projects SET issue_seq_counter = ?, updated_at = ? WHERE id = ?',
        [nextSeq, now, project.id]
      );
      this.kernels.pointer.updateNode(project.pointerId, {
        props: { issueSeqCounter: nextSeq },
      });

      const completedAt =
        input.completedAt !== undefined
          ? input.completedAt
          : stateGroup === 'completed'
            ? now
            : null;

      const canonicalHash = computeIssueCanonicalHash({
        projectKey: project.key,
        identifier,
        title,
        descriptionMd,
        stateGroup,
        stateName,
        priority,
        issueType,
        labels,
        assigneeRefs,
        estimatePoints,
        startDate: input.startDate ?? null,
        dueDate: input.dueDate ?? null,
        parentIssueId: parentIssue?.id ?? null,
        cycleId: cycle?.id ?? null,
        moduleId: mod?.id ?? null,
        milestoneId: milestone?.id ?? null,
      });

      const sortOrder = input.sortOrder ?? nextSeq * 1000;
      const pointer = this.kernels.pointer.createAtom({
        kind: MANAGER_ISSUE_KIND,
        label: `${identifier}: ${title}`,
        alias: issueAlias(identifier),
        canonicalHash,
        props: {
          issueId: id,
          projectId: project.id,
          projectKey: project.key,
          sequenceId: nextSeq,
          identifier,
          title,
          descriptionMd,
          stateGroup,
          stateName,
          priority,
          issueType,
          labels,
          assigneeRefs,
          estimatePoints,
          startDate: input.startDate ?? null,
          dueDate: input.dueDate ?? null,
          parentIssueId: parentIssue?.id ?? null,
          cycleId: cycle?.id ?? null,
          moduleId: mod?.id ?? null,
          milestoneId: milestone?.id ?? null,
          planeIssueId: input.planeIssueId ?? null,
        },
      });

      this.kernels.db.sqlExec(
        `INSERT INTO manager_issues (
          id, project_id, sequence_id, identifier, title, description_md,
          state_group, state_name, priority, issue_type, labels_json, assignee_refs_json,
          estimate_points, start_date, due_date, parent_issue_id,
          cycle_id, module_id, milestone_id, sort_order, plane_issue_id,
          pointer_id, canonical_hash, completed_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          project.id,
          nextSeq,
          identifier,
          title,
          descriptionMd,
          stateGroup,
          stateName,
          priority,
          issueType,
          JSON.stringify(labels),
          JSON.stringify(assigneeRefs),
          estimatePoints,
          input.startDate ?? null,
          input.dueDate ?? null,
          parentIssue?.id ?? null,
          cycle?.id ?? null,
          mod?.id ?? null,
          milestone?.id ?? null,
          sortOrder,
          input.planeIssueId ?? null,
          pointer.id,
          canonicalHash,
          completedAt,
          now,
          now,
        ]
      );

      this.ensureContainsEdge(project.pointerId, pointer.id, nextSeq);
      if (parentIssue) {
        this.ensureContainsEdge(parentIssue.pointerId, pointer.id, nextSeq);
      }
      if (cycle) {
        this.ensureContainsEdge(cycle.pointerId, pointer.id, nextSeq);
      }
      if (mod) {
        this.ensureContainsEdge(mod.pointerId, pointer.id, nextSeq);
      }
      if (milestone) {
        this.ensureContainsEdge(milestone.pointerId, pointer.id, nextSeq);
      }

      return this.getIssue(id)!;
    });
  }

  public getIssue(idOrIdentifierOrAlias: string): ManagerIssue | null {
    const trimmed = idOrIdentifierOrAlias.trim();
    if (!trimmed) return null;
    const identCandidate = trimmed.replace(/^manager:\/\/issue\//i, '').toUpperCase();
    const rows = this.kernels.db.sqlQuery<IssueRow>(
      `SELECT i.*, p.key AS project_key
       FROM manager_issues i
       JOIN manager_projects p ON p.id = i.project_id
       WHERE i.id = ? OR i.identifier = ? OR i.pointer_id = ? OR i.plane_issue_id = ?
       LIMIT 1`,
      [trimmed, identCandidate, trimmed, trimmed]
    );
    return rows.length > 0 ? this.mapIssue(rows[0]!) : null;
  }

  public listIssues(filter: ListIssuesFilter = {}): ManagerIssue[] {
    const where: string[] = [];
    const params: SQLInputValue[] = [];

    if (filter.projectId) {
      where.push('i.project_id = ?');
      params.push(filter.projectId);
    }
    if (filter.projectKey) {
      where.push('p.key = ?');
      params.push(filter.projectKey.trim().toUpperCase());
    }
    if (filter.stateGroup) {
      where.push('i.state_group = ?');
      params.push(assertValidStateGroup(filter.stateGroup));
    }
    if (filter.stateName) {
      where.push('LOWER(i.state_name) = LOWER(?)');
      params.push(filter.stateName.trim());
    }
    if (filter.priority) {
      where.push('i.priority = ?');
      params.push(assertValidPriority(filter.priority));
    }
    if (filter.issueType) {
      where.push('i.issue_type = ?');
      params.push(assertValidIssueType(filter.issueType));
    }
    if (filter.cycleId) {
      where.push('i.cycle_id = ?');
      params.push(filter.cycleId);
    }
    if (filter.moduleId) {
      where.push('i.module_id = ?');
      params.push(filter.moduleId);
    }
    if (filter.milestoneId) {
      where.push('i.milestone_id = ?');
      params.push(filter.milestoneId);
    }
    if (filter.parentIssueId === null) {
      where.push('i.parent_issue_id IS NULL');
    } else if (filter.parentIssueId !== undefined) {
      where.push('i.parent_issue_id = ?');
      params.push(filter.parentIssueId);
    }
    if (filter.search) {
      const q = `%${filter.search.trim().toLowerCase()}%`;
      where.push('(LOWER(i.identifier) LIKE ? OR LOWER(i.title) LIKE ? OR LOWER(i.description_md) LIKE ?)');
      params.push(q, q, q);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.kernels.db.sqlQuery<IssueRow>(
      `SELECT i.*, p.key AS project_key
       FROM manager_issues i
       JOIN manager_projects p ON p.id = i.project_id
       ${whereSql}
       ORDER BY i.sort_order ASC, i.sequence_id ASC`,
      params
    );

    let items = rows.map((r) => this.mapIssue(r));

    if (filter.assigneeRef) {
      const target = filter.assigneeRef.trim();
      items = items.filter((iss) => iss.assigneeRefs.includes(target));
    }
    if (filter.label) {
      const target = filter.label.trim().toLowerCase();
      items = items.filter((iss) => iss.labels.some((l) => l.toLowerCase() === target));
    }

    const offset = Math.max(0, Math.floor(filter.offset ?? 0));
    const limit = filter.limit !== undefined ? Math.max(0, Math.floor(filter.limit)) : items.length;
    return items.slice(offset, offset + limit);
  }

  public updateIssue(input: UpdateIssueInput): ManagerIssue {
    const existing = this.getIssue(input.idOrIdentifier);
    if (!existing) {
      throw new Error(`Issue not found: ${input.idOrIdentifier}`);
    }
    const project = this.getProject(existing.projectId)!;

    const title = input.title !== undefined ? input.title.trim() : existing.title;
    if (!title) throw new Error('Issue title cannot be empty');

    const descriptionMd =
      input.descriptionMd !== undefined ? input.descriptionMd : existing.descriptionMd;
    const priority =
      input.priority !== undefined ? assertValidPriority(input.priority) : existing.priority;
    const issueType =
      input.issueType !== undefined ? assertValidIssueType(input.issueType) : existing.issueType;

    let stateGroup = existing.stateGroup;
    let stateName = existing.stateName;
    if (input.stateGroup !== undefined || input.stateName !== undefined) {
      const resolved = this.resolveState(project, input.stateGroup, input.stateName);
      stateGroup = resolved.stateGroup;
      stateName = resolved.stateName;
    }

    const labels =
      input.labels !== undefined ? normalizeStringArray(input.labels) : existing.labels;
    const assigneeRefs =
      input.assigneeRefs !== undefined
        ? normalizeStringArray(input.assigneeRefs)
        : existing.assigneeRefs;

    const estimatePoints =
      input.estimatePoints === undefined
        ? existing.estimatePoints
        : input.estimatePoints === null
          ? null
          : Number(input.estimatePoints);
    if (estimatePoints !== null && (!Number.isFinite(estimatePoints) || estimatePoints < 0)) {
      throw new Error(`Invalid estimatePoints: ${String(input.estimatePoints)}`);
    }

    const startDate = input.startDate !== undefined ? input.startDate : existing.startDate;
    const dueDate = input.dueDate !== undefined ? input.dueDate : existing.dueDate;
    const sortOrder = input.sortOrder !== undefined ? input.sortOrder : existing.sortOrder;
    const planeIssueId =
      input.planeIssueId !== undefined ? input.planeIssueId : existing.planeIssueId;

    return this.kernels.db.transaction(() => {
      const now = Date.now();

      let nextParentId = existing.parentIssueId;
      let parentIssue: ManagerIssue | null = null;
      if (input.parentIssueId !== undefined) {
        if (input.parentIssueId === null) {
          nextParentId = null;
        } else {
          parentIssue = this.getIssue(input.parentIssueId);
          if (!parentIssue) {
            throw new Error(`Parent issue not found: ${input.parentIssueId}`);
          }
          if (parentIssue.projectId !== existing.projectId) {
            throw new Error(`Parent issue ${parentIssue.identifier} belongs to a different project`);
          }
          this.assertNoParentIssueCycle(existing.id, parentIssue.id);
          nextParentId = parentIssue.id;
        }
      }

      let nextCycleId = existing.cycleId;
      let nextCycle: ManagerCycle | null = null;
      if (input.cycleId !== undefined) {
        if (input.cycleId === null) {
          nextCycleId = null;
        } else {
          nextCycle = this.getCycle(input.cycleId);
          if (!nextCycle || nextCycle.projectId !== existing.projectId) {
            throw new Error(`Cycle not found in project ${project.key}: ${input.cycleId}`);
          }
          nextCycleId = nextCycle.id;
        }
      }

      let nextModuleId = existing.moduleId;
      let nextModule: ManagerModule | null = null;
      if (input.moduleId !== undefined) {
        if (input.moduleId === null) {
          nextModuleId = null;
        } else {
          nextModule = this.getModule(input.moduleId);
          if (!nextModule || nextModule.projectId !== existing.projectId) {
            throw new Error(`Module not found in project ${project.key}: ${input.moduleId}`);
          }
          nextModuleId = nextModule.id;
        }
      }

      let nextMilestoneId = existing.milestoneId;
      let nextMilestone: ManagerMilestone | null = null;
      if (input.milestoneId !== undefined) {
        if (input.milestoneId === null) {
          nextMilestoneId = null;
        } else {
          nextMilestone = this.getMilestone(input.milestoneId);
          if (!nextMilestone || nextMilestone.projectId !== existing.projectId) {
            throw new Error(`Milestone not found in project ${project.key}: ${input.milestoneId}`);
          }
          nextMilestoneId = nextMilestone.id;
        }
      }

      let completedAt = existing.completedAt;
      if (input.completedAt !== undefined) {
        completedAt = input.completedAt;
      } else if (stateGroup === 'completed' && existing.stateGroup !== 'completed') {
        completedAt = now;
      } else if (stateGroup !== 'completed' && existing.stateGroup === 'completed') {
        completedAt = null;
      }

      const canonicalHash = computeIssueCanonicalHash({
        projectKey: existing.projectKey,
        identifier: existing.identifier,
        title,
        descriptionMd,
        stateGroup,
        stateName,
        priority,
        issueType,
        labels,
        assigneeRefs,
        estimatePoints,
        startDate,
        dueDate,
        parentIssueId: nextParentId,
        cycleId: nextCycleId,
        moduleId: nextModuleId,
        milestoneId: nextMilestoneId,
      });

      this.kernels.db.sqlExec(
        `UPDATE manager_issues
         SET title = ?, description_md = ?, state_group = ?, state_name = ?,
             priority = ?, issue_type = ?, labels_json = ?, assignee_refs_json = ?,
             estimate_points = ?, start_date = ?, due_date = ?,
             parent_issue_id = ?, cycle_id = ?, module_id = ?, milestone_id = ?,
             sort_order = ?, plane_issue_id = ?, canonical_hash = ?,
             completed_at = ?, updated_at = ?
         WHERE id = ?`,
        [
          title,
          descriptionMd,
          stateGroup,
          stateName,
          priority,
          issueType,
          JSON.stringify(labels),
          JSON.stringify(assigneeRefs),
          estimatePoints,
          startDate,
          dueDate,
          nextParentId,
          nextCycleId,
          nextModuleId,
          nextMilestoneId,
          sortOrder,
          planeIssueId,
          canonicalHash,
          completedAt,
          now,
          existing.id,
        ]
      );

      this.kernels.pointer.updateNode(existing.pointerId, {
        label: `${existing.identifier}: ${title}`,
        canonicalHash,
        props: {
          title,
          descriptionMd,
          stateGroup,
          stateName,
          priority,
          issueType,
          labels,
          assigneeRefs,
          estimatePoints,
          startDate,
          dueDate,
          parentIssueId: nextParentId,
          cycleId: nextCycleId,
          moduleId: nextModuleId,
          milestoneId: nextMilestoneId,
          planeIssueId,
        },
      });

      if (input.parentIssueId !== undefined) {
        this.clearContainsFromKind(existing.pointerId, MANAGER_ISSUE_KIND);
        if (parentIssue) {
          this.ensureContainsEdge(parentIssue.pointerId, existing.pointerId, existing.sequenceId);
        }
      }
      if (input.cycleId !== undefined) {
        this.clearContainsFromKind(existing.pointerId, MANAGER_CYCLE_KIND);
        if (nextCycle) {
          this.ensureContainsEdge(nextCycle.pointerId, existing.pointerId, existing.sequenceId);
        }
      }
      if (input.moduleId !== undefined) {
        this.clearContainsFromKind(existing.pointerId, MANAGER_MODULE_KIND);
        if (nextModule) {
          this.ensureContainsEdge(nextModule.pointerId, existing.pointerId, existing.sequenceId);
        }
      }
      if (input.milestoneId !== undefined) {
        this.clearContainsFromKind(existing.pointerId, MANAGER_MILESTONE_KIND);
        if (nextMilestone) {
          this.ensureContainsEdge(nextMilestone.pointerId, existing.pointerId, existing.sequenceId);
        }
      }

      return this.getIssue(existing.id)!;
    });
  }

  public bulkUpdateIssues(input: BulkUpdateIssuesInput): BulkUpdateIssuesResult {
    const ids = input.issueIdsOrIdentifiers ?? [];
    if (ids.length === 0) {
      return { updatedCount: 0, issues: [] };
    }
    return this.kernels.db.transaction(() => {
      const updated: ManagerIssue[] = [];
      for (const idOrIdent of ids) {
        const current = this.getIssue(idOrIdent);
        if (!current) {
          throw new Error(`Bulk update target issue not found: ${idOrIdent}`);
        }
        let nextLabels = current.labels;
        if (input.patch.addLabels || input.patch.removeLabels) {
          const removeSet = new Set((input.patch.removeLabels ?? []).map((l) => l.trim()));
          const merged = nextLabels.filter((l) => !removeSet.has(l));
          for (const addL of input.patch.addLabels ?? []) {
            const clean = addL.trim();
            if (clean && !merged.includes(clean)) merged.push(clean);
          }
          nextLabels = merged;
        }
        const res = this.updateIssue({
          idOrIdentifier: current.id,
          stateGroup: input.patch.stateGroup,
          stateName: input.patch.stateName,
          priority: input.patch.priority,
          issueType: input.patch.issueType,
          assigneeRefs: input.patch.assigneeRefs,
          labels: nextLabels,
          cycleId: input.patch.cycleId,
          moduleId: input.patch.moduleId,
          milestoneId: input.patch.milestoneId,
        });
        updated.push(res);
      }
      return { updatedCount: updated.length, issues: updated };
    });
  }

  public deleteIssue(idOrIdentifier: string): { id: string; deleted: boolean } {
    const existing = this.getIssue(idOrIdentifier);
    if (!existing) return { id: idOrIdentifier, deleted: false };
    return this.kernels.db.transaction(() => {
      this.kernels.db.sqlExec('UPDATE manager_issues SET parent_issue_id = NULL WHERE parent_issue_id = ?', [
        existing.id,
      ]);
      this.kernels.db.sqlExec('DELETE FROM manager_issues WHERE id = ?', [existing.id]);
      this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [existing.pointerId]);
      return { id: existing.id, deleted: true };
    });
  }

  // ---------- Comments CRUD ----------

  public addComment(input: CreateCommentInput): ManagerComment {
    const issue = this.getIssue(input.issueIdOrIdentifier);
    if (!issue) {
      throw new Error(`Issue not found: ${input.issueIdOrIdentifier}`);
    }
    const bodyMd = input.bodyMd.trim();
    if (!bodyMd) {
      throw new Error('Comment body cannot be empty');
    }
    const id = `cmt_${generateUlid()}`;
    const now = Date.now();
    this.kernels.db.sqlExec(
      `INSERT INTO manager_comments (id, issue_id, author_ref, body_md, plane_comment_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, issue.id, input.authorRef.trim() || 'human:anonymous', bodyMd, input.planeCommentId ?? null, now, now]
    );
    const rows = this.kernels.db.sqlQuery<CommentRow>(
      'SELECT * FROM manager_comments WHERE id = ? LIMIT 1',
      [id]
    );
    return this.mapComment(rows[0]!);
  }

  public listComments(issueIdOrIdentifier: string): ManagerComment[] {
    const issue = this.getIssue(issueIdOrIdentifier);
    if (!issue) return [];
    const rows = this.kernels.db.sqlQuery<CommentRow>(
      'SELECT * FROM manager_comments WHERE issue_id = ? ORDER BY created_at ASC',
      [issue.id]
    );
    return rows.map((r) => this.mapComment(r));
  }

  public deleteComment(commentId: string): { id: string; deleted: boolean } {
    const res = this.kernels.db.sqlExec('DELETE FROM manager_comments WHERE id = ?', [commentId]);
    return { id: commentId, deleted: Number(res.changes) > 0 };
  }

  // ---------- Cycle CRUD & Burndown ----------

  public createCycle(input: CreateCycleInput): ManagerCycle {
    const project = this.getProject(input.projectIdOrKey);
    if (!project) {
      throw new Error(`Project not found: ${input.projectIdOrKey}`);
    }
    const name = input.name.trim();
    if (!name) throw new Error('Cycle name cannot be empty');
    enumerateDateBuckets(input.startDate, input.endDate);

    const description = (input.description ?? '').trim();
    const goal = (input.goal ?? '').trim();
    const status: ManagerCycleStatus = input.status ?? 'upcoming';
    const canonicalHash = computeCycleCanonicalHash({
      projectKey: project.key,
      name,
      description,
      goal,
      startDate: input.startDate,
      endDate: input.endDate,
      status,
    });

    return this.kernels.db.transaction(() => {
      const id = `cyc_${generateUlid()}`;
      const now = Date.now();
      const pointer = this.kernels.pointer.createAtom({
        kind: MANAGER_CYCLE_KIND,
        label: `${project.key} Cycle: ${name}`,
        alias: cycleAlias(project.key, id),
        canonicalHash,
        props: {
          cycleId: id,
          projectId: project.id,
          projectKey: project.key,
          name,
          description,
          goal,
          startDate: input.startDate,
          endDate: input.endDate,
          status,
          planeCycleId: input.planeCycleId ?? null,
        },
      });

      this.kernels.db.sqlExec(
        `INSERT INTO manager_cycles (
          id, project_id, name, description, goal, start_date, end_date, status,
          plane_cycle_id, pointer_id, canonical_hash, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          project.id,
          name,
          description,
          goal,
          input.startDate,
          input.endDate,
          status,
          input.planeCycleId ?? null,
          pointer.id,
          canonicalHash,
          now,
          now,
        ]
      );
      this.ensureContainsEdge(project.pointerId, pointer.id);
      return this.getCycle(id)!;
    });
  }

  public getCycle(idOrAlias: string): ManagerCycle | null {
    const trimmed = idOrAlias.trim();
    if (!trimmed) return null;
    const rows = this.kernels.db.sqlQuery<CycleRow>(
      `SELECT c.*, p.key AS project_key
       FROM manager_cycles c
       JOIN manager_projects p ON p.id = c.project_id
       WHERE c.id = ? OR c.pointer_id = ? OR c.plane_cycle_id = ?
       LIMIT 1`,
      [trimmed, trimmed, trimmed]
    );
    if (rows.length > 0) return this.mapCycle(rows[0]!);
    const resolved = this.kernels.pointer.resolve(trimmed);
    if (resolved && resolved.kind === MANAGER_CYCLE_KIND && typeof resolved.props.cycleId === 'string') {
      return this.getCycle(resolved.props.cycleId);
    }
    return null;
  }

  public listCycles(projectIdOrKey?: string): ManagerCycle[] {
    if (projectIdOrKey) {
      const project = this.getProject(projectIdOrKey);
      if (!project) return [];
      const rows = this.kernels.db.sqlQuery<CycleRow>(
        `SELECT c.*, p.key AS project_key
         FROM manager_cycles c
         JOIN manager_projects p ON p.id = c.project_id
         WHERE c.project_id = ?
         ORDER BY c.start_date ASC, c.created_at ASC`,
        [project.id]
      );
      return rows.map((r) => this.mapCycle(r));
    }
    const rows = this.kernels.db.sqlQuery<CycleRow>(
      `SELECT c.*, p.key AS project_key
       FROM manager_cycles c
       JOIN manager_projects p ON p.id = c.project_id
       ORDER BY c.start_date ASC, c.created_at ASC`
    );
    return rows.map((r) => this.mapCycle(r));
  }

  public updateCycle(input: UpdateCycleInput): ManagerCycle {
    const existing = this.getCycle(input.id);
    if (!existing) throw new Error(`Cycle not found: ${input.id}`);
    const name = input.name !== undefined ? input.name.trim() : existing.name;
    if (!name) throw new Error('Cycle name cannot be empty');
    const description = input.description !== undefined ? input.description.trim() : existing.description;
    const goal = input.goal !== undefined ? input.goal.trim() : existing.goal;
    const startDate = input.startDate ?? existing.startDate;
    const endDate = input.endDate ?? existing.endDate;
    enumerateDateBuckets(startDate, endDate);
    const status = input.status ?? existing.status;
    const planeCycleId = input.planeCycleId !== undefined ? input.planeCycleId : existing.planeCycleId;
    const canonicalHash = computeCycleCanonicalHash({
      projectKey: existing.projectKey,
      name,
      description,
      goal,
      startDate,
      endDate,
      status,
    });

    return this.kernels.db.transaction(() => {
      const now = Date.now();
      this.kernels.db.sqlExec(
        `UPDATE manager_cycles
         SET name = ?, description = ?, goal = ?, start_date = ?, end_date = ?, status = ?,
             plane_cycle_id = ?, canonical_hash = ?, updated_at = ?
         WHERE id = ?`,
        [name, description, goal, startDate, endDate, status, planeCycleId, canonicalHash, now, existing.id]
      );
      this.kernels.pointer.updateNode(existing.pointerId, {
        label: `${existing.projectKey} Cycle: ${name}`,
        canonicalHash,
        props: { name, description, goal, startDate, endDate, status, planeCycleId },
      });
      return this.getCycle(existing.id)!;
    });
  }

  public deleteCycle(id: string): { id: string; deleted: boolean } {
    const existing = this.getCycle(id);
    if (!existing) return { id, deleted: false };
    return this.kernels.db.transaction(() => {
      this.kernels.db.sqlExec('UPDATE manager_issues SET cycle_id = NULL WHERE cycle_id = ?', [
        existing.id,
      ]);
      this.kernels.db.sqlExec('DELETE FROM manager_cycles WHERE id = ?', [existing.id]);
      this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [existing.pointerId]);
      return { id: existing.id, deleted: true };
    });
  }

  public getCycleBurndown(cycleIdOrAlias: string): ManagerBurndownReport {
    const cycle = this.getCycle(cycleIdOrAlias);
    if (!cycle) {
      throw new Error(`Cycle not found: ${cycleIdOrAlias}`);
    }
    const issues = this.listIssues({ cycleId: cycle.id, limit: 10000 });
    const dates = enumerateDateBuckets(cycle.startDate, cycle.endDate);

    let totalPoints = 0;
    let completedPoints = 0;
    let completedCount = 0;

    for (const iss of issues) {
      const pts = iss.estimatePoints ?? 0;
      totalPoints += pts;
      if (iss.stateGroup === 'completed') {
        completedPoints += pts;
        completedCount += 1;
      }
    }

    const series: ManagerBurndownPoint[] = dates.map((date, idx) => {
      const idealRemainingPoints =
        dates.length <= 1
          ? 0
          : Math.round(totalPoints * (1 - idx / (dates.length - 1)) * 100) / 100;

      let bucketCompletedPoints = 0;
      let bucketCompletedCount = 0;
      for (const iss of issues) {
        if (iss.stateGroup !== 'completed') continue;
        const doneDate = toUtcDateString(iss.completedAt ?? iss.updatedAt);
        if (doneDate <= date) {
          bucketCompletedPoints += iss.estimatePoints ?? 0;
          bucketCompletedCount += 1;
        }
      }

      const actualRemainingPoints = Math.max(
        0,
        Math.round((totalPoints - bucketCompletedPoints) * 100) / 100
      );

      return {
        date,
        idealRemainingPoints,
        actualRemainingPoints,
        completedPoints: Math.round(bucketCompletedPoints * 100) / 100,
        completedCount: bucketCompletedCount,
      };
    });

    return {
      cycle,
      totalPoints: Math.round(totalPoints * 100) / 100,
      completedPoints: Math.round(completedPoints * 100) / 100,
      remainingPoints: Math.max(0, Math.round((totalPoints - completedPoints) * 100) / 100),
      totalCount: issues.length,
      completedCount,
      series,
    };
  }

  // ---------- Module CRUD & Summary ----------

  public createModule(input: CreateModuleInput): ManagerModule {
    const project = this.getProject(input.projectIdOrKey);
    if (!project) {
      throw new Error(`Project not found: ${input.projectIdOrKey}`);
    }
    const name = input.name.trim();
    if (!name) throw new Error('Module name cannot be empty');
    const description = (input.description ?? '').trim();
    const leadRef = input.leadRef ?? null;
    const status: ManagerModuleStatus = input.status ?? 'planned';
    const startDate = input.startDate ?? null;
    const targetDate = input.targetDate ?? null;
    const canonicalHash = computeModuleCanonicalHash({
      projectKey: project.key,
      name,
      description,
      leadRef,
      status,
      startDate,
      targetDate,
    });

    return this.kernels.db.transaction(() => {
      const id = `mod_${generateUlid()}`;
      const now = Date.now();
      const pointer = this.kernels.pointer.createAtom({
        kind: MANAGER_MODULE_KIND,
        label: `${project.key} Module: ${name}`,
        alias: moduleAlias(project.key, id),
        canonicalHash,
        props: {
          moduleId: id,
          projectId: project.id,
          projectKey: project.key,
          name,
          description,
          leadRef,
          status,
          startDate,
          targetDate,
          planeModuleId: input.planeModuleId ?? null,
        },
      });
      this.kernels.db.sqlExec(
        `INSERT INTO manager_modules (
          id, project_id, name, description, lead_ref, status, start_date, target_date,
          plane_module_id, pointer_id, canonical_hash, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          project.id,
          name,
          description,
          leadRef,
          status,
          startDate,
          targetDate,
          input.planeModuleId ?? null,
          pointer.id,
          canonicalHash,
          now,
          now,
        ]
      );
      this.ensureContainsEdge(project.pointerId, pointer.id);
      return this.getModule(id)!;
    });
  }

  public getModule(idOrAlias: string): ManagerModule | null {
    const trimmed = idOrAlias.trim();
    if (!trimmed) return null;
    const rows = this.kernels.db.sqlQuery<ModuleRow>(
      `SELECT m.*, p.key AS project_key
       FROM manager_modules m
       JOIN manager_projects p ON p.id = m.project_id
       WHERE m.id = ? OR m.pointer_id = ? OR m.plane_module_id = ?
       LIMIT 1`,
      [trimmed, trimmed, trimmed]
    );
    if (rows.length > 0) return this.mapModule(rows[0]!);
    const resolved = this.kernels.pointer.resolve(trimmed);
    if (resolved && resolved.kind === MANAGER_MODULE_KIND && typeof resolved.props.moduleId === 'string') {
      return this.getModule(resolved.props.moduleId);
    }
    return null;
  }

  public listModules(projectIdOrKey?: string): ManagerModule[] {
    if (projectIdOrKey) {
      const project = this.getProject(projectIdOrKey);
      if (!project) return [];
      const rows = this.kernels.db.sqlQuery<ModuleRow>(
        `SELECT m.*, p.key AS project_key
         FROM manager_modules m
         JOIN manager_projects p ON p.id = m.project_id
         WHERE m.project_id = ?
         ORDER BY m.created_at ASC`,
        [project.id]
      );
      return rows.map((r) => this.mapModule(r));
    }
    const rows = this.kernels.db.sqlQuery<ModuleRow>(
      `SELECT m.*, p.key AS project_key
       FROM manager_modules m
       JOIN manager_projects p ON p.id = m.project_id
       ORDER BY m.created_at ASC`
    );
    return rows.map((r) => this.mapModule(r));
  }

  public updateModule(input: UpdateModuleInput): ManagerModule {
    const existing = this.getModule(input.id);
    if (!existing) throw new Error(`Module not found: ${input.id}`);
    const name = input.name !== undefined ? input.name.trim() : existing.name;
    if (!name) throw new Error('Module name cannot be empty');
    const description = input.description !== undefined ? input.description.trim() : existing.description;
    const leadRef = input.leadRef !== undefined ? input.leadRef : existing.leadRef;
    const status = input.status ?? existing.status;
    const startDate = input.startDate !== undefined ? input.startDate : existing.startDate;
    const targetDate = input.targetDate !== undefined ? input.targetDate : existing.targetDate;
    const planeModuleId = input.planeModuleId !== undefined ? input.planeModuleId : existing.planeModuleId;
    const canonicalHash = computeModuleCanonicalHash({
      projectKey: existing.projectKey,
      name,
      description,
      leadRef,
      status,
      startDate,
      targetDate,
    });

    return this.kernels.db.transaction(() => {
      const now = Date.now();
      this.kernels.db.sqlExec(
        `UPDATE manager_modules
         SET name = ?, description = ?, lead_ref = ?, status = ?, start_date = ?, target_date = ?,
             plane_module_id = ?, canonical_hash = ?, updated_at = ?
         WHERE id = ?`,
        [name, description, leadRef, status, startDate, targetDate, planeModuleId, canonicalHash, now, existing.id]
      );
      this.kernels.pointer.updateNode(existing.pointerId, {
        label: `${existing.projectKey} Module: ${name}`,
        canonicalHash,
        props: { name, description, leadRef, status, startDate, targetDate, planeModuleId },
      });
      return this.getModule(existing.id)!;
    });
  }

  public deleteModule(id: string): { id: string; deleted: boolean } {
    const existing = this.getModule(id);
    if (!existing) return { id, deleted: false };
    return this.kernels.db.transaction(() => {
      this.kernels.db.sqlExec('UPDATE manager_issues SET module_id = NULL WHERE module_id = ?', [
        existing.id,
      ]);
      this.kernels.db.sqlExec('DELETE FROM manager_modules WHERE id = ?', [existing.id]);
      this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [existing.pointerId]);
      return { id: existing.id, deleted: true };
    });
  }

  public getModuleSummary(moduleIdOrAlias: string): ManagerModuleSummary {
    const mod = this.getModule(moduleIdOrAlias);
    if (!mod) {
      throw new Error(`Module not found: ${moduleIdOrAlias}`);
    }
    const issues = this.listIssues({ moduleId: mod.id, limit: 10000 });
    const countsByStateGroup: Record<ManagerStateGroup, number> = {
      backlog: 0,
      unstarted: 0,
      started: 0,
      completed: 0,
      cancelled: 0,
    };

    let totalPoints = 0;
    let completedPoints = 0;
    let blockedCount = 0;

    for (const iss of issues) {
      countsByStateGroup[iss.stateGroup] += 1;
      const pts = iss.estimatePoints ?? 0;
      totalPoints += pts;
      if (iss.stateGroup === 'completed') {
        completedPoints += pts;
      }
      const blockers = this.kernels.db.sqlQuery<{ src_id: string }>(
        'SELECT src_id FROM edges WHERE dst_id = ? AND rel_type = ?',
        [iss.pointerId, MANAGER_BLOCKS_REL]
      );
      if (blockers.length > 0) {
        const hasActiveBlocker = blockers.some((b) => {
          const blockerIssue = this.getIssue(b.src_id);
          return !blockerIssue || (blockerIssue.stateGroup !== 'completed' && blockerIssue.stateGroup !== 'cancelled');
        });
        if (hasActiveBlocker) blockedCount += 1;
      }
    }

    const totalCount = issues.length;
    const completedCount = countsByStateGroup.completed;
    const completionPercent =
      totalCount > 0 ? Math.round((completedCount / totalCount) * 10000) / 100 : 0;

    return {
      module: mod,
      totalCount,
      completedCount,
      startedCount: countsByStateGroup.started,
      unstartedCount: countsByStateGroup.unstarted,
      backlogCount: countsByStateGroup.backlog,
      cancelledCount: countsByStateGroup.cancelled,
      totalPoints: Math.round(totalPoints * 100) / 100,
      completedPoints: Math.round(completedPoints * 100) / 100,
      completionPercent,
      countsByStateGroup,
      blockedCount,
    };
  }

  // ---------- Milestone CRUD ----------

  public createMilestone(input: CreateMilestoneInput): ManagerMilestone {
    const project = this.getProject(input.projectIdOrKey);
    if (!project) {
      throw new Error(`Project not found: ${input.projectIdOrKey}`);
    }
    const name = input.name.trim();
    if (!name) throw new Error('Milestone name cannot be empty');
    const description = (input.description ?? '').trim();
    const targetDate = input.targetDate ?? null;
    const gateCriteria = (input.gateCriteria ?? '').trim();
    const status: ManagerMilestoneStatus = input.status ?? 'planned';
    const canonicalHash = computeMilestoneCanonicalHash({
      projectKey: project.key,
      name,
      description,
      targetDate,
      gateCriteria,
      status,
    });

    return this.kernels.db.transaction(() => {
      const id = `ms_${generateUlid()}`;
      const now = Date.now();
      const pointer = this.kernels.pointer.createAtom({
        kind: MANAGER_MILESTONE_KIND,
        label: `${project.key} Milestone: ${name}`,
        alias: milestoneAlias(project.key, id),
        canonicalHash,
        props: {
          milestoneId: id,
          projectId: project.id,
          projectKey: project.key,
          name,
          description,
          targetDate,
          gateCriteria,
          status,
          planeMilestoneId: input.planeMilestoneId ?? null,
        },
      });
      this.kernels.db.sqlExec(
        `INSERT INTO manager_milestones (
          id, project_id, name, description, target_date, gate_criteria, status,
          plane_milestone_id, pointer_id, canonical_hash, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          project.id,
          name,
          description,
          targetDate,
          gateCriteria,
          status,
          input.planeMilestoneId ?? null,
          pointer.id,
          canonicalHash,
          now,
          now,
        ]
      );
      this.ensureContainsEdge(project.pointerId, pointer.id);
      return this.getMilestone(id)!;
    });
  }

  public getMilestone(idOrAlias: string): ManagerMilestone | null {
    const trimmed = idOrAlias.trim();
    if (!trimmed) return null;
    const rows = this.kernels.db.sqlQuery<MilestoneRow>(
      `SELECT m.*, p.key AS project_key
       FROM manager_milestones m
       JOIN manager_projects p ON p.id = m.project_id
       WHERE m.id = ? OR m.pointer_id = ? OR m.plane_milestone_id = ?
       LIMIT 1`,
      [trimmed, trimmed, trimmed]
    );
    if (rows.length > 0) return this.mapMilestone(rows[0]!);
    const resolved = this.kernels.pointer.resolve(trimmed);
    if (
      resolved &&
      resolved.kind === MANAGER_MILESTONE_KIND &&
      typeof resolved.props.milestoneId === 'string'
    ) {
      return this.getMilestone(resolved.props.milestoneId);
    }
    return null;
  }

  public listMilestones(projectIdOrKey?: string): ManagerMilestone[] {
    if (projectIdOrKey) {
      const project = this.getProject(projectIdOrKey);
      if (!project) return [];
      const rows = this.kernels.db.sqlQuery<MilestoneRow>(
        `SELECT m.*, p.key AS project_key
         FROM manager_milestones m
         JOIN manager_projects p ON p.id = m.project_id
         WHERE m.project_id = ?
         ORDER BY COALESCE(m.target_date, '9999-12-31') ASC, m.created_at ASC`,
        [project.id]
      );
      return rows.map((r) => this.mapMilestone(r));
    }
    const rows = this.kernels.db.sqlQuery<MilestoneRow>(
      `SELECT m.*, p.key AS project_key
       FROM manager_milestones m
       JOIN manager_projects p ON p.id = m.project_id
       ORDER BY COALESCE(m.target_date, '9999-12-31') ASC, m.created_at ASC`
    );
    return rows.map((r) => this.mapMilestone(r));
  }

  public updateMilestone(input: UpdateMilestoneInput): ManagerMilestone {
    const existing = this.getMilestone(input.id);
    if (!existing) throw new Error(`Milestone not found: ${input.id}`);
    const name = input.name !== undefined ? input.name.trim() : existing.name;
    if (!name) throw new Error('Milestone name cannot be empty');
    const description = input.description !== undefined ? input.description.trim() : existing.description;
    const targetDate = input.targetDate !== undefined ? input.targetDate : existing.targetDate;
    const gateCriteria = input.gateCriteria !== undefined ? input.gateCriteria.trim() : existing.gateCriteria;
    const status = input.status ?? existing.status;
    const planeMilestoneId =
      input.planeMilestoneId !== undefined ? input.planeMilestoneId : existing.planeMilestoneId;
    const canonicalHash = computeMilestoneCanonicalHash({
      projectKey: existing.projectKey,
      name,
      description,
      targetDate,
      gateCriteria,
      status,
    });

    return this.kernels.db.transaction(() => {
      const now = Date.now();
      this.kernels.db.sqlExec(
        `UPDATE manager_milestones
         SET name = ?, description = ?, target_date = ?, gate_criteria = ?, status = ?,
             plane_milestone_id = ?, canonical_hash = ?, updated_at = ?
         WHERE id = ?`,
        [name, description, targetDate, gateCriteria, status, planeMilestoneId, canonicalHash, now, existing.id]
      );
      this.kernels.pointer.updateNode(existing.pointerId, {
        label: `${existing.projectKey} Milestone: ${name}`,
        canonicalHash,
        props: { name, description, targetDate, gateCriteria, status, planeMilestoneId },
      });
      return this.getMilestone(existing.id)!;
    });
  }

  public deleteMilestone(id: string): { id: string; deleted: boolean } {
    const existing = this.getMilestone(id);
    if (!existing) return { id, deleted: false };
    return this.kernels.db.transaction(() => {
      this.kernels.db.sqlExec('UPDATE manager_issues SET milestone_id = NULL WHERE milestone_id = ?', [
        existing.id,
      ]);
      this.kernels.db.sqlExec('DELETE FROM manager_milestones WHERE id = ?', [existing.id]);
      this.kernels.db.sqlExec('DELETE FROM nodes WHERE id = ?', [existing.pointerId]);
      return { id: existing.id, deleted: true };
    });
  }

  // ---------- Semantic Links ----------

  public addLink(input: AddLinkInput): ManagerSemanticLink {
    const src = this.resolvePointer(input.srcIdOrAlias);
    if (!src) {
      throw new Error(`Source pointer/entity not found: ${input.srcIdOrAlias}`);
    }
    const dst = this.resolvePointer(input.dstIdOrAlias);
    if (!dst) {
      throw new Error(`Target pointer/entity not found: ${input.dstIdOrAlias}`);
    }
    const relType = input.relType.trim();
    if (!relType) {
      throw new Error('Link relType cannot be empty');
    }

    const existing = this.kernels.db.sqlQuery<{
      id: string;
      src_id: string;
      dst_id: string;
      rel_type: string;
      props_json: string;
      created_at: number;
    }>(
      'SELECT id, src_id, dst_id, rel_type, props_json, created_at FROM edges WHERE src_id = ? AND dst_id = ? AND rel_type = ? LIMIT 1',
      [src.id, dst.id, relType]
    );

    if (existing.length > 0) {
      const row = existing[0]!;
      return {
        id: row.id,
        srcPointerId: row.src_id,
        dstPointerId: row.dst_id,
        relType: row.rel_type,
        props: input.props ?? (JSON.parse(row.props_json) as Record<string, unknown>),
        createdAt: Number(row.created_at),
      };
    }

    const edge: PointerEdge = this.kernels.pointer.link(
      src.id,
      dst.id,
      relType,
      input.props ?? {}
    );
    return {
      id: edge.id,
      srcPointerId: edge.srcId,
      dstPointerId: edge.dstId,
      relType: edge.relType,
      props: edge.props,
      createdAt: edge.createdAt,
    };
  }

  public removeLink(input: RemoveLinkInput): { deletedCount: number } {
    if (input.linkId) {
      const res = this.kernels.db.sqlExec('DELETE FROM edges WHERE id = ?', [input.linkId]);
      return { deletedCount: Number(res.changes) };
    }
    if (!input.srcIdOrAlias || !input.dstIdOrAlias) {
      throw new Error('removeLink requires either linkId or both srcIdOrAlias and dstIdOrAlias');
    }
    const src = this.resolvePointer(input.srcIdOrAlias);
    const dst = this.resolvePointer(input.dstIdOrAlias);
    if (!src || !dst) return { deletedCount: 0 };

    if (input.relType) {
      const res = this.kernels.db.sqlExec(
        'DELETE FROM edges WHERE src_id = ? AND dst_id = ? AND rel_type = ?',
        [src.id, dst.id, input.relType]
      );
      return { deletedCount: Number(res.changes) };
    }
    const res = this.kernels.db.sqlExec('DELETE FROM edges WHERE src_id = ? AND dst_id = ?', [
      src.id,
      dst.id,
    ]);
    return { deletedCount: Number(res.changes) };
  }

  // ---------- Sync State Helpers ----------

  public getSyncStateByRemote(
    remoteSystem: string,
    entityKind: string,
    remoteId: string
  ): SyncStateRecord | null {
    const rows = this.kernels.db.sqlQuery<SyncStateRow>(
      'SELECT * FROM manager_sync_state WHERE remote_system = ? AND entity_kind = ? AND remote_id = ? LIMIT 1',
      [remoteSystem, entityKind, remoteId]
    );
    if (rows.length === 0) return null;
    const r = rows[0]!;
    return {
      id: r.id,
      projectId: r.project_id ?? null,
      remoteSystem: r.remote_system,
      remoteId: r.remote_id,
      localId: r.local_id,
      entityKind: r.entity_kind,
      lastCanonicalHash: r.last_canonical_hash ?? null,
      lastSyncedAt: Number(r.last_synced_at),
      meta: JSON.parse(r.meta_json || '{}') as Record<string, unknown>,
    };
  }

  public getSyncStateByLocal(localId: string, remoteSystem = 'plane'): SyncStateRecord | null {
    const rows = this.kernels.db.sqlQuery<SyncStateRow>(
      'SELECT * FROM manager_sync_state WHERE remote_system = ? AND local_id = ? LIMIT 1',
      [remoteSystem, localId]
    );
    if (rows.length === 0) return null;
    const r = rows[0]!;
    return {
      id: r.id,
      projectId: r.project_id ?? null,
      remoteSystem: r.remote_system,
      remoteId: r.remote_id,
      localId: r.local_id,
      entityKind: r.entity_kind,
      lastCanonicalHash: r.last_canonical_hash ?? null,
      lastSyncedAt: Number(r.last_synced_at),
      meta: JSON.parse(r.meta_json || '{}') as Record<string, unknown>,
    };
  }

  public upsertSyncState(input: {
    projectId?: string | null;
    remoteSystem: string;
    remoteId: string;
    localId: string;
    entityKind: string;
    lastCanonicalHash: string | null;
    meta?: Record<string, unknown>;
  }): SyncStateRecord {
    const now = Date.now();
    const id = `sync_${generateUlid()}`;
    const metaJson = JSON.stringify(input.meta ?? {});
    this.kernels.db.sqlExec(
      `INSERT INTO manager_sync_state (
        id, project_id, remote_system, remote_id, local_id, entity_kind,
        last_canonical_hash, last_synced_at, meta_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(remote_system, entity_kind, remote_id) DO UPDATE SET
        project_id = excluded.project_id,
        local_id = excluded.local_id,
        last_canonical_hash = excluded.last_canonical_hash,
        last_synced_at = excluded.last_synced_at,
        meta_json = excluded.meta_json`,
      [
        id,
        input.projectId ?? null,
        input.remoteSystem,
        input.remoteId,
        input.localId,
        input.entityKind,
        input.lastCanonicalHash,
        now,
        metaJson,
      ]
    );
    return this.getSyncStateByRemote(input.remoteSystem, input.entityKind, input.remoteId)!;
  }

  // ---------- Counts ----------

  public getCounts(): {
    projects: number;
    issues: number;
    cycles: number;
    modules: number;
    milestones: number;
    comments: number;
  } {
    const countOf = (table: string): number => {
      const rows = this.kernels.db.sqlQuery<{ cnt: number }>(`SELECT COUNT(1) AS cnt FROM ${table}`);
      return Number(rows[0]?.cnt ?? 0);
    };
    return {
      projects: countOf('manager_projects'),
      issues: countOf('manager_issues'),
      cycles: countOf('manager_cycles'),
      modules: countOf('manager_modules'),
      milestones: countOf('manager_milestones'),
      comments: countOf('manager_comments'),
    };
  }
}
