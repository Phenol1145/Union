import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  BASELINE_COMMIT,
  BASELINE_TAG,
  GATEWAY_ENTRYPOINTS,
  RESERVED_CLI_SHORTCUTS,
  SCENARIO_IDS,
  SCENARIO_SPECS,
} from './matrix.mjs'

export const DEFAULT_SYNTHETIC_NOW_MS = 1766400000000

const ENGINE_APPROVED_OPS = Object.freeze({
  unidataengine: Object.freeze([
    'storage.resources.ingestWeb',
    'storage.resources.search',
    'tensor.resolve.v1',
    'lab.saveResult.v1',
    'lab.findResult.v1',
    'book.save.v1',
    'forms.transfer.prepareIngest',
    'forms.transfer.preview',
    'forms.transfer.confirm',
    'forms.transfer.cancel',
    'forms.transfer.result',
    'forms.transfer.ingest',
    'forms.transfer.produce',
  ]),
  uniflowengine: Object.freeze([
    'flow.submit.v1',
    'flow.run.v1',
    'flow.status.v1',
    'flow.cancel.v1',
    'flow.reconcile.v1',
    'flow.runCell.v1',
  ]),
})

const V2_VIEWS = Object.freeze({
  'unistorage.cell-picker': Object.freeze({
    id: 'unistorage.cell-picker',
    version: '2.0.0',
    host: 'unidataengine',
    kind: 'frontend',
    title: 'UniStorage 选区面板 (v2.0.0 受限视图)',
    script: '// synthetic v2.0.0 unistorage.cell-picker view\nexport const viewId = "unistorage.cell-picker";\nexport const version = "2.0.0";\n',
  }),
  'unimap.node-editor': Object.freeze({
    id: 'unimap.node-editor',
    version: '2.0.0',
    host: 'unidataengine',
    kind: 'frontend',
    title: 'UniMap 节点编辑器 (v2.0.0 受限视图)',
    script: '// synthetic v2.0.0 unimap.node-editor view\nexport const viewId = "unimap.node-editor";\nexport const version = "2.0.0";\n',
  }),
})

export function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex')
}

export function deterministicUuid(label) {
  const hex = sha256Hex(label).slice(0, 32)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export function createSyntheticSigningKey(seedLabel = 'union-v2.0.0-synthetic-publisher-seed') {
  const seed = createHash('sha256').update(seedLabel).digest()
  const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed])
  const privateKey = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' })
  const publicKey = createPublicKey(privateKey)
  return {
    publisher: 'union-synthetic-test',
    privateKey,
    publicKey,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
  }
}

export function canonicalJson(value) {
  return JSON.stringify(value, null, 2) + '\n'
}

function writePrivateFile(filePath, content, mode = 0o600) {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 })
  writeFileSync(filePath, content, { flag: 'wx', mode })
}

function buildPackageContents(id, version, kind) {
  if (kind === 'runtime') {
    const entryBytes = Buffer.from(
      `// synthetic ${id} runtime ${version}\n` +
      `export const engineId = ${JSON.stringify(id)};\n` +
      `export const version = ${JSON.stringify(version)};\n` +
      `export function createPlugins({ approved, options }) { return approved.map(m => ({ manifest: m, dataRoot: options?.dataRoot })); }\n` +
      `export function probe() { return ${id === 'unidataengine' ? '{ library: true, lean: false }' : '{ executor: true }'}; }\n`,
      'utf8',
    )
    const files = { 'bin/entry.mjs': entryBytes }
    if (id === 'unidataengine') {
      files['lean-toolchain'] = Buffer.from('leanprover/lean4:v4.36.0\n', 'utf8')
      files['Union/Check.lean'] = Buffer.from('-- synthetic lean check placeholder for v2.0.0 fixture\n', 'utf8')
    } else {
      files['bin/lab-worker.mjs'] = Buffer.from('// synthetic lab-worker\nexport const ok = true;\n', 'utf8')
    }
    return files
  }
  const view = V2_VIEWS[id]
  const scriptBytes = Buffer.from(view.script, 'utf8')
  const manifestBytes = Buffer.from(canonicalJson({
    id: view.id,
    version,
    title: view.title,
    sha256: sha256Hex(scriptBytes),
  }), 'utf8')
  return {
    'view.js': scriptBytes,
    'manifest.json': manifestBytes,
  }
}

export function buildSignedOfflineBundle({ scenario, signingKey, version = BASELINE_TAG.slice(1) }) {
  const spec = SCENARIO_SPECS[scenario]
  const key = signingKey ?? createSyntheticSigningKey(`union-${scenario}`)
  const packages = []
  const files = {}

  const addPkg = (manifest, contentMap) => {
    const descriptors = Object.entries(contentMap)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([relPath, bytes]) => {
        const digest = sha256Hex(bytes)
        files[digest] = bytes.toString('base64')
        return {
          path: relPath,
          size: bytes.length,
          sha256: digest,
          executable: relPath.startsWith('bin/'),
        }
      })
    packages.push({ manifest, files: descriptors })
  }

  for (const engineId of ['unidataengine', 'uniflowengine']) {
    const manifest = {
      schemaVersion: 1,
      id: engineId,
      host: engineId,
      kind: 'runtime',
      version,
      platforms: [`${process.platform}-${process.arch}`, '*'],
      operations: [],
      dependencies: {},
      conflicts: [],
    }
    addPkg(manifest, buildPackageContents(engineId, version, 'runtime'))
  }

  for (const viewId of Object.keys(V2_VIEWS)) {
    const manifest = {
      schemaVersion: 1,
      id: viewId,
      host: 'unidataengine',
      kind: 'frontend',
      version,
      platforms: ['*'],
      operations: [],
      dependencies: {},
      conflicts: [],
    }
    addPkg(manifest, buildPackageContents(viewId, version, 'frontend'))
  }

  const payload = JSON.stringify({ version: 1, packages })
  const signature = sign(null, Buffer.from(payload, 'utf8'), key.privateKey).toString('base64')
  return {
    bundle: {
      catalog: {
        publisher: key.publisher,
        payload,
        signature,
      },
      files,
    },
    packages,
    files,
    spec,
    signingKey: key,
  }
}

function seedInstalledSqlite(stateDir, scenario, signedBundle) {
  const pkgRoot = join(stateDir, 'packages')
  const objectsDir = join(pkgRoot, 'objects')
  mkdirSync(objectsDir, { recursive: true, mode: 0o700 })
  const spec = SCENARIO_SPECS[scenario]
  const activeIds = [...spec.engines, ...spec.views]
  const installedRows = []

  for (const id of activeIds) {
    const pkg = signedBundle.packages.find(p => p.manifest.id === id)
    if (!pkg) throw new Error(`Missing package ${id} in offline catalog`)
    const slot = deterministicUuid(`${scenario}:${id}:${pkg.manifest.version}:slot`)
    const slotDir = join(objectsDir, slot)
    mkdirSync(slotDir, { recursive: true, mode: 0o700 })
    for (const desc of pkg.files) {
      const bytes = Buffer.from(signedBundle.files[desc.sha256], 'base64')
      writePrivateFile(join(slotDir, desc.path), bytes, desc.executable ? 0o700 : 0o600)
    }

    // Include a synthetic previous slot for dual-engine / existing-workspace-data to support rollback baseline verification
    let previous
    if (scenario === 'dual-engine' && id === 'unidataengine') {
      const prevSlot = deterministicUuid(`${scenario}:${id}:1.99.0:slot`)
      const prevDir = join(objectsDir, prevSlot)
      mkdirSync(prevDir, { recursive: true, mode: 0o700 })
      const prevManifest = { ...pkg.manifest, version: '1.99.0' }
      const prevContents = buildPackageContents(id, '1.99.0', pkg.manifest.kind)
      const prevFiles = Object.entries(prevContents)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([relPath, bytes]) => {
          writePrivateFile(join(prevDir, relPath), bytes, relPath.startsWith('bin/') ? 0o700 : 0o600)
          return {
            path: relPath,
            size: bytes.length,
            sha256: sha256Hex(bytes),
            executable: relPath.startsWith('bin/'),
          }
        })
      previous = {
        manifest: prevManifest,
        publisher: signedBundle.signingKey.publisher,
        slot: prevSlot,
        files: prevFiles,
      }
    }

    installedRows.push({
      manifest: pkg.manifest,
      publisher: signedBundle.signingKey.publisher,
      slot,
      files: pkg.files,
      pinned: false,
      ...(previous ? { previous } : {}),
    })
  }

  const dbPath = join(pkgRoot, 'installed.sqlite')
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(`
      PRAGMA journal_mode = DELETE;
      CREATE TABLE IF NOT EXISTS registry (id INTEGER PRIMARY KEY, generation INTEGER, packages TEXT);
    `)
    db.prepare('INSERT OR REPLACE INTO registry VALUES (1, ?, ?)').run(
      installedRows.length,
      JSON.stringify(installedRows),
    )
  } finally {
    db.close()
  }
  return installedRows
}

function seedDataEngineSqlite(stateDir, scenario, nowMs) {
  const dataDir = join(stateDir, 'data', 'unidataengine')
  const resourcesDir = join(dataDir, 'resources')
  mkdirSync(resourcesDir, { recursive: true, mode: 0o700 })

  const resourceId = `res-${scenario}-001`
  const revision = 'rev-1'
  const originalText = '合成研究摘要：Union 2.0.0 工作区受控样本'
  const digest = sha256Hex(originalText)
  const receiptId = resourceId
  const opKey = `op-${scenario}-produce-001`
  const receiptJson = JSON.stringify({
    id: receiptId,
    revision,
    kind: 'text',
    digest,
    title: '合成笔记',
    status: 'committed',
  })

  const dbPath = join(dataDir, 'data.sqlite')
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(`
      PRAGMA journal_mode = DELETE;
      PRAGMA user_version = 1;
      CREATE TABLE IF NOT EXISTS storage_resources (
        workspace TEXT, id TEXT, kind TEXT, locator TEXT, identity TEXT, revision TEXT, status TEXT,
        PRIMARY KEY(workspace, id), UNIQUE(workspace, locator), UNIQUE(workspace, identity)
      );
      CREATE TABLE IF NOT EXISTS storage_resource_snapshots (
        workspace TEXT, id TEXT, revision TEXT, kind TEXT, digest TEXT, label TEXT, original TEXT,
        source TEXT, capturedAt INTEGER, PRIMARY KEY(workspace, id, revision)
      );
      CREATE TABLE IF NOT EXISTS storage_resource_index (
        workspace TEXT, id TEXT, revision TEXT, title TEXT, description TEXT, body TEXT,
        PRIMARY KEY(workspace, id)
      );
      CREATE TABLE IF NOT EXISTS storage_resource_receipts (
        workspace TEXT, actor TEXT, operation TEXT, fingerprint TEXT, result TEXT,
        PRIMARY KEY(workspace, actor, operation)
      );
    `)
    db.prepare('INSERT INTO storage_resources VALUES (?,?,?,?,?,?,?)')
      .run('local', resourceId, 'text', 'local://note/demo', 'local://note/demo', revision, 'active')
    db.prepare('INSERT INTO storage_resource_snapshots VALUES (?,?,?,?,?,?,?,?,?)')
      .run('local', resourceId, revision, 'text', digest, 'demo', originalText, 'synthetic-seed', nowMs)
    db.prepare('INSERT INTO storage_resource_index VALUES (?,?,?,?,?,?)')
      .run('local', resourceId, revision, '合成笔记', 'Union 2.0.0 升级样本', originalText)
    db.prepare('INSERT INTO storage_resource_receipts VALUES (?,?,?,?,?)')
      .run('local', JSON.stringify(['local', 'upgrade-rehearsal']), opKey, sha256Hex(`${resourceId}:${revision}`), receiptJson)
  } finally {
    db.close()
  }

  writePrivateFile(join(resourcesDir, `${resourceId}.txt`), originalText + '\n', 0o600)
  return {
    resourceId,
    revision,
    digest,
    receiptOperation: opKey,
    receiptId,
  }
}

function seedFlowEngineSqlite(stateDir, scenario, nowMs, dataReceipt) {
  const flowDir = join(stateDir, 'data', 'uniflowengine')
  mkdirSync(flowDir, { recursive: true, mode: 0o700 })
  const dbPath = join(flowDir, 'jobs.sqlite')
  const binding = sha256Hex(`binding:${scenario}:transfer`)
  const committedOp = `op-${scenario}-produce-001`
  const unknownOp = `op-${scenario}-reconcile-002`
  const committedJobId = deterministicUuid(`${scenario}:job:1`)
  const unknownJobId = deterministicUuid(`${scenario}:job:2`)
  const receiptId = dataReceipt?.receiptId ?? `res-${scenario}-001`
  const resultRef = dataReceipt?.revision ?? 'rev-1'

  const db = new DatabaseSync(dbPath)
  try {
    db.exec(`
      PRAGMA journal_mode = DELETE;
      PRAGMA user_version = 1;
      CREATE TABLE IF NOT EXISTS flow_jobs (
        operationId TEXT PRIMARY KEY, jobId TEXT UNIQUE NOT NULL, userId TEXT NOT NULL,
        workspaceId TEXT NOT NULL, taskId TEXT NOT NULL, traceId TEXT NOT NULL, flowId TEXT NOT NULL,
        projectId TEXT NOT NULL, revision TEXT NOT NULL, inputRef TEXT NOT NULL, binding TEXT NOT NULL,
        status TEXT NOT NULL, receiptId TEXT, resultRef TEXT, reason TEXT
      );
      CREATE TABLE IF NOT EXISTS flow_audit (
        userId TEXT, workspaceId TEXT, taskId TEXT, traceId TEXT, flowId TEXT, jobId TEXT,
        operationId TEXT, projectId TEXT, status TEXT, receiptId TEXT, reason TEXT, changedAt INTEGER
      );
    `)
    db.prepare(`INSERT INTO flow_jobs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      committedOp, committedJobId, 'local', 'local', 'upgrade-rehearsal', 'trace-synth-1',
      'forms.transfer.produce', 'local', resultRef, 'node-1', binding, 'committed', receiptId, resultRef, null,
    )
    db.prepare(`INSERT INTO flow_audit VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'local', 'local', 'upgrade-rehearsal', 'trace-synth-1',
      'forms.transfer.produce', committedJobId, committedOp, 'local', 'committed', receiptId, null, nowMs,
    )
    db.prepare(`INSERT INTO flow_jobs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      unknownOp, unknownJobId, 'local', 'local', 'upgrade-rehearsal', 'trace-synth-2',
      'forms.transfer.produce', 'local', 'rev-2', 'node-2', binding, 'unknown', null, null, 'interrupted',
    )
    db.prepare(`INSERT INTO flow_audit VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'local', 'local', 'upgrade-rehearsal', 'trace-synth-2',
      'forms.transfer.produce', unknownJobId, unknownOp, 'local', 'unknown', null, 'interrupted', nowMs + 1000,
    )
  } finally {
    db.close()
  }

  return [
    { operationId: committedOp, jobId: committedJobId, status: 'committed', receiptId, resultRef },
    { operationId: unknownOp, jobId: unknownJobId, status: 'unknown', receiptId: null, resultRef: null, reason: 'interrupted' },
  ]
}

function seedTraceRing(stateDir, scenario, nowMs) {
  const traceDir = join(stateDir, 'trace')
  mkdirSync(traceDir, { recursive: true, mode: 0o700 })
  const chainId = deterministicUuid(`${scenario}:trace-chain-1`)
  const rows = [
    {
      at: nowMs,
      chainId,
      operationId: 'storage.resources.search',
      code: 'OK',
      subject: sha256Hex(JSON.stringify([chainId, 'local', 'local', 'upgrade-rehearsal'])),
      reference: sha256Hex(JSON.stringify([chainId, 'trace-synth-1'])),
    },
  ]
  writePrivateFile(join(traceDir, 'recent.json'), JSON.stringify(rows), 0o600)
}

function seedReleaseDir(baseDir, scenario, signedBundle) {
  const spec = SCENARIO_SPECS[scenario]
  const releaseDir = join(baseDir, 'release')
  mkdirSync(join(releaseDir, 'bin'), { recursive: true, mode: 0o755 })
  mkdirSync(join(releaseDir, 'licenses'), { recursive: true, mode: 0o755 })

  const writeRel = (relPath, content, mode = 0o644) => {
    writeFileSync(join(releaseDir, relPath), content, { flag: 'wx', mode })
  }

  writeRel('README.md', `# UniGateway 2.0.0 Synthetic Fixture (${scenario})\n\nBaseline: ${BASELINE_TAG} @ ${BASELINE_COMMIT}\n`)
  writeRel('licenses/Node.txt', 'Copyright Node.js contributors. Synthetic test notice for upgrade rehearsal.\n')
  writeRel('bin/console.mjs', '// synthetic v2.0.0 console bundle placeholder\nexport const version = "2.0.0";\n')
  writeRel('bin/recover.mjs', '// synthetic v2.0.0 recover placeholder\nexport const version = "2.0.0";\n')
  writeRel('unigateway', '#!/bin/sh\nset -eu\n# synthetic v2.0.0 release wrapper (does NOT claim uni/ue/unidataengine/uniengine)\nexit 0\n', 0o755)
  writeRel('UniGateway.command', '#!/bin/sh\nset -eu\n# synthetic v2.0.0 macOS double-click launcher\nexit 0\n', 0o755)

  const enginesConfig = spec.engines.map(id => ({
    id,
    autoStart: true,
    probeTimeoutMs: 3500,
    options: { owner: 'local', workspace: 'local' },
    approvedOperations: ENGINE_APPROVED_OPS[id],
  }))

  const configObj = {
    baselineTag: BASELINE_TAG,
    baselineCommit: BASELINE_COMMIT,
    keys: {
      [signedBundle.signingKey.publisher]: signedBundle.signingKey.publicKeyPem,
    },
    offline: './offline.json',
    engines: enginesConfig,
    profiles: {
      knowledge: ['unidataengine'],
      research: ['unidataengine', 'uniflowengine'],
      automation: ['uniflowengine'],
    },
    delegations: {
      'flow.runCell.v1': ['tensor.resolve.v1', 'lab.saveResult.v1'],
      'flow.reconcile.v1': ['lab.findResult.v1'],
    },
    delegatedOnly: ['lab.saveResult.v1'],
    remote: [],
  }
  writeRel('config.json', canonicalJson(configObj))
  writeRel('offline.json', canonicalJson(signedBundle.bundle))

  const releaseFiles = [
    'README.md',
    'UniGateway.command',
    'bin/console.mjs',
    'bin/recover.mjs',
    'config.json',
    'licenses/Node.txt',
    'offline.json',
    'unigateway',
  ].sort()

  const sums = releaseFiles
    .map(rel => `${sha256Hex(readFileSync(join(releaseDir, rel)))}  ${rel}\n`)
    .join('')
  writeRel('SHA256SUMS', sums)
  return releaseFiles
}

function seedShortcutsAndDiscovery(baseDir, scenario, nowMs) {
  const uniStateDir = join(baseDir, 'uni-state')
  const instancesDir = join(uniStateDir, 'instances')
  const logsDir = join(uniStateDir, 'logs')
  const shortcutsBin = join(baseDir, 'shortcuts', 'bin')
  mkdirSync(instancesDir, { recursive: true, mode: 0o700 })
  mkdirSync(logsDir, { recursive: true, mode: 0o700 })
  mkdirSync(shortcutsBin, { recursive: true, mode: 0o755 })

  const syntheticPid = 90001
  const activeMeta = {
    id: `uni-v2-${scenario}`,
    pid: syntheticPid,
    port: 47290,
    host: '127.0.0.1',
    serverUrl: 'http://127.0.0.1:47290',
    wsUrl: 'ws://127.0.0.1:47290',
    vaultRoot: './workspace',
    startedAt: new Date(nowMs - 60_000).toISOString(),
    version: '2.0.0',
  }
  writePrivateFile(join(uniStateDir, 'active-server.json'), canonicalJson(activeMeta), 0o600)
  writePrivateFile(join(instancesDir, `${syntheticPid}.json`), canonicalJson(activeMeta), 0o600)
  writePrivateFile(join(logsDir, 'server-port-47290.log'), `[${new Date(nowMs).toISOString()}] v2.0.0 synthetic server listening\n`, 0o600)

  const shortcutManifest = []
  for (const cmd of RESERVED_CLI_SHORTCUTS) {
    const target = join(shortcutsBin, cmd)
    writeFileSync(target, `#!/bin/sh\n# owner: @uni/uni-cli (unidataengine)\n# command: ${cmd}\nexit 0\n`, { flag: 'wx', mode: 0o755 })
    shortcutManifest.push({ command: cmd, owner: 'unidataengine', package: '@uni/uni-cli', path: `shortcuts/bin/${cmd}` })
  }
  for (const gwCmd of GATEWAY_ENTRYPOINTS) {
    const target = join(shortcutsBin, gwCmd)
    writeFileSync(target, `#!/bin/sh\n# owner: @uni/gateway-console (unigateway)\n# command: ${gwCmd}\nexit 0\n`, { flag: 'wx', mode: 0o755 })
    shortcutManifest.push({ command: gwCmd, owner: 'unigateway', package: '@uni/gateway-console', path: `shortcuts/bin/${gwCmd}` })
  }
  writePrivateFile(join(baseDir, 'shortcuts', 'registry.json'), canonicalJson({
    reservedDataEngineCommands: RESERVED_CLI_SHORTCUTS,
    gatewayCommands: GATEWAY_ENTRYPOINTS,
    entries: shortcutManifest,
  }), 0o600)

  return shortcutManifest
}

function seedExpiredTempGrants(baseDir, scenario, nowMs) {
  const stateDir = join(baseDir, 'state')
  const sessionsDir = join(stateDir, 'sessions')
  mkdirSync(sessionsDir, { recursive: true, mode: 0o700 })

  const expiredGrant = {
    id: `temp-grant-${scenario}-expired`,
    operationId: 'storage.resources.search',
    userId: 'local',
    workspaceId: 'local',
    taskId: 'trial-expired',
    permissions: ['read'],
    issuedAt: nowMs - 7_200_000,
    expiresAt: nowMs - 3_600_000,
    ephemeralV2ProcessOnly: true,
    disposition: 'non-recoverable',
  }
  const expiredSession = {
    url: 'http://127.0.0.1:47291/rpc',
    token: 'tok_synth_expired_session_0001',
    userId: 'local',
    workspaceId: 'local',
    entry: 'vscode',
    issuedAt: nowMs - 7_200_000,
    expires: nowMs - 1_800_000,
    disposition: 'non-recoverable',
  }
  const expiredLink = {
    url: 'http://127.0.0.1:47292/#nonce_synth_expired_120s',
    issuedAt: nowMs - 300_000,
    expiresAt: nowMs - 180_000,
    singleUse: true,
    disposition: 'non-recoverable',
  }
  const staleConsole = {
    pid: 999991,
    origin: 'http://127.0.0.1:47292',
    secret: 'synth_stale_console_secret_not_valid_43_chars',
    stale: true,
  }

  writePrivateFile(join(sessionsDir, 'temp-grants.json'), canonicalJson([expiredGrant]), 0o600)
  writePrivateFile(join(sessionsDir, 'session-expired.json'), canonicalJson(expiredSession), 0o600)
  writePrivateFile(join(sessionsDir, 'launch-links.json'), canonicalJson([expiredLink]), 0o600)
  writePrivateFile(join(stateDir, 'console.json'), canonicalJson(staleConsole), 0o600)

  // Also add a dead-pid discovery file in uni-state/instances if uni-state exists or create it for pruning check
  const deadPidFile = join(baseDir, 'uni-state', 'instances', '999992.json')
  writePrivateFile(deadPidFile, canonicalJson({
    id: `dead-instance-${scenario}`,
    pid: 999992,
    port: 47299,
    host: '127.0.0.1',
    serverUrl: 'http://127.0.0.1:47299',
    wsUrl: 'ws://127.0.0.1:47299',
    vaultRoot: './workspace',
    startedAt: new Date(nowMs - 86_400_000).toISOString(),
    version: '2.0.0',
  }), 0o600)

  return {
    expiredGrantIds: [expiredGrant.id],
    expiredSessionFiles: ['state/sessions/session-expired.json'],
    expiredLinkCount: 1,
    stalePidFiles: ['uni-state/instances/999992.json', 'state/console.json'],
  }
}

function seedWorkspaceData(baseDir, scenario, nowMs) {
  const wsDir = join(baseDir, 'workspace')
  const unimapDir = join(wsDir, '.unimap')
  const productsDir = join(wsDir, 'products')
  const profileDir = join(wsDir, 'profile')
  const configHomeUnimap = join(baseDir, 'config-home', 'unimap')

  mkdirSync(unimapDir, { recursive: true, mode: 0o700 })
  mkdirSync(productsDir, { recursive: true, mode: 0o700 })
  mkdirSync(profileDir, { recursive: true, mode: 0o700 })
  mkdirSync(configHomeUnimap, { recursive: true, mode: 0o700 })

  const docUm = canonicalJson({
    format: 'json',
    version: '2.0.0',
    app: 'OneLook',
    root: {
      id: 'root-node',
      text: 'Union 2.0.0 合成思维导图基线',
      children: [{ id: 'child-1', text: '保留节点 alpha' }],
    },
  })
  const sourceMd = '旧原文\r\n\r\nUnion 2.0.0 保留段落（含 CRLF 字节校验）。\r\n'
  const productUm = canonicalJson({
    format: 'json',
    version: '2.0.0',
    app: 'Union-Unique',
    root: { id: 'prod-1', text: '独立制品导出样本' },
  })
  const localDraft = canonicalJson({
    identity: 'unimap://rehearsal/document',
    base: 'document.um',
    content: 'pending-v2-draft',
    savedAt: nowMs,
  })
  const vaultsJson = canonicalJson({
    version: 1,
    vaults: [{ id: 'local', name: 'Synthetic Rehearsal Vault', path: 'workspace', lastOpenedAt: nowMs }],
  })

  writePrivateFile(join(wsDir, 'document.um'), docUm, 0o600)
  writePrivateFile(join(wsDir, 'source.md'), sourceMd, 0o600)
  writePrivateFile(join(productsDir, 'old.um'), productUm, 0o600)
  writePrivateFile(join(profileDir, 'local-draft.json'), localDraft, 0o600)
  writePrivateFile(join(configHomeUnimap, 'vaults.json'), vaultsJson, 0o600)

  const kernelsDbPath = join(unimapDir, 'kernels.db')
  const db = new DatabaseSync(kernelsDbPath)
  try {
    db.exec(`
      PRAGMA journal_mode = DELETE;
      PRAGMA user_version = 1;
      CREATE TABLE IF NOT EXISTS graph_revisions (
        workspace TEXT, id TEXT, revision TEXT, kind TEXT, payload TEXT,
        PRIMARY KEY(workspace, id, revision)
      );
      CREATE TABLE IF NOT EXISTS dataset_tables (
        workspace TEXT, id TEXT, revision INTEGER, payload TEXT,
        PRIMARY KEY(workspace, id, revision)
      );
      CREATE TABLE IF NOT EXISTS tensor_refs (
        id TEXT PRIMARY KEY, mode TEXT, target_id TEXT, revision INTEGER
      );
    `)
    db.prepare('INSERT INTO graph_revisions VALUES (?,?,?,?,?)')
      .run('local', 'source', 'r1', 'value', JSON.stringify({ v: 1, kind: 'value', type: 'text', value: 'before' }))
    db.prepare('INSERT INTO dataset_tables VALUES (?,?,?,?)')
      .run('local', 'study', 1, JSON.stringify({ columns: ['a', 'b'], rows: [{ id: 'row-1', a: 'ref:r1', b: '007' }] }))
    db.prepare('INSERT INTO tensor_refs VALUES (?,?,?,?)')
      .run('ref-pinned-1', 'pinned', 'study', 1)
  } finally {
    db.close()
  }

  return {
    documents: ['workspace/document.um', 'workspace/source.md', 'workspace/products/old.um', 'workspace/profile/local-draft.json'],
    kernelsDb: 'workspace/.unimap/kernels.db',
    vaultsRegistry: 'config-home/unimap/vaults.json',
    graphRevisions: ['r1'],
    tensorRevisions: [1],
  }
}

export function buildScenarioFixture({ scenario, outDir, nowMs = DEFAULT_SYNTHETIC_NOW_MS, signingKey } = {}) {
  if (!SCENARIO_IDS.includes(scenario)) {
    throw Object.assign(new Error(`Unknown scenario: ${scenario}`), { code: 'UNKNOWN_SCENARIO' })
  }
  if (!outDir) {
    throw Object.assign(new Error('outDir is required'), { code: 'INVALID_REQUEST' })
  }
  const spec = SCENARIO_SPECS[scenario]
  mkdirSync(outDir, { mode: 0o700 })

  const stateDir = join(outDir, 'state')
  let installed = []
  let dataReceipt = null
  let flowReceipts = []
  let releaseFiles = []
  let shortcuts = []
  let expiredArtifacts = null
  let workspaceSummary = null

  const hasPackages = spec.engines.length > 0 || spec.views.length > 0
  const signedBundle = spec.hasReleaseDir || hasPackages
    ? buildSignedOfflineBundle({ scenario, signingKey })
    : null

  if (spec.hasReleaseDir && signedBundle) {
    releaseFiles = seedReleaseDir(outDir, scenario, signedBundle)
  }
  if (hasPackages && signedBundle) {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    installed = seedInstalledSqlite(stateDir, scenario, signedBundle)
    if (spec.engines.includes('unidataengine')) {
      dataReceipt = seedDataEngineSqlite(stateDir, scenario, nowMs)
    }
    if (spec.engines.includes('uniflowengine')) {
      flowReceipts = seedFlowEngineSqlite(stateDir, scenario, nowMs, dataReceipt)
    }
    seedTraceRing(stateDir, scenario, nowMs)
  }
  if (spec.hasShortcuts) {
    shortcuts = seedShortcutsAndDiscovery(outDir, scenario, nowMs)
  }
  if (spec.hasExpiredGrants) {
    expiredArtifacts = seedExpiredTempGrants(outDir, scenario, nowMs)
  }
  if (spec.hasWorkspaceData) {
    workspaceSummary = seedWorkspaceData(outDir, scenario, nowMs)
  }

  const manifestBody = {
    schemaVersion: 1,
    scenario,
    title: spec.title,
    baselineTag: BASELINE_TAG,
    baselineCommit: BASELINE_COMMIT,
    generatedAtMs: nowMs,
    installedPackages: installed.map(item => ({
      id: item.manifest.id,
      kind: item.manifest.kind,
      version: item.manifest.version,
      slot: item.slot,
      previousVersion: item.previous?.manifest.version ?? null,
    })),
    releaseFiles,
    dataReceipt,
    flowReceipts,
    shortcuts: shortcuts.map(s => ({ command: s.command, owner: s.owner })),
    expiredArtifacts,
    workspaceSummary,
  }
  const payloadSha256 = sha256Hex(canonicalJson(manifestBody))
  const manifest = { ...manifestBody, payloadSha256 }
  writePrivateFile(join(outDir, 'fixture-manifest.json'), canonicalJson(manifest), 0o600)
  return manifest
}
