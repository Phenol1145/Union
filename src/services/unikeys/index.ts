/**
 * Unikeys 服务单例（web 端）
 *
 * 组装：引擎（共享核心）+ 画布宿主（appHost）+ 配置同步（sync）。
 * - App 启动时 initUnikeys()：探测通道、读配置、注册模式、应用 keymaps
 * - 配置变更（宿主推送 / 轮询 / 手动）→ applyConfig 热重载引擎
 * - MindMapCanvas 按键路由：active → feed；否则 matchEntry 抢先进入
 * - FsmStudio 读写走同一服务（saveConfig → writeProject → 文件/缓存）
 */

import { reactive } from 'vue'
import { builtinFirstTokens, applyExternalKeymaps, keyboardStatus, setKeymapMessage } from '@/services/keymap'
import { UnikeysEngine, type FeedOutcome, type ModeEvent } from './engine'
import { createMapStoreHost } from './appHost'
import * as sync from './sync'
import type { BuiltinMode, UnikeysConfig, UnikeysModeDef } from './schema'

export const unikeysState = reactive({
    /** 已注册的自定义模式定义（热重载后更新；FsmStudio 编辑的数据源） */
    modes: [] as UnikeysModeDef[],
    activeModeId: null as string | null,
    activeStateId: null as string | null,
    /** 活跃模式下一次按键提示 */
    hints: [] as Array<{ key: string; label: string }>,
    initialized: false,
})

let engine: UnikeysEngine | null = null

function ensureEngine(): UnikeysEngine {
    if (engine) return engine
    engine = new UnikeysEngine(createMapStoreHost(), [], {
        builtinFirstTokens: {
            observe: builtinFirstTokens('observe'),
            layout: builtinFirstTokens('layout'),
        },
        onEvent: onModeEvent,
    })
    return engine
}

function onModeEvent(event: ModeEvent): void {
    unikeysState.activeModeId = engine?.activeModeId ?? null
    unikeysState.activeStateId = engine?.activeState ?? null
    unikeysState.hints = engine?.hints() ?? []
    if (event.type === 'entered') {
        keyboardStatus.mode = event.mode
        setKeymapMessage(`进入 ${event.mode}`)
    } else if (event.type === 'exited') {
        keyboardStatus.pendingKeys = []
    }
}

/** 应用一份合并后的配置：注册模式 + 应用内置键表重绑定 */
export function applyConfig(config: UnikeysConfig): void {
    const e = ensureEngine()
    e.replaceModes(config.modes ?? [])
    unikeysState.modes = config.modes ?? []
    unikeysState.activeModeId = e.activeModeId
    unikeysState.activeStateId = e.activeState
    unikeysState.hints = e.hints()
    if (config.keymaps) applyExternalKeymaps(config.keymaps)
    if (unikeysState.initialized) setKeymapMessage(`Unikeys 已热重载：${(config.modes ?? []).length} 个自定义模式`)
}

/** 读全部配置源（vscode/fs/缓存）并应用 */
export async function reloadConfig(): Promise<void> {
    const { merged } = await sync.readAll()
    applyConfig(merged)
}

/** FsmStudio 保存：写回项目级 + 热应用 */
export async function saveConfig(modes: UnikeysModeDef[]): Promise<string> {
    const existing = await sync.readAll()
    const config: UnikeysConfig = { version: 1, modes }
    if (existing.merged.keymaps) config.keymaps = existing.merged.keymaps
    if (existing.merged.sequences) config.sequences = existing.merged.sequences
    const target = await sync.writeProject(config)
    applyConfig(config)
    return target
}

/** App 启动初始化（幂等） */
export async function initUnikeys(): Promise<void> {
    if (unikeysState.initialized) return
    unikeysState.initialized = true
    ensureEngine()
    await sync.initSync()
    await reloadConfig()
    // 热重载：宿主推送 / fs 轮询 / 手动触发
    sync.onUnikeysChanged(() => {
        void reloadConfig()
    })
}

// ---------- 画布按键路由 API ----------

export function unikeysActive(): boolean {
    return engine?.activeModeId != null
}

export function matchUnikeysEntry(builtin: BuiltinMode, token: string): string | null {
    return engine?.matchEntry(builtin, token) ?? null
}

export function startUnikeysMode(modeId: string, from: BuiltinMode = 'layout'): boolean {
    const ok = ensureEngine().start(modeId, from)
    if (!ok) setKeymapMessage(`模式 ${modeId} 不可用（配置有误）`)
    return ok
}

export function feedUnikeys(token: string): FeedOutcome {
    const outcome = ensureEngine().feed(token)
    unikeysState.activeModeId = engine?.activeModeId ?? null
    unikeysState.activeStateId = engine?.activeState ?? null
    unikeysState.hints = engine?.hints() ?? []
    if (outcome.kind === 'no-transition') {
        setKeymapMessage(`键 ${token} 在状态 ${outcome.state} 无转移`)
    }
    return outcome
}

/** 画布焦点丢失 / 文档切换时退出活跃模式 */
export function exitUnikeysActive(reason = 'focus-lost'): void {
    engine?.exit(reason)
    unikeysState.activeModeId = engine?.activeModeId ?? null
    unikeysState.activeStateId = engine?.activeState ?? null
    unikeysState.hints = []
}

/** 引擎直通（FsmStudio 诊断面板用） */
export function unikeysEngine(): UnikeysEngine | null {
    return engine
}

export { sync as unikeysSync }
