"""Offline exercise of the built VS Code canvas. The only substitute is the extension RPC boundary."""
from pathlib import Path
import sys
from playwright.sync_api import sync_playwright, expect

assets = Path(__file__).resolve().parents[1] / 'media' / 'webview'
base = 'https://union.test/'
routes = {base + p.relative_to(assets).as_posix(): p for p in assets.rglob('*') if p.is_file()}
routes[base] = assets / 'index.html'
host = """
window.wrap = text => ({app:'Unimap',version:'1.0.0',created:1,modified:2,document:{
    id:'example',name:text,type:'mindmap',layout:'mind',theme:'light',version:'1.0.0',createdAt:1,updatedAt:2,
    root:{id:'main',text,children:[{id:'n1',parentId:'main',text:'观察日期',children:[]}],isExpanded:true}
}})
window.reply = data => window.dispatchEvent(new MessageEvent('message',{data}))
window.command = (action,payload) => reply({__onelookCommand:true,action,payload})
window.logHost = {file:wrap('观察记录'),writes:[],replies:[],copies:[],hold:false,fail:false}
window.acquireVsCodeApi = () => ({ postMessage(m) {
    const h = window.logHost
    if(m.__onelookState) h.state=m.state
    if(m.__onelookDraft) h.draftCount=(h.draftCount||0)+1
    if(m.__onelookConverted) h.converted=m
    if(m.__onelookSidebarAction) h.side=m
    if(m.__onelookFlush) h.replies.push([m.requestId,m.ok])
    if(!m.__onelookRpc) return
    const respond = (result,error) => reply({__onelookRpc:true,id:m.id,result,error,ok:!error})
    switch(m.op){
        case 'config': return respond({ok:true,vol:'test'})
        case 'init': return respond({mode:'editor',inVault:true,file:'sample.um',document:structuredClone(h.file)})
        case 'list': return respond([])
        case 'unidit.listShelf': return respond({items:[]})
        case 'read': return respond(structuredClone(h.file))
        case 'writeCopy': h.copies.push(m.args.content); return respond('copy.um')
        case 'write':
            h.writes.push(structuredClone(m.args))
            if(h.fail) return respond(null,'模拟写入失败')
            const finish = () => {h.file=structuredClone(m.args.content);respond(true)}
            if(h.hold) h.finish=finish
            else finish()
            return
        default: return respond(null, 'offline')
    }
}})
"""


def exercise(page):
    def snapshot(name):
        if len(sys.argv) > 1:
            dest = Path(sys.argv[1])
            dest.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=dest / (name + '.png'))

    def edit(text, replacement):
        page.get_by_text(text, exact=True).first.dblclick(force=True)
        field = page.locator('.node-editor textarea')
        field.fill(replacement)
        field.press('Enter')
        expect(field).to_have_count(0)

    def flush(key, expected):
        page.evaluate("key => command('flush-save',{requestId:key})", key)
        page.wait_for_function("key => logHost.replies.some(pair => pair[0]===key)", arg=key, timeout=4000)
        assert page.evaluate('logHost.replies.at(-1)') == [key,expected]

    page.goto(base)
    expect(page.get_by_text('观察记录', exact=True).first).to_be_visible()
    flush('clean', True)
    assert page.evaluate('logHost.draftCount || 0') == 0
    assert page.evaluate('logHost.writes.length') == 0
    page.evaluate('logHost.fail=true')
    edit('观察日期', '首次修改')
    flush('failed', False)
    expect(page.get_by_role('button', name='重试保存')).to_be_visible()
    snapshot('save-error')
    page.evaluate('logHost.fail=false')
    page.get_by_role('button', name='重试保存').click()
    page.wait_for_function('logHost.state.dirty === false && logHost.writes.length >= 2')
    assert page.evaluate("logHost.file.document.root.children[0].text") == '首次修改'
    page.evaluate('logHost.hold=true')
    edit('首次修改', '修改一')
    page.evaluate("command('flush-save',{requestId:'slow'})")
    page.wait_for_function('!!logHost.finish')
    edit('修改一', '修改二')
    page.evaluate('logHost.hold=false; logHost.finish()')
    page.wait_for_function("logHost.replies.some(pair => pair[0]==='slow')")
    assert page.evaluate('logHost.replies.at(-1)') == ['slow',False]
    page.wait_for_function("logHost.file.document.root.children[0].text === '修改二'", timeout=5000)
    assert page.evaluate("logHost.writes.every(w => w.file==='sample.um')")
    edit('修改二', '保留本地草稿')
    page.evaluate("""command('convert-import',{name:'a.opml',requestId:'import',
        bytes:new TextEncoder().encode('<opml><head><title>独立导入</title></head><body><outline text="子节点"/></body></opml>')})""")
    page.wait_for_function("logHost.converted?.requestId === 'import'")
    assert page.evaluate("logHost.converted.document.root.text") == '独立导入'
    expect(page.get_by_text('保留本地草稿', exact=True).first).to_be_visible()
    page.evaluate("logHost.file=wrap('外部版本');command('external-reload',{file:'sample.um'})")
    expect(page.get_by_text('保留本地草稿', exact=True).first).to_be_visible()
    expect(page.get_by_role('button', name='另存副本并重载')).to_be_visible()
    flush('conflict', False)
    snapshot('conflict')
    page.get_by_role('button', name='另存副本并重载').click()
    expect(page.get_by_text('外部版本', exact=True).first).to_be_visible()
    assert page.evaluate("logHost.copies[0].document.root.children[0].text") == '保留本地草稿'
    flush('after', True)
    assert page.evaluate("logHost.file.document.root.text") == '外部版本'
    assert page.evaluate("logHost.writes.length") == 4
    edit('观察日期', '另一份草稿')
    page.evaluate("logHost.file=wrap('第二版');command('external-reload',{file:'sample.um'})")
    page.get_by_role('button', name='覆盖原文件', exact=True).click()
    page.get_by_role('button', name='取消', exact=True).click()
    assert page.evaluate("logHost.writes.length") == 4
    page.get_by_role('button', name='覆盖原文件', exact=True).click()
    page.get_by_role('button', name='确认', exact=True).click()
    page.wait_for_function("logHost.file.document.root.children[0].text === '另一份草稿'")
    expect(page.get_by_test_id('file-notice')).to_have_count(0)
    edit('另一份草稿', '快捷键保存')
    page.keyboard.press('Control+s')
    page.wait_for_function("logHost.file.document.root.children[0].text === '快捷键保存'", timeout=1500)
    page.evaluate("logHost.file=wrap('无冲突的外部更新');command('external-reload',{file:'sample.um'})")
    expect(page.get_by_text('无冲突的外部更新', exact=True).first).to_be_visible()
    edit('观察日期', '可以放弃的草稿')
    page.evaluate("logHost.file=wrap('第三版');command('external-reload',{file:'sample.um'})")
    page.get_by_role('button', name='放弃草稿并重载').click()
    page.get_by_role('button', name='确认', exact=True).click()
    expect(page.get_by_text('第三版', exact=True).first).to_be_visible()
    assert page.evaluate("logHost.writes.length") == 6
    edit('第三版', '移动时的新标题')
    page.evaluate("command('rename-file',{oldPath:'sample.um',newPath:'资料/sample.um',name:'sample.um'});command('external-reload',{file:'资料/sample.um'})")
    expect(page.get_by_text('移动时的新标题', exact=True).first).to_be_visible()
    expect(page.get_by_role('button', name='另存副本并重载')).to_be_visible()

    page.goto(base + 'sidebar.html')
    page.set_viewport_size({'width': 320, 'height': 790})
    page.wait_for_function("logHost.side?.action==='sidebar-ready'")
    page.evaluate("""window.setTarget = (path,id,dirty) => reply({
      __onelookSidebarState:true,view:'toolbar',hostMode:'map',targetId:id,active:path,
      state:{dirty,docName:'观察',canUndo:true,layout:'mind',theme:'light',zoom:1}
    }); setTarget('课题一/观察.um','1',true)""")
    expect(page.get_by_text('未保存',exact=True)).to_be_visible()
    page.evaluate("""window.oldDelete = Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='删除')
      setTarget('课题二/观察.um','2',false)
      oldDelete.click()""")
    expect(page.get_by_text('课题二/观察.um',exact=True)).to_be_visible()
    expect(page.get_by_text('未保存',exact=True)).to_have_count(0)
    assert page.evaluate("logHost.side.action") == 'sidebar-ready'
    page.get_by_role('button',name='管理类型…').click()
    assert page.evaluate("[logHost.side.action,logHost.side.targetId]") == ['edit-node-types','2']
    page.evaluate("reply({__onelookSidebarState:true,view:'toolbar',hostMode:'none'})")
    expect(page.get_by_text('当前没有选中的导图')).to_be_visible()


with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True, chromium_sandbox=True, args=['--use-mock-keychain'])
    try:
        page = browser.new_page(viewport={'width': 1120, 'height': 720})
        page.set_default_timeout(5500)
        page.route('**/*', lambda r: r.fulfill(path=routes[r.request.url]) if r.request.url in routes else r.abort())
        page.add_init_script(host)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        exercise(page)
        assert not errors, errors
        print('Verified save, retry, overlapping edits, auto-save, shortcut, conflicts, OPML, move and sidebar targeting on Chromium', browser.version)
    finally:
        browser.close()
