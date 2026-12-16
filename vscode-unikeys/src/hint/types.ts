/**
 * 字母飞梭跳转（Hint Jump Navigation）数据结构
 * —— 自 vscode-unidit 迁移至 Unikeys，由 Unikeys 统一接管击键导航职能
 */

/** 可见区域内扫描出的原始跳转锚点（尚未分配飞梭编码） */
export interface HintAnchor {
    /** 所在行号 (0-based) */
    line: number
    /** 所在列号 (0-based) */
    character: number
    /** 距离光标的物理曼哈顿权重（越小越优先分配好按的编码） */
    weight: number
}

/** 已分配 2 位字母飞梭编码的跳转目标 */
export interface HintTarget extends HintAnchor {
    /** 2 位字母飞梭编码 (如 "as", "jk", "df") */
    code: string
}

export type HintFeedStatus = 'pending' | 'matched' | 'miss'

export interface HintFeedResult {
    status: HintFeedStatus
    target?: HintTarget
    buffer: string
    candidates: HintTarget[]
}

/** 飞梭标签装饰样式（全览态 / 一击次态） */
export interface HintDecorationStyles {
    /** 全览标签底色（高对比金黄） */
    primaryBackground: string
    /** 一击后剩余字母标签底色（亮绿） */
    pendingBackground: string
    foreground: string
    fontWeight: string
    border: string
}

export const DEFAULT_HINT_DECORATION_STYLES: HintDecorationStyles = {
    primaryBackground: '#f59e0b',
    pendingBackground: '#10b981',
    foreground: '#0f172a',
    fontWeight: '800',
    border: '1px solid #ffffff',
}
