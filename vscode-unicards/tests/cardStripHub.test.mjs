import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const outdir = fs.mkdtempSync(path.join(tmpdir(), 'unicards-test-'))
test.after(() => fs.rmSync(outdir, { recursive: true, force: true }))

await build({
    entryPoints: [path.join(root, 'src/cardStripHub.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['vscode'],
    outfile: path.join(outdir, 'cardStripHub.cjs'),
    logLevel: 'silent',
})

const {
    resolveSingleActiveCardIndex,
    computeSteppedIndex,
    formatCardSnippet,
    computeCardPositionText,
    toCardStripRows,
    CardStripHub,
} = require(path.join(outdir, 'cardStripHub.cjs'))

test('computeSteppedIndex: handles empty, draft, clamping, and normal stepping', () => {
    assert.equal(computeSteppedIndex(0, 0, 1), -1)
    assert.equal(computeSteppedIndex(0, -3, -1), -1)
    assert.equal(computeSteppedIndex(-1, 5, 1), 0)
    assert.equal(computeSteppedIndex(-1, 5, -1), 4)
    assert.equal(computeSteppedIndex(0, 5, -1), 0)
    assert.equal(computeSteppedIndex(4, 5, 1), 4)
    assert.equal(computeSteppedIndex(1, 5, 1), 2)
    assert.equal(computeSteppedIndex(3, 5, -1), 2)
})

test('formatCardSnippet: strips HTML/MathML annotations, decodes entities, and truncates cleanly', () => {
    assert.equal(formatCardSnippet('<p>Hello <b>World</b> &amp; <i>Anki</i></p>', 64), 'Hello World & Anki')
    assert.equal(
        formatCardSnippet('<p>Formula <span class="uc-math"><math><annotation encoding="application/x-tex">e^{i\\pi}</annotation><mi>e</mi></math></span></p>', 64),
        'Formula e',
    )
    const truncated = formatCardSnippet('<p>' + 'A'.repeat(40) + '</p>', 10)
    assert.equal(truncated.length, 10)
    assert.equal(truncated.endsWith('…'), true)
    assert.equal(formatCardSnippet('', 20), '')
})

test('computeCardPositionText: formats new draft, empty, unselected, and active positions', () => {
    assert.equal(computeCardPositionText(0, 10, true), '新建草稿')
    assert.equal(computeCardPositionText(-1, 0, false), '0 / 0')
    assert.equal(computeCardPositionText(-1, 8, false), '0 / 8')
    assert.equal(computeCardPositionText(0, 8, false), '1 / 8')
    assert.equal(computeCardPositionText(2, 24, false), '3 / 24')
    assert.equal(computeCardPositionText(99, 5, false), '5 / 5')
})

test('CardStripHub: subscriptions, state normalization, and action delegation', async () => {
    const hub = CardStripHub.getInstance()
    hub.reset()

    const snapshots = []
    const sub = hub.onDidChangeState((s) => snapshots.push(s))

    const rows = toCardStripRows([
        {
            card: {
                id: 'c1', noteId: 'n1', deckId: 'd1', ord: 0, state: 'new',
                due: Date.now() - 1000, intervalDays: 0, stability: 0, difficulty: 0,
                lapses: 0, reps: 0, flag: 0, suspended: false,
            },
            note: { id: 'n1', modelId: 'basic', deckId: 'd1', fields: { Front: 'F1', Back: 'B1' }, tags: [], createdAt: 1, updatedAt: 1 },
            deckName: 'TestDeck',
            lectureIds: ['lec1', 'lec2'],
            lectureNames: ['CS101::L1', 'AI::L2'],
            frontPreview: '<p>First Card</p>',
            backPreview: '<p>Back 1</p>',
        },
        {
            card: {
                id: 'c2', noteId: 'n2', deckId: 'd1', ord: 0, state: 'review',
                due: Date.now() + 86_400_000 * 3, intervalDays: 3, stability: 4.5, difficulty: 5,
                lapses: 1, flag: 2, suspended: false,
            },
            note: { id: 'n2', modelId: 'basic', deckId: 'd1', fields: { Front: 'F2', Back: 'B2' }, tags: [], createdAt: 1, updatedAt: 1 },
            deckName: 'TestDeck',
            lectureIds: ['lec1'],
            lectureNames: ['CS101::L1'],
            frontPreview: '<p>Second Card</p>',
            backPreview: '<p>Back 2</p>',
        },
    ])

    hub.updateState({
        lectureId: 'lec1',
        lectureName: 'CS101::L1',
        deckId: 'd1',
        deckName: 'CS101::L1',
        rows,
        total: rows.length,
        selectedNoteId: 'n2',
        selectedCardId: 'c2',
    })

    assert.equal(hub.getState().activeIndex, 1)
    assert.equal(hub.getState().rows[0].snippet, 'First Card')
    assert.deepEqual(hub.getState().rows[0].lectureNames, ['CS101::L1', 'AI::L2'])
    assert.equal(snapshots.length, 1)

    const calls = []
    const unregister = hub.registerActions({
        selectCard: (noteId, cardId) => { calls.push(['select', noteId, cardId]) },
        stepCard: (delta) => { calls.push(['step', delta]) },
        search: (query) => { calls.push(['search', query]) },
        newNote: (deckId) => { calls.push(['new', deckId]) },
        cardAction: (action, cardIds) => { calls.push(['action', action, cardIds]) },
        openEdit: (opts) => { calls.push(['edit', opts?.noteId]) },
    })

    await hub.selectCard('n1', 'c1')
    await hub.stepCard(-1)
    await hub.search('is:due')
    await hub.newNote('d1')
    await hub.cardAction('suspend', ['c1'])
    await hub.openEdit({ noteId: 'n2' })

    assert.deepEqual(calls, [
        ['select', 'n1', 'c1'],
        ['step', -1],
        ['search', 'is:due'],
        ['new', 'd1'],
        ['action', 'suspend', ['c1']],
        ['edit', 'n2'],
    ])

    unregister()
    sub.dispose()
    hub.reset()
})

test('resolveSingleActiveCardIndex: guarantees single active index for same-note adjacent cards, stale activeIndex, and draft mode', () => {
    const items = [
        { cardId: 'c1', noteId: 'n1' },
        { cardId: 'c2', noteId: 'n1' },
        { cardId: 'c3', noteId: 'n2' },
    ]

    // isNewDraft -> -1 regardless of selectedCardId / activeIndex
    assert.equal(
        resolveSingleActiveCardIndex(items, {
            isNewDraft: true,
            activeIndex: 1,
            selectedCardId: 'c2',
            selectedNoteId: 'n1',
        }),
        -1,
    )

    // Stale activeIndex (0) vs fresh selectedCardId ('c2') sharing same noteId ('n1') -> must resolve strictly to 1
    assert.equal(
        resolveSingleActiveCardIndex(items, {
            isNewDraft: false,
            activeIndex: 0,
            selectedCardId: 'c2',
            selectedNoteId: 'n1',
        }),
        1,
    )

    // Without selectedCardId, prefer valid activeIndex when it matches selectedNoteId
    assert.equal(
        resolveSingleActiveCardIndex(items, {
            isNewDraft: false,
            activeIndex: 1,
            selectedCardId: null,
            selectedNoteId: 'n1',
        }),
        1,
    )

    // Without selectedCardId, if activeIndex points to a different note, fall back to first row of selectedNoteId
    assert.equal(
        resolveSingleActiveCardIndex(items, {
            isNewDraft: false,
            activeIndex: 2,
            selectedCardId: null,
            selectedNoteId: 'n1',
        }),
        0,
    )

    // Empty list -> -1
    assert.equal(resolveSingleActiveCardIndex([], { activeIndex: 0, selectedCardId: 'c1' }), -1)
})

test('CardStripHub: monotonic stepping across adjacent cards sharing the same noteId (0 -> 1 -> 2 -> 1 -> 0)', async () => {
    const hub = CardStripHub.getInstance()
    hub.reset()

    const rows = toCardStripRows([
        {
            card: {
                id: 'c1', noteId: 'n1', deckId: 'd1', ord: 0, state: 'new',
                due: Date.now() - 1000, intervalDays: 0, stability: 0, difficulty: 0,
                lapses: 0, reps: 0, flag: 0, suspended: false,
            },
            note: { id: 'n1', modelId: 'cloze', deckId: 'd1', fields: { Text: '{{c1::Alpha}} {{c2::Beta}}' }, tags: [], createdAt: 1, updatedAt: 1 },
            deckName: 'ClozeDeck',
            lectureIds: ['lec1'],
            lectureNames: ['Bio::L1'],
            frontPreview: '<p>[...] Beta</p>',
            backPreview: '<p>Alpha Beta</p>',
        },
        {
            card: {
                id: 'c2', noteId: 'n1', deckId: 'd1', ord: 1, state: 'new',
                due: Date.now() - 1000, intervalDays: 0, stability: 0, difficulty: 0,
                lapses: 0, reps: 0, flag: 0, suspended: false,
            },
            note: { id: 'n1', modelId: 'cloze', deckId: 'd1', fields: { Text: '{{c1::Alpha}} {{c2::Beta}}' }, tags: [], createdAt: 1, updatedAt: 1 },
            deckName: 'ClozeDeck',
            lectureIds: ['lec1'],
            lectureNames: ['Bio::L1'],
            frontPreview: '<p>Alpha [...]</p>',
            backPreview: '<p>Alpha Beta</p>',
        },
        {
            card: {
                id: 'c3', noteId: 'n2', deckId: 'd1', ord: 0, state: 'review',
                due: Date.now() + 86_400_000, intervalDays: 1, stability: 2.0, difficulty: 4,
                lapses: 0, reps: 1, flag: 0, suspended: false,
            },
            note: { id: 'n2', modelId: 'basic', deckId: 'd1', fields: { Front: 'Gamma', Back: 'Delta' }, tags: [], createdAt: 2, updatedAt: 2 },
            deckName: 'ClozeDeck',
            lectureIds: ['lec1'],
            lectureNames: ['Bio::L1'],
            frontPreview: '<p>Gamma</p>',
            backPreview: '<p>Delta</p>',
        },
    ])

    hub.updateState({
        lectureId: 'lec1',
        lectureName: 'Bio::L1',
        deckId: 'd1',
        deckName: 'Bio::L1',
        rows,
        total: rows.length,
        activeIndex: 0,
        selectedNoteId: 'n1',
        selectedCardId: 'c1',
        isNewDraft: false,
    })

    // Simulate BrowserPanel action handler using resolveSingleActiveCardIndex + computeSteppedIndex
    const unregister = hub.registerActions({
        stepCard: (delta) => {
            const cur = hub.getState()
            const curIdx = resolveSingleActiveCardIndex(cur.rows, cur)
            const nextIdx = computeSteppedIndex(curIdx, cur.rows.length, delta)
            const target = cur.rows[nextIdx]
            if (!target) return
            hub.updateState({
                activeIndex: nextIdx,
                selectedNoteId: target.noteId,
                selectedCardId: target.cardId,
                isNewDraft: false,
            })
        },
    })

    assert.equal(hub.getState().activeIndex, 0)
    assert.equal(hub.getState().selectedCardId, 'c1')

    await hub.stepCard(1)
    assert.equal(hub.getState().activeIndex, 1)
    assert.equal(hub.getState().selectedCardId, 'c2')
    assert.equal(hub.getState().selectedNoteId, 'n1')

    await hub.stepCard(1)
    assert.equal(hub.getState().activeIndex, 2)
    assert.equal(hub.getState().selectedCardId, 'c3')
    assert.equal(hub.getState().selectedNoteId, 'n2')

    await hub.stepCard(-1)
    assert.equal(hub.getState().activeIndex, 1)
    assert.equal(hub.getState().selectedCardId, 'c2')
    assert.equal(hub.getState().selectedNoteId, 'n1')

    await hub.stepCard(-1)
    assert.equal(hub.getState().activeIndex, 0)
    assert.equal(hub.getState().selectedCardId, 'c1')
    assert.equal(hub.getState().selectedNoteId, 'n1')

    // Stale activeIndex pushed with fresh selectedCardId normalizes strictly to selectedCardId
    hub.updateState({ activeIndex: 0, selectedNoteId: 'n1', selectedCardId: 'c2', isNewDraft: false })
    assert.equal(hub.getState().activeIndex, 1)
    assert.equal(hub.getState().selectedCardId, 'c2')

    // isNewDraft clears active selection
    hub.updateState({ isNewDraft: true })
    assert.equal(hub.getState().activeIndex, -1)
    assert.equal(hub.getState().selectedCardId, null)

    unregister()
    hub.reset()
})
