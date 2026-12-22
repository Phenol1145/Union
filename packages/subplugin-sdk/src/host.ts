import { createHash } from 'node:crypto'
import { isAbsolute, relative, resolve } from 'node:path'
import { Context } from 'cordis'
import { SubpluginBinding, ContributionRegistry } from './binding.js'
import { SubpluginError, wrapSubpluginError } from './errors.js'
import {
  isExclusiveTrigger,
  normalizeHostApiVersion,
  planActivationOrder,
  planSubpluginGraph,
  readPlainRecord,
  readStrictArray,
  validateActivationTrigger,
  validateSubpluginManifest,
} from './manifest.js'
import {
  BUILTIN_CAPABILITIES,
  DYNAMIC_CAPABILITIES,
  FORBIDDEN_CAPABILITIES,
  type CapabilityPolicy,
  type ContributionKind,
  type DeactivateOptions,
  type FrontendHost,
  type FrontendHostOptions,
  type SubpluginBoundary,
  type SubpluginCapability,
  type SubpluginDescriptor,
  type SubpluginLoadStats,
  type SubpluginManifest,
  type SubpluginModule,
  type SubpluginState,
} from './types.js'

const BUILTIN_CAP_SET = new Set<string>(BUILTIN_CAPABILITIES)
const DYNAMIC_CAP_SET = new Set<string>(DYNAMIC_CAPABILITIES)
const FORBIDDEN_CAP_SET = new Set<string>(FORBIDDEN_CAPABILITIES)

const FORBIDDEN_HOST_SERVICE_TOKENS = new Set<string>([
  'admintoken',
  'adminsession',
  'managementsession',
  'managementtoken',
  'localadmin',
  'backendengine',
  'enginehost',
  'unidataengine',
  'uniflowengine',
  'cordiscontext',
  'cordis',
  'rootcontext',
  'secrets',
  'secret',
  'credentials',
  'credential',
  'privatekey',
  'apikey',
  'accesstoken',
  'authtoken',
  'password',
  'gatewayadmin',
  'supervisor',
])

const HOST_OPTIONS_KEYS: readonly string[] = [
  'apiVersion',
  'resourceBaseDir',
  'dynamicResourceBaseDir',
  'hostServices',
  'capabilityPolicy',
  'allowDynamicProvide',
  'allowBuiltinDependOnDynamic',
]

function normalizeKeyToken(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function isForbiddenServiceName(name: string): boolean {
  const token = normalizeKeyToken(name)
  if (!token) return true
  if (FORBIDDEN_HOST_SERVICE_TOKENS.has(token)) return true
  for (const forbidden of FORBIDDEN_HOST_SERVICE_TOKENS) {
    if (token.includes(forbidden)) return true
  }
  return false
}

function looksLikeBackendEngine(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  const id = Object.getOwnPropertyDescriptor(rec, 'id')?.value
  if (id === 'unidataengine' || id === 'uniflowengine') {
    const start = Object.getOwnPropertyDescriptor(rec, 'start')?.value
    const mount = Object.getOwnPropertyDescriptor(rec, 'mount')?.value
    const stop = Object.getOwnPropertyDescriptor(rec, 'stop')?.value
    if (typeof start === 'function' || typeof mount === 'function' || typeof stop === 'function') {
      return true
    }
  }
  return false
}

function inspectHostServiceValue(
  value: unknown,
  path: string,
  visited: WeakSet<object>,
  depth: number,
): void {
  if (value === null || value === undefined || typeof value !== 'object') return
  if (Context.is(value)) {
    throw new SubpluginError('FORBIDDEN', {
      phase: 'host',
      path,
      message: '禁止向前端宿主注入 Cordis 上下文',
    })
  }
  if (looksLikeBackendEngine(value)) {
    throw new SubpluginError('FORBIDDEN', {
      phase: 'host',
      path,
      message: '禁止向前端宿主注入后端引擎实例',
    })
  }
  if (visited.has(value) || depth >= 6) return
  visited.add(value)

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === 'string' && isForbiddenServiceName(key)) {
      throw new SubpluginError('FORBIDDEN', {
        phase: 'host',
        path: `${path}.${key}`,
        message: '禁止在宿主服务中暴露管理凭据或后端对象',
      })
    }
    const desc = Object.getOwnPropertyDescriptor(value, key)
    if (desc && 'value' in desc) {
      inspectHostServiceValue(desc.value, `${path}.${String(key)}`, visited, depth + 1)
    }
  }
}

interface ValidatedHostService {
  readonly service: unknown
  readonly requiredCapability: SubpluginCapability
  readonly allowedBoundaries: ReadonlySet<SubpluginBoundary>
}

function validateHostServices(raw: unknown): ReadonlyMap<string, ValidatedHostService> {
  const result = new Map<string, ValidatedHostService>()
  if (raw === undefined) return result

  const map = readPlainRecord(raw, 'hostServices', undefined, undefined, 'host')
  for (const [name, entry] of Object.entries(map)) {
    const entryPath = `hostServices.${name}`
    if (isForbiddenServiceName(name)) {
      throw new SubpluginError('FORBIDDEN', {
        phase: 'host',
        path: entryPath,
        message: '禁止向前端宿主注册管理令牌、密钥、Cordis 上下文或后端引擎服务',
      })
    }
    // Inspect the raw value immediately so passing raw forbidden objects fails with FORBIDDEN.
    inspectHostServiceValue(entry, entryPath, new WeakSet(), 0)

    const reg = readPlainRecord(
      entry,
      entryPath,
      ['service', 'requiredCapability', 'allowedBoundaries'],
      undefined,
      'host',
    )
    if (reg.service === undefined) {
      throw new SubpluginError('INVALID_MANIFEST', {
        phase: 'host',
        path: `${entryPath}.service`,
        message: '宿主服务实现不能为空',
      })
    }
    inspectHostServiceValue(reg.service, `${entryPath}.service`, new WeakSet(), 0)

    const reqCap = reg.requiredCapability
    if (typeof reqCap !== 'string' || FORBIDDEN_CAP_SET.has(reqCap)) {
      throw new SubpluginError('FORBIDDEN', {
        phase: 'host',
        path: `${entryPath}.requiredCapability`,
        message: '宿主服务能力声明非法或属于禁止项',
      })
    }
    if (!BUILTIN_CAP_SET.has(reqCap)) {
      throw new SubpluginError('INVALID_MANIFEST', {
        phase: 'host',
        path: `${entryPath}.requiredCapability`,
        message: '未知的宿主服务所需能力',
      })
    }

    let allowedBoundaries: Set<SubpluginBoundary>
    if ('allowedBoundaries' in reg) {
      const list = readStrictArray(
        reg.allowedBoundaries,
        `${entryPath}.allowedBoundaries`,
        (b, p) => {
          if (b !== 'builtin' && b !== 'dynamic') {
            throw new SubpluginError('INVALID_MANIFEST', {
              phase: 'host',
              path: p,
              message: '允许边界必须为 builtin 或 dynamic',
            })
          }
          return b
        },
        undefined,
        'host',
      )
      allowedBoundaries = new Set(list)
    } else {
      allowedBoundaries = DYNAMIC_CAP_SET.has(reqCap)
        ? new Set<SubpluginBoundary>(['builtin', 'dynamic'])
        : new Set<SubpluginBoundary>(['builtin'])
    }

    result.set(name, {
      service: reg.service,
      requiredCapability: reqCap as SubpluginCapability,
      allowedBoundaries,
    })
  }
  return result
}

interface SubpluginEntry {
  readonly manifest: SubpluginManifest
  readonly load: () => Promise<SubpluginModule>
  state: SubpluginState
  loadCount: number
  setupCount: number
  disposeCount: number
  loadedModule?: SubpluginModule
  binding?: SubpluginBinding
  inflightActivation?: Promise<void>
  grantedOptionalCapabilities: readonly SubpluginCapability[]
  degradedOptionalCapabilities: readonly SubpluginCapability[]
  lastError?: SubpluginError
}

function evaluateCapabilities(
  manifest: SubpluginManifest,
  policy?: CapabilityPolicy,
): {
  readonly granted: ReadonlySet<SubpluginCapability>
  readonly grantedOptional: readonly SubpluginCapability[]
  readonly degradedOptional: readonly SubpluginCapability[]
} {
  const boundaryAllowed = manifest.boundary === 'dynamic' ? DYNAMIC_CAP_SET : BUILTIN_CAP_SET
  let policyAllowed: Set<string>
  if (policy === undefined) {
    policyAllowed = new Set(boundaryAllowed)
  } else {
    const rawList = typeof policy === 'function' ? policy(manifest) : policy
    policyAllowed = new Set<string>()
    for (const cap of rawList) {
      if (boundaryAllowed.has(cap) && !FORBIDDEN_CAP_SET.has(cap)) {
        policyAllowed.add(cap)
      }
    }
  }

  for (const required of manifest.capabilities) {
    if (!policyAllowed.has(required)) {
      throw new SubpluginError('BOUNDARY_VIOLATION', {
        subpluginId: manifest.id,
        phase: 'activate',
        path: 'capabilities',
        message: '宿主策略未批准子插件必需能力',
      })
    }
  }

  const granted = new Set<SubpluginCapability>(manifest.capabilities)
  const grantedOptional: SubpluginCapability[] = []
  const degradedOptional: SubpluginCapability[] = []

  for (const optional of manifest.optionalCapabilities) {
    if (policyAllowed.has(optional)) {
      granted.add(optional)
      grantedOptional.push(optional)
    } else {
      degradedOptional.push(optional)
    }
  }

  return {
    granted,
    grantedOptional: Object.freeze(grantedOptional),
    degradedOptional: Object.freeze(degradedOptional),
  }
}

function verifySourceIntegrity(manifest: SubpluginManifest, source: string | Uint8Array): void {
  if (!manifest.sha256) return
  const digest = createHash('sha256').update(source).digest('hex')
  if (digest !== manifest.sha256) {
    throw new SubpluginError('BOUNDARY_VIOLATION', {
      subpluginId: manifest.id,
      phase: 'load',
      path: 'sha256',
      message: '子插件源码摘要与清单声明的 sha256 不一致',
    })
  }
}

export function createFrontendHost(rawOptions: FrontendHostOptions = {}): FrontendHost {
  const options = readPlainRecord(rawOptions, 'options', HOST_OPTIONS_KEYS, undefined, 'host')
  const hostApi = normalizeHostApiVersion(
    options.apiVersion as number | string | undefined,
    'options.apiVersion',
  )

  const rawBaseDir = options.resourceBaseDir
  if (rawBaseDir !== undefined && (typeof rawBaseDir !== 'string' || !rawBaseDir || /[\x00]/.test(rawBaseDir))) {
    throw new SubpluginError('INVALID_MANIFEST', {
      phase: 'host',
      path: 'options.resourceBaseDir',
      message: 'resourceBaseDir 必须为有效路径字符串',
    })
  }
  const resourceBaseDir = resolve(rawBaseDir ?? '.')

  const rawDynamicBaseDir = options.dynamicResourceBaseDir
  if (
    rawDynamicBaseDir !== undefined &&
    (typeof rawDynamicBaseDir !== 'string' || !rawDynamicBaseDir || /[\x00]/.test(rawDynamicBaseDir))
  ) {
    throw new SubpluginError('INVALID_MANIFEST', {
      phase: 'host',
      path: 'options.dynamicResourceBaseDir',
      message: 'dynamicResourceBaseDir 必须为有效路径字符串',
    })
  }
  const dynamicResourceBaseDir = rawDynamicBaseDir !== undefined ? resolve(rawDynamicBaseDir) : resourceBaseDir

  const hostServices = validateHostServices(options.hostServices)
  const capabilityPolicy = options.capabilityPolicy as CapabilityPolicy | undefined
  if (
    capabilityPolicy !== undefined &&
    typeof capabilityPolicy !== 'function' &&
    !Array.isArray(capabilityPolicy)
  ) {
    throw new SubpluginError('INVALID_MANIFEST', {
      phase: 'host',
      path: 'options.capabilityPolicy',
      message: 'capabilityPolicy 必须为能力数组或策略函数',
    })
  }
  const allowDynamicProvide = options.allowDynamicProvide === true
  const allowBuiltinDependOnDynamic = options.allowBuiltinDependOnDynamic === true

  // Completely independent Cordis v4 frontend root context. Never exposed outside this host.
  const root = new Context()
  const contributions = new ContributionRegistry()
  const entries = new Map<string, SubpluginEntry>()
  const exclusiveTriggers = new Map<string, string>()
  const activeOrder: string[] = []
  let hostDisposed = false

  function ensureHostOpen(phase: 'register' | 'activate' | 'deactivate' | 'plan') {
    if (hostDisposed) {
      throw new SubpluginError('CONFLICT', {
        phase,
        path: 'host',
        message: '前端宿主已销毁',
      })
    }
  }

  function resolveSubpluginResourceRoot(manifest: SubpluginManifest): string {
    const base = manifest.boundary === 'dynamic' ? dynamicResourceBaseDir : resourceBaseDir
    const resolved = resolve(base, ...manifest.resourceRoot.split('/'))
    const rel = relative(base, resolved)
    if (!rel || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) {
      throw new SubpluginError('BOUNDARY_VIOLATION', {
        subpluginId: manifest.id,
        phase: 'activate',
        path: 'resourceRoot',
        message: '子插件资源根目录越出宿主限制范围',
      })
    }
    return resolved
  }

  function resolveHostService(
    manifest: SubpluginManifest,
    granted: ReadonlySet<SubpluginCapability>,
    name: string,
  ): unknown {
    if (typeof name !== 'string' || isForbiddenServiceName(name)) {
      throw new SubpluginError('FORBIDDEN', {
        subpluginId: manifest.id,
        phase: 'runtime',
        path: 'hostService',
        message: '禁止访问受保护或非法的宿主服务名称',
      })
    }
    const reg = hostServices.get(name)
    if (!reg) {
      throw new SubpluginError('NOT_FOUND', {
        subpluginId: manifest.id,
        phase: 'runtime',
        path: `hostService.${name}`,
        message: '未注册指定的宿主服务',
      })
    }
    if (!reg.allowedBoundaries.has(manifest.boundary) || !granted.has(reg.requiredCapability)) {
      throw new SubpluginError('FORBIDDEN', {
        subpluginId: manifest.id,
        phase: 'runtime',
        path: `hostService.${name}`,
        message: '子插件未获授权访问此宿主服务',
      })
    }
    return reg.service
  }

  function manifestMap(): Map<string, SubpluginManifest> {
    const map = new Map<string, SubpluginManifest>()
    for (const [id, entry] of entries) {
      map.set(id, entry.manifest)
    }
    return map
  }

  async function activateSingle(entry: SubpluginEntry): Promise<void> {
    if (entry.state === 'active') return
    if (entry.inflightActivation) return entry.inflightActivation
    if (entry.state === 'deactivating') {
      throw new SubpluginError('CONFLICT', {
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
      let binding: SubpluginBinding | undefined

      try {
        const capResult = evaluateCapabilities(entry.manifest, capabilityPolicy)
        const resourceRoot = resolveSubpluginResourceRoot(entry.manifest)

        let mod = entry.loadedModule
        if (!mod) {
          entry.loadCount++
          const loaded = await entry.load()
          if (!loaded || typeof loaded !== 'object' || typeof loaded.setup !== 'function') {
            throw new SubpluginError('ACTIVATION_FAILED', {
              subpluginId: id,
              phase: 'load',
              path: 'setup',
              message: '子插件模块缺少有效的 setup 入口函数',
            })
          }
          if (loaded.source !== undefined) {
            if (typeof loaded.source !== 'string' && !(loaded.source instanceof Uint8Array)) {
              throw new SubpluginError('ACTIVATION_FAILED', {
                subpluginId: id,
                phase: 'load',
                path: 'source',
                message: '子插件源码载荷格式无效',
              })
            }
            verifySourceIntegrity(entry.manifest, loaded.source)
          }
          entry.loadedModule = loaded
          mod = loaded
        }

        entry.setupCount++
        binding = new SubpluginBinding({
          root,
          manifest: entry.manifest,
          module: mod,
          apiVersion: hostApi.major,
          resourceRoot,
          grantedCapabilities: capResult.granted,
          grantedOptionalCapabilities: capResult.grantedOptional,
          contributions,
          isOwnerActive: () => entry.state === 'active' && entry.binding === binding,
          resolveHostService,
          allowDynamicProvide,
          allowBuiltinDependOnDynamic,
        })

        await binding.fiber

        entry.binding = binding
        entry.grantedOptionalCapabilities = capResult.grantedOptional
        entry.degradedOptionalCapabilities = capResult.degradedOptional
        entry.state = 'active'
        if (!activeOrder.includes(id)) {
          activeOrder.push(id)
        }
      } catch (error) {
        if (binding) {
          binding.retire(error)
          await binding.dispose().catch(() => {})
        }
        const wrapped = wrapSubpluginError(
          'ACTIVATION_FAILED',
          {
            subpluginId: id,
            phase: 'activate',
            path: 'setup',
            fallbackMessage: '子插件激活失败',
          },
          error,
        )
        entry.binding = undefined
        entry.state = 'failed'
        entry.lastError = wrapped
        throw wrapped
      } finally {
        entry.inflightActivation = undefined
      }
    })()

    entry.inflightActivation = task
    return task
  }

  async function activate(id: string): Promise<void> {
    ensureHostOpen('activate')
    if (typeof id !== 'string' || !entries.has(id)) {
      throw new SubpluginError('NOT_FOUND', {
        subpluginId: typeof id === 'string' ? id : undefined,
        phase: 'activate',
        path: 'id',
        message: '未找到已注册的子插件',
      })
    }

    // Plan and validate transitive dependency graph & required capabilities BEFORE loading anything.
    const planned = planActivationOrder(manifestMap(), [id], { allowBuiltinDependOnDynamic })
    for (const manifest of planned) {
      const entry = entries.get(manifest.id)!
      if (entry.state !== 'active') {
        evaluateCapabilities(manifest, capabilityPolicy)
      }
    }

    for (const manifest of planned) {
      await activateSingle(entries.get(manifest.id)!)
    }
  }

  function findAffectedDependents(targetId: string): {
    readonly activeIds: Set<string>
    readonly activatingIds: Set<string>
  } {
    const affected = new Set<string>([targetId])
    const activeIds = new Set<string>([targetId])
    const activatingIds = new Set<string>()
    let changed = true
    while (changed) {
      changed = false
      for (const entry of entries.values()) {
        if (affected.has(entry.manifest.id)) continue
        if (entry.state !== 'active' && entry.state !== 'activating') continue
        const dependsOnAffected = Object.keys(entry.manifest.dependencies).some(dep => affected.has(dep))
        if (dependsOnAffected) {
          affected.add(entry.manifest.id)
          if (entry.state === 'activating') activatingIds.add(entry.manifest.id)
          else activeIds.add(entry.manifest.id)
          changed = true
        }
      }
    }
    return { activeIds, activatingIds }
  }

  async function deactivateEntry(entry: SubpluginEntry): Promise<unknown[]> {
    const id = entry.manifest.id
    entry.state = 'deactivating'
    const binding = entry.binding
    entry.binding = undefined
    const idx = activeOrder.indexOf(id)
    if (idx !== -1) activeOrder.splice(idx, 1)

    const errors: unknown[] = []
    if (binding) {
      binding.retire()
      await binding.dispose()
      errors.push(...binding.errors)
    }
    entry.disposeCount++
    entry.state = 'deactivated'
    return errors
  }

  return Object.freeze({
    apiVersion: hostApi.major,
    resourceBaseDir,

    register(descriptor: SubpluginDescriptor): SubpluginManifest {
      ensureHostOpen('register')
      const desc = readPlainRecord(descriptor, 'descriptor', ['manifest', 'load'], undefined, 'register')
      if (typeof desc.load !== 'function') {
        throw new SubpluginError('INVALID_MANIFEST', {
          phase: 'register',
          path: 'descriptor.load',
          message: '子插件描述对象缺少有效的 load 异步加载函数',
        })
      }
      const manifest = validateSubpluginManifest(desc.manifest, { hostApiVersion: hostApi.semver })
      if (entries.has(manifest.id)) {
        throw new SubpluginError('DUPLICATE_REGISTRATION', {
          subpluginId: manifest.id,
          phase: 'register',
          path: 'id',
          message: '子插件 ID 已注册',
        })
      }
      manifest.activationTriggers.forEach((trigger, i) => {
        if (!isExclusiveTrigger(trigger)) return
        if (exclusiveTriggers.has(trigger)) {
          throw new SubpluginError('DUPLICATE_REGISTRATION', {
            subpluginId: manifest.id,
            phase: 'register',
            path: `activationTriggers[${i}]`,
            message: '独占激活触发器已被其他已注册子插件占用',
          })
        }
      })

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
        if (isExclusiveTrigger(trigger)) {
          exclusiveTriggers.set(trigger, manifest.id)
        }
      }
      return manifest
    },

    plan(targetIds?: readonly string[]): readonly SubpluginManifest[] {
      ensureHostOpen('plan')
      if (targetIds === undefined) {
        return planSubpluginGraph(
          [...entries.values()].map(e => e.manifest),
          { hostApiVersion: hostApi.semver, allowBuiltinDependOnDynamic },
        )
      }
      return planActivationOrder(manifestMap(), targetIds, { allowBuiltinDependOnDynamic })
    },

    activate,

    async trigger(trigger: string): Promise<readonly string[]> {
      ensureHostOpen('activate')
      const validated = validateActivationTrigger(trigger, 'trigger', undefined, 'activate')
      const targets: string[] = []
      for (const entry of entries.values()) {
        if (entry.manifest.activationTriggers.includes(validated)) {
          targets.push(entry.manifest.id)
        }
      }
      if (targets.length === 0) return Object.freeze([])
      await Promise.all(targets.map(id => activate(id)))
      return Object.freeze(targets)
    },

    async deactivate(id: string, deactivateOptions: DeactivateOptions = {}): Promise<readonly string[]> {
      ensureHostOpen('deactivate')
      const entry = entries.get(id)
      if (!entry) {
        throw new SubpluginError('NOT_FOUND', {
          subpluginId: id,
          phase: 'deactivate',
          path: 'id',
          message: '未找到已注册的子插件',
        })
      }
      if (entry.state === 'activating' || entry.state === 'deactivating') {
        throw new SubpluginError('CONFLICT', {
          subpluginId: id,
          phase: 'deactivate',
          path: 'state',
          message: '子插件正在切换生命周期状态',
        })
      }
      if (entry.state !== 'active') {
        return Object.freeze([])
      }

      const { activeIds, activatingIds } = findAffectedDependents(id)
      if (activatingIds.size > 0) {
        throw new SubpluginError('CONFLICT', {
          subpluginId: id,
          phase: 'deactivate',
          path: 'dependencies',
          message: '存在正在激活中的依赖方子插件',
        })
      }
      if (activeIds.size > 1 && !deactivateOptions.cascade) {
        throw new SubpluginError('CONFLICT', {
          subpluginId: id,
          phase: 'deactivate',
          path: 'dependencies',
          message: '仍有活跃子插件依赖此模块，请先停用依赖方或开启 cascade',
        })
      }

      // Reverse activation/topological order: dependents first, target last.
      const order = [...activeOrder].reverse().filter(item => activeIds.has(item))
      const allErrors: unknown[] = []
      const deactivated: string[] = []
      for (const itemId of order) {
        const target = entries.get(itemId)!
        if (target.state !== 'active') continue
        const errs = await deactivateEntry(target)
        allErrors.push(...errs)
        deactivated.push(itemId)
      }

      if (allErrors.length > 0) {
        throw new SubpluginError('DISPOSE_FAILED', {
          subpluginId: id,
          phase: 'dispose',
          path: 'dispose',
          message: '子插件清理过程中发生错误',
          cause: allErrors.length === 1 ? allErrors[0] : new AggregateError(allErrors, '子插件清理失败'),
        })
      }

      return Object.freeze(deactivated)
    },

    isActive(id: string): boolean {
      return entries.get(id)?.state === 'active'
    },

    getState(id: string): SubpluginState {
      const entry = entries.get(id)
      if (!entry) {
        throw new SubpluginError('NOT_FOUND', {
          subpluginId: id,
          phase: 'runtime',
          path: 'id',
          message: '未找到已注册的子插件',
        })
      }
      return entry.state
    },

    listRegistered(): readonly SubpluginManifest[] {
      return Object.freeze([...entries.values()].map(e => e.manifest))
    },

    listActive(): readonly SubpluginManifest[] {
      return Object.freeze(
        activeOrder
          .map(id => entries.get(id))
          .filter((e): e is SubpluginEntry => e !== undefined && e.state === 'active')
          .map(e => e.manifest),
      )
    },

    getLoadStats(id: string): SubpluginLoadStats {
      const entry = entries.get(id)
      if (!entry) {
        throw new SubpluginError('NOT_FOUND', {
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
        ...(entry.lastError ? { lastError: entry.lastError } : {}),
      })
    },

    listContributions(kind?: ContributionKind) {
      return contributions.list(kind)
    },

    invokeContribution<T = unknown>(kind: ContributionKind, id: string, ...args: unknown[]): Promise<T> {
      return contributions.invoke<T>(kind, id, args)
    },

    async dispose(): Promise<void> {
      if (hostDisposed) return
      hostDisposed = true
      const errors: unknown[] = []
      const order = [...activeOrder].reverse()
      for (const itemId of order) {
        const entry = entries.get(itemId)
        if (!entry || entry.state !== 'active') continue
        const errs = await deactivateEntry(entry)
        errors.push(...errs)
      }
      try {
        await root.fiber.dispose()
      } catch (error) {
        errors.push(error)
      }
      if (errors.length > 0) {
        throw new SubpluginError('DISPOSE_FAILED', {
          phase: 'dispose',
          path: 'host',
          message: '前端宿主清理过程中发生错误',
          cause: errors.length === 1 ? errors[0] : new AggregateError(errors, '前端宿主清理失败'),
        })
      }
    },
  })
}
