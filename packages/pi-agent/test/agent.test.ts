import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  Agent,
  createAssistantMessageEventStream,
  Type,
  type AgentTool,
  type AssistantMessage,
  type Model,
  type StreamFn,
  type Usage,
} from '../dist/index.js';

function zeroUsage(input: number, output: number): Usage {
  return {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

const localModel: Model<'unknown'> = {
  id: 'vendored-test-model',
  name: 'Vendored Test Model',
  api: 'unknown',
  provider: 'uni-local',
  baseUrl: 'local://test',
  reasoning: false,
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 8_192,
};

interface ScriptTurn {
  text?: string;
  toolCalls?: Array<{ name: string; args: Record<string, unknown> }>;
}

/** 脚本化 StreamFn：按轮产出 toolUse → stop 的完整事件协议流 */
function scriptedStream(script: ScriptTurn[]): StreamFn {
  let turn = 0;
  return (_model, context) => {
    const messages = (context as { messages?: Array<{ role?: string }> }).messages ?? [];
    const lastRole = messages[messages.length - 1]?.role;
    if (lastRole === 'user') turn = 0;
    const step = script[Math.min(turn++, script.length - 1)] ?? { text: '(script exhausted)' };
    const stream = createAssistantMessageEventStream();
    const base = {
      role: 'assistant' as const,
      api: 'unknown' as const,
      provider: 'uni-local',
      model: 'vendored-test-model',
      usage: zeroUsage(64, 32),
      timestamp: Date.now(),
    };
    const message: AssistantMessage = {
      ...base,
      content: [
        ...(step.text ? [{ type: 'text' as const, text: step.text }] : []),
        ...(step.toolCalls ?? []).map((call, i) => ({
          type: 'toolCall' as const,
          id: `call_${turn}_${i}`,
          name: call.name,
          arguments: call.args,
        })),
      ],
      stopReason: step.toolCalls?.length ? 'toolUse' : 'stop',
    };
    stream.push({ type: 'start', partial: message });
    if (step.toolCalls?.length) {
      for (const [i, call] of step.toolCalls.entries()) {
        stream.push({ type: 'toolcall_start', contentIndex: i, partial: message });
        stream.push({ type: 'toolcall_end', contentIndex: i, toolCall: message.content[i + (step.text ? 1 : 0)] as never, partial: message });
      }
    }
    stream.push({
      type: 'done',
      reason: step.toolCalls?.length ? 'toolUse' : 'stop',
      message,
    });
    return stream;
  };
}

function makeTool(name: string, label = name): AgentTool<any, any> {
  return {
    name,
    label,
    description: `${name} test tool`,
    parameters: Type.Object({
      value: Type.String(),
    }) as never,
    async execute(_id: string, params: { value: string }) {
      return {
        content: [{ type: 'text', text: `${name} ok: ${params.value}` }],
        details: { value: params.value },
      };
    },
  } as unknown as AgentTool<any, any>;
}

describe('vendored Agent runtime', () => {
  it('Agent 驱动完整多轮循环：prompt → toolUse → toolResult → 最终回答', async () => {
    const agent = new Agent({
      streamFn: scriptedStream([
        { toolCalls: [{ name: 'echo', args: { value: 'hello' } }] },
        { text: '任务完成：工具结果已汇总' },
      ]),
      initialState: {
        systemPrompt: 'test system prompt',
        model: localModel,
        thinkingLevel: 'off',
        tools: [makeTool('echo')],
      },
      toolExecution: 'sequential',
    });

    const events: string[] = [];
    agent.subscribe((e) => events.push(e.type));
    await agent.prompt('执行 echo 工具并汇报');
    await agent.waitForIdle();

    const roles = agent.state.messages.map((m) => m.role);
    assert.deepEqual(roles, ['system', 'user', 'assistant', 'toolResult', 'assistant']);
    assert.ok(events.includes('agent_start'));
    assert.ok(events.includes('turn_start'));
    assert.ok(events.includes('tool_execution_start'));
    assert.ok(events.includes('tool_execution_end'));
    assert.ok(events.includes('turn_end'));
    assert.ok(events.includes('agent_end'));

    const toolResult = agent.state.messages.find((m) => m.role === 'toolResult') as never as {
      toolName: string;
      isError: boolean;
    };
    assert.strictEqual(toolResult.toolName, 'echo');
    assert.strictEqual(toolResult.isError, false);

    const final = agent.state.messages.at(-1) as AssistantMessage;
    assert.strictEqual(final.stopReason, 'stop');
    assert.ok(JSON.stringify(final).includes('任务完成'));
    assert.strictEqual(agent.state.isStreaming, false);
    assert.strictEqual(agent.state.errorMessage, undefined);
  });

  it('system prompt 与工具声明经 leading system message 注入 transcript', async () => {
    const agent = new Agent({
      streamFn: scriptedStream([{ text: 'ok' }]),
      initialState: {
        systemPrompt: ' Vendored pi-agent system prompt ',
        model: localModel,
        thinkingLevel: 'off',
        tools: [makeTool('probe', '探针')],
      },
    });
    await agent.prompt('hi');
    await agent.waitForIdle();

    const system = agent.state.messages[0] as never as {
      role: string;
      content: string;
      toolsAdded?: Array<{ name: string }>;
    };
    assert.strictEqual(system.role, 'system');
    assert.strictEqual(system.content, ' Vendored pi-agent system prompt ');
    assert.ok(system.toolsAdded?.some((t) => t.name === 'probe'));
  });

  it('未知工具调用产出错误 toolResult 且循环正常收束', async () => {
    const agent = new Agent({
      streamFn: scriptedStream([
        { toolCalls: [{ name: 'missing_tool', args: { value: 'x' } }] },
        { text: '工具缺失但已收束' },
      ]),
      initialState: { systemPrompt: '', model: localModel, thinkingLevel: 'off', tools: [] },
    });
    await agent.prompt('调用不存在的工具');
    await agent.waitForIdle();

    const toolResult = agent.state.messages.find((m) => m.role === 'toolResult') as never as {
      isError: boolean;
      content: Array<{ type: string; text?: string }>;
    };
    assert.ok(toolResult);
    assert.strictEqual(toolResult.isError, true);
    assert.ok(toolResult.content.some((c) => c.text?.includes('not found')));
    assert.strictEqual(agent.state.errorMessage, undefined);
  });

  it('运行中的 Agent 拒绝并发 prompt，abort 经 signal 传播收束', async () => {
    const hangingStream: StreamFn = (_model, _ctx, options) => {
      const stream = createAssistantMessageEventStream();
      const fail = () => {
        stream.push({
          type: 'error',
          reason: 'aborted',
          error: {
            role: 'assistant',
            content: [],
            api: 'unknown',
            provider: 'uni-local',
            model: 'vendored-test-model',
            usage: zeroUsage(0, 0),
            stopReason: 'aborted' as const,
            errorMessage: 'aborted by test',
            timestamp: Date.now(),
          },
        });
      };
      if (options?.signal?.aborted) {
        fail();
      } else {
        options?.signal?.addEventListener('abort', fail);
      }
      return stream;
    };

    const agent = new Agent({
      streamFn: hangingStream,
      initialState: { model: localModel, thinkingLevel: 'off' },
    });

    const seen: string[] = [];
    const unsubscribe = agent.subscribe((e) => seen.push(e.type));
    unsubscribe();

    const first = agent.prompt('long running objective');
    await assert.rejects(() => agent.prompt('concurrent'), /already processing/i);
    // 让出宏任务，确保推理循环已挂起在流上（signal 监听已注册）
    await new Promise((resolve) => setImmediate(resolve));
    agent.abort();
    await first;
    await agent.waitForIdle();

    assert.deepStrictEqual(seen, []); // 已退订的监听器不再收到事件
    assert.strictEqual(agent.state.isStreaming, false);
    assert.strictEqual(agent.state.errorMessage, 'aborted by test');
  });

  it('steer / followUp 队列 API 可用', async () => {
    const agent = new Agent({
      streamFn: scriptedStream([{ text: 'done' }]),
      initialState: { model: localModel, thinkingLevel: 'off' },
    });
    agent.steer({ role: 'user', content: 'steering note', timestamp: Date.now() });
    agent.followUp({ role: 'user', content: 'followup note', timestamp: Date.now() });
    assert.strictEqual(agent.hasQueuedMessages(), true);
    agent.clearAllQueues();
    assert.strictEqual(agent.hasQueuedMessages(), false);
  });
});
