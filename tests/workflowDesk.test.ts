import { describe, expect, it } from 'vitest'
import { navigation, pageKey, entries, keys } from '../src/workflow/desk'
import { readFileSync } from 'node:fs'

describe('portable workflow entry points', () => {
  it('keeps original extension IDs and separates routing from filesystem names', () => {
    expect(keys).toHaveLength(12)
    expect(keys.filter(k => entries[k].task)).toHaveLength(5)
    for (const key of keys) {
      const file = JSON.parse(readFileSync('vscode-' + entries[key].folder + '/package.json','utf8'))
      expect(file.publisher + '.' + file.name).toBe('union.' + key)
      expect(pageKey('#' + key)).toBe(key)
    }
    for (const invalid of ['#constructor','#../unidataset','#unidoc','','#unicards']) expect(pageKey(invalid)).toBe('unisearch')
  })
  const target = {}
  const press = (key:string, attrs = {}) => ({key, target,currentTarget:target, ...attrs}) as KeyboardEvent
  it('scopes remapped keys to the focused result container and active binding', () => {
    expect(navigation('arrows',press('ArrowDown'))).toBe('next')
    expect(navigation('arrows',press('ArrowUp'))).toBe('previous')
    expect(navigation('jk',press('k'))).toBe('previous')
    expect(navigation('jk',press('j'))).toBe('next')
    expect(navigation('jk',press('Enter'))).toBe('select')
    expect(navigation('jk',press('ArrowDown'))).toBeUndefined()
    expect(navigation('arrows',press('j'))).toBeUndefined()
    expect(navigation('off',press('Enter'))).toBeUndefined()
    for (const attrs of [{metaKey:true},{ctrlKey:true},{shiftKey:true},{altKey:true},{isComposing:true},
      {defaultPrevented:true},{repeat:true},{target:{}}]) expect(navigation('jk',press('j',attrs))).toBeUndefined()
  })
})
