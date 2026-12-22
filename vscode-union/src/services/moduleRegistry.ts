import type { WorkspaceDocumentBus } from './contextBus.js'
import type { DraftRecoveryService } from './draftRecovery.js'
import type { KeybindingPriorityService } from './keybindingService.js'
import type { WebviewOperationFence } from './webviewFence.js'
import {
  FrontendServiceError,
  type CommandForwardResult,
  type CommandRegistrationInput,
  type DisableImpactReport,
  type DisposableHandle,
  type FenceToken,
  type ModuleLifecycleState,
  type ModuleManifestDescriptor,
  type ModuleRuntimeSnapshot,
  type SubpluginCapability,
} from './types.js'

interface RegisteredModule {
  readonly descriptor: ModuleManifestDescriptor
  state: ModuleLifecycleState
  readonly controller: AbortController
  readonly disposables: Array<() => void | Promise<void>>
  readonly activateHook?: () => void | Promise<void>
  readonly deactivateHook?: () => void | Promise<void>
}

interface StoredCommand {
  readonly id: string
  readonly ownerModuleId: string
  readonly requiredCapability?: SubpluginCapability
  readonly allowDynamicCallers: boolean
  readonly handler: (...args: unknown[]) => unknown | Promise<unknown>
  readonly fallbackHandler?: (reason: string, ...args: unknown[]) => unknown | Promise<unknown>
}

export class ModuleCapabilityRegistry {
  readonly #modules = new Map<string, RegisteredModule>()
  readonly #commands = new Map<string, StoredCommand>()
  readonly #retiredFallbacks = new Map<string, StoredCommand['fallbackHandler']>()
  readonly #bus: WorkspaceDocumentBus
  readonly #fence: WebviewOperationFence
  readonly #keybindings: KeybindingPriorityService
  readonly #drafts?: DraftRecoveryService
  #cleanupHooks: Array<(moduleId: string) => void> = []

  constructor(deps: {
    readonly bus: WorkspaceDocumentBus
    readonly fence: WebviewOperationFence
    readonly keybindings: KeybindingPriorityService
    readonly drafts?: DraftRecoveryService
  }) {
    this.#bus = deps.bus
    this.#fence = deps.fence
    this.#keybindings = deps.keybindings
    this.#drafts = deps.drafts
  }

  addCleanupHook(hook: (moduleId: string) => void): void {
    this.#cleanupHooks.push(hook)
  }

  isModuleActive(moduleId: string): boolean {
    return this.#modules.get(moduleId)?.state === 'active'
  }

  getModuleSignal(moduleId: string): AbortSignal | undefined {
    return this.#modules.get(moduleId)?.controller.signal
  }

  registerModule(
    descriptor: ModuleManifestDescriptor,
    hooks?: {
      readonly onActivate?: () => void | Promise<void>
      readonly onDeactivate?: () => void | Promise<void>
      readonly initialState?: ModuleLifecycleState
    },
  ): ModuleRuntimeSnapshot {
    if (!descriptor?.id || typeof descriptor.id !== 'string') {
      throw new FrontendServiceError('INVALID_INPUT', {
        phase: 'module',
        path: 'descriptor.id',
        message: '模块描述符缺少有效的 id',
      })
    }
    if (this.#modules.has(descriptor.id)) {
      throw new FrontendServiceError('CONFLICT', {
        moduleId: descriptor.id,
        phase: 'module',
        path: 'descriptor.id',
        message: `模块 ${descriptor.id} 已注册`,
      })
    }

    const entry: RegisteredModule = {
      descriptor: Object.freeze({
        ...descriptor,
        dependencies: Object.freeze({ ...(descriptor.dependencies ?? {}) }),
        capabilities: Object.freeze([...descriptor.capabilities]),
        optionalCapabilities: Object.freeze([...(descriptor.optionalCapabilities ?? [])]),
        grantedOptionalCapabilities: Object.freeze([...(descriptor.grantedOptionalCapabilities ?? [])]),
        degradedOptionalCapabilities: Object.freeze([...(descriptor.degradedOptionalCapabilities ?? [])]),
        activationTriggers: Object.freeze([...(descriptor.activationTriggers ?? [])]),
        staticLimitations: Object.freeze([...(descriptor.staticLimitations ?? [])]),
      }),
      state: hooks?.initialState ?? 'registered',
      controller: new AbortController(),
      disposables: [],
      activateHook: hooks?.onActivate,
      deactivateHook: hooks?.onDeactivate,
    }
    this.#modules.set(descriptor.id, entry)
    return this.#snapshot(entry)
  }

  async activateModule(moduleId: string): Promise<ModuleRuntimeSnapshot> {
    const entry = this.#modules.get(moduleId)
    if (!entry) {
      throw new FrontendServiceError('NOT_FOUND', {
        moduleId,
        phase: 'module',
        path: 'activateModule',
        message: `未找到已注册模块 ${moduleId}`,
      })
    }
    if (entry.state === 'active') return this.#snapshot(entry)
    if (entry.state === 'disabled') {
      throw new FrontendServiceError('FORBIDDEN', {
        moduleId,
        phase: 'module',
        path: 'activateModule',
        message: `模块 ${moduleId} 已被用户停用，需先重新启用后才可激活`,
      })
    }

    for (const depId of Object.keys(entry.descriptor.dependencies ?? {})) {
      const dep = this.#modules.get(depId)
      if (!dep || dep.state === 'disabled') {
        throw new FrontendServiceError('FORBIDDEN', {
          moduleId,
          phase: 'module',
          path: `dependencies.${depId}`,
          message: `依赖模块 ${depId} 未注册或已停用`,
        })
      }
      if (dep.state !== 'active') {
        await this.activateModule(depId)
      }
    }

    entry.state = 'activating'
    try {
      await entry.activateHook?.()
      entry.state = 'active'
      return this.#snapshot(entry)
    } catch (error) {
      entry.state = 'failed'
      await this.#cleanupModuleResources(entry)
      throw new FrontendServiceError('OWNER_INACTIVE', {
        moduleId,
        phase: 'module',
        path: 'activateModule',
        message: `模块 ${moduleId} 激活失败：${error instanceof Error ? error.message : String(error)}`,
        cause: error,
      })
    }
  }

  enableModule(moduleId: string): ModuleRuntimeSnapshot {
    const entry = this.#modules.get(moduleId)
    if (!entry) {
      throw new FrontendServiceError('NOT_FOUND', {
        moduleId,
        phase: 'module',
        path: 'enableModule',
        message: `未找到模块 ${moduleId}`,
      })
    }
    if (entry.state === 'disabled' || entry.state === 'failed') {
      // Replace entry with fresh AbortController while keeping descriptor & hooks.
      const fresh: RegisteredModule = {
        descriptor: entry.descriptor,
        state: 'registered',
        controller: new AbortController(),
        disposables: [],
        activateHook: entry.activateHook,
        deactivateHook: entry.deactivateHook,
      }
      this.#modules.set(moduleId, fresh)
      return this.#snapshot(fresh)
    }
    return this.#snapshot(entry)
  }

  registerModuleDisposable(moduleId: string, fn: () => void | Promise<void>): DisposableHandle {
    const entry = this.#modules.get(moduleId)
    if (!entry || (entry.state !== 'active' && entry.state !== 'activating')) {
      throw new FrontendServiceError('OWNER_INACTIVE', {
        moduleId,
        phase: 'module',
        path: 'registerModuleDisposable',
        message: `模块 ${moduleId} 未处于活跃状态，禁止挂接资源`,
      })
    }
    entry.disposables.push(fn)
    let disposed = false
    return {
      dispose: () => {
        if (disposed) return
        disposed = true
        const idx = entry.disposables.indexOf(fn)
        if (idx >= 0) entry.disposables.splice(idx, 1)
        void Promise.resolve(fn()).catch(() => {})
      },
    }
  }

  inspectDisableImpact(moduleId: string): DisableImpactReport {
    const entry = this.#modules.get(moduleId)
    if (!entry) {
      throw new FrontendServiceError('NOT_FOUND', {
        moduleId,
        phase: 'module',
        path: 'inspectDisableImpact',
        message: `未找到模块 ${moduleId}`,
      })
    }

    const activeDependents: string[] = []
    for (const candidate of this.#modules.values()) {
      if (candidate.descriptor.id === moduleId) continue
      if (candidate.state !== 'active' && candidate.state !== 'activating') continue
      if (Object.hasOwn(candidate.descriptor.dependencies ?? {}, moduleId)) {
        activeDependents.push(candidate.descriptor.id)
      }
    }

    const dirtyDocuments = this.#bus
      .listDocuments()
      .filter(doc => doc.ownerModuleId === moduleId && doc.dirty)
      .map(doc => doc.docKey)

    const recoverableDrafts = this.#drafts
      ? this.#drafts.listRecoverableDrafts({ moduleId }).length
      : 0

    return Object.freeze({
      moduleId,
      state: entry.state,
      activeListeners: this.#bus.getListenerCount(moduleId),
      registeredCommands: [...this.#commands.values()].filter(c => c.ownerModuleId === moduleId).length,
      registeredKeybindings: this.#keybindings.listByModule(moduleId).length,
      activePanels: this.#bus.listPanels(moduleId).length,
      dirtyDocuments: Object.freeze(dirtyDocuments),
      recoverableDrafts,
      inflightOperations: this.#fence.inflightCountForModule(moduleId),
      activeDependents: Object.freeze(activeDependents),
      staticLimitations: entry.descriptor.staticLimitations ?? Object.freeze([]),
    })
  }

  async #cleanupModuleResources(entry: RegisteredModule): Promise<void> {
    const id = entry.descriptor.id
    if (!entry.controller.signal.aborted) {
      entry.controller.abort(new FrontendServiceError('OWNER_INACTIVE', {
        moduleId: id,
        phase: 'module',
        path: 'disable',
        message: `模块 ${id} 已停用`,
      }))
    }
    this.#fence.cancelByModule(id, `模块 ${id} 已停用`)
    this.#bus.disposeByModule(id)
    this.#keybindings.disposeByModule(id)
    for (const hook of this.#cleanupHooks) {
      try {
        hook(id)
      } catch {
        // Ignore cleanup hook errors so remaining cleanups proceed.
      }
    }

    for (const [cmdId, cmd] of [...this.#commands.entries()]) {
      if (cmd.ownerModuleId === id) {
        if (cmd.fallbackHandler) {
          this.#retiredFallbacks.set(cmdId, cmd.fallbackHandler)
        }
        this.#commands.delete(cmdId)
      }
    }

    const stack = entry.disposables.splice(0).reverse()
    for (const cleanup of stack) {
      try {
        await cleanup()
      } catch {
        // Continue running all remaining cleanups so zero listeners leak.
      }
    }

    try {
      await entry.deactivateHook?.()
    } catch {
      // Deactivation hook failure must not leave listeners or commands behind.
    }
  }

  async disableModule(
    moduleId: string,
    options: { readonly cascade?: boolean } = {},
  ): Promise<readonly string[]> {
    const entry = this.#modules.get(moduleId)
    if (!entry) {
      throw new FrontendServiceError('NOT_FOUND', {
        moduleId,
        phase: 'module',
        path: 'disableModule',
        message: `未找到模块 ${moduleId}`,
      })
    }

    const impact = this.inspectDisableImpact(moduleId)
    if (impact.activeDependents.length > 0 && !options.cascade) {
      throw new FrontendServiceError('CONFLICT', {
        moduleId,
        phase: 'module',
        path: 'disableModule.dependents',
        message: `仍有活跃依赖模块 (${impact.activeDependents.join(', ')})，请先停用依赖方或启用 cascade`,
      })
    }

    const disabledIds: string[] = []
    if (options.cascade) {
      for (const depId of impact.activeDependents) {
        const sub = await this.disableModule(depId, { cascade: true })
        disabledIds.push(...sub)
      }
    }

    entry.state = 'disabled'
    await this.#cleanupModuleResources(entry)
    disabledIds.push(moduleId)
    return Object.freeze(disabledIds)
  }

  discoverModules(filter?: {
    readonly state?: ModuleLifecycleState
    readonly boundary?: 'builtin' | 'dynamic'
    readonly capability?: SubpluginCapability
  }): readonly ModuleRuntimeSnapshot[] {
    const out: ModuleRuntimeSnapshot[] = []
    for (const entry of this.#modules.values()) {
      if (filter?.state && entry.state !== filter.state) continue
      if (filter?.boundary && entry.descriptor.boundary !== filter.boundary) continue
      if (filter?.capability && !this.hasCapability(entry.descriptor.id, filter.capability)) continue
      out.push(this.#snapshot(entry))
    }
    return Object.freeze(out)
  }

  getModule(moduleId: string): ModuleRuntimeSnapshot | undefined {
    const entry = this.#modules.get(moduleId)
    return entry ? this.#snapshot(entry) : undefined
  }

  hasCapability(moduleId: string, capability: SubpluginCapability): boolean {
    const entry = this.#modules.get(moduleId)
    if (!entry || entry.state === 'disabled' || entry.state === 'failed') return false
    return (
      entry.descriptor.capabilities.includes(capability) ||
      (entry.descriptor.grantedOptionalCapabilities?.includes(capability) ?? false)
    )
  }

  findModulesWithCapability(
    capability: SubpluginCapability,
    options: { readonly activeOnly?: boolean } = {},
  ): readonly ModuleRuntimeSnapshot[] {
    return this.discoverModules({ capability }).filter(m => !options.activeOnly || m.state === 'active')
  }

  registerCommand(input: CommandRegistrationInput): DisposableHandle {
    if (!input.id || !input.ownerModuleId || typeof input.handler !== 'function') {
      throw new FrontendServiceError('INVALID_INPUT', {
        moduleId: input.ownerModuleId,
        phase: 'command',
        path: 'registerCommand',
        message: '命令注册必须提供 id、ownerModuleId 与 handler',
      })
    }
    const owner = this.#modules.get(input.ownerModuleId)
    if (!owner || (owner.state !== 'active' && owner.state !== 'activating')) {
      throw new FrontendServiceError('OWNER_INACTIVE', {
        moduleId: input.ownerModuleId,
        phase: 'command',
        path: `command.${input.id}`,
        message: `模块 ${input.ownerModuleId} 未激活，禁止注册命令`,
      })
    }
    if (
      input.requiredCapability &&
      !this.hasCapability(input.ownerModuleId, input.requiredCapability)
    ) {
      throw new FrontendServiceError('FORBIDDEN', {
        moduleId: input.ownerModuleId,
        phase: 'command',
        path: `command.${input.id}`,
        message: `模块 ${input.ownerModuleId} 缺少声明能力 ${input.requiredCapability}`,
      })
    }

    const existing = this.#commands.get(input.id)
    if (existing && existing.ownerModuleId !== input.ownerModuleId && this.isModuleActive(existing.ownerModuleId)) {
      throw new FrontendServiceError('CONFLICT', {
        moduleId: input.ownerModuleId,
        phase: 'command',
        path: `command.${input.id}`,
        message: `命令 ${input.id} 已被活跃模块 ${existing.ownerModuleId} 占用`,
      })
    }

    const stored: StoredCommand = {
      id: input.id,
      ownerModuleId: input.ownerModuleId,
      requiredCapability: input.requiredCapability,
      allowDynamicCallers: input.allowDynamicCallers === true,
      handler: input.handler,
      fallbackHandler: input.fallbackHandler,
    }
    this.#commands.set(input.id, stored)
    this.#retiredFallbacks.delete(input.id)

    return {
      dispose: () => {
        if (this.#commands.get(input.id) === stored) {
          this.#commands.delete(input.id)
        }
      },
    }
  }

  async forwardCommand<T = unknown>(
    callerModuleId: string,
    commandId: string,
    args: readonly unknown[] = [],
    options?: {
      readonly fenceToken?: FenceToken
      readonly allowFallback?: boolean
    },
  ): Promise<CommandForwardResult<T>> {
    if (callerModuleId !== 'host') {
      const caller = this.#modules.get(callerModuleId)
      if (!caller || caller.state !== 'active') {
        return {
          ok: false,
          commandId,
          usedFallback: false,
          error: new FrontendServiceError('OWNER_INACTIVE', {
            moduleId: callerModuleId,
            phase: 'command',
            path: `forward.${commandId}`,
            message: `调用方模块 ${callerModuleId} 未激活或已停用`,
          }),
        }
      }
    }

    if (options?.fenceToken) {
      const decision = this.#fence.validateToken(options.fenceToken)
      if (!decision.accepted) {
        return {
          ok: false,
          commandId,
          usedFallback: false,
          error: new FrontendServiceError(decision.reason!, {
            moduleId: callerModuleId,
            phase: 'command',
            path: `forward.${commandId}`,
            message: decision.message ?? '命令调用围栏已失效',
          }),
        }
      }
    }

    let cmd = this.#commands.get(commandId)
    if (!cmd) {
      // Check if a registered (lazy) module declares trigger `command:<commandId>`
      for (const entry of this.#modules.values()) {
        if (
          entry.state === 'registered' &&
          entry.descriptor.activationTriggers?.includes(`command:${commandId}`)
        ) {
          await this.activateModule(entry.descriptor.id)
          cmd = this.#commands.get(commandId)
          break
        }
      }
    }

    if (!cmd) {
      const fallback = this.#retiredFallbacks.get(commandId)
      if (fallback && options?.allowFallback !== false) {
        const value = (await fallback(`命令 ${commandId} 所属模块已停用`, ...args)) as T
        return {
          ok: true,
          commandId,
          usedFallback: true,
          value,
        }
      }
      return {
        ok: false,
        commandId,
        usedFallback: false,
        error: new FrontendServiceError('COMMAND_UNAVAILABLE', {
          moduleId: callerModuleId,
          phase: 'command',
          path: `forward.${commandId}`,
          message: `命令 ${commandId} 不可用或所属模块已停用`,
        }),
      }
    }

    const caller = callerModuleId === 'host' ? undefined : this.#modules.get(callerModuleId)
    if (caller && caller.descriptor.boundary === 'dynamic' && !cmd.allowDynamicCallers) {
      return {
        ok: false,
        commandId,
        targetModuleId: cmd.ownerModuleId,
        usedFallback: false,
        error: new FrontendServiceError('FORBIDDEN', {
          moduleId: callerModuleId,
          phase: 'command',
          path: `forward.${commandId}`,
          message: `dynamic 子插件 ${callerModuleId} 无权转发内置命令 ${commandId}`,
        }),
      }
    }

    if (!this.isModuleActive(cmd.ownerModuleId)) {
      if (cmd.fallbackHandler && options?.allowFallback !== false) {
        const value = (await cmd.fallbackHandler(`模块 ${cmd.ownerModuleId} 当前未激活`, ...args)) as T
        return {
          ok: true,
          commandId,
          targetModuleId: cmd.ownerModuleId,
          usedFallback: true,
          value,
        }
      }
      return {
        ok: false,
        commandId,
        targetModuleId: cmd.ownerModuleId,
        usedFallback: false,
        error: new FrontendServiceError('COMMAND_UNAVAILABLE', {
          moduleId: cmd.ownerModuleId,
          phase: 'command',
          path: `forward.${commandId}`,
          message: `目标模块 ${cmd.ownerModuleId} 已停用`,
        }),
      }
    }

    try {
      const value = (await cmd.handler(...args)) as T
      return {
        ok: true,
        commandId,
        targetModuleId: cmd.ownerModuleId,
        usedFallback: false,
        value,
      }
    } catch (error) {
      return {
        ok: false,
        commandId,
        targetModuleId: cmd.ownerModuleId,
        usedFallback: false,
        error: new FrontendServiceError('COMMAND_UNAVAILABLE', {
          moduleId: cmd.ownerModuleId,
          phase: 'command',
          path: `forward.${commandId}`,
          message: `命令 ${commandId} 执行失败：${error instanceof Error ? error.message : String(error)}`,
          cause: error,
        }),
      }
    }
  }

  #snapshot(entry: RegisteredModule): ModuleRuntimeSnapshot {
    const id = entry.descriptor.id
    return Object.freeze({
      id,
      displayName: entry.descriptor.displayName ?? id,
      version: entry.descriptor.version,
      boundary: entry.descriptor.boundary,
      state: entry.state,
      enabled: entry.state !== 'disabled',
      dependencies: entry.descriptor.dependencies ?? Object.freeze({}),
      capabilities: entry.descriptor.capabilities,
      optionalCapabilities: entry.descriptor.optionalCapabilities ?? Object.freeze([]),
      grantedOptionalCapabilities: entry.descriptor.grantedOptionalCapabilities ?? Object.freeze([]),
      degradedOptionalCapabilities: entry.descriptor.degradedOptionalCapabilities ?? Object.freeze([]),
      activationTriggers: entry.descriptor.activationTriggers ?? Object.freeze([]),
      staticLimitations: entry.descriptor.staticLimitations ?? Object.freeze([]),
      activeListeners: this.#bus.getListenerCount(id),
      registeredCommands: [...this.#commands.values()].filter(c => c.ownerModuleId === id).length,
      registeredKeybindings: this.#keybindings.listByModule(id).length,
      activePanels: this.#bus.listPanels(id).length,
    })
  }
}
