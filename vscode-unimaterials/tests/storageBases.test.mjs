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
let hubMod

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unistorage-bases-unit-'))
  await build({
    entryPoints: [
      path.join(root, 'src', 'materialsHelpers.ts'),
      path.join(root, 'src', 'inspectorHub.ts'),
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outdir: tempDir,
    logLevel: 'silent',
  })
  helpers = require(path.join(tempDir, 'materialsHelpers.js'))
  hubMod = require(path.join(tempDir, 'inspectorHub.js'))
})

after(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
})

describe('Physical Unique ID (buildPhysicalId / parsePhysicalId)', () => {
  it('builds normalized physicalId strings for all 3 spaces', () => {
    assert.equal(
      helpers.buildPhysicalId('workspace', '/Science&Tech\\Engineer/信号系统.um/'),
      'workspace://Science&Tech/Engineer/信号系统.um',
    )
    assert.equal(
      helpers.buildPhysicalId('materials', 'Papers/attention.pdf'),
      'materials://Papers/attention.pdf',
    )
    assert.equal(
      helpers.buildPhysicalId('product', 'UniAnki/deck.apkg'),
      'product://UniAnki/deck.apkg',
    )
  })

  it('parses valid physicalId strings and rejects invalid schemes', () => {
    assert.deepEqual(
      helpers.parsePhysicalId('workspace://Science&Tech/Engineer/信号系统.um'),
      { space: 'workspace', relPath: 'Science&Tech/Engineer/信号系统.um' },
    )
    assert.deepEqual(
      helpers.parsePhysicalId('MATERIALS:///Papers/a.pdf'),
      { space: 'materials', relPath: 'Papers/a.pdf' },
    )
    assert.equal(helpers.parsePhysicalId('https://example.com/a.pdf'), null)
    assert.equal(helpers.parsePhysicalId(''), null)
  })

  it('builds and parses custom mount physicalId strings (<role>://mount/<id>/<rel>) and resolves absPath safely', () => {
    assert.equal(
      helpers.buildMountPhysicalId('materials', 'mnt-papers', '/2026\\transformer.pdf/'),
      'materials://mount/mnt-papers/2026/transformer.pdf',
    )
    assert.equal(
      helpers.buildMountPhysicalId('workspace', 'mnt-notes'),
      'workspace://mount/mnt-notes',
    )
    assert.deepEqual(
      helpers.parsePhysicalId('materials://mount/mnt-papers/2026/transformer.pdf'),
      {
        space: 'materials',
        relPath: 'mount/mnt-papers/2026/transformer.pdf',
        mountId: 'mnt-papers',
        mountRelPath: '2026/transformer.pdf',
      },
    )
    assert.deepEqual(
      helpers.parsePhysicalId('product://mount/mnt-out'),
      {
        space: 'product',
        relPath: 'mount/mnt-out',
        mountId: 'mnt-out',
        mountRelPath: '',
      },
    )

    const roots = {
      materialsRoot: '/tmp/uni/materials',
      workspaceRoot: '/tmp/uni/workspace',
      productRoot: '/tmp/uni/product',
    }
    const mounts = [
      { id: 'builtin:materials', absPath: '/tmp/uni/materials', role: 'materials', builtin: true },
      { id: 'mnt-papers', absPath: '/data/external/papers', role: 'materials', zoneSlug: 'papers', builtin: false },
      { id: 'mnt-ws', absPath: '/data/external/project-a', role: 'workspace', builtin: false },
    ]

    assert.equal(
      helpers.resolvePhysicalAbsPath('materials://mount/mnt-papers/2026/transformer.pdf', roots, mounts),
      path.resolve('/data/external/papers', '2026/transformer.pdf'),
    )
    assert.equal(
      helpers.resolvePhysicalAbsPath({ space: 'workspace', relPath: 'mount/mnt-ws/notes/a.md' }, roots, mounts),
      path.resolve('/data/external/project-a', 'notes/a.md'),
    )
    assert.equal(
      helpers.resolvePhysicalAbsPath('materials://Papers/local.pdf', roots, mounts),
      path.resolve('/tmp/uni/materials', 'Papers/local.pdf'),
    )
    // Rejects path traversal out of custom mount and unknown mount IDs
    assert.equal(
      helpers.resolvePhysicalAbsPath('materials://mount/mnt-papers/../../etc/passwd', roots, mounts),
      null,
    )
    assert.equal(
      helpers.resolvePhysicalAbsPath('materials://mount/unknown-id/a.pdf', roots, mounts),
      null,
    )
  })
})

describe('Physical Mounts normalization & RPC graceful fallback', () => {
  it('normalizes mounts, deduplicates, sorts builtin first, and fills fallback roots', () => {
    const roots = {
      materialsRoot: '/tmp/uni/materials',
      workspaceRoot: '/tmp/uni/workspace',
      productRoot: '/tmp/uni/product',
    }
    const normalized = helpers.normalizeStorageMounts(
      [
        { id: 'm2', absPath: '/ext/z-papers', role: 'materials', zoneSlug: 'Papers', builtin: false, exists: true },
        { id: 'm1', absPath: '/ext/a-books', role: 'materials', label: 'My Books', readOnly: true, builtin: false },
        { id: 'm2', absPath: '/ext/z-papers', role: 'materials', builtin: false },
        { id: 'bad', absPath: '/ext/bad', role: 'invalid' },
        { id: 'empty', absPath: '   ', role: 'workspace' },
      ],
      roots,
    )

    const matMounts = normalized.filter((m) => m.role === 'materials')
    assert.equal(matMounts.length, 3)
    assert.equal(matMounts[0].builtin, true)
    assert.equal(matMounts[0].id, 'builtin:materials')
    assert.equal(matMounts[1].label, 'My Books')
    assert.equal(matMounts[1].readOnly, true)
    assert.equal(matMounts[2].label, 'z-papers')
    assert.equal(matMounts[2].zoneSlug, 'papers')

    const wsMounts = normalized.filter((m) => m.role === 'workspace')
    assert.equal(wsMounts.length, 1)
    assert.equal(wsMounts[0].id, 'builtin:workspace')
  })

  it('degrades gracefully when storage.mounts.list RPC is not yet mounted', async () => {
    const failingClient = {
      call: async () => {
        throw new Error('METHOD_NOT_FOUND')
      },
    }
    const roots = {
      materialsRoot: '/tmp/uni/materials',
      workspaceRoot: '/tmp/uni/workspace',
      productRoot: '/tmp/uni/product',
    }
    const mounts = await helpers.fetchStorageMounts(failingClient, roots)
    assert.equal(mounts.length, 3)
    assert.deepEqual(
      mounts.map((m) => m.role),
      ['materials', 'workspace', 'product'],
    )
    assert.ok(mounts.every((m) => m.builtin === true))
  })
})

describe('Obsidian Bases default views, filtering, sorting & grouping', () => {
  const sampleItems = [
    {
      physicalId: 'materials://Papers/attention.pdf',
      space: 'materials',
      relPath: 'Papers/attention.pdf',
      name: 'attention.pdf',
      ext: '.pdf',
      zoneSlug: 'papers',
      zoneName: 'Papers',
      kind: 'paper',
      mtimeMs: 3000,
      title: 'Attention Is All You Need',
      year: 2017,
      venue: 'NeurIPS',
      triageStatus: 'curated',
      rating: 5,
      tags: ['transformer', 'nlp'],
      collections: ['col-1'],
      note: 'Core architecture reference',
      properties: { priority: 'high', project: 'llm-survey' },
    },
    {
      physicalId: 'workspace://Science&Tech/Engineer/信号系统.um',
      space: 'workspace',
      relPath: 'Science&Tech/Engineer/信号系统.um',
      name: '信号系统.um',
      ext: '.um',
      zoneSlug: 'unimap',
      zoneName: 'UniMap',
      kind: 'map',
      mtimeMs: 5000,
      triageStatus: 'inbox',
      rating: 4,
      tags: ['dsp'],
      note: '',
      properties: { priority: 'medium', course: 'EE201' },
    },
    {
      physicalId: 'product://UniAnki/dsp.apkg',
      space: 'product',
      relPath: 'UniAnki/dsp.apkg',
      name: 'dsp.apkg',
      ext: '.apkg',
      zoneSlug: 'unianki',
      zoneName: 'UniAnki',
      kind: 'product',
      mtimeMs: 2000,
      year: 2026,
      rating: 3,
      tags: ['dsp', 'flashcards'],
      properties: { priority: 'low' },
    },
  ]

  it('returns 5 well-formed built-in default views', () => {
    const views = helpers.buildDefaultBaseViews()
    assert.equal(views.length, 5)
    const layouts = new Set(views.map((v) => v.layout))
    assert.ok(layouts.has('table'))
    assert.ok(layouts.has('cards'))
    assert.ok(layouts.has('list'))
    assert.ok(layouts.has('board'))
    assert.ok(views.every((v) => v.builtin === true && Array.isArray(v.source.spaces) && v.source.spaces.length > 0))
  })

  it('filters by space, zone, query, exts, tags, triageStatus, minRating, properties, and hasNote', () => {
    const bySpace = helpers.filterAndSortBaseItems(sampleItems, {
      source: { spaces: ['workspace', 'product'] },
      sortBy: 'mtimeDesc',
    })
    assert.deepEqual(
      bySpace.map((i) => i.space),
      ['workspace', 'product'],
    )

    const byPropEq = helpers.filterAndSortBaseItems(sampleItems, {
      source: { spaces: ['materials', 'workspace', 'product'] },
      filter: { properties: [{ key: 'priority', op: 'eq', value: 'high' }] },
    })
    assert.deepEqual(
      byPropEq.map((i) => i.name),
      ['attention.pdf'],
    )

    const byPropContains = helpers.filterAndSortBaseItems(sampleItems, {
      source: { spaces: ['materials', 'workspace', 'product'] },
      filter: { properties: [{ key: 'project', op: 'contains', value: 'survey' }] },
    })
    assert.deepEqual(
      byPropContains.map((i) => i.name),
      ['attention.pdf'],
    )

    const byPropExists = helpers.filterAndSortBaseItems(sampleItems, {
      source: { spaces: ['materials', 'workspace', 'product'] },
      filter: { properties: [{ key: 'course', op: 'exists' }] },
    })
    assert.deepEqual(
      byPropExists.map((i) => i.name),
      ['信号系统.um'],
    )

    const byHasNote = helpers.filterAndSortBaseItems(sampleItems, {
      source: { spaces: ['materials', 'workspace', 'product'] },
      filter: { hasNote: true },
    })
    assert.deepEqual(
      byHasNote.map((i) => i.name),
      ['attention.pdf'],
    )

    const bySortName = helpers.filterAndSortBaseItems(sampleItems, {
      source: { spaces: ['materials', 'workspace', 'product'] },
      sortBy: 'nameAsc',
    })
    assert.equal(bySortName[0].name, 'attention.pdf')

    const bySortRating = helpers.filterAndSortBaseItems(sampleItems, {
      source: { spaces: ['materials', 'workspace', 'product'] },
      sortBy: 'ratingDesc',
    })
    assert.deepEqual(
      bySortRating.map((i) => i.rating),
      [5, 4, 3],
    )
  })

  it('groups items cleanly by none, space, zone, triageStatus, and ext', () => {
    const gNone = helpers.groupBaseItems(sampleItems, 'none')
    assert.equal(gNone.length, 1)
    assert.equal(gNone[0].items.length, 3)

    const gSpace = helpers.groupBaseItems(sampleItems, 'space')
    assert.deepEqual(
      gSpace.map((g) => g.key),
      ['materials', 'workspace', 'product'],
    )

    const gZone = helpers.groupBaseItems(sampleItems, 'zone')
    assert.equal(gZone.length, 3)

    const gTriage = helpers.groupBaseItems(sampleItems, 'triageStatus')
    assert.deepEqual(
      gTriage.map((g) => g.key),
      ['inbox', 'curated', 'unassigned'],
    )

    const gExt = helpers.groupBaseItems(sampleItems, 'ext')
    assert.deepEqual(
      gExt.map((g) => g.key),
      ['.apkg', '.pdf', '.um'],
    )
  })

  it('degrades gracefully when storage.views.* and storage.meta.* RPCs are not yet mounted', async () => {
    const failingClient = {
      call: async () => {
        throw new Error('METHOD_NOT_FOUND')
      },
    }
    const views = await helpers.fetchStorageBaseViews(failingClient)
    assert.equal(views.length, 5)

    const qRes = await helpers.queryStorageBaseView(
      failingClient,
      { viewId: 'builtin:all-files' },
      sampleItems,
      views,
    )
    assert.equal(qRes.fallback, true)
    assert.equal(qRes.total, 3)
    assert.equal(qRes.items.length, 3)

    assert.equal(await helpers.getStorageEntryMeta(failingClient, 'workspace://a.um'), null)
    assert.deepEqual(await helpers.listStorageMetaKeys(failingClient), [])
  })

  it('evaluates V2 filterGroup across metadata fields, prop.*, regex matches/notMatches, numeric ops, AND/OR & negate', () => {
    // Regex matches on file.name
    const regexMatched = helpers.filterAndSortBaseItems(sampleItems, {
      source: { spaces: ['materials', 'workspace', 'product'] },
      filterGroup: {
        combinator: 'and',
        rules: [{ field: 'file.name', op: 'matches', value: '\\.(um|pdf)$' }],
      },
      sortBy: 'nameAsc',
    })
    assert.deepEqual(
      regexMatched.map((i) => i.name),
      ['attention.pdf', '信号系统.um'],
    )

    // Regex notMatches + prop.<key>
    const notMatchesAndProp = helpers.filterAndSortBaseItems(sampleItems, {
      source: { spaces: ['materials', 'workspace', 'product'] },
      filterGroup: {
        combinator: 'and',
        rules: [
          { field: 'file.name', op: 'notMatches', value: '\\.apkg$' },
          { field: 'prop.priority', op: 'eq', value: 'high' },
        ],
      },
    })
    assert.deepEqual(
      notMatchesAndProp.map((i) => i.name),
      ['attention.pdf'],
    )

    // OR combinator across file.tags & prop.course
    const orMatched = helpers.filterAndSortBaseItems(sampleItems, {
      source: { spaces: ['materials', 'workspace', 'product'] },
      filterGroup: {
        combinator: 'or',
        rules: [
          { field: 'file.tags', op: 'eq', value: 'flashcards' },
          { field: 'prop.course', op: 'eq', value: 'EE201' },
        ],
      },
      sortBy: 'nameAsc',
    })
    assert.deepEqual(
      orMatched.map((i) => i.name),
      ['dsp.apkg', '信号系统.um'],
    )

    // Numeric comparison on rating + exists/notExists on note
    assert.equal(
      helpers.evaluateFilterGroup(sampleItems[0], {
        combinator: 'and',
        rules: [
          { field: 'rating', op: 'gte', value: '5' },
          { field: 'note', op: 'exists' },
        ],
      }),
      true,
    )
    assert.equal(
      helpers.evaluateFilterGroup(sampleItems[1], {
        combinator: 'and',
        rules: [{ field: 'note', op: 'notExists' }],
      }),
      true,
    )

    // Negate group & invalid regex graceful handling
    assert.equal(
      helpers.evaluateFilterGroup(sampleItems[0], {
        combinator: 'and',
        negate: true,
        rules: [{ field: 'file.space', op: 'eq', value: 'materials' }],
      }),
      false,
    )
    assert.equal(
      helpers.evaluateFilterGroup(sampleItems[0], {
        combinator: 'and',
        rules: [{ field: 'file.name', op: 'matches', value: '[invalid-regex' }],
      }),
      false,
    )
  })

  it('resolves effective form when forms/activeFormId are present (View vs Form separation)', () => {
    const form = helpers.getEffectiveBaseForm({
      layout: 'table',
      groupBy: 'none',
      sortBy: 'mtimeDesc',
      activeFormId: 'form:cards',
      forms: [
        { id: 'form:table', name: '表格', type: 'table', groupBy: 'none', sortBy: 'mtimeDesc' },
        { id: 'form:cards', name: '卡片', type: 'cards', groupBy: 'zone', sortBy: 'ratingDesc' },
      ],
    })
    assert.equal(form.type, 'cards')
    assert.equal(form.groupBy, 'zone')
    assert.equal(form.sortBy, 'ratingDesc')
  })

  it('generates .usv default paths and recognizes both .usv and legacy .ubase.json source files', () => {
    assert.equal(helpers.defaultBaseViewFilePath('custom:weekly-papers'), 'UniMaterials/custom_weekly-papers.usv')
    assert.equal(helpers.isBaseViewSourcePath('/tmp/ws/UniMaterials/demo.usv'), true)
    assert.equal(helpers.isBaseViewSourcePath('UniMaterials/legacy.ubase.json'), true)
    assert.equal(helpers.isBaseViewSourcePath('UniMaterials/notes.json'), false)
    assert.equal(helpers.isBaseViewSourcePath(''), false)
  })
})

describe('InspectorHub BottomPanel state synchronization', () => {
  it('broadcasts selection, meta updates, metaKeys, and metaSaved notifications', () => {
    const hub = new hubMod.InspectorHub()
    const states = []
    const savedEvents = []
    const sub1 = hub.onDidChangeState((s) => states.push(s))
    const sub2 = hub.onDidMetaSaved((m) => savedEvents.push(m))

    hub.setSelection(
      {
        physicalId: 'workspace://UniMap/demo.um',
        space: 'workspace',
        relPath: 'UniMap/demo.um',
        name: 'demo.um',
        ext: '.um',
        kind: 'map',
      },
      null,
      ['project', 'priority'],
    )
    assert.equal(states.length, 1)
    assert.equal(states[0].entry.physicalId, 'workspace://UniMap/demo.um')
    assert.deepEqual(states[0].metaKeys, ['priority', 'project'])

    const savedMeta = {
      physicalId: 'workspace://UniMap/demo.um',
      space: 'workspace',
      relPath: 'UniMap/demo.um',
      entryKind: 'file',
      status: 'curated',
      rating: 5,
      tags: ['dsp'],
      note: 'Updated from BottomPanel',
      properties: { priority: 'high', owner: 'alice' },
      updatedAt: 123456,
    }
    hub.updateMeta(savedMeta, ['project'])
    hub.notifyMetaSaved(savedMeta)

    assert.equal(states.length, 2)
    assert.equal(states[1].entry.note, 'Updated from BottomPanel')
    assert.equal(states[1].entry.rating, 5)
    assert.deepEqual(states[1].metaKeys, ['owner', 'priority', 'project'])
    assert.equal(savedEvents.length, 1)
    assert.equal(savedEvents[0].physicalId, 'workspace://UniMap/demo.um')

    hub.clear()
    assert.equal(hub.getState().entry, null)

    sub1.dispose()
    sub2.dispose()
  })
})
