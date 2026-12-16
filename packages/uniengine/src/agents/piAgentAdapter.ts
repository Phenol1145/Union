/**
 * PiAgentAdapter — 官方标准 pi-agent 源码包 (@uni/pi-agent, vendored 1.5.2) 真实驱动核适配层
 *
 * 将 @uni/pi-agent 的核心概念深度接入 UniEngine：
 * - `Agent` 实例：有状态推理循环（工具编排 / steering / follow-up 队列）
 * - `AgentMessage` 消息流转：user / assistant / toolResult 统一转写
 * - `ToolDefinition` (AgentTool)：UniGateway 底座能力动态映射为 pi-agent 工具
 * - `transformContext`：推理前自动从 CommunicationMemoryEngine 检索记忆并注入
 * - `agent.subscribe(event)`：流式 Thought / Tool 阶段 / Memory 注入实时
 *   同步至 TelemetryCollector 三轨甘特图（reasoning / tool / injection）与日志流
 */
import { Agent } from '@uni/pi-agent';
import type {
  AgentEvent,
  AgentMessage,
  AgentTool,
  AgentToolResult,
  StreamFn,
  ThinkingLevel,
} from '@uni/pi-agent';
import { AssistantMessageEventStream } from '@uni/pi-agent';
import type { AssistantMessage, JsonObject, Message, Usage } from '@uni/pi-agent';

import type { AgentEntityInstance, AgentModelConfig } from './index.js';
import type { TelemetryCollector, CommunicationMemoryEngine, CommunicationMemoryEntry } from './index.js';
import type { UniVault } from '../vault/index.js';
import type { UniDatabase } from '../db/index.js';
import type { LabRichOutput, MatrixRunner, PtcLanguage } from '../ptc/index.js';
import { createMindMapDocument, createMindMapNode } from '../map/index.js';
import type { MindMapDocument } from '../map/index.js';

// 透出官方核心类型（便于下游仅经 @uni/uniengine 即可对接 pi-agent 概念）
export type {
  AgentEvent,
  AgentMessage,
  AgentTool,
  AgentToolResult,
  StreamFn,
  ThinkingLevel,
} from '@uni/pi-agent';

// ---------- 基础工具函数 ----------

function emptyUsage(input = 0, output = 0): Usage {
  return {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

/** 由 Entity 声明中的模型配置构造 pi-ai Model 描述符 */
export function piModelFromConfig(config: AgentModelConfig): Record<string, unknown> {
  return {
    id: config.model,
    name: config.model,
    api: 'openai-completions',
    provider: config.provider,
    baseUrl: '',
    reasoning: Boolean(config.variant && config.variant !== 'off'),
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: config.maxTokens ?? 8192,
  };
}

// ---------- 脚本化 StreamFn（离线自证 / 测试注入用） ----------

export interface ScriptedTurn {
  /** 本轮思考（Thinking）内容 */
  thinking?: string;
  /** 本轮正文回答 */
  text?: string;
  /** 本轮发起的工具调用 */
  toolCalls?: Array<{ name: string; args: JsonObject }>;
}

export interface ScriptedStreamOptions {
  /** 每轮推理前的延迟（模拟真实网络流式耗时；中断测试可用） */
  turnDelayMs?: number;
}

function emitScriptedTurn(
  stream: AssistantMessageEventStream,
  step: ScriptedTurn,
  idx: number,
  model: unknown,
  usage?: Usage
): void {
  const modelId = (model as { id?: string })?.id ?? 'scripted-model';
  const provider = (model as { provider?: string })?.provider ?? 'scripted';
  const base = {
    role: 'assistant' as const,
    api: 'openai-completions' as const,
    provider,
    model: modelId,
    usage: usage ?? emptyUsage(64 + idx * 16, 24 + idx * 8),
  };

  const partial: AssistantMessage = {
    ...base,
    content: [],
    stopReason: step.toolCalls?.length ? 'toolUse' : 'stop',
    timestamp: Date.now(),
  };
  const content: AssistantMessage['content'] = [];
  const snapshot = (): AssistantMessage => ({
    ...base,
    content: JSON.parse(JSON.stringify(content)) as AssistantMessage['content'],
    stopReason: step.toolCalls?.length ? 'toolUse' : 'stop',
    timestamp: partial.timestamp,
  });

  stream.push({ type: 'start', partial });

  let contentIndex = 0;
  if (step.thinking) {
    content.push({ type: 'thinking', thinking: '' });
    stream.push({ type: 'thinking_start', contentIndex, partial: snapshot() });
    stream.push({ type: 'thinking_delta', contentIndex, delta: step.thinking, partial: snapshot() });
    content[contentIndex] = { type: 'thinking', thinking: step.thinking };
    stream.push({ type: 'thinking_end', contentIndex, content: step.thinking, partial: snapshot() });
    contentIndex += 1;
  }
  if (step.text) {
    content.push({ type: 'text', text: '' });
    stream.push({ type: 'text_start', contentIndex, partial: snapshot() });
    stream.push({ type: 'text_delta', contentIndex, delta: step.text, partial: snapshot() });
    content[contentIndex] = { type: 'text', text: step.text };
    stream.push({ type: 'text_end', contentIndex, content: step.text, partial: snapshot() });
    contentIndex += 1;
  }
  if (step.toolCalls?.length) {
    for (const tc of step.toolCalls) {
      stream.push({ type: 'toolcall_start', contentIndex, partial: snapshot() });
      const toolCall = {
        type: 'toolCall' as const,
        id: `call_${idx}_${contentIndex}_${Math.random().toString(36).slice(2, 8)}`,
        name: tc.name,
        arguments: tc.args,
      };
      content.push(toolCall);
      stream.push({
        type: 'toolcall_end',
        contentIndex,
        toolCall,
        partial: snapshot(),
      });
      contentIndex += 1;
    }
  }

  const finalMessage: AssistantMessage = {
    ...base,
    content: JSON.parse(JSON.stringify(content)) as AssistantMessage['content'],
    stopReason: step.toolCalls?.length ? 'toolUse' : 'stop',
    timestamp: Date.now(),
  };
  stream.push({
    type: 'done',
    reason: step.toolCalls?.length ? 'toolUse' : 'stop',
    message: finalMessage,
  });
}

/**
 * 构造脚本化 StreamFn：按脚本逐轮产出合规的 AssistantMessageEventStream。
 * 严格遵守 pi-ai 事件协议：start → thinking/text/toolcall 增量 → done。
 * 检测到新 prompt（上下文末尾为 user 消息）时自动从头回放脚本，保证多次运行确定性。
 */
export function createScriptedStreamFn(
  script: ScriptedTurn[],
  options: ScriptedStreamOptions = {}
): StreamFn {
  let turnIndex = 0;
  return (model, context, streamOptions) => {
    const messages = (context as { messages?: Array<{ role?: string }> })?.messages ?? [];
    const lastRole = messages[messages.length - 1]?.role;
    if (lastRole === 'user') {
      turnIndex = 0; // 新 prompt：脚本从头回放
    }
    const idx = Math.min(turnIndex++, script.length - 1);
    const step: ScriptedTurn = script[idx] ?? { text: '(脚本耗尽，收束回答)' };
    const stream = new AssistantMessageEventStream();

    const delay = options.turnDelayMs ?? 0;
    if (delay > 0) {
      setTimeout(() => {
        if (streamOptions?.signal?.aborted) {
          stream.push({
            type: 'error',
            reason: 'aborted',
            error: {
              role: 'assistant' as const,
              api: 'openai-completions' as const,
              provider: 'scripted',
              model: (model as { id?: string })?.id ?? 'scripted-model',
              usage: emptyUsage(0, 0),
              content: [],
              stopReason: 'aborted',
              errorMessage: '运行已被终止 (aborted by terminate)',
              timestamp: Date.now(),
            } as AssistantMessage,
          });
          return;
        }
        emitScriptedTurn(stream, step, idx, model);
      }, delay);
    } else {
      emitScriptedTurn(stream, step, idx, model);
    }
    return stream;
  };
}

// ---------- 内置本地对话 StreamFn（无外部 API Key 的开箱即用交互核） ----------

export interface LocalChatStreamDeps {
  /** 通信与记忆引擎（"记忆/之前说过" 类问题回溯检索） */
  memory?: CommunicationMemoryEngine;
  /** 会话可用工具名清单（决定本地核是否发起 vault_read / db_query 工具调用） */
  toolNames?: string[];
  /** 会话显示名（回复口吻个性化） */
  displayName?: string;
}

function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => ((c as { type?: string }).type === 'text' ? (c as { text?: string }).text ?? '' : ''))
      .join('');
  }
  return '';
}

function buildLocalChatTurn(
  messages: Array<{ role?: string; content?: unknown }>,
  toolNames: Set<string>,
  deps: LocalChatStreamDeps
): ScriptedTurn {
  const last = messages[messages.length - 1];
  const persona = deps.displayName ? `${deps.displayName}` : 'UniAgents 本地对话核';

  // 工具结果轮：整理为面向用户的答复
  if (last?.role === 'toolResult') {
    const meta = last as { toolName?: string; isError?: boolean };
    const resultText = textOfContent(last.content).slice(0, 400);
    return {
      thinking: `工具 ${meta.toolName ?? 'tool'} 已返回，整理为结构化答复`,
      text: [
        `已完成 \`${meta.toolName ?? 'tool'}\` 工具调用${meta.isError ? '（执行失败）' : ''}，返回结果：`,
        '',
        resultText || '（工具未返回文本内容）',
        '',
        '如需基于该结果继续深入（改写导图 / 过滤数据 / 沉淀记忆），直接告诉我下一步即可。',
      ].join('\n'),
    };
  }

  const userText = last?.role === 'user' ? textOfContent(last.content) : '';
  const userTurnCount = messages.filter((m) => m.role === 'user').length;

  // 打招呼
  if (/^\s*(你好|您好|hi|hello|嗨|在吗|在么)/i.test(userText)) {
    return {
      thinking: '用户在打招呼：热情响应并给出能力引导',
      text: [
        `你好！我是 ${persona}（本地内置对话核，无需外部 API Key 即可交互）。`,
        '',
        '我可以：',
        '1. 读取 / 写入 Vault 导图（提到 `xxx.um` 即自动调用 vault_read）',
        '2. 查询 UniDataset 数据表（提到数据表 ID 即自动调用 db_query）',
        '3. 回溯会话记忆（问"之前说过什么"即可）',
        '',
        '当前是纯本地确定性应答；接入真实 Provider 后同一会话可无缝切换为真实模型驱动。',
      ].join('\n'),
    };
  }

  // Vault 导图读取意图
  const umMatch = userText.match(/[\w\u4e00-\u9fa5./-]+\.um\b/i);
  if (umMatch && toolNames.has('vault_read')) {
    return {
      thinking: `识别到导图读取意图（${umMatch[0]}），发起 vault_read 工具调用`,
      toolCalls: [{ name: 'vault_read', args: { file: umMatch[0] } }],
    };
  }

  // 数据表查询意图
  const tableMatch =
    userText.match(/unidataset:\/\/tables\/([A-Za-z0-9_-]+)/) ??
    userText.match(/(?:数据表|查询表|表|table)\s*[：:#/]*\s*`?([A-Za-z][A-Za-z0-9_-]{2,})`?/i);
  if (tableMatch && toolNames.has('db_query')) {
    return {
      thinking: `识别到数据表查询意图（${tableMatch[1]}），发起 db_query 工具调用`,
      toolCalls: [{ name: 'db_query', args: { id: tableMatch[1] } }],
    };
  }

  // 记忆回溯意图
  if (/记忆|回忆|之前说过|之前聊|上文|memory/i.test(userText) && deps.memory) {
    let hits: CommunicationMemoryEntry[] = [];
    try {
      hits = deps.memory
        .query({ textSearch: userText.slice(0, 60), filter: { status: 'ACTIVE' } })
        .slice(0, 3);
    } catch {
      hits = [];
    }
    return {
      thinking: `记忆回溯检索命中 ${hits.length} 条，归纳答复`,
      text:
        hits.length > 0
          ? [
              `我回溯了通信记忆库，找到 ${hits.length} 条相关记录：`,
              '',
              ...hits.map((h, i) => `${i + 1}. **${h.topic}** — ${h.content.slice(0, 120)}`),
              '',
              '以上即我们此前沉淀的上下文，可基于它继续展开。',
            ].join('\n')
          : '我在通信记忆库中没有检索到与此相关的历史记录——这似乎是我们首次讨论该话题。继续聊下去后，重要结论会被自动沉淀为记忆。',
    };
  }

  // 默认：多轮感知的确定性应答
  const echo = userText.slice(0, 120);
  return {
    thinking: `第 ${userTurnCount} 轮对话：结合历史上下文组织回答`,
    text: [
      `收到你的消息：「${echo}」`,
      '',
      `这是我们的第 ${userTurnCount} 轮对话。作为 ${persona}，我当前的判断：`,
      '1. 你的诉求已被完整记入会话转写（跨轮持久，可随时回溯）',
      '2. 如涉及导图 / 数据表 / 记忆检索，我会自动调用对应底座工具',
      '3. 每轮对话均产生 token 计量与 reasoning / tool / injection 三轨甘特打点',
      '',
      '提示：发送包含 `xxx.um` 或数据表 ID 的消息可以看到真实的工具调用链路。',
    ].join('\n'),
  };
}

/**
 * 内置本地对话 StreamFn：无外部 API Key 时的开箱即用交互核。
 * - 感知多轮对话历史（轮次引用 / 记忆回溯）
 * - 按意图发起 vault_read / db_query 真实工具调用并整理结果
 * - 产出 thinking + text 双段内容与真实 token 计量
 */
export function createLocalChatStreamFn(deps: LocalChatStreamDeps = {}): StreamFn {
  const toolNames = new Set(deps.toolNames ?? []);
  return (model, context) => {
    const stream = new AssistantMessageEventStream();
    const messages =
      (context as { messages?: Array<{ role?: string; content?: unknown }> })?.messages ?? [];
    const step = buildLocalChatTurn(messages, toolNames, deps);
    const idx = messages.filter((m) => m.role === 'assistant').length;
    const userText = textOfContent(messages[messages.length - 1]?.content);
    const outputChars =
      (step.text ?? '').length + (step.thinking ?? '').length + JSON.stringify(step.toolCalls ?? []).length;
    const usage = emptyUsage(
      48 + Math.ceil(userText.length / 4) + messages.length * 6,
      24 + Math.ceil(outputChars / 4)
    );
    emitScriptedTurn(stream, step, idx, model, usage);
    return stream;
  };
}

// ---------- UniGateway 底座能力 → pi-agent 工具映射 ----------

type JsonSchemaLike = Record<string, unknown>;

/** 将 UniGateway 暴露的底座能力动态映射为 pi-agent ToolDefinition 集合 */
export function createGatewayTools(deps: {
  vault?: UniVault;
  db?: UniDatabase;
  matrixRunner?: MatrixRunner;
}): AgentTool<any>[] {
  const tools: AgentTool<any>[] = [];

  if (deps.vault) {
    const vault = deps.vault;
    tools.push({
      name: 'vault_read',
      label: '读取导图',
      description: '从 UniGateway Vault 读取指定 .um 导图文档，返回文档结构与根节点摘要。',
      parameters: {
        type: 'object',
        properties: { file: { type: 'string', description: '仓库内相对路径，如 "架构图.um"' } },
        required: ['file'],
        additionalProperties: false,
      } as JsonSchemaLike as never,
      async execute(_toolCallId, params): Promise<AgentToolResult<unknown>> {
        const { file } = params as { file: string };
        const wrapper = await vault.readMap(file);
        const doc = wrapper.document as MindMapDocument;
        return {
          content: [
            {
              type: 'text',
              text: `导图「${doc.name}」根节点: ${doc.root?.text ?? ''}，子节点 ${doc.root?.children?.length ?? 0} 个`,
            },
          ],
          details: { file, name: doc.name, rootText: doc.root?.text },
        };
      },
    });

    tools.push({
      name: 'vault_write',
      label: '写入导图',
      description: '在 UniGateway Vault 中原子写入一张导图（根节点文本 + 子节点文本列表）。',
      parameters: {
        type: 'object',
        properties: {
          file: { type: 'string', description: '目标相对路径' },
          name: { type: 'string', description: '导图名称' },
          rootText: { type: 'string', description: '根节点文本' },
          childrenTexts: { type: 'array', items: { type: 'string' }, description: '子节点文本列表' },
        },
        required: ['file', 'name', 'rootText'],
        additionalProperties: false,
      } as JsonSchemaLike as never,
      async execute(_toolCallId, params): Promise<AgentToolResult<unknown>> {
        const { file, name, rootText, childrenTexts } = params as {
          file: string;
          name: string;
          rootText: string;
          childrenTexts?: string[];
        };
        const doc = createMindMapDocument({
          name,
          root: createMindMapNode({
            text: rootText,
            children: (childrenTexts ?? []).map((t) => createMindMapNode({ text: t })),
          }),
        });
        const written = await vault.writeMap(file, doc as never);
        return {
          content: [{ type: 'text', text: `已写入导图 ${written.file} (hash ${written.hash})` }],
          details: { file: written.file, hash: written.hash },
        };
      },
    });
  }

  if (deps.db) {
    const db = deps.db;
    tools.push({
      name: 'db_query',
      label: '查询数据表',
      description: '通过 UniGateway 强模式 Table-DB 查询数据集表：行过滤 / 列投影 / 截断。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '数据表 ID' },
          rowFilter: { type: 'object', description: '行等值过滤条件', additionalProperties: true },
          columns: { type: 'array', items: { type: 'string' }, description: '列投影' },
          limit: { type: 'number', description: '返回行数上限' },
        },
        required: ['id'],
        additionalProperties: false,
      } as JsonSchemaLike as never,
      async execute(_toolCallId, params): Promise<AgentToolResult<unknown>> {
        const { id, rowFilter, columns, limit } = params as {
          id: string;
          rowFilter?: Record<string, unknown>;
          columns?: string[];
          limit?: number;
        };
        const result = await db.queryTable({ id, rowFilter, columns, limit });
        if (!result) {
          throw new Error(`数据表不存在: ${id}`);
        }
        const cellsPreview = result.rows
          .slice(0, 20)
          .map((r) => JSON.stringify(r.cells))
          .join(', ');
        return {
          content: [
            {
              type: 'text',
              text: `表 ${id} 命中 ${result.total} 行，返回 ${result.rows.length} 行: ${cellsPreview}`,
            },
          ],
          details: { id, total: result.total, rowCount: result.rows.length },
        };
      },
    });
  }

  if (deps.matrixRunner) {
    const matrixRunner = deps.matrixRunner;
    tools.push({
      name: 'ptc_execute',
      label: 'PTC 执行切片',
      description: '在 PTC MatrixRunner 上执行 8 类正交执行切片（node / python / bash），返回输出。',
      parameters: {
        type: 'object',
        properties: {
          language: { type: 'string', enum: ['node', 'python', 'bash'], description: '执行语言' },
          code: { type: 'string', description: '待执行代码' },
          timeoutMs: { type: 'number', description: '超时毫秒数' },
        },
        required: ['language', 'code'],
        additionalProperties: false,
      } as JsonSchemaLike as never,
      async execute(_toolCallId, params): Promise<AgentToolResult<unknown>> {
        const { language, code, timeoutMs } = params as {
          language: PtcLanguage;
          code: string;
          timeoutMs?: number;
        };
        const result = await matrixRunner.runSlice({
          language,
          code,
          stateful: false,
          batch: false,
          blocking: true,
          timeoutMs,
        });
        if (!result.ok) {
          throw new Error(`PTC 切片执行失败: ${result.error ?? 'unknown error'}`);
        }
        return {
          content: [{ type: 'text', text: result.output }],
          details: {
            language,
            durationMs: result.durationMs,
            sessionId: result.sessionId,
            kernelKind: result.kernelKind,
            executionCount: result.executionCount,
            richOutputs: result.richOutputs,
            stdout: result.stdout,
            stderr: result.stderr,
          },
        };
      },
    });
  }

  return tools;
}

// ---------- PiAgentAdapter 主体 ----------

export interface PiAgentToolExecutionEvent {
  agentId: string;
  agentName: string;
  typeName: string;
  toolCallId: string;
  toolName: string;
  args?: unknown;
  ok: boolean;
  durationMs: number;
  outputPreview?: string;
  error?: string;
  richOutputs?: LabRichOutput[];
  language?: string;
  codeOrArgs?: string;
  sessionId?: string;
}

export interface PiAgentAdapterDeps {
  /** 关联的声明式 Agent 实体（规格 / 模型配置 / 显示名） */
  entity: AgentEntityInstance;
  /** 遥测采集器（三轨甘特 + 日志流 + Token 计量） */
  telemetry: TelemetryCollector;
  /** 通信与记忆引擎：transformContext 记忆检索 + 运行回溯沉淀 */
  commMemory: CommunicationMemoryEngine;
  /** 动态映射好的 pi-agent 工具集 */
  tools: AgentTool<any>[];
  /** 注入的流式推理函数（真实 Provider 或脚本化） */
  streamFn: StreamFn;
  /** 系统提示词（缺省由实体声明生成） */
  systemPrompt?: string;
  /** 推理档位（缺省 off） */
  thinkingLevel?: ThinkingLevel;
  /** 单次运行内记忆注入上限（缺省 3） */
  maxMemoryInjections?: number;
  /** Optional tool execution observability hook */
  onToolExecution?: (event: PiAgentToolExecutionEvent) => void;
}

/** 可 JSON 序列化的转写快照 */
export interface TranscriptEntry {
  role: string;
  text?: string;
  thinking?: string;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  stopReason?: string;
}

export interface PiAgentRunResult {
  ok: boolean;
  agentId: string;
  typeName: string;
  objective: string;
  summary: string;
  turns: number;
  toolCalls: Array<{ toolName: string; ok: boolean; durationMs: number }>;
  injectedMemoryPointers: string[];
  outputPointers: string[];
  transcript: TranscriptEntry[];
  error?: string;
}

interface ReasoningSpanTracker {
  startMs: number;
  thinking: string;
  text: string;
  label: string;
}

/**
 * PiAgentAdapter：包装官方 Agent 实例，打通
 * 记忆注入（transformContext）→ pi-agent 推理循环 → 三轨甘特遥测（subscribe）
 */
export class PiAgentAdapter {
  public readonly agentId: string;
  public readonly agent: Agent;

  private readonly deps: PiAgentAdapterDeps;
  private readonly injectedEntryIds = new Set<string>();
  private readonly openToolSpans = new Map<string, { startMs: number; toolName: string; args?: unknown }>();

  private runState: {
    running: boolean;
    objective: string;
    turns: number;
    toolCalls: Array<{ toolName: string; ok: boolean; durationMs: number }>;
    injectedPointers: string[];
    outputPointers: string[];
    error?: string;
    finalText: string;
  } | null = null;

  constructor(deps: PiAgentAdapterDeps) {
    this.deps = deps;
    this.agentId = deps.entity.id;

    this.agent = new Agent({
      initialState: {
        systemPrompt:
          deps.systemPrompt ??
          [
            `你是 ${deps.entity.declaration.displayName}（${deps.entity.declaration.typeName}）。`,
            deps.entity.declaration.description,
            '你可以调用 UniGateway 底座工具（vault / db / ptc）完成目标，并输出简明总结。',
          ].join('\n'),
        model: piModelFromConfig(deps.entity.declaration.model) as never,
        thinkingLevel: deps.thinkingLevel ?? 'off',
        tools: deps.tools,
        messages: [],
      },
      streamFn: deps.streamFn,
      toolExecution: 'sequential',
      convertToLlm: (messages) => messages as Message[],
      transformContext: (messages, signal) => this.transformContext(messages, signal),
    });

    this.agent.subscribe((event) => {
      void this.onAgentEvent(event);
    });
  }

  /** 是否有运行中的 pi-agent 推理循环 */
  public get isRunning(): boolean {
    return this.agent.state.isStreaming || this.runState?.running === true;
  }

  /** 中止当前运行（Agent.abort → 传播至 streamFn / 工具执行） */
  public abort(): void {
    this.agent.abort();
  }

  /**
   * 注入一条中途 steering 消息：运行中的推理循环在当前轮结束后消化，
   * 同时向注入轨（injection）打甘特跨度与日志。
   */
  public steer(text: string): void {
    const startMs = Date.now();
    this.deps.telemetry.recordGanttSpan(this.agentId, {
      track: 'injection',
      label: `⚡ 中途插话注入: ${text.replace(/\s+/g, ' ').slice(0, 40)}`,
      startMs,
      endMs: Date.now(),
      details: { kind: 'steer', text: text.slice(0, 200) },
    });
    this.deps.telemetry.appendLog(this.agentId, `⚡ [pi-agent] 收到中途插话 (steer): ${text.slice(0, 80)}`);
    this.agent.steer({ role: 'user', content: text, timestamp: Date.now() } as AgentMessage);
  }

  /** 等待当前运行与全部事件监听器结算完成 */
  public async waitForIdle(): Promise<void> {
    await this.agent.waitForIdle();
  }

  /**
   * 驱动 pi-agent 执行目标：prompt → transformContext 记忆注入 → 推理循环 → 回溯记忆沉淀
   */
  public async run(objective: string): Promise<PiAgentRunResult> {
    if (this.runState?.running) {
      throw new Error(`Agent ${this.agentId} 已有运行中的任务`);
    }
    this.runState = {
      running: true,
      objective,
      turns: 0,
      toolCalls: [],
      injectedPointers: [],
      outputPointers: [],
      finalText: '',
    };
    this.injectedEntryIds.clear();
    this.deps.telemetry.appendLog(
      this.agentId,
      `🚀 [pi-agent] 接受目标: ${objective.slice(0, 80)}`
    );

    let runError: string | undefined;
    try {
      await this.agent.prompt(objective);
    } catch (e) {
      runError = e instanceof Error ? e.message : String(e);
    }
    if (!runError && this.runState.error) {
      runError = this.runState.error;
    }

    // 回溯记忆沉淀（失败不阻断结果返回）
    const summary =
      this.runState.finalText?.trim() ||
      `[${this.deps.entity.declaration.displayName}] pi-agent 运行结束：${this.runState.turns} 轮推理，${this.runState.toolCalls.length} 次工具调用。`;
    let epiloguePointer: string | undefined;
    try {
      const epilogue = await this.deps.commMemory.writeEntry({
        sender: this.deps.entity,
        topic: `任务执行回溯: ${objective.slice(0, 30)}`,
        content: summary,
        visibility: 'private',
        expectation: { required: false },
        tags: ['pi-agent', this.deps.entity.declaration.typeName],
      });
      epiloguePointer = epilogue.pointer.uri;
      this.runState.outputPointers.push(epiloguePointer);
      this.deps.telemetry.appendLog(this.agentId, `🧠 [pi-agent] 回溯记忆已沉淀: ${epiloguePointer}`);
    } catch (e) {
      this.deps.telemetry.appendLog(
        this.agentId,
        `⚠️ [pi-agent] 回溯记忆写入失败: ${e instanceof Error ? e.message : String(e)}`
      );
    }

    const ok = !runError;
    this.runState.running = false;
    this.deps.telemetry.appendLog(
      this.agentId,
      ok
        ? `🏁 [pi-agent] 运行完成: ${this.runState.turns} 轮 / ${this.runState.toolCalls.length} 次工具调用`
        : `🛑 [pi-agent] 运行终止: ${runError}`
    );

    return {
      ok,
      agentId: this.agentId,
      typeName: this.deps.entity.declaration.typeName,
      objective,
      summary,
      turns: this.runState.turns,
      toolCalls: this.runState.toolCalls.slice(),
      injectedMemoryPointers: this.runState.injectedPointers.slice(),
      outputPointers: Array.from(new Set(this.runState.outputPointers)),
      transcript: this.snapshotTranscript(),
      error: runError,
    };
  }

  /** 将 AgentMessage 转写为可 JSON 序列化的快照 */
  private snapshotTranscript(): TranscriptEntry[] {
    return this.agent.state.messages.map((m) => {
      const msg = m as unknown as Record<string, unknown>;
      if (msg.role === 'user') {
        const content = msg.content;
        const text =
          typeof content === 'string'
            ? content
            : Array.isArray(content)
              ? content
                  .map((c) => (c as { type: string; text?: string }).type === 'text' ? (c as { text: string }).text : '')
                  .join('')
              : '';
        return { role: 'user', text };
      }
      if (msg.role === 'assistant') {
        const content = (msg.content ?? []) as Array<{ type: string; text?: string; thinking?: string }>;
        return {
          role: 'assistant',
          text: content
            .filter((c) => c.type === 'text')
            .map((c) => c.text ?? '')
            .join(''),
          thinking:
            content
              .filter((c) => c.type === 'thinking')
              .map((c) => c.thinking ?? '')
              .join('') || undefined,
          stopReason: msg.stopReason as string | undefined,
        };
      }
      if (msg.role === 'toolResult') {
        const content = (msg.content ?? []) as Array<{ type: string; text?: string }>;
        return {
          role: 'toolResult',
          toolName: msg.toolName as string | undefined,
          toolCallId: msg.toolCallId as string | undefined,
          isError: Boolean(msg.isError),
          text: content.map((c) => c.text ?? '').join(''),
        };
      }
      return { role: String(msg.role ?? 'unknown') };
    });
  }

  // ---------- 上下文注入（transformContext） ----------

  private extractObjective(messages: AgentMessage[]): string {
    const last = messages[messages.length - 1] as { role?: string; content?: unknown } | undefined;
    if (!last || last.role !== 'user') return this.runState?.objective ?? '';
    const content = last.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content
        .map((c) => (c as { type: string; text?: string }).type === 'text' ? (c as { text: string }).text : '')
        .join(' ');
    }
    return '';
  }

  /**
   * 官方 AgentOptions.transformContext 钩子：
   * 推理前从 CommunicationMemoryEngine 检索相关记忆，作为 AgentMessage(user) 注入上下文，
   * 并向 TelemetryCollector 打点 injection 轨道甘特跨度。
   * 契约：绝不抛错，异常时原样返回消息。
   */
  private async transformContext(
    messages: AgentMessage[],
    signal?: AbortSignal
  ): Promise<AgentMessage[]> {
    try {
      if (signal?.aborted) return messages;
      if (this.injectedEntryIds.size >= (this.deps.maxMemoryInjections ?? 3)) return messages;

      // 仅在最后一条为 user 消息时注入（保证 provider 消息序合规）
      const last = messages[messages.length - 1] as { role?: string } | undefined;
      if (!last || last.role !== 'user') return messages;

      const startMs = Date.now();
      const objective = this.extractObjective(messages);
      if (!objective.trim()) return messages;

      const related: CommunicationMemoryEntry[] = this.deps.commMemory.query({
        textSearch: objective,
        filter: { status: 'ACTIVE' },
      });
      const fresh = related
        .filter((entry) => !this.injectedEntryIds.has(entry.id))
        .slice(0, (this.deps.maxMemoryInjections ?? 3) - this.injectedEntryIds.size);
      if (fresh.length === 0) return messages;

      const injectionLines = [
        '═══════ [Memory Injection: 相关记忆检索] ═══════',
        ...fresh.map(
          (entry, i) =>
            `[${i + 1}] ${entry.topic} — ${entry.content.slice(0, 160)} (pointer: ${entry.pointer.uri})`
        ),
        '═══════════════════════════════════════════════',
      ];
      const injectionMessage: AgentMessage = {
        role: 'user',
        content: injectionLines.join('\n'),
        timestamp: Date.now(),
      } as AgentMessage;

      for (const entry of fresh) {
        this.injectedEntryIds.add(entry.id);
        if (this.runState) this.runState.injectedPointers.push(entry.pointer.uri);
        this.deps.telemetry.appendLog(this.agentId, `💉 [pi-agent] 注入记忆: ${entry.topic} (${entry.pointer.uri})`);
      }

      this.deps.telemetry.recordGanttSpan(this.agentId, {
        track: 'injection',
        label: `记忆注入: ${fresh.length} 条 (${fresh.map((e) => e.topic.slice(0, 12)).join(' / ')})`,
        startMs,
        endMs: Date.now(),
        details: {
          injectedPointers: fresh.map((e) => e.pointer.uri),
          query: objective.slice(0, 120),
        },
      });

      return [...messages.slice(0, -1), injectionMessage, messages[messages.length - 1]];
    } catch {
      return messages;
    }
  }

  // ---------- 遥测打点（agent.subscribe → 三轨甘特 / 日志流） ----------

  private async onAgentEvent(event: AgentEvent): Promise<void> {
    const telemetry = this.deps.telemetry;
    const agentId = this.agentId;

    switch (event.type) {
      case 'agent_start': {
        telemetry.appendLog(agentId, '▶️ [pi-agent] 推理循环启动 (agent_start)');
        break;
      }
      case 'turn_start': {
        if (this.runState) this.runState.turns += 1;
        this.currentReasoning = null;
        telemetry.appendLog(agentId, `🧠 [pi-agent] Turn ${this.runState?.turns ?? '?'} 推理开始`);
        break;
      }
      case 'message_start': {
        const msg = event.message as { role?: string };
        if (msg?.role === 'assistant' && !this.currentReasoning) {
          this.currentReasoning = { startMs: Date.now(), thinking: '', text: '', label: `Turn ${this.runState?.turns ?? 1}` };
        }
        break;
      }
      case 'message_update': {
        const inner = event.assistantMessageEvent as
          | { type: string; delta?: string; content?: string }
          | undefined;
        if (!inner || !this.currentReasoning) break;
        if (inner.type === 'thinking_delta' && inner.delta) {
          this.currentReasoning.thinking += inner.delta;
          telemetry.appendLog(agentId, `💭 ${inner.delta}`);
        } else if (inner.type === 'text_delta' && inner.delta) {
          this.currentReasoning.text += inner.delta;
          telemetry.appendLog(agentId, `✍️ ${inner.delta}`);
        }
        break;
      }
      case 'message_end': {
        const msg = event.message as {
          role?: string;
          stopReason?: string;
          errorMessage?: string;
          usage?: Usage;
        };
        if (msg?.role === 'assistant') {
          if (this.currentReasoning) {
            const tracker = this.currentReasoning;
            const label =
              (tracker.thinking || tracker.text || 'assistant 推理').replace(/\s+/g, ' ').slice(0, 48) ||
              'assistant 推理';
            telemetry.recordGanttSpan(agentId, {
              track: 'reasoning',
              label,
              startMs: tracker.startMs,
              endMs: Date.now(),
              details: {
                thinking: tracker.thinking.slice(0, 500),
                text: tracker.text.slice(0, 500),
                stopReason: msg.stopReason,
              },
            });
            this.currentReasoning = null;
          }
          if (msg.usage) {
            telemetry.recordTokens(agentId, msg.usage.input, msg.usage.output);
          }
          if (msg.stopReason === 'error' || msg.stopReason === 'aborted') {
            if (this.runState) {
              this.runState.error = msg.errorMessage ?? `assistant 推理以 ${msg.stopReason} 结束`;
            }
          }
        }
        break;
      }
      case 'tool_execution_start': {
        this.openToolSpans.set(event.toolCallId, {
          startMs: Date.now(),
          toolName: event.toolName,
          args: (event as { args?: unknown }).args,
        });
        telemetry.appendLog(agentId, `🔧 [pi-agent] 工具调用开始: ${event.toolName}`);
        break;
      }
      case 'tool_execution_update': {
        telemetry.appendLog(agentId, `🔧 [pi-agent] ${event.toolName} 执行进度更新…`);
        break;
      }
      case 'tool_execution_end': {
        const open = this.openToolSpans.get(event.toolCallId);
        const startMs = open?.startMs ?? Date.now();
        const toolName = open?.toolName ?? event.toolName;
        const args = open?.args;
        this.openToolSpans.delete(event.toolCallId);

        const resultText = this.firstText(event.result);
        const durationMs = Math.max(1, Date.now() - startMs);
        telemetry.recordGanttSpan(agentId, {
          track: 'tool',
          label: `🔧 ${toolName}`,
          startMs,
          endMs: Date.now(),
          details: { toolCallId: event.toolCallId, isError: event.isError, output: resultText.slice(0, 200) },
        });
        telemetry.appendLog(
          agentId,
          event.isError
            ? `❌ [pi-agent] 工具 ${toolName} 失败: ${resultText.slice(0, 160)}`
            : `✅ [pi-agent] 工具 ${toolName} 完成: ${resultText.slice(0, 160)}`
        );
        if (this.runState) {
          this.runState.toolCalls.push({
            toolName,
            ok: !event.isError,
            durationMs,
          });
        }
        if (this.deps.onToolExecution) {
          try {
            const details =
              event.result && typeof event.result === 'object'
                ? ((event.result as { details?: Record<string, unknown> }).details ?? undefined)
                : undefined;
            const argsObj =
              args && typeof args === 'object' && !Array.isArray(args)
                ? (args as Record<string, unknown>)
                : undefined;
            const language =
              typeof details?.language === 'string'
                ? details.language
                : typeof argsObj?.language === 'string'
                  ? argsObj.language
                  : undefined;
            const codeOrArgs =
              toolName === 'ptc_execute' && typeof argsObj?.code === 'string'
                ? argsObj.code
                : args !== undefined
                  ? JSON.stringify(args)
                  : undefined;
            const richOutputs = Array.isArray(details?.richOutputs)
              ? (details.richOutputs as LabRichOutput[])
              : undefined;
            const sessionId =
              typeof details?.sessionId === 'string'
                ? details.sessionId
                : typeof argsObj?.sessionId === 'string'
                  ? argsObj.sessionId
                  : undefined;

            this.deps.onToolExecution({
              agentId,
              agentName: this.deps.entity.declaration.displayName,
              typeName: this.deps.entity.declaration.typeName,
              toolCallId: event.toolCallId,
              toolName,
              args,
              ok: !event.isError,
              durationMs,
              outputPreview: resultText || undefined,
              error: event.isError ? resultText || 'Tool execution failed' : undefined,
              richOutputs,
              language,
              codeOrArgs,
              sessionId,
            });
          } catch {
            // ignore observability hook failure
          }
        }
        break;
      }
      case 'turn_end': {
        const toolCount = event.toolResults.length;
        const assistant = event.message as { content?: Array<{ type: string; text?: string }> };
        const finalText = (assistant?.content ?? [])
          .filter((c) => c.type === 'text')
          .map((c) => c.text ?? '')
          .join('');
        if (finalText && this.runState) this.runState.finalText = finalText;
        telemetry.appendLog(agentId, `🔁 [pi-agent] Turn 结束（工具结果 ${toolCount} 条）`);
        break;
      }
      case 'agent_end': {
        telemetry.appendLog(agentId, '⏹️ [pi-agent] 推理循环结束 (agent_end)');
        break;
      }
    }
  }

  private currentReasoning: ReasoningSpanTracker | null = null;

  private firstText(result: unknown): string {
    if (!result || typeof result !== 'object') return '';
    const content = (result as { content?: unknown }).content;
    if (!Array.isArray(content)) return '';
    return content
      .map((c) => (c as { type?: string; text?: string }).type === 'text' ? (c as { text: string }).text : '')
      .join('');
  }
}
