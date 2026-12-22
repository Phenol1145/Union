#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { UI_MANIFEST_META } from './src/constants.js'

const UI_SRC_DIR = dirname(fileURLToPath(import.meta.url))
const PKG_DIR = resolve(UI_SRC_DIR, '..')
const REPO_ROOT = resolve(PKG_DIR, '../..')
const DEFAULT_OUT_DIR = join(PKG_DIR, 'dist-ui')

const MODULE_ORDER = [
  'src/constants.js',
  'src/stateModel.js',
  'src/apiClient.js',
  'src/views.js',
  'src/main.js',
]

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function stripModuleDirectives(source, relPath) {
  const lines = source.split('\n')
  const kept = []
  let skippingImport = false
  for (const line of lines) {
    if (skippingImport) {
      if (line.includes(' from ')) skippingImport = false
      continue
    }
    if (/^\s*import\s+/.test(line)) {
      if (!line.includes(' from ') && line.includes('{')) {
        skippingImport = true
      }
      continue
    }
    const rewritten = line.replace(/^\s*export\s+(?=(?:const|let|var|function|async\s+function|class)\b)/, '')
    kept.push(rewritten)
  }
  return `// --- ${relPath} ---\n` + kept.join('\n').trim() + '\n'
}

function bundleAppJs() {
  const parts = [
    `// UniGateway Management UI (${UI_MANIFEST_META.id}@${UI_MANIFEST_META.version}) - standalone self-contained bundle`,
    '// Generated deterministically by packages/gateway-console/ui-src/build.mjs',
  ]
  for (const rel of MODULE_ORDER) {
    const raw = readFileSync(join(UI_SRC_DIR, rel), 'utf8')
    parts.push(stripModuleDirectives(raw, rel))
  }
  return parts.join('\n')
}

function buildThirdPartyNotices() {
  return [
    '# UniGateway Management UI · 第三方依赖与许可声明',
    '',
    `- 组件标识：\`${UI_MANIFEST_META.id}\``,
    `- 组件版本：\`${UI_MANIFEST_META.version}\``,
    `- 协议兼容：\`${UI_MANIFEST_META.managementApiCompat.protocol}\` (${UI_MANIFEST_META.managementApiCompat.range})`,
    '',
    '## 运行时第三方依赖',
    '',
    '- 外部 npm 运行时依赖数：**0**（纯原生浏览器 ES2022 模块 + CSS + HTML，无打包进任何外部第三方包或 CDN 资源）。',
    '- 构建脚本仅使用 Node.js 内置标准库（`node:fs`、`node:path`、`node:crypto`、`node:url`、`node:util`）。',
    '',
    '## 上游署名与许可',
    '',
    '| 来源 | 用途 | 署名与许可 |',
    '| --- | --- | --- |',
    '| Union / UniGateway (`packages/gateway-console/public`) | 独立拆分并扩展状态模型、兼容协商与长任务/键盘/窄屏交互的管理台界面 | Union Contributors · MIT (`LICENSE`) |',
    '| OneLook (`QingJ01/onelook`) | 延续原管理台视觉与布局基线风格 | QingJ 与 Unimap Contributors · MIT (`LICENSE`) |',
    '',
  ].join('\n')
}

export function assertOutputHygiene(outDir, manifest) {
  const forbiddenCodePatterns = [
    { name: 'personal-path-macos', re: /\/Users\/[^\s"'`]+/ },
    { name: 'personal-path-linux', re: /\/home\/[^\s"'`]+/ },
    { name: 'personal-path-windows', re: /[A-Za-z]:\\Users\\[^\s"'`]+/ },
    { name: 'admin-state-file', re: /\bconsole\.json\b/ },
    { name: 'active-server-pointer', re: /\bactive-server\.json\b/ },
    { name: 'publisher-secret-env', re: /\bUNION_PUBLISHER_FILE\b/ },
    { name: 'admin-token-kind', re: /\bmanagement-admin\b/ },
    { name: 'synthetic-secret-canary', re: /tok_secret_never_leak/ },
    { name: 'external-http-url', re: /https?:\/\//i },
    { name: 'vscode-webview-api', re: /\bacquireVsCodeApi\b/ },
    { name: 'node-builtin-import', re: /\bnode:(?:fs|path|child_process|crypto|http)\b/ },
    { name: 'second-package-manager', re: /\b(?:createPackageManager|pnpm\s+install|npm\s+install|yarn\s+add)\b/ },
    { name: 'dynamic-eval', re: /\beval\s*\(|new\s+Function\s*\(/ },
  ]

  for (const asset of manifest.assets) {
    const abs = join(outDir, asset.path)
    if (!existsSync(abs)) throw new Error(`Missing built asset: ${asset.path}`)
    const bytes = readFileSync(abs)
    const digest = sha256(bytes)
    if (digest !== asset.sha256) {
      throw new Error(`SHA-256 mismatch for ${asset.path}: expected ${asset.sha256}, got ${digest}`)
    }
    if (bytes.length !== asset.size) {
      throw new Error(`Byte size mismatch for ${asset.path}: expected ${asset.size}, got ${bytes.length}`)
    }
    const text = bytes.toString('utf8')
    if (asset.path === 'index.html') {
      if (/<script(?![^>]*\bsrc=['"]\.\/app\.js['"])[^>]*>/i.test(text)) {
        throw new Error('index.html must not contain inline or non-relative scripts')
      }
      if (/<style\b/i.test(text)) {
        throw new Error('index.html must not contain inline <style> blocks')
      }
    }
    if (asset.path === 'app.js' || asset.path === 'index.html' || asset.path === 'style.css') {
      for (const rule of forbiddenCodePatterns) {
        if (rule.re.test(text)) {
          throw new Error(`Hygiene violation (${rule.name}) in ${asset.path}`)
        }
      }
    }
  }
}

export function buildUi({ outDir = DEFAULT_OUT_DIR } = {}) {
  const targetDir = resolve(outDir)
  rmSync(targetDir, { recursive: true, force: true })
  mkdirSync(targetDir, { recursive: true, mode: 0o755 })

  const licenseSrc = join(REPO_ROOT, 'LICENSE')
  const licenseText = existsSync(licenseSrc)
    ? readFileSync(licenseSrc, 'utf8')
    : 'MIT License\n\nCopyright (c) Union Contributors\n'

  const files = [
    {
      path: 'index.html',
      contentType: 'text/html; charset=utf-8',
      bytes: readFileSync(join(UI_SRC_DIR, 'src/index.html')),
    },
    {
      path: 'app.js',
      contentType: 'text/javascript; charset=utf-8',
      bytes: Buffer.from(bundleAppJs(), 'utf8'),
    },
    {
      path: 'style.css',
      contentType: 'text/css; charset=utf-8',
      bytes: readFileSync(join(UI_SRC_DIR, 'src/style.css')),
    },
    {
      path: 'LICENSE',
      contentType: 'text/plain; charset=utf-8',
      bytes: Buffer.from(licenseText, 'utf8'),
    },
    {
      path: 'THIRD_PARTY_NOTICES.md',
      contentType: 'text/markdown; charset=utf-8',
      bytes: Buffer.from(buildThirdPartyNotices(), 'utf8'),
    },
  ]

  const assets = []
  for (const file of files) {
    const dest = join(targetDir, file.path)
    writeFileSync(dest, file.bytes, { mode: 0o644 })
    assets.push({
      path: file.path,
      size: file.bytes.length,
      sha256: sha256(file.bytes),
      contentType: file.contentType,
    })
  }

  const canonicalDigestInput = assets
    .map(a => `${a.sha256}  ${a.path}  ${a.size}`)
    .sort()
    .join('\n')

  const manifest = {
    ...UI_MANIFEST_META,
    thirdPartyNotices: {
      file: 'THIRD_PARTY_NOTICES.md',
      licenseFile: 'LICENSE',
      license: 'MIT',
      bundledExternalPackages: [],
    },
    assets,
    bundleDigest: sha256(Buffer.from(canonicalDigestInput + '\n', 'utf8')),
  }

  writeFileSync(join(targetDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', {
    mode: 0o644,
  })

  assertOutputHygiene(targetDir, manifest)
  return { outDir: targetDir, manifest }
}

export function verifyBuiltUi({ outDir = DEFAULT_OUT_DIR } = {}) {
  const targetDir = resolve(outDir)
  const manifestPath = join(targetDir, 'manifest.json')
  if (!existsSync(manifestPath)) throw new Error(`Missing manifest.json in ${targetDir}`)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (manifest.id !== UI_MANIFEST_META.id) throw new Error(`Unexpected manifest.id: ${manifest.id}`)
  if (manifest.version !== UI_MANIFEST_META.version) {
    throw new Error(`Unexpected manifest.version: ${manifest.version}`)
  }
  assertOutputHygiene(targetDir, manifest)
  const canonicalDigestInput = manifest.assets
    .map(a => `${a.sha256}  ${a.path}  ${a.size}`)
    .sort()
    .join('\n')
  const expectedBundleDigest = sha256(Buffer.from(canonicalDigestInput + '\n', 'utf8'))
  if (manifest.bundleDigest !== expectedBundleDigest) {
    throw new Error(`bundleDigest mismatch: expected ${expectedBundleDigest}, got ${manifest.bundleDigest}`)
  }
  return { outDir: targetDir, manifest, verified: true }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      'out-dir': { type: 'string' },
      check: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  })
  const outDir = values['out-dir'] ?? DEFAULT_OUT_DIR
  const result = values.check ? verifyBuiltUi({ outDir }) : buildUi({ outDir })
  if (values.json) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    console.log(
      `${values.check ? 'Verified' : 'Built'} ${result.manifest.id}@${result.manifest.version} -> ${relative(REPO_ROOT, result.outDir)} (bundleDigest: ${result.manifest.bundleDigest})`,
    )
  }
}
