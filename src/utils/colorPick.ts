/**
 * 节点类型颜色自动选取：farthest-point 采样，解决固定轮转撞色的问��。
 *
 * 距离函数定义在 HSL 空间（色相环最短弧 + 饱和度/亮度差加权），
 * 每次选取"离所有已用色最近距离最大"的 palette 色；
 * palette 用完后走程序化候补（黄金角 hue 旋转 + 明暗交替），同样 max-min 选取。
 */

/** 策展 16 色：围绕色相环均匀分布 + 明暗交替 */
const DEFAULT_PALETTE: string[] = [
  '#ef4444', // 红（亮）
  '#0f766e', // 青（暗）
  '#f59e0b', // 琥珀（亮）
  '#1d4ed8', // 宝蓝（暗）
  '#10b981', // 翠绿（亮）
  '#a21caf', // 品紫（暗）
  '#84cc16', // 青柠（亮）
  '#e11d48', // 玫红（暗）
  '#14b8a6', // 湖绿（亮）
  '#b45309', // 赭棕（暗）
  '#8b5cf6', // 紫罗兰（亮）
  '#166534', // 松绿（暗）
  '#f97316', // 橙（亮）
  '#0e7490', // 深青（暗）
  '#ec4899', // 粉（亮）
  '#4d7c0f', // 橄榄（暗）
]

interface HSL {
  h: number // 0..360
  s: number // 0..1
  l: number // 0..1
}

function hexToHsl(hex: string): HSL | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const v = parseInt(m[1], 16)
  const r = ((v >> 16) & 0xff) / 255
  const g = ((v >> 8) & 0xff) / 255
  const b = (v & 0xff) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  if (d === 0) return { h: 0, s: 0, l }
  const s = d / (1 - Math.abs(2 * l - 1))
  let h: number
  if (max === r) h = 60 * (((g - b) / d) % 6)
  else if (max === g) h = 60 * ((b - r) / d + 2)
  else h = 60 * ((r - g) / d + 4)
  if (h < 0) h += 360
  return { h, s, l }
}

/** Δh_norm = 色相环最短弧 / 180；d = Δh_norm*2 + |Δs|*0.8 + |Δl|*0.6 */
export function colorDistance(a: string, b: string): number {
  const ca = hexToHsl(a)
  const cb = hexToHsl(b)
  if (!ca || !cb) return 0
  const dh = Math.abs(ca.h - cb.h)
  const dhNorm = Math.min(dh, 360 - dh) / 180
  return dhNorm * 2.0 + Math.abs(ca.s - cb.s) * 0.8 + Math.abs(ca.l - cb.l) * 0.6
}

function minDistanceToUsed(candidate: string, usedHSL: string[]): number {
  let min = Number.POSITIVE_INFINITY
  for (const u of usedHSL) {
    const d = colorDistance(candidate, u)
    if (d < min) min = d
  }
  return min
}

/** 程序化候补：黄金角 hue 旋转（137.5°×n）+ 明暗交替 */
function proceduralCandidates(n: number): string[] {
  const out: string[] = []
  for (let i = 0; i < n; i++) {
    const h = (137.5 * i) % 360
    const s = 0.72
    const l = i % 2 === 0 ? 0.55 : 0.38
    out.push(hslToHex(h, s, l))
  }
  return out
}

function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  let r = 0
  let g = 0
  let b = 0
  if (h < 60) [r, g, b] = [c, x, 0]
  else if (h < 120) [r, g, b] = [x, c, 0]
  else if (h < 180) [r, g, b] = [0, c, x]
  else if (h < 240) [r, g, b] = [0, x, c]
  else if (h < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  const to = (v: number) => Math.round((v + m) * 255).toString(16).padStart(2, '0')
  return `#${to(r)}${to(g)}${to(b)}`
}

/**
 *  farthest-point 选色：最大化"离最近已用色的距离"。
 *  usedColors 为空返回 palette[0]；palette 全用过后加入程序化候补池再选。
 */
export function pickDistantColor(usedColors: string[], palette: string[] = DEFAULT_PALETTE): string {
  if (!usedColors.length) return palette[0]
  const usedLower = usedColors.map(u => u.toLowerCase())
  const exhausted = palette.every(c => usedLower.includes(c))
  const pool = exhausted ? [...palette, ...proceduralCandidates(24)] : palette
  let best = pool[0]
  let bestD = -1
  for (const c of pool) {
    const d = minDistanceToUsed(c, usedColors)
    if (d > bestD) {
      bestD = d
      best = c
    }
  }
  return best
}

export { DEFAULT_PALETTE as COLOR_PALETTE }
