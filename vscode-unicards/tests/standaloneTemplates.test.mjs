import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const outdir = fs.mkdtempSync(path.join(tmpdir(), 'unicards-test-'))
test.after(() => fs.rmSync(outdir, { recursive: true, force: true }))

await build({
    entryPoints: [
        path.join(root, 'src/artifactsHelpers.ts'),
        path.join(root, 'src/templateStudioHtml.ts'),
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outdir,
    logLevel: 'silent',
})

const {
    DEFAULT_PRESETS,
    basenameFromPath,
    clampRetention,
    formatPresetSummary,
    formatTemplateSummary,
    normalizePresetArtifact,
    normalizeTemplateArtifact,
    parseTagsInput,
    validatePresetArtifact,
    validateTemplateArtifact,
} = require(path.join(outdir, 'artifactsHelpers.js'))

const { renderTemplateStudioHtml } = require(path.join(outdir, 'templateStudioHtml.js'))

test('artifactsHelpers: normalizeTemplateArtifact handles both qfmt/afmt and legacy front/back schemas', () => {
    const fromLegacy = normalizeTemplateArtifact({
        id: 'legacy-1',
        name: 'Legacy QA',
        type: 'standard',
        fields: ['Front', 'Back', 'Front'],
        templates: [{ name: 'Card 1', front: '{{Front}}', back: '{{FrontSide}}<hr>{{Back}}' }],
        css: '.card {}',
    })
    assert.equal(fromLegacy.id, 'legacy-1')
    assert.deepEqual(fromLegacy.fields, ['Front', 'Back'])
    assert.equal(fromLegacy.templates[0].qfmt, '{{Front}}')
    assert.equal(fromLegacy.templates[0].afmt, '{{FrontSide}}<hr>{{Back}}')
    assert.equal(formatTemplateSummary(fromLegacy), '2 字段')

    const fromUat = normalizeTemplateArtifact({
        id: 'cloze-custom',
        name: '自定义填空',
        type: 'cloze',
        fields: ['Text', 'Hint', 'Extra'],
        templates: [{ name: 'Cloze', qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}<hr>{{Extra}}' }],
        filePath: '/vault/.unianki/templates/cloze-custom.uat',
    })
    assert.equal(fromUat.type, 'cloze')
    assert.equal(formatTemplateSummary(fromUat), '3 字段 · Cloze')
    assert.equal(basenameFromPath(fromUat.filePath), 'cloze-custom.uat')
})

test('artifactsHelpers: normalizePresetArtifact & validatePresetArtifact enforce retention 0.70-0.99 and non-negative limits', () => {
    assert.ok(DEFAULT_PRESETS.length >= 1)
    assert.equal(clampRetention(0.5), 0.7)
    assert.equal(clampRetention(1.2), 0.99)
    assert.equal(clampRetention(0.925), 0.93)

    const norm = normalizePresetArtifact({
        id: 'sprint',
        name: '考前冲刺',
        description: '强化复习',
        defaultTemplateId: 'basic',
        dailyNewLimit: 35,
        dailyReviewLimit: 300,
        desiredRetention: 0.95,
        tags: 'math, cs  exam',
    })
    assert.deepEqual(norm.tags, ['math', 'cs', 'exam'])
    assert.equal(formatPresetSummary(norm), '保留 95% · 新 35/天')
    assert.deepEqual(parseTagsInput('a，b;c a'), ['a', 'b', 'c'])

    const badRetention = validatePresetArtifact({
        name: '无效预设',
        dailyNewLimit: 20,
        dailyReviewLimit: 200,
        desiredRetention: 0.5,
    })
    assert.equal(badRetention.ok, false)

    const valid = validatePresetArtifact({
        name: '日常复习',
        description: '默认',
        defaultTemplateId: 'basic',
        dailyNewLimit: 20,
        dailyReviewLimit: 180,
        desiredRetention: 0.9,
        tags: ['daily'],
    })
    assert.equal(valid.ok, true)
    assert.equal(valid.artifact.desiredRetention, 0.9)
    assert.equal(valid.artifact.dailyNewLimit, 20)
})

test('artifactsHelpers: validateTemplateArtifact rejects empty name/fields/faces and accepts valid .uat draft', () => {
    assert.equal(validateTemplateArtifact({ name: '', fields: ['Q'], templates: [{ name: 'C1', qfmt: '{{Q}}', afmt: '' }] }).ok, false)
    assert.equal(validateTemplateArtifact({ name: 'T', fields: [], templates: [{ name: 'C1', qfmt: '{{Q}}', afmt: '' }] }).ok, false)
    assert.equal(validateTemplateArtifact({ name: 'T', fields: ['Q'], templates: [{ name: 'C1', qfmt: '  ', afmt: '' }] }).ok, false)

    const ok = validateTemplateArtifact({
        name: '物理推导',
        type: 'standard',
        fields: ['定理', '推导', '定理'],
        templates: [{ name: 'Card 1', qfmt: '{{定理}}', afmt: '{{FrontSide}}<hr>{{推导}}' }],
        css: '.card {}',
    })
    assert.equal(ok.ok, true)
    assert.deepEqual(ok.artifact.fields, ['定理', '推导'])
    assert.equal(ok.artifact.templates[0].qfmt, '{{定理}}')
})

test('renderTemplateStudioHtml: strict nonce CSP, zero inline handlers, zero colored emoji, valid V8 script', () => {
    const html = renderTemplateStudioHtml(
        {
            mode: 'uat',
            templates: [],
            presets: DEFAULT_PRESETS,
            activeTemplate: null,
            activePreset: null,
            isNew: true,
        },
        'FIXEDNONCE123456',
    )
    assert.ok(html.includes("script-src 'nonce-FIXEDNONCE123456';"))
    assert.ok(html.includes('<script nonce="FIXEDNONCE123456">'))
    assert.equal(/\son(click|change|input|load|error|keydown|keyup|submit|mouseover)="/.test(html), false)
    assert.equal(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(html), false)
    assert.equal(/\b(confirm|alert|prompt)\s*\(/.test(html), false)

    const scriptMatch = html.match(/<script nonce="FIXEDNONCE123456">([\s\S]*?)<\/script>/)
    assert.ok(scriptMatch)
    assert.doesNotThrow(() => new vm.Script(scriptMatch[1], { filename: 'templateStudioHtml.test.js' }))
})
