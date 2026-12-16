import { ref } from 'vue'
import type { LayoutType, ThemeType, ConnectionStyle } from '@/types'

/**
 * VSCode（Unimap 扩展）宿主注入的设置快照
 *
 * 来源：扩展 `unimap.*` 配置，经 config/init RPC 与宿主主动推送进入 webview。
 * 非 VSCode 宿主（浏览器 / Triple）下保持 null，一切走应用内默认。
 */

export interface UnimapHostSettings {
    /** auto = 跟随 VSCode 颜色主题；light/dark/fresh = 固定主题 */
    theme: 'auto' | ThemeType
    defaultLayout?: LayoutType
    connectionStyle?: ConnectionStyle
    rainbowBranch?: boolean
    /** 类型化或去类型化操作影响节点数超过该阈值时弹出确认提示（默认 20） */
    typedConfirmNodeThreshold?: number
}

/** 扩展握手后填充；null = 非 VSCode 宿主 */
export const vscodeHostSettings = ref<UnimapHostSettings | null>(null)

/**
 * 主题跟随覆盖：VSCode 颜色主题推导出的 light/dark。
 * 仅当 settings.theme === 'auto' 时非 null；否则 null（用固定主题/文档主题）。
 */
export const vscodeThemeOverride = ref<'light' | 'dark' | null>(null)

/** 应用 data-theme 的统一入口：VSCode auto 跟随优先于文档主题 */
export function effectiveTheme(docTheme: ThemeType): ThemeType {
    return vscodeThemeOverride.value ?? docTheme
}

/** 应用主题属性（各处调用点收敛到这里，保证 override 语义一致） */
export function applyThemeAttribute(theme: ThemeType): void {
    document.documentElement.setAttribute('data-theme', effectiveTheme(theme))
}
