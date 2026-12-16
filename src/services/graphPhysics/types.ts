/**
 * 图物理引擎类型。「枚举器 × 力核」两层协议：
 *
 * - 力核（kernel）：对喂进来的一对粒子算力（怎么算），不自己找粒子对。
 *   沿单一参考方向表达两端受力——参考方向 i→j，正端（i）做 + 施加、反端（j）做 − 施加，
 *   非对称力（背景矩阵、有向边）由此天然表达。
 * - 枚举器（enumerator）：产出本帧的粒子对/边（怎么找），不自己算力。
 *   网格枚举 ctx=-1；边表枚举 ctx=边下标 k（edge-link 核取 per-edge 参数）。
 *
 * 算子/引擎/worker 三方共享的协议与接口定义。
 */

/** 沿边定律（按边类型下标） */
export interface GPLaw {
  linkStrength: number
  linkRadius: number
  directed: boolean
  /** 0..1：from 端加速度份额 */
  accelSplit: number
}

/** 静态施力者（sink）：固定点单端力。strength 正=吸引/负=排斥，radius 内线性衰减；不受力、不积分 */
export interface GPSinkConfig {
  /** 世界坐标（固定点中心） */
  x: number
  y: number
  strength: number
  radius: number
  /** 类型过滤：本地类型下标的 0/1 掩码（长度 = typeCount）；缺省 = 全部粒子 */
  typeMask?: Uint8Array
}

/** 引擎初始化配置（= worker init 消息体） */
export interface GPConfig {
  count: number
  typeCount: number
  /** 静态施力者（视图层 sink；空数组/缺省 = 无） */
  sinks?: GPSinkConfig[]
  /** 多标签 CSR：节点 i 的类型下标 = typeFlat[typeOff[i]..typeOff[i+1]) */
  typeOff: Uint32Array
  typeFlat: Uint16Array
  edgesAI: Int32Array
  edgesBI: Int32Array
  /** 0xFFFF = 该边类型不在定律表里（沿边力跳过） */
  edgesTI: Uint16Array
  /** 1=有向 */
  edgesDir: Uint8Array
  edgesSplit: Float32Array
  laws: GPLaw[]
  /** T*T 展平，行=受方 a，列=施方 b；缺失=0 */
  bgMatrix: Float32Array
  bgRadius: number
  width: number
  height: number
  /** 已有位置（延续布局）；缺失则螺旋初始化 */
  pos?: Float32Array
  /** 螺旋初始化/补位的确定性抖动种子（mulberry32）；缺省 = 无抖动（纯螺旋） */
  seed?: number
}

export type GPInMessage =
  | ({ t: 'init' } & GPConfig)
  | { t: 'resize'; width: number; height: number }
  | { t: 'pin'; index: number; x: number; y: number }
  | { t: 'unpin'; index: number }
  | { t: 'wake' }
  /** 实时更新 sink（拖拽）：全量替换；cfg 引用共享，原地改坐标亦可 */
  | { t: 'setSinks'; sinks: GPSinkConfig[] }
  /** 手动暂停/继续（定格研究涌现结构；薄壳标志，engine 不动） */
  | { t: 'pause' }
  | { t: 'resume' }

export type GPOutMessage =
  | { t: 'frame'; positions: Float32Array; energy: number }
  | { t: 'sleep'; energy: number }

/** 引擎暴露给力核/枚举器的只读状态视图（实现即 GraphPhysicsEngine 实例本身） */
export interface GPEngineState {
  readonly count: number
  readonly typeCount: number
  readonly width: number
  readonly height: number
  readonly px: Float32Array
  readonly py: Float32Array
  readonly vx: Float32Array
  readonly vy: Float32Array
  readonly typeOff: Uint32Array
  readonly typeFlat: Uint16Array
  readonly pinned: Uint8Array
  readonly edgesAI: Int32Array
  readonly edgesBI: Int32Array
  readonly edgesTI: Uint16Array
  readonly edgesDir: Uint8Array
  readonly edgesSplit: Float32Array
  /** 按边类型下标的定律参数 */
  readonly linkStrengthArr: Float32Array
  readonly linkRadiusArr: Float32Array
  /** T*T 展平，行=受方，列=施方 */
  readonly bgMat: Float32Array
  readonly bgRadius: number
  /** 均匀网格（引擎每帧重建；枚举器只读） */
  readonly gridCell: number
  readonly gridCols: number
  readonly gridRows: number
  readonly gridHead: Int32Array
  readonly gridNext: Int32Array
}

/**
 * 对受力累加器：沿 i→j 参考方向表达——f0 为正端（i/from）受力，f1 为反端（j/to）受力（引擎做 − 施加）。
 * end = 施加端约束：'both'（默认）两端各按 f0/f1 施加；'i' 只施加正端；'j' 只施加反端。
 * 单向力（sink：力只作用于粒子端、中心不受力/不反作用）由 end:'i'|'j' 表达；同挂载多核需语义一致。
 */
export interface GPForceAccum {
  f0: number
  f1: number
  end: 'both' | 'i' | 'j'
}

/** 单粒子受力累加器 */
export interface GPSelfAccum {
  ax: number
  ay: number
}

/**
 * 力核（pair 核）：对一对粒子算力。ctx 由枚举器解释——
 * edge-list 枚举 = 边下标 k；其余枚举器 = -1（核不得依赖）。
 */
export interface GPPairKernel {
  id: string
  pair(
    state: GPEngineState,
    ctx: number,
    i: number,
    j: number,
    dist: number,
    ux: number,
    uy: number,
    out: GPForceAccum,
  ): void
}

/** 力核（per-particle 核）：每个粒子每步调一次（向心力等全局项） */
export interface GPSelfKernel {
  id: string
  self(state: GPEngineState, i: number, out: GPSelfAccum): void
}

/**
 * 枚举器（enumerator）：产出本帧的粒子对/边，每对调一次 visit。
 * 参考方向一律 i→j（边表枚举 i=from、j=to）。
 */
export type GPVisit = (ctx: number, i: number, j: number, dist: number, ux: number, uy: number) => void

export interface GPEnumerator {
  id: string
  enumerate(state: GPEngineState, visit: GPVisit): void
}

/**
 * 球枚举器（sink）：以固定点为中心、radius 为半径的对枚举——产出 (粒子, 虚拟中心) 对，
 * 参考方向 i→j = 粒子→中心（ux,uy 指向中心）。只枚举粒子端（j 为虚拟下标，不读写）。
 */
export interface GPBallEnumerator extends GPEnumerator {
  cx: number
  cy: number
  radius: number
}

/** 挂载：枚举器 × 力核。同一力核可挂到不同枚举器上。 */
export interface GPMount {
  enumerator: GPEnumerator
  kernels: GPPairKernel[]
}

/** 自挂载：一组 per-particle 核（“枚举器” trivially = 全体粒子，不单独建模） */
export interface GPSelfMount {
  kernels: GPSelfKernel[]
}

/** 引擎算子栈 = 挂载表；buildOpStack 从配置组装 */
export interface GPOpStack {
  mounts: GPMount[]
  selfMounts: GPSelfMount[]
}
