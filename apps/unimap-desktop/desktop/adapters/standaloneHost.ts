import { WORKBENCH_BUSINESS_ENTRIES, WORKBENCH_HOST_DIFFERENCES, getBusinessEntry } from './catalog'
import { createWorkbenchHostServices } from './hostServices'
import {
  WORKBENCH_BUILTIN_CAPABILITIES,
  WORKBENCH_DYNAMIC_CAPABILITIES,
  WORKBENCH_FORBIDDEN_CAPABILITIES,
  WORKBENCH_SDK_API_VERSION,
  WorkbenchAdapterError,
  assertNoForbiddenHostInjection,
  isForbiddenHostName,
  readPlainRecord,
  readStrictArray,
  resolveConfinedWorkbenchResource,
  validateWorkbenchHostServices,
  validateWorkbenchResourceRoot,
} from './security'
import type {
  CapabilityPolicy,
  ContributionHandler,
  ContributionInfo,
  ContributionKind,
  DeactivateOptions,
  DisposableLike,
  FrontendHost,
  FrontendHostOptions,
  SubpluginApi,
  SubpluginBoundary,
  SubpluginCapability,
  SubpluginDescriptor,
  SubpluginLoadStats,
  SubpluginManifest,
  SubpluginModule,
  SubpluginState,
  WorkbenchAdapterRuntime,
  WorkbenchBusinessEntryDescriptor,
} from './types'

const SUBPLUGIN_ID_RE = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const SEMVER_RANGE_RE = /^(\^|~|>=)?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const SHA256_RE = /^[a-f0-9]{64}$/
const TRIGGER_TARGET_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/
const CONTRIBUTION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/

const DYNAMIC_CAP_SET = new Set<string>(WORKBENCH_DYNAMIC_CAPABILITIES)
const BUILTIN_CAP_SET = new Set<string>(WORKBENCH_BUILTIN_CAPABILITIES)
const FORBIDDEN_CAP_SET = new Set<string>(WORKBENCH_FORBIDDEN_CAPABILITIES)
const EXCLUSIVE_TRIGGER_PREFIXES = ['command:', 'view:', 'customEditor:'] as const
const VALID_TRIGGER_PREFIXES = ['command:', 'view:', 'customEditor:', 'language:', 'event:'] as const
const BUILTIN_ONLY_CONTRIBUTION_KINDS = new Set<ContributionKind>(['command', 'customEditor', 'language'])
const CONTRIBUTION_REQUIRED_CAPABILITY: Record<ContributionKind, SubpluginCapability | null> = {
  command: 'command.register',
  view: 'view.render',
  customEditor: 'customEditor.register',
  language: 'language.register',
  event: null,
}

const ALLOWED_MANIFEST_KEYS = [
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
] as const

const ALLOWED_HOST_OPTIONS = [
  'apiVersion',
  'resourceBaseDir',
  'dynamicResourceBaseDir',
  'hostServices',
  'capabilityPolicy',
  'allowDynamicProvide',
  'allowBuiltinDependOnDynamic',
] as const

type SemverTuple = readonly [number, number, number]

function parseSemver(raw: string): SemverTuple | null {
  const m = SEMVER_RE.exec(raw)
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

function compareSemver(a: SemverTuple, b: SemverTuple): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
  }
  return 0
}

function satisfiesSemver(actual: string, range: string): boolean {
  const cur = parseSemver(actual)
  const m = SEMVER_RANGE_RE.exec(range)
  if (!cur || !m) return false
  const op = m[1] ?? ''
  const target: SemverTuple = [Number(m[2]), Number(m[3]), Number(m[4])]
  if (op === '') return compareSemver(cur, target) === 0
  if (op === '~') return cur[0] === target[0] && cur[1] === target[1] && cur[2] >= target[2]
  if (op === '>=') return compareSemver(cur, target) >= 0
  if (compareSemver(cur, target) < 0) return false
  if (target[0] > 0) return cur[0] === target[0]
  if (target[1] > 0) return cur[0] === 0 && cur[1] === target[1]
  return cur[0] === 0 && cur[1] === 0 && cur[2] === target[2]
}

function normalizeApiVersion(apiVersion: number | string = WORKBENCH_SDK_API_VERSION): {
  readonly major: number
  readonly semver: string
} {
  if (typeof apiVersion === 'number') {
    if (!Number.isSafeInteger(apiVersion) || apiVersion < 1) {
      throw new WorkbenchAdapterError('INVALID_MANIFEST', {
        phase: 'host',
        path: 'apiVersion',
        message: '宿主 API 版本必须为正整数',
      })
    }
    return { major: apiVersion, semver: `${apiVersion}.0.0` }
  }
  const tuple = parseSemver(apiVersion)
  if (!tuple || tuple[0] < 1) {
    throw new WorkbenchAdapterError('INVALID_MANIFEST', {
      phase: 'host',
      path: 'apiVersion',
      message: '宿主 API 版本必须为有效三段语义化版本号',
    })
  }
  return { major: tuple[0], semver: apiVersion }
}

function isCompatibleApi(declared: number | string, hostApi: { major: number; semver: string }): boolean {
  if (typeof declared === 'number') return declared === hostApi.major
  const m = SEMVER_RANGE_RE.exec(declared)
  if (!m) return false
  if (Number(m[2]) !== hostApi.major) return false
  return satisfiesSemver(hostApi.semver, declared)
}

function isExclusiveTrigger(trigger: string): boolean {
  return EXCLUSIVE_TRIGGER_PREFIXES.some(p => trigger.startsWith(p))
}

function validateTrigger(raw: unknown, path: string, subpluginId?: string): SubpluginManifest['activationTriggers'][number] {
  if (typeof raw !== 'string') {
    throw new WorkbenchAdapterError('INVALID_MANIFEST', {
      subpluginId,
      phase: 'manifest',
      path,
      message: '激活触发器必须为字符串',
    })
  }
  if (raw === 'explicit') return raw
  const prefix = VALID_TRIGGER_PREFIXES.find(p => raw.startsWith(p))
  if (!prefix) {
    throw new WorkbenchAdapterError('INVALID_MANIFEST', {
      subpluginId,
      phase: 'manifest',
      path,
      message: '不支持的激活触发器前缀',
    })
  }
  const target = raw.slice(prefix.length)
  if (!TRIGGER_TARGET_RE.test(target)) {
    throw new WorkbenchAdapterError('INVALID_MANIFEST', {
      subpluginId,
      phase: 'manifest',
      path,
      message: '无效的激活触发器标识',
    })
  }
  return raw as SubpluginManifest['activationTriggers'][number]
}

export function validateWorkbenchManifest(
  raw: unknown,
  hostApiVersion: number | string = WORKBENCH_SDK_API_VERSION,
): SubpluginManifest {
  const hostApi = normalizeApiVersion(hostApiVersion)
  const data = readPlainRecord(raw, '', ALLOWED_MANIFEST_KEYS)
  if (data.schemaVersion !== 1) {
    throw new WorkbenchAdapterError('INVALID_MANIFEST', {
      phase: 'manifest',
      path: 'schemaVersion',
      message: '不支持的子插件清单协议版本',
    })
  }
  if (typeof data.id !== 'string' || data.id.length > 100 || !SUBPLUGIN_ID_RE.test(data.id)) {
    throw new WorkbenchAdapterError('INVALID_MANIFEST', {
      phase: 'manifest',
      path: 'id',
      message: '子插件 ID 必须为小写点分稳定标识符',
    })
  }
  const id = data.id
  if (typeof data.version !== 'string' || !parseSemver(data.version)) {
    throw new WorkbenchAdapterError('INVALID_MANIFEST', {
      subpluginId: id,
      phase: 'manifest',
      path: 'version',
      message: '子插件版本必须为有效三段语义化版本号',
    })
  }
  if (
    (typeof data.apiVersion !== 'number' && typeof data.apiVersion !== 'string') ||
    !isCompatibleApi(data.apiVersion, hostApi)
  ) {
    throw new WorkbenchAdapterError('INCOMPATIBLE_API', {
      subpluginId: id,
      phase: 'manifest',
      path: 'apiVersion',
      message: '子插件声明的 SDK API 版本与独立工作台不兼容',
    })
  }
  if (data.boundary !== 'builtin' && data.boundary !== 'dynamic') {
    throw new WorkbenchAdapterError('INVALID_MANIFEST', {
      subpluginId: id,
      phase: 'manifest',
      path: 'boundary',
      message: 'boundary 必须为 builtin 或 dynamic',
    })
  }
  const boundary: SubpluginBoundary = data.boundary
  const rawDeps = readPlainRecord(data.dependencies, 'dependencies', undefined, id)
  const deps: Record<string, string> = Object.create(null)
  for (const [depId, range] of Object.entries(rawDeps)) {
    if (!SUBPLUGIN_ID_RE.test(depId) || typeof range !== 'string' || !SEMVER_RANGE_RE.test(range)) {
      throw new WorkbenchAdapterError('INVALID_MANIFEST', {
        subpluginId: id,
        phase: 'manifest',
        path: `dependencies.${depId}`,
        message: '无效的依赖声明',
      })
    }
    if (depId === id) {
      throw new WorkbenchAdapterError('DEPENDENCY_CYCLE', {
        subpluginId: id,
        phase: 'manifest',
        path: `dependencies.${depId}`,
        message: '禁止声明对自身的循环依赖',
      })
    }
    deps[depId] = range
  }

  const validateCap = (item: unknown, itemPath: string): SubpluginCapability => {
    if (typeof item !== 'string' || !item) {
      throw new WorkbenchAdapterError('INVALID_MANIFEST', {
        subpluginId: id,
        phase: 'manifest',
        path: itemPath,
        message: '能力标识必须为非空字符串',
      })
    }
    if (FORBIDDEN_CAP_SET.has(item)) {
      throw new WorkbenchAdapterError('BOUNDARY_VIOLATION', {
        subpluginId: id,
        phase: 'manifest',
        path: itemPath,
        message: '禁止申请管理、VS Code 特权或后端内核能力',
      })
    }
    if (boundary === 'dynamic' && !DYNAMIC_CAP_SET.has(item)) {
      throw new WorkbenchAdapterError(BUILTIN_CAP_SET.has(item) ? 'BOUNDARY_VIOLATION' : 'INVALID_MANIFEST', {
        subpluginId: id,
        phase: 'manifest',
        path: itemPath,
        message: 'dynamic 子插件禁止申请 builtin 特权能力或未知能力',
      })
    }
    if (!BUILTIN_CAP_SET.has(item)) {
      throw new WorkbenchAdapterError('INVALID_MANIFEST', {
        subpluginId: id,
        phase: 'manifest',
        path: itemPath,
        message: '未知能力标识',
      })
    }
    return item as SubpluginCapability
  }

  const seenCaps = new Set<string>()
  const capabilities = readStrictArray(
    data.capabilities,
    'capabilities',
    (item, p) => {
      const cap = validateCap(item, p)
      if (seenCaps.has(cap)) {
        throw new WorkbenchAdapterError('INVALID_MANIFEST', {
          subpluginId: id,
          phase: 'manifest',
          path: p,
          message: '重复声明能力',
        })
      }
      seenCaps.add(cap)
      return cap
    },
    id,
  )

  const seenOptional = new Set<string>()
  const optionalCapabilities =
    'optionalCapabilities' in data
      ? readStrictArray(
          data.optionalCapabilities,
          'optionalCapabilities',
          (item, p) => {
            const cap = validateCap(item, p)
            if (seenOptional.has(cap) || seenCaps.has(cap)) {
              throw new WorkbenchAdapterError('INVALID_MANIFEST', {
                subpluginId: id,
                phase: 'manifest',
                path: p,
                message: '可选能力与已声明能力重复',
              })
            }
            seenOptional.add(cap)
            return cap
          },
          id,
        )
      : []

  const resourceRoot = validateWorkbenchResourceRoot(data.resourceRoot, 'resourceRoot', id)
  const seenTriggers = new Set<string>()
  const activationTriggers = readStrictArray(
    data.activationTriggers,
    'activationTriggers',
    (item, p) => {
      const trig = validateTrigger(item, p, id)
      if (boundary === 'dynamic' && (trig.startsWith('command:') || trig.startsWith('customEditor:') || trig.startsWith('language:'))) {
        throw new WorkbenchAdapterError('BOUNDARY_VIOLATION', {
          subpluginId: id,
          phase: 'manifest',
          path: p,
          message: 'dynamic 子插件禁止声明全局命令、自定义编辑器或语言激活触发器',
        })
      }
      if (seenTriggers.has(trig)) {
        throw new WorkbenchAdapterError('INVALID_MANIFEST', {
          subpluginId: id,
          phase: 'manifest',
          path: p,
          message: '激活触发器重复',
        })
      }
      seenTriggers.add(trig)
      return trig
    },
    id,
  )
  if (activationTriggers.length === 0) {
    throw new WorkbenchAdapterError('INVALID_MANIFEST', {
      subpluginId: id,
      phase: 'manifest',
      path: 'activationTriggers',
      message: '必须声明至少一个懒加载激活触发器',
    })
  }

  let sha256: string | undefined
  if ('sha256' in data) {
    if (typeof data.sha256 !== 'string' || !SHA256_RE.test(data.sha256)) {
      throw new WorkbenchAdapterError('INVALID_MANIFEST', {
        subpluginId: id,
        phase: 'manifest',
        path: 'sha256',
        message: 'sha256 必须为 64 位小写十六进制摘要',
      })
    }
    sha256 = data.sha256
  } else if (boundary === 'dynamic') {
    throw new WorkbenchAdapterError('BOUNDARY_VIOLATION', {
      subpluginId: id,
      phase: 'manifest',
      path: 'sha256',
      message: 'dynamic 子插件必须提供 sha256 摘要',
    })
  }

  return Object.freeze({
    schemaVersion: 1,
    id,
    version: data.version,
    apiVersion: data.apiVersion as number | string,
    boundary,
    dependencies: Object.freeze({ ...deps }),
    capabilities: Object.freeze(capabilities),
    optionalCapabilities: Object.freeze(optionalCapabilities),
    resourceRoot,
    activationTriggers: Object.freeze(activationTriggers),
    ...(sha256 !== undefined ? { sha256 } : {}),
  })
}

function planActivationSubset(
  registry: ReadonlyMap<string, SubpluginManifest>,
  targetIds: readonly string[],
  allowBuiltinDependOnDynamic: boolean,
): readonly SubpluginManifest[] {
  const subset: SubpluginManifest[] = []
  const subsetIndex = new Map<string, number>()
  const queue: string[] = []
  for (const id of targetIds) {
    const m = registry.get(id)
    if (!m) {
      throw new WorkbenchAdapterError('NOT_FOUND', {
        subpluginId: id,
        phase: 'plan',
        path: 'id',
        message: '目标子插件尚未注册',
      })
    }
    if (!subsetIndex.has(id)) {
      subsetIndex.set(id, subset.length)
      subset.push(m)
      queue.push(id)
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const cur = registry.get(queue[i])!
    for (const depId of Object.keys(cur.dependencies)) {
      if (subsetIndex.has(depId)) continue
      const dep = registry.get(depId)
      if (!dep) {
        throw new WorkbenchAdapterError('MISSING_DEPENDENCY', {
          subpluginId: cur.id,
          phase: 'plan',
          path: `dependencies.${depId}`,
          message: '缺少声明的依赖子插件',
        })
      }
      subsetIndex.set(depId, subset.length)
      subset.push(dep)
      queue.push(depId)
    }
  }

  const edges = subset.map(m =>
    Object.entries(m.dependencies).map(([depId, range]) => {
      const depIdx = subsetIndex.get(depId)!
      const depM = subset[depIdx]
      if (!satisfiesSemver(depM.version, range)) {
        throw new WorkbenchAdapterError('INCOMPATIBLE_VERSION', {
          subpluginId: m.id,
          phase: 'plan',
          path: `dependencies.${depId}`,
          message: '依赖子插件版本不满足语义化约束',
        })
      }
      if (m.boundary === 'builtin' && depM.boundary === 'dynamic' && !allowBuiltinDependOnDynamic) {
        throw new WorkbenchAdapterError('BOUNDARY_VIOLATION', {
          subpluginId: m.id,
          phase: 'plan',
          path: `dependencies.${depId}`,
          message: 'builtin 子插件禁止依赖 dynamic 子插件',
        })
      }
      return { index: depIdx, ownerId: m.id, path: `${m.id}.dependencies.${depId}` }
    }),
  )

  const sorted: SubpluginManifest[] = []
  const visiting = new Set<number>()
  const done = new Set<number>()
  for (let start = 0; start < subset.length; start++) {
    if (done.has(start)) continue
    const stack = [{ index: start, cursor: 0 }]
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]
      visiting.add(frame.index)
      const edge = edges[frame.index][frame.cursor++]
      if (!edge) {
        visiting.delete(frame.index)
        done.add(frame.index)
        sorted.push(subset[frame.index])
        stack.pop()
      } else if (visiting.has(edge.index)) {
        throw new WorkbenchAdapterError('DEPENDENCY_CYCLE', {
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
  return Object.freeze(sorted)
}

interface HostEntry {
  readonly manifest: SubpluginManifest
  readonly load: () => Promise<SubpluginModule>
  state: SubpluginState
  loadCount: number
  setupCount: number
  disposeCount: number
  loadedModule?: SubpluginModule
  inflightActivation?: Promise<void>
  providedService?: { readonly value: unknown; readonly boundary: SubpluginBoundary }
  cleanups?: Array<() => unknown>
  controller?: AbortController
  grantedOptionalCapabilities: readonly SubpluginCapability[]
  degradedOptionalCapabilities: readonly SubpluginCapability[]
  lastError?: WorkbenchAdapterError
}

export function createStandaloneWorkbenchHost(rawOptions: FrontendHostOptions = {}): FrontendHost {
  const options = readPlainRecord(rawOptions, 'options', ALLOWED_HOST_OPTIONS, undefined, 'host')
  const hostApi = normalizeApiVersion(options.apiVersion as number | string | undefined)
  const resourceBaseDir = typeof options.resourceBaseDir === 'string' && options.resourceBaseDir
    ? options.resourceBaseDir.replace(/\/+$/, '')
    : 'workbench-resources'
  const hostServices = validateWorkbenchHostServices(options.hostServices)
  const capabilityPolicy = options.capabilityPolicy as CapabilityPolicy | undefined
  const allowDynamicProvide = options.allowDynamicProvide === true
  const allowBuiltinDependOnDynamic = options.allowBuiltinDependOnDynamic === true

  const entries = new Map<string, HostEntry>()
  const exclusiveTriggers = new Map<string, string>()
  const contributions = new Map<string, {
    readonly kind: ContributionKind
    readonly id: string
    readonly subpluginId: string
    readonly handler: ContributionHandler
    readonly isOwnerActive: () => boolean
  }>()
  const activeOrder: string[] = []
  let disposed = false

  function ensureOpen(phase: 'register' | 'activate' | 'deactivate' | 'plan') {
    if (disposed) {
      throw new WorkbenchAdapterError('CONFLICT', { phase, path: 'host', message: '独立工作台宿主已销毁' })
    }
  }

  function evaluateCapabilities(manifest: SubpluginManifest) {
    const boundaryAllowed = manifest.boundary === 'dynamic' ? DYNAMIC_CAP_SET : BUILTIN_CAP_SET
    let policyAllowed: Set<string>
    if (capabilityPolicy === undefined) {
      policyAllowed = new Set(boundaryAllowed)
    } else {
      const rawList = typeof capabilityPolicy === 'function' ? capabilityPolicy(manifest) : capabilityPolicy
      policyAllowed = new Set(rawList.filter(c => boundaryAllowed.has(c) && !FORBIDDEN_CAP_SET.has(c)))
    }
    for (const req of manifest.capabilities) {
      if (!policyAllowed.has(req)) {
        throw new WorkbenchAdapterError('BOUNDARY_VIOLATION', {
          subpluginId: manifest.id,
          phase: 'activate',
          path: 'capabilities',
          message: '独立工作台策略未批准子插件必需能力',
        })
      }
    }
    const granted = new Set<SubpluginCapability>(manifest.capabilities)
    const grantedOptional: SubpluginCapability[] = []
    const degradedOptional: SubpluginCapability[] = []
    for (const opt of manifest.optionalCapabilities) {
      if (policyAllowed.has(opt)) {
        granted.add(opt)
        grantedOptional.push(opt)
      } else {
        degradedOptional.push(opt)
      }
    }
    return {
      granted,
      grantedOptional: Object.freeze(grantedOptional),
      degradedOptional: Object.freeze(degradedOptional),
    }
  }

  async function runCleanups(cleanups: Array<() => unknown>): Promise<unknown[]> {
    const errs: unknown[] = []
    const stack = cleanups.splice(0).reverse()
    for (const fn of stack) {
      try {
        await fn()
      } catch (err) {
        errs.push(err)
      }
    }
    return errs
  }

  async function activateSingle(entry: HostEntry): Promise<void> {
    if (entry.state === 'active') return
    if (entry.inflightActivation) return entry.inflightActivation
    if (entry.state === 'deactivating') {
      throw new WorkbenchAdapterError('CONFLICT', {
        subpluginId: entry.manifest.id,
        phase: 'activate',
        path: 'state',
        message: '子插件正在停用，暂不能重新激活',
      })
    }

    const task = (async () => {
      const id = entry.manifest.id
      entry.state = 'activating'
      entry.lastError = undefined
      const cleanups: Array<() => unknown> = []
      const controller = new AbortController()
      let configuring = true
      let live = true
      let provided = false
      let serviceValue: unknown

      const ensureLive = (path: string) => {
        if (!live || controller.signal.aborted) {
          throw new WorkbenchAdapterError('FORBIDDEN', {
            subpluginId: id,
            phase: 'runtime',
            path,
            message: '子插件上下文已失效，禁止继续访问宿主或依赖接口',
          })
        }
      }
      const ensureConfiguring = (path: string) => {
        if (!configuring || !live || controller.signal.aborted) {
          throw new WorkbenchAdapterError('FORBIDDEN', {
            subpluginId: id,
            phase: 'runtime',
            path,
            message: '仅允许在 setup 阶段注册资源与贡献点',
          })
        }
      }

      try {
        const caps = evaluateCapabilities(entry.manifest)
        const resolvedRoot = `${resourceBaseDir}/${entry.manifest.resourceRoot}`
        let mod = entry.loadedModule
        if (!mod) {
          entry.loadCount++
          const loaded = await entry.load()
          if (!loaded || typeof loaded !== 'object' || typeof loaded.setup !== 'function') {
            throw new WorkbenchAdapterError('ACTIVATION_FAILED', {
              subpluginId: id,
              phase: 'load',
              path: 'setup',
              message: '子插件模块缺少有效的 setup 入口函数',
            })
          }
          assertNoForbiddenHostInjection(loaded, `module.${id}`)
          entry.loadedModule = loaded
          mod = loaded
        }

        entry.setupCount++
        const declaredDeps = new Set(Object.keys(entry.manifest.dependencies))
        const isOwnerActive = () => entry.state === 'active' && entry.controller === controller

        const api: SubpluginApi = Object.freeze({
          id,
          boundary: entry.manifest.boundary,
          apiVersion: hostApi.major,
          resourceRoot: resolvedRoot,
          signal: controller.signal,
          grantedOptionalCapabilities: caps.grantedOptional,
          resolveResource: (relPath: string) => {
            ensureLive('resolveResource')
            return resolveConfinedWorkbenchResource(resolvedRoot, relPath, id)
          },
          registerDisposable: (disposable: DisposableLike) => {
            ensureConfiguring('registerDisposable')
            if (typeof disposable === 'function') {
              cleanups.push(disposable)
              return
            }
            if (disposable && typeof disposable === 'object' && typeof disposable.dispose === 'function') {
              cleanups.push(() => disposable.dispose())
              return
            }
            throw new WorkbenchAdapterError('FORBIDDEN', {
              subpluginId: id,
              phase: 'activate',
              path: 'registerDisposable',
              message: '无效的可释放对象',
            })
          },
          onDispose: (cleanup: () => void | Promise<void>) => {
            ensureConfiguring('onDispose')
            if (typeof cleanup !== 'function') {
              throw new WorkbenchAdapterError('FORBIDDEN', {
                subpluginId: id,
                phase: 'activate',
                path: 'onDispose',
                message: 'onDispose 必须传入函数',
              })
            }
            cleanups.push(cleanup)
          },
          registerContribution: (kind: ContributionKind, contribId: string, handler: ContributionHandler) => {
            ensureConfiguring('registerContribution')
            if (!CONTRIBUTION_ID_RE.test(contribId) || typeof handler !== 'function') {
              throw new WorkbenchAdapterError('FORBIDDEN', {
                subpluginId: id,
                phase: 'activate',
                path: 'registerContribution',
                message: '无效的贡献点声明',
              })
            }
            if (entry.manifest.boundary === 'dynamic' && BUILTIN_ONLY_CONTRIBUTION_KINDS.has(kind)) {
              throw new WorkbenchAdapterError('BOUNDARY_VIOLATION', {
                subpluginId: id,
                phase: 'activate',
                path: `registerContribution.${kind}`,
                message: 'dynamic 子插件禁止注册 builtin 专属贡献点',
              })
            }
            const reqCap = CONTRIBUTION_REQUIRED_CAPABILITY[kind]
            if (reqCap && !caps.granted.has(reqCap)) {
              throw new WorkbenchAdapterError('FORBIDDEN', {
                subpluginId: id,
                phase: 'activate',
                path: `registerContribution.${kind}`,
                message: '子插件未获准注册此类贡献点所需能力',
              })
            }
            const key = `${kind}:${contribId}`
            if (contributions.has(key)) {
              throw new WorkbenchAdapterError('DUPLICATE_REGISTRATION', {
                subpluginId: id,
                phase: 'activate',
                path: `contributions.${key}`,
                message: '贡献点已被其他活跃子插件注册',
              })
            }
            const record = { kind, id: contribId, subpluginId: id, handler, isOwnerActive }
            contributions.set(key, record)
            cleanups.push(() => {
              if (contributions.get(key) === record) contributions.delete(key)
            })
          },
          provide: <T>(val: T) => {
            ensureConfiguring('provide')
            if (provided || val === undefined) {
              throw new WorkbenchAdapterError('FORBIDDEN', {
                subpluginId: id,
                phase: 'activate',
                path: 'provide',
                message: '每个子插件在 setup 中至多发布一次非空服务',
              })
            }
            assertNoForbiddenHostInjection(val, 'provide')
            if (entry.manifest.boundary === 'dynamic' && !allowDynamicProvide) {
              throw new WorkbenchAdapterError('BOUNDARY_VIOLATION', {
                subpluginId: id,
                phase: 'activate',
                path: 'provide',
                message: 'dynamic 子插件默认禁止向宿主发布共享服务',
              })
            }
            if (entry.manifest.boundary === 'builtin' && !caps.granted.has('service.export')) {
              throw new WorkbenchAdapterError('FORBIDDEN', {
                subpluginId: id,
                phase: 'activate',
                path: 'provide',
                message: '发布服务需要声明并获批 service.export 能力',
              })
            }
            serviceValue = val
            provided = true
          },
          service: <T = unknown>(depId: string): T => {
            ensureLive('service')
            if (typeof depId !== 'string' || !declaredDeps.has(depId)) {
              throw new WorkbenchAdapterError('FORBIDDEN', {
                subpluginId: id,
                phase: 'runtime',
                path: 'dependencies',
                message: '禁止访问未在 manifest.dependencies 中声明的兄弟子插件服务',
              })
            }
            const depEntry = entries.get(depId)
            if (!depEntry || depEntry.state !== 'active' || !depEntry.providedService) {
              throw new WorkbenchAdapterError('NOT_FOUND', {
                subpluginId: id,
                phase: 'runtime',
                path: `dependencies.${depId}`,
                message: '依赖子插件当前未处于活跃状态或未发布服务',
              })
            }
            return depEntry.providedService.value as T
          },
          hostService: <T = unknown>(name: string): T => {
            ensureLive('hostService')
            if (typeof name !== 'string' || isForbiddenHostName(name)) {
              throw new WorkbenchAdapterError('FORBIDDEN', {
                subpluginId: id,
                phase: 'runtime',
                path: 'hostService',
                message: '禁止访问受保护或非法的宿主服务名称',
              })
            }
            const reg = hostServices.get(name)
            if (!reg) {
              throw new WorkbenchAdapterError('NOT_FOUND', {
                subpluginId: id,
                phase: 'runtime',
                path: `hostService.${name}`,
                message: '未注册指定的宿主服务',
              })
            }
            if (!reg.allowedBoundaries.has(entry.manifest.boundary) || !caps.granted.has(reg.requiredCapability)) {
              throw new WorkbenchAdapterError('FORBIDDEN', {
                subpluginId: id,
                phase: 'runtime',
                path: `hostService.${name}`,
                message: '子插件未获授权访问此宿主服务',
              })
            }
            return reg.service as T
          },
        })

        await mod.setup(api)
        configuring = false
        entry.controller = controller
        entry.cleanups = cleanups
        entry.providedService = { value: serviceValue, boundary: entry.manifest.boundary }
        entry.grantedOptionalCapabilities = caps.grantedOptional
        entry.degradedOptionalCapabilities = caps.degradedOptional
        entry.state = 'active'
        if (!activeOrder.includes(id)) activeOrder.push(id)
      } catch (err) {
        configuring = false
        live = false
        controller.abort(err)
        await runCleanups(cleanups)
        entry.controller = undefined
        entry.cleanups = undefined
        entry.providedService = undefined
        entry.state = 'failed'
        const wrapped =
          err instanceof WorkbenchAdapterError
            ? err
            : new WorkbenchAdapterError('ACTIVATION_FAILED', {
                subpluginId: id,
                phase: 'activate',
                path: 'setup',
                message: err instanceof Error && err.message ? `子插件激活失败: ${err.message}` : '子插件激活失败',
                cause: err,
              })
        entry.lastError = wrapped
        throw wrapped
      } finally {
        entry.inflightActivation = undefined
      }
    })()

    entry.inflightActivation = task
    return task
  }

  function manifestMap(): Map<string, SubpluginManifest> {
    const map = new Map<string, SubpluginManifest>()
    for (const [id, entry] of entries) map.set(id, entry.manifest)
    return map
  }

  async function activate(id: string): Promise<void> {
    ensureOpen('activate')
    const planned = planActivationSubset(manifestMap(), [id], allowBuiltinDependOnDynamic)
    for (const manifest of planned) {
      const entry = entries.get(manifest.id)!
      if (entry.state !== 'active') evaluateCapabilities(manifest)
    }
    for (const manifest of planned) {
      await activateSingle(entries.get(manifest.id)!)
    }
  }

  async function deactivateEntry(entry: HostEntry): Promise<unknown[]> {
    const id = entry.manifest.id
    entry.state = 'deactivating'
    const controller = entry.controller
    const cleanups = entry.cleanups ?? []
    entry.controller = undefined
    entry.cleanups = undefined
    entry.providedService = undefined
    const idx = activeOrder.indexOf(id)
    if (idx >= 0) activeOrder.splice(idx, 1)
    controller?.abort(new Error('deactivated'))
    const errs = await runCleanups(cleanups)
    entry.disposeCount++
    entry.state = 'deactivated'
    return errs
  }

  return Object.freeze({
    apiVersion: hostApi.major,
    resourceBaseDir,
    register(descriptor: SubpluginDescriptor): SubpluginManifest {
      ensureOpen('register')
      const desc = readPlainRecord(descriptor, 'descriptor', ['manifest', 'load'], undefined, 'register')
      if (typeof desc.load !== 'function') {
        throw new WorkbenchAdapterError('INVALID_MANIFEST', {
          phase: 'register',
          path: 'descriptor.load',
          message: '子插件描述对象缺少有效的 load 函数',
        })
      }
      const manifest = validateWorkbenchManifest(desc.manifest, hostApi.semver)
      if (entries.has(manifest.id)) {
        throw new WorkbenchAdapterError('DUPLICATE_REGISTRATION', {
          subpluginId: manifest.id,
          phase: 'register',
          path: 'id',
          message: '子插件 ID 已注册',
        })
      }
      for (let i = 0; i < manifest.activationTriggers.length; i++) {
        const trigger = manifest.activationTriggers[i]
        if (isExclusiveTrigger(trigger) && exclusiveTriggers.has(trigger)) {
          throw new WorkbenchAdapterError('DUPLICATE_REGISTRATION', {
            subpluginId: manifest.id,
            phase: 'register',
            path: `activationTriggers[${i}]`,
            message: '独占激活触发器已被其他已注册子插件占用',
          })
        }
      }
      entries.set(manifest.id, {
        manifest,
        load: desc.load as () => Promise<SubpluginModule>,
        state: 'registered',
        loadCount: 0,
        setupCount: 0,
        disposeCount: 0,
        grantedOptionalCapabilities: Object.freeze([]),
        degradedOptionalCapabilities: Object.freeze([]),
      })
      for (const trigger of manifest.activationTriggers) {
        if (isExclusiveTrigger(trigger)) exclusiveTriggers.set(trigger, manifest.id)
      }
      return manifest
    },
    plan(targetIds?: readonly string[]): readonly SubpluginManifest[] {
      ensureOpen('plan')
      const map = manifestMap()
      return planActivationSubset(map, targetIds ?? [...map.keys()], allowBuiltinDependOnDynamic)
    },
    activate,
    async trigger(trigger: string): Promise<readonly string[]> {
      ensureOpen('activate')
      const validated = validateTrigger(trigger, 'trigger')
      const targets: string[] = []
      for (const entry of entries.values()) {
        if (entry.manifest.activationTriggers.includes(validated)) targets.push(entry.manifest.id)
      }
      if (targets.length === 0) return Object.freeze([])
      await Promise.all(targets.map(id => activate(id)))
      return Object.freeze(targets)
    },
    async deactivate(id: string, deactivateOptions: DeactivateOptions = {}): Promise<readonly string[]> {
      ensureOpen('deactivate')
      const entry = entries.get(id)
      if (!entry) {
        throw new WorkbenchAdapterError('NOT_FOUND', {
          subpluginId: id,
          phase: 'deactivate',
          path: 'id',
          message: '未找到已注册的子插件',
        })
      }
      if (entry.state !== 'active') return Object.freeze([])
      const affected = new Set<string>([id])
      let changed = true
      while (changed) {
        changed = false
        for (const candidate of entries.values()) {
          if (affected.has(candidate.manifest.id) || candidate.state !== 'active') continue
          if (Object.keys(candidate.manifest.dependencies).some(dep => affected.has(dep))) {
            affected.add(candidate.manifest.id)
            changed = true
          }
        }
      }
      if (affected.size > 1 && !deactivateOptions.cascade) {
        throw new WorkbenchAdapterError('CONFLICT', {
          subpluginId: id,
          phase: 'deactivate',
          path: 'dependencies',
          message: '仍有活跃子插件依赖此模块，请先停用依赖方或开启 cascade',
        })
      }
      const order = [...activeOrder].reverse().filter(item => affected.has(item))
      const allErrors: unknown[] = []
      const deactivated: string[] = []
      for (const itemId of order) {
        const target = entries.get(itemId)!
        if (target.state !== 'active') continue
        allErrors.push(...(await deactivateEntry(target)))
        deactivated.push(itemId)
      }
      if (allErrors.length > 0) {
        throw new WorkbenchAdapterError('DISPOSE_FAILED', {
          subpluginId: id,
          phase: 'dispose',
          path: 'dispose',
          message: '子插件清理过程中发生错误',
          cause: allErrors[0],
        })
      }
      return Object.freeze(deactivated)
    },
    isActive: (id: string) => entries.get(id)?.state === 'active',
    getState: (id: string) => {
      const entry = entries.get(id)
      if (!entry) {
        throw new WorkbenchAdapterError('NOT_FOUND', {
          subpluginId: id,
          phase: 'runtime',
          path: 'id',
          message: '未找到已注册的子插件',
        })
      }
      return entry.state
    },
    listRegistered: () => Object.freeze([...entries.values()].map(e => e.manifest)),
    listActive: () =>
      Object.freeze(
        activeOrder
          .map(id => entries.get(id))
          .filter((e): e is HostEntry => e !== undefined && e.state === 'active')
          .map(e => e.manifest),
      ),
    getLoadStats: (id: string): SubpluginLoadStats => {
      const entry = entries.get(id)
      if (!entry) {
        throw new WorkbenchAdapterError('NOT_FOUND', {
          subpluginId: id,
          phase: 'runtime',
          path: 'id',
          message: '未找到已注册的子插件',
        })
      }
      return Object.freeze({
        id: entry.manifest.id,
        state: entry.state,
        loadCount: entry.loadCount,
        setupCount: entry.setupCount,
        disposeCount: entry.disposeCount,
        grantedOptionalCapabilities: entry.grantedOptionalCapabilities,
        degradedOptionalCapabilities: entry.degradedOptionalCapabilities,
        ...(entry.lastError ? { lastError: entry.lastError as unknown as SubpluginLoadStats['lastError'] } : {}),
      })
    },
    listContributions: (kind?: ContributionKind): readonly ContributionInfo[] => {
      const out: ContributionInfo[] = []
      for (const item of contributions.values()) {
        if (kind && item.kind !== kind) continue
        if (!item.isOwnerActive()) continue
        out.push(Object.freeze({ kind: item.kind, id: item.id, subpluginId: item.subpluginId }))
      }
      return Object.freeze(out)
    },
    async invokeContribution<T = unknown>(kind: ContributionKind, contribId: string, ...args: unknown[]): Promise<T> {
      const key = `${kind}:${contribId}`
      const item = contributions.get(key)
      if (!item || !item.isOwnerActive()) {
        throw new WorkbenchAdapterError('NOT_FOUND', {
          phase: 'runtime',
          path: `contributions.${key}`,
          message: '未找到对应的活跃贡献点处理器',
        })
      }
      return (await item.handler(...args)) as T
    },
    async dispose(): Promise<void> {
      if (disposed) return
      disposed = true
      const errors: unknown[] = []
      for (const id of [...activeOrder].reverse()) {
        const entry = entries.get(id)
        if (entry && entry.state === 'active') {
          errors.push(...(await deactivateEntry(entry)))
        }
      }
      contributions.clear()
      entries.clear()
      if (errors.length > 0) {
        throw new WorkbenchAdapterError('DISPOSE_FAILED', {
          phase: 'dispose',
          path: 'host.dispose',
          message: '宿主销毁清理失败',
          cause: errors[0],
        })
      }
    },
  })
}

export function defaultBusinessEntryLoader(entry: WorkbenchBusinessEntryDescriptor): () => Promise<SubpluginModule> {
  return async () => ({
    setup(api: SubpluginApi) {
      const windowSvc = api.hostService<{
        notify(level: 'info' | 'warning' | 'error', message: string): void
        openPanel(panelId: string): void
        openDocumentTab(kind: 'mindmap' | 'table' | 'literature', docId: string, title: string): unknown
      }>('union.workbench.window')

      api.registerContribution('command', `${entry.moduleId}.open`, () => {
        if (entry.documentKind) {
          return windowSvc.openDocumentTab(entry.documentKind, `adapter:${entry.moduleId}`, entry.displayName)
        }
        if (entry.registryPanelId) {
          windowSvc.openPanel(entry.registryPanelId)
          return { surface: 'panel', panelId: entry.registryPanelId }
        }
        return { surface: entry.workbenchSurface, fallback: entry.fallbackPath }
      })

      api.registerContribution('view', `${entry.moduleId}.main`, () => ({
        moduleId: entry.moduleId,
        extensionId: entry.extensionId,
        workbenchSurface: entry.workbenchSurface,
        grantedOptionalCapabilities: api.grantedOptionalCapabilities,
        hostDifferences: entry.hostDifferences.map(d => d.id),
        fallbackPath: entry.fallbackPath,
      }))

      if (entry.manifest.capabilities.includes('service.export')) {
        api.provide(
          Object.freeze({
            moduleId: entry.moduleId,
            extensionId: entry.extensionId,
            workbenchSurface: entry.workbenchSurface,
          }),
        )
      }
    },
  })
}

export function createWorkbenchAdapterRuntime(options: {
  readonly host?: FrontendHost
  readonly capabilityPolicy?: CapabilityPolicy
  readonly resourceBaseDir?: string
  readonly initialDisabledModules?: readonly string[]
} = {}): WorkbenchAdapterRuntime {
  const services = createWorkbenchHostServices()
  const disabledModules = new Set<string>(options.initialDisabledModules ?? [])
  const basePolicy = options.capabilityPolicy
  const host =
    options.host ??
    createStandaloneWorkbenchHost({
      apiVersion: WORKBENCH_SDK_API_VERSION,
      resourceBaseDir: options.resourceBaseDir ?? 'workbench-resources',
      hostServices: services.toSubpluginHostServices(),
      capabilityPolicy: manifest => {
        const entry = getBusinessEntry(manifest.id)
        if (entry && disabledModules.has(entry.moduleId)) {
          return []
        }
        if (typeof basePolicy === 'function') return basePolicy(manifest)
        if (Array.isArray(basePolicy)) return basePolicy
        return [...manifest.capabilities, ...manifest.optionalCapabilities]
      },
    })

  function resolveExtensionId(idOrModuleId: string): string {
    const entry = getBusinessEntry(idOrModuleId)
    return entry ? entry.extensionId : idOrModuleId
  }

  return Object.freeze({
    host,
    entries: WORKBENCH_BUSINESS_ENTRIES,
    hostDifferences: WORKBENCH_HOST_DIFFERENCES,
    disabledModules,
    registerAllEntries(loaderFactory = defaultBusinessEntryLoader) {
      return WORKBENCH_BUSINESS_ENTRIES.map(entry =>
        host.register({
          manifest: entry.manifest,
          load: loaderFactory(entry),
        }),
      )
    },
    async activateModule(idOrModuleId: string) {
      const entry = getBusinessEntry(idOrModuleId)
      if (entry && disabledModules.has(entry.moduleId)) {
        throw new WorkbenchAdapterError('FORBIDDEN', {
          subpluginId: entry.extensionId,
          phase: 'activate',
          path: 'disabledModules',
          message: '模块已在工作台配置中禁用，请重新启用后再激活',
        })
      }
      await host.activate(resolveExtensionId(idOrModuleId))
    },
    trigger: (trigger: string) => host.trigger(trigger),
    async disableModule(idOrModuleId: string, deactivateOptions?: DeactivateOptions) {
      const entry = getBusinessEntry(idOrModuleId)
      const extId = resolveExtensionId(idOrModuleId)
      if (entry) disabledModules.add(entry.moduleId)
      if (!host.listRegistered().some(m => m.id === extId)) return Object.freeze([])
      return host.deactivate(extId, deactivateOptions)
    },
    async enableModule(idOrModuleId: string) {
      const entry = getBusinessEntry(idOrModuleId)
      const extId = resolveExtensionId(idOrModuleId)
      if (entry) disabledModules.delete(entry.moduleId)
      await host.activate(extId)
    },
    async remountModule(idOrModuleId: string) {
      const extId = resolveExtensionId(idOrModuleId)
      await host.deactivate(extId, { cascade: true })
      await host.activate(extId)
    },
    getModuleEntry: (idOrModuleId: string) => getBusinessEntry(idOrModuleId),
    getModuleStats: (idOrModuleId: string) => host.getLoadStats(resolveExtensionId(idOrModuleId)),
    async dispose() {
      await host.dispose()
      services.dispose()
    },
  })
}
