/**
 * UniTime — Domain types for hierarchical activity tracking, TimeTables, and dual-mode clock.
 */

export const UNITIME_ISSUES_DIR = 'UniTime/issues';
export const UNITIME_PLANS_DIR = 'UniTime/plans';

export type TimeClockMode = 'free' | 'plan';
export type TimeClockStatus = 'running' | 'paused';
export type TimeSegmentKind = 'focus' | 'break';

export interface UniTimeIssueNodeSnapshot {
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  defaultChildId: string | null;
  isDefaultBucket: boolean;
  linkedIssueId: string | null;
  sortOrder: number;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
  children: UniTimeIssueNodeSnapshot[];
}

export interface UniTimeIssueFileV1 {
  kind: 'unitime.issue';
  schemaVersion: 1;
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  defaultChildId: string | null;
  linkedIssueId: string | null;
  sortOrder: number;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
  children: UniTimeIssueNodeSnapshot[];
}

export interface UniTimePlanFileV1 {
  kind: 'unitime.plan';
  schemaVersion: 1;
  id: string;
  name: string;
  description: string | null;
  builtin: boolean;
  repeatCount: number;
  segments: TimeTableSegment[];
  createdAt: number;
  updatedAt: number;
}

export interface SyncTimeFilesResult {
  issuesWritten: string[];
  plansWritten: string[];
}

export interface TimeActivity {
  id: string;
  parentId: string | null;
  name: string;
  description: string | null;
  color: string | null;
  defaultChildId: string | null;
  isDefaultBucket: boolean;
  linkedIssueId: string | null;
  sortOrder: number;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ActivityTreeNode extends TimeActivity {
  ownTotalSec: number;
  ownTodaySec: number;
  ownSessionCount: number;
  totalSec: number;
  todaySec: number;
  sessionCount: number;
  filePath?: string;
  children: ActivityTreeNode[];
}

export interface TimeTableSegment {
  id: string;
  title: string;
  kind: TimeSegmentKind;
  durationSec: number;
  activityId?: string | null;
  autoAdvance?: boolean;
  scheduledStart?: string | null;
}

export interface TimeTable {
  id: string;
  name: string;
  description: string | null;
  builtin: boolean;
  repeatCount: number;
  segments: TimeTableSegment[];
  filePath?: string;
  createdAt: number;
  updatedAt: number;
}

export interface TimeEntry {
  id: string;
  activityId: string;
  requestedActivityId: string | null;
  mode: TimeClockMode;
  timetableId: string | null;
  segmentId: string | null;
  segmentTitle: string | null;
  startedAt: number;
  endedAt: number;
  durationSec: number;
  note: string | null;
  createdAt: number;
}

export interface ActiveClockView {
  mode: TimeClockMode;
  status: TimeClockStatus;
  requestedActivityId: string;
  requestedActivityName: string;
  resolvedActivityId: string;
  resolvedActivityName: string;
  resolvedPathNames: string[];
  timetableId: string | null;
  timetableName: string | null;
  slotIndex: number;
  totalSlots: number | null;
  currentSegment: TimeTableSegment | null;
  startedAt: number;
  segmentStartedAt: number;
  lastResumedAt: number;
  accumulatedSec: number;
  elapsedSec: number;
  remainingSec: number | null;
  overtimeSec: number | null;
  isSegmentComplete: boolean | null;
  note: string | null;
}

export interface CreateActivityInput {
  name: string;
  parentId?: string | null;
  description?: string | null;
  color?: string | null;
  linkedIssueId?: string | null;
}

export interface CreateActivityResult {
  activity: TimeActivity;
  createdDefaultBucket?: TimeActivity | null;
}

export interface UpdateActivityInput {
  id: string;
  name?: string;
  description?: string | null;
  color?: string | null;
  linkedIssueId?: string | null;
  archived?: boolean;
}

export interface DeleteActivityResult {
  ok: boolean;
  deletedIds: string[];
}

export interface SetDefaultChildResult {
  parent: TimeActivity;
  defaultChild: TimeActivity;
}

export interface ActivityTreeResult {
  tree: ActivityTreeNode[];
  flat: TimeActivity[];
}

export interface UpsertTimeTableInput {
  id?: string;
  name: string;
  description?: string | null;
  repeatCount?: number;
  segments: TimeTableSegment[];
}

export interface ClockStartInput {
  mode: TimeClockMode;
  activityId: string;
  timetableId?: string;
  note?: string;
}

export interface ClockStatusResult {
  active: ActiveClockView | null;
  serverNow: number;
}

export interface ClockStartResult {
  active: ActiveClockView;
  previousEntry?: TimeEntry | null;
}

export interface ClockNextSegmentResult {
  active: ActiveClockView | null;
  finished: boolean;
  entry?: TimeEntry | null;
}

export interface ClockStopResult {
  active: null;
  entry?: TimeEntry | null;
}

export interface ListEntriesInput {
  activityId?: string;
  limit?: number;
  sinceTs?: number;
}

export interface StatsSummaryInput {
  dayStartTs?: number;
}

export interface StatsSummaryResult {
  todayTotalSec: number;
  allTimeTotalSec: number;
  todaySessionCount: number;
  tree: ActivityTreeNode[];
}

export type TimeErrorKind = 'not-found' | 'invalid' | 'conflict';

export class TimeSubengineError extends Error {
  public readonly kind: TimeErrorKind;

  constructor(kind: TimeErrorKind, message: string) {
    super(message);
    this.name = 'TimeSubengineError';
    this.kind = kind;
  }
}
