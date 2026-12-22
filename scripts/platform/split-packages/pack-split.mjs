#!/usr/bin/env node
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'
import {
  MANAGEMENT_API_VERSION,
  RESERVED_DATA_ENGINE_COMMANDS,
  SUPPORTED_MANAGEMENT_API_VERSIONS,
  assertNoCliNameConflict,
} from '../../../packages/platform-contracts/dist/index.js'
import { computeUiBundleDigest, verifyUiBundle } from '../../../packages/gateway-packages/src/uiInstall.mjs'
import { javascriptFlow } from '../../../packages/uniflowengine/src/index.mjs'
import { transferDelegations, transferFlows } from '../../../packages/uniengine/dist/abstract/transfer/index.js'
import { readPublisher } from '../release-key.mjs'
import { approved as dataApproved } from '../runtime/data.mjs'
import { approved as flowApproved } from '../runtime/flow.mjs'

import { verifyBuiltOnboardingUi } from '../../../packages/gateway-console/ui-onboarding/build.mjs'
import {
  SPLIT_SCHEMA_VERSION, SPLIT_RELEASE_VERSION, DEFAULT_PUBLISHER, CLI_PACKAGE_ID, UI_PACKAGE_ID,
  WORKBENCH_PACKAGE_ID, sha256Hex, computeBundleDigest,
} from '../../../packages/gateway-console/src/splitFormat.mjs'
export * from '../../../packages/gateway-console/src/splitFormat.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = resolve(__dirname, '../../..')
export const DEFAULT_DIST_UI_DIR = join(REPO_ROOT, 'packages/gateway-console/dist-ui')
export const DEFAULT_WORKBENCH_DIST_DIR = join(REPO_ROOT, 'apps/unimap-desktop/dist')

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(item => canonicalJson(item)).join(',') + ']'
  const keys = Object.keys(value).sort()
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}'
}

function readRepo(relPath) {
  return readFileSync(join(REPO_ROOT, relPath))
}

function collectMetafileNotices(meta, notices) {
  const outputs = Object.values(meta.outputs)
  if (!outputs.length) return
  for (const [input, details] of Object.entries(outputs[0].inputs)) {
    if (!input.includes('node_modules/') || !details.bytesInOutput) continue
    let dir = dirname(join(REPO_ROOT, input))
    while (dir !== REPO_ROOT && dirname(dir) !== dir) {
      const file = join(dir, 'package.json')
      if (existsSync(file)) {
        const pkg = JSON.parse(readFileSync(file, 'utf8'))
        if (pkg.name && pkg.version) {
          const id = `${pkg.name}@${pkg.version}`
          if (notices.has(id)) break
          const license = readdirSync(dir).find(f => /^licen[cs]e(\.md|\.txt)?$/i.test(f))
          let text = license ? readFileSync(join(dir, license), 'utf8') : ''
          if (!text && id === 'cordis@4.0.0-rc.16') {
            text = readRepo('THIRD_PARTY_NOTICES/cordis-LICENSE').toString('utf8')
          }
          if (!text) throw new Error(`Missing license notice for bundled dependency ${id}`)
          notices.set(id, text)
          break
        }
      }
      dir = dirname(dir)
    }
  }
}

async function bundleNodeEntry(relPath, notices) {
  const result = await build({
    absWorkingDir: REPO_ROOT,
    entryPoints: [relPath],
    platform: 'node',
    format: 'esm',
    target: 'node24',
    mainFields: ['module', 'main'],
    bundle: true,
    write: false,
    minify: true,
    metafile: true,
    legalComments: 'eof',
    define: { 'import.meta.main': 'false', 'import.meta.unionReleaseVersion': JSON.stringify(SPLIT_RELEASE_VERSION) },
    banner: {
      js: "import {createRequire as __requireModule} from 'node:module';const require=__requireModule(import.meta.url),__filename=import.meta.filename,__dirname=import.meta.dirname;",
    },
  })
  collectMetafileNotices(result.metafile, notices)
  const bytes = Buffer.from(result.outputFiles[0].contents)
  if (bytes.includes(REPO_ROOT)) {
    throw new Error(`Local build path ${REPO_ROOT} leaked into bundled output for ${relPath}`)
  }
  return bytes
}

function writeOctal(buf, offset, length, value) {
  const oct = value.toString(8).padStart(length - 1, '0')
  if (oct.length > length - 1) throw new Error(`Tar field overflow for value ${value}`)
  buf.write(oct + '\0', offset, length, 'ascii')
}

function createTarHeader({ name, mode, size, typeflag }) {
  const header = Buffer.alloc(512, 0)
  const bytes = Buffer.from(name, 'utf8')
  let tarName = name
  let tarPrefix = ''
  if (bytes.length > 100) {
    const slash = name.lastIndexOf('/', 154)
    if (slash <= 0) throw new Error(`Tar path too long without split point: ${name}`)
    tarPrefix = name.slice(0, slash)
    tarName = name.slice(slash + 1)
    if (Buffer.byteLength(tarName, 'utf8') > 100 || Buffer.byteLength(tarPrefix, 'utf8') > 155) {
      throw new Error(`Tar USTAR path exceeds field limits: ${name}`)
    }
  }
  header.write(tarName, 0, 100, 'utf8')
  writeOctal(header, 100, 8, mode)
  writeOctal(header, 108, 8, 0)
  writeOctal(header, 116, 8, 0)
  writeOctal(header, 124, 12, size)
  writeOctal(header, 136, 12, 0)
  header.fill(0x20, 148, 156)
  header.write(typeflag, 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  header.write('root', 265, 32, 'ascii')
  header.write('root', 297, 32, 'ascii')
  if (tarPrefix) header.write(tarPrefix, 345, 155, 'utf8')
  let chksum = 0
  for (let i = 0; i < 512; i++) chksum += header[i]
  const chkStr = chksum.toString(8).padStart(6, '0') + '\0 '
  header.write(chkStr, 148, 8, 'ascii')
  return header
}

function collectSortedTree(rootDir, prefix = '') {
  const absDir = prefix ? join(rootDir, prefix) : rootDir
  const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  )
  const dirs = []
  const files = []
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    const abs = join(rootDir, rel)
    const stat = lstatSync(abs)
    if (stat.isSymbolicLink()) throw new Error(`Symlink not allowed in split package: ${rel}`)
    if (stat.isDirectory()) {
      dirs.push(rel)
      const sub = collectSortedTree(rootDir, rel)
      dirs.push(...sub.dirs)
      files.push(...sub.files)
    } else if (stat.isFile()) {
      if (stat.nlink !== 1) throw new Error(`Hard-linked file not allowed in split package: ${rel}`)
      files.push({
        rel,
        abs,
        size: stat.size,
        executable: (stat.mode & 0o111) !== 0,
      })
    } else {
      throw new Error(`Unsupported filesystem entry in split package: ${rel}`)
    }
  }
  return { dirs, files }
}

/**
 * Deterministic USTAR .tar.gz writer (no external `tar` dependency, mtime=0, normalized gzip OS byte).
 */
export function packTarGz(sourceDir, outArchivePath) {
  const resolvedSource = resolve(sourceDir)
  const { dirs, files } = collectSortedTree(resolvedSource)
  const blocks = []

  for (const dirRel of dirs) {
    blocks.push(createTarHeader({ name: `${dirRel}/`, mode: 0o755, size: 0, typeflag: '5' }))
  }

  for (const file of files) {
    const data = readFileSync(file.abs)
    blocks.push(
      createTarHeader({
        name: file.rel,
        mode: file.executable ? 0o755 : 0o644,
        size: data.length,
        typeflag: '0',
      }),
    )
    blocks.push(data)
    const rem = data.length % 512
    if (rem !== 0) blocks.push(Buffer.alloc(512 - rem, 0))
  }

  blocks.push(Buffer.alloc(1024, 0))
  const tarBuffer = Buffer.concat(blocks)
  const gzBuffer = gzipSync(tarBuffer, { level: 6 })
  if (gzBuffer.length >= 10 && gzBuffer[0] === 0x1f && gzBuffer[1] === 0x8b) {
    gzBuffer[9] = 0x03 // normalize OS byte to Unix for cross-host determinism
  }
  mkdirSync(dirname(outArchivePath), { recursive: true, mode: 0o755 })
  writeFileSync(outArchivePath, gzBuffer, { mode: 0o644 })
  return {
    archivePath: outArchivePath,
    size: gzBuffer.length,
    sha256: sha256Hex(gzBuffer),
  }
}

export function resolveCandidateSha(explicitSha) {
  if (explicitSha) {
    if (!/^[0-9a-f]{40}$/.test(explicitSha)) {
      throw Object.assign(new Error(`Invalid candidateSha (expected 40 lowercase hex chars): ${explicitSha}`), {
        code: 'INVALID_REQUEST',
      })
    }
    return explicitSha
  }
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim()
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw Object.assign(new Error(`Failed to resolve 40-char HEAD SHA: ${sha}`), { code: 'INVALID_REQUEST' })
  }
  return sha
}

function writeSplitFile(rootDir, relPath, bytes, mode = 0o644) {
  const dest = join(rootDir, relPath)
  mkdirSync(dirname(dest), { recursive: true, mode: 0o755 })
  writeFileSync(dest, bytes, { mode })
  if (process.platform !== 'win32') chmodSync(dest, mode)
  return {
    path: relPath,
    size: bytes.length,
    sha256: sha256Hex(bytes),
    executable: (mode & 0o111) !== 0,
  }
}

function signSplitManifest({ artifactDir, manifest, publisher, privateKey, publicKey }) {
  const manifestText = JSON.stringify(manifest, null, 2) + '\n'
  const manifestBytes = Buffer.from(manifestText, 'utf8')
  const keyId = sha256Hex(publicKey.export({ type: 'spki', format: 'der' }))
  const signature = sign(null, manifestBytes, privateKey).toString('base64')
  const sigEnvelope = {
    schemaVersion: SPLIT_SCHEMA_VERSION,
    algorithm: 'ed25519',
    publisher,
    keyId,
    manifestSha256: sha256Hex(manifestBytes),
    payload: manifestText,
    signature,
  }
  writeFileSync(join(artifactDir, 'split-manifest.json'), manifestBytes, { mode: 0o644 })
  writeFileSync(join(artifactDir, 'split-manifest.sig.json'), JSON.stringify(sigEnvelope, null, 2) + '\n', {
    mode: 0o644,
  })

  const tree = collectSortedTree(artifactDir)
  const shaLines = tree.files
    .filter(f => f.rel !== 'SHA256SUMS')
    .map(f => `${sha256Hex(readFileSync(f.abs))}  ${f.rel}\n`)
    .join('')
  writeFileSync(join(artifactDir, 'SHA256SUMS'), shaLines, { mode: 0o644 })
  return { manifest, sigEnvelope }
}

function createCliLauncherScript() {
  return [
    '#!/bin/sh',
    'set -eu',
    'ROOT="$(CDPATH= cd -P -- "$(/usr/bin/dirname -- "$0")" && pwd)"',
    'export UNI_GATEWAY_CONFIG="${UNI_GATEWAY_CONFIG:-$ROOT/config.json}"',
    'if [ -x "$ROOT/runtime/node" ]; then',
    '  NODE_BIN="$ROOT/runtime/node"',
    'elif [ -n "${UNI_NODE_BIN:-}" ]; then',
    '  NODE_BIN="$UNI_NODE_BIN"',
    'else',
    '  NODE_BIN="node"',
    'fi',
    'exec "$NODE_BIN" "$ROOT/bin/console.mjs" "$@"',
    '',
  ].join('\n')
}

function buildCliReadme({ candidateSha, includeNodeRuntime }) {
  return [
    `# UniGateway CLI (${CLI_PACKAGE_ID}@${SPLIT_RELEASE_VERSION})`,
    '',
    `- 候选提交：\`${candidateSha}\``,
    `- 形态：唯一首发下载物（纯 CLI + 无头守护进程 + Supervisor Worker + 双引擎离线包）`,
    `- 运行时：${includeNodeRuntime ? '内附 Node.js 24 运行时 (`runtime/node`)' : '使用宿主 Node.js 24+ (`UNI_NODE_BIN` 或 PATH `node`)'}`,
    '- 纯 CLI 边界：本包**不包含**任何 UniGateway Management UI (`dist-ui/` / `public/`) 或 Union 独立工作台 (`apps/unimap-desktop/dist/`) 静态前端资产。',
    '',
    '## 快速开始（无头 CLI 与离线双引擎）',
    '',
    ...(includeNodeRuntime ? ['- VS Code 动态视图可在可信安装目录运行 `./unigateway link-vscode --dry-run` 预览，再执行 `./unigateway link-vscode --yes`。移动或更新后重新绑定。`./unigateway unlink-vscode --yes` 可解除绑定。'] : []),
    '- 运行 `./unigateway quickstart --gui` 打开内置首开页，或用 `./unigateway quickstart --cli` 进入终端向导。',
    '- 安装可选包时，在上述命令后加 `--ui-dir /path/to/unigateway-ui/payload` 或 `--workbench-dir /path/to/union-workbench/payload`，保留各包原有的清单和签名。',
    '',
    '```sh',
    './unigateway help --json',
    './unigateway quickstart --profile research --yes --json',
    './unigateway probe --strict',
    './unigateway status',
    '```',
    '',
    '## 按需选装可选组件',
    '',
    '- 安装可选管理界面 (`unigateway.management-ui`)：解压 `unigateway-ui.tar.gz` 后执行 `./unigateway ui install <ui-dir>/payload --yes`。',
    '- 安装可选独立工作台 (`union.workbench`)：解压 `union-workbench.tar.gz` 后运行 `./unigateway quickstart --cli --combination cli-plus-workbench --workbench-dir <workbench-dir>/payload --yes`。',
    '',
  ].join('\n')
}

function buildCliNotices({ candidateSha, notices, includeNodeRuntime }) {
  const deps = [...notices.keys()].sort()
  return [
    `# UniGateway CLI · 第三方依赖与许可声明`,
    '',
    `- 组件标识：\`${CLI_PACKAGE_ID}\``,
    `- 组件版本：\`${SPLIT_RELEASE_VERSION}\``,
    `- 候选提交：\`${candidateSha}\``,
    '',
    '## 随包打包的运行时依赖',
    '',
    ...(deps.length ? deps.map(id => `- \`${id}\`（完整许可文本见 \`licenses/Dependencies.txt\`）`) : ['- 无外部 npm 运行时依赖']),
    ...(includeNodeRuntime ? ['- `Node.js 24` 运行时（许可文本见 `licenses/Node.txt`）'] : []),
    '',
    '## 上游源码署名',
    '',
    '- Pi v1.5.2 (`packages/pi-agent`) · Mario Zechner · MIT (`licenses/Pi.txt`)',
    '- TypeBox (`packages/pi-agent/THIRD_PARTY_NOTICES/typebox-LICENSE`) · Haydn Paterson · MIT (`licenses/TypeBox.txt`)',
    '- KityMinder 布局算法 (`THIRD_PARTY_NOTICES/kityminder-LICENSE`) · FEX, Baidu · BSD-3-Clause (`licenses/KityMinder.txt`)',
    '- 完整上游清单见 `licenses/Upstream.md` 与根许可 `LICENSE`。',
    '',
  ].join('\n')
}

function buildWorkbenchNotices({ candidateSha }) {
  return [
    '# Union Standalone Workbench · 第三方依赖与许可声明',
    '',
    `- 组件标识：\`${WORKBENCH_PACKAGE_ID}\``,
    `- 组件版本：\`${SPLIT_RELEASE_VERSION}\`（基于 \`@uni/unimap-desktop@0.1.0\` 独立生产构建）`,
    `- 候选提交：\`${candidateSha}\``,
    '',
    '## OneLook 上游署名与许可',
    '',
    '- **OneLook** (`https://github.com/QingJ01/onelook`) · **QingJ 与 Unimap Contributors** · **MIT License**（见 `LICENSE`）。',
    '- Union Standalone Workbench 延续 OneLook 的独立前端定位与导图/编辑器基础架构，并与 UniGateway 管理控制面严格隔离（仅通过 `@uni/gateway-client` 业务会话连接，禁止访问管理凭据）。',
    '',
    '## 随前端生产构建打包的开源组件',
    '',
    '- `vue` (3.5.26) — Yuxi You · MIT',
    '- `pinia` (2.3.0) — Eduardo San Martin Morote · MIT',
    '- `dexie` (4.0.10) — David Fahlander · Apache-2.0',
    '- `mermaid` (12.3.0) — Knut Sveidqvist · MIT',
    '- `katex` (0.16.27 / 0.18.11) — Khan Academy · MIT',
    '- `shiki` (4.6.0) — Anthony Fu · MIT',
    '- `highlight.js` (11.12.0) — Ivan Sagalaev · BSD-3-Clause',
    '- `marked` (17.0.1) — Christopher Jeffrey · MIT',
    '- `jszip` (3.10.1) — Stuart Knightley · MIT / GPLv3 dual-licensed (MIT chosen)',
    '- `lucide-vue-next` (0.468.0) — Lucide Contributors · ISC',
    '- `cytoscape` / `elkjs` / `yaml` — 各自依 MIT / EPL-2.0 / ISC 许可打包于 `assets/` 中',
    '',
  ].join('\n')
}

async function buildCliSplitArtifact({
  outDir,
  candidateSha,
  publisher,
  privateKey,
  publicKey,
  publicKeyPem,
  includeNodeRuntime,
  nodeLicense,
  rehearsal,
}) {
  const artifactDir = join(outDir, 'unigateway-cli')
  rmSync(artifactDir, { recursive: true, force: true })
  mkdirSync(artifactDir, { recursive: true, mode: 0o755 })

  const cliCommands = assertNoCliNameConflict(['unigateway', 'unigateway-console'], 'unigateway-cli.commands')

  const notices = new Map()
  const files = []
  const put = (relInPayload, bytes, mode = 0o644) => {
    const buf = typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : bytes
    files.push(writeSplitFile(artifactDir, `payload/${relInPayload}`, buf, mode))
  }

  if (includeNodeRuntime) {
    if (!nodeLicense || !existsSync(nodeLicense) || !readFileSync(nodeLicense, 'utf8').includes('Copyright Node.js contributors')) {
      throw Object.assign(new Error('Provide valid UNION_NODE_LICENSE when includeNodeRuntime is enabled'), {
        code: 'MISSING_NOTICES',
      })
    }
    put('runtime/node', readFileSync(process.execPath), 0o755)
    put('licenses/Node.txt', readFileSync(nodeLicense))
  }

  const launcher = createCliLauncherScript()
  put('unigateway', launcher, 0o755)
  put('unigateway-console', launcher, 0o755)
  put('README.md', buildCliReadme({ candidateSha, includeNodeRuntime }))
  put('LICENSE', readRepo('LICENSE'))
  put(
    'licenses/Upstream.md',
    readRepo('THIRD_PARTY_NOTICES.md')
      .toString('utf8')
      .replace(/\]\((?!https?:)([^)]+)\)/g, `](https://github.com/Phenol1145/Union/blob/${candidateSha}/$1)`),
  )
  put('licenses/KityMinder.txt', readRepo('THIRD_PARTY_NOTICES/kityminder-LICENSE'))
  put('licenses/Pi.txt', readRepo('packages/pi-agent/LICENSE'))
  put('licenses/TypeBox.txt', readRepo('packages/pi-agent/THIRD_PARTY_NOTICES/typebox-LICENSE'))

  const launcherUi = verifyBuiltOnboardingUi()
  for (const name of ['manifest.json', ...launcherUi.manifest.assets.map(asset => asset.path)]) {
    put('dist-onboarding/' + name, readFileSync(join(launcherUi.outDir, name)))
  }
  put('bin/console.mjs', await bundleNodeEntry('packages/gateway-console/bin/console.mjs', notices))
  put('bin/unigateway-dynamic.mjs', await bundleNodeEntry('packages/gateway-packages/src/dynamic-worker.mjs', notices))
  put('bin/worker.mjs', await bundleNodeEntry('packages/gateway-supervisor/src/worker.mjs', notices))
  put('bin/recover.mjs', readRepo('packages/gateway-packages/src/recover.mjs'))

  const engines = [
    {
      id: 'unidataengine',
      approved: dataApproved,
      autoStart: true,
      probeTimeoutMs: 3500,
      options: { owner: 'local', workspace: 'local' },
      optionalCapabilities: ['lean'],
      capabilityMap: Object.fromEntries(
        dataApproved.flatMap(pkg =>
          pkg.operations.map(op => [op.id, op.method === 'verifyTorsion' ? ['library', 'lean'] : ['library']]),
        ),
      ),
    },
    {
      id: 'uniflowengine',
      approved: flowApproved,
      autoStart: true,
      probeTimeoutMs: 3500,
      options: {
        providers: {},
        flows: {
          ...transferFlows,
          'cell.book': javascriptFlow({ projectId: 'local', tensorId: 'book' }),
        },
      },
      capabilityMap: Object.fromEntries(
        flowApproved.flatMap(pkg => pkg.operations.map(op => [op.id, ['executor']])),
      ),
    },
  ]

  const offlineFiles = {}
  const offlinePackages = []
  function addOfflinePackage(pkgManifest, contents) {
    offlinePackages.push({
      manifest: pkgManifest,
      files: Object.entries(contents).map(([path, bytes]) => {
        const digest = sha256Hex(bytes)
        offlineFiles[digest] = bytes.toString('base64')
        return { path, size: bytes.length, sha256: digest, executable: path.startsWith('bin/') }
      }),
    })
  }

  for (const { id } of engines) {
    const entry = await bundleNodeEntry(`scripts/platform/runtime/${id === 'unidataengine' ? 'data' : 'flow'}.mjs`, notices)
    const extras =
      id === 'unidataengine'
        ? {
            'lean-toolchain': readRepo('packages/type-kernel/lean-toolchain'),
            'Union/Check.lean': readRepo('packages/type-kernel/Union/Check.lean'),
          }
        : {
            'bin/lab-worker.mjs': await bundleNodeEntry('packages/uniflowengine/src/lab-worker.mjs', notices),
          }
    const versions = rehearsal ? ['2.0.0', SPLIT_RELEASE_VERSION] : [SPLIT_RELEASE_VERSION]
    for (const version of versions) {
      const pkgManifest = {
        schemaVersion: 1,
        id,
        host: id,
        kind: 'runtime',
        version,
        platforms: ['*'],
        operations: [],
        dependencies: {},
        conflicts: [],
      }
      const contents = {
        'bin/entry.mjs': Buffer.concat([entry, Buffer.from(`\n// Union ${version}\n`)]),
        ...extras,
      }
      addOfflinePackage(pkgManifest, contents)
    }
  }

  const catalogPayload = JSON.stringify({ version: 1, packages: offlinePackages })
  const offlineCatalog = {
    publisher,
    payload: catalogPayload,
    signature: sign(null, Buffer.from(catalogPayload, 'utf8'), privateKey).toString('base64'),
  }
  put('offline.json', JSON.stringify({ catalog: offlineCatalog, files: offlineFiles }))
  put(
    'config.json',
    JSON.stringify(
      {
        keys: { [publisher]: publicKeyPem },
        offline: './offline.json',
        engines,
        delegations: {
          ...transferDelegations,
          'flow.runCell.v1': ['tensor.resolve.v1', 'lab.saveResult.v1'],
          'flow.reconcile.v1': [...transferDelegations['flow.reconcile.v1'], 'lab.findResult.v1'],
        },
        delegatedOnly: ['lab.saveResult.v1', ...Object.values(transferDelegations).flat()],
      },
      null,
      2,
    ) + '\n',
  )

  const depsText = [...notices]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([id, text]) => `${id}\n\n${text}`)
    .join('\n\n')
  put('licenses/Dependencies.txt', depsText || 'No external npm dependencies bundled.\n')
  put('THIRD_PARTY_NOTICES.md', buildCliNotices({ candidateSha, notices, includeNodeRuntime }))

  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const hostPlatform = `${process.platform}-${process.arch}`
  const manifest = {
    schemaVersion: SPLIT_SCHEMA_VERSION,
    artifactName: 'unigateway-cli',
    id: CLI_PACKAGE_ID,
    name: 'UniGateway CLI & Headless Daemon',
    kind: 'cli-gateway',
    version: SPLIT_RELEASE_VERSION,
    candidateSha,
    publisher,
    entrypoint: 'payload/unigateway',
    payloadDir: 'payload',
    platforms: includeNodeRuntime ? [hostPlatform] : ['darwin-arm64', 'darwin-x64', 'linux-x64'],
    runtimeBundled: includeNodeRuntime,
    commands: [...cliCommands],
    reservedExcludedCommands: [...RESERVED_DATA_ENGINE_COMMANDS],
    compat: {
      managementApiCompat: {
        protocol: 'unigateway-management-api',
        minVersion: MANAGEMENT_API_VERSION,
        maxVersion: MANAGEMENT_API_VERSION,
        supportedVersions: [...SUPPORTED_MANAGEMENT_API_VERSIONS],
        range: '>=1 <2',
      },
      businessRpcCompat: {
        protocol: 'unigateway-business-rpc',
        minVersion: 1,
        maxVersion: 1,
        supportedVersions: [1],
        range: '>=1 <2',
      },
      hostApiCompat: {
        hostId: CLI_PACKAGE_ID,
        minVersion: '2.1.0',
        maxVersion: '2.1.99',
        range: '>=2.1.0 <3.0.0',
      },
      engines: ['unidataengine', 'uniflowengine'],
    },
    onboarding: {
      schemaVersion: 1,
      entrypoint: './unigateway quickstart',
      supportedSurfaces: ['cli-wizard', 'unattended-script', 'gui-first-launch'],
      launcherDigest: launcherUi.manifest.bundleDigest,
      requiresUi: false,
      contractRef: 'packages/platform-contracts/src/onboarding.ts',
    },
    ownership: {
      primaryDownload: true,
      forbidsManagementUiAssets: true,
      forbidsWorkbenchAssets: true,
      headlessDefault: true,
    },
    thirdPartyNotices: {
      licenseFile: 'payload/LICENSE',
      noticesFile: 'payload/THIRD_PARTY_NOTICES.md',
      dependenciesFile: 'payload/licenses/Dependencies.txt',
      license: 'MIT',
    },
    files,
    bundleDigest: computeBundleDigest(files),
  }

  signSplitManifest({ artifactDir, manifest, publisher, privateKey, publicKey })
  const archive = packTarGz(artifactDir, join(outDir, 'unigateway-cli.tar.gz'))
  return { artifactDir, manifest, archive }
}

function buildUiSplitArtifact({
  outDir,
  candidateSha,
  publisher,
  privateKey,
  publicKey,
  distUiDir,
}) {
  const verifiedUi = verifyUiBundle(distUiDir, { supportedApiVersions: SUPPORTED_MANAGEMENT_API_VERSIONS })
  const artifactDir = join(outDir, 'unigateway-ui')
  rmSync(artifactDir, { recursive: true, force: true })
  mkdirSync(artifactDir, { recursive: true, mode: 0o755 })

  const files = []
  const signedFilesMap = {}
  const uiAssets = [...verifiedUi.manifest.assets].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  for (const asset of uiAssets) {
    const abs = verifiedUi.assetsByPath.get(asset.path).absPath
    const bytes = readFileSync(abs)
    signedFilesMap[asset.sha256] = bytes.toString('base64')
    files.push(writeSplitFile(artifactDir, `payload/${asset.path}`, bytes, 0o644))
  }
  files.push(writeSplitFile(artifactDir, 'payload/manifest.json', verifiedUi.manifestRaw, 0o644))

  const signedEnvelopePayload = JSON.stringify({ schemaVersion: 1, manifest: verifiedUi.manifest })
  const signedEnvelope = {
    catalog: {
      publisher,
      payload: signedEnvelopePayload,
      signature: sign(null, Buffer.from(signedEnvelopePayload, 'utf8'), privateKey).toString('base64'),
    },
    files: signedFilesMap,
  }
  writeFileSync(join(artifactDir, 'signed-ui-bundle.json'), JSON.stringify(signedEnvelope, null, 2) + '\n', {
    mode: 0o644,
  })

  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const manifest = {
    schemaVersion: SPLIT_SCHEMA_VERSION,
    artifactName: 'unigateway-ui',
    id: UI_PACKAGE_ID,
    name: verifiedUi.manifest.name,
    kind: 'management-ui',
    version: verifiedUi.manifest.version,
    candidateSha,
    publisher,
    entrypoint: `payload/${verifiedUi.manifest.entrypoint}`,
    payloadDir: 'payload',
    platforms: ['*'],
    compat: {
      managementApiCompat: verifiedUi.manifest.managementApiCompat,
      hostApiCompat: {
        hostId: CLI_PACKAGE_ID,
        minVersion: '2.1.0',
        maxVersion: '2.1.99',
        range: '>=2.1.0 <3.0.0',
      },
    },
    runtimeRequirements: verifiedUi.manifest.runtimeRequirements,
    ownership: {
      primaryDownload: false,
      optionalPackage: true,
      forbidsWorkbenchAssets: true,
      forbidsBusinessDataPrivileges: true,
      installTarget: 'unigateway ui install <extracted>/payload --yes',
    },
    thirdPartyNotices: {
      licenseFile: 'payload/LICENSE',
      noticesFile: 'payload/THIRD_PARTY_NOTICES.md',
      license: 'MIT',
      bundledExternalPackages: verifiedUi.manifest.thirdPartyNotices?.bundledExternalPackages ?? [],
    },
    upstreamUiBundleDigest: verifiedUi.bundleDigest,
    files,
    bundleDigest: computeBundleDigest(files),
  }

  signSplitManifest({ artifactDir, manifest, publisher, privateKey, publicKey })
  const archive = packTarGz(artifactDir, join(outDir, 'unigateway-ui.tar.gz'))
  return { artifactDir, manifest, archive }
}

export function buildWorkbenchSplitArtifact({
  outDir,
  candidateSha,
  publisher,
  privateKey,
  publicKey,
  workbenchDistDir,
}) {
  if (!existsSync(workbenchDistDir) || !existsSync(join(workbenchDistDir, 'index.html'))) {
    throw Object.assign(
      new Error(`Missing built Union Workbench dist at ${workbenchDistDir}; run pnpm --filter @uni/unimap-desktop build`),
      { code: 'MISSING_BUILD_ARTIFACT' },
    )
  }

  const artifactDir = join(outDir, 'union-workbench')
  rmSync(artifactDir, { recursive: true, force: true })
  mkdirSync(artifactDir, { recursive: true, mode: 0o755 })

  const distTree = collectSortedTree(workbenchDistDir)
  const files = []
  const wbAssets = []
  const contentTypeFor = rel => {
    if (rel.endsWith('.html')) return 'text/html; charset=utf-8'
    if (rel.endsWith('.js')) return 'text/javascript; charset=utf-8'
    if (rel.endsWith('.css')) return 'text/css; charset=utf-8'
    if (rel.endsWith('.svg')) return 'image/svg+xml'
    if (rel.endsWith('.woff2')) return 'font/woff2'
    if (rel.endsWith('.woff')) return 'font/woff'
    if (rel.endsWith('.ttf')) return 'font/ttf'
    if (rel.endsWith('.json')) return 'application/json; charset=utf-8'
    if (rel.endsWith('.md')) return 'text/markdown; charset=utf-8'
    return 'application/octet-stream'
  }

  for (const f of distTree.files) {
    const bytes = readFileSync(f.abs)
    const entry = writeSplitFile(artifactDir, `payload/${f.rel}`, bytes, 0o644)
    files.push(entry)
    wbAssets.push({
      path: f.rel,
      size: entry.size,
      sha256: entry.sha256,
      contentType: contentTypeFor(f.rel),
    })
  }

  const licenseBytes = readRepo('LICENSE')
  const noticesBytes = Buffer.from(buildWorkbenchNotices({ candidateSha }), 'utf8')
  const licEntry = writeSplitFile(artifactDir, 'payload/LICENSE', licenseBytes, 0o644)
  const notEntry = writeSplitFile(artifactDir, 'payload/THIRD_PARTY_NOTICES.md', noticesBytes, 0o644)
  files.push(licEntry, notEntry)
  wbAssets.push(
    { path: 'LICENSE', size: licEntry.size, sha256: licEntry.sha256, contentType: 'text/plain; charset=utf-8' },
    {
      path: 'THIRD_PARTY_NOTICES.md',
      size: notEntry.size,
      sha256: notEntry.sha256,
      contentType: 'text/markdown; charset=utf-8',
    },
  )
  wbAssets.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

  const workbenchManifest = {
    schemaVersion: 1,
    id: WORKBENCH_PACKAGE_ID,
    name: 'Union Standalone Workbench',
    kind: 'workbench-ui',
    version: SPLIT_RELEASE_VERSION,
    sourceApp: '@uni/unimap-desktop@0.1.0',
    entrypoint: 'index.html',
    gatewayClientCompat: {
      protocol: 'unigateway-business-rpc',
      minVersion: 1,
      maxVersion: 1,
      supportedVersions: [1],
      range: '>=1 <2',
      package: '@uni/gateway-client',
    },
    engineApiCompat: {
      engines: ['unidataengine', 'uniflowengine'],
      minVersion: '2.0.0',
      maxVersion: '2.1.99',
      range: '>=2.0.0 <3.0.0',
    },
    hostApiCompat: {
      hostId: CLI_PACKAGE_ID,
      minVersion: '2.1.0',
      maxVersion: '2.1.99',
      range: '>=2.1.0 <3.0.0',
    },
    permissions: ['read', 'write'],
    forbidsManagementPrivileges: true,
    runtimeRequirements: {
      requiresSourceTree: false,
      requiresDevServer: false,
      requiresVsCode: false,
      requiresManagementUi: false,
      requiresNetworkCdn: false,
    },
    thirdPartyNotices: {
      file: 'THIRD_PARTY_NOTICES.md',
      licenseFile: 'LICENSE',
      license: 'MIT',
      upstreamProject: 'OneLook (https://github.com/QingJ01/onelook)',
    },
    assets: wbAssets,
    bundleDigest: computeUiBundleDigest(wbAssets),
  }
  const wbManifestEntry = writeSplitFile(
    artifactDir,
    'payload/workbench-manifest.json',
    JSON.stringify(workbenchManifest, null, 2) + '\n',
    0o644,
  )
  files.push(wbManifestEntry)
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

  const manifest = {
    schemaVersion: SPLIT_SCHEMA_VERSION,
    artifactName: 'union-workbench',
    id: WORKBENCH_PACKAGE_ID,
    name: workbenchManifest.name,
    kind: 'workbench-ui',
    version: SPLIT_RELEASE_VERSION,
    candidateSha,
    publisher,
    entrypoint: 'payload/index.html',
    payloadDir: 'payload',
    platforms: ['*'],
    compat: {
      gatewayClientCompat: workbenchManifest.gatewayClientCompat,
      engineApiCompat: workbenchManifest.engineApiCompat,
      hostApiCompat: workbenchManifest.hostApiCompat,
    },
    runtimeRequirements: workbenchManifest.runtimeRequirements,
    ownership: {
      primaryDownload: false,
      optionalPackage: true,
      forbidsManagementUiAssets: true,
      forbidsManagementPrivileges: true,
      businessPermissions: ['read', 'write'],
    },
    thirdPartyNotices: {
      licenseFile: 'payload/LICENSE',
      noticesFile: 'payload/THIRD_PARTY_NOTICES.md',
      license: 'MIT',
      upstreamProject: 'OneLook (https://github.com/QingJ01/onelook)',
    },
    workbenchBundleDigest: workbenchManifest.bundleDigest,
    files,
    bundleDigest: computeBundleDigest(files),
  }

  signSplitManifest({ artifactDir, manifest, publisher, privateKey, publicKey })
  const archive = packTarGz(artifactDir, join(outDir, 'union-workbench.tar.gz'))
  return { artifactDir, manifest, archive }
}

export async function packSplitRelease({
  outDir,
  candidateSha,
  publisher = DEFAULT_PUBLISHER,
  signingKey,
  includeNodeRuntime = false,
  nodeLicense = process.env.UNION_NODE_LICENSE,
  distUiDir = DEFAULT_DIST_UI_DIR,
  workbenchDistDir = DEFAULT_WORKBENCH_DIST_DIR,
  rehearsal = false,
} = {}) {
  if (!outDir) {
    throw Object.assign(new Error('outDir is required'), { code: 'INVALID_REQUEST' })
  }
  const resolvedOutDir = resolve(outDir)
  mkdirSync(resolvedOutDir, { recursive: true, mode: 0o755 })

  const resolvedSha = resolveCandidateSha(candidateSha)
  const keys = signingKey ?? generateKeyPairSync('ed25519')
  const { privateKey, publicKey } = keys
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' })

  const cli = await buildCliSplitArtifact({
    outDir: resolvedOutDir,
    candidateSha: resolvedSha,
    publisher,
    privateKey,
    publicKey,
    publicKeyPem,
    includeNodeRuntime,
    nodeLicense,
    rehearsal,
  })
  const ui = buildUiSplitArtifact({
    outDir: resolvedOutDir,
    candidateSha: resolvedSha,
    publisher,
    privateKey,
    publicKey,
    distUiDir: resolve(distUiDir),
  })
  const workbench = buildWorkbenchSplitArtifact({
    outDir: resolvedOutDir,
    candidateSha: resolvedSha,
    publisher,
    privateKey,
    publicKey,
    workbenchDistDir: resolve(workbenchDistDir),
  })

  const releaseIndex = {
    schemaVersion: SPLIT_SCHEMA_VERSION,
    version: SPLIT_RELEASE_VERSION,
    candidateSha: resolvedSha,
    publisher,
    publicKeyPem,
    artifacts: {
      'unigateway-cli': {
        id: cli.manifest.id,
        kind: cli.manifest.kind,
        version: cli.manifest.version,
        primaryDownload: true,
        dir: 'unigateway-cli',
        archive: 'unigateway-cli.tar.gz',
        archiveSha256: cli.archive.sha256,
        archiveSize: cli.archive.size,
        bundleDigest: cli.manifest.bundleDigest,
        compat: cli.manifest.compat,
      },
      'unigateway-ui': {
        id: ui.manifest.id,
        kind: ui.manifest.kind,
        version: ui.manifest.version,
        primaryDownload: false,
        dir: 'unigateway-ui',
        archive: 'unigateway-ui.tar.gz',
        archiveSha256: ui.archive.sha256,
        archiveSize: ui.archive.size,
        bundleDigest: ui.manifest.bundleDigest,
        compat: ui.manifest.compat,
      },
      'union-workbench': {
        id: workbench.manifest.id,
        kind: workbench.manifest.kind,
        version: workbench.manifest.version,
        primaryDownload: false,
        dir: 'union-workbench',
        archive: 'union-workbench.tar.gz',
        archiveSha256: workbench.archive.sha256,
        archiveSize: workbench.archive.size,
        bundleDigest: workbench.manifest.bundleDigest,
        compat: workbench.manifest.compat,
      },
    },
  }

  const releaseText = JSON.stringify(releaseIndex, null, 2) + '\n'
  const releaseBytes = Buffer.from(releaseText, 'utf8')
  const releaseSig = {
    schemaVersion: SPLIT_SCHEMA_VERSION,
    algorithm: 'ed25519',
    publisher,
    keyId: sha256Hex(publicKey.export({ type: 'spki', format: 'der' })),
    releaseSha256: sha256Hex(releaseBytes),
    payload: releaseText,
    signature: sign(null, releaseBytes, privateKey).toString('base64'),
  }
  writeFileSync(join(resolvedOutDir, 'split-release.json'), releaseBytes, { mode: 0o644 })
  writeFileSync(join(resolvedOutDir, 'split-release.sig.json'), JSON.stringify(releaseSig, null, 2) + '\n', {
    mode: 0o644,
  })

  const topSums = [
    `${sha256Hex(releaseBytes)}  split-release.json\n`,
    `${sha256Hex(readFileSync(join(resolvedOutDir, 'split-release.sig.json')))}  split-release.sig.json\n`,
    `${cli.archive.sha256}  unigateway-cli.tar.gz\n`,
    `${ui.archive.sha256}  unigateway-ui.tar.gz\n`,
    `${workbench.archive.sha256}  union-workbench.tar.gz\n`,
  ]
    .sort()
    .join('')
  writeFileSync(join(resolvedOutDir, 'SHA256SUMS'), topSums, { mode: 0o644 })

  return {
    outDir: resolvedOutDir,
    candidateSha: resolvedSha,
    publisher,
    publicKeyPem,
    releaseIndex,
    artifacts: { cli, ui, workbench },
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      'out-dir': { type: 'string' },
      'candidate-sha': { type: 'string' },
      publisher: { type: 'string', default: DEFAULT_PUBLISHER },
      'include-runtime': { type: 'boolean', default: false },
      'node-license': { type: 'string' },
      'dist-ui-dir': { type: 'string' },
      'workbench-dist-dir': { type: 'string' },
      rehearsal: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  })
  if (!values['out-dir']) {
    throw new Error('--out-dir DIR is required')
  }
  const signingKey = process.env.UNION_PUBLISHER_FILE ? readPublisher(process.env.UNION_PUBLISHER_FILE) : undefined
  const result = await packSplitRelease({
    outDir: values['out-dir'],
    candidateSha: values['candidate-sha'],
    publisher: values.publisher,
    signingKey,
    includeNodeRuntime: values['include-runtime'],
    nodeLicense: values['node-license'] ?? process.env.UNION_NODE_LICENSE,
    distUiDir: values['dist-ui-dir'] ?? DEFAULT_DIST_UI_DIR,
    workbenchDistDir: values['workbench-dist-dir'] ?? DEFAULT_WORKBENCH_DIST_DIR,
    rehearsal: values.rehearsal,
  })
  if (values.json) {
    console.log(JSON.stringify(result.releaseIndex, null, 2))
  } else {
    for (const [name, info] of Object.entries(result.releaseIndex.artifacts)) {
      console.log(`${name} (${info.id}@${info.version}) -> ${info.archive} sha256=${info.archiveSha256}`)
    }
  }
}
