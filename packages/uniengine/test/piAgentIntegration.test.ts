/**
 * pi-agent-core 真实驱动核集成自证：
 * - PiAgentAdapter 适配官方 Agent / AgentMessage / ToolDefinition
 * - UniGateway 底座能力动态映射（vault_read / vault_write / db_query / ptc_execute）
 * - transformContext 记忆注入（CommunicationMemoryEngine → AgentMessage）
 * - agent.subscribe 遥测打点 → 三轨甘特图（reasoning / tool / injection）与日志流
 * - agents.* 命名空间：dispatch / getStatus / terminate / getTelemetry
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  UniGateway,
  UniGatewayClient,
  createIpcBridge,
  createScriptedStreamFn,
  makeTableItem,
} from '../dist/index.js';
import type { AgentTelemetrySessionView, CommunicationMemoryEntry } from '../dist/index.js';

const FULL_SCRIPT = [
  {
    thinking: '分析目标：先向 Vault 写入导图制品，沉淀任务产物。',
    toolCalls: [
      {
        name: 'vault_write',
        args: {
          file: 'pi-agent-产物.um',
          name: 'pi-agent 产物',
          rootText: 'pi-agent 驱动生成',
          childrenTexts: ['三轨甘特遥测', '底座工具映射'],
        },
      },
    ],
  },
  {
    thinking: '继续执行：查询指标数据表，并运行 PTC node 切片计算。',
    toolCalls: [
      { name: 'db_query', args: { id: 'pi_metrics', rowFilter: { status: 'todo' } } },
      { name: 'ptc_execute', args: { language: 'node', code: 'console.log(6*7)' } },
    ],
  },
  {
    thinking: '回读验证 Vault 制品的持久化落地。',
    toolCalls: [{ name: 'vault_read', args: { file: 'pi-agent-产物.um' } }],
  },
  {
    text: 'pi-agent-core 全链路驱动完成：导图已写入、指标已查询、PTC 切片输出 42。',
  },
];

describe('UniEngine × pi-agent-core 真实驱动集成', () => {
  let tmpRoot: string;
  let regDir: string;
  let gateway: UniGateway;
  let client: UniGatewayClient;
  let db: import('../dist/index.js').UniDatabase;
  /** Test 1 派发的 agentId（Test 2 遥测断言定位会话用） */
  let primaryAgentId: string;

  const OBJECTIVE = '完成 pi-agent-core 集成验证：写入导图、查询指标并执行甘特图遥测';

  before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-agent-gw-'));
    regDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-agent-reg-'));

    gateway = await UniGateway.createDefault({
      vaultRoot: tmpRoot,
      registryPath: path.join(regDir, 'vaults.json'),
      agentStreamFn: createScriptedStreamFn(FULL_SCRIPT, { turnDelayMs: 10 }),
    });
    client = UniGatewayClient.direct(gateway, { client: 'pi-agent-test' });
    db = gateway.services.db!;

    // 预置相关记忆（transformContext 检索注入源；内容包含目标全文保证模糊检索可命中）
    await db.writeMemory({
      senderId: 'orchestrator',
      topic: 'pi-agent 集成记忆',
      content: `${OBJECTIVE}的关键上下文：三轨甘特遥测与底座工具映射规范。`,
    });
    // 预置数据表（db_query 工具目标）
    await db.saveTable(
      makeTableItem({
        id: 'pi_metrics',
        title: 'pi-agent 指标表',
        columns: [
          { key: 'name', label: '名称' },
          { key: 'status', label: '状态' },
        ],
        rows: [
          { id: 'm1', cells: { name: '遥测', status: 'todo' } },
          { id: 'm2', cells: { name: '注入', status: 'done' } },
        ],
      })
    );
  });

  after(async () => {
    await gateway.dispose();
    await fs.rm(tmpRoot, { recursive: true, force: true });
    await fs.rm(regDir, { recursive: true, force: true });
  });

  it('agents.dispatch(driver: pi-agent)：全链路推理循环 + 工具真实落盘', async () => {
    const dispatched = await client.agents.dispatch({
      typeName: 'UnionAgent',
      objective: OBJECTIVE,
      driver: 'pi-agent',
    });
    primaryAgentId = dispatched.agentId;

    assert.strictEqual(dispatched.typeName, 'UnionAgent');
    assert.strictEqual(dispatched.status, 'IDLE');
    const run = dispatched.run!;
    assert.ok(run, 'dispatch 响应应携带 pi-agent 运行结果');
    assert.strictEqual(run.ok, true, `运行应成功: ${run.error ?? ''}`);
    assert.strictEqual(run.turns, 4);
    assert.deepStrictEqual(
      run.toolCalls.map((t) => t.toolName),
      ['vault_write', 'db_query', 'ptc_execute', 'vault_read']
    );
    assert.ok(run.toolCalls.every((t) => t.ok === (t.toolName !== 'ptc_execute')));

    // 记忆注入：检索到预置的相关记忆
    assert.ok(run.injectedMemoryPointers.length >= 1, '应注入至少 1 条相关记忆');
    assert.ok(
      run.injectedMemoryPointers.every((p) => p.startsWith('unidataset://tables/comm_memory_table#row=')),
      '注入记忆应携带统一万物指针'
    );

    // 工具真实生效：Vault 制品落盘
    const wrapper = await client.vault.read({ file: 'pi-agent-产物.um' });
    assert.strictEqual(wrapper.document.name, 'pi-agent 产物');
    assert.strictEqual(wrapper.document.root.text, 'pi-agent 驱动生成');
    assert.strictEqual(wrapper.document.root.children.length, 2);

    // 旧代理工具不能绕过受管执行端
    const ptcResult = run.transcript.find(
      (m) => m.role === 'toolResult' && m.toolName === 'ptc_execute'
    );
    assert.ok(ptcResult?.text?.includes('UniFlowEngine'));

    // db_query 结果进入转写
    const dbResult = run.transcript.find((m) => m.role === 'toolResult' && m.toolName === 'db_query');
    assert.ok(dbResult?.text?.includes('遥测'), 'db_query 应命中过滤后的行');
    assert.ok(!dbResult!.text!.includes('注入'), 'rowFilter 应排除 status=done 的行');

    // 回溯记忆沉淀
    assert.ok(run.outputPointers.length >= 1, '应沉淀回溯记忆指针');
    const epilogue = db.queryMemory({ textSearch: '任务执行回溯' }) as CommunicationMemoryEntry[];
    assert.ok(epilogue.length >= 1, 'CommunicationMemoryEngine 中应存在回溯记忆');
  });

  it('getTelemetry：三轨甘特图（reasoning / tool / injection）与日志流打点', async () => {
    const sessions = await client.agents.getTelemetry({});
    const mine = sessions.sessions!.find(
      (s: AgentTelemetrySessionView) => s.agentId === primaryAgentId
    );
    assert.ok(mine, '应存在本次 pi-agent 运行的遥测会话');

    const byTrack = (track: string) => mine.ganttSpans.filter((s) => s.track === track);

    // reasoning 轨道：4 轮 assistant 推理跨度
    const reasoning = byTrack('reasoning');
    assert.strictEqual(reasoning.length, 4);
    assert.ok(reasoning.every((s) => s.durationMs >= 1));
    assert.ok(reasoning.some((s) => s.label.includes('分析目标')), '思考内容应成为跨度标签');

    // tool 轨道：4 次工具执行跨度
    const tool = byTrack('tool');
    assert.strictEqual(tool.length, 4);
    assert.ok(tool.every((s) => s.label.startsWith('🔧')));
    assert.ok(tool.some((s) => s.details?.isError === false));

    // injection 轨道：记忆注入跨度
    const injection = byTrack('injection');
    assert.strictEqual(injection.length, 1);
    assert.ok(injection[0]!.label.includes('记忆注入'));
    assert.ok(Array.isArray(injection[0]!.details?.injectedPointers));

    // Token 计量与日志流
    assert.ok(mine.totalTokens.total > 0, '应累计 Token 用量');
    assert.ok(mine.logs.some((l) => l.includes('[pi-agent]')), '日志流应包含 pi-agent 生命周期');
    assert.ok(mine.logs.some((l) => l.includes('💭')), '日志流应包含流式思考片段');
    assert.ok(mine.logs.some((l) => l.includes('💉')), '日志流应包含记忆注入记录');
    assert.ok(mine.logs.some((l) => l.includes('🔧')), '日志流应包含工具执行记录');
  });

  it('getStatus / terminate：运行状态与终止语义', async () => {
    const dispatched = await client.agents.dispatch({
      typeName: 'UnionAgent',
      objective: '完成 pi-agent-core 集成验证：写入导图、查询指标并执行甘特图遥测',
      driver: 'pi-agent',
      awaitRun: false,
    });

    const status = await client.agents.getStatus({ agentId: dispatched.agentId });
    assert.strictEqual(status.exists, true);
    assert.ok(['BUSY', 'IDLE'].includes(status.status!), '后台运行中或瞬时完成');

    const terminated = await client.agents.terminate({ agentId: dispatched.agentId });
    assert.strictEqual(terminated.ok, true);
    const after = await client.agents.getStatus({ agentId: dispatched.agentId });
    assert.strictEqual(after.status, 'TERMINATED');

    // 运行结束后 getStatus 携带运行摘要
    const done = await client.agents.dispatch({
      typeName: 'UnionAgent',
      objective: OBJECTIVE,
      driver: 'pi-agent',
    });
    const doneStatus = await client.agents.getStatus({ agentId: done.agentId });
    assert.strictEqual(doneStatus.status, 'IDLE');
    assert.strictEqual(doneStatus.run!.ok, true);
    assert.strictEqual(doneStatus.run!.turns, 4);
  });

  it('跨进程 IPC：pi-agent 运行结果 JSON 线格式无损透传', async () => {
    const bridge = createIpcBridge(gateway);
    const ipcClient = new UniGatewayClient(bridge.clientTransport, { client: 'pi-agent-ipc' });

    const dispatched = await ipcClient.agents.dispatch({
      typeName: 'DesignWorker',
      prompt: OBJECTIVE,
      driver: 'pi-agent',
    });
    assert.strictEqual(dispatched.run!.ok, true);
    assert.strictEqual(dispatched.run!.typeName, 'DesignWorker');
    assert.strictEqual(dispatched.run!.transcript.length > 0, true);

    const telemetry = await ipcClient.agents.getTelemetry({ agentId: dispatched.agentId });
    assert.strictEqual(telemetry.sessions!.length, 1);
    assert.strictEqual(telemetry.sessions![0]!.ganttSpanCount >= 9, true);
    bridge.dispose();
  });

  it('未注入 streamFn 的网关：driver 请求给出结构化错误；legacy 调度保持兼容', async () => {
    const bareGateway = await UniGateway.createDefault({
      vaultRoot: tmpRoot,
      registryPath: path.join(regDir, 'vaults.json'),
    });
    try {
      const bareClient = UniGatewayClient.direct(bareGateway);
      await assert.rejects(
        bareClient.agents.dispatch({
          typeName: 'UnionAgent',
          objective: '无推理流函数的目标',
          driver: 'pi-agent',
        }),
        (e: unknown) =>
          e instanceof Error && (e as { code?: string }).code === 'INVALID_PARAMS'
      );

      // legacy：无 driver 参数 → 保持原有声明式登记语义
      const legacy = await bareClient.agents.dispatch({
        typeName: 'UnionAgent',
        objective: '旧有调度语义回归',
      });
      assert.strictEqual(legacy.status, 'BUSY');
      assert.strictEqual(legacy.run, undefined);
      const legacyStatus = await bareClient.agents.getStatus({ agentId: legacy.agentId });
      assert.strictEqual(legacyStatus.status, 'BUSY');
      assert.strictEqual(legacyStatus.currentObjective, '旧有调度语义回归');
    } finally {
      await bareGateway.dispose();
    }
  });
});
