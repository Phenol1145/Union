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
  ankiDeckAlias,
  ankiNoteAlias,
  cardDeckAlias,
  cardNoteAlias,
  createUniAnkiStore,
  resolveAnkiPythonPath,
  ANKI_MIGRATED_META_KEY,
} from '../dist/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';

interface AnyRecord {
  [key: string]: any;
}

const EMOJI_RE = /\p{Extended_Pictographic}/u;

describe('UniAnki Native Engine (anki==26.9.4 + FSRS + PointerKernel + .apkg)', () => {
  it('1. 探测官方 Python anki 运行时', () => {
    const py = resolveAnkiPythonPath();
    assert.ok(py, '应自动探测到可用的 Python anki 环境');
  });

  it('2. 端到端原生 Anki: backendInfo / Basic+Cloze / getQueue / answer+undo / DSL / PointerKernel / export+import .apkg / anki.* 对齐', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'unianki-e2e-'));
    const vaultA = path.join(tmpDir, 'vault-a');
    const productA = path.join(tmpDir, 'product-a');
    const vaultB = path.join(tmpDir, 'vault-b');
    const productB = path.join(tmpDir, 'product-b');
    await fs.mkdir(vaultA, { recursive: true });
    await fs.mkdir(vaultB, { recursive: true });

    const gatewayA = await UniGateway.createDefault({
      vaultRoot: vaultA,
      productRoot: productA,
      isolated: true,
      registryPath: path.join(tmpDir, 'reg-a.json'),
    });
    mountThinClientNamespaces(gatewayA);
    const clientA = UniGatewayClient.direct(gatewayA);

    let exportedApkgPath = '';
    try {
      // anki.* 与 cards.* backendInfo 一致
      const infoCards = await clientA.call<AnyRecord>('cards', 'backendInfo');
      const infoAnki = await clientA.call<AnyRecord>('anki', 'backendInfo');
      assert.equal(infoCards.engine, 'anki-native');
      assert.equal(infoAnki.engine, 'anki-native');
      assert.equal(infoCards.fsrsEnabled, true);
      assert.ok(typeof infoCards.ankiVersion === 'string' && infoCards.ankiVersion.length > 0);

      // 创建关联的 quote.excerpt 以便验证 DERIVED_FROM
      const excerpt = await clientA.quote.createExcerpt({
        paper: { title: 'FSRS Native Engine Paper', authors: ['L. Jarrett'], year: 2026 },
        quoteText: 'FSRS models memory stability and difficulty directly.',
        page: 3,
      });

      // 通过 anki.* 建牌组，再通过 cards.* 写入 Basic 与 Cloze 笔记
      const deck = await clientA.call<AnyRecord>('anki', 'upsertDeck', {
        name: 'Research::Memory',
        dailyNewLimit: 15,
        desiredRetention: 0.92,
      });
      assert.equal(deck.name, 'Research::Memory');

      const basicRes = await clientA.call<AnyRecord>('cards', 'upsertNote', {
        modelId: 'basic',
        deckId: deck.id,
        fields: { Front: 'What does FSRS model?', Back: 'Stability and Difficulty' },
        tags: ['fsrs', 'memory'],
        sourcePointer: excerpt.excerpt.id,
      });
      assert.equal(basicRes.cards.length, 1);

      const clozeRes = await clientA.call<AnyRecord>('anki', 'upsertNote', {
        modelId: 'cloze',
        deckId: deck.id,
        fields: { Text: '{{c1::FSRS}} optimizes {{c2::retention}}.', Extra: 'Native Anki' },
        tags: ['cloze'],
      });
      assert.equal(clozeRes.cards.length, 2);
      assert.deepEqual(
        clozeRes.cards.map((c: AnyRecord) => c.ord).sort(),
        [1, 2]
      );

      // PointerKernel 对齐：unianki:// 与 unicard:// 双别名 + CONTAINS + DERIVED_FROM
      const deckPtr = await clientA.pointer.resolvePointer!({ idOrAlias: ankiDeckAlias(deck.id) });
      const deckLegacyPtr = await clientA.pointer.resolvePointer!({ idOrAlias: cardDeckAlias(deck.id) });
      assert.ok(deckPtr && deckLegacyPtr && deckPtr.id === deckLegacyPtr.id);

      const notePtr = await clientA.pointer.resolvePointer!({ idOrAlias: ankiNoteAlias(basicRes.note.id) });
      const noteLegacyPtr = await clientA.pointer.resolvePointer!({ idOrAlias: cardNoteAlias(basicRes.note.id) });
      assert.ok(notePtr && noteLegacyPtr && notePtr.id === noteLegacyPtr.id);

      const decomp = await clientA.pointer.decompose!({ idOrAlias: ankiDeckAlias(deck.id), depth: 1 });
      assert.equal(decomp.members.length, 2);

      const lineage = await clientA.pointer.cypher!<{ n: AnyRecord; src: AnyRecord }>({
        query: 'MATCH (n:card.note)-[:DERIVED_FROM]->(src:quote.excerpt) RETURN n AS n, src AS src',
      });
      assert.equal(lineage.length, 1);
      assert.equal(lineage[0]!.src.id, excerpt.excerpt.id);

      // getQueue -> answer -> undo
      const queue = await clientA.call<AnyRecord[]>('anki', 'getQueue', { deckId: deck.id, limit: 10 });
      assert.equal(queue.length, 3);
      assert.ok(queue[0]!.previews['3'].intervalText.length > 0);
      assert.equal(EMOJI_RE.test(queue[0]!.renderedFront), false);

      const answered = await clientA.call<AnyRecord>('anki', 'answer', {
        cardId: queue[0]!.card.id,
        rating: 3,
      });
      assert.equal(answered.card.reps, 1);
      assert.equal(answered.card.state, 'learning');

      const undone = await clientA.call<AnyRecord>('anki', 'undo');
      assert.equal(undone.restored, true);
      assert.equal(undone.card.reps, 0);

      // Anki 搜索 DSL
      const found = await clientA.call<AnyRecord[]>('anki', 'listCards', { query: 'tag:fsrs' });
      assert.equal(found.length, 1);
      assert.equal(found[0]!.note.id, basicRes.note.id);

      // optimizeFsrs 安全调用
      const opt = await clientA.call<AnyRecord>('anki', 'optimizeFsrs', { deckId: deck.id });
      assert.equal(opt.ok, true);
      assert.equal(opt.fsrsEnabled, true);

      // exportApkg 写入 productRoot（非纳管目录，不污染 workspaceRoot）
      const exp = await clientA.call<AnyRecord>('anki', 'exportApkg', {
        deckId: deck.id,
        outPath: 'exports/research.apkg',
      });
      exportedApkgPath = exp.outPath;
      assert.equal(exportedApkgPath, path.join(productA, 'exports', 'research.apkg'));
      assert.ok(exp.sizeBytes > 1000);
      const st = await fs.stat(exportedApkgPath);
      assert.equal(st.size, exp.sizeBytes);
      // 确认 workspaceRoot 内没有 .apkg
      await assert.rejects(fs.access(path.join(vaultA, 'exports', 'research.apkg')), /ENOENT/);
    } finally {
      await gatewayA.dispose();
    }

    // 在全新 Vault B 导入刚才导出的 .apkg
    const gatewayB = await UniGateway.createDefault({
      vaultRoot: vaultB,
      productRoot: productB,
      isolated: true,
      registryPath: path.join(tmpDir, 'reg-b.json'),
    });
    mountThinClientNamespaces(gatewayB);
    const clientB = UniGatewayClient.direct(gatewayB);
    try {
      const imp = await clientB.call<AnyRecord>('anki', 'importApkg', { filePath: exportedApkgPath });
      assert.equal(imp.notesAdded, 2);
      assert.equal(imp.cardsAdded, 3);

      const decksB = await clientB.call<AnyRecord[]>('anki', 'listDecks');
      const importedDeck = decksB.find((d) => d.name === 'Research::Memory');
      assert.ok(importedDeck);
      assert.equal(importedDeck.totalCount, 3);

      const cardsB = await clientB.call<AnyRecord[]>('anki', 'listCards', { deckId: importedDeck.id });
      assert.equal(cardsB.length, 3);
    } finally {
      await gatewayB.dispose();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('3. 幂等迁移旧版 kernels.db cards_* 表到 AnkiNativeStore，并支持 UNI_ANKI_BACKEND=ts 兜底', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unianki-migrate-'));
    try {
      // 先用 TS UniCardsStore 写入旧表数据
      const tsStore = new UniCardsStore(tmpRoot);
      const tsInfo = await tsStore.backendInfo();
      assert.equal(tsInfo.engine, 'unicards-ts');

      const d = await tsStore.upsertDeck({ name: 'Legacy::Topic', dailyNewLimit: 12 });
      const n = await tsStore.upsertNote({
        modelId: 'basic',
        deckId: d.id,
        fields: { Front: 'Legacy Question', Back: 'Legacy Answer' },
        tags: ['migrated'],
      });
      await tsStore.answer({ cardId: n.cards[0]!.id, rating: 3 });
      await tsStore.dispose();

      // 再用 AnkiNativeStore 打开同一 vault -> 自动迁移一次
      const kernels = createEngineKernels({
        dbPath: path.join(tmpRoot, '.unimap', 'kernels.db'),
        vaultRoot: tmpRoot,
      });
      const nativeStore = createUniAnkiStore(tmpRoot, { kernels });
      try {
        const info = await nativeStore.backendInfo();
        assert.equal(info.engine, 'anki-native');
        assert.equal(info.noteCount, 1);

        const decks = await nativeStore.listDecks();
        assert.ok(decks.some((dk) => dk.name === 'Legacy::Topic'));
        const cards = await nativeStore.listCards({ query: 'tag:migrated' });
        assert.equal(cards.length, 1);
        assert.equal(cards[0]!.note.fields.Front, 'Legacy Question');
        assert.equal(cards[0]!.card.reps, 1);

        const flag = kernels.db.getMeta<AnyRecord>(ANKI_MIGRATED_META_KEY);
        assert.ok(flag && flag.importedNotes === 1);
      } finally {
        await nativeStore.dispose();
        kernels.dispose();
      }

      // 校验 UNI_ANKI_BACKEND=ts 开关
      const prev = process.env.UNI_ANKI_BACKEND;
      process.env.UNI_ANKI_BACKEND = 'ts';
      try {
        const fallback = createUniAnkiStore(tmpRoot);
        try {
          const fbInfo = await fallback.backendInfo();
          assert.equal(fbInfo.engine, 'unicards-ts');
        } finally {
          await fallback.dispose();
        }
      } finally {
        if (prev === undefined) delete process.env.UNI_ANKI_BACKEND;
        else process.env.UNI_ANKI_BACKEND = prev;
      }
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('4. M:N Lectures 管理 + 共享 FSRS 状态 + 安全删除 + 自动投影 + 自定义 NoteType 模板全生命周期', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'unianki-lectures-models-'));
    const vaultRoot = path.join(tmpDir, 'vault');
    const productRoot = path.join(tmpDir, 'product');
    await fs.mkdir(vaultRoot, { recursive: true });

    const gateway = await UniGateway.createDefault({
      vaultRoot,
      productRoot,
      isolated: true,
      registryPath: path.join(tmpDir, 'reg.json'),
    });
    mountThinClientNamespaces(gateway);
    const client = UniGatewayClient.direct(gateway);

    try {
      // 1) 创建两个层级讲义 CS101::L1 与 CS101::L2，并把同一条 Note 分配给两个 Lecture（省略 deckId 走 default 底层库）
      const l1 = await client.call<AnyRecord>('anki', 'upsertLecture', {
        name: 'CS101::L1',
        description: 'Lecture 1: Intro',
      });
      const l2 = await client.call<AnyRecord>('anki', 'upsertLecture', {
        name: 'CS101::L2',
        description: 'Lecture 2: Algorithms',
      });
      assert.equal(l1.name, 'CS101::L1');
      assert.equal(l2.name, 'CS101::L2');

      const sharedRes = await client.call<AnyRecord>('anki', 'upsertNote', {
        modelId: 'basic',
        lectureIds: [l1.id, l2.id],
        fields: { Front: 'What is Big-O?', Back: 'Asymptotic upper bound' },
        tags: ['algo'],
      });
      const sharedNoteId = sharedRes.note.id as string;
      const sharedCardId = sharedRes.cards[0]!.id as string;
      assert.ok(sharedRes.note.tags.includes('lecture::cs101::l1'));
      assert.ok(sharedRes.note.tags.includes('lecture::cs101::l2'));

      // 2) listCards({ lectureId }) 与 getQueue({ lectureId }) 均在两个 Lecture 中可见
      const cardsL1 = await client.call<AnyRecord[]>('anki', 'listCards', { lectureId: l1.id });
      const cardsL2 = await client.call<AnyRecord[]>('anki', 'listCards', { lectureId: l2.id });
      assert.equal(cardsL1.length, 1);
      assert.equal(cardsL2.length, 1);
      assert.equal(cardsL1[0]!.card.id, sharedCardId);
      assert.deepEqual(cardsL1[0]!.lectureIds.sort(), [l1.id, l2.id].sort());
      assert.deepEqual(cardsL1[0]!.lectureNames.sort(), ['CS101::L1', 'CS101::L2']);

      // lecture: DSL 查询与子讲义层级过滤（父讲义 CS101 可命中 CS101::L1）
      const parentLec = await client.call<AnyRecord>('anki', 'upsertLecture', { name: 'CS101' });
      const cardsParent = await client.call<AnyRecord[]>('anki', 'listCards', { lectureId: parentLec.id });
      assert.equal(cardsParent.length, 1);
      const dslCards = await client.call<AnyRecord[]>('anki', 'listCards', { query: 'lecture:CS101' });
      assert.equal(dslCards.length, 1);

      const queueL1 = await client.call<AnyRecord[]>('anki', 'getQueue', { lectureId: l1.id, limit: 10 });
      const queueL2 = await client.call<AnyRecord[]>('anki', 'getQueue', { lectureId: l2.id, limit: 10 });
      assert.equal(queueL1.length, 1);
      assert.equal(queueL2.length, 1);
      assert.equal(queueL1[0]!.card.id, queueL2[0]!.card.id);
      assert.deepEqual(queueL1[0]!.lectureIds.sort(), [l1.id, l2.id].sort());
      assert.deepEqual(queueL1[0]!.lectureNames.sort(), ['CS101::L1', 'CS101::L2']);
      assert.deepEqual(queueL2[0]!.lectureIds.sort(), [l1.id, l2.id].sort());
      assert.deepEqual(queueL2[0]!.lectureNames.sort(), ['CS101::L1', 'CS101::L2']);

      // PointerKernel DAG: card.lecture -> card.note 双父节点合法共存
      const noteParents = await client.pointer.whereUsed!({ idOrAlias: ankiNoteAlias(sharedNoteId) });
      assert.ok(noteParents.some((p) => p.label === 'CS101::L1'));
      assert.ok(noteParents.some((p) => p.label === 'CS101::L2'));

      // 3) 在 L1 中复习这张共享卡 -> 同一 Card 的 FSRS 状态立即反映在 L2 的 listCards / stats / listLectures 中
      const answered = await client.call<AnyRecord>('anki', 'answer', {
        cardId: sharedCardId,
        rating: 3,
      });
      assert.equal(answered.card.reps, 1);
      assert.equal(answered.card.state, 'learning');

      const cardsL2After = await client.call<AnyRecord[]>('anki', 'listCards', { lectureId: l2.id });
      assert.equal(cardsL2After[0]!.card.reps, 1);
      assert.equal(cardsL2After[0]!.card.state, 'learning');

      const statsL2 = await client.call<AnyRecord>('anki', 'stats', { lectureId: l2.id });
      assert.equal(statsL2.todayReviewed, 1);
      assert.equal(statsL2.breakdown.learning, 1);

      // 4) 删除 L1：共享 Note/Card 仍完好保留在 L2 中
      const delL1 = await client.call<AnyRecord>('anki', 'deleteLecture', {
        id: l1.id,
        deleteOrphanNotes: true,
      });
      assert.equal(delL1.deleted, true);
      assert.equal(delL1.removedNotes, 0);

      const cardsL2Surviving = await client.call<AnyRecord[]>('anki', 'listCards', { lectureId: l2.id });
      assert.equal(cardsL2Surviving.length, 1);
      assert.equal(cardsL2Surviving[0]!.note.id, sharedNoteId);
      assert.deepEqual(cardsL2Surviving[0]!.lectureIds, [l2.id]);
      assert.equal(cardsL2Surviving[0]!.note.tags.includes('lecture::cs101::l1'), false);
      assert.equal(cardsL2Surviving[0]!.note.tags.includes('lecture::cs101::l2'), true);

      // 仅剩 L2 后再删除 L2（deleteOrphanNotes=false 默认）：Note 安全留在底层库未分类
      const delL2 = await client.call<AnyRecord>('anki', 'deleteLecture', { id: l2.id });
      assert.equal(delL2.deleted, true);
      assert.equal(delL2.removedNotes, 0);
      const uncategorized = await client.call<AnyRecord[]>('anki', 'listCards', { query: 'tag:algo' });
      assert.equal(uncategorized.length, 1);
      assert.deepEqual(uncategorized[0]!.lectureIds, []);

      // 5) 自定义 NoteType / Template 生命周期：upsertModel (3 fields + 2 templates + CSS) -> listModels -> previewNote -> upsertNote -> deleteModel
      const customModel = await client.call<AnyRecord>('anki', 'upsertModel', {
        id: 'vocab-triple',
        name: 'Vocab Triple',
        type: 'standard',
        fields: ['Word', 'Meaning', 'Example'],
        templates: [
          {
            name: 'Recognition',
            front: '{{Word}}',
            back: '{{FrontSide}}<hr id=answer>{{Meaning}}{{#Example}}<br><em>{{Example}}</em>{{/Example}}',
          },
          {
            name: 'Recall',
            front: '{{Meaning}}',
            back: '{{FrontSide}}<hr id=answer>{{Word}}',
          },
        ],
        css: '.card { font-family: Georgia; font-size: 20px; }',
      });
      assert.equal(customModel.id, 'vocab-triple');
      assert.deepEqual(customModel.fields, ['Word', 'Meaning', 'Example']);
      assert.equal(customModel.templates.length, 2);
      assert.ok(customModel.css.includes('Georgia'));

      const models = await client.call<AnyRecord[]>('anki', 'listModels');
      const foundCustom = models.find((m) => m.id === 'vocab-triple');
      assert.ok(foundCustom);
      assert.equal(foundCustom.templates.length, 2);

      const preview0 = await client.call<AnyRecord>('anki', 'previewNote', {
        modelId: 'vocab-triple',
        fields: { Word: 'ephemeral', Meaning: 'short-lived', Example: 'ephemeral bloom' },
        ord: 0,
      });
      assert.ok(preview0.front.includes('ephemeral'));
      assert.ok(preview0.back.includes('short-lived'));
      assert.ok(preview0.back.includes('ephemeral bloom'));
      assert.deepEqual(preview0.ords, [0, 1]);

      const previewNoExample = await client.call<AnyRecord>('anki', 'previewNote', {
        modelId: 'vocab-triple',
        fields: { Word: 'ephemeral', Meaning: 'short-lived', Example: '' },
        ord: 0,
      });
      assert.ok(previewNoExample.back.includes('short-lived'));
      assert.equal(previewNoExample.back.includes('ephemeral bloom'), false);

      const preview1 = await client.call<AnyRecord>('anki', 'previewNote', {
        modelId: 'vocab-triple',
        fields: { Word: 'ephemeral', Meaning: 'short-lived', Example: '' },
        ord: 1,
      });
      assert.ok(preview1.front.includes('short-lived'));
      assert.ok(preview1.back.includes('ephemeral'));

      const customNote = await client.call<AnyRecord>('anki', 'upsertNote', {
        modelId: 'vocab-triple',
        lectureIds: [parentLec.id],
        fields: { Word: 'ubiquitous', Meaning: 'everywhere', Example: 'smartphones are ubiquitous' },
      });
      assert.equal(customNote.cards.length, 2);
      assert.equal(customNote.note.modelId, 'vocab-triple');

      // 测试 addNotesToLecture / removeNotesFromLecture / setNoteLectures
      const l3 = await client.call<AnyRecord>('anki', 'upsertLecture', { name: 'CS101::L3' });
      const addedRes = await client.call<AnyRecord>('anki', 'addNotesToLecture', {
        lectureId: l3.id,
        noteIds: [sharedNoteId],
      });
      assert.equal(addedRes.count, 1);
      assert.equal((await client.call<AnyRecord[]>('anki', 'listCards', { lectureId: l3.id })).length, 1);

      const removedRes = await client.call<AnyRecord>('anki', 'removeNotesFromLecture', {
        lectureId: l3.id,
        noteIds: [sharedNoteId],
      });
      assert.equal(removedRes.count, 1);
      assert.equal((await client.call<AnyRecord[]>('anki', 'listCards', { lectureId: l3.id })).length, 0);

      const setRes = await client.call<AnyRecord>('anki', 'setNoteLectures', {
        noteId: sharedNoteId,
        lectureIds: [l3.id],
      });
      assert.deepEqual(setRes.lectureIds, [l3.id]);
      assert.deepEqual(setRes.lectureNames, ['CS101::L3']);

      // 被笔记引用时拒绝删除自定义模型；内置 basic 模型也拒绝删除
      const delRefErr = await client.request('anki', 'deleteModel', { id: 'vocab-triple' });
      assert.equal(delRefErr.ok, false);
      assert.equal(delRefErr.error?.code, 'INVALID_PARAMS');

      const delBuiltinErr = await client.request('anki', 'deleteModel', { id: 'basic' });
      assert.equal(delBuiltinErr.ok, false);
      assert.equal(delBuiltinErr.error?.code, 'INVALID_PARAMS');

      // 删除引用笔记后可正常删除自定义模型
      await client.call('anki', 'deleteNotes', { noteIds: [customNote.note.id] });
      const delOk = await client.call<AnyRecord>('anki', 'deleteModel', { id: 'vocab-triple' });
      assert.equal(delOk.deleted, true);

      const modelsAfter = await client.call<AnyRecord[]>('anki', 'listModels');
      assert.equal(modelsAfter.some((m) => m.id === 'vocab-triple'), false);
    } finally {
      await gateway.dispose();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('5. 无损自动投影 (ensureLecturesBootstrapped) + UniCardsStore (TS) 讲义与自定义模板对等验证', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'unianki-bootstrap-ts-'));
    const nativeDir = path.join(tmpDir, 'native');
    const tsDir = path.join(tmpDir, 'ts');
    await fs.mkdir(nativeDir, { recursive: true });
    await fs.mkdir(tsDir, { recursive: true });

    try {
      // A. Native: 先建 Deck 与 Note，不建 Lecture -> 首次 listLectures 自动投影，且空 Default 不生成空 Lecture
      const nativeStore = createUniAnkiStore(nativeDir);
      try {
        const deck = await nativeStore.upsertDeck({ name: 'Math::LinearAlgebra', dailyNewLimit: 10 });
        const n = await nativeStore.upsertNote({
          modelId: 'basic',
          deckId: deck.id,
          fields: { Front: 'Eigenvalue def', Back: 'Av = lambda v' },
        });
        const projected = await nativeStore.listLectures();
        assert.equal(projected.some((l) => l.name === 'Default'), false);
        const leafProjected = projected.find((l) => l.name === 'Math::LinearAlgebra');
        assert.ok(leafProjected);
        assert.equal(projected.length, 2); // Math (ancestor deck) + Math::LinearAlgebra
        assert.equal(leafProjected.noteCount, 1);
        assert.equal(leafProjected.totalCount, 1);
        const cards = await nativeStore.listCards({ lectureId: leafProjected.id });
        assert.equal(cards.length, 1);
        assert.equal(cards[0]!.note.id, n.note.id);
      } finally {
        await nativeStore.dispose();
      }

      // B. TS UniCardsStore: M:N Lectures + Custom Model + Auto-projection
      const tsStore = new UniCardsStore(tsDir);
      try {
        const d = await tsStore.upsertDeck({ name: 'Bio::Cell' });
        await tsStore.upsertNote({
          modelId: 'basic',
          deckId: d.id,
          fields: { Front: 'Mitochondria', Back: 'Powerhouse of the cell' },
        });
        const bootstrapped = await tsStore.listLectures();
        assert.equal(bootstrapped.some((l) => l.name === 'Default'), false);
        assert.equal(bootstrapped.length, 2); // Bio + Bio::Cell
        assert.ok(bootstrapped.some((l) => l.name === 'Bio::Cell' && l.noteCount === 1));

        const l1 = await tsStore.upsertLecture({ name: 'Bio::L1' });
        const l2 = await tsStore.upsertLecture({ name: 'Bio::L2' });
        const custom = await tsStore.upsertModel({
          id: 'ts-triple',
          name: 'TS Triple',
          fields: ['Term', 'Def', 'Hint'],
          templates: [
            {
              name: 'Forward',
              front: '{{Term}}',
              back: '{{FrontSide}}\n\n---\n\n{{Def}}{{#Hint}}\n\nHint: {{Hint}}{{/Hint}}',
            },
          ],
        });
        assert.equal(custom.id, 'ts-triple');
        const noteRes = await tsStore.upsertNote({
          modelId: 'ts-triple',
          lectureIds: [l1.id, l2.id],
          fields: { Term: 'ATP', Def: 'Adenosine triphosphate', Hint: 'Energy' },
        });
        assert.equal(noteRes.cards.length, 1);
        assert.equal((await tsStore.listCards({ lectureId: l1.id })).length, 1);
        assert.equal((await tsStore.listCards({ lectureId: l2.id })).length, 1);

        await tsStore.answer({ cardId: noteRes.cards[0]!.id, rating: 3 });
        const l2After = await tsStore.listCards({ lectureId: l2.id });
        assert.equal(l2After[0]!.card.reps, 1);

        await tsStore.deleteLecture({ id: l1.id, deleteOrphanNotes: true });
        assert.equal((await tsStore.listCards({ lectureId: l2.id })).length, 1);
      } finally {
        await tsStore.dispose();
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
