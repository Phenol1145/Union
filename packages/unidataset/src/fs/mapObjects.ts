import * as fs from 'node:fs'
import * as path from 'node:path'

export type VaultDirent = Pick<fs.Dirent,'name'|'isDirectory'|'isFile'|'isSymbolicLink'>
export const mapObjectManifest = '.unimap/map-objects.json'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const suffix = /\.(um|olook|mmd|mermaid)$/i
const fold = (p: string) => p.normalize('NFC').toLowerCase()
const invalid = () => Object.assign(new Error('导图对象索引或源文件不一致，请检查迁移记录。'),{code:'MAP_INDEX_CONFLICT'})
export function flatMapId(key: string) {
  const match = /^UniMap\/([\da-f-]+)\.(?:um|olook|mmd|mermaid)$/i.exec(key)
  return match && uuid.test(match[1].toLowerCase()) ? match[1].toLowerCase() : undefined
}

/** Offline migration preserves old Vault locators. No user-controlled disk paths in redirects. */
export class MapObjectIndex {
  private readonly objects = new Map<string,{ disk:string; id:string }>()
  private readonly reverse = new Map<string,string>()
  private readonly dirs = new Map<string,Map<string,boolean>>()
  constructor(private readonly root: string) {
    const file = path.join(root,mapObjectManifest)
    const meta = fs.lstatSync(path.dirname(file),{throwIfNoEntry:false})
    if (!meta) return
    if (!meta.isDirectory()) throw invalid()
    const st = fs.lstatSync(file,{throwIfNoEntry:false})
    if (!st) return
    if (!st.isFile() || st.nlink !== 1 || st.size > 64 * 1024 * 1024) throw invalid()
    const doc = JSON.parse(fs.readFileSync(file,'utf8'))
    if (doc?.version !== 1 || !Array.isArray(doc.files)) throw invalid()
    const seen = new Set<string>()
    for (const row of doc.files) {
      const key = row?.locator, id = row?.resourceId
      if (typeof key !== 'string' || typeof id !== 'string' || !uuid.test(id) || !suffix.test(key) ||
          /[\\:\0-\x1f]|%(?:2e|2f|5c|00|25)/i.test(key) || seen.has(fold(key))) throw invalid()
      const disk = 'UniMap/' + id + path.posix.extname(key)
      if (this.reverse.has(fold(disk))) throw invalid()
      const parts = key.split('/')
      let dir = ''
      for (const [i,name] of parts.entries()) {
        if (!name || name.trim() !== name || name.startsWith('.') || name === 'node_modules') throw invalid()
        const items = this.dirs.get(dir) ?? new Map<string,boolean>()
        const folder = i < parts.length - 1
        if (items.has(name) && items.get(name) !== folder) throw invalid()
        items.set(name,folder)
        this.dirs.set(dir,items)
        dir = dir ? dir + '/' + name : name
      }
      seen.add(fold(key))
      this.objects.set(key,{disk,id})
      this.reverse.set(fold(disk),key)
    }
    if (doc.directories !== undefined && !Array.isArray(doc.directories)) throw invalid()
    for (const dir of doc.directories ?? []) {
      if (typeof dir !== 'string' || !dir.startsWith('UniMap/') || /[\\:\0-\x1f]/.test(dir)) throw invalid()
      let parent = ''
      for (const name of dir.split('/')) {
        if (!name || name.startsWith('.') || name === 'node_modules' || name.trim() !== name) throw invalid()
        const siblings = this.dirs.get(parent) ?? new Map<string,boolean>()
        if (siblings.get(name) === false) throw invalid()
        siblings.set(name,true)
        this.dirs.set(parent,siblings)
        parent = parent ? parent + '/' + name : name
      }
      if (!this.dirs.has(dir)) this.dirs.set(dir,new Map())
    }
    for (const disk of this.reverse.keys()) if (seen.has(disk)) throw invalid()
  }
  idFor(key: string) { return this.objects.get(key)?.id }
  locator(disk: string) { return this.reverse.get(fold(disk)) ?? disk }
  isDirectory(key: string) { return this.dirs.has(key) }
  guardMutation(key: string, allowUnboundObject = false) {
    if (fold(key) === mapObjectManifest || this.objects.has(key) || this.dirs.has(key) ||
        (!allowUnboundObject && flatMapId(key)) || this.reverse.has(fold(key)) ||
        (this.objects.size && ['unimap','.unimap'].includes(fold(key)))) {
      throw new Error('该路径由导图对象库管理，请在逻辑目录中操作。')
    }
  }
  diskKey(key: string): string {
    const record = this.objects.get(key)
    if (!record) {
      if (this.reverse.has(fold(key))) throw invalid()
      return key
    }
    if (!fs.lstatSync(path.join(this.root,'UniMap'),{throwIfNoEntry:false})?.isDirectory()) throw invalid()
    const file = fs.lstatSync(path.join(this.root,record.disk),{throwIfNoEntry:false})
    if (!file?.isFile() || file.nlink !== 1) throw invalid()
    let cursor = this.root
    for (const part of key.split('/')) {
      cursor = path.join(cursor,part)
      const existing = fs.lstatSync(cursor,{throwIfNoEntry:false})
      if (!existing) break
      if (!existing.isDirectory() || cursor === path.join(this.root,key)) throw invalid()
    }
    return record.disk
  }
  /** Enumerate virtual parents without symlinks, shadow copies or duplicate UUID files. */
  children(dir: string): VaultDirent[] {
    let cursor = this.root
    if (dir) for (const part of dir.split('/')) {
      if (!part || part === '.' || part === '..' || /[\\\0]/.test(part) || path.isAbsolute(part)) throw invalid()
      cursor = path.join(cursor,part)
      if (fs.lstatSync(cursor,{throwIfNoEntry:false})?.isSymbolicLink()) throw invalid()
    }
    const extra = this.dirs.get(dir)
    const abs = path.join(this.root,dir)
    const entries: VaultDirent[] = !extra || fs.existsSync(abs) ? fs.readdirSync(abs,{withFileTypes:true}) : []
    if (!this.dirs.size) return entries
    const visible = entries.filter(e=>!this.reverse.has(fold(dir ? dir+'/'+e.name : e.name)))
    if (!extra) return visible
    const names = new Map(visible.map(item=>[item.name,item]))
    for (const [name,folder] of extra) {
      const present = names.get(name)
      if (present) {
        if (!folder || !present.isDirectory()) throw invalid()
        continue
      }
      visible.push({name,isDirectory:()=>folder,isFile:()=>!folder,isSymbolicLink:()=>false})
    }
    return visible
  }
}
