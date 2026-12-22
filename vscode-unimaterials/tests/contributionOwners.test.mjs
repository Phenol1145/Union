import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const manifests = readdirSync(root)
  .filter(name => name.startsWith('vscode-uni'))
  .map(name => JSON.parse(readFileSync(path.join(root, name, 'package.json'), 'utf8')))
  .filter(meta => meta.main)

test('all 18 extensions have distinct contributions, including editors and settings', () => {
  assert.equal(manifests.length, 18)
  const owners = new Map()
  const conflicts = []
  for (const { name, contributes: c = {} } of manifests) {
    const check = (kind, id) => {
      const key = kind + '/' + id
      if (owners.has(key)) conflicts.push([key, owners.get(key), name])
      owners.set(key, name)
    }
    for (const { command } of c.commands || []) check('command', command)
    for (const { viewType } of c.customEditors || []) check('editor', viewType)
    for (const { id } of Object.values(c.views || {}).flat()) check('view', id)
    for (const { id } of Object.values(c.viewsContainers || {}).flat()) check('container', id)
    for (const { id } of c.languages || []) check('language', id)
    for (const { properties } of [c.configuration || []].flat()) {
      for (const key of Object.keys(properties || {})) check('setting', key)
    }
  }
  assert.deepEqual(conflicts, [])
})

test('UniStorage menus and shortcuts always target a command contributed by UniStorage', () => {
  const { contributes: c } = manifests.find(meta => meta.name === 'unistorage')
  const commands = new Set(c.commands.map(item => item.command))
  for (const entry of [...Object.values(c.menus).flat(), ...c.keybindings]) {
    if (entry.command.startsWith('workbench.')) continue
    assert.ok(commands.has(entry.command), entry.command)
    assert.doesNotMatch(entry.when || '', /unidataset\.(?:activeKind|dataset-editor)/)
  }
})
