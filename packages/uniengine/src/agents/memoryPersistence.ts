/**
 * DbMemoryPersistenceAdapter — 内部 Agent 通信与记忆持久化适配器（DB Kernel + Pointer Kernel）
 *
 * 将 `@uni/uniagents` 的 `CommunicationMemoryEngine` 接入 Union 基础设施层：
 * 1. DB Kernel：独立表 `agent_memories` 持久化完整 `CommunicationMemoryEntry` 与丢失缓冲区元数据，重启 100% 召回；
 * 2. Pointer Kernel：同步写入 `kind = 'agent.memory'` 原子节点（绑定 `unimem://memory/<id>` 与原 `UniPointer.uri`），
 *    并按 `topic` 与可选 `sessionId` 通过 `compose` 聚合为 `kind = 'agent.memory_group'` 复合节点，
 *    使 Agent 记忆既能被 `db.queryMemory` 检索，也能经 `pointer.cypher` / `pointer.decompose` / `whereUsed` 跨模态关联复用。
 */
import * as crypto from 'node:crypto';
import type {
  CommunicationMemoryEntry,
  IMemoryPersistenceAdapter,
  MemoryLostBufferMeta,
  MemoryPersistenceRecord,
} from '../../../uniagents/dist/src/index.js';
import type { IDbKernel } from '../kernels/db/index.js';
import type { PointerKernel, PointerNode } from '../kernels/pointer/index.js';

export const AGENT_MEMORY_KIND = 'agent.memory';
export const AGENT_MEMORY_GROUP_KIND = 'agent.memory_group';

interface RawMemoryRow {
  entry_json: string;
  lost_entered_at: number | null;
  lost_expire_at: number | null;
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function extractSessionId(entry: CommunicationMemoryEntry): string | undefined {
  const meta = entry.metadata;
  if (!meta || typeof meta !== 'object') return undefined;
  const candidate =
    typeof meta.sessionId === 'string'
      ? meta.sessionId.trim()
      : typeof meta.session_id === 'string'
        ? meta.session_id.trim()
        : '';
  return candidate || undefined;
}

function buildMemoryLabel(entry: CommunicationMemoryEntry): string {
  const snippet = entry.content.replace(/\s+/g, ' ').trim();
  const short = snippet.length > 72 ? `${snippet.slice(0, 72)}...` : snippet;
  return short ? `[${entry.topic}] ${short}` : entry.topic;
}

export function memoryAliasForId(id: string): string {
  return `unimem://memory/${id}`;
}

export function topicGroupAliasFor(topic: string): string {
  return `unimem://group/topic/${encodeURIComponent(topic.trim())}`;
}

export function sessionGroupAliasFor(sessionId: string): string {
  return `unimem://group/session/${encodeURIComponent(sessionId.trim())}`;
}

const INIT_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS agent_memories (
    id TEXT PRIMARY KEY,
    sender_id TEXT NOT NULL,
    receiver_id TEXT,
    visibility TEXT NOT NULL,
    topic TEXT NOT NULL,
    content TEXT NOT NULL,
    status TEXT NOT NULL,
    session_id TEXT,
    pointer_id TEXT,
    entry_json TEXT NOT NULL,
    lost_entered_at INTEGER,
    lost_expire_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_agent_memories_status ON agent_memories(status)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_memories_topic ON agent_memories(topic)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_memories_session ON agent_memories(session_id)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_memories_sender ON agent_memories(sender_id)`,
];

export class DbMemoryPersistenceAdapter implements IMemoryPersistenceAdapter {
  constructor(
    private readonly db: IDbKernel,
    private readonly pointer: PointerKernel
  ) {
    this.ensureSchema();
  }

  private ensureSchema(): void {
    if (this.db.isClosed()) return;
    for (const stmt of INIT_STATEMENTS) {
      this.db.sqlExec(stmt);
    }
  }

  /** 启动水合：按创建时间升序读取全部持久化记忆（含丢失缓冲区元信息） */
  public loadAll(): MemoryPersistenceRecord[] {
    if (this.db.isClosed()) return [];
    const rows = this.db.sqlQuery<RawMemoryRow>(
      `SELECT entry_json, lost_entered_at, lost_expire_at
       FROM agent_memories
       ORDER BY created_at ASC`
    );
    const records: MemoryPersistenceRecord[] = [];
    for (const row of rows) {
      try {
        const entry = JSON.parse(row.entry_json) as CommunicationMemoryEntry;
        if (!entry || typeof entry.id !== 'string' || !entry.id) continue;
        const lostBuffer: MemoryLostBufferMeta | undefined =
          row.lost_entered_at !== null && row.lost_expire_at !== null
            ? { enteredAt: Number(row.lost_entered_at), expireAt: Number(row.lost_expire_at) }
            : undefined;
        records.push({ entry, lostBuffer });
      } catch {
        // 忽略损坏单行，防止单条坏数据阻断整体水合
      }
    }
    return records;
  }

  /** 写入/更新记忆：单事务内同步写 `agent_memories` 表与 Pointer Kernel (`agent.memory` + `agent.memory_group`) */
  public upsert(entry: CommunicationMemoryEntry, lostBuffer?: MemoryLostBufferMeta): void {
    if (this.db.isClosed()) return;
    const now = Date.now();
    const sessionId = extractSessionId(entry);

    this.db.transaction(() => {
      const memNode = this.syncMemoryPointer(entry, sessionId);

      // 按 topic 聚合为 agent.memory_group
      const trimmedTopic = entry.topic.trim();
      if (trimmedTopic) {
        this.composeIntoGroup(
          topicGroupAliasFor(trimmedTopic),
          `Topic: ${trimmedTopic}`,
          { groupBy: 'topic', topic: trimmedTopic },
          memNode.id,
          entry.id
        );
      }

      // 若携带 sessionId，同步按 sessionId 聚合为 agent.memory_group（同一记忆原子跨组零拷贝复用）
      if (sessionId) {
        this.composeIntoGroup(
          sessionGroupAliasFor(sessionId),
          `Session: ${sessionId}`,
          { groupBy: 'session', sessionId },
          memNode.id,
          entry.id
        );
      }

      this.db.sqlExec(
        `INSERT INTO agent_memories (
           id, sender_id, receiver_id, visibility, topic, content, status,
           session_id, pointer_id, entry_json, lost_entered_at, lost_expire_at,
           created_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           sender_id = excluded.sender_id,
           receiver_id = excluded.receiver_id,
           visibility = excluded.visibility,
           topic = excluded.topic,
           content = excluded.content,
           status = excluded.status,
           session_id = excluded.session_id,
           pointer_id = excluded.pointer_id,
           entry_json = excluded.entry_json,
           lost_entered_at = excluded.lost_entered_at,
           lost_expire_at = excluded.lost_expire_at,
           updated_at = excluded.updated_at`,
        [
          entry.id,
          entry.senderId,
          entry.receiverId ?? null,
          entry.visibility,
          entry.topic,
          entry.content,
          entry.status,
          sessionId ?? null,
          memNode.id,
          JSON.stringify(entry),
          lostBuffer?.enteredAt ?? null,
          lostBuffer?.expireAt ?? null,
          entry.createdAt,
          now,
        ]
      );
    });
  }

  /** 物理移除已清理的过期记忆：同步清理 `agent_memories` 与 Pointer Kernel 节点（级联清理边与别名） */
  public remove(id: string): void {
    if (this.db.isClosed()) return;
    this.db.transaction(() => {
      const rows = this.db.sqlQuery<{ pointer_id: string | null }>(
        'SELECT pointer_id FROM agent_memories WHERE id = ?',
        [id]
      );
      const pointerId =
        rows[0]?.pointer_id ?? this.pointer.resolve(memoryAliasForId(id))?.id ?? null;

      this.db.sqlExec('DELETE FROM agent_memories WHERE id = ?', [id]);
      if (pointerId) {
        this.db.sqlExec('DELETE FROM nodes WHERE id = ?', [pointerId]);
      }
    });
  }

  /** 按记忆 ID 反查对应 Pointer ID */
  public getMemoryPointerId(memoryId: string): string | null {
    if (this.db.isClosed()) return null;
    const rows = this.db.sqlQuery<{ pointer_id: string | null }>(
      'SELECT pointer_id FROM agent_memories WHERE id = ?',
      [memoryId]
    );
    return rows[0]?.pointer_id ?? this.pointer.resolve(memoryAliasForId(memoryId))?.id ?? null;
  }

  /** 解析指定主题的记忆聚合组节点 */
  public getTopicGroupPointer(topic: string): PointerNode | null {
    if (this.db.isClosed()) return null;
    return this.pointer.resolve(topicGroupAliasFor(topic));
  }

  /** 解析指定会话的记忆聚合组节点 */
  public getSessionGroupPointer(sessionId: string): PointerNode | null {
    if (this.db.isClosed()) return null;
    return this.pointer.resolve(sessionGroupAliasFor(sessionId));
  }

  // ---------- 内部辅助 ----------

  private syncMemoryPointer(
    entry: CommunicationMemoryEntry,
    sessionId: string | undefined
  ): PointerNode {
    const primaryAlias = memoryAliasForId(entry.id);
    const aliases = [primaryAlias];
    if (entry.pointer?.uri && entry.pointer.uri !== primaryAlias) {
      aliases.push(entry.pointer.uri);
    }

    const label = buildMemoryLabel(entry);
    const contentHash = sha256(
      JSON.stringify({
        id: entry.id,
        senderId: entry.senderId,
        receiverId: entry.receiverId ?? null,
        visibility: entry.visibility,
        topic: entry.topic,
        content: entry.content,
        status: entry.status,
      })
    );
    const props: Record<string, unknown> = {
      memoryId: entry.id,
      senderId: entry.senderId,
      receiverId: entry.receiverId ?? null,
      visibility: entry.visibility,
      topic: entry.topic,
      content: entry.content,
      status: entry.status,
      isDegradedToMemory: entry.isDegradedToMemory,
      isGoalOrTodo: entry.isGoalOrTodo,
      sessionId: sessionId ?? null,
      tags: entry.tags ?? [],
      createdAt: entry.createdAt,
      archivedAt: entry.archivedAt ?? null,
    };

    const existing =
      this.pointer.resolve(primaryAlias) ??
      (entry.pointer?.uri ? this.pointer.resolve(entry.pointer.uri) : null);

    if (existing) {
      const updated = this.pointer.updateNode(existing.id, {
        kind: AGENT_MEMORY_KIND,
        label,
        props,
        replaceProps: true,
        contentHash,
      });
      for (const alias of aliases) {
        this.pointer.bindAlias(updated.id, alias);
      }
      return updated;
    }

    return this.pointer.createAtom({
      kind: AGENT_MEMORY_KIND,
      label,
      props,
      contentHash,
      aliases,
    });
  }

  private composeIntoGroup(
    groupAlias: string,
    label: string,
    props: Record<string, unknown>,
    memoryPointerId: string,
    memoryId: string
  ): PointerNode {
    const existingGroup = this.pointer.resolve(groupAlias);
    if (existingGroup) {
      return this.pointer.compose({
        existingId: existingGroup.id,
        kind: AGENT_MEMORY_GROUP_KIND,
        label,
        props,
        members: [{ id: memoryPointerId, props: { role: 'memory', memoryId } }],
        replaceMembers: false,
      });
    }
    return this.pointer.compose({
      kind: AGENT_MEMORY_GROUP_KIND,
      label,
      alias: groupAlias,
      props,
      members: [{ id: memoryPointerId, props: { role: 'memory', memoryId } }],
    });
  }
}
