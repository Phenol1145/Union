import { createPublicKey, verify } from 'node:crypto'
import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DEFAULT_SYNTHETIC_NOW_MS, canonicalJson, sha256Hex } from './fixtures.mjs'
import {
  BASELINE_TAG,
  MIGRATION_MATRIX,
  RESERVED_CLI_SHORTCUTS,
  SCENARIO_SPECS,
  classifyRule,
} from './matrix.mjs'

const SIDECAR_RE = /\.(?:db|sqlite|sqlite3)-(?:wal|shm|journal)$/i

function fail(code, message, details = {}) {
  const err = new Error(`${code}: ${message}`)
  err.code = code
  err.details = details
  return err
}

export function assertOutside(source, target) {
  const rel = relative(source, target)
  if (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)) {
    throw fail('NESTED_DESTINATION', `Destination ${target} cannot be nested inside ${source}`)
  }
  return target
}

export async function inventoryTree(rootPath) {
  const stat = await lstat(rootPath).catch(err => {
    if (err?.code === 'ENOENT') throw fail('ENOENT', `Missing directory: ${rootPath}`)
    throw err
  })
  if (!stat.isDirectory()) throw fail('UNSAFE_ENTRY', `Not a directory: ${rootPath}`)
  const root = await realpath(rootPath)
  const files = []
  const directories = []

  async function walk(relDir) {
    const absDir = relDir ? join(root, relDir) : root
    const entries = await readdir(absDir, { withFileTypes: true })
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name
      const abs = join(root, rel)
      const entryStat = await lstat(abs)
      if (entryStat.isSymbolicLink()) {
        throw fail('UNSAFE_ENTRY', `Symbolic link rejected: ${rel}`, { path: rel })
      }
      if (entryStat.isDirectory()) {
        directories.push(rel)
        await walk(rel)
      } else if (entryStat.isFile()) {
        if (entryStat.nlink !== 1) {
          throw fail('UNSAFE_ENTRY', `Hard-linked file rejected: ${rel}`, { path: rel })
        }
        if (SIDECAR_RE.test(rel)) {
          throw fail('DATABASE_SIDECAR', `Uncommitted SQLite sidecar present: ${rel}`, { path: rel })
        }
        const bytes = await readFile(abs)
        files.push({
          path: rel,
          size: bytes.length,
          sha256: sha256Hex(bytes),
        })
      } else {
        throw fail('UNSAFE_ENTRY', `Unsupported filesystem entry: ${rel}`, { path: rel })
      }
    }
  }

  await walk('')
  return {
    directories,
    files,
    fileDigests: files.map(f => [f.path, f.sha256]),
  }
}

export function compareStates(beforeInventory, afterInventory) {
  const beforeMap = new Map(beforeInventory.files.map(f => [f.path, f]))
  const afterMap = new Map(afterInventory.files.map(f => [f.path, f]))
  const added = []
  const removed = []
  const modified = []
  const unchanged = []

  for (const [path, afterEntry] of afterMap) {
    const beforeEntry = beforeMap.get(path)
    if (!beforeEntry) {
      added.push(path)
    } else if (beforeEntry.sha256 !== afterEntry.sha256 || beforeEntry.size !== afterEntry.size) {
      modified.push({
        path,
        beforeSha256: beforeEntry.sha256,
        afterSha256: afterEntry.sha256,
      })
    } else {
      unchanged.push(path)
    }
  }
  for (const path of beforeMap.keys()) {
    if (!afterMap.has(path)) removed.push(path)
  }

  return {
    equal: added.length === 0 && removed.length === 0 && modified.length === 0,
    added: added.sort(),
    removed: removed.sort(),
    modified,
    unchanged: unchanged.sort(),
  }
}

function readSqliteReadonly(dbPath, inspect) {
  const db = new DatabaseSync(dbPath, { readOnly: true, allowExtension: false })
  try {
    db.exec('PRAGMA trusted_schema = OFF; PRAGMA query_only = ON;')
    const qc = db.prepare('PRAGMA quick_check').get()
    if (qc?.quick_check !== 'ok') {
      throw fail('DATABASE_CORRUPT', `SQLite quick_check failed for ${dbPath}`)
    }
    const fk = db.prepare('PRAGMA foreign_key_check').all()
    if (fk.length > 0) {
      throw fail('DATABASE_CORRUPT', `SQLite foreign_key_check failed for ${dbPath}`)
    }
    return inspect(db)
  } finally {
    db.close()
  }
}

async function verifyReleaseDirectory(fixtureDir, inventory) {
  const releaseDir = join(fixtureDir, 'release')
  const fileMap = new Map(inventory.files.map(f => [f.path, f]))
  if (!fileMap.has('release/SHA256SUMS')) {
    throw fail('MISSING_FILE', 'Missing release/SHA256SUMS')
  }
  const sumsRaw = await readFile(join(releaseDir, 'SHA256SUMS'), 'utf8')
  const lines = sumsRaw.trim().split('\n').filter(Boolean)
  const listedPaths = new Set()
  for (const line of lines) {
    const match = /^([0-9a-f]{64})  (.+)$/.exec(line)
    if (!match) throw fail('INVALID_CHECKSUMS', `Malformed SHA256SUMS line: ${line}`)
    const [, expectedDigest, relPath] = match
    const invEntry = fileMap.get(`release/${relPath}`)
    if (!invEntry) {
      throw fail('MISSING_FILE', `File listed in SHA256SUMS is missing: release/${relPath}`, { path: relPath })
    }
    if (invEntry.sha256 !== expectedDigest) {
      throw fail('DIGEST_MISMATCH', `SHA256SUMS mismatch for release/${relPath}`, {
        path: `release/${relPath}`,
        expected: expectedDigest,
        actual: invEntry.sha256,
      })
    }
    listedPaths.add(`release/${relPath}`)
  }

  for (const f of inventory.files) {
    if (f.path.startsWith('release/') && f.path !== 'release/SHA256SUMS' && !listedPaths.has(f.path)) {
      throw fail('UNEXPECTED_CONTENT', `Unlisted file in release directory: ${f.path}`, { path: f.path })
    }
  }

  const config = JSON.parse(await readFile(join(releaseDir, 'config.json'), 'utf8'))
  const offline = JSON.parse(await readFile(join(releaseDir, 'offline.json'), 'utf8'))
  const { publisher, payload, signature } = offline.catalog ?? {}
  const pubPem = config.keys?.[publisher]
  if (!pubPem) throw fail('UNKNOWN_PUBLISHER', `Missing public key for publisher ${publisher}`)
  const pubKey = createPublicKey(pubPem)
  if (!verify(null, Buffer.from(payload, 'utf8'), pubKey, Buffer.from(signature, 'base64'))) {
    throw fail('BAD_SIGNATURE', 'Ed25519 signature verification failed for release/offline.json')
  }
  const catalogObj = JSON.parse(payload)
  for (const pkg of catalogObj.packages) {
    for (const desc of pkg.files) {
      const b64 = offline.files?.[desc.sha256]
      if (!b64) throw fail('MISSING_FILE', `Missing blob ${desc.sha256} in offline.json`)
      const bytes = Buffer.from(b64, 'base64')
      if (bytes.length !== desc.size || sha256Hex(bytes) !== desc.sha256) {
        throw fail('DIGEST_MISMATCH', `Catalog blob digest mismatch for ${pkg.manifest.id}:${desc.path}`)
      }
    }
  }

  const wrapperText = await readFile(join(releaseDir, 'unigateway'), 'utf8')
  for (const reserved of RESERVED_CLI_SHORTCUTS) {
    const claimPattern = new RegExp(`(?:alias|exec|bin)\\s+${reserved}\\b`, 'i')
    if (claimPattern.test(wrapperText)) {
      throw fail('CLI_SHORTCUT_CONFLICT', `release/unigateway claims reserved shortcut ${reserved}`)
    }
  }

  return { releaseFileCount: listedPaths.size, catalogPackageCount: catalogObj.packages.length }
}

async function verifyPackageRegistry(fixtureDir, manifest, inventory) {
  const dbPath = join(fixtureDir, 'state/packages/installed.sqlite')
  const fileMap = new Map(inventory.files.map(f => [f.path, f]))
  const installed = readSqliteReadonly(dbPath, db => {
    const row = db.prepare('SELECT generation, packages FROM registry WHERE id = 1').get()
    if (!row) throw fail('INVALID_STATE', 'Missing registry row in installed.sqlite')
    return JSON.parse(row.packages)
  })

  const expectedIds = [...SCENARIO_SPECS[manifest.scenario].engines, ...SCENARIO_SPECS[manifest.scenario].views].sort()
  const actualIds = installed.map(entry => entry.manifest.id).sort()
  if (JSON.stringify(expectedIds) !== JSON.stringify(actualIds)) {
    throw fail('PACKAGE_MISMATCH', `Installed packages mismatch: expected ${expectedIds.join(',')}, got ${actualIds.join(',')}`)
  }

  const verifySlotFiles = (slot, files, ownerId) => {
    const prefix = `state/packages/objects/${slot}/`
    const expectedPaths = new Set()
    for (const desc of files) {
      const rel = `${prefix}${desc.path}`
      const inv = fileMap.get(rel)
      if (!inv) throw fail('MISSING_FILE', `Missing slot file ${rel} for ${ownerId}`)
      if (inv.size !== desc.size || inv.sha256 !== desc.sha256) {
        throw fail('DIGEST_MISMATCH', `Slot file digest mismatch for ${rel}`, { path: rel })
      }
      expectedPaths.add(rel)
    }
    for (const f of inventory.files) {
      if (f.path.startsWith(prefix) && !expectedPaths.has(f.path)) {
        throw fail('UNEXPECTED_CONTENT', `Unexpected file inside package slot: ${f.path}`)
      }
    }
  }

  for (const entry of installed) {
    if (entry.manifest.version !== BASELINE_TAG.slice(1)) {
      throw fail('VERSION_MISMATCH', `Expected v2.0.0 package version for ${entry.manifest.id}, got ${entry.manifest.version}`)
    }
    verifySlotFiles(entry.slot, entry.files, entry.manifest.id)
    if (entry.previous) {
      verifySlotFiles(entry.previous.slot, entry.previous.files, `${entry.manifest.id}@previous`)
    }
  }

  return installed
}

async function verifyReceiptsAndDatabases(fixtureDir, manifest) {
  const spec = SCENARIO_SPECS[manifest.scenario]
  let verifiedDataReceipts = 0
  let verifiedFlowReceipts = 0

  if (spec.engines.includes('unidataengine')) {
    const dataDbPath = join(fixtureDir, 'state/data/unidataengine/data.sqlite')
    verifiedDataReceipts = readSqliteReadonly(dataDbPath, db => {
      const snapshots = db.prepare('SELECT id, revision, digest, original FROM storage_resource_snapshots').all()
      for (const snap of snapshots) {
        if (sha256Hex(snap.original) !== snap.digest) {
          throw fail('DIGEST_MISMATCH', `Snapshot content digest mismatch for ${snap.id}@${snap.revision}`)
        }
      }
      const receipts = db.prepare('SELECT workspace, actor, operation, fingerprint, result FROM storage_resource_receipts').all()
      if (receipts.length === 0) {
        throw fail('MISSING_TASK_RECEIPT', 'No receipts found in storage_resource_receipts')
      }
      if (manifest.dataReceipt) {
        const matched = receipts.find(r => r.operation === manifest.dataReceipt.receiptOperation)
        if (!matched) {
          throw fail('MISSING_TASK_RECEIPT', `Missing expected data receipt ${manifest.dataReceipt.receiptOperation}`)
        }
        const parsed = JSON.parse(matched.result)
        if (parsed.id !== manifest.dataReceipt.receiptId || parsed.revision !== manifest.dataReceipt.revision) {
          throw fail('RECEIPT_MISMATCH', 'Data receipt payload does not match manifest')
        }
      }
      return receipts.length
    })
  }

  if (spec.engines.includes('uniflowengine')) {
    const flowDbPath = join(fixtureDir, 'state/data/uniflowengine/jobs.sqlite')
    verifiedFlowReceipts = readSqliteReadonly(flowDbPath, db => {
      const jobs = db.prepare('SELECT operationId, jobId, status, receiptId, resultRef, reason FROM flow_jobs').all()
      const audits = db.prepare('SELECT operationId, status FROM flow_audit').all()
      if (jobs.length === 0 || audits.length === 0) {
        throw fail('MISSING_TASK_RECEIPT', 'Missing flow_jobs or flow_audit records')
      }
      for (const expected of manifest.flowReceipts ?? []) {
        const row = jobs.find(j => j.operationId === expected.operationId)
        if (!row) {
          throw fail('MISSING_TASK_RECEIPT', `Missing flow job receipt ${expected.operationId}`)
        }
        if (row.jobId !== expected.jobId || row.status !== expected.status || row.receiptId !== expected.receiptId) {
          throw fail('RECEIPT_MISMATCH', `Flow job ${expected.operationId} does not match manifest`)
        }
      }
      return jobs.length
    })
  }

  if (spec.hasWorkspaceData) {
    const kernelsPath = join(fixtureDir, 'workspace/.unimap/kernels.db')
    readSqliteReadonly(kernelsPath, db => {
      const uv = db.prepare('PRAGMA user_version').get()
      if (!uv || uv.user_version < 1) throw fail('INVALID_STATE', 'kernels.db missing PRAGMA user_version')
      const graphs = db.prepare('SELECT revision FROM graph_revisions').all()
      const tables = db.prepare('SELECT revision FROM dataset_tables').all()
      const refs = db.prepare('SELECT id, mode FROM tensor_refs').all()
      if (!graphs.length || !tables.length || !refs.length) {
        throw fail('INVALID_STATE', 'Missing workspace graph/table/tensor seed records')
      }
    })
  }

  return { verifiedDataReceipts, verifiedFlowReceipts }
}

async function verifyShortcuts(fixtureDir) {
  const registryPath = join(fixtureDir, 'shortcuts/registry.json')
  const registry = JSON.parse(await readFile(registryPath, 'utf8'))
  for (const entry of registry.entries) {
    const normalized = entry.command.toLowerCase()
    if (RESERVED_CLI_SHORTCUTS.includes(normalized) && entry.owner !== 'unidataengine') {
      throw fail('CLI_SHORTCUT_CONFLICT', `Reserved command ${entry.command} owned by ${entry.owner}, expected unidataengine`)
    }
    if (!RESERVED_CLI_SHORTCUTS.includes(normalized) && entry.owner === 'unidataengine') {
      throw fail('CLI_SHORTCUT_CONFLICT', `Unexpected unidataengine command ${entry.command}`)
    }
  }
  const seen = new Set()
  for (const entry of registry.entries) {
    const key = entry.command.toLowerCase()
    if (seen.has(key)) throw fail('CLI_SHORTCUT_CONFLICT', `Duplicate CLI shortcut ${entry.command}`)
    seen.add(key)
  }
  return { shortcutCount: registry.entries.length }
}

async function verifyNonRecoverableBoundaries(fixtureDir, nowMs) {
  const tempGrants = JSON.parse(await readFile(join(fixtureDir, 'state/sessions/temp-grants.json'), 'utf8'))
  const expiredSession = JSON.parse(await readFile(join(fixtureDir, 'state/sessions/session-expired.json'), 'utf8'))
  const launchLinks = JSON.parse(await readFile(join(fixtureDir, 'state/sessions/launch-links.json'), 'utf8'))

  const ruleGrant = classifyRule('NON_RECOVERABLE_EXPIRED_TEMP_GRANTS')
  const ruleSession = classifyRule('NON_RECOVERABLE_EXPIRED_SESSIONS_AND_LINKS')

  for (const grant of tempGrants) {
    if (grant.expiresAt <= nowMs && grant.disposition !== ruleGrant.disposition) {
      throw fail('INVALID_DISPOSITION', `Expired temp grant ${grant.id} must be non-recoverable`)
    }
  }
  if (expiredSession.expires <= nowMs && expiredSession.disposition !== ruleSession.disposition) {
    throw fail('INVALID_DISPOSITION', 'Expired session must be non-recoverable')
  }
  for (const link of launchLinks) {
    if (link.expiresAt <= nowMs && link.disposition !== ruleSession.disposition) {
      throw fail('INVALID_DISPOSITION', 'Expired launch link must be non-recoverable')
    }
  }
  return {
    expiredGrantCount: tempGrants.length,
    expiredLinkCount: launchLinks.length,
  }
}

export async function verifyFixtureIntegrity(fixtureDir, { nowMs = DEFAULT_SYNTHETIC_NOW_MS } = {}) {
  const absDir = resolve(fixtureDir)
  const inventory = await inventoryTree(absDir)
  const manifest = JSON.parse(await readFile(join(absDir, 'fixture-manifest.json'), 'utf8'))
  const { payloadSha256, ...body } = manifest
  const computed = sha256Hex(canonicalJson(body))
  if (computed !== payloadSha256) {
    throw fail('DIGEST_MISMATCH', 'fixture-manifest.json payloadSha256 mismatch', {
      expected: payloadSha256,
      actual: computed,
    })
  }
  const spec = SCENARIO_SPECS[manifest.scenario]
  if (!spec) throw fail('UNKNOWN_SCENARIO', `Invalid scenario in manifest: ${manifest.scenario}`)

  let releaseSummary = { releaseFileCount: 0, catalogPackageCount: 0 }
  if (spec.hasReleaseDir) {
    releaseSummary = await verifyReleaseDirectory(absDir, inventory)
  }

  let installed = []
  if (spec.engines.length > 0 || spec.views.length > 0) {
    installed = await verifyPackageRegistry(absDir, manifest, inventory)
  }

  const receipts = await verifyReceiptsAndDatabases(absDir, manifest)
  const shortcuts = spec.hasShortcuts ? await verifyShortcuts(absDir) : { shortcutCount: 0 }
  const nonRecoverable = spec.hasExpiredGrants
    ? await verifyNonRecoverableBoundaries(absDir, nowMs)
    : { expiredGrantCount: 0, expiredLinkCount: 0 }

  return {
    ok: true,
    scenario: manifest.scenario,
    baselineTag: manifest.baselineTag,
    fileCount: inventory.files.length,
    payloadSha256,
    installedCount: installed.length,
    ...releaseSummary,
    ...receipts,
    ...shortcuts,
    ...nonRecoverable,
    matrixRuleCount: MIGRATION_MATRIX.length,
  }
}
