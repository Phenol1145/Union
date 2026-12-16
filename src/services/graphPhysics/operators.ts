/**
 * 「枚举器 × 力核」注册表。换力学 = 加/换核或改挂载（buildOpStack），
 * 引擎核心（graphPhysics/engine.ts）永远不改。
 *
 * 数学洞察（用户拍板）：边引起的力学作用与标签力在数学上是同一件事——
 * 边只是稀疏化的关系。repulsion/bg-matrix 核挂在网格枚举器上（稠密枚举），
 * edge-link 核挂在边表枚举器上（稀疏枚举），二者是同一对对力核的两个挂载实例；
 * 而邻域扫描预算 clamp(6e6/n,64,256) 使稠密力在大 n 下本就是随机稀疏采样。
 * sink（阶段三）= ball 枚举器 × 单向 sink 核：固定点半径对枚举，力只施加于粒子端（end:'i'）。
 *
 * 约定：pair 核的 out 沿「单一参考方向」表达受力——沿 i→j（边表枚举 i=from、j=to）。
 * 引擎统一施加：参考方正端 +、反端 −。非对称力（背景矩阵、有向边）由此天然表达。
 */
import type {
  GPPairKernel, GPSelfKernel, GPEnumerator, GPBallEnumerator, GPOpStack, GPConfig,
  GPSinkConfig, GPMount,
} from './types'

// ---------- 力核（kernel） ----------

/** 通用短程排斥（防重叠，两端等量反向） */
export const REPULSION_RADIUS = 26
const REPULSION_FORCE = 1.4

export const REPULSION_KERNEL_ID = 'repulsion'
export const BG_MATRIX_KERNEL_ID = 'bg-matrix'
export const EDGE_LINK_KERNEL_ID = 'edge-link'
export const CENTERING_KERNEL_ID = 'centering'

const repulsionKernel: GPPairKernel = {
  id: REPULSION_KERNEL_ID,
  pair(_s, _ctx, _i, _j, dist, _ux, _uy, out) {
    if (dist < REPULSION_RADIUS) {
      const f = -REPULSION_FORCE * (1 - dist / REPULSION_RADIUS)
      out.f0 += f
      out.f1 += f
    }
  },
}

/** 类型间背景力矩阵：f0 = Σ_{a∈i}Σ_{b∈j} M[a][b]·(1−d/R)（正=吸引），f1 取转置项（允许非对称） */
function createBgMatrixKernel(): GPPairKernel {
  return {
    id: BG_MATRIX_KERNEL_ID,
    pair(s, _ctx, i, j, dist, _ux, _uy, out) {
      if (dist >= s.bgRadius) return
      const T = Math.max(1, s.typeCount)
      const fall = 1 - dist / s.bgRadius
      const i0 = s.typeOff[i], i1 = s.typeOff[i + 1]
      const j0 = s.typeOff[j], j1 = s.typeOff[j + 1]
      let mi = 0
      for (let a = i0; a < i1; a++) {
        const row = s.typeFlat[a] * T
        for (let b = j0; b < j1; b++) mi += s.bgMat[row + s.typeFlat[b]]
      }
      let mj = 0
      for (let b = j0; b < j1; b++) {
        const row = s.typeFlat[b] * T
        for (let a = i0; a < i1; a++) mj += s.bgMat[row + s.typeFlat[a]]
      }
      out.f0 += mi * fall
      out.f1 += mj * fall
    },
  }
}

/** 沿边力统一核：F = linkStrength·(1−d/R) 沿 from→to；无向各 F/2，有向 from F·split / to F·(1−split) */
const edgeLinkKernel: GPPairKernel = {
  id: EDGE_LINK_KERNEL_ID,
  pair(s, k, _i, _j, dist, _ux, _uy, out) {
    const ti = s.edgesTI[k]
    if (ti === 0xffff) return
    const r = s.linkRadiusArr[ti]
    if (dist >= r) return
    const F = s.linkStrengthArr[ti] * (1 - dist / r)
    if (s.edgesDir[k]) {
      const split = s.edgesSplit[k]
      out.f0 += F * split
      out.f1 += F * (1 - split)
    } else {
      const half = F / 2
      out.f0 += half
      out.f1 += half
    }
  },
}

/** 弱向心力（把粒子温和地拉向盒中心，防漂移散架） */
export function createCenteringKernel(strength: number): GPSelfKernel {
  return {
    id: CENTERING_KERNEL_ID,
    self(s, i, out) {
      out.ax += (s.width / 2 - s.px[i]) * strength
      out.ay += (s.height / 2 - s.py[i]) * strength
    },
  }
}

/** 重力常数（默认向心强度） */
export const GRAVITY = 0.0015

/** 单向 sink 力核 id（ball 枚举器专用） */
export const SINK_KERNEL_ID = 'sink'

/**
 * 单向 sink 力核：F = strength·(1−dist/radius) 沿「粒子→中心」方向只施加于粒子端。
 * 参考方向 i→j = 粒子→中心：正端（i=粒子）做 + 施加 = 向心（strength>0 吸引、<0 排斥）；
 * end:'i' = 单端施加——无反作用、中心不受力、不积分。types 过滤按本地类型掩码（命中任一标签才受力）。
 */
export function createSinkKernel(cfg: GPSinkConfig): GPPairKernel {
  return {
    id: SINK_KERNEL_ID,
    pair(s, _ctx, i, _j, dist, _ux, _uy, out) {
      const mask = cfg.typeMask
      if (mask) {
        const i0 = s.typeOff[i], i1 = s.typeOff[i + 1]
        let hit = false
        for (let a = i0; a < i1; a++) {
          if (mask[s.typeFlat[a]]) { hit = true; break }
        }
        if (!hit) return
      }
      out.f0 += cfg.strength * (1 - dist / cfg.radius)
      out.end = 'i'
    },
  }
}

// ---------- 枚举器（enumerator） ----------

export const GRID_BY_TYPE_ENUM_ID = 'grid-by-type'
export const EDGE_LIST_ENUM_ID = 'edge-list'
export const BALL_ENUM_ID = 'ball'

// 邻域扫描预算：限制每粒子每步的候选邻居数（稠密大图时远超截断半径内邻居数）。
// 采样噪声 → 系统处于"沸腾汤"稳态；配合墙钟自动退火冻结。
const NEIGHBOR_BUDGET_BASE = 6_000_000
const NEIGHBOR_BUDGET_MIN = 64
const NEIGHBOR_BUDGET_MAX = 256

/**
 * 网格 × 类型枚举：均匀网格 3×3 邻格扫描，只产 j>i 的对。
 * 类型测试在力核里做（bg-matrix 按标签对取矩阵元）——枚举与力学解耦。
 * 含邻居预算与确定性微扰（代替随机，保证可收敛休眠）。
 */
function createGridByTypeEnumerator(): GPEnumerator {
  return {
    id: GRID_BY_TYPE_ENUM_ID,
    enumerate(s, visit) {
      const n = s.count
      const { px, py } = s
      const budget = Math.max(NEIGHBOR_BUDGET_MIN, Math.min(NEIGHBOR_BUDGET_MAX, Math.floor(NEIGHBOR_BUDGET_BASE / n)))
      for (let i = 0; i < n; i++) {
        const xi = px[i]
        const yi = py[i]
        let cx = (xi / s.gridCell) | 0
        let cy = (yi / s.gridCell) | 0
        if (cx < 0) cx = 0
        else if (cx >= s.gridCols) cx = s.gridCols - 1
        if (cy < 0) cy = 0
        else if (cy >= s.gridRows) cy = s.gridRows - 1
        let examined = 0
        let done = false
        for (let gy = cy - 1; gy <= cy + 1 && !done; gy++) {
          if (gy < 0 || gy >= s.gridRows) continue
          for (let gx = cx - 1; gx <= cx + 1 && !done; gx++) {
            if (gx < 0 || gx >= s.gridCols) continue
            let j = s.gridHead[gy * s.gridCols + gx]
            while (j !== -1) {
              if (j > i) {
                if (++examined > budget) {
                  done = true
                  break
                }
                let dx = px[j] - xi
                let dy = py[j] - yi
                let d2 = dx * dx + dy * dy
                if (d2 < 1e-6) {
                  // 确定性微扰（代替随机，保证可收敛休眠）
                  dx = (((i + 1) * 2654435761) % 1000) / 1000 - 0.5
                  dy = (((j + 1) * 40503) % 1000) / 1000 - 0.5
                  d2 = dx * dx + dy * dy + 1e-6
                }
                const dist = Math.sqrt(d2)
                visit(-1, i, j, dist, dx / dist, dy / dist)
              }
              j = s.gridNext[j]
            }
          }
        }
      }
    },
  }
}

/** 边表枚举：每条边产一对（ctx=边下标 k），可超出邻格半径 */
function createEdgeListEnumerator(): GPEnumerator {
  return {
    id: EDGE_LIST_ENUM_ID,
    enumerate(s, visit) {
      const { px, py, edgesAI, edgesBI } = s
      for (let k = 0; k < edgesAI.length; k++) {
        const a = edgesAI[k]
        const b = edgesBI[k]
        const dx = px[b] - px[a]
        const dy = py[b] - py[a]
        const dist = Math.sqrt(dx * dx + dy * dy) || 1
        visit(k, a, b, dist, dx / dist, dy / dist)
      }
    },
  }
}

/**
 * 球枚举器（sink）：以固定点为中心、radius 为半径的对枚举（粒子 × 虚拟中心）。
 * 复用引擎均匀网格：只扫覆盖圆包围盒的网格列/行；参考方向 i→j = 粒子→中心。
 * cx/cy/radius 经 getter 共享 cfg 引用——setSinks 原地改坐标即时生效。
 */
export function createBallEnumerator(cfg: { x: number; y: number; radius: number }): GPBallEnumerator {
  return {
    id: BALL_ENUM_ID,
    get cx() { return cfg.x },
    get cy() { return cfg.y },
    get radius() { return cfg.radius },
    enumerate(s, visit) {
      const r = cfg.radius
      if (!(r > 0)) return
      const r2 = r * r
      const cell = s.gridCell
      let gx0 = Math.floor((cfg.x - r) / cell)
      let gy0 = Math.floor((cfg.y - r) / cell)
      let gx1 = Math.floor((cfg.x + r) / cell)
      let gy1 = Math.floor((cfg.y + r) / cell)
      if (gx0 < 0) gx0 = 0
      if (gy0 < 0) gy0 = 0
      if (gx1 >= s.gridCols) gx1 = s.gridCols - 1
      if (gy1 >= s.gridRows) gy1 = s.gridRows - 1
      const { px, py } = s
      for (let gy = gy0; gy <= gy1; gy++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          let p = s.gridHead[gy * s.gridCols + gx]
          while (p !== -1) {
            const dx = cfg.x - px[p]
            const dy = cfg.y - py[p]
            const d2 = dx * dx + dy * dy
            // d2≈0：粒子恰在中心，无方向——跳过（下一步微扰后自然获得方向）
            if (d2 < r2 && d2 > 1e-6) {
              const dist = Math.sqrt(d2)
              visit(-1, p, -1, dist, dx / dist, dy / dist)
            }
            p = s.gridNext[p]
          }
        }
      }
    },
  }
}

/** sink 挂载组装：每个 sink = ball 枚举器 × 单向 sink 核（cfg 引用共享） */
export function createSinkMounts(sinks: GPSinkConfig[]): GPMount[] {
  return sinks.map(cfg => ({
    enumerator: createBallEnumerator(cfg),
    kernels: [createSinkKernel(cfg)],
  }))
}

// ---------- 栈组装 ----------

/**
 * 从初始化配置组装算子栈（挂载表）。
 * 未来 YAML forces 段、预设、sink 都在这里加挂载——引擎与 worker 协议不动。
 */
export function buildOpStack(cfg: GPConfig): GPOpStack {
  const gridKernels: GPPairKernel[] = [repulsionKernel]
  if (cfg.bgRadius > 0 && cfg.bgMatrix.length > 0) gridKernels.push(createBgMatrixKernel())
  return {
    mounts: [
      { enumerator: createGridByTypeEnumerator(), kernels: gridKernels },
      { enumerator: createEdgeListEnumerator(), kernels: [edgeLinkKernel] },
    ],
    selfMounts: [{ kernels: [createCenteringKernel(GRAVITY)] }],
  }
}

export const builtinKernels = {
  repulsionKernel,
  createBgMatrixKernel,
  edgeLinkKernel,
  createCenteringKernel,
  createSinkKernel,
}

export const builtinEnumerators = {
  createGridByTypeEnumerator,
  createEdgeListEnumerator,
  createBallEnumerator,
}
