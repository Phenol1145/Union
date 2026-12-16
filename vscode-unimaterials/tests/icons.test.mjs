import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unistorage-icons-test-'))
const require = createRequire(import.meta.url)

let icons

before(async () => {
  await build({
    entryPoints: [path.join(root, 'src', 'icons.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(tempDir, 'icons.js'),
    logLevel: 'silent',
  })
  icons = require(path.join(tempDir, 'icons.js'))
})

after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true })
})

describe('UniStorage Monochrome SVG Icon Dictionary (src/icons.ts)', () => {
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u

  it('renders every registered icon with strict 16x16 viewBox, aria-hidden, currentColor, zero inline on*, and zero emojis', () => {
    const names = Object.keys(icons.ICON_PATHS)
    assert.ok(names.length >= 30, `expected at least 30 icons, got ${names.length}`)

    const requiredIcons = [
      'layers', 'filter', 'database', 'library', 'briefcase', 'package',
      'table', 'grid', 'masonry', 'list', 'board', 'quote',
      'folder', 'folder-add', 'add', 'save', 'sync', 'refresh', 'copy',
      'open-file', 'locate', 'inspector', 'lock', 'edit', 'trash', 'close', 'search',
      'file', 'file-pdf', 'file-image', 'file-code', 'file-view', 'file-table', 'file-graph', 'file-map',
    ]
    for (const name of requiredIcons) {
      assert.ok(icons.ICON_PATHS[name], `missing required icon: ${name}`)
      const markup = icons.svgIcon(name)
      assert.ok(markup.includes('viewBox="0 0 16 16"'), `${name} missing viewBox="0 0 16 16"`)
      assert.ok(markup.includes('aria-hidden="true"'), `${name} missing aria-hidden="true"`)
      assert.ok(markup.includes('fill="currentColor"'), `${name} missing fill="currentColor"`)
      assert.ok(markup.includes('class="us-ico"'), `${name} missing default class="us-ico"`)
      assert.ok(!/\son[a-z]+\s*=/i.test(markup), `${name} contains forbidden inline event handler`)
      assert.ok(!emojiRe.test(markup), `${name} contains colored Unicode emoji`)
    }
  })

  it('supports optional extra className and escapes attribute injection safely', () => {
    const sm = icons.svgIcon('lock', 'us-ico-sm')
    assert.ok(sm.includes('class="us-ico us-ico-sm"'))

    const escaped = icons.svgIcon('edit', 'x" onload="alert(1)')
    assert.ok(!escaped.includes('onload="alert(1)"'))
    assert.ok(escaped.includes('&quot;'))
  })

  it('resolves semantic file-type and folder icons via resolveFileIconName', () => {
    assert.equal(icons.resolveFileIconName({ name: 'overview.usv' }), 'file-view')
    assert.equal(icons.resolveFileIconName({ ext: '.usv' }), 'file-view')
    assert.equal(icons.resolveFileIconName({ name: 'legacy.ubase.json' }), 'file-view')
    assert.equal(icons.resolveFileIconName({ name: 'vault_files.ustd' }), 'file-table')
    assert.equal(icons.resolveFileIconName({ ext: 'ustd' }), 'file-table')
    assert.equal(icons.resolveFileIconName({ name: 'knowledge.usgd' }), 'file-graph')
    assert.equal(icons.resolveFileIconName({ name: 'architecture.um' }), 'file-map')
    assert.equal(icons.resolveFileIconName({ kind: 'map', name: 'canvas' }), 'file-map')
    assert.equal(icons.resolveFileIconName({ name: 'paper.pdf' }), 'file-pdf')
    assert.equal(icons.resolveFileIconName({ name: 'figure.png' }), 'file-image')
    assert.equal(icons.resolveFileIconName({ name: 'diagram.SVG' }), 'file-image')
    assert.equal(icons.resolveFileIconName({ name: 'index.ts' }), 'file-code')
    assert.equal(icons.resolveFileIconName({ kind: 'folder', name: 'UniPapers' }), 'folder')
    assert.equal(icons.resolveFileIconName({ kind: 'dir', name: 'notes' }), 'folder')
    assert.equal(icons.resolveFileIconName({ name: 'README.unknown' }), 'file')
    assert.equal(icons.resolveFileIconName({}), 'file')
  })
})
