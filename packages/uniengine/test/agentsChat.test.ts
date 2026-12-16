import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  UniGateway,
  UniGatewayClient,
  TelemetryCollector,
  EntityEngine,
  AgentDispatchService,
  createScriptedStreamFn,
  GatewayClientError,
} from '../dist/index.js';

/**
 * Agent 多轮对话会话自证测试：
 * listTypes → createSession（IDLE / objective 首轮）→ renameSession
 * → 多轮 sendMessage + getMessages（内置本地对话核，零外部 API Key）
 * → 工具调用链路（vault_read）→ BUSY 中途插话（steer）
 */

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Agent Chat: listTypes / createSession / renameSession', () => {
  let tmpRoot: string;
  let gateway: UniGateway;
  let client: UniGatewayClient;

  before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unigw-agentschat-'));
    gateway = await UniGateway.createDefault({ vaultRoot: tmpRoot });
    client = UniGatewayClient.direct(gateway, { client: 'agents-chat-test' });
  });

  after(async () => {
    await gateway.dispose();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('listTypes 返回内置实体规格（typeName / capabilities / modelConfig）', async () => {
    const res = await client.agents.listTypes({});
    const names = res.types.map((t) => t.typeName);
    assert.ok(names.includes('UnionAgent'));
    assert.ok(!names.includes('CodingWorker'));
    assert.ok(!names.includes('ResearchWorker'));
    assert.ok(names.includes('DesignWorker'));
    assert.ok(names.includes('VerificationWorker'));

    const union = res.types.find((t) => t.typeName === 'UnionAgent')!;
    assert.ok(union.displayName.length > 0);
    assert.ok(union.description.length > 0);
    assert.ok(union.capabilities.tools.includes('vault_read'));
    assert.ok(union.capabilities.tools.includes('db_query'));
    assert.ok(Array.isArray(union.capabilities.extensions));
    assert.strictEqual(union.modelConfig.model, 'deepseek-reasoner');
    assert.strictEqual(union.modelConfig.provider, 'deepseek');
  });

  it('createSession 无 objective → IDLE 待命 + system 欢迎消息入转写', async () => {
    const created = await client.agents.createSession({
      typeName: 'UnionAgent',
      displayName: '编码对话测试',
    });
    assert.ok(created.agentId.startsWith('agent_unionagent_'));
    assert.ok(created.taskId.startsWith('task_'));
    assert.strictEqual(created.status, 'IDLE');
    assert.strictEqual(created.typeName, 'UnionAgent');
    assert.strictEqual(created.displayName, '编码对话测试');

    const snapshot = await client.agents.getMessages({ agentId: created.agentId });
    assert.strictEqual(snapshot.agentId, created.agentId);
    assert.strictEqual(snapshot.status, 'IDLE');
    assert.strictEqual(snapshot.displayName, '编码对话测试');
    assert.ok(snapshot.messages.length >= 1);
    assert.strictEqual(snapshot.messages[0]!.role, 'system');
    assert.ok(snapshot.messages[0]!.text.includes('编码对话测试'));

    // 遥测可见且显示名一致
    const telemetry = await client.agents.getTelemetry({ agentId: created.agentId });
    assert.strictEqual(telemetry.sessions![0]!.displayName, '编码对话测试');
  });

  it('createSession 带 objective → 首轮对话运行并回 IDLE（assistant 回复）', async () => {
    const created = await client.agents.createSession({
      typeName: 'UnionAgent',
      objective: '调研 pi-agent 的事件总线设计',
      driver: 'pi-agent',
    });
    assert.strictEqual(created.status, 'IDLE', '首轮完成后应回到 IDLE');
    const snapshot = await client.agents.getMessages({ agentId: created.agentId });
    const roles = snapshot.messages.map((m) => m.role);
    assert.ok(roles.includes('user'));
    assert.ok(roles.includes('assistant'));
    const assistant = snapshot.messages.filter((m) => m.role === 'assistant');
    assert.ok(assistant.length >= 1);
    assert.ok((assistant[0]!.text ?? '').length > 0);
  });

  it('renameSession 同步实体与遥测显示名；不存在 → NOT_FOUND', async () => {
    const created = await client.agents.createSession({ typeName: 'DesignWorker' });
    const renamed = await client.agents.renameSession({
      agentId: created.agentId,
      displayName: '架构设计专场',
    });
    assert.strictEqual(renamed.ok, true);
    assert.strictEqual(renamed.displayName, '架构设计专场');

    const snapshot = await client.agents.getMessages({ agentId: created.agentId });
    assert.strictEqual(snapshot.displayName, '架构设计专场');
    const telemetry = await client.agents.getTelemetry({ agentId: created.agentId });
    assert.strictEqual(telemetry.sessions![0]!.displayName, '架构设计专场');

    await assert.rejects(
      client.agents.renameSession({ agentId: 'agent_不存在', displayName: 'x' }),
      (e: unknown) => e instanceof GatewayClientError && e.code === 'NOT_FOUND'
    );
  });

  it('createSession 未声明类型 → INVALID_PARAMS', async () => {
    await assert.rejects(
      client.agents.createSession({ typeName: 'NotExistsWorker' }),
      (e: unknown) => e instanceof GatewayClientError && e.code === 'INVALID_PARAMS'
    );
  });
});

describe('Agent Chat: 多轮 sendMessage + getMessages（内置本地对话核）', () => {
  let tmpRoot: string;
  let gateway: UniGateway;
  let client: UniGatewayClient;

  before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unigw-agentschat2-'));
    gateway = await UniGateway.createDefault({ vaultRoot: tmpRoot });
    client = UniGatewayClient.direct(gateway, { client: 'agents-chat-test-2' });
  });

  after(async () => {
    await gateway.dispose();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('多轮对话：user/assistant 交替入册、状态回 IDLE、token 与甘特打点累积', async () => {
    const created = await client.agents.createSession({
      typeName: 'UnionAgent',
      displayName: '多轮对话测试',
    });

    const turn1 = await client.agents.sendMessage({
      agentId: created.agentId,
      content: '你好，请介绍一下你自己',
    });
    assert.strictEqual(turn1.ok, true);
    assert.strictEqual(turn1.mode, 'prompt');
    assert.strictEqual(turn1.status, 'IDLE');
    assert.ok((turn1.reply ?? '').length > 0);

    const turn2 = await client.agents.sendMessage({
      agentId: created.agentId,
      content: '继续深入讲讲你的工具调用能力',
    });
    assert.strictEqual(turn2.status, 'IDLE');
    // 多轮感知：本地核应引用第二轮
    assert.ok((turn2.reply ?? '').includes('第 2 轮'));

    const snapshot = await client.agents.getMessages({ agentId: created.agentId });
    const roles = snapshot.messages.map((m) => m.role);
    // system + (user, assistant) × 2
    assert.strictEqual(roles[0], 'system');
    assert.strictEqual(roles.filter((r) => r === 'user').length, 2);
    assert.strictEqual(roles.filter((r) => r === 'assistant').length, 2);
    assert.deepEqual(
      snapshot.messages.slice(1).map((m) => m.role),
      ['user', 'assistant', 'user', 'assistant'],
      '多轮对话应严格 user/assistant 交替'
    );
    // 消息结构完整
    for (const m of snapshot.messages) {
      assert.ok(typeof m.id === 'string' && m.id.length > 0);
      assert.ok(typeof m.timestamp === 'number');
      assert.ok(typeof m.text === 'string');
    }
    const assistantMsg = snapshot.messages.find((m) => m.role === 'assistant')!;
    assert.ok(assistantMsg.thinking === undefined || typeof assistantMsg.thinking === 'string');

    // 遥测累计：token > 0，甘特含 reasoning 轨
    const telemetry = await client.agents.getTelemetry({ agentId: created.agentId });
    const sess = telemetry.sessions![0]!;
    assert.ok(sess.totalTokens.total > 0, '对话轮应产生 token 计量');
    assert.ok(sess.ganttSpans.some((s) => s.track === 'reasoning'));
    assert.ok(sess.logs.some((l) => l.includes('对话轮完成')));
  });

  it('提到 .um 文件 → 自动 vault_read 工具调用 + tool 消息入册', async () => {
    // 先写一张导图进 Vault
    const vault = gateway.services.vault!;
    await vault.writeMap(
      'chat-tool-map.um',
      {
        id: 'map_chat_tool',
        name: '对话工具链验证',
        root: { id: 'n1', text: '根节点', children: [] },
      } as never
    );

    const created = await client.agents.createSession({ typeName: 'UnionAgent' });
    const turn = await client.agents.sendMessage({
      agentId: created.agentId,
      content: '帮我读取导图 chat-tool-map.um 看看内容',
    });
    assert.strictEqual(turn.status, 'IDLE');

    const snapshot = await client.agents.getMessages({ agentId: created.agentId });
    const toolMessages = snapshot.messages.filter((m) => m.role === 'tool');
    assert.ok(toolMessages.length >= 1, '应产生 tool 角色消息');
    assert.strictEqual(toolMessages[0]!.toolName, 'vault_read');
    assert.ok(toolMessages[0]!.text.includes('对话工具链验证'));
    // 工具后的 assistant 收束答复
    const lastAssistant = [...snapshot.messages].reverse().find((m) => m.role === 'assistant');
    assert.ok(lastAssistant);
    assert.ok(lastAssistant!.text.includes('vault_read'));

    const telemetry = await client.agents.getTelemetry({ agentId: created.agentId });
    assert.ok(telemetry.sessions![0]!.ganttSpans.some((s) => s.track === 'tool'));
  });

  it('终止后的会话拒绝 sendMessage（CONFLICT）；getMessages 不存在 → NOT_FOUND', async () => {
    const created = await client.agents.createSession({ typeName: 'VerificationWorker' });
    await client.agents.sendMessage({ agentId: created.agentId, content: '你好' });

    await client.agents.terminate({ agentId: created.agentId });
    await assert.rejects(
      client.agents.sendMessage({ agentId: created.agentId, content: '再聊一句' }),
      (e: unknown) => e instanceof GatewayClientError && e.code === 'CONFLICT'
    );

    await assert.rejects(
      client.agents.getMessages({ agentId: 'agent_不存在' }),
      (e: unknown) => e instanceof GatewayClientError && e.code === 'NOT_FOUND'
    );
    await assert.rejects(
      client.agents.sendMessage({ agentId: 'agent_不存在', content: 'x' }),
      (e: unknown) => e instanceof GatewayClientError && e.code === 'NOT_FOUND'
    );
  });

  it('空 content → INVALID_PARAMS', async () => {
    const created = await client.agents.createSession({ typeName: 'UnionAgent' });
    await assert.rejects(
      client.agents.sendMessage({ agentId: created.agentId, content: '   ' }),
      (e: unknown) => e instanceof GatewayClientError && e.code === 'INVALID_PARAMS'
    );
  });
});

describe('Agent Chat: BUSY 中途插话（steer）', () => {
  let tmpRoot: string;

  before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unigw-agentschat3-'));
  });

  after(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('BUSY 运行中 sendMessage mode=steer → 注入 steer 消息 + injection 打点，不打断运行', async () => {
    // 独立服务实例：脚本化流带延迟，保证 steer 时会话处于 BUSY
    const telemetry = new TelemetryCollector();
    const service = new AgentDispatchService({
      entities: new EntityEngine(),
      telemetry,
      streamFn: createScriptedStreamFn(
        [
          { thinking: '思考第一段', text: '第一段答复' },
          { text: '第二段答复（消化 steer 后）' },
        ],
        { turnDelayMs: 120 }
      ),
    });
    const gateway = await UniGateway.createDefault({ vaultRoot: tmpRoot, agents: service });
    const client = UniGatewayClient.direct(gateway, { client: 'agents-chat-steer-test' });

    const created = await client.agents.createSession({ typeName: 'UnionAgent', displayName: '插话测试' });
    const agentId = created.agentId;

    // 发起首轮（不 await：运行期间保持 BUSY）
    const firstTurn = client.agents.sendMessage({ agentId, content: '开始一个长任务' });
    await sleep(60); // 等待进入 BUSY

    const busyStatus = await client.agents.getStatus({ agentId });
    assert.strictEqual(busyStatus.status, 'BUSY');

    const steerRes = await client.agents.sendMessage({
      agentId,
      content: '中途补充约束：输出务必带示例',
      mode: 'steer',
    });
    assert.strictEqual(steerRes.ok, true);
    assert.strictEqual(steerRes.mode, 'steer');
    assert.strictEqual(steerRes.status, 'BUSY');

    // BUSY 且有活跃适配器时，未显式指定 mode 的消息同样按 steer 语义插话（不打断运行）
    const autoSteer = await client.agents.sendMessage({
      agentId,
      content: '再补一条：注意输出格式',
    });
    assert.strictEqual(autoSteer.mode, 'steer');
    assert.strictEqual(autoSteer.status, 'BUSY');

    const settled = await firstTurn;
    assert.strictEqual(settled.ok, true);
    assert.strictEqual(settled.status, 'IDLE', '运行结束后应回 IDLE');

    const snapshot = await client.agents.getMessages({ agentId });
    const steerMessages = snapshot.messages.filter((m) => m.role === 'steer');
    assert.strictEqual(steerMessages.length, 2);
    assert.ok(steerMessages[0]!.text.includes('中途补充约束'));
    assert.ok(steerMessages[1]!.text.includes('输出格式'));

    // injection 轨甘特 + 日志
    const rawSession = telemetry.getSession(agentId)!;
    assert.ok(
      rawSession.ganttSpans.some((s) => s.track === 'injection' && s.label.includes('中途插话')),
      '应记录 injection 轨 steer 打点'
    );
    assert.ok(rawSession.logs.some((l) => l.includes('steer')));
    await gateway.dispose();
  });

  it('BUSY 且无活跃适配器（legacy 调度态）且未指定 steer → CONFLICT 提示改用 steer', async () => {
    const gateway = await UniGateway.createDefault({ vaultRoot: tmpRoot });
    const client = UniGatewayClient.direct(gateway, { client: 'agents-chat-busy-test' });

    // 旧有声明式调度（无 pi-agent 驱动）：会话置 BUSY 但没有活跃适配器
    const dispatched = await client.agents.dispatch({
      typeName: 'UnionAgent',
      objective: 'legacy 声明式任务',
    });
    assert.strictEqual(dispatched.status, 'BUSY');

    await assert.rejects(
      client.agents.sendMessage({ agentId: dispatched.agentId, content: '普通消息应该被拒' }),
      (e: unknown) => e instanceof GatewayClientError && e.code === 'CONFLICT'
    );
    await gateway.dispose();
  });
});
