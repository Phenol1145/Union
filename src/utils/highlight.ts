import { ref, computed } from 'vue'
import { createHighlighterCore, type HighlighterCore, type LanguageRegistration, type ThemedToken } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
import themeGitHubLight from 'shiki/themes/github-light.mjs'
import { LANGUAGE_MANIFEST } from './languageManifest'

/**
 * Shiki（VS Code 同款 TextMate 语法）语法高亮 + 语言包管理。
 *
 * - 引擎用纯 JS 的 @shikijs/engine-javascript：避免 oniguruma WASM 的资源加载问题
 *   （app 内嵌 OCI + base=./ 相对路径下 .wasm 定位很脆），代价是极少数语法着色略糙；
 * - shiki 全部 ~360 个语言包经 import.meta.glob 注册为懒加载 chunk，
 *   「安装」= 下载该 chunk 并 loadLanguage；启用集合持久化在 localStorage；
 * - 卸载只把语言移出搜索列表（编辑器语言行 / LANG 模式候选），
 *   语法仍留在内存里——使用中节点继续高亮，重装随时恢复；
 * - highlightCode 保持同步签名：语法未加载时回落转义纯文本，
 *   加载完成 bump highlightVersion 让依赖它的 computed 自动重算。
 */

export interface LanguageInfo {
  value: string
  label: string
  aliases: string[]
}

/** 全部语言包的懒加载器（vite 编译期为每个包产一个独立 chunk，安装时才下载） */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const PACK_LOADERS = import.meta.glob('../../node_modules/shiki/dist/langs/*.mjs') as Record<string, () => Promise<any>>

/** 无语法文件、但保留在语言列表里的虚拟条目（恒可用，不可装卸） */
const VIRTUAL_PACKS: Record<string, LanguageInfo> = {
  text: { value: 'text', label: '纯文本', aliases: ['plain', 'plaintext', 'txt', '纯文本'] },
  lean: { value: 'lean', label: 'Lean', aliases: ['lean4'] },
}

/** 展示名修正：grammar displayName 与既有用户认知不一致的地方 */
const LABEL_OVERRIDES: Record<string, string> = {
  bash: 'Bash', // grammar 里叫 Shell
}

/** 别名补充：manifest 未覆盖、旧版本支持过的别名 */
const EXTRA_ALIASES: Record<string, string[]> = {
  javascript: ['node'],
  cpp: ['cxx', 'cc'],
  html: ['htm'],
}

/** 首次使用（或无存储）时默认启用的语言包 */
const DEFAULT_PACKS = [
  'python', 'typescript', 'javascript', 'rust', 'scala', 'json', 'bash', 'html',
  'css', 'sql', 'java', 'cpp', 'go', 'yaml', 'markdown',
]

const STORAGE_KEY = 'onelook:lang-packs'

export function labelOfLanguage(value: string): string {
  if (VIRTUAL_PACKS[value]) return VIRTUAL_PACKS[value].label
  return LABEL_OVERRIDES[value] || LANGUAGE_MANIFEST[value]?.label || value
}

export function aliasesOfLanguage(value: string): string[] {
  return [...(LANGUAGE_MANIFEST[value]?.aliases ?? []), ...(EXTRA_ALIASES[value] ?? [])]
}

function loadEnabled(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return [...DEFAULT_PACKS]
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return [...DEFAULT_PACKS]
    // 只保留 manifest 中存在的包（防御脏数据/旧包名）
    return parsed.filter(v => typeof v === 'string' && v in LANGUAGE_MANIFEST)
  } catch {
    return [...DEFAULT_PACKS]
  }
}

function saveEnabled(values: string[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(values))
  } catch {
    // 私密模式等场景写不进去：本次会话内仍生效
  }
}

// ---------- 响应式状态 ----------

/** 启用集合：驱动编辑器语言行 / LANG 模式候选列表 */
const enabledSet = ref<Set<string>>(new Set(loadEnabled()))
/** 已下载到内存的语法（>= 启用集合；卸载不摘除，使用中节点继续高亮） */
const installedSet = ref<Set<string>>(new Set())
/** 正在安装的语言包（UI 用） */
export const installingLanguage = ref<string | null>(null)

/** 就绪版本号：初始化/安装完成后 bump，引用它的 computed 重跑 */
export const highlightVersion = ref(0)

export const isLanguageEnabled = (value: string): boolean =>
  value in VIRTUAL_PACKS || enabledSet.value.has(value)

export const isLanguageInstalled = (value: string): boolean =>
  value in VIRTUAL_PACKS || installedSet.value.has(value)

/** 搜索列表：虚拟条目 + 启用的包，按展示名排序（text 固定最前） */
export const enabledLanguages = computed<LanguageInfo[]>(() => {
  const values = [...enabledSet.value].filter(v => v in LANGUAGE_MANIFEST)
  const infos = values.map(v => ({ value: v, label: labelOfLanguage(v), aliases: aliasesOfLanguage(v) }))
  for (const virtual of Object.values(VIRTUAL_PACKS)) {
    if (!enabledSet.value.has(virtual.value)) infos.push(virtual)
  }
  infos.sort((a, b) => {
    if (a.value === 'text') return -1
    if (b.value === 'text') return 1
    return a.label.localeCompare(b.label)
  })
  return infos
})

/** 语言包管理器的完整清单（含未安装） */
export const allLanguagePacks = computed<LanguageInfo[]>(() => {
  const infos = Object.keys(LANGUAGE_MANIFEST).map(v => ({
    value: v,
    label: labelOfLanguage(v),
    aliases: aliasesOfLanguage(v),
  }))
  infos.sort((a, b) => a.label.localeCompare(b.label))
  return infos
})

/**
 * 语言搜索评分（越小越靠前，Infinity=不匹配）：
 * key 精确 > label 精确 > 别名精确 > key/label 前缀 > 别名前缀 >
 * key/label 包含 > 别名包含 > key 子序列兜底。
 * 供编辑器语言行、LANG 模式、语言包管理器共用。
 * 注意 shiki 有 kt/kts、py 等同名 label 的小包（如 kt 的 label 也是 Kotlin），
 * key 精确优先保证回车选到与输入完全一致的那个包。
 */
export function scoreLanguage(lang: LanguageInfo, query: string): number {
  const q = query.trim().toLowerCase()
  if (!q) return 0
  const key = lang.value.toLowerCase()
  const name = lang.label.toLowerCase()
  const aliases = lang.aliases.map(a => a.toLowerCase())
  if (key === q) return 0
  if (name === q) return 1
  if (aliases.includes(q)) return 2
  if (key.startsWith(q)) return 3
  if (name.startsWith(q)) return 4
  if (aliases.some(a => a.startsWith(q))) return 5
  if (key.includes(q)) return 6
  if (name.includes(q)) return 7
  if (aliases.some(a => a.includes(q))) return 8
  let cursor = 0
  for (const char of key) {
    if (char === q[cursor]) cursor += 1
    if (cursor === q.length) return 9
  }
  return Infinity
}

// ---------- 高亮器生命周期 ----------

const THEME = 'github-light'

let highlighter: HighlighterCore | null = null
let initPromise: Promise<void> | null = null

function packPath(value: string): string | null {
  const path = `../../node_modules/shiki/dist/langs/${value}.mjs`
  return path in PACK_LOADERS ? path : null
}

async function loadPackInto(instance: HighlighterCore, value: string): Promise<boolean> {
  const path = packPath(value)
  if (!path) return false
  const mod = await PACK_LOADERS[path]()
  const reg = (mod as { default: LanguageRegistration | LanguageRegistration[] }).default
  await instance.loadLanguage(reg)
  return true
}

async function initHighlighter(): Promise<void> {
  const instance = await createHighlighterCore({
    themes: [themeGitHubLight],
    langs: [],
    engine: createJavaScriptRegexEngine(),
  })
  highlighter = instance
  const loaded = new Set<string>()
  await Promise.all([...enabledSet.value].map(async (value) => {
    try {
      if (await loadPackInto(instance, value)) loaded.add(value)
    } catch (error) {
      console.warn(`[highlight] 语言包 ${value} 加载失败`, error)
    }
  }))
  installedSet.value = loaded
  highlightVersion.value += 1
}

/** 幂等启动初始化；失败后可重试（initPromise 复位） */
export function ensureHighlighter(): Promise<void> {
  if (!initPromise) {
    initPromise = initHighlighter().catch((error) => {
      initPromise = null
      console.error('[highlight] shiki 初始化失败，代码高亮回落纯文本', error)
    })
  }
  return initPromise
}

/** 安装语言包：下载 chunk → 注册语法 → 加入启用集合并持久化 */
export async function installLanguage(value: string): Promise<boolean> {
  if (!(value in LANGUAGE_MANIFEST) || enabledSet.value.has(value)) return true
  await ensureHighlighter()
  if (!highlighter) return false
  installingLanguage.value = value
  try {
    const ok = await loadPackInto(highlighter, value)
    if (!ok) return false
    installedSet.value = new Set([...installedSet.value, value])
    const next = new Set([...enabledSet.value, value])
    enabledSet.value = next
    saveEnabled([...next])
    highlightVersion.value += 1
    return true
  } catch (error) {
    console.error(`[highlight] 安装语言包 ${value} 失败`, error)
    return false
  } finally {
    installingLanguage.value = null
  }
}

/**
 * 卸载语言包：仅从搜索列表移除并持久化。
 * 语法保留在内存中——文档里正在使用的节点继续高亮；再次安装即时可用。
 */
export function uninstallLanguage(value: string) {
  if (!(value in LANGUAGE_MANIFEST) || !enabledSet.value.has(value)) return
  const next = new Set(enabledSet.value)
  next.delete(value)
  enabledSet.value = next
  saveEnabled([...next])
}

/** 恢复默认启用集（不摘除已下载语法） */
export function resetLanguages() {
  enabledSet.value = new Set(DEFAULT_PACKS)
  saveEnabled([...DEFAULT_PACKS])
}

// ---------- 渲染 ----------

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 我们的语言 value → shiki 语言名；虚拟/未知包返回 null（按纯文本） */
function toShikiLang(language: string): string | null {
  if (language in VIRTUAL_PACKS) return null
  return packPath(language) ? language : null
}

// Shiki FontStyle 位标志
const FONT_ITALIC = 1
const FONT_BOLD = 2
const FONT_UNDERLINE = 4

/** ThemedToken[][] → 行内样式 span（保留调用方 <pre> 容器与换行结构） */
function renderTokens(lines: ThemedToken[][]): string {
  return lines.map((line) => {
    return line.map((token) => {
      const fontStyle = token.fontStyle ?? 0
      const styles: string[] = []
      if (token.color) styles.push(`color:${token.color}`)
      if (fontStyle & FONT_BOLD) styles.push('font-weight:600')
      if (fontStyle & FONT_UNDERLINE) styles.push('text-decoration:underline')
      const styleAttr = styles.length ? ` style="${styles.join(';')}"` : ''
      const italicAttr = fontStyle & FONT_ITALIC ? ' class="sh-italic"' : ''
      return `<span${italicAttr}${styleAttr}>${escapeHtml(token.content)}</span>`
    }).join('')
  }).join('\n')
}

/**
 * 同步高亮：语法已加载时返回着色 HTML（span 级行内样式），否则转义纯文本。
 * 卸载的语言若仍在内存中（使用中节点）继续高亮。
 */
export function highlightCode(code: string, language: string): string {
  const lang = toShikiLang(language)
  if (highlighter && lang) {
    try {
      const { tokens } = highlighter.codeToTokens(code, { lang, theme: THEME })
      return renderTokens(tokens)
    } catch {
      // 语法未加载/异常：回落纯文本，不影响编辑
    }
  }
  return escapeHtml(code)
}

// 模块加载即启动初始化，首次渲染代码节点时大概率已就绪
void ensureHighlighter()
