/**
 * UniManager Engine - Local-first Plane-compatible project hub and sync bridge (ManagerSubengine)
 *
 * Strictly zero bare `node:fs`, zero bare `fetch`, zero colored Unicode emojis.
 */
import type { EngineKernels } from '../kernels/index.js';
import { ManagerAgentBridge } from './agentBridge.js';
import { ManagerBakeService } from './bake.js';
import { ManagerGraphQueries } from './cypherQueries.js';
import { PlaneConnector } from './planeConnector.js';
import {
  ManagerProfileService,
  type LinkWorkspaceFolderInput,
  type ManagerProfileFolderMutationResult,
  type ManagerProfileGetResult,
  type ManagerProfileListResult,
  type ManagerProfileSyncResult,
  type UniManagerProjectProfile,
  type UnlinkWorkspaceFolderInput,
} from './profile.js';
import { ManagerStore } from './store.js';
import { WorkflowIssueWriter } from './workflow.js';
import { handlePlaneWebhook } from './webhookHandler.js';
import type {
  AddLinkInput,
  BulkUpdateIssuesInput,
  BulkUpdateIssuesResult,
  CreateCommentInput,
  CreateCycleInput,
  CreateIssueInput,
  CreateMilestoneInput,
  CreateModuleInput,
  CreateProjectInput,
  ListIssuesFilter,
  ManagerAgentDispatchContext,
  ManagerBakeInput,
  ManagerBakeResult,
  ManagerBlockingChainResult,
  ManagerBurndownReport,
  ManagerComment,
  ManagerCycle,
  ManagerDependencyGraphResult,
  ManagerDispatchAgentInput,
  ManagerDispatchAgentResponse,
  ManagerHealthResult,
  ManagerInfoResult,
  ManagerIssue,
  ManagerLinksGraphResult,
  ManagerMilestone,
  ManagerModule,
  ManagerModuleSummary,
  ManagerPlaneStatusResult,
  ManagerPlaneSyncConfig,
  ManagerPlaneSyncInput,
  ManagerPlaneSyncResult,
  ManagerProject,
  ManagerSemanticLink,
  ManagerSubengineOptions,
  ManagerWebhookInput,
  ManagerWebhookResult,
  RemoveLinkInput,
  UpdateCycleInput,
  UpdateIssueInput,
  UpdateMilestoneInput,
  UpdateModuleInput,
  UpdateProjectInput,
} from './types.js';

export * from './types.js';
export * from './store.js';
export * from './cypherQueries.js';
export * from './planeConnector.js';
export * from './webhookHandler.js';
export * from './agentBridge.js';
export * from './bake.js';
export * from './profile.js';

export class ManagerSubengine {
  public readonly kernels: EngineKernels;
  public readonly store: ManagerStore;
  public readonly workflow: WorkflowIssueWriter;
  public readonly queries: ManagerGraphQueries;
  public readonly planeConnector: PlaneConnector;
  public readonly agentBridge: ManagerAgentBridge;
  public readonly bakeService: ManagerBakeService;
  public readonly profileService: ManagerProfileService;
  public readonly workspaceRoot: string;
  public readonly materialsRoot: string;
  public readonly productRoot: string;

  public readonly plane: {
    configure: (config: ManagerPlaneSyncConfig) => ManagerPlaneStatusResult;
    getConfig: () => ManagerPlaneSyncConfig | null;
    status: (options?: { checkRemote?: boolean }) => Promise<ManagerPlaneStatusResult>;
    sync: (input?: ManagerPlaneSyncInput) => Promise<ManagerPlaneSyncResult>;
    handleWebhook: (input: ManagerWebhookInput) => ManagerWebhookResult;
  };

  constructor(options: ManagerSubengineOptions) {
    this.kernels = options.kernels;
    this.workspaceRoot = options.workspaceRoot ?? options.kernels.vault.vaultRoot;
    this.materialsRoot = options.materialsRoot ?? '';
    this.productRoot = options.productRoot ?? '';

    this.store = new ManagerStore(options.kernels);
    this.workflow = new WorkflowIssueWriter(this.store);
    this.queries = new ManagerGraphQueries(this.store);
    this.planeConnector = new PlaneConnector(this.store);
    this.agentBridge = new ManagerAgentBridge(this.store, this.queries, options.dispatchToAgent, {
      workspaceRoot: this.workspaceRoot,
      materialsRoot: this.materialsRoot,
      productRoot: this.productRoot,
    });
    this.bakeService = new ManagerBakeService(this.store, this.queries, options.writeProductFile);
    this.profileService = new ManagerProfileService(options.kernels, this.store);

    this.plane = {
      configure: (config: ManagerPlaneSyncConfig) => this.planeConnector.configure(config),
      getConfig: () => this.planeConnector.getConfig(),
      status: (opts?: { checkRemote?: boolean }) => this.planeConnector.status(opts),
      sync: async (input?: ManagerPlaneSyncInput) => {
        const res = await this.planeConnector.sync(input);
        if (res.ok && !input?.dryRun && res.projectId) {
          this.profileService.safeSyncProjectProfile(res.projectId);
        }
        return res;
      },
      handleWebhook: (input: ManagerWebhookInput) => {
        const cfg = this.planeConnector.getConfig();
        const res = handlePlaneWebhook(this.store, input, cfg?.webhookSecret);
        if (res.accepted && res.entityId) {
          if (res.entityKind === 'issue') {
            const issue = this.store.getIssue(res.entityId);
            if (issue) this.profileService.safeSyncProjectProfile(issue.projectId);
          } else if (res.entityKind === 'cycle') {
            const cycle = this.store.getCycle(res.entityId);
            if (cycle) this.profileService.safeSyncProjectProfile(cycle.projectId);
          } else if (res.entityKind === 'module') {
            const mod = this.store.getModule(res.entityId);
            if (mod) this.profileService.safeSyncProjectProfile(mod.projectId);
          }
        }
        return res;
      },
    };
  }

  public info(): ManagerInfoResult {
    return {
      workspaceRoot: this.workspaceRoot,
      materialsRoot: this.materialsRoot,
      productRoot: this.productRoot,
      counts: this.store.getCounts(),
    };
  }

  public async health(options: { checkRemote?: boolean } = {}): Promise<ManagerHealthResult> {
    const plane = await this.planeConnector.status(options);
    return {
      ok: true,
      counts: this.store.getCounts(),
      plane,
    };
  }

  // ---------- Projects ----------

  public createProject(input: CreateProjectInput): ManagerProject {
    const project = this.store.createProject(input);
    this.profileService.safeSyncProjectProfile(project.id);
    return project;
  }

  public getProject(idOrKeyOrAlias: string): ManagerProject | null {
    return this.store.getProject(idOrKeyOrAlias);
  }

  public listProjects(): ManagerProject[] {
    return this.store.listProjects();
  }

  public updateProject(input: UpdateProjectInput): ManagerProject {
    const project = this.store.updateProject(input);
    this.profileService.safeSyncProjectProfile(project.id);
    return project;
  }

  public deleteProject(idOrKey: string): { id: string; deleted: boolean } {
    const existing = this.store.getProject(idOrKey);
    const res = this.store.deleteProject(idOrKey);
    if (res.deleted && existing) {
      this.profileService.safeDeleteProfileFile(existing.key);
    }
    return res;
  }

  // ---------- Issues ----------

  public createIssue(input: CreateIssueInput): ManagerIssue {
    const issue = this.store.createIssue(input);
    this.profileService.safeSyncProjectProfile(issue.projectId);
    return issue;
  }

  public getIssue(idOrIdentifierOrAlias: string): ManagerIssue | null {
    return this.store.getIssue(idOrIdentifierOrAlias);
  }

  public listIssues(filter?: ListIssuesFilter): ManagerIssue[] {
    return this.store.listIssues(filter);
  }

  public updateIssue(input: UpdateIssueInput): ManagerIssue {
    const issue = this.store.updateIssue(input);
    this.profileService.safeSyncProjectProfile(issue.projectId);
    return issue;
  }

  public bulkUpdateIssues(input: BulkUpdateIssuesInput): BulkUpdateIssuesResult {
    const res = this.store.bulkUpdateIssues(input);
    const projectIds = new Set<string>(res.issues.map((i) => i.projectId));
    for (const pid of projectIds) {
      this.profileService.safeSyncProjectProfile(pid);
    }
    return res;
  }

  public deleteIssue(idOrIdentifier: string): { id: string; deleted: boolean } {
    const existing = this.store.getIssue(idOrIdentifier);
    const res = this.store.deleteIssue(idOrIdentifier);
    if (res.deleted && existing) {
      this.profileService.safeSyncProjectProfile(existing.projectId);
    }
    return res;
  }

  // ---------- Comments ----------

  public addComment(input: CreateCommentInput): ManagerComment {
    return this.store.addComment(input);
  }

  public listComments(issueIdOrIdentifier: string): ManagerComment[] {
    return this.store.listComments(issueIdOrIdentifier);
  }

  public deleteComment(commentId: string): { id: string; deleted: boolean } {
    return this.store.deleteComment(commentId);
  }

  // ---------- Cycles ----------

  public createCycle(input: CreateCycleInput): ManagerCycle {
    const cycle = this.store.createCycle(input);
    this.profileService.safeSyncProjectProfile(cycle.projectId);
    return cycle;
  }

  public getCycle(idOrAlias: string): ManagerCycle | null {
    return this.store.getCycle(idOrAlias);
  }

  public listCycles(projectIdOrKey?: string): ManagerCycle[] {
    return this.store.listCycles(projectIdOrKey);
  }

  public updateCycle(input: UpdateCycleInput): ManagerCycle {
    const cycle = this.store.updateCycle(input);
    this.profileService.safeSyncProjectProfile(cycle.projectId);
    return cycle;
  }

  public deleteCycle(id: string): { id: string; deleted: boolean } {
    const existing = this.store.getCycle(id);
    const res = this.store.deleteCycle(id);
    if (res.deleted && existing) {
      this.profileService.safeSyncProjectProfile(existing.projectId);
    }
    return res;
  }

  public getCycleBurndown(cycleIdOrAlias: string): ManagerBurndownReport {
    return this.store.getCycleBurndown(cycleIdOrAlias);
  }

  // ---------- Modules ----------

  public createModule(input: CreateModuleInput): ManagerModule {
    const mod = this.store.createModule(input);
    this.profileService.safeSyncProjectProfile(mod.projectId);
    return mod;
  }

  public getModule(idOrAlias: string): ManagerModule | null {
    return this.store.getModule(idOrAlias);
  }

  public listModules(projectIdOrKey?: string): ManagerModule[] {
    return this.store.listModules(projectIdOrKey);
  }

  public updateModule(input: UpdateModuleInput): ManagerModule {
    const mod = this.store.updateModule(input);
    this.profileService.safeSyncProjectProfile(mod.projectId);
    return mod;
  }

  public deleteModule(id: string): { id: string; deleted: boolean } {
    const existing = this.store.getModule(id);
    const res = this.store.deleteModule(id);
    if (res.deleted && existing) {
      this.profileService.safeSyncProjectProfile(existing.projectId);
    }
    return res;
  }

  public getModuleSummary(moduleIdOrAlias: string): ManagerModuleSummary {
    return this.store.getModuleSummary(moduleIdOrAlias);
  }

  // ---------- Milestones ----------

  public createMilestone(input: CreateMilestoneInput): ManagerMilestone {
    const ms = this.store.createMilestone(input);
    this.profileService.safeSyncProjectProfile(ms.projectId);
    return ms;
  }

  public getMilestone(idOrAlias: string): ManagerMilestone | null {
    return this.store.getMilestone(idOrAlias);
  }

  public listMilestones(projectIdOrKey?: string): ManagerMilestone[] {
    return this.store.listMilestones(projectIdOrKey);
  }

  public updateMilestone(input: UpdateMilestoneInput): ManagerMilestone {
    const ms = this.store.updateMilestone(input);
    this.profileService.safeSyncProjectProfile(ms.projectId);
    return ms;
  }

  public deleteMilestone(id: string): { id: string; deleted: boolean } {
    const existing = this.store.getMilestone(id);
    const res = this.store.deleteMilestone(id);
    if (res.deleted && existing) {
      this.profileService.safeSyncProjectProfile(existing.projectId);
    }
    return res;
  }

  // ---------- Project Profiles (.umpp) & Workspace Folder References ----------

  public syncProjectProfile(projectIdOrKey: string): UniManagerProjectProfile {
    return this.profileService.syncProjectProfile(projectIdOrKey);
  }

  public syncProfiles(projectIdOrKey?: string): ManagerProfileSyncResult {
    return this.profileService.syncProfiles(projectIdOrKey);
  }

  public listProfiles(): ManagerProfileListResult {
    return this.profileService.listProfiles();
  }

  public getProfile(projectIdOrKey: string): ManagerProfileGetResult {
    return this.profileService.getProfile(projectIdOrKey);
  }

  public linkWorkspaceFolder(
    input: LinkWorkspaceFolderInput
  ): ManagerProfileFolderMutationResult {
    return this.profileService.linkWorkspaceFolder(input);
  }

  public unlinkWorkspaceFolder(
    input: UnlinkWorkspaceFolderInput
  ): ManagerProfileFolderMutationResult {
    return this.profileService.unlinkWorkspaceFolder(input);
  }

  // ---------- Semantic Links & Graph Queries ----------

  public addLink(input: AddLinkInput): ManagerSemanticLink {
    return this.store.addLink(input);
  }

  public removeLink(input: RemoveLinkInput): { deletedCount: number } {
    return this.store.removeLink(input);
  }

  public getLinksGraph(idOrPtr: string): ManagerLinksGraphResult {
    return this.queries.getIssueLinksGraph(idOrPtr);
  }

  public getBlockingChain(
    issueIdOrPtr: string,
    options?: { maxDepth?: number }
  ): ManagerBlockingChainResult {
    return this.queries.getBlockingChain(issueIdOrPtr, options);
  }

  public getProjectDependencyGraph(projectIdOrKey: string): ManagerDependencyGraphResult {
    return this.queries.getProjectDependencyGraph(projectIdOrKey);
  }

  // ---------- Agent Dispatch ----------

  public assembleAgentContext(issueIdOrIdentifier: string): ManagerAgentDispatchContext {
    return this.agentBridge.assembleContext(issueIdOrIdentifier);
  }

  public async dispatchAgent(
    input: ManagerDispatchAgentInput
  ): Promise<ManagerDispatchAgentResponse> {
    const res = await this.agentBridge.dispatchAgent(input);
    this.profileService.safeSyncProjectProfile(res.issue.projectId);
    return res;
  }

  // ---------- Product Bake ----------

  public bake(input: ManagerBakeInput): ManagerBakeResult {
    return this.bakeService.bake(input);
  }
}
