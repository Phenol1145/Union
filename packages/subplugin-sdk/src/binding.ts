import { Context, type Fiber } from 'cordis'
import { SubpluginError } from './errors.js'
import { resolveConfinedResourcePath } from './manifest.js'
import type {
  ContributionHandler,
  ContributionInfo,
  ContributionKind,
  DisposableLike,
  SubpluginApi,
  SubpluginBoundary,
  SubpluginCapability,
  SubpluginManifest,
  SubpluginModule,
} from './types.js'

const VALID_CONTRIBUTION_KINDS = new Set<ContributionKind>([
  'command',
  'view',
  'customEditor',
  'language',
  'event',
])

const CONTRIBUTION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/

const BUILTIN_ONLY_CONTRIBUTION_KINDS = new Set<ContributionKind>([
  'command',
  'customEditor',
  'language',
])

const CONTRIBUTION_REQUIRED_CAPABILITY: Record<ContributionKind, SubpluginCapability | null> = {
  command: 'command.register',
  view: 'view.render',
  customEditor: 'customEditor.register',
  language: 'language.register',
  event: null,
}

export function subpluginSlot(id: string): string {
  return 'subplugin:' + id
}

interface StoredServiceSlot {
  readonly value: unknown
  readonly boundary: SubpluginBoundary
}

interface StoredContribution {
  readonly kind: ContributionKind
  readonly id: string
  readonly subpluginId: string
  readonly handler: ContributionHandler
  readonly isOwnerActive: () => boolean
}

export class ContributionRegistry {
  readonly #entries = new Map<string, StoredContribution>()

  #key(kind: ContributionKind, id: string): string {
    return `${kind}:${id}`
  }

  register(
    kind: ContributionKind,
    id: string,
    subpluginId: string,
    handler: ContributionHandler,
    isOwnerActive: () => boolean,
  ): () => void {
    const key = this.#key(kind, id)
    if (this.#entries.has(key)) {
      throw new SubpluginError('DUPLICATE_REGISTRATION', {
        subpluginId,
        phase: 'activate',
        path: `contributions.${key}`,
        message: '贡献点已被其他活跃子插件注册',
      })
    }
    const entry: StoredContribution = { kind, id, subpluginId, handler, isOwnerActive }
    this.#entries.set(key, entry)
    let removed = false
    return () => {
      if (removed) return
      removed = true
      if (this.#entries.get(key) === entry) {
        this.#entries.delete(key)
      }
    }
  }

  list(kind?: ContributionKind): readonly ContributionInfo[] {
    const items: ContributionInfo[] = []
    for (const entry of this.#entries.values()) {
      if (kind && entry.kind !== kind) continue
      if (!entry.isOwnerActive()) continue
      items.push(Object.freeze({ kind: entry.kind, id: entry.id, subpluginId: entry.subpluginId }))
    }
    return Object.freeze(items)
  }

  async invoke<T = unknown>(kind: ContributionKind, id: string, args: unknown[]): Promise<T> {
    const key = this.#key(kind, id)
    const entry = this.#entries.get(key)
    if (!entry || !entry.isOwnerActive()) {
      throw new SubpluginError('NOT_FOUND', {
        phase: 'runtime',
        path: `contributions.${key}`,
        message: '未找到对应的活跃贡献点处理器',
      })
    }
    return (await entry.handler(...args)) as T
  }
}

export interface BindingOptions {
  readonly root: Context
  readonly manifest: SubpluginManifest
  readonly module: SubpluginModule
  readonly apiVersion: number
  readonly resourceRoot: string
  readonly grantedCapabilities: ReadonlySet<SubpluginCapability>
  readonly grantedOptionalCapabilities: readonly SubpluginCapability[]
  readonly contributions: ContributionRegistry
  readonly isOwnerActive: () => boolean
  readonly resolveHostService: (manifest: SubpluginManifest, granted: ReadonlySet<SubpluginCapability>, name: string) => unknown
  readonly allowDynamicProvide: boolean
  readonly allowBuiltinDependOnDynamic: boolean
}

/**
 * Isolated Cordis fiber binding for one frontend subplugin activation.
 * Never exposes the Cordis Context, host internals, or other subplugins' private state.
 */
export class SubpluginBinding {
  readonly fiber: Fiber
  readonly manifest: SubpluginManifest
  readonly errors: unknown[] = []

  readonly #controller = new AbortController()
  readonly #cleanups: Array<() => unknown> = []
  #configuring = false
  #live = false
  #disposed = false
  #provided = false
  #serviceValue: unknown

  constructor(options: BindingOptions) {
    const {
      root,
      manifest,
      module,
      apiVersion,
      resourceRoot,
      grantedCapabilities,
      grantedOptionalCapabilities,
      contributions,
      isOwnerActive,
      resolveHostService,
      allowDynamicProvide,
      allowBuiltinDependOnDynamic,
    } = options

    this.manifest = manifest
    const declaredDeps = Object.keys(manifest.dependencies)
    const declaredDepSet = new Set(declaredDeps)
    const frozenOptional = Object.freeze([...grantedOptionalCapabilities])

    this.fiber = root.use({
      name: manifest.id,
      inject: declaredDeps.map(subpluginSlot),
      apply: async (ctx: Context) => {
        this.#configuring = true
        this.#live = true

        const ensureLive = (path: string) => {
          if (!this.#live || this.#controller.signal.aborted || !ctx.fiber.isLive) {
            throw new SubpluginError('FORBIDDEN', {
              subpluginId: manifest.id,
              phase: 'runtime',
              path,
              message: '子插件上下文已失效，禁止继续访问宿主或依赖接口',
            })
          }
        }

        const ensureConfiguring = (path: string) => {
          if (!this.#configuring || !this.#live || this.#controller.signal.aborted) {
            throw new SubpluginError('FORBIDDEN', {
              subpluginId: manifest.id,
              phase: 'runtime',
              path,
              message: '仅允许在子插件 setup 阶段注册资源与贡献点',
            })
          }
        }

        const pushCleanup = (fn: () => unknown) => {
          this.#cleanups.push(fn)
        }

        const registerDisposable = (disposable: DisposableLike) => {
          ensureConfiguring('registerDisposable')
          if (typeof disposable === 'function') {
            pushCleanup(disposable)
            return
          }
          if (
            disposable &&
            typeof disposable === 'object' &&
            typeof disposable.dispose === 'function'
          ) {
            pushCleanup(() => disposable.dispose())
            return
          }
          throw new SubpluginError('FORBIDDEN', {
            subpluginId: manifest.id,
            phase: 'activate',
            path: 'registerDisposable',
            message: '无效的可释放对象',
          })
        }

        const api: SubpluginApi = Object.freeze({
          id: manifest.id,
          boundary: manifest.boundary,
          apiVersion,
          resourceRoot,
          signal: this.#controller.signal,
          grantedOptionalCapabilities: frozenOptional,

          resolveResource: (relPath: string): string => {
            ensureLive('resolveResource')
            return resolveConfinedResourcePath(resourceRoot, relPath, manifest.id)
          },

          registerDisposable,

          onDispose: (cleanup: () => void | Promise<void>): void => {
            ensureConfiguring('onDispose')
            if (typeof cleanup !== 'function') {
              throw new SubpluginError('FORBIDDEN', {
                subpluginId: manifest.id,
                phase: 'activate',
                path: 'onDispose',
                message: 'onDispose 必须传入函数',
              })
            }
            pushCleanup(cleanup)
          },

          registerContribution: (
            kind: ContributionKind,
            id: string,
            handler: ContributionHandler,
          ): void => {
            ensureConfiguring('registerContribution')
            if (!VALID_CONTRIBUTION_KINDS.has(kind)) {
              throw new SubpluginError('FORBIDDEN', {
                subpluginId: manifest.id,
                phase: 'activate',
                path: 'registerContribution.kind',
                message: '不支持的贡献点类型',
              })
            }
            if (typeof id !== 'string' || !CONTRIBUTION_ID_RE.test(id)) {
              throw new SubpluginError('FORBIDDEN', {
                subpluginId: manifest.id,
                phase: 'activate',
                path: 'registerContribution.id',
                message: '无效的贡献点标识',
              })
            }
            if (typeof handler !== 'function') {
              throw new SubpluginError('FORBIDDEN', {
                subpluginId: manifest.id,
                phase: 'activate',
                path: 'registerContribution.handler',
                message: '贡献点处理器必须为函数',
              })
            }
            if (manifest.boundary === 'dynamic' && BUILTIN_ONLY_CONTRIBUTION_KINDS.has(kind)) {
              throw new SubpluginError('BOUNDARY_VIOLATION', {
                subpluginId: manifest.id,
                phase: 'activate',
                path: `registerContribution.${kind}`,
                message: 'dynamic 子插件禁止注册 builtin 专属贡献点',
              })
            }
            const requiredCap = CONTRIBUTION_REQUIRED_CAPABILITY[kind]
            if (requiredCap && !grantedCapabilities.has(requiredCap)) {
              throw new SubpluginError('FORBIDDEN', {
                subpluginId: manifest.id,
                phase: 'activate',
                path: `registerContribution.${kind}`,
                message: '子插件未获准注册此类贡献点所需能力',
              })
            }
            if (
              kind === 'event' &&
              manifest.boundary === 'dynamic' &&
              !grantedCapabilities.has('task.observe') &&
              !grantedCapabilities.has('view.render')
            ) {
              throw new SubpluginError('FORBIDDEN', {
                subpluginId: manifest.id,
                phase: 'activate',
                path: 'registerContribution.event',
                message: 'dynamic 子插件缺少事件贡献所需能力',
              })
            }
            const unregister = contributions.register(kind, id, manifest.id, handler, isOwnerActive)
            pushCleanup(unregister)
          },

          provide: <T>(serviceValue: T): void => {
            ensureConfiguring('provide')
            if (this.#provided || serviceValue === undefined) {
              throw new SubpluginError('FORBIDDEN', {
                subpluginId: manifest.id,
                phase: 'activate',
                path: 'provide',
                message: '每个子插件在 setup 中至多发布一次非空服务',
              })
            }
            if (Context.is(serviceValue)) {
              throw new SubpluginError('FORBIDDEN', {
                subpluginId: manifest.id,
                phase: 'activate',
                path: 'provide',
                message: '禁止将 Cordis 上下文发布为子插件服务',
              })
            }
            if (manifest.boundary === 'dynamic' && !allowDynamicProvide) {
              throw new SubpluginError('BOUNDARY_VIOLATION', {
                subpluginId: manifest.id,
                phase: 'activate',
                path: 'provide',
                message: 'dynamic 子插件默认禁止向宿主发布共享服务',
              })
            }
            if (manifest.boundary === 'builtin' && !grantedCapabilities.has('service.export')) {
              throw new SubpluginError('FORBIDDEN', {
                subpluginId: manifest.id,
                phase: 'activate',
                path: 'provide',
                message: '发布服务需要声明并获批 service.export 能力',
              })
            }
            this.#serviceValue = serviceValue
            this.#provided = true
          },

          service: <T = unknown>(depId: string): T => {
            ensureLive('service')
            if (typeof depId !== 'string' || !declaredDepSet.has(depId)) {
              throw new SubpluginError('FORBIDDEN', {
                subpluginId: manifest.id,
                phase: 'runtime',
                path: 'dependencies',
                message: '禁止访问未在 manifest.dependencies 中声明的兄弟子插件服务',
              })
            }
            const slot = ctx.get(subpluginSlot(depId)) as StoredServiceSlot | undefined
            if (!slot) {
              throw new SubpluginError('NOT_FOUND', {
                subpluginId: manifest.id,
                phase: 'runtime',
                path: `dependencies.${depId}`,
                message: '依赖子插件当前未处于活跃状态',
              })
            }
            if (
              manifest.boundary === 'builtin' &&
              slot.boundary === 'dynamic' &&
              !allowBuiltinDependOnDynamic
            ) {
              throw new SubpluginError('BOUNDARY_VIOLATION', {
                subpluginId: manifest.id,
                phase: 'runtime',
                path: `dependencies.${depId}`,
                message: 'builtin 子插件禁止消费 dynamic 子插件服务',
              })
            }
            if (slot.value === undefined) {
              throw new SubpluginError('NOT_FOUND', {
                subpluginId: manifest.id,
                phase: 'runtime',
                path: `dependencies.${depId}`,
                message: '依赖子插件未发布服务实例',
              })
            }
            return slot.value as T
          },

          hostService: <T = unknown>(name: string): T => {
            ensureLive('hostService')
            return resolveHostService(manifest, grantedCapabilities, name) as T
          },
        })

        // Bind cleanups to Cordis fiber disposal as well as explicit rollback.
        ctx.effect(() => async () => {
          await this.#runCleanups()
        })

        try {
          await module.setup(api)
          this.#configuring = false
          // Publish availability slot even when a subplugin provides no service value.
          ctx.provide(
            subpluginSlot(manifest.id) as never,
            Object.freeze({
              value: this.#serviceValue,
              boundary: manifest.boundary,
            }) as never,
          )
        } catch (error) {
          this.#configuring = false
          this.#live = false
          this.#controller.abort(error)
          await this.#runCleanups()
          throw error
        }
      },
    })
  }

  retire(reason?: unknown): void {
    this.#configuring = false
    this.#live = false
    if (!this.#controller.signal.aborted) {
      this.#controller.abort(reason)
    }
  }

  async dispose(): Promise<void> {
    this.retire()
    await this.#runCleanups()
    try {
      await this.fiber.dispose()
    } catch (error) {
      this.errors.push(error)
    }
  }

  async #runCleanups(): Promise<void> {
    if (this.#disposed) return
    this.#disposed = true
    const stack = this.#cleanups.splice(0).reverse()
    for (const cleanup of stack) {
      try {
        await cleanup()
      } catch (error) {
        this.errors.push(error)
      }
    }
  }
}
