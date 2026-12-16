/**
 * 图视图 v3 YAML 定义层。
 *
 * 视图 = 动力学方程 + 种子：definition 是视图节点的真身（data.graphView.definition）。
 * 本模块负责：schema 解析（可读错误：行号+原因）、合法才应用的校验、
 * 存量节点（无 definition）的默认 YAML 合成、种子重生成后的回写序列化。
 *
 * Schema（与 HANDOFF「图视图 v3 蓝图」一致）：
 * ```yaml
 * graph: mathlib: Probability      # 数据集引用（文档用；绑定以 graphView.graphId 为准）
 * domain:                          # 定义域 = 关系/字段预筛选（可省略 = 全部）
 *   types: [theorem, lemma]        # 节点类型名（至少命中一个标签）
 *   props: { file: "*Probability*" } # 属性子串/glob 匹配
 *   search: "ergodic"              # label 大小写不敏感子串
 *   neighborhood: { from: [<id>], depth: 2 }  # BFS 邻域（与其它过滤条件 AND）
 * forces:                          # 方程：力学预设 或 逐边型覆盖
 *   preset: community              # community/standard/attract-all/repel-all/random-full/random-symmetric
 *   # 引用: { link: 0.5, linkRadius: 90, bg: 0.05, bgRadius: 140 }
 * sinks:                           # 静态施力者（视图层，不进数据集，支持 typeFilter）
 *   - { x: 120, y: 80, strength: 0.6, radius: 200, types: [theorem] }
 * seed: 42                         # 随机种子（螺旋初始化抖动 + random 系预设）
 * ```
 */
import { parseDocument, stringify, isMap } from 'yaml'
import type { Document, YAMLMap } from 'yaml'
import type { BgMatrixPreset } from '@/services/graphPhysics/presets'

// ---------- Schema 类型 ----------

export interface GvDomain {
  /** 节点类型名集合（至少命中一个标签） */
  types?: string[]
  /** 属性过滤：值支持 *glob* 或纯子串（大小写敏感） */
  props?: Record<string, string>
  /** label 子串（大小写不敏感） */
  search?: string
  /** 邻域 BFS：from 起点 id 集合 + 深度（0 = 仅起点集合本身） */
  neighborhood?: { from: string[]; depth: number }
  /** sink 捕获聚类（涌现结果回写；不驱动过滤） */
  capture?: GvCapture
}

/** 逐边型力学覆盖（键 = 边类型名） */
export interface GvEdgeForceOverride {
  link?: number
  linkRadius?: number
  /** 该边型两端类型间的附加背景力（写入视图 bg 矩阵，对称） */
  bg?: number
  bgRadius?: number
}

export interface GvForces {
  preset?: BgMatrixPreset
  /** 键 = 边类型名（排除保留键 preset） */
  edges?: Record<string, GvEdgeForceOverride>
}

/** sink 捕获聚类（definition.domain.capture：命名聚类 = 涌现结果的落盘） */
export interface GvCapture {
  /** 聚类名（sink 序号 + 日期，如 sink2-2026-11-06） */
  name: string
  /** 来源 sink 序号（1-based） */
  sink?: number
  /** 捕获日期（YYYY-MM-DD） */
  date?: string
  /** 半径内粒子 id 集合（视图当前可见粒子） */
  nodes: string[]
}

/** 静态施力者（视图层）：固定点 ±strength 单端力（正=吸引/负=排斥），radius 内线性衰减 */
export interface GvSink {
  /** 世界坐标（固定点中心）；缺省 = 视图中心黄金角占位（兼容阶段二无位置写法） */
  x?: number
  y?: number
  strength: number
  radius: number
  /** 类型名过滤（空/缺省 = 全部粒子） */
  types?: string[]
}

export interface GraphViewDefinition {
  graph?: string
  domain?: GvDomain
  forces?: GvForces
  sinks?: GvSink[]
  seed?: number
}

export type GraphDefinitionResult =
  | { ok: true; def: GraphViewDefinition }
  | { ok: false; error: string }

export const BG_PRESET_NAMES: BgMatrixPreset[] = [
  'community', 'standard', 'attract-all', 'repel-all', 'random-full', 'random-symmetric',
]

// ---------- 行号定位辅助 ----------

/** 在 YAML 文本里定位 key 的行号（顶层或给定缩进路径）；找不到返回 null */
function findKeyLine(text: string, key: string, indent = 0): number | null {
  const re = new RegExp(`^\\s{${indent}}${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`)
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (re.test(lines[i])) return i + 1
  }
  return null
}

function err(text: string, key: string | null, reason: string): GraphDefinitionResult {
  const line = key ? findKeyLine(text, key) : null
  return { ok: false, error: line ? `第 ${line} 行：${reason}` : reason }
}

// ---------- 校验工具 ----------

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function asNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/** 逐项校验 string[]（拒绝非字符串元素） */
function asStringList(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null
  const out: string[] = []
  for (const item of v) {
    if (typeof item !== 'string') return null
    const t = item.trim()
    if (t) out.push(t)
  }
  return out
}

// ---------- 主解析 ----------

/**
 * 解析 + 校验 YAML 定义。失败返回可读错误（尽量带行号），成功返回结构化定义。
 * 空文档视为合法空定义（= 全部缺省）。
 */
export function parseGraphDefinition(yamlText: string): GraphDefinitionResult {
  let doc: Document
  try {
    doc = parseDocument(yamlText)
  } catch (e) {
    const line = (e as { linePos?: Array<{ line: number; col: number }> })?.linePos?.[0]?.line
    const msg = (e as Error)?.message?.split('\n')[0] || 'YAML 语法错误'
    return { ok: false, error: line ? `第 ${line} 行：${msg}` : msg }
  }
  if (doc.errors.length) {
    const e = doc.errors[0]
    const line = e.linePos?.[0]?.line
    // 去掉 yaml 自带的 "at line X, column Y:" 定位（我们已有自己的行号前缀）
    let msg = e.message.split('\n')[0].replace(/\s+at line \d+, column \d+:\s*$/, '')
    if (/nested mapping/i.test(msg)) {
      msg += '（值里含「: 」时用引号包裹，如 graph: "名字: 子名"）'
    }
    return { ok: false, error: line ? `第 ${line} 行：${msg}` : msg }
  }
  const root = doc.contents
  if (root == null) return { ok: true, def: {} }
  const raw = doc.toJS() as unknown
  if (!isRecord(raw)) return err(yamlText, null, '顶层必须是 YAML 映射（key: value）')

  const def: GraphViewDefinition = {}
  const keys = new Set(Object.keys(raw))
  const allowed = new Set(['graph', 'domain', 'forces', 'sinks', 'seed'])
  for (const k of keys) {
    if (!allowed.has(k)) return err(yamlText, k, `未知字段「${k}」（允许：graph/domain/forces/sinks/seed）`)
  }

  // graph: 字符串（引用注释；绑定真源是 graphView.graphId）
  if (raw.graph !== undefined) {
    if (typeof raw.graph !== 'string') return err(yamlText, 'graph', 'graph 必须是字符串（数据集引用）')
    def.graph = raw.graph
  }

  // seed: 整数
  if (raw.seed !== undefined) {
    const s = asNumber(raw.seed)
    if (s === null || !Number.isInteger(s)) return err(yamlText, 'seed', 'seed 必须是整数')
    def.seed = s
  }

  // domain
  if (raw.domain !== undefined) {
    if (!isRecord(raw.domain)) return err(yamlText, 'domain', 'domain 必须是映射（types/props/search/neighborhood）')
    const d = raw.domain
    const domain: GvDomain = {}
    for (const k of Object.keys(d)) {
      if (!['types', 'props', 'search', 'neighborhood', 'capture'].includes(k)) {
        return err(yamlText, k, `domain 未知字段「${k}」`)
      }
    }
    if (d.types !== undefined) {
      const types = asStringList(d.types)
      if (!types) return err(yamlText, 'types', 'domain.types 必须是字符串数组，如 [theorem, lemma]')
      if (types.length) domain.types = types
    }
    if (d.props !== undefined) {
      if (!isRecord(d.props)) return err(yamlText, 'props', 'domain.props 必须是映射，如 { file: "*Probability*" }')
      const props: Record<string, string> = {}
      for (const [k, v] of Object.entries(d.props)) {
        if (typeof v !== 'string') return err(yamlText, k, `domain.props.${k} 的值必须是字符串`)
        props[k] = v
      }
      if (Object.keys(props).length) domain.props = props
    }
    if (d.search !== undefined) {
      if (typeof d.search !== 'string') return err(yamlText, 'search', 'domain.search 必须是字符串')
      if (d.search.trim()) domain.search = d.search
    }
    if (d.neighborhood !== undefined) {
      if (!isRecord(d.neighborhood)) return err(yamlText, 'neighborhood', 'domain.neighborhood 必须是映射 { from: [...], depth: n }')
      const nb = d.neighborhood
      const from = asStringList(nb.from)
      if (!from?.length) return err(yamlText, 'from', 'domain.neighborhood.from 必须是非空字符串数组（节点 id）')
      const depth = asNumber(nb.depth)
      if (depth === null || !Number.isInteger(depth) || depth < 0) {
        return err(yamlText, 'depth', 'domain.neighborhood.depth 必须是 ≥0 的整数（0 = 仅起点集合本身）')
      }
      domain.neighborhood = { from, depth }
    }
    if (d.capture !== undefined) {
      if (!isRecord(d.capture)) return err(yamlText, 'capture', 'domain.capture 必须是映射 { name, nodes, sink?, date? }')
      const c = d.capture
      for (const k of Object.keys(c)) {
        if (!['name', 'nodes', 'sink', 'date'].includes(k)) {
          return err(yamlText, k, `domain.capture 未知字段「${k}」`)
        }
      }
      if (typeof c.name !== 'string' || !c.name.trim()) {
        return err(yamlText, 'name', 'domain.capture.name 必须是非空字符串')
      }
      if (!Array.isArray(c.nodes) || c.nodes.some(n => typeof n !== 'string')) {
        return err(yamlText, 'nodes', 'domain.capture.nodes 必须是字符串数组（节点 id）')
      }
      const cap: GvCapture = { name: c.name.trim(), nodes: [...c.nodes] }
      if (c.sink !== undefined) {
        const sn = asNumber(c.sink)
        if (sn === null || !Number.isInteger(sn) || sn < 1) {
          return err(yamlText, 'sink', 'domain.capture.sink 必须是 ≥1 的整数（sink 序号）')
        }
        cap.sink = sn
      }
      if (c.date !== undefined) {
        if (typeof c.date !== 'string') return err(yamlText, 'date', 'domain.capture.date 必须是字符串')
        cap.date = c.date
      }
      domain.capture = cap
    }
    if (Object.keys(domain).length) def.domain = domain
  }

  // forces：预设名 或 { preset: 名, <边型名>: { link, linkRadius, bg, bgRadius } }
  if (raw.forces !== undefined) {
    const forces: GvForces = {}
    if (typeof raw.forces === 'string') {
      // forces: community（简写）
      if (!BG_PRESET_NAMES.includes(raw.forces as BgMatrixPreset)) {
        return err(yamlText, 'forces', `未知力学预设「${raw.forces}」（可选：${BG_PRESET_NAMES.join('/')}）`)
      }
      forces.preset = raw.forces as BgMatrixPreset
    } else if (isRecord(raw.forces)) {
      for (const [k, v] of Object.entries(raw.forces)) {
        if (k === 'preset') {
          if (typeof v !== 'string' || !BG_PRESET_NAMES.includes(v as BgMatrixPreset)) {
            return err(yamlText, 'preset', `未知力学预设「${String(v)}」（可选：${BG_PRESET_NAMES.join('/')}）`)
          }
          forces.preset = v as BgMatrixPreset
        } else {
          if (!isRecord(v)) return err(yamlText, k, `forces.${k} 必须是映射 { link, linkRadius, bg, bgRadius }`)
          const o: GvEdgeForceOverride = {}
          for (const ok of Object.keys(v)) {
            if (!['link', 'linkRadius', 'bg', 'bgRadius'].includes(ok)) {
              return err(yamlText, ok, `forces.${k} 未知字段「${ok}」`)
            }
          }
          const link = v.link !== undefined ? asNumber(v.link) : null
          if (v.link !== undefined && link === null) return err(yamlText, 'link', `forces.${k}.link 必须是数字`)
          if (link !== null) o.link = link
          const linkRadius = v.linkRadius !== undefined ? asNumber(v.linkRadius) : null
          if (v.linkRadius !== undefined && linkRadius === null) return err(yamlText, 'linkRadius', `forces.${k}.linkRadius 必须是数字`)
          if (linkRadius !== null) o.linkRadius = linkRadius
          const bg = v.bg !== undefined ? asNumber(v.bg) : null
          if (v.bg !== undefined && bg === null) return err(yamlText, 'bg', `forces.${k}.bg 必须是数字`)
          if (bg !== null) o.bg = bg
          const bgRadius = v.bgRadius !== undefined ? asNumber(v.bgRadius) : null
          if (v.bgRadius !== undefined && bgRadius === null) return err(yamlText, 'bgRadius', `forces.${k}.bgRadius 必须是数字`)
          if (bgRadius !== null) o.bgRadius = bgRadius
          if (!forces.edges) forces.edges = {}
          forces.edges[k] = o
        }
      }
    } else {
      return err(yamlText, 'forces', 'forces 必须是预设名字符串或映射')
    }
    if (forces.preset || forces.edges) def.forces = forces
  }

  // sinks
  if (raw.sinks !== undefined) {
    if (!Array.isArray(raw.sinks)) return err(yamlText, 'sinks', 'sinks 必须是数组')
    const sinks: GvSink[] = []
    const base = findKeyLine(yamlText, 'sinks')
    const lines = yamlText.split('\n')
    /** sinks 数组第 i 项的行号（"- " 前缀行） */
    const sinkLine = (i: number): number | null => {
      if (base === null) return null
      let seen = 0
      for (let li = base; li < lines.length; li++) {
        if (/^\s*-\s*/.test(lines[li])) {
          if (seen === i) return li + 1
          seen++
        }
      }
      return null
    }
    const sinkErr = (i: number, reason: string): GraphDefinitionResult => {
      const line = sinkLine(i)
      return { ok: false, error: line ? `第 ${line} 行：${reason}` : reason }
    }
    for (let i = 0; i < raw.sinks.length; i++) {
      const s = raw.sinks[i]
      if (!isRecord(s)) return sinkErr(i, `sinks[${i + 1}] 必须是映射 { x?, y?, strength, radius, types? }`)
      const strength = asNumber(s.strength)
      if (strength === null) return sinkErr(i, `sinks[${i + 1}]：strength 必须是数字（正=吸引/负=排斥）`)
      const radius = asNumber(s.radius)
      if (radius === null || radius <= 0) return sinkErr(i, `sinks[${i + 1}]：radius 必须是正数`)
      const x = s.x !== undefined ? asNumber(s.x) : null
      if (s.x !== undefined && x === null) return sinkErr(i, `sinks[${i + 1}]：x 必须是数字（世界坐标）`)
      const y = s.y !== undefined ? asNumber(s.y) : null
      if (s.y !== undefined && y === null) return sinkErr(i, `sinks[${i + 1}]：y 必须是数字（世界坐标）`)
      const types = s.types !== undefined ? asStringList(s.types) : null
      if (s.types !== undefined && !types) return sinkErr(i, `sinks[${i + 1}]：types 必须是字符串数组`)
      const sink: GvSink = { strength, radius }
      if (x !== null) sink.x = x
      if (y !== null) sink.y = y
      if (types?.length) sink.types = types
      sinks.push(sink)
    }
    if (sinks.length) def.sinks = sinks
  }

  return { ok: true, def }
}

// ---------- 默认 YAML 合成（存量节点无 definition） ----------

/**
 * 从旧式结构化字段合成默认 YAML（视图 = 数据集引用 + 选取）。
 * nodeIds → domain.neighborhood depth 0（精确等价：仅这些节点本身）；
 * edgeTypeIds 无 schema 对应，保留在结构化字段里继续生效（[定义] 页签有提示行）。
 * 与解析器同构，保证 round-trip 稳定。
 */
export function defaultDefinitionYaml(fields: {
  graphName?: string
  nodeIds?: string[]
  seed?: number
}): string {
  const lines: string[] = []
  if (fields.graphName) lines.push(`graph: ${safeScalar(fields.graphName)}`)
  if (fields.nodeIds?.length) {
    lines.push('domain:')
    lines.push(`  neighborhood: { from: ${inlineList(fields.nodeIds)}, depth: 0 }`)
  }
  if (fields.seed !== undefined) lines.push(`seed: ${fields.seed}`)
  return lines.join('\n') + '\n'
}

function inlineList(items: string[]): string {
  return `[${items.map(safeScalar).join(', ')}]`
}

/** 需要引号时加引号（含空格/特殊字符/纯数字歧义时） */
function safeScalar(s: string): string {
  if (/^[A-Za-z_][\w:.-]*$/.test(s)) return s
  return JSON.stringify(s)
}

// ---------- 序列化（种子重生成回写） ----------

/** 把 definition.seed 换成新值并回写 YAML 文本（保留其余原文：按行替换/追加 seed 行） */
export function withSeed(yamlText: string, seed: number): string {
  const lines = yamlText.split('\n')
  const seedRe = /^(\s*)seed\s*:\s*.*$/
  for (let i = 0; i < lines.length; i++) {
    if (seedRe.test(lines[i])) {
      lines[i] = lines[i].replace(seedRe, `$1seed: ${seed}`)
      return lines.join('\n')
    }
  }
  // 无 seed 行：追加到末尾
  return yamlText.replace(/\n*$/, '') + `\nseed: ${seed}\n`
}

/** 去除 seed 行（同步种子移除时保持文本整洁） */
export function withoutSeed(yamlText: string): string {
  return yamlText
    .split('\n')
    .filter(l => !/^\s*seed\s*:/.test(l))
    .join('\n')
}

// ---------- sink / capture 回写（阶段三：编辑交互 → definition YAML） ----------

/** 数值规整：坐标 0.1px 精度足够；strength/radius 取 3 位小数防浮点长尾 */
function roundNum(v: number, dp: number): number {
  const k = 10 ** dp
  return Math.round(v * k) / k
}

function sinkToJS(s: GvSink): Record<string, unknown> {
  const out: Record<string, unknown> = {
    strength: roundNum(s.strength, 3),
    radius: roundNum(s.radius, 1),
  }
  if (s.x !== undefined) out.x = roundNum(s.x, 1)
  if (s.y !== undefined) out.y = roundNum(s.y, 1)
  if (s.types?.length) out.types = [...s.types]
  return out
}

function captureToJS(c: GvCapture): Record<string, unknown> {
  const out: Record<string, unknown> = { name: c.name, nodes: [...c.nodes] }
  if (c.sink !== undefined) out.sink = c.sink
  if (c.date) out.date = c.date
  return out
}

/**
 * YAML Document 补丁：在保留原文档风格（块/流式、注释、键序）的前提下改指定键。
 * 解析不出内容或补丁抛错时保守返回原文——此时 definition 本就有解析错误，
 * 错误提示已展示给用户，不应被静默改写。
 */
function patchDefinition(text: string, patch: (doc: Document) => void): string {
  try {
    const doc = parseDocument(text)
    if (!doc.contents) return text
    patch(doc)
    return doc.toString()
  } catch (e) {
    console.warn('[gvdef] definition 写入失败，保留原文', e)
    return text
  }
}

/** 全量替换 sinks 段（空数组 = 删除该段）；定义其余部分保留原文 */
export function withSinks(yamlText: string, sinks: GvSink[]): string {
  if (!yamlText.trim()) return stringify({ sinks: sinks.map(sinkToJS) })
  return patchDefinition(yamlText, doc => {
    if (sinks.length) doc.set('sinks', sinks.map(sinkToJS))
    else doc.delete('sinks')
  })
}

/** 写入/替换/删除 domain.capture（sink 捕获聚类回写）；domain 非映射时重建为块映射 */
export function withCapture(yamlText: string, capture: GvCapture | null): string {
  if (!yamlText.trim()) return capture ? stringify({ domain: { capture: captureToJS(capture) } }) : yamlText
  return patchDefinition(yamlText, doc => {
    const domNode = doc.get('domain')
    if (isMap(domNode)) {
      if (capture) domNode.set('capture', captureToJS(capture))
      else domNode.delete('capture')
    } else if (capture) {
      const m = doc.createNode({}) as YAMLMap
      m.set('capture', captureToJS(capture))
      doc.set('domain', m)
    }
    // domain 非映射且无 capture 可写：保持原样（该 YAML 本就不合法，错误已展示）
  })
}

/** 全量序列化（definition → YAML 文本；当前主要用于测试对照） */
export function serializeDefinition(def: GraphViewDefinition): string {
  return stringify(JSON.parse(JSON.stringify(def)) as Record<string, unknown>) || ''
}

export { mulberry32 } from '@/services/graphPhysics/presets'
