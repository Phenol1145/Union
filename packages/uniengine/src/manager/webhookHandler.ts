/**
 * UniManager Webhook Handler - HMAC-SHA256 verification and idempotent Plane event ingestion
 *
 * Strictly zero bare `node:fs`, zero bare `fetch`, zero colored Unicode emojis.
 */
import * as crypto from 'node:crypto';
import {
  assertValidPriority,
  computeCycleCanonicalHash,
  computeIssueCanonicalHash,
  computeModuleCanonicalHash,
  inferStateGroupFromName,
  type ManagerStore,
} from './store.js';
import type {
  ManagerCycleStatus,
  ManagerModuleStatus,
  ManagerPriority,
  ManagerProject,
  ManagerStateGroup,
  ManagerWebhookInput,
  ManagerWebhookResult,
} from './types.js';

/**
 * Verifies Plane HMAC-SHA256 webhook signature using constant-time comparison.
 */
export function verifyPlaneWebhookSignature(
  rawBody: string | Buffer,
  signatureHex: string,
  secret: string
): boolean {
  if (!secret || !signatureHex) return false;
  const cleanSig = signatureHex.trim().replace(/^sha256=/i, '');
  if (!/^[0-9a-fA-F]+$/.test(cleanSig) || cleanSig.length % 2 !== 0) {
    return false;
  }
  const expectedHex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const sigBuf = Buffer.from(cleanSig, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (sigBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(sigBuf, expectedBuf);
}

function parseEventAndAction(
  event: string,
  payload: Record<string, unknown>
): { entityKind: 'issue' | 'cycle' | 'module' | 'ignored'; action: string; data: Record<string, unknown> } {
  const cleanEvent = event.trim().toLowerCase();
  const payloadAction = typeof payload.action === 'string' ? payload.action.trim().toLowerCase() : '';
  const data =
    payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
      ? (payload.data as Record<string, unknown>)
      : payload;

  if (cleanEvent.startsWith('issue')) {
    const suffix = cleanEvent.includes('.') ? cleanEvent.split('.')[1] ?? '' : '';
    return { entityKind: 'issue', action: payloadAction || suffix || 'upsert', data };
  }
  if (cleanEvent.startsWith('cycle')) {
    const suffix = cleanEvent.includes('.') ? cleanEvent.split('.')[1] ?? '' : '';
    return { entityKind: 'cycle', action: payloadAction || suffix || 'upsert', data };
  }
  if (cleanEvent.startsWith('module')) {
    const suffix = cleanEvent.includes('.') ? cleanEvent.split('.')[1] ?? '' : '';
    return { entityKind: 'module', action: payloadAction || suffix || 'upsert', data };
  }
  return { entityKind: 'ignored', action: payloadAction || 'unknown', data };
}

function resolveWebhookProject(
  store: ManagerStore,
  data: Record<string, unknown>,
  payload: Record<string, unknown>
): ManagerProject | null {
  const candidates = [
    data.projectId,
    data.project_id,
    data.project,
    data.projectKey,
    payload.projectId,
    payload.project_id,
    payload.projectKey,
  ];
  for (const cand of candidates) {
    if (typeof cand === 'string' && cand.trim()) {
      const found = store.getProject(cand.trim());
      if (found) return found;
    }
  }
  const all = store.listProjects();
  return all.find((p) => Boolean(p.planeProjectId)) ?? (all.length === 1 ? all[0]! : null);
}

function extractStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  const out: string[] = [];
  for (const item of val) {
    if (typeof item === 'string' && item.trim()) out.push(item.trim());
    else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const s = rec.name ?? rec.email ?? rec.display_name ?? rec.id;
      if (typeof s === 'string' && s.trim()) out.push(s.trim());
    }
  }
  return out;
}

export function handlePlaneWebhook(
  store: ManagerStore,
  input: ManagerWebhookInput,
  defaultSecret?: string
): ManagerWebhookResult {
  const effectiveSecret = input.secret?.trim() || defaultSecret?.trim() || '';
  let verified = true;

  if (effectiveSecret) {
    const rawBody = input.rawBody ?? JSON.stringify(input.payload);
    if (!input.signature || !verifyPlaneWebhookSignature(rawBody, input.signature, effectiveSecret)) {
      return {
        ok: false,
        accepted: false,
        verified: false,
        event: input.event,
        message: 'Invalid or missing webhook signature',
      };
    }
    verified = true;
  }

  const { entityKind, action, data } = parseEventAndAction(input.event, input.payload);
  if (entityKind === 'ignored') {
    return {
      ok: true,
      accepted: false,
      verified,
      event: input.event,
      action,
      entityKind: 'ignored',
      message: `Ignored unsupported webhook event: ${input.event}`,
    };
  }

  const remoteId = typeof data.id === 'string' ? data.id.trim() : '';

  if (entityKind === 'issue') {
    const identifierHint =
      typeof data.identifier === 'string' ? data.identifier.trim() : undefined;
    const existing =
      (remoteId ? store.getIssue(remoteId) : null) ??
      (identifierHint ? store.getIssue(identifierHint) : null);

    if (action === 'delete' || action === 'deleted') {
      if (!existing) {
        return {
          ok: true,
          accepted: true,
          verified,
          event: input.event,
          action,
          entityKind: 'issue',
          deduplicated: true,
          message: 'Issue already absent locally',
        };
      }
      store.deleteIssue(existing.id);
      return {
        ok: true,
        accepted: true,
        verified,
        event: input.event,
        action,
        entityKind: 'issue',
        entityId: existing.id,
        identifier: existing.identifier,
      };
    }

    const project =
      (existing ? store.getProject(existing.projectId) : null) ??
      resolveWebhookProject(store, data, input.payload);
    if (!project) {
      return {
        ok: false,
        accepted: false,
        verified,
        event: input.event,
        action,
        entityKind: 'issue',
        message: 'Cannot resolve target project for webhook issue event',
      };
    }

    const title =
      (typeof data.name === 'string' ? data.name : typeof data.title === 'string' ? data.title : '').trim() ||
      existing?.title ||
      `Plane Issue ${remoteId || 'untitled'}`;
    const descriptionMd =
      typeof data.description_stripped === 'string'
        ? data.description_stripped
        : typeof data.description === 'string'
          ? data.description
          : existing?.descriptionMd ?? '';

    const stateObj =
      data.state_detail && typeof data.state_detail === 'object'
        ? (data.state_detail as Record<string, unknown>)
        : data.state && typeof data.state === 'object'
          ? (data.state as Record<string, unknown>)
          : null;
    const rawStateName =
      (stateObj && typeof stateObj.name === 'string' ? stateObj.name : undefined) ??
      (typeof data.stateName === 'string' ? data.stateName : undefined) ??
      (typeof data.state === 'string' ? data.state : undefined) ??
      existing?.stateName ??
      'Backlog';
    const rawStateGroup =
      (stateObj && typeof stateObj.group === 'string' ? stateObj.group : undefined) ??
      (typeof data.stateGroup === 'string' ? data.stateGroup : undefined);
    const stateGroup: ManagerStateGroup =
      rawStateGroup === 'backlog' ||
      rawStateGroup === 'unstarted' ||
      rawStateGroup === 'started' ||
      rawStateGroup === 'completed' ||
      rawStateGroup === 'cancelled'
        ? rawStateGroup
        : inferStateGroupFromName(rawStateName);

    const priority: ManagerPriority =
      typeof data.priority === 'string' &&
      ['urgent', 'high', 'medium', 'low', 'none'].includes(data.priority.toLowerCase())
        ? assertValidPriority(data.priority.toLowerCase())
        : existing?.priority ?? 'none';

    const labels =
      data.labels_detail !== undefined || data.labels !== undefined
        ? extractStringArray(data.labels_detail ?? data.labels)
        : existing?.labels ?? [];

    const assigneeRefs =
      data.assignees !== undefined || data.assigneeRefs !== undefined
        ? extractStringArray(data.assigneeRefs ?? data.assignees).map((a) =>
            a.includes(':') ? a : `human:${a}`
          )
        : existing?.assigneeRefs ?? [];

    const estimatePoints =
      typeof data.estimate_point === 'number'
        ? data.estimate_point
        : typeof data.estimatePoints === 'number'
          ? data.estimatePoints
          : existing?.estimatePoints ?? null;

    const startDate =
      typeof data.start_date === 'string'
        ? data.start_date
        : typeof data.startDate === 'string'
          ? data.startDate
          : existing?.startDate ?? null;
    const dueDate =
      typeof data.target_date === 'string'
        ? data.target_date
        : typeof data.dueDate === 'string'
          ? data.dueDate
          : existing?.dueDate ?? null;

    if (!existing) {
      const created = store.createIssue({
        projectIdOrKey: project.id,
        title,
        descriptionMd,
        stateGroup,
        stateName: rawStateName,
        priority,
        labels,
        assigneeRefs,
        estimatePoints,
        startDate,
        dueDate,
        planeIssueId: remoteId || null,
      });
      if (remoteId) {
        store.upsertSyncState({
          projectId: project.id,
          remoteSystem: 'plane',
          remoteId,
          localId: created.id,
          entityKind: 'issue',
          lastCanonicalHash: created.canonicalHash,
        });
      }
      return {
        ok: true,
        accepted: true,
        verified,
        event: input.event,
        action,
        entityKind: 'issue',
        entityId: created.id,
        identifier: created.identifier,
        deduplicated: false,
      };
    }

    const nextCanon = computeIssueCanonicalHash({
      projectKey: project.key,
      identifier: existing.identifier,
      title,
      descriptionMd,
      stateGroup,
      stateName: rawStateName,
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

    if (nextCanon === existing.canonicalHash) {
      return {
        ok: true,
        accepted: true,
        verified,
        event: input.event,
        action,
        entityKind: 'issue',
        entityId: existing.id,
        identifier: existing.identifier,
        deduplicated: true,
      };
    }

    const updated = store.updateIssue({
      idOrIdentifier: existing.id,
      title,
      descriptionMd,
      stateGroup,
      stateName: rawStateName,
      priority,
      labels,
      assigneeRefs,
      estimatePoints,
      startDate,
      dueDate,
      planeIssueId: remoteId || existing.planeIssueId,
    });
    if (remoteId) {
      store.upsertSyncState({
        projectId: project.id,
        remoteSystem: 'plane',
        remoteId,
        localId: updated.id,
        entityKind: 'issue',
        lastCanonicalHash: updated.canonicalHash,
      });
    }
    return {
      ok: true,
      accepted: true,
      verified,
      event: input.event,
      action,
      entityKind: 'issue',
      entityId: updated.id,
      identifier: updated.identifier,
      deduplicated: false,
    };
  }

  if (entityKind === 'cycle') {
    const existing = remoteId ? store.getCycle(remoteId) : null;
    if (action === 'delete' || action === 'deleted') {
      if (existing) store.deleteCycle(existing.id);
      return {
        ok: true,
        accepted: true,
        verified,
        event: input.event,
        action,
        entityKind: 'cycle',
        entityId: existing?.id,
        deduplicated: !existing,
      };
    }
    const project =
      (existing ? store.getProject(existing.projectId) : null) ??
      resolveWebhookProject(store, data, input.payload);
    if (!project) {
      return {
        ok: false,
        accepted: false,
        verified,
        event: input.event,
        action,
        entityKind: 'cycle',
        message: 'Cannot resolve target project for webhook cycle event',
      };
    }
    const name =
      (typeof data.name === 'string' ? data.name.trim() : '') || existing?.name || 'Synced Cycle';
    const description =
      typeof data.description === 'string' ? data.description.trim() : existing?.description ?? '';
    const goal = typeof data.goal === 'string' ? data.goal.trim() : existing?.goal ?? '';
    const startDate =
      (typeof data.start_date === 'string' ? data.start_date : typeof data.startDate === 'string' ? data.startDate : '') ||
      existing?.startDate ||
      new Date().toISOString().slice(0, 10);
    const endDate =
      (typeof data.end_date === 'string' ? data.end_date : typeof data.endDate === 'string' ? data.endDate : '') ||
      existing?.endDate ||
      startDate;
    const rawStatus = typeof data.status === 'string' ? data.status : existing?.status ?? 'active';
    const status: ManagerCycleStatus =
      rawStatus === 'upcoming' || rawStatus === 'active' || rawStatus === 'completed'
        ? rawStatus
        : 'active';

    if (!existing) {
      const created = store.createCycle({
        projectIdOrKey: project.id,
        name,
        description,
        goal,
        startDate,
        endDate,
        status,
        planeCycleId: remoteId || null,
      });
      return {
        ok: true,
        accepted: true,
        verified,
        event: input.event,
        action,
        entityKind: 'cycle',
        entityId: created.id,
        deduplicated: false,
      };
    }
    const nextCanon = computeCycleCanonicalHash({
      projectKey: project.key,
      name,
      description,
      goal,
      startDate,
      endDate,
      status,
    });
    if (nextCanon === existing.canonicalHash) {
      return {
        ok: true,
        accepted: true,
        verified,
        event: input.event,
        action,
        entityKind: 'cycle',
        entityId: existing.id,
        deduplicated: true,
      };
    }
    const updated = store.updateCycle({
      id: existing.id,
      name,
      description,
      goal,
      startDate,
      endDate,
      status,
    });
    return {
      ok: true,
      accepted: true,
      verified,
      event: input.event,
      action,
      entityKind: 'cycle',
      entityId: updated.id,
      deduplicated: false,
    };
  }

  // entityKind === 'module'
  const existing = remoteId ? store.getModule(remoteId) : null;
  if (action === 'delete' || action === 'deleted') {
    if (existing) store.deleteModule(existing.id);
    return {
      ok: true,
      accepted: true,
      verified,
      event: input.event,
      action,
      entityKind: 'module',
      entityId: existing?.id,
      deduplicated: !existing,
    };
  }
  const project =
    (existing ? store.getProject(existing.projectId) : null) ??
    resolveWebhookProject(store, data, input.payload);
  if (!project) {
    return {
      ok: false,
      accepted: false,
      verified,
      event: input.event,
      action,
      entityKind: 'module',
      message: 'Cannot resolve target project for webhook module event',
    };
  }
  const name =
    (typeof data.name === 'string' ? data.name.trim() : '') || existing?.name || 'Synced Module';
  const description =
    typeof data.description === 'string' ? data.description.trim() : existing?.description ?? '';
  const rawStatus = typeof data.status === 'string' ? data.status : existing?.status ?? 'planned';
  const status: ManagerModuleStatus = [
    'backlog',
    'planned',
    'in-progress',
    'paused',
    'completed',
    'cancelled',
  ].includes(rawStatus)
    ? (rawStatus as ManagerModuleStatus)
    : 'planned';

  if (!existing) {
    const created = store.createModule({
      projectIdOrKey: project.id,
      name,
      description,
      status,
      startDate: typeof data.start_date === 'string' ? data.start_date : null,
      targetDate: typeof data.target_date === 'string' ? data.target_date : null,
      planeModuleId: remoteId || null,
    });
    return {
      ok: true,
      accepted: true,
      verified,
      event: input.event,
      action,
      entityKind: 'module',
      entityId: created.id,
      deduplicated: false,
    };
  }

  const nextCanon = computeModuleCanonicalHash({
    projectKey: project.key,
    name,
    description,
    leadRef: existing.leadRef,
    status,
    startDate:
      typeof data.start_date === 'string' ? data.start_date : existing.startDate,
    targetDate:
      typeof data.target_date === 'string' ? data.target_date : existing.targetDate,
  });
  if (nextCanon === existing.canonicalHash) {
    return {
      ok: true,
      accepted: true,
      verified,
      event: input.event,
      action,
      entityKind: 'module',
      entityId: existing.id,
      deduplicated: true,
    };
  }
  const updated = store.updateModule({
    id: existing.id,
    name,
    description,
    status,
    startDate: typeof data.start_date === 'string' ? data.start_date : existing.startDate,
    targetDate: typeof data.target_date === 'string' ? data.target_date : existing.targetDate,
  });
  return {
    ok: true,
    accepted: true,
    verified,
    event: input.event,
    action,
    entityKind: 'module',
    entityId: updated.id,
    deduplicated: false,
  };
}
