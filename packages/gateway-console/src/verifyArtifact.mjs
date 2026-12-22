import { createPublicKey, verify } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { SUPPORTED_MANAGEMENT_API_VERSIONS } from '@uni/platform-contracts'
import { computeUiBundleDigest } from '@uni/gateway-packages/ui'
import { CLI_PACKAGE_ID, SPLIT_SCHEMA_VERSION, WORKBENCH_PACKAGE_ID, computeBundleDigest, sha256Hex } from './splitFormat.mjs'

export const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024
export const MAX_MANIFEST_BYTES = 4 * 1024 * 1024
const SHA256_RE = /^[a-f0-9]{64}$/
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-[A-Za-z0-9.-]+)?$/

export class SplitPackageError extends Error {
  constructor(code, message, details = {}) {
    super(`${code}: ${message}`)
    this.name = 'SplitPackageError'
    this.code = code
    this.details = Object.freeze({ ...details })
  }
}

export function fail(code, message, details = {}) {
  throw new SplitPackageError(code, message, details)
}

export function check(condition, code, message, details = {}) {
  if (!condition) fail(code, message, details)
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === null || proto === Object.prototype
}

export function safeRelPath(relPath) {
  check(typeof relPath === 'string' && relPath.length > 0 && relPath.length <= 240, 'UNSAFE_PATH', `Invalid path: ${relPath}`)
  check(!relPath.startsWith('/') && !relPath.includes('\\') && !relPath.includes('\0'), 'UNSAFE_PATH', `Unsafe path: ${relPath}`)
  for (const segment of relPath.split('/')) {
    check(
      segment.length > 0 &&
        segment !== '.' &&
        segment !== '..' &&
        /^[A-Za-z0-9_.@+-]+$/.test(segment) &&
        !segment.endsWith('.') &&
        !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(segment),
      'UNSAFE_PATH',
      `Unsafe path segment in ${relPath}`,
      { path: relPath },
    )
  }
  return relPath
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
      check(key?.type === 'public' && key.asymmetricKeyType === 'ed25519', 'INVALID_KEY', `Invalid Ed25519 public key for ${id}`)
      return [id, key]
    }),
  )
}

export function decodeBase64Exact(raw) {
  check(typeof raw === 'string' && raw.length > 0, 'BAD_SIGNATURE', 'Invalid base64 signature')
  const bytes = Buffer.from(raw, 'base64')
  check(bytes.toString('base64') === raw, 'BAD_SIGNATURE', 'Non-canonical base64 signature')
  return bytes
}

export function readRegularFile(absPath, missingCode = 'MISSING_FILE', maxBytes = MAX_ARCHIVE_BYTES) {
  const stat = lstatSync(absPath, { throwIfNoEntry: false })
  check(Boolean(stat), missingCode, `Missing file: ${absPath}`, { path: absPath })
  check(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, 'UNSAFE_PATH', `Not a safe regular file: ${absPath}`)
  check(stat.size <= maxBytes, 'SIZE_LIMIT', `File exceeds size limit: ${absPath}`)
  return { stat, bytes: readFileSync(absPath) }
}

export function walkRegularFiles(rootDir, prefix = '') {
  const absDir = prefix ? join(rootDir, prefix) : rootDir
  const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  )
  const found = []
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    safeRelPath(rel)
    const abs = join(rootDir, rel)
    const stat = lstatSync(abs)
    check(!stat.isSymbolicLink(), 'UNSAFE_PATH', `Symlink forbidden: ${rel}`, { path: rel })
    if (stat.isDirectory()) {
      found.push(...walkRegularFiles(rootDir, rel))
    } else if (stat.isFile()) {
      check(stat.nlink === 1, 'UNSAFE_PATH', `Hardlink forbidden: ${rel}`, { path: rel })
      found.push(rel)
    } else {
      fail('UNSAFE_PATH', `Unsupported entry type: ${rel}`, { path: rel })
    }
  }
  return found
}

function parseSemver(version) {
  const m = SEMVER_RE.exec(String(version ?? ''))
  check(Boolean(m), 'INVALID_MANIFEST', `Invalid semver: ${version}`)
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

function compareSemver(a, b) {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i]
  }
  return 0
}

export function assertCompatibility(manifest, hostCompat = {}) {
  const {
    supportedManagementApiVersions = SUPPORTED_MANAGEMENT_API_VERSIONS,
    supportedBusinessRpcVersions = [1],
    hostVersion = '2.1.0',
    platform,
  } = hostCompat

  if (platform !== undefined) {
    const allowedPlatforms = Array.isArray(manifest.platforms) ? manifest.platforms : []
    check(
      allowedPlatforms.includes('*') || allowedPlatforms.includes(platform),
      'INCOMPATIBLE_PLATFORM',
      `Package ${manifest.id} does not support platform ${platform}`,
      { platform, supportedPlatforms: allowedPlatforms },
    )
  }

  const compat = manifest.compat ?? {}
  if (compat.managementApiCompat) {
    const mc = compat.managementApiCompat
    const supported = new Set(supportedManagementApiVersions)
    const match = (mc.supportedVersions ?? []).filter(
      v => supported.has(v) && v >= mc.minVersion && v <= mc.maxVersion,
    )
    check(
      match.length > 0,
      'UNSUPPORTED_API_VERSION',
      `Management API version incompatible for ${manifest.id}`,
      { expected: mc.supportedVersions, host: [...supported] },
    )
  }

  if (compat.businessRpcCompat || compat.gatewayClientCompat) {
    const bc = compat.businessRpcCompat ?? compat.gatewayClientCompat
    const supported = new Set(supportedBusinessRpcVersions)
    const match = (bc.supportedVersions ?? []).filter(
      v => supported.has(v) && v >= bc.minVersion && v <= bc.maxVersion,
    )
    check(
      match.length > 0,
      'UNSUPPORTED_API_VERSION',
      `Business RPC version incompatible for ${manifest.id}`,
      { expected: bc.supportedVersions, host: [...supported] },
    )
  }

  if (compat.hostApiCompat) {
    const hc = compat.hostApiCompat
    if (hc.minVersion) {
      check(
        compareSemver(hostVersion, hc.minVersion) >= 0,
        'INCOMPATIBLE_HOST_VERSION',
        `Host version ${hostVersion} is below minimum ${hc.minVersion} for ${manifest.id}`,
        { hostVersion, minVersion: hc.minVersion, maxVersion: hc.maxVersion },
      )
    }
    if (hc.maxVersion && !hc.maxVersion.endsWith('.x')) {
      check(
        compareSemver(hostVersion, hc.maxVersion) <= 0,
        'INCOMPATIBLE_HOST_VERSION',
        `Host version ${hostVersion} exceeds maximum ${hc.maxVersion} for ${manifest.id}`,
        { hostVersion, minVersion: hc.minVersion, maxVersion: hc.maxVersion },
      )
    }
  }
}

function assertNoticesPresent(artifactDir, manifest) {
  const notices = manifest.thirdPartyNotices
  check(isPlainObject(notices), 'MISSING_NOTICES', `Missing thirdPartyNotices metadata in ${manifest.id}`)
  check(typeof notices.licenseFile === 'string' && notices.licenseFile.length > 0, 'MISSING_NOTICES', 'Missing licenseFile')
  check(typeof notices.noticesFile === 'string' && notices.noticesFile.length > 0, 'MISSING_NOTICES', 'Missing noticesFile')

  const listed = new Set(manifest.files.map(f => f.path))
  check(listed.has(notices.licenseFile), 'MISSING_NOTICES', `License file not in manifest files: ${notices.licenseFile}`)
  check(listed.has(notices.noticesFile), 'MISSING_NOTICES', `Notices file not in manifest files: ${notices.noticesFile}`)

  const licBytes = readRegularFile(join(artifactDir, ...notices.licenseFile.split('/')), 'MISSING_NOTICES').bytes
  const notBytes = readRegularFile(join(artifactDir, ...notices.noticesFile.split('/')), 'MISSING_NOTICES').bytes
  check(licBytes.toString('utf8').trim().length > 0, 'MISSING_NOTICES', 'LICENSE file is empty')
  check(notBytes.toString('utf8').trim().length > 0, 'MISSING_NOTICES', 'THIRD_PARTY_NOTICES.md is empty')

  if (manifest.id === CLI_PACKAGE_ID) {
    check(
      typeof notices.dependenciesFile === 'string' && listed.has(notices.dependenciesFile),
      'MISSING_NOTICES',
      'Missing dependencies notice file in CLI manifest',
    )
    const depBytes = readRegularFile(join(artifactDir, ...notices.dependenciesFile.split('/')), 'MISSING_NOTICES').bytes
    check(depBytes.toString('utf8').trim().length > 0, 'MISSING_NOTICES', 'Dependencies.txt is empty')
  }

  if (manifest.id === WORKBENCH_PACKAGE_ID) {
    const noticeText = notBytes.toString('utf8')
    const licText = licBytes.toString('utf8')
    check(
      /OneLook/i.test(noticeText) && /MIT/i.test(noticeText) && /QingJ/i.test(noticeText),
      'MISSING_NOTICES',
      'Union Workbench THIRD_PARTY_NOTICES.md must retain OneLook MIT attribution',
    )
    check(/MIT/i.test(licText), 'MISSING_NOTICES', 'Union Workbench LICENSE must retain MIT text')
  }
}

function assertWorkbenchArtifactValid(artifactDir, manifest) {
  check(manifest.id === WORKBENCH_PACKAGE_ID && manifest.kind === 'workbench-ui', 'INVALID_MANIFEST', 'Not a Union Workbench package')
  check(manifest.ownership?.forbidsManagementPrivileges === true, 'OWNERSHIP_VIOLATION', 'Workbench must forbid management privileges')

  const payloadDir = join(artifactDir, 'payload')
  const wbManifestRaw = readRegularFile(join(payloadDir, 'workbench-manifest.json'), 'MISSING_FILE', MAX_MANIFEST_BYTES).bytes
  let wbManifest
  try {
    wbManifest = JSON.parse(wbManifestRaw.toString('utf8'))
  } catch {
    fail('INVALID_MANIFEST', 'Malformed workbench-manifest.json')
  }
  check(wbManifest.id === WORKBENCH_PACKAGE_ID && wbManifest.kind === 'workbench-ui', 'INVALID_MANIFEST', 'Invalid workbench-manifest.json id/kind')
  check(wbManifest.forbidsManagementPrivileges === true, 'OWNERSHIP_VIOLATION', 'workbench-manifest.json must forbid management privileges')
  check(
    Array.isArray(wbManifest.permissions) &&
      !wbManifest.permissions.includes('local-admin') &&
      !wbManifest.permissions.some(p => String(p).startsWith('management:')),
    'OWNERSHIP_VIOLATION',
    'Workbench permissions must not include local-admin or management:*',
  )
  check(computeUiBundleDigest(wbManifest.assets) === wbManifest.bundleDigest, 'DIGEST_MISMATCH', 'Workbench bundleDigest mismatch')
  if (manifest.workbenchBundleDigest) {
    check(wbManifest.bundleDigest === manifest.workbenchBundleDigest, 'DIGEST_MISMATCH', 'Workbench bundleDigest mismatch with split-manifest')
  }

  const indexHtml = readRegularFile(join(payloadDir, 'index.html')).bytes.toString('utf8')
  check(!/<script[^>]+src=['"]https?:\/\//i.test(indexHtml), 'UNTRUSTED_PACKAGE', 'External CDN script in workbench index.html')
  check(!/<link[^>]+href=['"]https?:\/\//i.test(indexHtml), 'UNTRUSTED_PACKAGE', 'External CDN stylesheet in workbench index.html')

  const forbiddenPatterns = [
    { name: 'admin-state-file', re: /\bconsole\.json\b/ },
    { name: 'active-server-pointer', re: /\bactive-server\.json\b/ },
    { name: 'admin-token-kind', re: /\bmanagement-admin\b/ },
    { name: 'publisher-secret-env', re: /\bUNION_PUBLISHER_FILE\b/ },
    { name: 'management-ui-id', re: /\bunigateway\.management-ui\b/ },
    { name: 'personal-path-macos', re: /\/Users\/[^\s"'`]+/ },
    { name: 'personal-path-linux', re: /\/home\/[^\s"'`]+/ },
    { name: 'personal-path-windows', re: /[A-Za-z]:\\Users\\[^\s"'`]+/ },
    { name: 'private-key', re: /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/ },
  ]
  for (const asset of wbManifest.assets) {
    const abs = join(payloadDir, ...safeRelPath(asset.path).split('/'))
    const bytes = readRegularFile(abs).bytes
    check(bytes.length === asset.size && sha256Hex(bytes) === asset.sha256, 'DIGEST_MISMATCH', `Workbench asset digest mismatch: ${asset.path}`)
    if (/\.(?:html|js|css)$/i.test(asset.path)) {
      const text = bytes.toString('utf8')
      for (const rule of forbiddenPatterns) {
        if (rule.re.test(text)) {
          fail('OWNERSHIP_VIOLATION', `Forbidden marker (${rule.name}) in workbench ${asset.path}`, {
            path: asset.path,
            rule: rule.name,
          })
        }
      }
    }
  }
}

export function verifySignatureEnvelope(sigEnvelope, expectedPayloadText, keys) {
  check(isPlainObject(sigEnvelope), 'BAD_SIGNATURE', 'Signature envelope must be a plain object')
  check(sigEnvelope.schemaVersion === SPLIT_SCHEMA_VERSION, 'BAD_SIGNATURE', 'Unsupported signature schemaVersion')
  check(sigEnvelope.algorithm === 'ed25519', 'BAD_SIGNATURE', 'Unsupported signature algorithm')
  const keyMap = normalizeKeysMap(keys)
  const key = keyMap.get(sigEnvelope.publisher)
  check(Boolean(key), 'UNKNOWN_PUBLISHER', `Untrusted or unknown publisher: ${sigEnvelope.publisher}`)
  check(typeof sigEnvelope.payload === 'string', 'BAD_SIGNATURE', 'Missing signed payload')
  const sigBytes = decodeBase64Exact(sigEnvelope.signature)
  check(
    verify(null, Buffer.from(sigEnvelope.payload, 'utf8'), key, sigBytes),
    'BAD_SIGNATURE',
    'Ed25519 signature verification failed',
  )
  check(sigEnvelope.payload === expectedPayloadText, 'DIGEST_MISMATCH', 'Signed payload does not match manifest on disk')
  const expectedDigest = sha256Hex(Buffer.from(expectedPayloadText, 'utf8'))
  if (sigEnvelope.manifestSha256 !== undefined) {
    check(sigEnvelope.manifestSha256 === expectedDigest, 'DIGEST_MISMATCH', 'manifestSha256 mismatch')
  }
  if (sigEnvelope.releaseSha256 !== undefined) {
    check(sigEnvelope.releaseSha256 === expectedDigest, 'DIGEST_MISMATCH', 'releaseSha256 mismatch')
  }
}

export function verifyArtifactFiles(
  artifactDir,
  {
    keys,
    expectedCandidateSha,
    expectedBundleDigest,
    hostCompat = {},
  } = {},
) {
  const resolvedInput = resolve(artifactDir)
  const rootStat = lstatSync(resolvedInput, { throwIfNoEntry: false })
  check(Boolean(rootStat) && rootStat.isDirectory() && !rootStat.isSymbolicLink(), 'MISSING_FILE', `Invalid artifact dir: ${artifactDir}`)
  const targetDir = realpathSync(resolvedInput)

  const manifestBytes = readRegularFile(join(targetDir, 'split-manifest.json'), 'MISSING_FILE', MAX_MANIFEST_BYTES).bytes
  const manifestText = manifestBytes.toString('utf8')
  const sigBytes = readRegularFile(join(targetDir, 'split-manifest.sig.json'), 'MISSING_FILE', MAX_MANIFEST_BYTES).bytes
  const sumsBytes = readRegularFile(join(targetDir, 'SHA256SUMS'), 'MISSING_FILE', MAX_MANIFEST_BYTES).bytes

  let manifest, sigEnvelope
  try {
    manifest = JSON.parse(manifestText)
    sigEnvelope = JSON.parse(sigBytes.toString('utf8'))
  } catch {
    fail('INVALID_MANIFEST', 'Malformed JSON in split-manifest or split-manifest.sig.json')
  }

  verifySignatureEnvelope(sigEnvelope, manifestText, keys)

  check(isPlainObject(manifest) && manifest.schemaVersion === SPLIT_SCHEMA_VERSION, 'INVALID_MANIFEST', 'Invalid split-manifest schemaVersion')
  check(manifest.publisher === sigEnvelope.publisher, 'BAD_SIGNATURE', 'Manifest publisher mismatch with signature envelope')
  check(/^[0-9a-f]{40}$/.test(manifest.candidateSha ?? ''), 'INVALID_MANIFEST', 'Invalid candidateSha in manifest')
  if (expectedCandidateSha !== undefined) {
    check(manifest.candidateSha === expectedCandidateSha, 'CANDIDATE_SHA_MISMATCH', 'candidateSha mismatch')
  }

  check(Array.isArray(manifest.files) && manifest.files.length > 0, 'INVALID_MANIFEST', 'Empty manifest.files')
  const manifestPaths = new Set()
  for (const file of manifest.files) {
    safeRelPath(file.path)
    check(!manifestPaths.has(file.path.toLowerCase()), 'UNSAFE_PATH', `Duplicate file path: ${file.path}`)
    manifestPaths.add(file.path.toLowerCase())
    check(Number.isSafeInteger(file.size) && file.size >= 0 && SHA256_RE.test(file.sha256), 'INVALID_MANIFEST', `Invalid file descriptor: ${file.path}`)
    const abs = join(targetDir, ...file.path.split('/'))
    const { bytes } = readRegularFile(abs, 'MISSING_FILE')
    check(bytes.length === file.size && sha256Hex(bytes) === file.sha256, 'DIGEST_MISMATCH', `SHA-256 mismatch for ${file.path}`, {
      path: file.path,
    })
  }
  const computedDigest = computeBundleDigest(manifest.files)
  check(manifest.bundleDigest === computedDigest, 'DIGEST_MISMATCH', 'Manifest bundleDigest mismatch')
  if (expectedBundleDigest !== undefined) {
    check(manifest.bundleDigest === expectedBundleDigest, 'DIGEST_MISMATCH', 'Expected bundleDigest mismatch')
  }

  // Verify SHA256SUMS covers every file on disk and no extra unlisted files exist.
  const sumLines = sumsBytes.toString('utf8').split('\n').filter(Boolean)
  const listedInSums = new Set()
  for (const line of sumLines) {
    const m = /^([0-9a-f]{64})  (.+)$/.exec(line)
    check(Boolean(m), 'INVALID_MANIFEST', `Malformed SHA256SUMS line: ${line}`)
    const [, expectedDigest, rel] = m
    safeRelPath(rel)
    const { bytes } = readRegularFile(join(targetDir, ...rel.split('/')), 'MISSING_FILE')
    check(sha256Hex(bytes) === expectedDigest, 'DIGEST_MISMATCH', `SHA256SUMS mismatch for ${rel}`, { path: rel })
    listedInSums.add(rel)
  }

  const diskFiles = walkRegularFiles(targetDir)
  for (const rel of diskFiles) {
    if (rel === 'SHA256SUMS') continue
    check(listedInSums.has(rel), 'UNEXPECTED_CONTENT', `Unlisted file in SHA256SUMS: ${rel}`, { path: rel })
    if (rel.startsWith('payload/')) {
      check(manifestPaths.has(rel.toLowerCase()), 'UNEXPECTED_CONTENT', `Unlisted payload file in manifest: ${rel}`, { path: rel })
    }
  }

  assertCompatibility(manifest, hostCompat)
  assertNoticesPresent(targetDir, manifest)
  if (manifest.id === WORKBENCH_PACKAGE_ID) assertWorkbenchArtifactValid(targetDir, manifest)

  return {
    verified: true,
    dir: targetDir,
    manifest,
    bundleDigest: manifest.bundleDigest,
    candidateSha: manifest.candidateSha,
  }
}
