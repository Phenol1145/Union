/**
 * @uni/unicards - 演示数据工厂：2-3 个层级牌组 + 8 条富样本笔记（约 15 张卡）
 *
 * 覆盖 Basic / Basic (and reversed) / Cloze（含提示与内联公式）、代码块等形态，
 * 首次使用即拥有立即可复习的完整队列（新卡 + 学习中 + 到期复习卡）。
 */
import type { Card, Deck, Note, NoteType } from './types.js';
import { createCard } from './fsrs.js';
import { BUILTIN_MODELS, expandCardOrds } from './render.js';
import { DAY_MS, HOUR_MS, MINUTE_MS } from './util.js';

export interface DemoData {
  decks: Deck[];
  models: NoteType[];
  notes: Note[];
  cards: Card[];
}

function deck(id: string, name: string, createdAt: number): Deck {
  return {
    id,
    name,
    dailyNewLimit: 20,
    dailyReviewLimit: 100,
    desiredRetention: 0.9,
    createdAt,
    updatedAt: createdAt,
  };
}

function note(
  id: string,
  modelId: string,
  deckId: string,
  fields: Record<string, string>,
  tags: string[],
  createdAt: number,
  sourcePointer?: string
): Note {
  return {
    id,
    modelId,
    deckId,
    fields,
    tags,
    ...(sourcePointer ? { sourcePointer } : {}),
    createdAt,
    updatedAt: createdAt,
  };
}

/** 卡片调度覆写（演示到期复习/学习中队列形态） */
type CardOverride = Partial<Pick<Card, 'state' | 'due' | 'intervalDays' | 'stability' | 'difficulty' | 'reps' | 'lapses' | 'lastReview' | 'step' | 'flag'>>;

function buildCards(n: Note, model: NoteType, nowMs: number, overrides: Record<number, CardOverride> = {}): Card[] {
  return expandCardOrds(model, n.fields).map((ord) => {
    const card = createCard({ id: `${n.id}-c${ord}`, noteId: n.id, deckId: n.deckId, ord, createdAt: n.createdAt });
    const override = overrides[ord];
    return override ? { ...card, ...override, updatedAt: nowMs } : card;
  });
}

/** 创建演示数据（确定性 id：demo-* 前缀，重复 seed 自动去重） */
export function createDemoData(nowMs: number = Date.now()): DemoData {
  const t0 = nowMs - 7 * DAY_MS;
  const decks = [
    deck('demo-deck-core-cs', '核心概念::计算机', t0),
    deck('demo-deck-en-vocab', '英语::高频词', t0),
    deck('demo-deck-math', '数学::公式推导', t0),
  ];

  const notes: Note[] = [
    // ---- 核心概念::计算机 ----
    note(
      'demo-note-cs-1',
      'basic',
      'demo-deck-core-cs',
      {
        Front: '什么是**图灵测试**？',
        Back: '由 Alan Turing 于 1950 年提出的智能判据：若人类提问者在对话中*无法区分*对方是人还是机器，则认为该机器具备智能。',
      },
      ['计算机', 'ai'],
      t0
    ),
    note(
      'demo-note-cs-2',
      'basic-reversed',
      'demo-deck-core-cs',
      {
        Front: 'HTTP 与 HTTPS 的核心区别？',
        Back: 'HTTPS = HTTP + *TLS* 加密层（默认端口 443），提供机密性、完整性与服务器身份认证。',
      },
      ['计算机', '网络'],
      t0
    ),
    note(
      'demo-note-cs-3',
      'cloze',
      'demo-deck-core-cs',
      {
        Text:
          'CPU 经典五级流水线：{{c1::取指 IF}}、{{c2::译码 ID}}、{{c3::执行 EX}}、{{c4::访存 MEM}}、{{c5::写回 WB}}。',
        Extra: '超标量与乱序执行可进一步提升指令级并行（ILP）。',
      },
      ['计算机', '体系结构'],
      t0,
      'unimap://计算机组成原理#流水线'
    ),
    note(
      'demo-note-cs-4',
      'basic',
      'demo-deck-core-cs',
      {
        Front: '下面 TypeScript 代码的输出是什么？',
        Back: '```ts\nconst x = [1, 2, 3].map(n => n * 2);\nconsole.log(x); // [2, 4, 6]\n```',
      },
      ['计算机', '编程'],
      t0
    ),
    // ---- 英语::高频词 ----
    note(
      'demo-note-en-1',
      'basic-reversed',
      'demo-deck-en-vocab',
      {
        Front: 'abandon',
        Back: 'v. 放弃、抛弃；（不可 retrieve 的）放纵',
      },
      ['英语', '词汇'],
      t0
    ),
    note(
      'demo-note-en-2',
      'cloze',
      'demo-deck-en-vocab',
      {
        Text:
          'The manager {{c1::complimented::称赞}} her on the *brilliant* presentation, and the plan was {{c2::approved::批准}} unanimously.',
        Extra: 'compliment (n./v.) 称赞；unanimously adv. 全体一致地。',
      },
      ['英语', '词汇'],
      t0
    ),
    // ---- 数学::公式推导 ----
    note(
      'demo-note-math-1',
      'cloze',
      'demo-deck-math',
      {
        Text:
          '欧拉恒等式 $e^{i\\pi} + 1 = 0$ 被誉为*最美公式*，其关键是 {{c1::$e^{i\\pi} = \\cos\\pi + i\\sin\\pi = -1$::指数展开}} 将复指数与三角函数相连。',
        Extra: '由 $e^{i\\theta} = \\cos\\theta + i\\sin\\theta$ 令 $\\theta = \\pi$ 直接得出。',
      },
      ['数学', '公式'],
      t0
    ),
    note(
      'demo-note-math-2',
      'basic',
      'demo-deck-math',
      {
        Front: '写出 $e^x$ 在 $x=0$ 处的泰勒展开',
        Back: '$e^x = \\sum_{n=0}^{\\infty} \\frac{x^n}{n!} = 1 + x + \\frac{x^2}{2!} + \\cdots$',
      },
      ['数学', '公式'],
      t0
    ),
  ];

  const cards: Card[] = [
    // cs-1：新卡
    ...buildCards(notes[0], BUILTIN_MODELS[0], nowMs),
    // cs-2：ord0 新卡；ord1 到期复习卡（3 天前复习过，间隔 3d）
    ...buildCards(notes[1], BUILTIN_MODELS[1], nowMs, {
      1: {
        state: 'review',
        due: nowMs - 1 * HOUR_MS,
        intervalDays: 3,
        stability: 2.6,
        difficulty: 5.4,
        reps: 2,
        lastReview: nowMs - 3 * DAY_MS,
      },
    }),
    // cs-3：5 张 Cloze；c1 学习中（step1 已到期）
    ...buildCards(notes[2], BUILTIN_MODELS[2], nowMs, {
      1: {
        state: 'learning',
        step: 1,
        due: nowMs - 2 * MINUTE_MS,
        stability: 0.4,
        difficulty: 7.2,
        reps: 1,
        lastReview: nowMs - 12 * MINUTE_MS,
      },
    }),
    // cs-4：新卡（红旗标记）
    ...buildCards(notes[3], BUILTIN_MODELS[0], nowMs, { 0: { flag: 1 } }),
    // en-1：ord0 到期复习；ord1 新卡
    ...buildCards(notes[4], BUILTIN_MODELS[1], nowMs, {
      0: {
        state: 'review',
        due: nowMs - 30 * MINUTE_MS,
        intervalDays: 4,
        stability: 4.8,
        difficulty: 4.9,
        reps: 3,
        lastReview: nowMs - 4 * DAY_MS,
      },
    }),
    // en-2：2 张 Cloze 新卡
    ...buildCards(notes[5], BUILTIN_MODELS[2], nowMs),
    // math-1：1 张 Cloze 新卡
    ...buildCards(notes[6], BUILTIN_MODELS[2], nowMs),
    // math-2：到期复习卡（6 天间隔）
    ...buildCards(notes[7], BUILTIN_MODELS[0], nowMs, {
      0: {
        state: 'review',
        due: nowMs - 2 * HOUR_MS,
        intervalDays: 6,
        stability: 6.1,
        difficulty: 5.8,
        reps: 4,
        lastReview: nowMs - 6 * DAY_MS,
      },
    }),
  ];

  return { decks, models: BUILTIN_MODELS, notes, cards };
}
