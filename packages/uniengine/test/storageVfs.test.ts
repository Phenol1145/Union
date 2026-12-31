import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DbKernel } from '../dist/kernels/db/index.js'
import { StorageVfsStore, type VfsSnapshot } from '../src/storage/vfs.ts'

const file = (resourceId: string, relPath: string) => ({ resourceId, relPath, physicalId: 'workspace://' + relPath })
const files = [file('a', 'A/root.um'), file('b', 'B/root.um'), file('c', 'A/Nested/notes.mmd')]
const entry = (snapshot: VfsSnapshot, path: string) => {
  const hit = snapshot.entries.find(e => e.path === path)
  assert.ok(hit, 'missing ' + path)
  return hit
}

test('legacy per-view directories survive reopening and remain archived when a filter is deleted', t => {
  const dir = mkdtempSync(join(tmpdir(), 'storage-vfs-'))
  const path = join(dir, 'fixture.db')
  let db = new DbKernel({path})
  t.after(() => { db.close(); rmSync(dir, {recursive:true, force:true}) })
  const store = new StorageVfsStore(db)
  const before = store.sync('study', files)
  const other = store.sync('work', files)
  assert.deepEqual(store.sync('study', [...files].reverse()), before)
  const src = entry(before, 'A/root.um')
  const made = store.change('study', before.revision, {type:'mkdir', name:'课程', parentId:null})
  const moved = store.change('study', made.revision, {type:'move', id:src.id, parentId:entry(made,'课程').id})
  const renamed = store.change('study', moved.revision, {type:'rename', id:src.id, name:'导论.um'})
  const result = entry(renamed, '课程/导论.um')
  assert.equal(result.id, src.id)
  assert.equal(result.resourceId, 'a')
  assert.equal(result.relPath, 'A/root.um')
  assert.equal(result.physicalId, 'workspace://A/root.um')
  assert.deepEqual(store.sync('work',files),other)
  db.close()
  db = new DbKernel({path})
  const reopened = new StorageVfsStore(db)
  assert.deepEqual(reopened.sync('study',files),renamed)
  const next = reopened.sync('study',[file('a','Q/moved.um'), ...files.slice(1)])
  assert.equal(entry(next,'课程/导论.um').relPath,'Q/moved.um')
  assert.ok(next.revision > renamed.revision)
  reopened.removeView('study')
  assert.deepEqual(reopened.sync('work',files),other)
  assert.equal(entry(reopened.sync('study',files),'课程/导论.um').id,src.id)
})

test('the shared map directory preserves empty folders and survives removal of filters',t=>{
  const db = new DbKernel()
  t.after(()=>db.close())
  const store = new StorageVfsStore(db)
  const master = 'all-files'
  const initial=store.sync(master,files)
  const folder=entry(initial,'A')
  const child=entry(initial,'A/Nested')
  const unrelated=entry(initial,'B')
  const allowed = new Set(['a','b'])
  const move = {type:'move' as const,id:folder.id,parentId:unrelated.id}
  assert.throws(()=>store.change(master,initial.revision,move,allowed),{code:'CONFLICT'})
  assert.throws(()=>store.change(master,initial.revision,{type:'unlink',id:entry(initial,'A/Nested/notes.mmd').id},allowed),{code:'NOT_FOUND'})
  const changed=store.change(master,initial.revision,move,new Set(['a','b','c']))
  assert.equal(entry(changed,'B/A/Nested').id,child.id)
  store.removeView('filtered')
  store.removeView(master)
  const emptied=store.sync(master,[])
  assert.equal(emptied.directory,master)
  assert.equal(entry(emptied,'B/A/Nested').id,child.id)
  assert.ok(emptied.entries.every(e=>e.kind==='folder'))
})

test('subtree changes are inherited by new descendants and duplicate source basenames stay distinct',t => {
  const db = new DbKernel()
  t.after(() => db.close())
  const store = new StorageVfsStore(db)
  const input = store.sync('v',files)
  const a = entry(input,'A')
  const result = store.change('v',input.revision,{type:'move', id:a.id, parentId:entry(input,'B').id})
  entry(result,'B/A/Nested/notes.mmd')
  const renamed = store.change('v',result.revision,{type:'rename', id:a.id, name:'课程'})
  const next = store.sync('v',[...files,file('d','A/new.um'),file('e','A/New.um')])
  assert.ok(next.revision > renamed.revision)
  entry(next,'B/课程/Nested/notes.mmd')
  const added = next.entries.filter(e => e.resourceId === 'd' || e.resourceId === 'e')
  assert.equal(added.length,2)
  assert.equal(new Set(added.map(e => e.name.toLowerCase())).size,2)
  assert.ok(added.every(e => e.parentId === a.id && e.name.endsWith('.um')))
})

test('mutations reject stale revisions, foreign IDs, cycles, collisions, invalid paths and extensions atomically',t => {
  const db = new DbKernel()
  t.after(() => db.close())
  const store = new StorageVfsStore(db)
  const input = store.sync('v',files)
  const foreign = store.sync('another',files)
  const id = entry(input,'A/root.um').id
  const a = entry(input,'A').id
  const b = entry(input,'B').id
  const change = (action: Parameters<StorageVfsStore['change']>[2]) => store.change('v',input.revision,action)
  assert.throws(() => change({type:'move',id,parentId:b}), {code:'CONFLICT'})
  assert.throws(() => change({type:'move',id,parentId:entry(foreign,'A').id}), {code:'NOT_FOUND'})
  assert.throws(() => change({type:'move',id:a,parentId:entry(input,'A/Nested').id}))
  assert.throws(() => change({type:'move',id:a,parentId:a}))
  assert.throws(() => change({type:'mkdir',parentId:id,name:'x'}))
  assert.throws(() => change({type:'unlink',id:a}), {code:'CONFLICT'})
  assert.throws(() => change({type:'rename',id,name:'x.mmd'}))
  assert.throws(() => change({type:'rename',id:a,name:'b'}), {code:'CONFLICT'})
  for (const name of ['', ' ', '.', '..','bad/dir','..\\bad','a\0b','bad:dir','%2e%2e']) {
    assert.throws(() => change({type:'mkdir',parentId:null,name}), {code:'INVALID_PARAMS'})
  }
  assert.deepEqual(store.sync('v',files),input)
  const made = change({type:'mkdir',parentId:null,name:'Café'})
  assert.throws(() => change({type:'mkdir',parentId:null,name:'D'}), {code:'CONFLICT'})
  assert.throws(() => store.change('v',made.revision,{type:'mkdir',parentId:null,name:'Cafe\u0301'}), {code:'CONFLICT'})
  const removed = store.change('v',made.revision,{type:'unlink',id:entry(made,'Café').id})
  assert.equal(removed.entries.some(e => e.name === 'Café'),false)
})

test('filtered entries cannot be read, restored or mutated, and replacement files never inherit old links',t => {
  const db = new DbKernel()
  t.after(() => db.close())
  const store = new StorageVfsStore(db)
  const original = store.sync('v',files)
  const id = entry(original,'A/root.um').id
  const old = store.change('v',original.revision,{type:'rename',id,name:'favorite.um'})
  const replacement = file('new','A/root.um')
  const next = store.sync('v',[replacement])
  assert.ok(next.revision > old.revision)
  assert.notEqual(entry(next,'A/root.um').id,id)
  assert.equal(next.entries.some(e => e.resourceId === 'a' || e.name === 'favorite.um'),false)
  assert.throws(() => store.change('v',next.revision,{type:'rename',id,name:'x.um'}),{code:'NOT_FOUND'})
  assert.throws(() => store.change('v',next.revision,{type:'restore',resourceId:'a'}),{code:'NOT_FOUND'})
  const restored = store.sync('v',files)
  assert.equal(entry(restored,'A/favorite.um').id,id)
  const unlinked = store.change('v',restored.revision,{type:'unlink',id})
  assert.deepEqual(new StorageVfsStore(db).sync('v',files),unlinked)
  assert.equal(unlinked.entries.some(e => e.id === id),false)
  assert.deepEqual(unlinked.hidden,[{resourceId:'a',relPath:'A/root.um'}])
  const filtered = store.sync('v',[])
  assert.deepEqual(filtered.hidden,[])
  assert.deepEqual(filtered.entries,[])
  assert.throws(() => store.change('v',filtered.revision,{type:'restore',resourceId:'a'}),{code:'NOT_FOUND'})
  const again = store.sync('v',files)
  assert.deepEqual(again.hidden,unlinked.hidden)
  const back = store.change('v',again.revision,{type:'restore',resourceId:'a'})
  assert.equal(entry(back,'favorite.um').id,id)
  assert.equal(entry(back,'favorite.um').relPath,'A/root.um')
})

test('a move can be reversed into its now-empty source folder while the resource stays in scope', t => {
  const db = new DbKernel()
  t.after(() => db.close())
  const store = new StorageVfsStore(db)
  const start = store.sync('v', [files[0]])
  const parentId = entry(start, 'A').id
  const id = entry(start, 'A/root.um').id
  const moved = store.change('v', start.revision, {type:'move', id, parentId:null})
  assert.equal(entry(moved, 'A').id, parentId)
  const reopened = new StorageVfsStore(db).sync('v', [files[0]])
  assert.deepEqual(reopened,moved)
  const reversed = store.change('v', reopened.revision, {type:'move', id, parentId})
  assert.equal(entry(reversed, 'A/root.um').id, id)
  assert.deepEqual(store.sync('v',[]).entries,[])
})

test('automatic placements resolve file/folder conflicts without stealing existing or dormant bindings', t => {
  const db = new DbKernel()
  t.after(() => db.close())
  const store = new StorageVfsStore(db)
  const initial = store.sync('v', [file('existing', 'file.um')])
  const added = store.change('v', initial.revision, {type:'mkdir',name:'folder.um',parentId:null})
  const next = store.sync('v', [file('other','file.um'), file('third','folder.um')])
  assert.equal(entry(next, 'folder.um').id,entry(added, 'folder.um').id)
  assert.equal(entry(next, 'folder (2).um').resourceId,'third')
  assert.equal(entry(next, 'file (2).um').resourceId,'other')
  assert.equal(next.entries.some(e => e.resourceId === 'existing'),false)
  const restored = store.sync('v', [file('existing','file.um')])
  assert.equal(entry(restored, 'file.um').id, entry(initial, 'file.um').id)
})

test('separate connections compare revisions inside the SQLite write transaction', t => {
  const dir = mkdtempSync(join(tmpdir(), 'storage-vfs-'))
  const path = join(dir, 'views.db')
  const db = new DbKernel({path})
  const second = new DbKernel({path})
  t.after(() => { db.close(); second.close(); rmSync(dir, {recursive:true, force:true}) })
  const store = new StorageVfsStore(db)
  const other = new StorageVfsStore(second)
  const first = store.sync('v',files)
  assert.deepEqual(other.sync('v',files),first)
  const winner = store.change('v',first.revision,{type:'mkdir',name:'first',parentId:null})
  assert.throws(() => other.change('v',first.revision,{type:'mkdir',name:'second',parentId:null}),{code:'CONFLICT'})
  assert.throws(() => other.sync('v',[file('bad','../bad.um')]), {code:'INVALID_PARAMS'})
  assert.deepEqual(other.sync('v',files), winner)
})
