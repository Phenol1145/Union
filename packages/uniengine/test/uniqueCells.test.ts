import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import test from 'node:test'
import { parseUmFile, isMindMapDocument } from '@uni/unimap-engine'
import { inspectBlock } from '@uni/presentation'
import { KernelDatasetStore } from '@uni/unidataengine/dataset'
import { createEngineKernels } from '@uni/unidataengine/kernels'
import * as product from '@uni/unidataengine/product'

const source = 'globalThis.__unexpected = 1\r\n// <script>alert(1)</script>\n'
const formula = '\\frac{1}{2}'
const workspace = 'hidden-workspace'
const actor = { userId: 'hidden-user', workspaceId: workspace }
const tensorId = 'hidden-table'
const pin = { workspace, id: 'hidden-graph', revision: 'hidden-version' }
const fields = ['code', 'formula', 'value', 'ref', 'hidden']
const targets = ['um', 'html', 'svg', 'pdf', 'docx']
const acceptedLosses = ['formula.source', 'page.layout', 'code.layout']
const forbidden = /hidden-|private-neighbor|file:\/\/|\/Users\/|pointerRef|tableView|codeView/

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'unique-test-'))
  const vaultRoot = join(root, 'hidden-library')
  const kernels = createEngineKernels({ vaultRoot, dbPath: join(root, 'hidden.sqlite') })
  const store = new KernelDatasetStore(kernels)
  function stop() { if (!kernels.db.isClosed()) kernels.dispose() }
  t.after(() => { stop(); rmSync(root, { recursive: true, force: true }) })
  kernels.pointer.typed.compose({ pin, expectedHead: null, content: { v: 1, kind: 'value', type: 'text', value: '取自图' } })
  const row = {
    id: 'selected',
    cells: { code: source, formula, value: 0, hidden: 'private-neighbor',
      ref: { v: 1, kind: 'ref', target: pin, selection: { kind: 'object' } } },
    cellTypes: { code: { kind: 'code', language: 'js' }, formula: { kind: 'formula' } },
  }
  function save(replacement = source) {
    store.save('tables', tensorId, { id: tensorId, name: 'hidden-table', columns: fields.map(id => ({ id, name: id })),
      rows: [{ ...row, cells: { ...row.cells, code: replacement } }] })
  }
  save()
  const tensor = store.tensors.read(tensorId)
  const [code, math, value, ref, hidden] = fields.map((_, i) => tensor.ref(tensor.at(0, i).id, 'live'))
  const access = {
    actor, workspace,
    authorize: request => request.userId === actor.userId && request.workspaceId === workspace &&
      request.elementId !== hidden.elementId,
    resolveCell: (_, choice) => store.tensors.resolve(choice),
    authorizeGraph: request => request.pin.id === pin.id && request.userId === actor.userId,
    resolveGraph: (_, target) => ({ pin: target, content: kernels.pointer.typed.read(target) }),
  }
  const cells = [code, code, math, value, ref]
  const publish = (target, changes = {}, overrides = {}) =>
    product.compileUnique({ target, cells, acceptedLosses, ...changes }, { ...access, ...overrides })
  return { root, stop, save, store, publish, cells, code, math, ref, hidden, access }
}

test('原 UniMap 编解码器与代码组件能读同一源码的两个位置，来源信息可省略，语言、原文、公式和修订保留', t => {
  const { publish, save, cells, code, math } = fixture(t)
  save('new')
  const pinned = { ...code, revision: 1 }
  const published = publish('um', { cells: [pinned, pinned, code, math, ...cells.slice(3)], includeSource: true })
  const raw = published.content.toString()
  const { document } = parseUmFile(raw)
  assert.equal(isMindMapDocument(document), true)
  assert.doesNotMatch(raw, forbidden)
  const [first, second, live, equation, zero, linked] = document.root.children
  assert.deepEqual(inspectBlock({ kind: 'unimap', node: first }).block, { kind: 'code', language: 'js', source })
  assert.equal(first.text, second.text)
  assert.notEqual(first.id, second.id)
  assert.equal(first.data.note, second.data.note)
  assert.match(first.data.note, /r1$/)
  assert.equal(live.text, 'new')
  assert.match(live.data.note, /r2$/)
  assert.equal(equation.text, formula)
  assert.equal(equation.data.math.display, true)
  assert.equal(zero.text, '0')
  assert.equal(linked.text, '取自图')
  assert.deepEqual(published.receipts.map(r => r.revision), [1, 1, 2, 2, 2, 2])
  assert.deepEqual(published.receipts.at(-1).pin, pin)
  assert.equal(parseUmFile(publish('um').content.toString()).document.root.children[0].data.note, undefined)
  assert.equal(globalThis.__unexpected, undefined)
})

test('HTML、SVG、PDF、DOCX 在写出前逐项说明公式、分页和代码布局降级，未确认不交付', t => {
  const { publish } = fixture(t)
  for (const target of targets.slice(1)) {
    const expected = target === 'html' ? ['formula.source'] :
      target === 'svg' ? ['formula.source', 'code.layout'] : acceptedLosses
    assert.throws(() => publish(target, { acceptedLosses: [] }), error => {
      assert.equal(error.code, 'LOSS_NOT_CONFIRMED')
      assert.equal(error.content, undefined)
      assert.deepEqual(new Set(error.losses.map(loss => loss.code)), new Set(expected))
      return error.losses.every(loss => !loss.confirmed && loss.reason && loss.replacement)
    })
  }
})

test('独立读者只靠五种制品字节读取，移走数据目录后不接入网关、网络和数据库，不含邻列内容', t => {
  const { root, stop, publish } = fixture(t)
  for (const target of targets) {
    const { content, digest, losses } = publish(target)
    assert.equal(Buffer.isBuffer(content), true)
    assert.equal(digest, createHash('sha256').update(content).digest('hex'))
    assert.ok(losses.every(loss => loss.confirmed))
    assert.doesNotMatch(content.toString(), forbidden)
    if (target === 'html' || target === 'svg') assert.doesNotMatch(content.toString(), /<script|onload=|<iframe/i)
    writeFileSync(join(root, 'report.' + target), content)
  }
  stop()
  renameSync(join(root, 'hidden.sqlite'), join(root, 'moved.sqlite'))
  renameSync(join(root, 'hidden-library'), join(root, 'moved-library'))
  const script = `
    import { readFileSync } from 'node:fs'
    import { Socket } from 'node:net'
    import { join } from 'node:path'
    globalThis.fetch = Socket.prototype.connect = () => { throw new Error('offline') }
    const { openUnique } = await import('@uni/unidataengine/product')
    const out = process.argv.slice(2).map(target =>
      openUnique({ target, content: readFileSync(join(process.argv[1], 'report.' + target)) }).values)
    process.stdout.write(JSON.stringify(out))
  `
  const views = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script, root, ...targets],
    { cwd: join(import.meta.dirname, '..'), encoding: 'utf8' }))
  for (const [i, values] of views.entries()) {
    const text = values.map(pair => pair[1]).join('\n').replace(/\s/gu, '')
    assert.doesNotMatch(text, forbidden)
    assert.ok(text.includes('取自图') && text.includes(formula), targets[i])
    assert.equal(text.split('globalThis.__unexpected=1').length, 3)
    if (targets[i] === 'um' || targets[i] === 'html') assert.equal(values.filter(v => v[1] === source).length, 2)
  }
  assert.equal(globalThis.__unexpected, undefined)
})

test('不存在的单元格、替换的身份与版本、图撤权和工作区错配都不能退到缓存或邻列', t => {
  const { publish, code, hidden, access, ref } = fixture(t)
  const publishOne = (choice, overrides) => publish('um', { cells: [choice] }, overrides)
  assert.throws(() => publishOne(hidden), { code: 'EXPORT_DENIED' })
  assert.throws(() => publishOne(code, { actor: { ...actor, workspaceId: 'other' } }), { code: 'EXPORT_DENIED' })
  assert.throws(() => publishOne(code, { authorize: r => r.revision === 'live' }), { code: 'EXPORT_DENIED' })
  assert.throws(() => publishOne(code, { resolveCell: () => access.resolveCell(actor, hidden) }), { code: 'STALE_CELL' })
  assert.throws(() => publishOne({ ...code, revision: 2 }, { resolveCell: () => access.resolveCell(actor, code) }),
    { code: 'STALE_CELL' })
  assert.throws(() => publishOne({ ...code, revision: 900 }), { code: 'UNRESOLVED' })
  assert.throws(() => publishOne(ref, { authorizeGraph: undefined }), { code: 'EXPORT_DENIED' })
  assert.throws(() => publishOne(ref, { resolveGraph: () => ({ pin: { ...pin, revision: 'other' },
    content: access.resolveGraph(actor, pin).content }) }), { code: 'STALE_GRAPH' })
  let allowed = true
  assert.throws(() => publish('html', {}, { authorize: () => allowed,
    resolveGraph: (_, target) => { allowed = false; return access.resolveGraph(actor, target) } }),
    { code: 'EXPORT_DENIED' })
})

test('切片不混用不同的实时版本，私有路径与未解析的复合内容不进入原生导图', t => {
  const { publish, save, access, code, math } = fixture(t)
  let changed = false
  assert.throws(() => publish('um', { cells: [code, math] }, { resolveCell: (actor, choice) => {
    const cell = access.resolveCell(actor, choice)
    if (!changed) save('changed')
    changed = true
    return cell
  } }), { code: 'STALE_CELL' })
  save('/Users/private-neighbor/doc')
  assert.throws(() => publish('um', { cells: [code] }), { code: 'PRIVATE_CONTENT' })
  assert.throws(() => publish('html', { cells: [] }), { code: 'INVALID_SELECTION' })
})

test('矩阵换行与宏保留原文，公式里的 UNC、本机目录和内部锚点照常拒绝', t => {
  const { math, access, publish } = fixture(t)
  const row = access.resolveCell(actor, math)
  function formulaArtifact(target, value) {
    return publish(target, { cells: [math] }, { resolveCell: () => ({ ...row, value: { ...row.value, value } }) })
  }
  const matrix = String.raw`\begin{pmatrix}a&b\\c&d\end{pmatrix}`
  const sources = [matrix, String.raw`\begin{bmatrix}1&2\\3&4\\5&6\end{bmatrix}`,
    String.raw`\begin{aligned}a&=b\\c&=d\end{aligned}`,
    String.raw`\gdef\f{a}\f`, String.raw`\frac{`]
  for (const target of ['um', 'html', 'svg']) {
    for (const value of sources) {
      const { values } = product.openUnique(formulaArtifact(target, value))
      assert.equal(values.at(-1)[1], value)
    }
    for (const path of [String.raw`\\server\private\doc`, String.raw`\\server\\private`, String.raw`C:\Users\private`,
      '/Users/internal', 'file:///internal', 'ptr:secret', 'vault://private']) {
      assert.throws(() => formulaArtifact(target, matrix.replace('a&b', 'a&' + path)), { code: 'PRIVATE_CONTENT' })
      assert.throws(() => formulaArtifact(target, matrix + path), { code: 'PRIVATE_CONTENT' })
    }
  }
})
