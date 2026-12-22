import { renderDisplayMath, renderMathSpan } from './latex'

/** TableDB stores source text. Only complete math spans in a text cell are interpreted. */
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

export function hasCellMath(text: string): boolean {
  return !!text && text.includes('$') && splitMathSegments(text).some(s => s.kind !== 'text')
}

/** Never pass the surrounding plain text through KaTeX or interpret it as HTML. */
export function renderCellMathHtml(text: string): string {
  return splitMathSegments(text).map(({ kind, value }) => {
    if (kind === 'text') return escapeMathHtml(value)
    const delimiter = kind === 'display' ? '$$' : '$'
    return renderMathSpan(delimiter + value + delimiter)
  }).join('')
}

/** A formula cell is one display expression. A pasted inline delimiter is optional. */
export function renderCellFormula(raw: string): string {
  const text = raw.trim()
  const inline = /^\$(?!\$)([\s\S]+)\$$/.exec(text)
  return renderDisplayMath(inline ? inline[1] : text)
}
