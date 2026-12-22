#!/usr/bin/env node
import { createHash, createPublicKey, verify } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { gunzipSync } from 'node:zlib'
import {
  SUPPORTED_MANAGEMENT_API_VERSIONS,
  assertNoCliNameConflict,
} from '../../../packages/platform-contracts/dist/index.js'
import {
  computeUiBundleDigest,
  verifySignedUiBundle,
  verifyUiBundle,
} from '../../../packages/gateway-packages/src/uiInstall.mjs'
import {
  CLI_PACKAGE_ID,
  DEFAULT_DIST_UI_DIR,
  DEFAULT_WORKBENCH_DIST_DIR,
  SPLIT_SCHEMA_VERSION,
  UI_PACKAGE_ID,
  WORKBENCH_PACKAGE_ID,
  computeBundleDigest,
  sha256Hex,
} from './pack-split.mjs'

const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024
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

function fail(code, message, details = {}) {
  throw new SplitPackageError(code, message, details)
}

function check(condition, code, message, details = {}) {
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

function decodeBase64Exact(raw) {
  check(typeof raw === 'string' && raw.length > 0, 'BAD_SIGNATURE', 'Invalid base64 signature')
  const bytes = Buffer.from(raw, 'base64')
  check(bytes.toString('base64') === raw, 'BAD_SIGNATURE', 'Non-canonical base64 signature')
  return bytes
}

function readRegularFile(absPath, missingCode = 'MISSING_FILE', maxBytes = MAX_ARCHIVE_BYTES) {
  const stat = lstatSync(absPath, { throwIfNoEntry: false })
  check(Boolean(stat), missingCode, `Missing file: ${absPath}`, { path: absPath })
  check(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, 'UNSAFE_PATH', `Not a safe regular file: ${absPath}`)
  check(stat.size <= maxBytes, 'SIZE_LIMIT', `File exceeds size limit: ${absPath}`)
  return { stat, bytes: readFileSync(absPath) }
}

function walkRegularFiles(rootDir, prefix = '') {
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

function parseOctal(buf, start, len) {
  const raw = buf.toString('ascii', start, start + len).replace(/\0.*$/, '').trim()
  if (!raw) return 0
  check(/^[0-7]+$/.test(raw), 'INVALID_ARCHIVE', `Invalid octal tar header field: ${raw}`)
  return parseInt(raw, 8)
}

/**
 * Pure-Node safe USTAR .tar.gz extractor (rejects symlinks, hardlinks, traversal, PAX, and size overflows).
 */
export function extractTarGz(archivePath, destDir) {
  const { bytes: gzBytes } = readRegularFile(resolve(archivePath), 'MISSING_FILE', MAX_ARCHIVE_BYTES)
  let tarBuf
  try {
    tarBuf = gunzipSync(gzBytes)
  } catch {
    fail('INVALID_ARCHIVE', `Failed to decompress tar.gz archive: ${archivePath}`)
  }
  check(tarBuf.length % 512 === 0 && tarBuf.length <= MAX_ARCHIVE_BYTES, 'INVALID_ARCHIVE', 'Invalid tar block alignment or size')

  const resolvedDest = resolve(destDir)
  mkdirSync(resolvedDest, { recursive: true, mode: 0o755 })
  const seenLower = new Set()
  const extractedFiles = []
  let totalExtracted = 0
  let offset = 0

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512)
    offset += 512
    if (header.every(b => b === 0)) break

    const expectedSum = parseOctal(header, 148, 8)
    let actualSum = 0
    for (let i = 0; i < 512; i++) {
      actualSum += i >= 148 && i < 156 ? 0x20 : header[i]
    }
    check(expectedSum === actualSum, 'INVALID_ARCHIVE', 'Tar header checksum mismatch')

    const typeflag = String.fromCharCode(header[156] || 0x30)
    check(typeflag === '0' || typeflag === '5', 'UNSAFE_PATH', `Unsupported tar entry typeflag '${typeflag}'`)

    const rawName = header.toString('utf8', 0, 100).replace(/\0.*$/, '')
    const rawPrefix = header.toString('utf8', 345, 500).replace(/\0.*$/, '')
    const combined = rawPrefix ? `${rawPrefix}/${rawName}` : rawName
    const cleaned = combined.replace(/\/+$/, '')
    safeRelPath(cleaned)

    const lower = cleaned.toLowerCase()
    check(!seenLower.has(lower), 'UNSAFE_PATH', `Duplicate case-insensitive tar path: ${cleaned}`, { path: cleaned })
    seenLower.add(lower)

    const mode = parseOctal(header, 100, 8)
    const size = parseOctal(header, 124, 12)

    if (typeflag === '5') {
      check(size === 0, 'INVALID_ARCHIVE', `Directory entry must have size 0: ${cleaned}`)
      mkdirSync(join(resolvedDest, ...cleaned.split('/')), { recursive: true, mode: 0o755 })
      continue
    }

    totalExtracted += size
    check(totalExtracted <= MAX_ARCHIVE_BYTES, 'SIZE_LIMIT', 'Extracted archive exceeds size limit')
    const paddedSize = Math.ceil(size / 512) * 512
    check(offset + paddedSize <= tarBuf.length, 'INVALID_ARCHIVE', `Truncated tar entry payload: ${cleaned}`)

    const data = tarBuf.subarray(offset, offset + size)
    offset += paddedSize
    const parts = cleaned.split('/')
    const outPath = join(resolvedDest, ...parts)
    mkdirSync(dirname(outPath), { recursive: true, mode: 0o755 })
    const fileMode = (mode & 0o111) !== 0 ? 0o755 : 0o644
    writeFileSync(outPath, data, { flag: 'wx', mode: fileMode })
    if (process.platform !== 'win32') chmodSync(outPath, fileMode)
    extractedFiles.push(cleaned)
  }

  return { destDir: resolvedDest, files: extractedFiles }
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

function collectExternalUiDigests(dir) {
  const digests = new Map()
  if (!existsSync(dir)) return digests
  for (const rel of walkRegularFiles(dir)) {
    if (rel === 'LICENSE' || rel === 'THIRD_PARTY_NOTICES.md' || rel === 'manifest.json') continue
    const digest = sha256Hex(readFileSync(join(dir, ...rel.split('/'))))
    digests.set(digest, rel)
  }
  return digests
}

export function assertCliHasZeroUiAssets(
  artifactDir,
  manifest,
  { distUiDir = DEFAULT_DIST_UI_DIR, workbenchDistDir = DEFAULT_WORKBENCH_DIST_DIR } = {},
) {
  check(manifest.id === CLI_PACKAGE_ID && manifest.kind === 'cli-gateway', 'INVALID_MANIFEST', 'Not a CLI package')
  check(manifest.ownership?.primaryDownload === true, 'OWNERSHIP_VIOLATION', 'CLI must be marked primaryDownload')
  check(manifest.ownership?.forbidsManagementUiAssets === true, 'OWNERSHIP_VIOLATION', 'CLI must forbid UI assets')
  check(manifest.ownership?.forbidsWorkbenchAssets === true, 'OWNERSHIP_VIOLATION', 'CLI must forbid Workbench assets')
  check(Array.isArray(manifest.commands) && manifest.commands.length > 0, 'INVALID_MANIFEST', 'Missing CLI commands')
  assertNoCliNameConflict(manifest.commands, 'split-manifest.commands')

  const forbiddenPathPatterns = [
    /^payload\/public\//i,
    /^payload\/dist-ui\//i,
    /^payload\/dist\//i,
    /^payload\/assets\//i,
    /^payload\/UniGateway\.command$/i,
    /^payload\/index\.html$/i,
    /^payload\/app\.js$/i,
    /^payload\/style\.css$/i,
    /^payload\/workbench-manifest\.json$/i,
    /^signed-ui-bundle\.json$/i,
    /\.(?:html|css|svg|woff2?|ttf|png|jpg|ico)$/i,
  ]
  const allowedExact = new Set([
    'payload/unigateway',
    'payload/unigateway-console',
    'payload/bin/console.mjs',
    'payload/bin/worker.mjs',
    'payload/bin/recover.mjs',
    'payload/config.json',
    'payload/offline.json',
    'payload/README.md',
    'payload/LICENSE',
    'payload/THIRD_PARTY_NOTICES.md',
    'payload/runtime/node',
  ])

  const uiDigests = collectExternalUiDigests(distUiDir)
  const wbDigests = collectExternalUiDigests(workbenchDistDir)

  for (const file of manifest.files) {
    for (const re of forbiddenPathPatterns) {
      if (re.test(file.path)) {
        fail('UI_ASSET_LEAK_IN_CLI', `Forbidden UI/Workbench asset path in unigateway-cli: ${file.path}`, {
          path: file.path,
        })
      }
    }
    const allowedLicenseFile = file.path.startsWith('payload/licenses/')
    if (!allowedExact.has(file.path) && !allowedLicenseFile) {
      fail('UI_ASSET_LEAK_IN_CLI', `Unexpected non-CLI file in unigateway-cli: ${file.path}`, { path: file.path })
    }
    if (file.path !== 'payload/LICENSE') {
      if (uiDigests.has(file.sha256)) {
        fail('UI_ASSET_LEAK_IN_CLI', `Management UI asset digest leaked into unigateway-cli (${file.path} == ${uiDigests.get(file.sha256)})`, {
          path: file.path,
        })
      }
      if (wbDigests.has(file.sha256)) {
        fail('UI_ASSET_LEAK_IN_CLI', `Union Workbench asset digest leaked into unigateway-cli (${file.path} == ${wbDigests.get(file.sha256)})`, {
          path: file.path,
        })
      }
    }
  }

  // Verify embedded offline.json only ships backend runtimes (never frontend/management-ui/workbench).
  const cfg = JSON.parse(readFileSync(join(artifactDir, 'payload/config.json'), 'utf8'))
  const offline = JSON.parse(readFileSync(join(artifactDir, 'payload/offline.json'), 'utf8'))
  const pubPem = cfg.keys?.[offline.catalog?.publisher]
  check(Boolean(pubPem), 'UNKNOWN_PUBLISHER', 'CLI config missing publisher key for offline.json')
  check(
    verify(
      null,
      Buffer.from(offline.catalog.payload, 'utf8'),
      createPublicKey(pubPem),
      decodeBase64Exact(offline.catalog.signature),
    ),
    'BAD_SIGNATURE',
    'CLI offline.json signature invalid',
  )
  const offlineCatalog = JSON.parse(offline.catalog.payload)
  const offlineIds = new Set()
  for (const pkg of offlineCatalog.packages ?? []) {
    check(pkg.manifest?.kind === 'runtime', 'UI_ASSET_LEAK_IN_CLI', `Non-runtime package in CLI offline.json: ${pkg.manifest?.id}`)
    check(
      pkg.manifest?.id === 'unidataengine' || pkg.manifest?.id === 'uniflowengine',
      'UI_ASSET_LEAK_IN_CLI',
      `Unexpected package in CLI offline.json: ${pkg.manifest?.id}`,
    )
    offlineIds.add(pkg.manifest.id)
  }
  check(offlineIds.has('unidataengine') && offlineIds.has('uniflowengine'), 'INVALID_MANIFEST', 'CLI offline.json missing dual engines')

  // Scan CLI text/code files for leaked Management UI HTML/DOM or Workbench code or personal paths/secrets.
  const forbiddenBodyMarkers = [
    { name: 'management-ui-dom', re: /data-ui-state=|renderWorkspaceContent|<title>UniGateway/ },
    { name: 'workbench-bundle-marker', re: /OneLookDB|table-doc-workspace|literature-doc-workspace|Union Workbench - 独立/ },
    { name: 'private-key-leak', re: /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/ },
    { name: 'personal-path-macos', re: /\/Users\/[^\s"'`]+/ },
    { name: 'personal-path-linux', re: /\/home\/[^\s"'`]+/ },
    { name: 'personal-path-windows', re: /[A-Za-z]:\\Users\\[^\s"'`]+/ },
  ]
  for (const rel of ['payload/bin/console.mjs', 'payload/bin/worker.mjs', 'payload/bin/recover.mjs', 'payload/config.json']) {
    const text = readFileSync(join(artifactDir, ...rel.split('/')), 'utf8')
    for (const rule of forbiddenBodyMarkers) {
      if (rule.re.test(text)) {
        const code = rule.name.includes('ui') || rule.name.includes('workbench') ? 'UI_ASSET_LEAK_IN_CLI' : 'UNTRUSTED_PACKAGE'
        fail(code, `Forbidden marker (${rule.name}) in ${rel}`, { path: rel, rule: rule.name })
      }
    }
  }
}

function assertUiArtifactValid(artifactDir, manifest, keys, hostCompat) {
  check(manifest.id === UI_PACKAGE_ID && manifest.kind === 'management-ui', 'INVALID_MANIFEST', 'Not a Management UI package')
  const payloadDir = join(artifactDir, 'payload')
  const verifiedUi = verifyUiBundle(payloadDir, {
    supportedApiVersions: hostCompat.supportedManagementApiVersions ?? SUPPORTED_MANAGEMENT_API_VERSIONS,
    allowSymlinkRoot: false,
  })
  if (manifest.upstreamUiBundleDigest) {
    check(verifiedUi.bundleDigest === manifest.upstreamUiBundleDigest, 'DIGEST_MISMATCH', 'UI bundleDigest mismatch')
  }

  const signedBundlePath = join(artifactDir, 'signed-ui-bundle.json')
  if (existsSync(signedBundlePath)) {
    const signedBundle = JSON.parse(readRegularFile(signedBundlePath).bytes.toString('utf8'))
    const verifiedSigned = verifySignedUiBundle(signedBundle, {
      keys,
      supportedApiVersions: hostCompat.supportedManagementApiVersions ?? SUPPORTED_MANAGEMENT_API_VERSIONS,
      expectedDigest: verifiedUi.bundleDigest,
    })
    check(verifiedSigned.bundleDigest === verifiedUi.bundleDigest, 'DIGEST_MISMATCH', 'signed-ui-bundle.json digest mismatch')
  }

  // Ensure Management UI never bundles Workbench or CLI binaries
  const appJs = readFileSync(join(payloadDir, 'app.js'), 'utf8')
  check(!/OneLookDB|Union Workbench|table-doc-workspace/.test(appJs), 'OWNERSHIP_VIOLATION', 'Workbench marker leaked in unigateway-ui')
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

export function verifySplitDirectory(
  artifactDir,
  {
    keys,
    expectedCandidateSha,
    expectedBundleDigest,
    hostCompat = {},
    distUiDir = DEFAULT_DIST_UI_DIR,
    workbenchDistDir = DEFAULT_WORKBENCH_DIST_DIR,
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

  if (manifest.id === CLI_PACKAGE_ID) {
    assertCliHasZeroUiAssets(targetDir, manifest, { distUiDir, workbenchDistDir })
  } else if (manifest.id === UI_PACKAGE_ID) {
    assertUiArtifactValid(targetDir, manifest, keys, hostCompat)
  } else if (manifest.id === WORKBENCH_PACKAGE_ID) {
    assertWorkbenchArtifactValid(targetDir, manifest)
  } else {
    fail('INVALID_MANIFEST', `Unknown split package id: ${manifest.id}`)
  }

  return {
    verified: true,
    dir: targetDir,
    manifest,
    bundleDigest: manifest.bundleDigest,
    candidateSha: manifest.candidateSha,
  }
}

export function extractAndVerifySplitArchive(archivePath, extractDir, options = {}) {
  const { expectedArchiveSha256, ...verifyOptions } = options
  const { bytes } = readRegularFile(resolve(archivePath), 'MISSING_FILE', MAX_ARCHIVE_BYTES)
  const actualArchiveSha = sha256Hex(bytes)
  if (expectedArchiveSha256 !== undefined) {
    check(actualArchiveSha === expectedArchiveSha256, 'DIGEST_MISMATCH', 'Archive SHA-256 mismatch', {
      expected: expectedArchiveSha256,
      actual: actualArchiveSha,
    })
  }
  extractTarGz(archivePath, extractDir)
  const verified = verifySplitDirectory(extractDir, verifyOptions)
  return {
    ...verified,
    archivePath: resolve(archivePath),
    archiveSha256: actualArchiveSha,
    archiveSize: bytes.length,
  }
}

export function verifySplitRelease(
  releaseDir,
  {
    keys,
    extractBaseDir,
    hostCompat = {},
    distUiDir = DEFAULT_DIST_UI_DIR,
    workbenchDistDir = DEFAULT_WORKBENCH_DIST_DIR,
  } = {},
) {
  const targetDir = resolve(releaseDir)
  const releaseText = readRegularFile(join(targetDir, 'split-release.json'), 'MISSING_FILE', MAX_MANIFEST_BYTES).bytes.toString('utf8')
  const sigText = readRegularFile(join(targetDir, 'split-release.sig.json'), 'MISSING_FILE', MAX_MANIFEST_BYTES).bytes.toString('utf8')
  const releaseIndex = JSON.parse(releaseText)
  const sigEnvelope = JSON.parse(sigText)
  const effectiveKeys = keys ?? { [releaseIndex.publisher]: releaseIndex.publicKeyPem }
  verifySignatureEnvelope(sigEnvelope, releaseText, effectiveKeys)

  const results = {}
  for (const name of ['unigateway-cli', 'unigateway-ui', 'union-workbench']) {
    const info = releaseIndex.artifacts?.[name]
    check(Boolean(info), 'MISSING_FILE', `Missing artifact entry in split-release.json: ${name}`)
    const dirResult = verifySplitDirectory(join(targetDir, info.dir), {
      keys: effectiveKeys,
      expectedCandidateSha: releaseIndex.candidateSha,
      expectedBundleDigest: info.bundleDigest,
      hostCompat,
      distUiDir,
      workbenchDistDir,
    })
    let archiveResult = null
    if (extractBaseDir) {
      archiveResult = extractAndVerifySplitArchive(
        join(targetDir, info.archive),
        join(resolve(extractBaseDir), name),
        {
          keys: effectiveKeys,
          expectedArchiveSha256: info.archiveSha256,
          expectedCandidateSha: releaseIndex.candidateSha,
          expectedBundleDigest: info.bundleDigest,
          hostCompat,
          distUiDir,
          workbenchDistDir,
        },
      )
    }
    results[name] = { dirResult, archiveResult, info }
  }

  return {
    verified: true,
    candidateSha: releaseIndex.candidateSha,
    publisher: releaseIndex.publisher,
    results,
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      'release-dir': { type: 'string' },
      'artifact-dir': { type: 'string' },
      archive: { type: 'string' },
      'extract-dir': { type: 'string' },
      'public-key': { type: 'string' },
      publisher: { type: 'string', default: 'union' },
      'expected-sha': { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  })
  const keys = values['public-key']
    ? { [values.publisher]: readFileSync(resolve(values['public-key']), 'utf8') }
    : undefined

  let result
  if (values['release-dir']) {
    result = verifySplitRelease(values['release-dir'], {
      keys,
      extractBaseDir: values['extract-dir'],
    })
  } else if (values.archive) {
    if (!values['extract-dir']) throw new Error('--extract-dir is required with --archive')
    result = extractAndVerifySplitArchive(values.archive, values['extract-dir'], {
      keys,
      expectedCandidateSha: values['expected-sha'],
    })
  } else if (values['artifact-dir']) {
    result = verifySplitDirectory(values['artifact-dir'], {
      keys,
      expectedCandidateSha: values['expected-sha'],
    })
  } else {
    throw new Error('Provide --release-dir, --artifact-dir, or --archive')
  }

  if (values.json) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    console.log(`Verified candidateSha=${result.candidateSha}`)
  }
}
