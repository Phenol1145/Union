import * as fs from 'fs'
import * as path from 'path'
import type { ShortcutProfile, ShortcutsStore } from './types'
import { mergeWithUserKeybindings, removeUnikeysKeybindings } from './safetyMerger'

/**
 * 获取跨平台的 VSCode 用户 keybindings.json 默认路径候选
 */
export function resolveUserKeybindingsPath(globalStorageFsPath?: string): string {
    if (globalStorageFsPath) {
        // globalStorage = <userData>/User/globalStorage/<ext>
        const userDir = path.dirname(path.dirname(globalStorageFsPath))
        const p = path.join(userDir, 'keybindings.json')
        if (fs.existsSync(p)) return p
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
 * 备份当前的 keybindings.json
 */
export function backupUserKeybindings(keybindingsPath: string): string | null {
    if (!fs.existsSync(keybindingsPath)) return null
    const backupPath = `${keybindingsPath}.unikeys-bak`
    try {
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
        fs.copyFileSync(backupPath, keybindingsPath)
        return true
    } catch {
        return false
    }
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
): { success: boolean; appliedCount: number; backupPath?: string; error?: string } {
    const filePath = targetKeybindingsPath || resolveUserKeybindingsPath()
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

    // 自动备份
    const backupPath = backupUserKeybindings(filePath) || undefined

    // 安全合并
    const updated = mergeWithUserKeybindings(existingContent, profile.keybindings)

    try {
        fs.writeFileSync(filePath, updated, 'utf8')
        return { success: true, appliedCount: profile.keybindings.length, backupPath }
    } catch (err) {
        return { success: false, appliedCount: 0, error: `写入 keybindings 失败: ${String(err)}` }
    }
}

/**
 * 清除 VSCode keybindings.json 中所有的 Unikeys 快捷键
 */
export function cleanUnikeysFromVSCode(targetKeybindingsPath?: string): boolean {
    const filePath = targetKeybindingsPath || resolveUserKeybindingsPath()
    if (!fs.existsSync(filePath)) return true
    try {
        const existing = fs.readFileSync(filePath, 'utf8')
        const cleaned = removeUnikeysKeybindings(existing)
        fs.writeFileSync(filePath, cleaned, 'utf8')
        return true
    } catch {
        return false
    }
}
