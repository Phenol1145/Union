export const WINDOW_DIMENSIONS = ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7'] as const
export type WindowDimension = typeof WINDOW_DIMENSIONS[number]

export type TriState = 0 | 1 | 2

export type VectorState = Record<WindowDimension, TriState>

export const INITIAL_VECTOR_STATE: Readonly<VectorState> = Object.freeze({
    W1: 0,
    W2: 0,
    W3: 0,
    W4: 0,
    W5: 0,
    W6: 0,
    W7: 0,
})

/** 计算 7 位向量紧凑哈希（如 "2000000"） */
export function getVectorHash(state: VectorState): string {
    return `${state.W1}${state.W2}${state.W3}${state.W4}${state.W5}${state.W6}${state.W7}`
}

/** 从 7 位哈希反解向量 */
export function parseVectorHash(hash: string): VectorState {
    const chars = hash.trim().slice(0, 7).split('')
    const state: VectorState = { ...INITIAL_VECTOR_STATE }
    WINDOW_DIMENSIONS.forEach((dim, idx) => {
        const val = parseInt(chars[idx] ?? '0', 10)
        state[dim] = (val === 1 ? 1 : val === 2 ? 2 : 0) as TriState
    })
    return normalizeVector(state)
}

/** 获取当前处于聚焦态 (2) 的视窗，若均未聚焦则返回 null */
export function getFocusedDimension(state: VectorState): WindowDimension | null {
    for (const dim of WINDOW_DIMENSIONS) {
        if (state[dim] === 2) return dim
    }
    return null
}

/**
 * 状态 2 唯一性约束归一化：
 * 确保全向量中最多只有 1 个分量为 2。
 */
export function normalizeVector(
    state: VectorState,
    preferredFocused?: WindowDimension | null,
): VectorState {
    const result: VectorState = { ...state }
    const focusedDims = WINDOW_DIMENSIONS.filter(d => result[d] === 2)

    if (focusedDims.length <= 1) {
        for (const dim of WINDOW_DIMENSIONS) {
            const v = result[dim]
            result[dim] = v === 2 ? 2 : v === 1 ? 1 : 0
        }
        return result
    }

    const winner = (preferredFocused && result[preferredFocused] === 2)
        ? preferredFocused
        : focusedDims[0]

    for (const dim of WINDOW_DIMENSIONS) {
        if (dim === winner) {
            result[dim] = 2
        } else if (result[dim] === 2) {
            result[dim] = 1
        } else {
            result[dim] = result[dim] === 1 ? 1 : 0
        }
    }

    return result
}
