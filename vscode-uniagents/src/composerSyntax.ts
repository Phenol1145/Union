/**
 * 侧边栏复合输入舱结构化语法（/ 命令、@ 引用、$ 技能）纯函数工具集。
 *
 * 设计约束：
 * - 全部逻辑封装在 createComposerSyntax() 工厂内部且零外部引用，
 *   以便 chatSidebarHtml 通过 Function.prototype.toString() 原样注入 Webview 脚本，
 *   扩展宿主（chatSidebarProvider）与 node --test 单测共享同一份实现。
 * - 仅使用可被 Node 类型剥离（type stripping）的 TS 语法。
 */

export type TriggerChar = '/' | '@' | '$';
export type TriggerMode =
  | 'command'
  | 'preset'
  | 'model'
  | 'compact'
  | 'stop'
  | 'slot'
  | 'new-arg'
  | 'ref'
  | 'skill';

export interface ParsedNewCommandArgs {
  name: string;
  presetId?: string;
  modelProfileId?: string;
}

export interface TriggerMatch {
  trigger: TriggerChar;
  mode: TriggerMode;
  query: string;
  /** 被补全替换区间 [start, end) */
  start: number;
  end: number;
}

export interface ComposerToken {
  kind: 'file' | 'agent' | 'skill';
  value: string;
  raw: string;
  start: number;
  end: number;
}

export interface SlashCommandSpec {
  name: string;
  args?: string;
  description: string;
  /** 补全后是否继续等待参数输入 */
  takesArgs?: boolean;
}

export interface ParsedSlashCommand {
  name: string;
  args: string;
  known: boolean;
}

export interface HighlightSegment {
  text: string;
  kind: 'file' | 'agent' | 'skill' | 'command' | null;
}

export function createComposerSyntax() {
  const BUILTIN_COMMANDS: SlashCommandSpec[] = [
    { name: 'new', args: '[名称] [preset:<id>]', description: '新建会话（指定预设）', takesArgs: true },
    { name: 'fork', args: '[名称]', description: '分叉当前会话' },
    { name: 'compact', args: '[策略]', description: '压缩当前会话上下文', takesArgs: true },
    { name: 'model', args: '<provider/model>', description: '切换当前会话模型', takesArgs: true },
    { name: 'preset', args: '<预设>', description: '应用 DSH 预设', takesArgs: true },
    { name: 'stop', args: '[step|immediate|turn]', description: '停止当前运行', takesArgs: true },
    { name: 'steer', args: '<指令>', description: '运行中插队投递 (step)', takesArgs: true },
    { name: 'queue', args: '<指令>', description: '排队投递，轮末执行 (turn)', takesArgs: true },
    { name: 'interrupt', args: '<指令>', description: '立即打断并投递 (immediate)', takesArgs: true },
    { name: 'rename', args: '<新名称>', description: '重命名当前会话', takesArgs: true },
    { name: 'archive', description: '打开归档与恢复' },
    { name: 'resume', args: '[会话]', description: '打开会话总览与元操作', takesArgs: true },
    { name: 'clear', description: '清屏（仅本视图）' },
    { name: 'help', description: '查看命令与语法帮助' },
  ];

  const COMPACT_STRATEGIES: Array<{ id: string; label: string; description: string }> = [
    { id: 'pointer_fold', label: 'pointer_fold', description: '指针折叠（可召回，默认）' },
    { id: 'agentic', label: 'agentic', description: '智能摘要压缩' },
    { id: 'identity', label: 'identity', description: '无损保持（仅切纪元）' },
  ];

  const STOP_URGENCIES: Array<{ id: string; label: string; description: string }> = [
    { id: 'step', label: 'step', description: '步末停止（默认）' },
    { id: 'immediate', label: 'immediate', description: '立即打断' },
    { id: 'turn', label: 'turn', description: '轮末停止' },
  ];

  function isSpace(ch: string | undefined): boolean {
    return ch === ' ' || ch === '\n' || ch === '\t' || ch === '\r';
  }

  /** 光标感知触发检测：/ 仅在输入开头生效；@ 与 $ 需位于行首或空白之后 */
  function detectTrigger(text: string, caret: number): TriggerMatch | null {
    const src = String(text == null ? '' : text);
    const pos = Math.max(0, Math.min(typeof caret === 'number' ? caret : src.length, src.length));
    let lead = 0;
    while (lead < src.length && isSpace(src[lead])) lead++;

    if (src[lead] === '/' && pos > lead) {
      const head = src.slice(lead, pos);
      if (/^\/[A-Za-z0-9_-]*$/.test(head)) {
        let end = pos;
        while (end < src.length && !isSpace(src[end])) end++;
        return { trigger: '/', mode: 'command', query: head.slice(1), start: lead, end };
      }
      const argMatch = /^\/(preset|model|compact|stop|resume)[ \t]+(\S*)$/.exec(head);
      if (argMatch) {
        let end = pos;
        while (end < src.length && !isSpace(src[end])) end++;
        const cmdName = argMatch[1];
        const mode: TriggerMode =
          cmdName === 'preset' ? 'preset'
            : cmdName === 'model' ? 'model'
              : cmdName === 'compact' ? 'compact'
                : cmdName === 'stop' ? 'stop'
                  : 'slot';
        return {
          trigger: '/',
          mode,
          query: argMatch[2],
          start: pos - argMatch[2].length,
          end,
        };
      }
      if (/^\/new[ \t]+/.test(head)) {
        let tokStart = pos;
        while (tokStart > lead && !isSpace(src[tokStart - 1])) tokStart--;
        let end = pos;
        while (end < src.length && !isSpace(src[end])) end++;
        const curTok = src.slice(tokStart, pos);
        if (curTok === '') {
          return { trigger: '/', mode: 'new-arg', query: '', start: pos, end };
        }
        const kv = /^(preset|model):(\S*)$/i.exec(curTok);
        if (kv) {
          const val = kv[2].replace(/^"/, '');
          return {
            trigger: '/',
            mode: kv[1].toLowerCase() === 'preset' ? 'preset' : 'model',
            query: val,
            start: tokStart + kv[1].length + 1,
            end,
          };
        }
      }
    }

    let start = pos;
    while (start > 0 && !isSpace(src[start - 1])) start--;
    const tok = src.slice(start, pos);
    if (tok.length === 0) return null;
    let end = pos;
    while (end < src.length && !isSpace(src[end])) end++;
    const head = tok[0];
    if (head === '@') {
      const q = tok.slice(1);
      if (q.indexOf('@') >= 0) return null;
      return { trigger: '@', mode: 'ref', query: q, start, end };
    }
    if (head === '$') {
      const q = tok.slice(1);
      if (!/^[A-Za-z0-9_.:\/-]*$/.test(q)) return null;
      return { trigger: '$', mode: 'skill', query: q, start, end };
    }
    return null;
  }

  /** 模糊评分：-1 表示不匹配；分数越高越相关（精确 > 前缀 > basename 子串 > 子串 > 子序列） */
  function fuzzyScore(query: string, target: string): number {
    const q = String(query || '').toLowerCase();
    const t = String(target || '').toLowerCase();
    if (!t) return -1;
    if (!q) return 1;
    if (t === q) return 1000;
    const slash = Math.max(t.lastIndexOf('/'), t.lastIndexOf('\\'));
    const base = slash >= 0 ? t.slice(slash + 1) : t;
    if (base === q) return 900;
    if (t.startsWith(q)) return 800 - Math.min(t.length, 200);
    if (base.startsWith(q)) return 700 - Math.min(base.length, 200);
    const baseIdx = base.indexOf(q);
    if (baseIdx >= 0) return 600 - baseIdx - Math.min(base.length, 100) / 10;
    const idx = t.indexOf(q);
    if (idx >= 0) return 500 - Math.min(idx, 200) - Math.min(t.length, 200) / 10;
    let ti = 0;
    let score = 200;
    let last = -2;
    for (let qi = 0; qi < q.length; qi++) {
      const ch = q[qi];
      let found = -1;
      while (ti < t.length) {
        if (t[ti] === ch) { found = ti; break; }
        ti++;
      }
      if (found < 0) return -1;
      const prev = found > 0 ? t[found - 1] : '';
      if (prev === '/' || prev === '-' || prev === '_' || prev === '.' || prev === '' || prev === ' ') score += 6;
      if (found === last + 1) score += 4;
      last = found;
      ti = found + 1;
    }
    return Math.max(1, score - Math.min(t.length, 150) / 5);
  }

  /** 候选排序：按 fuzzyScore 降序，稳定保持原顺序；keys 为参与匹配的字段 */
  function rankCandidates<T>(query: string, items: T[], options?: { keys?: string[]; limit?: number }): T[] {
    const keys = (options && options.keys) || ['label'];
    const limit = (options && options.limit) || 50;
    const scored: Array<{ item: T; score: number; idx: number }> = [];
    (Array.isArray(items) ? items : []).forEach((item, idx) => {
      let best = -1;
      for (const k of keys) {
        const v = item && (item as Record<string, unknown>)[k];
        if (v == null) continue;
        const s = fuzzyScore(query, String(v));
        if (s > best) best = s;
      }
      if (best >= 0) scored.push({ item, score: best, idx });
    });
    scored.sort((a, b) => (b.score - a.score) || (a.idx - b.idx));
    return scored.slice(0, limit).map(s => s.item);
  }

  function quoteIfNeeded(value: string): string {
    const v = String(value == null ? '' : value);
    if (v === '' || /[\s"]/.test(v)) return '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
    return v;
  }

  function unquote(raw: string): string {
    if (raw.length >= 2 && raw[0] === '"' && raw[raw.length - 1] === '"') {
      return raw.slice(1, -1).replace(/\\(["\\])/g, '$1');
    }
    return raw;
  }

  /** 结构化 token 序列化：@file:path / @agent:name / $skill / /command */
  function formatToken(kind: string, value: string): string {
    if (kind === 'file' || kind === 'agent') return '@' + kind + ':' + quoteIfNeeded(value);
    if (kind === 'skill') return '$' + String(value || '').replace(/\s+/g, '-');
    if (kind === 'command') return '/' + String(value || '');
    return String(value || '');
  }

  /** 从文本中解析 @file: / @agent: / $skill token；knownSkills 提供时仅识别已知技能 */
  function extractTokens(text: string, options?: { knownSkills?: string[] }): ComposerToken[] {
    const src = String(text == null ? '' : text);
    const out: ComposerToken[] = [];
    const known = options && Array.isArray(options.knownSkills) ? new Set(options.knownSkills) : null;
    const refRe = /(^|\s)@(file|agent):("(?:[^"\\]|\\.)*"|[^\s"]+)/g;
    let m: RegExpExecArray | null;
    while ((m = refRe.exec(src)) !== null) {
      const start = m.index + m[1].length;
      const raw = m[0].slice(m[1].length);
      out.push({ kind: m[2] as 'file' | 'agent', value: unquote(m[3]), raw, start, end: start + raw.length });
    }
    const skillRe = /(^|\s)\$([A-Za-z][A-Za-z0-9_.:\/-]*)/g;
    while ((m = skillRe.exec(src)) !== null) {
      const name = m[2].replace(/[.:]+$/, '');
      if (known && !known.has(name)) continue;
      const start = m.index + m[1].length;
      const raw = '$' + name;
      out.push({ kind: 'skill', value: name, raw, start, end: start + raw.length });
    }
    out.sort((a, b) => a.start - b.start);
    return out;
  }

  /** 去重后的引用列表（扩展宿主据此解析附件上下文） */
  function buildReferences(tokens: ComposerToken[]): Array<{ kind: string; value: string }> {
    const seen = new Set<string>();
    const refs: Array<{ kind: string; value: string }> = [];
    for (const t of tokens || []) {
      const key = t.kind + '\u0000' + t.value;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push({ kind: t.kind, value: t.value });
    }
    return refs;
  }

  /** 解析开头的斜杠命令；未知命令 known=false（调用方按字面发送） */
  function parseSlashCommand(text: string, commands?: SlashCommandSpec[]): ParsedSlashCommand | null {
    const src = String(text == null ? '' : text).trim();
    const m = /^\/([A-Za-z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(src);
    if (!m) return null;
    const list = commands || BUILTIN_COMMANDS;
    const name = m[1].toLowerCase();
    return { name, args: (m[2] || '').trim(), known: list.some(c => c.name === name) };
  }

  /** 叠加层高亮分段：命令（仅开头已知命令）、@ 引用、$ 技能 */
  function segmentForHighlight(text: string, options?: { knownSkills?: string[]; commands?: SlashCommandSpec[] }): HighlightSegment[] {
    const src = String(text == null ? '' : text);
    const marks: Array<{ start: number; end: number; kind: HighlightSegment['kind'] }> = [];
    const list = (options && options.commands) || BUILTIN_COMMANDS;
    const cm = /^(\s*)\/([A-Za-z0-9_-]+)(?=\s|$)/.exec(src);
    if (cm && list.some(c => c.name === cm[2].toLowerCase())) {
      marks.push({ start: cm[1].length, end: cm[0].length, kind: 'command' });
    }
    for (const t of extractTokens(src, options)) marks.push({ start: t.start, end: t.end, kind: t.kind });
    marks.sort((a, b) => a.start - b.start);
    const segs: HighlightSegment[] = [];
    let cur = 0;
    for (const mk of marks) {
      if (mk.start < cur) continue;
      if (mk.start > cur) segs.push({ text: src.slice(cur, mk.start), kind: null });
      segs.push({ text: src.slice(mk.start, mk.end), kind: mk.kind });
      cur = mk.end;
    }
    if (cur < src.length) segs.push({ text: src.slice(cur), kind: null });
    return segs;
  }

  /** 解析 /new 参数：[名称] [preset:<id>] [model:<profileId>]（支持引号与任意顺序） */
  function parseNewCommandArgs(args: string): ParsedNewCommandArgs {
    const src = String(args == null ? '' : args).trim();
    if (!src) return { name: '' };
    const tokens: string[] = [];
    const re = /(?:preset|model):"(?:[^"\\]|\\.)*"|"(?:[^"\\]|\\.)*"|\S+/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
      tokens.push(m[0]);
    }
    const nameParts: string[] = [];
    let presetId: string | undefined;
    let modelProfileId: string | undefined;
    for (const tok of tokens) {
      const kv = /^(preset|model):("(?:[^"\\]|\\.)*"|\S+)$/i.exec(tok);
      if (kv) {
        const key = kv[1].toLowerCase();
        const val = unquote(kv[2]).trim();
        if (val) {
          if (key === 'preset') presetId = val;
          else if (key === 'model') modelProfileId = val;
        }
      } else {
        nameParts.push(unquote(tok));
      }
    }
    const result: ParsedNewCommandArgs = { name: nameParts.join(' ').trim() };
    if (presetId) result.presetId = presetId;
    if (modelProfileId) result.modelProfileId = modelProfileId;
    return result;
  }

  /** 应用补全：替换触发区间并追加空格，返回新文本与光标位置 */
  function applyCompletion(text: string, match: TriggerMatch, insert: string): { text: string; caret: number } {
    const src = String(text == null ? '' : text);
    const before = src.slice(0, match.start);
    const after = src.slice(match.end);
    const needsSpace = !(after.length > 0 && isSpace(after[0]));
    const ins = insert + (needsSpace ? ' ' : '');
    return { text: before + ins + after, caret: before.length + ins.length + (needsSpace ? 0 : 1) };
  }

  return {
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
    quoteIfNeeded,
  };
}

const composerSyntax = createComposerSyntax();
export const BUILTIN_COMMANDS = composerSyntax.BUILTIN_COMMANDS;
export const COMPACT_STRATEGIES = composerSyntax.COMPACT_STRATEGIES;
export const STOP_URGENCIES = composerSyntax.STOP_URGENCIES;
export const detectTrigger = composerSyntax.detectTrigger;
export const fuzzyScore = composerSyntax.fuzzyScore;
export const rankCandidates = composerSyntax.rankCandidates;
export const formatToken = composerSyntax.formatToken;
export const extractTokens = composerSyntax.extractTokens;
export const buildReferences = composerSyntax.buildReferences;
export const parseSlashCommand = composerSyntax.parseSlashCommand;
export const parseNewCommandArgs = composerSyntax.parseNewCommandArgs;
export const segmentForHighlight = composerSyntax.segmentForHighlight;
export const applyCompletion = composerSyntax.applyCompletion;
