import { UniPointer } from '@uni/unidataset';

/**
 * Agent 声明式元数据配置
 */
export interface AgentModelConfig {
  provider: string; // 例如: 'anthropic', 'openai', 'bailian', 'custom'
  model: string;    // 例如: 'claude-3-5-sonnet', 'glm-5.3', 'qwen-max'
  variant?: string; // 例如: 'max', 'thinking', 'high'
  temperature?: number;
  maxTokens?: number;
}

export interface AgentHookDeclaration {
  name: string;
  trigger: 'before_step' | 'after_step' | 'on_memory_write' | 'on_skill_invoke' | 'on_system_reminder';
  enabled: boolean;
  priority?: number;
  config?: Record<string, unknown>;
}

export interface AgentMcpDeclaration {
  serverName: string;
  allowedTools: string[]; // ['*'] 表示全部允许
  blockedTools?: string[];
}

/**
 * 声明式 Agent 静态规格定义 (Agent Entity Spec)
 */
export interface AgentTypeDeclaration {
  typeName: string;            // 例如: 'UnionAgent', 'DesignWorker', 'VerificationWorker', 'CustomWorker'
  displayName: string;         // 展示名
  description: string;         // 角色描述与系统指令意图
  model: AgentModelConfig;     // 使用的模型配置
  availableMcps: AgentMcpDeclaration[]; // 可用 MCP 资源清单
  enabledHooks: AgentHookDeclaration[]; // 启用的 Hook 声明
  enabledExtensions: string[]; // 启用的 VSCode 插件 / 模块能力 (如 ['vscode-unimap', 'vscode-unipapers'])
  allowedSkills?: string[];    // 可访问的技能清单 (['*'] 或指定 skill id)
  metadata?: Record<string, unknown>;
}

/**
 * 运行时 Agent 实体实例 (Agent Entity Instance)
 */
export interface AgentEntityInstance {
  id: string;                  // 唯一实体 ID (如: 'agent_entity_6f8b1c4a...')
  pointer: UniPointer;         // Pointer Engine 派发的通用万物指针 (uniagent://entity/agent_entity_...)
  declaration: AgentTypeDeclaration; // 静态规格声明
  createdAt: number;
  status: 'IDLE' | 'BUSY' | 'PAUSED' | 'TERMINATED';
  customState?: Record<string, unknown>;
}

/**
 * 实体引擎：管理声明式 Agent 规格与唯一实例的生命周期
 */
export class EntityEngine {
  private typeRegistry = new Map<string, AgentTypeDeclaration>();
  private instanceRegistry = new Map<string, AgentEntityInstance>();

  constructor() {
    this.registerDefaultTypes();
  }

  /**
   * 注册默认的通用专家与专项 Worker 规格
   */
  private registerDefaultTypes() {
    this.declareAgentType({
      typeName: 'UnionAgent',
      displayName: 'Union 通用助手 (Union Agent)',
      description: '预设驱动的通用智能体，支持软件工程实现、文献调研、多模块重构、单元测试与知识萃取。',
      model: { provider: 'deepseek', model: 'deepseek-reasoner', variant: 'max' },
      availableMcps: [{ serverName: 'unimcp', allowedTools: ['unimcp_ptc_execute', 'unimcp_tool_library'] }],
      enabledHooks: [{ name: 'SystemReminderHook', trigger: 'on_system_reminder', enabled: true }],
      enabledExtensions: ['vscode-unimcp', 'vscode-unidit', 'vscode-unipapers', 'vscode-unidoc'],
      allowedSkills: ['*'],
    });

    this.declareAgentType({
      typeName: 'DesignWorker',
      displayName: '架构与设计专家 (Design Specialist)',
      description: '负责系统拓扑建模、领域模型抽象（Domain Modeling）、思维导图与可视化资产规划。',
      model: { provider: 'zhipuai-coding-plan', model: 'glm-5.3', variant: 'max' },
      availableMcps: [{ serverName: 'unimcp', allowedTools: ['unimcp_ptc_execute'] }],
      enabledHooks: [{ name: 'SystemReminderHook', trigger: 'on_system_reminder', enabled: true }],
      enabledExtensions: ['vscode-unimap'],
      allowedSkills: ['brainstorming', 'domain-modeling', 'writing-plans'],
    });

    this.declareAgentType({
      typeName: 'VerificationWorker',
      displayName: '测试与自证专家 (Verification Specialist)',
      description: '负责代码测试自闭环、端到端测试回归、静态审查与质量门禁。',
      model: { provider: 'zhipuai-coding-plan', model: 'glm-5.3', variant: 'max' },
      availableMcps: [{ serverName: 'unimcp', allowedTools: ['unimcp_ptc_execute', 'unimcp_scheduler'] }],
      enabledHooks: [{ name: 'SystemReminderHook', trigger: 'on_system_reminder', enabled: true }],
      enabledExtensions: ['vscode-unimcp'],
      allowedSkills: ['verification-before-completion', 'systematic-debugging'],
    });
  }

  /**
   * 声明新的 Agent 规格类型
   */
  public declareAgentType(declaration: AgentTypeDeclaration): void {
    this.typeRegistry.set(declaration.typeName, declaration);
  }

  public getAgentType(typeName: string): AgentTypeDeclaration | undefined {
    return this.typeRegistry.get(typeName);
  }

  public listAgentTypes(): AgentTypeDeclaration[] {
    return Array.from(this.typeRegistry.values());
  }

  /**
   * 基于声明式规格构建并初始化 Agent 实例，分配唯一 ID 和 Pointer 指针
   */
  public instantiateAgent(typeName: string, overrides?: Partial<AgentTypeDeclaration>): AgentEntityInstance {
    const baseDecl = this.typeRegistry.get(typeName);
    if (!baseDecl) {
      throw new Error(`未声明的 Agent 规格类型: ${typeName}`);
    }

    const mergedDecl: AgentTypeDeclaration = {
      ...baseDecl,
      ...overrides,
      model: { ...baseDecl.model, ...(overrides?.model || {}) },
      availableMcps: overrides?.availableMcps || baseDecl.availableMcps,
      enabledHooks: overrides?.enabledHooks || baseDecl.enabledHooks,
      enabledExtensions: overrides?.enabledExtensions || baseDecl.enabledExtensions,
      allowedSkills: overrides?.allowedSkills || baseDecl.allowedSkills,
    };

    const randomSuffix = typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
    const id = `agent_${typeName.toLowerCase()}_${randomSuffix}`;
    const uri = `uniagent://entity/${id}`;

    const pointer: UniPointer = {
      uri,
      kind: 'map_node', // 兼容基础 UniPointer 契约，使用自定义 URI 标识
      title: `${mergedDecl.displayName} (${id})`,
      containerName: 'UniAgents Entity Cluster',
      containerId: 'uniagents_engine',
      timestamp: Date.now(),
      snapshot: {
        id,
        typeName: mergedDecl.typeName,
        model: mergedDecl.model,
        extensions: mergedDecl.enabledExtensions,
        mcps: mergedDecl.availableMcps.map(m => m.serverName),
      },
    };

    const instance: AgentEntityInstance = {
      id,
      pointer,
      declaration: mergedDecl,
      createdAt: Date.now(),
      status: 'IDLE',
    };

    this.instanceRegistry.set(id, instance);
    return instance;
  }

  public getAgentInstance(id: string): AgentEntityInstance | undefined {
    return this.instanceRegistry.get(id);
  }

  public listAgentInstances(): AgentEntityInstance[] {
    return Array.from(this.instanceRegistry.values());
  }

  public updateAgentStatus(id: string, status: AgentEntityInstance['status']): void {
    const instance = this.instanceRegistry.get(id);
    if (instance) {
      instance.status = status;
    }
  }

  public terminateAgent(id: string): void {
    const instance = this.instanceRegistry.get(id);
    if (instance) {
      instance.status = 'TERMINATED';
    }
  }
}
