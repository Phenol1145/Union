import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { authorizeView } from '@uni/view-sdk'
import { createGateway } from '@uni/unigateway'
import manifest from '../examples/manifest.json' with { type: 'json' }

function build(t, kind) {
  const root = mkdtempSync(join(tmpdir(), 'union-entry-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  cpSync(new URL('../examples/', import.meta.url), root, { recursive: true })
  execFileSync(process.execPath, ['build.mjs', kind], { cwd: root })
  mkdirSync(join(root, 'node_modules/@uni'), { recursive: true })
  symlinkSync(new URL('../', import.meta.url), join(root, 'node_modules/@uni/operation-entries'), 'dir')
  return join(root, 'dist', kind)
}

for (const entry of ['vscode', 'workflow', 'mcp']) {
  test('independently build and replace ' + entry + ' against an already running host', async t => {
    const directory = build(t, entry)
    const module = await import(pathToFileURL(join(directory, 'index.mjs')))
    const gateway = createGateway({ approved: [manifest] })
    t.after(() => gateway.close())
    gateway.register(manifest, () => 'ready')
    const userId = 'ada'
    gateway.grant({ id: 'g', userId, operationId: 'notes.read.v1', permissions: ['read'] })
    const session = gateway.open({ userId, entry })
    const live = new Set()
    const commands = { registerCommand(name) {
      assert(!live.has(name))
      live.add(name)
      return { dispose: () => live.delete(name) }
    } }
    for (let i = 0; i < 2; i++) {
      const adapter = module.mount({ session, commands, allow: ['notes.read.v1'] })
      assert.equal(await adapter.invoke('notes.read.v1', { key: 'note' }), 'ready')
      assert.equal(adapter.operations.length, 1)
      adapter.dispose()
      assert.equal(live.size, 0)
    }
  })
}

test('separate view publication produces a verifiable SDK selection bundle with no business API', async t => {
  const directory = build(t, 'view')
  const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json')))
  const source = readFileSync(join(directory, 'view.js'), 'utf8')
  const result = await authorizeView(manifest, source, {
    id: 'example.operations', version: '1.0.0', allow: ['selection.emit'], sha256: manifest.sha256,
  })
  assert.deepEqual(result.capabilities, ['selection.emit'])
})

test('the same sample declaration infers command, workflow and MCP request and result types', t => {
  for (const kind of ['vscode', 'workflow', 'mcp']) {
    const directory = build(t, kind)
    const sample = join(directory, 'sample.mts')
    writeFileSync(sample, `
      import { mount } from './index.mjs'
      declare const entry: ReturnType<typeof mount>
      const read: string = await entry.invoke('notes.read.v1', {key: 'p'})
      const written: boolean = await entry.invoke('notes.write.v1', {key: 'p', text: read})
      const job: {taskId: string} = await entry.invoke('notes.submit.v1', {key:'p', operationId: 'op'})
      // @ts-expect-error Missing text on write.
      await entry.invoke('notes.write.v1', {key:'p'})
      // @ts-expect-error Unregistered operation.
      await entry.invoke('admin.install', {})
    `)
    const result = spawnSync(process.execPath, [fileURLToPath(import.meta.resolve('typescript/bin/tsc')),
      '--module', 'NodeNext', '--strict', '--noEmit', '--skipLibCheck', sample], {encoding:'utf8'})
    assert.equal(result.status, 0, result.stdout + result.stderr)
  }
})
