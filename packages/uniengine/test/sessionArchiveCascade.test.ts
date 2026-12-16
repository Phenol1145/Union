import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { UniGateway, UniGatewayClient } from '../dist/index.js';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createTempVault(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'uniengine-session-archive-cascade-'));
}

describe('SessionMetaEngine parent-to-child cascading silence & archive', () => {
  it('1. 归档父节点时级联立即停机/静默所有子孙节点，从 listSlots() 移除并全部写入 Lost Buffer', async () => {
    const vaultRoot = await createTempVault();
    const gateway = await UniGateway.createDefault({
      vaultRoot,
      kernelsDbPath: ':memory:',
      sessionMetaStepDelayMs: 120,
    });
    const engine = gateway.services.sessionMeta!;

    try {
      const { slot: root } = engine.spawnSlot({ name: 'Root Supervisor' });
      const { slot: childA } = engine.spawnSlot({ name: 'Child A', parentSlotId: root.slotId });
      const { slot: childB } = engine.spawnSlot({ name: 'Child B', parentSlotId: root.slotId });
      const { slot: grandChild } = engine.spawnSlot({ name: 'GrandChild A1', parentSlotId: childA.slotId });
      const { slot: unrelated } = engine.spawnSlot({ name: 'Unrelated Peer' });

      // 验证 collectDescendantSlotIds 能收集全部子孙节点
      const descendants = engine.collectDescendantSlotIds(root.slotId);
      assert.deepEqual(descendants, [childA.slotId, childB.slotId, grandChild.slotId]);

      // 启动 childA 和 grandChild 使其处于 RUNNING 状态
      const startChild = await engine.deliver(childA.slotId, {
        content: 'LONG_CHILD_WORK',
        urgency: 'turn',
        stepDelayMs: 300,
      });
      const startGrand = await engine.deliver(grandChild.slotId, {
        content: 'LONG_GRANDCHILD_WORK',
        urgency: 'turn',
        stepDelayMs: 300,
      });
      assert.equal(startChild.slot.status, 'RUNNING');
      assert.equal(startGrand.slot.status, 'RUNNING');

      await sleep(30);

      // 经 Gateway agents.archive 归档父节点
      const archiveResp = await gateway.handle({
        id: 'req-archive-cascade',
        ns: 'agents',
        method: 'archive',
        params: { agentId: root.slotId },
      });
      assert.equal(archiveResp.ok, true);
      const archiveResult = archiveResp.result as {
        ok: boolean;
        agentId: string;
        archivedSlotIds?: string[];
        expireAt?: number;
      };
      assert.equal(archiveResult.ok, true);
      assert.equal(archiveResult.agentId, root.slotId);
      assert.deepEqual(archiveResult.archivedSlotIds, [
        root.slotId,
        childA.slotId,
        childB.slotId,
        grandChild.slotId,
      ]);

      // 所有子树节点均已停机静默（status === 'IDLE'）且打上 archivedAt 时间戳
      for (const id of archiveResult.archivedSlotIds!) {
        const detail = engine.getSlot(id);
        assert.equal(detail.slot.status, 'IDLE', `Slot ${id} should be silenced to IDLE`);
        assert.ok(
          typeof detail.slot.archivedAt === 'number' && detail.slot.archivedAt > 0,
          `Slot ${id} should have archivedAt set`
        );
      }

      // 默认 listSlots() 不再包含任何已归档父子节点，仅保留无关节点
      const visibleSlots = engine.listSlots();
      assert.equal(visibleSlots.length, 1);
      assert.equal(visibleSlots[0].slot.slotId, unrelated.slotId);

      // includeArchived: true 仍可查询到全部 5 个槽位
      const allSlots = engine.listSlots({ includeArchived: true });
      assert.equal(allSlots.length, 5);

      // 所有级联归档节点均已进入 Lost Buffer（agents.listArchived 可见）
      const lostResp = await gateway.handle({
        id: 'req-list-archived',
        ns: 'agents',
        method: 'listArchived',
        params: {},
      });
      assert.equal(lostResp.ok, true);
      const lostSessions = (lostResp.result as { sessions: Array<{ agentId: string }> }).sessions;
      const lostIds = new Set(lostSessions.map((s) => s.agentId));
      for (const id of archiveResult.archivedSlotIds!) {
        assert.ok(lostIds.has(id), `Lost Buffer should contain archived slot ${id}`);
      }
      assert.ok(!lostIds.has(unrelated.slotId), 'Unrelated slot must not be in Lost Buffer');
    } finally {
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });

  it('2. restoreSlot 与 agents.restore 可将归档槽位恢复回 listSlots()', async () => {
    const vaultRoot = await createTempVault();
    const gateway = await UniGateway.createDefault({
      vaultRoot,
      kernelsDbPath: ':memory:',
      sessionMetaStepDelayMs: 50,
    });
    const engine = gateway.services.sessionMeta!;

    try {
      const { slot: parent } = engine.spawnSlot({ name: 'Parent Restore Target' });
      const { slot: child } = engine.spawnSlot({ name: 'Child Restore Target', parentSlotId: parent.slotId });

      const archiveResp = await gateway.handle({
        id: 'req-archive-2',
        ns: 'agents',
        method: 'archive',
        params: { agentId: parent.slotId },
      });
      assert.equal(archiveResp.ok, true);
      assert.equal(engine.listSlots().length, 0);

      // 未归档或不存在的 slot 调用 restoreSlot 返回 false
      assert.equal(engine.restoreSlot('slot_nonexistent'), false);

      // 经 Gateway agents.restore 恢复父槽位
      const restoreResp = await gateway.handle({
        id: 'req-restore-2',
        ns: 'agents',
        method: 'restore',
        params: { agentId: parent.slotId },
      });
      assert.equal(restoreResp.ok, true);
      const restoreResult = restoreResp.result as { ok: boolean; agentId: string };
      assert.equal(restoreResult.ok, true);

      const restoredDetail = engine.getSlot(parent.slotId);
      assert.equal(restoredDetail.slot.archivedAt, null);
      assert.equal(restoredDetail.slot.status, 'IDLE');

      const visibleAfterRestore = engine.listSlots();
      assert.equal(visibleAfterRestore.length, 1);
      assert.equal(visibleAfterRestore[0].slot.slotId, parent.slotId);

      // 子节点仍保持归档状态，直到单独恢复
      assert.ok(engine.getSlot(child.slotId).slot.archivedAt != null);

      // 再次对已恢复的 slot 调用 restoreSlot 返回 false
      assert.equal(engine.restoreSlot(parent.slotId), false);
    } finally {
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });
});
