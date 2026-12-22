#!/usr/bin/env node
/**
 * Wave 7 (#97) Isolated System Rehearsal Harness:
 * - Verifies single-host `union.union-2.1.0.vsix` candidate & v2.0.0 19-VSIX contrast
 * - Exercises Blank + 3 Legacy v2.0.0 configurations across:
 *   interrupt (fault injection + tampered backup negative test), retry,
 *   upgrade (separating legacy vs post-upgrade additions), full rollback,
 *   and re-upgrade back to 2.1.0
 * - Exercises Dual-Engine (`UniDataEngine` + `UniFlowEngine` + `UniGateway`)
 *   bidirectional transfer (selection, artifacts, preview confirmation,
 *   redelivery/retry, cancel, 409/CONFLICT detection, mid-flight disconnect
 *   degradation & bidirectional reconciliation)
 *
 * Strictly isolated inside temp/specified outDir; never touches real user
 * profiles, vaults, keychains, or host VS Code state.
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

import { createEngineHost } from '../../../packages/engine-host/dist/index.js'
import { startConsole } from '../../../packages/gateway-console/src/index.mjs'
import { createGateway, serveGateway } from '../../../packages/unigateway/src/index.mjs'
import { createFlowPlugin, flowManifest } from '../../../packages/uniflowengine/src/index.mjs'
import { createEngineKernels } from '../../../packages/uniengine/dist/kernels/index.js'
import { KernelDatasetStore } from '../../../packages/uniengine/dist/dataset/store.js'
import { ResourceIndex } from '../../../packages/uniengine/dist/storage/resourceIndex.js'
import { createStoragePlugin, storageManifest } from '../../../packages/uniengine/dist/storage/resourcePlugin.js'
import {
  createTransferPlugin,
  transferDelegations,
  transferFlows,
  transferManifest,
} from '../../../packages/uniengine/dist/abstract/transfer/index.js'
import { openUnique } from '../../../packages/uniengine/dist/abstract/unique/index.js'
import {
  createMindMapDocument,
  createMindMapNode,
  parseUmFile,
  serializeUmFile,
} from '../../../packages/unimap-engine/dist/index.js'
import { createFlowTickets } from '../../../deploy/activepieces/flow-tickets.mjs'
import { transferClient } from '../../../deploy/activepieces/transfer-client.mjs'
import { inspectSingleHostVsix } from '../../../vscode-union/scripts/build-vsix.mjs'
import { LocalDraft } from '../../../vscode-unimap/src/localDraft.ts'
import { backupLegacy, inventoryFiles } from '../../workflow/inspect-legacy-copy.mjs'
import {
  AGGREGATOR_EXTENSION_ID,
  DEFAULT_INVENTORY_PATH,
  TARGET_SINGLE_HOST_VERSION,
  applyMigrationDecision,
  assertSafeMigrationPlan,
  buildInventoryIndex,
  createSyntheticProfileFixture,
  detectUpgradeConflicts,
  loadV2Inventory,
  scanExtensionsEnvironment,
  simulateExtensionHostSession,
  snapshotProfileState,
} from '../single-host/migration-detector.mjs'
import {
  MockCredentialService,
  SubpluginIsolatedStorage,
  computeLegacyTypeDraftFilename,
  computeLegacyTypeScopeDigest,
  executeStateMigration,
  exportMigrationBundle,
  previewStateMigration,
  rollbackStateMigration,
} from '../single-host/state-migration.mjs'
import {
  buildSignedOfflineBundle,
  canonicalJson,
  deterministicUuid,
  sha256Hex,
} from '../upgrade-rehearsal/fixtures.mjs'
import {
  computeUpgradePlan,
  createBaselineBackup,
  preserveAndRollback,
  simulateUpgrade,
  verifyAndRestoreBackup,
} from '../upgrade-rehearsal/rollback.mjs'
import { compareStates, inventoryTree } from '../upgrade-rehearsal/verifier.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = resolve(HERE, '..', '..', '..')
export const DEFAULT_CANDIDATE_VSIX_PATH = join(
  REPO_ROOT,
  'vscode-union',
  'dist',
  'union.union-2.1.0.vsix',
)

export const PROFILE_KINDS = Object.freeze([
  'blank-fresh',
  'v2-legacy-minimal',
  'v2-legacy-full-18',
  'v2-legacy-custom-partial',
])

const ACTOR = Object.freeze({
  userId: 'rehearsal-user-97',
  workspaceId: 'ws-rehearsal-97',
  taskId: 'task-rehearsal-97',
})
const DRAFT_IDENTITY = 'unimap://rehearsal-97/document'

const ALL_18_TRIGGER_COMMANDS = Object.freeze([
  ['uniagents', 'uniagents.openDashboard'],
  ['unianki', 'unianki.refresh'],
  ['unichem', 'unichem.openWorkbench'],
  ['unidata', 'unidataset.refresh'],
  ['unidesign', 'unidesign.openStudio'],
  ['unidit', 'unidit.refreshVaultIndex'],
  ['uniidentity', 'uniidentity.openStudio'],
  ['unikeys', 'unikeys.openStudio'],
  ['unilab', 'unilab.openWorkbench'],
  ['unimanager', 'unimanager.openWorkbench'],
  ['unimap', 'unimap.open'],
  ['unimcp', 'uniconsole.open'],
  ['unioffice', 'unidoc.refreshOfficeWorkspace'],
  ['unipapers', 'unipapers.openPdfForAnnotation'],
  ['unisearch', 'unisearch.openBrowser'],
  ['uniskills', 'uniskills.openBrowser'],
  ['unistorage', 'unistorage.openWorkbench'],
  ['unitime', 'unitime.openWorkbench'],
])

function cmp(a, b) {
  if (a === b) return 0
  return a < b ? -1 : 1
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function findPython() {
  for (const cand of process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']) {
    try {
      execFileSync(cand, ['--version'], { stdio: 'ignore' })
      return cand
    } catch {
      // try next
    }
  }
  throw new Error('Python 3 is required to unpack and verify VSIX archives')
}

const REQUIRED_VSIX_NOTICES = Object.freeze([
  'notices/cordis-LICENSE.txt',
  'notices/cosmokit-LICENSE.txt',
  'notices/highlightjs-LICENSE.txt',
  'notices/katex-LICENSE.txt',
  'notices/kityminder-LICENSE.txt',
  'notices/onelook-union-root-LICENSE.txt',
  'notices/unidit-LICENSE.txt',
  'notices/unidoc-LICENSE.txt',
  'notices/unimcp-LICENSE.txt',
  'notices/unipapers-LICENSE.txt',
])

/**
 * Verify candidate `union.union-2.1.0.vsix` archive hygiene, checksums, and unpack
 * `extension/` cleanly into an isolated target directory.
 */
export function verifyAndUnpackCandidateVsix(vsixPath = DEFAULT_CANDIDATE_VSIX_PATH, unpackDir) {
  const absVsix = resolve(vsixPath)
  assert.equal(existsSync(absVsix), true, `Candidate VSIX not found: ${absVsix}`)
  const vsixSha256 = sha256File(absVsix)
  const vsixBytes = readFileSync(absVsix).length

  const shaSidecar = `${absVsix}.sha256`
  if (existsSync(shaSidecar)) {
    const line = readFileSync(shaSidecar, 'utf8').trim()
    assert.equal(line.split(/\s+/)[0], vsixSha256, 'Candidate VSIX .sha256 sidecar mismatch')
  }
  const sumsPath = join(dirname(absVsix), 'SHA256SUMS')
  if (existsSync(sumsPath)) {
    const sums = readFileSync(sumsPath, 'utf8')
    assert.equal(
      sums.includes(`${vsixSha256}  union.union-2.1.0.vsix`),
      true,
      'Candidate VSIX SHA256SUMS entry mismatch',
    )
  }

  const inspection = inspectSingleHostVsix(absVsix, TARGET_SINGLE_HOST_VERSION)
  assert.equal(inspection.moduleCount, 18)
  assert.equal(inspection.commands, 352)
  assert.equal(inspection.noticesCount, 10)

  mkdirSync(unpackDir, { recursive: true, mode: 0o700 })
  const py = findPython()
  execFileSync(
    py,
    [
      '-I',
      '-B',
      '-c',
      `
import pathlib, sys, zipfile
vsix_path, dst_root = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]).resolve()
with zipfile.ZipFile(vsix_path) as z:
    for info in z.infolist():
        if not info.filename.startswith('extension/') or info.is_dir():
            continue
        rel = pathlib.PurePosixPath(info.filename).relative_to('extension')
        assert not rel.is_absolute() and '..' not in rel.parts
        assert (info.external_attr >> 16) & 0o170000 != 0o120000
        out = (dst_root / rel).resolve()
        assert str(out).startswith(str(dst_root) + '/') or out == dst_root
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(z.read(info))
`,
      absVsix,
      unpackDir,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )

  for (const noticeRel of REQUIRED_VSIX_NOTICES) {
    assert.equal(
      existsSync(join(unpackDir, noticeRel)),
      true,
      `Missing bundled notice in unpacked VSIX: ${noticeRel}`,
    )
  }

  const packageManifest = JSON.parse(readFileSync(join(unpackDir, 'package.json'), 'utf8'))
  const manifestReport = JSON.parse(readFileSync(join(unpackDir, 'dist', 'manifest-report.json'), 'utf8'))
  assert.equal(packageManifest.unionHost?.kind, 'single-host')
  assert.equal(packageManifest.extensionPack, undefined)
  assert.equal(manifestReport.moduleRegistry.length, 18)

  return {
    vsixPath: absVsix,
    vsixSha256,
    vsixBytes,
    inspection,
    unpackDir,
    packageManifest,
    manifestReport,
  }
}

/**
 * Compile SingleHostKernel once per process into a temp directory so tests exercise
 * the exact kernel class against the unpacked candidate VSIX `dist/builtins/*.js`.
 */
export async function loadSingleHostKernelClass(scratchDir) {
  const req = createRequire(join(REPO_ROOT, 'package.json'))
  const esbuild = req('esbuild')
  const outFile = join(scratchDir, 'single-host-kernel.cjs')
  await esbuild.build({
    entryPoints: [join(REPO_ROOT, 'vscode-union', 'src', 'host', 'kernel.ts')],
    bundle: true,
    platform: 'node',
    target: 'node18',
    format: 'cjs',
    external: ['vscode'],
    alias: {
      '@uni/subplugin-sdk': join(REPO_ROOT, 'packages', 'subplugin-sdk', 'dist', 'index.js'),
      '@uni/gateway-client': join(REPO_ROOT, 'packages', 'gateway-client', 'dist', 'index.js'),
    },
    outfile: outFile,
    logLevel: 'silent',
  })
  const mod = await import(pathToFileURL(outFile).href)
  return mod.SingleHostKernel
}

function createKernelMockMemento(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    get(key, defaultValue) {
      return store.has(key) ? store.get(key) : defaultValue
    },
    async update(key, value) {
      if (value === undefined) store.delete(key)
      else store.set(key, value)
    },
  }
}

function createKernelMockAdapter({ extensionPath, globalStoragePath, workspaceDir, disabledIds = [] }) {
  const commands = new Map()
  const contexts = new Map()
  const duplicateCommands = []
  const workspaceState = createKernelMockMemento()
  const globalState = createKernelMockMemento()
  return {
    extensionId: 'union.union',
    version: TARGET_SINGLE_HOST_VERSION,
    extensionPath,
    globalStoragePath,
    workspaceState,
    globalState,
    workspaceFolders: workspaceDir
      ? [{ name: 'ws-97', uri: { fsPath: workspaceDir, toString: () => pathToFileURL(workspaceDir).href } }]
      : [],
    textDocuments: [],
    activeTextEditor: undefined,
    extensionsAll: [
      { id: 'union.union', isActive: true, packageJSON: { version: TARGET_SINGLE_HOST_VERSION } },
      ...disabledIds.map(id => ({ id, isActive: false, packageJSON: { version: '2.0.0' } })),
    ],
    commands,
    contexts,
    duplicateCommands,
    registerCommand(id, handler) {
      if (commands.has(id)) duplicateCommands.push(id)
      commands.set(id, handler)
      return { dispose: () => commands.delete(id) }
    },
    async executeCommand(id, ...args) {
      if (id === 'setContext') {
        contexts.set(String(args[0]), args[1])
        return undefined
      }
      if (id === 'vscode.openWith') return undefined
      const fn = commands.get(id)
      if (!fn) throw new Error(`Command not found: ${id}`)
      return fn(...args)
    },
    registerWebviewViewProvider() {
      return { dispose: () => {} }
    },
    registerTreeDataProvider() {
      return { dispose: () => {} }
    },
    createTreeView() {
      return {
        visible: false,
        onDidChangeVisibility: () => ({ dispose: () => {} }),
        dispose: () => {},
      }
    },
    registerCustomEditorProvider() {
      return { dispose: () => {} }
    },
    createWebviewPanel(viewType, title) {
      const listeners = []
      const receivers = new Set()
      return {
        viewType,
        title,
        webview: {
          html: '', options: {},
          onDidReceiveMessage(listener) {
            receivers.add(listener)
            return { dispose: () => receivers.delete(listener) }
          },
          async postMessage() { return true },
        },
        onDidDispose(fn) {
          listeners.push(fn)
          return { dispose: () => {} }
        },
        dispose() {
          for (const l of listeners) l()
        },
      }
    },
    onDidOpenTextDocument: () => ({ dispose: () => {} }),
    onDidChangeActiveTextEditor: () => ({ dispose: () => {} }),
    onDidChangeWorkspaceFolders: () => ({ dispose: () => {} }),
    showInformationMessage: async () => undefined,
    showWarningMessage: async () => undefined,
    showErrorMessage: async () => undefined,
  }
}

const pin = (id, revision = 'r1') => ({ workspace: ACTOR.workspaceId, id, revision })
const refVal = target => ({ v: 1, kind: 'ref', target, selection: { kind: 'object' } })
const textVal = value => ({ v: 1, kind: 'value', type: 'text', value })
const revisionText = revision => (revision === 'r1' ? 'before-v2' : 'after-v2.1')
const STUDY_COLS = [
  { id: 'a', name: 'ref' },
  { id: 'b', name: 'plain' },
]

function buildStudyTable(revision) {
  const rows = [
    { id: 'first', cells: { a: refVal(pin('source', revision)), b: '007' } },
    { id: 'second', cells: { b: 'hidden-annotation' } },
  ]
  const old = revision === 'r1'
  return {
    id: 'study',
    name: 'StudyTable',
    columns: old ? STUDY_COLS : [...STUDY_COLS].reverse(),
    rows: old ? rows : [...rows].reverse(),
  }
}

function composeStudyGraph(graph, revision) {
  const expectedHead = revision === 'r1' ? null : 'r1'
  const target = pin('source', revision)
  graph.compose([
    { pin: target, expectedHead, content: textVal(revisionText(revision)) },
    {
      pin: pin('record', revision),
      expectedHead,
      content: {
        v: 1,
        kind: 'record',
        schema: pin('pair'),
        fields: ['left', 'right'].map((roleId, order) => ({
          occurrenceId: `v${order}`,
          roleId,
          order,
          input: refVal(target),
        })),
      },
    },
  ])
}

function assertStudyGraph(graph, revision) {
  const target = pin('source', revision)
  const fields = graph.read(pin('record', revision)).fields
  assert.deepEqual(
    fields.map(f => f.input),
    [refVal(target), refVal(target)],
  )
  assert.deepEqual(
    graph.usesOf(target).map(u => u.role).sort(),
    ['left', 'right'],
  )
  assert.deepEqual(graph.read(target), textVal(revisionText(revision)))
}

function openWorkspaceRuntimes(profileDir) {
  const vaultRoot = join(profileDir, 'workspace')
  const kernels = createEngineKernels({
    vaultRoot,
    dbPath: join(vaultRoot, '.unimap', 'kernels.db'),
  })
  const store = new KernelDatasetStore(kernels)
  const draft = new LocalDraft(join(profileDir, 'user-data', 'User', 'globalStorage', 'union.unimap'), DRAFT_IDENTITY)
  return { kernels, graph: kernels.pointer.typed, store, draft }
}

function seedInstalledRuntimeSqlite(gatewayStateDir, version = '2.0.0', includePrevious = false) {
  const pkgRoot = join(gatewayStateDir, 'packages')
  const objectsDir = join(pkgRoot, 'objects')
  mkdirSync(objectsDir, { recursive: true, mode: 0o700 })
  const signed = buildSignedOfflineBundle({ scenario: includePrevious ? 'dual-engine' : 'existing-workspace-data' })
  const rows = []
  for (const engineId of ['unidataengine', 'uniflowengine']) {
    const pkg = signed.packages.find(p => p.manifest.id === engineId)
    const slot = deterministicUuid(`97:${engineId}:${version}`)
    const slotDir = join(objectsDir, slot)
    mkdirSync(slotDir, { recursive: true, mode: 0o700 })
    for (const desc of pkg.files) {
      const target = join(slotDir, desc.path)
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
      writeFileSync(target, Buffer.from(signed.files[desc.sha256], 'base64'), {
        mode: desc.executable ? 0o700 : 0o600,
      })
    }
    const row = {
      manifest: { ...pkg.manifest, version },
      publisher: signed.signingKey.publisher,
      slot,
      files: pkg.files,
      pinned: false,
    }
    if (includePrevious && engineId === 'unidataengine') {
      row.previous = {
        manifest: { ...pkg.manifest, version: '1.99.0' },
        publisher: signed.signingKey.publisher,
        slot: deterministicUuid(`97:${engineId}:1.99.0`),
        files: pkg.files,
      }
    }
    rows.push(row)
  }
  const dbPath = join(pkgRoot, 'installed.sqlite')
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('CREATE TABLE IF NOT EXISTS registry (id INTEGER PRIMARY KEY CHECK (id = 1), generation INTEGER NOT NULL, packages TEXT NOT NULL)')
    db.prepare('INSERT INTO registry (id, generation, packages) VALUES (1, 1, ?)').run(JSON.stringify(rows))
  } finally {
    db.close()
  }
  return dbPath
}

function readInstalledRuntimeVersions(gatewayStateDir) {
  const dbPath = join(gatewayStateDir, 'packages', 'installed.sqlite')
  if (!existsSync(dbPath)) return null
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const row = db.prepare('SELECT generation, packages FROM registry WHERE id = 1').get()
    const pkgs = JSON.parse(row.packages)
    return {
      generation: row.generation,
      engines: Object.fromEntries(pkgs.map(p => [p.manifest.id, { version: p.manifest.version, hasPrevious: Boolean(p.previous) }])),
    }
  } finally {
    db.close()
  }
}

function upgradeInstalledRuntimeSqlite(gatewayStateDir, targetVersion = TARGET_SINGLE_HOST_VERSION) {
  const dbPath = join(gatewayStateDir, 'packages', 'installed.sqlite')
  if (!existsSync(dbPath)) return null
  const db = new DatabaseSync(dbPath)
  try {
    const row = db.prepare('SELECT generation, packages FROM registry WHERE id = 1').get()
    const pkgs = JSON.parse(row.packages)
    const next = pkgs.map(entry => ({
      ...entry,
      manifest: { ...entry.manifest, version: targetVersion },
      previous: { ...entry, previous: undefined },
    }))
    db.prepare('UPDATE registry SET generation = generation + 1, packages = ? WHERE id = 1').run(JSON.stringify(next))
  } finally {
    db.close()
  }
  return readInstalledRuntimeVersions(gatewayStateDir)
}

/**
 * Seed one of the 4 isolated profile configurations:
 * - `blank-fresh`
 * - `v2-legacy-minimal`
 * - `v2-legacy-full-18`
 * - `v2-legacy-custom-partial`
 */
export async function seedProfileConfiguration(profileDir, profileKind, inventory = loadV2Inventory(DEFAULT_INVENTORY_PATH)) {
  if (!PROFILE_KINDS.includes(profileKind)) {
    throw new Error(`Unknown profileKind: ${profileKind}`)
  }
  mkdirSync(profileDir, { recursive: true, mode: 0o700 })
  const workspaceDir = join(profileDir, 'workspace')
  const productsDir = join(profileDir, 'products')
  const xdgConfigDir = join(profileDir, 'xdg-config')
  const gatewayStateDir = join(profileDir, 'gateway-state')
  mkdirSync(workspaceDir, { recursive: true, mode: 0o700 })
  mkdirSync(productsDir, { recursive: true, mode: 0o700 })
  mkdirSync(xdgConfigDir, { recursive: true, mode: 0o700 })

  let fixture
  let hasWorkspaceKernels = false
  let hasRuntimeRegistry = false
  let explicitBundle = null
  let expectedDisabledModules = []
  let expectedInstalledModules = 0

  if (profileKind === 'blank-fresh') {
    fixture = await createSyntheticProfileFixture(profileDir, {
      preset: 'blank',
      thirdPartyExtensions: [],
      inventory,
    })
    writeFileSync(join(workspaceDir, 'README.md'), 'Blank fresh workspace\n', 'utf8')
  } else if (profileKind === 'v2-legacy-minimal') {
    expectedDisabledModules = ['unidit', 'uniidentity']
    expectedInstalledModules = 13
    fixture = await createSyntheticProfileFixture(profileDir, {
      preset: '13+1',
      disabledModules: ['unidit'],
      thirdPartyExtensions: [
        { id: 'ms-python.python', version: '2025.0.0', enabled: true },
        { id: 'esbenp.prettier-vscode', version: '11.0.0', enabled: false },
      ],
      inventory,
    })
    writeFileSync(
      join(fixture.userDataDir, 'User', 'settings.json'),
      JSON.stringify(
        {
          'unimap.serverUrl': 'http://127.0.0.1:48001',
          'unistorage.serverUrl': 'http://127.0.0.1:48001',
          'unidataset.autoSync': false,
        },
        null,
        2,
      ) + '\n',
      'utf8',
    )
    writeFileSync(
      join(fixture.userDataDir, 'User', 'keybindings.json'),
      JSON.stringify([{ key: 'ctrl+k', command: 'workbench.action.showCommands' }], null, 2) + '\n',
      'utf8',
    )
    writeFileSync(join(fixture.userDataDir, 'User', 'keybindings.json.unikeys-bak'), '[]\n', 'utf8')
    writeFileSync(join(workspaceDir, 'source.md'), 'Minimal v2 source\r\n', 'utf8')
  } else if (profileKind === 'v2-legacy-full-18') {
    expectedDisabledModules = ['unichem']
    expectedInstalledModules = 18
    hasWorkspaceKernels = true
    hasRuntimeRegistry = true
    fixture = await createSyntheticProfileFixture(profileDir, {
      preset: '18+1',
      disabledModules: ['unichem'],
      thirdPartyExtensions: [
        { id: 'ms-python.python', version: '2025.0.0', enabled: true },
        { id: 'esbenp.prettier-vscode', version: '11.0.0', enabled: false },
      ],
      inventory,
    })
    writeFileSync(
      join(fixture.userDataDir, 'User', 'settings.json'),
      JSON.stringify(
        {
          'unimap.serverUrl': 'http://127.0.0.1:48100',
          'unimap.serverToken': 'sk-legacy-token-97-secret',
          'unistorage.serverUrl': 'http://127.0.0.1:48100',
          'unidataset.autoSync': false,
          'unidoc.libreofficeBackend': 'off',
        },
        null,
        2,
      ) + '\n',
      'utf8',
    )
    writeFileSync(
      join(fixture.userDataDir, 'User', 'keybindings.json'),
      JSON.stringify(
        [
          { key: 'ctrl+shift+p', command: 'workbench.action.showCommands' },
          { key: 'alt+u', command: 'unikeys.leader', _unikeys: true },
        ],
        null,
        2,
      ) + '\n',
      'utf8',
    )
    writeFileSync(join(fixture.userDataDir, 'User', 'keybindings.json.unikeys-bak'), '[{"key":"ctrl+shift+p","command":"workbench.action.showCommands"}]\n', 'utf8')
    mkdirSync(join(workspaceDir, '.unimap'), { recursive: true, mode: 0o700 })
    writeFileSync(join(workspaceDir, '.unimap', 'shortcuts.json'), JSON.stringify({ leader: 'alt+u' }) + '\n', 'utf8')
    writeFileSync(join(workspaceDir, '.unimap', 'unikeys.json'), JSON.stringify({ hintMode: 'labels' }) + '\n', 'utf8')
    mkdirSync(join(xdgConfigDir, 'unimap'), { recursive: true, mode: 0o700 })
    writeFileSync(join(xdgConfigDir, 'unimap', 'unikeys.json'), JSON.stringify({ globalProfile: 'v2' }) + '\n', 'utf8')

    // Real TypedGraph, KernelDatasetStore, LocalDraft, type-drafts-v1, .um, and CRLF .md
    const rt = openWorkspaceRuntimes(profileDir)
    try {
      composeStudyGraph(rt.graph, 'r1')
      rt.store.save('tables', 'study', buildStudyTable('r1'))
      rt.draft.write({ base: 'document.um', content: 'pending-r1-full' })
    } finally {
      rt.kernels.dispose()
    }
    // Seed a type-drafts-v1 file aligned with state-migration.mjs schema
    const scopeHash = computeLegacyTypeScopeDigest('http://127.0.0.1:48100', workspaceDir)
    const typeDraftDir = join(fixture.userDataDir, 'User', 'globalStorage', 'union.unimap', 'type-drafts-v1', scopeHash)
    mkdirSync(typeDraftDir, { recursive: true, mode: 0o700 })
    writeFileSync(
      join(typeDraftDir, computeLegacyTypeDraftFilename('crystal-type-97')),
      JSON.stringify({
        typeId: 'crystal-type-97',
        version: 1,
        revision: 'r1',
        fields: { lattice: '3.905' },
      }) + '\n',
      'utf8',
    )

    const map = createMindMapDocument({ root: createMindMapNode({ text: 'v2-full-baseline' }) })
    const rawUm = serializeUmFile(map, { format: 'json', app: 'OneLook' })
    writeFileSync(join(workspaceDir, 'document.um'), rawUm, 'utf8')
    writeFileSync(join(productsDir, 'old.um'), rawUm, 'utf8')
    writeFileSync(join(workspaceDir, 'source.md'), '旧版全量原稿\r\n\r\n', 'utf8')

    seedInstalledRuntimeSqlite(gatewayStateDir, '2.0.0', false)

    const credSvc = new MockCredentialService()
    credSvc.storeSecret({ userId: ACTOR.userId, workspaceId: ACTOR.workspaceId, moduleId: 'uniagents' }, 'uniagents.apiKey.default', 'sk-secret-provider-97')
    const rawBundle = exportMigrationBundle({
      userId: ACTOR.userId,
      workspaceId: ACTOR.workspaceId,
      credentialService: credSvc,
      mementos: [
        { moduleId: 'unitime', stateKind: 'workspaceState', key: 'unitime.timeZone', value: 'Asia/Shanghai' },
        { moduleId: 'uniidentity', stateKind: 'globalState', key: 'uniidentity.localMounts', value: ['/sandbox/identities'] },
      ],
      drafts: [
        { moduleId: 'unimap', documentPath: join(workspaceDir, 'notes', 'draft-a.um'), version: 'r1', content: 'explicit-draft-a' },
      ],
      settings: { 'unimap.serverToken': 'sk-legacy-token-97-secret' },
    })
    explicitBundle = {
      ...rawBundle,
      reauthDescriptors: (rawBundle.reauthDescriptors || []).map(d => ({
        ...d,
        moduleId: d.moduleId || d.scope?.moduleId,
      })),
    }
  } else {
    // v2-legacy-custom-partial: 17+1 (no unidata), union.unimaterials alias, SQLite state.vscdb,
    // custom ports, residuals (.obsolete / unregistered / corrupt), and interrupted partial journal
    expectedDisabledModules = ['unichem', 'unidata']
    expectedInstalledModules = 17
    hasWorkspaceKernels = true
    hasRuntimeRegistry = true
    fixture = await createSyntheticProfileFixture(profileDir, {
      preset: '17+1-no-unidata',
      workspaceDisabledModules: ['unichem'],
      useUnimaterialsAlias: true,
      useSqliteState: true,
      residualDirs: [
        { folderName: 'union.unidata-0.3.2', kind: 'obsolete', name: 'unidata', version: '0.3.2' },
        { folderName: 'vscode-unicards', kind: 'unregistered', name: 'unianki', version: '0.5.2' },
        { folderName: 'union.corrupt-dir', kind: 'corrupt' },
      ],
      thirdPartyExtensions: [
        { id: 'ms-python.python', version: '2025.0.0', enabled: true },
        { id: 'esbenp.prettier-vscode', version: '11.0.0', enabled: false },
      ],
      inventory,
    })
    writeFileSync(
      join(fixture.userDataDir, 'User', 'settings.json'),
      JSON.stringify(
        {
          'unimap.serverUrl': 'http://127.0.0.1:49123',
          'unistorage.serverUrl': 'http://127.0.0.1:49124',
          'unidataset.serverUrl': 'http://127.0.0.1:49124',
          'unidataset.autoSync': true,
        },
        null,
        2,
      ) + '\n',
      'utf8',
    )
    writeFileSync(
      join(fixture.userDataDir, 'User', 'keybindings.json'),
      JSON.stringify([{ key: 'ctrl+shift+9', command: 'workbench.action.quickOpen' }], null, 2) + '\n',
      'utf8',
    )
    const rt = openWorkspaceRuntimes(profileDir)
    try {
      composeStudyGraph(rt.graph, 'r1')
      rt.store.save('tables', 'study', buildStudyTable('r1'))
      rt.draft.write({ base: 'document.um', content: 'pending-r1-custom' })
    } finally {
      rt.kernels.dispose()
    }
    const map = createMindMapDocument({ root: createMindMapNode({ text: 'v2-custom-baseline' }) })
    const rawUm = serializeUmFile(map, { format: 'json', app: 'OneLook' })
    writeFileSync(join(workspaceDir, 'document.um'), rawUm, 'utf8')
    writeFileSync(join(productsDir, 'old.um'), rawUm, 'utf8')
    writeFileSync(join(workspaceDir, 'source.md'), '定制端口与混合覆盖\r\n\r\n', 'utf8')
    seedInstalledRuntimeSqlite(gatewayStateDir, '2.0.0', true)
  }

  return {
    profileKind,
    profileDir,
    extensionsDir: fixture.extensionsDir,
    userDataDir: fixture.userDataDir,
    workspaceStorageDir: fixture.workspaceStorageDir,
    workspaceDir,
    productsDir,
    xdgConfigDir,
    gatewayStateDir,
    hasWorkspaceKernels,
    hasRuntimeRegistry,
    explicitBundle,
    expectedDisabledModules,
    expectedInstalledModules,
  }
}

/**
 * Install the unpacked candidate VSIX into a profile's `--extensions-dir` and apply
 * single-host upgrade (disabling conflicting legacy extensions without uninstalling them
 * or modifying third-party extensions).
 */
async function applyRealVsixUpgradeToProfile({
  profileKind,
  extensionsDir,
  userDataDir,
  workspaceStorageDir,
  vsixInfo,
  decision = 'confirm-and-disable-old',
  inventory,
}) {
  const index = buildInventoryIndex(inventory)
  const userModuleOverrides =
    profileKind === 'blank-fresh'
      ? Object.fromEntries(index.functionalPackages.map(p => [p.moduleId, true]))
      : null
  const res = await applyMigrationDecision({
    extensionsDir,
    userDataDir,
    workspaceStorageDir,
    decision,
    userModuleOverrides,
    inventory,
  })
  // Replace synthetic extension placeholder folder with actual unpacked candidate VSIX payload
  const hostFolder = join(extensionsDir, `${AGGREGATOR_EXTENSION_ID}-${TARGET_SINGLE_HOST_VERSION}`)
  rmSync(hostFolder, { recursive: true, force: true })
  cpSync(vsixInfo.unpackDir, hostFolder, { recursive: true })
  return res
}

/**
 * Boot SingleHostKernel against the installed `union.union-2.1.0` folder in `extensionsDir`
 * and verify empty-startup isolation, 0 startup SecretStorage probes, disabled choice
 * enforcement, and lazy activation of enabled modules.
 */
async function verifySingleHostKernelOnProfile({
  KernelClass,
  extensionsDir,
  userDataDir,
  workspaceDir,
  disabledModuleIds = [],
  enabledSampleModules = ['unimap', 'uniidentity'],
}) {
  const hostFolder = join(extensionsDir, `${AGGREGATOR_EXTENSION_ID}-${TARGET_SINGLE_HOST_VERSION}`)
  const packageManifest = JSON.parse(readFileSync(join(hostFolder, 'package.json'), 'utf8'))
  const manifestReport = JSON.parse(readFileSync(join(hostFolder, 'dist', 'manifest-report.json'), 'utf8'))
  const adapter = createKernelMockAdapter({
    extensionPath: hostFolder,
    globalStoragePath: join(userDataDir, 'User', 'globalStorage', 'union.union'),
    workspaceDir,
    disabledIds: disabledModuleIds.map(m => `union.${m}`),
  })
  const kernel = new KernelClass({
    adapter,
    manifestReport,
    packageManifest,
    builtinBaseDir: join(hostFolder, 'dist'),
  })
  await kernel.start()
  try {
    assert.deepEqual(adapter.duplicateCommands, [])
    const startDiag = kernel.getDiagnostics()
    assert.deepEqual(startDiag.activatedModules, [])
    assert.equal(startDiag.totalLoadCount, 0)
    assert.equal(startDiag.startupSecretProbeCount, 0)
    assert.equal(startDiag.registeredModules.length, 18)

    for (const modId of disabledModuleIds) {
      await kernel.setModuleEnabled(modId, false)
      assert.equal(kernel.isModuleEnabled(modId), false)
      const cmdPair = ALL_18_TRIGGER_COMMANDS.find(([id]) => id === modId)
      if (cmdPair) {
        const reply = await adapter.executeCommand(cmdPair[1])
        assert.equal(kernel.getLoadStats(modId).loadCount, 0)
        assert.equal(kernel.isModuleActive(modId), false)
        if (modId === 'unidata' && kernel.isModuleEnabled('unistorage')) {
          // Shared `unidataset.*` commands fall back to `unistorage` when `unidata` is disabled (#86 / Gate 2 Track A).
          assert.equal(reply.ok, true)
          assert.equal(reply.moduleId, 'unistorage')
        } else {
          assert.equal(reply.ok, false)
          assert.equal(reply.reason, 'MODULE_DISABLED')
        }
      }
    }

    const activated = []
    for (const modId of enabledSampleModules) {
      if (disabledModuleIds.includes(modId)) continue
      const cmdPair = ALL_18_TRIGGER_COMMANDS.find(([id]) => id === modId)
      assert.ok(cmdPair)
      const reply = await adapter.executeCommand(cmdPair[1])
      assert.equal(reply.ok, true, `Failed lazy trigger for ${modId}: ${JSON.stringify(reply)}`)
      assert.equal(kernel.isModuleActive(modId), true)
      activated.push(modId)
    }

    return {
      registeredModules: startDiag.registeredModules.length,
      startupLoadedCount: startDiag.totalLoadCount,
      startupSecretProbeCount: startDiag.startupSecretProbeCount,
      enforcedDisabledModules: disabledModuleIds,
      activatedSampleModules: activated,
    }
  } finally {
    await kernel.dispose()
  }
}

/**
 * Run full isolated lifecycle for one profile configuration:
 * baseline -> scan/conflict/abort -> interrupt & tampered-backup negative checks ->
 * retry -> upgrade (separate legacy vs post-upgrade data) -> full rollback -> re-upgrade.
 */
export async function rehearseProfileLifecycle(
  profileKind,
  { outDir, vsixInfo, KernelClass, inventory = loadV2Inventory(DEFAULT_INVENTORY_PATH) },
) {
  await mkdir(outDir, { mode: 0o700, recursive: true })
  const root = await realpath(outDir)
  const at = name => join(root, name)

  // 1. Seed original profile + verify baseline inventory & backup
  const origMeta = await seedProfileConfiguration(at('original'), profileKind, inventory)
  const originalInv = await inventoryTree(at('original'))
  const originalFiles = await inventoryFiles(at('original'))
  const backup = await createBaselineBackup(at('original'), at('baseline'))
  await backupLegacy(at('original'), at('baseline-legacy-copy'))

  // Contrast: v2.0.0 extension count vs 2.1.0 single-host VSIX
  const scanOriginal = await scanExtensionsEnvironment({
    extensionsDir: origMeta.extensionsDir,
    userDataDir: origMeta.userDataDir,
    workspaceStorageDir: origMeta.workspaceStorageDir,
    inventory,
  })
  const planOriginal = detectUpgradeConflicts(scanOriginal, { inventory })
  assertSafeMigrationPlan(planOriginal, scanOriginal)

  // Guarded vs unguarded coexistence simulation on legacy profiles
  let coexistenceCheck = { legacyCountBefore: scanOriginal.summary.installedLegacyCount, guardedOk: true, unguardedCollisions: 0 }
  if (profileKind !== 'blank-fresh') {
    const preCoexScan = {
      ...scanOriginal,
      unionHost: {
        extensionId: AGGREGATOR_EXTENSION_ID,
        version: TARGET_SINGLE_HOST_VERSION,
        folderName: `${AGGREGATOR_EXTENSION_ID}-${TARGET_SINGLE_HOST_VERSION}`,
        enabled: true,
        hostKind: 'single-host',
        extensionPack: [],
        contributions: scanOriginal.unionHost?.contributions || { commands: [], customEditors: [] },
      },
    }
    const unguarded = simulateExtensionHostSession(preCoexScan, planOriginal, { guarded: false, inventory })
    const guarded = simulateExtensionHostSession(preCoexScan, planOriginal, { guarded: true, inventory })
    assert.equal(guarded.ok, true)
    assert.equal(guarded.hasDualWriteback, false)
    assert.ok(unguarded.errors.length > 0, 'Unguarded coexistence negative control must detect collisions')
    coexistenceCheck = {
      legacyCountBefore: scanOriginal.summary.installedLegacyCount,
      guardedOk: guarded.ok,
      guardedWarnings: guarded.warnings.length,
      unguardedCollisions: unguarded.errors.length,
    }
  }

  // 2. Abort check on candidate copy (must produce zero side effects)
  await verifyAndRestoreBackup(backup.backupDir, at('abort-check'), originalInv)
  const snapBeforeAbort = snapshotProfileState(join(at('abort-check'), 'extensions'), join(at('abort-check'), 'user-data'))
  const abortRes = await applyMigrationDecision({
    extensionsDir: join(at('abort-check'), 'extensions'),
    userDataDir: join(at('abort-check'), 'user-data'),
    workspaceStorageDir: join(at('abort-check'), 'user-data', 'User', 'workspaceStorage', 'ws-isolated'),
    decision: 'abort',
    inventory,
  })
  assert.equal(abortRes.changed, false)
  assert.deepEqual(
    snapshotProfileState(join(at('abort-check'), 'extensions'), join(at('abort-check'), 'user-data')),
    snapBeforeAbort,
  )

  // 3. Negative Tests: tampered backup rejection, non-reversible overwrite rejection, unconfirmed upgrade rejection
  cpSync(backup.backupDir, at('tampered-backup'), { recursive: true })
  const firstBackupFile = originalInv.files[0].path
  writeFileSync(join(at('tampered-backup'), 'snapshot', firstBackupFile), 'TAMPERED_BYTES', 'utf8')
  await assert.rejects(
    verifyAndRestoreBackup(at('tampered-backup'), at('should-never-exist'), originalInv),
    /BACKUP_MISMATCH|BASELINE_MISMATCH/,
  )
  assert.equal(existsSync(at('should-never-exist')), false)

  await assert.rejects(
    verifyAndRestoreBackup(backup.backupDir, at('original'), originalInv),
    /NON_REVERSIBLE_OVERWRITE_REJECTED|EEXIST/,
  )

  const samplePlan = computeUpgradePlan({
    scenario: origMeta.hasWorkspaceKernels ? 'existing-workspace-data' : 'blank-machine',
    baselineManifest: { baselineTag: 'v2.0.0' },
    splitPackages: ['union.union-2.1.0'],
  })
  await assert.rejects(
    simulateUpgrade({
      baselineBackupDir: backup.backupDir,
      candidateDir: at('unconfirmed-upgrade'),
      expectedBaselineInventory: originalInv,
      plan: samplePlan,
      confirmPlanDigest: null,
    }),
    /CONFIRMATION_REQUIRED/,
  )

  // 4. Candidate workspace: INTERRUPT mid-migration -> RETRY -> UPGRADE
  await verifyAndRestoreBackup(backup.backupDir, at('candidate'), originalInv)
  const candidateStateRoot = at('candidate-state')
  const candidateTargetUserData = join(at('candidate'), 'user-data')
  const migrationOpts = {
    userId: ACTOR.userId,
    workspaceId: ACTOR.workspaceId,
    legacyUserDataDir: profileKind === 'blank-fresh' ? null : join(at('candidate'), 'user-data'),
    workspaceDir: join(at('candidate'), 'workspace'),
    xdgConfigDir: join(at('candidate'), 'xdg-config'),
    targetUserDataDir: candidateTargetUserData,
    targetStateRoot: candidateStateRoot,
    explicitExportBundle: origMeta.explicitBundle,
  }

  // Pre-seed interrupted partial state for `v2-legacy-custom-partial` and inject mid-write crash for ALL non-blank profiles
  const preview = previewStateMigration(migrationOpts)
  if (profileKind === 'v2-legacy-custom-partial') {
    const partialMigDir = join(candidateStateRoot, 'migrations', preview.planId)
    mkdirSync(partialMigDir, { recursive: true, mode: 0o700 })
    writeFileSync(join(partialMigDir, '.tmp-97-stale-partial'), '{"partial":true}', 'utf8')
  }

  let interrupted = false
  if (preview.items.length > 0) {
    assert.throws(
      () =>
        executeStateMigration({
          ...migrationOpts,
          faultInjector: (_stage, _item, idx) => {
            if (idx === Math.min(1, preview.items.length - 1)) {
              const crashTmp = join(candidateStateRoot, 'migrations', preview.planId, '.tmp-crash-leftover')
              writeFileSync(crashTmp, 'incomplete', 'utf8')
              throw new Error('SIMULATED_MID_MIGRATION_CRASH')
            }
          },
        }),
      /SIMULATED_MID_MIGRATION_CRASH/,
    )
    interrupted = true
    const partialJournal = JSON.parse(
      readFileSync(join(candidateStateRoot, 'migrations', preview.planId, 'journal.json'), 'utf8'),
    )
    assert.equal(partialJournal.status, 'in-progress')
  }

  // Retry cleanly -> recovers from crash, cleans .tmp-*, completes idempotently
  const credSvc = new MockCredentialService()
  const migrationRetry = executeStateMigration({ ...migrationOpts, credentialService: credSvc })
  assert.equal(migrationRetry.status, 'verified')
  assert.equal(migrationRetry.startupKeychainProbed, false)
  assert.equal(credSvc.startupProbeCount, 0)
  const migFilesAfterRetry = readdirSync(join(candidateStateRoot, 'migrations', preview.planId))
  assert.equal(migFilesAfterRetry.some(f => f.startsWith('.tmp-')), false, 'Stale .tmp files must be cleaned on retry')

  // Verify zero plaintext secret leakage in state migration outputs
  if (profileKind === 'v2-legacy-full-18') {
    const migStorage = new SubpluginIsolatedStorage(candidateStateRoot)
    for (const file of readdirSync(candidateStateRoot, { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue
      const text = readFileSync(join(file.parentPath, file.name), 'utf8')
      assert.equal(text.includes('sk-legacy-token-97-secret'), false)
      assert.equal(text.includes('sk-secret-provider-97'), false)
    }
    const migratedEntries = migStorage.listEntries(
      { userId: ACTOR.userId, workspaceId: ACTOR.workspaceId, moduleId: 'unimap' },
      'migrated',
    )
    assert.ok(migratedEntries.length >= 2, 'Expected recovery-v1 and type-drafts-v1 drafts migrated')
  }

  // Apply VSIX upgrade in candidate
  const vsixUpgrade = await applyRealVsixUpgradeToProfile({
    profileKind,
    extensionsDir: join(at('candidate'), 'extensions'),
    userDataDir: join(at('candidate'), 'user-data'),
    workspaceStorageDir: join(at('candidate'), 'user-data', 'User', 'workspaceStorage', 'ws-isolated'),
    vsixInfo,
    decision: 'confirm-and-disable-old',
    inventory,
  })
  assert.equal(vsixUpgrade.afterScan.topology, 'single-host-clean')
  // Third-party extensions preserved byte-for-byte in registry & status
  assert.deepEqual(vsixUpgrade.afterScan.otherExtensions, scanOriginal.otherExtensions)

  // Verify real SingleHostKernel boots against the unpacked candidate VSIX inside candidate/extensions
  const enabledSampleModules =
    profileKind === 'blank-fresh'
      ? ['unimap', 'uniidentity', 'unichem']
      : profileKind === 'v2-legacy-minimal'
        ? ['unimap', 'unistorage']
        : ['unimap', 'uniidentity']
  const kernelCheck = await verifySingleHostKernelOnProfile({
    KernelClass,
    extensionsDir: join(at('candidate'), 'extensions'),
    userDataDir: join(at('candidate'), 'user-data'),
    workspaceDir: join(at('candidate'), 'workspace'),
    disabledModuleIds: origMeta.expectedDisabledModules,
    enabledSampleModules,
  })

  // Perform post-upgrade 2.1.0 additions inside candidate/ (kept strictly separate from baseline/)
  let tensorRefs = null
  if (origMeta.hasWorkspaceKernels) {
    const rt = openWorkspaceRuntimes(at('candidate'))
    try {
      assertStudyGraph(rt.graph, 'r1')
      const t1 = rt.store.tensors.read('study')
      const elId = t1.at(0, 0).id
      tensorRefs = [t1.ref(elId, 'pinned'), t1.ref(elId, 'live')]
      composeStudyGraph(rt.graph, 'r2')
      rt.store.save('tables', 'study', buildStudyTable('r2'))
      rt.draft.write({ base: 'document.um', content: 'pending-r2-post-upgrade' })

      assertStudyGraph(rt.graph, 'r1')
      assertStudyGraph(rt.graph, 'r2')
      assert.equal(rt.store.tensors.resolve(tensorRefs[0]).revision, 1)
      assert.equal(rt.store.tensors.resolve(tensorRefs[1]).revision, 2)
      assert.throws(() => rt.store.restoreTable('study', 1, 1), /STALE/)
      assert.equal(rt.kernels.db.sqlQuery('PRAGMA quick_check')[0].quick_check, 'ok')
      assert.equal(rt.kernels.db.sqlQuery('PRAGMA foreign_key_check').length, 0)
    } finally {
      rt.kernels.dispose()
    }
  }
  if (origMeta.hasRuntimeRegistry) {
    const upgradedRuntime = upgradeInstalledRuntimeSqlite(join(at('candidate'), 'gateway-state'), TARGET_SINGLE_HOST_VERSION)
    assert.equal(upgradedRuntime.engines.unidataengine.version, TARGET_SINGLE_HOST_VERSION)
    assert.equal(upgradedRuntime.engines.unidataengine.hasPrevious, true)
  }
  const postUm = serializeUmFile(createMindMapDocument({ root: createMindMapNode({ text: 'post-upgrade-2.1-artifact' }) }), {
    format: 'json',
  })
  writeFileSync(join(at('candidate'), 'products', 'post-upgrade-2.1.um'), postUm, 'utf8')
  writeFileSync(
    join(at('candidate'), 'post-upgrade-2.1-receipt.json'),
    canonicalJson({
      profileKind,
      upgradedTo: TARGET_SINGLE_HOST_VERSION,
      vsixSha256: vsixInfo.vsixSha256,
      migrationPlanId: preview.planId,
    }),
    'utf8',
  )

  const candidateInv = await inventoryTree(at('candidate'))
  const candidateFiles = await inventoryFiles(at('candidate'))

  // 5. FULL ROLLBACK back to v2.0.0:
  //    First archive candidate (post-upgrade additions) into `retained/`, then restore `baseline/` into `restored/`.
  const rollbackRes = await preserveAndRollback({
    baselineBackupDir: backup.backupDir,
    candidateDir: at('candidate'),
    retainedBackupDir: at('retained'),
    restoredDir: at('restored'),
    expectedBaselineInventory: originalInv,
  })
  assert.equal(rollbackRes.baselineRestoredByteForByte, true)

  // Verify `restored/` matches `original/` byte-for-byte (legacy files, drafts, r1 graph/tensor, .um, .md, extensions)
  const restoredFiles = await inventoryFiles(at('restored'))
  assert.deepEqual(restoredFiles, originalFiles)
  if (origMeta.hasWorkspaceKernels) {
    const rtRestored = openWorkspaceRuntimes(at('restored'))
    try {
      assertStudyGraph(rtRestored.graph, 'r1')
      assert.equal(rtRestored.graph.head(pin('source')).revision, 'r1')
      assert.deepEqual(rtRestored.store.read('tables', 'study'), buildStudyTable('r1'))
      assert.match(String(rtRestored.draft.read()?.content), /^pending-r1/)
    } finally {
      rtRestored.kernels.dispose()
    }
  }
  if (origMeta.hasRuntimeRegistry) {
    const rtVers = readInstalledRuntimeVersions(join(at('restored'), 'gateway-state'))
    assert.equal(rtVers.engines.unidataengine.version, '2.0.0')
  }

  // Also test in-place profile/state rollback APIs (`recover-legacy` + `rollbackStateMigration`) on a copy
  await verifyAndRestoreBackup(at('retained'), at('rollback-api-check'), candidateInv)
  const apiRb = await applyMigrationDecision({
    extensionsDir: join(at('rollback-api-check'), 'extensions'),
    userDataDir: join(at('rollback-api-check'), 'user-data'),
    workspaceStorageDir: join(at('rollback-api-check'), 'user-data', 'User', 'workspaceStorage', 'ws-isolated'),
    decision: 'recover-legacy',
    inventory,
  })
  assert.equal(apiRb.afterScan.topology, scanOriginal.topology)
  assert.deepEqual(apiRb.afterScan.otherExtensions, scanOriginal.otherExtensions)
  const stateRb = rollbackStateMigration({ targetStateRoot: candidateStateRoot, planId: preview.planId })
  assert.equal(stateRb.status, 'rolled-back')

  // Verify `retained/` preserved ALL post-upgrade 2.1.0 additions intact!
  await verifyAndRestoreBackup(at('retained'), at('retained-verify'), candidateInv)
  assert.deepEqual(await inventoryFiles(at('retained-verify')), candidateFiles)
  assert.equal(existsSync(join(at('retained-verify'), 'products', 'post-upgrade-2.1.um')), true)
  assert.equal(parseUmFile(readFileSync(join(at('retained-verify'), 'products', 'post-upgrade-2.1.um'), 'utf8')).document.root.text, 'post-upgrade-2.1-artifact')
  if (origMeta.hasWorkspaceKernels) {
    const rtRetained = openWorkspaceRuntimes(at('retained-verify'))
    try {
      assertStudyGraph(rtRetained.graph, 'r1')
      assertStudyGraph(rtRetained.graph, 'r2')
      assert.equal(rtRetained.store.tensors.resolve(tensorRefs[0]).revision, 1)
      assert.equal(rtRetained.store.tensors.resolve(tensorRefs[1]).revision, 2)
      assert.equal(rtRetained.draft.read()?.content, 'pending-r2-post-upgrade')
    } finally {
      rtRetained.kernels.dispose()
    }
  }

  // 6. RE-UPGRADE back to 2.1.0 from the cleanly rolled-back `restored/` baseline!
  await verifyAndRestoreBackup(backup.backupDir, at('reupgraded'), originalInv)
  const reUpgStateRoot = at('reupgraded-state')
  const reUpgMigration = executeStateMigration({
    userId: ACTOR.userId,
    workspaceId: ACTOR.workspaceId,
    legacyUserDataDir: profileKind === 'blank-fresh' ? null : join(at('reupgraded'), 'user-data'),
    workspaceDir: join(at('reupgraded'), 'workspace'),
    xdgConfigDir: join(at('reupgraded'), 'xdg-config'),
    targetUserDataDir: join(at('reupgraded'), 'user-data'),
    targetStateRoot: reUpgStateRoot,
    explicitExportBundle: origMeta.explicitBundle,
  })
  assert.equal(reUpgMigration.status, 'verified')

  const reUpgVsix = await applyRealVsixUpgradeToProfile({
    profileKind,
    extensionsDir: join(at('reupgraded'), 'extensions'),
    userDataDir: join(at('reupgraded'), 'user-data'),
    workspaceStorageDir: join(at('reupgraded'), 'user-data', 'User', 'workspaceStorage', 'ws-isolated'),
    vsixInfo,
    decision: 'confirm-and-disable-old',
    inventory,
  })
  assert.equal(reUpgVsix.afterScan.topology, 'single-host-clean')
  if (origMeta.hasWorkspaceKernels) {
    const rtRe = openWorkspaceRuntimes(at('reupgraded'))
    try {
      composeStudyGraph(rtRe.graph, 'r2')
      rtRe.store.save('tables', 'study', buildStudyTable('r2'))
      rtRe.draft.write({ base: 'document.um', content: 'pending-r2-reupgraded' })
      assertStudyGraph(rtRe.graph, 'r2')
      assert.equal(rtRe.store.tensors.read('study').revision, 2)
    } finally {
      rtRe.kernels.dispose()
    }
  }
  const kernelReCheck = await verifySingleHostKernelOnProfile({
    KernelClass,
    extensionsDir: join(at('reupgraded'), 'extensions'),
    userDataDir: join(at('reupgraded'), 'user-data'),
    workspaceDir: join(at('reupgraded'), 'workspace'),
    disabledModuleIds: origMeta.expectedDisabledModules,
    enabledSampleModules: ['unimap'],
  })

  return {
    profileKind,
    topologyBefore: scanOriginal.topology,
    topologyAfterUpgrade: vsixUpgrade.afterScan.topology,
    topologyAfterRollback: apiRb.afterScan.topology,
    topologyAfterReUpgrade: reUpgVsix.afterScan.topology,
    contrastExtensionCount: {
      v2LegacyInstalled: origMeta.expectedInstalledModules,
      v2LegacyDisabled: origMeta.expectedDisabledModules,
      v210SingleHost: 1,
    },
    coexistenceCheck,
    interruptedAndRecovered: interrupted || preview.items.length === 0,
    tamperedBackupRejected: true,
    migrationItemsVerified: migrationRetry.totalItems,
    baselineRestoredByteForByte: true,
    retainedPostUpgradeFileCount: candidateFiles.fileDigests.length,
    restoredBaselineFileCount: restoredFiles.fileDigests.length,
    kernelCheck,
    kernelReCheck,
  }
}

/**
 * Exercise Dual-Engine (`UniDataEngine` + `UniFlowEngine` + `UniGateway`)
 * bidirectional transfer, conflict detection (409 / CONFLICT), redelivery, cancel,
 * and mid-flight disconnect degradation & reconciliation.
 */
export async function rehearseDualEngineBidirectionalAndDisconnect({ outDir }) {
  await mkdir(outDir, { mode: 0o700, recursive: true })
  const root = await realpath(outDir)
  const vaultRoot = join(root, 'vault')
  mkdirSync(vaultRoot, { recursive: true, mode: 0o700 })
  const dbPath = join(root, 'source.sqlite')
  const jobsDbPath = join(root, 'jobs.sqlite')

  const approved = [storageManifest, transferManifest, flowManifest]
  const audit = []
  const gateway = createGateway({
    approved,
    delegations: transferDelegations,
    delegatedOnly: Object.values(transferDelegations).flat(),
    audit: row => audit.push(row),
  })
  const rpc = await serveGateway({ gateway, port: 0 })

  const dataHost = createEngineHost({ id: 'unidataengine', approved, gateway })
  const flowHost = createEngineHost({ id: 'uniflowengine', approved, gateway })

  let kernels = null
  let dropProduceAck = false
  let dataRunning = false
  let flowRunning = false

  const startData = async () => {
    if (dataRunning) return
    kernels = createEngineKernels({ vaultRoot, dbPath })
    const store = new KernelDatasetStore(kernels)
    const authorize = req =>
      req.userId === ACTOR.userId && req.workspaceId === ACTOR.workspaceId && req.taskId === ACTOR.taskId
    const index = new ResourceIndex({ workspace: ACTOR.workspaceId, vaultRoot, db: kernels.db, authorize })
    const rawTransfer = createTransferPlugin({ workspace: ACTOR.workspaceId, store, index, authorize })
    await dataHost.start([
      createStoragePlugin(index),
      {
        ...rawTransfer,
        setup(api) {
          const handle = rawTransfer.setup(api)
          return async (op, params, ctx) => {
            const reply = await handle(op, params, ctx)
            if (dropProduceAck && op.method === 'produce' && reply.status === 'committed') {
              dropProduceAck = false
              throw new Error('Simulated mid-flight disconnect before ack')
            }
            return reply
          }
        },
      },
    ])
    dataRunning = true
  }

  const stopData = async () => {
    if (!dataRunning) return
    await dataHost.stop()
    kernels?.dispose()
    kernels = null
    dataRunning = false
  }

  const startFlow = async () => {
    if (flowRunning) return
    await flowHost.start([createFlowPlugin({ dbPath: jobsDbPath, flows: transferFlows })])
    flowRunning = true
  }

  const stopFlow = async () => {
    if (!flowRunning) return
    await flowHost.stop()
    flowRunning = false
  }

  try {
    await startData()
    await startFlow()

    for (const op of approved.flatMap(m => m.operations)) {
      if (!op.permissions.includes('local-admin')) {
        gateway.grant({ ...ACTOR, id: `97.${op.id}`, operationId: op.id, permissions: op.permissions })
      }
    }

    const openClient = entry => {
      const creds = rpc.connect({ ...ACTOR, entry })
      return transferClient({ rpcUrl: rpc.url, session: creds })
    }

    const view = openClient('vscode')
    const worker = openClient('workflow')
    const { issue, redeem } = createFlowTickets({ run: id => worker.run(id) })

    try {
      // 1. Selection & privacy boundary
      const ingested = await view.call('storage.resources', 'ingestWeb', {
        url: 'https://example.invalid/rehearsal-97',
        html: '<title>HIDDEN_TITLE_97</title><p>Selected photosynthesis body</p><aside hidden>HIDDEN_NEIGHBOR_97</aside>',
      })
      const ingestPlan = await view.prepareIngest({ id: ingested.id, revision: ingested.revision, fields: ['body'] })
      assert.equal(ingestPlan.preview, 'Selected photosynthesis body')
      assert.equal((await view.submit(ingestPlan)).status, 'queued')

      // Deliver via one-time Activepieces ticket contract
      const ingestTicket = issue('ingest', ingestPlan.operationId)
      await assert.rejects(redeem('/v1/forms/produce', ingestTicket), /Invalid callback/)
      const ticketReply = await redeem('/v1/forms/ingest', ingestTicket)
      assert.equal(ticketReply.status, 'committed')
      await assert.rejects(redeem('/v1/forms/ingest', ingestTicket), /Invalid callback/)

      const artifact = await view.result(ingestPlan.operationId)
      assert.doesNotMatch(artifact.raw, /HIDDEN_TITLE_97|HIDDEN_NEIGHBOR_97|example\.invalid/)
      const artifactPath = join(root, 'selected-artifact.um')
      writeFileSync(artifactPath, artifact.raw, 'utf8')
      const openedStandalone = openUnique({ target: 'um', content: readFileSync(artifactPath) })
      assert.deepEqual(openedStandalone.values, [['text', 'Selected photosynthesis body']])

      // 2. Preview + Cancel (pre-submit & post-submit) -> zero writes
      const { document } = parseUmFile(artifact.raw)
      const targetNode = document.root.children[0]
      targetNode.text = 'Updated note 97'
      const noteInput = {
        raw: serializeUmFile(document, { format: 'json' }),
        nodeId: targetNode.id,
        key: 'note-97',
        title: 'Rehearsal Note 97',
        expectedRevision: '',
      }
      const changesBeforeCancel = kernels.db.sqlQuery('SELECT total_changes() AS n')[0].n
      const cancelledDraft = await view.preview(noteInput)
      assert.equal((await view.cancel(cancelledDraft)).status, 'cancelled')
      await assert.rejects(view.submit(cancelledDraft), { code: 'NOT_FOUND' })
      assert.equal(kernels.db.sqlQuery('SELECT total_changes() AS n')[0].n, changesBeforeCancel)

      const queuedToCancel = await view.preview({ ...noteInput, key: 'note-97-cancel-queued' })
      await view.submit(queuedToCancel)
      assert.equal((await view.cancelJob(queuedToCancel.operationId)).status, 'cancelled')
      assert.equal((await worker.run(queuedToCancel.operationId)).status, 'cancelled')

      // 3. Preview confirmation + Redelivery/Retry + Conflict Detection (CONFLICT & real HTTP 409)
      const prodPlan = await view.preview(noteInput)
      const stalePlan = await view.preview(noteInput)
      await view.submit(prodPlan)
      await view.submit(stalePlan)

      const prodTicket = issue('produce', prodPlan.operationId)
      assert.equal((await redeem('/v1/forms/produce', prodTicket)).status, 'committed')
      const firstProdStatus = await view.status(prodPlan.operationId)
      // Redelivery / retry returns exact same committed receipt without duplicate write
      assert.deepEqual(await worker.run(prodPlan.operationId), firstProdStatus)
      assert.equal(kernels.db.sqlQuery('SELECT * FROM storage_resource_receipts').length, 1)

      // Stale revision conflict -> rejected with CONFLICT
      const staleRun = await worker.run(stalePlan.operationId)
      assert.equal(staleRun.status, 'rejected')
      assert.equal((await view.result(stalePlan.operationId)).reason, 'CONFLICT')

      // Duplicate operationId with mismatched inputRef -> CONFLICT
      await assert.rejects(
        view.call('flow', 'submit', {
          operationId: prodPlan.operationId,
          flowId: prodPlan.flowId,
          projectId: prodPlan.projectId,
          revision: prodPlan.revision,
          inputRef: randomUUID(),
        }),
        { code: 'CONFLICT' },
      )

      // Verify real HTTP 409 PLAN_CONFLICT via gateway-console management server
      const consoleStateDir = join(root, 'console-409')
      mkdirSync(consoleStateDir, { recursive: true, mode: 0o700 })
      const { privateKey, publicKey } = generateKeyPairSync('ed25519')
      const entryBytes = Buffer.from(
        'export function createPlugins({approved}) { return approved.map(m => ({ manifest: m, setup: () => () => "2.1.0" })) }\n' +
          'export function probe() { return { library: true } }\n',
      )
      const entrySha = createHash('sha256').update(entryBytes).digest('hex')
      const runtimeManifest = {
        schemaVersion: 1,
        kind: 'runtime',
        id: 'unidataengine',
        host: 'unidataengine',
        version: '2.1.0',
        platforms: ['*'],
        dependencies: {},
        conflicts: [],
        operations: [],
      }
      const catalogPayload = JSON.stringify({
        version: 1,
        packages: [
          {
            manifest: runtimeManifest,
            files: [{ executable: true, size: entryBytes.length, path: 'bin/entry.mjs', sha256: entrySha }],
          },
        ],
      })
      const catalogSig = sign(null, Buffer.from(catalogPayload), privateKey).toString('base64')
      const offlineBundlePath = join(root, 'console-offline-bundle.json')
      writeFileSync(
        offlineBundlePath,
        JSON.stringify({
          catalog: { publisher: 'test-97', payload: catalogPayload, signature: catalogSig },
          files: { [entrySha]: entryBytes.toString('base64') },
        }),
      )
      const consoleConfig = {
        keys: { 'test-97': publicKey.export({ type: 'spki', format: 'pem' }) },
        engines: [{ id: 'unidataengine', autoStart: false, approved: [] }],
        offline: offlineBundlePath,
      }
      const consoleSrv = await startConsole({ stateDir: consoleStateDir, config: consoleConfig, withUi: true })
      let http409Status = null
      try {
        const nonce = new URL(consoleSrv.url).hash.slice(1)
        const sessRes = await fetch(`${consoleSrv.origin}/session`, {
          method: 'POST',
          headers: { authorization: `Bearer ${nonce}` },
        })
        const { token: browserToken } = await sessRes.json()
        const plan1 = await (
          await fetch(`${consoleSrv.origin}/manage`, {
            method: 'POST',
            headers: { authorization: `Bearer ${browserToken}`, 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'plan', args: ['install', 'unidataengine@2.1.0'] }),
          })
        ).json()
        assert.ok(plan1?.id, `Expected valid plan1, got ${JSON.stringify(plan1)}`)
        // Second plan supersedes plan1; applying stale plan1.id returns HTTP 409 PLAN_CONFLICT
        const plan2 = await (
          await fetch(`${consoleSrv.origin}/manage`, {
            method: 'POST',
            headers: { authorization: `Bearer ${browserToken}`, 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'plan', args: ['install', 'unidataengine@2.1.0'] }),
          })
        ).json()
        assert.notEqual(plan2.id, plan1.id)
        const conflictResp = await fetch(`${consoleSrv.origin}/manage`, {
          method: 'POST',
          headers: { authorization: `Bearer ${browserToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'apply', args: [plan1.id] }),
        })
        http409Status = conflictResp.status
        assert.equal(http409Status, 409)
        const conflictBody = await conflictResp.json()
        assert.equal(conflictBody.error, 'PLAN_CONFLICT')
      } finally {
        await consoleSrv.close()
      }

      // 4. DISCONNECT & RECONCILIATION (DataEngine mid-flight disconnect + reconnect)
      targetNode.text = 'Disconnected mid-flight note'
      const disconnectInput = {
        raw: serializeUmFile(document, { format: 'json' }),
        nodeId: targetNode.id,
        key: 'note-disconnect-a',
        title: 'Disconnect A',
        expectedRevision: '',
      }
      const planA = await view.preview(disconnectInput)
      await view.submit(planA)
      dropProduceAck = true
      const unknownA = await worker.run(planA.operationId)
      assert.equal(unknownA.status, 'unknown')

      // Queue a second job while DataEngine will be offline
      const planB = await view.preview({ ...disconnectInput, key: 'note-disconnect-b', title: 'Disconnect B' })
      await view.submit(planB)

      // Disconnect DataEngine completely!
      await stopData()
      // FlowEngine remains responsive locally (`flow.status` works, standalone .um opens offline)
      assert.equal((await view.status(planA.operationId)).status, 'unknown')
      assert.equal((await view.status(planB.operationId)).status, 'queued')
      assert.deepEqual(openUnique({ target: 'um', content: readFileSync(artifactPath) }).values, [
        ['text', 'Selected photosynthesis body'],
      ])
      // Running planB while DataEngine is disconnected degrades safely to `unknown` (never fabricates `committed`)
      const degradedB = await worker.run(planB.operationId)
      assert.equal(degradedB.status, 'unknown')

      // Reconnect DataEngine and run bidirectional reconciliation -> converges cleanly!
      await startData()
      const recA = await worker.reconcile(planA.operationId)
      assert.equal(recA.status, 'committed')
      assert.deepEqual(await worker.run(planA.operationId), recA)

      // Reconcile B (never reached DataEngine while disconnected -> `find` returns `unknown`, safe re-submit with new opId)
      const recB = await worker.reconcile(planB.operationId)
      assert.equal(recB.status, 'unknown')
      const planBRetry = await view.preview({ ...disconnectInput, key: 'note-disconnect-b', title: 'Disconnect B' })
      await view.submit(planBRetry)
      const doneB = await worker.run(planBRetry.operationId)
      assert.equal(doneB.status, 'committed')

      // 5. DISCONNECT FlowEngine side while DataEngine stays online
      await stopFlow()
      const localSearch = await view.call('storage.resources', 'search', { query: 'Disconnected mid-flight note' })
      assert.ok(localSearch.length >= 2)
      await startFlow()
      assert.equal((await view.status(planA.operationId)).status, 'committed')
      assert.equal((await view.status(planBRetry.operationId)).status, 'committed')
      assert.equal(kernels.db.sqlQuery('SELECT * FROM storage_resource_receipts').length, 3)

      // Audit ring must never contain plaintext content or hidden markers
      assert.doesNotMatch(
        JSON.stringify(audit),
        /HIDDEN_TITLE_97|HIDDEN_NEIGHBOR_97|Selected photosynthesis body|Updated note 97|Disconnected mid-flight note/,
      )

      return {
        status: 'verified',
        selectionVerified: true,
        standaloneArtifactOfflineVerified: true,
        previewCancelZeroWrites: true,
        redeliveryIdempotent: true,
        conflict409Verified: http409Status === 409,
        disconnectDataEngineConverged: recA.status === 'committed' && doneB.status === 'committed',
        disconnectFlowEngineConverged: true,
        receiptsPersisted: 3,
        auditSanitized: true,
      }
    } finally {
      view.close()
      worker.close()
    }
  } finally {
    await stopFlow()
    await stopData()
    await rpc.close()
    gateway.close()
  }
}

export async function runIsolatedSystemRehearsal({
  outDir,
  vsixPath = DEFAULT_CANDIDATE_VSIX_PATH,
  profiles = PROFILE_KINDS,
} = {}) {
  const createdTemp = !outDir
  const targetRoot = outDir
    ? resolve(outDir)
    : mkdtempSync(join(tmpdir(), 'union-isolated-97-'))
  if (!outDir) {
    // mkdtempSync already created targetRoot
  } else {
    await mkdir(targetRoot, { mode: 0o700, recursive: true })
  }

  try {
    const root = await realpath(targetRoot)
    const vsixInfo = verifyAndUnpackCandidateVsix(vsixPath, join(root, 'unpacked-vsix'))
    const KernelClass = await loadSingleHostKernelClass(root)
    const inventory = loadV2Inventory(DEFAULT_INVENTORY_PATH)

    const profileResults = []
    for (const kind of profiles) {
      profileResults.push(
        await rehearseProfileLifecycle(kind, {
          outDir: join(root, 'profiles', kind),
          vsixInfo,
          KernelClass,
          inventory,
        }),
      )
    }

    const bidirectional = await rehearseDualEngineBidirectionalAndDisconnect({
      outDir: join(root, 'bidirectional'),
    })

    const report = {
      schemaVersion: 1,
      issue: 97,
      parentIssue: 70,
      reviewIssue: 76,
      status: 'verified',
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
      candidateVsix: {
        file: 'union.union-2.1.0.vsix',
        version: TARGET_SINGLE_HOST_VERSION,
        bytes: vsixInfo.vsixBytes,
        sha256: vsixInfo.vsixSha256,
        moduleCount: vsixInfo.inspection.moduleCount,
        commands: vsixInfo.inspection.commands,
        noticesCount: vsixInfo.inspection.noticesCount,
      },
      profiles: profileResults,
      bidirectional,
    }
    await writeFile(join(root, 'report.json'), canonicalJson(report), { flag: 'wx', mode: 0o600 })
    return { report, outDir: root }
  } finally {
    if (createdTemp) {
      rmSync(targetRoot, { recursive: true, force: true })
    }
  }
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isMain) {
  const { values } = parseArgs({
    options: {
      out: { type: 'string' },
      vsix: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  })
  const outDir = resolve(values.out ?? join(tmpdir(), `union-isolated-97-${randomUUID()}`))
  const { report } = await runIsolatedSystemRehearsal({
    outDir,
    vsixPath: values.vsix ? resolve(values.vsix) : DEFAULT_CANDIDATE_VSIX_PATH,
  })
  if (values.json) {
    process.stdout.write(canonicalJson(report))
  } else {
    process.stdout.write(`Verified Wave 7 #97 isolated system rehearsal in ${outDir}\n`)
  }
}
