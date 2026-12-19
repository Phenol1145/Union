import { join } from 'node:path'
import { renderDoc } from '@uni/presentation'
import { buildTypedViewsFixture } from '../../../scripts/workflow/typed-views.fixture.mjs'
import { ProductExportService } from '../dist/product/index.js'

// Synthetic projected atoms. Export receives only an approved view, never coordinates or a scene.
function project() {
  const width = 720, height = 208
  const rgba = new Uint8Array(width * height * 4)
  const atoms = [[133, 46], [279, 148], [436, 68], [584, 147]]
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let color = [237, 246, 247]
    for (let i = 0; i < atoms.length - 1; i++) {
      const [a, b] = atoms[i], [c, d] = atoms[i + 1]
      const f = Math.min(1, Math.max(0, ((x-a)*(c-a) + (y-b)*(d-b)) / ((c-a)**2 + (d-b)**2)))
      if (Math.hypot(x-a-f*(c-a), y-b-f*(d-b)) < 6) color = [98, 139, 152]
    }
    atoms.forEach(([a,b], i) => {
      if (Math.hypot(x-a, y-b) > 33) return
      const base = i === 0 || i === 3 ? [38, 77, 111] : [5, 133, 125]
      const light = Math.hypot(x-a+12, y-b+14)
      color = base.map(c => Math.round(c * (1.16 - light / 99) + 92 * Math.exp(-light / 9)))
    })
    rgba.set([...color,255], (y * width + x) * 4)
  }
  return { width, height, rgba, revision: 'private-plot-v1', interactive3d: true }
}
export const projection = project()
export const source = '  angle = −45.00\r\n\r\n\t# <静态样例> & 计算记录\r\n' +
  'sample = "' + 'ABCD'.repeat(85) + '"\r\n# END_OF_SAMPLE\r\n'

export function sampleReport(count = 1, wide = false) {
  const { snapshots: { measurement, table, code } } = buildTypedViewsFixture()
  const grid = table.content.block
  if (wide) {
    for (const label of ['原子 A', '原子 B', '原子 C', '原子 D', '单位', '标记']) {
      grid.columns.push({ id: 'extra' + grid.columns.length, label, schema: grid.columns[1].schema })
    }
  }
  const [integer, text] = grid.rows[0].cells
  grid.rows = Array.from({ length: count }, (_, i) => ({
    id: 'row' + i, cells: [{ ...integer, value: i }, { ...text, value: i ? 'R' + String(i).padStart(3, '0') : '007' },
      ...(wide ? ['A', 'B', 'C', 'D', '°', '样本'].map(value => ({ ...text, value })) : [])],
  }))
  code.content.block.source = source
  for (const [roleId, input] of [['table', table.content], ['code', code.content]]) {
    const fields = measurement.content.fields
    fields.push({ roleId, occurrenceId: roleId, order: fields.length, input })
  }
  const field = roleId => ({ path: [{ roleId }] })
  const paragraph = (key, value) => ({ component: 'Text', key, props: { value } })
  const question = [paragraph('question', 'A–B–C–D 的有向二面角是多少？')]
  const answer = [{ component: 'Angle', key: 'angle', props: { hundredths: field('hundredths'), unit: field('unit') } }]
  const root = {
    component: 'Report', key: 'private-report', slots: {
      title: [paragraph('title', '晶体测量报告')],
      body: [
        paragraph('intro', '四原子几何测量　/　合成数据'),
        { component: 'Quiz', key: 'quiz', slots: { question, answer } },
        { component: 'Figure', key: 'plot', props: { resource: 'view3d', alt: '四个原子的静态投影' },
          slots: { fallback: [paragraph('caption', '图 1　按 A、B、C、D 顺序排列的原子示意图')] } },
        { component: 'Table', key: 'table', props: { block: field('table') } },
        { component: 'Code', key: 'code', props: { block: field('code') } },
      ],
    },
  }
  return renderDoc({ v: 1, id: 'sample', revision: '1', input: measurement.schema, root }, measurement)
}

if (import.meta.main) {
  const root = process.argv[2]
  const host = new ProductExportService({ workspaceRoot: join(root, 'source'), productRoot: join(root, 'out') })
  const report = sampleReport(80, true)
  for (const target of ['pdf', 'docx']) {
    const file = host.publishDoc(report, target, 'torsion.' + target, {
      resources: { view3d: projection },
      confirmLosses: ['quiz.expand', 'figure.3d', 'page.layout', 'code.layout', 'table.structure'],
    })
    console.log(target, file.content.length, file.losses.map(l => l.code))
  }
}
