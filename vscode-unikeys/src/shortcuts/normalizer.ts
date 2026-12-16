/**
 * 快捷键与 Chord 规整化及校验
 */

const MODIFIER_ORDER: Record<string, number> = {
    ctrl: 10,
    control: 10,
    shift: 20,
    alt: 30,
    option: 30,
    cmd: 40,
    command: 40,
    win: 40,
    windows: 40,
    meta: 40,
}

const MODIFIER_CANONICAL: Record<string, string> = {
    ctrl: 'ctrl',
    control: 'ctrl',
    shift: 'shift',
    alt: 'alt',
    option: 'alt',
    cmd: 'cmd',
    command: 'cmd',
    win: 'win',
    windows: 'win',
    meta: 'meta',
}

const DISPLAY_MAP: Record<string, string> = {
    ctrl: 'Ctrl',
    shift: 'Shift',
    alt: 'Alt',
    cmd: 'Cmd',
    win: 'Win',
    meta: 'Meta',
    enter: 'Enter',
    return: 'Enter',
    tab: 'Tab',
    space: 'Space',
    escape: 'Esc',
    esc: 'Esc',
    backspace: 'Backspace',
    delete: 'Delete',
    del: 'Delete',
    up: '↑',
    down: '↓',
    left: '←',
    right: '→',
    home: 'Home',
    end: 'End',
    pageup: 'PageUp',
    pagedown: 'PageDown',
}

/**
 * 规整化单个组合键（如 "Shift+Ctrl+K" -> "ctrl+shift+k"）
 */
function normalizeSinglePart(part: string): string {
    const tokens = part.trim().split('+').map(t => t.trim()).filter(Boolean)
    if (tokens.length === 0) return ''

    const modifiers: string[] = []
    const regularKeys: string[] = []

    for (const token of tokens) {
        const lower = token.toLowerCase()
        if (lower in MODIFIER_ORDER) {
            const canonical = MODIFIER_CANONICAL[lower]
            if (!modifiers.includes(canonical)) {
                modifiers.push(canonical)
            }
        } else {
            regularKeys.push(lower)
        }
    }

    modifiers.sort((a, b) => (MODIFIER_ORDER[a] ?? 0) - (MODIFIER_ORDER[b] ?? 0))

    const all = [...modifiers, ...regularKeys]
    return all.join('+')
}

/**
 * 规整化完整快捷键（支持两段式 Chord，如 "Alt+U    H" -> "alt+u h"）
 */
export function normalizeKeybinding(rawKey: string): string {
    if (!rawKey || typeof rawKey !== 'string') return ''
    const parts = rawKey.trim().split(/\s+/).filter(Boolean)
    return parts.map(normalizeSinglePart).filter(Boolean).join(' ')
}

/**
 * 验证快捷键 / Chord 格式
 * VSCode 组合键最多两段（如 "ctrl+k ctrl+s"），每段必须有效
 */
export function validateChord(rawKey: string): boolean {
    if (!rawKey || typeof rawKey !== 'string') return false
    const parts = rawKey.trim().split(/\s+/).filter(Boolean)
    if (parts.length === 0 || parts.length > 2) return false

    for (const part of parts) {
        const sub = part.split('+').map(s => s.trim()).filter(Boolean)
        if (sub.length === 0) return false
    }
    return true
}

/**
 * 格式化单个按键 token 为可读的 VSCode 规范显示名称
 */
export function formatKeyToken(token: string): string {
    const lower = token.trim().toLowerCase()
    if (lower in DISPLAY_MAP) return DISPLAY_MAP[lower]
    if (lower.length === 1) return lower.toUpperCase()
    return token.charAt(0).toUpperCase() + token.slice(1)
}

/**
 * 解析并格式化快捷键为结构化 Tokens 组（每段 Chord 为一组）
 * 例如: "alt+u h" -> [["Alt", "U"], ["H"]]
 */
export function formatKeybindingTokens(rawKey: string): string[][] {
    const normalized = normalizeKeybinding(rawKey)
    if (!normalized) return []
    const parts = normalized.split(/\s+/).filter(Boolean)
    return parts.map(part => {
        const tokens = part.split('+').filter(Boolean)
        return tokens.map(formatKeyToken)
    })
}
