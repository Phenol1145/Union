import { normalizeKeybinding } from './normalizer'
import type { ShortcutItem } from './types'

/**
 * 剥离 JSONC 里的单行与多行注释
 */
export function stripJsoncComments(content: string): string {
    return content
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
}

/**
 * 解析用户 keybindings.json（支持容错与注释剥离）
 */
export function parseKeybindingsJsonc(jsonc: string): Array<Record<string, unknown>> {
    const trimmed = jsonc.trim()
    if (!trimmed) return []
    try {
        const cleaned = stripJsoncComments(trimmed)
        const parsed = JSON.parse(cleaned)
        return Array.isArray(parsed) ? parsed : []
    } catch {
        return []
    }
}

/**
 * 判断是否由 Unikeys 注入并托管的快捷键项
 */
export function isUnikeysItem(item: unknown): boolean {
    if (!item || typeof item !== 'object') return false
    const obj = item as Record<string, unknown>
    return obj._unikeys === true
}

/**
 * 安全合并 Unikeys 快捷键至 VSCode 宿主 keybindings.json 字符串
 * - 彻底保留用户已有的自定义非 Unikeys 键位
 * - 移除旧的 Unikeys 托管项，注入最新的 items
 */
export function mergeWithUserKeybindings(existingJsonc: string, items: ShortcutItem[]): string {
    const list = parseKeybindingsJsonc(existingJsonc)

    // 保留非 Unikeys 的用户原键位
    const preserved = list.filter(item => !isUnikeysItem(item))

    // 格式化注入最新的 Unikeys 键位
    const unikeysEntries = items.map(it => {
        const entry: Record<string, unknown> = {
            key: normalizeKeybinding(it.key),
            command: it.command,
            _unikeys: true,
        }
        if (it.when) entry.when = it.when
        if (it.args !== undefined) entry.args = it.args
        return entry
    })

    const combined = [...preserved, ...unikeysEntries]
    return JSON.stringify(combined, null, 2) + '\n'
}

/**
 * 彻底移除所有由 Unikeys 托管的快捷键项，还原纯净的用户原生配置
 */
export function removeUnikeysKeybindings(existingJsonc: string): string {
    const list = parseKeybindingsJsonc(existingJsonc)
    const preserved = list.filter(item => !isUnikeysItem(item))
    return JSON.stringify(preserved, null, 2) + '\n'
}
