/**
 * BibTeX 解析器（v1，够用为度）：
 * - 支持 @type{key, field={value}} / field="value" / field=value 三种取值；
 * - 括号/引号配平跳过；@comment/@preamble/@string 忽略（@string 不做宏展开）；
 * - 常见 TeX 音符/命令转 Unicode，花括号剥壳，`--`/`---` 转连接号；
 * - 作者按 BibTeX 惯例 `and` 分隔，逗号式 "Family, Given" 优先。
 */
import type { SourceAuthor, SourceEntry, SourceType } from './types'

const ENTRY_START = /^@(\w+)\s*([({])/

/** TeX 音符 → Unicode（覆盖常见西欧/北欧字符；未识别的原样保留） */
const ACCENTS: Record<string, string> = {
  "'": '́', '`': '̀', '^': '̂', '"': '̈', '~': '̃', '=': '̄',
  '.': '̇', 'u': '̆', 'v': '̌', 'H': '̋', 't': '͡', 'c': '̧', 'd': '̣', 'b': '̱',
}

const SYMBOLS: Record<string, string> = {
  'ae': 'æ', 'AE': 'Æ', 'oe': 'œ', 'OE': 'Œ', 'aa': 'å', 'AA': 'Å',
  'o': 'ø', 'O': 'Ø', 'l': 'ł', 'L': 'Ł', 'ss': 'ß', 'i': 'ı', 'j': 'ȷ',
  // 希腊字母（数学标题里常见 $\alpha$ 这类）
  'alpha': 'α', 'beta': 'β', 'gamma': 'γ', 'delta': 'δ', 'epsilon': 'ε',
  'zeta': 'ζ', 'eta': 'η', 'theta': 'θ', 'iota': 'ι', 'kappa': 'κ',
  'lambda': 'λ', 'mu': 'μ', 'nu': 'ν', 'xi': 'ξ', 'pi': 'π', 'rho': 'ρ',
  'sigma': 'σ', 'tau': 'τ', 'upsilon': 'υ', 'phi': 'φ', 'chi': 'χ',
  'psi': 'ψ', 'omega': 'ω',
  'Gamma': 'Γ', 'Delta': 'Δ', 'Theta': 'Θ', 'Lambda': 'Λ', 'Pi': 'Π',
  'Sigma': 'Σ', 'Phi': 'Φ', 'Psi': 'Ψ', 'Omega': 'Ω',
  'infty': '∞', 'leq': '≤', 'geq': '≥', 'neq': '≠', 'times': '×',
  'cdot': '·', 'pm': '±',
}

export function stripTex(value: string): string {
  let s = value
  // \'{e} / \`e / \"{o} 等音符
  s = s.replace(/\\(['`^"~=.uvHtcbd])\s*\{?([A-Za-z])\}?/g, (_m, accent: string, ch: string) => {
    const comb = ACCENTS[accent]
    return comb ? ch + comb : ch
  })
  // \ae \ss \alpha 等符号/希腊字母命令
  s = s.replace(/\\(ae|AE|oe|OE|aa|AA|o|O|l|L|ss|i|j|alpha|beta|gamma|delta|epsilon|zeta|eta|theta|iota|kappa|lambda|mu|nu|xi|pi|rho|sigma|tau|upsilon|phi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Pi|Sigma|Phi|Psi|Omega|infty|leq|geq|neq|times|cdot|pm)\b/g,
    (m, name: string) => SYMBOLS[name] ?? m)
  // 数学定界符 $\alpha$ 的 $ 直接去掉
  s = s.replace(/\$+/g, '')
  // 剥掉格式命令的花括号外壳：{\em text} / \emph{text} → text
  s = s.replace(/\\(?:em|emph|it|textit|bf|textbf|sf|texttt|url)\s*\{/g, '')
  // 剩余花括号剥壳（BibTeX 的分组语法）
  s = s.replace(/[{}]/g, '')
  // 连接号与空格规范化
  s = s.replace(/---/g, '—').replace(/--/g, '–')
  s = s.replace(/\\([&%$#_{}])/g, (m) => m[1])
  s = s.replace(/~/g, ' ')
  s = s.replace(/[ \t]+/g, ' ')
  return s.trim()
}

/** BibTeX 作者分割："Family, Given" 优先，否则末词为姓（von 词 v1 不处理） */
export function parseAuthor(raw: string): SourceAuthor {
  const cleaned = stripTex(raw)
  if (cleaned.includes(',')) {
    const idx = cleaned.indexOf(',')
    const family = cleaned.slice(0, idx).trim()
    const given = cleaned.slice(idx + 1).trim().replace(/^,\s*/, '')
    return { family, given, full: cleaned }
  }
  const tokens = cleaned.split(' ').filter(Boolean)
  if (tokens.length <= 1) return { family: cleaned, given: '', full: cleaned }
  const family = tokens[tokens.length - 1]
  const given = tokens.slice(0, -1).join(' ')
  return { family, given, full: cleaned }
}

export function splitAuthors(field: string): SourceAuthor[] {
  return field
    .split(/\s+and\s+/i)
    .map(a => a.trim())
    .filter(Boolean)
    .map(parseAuthor)
}

const TYPE_MAP: Record<string, SourceType> = {
  article: 'article', journal: 'article', manuscript: 'article',
  book: 'book', booklet: 'book',
  inbook: 'chapter', incollection: 'chapter',
  inproceedings: 'conference', conference: 'conference', proceedings: 'conference',
  phdthesis: 'thesis', mastersthesis: 'thesis', thesis: 'thesis',
  misc: 'other', techreport: 'other', unpublished: 'other', online: 'other',
  preprint: 'preprint', eprint: 'preprint',
}

interface RawEntry {
  type: string
  key: string
  fields: Record<string, string>
}

function readBalanced(text: string, start: number, open: string, close: string): { value: string; end: number } {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (ch === open) depth += 1
    else if (ch === close) {
      depth -= 1
      if (depth === 0) return { value: text.slice(start + 1, i), end: i + 1 }
    }
  }
  return { value: text.slice(start + 1), end: text.length }
}

/** 逐条扫描 @entry；不做 @string 宏展开（遇到 \macro 原样保留） */
export function parseBibtex(text: string): RawEntry[] {
  const entries: RawEntry[] = []
  let i = 0
  while (i < text.length) {
    const at = text.indexOf('@', i)
    if (at === -1) break
    const m = ENTRY_START.exec(text.slice(at))
    if (!m || m.index !== 0) { i = at + 1; continue }
    const type = m[1].toLowerCase()
    const open = m[2]
    const close = open === '{' ? '}' : ')'
    const body = readBalanced(text, at + m[0].length - 1, open, close)
    i = body.end
    if (type === 'comment' || type === 'preamble' || type === 'string') continue

    // key = 到第一个逗号
    const keyEnd = body.value.indexOf(',')
    if (keyEnd === -1) continue
    const key = body.value.slice(0, keyEnd).trim()
    const fields: Record<string, string> = {}
    let rest = body.value.slice(keyEnd + 1)
    while (rest.trim()) {
      const fm = /^\s*([A-Za-z][A-Za-z0-9_-]*)\s*=\s*/.exec(rest)
      if (!fm) break
      const name = fm[1].toLowerCase()
      let pos = fm[0].length
      let value = ''
      while (pos < rest.length) {
        const ch = rest[pos]
        if (ch === '{') {
          const r = readBalanced(rest, pos, '{', '}')
          value += r.value
          pos = r.end
          break
        }
        if (ch === '"') {
          let j = pos + 1
          while (j < rest.length && rest[j] !== '"') {
            if (rest[j] === '\\') j += 1
            j += 1
          }
          value = rest.slice(pos + 1, j)
          pos = j + 1
          break
        }
        // 裸值（数字等）：读到逗号
        let j = pos
        while (j < rest.length && rest[j] !== ',') j += 1
        value = rest.slice(pos, j).trim()
        pos = j
        break
      }
      fields[name] = value
      const comma = rest.indexOf(',', pos)
      rest = comma === -1 ? '' : rest.slice(comma + 1)
    }
    entries.push({ type, key, fields })
  }
  return entries
}

function pick(fields: Record<string, string>, ...names: string[]): string {
  for (const n of names) {
    const v = fields[n]
    if (v && v.trim()) return v
  }
  return ''
}

export function bibtexToSource(raw: RawEntry, makeId: () => string): Omit<SourceEntry, 'createdAt' | 'updatedAt'> {
  const fields = raw.fields
  const authorField = pick(fields, 'author', 'authors', 'editor')
  const yearText = pick(fields, 'year', 'date').match(/\d{4}/)?.[0]
  const doi = pick(fields, 'doi').replace(/^https?:\/\/doi\.org\//i, '')
  const eprint = pick(fields, 'eprint')
  const journal = pick(fields, 'journal', 'journaltitle', 'jtitle')
  const booktitle = pick(fields, 'booktitle')
  return {
    id: makeId(),
    key: raw.key,
    type: TYPE_MAP[raw.type] ?? 'other',
    title: stripTex(pick(fields, 'title')),
    authors: authorField ? splitAuthors(authorField) : [],
    year: yearText ? Number(yearText) : null,
    venue: stripTex(journal || booktitle || pick(fields, 'publisher', 'school', 'institution')),
    doi,
    arxivId: raw.type === 'misc' && eprint && !doi ? eprint : '',
    url: pick(fields, 'url', 'howpublished').replace(/^\\url\{|\}$/g, ''),
    abstract: stripTex(pick(fields, 'abstract')),
    origin: 'bibtex',
    raw: JSON.stringify(raw),
  }
}

export function looksLikeBibtex(text: string): boolean {
  return /^\s*@\w+\s*[({]/m.test(text)
}
