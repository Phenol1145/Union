import { execFile } from 'node:child_process'
import { createHash, createPublicKey, randomBytes, randomUUID, verify as verifySignature } from 'node:crypto'
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ONBOARDING_ERROR_CATALOG,
  ONBOARDING_SCHEMA_VERSION,
  OnboardingContractError,
  buildOnboardingPlan,
  createOnboardingSession,
  resolveOnboardingResume,
  transitionOnboardingState,
  validateManifest,
  validateOnboardingPlanConfirmation,
} from '@uni/platform-contracts'
import { checkHealth, cleanupStaleState, getDaemonStatus } from './daemon.mjs'
import {
  applyOnboardingPlan,
  defaultStateDir,
  detectOnboardingEnvironment,
  detectPlatformId,
  mapErrorToOnboardingError,
  onboardingPaths,
  resolveHomePath,
  resolveProfileAndCombination,
  sanitizeText,
  validateSafeTargetPath,
  verifyFirstResult,
  verifyRemoteEndpoint,
} from './onboardingWizard.mjs'
import { requestConsole } from './server.mjs'
import { DEFAULT_DIST_UI_DIR } from './uiLoader.mjs'
import { inspectWorkbenchInstallation } from './workbenchInstall.mjs'

export const DEFAULT_DIST_ONBOARDING_DIR = fileURLToPath(new URL('../dist-onboarding', import.meta.url))
export const DEFAULT_WORKBENCH_DIST_DIR = fileURLToPath(
  new URL('../../../apps/unimap-desktop/dist', import.meta.url),
)

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost'])
const MAX_BUNDLE_UPLOAD_BYTES = 64 * 1024 * 1024
const MAX_JSON_BODY_BYTES = 256 * 1024
const MAX_STAGED_BUNDLES = 4
const MAX_PENDING_PLANS = 16
const MAX_USED_PLAN_IDS = 256

const ROUTE_TO_ASSET = Object.freeze({
  '/': 'index.html',
  '/index.html': 'index.html',
  '/app.js': 'app.js',
  '/style.css': 'style.css',
  '/LICENSE': 'LICENSE',
  '/THIRD_PARTY_NOTICES.md': 'THIRD_PARTY_NOTICES.md',
})

const WORKBENCH_MIME = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
})

const key = () => randomBytes(32).toString('base64url')

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function failCode(code, message) {
  throw Object.assign(new Error(message || code), { code })
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === null || proto === Object.prototype
}

function assertLoopbackOrigin(req, origin) {
  const host = req.headers.host
  const reqOrigin = req.headers.origin
  if (!host || `http://${host}` !== origin) return false
  if (reqOrigin !== undefined && reqOrigin !== origin) return false
  return true
}

function sendJson(res, status, payload) {
  if (res.destroyed) return
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

function setSecurityHeaders(res, { allowScriptEval = false } = {}) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader(
    'Content-Security-Policy',
    allowScriptEval
      ? "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
      : "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  )
}

async function readBody(req, limitBytes) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > limitBytes) {
      throw new OnboardingContractError('INVALID_ONBOARDING_INPUT', 'body', '请求体超出大小限制')
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function readPrivateJsonSafe(filePath) {
  const stat = lstatSync(filePath, { throwIfNoEntry: false })
  if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) return null
  if (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0)) {
    throw new OnboardingContractError('PERMISSION_DENIED', filePath, '状态文件权限必须为 0600')
  }
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

/**
 * Loads and verifies the built GUI onboarding static bundle (`dist-onboarding/`).
 * Never requires optional Management UI (`dist-ui/`).
 */
export function loadOnboardingUiBundle(onboardingUiDir = DEFAULT_DIST_ONBOARDING_DIR) {
  const dir = resolve(onboardingUiDir)
  const manifestPath = join(dir, 'manifest.json')
  if (!existsSync(manifestPath)) {
    failCode('ONBOARDING_ASSETS_MISSING', `Missing onboarding manifest: ${manifestPath}`)
  }
  const manifestStat = lstatSync(manifestPath)
  if (!manifestStat.isFile() || manifestStat.isSymbolicLink() || manifestStat.nlink !== 1) {
    failCode('UNSAFE_PATH', 'Invalid manifest.json file type')
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (
    !isPlainObject(manifest) ||
    manifest.schemaVersion !== 1 ||
    manifest.id !== 'unigateway.onboarding-launcher' ||
    manifest.kind !== 'onboarding-launcher' ||
    manifest.requiresManagementUi !== false ||
    !Array.isArray(manifest.assets)
  ) {
    failCode('INVALID_ONBOARDING_MANIFEST', 'Invalid onboarding launcher manifest')
  }

  const assetsByPath = new Map()
  for (const asset of manifest.assets) {
    if (
      !isPlainObject(asset) ||
      typeof asset.path !== 'string' ||
      asset.path.includes('..') ||
      asset.path.startsWith('/') ||
      typeof asset.sha256 !== 'string' ||
      !Number.isSafeInteger(asset.size)
    ) {
      failCode('INVALID_ONBOARDING_MANIFEST', 'Invalid onboarding asset entry')
    }
    const absPath = join(dir, asset.path)
    const stat = lstatSync(absPath, { throwIfNoEntry: false })
    if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
      failCode('ONBOARDING_ASSETS_MISSING', `Missing or unsafe onboarding asset: ${asset.path}`)
    }
    const bytes = readFileSync(absPath)
    if (bytes.length !== asset.size || sha256Hex(bytes) !== asset.sha256) {
      failCode('DIGEST_MISMATCH', `Digest mismatch for onboarding asset: ${asset.path}`)
    }
    assetsByPath.set(asset.path, { ...asset, absPath })
  }

  const canonical = manifest.assets
    .map(a => `${a.sha256}  ${a.path}  ${a.size}`)
    .sort()
    .join('\n')
  if (sha256Hex(Buffer.from(canonical + '\n', 'utf8')) !== manifest.bundleDigest) {
    failCode('DIGEST_MISMATCH', 'Onboarding bundleDigest mismatch')
  }

  const routeAssets = new Map()
  for (const [route, relPath] of Object.entries(ROUTE_TO_ASSET)) {
    const asset = assetsByPath.get(relPath)
    if (asset) routeAssets.set(route, asset)
  }
  if (!routeAssets.has('/') || !routeAssets.has('/app.js') || !routeAssets.has('/style.css')) {
    failCode('INVALID_ONBOARDING_MANIFEST', 'Missing required onboarding assets')
  }

  return { dir, manifest, bundleDigest: manifest.bundleDigest, routeAssets }
}

export function readVerifiedOnboardingAsset(bundle, pathname) {
  const asset = bundle?.routeAssets?.get(pathname)
  if (!asset) return null
  const stat = lstatSync(asset.absPath, { throwIfNoEntry: false })
  if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
    failCode('DIGEST_MISMATCH', 'Onboarding asset tampered')
  }
  const bytes = readFileSync(asset.absPath)
  if (bytes.length !== asset.size || sha256Hex(bytes) !== asset.sha256) {
    failCode('DIGEST_MISMATCH', 'Onboarding asset digest mismatch')
  }
  return { bytes, contentType: asset.contentType, asset }
}

/**
 * Checks whether a desktop display and system browser are available for GUI onboarding.
 * Explicit `DISPLAY=""` or Linux without DISPLAY/WAYLAND_DISPLAY or `probeOverrides.displayMode === 'headless'`
 * yields `GUI_DISPLAY_UNAVAILABLE`.
 */
export function detectGuiAvailability({ env = process.env, probeOverrides = {} } = {}) {
  const hasExplicitEmptyDisplay =
    Object.prototype.hasOwnProperty.call(env, 'DISPLAY') && env.DISPLAY === '' && !env.WAYLAND_DISPLAY

  let displayMode
  if (probeOverrides.displayMode === 'headless' || probeOverrides.displayMode === 'desktop') {
    displayMode = probeOverrides.displayMode
  } else if (hasExplicitEmptyDisplay) {
    displayMode = 'headless'
  } else if (process.platform === 'darwin' || process.platform === 'win32') {
    displayMode = env.SSH_CONNECTION && !env.DISPLAY ? 'headless' : 'desktop'
  } else {
    displayMode = env.DISPLAY || env.WAYLAND_DISPLAY ? 'desktop' : 'headless'
  }

  const browserAvailable =
    probeOverrides.browserAvailable !== undefined
      ? Boolean(probeOverrides.browserAvailable)
      : displayMode === 'desktop'

  if (displayMode === 'headless' || !browserAvailable) {
    const spec = ONBOARDING_ERROR_CATALOG.GUI_DISPLAY_UNAVAILABLE
    return {
      available: false,
      displayMode,
      browserAvailable,
      platformId: probeOverrides.platformId ?? detectPlatformId(),
      code: 'GUI_DISPLAY_UNAVAILABLE',
      message: spec.message,
      cliFallback: spec.cliFallback,
      recoverySteps: [...spec.recoverySteps],
    }
  }

  return {
    available: true,
    displayMode,
    browserAvailable,
    platformId: probeOverrides.platformId ?? detectPlatformId(),
    code: null,
    cliFallback: './unigateway quickstart --cli',
  }
}

export async function openSystemBrowser(url, { env = process.env } = {}) {
  return new Promise(resolveOpen => {
    const command =
      process.platform === 'darwin'
        ? ['/usr/bin/open', [url]]
        : process.platform === 'win32'
          ? ['cmd.exe', ['/c', 'start', '', url]]
          : ['xdg-open', [url]]
    execFile(command[0], command[1], { env }, error => {
      if (error) resolveOpen({ opened: false, error: sanitizeText(error.message) })
      else resolveOpen({ opened: true })
    })
  })
}

function parseAndVerifyBundleInMemory(rawBytes, keys = {}) {
  let parsed
  try {
    parsed = JSON.parse(rawBytes.toString('utf8'))
  } catch {
    throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'bundle', '离线包不是合法 JSON')
  }
  const envelope = parsed?.catalog
  if (
    !envelope ||
    typeof envelope !== 'object' ||
    typeof envelope.publisher !== 'string' ||
    typeof envelope.payload !== 'string' ||
    typeof envelope.signature !== 'string' ||
    !parsed.files ||
    typeof parsed.files !== 'object' ||
    Array.isArray(parsed.files)
  ) {
    throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'bundle', '离线包签名信封结构不完整')
  }

  if (!keys || typeof keys !== 'object' || Array.isArray(keys) || Object.keys(keys).length === 0) {
    throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'bundle.keys', '未配置受信发布者公钥，拒绝加载未验签离线包')
  }
  const keyInput = keys[envelope.publisher]
  if (!keyInput) {
    throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'bundle.publisher', '离线包发布者不在受信列表')
  }
  let pubKey
  try {
    pubKey =
      typeof keyInput === 'string' && keyInput.startsWith('-----BEGIN PUBLIC KEY-----')
        ? createPublicKey(keyInput)
        : keyInput
  } catch {
    throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'bundle.keys', '受信发布者公钥格式无效')
  }
  if (pubKey?.type !== 'public' || pubKey.asymmetricKeyType !== 'ed25519') {
    throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'bundle.keys', '受信发布者公钥必须为 Ed25519 公钥')
  }
  const sigBytes = Buffer.from(envelope.signature, 'base64')
  if (
    sigBytes.toString('base64') !== envelope.signature ||
    !verifySignature(null, Buffer.from(envelope.payload), pubKey, sigBytes)
  ) {
    throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'bundle.signature', '离线包 Ed25519 签名验证失败')
  }
  const signatureVerified = true

  let catalogPayload
  try {
    catalogPayload = JSON.parse(envelope.payload)
  } catch {
    throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'bundle.payload', '离线清单 JSON 损坏')
  }
  if (catalogPayload?.version !== 1 || !Array.isArray(catalogPayload.packages)) {
    throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'bundle.payload', '离线清单版本或结构无效')
  }

  const catalogItems = []
  const packageIds = []
  for (const pkg of catalogPayload.packages) {
    const manifest = validateManifest(pkg?.manifest)
    const files = Array.isArray(pkg?.files) ? pkg.files : []
    let totalBytes = 0
    for (const file of files) {
      const encoded = parsed.files[file.sha256]
      if (typeof encoded !== 'string') {
        throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'bundle.files', `缺少文件载荷 ${file.path}`)
      }
      const bytes = Buffer.from(encoded, 'base64')
      if (bytes.toString('base64') !== encoded || bytes.length !== file.size || sha256Hex(bytes) !== file.sha256) {
        throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'bundle.files', `文件校验摘要不匹配: ${file.path}`)
      }
      totalBytes += bytes.length
    }
    packageIds.push(manifest.id)
    catalogItems.push({
      id: manifest.id,
      version: manifest.version ?? '2.1.0',
      publisher: envelope.publisher,
      sha256: sha256Hex(JSON.stringify(files)),
      signatureVerified,
      sourceType: 'bundled-offline',
      downloadBytes: 0,
      diskRequiredBytes: Math.max(totalBytes, 1024),
      compatiblePlatforms: ['*'],
    })
  }

  return {
    digest: sha256Hex(rawBytes),
    publisher: envelope.publisher,
    packageIds,
    catalogItems,
  }
}

/**
 * Starts a local loopback static server for the built Union Standalone Workbench (`dist/`).
 */
export async function startWorkbenchStaticServer({
  workbenchDir = DEFAULT_WORKBENCH_DIST_DIR,
  assetsByPath,
  host = '127.0.0.1',
  port = 0,
} = {}) {
  if (!LOOPBACK_HOSTS.has(host)) failCode('FORBIDDEN', 'Workbench server must bind to loopback')
  const root = realpathSync(resolve(workbenchDir))
  const indexHtml = join(root, 'index.html')
  if (!existsSync(indexHtml)) {
    throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'workbenchDir', '未找到已构建的 Union 工作台产物 (index.html)')
  }

  const hostHeader = host.includes(':') ? `[${host}]` : host
  let expectedHost = ''
  let expectedOrigin = ''

  const server = createServer((req, res) => {
    setSecurityHeaders(res, { allowScriptEval: true })
    if (
      !expectedHost ||
      req.headers.host !== expectedHost ||
      (req.headers.origin !== undefined && req.headers.origin !== expectedOrigin)
    ) {
      return sendJson(res, 403, { error: 'FORBIDDEN' })
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' })
    }
    let relPath
    try {
      const url = new URL(req.url, expectedOrigin)
      relPath = decodeURIComponent(url.pathname)
    } catch {
      return sendJson(res, 400, { error: 'INVALID_REQUEST' })
    }
    if (relPath === '/' || relPath === '') relPath = '/index.html'
    const resolvedFile = resolve(root, `.${relPath}`)
    const relCheck = relative(root, resolvedFile)
    if (relCheck.startsWith('..') || relCheck.includes(`..${sep}`) || resolvedFile === root) {
      return sendJson(res, 403, { error: 'FORBIDDEN' })
    }
    const stat = lstatSync(resolvedFile, { throwIfNoEntry: false })
    if (!stat || !stat.isFile() || stat.isSymbolicLink()) {
      return sendJson(res, 404, { error: 'NOT_FOUND' })
    }
    const asset = assetsByPath?.get(relCheck.split(sep).join('/'))
    if (assetsByPath && (!asset || stat.nlink !== 1)) return sendJson(res, 403, { error: 'FORBIDDEN' })
    const bytes = readFileSync(resolvedFile)
    if (asset && (asset.size !== bytes.length || asset.sha256 !== sha256Hex(bytes))) {
      return sendJson(res, 403, { error: 'DIGEST_MISMATCH' })
    }
    const ext = extname(resolvedFile).toLowerCase()
    const contentType = WORKBENCH_MIME[ext] ?? 'application/octet-stream'
    res.writeHead(200, { 'Content-Type': contentType })
    if (req.method === 'HEAD') return res.end()
    return res.end(bytes)
  })

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(port, host, resolveListen)
  })
  const addr = server.address()
  expectedHost = `${hostHeader}:${addr.port}`
  expectedOrigin = `http://${expectedHost}`
  const origin = expectedOrigin
  return {
    origin,
    url: `${origin}/index.html`,
    workbenchDir: root,
    close() {
      return new Promise(resolveClose => server.close(() => resolveClose()))
    },
  }
}

/**
 * Starts the self-contained GUI first-launch onboarding server on loopback (`127.0.0.1`).
 * Does NOT depend on `dist-ui` being pre-installed.
 */
export async function startGuiOnboardingServer({
  stateDir = defaultStateDir(),
  config = {},
  configFile,
  bundlePath,
  uiSourceDir,
  workbenchDir,
  onboardingUiDir = DEFAULT_DIST_ONBOARDING_DIR,
  host = '127.0.0.1',
  port = 0,
  launchTtlMs = 120_000,
  sessionTtlMs = 3_600_000,
  probeOverrides = {},
  hooks = {},
  daemonEntrypoint,
  skipSample = false,
  env = process.env,
  now = () => Date.now(),
} = {}) {
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new OnboardingContractError('PERMISSION_DENIED', 'host', 'GUI 引导仅允许绑定本机回环地址')
  }

  const bundle = loadOnboardingUiBundle(onboardingUiDir)
  const effectiveUiDirOpt = uiSourceDir

  const launchNonce = key()
  const launchExpiresAt = now() + launchTtlMs
  let launchNonceUsed = false
  const sessions = new Map()
  const stagedBundles = new Map()
  const pendingPlans = new Map()
  const usedPlanIds = new Set()
  let activeStateDir = stateDir
  let activeWorkbenchServer = null
  let activeSession = createOnboardingSession({
    sessionId: `gui-${randomUUID().slice(0, 8)}`,
    surface: 'gui-first-launch',
    journey: 'fresh-install',
    nowMs: now(),
  })

  function rememberStagedBundle(entry) {
    if (stagedBundles.size >= MAX_STAGED_BUNDLES) {
      stagedBundles.delete(stagedBundles.keys().next().value)
    }
    const id = `bundle-${randomUUID().slice(0, 8)}`
    stagedBundles.set(id, entry)
    return id
  }

  function rememberPendingPlan(planId, data) {
    if (pendingPlans.size >= MAX_PENDING_PLANS) {
      pendingPlans.delete(pendingPlans.keys().next().value)
    }
    pendingPlans.set(planId, data)
  }

  function markPlanUsed(planId) {
    if (usedPlanIds.size >= MAX_USED_PLAN_IDS) {
      usedPlanIds.delete(usedPlanIds.values().next().value)
    }
    usedPlanIds.add(planId)
    pendingPlans.delete(planId)
  }

  function mapErrorPayload(err, fallbackCode = 'INVALID_ONBOARDING_INPUT') {
    const mapped =
      err instanceof OnboardingContractError
        ? err
        : mapErrorToOnboardingError(err, fallbackCode, 'gui-onboarding')
    const spec = ONBOARDING_ERROR_CATALOG[mapped.code] ?? ONBOARDING_ERROR_CATALOG.INVALID_ONBOARDING_INPUT
    return {
      ok: false,
      code: mapped.code,
      message: sanitizeText(mapped.message),
      details: {
        ...mapped.details,
        title: spec.title,
        recoverySteps: spec.recoverySteps,
        cliFallback: mapped.details?.cliFallback ?? spec.cliFallback,
        writesPerformed: Boolean(mapped.onboardingSession?.writesPerformed ?? activeSession.writesPerformed),
      },
    }
  }

  function buildDetectionResponse(det, overrideUiAvailable) {
    const installed = det.snapshot.installedComponentIds ?? []
    const uiCheckDir = effectiveUiDirOpt ?? DEFAULT_DIST_UI_DIR
    const uiAvailable = overrideUiAvailable ?? existsSync(join(uiCheckDir, 'manifest.json'))
    const wbAvailable = installed.includes('union.workbench') || Boolean(workbenchDir && !det.workbenchError)
    return {
      ok: true,
      stateDir: det.stateDir,
      snapshot: det.snapshot,
      onboardingCompleted: det.onboardingCompleted,
      installedComponents: installed,
      checkpoint: det.checkpoint,
      checkpointError: det.checkpointError ? mapErrorPayload(det.checkpointError) : null,
      bundlePath: det.bundlePath ?? null,
      uiAvailable,
      workbenchAvailable: wbAvailable,
      existingWorkspaceCount: det.snapshot.existingWorkspaceCount ?? 0,
    }
  }

  let origin = ''
  const server = createServer(async (req, res) => {
    setSecurityHeaders(res)
    if (!assertLoopbackOrigin(req, origin)) {
      return sendJson(res, 403, { ok: false, code: 'FORBIDDEN', message: 'Forbidden origin or host' })
    }

    try {
      const reqUrl = new URL(req.url, origin)
      const pathname = reqUrl.pathname

      if (req.method === 'GET') {
        const asset = readVerifiedOnboardingAsset(bundle, pathname)
        if (asset) {
          res.writeHead(200, { 'Content-Type': asset.contentType })
          return res.end(asset.bytes)
        }
        return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: 'Not found' })
      }

      if (req.method !== 'POST') {
        return sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' })
      }

      const auth = req.headers.authorization
      if (pathname === '/api/session') {
        const provided = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : ''
        if (!provided || launchNonceUsed || provided !== launchNonce || now() >= launchExpiresAt) {
          return sendJson(res, 401, { ok: false, code: 'PERMISSION_DENIED', message: '引导一次性会话已失效或无效' })
        }
        launchNonceUsed = true
        const token = key()
        const sessionId = `onb-sess-${randomBytes(8).toString('hex')}`
        const expiresAt = now() + sessionTtlMs
        if (sessions.size >= 8) sessions.delete(sessions.keys().next().value)
        sessions.set(`Bearer ${token}`, { sessionId, expiresAt })
        return sendJson(res, 200, { ok: true, token, sessionId, expiresAt })
      }

      const sess = typeof auth === 'string' ? sessions.get(auth) : undefined
      if (!sess || now() >= sess.expiresAt) {
        return sendJson(res, 401, { ok: false, code: 'PERMISSION_DENIED', message: '引导会话未授权或已过期' })
      }

      if (pathname === '/api/import-bundle') {
        const rawBytes = await readBody(req, MAX_BUNDLE_UPLOAD_BYTES)
        const rawName = decodeURIComponent(String(req.headers['x-bundle-filename'] || 'offline-bundle.json'))
        const filename = rawName.split(/[\\/]/).pop() || 'offline-bundle.json'
        let parsedCfgKeys = config?.keys ?? {}
        if (configFile && existsSync(configFile)) {
          try {
            const cfgFromDisk = JSON.parse(readFileSync(configFile, 'utf8'))
            if (cfgFromDisk?.keys) parsedCfgKeys = { ...cfgFromDisk.keys, ...parsedCfgKeys }
          } catch {
            /* ignore */
          }
        }
        const verified = parseAndVerifyBundleInMemory(rawBytes, parsedCfgKeys)
        const stagedBundleId = rememberStagedBundle({ ...verified, rawBytes, filename })
        return sendJson(res, 200, {
          ok: true,
          stagedBundleId,
          filename,
          publisher: verified.publisher,
          packageIds: verified.packageIds,
          digest: verified.digest,
        })
      }

      const rawJson = await readBody(req, MAX_JSON_BODY_BYTES)
      const body = rawJson.length ? JSON.parse(rawJson.toString('utf8')) : {}
      if (!isPlainObject(body)) {
        return sendJson(res, 400, mapErrorPayload(new OnboardingContractError('INVALID_ONBOARDING_INPUT', 'body')))
      }

      if (pathname === '/api/import-bundle-path') {
        const pathInput = typeof body.bundlePath === 'string' ? body.bundlePath.trim() : ''
        if (!pathInput) {
          throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'bundlePath', '离线包路径不能为空')
        }
        const resolvedBundle = resolve(resolveHomePath(pathInput))
        const stat = lstatSync(resolvedBundle, { throwIfNoEntry: false })
        if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
          throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'bundlePath', '离线包文件不存在或为不安全链接')
        }
        const rawBytes = readFileSync(resolvedBundle)
        let parsedCfgKeys = config?.keys ?? {}
        if (configFile && existsSync(configFile)) {
          try {
            const cfgFromDisk = JSON.parse(readFileSync(configFile, 'utf8'))
            if (cfgFromDisk?.keys) parsedCfgKeys = { ...cfgFromDisk.keys, ...parsedCfgKeys }
          } catch {
            /* ignore */
          }
        }
        const verified = parseAndVerifyBundleInMemory(rawBytes, parsedCfgKeys)
        const stagedBundleId = rememberStagedBundle({
          ...verified,
          rawBytes,
          filename: resolvedBundle.split(/[\\/]/).pop() || 'offline-bundle.json',
          sourcePath: resolvedBundle,
        })
        return sendJson(res, 200, {
          ok: true,
          stagedBundleId,
          filename: resolvedBundle.split(/[\\/]/).pop(),
          publisher: verified.publisher,
          packageIds: verified.packageIds,
          digest: verified.digest,
        })
      }

      if (pathname === '/api/detect') {
        const targetDir = typeof body.stateDir === 'string' && body.stateDir.trim() ? body.stateDir.trim() : activeStateDir
        activeStateDir = targetDir
        const det = await detectOnboardingEnvironment({
          stateDir: targetDir,
          config,
          configFile,
          bundlePath: body.bundlePath || bundlePath,
          uiSourceDir: effectiveUiDirOpt,
          workbenchDir,
          probeOverrides,
          env,
        })
        return sendJson(res, 200, buildDetectionResponse(det))
      }

      if (pathname === '/api/validate-path') {
        try {
          const validated = validateSafeTargetPath(body.installPath, 'installPath')
          return sendJson(res, 200, {
            ok: true,
            valid: true,
            path: validated.path,
            resolvedPath: validated.resolvedPath,
          })
        } catch (err) {
          const payload = mapErrorPayload(err, 'UNSAFE_INSTALL_PATH')
          return sendJson(res, 200, { ok: true, valid: false, ...payload })
        }
      }

      if (pathname === '/api/probe-remote') {
        const verified = await verifyRemoteEndpoint(body.remoteTarget, {
          fetchImpl: hooks.fetchImpl,
          timeoutMs: hooks.remoteTimeoutMs,
        })
        return sendJson(res, 200, { ok: true, remoteTarget: verified })
      }

      if (pathname === '/api/resume-info') {
        const targetDir = typeof body.stateDir === 'string' && body.stateDir.trim() ? body.stateDir.trim() : activeStateDir
        const det = await detectOnboardingEnvironment({
          stateDir: targetDir,
          config,
          configFile,
          bundlePath,
          uiSourceDir: effectiveUiDirOpt,
          workbenchDir,
          probeOverrides,
          env,
        })
        if (det.checkpointError) throw det.checkpointError
        if (!det.checkpoint) {
          throw new OnboardingContractError('RESUME_CONFLICT', 'checkpoint', '未检测到可恢复的安装检查点')
        }
        const paths = onboardingPaths(det.stateDir)
        const resumeCtx = readPrivateJsonSafe(paths.resumeContextFile)
        if (!resumeCtx?.plan) {
          throw new OnboardingContractError('RESUME_CONFLICT', paths.resumeContextFile, '缺少检查点恢复上下文')
        }
        const outcome = resolveOnboardingResume(det.checkpoint, {
          planId: resumeCtx.plan.planId,
          planDigest: resumeCtx.plan.planDigest,
          installPath: resumeCtx.plan.installPath,
        })
        const resumedPlan = resumeCtx.plan
        if (now() >= resumedPlan.expiresAt) throw new OnboardingContractError('PLAN_EXPIRED', 'plan.expiresAt')
        rememberPendingPlan(resumedPlan.planId, {
          plan: resumedPlan,
          resumed: true,
          resumeCtx,
          detection: det,
        })
        return sendJson(res, 200, {
          ok: true,
          checkpoint: outcome.checkpoint,
          plan: resumedPlan,
          skippedCompletedSteps: outcome.skippedCompletedSteps,
          remainingApplySteps: outcome.remainingApplySteps,
        })
      }

      if (pathname === '/api/plan') {
        const targetDir = typeof body.installPath === 'string' && body.installPath.trim() ? body.installPath.trim() : activeStateDir
        activeStateDir = targetDir
        validateSafeTargetPath(targetDir, 'installPath')

        const det = await detectOnboardingEnvironment({
          stateDir: targetDir,
          config,
          configFile,
          bundlePath: body.bundlePath || bundlePath,
          uiSourceDir: effectiveUiDirOpt,
          workbenchDir,
          remoteTarget: body.remoteTarget,
          probeOverrides,
          env,
        })

        const staged = body.stagedBundleId ? stagedBundles.get(body.stagedBundleId) : null
        const snapshotForPlan = staged
          ? {
              ...det.snapshot,
              offlineCatalogAvailable: true,
              offlineCatalogDigest: staged.digest,
              catalogItems: [
                ...staged.catalogItems,
                ...(det.snapshot.catalogItems ?? []).filter(c => !staged.packageIds.includes(c.id)),
              ],
            }
          : det.snapshot

        let verifiedRemoteTarget
        if (body.journey === 'remote-attach' && body.remoteTarget) {
          verifiedRemoteTarget = await verifyRemoteEndpoint(body.remoteTarget, {
            fetchImpl: hooks.fetchImpl,
            timeoutMs: hooks.remoteTimeoutMs,
          })
        }

        const selectionBase = resolveProfileAndCombination({
          profile: body.profile,
          combination: body.combination,
          engines: body.engines,
        })
        if (selectionBase.includeWorkbench && det.workbenchError) throw det.workbenchError
        if (selectionBase.includeWorkbench && !workbenchDir && !det.snapshot.installedComponentIds.includes('union.workbench')) {
          throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'workbenchDir', '请用 --workbench-dir 提供已解压的工作台分包')
        }
        const selection = {
          ...selectionBase,
          selectedFrontendIds: Array.isArray(body.frontends) ? body.frontends : [],
          ...(body.journey === 'attach-existing' && snapshotForPlan.existingInstanceId
            ? { attachExistingInstanceId: snapshotForPlan.existingInstanceId }
            : {}),
          ...(verifiedRemoteTarget
            ? {
                remoteTarget: {
                  remoteId: verifiedRemoteTarget.remoteId,
                  endpointUrl: verifiedRemoteTarget.endpointUrl,
                  reachable: verifiedRemoteTarget.reachable,
                  tlsVerified: verifiedRemoteTarget.tlsVerified,
                  apiVersion: verifiedRemoteTarget.apiVersion,
                },
              }
            : {}),
        }

        const plan = buildOnboardingPlan(
          {
            planId: body.planId || `plan-${randomUUID().slice(0, 8)}`,
            surface: 'gui-first-launch',
            journey: body.journey || 'fresh-install',
            detection: snapshotForPlan,
            selection,
            installPath: targetDir,
          },
          now(),
        )

        rememberPendingPlan(plan.planId, {
          plan,
          resumed: false,
          detection: det,
          stagedBundleId: body.stagedBundleId ?? null,
          remoteTarget: verifiedRemoteTarget,
        })

        return sendJson(res, 200, {
          ok: true,
          plan,
          detection: buildDetectionResponse({ ...det, snapshot: snapshotForPlan }),
        })
      }

      if (pathname === '/api/apply') {
        const planId = typeof body.planId === 'string' ? body.planId : ''
        const pending = pendingPlans.get(planId)
        if (!pending) {
          throw new OnboardingContractError('PLAN_CONFLICT', 'planId', '未找到待确认计划或该计划已消费')
        }
        const { plan, resumed, resumeCtx, detection: det, remoteTarget } = pending

        const confirmation = {
          planId: body.planId,
          planDigest: body.planDigest,
          instanceId: plan.instanceId,
          surface: 'gui-first-launch',
          confirmed: body.confirmed === true,
          acceptedInstallPath: body.acceptedInstallPath,
          acceptedPermissions: Array.isArray(body.acceptedPermissions) ? body.acceptedPermissions : [],
          acknowledgedExistingState: body.acknowledgedExistingState === true,
          confirmedAt: now(),
        }

        validateOnboardingPlanConfirmation(plan, confirmation, now(), { usedPlanIds })

        let session = createOnboardingSession({
          sessionId: resumed && det.checkpoint ? det.checkpoint.sessionId : `gui-${randomUUID().slice(0, 8)}`,
          surface: 'gui-first-launch',
          journey: plan.journey,
          nowMs: now(),
        })
        session = transitionOnboardingState(session, 'start', {}, now())
        if (resumed && det.checkpoint) {
          session = transitionOnboardingState(session, 'detected-interrupted', {}, now())
          session = transitionOnboardingState(session, 'choose-resume', {}, now())
          session = {
            ...session,
            completedSteps: det.checkpoint.completedSteps,
            activeStep: det.checkpoint.activeStep,
            writesPerformed: det.checkpoint.writesPerformed,
            plan,
          }
        } else {
          session = transitionOnboardingState(
            session,
            det.snapshot.existingGatewayRunning || det.snapshot.installedComponentIds.length > 0
              ? 'detected-existing'
              : 'detected-clean',
            {},
            now(),
          )
          session = transitionOnboardingState(session, 'select-purpose', {}, now())
          session = transitionOnboardingState(session, 'select-components', {}, now())
          session = transitionOnboardingState(session, 'confirm-path', { plan }, now())
          session = transitionOnboardingState(session, 'request-confirm', {}, now())
        }

        markPlanUsed(plan.planId)

        if (plan.combination === 'skip-for-now') {
          session = transitionOnboardingState(session, 'confirm-apply', { plan, confirmation }, now())
          session = transitionOnboardingState(session, 'apply-succeeded', {}, now())
          const verified = await verifyFirstResult({ session, plan, context: {}, hooks, skipSample: true, now })
          activeSession = verified.session
          return sendJson(res, 200, {
            ok: true,
            completed: true,
            writesPerformed: false,
            plan,
            executedSteps: [],
            skippedSteps: [],
            ...verified,
          })
        }

        const stagedId = body.stagedBundleId || pending.stagedBundleId
        const staged = stagedId ? stagedBundles.get(stagedId) : null
        let tempStageDir = null
        let effectiveBundlePath = resumed
          ? resumeCtx?.bundlePath ?? det.bundlePath
          : body.bundlePath || det.bundlePath

        try {
          if (staged && !effectiveBundlePath) {
            tempStageDir = mkdtempSync(join(tmpdir(), 'union-gui-onb-stage-'))
            effectiveBundlePath = join(tempStageDir, staged.filename || 'offline-bundle.json')
            writeFileSync(effectiveBundlePath, staged.rawBytes, { mode: 0o600 })
          }

          const applyContext = resumed
            ? {
                ...resumeCtx,
                config: det.config,
                bundlePath: effectiveBundlePath,
                uiSourceDir: resumeCtx?.uiSourceDir ?? effectiveUiDirOpt,
                workbenchDir: resumeCtx?.workbenchDir ?? workbenchDir,
                networkAvailable: det.snapshot.networkAvailable,
                daemonEntrypoint,
                resumePayload: true,
              }
            : {
                config: det.config,
                configFile: configFile,
                bundlePath: effectiveBundlePath,
                uiSourceDir: effectiveUiDirOpt,
                workbenchDir,
                remoteTarget,
                networkAvailable: det.snapshot.networkAvailable,
                daemonEntrypoint,
                resumePayload: true,
              }

          const applyResult = await applyOnboardingPlan({
            session,
            plan,
            confirmation,
            context: applyContext,
            hooks,
            now,
          })
          const verified = await verifyFirstResult({
            session: applyResult.session,
            plan,
            applyResult,
            context: applyContext,
            hooks,
            skipSample,
            now,
          })
          activeSession = verified.session
          activeStateDir = plan.installPath

          return sendJson(res, 200, {
            ok: true,
            completed: true,
            writesPerformed: verified.session.writesPerformed,
            plan,
            executedSteps: applyResult.executedSteps,
            skippedSteps: applyResult.skippedSteps,
            health: verified.health,
            serviceOnline: verified.serviceOnline,
            enginesReady: verified.enginesReady,
            optionalCapabilitiesMissing: verified.optionalCapabilitiesMissing,
            sampleOperation: verified.sampleOperation,
            evidence: verified.evidence,
          })
        } finally {
          if (tempStageDir) {
            rmSync(tempStageDir, { recursive: true, force: true })
          }
        }
      }

      if (pathname === '/api/cancel') {
        if (!activeSession.writesPerformed && !activeSession.downloadsPerformed && activeSession.state !== 'completed' && activeSession.state !== 'cancelled') {
          activeSession = transitionOnboardingState(activeSession, 'cancel', {}, now())
        }
        pendingPlans.clear()
        stagedBundles.clear()
        return sendJson(res, 200, {
          ok: true,
          cancelled: true,
          writesPerformed: activeSession.writesPerformed,
          downloadsPerformed: activeSession.downloadsPerformed,
        })
      }

      if (pathname === '/api/handoff/management-ui') {
        const state = await cleanupStaleState(activeStateDir)
        if (!state.running) {
          throw new OnboardingContractError('INSTANCE_NOT_FOUND', 'handoff.management-ui', '本机管理服务未运行')
        }
        const health = await checkHealth(activeStateDir)
        if (!health.uiAttached) {
          throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'handoff.management-ui', '当前实例未启用可选管理 UI')
        }
        const { url } = await requestConsole(activeStateDir, 'link.issue', [])
        return sendJson(res, 200, {
          ok: true,
          url,
          instanceId: health.instanceId,
          mode: health.mode,
          uiAttached: health.uiAttached,
        })
      }

      if (pathname === '/api/handoff/workbench') {
        const wb = inspectWorkbenchInstallation(activeStateDir)
        if (!wb.verified) {
          throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'handoff.workbench', '未安装有效的 Union 独立工作台')
        }
        if (activeWorkbenchServer?.workbenchDir !== realpathSync(wb.slotDir)) {
          await activeWorkbenchServer?.close()
          activeWorkbenchServer = await startWorkbenchStaticServer({ workbenchDir: wb.slotDir, assetsByPath: wb.assetsByPath, host })
        }
        return sendJson(res, 200, {
          ok: true,
          url: activeWorkbenchServer.url,
          workbenchDir: activeWorkbenchServer.workbenchDir,
        })
      }

      if (pathname === '/api/close') {
        sendJson(res, 200, { ok: true, closing: true })
        setImmediate(() => {
          void new Promise(resolveClose => server.close(() => resolveClose()))
        })
        return
      }

      return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: 'Unknown endpoint' })
    } catch (err) {
      const payload = mapErrorPayload(err)
      const status =
        payload.code === 'PLAN_CONFLICT'
          ? 409
          : payload.code === 'PERMISSION_DENIED'
            ? 403
            : 400
      return sendJson(res, status, payload)
    }
  })

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(port, host, resolveListen)
  })
  const addr = server.address()
  origin = `http://${host}:${addr.port}`
  const launchUrl = `${origin}/#${launchNonce}`

  return {
    origin,
    launchUrl,
    nonce: launchNonce,
    bundleDigest: bundle.bundleDigest,
    stateDir: activeStateDir,
    async getStatusSnapshot() {
      const st = await cleanupStaleState(activeStateDir)
      return st.running ? await getDaemonStatus(activeStateDir) : null
    },
    async close({ stopWorkbench = true } = {}) {
      stagedBundles.clear()
      pendingPlans.clear()
      sessions.clear()
      if (stopWorkbench && activeWorkbenchServer) {
        await activeWorkbenchServer.close()
        activeWorkbenchServer = null
      }
      await new Promise(resolveClose => server.close(() => resolveClose()))
    },
  }
}

/**
 * High-level GUI first-launch onboarding launcher bundled in UniGateway.
 * Automatically detects headless/browser-unavailable environments and falls back to CLI (`GUI_DISPLAY_UNAVAILABLE`)
 * with zero writes before explicit confirmation.
 */
export async function launchGuiOnboarding({
  stateDir = defaultStateDir(),
  config = {},
  configFile,
  bundlePath,
  uiSourceDir,
  workbenchDir,
  onboardingUiDir = DEFAULT_DIST_ONBOARDING_DIR,
  port = 0,
  probeOverrides = {},
  hooks = {},
  daemonEntrypoint,
  skipSample = false,
  openBrowser = true,
  openUrl = openSystemBrowser,
  env = process.env,
  stderr = process.stderr,
  autoFallbackCli = false,
  cliFallbackRunner,
  cliArgs = [],
  cliIo = {},
} = {}) {
  const availability = detectGuiAvailability({ env, probeOverrides })
  const session0 = createOnboardingSession({
    sessionId: `gui-launch-${randomUUID().slice(0, 8)}`,
    surface: 'gui-first-launch',
    journey: 'fresh-install',
  })

  const runCliFallback = async reason => {
    const surfaceOverride = cliArgs.includes('--non-interactive') ? 'unattended-script' : 'cli-wizard'
    const fallbackSession = transitionOnboardingState(session0, 'fallback-cli', { surfaceOverride })
    const spec = ONBOARDING_ERROR_CATALOG.GUI_DISPLAY_UNAVAILABLE
    stderr?.write?.(`[${spec.code}] ${spec.message} 回退命令: ${spec.cliFallback}\n`)

    let cliResult = null
    if (autoFallbackCli) {
      if (typeof cliFallbackRunner === 'function') {
        cliResult = await cliFallbackRunner({ stateDir, config, configFile, bundlePath, cliArgs, cliIo })
      } else {
        const { runOnboardingWizard } = await import('./onboardingWizard.mjs')
        const effectiveArgs = cliArgs.length ? cliArgs : ['--state-dir', stateDir]
        cliResult = await runOnboardingWizard(effectiveArgs, {
          ...cliIo,
          overrides: {
            stateDir,
            config,
            configFile,
            bundlePath,
            uiSourceDir,
            workbenchDir,
            probeOverrides,
            hooks,
            daemonEntrypoint,
            skipSample,
            ...(cliIo.overrides ?? {}),
          },
        })
      }
    }

    return {
      launched: false,
      fallbackToCli: true,
      code: 'GUI_DISPLAY_UNAVAILABLE',
      reason,
      cliFallback: spec.cliFallback,
      recoverySteps: [...spec.recoverySteps],
      session: fallbackSession,
      writesPerformed: false,
      ...(cliResult ? { cliResult } : {}),
    }
  }

  if (!availability.available) {
    return runCliFallback(availability.displayMode === 'headless' ? 'HEADLESS_DISPLAY' : 'BROWSER_UNAVAILABLE')
  }

  const server = await startGuiOnboardingServer({
    stateDir,
    config,
    configFile,
    bundlePath,
    uiSourceDir,
    workbenchDir,
    onboardingUiDir,
    port,
    probeOverrides,
    hooks,
    daemonEntrypoint,
    skipSample,
    env,
  })

  let browserOpened = false
  let browserError
  if (openBrowser) {
    const res = await openUrl(server.launchUrl, { env })
    browserOpened = Boolean(res?.opened)
    if (!browserOpened) {
      browserError = res?.error || 'Failed to launch browser'
      await server.close()
      return runCliFallback(browserError)
    }
  }

  return {
    launched: true,
    fallbackToCli: false,
    origin: server.origin,
    launchUrl: server.launchUrl,
    bundleDigest: server.bundleDigest,
    browserOpened,
    ...(browserError ? { browserError } : {}),
    server,
  }
}

export { ONBOARDING_SCHEMA_VERSION, OnboardingContractError }
