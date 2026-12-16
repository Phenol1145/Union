/**
 * 纯前端中英文混合分词与词云字号缩放工具。
 *
 * - 支持中英文混合文本切分（英文按词边界，中文按虚词拆段后生成 2-4 字词组或 2-gram）
 * - 过滤中英文停用词、标点、纯数字与孤立单字
 * - 词频 -> 字号（11px..28px）、透明度（0.65..1.0）、字重（400..700）平滑映射
 */

import type { WordFrequency } from './types';

const EN_STOP_WORDS = new Set([
  'the', 'is', 'at', 'which', 'on', 'a', 'an', 'and', 'or', 'in', 'of', 'to', 'for',
  'with', 'by', 'from', 'as', 'it', 'its', 'be', 'are', 'was', 'were', 'been', 'being',
  'this', 'that', 'these', 'those', 'have', 'has', 'had', 'do', 'does', 'did', 'not',
  'no', 'but', 'if', 'then', 'else', 'when', 'where', 'how', 'what', 'who', 'why',
  'can', 'could', 'will', 'would', 'should', 'may', 'might', 'must', 'shall',
  'you', 'your', 'we', 'our', 'they', 'their', 'he', 'she', 'him', 'her', 'me', 'my',
  'so', 'up', 'out', 'into', 'over', 'after', 'before', 'about', 'than', 'also', 'just',
  'only', 'very', 'more', 'most', 'some', 'any', 'all', 'each', 'other', 'such', 'here',
  'there', 'true', 'false', 'null', 'undefined', 'nan', 'ok', 'yes', 'http', 'https',
]);

/** 中文多字停用词（高频虚词/代词/连词，不含领域实词） */
const ZH_STOP_WORDS = new Set([
  '一个', '一些', '一样', '一直', '一起', '一下', '已经', '可以', '可能', '没有', '自己',
  '这个', '那个', '这些', '那些', '什么', '怎么', '怎样', '如何', '为什么', '因为', '所以',
  '但是', '不过', '虽然', '如果', '然后', '或者', '以及', '而且', '并且', '同时', '此外',
  '不是', '就是', '还是', '只是', '都是', '也是', '这里', '那里', '现在', '目前', '当前',
  '时候', '进行', '通过', '使用', '需要', '应该', '能够', '开始', '完成', '继续', '部分',
  '我们', '你们', '他们', '它们', '大家', '自己', '彼此', '其中', '关于', '对于', '根据',
]);

/** 强虚词单字：用于将长中文句子切分为更有意义的短语片段 */
const ZH_SPLIT_CHAR_RE = /[的了在是和与或就都也很把被将对于着过吗呢吧啊呀哦嘛之而并但这那个们中所及为从向给让使由其各每某该此若如则即又仍再更最已正曾刚才只仅非无未别不没有我你他她它]/u;

const EN_TOKEN_RE = /[a-zA-Z][a-zA-Z0-9_-]{1,31}/g;
const CJK_RUN_RE = /[\u4e00-\u9fff]+/g;

export interface WordCloudTokenizeOptions {
  maxTerms?: number;
  monitoredWords?: string[];
}

/**
 * 中英文混合分词与词频统计：
 * - 若提供 monitoredWords，则按监控词列表大小写不敏感计数
 * - 否则自动提取英文词（>=2 字符）与中文有效词/2-gram，过滤停用词与纯数字
 */
export function tokenizeForWordCloud(
  texts: string[],
  options: WordCloudTokenizeOptions = {}
): WordFrequency[] {
  const maxTerms = Math.max(1, Math.min(200, options.maxTerms ?? 50));
  const corpus = (texts || []).filter(t => typeof t === 'string' && t.trim().length > 0);
  if (corpus.length === 0) return [];

  const counts = new Map<string, number>();

  if (options.monitoredWords && options.monitoredWords.length > 0) {
    const fullText = corpus.join(' ');
    for (const rawWord of options.monitoredWords) {
      const word = String(rawWord || '').trim();
      if (!word) continue;
      const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const match = fullText.match(new RegExp(escaped, 'gi'));
      if (match && match.length > 0) {
        counts.set(word, (counts.get(word) ?? 0) + match.length);
      }
    }
  } else {
    for (const text of corpus) {
      // 1. 英文与标识符分词
      const enMatches = text.match(EN_TOKEN_RE);
      if (enMatches) {
        for (const raw of enMatches) {
          const w = raw.replace(/^[_-]+|[_-]+$/g, '').toLowerCase();
          if (w.length < 2 || /^\d+$/.test(w) || EN_STOP_WORDS.has(w)) continue;
          counts.set(w, (counts.get(w) ?? 0) + 1);
        }
      }

      // 2. 中文连续片段分词（先按强虚词切分，短词保留，长段切 2-gram）
      const cjkRuns = text.match(CJK_RUN_RE);
      if (cjkRuns) {
        for (const run of cjkRuns) {
          if (run.length < 2) continue;
          const chunks = run.split(ZH_SPLIT_CHAR_RE).filter(c => c.length >= 2);
          for (const chunk of chunks) {
            if (chunk.length <= 4) {
              if (!ZH_STOP_WORDS.has(chunk)) {
                counts.set(chunk, (counts.get(chunk) ?? 0) + 1);
              }
            } else {
              // 超过 4 字的连续中文拆分为 2-gram，避免整句作为单个词条
              for (let i = 0; i <= chunk.length - 2; i++) {
                const bg = chunk.slice(i, i + 2);
                if (!ZH_STOP_WORDS.has(bg)) {
                  counts.set(bg, (counts.get(bg) ?? 0) + 1);
                }
              }
            }
          }
        }
      }
    }
  }

  return Array.from(counts.entries())
    .map(([text, value]) => ({ text, value }))
    .filter(item => item.value > 0)
    .sort((a, b) => (b.value - a.value) || a.text.localeCompare(b.text))
    .slice(0, maxTerms);
}

/**
 * 将词频平滑映射到字号（11px..28px）、透明度（0.65..1.0）与字重（400..700）。
 */
export function scaleWordCloudItem(
  value: number,
  minVal: number,
  maxVal: number
): { fontSize: number; opacity: number; fontWeight: number } {
  const safeMin = Number.isFinite(minVal) ? minVal : 1;
  const safeMax = Number.isFinite(maxVal) ? maxVal : safeMin;
  const ratio =
    safeMax <= safeMin
      ? 0.5
      : Math.max(0, Math.min(1, (value - safeMin) / (safeMax - safeMin)));
  const fontSize = Math.round((11 + ratio * 17) * 10) / 10; // 11px .. 28px
  const opacity = Math.round((0.65 + ratio * 0.35) * 100) / 100; // 0.65 .. 1.0
  const fontWeight = ratio >= 0.7 ? 700 : ratio >= 0.35 ? 600 : 400;
  return { fontSize, opacity, fontWeight };
}
