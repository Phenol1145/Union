/**
 * 侧边栏顶部行为甘特图（参考 DSH Trajectory timing overview）纯函数布局工具。
 *
 * - createSidebarGantt() 工厂零外部引用，chatSidebarHtml 通过 toString() 注入 Webview；
 *   node --test 单测直接导入命名导出。
 * - 数据源优先级：遥测 ganttSpans（与当前 Slot 匹配的会话）> 由 Epoch 消息时间戳推导。
 * - 进行中（无 endMs）的跨度只输出起点标记，绝不臆造已耗时长。
 */

export type GanttTrackId = 'reasoning' | 'tool' | 'context';
export type GanttLayoutMode = 'time' | 'steps';

export interface SidebarGanttSpan {
  track: GanttTrackId;
  label: string;
  startMs: number;
  endMs?: number;
  tokens?: number;
  msgId?: string;
  derived?: boolean;
}

export interface SidebarGanttTurn {
  ts: number;
  label: string;
  msgId?: string;
}

export interface SidebarGanttModel {
  spans: SidebarGanttSpan[];
  inflight: SidebarGanttSpan[];
  turns: SidebarGanttTurn[];
  source: 'telemetry' | 'messages' | 'none';
}

export function createSidebarGantt() {
  /** 消息锚点 id：优先消息自带 id，缺失时用序号（与侧边栏渲染 data-msg-id 规则一致） */
  function messageAnchor(m: Record<string, unknown> | null | undefined, index: number): string {
    return m && m.id ? String(m.id) : 'idx-' + index;
  }

  const TRACKS: Array<{ id: GanttTrackId; label: string }> = [
    { id: 'reasoning', label: '推理' },
    { id: 'tool', label: '工具' },
    { id: 'context', label: '上下文' },
  ];

  function normalizeTrack(track: unknown): GanttTrackId {
    const t = String(track || '').toLowerCase();
    if (t === 'reasoning' || t === 'thinking' || t === 'assistant' || t === 'llm' || t === 'responding') return 'reasoning';
    if (t.indexOf('tool') === 0 || t === 'skill' || t === 'tool_call') return 'tool';
    return 'context';
  }

  /** 去除 emoji / 控制字符并压缩空白（遥测标签可能含 emoji） */
  function cleanLabel(label: unknown, max?: number): string {
    const limit = max || 64;
    const s = String(label == null ? '' : label)
      .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')
      .replace(/[\u0000-\u001f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return s.length > limit ? s.slice(0, limit - 1) + '…' : s;
  }

  function spanTokens(span: Record<string, unknown>): number | undefined {
    const num = (v: unknown) => (typeof v === 'number' && isFinite(v) ? v : undefined);
    const direct = num(span.tokens);
    if (direct !== undefined) return direct;
    const details = (span.details && typeof span.details === 'object' ? span.details : {}) as Record<string, unknown>;
    const dt = num(details.tokens) ?? num(details.totalTokens);
    if (dt !== undefined) return dt;
    const usage = (details.usage || span.usage) as Record<string, unknown> | undefined;
    if (usage && typeof usage === 'object') {
      const total = num(usage.total) ?? num(usage.totalTokens);
      if (total !== undefined) return total;
      const i = num(usage.input) ?? 0;
      const o = num(usage.output) ?? 0;
      if (i + o > 0) return i + o;
    }
    return undefined;
  }

  function formatDuration(ms: number): string {
    if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return '';
    if (ms < 1000) return Math.round(ms) + 'ms';
    if (ms < 60000) return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + 's';
    const m = Math.floor(ms / 60000);
    const s = Math.round((ms % 60000) / 1000);
    return m + 'm' + (s > 0 ? ' ' + s + 's' : '');
  }

  function turnsFromMessages(messages: Array<Record<string, unknown>>): SidebarGanttTurn[] {
    const turns: SidebarGanttTurn[] = [];
    (messages || []).forEach((m, i) => {
      const ts = Number(m && m.timestamp);
      if (m && m.role === 'user' && isFinite(ts) && ts > 0) {
        turns.push({ ts, label: '第 ' + (turns.length + 1) + ' 轮', msgId: messageAnchor(m, i) });
      }
    });
    return turns;
  }

  /**
   * 由 Epoch 消息推导跨度：消息时间戳视为该步骤完成时刻，起点为上一条消息时刻（实测间隔，非臆造）。
   * running=true 时在最后一条消息时刻输出进行中起点标记。
   */
  function deriveFromMessages(messages: Array<Record<string, unknown>>, running?: boolean): SidebarGanttModel {
    const spans: SidebarGanttSpan[] = [];
    let prevTs: number | undefined;
    let lastTs: number | undefined;
    (messages || []).forEach((m, i) => {
      if (!m) return;
      const ts = Number(m.timestamp);
      if (!isFinite(ts) || ts <= 0) return;
      const role = String(m.role || 'system');
      const msgId = messageAnchor(m, i);
      const content = cleanLabel(m.content, 48);
      if (role !== 'user') {
        let track: GanttTrackId;
        let label: string;
        if (role === 'thinking') { track = 'reasoning'; label = '思考' + (m.step ? ' · ' + cleanLabel(m.step, 24) : ''); }
        else if (role === 'tool') { track = 'tool'; label = m.step ? cleanLabel(m.step, 32) : (content || '工具'); }
        else if (role === 'assistant') { track = 'reasoning'; label = '回复' + (content ? ' · ' + content : ''); }
        else { track = 'context'; label = (role === 'steer' ? '插队' : role === 'exit' ? '监督信号' : '上下文') + (content ? ' · ' + content : ''); }
        const isPoint = track === 'context' || prevTs === undefined;
        spans.push({
          track,
          label: cleanLabel(label),
          startMs: isPoint ? ts : Math.min(prevTs as number, ts),
          endMs: ts,
          msgId,
          derived: true,
        });
      }
      prevTs = ts;
      lastTs = ts;
    });
    const inflight: SidebarGanttSpan[] = [];
    if (running && lastTs !== undefined) {
      inflight.push({ track: 'reasoning', label: '运行中', startMs: lastTs, derived: true });
    }
    return {
      spans,
      inflight,
      turns: turnsFromMessages(messages),
      source: spans.length || inflight.length ? 'messages' : 'none',
    };
  }

  /** 遥测跨度 -> 模型；尝试把跨度映射到时间窗内同类消息以支持点击跳转 */
  function fromTelemetry(rawSpans: Array<Record<string, unknown>>, messages: Array<Record<string, unknown>>): SidebarGanttModel {
    const spans: SidebarGanttSpan[] = [];
    const inflight: SidebarGanttSpan[] = [];
    const msgs = (messages || [])
      .map((m, i) => ({ m, anchor: messageAnchor(m, i) }))
      .filter(x => x.m && isFinite(Number(x.m.timestamp)));
    (rawSpans || []).forEach(raw => {
      if (!raw) return;
      const startMs = Number(raw.startMs);
      if (!isFinite(startMs) || startMs <= 0) return;
      const track = normalizeTrack(raw.track);
      const endRaw = raw.endMs;
      const hasEnd = typeof endRaw === 'number' && isFinite(endRaw) && endRaw >= startMs;
      const span: SidebarGanttSpan = {
        track,
        label: cleanLabel(raw.label) || TRACKS.filter(t => t.id === track)[0].label,
        startMs,
        tokens: spanTokens(raw),
      };
      const roleWanted = track === 'tool' ? ['tool'] : track === 'reasoning' ? ['thinking', 'assistant'] : ['system', 'steer'];
      const endForMatch = hasEnd ? (endRaw as number) : startMs;
      const hit = msgs.filter(x => roleWanted.indexOf(String(x.m.role)) >= 0)
        .map(x => ({ x, d: Math.abs(Number(x.m.timestamp) - endForMatch) }))
        .filter(h => Number(h.x.m.timestamp) >= startMs - 500 && Number(h.x.m.timestamp) <= endForMatch + 1500)
        .sort((a, b) => a.d - b.d)[0];
      if (hit) span.msgId = hit.x.anchor;
      if (hasEnd) {
        span.endMs = endRaw as number;
        spans.push(span);
      } else {
        inflight.push(span);
      }
    });
    spans.sort((a, b) => a.startMs - b.startMs);
    return {
      spans,
      inflight,
      turns: turnsFromMessages(messages),
      source: spans.length || inflight.length ? 'telemetry' : 'none',
    };
  }

  /** 选择与当前 Slot 对应的遥测会话（agentId 等于/包含 slotId，或显示名一致） */
  function matchTelemetrySession<T extends Record<string, unknown>>(sessions: T[], slot: { slotId?: string; name?: string } | null): T | null {
    if (!slot || !Array.isArray(sessions)) return null;
    const sid = String(slot.slotId || '');
    const name = String(slot.name || '');
    const withSpans = sessions.filter(s => s && Array.isArray(s.ganttSpans) && (s.ganttSpans as unknown[]).length > 0);
    return (
      withSpans.filter(s => sid && s.agentId === sid)[0] ||
      withSpans.filter(s => sid && String(s.agentId || '').indexOf(sid) >= 0)[0] ||
      withSpans.filter(s => name && s.displayName === name)[0] ||
      null
    );
  }

  /** 构建模型：遥测优先，缺失时回退消息推导 */
  function buildModel(input: {
    sessions?: Array<Record<string, unknown>>;
    slot?: { slotId?: string; name?: string; status?: string } | null;
    messages?: Array<Record<string, unknown>>;
  }): SidebarGanttModel {
    const slot = input.slot || null;
    const messages = input.messages || [];
    const running = Boolean(slot && (slot.status === 'RUNNING' || slot.status === 'STOPPING' || slot.status === 'TRANSITIONING'));
    const session = matchTelemetrySession(input.sessions || [], slot);
    if (session) {
      const model = fromTelemetry(session.ganttSpans as Array<Record<string, unknown>>, messages);
      if (running && model.inflight.length === 0) {
        const lastEnd = model.spans.reduce((acc, s) => Math.max(acc, s.endMs || s.startMs), 0);
        const lastMsg = messages.reduce((acc, m) => Math.max(acc, Number(m && m.timestamp) || 0), 0);
        const at = Math.max(lastEnd, lastMsg);
        if (at > 0) model.inflight.push({ track: 'reasoning', label: '运行中', startMs: at });
      }
      if (model.source !== 'none') return model;
    }
    return deriveFromMessages(messages, running);
  }

  /** 几何布局：返回 SVG 所需的条形、起点标记、轮次分界线坐标（支持 time 按时间长度 / steps 按执行步数） */
  function layoutGantt(
    model: SidebarGanttModel,
    options?: {
      width?: number;
      labelWidth?: number;
      rowHeight?: number;
      rowGap?: number;
      padTop?: number;
      mode?: GanttLayoutMode;
    }
  ) {
    const mode: GanttLayoutMode = options && options.mode === 'steps' ? 'steps' : 'time';
    const width = Math.max(120, Math.floor((options && options.width) || 280));
    const labelWidth = (options && options.labelWidth) != null ? (options as { labelWidth: number }).labelWidth : 40;
    const rowHeight = (options && options.rowHeight) || 12;
    const rowGap = (options && options.rowGap) || 4;
    const padTop = (options && options.padTop) != null ? (options as { padTop: number }).padTop : 4;
    const padRight = 6;
    const spans = (model && model.spans) || [];
    const inflight = (model && model.inflight) || [];
    const turns = (model && model.turns) || [];

    let t0 = Infinity;
    let t1 = -Infinity;
    spans.forEach(s => { t0 = Math.min(t0, s.startMs); t1 = Math.max(t1, s.endMs != null ? s.endMs : s.startMs); });
    inflight.forEach(s => { t0 = Math.min(t0, s.startMs); t1 = Math.max(t1, s.startMs); });
    turns.forEach(t => { if (isFinite(t0)) { t0 = Math.min(t0, t.ts); t1 = Math.max(t1, t.ts); } });
    if (!isFinite(t0)) { t0 = 0; t1 = 1; }
    if (t1 <= t0) t1 = t0 + 1;
    const plotX = labelWidth;
    const plotW = Math.max(10, width - labelWidth - padRight);
    const scale = plotW / (t1 - t0);
    const linearXOf = (ts: number) => plotX + (ts - t0) * scale;

    const tracks = TRACKS.map((t, i) => ({ id: t.id, label: t.label, y: padTop + i * (rowHeight + rowGap), h: rowHeight }));
    const yOf = (id: GanttTrackId) => (tracks.filter(t => t.id === id)[0] || tracks[2]).y;

    let bars;
    let markers;
    let turnLines;
    let gapDividers: Array<{ x: number; gapMs: number }> = [];

    if (mode === 'steps') {
      const totalSlots = Math.max(1, spans.length + (inflight.length > 0 ? 1 : 0));
      const gap = totalSlots > 1 ? Math.min(2, plotW / (totalSlots * 6)) : 0;
      const stepW = Math.max(2, (plotW - gap * Math.max(0, totalSlots - 1)) / totalSlots);
      bars = spans.map((s, i) => {
        const end = s.endMs != null ? s.endMs : s.startMs;
        const x = plotX + i * (stepW + gap);
        return {
          index: i,
          stepNumber: i + 1,
          track: s.track,
          x: Math.min(x, plotX + plotW - 2),
          y: yOf(s.track),
          w: Math.min(stepW, plotX + plotW - Math.min(x, plotX + plotW - 2)),
          h: rowHeight,
          label: s.label,
          durationMs: Math.max(0, end - s.startMs),
          tokens: s.tokens,
          msgId: s.msgId,
          derived: Boolean(s.derived),
        };
      });
      const markerX = Math.min(plotX + plotW - 2, plotX + spans.length * (stepW + gap) + Math.min(4, stepW / 2));
      markers = inflight.map((s, i) => ({
        index: i,
        stepNumber: spans.length + 1,
        track: s.track,
        x: markerX,
        y: yOf(s.track),
        h: rowHeight,
        label: s.label,
        startMs: s.startMs,
        msgId: s.msgId,
      }));
      turnLines = turns.map(t => {
        let idx = spans.findIndex(s => s.startMs >= t.ts);
        if (idx < 0) idx = spans.length;
        const x = idx === 0 ? plotX : Math.min(plotX + plotW, plotX + idx * (stepW + gap) - gap / 2);
        return { x, label: t.label, msgId: t.msgId };
      });
    } else {
      // 分段活跃时间压缩时间轴：合并重叠活跃区间，将超长空闲间隔压缩为紧凑分隔宽度
      const rawIntervals: Array<{ start: number; end: number }> = [];
      spans.forEach(s => {
        const end = s.endMs != null ? Math.max(s.startMs, s.endMs) : s.startMs;
        rawIntervals.push({ start: s.startMs, end });
      });
      inflight.forEach(s => {
        rawIntervals.push({ start: s.startMs, end: s.startMs });
      });
      rawIntervals.sort((a, b) => a.start - b.start || a.end - b.end);

      const merged: Array<{ start: number; end: number }> = [];
      rawIntervals.forEach(iv => {
        const last = merged[merged.length - 1];
        if (last && iv.start <= last.end) {
          if (iv.end > last.end) last.end = iv.end;
        } else {
          merged.push({ start: iv.start, end: iv.end });
        }
      });

      let xOf = linearXOf;
      if (merged.length > 0) {
        const totalActiveMs = merged.reduce((acc, seg) => acc + Math.max(0, seg.end - seg.start), 0);
        const gapCapMs = Math.max(1500, totalActiveMs * 0.08);

        // 构造由活跃段与间隔段交替组成的分段映射表
        const pieces: Array<{ tStart: number; tEnd: number; compressed: boolean; xStart: number; xEnd: number }> = [];
        let compressedCount = 0;
        let uncompressedMs = 0;
        for (let i = 0; i < merged.length; i++) {
          const seg = merged[i];
          if (i > 0) {
            const prevEnd = merged[i - 1].end;
            const gapMs = seg.start - prevEnd;
            if (gapMs > gapCapMs) {
              compressedCount += 1;
              pieces.push({ tStart: prevEnd, tEnd: seg.start, compressed: true, xStart: 0, xEnd: 0 });
            } else if (gapMs > 0) {
              uncompressedMs += gapMs;
              pieces.push({ tStart: prevEnd, tEnd: seg.start, compressed: false, xStart: 0, xEnd: 0 });
            }
          }
          const dur = Math.max(0, seg.end - seg.start);
          uncompressedMs += dur;
          pieces.push({ tStart: seg.start, tEnd: seg.end, compressed: false, xStart: 0, xEnd: 0 });
        }

        if (uncompressedMs > 0 || compressedCount > 0) {
          const compressedGapPx = compressedCount > 0
            ? Math.min(8, Math.max(4, (plotW * 0.25) / compressedCount))
            : 0;
          const activePlotW = Math.max(10, plotW - compressedCount * compressedGapPx);
          const activeScale = uncompressedMs > 0 ? activePlotW / uncompressedMs : 0;

          let cursorX = plotX;
          pieces.forEach(p => {
            p.xStart = cursorX;
            if (p.compressed) {
              cursorX += compressedGapPx;
              p.xEnd = cursorX;
              gapDividers.push({ x: (p.xStart + p.xEnd) / 2, gapMs: p.tEnd - p.tStart });
            } else {
              const dt = Math.max(0, p.tEnd - p.tStart);
              cursorX += dt * activeScale;
              p.xEnd = cursorX;
            }
          });

          const firstT = merged[0].start;
          const lastT = merged[merged.length - 1].end;
          const lastX = pieces.length > 0 ? pieces[pieces.length - 1].xEnd : plotX;

          xOf = (ts: number) => {
            if (ts <= firstT) return plotX;
            if (ts >= lastT) return lastX;
            for (let i = 0; i < pieces.length; i++) {
              const p = pieces[i];
              if (ts >= p.tStart && ts <= p.tEnd) {
                const dt = p.tEnd - p.tStart;
                if (dt <= 0) return p.xStart;
                return p.xStart + ((ts - p.tStart) / dt) * (p.xEnd - p.xStart);
              }
            }
            return lastX;
          };
        }
      }

      bars = spans.map((s, i) => {
        const x = xOf(s.startMs);
        const end = s.endMs != null ? s.endMs : s.startMs;
        const durationMs = Math.max(0, end - s.startMs);
        const rawW = Math.max(0, xOf(end) - x);
        const minW = durationMs > 0 ? 10 : 3;
        const clampedX = Math.min(x, plotX + plotW - 2);
        const w = Math.min(Math.max(minW, rawW), Math.max(2, plotX + plotW - clampedX));
        return {
          index: i,
          stepNumber: i + 1,
          track: s.track,
          x: clampedX,
          y: yOf(s.track),
          w,
          h: rowHeight,
          label: s.label,
          durationMs,
          tokens: s.tokens,
          msgId: s.msgId,
          derived: Boolean(s.derived),
        };
      });
      markers = inflight.map((s, i) => ({
        index: i,
        stepNumber: spans.length + 1,
        track: s.track,
        x: xOf(s.startMs),
        y: yOf(s.track),
        h: rowHeight,
        label: s.label,
        startMs: s.startMs,
        msgId: s.msgId,
      }));
      turnLines = turns.map(t => ({ x: xOf(t.ts), label: t.label, msgId: t.msgId }));
    }

    const height = padTop + TRACKS.length * (rowHeight + rowGap) - rowGap + padTop;
    const totalMs = spans.reduce((acc, s) => acc + Math.max(0, (s.endMs != null ? s.endMs : s.startMs) - s.startMs), 0);
    return { mode, width, height, plotX, plotW, t0, t1, tracks, bars, markers, turnLines, gapDividers, totalMs, spanMs: t1 - t0 };
  }

  return {
    TRACKS,
    messageAnchor,
    normalizeTrack,
    cleanLabel,
    spanTokens,
    formatDuration,
    deriveFromMessages,
    fromTelemetry,
    matchTelemetrySession,
    buildModel,
    layoutGantt,
  };
}

const sidebarGantt = createSidebarGantt();
export const GANTT_TRACKS = sidebarGantt.TRACKS;
export const normalizeTrack = sidebarGantt.normalizeTrack;
export const cleanLabel = sidebarGantt.cleanLabel;
export const spanTokens = sidebarGantt.spanTokens;
export const formatDuration = sidebarGantt.formatDuration;
export const deriveFromMessages = sidebarGantt.deriveFromMessages;
export const fromTelemetry = sidebarGantt.fromTelemetry;
export const matchTelemetrySession = sidebarGantt.matchTelemetrySession;
export const buildGanttModel = sidebarGantt.buildModel;
export const layoutGantt = sidebarGantt.layoutGantt;
