import { randomUUID } from 'node:crypto'
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync,
  rmdirSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { computeUiBundleDigest } from '@uni/gateway-packages/ui'
import { WORKBENCH_PACKAGE_ID, sha256Hex } from './splitFormat.mjs'
import { assertCompatibility, safeRelPath, verifyArtifactFiles } from './verifyArtifact.mjs'

export const WORKBENCH_SCHEMA_VERSION = 1

export class WorkbenchLifecycleError extends Error {
  constructor(code, message, details = {}) {
    super(`${code}: ${message}`)
    this.name = 'WorkbenchLifecycleError'
    this.code = code
    this.details = Object.freeze({ ...details })
  }
}

function wbFail(code, message, details = {}) {
  throw new WorkbenchLifecycleError(code, message, details)
}

export function wbCheck(condition, code, message, details = {}) {
  if (!condition) wbFail(code, message, details)
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === null || proto === Object.prototype
}

function ensurePrivateDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = lstatSync(dir)
  wbCheck(stat.isDirectory() && !stat.isSymbolicLink(), 'UNSAFE_STATE', `Not a directory: ${dir}`)
  if (process.platform !== 'win32') {
    wbCheck(stat.uid === process.getuid(), 'UNSAFE_STATE', `Directory owner mismatch: ${dir}`)
  }
}

function assertPrivateFile(file) {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return null
  wbCheck(
    stat.isFile() &&
      !stat.isSymbolicLink() &&
      stat.nlink === 1 &&
      (process.platform === 'win32' || (stat.uid === process.getuid() && (stat.mode & 0o077) === 0)),
    'UNSAFE_STATE',
    `Unsafe private file: ${file}`,
  )
  return stat
}

function writePrivateJsonAtomic(file, payload) {
  const dir = dirname(file)
  ensurePrivateDir(dir)
  const temp = join(dir, `.tmp-wb-${process.pid}-${randomUUID()}`)
  try {
    writeFileSync(temp, JSON.stringify(payload, null, 2) + '\n', { flag: 'wx', mode: 0o600, flush: true })
    if (process.platform !== 'win32') chmodSync(temp, 0o600)
    renameSync(temp, file)
  } catch (error) {
    try {
      unlinkSync(temp)
    } catch {
      /* ignore */
    }
    throw error
  }
}

export function workbenchStatePaths(stateDir) {
  const root = resolve(stateDir)
  const wbDir = join(root, 'workbench')
  return {
    root,
    wbDir,
    stateFile: join(wbDir, 'state.json'),
    journalFile: join(wbDir, 'journal.json'),
    slotsDir: join(wbDir, 'slots'),
    dataDir: join(wbDir, 'data'),
  }
}

function readWorkbenchStateRecord(stateDir) {
  const paths = workbenchStatePaths(stateDir)
  const dirStat = lstatSync(paths.wbDir, { throwIfNoEntry: false })
  if (!dirStat) return null
  wbCheck(dirStat.isDirectory() && !dirStat.isSymbolicLink(), 'UNSAFE_STATE', 'Workbench state dir is unsafe')
  if (process.platform !== 'win32') {
    wbCheck(dirStat.uid === process.getuid(), 'UNSAFE_STATE', 'Workbench state dir owner mismatch')
  }
  if (!assertPrivateFile(paths.stateFile)) return null
  let parsed
  try {
    parsed = JSON.parse(readFileSync(paths.stateFile, 'utf8'))
  } catch {
    wbFail('INVALID_STATE', 'Malformed workbench state.json')
  }
  wbCheck(isPlainObject(parsed) && parsed.schemaVersion === WORKBENCH_SCHEMA_VERSION, 'INVALID_STATE', 'Invalid workbench state schemaVersion')
  return parsed
}

function readWorkbenchJournal(stateDir) {
  const paths = workbenchStatePaths(stateDir)
  if (!assertPrivateFile(paths.journalFile)) return null
  try {
    const parsed = JSON.parse(readFileSync(paths.journalFile, 'utf8'))
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function collectRegularFiles(rootDir, prefix = '') {
  const absDir = prefix ? join(rootDir, prefix) : rootDir
  const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const found = []
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    safeRelPath(rel)
    const abs = join(rootDir, rel)
    const stat = lstatSync(abs)
    wbCheck(!stat.isSymbolicLink(), 'UNSAFE_PATH', `Symlink not allowed in workbench payload: ${rel}`)
    if (stat.isDirectory()) {
      found.push(...collectRegularFiles(rootDir, rel))
    } else if (stat.isFile()) {
      wbCheck(stat.nlink === 1, 'UNSAFE_PATH', `Hardlink not allowed in workbench payload: ${rel}`)
      found.push(rel)
    } else {
      wbFail('UNSAFE_PATH', `Unsupported entry in workbench payload: ${rel}`)
    }
  }
  return found
}

function pruneWorkbenchSlot(slotDir, assets = []) {
  if (!existsSync(slotDir)) return false
  let retained = false
  const parents = new Set([slotDir])
  const relList = ['workbench-manifest.json', ...assets.map(a => a.path)]
  for (const rel of relList) {
    try {
      const parts = safeRelPath(rel).split('/')
      const abs = join(slotDir, ...parts)
      const stat = lstatSync(abs, { throwIfNoEntry: false })
      if (!stat) continue
      if (stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1) {
        unlinkSync(abs)
        for (let d = dirname(abs); !parents.has(d) && d.length >= slotDir.length; d = dirname(d)) {
          parents.add(d)
        }
      } else {
        retained = true
      }
    } catch {
      retained = true
    }
  }
  for (const dir of [...parents].sort((a, b) => b.length - a.length)) {
    try {
      rmdirSync(dir)
    } catch {
      retained = true
    }
  }
  return retained
}

export function verifyWorkbenchPayload(payloadDir, { expectedDigest, hostCompat = {} } = {}) {
  const resolved = resolve(payloadDir)
  const rootStat = lstatSync(resolved, { throwIfNoEntry: false })
  wbCheck(Boolean(rootStat) && rootStat.isDirectory() && !rootStat.isSymbolicLink(), 'WORKBENCH_ASSETS_MISSING', `Missing workbench payload dir: ${payloadDir}`)
  const targetDir = realpathSync(resolved)

  const manifestFile = join(targetDir, 'workbench-manifest.json')
  const mStat = lstatSync(manifestFile, { throwIfNoEntry: false })
  wbCheck(Boolean(mStat) && mStat.isFile() && !mStat.isSymbolicLink() && mStat.nlink === 1, 'WORKBENCH_ASSETS_MISSING', 'Missing workbench-manifest.json')

  let wbManifest
  try {
    wbManifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
  } catch {
    wbFail('INVALID_MANIFEST', 'Malformed workbench-manifest.json')
  }

  wbCheck(isPlainObject(wbManifest) && wbManifest.schemaVersion === 1, 'INVALID_MANIFEST', 'Invalid workbench-manifest.json schemaVersion')
  wbCheck(wbManifest.id === WORKBENCH_PACKAGE_ID && wbManifest.kind === 'workbench-ui', 'OWNERSHIP_VIOLATION', 'Package is not union.workbench')
  wbCheck(wbManifest.forbidsManagementPrivileges === true, 'OWNERSHIP_VIOLATION', 'Workbench must forbid management privileges')
  wbCheck(
    Array.isArray(wbManifest.permissions) &&
      !wbManifest.permissions.includes('local-admin') &&
      !wbManifest.permissions.some(p => String(p).startsWith('management:')),
    'OWNERSHIP_VIOLATION',
    'Workbench permissions must not escalate to local-admin or management:*',
  )

  assertCompatibility(
    {
      id: wbManifest.id,
      platforms: ['*'],
      compat: {
        gatewayClientCompat: wbManifest.gatewayClientCompat,
        hostApiCompat: wbManifest.hostApiCompat,
      },
    },
    hostCompat,
  )

  wbCheck(Array.isArray(wbManifest.assets) && wbManifest.assets.length > 0, 'INVALID_MANIFEST', 'Empty workbench assets')
  wbCheck(computeUiBundleDigest(wbManifest.assets) === wbManifest.bundleDigest, 'DIGEST_MISMATCH', 'Workbench bundleDigest mismatch')
  if (expectedDigest !== undefined) {
    wbCheck(wbManifest.bundleDigest === expectedDigest, 'DIGEST_MISMATCH', 'Expected workbench bundleDigest mismatch')
  }

  const expectedPaths = new Set(['workbench-manifest.json'])
  const assetsByPath = new Map()
  let totalBytes = 0
  const forbiddenPatterns = [
    { name: 'admin-state-file', re: /\bconsole\.json\b/ },
    { name: 'active-server-pointer', re: /\bactive-server\.json\b/ },
    { name: 'admin-token-kind', re: /\bmanagement-admin\b/ },
    { name: 'publisher-secret-env', re: /\bUNION_PUBLISHER_FILE\b/ },
    { name: 'management-ui-id', re: /\bunigateway\.management-ui\b/ },
  ]

  for (const asset of wbManifest.assets) {
    safeRelPath(asset.path)
    expectedPaths.add(asset.path)
    const abs = join(targetDir, ...asset.path.split('/'))
    const stat = lstatSync(abs, { throwIfNoEntry: false })
    wbCheck(Boolean(stat) && stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, 'WORKBENCH_ASSETS_MISSING', `Missing workbench asset: ${asset.path}`)
    const bytes = readFileSync(abs)
    wbCheck(bytes.length === asset.size && sha256Hex(bytes) === asset.sha256, 'DIGEST_MISMATCH', `Workbench asset digest mismatch: ${asset.path}`, {
      path: asset.path,
    })
    totalBytes += bytes.length
    if (/\.(?:html|js|css)$/i.test(asset.path)) {
      const text = bytes.toString('utf8')
      for (const rule of forbiddenPatterns) {
        wbCheck(!rule.re.test(text), 'OWNERSHIP_VIOLATION', `Forbidden marker (${rule.name}) in ${asset.path}`)
      }
    }
    assetsByPath.set(asset.path, { ...asset, absPath: abs })
  }

  wbCheck(assetsByPath.has('index.html'), 'INVALID_MANIFEST', 'Workbench missing index.html')
  wbCheck(assetsByPath.has('LICENSE') && assetsByPath.has('THIRD_PARTY_NOTICES.md'), 'MISSING_NOTICES', 'Workbench missing LICENSE or THIRD_PARTY_NOTICES.md')
  const noticesText = readFileSync(assetsByPath.get('THIRD_PARTY_NOTICES.md').absPath, 'utf8')
  wbCheck(/OneLook/i.test(noticesText) && /MIT/i.test(noticesText) && /QingJ/i.test(noticesText), 'MISSING_NOTICES', 'Workbench notices missing OneLook MIT attribution')

  for (const rel of collectRegularFiles(targetDir)) {
    wbCheck(expectedPaths.has(rel), 'UNEXPECTED_CONTENT', `Unexpected file in workbench payload: ${rel}`, { path: rel })
  }

  return {
    dir: targetDir,
    manifest: wbManifest,
    manifestRaw: readFileSync(manifestFile),
    assetsByPath,
    bundleDigest: wbManifest.bundleDigest,
    totalBytes,
  }
}

export function verifySignedWorkbenchArtifact(artifactDir, { keys, expectedDigest, hostCompat = {} } = {}) {
  const splitVerified = verifyArtifactFiles(artifactDir, {
    keys,
    expectedBundleDigest: expectedDigest,
    hostCompat,
  })
  wbCheck(splitVerified.manifest.id === WORKBENCH_PACKAGE_ID, 'OWNERSHIP_VIOLATION', `Expected ${WORKBENCH_PACKAGE_ID}, got ${splitVerified.manifest.id}`)
  const payloadVerified = verifyWorkbenchPayload(join(splitVerified.dir, 'payload'), {
    expectedDigest: splitVerified.manifest.workbenchBundleDigest,
    hostCompat,
  })
  return {
    ...splitVerified,
    payload: payloadVerified,
  }
}

export function inspectWorkbenchInstallation(stateDir, { verify = true, hostCompat = {} } = {}) {
  const paths = workbenchStatePaths(stateDir)
  let record
  try {
    record = readWorkbenchStateRecord(paths.root)
  } catch (error) {
    return {
      installed: false,
      id: WORKBENCH_PACKAGE_ID,
      version: null,
      bundleDigest: null,
      workbenchBundleDigest: null,
      generation: 0,
      slot: null,
      slotDir: null,
      verified: false,
      previous: null,
      interruptedJournal: readWorkbenchJournal(paths.root),
      error: error?.code ?? 'INVALID_STATE',
    }
  }

  const journal = readWorkbenchJournal(paths.root)
  if (!record || record.installed !== true) {
    return {
      installed: false,
      id: WORKBENCH_PACKAGE_ID,
      version: null,
      bundleDigest: null,
      workbenchBundleDigest: null,
      generation: Number.isSafeInteger(record?.generation) ? record.generation : 0,
      slot: null,
      slotDir: null,
      verified: false,
      previous: null,
      interruptedJournal: journal,
      error: null,
    }
  }

  const slotValid = typeof record.slot === 'string' && /^[a-f0-9-]{36}$/.test(record.slot)
  if (!slotValid) {
    return {
      installed: true,
      id: record.id ?? WORKBENCH_PACKAGE_ID,
      version: record.version ?? null,
      bundleDigest: record.bundleDigest ?? null,
      workbenchBundleDigest: record.workbenchBundleDigest ?? null,
      generation: Number.isSafeInteger(record.generation) ? record.generation : 1,
      slot: null,
      slotDir: null,
      verified: false,
      previous: record.previous ?? null,
      interruptedJournal: journal,
      error: 'UNSAFE_PATH',
    }
  }

  const slotDir = join(paths.slotsDir, record.slot)
  if (!verify) {
    return {
      installed: true,
      id: record.id ?? WORKBENCH_PACKAGE_ID,
      version: record.version ?? null,
      bundleDigest: record.bundleDigest ?? null,
      workbenchBundleDigest: record.workbenchBundleDigest ?? null,
      generation: record.generation ?? 1,
      slot: record.slot,
      slotDir,
      verified: false,
      previous: record.previous ?? null,
      interruptedJournal: journal,
      error: null,
    }
  }

  try {
    const verifiedPayload = verifyWorkbenchPayload(slotDir, {
      expectedDigest: record.workbenchBundleDigest,
      hostCompat,
    })
    wbCheck(verifiedPayload.manifest.version === record.version, 'DIGEST_MISMATCH', 'Workbench slot version mismatch with state.json')
    return {
      installed: true,
      id: verifiedPayload.manifest.id,
      version: verifiedPayload.manifest.version,
      bundleDigest: record.bundleDigest ?? verifiedPayload.bundleDigest,
      workbenchBundleDigest: verifiedPayload.bundleDigest,
      generation: record.generation ?? 1,
      slot: record.slot,
      slotDir,
      manifest: verifiedPayload.manifest,
      assetsByPath: verifiedPayload.assetsByPath,
      verified: true,
      previous: record.previous ?? null,
      interruptedJournal: journal,
      error: null,
    }
  } catch (error) {
    return {
      installed: true,
      id: record.id ?? WORKBENCH_PACKAGE_ID,
      version: record.version ?? null,
      bundleDigest: record.bundleDigest ?? null,
      workbenchBundleDigest: record.workbenchBundleDigest ?? null,
      generation: record.generation ?? 1,
      slot: record.slot,
      slotDir,
      manifest: null,
      verified: false,
      previous: record.previous ?? null,
      interruptedJournal: journal,
      error: error?.code ?? 'DIGEST_MISMATCH',
    }
  }
}

export function planWorkbenchInstall({ stateDir, artifactDir, keys, hostCompat = {}, ttlMs = 300_000 } = {}) {
  const verified = verifySignedWorkbenchArtifact(artifactDir, { keys, hostCompat })
  const current = inspectWorkbenchInstallation(stateDir, { verify: false })
  const planId = 'wbplan_' + randomUUID()
  const createdAt = Date.now()
  const expiresAt = createdAt + ttlMs
  return Object.freeze({
    planId,
    action: 'workbench.install',
    id: WORKBENCH_PACKAGE_ID,
    from: current.installed ? current.version : null,
    to: verified.manifest.version,
    bundleDigest: verified.manifest.bundleDigest,
    workbenchBundleDigest: verified.payload.bundleDigest,
    bytes: verified.payload.totalBytes,
    artifactDir: verified.dir,
    createdAt,
    expiresAt,
  })
}

export function installWorkbench({
  stateDir,
  artifactDir,
  keys,
  hostCompat = {},
  plan,
  confirm,
  fault,
  expectedDigest,
} = {}) {
  if (plan) {
    wbCheck(confirm === plan.planId, 'CONFIRMATION_REQUIRED', 'Workbench plan confirmation mismatch')
    wbCheck(Date.now() < plan.expiresAt, 'PLAN_EXPIRED', 'Workbench install plan expired')
  }
  const sourceArtifactDir = artifactDir ?? plan?.artifactDir
  const verified = verifySignedWorkbenchArtifact(sourceArtifactDir, {
    keys,
    expectedDigest: plan?.bundleDigest ?? expectedDigest,
    hostCompat,
  })

  const paths = workbenchStatePaths(stateDir)
  ensurePrivateDir(paths.root)
  ensurePrivateDir(paths.wbDir)
  ensurePrivateDir(paths.slotsDir)
  ensurePrivateDir(paths.dataDir)

  const existingJournal = readWorkbenchJournal(paths.root)
  wbCheck(!existingJournal, 'BUSY', 'Interrupted workbench upgrade journal pending; run recoverWorkbench first')

  const previousState = readWorkbenchStateRecord(paths.root)
  const nextGeneration = (Number.isSafeInteger(previousState?.generation) ? previousState.generation : 0) + 1
  const slot = randomUUID()
  const slotDir = join(paths.slotsDir, slot)
  mkdirSync(slotDir, { mode: 0o700 })

  writePrivateJsonAtomic(paths.journalFile, {
    schemaVersion: 1,
    phase: 'staging',
    targetSlot: slot,
    targetVersion: verified.manifest.version,
    targetBundleDigest: verified.manifest.bundleDigest,
    startedAt: new Date().toISOString(),
  })

  let switched = false
  try {
    for (const asset of verified.payload.manifest.assets) {
      const parts = safeRelPath(asset.path).split('/')
      const fileName = parts.pop()
      let parent = slotDir
      for (const part of parts) {
        parent = join(parent, part)
        mkdirSync(parent, { recursive: true, mode: 0o700 })
      }
      const bytes = readFileSync(verified.payload.assetsByPath.get(asset.path).absPath)
      writeFileSync(join(parent, fileName), bytes, { flag: 'wx', mode: 0o644, flush: true })
    }
    writeFileSync(join(slotDir, 'workbench-manifest.json'), verified.payload.manifestRaw, {
      flag: 'wx',
      mode: 0o644,
      flush: true,
    })

    verifyWorkbenchPayload(slotDir, {
      expectedDigest: verified.payload.bundleDigest,
      hostCompat,
    })

    if (fault === 'interrupt-after-stage') {
      wbFail('INSTALL_INTERRUPTED', 'Simulated crash during union.workbench staged upgrade before atomic switch')
    }

    const previousSlot =
      previousState?.installed === true && typeof previousState.slot === 'string'
        ? {
            slot: previousState.slot,
            version: previousState.version,
            bundleDigest: previousState.bundleDigest,
            workbenchBundleDigest: previousState.workbenchBundleDigest,
            assets: previousState.assets ?? [],
          }
        : null

    const retired = previousState?.previous?.slot && previousState.previous.slot !== slot ? previousState.previous : null
    const nowIso = new Date().toISOString()
    const nextState = {
      schemaVersion: WORKBENCH_SCHEMA_VERSION,
      installed: true,
      id: WORKBENCH_PACKAGE_ID,
      version: verified.manifest.version,
      bundleDigest: verified.manifest.bundleDigest,
      workbenchBundleDigest: verified.payload.bundleDigest,
      slot,
      workbenchDir: slotDir,
      assets: verified.payload.manifest.assets.map(a => ({ path: a.path, size: a.size, sha256: a.sha256 })),
      previous: previousSlot,
      generation: nextGeneration,
      installedAt: previousState?.installedAt ?? nowIso,
      updatedAt: nowIso,
    }
    writePrivateJsonAtomic(paths.stateFile, nextState)
    switched = true
    try {
      unlinkSync(paths.journalFile)
    } catch {
      /* ignore */
    }

    if (retired && /^[a-f0-9-]{36}$/.test(retired.slot)) {
      pruneWorkbenchSlot(join(paths.slotsDir, retired.slot), retired.assets ?? [])
    }

    return {
      installed: true,
      id: WORKBENCH_PACKAGE_ID,
      version: nextState.version,
      bundleDigest: nextState.bundleDigest,
      workbenchBundleDigest: nextState.workbenchBundleDigest,
      generation: nextGeneration,
      slot,
      slotDir,
      previous: previousSlot ? { version: previousSlot.version, bundleDigest: previousSlot.bundleDigest } : null,
    }
  } catch (error) {
    if (!switched && fault !== 'interrupt-after-stage') {
      pruneWorkbenchSlot(slotDir, verified.payload.manifest.assets)
      try {
        unlinkSync(paths.journalFile)
      } catch {
        /* ignore */
      }
    }
    throw error
  }
}

export function recoverWorkbench(stateDir, { hostCompat = {} } = {}) {
  const paths = workbenchStatePaths(stateDir)
  const journal = readWorkbenchJournal(paths.root)
  const state = readWorkbenchStateRecord(paths.root)
  const keptSlots = new Set([state?.slot, state?.previous?.slot].filter(Boolean))
  const cleanedOrphans = []

  if (existsSync(paths.slotsDir)) {
    for (const entry of readdirSync(paths.slotsDir, { withFileTypes: true })) {
      if (entry.isDirectory() && !keptSlots.has(entry.name)) {
        rmSync(join(paths.slotsDir, entry.name), { recursive: true, force: true })
        cleanedOrphans.push(entry.name)
      }
    }
  }
  if (journal) {
    try {
      unlinkSync(paths.journalFile)
    } catch {
      /* ignore */
    }
  }
  const inspected = inspectWorkbenchInstallation(paths.root, { verify: true, hostCompat })
  return {
    recovered: true,
    hadInterruptedJournal: Boolean(journal),
    cleanedOrphans,
    state: inspected,
  }
}

export function rollbackWorkbench({ stateDir, hostCompat = {} } = {}) {
  const paths = workbenchStatePaths(stateDir)
  const journal = readWorkbenchJournal(paths.root)
  wbCheck(!journal, 'BUSY', 'Pending interrupted workbench journal must be recovered before rollback')
  const record = readWorkbenchStateRecord(paths.root)
  wbCheck(record && record.installed === true, 'WORKBENCH_NOT_INSTALLED', 'union.workbench is not installed')
  wbCheck(
    record.previous && typeof record.previous.slot === 'string' && /^[a-f0-9-]{36}$/.test(record.previous.slot),
    'NO_PREVIOUS',
    'No previous workbench slot available for rollback',
  )

  const prevSlotDir = join(paths.slotsDir, record.previous.slot)
  const verifiedPrev = verifyWorkbenchPayload(prevSlotDir, {
    expectedDigest: record.previous.workbenchBundleDigest,
    hostCompat,
  })
  wbCheck(verifiedPrev.manifest.version === record.previous.version, 'DIGEST_MISMATCH', 'Previous workbench slot version mismatch')

  const nextGeneration = (Number.isSafeInteger(record.generation) ? record.generation : 0) + 1
  const rolledBackSlot = { slot: record.slot, assets: record.assets ?? [] }
  const nextState = {
    schemaVersion: WORKBENCH_SCHEMA_VERSION,
    installed: true,
    id: WORKBENCH_PACKAGE_ID,
    version: verifiedPrev.manifest.version,
    bundleDigest: record.previous.bundleDigest,
    workbenchBundleDigest: verifiedPrev.bundleDigest,
    slot: record.previous.slot,
    workbenchDir: prevSlotDir,
    assets: verifiedPrev.manifest.assets.map(a => ({ path: a.path, size: a.size, sha256: a.sha256 })),
    previous: null,
    generation: nextGeneration,
    installedAt: record.installedAt,
    updatedAt: new Date().toISOString(),
  }
  writePrivateJsonAtomic(paths.stateFile, nextState)

  if (typeof rolledBackSlot.slot === 'string' && /^[a-f0-9-]{36}$/.test(rolledBackSlot.slot) && rolledBackSlot.slot !== nextState.slot) {
    pruneWorkbenchSlot(join(paths.slotsDir, rolledBackSlot.slot), rolledBackSlot.assets)
  }

  return {
    installed: true,
    id: WORKBENCH_PACKAGE_ID,
    version: nextState.version,
    bundleDigest: nextState.bundleDigest,
    workbenchBundleDigest: nextState.workbenchBundleDigest,
    generation: nextGeneration,
    slot: nextState.slot,
    slotDir: prevSlotDir,
  }
}

export function removeWorkbench({ stateDir } = {}) {
  const paths = workbenchStatePaths(stateDir)
  const record = readWorkbenchStateRecord(paths.root)
  wbCheck(record && record.installed === true, 'WORKBENCH_NOT_INSTALLED', 'union.workbench is not installed')

  const retained = []
  for (const entry of [record, record.previous].filter(Boolean)) {
    if (typeof entry.slot === 'string' && /^[a-f0-9-]{36}$/.test(entry.slot)) {
      if (pruneWorkbenchSlot(join(paths.slotsDir, entry.slot), entry.assets ?? [])) {
        retained.push(entry.slot)
      }
    }
  }
  try {
    rmdirSync(paths.slotsDir)
  } catch {
    /* ignore */
  }
  if (existsSync(paths.journalFile)) {
    try {
      unlinkSync(paths.journalFile)
    } catch {
      /* ignore */
    }
  }

  const nextGeneration = (Number.isSafeInteger(record.generation) ? record.generation : 0) + 1
  writePrivateJsonAtomic(paths.stateFile, {
    schemaVersion: WORKBENCH_SCHEMA_VERSION,
    installed: false,
    id: WORKBENCH_PACKAGE_ID,
    generation: nextGeneration,
    previous: null,
    removedAt: new Date().toISOString(),
  })

  return {
    installed: false,
    id: WORKBENCH_PACKAGE_ID,
    generation: nextGeneration,
    retained,
    dataDirPreserved: existsSync(paths.dataDir),
  }
}
