import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  UniGateway,
  UniGatewayClient,
  AGENT_MEMORY_KIND,
  AGENT_MEMORY_GROUP_KIND,
  memoryAliasForId,
  topicGroupAliasFor,
  sessionGroupAliasFor,
} from '../dist/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';
import type { CommunicationMemoryEntry } from '../dist/index.js';

describe('Phase 3C — Communication & Memory 持久化至 DB Kernel + Pointer Kernel', () => {
  it('经 DbKernel 落盘后模拟 UniEngine 重启：db.queryMemory 100% 召回 + pointer.cypher / decompose / whereUsed 跨模态关联', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-mem-persist-'));
    const vaultRoot = path.join(tmpDir, 'vault');
    const kernelsDbPath = path.join(tmpDir, 'shared-kernels.db');
    await fs.mkdir(vaultRoot, { recursive: true });

    let m1Id = '';
    let m2Id = '';
    let m3Id = '';
    let m1PointerId = '';
    let mapNodeId = '';

    // ---------- 第一生命周期（写入 + 归档 + 跨模态复用 + 关闭） ----------
    const gateway1 = await UniGateway.createDefault({ vaultRoot, kernelsDbPath });
    const client1 = UniGatewayClient.direct(gateway1);
    try {
      const m1 = (await client1.db.writeMemory({
        senderId: 'agent_planner',
        receiverId: 'agent_coder',
        topic: 'Phase3C Design',
        content: 'Persist communication memory in DbKernel and index via PointerKernel.',
        visibility: 'peer',
        tags: ['phase3c', 'persistence'],
        metadata: { sessionId: 'sess-alpha' },
        expectation: { required: true, expectedKind: 'artifact', prompt: 'Deliver unit tests' },
      })) as CommunicationMemoryEntry;

      const m2 = (await client1.db.writeMemory({
        senderId: 'agent_coder',
        topic: 'Phase3C Design',
        content: 'Private working note under same topic and session.',
        visibility: 'private',
        metadata: { sessionId: 'sess-alpha' },
      })) as CommunicationMemoryEntry;

      const m3 = (await client1.db.writeMemory({
        senderId: 'agent_coder',
        topic: 'Ephemeral Scratch',
        content: 'Draft to archive into lost buffer before restart.',
        visibility: 'private',
      })) as CommunicationMemoryEntry;

      m1Id = m1.id;
      m2Id = m2.id;
      m3Id = m3.id;

      // 归档 m3 入丢失缓冲区
      const archRes = await client1.db.archiveMemory({ id: m3Id, retentionMs: 60_000 });
      assert.equal(archRes.ok, true);

      // 校验 Pointer Kernel 中的 agent.memory 与 agent.memory_group
      const m1Node = await client1.pointer.resolvePointer!({ idOrAlias: memoryAliasForId(m1Id) });
      assert.ok(m1Node);
      assert.equal(m1Node.kind, AGENT_MEMORY_KIND);
      assert.equal(m1Node.props.memoryId, m1Id);
      assert.equal(m1Node.props.sessionId, 'sess-alpha');
      m1PointerId = m1Node.id;

      // 原 UniPointer.uri 别名同样指向同一 Pointer ID
      const byLegacyUri = await client1.pointer.resolvePointer!({ idOrAlias: m1.pointer.uri });
      assert.equal(byLegacyUri?.id, m1PointerId);

      // 主题分组与会话分组均通过 compose 聚合 m1 与 m2
      const topicDecomp = await client1.pointer.decompose!({
        idOrAlias: topicGroupAliasFor('Phase3C Design'),
        depth: 1,
      });
      assert.equal(topicDecomp.root.kind, AGENT_MEMORY_GROUP_KIND);
      assert.equal(topicDecomp.members.length, 2);

      const sessionDecomp = await client1.pointer.decompose!({
        idOrAlias: sessionGroupAliasFor('sess-alpha'),
        depth: 1,
      });
      assert.equal(sessionDecomp.root.kind, AGENT_MEMORY_GROUP_KIND);
      assert.equal(sessionDecomp.members.length, 2);

      // 将 m1 跨模态复用到 map.note，验证 whereUsed 命中 topic group + session group + map.note
      const mapNode = await client1.pointer.compose!({
        kind: 'map.note',
        label: 'Architecture Decision Map Node',
        members: [m1PointerId],
      });
      mapNodeId = mapNode.id;

      const used = await client1.pointer.whereUsed!({ idOrAlias: m1PointerId });
      assert.equal(used.length, 3);
      assert.ok(used.some((n) => n.id === topicDecomp.root.id));
      assert.ok(used.some((n) => n.id === sessionDecomp.root.id));
      assert.ok(used.some((n) => n.id === mapNodeId));
    } finally {
      await gateway1.dispose();
    }

    // ---------- 第二生命周期（重启后复用同一 SQLite 文件） ----------
    const gateway2 = await UniGateway.createDefault({ vaultRoot, kernelsDbPath });
    const client2 = UniGatewayClient.direct(gateway2);
    try {
      // 1. db.queryMemory 100% 召回活跃记忆（按 ID / 全文 / 过滤）
      const recalled1 = (await client2.db.queryMemory({ id: m1Id })) as CommunicationMemoryEntry[];
      assert.equal(recalled1.length, 1);
      assert.equal(recalled1[0].topic, 'Phase3C Design');
      assert.equal(
        recalled1[0].content,
        'Persist communication memory in DbKernel and index via PointerKernel.'
      );
      assert.equal(recalled1[0].visibility, 'peer');
      assert.equal(recalled1[0].isGoalOrTodo, true);
      assert.deepEqual(recalled1[0].tags, ['phase3c', 'persistence']);
      assert.deepEqual(recalled1[0].metadata, { sessionId: 'sess-alpha' });

      const recalledByText = (await client2.db.queryMemory({
        textSearch: 'Phase3C Design',
      })) as CommunicationMemoryEntry[];
      assert.equal(recalledByText.length, 2);
      assert.deepEqual(
        recalledByText.map((e) => e.id).sort(),
        [m1Id, m2Id].sort()
      );

      // 2. 归档到丢失缓冲区的 m3 同样跨重启保留（常规查询不可见，LOST_BUFFER 列表可见）
      const m3Active = (await client2.db.queryMemory({ id: m3Id })) as CommunicationMemoryEntry[];
      assert.equal(m3Active.length, 0);
      const m3Lost = (await client2.db.queryMemory({
        filter: { status: 'LOST_BUFFER' },
      })) as CommunicationMemoryEntry[];
      assert.equal(m3Lost.length, 1);
      assert.equal(m3Lost[0].id, m3Id);
      assert.equal(gateway2.services.db!.listLostBuffer().length, 1);

      // 3. pointer.cypher 检索重启后仍然完整命中 agent.memory_group → agent.memory
      const cypherRows = await client2.pointer.cypher!<{
        groupLabel: string;
        memId: string;
        memProps: Record<string, unknown>;
      }>({
        query: `MATCH (g:agent.memory_group)-[:CONTAINS]->(m:agent.memory)
                WHERE g.label CONTAINS $kw
                RETURN g.label AS groupLabel, m.id AS memId, m.props AS memProps`,
        params: { kw: 'sess-alpha' },
      });
      assert.equal(cypherRows.length, 2);
      assert.ok(cypherRows.every((r) => r.groupLabel === 'Session: sess-alpha'));
      assert.ok(cypherRows.some((r) => r.memId === m1PointerId && r.memProps.memoryId === m1Id));

      // 跨模态 whereUsed 重启后依然完好
      const usedAfterRestart = await client2.pointer.whereUsed!({ idOrAlias: m1PointerId });
      assert.ok(usedAfterRestart.some((n) => n.id === mapNodeId));

      // 4. 在第二生命周期中恢复 m3、然后清理另一个过期归档记忆，验证持久化同步删除
      const restored = await gateway2.services.db!.restoreMemory(m3Id);
      assert.equal(restored.ok, true);
      assert.equal((await client2.db.queryMemory({ id: m3Id })).length, 1);

      const tempEntry = await gateway2.services.db!.writeMemory({
        senderId: 'agent_cleaner',
        topic: 'ToPurge',
        content: 'Will expire and be purged from DB + Pointer Kernel',
        visibility: 'private',
      });
      await gateway2.services.db!.archiveMemory(tempEntry.id, 1);
      const purgedCount = gateway2.services.db!.memory.purgeExpiredLostBuffer(Date.now() + 10_000);
      assert.equal(purgedCount, 1);
      assert.equal(
        await client2.pointer.resolvePointer!({ idOrAlias: memoryAliasForId(tempEntry.id) }),
        null
      );
      const remainingRows = await client2.pointer.sql!<{ cnt: number }>({
        sql: 'SELECT COUNT(1) AS cnt FROM agent_memories WHERE id = ?',
        params: [tempEntry.id],
      });
      assert.equal(Number(remainingRows[0].cnt), 0);
    } finally {
      await gateway2.dispose();
    }

    // ---------- 第三生命周期（验证 m3 恢复后的 ACTIVE 状态已落盘） ----------
    const gateway3 = await UniGateway.createDefault({ vaultRoot, kernelsDbPath });
    const client3 = UniGatewayClient.direct(gateway3);
    try {
      const m3AfterRestore = (await client3.db.queryMemory({ id: m3Id })) as CommunicationMemoryEntry[];
      assert.equal(m3AfterRestore.length, 1);
      assert.equal(m3AfterRestore[0].status, 'ACTIVE');
    } finally {
      await gateway3.dispose();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('vault.switchVault 切换 Vault 时按新 Vault 独立重建 DbMemoryPersistenceAdapter（记忆互不串库）', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-mem-switch-'));
    const vaultA = path.join(tmpDir, 'vaultA');
    const vaultB = path.join(tmpDir, 'vaultB');
    await fs.mkdir(vaultA, { recursive: true });
    await fs.mkdir(vaultB, { recursive: true });
    const registryPath = path.join(tmpDir, 'registry.json');

    const gateway = await UniGateway.createDefault({ vaultRoot: vaultA, registryPath });
    mountThinClientNamespaces(gateway);
    const client = UniGatewayClient.direct(gateway);

    try {
      await client.db.writeMemory({
        senderId: 'agent_a',
        topic: 'VaultA Secret',
        content: 'Only belongs to Vault A',
        visibility: 'private',
      });
      assert.equal((await client.db.queryMemory({ textSearch: 'VaultA' })).length, 1);

      // 切换到 Vault B
      await client.call('vault', 'switchVault', { path: vaultB });
      assert.equal((await client.db.queryMemory({ textSearch: 'VaultA' })).length, 0);

      await client.db.writeMemory({
        senderId: 'agent_b',
        topic: 'VaultB Note',
        content: 'Persisted into Vault B kernels.db',
        visibility: 'private',
      });
      assert.equal((await client.db.queryMemory({ textSearch: 'VaultB' })).length, 1);

      // 切回 Vault A：自动从 Vault A 的 kernels.db 水合历史记忆
      await client.call('vault', 'switchVault', { path: vaultA });
      assert.equal((await client.db.queryMemory({ textSearch: 'VaultA' })).length, 1);
      assert.equal((await client.db.queryMemory({ textSearch: 'VaultB' })).length, 0);
    } finally {
      await gateway.dispose();
      await new Promise((r) => setTimeout(r, 30));
      await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
