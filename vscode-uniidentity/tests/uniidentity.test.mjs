import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
const require = createRequire(import.meta.url)

const tempBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uniidentity-test-build-'))

await build({
  entryPoints: [
    path.join(root, 'src', 'identityStore.ts'),
    path.join(root, 'src', 'studioHtml.ts'),
  ],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outdir: tempBuildDir,
  logLevel: 'silent',
})

const store = require(path.join(tempBuildDir, 'identityStore.js'))
const { buildIdentityStudioHtml } = require(path.join(tempBuildDir, 'studioHtml.js'))

const EMOJI_RE = /\p{Extended_Pictographic}/u

test.after(() => {
  fs.rmSync(tempBuildDir, { recursive: true, force: true })
})

test('identityStore CRUD: create, list, read, update, and add custom fragment', () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uniidentity-store-'))
  try {
    const identitiesRoot = path.join(workDir, 'Identities')
    const created = store.createIdentity(identitiesRoot, {
      name: 'Research Partner',
      description: 'Focused on reproducible systems research',
      tags: ['research', 'systems'],
    })

    assert.equal(created.id, 'research-partner')
    assert.equal(created.meta.name, 'Research Partner')
    assert.deepEqual(created.meta.order, ['SYSTEM.md', 'SOUL.md', 'WORLD.md'])
    assert.equal(created.files.length, 3)

    const listed = store.listIdentities([{ absPath: identitiesRoot, label: 'Vault' }])
    assert.equal(listed.length, 1)
    assert.equal(listed[0].id, 'research-partner')

    const added = store.addIdentityFragment(
      created.dir,
      'MEMORY.md',
      '# MEMORY\n\nKeep track of experiment seeds.',
    )
    assert.equal(added.filename, 'MEMORY.md')
    assert.deepEqual(added.identity.meta.order, ['SYSTEM.md', 'SOUL.md', 'WORLD.md', 'MEMORY.md'])

    const updated = store.updateIdentityMeta(created.dir, {
      order: ['SOUL.md', 'SYSTEM.md', 'MEMORY.md', 'WORLD.md'],
      enabledFiles: { 'WORLD.md': false },
    })
    assert.deepEqual(updated.meta.order, ['SOUL.md', 'SYSTEM.md', 'MEMORY.md', 'WORLD.md'])
    assert.equal(updated.meta.enabledFiles['WORLD.md'], false)
    assert.equal(updated.meta.enabledFiles['SOUL.md'], true)
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true })
  }
})

test('composeIdentityPrompt respects order, enabled flags, and computes char/token metrics', () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uniidentity-compose-'))
  try {
    const identitiesRoot = path.join(workDir, 'Identities')
    const created = store.createIdentity(identitiesRoot, { name: 'Code Reviewer' })

    fs.writeFileSync(path.join(created.dir, 'SYSTEM.md'), 'SYS_LINE', 'utf8')
    fs.writeFileSync(path.join(created.dir, 'SOUL.md'), 'SOUL_LINE', 'utf8')
    fs.writeFileSync(path.join(created.dir, 'WORLD.md'), 'WORLD_LINE', 'utf8')

    store.updateIdentityMeta(created.dir, {
      order: ['WORLD.md', 'SYSTEM.md', 'SOUL.md'],
      enabledFiles: { 'SOUL.md': false },
    })

    const composed = store.composeIdentityPrompt(created.dir)
    assert.deepEqual(composed.includedFiles, ['WORLD.md', 'SYSTEM.md'])
    assert.ok(composed.prompt.indexOf('WORLD_LINE') < composed.prompt.indexOf('SYS_LINE'))
    assert.ok(!composed.prompt.includes('SOUL_LINE'))
    assert.equal(composed.charCount, composed.prompt.length)
    assert.ok(composed.estimatedTokens > 0)
    assert.equal(composed.sections.length, 2)
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true })
  }
})

test('Studio HTML enforces strict CSP, nonce, XSS escaping, DOMContentLoaded boot guard, and zero emojis', () => {
  const html = buildIdentityStudioHtml('nonce-abc-123', 'vscode-webview://studio')
  assert.ok(
    html.includes(
      "default-src 'none'; img-src vscode-webview://studio data:; style-src vscode-webview://studio 'unsafe-inline'; script-src 'nonce-nonce-abc-123';",
    ),
    'strict CSP header must match',
  )
  assert.ok(!html.includes('unsafe-eval'), 'must not allow unsafe-eval')
  assert.ok(html.includes('DOMContentLoaded'), 'must include DOMContentLoaded boot guard')
  assert.ok(html.includes('--vscode-editor-background'), 'must use --vscode-* theme variables')

  const markupOnly = html.replace(/<script[\s\S]*?<\/script>/g, '')
  assert.ok(!/\son[a-z]+\s*=/i.test(markupOnly), 'zero inline on* event handlers')
  assert.ok(!EMOJI_RE.test(html), 'zero colored Unicode emojis in Studio HTML')

  const xss = buildIdentityStudioHtml(
    'bad"nonce<script>',
    'https://ok',
    '<img src=x onerror=alert(1)>',
  )
  assert.ok(!xss.includes('<img src=x onerror=alert(1)>'))
  assert.ok(xss.includes('&lt;img src=x onerror=alert(1)&gt;'))

  // Verify zero colored Unicode emojis across all src/*.ts files
  const srcFiles = fs.readdirSync(path.join(root, 'src')).filter((f) => f.endsWith('.ts'))
  for (const file of srcFiles) {
    const content = fs.readFileSync(path.join(root, 'src', file), 'utf8')
    assert.ok(!EMOJI_RE.test(content), `zero colored Unicode emojis in src/${file}`)
  }
})
