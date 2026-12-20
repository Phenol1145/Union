import { linkSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { basic, requireValue } from '../../packages/unidataset/dist/medium/index.js'
import { DesignSubengine, parseSvgToNodes } from '../../packages/uniengine/dist/design/index.js'
import { createEngineKernels } from '../../packages/uniengine/dist/kernels/index.js'
import { ProductExportService } from '../../packages/uniengine/dist/product/index.js'

function dimension(input) {
  const { type, value } = requireValue(input)
  // UniDesign substitutes default sizes for invalid dimensions. Reject before saving.
  if ((type !== 'integer' && type !== 'number') || value < 1 || value > 16384) {
    throw new TypeError('Expected a numeric size in [1, 16384] px')
  }
  return value
}

function readCard(input) {
  const keys = ['title', 'width', 'height']
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).length !== keys.length || !keys.every(key => Object.hasOwn(input, key))) {
    throw new TypeError('Expected title, width and height')
  }
  const { type, value: title } = requireValue(input.title)
  if (type !== 'text' || !title || title !== title.trim() || /[\x00-\x1F\u0085\u2028\u2029\uFFFE\uFFFF]/u.test(title)) {
    throw new TypeError('Expected a nonempty, single-line XML title without surrounding whitespace')
  }
  return { title, width: dimension(input.width), height: dimension(input.height) }
}

// Keep the drawing local. Only the text node and the two dimensions come from the selection.
export function cardNodes({ title, width, height }) {
  const size = Math.min(width * 3 / 10, height * 7 / 10)
  const x = width * 3 / 4 - size / 2
  const y = (height - size) / 2
  const fontSize = Math.min(height * 0.18, width * 0.49 / Array.from(title).length)
  const half = size / 2
  const leaf = (id, start, fill) => ({
    id, name: id, type: 'path', x, y: y + half, width: size, height: half, fill,
    pathData: `M ${start} 0 Q ${half} 0 ${half} ${half} Q ${start} ${half} ${start} 0 Z`,
  })
  return [
    {
      id: 'sun', name: 'Sun', type: 'ellipse', fill: '#F5AC42',
      x: x + size * 2 / 7, y, width: size * 3 / 7, height: size * 3 / 7,
    },
    leaf('left', 0, '#16745D'),
    leaf('right', size, '#7CBF87'),
    {
      id: 'title', name: 'Title', type: 'text', text: title, fill: '#133D35',
      fontSize, fontFamily: 'sans-serif', fontWeight: 700,
      x: width * 0.08, y: (height - fontSize) / 2, width: width * 0.49, height: fontSize,
    },
  ]
}

function withDesign(directory, run) {
  const workspaceRoot = join(directory, 'workspace')
  const productRoot = join(directory, 'product')
  const kernels = createEngineKernels({ workspaceRoot, dbPath: join(workspaceRoot, 'design.sqlite') })
  try {
    const product = new ProductExportService({ workspaceRoot, productRoot })
    return run(new DesignSubengine({
      kernels, workspaceRoot, productRoot,
      writeProductFile: (path, content) => product.writeText(path, content),
    }))
  } finally {
    kernels.dispose()
  }
}

export function exportDesignBoard(selection, outputPath) {
  const card = readCard(selection)
  if (extname(outputPath).toLowerCase() !== '.svg') throw new TypeError('Expected an SVG destination')
  const path = resolve(outputPath)
  const directory = mkdtempSync(join(dirname(path), '.union-design-'))
  try {
    const saved = withDesign(directory, design => {
      const file = design.createFile({ id: 'example', name: 'Union' })
      const page = design.upsertPage({ fileId: file.id, id: 'page', name: 'Cards' })
      return design.upsertBoard({
        fileId: file.id, pageId: page.id, id: 'card', name: 'Card',
        width: card.width, height: card.height, background: '#FAF8EE', nodes: cardNodes(card),
      })
    })
    const artifact = withDesign(directory, design => {
      const board = design.getBoard(saved.pointerId)
      if (!isDeepStrictEqual(board, saved)) throw new Error('Saved board did not round-trip')
      const { artifacts } = design.bake({ fileId: board.fileId, boardIds: [board.id], targets: ['svg'] })
      return artifacts[0]
    })
    const { width, height, nodes } = parseSvgToNodes(readFileSync(artifact.absPath, 'utf8'))
    const labels = nodes.filter(node => node.type === 'text')
    if (width !== card.width || height !== card.height || labels.length !== 1 || labels[0].text !== card.title) {
      throw new Error('SVG did not preserve the selected content')
    }
    // Same filesystem, atomic publication. An existing name (even a symlink) fails with EEXIST.
    linkSync(artifact.absPath, path)
    return { path, width, height, sha256: artifact.contentHash }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const output = process.argv[2] ?? join(mkdtempSync(join(tmpdir(), 'union-card-')), 'card.svg')
  const selection = {
    title: { version: 1, value: basic('text', '光合作用') },
    width: { version: 1, value: basic('integer', 840) },
    height: { version: 1, value: basic('number', 360) },
  }
  console.log(JSON.stringify(exportDesignBoard(selection, output)))
}
