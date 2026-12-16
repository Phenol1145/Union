/**
 * 甘特图轨道类型：
 * - 'reasoning': 思考与规划轨道
 * - 'tool': 工具、技能与代码切片执行轨道
 * - 'injection': 记忆与上下文注入、System Reminder 接收轨道
 */
export type GanttTrackType = 'reasoning' | 'tool' | 'injection';

export interface GanttSpan {
  id: string;
  track: GanttTrackType;
  label: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  details?: Record<string, unknown>;
}

export interface FileChangeRecord {
  filePath: string;
  additions: number;
  deletions: number;
  churn: number;
  lastModifiedMs: number;
}

export interface WordFrequency {
  /** Backward-compatible alias of `word` */
  text: string;
  /** Backward-compatible alias of `count` */
  value: number;
  word: string;
  count: number;
  weight: number;
}

const EN_STOPWORDS = new Set([
  'the', 'is', 'at', 'which', 'on', 'a', 'an', 'and', 'or', 'in', 'of', 'to', 'for',
  'with', 'this', 'that', 'from', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'do', 'does', 'did', 'not', 'but', 'by', 'as', 'it', 'its',
  'you', 'your', 'we', 'our', 'they', 'their', 'he', 'she', 'his', 'her', 'can',
  'will', 'would', 'could', 'should', 'may', 'might', 'must', 'shall', 'all', 'any',
  'no', 'so', 'if', 'into', 'out', 'up', 'down', 'about', 'more', 'also', 'when',
  'what', 'where', 'who', 'how', 'why', 'than', 'then', 'there', 'here', 'just',
  'only', 'very', 'too', 'now', 'new', 'use', 'using', 'used', 'via', 'per', 'etc',
]);

const CJK_STOP_CHARS_RE = /[的了在是我有和就不人都一上也很到说要去你会着看好这那与及或为把被让给从对以之而但并将已等中于个们其它他她]/g;

const CJK_STOPWORDS = new Set([
  '一个', '没有', '自己', '可以', '进行', '完成', '使用', '通过', '基于', '实现',
  '支持', '相关', '主要', '目前', '已经', '需要', '如果', '因为', '所以', '但是',
  '然后', '以及', '或者', '不是', '这个', '那个', '我们', '他们', '它们', '什么',
  '怎么', '如何', '这样', '那样', '一些', '所有', '每个', '其中', '当前', '同时',
]);

/**
 * CJK/EN 混合词云分词器：
 * - 英文/标识符按词边界提取，转小写并过滤英文停用词与纯数字
 * - 中文连续片段按常见虚词/助词切分；2~4 字短语直接保留，超过 4 字的长片段生成滑动 2-gram，并过滤中文停用词
 */
export function tokenizeForWordCloud(text: string): string[] {
  const input = String(text ?? '');
  if (!input.trim()) return [];
  const tokens: string[] = [];

  // 1. English / alphanumeric tokens on word boundaries
  const enMatches = input.match(/[A-Za-z][A-Za-z0-9_-]{1,}/g);
  if (enMatches) {
    for (const raw of enMatches) {
      const w = raw.toLowerCase().replace(/^[-_]+|[-_]+$/g, '');
      if (w.length < 2 || EN_STOPWORDS.has(w) || /^\d+$/.test(w)) continue;
      tokens.push(w);
    }
  }

  // 2. CJK phrases & bigrams
  const cjkRuns = input.match(/[\u4e00-\u9fff]+/g);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      const segments = run.split(CJK_STOP_CHARS_RE).filter((seg) => seg.length >= 2);
      for (const seg of segments) {
        if (seg.length <= 4) {
          if (!CJK_STOPWORDS.has(seg)) {
            tokens.push(seg);
          }
        } else {
          for (let i = 0; i <= seg.length - 2; i += 1) {
            const bg = seg.slice(i, i + 2);
            if (!CJK_STOPWORDS.has(bg)) {
              tokens.push(bg);
            }
          }
        }
      }
    }
  }

  return tokens;
}

/**
 * 计算排序后的词云权重条目：返回 `{ word, count, weight, text, value }`
 */
export function computeWordCloud(
  texts: readonly string[],
  options: { limit?: number; monitoredWords?: string[] } = {}
): WordFrequency[] {
  const fullText = texts.join(' ');
  const counts = new Map<string, number>();

  if (options.monitoredWords && options.monitoredWords.length > 0) {
    for (const word of options.monitoredWords) {
      const clean = word.trim();
      if (!clean) continue;
      const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const reg = new RegExp(escaped, 'gi');
      const match = fullText.match(reg);
      if (match && match.length > 0) {
        counts.set(clean, match.length);
      }
    }
  } else {
    for (const token of tokenizeForWordCloud(fullText)) {
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
  }

  const limit = typeof options.limit === 'number' && options.limit > 0 ? Math.floor(options.limit) : 50;
  const sorted = Array.from(counts.entries())
    .filter(([, count]) => count > 0)
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .slice(0, limit);

  const maxCount = sorted[0]?.[1] ?? 1;
  return sorted.map(([word, count]) => ({
    word,
    count,
    weight: Number((count / maxCount).toFixed(4)),
    text: word,
    value: count,
  }));
}

export interface AgentTelemetrySession {
  agentId: string;
  agentTypeName: string;
  displayName: string;
  startedAtMs: number;
  lastActiveMs: number;
  status: 'IDLE' | 'BUSY' | 'PAUSED' | 'TERMINATED' | 'LOST_BUFFER';
  currentObjective?: string;
  totalTokens: {
    input: number;
    output: number;
    total: number;
  };
  memoryBytesEst: number;
  ganttSpans: GanttSpan[];
  fileChanges: Map<string, FileChangeRecord>;
  logs: string[];
  /** 进入丢失缓冲区（LOST_BUFFER）的时间戳；未归档时为 undefined */
  archivedAt?: number;
}

/**
 * 丢失缓冲区会话条目（与 CommunicationMemoryEngine.LostBufferEntry 同构）：
 * 保留期内可查看与恢复，过期自动物理删除
 */
export interface LostSessionEntry {
  session: AgentTelemetrySession;
  archivedAt: number;
  expireAt: number;
  /** 归档前的会话状态（恢复时回填） */
  previousStatus: AgentTelemetrySession['status'];
}

export interface GlobalTelemetryStats {
  activeSessionCount: number;
  totalSessionCount: number;
  totalTokens: number;
  tokensPerSec: number;
  totalMemoryBytes: number;
}

/**
 * 遥测与指标采集器：管理全局指标、三轨甘特打点、文件热力改动与词频分词计算
 * + 会话级丢失缓冲区（Lost Buffer）生命周期管理
 */
export class TelemetryCollector {
  private sessions = new Map<string, AgentTelemetrySession>();
  // 丢失缓冲区：归档会话暂存（保留期内可恢复，过期物理删除）
  private lostSessions = new Map<string, LostSessionEntry>();
  private globalStartTime = Date.now();
  private tokenHistory: Array<{ timestamp: number; deltaTokens: number }> = [];
  // 丢失缓冲区默认保留窗口（毫秒，默认 7 天；测试可配置）
  private defaultBufferRetentionMs = 7 * 24 * 3600 * 1000;

  constructor(options: { retentionMs?: number } = {}) {
    if (options.retentionMs) {
      this.defaultBufferRetentionMs = options.retentionMs;
    }
    this.seedSampleDataIfEmpty();
  }

  public registerSession(session: {
    agentId: string;
    agentTypeName: string;
    displayName: string;
    currentObjective?: string;
  }): AgentTelemetrySession {
    const existing = this.sessions.get(session.agentId);
    if (existing) return existing;

    const newSession: AgentTelemetrySession = {
      agentId: session.agentId,
      agentTypeName: session.agentTypeName,
      displayName: session.displayName,
      startedAtMs: Date.now(),
      lastActiveMs: Date.now(),
      status: 'BUSY',
      currentObjective: session.currentObjective,
      totalTokens: { input: 0, output: 0, total: 0 },
      memoryBytesEst: 4 * 1024 * 1024, // 初始预估 4MB
      ganttSpans: [],
      fileChanges: new Map(),
      logs: [],
    };
    this.sessions.set(session.agentId, newSession);
    return newSession;
  }

  public getSession(agentId: string): AgentTelemetrySession | undefined {
    return this.sessions.get(agentId);
  }

  public listUnarchivedSessions(): AgentTelemetrySession[] {
    return Array.from(this.sessions.values()).filter(
      s => s.status !== 'TERMINATED' && s.status !== 'LOST_BUFFER'
    );
  }

  public getAllSessions(): AgentTelemetrySession[] {
    return Array.from(this.sessions.values());
  }

  public recordTokens(agentId: string, inputTokens: number, outputTokens: number): void {
    const s = this.sessions.get(agentId);
    if (s) {
      s.totalTokens.input += inputTokens;
      s.totalTokens.output += outputTokens;
      s.totalTokens.total += (inputTokens + outputTokens);
      s.lastActiveMs = Date.now();
      this.tokenHistory.push({ timestamp: Date.now(), deltaTokens: inputTokens + outputTokens });
      this.pruneOldTokenHistory();
    }
  }

  public recordGanttSpan(agentId: string, span: Omit<GanttSpan, 'id' | 'durationMs'>): GanttSpan {
    const s = this.sessions.get(agentId);
    const durationMs = Math.max(1, span.endMs - span.startMs);
    const newSpan: GanttSpan = {
      ...span,
      id: `span_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      durationMs,
    };
    if (s) {
      s.ganttSpans.push(newSpan);
      s.lastActiveMs = Date.now();
    }
    return newSpan;
  }

  public recordFileChange(agentId: string, filePath: string, additions: number, deletions: number): void {
    const s = this.sessions.get(agentId);
    if (!s) return;
    const existing = s.fileChanges.get(filePath) || {
      filePath,
      additions: 0,
      deletions: 0,
      churn: 0,
      lastModifiedMs: Date.now(),
    };
    existing.additions += additions;
    existing.deletions += deletions;
    existing.churn += (additions + deletions);
    existing.lastModifiedMs = Date.now();
    s.fileChanges.set(filePath, existing);
    s.lastActiveMs = Date.now();
  }

  public appendLog(agentId: string, text: string): void {
    const s = this.sessions.get(agentId);
    if (s) {
      s.logs.push(`[${new Date().toLocaleTimeString()}] ${text}`);
      s.lastActiveMs = Date.now();
    }
  }

  public terminateSession(agentId: string): boolean {
    const s = this.sessions.get(agentId);
    if (!s) return false;
    s.status = 'TERMINATED';
    s.lastActiveMs = Date.now();
    this.appendLog(agentId, '🚨 会话已被紧急终止 (Emergency Terminated by Operator)');
    return true;
  }

  // ---------- 会话丢失缓冲区（Lost Buffer） ----------

  /**
   * 归档会话：移出活跃列表，打上 LOST_BUFFER 状态，进入丢失缓冲区。
   * 保留期内（retentionMs，默认 7 天）可查看与随时恢复，过期自动物理删除。
   */
  public archiveSession(agentId: string, retentionMs?: number): boolean {
    const s = this.sessions.get(agentId);
    if (!s || s.status === 'LOST_BUFFER') {
      return false;
    }
    const previousStatus = s.status;
    s.status = 'LOST_BUFFER';
    s.archivedAt = Date.now();
    s.lastActiveMs = Date.now();

    const actualRetention = retentionMs ?? this.defaultBufferRetentionMs;
    this.lostSessions.set(agentId, {
      session: s,
      archivedAt: s.archivedAt,
      expireAt: Date.now() + Math.max(0, actualRetention),
      previousStatus,
    });
    return true;
  }

  /** 列出丢失缓冲区中的全部会话（自动先清理已过期条目） */
  public listLostSessions(): LostSessionEntry[] {
    this.purgeExpired();
    return Array.from(this.lostSessions.values());
  }

  /** 从丢失缓冲区恢复会话至常规列表（回填归档前状态） */
  public restoreSession(agentId: string): boolean {
    const item = this.lostSessions.get(agentId);
    if (!item) return false;
    item.session.status = item.previousStatus === 'LOST_BUFFER' ? 'IDLE' : item.previousStatus;
    item.session.archivedAt = undefined;
    item.session.lastActiveMs = Date.now();
    this.lostSessions.delete(agentId);
    return true;
  }

  /** 检查并物理删除丢失缓冲区中已过期的会话（可注入 now 供测试） */
  public purgeExpired(now: number = Date.now()): number {
    let purgedCount = 0;
    for (const [agentId, item] of this.lostSessions.entries()) {
      if (now >= item.expireAt) {
        this.lostSessions.delete(agentId);
        this.sessions.delete(agentId);
        purgedCount++;
      }
    }
    return purgedCount;
  }

  /**
   * 全局状态总览指标
   */
  public getGlobalStats(): GlobalTelemetryStats {
    let totalTokens = 0;
    let totalMemoryBytes = 0;
    let activeSessionCount = 0;

    for (const s of this.sessions.values()) {
      totalTokens += s.totalTokens.total;
      totalMemoryBytes += s.memoryBytesEst;
      if (s.status !== 'TERMINATED' && s.status !== 'LOST_BUFFER') {
        activeSessionCount++;
      }
    }

    const now = Date.now();
    const recent = this.tokenHistory.filter(t => now - t.timestamp <= 10000);
    const recentTokens = recent.reduce((sum, item) => sum + item.deltaTokens, 0);
    const tokensPerSec = Math.round(recentTokens / 10);

    return {
      activeSessionCount,
      totalSessionCount: this.sessions.size,
      totalTokens,
      tokensPerSec,
      totalMemoryBytes,
    };
  }

  /**
   * 聚合文件热力图统计（支持按被观测 Agent 范围过滤并动态降序排列）
   */
  public getFileHeatmap(agentFilter: string[] = ['*']): FileChangeRecord[] {
    const aggregated = new Map<string, FileChangeRecord>();

    for (const s of this.sessions.values()) {
      if (!agentFilter.includes('*') && !agentFilter.includes(s.agentId) && !agentFilter.includes(s.agentTypeName)) {
        continue;
      }
      for (const [file, record] of s.fileChanges.entries()) {
        const item = aggregated.get(file) || {
          filePath: file,
          additions: 0,
          deletions: 0,
          churn: 0,
          lastModifiedMs: 0,
        };
        item.additions += record.additions;
        item.deletions += record.deletions;
        item.churn += record.churn;
        item.lastModifiedMs = Math.max(item.lastModifiedMs, record.lastModifiedMs);
        aggregated.set(file, item);
      }
    }

    return Array.from(aggregated.values()).sort((a, b) => b.churn - a.churn);
  }

  /**
   * 词云分词计算：
   * - agentFilter: 被观测 Agent 范围 (['*'] 或 指定 id/类型)
   * - timeHorizonMs: 时区窗口 (距离当前时间多少毫秒以内的记录)
   * - monitoredWords: 指定受监控关键词 (如未提供则启用自然分词)
   */
  public getWordCloud(options: {
    agentFilter?: string[];
    timeHorizonMs?: number;
    monitoredWords?: string[];
  } = {}): WordFrequency[] {
    const agents = options.agentFilter || ['*'];
    const cutoff = options.timeHorizonMs ? Date.now() - options.timeHorizonMs : 0;
    const textCorpus: string[] = [];

    for (const s of this.sessions.values()) {
      if (!agents.includes('*') && !agents.includes(s.agentId) && !agents.includes(s.agentTypeName)) {
        continue;
      }
      if (s.lastActiveMs < cutoff) continue;
      if (s.currentObjective) textCorpus.push(s.currentObjective);
      textCorpus.push(...s.logs);
      for (const span of s.ganttSpans) {
        if (span.startMs >= cutoff) textCorpus.push(span.label);
      }
    }

    return computeWordCloud(textCorpus, {
      limit: 50,
      monitoredWords: options.monitoredWords,
    });
  }

  private pruneOldTokenHistory() {
    const cutoff = Date.now() - 30000;
    this.tokenHistory = this.tokenHistory.filter(t => t.timestamp > cutoff);
  }

  private seedSampleDataIfEmpty() {
    if (this.sessions.size > 0) return;
    const now = Date.now();

    // 预置默认活跃 UnionAgent 示例
    this.registerSession({
      agentId: 'agent_union_default_01',
      agentTypeName: 'UnionAgent',
      displayName: 'Union 助手 #01',
      currentObjective: '重构 Uniagents Dashboard 侧边栏与甘特图视图',
    });
    this.recordTokens('agent_union_default_01', 3200, 1100);
    this.recordGanttSpan('agent_union_default_01', {
      track: 'reasoning',
      label: '解析 Dashboard 双面板与指标拓扑需求',
      startMs: now - 35000,
      endMs: now - 28000,
    });
    this.recordGanttSpan('agent_union_default_01', {
      track: 'tool',
      label: '编写 TelemetryCollector 遥测引擎代码',
      startMs: now - 27000,
      endMs: now - 12000,
    });
    this.recordGanttSpan('agent_union_default_01', {
      track: 'injection',
      label: '注入 System Reminder 通信回执',
      startMs: now - 11000,
      endMs: now - 8000,
    });
    this.recordFileChange('agent_union_default_01', 'packages/uniagents/src/telemetry/index.ts', 180, 0);
    this.recordFileChange('agent_union_default_01', 'vscode-uniagents/src/extension.ts', 220, 45);
    this.appendLog('agent_union_default_01', '初始化遥测采集器成功');
    this.appendLog('agent_union_default_01', '完成三轨甘特图时间跨度计算');

    this.registerSession({
      agentId: 'agent_union_default_02',
      agentTypeName: 'UnionAgent',
      displayName: 'Union 助手 #02',
      currentObjective: '检索 Agent 生产力操作系统甘特图与词云技术文献',
    });
    this.recordTokens('agent_union_default_02', 1500, 800);
    this.recordGanttSpan('agent_union_default_02', {
      track: 'reasoning',
      label: '生成词云自然分词与加权公式',
      startMs: now - 20000,
      endMs: now - 15000,
    });
    this.recordGanttSpan('agent_union_default_02', {
      track: 'tool',
      label: '调用 agent-reach 检索学术论文',
      startMs: now - 14000,
      endMs: now - 5000,
    });
    this.recordFileChange('agent_union_default_02', 'docs/research/agent-dashboard.md', 95, 12);
    this.appendLog('agent_union_default_02', '检索到 8 篇高价值参考文献并输出指针');
  }
}
