import { randomBytes } from 'node:crypto'

// All catalog strings enter the DOM as text in messages. Do not embed server data in this template.
export function algorithmDatasetHtml(graph: boolean, pageSize: number) {
    const nonce = randomBytes(18).toString('hex')
    return String.raw`<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<style nonce="${nonce}">
:root{--rule:var(--vscode-panel-border,#8885);--dim:var(--vscode-descriptionForeground);--accent:var(--vscode-textLink-foreground,#3573bb)}
*{box-sizing:border-box}
body{height:100vh;margin:0;padding:14px;display:flex;flex-direction:column;gap:12px;font:var(--vscode-font-size,13px) var(--vscode-font-family,sans-serif)}
form,nav,#relations:not([hidden]),.branch{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
input,select,button{font:inherit;border-radius:3px;padding:5px 9px;border:1px solid var(--rule)}
select,input{background:var(--vscode-input-background);color:var(--vscode-input-foreground)}
input{flex:1;min-width:min(200px,100%)}button{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground);cursor:pointer}
button:disabled{opacity:.54;cursor:default}
#apply{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
button:focus-visible,input:focus-visible,select:focus-visible{outline:1px solid var(--vscode-focusBorder)}
#status{flex:1;min-width:130px;overflow-wrap:anywhere;color:var(--dim)}
#relations{max-height:25vh;overflow:auto}
.relation-node{max-width:100%;overflow-wrap:anywhere;border:1px solid var(--rule);border-radius:5px;padding:4px 9px}
strong.relation-node{border-color:var(--accent)}
.branch>span{color:var(--dim)}
#catalog{min-height:0;overflow:auto;border:1px solid var(--rule)}
table{width:100%;border-collapse:separate;border-spacing:0;line-height:1.55}
td,th{padding:7px 10px;white-space:pre-line;vertical-align:top;text-align:left;border-bottom:1px solid var(--rule)}
td{max-width:28em;min-width:6em;overflow-wrap:anywhere}
td:first-child{min-width:14em}td:last-child{white-space:nowrap}
th{position:sticky;top:0;white-space:nowrap;background:var(--vscode-editor-background,#222);color:var(--dim)}
tr:hover{background:var(--vscode-list-hoverBackground)}
tr[aria-selected="true"]{background:var(--vscode-list-inactiveSelectionBackground);color:var(--vscode-list-inactiveSelectionForeground)}
a,.focus{color:var(--accent);overflow-wrap:anywhere}
.focus{background:transparent;border:0;padding:0;text-align:left}
.focus:hover,button.relation-node:hover{text-decoration:underline}
</style></head><body>
<form>
<strong>${graph ? 'GraphDB · 题目关系' : 'TensorDB · 题目索引'} · 只读</strong>
<select id="site" aria-label="站点"><option value="">全部站点</option><option value="codeforces">Codeforces</option><option value="leetcode">LeetCode</option><option value="luogu">洛谷</option></select>
<input id="search" type="search" maxlength="200" aria-label="搜索题库" placeholder="${graph ? '题号、题名、主题、分类、分组…' : '题号、题名、索引值…'}">
<button id="apply">查询</button><button id="reset" type="button">清除</button>
</form>
<nav><span id="status" role="status"></span><button id="refresh">刷新</button><button id="prev">上一页</button><button id="next">下一页</button></nav>
<section id="relations" hidden aria-label="所选题目的关系"></section>
<div id="catalog"><table><thead></thead><tbody></tbody></table></div>
<script nonce="${nonce}">
const vscode=acquireVsCodeApi(), graph=${graph}, size=${pageSize}
const get=id=>document.getElementById(id)
const search=get('search'), site=get('site'), prev=get('prev'), next=get('next'), statusText=get('status')
const relations=get('relations'), body=document.querySelector('tbody'), head=document.querySelector('thead')
const saved=vscode.getState()||{}
search.value=saved.search||''
site.value=saved.site||''
let query={}, selected
function load(offset,refresh=false) {
    prev.disabled=next.disabled=true
    statusText.textContent='正在读取题库…'
    query={search:search.value.trim(),site:site.value,offset}
    vscode.postMessage({type:'page',offset,search:query.search,site:query.site||undefined,refresh})
}
function turn(delta) {
    search.value=query.search
    site.value=query.site
    load(query.offset+delta)
}
document.querySelector('form').onsubmit=event=>{event.preventDefault();load(0)}
site.onchange=()=>load(0)
get('reset').onclick=()=>{site.value=search.value='';load(0)}
get('refresh').onclick=()=>load(0,true)
prev.onclick=()=>turn(-size)
next.onclick=()=>turn(size)
function add(parent,tag,text,css) {
    const item=document.createElement(tag)
    if(text!==undefined) item.textContent=text
    if(css) item.className=css
    parent.append(item)
    return item
}
function link(parent,value) {
    try {
        const url=new URL(value)
        if(url.protocol!=='https:' || url.username || url.password || url.port ||
            !/^(www\.)?(codeforces\.com|leetcode\.com|leetcode\.cn|luogu\.com\.cn)$/.test(url.hostname)) return
        if(parent.childElementCount) add(parent,'br')
        const a=add(parent,'a','原题 ↗')
        a.href=a.title=url.href
        a.target='_blank'
        a.rel='noreferrer noopener'
    } catch {}
}
function focus(row,id,nodes,edges) {
    if(selected) selected.removeAttribute('aria-selected')
    selected=row
    row.setAttribute('aria-selected','true')
    relations.replaceChildren()
    const problem=nodes.get(id)
    if(!problem) return
    relations.hidden=false
    add(relations,'strong',problem.label,'relation-node')
    const groups=new Map()
    for(const edge of edges) {
        const node=nodes.get(edge.to)
        if(edge.from!==id || !node) continue
        let group=groups.get(edge.label)
        if(!group){
            group=add(relations,'div',undefined,'branch')
            add(group,'span','→ '+edge.label)
            groups.set(edge.label,group)
        }
        if(node.kind==='topic'){
            const button=add(group,'button',node.label,'relation-node')
            button.title='查找同主题题目'
            button.onclick=()=>{search.value=node.label.slice(0,200);load(0)}
        } else add(group,'span',node.label,'relation-node')
    }
}
function display({columns,rows,total,offset,revision,nodes,edges}) {
    const graphNodes=new Map(nodes.map(n=>[n.id,n]))
    const header=add(head,'tr')
    for(const label of columns) add(header,'th',label)
    for(const values of rows) {
        const tr=add(body,'tr')
        const choose=()=>focus(tr,values[values.length-2],graphNodes,edges)
        if(graph) tr.onclick=event=>{if(!event.target.closest('a')) choose()}
        values.forEach((value,index)=>{
            const td=add(tr,'td')
            if(index===values.length-1) {
                for(const url of value.split('\n')) link(td,url)
            } else if(graph && index===0) {
                add(td,'button',value,'focus').title='查看题目关系'
            } else td.textContent=value||'—'
        })
        if(graph && !selected) choose()
    }
    get('catalog').scrollTop=0
    const count=rows.length?(offset+1)+'–'+(offset+rows.length)+' / '+total:'无匹配结果'
    statusText.textContent=site.selectedOptions[0].text+(query.search?' · “'+query.search+'”':'')+' · '+count+' · v'+revision
    prev.disabled=!offset
    next.disabled=offset+size>=total
    vscode.setState(query)
}
window.addEventListener('message',({data})=>{
    if(!data || !['page','error'].includes(data.type)) return
    head.replaceChildren()
    body.replaceChildren()
    relations.replaceChildren()
    selected=undefined
    relations.hidden=true
    if(data.type==='page') display(data.page)
    else statusText.textContent='题库已更新或连接中断，请刷新。若已切换资料库，请从侧栏重新打开。'
})
load(saved.offset||0)
</script></body></html>`
}
