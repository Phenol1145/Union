import type { Pin } from '@uni/unidataset/medium'

export type Site = 'codeforces' | 'leetcode' | 'luogu'
export type PracticeState = 'unattempted' | 'attempted' | 'accepted'
export interface Topic { id: string; name: string }
export interface AlgorithmProblem {
  id: string
  title: string
  statement?: string
  input?: string
  output?: string
  constraints?: string[]
  topicIds: string[]
  variantOf?: string
}
export interface Listing {
  id: string
  site: Site
  externalId: string
  problemId: string
  url: string
  difficulty?: string | number | null
  contest?: string
}
export interface Progress {
  accountId: string
  listingId: string
  state: PracticeState
  review: boolean
  notes?: string
}
export interface Submission {
  id: string
  accountId: string
  listingId: string
  verdict: string
  submittedAt: string
  language?: string
  sourceRef?: string
}
export interface AlgorithmData {
  topics: Topic[]
  problems: AlgorithmProblem[]
  listings: Listing[]
  progress: Progress[]
  submissions: Submission[]
}
export interface AlgorithmSnapshot extends AlgorithmData {
  workspace: string
  revision: number
  problemPins: Record<string, Pin>
  listingPins: Record<string, Pin>
}

export const schemaIds = {
  topics: 'algorithm-topic', problems: 'algorithm-problem', listings: 'algorithm-listing',
  progress: 'algorithm-progress', submissions: 'algorithm-submission',
} as const
export type Group = keyof AlgorithmData
export type Entry = AlgorithmData[Group][number]
export const groups = Object.keys(schemaIds) as Group[]
export const keyOf = (entry: Entry) => 'id' in entry ? entry.id : JSON.stringify([entry.accountId, entry.listingId])

function check(ok: unknown, path: string): asserts ok {
  if (!ok) throw Object.assign(new TypeError('Invalid AlgorithmProblem catalog at ' + path),
    { code: 'INVALID_ALGORITHM_CATALOG', path })
}

type Rule = (v: unknown) => boolean
const text = (v: unknown): v is string =>
  typeof v === 'string' && !!v.trim() && !/[\u0000\ud800-\udfff]/u.test(v)
const id = (v: unknown) => text(v) && v.trim() === v && !/[\x00-\x1f\x7f]/.test(v)
const url: Rule = value => {
  if (!text(value) || !/^https?:\/\/[^\s\\]+$/i.test(value)) return false
  try {
    const parsed = new URL(value)
    return !!parsed.hostname && !parsed.username && !parsed.password
  } catch { return false }
}
const timestamp: Rule = value => {
  if (!text(value) || !/^(?!0000)\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)) return false
  const day = value.slice(0, 10)
  return Number.isFinite(Date.parse(value)) && new Date(day).toISOString().slice(0, 10) === day
}
function dataProperty(object: object, key: PropertyKey) {
  const field = Object.getOwnPropertyDescriptor(object, key)
  return field?.enumerable === true && 'value' in field
}
function list(value: unknown): value is unknown[] {
  if (!Array.isArray(value) || Reflect.ownKeys(value).length !== value.length + 1) return false
  for (let i = 0; i < value.length; ++i) if (!dataProperty(value,i)) return false
  return true
}
const many = (rule: Rule): Rule => v => list(v) && v.every(rule)
const optional = (rule: Rule): Rule => v => v === undefined || rule(v)
const rules: { [K in Group]: Record<keyof AlgorithmData[K][number], Rule> } = {
  topics: { id, name: text },
  problems: { id, title: text, statement: optional(text), input: optional(text), output: optional(text),
    constraints: optional(many(text)), topicIds: many(id), variantOf: optional(id) },
  listings: { id, site: v => v === 'codeforces' || v === 'leetcode' || v === 'luogu',
    externalId: id, problemId: id, url, contest: optional(id),
    difficulty: optional(v => v === null || text(v) || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0)) },
  progress: { accountId: id, listingId: id, state: v => v === 'unattempted' || v === 'attempted' || v === 'accepted',
    review: v => typeof v === 'boolean', notes: optional(v => v === '' || text(v)) },
  submissions: { id, accountId: id, listingId: id, verdict: text, submittedAt: timestamp,
    language: optional(text), sourceRef: optional(id) },
}

function object(value: unknown, allowed: object, path: string): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)), path)
  check(Reflect.ownKeys(value).every(k => typeof k === 'string' && Object.hasOwn(allowed,k) && dataProperty(value,k)), path)
}

function parseGroup(group: Group, input: unknown) {
  check(list(input), group)
  const entries = new Map<string, Entry>()
  for (const [i, raw] of input.entries()) {
    const path = `${group}[${i}]`
    object(raw, rules[group], path)
    for (const [field, accepts] of Object.entries(rules[group]) as [string, Rule][]) {
      check(accepts(raw[field]), path + '.' + field)
    }
    // Repeated graph fields have no separate empty-array marker. JSON stores both signed zeros as 0.
    const fields = Object.entries(raw).filter(([k,v]) =>
      v !== undefined && !(k === 'constraints' && Array.isArray(v) && !v.length))
    const row = Object.fromEntries(fields.map(([k,v]) => [k,v === 0 ? 0 : v])) as unknown as Entry
    const key = keyOf(row)
    check(!entries.has(key), path + '.identity')
    entries.set(key, structuredClone(row))
  }
  return entries
}

/** Referenced problems precede their variants, even for a long chain imported in reverse. */
export function problemOrder(problems: AlgorithmProblem[]) {
  const byId = new Map(problems.map(row => [row.id, row]))
  const done = new Set<string>()
  const ordered: AlgorithmProblem[] = []
  for (const start of problems) {
    const chain: AlgorithmProblem[] = []
    const seen = new Set<string>()
    let p = start
    while (!done.has(p.id)) {
      check(!seen.has(p.id), 'problems.variantOf')
      seen.add(p.id)
      chain.push(p)
      if (!p.variantOf) break
      const parent = byId.get(p.variantOf)
      check(parent, 'problems.variantOf')
      p = parent
    }
    for (const item of chain.reverse()) {
      done.add(item.id)
      ordered.push(item)
    }
  }
  return ordered
}

/** A patch upserts whole records. Omitted collections and unrelated identities are preserved. */
export function readAlgorithmCatalog(input: unknown, previous?: AlgorithmData): AlgorithmData {
  object(input, schemaIds, 'catalog')
  const result = Object.fromEntries(groups.map(group => {
    const rows = new Map<string, Entry>()
    for (const row of previous?.[group] ?? []) rows.set(keyOf(row), row)
    const patch = parseGroup(group, Object.hasOwn(input,group) ? input[group] : [])
    for (const [key, next] of patch) {
      const old = rows.get(key)
      if (old && 'externalId' in old) {
        check('externalId' in next && old.site === next.site && old.externalId === next.externalId &&
          old.problemId === next.problemId, 'listings.identity')
      }
      if (old && 'submittedAt' in old) {
        check('submittedAt' in next && next.accountId === old.accountId && next.listingId === old.listingId &&
          next.submittedAt === old.submittedAt, 'submissions.identity')
      }
      rows.set(key, next)
    }
    return [group, [...rows.values()]]
  })) as unknown as AlgorithmData

  const topics = new Set(result.topics.map(row => row.id))
  for (const [i, p] of result.problems.entries()) {
    check(new Set(p.topicIds).size === p.topicIds.length && p.topicIds.every(id => topics.has(id)),
      `problems[${i}].topicIds`)
  }
  const problems = new Set(problemOrder(result.problems).map(row => row.id))
  const publicKeys = new Set<string>()
  const listings = new Set<string>()
  for (const [i, l] of result.listings.entries()) {
    const key = JSON.stringify([l.site,l.externalId])
    check(!publicKeys.has(key), `listings[${i}].externalId`)
    check(problems.has(l.problemId), `listings[${i}].problemId`)
    publicKeys.add(key)
    listings.add(l.id)
  }
  for (const group of ['progress','submissions'] as const) {
    for (const [i, item] of result[group].entries()) check(listings.has(item.listingId), `${group}[${i}].listingId`)
  }
  return result
}
