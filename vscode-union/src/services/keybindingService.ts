import {
  FrontendServiceError,
  type DisposableHandle,
  type KeybindingContext,
  type KeybindingRegistrationInput,
  type KeyPressInput,
  type KeyResolutionResult,
} from './types.js'

export function normalizeKeyChord(input: string | KeyPressInput): string {
  if (typeof input === 'string') {
    const parts = input
      .toLowerCase()
      .split('+')
      .map(s => s.trim())
      .filter(Boolean)
    const mods = new Set<string>()
    let mainKey = ''
    for (const part of parts) {
      if (part === 'ctrl' || part === 'control') mods.add('ctrl')
      else if (part === 'meta' || part === 'cmd' || part === 'command') mods.add('meta')
      else if (part === 'alt' || part === 'option') mods.add('alt')
      else if (part === 'shift') mods.add('shift')
      else mainKey = part === ' ' ? 'space' : part === 'esc' ? 'escape' : part
    }
    const ordered = ['ctrl', 'meta', 'alt', 'shift'].filter(m => mods.has(m))
    return mainKey ? [...ordered, mainKey].join('+') : ordered.join('+')
  }

  const mods: string[] = []
  if (input.ctrl) mods.push('ctrl')
  if (input.meta) mods.push('meta')
  if (input.alt) mods.push('alt')
  if (input.shift) mods.push('shift')
  let key = (input.key || '').toLowerCase()
  if (key === ' ') key = 'space'
  else if (key === 'esc') key = 'escape'
  else if (input.code === 'NumpadEnter') key = 'enter'
  return [...mods, key].filter(Boolean).join('+')
}

interface StoredKeybinding extends KeybindingRegistrationInput {
  readonly normalizedKey: string
  readonly priority: number
  readonly seq: number
}

export class KeybindingPriorityService {
  readonly #bindings = new Map<string, StoredKeybinding>()
  readonly #isModuleActive: (moduleId: string) => boolean
  #seq = 1

  constructor(isModuleActive: (moduleId: string) => boolean = () => true) {
    this.#isModuleActive = isModuleActive
  }

  registerKeybinding(input: KeybindingRegistrationInput): DisposableHandle {
    if (!input.id || !input.ownerModuleId || !input.key || typeof input.handler !== 'function') {
      throw new FrontendServiceError('INVALID_INPUT', {
        moduleId: input.ownerModuleId,
        phase: 'keybinding',
        path: 'registerKeybinding',
        message: '快捷键注册缺少 id、ownerModuleId、key 或 handler',
      })
    }
    if (!this.#isModuleActive(input.ownerModuleId)) {
      throw new FrontendServiceError('OWNER_INACTIVE', {
        moduleId: input.ownerModuleId,
        phase: 'keybinding',
        path: `keybinding.${input.id}`,
        message: '停用或未激活模块禁止注册快捷键',
      })
    }
    if (this.#bindings.has(input.id)) {
      const existing = this.#bindings.get(input.id)!
      if (this.#isModuleActive(existing.ownerModuleId)) {
        throw new FrontendServiceError('CONFLICT', {
          moduleId: input.ownerModuleId,
          phase: 'keybinding',
          path: `keybinding.${input.id}`,
          message: `快捷键标识 ${input.id} 已被活跃模块 ${existing.ownerModuleId} 占用`,
        })
      }
    }

    const stored: StoredKeybinding = {
      ...input,
      normalizedKey: normalizeKeyChord(input.key),
      priority: input.priority ?? 0,
      seq: this.#seq++,
    }
    this.#bindings.set(input.id, stored)
    return {
      dispose: () => {
        if (this.#bindings.get(input.id) === stored) {
          this.#bindings.delete(input.id)
        }
      },
    }
  }

  listByModule(moduleId?: string): readonly KeybindingRegistrationInput[] {
    const out: KeybindingRegistrationInput[] = []
    for (const b of this.#bindings.values()) {
      if (!this.#isModuleActive(b.ownerModuleId)) continue
      if (moduleId && b.ownerModuleId !== moduleId) continue
      out.push(b)
    }
    return Object.freeze(out)
  }

  disposeByModule(moduleId: string): number {
    let removed = 0
    for (const [id, binding] of [...this.#bindings.entries()]) {
      if (binding.ownerModuleId === moduleId) {
        this.#bindings.delete(id)
        removed++
      }
    }
    return removed
  }

  #matchingBindings(
    chord: string,
    ctx: KeybindingContext,
    predicate?: (b: StoredKeybinding) => boolean,
  ): StoredKeybinding[] {
    const matches: StoredKeybinding[] = []
    for (const binding of this.#bindings.values()) {
      if (!this.#isModuleActive(binding.ownerModuleId)) continue
      if (binding.normalizedKey !== chord) continue
      if (predicate && !predicate(binding)) continue
      if (binding.when && !binding.when(ctx)) continue
      matches.push(binding)
    }
    matches.sort((a, b) => (b.priority - a.priority) || (b.seq - a.seq))
    return matches
  }

  async resolveKeyPress(
    ctx: KeybindingContext,
    press: KeyPressInput,
  ): Promise<KeyResolutionResult> {
    const chord = normalizeKeyChord(press)

    // Layer 1: IME composition always owns keystrokes.
    if (ctx.isComposing) {
      return {
        handled: false,
        layer: 'ime',
        reason: 'IME 组合输入期间放行原生按键，禁止快捷键劫持',
      }
    }

    // Layer 2: Terminal absolute isolation (matches UniKeys W5=2 guard).
    if (ctx.focusTarget === 'terminal') {
      return {
        handled: false,
        layer: 'terminal',
        reason: '终端聚焦时绝对隔离放行原生按键',
      }
    }

    // Layer 3: Text inputs, textareas, and contenteditable fields.
    if (
      ctx.focusTarget === 'input' ||
      ctx.focusTarget === 'textarea' ||
      ctx.focusTarget === 'contenteditable'
    ) {
      const safeBindings = this.#matchingBindings(chord, ctx, b => b.allowInInput === true)
      for (const binding of safeBindings) {
        const consumed = await binding.handler(ctx, press)
        if (consumed !== false) {
          return {
            handled: true,
            layer: 'input',
            bindingId: binding.id,
            ownerModuleId: binding.ownerModuleId,
            commandId: binding.commandId,
            reason: `输入框允许的控制快捷键 ${binding.id} 已命中`,
          }
        }
      }
      return {
        handled: false,
        layer: 'input',
        reason: '输入框聚焦时原生文本输入与光标键优先级高于全局及模态快捷键',
      }
    }

    // Layer 4: Table cell editing mode (capture Enter/Shift+Enter/Escape/Tab; preserve typing).
    if (ctx.focusTarget === 'table-cell-editing') {
      if (chord === 'enter' || chord === 'shift+enter') {
        return {
          handled: true,
          layer: 'table-cell-editing',
          action: 'table.commitCellAndExit',
          reason: '单元格编辑态捕获 Enter/Shift+Enter 提交并退出编辑',
        }
      }
      if (chord === 'escape') {
        return {
          handled: true,
          layer: 'table-cell-editing',
          action: 'table.discardCellAndExit',
          reason: '单元格编辑态捕获 Escape 放弃草稿并退出编辑',
        }
      }
      if (chord === 'tab' || chord === 'shift+tab') {
        return {
          handled: true,
          layer: 'table-cell-editing',
          action: chord === 'shift+tab' ? 'table.commitCellAndPrev' : 'table.commitCellAndNext',
          reason: '单元格编辑态捕获 Tab/Shift+Tab 提交并跳转相邻单元格',
        }
      }

      const cellAllowed = this.#matchingBindings(chord, ctx, b => b.allowInTableEditing === true)
      for (const binding of cellAllowed) {
        const consumed = await binding.handler(ctx, press)
        if (consumed !== false) {
          return {
            handled: true,
            layer: 'table-cell-editing',
            bindingId: binding.id,
            ownerModuleId: binding.ownerModuleId,
            commandId: binding.commandId,
            reason: `单元格编辑态允许的快捷键 ${binding.id} 已命中`,
          }
        }
      }

      return {
        handled: false,
        layer: 'table-cell-editing',
        reason: '单元格编辑态保留字符输入与句内光标控制，不被模态快捷键劫持',
      }
    }

    // Layer 5: Table cell navigation mode.
    if (ctx.focusTarget === 'table-cell-nav') {
      const navActions: Record<string, string> = {
        enter: 'table.enterCellEdit',
        f2: 'table.enterCellEdit',
        space: 'table.enterCellEdit',
        arrowup: 'table.moveUp',
        arrowdown: 'table.moveDown',
        arrowleft: 'table.moveLeft',
        arrowright: 'table.moveRight',
        h: 'table.moveLeft',
        j: 'table.moveDown',
        k: 'table.moveUp',
        l: 'table.moveRight',
        tab: 'table.moveNext',
        'shift+tab': 'table.movePrev',
      }
      if (Object.hasOwn(navActions, chord)) {
        return {
          handled: true,
          layer: 'table-cell-nav',
          action: navActions[chord],
          reason: `表格导航态优先响应 ${chord}`,
        }
      }
    }

    // Layer 6: Module-scoped & modal bindings.
    const candidates = this.#matchingBindings(chord, ctx)
    for (const binding of candidates) {
      const consumed = await binding.handler(ctx, press)
      if (consumed !== false) {
        return {
          handled: true,
          layer: 'module',
          bindingId: binding.id,
          ownerModuleId: binding.ownerModuleId,
          commandId: binding.commandId,
          reason: `模块快捷键 ${binding.id} 已消费`,
        }
      }
    }

    return {
      handled: false,
      layer: 'passthrough',
      reason: '未命中活跃快捷键，透传默认行为',
    }
  }
}
