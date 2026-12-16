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
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unistorage-zones-unit-'))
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

describe('Storage partition zones fallback & normalization', () => {
  it('builds fallback snapshot with 8 material type zones and 11 plugin zones (incl. UniMaterials) for workspace/product', () => {
    const snap = helpers.buildFallbackZonesSnapshot({
      materialsRoot: '/tmp/materials',
      workspaceRoot: '/tmp/workspace',
      productRoot: '/tmp/product',
    })

    const matZones = helpers.getZonesForSpace(snap, 'materials')
    const wsZones = helpers.getZonesForSpace(snap, 'workspace')
    const prodZones = helpers.getZonesForSpace(snap, 'product')

    assert.equal(matZones.length, 8)
    assert.equal(wsZones.length, 11)
    assert.equal(prodZones.length, 11)

    assert.deepEqual(
      matZones.map((z) => z.name),
      ['Papers', 'Books', 'Documents', 'Datasets', 'Media', 'Web', 'Code', 'Other'],
    )
    assert.ok(matZones.every((z) => z.partitionBy === 'type' && z.fileCount === 0 && z.exists === false))

    assert.deepEqual(
      wsZones.map((z) => z.plugin),
      ['UniMaterials', 'UniMap', 'UniData', 'UniOffice', 'UniPapers', 'UniAnki', 'UniLab', 'UniDesign', 'UniManager', 'UniAgents', 'UniDit'],
    )
    assert.ok(wsZones.every((z) => z.partitionBy === 'plugin' && z.fileCount === 0 && z.exists === false))
    assert.ok(prodZones.every((z) => z.partitionBy === 'plugin' && z.fileCount === 0 && z.exists === false))
  })

  it('normalizes partial server snapshot and fills missing canonical zones with 0 count', () => {
    const normalized = helpers.normalizeZonesSnapshot(
      {
        roots: { materialsRoot: '/m', workspaceRoot: '/w', productRoot: '/p' },
        zones: [
          {
            space: 'materials',
            partitionBy: 'type',
            slug: 'papers',
            name: 'Papers',
            plugin: 'Papers',
            label: '学术文献',
            relPath: 'Papers',
            absPath: '/m/Papers',
            exists: true,
            fileCount: 12,
            dirCount: 2,
          },
          {
            space: 'workspace',
            partitionBy: 'plugin',
            slug: 'unipapers',
            name: 'UniPapers',
            plugin: 'UniPapers',
            label: '论文与 PDF 批注',
            relPath: 'UniPapers',
            absPath: '/w/UniPapers',
            exists: true,
            fileCount: 5,
            dirCount: 1,
          },
        ],
      },
    )

    const matZones = helpers.getZonesForSpace(normalized, 'materials')
    assert.equal(matZones.length, 8)
    assert.equal(matZones.find((z) => z.slug === 'papers').fileCount, 12)
    assert.equal(matZones.find((z) => z.slug === 'books').fileCount, 0)

    const wsZones = helpers.getZonesForSpace(normalized, 'workspace')
    assert.equal(wsZones.length, 11)
    assert.equal(wsZones.find((z) => z.slug === 'unipapers').fileCount, 5)
    assert.equal(wsZones.find((z) => z.slug === 'unimap').fileCount, 0)
    assert.equal(wsZones.find((z) => z.slug === 'unimaterials').fileCount, 0)
  })

  it('degrades gracefully when storage.zones.list RPC is not mounted and invokes storage.zones.ensure', async () => {
    const failingClient = {
      call: async () => {
        throw new Error('METHOD_NOT_FOUND')
      },
    }
    const fallback = await helpers.fetchStorageZones(failingClient, { workspaceRoot: '/tmp/ws' }, 'workspace')
    assert.equal(fallback.zones.length, 11)
    assert.ok(fallback.zones.every((z) => z.space === 'workspace' && z.fileCount === 0))

    let calledNs = ''
    let calledMethod = ''
    const okClient = {
      call: async (ns, method) => {
        calledNs = ns
        calledMethod = method
        return {
          roots: { materialsRoot: '/m', workspaceRoot: '/w', productRoot: '/p' },
          zones: [
            {
              space: 'product',
              partitionBy: 'plugin',
              slug: 'unianki',
              name: 'UniAnki',
              plugin: 'UniAnki',
              label: '记忆卡与题库',
              relPath: 'UniAnki',
              absPath: '/p/UniAnki',
              exists: true,
              fileCount: 0,
              dirCount: 0,
            },
          ],
        }
      },
    }
    const ensured = await helpers.ensureStorageZones(okClient)
    assert.equal(calledNs, 'storage')
    assert.equal(calledMethod, 'zones.ensure')
    assert.equal(helpers.getZonesForSpace(ensured, 'product').find((z) => z.slug === 'unianki').exists, true)
  })
})

describe('Workspace/Product root partitioning & Materials zone filtering', () => {
  it('partitions Workspace root entries using extraRelPaths so otherEntries is empty when all entries are classified', () => {
    const normalized = helpers.normalizeZonesSnapshot({
      roots: { workspaceRoot: '/w' },
      zones: [
        {
          space: 'workspace',
          partitionBy: 'plugin',
          slug: 'unimap',
          name: 'UniMap',
          plugin: 'UniMap',
          label: '导图与知识画布',
          relPath: 'UniMap',
          absPath: '/w/UniMap',
          exists: true,
          fileCount: 7,
          dirCount: 5,
          extraRelPaths: ['Experience', 'Production', 'Schedule', 'Science&Tech', 'Tools', 'test.um', '未命名导图.um'],
        },
        {
          space: 'workspace',
          partitionBy: 'plugin',
          slug: 'unilab',
          name: 'UniLab',
          plugin: 'UniLab',
          label: '实验与 Notebook',
          relPath: 'UniLab',
          absPath: '/w/UniLab',
          exists: true,
          fileCount: 1,
          dirCount: 0,
          extraRelPaths: ['test.ipynb'],
        },
      ],
    })
    const wsZones = helpers.getZonesForSpace(normalized, 'workspace')
    const uniMapZone = wsZones.find((z) => z.slug === 'unimap')
    assert.deepEqual(uniMapZone.extraRelPaths, [
      'Experience',
      'Production',
      'Schedule',
      'Science&Tech',
      'Tools',
      'test.um',
      '未命名导图.um',
    ])

    const rootEntries = [
      { name: 'UniMap', path: 'UniMap', kind: 'folder', mtimeMs: 10 },
      { name: 'UniPapers', path: 'UniPapers', kind: 'folder', mtimeMs: 20 },
      { name: 'Experience', path: 'Experience', kind: 'folder', mtimeMs: 30 },
      { name: 'Production', path: 'Production', kind: 'folder', mtimeMs: 35 },
      { name: 'Schedule', path: 'Schedule', kind: 'folder', mtimeMs: 36 },
      { name: 'Science&Tech', path: 'Science&Tech', kind: 'folder', mtimeMs: 40 },
      { name: 'Tools', path: 'Tools', kind: 'folder', mtimeMs: 42 },
      { name: 'test.um', path: 'test.um', kind: 'map', mtimeMs: 45 },
      { name: '未命名导图.um', path: '未命名导图.um', kind: 'map', mtimeMs: 50 },
      { name: 'test.ipynb', path: 'test.ipynb', kind: 'file', mtimeMs: 55 },
    ]
    const { zoneEntries, otherEntries, byZoneSlug } = helpers.partitionWorkspaceRootEntries(rootEntries, wsZones)
    assert.equal(zoneEntries.length, rootEntries.length)
    assert.deepEqual(otherEntries, [])
    assert.deepEqual(
      byZoneSlug.unimap.map((e) => e.name),
      ['Experience', 'Production', 'Schedule', 'Science&Tech', 'Tools', 'test.um', '未命名导图.um'],
    )
    assert.deepEqual(
      byZoneSlug.unilab.map((e) => e.name),
      ['test.ipynb'],
    )
    assert.equal(helpers.findZoneByRelPath(wsZones, 'Experience').slug, 'unimap')
    assert.equal(helpers.findZoneByRelPath(wsZones, 'Experience/notes').slug, 'unimap')
  })

  it('falls back to client-side extension classification when extraRelPaths is unavailable', () => {
    const wsZones = helpers.getZonesForSpace(helpers.buildFallbackZonesSnapshot(), 'workspace')
    const rootEntries = [
      { name: 'UniMap', path: 'UniMap', kind: 'folder', mtimeMs: 10 },
      { name: 'Experience', path: 'Experience', kind: 'folder', mtimeMs: 20 },
      { name: '未命名导图.um', path: '未命名导图.um', kind: 'map', mtimeMs: 30 },
      { name: 'exp.ipynb', path: 'exp.ipynb', kind: 'file', mtimeMs: 40 },
      { name: 'report.docx', path: 'report.docx', kind: 'file', mtimeMs: 50 },
      { name: 'refs.bib', path: 'refs.bib', kind: 'file', mtimeMs: 60 },
      { name: 'logo.svg', path: 'logo.svg', kind: 'file', mtimeMs: 70 },
      { name: 'deck.apkg', path: 'deck.apkg', kind: 'file', mtimeMs: 80 },
      { name: 'metrics.csv', path: 'metrics.csv', kind: 'file', mtimeMs: 90 },
      { name: 'papers.usv', path: 'papers.usv', kind: 'file', mtimeMs: 92 },
      { name: 'legacy.ubase.json', path: 'legacy.ubase.json', kind: 'file', mtimeMs: 94 },
      { name: 'unknown.bin', path: 'unknown.bin', kind: 'file', mtimeMs: 100 },
    ]
    const { otherEntries, byZoneSlug } = helpers.partitionWorkspaceRootEntries(rootEntries, wsZones)
    assert.deepEqual(byZoneSlug.unimap.map((e) => e.name), ['未命名导图.um'])
    assert.deepEqual(byZoneSlug.unilab.map((e) => e.name), ['exp.ipynb'])
    assert.deepEqual(byZoneSlug.unioffice.map((e) => e.name), ['report.docx'])
    assert.deepEqual(byZoneSlug.unipapers.map((e) => e.name), ['refs.bib'])
    assert.deepEqual(byZoneSlug.unidesign.map((e) => e.name), ['logo.svg'])
    assert.deepEqual(byZoneSlug.unianki.map((e) => e.name), ['deck.apkg'])
    assert.deepEqual(byZoneSlug.unidata.map((e) => e.name), ['metrics.csv'])
    assert.deepEqual(byZoneSlug.unimaterials.map((e) => e.name), ['papers.usv', 'legacy.ubase.json'])
    assert.deepEqual(
      otherEntries.map((e) => e.name),
      ['Experience', 'unknown.bin'],
    )
  })

  it('lists combined Workspace zone entries (inner folder + classified extraRelPaths) deduplicated and sorted', async () => {
    const mockClient = {
      vault: {
        listEntries: async ({ dir } = {}) => {
          if (dir === 'UniMap') {
            return [{ name: 'inside.um', path: 'UniMap/inside.um', kind: 'map', mtimeMs: 100 }]
          }
          return [
            { name: 'UniMap', path: 'UniMap', kind: 'folder', mtimeMs: 10 },
            { name: 'Experience', path: 'Experience', kind: 'folder', mtimeMs: 20 },
            { name: 'Tools', path: 'Tools', kind: 'folder', mtimeMs: 30 },
            { name: 'test.um', path: 'test.um', kind: 'map', mtimeMs: 200 },
            { name: 'test.ipynb', path: 'test.ipynb', kind: 'file', mtimeMs: 150 },
          ]
        },
      },
    }
    const wsZones = helpers.getZonesForSpace(
      helpers.normalizeZonesSnapshot({
        zones: [
          {
            space: 'workspace',
            partitionBy: 'plugin',
            slug: 'unimap',
            name: 'UniMap',
            plugin: 'UniMap',
            label: '导图与知识画布',
            relPath: 'UniMap',
            absPath: '/w/UniMap',
            exists: true,
            fileCount: 3,
            dirCount: 2,
            extraRelPaths: ['Experience', 'Tools', 'test.um'],
          },
        ],
      }),
      'workspace',
    )
    const uniMapZone = wsZones.find((z) => z.slug === 'unimap')
    const merged = await helpers.listWorkspaceZoneEntries(mockClient, undefined, uniMapZone, wsZones)
    assert.deepEqual(
      merged.map((e) => e.path),
      ['Experience', 'Tools', 'test.um', 'UniMap/inside.um'],
    )
  })

  it('places Zotero 文献合集 inside 视图 in Workbench HTML with Workspace/UniPapers physical home', () => {
    const html = htmlMod.buildWorkbenchHtml('test-nonce')
    const viewsStart = html.indexOf('id="viewsSection"')
    const zoteroIdx = html.indexOf('id="zoteroCollectionsGroup"')
    const smartIdx = html.indexOf('id="smartCollectionsList"')
    assert.ok(viewsStart > 0 && zoteroIdx > viewsStart && zoteroIdx < smartIdx, 'Zotero 文献合集 should be nested inside #viewsSection before smartCollections')
    assert.ok(html.includes('Zotero 文献合集'))
    assert.ok(html.includes('Workspace/UniPapers'))
    assert.ok(html.includes('id="btnJumpUniPapers"'))
  })

  it('partitions Product root entries into plugin zones vs other entries', () => {
    const prodZones = helpers.getZonesForSpace(helpers.buildFallbackZonesSnapshot(), 'product')
    const entries = [
      { name: 'UniAnki', relPath: 'UniAnki', type: 'dir' },
      { name: 'reports', relPath: 'reports', type: 'dir' },
      { name: 'summary.md', relPath: 'summary.md', type: 'file' },
    ]
    const { zoneEntries, otherEntries } = helpers.partitionProductRootEntries(entries, prodZones)
    assert.deepEqual(zoneEntries.map((e) => e.name), ['UniAnki'])
    assert.deepEqual(otherEntries.map((e) => e.name), ['reports', 'summary.md'])
  })

  it('matches nested relative dirs via findZoneByRelPath and filters Materials by type zone', () => {
    const snap = helpers.buildFallbackZonesSnapshot()
    const wsZones = helpers.getZonesForSpace(snap, 'workspace')
    const matZones = helpers.getZonesForSpace(snap, 'materials')

    const hitWs = helpers.findZoneByRelPath(wsZones, 'UniPapers/2026/drafts')
    assert.equal(hitWs.slug, 'unipapers')
    assert.equal(helpers.findZoneByRelPath(wsZones, 'Experience/notes'), null)

    const papersZone = matZones.find((z) => z.slug === 'papers')
    const mediaZone = matZones.find((z) => z.slug === 'media')
    const items = [
      { id: '1', materialsRelPath: 'Papers/attention.pdf', attachments: [] },
      { id: '2', materialsRelPath: 'materials://file/Media/hero.png', attachments: [] },
      { id: '3', materialsRelPath: 'Other/misc.bin', attachments: [{ materialsRelPath: 'Papers/supp.pdf' }] },
    ]
    assert.deepEqual(
      helpers.filterMaterialsByZone(items, papersZone).map((i) => i.id),
      ['1', '3'],
    )
    assert.deepEqual(
      helpers.filterMaterialsByZone(items, mediaZone).map((i) => i.id),
      ['2'],
    )
    assert.equal(helpers.filterMaterialsByZone(items, null).length, 3)
  })

  it('lists Materials zone files safely and handles empty/missing directories', async () => {
    const matDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unistorage-mat-zone-'))
    try {
      fs.mkdirSync(path.join(matDir, 'Papers', '2026'), { recursive: true })
      fs.writeFileSync(path.join(matDir, 'Papers', 'a.pdf'), 'pdf')
      fs.writeFileSync(path.join(matDir, 'Papers', '.DS_Store'), 'skip')

      const entries = await helpers.listMaterialsZoneFiles(matDir, 'Papers')
      assert.equal(entries.length, 2)
      assert.equal(entries[0].name, '2026')
      assert.equal(entries[0].type, 'dir')
      assert.equal(entries[1].name, 'a.pdf')
      assert.equal(entries[1].type, 'file')

      const missing = await helpers.listMaterialsZoneFiles(matDir, 'Books')
      assert.deepEqual(missing, [])
    } finally {
      fs.rmSync(matDir, { recursive: true, force: true })
    }
  })
})
