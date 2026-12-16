/**
 * @uni/unicards - Anki 风格检索 DSL
 *
 * 支持：
 * - deck:Foo / deck:"Parent::Child"（层级前缀匹配）
 * - lecture:Foo / lecture:"Parent::Child"（层级前缀匹配）
 * - tag:math / tag:"数学::公式"（层级前缀匹配）
 * - is:due / is:new / is:learn / is:review / is:suspended / is:buried / is:leech
 * - flag:1-7（flag:0 = 无旗帜）
 * - 否定前缀：-is:suspended、-tag:math、-lecture:Foo
 * - 裸文本：note 字段值子串匹配（大小写不敏感）
 */
import type { Card, Note } from './types.js';
import { dateToInt, startOfDayMs } from './util.js';

/** 检索上下文：卡片 + 笔记 + 牌组名 + 讲义名列表 + 当前时间 */
export interface QueryContext {
  card: Card;
  note: Note;
  deckName: string;
  lectureNames: string[];
  nowMs: number;
  todayInt: number;
}

export function makeQueryContext(
  card: Card,
  note: Note,
  deckName: string,
  nowMs: number = Date.now(),
  lectureNames: string[] = []
): QueryContext {
  return { card, note, deckName, lectureNames, nowMs, todayInt: dateToInt(nowMs) };
}

type TokenTest = (ctx: QueryContext) => boolean;

interface ParsedToken {
  raw: string;
  test: TokenTest;
}

const IS_PREDICATES: Record<string, (ctx: QueryContext) => boolean> = {
  due: (ctx) =>
    ctx.card.state !== 'new' &&
    !ctx.card.suspended &&
    !isBuriedToday(ctx.card, ctx.todayInt) &&
    ctx.card.due <= ctx.nowMs,
  new: (ctx) => ctx.card.state === 'new',
  learn: (ctx) => ctx.card.state === 'learning' || ctx.card.state === 'relearning',
  review: (ctx) => ctx.card.state === 'review',
  suspended: (ctx) => ctx.card.suspended === true,
  buried: (ctx) =>
    ctx.card.buriedUntil !== undefined && ctx.card.buriedUntil >= ctx.todayInt,
  leech: (ctx) => ctx.card.lapses >= 8,
};

function isBuriedToday(card: Card, todayInt: number): boolean {
  return card.buriedUntil !== undefined && card.buriedUntil >= todayInt;
}

function parseToken(raw: string): ParsedToken | null {
  let token = raw;
  let negated = false;
  if (token.startsWith('-') && token.length > 1) {
    negated = true;
    token = token.slice(1);
  }
  if (token === '') return null;

  // 带引号的值：deck:"Parent::Child" / lecture:"Parent::Child" / tag:"数学::公式"
  const kv = /^(deck|lecture|tag|flag):"?([^"]*)"?$/i.exec(token);
  if (kv) {
    const key = kv[1].toLowerCase();
    const value = kv[2];
    if (key === 'deck') {
      return {
        raw,
        test: (ctx) =>
          ctx.deckName === value || ctx.deckName.startsWith(`${value}::`),
      };
    }
    if (key === 'lecture') {
      return {
        raw,
        test: (ctx) =>
          ctx.lectureNames.some(
            (ln) => ln === value || ln.startsWith(`${value}::`) || value === ''
          ),
      };
    }
    if (key === 'tag') {
      return {
        raw,
        test: (ctx) =>
          ctx.note.tags.some((t) => t === value || t.startsWith(`${value}::`) || value === ''),
      };
    }
    const flagNo = Number(value);
    if (Number.isInteger(flagNo) && flagNo >= 0 && flagNo <= 7) {
      return { raw, test: (ctx) => ctx.card.flag === flagNo };
    }
    return null;
  }

  const is = /^is:(\w+)$/i.exec(token);
  if (is) {
    const predicate = IS_PREDICATES[is[1].toLowerCase()];
    if (!predicate) return null;
    return { raw, test: predicate };
  }

  // 裸文本：字段值子串（大小写不敏感；剥离包裹引号）
  const needle = token.replace(/^"|"$/g, '').toLowerCase();
  return {
    raw,
    test: (ctx) =>
      Object.values(ctx.note.fields).some((v) => v.toLowerCase().includes(needle)),
  };
}

/** 解析检索串为谓词列表（AND 组合）；支持双引号包裹带空格/:: 的值 */
export function parseQuery(query: string): ParsedToken[] {
  const tokens: string[] = [];
  const re = /-?"[^"]*"|\S+/g;
  for (const m of query.matchAll(re)) {
    const t = m[0];
    if (t === '') continue;
    tokens.push(t);
  }
  const parsed: ParsedToken[] = [];
  for (const t of tokens) {
    const p = parseToken(t);
    if (p) parsed.push(p);
  }
  return parsed;
}

/** 全部谓词 AND 组合是否命中（否定 token 取反） */
export function matchesQuery(ctx: QueryContext, tokens: ParsedToken[]): boolean {
  for (const token of tokens) {
    const hit = token.test(ctx);
    const negated = token.raw.startsWith('-') && token.raw.length > 1;
    if (negated ? hit : !hit) return false;
  }
  return true;
}

/** 便捷入口：query 字符串 → 单个谓词 */
export function compileQuery(query: string): (ctx: QueryContext) => boolean {
  const tokens = parseQuery(query);
  return (ctx) => matchesQuery(ctx, tokens);
}

/** 过滤辅助：对 (card, note, deckName, lectureNames?) 执行检索 */
export function filterCards<
  T extends { card: Card; note: Note; deckName: string; lectureNames?: string[] },
>(
  rows: T[],
  query: string,
  nowMs: number = Date.now()
): T[] {
  const predicate = compileQuery(query);
  return rows.filter((row) =>
    predicate(makeQueryContext(row.card, row.note, row.deckName, nowMs, row.lectureNames ?? []))
  );
}

export { isBuriedToday, startOfDayMs };
