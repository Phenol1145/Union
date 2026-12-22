import { createPinia, setActivePinia } from 'pinia'
import { expect, it } from 'vitest'
import { useMapStore } from '@/stores/mapStore'

it('undo captures the first operation and redo restores the latest tree, isolated by document', () => {
  setActivePinia(createPinia())
  const map = useMapStore()
  const root = map.document.root.id
  map.document.root.children = []
  map.loadDocument(map.document)
  expect(map.canUndo).toBe(false)
  const first = map.addChild(root, 'one')!
  expect(map.canUndo).toBe(true)
  map.addSibling(first.id, 'two')
  const text = () => map.document.root.children.map(child => child.text)
  map.undo()
  expect(text()).toEqual(['one'])
  map.undo()
  expect(text()).toEqual([])
  expect(map.canUndo).toBe(false)
  map.redo()
  map.redo()
  expect(text()).toEqual(['one', 'two'])
  expect(map.document.root.children[0]?.id).toBe(first.id)
  map.undo()
  map.addChild(root, 'branch')
  expect(map.canRedo).toBe(false)
  map.newDocument()
  expect(map.canUndo).toBe(false)
  expect(map.canRedo).toBe(false)
})

it('keeps undo snapshots separate for two independent map editors', () => {
  const left = useMapStore(createPinia())
  const right = useMapStore(createPinia())
  const before = left.document.id
  left.addChild(left.document.root.id, 'left')
  right.addChild(right.document.root.id, 'right')
  left.undo()
  expect(left.document.id).toBe(before)
  expect(right.document.root.children[right.document.root.children.length - 1]?.text).toBe('right')
})
