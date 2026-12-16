/**
 * @uni/unicards - 领域模型类型（对标 Anki 的 Deck / NoteType / Note / Card / ReviewLog）
 *
 * 纯类型与少量常量，零运行时依赖、零 DOM/Node API。
 */

/** 牌组（支持 `Parent::Child` 层级名，层级由名称前缀表达） */
export interface Deck {
  id: string;
  /** 完整层级名，如 "英语::词汇" */
  name: string;
  /** 每日新卡上限 */
  dailyNewLimit: number;
  /** 每日复习上限 */
  dailyReviewLimit: number;
  /** 期望保留率（FSRS 目标保留率），默认 0.9 */
  desiredRetention: number;
  createdAt: number;
  updatedAt: number;
}

/** 讲义/课程单元（M:N 组织主单元，支持 `Parent::Child` 层级名） */
export interface Lecture {
  id: string;
  /** 完整层级名，如 "CS101::L1" */
  name: string;
  description: string;
  /** 可选源指针（vault:// / unimap:// / ptr:...） */
  sourcePointer?: string;
  /** 每日新卡上限 */
  dailyNewLimit: number;
  /** 每日复习上限 */
  dailyReviewLimit: number;
  /** 期望保留率（FSRS 目标保留率），默认 0.9 */
  desiredRetention: number;
  createdAt: number;
  updatedAt: number;
}

/** 笔记类型模板中的卡片模板（front/back 均为模板字符串） */
export interface CardTemplate {
  name?: string;
  front: string;
  back: string;
}

/** 笔记类型（Anki 的 NoteType / 模板） */
export interface NoteType {
  /** 内置预设 id：basic / basic-reversed / cloze，或自定义 id */
  id: string;
  /** 展示名，如 "Basic (and reversed)" */
  name: string;
  /** standard：按模板逐序号出卡；cloze：按 {{cN::}} 序号出卡 */
  type: 'standard' | 'cloze';
  /** 字段名列表（有序），如 ["Front","Back"] 或 ["Text","Extra"] */
  fields: string[];
  /** 卡片模板（standard 类型有效；每项对应一个 ord） */
  templates: CardTemplate[];
  /** 可选自定义卡片样式 CSS */
  css?: string;
}

/** 笔记：一条知识内容，按 NoteType 展开为一张或多张 Card */
export interface Note {
  id: string;
  modelId: string;
  deckId: string;
  /** 字段名 → 字段值（纯文本，支持轻量 Markdown 与 Cloze 标记） */
  fields: Record<string, string>;
  tags: string[];
  /** 可选源指针：指向知识来源（vault 路径 / unimap:// URI 等） */
  sourcePointer?: string;
  createdAt: number;
  updatedAt: number;
}

export type CardState = 'new' | 'learning' | 'review' | 'relearning';

/** 卡片：调度原子单位（一条 Note 的一个序号出卡） */
export interface Card {
  id: string;
  noteId: string;
  deckId: string;
  /** 卡片模板序号（standard）或 Cloze cN 序号（cloze） */
  ord: number;
  state: CardState;
  /** 到期时间（ms epoch；learning 步骤分钟级，review 天级） */
  due: number;
  /** 当前复习间隔（天；learning 阶段为 0） */
  intervalDays: number;
  /** FSRS 记忆稳定性（天） */
  stability: number;
  /** FSRS 难度 [1,10] */
  difficulty: number;
  reps: number;
  lapses: number;
  lastReview?: number;
  /** 学习/重学步骤索引（LEARNING_STEPS_MIN / 同一状态机） */
  step?: number;
  suspended: boolean;
  /** 埋藏至该本地日期（YYYYMMDD 整数）；当日不进入队列 */
  buriedUntil?: number;
  /** 旗帜标记 0-7（0 = 无） */
  flag: number;
  createdAt: number;
  updatedAt: number;
}

/** 复习评分：1=Again(重来) 2=Hard(困难) 3=Good(良好) 4=Easy(简单) */
export type ReviewRating = 1 | 2 | 3 | 4;

/** 复习日志（revlog 一条记录） */
export interface ReviewLog {
  id: string;
  cardId: string;
  noteId: string;
  deckId: string;
  rating: ReviewRating;
  ts: number;
  stateBefore: CardState;
  stateAfter: CardState;
  stabilityBefore: number;
  stabilityAfter: number;
  /** 本次作答后的间隔（天；learning 步骤为 0） */
  intervalDays: number;
  /** 距上次复习的毫秒数 */
  elapsedMs: number;
}

/** 撤销快照：保存答题前的完整卡片状态 + 日志 id，undo 时整体还原并移除该条 revlog */
export interface ReviewUndoSnapshot {
  card: Card;
  logId: string;
}

/** 单个评分的调度预览 */
export interface RatingPreview {
  /** 间隔展示文本：'1m' / '6m' / '1d' / '4d' / '1.2mo' */
  intervalText: string;
  nextDue: number;
  nextState: CardState;
}

/** 四档评分预览 */
export type RatingPreviews = Record<ReviewRating, RatingPreview>;

/** scheduleCard 一次调用的完整产物 */
export interface ScheduleResult {
  nextCard: Card;
  log: ReviewLog;
  snapshot: ReviewUndoSnapshot;
}
