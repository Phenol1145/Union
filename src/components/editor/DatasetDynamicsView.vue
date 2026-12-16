<template>
  <div ref="rootRef" class="ddv-root" @keydown="handleRootKeydown">
    <canvas
      ref="canvasRef"
      class="ddv-canvas"
      :style="{ cursor: 'default' }"
      tabindex="0"
      @pointerdown="handlePointerDown"
      @pointermove="handlePointerMove"
      @pointerup="handlePointerUp"
      @pointerleave="handlePointerLeave"
    ></canvas>

    <!-- 顶部：数据集名 + 行/组规模 + 模拟状态徽标 -->
    <div class="ddv-head">
      <span class="ddv-title">{{ dataset.name }}</span>
      <span class="ddv-meta">{{ rowCount }} 行 · {{ groups.length }} 组 ·
        <button
          class="ddv-sim-badge"
          :class="{ paused: paused || simState !== 'running' }"
          :title="paused ? '继续运行（Space）' : '暂停（Space）'"
          @mousedown.prevent
          @click.stop="togglePause"
        >{{ paused ? '⏸ 暂停' : simState === 'running' ? '▶ 运行' : '⏸ 休眠' }}</button>
      </span>
    </div>

    <!-- 行数截断提示 -->
    <div v-if="truncated" class="ddv-warn">
      共 {{ dataset.rows.length }} 行，仅显示前 {{ MAX_ROWS }} 行（防止卡顿）
    </div>

    <!-- 空态 -->
    <div v-if="viewState !== 'ok'" class="ddv-empty">
      <template v-if="viewState === 'no-columns'">空数据集：先在「表格」页建列（「＋列」），再回来看动力学。</template>
      <template v-else>还没有行：先在「表格」页「＋ 添加行」。</template>
    </div>

    <!-- 底部：分组图例（sink 选中时 = typeFilter 选择，同阶段三交互） -->
    <div v-if="groups.length" class="ddv-legend">
      <div
        v-for="(g, i) in groups"
        :key="g.key"
        class="ddv-chip"
        :class="{ 'ddv-chip-filter': selectedSinkIdx !== null, 'ddv-chip-filter-on': selectedSinkIdx !== null && sinkTypeFilter.has(g.key) }"
      >
        <button
          class="ddv-chip-name"
          :title="chipTitle(g, i)"
          @mousedown.prevent
          @click.stop="onChipClick(g)"
        >
          <span class="ddv-dot" :style="{ background: g.color }"></span>{{ g.key }}<span class="ddv-chip-count">{{ g.count }}</span>
        </button>
      </div>
      <span class="ddv-hint">
        <template v-if="selectedSinkIdx !== null">S{{ selectedSinkIdx + 1 }}：点图例切 typeFilter · 拖拽移动 · Del 删除</template>
        <template v-else>s 吸引子 · S 排斥子 · 点 sink 选中/拖拽 · Space 暂停 · Esc 取消</template>
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import type { Dataset } from '@/types'
import type { GPInMessage, GPOutMessage, GPSinkConfig } from '@/services/graphPhysics.worker'
import { generateBgMatrix } from '@/services/graphPhysics/presets'
import { pickDistantColor } from '@/utils/colorPick'

/**
 * 数据集管理器 [动力学] 页（阶段四：表格动力学）：
 * 行 = 粒子，「类型」 = 该行在所选分组列上取值的分组 id（哈希表按值分组）。
 * 无边；bgMatrix 走 community 预设（同组相吸 0.12）+ 通用排斥 + 向心（buildOpStack 默认栈）。
 * 物理全部复用 graphPhysics 的 engine + worker（协议见 graphPhysics/types.ts），本组件只做
 * 数据 → GPConfig 的映射、渲染与 sink 交互。纯呈现 + 洞察：sink 只挂在组件本地状态，
 * 不写回数据集/文档。
 */

const props = defineProps<{
  dataset: Dataset
  /** 分组列（父级保证缺省回退第一列）；切换 = 立即 re-init */
  groupColumnId: string | null
}>()

/** Esc 无选中可关时上报（对话框层关对话框；选中态由本组件先取消） */
const emit = defineEmits<{ 'request-close': [] }>()

const MAX_ROWS = 5000
/** 同 GraphViewNode 阶段三 sink 默认值 */
const DEFAULT_SINK_STRENGTH = 0.5
const DEFAULT_SINK_RADIUS = 120
/** 数据集级 bgRadius 缺省（同 GraphViewNode） */
const BG_RADIUS = 140
const LABEL_MAX = 24

const rootRef = ref<HTMLDivElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)

// ---------- 数据 → 分组（哈希表：值 → 组下标；首现序） ----------

interface GroupMeta { key: string; color: string; count: number }

const groups = ref<GroupMeta[]>([])
const labels = ref<string[]>([])
const rowCount = ref(0)
const truncated = ref(false)

/** 视图可用性：无列/无行时显示空态（worker 不启动） */
const viewState = computed<'ok' | 'no-columns' | 'no-rows'>(() => {
  if (!props.dataset.columns.length || !props.groupColumnId) return 'no-columns'
  if (!props.dataset.rows.length) return 'no-rows'
  return 'ok'
})

// ---------- Worker 物理模拟（复用 graphPhysics worker，协议同 GraphViewNode） ----------

/** 调试/交互视图：x/y 实时映射到当前帧缓冲（世界坐标 == 屏幕 CSS px，无相机） */
class PosView {
  constructor(
    public holder: { buf: Float32Array },
    public i: number,
  ) {}
  get x() { return this.holder.buf[this.i * 2] }
  set x(v: number) { this.holder.buf[this.i * 2] = v }
  get y() { return this.holder.buf[this.i * 2 + 1] }
  set y(v: number) { this.holder.buf[this.i * 2 + 1] = v }
}

const positions = new Map<string, PosView>()
const viewPool = new Map<string, PosView>()
const bufHolder: { buf: Float32Array } = { buf: new Float32Array(0) }

let worker: Worker | null = null
let rafId = 0
let needsRender = true

let ids: string[] = []
let bucketOf: number[] = []
let prevIds: string[] = []
let prevIndexById = new Map<string, number>()
let cssColors: string[] = []
let typeBuckets: number[][] = []
let viewW = 640
let viewH = 420

const simState = ref<'running' | 'sleeping'>('running')
const energy = ref(0)
const paused = ref(false)
const hoverIdx = ref(-1)
const selectedIdx = ref(-1)

function postToWorker(msg: GPInMessage, transfer?: Transferable[]) {
  if (!worker) return
  if (transfer) worker.postMessage(msg, transfer)
  else worker.postMessage(msg)
}

function togglePause(): void {
  paused.value = !paused.value
  postToWorker({ t: paused.value ? 'pause' : 'resume' })
  needsRender = true
}

// ---------- sinks（阶段三算子与交互的只读复用：本地状态，不写回） ----------

interface DynSink { x: number; y: number; strength: number; radius: number; types?: string[] }

const sinks = ref<DynSink[]>([])
const selectedSinkIdx = ref<number | null>(null)
let sinkDrag: { index: number; dx: number; dy: number } | null = null
const sinkDragLive = { x: 0, y: 0 }
const lastPointer = ref<{ x: number; y: number } | null>(null)

const round1 = (v: number): number => Math.round(v * 10) / 10

/** 选中 sink 时图例 chips 变 typeFilter 选择（组 key 集合；空集 = 全部） */
const sinkTypeFilter = computed<Set<string>>(() => {
  const i = selectedSinkIdx.value
  if (i === null) return new Set<string>()
  return new Set<string>(sinks.value[i]?.types ?? [])
})

/** sink.typeFilter（组 key）→ 本地组下标 0/1 掩码；未知 key 忽略 */
function sinkConfigsOf(list: DynSink[]): GPSinkConfig[] {
  const keyToIdx = new Map(groups.value.map((g, i) => [g.key, i]))
  return list.map((s, i) => {
    const p = sinkDrag && sinkDrag.index === i ? { x: sinkDragLive.x, y: sinkDragLive.y } : { x: s.x, y: s.y }
    let typeMask: Uint8Array | undefined
    if (s.types?.length) {
      typeMask = new Uint8Array(groups.value.length)
      for (const key of s.types) {
        const ti = keyToIdx.get(key)
        if (ti !== undefined) typeMask[ti] = 1
      }
    }
    return { x: p.x, y: p.y, strength: s.strength, radius: s.radius, ...(typeMask ? { typeMask } : {}) }
  })
}

function postSinks(list: DynSink[]): void {
  postToWorker({ t: 'setSinks', sinks: sinkConfigsOf(list) })
}

/** sink 命中：中心 14 屏幕 px 内（后放的优先） */
function sinkHit(pos: { x: number; y: number }): number | null {
  const r2 = 14 * 14
  for (let i = sinks.value.length - 1; i >= 0; i--) {
    const s = sinks.value[i]
    const p = sinkDrag && sinkDrag.index === i ? { x: sinkDragLive.x, y: sinkDragLive.y } : { x: s.x, y: s.y }
    const dx = p.x - pos.x
    const dy = p.y - pos.y
    if (dx * dx + dy * dy <= r2) return i
  }
  return null
}

function placeSink(strength: number): void {
  const p = lastPointer.value ?? { x: viewW / 2, y: viewH / 2 }
  sinks.value = [...sinks.value, { x: round1(p.x), y: round1(p.y), strength, radius: DEFAULT_SINK_RADIUS }]
  selectedSinkIdx.value = sinks.value.length - 1
  selectedIdx.value = -1
  postSinks(sinks.value)
}

function deleteSink(idx: number): void {
  const next = sinks.value.filter((_, i) => i !== idx)
  selectedSinkIdx.value = null
  sinks.value = next
  postSinks(next)
}

function onChipClick(g: GroupMeta): void {
  const i = selectedSinkIdx.value
  if (i === null) return
  const s = sinks.value[i]
  if (!s) return
  const set = new Set(s.types ?? [])
  if (set.has(g.key)) set.delete(g.key)
  else set.add(g.key)
  const next = [...sinks.value]
  next[i] = { ...s, types: set.size ? [...set] : undefined }
  sinks.value = next
  postSinks(next)
}

function chipTitle(g: GroupMeta, _i: number): string {
  if (selectedSinkIdx.value !== null) {
    const tag = `S${selectedSinkIdx.value + 1}`
    return sinkTypeFilter.value.has(g.key)
      ? `${g.key}：在 ${tag} 过滤集中（点击移除；空集 = 全部）`
      : `${g.key}：点击加入 ${tag} 过滤集（空集 = 全部）`
  }
  return `${g.key}（${g.count} 行）`
}

// ---------- 全量 re-init（结构/数据变化后重建 worker 状态；位置跨 init 按行 id 延续） ----------

function reinit(): void {
  if (!worker || viewState.value !== 'ok' || !props.groupColumnId) return
  const rows = props.dataset.rows.slice(0, MAX_ROWS)
  const n = rows.length
  truncated.value = props.dataset.rows.length > MAX_ROWS
  rowCount.value = n
  const groupCol = props.groupColumnId
  const labelCol = props.dataset.columns[0]?.id ?? groupCol

  // 按分组列取值哈希分组（首现序分配组下标）
  const keyToIdx = new Map<string, number>()
  const meta: GroupMeta[] = []
  bucketOf = new Array<number>(n)
  for (let i = 0; i < n; i++) {
    const key = (rows[i].cells[groupCol] ?? '').trim()
    let gi = keyToIdx.get(key)
    if (gi === undefined) {
      gi = meta.length
      keyToIdx.set(key, gi)
      meta.push({ key, color: pickDistantColor(meta.map(m => m.color)), count: 0 })
    }
    meta[gi].count++
    bucketOf[i] = gi
  }

  const newLabels = new Array<string>(n)
  const newIds = new Array<string>(n)
  const newIndex = new Map<string, number>()
  for (let i = 0; i < n; i++) {
    newIds[i] = rows[i].id
    newIndex.set(rows[i].id, i)
    const raw = rows[i].cells[labelCol] ?? ''
    newLabels[i] = raw.length > LABEL_MAX ? raw.slice(0, LABEL_MAX) : raw
  }

  const T = Math.max(1, meta.length)
  const typeOff = new Uint32Array(n + 1)
  for (let i = 0; i < n; i++) typeOff[i] = i
  typeOff[n] = n
  const typeFlat = Uint16Array.from(bucketOf)

  // 位置延续：旧行 id 保持坐标（编辑单元格/增删行不打断布局），新行螺旋补位
  const prevBuf = bufHolder.buf
  let pos: Float32Array | undefined
  if (prevIds.length > 0 && prevBuf.length >= prevIds.length * 2) {
    pos = new Float32Array(n * 2)
    pos.fill(Number.NaN)
    for (let i = 0; i < n; i++) {
      const oi = prevIndexById.get(newIds[i])
      if (oi !== undefined) {
        pos[i * 2] = prevBuf[oi * 2]
        pos[i * 2 + 1] = prevBuf[oi * 2 + 1]
      }
    }
  }

  const msg: GPInMessage = {
    t: 'init',
    count: n,
    typeCount: T,
    typeOff,
    typeFlat,
    edgesAI: new Int32Array(0),
    edgesBI: new Int32Array(0),
    edgesTI: new Uint16Array(0),
    edgesDir: new Uint8Array(0),
    edgesSplit: new Float32Array(0),
    laws: [], // 无边类型 → 沿边力无（edge-list 枚举 0 边）
    bgMatrix: generateBgMatrix('community', T), // 同组相吸 0.12
    bgRadius: BG_RADIUS,
    width: viewW,
    height: viewH,
    sinks: sinkConfigsOf(sinks.value),
    ...(pos ? { pos } : {}),
  }
  const transfer: Transferable[] = [typeOff.buffer, typeFlat.buffer]
  if (pos) transfer.push(pos.buffer)
  postToWorker(msg, transfer)

  // 本地渲染结构
  prevIds = newIds
  prevIndexById = newIndex
  ids = newIds
  groups.value = meta
  labels.value = newLabels
  cssColors = meta.map(m => m.color)
  typeBuckets = meta.map(() => [])
  for (let i = 0; i < n; i++) typeBuckets[bucketOf[i]].push(i)
  rebuildViews()
  simState.value = 'running'
  needsRender = true
}

function rebuildViews(): void {
  positions.clear()
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]
    let v = viewPool.get(id)
    if (!v) {
      v = new PosView(bufHolder, i)
      viewPool.set(id, v)
    } else {
      v.i = i
    }
    positions.set(id, v)
  }
}

// ---------- 数据变更 400ms 防抖重算；分组列切换即 re-init ----------

let reinitTimer: number | undefined
function scheduleReinit(delay = 400): void {
  if (reinitTimer !== undefined) clearTimeout(reinitTimer)
  reinitTimer = window.setTimeout(() => {
    reinitTimer = undefined
    reinit()
  }, delay)
}

watch(() => props.dataset.updatedAt, () => scheduleReinit(400))
watch(
  () => [props.dataset.columns.length, props.groupColumnId] as const,
  () => scheduleReinit(0), // 切分组列 = 立即 re-init
)

/** 视图数据清空（删光行/列）：本地渲染结构清空，画布显示空态（worker 内旧模拟不再被渲染） */
function clearView(): void {
  ids = []
  bucketOf = []
  prevIds = []
  prevIndexById = new Map()
  typeBuckets = []
  cssColors = []
  groups.value = []
  labels.value = []
  rowCount.value = 0
  truncated.value = false
  selectedIdx.value = -1
  hoverIdx.value = -1
  positions.clear()
  needsRender = true
}

watch(viewState, (s) => {
  if (s !== 'ok') clearView()
})

// ---------- 渲染 ----------

function render(): void {
  const canvas = canvasRef.value
  if (!canvas) return
  const W = viewW
  const H = viewH
  const n = ids.length
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
  const bw = Math.round(W * dpr)
  const bh = Math.round(H * dpr)
  if (canvas.width !== bw) canvas.width = bw
  if (canvas.height !== bh) canvas.height = bh
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const buf = bufHolder.buf

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, W, H)

  // 粒子：按组合并 arc 批渲染（≤5000 恒走小图路径）
  if (n > 0) {
    for (let t = 0; t < typeBuckets.length; t++) {
      const bucket = typeBuckets[t]
      if (!bucket.length) continue
      ctx.beginPath()
      for (const i of bucket) {
        const x = buf[i * 2]
        const y = buf[i * 2 + 1]
        ctx.moveTo(x + 5, y)
        ctx.arc(x, y, 5, 0, Math.PI * 2)
      }
      ctx.fillStyle = cssColors[t] ?? '#94a3b8'
      ctx.fill()
    }
  }

  // sinks：半径虚线圈 + 中心同心环/序号/选中圈
  const sinkList = sinks.value
  if (sinkList.length) {
    for (let i = 0; i < sinkList.length; i++) {
      const sk = sinkList[i]
      const p = sinkDrag && sinkDrag.index === i ? { x: sinkDragLive.x, y: sinkDragLive.y } : { x: sk.x, y: sk.y }
      const attract = sk.strength >= 0
      ctx.beginPath()
      ctx.arc(p.x, p.y, sk.radius, 0, Math.PI * 2)
      ctx.strokeStyle = attract ? 'rgba(37, 99, 235, 0.35)' : 'rgba(220, 38, 38, 0.35)'
      ctx.lineWidth = 1.2
      ctx.setLineDash([6, 4])
      ctx.stroke()
    }
    ctx.setLineDash([])
    ctx.textAlign = 'center'
    for (let i = 0; i < sinkList.length; i++) {
      const sk = sinkList[i]
      const p = sinkDrag && sinkDrag.index === i ? { x: sinkDragLive.x, y: sinkDragLive.y } : { x: sk.x, y: sk.y }
      if (p.x < -24 || p.x > W + 24 || p.y < -24 || p.y > H + 24) continue
      const attract = sk.strength >= 0
      const col = attract ? '#2563eb' : '#dc2626'
      ctx.beginPath()
      ctx.arc(p.x, p.y, 8.5, 0, Math.PI * 2)
      ctx.strokeStyle = attract ? 'rgba(37, 99, 235, 0.45)' : 'rgba(220, 38, 38, 0.45)'
      ctx.lineWidth = 1.2
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(p.x, p.y, 5, 0, Math.PI * 2)
      ctx.strokeStyle = col
      ctx.lineWidth = 1.6
      ctx.stroke()
      ctx.font = '700 9px system-ui, sans-serif'
      ctx.fillStyle = col
      ctx.fillText(`S${i + 1}`, p.x, p.y - 11)
      if (selectedSinkIdx.value === i) {
        ctx.beginPath()
        ctx.arc(p.x, p.y, 12.5, 0, Math.PI * 2)
        ctx.strokeStyle = '#1d4ed8'
        ctx.lineWidth = 1.6
        ctx.setLineDash([3, 2.5])
        ctx.stroke()
        ctx.setLineDash([])
      }
    }
  }

  // 选中/hover 环 + label（行 label = 第一列值，截断 24 字符）
  const hi = selectedIdx.value >= 0 ? selectedIdx.value : hoverIdx.value
  if (hi >= 0 && hi < n) {
    ctx.textAlign = 'center'
    ctx.font = '9px system-ui, sans-serif'
    const x = buf[hi * 2]
    const y = buf[hi * 2 + 1]
    ctx.beginPath()
    ctx.arc(x, y, selectedIdx.value >= 0 ? 8 : 7, 0, Math.PI * 2)
    ctx.strokeStyle = selectedIdx.value >= 0 ? '#1d4ed8' : 'rgba(29,78,216,0.55)'
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.fillStyle = 'rgba(60,70,90,0.85)'
    ctx.fillText(labels.value[hi] || '（空）', x, y + 16)
  }
}

function loop(): void {
  rafId = requestAnimationFrame(loop)
  if (needsRender) {
    needsRender = false
    render()
  }
}

function onWorkerMessage(e: MessageEvent): void {
  const msg = e.data as GPOutMessage
  if (msg.t === 'frame') {
    bufHolder.buf = msg.positions
    energy.value = msg.energy
    simState.value = 'running'
  } else {
    energy.value = msg.energy
    simState.value = 'sleeping'
  }
  needsRender = true
}

// ---------- 尺寸（容器 ResizeObserver → worker resize） ----------

let resizeObserver: ResizeObserver | null = null

function measure(): void {
  const el = rootRef.value
  if (!el) return
  const w = Math.max(120, Math.floor(el.clientWidth))
  const h = Math.max(120, Math.floor(el.clientHeight))
  if (w === viewW && h === viewH) return
  viewW = w
  viewH = h
  postToWorker({ t: 'resize', width: w, height: h })
  needsRender = true
}

// ---------- 指针交互（纯呈现：点选/hover 粒子；sink 选中/拖拽；无建点/连线/框选） ----------

function canvasPos(event: PointerEvent | MouseEvent): { x: number; y: number } {
  const canvas = canvasRef.value!
  const rect = canvas.getBoundingClientRect()
  return { x: event.clientX - rect.left, y: event.clientY - rect.top }
}

/** 最近邻命中：worker 缓冲全量扫（≤5000 ≈0.1ms） */
function nearestHit(pos: { x: number; y: number }, radius: number): number {
  const buf = bufHolder.buf
  const r2 = radius * radius
  let bestD = r2
  let best = -1
  for (let i = 0; i < ids.length; i++) {
    const dx = buf[i * 2] - pos.x
    const dy = buf[i * 2 + 1] - pos.y
    const d2 = dx * dx + dy * dy
    if (d2 < bestD) {
      bestD = d2
      best = i
    }
  }
  return best
}

let lastHoverScan = 0

function handlePointerDown(event: PointerEvent): void {
  const pos = canvasPos(event)
  lastPointer.value = pos
  // sink 命中优先（中心小目标）
  const si = sinkHit(pos)
  if (si !== null) {
    selectedSinkIdx.value = si
    selectedIdx.value = -1
    const s = sinks.value[si]
    sinkDrag = { index: si, dx: pos.x - s.x, dy: pos.y - s.y }
    sinkDragLive.x = s.x
    sinkDragLive.y = s.y
    try {
      ;(event.target as HTMLElement).setPointerCapture?.(event.pointerId)
    } catch {
      // 合成事件无活动指针：捕获失败不影响拖拽
    }
    needsRender = true
    return
  }
  selectedSinkIdx.value = null
  const hit = nearestHit(pos, 10)
  selectedIdx.value = hit
  needsRender = true
}

function handlePointerMove(event: PointerEvent): void {
  const pos = canvasPos(event)
  lastPointer.value = pos
  if (sinkDrag) {
    sinkDragLive.x = pos.x - sinkDrag.dx
    sinkDragLive.y = pos.y - sinkDrag.dy
    postSinks(sinks.value)
    needsRender = true
    return
  }
  const now = performance.now()
  if (now - lastHoverScan >= 100) {
    lastHoverScan = now
    const hit = nearestHit(pos, 10)
    if (hit !== hoverIdx.value) {
      hoverIdx.value = hit
      needsRender = true
    }
  }
}

function handlePointerUp(): void {
  if (sinkDrag) {
    const i = sinkDrag.index
    const s = sinks.value[i]
    sinkDrag = null
    if (s) {
      const next = [...sinks.value]
      next[i] = { ...s, x: round1(sinkDragLive.x), y: round1(sinkDragLive.y) }
      sinks.value = next
      postSinks(next)
    }
    needsRender = true
  }
}

function handlePointerLeave(): void {
  if (hoverIdx.value !== -1) {
    hoverIdx.value = -1
    needsRender = true
  }
}

// ---------- 键盘（root 冒泡：canvas/图例按钮聚焦均可达；编辑输入不在本组件内） ----------
//
// 全部 stopPropagation：对话框 teleported 在 body，焦点在 canvas（非输入框）时按键
// 会继续上窗到 MindMapCanvas 的全局快捷键（hjkl 移焦点等）——动力学页内按键一律本地化。

function handleRootKeydown(event: KeyboardEvent): void {
  event.stopPropagation()
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 's' || event.key === 'S') {
    event.preventDefault()
    event.stopPropagation()
    placeSink(event.key === 's' ? DEFAULT_SINK_STRENGTH : -DEFAULT_SINK_STRENGTH)
    return
  }
  if (event.key === ' ') {
    event.preventDefault()
    event.stopPropagation()
    togglePause()
    return
  }
  if (event.key === 'Delete' || event.key === 'Backspace') {
    if (selectedSinkIdx.value !== null) {
      event.preventDefault()
      event.stopPropagation()
      deleteSink(selectedSinkIdx.value)
    }
    return
  }
  if (event.key === 'Escape') {
    if (selectedSinkIdx.value !== null || selectedIdx.value >= 0) {
      event.preventDefault()
      event.stopPropagation()
      selectedSinkIdx.value = null
      selectedIdx.value = -1
      needsRender = true
      return
    }
    // 无选中：不拦——上报对话框层关闭
    event.stopPropagation()
    emit('request-close')
  }
}

// ---------- 生命周期 ----------

// 调试钩子（测试按实时粒子坐标点击；世界坐标 == 屏幕坐标，无相机）
const debugRef = {
  positions,
  get groups() { return groups.value },
  get labels() { return labels.value },
  get sinks() { return sinks.value },
  get selectedSink() { return selectedSinkIdx.value },
  get simState() { return simState.value },
  get energy() { return energy.value },
  get paused() { return paused.value },
  get rowCount() { return rowCount.value },
}

onMounted(() => {
  worker = new Worker(new URL('../../services/graphPhysics.worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = onWorkerMessage
  rafId = requestAnimationFrame(loop)
  resizeObserver = new ResizeObserver(() => measure())
  if (rootRef.value) resizeObserver.observe(rootRef.value)
  nextTick(() => {
    measure()
    reinit()
  })
  ;(window as unknown as { __dsdyn?: unknown }).__dsdyn = debugRef
})

onUnmounted(() => {
  if (reinitTimer !== undefined) clearTimeout(reinitTimer)
  resizeObserver?.disconnect()
  cancelAnimationFrame(rafId)
  worker?.terminate()
  worker = null
  const w = window as unknown as { __dsdyn?: unknown }
  if (w.__dsdyn === debugRef) delete w.__dsdyn
})
</script>

<style scoped>
.ddv-root {
  position: relative;
  flex: 1;
  min-height: 0;
  background: var(--color-bg);
  overflow: hidden;
}

.ddv-canvas {
  display: block;
  width: 100%;
  height: 100%;
  outline: none;
}

.ddv-canvas:focus {
  box-shadow: inset 0 0 0 2px var(--color-primary);
}

.ddv-head {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  font-size: 10px;
  color: var(--color-text-secondary);
  background: linear-gradient(rgba(255, 255, 255, 0.85), rgba(255, 255, 255, 0));
  pointer-events: none;
}

.ddv-title { font-weight: 600; color: var(--color-text); }

.ddv-sim-badge {
  pointer-events: auto;
  border: 1px solid var(--color-border);
  background: rgba(255, 255, 255, 0.8);
  border-radius: 8px;
  padding: 0 6px;
  font-size: 10px;
  color: var(--color-text);
  cursor: pointer;
}

.ddv-sim-badge:hover { border-color: var(--color-primary); color: var(--color-primary); }

.ddv-warn {
  position: absolute;
  top: 26px;
  left: 8px;
  right: 8px;
  font-size: 11px;
  color: #b45309;
  background: rgba(245, 158, 11, 0.12);
  border: 1px solid rgba(245, 158, 11, 0.35);
  border-radius: 6px;
  padding: 4px 8px;
  pointer-events: none;
}

.ddv-empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-secondary);
  font-size: 13px;
  text-align: center;
  padding: 0 32px;
  line-height: 1.8;
}

.ddv-legend {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  padding: 4px 6px;
  font-size: 10px;
  background: linear-gradient(rgba(255, 255, 255, 0), rgba(255, 255, 255, 0.88));
}

.ddv-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid transparent;
  background: rgba(255, 255, 255, 0.75);
  border-radius: 8px;
  padding: 1px 7px;
  font-size: 10px;
  color: var(--color-text);
  max-width: 180px;
}

.ddv-chip-name {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: transparent;
  padding: 0;
  font-size: 10px;
  color: inherit;
  cursor: default;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.ddv-chip-filter .ddv-chip-name { cursor: pointer; }
.ddv-chip.ddv-chip-filter { border-color: rgba(37, 99, 235, 0.4); }
.ddv-chip.ddv-chip-filter-on { background: rgba(37, 99, 235, 0.12); border-color: #2563eb; }
.ddv-chip.ddv-chip-filter-on .ddv-chip-name { color: #1d4ed8; font-weight: 600; }

.ddv-chip-count {
  font-size: 9px;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.ddv-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  display: inline-block;
  flex: none;
}

.ddv-hint {
  color: var(--color-text-secondary);
  opacity: 0.85;
}
</style>
