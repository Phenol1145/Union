import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  UniGateway,
  UniGatewayClient,
} from '../dist/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';
import { createUniAnkiStore, type UniAnkiStore } from '../dist/cards/index.js';

interface AnyRecord {
  [key: string]: any;
}

async function countTmpFiles(root: string): Promise<number> {
  let count = 0;
  async function walk(dir: string): Promise<void> {
    let entries: fsSync.Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.name.endsWith('.tmp')) count += 1;
    }
  }
  await walk(root);
  return count;
}

describe('UniEngine cards.* RPC：Unicards 间隔重复记忆卡', () => {
  let tmpRoot: string;
  let gateway: UniGateway;
  let client: UniGatewayClient;
  let store: UniAnkiStore;

  before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unicards-'));
    gateway = await UniGateway.createDefault({ vaultRoot: tmpRoot });
    mountThinClientNamespaces(gateway);
    client = UniGatewayClient.direct(gateway, { client: 'cards-test' });
    store = createUniAnkiStore(tmpRoot);
  });

  after(async () => {
    await store?.dispose();
    await gateway.dispose();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('空库：seedDemo 导入演示牌组与卡片，重复 seed 幂等', async () => {
    const first = await client.call<AnyRecord>('cards', 'seedDemo');
    assert.strictEqual(first.seeded, true);
    assert.strictEqual(first.addedDecks, 3);
    assert.ok(first.addedNotes >= 8);
    assert.ok(first.addedCards >= 8);

    const again = await client.call<AnyRecord>('cards', 'seedDemo');
    assert.strictEqual(again.seeded, false);
    assert.strictEqual(again.addedNotes, 0);
    assert.strictEqual(again.addedCards, 0);

    // 内置模型三类齐全
    const models = await client.call<AnyRecord[]>('cards', 'listModels');
    const ids = models.map((m) => m.id);
    assert.ok(ids.includes('basic') && ids.includes('basic-reversed') && ids.includes('cloze'));
  });

  it('listDecks：层级 rollup 计数（父牌组汇总子牌组）', async () => {
    // 在「核心概念」下建子牌组并放一张卡，父级 rollup 应包含它
    const parent = await client.call<AnyRecord>('cards', 'upsertDeck', {
      name: '父级',
    });
    const child = await client.call<AnyRecord>('cards', 'upsertDeck', {
      name: '父级::子级',
    });
    await client.call('cards', 'upsertNote', {
      modelId: 'basic',
      deckId: child.id,
      fields: { Front: '父级滚雪球测试', Back: 'rollup' },
      tags: ['测试'],
    });
    const decks = await client.call<AnyRecord[]>('cards', 'listDecks');
    const parentRow = decks.find((d) => d.id === parent.id);
    const childRow = decks.find((d) => d.id === child.id);
    assert.ok(parentRow && childRow);
    assert.strictEqual(childRow.totalCount, 1);
    assert.strictEqual(childRow.newCount, 1);
    assert.strictEqual(parentRow.totalCount, 1, '父牌组应 rollup 子牌组卡片');
    assert.strictEqual(parentRow.newCount, 1);

    // 演示牌组存在且计数>0
    const demo = decks.find((d) => d.name === '核心概念::计算机');
    assert.ok(demo, '演示牌组 核心概念::计算机 应存在');
    assert.ok(demo.totalCount >= 5);
  });

  it('upsertDeck：A::B::C 自动补齐祖先牌组、保留既有设置、拒绝空层级段', async () => {
    // 先建自定义限额的祖先
    const a = await client.call<AnyRecord>('cards', 'upsertDeck', {
      name: '祖先',
      dailyNewLimit: 5,
      dailyReviewLimit: 50,
      desiredRetention: 0.95,
    });
    // 直接创建三层深度的孙牌组 → A、A::B 应自动存在
    const leaf = await client.call<AnyRecord>('cards', 'upsertDeck', { name: '祖先::中间::叶子' });
    const decks = await client.call<AnyRecord[]>('cards', 'listDecks');
    const aRow = decks.find((d) => d.id === a.id);
    const bRow = decks.find((d) => d.name === '祖先::中间');
    const leafRow = decks.find((d) => d.id === leaf.id);
    assert.ok(bRow, '祖先::中间 应被自动补齐');
    assert.ok(aRow && leafRow);
    assert.strictEqual(aRow.dailyNewLimit, 5, '既有祖先 dailyNewLimit 保持不动');
    assert.strictEqual(aRow.dailyReviewLimit, 50);
    assert.strictEqual(aRow.desiredRetention, 0.95);
    assert.strictEqual(bRow.dailyNewLimit, 20, '自动补齐祖先使用默认限额');
    assert.strictEqual(leafRow.name, '祖先::中间::叶子');

    // 幂等：重复创建同名牌组不产生重复记录
    await client.call<AnyRecord>('cards', 'upsertDeck', { name: '祖先::中间::叶子' });
    const again = await client.call<AnyRecord[]>('cards', 'listDecks');
    assert.strictEqual(again.filter((d) => d.name === '祖先::中间').length, 1);
    assert.strictEqual(again.filter((d) => d.name === '祖先::中间::叶子').length, 1);

    // 名字清理：段前后空格被 trim
    const spaced = await client.call<AnyRecord>('cards', 'upsertDeck', { name: '  祖先 ::  带空格  ' });
    assert.strictEqual(spaced.name, '祖先::带空格');

    // rollup：往叶子放卡，A / A::B 汇总计数均包含它
    await client.call<AnyRecord>('cards', 'upsertNote', {
      modelId: 'basic',
      deckId: leaf.id,
      fields: { Front: '祖先滚雪球', Back: 'auto-ancestor' },
    });
    const rolled = await client.call<AnyRecord[]>('cards', 'listDecks');
    assert.strictEqual(rolled.find((d) => d.id === a.id)?.totalCount, 1, 'A rollup 叶子卡片');
    assert.strictEqual(rolled.find((d) => d.name === '祖先::中间')?.totalCount, 1, 'A::B rollup 叶子卡片');
    assert.strictEqual(rolled.find((d) => d.id === leaf.id)?.totalCount, 1);

    // 非法层级名：空段 → INVALID_PARAMS
    for (const bad of ['A::::B', '::A', 'A::', '::', 'A::  ::B']) {
      const res = await client.request('cards', 'upsertDeck', { name: bad });
      assert.strictEqual(res.ok, false, `非法牌组名 ${JSON.stringify(bad)} 应被拒绝`);
      assert.strictEqual(res.error?.code, 'INVALID_PARAMS');
    }
  });

  it('getQueue：到期学习/复习优先于新卡，附渲染与四档预览', async () => {
    const queue = await client.call<AnyRecord[]>('cards', 'getQueue', { limit: 30 });
    assert.ok(queue.length >= 5);
    const first = queue[0];
    assert.ok(first.note && first.deck && first.renderedFront && first.renderedBack);
    assert.ok(first.previews && first.previews['1'] && first.previews['4']);
    assert.ok(typeof first.previews['3'].intervalText === 'string');
    // 学习中卡片排最前（演示数据含 learning due 卡）
    assert.ok(['learning', 'relearning', 'review'].includes(first.card.state));

    // 指定牌组过滤
    const decks = await client.call<AnyRecord[]>('cards', 'listDecks');
    const cs = decks.find((d) => d.name === '核心概念::计算机');
    const scoped = await client.call<AnyRecord[]>('cards', 'getQueue', { deckId: cs.id });
    for (const item of scoped) assert.strictEqual(item.card.deckId, cs.id);
  });

  it('answer：推进调度 + revlog + 撤销栈；undo 精确还原并移除日志', async () => {
    const before = await client.call<AnyRecord>('cards', 'stats');
    const queue = await client.call<AnyRecord[]>('cards', 'getQueue', { limit: 1 });
    const target = queue[0];

    const answered = await client.call<AnyRecord>('cards', 'answer', {
      cardId: target.card.id,
      rating: 3,
    });
    assert.strictEqual(answered.card.reps, target.card.reps + 1);
    assert.strictEqual(answered.card.lastReview > 0, true);
    assert.ok(answered.deck && typeof answered.deck.totalCount === 'number');

    const midStats = await client.call<AnyRecord>('cards', 'stats');
    assert.strictEqual(midStats.todayReviewed, before.todayReviewed + 1);

    // undo 还原
    const undone = await client.call<AnyRecord>('cards', 'undo');
    assert.strictEqual(undone.restored, true);
    assert.strictEqual(undone.card.id, target.card.id);
    assert.deepStrictEqual(undone.card, target.card);
    const afterStats = await client.call<AnyRecord>('cards', 'stats');
    assert.strictEqual(afterStats.todayReviewed, before.todayReviewed);
  });

  it('FSRS 全链路：连续作答驱动 New→Learning→Review→Lapse→Relearning', async () => {
    const deck = await client.call<AnyRecord>('cards', 'upsertDeck', { name: '链路测试' });
    const { note } = await client.call<AnyRecord>('cards', 'upsertNote', {
      modelId: 'basic',
      deckId: deck.id,
      fields: { Front: '调度链路', Back: 'FSRS-5' },
    });
    let queue = await client.call<AnyRecord[]>('cards', 'getQueue', { deckId: deck.id });
    let cardId = queue[0].card.id;

    // Good → learning(step1)
    let res = await client.call<AnyRecord>('cards', 'answer', { cardId, rating: 3 });
    assert.strictEqual(res.card.state, 'learning');
    // Good → 毕业 review
    res = await client.call<AnyRecord>('cards', 'answer', { cardId, rating: 3 });
    assert.strictEqual(res.card.state, 'review');
    assert.ok(res.card.intervalDays >= 1);
    // Again → lapse → relearning
    res = await client.call<AnyRecord>('cards', 'answer', { cardId, rating: 1 });
    assert.strictEqual(res.card.state, 'relearning');
    assert.strictEqual(res.card.lapses, 1);
    // Good → 回到 review
    res = await client.call<AnyRecord>('cards', 'answer', { cardId, rating: 3 });
    assert.strictEqual(res.card.state, 'review');

    // leech：8 次 lapse 后 is:leech 命中
    for (let i = 0; i < 7; i += 1) {
      await client.call<AnyRecord>('cards', 'answer', { cardId, rating: 1 });
      await client.call<AnyRecord>('cards', 'answer', { cardId, rating: 3 });
    }
    const leeches = await client.call<AnyRecord[]>('cards', 'listCards', { query: 'is:leech' });
    assert.ok(leeches.some((row) => row.card.id === cardId), '8 次 lapse 后应命中 is:leech');
  });

  it('upsertNote 调和卡片：新增/删除序号、幸存卡保留调度', async () => {
    const deck = await client.call<AnyRecord>('cards', 'upsertDeck', { name: '调和测试' });
    const created = await client.call<AnyRecord>('cards', 'upsertNote', {
      modelId: 'cloze',
      deckId: deck.id,
      fields: { Text: '{{c1::甲}} 与 {{c2::乙}}', Extra: '' },
    });
    assert.strictEqual(created.cards.length, 2);

    // 答题推进 c1（幸存卡应有调度历史）
    await client.call<AnyRecord>('cards', 'answer', { cardId: created.cards[0].id, rating: 3 });
    const progressed = created.cards[0].id;

    // 编辑：删掉 c2、新增 c3
    const edited = await client.call<AnyRecord>('cards', 'upsertNote', {
      id: created.note.id,
      modelId: 'cloze',
      deckId: deck.id,
      fields: { Text: '{{c1::甲}} 与 {{c3::丙}}', Extra: '' },
    });
    const ords = edited.cards.map((c: AnyRecord) => c.ord).sort();
    assert.deepStrictEqual(ords, [1, 3]);
    const survivor = edited.cards.find((c: AnyRecord) => c.id === progressed);
    assert.ok(survivor, '幸存卡保留');
    assert.strictEqual(survivor.reps, 1, '幸存卡调度参数保留');
    const removed = edited.cards.find((c: AnyRecord) => c.ord === 2);
    assert.strictEqual(removed, undefined);
  });

  it('listCards 检索 DSL：deck: / tag: / is:due / -is:suspended / 裸文本', async () => {
    const all = await client.call<AnyRecord[]>('cards', 'listCards', { limit: 500 });
    assert.ok(all.length >= 10);

    const due = await client.call<AnyRecord[]>('cards', 'listCards', { query: 'is:due' });
    for (const row of due) {
      assert.ok(row.card.state !== 'new');
      assert.ok(row.card.due <= Date.now());
    }

    const notSuspended = await client.call<AnyRecord[]>('cards', 'listCards', { query: '-is:suspended' });
    assert.strictEqual(notSuspended.length, all.filter((r) => !r.card.suspended).length);

    const byDeck = await client.call<AnyRecord[]>('cards', 'listCards', { query: 'deck:英语' });
    for (const row of byDeck) assert.ok(row.deckName.startsWith('英语'));

    const byText = await client.call<AnyRecord[]>('cards', 'listCards', { query: '图灵测试' });
    assert.strictEqual(byText.length, 1);
    assert.ok(byText[0].frontPreview.includes('图灵测试'));

    // previewNote：Note Studio 实时预览
    const preview = await client.call<AnyRecord>('cards', 'previewNote', {
      modelId: 'cloze',
      fields: { Text: '{{c1::答案::提示}}', Extra: '补充' },
    });
    assert.ok(preview.front.includes('cloze-blank'));
    assert.ok(preview.back.includes('cloze-reveal'));
    assert.deepStrictEqual(preview.ords, [1]);
  });

  it('setCardState：批量暂停/埋藏/旗帜/移动牌组，并影响队列', async () => {
    const deck = await client.call<AnyRecord>('cards', 'upsertDeck', { name: '状态测试' });
    const target = await client.call<AnyRecord>('cards', 'upsertDeck', { name: '状态测试::目标' });
    const { cards } = await client.call<AnyRecord>('cards', 'upsertNote', {
      modelId: 'basic-reversed',
      deckId: deck.id,
      fields: { Front: '状态A', Back: '状态B' },
    });
    assert.strictEqual(cards.length, 2);

    // 暂停后不出现在队列
    await client.call('cards', 'setCardState', { cardIds: [cards[0].id, cards[1].id], suspended: true });
    let queue = await client.call<AnyRecord[]>('cards', 'getQueue', { deckId: deck.id });
    assert.strictEqual(queue.length, 0);
    const suspended = await client.call<AnyRecord[]>('cards', 'listCards', { query: 'deck:状态测试 is:suspended' });
    assert.strictEqual(suspended.length, 2);

    // 恢复 + 埋藏一张
    await client.call('cards', 'setCardState', { cardIds: [cards[0].id, cards[1].id], suspended: false });
    await client.call('cards', 'setCardState', { cardIds: [cards[0].id], buried: true });
    queue = await client.call<AnyRecord[]>('cards', 'getQueue', { deckId: deck.id });
    assert.strictEqual(queue.length, 1);
    assert.strictEqual(queue[0].card.id, cards[1].id);

    // 旗帜
    await client.call('cards', 'setCardState', { cardIds: [cards[1].id], flag: 2 });
    const flagged = await client.call<AnyRecord[]>('cards', 'listCards', { query: 'flag:2' });
    assert.ok(flagged.some((row) => row.card.id === cards[1].id));

    // 移动牌组
    await client.call('cards', 'setCardState', { cardIds: [cards[1].id], deckId: target.id });
    const moved = await client.call<AnyRecord[]>('cards', 'listCards', { query: 'deck:"状态测试::目标"' });
    assert.strictEqual(moved.length, 1);

    await client.call('cards', 'setCardState', { cardIds: [cards[0].id], buried: false });
  });

  it('stats：今日复习数 / 保留率 / 状态分布 / 30 天热力图', async () => {
    // 先暂停一张卡，让 suspended 分布有非零样本
    const demoCard = await client.call<AnyRecord[]>('cards', 'listCards', { query: 'deck:英语 is:new', limit: 1 });
    assert.ok(demoCard.length >= 1);
    await client.call('cards', 'setCardState', { cardIds: [demoCard[0].card.id], suspended: true });

    const stats = await client.call<AnyRecord>('cards', 'stats');
    assert.ok(stats.todayReviewed >= 1);
    assert.ok(stats.retention > 0 && stats.retention <= 100);
    assert.ok(stats.breakdown.total >= 10);
    assert.ok(stats.breakdown.suspended >= 1);
    assert.strictEqual(stats.heatmap.length, 30);
    const totalHeat = stats.heatmap.reduce((sum: number, d: AnyRecord) => sum + d.count, 0);
    assert.strictEqual(totalHeat, stats.todayReviewed, '热力图计数总和 = 今日复习数（全部作答发生在今天）');

    await client.call('cards', 'setCardState', { cardIds: [demoCard[0].card.id], suspended: false });
  });

  it('deleteNotes / deleteDeck 级联清理', async () => {
    const deck = await client.call<AnyRecord>('cards', 'upsertDeck', { name: '删除测试' });
    const a = await client.call<AnyRecord>('cards', 'upsertNote', {
      modelId: 'basic',
      deckId: deck.id,
      fields: { Front: '删除我', Back: 'A' },
    });
    const del = await client.call<AnyRecord>('cards', 'deleteNotes', { noteIds: [a.note.id] });
    assert.strictEqual(del.deleted, 1);
    assert.strictEqual(del.removedCards, 1);

    const b = await client.call<AnyRecord>('cards', 'upsertNote', {
      modelId: 'basic',
      deckId: deck.id,
      fields: { Front: '级联删除', Back: 'B' },
    });
    assert.strictEqual(b.cards.length, 1);
    const deckDel = await client.call<AnyRecord>('cards', 'deleteDeck', { id: deck.id });
    assert.strictEqual(deckDel.deleted, true);
    assert.strictEqual(deckDel.removedCards, 1);
    const left = await client.call<AnyRecord[]>('cards', 'listCards', { query: 'deck:删除测试' });
    assert.strictEqual(left.length, 0);
  });

  it('错误契约：无效参数 → INVALID_PARAMS；不存在 → NOT_FOUND', async () => {
    const bad = await client.request('cards', 'answer', { cardId: 'nope', rating: 3 });
    assert.strictEqual(bad.ok, false);
    assert.strictEqual(bad.error?.code, 'NOT_FOUND');

    const invalid = await client.request('cards', 'answer', { cardId: 'x', rating: 9 });
    assert.strictEqual(invalid.ok, false);
    assert.strictEqual(invalid.error?.code, 'INVALID_PARAMS');

    const badDeck = await client.request('cards', 'upsertNote', {
      modelId: 'basic',
      deckId: 'missing-deck',
      fields: { Front: 'x', Back: 'y' },
    });
    assert.strictEqual(badDeck.ok, false);
    assert.strictEqual(badDeck.error?.code, 'INVALID_PARAMS');
  });

  it('持久化：唯一真相源落盘 kernels.db（无旧 JSON 裂脑文件），重开 store 可读', async () => {
    const dbStat = await fs.stat(path.join(tmpRoot, '.unimap', 'kernels.db'));
    assert.ok(dbStat.size > 0, 'kernels.db 应存在且非空');

    // 不再向旧路径 .unimap/cards/*.json 写入裂脑文件
    const legacyDir = path.join(tmpRoot, '.unimap', 'cards');
    for (const file of ['decks.json', 'models.json', 'notes.json', 'cards.json', 'revlog.jsonl', 'undo.json']) {
      await assert.rejects(fs.access(path.join(legacyDir, file)), /ENOENT/, `${file} 不应再落盘`);
    }
    assert.strictEqual(await countTmpFiles(path.join(tmpRoot, '.unimap')), 0, '不应残留 .tmp 文件');

    const reopened = createUniAnkiStore(tmpRoot);
    try {
      const decks = await reopened.listDecks();
      assert.ok(decks.length >= 5, '重开 store 能读到牌组');
      const stats = await reopened.stats();
      assert.ok(stats.todayReviewed >= 1, '重开 store 能读到 revlog');
      const undo = await reopened.undo();
      assert.strictEqual(undo.restored, true, 'undo 栈跨 store 实例持久化');
    } finally {
      await reopened.dispose();
    }
  });
});
