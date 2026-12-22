import { isAbsolute, posix, relative, resolve } from 'node:path'
import { SubpluginError, type SubpluginErrorPhase } from './errors.js'
import {
  BUILTIN_CAPABILITIES,
  BUILTIN_ONLY_CAPABILITIES,
  DYNAMIC_CAPABILITIES,
  FORBIDDEN_CAPABILITIES,
  FRONTEND_SDK_API_VERSION,
  type ActivationTrigger,
  type PlanGraphOptions,
  type SubpluginBoundary,
  type SubpluginCapability,
  type SubpluginManifest,
  type ValidateManifestOptions,
} from './types.js'

const SUBPLUGIN_ID_RE = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const SEMVER_RANGE_RE = /^(\^|~|>=)?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const SHA256_RE = /^[a-f0-9]{64}$/
const TRIGGER_TARGET_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/
const PATH_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/

const DYNAMIC_CAP_SET = new Set<string>(DYNAMIC_CAPABILITIES)
const BUILTIN_ONLY_CAP_SET = new Set<string>(BUILTIN_ONLY_CAPABILITIES)
const BUILTIN_CAP_SET = new Set<string>(BUILTIN_CAPABILITIES)
const FORBIDDEN_CAP_SET = new Set<string>(FORBIDDEN_CAPABILITIES)

const ALLOWED_MANIFEST_KEYS: readonly string[] = [
  'schemaVersion',
  'id',
  'version',
  'apiVersion',
  'boundary',
  'dependencies',
  'capabilities',
  'optionalCapabilities',
  'resourceRoot',
  'activationTriggers',
  'sha256',
]

const EXCLUSIVE_TRIGGER_PREFIXES = ['command:', 'view:', 'customEditor:'] as const
const DYNAMIC_FORBIDDEN_TRIGGER_PREFIXES = ['command:', 'customEditor:', 'language:'] as const
const VALID_TRIGGER_PREFIXES = ['command:', 'view:', 'customEditor:', 'language:', 'event:'] as const

type SemverTuple = readonly [number, number, number]
type SemverOperator = '' | '^' | '~' | '>='

interface ParsedRange {
  readonly op: SemverOperator
  readonly tuple: SemverTuple
}

function invalidManifest(path: string, message: string, subpluginId?: string, phase: SubpluginErrorPhase = 'manifest'): never {
  throw new SubpluginError('INVALID_MANIFEST', { subpluginId, phase, path: path || '$', message })
}

function boundaryViolation(path: string, message: string, subpluginId?: string, phase: SubpluginErrorPhase = 'manifest'): never {
  throw new SubpluginError('BOUNDARY_VIOLATION', { subpluginId, phase, path: path || '$', message })
}

function fieldPath(base: string, key: string): string {
  return base ? `${base}.${key}` : key
}

/** Capture own enumerable data properties once without reading prototypes or getters. */
export function readPlainRecord(
  raw: unknown,
  path: string,
  allowedKeys?: readonly string[],
  subpluginId?: string,
  phase: SubpluginErrorPhase = 'manifest',
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    invalidManifest(path, '必须为普通对象', subpluginId, phase)
  }
  const proto = Object.getPrototypeOf(raw)
  if (proto !== null && proto !== Object.prototype) {
    invalidManifest(path, '禁止非标准原型对象', subpluginId, phase)
  }
  const data: Record<string, unknown> = Object.create(null)
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== 'string') {
      invalidManifest(path, '禁止 Symbol 属性键', subpluginId, phase)
    }
    const prop = Object.getOwnPropertyDescriptor(raw, key)
    if (
      !prop?.enumerable ||
      !('value' in prop) ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype' ||
      (allowedKeys && !allowedKeys.includes(key))
    ) {
      invalidManifest(fieldPath(path, key), '禁止或未声明的字段', subpluginId, phase)
    }
    data[key] = prop.value
  }
  return data
}

export function readStrictArray<T>(
  raw: unknown,
  path: string,
  readItem: (item: unknown, itemPath: string) => T,
  subpluginId?: string,
  phase: SubpluginErrorPhase = 'manifest',
): T[] {
  if (
    !Array.isArray(raw) ||
    Object.getPrototypeOf(raw) !== Array.prototype ||
    Reflect.ownKeys(raw).length !== raw.length + 1
  ) {
    invalidManifest(path, '必须为标准数组且不含稀疏或扩展属性', subpluginId, phase)
  }
  const out: T[] = []
  for (let i = 0; i < raw.length; i++) {
    const prop = Object.getOwnPropertyDescriptor(raw, i)
    const itemPath = `${path}[${i}]`
    if (!prop?.enumerable || !('value' in prop)) {
      invalidManifest(itemPath, '禁止稀疏数组或访问器元素', subpluginId, phase)
    }
    out.push(readItem(prop.value, itemPath))
  }
  return out
}

export function parseSemver(raw: string): SemverTuple | null {
  const match = SEMVER_RE.exec(raw)
  if (!match) return null
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null
  }
  return [major, minor, patch]
}

export function compareSemver(a: SemverTuple, b: SemverTuple): number {
  if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1
  if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1
  if (a[2] !== b[2]) return a[2] < b[2] ? -1 : 1
  return 0
}

function parseRange(raw: string): ParsedRange | null {
  const match = SEMVER_RANGE_RE.exec(raw)
  if (!match) return null
  const op = (match[1] ?? '') as SemverOperator
  const tuple = parseSemver(`${match[2]}.${match[3]}.${match[4]}`)
  if (!tuple) return null
  return { op, tuple }
}

export function satisfiesSemver(actual: string, range: string): boolean {
  const cur = parseSemver(actual)
  const parsed = parseRange(range)
  if (!cur || !parsed) return false
  const [eMajor, eMinor, ePatch] = parsed.tuple
  const [cMajor, cMinor, cPatch] = cur
  switch (parsed.op) {
    case '':
      return cMajor === eMajor && cMinor === eMinor && cPatch === ePatch
    case '^': {
      if (compareSemver(cur, parsed.tuple) < 0) return false
      if (eMajor > 0) return cMajor === eMajor
      if (eMinor > 0) return cMajor === 0 && cMinor === eMinor
      return cMajor === 0 && cMinor === 0 && cPatch === ePatch
    }
    case '~':
      return cMajor === eMajor && cMinor === eMinor && cPatch >= ePatch
    case '>=':
      return compareSemver(cur, parsed.tuple) >= 0
  }
}

export function normalizeHostApiVersion(
  hostApiVersion: number | string = FRONTEND_SDK_API_VERSION,
  path = 'apiVersion',
): { readonly major: number; readonly semver: string; readonly tuple: SemverTuple } {
  if (typeof hostApiVersion === 'number') {
    if (!Number.isSafeInteger(hostApiVersion) || hostApiVersion < 1) {
      invalidManifest(path, '宿主 API 版本必须为正整数', undefined, 'host')
    }
    return { major: hostApiVersion, semver: `${hostApiVersion}.0.0`, tuple: [hostApiVersion, 0, 0] }
  }
  if (typeof hostApiVersion === 'string') {
    const tuple = parseSemver(hostApiVersion)
    if (!tuple || tuple[0] < 1) {
      invalidManifest(path, '宿主 API 版本必须为有效的三段语义化版本号', undefined, 'host')
    }
    return { major: tuple[0], semver: hostApiVersion, tuple }
  }
  invalidManifest(path, '宿主 API 版本格式无效', undefined, 'host')
}

export function isCompatibleApiVersion(
  declared: number | string,
  hostApiVersion: number | string = FRONTEND_SDK_API_VERSION,
): boolean {
  let host: { readonly major: number; readonly semver: string }
  try {
    host = normalizeHostApiVersion(hostApiVersion)
  } catch {
    return false
  }
  if (typeof declared === 'number') {
    if (!Number.isSafeInteger(declared) || declared < 1) return false
    return declared === host.major
  }
  if (typeof declared === 'string') {
    const parsed = parseRange(declared)
    if (!parsed) return false
    // Enforce major-version compatibility in addition to semver range matching.
    if (parsed.tuple[0] !== host.major) return false
    return satisfiesSemver(host.semver, declared)
  }
  return false
}

export function isExclusiveTrigger(trigger: ActivationTrigger): boolean {
  return EXCLUSIVE_TRIGGER_PREFIXES.some(prefix => trigger.startsWith(prefix))
}

export function validateActivationTrigger(
  raw: unknown,
  path: string,
  subpluginId?: string,
  phase: SubpluginErrorPhase = 'manifest',
): ActivationTrigger {
  if (typeof raw !== 'string') {
    invalidManifest(path, '激活触发器必须为字符串', subpluginId, phase)
  }
  if (raw === 'explicit') return raw
  const matchedPrefix = VALID_TRIGGER_PREFIXES.find(prefix => raw.startsWith(prefix))
  if (!matchedPrefix) {
    invalidManifest(path, '不支持的激活触发器前缀', subpluginId, phase)
  }
  const target = raw.slice(matchedPrefix.length)
  if (!TRIGGER_TARGET_RE.test(target)) {
    invalidManifest(path, '无效的激活触发器标识', subpluginId, phase)
  }
  return raw as ActivationTrigger
}

function validateSubpluginId(raw: unknown, path: string): string {
  if (typeof raw !== 'string' || raw.length > 100 || !SUBPLUGIN_ID_RE.test(raw)) {
    invalidManifest(path, '子插件 ID 必须为小写点分稳定标识符')
  }
  return raw
}

function validateCapability(
  raw: unknown,
  path: string,
  boundary: SubpluginBoundary,
  subpluginId: string,
): SubpluginCapability {
  if (typeof raw !== 'string' || !raw) {
    invalidManifest(path, '能力标识必须为非空字符串', subpluginId)
  }
  if (FORBIDDEN_CAP_SET.has(raw)) {
    boundaryViolation(path, '前端子插件禁止申请管理或后端内核能力', subpluginId)
  }
  if (boundary === 'dynamic') {
    if (BUILTIN_ONLY_CAP_SET.has(raw)) {
      boundaryViolation(path, 'dynamic 子插件禁止申请 builtin 特权能力', subpluginId)
    }
    if (!DYNAMIC_CAP_SET.has(raw)) {
      invalidManifest(path, '未知能力标识', subpluginId)
    }
    return raw as SubpluginCapability
  }
  if (!BUILTIN_CAP_SET.has(raw)) {
    invalidManifest(path, '未知能力标识', subpluginId)
  }
  return raw as SubpluginCapability
}

export function validateResourceRoot(raw: unknown, path: string, subpluginId?: string): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 256) {
    invalidManifest(path, '资源根路径必须为非空相对路径字符串', subpluginId)
  }
  if (raw !== raw.trim() || /[\x00-\x1f\x7f]/.test(raw) || raw.includes('\\')) {
    invalidManifest(path, '资源根路径包含非法控制字符或反斜杠', subpluginId)
  }
  if (raw.startsWith('/') || isAbsolute(raw) || /^[a-zA-Z]:/.test(raw) || raw.includes(':')) {
    boundaryViolation(path, '资源根路径禁止使用绝对路径或协议前缀', subpluginId)
  }
  if (raw.endsWith('/')) {
    invalidManifest(path, '资源根路径禁止尾部斜杠', subpluginId)
  }
  const segments = raw.split('/')
  for (const segment of segments) {
    if (!segment) {
      invalidManifest(path, '资源根路径包含空路径段', subpluginId)
    }
    if (segment === '..') {
      boundaryViolation(path, '资源根路径禁止路径穿越', subpluginId)
    }
    if (segment === '.') {
      boundaryViolation(path, '资源根路径禁止指向当前目录根', subpluginId)
    }
    if (!PATH_SEGMENT_RE.test(segment)) {
      invalidManifest(path, '资源根路径段包含非法字符', subpluginId)
    }
  }
  const normalized = posix.normalize(segments.join('/'))
  if (
    !normalized ||
    normalized === '.' ||
    normalized.startsWith('/') ||
    normalized === '..' ||
    normalized.startsWith('../')
  ) {
    boundaryViolation(path, '资源根路径越界', subpluginId)
  }
  return normalized
}

export function resolveConfinedResourcePath(
  baseDir: string,
  relPath: string,
  subpluginId: string,
  pathField = 'resourcePath',
): string {
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.length > 512) {
    throw new SubpluginError('BOUNDARY_VIOLATION', {
      subpluginId,
      phase: 'runtime',
      path: pathField,
      message: '资源相对路径无效',
    })
  }
  if (relPath !== relPath.trim() || /[\x00-\x1f\x7f]/.test(relPath) || relPath.includes('\\')) {
    throw new SubpluginError('BOUNDARY_VIOLATION', {
      subpluginId,
      phase: 'runtime',
      path: pathField,
      message: '资源路径禁止首尾空白、控制字符或反斜杠',
    })
  }
  if (relPath.startsWith('/') || isAbsolute(relPath) || /^[a-zA-Z]:/.test(relPath) || relPath.includes(':')) {
    throw new SubpluginError('BOUNDARY_VIOLATION', {
      subpluginId,
      phase: 'runtime',
      path: pathField,
      message: '资源路径禁止绝对路径',
    })
  }
  const segments = relPath.split('/')
  for (const segment of segments) {
    if (!segment || segment === '..' || segment === '.') {
      throw new SubpluginError('BOUNDARY_VIOLATION', {
        subpluginId,
        phase: 'runtime',
        path: pathField,
        message: '资源路径禁止越界或空段',
      })
    }
  }
  const rootAbs = resolve(baseDir)
  const targetAbs = resolve(rootAbs, ...segments)
  const rel = relative(rootAbs, targetAbs)
  if (!rel || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) {
    throw new SubpluginError('BOUNDARY_VIOLATION', {
      subpluginId,
      phase: 'runtime',
      path: pathField,
      message: '资源路径超出子插件根目录限制',
    })
  }
  return targetAbs
}

function readSingleManifest(
  raw: unknown,
  basePath: string,
  hostApi: { readonly major: number; readonly semver: string },
): SubpluginManifest {
  const data = readPlainRecord(raw, basePath, ALLOWED_MANIFEST_KEYS)
  const at = (key: string) => fieldPath(basePath, key)

  if (data.schemaVersion !== 1) {
    invalidManifest(at('schemaVersion'), '不支持的子插件清单协议版本')
  }

  const id = validateSubpluginId(data.id, at('id'))

  if (typeof data.version !== 'string' || !parseSemver(data.version)) {
    invalidManifest(at('version'), '子插件版本必须为有效的三段语义化版本号', id)
  }

  // Validate apiVersion syntax first, then compatibility with host.
  const rawApiVersion = data.apiVersion
  if (typeof rawApiVersion === 'number') {
    if (!Number.isSafeInteger(rawApiVersion) || rawApiVersion < 1) {
      invalidManifest(at('apiVersion'), 'apiVersion 必须为正整数或语义化版本约束', id)
    }
  } else if (typeof rawApiVersion === 'string') {
    if (!parseRange(rawApiVersion)) {
      invalidManifest(at('apiVersion'), 'apiVersion 语义化版本约束格式无效', id)
    }
  } else {
    invalidManifest(at('apiVersion'), 'apiVersion 必须为正整数或语义化版本约束', id)
  }
  if (!isCompatibleApiVersion(rawApiVersion, hostApi.semver)) {
    throw new SubpluginError('INCOMPATIBLE_API', {
      subpluginId: id,
      phase: 'manifest',
      path: at('apiVersion'),
      message: '子插件声明的 SDK API 版本与当前宿主不兼容',
    })
  }

  if (data.boundary !== 'builtin' && data.boundary !== 'dynamic') {
    invalidManifest(at('boundary'), 'boundary 必须为 builtin 或 dynamic', id)
  }
  const boundary: SubpluginBoundary = data.boundary

  // Dependencies
  const rawDeps = readPlainRecord(data.dependencies, at('dependencies'), undefined, id)
  const depsObj: Record<string, string> = Object.create(null)
  for (const [depId, range] of Object.entries(rawDeps)) {
    const depPath = at(`dependencies.${depId}`)
    if (!SUBPLUGIN_ID_RE.test(depId) || depId.length > 100) {
      invalidManifest(depPath, '依赖子插件 ID 格式无效', id)
    }
    if (depId === id) {
      throw new SubpluginError('DEPENDENCY_CYCLE', {
        subpluginId: id,
        phase: 'manifest',
        path: depPath,
        message: '子插件禁止声明对自身的循环依赖',
      })
    }
    if (typeof range !== 'string' || !parseRange(range)) {
      invalidManifest(depPath, '依赖版本约束仅支持精确版本、^、~ 或 >=', id)
    }
    depsObj[depId] = range
  }

  // Required capabilities
  const seenCaps = new Set<string>()
  const capabilities = readStrictArray(
    data.capabilities,
    at('capabilities'),
    (item, itemPath) => {
      const cap = validateCapability(item, itemPath, boundary, id)
      if (seenCaps.has(cap)) {
        invalidManifest(itemPath, '重复声明能力', id)
      }
      seenCaps.add(cap)
      return cap
    },
    id,
  )

  // Optional capabilities
  const seenOptional = new Set<string>()
  const optionalCapabilities = 'optionalCapabilities' in data
    ? readStrictArray(
      data.optionalCapabilities,
      at('optionalCapabilities'),
      (item, itemPath) => {
        const cap = validateCapability(item, itemPath, boundary, id)
        if (seenOptional.has(cap) || seenCaps.has(cap)) {
          invalidManifest(itemPath, '可选能力与已声明能力重复', id)
        }
        seenOptional.add(cap)
        return cap
      },
      id,
    )
    : []

  // Resource root
  const resourceRoot = validateResourceRoot(data.resourceRoot, at('resourceRoot'), id)

  // Activation triggers
  const seenTriggers = new Set<string>()
  const activationTriggers = readStrictArray(
    data.activationTriggers,
    at('activationTriggers'),
    (item, itemPath) => {
      const trigger = validateActivationTrigger(item, itemPath, id)
      if (
        boundary === 'dynamic' &&
        DYNAMIC_FORBIDDEN_TRIGGER_PREFIXES.some(prefix => trigger.startsWith(prefix))
      ) {
        boundaryViolation(itemPath, 'dynamic 子插件禁止声明全局命令、自定义编辑器或语言激活触发器', id)
      }
      if (seenTriggers.has(trigger)) {
        invalidManifest(itemPath, '激活触发器重复', id)
      }
      seenTriggers.add(trigger)
      return trigger
    },
    id,
  )
  if (activationTriggers.length === 0) {
    invalidManifest(at('activationTriggers'), '必须声明至少一个懒加载激活触发器', id)
  }

  // SHA-256 integrity
  let sha256: string | undefined
  if ('sha256' in data) {
    if (typeof data.sha256 !== 'string' || !SHA256_RE.test(data.sha256)) {
      invalidManifest(at('sha256'), 'sha256 必须为 64 位小写十六进制摘要', id)
    }
    sha256 = data.sha256
  } else if (boundary === 'dynamic') {
    boundaryViolation(at('sha256'), 'dynamic 子插件必须提供 sha256 内容完整性摘要', id)
  }

  const frozenDeps = Object.freeze({ ...depsObj })
  const manifest: SubpluginManifest = Object.freeze({
    schemaVersion: 1,
    id,
    version: data.version,
    apiVersion: rawApiVersion,
    boundary,
    dependencies: frozenDeps,
    capabilities: Object.freeze(capabilities),
    optionalCapabilities: Object.freeze(optionalCapabilities),
    resourceRoot,
    activationTriggers: Object.freeze(activationTriggers),
    ...(sha256 !== undefined ? { sha256 } : {}),
  })
  return manifest
}

export function validateSubpluginManifest(
  raw: unknown,
  options: ValidateManifestOptions = {},
): SubpluginManifest {
  const hostApi = normalizeHostApiVersion(options.hostApiVersion)
  return readSingleManifest(raw, '', hostApi)
}

function checkGraphEdgesAndSort(
  manifests: readonly SubpluginManifest[],
  indexById: ReadonlyMap<string, number>,
  options: {
    readonly allowBuiltinDependOnDynamic: boolean
    readonly pathPrefix: (index: number) => string
  },
): readonly SubpluginManifest[] {
  const edges = manifests.map((manifest, i) => {
    const base = options.pathPrefix(i)
    return Object.entries(manifest.dependencies).map(([depId, range]) => {
      const depPath = `${base}.dependencies.${depId}`
      const depIndex = indexById.get(depId)
      if (depIndex === undefined) {
        throw new SubpluginError('MISSING_DEPENDENCY', {
          subpluginId: manifest.id,
          phase: 'plan',
          path: depPath,
          message: '缺少声明的依赖子插件',
        })
      }
      const depManifest = manifests[depIndex]
      if (!satisfiesSemver(depManifest.version, range)) {
        throw new SubpluginError('INCOMPATIBLE_VERSION', {
          subpluginId: manifest.id,
          phase: 'plan',
          path: depPath,
          message: '依赖子插件版本不满足声明的语义化约束',
        })
      }
      if (
        manifest.boundary === 'builtin' &&
        depManifest.boundary === 'dynamic' &&
        !options.allowBuiltinDependOnDynamic
      ) {
        throw new SubpluginError('BOUNDARY_VIOLATION', {
          subpluginId: manifest.id,
          phase: 'plan',
          path: depPath,
          message: 'builtin 子插件禁止依赖 dynamic 子插件',
        })
      }
      return { index: depIndex, path: depPath, ownerId: manifest.id }
    })
  })

  // Iterative DFS topological sort + cycle detection (safe for deep graphs).
  const result: SubpluginManifest[] = []
  const visiting = new Set<number>()
  const done = new Set<number>()

  for (let start = 0; start < manifests.length; start++) {
    if (done.has(start)) continue
    const stack: Array<{ index: number; cursor: number }> = [{ index: start, cursor: 0 }]
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]
      visiting.add(frame.index)
      const edge = edges[frame.index][frame.cursor++]
      if (!edge) {
        visiting.delete(frame.index)
        done.add(frame.index)
        result.push(manifests[frame.index])
        stack.pop()
      } else if (visiting.has(edge.index)) {
        throw new SubpluginError('DEPENDENCY_CYCLE', {
          subpluginId: edge.ownerId,
          phase: 'plan',
          path: edge.path,
          message: '检测到子插件循环依赖',
        })
      } else if (!done.has(edge.index)) {
        stack.push({ index: edge.index, cursor: 0 })
      }
    }
  }

  return Object.freeze(result)
}

export function planSubpluginGraph(
  rawManifests: unknown,
  options: PlanGraphOptions = {},
): readonly SubpluginManifest[] {
  const hostApi = normalizeHostApiVersion(options.hostApiVersion)
  const manifests = readStrictArray(
    rawManifests,
    'manifests',
    (item, itemPath) => readSingleManifest(item, itemPath, hostApi),
    undefined,
    'plan',
  )

  const indexById = new Map<string, number>()
  const exclusiveTriggerOwner = new Map<string, string>()

  manifests.forEach((manifest, i) => {
    const base = `manifests[${i}]`
    if (indexById.has(manifest.id)) {
      throw new SubpluginError('DUPLICATE_REGISTRATION', {
        subpluginId: manifest.id,
        phase: 'plan',
        path: `${base}.id`,
        message: '重复的子插件 ID',
      })
    }
    indexById.set(manifest.id, i)

    manifest.activationTriggers.forEach((trigger, j) => {
      if (!isExclusiveTrigger(trigger)) return
      if (exclusiveTriggerOwner.has(trigger)) {
        throw new SubpluginError('DUPLICATE_REGISTRATION', {
          subpluginId: manifest.id,
          phase: 'plan',
          path: `${base}.activationTriggers[${j}]`,
          message: '独占激活触发器已被其他子插件声明',
        })
      }
      exclusiveTriggerOwner.set(trigger, manifest.id)
    })
  })

  return checkGraphEdgesAndSort(manifests, indexById, {
    allowBuiltinDependOnDynamic: options.allowBuiltinDependOnDynamic === true,
    pathPrefix: i => `manifests[${i}]`,
  })
}

export function planActivationOrder(
  registry: ReadonlyMap<string, SubpluginManifest>,
  targetIds: readonly string[],
  options: { readonly allowBuiltinDependOnDynamic?: boolean } = {},
): readonly SubpluginManifest[] {
  const subset: SubpluginManifest[] = []
  const subsetIndex = new Map<string, number>()
  const queue: string[] = []

  for (const id of targetIds) {
    const manifest = registry.get(id)
    if (!manifest) {
      throw new SubpluginError('NOT_FOUND', {
        subpluginId: id,
        phase: 'plan',
        path: 'id',
        message: '目标子插件尚未注册',
      })
    }
    if (!subsetIndex.has(id)) {
      subsetIndex.set(id, subset.length)
      subset.push(manifest)
      queue.push(id)
    }
  }

  // Iterative BFS over transitive dependencies
  for (let head = 0; head < queue.length; head++) {
    const current = registry.get(queue[head])!
    for (const depId of Object.keys(current.dependencies)) {
      if (subsetIndex.has(depId)) continue
      const depManifest = registry.get(depId)
      if (!depManifest) {
        throw new SubpluginError('MISSING_DEPENDENCY', {
          subpluginId: current.id,
          phase: 'plan',
          path: `dependencies.${depId}`,
          message: '缺少声明的依赖子插件',
        })
      }
      subsetIndex.set(depId, subset.length)
      subset.push(depManifest)
      queue.push(depId)
    }
  }

  return checkGraphEdgesAndSort(subset, subsetIndex, {
    allowBuiltinDependOnDynamic: options.allowBuiltinDependOnDynamic === true,
    pathPrefix: i => subset[i].id,
  })
}
