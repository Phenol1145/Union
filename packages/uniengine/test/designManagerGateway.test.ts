/**
 * UniDesign & UniManager Gateway / HTTP Webhook / WS Broadcast / SwitchVault Integration Tests
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { startGatewayServer } from '../dist/gateway/server.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';
import { UniGateway, DesignCore, ManagerCore } from '../dist/index.js';
import { GatewayRemoteClient } from '../../gateway-client/dist/index.js';

const EMOJI_RE = /\p{Extended_Pictographic}/u;

describe('UniDesign & UniManager Gateway Integration (RPC + Webhook + WS + Vault Switch)', () => {
  let vaultRoot = '';
  let productRoot = '';
  let gateway: InstanceType<typeof UniGateway> | null = null;
  let running: Awaited<ReturnType<typeof startGatewayServer>> | null = null;
  let client: GatewayRemoteClient | null = null;
  let wsEvents: Array<Record<string, unknown>> = [];
  let baseUrl = '';

  before(async () => {
    vaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-dm-gw-vault-'));
    productRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-dm-gw-prod-'));
    const registryPath = path.join(vaultRoot, '.reg.json');
    gateway = await UniGateway.createDefault({
      vaultRoot,
      productRoot,
      registryPath,
    });
    mountThinClientNamespaces(gateway);
    running = await startGatewayServer({ gateway, port: 0 });
    baseUrl = `http://127.0.0.1:${running.port}`;
    client = new GatewayRemoteClient({ serverUrl: baseUrl, client: 'dm-gw-test' });
    client.onEvent((ev) => {
      wsEvents.push(ev as unknown as Record<string, unknown>);
    });
    // Wait briefly for initial hello frame on WS
    await new Promise((r) => setTimeout(r, 80));
  });

  after(async () => {
    client?.dispose();
    await running?.dispose();
    await gateway?.dispose();
    await fs.rm(vaultRoot, { recursive: true, force: true });
    await fs.rm(productRoot, { recursive: true, force: true });
  });

  it('0. package exports & zero colored Unicode emojis in DesignCore/ManagerCore', async () => {
    assert.ok(DesignCore.DesignSubengine);
    assert.ok(ManagerCore.ManagerSubengine);
    assert.equal(EMOJI_RE.test(JSON.stringify(Object.keys(DesignCore))), false);
    assert.equal(EMOJI_RE.test(JSON.stringify(Object.keys(ManagerCore))), false);
  });

  it('1. design.* full RPC workflow + ProductExportService bake + design.updated WS events', async () => {
    wsEvents = [];
    const health = await client!.design.health();
    assert.equal(health.ok, true);
    assert.equal(health.dbOpen, true);

    const file = await client!.design.fileCreate({ id: 'file-gw-1', name: 'Gateway Design' });
    assert.equal(file.id, 'file-gw-1');
    const fetchedFile = await client!.design.fileGet({ idOrPtrOrAlias: 'file-gw-1' });
    assert.equal(fetchedFile?.name, 'Gateway Design');
    const files = await client!.design.fileList();
    assert.ok(files.some((f) => f.id === 'file-gw-1'));

    const page = await client!.design.pageUpsert({ id: 'pg-gw-1', fileId: 'file-gw-1', name: 'Main Page' });
    assert.equal(page.id, 'pg-gw-1');
    const pages = await client!.design.pageList({ fileId: 'file-gw-1' });
    assert.equal(pages.length, 1);

    const tokenSet = await client!.design.tokensSet({
      id: 'tok-gw-1',
      fileId: 'file-gw-1',
      slug: 'default',
      name: 'Default Tokens',
      tokens: {
        color: {
          bg: { $value: '#FFFFFF', $type: 'color' },
          fg: { $value: '#0F172A', $type: 'color' },
          accent: { $value: '{color.fg}', $type: 'color' },
        },
      },
    });
    assert.equal(tokenSet.slug, 'default');

    const gotTokens = await client!.design.tokensGet({ idOrSlugOrPtr: 'default', fileId: 'file-gw-1' });
    assert.equal(gotTokens?.id, 'tok-gw-1');

    const resolved = await client!.design.tokensResolve({ tokenSetIdOrSlug: 'default', fileId: 'file-gw-1' });
    assert.equal(resolved.flatValues['color.accent'], '#0F172A');

    const projected = await client!.design.tokensProject({
      tokenSetIdOrSlug: 'default',
      fileId: 'file-gw-1',
      format: 'css',
    });
    assert.match(projected.code, /--color-accent:\s*#0F172A/);

    const contrast = await client!.design.tokensContrast({ fgHex: '#0F172A', bgHex: '#FFFFFF' });
    assert.equal(contrast.aa, true);

    const cmp = await client!.design.componentUpsert({
      id: 'cmp-btn',
      fileId: 'file-gw-1',
      name: 'ActionButton',
      nodes: [
        { id: 'btn-bg', name: 'Bg', type: 'rect', x: 0, y: 0, width: 120, height: 40, fill: '#0F172A' },
      ],
    });
    assert.equal(cmp.id, 'cmp-btn');
    const comps = await client!.design.componentList({ fileId: 'file-gw-1' });
    assert.equal(comps.length, 1);

    const board = await client!.design.boardUpsert({
      id: 'board-gw-1',
      fileId: 'file-gw-1',
      pageId: 'pg-gw-1',
      name: 'Hero Board',
      width: 800,
      height: 600,
      layoutMode: 'flex',
      tokenSetId: 'tok-gw-1',
      nodes: [
        { id: 'r1', name: 'Card', type: 'rect', x: 10, y: 10, width: 200, height: 100, fill: '{color.fg}' },
      ],
    });
    assert.equal(board.id, 'board-gw-1');

    const inst = await client!.design.componentInstantiate({
      boardId: 'board-gw-1',
      componentId: 'cmp-btn',
      x: 24,
      y: 24,
    });
    assert.equal(inst.instanceNode.componentId, 'cmp-btn');

    const rendered = await client!.design.boardRenderSvg({ boardIdOrPtr: 'board-gw-1' });
    assert.match(rendered.svg, /<svg/);
    assert.match(rendered.css, /display:\s*flex/);

    const imported = await client!.design.boardImportSvg({
      fileId: 'file-gw-1',
      pageId: 'pg-gw-1',
      name: 'Imported Svg',
      svgText: '<svg width="100" height="80"><rect x="0" y="0" width="50" height="40" fill="#123456" /></svg>',
    });
    assert.equal(imported.width, 100);

    const whereUsed = await client!.design.whereUsed({ ptrOrId: cmp.pointerId });
    assert.ok(whereUsed.usages.some((u) => u.pointerId === board.pointerId));

    const penpotCfg = await client!.design.penpotConfigure({ baseUrl: '' });
    assert.equal(penpotCfg.baseUrl, undefined);
    const penpotStatus = await client!.design.penpotStatus();
    assert.equal(penpotStatus.configured, false);
    assert.equal(penpotStatus.reachability, 'unconfigured');

    const bakeRes = await client!.design.bake({
      fileId: 'file-gw-1',
      outDirRelPath: 'design-gw-out',
      targets: ['svg', 'tokens-css', 'html'],
    });
    assert.ok(bakeRes.artifacts.length >= 3);
    const htmlArtifact = bakeRes.artifacts.find((a) => a.relPath.endsWith('.html'));
    assert.ok(htmlArtifact);
    const htmlText = await fs.readFile(htmlArtifact.absPath, 'utf8');
    assert.match(htmlText, /Hero Board/);

    await new Promise((r) => setTimeout(r, 40));
    assert.ok(wsEvents.some((e) => e.type === 'design.updated' && e.action === 'baked'));
  });

  it('2. manager.* full RPC workflow + agentDispatch + ProductExportService bake + manager.updated WS events', async () => {
    wsEvents = [];
    const health = await client!.manager.health();
    assert.equal(health.ok, true);
    const info = await client!.manager.info();
    assert.equal(info.productRoot, productRoot);

    const proj = await client!.manager.projectCreate({ key: 'GW', name: 'Gateway Project' });
    assert.equal(proj.key, 'GW');
    const fetchedProj = await client!.manager.projectGet({ idOrKey: 'GW' });
    assert.equal(fetchedProj?.id, proj.id);
    await client!.manager.projectUpdate({ idOrKey: 'GW', description: 'Updated desc' });

    const cycle = await client!.manager.cycleCreate({
      projectIdOrKey: 'GW',
      name: 'Sprint 1',
      startDate: '2026-11-01',
      endDate: '2026-11-10',
      status: 'active',
    });
    const mod = await client!.manager.moduleCreate({
      projectIdOrKey: 'GW',
      name: 'Core Module',
      status: 'in-progress',
    });
    const ms = await client!.manager.milestoneCreate({
      projectIdOrKey: 'GW',
      name: 'M1 Gate',
      targetDate: '2026-11-15',
    });

    const iss1 = await client!.manager.issueCreate({
      projectIdOrKey: 'GW',
      title: 'Blocker Task',
      priority: 'high',
      estimatePoints: 3,
      cycleId: cycle.id,
      moduleId: mod.id,
      milestoneId: ms.id,
    });
    const iss2 = await client!.manager.issueCreate({
      projectIdOrKey: 'GW',
      title: 'Downstream Task',
      priority: 'medium',
      estimatePoints: 5,
      cycleId: cycle.id,
      moduleId: mod.id,
    });
    assert.equal(iss1.identifier, 'GW-1');
    assert.equal(iss2.identifier, 'GW-2');

    await client!.manager.linkAdd({
      srcIdOrAlias: 'GW-1',
      dstIdOrAlias: 'GW-2',
      relType: 'BLOCKS',
    });

    const chain = await client!.manager.blockingChain({ issueIdOrPtr: 'GW-2' });
    assert.equal(chain.upstreamBlockers.length, 1);
    const graph = await client!.manager.linkGraph({ idOrPtr: 'GW-1' });
    assert.ok(graph.outgoing.length >= 1);

    const comment = await client!.manager.commentAdd({
      issueIdOrIdentifier: 'GW-1',
      authorRef: 'human:tester',
      bodyMd: 'Starting investigation',
    });
    assert.equal(comment.issueId, iss1.id);
    const comments = await client!.manager.commentList({ issueIdOrIdentifier: 'GW-1' });
    assert.equal(comments.length, 1);

    const dispatchRes = await client!.manager.agentDispatch({
      issueIdOrIdentifier: 'GW-1',
      agentRef: 'agent:CodingWorker',
      instructions: 'Implement gateway wiring',
    });
    assert.equal(dispatchRes.ok, true);
    assert.equal(dispatchRes.dispatched, true);
    assert.ok(dispatchRes.sessionSlotId);
    assert.equal(dispatchRes.issue.stateGroup, 'started');

    await client!.manager.issueBulkUpdate({
      issueIdsOrIdentifiers: ['GW-2'],
      patch: { stateGroup: 'completed', stateName: 'Done' },
    });
    const burndown = await client!.manager.cycleBurndown({ cycleIdOrAlias: cycle.id });
    assert.equal(burndown.completedPoints, 5);
    const modSum = await client!.manager.moduleSummary({ moduleIdOrAlias: mod.id });
    assert.equal(modSum.completedCount, 1);

    const bakeRes = await client!.manager.bake({
      projectIdOrKey: 'GW',
      kind: 'report',
      outDir: 'mgr-gw-out',
    });
    assert.ok(bakeRes.files.length >= 1);
    const mdContent = await fs.readFile(bakeRes.files[0]!.absPath, 'utf8');
    assert.match(mdContent, /Gateway Project/);

    await new Promise((r) => setTimeout(r, 40));
    assert.ok(wsEvents.some((e) => e.type === 'manager.updated' && e.action === 'agent.dispatched'));
    assert.ok(wsEvents.some((e) => e.type === 'manager.updated' && e.action === 'baked'));
  });

  it('3. POST /webhooks/plane validates JSON, event header, HMAC signature and ingests idempotently', async () => {
    const secret = 'plane-wh-secret-123';
    await client!.manager.planeConfigure({
      baseUrl: 'http://plane.local',
      workspaceSlug: 'union',
      apiToken: 'plane-tok',
      webhookSecret: secret,
    });

    // Invalid JSON -> 400
    const badJsonRes = await fetch(`${baseUrl}/webhooks/plane`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-plane-event': 'issue.create' },
      body: '{invalid-json',
    });
    assert.equal(badJsonRes.status, 400);

    // Missing event -> 400
    const noEventRes = await fetch(`${baseUrl}/webhooks/plane`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: { id: 'p-1', name: 'X' } }),
    });
    assert.equal(noEventRes.status, 400);

    // Invalid signature -> 401
    const payload = {
      action: 'create',
      data: {
        id: 'plane-iss-99',
        name: 'Webhook Created Issue',
        projectKey: 'GW',
        priority: 'high',
        state_detail: { name: 'In Progress', group: 'started' },
      },
    };
    const rawBody = JSON.stringify(payload);
    const badSigRes = await fetch(`${baseUrl}/webhooks/plane`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-plane-event': 'issue',
        'x-plane-signature': 'deadbeef',
      },
      body: rawBody,
    });
    assert.equal(badSigRes.status, 401);

    // Valid HMAC-SHA256 signature -> 200
    const sigHex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const okRes = await fetch(`${baseUrl}/webhooks/plane`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-plane-event': 'issue',
        'x-plane-signature': sigHex,
      },
      body: rawBody,
    });
    assert.equal(okRes.status, 200);
    const body = (await okRes.json()) as { ok: boolean; accepted: boolean; verified: boolean; identifier?: string };
    assert.equal(body.ok, true);
    assert.equal(body.accepted, true);
    assert.equal(body.verified, true);
    assert.equal(body.identifier, 'GW-3');

    // Idempotent replay -> deduplicated=true
    const replayRes = await fetch(`${baseUrl}/webhooks/plane`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-plane-event': 'issue',
        'x-plane-signature': `sha256=${sigHex}`,
      },
      body: rawBody,
    });
    assert.equal(replayRes.status, 200);
    const replayBody = (await replayRes.json()) as { deduplicated?: boolean };
    assert.equal(replayBody.deduplicated, true);
  });

  it('4. vault.switchVault tears down and re-initializes design and manager cleanly', async () => {
    const otherVault = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-dm-switch-vault-'));
    const otherProduct = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-dm-switch-prod-'));
    try {
      await client!.vault.switchVault({ path: otherVault, productRoot: otherProduct });
      const filesAfterSwitch = await client!.design.fileList();
      assert.equal(filesAfterSwitch.length, 0);
      const projectsAfterSwitch = await client!.manager.projectList();
      assert.equal(projectsAfterSwitch.length, 0);

      await client!.design.fileCreate({ id: 'file-v2', name: 'Vault 2 Design' });
      const v2MgrInfo = await client!.manager.info();
      assert.equal(path.resolve(v2MgrInfo.productRoot), path.resolve(otherProduct));

      // Switch back
      await client!.vault.switchVault({ path: vaultRoot, productRoot });
      const filesBack = await client!.design.fileList();
      assert.ok(filesBack.some((f) => f.id === 'file-gw-1'));
      assert.ok(!filesBack.some((f) => f.id === 'file-v2'));
    } finally {
      await client!.vault.switchVault({ path: vaultRoot, productRoot }).catch(() => {});
      await fs.rm(otherVault, { recursive: true, force: true });
      await fs.rm(otherProduct, { recursive: true, force: true });
    }
  });
});
