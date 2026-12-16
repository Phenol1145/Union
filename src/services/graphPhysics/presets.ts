/**
 * 力学预设：背景力矩阵/算子栈的生成器（对应 particle-life 的 MatrixGenerator）。
 * 滑条面板与 YAML forces 段共用这里。
 */
import type { GPConfig } from './types'

export type BgMatrixPreset =
  | 'community'      // 同种相吸、异种无关（社区发现）
  | 'standard'       // 全物种弱吸引 + 同种稍强
  | 'attract-all'    // 全域吸引
  | 'repel-all'      // 全域排斥
  | 'random-full'    // 全矩阵随机（非对称，有方向）
  | 'random-symmetric' // 对称随机

/** mulberry32：可复现随机（配合视图 seed） */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 生成 T×T 背景力矩阵（行=受方，列=施方；community/standard/symmetric 为对称阵） */
export function generateBgMatrix(preset: BgMatrixPreset, typeCount: number, seed = 1): Float32Array {
  const T = Math.max(1, typeCount)
  const m = new Float32Array(T * T)
  const rng = mulberry32(seed)
  switch (preset) {
    case 'community':
      for (let a = 0; a < T; a++) m[a * T + a] = 0.12
      break
    case 'standard':
      for (let a = 0; a < T; a++) {
        for (let b = 0; b < T; b++) m[a * T + b] = a === b ? 0.08 : 0.03
      }
      break
    case 'attract-all':
      m.fill(0.15)
      break
    case 'repel-all':
      m.fill(-0.15)
      break
    case 'random-full':
      for (let i = 0; i < m.length; i++) m[i] = (rng() - 0.5) * 0.6
      break
    case 'random-symmetric': {
      for (let a = 0; a < T; a++) {
        for (let b = a; b < T; b++) {
          const v = (rng() - 0.5) * 0.6
          m[a * T + b] = v
          m[b * T + a] = v
        }
      }
      break
    }
  }
  return m
}

/** 应用预设到 init 配置（返回新矩阵；不改其余字段） */
export function applyBgPreset(cfg: GPConfig, preset: BgMatrixPreset, seed = 1): Float32Array {
  return generateBgMatrix(preset, cfg.typeCount, seed)
}
