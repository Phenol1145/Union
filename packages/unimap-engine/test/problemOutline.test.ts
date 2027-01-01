import test from 'node:test'
import assert from 'node:assert/strict'
import * as m from '../dist/index.js'

const site='luogu'
function source() {
  return m.createMindMapNode({id:'q',text:'原件',parentId:'root',data:{note:'不可丢失',
    query:{version:1,view:'graph',source:'algorithms',filter:{site}}}})
}
const rows = [
  ['luogu:355'],['luogu:3'],['luogu:3','codeforces:binary-search'],['luogu:5'],[],
].map((tags,i)=>({id:String(i),title:'P'+i,topics:tags.map(id=>({id})),listings:[{site,externalId:'P'+i}]}))

test('an outline puts each problem in exactly one expandable branch and keeps the old query intact',()=>{
  assert.equal(typeof m.problemOutline,'function')
  const query=source()
  const before=structuredClone(query)
  const branches=m.problemOutline(query,rows)
  assert.deepEqual(query,before)
  assert.deepEqual(branches.map(n=>n.text),['语法问题 · 1','基础算法问题 · 1','高阶算法问题 · 1','待分类 · 2','全部题目 · 5'])
  const root=m.createMindMapNode({id:'root',text:'洛谷',children:branches})
  const doc=m.createMindMapDocument({root})
  const text=m.serializeUmDsl(doc)
  assert.ok(!text.includes('P0'))
  const parsed=m.parseUmDsl(text,'lo.um').document as m.MindMapDocument
  const ids=new Set<string>()
  function check(n:m.MindMapNode){
    assert.ok(!ids.has(n.id))
    ids.add(n.id)
    for(const c of n.children) {assert.equal(c.parentId,n.id);check(c)}
  }
  check(parsed.root)
  const [syntax,basic,advanced,pending,all]=parsed.root.children
  assert.deepEqual(all.children[0],{...before,parentId:all.id})
  assert.equal(all.isExpanded,false)
  assert.equal(basic.isExpanded,true)
  assert.equal(basic.children[0].isExpanded,false)
  assert.equal(pending.children.length,2)
  for(const branch of [syntax,basic,advanced,pending]){
    for(const group of branch.children){
      assert.equal(group.children.length,1)
      const q=m.nodeQuery(group.children[0])
      assert.ok(q?.source==='algorithms')
      const {category,group:g}=q.filter
      assert.ok(category && g && q.filter.site===site)
      assert.ok(branch.text.startsWith(m.problemClassLabels[category]))
      assert.ok(group.text.startsWith(m.problemGroupLabels[g]))
    }
  }
})

test('rejects mismatched snapshots, partial filters and a missing source',()=>{
  const invalid=source()
  invalid.data!.query={version:1,source:'algorithms',view:'list',filter:{site,topicId:'x'}}
  assert.throws(()=>m.problemOutline(invalid,rows),/SITE_QUERY/)
  assert.throws(()=>m.problemOutline(source(),[]),/EMPTY/)
  assert.throws(()=>m.problemOutline(source(),[...rows,rows[0]]),/DUPLICATE/)
  assert.throws(()=>m.problemOutline(source(),[{...rows[0],listings:[{site:'leetcode',externalId:'1'}]}]),/SITE/)
})

test('a selected problem gets a real editable title and a folded reference to the live record',()=>{
  assert.equal(typeof m.problemBranch,'function')
  const item=m.problemBranch(rows[0],site)
  assert.match(item.text,/P0/)
  assert.equal(item.isExpanded,false)
  assert.equal(item.children[0].parentId,item.id)
  assert.deepEqual(m.nodeQuery(item.children[0]),{version:1,source:'algorithms',view:'list',filter:{site,problemId:'0'}})
})
