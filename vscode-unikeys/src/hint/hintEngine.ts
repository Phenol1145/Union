import { HintAnchor, HintFeedResult, HintTarget } from './types'

// 键盘三行字母（按指法易触程度排序）
const HOMEROW = ['a', 's', 'd', 'f', 'j', 'k', 'l', 'g', 'h']
const TOP_ROW = ['q', 'w', 'e', 'r', 'u', 'i', 'o', 'p', 't', 'y']
const BOTTOM_ROW = ['z', 'x', 'c', 'v', 'n', 'm', 'b']

/**
 * 生成 2 位 Homerow 零碰撞候选编码列表（总计 26 * 26 = 676 个）
 */
export function generate2LetterCodes(alphabetOrder?: string[]): string[] {
    const letters = alphabetOrder && alphabetOrder.length >= 26
        ? alphabetOrder
        : [...HOMEROW, ...TOP_ROW, ...BOTTOM_ROW]

    const codes: string[] = []

    // 优先 1：双手主键区双击/交替对 (Homerow x Homerow) 81 对
    for (const c1 of HOMEROW) {
        for (const c2 of HOMEROW) {
            codes.push(`${c1}${c2}`)
        }
    }

    // 优先 2：主键区 x 上行键 (Homerow x Top)
    for (const c1 of HOMEROW) {
        for (const c2 of TOP_ROW) {
            codes.push(`${c1}${c2}`)
        }
    }

    // 优先 3：上行键 x 主键区 (Top x Homerow)
    for (const c1 of TOP_ROW) {
        for (const c2 of HOMEROW) {
            codes.push(`${c1}${c2}`)
        }
    }

    // 优先 4：主键区 x 下行键 (Homerow x Bottom)
    for (const c1 of HOMEROW) {
        for (const c2 of BOTTOM_ROW) {
            codes.push(`${c1}${c2}`)
        }
    }

    // 优先 5：其余全排列兜底（总计 676 个零碰撞编码）
    const set = new Set(codes)
    for (const c1 of letters) {
        for (const c2 of letters) {
            const pair = `${c1}${c2}`
            if (!set.has(pair)) {
                codes.push(pair)
                set.add(pair)
            }
        }
    }

    return codes
}

/**
 * 扫描可见行内的飞梭跳跃锚点：词首、驼峰边界、标点符号、Markdown 特殊触发符
 */
export function scanVisibleAnchors(
    lines: { line: number; text: string }[],
    cursorPosition?: { line: number; character: number },
): HintAnchor[] {
    const anchors: HintAnchor[] = []
    const curLine = cursorPosition?.line ?? (lines[0]?.line ?? 0)
    const curChar = cursorPosition?.character ?? 0

    // 锚点正则匹配：词首、驼峰边界、标点符号、Markdown 特殊触发符
    const wordPattern = /\b([a-zA-Z0-9_\u4e00-\u9fa5])|([a-z][A-Z])|([\[\]\(\)\{\}@#=<>|:;])/g

    for (const { line, text } of lines) {
        let match: RegExpExecArray | null
        wordPattern.lastIndex = 0

        while ((match = wordPattern.exec(text)) !== null) {
            const col = match.index

            // 跳过光标当前所在点
            if (line === curLine && col === curChar) continue

            // 曼哈顿物理距离权重（越靠近当前光标，权重越高，优先分配最好按的键）
            const lineDist = Math.abs(line - curLine)
            const charDist = Math.abs(col - curChar)
            const weight = lineDist * 12 + charDist

            anchors.push({ line, character: col, weight })
        }
    }

    // 距离从小到大排序
    return anchors.sort((a, b) => a.weight - b.weight)
}

/**
 * 为锚点分配无碰撞的 2 字母飞梭编码
 */
export function assignHintCodes(anchors: HintAnchor[], alphabetOrder?: string[]): HintTarget[] {
    const codes = generate2LetterCodes(alphabetOrder)
    const count = Math.min(anchors.length, codes.length)
    const targets: HintTarget[] = []

    for (let i = 0; i < count; i++) {
        targets.push({
            line: anchors[i].line,
            character: anchors[i].character,
            weight: anchors[i].weight,
            code: codes[i],
        })
    }

    return targets
}

/**
 * 飞梭输入状态机（两击键驱动）
 */
export class HintStateMachine {
    private buffer = ''

    constructor(private readonly targets: HintTarget[]) {}

    public get currentBuffer(): string {
        return this.buffer
    }

    public reset(): void {
        this.buffer = ''
    }

    public feed(keyInput: string): HintFeedResult {
        const key = keyInput.toLowerCase().trim()
        if (!key || key.length !== 1 || !/^[a-z]$/.test(key)) {
            return { status: 'miss', buffer: this.buffer, candidates: [] }
        }

        if (this.buffer.length === 0) {
            // 第一击：筛选所有以 key 开头的飞梭目标
            const matched = this.targets.filter(t => t.code.startsWith(key))
            if (matched.length === 0) {
                return { status: 'miss', buffer: '', candidates: [] }
            }
            this.buffer = key
            return {
                status: 'pending',
                buffer: key,
                candidates: matched,
            }
        }

        if (this.buffer.length === 1) {
            // 第二击：精确寻找 2 字母全匹配目标
            const full = `${this.buffer}${key}`
            const target = this.targets.find(t => t.code === full)
            if (target) {
                this.buffer = ''
                return {
                    status: 'matched',
                    target,
                    buffer: full,
                    candidates: [target],
                }
            }
            return {
                status: 'miss',
                buffer: this.buffer,
                candidates: [],
            }
        }

        this.buffer = ''
        return { status: 'miss', buffer: '', candidates: [] }
    }
}
