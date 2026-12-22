/**
 * UniManager Engine - Plane-compatible local-first project management domain types
 *
 * Strictly zero bare `node:fs`, zero bare `fetch`, zero colored Unicode emojis.
 */
import type { EngineKernels, PointerNode } from '../kernels/index.js';

export const MANAGER_PROJECT_KIND = 'manager.project' as const;
export const MANAGER_ISSUE_KIND = 'manager.issue' as const;
export const MANAGER_CYCLE_KIND = 'manager.cycle' as const;
export const MANAGER_MODULE_KIND = 'manager.module' as const;
export const MANAGER_MILESTONE_KIND = 'manager.milestone' as const;

export const MANAGER_IMPLEMENTS_REL = 'IMPLEMENTS' as const;
export const MANAGER_BLOCKS_REL = 'BLOCKS' as const;
export const MANAGER_DERIVED_FROM_REL = 'DERIVED_FROM' as const;
export const MANAGER_EXECUTED_BY_REL = 'EXECUTED_BY' as const;

export const MANAGER_SEMANTIC_REL_TYPES = [
  MANAGER_IMPLEMENTS_REL,
  MANAGER_BLOCKS_REL,
  MANAGER_DERIVED_FROM_REL,
  MANAGER_EXECUTED_BY_REL,
] as const;

export type ManagerSemanticRelType = (typeof MANAGER_SEMANTIC_REL_TYPES)[number];

export const MANAGER_STATE_GROUPS = [
  'backlog',
  'unstarted',
  'started',
  'completed',
  'cancelled',
] as const;

export type ManagerStateGroup = (typeof MANAGER_STATE_GROUPS)[number];

export const MANAGER_PRIORITIES = ['urgent', 'high', 'medium', 'low', 'none'] as const;

export type ManagerPriority = (typeof MANAGER_PRIORITIES)[number];

export const MANAGER_ISSUE_TYPES = ['epic', 'story', 'task', 'bug'] as const;

export type ManagerIssueType = (typeof MANAGER_ISSUE_TYPES)[number];

export type ManagerCycleStatus = 'upcoming' | 'active' | 'completed';

export type ManagerModuleStatus =
  | 'backlog'
  | 'planned'
  | 'in-progress'
  | 'paused'
  | 'completed'
  | 'cancelled';

export type ManagerMilestoneStatus = 'planned' | 'in-progress' | 'completed' | 'missed';

export type ManagerSyncMode = 'local' | 'pull' | 'push' | 'bidi';

export interface ManagerWorkflowState {
  id: string;
  name: string;
  group: ManagerStateGroup;
  color?: string;
  sequence: number;
  default?: boolean;
}

export interface ManagerProject {
  id: string;
  key: string;
  name: string;
  description: string;
  issueSeqCounter: number;
  workflowStates: ManagerWorkflowState[];
  labels: string[];
  planeWorkspaceSlug?: string | null;
  planeProjectId?: string | null;
  syncMode: ManagerSyncMode;
  pointerId: string;
  canonicalHash: string;
  createdAt: number;
  updatedAt: number;
}

export interface ManagerIssue {
  id: string;
  projectId: string;
  projectKey: string;
  sequenceId: number;
  identifier: string;
  title: string;
  descriptionMd: string;
  stateGroup: ManagerStateGroup;
  stateName: string;
  priority: ManagerPriority;
  issueType: ManagerIssueType;
  labels: string[];
  assigneeRefs: string[];
  estimatePoints: number | null;
  startDate: string | null;
  dueDate: string | null;
  parentIssueId: string | null;
  cycleId: string | null;
  moduleId: string | null;
  milestoneId: string | null;
  sortOrder: number;
  planeIssueId: string | null;
  pointerId: string;
  canonicalHash: string;
  completedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface ManagerComment {
  id: string;
  issueId: string;
  authorRef: string;
  bodyMd: string;
  planeCommentId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ManagerCycle {
  id: string;
  projectId: string;
  projectKey: string;
  name: string;
  description: string;
  goal: string;
  startDate: string;
  endDate: string;
  status: ManagerCycleStatus;
  planeCycleId: string | null;
  pointerId: string;
  canonicalHash: string;
  createdAt: number;
  updatedAt: number;
}

export interface ManagerModule {
  id: string;
  projectId: string;
  projectKey: string;
  name: string;
  description: string;
  leadRef: string | null;
  status: ManagerModuleStatus;
  startDate: string | null;
  targetDate: string | null;
  planeModuleId: string | null;
  pointerId: string;
  canonicalHash: string;
  createdAt: number;
  updatedAt: number;
}

export interface ManagerMilestone {
  id: string;
  projectId: string;
  projectKey: string;
  name: string;
  description: string;
  targetDate: string | null;
  gateCriteria: string;
  status: ManagerMilestoneStatus;
  planeMilestoneId: string | null;
  pointerId: string;
  canonicalHash: string;
  createdAt: number;
  updatedAt: number;
}

export interface ManagerSemanticLink {
  id: string;
  srcPointerId: string;
  dstPointerId: string;
  relType: string;
  props: Record<string, unknown>;
  createdAt: number;
}

export interface ManagerBurndownPoint {
  date: string;
  idealRemainingPoints: number;
  actualRemainingPoints: number;
  completedPoints: number;
  completedCount: number;
}

export interface ManagerBurndownReport {
  cycle: ManagerCycle;
  totalPoints: number;
  completedPoints: number;
  remainingPoints: number;
  totalCount: number;
  completedCount: number;
  series: ManagerBurndownPoint[];
}

export interface ManagerModuleSummary {
  module: ManagerModule;
  totalCount: number;
  completedCount: number;
  startedCount: number;
  unstartedCount: number;
  backlogCount: number;
  cancelledCount: number;
  totalPoints: number;
  completedPoints: number;
  completionPercent: number;
  countsByStateGroup: Record<ManagerStateGroup, number>;
  blockedCount: number;
}

export interface ManagerPlaneSyncConfig {
  baseUrl: string;
  workspaceSlug: string;
  /** @deprecated Outbound credentials are configured in UniFlowEngine. */
  apiToken?: string;
  webhookSecret?: string;
  defaultProjectId?: string;
}

export interface ManagerPlaneSyncInput {
  projectId?: string;
  projectKey?: string;
  direction?: 'pull' | 'push' | 'bidi';
  dryRun?: boolean;
}

export interface ManagerPlaneConflict {
  identifier: string;
  reason: string;
}

export interface ManagerPlaneSyncResult {
  ok: boolean;
  configured: boolean;
  offline?: boolean;
  direction: 'pull' | 'push' | 'bidi';
  projectId?: string;
  pulledCount: number;
  pushedCount: number;
  skippedCount: number;
  conflicts: ManagerPlaneConflict[];
  errors: string[];
  syncedAt: number;
}

export interface ManagerPlaneStatusResult {
  configured: boolean;
  baseUrl?: string;
  workspaceSlug?: string;
  hasToken: boolean;
  hasWebhookSecret: boolean;
  online?: boolean;
  lastSyncAt: number | null;
  error?: string;
}

export interface ManagerWebhookInput {
  event: string;
  payload: Record<string, unknown>;
  signature?: string;
  rawBody?: string;
  secret?: string;
}

export interface ManagerWebhookResult {
  ok: boolean;
  accepted: boolean;
  verified: boolean;
  event: string;
  action?: string;
  entityKind?: 'issue' | 'cycle' | 'module' | 'ignored';
  entityId?: string;
  identifier?: string;
  deduplicated?: boolean;
  message?: string;
}

export type ManagerBakeKind = 'report' | 'burndown' | 'release-notes';

export interface ProductFileWriteResult {
  outRelPath: string;
  absPath: string;
  contentHash: string;
}

export type ProductFileWriter = (relPath: string, content: string) => ProductFileWriteResult;

export interface ManagerBakeInput {
  projectIdOrKey: string;
  kind: ManagerBakeKind;
  cycleId?: string;
  moduleId?: string;
  milestoneId?: string;
  title?: string;
  outDir?: string;
}

export interface ManagerBakeOutputFile {
  outRelPath: string;
  absPath: string;
  contentHash: string;
  format: 'markdown' | 'html' | 'json';
}

export interface ManagerBakeResult {
  kind: ManagerBakeKind;
  projectKey: string;
  projectName: string;
  files: ManagerBakeOutputFile[];
  strippedPointerCount: number;
  bakedAt: number;
}

export interface ManagerAgentDispatchContext {
  issue: ManagerIssue;
  project: ManagerProject;
  comments: ManagerComment[];
  linkedMaterials: PointerNode[];
  linkedSpecs: PointerNode[];
  blockingIssues: PointerNode[];
  blockedByIssues: PointerNode[];
  derivedFromNodes: PointerNode[];
  implementsNodes: PointerNode[];
  workspaceRoot?: string;
  materialsRoot?: string;
  productRoot?: string;
}

export interface ManagerAgentDispatchResult {
  accepted: boolean;
  sessionSlotId?: string;
  outcome?: 'started' | 'in_review' | 'completed' | 'blocked' | 'failed';
  summary?: string;
  artifactPointerIds?: string[];
  error?: string;
}

export type ManagerAgentDispatchFn = (
  context: ManagerAgentDispatchContext,
  input?: { agentRef?: string; instructions?: string }
) => Promise<ManagerAgentDispatchResult> | ManagerAgentDispatchResult;

export interface ManagerDispatchAgentInput {
  issueIdOrIdentifier: string;
  agentRef?: string;
  instructions?: string;
  dispatchFn?: ManagerAgentDispatchFn;
}

export interface ManagerDispatchAgentResponse {
  ok: boolean;
  dispatched: boolean;
  issue: ManagerIssue;
  sessionSlotId?: string;
  outcome?: 'started' | 'in_review' | 'completed' | 'blocked' | 'failed';
  summary?: string;
  comment?: ManagerComment;
  error?: string;
}

// ---------- Store CRUD Input/Output Types ----------

export interface CreateProjectInput {
  key: string;
  name: string;
  description?: string;
  workflowStates?: ManagerWorkflowState[];
  labels?: string[];
  planeWorkspaceSlug?: string | null;
  planeProjectId?: string | null;
  syncMode?: ManagerSyncMode;
}

export interface UpdateProjectInput {
  idOrKey: string;
  name?: string;
  description?: string;
  workflowStates?: ManagerWorkflowState[];
  labels?: string[];
  planeWorkspaceSlug?: string | null;
  planeProjectId?: string | null;
  syncMode?: ManagerSyncMode;
}

export interface CreateIssueInput {
  projectIdOrKey: string;
  /** When supplied, projectIdOrKey must be the exact internal ID of the project with this key. */
  expectedProjectKey?: string;
  title: string;
  descriptionMd?: string;
  stateGroup?: ManagerStateGroup;
  stateName?: string;
  priority?: ManagerPriority;
  issueType?: ManagerIssueType;
  labels?: string[];
  assigneeRefs?: string[];
  estimatePoints?: number | null;
  startDate?: string | null;
  dueDate?: string | null;
  parentIssueId?: string | null;
  cycleId?: string | null;
  moduleId?: string | null;
  milestoneId?: string | null;
  sortOrder?: number;
  planeIssueId?: string | null;
  completedAt?: number | null;
}

export interface UpdateIssueInput {
  idOrIdentifier: string;
  title?: string;
  descriptionMd?: string;
  stateGroup?: ManagerStateGroup;
  stateName?: string;
  priority?: ManagerPriority;
  issueType?: ManagerIssueType;
  labels?: string[];
  assigneeRefs?: string[];
  estimatePoints?: number | null;
  startDate?: string | null;
  dueDate?: string | null;
  parentIssueId?: string | null;
  cycleId?: string | null;
  moduleId?: string | null;
  milestoneId?: string | null;
  sortOrder?: number;
  planeIssueId?: string | null;
  completedAt?: number | null;
}

export interface ListIssuesFilter {
  projectId?: string;
  projectKey?: string;
  stateGroup?: ManagerStateGroup;
  stateName?: string;
  priority?: ManagerPriority;
  issueType?: ManagerIssueType;
  assigneeRef?: string;
  cycleId?: string;
  moduleId?: string;
  milestoneId?: string;
  parentIssueId?: string | null;
  label?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface BulkUpdateIssuesPatch {
  stateGroup?: ManagerStateGroup;
  stateName?: string;
  priority?: ManagerPriority;
  issueType?: ManagerIssueType;
  assigneeRefs?: string[];
  addLabels?: string[];
  removeLabels?: string[];
  cycleId?: string | null;
  moduleId?: string | null;
  milestoneId?: string | null;
}

export interface BulkUpdateIssuesInput {
  issueIdsOrIdentifiers: string[];
  patch: BulkUpdateIssuesPatch;
}

export interface BulkUpdateIssuesResult {
  updatedCount: number;
  issues: ManagerIssue[];
}

export interface CreateCommentInput {
  issueIdOrIdentifier: string;
  authorRef: string;
  bodyMd: string;
  planeCommentId?: string | null;
}

export interface CreateCycleInput {
  projectIdOrKey: string;
  name: string;
  description?: string;
  goal?: string;
  startDate: string;
  endDate: string;
  status?: ManagerCycleStatus;
  planeCycleId?: string | null;
}

export interface UpdateCycleInput {
  id: string;
  name?: string;
  description?: string;
  goal?: string;
  startDate?: string;
  endDate?: string;
  status?: ManagerCycleStatus;
  planeCycleId?: string | null;
}

export interface CreateModuleInput {
  projectIdOrKey: string;
  name: string;
  description?: string;
  leadRef?: string | null;
  status?: ManagerModuleStatus;
  startDate?: string | null;
  targetDate?: string | null;
  planeModuleId?: string | null;
}

export interface UpdateModuleInput {
  id: string;
  name?: string;
  description?: string;
  leadRef?: string | null;
  status?: ManagerModuleStatus;
  startDate?: string | null;
  targetDate?: string | null;
  planeModuleId?: string | null;
}

export interface CreateMilestoneInput {
  projectIdOrKey: string;
  name: string;
  description?: string;
  targetDate?: string | null;
  gateCriteria?: string;
  status?: ManagerMilestoneStatus;
  planeMilestoneId?: string | null;
}

export interface UpdateMilestoneInput {
  id: string;
  name?: string;
  description?: string;
  targetDate?: string | null;
  gateCriteria?: string;
  status?: ManagerMilestoneStatus;
  planeMilestoneId?: string | null;
}

export interface AddLinkInput {
  srcIdOrAlias: string;
  dstIdOrAlias: string;
  relType: ManagerSemanticRelType | string;
  props?: Record<string, unknown>;
}

export interface RemoveLinkInput {
  linkId?: string;
  srcIdOrAlias?: string;
  dstIdOrAlias?: string;
  relType?: string;
}

export interface ManagerLinksGraphEdge {
  id: string;
  srcId: string;
  dstId: string;
  relType: string;
  props: Record<string, unknown>;
  createdAt: number;
}

export interface ManagerLinksGraphResult {
  root: PointerNode;
  nodes: PointerNode[];
  edges: ManagerLinksGraphEdge[];
  outgoing: ManagerLinksGraphEdge[];
  incoming: ManagerLinksGraphEdge[];
}

export interface ManagerBlockingPath {
  nodeIds: string[];
  identifiers: string[];
  depth: number;
}

export interface ManagerBlockingChainResult {
  target: PointerNode;
  upstreamBlockers: PointerNode[];
  downstreamBlocked: PointerNode[];
  upstreamPaths: ManagerBlockingPath[];
  downstreamPaths: ManagerBlockingPath[];
  edges: ManagerLinksGraphEdge[];
  hasCycle: boolean;
  cycleNodeIds: string[];
}

export interface ManagerDependencyGraphResult {
  project: ManagerProject;
  nodes: PointerNode[];
  edges: ManagerLinksGraphEdge[];
  rootBlockers: PointerNode[];
  hasCycle: boolean;
  cycleNodeIds: string[];
}

export interface ManagerInfoResult {
  workspaceRoot: string;
  materialsRoot: string;
  productRoot: string;
  counts: {
    projects: number;
    issues: number;
    cycles: number;
    modules: number;
    milestones: number;
    comments: number;
  };
}

export interface ManagerHealthResult {
  ok: boolean;
  counts: ManagerInfoResult['counts'];
  plane: ManagerPlaneStatusResult;
}

export interface ManagerSubengineOptions {
  kernels: EngineKernels;
  writeProductFile?: ProductFileWriter;
  dispatchToAgent?: ManagerAgentDispatchFn;
  workspaceRoot?: string;
  materialsRoot?: string;
  productRoot?: string;
}
