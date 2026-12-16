/**
 * UniTime — Backend Subengine backed purely by DbKernel (SQLite).
 *
 * Enforces:
 * - Invariant A: Creating the first child under a leaf auto-creates a '非归类' default bucket
 *   child and migrates existing entries + active session from parent to that bucket.
 * - Invariant B: Parent timing resolves recursively down `defaultChildId` to a leaf;
 *   all entries belong to leaves and tree stats aggregate bottom-up.
 * - Invariant C: Default bucket can be renamed or rebound, and cannot be deleted while
 *   still bound as its parent's `defaultChildId`.
 */
import * as crypto from 'node:crypto';
import type { IDbKernel, VaultKernel } from '../kernels/index.js';
import {
  TimeSubengineError,
  UNITIME_ISSUES_DIR,
  UNITIME_PLANS_DIR,
  type ActiveClockView,
  type ActivityTreeNode,
  type ActivityTreeResult,
  type ClockNextSegmentResult,
  type ClockStartInput,
  type ClockStartResult,
  type ClockStatusResult,
  type ClockStopResult,
  type CreateActivityInput,
  type CreateActivityResult,
  type DeleteActivityResult,
  type ListEntriesInput,
  type SetDefaultChildResult,
  type StatsSummaryInput,
  type StatsSummaryResult,
  type SyncTimeFilesResult,
  type TimeActivity,
  type TimeClockMode,
  type TimeClockStatus,
  type TimeEntry,
  type TimeTable,
  type TimeTableSegment,
  type UniTimeIssueFileV1,
  type UniTimeIssueNodeSnapshot,
  type UniTimePlanFileV1,
  type UpdateActivityInput,
  type UpsertTimeTableInput,
} from './types.js';

export interface TimeSubengineOptions {
  db: IDbKernel;
  vault?: VaultKernel;
  now?: () => number;
}

function issueFileRelPath(rootId: string): string {
  return `${UNITIME_ISSUES_DIR}/${rootId}.uti`;
}

function planFileRelPath(planId: string): string {
  return `${UNITIME_PLANS_DIR}/${planId}.utp`;
}

interface ActivityRow {
  id: string;
  parent_id: string | null;
  name: string;
  description: string | null;
  color: string | null;
  default_child_id: string | null;
  is_default_bucket: number;
  linked_issue_id: string | null;
  sort_order: number;
  archived: number;
  created_at: number;
  updated_at: number;
}

interface TimeTableRow {
  id: string;
  name: string;
  description: string | null;
  builtin: number;
  repeat_count: number;
  segments_json: string;
  created_at: number;
  updated_at: number;
}

interface TimeEntryRow {
  id: string;
  activity_id: string;
  requested_activity_id: string | null;
  mode: string;
  timetable_id: string | null;
  segment_id: string | null;
  segment_title: string | null;
  started_at: number;
  ended_at: number;
  duration_sec: number;
  note: string | null;
  created_at: number;
}

interface ActiveSessionRow {
  id: string;
  mode: string;
  status: string;
  requested_activity_id: string;
  resolved_activity_id: string;
  timetable_id: string | null;
  slot_index: number;
  started_at: number;
  segment_started_at: number;
  last_resumed_at: number;
  accumulated_sec: number;
  note: string | null;
}

const DEFAULT_BUCKET_NAME = '非归类';
const DEFAULT_TIMETABLE_ID = 'classic-pomodoro';

const BUILTIN_TIMETABLES: Array<{
  id: string;
  name: string;
  description: string;
  repeatCount: number;
  segments: TimeTableSegment[];
}> = [
  {
    id: 'classic-pomodoro',
    name: '经典番茄钟',
    description: '标准 4 轮番茄工作法（25 分钟专注 / 5 分钟短休 x 3 + 25 分钟专注 / 15 分钟长休）',
    repeatCount: 1,
    segments: [
      { id: 'pom-f1', title: '专注 #1', kind: 'focus', durationSec: 25 * 60 },
      { id: 'pom-b1', title: '短休 #1', kind: 'break', durationSec: 5 * 60 },
      { id: 'pom-f2', title: '专注 #2', kind: 'focus', durationSec: 25 * 60 },
      { id: 'pom-b2', title: '短休 #2', kind: 'break', durationSec: 5 * 60 },
      { id: 'pom-f3', title: '专注 #3', kind: 'focus', durationSec: 25 * 60 },
      { id: 'pom-b3', title: '短休 #3', kind: 'break', durationSec: 5 * 60 },
      { id: 'pom-f4', title: '专注 #4', kind: 'focus', durationSec: 25 * 60 },
      { id: 'pom-b4', title: '长休', kind: 'break', durationSec: 15 * 60 },
    ],
  },
  {
    id: 'deep-work-90',
    name: '深度专注 90/20',
    description: '90 分钟超长深度专注配合 20 分钟恢复休息',
    repeatCount: 1,
    segments: [
      { id: 'dw-f1', title: '深度专注', kind: 'focus', durationSec: 90 * 60 },
      { id: 'dw-b1', title: '恢复休息', kind: 'break', durationSec: 20 * 60 },
    ],
  },
  {
    id: 'study-flow',
    name: '结构化学习流',
    description: '30m 文献阅读 / 5m 休息 / 45m 深度实践 / 10m 复盘休息',
    repeatCount: 1,
    segments: [
      { id: 'sf-f1', title: '文献阅读', kind: 'focus', durationSec: 30 * 60 },
      { id: 'sf-b1', title: '休息', kind: 'break', durationSec: 5 * 60 },
      { id: 'sf-f2', title: '深度实践', kind: 'focus', durationSec: 45 * 60 },
      { id: 'sf-b2', title: '复盘休息', kind: 'break', durationSec: 10 * 60 },
    ],
  },
];

function genId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function rowToActivity(row: ActivityRow): TimeActivity {
  return {
    id: row.id,
    parentId: row.parent_id ?? null,
    name: row.name,
    description: row.description ?? null,
    color: row.color ?? null,
    defaultChildId: row.default_child_id ?? null,
    isDefaultBucket: row.is_default_bucket === 1,
    linkedIssueId: row.linked_issue_id ?? null,
    sortOrder: Number(row.sort_order ?? 0),
    archived: row.archived === 1,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function rowToTimeTable(row: TimeTableRow): TimeTable {
  let segments: TimeTableSegment[] = [];
  try {
    const parsed = JSON.parse(row.segments_json);
    if (Array.isArray(parsed)) segments = parsed as TimeTableSegment[];
  } catch {
    segments = [];
  }
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    builtin: row.builtin === 1,
    repeatCount: Math.max(1, Number(row.repeat_count ?? 1)),
    segments,
    filePath: planFileRelPath(row.id),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function rowToEntry(row: TimeEntryRow): TimeEntry {
  return {
    id: row.id,
    activityId: row.activity_id,
    requestedActivityId: row.requested_activity_id ?? null,
    mode: row.mode === 'plan' ? 'plan' : 'free',
    timetableId: row.timetable_id ?? null,
    segmentId: row.segment_id ?? null,
    segmentTitle: row.segment_title ?? null,
    startedAt: Number(row.started_at),
    endedAt: Number(row.ended_at),
    durationSec: Number(row.duration_sec),
    note: row.note ?? null,
    createdAt: Number(row.created_at),
  };
}

function localDayStartTs(nowMs: number): number {
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function expandTimeTableSegments(tt: TimeTable): TimeTableSegment[] {
  const repeat = Math.max(1, Math.floor(tt.repeatCount || 1));
  const out: TimeTableSegment[] = [];
  for (let i = 0; i < repeat; i += 1) {
    for (const seg of tt.segments) {
      out.push(seg);
    }
  }
  return out;
}

function normalizeSegments(raw: TimeTableSegment[]): TimeTableSegment[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new TimeSubengineError('invalid', '时间表至少需要包含 1 个时段（segments）');
  }
  return raw.map((seg, idx) => {
    const title = typeof seg.title === 'string' ? seg.title.trim() : '';
    if (!title) {
      throw new TimeSubengineError('invalid', `第 ${idx + 1} 个时段标题不能为空`);
    }
    const kind = seg.kind;
    if (kind !== 'focus' && kind !== 'break') {
      throw new TimeSubengineError('invalid', `第 ${idx + 1} 个时段类型必须为 focus 或 break`);
    }
    const durationSec = Math.floor(Number(seg.durationSec));
    if (!Number.isFinite(durationSec) || durationSec < 1) {
      throw new TimeSubengineError('invalid', `第 ${idx + 1} 个时段时长必须 >= 1 秒`);
    }
    const id =
      typeof seg.id === 'string' && seg.id.trim().length > 0 ? seg.id.trim() : genId('seg');
    return {
      id,
      title,
      kind,
      durationSec,
      ...(seg.activityId !== undefined ? { activityId: seg.activityId } : {}),
      ...(seg.autoAdvance !== undefined ? { autoAdvance: Boolean(seg.autoAdvance) } : {}),
      ...(seg.scheduledStart !== undefined ? { scheduledStart: seg.scheduledStart } : {}),
    };
  });
}

export class TimeSubengine {
  private readonly db: IDbKernel;
  private readonly vault?: VaultKernel;
  private readonly now: () => number;

  constructor(options: TimeSubengineOptions) {
    this.db = options.db;
    this.vault = options.vault;
    this.now = options.now ?? (() => Date.now());
    this.ensureSchema();
    this.seedDefaultsOnce();
    this.ensureMissingFilesWritten();
  }

  private ensureSchema(): void {
    const statements = [
      `CREATE TABLE IF NOT EXISTS time_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS time_activities (
        id TEXT PRIMARY KEY,
        parent_id TEXT REFERENCES time_activities(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT,
        color TEXT,
        default_child_id TEXT,
        is_default_bucket INTEGER NOT NULL DEFAULT 0,
        linked_issue_id TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS time_tables (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        builtin INTEGER NOT NULL DEFAULT 0,
        repeat_count INTEGER NOT NULL DEFAULT 1,
        segments_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS time_entries (
        id TEXT PRIMARY KEY,
        activity_id TEXT NOT NULL REFERENCES time_activities(id) ON DELETE CASCADE,
        requested_activity_id TEXT,
        mode TEXT NOT NULL,
        timetable_id TEXT,
        segment_id TEXT,
        segment_title TEXT,
        started_at INTEGER NOT NULL,
        ended_at INTEGER NOT NULL,
        duration_sec INTEGER NOT NULL,
        note TEXT,
        created_at INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS time_active_session (
        id TEXT PRIMARY KEY CHECK (id = 'active'),
        mode TEXT NOT NULL,
        status TEXT NOT NULL,
        requested_activity_id TEXT NOT NULL,
        resolved_activity_id TEXT NOT NULL,
        timetable_id TEXT,
        slot_index INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER NOT NULL,
        segment_started_at INTEGER NOT NULL,
        last_resumed_at INTEGER NOT NULL,
        accumulated_sec INTEGER NOT NULL DEFAULT 0,
        note TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_time_activities_parent
        ON time_activities(parent_id, sort_order, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_time_entries_activity
        ON time_entries(activity_id, started_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_time_entries_started
        ON time_entries(started_at DESC)`,
    ];
    for (const sql of statements) {
      this.db.sqlExec(sql);
    }
  }

  private getTimeMeta(key: string): string | null {
    const rows = this.db.sqlQuery<{ value: string }>(
      'SELECT value FROM time_meta WHERE key = ?',
      [key]
    );
    return rows.length > 0 ? rows[0].value : null;
  }

  private setTimeMeta(key: string, value: string): void {
    this.db.sqlExec(
      'INSERT INTO time_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [key, value]
    );
  }

  private seedDefaultsOnce(): void {
    const ts = this.now();
    this.db.transaction(() => {
      if (this.getTimeMeta('builtins_seeded') !== '1') {
        for (const tt of BUILTIN_TIMETABLES) {
          this.db.sqlExec(
            `INSERT OR IGNORE INTO time_tables
              (id, name, description, builtin, repeat_count, segments_json, created_at, updated_at)
             VALUES (?, ?, ?, 1, ?, ?, ?, ?)`,
            [tt.id, tt.name, tt.description, tt.repeatCount, JSON.stringify(tt.segments), ts, ts]
          );
        }
        this.setTimeMeta('builtins_seeded', '1');
      }

      if (this.getTimeMeta('activities_seeded') !== '1') {
        const rootId = 'act_study';
        const bucketId = 'act_study_default';
        const readId = 'act_study_reading';
        const hwId = 'act_study_homework';
        const color = '#3b82f6';
        this.db.sqlExec(
          `INSERT OR IGNORE INTO time_activities
            (id, parent_id, name, description, color, default_child_id, is_default_bucket, linked_issue_id, sort_order, archived, created_at, updated_at)
           VALUES (?, NULL, ?, ?, ?, ?, 0, NULL, 0, 0, ?, ?)`,
          [rootId, '学习', '默认学习与研究事项树', color, bucketId, ts, ts]
        );
        this.db.sqlExec(
          `INSERT OR IGNORE INTO time_activities
            (id, parent_id, name, description, color, default_child_id, is_default_bucket, linked_issue_id, sort_order, archived, created_at, updated_at)
           VALUES (?, ?, ?, NULL, ?, NULL, 1, NULL, 0, 0, ?, ?)`,
          [bucketId, rootId, DEFAULT_BUCKET_NAME, color, ts, ts]
        );
        this.db.sqlExec(
          `INSERT OR IGNORE INTO time_activities
            (id, parent_id, name, description, color, default_child_id, is_default_bucket, linked_issue_id, sort_order, archived, created_at, updated_at)
           VALUES (?, ?, ?, NULL, ?, NULL, 0, NULL, 1, 0, ?, ?)`,
          [readId, rootId, '阅读文献', color, ts, ts]
        );
        this.db.sqlExec(
          `INSERT OR IGNORE INTO time_activities
            (id, parent_id, name, description, color, default_child_id, is_default_bucket, linked_issue_id, sort_order, archived, created_at, updated_at)
           VALUES (?, ?, ?, NULL, ?, NULL, 0, NULL, 2, 0, ?, ?)`,
          [hwId, rootId, '写作业', color, ts, ts]
        );
        this.setTimeMeta('activities_seeded', '1');
      }
    });
  }

  // ---------- Vault File Persistence (.uti / .utp) ----------

  private findRootActivityId(activityId: string): string | null {
    const visited = new Set<string>();
    let cur = this.getActivityById(activityId);
    if (!cur) return null;
    while (cur.parentId && !visited.has(cur.id)) {
      visited.add(cur.id);
      const parent = this.getActivityById(cur.parentId);
      if (!parent) break;
      cur = parent;
    }
    return cur.id;
  }

  private buildIssueSnapshot(rootId: string): UniTimeIssueFileV1 | null {
    const all = this.listAllActivities();
    const byId = new Map<string, TimeActivity>();
    const childrenByParent = new Map<string, TimeActivity[]>();
    for (const a of all) {
      byId.set(a.id, a);
      if (a.parentId) {
        const list = childrenByParent.get(a.parentId) ?? [];
        list.push(a);
        childrenByParent.set(a.parentId, list);
      }
    }
    const root = byId.get(rootId);
    if (!root || root.parentId !== null) return null;

    const buildChild = (act: TimeActivity, seen: Set<string>): UniTimeIssueNodeSnapshot => {
      seen.add(act.id);
      const kids = (childrenByParent.get(act.id) ?? [])
        .filter((c) => !seen.has(c.id))
        .map((c) => buildChild(c, seen));
      return {
        id: act.id,
        name: act.name,
        description: act.description,
        color: act.color,
        defaultChildId: act.defaultChildId,
        isDefaultBucket: act.isDefaultBucket,
        linkedIssueId: act.linkedIssueId,
        sortOrder: act.sortOrder,
        archived: act.archived,
        createdAt: act.createdAt,
        updatedAt: act.updatedAt,
        children: kids,
      };
    };

    const seen = new Set<string>([root.id]);
    const children = (childrenByParent.get(root.id) ?? [])
      .filter((c) => !seen.has(c.id))
      .map((c) => buildChild(c, seen));

    return {
      kind: 'unitime.issue',
      schemaVersion: 1,
      id: root.id,
      name: root.name,
      description: root.description,
      color: root.color,
      defaultChildId: root.defaultChildId,
      linkedIssueId: root.linkedIssueId,
      sortOrder: root.sortOrder,
      archived: root.archived,
      createdAt: root.createdAt,
      updatedAt: root.updatedAt,
      children,
    };
  }

  private buildPlanSnapshot(tt: TimeTable): UniTimePlanFileV1 {
    return {
      kind: 'unitime.plan',
      schemaVersion: 1,
      id: tt.id,
      name: tt.name,
      description: tt.description,
      builtin: tt.builtin,
      repeatCount: tt.repeatCount,
      segments: tt.segments,
      createdAt: tt.createdAt,
      updatedAt: tt.updatedAt,
    };
  }

  private writeIssueFile(rootId: string): string | null {
    if (!this.vault) return null;
    const doc = this.buildIssueSnapshot(rootId);
    if (!doc) return null;
    const relPath = issueFileRelPath(rootId);
    this.vault.writeTextAtomic(relPath, `${JSON.stringify(doc, null, 2)}\n`);
    return relPath;
  }

  private deleteIssueFile(rootId: string): void {
    if (!this.vault) return;
    this.vault.deleteIfExists(issueFileRelPath(rootId));
  }

  private writePlanFile(tt: TimeTable): string | null {
    if (!this.vault) return null;
    const doc = this.buildPlanSnapshot(tt);
    const relPath = planFileRelPath(tt.id);
    this.vault.writeTextAtomic(relPath, `${JSON.stringify(doc, null, 2)}\n`);
    return relPath;
  }

  private deletePlanFile(planId: string): void {
    if (!this.vault) return;
    this.vault.deleteIfExists(planFileRelPath(planId));
  }

  private ensureMissingFilesWritten(): void {
    if (!this.vault) return;
    const allActivities = this.listAllActivities();
    for (const act of allActivities) {
      if (act.parentId === null && !this.vault.exists(issueFileRelPath(act.id))) {
        this.writeIssueFile(act.id);
      }
    }
    const { timetables } = this.listTimeTables();
    for (const tt of timetables) {
      if (!this.vault.exists(planFileRelPath(tt.id))) {
        this.writePlanFile(tt);
      }
    }
  }

  public syncFiles(): SyncTimeFilesResult {
    if (!this.vault) {
      return { issuesWritten: [], plansWritten: [] };
    }
    const issuesWritten: string[] = [];
    const plansWritten: string[] = [];

    const allActivities = this.listAllActivities();
    for (const act of allActivities) {
      if (act.parentId === null) {
        const relPath = this.writeIssueFile(act.id);
        if (relPath) issuesWritten.push(relPath);
      }
    }

    const { timetables } = this.listTimeTables();
    for (const tt of timetables) {
      const relPath = this.writePlanFile(tt);
      if (relPath) plansWritten.push(relPath);
    }

    return { issuesWritten, plansWritten };
  }

  // ---------- Activity Helpers ----------

  private getActivityById(id: string): TimeActivity | null {
    const rows = this.db.sqlQuery<ActivityRow>(
      'SELECT * FROM time_activities WHERE id = ?',
      [id]
    );
    return rows.length > 0 ? rowToActivity(rows[0]) : null;
  }

  private requireActivity(id: string): TimeActivity {
    const act = this.getActivityById(id);
    if (!act) {
      throw new TimeSubengineError('not-found', `事项不存在: ${id}`);
    }
    return act;
  }

  private listAllActivities(): TimeActivity[] {
    const rows = this.db.sqlQuery<ActivityRow>(
      'SELECT * FROM time_activities ORDER BY sort_order ASC, created_at ASC'
    );
    return rows.map(rowToActivity);
  }

  /**
   * Invariant B: Follow `defaultChildId` recursively down to a leaf (with cycle guard).
   */
  public resolveTargetActivity(activityId: string): TimeActivity {
    const start = this.requireActivity(activityId);
    const visited = new Set<string>([start.id]);
    let current = start;
    while (current.defaultChildId) {
      const nextId = current.defaultChildId;
      if (visited.has(nextId)) {
        throw new TimeSubengineError('conflict', `检测到默认子事项循环引用: ${nextId}`);
      }
      const next = this.getActivityById(nextId);
      if (!next || next.parentId !== current.id) {
        break;
      }
      visited.add(next.id);
      current = next;
    }
    return current;
  }

  private getPathNames(activityId: string): string[] {
    const names: string[] = [];
    const visited = new Set<string>();
    let cur = this.getActivityById(activityId);
    while (cur && !visited.has(cur.id)) {
      visited.add(cur.id);
      names.push(cur.name);
      cur = cur.parentId ? this.getActivityById(cur.parentId) : null;
    }
    return names.reverse();
  }

  private collectSubtreeIds(rootId: string): string[] {
    const all = this.listAllActivities();
    const childrenByParent = new Map<string, string[]>();
    for (const a of all) {
      if (a.parentId) {
        const list = childrenByParent.get(a.parentId) ?? [];
        list.push(a.id);
        childrenByParent.set(a.parentId, list);
      }
    }
    const result: string[] = [];
    const stack = [rootId];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      result.push(id);
      const children = childrenByParent.get(id);
      if (children) {
        for (const c of children) stack.push(c);
      }
    }
    return result;
  }

  // ---------- Activity CRUD & Tree ----------

  public getActivityTree(dayStartTs?: number): ActivityTreeResult {
    const flat = this.listAllActivities();
    const dayStart = dayStartTs ?? localDayStartTs(this.now());

    const statsRows = this.db.sqlQuery<{
      activity_id: string;
      total_sec: number;
      today_sec: number;
      session_count: number;
    }>(
      `SELECT
        activity_id,
        COALESCE(SUM(duration_sec), 0) AS total_sec,
        COALESCE(SUM(CASE WHEN started_at >= ? THEN duration_sec ELSE 0 END), 0) AS today_sec,
        COUNT(*) AS session_count
       FROM time_entries
       GROUP BY activity_id`,
      [dayStart]
    );

    const statsByAct = new Map<string, { totalSec: number; todaySec: number; count: number }>();
    for (const r of statsRows) {
      statsByAct.set(r.activity_id, {
        totalSec: Number(r.total_sec ?? 0),
        todaySec: Number(r.today_sec ?? 0),
        count: Number(r.session_count ?? 0),
      });
    }

    const nodeMap = new Map<string, ActivityTreeNode>();
    for (const a of flat) {
      const own = statsByAct.get(a.id) ?? { totalSec: 0, todaySec: 0, count: 0 };
      nodeMap.set(a.id, {
        ...a,
        ownTotalSec: own.totalSec,
        ownTodaySec: own.todaySec,
        ownSessionCount: own.count,
        totalSec: own.totalSec,
        todaySec: own.todaySec,
        sessionCount: own.count,
        children: [],
      });
    }

    const roots: ActivityTreeNode[] = [];
    for (const a of flat) {
      const node = nodeMap.get(a.id)!;
      if (a.parentId && nodeMap.has(a.parentId)) {
        nodeMap.get(a.parentId)!.children.push(node);
      } else {
        roots.push(node);
      }
    }

    const aggregate = (node: ActivityTreeNode, rootFilePath: string): void => {
      node.filePath = rootFilePath;
      let total = node.ownTotalSec;
      let today = node.ownTodaySec;
      let count = node.ownSessionCount;
      for (const child of node.children) {
        aggregate(child, rootFilePath);
        total += child.totalSec;
        today += child.todaySec;
        count += child.sessionCount;
      }
      node.totalSec = total;
      node.todaySec = today;
      node.sessionCount = count;
    };

    for (const root of roots) {
      aggregate(root, issueFileRelPath(root.id));
    }

    return { tree: roots, flat };
  }

  /**
   * Creates an activity. Enforces Invariant A when adding the first child to a leaf.
   */
  public createActivity(input: CreateActivityInput): CreateActivityResult {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) {
      throw new TimeSubengineError('invalid', '事项名称不能为空');
    }
    const parentId = input.parentId ?? null;
    const description = input.description ?? null;
    const color = input.color ?? null;
    const linkedIssueId = input.linkedIssueId ?? null;
    const ts = this.now();

    const result = this.db.transaction(() => {
      if (parentId === null) {
        const maxRows = this.db.sqlQuery<{ max_sort: number | null }>(
          'SELECT MAX(sort_order) AS max_sort FROM time_activities WHERE parent_id IS NULL'
        );
        const sortOrder =
          maxRows.length > 0 && maxRows[0].max_sort !== null
            ? Number(maxRows[0].max_sort) + 1
            : 0;
        const id = genId('act');
        this.db.sqlExec(
          `INSERT INTO time_activities
            (id, parent_id, name, description, color, default_child_id, is_default_bucket, linked_issue_id, sort_order, archived, created_at, updated_at)
           VALUES (?, NULL, ?, ?, ?, NULL, 0, ?, ?, 0, ?, ?)`,
          [id, name, description, color, linkedIssueId, sortOrder, ts, ts]
        );
        return {
          activity: this.requireActivity(id),
          createdDefaultBucket: null,
        };
      }

      const parent = this.requireActivity(parentId);
      const existingChildren = this.db.sqlQuery<{ id: string; sort_order: number }>(
        'SELECT id, sort_order FROM time_activities WHERE parent_id = ? ORDER BY sort_order ASC',
        [parent.id]
      );

      let createdDefaultBucket: TimeActivity | null = null;
      let newSortOrder: number;

      if (existingChildren.length === 0) {
        // Invariant A: First explicit child under a leaf -> auto-create '非归类' bucket + migrate entries & active session
        const bucketId = genId('act');
        this.db.sqlExec(
          `INSERT INTO time_activities
            (id, parent_id, name, description, color, default_child_id, is_default_bucket, linked_issue_id, sort_order, archived, created_at, updated_at)
           VALUES (?, ?, ?, NULL, ?, NULL, 1, NULL, 0, 0, ?, ?)`,
          [bucketId, parent.id, DEFAULT_BUCKET_NAME, parent.color, ts, ts]
        );
        this.db.sqlExec(
          'UPDATE time_activities SET default_child_id = ?, updated_at = ? WHERE id = ?',
          [bucketId, ts, parent.id]
        );
        this.db.sqlExec(
          'UPDATE time_entries SET activity_id = ? WHERE activity_id = ?',
          [bucketId, parent.id]
        );
        this.db.sqlExec(
          'UPDATE time_active_session SET resolved_activity_id = ? WHERE resolved_activity_id = ?',
          [bucketId, parent.id]
        );
        createdDefaultBucket = this.requireActivity(bucketId);
        newSortOrder = 1;
      } else {
        const maxSort = existingChildren.reduce(
          (acc, c) => Math.max(acc, Number(c.sort_order ?? 0)),
          0
        );
        newSortOrder = maxSort + 1;
      }

      const childId = genId('act');
      this.db.sqlExec(
        `INSERT INTO time_activities
          (id, parent_id, name, description, color, default_child_id, is_default_bucket, linked_issue_id, sort_order, archived, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, 0, ?, ?, 0, ?, ?)`,
        [
          childId,
          parent.id,
          name,
          description,
          color ?? parent.color,
          linkedIssueId,
          newSortOrder,
          ts,
          ts,
        ]
      );

      return {
        activity: this.requireActivity(childId),
        createdDefaultBucket,
      };
    });

    const rootId = this.findRootActivityId(result.activity.id);
    if (rootId) {
      this.writeIssueFile(rootId);
    }
    return result;
  }

  public updateActivity(input: UpdateActivityInput): { activity: TimeActivity } {
    const existing = this.requireActivity(input.id);
    const nextName =
      input.name !== undefined ? input.name.trim() : existing.name;
    if (!nextName) {
      throw new TimeSubengineError('invalid', '事项名称不能为空');
    }
    const nextDesc =
      input.description !== undefined ? input.description : existing.description;
    const nextColor = input.color !== undefined ? input.color : existing.color;
    const nextLinkedIssue =
      input.linkedIssueId !== undefined ? input.linkedIssueId : existing.linkedIssueId;
    const nextArchived =
      input.archived !== undefined ? (input.archived ? 1 : 0) : existing.archived ? 1 : 0;
    const ts = this.now();

    this.db.sqlExec(
      `UPDATE time_activities
       SET name = ?, description = ?, color = ?, linked_issue_id = ?, archived = ?, updated_at = ?
       WHERE id = ?`,
      [nextName, nextDesc, nextColor, nextLinkedIssue, nextArchived, ts, existing.id]
    );
    const updated = this.requireActivity(existing.id);
    const rootId = this.findRootActivityId(updated.id);
    if (rootId) {
      this.writeIssueFile(rootId);
    }
    return { activity: updated };
  }

  public setDefaultChild(parentId: string, childId: string): SetDefaultChildResult {
    const ts = this.now();
    const result = this.db.transaction(() => {
      const parent = this.requireActivity(parentId);
      const child = this.requireActivity(childId);
      if (child.parentId !== parent.id) {
        throw new TimeSubengineError(
          'invalid',
          `事项 ${childId} 不是 ${parentId} 的直接子事项，无法设为默认落点`
        );
      }

      this.db.sqlExec(
        'UPDATE time_activities SET is_default_bucket = 0, updated_at = ? WHERE parent_id = ? AND is_default_bucket = 1',
        [ts, parent.id]
      );
      this.db.sqlExec(
        'UPDATE time_activities SET is_default_bucket = 1, updated_at = ? WHERE id = ?',
        [ts, child.id]
      );
      this.db.sqlExec(
        'UPDATE time_activities SET default_child_id = ?, updated_at = ? WHERE id = ?',
        [child.id, ts, parent.id]
      );

      return {
        parent: this.requireActivity(parent.id),
        defaultChild: this.requireActivity(child.id),
      };
    });

    const rootId = this.findRootActivityId(result.parent.id);
    if (rootId) {
      this.writeIssueFile(rootId);
    }
    return result;
  }

  public deleteActivity(id: string): DeleteActivityResult {
    let isRoot = false;
    let affectedRootId: string | null = null;

    const result = this.db.transaction(() => {
      const target = this.requireActivity(id);
      if (target.parentId) {
        const parent = this.getActivityById(target.parentId);
        if (parent && parent.defaultChildId === target.id) {
          throw new TimeSubengineError(
            'conflict',
            '该子事项是父事项的默认计时落点，请先改绑默认子事项后再删除'
          );
        }
        affectedRootId = this.findRootActivityId(target.parentId);
      } else {
        isRoot = true;
        affectedRootId = target.id;
      }

      const deletedIds = this.collectSubtreeIds(target.id);
      const deletedSet = new Set(deletedIds);

      const activeRows = this.db.sqlQuery<ActiveSessionRow>(
        "SELECT * FROM time_active_session WHERE id = 'active'"
      );
      if (activeRows.length > 0) {
        const active = activeRows[0];
        if (
          deletedSet.has(active.requested_activity_id) ||
          deletedSet.has(active.resolved_activity_id)
        ) {
          this.db.sqlExec("DELETE FROM time_active_session WHERE id = 'active'");
        }
      }

      const placeholders = deletedIds.map(() => '?').join(',');
      this.db.sqlExec(
        `DELETE FROM time_entries WHERE activity_id IN (${placeholders})`,
        deletedIds
      );
      this.db.sqlExec('DELETE FROM time_activities WHERE id = ?', [target.id]);

      return { ok: true, deletedIds };
    });

    if (isRoot && affectedRootId) {
      this.deleteIssueFile(affectedRootId);
    } else if (affectedRootId) {
      this.writeIssueFile(affectedRootId);
    }

    return result;
  }

  // ---------- TimeTables ----------

  public listTimeTables(): { timetables: TimeTable[] } {
    const rows = this.db.sqlQuery<TimeTableRow>(
      'SELECT * FROM time_tables ORDER BY builtin DESC, created_at ASC'
    );
    return { timetables: rows.map(rowToTimeTable) };
  }

  private getTimeTableById(id: string): TimeTable | null {
    const rows = this.db.sqlQuery<TimeTableRow>(
      'SELECT * FROM time_tables WHERE id = ?',
      [id]
    );
    return rows.length > 0 ? rowToTimeTable(rows[0]) : null;
  }

  public upsertTimeTable(input: UpsertTimeTableInput): { timetable: TimeTable } {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) {
      throw new TimeSubengineError('invalid', '时间表名称不能为空');
    }
    const repeatCount =
      input.repeatCount !== undefined ? Math.floor(Number(input.repeatCount)) : 1;
    if (!Number.isFinite(repeatCount) || repeatCount < 1) {
      throw new TimeSubengineError('invalid', 'repeatCount 必须为 >= 1 的整数');
    }
    const segments = normalizeSegments(input.segments);
    const description = input.description ?? null;
    const ts = this.now();

    const id = input.id && input.id.trim().length > 0 ? input.id.trim() : genId('tt');
    const existing = this.getTimeTableById(id);

    if (existing) {
      this.db.sqlExec(
        `UPDATE time_tables
         SET name = ?, description = ?, repeat_count = ?, segments_json = ?, updated_at = ?
         WHERE id = ?`,
        [name, description, repeatCount, JSON.stringify(segments), ts, id]
      );
    } else {
      this.db.sqlExec(
        `INSERT INTO time_tables
          (id, name, description, builtin, repeat_count, segments_json, created_at, updated_at)
         VALUES (?, ?, ?, 0, ?, ?, ?, ?)`,
        [id, name, description, repeatCount, JSON.stringify(segments), ts, ts]
      );
    }

    const timetable = this.getTimeTableById(id)!;
    this.writePlanFile(timetable);
    return { timetable };
  }

  public deleteTimeTable(id: string): { ok: boolean; id: string } {
    const res = this.db.sqlExec('DELETE FROM time_tables WHERE id = ?', [id]);
    if (Number(res.changes) === 0) {
      throw new TimeSubengineError('not-found', `时间表不存在: ${id}`);
    }
    this.deletePlanFile(id);
    return { ok: true, id };
  }

  // ---------- Clock State Machine ----------

  private readActiveRow(): ActiveSessionRow | null {
    const rows = this.db.sqlQuery<ActiveSessionRow>(
      "SELECT * FROM time_active_session WHERE id = 'active'"
    );
    return rows.length > 0 ? rows[0] : null;
  }

  private computeElapsedSec(row: ActiveSessionRow, nowMs: number): number {
    const base = Math.max(0, Number(row.accumulated_sec ?? 0));
    if (row.status !== 'running') return base;
    const delta = Math.max(0, Math.floor((nowMs - Number(row.last_resumed_at)) / 1000));
    return base + delta;
  }

  private buildActiveView(row: ActiveSessionRow, nowMs: number): ActiveClockView {
    const mode: TimeClockMode = row.mode === 'plan' ? 'plan' : 'free';
    const status: TimeClockStatus = row.status === 'paused' ? 'paused' : 'running';
    const elapsedSec = this.computeElapsedSec(row, nowMs);
    const reqAct = this.getActivityById(row.requested_activity_id);
    const resAct = this.getActivityById(row.resolved_activity_id);
    const resolvedPathNames = this.getPathNames(row.resolved_activity_id);

    let timetableName: string | null = null;
    let totalSlots: number | null = null;
    let currentSegment: TimeTableSegment | null = null;
    let remainingSec: number | null = null;
    let overtimeSec: number | null = null;
    let isSegmentComplete: boolean | null = null;

    if (mode === 'plan' && row.timetable_id) {
      const tt = this.getTimeTableById(row.timetable_id);
      if (tt) {
        timetableName = tt.name;
        const expanded = expandTimeTableSegments(tt);
        totalSlots = expanded.length;
        const idx = Math.min(Math.max(0, Number(row.slot_index)), Math.max(0, expanded.length - 1));
        currentSegment = expanded[idx] ?? null;
        if (currentSegment) {
          remainingSec = Math.max(0, currentSegment.durationSec - elapsedSec);
          overtimeSec = Math.max(0, elapsedSec - currentSegment.durationSec);
          isSegmentComplete = elapsedSec >= currentSegment.durationSec;
        }
      }
    }

    return {
      mode,
      status,
      requestedActivityId: row.requested_activity_id,
      requestedActivityName: reqAct?.name ?? row.requested_activity_id,
      resolvedActivityId: row.resolved_activity_id,
      resolvedActivityName: resAct?.name ?? row.resolved_activity_id,
      resolvedPathNames,
      timetableId: row.timetable_id ?? null,
      timetableName,
      slotIndex: Number(row.slot_index ?? 0),
      totalSlots,
      currentSegment,
      startedAt: Number(row.started_at),
      segmentStartedAt: Number(row.segment_started_at),
      lastResumedAt: Number(row.last_resumed_at),
      accumulatedSec: Number(row.accumulated_sec ?? 0),
      elapsedSec,
      remainingSec,
      overtimeSec,
      isSegmentComplete,
      note: row.note ?? null,
    };
  }

  private recordEntryFromRow(
    row: ActiveSessionRow,
    nowMs: number,
    elapsedSec: number,
    currentSegment: TimeTableSegment | null
  ): TimeEntry {
    const id = genId('ent');
    const mode: TimeClockMode = row.mode === 'plan' ? 'plan' : 'free';
    const startedAt = Number(row.segment_started_at);
    const endedAt = Math.max(startedAt, nowMs);
    this.db.sqlExec(
      `INSERT INTO time_entries
        (id, activity_id, requested_activity_id, mode, timetable_id, segment_id, segment_title, started_at, ended_at, duration_sec, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        row.resolved_activity_id,
        row.requested_activity_id,
        mode,
        row.timetable_id ?? null,
        currentSegment?.id ?? null,
        currentSegment?.title ?? null,
        startedAt,
        endedAt,
        elapsedSec,
        row.note ?? null,
        nowMs,
      ]
    );
    const rows = this.db.sqlQuery<TimeEntryRow>('SELECT * FROM time_entries WHERE id = ?', [id]);
    return rowToEntry(rows[0]);
  }

  private commitAndClearActive(nowMs: number, discard: boolean): TimeEntry | null {
    const row = this.readActiveRow();
    if (!row) return null;

    let entry: TimeEntry | null = null;
    const elapsedSec = this.computeElapsedSec(row, nowMs);

    if (!discard && elapsedSec >= 1) {
      if (row.mode === 'free') {
        entry = this.recordEntryFromRow(row, nowMs, elapsedSec, null);
      } else if (row.timetable_id) {
        const tt = this.getTimeTableById(row.timetable_id);
        const expanded = tt ? expandTimeTableSegments(tt) : [];
        const currentSeg = expanded[Number(row.slot_index)] ?? null;
        if (currentSeg && currentSeg.kind === 'focus') {
          entry = this.recordEntryFromRow(row, nowMs, elapsedSec, currentSeg);
        }
      }
    }

    this.db.sqlExec("DELETE FROM time_active_session WHERE id = 'active'");
    return entry;
  }

  public clockStatus(): ClockStatusResult {
    const serverNow = this.now();
    const row = this.readActiveRow();
    return {
      active: row ? this.buildActiveView(row, serverNow) : null,
      serverNow,
    };
  }

  public clockStart(input: ClockStartInput): ClockStartResult {
    if (input.mode !== 'free' && input.mode !== 'plan') {
      throw new TimeSubengineError('invalid', "计时模式 mode 必须为 'free' 或 'plan'");
    }
    const requested = this.requireActivity(input.activityId);
    const nowMs = this.now();
    const note = input.note ?? null;

    return this.db.transaction(() => {
      const previousEntry = this.commitAndClearActive(nowMs, false);

      let timetableId: string | null = null;
      let targetActivityId = requested.id;

      if (input.mode === 'plan') {
        const desiredTtId = input.timetableId?.trim() || DEFAULT_TIMETABLE_ID;
        const tt = this.getTimeTableById(desiredTtId);
        if (!tt) {
          throw new TimeSubengineError('not-found', `时间表不存在: ${desiredTtId}`);
        }
        const expanded = expandTimeTableSegments(tt);
        if (expanded.length === 0) {
          throw new TimeSubengineError('invalid', `时间表 ${tt.id} 不包含任何时段`);
        }
        timetableId = tt.id;
        const seg0 = expanded[0];
        if (seg0.activityId && this.getActivityById(seg0.activityId)) {
          targetActivityId = seg0.activityId;
        }
      }

      const resolved = this.resolveTargetActivity(targetActivityId);

      this.db.sqlExec(
        `INSERT INTO time_active_session
          (id, mode, status, requested_activity_id, resolved_activity_id, timetable_id, slot_index, started_at, segment_started_at, last_resumed_at, accumulated_sec, note)
         VALUES ('active', ?, 'running', ?, ?, ?, 0, ?, ?, ?, 0, ?)`,
        [input.mode, requested.id, resolved.id, timetableId, nowMs, nowMs, nowMs, note]
      );

      const activeRow = this.readActiveRow()!;
      return {
        active: this.buildActiveView(activeRow, nowMs),
        previousEntry,
      };
    });
  }

  public clockPause(): { active: ActiveClockView | null } {
    const nowMs = this.now();
    const row = this.readActiveRow();
    if (!row) return { active: null };
    if (row.status === 'paused') {
      return { active: this.buildActiveView(row, nowMs) };
    }
    const elapsedSec = this.computeElapsedSec(row, nowMs);
    this.db.sqlExec(
      "UPDATE time_active_session SET status = 'paused', accumulated_sec = ? WHERE id = 'active'",
      [elapsedSec]
    );
    const updated = this.readActiveRow()!;
    return { active: this.buildActiveView(updated, nowMs) };
  }

  public clockResume(): { active: ActiveClockView | null } {
    const nowMs = this.now();
    const row = this.readActiveRow();
    if (!row) return { active: null };
    if (row.status === 'running') {
      return { active: this.buildActiveView(row, nowMs) };
    }
    this.db.sqlExec(
      "UPDATE time_active_session SET status = 'running', last_resumed_at = ? WHERE id = 'active'",
      [nowMs]
    );
    const updated = this.readActiveRow()!;
    return { active: this.buildActiveView(updated, nowMs) };
  }

  public clockNextSegment(): ClockNextSegmentResult {
    const nowMs = this.now();
    return this.db.transaction(() => {
      const row = this.readActiveRow();
      if (!row) {
        throw new TimeSubengineError('invalid', '当前没有运行中的计时会话');
      }
      if (row.mode !== 'plan' || !row.timetable_id) {
        throw new TimeSubengineError('invalid', '仅 Plan 模式支持切换至下一时段');
      }
      const tt = this.getTimeTableById(row.timetable_id);
      if (!tt) {
        this.db.sqlExec("DELETE FROM time_active_session WHERE id = 'active'");
        throw new TimeSubengineError('not-found', `时间表不存在: ${row.timetable_id}`);
      }

      const expanded = expandTimeTableSegments(tt);
      const currentIdx = Number(row.slot_index);
      const currentSeg = expanded[currentIdx] ?? null;
      const elapsedSec = this.computeElapsedSec(row, nowMs);

      let entry: TimeEntry | null = null;
      if (currentSeg && currentSeg.kind === 'focus' && elapsedSec >= 1) {
        entry = this.recordEntryFromRow(row, nowMs, elapsedSec, currentSeg);
      }

      const nextIdx = currentIdx + 1;
      if (nextIdx >= expanded.length) {
        this.db.sqlExec("DELETE FROM time_active_session WHERE id = 'active'");
        return { active: null, finished: true, entry };
      }

      const nextSeg = expanded[nextIdx];
      let nextTargetId = row.requested_activity_id;
      if (nextSeg.activityId && this.getActivityById(nextSeg.activityId)) {
        nextTargetId = nextSeg.activityId;
      }
      const resolved = this.resolveTargetActivity(nextTargetId);

      this.db.sqlExec(
        `UPDATE time_active_session
         SET slot_index = ?, resolved_activity_id = ?, segment_started_at = ?, last_resumed_at = ?, accumulated_sec = 0, status = 'running'
         WHERE id = 'active'`,
        [nextIdx, resolved.id, nowMs, nowMs]
      );

      const updated = this.readActiveRow()!;
      return {
        active: this.buildActiveView(updated, nowMs),
        finished: false,
        entry,
      };
    });
  }

  public clockStop(options?: { discard?: boolean }): ClockStopResult {
    const nowMs = this.now();
    return this.db.transaction(() => {
      const entry = this.commitAndClearActive(nowMs, Boolean(options?.discard));
      return { active: null, entry };
    });
  }

  // ---------- Entries & Stats ----------

  public listEntries(input: ListEntriesInput = {}): { entries: TimeEntry[] } {
    const limit = Math.min(1000, Math.max(1, Math.floor(input.limit ?? 100)));
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (input.activityId) {
      const ids = this.collectSubtreeIds(input.activityId);
      if (ids.length === 0) {
        return { entries: [] };
      }
      clauses.push(`activity_id IN (${ids.map(() => '?').join(',')})`);
      params.push(...ids);
    }

    if (input.sinceTs !== undefined) {
      clauses.push('started_at >= ?');
      params.push(input.sinceTs);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(limit);

    const rows = this.db.sqlQuery<TimeEntryRow>(
      `SELECT * FROM time_entries ${where} ORDER BY started_at DESC, created_at DESC LIMIT ?`,
      params
    );
    return { entries: rows.map(rowToEntry) };
  }

  public deleteEntry(id: string): { ok: boolean; id: string } {
    const res = this.db.sqlExec('DELETE FROM time_entries WHERE id = ?', [id]);
    if (Number(res.changes) === 0) {
      throw new TimeSubengineError('not-found', `计时记录不存在: ${id}`);
    }
    return { ok: true, id };
  }

  public statsSummary(input: StatsSummaryInput = {}): StatsSummaryResult {
    const dayStart = input.dayStartTs ?? localDayStartTs(this.now());
    const { tree } = this.getActivityTree(dayStart);

    const todayTotalSec = tree.reduce((acc, node) => acc + node.todaySec, 0);
    const allTimeTotalSec = tree.reduce((acc, node) => acc + node.totalSec, 0);

    const countRows = this.db.sqlQuery<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM time_entries WHERE started_at >= ?',
      [dayStart]
    );
    const todaySessionCount = countRows.length > 0 ? Number(countRows[0].cnt ?? 0) : 0;

    return {
      todayTotalSec,
      allTimeTotalSec,
      todaySessionCount,
      tree,
    };
  }
}
