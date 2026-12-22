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
    entryPoints: [
        path.join(root, 'src/deckTree.ts'),
        path.join(root, 'src/editorHelpers.ts'),
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outdir,
    logLevel: 'silent',
})

const { buildLectureTree } = require(path.join(outdir, 'deckTree.js'))
const {
    AUTO_SAVE_DEBOUNCE_MS,
    TEMPLATE_PRESETS,
    buildTemplateSampleFields,
    formatAutoSaveTime,
    hasNonEmptyFieldContent,
    isBuiltinModelId,
    normalizeUpsertModelPayload,
    renderTemplateSamplePreview,
    sanitizeFieldName,
    shouldTriggerAutoSave,
} = require(path.join(outdir, 'editorHelpers.js'))

test('buildLectureTree: constructs Course::Lecture hierarchy and clamps M:N shared counts non-negatively', () => {
    const mkLec = (id, name, n, l, d, t, noteCount) => ({
        id,
        name,
        description: `${name} desc`,
        dailyNewLimit: 20,
        dailyReviewLimit: 200,
        desiredRetention: 0.9,
        createdAt: 1,
        updatedAt: 1,
        newCount: n,
        learningCount: l,
        dueCount: d,
        totalCount: t,
        noteCount,
    })

    const tree = buildLectureTree([
        mkLec('l_root', 'CS101', 1, 0, 1, 1, 1),
        mkLec('l_1', 'CS101::Lecture 01', 1, 0, 1, 1, 1),
        mkLec('l_2', 'CS101::Lecture 02', 1, 0, 1, 1, 1),
        mkLec('l_bio', 'Biology::Genetics', 2, 1, 0, 3, 2),
    ])

    assert.equal(tree.length, 2)
    const bio = tree.find((n) => n.deck.name === 'Biology')
    assert.equal(bio.virtual, true)
    assert.equal(bio.collapsibleState, 'expanded')
    assert.equal(bio.deck.totalCount, 3)
    assert.equal(bio.children[0].lecture.noteCount, 2)

    const cs = tree.find((n) => n.deck.name === 'CS101')
    assert.equal(cs.virtual, false)
    assert.equal(cs.deck.totalCount, 1)
    assert.equal(cs.children.length, 2)
})

test('Template Studio helpers: 4 presets, field sanitization, payload normalization, and preview rendering', () => {
    assert.equal(TEMPLATE_PRESETS.length, 4)
    assert.deepEqual(
        TEMPLATE_PRESETS.map((p) => p.label),
        ['概念 + 例题 + 推导', '术语 + 助记 + 语境', '标准问答', '完形填空'],
    )
    assert.equal(sanitizeFieldName('  {{示例, 字段}}  '), '示例 字段')

    const norm = normalizeUpsertModelPayload({
        name: '概念与推导',
        type: 'standard',
        fields: ['概念', '概念', ' {核心定义,} '],
        templates: [{ name: 'Card 1', front: '{{概念}}', back: '{{FrontSide}}<hr>{{核心定义}}' }],
        css: '.card {}',
    })
    assert.equal(norm.ok, true)
    assert.deepEqual(norm.payload.fields, ['概念', '核心定义'])

    assert.equal(isBuiltinModelId('basic'), true)
    assert.equal(isBuiltinModelId('basic-reversed'), true)
    assert.equal(isBuiltinModelId('cloze'), true)
    assert.equal(isBuiltinModelId('custom-model'), false)

    const sample = buildTemplateSampleFields(['概念', '核心定义'], 'standard')
    const rendered = renderTemplateSamplePreview(
        { front: '<h3>{{概念}}</h3>', back: '{{FrontSide}}<hr>{{核心定义}}' },
        sample,
        'standard',
    )
    assert.equal(rendered.front, '<h3>[示例 概念]</h3>')
    assert.equal(rendered.back, '<h3>[示例 概念]</h3><hr>[示例 核心定义]')
})

test('Auto-Save helpers: 700ms debounce, blank-draft guard, and clock formatting', async () => {
    assert.equal(AUTO_SAVE_DEBOUNCE_MS, 700)
    assert.equal(hasNonEmptyFieldContent({ Front: '', Back: '   \n\t  ' }), false)
    assert.equal(hasNonEmptyFieldContent({ Front: 'Euler', Back: '' }), true)

    assert.equal(shouldTriggerAutoSave({ noteId: null, dirty: true, fields: { Front: '  ', Back: '' } }), false)
    assert.equal(shouldTriggerAutoSave({ noteId: null, dirty: true, fields: { Front: 'X', Back: '' } }), true)
    assert.equal(shouldTriggerAutoSave({ noteId: 'note_1', dirty: true, fields: { Front: '', Back: '' } }), true)
    assert.equal(shouldTriggerAutoSave({ noteId: 'note_1', dirty: false, fields: { Front: 'X', Back: '' } }), false)

    const clock = formatAutoSaveTime(new Date(2026, 10, 28, 9, 5, 3).getTime())
    assert.equal(clock, '09:05:03')

    let saves = 0
    let timer = null
    const schedule = (editor, delayMs = 30) => {
        if (timer) clearTimeout(timer)
        if (!shouldTriggerAutoSave(editor)) return
        timer = setTimeout(() => { saves += 1 }, delayMs)
    }
    schedule({ noteId: null, dirty: true, fields: { Front: '   ' } })
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(saves, 0)

    schedule({ noteId: null, dirty: true, fields: { Front: 'A' } })
    schedule({ noteId: null, dirty: true, fields: { Front: 'AB' } })
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(saves, 1)
})
