import { describe, it } from 'node:test';
import assert from 'node:assert';
// 1) 直接从工作区内部导入 @uni/pi-agent（本地可自编译源码包，无任何本地外部绝对路径）
import { Agent, Type, createAssistantMessageEventStream, type AgentTool } from '@uni/pi-agent';
// 2) 通过 uniengine 构建产物验证接入层与三轨遥测（直达 agents 子模块，避免与并行开发中的 adapter 耦合）
import {
  PiAgentCoreBridge,
  createPiAgentTools,
  createPiDeterministicStreamFn,
  createPiLocalModel,
  runPiAgentCoreObjective,
} from '../dist/agents/piAgentCore.js';

describe('piAgentCoreLocal: 工作区副本自包含导入与运行', () => {
  it('@uni/pi-agent 可从工作区直接导入并实例化真实 Agent', async () => {
    assert.strictEqual(typeof Agent, 'function');

    const tools: AgentTool<any, any>[] = createPiAgentTools({
      memoryStore: new Map([['pinode', 'pi-node 记忆条目：工作区副本已就绪']]),
    });
    const agent = new Agent({
      streamFn: createPiDeterministicStreamFn({
        toolCalls: [{ name: 'memory_lookup', arguments: { query: 'pinode' } }],
        finalText: '[test] 工作区副本 Agent 运行成功',
      }),
      initialState: {
        systemPrompt: 'workspace-local smoke',
        model: createPiLocalModel('ws-smoke'),
        thinkingLevel: 'off',
        tools,
      },
    });

    const events: string[] = [];
    agent.subscribe((e) => events.push(e.type));
    await agent.prompt('验证工作区内 pi-agent-core 可独立运行');
    await agent.waitForIdle();

    const roles = agent.state.messages.map((m) => m.role);
    // vendored 1.5.2：leading system message（prompt + 工具声明）计入 transcript
    assert.deepEqual(roles, ['system', 'user', 'assistant', 'toolResult', 'assistant']);
    assert.ok(events.includes('tool_execution_end'));
    const toolResult = agent.state.messages.find((m) => m.role === 'toolResult');
    assert.ok(toolResult && 'toolName' in toolResult && toolResult.toolName === 'memory_lookup');
    const final = agent.state.messages.at(-1);
    assert.ok(
      final && final.role === 'assistant' && JSON.stringify(final).includes('[test] 工作区副本 Agent 运行成功')
    );
  });

  it('@uni/pi-agent 可从工作区直接导入（typebox schema 与事件流工厂）', () => {
    const schema = Type.Object({ query: Type.String() });
    assert.strictEqual(schema.type, 'object');
    const stream = createAssistantMessageEventStream();
    assert.strictEqual(typeof stream.push, 'function');
    assert.strictEqual(typeof stream.end, 'function');
  });

  it('PiAgentCoreBridge: 真实 Agent 初始化 + Tool 注册 + 三轨遥测全量打点', async () => {
    const memoryStore = new Map<string, string>();
    memoryStore.set('triple-track', '三轨遥测验证记忆：reasoning/tool/injection');
    memoryStore.set('pi-core', 'pi-agent-core 工作区副本 0.82.1');

    const result = await runPiAgentCoreObjective('检索三轨遥测相关记忆并汇报', {
      agentId: 'pi_bridge_test_01',
      displayName: '桥接验证代理',
      contextPointers: ['uni://memory/triple-track', 'uni://skill/pi-agent-core'],
      memoryStore,
      script: {
        toolCalls: [{ name: 'memory_lookup', arguments: { query: '三轨遥测' } }],
        finalText: '[bridge] 三轨遥测记忆检索完成，目标达成',
      },
    });

    // 整体成功与最终回答
    assert.ok(result.ok, result.error);
    assert.strictEqual(result.finalText, '[bridge] 三轨遥测记忆检索完成，目标达成');

    // 真实工具执行（memory_lookup 命中记忆）
    assert.equal(result.toolInvocations.length, 1);
    assert.strictEqual(result.toolInvocations[0].toolName, 'memory_lookup');
    assert.strictEqual(result.toolInvocations[0].isError, false);
    const toolResultMsg = result.transcript.find(
      (m) => m.role === 'toolResult' && 'toolName' in m && m.toolName === 'memory_lookup'
    ) as any;
    assert.ok(toolResultMsg.details.hitCount >= 1);
    assert.ok(!toolResultMsg.isError);

    // 三轨遥测：reasoning / tool / injection 全部有 span
    assert.deepEqual(result.telemetry.tracks, ['reasoning', 'tool', 'injection']);
    assert.ok(result.telemetry.spanCounts.reasoning >= 2, '推理轨至少 2 轮 span');
    assert.ok(result.telemetry.spanCounts.tool >= 1, '工具轨至少 1 次 span');
    assert.ok(result.telemetry.spanCounts.injection >= 2, '注入轨至少 2 次 span（初始挂载 + transformContext）');

    // Token 计量经真实 Usage 汇入遥测
    assert.ok(result.telemetry.totalTokens.total > 0);
    assert.ok(result.telemetry.totalTokens.input > 0);
    assert.ok(result.telemetry.totalTokens.output > 0);

    // 会话状态回到 IDLE，且轨道 span 均带合法 durationMs
    assert.strictEqual(result.telemetry.session.status, 'IDLE');
    for (const span of result.telemetry.session.ganttSpans) {
      assert.ok(['reasoning', 'tool', 'injection'].includes(span.track));
      assert.ok(span.durationMs >= 1);
      assert.ok(span.endMs >= span.startMs);
    }
  });

  it('PiAgentCoreBridge: steer 注入轨与共享 TelemetryCollector 复用', async () => {
    const bridge = new PiAgentCoreBridge({
      agentId: 'pi_bridge_test_02',
      script: { finalText: '[steer] 注入轨验证完成' },
    });
    bridge.steer('中途补充约束：仅使用注入轨验证');
    const result = await bridge.run('执行注入轨验证');

    assert.ok(result.ok, result.error);
    assert.strictEqual(result.finalText, '[steer] 注入轨验证完成');
    const injectionSpans = result.telemetry.session.ganttSpans.filter((s) => s.track === 'injection');
    assert.ok(injectionSpans.length >= 2);
    assert.ok(injectionSpans.some((s) => s.label.includes('Steering')));

    // Agent 原始事件总线透出
    const rawEvents: string[] = [];
    const bridge2 = new PiAgentCoreBridge({
      agentId: 'pi_bridge_test_03',
      script: { finalText: '[raw] 事件总线透出' },
    });
    bridge2.subscribe((e) => rawEvents.push(e.type));
    const r2 = await bridge2.run('验证事件总线');
    assert.ok(r2.ok);
    assert.ok(rawEvents.includes('agent_start'));
    assert.ok(rawEvents.includes('agent_end'));
  });
});
