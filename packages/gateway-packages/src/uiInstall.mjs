import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import {
  MANAGEMENT_API_VERSION,
  ManagementContractError,
  SUPPORTED_MANAGEMENT_API_VERSIONS,
} from '@uni/platform-contracts'
import { check, freeze, MAX_BYTES, safePath } from './release.mjs'

export const UI_PACKAGE_ID = 'unigateway.management-ui'
export const UI_PACKAGE_KIND = 'management-ui'
export const UI_ENTRYPOINT = 'index.html'
export const REQUIRED_UI_ASSETS = Object.freeze(['index.html', 'app.js', 'style.css'])

const MAX_MANIFEST_BYTES = 1024 * 1024
const MAX_UI_ASSET_BYTES = 32 * 1024 * 1024
const MAX_UI_TOTAL_BYTES = 64 * 1024 * 1024
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?(?:\+[A-Za-z0-9.-]+)?$/
const SHA256_HEX_RE = /^[a-f0-9]{64}$/

const FORBIDDEN_UI_PATTERNS = Object.freeze([
  { name: 'personal-path-macos', re: /\/Users\/[^\s"'`]+/ },
  { name: 'personal-path-linux', re: /\/home\/[^\s"'`]+/ },
  { name: 'personal-path-windows', re: /[A-Za-z]:\\Users\\[^\s"'`]+/ },
  { name: 'admin-state-file', re: /\bconsole\.json\b/ },
  { name: 'active-server-pointer', re: /\bactive-server\.json\b/ },
  { name: 'publisher-secret-env', re: /\bUNION_PUBLISHER_FILE\b/ },
  { name: 'admin-token-kind', re: /\bmanagement-admin\b/ },
  { name: 'external-http-url', re: /https?:\/\//i },
  { name: 'vscode-webview-api', re: /\bacquireVsCodeApi\b/ },
  { name: 'node-builtin-import', re: /\bnode:(?:fs|path|child_process|crypto|http)\b/ },
  { name: 'dynamic-eval', re: /\beval\s*\(|new\s+Function\s*\(/ },
])

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === null || proto === Object.prototype
}

function ensurePrivateDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = lstatSync(dir)
  check(stat.isDirectory() && !stat.isSymbolicLink(), 'UNSAFE_STATE')
  if (process.platform !== 'win32') check(stat.uid === process.getuid(), 'UNSAFE_STATE')
}

function assertPrivateFile(file) {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return null
  check(
    stat.isFile() &&
      !stat.isSymbolicLink() &&
      stat.nlink === 1 &&
      (process.platform === 'win32' || (stat.uid === process.getuid() && (stat.mode & 0o077) === 0)),
    'UNSAFE_STATE',
  )
  return stat
}

function readRegularFile(file, maxBytes = MAX_UI_ASSET_BYTES, missingCode = 'UI_ASSETS_MISSING') {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  check(Boolean(stat), missingCode)
  check(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, 'UNSAFE_PATH')
  check(stat.size <= maxBytes, 'SIZE_LIMIT')
  return { stat, bytes: readFileSync(file) }
}

function writePrivateJsonAtomic(file, payload) {
  const dir = dirname(file)
  ensurePrivateDir(dir)
  const temp = join(dir, `.tmp-${process.pid}-${randomUUID()}`)
  try {
    writeFileSync(temp, JSON.stringify(payload, null, 2) + '\n', { flag: 'wx', mode: 0o600, flush: true })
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

export function uiStatePaths(stateDir) {
  const root = resolve(stateDir)
  const uiDir = join(root, 'ui')
  return {
    root,
    uiDir,
    stateFile: join(uiDir, 'state.json'),
    slotsDir: join(uiDir, 'slots'),
  }
}

export function computeUiBundleDigest(assets) {
  const canonical = [...assets]
    .map(a => `${a.sha256}  ${a.path}  ${a.size}`)
    .sort()
    .join('\n')
  return sha256Hex(Buffer.from(canonical + '\n', 'utf8'))
}

export function validateUiManifest(
  rawManifest,
  { supportedApiVersions = SUPPORTED_MANAGEMENT_API_VERSIONS } = {},
) {
  check(isPlainObject(rawManifest), 'INVALID_UI_MANIFEST')
  check(rawManifest.schemaVersion === 1, 'INVALID_UI_MANIFEST')
  check(rawManifest.id === UI_PACKAGE_ID, 'UNTRUSTED_UI_PACKAGE')
  check(rawManifest.kind === UI_PACKAGE_KIND, 'UNTRUSTED_UI_PACKAGE')
  check(typeof rawManifest.version === 'string' && SEMVER_RE.test(rawManifest.version), 'INVALID_UI_MANIFEST')
  check(rawManifest.entrypoint === UI_ENTRYPOINT, 'INVALID_UI_MANIFEST')

  const compat = rawManifest.managementApiCompat
  check(isPlainObject(compat), 'INVALID_UI_MANIFEST')
  check(compat.protocol === 'unigateway-management-api', 'INVALID_UI_MANIFEST')
  check(
    Number.isSafeInteger(compat.minVersion) &&
      compat.minVersion > 0 &&
      Number.isSafeInteger(compat.maxVersion) &&
      compat.maxVersion >= compat.minVersion,
    'INVALID_UI_MANIFEST',
  )
  check(
    Array.isArray(compat.supportedVersions) &&
      compat.supportedVersions.length > 0 &&
      compat.supportedVersions.every(v => Number.isSafeInteger(v) && v > 0),
    'INVALID_UI_MANIFEST',
  )

  const serverVersions = [...supportedApiVersions]
  const matching = compat.supportedVersions.filter(
    v => serverVersions.includes(v) && v >= compat.minVersion && v <= compat.maxVersion,
  )
  if (matching.length === 0) {
    throw new ManagementContractError(
      'UNSUPPORTED_API_VERSION',
      'managementApiCompat.supportedVersions',
      'Management UI bundle is incompatible with Management API v' + MANAGEMENT_API_VERSION,
      { supportedVersions: serverVersions },
    )
  }

  if (rawManifest.runtimeRequirements !== undefined) {
    check(isPlainObject(rawManifest.runtimeRequirements), 'INVALID_UI_MANIFEST')
    for (const flag of ['requiresSourceTree', 'requiresDevServer', 'requiresVsCode', 'requiresNetworkCdn']) {
      check(rawManifest.runtimeRequirements[flag] !== true, 'UNTRUSTED_UI_PACKAGE')
    }
  }

  check(Array.isArray(rawManifest.assets) && rawManifest.assets.length > 0, 'INVALID_UI_MANIFEST')
  const seenLower = new Set()
  const seenExact = new Set()
  let totalBytes = 0
  const assets = rawManifest.assets.map(asset => {
    check(isPlainObject(asset), 'INVALID_UI_MANIFEST')
    const assetPath = safePath(asset.path)
    check(assetPath !== 'manifest.json', 'INVALID_UI_MANIFEST')
    const lower = assetPath.toLowerCase()
    check(!seenLower.has(lower), 'UNSAFE_PATH')
    seenLower.add(lower)
    seenExact.add(assetPath)
    check(Number.isSafeInteger(asset.size) && asset.size >= 0 && asset.size <= MAX_UI_ASSET_BYTES, 'INVALID_UI_MANIFEST')
    totalBytes += asset.size
    check(totalBytes <= MAX_UI_TOTAL_BYTES, 'SIZE_LIMIT')
    check(typeof asset.sha256 === 'string' && SHA256_HEX_RE.test(asset.sha256), 'INVALID_UI_MANIFEST')
    check(typeof asset.contentType === 'string' && asset.contentType.trim().length > 0, 'INVALID_UI_MANIFEST')
    return {
      path: assetPath,
      size: asset.size,
      sha256: asset.sha256,
      contentType: asset.contentType,
    }
  })

  for (const name of seenLower) {
    const parts = name.split('/')
    while (parts.pop() && parts.length) {
      check(!seenLower.has(parts.join('/')), 'UNSAFE_PATH')
    }
  }

  for (const required of REQUIRED_UI_ASSETS) {
    check(seenExact.has(required), 'INVALID_UI_MANIFEST')
  }

  if (rawManifest.thirdPartyNotices !== undefined) {
    check(isPlainObject(rawManifest.thirdPartyNotices), 'INVALID_UI_MANIFEST')
    if (typeof rawManifest.thirdPartyNotices.file === 'string') {
      check(seenExact.has(safePath(rawManifest.thirdPartyNotices.file)), 'INVALID_UI_MANIFEST')
    }
    if (typeof rawManifest.thirdPartyNotices.licenseFile === 'string') {
      check(seenExact.has(safePath(rawManifest.thirdPartyNotices.licenseFile)), 'INVALID_UI_MANIFEST')
    }
  }

  check(typeof rawManifest.bundleDigest === 'string' && SHA256_HEX_RE.test(rawManifest.bundleDigest), 'INVALID_UI_MANIFEST')
  const expectedBundleDigest = computeUiBundleDigest(assets)
  check(rawManifest.bundleDigest === expectedBundleDigest, 'DIGEST_MISMATCH')

  return freeze({
    schemaVersion: 1,
    id: rawManifest.id,
    name: typeof rawManifest.name === 'string' ? rawManifest.name : 'UniGateway Management UI',
    kind: rawManifest.kind,
    version: rawManifest.version,
    entrypoint: rawManifest.entrypoint,
    managementApiCompat: rawManifest.managementApiCompat,
    runtimeRequirements: rawManifest.runtimeRequirements,
    thirdPartyNotices: rawManifest.thirdPartyNotices,
    assets,
    bundleDigest: rawManifest.bundleDigest,
    totalBytes,
  })
}

function assertUiContentHygiene(assetPath, bytes) {
  if (assetPath !== 'index.html' && assetPath !== 'app.js' && assetPath !== 'style.css') return
  const text = bytes.toString('utf8')
  if (assetPath === 'index.html') {
    check(!/<script(?![^>]*\bsrc=['"]\.\/app\.js['"])[^>]*>/i.test(text), 'UNTRUSTED_UI_PACKAGE')
    check(!/<style\b/i.test(text), 'UNTRUSTED_UI_PACKAGE')
  }
  for (const rule of FORBIDDEN_UI_PATTERNS) {
    check(!rule.re.test(text), 'UNTRUSTED_UI_PACKAGE')
  }
}

function collectDirectoryFiles(dir, prefix = '', allowedDirs = new Set()) {
  const entries = readdirSync(dir, { withFileTypes: true })
  const found = []
  for (const entry of entries) {
    const abs = join(dir, entry.name)
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    const stat = lstatSync(abs)
    check(!stat.isSymbolicLink(), 'UNSAFE_PATH')
    if (stat.isDirectory()) {
      check(allowedDirs.has(rel), 'UNEXPECTED_CONTENT')
      found.push(...collectDirectoryFiles(abs, rel, allowedDirs))
    } else {
      check(stat.isFile() && stat.nlink === 1, 'UNSAFE_PATH')
      found.push(rel)
    }
  }
  return found
}

export function verifyUiBundle(
  bundleDir,
  {
    supportedApiVersions = SUPPORTED_MANAGEMENT_API_VERSIONS,
    expectedDigest,
    allowSymlinkRoot = true,
  } = {},
) {
  check(typeof bundleDir === 'string' && bundleDir.trim().length > 0, 'UI_ASSETS_MISSING')
  const resolvedInput = resolve(bundleDir)
  const rootStat = lstatSync(resolvedInput, { throwIfNoEntry: false })
  check(Boolean(rootStat), 'UI_ASSETS_MISSING')
  if (!allowSymlinkRoot) {
    check(rootStat.isDirectory() && !rootStat.isSymbolicLink(), 'UNSAFE_PATH')
  }
  const targetDir = realpathSync(resolvedInput)
  check(lstatSync(targetDir).isDirectory(), 'UI_ASSETS_MISSING')

  const manifestFile = join(targetDir, 'manifest.json')
  const { bytes: manifestBytes } = readRegularFile(manifestFile, MAX_MANIFEST_BYTES, 'UI_ASSETS_MISSING')
  let parsedManifest
  try {
    parsedManifest = JSON.parse(manifestBytes.toString('utf8'))
  } catch {
    check(false, 'INVALID_UI_MANIFEST')
  }
  const manifest = validateUiManifest(parsedManifest, { supportedApiVersions })
  if (expectedDigest !== undefined) {
    check(manifest.bundleDigest === expectedDigest, 'DIGEST_MISMATCH')
  }

  const allowedDirs = new Set()
  const expectedFiles = new Set(['manifest.json'])
  const assetsByPath = new Map()

  for (const asset of manifest.assets) {
    const parts = asset.path.split('/')
    for (let i = 1; i < parts.length; i++) {
      allowedDirs.add(parts.slice(0, i).join('/'))
    }
    expectedFiles.add(asset.path)
    const abs = join(targetDir, ...parts)
    const { stat, bytes } = readRegularFile(abs, MAX_UI_ASSET_BYTES, 'UI_ASSETS_MISSING')
    check(stat.size === asset.size && bytes.length === asset.size, 'DIGEST_MISMATCH')
    check(sha256Hex(bytes) === asset.sha256, 'DIGEST_MISMATCH')
    assertUiContentHygiene(asset.path, bytes)
    assetsByPath.set(asset.path, { ...asset, absPath: abs })
  }

  const actualFiles = collectDirectoryFiles(targetDir, '', allowedDirs)
  for (const rel of actualFiles) {
    check(expectedFiles.has(rel), 'UNEXPECTED_CONTENT')
  }

  return {
    dir: targetDir,
    manifest,
    manifestRaw: manifestBytes,
    assetsByPath,
    bundleDigest: manifest.bundleDigest,
    totalBytes: manifest.totalBytes,
  }
}

function normalizeKeysMap(keys) {
  if (!keys) return new Map()
  const entries = keys instanceof Map ? [...keys.entries()] : Object.entries(keys)
  return new Map(
    entries.map(([id, input]) => {
      const key =
        typeof input === 'string' && input.startsWith('-----BEGIN PUBLIC KEY-----')
          ? createPublicKey(input)
          : input
      check(key?.type === 'public' && key.asymmetricKeyType === 'ed25519', 'INVALID_KEY')
      return [id, key]
    }),
  )
}

function decodeBase64Exact(raw) {
  check(typeof raw === 'string', 'INVALID_RELEASE')
  const bytes = Buffer.from(raw, 'base64')
  check(bytes.toString('base64') === raw, 'INVALID_RELEASE')
  return bytes
}

export function verifySignedUiBundle(
  signedBundle,
  { keys, supportedApiVersions = SUPPORTED_MANAGEMENT_API_VERSIONS, expectedDigest } = {},
) {
  check(isPlainObject(signedBundle), 'INVALID_RELEASE')
  const envelope = signedBundle.catalog ?? signedBundle
  check(isPlainObject(envelope), 'INVALID_RELEASE')
  const { publisher, payload, signature } = envelope
  const keyMap = normalizeKeysMap(keys)
  const key = keyMap.get(publisher)
  check(Boolean(key), 'UNKNOWN_PUBLISHER')
  check(typeof payload === 'string' && payload.isWellFormed() && Buffer.byteLength(payload) <= MAX_MANIFEST_BYTES, 'INVALID_RELEASE')
  check(verify(null, Buffer.from(payload), key, decodeBase64Exact(signature)), 'BAD_SIGNATURE')

  let parsedPayload
  try {
    parsedPayload = JSON.parse(payload)
  } catch {
    check(false, 'INVALID_RELEASE')
  }
  check(isPlainObject(parsedPayload), 'INVALID_RELEASE')
  const rawManifest = parsedPayload.manifest ?? parsedPayload
  const manifest = validateUiManifest(rawManifest, { supportedApiVersions })
  if (expectedDigest !== undefined) {
    check(manifest.bundleDigest === expectedDigest, 'DIGEST_MISMATCH')
  }

  check(isPlainObject(signedBundle.files), 'INVALID_RELEASE')
  const blobs = new Map()
  for (const asset of manifest.assets) {
    const encoded = signedBundle.files[asset.sha256]
    check(typeof encoded === 'string', 'INVALID_RELEASE')
    const bytes = decodeBase64Exact(encoded)
    check(bytes.length === asset.size && sha256Hex(bytes) === asset.sha256, 'DIGEST_MISMATCH')
    assertUiContentHygiene(asset.path, bytes)
    blobs.set(asset.path, bytes)
  }

  return {
    publisher,
    manifest,
    manifestRaw: Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8'),
    blobs,
    bundleDigest: manifest.bundleDigest,
    totalBytes: manifest.totalBytes,
  }
}

function resolveCandidate({ sourceDir, signedBundle, keys, expectedDigest, supportedApiVersions }) {
  check(Boolean(sourceDir) !== Boolean(signedBundle), 'INVALID_REQUEST')
  if (signedBundle) {
    const verified = verifySignedUiBundle(signedBundle, { keys, supportedApiVersions, expectedDigest })
    return { kind: 'signed', ...verified }
  }
  const verified = verifyUiBundle(sourceDir, { supportedApiVersions, expectedDigest })
  return { kind: 'dir', ...verified }
}

function readUiStateRecord(stateDir) {
  const paths = uiStatePaths(stateDir)
  const dirStat = lstatSync(paths.uiDir, { throwIfNoEntry: false })
  if (!dirStat) return null
  check(dirStat.isDirectory() && !dirStat.isSymbolicLink(), 'UNSAFE_STATE')
  if (process.platform !== 'win32') check(dirStat.uid === process.getuid(), 'UNSAFE_STATE')
  if (!assertPrivateFile(paths.stateFile)) return null
  let parsed
  try {
    parsed = JSON.parse(readFileSync(paths.stateFile, 'utf8'))
  } catch {
    check(false, 'INVALID_STATE')
  }
  check(isPlainObject(parsed) && parsed.schemaVersion === 1, 'INVALID_STATE')
  return parsed
}

function pruneSlot(slotDir, files) {
  let retained = false
  const parents = new Set([slotDir])
  for (const rel of ['manifest.json', ...files.map(f => f.path)]) {
    try {
      const parts = rel === 'manifest.json' ? ['manifest.json'] : safePath(rel).split('/')
      const abs = join(slotDir, ...parts)
      const stat = lstatSync(abs, { throwIfNoEntry: false })
      if (!stat) continue
      if (stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1) {
        unlinkSync(abs)
        for (let dir = dirname(abs); !parents.has(dir) && dir.length >= slotDir.length; dir = dirname(dir)) {
          parents.add(dir)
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

export function inspectUiInstallation(
  stateDir,
  { verify = true, supportedApiVersions = SUPPORTED_MANAGEMENT_API_VERSIONS } = {},
) {
  const paths = uiStatePaths(stateDir)
  let record
  try {
    record = readUiStateRecord(paths.root)
  } catch (error) {
    return {
      installed: false,
      enabled: false,
      generation: 0,
      id: UI_PACKAGE_ID,
      version: null,
      bundleDigest: null,
      slot: null,
      slotDir: null,
      activeDir: null,
      manifest: null,
      verified: false,
      previous: null,
      error: error?.code ?? 'INVALID_STATE',
    }
  }

  if (!record || record.installed !== true) {
    return {
      installed: false,
      enabled: false,
      generation: Number.isSafeInteger(record?.generation) ? record.generation : 0,
      id: UI_PACKAGE_ID,
      version: null,
      bundleDigest: null,
      slot: null,
      slotDir: null,
      activeDir: null,
      manifest: null,
      verified: false,
      previous: null,
      error: null,
    }
  }

  const slotValid = typeof record.slot === 'string' && /^[a-f0-9-]{36}$/.test(record.slot)
  if (!slotValid) {
    return {
      installed: true,
      enabled: Boolean(record.enabled),
      generation: Number.isSafeInteger(record.generation) ? record.generation : 1,
      id: record.id ?? UI_PACKAGE_ID,
      version: record.version ?? null,
      bundleDigest: record.bundleDigest ?? null,
      slot: null,
      slotDir: null,
      activeDir: null,
      manifest: null,
      verified: false,
      previous: record.previous ?? null,
      error: 'UNSAFE_PATH',
    }
  }

  const slotDir = join(paths.slotsDir, record.slot)
  if (!verify) {
    return {
      installed: true,
      enabled: Boolean(record.enabled),
      generation: record.generation ?? 1,
      id: record.id ?? UI_PACKAGE_ID,
      version: record.version ?? null,
      bundleDigest: record.bundleDigest ?? null,
      slot: record.slot,
      slotDir,
      activeDir: record.enabled ? slotDir : null,
      manifest: null,
      verified: false,
      previous: record.previous ?? null,
      error: null,
    }
  }

  try {
    const verifiedBundle = verifyUiBundle(slotDir, {
      supportedApiVersions,
      expectedDigest: record.bundleDigest,
      allowSymlinkRoot: false,
    })
    check(verifiedBundle.manifest.version === record.version, 'DIGEST_MISMATCH')
    return {
      installed: true,
      enabled: Boolean(record.enabled),
      generation: record.generation ?? 1,
      id: verifiedBundle.manifest.id,
      version: verifiedBundle.manifest.version,
      bundleDigest: verifiedBundle.bundleDigest,
      slot: record.slot,
      slotDir,
      activeDir: record.enabled ? slotDir : null,
      manifest: verifiedBundle.manifest,
      verified: true,
      previous: record.previous ?? null,
      error: null,
    }
  } catch (error) {
    return {
      installed: true,
      enabled: Boolean(record.enabled),
      generation: record.generation ?? 1,
      id: record.id ?? UI_PACKAGE_ID,
      version: record.version ?? null,
      bundleDigest: record.bundleDigest ?? null,
      slot: record.slot,
      slotDir,
      activeDir: null,
      manifest: null,
      verified: false,
      previous: record.previous ?? null,
      error: error?.code ?? 'DIGEST_MISMATCH',
    }
  }
}

export function planUiInstall({
  stateDir,
  sourceDir,
  signedBundle,
  keys,
  expectedDigest,
  instanceId = 'local',
  supportedApiVersions = SUPPORTED_MANAGEMENT_API_VERSIONS,
  ttlMs = 300_000,
}) {
  check(typeof stateDir === 'string' && isAbsolute(resolve(stateDir)), 'UNSAFE_PATH')
  const candidate = resolveCandidate({
    sourceDir,
    signedBundle,
    keys,
    expectedDigest,
    supportedApiVersions,
  })
  const current = inspectUiInstallation(stateDir, { verify: false })
  const planId = 'uiplan_' + randomUUID()
  const createdAt = Date.now()
  const expiresAt = createdAt + ttlMs
  const changes = [
    {
      id: candidate.manifest.id,
      from: current.installed ? current.version : null,
      to: candidate.manifest.version,
      kind: UI_PACKAGE_KIND,
      bundleDigest: candidate.bundleDigest,
    },
  ]
  const planDigest = sha256Hex(
    Buffer.from(
      JSON.stringify({
        action: 'ui.install',
        instanceId,
        planId,
        bundleDigest: candidate.bundleDigest,
        version: candidate.manifest.version,
      }),
    ),
  )
  return freeze({
    planId,
    planDigest,
    instanceId,
    action: 'ui.install',
    from: current.installed ? current.version : null,
    to: candidate.manifest.version,
    bundleDigest: candidate.bundleDigest,
    bytes: candidate.totalBytes,
    createdAt,
    expiresAt,
    changes,
    ...(sourceDir ? { sourceDir: resolve(sourceDir) } : {}),
  })
}

export function installUi({
  stateDir,
  sourceDir,
  signedBundle,
  keys,
  expectedDigest,
  plan,
  confirm,
  supportedApiVersions = SUPPORTED_MANAGEMENT_API_VERSIONS,
}) {
  check(typeof stateDir === 'string' && isAbsolute(resolve(stateDir)), 'UNSAFE_PATH')
  if (plan) {
    check(confirm === plan.planId, 'CONFIRMATION_REQUIRED')
    check(Date.now() < plan.expiresAt, 'PLAN_EXPIRED')
    check(plan.action === 'ui.install', 'PLAN_CONFLICT')
  }

  const candidate = resolveCandidate({
    sourceDir: sourceDir ?? plan?.sourceDir,
    signedBundle,
    keys,
    expectedDigest: expectedDigest ?? plan?.bundleDigest,
    supportedApiVersions,
  })

  const paths = uiStatePaths(stateDir)
  ensurePrivateDir(paths.root)
  ensurePrivateDir(paths.uiDir)
  ensurePrivateDir(paths.slotsDir)

  const { bavail, bsize } = statfsSync(paths.slotsDir)
  check(candidate.totalBytes <= MAX_BYTES && candidate.totalBytes <= bavail * bsize, 'ENOSPC')

  const previousState = readUiStateRecord(paths.root)
  const nextGeneration = (Number.isSafeInteger(previousState?.generation) ? previousState.generation : 0) + 1
  const slot = randomUUID()
  const slotDir = join(paths.slotsDir, slot)
  mkdirSync(slotDir, { mode: 0o700 })

  try {
    for (const asset of candidate.manifest.assets) {
      const parts = safePath(asset.path).split('/')
      const fileName = parts.pop()
      let parent = slotDir
      for (const part of parts) {
        parent = join(parent, part)
        mkdirSync(parent, { recursive: true, mode: 0o700 })
      }
      const bytes =
        candidate.kind === 'signed'
          ? candidate.blobs.get(asset.path)
          : readFileSync(candidate.assetsByPath.get(asset.path).absPath)
      writeFileSync(join(parent, fileName), bytes, { flag: 'wx', mode: 0o644, flush: true })
    }
    writeFileSync(join(slotDir, 'manifest.json'), candidate.manifestRaw, {
      flag: 'wx',
      mode: 0o644,
      flush: true,
    })

    const verifiedSlot = verifyUiBundle(slotDir, {
      supportedApiVersions,
      expectedDigest: candidate.bundleDigest,
      allowSymlinkRoot: false,
    })

    const previousSlot =
      previousState?.installed === true && typeof previousState.slot === 'string'
        ? {
            slot: previousState.slot,
            version: previousState.version,
            bundleDigest: previousState.bundleDigest,
            files: previousState.files ?? [],
          }
        : null

    const retired = previousState?.previous?.slot && previousState.previous.slot !== slot ? previousState.previous : null

    const nowIso = new Date().toISOString()
    const nextState = {
      schemaVersion: 1,
      installed: true,
      enabled: true,
      id: verifiedSlot.manifest.id,
      version: verifiedSlot.manifest.version,
      bundleDigest: verifiedSlot.bundleDigest,
      apiVersions: [...verifiedSlot.manifest.managementApiCompat.supportedVersions],
      slot,
      files: verifiedSlot.manifest.assets.map(a => ({ path: a.path, size: a.size, sha256: a.sha256 })),
      previous: previousSlot,
      generation: nextGeneration,
      installedAt: previousState?.installedAt ?? nowIso,
      updatedAt: nowIso,
    }
    writePrivateJsonAtomic(paths.stateFile, nextState)

    if (retired && /^[a-f0-9-]{36}$/.test(retired.slot)) {
      pruneSlot(join(paths.slotsDir, retired.slot), retired.files ?? [])
    }

    return {
      installed: true,
      enabled: true,
      generation: nextGeneration,
      id: nextState.id,
      version: nextState.version,
      bundleDigest: nextState.bundleDigest,
      slot,
      slotDir,
      previous: previousSlot ? { version: previousSlot.version, bundleDigest: previousSlot.bundleDigest } : null,
    }
  } catch (error) {
    pruneSlot(slotDir, candidate.manifest.assets)
    throw error
  }
}

export function setUiEnabled({
  stateDir,
  enabled,
  supportedApiVersions = SUPPORTED_MANAGEMENT_API_VERSIONS,
}) {
  check(typeof enabled === 'boolean', 'INVALID_REQUEST')
  const paths = uiStatePaths(stateDir)
  const record = readUiStateRecord(paths.root)
  check(record && record.installed === true && typeof record.slot === 'string', 'UI_NOT_INSTALLED')

  const slotDir = join(paths.slotsDir, record.slot)
  let verifiedManifest = null
  if (enabled) {
    const verified = verifyUiBundle(slotDir, {
      supportedApiVersions,
      expectedDigest: record.bundleDigest,
      allowSymlinkRoot: false,
    })
    check(verified.manifest.version === record.version, 'DIGEST_MISMATCH')
    verifiedManifest = verified.manifest
  }

  const nextGeneration = (Number.isSafeInteger(record.generation) ? record.generation : 0) + 1
  const nextState = {
    ...record,
    enabled,
    generation: nextGeneration,
    updatedAt: new Date().toISOString(),
  }
  writePrivateJsonAtomic(paths.stateFile, nextState)
  return {
    installed: true,
    enabled,
    generation: nextGeneration,
    id: nextState.id,
    version: nextState.version,
    bundleDigest: nextState.bundleDigest,
    slot: nextState.slot,
    slotDir,
    manifest: verifiedManifest,
  }
}

export function planUiRemove({ stateDir, instanceId = 'local', ttlMs = 300_000 }) {
  const paths = uiStatePaths(stateDir)
  const record = readUiStateRecord(paths.root)
  check(record && record.installed === true, 'UI_NOT_INSTALLED')
  const planId = 'uiplan_' + randomUUID()
  const createdAt = Date.now()
  const expiresAt = createdAt + ttlMs
  const planDigest = sha256Hex(
    Buffer.from(
      JSON.stringify({
        action: 'ui.remove',
        instanceId,
        planId,
        bundleDigest: record.bundleDigest,
        version: record.version,
      }),
    ),
  )
  return freeze({
    planId,
    planDigest,
    instanceId,
    action: 'ui.remove',
    from: record.version,
    to: null,
    bundleDigest: record.bundleDigest,
    bytes: 0,
    createdAt,
    expiresAt,
    changes: [
      {
        id: record.id ?? UI_PACKAGE_ID,
        from: record.version,
        to: null,
        kind: UI_PACKAGE_KIND,
        bundleDigest: record.bundleDigest,
      },
    ],
  })
}

export function removeUi({ stateDir, plan, confirm }) {
  if (plan) {
    check(confirm === plan.planId, 'CONFIRMATION_REQUIRED')
    check(Date.now() < plan.expiresAt, 'PLAN_EXPIRED')
    check(plan.action === 'ui.remove', 'PLAN_CONFLICT')
  }
  const paths = uiStatePaths(stateDir)
  const record = readUiStateRecord(paths.root)
  check(record && record.installed === true, 'UI_NOT_INSTALLED')

  const retained = []
  for (const entry of [record, record.previous].filter(Boolean)) {
    if (typeof entry.slot === 'string' && /^[a-f0-9-]{36}$/.test(entry.slot)) {
      if (pruneSlot(join(paths.slotsDir, entry.slot), entry.files ?? [])) {
        retained.push(entry.slot)
      }
    }
  }
  try {
    rmdirSync(paths.slotsDir)
  } catch {
    /* non-empty retained user content stays untouched */
  }

  const nextGeneration = (Number.isSafeInteger(record.generation) ? record.generation : 0) + 1
  const nextState = {
    schemaVersion: 1,
    installed: false,
    enabled: false,
    id: record.id ?? UI_PACKAGE_ID,
    generation: nextGeneration,
    previous: null,
    removedAt: new Date().toISOString(),
  }
  writePrivateJsonAtomic(paths.stateFile, nextState)
  return {
    installed: false,
    enabled: false,
    generation: nextGeneration,
    retained,
  }
}

export function rollbackUi({
  stateDir,
  supportedApiVersions = SUPPORTED_MANAGEMENT_API_VERSIONS,
}) {
  const paths = uiStatePaths(stateDir)
  const record = readUiStateRecord(paths.root)
  check(record && record.installed === true, 'UI_NOT_INSTALLED')
  check(record.previous && typeof record.previous.slot === 'string' && /^[a-f0-9-]{36}$/.test(record.previous.slot), 'NO_PREVIOUS')

  const prevSlotDir = join(paths.slotsDir, record.previous.slot)
  const verifiedPrev = verifyUiBundle(prevSlotDir, {
    supportedApiVersions,
    expectedDigest: record.previous.bundleDigest,
    allowSymlinkRoot: false,
  })
  check(verifiedPrev.manifest.version === record.previous.version, 'DIGEST_MISMATCH')

  const nextGeneration = (Number.isSafeInteger(record.generation) ? record.generation : 0) + 1
  const rolledBackSlot = { slot: record.slot, files: record.files ?? [] }
  const nextState = {
    schemaVersion: 1,
    installed: true,
    enabled: true,
    id: verifiedPrev.manifest.id,
    version: verifiedPrev.manifest.version,
    bundleDigest: verifiedPrev.bundleDigest,
    apiVersions: [...verifiedPrev.manifest.managementApiCompat.supportedVersions],
    slot: record.previous.slot,
    files: verifiedPrev.manifest.assets.map(a => ({ path: a.path, size: a.size, sha256: a.sha256 })),
    previous: null,
    generation: nextGeneration,
    installedAt: record.installedAt,
    updatedAt: new Date().toISOString(),
  }
  writePrivateJsonAtomic(paths.stateFile, nextState)

  if (typeof rolledBackSlot.slot === 'string' && /^[a-f0-9-]{36}$/.test(rolledBackSlot.slot) && rolledBackSlot.slot !== nextState.slot) {
    pruneSlot(join(paths.slotsDir, rolledBackSlot.slot), rolledBackSlot.files)
  }

  return {
    installed: true,
    enabled: true,
    generation: nextGeneration,
    id: nextState.id,
    version: nextState.version,
    bundleDigest: nextState.bundleDigest,
    slot: nextState.slot,
    slotDir: prevSlotDir,
    manifest: verifiedPrev.manifest,
  }
}
