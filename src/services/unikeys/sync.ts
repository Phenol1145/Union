/**
 * Unikeys 配置跨端同步（web 端）
 *
 * 统一配置存储规范：
 * - 项目级（Vault）：<vault>/.unimap/unikeys.json
 * - 全局级：~/.config/unimap/unikeys.json（XDG_CONFIG_HOME 优先）
 *
 * 三种传输通道（按可用性自动降级）：
 * - vscode：运行在 Unimap VSCode 扩展 webview 里，走 RPC
 *   （unikeysRead / unikeysWrite）；宿主 FileSystemWatcher 变更会推
 *   onelook:unikeys-changed 事件，实时热重载。
 * - fs：独立 UI（Chromium/Triple 宿主），File System Access API：
 *   授权 .unimap/unikeys.json 句柄后读写 + 轮询 lastModified 热重载。
 * - local：无文件通道时的兜底——localStorage 缓存 + 手动导入/导出。
 *
 * 合并语义两端一致（schema.mergeUnikeysConfigs）：全局为底、项目按
 * id/键覆盖。keymaps 段会应用到内置键表（keymap.applyExternalKeymaps）。
 */

import { reactive } from 'vue'
import { vscodeVol, type UnikeysHostFiles } from '../vscodeVol'
import {
    mergeUnikeysConfigs,
    parseUnikeysConfig,
    serializeUnikeysConfig,
    type UnikeysConfig,
} from './schema'

export type UnikeysTransport = 'vscode' | 'fs' | 'local'

export interface UnikeysSyncState {
    transport: UnikeysTransport
    /** 各通道实际路径（fs/vscode 通道可获知；local 为 null） */
    projectPath: string | null
    globalPath: string | null
    /** 最近一次成功读入（毫秒） */
    lastReadAt: number | null
    /** 最近一次成功写回（毫秒） */
    lastWriteAt: number | null
    /** 最近一次同步的问题（解析 issue / IO 错误） */
    issues: string[]
}

const STORAGE_KEY = 'onelook:unikeys-config'

export const unikeysSyncState = reactive<UnikeysSyncState>({
    transport: 'local',
    projectPath: null,
    globalPath: null,
    lastReadAt: null,
    lastWriteAt: null,
    issues: [],
})

// ---------- localStorage 缓存（local 通道的主存储，其它通道的离线副本） ----------

export function cachedConfig(): UnikeysConfig | null {
    try {
        const raw = localStorage.getItem(STORAGE_KEY)
        if (!raw) return null
        return parseUnikeysConfig(raw).config
    } catch {
        return null
    }
}

function cacheConfig(config: UnikeysConfig): void {
    try {
        localStorage.setItem(STORAGE_KEY, serializeUnikeysConfig(config))
    } catch {
        // 隐私模式等场景写失败不影响运行
    }
}

// ---------- File System Access API（独立 UI 的文件通道） ----------

interface FsFileHandleLike {
    getFile(): Promise<File>
    createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }>
}

interface FsWindow {
    showOpenFilePicker?(options?: { types?: Array<{ description: string; accept: Record<string, string[]> }> }): Promise<FsFileHandleLike[]>
}

let projectHandle: FsFileHandleLike | null = null
let pollTimer: number | null = null
let pollLastModified = 0

function fsWindow(): FsWindow | null {
    return typeof window !== 'undefined' && typeof (window as FsWindow).showOpenFilePicker === 'function'
        ? (window as FsWindow) : null
}

export function fsChannelAvailable(): boolean {
    return fsWindow() !== null
}

/** 授权并绑定项目级配置文件（.unimap/unikeys.json） */
export async function openProjectFile(): Promise<boolean> {
    const w = fsWindow()
    if (!w?.showOpenFilePicker) return false
    try {
        const [handle] = await w.showOpenFilePicker({
            types: [{
                description: 'Unikeys 配置 (unikeys.json)',
                accept: { 'application/json': ['.json'] },
            }],
        })
        projectHandle = handle ?? null
        if (projectHandle) {
            unikeysSyncState.transport = 'fs'
            startFsPolling()
            await readAll()
        }
        return projectHandle !== null
    } catch {
        return false // 用户取消
    }
}

function startFsPolling(): void {
    if (pollTimer !== null) return
    pollTimer = window.setInterval(async () => {
        if (!projectHandle) return
        try {
            const file = await projectHandle.getFile()
            if (file.lastModified !== pollLastModified) {
                pollLastModified = file.lastModified
                window.dispatchEvent(new CustomEvent('onelook:unikeys-changed'))
            }
        } catch {
            // 句柄失联（文件被移动/删除）：停轮询，退回 local
            stopFsPolling()
            projectHandle = null
            if (unikeysSyncState.transport === 'fs') unikeysSyncState.transport = 'local'
        }
    }, 2000)
}

function stopFsPolling(): void {
    if (pollTimer !== null) {
        clearInterval(pollTimer)
        pollTimer = null
    }
}

async function readViaHandle(): Promise<string | null> {
    if (!projectHandle) return null
    const file = await projectHandle.getFile()
    pollLastModified = file.lastModified
    return file.text()
}

async function writeViaHandle(text: string): Promise<boolean> {
    if (!projectHandle) return false
    const writable = await projectHandle.createWritable()
    await writable.write(text)
    await writable.close()
    pollLastModified = Date.now()
    return true
}

// ---------- 统一读写 ----------

export interface UnikeysFilesResult {
    merged: UnikeysConfig
    /** 参与合并的来源（'文件' / '缓存' / '默认'） */
    sources: { global: string; project: string }
}

/**
 * 读全部配置源并合并。优先级：vscode RPC > fs 句柄 > localStorage 缓存。
 * 不抛错：任何源缺失都只是该层为空。
 */
export async function readAll(): Promise<UnikeysFilesResult> {
    const issues: string[] = []
    let globalRaw: unknown = null
    let projectRaw: unknown = null
    let sources = { global: '默认', project: '默认' }

    // 1) VSCode 宿主 RPC
    let hostFiles: UnikeysHostFiles | null = null
    try {
        hostFiles = await vscodeVol.unikeysRead()
    } catch {
        hostFiles = null
    }
    if (hostFiles) {
        unikeysSyncState.transport = 'vscode'
        unikeysSyncState.globalPath = hostFiles.paths.global
        unikeysSyncState.projectPath = hostFiles.paths.project
        globalRaw = hostFiles.global
        projectRaw = hostFiles.project
        sources = { global: hostFiles.global ? `文件 ${hostFiles.paths.global}` : '默认', project: hostFiles.project ? `文件 ${hostFiles.paths.project}` : '默认' }
    } else if (projectHandle) {
        // 2) FS Access 句柄（仅项目级；全局级在独立 UI 里靠导入/缓存）
        unikeysSyncState.transport = 'fs'
        try {
            const text = await readViaHandle()
            if (text !== null) {
                projectRaw = text
                sources.project = '文件（已授权句柄）'
            }
        } catch (err) {
            issues.push(`项目级文件读取失败：${err instanceof Error ? err.message : String(err)}`)
        }
    }

    const globalParsed = parseUnikeysConfig(globalRaw)
    const projectParsed = parseUnikeysConfig(projectRaw)
    issues.push(...globalParsed.issues.map(i => `[全局] ${i}`))
    issues.push(...projectParsed.issues.map(i => `[项目] ${i}`))

    let merged = mergeUnikeysConfigs(globalParsed.config, projectParsed.config)

    // 3) 无任何文件源时回落缓存
    const cache = cachedConfig()
    if (!hostFiles && !projectHandle && cache) {
        merged = mergeUnikeysConfigs(cache, merged)
        sources = { global: '本地缓存', project: '本地缓存' }
    }

    unikeysSyncState.issues = issues
    unikeysSyncState.lastReadAt = Date.now()
    cacheConfig(merged)
    return { merged, sources }
}

/**
 * 写回配置（项目级优先；VSCode 宿主 / fs 句柄可用时写真实文件并缓存，
 * 否则只更新 localStorage 缓存 = local 通道）。写成功后返回落点描述。
 */
export async function writeProject(config: UnikeysConfig): Promise<string> {
    const text = serializeUnikeysConfig(config)
    cacheConfig(config)

    if (unikeysSyncState.transport === 'vscode') {
        const ok = await vscodeVol.unikeysWrite('project', text)
        if (ok) {
            unikeysSyncState.lastWriteAt = Date.now()
            return `已写入 ${unikeysSyncState.projectPath ?? '项目级 unikeys.json'}`
        }
    }
    if (projectHandle) {
        try {
            await writeViaHandle(text)
            unikeysSyncState.lastWriteAt = Date.now()
            return '已写入已授权的 unikeys.json'
        } catch (err) {
            unikeysSyncState.issues.push(`写回失败：${err instanceof Error ? err.message : String(err)}`)
        }
    }
    unikeysSyncState.lastWriteAt = Date.now()
    return '已保存到本机缓存（未连接配置文件：可先「打开配置文件」授权）'
}

/** 手动导入一个 unikeys.json（local 通道的文件进入方式） */
export async function importFile(file: File): Promise<UnikeysConfig | null> {
    const text = await file.text()
    const parsed = parseUnikeysConfig(text)
    unikeysSyncState.issues = parsed.issues
    if (parsed.issues.length > 0 && !parsed.config.modes) return null
    cacheConfig(parsed.config)
    return parsed.config
}

/** 导出为下载（local 通道的文件流出方式） */
export function exportConfig(config: UnikeysConfig): void {
    const blob = new Blob([serializeUnikeysConfig(config)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'unikeys.json'
    a.click()
    URL.revokeObjectURL(url)
}

// ---------- 热重载订阅 ----------

/**
 * 订阅配置变更（宿主推送 / fs 轮询 / 手动触发统一走 onelook:unikeys-changed）。
 * 返回取消函数。
 */
export function onUnikeysChanged(callback: () => void): () => void {
    const handler = () => callback()
    window.addEventListener('onelook:unikeys-changed', handler)
    return () => window.removeEventListener('onelook:unikeys-changed', handler)
}

/** 初始化通道探测（App 启动时调用一次；幂等） */
let initialized = false
export async function initSync(): Promise<void> {
    if (initialized) return
    initialized = true
    try {
        await vscodeVol.probe()
    } catch {
        // 非 vscode 宿主
    }
    await readAll()
}
