import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  BUILTIN_COMMANDS,
  COMPACT_STRATEGIES,
  STOP_URGENCIES,
  detectTrigger,
  fuzzyScore,
  rankCandidates,
  formatToken,
  extractTokens,
  buildReferences,
  parseSlashCommand,
  parseNewCommandArgs,
  segmentForHighlight,
  applyCompletion,
  createComposerSyntax,
} from '../src/composerSyntax.ts';

describe('composerSyntax.detectTrigger', () => {
  it('detects / commands only at the start of input', () => {
    assert.deepEqual(detectTrigger('/pr', 3), { trigger: '/', mode: 'command', query: 'pr', start: 0, end: 3 });
    assert.deepEqual(detectTrigger('  /', 3), { trigger: '/', mode: 'command', query: '', start: 2, end: 3 });
    assert.equal(detectTrigger('hello /pr', 9), null);
    assert.equal(detectTrigger('a/b', 3), null);
  });

  it('detects /preset, /model, /compact, /stop, /resume and /new argument completion', () => {
    const m = detectTrigger('/preset co', 10);
    assert.equal(m.mode, 'preset');
    assert.equal(m.query, 'co');
    assert.equal(m.start, 8);
    const m2 = detectTrigger('/model ', 7);
    assert.equal(m2.mode, 'model');
    assert.equal(m2.query, '');
    const m3 = detectTrigger('/compact ag', 11);
    assert.equal(m3.mode, 'compact');
    assert.equal(m3.query, 'ag');
    assert.equal(m3.start, 9);
    const m4 = detectTrigger('/stop im', 8);
    assert.equal(m4.mode, 'stop');
    assert.equal(m4.query, 'im');
    const m5 = detectTrigger('/resume Ro', 10);
    assert.equal(m5.mode, 'slot');
    assert.equal(m5.query, 'Ro');
    assert.equal(detectTrigger('/new foo', 8), null);
    const mNewEmpty = detectTrigger('/new ', 5);
    assert.equal(mNewEmpty.mode, 'new-arg');
    assert.equal(mNewEmpty.query, '');
    const mNewPreset = detectTrigger('/new 会话 preset:fa', 17);
    assert.equal(mNewPreset.mode, 'preset');
    assert.equal(mNewPreset.query, 'fa');
    assert.equal(mNewPreset.start, 15);
    const mNewModel = detectTrigger('/new model:zh', 13);
    assert.equal(mNewModel.mode, 'model');
    assert.equal(mNewModel.query, 'zh');
    assert.equal(mNewModel.start, 11);
  });

  it('detects @ references and $ skills after whitespace, caret-aware', () => {
    const text = 'look at @src/ma and $rev now';
    const at = detectTrigger(text, 15);
    assert.equal(at.trigger, '@');
    assert.equal(at.query, 'src/ma');
    assert.equal(at.start, 8);
    assert.equal(at.end, 15);
    const sk = detectTrigger(text, 24);
    assert.equal(sk.trigger, '$');
    assert.equal(sk.query, 'rev');
    assert.equal(detectTrigger(text, 28), null);
    assert.equal(detectTrigger('mail a@b.com', 12), null);
    assert.equal(detectTrigger('cost $(x)', 9), null);
  });

  it('extends the replacement range to the end of the current token', () => {
    const m = detectTrigger('@src/main.ts tail', 4);
    assert.equal(m.query, 'src');
    assert.equal(m.end, 12);
  });
});

describe('composerSyntax ranking', () => {
  it('scores exact > prefix > substring > subsequence and rejects non-matches', () => {
    const exact = fuzzyScore('fork', 'fork');
    const prefix = fuzzyScore('fo', 'fork');
    const sub = fuzzyScore('or', 'fork');
    const seq = fuzzyScore('fk', 'fork');
    assert.ok(exact > prefix && prefix > sub && sub > seq && seq > 0);
    assert.equal(fuzzyScore('zz', 'fork'), -1);
    assert.equal(fuzzyScore('', 'fork'), 1);
  });

  it('prefers basename matches for file paths', () => {
    const ranked = rankCandidates('side', [
      { path: 'docs/inside/readme.md' },
      { path: 'src/chatSidebarHtml.ts' },
      { path: 'src/sidebarGantt.ts' },
    ], { keys: ['path'] });
    assert.equal(ranked[0].path, 'src/sidebarGantt.ts');
    assert.equal(ranked.length, 3);
  });

  it('ranks builtin commands by name and honours limit', () => {
    const ranked = rankCandidates('s', BUILTIN_COMMANDS, { keys: ['name'], limit: 2 });
    assert.equal(ranked.length, 2);
    assert.ok(ranked.every(c => c.name.includes('s')));
    assert.equal(ranked[0].name, 'stop');
  });
});

describe('composerSyntax token serialization', () => {
  it('formats tokens and quotes values with whitespace', () => {
    assert.equal(formatToken('file', 'src/a.ts'), '@file:src/a.ts');
    assert.equal(formatToken('file', 'my docs/a b.md'), '@file:"my docs/a b.md"');
    assert.equal(formatToken('agent', 'Planner'), '@agent:Planner');
    assert.equal(formatToken('skill', 'code review'), '$code-review');
    assert.equal(formatToken('command', 'fork'), '/fork');
  });

  it('round-trips tokens through extractTokens', () => {
    const text = 'see ' + formatToken('file', 'my docs/a b.md') + ' and @agent:Planner then $review.';
    const tokens = extractTokens(text);
    assert.deepEqual(tokens.map(t => [t.kind, t.value]), [
      ['file', 'my docs/a b.md'],
      ['agent', 'Planner'],
      ['skill', 'review'],
    ]);
    assert.equal(text.slice(tokens[0].start, tokens[0].end), '@file:"my docs/a b.md"');
  });

  it('filters skills by known list and dedups references', () => {
    const tokens = extractTokens('$HOME $review $review @file:a.ts @file:a.ts', { knownSkills: ['review'] });
    assert.deepEqual(tokens.map(t => t.kind + ':' + t.value), ['skill:review', 'skill:review', 'file:a.ts', 'file:a.ts']);
    assert.deepEqual(buildReferences(tokens), [
      { kind: 'skill', value: 'review' },
      { kind: 'file', value: 'a.ts' },
    ]);
  });

  it('parses slash commands and flags unknown ones', () => {
    assert.deepEqual(parseSlashCommand('/preset fast '), { name: 'preset', args: 'fast', known: true });
    assert.deepEqual(parseSlashCommand('/Stop immediate'), { name: 'stop', args: 'immediate', known: true });
    assert.deepEqual(parseSlashCommand('/unknown x'), { name: 'unknown', args: 'x', known: false });
    assert.equal(parseSlashCommand('not a command'), null);
    assert.equal(parseSlashCommand('/path/to/file'), null);
  });

  it('segments text for overlay highlighting without losing characters', () => {
    const text = '/steer use @file:a.ts with $review';
    const segs = segmentForHighlight(text, { knownSkills: ['review'] });
    assert.equal(segs.map(s => s.text).join(''), text);
    assert.deepEqual(segs.filter(s => s.kind).map(s => s.kind + '=' + s.text), [
      'command=/steer',
      'file=@file:a.ts',
      'skill=$review',
    ]);
    assert.equal(segmentForHighlight('/nope x').filter(s => s.kind).length, 0);
  });

  it('applies completion with a trailing space and caret placement', () => {
    const m = detectTrigger('hi @sr', 6);
    const r = applyCompletion('hi @sr', m, '@file:src/a.ts');
    assert.equal(r.text, 'hi @file:src/a.ts ');
    assert.equal(r.caret, r.text.length);
    const m2 = detectTrigger('x $re tail', 5);
    const r2 = applyCompletion('x $re tail', m2, '$review');
    assert.equal(r2.text, 'x $review tail');
    assert.equal(r2.caret, 'x $review '.length);
  });

  it('includes all required builtin slash commands and option lists', () => {
    const names = new Set(BUILTIN_COMMANDS.map(c => c.name));
    for (const req of ['new', 'fork', 'compact', 'model', 'preset', 'stop', 'steer', 'queue', 'interrupt', 'rename', 'archive', 'resume', 'clear', 'help']) {
      assert.ok(names.has(req), `missing builtin command /${req}`);
    }
    assert.deepEqual(COMPACT_STRATEGIES.map(s => s.id), ['pointer_fold', 'agentic', 'identity']);
    assert.deepEqual(STOP_URGENCIES.map(s => s.id), ['step', 'immediate', 'turn']);
  });

  it('parses /new args with name, preset:<id>, and model:<profileId>', () => {
    assert.deepEqual(parseNewCommandArgs(''), { name: '' });
    assert.deepEqual(parseNewCommandArgs('研究会话'), { name: '研究会话' });
    assert.deepEqual(parseNewCommandArgs('preset:fast model:zhipu-glm'), {
      name: '',
      presetId: 'fast',
      modelProfileId: 'zhipu-glm',
    });
    assert.deepEqual(parseNewCommandArgs('研究会话 preset:deep model:p1'), {
      name: '研究会话',
      presetId: 'deep',
      modelProfileId: 'p1',
    });
    assert.deepEqual(parseNewCommandArgs('model:p1 "My Session" preset:"my preset"'), {
      name: 'My Session',
      presetId: 'my preset',
      modelProfileId: 'p1',
    });
    assert.deepEqual(parseNewCommandArgs('preset:fast 我的 新 会话'), {
      name: '我的 新 会话',
      presetId: 'fast',
    });
  });

  it('factory source is self-contained (injectable via toString)', () => {
    const rebuilt = new Function('return (' + createComposerSyntax.toString() + ')();');
    // Node 类型剥离后 toString 仍含类型注解位置的空白，可直接作为 JS 求值
    const api = rebuilt();
    assert.equal(typeof api.detectTrigger, 'function');
    assert.equal(typeof api.parseNewCommandArgs, 'function');
    assert.equal(api.formatToken('agent', 'A B'), '@agent:"A B"');
    assert.deepEqual(api.parseNewCommandArgs('Alpha preset:fast model:p1'), {
      name: 'Alpha',
      presetId: 'fast',
      modelProfileId: 'p1',
    });
  });
});
