import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  BASIC_MODEL,
  BASIC_REVERSED_MODEL,
  CLOZE_MODEL,
  FSRS5_DEFAULT_WEIGHTS,
  LEARNING_STEPS_MIN,
  DAY_MS,
  MINUTE_MS,
  createCard,
  createDemoData,
  expandCardOrds,
  initialDifficulty,
  initialStability,
  makeQueryContext,
  mdLiteToHtml,
  parseQuery,
  matchesQuery,
  previewRatings,
  renderCardSide,
  scheduleCard,
} from '../src/index.js';
import type { Card, Note } from '../src/index.js';

const NOW = Date.UTC(2026, 0, 10, 8, 0, 0); // 2026-01-10 08:00Z（固定基准）

function fakeNote(fields: Record<string, string>, modelId = 'cloze'): Note {
  return {
    id: 'n1',
    modelId,
    deckId: 'd1',
    fields,
    tags: ['math'],
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function newCard(): Card {
  return createCard({ id: 'c1', noteId: 'n1', deckId: 'd1', ord: 0, createdAt: NOW });
}

describe('FSRS-5 基础公式', () => {
  it('初始稳定性 S0(G) = w[G-1]', () => {
    assert.ok(Math.abs(initialStability(1) - FSRS5_DEFAULT_WEIGHTS[0]) < 1e-9);
    assert.ok(Math.abs(initialStability(4) - FSRS5_DEFAULT_WEIGHTS[3]) < 1e-9);
  });

  it('初始难度落在 [1,10] 且 Again 最难、Easy 最易', () => {
    const d1 = initialDifficulty(1);
    const d4 = initialDifficulty(4);
    assert.ok(d1 >= 1 && d1 <= 10);
    assert.ok(d4 >= 1 && d4 <= 10);
    assert.ok(d1 > d4);
  });
});

describe('FSRS-5 调度状态机：New → Learning → Review → Lapse → Relearning', () => {
  it('新卡四档评分进入学习步骤或直接毕业', () => {
    const again = scheduleCard(newCard(), 1, NOW);
    assert.strictEqual(again.nextCard.state, 'learning');
    assert.strictEqual(again.nextCard.step, 0);
    assert.strictEqual(again.nextCard.due - NOW, LEARNING_STEPS_MIN[0] * MINUTE_MS);
    assert.strictEqual(again.log.stateBefore, 'new');
    assert.strictEqual(again.log.stateAfter, 'learning');
    assert.ok(Math.abs(again.nextCard.stability - FSRS5_DEFAULT_WEIGHTS[0]) < 1e-6);

    const good = scheduleCard(newCard(), 3, NOW);
    assert.strictEqual(good.nextCard.state, 'learning');
    assert.strictEqual(good.nextCard.step, 1);
    assert.strictEqual(good.nextCard.due - NOW, LEARNING_STEPS_MIN[1] * MINUTE_MS);

    const easy = scheduleCard(newCard(), 4, NOW);
    assert.strictEqual(easy.nextCard.state, 'review');
    // Easy(S0=15.47, r=0.9) 间隔 ≈ 15 天
    assert.strictEqual(easy.nextCard.intervalDays, 15);
    assert.ok(easy.nextCard.due > NOW + 14 * DAY_MS);
  });

  it('Learning：Good 毕业进入 Review，间隔来自稳定性', () => {
    let card = scheduleCard(newCard(), 3, NOW).nextCard; // Good → step1 (+10m)
    assert.strictEqual(card.state, 'learning');
    const t1 = NOW + 10 * MINUTE_MS;
    card = { ...card, due: t1 };
    const graduated = scheduleCard(card, 3, t1); // step1 Good → 毕业
    assert.strictEqual(graduated.nextCard.state, 'review');
    assert.strictEqual(graduated.nextCard.step, undefined);
    // 稳定性仍是首轮 Good 的 S0=3.126 → 间隔 3 天
    assert.strictEqual(graduated.nextCard.intervalDays, 3);
    assert.strictEqual(graduated.nextCard.due - t1, 3 * DAY_MS);
    assert.strictEqual(graduated.nextCard.reps, 2);
  });

  it('Review：Good 增长稳定性；Again 遗忘进入 Relearning', () => {
    let card = scheduleCard(newCard(), 3, NOW).nextCard;
    card = scheduleCard(card, 3, NOW + 10 * MINUTE_MS).nextCard; // 毕业 → review, 3d
    assert.strictEqual(card.state, 'review');

    const t2 = card.due; // 到期再复习
    const good = scheduleCard(card, 3, t2);
    assert.strictEqual(good.nextCard.state, 'review');
    assert.ok(good.nextCard.stability > card.stability, 'Good 应增长稳定性');
    assert.ok(good.nextCard.intervalDays > 3, '间隔应大于上轮');

    const lapse = scheduleCard(card, 1, t2);
    assert.strictEqual(lapse.nextCard.state, 'relearning');
    assert.strictEqual(lapse.nextCard.lapses, 1);
    assert.ok(lapse.nextCard.stability < card.stability, '遗忘后稳定性应下降');
    assert.strictEqual(lapse.nextCard.due - t2, LEARNING_STEPS_MIN[1] * MINUTE_MS);
    assert.strictEqual(lapse.nextCard.step, 1);

    // Relearning Good → 毕业回 Review，间隔至少 1 天
    const t3 = lapse.nextCard.due;
    const recovered = scheduleCard(lapse.nextCard, 3, t3);
    assert.strictEqual(recovered.nextCard.state, 'review');
    assert.ok(recovered.nextCard.intervalDays >= 1);
  });

  it('Learning 步骤内 Hard 保持学习态并延期 5 分钟', () => {
    let card = scheduleCard(newCard(), 1, NOW).nextCard; // Again → step0 +1m
    const t1 = card.due;
    const hard = scheduleCard(card, 2, t1);
    assert.strictEqual(hard.nextCard.state, 'learning');
    assert.strictEqual(hard.nextCard.due - t1, 5 * MINUTE_MS);
  });

  it('确定性：无 fuzz，同输入同输出', () => {
    const a = scheduleCard(newCard(), 3, NOW);
    const b = scheduleCard(newCard(), 3, NOW);
    assert.deepStrictEqual(a.nextCard, b.nextCard);
  });
});

describe('间隔预览 previewRatings', () => {
  it('新卡预览四档间隔文本', () => {
    const previews = previewRatings(newCard(), NOW);
    assert.strictEqual(previews[1].intervalText, '1m');
    assert.strictEqual(previews[2].intervalText, '5m');
    assert.strictEqual(previews[3].intervalText, '10m');
    assert.strictEqual(previews[4].intervalText, '15d');
    assert.strictEqual(previews[1].nextState, 'learning');
    assert.strictEqual(previews[4].nextState, 'review');
  });

  it('到期复习卡预览：Again 分钟级、其余天级', () => {
    let card = scheduleCard(newCard(), 3, NOW).nextCard;
    card = scheduleCard(card, 3, NOW + 10 * MINUTE_MS).nextCard; // review, 3d, S≈3.13
    const t = card.due;
    const previews = previewRatings(card, t);
    assert.strictEqual(previews[1].intervalText, '10m'); // 重学步骤
    assert.strictEqual(previews[1].nextState, 'relearning');
    for (const rating of [2, 3, 4] as const) {
      assert.ok(/^\d+d$|^\d+\.\d+mo$/.test(previews[rating].intervalText), `${rating}: ${previews[rating].intervalText}`);
      assert.strictEqual(previews[rating].nextState, 'review');
    }
    // Easy 间隔 >= Good 间隔 >= Hard 间隔
    const daysOf = (r: 2 | 3 | 4): number => previews[r].nextDue - t;
    assert.ok(daysOf(4) >= daysOf(3) && daysOf(3) >= daysOf(2));
  });
});

describe('撤销快照', () => {
  it('snapshot 保存答题前完整卡片，可整体还原', () => {
    const card = scheduleCard(newCard(), 3, NOW).nextCard;
    card.state = 'review';
    card.stability = 5.5;
    card.due = NOW + 30 * DAY_MS;
    const { nextCard, snapshot, log } = scheduleCard(card, 1, NOW + DAY_MS);
    assert.strictEqual(snapshot.logId, log.id);
    assert.deepStrictEqual(snapshot.card, card);
    // undo 语义：以 snapshot.card 还原即回到答题前
    assert.strictEqual(snapshot.card.state, 'review');
    assert.strictEqual(nextCard.lapses, 1);
    assert.strictEqual(snapshot.card.lapses, 0);
  });
});

describe('模板与 Cloze 引擎', () => {
  it('basic → [0]；basic-reversed → [0,1]（背面为空时跳过 ord1）', () => {
    assert.deepStrictEqual(expandCardOrds(BASIC_MODEL, { Front: 'Q', Back: 'A' }), [0]);
    assert.deepStrictEqual(
      expandCardOrds(BASIC_REVERSED_MODEL, { Front: 'Q', Back: 'A' }),
      [0, 1]
    );
    assert.deepStrictEqual(
      expandCardOrds(BASIC_REVERSED_MODEL, { Front: 'Q', Back: '' }),
      [0]
    );
  });

  it('cloze 序号去重升序展开', () => {
    const fields = {
      Text: '{{c3::X}} and {{c1::Y::hint}} plus {{c1::Z}}',
      Extra: '',
    };
    assert.deepStrictEqual(expandCardOrds(CLOZE_MODEL, fields), [1, 3]);
    assert.deepStrictEqual(expandCardOrds(CLOZE_MODEL, { Text: 'no cloze', Extra: '' }), []);
  });

  it('cloze 正面：目标空位带提示，其余揭示；背面：目标高亮揭示', () => {
    const n = fakeNote({
      Text: '{{c1::alpha::首字母}} 比 {{c2::beta}} 更早',
      Extra: '希腊字母表',
    });
    const front1 = renderCardSide(n, CLOZE_MODEL, 1, 'front');
    assert.ok(front1.includes('<span class="cloze-blank">[首字母]</span>'));
    assert.ok(front1.includes('beta'));
    assert.ok(!front1.includes('alpha'));

    const front2 = renderCardSide(n, CLOZE_MODEL, 2, 'front');
    assert.ok(front2.includes('<span class="cloze-blank">[…]</span>'));
    assert.ok(front2.includes('alpha'));

    const back1 = renderCardSide(n, CLOZE_MODEL, 1, 'back');
    assert.ok(back1.includes('<span class="cloze-reveal">alpha</span>'));
    assert.ok(back1.includes('希腊字母表'));
  });

  it('mdLite：粗体/斜体/行内码/代码块/公式/分割线', () => {
    const html = mdLiteToHtml('**bold** and *it* and `x=1`\n\n---\n\n$a^2$\n```ts\nlet a=1;\n```');
    assert.ok(html.includes('<strong>bold</strong>'));
    assert.ok(html.includes('<em>it</em>'));
    assert.ok(html.includes('<code class="uc-code-inline">x=1</code>'));
    assert.ok(html.includes('<hr class="uc-divider">'));
    assert.ok(html.includes('<span class="uc-math">'));
    assert.ok(html.includes('a^2')); // KaTeX annotation 保留原始 TeX
    assert.ok(html.includes('<pre class="uc-code-block" data-lang="ts">'));
    assert.ok(html.includes('let a=1;'));
    // XSS 转义
    const escaped = mdLiteToHtml('<script>alert(1)</script>');
    assert.ok(!escaped.includes('<script>'));
    assert.ok(escaped.includes('&lt;script&gt;'));
  });

  it('basic-reversed ord1 正面取 Back 内容', () => {
    const n = fakeNote({ Front: 'HTTP 与 HTTPS 区别', Back: 'TLS 加密层' }, 'basic-reversed');
    const front1 = renderCardSide(n, BASIC_REVERSED_MODEL, 1, 'front');
    assert.ok(front1.includes('TLS 加密层'));
    const back1 = renderCardSide(n, BASIC_REVERSED_MODEL, 1, 'back');
    assert.ok(back1.includes('HTTP 与 HTTPS 区别'));
  });

  it('自定义模板：{{FrontSide}} 与 {{#Field}} 条件块渲染', () => {
    const customModel = {
      id: 'custom-vocab',
      name: 'Custom Vocab',
      type: 'standard' as const,
      fields: ['Word', 'Meaning', 'Example'],
      templates: [
        {
          name: 'Card 1',
          front: '{{Word}}',
          back: '{{FrontSide}}\n\n---\n\n{{Meaning}}{{#Example}}\n\nExample: {{Example}}{{/Example}}',
        },
      ],
    };
    const withEx = fakeNote({ Word: 'ephemeral', Meaning: 'short-lived', Example: 'ephemeral beauty' }, 'custom-vocab');
    const backWithEx = renderCardSide(withEx, customModel, 0, 'back');
    assert.ok(backWithEx.includes('ephemeral'));
    assert.ok(backWithEx.includes('short-lived'));
    assert.ok(backWithEx.includes('Example: ephemeral beauty'));

    const noEx = fakeNote({ Word: 'ephemeral', Meaning: 'short-lived', Example: '' }, 'custom-vocab');
    const backNoEx = renderCardSide(noEx, customModel, 0, 'back');
    assert.ok(backNoEx.includes('short-lived'));
    assert.ok(!backNoEx.includes('Example:'));
  });
});

describe('KaTeX MathML 公式渲染', () => {
  it('$…$ 行内公式 → 原生 MathML（分数/根号/annotation 保 TeX 原文）', () => {
    const html = mdLiteToHtml('结果 $\\frac{a}{b} + \\sqrt{2}$ 成立');
    assert.ok(html.includes('<span class="uc-math">'));
    assert.ok(html.includes('<math xmlns="http://www.w3.org/1998/Math/MathML">'));
    assert.ok(html.includes('<mfrac>'));
    assert.ok(html.includes('<msqrt>'));
    assert.ok(html.includes('<annotation encoding="application/x-tex">'));
    assert.ok(html.includes('\\frac{a}{b} + \\sqrt{2}'));
    assert.ok(!html.includes('$'), '定界符不应残留在输出中');
  });

  it('$$…$$ 块级公式（含跨行）→ uc-math-block + display="block"', () => {
    const html = mdLiteToHtml('前文\n$$\n\\int_0^1 x\\,dx = \\frac{1}{2}\n$$\n后文');
    assert.ok(html.includes('<div class="uc-math-block">'));
    assert.ok(html.includes('display="block"'));
    assert.ok(html.includes('<msubsup>'));
    assert.ok(html.includes('<mo>∫</mo>'));
    assert.ok(html.includes('<p>前文</p>'));
    assert.ok(html.includes('<p>后文</p>'), '块级公式不应吞并前后段落');
    assert.ok(!html.includes('$$'));
  });

  it('\\(…\\) 行内与 \\[…\\] 块级定界符同样支持', () => {
    const inline = mdLiteToHtml('欧拉 \\(e^{i\\pi}=-1\\) 公式');
    assert.ok(inline.includes('<span class="uc-math">'));
    assert.ok(inline.includes('<msup>'));
    const block = mdLiteToHtml('\\[\\sum_{k=1}^{n} k\\]');
    assert.ok(block.includes('<div class="uc-math-block">'));
    assert.ok(block.includes('<munderover>'));
  });

  it('Cloze 内嵌公式：正面揭示位与背面高亮位均渲染 MathML', () => {
    const n = fakeNote({ Text: '{{c1::$x^2$}} 与 {{c2::$y^3$}} 比较', Extra: '参见 $z^4$' });
    const front1 = renderCardSide(n, CLOZE_MODEL, 1, 'front');
    // c1 为目标序号：正面变空位；c2 非目标：平铺揭示，内嵌公式须已渲染为 MathML
    assert.ok(front1.includes('<span class="cloze-blank">[…]</span>'));
    assert.ok(front1.includes('<span class="uc-math">'));
    assert.ok(front1.includes('<msup>'));
    assert.ok(front1.includes('y^3'));
    const back1 = renderCardSide(n, CLOZE_MODEL, 1, 'back');
    assert.ok(back1.includes('<span class="cloze-reveal"><span class="uc-math">'));
    assert.ok(back1.includes('<math xmlns="http://www.w3.org/1998/Math/MathML">'));
    assert.ok(back1.includes('x^2'));
    // Extra 字段的行内公式同样渲染
    assert.ok(back1.includes('参见'));
    assert.ok(back1.includes('z^4'));
  });

  it('非法 TeX 不抛错：throwOnError:false 兜底渲染', () => {
    const html = mdLiteToHtml('$\\thisisnotacommand$');
    assert.ok(html.includes('<span class="uc-math">'));
    assert.ok(html.includes('<math xmlns="http://www.w3.org/1998/Math/MathML">'));
  });

  it('代码块内的 $ 不触发行内公式', () => {
    const html = mdLiteToHtml('```bash\necho $HOME $PATH\n```');
    assert.ok(html.includes('uc-code-block'));
    assert.ok(html.includes('$HOME $PATH'));
    assert.ok(!html.includes('uc-math'));
  });
});

describe('检索 DSL', () => {
  const nowMs = NOW;
  const mkCard = (over: Partial<Card>): Card => ({
    ...createCard({ id: 'x', noteId: 'nx', deckId: 'dx', ord: 0, createdAt: NOW }),
    ...over,
  });
  const baseNote = fakeNote({ Text: '欧拉公式', Extra: 'e^{i\\pi}' }, 'cloze');
  const rows = [
    {
      card: mkCard({}),
      note: { ...baseNote, id: 'a', tags: ['math', '数学::公式'] },
      deckName: '数学::公式推导',
      lectureNames: ['MATH101::Calculus', 'Shared::Core'],
    },
    {
      card: mkCard({ state: 'review', due: nowMs - 1000, stability: 5, intervalDays: 5, lastReview: nowMs - 6 * DAY_MS }),
      note: { ...baseNote, id: 'b', tags: ['cs'] },
      deckName: '核心概念::计算机',
      lectureNames: ['CS101::Systems'],
    },
    {
      card: mkCard({ suspended: true, lapses: 8 }),
      note: { ...baseNote, id: 'c', tags: ['math'] },
      deckName: '英语::高频词',
      lectureNames: [],
    },
  ];

  const hit = (query: string): number =>
    rows.filter((row) => {
      const tokens = parseQuery(query);
      return matchesQuery(makeQueryContext(row.card, row.note, row.deckName, nowMs, row.lectureNames), tokens);
    }).length;

  it('deck: 前缀层级匹配与引号值', () => {
    assert.strictEqual(hit('deck:数学'), 1);
    assert.strictEqual(hit('deck:"数学::公式推导"'), 1);
    assert.strictEqual(hit('deck:核心概念'), 1);
    assert.strictEqual(hit('deck:不存在'), 0);
  });

  it('lecture: 前缀层级匹配、引号与否定', () => {
    assert.strictEqual(hit('lecture:MATH101'), 1);
    assert.strictEqual(hit('lecture:"MATH101::Calculus"'), 1);
    assert.strictEqual(hit('lecture:Shared'), 1);
    assert.strictEqual(hit('lecture:CS101'), 1);
    assert.strictEqual(hit('-lecture:MATH101'), 2);
    assert.strictEqual(hit('lecture:Missing'), 0);
  });

  it('tag: 匹配与层级前缀', () => {
    assert.strictEqual(hit('tag:cs'), 1);
    assert.strictEqual(hit('tag:math'), 2); // 行 a 与行 c
    assert.strictEqual(hit('tag:数学'), 1); // 行 a 的 数学::公式 子标签前缀命中
  });

  it('is: 状态谓词', () => {
    assert.strictEqual(hit('is:new'), 2);
    assert.strictEqual(hit('is:review'), 1);
    assert.strictEqual(hit('is:due'), 1);
    assert.strictEqual(hit('is:suspended'), 1);
    assert.strictEqual(hit('is:leech'), 1);
  });

  it('否定与裸文本', () => {
    assert.strictEqual(hit('-is:suspended'), 2);
    assert.strictEqual(hit('is:new -deck:英语'), 1);
    assert.strictEqual(hit('欧拉'), 3);
    assert.strictEqual(hit('欧拉 is:due'), 1);
  });

  it('flag: 谓词', () => {
    const flagged = mkCard({ flag: 1 });
    const tokens = parseQuery('flag:1');
    assert.ok(matchesQuery(makeQueryContext(flagged, baseNote, 'x', nowMs), tokens));
    const none = parseQuery('flag:0');
    assert.ok(matchesQuery(makeQueryContext(mkCard({}), baseNote, 'x', nowMs), none));
  });
});

describe('演示数据', () => {
  it('createDemoData：3 牌组 / 8 笔记 / 全部卡片可定位牌组', () => {
    const demo = createDemoData(NOW);
    assert.strictEqual(demo.decks.length, 3);
    assert.strictEqual(demo.notes.length, 8);
    const deckIds = new Set(demo.decks.map((d) => d.id));
    assert.ok(demo.cards.length >= 8);
    for (const card of demo.cards) assert.ok(deckIds.has(card.deckId));
    // 队列形态：含新卡 / 学习中 / 到期复习
    assert.ok(demo.cards.some((c) => c.state === 'new'));
    assert.ok(demo.cards.some((c) => c.state === 'learning' && c.due <= NOW));
    assert.ok(demo.cards.some((c) => c.state === 'review' && c.due <= NOW));
    // 模型三类齐全
    const modelIds = new Set(demo.notes.map((n) => n.modelId));
    assert.ok(modelIds.has('basic') && modelIds.has('basic-reversed') && modelIds.has('cloze'));
  });
});
