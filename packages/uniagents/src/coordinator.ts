import { AgentTaskManager } from './taskManager.js';
import { AgentTaskRecord, AgentTaskRequest, AgentTaskResult, WorkerType } from './types.js';
import { BaseWorker } from './workers/base.js';
import { UnionAgent } from './workers/union.js';
import { DesignWorker } from './workers/design.js';
import { VerificationWorker } from './workers/verification.js';

import { EntityEngine, AgentEntityInstance } from './entity/index.js';
import { SkillEngine, SkillVault } from './skill/index.js';
import { CommunicationMemoryEngine } from './comm/index.js';
import { PiAgentCoreRuntime } from './runtime/piAgentCore.js';

export class AgentCoordinator {
  private taskManager: AgentTaskManager;
  private workers = new Map<WorkerType, BaseWorker>();

  // 现代四大核心子引擎
  public entityEngine: EntityEngine;
  public skillEngine: SkillEngine;
  public commMemoryEngine: CommunicationMemoryEngine;
  public piRuntime: PiAgentCoreRuntime;

  constructor(options: {
    taskManager?: AgentTaskManager;
    entityEngine?: EntityEngine;
    skillEngine?: SkillEngine;
    commMemoryEngine?: CommunicationMemoryEngine;
    piRuntime?: PiAgentCoreRuntime;
  } = {}) {
    this.taskManager = options.taskManager || new AgentTaskManager();
    this.entityEngine = options.entityEngine || new EntityEngine();
    this.skillEngine = options.skillEngine || new SkillEngine();
    this.commMemoryEngine = options.commMemoryEngine || new CommunicationMemoryEngine();
    this.piRuntime = options.piRuntime || new PiAgentCoreRuntime();

    this.registerWorker(new UnionAgent());
    this.registerWorker(new DesignWorker());
    this.registerWorker(new VerificationWorker());
  }

  public registerWorker(worker: BaseWorker): void {
    this.workers.set(worker.type as WorkerType, worker);
  }

  public getTaskManager(): AgentTaskManager {
    return this.taskManager;
  }

  /**
   * 任务分派：融合 Entity 身份、Skill 技能调用与 Memory 记忆回溯
   */
  public async dispatch(request: AgentTaskRequest): Promise<AgentTaskRecord> {
    const task = this.taskManager.createTask(request);

    // 1. 映射或实例化对应类型的 Agent Entity
    const typeNameMap: Record<WorkerType, string> = {
      union: 'UnionAgent',
      design: 'DesignWorker',
      verification: 'VerificationWorker',
    };
    const entityTypeName = typeNameMap[request.worker] || 'UnionAgent';
    const agentEntity = this.entityEngine.instantiateAgent(entityTypeName);

    // 2. 检查 Worker 执行后端
    const worker = this.workers.get(request.worker);
    if (!worker) {
      this.taskManager.updateStatus(task.id, 'FAILED', {
        error: `No worker registered for type: ${request.worker}`,
      });
      return this.taskManager.getTask(task.id)!;
    }

    const runExecution = async () => {
      this.entityEngine.updateAgentStatus(agentEntity.id, 'BUSY');
      try {
        // 调用精简版 pi-agent 运行时执行推理闭环与技能分派
        const runtimeRes = await this.piRuntime.executeTask(agentEntity, request.objective, {
          skillEngine: this.skillEngine,
          commMemoryEngine: this.commMemoryEngine,
          contextPointers: request.contextPointers,
        });

        // 调用传统 Worker 执行具体业务动作
        const res = await worker.execute({ id: task.id, request });

        const allPointers = Array.from(new Set([
          ...(runtimeRes.outputPointers || []),
          ...(res.outputPointers || []),
          agentEntity.pointer.uri,
        ]));

        this.taskManager.updateStatus(task.id, (res.ok && runtimeRes.ok) ? 'COMPLETED' : 'FAILED', {
          summary: `${res.summary} | ${runtimeRes.summary}`,
          error: res.error || runtimeRes.error,
          outputPointers: allPointers,
        });
      } catch (err: any) {
        this.taskManager.updateStatus(task.id, 'FAILED', {
          error: err?.message || String(err),
        });
      } finally {
        this.entityEngine.updateAgentStatus(agentEntity.id, 'IDLE');
      }
    };

    if (request.blocking) {
      this.taskManager.updateStatus(task.id, 'RUNNING');
      await runExecution();
      return this.taskManager.getTask(task.id)!;
    } else {
      this.taskManager.updateStatus(task.id, 'RUNNING');
      void runExecution();
      return task;
    }
  }

  public getTaskStatus(idOrPointer: string): AgentTaskRecord | undefined {
    let id = idOrPointer;
    if (id.startsWith('unisess://agent_task/')) {
      id = id.replace('unisess://agent_task/', '');
    }
    return this.taskManager.getTask(id);
  }
}
