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

const tempBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uniskills-test-build-'))

await build({
  entryPoints: [
    path.join(root, 'src', 'skillsStore.ts'),
    path.join(root, 'src', 'browserHtml.ts'),
  ],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outdir: tempBuildDir,
  logLevel: 'silent',
})

const store = require(path.join(tempBuildDir, 'skillsStore.js'))
const { buildSkillsBrowserHtml } = require(path.join(tempBuildDir, 'browserHtml.js'))

const EMOJI_RE = /\p{Extended_Pictographic}/u

test.after(() => {
  fs.rmSync(tempBuildDir, { recursive: true, force: true })
})

test('parseSkillFrontmatter handles scalars, quotes, lists, and YAML block scalars (>, >-, |)', () => {
  const foldedRaw = [
    '---',
    'name: folded-skill',
    'description: >-',
    '  First line of folded description',
    '  continues on the second line.',
    '',
    '  Second paragraph here.',
    'tags: [research, synthesis]',
    '---',
    '',
    '# Folded Skill',
    'Follow these steps.',
  ].join('\n')

  const folded = store.parseSkillFrontmatter(foldedRaw)
  assert.equal(folded.hasFrontmatter, true)
  assert.equal(folded.name, 'folded-skill')
  assert.equal(
    folded.description,
    'First line of folded description continues on the second line.\nSecond paragraph here.',
  )
  assert.deepEqual(folded.tags, ['research', 'synthesis'])
  assert.ok(folded.body.includes('# Folded Skill'))

  const literalRaw = [
    '---',
    'name: "literal-skill"',
    'description: |',
    '  Line one',
    '  Line two',
    'tags:',
    '  - alpha',
    '  - beta',
    '---',
    'Body text',
  ].join('\n')

  const literal = store.parseSkillFrontmatter(literalRaw)
  assert.equal(literal.name, 'literal-skill')
  assert.equal(literal.description, 'Line one\nLine two')
  assert.deepEqual(literal.tags, ['alpha', 'beta'])
  assert.equal(literal.body, 'Body text')

  const plain = store.parseSkillFrontmatter('# No frontmatter\nJust markdown.')
  assert.equal(plain.hasFrontmatter, false)
  assert.equal(plain.name, '')
  assert.ok(plain.body.includes('Just markdown.'))
})

test('createSkillScaffold and multi-root discoverSkills work end-to-end', () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uniskills-store-'))
  try {
    const vaultRoot = path.join(workDir, 'Materials', 'Skills')
    const externalRoot = path.join(workDir, 'external-agents-skills')

    const created = store.createSkillScaffold(
      vaultRoot,
      'Paper Synthesizer',
      'Use when comparing multiple papers: build an evidence matrix.',
    )
    assert.equal(created.id, 'paper-synthesizer')
    assert.equal(created.name, 'paper-synthesizer')
    assert.equal(
      created.description,
      'Use when comparing multiple papers: build an evidence matrix.',
    )
    assert.ok(fs.existsSync(created.skillFile))

    // Add an external mounted skill with > block scalar
    const extSkillDir = path.join(externalRoot, 'git-audit')
    fs.mkdirSync(extSkillDir, { recursive: true })
    fs.writeFileSync(
      path.join(extSkillDir, 'SKILL.md'),
      [
        '---',
        'name: git-audit',
        'description: >',
        '  Audit repository commits and branch hygiene',
        '  before merging.',
        '---',
        '',
        '# Git Audit',
        'Check git status and diff.',
      ].join('\n'),
      'utf8',
    )

    // Non-skill folder should be ignored
    fs.mkdirSync(path.join(externalRoot, 'empty-dir'), { recursive: true })

    const discovered = store.discoverSkills([
      { absPath: vaultRoot, label: 'Vault' },
      { absPath: externalRoot, label: '~/.agents/skills' },
    ])

    assert.equal(discovered.length, 2)
    const names = discovered.map((s) => s.name)
    assert.deepEqual(names, ['git-audit', 'paper-synthesizer'])
    const gitSkill = discovered.find((s) => s.name === 'git-audit')
    assert.equal(gitSkill.sourceLabel, '~/.agents/skills')
    assert.equal(gitSkill.description, 'Audit repository commits and branch hygiene before merging.')
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true })
  }
})

test('Browser HTML enforces strict CSP, nonce, XSS escaping, DOMContentLoaded boot guard, and zero emojis', () => {
  const html = buildSkillsBrowserHtml('nonce-xyz-789', 'vscode-webview://browser')
  assert.ok(
    html.includes(
      "default-src 'none'; img-src vscode-webview://browser data:; style-src vscode-webview://browser 'unsafe-inline'; script-src 'nonce-nonce-xyz-789';",
    ),
    'strict CSP header must match',
  )
  assert.ok(!html.includes('unsafe-eval'), 'must not allow unsafe-eval')
  assert.ok(html.includes('DOMContentLoaded'), 'must include DOMContentLoaded boot guard')
  assert.ok(html.includes('--vscode-editor-background'), 'must use --vscode-* theme variables')

  const markupOnly = html.replace(/<script[\s\S]*?<\/script>/g, '')
  assert.ok(!/\son[a-z]+\s*=/i.test(markupOnly), 'zero inline on* event handlers')
  assert.ok(!EMOJI_RE.test(html), 'zero colored Unicode emojis in Browser HTML')

  const xss = buildSkillsBrowserHtml(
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
