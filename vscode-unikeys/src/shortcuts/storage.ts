import * as fs from 'fs'
import * as path from 'path'
import type { ShortcutItem, ShortcutProfile, ShortcutsStore } from './types'
import { normalizeKeybinding } from './normalizer'
import { mergeWithUserKeybindings, parseKeybindingsJsonc, removeUnikeysKeybindings } from './safetyMerger'

export interface ResolveKeybindingsOptions {
    /** When true (or when UNI_KEYBINDINGS_PATH / UNI_STATE_DIR is set), never fall back to real user HOME keybindings.json. */
    isolatedOnly?: boolean
}

export interface KeybindingConflict {
    key: string
    when: string
    existingCommand: string
    incomingCommand: string
    source: 'user' | 'profile'
}

function isUnsafePathInput(p: string): boolean {
    if (!p || typeof p !== 'string') return true
    if (/[\x00-\x1f\x7f]/.test(p)) return true
    return false
}

function assertSafeWritableTarget(filePath: string): void {
    if (isUnsafePathInput(filePath)) {
        throw new Error(`UNSAFE_PATH: invalid keybindings path "${filePath}"`)
    }
    const resolved = path.resolve(filePath)
    if (fs.existsSync(resolved)) {
        const stat = fs.lstatSync(resolved)
        if (stat.isSymbolicLink() || !stat.isFile()) {
            throw new Error(`UNSAFE_PATH: keybindings target is not a regular file: ${resolved}`)
        }
        try {
            fs.accessSync(resolved, fs.constants.W_OK)
        } catch {
            throw new Error(`READ_ONLY_PATH: keybindings target is read-only: ${resolved}`)
        }
    } else {
        const dir = path.dirname(resolved)
        if (fs.existsSync(dir)) {
            const dStat = fs.lstatSync(dir)
            if (dStat.isSymbolicLink() || !dStat.isDirectory()) {
                throw new Error(`UNSAFE_PATH: parent directory is invalid: ${dir}`)
            }
            try {
                fs.accessSync(dir, fs.constants.W_OK)
            } catch {
                throw new Error(`READ_ONLY_PATH: parent directory is read-only: ${dir}`)
            }
        }
    }
}

/**
 * 获取跨平台的 VSCode 用户 keybindings.json 路径候选（支持隔离覆写，避免测试触碰真实用户配置）
 */
export function resolveUserKeybindingsPath(
    globalStorageFsPath?: string,
    options?: ResolveKeybindingsOptions,
): string {
    const envPath = process.env.UNI_KEYBINDINGS_PATH?.trim()
    if (envPath) {
        return path.resolve(envPath)
    }

    const uniStateDir = process.env.UNI_STATE_DIR?.trim()
    if (uniStateDir) {
        return path.join(path.resolve(uniStateDir), 'unikeys', 'keybindings.json')
    }

    if (globalStorageFsPath) {
        // globalStorage = <userData>/User/globalStorage/<ext>
        const userDir = path.dirname(path.dirname(globalStorageFsPath))
        const p = path.join(userDir, 'keybindings.json')
        if (options?.isolatedOnly || fs.existsSync(p)) return p
    }

    if (options?.isolatedOnly) {
        throw new Error('ISOLATED_PATH_REQUIRED: isolated keybindings path could not be resolved without touching user HOME')
    }

    const home = process.env.HOME || process.env.USERPROFILE || ''
    const appData = process.env.APPDATA || ''

    const candidates = [
        path.join(home, 'Library', 'Application Support', 'Code', 'User', 'keybindings.json'),
        path.join(home, '.config', 'Code', 'User', 'keybindings.json'),
        path.join(appData, 'Code', 'User', 'keybindings.json'),
    ]

    for (const c of candidates) {
        if (fs.existsSync(c)) return c
    }

    // 默认返回主候选，即使尚未创建
    if (process.platform === 'darwin') {
        return path.join(home, 'Library', 'Application Support', 'Code', 'User', 'keybindings.json')
    } else if (process.platform === 'win32') {
        return path.join(appData, 'Code', 'User', 'keybindings.json')
    }
    return path.join(home, '.config', 'Code', 'User', 'keybindings.json')
}

/**
 * 获取项目级 .unimap/shortcuts.json 路径
 */
export function resolveProjectShortcutsPath(workspaceRoot: string): string {
    return path.join(workspaceRoot, '.unimap', 'shortcuts.json')
}

/**
 * 备份当前的 keybindings.json（若已存在纯净备份且当前文件已含 _unikeys 项，保留原始纯净备份）
 */
export function backupUserKeybindings(keybindingsPath: string): string | null {
    if (!fs.existsSync(keybindingsPath)) return null
    const backupPath = `${keybindingsPath}.unikeys-bak`
    try {
        const currentRaw = fs.readFileSync(keybindingsPath, 'utf8')
        const currentParsed = parseKeybindingsJsonc(currentRaw)
        const currentHasUnikeys = currentParsed.some(item => item && item._unikeys === true)
        if (currentHasUnikeys && fs.existsSync(backupPath)) {
            return backupPath
        }
        fs.copyFileSync(keybindingsPath, backupPath)
        return backupPath
    } catch {
        return null
    }
}

/**
 * 从 .unikeys-bak 还原备份
 */
export function restoreBackup(keybindingsPath: string): boolean {
    const backupPath = `${keybindingsPath}.unikeys-bak`
    if (!fs.existsSync(backupPath)) return false
    try {
        assertSafeWritableTarget(keybindingsPath)
        fs.copyFileSync(backupPath, keybindingsPath)
        return true
    } catch {
        return false
    }
}

/**
 * 检测即将注入的快捷键与现有非 UniKeys 用户键位或同方案内部的冲突
 */
export function detectKeybindingConflicts(
    existingJsonc: string,
    items: readonly ShortcutItem[],
): KeybindingConflict[] {
    const existing = parseKeybindingsJsonc(existingJsonc).filter(item => item?._unikeys !== true)
    const conflicts: KeybindingConflict[] = []
    const userMap = new Map<string, string>()
    for (const entry of existing) {
        if (typeof entry.key === 'string' && typeof entry.command === 'string') {
            const k = `${normalizeKeybinding(entry.key)}::${String(entry.when ?? '').trim()}`
            if (!userMap.has(k)) userMap.set(k, entry.command)
        }
    }
    const seenInProfile = new Map<string, string>()
    for (const it of items) {
        const normKey = normalizeKeybinding(it.key)
        const whenStr = String(it.when ?? '').trim()
        const sig = `${normKey}::${whenStr}`
        const userCmd = userMap.get(sig)
        if (userCmd && userCmd !== it.command) {
            conflicts.push({
                key: normKey,
                when: whenStr,
                existingCommand: userCmd,
                incomingCommand: it.command,
                source: 'user',
            })
        }
        const prevProfileCmd = seenInProfile.get(sig)
        if (prevProfileCmd && prevProfileCmd !== it.command) {
            conflicts.push({
                key: normKey,
                when: whenStr,
                existingCommand: prevProfileCmd,
                incomingCommand: it.command,
                source: 'profile',
            })
        } else {
            seenInProfile.set(sig, it.command)
        }
    }
    return conflicts
}

/**
 * 读取本地 ShortcutProfile 方案（兼容单 Profile 与多 Profile Store）
 */
export function loadProfile(filePath: string): ShortcutProfile | null {
    if (!fs.existsSync(filePath)) return null
    try {
        const raw = fs.readFileSync(filePath, 'utf8')
        const data = JSON.parse(raw) as any
        if (data && typeof data === 'object') {
            // 如果是多方案格式 ShortcutsStore，返回当前活跃方案或首个方案
            if (data.profiles && typeof data.profiles === 'object') {
                const active = data.activeProfile && data.profiles[data.activeProfile]
                if (active) return active
                const first = Object.values(data.profiles)[0] as ShortcutProfile
                if (first) return first
            }
            // 单一方案格式
            if (Array.isArray(data.keybindings)) {
                return data as ShortcutProfile
            }
        }
        return null
    } catch {
        return null
    }
}

/**
 * 保存 ShortcutProfile 方案到指定 JSON 文件
 */
export function saveProfile(filePath: string, profile: ShortcutProfile): void {
    const dir = path.dirname(filePath)
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true })
    }
    fs.writeFileSync(filePath, JSON.stringify(profile, null, 2) + '\n', 'utf8')
}

/**
 * 读取包含多个方案的 ShortcutsStore 配置文件
 */
export function loadShortcutsStore(filePath: string): ShortcutsStore {
    if (!fs.existsSync(filePath)) {
        return { version: 1, profiles: {} }
    }
    try {
        const raw = fs.readFileSync(filePath, 'utf8')
        const data = JSON.parse(raw) as any
        if (data && typeof data === 'object') {
            if (data.profiles && typeof data.profiles === 'object') {
                return {
                    version: data.version || 1,
                    activeProfile: data.activeProfile,
                    profiles: data.profiles,
                }
            }
            // 单 Profile 升维包装
            if (data.name && Array.isArray(data.keybindings)) {
                const p = data as ShortcutProfile
                return {
                    version: 1,
                    activeProfile: p.name,
                    profiles: { [p.name]: p },
                }
            }
        }
        return { version: 1, profiles: {} }
    } catch {
        return { version: 1, profiles: {} }
    }
}

/**
 * 保存多方案 ShortcutsStore
 */
export function saveShortcutsStore(filePath: string, store: ShortcutsStore): void {
    const dir = path.dirname(filePath)
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true })
    }
    fs.writeFileSync(filePath, JSON.stringify(store, null, 2) + '\n', 'utf8')
}

/**
 * 添加或更新单个方案到多方案 Store 中
 */
export function saveProfileToStore(filePath: string, profile: ShortcutProfile): ShortcutsStore {
    const store = loadShortcutsStore(filePath)
    store.profiles[profile.name] = profile
    store.activeProfile = profile.name
    saveShortcutsStore(filePath, store)
    return store
}

/**
 * 从 Store 中删除某个自定义方案
 */
export function deleteProfileFromStore(filePath: string, profileName: string): ShortcutsStore {
    const store = loadShortcutsStore(filePath)
    delete store.profiles[profileName]
    if (store.activeProfile === profileName) {
        store.activeProfile = Object.keys(store.profiles)[0]
    }
    saveShortcutsStore(filePath, store)
    return store
}

/**
 * 将指定 Profile 安全应用至 VSCode keybindings.json
 */
export function applyProfileToVSCode(
    profile: ShortcutProfile,
    targetKeybindingsPath?: string,
): { success: boolean; appliedCount: number; backupPath?: string; conflicts?: KeybindingConflict[]; error?: string } {
    let filePath: string
    try {
        filePath = targetKeybindingsPath || resolveUserKeybindingsPath(undefined, { isolatedOnly: Boolean(process.env.UNI_KEYBINDINGS_PATH || process.env.UNI_STATE_DIR) })
        assertSafeWritableTarget(filePath)
    } catch (err) {
        return { success: false, appliedCount: 0, error: err instanceof Error ? err.message : String(err) }
    }
    const dir = path.dirname(filePath)
    if (!fs.existsSync(dir)) {
        try {
            fs.mkdirSync(dir, { recursive: true })
        } catch (err) {
            return { success: false, appliedCount: 0, error: `无法创建配置目录: ${String(err)}` }
        }
    }

    let existingContent = '[]'
    if (fs.existsSync(filePath)) {
        try {
            existingContent = fs.readFileSync(filePath, 'utf8')
        } catch (err) {
            return { success: false, appliedCount: 0, error: `读取现有 keybindings 失败: ${String(err)}` }
        }
    }

    const conflicts = detectKeybindingConflicts(existingContent, profile.keybindings)

    // 自动备份（保留首次纯净用户配置）
    const backupPath = backupUserKeybindings(filePath) || undefined

    // 安全合并
    const updated = mergeWithUserKeybindings(existingContent, profile.keybindings)

    try {
        const tmpPath = `${filePath}.unikeys-tmp-${process.pid}-${Date.now()}`
        fs.writeFileSync(tmpPath, updated, 'utf8')
        fs.renameSync(tmpPath, filePath)
        return { success: true, appliedCount: profile.keybindings.length, backupPath, conflicts }
    } catch (err) {
        return { success: false, appliedCount: 0, error: `写入 keybindings 失败: ${String(err)}` }
    }
}

/**
 * 清除 VSCode keybindings.json 中所有的 Unikeys 快捷键
 */
export function cleanUnikeysFromVSCode(targetKeybindingsPath?: string): boolean {
    let filePath: string
    try {
        filePath = targetKeybindingsPath || resolveUserKeybindingsPath(undefined, { isolatedOnly: Boolean(process.env.UNI_KEYBINDINGS_PATH || process.env.UNI_STATE_DIR) })
    } catch {
        return false
    }
    if (!fs.existsSync(filePath)) return true
    try {
        assertSafeWritableTarget(filePath)
        const existing = fs.readFileSync(filePath, 'utf8')
        const cleaned = removeUnikeysKeybindings(existing)
        const tmpPath = `${filePath}.unikeys-tmp-${process.pid}-${Date.now()}`
        fs.writeFileSync(tmpPath, cleaned, 'utf8')
        fs.renameSync(tmpPath, filePath)
        return true
    } catch {
        return false
    }
}
