import catalog from '../../examples/workflow-views/catalog.json'
import { normalizeKeyToken, parseUnikeysConfig } from '../services/unikeys/schema'

export type Key = keyof typeof catalog
export type Kind = 'design' | 'chem' | 'lab' | 'time' | 'manager'
export type Entry = {name:string;title:string;group:string;folder:string;task?:Kind;edit?:boolean}
export const entries = catalog as Record<Key,Entry>
export const keys = Object.keys(entries) as Key[]
export function pageKey(hash: string): Key {
  const key = hash.slice(1) as Key
  return keys.includes(key) ? key : 'unisearch'
}

const errors: Record<string,string> = {
  INVALID_INPUT:'请检查输入和选区范围。', NOT_FOUND:'没有找到该项，请重新检索。',
  STALE_SOURCE:'原件或版本已改变，请重新选择。', INVALID_SELECTION:'选择已失效，请重新检索并选择。',
  NOT_READY:'任务尚未完成。', OPERATION_CONFLICT:'该操作号已用于另一份输入。',
  UNAVAILABLE:'暂时无法核实结果，请重查记录后再操作。',
}
export async function call<T>(action: string, input: object = {}): Promise<T> {
  const response = await fetch('/api/' + action, { method:'POST', redirect:'error',
    headers:{'Content-Type':'application/json','X-Union-Workbench':'1'}, body:JSON.stringify(input) })
  const data = await response.json()
  if (!response.ok) throw Object.assign(Error(errors[data.error] || errors.UNAVAILABLE),{code:data.error})
  return data
}

export async function verifyFile(raw: string, digest: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))
  const actual = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,'0')).join('')
  if (digest !== actual) throw Error('制品摘要不匹配，已停止下载。')
}
export async function saveFile(raw: string, digest: string, name: string, mime: string) {
  await verifyFile(raw,digest)
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([raw],{type:mime}))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
}

export const modes = [
  {id:'arrows', label:'方向键 ↑ ↓', previous:'up', next:'down'},
  {id:'jk', label:'字母键 K J', previous:'k', next:'j'},
  {id:'off', label:'停用绑定', previous:'', next:''},
]

export function navigation(mode:string, event:KeyboardEvent) {
  if (event.isComposing || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.repeat ||
    event.target !== event.currentTarget || !['ArrowDown','ArrowUp','j','k','Enter'].includes(event.key)) return
  const profile = modes.find(m => m.id === mode)
  if (!profile?.next) return
  const {config} = parseUnikeysConfig({version:1,keymaps:{
    previous:[profile.previous], next:[profile.next], select:['Enter'],
  }})
  return Object.keys(config.keymaps ?? {}).find(key => config.keymaps![key][0] === normalizeKeyToken(event.key))
}
