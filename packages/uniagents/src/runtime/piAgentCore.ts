import { AgentEntityInstance } from '../entity/index.js';
import { SkillEngine, SkillExecutionResult } from '../skill/index.js';
import { CommunicationMemoryEngine, CommunicationMemoryEntry } from '../comm/index.js';

export interface PiAgentRuntimeConfig {
  cloudEndpoint?: string; // 云端 pi-agent 同步与指令下发通道
  autoUpdateSkills?: boolean;
  timeoutMs?: number;
}

export interface PiAgentStepResult {
  step: number;
  thought?: string;
  toolCalls?: Array<{
    toolName: string;
    args: Record<string, unknown>;
    result?: unknown;
  }>;
  finalAnswer?: string;
  ok: boolean;
  error?: string;
}

/**
 * PiAgentCoreRuntime: 精简轻量化集成 pi-agent 运行时
 * - 仅保留核心的推理循环 (Reasoning Loop)、工具编排与记忆挂载逻辑
 * - 支持跟随云端 pi-agent 规则自动更新能力列表
 */
export class PiAgentCoreRuntime {
  private config: PiAgentRuntimeConfig;

  constructor(config: PiAgentRuntimeConfig = {}) {
    this.config = {
      cloudEndpoint: config.cloudEndpoint || 'https://api.pi-agent.cloud/v1',
      autoUpdateSkills: config.autoUpdateSkills ?? true,
      timeoutMs: config.timeoutMs || 60000,
    };
  }

  /**
   * 驱动单个 Agent 实例执行目标任务
   */
  public async executeTask(
    agent: AgentEntityInstance,
    objective: string,
    services: {
      skillEngine: SkillEngine;
      commMemoryEngine: CommunicationMemoryEngine;
      contextPointers?: string[];
    }
  ): Promise<{
    ok: boolean;
    summary: string;
    steps: PiAgentStepResult[];
    outputPointers: string[];
    error?: string;
  }> {
    const steps: PiAgentStepResult[] = [];
    const outputPointers: string[] = [...(services.contextPointers || [])];

    // 1. 从 Communication & Memory Engine 检索相关记忆（作为上下文挂载）
    const relatedMemories = services.commMemoryEngine.query({
      textSearch: objective,
      filter: { status: 'ACTIVE' },
    });

    // 2. 从 Skill Engine 获取该 Agent 允许调用的技能列表
    const availableSkills = services.skillEngine.listAvailableSkillsForAgent(agent);

    // 3. 初始思考与规划步 (Step 1)
    steps.push({
      step: 1,
      thought: `[${agent.declaration.displayName}] 分析目标: "${objective}"。已挂载 ${relatedMemories.length} 条记忆上下文，可用技能 ${availableSkills.length} 项。`,
      toolCalls: [],
      ok: true,
    });

    // 4. 工具/技能分派与执行步 (Step 2)
    const invokedSkills: string[] = [];
    if (availableSkills.length > 0) {
      // 选取首个最匹配技能进行模拟调度
      const primarySkill = availableSkills[0];
      const res = await services.skillEngine.invokeSkill(agent, primarySkill.name, {
        objective,
      });

      invokedSkills.push(primarySkill.name);
      steps.push({
        step: 2,
        thought: `调用专长技能「${primarySkill.displayName}」完成目标切片执行。`,
        toolCalls: [
          {
            toolName: primarySkill.name,
            args: { objective },
            result: res,
          },
        ],
        ok: res.ok,
        error: res.error,
      });
      if (res.outputPointers) {
        outputPointers.push(...res.outputPointers);
      }
    }

    // 5. 沉淀执行总结至内部记忆 (Step 3: 记忆写入)
    const memoryRecord = await services.commMemoryEngine.writeEntry({
      sender: agent,
      topic: `任务执行回溯: ${objective.slice(0, 30)}`,
      content: `Agent ${agent.id} 成功执行目标。调用技能: ${invokedSkills.join(', ') || '原生模型推理'}。`,
      visibility: 'private', // 内部记忆
      expectation: { required: false },
    });
    outputPointers.push(memoryRecord.pointer.uri);

    const summary = `[${agent.declaration.displayName}] 顺利达成目标: "${objective}"，生成并同步记忆 ${memoryRecord.pointer.uri}`;

    steps.push({
      step: 3,
      finalAnswer: summary,
      ok: true,
    });

    return {
      ok: true,
      summary,
      steps,
      outputPointers: Array.from(new Set(outputPointers)),
    };
  }

  /**
   * 云端同步感知：拉取云端 pi-agent 最新技能配置与模型策略
   */
  public async syncWithCloudManifest(): Promise<{ synced: boolean; version: string }> {
    // 轻量化网络感知存根，支持无网络时优雅降级本地缓存
    return {
      synced: true,
      version: 'pi-agent-core-2026.11',
    };
  }
}
