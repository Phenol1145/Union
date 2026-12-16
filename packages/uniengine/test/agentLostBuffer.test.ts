import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  UniGateway,
  UniGatewayClient,
  TelemetryCollector,
  GatewayClientError,
} from '../dist/index.js';

/**
 * Agent 会话丢失缓冲区（Lost Buffer）自证测试：
 * 归档（不可见）→ 恢复 → 过期物理删除 → 网关 agents.archive/listArchived/restore/purge 全链路
 */

describe('Agent Lost Buffer: TelemetryCollector 内核语义', () => {
  it('archiveSession → 默认列表不可见，listLostSessions 可见且带保留期', () => {
    const telemetry = new TelemetryCollector({ retentionMs: 60_000 });
    telemetry.registerSession({
      agentId: 'agent_lb_unit_01',
      agentTypeName: 'UnionAgent',
      displayName: '丢失缓冲区单元测试 #01',
      currentObjective: '验证归档语义',
    });

    assert.strictEqual(telemetry.archiveSession('agent_lb_unit_01'), true);
    const session = telemetry.getSession('agent_lb_unit_01')!;
    assert.strictEqual(session.status, 'LOST_BUFFER');
    assert.ok(session.archivedAt! > 0);

    // 默认遥测只返回未归档会话
    assert.ok(
      !telemetry.getAllSessions().some(s => s.agentId === 'agent_lb_unit_01' && s.status !== 'LOST_BUFFER')
    );
    assert.ok(!telemetry.listUnarchivedSessions().some(s => s.agentId === 'agent_lb_unit_01'));

    const lost = telemetry.listLostSessions();
    const item = lost.find(l => l.session.agentId === 'agent_lb_unit_01');
    assert.ok(item, '丢失缓冲区应包含归档会话');
    assert.ok(item.expireAt > Date.now());
    assert.strictEqual(item.session.status, 'LOST_BUFFER');

    // 重复归档 / 归档不存在 → false
    assert.strictEqual(telemetry.archiveSession('agent_lb_unit_01'), false);
    assert.strictEqual(telemetry.archiveSession('agent_不存在'), false);
  });

  it('restoreSession → 回填归档前状态并移出丢失缓冲区', () => {
    const telemetry = new TelemetryCollector({ retentionMs: 60_000 });
    telemetry.registerSession({
      agentId: 'agent_lb_unit_02',
      agentTypeName: 'UnionAgent',
      displayName: '恢复语义单元测试 #02',
    });
    telemetry.terminateSession('agent_lb_unit_02');

    assert.strictEqual(telemetry.archiveSession('agent_lb_unit_02'), true);
    assert.strictEqual(telemetry.restoreSession('agent_lb_unit_02'), true);

    const session = telemetry.getSession('agent_lb_unit_02')!;
    assert.strictEqual(session.status, 'TERMINATED', '恢复应回填归档前状态');
    assert.strictEqual(session.archivedAt, undefined);
    assert.strictEqual(telemetry.listLostSessions().length, 0);
    assert.strictEqual(telemetry.restoreSession('agent_lb_unit_02'), false);
    assert.strictEqual(telemetry.restoreSession('agent_不存在'), false);
  });

  it('purgeExpired(now) → 过期会话被物理删除，未过期保留', () => {
    const telemetry = new TelemetryCollector({ retentionMs: 1_000 });
    telemetry.registerSession({
      agentId: 'agent_lb_unit_03',
      agentTypeName: 'UnionAgent',
      displayName: '过期清理单元测试 #03',
    });
    telemetry.registerSession({
      agentId: 'agent_lb_unit_04',
      agentTypeName: 'UnionAgent',
      displayName: '长保留期单元测试 #04',
    });
    telemetry.archiveSession('agent_lb_unit_03', 1_000);
    telemetry.archiveSession('agent_lb_unit_04', 3600_000);

    // 未到期：不清理
    assert.strictEqual(telemetry.purgeExpired(Date.now() + 500), 0);
    assert.ok(telemetry.getSession('agent_lb_unit_03'));

    // 跨过短保留期：仅物理删除 03
    assert.strictEqual(telemetry.purgeExpired(Date.now() + 1_001), 1);
    assert.strictEqual(telemetry.getSession('agent_lb_unit_03'), undefined, '过期会话应被物理删除');
    assert.ok(telemetry.getSession('agent_lb_unit_04'), '未过期会话应保留');
    assert.strictEqual(telemetry.listLostSessions().length, 1);
  });
});

describe('Agent Lost Buffer: gateway.agents.* 全链路', () => {
  let tmpRoot: string;
  let gateway: UniGateway;
  let client: UniGatewayClient;

  before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unigw-lostbuffer-'));
    gateway = await UniGateway.createDefault({ vaultRoot: tmpRoot });
    client = UniGatewayClient.direct(gateway, { client: 'lost-buffer-test' });
  });

  after(async () => {
    await gateway.dispose();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('archive → 默认 getTelemetry 不可见 → listArchived 可见（含倒计时）→ restore 恢复', async () => {
    const dispatched = await client.agents.dispatch({
      typeName: 'UnionAgent',
      objective: '丢失缓冲区全链路验证',
    });
    const agentId = dispatched.agentId;

    const before = await client.agents.getTelemetry({});
    assert.ok(before.sessions!.some(s => s.agentId === agentId));

    const archived = await client.agents.archive({ agentId, retentionMs: 60_000 });
    assert.strictEqual(archived.ok, true);
    assert.ok(archived.expireAt! > Date.now());

    // 常规遥测不再返回归档会话；按 ID 精查同样视为不存在
    const after = await client.agents.getTelemetry({});
    assert.ok(!after.sessions!.some(s => s.agentId === agentId));
    assert.ok(after.global!.activeSessionCount >= 0);
    await assert.rejects(
      client.agents.getTelemetry({ agentId }),
      (e: unknown) => e instanceof GatewayClientError && e.code === 'NOT_FOUND'
    );

    // 丢失缓冲区视图：名称 / ID / 归档时间 / 剩余保护期
    const lost = await client.agents.listArchived({});
    const view = lost.sessions.find(s => s.agentId === agentId);
    assert.ok(view, 'listArchived 应包含归档会话');
    assert.strictEqual(view.displayName, dispatched.displayName);
    assert.strictEqual(view.status, 'LOST_BUFFER');
    assert.ok(view.archivedAt > 0);
    assert.ok(view.remainingMs > 0 && view.remainingMs <= 60_000);

    // 恢复：重新回到常规列表
    const restored = await client.agents.restore({ agentId });
    assert.strictEqual(restored.ok, true);
    const revived = await client.agents.getTelemetry({ agentId });
    assert.strictEqual(revived.sessions!.length, 1);
    assert.strictEqual(revived.sessions![0]!.agentId, agentId);
    assert.notStrictEqual(revived.sessions![0]!.status, 'LOST_BUFFER');

    assert.strictEqual((await client.agents.restore({ agentId: 'agent_不存在' })).ok, false);
    assert.strictEqual((await client.agents.archive({ agentId: 'agent_不存在' })).ok, false);
  });

  it('purge：过期自动清理 + 带 agentId 立即彻底销毁', async () => {
    const a = await client.agents.dispatch({ typeName: 'UnionAgent', objective: '到期自动清理' });
    const b = await client.agents.dispatch({ typeName: 'DesignWorker', objective: '手动立即销毁' });

    // a：1ms 保留期，随即过期；b：默认保留期
    await client.agents.archive({ agentId: a.agentId, retentionMs: 1 });
    await client.agents.archive({ agentId: b.agentId });
    await new Promise(resolve => setTimeout(resolve, 5));

    const purged = await client.agents.purge({});
    assert.ok(purged.purgedCount >= 1, '应清理至少 1 条过期会话');
    const afterAuto = await client.agents.listArchived({});
    assert.ok(!afterAuto.sessions.some(s => s.agentId === a.agentId), '过期会话应被物理删除');
    assert.ok(afterAuto.sessions.some(s => s.agentId === b.agentId), '未过期会话应保留');

    // 立即彻底销毁指定归档会话
    const destroyed = await client.agents.purge({ agentId: b.agentId });
    assert.strictEqual(destroyed.purgedCount, 1);
    const afterDestroy = await client.agents.listArchived({});
    assert.ok(!afterDestroy.sessions.some(s => s.agentId === b.agentId));
    assert.strictEqual((await client.agents.purge({ agentId: b.agentId })).purgedCount, 0);

    // 销毁后的会话不可再恢复
    assert.strictEqual((await client.agents.restore({ agentId: b.agentId })).ok, false);
  });
});
