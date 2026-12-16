import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  EntityEngine,
  SkillVault,
  SkillEngine,
  CommunicationMemoryEngine,
  AgentCoordinator,
  type IMemoryPersistenceAdapter,
  type MemoryPersistenceRecord,
} from '../src/index.js';

describe('UniAgents Engine: Entity, Skill, Communication & Memory Sub-Engines', () => {
  it('EntityEngine: 声明式 Agent 规格注册与唯一 ID 实体实例化', () => {
    const engine = new EntityEngine();
    const types = engine.listAgentTypes();
    assert.strictEqual(types.length, 3);
    assert.strictEqual(engine.getAgentType('CodingWorker'), undefined);
    assert.strictEqual(engine.getAgentType('ResearchWorker'), undefined);

    const union = engine.getAgentType('UnionAgent');
    assert.ok(union);
    assert.strictEqual(union.model.model, 'deepseek-reasoner');
    assert.strictEqual(union.availableMcps[0].serverName, 'unimcp');

    // 实例化
    const instance = engine.instantiateAgent('UnionAgent');
    assert.ok(instance.id.startsWith('agent_unionagent_'));
    assert.strictEqual(instance.status, 'IDLE');
    assert.ok(instance.pointer.uri.startsWith('uniagent://entity/'));
    assert.strictEqual(instance.pointer.containerName, 'UniAgents Entity Cluster');

    // 自定义声明新 Agent
    engine.declareAgentType({
      typeName: 'ReviewerAgent',
      displayName: '审计专家',
      description: '独立代码审计',
      model: { provider: 'anthropic', model: 'claude-3-5-sonnet' },
      availableMcps: [],
      enabledHooks: [],
      enabledExtensions: ['vscode-unimcp'],
    });

    const reviewer = engine.instantiateAgent('ReviewerAgent');
    assert.ok(reviewer.id.startsWith('agent_revieweragent_'));
    assert.strictEqual(reviewer.declaration.model.model, 'claude-3-5-sonnet');
  });

  it('SkillEngine & SkillVault: 技能本体纳管、基于 Agent 身份过滤与执行', async () => {
    const vault = new SkillVault();
    const engine = new SkillEngine(vault);
    const entityEngine = new EntityEngine();

    const scopedAgent = entityEngine.instantiateAgent('UnionAgent', {
      allowedSkills: ['agent-reach', 'obsidian-cli'],
    });
    const availableSkills = engine.listAvailableSkillsForAgent(scopedAgent);
    const skillNames = availableSkills.map(s => s.name);

    assert.ok(skillNames.includes('agent-reach'));
    assert.ok(skillNames.includes('obsidian-cli'));
    // scopedAgent 不包含 domain-modeling
    assert.strictEqual(skillNames.includes('domain-modeling'), false);

    // 授权调用
    const reachRes = await engine.invokeSkill(scopedAgent, 'agent-reach', { query: 'UniAgents 架构' });
    assert.strictEqual(reachRes.ok, true);
    assert.ok(reachRes.summary.includes('调研完成'));

    // 越权调用拦截
    const illegalRes = await engine.invokeSkill(scopedAgent, 'domain-modeling', { domain: 'Finance' });
    assert.strictEqual(illegalRes.ok, false);
    assert.ok(illegalRes.error?.includes('PermissionDenied'));
  });

  it('Communication & Memory Engine: 信件可见性退化为记忆、目标待办转化与 System Reminder', async () => {
    const commEngine = new CommunicationMemoryEngine();
    const entityEngine = new EntityEngine();

    const agentA = entityEngine.instantiateAgent('UnionAgent');
    const agentB = entityEngine.instantiateAgent('VerificationWorker');

    let reminderReceived: any = null;
    commEngine.registerReminderHook((rem) => {
      reminderReceived = rem;
    });

    // 场景 1: 发送给 Agent B 且要求回执（触发 System Reminder Hook，转化为代办目标）
    const msgToB = await commEngine.writeEntry({
      sender: agentA,
      receiverId: agentB.id,
      topic: '代码审查任务',
      content: '请协助回归 unimap 树拆分算法单测。',
      visibility: 'peer',
      expectation: {
        required: true,
        expectedKind: 'artifact',
        prompt: '请输出测试报告指针',
      },
    });

    assert.strictEqual(msgToB.visibility, 'peer');
    assert.strictEqual(msgToB.isDegradedToMemory, false);
    assert.strictEqual(msgToB.isGoalOrTodo, true);
    assert.ok(reminderReceived);
    assert.strictEqual(reminderReceived.receiverId, agentB.id);
    assert.strictEqual(reminderReceived.expectation.expectedKind, 'artifact');
    assert.ok(reminderReceived.formattedPrompt.includes('🔔 System Reminder'));

    // 场景 2: 仅自己可见（信件退化为内部记忆）
    const selfMem = await commEngine.writeEntry({
      sender: agentA,
      topic: '个人思考笔记',
      content: '今日完成 Uniagents 三大引擎设计。',
      visibility: 'private',
    });

    assert.strictEqual(selfMem.visibility, 'private');
    assert.strictEqual(selfMem.isDegradedToMemory, true);
    assert.strictEqual(selfMem.isGoalOrTodo, false);
  });

  it('Communication & Memory Engine: 五大查询（ID/模糊/正则/向量/SQL）与丢失缓冲区归档', async () => {
    const commEngine = new CommunicationMemoryEngine({ retentionMs: 100 }); // 100ms 快速过期
    const entityEngine = new EntityEngine();
    const agent = entityEngine.instantiateAgent('UnionAgent');

    const m1 = await commEngine.writeEntry({
      sender: agent,
      topic: 'Vue3 画布重构',
      content: '优化 Single Instance Canvas 调度逻辑',
      embedding: [1, 0, 0],
    });

    const m2 = await commEngine.writeEntry({
      sender: agent,
      topic: 'Rust PTC 执行切片',
      content: '编译原生动态库并接入常驻池',
      embedding: [0, 1, 0],
    });

    // 1. 根据 ID 直接读
    const byId = commEngine.query({ id: m1.id });
    assert.strictEqual(byId.length, 1);
    assert.strictEqual(byId[0].id, m1.id);

    // 2. 模糊搜索
    const byText = commEngine.query({ textSearch: 'Canvas' });
    assert.strictEqual(byText.length, 1);
    assert.strictEqual(byText[0].id, m1.id);

    // 3. 正则匹配
    const byRegex = commEngine.query({ regexPattern: /PTC\s+执行切片/ });
    assert.strictEqual(byRegex.length, 1);
    assert.strictEqual(byRegex[0].id, m2.id);

    // 4. 向量余弦查询
    const byVec = commEngine.query({ vectorQuery: { vector: [0.9, 0.1, 0], topK: 1 } });
    assert.strictEqual(byVec.length, 1);
    assert.strictEqual(byVec[0].id, m1.id);

    // 5. 简单 SQL 过滤
    const bySql = commEngine.query({ sqlQuery: "topic = 'Vue3 画布重构'" });
    assert.strictEqual(bySql.length, 1);
    assert.strictEqual(bySql[0].id, m1.id);

    // 归档进入丢失缓冲区
    assert.strictEqual(commEngine.archiveToLostBuffer(m1.id, 50), true);
    assert.strictEqual(commEngine.query({ id: m1.id }).length, 0); // 常规查询无法读出
    assert.strictEqual(commEngine.listLostBuffer().length, 1);

    // 模拟时间流逝后自动清理
    const futureTime = Date.now() + 1000;
    const purged = commEngine.purgeExpiredLostBuffer(futureTime);
    assert.strictEqual(purged, 1);
    assert.strictEqual(commEngine.listLostBuffer().length, 0);
  });

  it('AgentCoordinator 完整流水线派发并集成 Entity/Skill/Memory 引擎', async () => {
    const coordinator = new AgentCoordinator();
    const task = await coordinator.dispatch({
      worker: 'union',
      objective: '重构 Uniagents 内核为现代生产力车间',
      blocking: true,
    });

    assert.strictEqual(task.status, 'COMPLETED');
    assert.ok(task.summary.includes('Completed objective'));
    // 确认生成了 outputPointers（包含 memory 记忆指针和 agent 实体指针）
    assert.ok(task.outputPointers.some(p => p.startsWith('uniagent://entity/')));
    assert.ok(task.outputPointers.some(p => p.startsWith('unidataset://tables/comm_memory_table')));
  });

  it('Communication & Memory Engine: 注入 IMemoryPersistenceAdapter 后自动水合与状态同步落盘', async () => {
    const backingStore = new Map<string, MemoryPersistenceRecord>();
    const removedIds: string[] = [];
    const adapter: IMemoryPersistenceAdapter = {
      loadAll: () => Array.from(backingStore.values()).map((r) => JSON.parse(JSON.stringify(r))),
      upsert: (entry, lostBuffer) => {
        backingStore.set(entry.id, {
          entry: JSON.parse(JSON.stringify(entry)),
          lostBuffer: lostBuffer ? { ...lostBuffer } : undefined,
        });
      },
      remove: (id) => {
        removedIds.push(id);
        backingStore.delete(id);
      },
    };

    const entityEngine = new EntityEngine();
    const agent = entityEngine.instantiateAgent('UnionAgent');

    const engine1 = new CommunicationMemoryEngine({ retentionMs: 5000, persistence: adapter });
    const m1 = await engine1.writeEntry({
      sender: agent,
      topic: 'Phase3C Persistence',
      content: 'Memory persisted through adapter',
      visibility: 'private',
      metadata: { sessionId: 'sess-alpha' },
    });
    const m2 = await engine1.writeEntry({
      sender: agent,
      topic: 'Temporary Draft',
      content: 'Will be archived to lost buffer',
      visibility: 'private',
    });
    assert.strictEqual(backingStore.size, 2);

    // 归档 m2、晋升 m1 为 public
    assert.strictEqual(engine1.archiveToLostBuffer(m2.id, 100), true);
    const promoted = engine1.promoteEntry(m1.id, { visibility: 'public', tags: ['promoted'] });
    assert.ok(promoted);
    assert.strictEqual(promoted.visibility, 'public');
    assert.strictEqual(promoted.isDegradedToMemory, false);

    // 模拟重建实例：从同一适配器自动水合活跃记录与丢失缓冲区
    const engine2 = new CommunicationMemoryEngine({ retentionMs: 5000, persistence: adapter });
    const hydratedActive = engine2.query({ id: m1.id });
    assert.strictEqual(hydratedActive.length, 1);
    assert.strictEqual(hydratedActive[0].visibility, 'public');
    assert.deepStrictEqual(hydratedActive[0].tags, ['promoted']);
    assert.strictEqual(engine2.query({ id: m2.id }).length, 0);
    assert.strictEqual(engine2.listLostBuffer().length, 1);
    assert.strictEqual(engine2.listLostBuffer()[0].entry.id, m2.id);

    // 过期清理同步触发 adapter.remove
    const purged = engine2.purgeExpiredLostBuffer(Date.now() + 10_000);
    assert.strictEqual(purged, 1);
    assert.deepStrictEqual(removedIds, [m2.id]);
    assert.strictEqual(backingStore.has(m2.id), false);
  });
});
