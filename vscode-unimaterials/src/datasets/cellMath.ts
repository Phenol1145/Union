/**
 * Pure, zero-dependency, offline, CSP-safe in-cell LaTeX formula renderer
 * for UniStorage TableDB cells (`$...$` and `$$...$$`).
 */

const GREEK_AND_SYMBOLS: Record<string, string> = {
  // Lowercase Greek
  alpha: '\u03B1',
  beta: '\u03B2',
  gamma: '\u03B3',
  delta: '\u03B4',
  epsilon: '\u03B5',
  varepsilon: '\u03B5',
  zeta: '\u03B6',
  eta: '\u03B7',
  theta: '\u03B8',
  vartheta: '\u03D1',
  iota: '\u03B9',
  kappa: '\u03BA',
  lambda: '\u03BB',
  mu: '\u03BC',
  nu: '\u03BD',
  xi: '\u03BE',
  pi: '\u03C0',
  varpi: '\u03D6',
  rho: '\u03C1',
  varrho: '\u03F1',
  sigma: '\u03C3',
  varsigma: '\u03C2',
  tau: '\u03C4',
  upsilon: '\u03C5',
  phi: '\u03C6',
  varphi: '\u03D5',
  chi: '\u03C7',
  psi: '\u03C8',
  omega: '\u03C9',
  // Uppercase Greek
  Gamma: '\u0393',
  Delta: '\u0394',
  Theta: '\u0398',
  Lambda: '\u039B',
  Xi: '\u039E',
  Pi: '\u03A0',
  Sigma: '\u03A3',
  Upsilon: '\u03A5',
  Phi: '\u03A6',
  Psi: '\u03A8',
  Omega: '\u03A9',
  // Operators, relations & symbols
  le: '\u2264',
  leq: '\u2264',
  ge: '\u2265',
  geq: '\u2265',
  ne: '\u2260',
  neq: '\u2260',
  approx: '\u2248',
  pm: '\u00B1',
  mp: '\u2213',
  times: '\u00D7',
  cdot: '\u00B7',
  div: '\u00F7',
  infty: '\u221E',
  sum: '\u2211',
  prod: '\u220F',
  int: '\u222B',
  partial: '\u2202',
  nabla: '\u2207',
  to: '\u2192',
  rightarrow: '\u2192',
  leftarrow: '\u2190',
  leftrightarrow: '\u2194',
  Rightarrow: '\u21D2',
  Leftarrow: '\u21D0',
  Leftrightarrow: '\u21D4',
  in: '\u2208',
  notin: '\u2209',
  subset: '\u2282',
  subseteq: '\u2286',
  supset: '\u2283',
  supseteq: '\u2287',
  cup: '\u222A',
  cap: '\u2229',
  forall: '\u2200',
  exists: '\u2203',
  equiv: '\u2261',
  sim: '\u223C',
  simeq: '\u2243',
  cong: '\u2245',
  propto: '\u221D',
  perp: '\u22A5',
  parallel: '\u2225',
  angle: '\u2220',
  circ: '\u2218',
  bullet: '\u2022',
  dots: '\u2026',
  ldots: '\u2026',
  cdots: '\u22EF',
  vdots: '\u22EE',
  ddots: '\u22F1',
  ell: '\u2113',
  hbar: '\u210F',
  emptyset: '\u2205',
  varnothing: '\u2205',
  neg: '\u00AC',
  lnot: '\u00AC',
  land: '\u2227',
  wedge: '\u2227',
  lor: '\u2228',
  vee: '\u2228',
  oplus: '\u2295',
  otimes: '\u2297',
  langle: '\u27E8',
  rangle: '\u27E9',
  lceil: '\u2308',
  rceil: '\u2309',
  lfloor: '\u230A',
  rfloor: '\u230B',
}

const NAMED_FUNCTIONS = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc',
  'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh',
  'log', 'ln', 'lg', 'exp', 'lim', 'sup', 'inf',
  'max', 'min', 'arg', 'det', 'dim', 'gcd', 'ker', 'Pr', 'deg',
])

const BLACKBOARD_LETTERS: Record<string, string> = {
  R: '\u211D',
  N: '\u2115',
  Z: '\u2124',
  Q: '\u211A',
  C: '\u2102',
  H: '\u210D',
  P: '\u2119',
}

const ACCENT_MARKS: Record<string, string> = {
  hat: '^',
  vec: '\u2192',
  tilde: '~',
  dot: '\u00B7',
  ddot: '\u00B7\u00B7',
}

interface ParseState {
  s: string
  i: number
}

interface MathSegment {
  kind: 'text' | 'inline' | 'display'
  value: string
}

function escapeMathHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function isEscapedAt(text: string, idx: number): boolean {
  let slashes = 0
  let p = idx - 1
  while (p >= 0 && text[p] === '\\') {
    slashes += 1
    p -= 1
  }
  return slashes % 2 === 1
}

function splitMathSegments(text: string): MathSegment[] {
  const s = String(text ?? '')
  const out: MathSegment[] = []
  let i = 0
  let buf = ''

  const flushText = () => {
    if (buf.length > 0) {
      out.push({ kind: 'text', value: buf })
      buf = ''
    }
  }

  while (i < s.length) {
    if (s[i] === '\\' && i + 1 < s.length && s[i + 1] === '$') {
      buf += '$'
      i += 2
      continue
    }

    if (s[i] === '$' && !isEscapedAt(s, i)) {
      if (s[i + 1] === '$') {
        let close = i + 2
        let found = -1
        while (close < s.length - 1) {
          if (s[close] === '$' && s[close + 1] === '$' && !isEscapedAt(s, close)) {
            found = close
            break
          }
          close += 1
        }
        if (found > i + 2 && s.slice(i + 2, found).trim().length > 0) {
          flushText()
          out.push({ kind: 'display', value: s.slice(i + 2, found) })
          i = found + 2
          continue
        }
        buf += '$$'
        i += 2
        continue
      }

      // Single $...$ inline math: disallow leading/trailing space to avoid matching currency like "$5 and $10"
      if (i + 1 < s.length && !/\s/.test(s[i + 1])) {
        let close = i + 1
        let found = -1
        while (close < s.length) {
          if (s[close] === '$' && !isEscapedAt(s, close)) {
            if (close > i + 1 && !/\s/.test(s[close - 1])) {
              found = close
            }
            break
          }
          if (s[close] === '\n' || s[close] === '\r') break
          close += 1
        }
        if (found > i + 1) {
          flushText()
          out.push({ kind: 'inline', value: s.slice(i + 1, found) })
          i = found + 1
          continue
        }
      }
    }

    buf += s[i]
    i += 1
  }

  flushText()
  return out
}

function skipSpaces(st: ParseState): void {
  while (st.i < st.s.length && /\s/.test(st.s[st.i])) st.i += 1
}

function readRawGroup(st: ParseState): string {
  skipSpaces(st)
  if (st.i >= st.s.length) return ''
  if (st.s[st.i] === '{') {
    st.i += 1
    let depth = 1
    let raw = ''
    while (st.i < st.s.length && depth > 0) {
      const ch = st.s[st.i]
      st.i += 1
      if (ch === '{') {
        depth += 1
        raw += ch
      } else if (ch === '}') {
        depth -= 1
        if (depth > 0) raw += ch
      } else {
        raw += ch
      }
    }
    return raw
  }
  const ch = st.s[st.i]
  st.i += 1
  return ch
}

function readGroupHtml(st: ParseState): string {
  skipSpaces(st)
  if (st.i >= st.s.length) return ''
  if (st.s[st.i] === '{') {
    st.i += 1
    return parseExpr(st, '}')
  }
  return parseAtom(st)
}

function readOptionalBracketHtml(st: ParseState): string | null {
  skipSpaces(st)
  if (st.i < st.s.length && st.s[st.i] === '[') {
    st.i += 1
    return parseExpr(st, ']')
  }
  return null
}

function parseCommand(st: ParseState): string {
  // Assumes st.s[st.i] === '\\'
  st.i += 1
  if (st.i >= st.s.length) return '\\'

  const next = st.s[st.i]
  if (!/[A-Za-z]/.test(next)) {
    st.i += 1
    if (next === ',') return '&thinsp;'
    if (next === ';' || next === ':') return '&ensp;'
    if (next === '!') return ''
    if (next === ' ') return '&nbsp;'
    if (next === '\\') return '<br>'
    if (next === '{' || next === '}' || next === '%' || next === '$' || next === '_' || next === '&' || next === '#') {
      return escapeMathHtml(next)
    }
    return escapeMathHtml(next)
  }

  let name = ''
  while (st.i < st.s.length && /[A-Za-z]/.test(st.s[st.i])) {
    name += st.s[st.i]
    st.i += 1
  }

  if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
    const num = readGroupHtml(st)
    const den = readGroupHtml(st)
    return '<span class="cm-frac"><span class="cm-num">' + num + '</span><span class="cm-den">' + den + '</span></span>'
  }
  if (name === 'sqrt') {
    const deg = readOptionalBracketHtml(st)
    const body = readGroupHtml(st)
    const degHtml = deg !== null ? '<sup class="cm-root-deg">' + deg + '</sup>' : ''
    return degHtml + '<span class="cm-sqrt"><span class="cm-sqrt-sign">\u221A</span><span class="cm-sqrt-body">' + body + '</span></span>'
  }
  if (name === 'text') {
    return '<span class="cm-text">' + escapeMathHtml(readRawGroup(st)) + '</span>'
  }
  if (name === 'mathrm' || name === 'operatorname') {
    return '<span class="cm-rm">' + escapeMathHtml(readRawGroup(st)) + '</span>'
  }
  if (name === 'mathbf' || name === 'boldsymbol') {
    return '<span class="cm-bf">' + readGroupHtml(st) + '</span>'
  }
  if (name === 'mathit') {
    return '<span class="cm-it">' + readGroupHtml(st) + '</span>'
  }
  if (name === 'mathbb') {
    const raw = readRawGroup(st)
    if (raw.length === 1 && BLACKBOARD_LETTERS[raw]) {
      return '<span class="cm-rm">' + BLACKBOARD_LETTERS[raw] + '</span>'
    }
    return '<span class="cm-rm">' + escapeMathHtml(raw) + '</span>'
  }
  if (name === 'mathcal') {
    return '<span class="cm-it">' + escapeMathHtml(readRawGroup(st)) + '</span>'
  }
  if (name === 'bar' || name === 'overline') {
    return '<span class="cm-bar">' + readGroupHtml(st) + '</span>'
  }
  if (ACCENT_MARKS[name]) {
    return '<span class="cm-accent"><span class="cm-accent-mark">' + ACCENT_MARKS[name] + '</span>' + readGroupHtml(st) + '</span>'
  }
  if (name === 'left' || name === 'right') {
    skipSpaces(st)
    if (st.i < st.s.length && st.s[st.i] === '.') {
      st.i += 1
      return ''
    }
    return parseAtom(st)
  }
  if (name === 'quad') return '&emsp;'
  if (name === 'qquad') return '&emsp;&emsp;'
  if (GREEK_AND_SYMBOLS[name]) return GREEK_AND_SYMBOLS[name]
  if (NAMED_FUNCTIONS.has(name)) return '<span class="cm-fn">' + name + '</span>'

  return escapeMathHtml('\\' + name)
}

function parseAtom(st: ParseState): string {
  skipSpaces(st)
  if (st.i >= st.s.length) return ''
  const ch = st.s[st.i]
  if (ch === '{') {
    st.i += 1
    return parseExpr(st, '}')
  }
  if (ch === '\\') {
    return parseCommand(st)
  }
  st.i += 1
  if (ch === '-') return '\u2212'
  return escapeMathHtml(ch)
}

function parseExpr(st: ParseState, stopChar: string | null): string {
  let out = ''
  while (st.i < st.s.length) {
    const ch = st.s[st.i]
    if (stopChar && ch === stopChar) {
      st.i += 1
      break
    }
    if (/\s/.test(ch)) {
      st.i += 1
      if (out.length > 0 && !out.endsWith(' ')) out += ' '
      continue
    }
    if (ch === '^' || ch === '_') {
      st.i += 1
      const tag = ch === '^' ? 'sup' : 'sub'
      out += '<' + tag + '>' + readGroupHtml(st) + '</' + tag + '>'
      continue
    }
    let atom = parseAtom(st)
    // Attach trailing scripts (^ / _) directly to the atom
    while (st.i < st.s.length) {
      const saved = st.i
      skipSpaces(st)
      const next = st.s[st.i]
      if (next === '^' || next === '_') {
        st.i += 1
        const tag = next === '^' ? 'sup' : 'sub'
        atom += '<' + tag + '>' + readGroupHtml(st) + '</' + tag + '>'
      } else {
        st.i = saved
        break
      }
    }
    out += atom
  }
  return out.trim()
}

/** Returns true if text contains at least one unescaped `$...$` or `$$...$$` math span. */
export function hasCellMath(text: string): boolean {
  if (!text || text.indexOf('$') === -1) return false
  const segs = splitMathSegments(text)
  for (let i = 0; i < segs.length; i++) {
    if (segs[i].kind !== 'text') return true
  }
  return false
}

/**
 * Renders text with `$...$` and `$$...$$` math spans into XSS-safe HTML.
 * All non-math text and leaf math tokens are strictly HTML-escaped.
 */
export function renderCellMathHtml(text: string): string {
  const s = String(text ?? '')
  if (!hasCellMath(s)) return escapeMathHtml(s)
  const segs = splitMathSegments(s)
  let html = ''
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i]
    if (seg.kind === 'text') {
      html += escapeMathHtml(seg.value)
    } else {
      const inner = parseExpr({ s: seg.value, i: 0 }, null)
      const cls = seg.kind === 'display' ? 'cm-math cm-display' : 'cm-math'
      html += '<span class="' + cls + '">' + inner + '</span>'
    }
  }
  return html
}

/**
 * Self-contained ES5 inline script defining `hasCellMath(text)` and `renderCellMathHtml(text)`
 * for injection into CSP-strict Webviews (zero external deps, shares symbol tables with TS module).
 */
export const CELL_MATH_INLINE_JS: string = [
  '  var CM_SYMBOLS = ' + JSON.stringify(GREEK_AND_SYMBOLS) + ';',
  '  var CM_FUNCS = (function (arr) { var m = {}; for (var i = 0; i < arr.length; i++) m[arr[i]] = 1; return m; })(' + JSON.stringify(Array.from(NAMED_FUNCTIONS)) + ');',
  '  var CM_BB = ' + JSON.stringify(BLACKBOARD_LETTERS) + ';',
  '  var CM_ACCENTS = ' + JSON.stringify(ACCENT_MARKS) + ';',
  '  function cmEscapeHtml(raw) {',
  '    return String(raw).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/\'/g, "&#39;");',
  '  }',
  '  function cmIsEscapedAt(text, idx) {',
  '    var slashes = 0, p = idx - 1;',
  '    while (p >= 0 && text.charAt(p) === "\\\\") { slashes++; p--; }',
  '    return (slashes % 2) === 1;',
  '  }',
  '  function cmSplitSegments(text) {',
  '    var s = String(text == null ? "" : text);',
  '    var out = [], i = 0, buf = "";',
  '    function flush() { if (buf.length) { out.push({ kind: "text", value: buf }); buf = ""; } }',
  '    while (i < s.length) {',
  '      if (s.charAt(i) === "\\\\" && i + 1 < s.length && s.charAt(i + 1) === "$") {',
  '        buf += "$"; i += 2; continue;',
  '      }',
  '      if (s.charAt(i) === "$" && !cmIsEscapedAt(s, i)) {',
  '        if (s.charAt(i + 1) === "$") {',
  '          var closeD = i + 2, foundD = -1;',
  '          while (closeD < s.length - 1) {',
  '            if (s.charAt(closeD) === "$" && s.charAt(closeD + 1) === "$" && !cmIsEscapedAt(s, closeD)) { foundD = closeD; break; }',
  '            closeD++;',
  '          }',
  '          if (foundD > i + 2 && s.slice(i + 2, foundD).trim().length > 0) {',
  '            flush(); out.push({ kind: "display", value: s.slice(i + 2, foundD) }); i = foundD + 2; continue;',
  '          }',
  '          buf += "$$"; i += 2; continue;',
  '        }',
  '        if (i + 1 < s.length && !/\\s/.test(s.charAt(i + 1))) {',
  '          var closeI = i + 1, foundI = -1;',
  '          while (closeI < s.length) {',
  '            if (s.charAt(closeI) === "$" && !cmIsEscapedAt(s, closeI)) {',
  '              if (closeI > i + 1 && !/\\s/.test(s.charAt(closeI - 1))) foundI = closeI;',
  '              break;',
  '            }',
  '            if (s.charAt(closeI) === "\\n" || s.charAt(closeI) === "\\r") break;',
  '            closeI++;',
  '          }',
  '          if (foundI > i + 1) {',
  '            flush(); out.push({ kind: "inline", value: s.slice(i + 1, foundI) }); i = foundI + 1; continue;',
  '          }',
  '        }',
  '      }',
  '      buf += s.charAt(i); i++;',
  '    }',
  '    flush(); return out;',
  '  }',
  '  function cmSkipSpaces(st) { while (st.i < st.s.length && /\\s/.test(st.s.charAt(st.i))) st.i++; }',
  '  function cmReadRawGroup(st) {',
  '    cmSkipSpaces(st);',
  '    if (st.i >= st.s.length) return "";',
  '    if (st.s.charAt(st.i) === "{") {',
  '      st.i++; var depth = 1, raw = "";',
  '      while (st.i < st.s.length && depth > 0) {',
  '        var ch = st.s.charAt(st.i++);',
  '        if (ch === "{") { depth++; raw += ch; }',
  '        else if (ch === "}") { depth--; if (depth > 0) raw += ch; }',
  '        else raw += ch;',
  '      }',
  '      return raw;',
  '    }',
  '    return st.s.charAt(st.i++);',
  '  }',
  '  function cmReadGroupHtml(st) {',
  '    cmSkipSpaces(st);',
  '    if (st.i >= st.s.length) return "";',
  '    if (st.s.charAt(st.i) === "{") { st.i++; return cmParseExpr(st, "}"); }',
  '    return cmParseAtom(st);',
  '  }',
  '  function cmReadOptBracket(st) {',
  '    cmSkipSpaces(st);',
  '    if (st.i < st.s.length && st.s.charAt(st.i) === "[") { st.i++; return cmParseExpr(st, "]"); }',
  '    return null;',
  '  }',
  '  function cmParseCmd(st) {',
  '    st.i++;',
  '    if (st.i >= st.s.length) return "\\\\";',
  '    var next = st.s.charAt(st.i);',
  '    if (!/[A-Za-z]/.test(next)) {',
  '      st.i++;',
  '      if (next === ",") return "&thinsp;";',
  '      if (next === ";" || next === ":") return "&ensp;";',
  '      if (next === "!") return "";',
  '      if (next === " ") return "&nbsp;";',
  '      if (next === "\\\\") return "<br>";',
  '      return cmEscapeHtml(next);',
  '    }',
  '    var name = "";',
  '    while (st.i < st.s.length && /[A-Za-z]/.test(st.s.charAt(st.i))) name += st.s.charAt(st.i++);',
  '    if (name === "frac" || name === "dfrac" || name === "tfrac") {',
  '      var num = cmReadGroupHtml(st), den = cmReadGroupHtml(st);',
  '      return "<span class=\\"cm-frac\\"><span class=\\"cm-num\\">" + num + "</span><span class=\\"cm-den\\">" + den + "</span></span>";',
  '    }',
  '    if (name === "sqrt") {',
  '      var deg = cmReadOptBracket(st), body = cmReadGroupHtml(st);',
  '      var degHtml = deg !== null ? "<sup class=\\"cm-root-deg\\">" + deg + "</sup>" : "";',
  '      return degHtml + "<span class=\\"cm-sqrt\\"><span class=\\"cm-sqrt-sign\\">\\u221A</span><span class=\\"cm-sqrt-body\\">" + body + "</span></span>";',
  '    }',
  '    if (name === "text") return "<span class=\\"cm-text\\">" + cmEscapeHtml(cmReadRawGroup(st)) + "</span>";',
  '    if (name === "mathrm" || name === "operatorname") return "<span class=\\"cm-rm\\">" + cmEscapeHtml(cmReadRawGroup(st)) + "</span>";',
  '    if (name === "mathbf" || name === "boldsymbol") return "<span class=\\"cm-bf\\">" + cmReadGroupHtml(st) + "</span>";',
  '    if (name === "mathit") return "<span class=\\"cm-it\\">" + cmReadGroupHtml(st) + "</span>";',
  '    if (name === "mathbb") {',
  '      var rawB = cmReadRawGroup(st);',
  '      if (rawB.length === 1 && CM_BB[rawB]) return "<span class=\\"cm-rm\\">" + CM_BB[rawB] + "</span>";',
  '      return "<span class=\\"cm-rm\\">" + cmEscapeHtml(rawB) + "</span>";',
  '    }',
  '    if (name === "mathcal") return "<span class=\\"cm-it\\">" + cmEscapeHtml(cmReadRawGroup(st)) + "</span>";',
  '    if (name === "bar" || name === "overline") return "<span class=\\"cm-bar\\">" + cmReadGroupHtml(st) + "</span>";',
  '    if (CM_ACCENTS[name]) return "<span class=\\"cm-accent\\"><span class=\\"cm-accent-mark\\">" + CM_ACCENTS[name] + "</span>" + cmReadGroupHtml(st) + "</span>";',
  '    if (name === "left" || name === "right") {',
  '      cmSkipSpaces(st);',
  '      if (st.i < st.s.length && st.s.charAt(st.i) === ".") { st.i++; return ""; }',
  '      return cmParseAtom(st);',
  '    }',
  '    if (name === "quad") return "&emsp;";',
  '    if (name === "qquad") return "&emsp;&emsp;";',
  '    if (CM_SYMBOLS[name]) return CM_SYMBOLS[name];',
  '    if (CM_FUNCS[name]) return "<span class=\\"cm-fn\\">" + name + "</span>";',
  '    return cmEscapeHtml("\\\\" + name);',
  '  }',
  '  function cmParseAtom(st) {',
  '    cmSkipSpaces(st);',
  '    if (st.i >= st.s.length) return "";',
  '    var ch = st.s.charAt(st.i);',
  '    if (ch === "{") { st.i++; return cmParseExpr(st, "}"); }',
  '    if (ch === "\\\\") return cmParseCmd(st);',
  '    st.i++;',
  '    if (ch === "-") return "\\u2212";',
  '    return cmEscapeHtml(ch);',
  '  }',
  '  function cmParseExpr(st, stopChar) {',
  '    var out = "";',
  '    while (st.i < st.s.length) {',
  '      var ch = st.s.charAt(st.i);',
  '      if (stopChar && ch === stopChar) { st.i++; break; }',
  '      if (/\\s/.test(ch)) {',
  '        st.i++;',
  '        if (out.length && out.charAt(out.length - 1) !== " ") out += " ";',
  '        continue;',
  '      }',
  '      if (ch === "^" || ch === "_") {',
  '        st.i++;',
  '        var tag0 = ch === "^" ? "sup" : "sub";',
  '        out += "<" + tag0 + ">" + cmReadGroupHtml(st) + "</" + tag0 + ">";',
  '        continue;',
  '      }',
  '      var atom = cmParseAtom(st);',
  '      while (st.i < st.s.length) {',
  '        var saved = st.i;',
  '        cmSkipSpaces(st);',
  '        var nxt = st.s.charAt(st.i);',
  '        if (nxt === "^" || nxt === "_") {',
  '          st.i++;',
  '          var tag1 = nxt === "^" ? "sup" : "sub";',
  '          atom += "<" + tag1 + ">" + cmReadGroupHtml(st) + "</" + tag1 + ">";',
  '        } else { st.i = saved; break; }',
  '      }',
  '      out += atom;',
  '    }',
  '    return out.trim();',
  '  }',
  '  function hasCellMath(text) {',
  '    if (!text || String(text).indexOf("$") === -1) return false;',
  '    var segs = cmSplitSegments(text);',
  '    for (var i = 0; i < segs.length; i++) if (segs[i].kind !== "text") return true;',
  '    return false;',
  '  }',
  '  function renderCellMathHtml(text) {',
  '    var s = String(text == null ? "" : text);',
  '    if (!hasCellMath(s)) return cmEscapeHtml(s);',
  '    var segs = cmSplitSegments(s), html = "";',
  '    for (var i = 0; i < segs.length; i++) {',
  '      if (segs[i].kind === "text") html += cmEscapeHtml(segs[i].value);',
  '      else {',
  '        var inner = cmParseExpr({ s: segs[i].value, i: 0 }, null);',
  '        var cls = segs[i].kind === "display" ? "cm-math cm-display" : "cm-math";',
  '        html += "<span class=\\"" + cls + "\\">" + inner + "</span>";',
  '      }',
  '    }',
  '    return html;',
  '  }',
].join('\n')

