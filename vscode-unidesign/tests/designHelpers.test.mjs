import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

let tempDir
let helpers
let provenance

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unidesign-unit-'))
  await build({
    entryPoints: [
      path.join(root, 'src', 'designHelpers.ts'),
      path.join(root, 'src', 'designProvenance.ts'),
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outdir: tempDir,
    logLevel: 'silent',
  })
  helpers = require(path.join(tempDir, 'designHelpers.js'))
  provenance = require(path.join(tempDir, 'designProvenance.js'))
})

after(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
})

describe('CSP & HTML Escaping', () => {
  it('escapes HTML special characters and builds strict per-render nonce CSP', () => {
    assert.equal(helpers.escapeHtml('a&b"c\'<d>'), 'a&amp;b&quot;c&#39;&lt;d&gt;')
    assert.equal(
      helpers.buildWebviewCsp('vscode-webview://studio', 'abc-123'),
      "default-src 'none'; img-src vscode-webview://studio data:; style-src vscode-webview://studio 'unsafe-inline'; script-src 'nonce-abc-123';",
    )
  })
})

describe('Geometry, Snap, and Shape Tree Operations', () => {
  it('snaps coordinates to grid when enabled and rounds when disabled', () => {
    assert.equal(helpers.snapValue(19, 8, true), 16)
    assert.equal(helpers.snapValue(21, 8, true), 24)
    assert.equal(helpers.snapValue(19.6, 8, false), 20)
    assert.equal(helpers.clamp(120, 0, 100), 100)
    assert.equal(helpers.clamp(-5, 0, 100), 0)
  })

  it('creates all 8 DesignShapeType nodes cleanly', () => {
    const types = ['frame', 'rect', 'ellipse', 'text', 'path', 'line', 'image', 'component_instance']
    const nodes = types.map((t, i) => helpers.createDefaultShapeNode(t, i, { id: `n-${t}` }))
    assert.equal(nodes.length, 8)
    assert.equal(nodes[0].type, 'frame')
    assert.equal(nodes[0].layoutMode, 'flex')
    assert.equal(nodes[3].type, 'text')
    assert.ok(nodes[3].text.length > 0)
    assert.equal(nodes[4].type, 'path')
    assert.ok(nodes[4].pathData.startsWith('M '))
    assert.equal(nodes[6].type, 'image')
    assert.equal(nodes[7].type, 'component_instance')
  })

  it('flattens, updates, duplicates, reorders, and deletes nested shape trees immutably', () => {
    const tree = [
      {
        id: 'f1',
        name: 'Frame 1',
        type: 'frame',
        x: 10,
        y: 10,
        width: 200,
        height: 150,
        children: [
          { id: 'r1', name: 'Rect 1', type: 'rect', x: 20, y: 20, width: 60, height: 40 },
        ],
      },
      { id: 'e1', name: 'Ellipse 1', type: 'ellipse', x: 250, y: 30, width: 80, height: 80 },
    ]

    const flat = helpers.flattenShapeTree(tree)
    assert.deepEqual(flat.map((x) => `${x.depth}:${x.node.id}`), ['0:f1', '1:r1', '0:e1'])
    assert.equal(helpers.findShapeNodeById(tree, 'r1').name, 'Rect 1')

    const updated = helpers.updateShapeNodeById(tree, 'r1', { x: 48, fill: '#ff0000' })
    assert.equal(helpers.findShapeNodeById(updated, 'r1').x, 48)
    assert.equal(helpers.findShapeNodeById(tree, 'r1').x, 20)

    const dup = helpers.duplicateShapeNodeById(updated, 'r1', 16, 'test')
    assert.equal(dup.duplicatedId, 'r1-test')
    assert.equal(dup.nodes[0].children.length, 2)
    assert.equal(dup.nodes[0].children[1].x, 64)

    const reordered = helpers.reorderShapeNodeById(tree, 'e1', 'up')
    assert.deepEqual(reordered.map((n) => n.id), ['e1', 'f1'])

    const deleted = helpers.deleteShapeNodeById(dup.nodes, 'r1-test')
    assert.equal(deleted[0].children.length, 1)
  })
})

describe('Fallback SVG Builder & W3C Design Token Helpers', () => {
  it('renders fallback SVG with escaped labels and resolved token bindings', () => {
    const svg = helpers.buildFallbackBoardSvg(
      {
        width: 400,
        height: 300,
        background: '#111827',
        nodes: [
          {
            id: 'box<1>',
            name: 'Hero',
            type: 'rect',
            x: 20,
            y: 30,
            width: 120,
            height: 60,
            fill: '#000000',
            tokenBindings: { fill: '{color.primary}' },
          },
          {
            id: 'lbl1',
            name: 'Label',
            type: 'text',
            x: 24,
            y: 40,
            width: 100,
            height: 24,
            text: 'Hello <World>',
            fontSize: 16,
            fill: '#ffffff',
          },
        ],
      },
      { 'color.primary': '#2563eb' },
    )
    assert.ok(svg.startsWith('<svg '))
    assert.ok(svg.includes('data-node-id="box&lt;1&gt;"'))
    assert.ok(svg.includes('fill="#2563eb"'))
    assert.ok(svg.includes('Hello &lt;World&gt;'))
  })

  it('flattens, sets, and deletes W3C DTCG token trees immutably', () => {
    const base = {
      color: {
        $type: 'color',
        primary: { $value: '#3b82f6', $description: 'Brand blue' },
        accent: { $value: '{color.primary}' },
      },
      spacing: {
        sm: { $type: 'dimension', $value: '8px' },
      },
    }
    const flat = helpers.flattenW3CTokens(base)
    assert.equal(flat.length, 3)
    assert.equal(flat[0].path, 'color.primary')
    assert.equal(flat[0].type, 'color')
    assert.equal(flat[1].isAlias, true)

    const withNew = helpers.setW3CTokenAtPath(base, 'radius.card', { $type: 'borderRadius', $value: '12px' })
    assert.equal(helpers.flattenW3CTokens(withNew).length, 4)
    assert.equal(helpers.flattenW3CTokens(base).length, 3)

    const removed = helpers.deleteW3CTokenAtPath(withNew, 'radius.card')
    assert.equal(helpers.flattenW3CTokens(removed).length, 3)
    assert.equal('radius' in removed, false)
  })

  it('normalizes hex colors and bake target aliases', () => {
    assert.equal(helpers.normalizeHexColor('#ABC'), '#aabbcc')
    assert.equal(helpers.normalizeHexColor('#11223344'), '#112233')
    assert.equal(helpers.normalizeHexColor('rgb(0,0,0)'), null)
    assert.deepEqual(
      helpers.normalizeBakeTargets(['svg', 'w3c', 'css', 'tailwind', 'ts', 'html']),
      ['svg', 'tokens-json', 'tokens-css', 'tailwind', 'ts', 'html'],
    )
  })
})

describe('SVG XSS Sanitization, Constrained Edits, Provenance & Write Safety', () => {
  it('strips dangerous XSS vectors and computes sourceSha256 provenance', () => {
    const dirtySvg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" onload="alert(1)">' +
      '<script>alert("xss")</script>' +
      '<foreignObject><body onload="x()"></body></foreignObject>' +
      '<a xlink:href="javascript:alert(2)"><rect x="10" y="10" width="40" height="40" onclick="steal()" /></a>' +
      '</svg>'
    const prov = provenance.computeSvgProvenance(dirtySvg, 'diagram.svg')
    assert.match(prov.sourceSha256, /^[0-9a-f]{64}$/)
    assert.match(prov.sanitizedSha256, /^[0-9a-f]{64}$/)
    assert.notEqual(prov.sourceSha256, prov.sanitizedSha256)
    assert.ok(prov.strippedCount >= 4)
    assert.ok(!/<script/i.test(prov.sanitizedSvg))
    assert.ok(!/<foreignObject/i.test(prov.sanitizedSvg))
    assert.ok(!/onload=/i.test(prov.sanitizedSvg))
    assert.ok(!/onclick=/i.test(prov.sanitizedSvg))
    assert.ok(!/javascript:/i.test(prov.sanitizedSvg))
  })

  it('applies constrained edits and rejects invalid colors/bounds', () => {
    const board = {
      id: 'b-1',
      fileId: 'f-1',
      pageId: 'p-1',
      name: 'Diagram',
      width: 400,
      height: 300,
      background: '#0f172a',
      layoutMode: 'none',
      cssLayoutProps: {},
      nodes: [
        { id: 'n1', name: 'Box', type: 'rect', x: 16, y: 16, width: 80, height: 40, fill: '#3b82f6' },
      ],
    }
    const edited = helpers.applyConstrainedBoardEdit(board, {
      nodeId: 'n1',
      x: 21,
      width: 123,
      fill: '#EF4444',
      snapGrid: true,
    })
    assert.equal(edited.board.nodes[0].x, 24)
    assert.equal(edited.board.nodes[0].width, 120)
    assert.equal(edited.board.nodes[0].fill, '#ef4444')
    assert.ok(edited.svg.includes('fill="#ef4444"'))

    assert.throws(
      () => helpers.applyConstrainedBoardEdit(board, { nodeId: 'n1', width: -10 }),
      /CONSTRAINT_VIOLATION/,
    )
    assert.throws(
      () => helpers.applyConstrainedBoardEdit(board, { nodeId: 'n1', fill: 'javascript:alert(1)' }),
      /CONSTRAINT_VIOLATION/,
    )
  })

  it('rejects read-only files and path traversal in assertWritableDesignPath', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'unidesign-ro-'))
    try {
      const ro = path.join(ws, 'readonly.svg')
      fs.writeFileSync(ro, '<svg></svg>', 'utf8')
      fs.chmodSync(ro, 0o444)
      assert.throws(() => provenance.assertWritableDesignPath(ro, ws), /READ_ONLY_PATH/)
      assert.throws(() => provenance.assertWritableDesignPath(path.join(ws, '..', 'escape.svg'), ws), /UNSAFE_PATH/)
    } finally {
      const ro = path.join(ws, 'readonly.svg')
      if (fs.existsSync(ro)) fs.chmodSync(ro, 0o644)
      fs.rmSync(ws, { recursive: true, force: true })
    }
  })
})
