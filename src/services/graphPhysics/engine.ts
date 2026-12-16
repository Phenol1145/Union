/**
 * 图物理引擎核心——唯一固定部分。
 *
 * 每帧：重建均匀网格 → 各挂载的枚举器产对 → 每对喂挂载的力核求力累加
 * （参考方向 i→j，正端 +、反端 −）→ 积分器（自核 + 阻尼/限速/边界/自动退火）。
 * 换力学不要改这里：新增/替换力核或枚举器（operators.ts）或调整挂载组装即可。
 * 与 worker 无关的纯 TS，可被 worker 包裹，也可在主线程跑小图/测试。
 */
import type {
  GPConfig, GPEngineState, GPOpStack, GPInMessage, GPForceAccum, GPMount, GPSinkConfig,
} from './types'
import { buildOpStack, REPULSION_RADIUS, createSinkMounts } from './operators'
import { mulberry32 } from './presets'

const DAMPING = 0.86
const MAX_SPEED = 4
const BOUND_MARGIN = 8

// 自动退火（按墙钟）：无交互 COOL_AFTER_MS 后开始加大阻尼，COOL_LEN_MS 内降到 COOL_DAMPING。
const COOL_AFTER_MS = 8000
const COOL_LEN_MS = 4000
const COOL_DAMPING = 0.01

export class GraphPhysicsEngine implements GPEngineState {
  // ---------- GPEngineState ----------
  count = 0
  typeCount = 0
  width = 440
  height = 320
  px = new Float32Array(0)
  py = new Float32Array(0)
  vx = new Float32Array(0)
  vy = new Float32Array(0)
  typeOff = new Uint32Array(0)
  typeFlat = new Uint16Array(0)
  pinned = new Uint8Array(0)
  edgesAI = new Int32Array(0)
  edgesBI = new Int32Array(0)
  edgesTI = new Uint16Array(0)
  edgesDir = new Uint8Array(0)
  edgesSplit = new Float32Array(0)
  linkStrengthArr = new Float32Array(0)
  linkRadiusArr = new Float32Array(0)
  bgMat = new Float32Array(0)
  bgRadius = 0

  /** 当前最大沿边半径（网格 cell 尺寸的组成部分） */
  private maxLinkRadius = 0
  private pinCount = 0
  private stack: GPOpStack = { mounts: [], selfMounts: [] }
  /** 基础挂载（grid/edge；setSinks 时与 sink 挂载重组算子栈） */
  private baseMounts: GPMount[] = []

  // 网格（每步 rebuildGrid 重建；枚举器只读）
  gridCell = 26
  gridCols = 1
  gridRows = 1
  gridHead = new Int32Array(0)
  gridNext = new Int32Array(0)

  // 退火状态
  damping = DAMPING
  private calmSince = 0

  /** 螺旋初始化/补位的确定性抖动（mulberry32；seed 缺省 = 0 抖动，保持旧行为） */
  private jitter: (() => number) | null = null

  constructor(private now: () => number = () => performance.now()) {}

  markInteraction(): void {
    this.damping = DAMPING
    this.calmSince = this.now()
  }

  init(cfg: GPConfig): void {
    this.jitter = cfg.seed !== undefined ? mulberry32(cfg.seed) : null
    this.count = cfg.count
    this.typeCount = cfg.typeCount
    this.width = cfg.width
    this.height = cfg.height
    this.typeOff = cfg.typeOff
    this.typeFlat = cfg.typeFlat
    this.edgesAI = cfg.edgesAI
    this.edgesBI = cfg.edgesBI
    this.edgesTI = cfg.edgesTI
    this.edgesDir = cfg.edgesDir
    this.edgesSplit = cfg.edgesSplit
    this.bgMat = cfg.bgMatrix
    this.bgRadius = cfg.bgRadius
    this.px = new Float32Array(this.count)
    this.py = new Float32Array(this.count)
    this.vx = new Float32Array(this.count)
    this.vy = new Float32Array(this.count)
    this.pinned = new Uint8Array(this.count)
    this.pinCount = 0

    const lawCount = cfg.laws.length
    this.linkStrengthArr = new Float32Array(Math.max(1, lawCount))
    this.linkRadiusArr = new Float32Array(Math.max(1, lawCount))
    this.maxLinkRadius = 0
    for (let li = 0; li < lawCount; li++) {
      this.linkStrengthArr[li] = cfg.laws[li].linkStrength
      this.linkRadiusArr[li] = cfg.laws[li].linkRadius
      if (cfg.laws[li].linkRadius > this.maxLinkRadius) this.maxLinkRadius = cfg.laws[li].linkRadius
    }

    this.stack = buildOpStack(cfg)
    this.baseMounts = this.stack.mounts

    this.setSinks(cfg.sinks ?? [])

    if (cfg.pos && cfg.pos.length >= this.count * 2) {
      this.seedFromPositions(cfg.pos)
    } else {
      this.spiralInit()
    }
    this.markInteraction()
  }

  /**
   * 实时更新 sink（拖拽/增删）：全量替换并重组 sink 挂载；引用共享，
   * 调用方也可以原地改 cfg.x/y 后随帧生效。唤醒退火（交互语义）。
   */
  setSinks(sinks: GPSinkConfig[]): void {
    this.stack.mounts = [...this.baseMounts, ...createSinkMounts(sinks)]
    this.markInteraction()
  }

  /** 低差异螺旋（黄金角）初始化；有种子时叠加确定性抖动（同种子同散布，重跑可复现） */
  private spiralInit(): void {
    const c = this.spiralScale()
    const cx = this.width / 2
    const cy = this.height / 2
    const GA = 2.399963229728653
    for (let i = 0; i < this.count; i++) {
      const r = c * Math.sqrt(i + 0.5)
      const th = i * GA
      this.px[i] = cx + r * Math.cos(th) + this.jitterDelta()
      this.py[i] = cy + r * Math.sin(th) + this.jitterDelta()
      this.vx[i] = 0
      this.vy[i] = 0
    }
  }

  /** 抖动幅度 ≈ 相邻螺旋点间距（√n 缩放后约 2·c），打散完美对称但不破坏整体散布 */
  private jitterDelta(): number {
    if (!this.jitter) return 0
    return (this.jitter() - 0.5) * 2 * this.spiralScale()
  }

  private spiralScale(): number {
    const maxR = Math.max(10, Math.min(this.width, this.height) / 2 - BOUND_MARGIN - 2)
    return maxR / Math.sqrt(Math.max(1, this.count))
  }

  /** 延续上次位置；新增/坏点用螺旋补位 */
  private seedFromPositions(pos: Float32Array): void {
    const c = this.spiralScale()
    const cx = this.width / 2
    const cy = this.height / 2
    const GA = 2.399963229728653
    for (let i = 0; i < this.count; i++) {
      const x = pos[i * 2]
      const y = pos[i * 2 + 1]
      if (Number.isFinite(x) && Number.isFinite(y)) {
        this.px[i] = x
        this.py[i] = y
      } else {
        const r = c * Math.sqrt(i + 0.5)
        const th = i * GA
        this.px[i] = cx + r * Math.cos(th) + this.jitterDelta()
        this.py[i] = cy + r * Math.sin(th) + this.jitterDelta()
      }
      this.vx[i] = 0
      this.vy[i] = 0
    }
  }

  resize(width: number, height: number): void {
    this.width = width
    this.height = height
    this.markInteraction()
  }

  pin(index: number, x: number, y: number): void {
    if (index < 0 || index >= this.count) return
    if (!this.pinned[index]) {
      this.pinned[index] = 1
      this.pinCount++
    }
    this.px[index] = x
    this.py[index] = y
    this.vx[index] = 0
    this.vy[index] = 0
    this.markInteraction()
  }

  unpin(index: number): void {
    if (index < 0 || index >= this.count || !this.pinned[index]) return
    this.pinned[index] = 0
    this.pinCount--
    this.markInteraction()
  }

  /** 推进一个物理步，返回平均动能 */
  step(): number {
    const n = this.count
    if (!n) return 0
    const { px, py, vx, vy, pinned } = this

    this.rebuildGrid()

    // 对枚举：每个挂载 = 枚举器 × 力核。每对沿参考方向 i→j 求力累加，
    // 正端（i）+ 施加、反端（j）− 施加；end 约束施加端（'i'|'j' = 单向单端，sink 用）。
    const pinnedAny = this.pinCount > 0
    const acc: GPForceAccum = { f0: 0, f1: 0, end: 'both' }
    const mounts = this.stack.mounts
    for (let m = 0; m < mounts.length; m++) {
      const kernels = mounts[m].kernels
      mounts[m].enumerator.enumerate(this, (ctx, i, j, dist, ux, uy) => {
        acc.f0 = 0
        acc.f1 = 0
        acc.end = 'both'
        for (let o = 0; o < kernels.length; o++) {
          kernels[o].pair(this, ctx, i, j, dist, ux, uy, acc)
        }
        // 经断言读 end：力核回调可能改成联合类型内的其它值（TS 流窄化在此不穿透回调）
        const end = acc.end as GPForceAccum['end']
        if (acc.f0 !== 0 && end !== 'j' && (!pinnedAny || !pinned[i])) {
          vx[i] += acc.f0 * ux
          vy[i] += acc.f0 * uy
        }
        if (acc.f1 !== 0 && end !== 'i' && (!pinnedAny || !pinned[j])) {
          vx[j] -= acc.f1 * ux
          vy[j] -= acc.f1 * uy
        }
      })
    }

    // 积分：自核（向心）+ 阻尼 + 限速 + 边界；返回平均动能
    if (this.pinCount === 0) {
      const calmMs = this.now() - this.calmSince
      if (calmMs > COOL_AFTER_MS) {
        const k = Math.min(1, (calmMs - COOL_AFTER_MS) / COOL_LEN_MS)
        this.damping = DAMPING + (COOL_DAMPING - DAMPING) * k
      }
    }
    const selfMounts = this.stack.selfMounts
    const sAcc = { ax: 0, ay: 0 }
    let energy = 0
    for (let i = 0; i < n; i++) {
      if (pinned[i]) {
        vx[i] = 0
        vy[i] = 0
        continue
      }
      sAcc.ax = 0
      sAcc.ay = 0
      for (let m = 0; m < selfMounts.length; m++) {
        const kernels = selfMounts[m].kernels
        for (let o = 0; o < kernels.length; o++) {
          kernels[o].self(this, i, sAcc)
        }
      }
      vx[i] += sAcc.ax
      vy[i] += sAcc.ay
      vx[i] *= this.damping
      vy[i] *= this.damping
      const v2 = vx[i] * vx[i] + vy[i] * vy[i]
      if (v2 > MAX_SPEED * MAX_SPEED) {
        const s = MAX_SPEED / Math.sqrt(v2)
        vx[i] *= s
        vy[i] *= s
      }
      let x = px[i] + vx[i]
      let y = py[i] + vy[i]
      if (x < BOUND_MARGIN) x = BOUND_MARGIN
      else if (x > this.width - BOUND_MARGIN) x = this.width - BOUND_MARGIN
      if (y < BOUND_MARGIN) y = BOUND_MARGIN
      else if (y > this.height - BOUND_MARGIN) y = this.height - BOUND_MARGIN
      px[i] = x
      py[i] = y
      energy += vx[i] * vx[i] + vy[i] * vy[i]
    }
    return energy / n
  }

  private rebuildGrid(): void {
    const n = this.count
    const { px, py } = this
    this.gridCell = Math.max(1, Math.max(REPULSION_RADIUS, this.bgRadius, this.maxLinkRadius))
    this.gridCols = Math.max(1, Math.ceil(this.width / this.gridCell))
    this.gridRows = Math.max(1, Math.ceil(this.height / this.gridCell))
    const cells = this.gridCols * this.gridRows
    if (this.gridHead.length < cells) this.gridHead = new Int32Array(cells)
    this.gridHead.fill(-1, 0, cells)
    if (this.gridNext.length < n) this.gridNext = new Int32Array(n)
    for (let i = 0; i < n; i++) {
      let cx = (px[i] / this.gridCell) | 0
      let cy = (py[i] / this.gridCell) | 0
      if (cx < 0) cx = 0
      else if (cx >= this.gridCols) cx = this.gridCols - 1
      if (cy < 0) cy = 0
      else if (cy >= this.gridRows) cy = this.gridRows - 1
      const c = cy * this.gridCols + cx
      this.gridNext[i] = this.gridHead[c]
      this.gridHead[c] = i
    }
  }
}

export type { GPInMessage }
