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
let htmlMod

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unistorage-unit-'))
  await build({
    entryPoints: [
      path.join(root, 'src', 'materialsHelpers.ts'),
      path.join(root, 'src', 'workbenchHtml.ts'),
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outdir: tempDir,
    logLevel: 'silent',
  })
  helpers = require(path.join(tempDir, 'materialsHelpers.js'))
  htmlMod = require(path.join(tempDir, 'workbenchHtml.js'))
})

after(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
})

describe('resolvePdfAbsPath', () => {
  const info = {
    materialsRoot: '/tmp/ws-materials',
    workspaceRoot: '/tmp/ws',
  }

  it('resolves primary PDF attachment relative to materialsRoot', () => {
    const resolved = helpers.resolvePdfAbsPath(
      {
        assetType: 'paper',
        attachments: [
          {
            id: 'att1',
            pointerId: 'ptr:a1',
            materialId: 'm1',
            role: 'supplement',
            label: 'supp.pdf',
            vaultRelPath: 'docs/supp.pdf',
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'att2',
            pointerId: 'ptr:a2',
            materialId: 'm1',
            role: 'primary',
            label: 'main.pdf',
            mimeType: 'application/pdf',
            materialsRelPath: 'pdfs/main.pdf',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
      info,
    )
    assert.equal(resolved, path.resolve('/tmp/ws-materials', 'pdfs/main.pdf'))
  })

  it('resolves vaultRelPath relative to workspaceRoot and handles scheme prefixes', () => {
    const fromVault = helpers.resolvePdfAbsPath(
      {
        assetType: 'paper',
        attachments: [
          {
            id: 'att1',
            pointerId: 'ptr:a1',
            materialId: 'm1',
            role: 'primary',
            label: 'paper.pdf',
            vaultRelPath: 'vault://papers/2025/paper.pdf',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
      info,
    )
    assert.equal(fromVault, path.resolve('/tmp/ws', 'papers/2025/paper.pdf'))

    const fromItemMat = helpers.resolvePdfAbsPath(
      {
        assetType: 'pdf',
        materialsRelPath: 'materials://file/uploads/deck.pdf',
        attachments: [],
      },
      info,
    )
    assert.equal(fromItemMat, path.resolve('/tmp/ws-materials', 'uploads/deck.pdf'))
  })

  it('returns null when no PDF attachment or relative root is available', () => {
    assert.equal(
      helpers.resolvePdfAbsPath(
        { assetType: 'image', materialsRelPath: 'img/a.png', attachments: [] },
        info,
      ),
      null,
    )
    assert.equal(
      helpers.resolvePdfAbsPath(
        { assetType: 'pdf', materialsRelPath: 'pdfs/a.pdf', attachments: [] },
        null,
      ),
      null,
    )
  })
})

describe('Tag DAG cycle guard, flattening, and pointerRef formatting', () => {
  it('detects direct and transitive cycles in Tag DAG', () => {
    const tags = [
      { id: 't1', parentTagId: undefined },
      { id: 't2', parentTagId: 't1' },
      { id: 't3', parentTagId: 't2' },
    ]
    assert.equal(helpers.wouldCreateTagCycle(tags, 't1', 't1'), true)
    assert.equal(helpers.wouldCreateTagCycle(tags, 't1', 't3'), true)
    assert.equal(helpers.wouldCreateTagCycle(tags, 't3', 't1'), false)
    assert.equal(helpers.wouldCreateTagCycle(tags, 't3', null), false)
  })

  it('flattens hierarchical tag tree with depth without looping', () => {
    const tree = [
      {
        id: 't1',
        slug: 'ai',
        name: 'AI',
        aliases: [],
        createdAt: 1,
        updatedAt: 1,
        children: [
          {
            id: 't2',
            slug: 'llm',
            name: 'LLM',
            parentTagId: 't1',
            aliases: [],
            createdAt: 1,
            updatedAt: 1,
            children: [],
          },
        ],
      },
    ]
    const flat = helpers.flattenTagTree(tree)
    assert.equal(flat.length, 2)
    assert.deepEqual(
      flat.map((t) => ({ slug: t.slug, depth: t.depth })),
      [
        { slug: 'ai', depth: 0 },
        { slug: 'llm', depth: 1 },
      ],
    )
  })

  it('formats ::pref pointerRef DSL cleanly', () => {
    const pref = helpers.formatPointerRefCopy(
      { id: 'mat_1', pointerId: 'ptr:01ABC' },
      'citation',
      { style: 'apa' },
    )
    assert.ok(pref.startsWith('::pref('))
    assert.ok(pref.includes('id=ptr%3A01ABC'))
    assert.ok(pref.includes('projection=citation'))
    assert.ok(pref.includes('alias=material%3A%2F%2Fitem%2Fmat_1'))
    assert.ok(pref.includes('params='))
  })
})

describe('Citation table formatting, filters, and identifier detection', () => {
  it('formats citation row & storage location badge', () => {
    const row = helpers.formatCitationRow({
      pointerId: 'ptr:1',
      id: 'm1',
      assetType: 'paper',
      title: 'Attention Is All You Need',
      triageStatus: 'curated',
      rating: 5,
      creators: [{ name: 'Ashish Vaswani' }, { name: 'Noam Shazeer' }],
      year: 2017,
      venue: 'NeurIPS',
      doi: '10.5555/3295222.3295349',
      materialsRelPath: 'pdfs/attention.pdf',
      customFields: { citeKey: 'vaswani2017' },
      tags: [{ id: 't1', slug: 'transformer', name: 'Transformer', aliases: [], createdAt: 1, updatedAt: 1 }],
      collectionIds: [],
      attachments: [],
      annotations: [],
      createdAt: 1,
      updatedAt: 1,
    })
    assert.equal(row.citeKey, 'vaswani2017')
    assert.equal(row.authorsText, 'Ashish Vaswani, Noam Shazeer')
    assert.equal(row.yearText, '2017')
    assert.equal(row.venueText, 'NeurIPS')
    assert.equal(row.tagsText, 'Transformer')

    const loc = helpers.describeStorageLocation({ materialsRelPath: 'pdfs/attention.pdf' })
    assert.equal(loc.zone, 'materialsRoot')
    assert.equal(loc.pathText, 'materials://file/pdfs/attention.pdf')
  })

  it('detects DOI vs arXiv identifiers and builds search params', () => {
    assert.deepEqual(helpers.detectPaperIdentifier('10.1038/s41586-021-03819-2'), {
      sourceType: 'doi',
      payload: '10.1038/s41586-021-03819-2',
    })
    assert.deepEqual(helpers.detectPaperIdentifier('https://arxiv.org/abs/2301.00001'), {
      sourceType: 'arxiv',
      payload: 'https://arxiv.org/abs/2301.00001',
    })
    assert.equal(helpers.detectPaperIdentifier('not-an-id'), null)

    const params = helpers.buildSearchParams({
      query: '  transformer ',
      tagSlugs: ['ai'],
      includeSubtags: true,
      minRating: 0,
    })
    assert.equal(params.query, 'transformer')
    assert.equal(params.includeSubtags, true)
    assert.equal('minRating' in params, false)
  })

  it('loads smart collections via pointer.sql gracefully', async () => {
    const fakeClient = {
      pointer: {
        sql: async () => [
          {
            id: 'ptr:sc1',
            label: 'Top Papers',
            props_json: JSON.stringify({
              name: 'Top Papers',
              mode: 'ast',
              filterAst: { assetTypes: ['paper'], minRating: 4 },
            }),
            created_at: 100,
            updated_at: 200,
          },
        ],
      },
    }
    const list = await helpers.loadSmartCollections(fakeClient)
    assert.equal(list.length, 1)
    assert.equal(list[0].name, 'Top Papers')
    assert.deepEqual(list[0].filterAst, { assetTypes: ['paper'], minRating: 4 })
  })

  it('escapes nonce and title in buildWorkbenchHtml', () => {
    const html = htmlMod.buildWorkbenchHtml('nonce"bad', '<script>evil()</script>')
    assert.ok(!html.includes('<script>evil()</script>'))
    assert.ok(html.includes('&lt;script&gt;evil()&lt;/script&gt;'))
    assert.ok(html.includes('nonce-nonce&quot;bad'))
  })
})

describe('Workspace & Product storage helpers', () => {
  it('builds breadcrumbs and guards against path traversal', () => {
    assert.deepEqual(helpers.buildBreadcrumbs('/notes/2026/drafts/'), [
      { label: 'notes', path: 'notes' },
      { label: '2026', path: 'notes/2026' },
      { label: 'drafts', path: 'notes/2026/drafts' },
    ])
    assert.equal(helpers.resolveSpaceAbsPath('/tmp/ws', '../../etc/passwd'), null)
    assert.equal(helpers.resolveSpaceAbsPath('/tmp/ws', 'docs/note.md'), path.resolve('/tmp/ws', 'docs/note.md'))
  })

  it('filters Workspace extensions and Product artifact types accurately', () => {
    assert.equal(helpers.matchesWorkspaceExtFilter('arch.um', 'map', '.um'), true)
    assert.equal(helpers.matchesWorkspaceExtFilter('doc.udoc', 'file', '.udoc'), true)
    assert.equal(helpers.matchesWorkspaceExtFilter('exp.ipynb', 'file', '.ipynb'), true)
    assert.equal(helpers.matchesWorkspaceExtFilter('sheet.xlsx', 'file', 'office'), true)
    assert.equal(helpers.matchesWorkspaceExtFilter('README.md', 'file', '.md'), true)
    assert.equal(helpers.matchesWorkspaceExtFilter('index.ts', 'file', 'code'), true)
    assert.equal(helpers.matchesWorkspaceExtFilter('index.ts', 'file', '.um'), false)
    assert.equal(helpers.matchesWorkspaceExtFilter('sub', 'folder', '.um'), true)

    assert.equal(helpers.matchesProductTypeFilter('deck.apkg', 'deck.apkg', 'file', '.apkg'), true)
    assert.equal(helpers.matchesProductTypeFilter('annotations/p.annotations.md', 'p.annotations.md', 'file', '.annotations'), true)
    assert.equal(helpers.matchesProductTypeFilter('design/hero.svg', 'hero.svg', 'file', 'design'), true)
    assert.equal(helpers.matchesProductTypeFilter('reports/summary.md', 'summary.md', 'file', 'reports'), true)
    assert.equal(helpers.matchesProductTypeFilter('refs.bib', 'refs.bib', 'file', 'bib'), true)
    assert.equal(helpers.matchesProductTypeFilter('data.xlsx', 'data.xlsx', 'file', '.xlsx'), true)
    assert.equal(helpers.matchesProductTypeFilter('nb.ipynb', 'nb.ipynb', 'file', '.ipynb'), true)
    assert.equal(helpers.matchesProductTypeFilter('nb.ipynb', 'nb.ipynb', 'file', '.apkg'), false)
  })

  it('infers bake targetType, detects binary files, formats bytes, and merges workspace entries', async () => {
    assert.equal(helpers.inferBakeTargetType('maps/main.um'), 'unimap_file')
    assert.equal(helpers.inferBakeTargetType('notes/paper.md'), 'workspace_file')
    assert.equal(helpers.isLikelyBinaryFile('deck.apkg'), true)
    assert.equal(helpers.isLikelyBinaryFile('diagram.svg'), false)
    assert.equal(helpers.formatBytes(1536), '1.5 KB')

    const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unistorage-ws-merge-'))
    try {
      fs.mkdirSync(path.join(wsDir, 'sub'))
      fs.writeFileSync(path.join(wsDir, 'note.md'), '# hello')
      fs.writeFileSync(path.join(wsDir, '.hidden'), 'skip')
      const fakeVault = {
        vault: {
          listEntries: async () => [
            { name: 'main.um', path: 'main.um', kind: 'map', mtimeMs: 1000 },
            { name: 'sub', path: 'sub', kind: 'folder', mtimeMs: 500 },
          ],
        },
      }
      const merged = await helpers.listWorkspaceEntriesMerged(fakeVault, wsDir, '')
      assert.equal(merged[0].name, 'sub')
      assert.equal(merged[0].kind, 'folder')
      assert.ok(merged.some((e) => e.path === 'main.um' && e.kind === 'map'))
      assert.ok(merged.some((e) => e.path === 'note.md' && e.kind === 'file'))
      assert.ok(!merged.some((e) => e.name === '.hidden'))
    } finally {
      fs.rmSync(wsDir, { recursive: true, force: true })
    }
  })
})
