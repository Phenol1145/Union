#!/usr/bin/env node
/**
 * mathlib 声明级引用图 → OneLook GraphDataset JSON（离线，本地扫 .lean 源码）。
 *
 * 用法：
 *   ./node_modules/.bin/tsx scripts/import-mathlib-graph.ts <mathlib路径> [输出.json] [选项]
 * 选项：
 *   --prefix Mathlib/Probability   只扫该目录前缀（建议！全量边数会爆）
 *   --skip-kinds instance,axiom    跳过这些声明种类
 *   --max-edges-per-node 30        每个声明最多保留的出边（按首现顺序）
 *   --self                         保留同文件自引用边（默认去掉）
 *
 * 模型：声明=节点（类型=theorem/lemma/def/...），A 的陈述/证明里出现 B 的全名 ⇒ A—引用→B。
 * 命名空间解析：跟踪 namespace 栈给声明加前缀；open 语句用于裸名解析（v1 不处理 open ... in 的局部作用域）。
 * 注释/字符串掩码：块注释（可嵌套）、-- 行注释、字符串字面量在解析前统一替换为空格，
 * 避免 docstring 里的英文单词（is/of/for/...）被误捕为声明或引用边。
 * ID 用全名的 FNV-1a 哈希（确定性，重复导入稳定）。
 */
import { readdir, readFile, writeFile, stat } from 'node:fs/promises'
import path from 'node:path'

// ---------- 参数 ----------

const args = process.argv.slice(2)
const MATHLIB = args[0]
const OUT = args[1]?.endsWith('.json') ? args[1] : 'mathlib-graph.json'
function opt(name: string, dflt: string): string {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : dflt
}
const PREFIX = opt('prefix', 'Mathlib')
const SKIP_KINDS = new Set(opt('skip-kinds', '').split(',').filter(Boolean))
const MAX_EDGES_PER_NODE = Number(opt('max-edges-per-node', '30'))
const SELF = args.includes('--self')

if (!MATHLIB) {
  console.error('用法: tsx scripts/import-mathlib-graph.ts <mathlib路径> [输出.json] [--prefix 目录] [--skip-kinds a,b] [--max-edges-per-node n] [--self]')
  process.exit(1)
}

// ---------- 声明头解析 ----------

// 修饰符可叠加（protected noncomputable def 等）；class abbrev / irreducible_def 是 Lean4/mathlib 的特殊命令，分别按 abbrev/def 着色
const DECL_RE = /^\s*(?:@\[[^\]]*\]\s*)*(?:(?:nonrec|noncomputable|protected|private|meta|unsafe|partial)\s+)*(class\s+abbrev|irreducible_def|theorem|lemma|def|abbrev|instance|structure|inductive|class|axiom|constant|opaque)\s+([A-Za-z_][A-Za-z0-9_']*(?:\.[A-Za-z_][A-Za-z0-9_']*)*)/g
const NAMESPACE_RE = /^\s*namespace\s+([A-Za-z_][A-Za-z0-9_'.]*)/g
const END_NAMESPACE_RE = /^\s*end\s+([A-Za-z_][A-Za-z0-9_'.]*)/g
const OPEN_RE = /^\s*open\s+((?!\bscoped\b|.*\bin\b)[A-Za-z_][A-Za-z0-9_'.]*(?:\s+[A-Za-z_][A-Za-z0-9_'.]*)*)/g
const TOKEN_RE = /_root_\.[A-Za-z_][A-Za-z0-9_']*(?:\.[A-Za-z_][A-Za-z0-9_']*)*|[A-Za-z_][A-Za-z0-9_']*(?:\.[A-Za-z_][A-Za-z0-9_']*)*/g

/**
 * 注释/字符串掩码：把每行中的块注释（Lean 的 /- -/ 可嵌套）、-- 行注释、
 * 字符串字面量（含 r"..." 原始字符串）替换为空格，行数/列位置不变。
 * 目的：文档注释和命题文字里大量出现 is/of/for/function 等英文单词，
 * 会被 DECL_RE 误捕成假声明（如 docstring 行 "structure is ..." → 节点 MeasureTheory.is），
 * 也会被 pass 2 的裸名解析吸成数千条假边。保守处理：掩码而非删除。
 */
function maskCommentsAndStrings(text: string): string[] {
  const lines = text.split('\n')
  const out: string[] = []
  let depth = 0       // 块注释嵌套深度（-- 行注释只到行尾）
  let inStr = false
  let raw = false     // r"..." 原始字符串：反斜杠不转义
  for (const line of lines) {
    let res = ''
    for (let i = 0; i < line.length; i++) {
      const c = line[i]
      const two = line.slice(i, i + 2)
      if (inStr) {
        res += ' '
        if (c === '"' && (raw || line[i - 1] !== '\\')) { inStr = false; raw = false }
        continue
      }
      if (depth > 0) {
        res += ' '
        if (two === '-/') { depth--; i++ }
        else if (two === '/-') { depth++; i++ }
        continue
      }
      if (two === '--') { res += ' '.repeat(line.length - i); break } // 行注释：掩掉本行剩余
      if (two === '/-') { depth++; res += '  '; i++; continue }
      if (c === '"') {
        // 判定 r"..." 原始字符串（r 紧邻引号且前面不是标识符字符）
        raw = i > 0 && line[i - 1] === 'r' && (i < 2 || !/[A-Za-z0-9_']/.test(line[i - 2]))
        inStr = true
        res += ' '
        continue
      }
      res += c
    }
    if (inStr && !raw) inStr = false // Lean 字符串不跨行；防手误文件把状态带进下行
    out.push(res)
  }
  return out
}

interface Decl {
  name: string      // 全名 Foo.bar
  kind: string
  file: string      // 相对路径
  line: number
}

async function* walk(dir: string, prefix: string): AsyncGenerator<string> {
  const full = prefix ? path.join(dir, prefix) : dir
  for (const entry of await readdir(full, { withFileTypes: true })) {
    const p = path.join(full, entry.name)
    if (entry.isDirectory()) yield* walk(dir, path.join(prefix, entry.name))
    else if (entry.name.endsWith('.lean')) yield p
  }
}

function fnv1a(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

// ---------- 第一遍：收集全部声明（全名集合 + 每文件声明） ----------

const declByName = new Map<string, Decl>()
const fileDecls = new Map<string, Decl[]>()
let scanned = 0

console.error('pass 1: 扫描声明…')
for await (const file of walk(MATHLIB, PREFIX)) {
  const rel = path.relative(MATHLIB, file)
  const text = await readFile(file, 'utf8')
  const lines = maskCommentsAndStrings(text)
  const nsStack: string[] = []
  const decls: Decl[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const ns = NAMESPACE_RE.exec(line)
    if (ns) { nsStack.push(ns[1]); continue }
    const endNs = END_NAMESPACE_RE.exec(line)
    if (endNs) {
      const idx = nsStack.lastIndexOf(endNs[1])
      if (idx >= 0) nsStack.length = idx
      continue
    }
    DECL_RE.lastIndex = 0
    const m = DECL_RE.exec(line)
    if (!m) continue
    const kind = ({ 'class abbrev': 'abbrev', irreducible_def: 'def' } as Record<string, string>)[m[1]] ?? m[1]
    if (SKIP_KINDS.has(kind)) continue
    const raw = m[2].replace(/^_root_\./, '')
    const full = raw.includes('.') ? raw : [...nsStack, raw].join('.')
    const decl: Decl = { name: full, kind, file: rel, line: i + 1 }
    decls.push(decl)
    if (!declByName.has(full)) declByName.set(full, decl)
  }
  if (decls.length) fileDecls.set(rel, decls)
  if (++scanned % 1000 === 0) console.error(`  ${scanned} 文件, ${declByName.size} 声明`)
}

console.error(`pass 1 完成: ${scanned} 文件, ${declByName.size} 声明 (skip-kinds: ${[...SKIP_KINDS].join(',') || '无'})`)

// 裸名 → 候选全名：构建末段索引（只在 open 命名空间里查，控制歧义）
console.error('pass 2: 构建引用边…')

const edgeSet = new Set<string>()
const ownerEdges = new Map<string, Set<string>>()
let edgeCount = 0

for (const [rel, decls] of fileDecls) {
  const text = await readFile(path.join(MATHLIB, rel), 'utf8')
  const lines = maskCommentsAndStrings(text)
  const opens: string[] = []
  for (const line of lines) {
    OPEN_RE.lastIndex = 0
    const om = OPEN_RE.exec(line)
    if (om) opens.push(...om[1].split(/\s+/))
  }

  // 每行归属的声明（二分找 <= line 的最后一个声明行）
  const starts = decls.map(d => d.line)
  const ownerOf = (lineNo: number): Decl | null => {
    let lo = 0, hi = starts.length - 1, ans = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (starts[mid] <= lineNo) { ans = mid; lo = mid + 1 } else hi = mid - 1
    }
    return ans >= 0 ? decls[ans] : null
  }

  for (let i = 0; i < lines.length; i++) {
    const owner = ownerOf(i + 1)
    if (!owner) continue
    let out = ownerEdges.get(owner.name)
    if (out && out.size >= MAX_EDGES_PER_NODE) continue
    TOKEN_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = TOKEN_RE.exec(lines[i]))) {
      let token = m[0].replace(/^_root_\./, '')
      let target: string | null = null
      if (token.includes('.')) {
        if (declByName.has(token)) target = token
      } else {
        // 裸名：当前 namespace 前缀 + 各 open
        const current = owner.name.slice(0, owner.name.lastIndexOf('.'))
        const candidates = current ? [current, ...opens] : opens
        for (const ns of candidates) {
          const full = ns ? `${ns}.${token}` : token
          if (declByName.has(full)) { target = full; break }
        }
      }
      if (!target || target === owner.name) continue
      if (!SELF && declByName.get(target)!.file === owner.file) continue
      if (!out) { out = new Set(); ownerEdges.set(owner.name, out) }
      if (out.size >= MAX_EDGES_PER_NODE) break
      if (out.has(target)) continue
      out.add(target)
      const key = `${owner.name}→${target}`
      if (!edgeSet.has(key)) { edgeSet.add(key); edgeCount++ }
    }
  }
}

console.error(`pass 2 完成: ${edgeCount} 条边`)

// ---------- 输出 GraphDataset JSON ----------

const KIND_COLORS: Record<string, string> = {
  theorem: '#ef4444', lemma: '#f97316', def: '#3b82f6', abbrev: '#60a5fa',
  structure: '#10b981', class: '#14b8a6', inductive: '#22c55e',
  instance: '#a78bfa', axiom: '#dc2626', constant: '#dc2626', opaque: '#94a3b8',
}

const kinds = [...new Set([...declByName.values()].map(d => d.kind))].filter(k => !SKIP_KINDS.has(k))
const nodeTypes = kinds.map(k => ({ id: `kt-${k}`, name: k, color: KIND_COLORS[k] ?? '#64748b' }))
const typeIdByKind = new Map(nodeTypes.map(t => [t.name, t.id]))

const nodes = [...declByName.values()].map(d => ({
  id: fnv1a(d.name),
  typeId: typeIdByKind.get(d.kind)!,
  label: d.name,
  props: { file: d.file, line: String(d.line), kind: d.kind },
}))

const nodesInScope = new Set(nodes.map(n => n.id))
const lawId = 'law-ref'
const edges: Array<{ id: string; typeId: string; from: string; to: string }> = []
for (const key of edgeSet) {
  const [fromName, toName] = key.split('→')
  const from = fnv1a(fromName)
  const to = fnv1a(toName)
  if (!nodesInScope.has(from) || !nodesInScope.has(to)) continue
  edges.push({ id: `e-${from}-${to}`, typeId: lawId, from, to })
}

const graph = {
  id: `mathlib-${fnv1a(PREFIX || 'full')}-${Date.now().toString(36)}`,
  name: `mathlib${PREFIX ? `: ${PREFIX.split('/').pop()}` : '（全量）'}`,
  nodeTypes,
  edgeTypes: [{
    id: lawId,
    name: '引用',
    fromTypeId: null,
    toTypeId: null,
    params: { linkStrength: 0.5, linkRadius: 90, bgStrength: 0.05, bgRadius: 140 },
  }],
  nodes,
  edges,
  createdAt: Date.now(),
  updatedAt: Date.now(),
}

const json = JSON.stringify(graph)
await writeFile(OUT, json)
const size = (await stat(OUT)).size

console.log(JSON.stringify({
  输出: OUT, 字节: size, 节点: nodes.length, 边: edges.length,
  声明种类: kinds, 前缀: PREFIX || '（全量）',
}, null, 2))
