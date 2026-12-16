/**
 * @uni/unicards - FSRS-5 调度器（纯 TypeScript，确定性无 fuzz）
 *
 * 参考 open-spaced-repetition FSRS-5 规范（19 参数默认权重）：
 * - 初始稳定性 S0(G) = w[G-1]
 * - 初始难度 D0(G) = w4 - e^(w5*(G-1)) + 1
 * - 难度更新 D' = w7·D0(4) + (1-w7)·(D - w6·(G-3))
 * - 复习成功稳定性 S'r = S·(1 + e^w8·(11-D)·S^(-w9)·(e^(w10·(1-R))-1)·hard_penalty·easy_bonus)
 * - 遗忘后稳定性 S'f = w11·D^(-w12)·((S+1)^w13 - 1)·e^(w14·(1-R))
 * - 短期稳定性 S'st = S·e^(w17·(G-3)·w18)
 * - 遗忘曲线 R(t,S) = (1 + FACTOR·t/S)^DECAY，DECAY=-0.5，FACTOR=19/81
 *
 * 学习步骤（短期调度）：1m / 10m 双步状态机，毕业进入 review：
 * - New: Again→step0(+1m) Hard→step0(+5m) Good→step1(+10m) Easy→立即毕业
 * - Learning/Relearning: Again→step0(+1m) Hard→(+5m) Good→下一步或毕业 Easy→毕业
 * - Review: Again→lapse→relearning(step1,+10m)；其余按 FSRS 全量更新间隔
 */
import type {
  Card,
  CardState,
  RatingPreview,
  RatingPreviews,
  ReviewLog,
  ReviewRating,
  ReviewUndoSnapshot,
  ScheduleResult,
} from './types.js';
import { DAY_MS, MINUTE_MS, HOUR_MS, newId } from './util.js';

/** FSRS-5 标准 19 参数默认权重 */
export const FSRS5_DEFAULT_WEIGHTS: readonly number[] = [
  0.4072, 1.1829, 3.1262, 15.4722, // w0-w3: 初始稳定性 Again/Hard/Good/Easy
  7.2102, 0.5316, // w4-w5: 初始难度
  1.0651, 0.0234, // w6-w7: 难度线性更新 / 均值回归
  1.616, 0.1544, 1.0824, // w8-w10: 复习成功稳定性
  1.9813, 0.0953, 0.2975, 2.2042, // w11-w14: 遗忘后稳定性
  0.2407, 2.9466, // w15-w16: hard_penalty / easy_bonus
  0.5034, 0.6567, // w17-w18: 短期稳定性
];

export const FSRS_DECAY = -0.5;
export const FSRS_FACTOR = 19 / 81;

export const DEFAULT_DESIRED_RETENTION = 0.9;
export const MIN_STABILITY = 0.1;
export const MAX_STABILITY = 36_500;
export const MIN_DIFFICULTY = 1;
export const MAX_DIFFICULTY = 10;
export const MAX_INTERVAL_DAYS = 36_500;

/** 学习/重学步骤（分钟）：1m / 10m */
export const LEARNING_STEPS_MIN: readonly number[] = [1, 10];
/** 学习步骤内 Hard 的延迟（分钟）：1m/10m 的中点 */
const HARD_STEP_MIN = 5;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

// ---------- FSRS-5 记忆模型公式 ----------

/** 初始难度 D0(G) */
export function initialDifficulty(rating: ReviewRating, w: readonly number[] = FSRS5_DEFAULT_WEIGHTS): number {
  return clamp(w[4] - Math.exp(w[5] * (rating - 1)) + 1, MIN_DIFFICULTY, MAX_DIFFICULTY);
}

/** 初始稳定性 S0(G) */
export function initialStability(rating: ReviewRating, w: readonly number[] = FSRS5_DEFAULT_WEIGHTS): number {
  return clamp(w[rating - 1], MIN_STABILITY, MAX_STABILITY);
}

/** 难度更新：线性更新 + 向 D0(Easy) 均值回归 */
export function nextDifficulty(d: number, rating: ReviewRating, w: readonly number[] = FSRS5_DEFAULT_WEIGHTS): number {
  const linear = d - w[6] * (rating - 3);
  const reverted = w[7] * initialDifficulty(4, w) + (1 - w[7]) * linear;
  return clamp(reverted, MIN_DIFFICULTY, MAX_DIFFICULTY);
}

/** 复习成功（rating>=2）后的稳定性 */
export function nextStability(
  d: number,
  s: number,
  r: number,
  rating: ReviewRating,
  w: readonly number[] = FSRS5_DEFAULT_WEIGHTS
): number {
  const hardPenalty = rating === 2 ? w[15] : 1;
  const easyBonus = rating === 4 ? w[16] : 1;
  const next =
    s *
    (1 +
      Math.exp(w[8]) *
        (11 - d) *
        Math.pow(s, -w[9]) *
        (Math.exp((1 - r) * w[10]) - 1) *
        hardPenalty *
        easyBonus);
  return clamp(next, MIN_STABILITY, MAX_STABILITY);
}

/** 遗忘（Again）后的稳定性 */
export function postLapseStability(
  d: number,
  s: number,
  r: number,
  w: readonly number[] = FSRS5_DEFAULT_WEIGHTS
): number {
  const next = w[11] * Math.pow(d, -w[12]) * (Math.pow(s + 1, w[13]) - 1) * Math.exp((1 - r) * w[14]);
  return clamp(next, MIN_STABILITY, MAX_STABILITY);
}

/** 短期（学习步骤内）稳定性调整 */
export function shortTermStability(
  s: number,
  rating: ReviewRating,
  w: readonly number[] = FSRS5_DEFAULT_WEIGHTS
): number {
  return clamp(s * Math.exp(w[17] * (rating - 3) * w[18]), MIN_STABILITY, MAX_STABILITY);
}

/** 遗忘曲线：可提取性 R(t,S) */
export function retrievability(elapsedDays: number, s: number): number {
  if (s <= 0) return 0;
  const t = Math.max(0, elapsedDays);
  return clamp(Math.pow(1 + (FSRS_FACTOR * t) / s, FSRS_DECAY), 0, 1);
}

/** 目标保留率下的复习间隔（天） */
export function intervalForRetention(s: number, retention: number): number {
  const r = clamp(retention, 0.7, 0.99);
  const interval = (s / FSRS_FACTOR) * (Math.pow(r, 1 / FSRS_DECAY) - 1);
  return clamp(Math.round(interval), 1, MAX_INTERVAL_DAYS);
}

// ---------- 间隔展示文本 ----------

/** 间隔毫秒差 → '1m' / '6m' / '5h' / '1d' / '4d' / '1.2mo' */
export function formatIntervalMs(deltaMs: number): string {
  if (deltaMs < HOUR_MS) return `${Math.max(1, Math.round(deltaMs / MINUTE_MS))}m`;
  if (deltaMs < DAY_MS) return `${Math.max(1, Math.round(deltaMs / HOUR_MS))}h`;
  const days = deltaMs / DAY_MS;
  if (days < 31) return `${Math.max(1, Math.round(days))}d`;
  return `${(days / 30.44).toFixed(1)}mo`;
}

// ---------- 调度状态机 ----------

function stepDelayMin(step: number, rating: ReviewRating): number {
  if (rating === 1) return LEARNING_STEPS_MIN[0];
  if (rating === 2) return HARD_STEP_MIN;
  return LEARNING_STEPS_MIN[Math.min(step, LEARNING_STEPS_MIN.length - 1)];
}

/**
 * 单卡调度：按评分推进状态机并生成日志与撤销快照。
 * 全程确定性（无 fuzz），nowMs 显式注入便于测试。
 */
export function scheduleCard(
  card: Card,
  rating: ReviewRating,
  nowMs: number,
  desiredRetention: number = DEFAULT_DESIRED_RETENTION
): ScheduleResult {
  const before: Card = JSON.parse(JSON.stringify(card));
  const next: Card = { ...card, updatedAt: nowMs };
  const elapsedMs = nowMs - (card.lastReview ?? card.createdAt);
  const stateBefore = card.state;

  const isFirst = card.reps === 0 && card.state === 'new';
  let stabilityBefore = card.stability;
  let difficultyBefore = card.difficulty;

  // 记忆状态更新
  let stability: number;
  let difficulty: number;
  if (isFirst) {
    stability = initialStability(rating);
    difficulty = initialDifficulty(rating);
  } else if (card.state === 'review') {
    const elapsedDays = elapsedMs / DAY_MS;
    const r = retrievability(elapsedDays, card.stability);
    difficulty = nextDifficulty(card.difficulty, rating);
    stability =
      rating === 1
        ? postLapseStability(card.difficulty, card.stability, r)
        : nextStability(card.difficulty, card.stability, r, rating);
  } else {
    // learning / relearning 短期步骤：短期稳定性 + 难度更新
    difficulty = nextDifficulty(card.difficulty, rating);
    stability = shortTermStability(card.stability, rating);
  }

  // 状态机推进
  let stateAfter: CardState;
  if (card.state === 'new') {
    if (rating === 4) {
      // 立即毕业
      const interval = intervalForRetention(stability, desiredRetention);
      Object.assign(next, {
        state: 'review',
        due: nowMs + interval * DAY_MS,
        intervalDays: interval,
        step: undefined,
      });
    } else {
      // Again→step0(+1m) Hard→step0(+5m) Good→step1(+10m)
      const step = rating === 3 ? 1 : 0;
      const delayMin = rating === 3 ? LEARNING_STEPS_MIN[1] : stepDelayMin(0, rating);
      Object.assign(next, {
        state: 'learning',
        step,
        due: nowMs + delayMin * MINUTE_MS,
        intervalDays: 0,
      });
    }
    stateAfter = next.state;
  } else if (card.state === 'learning' || card.state === 'relearning') {
    const step = card.step ?? 0;
    if (rating === 1) {
      Object.assign(next, {
        state: card.state === 'relearning' ? 'relearning' : 'learning',
        step: 0,
        due: nowMs + LEARNING_STEPS_MIN[0] * MINUTE_MS,
        intervalDays: 0,
      });
    } else if (rating === 2) {
      Object.assign(next, {
        due: nowMs + HARD_STEP_MIN * MINUTE_MS,
        intervalDays: 0,
      });
    } else if (rating === 3 && step + 1 < LEARNING_STEPS_MIN.length) {
      Object.assign(next, {
        step: step + 1,
        due: nowMs + LEARNING_STEPS_MIN[step + 1] * MINUTE_MS,
        intervalDays: 0,
      });
    } else {
      // Good 到最后一步 / Easy：毕业
      const interval = intervalForRetention(stability, desiredRetention);
      Object.assign(next, {
        state: 'review',
        due: nowMs + interval * DAY_MS,
        intervalDays: interval,
        step: undefined,
      });
    }
    stateAfter = next.state;
  } else {
    // review 状态
    if (rating === 1) {
      Object.assign(next, {
        state: 'relearning',
        step: 1,
        due: nowMs + LEARNING_STEPS_MIN[1] * MINUTE_MS,
        intervalDays: 0,
        lapses: card.lapses + 1,
      });
    } else {
      const interval = intervalForRetention(stability, desiredRetention);
      Object.assign(next, {
        state: 'review',
        due: nowMs + interval * DAY_MS,
        intervalDays: interval,
        step: undefined,
      });
    }
    stateAfter = next.state;
  }

  next.stability = Math.round(stability * 10_000) / 10_000;
  next.difficulty = Math.round(difficulty * 10_000) / 10_000;
  next.reps = card.reps + 1;
  next.lastReview = nowMs;

  if (isFirst) {
    stabilityBefore = 0;
    difficultyBefore = 0;
  }

  const log: ReviewLog = {
    id: newId('revlog'),
    cardId: card.id,
    noteId: card.noteId,
    deckId: card.deckId,
    rating,
    ts: nowMs,
    stateBefore,
    stateAfter,
    stabilityBefore,
    stabilityAfter: next.stability,
    intervalDays: next.intervalDays,
    elapsedMs: Math.max(0, elapsedMs),
  };
  const snapshot: ReviewUndoSnapshot = { card: before, logId: log.id };
  return { nextCard: next, log, snapshot };
}

/** 四档评分预览（不动原卡） */
export function previewRatings(
  card: Card,
  nowMs: number,
  desiredRetention: number = DEFAULT_DESIRED_RETENTION
): RatingPreviews {
  const previews = {} as RatingPreviews;
  for (const rating of [1, 2, 3, 4] as ReviewRating[]) {
    const { nextCard } = scheduleCard(card, rating, nowMs, desiredRetention);
    previews[rating] = {
      intervalText: formatIntervalMs(Math.max(MINUTE_MS, nextCard.due - nowMs)),
      nextDue: nextCard.due,
      nextState: nextCard.state,
    };
  }
  return previews;
}

/** 构造新卡（不落库的纯工厂） */
export function createCard(input: {
  id: string;
  noteId: string;
  deckId: string;
  ord: number;
  createdAt: number;
}): Card {
  return {
    id: input.id,
    noteId: input.noteId,
    deckId: input.deckId,
    ord: input.ord,
    state: 'new',
    due: input.createdAt,
    intervalDays: 0,
    stability: 0,
    difficulty: 0,
    reps: 0,
    lapses: 0,
    suspended: false,
    flag: 0,
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
  };
}
