import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DEMO_SEED_AGENT_IDS,
  GatewayClientError,
  UniGateway,
  UniGatewayClient,
  UsageLedger,
  buildLiveMetaTelemetry,
} from '../dist/index.js';

async function createTempVault(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'uniengine-live-telemetry-'));
}

describe('Live Telemetry from SessionMetaEngine + UsageLedger', () => {
  it('1. 过滤伪造演示会话 agent_union_default_01（列表与单查均不可见）', async () => {
    const vaultRoot = await createTempVault();
    const gateway = await UniGateway.createDefault({
      vaultRoot,
      kernelsDbPath: ':memory:',
      sessionMetaStepDelayMs: 25,
    });
    const client = UniGatewayClient.direct(gateway);

    try {
      assert.ok(DEMO_SEED_AGENT_IDS.has('agent_union_default_01'));

      // Fresh gateway should not leak hardcoded demo seed session
      const res = await client.agents.getTelemetry({});
      assert.ok(Array.isArray(res.sessions));
      assert.equal(
        res.sessions!.some((s) => s.agentId === 'agent_union_default_01'),
        false,
        'demo seed agent_union_default_01 must be excluded'
      );
      assert.equal(res.global!.totalSessionCount, 0);
      assert.equal(res.global!.activeSessionCount, 0);
      assert.equal(res.global!.totalTokens, 0);
      assert.equal(res.global!.tokensPerSec, 0);

      // Direct query by demo seed ID should return NOT_FOUND
      await assert.rejects(
        client.agents.getTelemetry({ agentId: 'agent_union_default_01' }),
        (e: unknown) => e instanceof GatewayClientError && e.code === 'NOT_FOUND'
      );
    } finally {
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });

  it('2. 真实 SessionMetaEngine 槽位 + 消息 + llm_usage_ledger 产出准确的 sessions、tokens、logs、ganttSpans 与 global 统计', async () => {
    const vaultRoot = await createTempVault();
    const gateway = await UniGateway.createDefault({
      vaultRoot,
      kernelsDbPath: ':memory:',
      sessionMetaStepDelayMs: 20,
    });
    const client = UniGatewayClient.direct(gateway);
    const engine = gateway.services.sessionMeta!;
    const db = gateway.services.kernels!.db;
    const ledger = new UsageLedger(db);

    try {
      const { slot } = engine.spawnSlot({
        name: 'Real Research Agent',
        spec: {
          model: {
            provider: 'deepseek',
            modelId: 'deepseek-reasoner',
            thinking: 'medium',
          },
        },
      });

      await engine.deliver(slot.slotId, {
        content: '请分析 UniEngine 遥测数据链路并输出诊断报告',
        urgency: 'turn',
        stepDelayMs: 20,
        awaitRun: true,
      });

      // Record real usage in llm_usage_ledger for this slot (within last 60s)
      const now = Date.now();
      ledger.recordUsage({
        ts: now - 5_000,
        slotId: slot.slotId,
        provider: 'deepseek',
        modelId: 'deepseek-reasoner',
        inputTokens: 1500,
        outputTokens: 600,
        totalTokens: 2100,
        source: 'live',
      });
      ledger.recordUsage({
        ts: now - 2_000,
        slotId: slot.slotId,
        provider: 'deepseek',
        modelId: 'deepseek-reasoner',
        inputTokens: 900,
        outputTokens: 300,
        totalTokens: 1200,
        source: 'live',
      });

      // Query all telemetry via gateway RPC
      const all = await client.agents.getTelemetry({});
      assert.equal(all.sessions!.length, 1);
      const view = all.sessions![0]!;

      assert.equal(view.agentId, slot.slotId);
      assert.equal(view.displayName, 'Real Research Agent');
      assert.equal(view.agentTypeName, 'deepseek/deepseek-reasoner');
      assert.equal(view.status, 'IDLE');
      assert.equal(view.currentObjective, '请分析 UniEngine 遥测数据链路并输出诊断报告');
      assert.deepEqual(view.totalTokens, { input: 2400, output: 900, total: 3300 });
      assert.ok(view.memoryBytesEst >= 4096);
      assert.ok(view.logs.length > 0, 'should contain real chronological log lines');
      assert.ok(
        view.logs.some((line) => line.includes('[用户]') && line.includes('请分析 UniEngine 遥测数据链路')),
        'logs should include real user message'
      );
      assert.ok(view.ganttSpanCount > 0, 'should produce real gantt spans');
      assert.equal(view.ganttSpans.length, view.ganttSpanCount);
      for (const span of view.ganttSpans) {
        assert.ok(typeof span.id === 'string' && span.id.length > 0);
        assert.ok(typeof span.track === 'string' && span.track.length > 0);
        assert.ok(typeof span.label === 'string' && span.label.length > 0);
        assert.ok(span.endMs >= span.startMs);
        assert.ok((span.durationMs ?? 0) >= 1);
      }

      // Global stats
      assert.equal(all.global!.totalSessionCount, 1);
      assert.equal(all.global!.activeSessionCount, 0);
      assert.equal(all.global!.totalTokens, 3300);
      assert.equal(all.global!.totalMemoryBytes, view.memoryBytesEst);
      // 3300 tokens / 60s = 55.0 tokens/sec
      assert.equal(all.global!.tokensPerSec, 55);

      // Single-agent lookup for a SessionMetaEngine slot (not in legacy TelemetryCollector)
      const single = await client.agents.getTelemetry({ agentId: slot.slotId });
      assert.equal(single.sessions!.length, 1);
      assert.equal(single.sessions![0]!.agentId, slot.slotId);
      assert.deepEqual(single.sessions![0]!.totalTokens, { input: 2400, output: 900, total: 3300 });
    } finally {
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });

  it('3. 已归档槽位从 agents.getTelemetry 排除，且按 agentId 查询返回 NOT_FOUND', async () => {
    const vaultRoot = await createTempVault();
    const gateway = await UniGateway.createDefault({
      vaultRoot,
      kernelsDbPath: ':memory:',
      sessionMetaStepDelayMs: 20,
    });
    const client = UniGatewayClient.direct(gateway);
    const engine = gateway.services.sessionMeta!;

    try {
      const { slot: activeSlot } = engine.spawnSlot({ name: 'Active Slot' });
      const { slot: archivedSlot } = engine.spawnSlot({ name: 'Archived Slot' });

      const before = await client.agents.getTelemetry({});
      assert.equal(before.sessions!.length, 2);

      // Archive one slot via gateway agents.archive
      const archiveRes = await client.agents.archive({ agentId: archivedSlot.slotId });
      assert.equal(archiveRes.ok, true);

      const after = await client.agents.getTelemetry({});
      assert.equal(after.sessions!.length, 1);
      assert.equal(after.sessions![0]!.agentId, activeSlot.slotId);
      assert.equal(after.global!.totalSessionCount, 1);

      await assert.rejects(
        client.agents.getTelemetry({ agentId: archivedSlot.slotId }),
        (e: unknown) => e instanceof GatewayClientError && e.code === 'NOT_FOUND'
      );
    } finally {
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });

  it('4. buildLiveMetaTelemetry 合并去重优先 sessionMeta，并按 lastActiveMs 降序与状态映射', async () => {
    const vaultRoot = await createTempVault();
    const gateway = await UniGateway.createDefault({
      vaultRoot,
      kernelsDbPath: ':memory:',
      sessionMetaStepDelayMs: 200,
    });
    const engine = gateway.services.sessionMeta!;
    const db = gateway.services.kernels!.db;

    try {
      const { slot: runningSlot } = engine.spawnSlot({ name: 'Busy Runner' });
      // Start running without awaiting completion
      const deliverPromise = engine.deliver(runningSlot.slotId, {
        content: '正在执行长耗时任务',
        urgency: 'turn',
        stepDelayMs: 200,
        awaitRun: false,
      });
      await deliverPromise;

      const merged = buildLiveMetaTelemetry({
        sessionMeta: engine,
        db,
        legacySessions: [
          {
            agentId: 'agent_union_default_01',
            agentTypeName: 'UnionAgent',
            displayName: 'Union 助手 #01',
            startedAtMs: 1000,
            lastActiveMs: 9_999_999_999_999,
            status: 'BUSY',
            currentObjective: 'Fake demo',
            totalTokens: { input: 3200, output: 1100, total: 4300 },
            memoryBytesEst: 1024,
            ganttSpanCount: 0,
            ganttSpans: [],
            fileChanges: [],
            logs: [],
          },
          {
            // Duplicate ID with sessionMeta -> sessionMeta should win
            agentId: runningSlot.slotId,
            agentTypeName: 'StaleLegacy',
            displayName: 'Stale Legacy Name',
            startedAtMs: 1000,
            lastActiveMs: 1000,
            status: 'IDLE',
            totalTokens: { input: 1, output: 1, total: 2 },
            memoryBytesEst: 1024,
            ganttSpanCount: 0,
            ganttSpans: [],
            fileChanges: [],
            logs: [],
          },
        ],
      });

      assert.equal(merged.sessions.length, 1);
      assert.equal(merged.sessions[0]!.agentId, runningSlot.slotId);
      assert.equal(merged.sessions[0]!.displayName, 'Busy Runner');
      assert.equal(merged.sessions[0]!.status, 'BUSY');
      assert.equal(merged.global.activeSessionCount, 1);
      assert.equal(merged.global.totalSessionCount, 1);

      // Stop running slot cleanly before dispose
      await engine.stop(runningSlot.slotId, { urgency: 'immediate' });
    } finally {
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });
});
