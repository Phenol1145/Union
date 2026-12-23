import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { resolveConfinedResourcePath, type SubpluginApi } from '@uni/subplugin-sdk'
import {
  BUILTIN_PRESETS,
  type ShortcutItem,
  type ShortcutProfile,
} from '../../../vscode-unikeys/src/shortcuts/types'
import {
  applyProfileToVSCode,
  cleanUnikeysFromVSCode,
  detectKeybindingConflicts,
  loadShortcutsStore,
  resolveProjectShortcutsPath,
  restoreBackup,
  saveProfileToStore,
} from '../../../vscode-unikeys/src/shortcuts/storage'
import { SequenceEngine } from '../../../vscode-unikeys/src/engine'
import {
  HintStateMachine,
  assignHintCodes,
  scanVisibleAnchors,
} from '../../../vscode-unikeys/src/hint/hintEngine'
import {
  INITIAL_VECTOR_STATE,
  getFocusedDimension,
  getVectorHash,
  normalizeVector,
  parseVectorHash,
  type VectorState,
  type WindowDimension,
} from '../../../vscode-unikeys/src/vectorMath'
import type {
  DisposableHandle,
  FocusSnapshot,
  KeyPressInput,
  KeyResolutionResult,
  KeybindingContext,
  KeybindingRegistrationInput,
} from '../services/types.js'
import type {
  ManifestModuleRegistryEntry,
  VscodeWebviewPanelLike,
} from '../host/types.js'

export const moduleId = 'unikeys'
export const canonicalId = 'union.unikeys'

export const UNIKEYS_TRANSIENT_STATE_NOTICE =
  'UniKeys 当前编辑模式（Normal/Insert）、按键序列缓冲与 Hint 跳转覆盖层均为会话内临时状态，窗口重启后将重置为默认状态；已保存的快捷键方案文件保持不变。'

interface VscodeUiHostFacade {
  forwardNavigation(id: string): Promise<unknown>
  getModuleMetadata(moduleId: string): {
    readonly registry: ManifestModuleRegistryEntry
    readonly viewTypes: Readonly<Record<string, 'tree' | 'webview'>>
  }
  openSkeletonPanel(opts: {
    readonly moduleId: string
    readonly viewType: string
    readonly title: string
    readonly html: string
  }): VscodeWebviewPanelLike
  showNotification(message: string): Promise<void>
}

interface ContextBusFacade {
  getActiveWorkspace(): { readonly workspaceId: string; readonly workspaceRoot?: string } | undefined
  getActiveFocus(): FocusSnapshot
  subscribeFocus(moduleId: string, fn: (focus: FocusSnapshot) => void): DisposableHandle
}

interface KeybindingsFacade {
  registerKeybinding(input: KeybindingRegistrationInput): DisposableHandle
  resolveKeyPress(ctx: KeybindingContext, press: KeyPressInput): Promise<KeyResolutionResult>
}

function getVscodeApi(): typeof import('vscode') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('vscode') as typeof import('vscode')
  } catch {
    return null
  }
}

function escapeHtml(text: string): string {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function sanitizeWorkspaceSegment(wsId: string): string {
  return (wsId || 'default').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 48) || 'default'
}

export function resolveIsolatedKeybindingsFile(
  workspaceId: string,
  explicitPath?: string,
): string {
  if (explicitPath && explicitPath.trim()) {
    return path.resolve(explicitPath.trim())
  }
  const envPath = process.env.UNI_KEYBINDINGS_PATH?.trim()
  if (envPath) return path.resolve(envPath)
  const stateDir = process.env.UNI_STATE_DIR?.trim()
  if (stateDir) {
    return path.join(path.resolve(stateDir), 'unikeys', sanitizeWorkspaceSegment(workspaceId), 'keybindings.json')
  }
  return path.join(os.tmpdir(), 'union-unikeys-isolated', sanitizeWorkspaceSegment(workspaceId), 'keybindings.json')
}

export async function setup(api: SubpluginApi): Promise<void> {
  const ui = api.hostService<VscodeUiHostFacade>('union.vscodeUi')
  const bus = api.hostService<ContextBusFacade>('union.contextBus')
  const keybindingsSvc = api.hostService<KeybindingsFacade>('union.keybindings')
  const vscodeApi = getVscodeApi()
  const { registry } = ui.getModuleMetadata(moduleId)

  let disposed = false
  let editorMode: 'normal' | 'insert' = 'normal'
  let vectorState: VectorState = { ...INITIAL_VECTOR_STATE }
  let hintActive = false
  let hintMachine: HintStateMachine | null = null
  let activeFocusSnapshot: FocusSnapshot = bus.getActiveFocus()
  let lastAction: {
    readonly command: string
    readonly key?: string
    readonly focusTarget?: string
    readonly targetPanelId?: string
    readonly targetDocKey?: string
    readonly at: number
  } | null = null

  const ws = bus.getActiveWorkspace()
  const workspaceId = ws?.workspaceId || 'empty-window'
  const workspaceRoot = ws?.workspaceRoot
  let currentKeybindingsPath = resolveIsolatedKeybindingsFile(workspaceId)

  const sequenceEngine = new SequenceEngine([
    { keys: 'k k', command: 'workbench.action.showCommands', label: '命令面板' },
    { keys: 'f f', command: 'workbench.action.quickOpen', label: '快速打开' },
    { keys: 'w w', command: 'workbench.action.closeActiveEditor', label: '关闭编辑器' },
    { keys: 'u o', command: 'unimap.open', label: '打开 UniMap 面板' },
    { keys: 'h', command: 'unikeys.browse.left', label: '向左穿梭视窗' },
    { keys: 'l', command: 'unikeys.browse.right', label: '向右穿梭视窗' },
    { keys: 'j', command: 'unikeys.browse.down', label: '向下跳到终端' },
    { keys: 'k', command: 'unikeys.browse.up', label: '向上回到代码' },
  ])

  const keybindingHandles: DisposableHandle[] = []
  const openPanels = new Set<VscodeWebviewPanelLike>()
  const disposables: DisposableHandle[] = []

  const syncModeContext = async () => {
    if (vscodeApi?.commands?.executeCommand) {
      await Promise.resolve(vscodeApi.commands.executeCommand('setContext', 'unikeys.mode', editorMode)).catch(() => {})
      await Promise.resolve(vscodeApi.commands.executeCommand('setContext', 'unikeys.hintModeActive', hintActive)).catch(() => {})
      await Promise.resolve(vscodeApi.commands.executeCommand('setContext', 'unikeys.active', sequenceEngine.capturing)).catch(() => {})
    }
  }

  const setEditorMode = (next: 'normal' | 'insert') => {
    editorMode = next
    void syncModeContext()
  }

  const ensureKeybindingsRegistered = (): void => {
    if (disposed || keybindingHandles.length > 0) return

    const bindings: KeybindingRegistrationInput[] = [
      {
        id: 'unikeys.enterInsert',
        ownerModuleId: api.id,
        key: 'i',
        priority: 50,
        allowInInput: false,
        allowInTableEditing: false,
        commandId: 'unikeys.enterInsertMode',
        when: (ctx) =>
          ctx.unikeysMode === 'normal' &&
          (ctx.focusTarget === 'editor' || ctx.focusTarget === 'webview-canvas'),
        handler: (ctx) => {
          setEditorMode('insert')
          lastAction = {
            command: 'unikeys.enterInsertMode',
            key: 'i',
            focusTarget: ctx.focusTarget,
            targetPanelId: ctx.panelId ?? activeFocusSnapshot.panelId,
            targetDocKey: ctx.docKey ?? activeFocusSnapshot.docKey,
            at: Date.now(),
          }
          return true
        },
      },
      {
        id: 'unikeys.enterNormal',
        ownerModuleId: api.id,
        key: 'escape',
        priority: 50,
        allowInInput: false,
        allowInTableEditing: false,
        commandId: 'unikeys.enterNormalMode',
        when: (ctx) =>
          ctx.unikeysMode === 'insert' &&
          (ctx.focusTarget === 'editor' || ctx.focusTarget === 'webview-canvas'),
        handler: (ctx) => {
          setEditorMode('normal')
          lastAction = {
            command: 'unikeys.enterNormalMode',
            key: 'escape',
            focusTarget: ctx.focusTarget,
            targetPanelId: ctx.panelId ?? activeFocusSnapshot.panelId,
            targetDocKey: ctx.docKey ?? activeFocusSnapshot.docKey,
            at: Date.now(),
          }
          return true
        },
      },
      {
        id: 'unikeys.navDown',
        ownerModuleId: api.id,
        key: 'j',
        priority: 40,
        allowInInput: false,
        allowInTableEditing: false,
        commandId: 'unikeys.sidebarNavDown',
        when: (ctx) =>
          ctx.unikeysMode === 'normal' &&
          (ctx.focusTarget === 'editor' || ctx.focusTarget === 'sidebar'),
        handler: (ctx) => {
          const cmd = ctx.focusTarget === 'sidebar' ? 'unikeys.sidebarNavDown' : 'unikeys.browse.down'
          lastAction = {
            command: cmd,
            key: 'j',
            focusTarget: ctx.focusTarget,
            targetPanelId: ctx.panelId ?? activeFocusSnapshot.panelId,
            targetDocKey: ctx.docKey ?? activeFocusSnapshot.docKey,
            at: Date.now(),
          }
          return true
        },
      },
      {
        id: 'unikeys.navUp',
        ownerModuleId: api.id,
        key: 'k',
        priority: 40,
        allowInInput: false,
        allowInTableEditing: false,
        commandId: 'unikeys.sidebarNavUp',
        when: (ctx) =>
          ctx.unikeysMode === 'normal' &&
          (ctx.focusTarget === 'editor' || ctx.focusTarget === 'sidebar'),
        handler: (ctx) => {
          const cmd = ctx.focusTarget === 'sidebar' ? 'unikeys.sidebarNavUp' : 'unikeys.browse.up'
          lastAction = {
            command: cmd,
            key: 'k',
            focusTarget: ctx.focusTarget,
            targetPanelId: ctx.panelId ?? activeFocusSnapshot.panelId,
            targetDocKey: ctx.docKey ?? activeFocusSnapshot.docKey,
            at: Date.now(),
          }
          return true
        },
      },
      {
        id: 'unikeys.navLeft',
        ownerModuleId: api.id,
        key: 'h',
        priority: 40,
        allowInInput: false,
        allowInTableEditing: false,
        commandId: 'unikeys.browse.left',
        when: (ctx) =>
          ctx.unikeysMode === 'normal' &&
          (ctx.focusTarget === 'editor' || ctx.focusTarget === 'sidebar'),
        handler: (ctx) => {
          lastAction = {
            command: 'unikeys.browse.left',
            key: 'h',
            focusTarget: ctx.focusTarget,
            targetPanelId: ctx.panelId ?? activeFocusSnapshot.panelId,
            targetDocKey: ctx.docKey ?? activeFocusSnapshot.docKey,
            at: Date.now(),
          }
          return true
        },
      },
      {
        id: 'unikeys.navRight',
        ownerModuleId: api.id,
        key: 'l',
        priority: 40,
        allowInInput: false,
        allowInTableEditing: false,
        commandId: 'unikeys.browse.right',
        when: (ctx) =>
          ctx.unikeysMode === 'normal' &&
          (ctx.focusTarget === 'editor' || ctx.focusTarget === 'sidebar'),
        handler: (ctx) => {
          lastAction = {
            command: 'unikeys.browse.right',
            key: 'l',
            focusTarget: ctx.focusTarget,
            targetPanelId: ctx.panelId ?? activeFocusSnapshot.panelId,
            targetDocKey: ctx.docKey ?? activeFocusSnapshot.docKey,
            at: Date.now(),
          }
          return true
        },
      },
      {
        id: 'unikeys.hintJump',
        ownerModuleId: api.id,
        key: 'alt+j',
        priority: 45,
        allowInInput: false,
        allowInTableEditing: false,
        commandId: 'unikeys.hintJump',
        when: (ctx) => ctx.unikeysMode !== 'disabled' && ctx.focusTarget === 'editor',
        handler: (ctx) => {
          hintActive = true
          lastAction = {
            command: 'unikeys.hintJump',
            key: 'alt+j',
            focusTarget: ctx.focusTarget,
            targetPanelId: ctx.panelId ?? activeFocusSnapshot.panelId,
            targetDocKey: ctx.docKey ?? activeFocusSnapshot.docKey,
            at: Date.now(),
          }
          return true
        },
      },
      {
        id: 'unikeys.leader',
        ownerModuleId: api.id,
        key: 'alt+u',
        priority: 45,
        allowInInput: false,
        allowInTableEditing: false,
        commandId: 'unikeys.leader',
        when: (ctx) =>
          ctx.unikeysMode !== 'disabled' &&
          (ctx.focusTarget === 'editor' || ctx.focusTarget === 'webview-canvas'),
        handler: (ctx) => {
          lastAction = {
            command: 'unikeys.leader',
            key: 'alt+u',
            focusTarget: ctx.focusTarget,
            targetPanelId: ctx.panelId ?? activeFocusSnapshot.panelId,
            targetDocKey: ctx.docKey ?? activeFocusSnapshot.docKey,
            at: Date.now(),
          }
          return true
        },
      },
    ]

    for (const binding of bindings) {
      try {
        keybindingHandles.push(keybindingsSvc.registerKeybinding(binding))
      } catch {
        // Ignore if moduleRegistry has not transitioned to active yet; retried lazily on next dispatch.
        for (const h of keybindingHandles.splice(0)) h.dispose()
        break
      }
    }
  }

  queueMicrotask(() => {
    if (!disposed) {
      ensureKeybindingsRegistered()
    }
  })

  disposables.push(
    bus.subscribeFocus(api.id, (focus) => {
      activeFocusSnapshot = focus
      if (focus.unikeysMode === 'normal' || focus.unikeysMode === 'insert') {
        editorMode = focus.unikeysMode
      }
    }),
  )

  api.onDispose(() => {
    disposed = true
    hintActive = false
    hintMachine = null
    sequenceEngine.reset()
    editorMode = 'insert'
    for (const h of keybindingHandles.splice(0)) {
      try {
        h.dispose()
      } catch {
        // ignore
      }
    }
    for (const d of disposables.splice(0)) {
      try {
        d.dispose()
      } catch {
        // ignore
      }
    }
    for (const panel of openPanels) {
      try {
        panel.dispose()
      } catch {
        // ignore
      }
    }
    openPanels.clear()
    if (vscodeApi?.commands?.executeCommand) {
      void Promise.resolve(vscodeApi.commands.executeCommand('setContext', 'unikeys.active', false)).catch(() => {})
      void Promise.resolve(vscodeApi.commands.executeCommand('setContext', 'unikeys.hintModeActive', false)).catch(() => {})
    }
  })

  const resolveConfinedMedia = (relPath: string): string => {
    return resolveConfinedResourcePath(api.resourceRoot, relPath, api.id, 'unikeys.resource')
  }

  const renderStudioHtml = (): string => {
    const noticeBanner = `<div id="unikeys-transient-notice" data-union-transient-notice="unikeys-session" data-persisted="false" style="padding:8px 12px;margin:8px 12px;border:1px solid #d4a72c;border-radius:6px;background:#fff8c5;color:#4d2d00;font-size:12px;">${escapeHtml(UNIKEYS_TRANSIENT_STATE_NOTICE)}</div>`
    try {
      const editorHtmlPath = resolveConfinedMedia('media/editor.html')
      if (fs.existsSync(editorHtmlPath)) {
        const raw = fs.readFileSync(editorHtmlPath, 'utf8')
        return raw.includes('<body')
          ? raw.replace(/<body([^>]*)>/, `<body$1>\n${noticeBanner}`)
          : `${noticeBanner}\n${raw}`
      }
    } catch {
      // Fall back to safe inline studio summary if media/editor.html is not staged in synthetic test root.
    }
    const presetItems = Object.values(BUILTIN_PRESETS)
      .map((p) => `<li><strong>${escapeHtml(p.name)}</strong> (${p.keybindings.length} bindings)</li>`)
      .join('')
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
<title>UniKeys Shortcuts Studio</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 16px;">
  <h2>UniKeys Shortcuts Studio</h2>
  ${noticeBanner}
  <p>Isolated keybindings config: <code>${escapeHtml(currentKeybindingsPath)}</code></p>
  <p>Mode: <strong>${escapeHtml(editorMode)}</strong></p>
  <ul>${presetItems}</ul>
</body>
</html>`
  }

  const openStudioPanel = (): VscodeWebviewPanelLike => {
    const panel = ui.openSkeletonPanel({
      moduleId,
      viewType: 'unikeys.editor',
      title: 'UniKeys: Shortcuts 配置工坊与命令浏览器',
      html: renderStudioHtml(),
    })
    panel.webview.options = { enableScripts: true }
    const msgSub = panel.webview.onDidReceiveMessage?.(async (rawMsg: unknown) => {
      const msg = (rawMsg && typeof rawMsg === 'object' ? rawMsg : {}) as {
        type?: string
        profile?: ShortcutProfile
        targetPath?: string
      }
      if (msg.type === 'ready') {
        const customProfiles = workspaceRoot
          ? loadShortcutsStore(resolveProjectShortcutsPath(workspaceRoot)).profiles
          : {}
        await panel.webview.postMessage?.({
          type: 'init',
          presets: BUILTIN_PRESETS,
          customProfiles,
          userKeybindingsPath: currentKeybindingsPath,
          hasBackup: fs.existsSync(`${currentKeybindingsPath}.unikeys-bak`),
        })
      } else if (msg.type === 'applyToVSCode' && msg.profile) {
        const target = resolveIsolatedKeybindingsFile(workspaceId, msg.targetPath)
        const res = applyProfileToVSCode(msg.profile, target)
        await panel.webview.postMessage?.({ type: 'applied', ...res })
      } else if (msg.type === 'restoreBackup') {
        const target = resolveIsolatedKeybindingsFile(workspaceId, msg.targetPath)
        await panel.webview.postMessage?.({ type: 'restored', success: restoreBackup(target) })
      } else if (msg.type === 'cleanFromVSCode') {
        const target = resolveIsolatedKeybindingsFile(workspaceId, msg.targetPath)
        await panel.webview.postMessage?.({ type: 'cleaned', success: cleanUnikeysFromVSCode(target) })
      }
    })
    if (msgSub) disposables.push(msgSub)
    openPanels.add(panel)
    panel.onDidDispose(() => {
      openPanels.delete(panel)
      msgSub?.dispose()
    })
    return panel
  }

  const applyProfileHelper = (arg?: unknown) => {
    const opts = (arg && typeof arg === 'object' ? arg : {}) as {
      preset?: string
      profile?: ShortcutProfile
      keybindingsPath?: string
    }
    const targetPath = resolveIsolatedKeybindingsFile(workspaceId, opts.keybindingsPath)
    currentKeybindingsPath = targetPath
    const profile =
      opts.profile ??
      BUILTIN_PRESETS[opts.preset ?? 'unimap-chords'] ??
      BUILTIN_PRESETS['unimap-chords']!
    const res = applyProfileToVSCode(profile, targetPath)
    return {
      ok: res.success,
      moduleId,
      profileName: profile.name,
      keybindingsPath: targetPath,
      ...res,
    }
  }

  // ---------- Views ----------
  api.registerContribution('view', 'unikeys.overview', () => [
    {
      id: 'unikeys.overview:studio',
      label: '快捷键工坊',
      description: `Mode: ${editorMode} · Isolated config`,
      command: { command: 'unikeys.openStudio', title: 'Open UniKeys Studio' },
    },
    {
      id: 'unikeys.overview:switchProfile',
      label: '切换方案',
      description: Object.keys(BUILTIN_PRESETS).join(' / '),
      command: { command: 'unikeys.switchProfile', title: 'Switch Profile' },
    },
    {
      id: 'unikeys.overview:hintJump',
      label: '字母跳转',
      description: 'Hint Jump Navigation (Alt+J)',
      command: { command: 'unikeys.hintJump', title: 'Hint Jump' },
    },
  ])

  // ---------- Custom Handlers for Key UniKeys Commands ----------
  const customCommands: Record<string, (...args: unknown[]) => unknown> = {
    'unikeys.openStudio': () => {
      ensureKeybindingsRegistered()
      const panel = openStudioPanel()
      return { ok: true, moduleId, viewType: panel.viewType, keybindingsPath: currentKeybindingsPath }
    },
    'unikeys.openEditor': () => {
      ensureKeybindingsRegistered()
      const panel = openStudioPanel()
      return { ok: true, moduleId, viewType: panel.viewType, keybindingsPath: currentKeybindingsPath }
    },
    'unikeys.toggleStudio': () => {
      ensureKeybindingsRegistered()
      if (openPanels.size > 0) {
        for (const p of [...openPanels]) p.dispose()
        return { ok: true, moduleId, closed: true }
      }
      const panel = openStudioPanel()
      return { ok: true, moduleId, viewType: panel.viewType, opened: true }
    },
    'unikeys.applyProfile': (arg?: unknown) => {
      ensureKeybindingsRegistered()
      return applyProfileHelper(arg)
    },
    'unikeys.switchProfile': (arg?: unknown) => {
      ensureKeybindingsRegistered()
      return applyProfileHelper(arg)
    },
    'unikeys.unapplyProfile': (arg?: unknown) => {
      const opts = (arg && typeof arg === 'object' ? arg : {}) as { keybindingsPath?: string }
      const targetPath = resolveIsolatedKeybindingsFile(workspaceId, opts.keybindingsPath)
      const ok = cleanUnikeysFromVSCode(targetPath)
      return { ok, moduleId, keybindingsPath: targetPath }
    },
    'unikeys.cleanKeybindings': (arg?: unknown) => {
      const opts = (arg && typeof arg === 'object' ? arg : {}) as { keybindingsPath?: string }
      const targetPath = resolveIsolatedKeybindingsFile(workspaceId, opts.keybindingsPath)
      const ok = cleanUnikeysFromVSCode(targetPath)
      return { ok, moduleId, keybindingsPath: targetPath }
    },
    'unikeys.restoreBackup': (arg?: unknown) => {
      const opts = (arg && typeof arg === 'object' ? arg : {}) as { keybindingsPath?: string }
      const targetPath = resolveIsolatedKeybindingsFile(workspaceId, opts.keybindingsPath)
      const ok = restoreBackup(targetPath)
      return { ok, moduleId, keybindingsPath: targetPath, backupPath: `${targetPath}.unikeys-bak` }
    },
    'unikeys.quickBind': (arg?: unknown) => {
      ensureKeybindingsRegistered()
      const opts = (arg && typeof arg === 'object' ? arg : {}) as {
        key?: string
        command?: string
        when?: string
        keybindingsPath?: string
      }
      if (!opts.key || !opts.command) {
        return { ok: false, moduleId, error: 'key and command are required' }
      }
      const item: ShortcutItem = {
        key: opts.key,
        command: opts.command,
        when: opts.when,
        _unikeys: true,
      }
      return applyProfileHelper({
        profile: { version: 1, name: 'quick-bind', title: 'Quick Bind', keybindings: [item] },
        keybindingsPath: opts.keybindingsPath,
      })
    },
    'unikeys.newProfile': (arg?: unknown) => {
      const opts = (arg && typeof arg === 'object' ? arg : {}) as {
        name?: string
        title?: string
        keybindings?: ShortcutItem[]
        storePath?: string
      }
      const profile: ShortcutProfile = {
        version: 1,
        name: opts.name?.trim() || 'custom-profile',
        title: opts.title?.trim() || 'Custom Profile',
        keybindings: Array.isArray(opts.keybindings) ? opts.keybindings : [],
      }
      const targetStore =
        opts.storePath ||
        (workspaceRoot ? resolveProjectShortcutsPath(workspaceRoot) : path.join(path.dirname(currentKeybindingsPath), 'shortcuts.json'))
      const store = saveProfileToStore(targetStore, profile)
      return { ok: true, moduleId, storePath: targetStore, activeProfile: store.activeProfile }
    },
    'unikeys.enterNormalMode': () => {
      ensureKeybindingsRegistered()
      setEditorMode('normal')
      return { ok: true, moduleId, mode: editorMode }
    },
    'unikeys.enterInsertMode': () => {
      ensureKeybindingsRegistered()
      setEditorMode('insert')
      return { ok: true, moduleId, mode: editorMode }
    },
    'unikeys.toggleEditorMode': () => {
      ensureKeybindingsRegistered()
      setEditorMode(editorMode === 'normal' ? 'insert' : 'normal')
      return { ok: true, moduleId, mode: editorMode }
    },
    'unikeys.hintJump': (arg?: unknown) => {
      ensureKeybindingsRegistered()
      const opts = (arg && typeof arg === 'object' ? arg : {}) as {
        lines?: Array<{ line: number; text: string }>
        cursor?: { line: number; character: number }
      }
      const sampleLines = opts.lines ?? [
        { line: 0, text: 'const alpha = computeBeta(gamma, delta)' },
      ]
      const anchors = scanVisibleAnchors(sampleLines, opts.cursor ?? { line: 0, character: 0 })
      const targets = assignHintCodes(anchors)
      hintMachine = new HintStateMachine(targets)
      hintActive = true
      void syncModeContext()
      return { ok: true, moduleId, hintActive, targetCount: targets.length, sampleCodes: targets.slice(0, 5).map((t) => t.code) }
    },
    'unikeys.hintExit': () => {
      hintActive = false
      hintMachine = null
      void syncModeContext()
      return { ok: true, moduleId, hintActive }
    },
    'unikeys.getVectorState': () => ({
      ok: true,
      moduleId,
      mode: editorMode,
      state: vectorState,
      hash: getVectorHash(vectorState),
      focusTarget: getFocusedDimension(vectorState),
    }),
    'unikeys.setVectorState': (arg?: unknown) => {
      if (typeof arg === 'string') {
        vectorState = parseVectorHash(arg)
      } else if (arg && typeof arg === 'object') {
        vectorState = normalizeVector({ ...vectorState, ...(arg as Partial<VectorState>) })
      }
      return { ok: true, moduleId, state: vectorState, hash: getVectorHash(vectorState) }
    },
    'unikeys.reportComponentState': (arg?: unknown) => {
      const opts = (arg && typeof arg === 'object' ? arg : {}) as {
        dim?: WindowDimension
        visible?: boolean
        focused?: boolean
      }
      if (opts.dim) {
        const val = opts.focused ? 2 : opts.visible ? 1 : 0
        vectorState = normalizeVector({ ...vectorState, [opts.dim]: val }, opts.focused ? opts.dim : undefined)
      }
      return { ok: true, moduleId, state: vectorState, hash: getVectorHash(vectorState) }
    },
    'unikeys._key': (arg?: unknown) => {
      ensureKeybindingsRegistered()
      const key = (arg && typeof arg === 'object' ? (arg as { key?: string }).key : undefined) ?? ''
      if (!key) return { ok: false, moduleId, kind: 'miss' }
      const outcome = sequenceEngine.feed(key)
      return { ok: true, moduleId, ...outcome }
    },
    'unikeys.cancel': () => {
      sequenceEngine.reset()
      hintActive = false
      hintMachine = null
      return { ok: true, moduleId, capturing: false }
    },
    'unikeys.leader': () => {
      ensureKeybindingsRegistered()
      return { ok: true, moduleId, nextKeys: sequenceEngine.nextKeys() }
    },
    'unikeys.reloadConfig': () => {
      ensureKeybindingsRegistered()
      sequenceEngine.reset()
      return { ok: true, moduleId, mode: editorMode, keybindingsPath: currentKeybindingsPath }
    },
  }

  for (const [cmdId, handler] of Object.entries(customCommands)) {
    api.registerContribution('command', cmdId, handler)
  }

  const navigation: Record<string, string> = {
    sidebarNavDown: 'list.focusDown', sidebarNavUp: 'list.focusUp',
    sidebarNavCollapse: 'list.collapse', sidebarNavExpand: 'list.select',
    mindmapNavLeft: 'unimap.navLeft', mindmapNavRight: 'unimap.navRight',
    mindmapNavUp: 'unimap.navUp', mindmapNavDown: 'unimap.navDown',
    mindmapAddChild: 'unimap.addChildNode', mindmapAddSibling: 'unimap.addSiblingNode',
    mindmapEditNode: 'unimap.editNode',
    'browse.down': 'workbench.action.terminal.focus',
    'browse.up': 'workbench.action.focusFirstEditorGroup',
    'browse.toggleSidebar': 'workbench.action.toggleSidebarVisibility',
    'browse.togglePanel': 'workbench.action.togglePanel',
    'browse.toggleAuxbar': 'workbench.action.toggleAuxiliaryBar',
    'browse.zen': 'workbench.action.toggleZenMode',
  }

  for (const cmdId of registry.commands) {
    if (cmdId in customCommands) continue
    api.registerContribution('command', cmdId, async (...args: unknown[]) => {
      ensureKeybindingsRegistered()
      lastAction = { command: cmdId, at: Date.now() }
      const action = cmdId.slice('unikeys.'.length)
      let target = navigation[action]
      if (action === 'browse.left') {
        target = vectorState.W4 === 2 || vectorState.W2 === 2
          ? 'workbench.action.focusFirstEditorGroup' : 'workbench.action.focusSideBar'
      } else if (action === 'browse.right') {
        target = vectorState.W3 === 2 ? 'workbench.action.focusFirstEditorGroup'
          : vectorState.W2 > 0 ? 'workbench.action.focusSecondEditorGroup' : 'workbench.action.focusAuxiliaryBar'
      }
      if (target) {
        const result = await ui.forwardNavigation(target)
        if (result && typeof result === 'object' && 'ok' in result && !result.ok) return result
      }
      return {
        ok: true,
        moduleId,
        canonicalId: api.id,
        commandId: cmdId,
        mode: editorMode,
        argsCount: args.length,
      }
    })
  }

  // ---------- Programmatic Session Bridge for Isolation & Keybinding Verification ----------
  api.registerContribution('event', 'unikeys.session', async (rawReq?: unknown) => {
    ensureKeybindingsRegistered()
    const req = (rawReq && typeof rawReq === 'object' ? rawReq : { action: 'getState' }) as {
      readonly action?: string
      readonly relPath?: string
      readonly ctx?: KeybindingContext
      readonly press?: KeyPressInput
      readonly keybindingsPath?: string
      readonly existingJsonc?: string
      readonly profile?: ShortcutProfile
      readonly preset?: string
      readonly mode?: 'normal' | 'insert'
      readonly key?: string
    }
    switch (req.action) {
      case 'resolveResource':
        return resolveConfinedMedia(req.relPath ?? 'media/editor.html')
      case 'resolveKeyPress': {
        const liveFocus = bus.getActiveFocus()
        return keybindingsSvc.resolveKeyPress(
          req.ctx ?? {
            focusTarget: liveFocus.target,
            isComposing: liveFocus.isComposing,
            unikeysMode: editorMode,
            panelId: liveFocus.panelId,
            docKey: liveFocus.docKey,
          },
          req.press ?? { key: 'i' },
        )
      }
      case 'detectConflicts': {
        const profile = req.profile ?? BUILTIN_PRESETS[req.preset ?? 'vim-navigation']!
        return detectKeybindingConflicts(req.existingJsonc ?? '[]', profile.keybindings)
      }
      case 'setMode':
        setEditorMode(req.mode === 'insert' ? 'insert' : 'normal')
        return { mode: editorMode }
      case 'feedHintKey':
        return hintMachine ? hintMachine.feed(req.key ?? '') : { status: 'inactive' }
      case 'getState':
      default:
        return {
          moduleId,
          disposed,
          mode: editorMode,
          hintActive,
          capturing: sequenceEngine.capturing,
          activeFocus: activeFocusSnapshot,
          transientStateNotice: UNIKEYS_TRANSIENT_STATE_NOTICE,
          transientState: {
            persisted: false as const,
            mode: editorMode,
            hintActive,
            capturing: sequenceEngine.capturing,
            notice: UNIKEYS_TRANSIENT_STATE_NOTICE,
          },
          keybindingsPath: currentKeybindingsPath,
          lastAction,
          registeredBindingsCount: keybindingHandles.length,
          vectorHash: getVectorHash(vectorState),
        }
    }
  })
}
