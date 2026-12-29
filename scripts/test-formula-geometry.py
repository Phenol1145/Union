"""Run from the repo root with Python Playwright + Chromium. No server or vault."""
import json
import subprocess

from playwright.sync_api import sync_playwright


def bundle():
    source = """
        import {calculateNodeSize as size} from './src/utils/nodeContentMetrics'
        import {getTableGeometry as table} from './src/utils/specialNodes'
        import {renderDisplayMath as render} from './src/utils/latex'
        import {measureFormula, onFormulaMetricsChange} from './src/utils/formulaMeasurement'
        window.api = {size, table, render, measureFormula, onFormulaMetricsChange}
    """
    result = subprocess.check_output(["node", "-e", """
        const esbuild = require('esbuild')
        const js = esbuild.buildSync({stdin:{contents:process.argv[1],resolveDir:process.cwd()},
          bundle:true,write:false}).outputFiles[0].text
        const css = esbuild.buildSync({entryPoints:['node_modules/katex/dist/katex.min.css'],
          loader:{'.woff2':'dataurl','.woff':'dataurl','.ttf':'dataurl'},bundle:true,write:false}).outputFiles[0].text
        process.stdout.write(JSON.stringify({css,js}))
    """, source])
    return json.loads(result)


def main():
    assets = bundle()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=['--use-mock-keychain', '--password-store=basic',
                                            '--disable-background-networking'])
        page = browser.new_page(offline=True)
        page.set_content('<style>body{font-size:14px}#reference{width:max-content}.math-node-katex .katex-display{margin:0}</style><div id="reference"></div>')
        page.add_style_tag(content=assets['css'])
        page.add_script_tag(content=assets['js'])
        vector = r"""\left(\begin{matrix}
a \\
b
\end{matrix}\right)
=
\left(\begin{matrix}
c \\
d \sin \alpha
\end{matrix}\right)"""
        formulas = [vector, vector.replace('\n', ' '), r'\frac{\sqrt{x^2+1}}{1+x}',
                    r'\begin{aligned}a&=b+c\\d&=\int_0^1 x\,dx\end{aligned}', 'x']
        for raw in formulas:
            result = page.evaluate("""async raw => {
                const {render, size, table} = window.api
                const ref = document.querySelector('#reference')
                ref.innerHTML = render(raw)
                ref.offsetHeight
                await document.fonts.ready
                const math = size({text:raw, data:{math:{display:true}}})
                const linked = table({data:{tableView:{datasetId:'t'},table:{
                  header:['A'], rows:[[raw]], cellTypes:[[{kind:'formula'}]]}}})
                const rich = size({text:'$$'+raw+'$$',data:{}})
                const reference = () => {
                    const {width,height}=ref.getBoundingClientRect()
                    return {width,height}
                }
                const natural = reference()
                ref.style.fontSize='13px'
                const small = reference()
                ref.style.fontSize='14px'
                return {math,natural,small,rich,cell:linked.cellRect(1,0)}
            }""", raw)
            print(result)
            for key, expected, pad_x, pad_y, min_w, min_h in (
                ('math', 'natural', 28, 20, 60, 36), ('rich', 'small', 24, 16, 60, 36),
                ('cell', 'small', 17, 9, 64, 30),
            ):
                for side, extra, floor in [('width', pad_x, min_w), ('height', pad_y, min_h)]:
                    want = max(floor, result[expected][side] + extra)
                    got = result[key][side]
                    assert want - .1 <= got <= want + 1.1, (raw, key, side, want, got)
        checks = page.evaluate(r"""async raw => {
            const {measureFormula, onFormulaMetricsChange, size} = window.api
            const math = text => size({text, data:{math:{display:true}}})
            const opts = {kind:'node', fontSize:14}
            await document.fonts.ready
            const before = measureFormula(raw, opts)
            const cacheHit = measureFormula(raw, opts) === before
            let count = 0
            const stop = onFormulaMetricsChange(() => count++)
            document.fonts.dispatchEvent(new Event('loadingdone'))
            const after = measureFormula(raw, opts)
            stop()
            document.fonts.dispatchEvent(new Event('loadingerror'))
            return {
                cacheHit,
                fontReset: before !== after && count === 1,
                fontSize: measureFormula(raw, {...opts,fontSize:22}).height > after.height,
                edit: math('x').width < math(raw).width,
                long: math('a+'.repeat(120)+'b').width === 620,
                tall: math('\\begin{matrix}' + 'a\\\\'.repeat(40) + 'b\\end{matrix}').height === 480,
                text: size({text:'one two '.repeat(40)+' $x$'}).width <= 300,
                mixed: measureFormula('one two '.repeat(40)+' $x$', {
                    kind:'cell', textWidth:260, fontSize:13,
                }).width <= 260,
                wide: size({text:'$$'+'a+'.repeat(25)+'b$$'}).width > 300,
                empty: measureFormula(' ', opts) === null,
            }
        }""", vector)
        print(checks)
        assert all(checks.values()), checks
        browser.close()


if __name__ == '__main__':
    main()
