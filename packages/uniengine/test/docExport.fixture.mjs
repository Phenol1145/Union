// Generate synthetic files in an empty test directory, then exit before the offline reader starts.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderDoc } from '@uni/presentation'
import { buildTypedViewsFixture } from '../../../scripts/workflow/typed-views.fixture.mjs'
import { ProductExportService } from '../dist/product/index.js'

const root = process.argv[2]
const workspaceRoot = join(root, 'HOST_ONLY')
const productRoot = join(root, 'out')
mkdirSync(workspaceRoot)
const { measurement: m, table, code } = buildTypedViewsFixture().snapshots
writeFileSync(join(workspaceRoot, 'source.json'), JSON.stringify({ m, table, code }))
for (const [roleId, item] of Object.entries({ table, code })) {
  m.content.fields.push({ order: m.content.fields.length, occurrenceId: roleId, roleId, input: item.content })
}
const field = roleId => ({ path: [{ roleId }] })
const text = (key, value) => ({ key, component: 'Text', props: { value } })
const angle = { key: 'angle', component: 'Angle', props: { hundredths: field('hundredths'), unit: field('unit') } }
const quiz = { key: 'quiz', component: 'Quiz', slots: {
  question: [text('prompt', 'A–B–C–D 的有向二面角是多少？')], answer: [angle],
} }
const block = (component, key) => ({ component, key, props: { block: field(key) } })
const figure = { key: 'figure', component: 'Figure', props: { resource: 'sampleImage', alt: '像素标记' },
  slots: { fallback: [text('caption', '内联图像')] } }
const doc = renderDoc({ v: 1, id: 'report', revision: '1', input: m.schema,
  root: { key: 'root', component: 'Report', slots: {
    title: [text('title', '测量报告')], body: [quiz, block('Table', 'table'), block('Code', 'code'), figure],
  } },
}, m)
const service = new ProductExportService({ workspaceRoot, productRoot })
for (const target of ['html', 'svg']) {
  service.publishDoc(doc, target, 'report.' + target, {
    resources: { sampleImage: { revision: '1', width: 1, height: 1, rgba: Uint8Array.of(12, 23, 42, 255) } },
    confirmLosses: target === 'svg' ? ['quiz.expand', 'table.structure', 'code.layout'] : [],
  })
}
