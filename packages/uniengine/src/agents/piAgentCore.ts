/**
 * UniEngine Agents - pi-agent 源码包接入层
 *
 * 基于 packages/pi-agent（@uni/pi-agent 1.5.2，本地可自编译 vendored 源码包）打通：
 * - 真实 Agent 实例初始化（Agent / AgentLoop 生命周期与事件总线）
 * - 真实 Tool 注册（AgentTool + typebox 参数校验 schema）
 * - 三轨遥测（reasoning / tool / injection 甘特时间轴打点，接入 TelemetryCollector）
 *
 * LLM 后端通过 StreamFn 注入：默认提供本地确定性流（离线可回归），
 * 生产环境可替换为真实供应商流（@uni/pi-agent 导出的 Model/StreamFn 契约）。
 */
import {
  Agent,
  createAssistantMessageEventStream,
  Type,
  type AgentEvent,
  type AgentMessage,
  type AgentTool,
  type AssistantMessage,
  type JsonObject,
  type Model,
  type StreamFn,
  type Usage,
} from '@uni/pi-agent';
import { TelemetryCollector, type AgentTelemetrySession, type GanttTrackType } from '../../../uniagents/dist/src/index.js';

/** 三轨遥测轨道别名：推理轨 / 工具轨 / 注入轨 */
export type PiTelemetryTrack = GanttTrackType;

export interface PiAgentToolContext {
  /** memory_lookup 工具可检索的本地记忆库 */
  memoryStore?: Map<string, string>;
}

/** 本地确定性模型描述（不发起任何网络请求） */
export function createPiLocalModel(modelId = 'uni-local-agent'): Model<'unknown'> {
  return {
    id: modelId,
    name: 'UniEngine Local Deterministic Agent',
    api: 'unknown',
    provider: 'uni-local',
    baseUrl: 'local://uniengine',
    reasoning: false,
    input: ['text'],
    cost: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
    contextWindow: 128_000,
    maxTokens: 8_192,
  };
}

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

export interface PiDeterministicScript {
  /** 第一轮 assistant 需要发起的工具调用（按顺序） */
  toolCalls?: Array<{ name: string; arguments: JsonObject }>;
  /** 最终轮 assistant 的回答文本 */
  finalText?: string;
}

/**
 * 构造本地确定性 StreamFn：按脚本依次产出「工具调用轮 → 最终回答轮」。
 * 完整遵循 AssistantMessageEventStream 协议（start → done → end），
 * 使真实 AgentLoop 走完 toolUse/stop 两轮完整生命周期。
 */
export function createPiDeterministicStreamFn(script: PiDeterministicScript = {}): StreamFn {
  const toolCalls = script.toolCalls ?? [];
  const finalText = script.finalText ?? '[pi-agent-core] 目标已完成（本地确定性后端）';
  return (_model, context) => {
    const stream = createAssistantMessageEventStream();
    const alreadyCalledTool = context.messages.some(
      (m) => m.role === 'assistant' && m.content.some((c) => c.type === 'toolCall')
    );
    const wantsTool = toolCalls.length > 0 && !alreadyCalledTool;
    const message: AssistantMessage = wantsTool
      ? {
          role: 'assistant',
          content: toolCalls.map((call, i) => ({
            type: 'toolCall' as const,
            id: `pi_call_${i + 1}`,
            name: call.name,
            arguments: call.arguments,
          })),
          api: 'unknown',
          provider: 'uni-local',
          model: _model.id,
          usage: zeroUsage(64, 32),
          stopReason: 'toolUse' as const,
          timestamp: Date.now(),
        }
      : {
          role: 'assistant',
          content: [{ type: 'text', text: finalText }],
          api: 'unknown',
          provider: 'uni-local',
          model: _model.id,
          usage: zeroUsage(96, 48),
          stopReason: 'stop',
          timestamp: Date.now(),
        };
    stream.push({ type: 'start', partial: message });
    stream.push({ type: 'done', reason: wantsTool ? 'toolUse' : 'stop', message });
    stream.end(message);
    return stream;
  };
}

/**
 * 创建标准工具集：真实 AgentTool 定义（typebox schema 校验 + execute 执行体）。
 */
export function createPiAgentTools(context: PiAgentToolContext = {}): AgentTool<any, any>[] {
  const memoryStore = context.memoryStore ?? new Map<string, string>();

  const memoryLookup = {
    name: 'memory_lookup',
    label: '记忆检索',
    description: '在 Communication & Memory 本地记忆库中按关键词检索相关条目',
    parameters: Type.Object({
      query: Type.String({ description: '检索关键词' }),
      limit: Type.Optional(Type.Number({ description: '返回条数上限', default: 5 })),
    }),
    execute: async (_toolCallId: string, params: { query: string; limit?: number }) => {
      const limit = typeof params.limit === 'number' && params.limit > 0 ? params.limit : 5;
      const hits: Array<string> = [];
      for (const [key, value] of memoryStore) {
        if (key.includes(params.query) || value.includes(params.query)) {
          hits.push(`${key}: ${value}`);
          if (hits.length >= limit) break;
        }
      }
      return {
        content: [
          {
            type: 'text',
            text:
              hits.length > 0
                ? `检索到 ${hits.length} 条记忆:\n${hits.join('\n')}`
                : `未检索到与 "${params.query}" 相关的记忆`,
          },
        ],
        details: { query: params.query, hitCount: hits.length },
      };
    },
  };

  const contextPointerReport = {
    name: 'context_pointer_report',
    label: '上下文指针校验',
    description: '校验 uni:// 上下文指针格式并返回其轨道归属报告',
    parameters: Type.Object({
      pointer: Type.String({ description: '形如 uni://domain/kind/id 的指针' }),
    }),
    execute: async (_toolCallId: string, params: { pointer: string }) => {
      const valid = /^uni:\/\/[a-z0-9_-]+(\/[a-z0-9_-]+)+$/i.test(params.pointer);
      return {
        content: [
          {
            type: 'text',
            text: valid
              ? `指针 ${params.pointer} 格式合法，已纳入注入轨上下文`
              : `指针 ${params.pointer} 格式非法（期望 uni://domain/kind/id）`,
          },
        ],
        details: { pointer: params.pointer, valid },
      };
    },
  };

  // typebox Static<any> 的条件类型在泛型边界处不可直接协变，经 unknown 收敛为 AgentTool<any, any>[]
  return [memoryLookup, contextPointerReport] as unknown as AgentTool<any, any>[];
}

export interface PiAgentCoreBridgeOptions {
  agentId?: string;
  displayName?: string;
  agentTypeName?: string;
  systemPrompt?: string;
  /** 自定义工具集；缺省使用 createPiAgentTools() 标准集 */
  tools?: AgentTool<any, any>[];
  /** 自定义流后端；缺省使用本地确定性流 */
  streamFn?: StreamFn;
  /** 本地确定性流脚本（streamFn 未覆盖时生效） */
  script?: PiDeterministicScript;
  /** 挂载到注入轨的上下文指针 */
  contextPointers?: string[];
  /** 共享遥测采集器；缺省内部新建 */
  telemetry?: TelemetryCollector;
  /** memory_lookup 工具背后的记忆库 */
  memoryStore?: Map<string, string>;
}

export interface PiAgentCoreRunResult {
  ok: boolean;
  agentId: string;
  finalText: string;
  transcript: AgentMessage[];
  toolInvocations: Array<{ toolName: string; isError: boolean }>;
  telemetry: {
    tracks: PiTelemetryTrack[];
    spanCounts: Record<PiTelemetryTrack, number>;
    totalTokens: { input: number; output: number; total: number };
    session: AgentTelemetrySession;
  };
  error?: string;
}

/**
 * PiAgentCoreBridge：将本地源码包 @uni/pi-agent 的真实 Agent 运行时
 * 桥接到 UniEngine 三轨遥测体系。
 */
export class PiAgentCoreBridge {
  public readonly agentId: string;
  private readonly agent: Agent;
  private readonly telemetry: TelemetryCollector;
  private readonly contextPointers: string[];
  private readonly toolInvocations: Array<{ toolName: string; isError: boolean }> = [];
  private turnCount = 0;
  private messageStartMs: number | undefined;
  private toolStartMs: number | undefined;

  constructor(options: PiAgentCoreBridgeOptions = {}) {
    this.agentId = options.agentId ?? `pi_agent_${Date.now().toString(36)}`;
    this.telemetry = options.telemetry ?? new TelemetryCollector();
    this.contextPointers = [...(options.contextPointers ?? [])];
    const tools = options.tools ?? createPiAgentTools({ memoryStore: options.memoryStore });
    const streamFn = options.streamFn ?? createPiDeterministicStreamFn(options.script);

    this.telemetry.registerSession({
      agentId: this.agentId,
      agentTypeName: options.agentTypeName ?? 'PiAgentCoreWorker',
      displayName: options.displayName ?? 'pi-agent-core 工作区运行时',
    });

    this.agent = new Agent({
      streamFn,
      initialState: {
        systemPrompt:
          options.systemPrompt ??
          '你是 UniEngine 内嵌的 pi-agent-core 工作区代理，负责目标推理、工具调度与记忆沉淀。',
        model: createPiLocalModel(),
        thinkingLevel: 'off',
        tools,
      },
      transformContext: async (messages) => {
        this.recordSpan('injection', '上下文挂载与记忆注入', {
          mountedPointers: this.contextPointers,
          messageCount: messages.length,
          turn: this.turnCount,
        });
        return messages;
      },
    });

    this.agent.subscribe((event) => this.onAgentEvent(event));
  }

  private recordSpan(track: PiTelemetryTrack, label: string, details?: Record<string, unknown>): void {
    const endMs = Date.now();
    this.telemetry.recordGanttSpan(this.agentId, {
      track,
      label,
      startMs: endMs - 1,
      endMs,
      details,
    });
  }

  private onAgentEvent(event: AgentEvent): void {
    switch (event.type) {
      case 'turn_start':
        this.turnCount += 1;
        break;
      case 'message_start':
        if (event.message.role === 'assistant') {
          this.messageStartMs = Date.now();
        }
        break;
      case 'message_end':
        if (event.message?.role === 'assistant') {
          const endMs = Date.now();
          const assistant = event.message as AssistantMessage;
          this.telemetry.recordGanttSpan(this.agentId, {
            track: 'reasoning',
            label: `推理轮次 #${this.turnCount}（${assistant.stopReason}）`,
            startMs: this.messageStartMs ?? endMs - 1,
            endMs,
            details: {
              stopReason: assistant.stopReason,
              contentBlocks: assistant.content.length,
              toolCallCount: assistant.content.filter((c) => c.type === 'toolCall').length,
            },
          });
          this.telemetry.recordTokens(this.agentId, assistant.usage.input, assistant.usage.output);
          this.telemetry.appendLog(
            this.agentId,
            `推理轨完成一轮：stopReason=${assistant.stopReason}`
          );
          this.messageStartMs = undefined;
        }
        break;
      case 'tool_execution_start':
        this.toolStartMs = Date.now();
        break;
      case 'tool_execution_end': {
        const endMs = Date.now();
        this.telemetry.recordGanttSpan(this.agentId, {
          track: 'tool',
          label: `工具执行 ${event.toolName}`,
          startMs: this.toolStartMs ?? endMs - 1,
          endMs,
          details: { toolCallId: event.toolCallId, isError: event.isError },
        });
        this.toolInvocations.push({ toolName: event.toolName, isError: event.isError });
        this.telemetry.appendLog(
          this.agentId,
          `工具轨执行 ${event.toolName}（${event.isError ? '失败' : '成功'}）`
        );
        this.toolStartMs = undefined;
        break;
      }
      default:
        break;
    }
  }

  /** 订阅底层 Agent 原始事件（透出真实事件总线） */
  public subscribe(listener: (event: AgentEvent, signal: AbortSignal) => Promise<void> | void): () => void {
    return this.agent.subscribe(listener);
  }

  public get agentState() {
    return this.agent.state;
  }

  /** 注入一条 steering 消息（注入轨） */
  public steer(text: string): void {
    this.recordSpan('injection', 'Steering 中途指令注入', { text });
    this.agent.steer({ role: 'user', content: text, timestamp: Date.now() });
  }

  /** 驱动一次完整目标执行：prompt → 真实 AgentLoop → 工具执行 → 最终回答 */
  public async run(objective: string): Promise<PiAgentCoreRunResult> {
    this.telemetry.appendLog(this.agentId, `接收目标: ${objective}`);
    this.recordSpan('injection', '目标与上下文指针初始挂载', {
      objective,
      mountedPointers: this.contextPointers,
    });
    if (this.telemetry.getSession(this.agentId)) {
      const session = this.telemetry.getSession(this.agentId)!;
      session.currentObjective = objective;
      session.status = 'BUSY';
    }

    let error: string | undefined;
    try {
      await this.agent.prompt(objective);
      await this.agent.waitForIdle();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }

    const session = this.telemetry.getSession(this.agentId);
    const transcript = this.agent.state.messages;
    const lastAssistant = [...transcript]
      .reverse()
      .find((m): m is AssistantMessage => m.role === 'assistant' && m.stopReason === 'stop');
    const finalText =
      lastAssistant?.content.find((c): c is { type: 'text'; text: string } => c.type === 'text')
        ?.text ?? '';

    const spanCounts: Record<PiTelemetryTrack, number> = { reasoning: 0, tool: 0, injection: 0 };
    for (const span of session?.ganttSpans ?? []) {
      spanCounts[span.track] += 1;
    }
    if (session) {
      session.status = 'IDLE';
    }

    return {
      ok: !error && this.agent.state.errorMessage === undefined,
      agentId: this.agentId,
      finalText,
      transcript,
      toolInvocations: [...this.toolInvocations],
      telemetry: {
        tracks: ['reasoning', 'tool', 'injection'],
        spanCounts,
        totalTokens: session?.totalTokens ?? { input: 0, output: 0, total: 0 },
        session: session!,
      },
      error: error ?? this.agent.state.errorMessage,
    };
  }
}

/** 便捷工厂：一步创建 bridge 并执行目标 */
export async function runPiAgentCoreObjective(
  objective: string,
  options: PiAgentCoreBridgeOptions = {}
): Promise<PiAgentCoreRunResult> {
  const bridge = new PiAgentCoreBridge(options);
  return bridge.run(objective);
}
