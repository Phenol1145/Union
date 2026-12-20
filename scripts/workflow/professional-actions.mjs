// The host chooses the database. Requests only describe these five operations.
import { isDeepStrictEqual } from 'node:util'
import { expandBoundary, getChemSampleStructure, listChemSamples, measureGeometry } from '../../packages/uniengine/dist/chem/index.js'
import { DesignSubengine, parseSvgToNodes, renderBoardSvg } from '../../packages/uniengine/dist/design/index.js'
import { sha256Hex } from '../../packages/uniengine/dist/kernels/index.js'
import { LabTraceStore } from '../../packages/uniengine/dist/lab/index.js'
import { ManagerSubengine } from '../../packages/uniengine/dist/manager/index.js'
import { TimeSubengine } from '../../packages/uniengine/dist/time/index.js'
import { cardNodes } from './design-medium.mjs'

export class Fault extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

export function check(condition, code = 'INVALID_INPUT') {
  if (!condition) throw new Fault(code)
}

export function fields(object, keys) {
  check(object && typeof object === 'object' && !Array.isArray(object) &&
    Object.keys(object).length === keys.length && keys.every(key => Object.hasOwn(object, key)))
}

export function checkId(operation) {
  check(typeof operation === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(operation))
}

function integer(value, min, max) {
  check(Number.isInteger(value) && value >= min && value <= max)
}

export function readSubmission(body) {
  check(body && typeof body === 'object' && !Array.isArray(body))
  const { operation, kind, ...input } = body
  checkId(operation)
  if (['design', 'manager', 'time'].includes(kind)) {
    const { title } = input
    check(typeof title === 'string' && title.isWellFormed() && title.length > 0 && title.length <= 120 &&
      title === title.trim() && !/[\x00-\x1F\u0085\u2028\u2029\uFFFE\uFFFF]/u.test(title))
  }
  switch (kind) {
    case 'design':
      fields(input, ['title', 'width', 'height'])
      integer(input.width, 1, 16384)
      integer(input.height, 1, 16384)
      break
    case 'chem':
      fields(input, ['sample', 'a', 'b'])
      check(listChemSamples().some(sample => sample.id === input.sample))
      integer(input.a, 0, 65535)
      integer(input.b, 0, 65535)
      break
    case 'lab': {
      const bootstrap = Object.hasOwn(input, 'resamples')
      fields(input, bootstrap ? ['values', 'resamples'] : ['values'])
      if (bootstrap) integer(input.resamples, 1, 100000)
      check(Array.isArray(input.values))
      integer(input.values.length, 1, 4096)
      for (const value of input.values) check(Number.isFinite(value) && Math.abs(value) <= 1e12)
      break
    }
    case 'manager':
      fields(input, ['title'])
      break
    case 'time':
      fields(input, ['title', 'seconds'])
      integer(input.seconds, 1, 86400)
      break
    default:
      throw new Fault('INVALID_INPUT')
  }
  // Match the durable JSON representation on the very first attempt too (e.g. -0).
  return { operation, kind, input: JSON.parse(JSON.stringify(input)) }
}

function measure({ sample, a, b }) {
  const structure = getChemSampleStructure(sample)
  // The viewer also displays translated atoms on cell edges. Number original sites only.
  const atoms = expandBoundary(structure).filter(atom => atom.imageShift.every(step => step === 0))
    .map(atom => ({ ...atom, index: atom.siteIndex }))
  check(atoms[a] && atoms[b], 'ATOM_NOT_FOUND')
  check(a !== b, 'ATOM_PAIR_REQUIRED')
  const { value: distance, labels } = measureGeometry(atoms, structure, [a, b], true)
  return { distance, labels }
}

function summarize(values) {
  const count = values.length
  const mean = values.reduce((sum, x) => sum + x, 0) / count
  const variance = values.reduce((sum, x) => sum + (x - mean) ** 2, 0) / count
  return { count, mean, min: Math.min(...values), max: Math.max(...values), stddev: Math.sqrt(variance) }
}

// Keep the write transaction short and yield to other requests between batches.
// Means and completed count commit together. Recovering a job never resamples a committed batch.
function resample(db, { operation, input: { values, resamples } }) {
  const [{ completed }] = db.sqlQuery(
    'SELECT COALESCE(MAX(completed), 0) AS completed FROM professional_batches WHERE operation = ?', [operation])
  const size = Math.min(resamples - completed, 1024, Math.floor(524288 / values.length))
  const batch = []
  for (let i = 0; i < size; i++) {
    let sum = 0
    for (let j = 0; j < values.length; j++) sum += values[Math.floor(Math.random() * values.length)]
    batch.push(sum / values.length)
  }
  const done = completed + size
  db.sqlExec('INSERT INTO professional_batches (operation, completed, means) VALUES (?, ?, ?)',
    [operation, done, JSON.stringify(batch)])
  if (done < resamples) return { progress: Math.floor(100 * done / resamples) }
  const means = db.sqlQuery('SELECT means FROM professional_batches WHERE operation = ?', [operation])
    .flatMap(row => JSON.parse(row.means)).sort((a, b) => a - b)
  check(means.length === resamples, 'CHECKPOINT_LOST')
  const percentile = p => means[Math.ceil(p * means.length) - 1]
  return { result: { ...summarize(values), ci95: [percentile(0.025), percentile(0.975)] } }
}

export function deadline(job) {
  return job.createdAt + job.input.seconds * 1000
}

function startClock(db, { input, operation, createdAt }) {
  const time = new TimeSubengine({ db, now: () => createdAt })
  // clockStart would otherwise commit and displace an unrelated active session.
  check(!time.clockStatus().active, 'CLOCK_BUSY')
  const { activity } = time.createActivity({ name: input.title })
  time.clockStart({ activityId: activity.id, mode: 'free', note: operation })
  return {}
}

function stopClock(db, job, discard) {
  // A process restarted after the deadline must not bill the extra downtime.
  const time = new TimeSubengine({ db, now: () => discard ? Date.now() : deadline(job) })
  const { active } = time.clockStatus()
  check(active?.note === job.operation && active.startedAt === job.createdAt && active.status === 'running', 'CLOCK_LOST')
  const { entry } = time.clockStop({ discard })
  return discard ? {} : { result: { title: job.input.title, seconds: entry.durationSec, entryId: entry.id } }
}

export function createActions(kernels) {
  const { db } = kernels
  const design = new DesignSubengine({ kernels })
  const manager = new ManagerSubengine({ kernels })
  const lab = new LabTraceStore(db)
  const projectKey = 'PRO'
  const projectId = db.transaction(() => {
    const pinned = db.getMeta('professional.project')
    if (pinned) return pinned
    const project = manager.store.createProject({ key: projectKey, name: '专业工作台' })
    db.setMeta('professional.project', project.id)
    return project.id
  })

  function createIssue({ operation, input: { title } }) {
    const target = manager.workflow.target({ projectId, projectKey, flowId: 'professional' })
    const { issueId, identifier } = manager.workflow.create({
      ...target, operationId: operation, inputVersion: sha256Hex(title), title,
    })
    return { title, issueId, identifier }
  }

  function save({ operation, input }) {
    const file = design.getFile('studio') ?? design.createFile({ id: 'studio', name: 'Studio' })
    const page = design.getPage('cards') ?? design.upsertPage({ fileId: file.id, id: 'cards', name: 'Cards' })
    check(!design.getBoard(operation), 'BOARD_EXISTS')
    design.upsertBoard({
      fileId: file.id, pageId: page.id, id: operation, name: 'Card',
      width: input.width, height: input.height, background: '#FAF8EE', nodes: cardNodes(input),
    })
    return input
  }

  function readBoard(job) {
    check(job.kind === 'design' && job.status === 'succeeded', 'NOT_READY')
    const board = design.getBoard(job.operation)
    check(board, 'NOT_FOUND')
    check(board.id === job.operation && board.fileId === 'studio' && board.pageId === 'cards' &&
      board.name === 'Card' && board.background === '#FAF8EE' && board.width === job.input.width &&
      board.height === job.input.height && isDeepStrictEqual(board.nodes, cardNodes(job.input)), 'OPERATION_CONFLICT')
    return board
  }

  return {
    begin(job) {
      switch (job.kind) {
        case 'design': return { result: save(job) }
        case 'chem': return { result: measure(job.input) }
        case 'lab': return job.input.resamples ? {} : { result: summarize(job.input.values) }
        case 'time': return startClock(db, job)
        case 'manager': return { result: createIssue(job) }
      }
      throw new Fault('INVALID_INPUT')
    },
    advance(job, cancel) {
      if (job.kind === 'time') return stopClock(db, job, cancel)
      check(job.kind === 'lab' && job.input.resamples, 'INVALID_INPUT')
      return cancel ? {} : resample(db, job)
    },
    recordLab(job) {
      lab.recordTrace({
        id: job.operation, source: 'notebook', toolName: 'professional.statistics',
        ok: job.status === 'succeeded', durationMs: job.updatedAt - job.createdAt,
        outputPreview: job.result ? JSON.stringify(job.result) : undefined,
        error: job.error ?? (job.status === 'cancelled' ? 'CANCELLED' : undefined),
      })
    },
    reopen(job) {
      const { width, height, nodes } = readBoard(job)
      return { title: nodes.find(node => node.id === 'title').text, width, height }
    },
    exportSvg(job) {
      const svg = renderBoardSvg(readBoard(job))
      const { width, height, nodes } = parseSvgToNodes(svg)
      check(width === job.input.width && height === job.input.height &&
        nodes.find(node => node.type === 'text')?.text === job.input.title, 'UNAVAILABLE')
      return { svg, sha256: sha256Hex(svg) }
    },
  }
}
