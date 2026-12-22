// #16. The host passes a dedicated directory. No path or source URI is accepted
// from a view. Only a new, explicit search and selection can authorize a write.
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { basic, readSelectionMedium, requireValue } from '../../packages/unidataset/dist/medium/index.js'
import { validateDatasetItem } from '../../packages/unidataset/dist/core/validator.js'
import { makeLiteratureClipPointerUri } from '../../packages/unidataset/dist/pointer/uri.js'
import { createEngineKernels } from '../../packages/uniengine/dist/kernels/index.js'
import { KernelDatasetStore } from '../../packages/uniengine/dist/dataset/store.js'
import { UniditTypeRegistry } from '../../packages/uniengine/dist/unidit/typeRegistry.js'
import { extractReadablePage, SearchStore } from '../../packages/uniengine/dist/search/index.js'
import { QuoteSubengine } from '../../packages/uniengine/dist/quote/index.js'
import { UniCardsStore } from '../../packages/uniengine/dist/cards/index.js'
import { parseOfficeDocumentBuffer, serializeCsv } from '../../packages/uniengine/dist/office/parsers/index.js'

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const evidence = {
  id: 'research-evidence', name: '研究摘录',
  slots: [
    { role: 'title', label: '题名', valueType: 'text', multiplicity: '1' },
    { role: 'quote', label: '摘录', valueType: 'text', multiplicity: '1' },
    { role: 'page', label: '页码', valueType: 'integer', multiplicity: '1' },
  ],
}
function losses(kind) {
  return [
    '其他摘录、内部备注和页面排版', '原库的类型约束与可写关联',
    ...(kind === 'annotation' ? [] : ['卡片模板和复习进度']),
    '去除输入首尾空白', 'CSV 中疑似公式的文本加单引号前缀',
  ]
}

function check(condition, code = 'INVALID_INPUT') {
  if (!condition) throw Object.assign(new Error(code), { code })
}

function fields(input, keys) {
  check(input && typeof input === 'object' && !Array.isArray(input) &&
    Object.keys(input).length === keys.length && keys.every(key => Object.hasOwn(input, key)))
}

function string(value, max = 8192) {
  check(typeof value === 'string' && value.isWellFormed() && !value.includes('\0') && value.length <= max)
  return value
}

function body(value) {
  const text = string(value).trim()
  check(text)
  return text
}

function reference(input) {
  fields(input, ['id', 'version'])
  check(string(input.id, 128) && /^[a-f0-9]{64}$/.test(string(input.version, 64)))
}

function fixture({ datasets, types, search, quote }) {
  const now = Date.now()
  const save = (category, id, title, payload) => {
    const meta = { category, id, title, createdAt: now, updatedAt: now, version: 1, schemaVersion: '1.0.0' }
    check(!datasets.exists(category, id) && validateDatasetItem({ meta, payload }).valid)
    datasets.save(category, id, { meta, payload }, { skipFileMirror: true })
  }
  types.upsertSemantic(evidence)
  const rows = []
  for (const [paper, title, snippets] of [
    ['leaves', '光合作用观察手册（合成）', [
      [3, '光合作用将光能转化为化学能。'],
      [8, '叶绿素吸收红光和蓝光。'],
    ]],
    ['cells', '细胞呼吸实验笔记（合成）', [[2, '细胞呼吸释放有机物中的能量。']]],
  ]) {
    const url = 'https://research.invalid/' + paper
    const citation = { title, authors: ['合成资料组'], url }
    const { id: paperId } = quote.upsertPaper({ ...citation, sourceKey: paper })
    const clips = snippets.map(([page, paragraph]) => {
      const id = paper + '-' + page
      const source = makeLiteratureClipPointerUri(paper, undefined, id)
      const html = '<title>' + title + '</title><body><p>' + paragraph + '</p></body>'
      const readable = extractReadablePage(html, { url })
      const bookmark = search.addBookmark({ url: url + '#p' + page, title: readable.title,
        note: readable.text, tags: ['research'] })
      quote.createExcerpt({ paperIdOrAlias: paperId, quoteText: readable.text, page, alias: source, locator: source })
      rows.push({ id, cells: { paper, clip: id, bookmark: bookmark.id } })
      return { id, page, quote: readable.text, comment: '内部备注，禁止投影' }
    })
    save('literature', paper, title, { citation, clips })
  }
  const columns = ['paper', 'clip', 'bookmark'].map(key => ({ id: key, key, label: key, type: 'text' }))
  save('tables', 'research-clips', '研究摘录索引', { columns, rows })
}

function initialize(services, seed) {
  const { db } = services
  db.sqlExec(`CREATE TABLE IF NOT EXISTS research_results (
    id TEXT PRIMARY KEY, request_hash TEXT NOT NULL UNIQUE, kind TEXT NOT NULL,
    medium TEXT NOT NULL, title TEXT NOT NULL, page INTEGER NOT NULL, version TEXT NOT NULL, card_id TEXT
  )`)
  // Any source edit, including edit-then-undo in another connection, clears
  // outstanding approvals. Writing a result does not edit a source table.
  db.sqlExec('CREATE TABLE IF NOT EXISTS research_revision (id INTEGER PRIMARY KEY CHECK(id=1), token TEXT NOT NULL)')
  db.sqlExec('INSERT OR IGNORE INTO research_revision VALUES (1, lower(hex(randomblob(32))))')
  for (const table of ['datasets', 'search_bookmarks', 'unidit_types']) {
    for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
      db.sqlExec('CREATE TRIGGER IF NOT EXISTS research_' + table + '_' + event + ' AFTER ' + event + ' ON ' + table +
        ' BEGIN UPDATE research_revision SET token=lower(hex(randomblob(32))); END')
    }
  }
  if (seed && !db.getMeta('research.seeded')) {
    fixture(services)
    db.setMeta('research.seeded', true)
  }
}

// Trusted adapter only. The host resolves the Storage reference and selected fields before
// projecting the first excerpt into the same index used by the original research workbench.
function importCaptured({db, datasets, quote, search, types}, {resourceId, revision, url, title, text}) {
  const paper = 'web-' + hash([resourceId, revision]).slice(0, 24)
  const id = paper + '-1'
  const source = makeLiteratureClipPointerUri(paper, undefined, id)
  const result = { resourceId, revision, id }
  const passage = body(text.slice(0, 4000))
  check(['https:', 'http:'].includes(new URL(url).protocol))
  return db.transaction(() => {
    db.sqlExec(`CREATE TABLE IF NOT EXISTS research_imports (
      id TEXT PRIMARY KEY, resource TEXT NOT NULL, revision TEXT NOT NULL, source TEXT NOT NULL)`)
    if (db.sqlQuery('SELECT id FROM research_imports WHERE id=?', [id]).length) return result
    if (!types.getType(evidence.id)) types.upsertSemantic(evidence)
    const now = Date.now()
    const save = (category, key, label, payload, prior) => {
      const meta = { category, id:key, title:label, createdAt:prior?.meta.createdAt ?? now, updatedAt:now,
        version:(prior?.meta.version ?? 0) + 1, schemaVersion:'1.0.0' }
      check(validateDatasetItem({meta,payload}).valid)
      datasets.save(category, key, {meta,payload}, {skipFileMirror:true})
    }
    const citation = { title, authors:['UniSearch'], url }
    const {id:paperId} = quote.upsertPaper({...citation, sourceKey:paper})
    const bookmark = search.addBookmark({url:url + '#p1', title, note:passage, tags:['research']})
    quote.createExcerpt({paperIdOrAlias:paperId, quoteText:passage, page:1, alias:source, locator:source})
    save('literature', paper, title, {citation, clips:[{id, page:1, quote:passage}]})
    const index = datasets.read('tables','research-clips')
    const columns = index?.payload.columns ?? ['paper','clip','bookmark'].map(key => ({id:key,key,label:key,type:'text'}))
    const row = {id, cells:{paper,clip:id,bookmark:bookmark.id}}
    save('tables','research-clips','研究摘录索引',{columns,rows:[...(index?.payload.rows ?? []),row]},index)
    db.sqlExec('INSERT INTO research_imports VALUES (?,?,?,?)',[id,resourceId,revision,source])
    return result
  })
}

// An index row grants access to exactly one bookmarked literature clip. It
// never exposes the full paper, private comments or other search history.
function sources({ db, datasets, search, pointer, types }, query, onlyId) {
  const index = datasets.read('tables', 'research-clips')
  if (!index) return []
  const bookmarks = new Map(search.listBookmarks().map(book => [book.id, book]))
  const revision = db.sqlQuery('SELECT token FROM research_revision')[0].token
  const schema = types.getType(evidence.id)
  check(schema && evidence.slots.every((slot, i) => schema.slots[i]?.role === slot.role &&
    schema.slots[i].valueType === slot.valueType && schema.slots[i].multiplicity === slot.multiplicity) &&
    schema.slots.length === evidence.slots.length, 'STALE_SOURCE')
  const hits = []
  const seen = new Set()
  for (const { id, cells } of index.payload.rows) {
    if (onlyId && id !== onlyId) continue
    check(!seen.has(id) && id === cells.clip, 'STALE_SOURCE')
    seen.add(id)
    const book = bookmarks.get(cells.bookmark)
    if (!book?.tags.includes('research')) continue
    if (![book.title, book.note].some(value => value?.toLowerCase().includes(query))) continue
    const paper = datasets.read('literature', cells.paper)
    const clips = paper?.payload.clips.filter(clip => clip.id === id)
    check(clips?.length === 1, 'STALE_SOURCE')
    const { page, quote: text } = clips[0]
    const { title, url } = paper.payload.citation
    const source = makeLiteratureClipPointerUri(cells.paper, undefined, id)
    const node = pointer.resolve(source)
    const parent = pointer.resolve('unipapers://' + cells.paper)
    check(book.title === title && book.note === text && book.url === url + '#p' + page &&
      Number.isSafeInteger(page) && page > 0 && node?.kind === 'quote.excerpt' &&
      node.props.quoteText === text && node.props.page === String(page) && node.props.locator === source &&
      parent?.kind === 'quote.paper' && parent.props.title === title && parent.id === node.props.paperId, 'STALE_SOURCE')
    const version = hash([revision, id, source, title, text, page, node.id, parent.id])
    hits.push({ id, version, title, text, source, page })
  }
  return hits
}

function resolve(services, { id, version }) {
  const item = sources(services, '', id)[0]
  check(item?.version === version, 'STALE_SOURCE')
  const { title, text, source, page } = item
  const medium = readSelectionMedium({ version: 1, value: basic('text', text), source: { uri: source, version } })
  services.types.validateInstance(evidence.id, [
    { role: 'title', value: basic('text', title) },
    { role: 'quote', value: requireValue(medium) },
    { role: 'page', value: basic('integer', page) },
  ])
  return { ...item, medium }
}

// Keep only the source selection and a receipt. The editable text is read
// from quote.excerpt / cards_notes on each lookup, including after restart.
function result(db, id) {
  const row = db.sqlQuery(`
    SELECT r.*, e.props_json, n.json AS note, c.id AS card
    FROM research_results r
    LEFT JOIN nodes e ON r.kind='annotation' AND e.id=r.id AND e.kind='quote.excerpt'
    LEFT JOIN cards_notes n ON r.kind='card' AND n.id=r.id
    LEFT JOIN cards_cards c ON c.note_id=n.id AND c.id=r.card_id
    WHERE r.id=?`, [id])[0]
  check(row, 'NOT_FOUND')
  const { kind, title, page, version } = row
  const medium = readSelectionMedium(JSON.parse(row.medium))
  const { uri: source, version: sourceVersion } = medium.source
  const quote = requireValue(medium).value
  const item = { id, kind, title, page, source, sourceVersion, quote }
  if (kind === 'annotation') {
    const excerpt = JSON.parse(row.props_json)
    check(excerpt?.locator === source && excerpt.quoteText === quote && excerpt.page === String(page) &&
      excerpt.paperTitle === title, 'STALE_SOURCE')
    item.text = excerpt.note
  } else {
    const note = JSON.parse(row.note)
    check(kind === 'card' && row.card && note?.id === id && note.sourcePointer === source, 'STALE_SOURCE')
    item.front = note.fields.Front
    item.back = note.fields.Back
    item.text = item.front + '\n' + item.back
  }
  check(hash([id, row.request_hash]) === version && row.request_hash ===
    hash([source, sourceVersion, title, page, quote, kind, item.front ?? item.text, item.back]), 'STALE_SOURCE')
  return { ...item, version, losses: losses(kind) }
}

function existing(db, request) {
  const saved = db.sqlQuery('SELECT id FROM research_results WHERE request_hash=?', [request])[0]
  return saved ? result(db, saved.id) : null
}

function save(db, selected, request, kind, id, cardId = null) {
  const { medium, title, page } = selected
  db.sqlExec(`INSERT INTO research_results (id,request_hash,kind,medium,title,page,version,card_id)
    VALUES (?,?,?,?,?,?,?,?)`, [id, request, kind, JSON.stringify(medium), title, page, hash([id, request]), cardId])
  return result(db, id)
}

function csv(item) {
  const { kind, title, text, front, back, page, quote, source, sourceVersion, losses } = item
  // Quoting alone does not prevent a spreadsheet from evaluating a formula.
  const plain = cell => /^[\s\p{Cf}]*[=+@\-＝＋＠－]/u.test(cell) ? "'" + cell : cell
  const rows = [
    ['类型', '题名', '页码', '摘录', '批注', '正面', '背面', '原件位置', '原件修订', '转换损失'],
    [kind === 'card' ? '卡片' : '批注', title, String(page), quote, kind === 'annotation' ? text : '',
      front ?? '', back ?? '', source, sourceVersion, losses.join('、')].map(plain),
  ]
  const raw = '\uFEFF' + serializeCsv(rows) + '\n'
  const filename = 'research-' + kind + '-' + item.version.slice(0, 12) + '.csv'
  const document = parseOfficeDocumentBuffer(Buffer.from(raw), filename)
  check(isDeepStrictEqual(document.sheets[0].rows, rows), 'UNAVAILABLE')
  return { raw, filename, mime: 'text/csv;charset=utf-8', sha256: document.contentHash, source, losses }
}

export function openResearch({ directory, seed = false }) {
  check(string(directory, 4096).trim() && typeof seed === 'boolean')
  const vaultRoot = join(directory, 'research-vault')
  const kernels = createEngineKernels({ dbPath: join(directory, 'research.sqlite'), vaultRoot })
  const { db } = kernels
  let services, cards
  try {
    services = {
      db, pointer: kernels.pointer, datasets: new KernelDatasetStore(kernels),
      types: new UniditTypeRegistry(kernels), search: new SearchStore(db), quote: new QuoteSubengine(kernels),
    }
    cards = new UniCardsStore(vaultRoot, { kernels })
    db.transaction(() => initialize(services, seed))
  } catch (error) {
    kernels.dispose()
    throw error
  }

  let candidates = new Map()
  let active
  const pending = new Map()
  const open = () => check(!db.isClosed(), 'UNAVAILABLE')
  const authorize = selection => {
    open()
    check(active && selection === active.selection && Date.now() < active.expiresAt, 'INVALID_SELECTION')
    return resolve(services, active)
  }
  const start = (selection, kind, first, second) => {
    const selected = authorize(selection)
    const { source, version, title, page, text } = selected
    const request = hash([source, version, title, page, text, kind, first, second])
    return { selected, request, previous: existing(db, request) }
  }
  return {
    importCaptured(input) {
      open()
      return importCaptured(services, input)
    },
    search(query) {
      open()
      active = undefined
      candidates.clear()
      const key = string(query, 256).trim().toLowerCase()
      const hits = db.transaction(() => {
        const rows = sources(services, key).slice(0, 100)
        services.search.createEvent({ kind: 'query', actor: 'user', query, status: 'ok',
          resultCount: rows.length, payload: { provider: 'research-bookmarks' } })
        return rows
      })
      candidates = new Map(hits.map(row => [row.id, row.version]))
      return hits
    },
    select(input) {
      open()
      active = undefined
      reference(input)
      check(candidates.get(input.id) === input.version, 'INVALID_SELECTION')
      const selected = db.transaction(() => resolve(services, input))
      active = { id: input.id, version: input.version, selection: randomUUID(), expiresAt: Date.now() + 300_000 }
      return { ...selected, ...active, slots: structuredClone(evidence.slots), losses: losses() }
    },
    annotate(input) {
      open()
      fields(input, ['selection', 'text'])
      const note = body(input.text)
      return db.transaction(() => {
        const { selected, request, previous } = start(input.selection, 'annotation', note)
        if (previous) return previous
        const { text: quoteText, page, source: locator } = selected
        const paperIdOrAlias = kernels.pointer.resolve(locator).props.paperId
        const { excerpt } = services.quote.createExcerpt({ paperIdOrAlias, quoteText, page, locator, note })
        return save(db, selected, request, 'annotation', excerpt.id)
      })
    },
    async makeCard(input) {
      open()
      fields(input, ['selection', 'front', 'back'])
      const { selection } = input
      const front = body(input.front)
      const back = body(input.back)
      const { selected, request, previous } = db.transaction(() => start(selection, 'card', front, back))
      if (previous) return previous
      const key = selection + ':' + request
      if (pending.has(key)) return pending.get(key)
      // The queue can yield between validation and commit. Recheck the same
      // selection inside UniCardsStore's transaction, rolling back on failure.
      let saved
      const replay = new Error('Duplicate card')
      const work = cards.upsertNoteChecked({
        modelId: 'basic', fields: { Front: front, Back: back }, sourcePointer: selected.source,
      }, ({ note, cards }) => {
        authorize(selection)
        // Another connection may have committed while the card was queued.
        // Roll this one back before returning the winning receipt.
        saved = existing(db, request)
        if (saved) throw replay
        check(cards.length === 1, 'UNAVAILABLE')
        saved = save(db, selected, request, 'card', note.id, cards[0].id)
      }).then(() => {
        check(saved, 'UNAVAILABLE')
        return saved
      }, error => {
        if (error === replay) return saved
        throw error
      }).finally(() => pending.delete(key))
      pending.set(key, work)
      return work
    },
    lookup(query) {
      open()
      const key = string(query, 256).trim().toLowerCase()
      return db.transaction(() => {
        const matches = []
        for (const { id } of db.sqlQuery('SELECT id FROM research_results ORDER BY rowid DESC')) {
          const item = result(db, id)
          if ([item.text, item.quote, item.title, item.source].some(value => value.toLowerCase().includes(key))) {
            matches.push(item)
            if (matches.length === 100) break
          }
        }
        return matches
      })
    },
    export(input) {
      open()
      reference(input)
      const item = result(db, input.id)
      check(input.version === item.version, 'STALE_SOURCE')
      return csv(item)
    },
    close() {
      active = undefined
      candidates.clear()
      cards.dispose()
      kernels.dispose()
    },
  }
}
