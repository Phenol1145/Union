// 快速自证：连续取 12 个颜色，断言相邻选取的 min-distance > 0.25 且都在 palette/候补里
import { pickDistantColor, colorDistance, COLOR_PALETTE } from '../src/utils/colorPick'

const used: string[] = []
const picks: string[] = []
for (let i = 0; i < 12; i++) {
  const c = pickDistantColor(used)
  picks.push(c)
  used.push(c)
}
console.log('picks:', picks.join(' '))

let minAdj = Number.POSITIVE_INFINITY
for (let i = 1; i < picks.length; i++) {
  minAdj = Math.min(minAdj, colorDistance(picks[i], picks[i - 1]))
}
const inPool = picks.every(c =>
  COLOR_PALETTE.includes(c) || /^#[0-9a-f]{6}$/.test(c),
)
console.log('min adjacent distance:', minAdj.toFixed(3))
if (!(minAdj > 0.25)) throw new Error(`min adjacent distance ${minAdj} <= 0.25`)
if (!inPool) throw new Error('some pick outside palette/fallback')
// 用空 used 时返回 palette[0]
if (pickDistantColor([]) !== COLOR_PALETTE[0]) throw new Error('empty used should return palette[0]')
console.log('colorPick self-check OK')
