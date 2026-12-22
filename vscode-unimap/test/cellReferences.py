"""One disposable, synthetic VS Code instance, no native clipboard."""
from pathlib import Path
import json,sys,os,subprocess,tempfile,re
BASE=Path(__file__).resolve().parent
ROOT=BASE.parents[1]
sys.path.insert(0,str(ROOT/'vscode-unimap'/'test'))
from dailyHost import DailyHost, isolated_env, expect, sync_playwright

SOURCE='function checked() {\n\treturn "<mark>literal</mark>";\n}\n'
MATH=r'\begin{pmatrix}1&2\\3&4\end{pmatrix}'
TABLE={'id':'tab-probe','name':'Synthetic','columns':[{'id':'c1','name':'A'},{'id':'c2','name':'B'}],
       'rows':[{'id':'r1','cells':{'c1':SOURCE,'c2':MATH},'cellTypes':{'c1':{'kind':'code','language':'typescript'},'c2':{'kind':'formula'}}}],
       'createdAt':1,'updatedAt':1}
def inspect(h,f):
    code=f.locator('.tn-cell-view .tn-code')
    math=f.locator('.tn-cell-view .tn-formula')
    expect(code).to_have_count(1,timeout=3000)
    expect(code).to_be_visible()
    assert code.text_content()==SOURCE,repr(code.text_content())
    expect(code.locator('mark')).to_have_count(0)
    expect(f.locator('.tn-cell-view .tn-lang')).to_contain_text('typescript')
    expect(math).to_have_count(1)
    expect(math.locator('.katex .mtable')).to_be_visible()
    expect(math.locator('.katex-error')).to_have_count(0)
    print('PASS rendered TypeScript source and language, escaped HTML, live KaTeX matrix',flush=True)

def main():
    with tempfile.TemporaryDirectory(prefix='uni-cell-',dir=None) as temp, sync_playwright() as pw:
        home=Path(temp).resolve()
        (home/'source.json').write_text(json.dumps(TABLE))
        env=isolated_env(home)
        env['TMPDIR']=str(home)
        script=BASE/'cell-map-gateway.mjs'
        gateway=subprocess.Popen(['node',str(script)],cwd=home,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
        try:
            url=gateway.stdout.readline().strip()
            assert re.fullmatch('http://127[.]0[.]0[.]1:[0-9]+',url),url
            h=DailyHost(home,{'url':url})
            with h.launch(pw):
                h.command('A')
                f=h.canvas('Alpha')
                assert f.evaluate("typeof acquireVsCodeApi==='function'")
                for c in ['c1','c2']:
                    node=f.get_by_text('Alpha',exact=True).first
                    node.locator('..').locator(':scope > rect').first.click()
                    h.page.wait_for_timeout(220)
                    uri='unidataset://tables/tab-probe#cell=r1:'+c+'&element='+json.loads((home/'bindings.json').read_text())[c]
                    consumed=f.evaluate("""text => {
                        const dt=new DataTransfer()
                        dt.setData('text/plain',text)
                        return !document.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}))
                    }""",uri)
                    print('Dispatched',uri,'consumed',consumed,flush=True)
                    assert consumed
                    h.page.wait_for_timeout(380)
                try:
                    inspect(h,f)
                    def verify():
                        return subprocess.run(['node',str(script),'verify'],cwd=home,env=env,capture_output=True).returncode==0
                    h.wait(verify,8,'two saved cell references')
                    subprocess.run(['node',str(script),'verify'],cwd=home,env=env,check=True)
                    rpc=[json.loads(line) for line in (home/'rpc.jsonl').read_text().splitlines()]
                    assert any(x['name']=='dataset.list' and x['ok'] and x['category']=='tables' for x in rpc),rpc
                    print('PASS real gateway loaded synthetic TableDB',flush=True)
                    h.command('close')
                    h.command('A')
                    again=h.canvas('Alpha')
                    inspect(h,again)
                    print('PASS close and reopen',flush=True)
                except Exception:
                    print('Document excerpt:',h.doc('A').read_text()[:1400])
                    print('Canvas:',f.locator('body').inner_text(timeout=1000)[:500])
                    h.diagnostics()
                    raise
        finally:
            if (home/'rpc.jsonl').exists():
                print('RPC',sorted(set(x for x in (home/'rpc.jsonl').read_text().splitlines()))[:18],flush=True)
            gateway.stdin.close()
            gateway.wait(timeout=8)
if __name__ == '__main__':
    main()
