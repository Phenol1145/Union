import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  UniGateway,
  UniGatewayClient,
  UniCardsStore,
  createEngineKernels,
  CARD_DECK_KIND,
  CARD_NOTE_KIND,
  CARD_DERIVED_FROM_REL,
  CARDS_MIGRATED_META_KEY,
  DATASET_FOLDER_KIND,
  DATASETS_MIGRATED_META_KEY,
  cardDeckAlias,
  cardNoteAlias,
  datasetAliasFor,
  virtualFolderAliasFor,
} from '../dist/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';

interface AnyRecord {
  [key: string]: any;
}

describe('Phase 5 — Cards & Dataset 收归 DB / Vault / Pointer Kernel', () => {
  it('1. 静态边界断言：cards/index.ts、dataset/store.ts、gateway/extend.ts 零裸 node:fs 导入', async () => {
    const pkgRoot = path.resolve(import.meta.dirname, '..');
    const targetFiles = [
      path.join(pkgRoot, 'src', 'cards', 'index.ts'),
      path.join(pkgRoot, 'src', 'dataset', 'store.ts'),
      path.join(pkgRoot, 'src', 'gateway', 'extend.ts'),
    ];
    const fsImportPattern = /\bfrom\s+['"](?:node:)?fs(?:\/promises)?['"]|\brequire\s*\(\s*['"](?:node:)?fs(?:\/promises)?['"]\s*\)/;

    for (const file of targetFiles) {
      const src = await fs.readFile(file, 'utf8');
      assert.equal(
        fsImportPattern.test(src),
        false,
        `${path.relative(pkgRoot, file)} 不得直接导入 node:fs 或 node:fs/promises`
      );
    }
  });

  it('2. VaultKernel 安全文件原语：readTextIfExists / listDir / ensureDir / deleteIfExists / movePath + 防穿越守卫', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-phase5-vk-'));
    const kernels = createEngineKernels({ dbPath: ':memory:', vaultRoot: tmpRoot });
    try {
      const vk = kernels.vault;
      assert.equal(vk.readTextIfExists('missing.txt'), null);
      assert.deepEqual(vk.listDir('no-such-dir'), []);

      vk.ensureDir('notes/sub');
      assert.equal(vk.exists('notes/sub'), true);
      vk.writeTextAtomic('notes/sub/a.txt', 'hello kernel');
      assert.equal(vk.readTextIfExists('notes/sub/a.txt'), 'hello kernel');

      const entries = vk.listDir('notes/sub');
      assert.equal(entries.length, 1);
      assert.equal(entries[0]!.name, 'a.txt');
      assert.equal(entries[0]!.type, 'file');

      vk.movePath('notes/sub/a.txt', 'notes/b.txt');
      assert.equal(vk.exists('notes/sub/a.txt'), false);
      assert.equal(vk.readTextIfExists('notes/b.txt'), 'hello kernel');

      assert.equal(vk.deleteIfExists('notes/b.txt'), true);
      assert.equal(vk.deleteIfExists('notes/b.txt'), false);

      // 目录穿越与删根目录均被拦截
      assert.throws(() => vk.readTextIfExists('../escape.txt'), /安全错误/);
      assert.throws(() => vk.listDir('../../etc'), /安全错误/);
      assert.throws(() => vk.deleteIfExists(''), /安全错误/);
      assert.throws(() => vk.movePath('notes', 'notes/sub/child'), /安全错误/);
    } finally {
      kernels.dispose();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('3. Cards 持久化 + 重启召回 + Pointer 血缘（Deck compose Note + Note DERIVED_FROM quote.excerpt）', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-phase5-cards-'));
    const vaultRoot = path.join(tmpDir, 'vault');
    const kernelsDbPath = path.join(tmpDir, 'shared-kernels.db');
    await fs.mkdir(vaultRoot, { recursive: true });

    let deckId = '';
    let noteId = '';
    let cardId = '';
    let excerptPtrId = '';

    // ---------- 第一生命周期：建摘录 → 建牌组 → 建带 sourcePointer 的笔记 → FSRS 答题与 undo → 关闭 ----------
    const gateway1 = await UniGateway.createDefault({ vaultRoot, kernelsDbPath });
    mountThinClientNamespaces(gateway1);
    const client1 = UniGatewayClient.direct(gateway1);
    try {
      const excerptRes = await client1.quote.createExcerpt({
        paper: {
          title: 'Spaced Repetition and Pointer Graphs',
          authors: ['Ada Lovelace'],
          year: 2026,
          doi: '10.1000/phase5-srs',
        },
        quoteText: 'Active recall strengthens retrieval pathways exponentially over spaced intervals.',
        page: 12,
        tags: ['memory', 'srs'],
      });
      excerptPtrId = excerptRes.excerpt.id;
      assert.ok(excerptPtrId.startsWith('ptr:'));

      const deck = await client1.call<AnyRecord>('cards', 'upsertDeck', {
        name: '认知科学::间隔重复',
      });
      deckId = deck.id;

      const created = await client1.call<AnyRecord>('cards', 'upsertNote', {
        modelId: 'basic',
        deckId,
        fields: {
          Front: '为何间隔重复能强化记忆检索？',
          Back: '主动回忆在递增间隔上强化提取通路',
        },
        tags: ['srs', 'phase5'],
        sourcePointer: excerptPtrId,
      });
      noteId = created.note.id;
      cardId = created.cards[0].id;

      // FSRS 答题 → undo 验证 → 再答题保留状态至重启
      const ans1 = await client1.call<AnyRecord>('cards', 'answer', { cardId, rating: 3 });
      assert.equal(ans1.card.reps, 1);
      const undone = await client1.call<AnyRecord>('cards', 'undo');
      assert.equal(undone.restored, true);
      assert.equal(undone.card.reps, 0);

      const ans2 = await client1.call<AnyRecord>('cards', 'answer', { cardId, rating: 4 });
      assert.equal(ans2.card.reps, 1);
      assert.equal(ans2.card.state, 'review');

      // 校验未向旧路径 .unimap/cards/ 写任何 JSON 文件
      await assert.rejects(
        fs.access(path.join(vaultRoot, '.unimap', 'cards', 'decks.json')),
        /ENOENT/
      );
    } finally {
      await gateway1.dispose();
    }

    // ---------- 第二生命周期：同一 kernelsDbPath 重启网关，校验 100% 召回 + Pointer 图谱 ----------
    const gateway2 = await UniGateway.createDefault({ vaultRoot, kernelsDbPath });
    mountThinClientNamespaces(gateway2);
    const client2 = UniGatewayClient.direct(gateway2);
    try {
      const decks = await client2.call<AnyRecord[]>('cards', 'listDecks');
      const foundDeck = decks.find((d) => d.id === deckId);
      assert.ok(foundDeck, '重启后牌组应完整召回');
      assert.equal(foundDeck.name, '认知科学::间隔重复');
      assert.equal(foundDeck.totalCount, 1);

      const cards = await client2.call<AnyRecord[]>('cards', 'listCards', { deckId });
      assert.equal(cards.length, 1);
      assert.equal(cards[0]!.card.id, cardId);
      assert.equal(cards[0]!.card.reps, 1);
      assert.equal(cards[0]!.card.state, 'review');
      assert.equal(cards[0]!.note.sourcePointer, excerptPtrId);

      const stats = await client2.call<AnyRecord>('cards', 'stats');
      assert.equal(stats.todayReviewed, 1, 'revlog 跨重启完整保留');

      // Pointer Kernel: decompose('unicard://deck/<deckId>') 应包含该 card.note
      const deckDecomp = await client2.pointer.decompose!({
        idOrAlias: cardDeckAlias(deckId),
        depth: 1,
      });
      assert.equal(deckDecomp.root.kind, CARD_DECK_KIND);
      assert.equal(deckDecomp.members.length, 1);
      assert.equal(deckDecomp.members[0]!.node.kind, CARD_NOTE_KIND);
      assert.equal(deckDecomp.members[0]!.node.props.noteId, noteId);

      // whereUsed 反查 Note 所属 Deck
      const usedBy = await client2.pointer.whereUsed!({ idOrAlias: cardNoteAlias(noteId) });
      assert.ok(usedBy.some((n) => n.id === deckDecomp.root.id));

      // Cypher 跨模态血缘溯源：card.note -[:DERIVED_FROM]-> quote.excerpt
      const lineage = await client2.pointer.cypher!<{
        noteNode: AnyRecord;
        srcNode: AnyRecord;
      }>({
        query: `MATCH (n:${CARD_NOTE_KIND})-[:${CARD_DERIVED_FROM_REL}]->(src:quote.excerpt)
                RETURN n AS noteNode, src AS srcNode`,
      });
      assert.equal(lineage.length, 1);
      assert.equal(lineage[0]!.noteNode.props.noteId, noteId);
      assert.equal(lineage[0]!.srcNode.id, excerptPtrId);

      // 重启后 undo 栈依然可用
      const undoAfterRestart = await client2.call<AnyRecord>('cards', 'undo');
      assert.equal(undoAfterRestart.restored, true);
      assert.equal(undoAfterRestart.card.reps, 0);

      // 删除 Note 同步维护 Pointer Kernel（从 Deck decompose 移除并清理 Note 节点）
      const delRes = await client2.call<AnyRecord>('cards', 'deleteNotes', { noteIds: [noteId] });
      assert.equal(delRes.deleted, 1);
      const deckAfterDel = await client2.pointer.decompose!({
        idOrAlias: cardDeckAlias(deckId),
        depth: 1,
      });
      assert.equal(deckAfterDel.members.length, 0);
      assert.equal(
        await client2.pointer.resolvePointer!({ idOrAlias: cardNoteAlias(noteId) }),
        null
      );
    } finally {
      await gateway2.dispose();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('4. Cards 旧 JSON 历史无损自动迁移：预造 .unimap/cards/* → 自动导入 DbKernel + 不回写旧文件', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-phase5-cards-migrate-'));
    const legacyDir = path.join(tmpRoot, '.unimap', 'cards');
    await fs.mkdir(legacyDir, { recursive: true });

    const now = Date.now();
    const legacyDecks = [
      {
        id: 'deck-legacy-1',
        name: '历史迁移牌组',
        dailyNewLimit: 15,
        dailyReviewLimit: 150,
        desiredRetention: 0.92,
        createdAt: now - 10_000,
        updatedAt: now - 10_000,
      },
    ];
    const legacyNotes = [
      {
        id: 'note-legacy-1',
        modelId: 'basic',
        deckId: 'deck-legacy-1',
        fields: { Front: '历史问题', Back: '历史答案' },
        tags: ['legacy'],
        createdAt: now - 9_000,
        updatedAt: now - 9_000,
      },
    ];
    const legacyCards = [
      {
        id: 'card-legacy-1',
        noteId: 'note-legacy-1',
        deckId: 'deck-legacy-1',
        ord: 0,
        state: 'review',
        due: now + 86_400_000,
        intervalDays: 3,
        stability: 3.2,
        difficulty: 5.1,
        reps: 2,
        lapses: 0,
        lastReview: now - 1_000,
        suspended: false,
        flag: 1,
        createdAt: now - 9_000,
        updatedAt: now - 1_000,
      },
    ];
    const legacyRevlogLine = JSON.stringify({
      id: 'rev-legacy-1',
      cardId: 'card-legacy-1',
      noteId: 'note-legacy-1',
      deckId: 'deck-legacy-1',
      rating: 3,
      ts: now - 1_000,
      stateBefore: 'learning',
      stateAfter: 'review',
      stabilityBefore: 1,
      stabilityAfter: 3.2,
      intervalDays: 3,
      elapsedMs: 1200,
    });

    const origDecksText = JSON.stringify(legacyDecks, null, 2);
    await fs.writeFile(path.join(legacyDir, 'decks.json'), origDecksText, 'utf8');
    await fs.writeFile(path.join(legacyDir, 'models.json'), '[]', 'utf8');
    await fs.writeFile(path.join(legacyDir, 'notes.json'), JSON.stringify(legacyNotes, null, 2), 'utf8');
    await fs.writeFile(path.join(legacyDir, 'cards.json'), JSON.stringify(legacyCards, null, 2), 'utf8');
    await fs.writeFile(path.join(legacyDir, 'revlog.jsonl'), `${legacyRevlogLine}\n`, 'utf8');

    const store1 = new UniCardsStore(tmpRoot);
    try {
      const decks = await store1.listDecks();
      assert.equal(decks.length, 1);
      assert.equal(decks[0]!.id, 'deck-legacy-1');
      assert.equal(decks[0]!.totalCount, 1);

      const cards = await store1.listCards({ deckId: 'deck-legacy-1' });
      assert.equal(cards.length, 1);
      assert.equal(cards[0]!.card.id, 'card-legacy-1');
      assert.equal(cards[0]!.card.reps, 2);
      assert.equal(cards[0]!.note.fields.Front, '历史问题');

      const stats = await store1.stats();
      assert.equal(stats.todayReviewed, 1, 'revlog.jsonl 应无损迁移');

      // 后续新增数据仅写入 DbKernel，不改动旧 JSON 文件
      const added = await store1.upsertDeck({ name: '迁移后新建牌组' });
      assert.ok(added.id);
      const legacyAfter = await fs.readFile(path.join(legacyDir, 'decks.json'), 'utf8');
      assert.equal(legacyAfter, origDecksText, '旧 decks.json 保持原样不回写、不删除');
    } finally {
      store1.dispose();
    }

    // 重开校验 kv_meta 标记、Pointer 对齐与新增数据持久存在（不会重复迁移覆盖）
    const kernels = createEngineKernels({
      dbPath: path.join(tmpRoot, '.unimap', 'kernels.db'),
      vaultRoot: tmpRoot,
    });
    try {
      const migratedFlag = kernels.db.getMeta<AnyRecord>(CARDS_MIGRATED_META_KEY);
      assert.ok(migratedFlag && migratedFlag.hadLegacyFiles === true);
      const deckDecomp = kernels.pointer.decompose(cardDeckAlias('deck-legacy-1'));
      assert.equal(deckDecomp.members.length, 1);
      assert.equal(deckDecomp.members[0]!.node.props.noteId, 'note-legacy-1');

      const store2 = new UniCardsStore(tmpRoot, { kernels });
      const decks2 = await store2.listDecks();
      assert.equal(decks2.length, 2, '迁移数据 + 新建数据均从 DbKernel 完整召回');
      store2.dispose(); // 共享模式不关闭 kernels
      assert.equal(kernels.db.isClosed(), false, '共享模式 dispose 不应关闭公共 DbKernel');
    } finally {
      kernels.dispose();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('5. Dataset 单一真相源 + 历史双路径无损迁移 + 虚拟文件夹 compose 对齐 + 重启召回', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-phase5-ds-'));
    const vaultRoot = path.join(tmpDir, 'vault');
    const kernelsDbPath = path.join(tmpDir, 'ds-kernels.db');
    await fs.mkdir(path.join(vaultRoot, '.unimap', 'datasets', 'tables'), { recursive: true });
    await fs.mkdir(path.join(vaultRoot, '.unidataset', 'datasets', 'tables'), { recursive: true });
    await fs.mkdir(path.join(vaultRoot, '.unidataset', 'datasets', 'graphs'), { recursive: true });

    // 预造旧双路径数据：.unimap/datasets/tables/t1.json 应优先于冲突的 .unidataset/datasets/tables/t1.json
    await fs.writeFile(
      path.join(vaultRoot, '.unimap', 'datasets', 'tables', 't1.json'),
      JSON.stringify({ id: 't1', name: '优先表 T1', rows: [{ id: 'r1' }], updatedAt: 1700000100000 }),
      'utf8'
    );
    await fs.writeFile(
      path.join(vaultRoot, '.unidataset', 'datasets', 'tables', 't1.json'),
      JSON.stringify({ id: 't1', name: '旧冲突表不应覆盖', updatedAt: 1600000000000 }),
      'utf8'
    );
    // 非冲突的 .unidataset/datasets/graphs/g1.json 应补充导入
    await fs.writeFile(
      path.join(vaultRoot, '.unidataset', 'datasets', 'graphs', 'g1.json'),
      JSON.stringify({ id: 'g1', name: '补充图谱 G1', nodes: [], edges: [] }),
      'utf8'
    );
    // 预造历史 .unimap/virtual-folders.json
    await fs.writeFile(
      path.join(vaultRoot, '.unimap', 'virtual-folders.json'),
      JSON.stringify({
        folders: [
          {
            id: 'vf-legacy',
            name: '历史分组',
            items: [{ category: 'tables', id: 't1' }],
            createdAt: 1700000000000,
            updatedAt: 1700000000000,
          },
        ],
      }),
      'utf8'
    );

    let createdFolderId = '';

    // ---------- 第一生命周期：自动迁移 + 新保存 + 虚拟文件夹 compose ----------
    const gateway1 = await UniGateway.createDefault({ vaultRoot, kernelsDbPath });
    mountThinClientNamespaces(gateway1);
    const client1 = UniGatewayClient.direct(gateway1);
    try {
      const t1 = await client1.call<AnyRecord>('dataset', 'read', { category: 'tables', id: 't1' });
      assert.equal(t1.name, '优先表 T1', '.unimap/datasets 应优先于 .unidataset/datasets');

      const g1 = await client1.call<AnyRecord>('dataset', 'read', { category: 'graphs', id: 'g1' });
      assert.equal(g1.name, '补充图谱 G1', '非冲突 .unidataset/datasets 应无损补充导入');

      // 校验迁移标记与 Pointer Kernel 解析
      const migrated = gateway1.services.kernels!.db.getMeta<AnyRecord>(DATASETS_MIGRATED_META_KEY);
      assert.ok(migrated && migrated.importedDatasets >= 2 && migrated.importedFolders >= 1);

      const t1Ptr = await client1.pointer.resolvePointer!({
        idOrAlias: datasetAliasFor('tables', 't1'),
      });
      assert.ok(t1Ptr && t1Ptr.kind === 'dataset.tables');

      const g1Ptr = await client1.pointer.resolvePointer!({
        idOrAlias: datasetAliasFor('graphs', 'g1'),
      });
      assert.ok(g1Ptr && g1Ptr.kind === 'dataset.graphs');

      // 历史虚拟文件夹自动对齐为 dataset.folder 并 compose 包含 t1
      const legacyVfDecomp = await client1.pointer.decompose!({
        idOrAlias: virtualFolderAliasFor('vf-legacy'),
      });
      assert.equal(legacyVfDecomp.root.kind, DATASET_FOLDER_KIND);
      assert.equal(legacyVfDecomp.members.length, 1);
      assert.equal(legacyVfDecomp.members[0]!.node.id, t1Ptr.id);

      // 新保存的数据集仅写 DbKernel + PointerKernel，不再写双路径 JSON 文件
      await client1.call('dataset', 'save', {
        category: 'docs',
        id: 'doc_phase5',
        data: { id: 'doc_phase5', name: 'Phase5 新文档', body: 'kernel-only' },
      });
      await assert.rejects(
        fs.access(path.join(vaultRoot, '.unimap', 'datasets', 'docs', 'doc_phase5.json')),
        /ENOENT/
      );
      await assert.rejects(
        fs.access(path.join(vaultRoot, '.unidataset', 'datasets', 'docs', 'doc_phase5.json')),
        /ENOENT/
      );

      // 新建虚拟文件夹 + assignVirtualFolder → PointerKernel compose 子图
      const { folder } = await client1.call<{ folder: AnyRecord }>(
        'dataset',
        'createVirtualFolder',
        { name: '核芯专题' }
      );
      createdFolderId = folder.id;

      await client1.call('dataset', 'assignVirtualFolder', {
        folderId: createdFolderId,
        category: 'tables',
        id: 't1',
      });
      await client1.call('dataset', 'assignVirtualFolder', {
        folderId: createdFolderId,
        category: 'docs',
        id: 'doc_phase5',
      });

      const decomp = await client1.pointer.decompose!({
        idOrAlias: virtualFolderAliasFor(createdFolderId),
      });
      assert.equal(decomp.root.kind, DATASET_FOLDER_KIND);
      assert.equal(decomp.members.length, 2);

      // whereUsed 反查 doc_phase5 所属虚拟文件夹
      const used = await client1.pointer.whereUsed!({
        idOrAlias: datasetAliasFor('docs', 'doc_phase5'),
      });
      assert.ok(used.some((n) => n.id === decomp.root.id));

      // removeFromVirtualFolder 同步刷新 compose 成员
      await client1.call('dataset', 'removeFromVirtualFolder', {
        folderId: createdFolderId,
        category: 'tables',
        id: 't1',
      });
      const decompAfterRemove = await client1.pointer.decompose!({
        idOrAlias: virtualFolderAliasFor(createdFolderId),
      });
      assert.equal(decompAfterRemove.members.length, 1);
      assert.equal(decompAfterRemove.members[0]!.node.props.datasetId, 'doc_phase5');
    } finally {
      await gateway1.dispose();
    }

    // ---------- 第二生命周期：重启后 100% 保留 ----------
    const gateway2 = await UniGateway.createDefault({ vaultRoot, kernelsDbPath });
    mountThinClientNamespaces(gateway2);
    const client2 = UniGatewayClient.direct(gateway2);
    try {
      const doc = await client2.call<AnyRecord>('dataset', 'read', {
        category: 'docs',
        id: 'doc_phase5',
      });
      assert.equal(doc.name, 'Phase5 新文档');

      const { folders } = await client2.call<{ folders: AnyRecord[] }>(
        'dataset',
        'listVirtualFolders'
      );
      assert.ok(folders.some((f) => f.id === 'vf-legacy'), '历史虚拟文件夹重启后保留');
      const custom = folders.find((f) => f.id === createdFolderId);
      assert.ok(custom, '新建虚拟文件夹重启后保留');
      assert.deepEqual(custom.items, [{ category: 'docs', id: 'doc_phase5' }]);

      const decompAfterRestart = await client2.pointer.decompose!({
        idOrAlias: virtualFolderAliasFor(createdFolderId),
      });
      assert.equal(decompAfterRestart.members.length, 1);
      assert.equal(decompAfterRestart.members[0]!.node.props.datasetId, 'doc_phase5');
    } finally {
      await gateway2.dispose();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('6. 多 Vault 切换隔离：vault.switchVault 在 Vault A ↔ Vault B 间切换，cards 与 dataset 完全隔离不串库', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-phase5-switch-'));
    const vaultA = path.join(tmpDir, 'vaultA');
    const vaultB = path.join(tmpDir, 'vaultB');
    const registryPath = path.join(tmpDir, 'registry.json');
    await fs.mkdir(vaultA, { recursive: true });
    await fs.mkdir(vaultB, { recursive: true });

    const gateway = await UniGateway.createDefault({ vaultRoot: vaultA, registryPath });
    mountThinClientNamespaces(gateway);
    const client = UniGatewayClient.direct(gateway);

    try {
      // 在 Vault A 写入 cards 与 dataset + 虚拟文件夹
      const deckA = await client.call<AnyRecord>('cards', 'upsertDeck', { name: 'VaultA牌组' });
      await client.call('cards', 'upsertNote', {
        modelId: 'basic',
        deckId: deckA.id,
        fields: { Front: 'A 问', Back: 'A 答' },
      });
      await client.call('dataset', 'save', {
        category: 'tables',
        id: 'tbl_a',
        data: { id: 'tbl_a', name: 'VaultA 专属表' },
      });
      const vfA = await client.call<{ folder: AnyRecord }>('dataset', 'createVirtualFolder', {
        name: 'VaultA分组',
      });
      await client.call('dataset', 'assignVirtualFolder', {
        folderId: vfA.folder.id,
        category: 'tables',
        id: 'tbl_a',
      });

      // 切换到 Vault B
      await client.call('vault', 'switchVault', { path: vaultB });

      const decksInB = await client.call<AnyRecord[]>('cards', 'listDecks');
      assert.equal(decksInB.some((d) => d.name === 'VaultA牌组'), false, 'Vault B 不应看到 Vault A 牌组');
      const readAInB = await client.request('dataset', 'read', { category: 'tables', id: 'tbl_a' });
      assert.equal(readAInB.ok, false);
      assert.equal(readAInB.error?.code, 'NOT_FOUND');

      // 在 Vault B 写入独立数据
      const deckB = await client.call<AnyRecord>('cards', 'upsertDeck', { name: 'VaultB牌组' });
      await client.call('cards', 'upsertNote', {
        modelId: 'basic',
        deckId: deckB.id,
        fields: { Front: 'B 问', Back: 'B 答' },
      });
      await client.call('dataset', 'save', {
        category: 'tables',
        id: 'tbl_b',
        data: { id: 'tbl_b', name: 'VaultB 专属表' },
      });

      // 切回 Vault A：100% 召回 Vault A 数据且不含 Vault B 数据
      await client.call('vault', 'switchVault', { path: vaultA });

      const decksBackA = await client.call<AnyRecord[]>('cards', 'listDecks');
      assert.equal(decksBackA.some((d) => d.name === 'VaultA牌组'), true);
      assert.equal(decksBackA.some((d) => d.name === 'VaultB牌组'), false);

      const tblABack = await client.call<AnyRecord>('dataset', 'read', {
        category: 'tables',
        id: 'tbl_a',
      });
      assert.equal(tblABack.name, 'VaultA 专属表');
      const readBInA = await client.request('dataset', 'read', { category: 'tables', id: 'tbl_b' });
      assert.equal(readBInA.ok, false);
      assert.equal(readBInA.error?.code, 'NOT_FOUND');

      const { folders: foldersBackA } = await client.call<{ folders: AnyRecord[] }>(
        'dataset',
        'listVirtualFolders'
      );
      assert.ok(foldersBackA.some((f) => f.id === vfA.folder.id));
    } finally {
      await gateway.dispose();
      await new Promise((r) => setTimeout(r, 30));
      await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
