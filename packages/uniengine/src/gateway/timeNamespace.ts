/**
 * UniEngine Gateway — UniTime (`time.*`) RPC namespace mount.
 *
 * Mounted methods (ns = 'time'):
 * - activities.tree / activities.create / activities.update / activities.delete / activities.setDefaultChild
 * - timetables.list / timetables.upsert / timetables.delete
 * - clock.status / clock.start / clock.pause / clock.resume / clock.nextSegment / clock.stop
 * - entries.list / entries.delete
 * - stats.summary
 * - files.sync
 */
import {
  TimeSubengineError,
  type TimeClockMode,
  type TimeSubengine,
  type TimeTableSegment,
} from '../time/index.js';
import { GatewayError, type UniGateway } from './index.js';

function reqStr(p: Record<string, unknown>, key: string): string {
  const v = p[key];
  if (typeof v !== 'string' || v.trim().length === 0) {
    throw GatewayError.invalidParams(`参数 \`${key}\` 必须为非空字符串`);
  }
  return v.trim();
}

function optStrOrNull(p: Record<string, unknown>, key: string): string | null | undefined {
  if (!(key in p) || p[key] === undefined) return undefined;
  const v = p[key];
  if (v === null) return null;
  if (typeof v !== 'string') {
    throw GatewayError.invalidParams(`参数 \`${key}\` 必须为字符串或 null`);
  }
  return v;
}

function optStr(p: Record<string, unknown>, key: string): string | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') {
    throw GatewayError.invalidParams(`参数 \`${key}\` 必须为字符串`);
  }
  return v.trim() || undefined;
}

function optNum(p: Record<string, unknown>, key: string): number | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw GatewayError.invalidParams(`参数 \`${key}\` 必须为有限数字`);
  }
  return v;
}

function optBool(p: Record<string, unknown>, key: string): boolean | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'boolean') {
    throw GatewayError.invalidParams(`参数 \`${key}\` 必须为布尔值`);
  }
  return v;
}

function mapTimeError(err: unknown): GatewayError {
  if (err instanceof GatewayError) return err;
  if (err instanceof TimeSubengineError) {
    if (err.kind === 'not-found') return GatewayError.notFound(err.message);
    if (err.kind === 'conflict') return GatewayError.conflict(err.message);
    return GatewayError.invalidParams(err.message);
  }
  const msg = err instanceof Error ? err.message : String(err);
  return GatewayError.internal(msg);
}

export function mountTimeNamespace(gateway: UniGateway): void {
  const requireTime = (): TimeSubengine => {
    const svc = gateway.services.time;
    if (!svc) {
      throw GatewayError.internal('UniTime 子引擎尚未在此网关初始化');
    }
    return svc;
  };

  gateway.registerNamespace('time', {
    'activities.tree': async (p) => {
      try {
        return requireTime().getActivityTree(optNum(p, 'dayStartTs'));
      } catch (e) {
        throw mapTimeError(e);
      }
    },

    'activities.create': async (p) => {
      const name = reqStr(p, 'name');
      const parentId = optStrOrNull(p, 'parentId');
      const description = optStrOrNull(p, 'description');
      const color = optStrOrNull(p, 'color');
      const linkedIssueId = optStrOrNull(p, 'linkedIssueId');
      try {
        return requireTime().createActivity({
          name,
          parentId,
          description,
          color,
          linkedIssueId,
        });
      } catch (e) {
        throw mapTimeError(e);
      }
    },

    'activities.update': async (p) => {
      const id = reqStr(p, 'id');
      const name = p.name !== undefined ? reqStr(p, 'name') : undefined;
      const description = optStrOrNull(p, 'description');
      const color = optStrOrNull(p, 'color');
      const linkedIssueId = optStrOrNull(p, 'linkedIssueId');
      const archived = optBool(p, 'archived');
      try {
        return requireTime().updateActivity({
          id,
          name,
          description,
          color,
          linkedIssueId,
          archived,
        });
      } catch (e) {
        throw mapTimeError(e);
      }
    },

    'activities.delete': async (p) => {
      const id = reqStr(p, 'id');
      try {
        return requireTime().deleteActivity(id);
      } catch (e) {
        throw mapTimeError(e);
      }
    },

    'activities.setDefaultChild': async (p) => {
      const parentId = reqStr(p, 'parentId');
      const childId = reqStr(p, 'childId');
      try {
        return requireTime().setDefaultChild(parentId, childId);
      } catch (e) {
        throw mapTimeError(e);
      }
    },

    'timetables.list': async () => {
      try {
        return requireTime().listTimeTables();
      } catch (e) {
        throw mapTimeError(e);
      }
    },

    'timetables.upsert': async (p) => {
      const id = optStr(p, 'id');
      const name = reqStr(p, 'name');
      const description = optStrOrNull(p, 'description');
      const repeatCount = optNum(p, 'repeatCount');
      const segments = p.segments;
      if (!Array.isArray(segments)) {
        throw GatewayError.invalidParams('参数 `segments` 必须为数组');
      }
      try {
        return requireTime().upsertTimeTable({
          id,
          name,
          description,
          repeatCount,
          segments: segments as TimeTableSegment[],
        });
      } catch (e) {
        throw mapTimeError(e);
      }
    },

    'timetables.delete': async (p) => {
      const id = reqStr(p, 'id');
      try {
        return requireTime().deleteTimeTable(id);
      } catch (e) {
        throw mapTimeError(e);
      }
    },

    'clock.status': async () => {
      try {
        return requireTime().clockStatus();
      } catch (e) {
        throw mapTimeError(e);
      }
    },

    'clock.start': async (p) => {
      const rawMode = reqStr(p, 'mode');
      if (rawMode !== 'free' && rawMode !== 'plan') {
        throw GatewayError.invalidParams("参数 `mode` 必须为 'free' 或 'plan'");
      }
      const mode: TimeClockMode = rawMode;
      const activityId = reqStr(p, 'activityId');
      const timetableId = optStr(p, 'timetableId');
      const note = optStr(p, 'note');
      try {
        return requireTime().clockStart({ mode, activityId, timetableId, note });
      } catch (e) {
        throw mapTimeError(e);
      }
    },

    'clock.pause': async () => {
      try {
        return requireTime().clockPause();
      } catch (e) {
        throw mapTimeError(e);
      }
    },

    'clock.resume': async () => {
      try {
        return requireTime().clockResume();
      } catch (e) {
        throw mapTimeError(e);
      }
    },

    'clock.nextSegment': async () => {
      try {
        return requireTime().clockNextSegment();
      } catch (e) {
        throw mapTimeError(e);
      }
    },

    'clock.stop': async (p) => {
      const discard = optBool(p, 'discard');
      try {
        return requireTime().clockStop({ discard });
      } catch (e) {
        throw mapTimeError(e);
      }
    },

    'entries.list': async (p) => {
      const activityId = optStr(p, 'activityId');
      const limit = optNum(p, 'limit');
      const sinceTs = optNum(p, 'sinceTs');
      try {
        return requireTime().listEntries({ activityId, limit, sinceTs });
      } catch (e) {
        throw mapTimeError(e);
      }
    },

    'entries.delete': async (p) => {
      const id = reqStr(p, 'id');
      try {
        return requireTime().deleteEntry(id);
      } catch (e) {
        throw mapTimeError(e);
      }
    },

    'stats.summary': async (p) => {
      const dayStartTs = optNum(p, 'dayStartTs');
      try {
        return requireTime().statsSummary({ dayStartTs });
      } catch (e) {
        throw mapTimeError(e);
      }
    },

    'files.sync': async () => {
      try {
        return requireTime().syncFiles();
      } catch (e) {
        throw mapTimeError(e);
      }
    },
  });
}
