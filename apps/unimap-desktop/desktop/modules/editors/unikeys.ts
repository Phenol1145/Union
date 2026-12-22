import type { SubpluginApi, SubpluginModule } from '../../adapters/types'
import { UnikeysEngine, type FeedOutcome, type ModeEvent } from '../../../../../src/services/unikeys/engine'
import { analyzeConfig, hasErrors, type FsmDiagnostic } from '../../../../../src/services/unikeys/safety'
import {
  normalizeKeyToken,
  parseUnikeysConfig,
  type BuiltinMode,
  type UnikeysActionStep,
  type UnikeysConfig,
  type UnikeysModeDef,
} from '../../../../../src/services/unikeys/schema'
import { createEditorsHostBridge, sanitizeEditorError, type EditorsHostBridge } from './shared'

export type UniKeysProfileId = 'arrows' | 'jk' | 'off'

export type UniKeysFocusTarget =
  | 'ime'
  | 'terminal'
  | 'input'
  | 'textarea'
  | 'contenteditable'
  | 'table-cell-editing'
  | 'table-cell-nav'
  | 'canvas'
  | 'document'
  | 'workbench'

export interface UniKeysFocusContext {
  readonly focusTarget: UniKeysFocusTarget
  readonly isComposing?: boolean
  readonly builtinMode?: BuiltinMode
  readonly modalOpen?: boolean
}

export interface UniKeysKeyPress {
  readonly key: string
  readonly code?: string
  readonly ctrl?: boolean
  readonly meta?: boolean
  readonly alt?: boolean
  readonly shift?: boolean
  readonly repeat?: boolean
}

export interface UniKeysArbitrationResult {
  readonly handled: boolean
  readonly layer:
    | 'disabled'
    | 'ime'
    | 'terminal'
    | 'input'
    | 'table-cell-editing'
    | 'table-cell-nav'
    | 'fsm'
    | 'profile'
    | 'passthrough'
  readonly action?: string
  readonly modeId?: string | null
  readonly stateId?: string | null
  readonly reason: string
}

export interface UniKeysProfileMeta {
  readonly id: UniKeysProfileId
  readonly label: string
  readonly description: string
  readonly bindings: Readonly<Record<string, string>>
}

export const UNIKEYS_PROFILES: readonly UniKeysProfileMeta[] = Object.freeze([
  Object.freeze({
    id: 'arrows',
    label: '方向键导航 (Arrows)',
    description: '使用方向键进行画布/表格焦点移动，Enter 选中或进入编辑，不劫持文本输入。',
    bindings: Object.freeze({
      ArrowUp: 'cursor.prev',
      ArrowDown: 'cursor.next',
      ArrowLeft: 'cursor.parent',
      ArrowRight: 'cursor.child',
      Enter: 'edit.begin',
    }),
  }),
  Object.freeze({
    id: 'jk',
    label: '双键序列导航 (J / K)',
    description: '仅在非输入焦点下启用 h/j/k/l 与自定义序列模式，文本输入框与表格编辑态自动放行。',
    bindings: Object.freeze({
      k: 'cursor.prev',
      j: 'cursor.next',
      h: 'cursor.parent',
      l: 'cursor.child',
      Enter: 'edit.begin',
    }),
  }),
  Object.freeze({
    id: 'off',
    label: '停用绑定 (Passthrough)',
    description: '完全释放 UniKeys 快捷导航，仅保留浏览器/工作台原生按键行为。',
    bindings: Object.freeze({}),
  }),
])

export interface UniKeysSnapshot {
  readonly enabled: boolean
  readonly disposed: boolean
  readonly workspaceId: string
  readonly profile: UniKeysProfileId
  readonly activeModeId: string | null
  readonly activeStateId: string | null
  readonly hints: readonly { readonly key: string; readonly label: string }[]
  readonly modeCount: number
  readonly diagnostics: readonly FsmDiagnostic[]
  readonly executedActions: readonly string[]
  readonly lastOutcome: string
}

const STORAGE_KEY_PROFILE = 'unikeys.profile.v1'
const STORAGE_KEY_MODES = 'unikeys.modes.v1'

const ALLOW_IN_INPUT_CHORDS = new Set(['ctrl+k', 'meta+k'])

function normalizeChord(press: UniKeysKeyPress): string {
  const mods: string[] = []
  if (press.ctrl) mods.push('ctrl')
  if (press.meta) mods.push('meta')
  if (press.alt) mods.push('alt')
  if (press.shift) mods.push('shift')
  let key = (press.key || '').trim()
  if (key === ' ') key = 'Space'
  else if (key === 'Esc') key = 'Escape'
  else if (press.code === 'NumpadEnter') key = 'Enter'
  const lowerKey = key.toLowerCase()
  return [...mods, lowerKey].filter(Boolean).join('+')
}

function toFsmToken(press: UniKeysKeyPress): string | null {
  if (press.alt || press.meta) return null
  if (press.ctrl) {
    return normalizeKeyToken(`Ctrl+${press.key}`)
  }
  return normalizeKeyToken(press.key)
}

export class UniKeysWorkbenchService {
  private profile: UniKeysProfileId = 'arrows'
  private modes: UnikeysModeDef[] = []
  private diagnosticsList: FsmDiagnostic[] = []
  private executedActions: string[] = []
  private lastOutcome = 'ready'
  private enabled = true
  private disposed = false
  private engine: UnikeysEngine | null = null
  private listeners = new Set<(snap: UniKeysSnapshot) => void>()
  private bridge: EditorsHostBridge | null = null
  private commandHandler: ((commandId: string, press: UniKeysKeyPress) => boolean | void) | null = null
  private readonly fallbackStore = new Map<string, string>()

  constructor(options: {
    bridge?: EditorsHostBridge
    initialProfile?: UniKeysProfileId
    onAction?: (commandId: string, press: UniKeysKeyPress) => boolean | void
  } = {}) {
    this.bridge = options.bridge ?? null
    this.commandHandler = options.onAction ?? null
    this.engine = this.buildEngine()
    this.restoreFromStorage()
    if (options.initialProfile) {
      this.profile = options.initialProfile
      this.persistProfile()
    }
  }

  private buildEngine(): UnikeysEngine {
    return new UnikeysEngine(
      {
        exec: (step: UnikeysActionStep) => {
          if (!this.enabled || this.disposed) return
          const label = step.args && Object.keys(step.args).length > 0
            ? `${step.op}(${JSON.stringify(step.args)})`
            : step.op
          this.executedActions.push(label)
          if (this.executedActions.length > 50) {
            this.executedActions.shift()
          }
          this.commandHandler?.(step.op, { key: '' })
        },
        enterBuiltin: (mode: BuiltinMode) => {
          this.lastOutcome = `exit->${mode}`
        },
      },
      this.modes,
      {
        onEvent: (ev: ModeEvent) => {
          this.lastOutcome = `${ev.type}:${ev.mode}${ev.state ? `@${ev.state}` : ''}`
          this.notifyListeners()
        },
      },
    )
  }

  private getWorkspaceId(): string {
    return this.bridge?.workspaceId ?? 'ws-local-default'
  }

  private readStorage(key: string): string | null {
    if (this.bridge) {
      return this.bridge.storageLike.getItem(key)
    }
    return this.fallbackStore.get(`${this.getWorkspaceId()}::${key}`) ?? null
  }

  private writeStorage(key: string, val: string): void {
    if (this.bridge) {
      this.bridge.storageLike.setItem(key, val)
      return
    }
    this.fallbackStore.set(`${this.getWorkspaceId()}::${key}`, val)
  }

  private restoreFromStorage(): void {
    const savedProfile = this.readStorage(STORAGE_KEY_PROFILE)
    if (savedProfile === 'arrows' || savedProfile === 'jk' || savedProfile === 'off') {
      this.profile = savedProfile
    }
    const savedModes = this.readStorage(STORAGE_KEY_MODES)
    if (savedModes) {
      try {
        const parsed = parseUnikeysConfig(JSON.parse(savedModes) as UnikeysConfig)
        if (parsed.issues.length === 0 && parsed.config.modes) {
          this.applyModes(parsed.config.modes, false)
        }
      } catch {
        // ignore invalid cached modes
      }
    }
  }

  private persistProfile(): void {
    this.writeStorage(STORAGE_KEY_PROFILE, this.profile)
  }

  public setProfile(profile: UniKeysProfileId): UniKeysSnapshot {
    this.assertActive()
    this.profile = profile
    if (profile === 'off') {
      this.engine?.exit('profile-off')
    }
    this.persistProfile()
    this.lastOutcome = `profile:${profile}`
    this.notifyListeners()
    return this.getSnapshot()
  }

  public applyModes(rawModes: UnikeysModeDef[], persist = true): {
    readonly ok: boolean
    readonly diagnostics: readonly FsmDiagnostic[]
    readonly brokenModeIds: readonly string[]
  } {
    this.assertActive()
    const engine = this.engine ?? (this.engine = this.buildEngine())
    const diagMap = analyzeConfig({ version: 1, modes: rawModes })
    const allDiags: FsmDiagnostic[] = []
    const brokenModeIds: string[] = []
    for (const [modeId, diags] of diagMap.entries()) {
      allDiags.push(...diags)
      if (hasErrors(diags)) brokenModeIds.push(modeId)
    }

    const validModes = rawModes.filter(m => !brokenModeIds.includes(m.id))
    engine.replaceModes(validModes)
    this.modes = validModes
    this.diagnosticsList = allDiags
    if (persist) {
      this.writeStorage(STORAGE_KEY_MODES, JSON.stringify({ version: 1, modes: validModes }))
    }
    this.lastOutcome = `modes:${validModes.length}`
    this.notifyListeners()
    return {
      ok: brokenModeIds.length === 0,
      diagnostics: Object.freeze(allDiags),
      brokenModeIds: Object.freeze(brokenModeIds),
    }
  }

  public startMode(modeId: string, from: BuiltinMode = 'layout'): boolean {
    this.assertActive()
    if (this.profile === 'off') return false
    const ok = this.engine?.start(modeId, from) ?? false
    this.notifyListeners()
    return ok
  }

  public exitActiveMode(reason = 'manual'): void {
    this.engine?.exit(reason)
    this.notifyListeners()
  }

  /**
   * 焦点优先级仲裁：
   * 1) 模块停用/profile=off -> 彻底放行，零劫持
   * 2) IME / terminal -> 绝对放行
   * 3) input / textarea / contenteditable -> 放行打字与光标键，仅允许白名单全局控制键
   * 4) table-cell-editing -> 仅处理 Enter/Shift+Enter/Escape/Tab 提交或取消，不劫持字符/单键
   * 5) table-cell-nav -> 优先处理单元格导航键
   * 6) canvas/document/workbench -> 评估 UniKeys FSM 模式与当前 profile 键位
   */
  public dispatchKey(ctx: UniKeysFocusContext, press: UniKeysKeyPress): UniKeysArbitrationResult {
    if (this.disposed || !this.enabled || this.profile === 'off') {
      return {
        handled: false,
        layer: 'disabled',
        reason: this.disposed || !this.enabled
          ? 'UniKeys 已停用，按键路由已清理并完全放行'
          : 'UniKeys 当前处于停用绑定 (off) 模式，完全放行',
      }
    }

    if (ctx.isComposing || ctx.focusTarget === 'ime') {
      return {
        handled: false,
        layer: 'ime',
        reason: 'IME 组合输入期间绝对放行原生按键',
      }
    }

    if (ctx.focusTarget === 'terminal') {
      return {
        handled: false,
        layer: 'terminal',
        reason: '终端焦点期间绝对隔离放行原生按键',
      }
    }

    const chord = normalizeChord(press)

    if (
      ctx.focusTarget === 'input' ||
      ctx.focusTarget === 'textarea' ||
      ctx.focusTarget === 'contenteditable'
    ) {
      if (ALLOW_IN_INPUT_CHORDS.has(chord)) {
        const action = 'workbench.commandPalette'
        this.executedActions.push(action)
        this.commandHandler?.(action, press)
        this.notifyListeners()
        return {
          handled: true,
          layer: 'input',
          action,
          reason: `输入焦点放行文本编辑，仅命中白名单控制键 ${chord}`,
        }
      }
      return {
        handled: false,
        layer: 'input',
        reason: '文本输入/编辑区域焦点下禁止 UniKeys 快捷键或单键模式劫持',
      }
    }

    if (ctx.focusTarget === 'table-cell-editing') {
      if (chord === 'enter' || chord === 'shift+enter') {
        const action = 'table.commitCellAndExit'
        this.executedActions.push(action)
        this.notifyListeners()
        return {
          handled: true,
          layer: 'table-cell-editing',
          action,
          reason: '表格单元格编辑态捕获 Enter/Shift+Enter 提交并退出编辑',
        }
      }
      if (chord === 'escape') {
        const action = 'table.discardCellAndExit'
        this.executedActions.push(action)
        this.notifyListeners()
        return {
          handled: true,
          layer: 'table-cell-editing',
          action,
          reason: '表格单元格编辑态捕获 Escape 放弃修改并退出编辑',
        }
      }
      if (chord === 'tab' || chord === 'shift+tab') {
        const action = chord === 'shift+tab' ? 'table.commitCellAndPrev' : 'table.commitCellAndNext'
        this.executedActions.push(action)
        this.notifyListeners()
        return {
          handled: true,
          layer: 'table-cell-editing',
          action,
          reason: '表格单元格编辑态捕获 Tab/Shift+Tab 提交并切换单元格',
        }
      }
      return {
        handled: false,
        layer: 'table-cell-editing',
        reason: '表格单元格编辑态放行字符与光标键，不被 UniKeys 劫持',
      }
    }

    if (ctx.focusTarget === 'table-cell-nav') {
      const tableNavMap: Record<string, string> = {
        enter: 'table.enterCellEdit',
        f2: 'table.enterCellEdit',
        arrowup: 'table.moveUp',
        arrowdown: 'table.moveDown',
        arrowleft: 'table.moveLeft',
        arrowright: 'table.moveRight',
        tab: 'table.moveNext',
        'shift+tab': 'table.movePrev',
      }
      if (Object.prototype.hasOwnProperty.call(tableNavMap, chord)) {
        const action = tableNavMap[chord]!
        this.executedActions.push(action)
        this.notifyListeners()
        return {
          handled: true,
          layer: 'table-cell-nav',
          action,
          reason: `表格导航态响应 ${chord}`,
        }
      }
    }

    // Check active FSM mode or FSM entry trigger
    const token = toFsmToken(press)
    const engine = this.engine
    if (engine && token) {
      if (engine.activeModeId) {
        const outcome: FeedOutcome = engine.feed(token)
        this.notifyListeners()
        if (outcome.kind === 'transition') {
          return {
            handled: true,
            layer: 'fsm',
            action: outcome.actions.map(a => a.op).join('+') || `fsm:${outcome.to}`,
            modeId: engine.activeModeId,
            stateId: engine.activeState,
            reason: `UniKeys 模式流转 ${outcome.from} -> ${outcome.to}`,
          }
        }
        if (outcome.kind === 'escape-reset' || outcome.kind === 'escape-exit') {
          return {
            handled: true,
            layer: 'fsm',
            action: outcome.kind,
            modeId: engine.activeModeId,
            stateId: engine.activeState,
            reason: outcome.kind === 'escape-exit' ? 'Escape 退出自定义模式' : 'Escape 重置回入口状态',
          }
        }
      } else if (!ctx.modalOpen) {
        const builtin: BuiltinMode = ctx.builtinMode ?? 'layout'
        const matchedMode = engine.matchEntry(builtin, token)
        if (matchedMode && engine.start(matchedMode, builtin)) {
          this.notifyListeners()
          return {
            handled: true,
            layer: 'fsm',
            action: `mode.enter:${matchedMode}`,
            modeId: engine.activeModeId,
            stateId: engine.activeState,
            reason: `进入自定义按键模式 ${matchedMode}`,
          }
        }
      }
    }

    // Profile keymap lookup (ignore repeat/modifiers except plain keys)
    if (!press.ctrl && !press.meta && !press.alt && !press.shift && !press.repeat && !ctx.modalOpen) {
      const activeProfile = UNIKEYS_PROFILES.find(p => p.id === this.profile)
      if (activeProfile) {
        const action = activeProfile.bindings[press.key]
        if (action) {
          this.executedActions.push(action)
          this.commandHandler?.(action, press)
          this.notifyListeners()
          return {
            handled: true,
            layer: 'profile',
            action,
            reason: `命中 UniKeys (${this.profile}) 映射 ${press.key} -> ${action}`,
          }
        }
      }
    }

    return {
      handled: false,
      layer: 'passthrough',
      reason: '未命中活跃 UniKeys 映射，透传默认行为',
    }
  }

  public getSnapshot(): UniKeysSnapshot {
    return Object.freeze({
      enabled: this.enabled,
      disposed: this.disposed,
      workspaceId: this.getWorkspaceId(),
      profile: this.profile,
      activeModeId: this.engine?.activeModeId ?? null,
      activeStateId: this.engine?.activeState ?? null,
      hints: Object.freeze([...(this.engine?.hints() ?? [])]),
      modeCount: this.modes.length,
      diagnostics: Object.freeze([...this.diagnosticsList]),
      executedActions: Object.freeze([...this.executedActions]),
      lastOutcome: this.lastOutcome,
    })
  }

  public subscribe(listener: (snap: UniKeysSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notifyListeners(): void {
    const snap = this.getSnapshot()
    for (const fn of this.listeners) {
      try {
        fn(snap)
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private assertActive(): void {
    if (this.disposed || !this.enabled) {
      throw new Error('UniKeys 模块已停用或已释放，拒绝继续执行状态修改')
    }
  }

  public dispose(): void {
    if (this.disposed) return
    this.enabled = false
    this.disposed = true
    this.engine?.exit('module-disabled')
    this.engine = null
    this.commandHandler = null
    this.listeners.clear()
    this.lastOutcome = 'disposed'
  }
}

export function createUniKeysModule(
  fallbackStorageMap: Map<string, string> = new Map(),
): SubpluginModule {
  return {
    setup(api: SubpluginApi) {
      const bridge = createEditorsHostBridge(api, 'unikeys', fallbackStorageMap)
      const service = new UniKeysWorkbenchService({ bridge })

      api.onDispose(() => {
        service.dispose()
      })

      api.registerContribution('command', 'unikeys.open', () => {
        return {
          moduleId: 'unikeys',
          surface: 'adapter-slot',
          state: service.getSnapshot(),
        }
      })

      api.registerContribution('command', 'unikeys.setProfile', (profile: unknown) => {
        if (profile !== 'arrows' && profile !== 'jk' && profile !== 'off') {
          throw new Error('无效的 UniKeys 按键方案')
        }
        return service.setProfile(profile)
      })

      api.registerContribution('command', 'unikeys.dispatchKey', (ctx: unknown, press: unknown) => {
        return service.dispatchKey(ctx as UniKeysFocusContext, press as UniKeysKeyPress)
      })

      api.registerContribution('command', 'unikeys.loadModes', (rawModes: unknown) => {
        try {
          return service.applyModes(Array.isArray(rawModes) ? (rawModes as UnikeysModeDef[]) : [])
        } catch (err) {
          throw new Error(sanitizeEditorError(err, '加载 UniKeys 自定义模式失败'))
        }
      })

      api.registerContribution('command', 'unikeys.getState', () => service.getSnapshot())

      api.registerContribution('view', 'unikeys.main', () => ({
        moduleId: 'unikeys',
        extensionId: 'union.unikeys',
        profiles: UNIKEYS_PROFILES,
        snapshot: service.getSnapshot(),
      }))
    },
  }
}
