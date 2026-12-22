/**
 * UniManager Engine (ManagerSubengine) unit & integration tests
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createEngineKernels,
  type EngineKernels,
  type WebTransport,
} from '../dist/kernels/index.js';
import { ProductExportService } from '../dist/product/index.js';
import { UniGateway } from '../dist/gateway/index.js';
import { mountManagerNamespace } from '../dist/gateway/designManagerNamespaces.js';
import {
  MANAGER_BLOCKS_REL,
  MANAGER_CYCLE_KIND,
  MANAGER_DERIVED_FROM_REL,
  MANAGER_EXECUTED_BY_REL,
  MANAGER_IMPLEMENTS_REL,
  MANAGER_ISSUE_KIND,
  MANAGER_MILESTONE_KIND,
  MANAGER_MODULE_KIND,
  MANAGER_PROJECT_KIND,
  ManagerSubengine,
  verifyPlaneWebhookSignature,
  type ManagerAgentDispatchContext,
} from '../dist/manager/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MANAGER_SRC_DIR = path.resolve(__dirname, '..', 'src', 'manager');
const THIS_TEST_FILE = path.resolve(__dirname, 'unimanager.test.ts');
const EMOJI_RE = /\p{Extended_Pictographic}/u;

interface MockPlaneState {
  offline: boolean;
  remoteIssues: Array<{
    id: string;
    sequence_id?: number;
    name: string;
    description_stripped?: string;
    priority?: string;
    state_detail?: { name: string; group: string };
    labels_detail?: Array<{ name: string }>;
    assignees?: string[];
    estimate_point?: number | null;
    start_date?: string | null;
    target_date?: string | null;
  }>;
  createdPayloads: Array<Record<string, unknown>>;
  patchedPayloads: Array<{ url: string; body: Record<string, unknown> }>;
}

function createMockPlaneTransport(state: MockPlaneState): WebTransport {
  return async (url, init) => {
    if (state.offline) {
      throw new Error('ECONNREFUSED plane server offline');
    }
    const method = (init?.method ?? 'GET').toUpperCase();
    if (url.endsWith('/projects/') && method === 'GET') {
      return new Response(JSON.stringify({ results: [{ id: 'plane-proj-1', identifier: 'UNI' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.endsWith('/issues/') && method === 'GET') {
      return new Response(JSON.stringify({ results: state.remoteIssues }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.endsWith('/issues/') && method === 'POST') {
      const parsed = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      state.createdPayloads.push(parsed);
      const newId = `plane-issue-created-${state.createdPayloads.length}`;
      return new Response(JSON.stringify({ id: newId, ...parsed }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/issues/') && method === 'PATCH') {
      const parsed = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      state.patchedPayloads.push({ url, body: parsed });
      return new Response(JSON.stringify({ ok: true, ...parsed }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('Not Found', { status: 404 });
  };
}

describe('UniManager Engine (ManagerSubengine)', () => {
  let wsRoot = '';
  let productRoot = '';
  let kernels: EngineKernels;
  let product: ProductExportService;
  let mockPlaneState: MockPlaneState;
  let manager: ManagerSubengine;

  beforeEach(async () => {
    wsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unimgr-ws-'));
    productRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unimgr-prod-'));
    mockPlaneState = {
      offline: false,
      remoteIssues: [],
      createdPayloads: [],
      patchedPayloads: [],
    };
    kernels = createEngineKernels({
      dbPath: ':memory:',
      workspaceRoot: wsRoot,
      webPolicy: { transport: createMockPlaneTransport(mockPlaneState) },
    });
    product = new ProductExportService({ workspaceRoot: wsRoot, productRoot });
    manager = new ManagerSubengine({
      kernels,
      workspaceRoot: wsRoot,
      materialsRoot: `${wsRoot}-materials`,
      productRoot,
      writeProductFile: (relPath, content) => product.writeText(relPath, content),
    });
  });

  afterEach(async () => {
    kernels.dispose();
    await fs.rm(wsRoot, { recursive: true, force: true });
    await fs.rm(productRoot, { recursive: true, force: true });
  });

  it('0. static boundary check: zero bare node:fs, zero bare fetch, zero colored Unicode emojis', async () => {
    const files = await fs.readdir(MANAGER_SRC_DIR);
    assert.ok(files.length >= 8);
    for (const f of files) {
      if (!f.endsWith('.ts')) continue;
      const src = await fs.readFile(path.join(MANAGER_SRC_DIR, f), 'utf8');
      assert.equal(
        /from\s+['"]node:fs(?:\/promises)?['"]|require\(['"]node:fs/.test(src),
        false,
        `${f} must not import node:fs`
      );
      assert.equal(/\bfetch\s*\(/.test(src), false, `${f} must not call bare fetch`);
      assert.equal(EMOJI_RE.test(src), false, `${f} must not contain colored Unicode emojis`);
    }
    const testSrc = await fs.readFile(THIS_TEST_FILE, 'utf8');
    assert.equal(EMOJI_RE.test(testSrc), false, 'test file must not contain colored Unicode emojis');
  });

  it('guarded issue creation requires both the internal project ID and its exact key', () => {
    const project = manager.createProject({ key: 'FLOW_A', name: 'Scoped', planeProjectId: 'external-id' });
    // These all resolve to the right key but are not the approved internal ID.
    for (const target of [project.key, project.pointerId, 'external-id', 'manager://project/FLOW_A']) {
      assert.equal(manager.getProject(target)?.id, project.id);
      assert.throws(() => manager.createIssue({
        projectIdOrKey: target, expectedProjectKey: project.key, title: 'Rejected',
      }), /project identity conflict/i);
    }
    assert.throws(() => manager.createIssue({
      projectIdOrKey: project.id, expectedProjectKey: 'FLOW_B', title: 'Rejected',
    }), /project identity conflict/i);
    assert.deepEqual(manager.listIssues(), []);
    assert.deepEqual(manager.getProject(project.id), project);
    assert.ok(!kernels.pointer.resolve('manager://issue/FLOW_A-1'));
    const issue = manager.createIssue({
      projectIdOrKey: project.id, expectedProjectKey: project.key, title: 'Approved',
    });
    assert.equal(issue.identifier, 'FLOW_A-1');
    assert.equal(manager.createIssue({ projectIdOrKey: project.key, title: 'Legacy' }).identifier, 'FLOW_A-2');
  });

  it('manager.issueCreate rejects malformed and mismatched guards without writes or events', async () => {
    const project = manager.createProject({ key: 'FLOW', name: 'Scoped' });
    const gateway = new UniGateway({ services: { manager } });
    mountManagerNamespace(gateway);
    const events: Record<string, unknown>[] = [];
    const unsubscribe = gateway.onGatewayEvent(event => events.push(event));
    const create = (projectIdOrKey: string, expectedProjectKey: unknown) => gateway.handle({
      ns: 'manager', method: 'issueCreate', params: { projectIdOrKey, expectedProjectKey, title: 'Example' },
    });
    try {
      for (const invalid of ['', ' ', 'FLOW ', 'flow', '9', 'ABC-DEF', 'A'.repeat(17), null, false, [], 0]) {
        const result = await create(project.id, invalid);
        assert.equal(result.error?.code, 'INVALID_PARAMS');
      }
      assert.equal((await create(project.id, 'OTHER')).error?.code, 'CONFLICT');
      assert.equal((await create(project.key, project.key)).error?.code, 'CONFLICT');
      assert.deepEqual(manager.listIssues(), []);
      assert.deepEqual(manager.getProject(project.id), project);
      assert.deepEqual(events, []);
      assert.equal((await create(project.id, project.key)).ok, true);
      assert.equal(manager.listIssues()[0]?.identifier, 'FLOW-1');
      assert.equal(events.length, 1);
    } finally {
      unsubscribe();
      await gateway.dispose();
    }
  });

  it('1. registers all 5 pointer kinds, aliases, and sequential KEY-N numbering per project', () => {
    const projUni = manager.createProject({
      key: 'uni',
      name: 'Union Core',
      description: 'Main workspace project',
      labels: ['engine', 'sync'],
    });
    const projDes = manager.createProject({
      key: 'des',
      name: 'UniDesign',
    });

    assert.equal(projUni.key, 'UNI');
    assert.equal(projDes.key, 'DES');

    const projPtr = kernels.pointer.resolve('manager://project/UNI');
    assert.ok(projPtr);
    assert.equal(projPtr.kind, MANAGER_PROJECT_KIND);
    assert.equal(projPtr.id, projUni.pointerId);

    const cycle = manager.createCycle({
      projectIdOrKey: 'UNI',
      name: 'Sprint 1',
      goal: 'Ship local-first manager',
      startDate: '2026-11-01',
      endDate: '2026-11-05',
      status: 'active',
    });
    const cyclePtr = kernels.pointer.resolve(`manager://cycle/UNI/${cycle.id}`);
    assert.ok(cyclePtr);
    assert.equal(cyclePtr.kind, MANAGER_CYCLE_KIND);

    const mod = manager.createModule({
      projectIdOrKey: 'UNI',
      name: 'Core Sync',
      leadRef: 'human:alice',
      status: 'in-progress',
    });
    const modPtr = kernels.pointer.resolve(`manager://module/UNI/${mod.id}`);
    assert.ok(modPtr);
    assert.equal(modPtr.kind, MANAGER_MODULE_KIND);

    const ms = manager.createMilestone({
      projectIdOrKey: 'UNI',
      name: 'Beta Release',
      targetDate: '2026-11-30',
      gateCriteria: 'All critical tests pass',
    });
    const msPtr = kernels.pointer.resolve(`manager://milestone/UNI/${ms.id}`);
    assert.ok(msPtr);
    assert.equal(msPtr.kind, MANAGER_MILESTONE_KIND);

    const i1 = manager.createIssue({
      projectIdOrKey: 'UNI',
      title: 'Implement SQLite schema',
      priority: 'high',
      labels: ['db', 'core'],
      assigneeRefs: ['human:alice', 'agent:coder-1'],
      estimatePoints: 5,
      cycleId: cycle.id,
      moduleId: mod.id,
      milestoneId: ms.id,
    });
    const i2 = manager.createIssue({
      projectIdOrKey: 'UNI',
      title: 'Add Cypher queries',
      priority: 'medium',
      stateName: 'In Progress',
      estimatePoints: 3,
      cycleId: cycle.id,
      moduleId: mod.id,
    });
    const d1 = manager.createIssue({
      projectIdOrKey: 'DES',
      title: 'Design token schema',
      priority: 'urgent',
    });

    assert.equal(i1.identifier, 'UNI-1');
    assert.equal(i2.identifier, 'UNI-2');
    assert.equal(d1.identifier, 'DES-1');

    const issuePtr = kernels.pointer.resolve('manager://issue/UNI-1');
    assert.ok(issuePtr);
    assert.equal(issuePtr.kind, MANAGER_ISSUE_KIND);
    assert.equal(issuePtr.id, i1.pointerId);

    // Multi-facet filtering
    const agentIssues = manager.listIssues({ projectKey: 'UNI', assigneeRef: 'agent:coder-1' });
    assert.equal(agentIssues.length, 1);
    assert.equal(agentIssues[0]!.identifier, 'UNI-1');

    const startedIssues = manager.listIssues({ projectKey: 'UNI', stateGroup: 'started' });
    assert.equal(startedIssues.length, 1);
    assert.equal(startedIssues[0]!.identifier, 'UNI-2');

    const searchIssues = manager.listIssues({ search: 'Cypher' });
    assert.equal(searchIssues.length, 1);
    assert.equal(searchIssues[0]!.identifier, 'UNI-2');

    // Verify CONTAINS hierarchy in PointerKernel
    const decomposedProj = kernels.pointer.decompose(projUni.pointerId, { depth: 1 });
    assert.ok(decomposedProj.members.some((m) => m.node.id === i1.pointerId));
    assert.ok(decomposedProj.members.some((m) => m.node.id === cycle.pointerId));
  });

  it('2. enforces strict parent-child DAG cycle detection and supports bulkUpdateIssues', () => {
    manager.createProject({ key: 'DAG', name: 'DAG Project' });
    const a = manager.createIssue({ projectIdOrKey: 'DAG', title: 'Root Epic' });
    const b = manager.createIssue({
      projectIdOrKey: 'DAG',
      title: 'Child Task',
      parentIssueId: a.id,
    });
    const c = manager.createIssue({
      projectIdOrKey: 'DAG',
      title: 'Subtask',
      parentIssueId: b.id,
    });

    // Self-parenting rejected
    assert.throws(() => {
      manager.updateIssue({ idOrIdentifier: a.identifier, parentIssueId: a.id });
    }, /DAG cycle/i);

    // Multi-hop cycle A -> B -> C -> A rejected
    assert.throws(() => {
      manager.updateIssue({ idOrIdentifier: a.identifier, parentIssueId: c.id });
    }, /DAG cycle/i);

    const mod = manager.createModule({ projectIdOrKey: 'DAG', name: 'Bulk Mod' });
    const bulk = manager.bulkUpdateIssues({
      issueIdsOrIdentifiers: ['DAG-1', 'DAG-2', 'DAG-3'],
      patch: {
        stateGroup: 'started',
        stateName: 'In Progress',
        priority: 'high',
        addLabels: ['sprint-a', 'triage'],
        moduleId: mod.id,
      },
    });
    assert.equal(bulk.updatedCount, 3);
    for (const iss of bulk.issues) {
      assert.equal(iss.stateGroup, 'started');
      assert.equal(iss.priority, 'high');
      assert.equal(iss.moduleId, mod.id);
      assert.deepEqual(iss.labels, ['sprint-a', 'triage']);
    }
  });

  it('3. computes Cycle burndown series and Module summary accurately', () => {
    manager.createProject({ key: 'BRN', name: 'Burndown Test' });
    const cycle = manager.createCycle({
      projectIdOrKey: 'BRN',
      name: 'Cycle 1',
      startDate: '2026-11-01',
      endDate: '2026-11-05',
      status: 'active',
    });
    const mod = manager.createModule({ projectIdOrKey: 'BRN', name: 'Analytics' });

    const day1Ms = Date.parse('2026-11-01T12:00:00.000Z');
    const day3Ms = Date.parse('2026-11-03T12:00:00.000Z');

    const i1 = manager.createIssue({
      projectIdOrKey: 'BRN',
      title: 'Task 1',
      estimatePoints: 4,
      stateGroup: 'completed',
      stateName: 'Done',
      completedAt: day1Ms,
      cycleId: cycle.id,
      moduleId: mod.id,
    });
    const i2 = manager.createIssue({
      projectIdOrKey: 'BRN',
      title: 'Task 2',
      estimatePoints: 4,
      stateGroup: 'completed',
      stateName: 'Done',
      completedAt: day3Ms,
      cycleId: cycle.id,
      moduleId: mod.id,
    });
    const i3 = manager.createIssue({
      projectIdOrKey: 'BRN',
      title: 'Task 3',
      estimatePoints: 2,
      stateGroup: 'started',
      stateName: 'In Progress',
      cycleId: cycle.id,
      moduleId: mod.id,
    });
    const blocker = manager.createIssue({
      projectIdOrKey: 'BRN',
      title: 'External Blocker',
      stateGroup: 'unstarted',
      stateName: 'Todo',
    });
    manager.addLink({
      srcIdOrAlias: blocker.identifier,
      dstIdOrAlias: i3.identifier,
      relType: MANAGER_BLOCKS_REL,
    });

    const burndown = manager.getCycleBurndown(cycle.id);
    assert.equal(burndown.totalPoints, 10);
    assert.equal(burndown.completedPoints, 8);
    assert.equal(burndown.remainingPoints, 2);
    assert.equal(burndown.totalCount, 3);
    assert.equal(burndown.completedCount, 2);
    assert.equal(burndown.series.length, 5);

    // Day 0 (2026-11-01): 4 pts completed -> 6 actual remaining, 10 ideal
    assert.equal(burndown.series[0]!.date, '2026-11-01');
    assert.equal(burndown.series[0]!.idealRemainingPoints, 10);
    assert.equal(burndown.series[0]!.actualRemainingPoints, 6);
    assert.equal(burndown.series[0]!.completedCount, 1);

    // Day 2 (2026-11-03): 8 pts completed -> 2 actual remaining, 5 ideal
    assert.equal(burndown.series[2]!.date, '2026-11-03');
    assert.equal(burndown.series[2]!.idealRemainingPoints, 5);
    assert.equal(burndown.series[2]!.actualRemainingPoints, 2);
    assert.equal(burndown.series[2]!.completedCount, 2);

    // Day 4 (2026-11-05): 0 ideal remaining
    assert.equal(burndown.series[4]!.idealRemainingPoints, 0);
    assert.equal(burndown.series[4]!.actualRemainingPoints, 2);

    const summary = manager.getModuleSummary(mod.id);
    assert.equal(summary.totalCount, 3);
    assert.equal(summary.completedCount, 2);
    assert.equal(summary.startedCount, 1);
    assert.equal(summary.totalPoints, 10);
    assert.equal(summary.completedPoints, 8);
    assert.equal(summary.blockedCount, 1);
    assert.ok(Math.abs(summary.completionPercent - 66.67) < 0.1);
    assert.ok(i1.id && i2.id);
  });

  it('4. traverses transitive BLOCKS critical path, cross-module links, and handles BLOCKS cycles safely', () => {
    manager.createProject({ key: 'GPH', name: 'Graph Test' });
    const i1 = manager.createIssue({ projectIdOrKey: 'GPH', title: 'Auth Schema' });
    const i2 = manager.createIssue({ projectIdOrKey: 'GPH', title: 'API Middleware' });
    const i3 = manager.createIssue({ projectIdOrKey: 'GPH', title: 'Frontend Login' });

    const paperNode = kernels.pointer.createAtom({
      kind: 'material.item',
      label: 'OAuth2 RFC Paper',
      alias: 'material://item/rfc6749',
    });
    const specNode = kernels.pointer.createAtom({
      kind: 'office.section',
      label: 'PRD Section 2.1 Auth',
      alias: 'office://prd/sec-2-1',
    });

    manager.addLink({ srcIdOrAlias: i1.identifier, dstIdOrAlias: i2.identifier, relType: MANAGER_BLOCKS_REL });
    manager.addLink({ srcIdOrAlias: i2.identifier, dstIdOrAlias: i3.identifier, relType: MANAGER_BLOCKS_REL });
    manager.addLink({ srcIdOrAlias: i1.identifier, dstIdOrAlias: paperNode.id, relType: MANAGER_DERIVED_FROM_REL });
    manager.addLink({ srcIdOrAlias: i1.identifier, dstIdOrAlias: specNode.id, relType: MANAGER_IMPLEMENTS_REL });

    const chainFromEnd = manager.getBlockingChain(i3.identifier);
    assert.equal(chainFromEnd.hasCycle, false);
    const upstreamIds = chainFromEnd.upstreamBlockers.map((n) => n.props.identifier);
    assert.ok(upstreamIds.includes('GPH-2'));
    assert.ok(upstreamIds.includes('GPH-1'));
    assert.ok(
      chainFromEnd.upstreamPaths.some(
        (p) => p.identifiers.join('->') === 'GPH-1->GPH-2->GPH-3'
      )
    );

    const linksGraph = manager.getLinksGraph(i1.identifier);
    assert.ok(linksGraph.outgoing.some((e) => e.relType === MANAGER_DERIVED_FROM_REL && e.dstId === paperNode.id));
    assert.ok(linksGraph.outgoing.some((e) => e.relType === MANAGER_IMPLEMENTS_REL && e.dstId === specNode.id));

    // Introduce a BLOCKS cycle: GPH-3 -> GPH-1
    manager.addLink({ srcIdOrAlias: i3.identifier, dstIdOrAlias: i1.identifier, relType: MANAGER_BLOCKS_REL });
    const cyclicChain = manager.getBlockingChain(i1.identifier);
    assert.equal(cyclicChain.hasCycle, true);
    assert.ok(cyclicChain.cycleNodeIds.length > 0);

    const depGraph = manager.getProjectDependencyGraph('GPH');
    assert.equal(depGraph.hasCycle, true);
  });

  it('5. PlaneConnector syncs pull/push/bidi idempotently over WebKernel and reports offline gracefully', async () => {
    const project = manager.createProject({
      key: 'PLN',
      name: 'Plane Mirror',
      planeWorkspaceSlug: 'union-ws',
      planeProjectId: 'plane-proj-1',
      syncMode: 'bidi',
    });
    assert.ok(project.id);

    manager.plane.configure({
      baseUrl: 'https://plane.example.test',
      workspaceSlug: 'union-ws',
      apiToken: 'secret-api-token',
      webhookSecret: 'wh-secret-123',
      defaultProjectId: project.id,
    });
    assert(!JSON.stringify(manager.plane.getConfig()).includes('secret-api-token'));

    const statusOnline = await manager.plane.status({ checkRemote: true });
    assert.equal(statusOnline.configured, true);
    assert.equal(statusOnline.online, true);

    mockPlaneState.remoteIssues = [
      {
        id: 'plane-ext-101',
        name: 'Remote Plane Issue 1',
        description_stripped: 'Pulled from Plane',
        priority: 'high',
        state_detail: { name: 'In Progress', group: 'started' },
        labels_detail: [{ name: 'backend' }],
        assignees: ['alice@union.dev'],
        estimate_point: 5,
      },
    ];

    const pullRes = await manager.plane.sync({ projectKey: 'PLN', direction: 'pull' });
    assert.equal(pullRes.ok, true);
    assert.equal(pullRes.pulledCount, 1);

    const pulledLocal = manager.getIssue('plane-ext-101');
    assert.ok(pulledLocal);
    assert.equal(pulledLocal.identifier, 'PLN-1');
    assert.equal(pulledLocal.title, 'Remote Plane Issue 1');
    assert.equal(pulledLocal.stateGroup, 'started');

    // Second pull with identical data is idempotent (skipped)
    const pullRepeat = await manager.plane.sync({ projectKey: 'PLN', direction: 'pull' });
    assert.equal(pullRepeat.ok, true);
    assert.equal(pullRepeat.pulledCount, 0);
    assert.equal(pullRepeat.skippedCount, 1);

    // Create a local issue and push it
    const localNew = manager.createIssue({
      projectIdOrKey: 'PLN',
      title: 'Local Created Issue',
      priority: 'medium',
    });
    const pushRes = await manager.plane.sync({ projectKey: 'PLN', direction: 'push' });
    assert.equal(pushRes.ok, true);
    assert.equal(pushRes.pushedCount, 1);
    assert.equal(mockPlaneState.createdPayloads.length, 1);
    const updatedLocal = manager.getIssue(localNew.id)!;
    assert.ok(updatedLocal.planeIssueId);

    // Offline fallback
    mockPlaneState.offline = true;
    const offlineStatus = await manager.plane.status({ checkRemote: true });
    assert.equal(offlineStatus.online, false);
    const offlineSync = await manager.plane.sync({ projectKey: 'PLN', direction: 'pull' });
    assert.equal(offlineSync.ok, false);
    assert.equal(offlineSync.offline, true);
    assert.ok(offlineSync.errors.length > 0);
  });

  it('6. verifies Plane HMAC-SHA256 webhook signatures and rejects tampered payloads', () => {
    const proj = manager.createProject({
      key: 'WHK',
      name: 'Webhook Project',
      planeProjectId: 'plane-whk-1',
    });
    const secret = 'super-webhook-secret';
    manager.plane.configure({
      baseUrl: 'https://plane.example.test',
      workspaceSlug: 'union-ws',
      apiToken: 'token-123',
      webhookSecret: secret,
      defaultProjectId: proj.id,
    });

    const payload = {
      event: 'issue',
      action: 'created',
      data: {
        id: 'plane-whk-issue-1',
        project: 'plane-whk-1',
        name: 'Webhook Created Issue',
        description_stripped: 'From Plane webhook',
        priority: 'urgent',
        state_detail: { name: 'Todo', group: 'unstarted' },
      },
    };
    const rawBody = JSON.stringify(payload);
    const validSig = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

    assert.equal(verifyPlaneWebhookSignature(rawBody, validSig, secret), true);
    assert.equal(verifyPlaneWebhookSignature(rawBody, `sha256=${validSig}`, secret), true);
    assert.equal(verifyPlaneWebhookSignature(rawBody, 'deadbeef', secret), false);

    // Tampered signature must be rejected without creating any issue
    const rejected = manager.plane.handleWebhook({
      event: 'issue',
      payload,
      rawBody,
      signature: validSig.replace(/^./, validSig[0] === 'a' ? 'b' : 'a'),
    });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.verified, false);
    assert.equal(rejected.accepted, false);
    assert.equal(manager.listIssues({ projectId: proj.id }).length, 0);

    // Valid webhook creates issue
    const accepted = manager.plane.handleWebhook({
      event: 'issue',
      payload,
      rawBody,
      signature: validSig,
    });
    assert.equal(accepted.ok, true);
    assert.equal(accepted.verified, true);
    assert.equal(accepted.accepted, true);
    assert.equal(accepted.identifier, 'WHK-1');
    assert.equal(accepted.deduplicated, false);

    // Replay of exact same payload is idempotent (deduplicated: true)
    const replayed = manager.plane.handleWebhook({
      event: 'issue',
      payload,
      rawBody,
      signature: validSig,
    });
    assert.equal(replayed.ok, true);
    assert.equal(replayed.deduplicated, true);
    assert.equal(manager.listIssues({ projectId: proj.id }).length, 1);

    // Cycle & module webhook handling
    const cycRes = manager.plane.handleWebhook({
      event: 'cycle.created',
      payload: {
        id: 'plane-cyc-9',
        projectId: proj.id,
        name: 'Webhook Cycle',
        start_date: '2026-11-10',
        end_date: '2026-11-20',
      },
      secret: '',
      rawBody: undefined,
      signature: crypto
        .createHmac('sha256', secret)
        .update(
          JSON.stringify({
            id: 'plane-cyc-9',
            projectId: proj.id,
            name: 'Webhook Cycle',
            start_date: '2026-11-10',
            end_date: '2026-11-20',
          })
        )
        .digest('hex'),
    });
    assert.equal(cycRes.ok, true);
    assert.equal(cycRes.entityKind, 'cycle');
  });

  it('7. ManagerAgentBridge assembles cross-module context, records EXECUTED_BY, and writes back state + comment', async () => {
    manager.createProject({ key: 'AGT', name: 'Agent Hub' });
    const issue = manager.createIssue({
      projectIdOrKey: 'AGT',
      title: 'Implement OAuth PKCE flow',
      descriptionMd: 'Follow RFC 7636 specification.',
      priority: 'high',
    });

    const matNode = kernels.pointer.createAtom({
      kind: 'material.item',
      label: 'RFC 7636 PKCE',
      alias: 'material://item/rfc7636',
    });
    const designNode = kernels.pointer.createAtom({
      kind: 'design.board',
      label: 'Login Flow Board',
      alias: 'design://board/login',
    });

    manager.addLink({ srcIdOrAlias: issue.identifier, dstIdOrAlias: matNode.id, relType: MANAGER_DERIVED_FROM_REL });
    manager.addLink({ srcIdOrAlias: issue.identifier, dstIdOrAlias: designNode.id, relType: MANAGER_IMPLEMENTS_REL });

    // Unconfigured fallback returns structured non-throwing error
    const unconfigured = await manager.dispatchAgent({
      issueIdOrIdentifier: issue.identifier,
    });
    assert.equal(unconfigured.ok, false);
    assert.equal(unconfigured.dispatched, false);

    // Configured dispatch callback
    let capturedCtx: ManagerAgentDispatchContext | null = null;
    const dispatched = await manager.dispatchAgent({
      issueIdOrIdentifier: issue.identifier,
      agentRef: 'agent:worker-alpha',
      instructions: 'Write PKCE helper and unit tests',
      dispatchFn: async (ctx) => {
        capturedCtx = ctx;
        return {
          accepted: true,
          sessionSlotId: 'slot-pkce-01',
          outcome: 'in_review',
          summary: 'Implemented PKCE verifier & passed 12 assertions.',
        };
      },
    });

    assert.ok(capturedCtx);
    assert.equal((capturedCtx as ManagerAgentDispatchContext).linkedMaterials.length, 1);
    assert.equal((capturedCtx as ManagerAgentDispatchContext).linkedSpecs.length, 1);
    assert.equal(dispatched.ok, true);
    assert.equal(dispatched.dispatched, true);
    assert.equal(dispatched.issue.stateName, 'In Review');
    assert.equal(dispatched.issue.stateGroup, 'started');
    assert.ok(dispatched.issue.assigneeRefs.includes('agent:worker-alpha'));
    assert.ok(dispatched.comment?.bodyMd.includes('slot-pkce-01'));

    const links = manager.getLinksGraph(issue.identifier);
    assert.ok(links.outgoing.some((e) => e.relType === MANAGER_EXECUTED_BY_REL));

    // Blocked outcome handling
    const blockedRes = await manager.dispatchAgent({
      issueIdOrIdentifier: issue.identifier,
      agentRef: 'agent:worker-alpha',
      dispatchFn: async () => ({
        accepted: false,
        sessionSlotId: 'slot-pkce-02',
        outcome: 'blocked',
        summary: 'Waiting for client_id secret approval.',
      }),
    });
    assert.equal(blockedRes.issue.stateName, 'Blocked');
    assert.equal(manager.listComments(issue.identifier).length, 2);
  });

  it('8. ManagerBakeService exports all 3 bake kinds, strips ptr: refs, and rejects path traversal', async () => {
    manager.createProject({ key: 'BAK', name: 'Bake Demo' });
    const cycle = manager.createCycle({
      projectIdOrKey: 'BAK',
      name: 'Release Cycle',
      startDate: '2026-11-01',
      endDate: '2026-11-04',
      status: 'active',
    });
    const mod = manager.createModule({ projectIdOrKey: 'BAK', name: 'Exporter' });

    const doneIssue = manager.createIssue({
      projectIdOrKey: 'BAK',
      title: 'Ship status report',
      descriptionMd: 'Internal ref ptr:01JFAKEPOINTER000000000001 should be stripped.',
      stateGroup: 'completed',
      stateName: 'Done',
      estimatePoints: 5,
      labels: ['release'],
      cycleId: cycle.id,
      moduleId: mod.id,
    });
    manager.createIssue({
      projectIdOrKey: 'BAK',
      title: 'Polish SVG legend',
      stateGroup: 'started',
      stateName: 'In Progress',
      estimatePoints: 3,
      cycleId: cycle.id,
      moduleId: mod.id,
    });

    // Inject a ptr: string in title to confirm stripping across outputs
    manager.updateIssue({
      idOrIdentifier: doneIssue.id,
      title: `Ship status report (${doneIssue.pointerId})`,
    });

    const reportBake = manager.bake({ projectIdOrKey: 'BAK', kind: 'report' });
    assert.equal(reportBake.files.length, 2);
    assert.ok(reportBake.strippedPointerCount >= 1);
    for (const f of reportBake.files) {
      const content = await fs.readFile(f.absPath, 'utf8');
      assert.equal(/ptr:[0-9A-Za-z_-]+/.test(content), false, `${f.outRelPath} leaked ptr:`);
      assert.equal(EMOJI_RE.test(content), false, `${f.outRelPath} contains emoji`);
    }

    const burndownBake = manager.bake({
      projectIdOrKey: 'BAK',
      kind: 'burndown',
      cycleId: cycle.id,
    });
    assert.equal(burndownBake.files.length, 2);
    const burndownHtml = await fs.readFile(
      burndownBake.files.find((f) => f.format === 'html')!.absPath,
      'utf8'
    );
    assert.ok(burndownHtml.includes('<svg'));
    assert.equal(/ptr:[0-9A-Za-z_-]+/.test(burndownHtml), false);

    const releaseBake = manager.bake({
      projectIdOrKey: 'BAK',
      kind: 'release-notes',
      outDir: 'releases/v1',
    });
    assert.equal(releaseBake.files.length, 2);
    const changelogMd = await fs.readFile(
      releaseBake.files.find((f) => f.format === 'markdown')!.absPath,
      'utf8'
    );
    assert.ok(changelogMd.includes('BAK-1'));
    assert.equal(/ptr:[0-9A-Za-z_-]+/.test(changelogMd), false);

    // Path-traversal guards
    assert.throws(() => {
      manager.bake({ projectIdOrKey: 'BAK', kind: 'report', outDir: '../escape' });
    }, /traversal|Security/i);

    assert.throws(() => {
      manager.bake({ projectIdOrKey: 'BAK', kind: 'report', outDir: '/tmp/abs-escape' });
    }, /relative|Security/i);
  });

  it('9. supports issueType (epic/story/task/bug) CRUD, filtering, bulk update, and idempotent DB migration', () => {
    manager.createProject({ key: 'JIR', name: 'Jira Classic' });

    // Default issueType is 'task'
    const defIssue = manager.createIssue({
      projectIdOrKey: 'JIR',
      title: 'Default task item',
    });
    assert.equal(defIssue.issueType, 'task');

    const epic = manager.createIssue({
      projectIdOrKey: 'JIR',
      title: 'Q4 Storage Architecture',
      issueType: 'epic',
      priority: 'high',
    });
    const story = manager.createIssue({
      projectIdOrKey: 'JIR',
      title: 'As a user I can filter Kanban by Module',
      issueType: 'story',
      parentIssueId: epic.id,
    });
    const bug = manager.createIssue({
      projectIdOrKey: 'JIR',
      title: 'Fix drag-and-drop column count flicker',
      issueType: 'bug',
      priority: 'urgent',
    });

    assert.equal(epic.issueType, 'epic');
    assert.equal(story.issueType, 'story');
    assert.equal(story.parentIssueId, epic.id);
    assert.equal(bug.issueType, 'bug');

    // Filter by issueType
    assert.deepEqual(
      manager.listIssues({ projectKey: 'JIR', issueType: 'epic' }).map((i) => i.identifier),
      [epic.identifier]
    );
    assert.deepEqual(
      manager.listIssues({ projectKey: 'JIR', issueType: 'story' }).map((i) => i.identifier),
      [story.identifier]
    );
    assert.deepEqual(
      manager.listIssues({ projectKey: 'JIR', issueType: 'bug' }).map((i) => i.identifier),
      [bug.identifier]
    );
    assert.deepEqual(
      manager.listIssues({ projectKey: 'JIR', issueType: 'task' }).map((i) => i.identifier),
      [defIssue.identifier]
    );

    // Update issueType
    const promoted = manager.updateIssue({
      idOrIdentifier: defIssue.identifier,
      issueType: 'story',
    });
    assert.equal(promoted.issueType, 'story');
    assert.equal(manager.listIssues({ projectKey: 'JIR', issueType: 'story' }).length, 2);

    // Bulk update issueType
    const bulkRes = manager.bulkUpdateIssues({
      issueIdsOrIdentifiers: [defIssue.identifier, story.identifier],
      patch: { issueType: 'bug' },
    });
    assert.equal(bulkRes.updatedCount, 2);
    assert.equal(manager.listIssues({ projectKey: 'JIR', issueType: 'bug' }).length, 3);

    // Invalid issueType rejected
    assert.throws(() => {
      manager.createIssue({
        projectIdOrKey: 'JIR',
        title: 'Bad type',
        issueType: 'invalid_type' as never,
      });
    }, /Invalid issueType/i);

    // Verify idempotent migration on a legacy DB without issue_type column
    const legacyKernels = createEngineKernels({ dbPath: ':memory:', workspaceRoot: wsRoot });
    try {
      legacyKernels.db.sqlExec(`
        CREATE TABLE manager_projects (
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
      `);
      legacyKernels.db.sqlExec(`
        CREATE TABLE manager_issues (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES manager_projects(id) ON DELETE CASCADE,
          sequence_id INTEGER NOT NULL,
          identifier TEXT NOT NULL UNIQUE,
          title TEXT NOT NULL,
          description_md TEXT NOT NULL DEFAULT '',
          state_group TEXT NOT NULL,
          state_name TEXT NOT NULL,
          priority TEXT NOT NULL DEFAULT 'none',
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
      `);
      const migratedManager = new ManagerSubengine({ kernels: legacyKernels, workspaceRoot: wsRoot });
      const cols = legacyKernels.db.sqlQuery<{ name: string }>('PRAGMA table_info(manager_issues);');
      assert.ok(cols.some((c) => c.name === 'issue_type'), 'migration must add issue_type column');
      migratedManager.createProject({ key: 'MIG', name: 'Migrated' });
      const migratedIssue = migratedManager.createIssue({
        projectIdOrKey: 'MIG',
        title: 'Post-migration epic',
        issueType: 'epic',
      });
      assert.equal(migratedIssue.issueType, 'epic');
    } finally {
      legacyKernels.dispose();
    }
  });
});
