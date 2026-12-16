/**
 * UniManager Plane Connector - Plane REST API sync adapter strictly over WebKernel
 *
 * Strictly zero bare `node:fs`, zero bare `fetch`, zero colored Unicode emojis.
 */
import { WebKernelError } from '../kernels/index.js';
import {
  assertValidPriority,
  computeIssueCanonicalHash,
  inferStateGroupFromName,
  type ManagerStore,
} from './store.js';
import type {
  ManagerIssue,
  ManagerPlaneConflict,
  ManagerPlaneStatusResult,
  ManagerPlaneSyncConfig,
  ManagerPlaneSyncInput,
  ManagerPlaneSyncResult,
  ManagerPriority,
  ManagerProject,
  ManagerStateGroup,
} from './types.js';

export const MANAGER_PLANE_CONFIG_META_KEY = 'manager.plane.config';
export const MANAGER_PLANE_LAST_SYNC_META_KEY = 'manager.plane.lastSyncAt';

interface PlaneRemoteIssue {
  id: string;
  sequence_id?: number;
  name?: string;
  title?: string;
  description_stripped?: string;
  description?: string;
  description_html?: string;
  priority?: string;
  state?: string | { id?: string; name?: string; group?: string };
  state_detail?: { id?: string; name?: string; group?: string };
  labels?: Array<string | { id?: string; name?: string }>;
  labels_detail?: Array<{ id?: string; name?: string }>;
  assignees?: Array<string | { id?: string; email?: string; display_name?: string }>;
  estimate_point?: number | null;
  estimate_points?: number | null;
  start_date?: string | null;
  target_date?: string | null;
  due_date?: string | null;
  sort_order?: number;
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function extractRemoteIssuesArray(data: unknown): PlaneRemoteIssue[] {
  if (Array.isArray(data)) return data as PlaneRemoteIssue[];
  if (data && typeof data === 'object') {
    const rec = data as Record<string, unknown>;
    if (Array.isArray(rec.results)) return rec.results as PlaneRemoteIssue[];
    if (Array.isArray(rec.issues)) return rec.issues as PlaneRemoteIssue[];
    if (Array.isArray(rec.data)) return rec.data as PlaneRemoteIssue[];
  }
  return [];
}

function mapRemotePriority(raw?: string): ManagerPriority {
  if (!raw) return 'none';
  const clean = raw.trim().toLowerCase();
  if (['urgent', 'high', 'medium', 'low', 'none'].includes(clean)) {
    return assertValidPriority(clean);
  }
  return 'none';
}

function mapRemoteState(remote: PlaneRemoteIssue): {
  stateGroup: ManagerStateGroup;
  stateName: string;
} {
  const detail =
    remote.state_detail ??
    (remote.state && typeof remote.state === 'object' ? remote.state : undefined);
  const rawName = detail?.name?.trim() || (typeof remote.state === 'string' ? remote.state.trim() : '');
  const rawGroup = detail?.group?.trim().toLowerCase();
  if (
    rawGroup === 'backlog' ||
    rawGroup === 'unstarted' ||
    rawGroup === 'started' ||
    rawGroup === 'completed' ||
    rawGroup === 'cancelled'
  ) {
    return {
      stateGroup: rawGroup,
      stateName: rawName || rawGroup,
    };
  }
  if (rawName) {
    return {
      stateGroup: inferStateGroupFromName(rawName),
      stateName: rawName,
    };
  }
  return { stateGroup: 'backlog', stateName: 'Backlog' };
}

function mapRemoteLabels(remote: PlaneRemoteIssue): string[] {
  const src = remote.labels_detail ?? remote.labels ?? [];
  const out: string[] = [];
  for (const item of src) {
    if (typeof item === 'string' && item.trim()) out.push(item.trim());
    else if (item && typeof item === 'object' && typeof item.name === 'string' && item.name.trim()) {
      out.push(item.name.trim());
    }
  }
  return out;
}

function mapRemoteAssignees(remote: PlaneRemoteIssue): string[] {
  const src = remote.assignees ?? [];
  const out: string[] = [];
  for (const item of src) {
    if (typeof item === 'string' && item.trim()) {
      out.push(item.includes(':') ? item.trim() : `human:${item.trim()}`);
    } else if (item && typeof item === 'object') {
      const ref = item.email || item.display_name || item.id;
      if (typeof ref === 'string' && ref.trim()) {
        out.push(ref.includes(':') ? ref.trim() : `human:${ref.trim()}`);
      }
    }
  }
  return out;
}

export class PlaneConnector {
  constructor(private readonly store: ManagerStore) {}

  public configure(config: ManagerPlaneSyncConfig): ManagerPlaneStatusResult {
    if (!config.baseUrl?.trim()) {
      throw new Error('Plane config requires non-empty baseUrl');
    }
    if (!config.workspaceSlug?.trim()) {
      throw new Error('Plane config requires non-empty workspaceSlug');
    }
    if (!config.apiToken?.trim()) {
      throw new Error('Plane config requires non-empty apiToken');
    }
    const normalized: ManagerPlaneSyncConfig = {
      baseUrl: normalizeBaseUrl(config.baseUrl),
      workspaceSlug: config.workspaceSlug.trim(),
      apiToken: config.apiToken.trim(),
      ...(config.webhookSecret?.trim() ? { webhookSecret: config.webhookSecret.trim() } : {}),
      ...(config.defaultProjectId?.trim() ? { defaultProjectId: config.defaultProjectId.trim() } : {}),
    };
    this.store.kernels.db.setMeta(MANAGER_PLANE_CONFIG_META_KEY, normalized);
    return this.getLocalStatus();
  }

  public getConfig(): ManagerPlaneSyncConfig | null {
    const cfg = this.store.kernels.db.getMeta<ManagerPlaneSyncConfig>(MANAGER_PLANE_CONFIG_META_KEY);
    if (!cfg || !cfg.baseUrl || !cfg.workspaceSlug || !cfg.apiToken) return null;
    return cfg;
  }

  private getLocalStatus(): ManagerPlaneStatusResult {
    const cfg = this.getConfig();
    const lastSyncAt =
      this.store.kernels.db.getMeta<number>(MANAGER_PLANE_LAST_SYNC_META_KEY) ?? null;
    if (!cfg) {
      return {
        configured: false,
        hasToken: false,
        hasWebhookSecret: false,
        lastSyncAt,
      };
    }
    return {
      configured: true,
      baseUrl: cfg.baseUrl,
      workspaceSlug: cfg.workspaceSlug,
      hasToken: Boolean(cfg.apiToken),
      hasWebhookSecret: Boolean(cfg.webhookSecret),
      lastSyncAt,
    };
  }

  public async status(options: { checkRemote?: boolean } = {}): Promise<ManagerPlaneStatusResult> {
    const base = this.getLocalStatus();
    if (!base.configured || !options.checkRemote) {
      return base;
    }
    const cfg = this.getConfig()!;
    const url = `${cfg.baseUrl}/api/v1/workspaces/${encodeURIComponent(cfg.workspaceSlug)}/projects/`;
    try {
      const res = await this.store.kernels.web.fetchRaw(url, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          'x-api-key': cfg.apiToken,
        },
        cacheTtlMs: false,
      });
      if (!res.ok) {
        return {
          ...base,
          online: false,
          error: `HTTP ${res.status}: ${res.bodyText.slice(0, 160)}`,
        };
      }
      return {
        ...base,
        online: true,
      };
    } catch (err) {
      return {
        ...base,
        online: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private resolveTargetProject(input: ManagerPlaneSyncInput): ManagerProject | null {
    if (input.projectId) return this.store.getProject(input.projectId);
    if (input.projectKey) return this.store.getProject(input.projectKey);
    const cfg = this.getConfig();
    if (cfg?.defaultProjectId) {
      const p = this.store.getProject(cfg.defaultProjectId);
      if (p) return p;
    }
    const projects = this.store.listProjects();
    return projects.find((p) => Boolean(p.planeProjectId)) ?? projects[0] ?? null;
  }

  public async sync(input: ManagerPlaneSyncInput = {}): Promise<ManagerPlaneSyncResult> {
    const direction = input.direction ?? 'bidi';
    const syncedAt = Date.now();
    const cfg = this.getConfig();

    if (!cfg) {
      return {
        ok: false,
        configured: false,
        offline: false,
        direction,
        pulledCount: 0,
        pushedCount: 0,
        skippedCount: 0,
        conflicts: [],
        errors: ['Plane sync is not configured'],
        syncedAt,
      };
    }

    const project = this.resolveTargetProject(input);
    if (!project) {
      return {
        ok: false,
        configured: true,
        offline: false,
        direction,
        pulledCount: 0,
        pushedCount: 0,
        skippedCount: 0,
        conflicts: [],
        errors: ['Target project not found'],
        syncedAt,
      };
    }

    const remoteProjectId = project.planeProjectId || cfg.defaultProjectId;
    if (!remoteProjectId) {
      return {
        ok: false,
        configured: true,
        offline: false,
        direction,
        projectId: project.id,
        pulledCount: 0,
        pushedCount: 0,
        skippedCount: 0,
        conflicts: [],
        errors: [`Project ${project.key} has no planeProjectId configured`],
        syncedAt,
      };
    }

    const wsSlug = project.planeWorkspaceSlug || cfg.workspaceSlug;
    const baseIssuesUrl = `${cfg.baseUrl}/api/v1/workspaces/${encodeURIComponent(wsSlug)}/projects/${encodeURIComponent(remoteProjectId)}/issues/`;
    const headers: Record<string, string> = {
      accept: 'application/json',
      'content-type': 'application/json',
      'x-api-key': cfg.apiToken,
    };

    let pulledCount = 0;
    let pushedCount = 0;
    let skippedCount = 0;
    const conflicts: ManagerPlaneConflict[] = [];
    const errors: string[] = [];

    try {
      if (direction === 'pull' || direction === 'bidi') {
        const res = await this.store.kernels.web.fetchRaw(baseIssuesUrl, {
          method: 'GET',
          headers,
          cacheTtlMs: false,
        });
        if (!res.ok) {
          throw new WebKernelError(
            'HTTP_ERROR',
            `Plane GET issues failed with HTTP ${res.status}: ${res.bodyText.slice(0, 200)}`,
            { status: res.status, url: baseIssuesUrl }
          );
        }
        const parsed = res.bodyText ? (JSON.parse(res.bodyText) as unknown) : [];
        const remoteIssues = extractRemoteIssuesArray(parsed);

        for (const r of remoteIssues) {
          if (!r || typeof r.id !== 'string') continue;
          const title = (r.name ?? r.title ?? '').trim() || `Plane Issue ${r.id}`;
          const descriptionMd = (r.description_stripped ?? r.description ?? '').trim();
          const { stateGroup, stateName } = mapRemoteState(r);
          const priority = mapRemotePriority(r.priority);
          const labels = mapRemoteLabels(r);
          const assigneeRefs = mapRemoteAssignees(r);
          const estimatePoints =
            typeof r.estimate_point === 'number'
              ? r.estimate_point
              : typeof r.estimate_points === 'number'
                ? r.estimate_points
                : null;
          const startDate = r.start_date ?? null;
          const dueDate = r.target_date ?? r.due_date ?? null;

          const syncState = this.store.getSyncStateByRemote('plane', 'issue', r.id);
          const existing =
            this.store.getIssue(r.id) ??
            (syncState ? this.store.getIssue(syncState.localId) : null) ??
            (typeof r.sequence_id === 'number'
              ? this.store.getIssue(`${project.key}-${r.sequence_id}`)
              : null);

          if (!existing) {
            if (input.dryRun) {
              pulledCount += 1;
              continue;
            }
            const created = this.store.createIssue({
              projectIdOrKey: project.id,
              title,
              descriptionMd,
              stateGroup,
              stateName,
              priority,
              labels,
              assigneeRefs,
              estimatePoints,
              startDate,
              dueDate,
              sortOrder: r.sort_order,
              planeIssueId: r.id,
            });
            this.store.upsertSyncState({
              projectId: project.id,
              remoteSystem: 'plane',
              remoteId: r.id,
              localId: created.id,
              entityKind: 'issue',
              lastCanonicalHash: created.canonicalHash,
            });
            pulledCount += 1;
            continue;
          }

          const remoteCanon = computeIssueCanonicalHash({
            projectKey: project.key,
            identifier: existing.identifier,
            title,
            descriptionMd,
            stateGroup,
            stateName,
            priority,
            labels,
            assigneeRefs,
            estimatePoints,
            startDate,
            dueDate,
            parentIssueId: existing.parentIssueId,
            cycleId: existing.cycleId,
            moduleId: existing.moduleId,
            milestoneId: existing.milestoneId,
          });

          if (remoteCanon === existing.canonicalHash) {
            this.store.upsertSyncState({
              projectId: project.id,
              remoteSystem: 'plane',
              remoteId: r.id,
              localId: existing.id,
              entityKind: 'issue',
              lastCanonicalHash: existing.canonicalHash,
            });
            skippedCount += 1;
            continue;
          }

          if (
            direction === 'bidi' &&
            syncState?.lastCanonicalHash &&
            existing.canonicalHash !== syncState.lastCanonicalHash &&
            remoteCanon !== syncState.lastCanonicalHash
          ) {
            conflicts.push({
              identifier: existing.identifier,
              reason: 'Both local and remote Plane issues modified since last sync',
            });
            continue;
          }

          if (!input.dryRun) {
            const updated = this.store.updateIssue({
              idOrIdentifier: existing.id,
              title,
              descriptionMd,
              stateGroup,
              stateName,
              priority,
              labels,
              assigneeRefs,
              estimatePoints,
              startDate,
              dueDate,
              planeIssueId: r.id,
            });
            this.store.upsertSyncState({
              projectId: project.id,
              remoteSystem: 'plane',
              remoteId: r.id,
              localId: updated.id,
              entityKind: 'issue',
              lastCanonicalHash: updated.canonicalHash,
            });
          }
          pulledCount += 1;
        }
      }

      if (direction === 'push' || direction === 'bidi') {
        const localIssues = this.store.listIssues({ projectId: project.id, limit: 10000 });
        for (const iss of localIssues) {
          if (conflicts.some((c) => c.identifier === iss.identifier)) {
            continue;
          }
          const syncState = this.store.getSyncStateByLocal(iss.id, 'plane');
          if (
            iss.planeIssueId &&
            syncState?.lastCanonicalHash &&
            syncState.lastCanonicalHash === iss.canonicalHash
          ) {
            skippedCount += 1;
            continue;
          }

          if (input.dryRun) {
            pushedCount += 1;
            continue;
          }

          const payload = {
            name: iss.title,
            description_stripped: iss.descriptionMd,
            priority: iss.priority,
            estimate_point: iss.estimatePoints,
            start_date: iss.startDate,
            target_date: iss.dueDate,
            sort_order: iss.sortOrder,
          };

          if (iss.planeIssueId) {
            const patchUrl = `${baseIssuesUrl}${encodeURIComponent(iss.planeIssueId)}/`;
            const res = await this.store.kernels.web.fetchRaw(patchUrl, {
              method: 'PATCH',
              headers,
              body: JSON.stringify(payload),
              cacheTtlMs: false,
            });
            if (!res.ok) {
              throw new WebKernelError(
                'HTTP_ERROR',
                `Plane PATCH issue ${iss.identifier} failed with HTTP ${res.status}`,
                { status: res.status, url: patchUrl }
              );
            }
            this.store.upsertSyncState({
              projectId: project.id,
              remoteSystem: 'plane',
              remoteId: iss.planeIssueId,
              localId: iss.id,
              entityKind: 'issue',
              lastCanonicalHash: iss.canonicalHash,
            });
            pushedCount += 1;
          } else {
            const res = await this.store.kernels.web.fetchRaw(baseIssuesUrl, {
              method: 'POST',
              headers,
              body: JSON.stringify(payload),
              cacheTtlMs: false,
            });
            if (!res.ok) {
              throw new WebKernelError(
                'HTTP_ERROR',
                `Plane POST issue ${iss.identifier} failed with HTTP ${res.status}`,
                { status: res.status, url: baseIssuesUrl }
              );
            }
            const createdRemote = res.bodyText
              ? (JSON.parse(res.bodyText) as { id?: string })
              : {};
            const remoteId = createdRemote.id || `plane-${iss.identifier}`;
            const updated = this.store.updateIssue({
              idOrIdentifier: iss.id,
              planeIssueId: remoteId,
            });
            this.store.upsertSyncState({
              projectId: project.id,
              remoteSystem: 'plane',
              remoteId,
              localId: updated.id,
              entityKind: 'issue',
              lastCanonicalHash: updated.canonicalHash,
            });
            pushedCount += 1;
          }
        }
      }

      this.store.kernels.db.setMeta(MANAGER_PLANE_LAST_SYNC_META_KEY, syncedAt);

      return {
        ok: errors.length === 0 && conflicts.length === 0,
        configured: true,
        offline: false,
        direction,
        projectId: project.id,
        pulledCount,
        pushedCount,
        skippedCount,
        conflicts,
        errors,
        syncedAt,
      };
    } catch (err) {
      const isNetworkOrTimeout =
        err instanceof WebKernelError &&
        (err.code === 'NETWORK_ERROR' || err.code === 'TIMEOUT' || err.code === 'POLICY_BLOCKED');
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        configured: true,
        offline: isNetworkOrTimeout,
        direction,
        projectId: project.id,
        pulledCount,
        pushedCount,
        skippedCount,
        conflicts,
        errors: [message],
        syncedAt,
      };
    }
  }
}

export type { ManagerIssue };
