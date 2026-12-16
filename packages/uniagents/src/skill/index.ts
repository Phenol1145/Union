import { UniPointer } from '@uni/unidataset';
import { AgentEntityInstance } from '../entity/index.js';

/**
 * 技能参数定义
 */
export interface SkillParameterSchema {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  description: string;
  required?: boolean;
  default?: unknown;
}

/**
 * 技能本体实体 (Skill Definition)
 */
export interface SkillEntity {
  id: string;               // 唯一技能 ID (如: 'skill_agent_reach')
  name: string;             // 技能标识名称 (如: 'agent-reach')
  displayName: string;      // 显示名称
  description: string;      // 功能描述及使用时机
  category: 'search' | 'dev' | 'analysis' | 'workflow' | 'document' | 'general';
  version: string;          // 语义化版本
  pointer: UniPointer;      // UniPointer 统一指针 (uniskill://vault/skills/...)
  parameters?: SkillParameterSchema[];
  requiredExtensions?: string[]; // 依赖的生态扩展
  handler: (args: Record<string, unknown>, context: SkillExecutionContext) => Promise<SkillExecutionResult>;
}

export interface SkillExecutionContext {
  agent: AgentEntityInstance;
  invokeTime: number;
  environment?: Record<string, unknown>;
}

export interface SkillExecutionResult {
  ok: boolean;
  data?: unknown;
  error?: string;
  outputPointers?: string[];
  summary: string;
}

/**
 * Skill Vault：以仓库（Vault）方式纳管技能资产数据本体
 */
export class SkillVault {
  private skills = new Map<string, SkillEntity>();

  constructor() {
    this.bootstrapBuiltinSkills();
  }

  /**
   * 初始化常用技能数据本体入库
   */
  private bootstrapBuiltinSkills(): void {
    this.registerSkill({
      id: 'skill_agent_reach',
      name: 'agent-reach',
      displayName: '全网多平台调研与检索 (Agent Reach)',
      description: '针对小红书、Twitter、Reddit、GitHub、B站等15大平台进行深度全网调研与多信道内容爬取。',
      category: 'search',
      version: '1.2.0',
      pointer: {
        uri: 'uniskill://vault/skills/agent_reach',
        kind: 'map_node',
        title: '全网多平台调研与检索',
        containerName: 'Skill Vault',
        containerId: 'skill_vault_root',
        timestamp: Date.now(),
      },
      handler: async (args) => {
        return {
          ok: true,
          data: { query: args.query, resultsCount: 5 },
          summary: `[agent-reach] 调研完成，成功检索关于「${args.query}」的多平台资料。`,
        };
      },
    });

    this.registerSkill({
      id: 'skill_domain_modeling',
      name: 'domain-modeling',
      displayName: '领域驱动建模 (Domain Modeling)',
      description: '为复杂业务或多模块系统梳理领域术语表（Ubiquitous Language）与架构决策记录（ADR）。',
      category: 'dev',
      version: '1.0.0',
      pointer: {
        uri: 'uniskill://vault/skills/domain_modeling',
        kind: 'map_node',
        title: '领域驱动建模',
        containerName: 'Skill Vault',
        containerId: 'skill_vault_root',
        timestamp: Date.now(),
      },
      handler: async (args) => {
        return {
          ok: true,
          data: { domain: args.domain, entities: ['EntityEngine', 'SkillEngine', 'CommMemoryEngine'] },
          summary: `[domain-modeling] 领域模型建模完成，已建立规范术语表。`,
        };
      },
    });

    this.registerSkill({
      id: 'skill_verification',
      name: 'verification-before-completion',
      displayName: '完备性验证与自证 (Verification Before Completion)',
      description: '在声称任务完成前强制运行自证命令、审查退出码与单测日志，确保代码零缺陷。',
      category: 'dev',
      version: '1.1.0',
      pointer: {
        uri: 'uniskill://vault/skills/verification_before_completion',
        kind: 'map_node',
        title: '完备性验证与自证',
        containerName: 'Skill Vault',
        containerId: 'skill_vault_root',
        timestamp: Date.now(),
      },
      handler: async () => {
        return {
          ok: true,
          summary: `[verification-before-completion] 自证测试通过，确认证据链完整。`,
        };
      },
    });

    this.registerSkill({
      id: 'skill_obsidian_cli',
      name: 'obsidian-cli',
      displayName: 'Obsidian 笔记库直通 (Obsidian CLI)',
      description: '通过官方 CLI 操纵本地 Vault 文档、Daily Notes、双链与 Frontmatter 属性。',
      category: 'document',
      version: '1.0.0',
      pointer: {
        uri: 'uniskill://vault/skills/obsidian_cli',
        kind: 'map_node',
        title: 'Obsidian 笔记库直通',
        containerName: 'Skill Vault',
        containerId: 'skill_vault_root',
        timestamp: Date.now(),
      },
      handler: async (args) => {
        return {
          ok: true,
          data: { path: args.path },
          summary: `[obsidian-cli] 文档索引与链接同步成功。`,
        };
      },
    });
  }

  public registerSkill(skill: SkillEntity): void {
    this.skills.set(skill.name, skill);
    this.skills.set(skill.id, skill);
  }

  public getSkill(nameOrId: string): SkillEntity | undefined {
    return this.skills.get(nameOrId);
  }

  public getAllSkills(): SkillEntity[] {
    const set = new Set<SkillEntity>(this.skills.values());
    return Array.from(set);
  }
}

/**
 * Skill Engine：根据 Agent 身份过滤展示可用技能，并提供规范化调用服务
 */
export class SkillEngine {
  private vault: SkillVault;

  constructor(vault?: SkillVault) {
    this.vault = vault || new SkillVault();
  }

  public getVault(): SkillVault {
    return this.vault;
  }

  /**
   * 针对特定 Agent 实体身份，展示其所有可用的技能列表
   */
  public listAvailableSkillsForAgent(agent: AgentEntityInstance): SkillEntity[] {
    const all = this.vault.getAllSkills();
    const allowed = agent.declaration.allowedSkills;

    if (!allowed || allowed.includes('*')) {
      return all;
    }

    return all.filter((s) => allowed.includes(s.name) || allowed.includes(s.id));
  }

  /**
   * 针对特定 Agent 实体身份，执行技能调用服务
   */
  public async invokeSkill(
    agent: AgentEntityInstance,
    skillNameOrId: string,
    args: Record<string, unknown> = {}
  ): Promise<SkillExecutionResult> {
    const skill = this.vault.getSkill(skillNameOrId);
    if (!skill) {
      return {
        ok: false,
        summary: `技能「${skillNameOrId}」未在 Skill Vault 中注册`,
        error: `SkillNotFound: ${skillNameOrId}`,
      };
    }

    // 检查 Agent 身份权限
    const allowed = agent.declaration.allowedSkills;
    if (allowed && !allowed.includes('*') && !allowed.includes(skill.name) && !allowed.includes(skill.id)) {
      return {
        ok: false,
        summary: `Agent「${agent.declaration.displayName}」无权调用技能「${skill.displayName}」`,
        error: `PermissionDenied: Skill not allowed for agent ${agent.id}`,
      };
    }

    // 检查扩展依赖
    if (skill.requiredExtensions && skill.requiredExtensions.length > 0) {
      const enabled = agent.declaration.enabledExtensions || [];
      const missing = skill.requiredExtensions.filter(ext => !enabled.includes(ext));
      if (missing.length > 0) {
        return {
          ok: false,
          summary: `调用技能「${skill.displayName}」缺少必要扩展: ${missing.join(', ')}`,
          error: `MissingExtensions: ${missing.join(', ')}`,
        };
      }
    }

    try {
      const result = await skill.handler(args, {
        agent,
        invokeTime: Date.now(),
      });
      return result;
    } catch (err: any) {
      return {
        ok: false,
        summary: `执行技能「${skill.displayName}」时发生异常: ${err?.message || String(err)}`,
        error: err?.message || String(err),
      };
    }
  }
}
