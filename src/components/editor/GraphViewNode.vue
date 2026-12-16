<template>
  <div
    xmlns="http://www.w3.org/1999/xhtml"
    ref="rootRef"
    class="gv-node"
    :class="{ 'gv-editing': editing }"
    tabindex="-1"
    @mousedown.stop
    @wheel.stop.prevent="handleWheel"
    @keydown="handleRootKeydown"
  >
    <canvas
      ref="canvasRef"
      class="gv-canvas"
      :width="size.width"
      :height="size.height"
      :style="{ cursor: cursorStyle }"
      :tabindex="editing ? 0 : -1"
      @pointerdown="handlePointerDown"
      @pointermove="handlePointerMove"
      @pointerup="handlePointerUp"
      @pointerleave="handlePointerLeave"
      @dblclick="handleDblClick"
      @keydown="handleCanvasKeydown"
    ></canvas>

    <!-- 顶部：图谱名 + 规模 + 模拟状态徽标（可点击 暂停/继续） -->
    <div class="gv-head">
      <span class="gv-title">{{ graph?.name ?? '图谱' }}</span>
      <span v-if="defError" class="gv-def-warn" :title="defError">⚠ 定义</span>
      <span class="gv-meta">{{ visibleNodes.length }} 节点 · {{ visibleEdges.length }} 边 ·
        <button
          class="gv-sim-badge"
          :class="{ paused: paused || simState !== 'running' }"
          :title="paused ? '继续运行（Space）' : '暂停（Space）'"
          @mousedown.prevent
          @click.stop="togglePause"
        >{{ paused ? '⏸ 暂停' : simState === 'running' ? '▶ 运行' : '⏸ 休眠' }}</button>
      <span class="gv-time" title="动力学演化时间（帧×16ms；重新初始化清零，暂停/休眠停走）">⏱ {{ formatSimTime(simTimeMs) }}</span>
      </span>
      <button class="gv-gear" title="力学参数" @mousedown.prevent @click.stop="panelOpen = !panelOpen">⚙</button>
    </div>

    <!-- 底部：节点类型槽 + 图例（每条内联同种背景力 mini-slider，实时写 store） -->
    <div class="gv-legend">
      <div
        v-for="(t, i) in graph?.nodeTypes ?? []"
        :key="t.id"
        class="gv-chip"
        :class="{
          active: t.id === activeTypeId && !sinkFilterMode,
          'gv-chip-filter': sinkFilterMode,
          'gv-chip-filter-on': sinkFilterMode && sinkTypeFilter.has(t.name),
        }"
      >
        <button
          class="gv-chip-name"
          :title="chipTitle(t, i)"
          @mousedown.prevent
          @click.stop="onChipClick(t)"
        >
          <span class="gv-dot" :style="{ background: t.color }"></span>{{ t.name }}
        </button>
        <input
          class="gv-bg"
          type="range"
          min="-1"
          max="1"
          step="0.05"
          :value="bgDiagValue(t.id)"
          :title="`背景力（同种）${bgDiagValue(t.id).toFixed(2)}`"
          @pointerdown.stop
          @mousedown.stop
          @input="setBgDiag(t.id, $event)"
        />
        <span class="gv-bg-val">{{ bgDiagValue(t.id).toFixed(2) }}</span>
      </div>
      <span v-if="editing" class="gv-edit-hint">
        s 吸引子 · S 排斥子 · 点空白建点 · 点两点连线 · 1-9 换类型 · Tab 换边型 · Space 暂停 · Del 删 · Esc 退
      </span>
      <button
        v-if="editing"
        class="gv-sink-tool"
        title="随机撒 5 个吸引子（当前视野内均匀随机），自动编序号"
        @mousedown.prevent
        @click.stop="seedSinks"
      >⤾ 随机放置 sink</button>
      <template v-if="editing && selectedSinkIdx !== null">
        <button
          class="gv-sink-tool gv-sink-capture"
          title="捕获半径内粒子 → domain.capture（Enter）"
          @mousedown.prevent
          @click.stop="captureSink(selectedSinkIdx)"
        >⭳ 捕获 S{{ selectedSinkIdx + 1 }}</button>
        <span class="gv-edit-hint">S{{ selectedSinkIdx + 1 }}：点图例切 typeFilter · 拖拽移动 · Del 删除 · Enter 捕获</span>
      </template>
    </div>

    <!-- 力学参数面板：预设下拉（random 系显示种子）+ 边类型沿边定律（滑杆实时写 store，300ms 防抖后重发 init） -->
    <div v-if="panelOpen" class="gv-panel" @pointerdown.stop>
      <div class="gv-preset">
        <select v-model="presetSel" class="gv-preset-sel" title="力学预设（应用 = 写数据集 bgMatrix）" @change="applyPreset">
          <option value="" disabled>力学预设…</option>
          <option v-for="p in PRESET_OPTIONS" :key="p.id" :value="p.id">{{ p.label }}</option>
        </select>
        <template v-if="randomPresetApplied">
          <span class="gv-seed" title="随机矩阵的生成种子（与粒子布局种子无关）">矩阵种子 {{ presetSeed }}</span>
          <button class="gv-seed-roll" title="换种子并重应用" @click="rerollSeed">↻</button>
        </template>
      </div>
      <div v-for="et in graph?.edgeTypes ?? []" :key="et.id" class="gv-law">
        <div class="gv-law-name">{{ et.name }}{{ et.directed ? `（有向 ${Math.round(et.accelSplit * 100)}%）` : '' }}</div>
        <label>沿边 <input type="range" min="-1" max="1" step="0.05" :value="et.params.linkStrength"
          @input="setParam(et.id, $event)" /></label>
      </div>
      <div v-if="!graph?.edgeTypes.length" class="gv-law-empty">还没有边类型——在图数据管理器里建，或进编辑态连线时自动生成</div>
    </div>

    <!-- 标签内联编辑 -->
    <input
      v-if="labelEdit"
      ref="labelInputRef"
      v-model="labelDraft"
      class="gv-label-input"
      :style="{ left: labelEdit.x + 'px', top: labelEdit.y + 'px' }"
      spellcheck="false"
      @keydown="handleLabelKeydown"
      @blur="commitLabel"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import type { GraphEdgeType, GraphNode, GraphNodeType } from '@/types'
import { useGraphStore } from '@/stores/graphStore'
import { computeGraphViewSize, getGraphNodeCount } from '@/utils/specialNodes'
import { bumpGraphViewLayout } from '@/services/graphViewBus'
import { generateBgMatrix } from '@/services/graphPhysics/presets'
import type { BgMatrixPreset } from '@/services/graphPhysics/presets'
import { parseGraphDefinition, defaultDefinitionYaml, withSeed, withSinks, withCapture } from '@/services/graphDefinition'
import type { GvSink, GvCapture } from '@/services/graphDefinition'
import type { GPInMessage, GPOutMessage, GPLaw, GPSinkConfig } from '@/services/graphPhysics.worker'
import { setKeymapMessage } from '@/services/keymap'
import { editSession, beginSession, endSession, isImeComposing, isDomTextInput } from '@/services/editSession'

const props = defineProps<{
  nodeId?: string
  graphId: string
  /** v3 视图真身：YAML 动力学定义（graph/domain/forces/sinks/seed）；缺省 = 旧式结构化选取 */
  definition?: string
  /** 视图选取：空 = 全部 */
  nodeIds?: string[]
  edgeTypeIds?: string[]
  width?: number
  height?: number
  editing: boolean
}>()

const emit = defineEmits<{
  'exit-edit': []
  /** 标签编辑结束后若仍在图编辑态，请求画布恢复 graph-canvas 会话 */
  'restore-graph-session': []
  /** v3：definition 文本写回（节点数据；种子重生成等） */
  'update-definition': [text: string]
}>()

const graphStore = useGraphStore()
const graph = computed(() => graphStore.byId(props.graphId) ?? null)

// ---------- YAML 定义层（v3 视图真身；解析失败保留旧行为并暴露错误给预览页） ----------

const parsedDef = computed(() => parseGraphDefinition(props.definition ?? ''))
const defError = computed(() => (parsedDef.value.ok ? null : parsedDef.value.error))
const definition = computed(() => (parsedDef.value.ok ? parsedDef.value.def : {}))

/** 视图盒几何：与布局（getGraphGeometry）同源——显式覆盖值优先，否则按可见节点数自适应 */
const size = computed(() =>
  computeGraphViewSize(
    { width: props.width, height: props.height },
    visibleNodes.value.length || getGraphNodeCount(props.graphId),
  ),
)

const canvasRef = ref<HTMLCanvasElement | null>(null)
const panelOpen = ref(false)

// ---------- 视图选取（旧式结构化 nodeIds ∩ YAML domain 过滤） ----------

/**
 * YAML domain 过滤：types（类型名）/props（glob 子串）/search（label 子串）/
 * neighborhood（from 起点 BFS depth  hops；depth 0 = 仅起点）。
 * 与旧式 nodeIds 选取 AND；YAML 解析失败时回退纯旧式行为。
 */
function domainFiltered(nodes: GraphNode[]): GraphNode[] {
  const d = definition.value.domain
  if (!d) return nodes
  const g = graph.value
  if (!g) return nodes
  let out = nodes

  if (d.neighborhood) {
    const reach = new Set<string>(d.neighborhood.from)
    let frontier = [...d.neighborhood.from]
    // BFS：邻接沿数据集全量边（不局限于当前可见边型，语义 = 关系邻域）
    const adjMap = new Map<string, string[]>()
    const link = (a: string, b: string) => {
      const list = adjMap.get(a)
      if (list) list.push(b)
      else adjMap.set(a, [b])
    }
    for (const e of g.edges) {
      link(e.from, e.to)
      link(e.to, e.from)
    }
    for (let step = 0; step < d.neighborhood.depth && frontier.length; step++) {
      const next: string[] = []
      for (const id of frontier) {
        for (const to of adjMap.get(id) ?? []) {
          if (!reach.has(to)) { reach.add(to); next.push(to) }
        }
      }
      frontier = next
    }
    out = out.filter(n => reach.has(n.id))
  }

  if (d.types?.length) {
    const want = new Set(
      g.nodeTypes.filter(t => d.types!.includes(t.name)).map(t => t.id),
    )
    if (want.size) out = out.filter(n => n.typeIds.some(t => want.has(t)))
  }

  if (d.props) {
    out = out.filter(n =>
      Object.entries(d.props!).every(([k, v]) => globMatch(n.props[k] ?? '', v)),
    )
  }

  if (d.search) {
    const q = d.search.toLowerCase()
    out = out.filter(n => n.label.toLowerCase().includes(q))
  }

  return out
}

/** glob 子串匹配：* 任意串；无 * 时按纯子串 */
function globMatch(hay: string, pattern: string): boolean {
  if (!pattern.includes('*')) return hay.includes(pattern)
  const parts = pattern.split('*').filter(Boolean)
  let idx = 0
  for (const part of parts) {
    const found = hay.indexOf(part, idx)
    if (found < 0) return false
    idx = found + part.length
  }
  return true
}

const visibleNodes = computed<GraphNode[]>(() => {
  if (!graph.value) return []
  const allow = props.nodeIds?.length ? new Set(props.nodeIds) : null
  const base = allow ? graph.value.nodes.filter(n => allow.has(n.id)) : graph.value.nodes
  return domainFiltered(base)
})

const visibleEdges = computed(() => {
  const g = graph.value
  if (!g) return []
  const ids = new Set(visibleNodes.value.map(n => n.id))
  const types = props.edgeTypeIds?.length ? new Set(props.edgeTypeIds) : null
  return g.edges.filter(e => ids.has(e.from) && ids.has(e.to) && (!types || types.has(e.typeId)))
})

const activeEdgeTypes = computed<GraphEdgeType[]>(() => {
  const g = graph.value
  if (!g) return []
  const types = props.edgeTypeIds?.length ? new Set(props.edgeTypeIds) : null
  return g.edgeTypes.filter(t => !types || types.has(t.id))
})

// ---------- 相机（世界坐标 ↔ 屏幕坐标） ----------
//
// world = 粒子物理坐标（worker 内部坐标系，不变）；screen = canvas CSS 像素。
// 默认 identity（scale 1、中心对中）——未动相机时 __gv.positions 即屏幕坐标（测试依赖）。
// 滚轮缩放（指针为锚点，0.25x–6x）任何时候可用；平移 = 非编辑态在 canvas 上拖拽。

const CAM_MIN = 0.25
const CAM_MAX = 6
const ZOOM_KEY_FACTOR = 1.3

const cam = { scale: 1, cx: 0, cy: 0 }

function resetCamera(): void {
  cam.scale = 1
  cam.cx = size.value.width / 2
  cam.cy = size.value.height / 2
}

function worldToScreen(wx: number, wy: number): { x: number; y: number } {
  const W = size.value.width
  const H = size.value.height
  return { x: (wx - cam.cx) * cam.scale + W / 2, y: (wy - cam.cy) * cam.scale + H / 2 }
}

function screenToWorld(sx: number, sy: number): { x: number; y: number } {
  const W = size.value.width
  const H = size.value.height
  return { x: (sx - W / 2) / cam.scale + cam.cx, y: (sy - H / 2) / cam.scale + cam.cy }
}

/** 以 (sx, sy) 为锚点缩放到 next（锚点处的世界坐标保持不动） */
function zoomAt(sx: number, sy: number, next: number): void {
  const clamped = Math.min(CAM_MAX, Math.max(CAM_MIN, next))
  if (clamped === cam.scale) return
  const w = screenToWorld(sx, sy)
  cam.scale = clamped
  cam.cx = w.x - (sx - size.value.width / 2) / clamped
  cam.cy = w.y - (sy - size.value.height / 2) / clamped
  invalidateLabels()
  needsRender = true
}

function zoomCenter(factor: number): void {
  zoomAt(size.value.width / 2, size.value.height / 2, cam.scale * factor)
}

function handleWheel(event: WheelEvent) {
  const pos = canvasPos(event)
  zoomAt(pos.x, pos.y, cam.scale * Math.exp(-event.deltaY * 0.0018))
}

// ---------- 编辑状态 ----------

const activeTypeId = ref<string | null>(null)
const activeEdgeTypeId = ref<string | null>(null)
const selectedNodeId = ref<string | null>(null)
const rootRef = ref<HTMLDivElement | null>(null)

watch(() => graph.value?.nodeTypes, (types) => {
  if (types?.length && !types.some(t => t.id === activeTypeId.value)) {
    activeTypeId.value = types[0].id
  }
}, { immediate: true })

watch(() => graph.value?.edgeTypes, (types) => {
  if (types?.length && !types.some(t => t.id === activeEdgeTypeId.value)) {
    activeEdgeTypeId.value = types[0].id
  }
}, { immediate: true })

// 确保至少有一个边类型可连（编辑态连线时自动补默认）
function ensureEdgeType(): string | null {
  const g = graph.value
  if (!g) return null
  if (activeEdgeTypeId.value && g.edgeTypes.some(t => t.id === activeEdgeTypeId.value)) {
    return activeEdgeTypeId.value
  }
  const created = graphStore.addEdgeType(g.id, activeTypeId.value ? typeName(activeTypeId.value) : undefined)
  if (created) activeEdgeTypeId.value = created.id
  return activeEdgeTypeId.value
}

function typeName(typeId: string): string {
  return graph.value?.nodeTypes.find(t => t.id === typeId)?.name ?? ''
}

// ---------- sinks（阶段三：静态施力者 = ball 枚举器 × 单向力核；真源 = definition YAML 的 sinks 段） ----------
//
// 交互：s/S = 指针处放置吸引/排斥子；点选（选中圈）、拖拽（setSinks 实时，松手写回 YAML）、
// Delete 删除；选中时图例 chips 变 typeFilter 选择（空集 = 全部）；Enter/按钮 = 捕获半径内
// 粒子 → domain.capture（命名聚类：sink 序号 + 日期）；图例「撒种子」= 视野内随机 5 个吸引子。

const DEFAULT_SINK_STRENGTH = 0.5
const DEFAULT_SINK_RADIUS = 120

const sinks = computed<GvSink[]>(() => definition.value.sinks ?? [])
const selectedSinkIdx = ref<number | null>(null)
/** 拖拽中的 grab 偏移（世界坐标）；拖拽只发 setSinks，pointerup 才 commit YAML */
let sinkDrag: { index: number; dx: number; dy: number } | null = null
const sinkDragLive = { x: 0, y: 0 }
/** 指针最后所在世界坐标（s/S 放置用；指针未进过画布 = 视图中心） */
const lastPointerWorld = ref<{ x: number; y: number } | null>(null)

const round1 = (v: number): number => Math.round(v * 10) / 10

/** 选中 sink 时图例 chips 变 typeFilter 选择 */
const sinkFilterMode = computed(() => props.editing && selectedSinkIdx.value !== null)
const sinkTypeFilter = computed<Set<string>>(() => {
  const i = selectedSinkIdx.value
  if (i === null) return new Set<string>()
  return new Set<string>(sinks.value[i]?.types ?? [])
})

/** 有效位置：x/y 缺省 = 视图中心黄金角占位（兼容阶段二无位置写法） */
function sinkPos(i: number, s: GvSink): { x: number; y: number } {
  if (s.x !== undefined && s.y !== undefined) return { x: s.x, y: s.y }
  const ang = i * 2.399963229728653
  const off = i === 0 ? 0 : 36
  return { x: size.value.width / 2 + off * Math.cos(ang), y: size.value.height / 2 + off * Math.sin(ang) }
}

/** 当前编辑中的 YAML 底稿（无 definition 的旧式节点先合成默认 YAML，与种子重生成同策略） */
function currentDefinitionYaml(): string {
  const base = (props.definition ?? '').trim()
  if (base) return props.definition!
  return defaultDefinitionYaml({ graphName: graph.value?.name, nodeIds: props.nodeIds })
}

/** definition sinks → worker 配置（拖拽覆盖优先；typeFilter 类型名 → 本地类型下标掩码） */
function sinkConfigsOf(list: GvSink[]): GPSinkConfig[] {
  const types = graph.value?.nodeTypes ?? []
  return list.map((s, i) => {
    const p = sinkDrag && sinkDrag.index === i ? { x: sinkDragLive.x, y: sinkDragLive.y } : sinkPos(i, s)
    let typeMask: Uint8Array | undefined
    if (s.types?.length) {
      typeMask = new Uint8Array(types.length)
      for (const name of s.types) {
        const ti = types.findIndex(t => t.name === name)
        if (ti >= 0) typeMask[ti] = 1
      }
    }
    return { x: p.x, y: p.y, strength: s.strength, radius: s.radius, ...(typeMask ? { typeMask } : {}) }
  })
}

/** 即时生效：全量 setSinks（init/re-init 会随后带同样的 sinks 配置，二者收敛一致） */
function postSinks(list: GvSink[]): void {
  postToWorker({ t: 'setSinks', sinks: sinkConfigsOf(list) })
}

/** sink 变更统一出口：写回 definition YAML（真源）+ 即时 setSinks */
function commitSinks(next: GvSink[]): void {
  emit('update-definition', withSinks(currentDefinitionYaml(), next))
  postSinks(next)
}

/** sink 命中：中心 14 屏幕 px 内（换算世界坐标保证缩放后手感一致；后放的优先） */
function sinkHit(pos: { x: number; y: number }): number | null {
  const r = 14 / cam.scale
  const r2 = r * r
  for (let i = sinks.value.length - 1; i >= 0; i--) {
    const p = sinkPos(i, sinks.value[i])
    const dx = p.x - pos.x
    const dy = p.y - pos.y
    if (dx * dx + dy * dy <= r2) return i
  }
  return null
}

function placeSink(strength: number): void {
  const p = lastPointerWorld.value ?? { x: size.value.width / 2, y: size.value.height / 2 }
  const next = [...sinks.value, { x: round1(p.x), y: round1(p.y), strength, radius: DEFAULT_SINK_RADIUS }]
  selectedSinkIdx.value = next.length - 1
  selectedNodeId.value = null
  commitSinks(next)
}

function deleteSink(idx: number): void {
  const next = sinks.value.filter((_, i) => i !== idx)
  selectedSinkIdx.value = null
  commitSinks(next)
}

/** 图例 chip 点击：选中 sink 时 = typeFilter 切换（空集 = 全部）；否则 = 选用类型槽 */
function onChipClick(t: GraphNodeType): void {
  if (sinkFilterMode.value && selectedSinkIdx.value !== null) {
    const i = selectedSinkIdx.value
    const s = sinks.value[i]
    if (!s) return
    const set = new Set(s.types ?? [])
    if (set.has(t.name)) set.delete(t.name)
    else set.add(t.name)
    const next = [...sinks.value]
    next[i] = { ...s, types: set.size ? [...set] : undefined }
    commitSinks(next)
    return
  }
  activeTypeId.value = t.id
}

function chipTitle(t: GraphNodeType, i: number): string {
  if (sinkFilterMode.value) {
    const tag = `S${(selectedSinkIdx.value ?? 0) + 1}`
    return sinkTypeFilter.value.has(t.name)
      ? `${t.name}：在 ${tag} 过滤集中（点击移除；空集 = 全部）`
      : `${t.name}：点击加入 ${tag} 过滤集（空集 = 全部）`
  }
  return props.editing ? `${t.name}（按 ${i + 1} 选用）` : t.name
}

/** 随机撒 5 个吸引子：位置 = 当前视野（相机）内均匀随机；序号标签按数组序自动生成 */
function seedSinks(): void {
  const W = size.value.width, H = size.value.height, sc = cam.scale
  const x0 = cam.cx - W / (2 * sc), x1 = cam.cx + W / (2 * sc)
  const y0 = cam.cy - H / (2 * sc), y1 = cam.cy + H / (2 * sc)
  const next = [...sinks.value]
  for (let i = 0; i < 5; i++) {
    next.push({
      x: round1(x0 + Math.random() * (x1 - x0)),
      y: round1(y0 + Math.random() * (y1 - y0)),
      strength: DEFAULT_SINK_STRENGTH,
      radius: DEFAULT_SINK_RADIUS,
    })
  }
  commitSinks(next)
}

/** 捕获：收集 sink radius 内（世界坐标，按 live 帧缓冲）的可见粒子 → domain.capture */
function captureSink(idx: number): void {
  const s = sinks.value[idx]
  if (!s) return
  const p = sinkDrag && sinkDrag.index === idx ? { x: sinkDragLive.x, y: sinkDragLive.y } : sinkPos(idx, s)
  const r2 = s.radius * s.radius
  const buf = bufHolder.buf
  const captured: string[] = []
  for (let i = 0; i < ids.length; i++) {
    const dx = buf[i * 2] - p.x
    const dy = buf[i * 2 + 1] - p.y
    if (dx * dx + dy * dy <= r2) captured.push(ids[i])
  }
  const d = new Date()
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const name = `sink${idx + 1}-${today}`
  const cap: GvCapture = { name, sink: idx + 1, date: today, nodes: captured }
  emit('update-definition', withCapture(currentDefinitionYaml(), cap))
  setKeymapMessage(`已捕获 ${captured.length} 个节点 → ${name}`)
}

// ---------- Worker 物理模拟 ----------
//
// 主线程只负责渲染 + 交互；力学全在 graphPhysics.worker（空间哈希，10 万节点可跑）。
// worker 每帧 transferable 回传 x,y 交错 Float32Array，这里零拷贝收养。
// 粒子坐标永远是世界坐标；相机只存在于主线程渲染/交互层。

/** 调试/交互视图：x/y 实时映射到当前帧缓冲（测试按 live 坐标点击；世界坐标系） */
class PosView {
  constructor(
    public holder: { buf: Float32Array },
    public i: number,
  ) {}
  get x() {
    return this.holder.buf[this.i * 2]
  }
  set x(v: number) {
    this.holder.buf[this.i * 2] = v
  }
  get y() {
    return this.holder.buf[this.i * 2 + 1]
  }
  set y(v: number) {
    this.holder.buf[this.i * 2 + 1] = v
  }
  vx = 0
  vy = 0
}

const positions = new Map<string, PosView>() // 调试钩子（identity 稳定，重建时复用实例）
const viewPool = new Map<string, PosView>()
const bufHolder: { buf: Float32Array } = { buf: new Float32Array(0) }

let worker: Worker | null = null
let rafId = 0
let needsRender = true

let ids: string[] = []
let indexById = new Map<string, number>()
let nodeById = new Map<string, GraphNode>()
let prevIds: string[] = []
let prevIndexById = new Map<string, number>()
let eA = new Int32Array(0)
let eB = new Int32Array(0)
let edgeCount = 0
let cssColors: string[] = []
let typeBuckets: number[][] = []
let adj: number[][] | null = null
let degrees = new Int32Array(0) // 缩放驱动 label：按度数 Top-N

const simState = ref<'running' | 'sleeping'>('running')
const energy = ref(0)
const hoverId = ref<string | null>(null)
const paused = ref(false) // 手动暂停（保留最后一帧；与自动休眠相互独立）

function togglePause(): void {
  paused.value = !paused.value
  postToWorker({ t: paused.value ? 'pause' : 'resume' })
  needsRender = true
}

// 新建未落 worker 的临时节点（re-init 前 ≤300ms 窗口内可点/可拖；世界坐标）
const pendingPos = new Map<string, { x: number; y: number }>()
const pendingHolders = new Map<string, { buf: Float32Array }>()
const placeTimers: number[] = []

function postToWorker(msg: GPInMessage, transfer?: Transferable[]) {
  if (!worker) return
  if (transfer) worker.postMessage(msg, transfer)
  else worker.postMessage(msg)
}

function buildAdj(ai: Int32Array, bi: Int32Array, n: number): number[][] {
  const out: number[][] = new Array(n)
  for (let k = 0; k < ai.length; k++) {
    ;(out[ai[k]] ??= []).push(k)
    ;(out[bi[k]] ??= []).push(k)
  }
  return out
}

function rebuildViews(): void {
  positions.clear()
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]
    let v = pendingPos.has(id) ? undefined : viewPool.get(id)
    if (!v) {
      v = new PosView(bufHolder, i)
      viewPool.set(id, v)
    } else {
      v.i = i
    }
    positions.set(id, v)
  }
  pendingPos.clear()
  pendingHolders.clear()
}

function addPendingNode(id: string, x: number, y: number): void {
  pendingPos.set(id, { x, y })
  const holder = { buf: new Float32Array([x, y]) }
  pendingHolders.set(id, holder)
  positions.set(id, new PosView(holder, 0))
}

function movePendingNode(id: string, x: number, y: number): void {
  pendingPos.set(id, { x, y })
  const h = pendingHolders.get(id)
  if (h) {
    h.buf[0] = x
    h.buf[1] = y
  }
}

/** 全量 re-init：结构/参数变化后重建 worker 状态（300ms 防抖，位置跨 init 延续） */
function reinit(): void {
  if (!worker) return
  const g = graph.value
  if (!g) return
  const nodes = visibleNodes.value
  const n = nodes.length
  const types = g.nodeTypes
  const typeIdxById = new Map(types.map((t, i) => [t.id, i]))

  // 多标签 CSR：typeOff[i..i+1) 指向 typeFlat
  const typeOff = new Uint32Array(n + 1)
  let total = 0
  const bucketOf = new Array<number>(n) // 渲染分桶 = 第一个标签（本地数组，typeOff/typeFlat 会 transfer）
  for (let i = 0; i < n; i++) {
    const ids = nodes[i].typeIds
    let cnt = 0
    for (const tid of ids) {
      if (typeIdxById.has(tid)) cnt++
    }
    typeOff[i] = total
    total += cnt
  }
  typeOff[n] = total
  const typeFlat = new Uint16Array(total)
  for (let i = 0; i < n; i++) {
    let w = typeOff[i]
    for (const tid of nodes[i].typeIds) {
      const ti = typeIdxById.get(tid)
      if (ti !== undefined) typeFlat[w++] = ti
    }
    bucketOf[i] = typeOff[i] < typeOff[i + 1] ? typeFlat[typeOff[i]] : 0
  }

  const newIds = new Array<string>(n)
  const newIndex = new Map<string, number>()
  const newNodeById = new Map<string, GraphNode>()
  for (let i = 0; i < n; i++) {
    const node = nodes[i]
    newIds[i] = node.id
    newIndex.set(node.id, i)
    newNodeById.set(node.id, node)
  }

  const lawTypes = activeEdgeTypes.value
  const etIdx = new Map(lawTypes.map((t, i) => [t.id, i]))
  const aList: number[] = []
  const bList: number[] = []
  const tList: number[] = []
  const dList: number[] = []
  const sList: number[] = []
  const vEdges = visibleEdges.value
  for (const e of vEdges) {
    const a = newIndex.get(e.from)
    const b = newIndex.get(e.to)
    if (a === undefined || b === undefined) continue
    const li = etIdx.get(e.typeId)
    if (li === undefined) continue
    const law = lawTypes[li]
    aList.push(a)
    bList.push(b)
    tList.push(li)
    dList.push(law.directed ? 1 : 0)
    sList.push(law.accelSplit)
  }
  const edgesAI = Int32Array.from(aList)
  const edgesBI = Int32Array.from(bList)
  const edgesTI = Uint16Array.from(tList)
  const edgesDir = Uint8Array.from(dList)
  const edgesSplit = Float32Array.from(sList)

  // 沿边定律：YAML forces 逐边型覆盖（键 = 边类型名）优先于数据集参数
  const forces = definition.value.forces
  const laws: GPLaw[] = lawTypes.map(et => {
    const o = forces?.edges?.[et.name]
    return {
      linkStrength: o?.link ?? et.params.linkStrength,
      linkRadius: o?.linkRadius ?? et.params.linkRadius,
      directed: et.directed,
      accelSplit: et.accelSplit,
    }
  })

  // 背景力矩阵：T×T 展平（行=受 a，列=施 b），缺失 = 0
  const T = types.length
  const seed = definition.value.seed
  const bgMatrix = new Float32Array(T * T)
  if (forces?.preset) {
    // YAML 预设 = 视图级动力学方程，覆盖数据集矩阵（random 系用视图 seed 复现）
    bgMatrix.set(generateBgMatrix(forces.preset, T, seed ?? 1))
  } else {
    for (let a = 0; a < T; a++) {
      const row = g.bgMatrix[types[a].id]
      if (!row) continue
      for (let b = 0; b < T; b++) {
        const v = row[types[b].id]
        if (typeof v === 'number' && Number.isFinite(v)) bgMatrix[a * T + b] = Math.max(-1, Math.min(1, v))
      }
    }
  }
  // 逐边型 bg 覆盖：该边型可见边两端节点的标签对矩阵元 += bg（对称叠加，clamp [-1,1]）
  let bgRadius = Number.isFinite(g.bgRadius) ? g.bgRadius : 140
  if (forces?.edges) {
    for (const et of lawTypes) {
      const o = forces.edges[et.name]
      if (o?.bg === undefined) continue
      for (const e of vEdges) {
        if (e.typeId !== et.id) continue
        const fa = newNodeById.get(e.from)?.typeIds
        const fb = newNodeById.get(e.to)?.typeIds
        if (!fa || !fb) continue
        for (const ta of fa) {
          const ai = typeIdxById.get(ta)
          if (ai === undefined) continue
          for (const tb of fb) {
            const bi = typeIdxById.get(tb)
            if (bi === undefined) continue
            bgMatrix[ai * T + bi] = Math.max(-1, Math.min(1, bgMatrix[ai * T + bi] + o.bg))
            bgMatrix[bi * T + ai] = Math.max(-1, Math.min(1, bgMatrix[bi * T + ai] + o.bg))
          }
        }
      }
      if (o.bgRadius !== undefined && Number.isFinite(o.bgRadius)) {
        bgRadius = Math.max(bgRadius, o.bgRadius)
      }
    }
  }

  // 位置延续：旧 id 保持坐标（休眠状态不被结构微调打断），新 id 螺旋补位。
  // 例外：seed 变更 = 用户「重新生成种子」→ 位置重新散布（螺旋 + 确定性抖动）
  const seedChanged = seed !== prevSeed
  prevSeed = seed
  let pos: Float32Array | undefined
  const prevBuf = bufHolder.buf
  if (!seedChanged && prevIds.length > 0 && prevBuf.length >= prevIds.length * 2) {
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
    edgesAI,    edgesBI,
    edgesTI,
    edgesDir,
    edgesSplit,
    laws,
    bgMatrix,
    bgRadius,
    width: size.value.width,
    height: size.value.height,
    pos,
    sinks: sinkConfigsOf(sinks.value),
    ...(seed !== undefined ? { seed } : {}),
  }
  // 只 transfer 主线程之后不再读的大缓冲；edges 走 structured clone（主线程要留 eA/eB 渲染）
  const transfer: Transferable[] = [typeOff.buffer, typeFlat.buffer]
  if (pos) transfer.push(pos.buffer)
  postToWorker(msg, transfer)
  // 物理演化时间随重新初始化清零（换图/换种子/结构重建 = 新的演化）
  simFrames = 0
  simTimeMs.value = 0

  // 本地渲染结构
  prevIds = newIds
  prevIndexById = newIndex
  ids = newIds
  indexById = newIndex
  nodeById = newNodeById
  eA = edgesAI
  eB = edgesBI
  edgeCount = edgesAI.length
  degrees = new Int32Array(n)
  for (let k = 0; k < edgeCount; k++) {
    degrees[eA[k]]++
    degrees[eB[k]]++
  }
  cssColors = types.map(t => t.color)
  typeBuckets = types.map(() => [])
  for (let i = 0; i < n; i++) typeBuckets[bucketOf[i]].push(i)
  adj = edgeCount > 15000 ? buildAdj(edgesAI, edgesBI, n) : null
  invalidateLabels()

  // 刚落进 worker 的新节点：钉在点击位置，稍后松手交给物理
  const placed = [...pendingPos.entries()]
  rebuildViews()
  for (const [id, p] of placed) {
    const idx = indexById.get(id)
    if (idx === undefined) continue
    postToWorker({ t: 'pin', index: idx, x: p.x, y: p.y })
    placeTimers.push(window.setTimeout(() => {
      if (dragId !== id) {
        postToWorker({ t: 'unpin', index: idx })
        postToWorker({ t: 'wake' })
      }
    }, 80))
  }

  // re-init 可能发生在拖拽中：恢复钉住
  if (dragId) {
    const idx = indexById.get(dragId)
    if (idx !== undefined) {
      dragIdx = idx
      postToWorker({ t: 'pin', index: idx, x: dragLast.x, y: dragLast.y })
    }
  }

  simState.value = 'running'
  needsRender = true
}

let reinitTimer: number | undefined
/** 上次应用的 seed：变更 = 用户「重新生成种子」，位置重新散布而非延续 */
let prevSeed: number | undefined
function scheduleReinit(): void {
  if (reinitTimer !== undefined) clearTimeout(reinitTimer)
  reinitTimer = window.setTimeout(() => {
    reinitTimer = undefined
    reinit()
  }, 300)
}

watch(
  () => [graph.value?.id, graph.value?.updatedAt, props.nodeIds, props.edgeTypeIds, props.definition] as const,
  () => scheduleReinit(),
)

// 视图盒几何变化 → worker resize + 布局重排（数据级节点数变化驱动自适应尺寸）
watch(size, (s) => {
  postToWorker({ t: 'resize', width: s.width, height: s.height })
  bumpGraphViewLayout()
  needsRender = true
})

/** 物理演化时间：由回传帧累计（帧间隔 16ms），re-init（换图/重散布/结构重建）清零；暂停/休眠自动停走 */
let simFrames = 0
const simTimeMs = ref(0)
const FRAME_MS = 16

function formatSimTime(ms: number): string {
  const total = Math.floor(ms / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function onWorkerMessage(e: MessageEvent): void {
  const msg = e.data as GPOutMessage
  if (msg.t === 'frame') {
    bufHolder.buf = msg.positions
    energy.value = msg.energy
    simState.value = 'running'
    simFrames += 1
    simTimeMs.value = simFrames * FRAME_MS
  } else {
    energy.value = msg.energy
    simState.value = 'sleeping'
  }
  needsRender = true
}

// ---------- 渲染（LOD 分级；相机变换 = scale + 平移） ----------

/** 缩放驱动 label：>1.5x 后视野内按度数 Top-N（非线性：随缩放 40→200）；选中/悬停常显 */
let labelPick: number[] = []
let labelPickAt = 0
let labelsDirty = true

function invalidateLabels(): void {
  labelsDirty = true
}

function recomputeLabelPick(): void {
  labelPickAt = performance.now()
  labelsDirty = false
  labelPick = []
  const s = cam.scale
  if (s <= 1.5 || !ids.length) return
  const W = size.value.width
  const H = size.value.height
  // 视野世界坐标范围（外扩一个节点半径的余量）
  const mx = 24 / s
  const x0 = cam.cx - W / (2 * s) - mx
  const x1 = cam.cx + W / (2 * s) + mx
  const y0 = cam.cy - H / (2 * s) - mx
  const y1 = cam.cy + H / (2 * s) + mx
  const buf = bufHolder.buf
  const inView: number[] = []
  for (let i = 0; i < ids.length; i++) {
    const x = buf[i * 2]
    const y = buf[i * 2 + 1]
    if (x >= x0 && x <= x1 && y >= y0 && y <= y1) inView.push(i)
  }
  // 非线性配额：1.5x→40，6x→200（上限）
  const quota = Math.max(40, Math.min(200, Math.round(40 + ((s - 1.5) / 4.5) * 160)))
  if (inView.length > quota) {
    inView.sort((a, b) => degrees[b] - degrees[a] || a - b)
    inView.length = quota
  }
  labelPick = inView
}

function render(): void {
  const canvas = canvasRef.value
  const g = graph.value
  if (!canvas || !g) return
  const W = size.value.width
  const H = size.value.height
  const n = ids.length
  const dpr = n <= 25000 ? Math.min(window.devicePixelRatio || 1, 1.5) : 1.25
  const bw = Math.round(W * dpr)
  const bh = Math.round(H * dpr)
  if (canvas.width !== bw) canvas.width = bw
  if (canvas.height !== bh) canvas.height = bh
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const buf = bufHolder.buf

  const selIdx = selectedNodeId.value ? indexById.get(selectedNodeId.value) ?? -1 : -1
  const hovIdx = hoverId.value ? indexById.get(hoverId.value) ?? -1 : -1

  // 世界空间绘制（相机变换：scale + 平移）
  const s = cam.scale
  const tx = W / 2 - cam.cx * s
  const ty = H / 2 - cam.cy * s
  // 清屏必须在单位变换下进行：相机变换下 clearRect 只覆盖世界空间 W×H 映射到的区域，
  // 缩放/平移后画布边缘不会被清掉 → 残影（sink 虚线环拖动时最明显）
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * tx, dpr * ty)

  // 边：≤15k 常显单 path；更多只画 hover/选中节点的邻边
  ctx.strokeStyle = 'rgba(120,130,150,0.25)'
  ctx.lineWidth = 1
  ctx.beginPath()
  if (edgeCount > 0 && edgeCount <= 15000) {
    for (let k = 0; k < edgeCount; k++) {
      const a = eA[k] * 2
      const b = eB[k] * 2
      ctx.moveTo(buf[a], buf[a + 1])
      ctx.lineTo(buf[b], buf[b + 1])
    }
  } else if (edgeCount > 15000 && (selIdx >= 0 || hovIdx >= 0)) {
    const pick = (idx: number) => {
      const list = adj?.[idx]
      if (!list) return
      for (const k of list) {
        const a = eA[k] * 2
        const b = eB[k] * 2
        ctx.moveTo(buf[a], buf[a + 1])
        ctx.lineTo(buf[b], buf[b + 1])
      }
    }
    if (selIdx >= 0) pick(selIdx)
    if (hovIdx >= 0 && hovIdx !== selIdx) pick(hovIdx)
  }
  ctx.stroke()

  // 节点：≤25k 按类型合并 arc 批渲染；更多 2px fillRect 点绘制（仍按类型分批）
  if (n > 0) {
    const small = n <= 25000
    for (let t = 0; t < typeBuckets.length; t++) {
      const bucket = typeBuckets[t]
      if (!bucket.length) continue
      ctx.beginPath()
      if (small) {
        for (const i of bucket) {
          const x = buf[i * 2]
          const y = buf[i * 2 + 1]
          ctx.moveTo(x + 6, y)
          ctx.arc(x, y, 6, 0, Math.PI * 2)
        }
      } else {
        for (const i of bucket) {
          const x = buf[i * 2]
          const y = buf[i * 2 + 1]
          ctx.rect(x - 1, y - 1, 2, 2)
        }
      }
      ctx.fillStyle = cssColors[t] ?? '#94a3b8'
      ctx.fill()
    }
  }
  // 待 re-init 的临时节点（编辑态新建 ≤300ms 窗口）
  if (pendingHolders.size) {
    ctx.fillStyle = '#94a3b8'
    for (const [, h] of pendingHolders) {
      ctx.beginPath()
      ctx.arc(h.buf[0], h.buf[1], 6, 0, Math.PI * 2)
      ctx.fill()
    }
  }

  // sinks：半径虚线圈（世界空间 = 物理作用范围，随缩放）；中心同心环/序号/选中圈在屏幕空间画
  const sinkList = sinks.value
  if (sinkList.length) {
    for (let i = 0; i < sinkList.length; i++) {
      const sk = sinkList[i]
      const p = sinkDrag && sinkDrag.index === i ? { x: sinkDragLive.x, y: sinkDragLive.y } : sinkPos(i, sk)
      const attract = sk.strength >= 0
      ctx.beginPath()
      ctx.arc(p.x, p.y, sk.radius, 0, Math.PI * 2)
      ctx.strokeStyle = attract ? 'rgba(37, 99, 235, 0.35)' : 'rgba(220, 38, 38, 0.35)'
      ctx.lineWidth = 1.2 / s
      ctx.setLineDash([6 / s, 4 / s])
      ctx.stroke()
    }
    ctx.setLineDash([])
  }

  // 屏幕空间绘制（字号/线宽不随缩放）：选中/hover 环 + label
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.textAlign = 'center'
  ctx.font = '9px system-ui, sans-serif'
  const hi = selIdx >= 0 ? selIdx : hovIdx
  if (hi >= 0) {
    const p = worldToScreen(buf[hi * 2], buf[hi * 2 + 1])
    ctx.beginPath()
    ctx.arc(p.x, p.y, selIdx >= 0 ? 8 : 7, 0, Math.PI * 2)
    ctx.strokeStyle = selIdx >= 0 ? '#1d4ed8' : 'rgba(29,78,216,0.55)'
    ctx.lineWidth = 2
    ctx.stroke()
    const node = nodeById.get(ids[hi])
    if (node) {
      ctx.fillStyle = 'rgba(60,70,90,0.85)'
      ctx.fillText(node.label, p.x, p.y + 16)
    }
  }

  // 缩放驱动 label：>1.5x 后视野内度数 Top-N（选中/悬停已在上面的常显分支画过，跳过）
  if (s > 1.5 && labelPick.length) {
    ctx.fillStyle = 'rgba(60,70,90,0.8)'
    for (const i of labelPick) {
      if (i === selIdx || i === hovIdx) continue
      const node = nodeById.get(ids[i])
      if (!node) continue
      const p = worldToScreen(buf[i * 2], buf[i * 2 + 1])
      ctx.fillText(node.label, p.x, p.y + 16)
    }
  }

  // sink 中心标记（恒定屏幕尺寸）：同心圆环（吸引=蓝/排斥=红）+ 序号标签 + 选中圈
  if (sinkList.length) {
    ctx.textAlign = 'center'
    for (let i = 0; i < sinkList.length; i++) {
      const sk = sinkList[i]
      const wp = sinkDrag && sinkDrag.index === i ? { x: sinkDragLive.x, y: sinkDragLive.y } : sinkPos(i, sk)
      const p = worldToScreen(wp.x, wp.y)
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
}

function loop(): void {
  rafId = requestAnimationFrame(loop)
  // label 选取：相机变化即时重算；否则 250ms 刷新（位置漂移进出视野）
  const now = performance.now()
  if ((cam.scale > 1.5 || labelPick.length > 0) && (labelsDirty || now - labelPickAt > 250)) {
    recomputeLabelPick()
  }
  if (needsRender) {
    needsRender = false
    render()
  }
}

// 测试/调试用：暴露模拟状态（Playwright 按实时粒子位置点击，避免漂移导致的不确定性）。
// 多实例共存：后来者覆盖，卸载时仅当仍是自己才删除。
// positions = 世界坐标；相机非 identity 时用 camera 自行换算（默认 identity：世界==屏幕）。
const debugRef = {
  positions,
  selectedNodeId,
  selectedSinkIdx,
  graphStore,
  togglePause,
  rerollDefinitionSeed,
  get simState() {
    return simState.value
  },
  get energy() {
    return energy.value
  },
  get paused() {
    return paused.value
  },
  get defError() {
    return defError.value
  },
  get seed() {
    return definition.value.seed ?? null
  },
  get sinks() {
    return sinks.value.map((s, i) => ({ ...s, ...sinkPos(i, s) }))
  },
  get selectedSink() {
    return selectedSinkIdx.value
  },
  get capture() {
    return definition.value.domain?.capture ?? null
  },
  get camera() {
    return { scale: cam.scale, cx: cam.cx, cy: cam.cy }
  },
}

// 预览页（[模拟] 页签）通过模板 ref 调用的只读 API
defineExpose({
  togglePause,
  rerollDefinitionSeed,
  snapshot: () => ({
    paused: paused.value,
    simState: simState.value,
    energy: energy.value,
    defError: defError.value,
    seed: definition.value.seed ?? null,
    nodeCount: ids.length,
    sinkCount: sinks.value.length,
    selectedSink: selectedSinkIdx.value,
  }),
})

onMounted(() => {
  resetCamera()
  worker = new Worker(new URL('../../services/graphPhysics.worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = onWorkerMessage
  rafId = requestAnimationFrame(loop)
  void graphStore.load().then(() => scheduleReinit())
  scheduleReinit()
  ;(window as unknown as { __gv?: unknown }).__gv = debugRef
})
onUnmounted(() => {
  if (labelEdit.value) commitLabel()
  else releaseLabelSession()
  if (reinitTimer !== undefined) clearTimeout(reinitTimer)
  for (const t of placeTimers) clearTimeout(t)
  cancelAnimationFrame(rafId)
  worker?.terminate()
  worker = null
  const w = window as unknown as { __gv?: unknown }
  if (w.__gv === debugRef) delete w.__gv
})

// ---------- 指针交互（非编辑态拖拽 = 平移相机；编辑态语义不变，全部走相机反变换） ----------

let dragId: string | null = null
let dragIdx = -1
let dragLast: { x: number; y: number } = { x: 0, y: 0 } // 世界坐标（pin 消息直接消费）
let panDrag: { sx: number; sy: number; cx: number; cy: number } | null = null
const panning = ref(false)
let lastHoverScan = 0

const cursorStyle = computed(() => (props.editing ? 'crosshair' : panning.value ? 'grabbing' : 'grab'))

function canvasPos(event: PointerEvent | MouseEvent | WheelEvent): { x: number; y: number } {
  const canvas = canvasRef.value!
  const rect = canvas.getBoundingClientRect()
  return { x: event.clientX - rect.left, y: event.clientY - rect.top }
}

/** 命中半径：恒定 10 屏幕 px（换算到世界坐标，保证缩放后手感一致） */
function hitRadiusWorld(): number {
  return Math.max(2, 10 / cam.scale)
}

/** 最近邻命中：worker 缓冲全量扫（世界坐标；10 万次距离比较 ≈0.5ms）+ 临时节点 */
function nearestHit(pos: { x: number; y: number }, radius: number): { id: string; idx: number } | null {
  const buf = bufHolder.buf
  const r2 = radius * radius
  let bestD = r2
  let bestId: string | null = null
  let bestIdx = -1
  const n = ids.length
  for (let i = 0; i < n; i++) {
    const dx = buf[i * 2] - pos.x
    const dy = buf[i * 2 + 1] - pos.y
    const d2 = dx * dx + dy * dy
    if (d2 < bestD) {
      bestD = d2
      bestId = ids[i]
      bestIdx = i
    }
  }
  for (const [id, p] of pendingPos) {
    const dx = p.x - pos.x
    const dy = p.y - pos.y
    const d2 = dx * dx + dy * dy
    if (d2 < bestD) {
      bestD = d2
      bestId = id
      bestIdx = -1
    }
  }
  return bestId ? { id: bestId, idx: bestIdx } : null
}

function nodeAt(pos: { x: number; y: number }): GraphNode | null {
  const hit = nearestHit(pos, hitRadiusWorld())
  return hit ? nodeById.get(hit.id) ?? null : null
}

function handlePointerDown(event: PointerEvent) {
  const sp = canvasPos(event)
  if (!props.editing) {
    // 非编辑态：canvas 拖拽 = 平移相机
    panDrag = { sx: sp.x, sy: sp.y, cx: cam.cx, cy: cam.cy }
    panning.value = true
    try {
      ;(event.target as HTMLElement).setPointerCapture?.(event.pointerId)
    } catch {
      // 合成事件无活动指针（WKWebView/测试环境）：捕获失败不影响平移
    }
    return
  }
  const pos = screenToWorld(sp.x, sp.y)
  lastPointerWorld.value = pos
  // sink 命中优先（中心是小目标，圈选它不建点/不连线）
  const si = sinkHit(pos)
  if (si !== null) {
    selectedSinkIdx.value = si
    selectedNodeId.value = null
    const sp2 = sinkPos(si, sinks.value[si])
    sinkDrag = { index: si, dx: pos.x - sp2.x, dy: pos.y - sp2.y }
    sinkDragLive.x = sp2.x
    sinkDragLive.y = sp2.y
    try {
      ;(event.target as HTMLElement).setPointerCapture?.(event.pointerId)
    } catch {
      // 合成事件无活动指针（WKWebView/测试环境）：捕获失败不影响拖拽
    }
    needsRender = true
    return
  }
  selectedSinkIdx.value = null
  const hit = nearestHit(pos, hitRadiusWorld())
  if (hit) {
    dragId = hit.id
    dragIdx = hit.idx
    dragLast = pos
    if (dragIdx >= 0) {
      postToWorker({ t: 'pin', index: dragIdx, x: pos.x, y: pos.y })
      postToWorker({ t: 'wake' })
    } else {
      movePendingNode(hit.id, pos.x, pos.y)
    }
    try {
      ;(event.target as HTMLElement).setPointerCapture?.(event.pointerId)
    } catch {
      // 合成事件无活动指针（WKWebView/测试环境）：捕获失败不影响交互
    }
    if (selectedNodeId.value && selectedNodeId.value !== hit.id) {
      // 点第二个节点：连线
      const typeId = ensureEdgeType()
      if (typeId) graphStore.addEdge(props.graphId, typeId, selectedNodeId.value, hit.id)
    }
    selectedNodeId.value = hit.id
  } else {
    selectedNodeId.value = null
    // 点空白：新建节点（类型 = 当前槽位）
    if (graph.value?.nodeTypes.length && activeTypeId.value) {
      const created = graphStore.addNode(props.graphId, [activeTypeId.value])
      if (created) {
        addPendingNode(created.id, pos.x, pos.y)
        nodeById.set(created.id, created)
        selectedNodeId.value = created.id
        needsRender = true
      }
    }
  }
}

function handlePointerMove(event: PointerEvent) {
  const sp = canvasPos(event)
  if (!props.editing && panDrag) {
    cam.cx = panDrag.cx - (sp.x - panDrag.sx) / cam.scale
    cam.cy = panDrag.cy - (sp.y - panDrag.sy) / cam.scale
    invalidateLabels()
    needsRender = true
    return
  }
  const pos = screenToWorld(sp.x, sp.y)
  if (props.editing) lastPointerWorld.value = pos
  // sink 拖拽：setSinks 实时（YAML 松手写回）
  if (props.editing && sinkDrag) {
    sinkDragLive.x = pos.x - sinkDrag.dx
    sinkDragLive.y = pos.y - sinkDrag.dy
    postSinks(sinks.value)
    needsRender = true
    return
  }
  if (props.editing && dragId) {
    dragLast = pos
    if (dragIdx >= 0) {
      postToWorker({ t: 'pin', index: dragIdx, x: pos.x, y: pos.y })
      postToWorker({ t: 'wake' })
    } else {
      movePendingNode(dragId, pos.x, pos.y)
    }
    needsRender = true
    return
  }
  // hover 命中：节流 ~100ms（世界坐标；10 万节点全扫 ≈0.5ms，可接受）
  const now = performance.now()
  if (now - lastHoverScan >= 100) {
    lastHoverScan = now
    const hit = nearestHit(pos, hitRadiusWorld())
    const id = hit?.id ?? null
    if (id !== hoverId.value) {
      hoverId.value = id
      needsRender = true
    }
  }
}

function handlePointerUp() {
  if (dragId && dragIdx >= 0) {
    postToWorker({ t: 'unpin', index: dragIdx })
    postToWorker({ t: 'wake' })
  }
  dragId = null
  dragIdx = -1
  if (sinkDrag) {
    const i = sinkDrag.index
    const s = sinks.value[i]
    sinkDrag = null
    if (s) {
      const next = [...sinks.value]
      next[i] = { ...s, x: round1(sinkDragLive.x), y: round1(sinkDragLive.y) }
      commitSinks(next)
    }
    needsRender = true
  }
  panDrag = null
  panning.value = false
}

function handlePointerLeave() {
  if (hoverId.value) {
    hoverId.value = null
    needsRender = true
  }
}

// ---------- 标签内联编辑 ----------

const labelEdit = ref<{ nodeId: string; x: number; y: number } | null>(null)
const labelDraft = ref('')
const labelInputRef = ref<HTMLInputElement | null>(null)
let labelSessionToken: number | null = null

function releaseLabelSession() {
  if (labelSessionToken !== null) {
    const token = labelSessionToken
    labelSessionToken = null
    endSession('graph-label', token)
  }
}

function handleDblClick(event: MouseEvent) {
  if (!props.editing) return
  const cp = canvasPos(event)
  const hit = nodeAt(screenToWorld(cp.x, cp.y))
  if (!hit) return
  const body = positions.get(hit.id)
  if (!body) return
  const sp = worldToScreen(body.x, body.y)
  labelSessionToken = beginSession(
    { kind: 'graph-label', targetId: `${props.nodeId ?? props.graphId}:${hit.id}`, source: 'GraphViewNode' },
    { commit: commitLabel, cancel: cancelLabel },
  )
  labelDraft.value = hit.label
  labelEdit.value = { nodeId: hit.id, x: Math.min(sp.x, size.value.width - 110), y: Math.max(4, sp.y - 24) }
  nextTick(() => { labelInputRef.value?.focus(); labelInputRef.value?.select() })
}

function handleLabelKeydown(event: KeyboardEvent) {
  if (isImeComposing(event)) return
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    event.stopPropagation()
    commitLabel()
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    cancelLabel()
    return
  }
  event.stopPropagation()
}

function commitLabel() {
  const edit = labelEdit.value
  if (!edit) return
  labelEdit.value = null
  releaseLabelSession()
  graphStore.updateNode(props.graphId, edit.nodeId, { label: labelDraft.value.trim() || '节点' })
  if (props.editing) {
    emit('restore-graph-session')
    nextTick(() => canvasRef.value?.focus())
  }
}

function cancelLabel() {
  if (!labelEdit.value) return
  labelEdit.value = null
  releaseLabelSession()
  if (props.editing) {
    emit('restore-graph-session')
    nextTick(() => canvasRef.value?.focus())
  }
}

// ---------- 键盘 ----------
//
// 编辑态（graph-canvas 活跃会话）：canvas 聚焦（stopPropagation），Space = 暂停/继续，+/- 缩放相机。
// 非编辑态：不再于 window capture 阶段悬停抢键，仅在视图容器自身显式获焦且非文本输入态时响应。

function handleCanvasKeydown(event: KeyboardEvent) {
  if (!props.editing || isImeComposing(event)) return
  if (editSession.isTextEditing || editSession.isModalOpen) return
  // 编辑态按键不外泄（画布全局快捷键已由 graph-canvas 会话静默；这里双保险 stop）
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') return
  event.stopPropagation()
  if (event.key === ' ') {
    event.preventDefault()
    togglePause()
    return
  }
  if (event.key === '+' || event.key === '=' || event.key === 'NumpadAdd') {
    event.preventDefault()
    zoomCenter(ZOOM_KEY_FACTOR)
    return
  }
  if (event.key === '-' || event.key === 'NumpadSubtract') {
    event.preventDefault()
    zoomCenter(1 / ZOOM_KEY_FACTOR)
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    handlePointerUp()
    selectedNodeId.value = null
    selectedSinkIdx.value = null
    emit('exit-edit')
    return
  }
  if (event.key === 's' || event.key === 'S') {
    event.preventDefault()
    placeSink(event.key === 's' ? DEFAULT_SINK_STRENGTH : -DEFAULT_SINK_STRENGTH)
    return
  }
  if (event.key === 'Enter') {
    if (selectedSinkIdx.value !== null) {
      event.preventDefault()
      captureSink(selectedSinkIdx.value)
    }
    return
  }
  if (event.key === 'Tab') {
    event.preventDefault()
    const types = graph.value?.edgeTypes ?? []
    if (types.length) {
      const idx = types.findIndex(t => t.id === activeEdgeTypeId.value)
      activeEdgeTypeId.value = types[(idx + 1) % types.length].id
    }
    return
  }
  if (event.key === 'Delete' || event.key === 'Backspace') {
    if (selectedSinkIdx.value !== null) {
      deleteSink(selectedSinkIdx.value)
    } else if (selectedNodeId.value) {
      graphStore.removeNode(props.graphId, selectedNodeId.value)
      selectedNodeId.value = null
    }
    return
  }
  const digit = /^[1-9]$/.exec(event.key)
  if (digit) {
    const types = graph.value?.nodeTypes ?? []
    const t = types[Number(digit[0]) - 1]
    if (!t) return
    activeTypeId.value = t.id
    // 有选中节点：快捷指定 = 替换为单标签集合（多标签精编去管理器大括号语法）
    if (selectedNodeId.value) {
      graphStore.updateNode(props.graphId, selectedNodeId.value, { typeIds: [t.id] })
    }
  }
}

/** 非编辑态：仅在图视图面板显式获焦且非文本输入/模态态时响应局部快捷键，绝不悬停抢键 */
function handleRootKeydown(event: KeyboardEvent): void {
  if (props.editing) return
  if (isImeComposing(event) || event.ctrlKey || event.metaKey || event.altKey) return
  if (editSession.isTextEditing || editSession.isModalOpen || isDomTextInput(event.target)) return
  if (!rootRef.value || !rootRef.value.contains(document.activeElement)) return

  if (event.key === ' ') {
    const targetEl = event.target as HTMLElement | null
    if (targetEl?.tagName === 'BUTTON') return
    event.preventDefault()
    event.stopPropagation()
    togglePause()
    return
  }
  if (event.key === '+' || event.key === '=' || event.key === 'NumpadAdd') {
    event.preventDefault()
    event.stopPropagation()
    zoomCenter(ZOOM_KEY_FACTOR)
    return
  }
  if (event.key === '-' || event.key === 'NumpadSubtract') {
    event.preventDefault()
    event.stopPropagation()
    zoomCenter(1 / ZOOM_KEY_FACTOR)
  }
}

function setParam(typeId: string, event: Event) {
  const value = Number((event.target as HTMLInputElement).value)
  graphStore.setEdgeTypeParam(props.graphId, typeId, 'linkStrength', value)
}

// ---------- 图例内联背景力（同种对角元）+ ⚙ 预设 ----------

function bgDiagValue(typeId: string): number {
  const v = graph.value?.bgMatrix?.[typeId]?.[typeId]
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

function setBgDiag(typeId: string, event: Event) {
  graphStore.setBgMatrix(props.graphId, typeId, typeId, Number((event.target as HTMLInputElement).value))
}

const PRESET_OPTIONS: Array<{ id: BgMatrixPreset; label: string }> = [
  { id: 'community', label: 'community（同种相聚）' },
  { id: 'standard', label: 'standard（全种弱引）' },
  { id: 'attract-all', label: 'attract-all（全域吸引）' },
  { id: 'repel-all', label: 'repel-all（全域排斥）' },
  { id: 'random-full', label: 'random-full（随机非对称）' },
  { id: 'random-symmetric', label: 'random-symmetric（随机对称）' },
]
const presetSel = ref<BgMatrixPreset | ''>('')
const presetSeed = ref((Date.now() % 1000000) >>> 0) // 视图 seed（v3 YAML 前用当前时间种子）
const randomPresetApplied = ref<BgMatrixPreset | null>(null)

/** 应用预设 = 写数据集 bgMatrix（generateBgMatrix → T×T 展平 → 按类型 id 落库，0 省略） */
function applyPreset(): void {
  const g = graph.value
  const p = presetSel.value
  if (!g || !p || !g.nodeTypes.length) return
  const isRandom = p === 'random-full' || p === 'random-symmetric'
  const flat = generateBgMatrix(p, g.nodeTypes.length, isRandom ? presetSeed.value : 1)
  const T = g.nodeTypes.length
  const matrix: Record<string, Record<string, number>> = {}
  for (let a = 0; a < T; a++) {
    const rowId = g.nodeTypes[a].id
    for (let b = 0; b < T; b++) {
      const v = Math.round(flat[a * T + b] * 1000) / 1000
      if (v !== 0) {
        if (!matrix[rowId]) matrix[rowId] = {}
        matrix[rowId][g.nodeTypes[b].id] = v
      }
    }
  }
  graphStore.setBgMatrixAll(g.id, matrix)
  randomPresetApplied.value = isRandom ? p : null
}

function rerollSeed(): void {
  presetSeed.value = Math.floor(Math.random() * 1000000)
  if (randomPresetApplied.value && presetSel.value) applyPreset()
}

// ---------- v3：视图种子重生成（写回 definition；worker 重新散布） ----------

/** 种子重生成：definition.seed 换随机整数并上报父级写回（旧式节点先合成默认 YAML） */
function rerollDefinitionSeed(): void {
  const seed = Math.floor(Math.random() * 1_000_000_000)
  const base = (props.definition ?? '').trim()
    ? props.definition!
    : defaultDefinitionYaml({ graphName: graph.value?.name, nodeIds: props.nodeIds })
  emit('update-definition', withSeed(base, seed))
}

// 进入/退出编辑态收尾
watch(() => props.editing, (editing) => {
  if (editing) {
    // 进入即聚焦 canvas：键盘（1-9/Tab/Delete/Space/Esc）直接可用
    nextTick(() => canvasRef.value?.focus())
  } else {
    handlePointerUp()
    selectedNodeId.value = null
    selectedSinkIdx.value = null
    hoverId.value = null
    if (labelEdit.value) {
      labelEdit.value = null
      releaseLabelSession()
    }
    panelOpen.value = false
    needsRender = true
  }
})
</script>

<style scoped>
.gv-node {
  position: relative;
  width: 100%;
  height: 100%;
  background: var(--color-bg);
  border-radius: 6px;
  overflow: hidden;
  font-family: system-ui, sans-serif;
}

.gv-canvas {
  display: block;
  width: 100%;
  height: 100%;
}

.gv-editing .gv-canvas {
  outline: 2px solid var(--color-primary);
  outline-offset: -2px;
  cursor: crosshair;
}

.gv-head {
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
  background: linear-gradient(rgba(255,255,255,0.85), rgba(255,255,255,0));
  pointer-events: none;
}

.gv-title { font-weight: 600; color: var(--color-text); }

.gv-time {
  font-variant-numeric: tabular-nums;
  font-family: 'SF Mono', 'Menlo', monospace;
  opacity: 0.9;
}
.gv-head .gv-gear { pointer-events: auto; margin-left: auto; }

.gv-def-warn {
  pointer-events: auto;
  color: #ea580c;
  font-weight: 600;
  cursor: help;
}

.gv-sim-badge {
  pointer-events: auto;
  border: 1px solid var(--color-border);
  background: rgba(255,255,255,0.8);
  border-radius: 8px;
  padding: 0 6px;
  font-size: 10px;
  color: var(--color-text);
  cursor: pointer;
}

.gv-sim-badge:hover { border-color: var(--color-primary); color: var(--color-primary); }

.gv-gear {
  border: none;
  background: transparent;
  cursor: pointer;
  font-size: 11px;
  padding: 2px 4px;
  border-radius: 4px;
  color: var(--color-text-secondary);
}

.gv-gear:hover { color: var(--color-primary); }

.gv-legend {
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
  background: linear-gradient(rgba(255,255,255,0), rgba(255,255,255,0.88));
}

.gv-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid transparent;
  background: rgba(255,255,255,0.75);
  border-radius: 8px;
  padding: 1px 7px;
  font-size: 10px;
  color: var(--color-text);
}

.gv-chip.active { border-color: var(--color-primary); }

.gv-chip-name {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: transparent;
  padding: 0;
  font-size: 10px;
  color: inherit;
  cursor: pointer;
}

.gv-bg {
  width: 56px;
  height: 12px;
  margin: 0;
  padding: 0;
}

.gv-bg-val {
  font-size: 9px;
  color: var(--color-text-secondary);
  min-width: 30px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.gv-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  display: inline-block;
}

.gv-edit-hint {
  color: var(--color-text-secondary);
  opacity: 0.85;
}

.gv-sink-tool {
  border: 1px solid var(--color-border);
  background: rgba(255,255,255,0.8);
  border-radius: 8px;
  padding: 1px 7px;
  font-size: 10px;
  color: var(--color-text);
  cursor: pointer;
}

.gv-sink-tool:hover { border-color: var(--color-primary); color: var(--color-primary); }

/* sink typeFilter 模式：chips 变过滤集选择（空集 = 全部） */
.gv-chip.gv-chip-filter { border-color: rgba(37, 99, 235, 0.4); }
.gv-chip.gv-chip-filter-on { background: rgba(37, 99, 235, 0.12); border-color: #2563eb; }
.gv-chip.gv-chip-filter-on .gv-chip-name { color: #1d4ed8; font-weight: 600; }

.gv-panel {
  position: absolute;
  right: 6px;
  bottom: 28px;
  width: 210px;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: 8px;
  padding: 8px;
  box-shadow: 0 6px 18px rgba(0,0,0,0.15);
  font-size: 10px;
}

.gv-preset {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}

.gv-preset-sel {
  flex: 1;
  min-width: 0;
  font-size: 10px;
  padding: 2px 4px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-bg);
  color: var(--color-text);
}

.gv-seed {
  font-size: 9px;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.gv-seed-roll {
  border: 1px solid var(--color-border);
  background: transparent;
  border-radius: 4px;
  cursor: pointer;
  font-size: 10px;
  padding: 0 4px;
  color: var(--color-text-secondary);
}

.gv-seed-roll:hover { color: var(--color-primary); border-color: var(--color-primary); }

.gv-law { margin-bottom: 8px; }
.gv-law:last-child { margin-bottom: 0; }

.gv-law-name { font-weight: 600; color: var(--color-text); margin-bottom: 2px; }

.gv-law label {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--color-text-secondary);
}

.gv-law input[type="range"] { flex: 1; }

.gv-law-empty { color: var(--color-text-secondary); line-height: 1.5; }

.gv-label-input {
  position: absolute;
  z-index: 5;
  width: 100px;
  font-size: 11px;
  padding: 2px 4px;
  border: 2px solid var(--color-primary);
  border-radius: 4px;
  outline: none;
}
</style>
