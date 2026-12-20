import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { exportDesignBoard } from './design-medium.mjs'
import { DbKernel } from '../../packages/uniengine/dist/kernels/db/index.js'
import { parseSvgToNodes } from '../../packages/uniengine/dist/design/index.js'

function sandbox(t) {
  const directory = mkdtempSync(join(tmpdir(), 'union-design-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

test('无界面样例可重复执行，独立 SVG 内容一致', t => {
  const directory = sandbox(t)
  const command = fileURLToPath(new URL('./design-medium.mjs', import.meta.url))
  const run = name => {
    const path = join(directory, name)
    const result = spawnSync(process.execPath, [command, path], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    const bytes = readFileSync(path)
    assert.equal(JSON.parse(result.stdout).sha256, createHash('sha256').update(bytes).digest('hex'))
    return bytes.toString()
  }
  const svg = run('first.svg')
  assert.equal(run('second.svg'), svg)
  assert.deepEqual(readdirSync(directory).sort(), ['first.svg', 'second.svg'])
  const { width, height, nodes } = parseSvgToNodes(svg)
  assert.deepEqual([width, height], [840, 360])
  assert.deepEqual(nodes.filter(n => n.type === 'text').map(n => n.text), ['光合作用'])
})

const medium = (type, value) => ({ version: 1, value: { type, value } })
const card = {
  title: medium('text', '光合作用'),
  width: medium('integer', 840),
  height: medium('number', 360),
}

test('选中三个字段，移走原库后仍能读取分数尺寸和原文，标签不能成为 SVG 元素', t => {
  const directory = sandbox(t)
  const source = join(directory, 'source.sqlite')
  const db = new DbKernel({ path: source })
  const title = '叶 & "光" </text><script>1</script> \' 🌿'
  let selection
  try {
    db.sqlExec('CREATE TABLE terms (id INTEGER PRIMARY KEY, title TEXT, width REAL, height INTEGER, note TEXT)')
    db.sqlExec("INSERT INTO terms VALUES (1, '邻行', 400, 160, '隐藏列'), (2, ?, 720.5, 240, '私密备注')", [title])
    const [row] = db.sqlQuery('SELECT title, width, height FROM terms WHERE id = 2')
    const field = (name, type) => ({
      ...medium(type, row[name]),
      source: { uri: 'unidataset://tables/terms#cell=2:' + name, version: 'a'.repeat(64) },
    })
    selection = { title: field('title', 'text'), width: field('width', 'number'), height: field('height', 'integer') }
  } finally {
    db.close()
  }
  rmSync(source)
  const path = join(directory, 'selected.svg')
  exportDesignBoard(selection, path)
  assert.deepEqual(readdirSync(directory), ['selected.svg'])
  const svg = readFileSync(path, 'utf8')
  assert.match(svg, /&lt;\/text&gt;&lt;script&gt;1&lt;\/script&gt;/)
  assert.doesNotMatch(svg, /<script|<image|<foreignObject|\shref=|unidataset:|sqlite|邻行|隐藏列|私密备注/i)
  const { width, height, nodes } = parseSvgToNodes(svg)
  assert.deepEqual([width, height], [720.5, 240])
  assert.deepEqual(nodes.filter(n => n.type === 'text').map(n => n.text), [title])
})

test('拒绝无值指针、歧义字段、空标题和 XML 非法字符', t => {
  const directory = sandbox(t)
  const path = join(directory, 'invalid.svg')
  const ref = { version: 1, ref: 'unidataset://tables/terms#cell=2:title' }
  for (const bad of [
    { title: ref }, { width: ref }, { title: { ...ref, ...card.title } },
    { title: medium('boolean', true) }, { title: medium('text', '   ') },
    { title: medium('text', 'a\u0001b') }, { title: medium('text', '\uFFFF') },
    { title: medium('text', '\uD800') }, { title: medium('text', 'A\nB') },
    { title: medium('text', 'A\u2028B') }, { title: medium('text', ' A') },
    { title: undefined }, { note: medium('text', '隐藏字段') },
  ]) {
    assert.throws(() => exportDesignBoard({ ...card, ...bad }, path), TypeError)
  }
  assert.deepEqual(readdirSync(directory), [])
})

test('宽高只能用有限且在范围内的数值，不能借引擎默认尺寸补齐', t => {
  const directory = sandbox(t)
  const path = join(directory, 'invalid.svg')
  for (const dimension of ['width', 'height']) {
    for (const bad of [
      640, medium('text', '640'), medium('integer', '640'), medium('integer', 0.5),
      medium('boolean', true), medium('null', null), medium('number', NaN),
      medium('number', Infinity), medium('integer', -1), medium('integer', 0),
      medium('number', 0.5), medium('number', 16385),
    ]) {
      assert.throws(() => exportDesignBoard({ ...card, [dimension]: bad }, path), TypeError)
    }
  }
  assert.deepEqual(readdirSync(directory), [])
})

test('发布失败不会覆盖旧 SVG，也不会留下临时数据库或半个新文件', t => {
  const directory = sandbox(t)
  const path = join(directory, 'original.svg')
  writeFileSync(path, '<svg/>')
  assert.throws(() => exportDesignBoard(card, path), { code: 'EEXIST' })
  assert.equal(readFileSync(path, 'utf8'), '<svg/>')
  assert.deepEqual(readdirSync(directory), ['original.svg'])
})

test('导出时引擎剥离内部锚点导致正文变化，核对失败即放弃交付', t => {
  const directory = sandbox(t)
  const path = join(directory, 'selected.svg')
  const title = medium('text', '原文 ptr:0123456789ABCDEFGHJKMNPQRS')
  assert.throws(() => exportDesignBoard({ ...card, title }, path), /preserve/)
  assert.deepEqual(readdirSync(directory), [])
})

test('不得给其他格式的文件名写入 SVG，尺寸上下界可以精确交付', t => {
  const directory = sandbox(t)
  assert.throws(() => exportDesignBoard(card, join(directory, 'note.md')), TypeError)
  const path = join(directory, 'boundary.svg')
  exportDesignBoard({ ...card, width: medium('integer', 16384), height: medium('number', 1) }, path)
  assert.deepEqual(readdirSync(directory), ['boundary.svg'])
  const { width, height } = parseSvgToNodes(readFileSync(path, 'utf8'))
  assert.deepEqual([width, height], [16384, 1])
})
