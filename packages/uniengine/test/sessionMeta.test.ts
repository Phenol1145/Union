import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  UniGateway,
  UniGatewayClient,
  SessionMetaEngine,
  SessionMetaError,
  AGENT_CONTEXT_CHUNK_KIND,
  AGENT_EPOCH_KIND,
  AGENT_SLOT_KIND,
  epochAliasFor,
  slotAliasFor,
} from '../dist/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createTempVault(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'uniengine-session-meta-'));
}

describe('Session Meta-Operations + Actor 监督树 + PID 0 Watchdog', () => {
  it('1. 静态边界断言：src/agents/sessionMeta.ts 零裸 node:fs 导入且零裸 fetch 调用', async () => {
    const filePath = path.join(pkgRoot, 'src', 'agents', 'sessionMeta.ts');
    const source = await fs.readFile(filePath, 'utf8');
    assert.ok(
      !/from\s+['"]node:fs(?:\/promises)?['"]|require\(['"]node:fs/.test(source),
      'sessionMeta.ts 不得直接导入 node:fs 或 node:fs/promises'
    );
    assert.ok(
      !/\b(?:globalThis\.)?fetch\s*\(/.test(source),
      'sessionMeta.ts 不得直接调用裸 fetch，外网请求必须经 WebKernel'
    );
  });

  it('2. 3 级 deliver（immediate 立刻打断 / step 中途 steer 截断旧步 / turn 轮末执行）与 3 级 stop 精准验证', async () => {
    const vaultRoot = await createTempVault();
    const gateway = await UniGateway.createDefault({
      vaultRoot,
      kernelsDbPath: ':memory:',
      sessionMetaStepDelayMs: 60,
    });
    const engine = gateway.services.sessionMeta!;

    try {
      // --- 2a. immediate 立刻打断 ---
      const { slot: sImm } = engine.spawnSlot({ name: 'Imm Test' });
      const started = await engine.deliver(sImm.slotId, {
        content: 'LONG_OLD_TASK',
        urgency: 'turn',
        stepDelayMs: 180,
      });
      assert.equal(started.disposition, 'started');
      assert.equal(started.slot.status, 'RUNNING');

      await sleep(30); // OLD_TASK 正处于 thinking 步中
      const t0 = Date.now();
      const preempt = await engine.deliver(sImm.slotId, {
        content: 'URGENT_NEW_TASK',
        urgency: 'immediate',
        stepDelayMs: 25,
      });
      assert.equal(preempt.disposition, 'preempted_immediate');
      const detailImm = await engine.waitForIdle(sImm.slotId);
      const elapsed = Date.now() - t0;
      assert.ok(elapsed < 450, `immediate 应迅速中止旧步骤并完成新任务，实测 ${elapsed}ms`);

      const msgsImm = detailImm.activeEpoch.messages;
      assert.ok(
        msgsImm.some((m) => m.aborted === true && m.content.includes('[aborted by immediate delivery]')),
        '应记录 [aborted by immediate delivery] 中断标记'
      );
      assert.ok(
        !msgsImm.some((m) => m.step === 'responding' && m.content.includes('LONG_OLD_TASK')),
        '旧任务不应跑完 responding'
      );
      assert.ok(
        msgsImm.some((m) => m.step === 'responding' && m.content.includes('URGENT_NEW_TASK')),
        '紧急新指令应完成 responding'
      );

      // --- 2b. step (steer) 步末截断剩余旧步骤 ---
      const { slot: sStep } = engine.spawnSlot({ name: 'Step Steer Test' });
      await engine.deliver(sStep.slotId, {
        content: 'INITIAL_PLAN',
        urgency: 'turn',
        stepDelayMs: 70,
      });
      await sleep(25); // INITIAL_PLAN 正在执行 Step 1 (thinking)
      const steered = await engine.deliver(sStep.slotId, {
        content: 'STEERED_DIRECTION',
        urgency: 'step',
        stepDelayMs: 25,
      });
      assert.equal(steered.disposition, 'queued_step');
      const detailStep = await engine.waitForIdle(sStep.slotId);
      const msgsStep = detailStep.activeEpoch.messages;

      // INITIAL_PLAN 应完成 thinking，但被 steer 截断，绝不执行 INITIAL_PLAN 的 tool_call / responding
      assert.ok(
        msgsStep.some((m) => m.step === 'thinking' && m.content.includes('INITIAL_PLAN')),
        '旧任务当前正在运行的 thinking 步骤应完整收尾'
      );
      assert.ok(
        !msgsStep.some((m) => m.step === 'tool_call' && m.content.includes('INITIAL_PLAN')),
        'step/steer 应截断旧任务剩余的 tool_call 步骤'
      );
      assert.ok(
        !msgsStep.some((m) => m.step === 'responding' && m.content.includes('INITIAL_PLAN')),
        'step/steer 应截断旧任务剩余的 responding 步骤'
      );
      assert.ok(
        msgsStep.some((m) => m.role === 'steer' && m.content.includes('STEERED_DIRECTION')),
        '应注入 steer 转向消息'
      );
      assert.ok(
        msgsStep.some((m) => m.step === 'responding' && m.content.includes('STEERED_DIRECTION')),
        '转向后的新指令应完整执行完毕'
      );

      // --- 2c. turn (followUp) 等整轮结束后自动接续 ---
      const { slot: sTurn } = engine.spawnSlot({ name: 'Turn FollowUp Test' });
      await engine.deliver(sTurn.slotId, {
        content: 'FIRST_TURN',
        urgency: 'turn',
        stepDelayMs: 35,
      });
      await sleep(15);
      const queued = await engine.deliver(sTurn.slotId, {
        content: 'SECOND_TURN',
        urgency: 'turn',
        stepDelayMs: 25,
      });
      assert.equal(queued.disposition, 'queued_turn');
      const detailTurn = await engine.waitForIdle(sTurn.slotId);
      const msgsTurn = detailTurn.activeEpoch.messages;
      const firstRespIdx = msgsTurn.findIndex(
        (m) => m.step === 'responding' && m.content.includes('FIRST_TURN')
      );
      const secondUserIdx = msgsTurn.findIndex(
        (m) => m.role === 'user' && m.content.includes('SECOND_TURN')
      );
      const secondRespIdx = msgsTurn.findIndex(
        (m) => m.step === 'responding' && m.content.includes('SECOND_TURN')
      );
      assert.ok(firstRespIdx >= 0 && secondUserIdx > firstRespIdx && secondRespIdx > secondUserIdx);

      // --- 2d. 3 级 stop 验证：immediate / step / turn ---
      const { slot: sStop1 } = engine.spawnSlot({ name: 'Stop Immediate' });
      await engine.deliver(sStop1.slotId, { content: 'STOP_IMM_JOB', urgency: 'turn', stepDelayMs: 200 });
      await sleep(20);
      const stopImmRes = await engine.stop(sStop1.slotId, { urgency: 'immediate', reason: 'emergency' });
      assert.equal(stopImmRes.wasRunning, true);
      assert.equal(stopImmRes.status, 'IDLE');
      assert.ok(stopImmRes.activeEpoch.messages.some((m) => m.content.includes('[aborted by immediate stop]')));

      const { slot: sStop2 } = engine.spawnSlot({ name: 'Stop Step' });
      await engine.deliver(sStop2.slotId, { content: 'STOP_STEP_JOB', urgency: 'turn', stepDelayMs: 50 });
      await sleep(15); // thinking 步运行中
      const stopStepRes = await engine.stop(sStop2.slotId, { urgency: 'step', reason: 'pause_after_step' });
      assert.equal(stopStepRes.status, 'IDLE');
      assert.ok(
        stopStepRes.activeEpoch.messages.some((m) => m.step === 'thinking' && m.content.includes('STOP_STEP_JOB'))
      );
      assert.ok(
        !stopStepRes.activeEpoch.messages.some((m) => m.step === 'tool_call' && m.content.includes('STOP_STEP_JOB'))
      );
      assert.ok(
        stopStepRes.activeEpoch.messages.some((m) => m.content.includes('[checkpoint: stopped at step boundary'))
      );

      const { slot: sStop3 } = engine.spawnSlot({ name: 'Stop Turn' });
      await engine.deliver(sStop3.slotId, { content: 'STOP_TURN_FIRST', urgency: 'turn', stepDelayMs: 30 });
      await sleep(10);
      await engine.deliver(sStop3.slotId, { content: 'STOP_TURN_SHOULD_NOT_RUN', urgency: 'turn', stepDelayMs: 20 });
      const stopTurnRes = await engine.stop(sStop3.slotId, { urgency: 'turn', reason: 'end_of_turn' });
      assert.equal(stopTurnRes.status, 'IDLE');
      assert.ok(
        stopTurnRes.activeEpoch.messages.some((m) => m.step === 'responding' && m.content.includes('STOP_TURN_FIRST')),
        'turn 停机应让当前整轮自然收尾'
      );
      assert.ok(
        !stopTurnRes.activeEpoch.messages.some((m) => m.content.includes('STOP_TURN_SHOULD_NOT_RUN')),
        'turn 停机后不应消费后续 turnQueue'
      );
    } finally {
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });

  it('3. 完整 transform 流水线：运行中停机 + 过渡锁邮箱缓冲不丢 + compact 三策略 + SUPERSEDES 边 + pointer_fold 可 decompose 召回', async () => {
    const vaultRoot = await createTempVault();
    const gateway = await UniGateway.createDefault({
      vaultRoot,
      kernelsDbPath: ':memory:',
      sessionMetaStepDelayMs: 40,
    });
    const engine = gateway.services.sessionMeta!;
    const kernels = gateway.services.kernels!;

    try {
      const { slot, epoch: ep1 } = engine.spawnSlot({
        name: 'Transform Target',
        spec: {
          model: { provider: 'deepseek', modelId: 'deepseek-chat', thinking: 'off' },
          env: { skills: ['base'], plugins: ['p1'], mcpServers: ['uni-mcp'], tools: ['vault_read'] },
        },
      });

      // 先跑一轮建立历史消息
      await engine.deliver(slot.slotId, {
        content: 'HISTORICAL_FACT_ALPHA',
        urgency: 'turn',
        stepDelayMs: 20,
        awaitRun: true,
      });

      // 验证独立 compact 的三种策略（identity / agentic / pointer_fold）
      const cIdentity = engine.compact(ep1.epochId, { strategy: 'identity' });
      assert.equal(cIdentity.droppedCount, 0);
      assert.equal(cIdentity.seedMessages.length, engine.getSlot(slot.slotId).activeEpoch.messages.length);

      const cAgentic = engine.compact(slot.slotId, { strategy: 'agentic', instructions: '保留核心结论' });
      assert.ok(cAgentic.droppedCount > 0);
      assert.ok(cAgentic.summary.includes('保留核心结论'));

      // 启动一轮较慢的执行，在运行中发起 transform（pointer_fold），同时向 TRANSITIONING 中的 Slot 投递新消息
      await engine.deliver(slot.slotId, {
        content: 'MID_FLIGHT_WORK',
        urgency: 'turn',
        stepDelayMs: 80,
      });
      await sleep(15);

      const txPromise = engine.transform(slot.slotId, {
        specPatch: {
          model: { provider: 'deepseek', modelId: 'deepseek-reasoner', thinking: 'high' },
          env: { tools: ['vault_read', 'ptc_execute'] },
        },
        stopUrgency: 'step',
        compactStrategy: 'pointer_fold',
        compactInstructions: '折叠旧纪元上下文至 Pointer',
      });

      // 此时 Slot 必然处于 TRANSITIONING 过渡锁状态；立即投递一条消息，必须进入 mailbox 不丢！
      const buffered = await engine.deliver(slot.slotId, {
        content: 'ARRIVED_DURING_TRANSITION',
        urgency: 'turn',
        stepDelayMs: 20,
      });
      assert.equal(buffered.disposition, 'buffered_mailbox');
      assert.equal(buffered.slot.status, 'TRANSITIONING');

      const txRes = await txPromise;
      assert.equal(txRes.previousEpoch.epochId, ep1.epochId);
      assert.equal(txRes.previousEpoch.archived, true);
      assert.equal(txRes.activeEpoch.epochNumber, 2);
      assert.equal(txRes.activeEpoch.spec.model.modelId, 'deepseek-reasoner');
      assert.equal(txRes.activeEpoch.spec.model.thinking, 'high');
      assert.equal(txRes.drainedMailboxCount, 1);

      // 等待被排空的 mailbox 消息在 Epoch #2 上完整执行完毕
      const afterDetail = await engine.waitForIdle(slot.slotId);
      assert.equal(afterDetail.slot.activeEpochId, txRes.activeEpoch.epochId);
      assert.equal(afterDetail.slot.mailbox.length, 0);
      assert.equal(afterDetail.archivedEpochs.length, 1);
      assert.ok(
        afterDetail.activeEpoch.messages.some(
          (m) => m.step === 'responding' && m.content.includes('ARRIVED_DURING_TRANSITION')
        ),
        '过渡期进入 mailbox 的消息应自动排空并在新 Epoch #2 上完整执行'
      );

      // Pointer Kernel 校验：SUPERSEDES 边
      const newEpochPtr = kernels.pointer.resolve(epochAliasFor(txRes.activeEpoch.epochId));
      const oldEpochPtr = kernels.pointer.resolve(epochAliasFor(ep1.epochId));
      assert.ok(newEpochPtr && newEpochPtr.kind === AGENT_EPOCH_KIND);
      assert.ok(oldEpochPtr && oldEpochPtr.kind === AGENT_EPOCH_KIND);
      const supersedesRows = kernels.db.cypher<{ dstId: string }>(
        `MATCH (n {id: $newId})-[:SUPERSEDES]->(o) RETURN o.id AS dstId`,
        { newId: newEpochPtr!.id }
      );
      assert.equal(supersedesRows.length, 1);
      assert.equal(supersedesRows[0].dstId, oldEpochPtr!.id);

      // Pointer Kernel 校验：pointer_fold 产生的 agent.context_chunk 指针可随时 decompose 召回原文
      assert.ok(
        txRes.compact.preservedPointers.length >= 1,
        'pointer_fold 应产生至少一个 agent.context_chunk 指针'
      );
      const chunkPtrId = txRes.compact.preservedPointers[0];
      assert.ok(chunkPtrId.startsWith('ptr:'));
      assert.ok(
        txRes.activeEpoch.messages[0].content.includes(chunkPtrId),
        'SeedContext 应嵌入可召回的 ptr:... 指针'
      );

      const decomposed = kernels.pointer.decompose(chunkPtrId, { depth: 1 });
      assert.equal(decomposed.root.kind, AGENT_CONTEXT_CHUNK_KIND);
      assert.ok(decomposed.members.length >= 1);
      assert.ok(
        decomposed.members.some((m) => String(m.node.props.content ?? '').includes('HISTORICAL_FACT_ALPHA')),
        'pointer.decompose 应无损召回被折叠的历史消息原文'
      );
    } finally {
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });

  it('4. 权限校验：actor="self" 未审批提权拦截 (APPROVAL_REQUIRED)，approved=true 放行', async () => {
    const vaultRoot = await createTempVault();
    const gateway = await UniGateway.createDefault({
      vaultRoot,
      kernelsDbPath: ':memory:',
    });
    const client = new UniGatewayClient((req) => gateway.handle(req));

    try {
      const { slot } = await client.agents.metaSpawnSlot({
        name: 'Guarded Slot',
        spec: {
          model: { provider: 'deepseek', modelId: 'deepseek-chat', thinking: 'off' },
          env: { skills: ['base'], plugins: [], mcpServers: [], tools: ['vault_read'] },
        },
      });

      // self 尝试扩充 tools（未审批）→ 直接通过 engine 抛 SessionMetaError('APPROVAL_REQUIRED')
      await assert.rejects(
        () =>
          gateway.services.sessionMeta!.transform(slot.slotId, {
            specPatch: { env: { tools: ['vault_read', 'ptc_execute'] } },
            actor: 'self',
          }),
        (err: unknown) => err instanceof SessionMetaError && err.code === 'APPROVAL_REQUIRED'
      );

      // 经 Gateway RPC 尝试更换模型（未审批）→ FORBIDDEN + APPROVAL_REQUIRED
      await assert.rejects(
        () =>
          client.agents.metaTransform({
            slotId: slot.slotId,
            specPatch: { model: { modelId: 'deepseek-reasoner' } },
            actor: 'self',
            approved: false,
          }),
        (err: unknown) =>
          err instanceof Error && err.message.includes('APPROVAL_REQUIRED')
      );

      // 显式审批 approved: true → 放行成功
      const approvedRes = await client.agents.metaTransform({
        slotId: slot.slotId,
        specPatch: {
          model: { modelId: 'deepseek-reasoner' },
          env: { tools: ['vault_read', 'ptc_execute'] },
        },
        actor: 'self',
        approved: true,
      });
      assert.equal(approvedRes.activeEpoch.epochNumber, 2);
      assert.equal(approvedRes.activeEpoch.spec.model.modelId, 'deepseek-reasoner');
      assert.deepEqual(approvedRes.activeEpoch.spec.env.tools, ['vault_read', 'ptc_execute']);
    } finally {
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });

  it('5. fork 独立复制：支持活跃会话与历史归档 Epoch，原会话不变且写入 FORKED_FROM 边', async () => {
    const vaultRoot = await createTempVault();
    const gateway = await UniGateway.createDefault({
      vaultRoot,
      kernelsDbPath: ':memory:',
      sessionMetaStepDelayMs: 15,
    });
    const engine = gateway.services.sessionMeta!;
    const kernels = gateway.services.kernels!;

    try {
      const { slot: orig, epoch: ep1 } = engine.spawnSlot({
        name: 'Original Research',
        initialMessages: [{ role: 'user', content: 'Epoch1 原始假设' }],
      });
      const tx = await engine.transform(orig.slotId, {
        specPatch: { model: { modelId: 'deepseek-chat' } },
        compactStrategy: 'identity',
      });
      const ep2 = tx.activeEpoch;
      await engine.deliver(orig.slotId, {
        content: 'Epoch2 新增探索',
        urgency: 'turn',
        stepDelayMs: 15,
        awaitRun: true,
      });

      const origSnapshotBefore = engine.getSlot(orig.slotId);

      // 5a. 从活跃 Slot fork
      const forkFromActive = engine.fork(orig.slotId, {
        name: 'Fork From Active',
        compactStrategy: 'agentic',
      });
      assert.notEqual(forkFromActive.slot.slotId, orig.slotId);
      assert.equal(forkFromActive.epoch.epochNumber, 1);
      assert.equal(forkFromActive.sourceEpochId, ep2.epochId);

      // 5b. 从已归档历史 Epoch #1 fork
      const forkFromArchived = engine.fork(ep1.epochId, {
        name: 'Fork From Archived Ep1',
        parentSlotId: orig.slotId,
        compactStrategy: 'identity',
      });
      assert.equal(forkFromArchived.sourceEpochId, ep1.epochId);
      assert.equal(forkFromArchived.slot.parentSlotId, orig.slotId);
      assert.ok(forkFromArchived.epoch.messages.some((m) => m.content.includes('Epoch1 原始假设')));

      // 原会话丝毫未受影响
      const origSnapshotAfter = engine.getSlot(orig.slotId);
      assert.equal(origSnapshotAfter.slot.activeEpochId, origSnapshotBefore.slot.activeEpochId);
      assert.equal(
        origSnapshotAfter.activeEpoch.messages.length,
        origSnapshotBefore.activeEpoch.messages.length
      );

      // Pointer Kernel 校验 FORKED_FROM 边
      const forkedPtr = kernels.pointer.resolve(epochAliasFor(forkFromArchived.epoch.epochId));
      const ep1Ptr = kernels.pointer.resolve(epochAliasFor(ep1.epochId));
      assert.ok(forkedPtr && ep1Ptr);
      const forkEdges = kernels.db.cypher<{ dstId: string }>(
        `MATCH (f {id: $fid})-[:FORKED_FROM]->(src) RETURN src.id AS dstId`,
        { fid: forkedPtr!.id }
      );
      assert.equal(forkEdges.length, 1);
      assert.equal(forkEdges[0].dstId, ep1Ptr!.id);
    } finally {
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });

  it('6. Actor 父子监督恢复 & 限流熔断 + PID 0 检修/回滚 + 重启 UniGateway 100% 持久化召回 + WebKernel 接入', async () => {
    const vaultRoot = await createTempVault();
    const dbPath = path.join(vaultRoot, '.unimap', 'kernels.db');
    let webCalls = 0;

    const gateway1 = await UniGateway.createDefault({
      vaultRoot,
      kernelsDbPath: dbPath,
      sessionMetaStepDelayMs: 15,
      webPolicy: {
        transport: async () => {
          webCalls += 1;
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: 'WebKernel Mock LLM Reply OK' } }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        },
      },
    });
    mountThinClientNamespaces(gateway1);

    let parentSlotId = '';
    let childSlotId = '';
    let childEpoch1Id = '';

    try {
      const engine1 = gateway1.services.sessionMeta!;
      const kernels1 = gateway1.services.kernels!;

      // 建立父子 Actor 监督树（maxRestarts = 1）
      const { slot: parent } = engine1.spawnSlot({ name: 'Supervisor Parent' });
      const { slot: child, epoch: childEp1 } = engine1.spawnSlot({
        name: 'Supervised Child',
        parentSlotId: parent.slotId,
        spec: {
          model: { provider: 'deepseek', modelId: 'deepseek-chat', thinking: 'medium' },
          env: { skills: ['union-micro-kernel'], plugins: ['p-extra'], mcpServers: ['uni-mcp'], tools: ['vault_read', 'ptc_execute'] },
        },
        initialMessages: [{ role: 'user', content: 'HEALTHY_EPOCH1_SEED' }],
        restartPolicy: { strategy: 'one_for_one', maxRestarts: 1, windowMs: 60_000 },
      });
      parentSlotId = parent.slotId;
      childSlotId = child.slotId;
      childEpoch1Id = childEp1.epochId;

      // 校验 Pointer Kernel SUPERVISES 边
      const parentPtr = kernels1.pointer.resolve(slotAliasFor(parent.slotId));
      const childPtr = kernels1.pointer.resolve(slotAliasFor(child.slotId));
      assert.ok(parentPtr && parentPtr.kind === AGENT_SLOT_KIND);
      assert.ok(childPtr && childPtr.kind === AGENT_SLOT_KIND);
      const supEdges = kernels1.db.cypher<{ dstId: string }>(
        `MATCH (p {id: $pid})-[:SUPERVISES]->(c) RETURN c.id AS dstId`,
        { pid: parentPtr!.id }
      );
      assert.equal(supEdges.length, 1);
      assert.equal(supEdges[0].dstId, childPtr!.id);

      // 可选 WebKernel 真实通道验证（走注入 transport，零裸 fetch）
      await engine1.deliver(parent.slotId, {
        content: '测试 WebKernel LLM',
        urgency: 'turn',
        stepDelayMs: 5,
        awaitRun: true,
        llmConfig: { baseUrl: 'https://api.deepseek.test/v1', apiKey: 'test-key' },
      });
      assert.equal(webCalls, 1);
      assert.ok(
        engine1.getSlot(parent.slotId).activeEpoch.messages.some((m) =>
          m.content.includes('WebKernel Mock LLM Reply OK')
        )
      );

      // 第 1 次崩溃：在 maxRestarts=1 限流内，监督器自动重启为 Epoch #2 并通知父进程
      const crash1 = await engine1.simulateCrash(child.slotId, { reason: 'transient_oom' });
      assert.equal(crash1.action, 'auto_restarted');
      assert.equal(crash1.parentNotified, true);
      assert.equal(crash1.slot.status, 'IDLE');
      assert.equal(crash1.activeEpoch.epochNumber, 2);
      assert.equal(crash1.restartCountInWindow, 1);

      // 第 2 次崩溃：超过 maxRestarts=1 限流 → 熔断保持 CRASHED，通知父进程语义决策
      const crash2 = await engine1.simulateCrash(child.slotId, { reason: 'persistent_panic' });
      assert.equal(crash2.action, 'limit_exceeded');
      assert.equal(crash2.slot.status, 'CRASHED');
      assert.equal(crash2.parentNotified, true);

      const parentDetail = engine1.getSlot(parent.slotId);
      assert.ok(
        parentDetail.activeEpoch.messages.some(
          (m) => m.role === 'exit' && m.content.includes('EXIT(childSlotId=')
        ),
        '父进程应收到结构化 EXIT 信号'
      );
      assert.ok(
        parentDetail.activeEpoch.messages.some(
          (m) => m.role === 'exit' && m.content.includes('重启超限')
        ),
        '父进程应收到重启超限的语义决策通知'
      );

      // PID 0 状态应准确检测出 1 个崩溃 Slot
      const pid0Before = engine1.pid0Status();
      assert.equal(pid0Before.healthy, false);
      assert.equal(pid0Before.crashedSlots, 1);
      assert.deepEqual(pid0Before.crashedSlotIds, [child.slotId]);

      // PID 0 回滚至归档健康 Epoch #1
      const rollbackRes = await engine1.pid0Repair(child.slotId, { action: 'rollback' });
      assert.equal(rollbackRes.ok, true);
      assert.equal(rollbackRes.slot.status, 'IDLE');
      assert.equal(rollbackRes.rolledBackToEpochId, childEpoch1Id);
      assert.equal(rollbackRes.activeEpoch.epochNumber, 3);
      assert.ok(
        rollbackRes.activeEpoch.messages.some((m) => m.content.includes('HEALTHY_EPOCH1_SEED'))
      );

      // PID 0 重置安全环境
      const resetRes = await engine1.pid0Repair(child.slotId, { action: 'reset_env' });
      assert.equal(resetRes.slot.status, 'IDLE');
      assert.deepEqual(resetRes.activeEpoch.spec.env.tools, ['read_only_inspect']);
      assert.equal(resetRes.activeEpoch.epochNumber, 4);

      assert.equal(engine1.pid0Status().healthy, true);
    } finally {
      await gateway1.dispose();
    }

    // 重启 UniGateway（重新打开同一 SQLite dbPath），验证 100% 持久化召回！
    const gateway2 = await UniGateway.createDefault({
      vaultRoot,
      kernelsDbPath: dbPath,
    });
    try {
      const client2 = new UniGatewayClient((req) => gateway2.handle(req));
      const { slots } = await client2.agents.metaListSlots();
      assert.equal(slots.length, 2);

      const childDetail2 = await client2.agents.metaGetSlot({ slotId: childSlotId });
      assert.equal(childDetail2.slot.name, 'Supervised Child');
      assert.equal(childDetail2.slot.parentSlotId, parentSlotId);
      assert.equal(childDetail2.slot.status, 'IDLE');
      assert.equal(childDetail2.activeEpoch.epochNumber, 4);
      assert.equal(childDetail2.archivedEpochs.length, 3);
      assert.ok(childDetail2.supervisionEvents.some((e) => e.kind === 'AUTO_RESTART'));
      assert.ok(childDetail2.supervisionEvents.some((e) => e.kind === 'RESTART_LIMIT_EXCEEDED'));
      assert.ok(childDetail2.supervisionEvents.some((e) => e.kind === 'PID0_REPAIR'));

      const parentDetail2 = await client2.agents.metaGetSlot({ slotId: parentSlotId });
      assert.equal(parentDetail2.childSlots.length, 1);
      assert.equal(parentDetail2.childSlots[0].slotId, childSlotId);
      assert.ok(parentDetail2.activeEpoch.messages.some((m) => m.role === 'exit'));
    } finally {
      await gateway2.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });

  it('7. 元操作浏览器与剪裁/区间压缩/定点分叉/恢复 (agents.sessions.* + metaTrim + metaCompactRange + metaForkAt)', async () => {
    const vaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uniengine-metaops-'));
    const dbPath = path.join(vaultRoot, 'metaops.sqlite');
    const gateway = await UniGateway.createDefault({
      vaultRoot,
      kernelsDbPath: dbPath,
    });
    const client = new UniGatewayClient((req) => gateway.handle(req));

    try {
      // 创建根会话与子会话，含多条初始消息
      const root = await client.agents.metaSpawnSlot({
        name: 'Research Root',
        spec: { model: { provider: 'deepseek', modelId: 'deepseek-reasoner', thinking: 'high' } },
        initialMessages: [
          { role: 'user', content: '调研 pi-agent /resume 会话浏览器设计' },
          { role: 'assistant', content: 'pi-agent 采用按树分组的可搜索会话列表，支持 /fork 与 /compact' },
          { role: 'user', content: '第二轮：设计无损剪裁与区间压缩策略' },
          { role: 'assistant', content: '剪裁与压缩均生成新 Epoch 并经 SUPERSEDES 边保留旧 Epoch' },
          { role: 'user', content: '第三轮：增加干跑预览与恢复归档' },
        ],
      });
      const child = await client.agents.metaSpawnSlot({
        name: 'Sub Worker',
        parentSlotId: root.slot.slotId,
        spec: { model: { provider: 'openai', modelId: 'gpt-4o-mini', thinking: 'off' } },
        initialMessages: [{ role: 'user', content: '子任务：验证 CLI 输出' }],
      });

      // 1. agents.sessions.list: 全量、搜索、层级与分页
      const allList = await client.agents.sessions.list({ includeArchived: true, limit: 10 });
      assert.equal(allList.total, 2);
      assert.equal(allList.sessions.length, 2);
      assert.equal(allList.nextCursor, null);
      const childRow = allList.sessions.find((s) => s.slotId === child.slot.slotId);
      assert.ok(childRow);
      assert.equal(childRow.parentSlotId, root.slot.slotId);
      assert.equal(childRow.rootSlotId, root.slot.slotId);
      assert.equal(childRow.depth, 1);
      assert.equal(childRow.modelLabel, 'openai/gpt-4o-mini');
      assert.ok(childRow.lastMessagePreview.includes('CLI'));
      assert.ok(childRow.totalTokensEstimate > 0);

      const searched = await client.agents.sessions.list({ query: 'pi-agent' });
      assert.equal(searched.total, 1);
      assert.equal(searched.sessions[0].slotId, root.slot.slotId);

      const page1 = await client.agents.sessions.list({ limit: 1 });
      assert.equal(page1.sessions.length, 1);
      assert.equal(page1.nextCursor, '1');
      const page2 = await client.agents.sessions.list({ limit: 1, cursor: page1.nextCursor! });
      assert.equal(page2.sessions.length, 1);
      assert.equal(page2.nextCursor, null);

      // 2. agents.sessions.get: 按 slotId 读取消息时间轴与 token 估算
      const detail = await client.agents.sessions.get({ slotId: root.slot.slotId });
      assert.equal(detail.isActiveEpoch, true);
      assert.equal(detail.messages.length, 5);
      assert.ok(detail.totalTokensEstimate > 0);
      const msg1 = detail.messages[0];
      const msg2 = detail.messages[1];
      const msg3 = detail.messages[2];
      const msg4 = detail.messages[3];

      // 3. agents.metaForkAt: 在第 2 条消息处分叉为新会话（如 pi /fork）
      const forked = await client.agents.metaForkAt({
        slotId: root.slot.slotId,
        messageId: msg2.id,
        name: 'Forked @2',
      });
      assert.equal(forked.forkedAtMessageId, msg2.id);
      assert.equal(forked.keptMessageCount, 2);
      assert.equal(forked.epoch.messages.length, 2);
      assert.equal(forked.slot.name, 'Forked @2');
      assert.equal(forked.sourceEpochId, root.epoch.epochId);

      // 4. agents.metaCompactRange: 先 dryRun 预览，再 pointer_fold 落盘
      const preview = await client.agents.metaCompactRange({
        slotId: root.slot.slotId,
        fromId: msg1.id,
        toId: msg3.id,
        strategy: 'pointer_fold',
        instruction: '保留架构决策要点',
        dryRun: true,
      });
      assert.equal(preview.dryRun, true);
      assert.equal(preview.compactedCount, 3);
      assert.equal(preview.keptBeforeCount, 0);
      assert.equal(preview.keptAfterCount, 2);
      assert.ok(preview.summary.includes('保留架构决策要点'));
      assert.equal(preview.activeEpoch, undefined);

      // dryRun 不修改当前 Epoch
      const afterDry = await client.agents.sessions.get({ slotId: root.slot.slotId });
      assert.equal(afterDry.epoch.epochNumber, 1);
      assert.equal(afterDry.messages.length, 5);

      // 真正执行 pointer_fold 区间压缩
      const compacted = await client.agents.metaCompactRange({
        slotId: root.slot.slotId,
        fromId: msg1.id,
        toId: msg3.id,
        strategy: 'pointer_fold',
        instruction: '保留架构决策要点',
        dryRun: false,
      });
      assert.equal(compacted.dryRun, false);
      assert.equal(compacted.activeEpoch?.epochNumber, 2);
      assert.equal(compacted.previousEpoch?.archived, true);
      assert.equal(compacted.activeEpoch?.supersedesEpochId, root.epoch.epochId);
      assert.equal(compacted.activeEpoch?.messages.length, 3); // 1 seed + 2 suffix
      assert.equal(compacted.preservedPointers.length, 1);

      // pointer_fold 块可经 pointer.decompose 召回原文
      const decomposed = await client.pointer.decompose!({ idOrAlias: compacted.preservedPointers[0] });
      assert.equal(decomposed.members.length, 3);

      // 按旧 epochId 仍可完整查看被 SUPERSEDES 归档的原始消息
      const oldEpochDetail = await client.agents.sessions.get({ epochId: root.epoch.epochId });
      assert.equal(oldEpochDetail.isActiveEpoch, false);
      assert.equal(oldEpochDetail.epoch.archived, true);
      assert.equal(oldEpochDetail.messages.length, 5);

      // 5. agents.metaTrim: keepUntilMessageId 截断 + dropRange 区间移除（均无损生成新 Epoch）
      const detailEp2 = await client.agents.sessions.get({ slotId: root.slot.slotId });
      const trimmedKeep = await client.agents.metaTrim({
        slotId: root.slot.slotId,
        keepUntilMessageId: detailEp2.messages[1].id,
      });
      assert.equal(trimmedKeep.activeEpoch.epochNumber, 3);
      assert.equal(trimmedKeep.keptCount, 2);
      assert.equal(trimmedKeep.droppedCount, 1);
      assert.equal(trimmedKeep.previousEpoch.archived, true);
      assert.equal(trimmedKeep.activeEpoch.supersedesEpochId, detailEp2.epoch.epochId);

      // dropRange 测试（在 forked 会话上移除第 1..1 条）
      const forkDetail = await client.agents.sessions.get({ slotId: forked.slot.slotId });
      const trimmedDrop = await client.agents.metaTrim({
        slotId: forked.slot.slotId,
        dropRange: { fromId: forkDetail.messages[0].id, toId: forkDetail.messages[0].id },
      });
      assert.equal(trimmedDrop.keptCount, 1);
      assert.equal(trimmedDrop.droppedCount, 1);
      assert.equal(trimmedDrop.activeEpoch.epochNumber, 2);

      // 6. agents.sessions.resume: 崩溃会话恢复为 IDLE
      await client.agents.metaSimulateCrash({ slotId: child.slot.slotId, reason: 'test_crash' });
      const resumed = await client.agents.sessions.resume({ slotId: child.slot.slotId });
      assert.equal(resumed.slot.status, 'IDLE');
      assert.equal(resumed.slot.slotId, child.slot.slotId);
    } finally {
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });
});
