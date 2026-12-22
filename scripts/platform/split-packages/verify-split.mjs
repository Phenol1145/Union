#!/usr/bin/env node
import { createPublicKey, verify } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { gunzipSync } from 'node:zlib'
import {
  SUPPORTED_MANAGEMENT_API_VERSIONS,
  assertNoCliNameConflict,
} from '../../../packages/platform-contracts/dist/index.js'
import { verifySignedUiBundle, verifyUiBundle } from '../../../packages/gateway-packages/src/uiInstall.mjs'
import {
  CLI_PACKAGE_ID,
  DEFAULT_DIST_UI_DIR,
  DEFAULT_WORKBENCH_DIST_DIR,
  UI_PACKAGE_ID,
  WORKBENCH_PACKAGE_ID,
  sha256Hex,
} from './pack-split.mjs'

import { verifyBuiltOnboardingUi } from '../../../packages/gateway-console/ui-onboarding/build.mjs'
import {
  MAX_ARCHIVE_BYTES, MAX_MANIFEST_BYTES, SplitPackageError, assertCompatibility, check, decodeBase64Exact,
  fail, readRegularFile, safeRelPath, verifyArtifactFiles, verifySignatureEnvelope, walkRegularFiles,
} from '../../../packages/gateway-console/src/verifyArtifact.mjs'
export { SplitPackageError, assertCompatibility, safeRelPath, verifySignatureEnvelope }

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
    'payload/bin/unigateway-dynamic.mjs',
    'payload/bin/recover.mjs',
    'payload/config.json',
    'payload/offline.json',
    'payload/README.md',
    'payload/LICENSE',
    'payload/THIRD_PARTY_NOTICES.md',
    'payload/runtime/node',
  ])

  // Only byte-for-byte matches of the separately built first-run launcher are permitted.
  const launcher = verifyBuiltOnboardingUi()
  const launcherFiles = new Map(['manifest.json', ...launcher.manifest.assets.map(a => a.path)]
    .map(name => ['payload/dist-onboarding/' + name, sha256Hex(readFileSync(join(launcher.outDir, name)))]))
  check(manifest.onboarding?.launcherDigest === launcher.manifest.bundleDigest, 'DIGEST_MISMATCH', 'Launcher digest mismatch')
  const uiDigests = collectExternalUiDigests(distUiDir)
  const wbDigests = collectExternalUiDigests(workbenchDistDir)

  for (const file of manifest.files) {
    const launcherAsset = launcherFiles.has(file.path)
    if (launcherAsset) {
      check(launcherFiles.get(file.path) === file.sha256, 'UI_ASSET_LEAK_IN_CLI', 'Unrecognized launcher asset')
      launcherFiles.delete(file.path)
    }
    for (const re of forbiddenPathPatterns) {
      if (!launcherAsset && re.test(file.path)) {
        fail('UI_ASSET_LEAK_IN_CLI', `Forbidden UI/Workbench asset path in unigateway-cli: ${file.path}`, {
          path: file.path,
        })
      }
    }
    const allowedLicenseFile = file.path.startsWith('payload/licenses/')
    if (!launcherAsset && !allowedExact.has(file.path) && !allowedLicenseFile) {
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
  check(launcherFiles.size === 0, 'MISSING_FILE', 'Missing required launcher files')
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

export function verifySplitDirectory(artifactDir, options = {}) {
  const verified = verifyArtifactFiles(artifactDir, options)
  const { manifest, dir } = verified
  if (manifest.id === CLI_PACKAGE_ID) {
    assertCliHasZeroUiAssets(dir, manifest, options)
  } else if (manifest.id === UI_PACKAGE_ID) {
    assertUiArtifactValid(dir, manifest, options.keys, options.hostCompat ?? {})
  } else if (manifest.id !== WORKBENCH_PACKAGE_ID) {
    fail('INVALID_MANIFEST', `Unknown split package id: ${manifest.id}`)
  }
  return verified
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
