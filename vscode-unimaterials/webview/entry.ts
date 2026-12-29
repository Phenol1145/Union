import hljs from 'highlight.js/lib/common'

export { renderDisplayMath, renderMathSpan } from '../../src/utils/latex'
export { hasCellMath, renderCellMathHtml, renderCellFormula } from '../../src/utils/tableCell'
export { measureFormula, onFormulaMetricsChange } from '../../src/utils/formulaMeasurement'

/** Only parse the requested language. Unknown languages keep their literal source. */
export function renderCode(raw: string, language = ''): string {
    const name = language.trim().toLowerCase()
    return hljs.highlight(raw, {
        language: hljs.getLanguage(name) ? name : 'plaintext',
        ignoreIllegals: true,
    }).value
}
