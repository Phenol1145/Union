import { UniPointer } from '@uni/unidataset';
import { AgentEntityInstance } from '../entity/index.js';

/**
 * 记忆/信件可见性作用域：
 * - 'private': 仅发信/写入方自身可见。此时信件退化为内部记忆（Personal Memory）
 * - 'peer': 仅指定接收方与发信方可见（Point-to-Point 消息）
 * - 'public': 全体 Agent 与人类 Orchestrator 可见（广播公开记忆）
 */
export type MemoryVisibility = 'private' | 'peer' | 'public';

/**
 * 回复预期协议：说明发信/写入方是否预期或者预期哪种回复
 */
export type ExpectedReplyKind =
  | 'none'       // 无需回复（通知/纯内部记忆）
  | 'ack'        // 确认回执
  | 'answer'     // 需要实质解答/评估
  | 'artifact'   // 产出结构化制品或代码/指针
  | 'decision';  // 决策授权或批准

export interface ReplyExpectation {
  required: boolean;
  expectedKind: ExpectedReplyKind;
  deadlineMs?: number;
  prompt?: string; // 期望对方重点回复的提示说明
}

/**
 * 通信信件与记忆条目（基于 Table-DB 规范映射）
 */
export interface CommunicationMemoryEntry {
  id: string;               // 唯一记录 ID (如: 'mem_entry_81fa...')
  pointer: UniPointer;      // 通用指针 (unimem://comm_memory_table#row=mem_entry_...)
  senderId: string;         // 发送/写入方 Agent ID
  receiverId?: string;      // 接收方 Agent ID（如为自身或私有，则信件退化为记忆）
  visibility: MemoryVisibility;
  topic: string;            // 主题分类
  content: string;          // 消息或记忆正文
  embedding?: number[];     // 向量表征（用于向量语义检索）
  expectation: ReplyExpectation; // 回复预期说明
  isDegradedToMemory: boolean;   // 是否已退化为内部记忆
  isGoalOrTodo: boolean;         // 是否因为有回信要求而转化为目标与待办
  status: 'ACTIVE' | 'ARCHIVED' | 'LOST_BUFFER'; // 活跃 | 已归档（丢失缓冲区）
  createdAt: number;
  archivedAt?: number;
  tags?: string[];
  metadata?: Record<string, unknown>;
}

/**
 * 记忆查询参数（支持向量查询、模糊搜索、正则匹配、SQL、直接根据 ID 读）
 */
export interface MemoryQueryParams {
  id?: string;                            // 1. 根据 ID 直接读
  textSearch?: string;                    // 2. 模糊搜索
  regexPattern?: string | RegExp;         // 3. 正则匹配
  vectorQuery?: { vector: number[]; topK?: number; minScore?: number }; // 4. 向量语义查询
  sqlQuery?: string;                      // 5. 类似 SQL 条件表达式 (如: "visibility = 'private' AND topic = 'design'")
  filter?: {
    senderId?: string;
    receiverId?: string;
    visibility?: MemoryVisibility;
    isGoalOrTodo?: boolean;
    includeArchived?: boolean;
    status?: 'ACTIVE' | 'ARCHIVED' | 'LOST_BUFFER';
  };
}

/**
 * 丢失缓冲区项目（带有自动过期回收机制）
 */
export interface LostBufferEntry {
  entry: CommunicationMemoryEntry;
  enteredAt: number;
  expireAt: number; // 默认保留一段时间后自动清理
}

/**
 * 记忆条目的别名导出（兼容持久化适配层命名习惯）
 */
export type MemoryRecord = CommunicationMemoryEntry;

/**
 * 丢失缓冲区持久化元数据
 */
export interface MemoryLostBufferMeta {
  enteredAt: number;
  expireAt: number;
}

/**
 * 持久化记录包装（支持完整还原活跃记忆与丢失缓冲区过期时间）
 */
export interface MemoryPersistenceRecord {
  entry: CommunicationMemoryEntry;
  lostBuffer?: MemoryLostBufferMeta;
}

/**
 * 零原生依赖的记忆持久化适配器契约：
 * - `@uni/uniagents` 保持零 Node 原生依赖（浏览器 / VSCode / Node 通用）
 * - 运行时宿主（如 `@uni/uniengine` 的 `DbMemoryPersistenceAdapter`）可注入 SQLite/Pointer 等后端
 */
export interface IMemoryPersistenceAdapter {
  /** 启动水合：读取全部已持久化记忆记录 */
  loadAll(): Array<MemoryPersistenceRecord | CommunicationMemoryEntry>;
  /** 写入或更新一条记忆记录（write / archive / restore / promote 时同步落盘） */
  upsert(record: CommunicationMemoryEntry, lostBuffer?: MemoryLostBufferMeta): void;
  /** 物理移除已清理记忆记录（purgeExpiredLostBuffer 时同步删除） */
  remove?(id: string): void;
}

export interface CommunicationMemoryEngineOptions {
  retentionMs?: number;
  persistence?: IMemoryPersistenceAdapter;
}

/**
 * System Reminder Hook 回调契约
 */
export type SystemReminderHookCallback = (notification: {
  receiverId: string;
  senderId: string;
  topic: string;
  messageId: string;
  messagePointer: string;
  expectation: ReplyExpectation;
  formattedPrompt: string;
}) => void | Promise<void>;

/**
 * Communication & Memory Engine：统一信件、记忆、检索与生命周期归档管理
 */
export class CommunicationMemoryEngine {
  // 核心底层存储：内存表结构模拟 Table-DB
  private tableRows = new Map<string, CommunicationMemoryEntry>();
  // 丢失缓冲区（用户可选择暂存，过期自动清理）
  private lostBuffer = new Map<string, LostBufferEntry>();
  // System Reminder Hook 订阅者
  private reminderHooks: SystemReminderHookCallback[] = [];
  // 丢失缓冲区默认保留窗口（毫秒，默认 7 天；测试中可配置）
  private defaultBufferRetentionMs = 7 * 24 * 3600 * 1000;
  // 可选持久化适配器（未注入时保持纯内存兼容行为）
  private readonly persistence?: IMemoryPersistenceAdapter;

  constructor(options: CommunicationMemoryEngineOptions = {}) {
    if (options.retentionMs) {
      this.defaultBufferRetentionMs = options.retentionMs;
    }
    this.persistence = options.persistence;
    if (this.persistence) {
      this.hydrateFromPersistence();
    }
  }

  /** 启动时从持久化适配器水合历史记忆与丢失缓冲区 */
  private hydrateFromPersistence(): void {
    if (!this.persistence) return;
    const records = this.persistence.loadAll();
    for (const raw of records) {
      if (!raw || typeof raw !== 'object') continue;
      const wrapped = 'entry' in raw && raw.entry ? (raw as MemoryPersistenceRecord) : null;
      const entry = wrapped ? wrapped.entry : (raw as CommunicationMemoryEntry);
      if (!entry || typeof entry.id !== 'string' || !entry.id) continue;

      this.tableRows.set(entry.id, entry);
      if (entry.status === 'LOST_BUFFER') {
        const enteredAt = wrapped?.lostBuffer?.enteredAt ?? entry.archivedAt ?? entry.createdAt;
        const expireAt =
          wrapped?.lostBuffer?.expireAt ?? enteredAt + this.defaultBufferRetentionMs;
        this.lostBuffer.set(entry.id, { entry, enteredAt, expireAt });
      }
    }
  }

  /**
   * 注册 System Reminder Hook
   */
  public registerReminderHook(hook: SystemReminderHookCallback): void {
    this.reminderHooks.push(hook);
  }

  /**
   * 写入记忆或发送信件
   * - 声明可见性（private / peer / public）
   * - 若 receiverId 为空或与 senderId 相同，或 visibility === 'private'，信件退化为内部记忆
   * - 记忆若有回信要求（expectation.required === true），则转化为目标与待办 (isGoalOrTodo = true)
   */
  public async writeEntry(input: {
    sender: AgentEntityInstance;
    receiverId?: string;
    topic: string;
    content: string;
    visibility?: MemoryVisibility;
    expectation?: Partial<ReplyExpectation>;
    embedding?: number[];
    tags?: string[];
    metadata?: Record<string, unknown>;
  }): Promise<CommunicationMemoryEntry> {
    const randomSuffix = typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 10)
      : Math.random().toString(36).slice(2, 12);
    const id = `mem_${randomSuffix}`;

    const senderId = input.sender.id;
    const receiverId = input.receiverId;
    let visibility = input.visibility ?? 'peer';

    // 逻辑一：如果只有自己可见，信件退化为记忆
    const isDegradedToMemory = visibility === 'private' || !receiverId || receiverId === senderId;
    if (isDegradedToMemory) {
      visibility = 'private';
    }

    const expectation: ReplyExpectation = {
      required: input.expectation?.required ?? false,
      expectedKind: input.expectation?.expectedKind ?? (input.expectation?.required ? 'answer' : 'none'),
      deadlineMs: input.expectation?.deadlineMs,
      prompt: input.expectation?.prompt,
    };

    // 逻辑二：记忆如果有回信要求，就会变成目标和待办
    const isGoalOrTodo = expectation.required === true;

    // 分配统一万物指针 UniPointer
    const pointerUri = `unidataset://tables/comm_memory_table#row=${id}`;
    const pointer: UniPointer = {
      uri: pointerUri,
      kind: 'table_cell',
      title: `[${visibility.toUpperCase()}] ${input.topic} (${id})`,
      containerName: 'Communication & Memory DB',
      containerId: 'comm_memory_table',
      timestamp: Date.now(),
      snapshot: {
        id,
        senderId,
        receiverId,
        visibility,
        topic: input.topic,
        isGoalOrTodo,
        expectedKind: expectation.expectedKind,
      },
      anchor: {
        cell: `${id}:content`,
      },
    };

    const entry: CommunicationMemoryEntry = {
      id,
      pointer,
      senderId,
      receiverId,
      visibility,
      topic: input.topic,
      content: input.content,
      embedding: input.embedding,
      expectation,
      isDegradedToMemory,
      isGoalOrTodo,
      status: 'ACTIVE',
      createdAt: Date.now(),
      tags: input.tags,
      metadata: input.metadata,
    };

    this.tableRows.set(id, entry);
    this.persistence?.upsert(entry);

    // 逻辑三：触发收信方的 System Reminder Hook 提醒
    if (receiverId && receiverId !== senderId && visibility !== 'private') {
      await this.notifySystemReminder(entry);
    }

    return entry;
  }

  /**
   * 触发收信方 System Reminder Hook 提醒
   */
  private async notifySystemReminder(entry: CommunicationMemoryEntry): Promise<void> {
    const expectationDesc = entry.expectation.required
      ? `【期望回复类别】: ${entry.expectation.expectedKind.toUpperCase()}${entry.expectation.prompt ? `（提示: ${entry.expectation.prompt}）` : ''}`
      : '【期望回复类别】: NONE（无需回复，纯信息通报）';

    const formattedPrompt = [
      '==================================================',
      `🔔 System Reminder: 收到来自「${entry.senderId}」的新通信信件`,
      '==================================================',
      `主题: ${entry.topic}`,
      `消息句柄: ${entry.pointer.uri}`,
      expectationDesc,
      '--------------------------------------------------',
      `摘要内容: ${entry.content.slice(0, 120)}${entry.content.length > 120 ? '...' : ''}`,
      '==================================================',
    ].join('\n');

    for (const hook of this.reminderHooks) {
      try {
        await hook({
          receiverId: entry.receiverId!,
          senderId: entry.senderId,
          topic: entry.topic,
          messageId: entry.id,
          messagePointer: entry.pointer.uri,
          expectation: entry.expectation,
          formattedPrompt,
        });
      } catch (err) {
        console.warn('[CommunicationMemoryEngine] System Reminder Hook 触发失败:', err);
      }
    }
  }

  /**
   * 查询记忆（支持 5 大方式：按 ID 直读、模糊搜索、正则匹配、向量查询、SQL 过滤）
   */
  public query(params: MemoryQueryParams): CommunicationMemoryEntry[] {
    // 1. 根据 ID 直接读
    if (params.id) {
      const single = this.tableRows.get(params.id);
      if (!single) return [];
      const targetStatus = params.filter?.status ?? (params.filter?.includeArchived ? undefined : 'ACTIVE');
      if (targetStatus && single.status !== targetStatus) return [];
      return [single];
    }

    let candidates = Array.from(this.tableRows.values());

    // 状态过滤 (默认只查 ACTIVE)
    const targetStatus = params.filter?.status ?? (params.filter?.includeArchived ? undefined : 'ACTIVE');
    if (targetStatus) {
      candidates = candidates.filter(c => c.status === targetStatus);
    }

    // 基础属性过滤
    if (params.filter?.senderId) {
      candidates = candidates.filter(c => c.senderId === params.filter!.senderId);
    }
    if (params.filter?.receiverId) {
      candidates = candidates.filter(c => c.receiverId === params.filter!.receiverId);
    }
    if (params.filter?.visibility) {
      candidates = candidates.filter(c => c.visibility === params.filter!.visibility);
    }
    if (params.filter?.isGoalOrTodo !== undefined) {
      candidates = candidates.filter(c => c.isGoalOrTodo === params.filter!.isGoalOrTodo);
    }

    // 2. 模糊搜索 (字符串大小写无关包含)
    if (params.textSearch && params.textSearch.trim()) {
      const q = params.textSearch.toLowerCase().trim();
      candidates = candidates.filter(
        c => c.topic.toLowerCase().includes(q) || c.content.toLowerCase().includes(q)
      );
    }

    // 3. 正则匹配
    if (params.regexPattern) {
      const reg = typeof params.regexPattern === 'string'
        ? new RegExp(params.regexPattern, 'i')
        : params.regexPattern;
      candidates = candidates.filter(c => reg.test(c.topic) || reg.test(c.content));
    }

    // 4. 向量余弦相似度查询
    if (params.vectorQuery && params.vectorQuery.vector) {
      const targetVec = params.vectorQuery.vector;
      const topK = params.vectorQuery.topK ?? 10;
      const minScore = params.vectorQuery.minScore ?? 0.0;

      const scored = candidates
        .filter(c => c.embedding && c.embedding.length === targetVec.length)
        .map(c => {
          const score = cosineSimilarity(targetVec, c.embedding!);
          return { item: c, score };
        })
        .filter(s => s.score >= minScore)
        .sort((a, b) => b.score - a.score)
        .slice(0, topK)
        .map(s => s.item);

      candidates = scored;
    }

    // 5. 简单 SQL 条件子句解析 (例如: "visibility = 'private' AND topic = 'xxx'")
    if (params.sqlQuery) {
      candidates = candidates.filter(c => evaluateSimpleSqlCondition(c, params.sqlQuery!));
    }

    return candidates;
  }

  /**
   * 归档记忆：不再允许常规操作或读取，进入丢失缓冲区（Lost Buffer）。
   * 用户可保留，但经过保留期后自动删除。
   */
  public archiveToLostBuffer(id: string, retentionMs?: number): boolean {
    const entry = this.tableRows.get(id);
    if (!entry || entry.status === 'ARCHIVED' || entry.status === 'LOST_BUFFER') {
      return false;
    }

    const now = Date.now();
    entry.status = 'LOST_BUFFER';
    entry.archivedAt = now;

    const actualRetention = retentionMs ?? this.defaultBufferRetentionMs;
    const lostMeta: MemoryLostBufferMeta = {
      enteredAt: now,
      expireAt: now + actualRetention,
    };
    this.lostBuffer.set(id, {
      entry,
      ...lostMeta,
    });
    this.persistence?.upsert(entry, lostMeta);

    return true;
  }

  /**
   * 检查并清理丢失缓冲区中过期的项目
   */
  public purgeExpiredLostBuffer(now: number = Date.now()): number {
    let purgedCount = 0;
    for (const [id, item] of this.lostBuffer.entries()) {
      if (now >= item.expireAt) {
        this.lostBuffer.delete(id);
        this.tableRows.delete(id);
        this.persistence?.remove?.(id);
        purgedCount++;
      }
    }
    return purgedCount;
  }

  /**
   * 查看丢失缓冲区列表
   */
  public listLostBuffer(): LostBufferEntry[] {
    return Array.from(this.lostBuffer.values());
  }

  /**
   * 从丢失缓冲区恢复记忆
   */
  public restoreFromLostBuffer(id: string): boolean {
    const item = this.lostBuffer.get(id);
    if (!item) return false;
    item.entry.status = 'ACTIVE';
    item.entry.archivedAt = undefined;
    this.lostBuffer.delete(id);
    this.persistence?.upsert(item.entry);
    return true;
  }

  /**
   * 晋升/更新记忆（如从 private 提升为 public、从归档状态晋升为活跃、或补充标签/元数据）
   */
  public promoteEntry(
    id: string,
    patch: {
      visibility?: MemoryVisibility;
      topic?: string;
      content?: string;
      tags?: string[];
      metadata?: Record<string, unknown>;
      isGoalOrTodo?: boolean;
    } = {}
  ): CommunicationMemoryEntry | null {
    const entry = this.tableRows.get(id);
    if (!entry) return null;

    if (entry.status !== 'ACTIVE') {
      entry.status = 'ACTIVE';
      entry.archivedAt = undefined;
      this.lostBuffer.delete(id);
    }
    if (patch.visibility) {
      entry.visibility = patch.visibility;
      entry.isDegradedToMemory = patch.visibility === 'private';
    }
    if (typeof patch.topic === 'string' && patch.topic.trim()) {
      entry.topic = patch.topic.trim();
    }
    if (typeof patch.content === 'string') {
      entry.content = patch.content;
    }
    if (Array.isArray(patch.tags)) {
      entry.tags = Array.from(new Set([...(entry.tags ?? []), ...patch.tags]));
    }
    if (patch.metadata) {
      entry.metadata = { ...(entry.metadata ?? {}), ...patch.metadata };
    }
    if (typeof patch.isGoalOrTodo === 'boolean') {
      entry.isGoalOrTodo = patch.isGoalOrTodo;
    }

    entry.pointer = {
      ...entry.pointer,
      title: `[${entry.visibility.toUpperCase()}] ${entry.topic} (${entry.id})`,
      timestamp: Date.now(),
      snapshot: {
        ...(entry.pointer.snapshot ?? {}),
        id: entry.id,
        senderId: entry.senderId,
        receiverId: entry.receiverId,
        visibility: entry.visibility,
        topic: entry.topic,
        isGoalOrTodo: entry.isGoalOrTodo,
        expectedKind: entry.expectation.expectedKind,
      },
    };

    this.persistence?.upsert(entry);
    return entry;
  }
}

/** 余弦相似度计算 */
function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** 极简 SQL 表达式求值 (支持 AND / = / !=) */
function evaluateSimpleSqlCondition(row: CommunicationMemoryEntry, sql: string): boolean {
  try {
    const clauses = sql.split(/\s+AND\s+/i);
    for (const clause of clauses) {
      const matchEq = clause.match(/([a-zA-Z0-9_]+)\s*(=|!=)\s*['"]?([^'"]+)['"]?/);
      if (!matchEq) continue;
      const field = matchEq[1];
      const op = matchEq[2];
      const val = matchEq[3];

      const rowVal = String((row as any)[field] ?? '');
      if (op === '=' && rowVal !== val) return false;
      if (op === '!=' && rowVal === val) return false;
    }
    return true;
  } catch {
    return true;
  }
}
