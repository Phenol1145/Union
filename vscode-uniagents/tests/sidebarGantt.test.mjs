import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  GANTT_TRACKS,
  normalizeTrack,
  cleanLabel,
  spanTokens,
  formatDuration,
  deriveFromMessages,
  fromTelemetry,
  matchTelemetrySession,
  buildGanttModel,
  layoutGantt,
} from '../src/sidebarGantt.ts';

const T0 = 1_700_000_000_000;

const MESSAGES = [
  { id: 'u1', role: 'user', content: 'hello', timestamp: T0 },
  { id: 't1', role: 'thinking', content: 'plan', timestamp: T0 + 1000 },
  { id: 'k1', role: 'tool', step: 'vault_read', content: 'read file', timestamp: T0 + 3000 },
  { id: 'a1', role: 'assistant', content: 'done', timestamp: T0 + 4000 },
  { id: 'u2', role: 'user', content: 'again', timestamp: T0 + 10000 },
];

describe('sidebarGantt helpers', () => {
  it('normalizes tracks into reasoning / tool / context', () => {
    assert.deepEqual(GANTT_TRACKS.map(t => t.id), ['reasoning', 'tool', 'context']);
    assert.equal(normalizeTrack('reasoning'), 'reasoning');
    assert.equal(normalizeTrack('tool'), 'tool');
    assert.equal(normalizeTrack('injection'), 'context');
    assert.equal(normalizeTrack(undefined), 'context');
  });

  it('strips pictographic symbols from labels and truncates', () => {
    const wrench = String.fromCodePoint(0x1f527);
    assert.equal(cleanLabel(wrench + ' vault_read'), 'vault_read');
    assert.equal(cleanLabel('a'.repeat(100), 10).length, 10);
  });

  it('reads tokens from span fields or usage details', () => {
    assert.equal(spanTokens({ tokens: 12 }), 12);
    assert.equal(spanTokens({ details: { usage: { input: 3, output: 4 } } }), 7);
    assert.equal(spanTokens({ details: {} }), undefined);
  });

  it('formats durations compactly', () => {
    assert.equal(formatDuration(250), '250ms');
    assert.equal(formatDuration(1500), '1.5s');
    assert.equal(formatDuration(42000), '42s');
    assert.equal(formatDuration(125000), '2m 5s');
  });
});

describe('sidebarGantt models', () => {
  it('derives spans from message timestamps with turn boundaries', () => {
    const model = deriveFromMessages(MESSAGES, false);
    assert.equal(model.source, 'messages');
    assert.deepEqual(model.turns.map(t => t.ts), [T0, T0 + 10000]);
    assert.deepEqual(model.spans.map(s => [s.track, s.startMs - T0, s.endMs - T0, s.msgId]), [
      ['reasoning', 0, 1000, 't1'],
      ['tool', 1000, 3000, 'k1'],
      ['reasoning', 3000, 4000, 'a1'],
    ]);
    assert.equal(model.inflight.length, 0);
  });

  it('emits only a start marker for in-flight work (no invented elapsed time)', () => {
    const model = deriveFromMessages(MESSAGES, true);
    assert.equal(model.inflight.length, 1);
    assert.equal(model.inflight[0].startMs, T0 + 10000);
    assert.equal(model.inflight[0].endMs, undefined);
  });

  it('falls back to index anchors when messages lack ids', () => {
    const model = deriveFromMessages([
      { role: 'user', timestamp: T0 },
      { role: 'tool', step: 'x', timestamp: T0 + 5 },
    ], false);
    assert.equal(model.spans[0].msgId, 'idx-1');
  });

  it('maps telemetry spans to nearby messages and keeps open spans in-flight', () => {
    const model = fromTelemetry([
      { track: 'reasoning', label: 'turn 1', startMs: T0 + 100, endMs: T0 + 1000, details: { usage: { input: 10, output: 5 } } },
      { track: 'tool', label: 'vault_read', startMs: T0 + 1200, endMs: T0 + 2900 },
      { track: 'tool', label: 'running tool', startMs: T0 + 5000 },
    ], MESSAGES);
    assert.equal(model.source, 'telemetry');
    assert.equal(model.spans.length, 2);
    assert.equal(model.spans[0].msgId, 't1');
    assert.equal(model.spans[0].tokens, 15);
    assert.equal(model.spans[1].msgId, 'k1');
    assert.equal(model.inflight.length, 1);
    assert.equal(model.inflight[0].label, 'running tool');
  });

  it('matches telemetry sessions to slots and prefers telemetry over messages', () => {
    const sessions = [
      { agentId: 'other', displayName: 'X', ganttSpans: [{ track: 'tool', label: 'a', startMs: T0, endMs: T0 + 1 }] },
      { agentId: 'meta-slot_1', displayName: 'Y', ganttSpans: [{ track: 'tool', label: 'b', startMs: T0, endMs: T0 + 2 }] },
    ];
    assert.equal(matchTelemetrySession(sessions, { slotId: 'slot_1', name: 'Z' }).agentId, 'meta-slot_1');
    assert.equal(matchTelemetrySession(sessions, { slotId: 'nope', name: 'X' }).agentId, 'other');
    assert.equal(matchTelemetrySession(sessions, { slotId: 'nope', name: 'nope' }), null);

    const tele = buildGanttModel({ sessions, slot: { slotId: 'slot_1', name: 'Z', status: 'RUNNING' }, messages: MESSAGES });
    assert.equal(tele.source, 'telemetry');
    assert.equal(tele.inflight.length, 1, 'running slot gets a start marker');
    const fallback = buildGanttModel({ sessions: [], slot: { slotId: 's', name: 'n', status: 'IDLE' }, messages: MESSAGES });
    assert.equal(fallback.source, 'messages');
    const empty = buildGanttModel({ sessions: [], slot: { slotId: 's' }, messages: [] });
    assert.equal(empty.source, 'none');
  });
});

describe('sidebarGantt.layoutGantt', () => {
  it('lays out bars within the plot area with minimum widths and fixed rows', () => {
    const model = deriveFromMessages(MESSAGES, true);
    const lay = layoutGantt(model, { width: 300 });
    assert.equal(lay.width, 300);
    assert.equal(lay.tracks.length, 3);
    assert.ok(lay.height >= 40 && lay.height <= 70, 'compact height ' + lay.height);
    assert.equal(lay.bars.length, 3);
    for (const b of lay.bars) {
      assert.ok(b.x >= lay.plotX - 0.001);
      assert.ok(b.x + b.w <= lay.plotX + lay.plotW + 0.001);
      assert.ok(b.w >= 2 || b.x + b.w >= lay.plotX + lay.plotW - 0.001);
    }
    const toolBar = lay.bars.find(b => b.track === 'tool');
    assert.equal(toolBar.y, lay.tracks[1].y);
    assert.equal(toolBar.durationMs, 2000);
    assert.equal(lay.markers.length, 1);
    assert.ok(Math.abs(lay.markers[0].x - (lay.plotX + lay.plotW)) < 0.001, 'live marker sits at the latest timestamp');
    assert.equal(lay.turnLines.length, 2);
    assert.ok(Math.abs(lay.turnLines[0].x - lay.plotX) < 0.001);
    assert.equal(lay.spanMs, 10000);
  });

  it('handles empty and zero-length models without NaN', () => {
    const lay = layoutGantt({ spans: [], inflight: [], turns: [], source: 'none' }, { width: 50 });
    assert.equal(lay.width, 120);
    assert.equal(lay.bars.length, 0);
    const point = layoutGantt({ spans: [{ track: 'context', label: 'p', startMs: T0, endMs: T0 }], inflight: [], turns: [], source: 'messages' });
    assert.ok(Number.isFinite(point.bars[0].x) && point.bars[0].w >= 2);
  });

  it('supports time vs steps layout modes (equal-width sequential blocks in steps mode)', () => {
    const model = fromTelemetry([
      { track: 'reasoning', label: 'long llm', startMs: T0, endMs: T0 + 10000 },
      { track: 'tool', label: 'fast tool', startMs: T0 + 10000, endMs: T0 + 10050 },
      { track: 'context', label: 'ctx', startMs: T0 + 10050, endMs: T0 + 10100 },
    ], []);

    const timeLay = layoutGantt(model, { width: 320, mode: 'time' });
    assert.equal(timeLay.mode, 'time');
    assert.ok(timeLay.bars[0].w > timeLay.bars[1].w * 5, 'time mode scales bar widths proportionally to duration');

    const stepsLay = layoutGantt(model, { width: 320, mode: 'steps' });
    assert.equal(stepsLay.mode, 'steps');
    assert.deepEqual(stepsLay.bars.map(b => b.stepNumber), [1, 2, 3]);
    assert.ok(Math.abs(stepsLay.bars[0].w - stepsLay.bars[1].w) < 0.01, 'steps mode gives equal width to every step');
    assert.ok(Math.abs(stepsLay.bars[1].w - stepsLay.bars[2].w) < 0.01, 'steps mode gives equal width to every step');
    assert.ok(stepsLay.bars[0].x < stepsLay.bars[1].x && stepsLay.bars[1].x < stepsLay.bars[2].x, 'steps are ordered sequentially');
  });

  it('compresses long idle gaps in time mode so bars remain wide and proportional', () => {
    const TEN_MIN = 10 * 60 * 1000;
    const model = fromTelemetry([
      { track: 'reasoning', label: 'turn1-think', startMs: T0, endMs: T0 + 2000 },
      { track: 'tool', label: 'turn1-tool', startMs: T0 + 2000, endMs: T0 + 8000 },
      { track: 'reasoning', label: 'turn2-think', startMs: T0 + 8000 + TEN_MIN, endMs: T0 + 10000 + TEN_MIN },
      { track: 'tool', label: 'turn2-tool', startMs: T0 + 10000 + TEN_MIN, endMs: T0 + 16000 + TEN_MIN },
    ], []);

    const lay = layoutGantt(model, { width: 320, mode: 'time' });
    assert.equal(lay.bars.length, 4);
    assert.equal(lay.gapDividers.length, 1, 'emits one compressed idle-gap divider between the two turns');
    assert.ok(lay.gapDividers[0].gapMs >= TEN_MIN);

    // 2s bars should be ~33px and 6s bars should be ~99px (nowhere near 2px slivers!)
    assert.ok(lay.bars[0].w >= 25, '2s bar is wide and readable: ' + lay.bars[0].w);
    assert.ok(lay.bars[1].w >= 75, '6s bar is wide and readable: ' + lay.bars[1].w);
    assert.ok(Math.abs(lay.bars[1].w / lay.bars[0].w - 3) < 0.15, '6s bar is 3x wider than 2s bar');
    assert.ok(Math.abs(lay.bars[3].w / lay.bars[2].w - 3) < 0.15, 'turn 2 preserves 3x ratio');

    // Visual gap between turn 1 end and turn 2 start is compact (<= 10px), not 95% of plotW
    const visualGap = lay.bars[2].x - (lay.bars[1].x + lay.bars[1].w);
    assert.ok(visualGap >= 4 && visualGap <= 10, 'idle gap compressed to compact separator: ' + visualGap);
  });
});
