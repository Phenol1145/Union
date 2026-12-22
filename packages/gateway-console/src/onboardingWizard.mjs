import { createHash, createPublicKey, randomUUID, verify as verifySignature } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  ONBOARDING_APPLY_STEPS,
  ONBOARDING_COMBINATIONS,
  ONBOARDING_COMPONENTS,
  ONBOARDING_COMPONENT_IDS,
  ONBOARDING_ERROR_CATALOG,
  ONBOARDING_JOURNEYS,
  ONBOARDING_OPTIONAL_DEPENDENCIES,
  ONBOARDING_PROFILES,
  ONBOARDING_PROFILE_SPECS,
  ONBOARDING_SCREENS,
  ONBOARDING_SCHEMA_VERSION,
  OnboardingContractError,
  buildOnboardingPlan,
  createOnboardingCheckpoint,
  createOnboardingSession,
  resolveOnboardingResume,
  transitionOnboardingState,
  validateInstallPath,
  validateManagementStatusPayload,
  validateManifest,
  validateOnboardingCheckpoint,
  validateOnboardingPlanConfirmation,
} from '@uni/platform-contracts'
import { createPackageManager } from '@uni/gateway-packages'
import { inspectUiInstallation, installUi, planUiInstall, verifyUiBundle } from '@uni/gateway-packages/ui'
import {
  checkHealth,
  cleanupStaleState,
  ensurePrivateDir,
  getDaemonStatus,
  readPrivateDiscovery,
  readPrivateJson,
  startDaemon,
  statePaths,
  writePrivateJsonAtomic,
} from './daemon.mjs'
import { requestConsole } from './server.mjs'
import { DEFAULT_DIST_UI_DIR } from './uiLoader.mjs'

export const CHECKPOINT_FILENAME = 'onboarding-checkpoint.json'
export const RESUME_CONTEXT_FILENAME = 'onboarding-resume-context.json'
export const ONBOARDING_STATE_FILENAME = 'onboarding-state.json'

const COMBINATION_TO_FLAGS = Object.freeze({
  'cli-only': { includeManagementUi: false, includeWorkbench: false },
  'cli-plus-ui': { includeManagementUi: true, includeWorkbench: false },
  'cli-plus-workbench': { includeManagementUi: false, includeWorkbench: true },
  'cli-plus-ui-workbench': { includeManagementUi: true, includeWorkbench: true },
  'skip-for-now': { includeManagementUi: false, includeWorkbench: false },
})

const STEP_LABELS = Object.freeze({
  'verify-source': '[1/5] 校验安装源与签名摘要 (verify-source)',
  'prepare-dirs': '[2/5] 准备受管状态目录与权限 (prepare-dirs)',
  'install-packages': '[3/5] 安装与验证组件包 (install-packages)',
  'configure-services': '[4/5] 配置并启动本地/远端服务 (configure-services)',
  'probe-health': '[5/5] 探测服务 /health 与能力状态 (probe-health)',
})

function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex')
}

export function sanitizeText(text) {
  if (typeof text !== 'string') return ''
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/(#[A-Za-z0-9_-]{20,})/g, '#[REDACTED]')
    .replace(/("(?:secret|token|authorization|password|remoteToken)"\s*:\s*)"[^"]*"/gi, '$1"[REDACTED]"')
}

export function resolveHomePath(rawPath) {
  if (typeof rawPath !== 'string') return rawPath
  if (rawPath === '~') return homedir()
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return join(homedir(), rawPath.slice(2))
  }
  return rawPath
}

export function defaultStateDir() {
  return process.env.UNI_CONSOLE_STATE_DIR
    ? resolve(resolveHomePath(process.env.UNI_CONSOLE_STATE_DIR))
    : join(homedir(), '.union', 'console')
}

export function onboardingPaths(stateDir) {
  const root = resolve(resolveHomePath(stateDir))
  return {
    root,
    checkpointFile: join(root, CHECKPOINT_FILENAME),
    resumeContextFile: join(root, RESUME_CONTEXT_FILENAME),
    stateFile: join(root, ONBOARDING_STATE_FILENAME),
    workbenchStateFile: join(root, 'workbench', 'state.json'),
    runtimeConfigFile: join(root, 'onboarding-config.json'),
  }
}

function assertPrivateRegularFile(filePath) {
  const stat = lstatSync(filePath, { throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
    throw new OnboardingContractError('PERMISSION_DENIED', filePath, '状态文件必须是当前用户的普通非链接文件')
  }
  if (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0)) {
    throw new OnboardingContractError('PERMISSION_DENIED', filePath, '状态文件权限必须为 0600（仅当前用户可读）')
  }
  return stat
}

function readPrivateOnboardingJson(filePath) {
  const stat = assertPrivateRegularFile(filePath)
  if (!stat) return null
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    throw new OnboardingContractError('RESUME_CONFLICT', filePath, '引导状态或检查点文件已损坏')
  }
}

function writePrivateOnboardingJson(filePath, payload) {
  writePrivateJsonAtomic(filePath, payload)
  if (process.platform !== 'win32') {
    chmodSync(filePath, 0o600)
  }
}

function removeIfPresent(filePath) {
  try {
    if (lstatSync(filePath, { throwIfNoEntry: false })) {
      unlinkSync(filePath)
    }
  } catch {
    /* ignore */
  }
}

function inspectPathFilesystem(rawPath) {
  const expanded = resolveHomePath(rawPath)
  const resolved = resolve(expanded)
  let isSymlink = false
  let writable = true
  let ownerMatchesCurrentUser = true

  // Check any existing segments along the path for symlinks or ownership issues
  let probe = resolved
  while (true) {
    const stat = lstatSync(probe, { throwIfNoEntry: false })
    if (stat) {
      if (stat.isSymbolicLink()) {
        isSymlink = true
        break
      }
      if (process.platform !== 'win32' && stat.uid !== process.getuid()) {
        ownerMatchesCurrentUser = false
      }
      break
    }
    const parent = dirname(probe)
    if (parent === probe) break
    probe = parent
  }

  const targetStat = lstatSync(resolved, { throwIfNoEntry: false })
  if (targetStat) {
    if (targetStat.isSymbolicLink()) isSymlink = true
    if (!targetStat.isDirectory() && !targetStat.isSymbolicLink()) writable = false
    if (process.platform !== 'win32' && targetStat.uid !== process.getuid()) {
      ownerMatchesCurrentUser = false
    }
  }

  return { resolved, isSymlink, writable, ownerMatchesCurrentUser }
}

export function validateSafeTargetPath(rawPath, field = 'installPath') {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new OnboardingContractError('UNSAFE_INSTALL_PATH', field, '安装路径不能为空')
  }
  if (/[\x00-\x1f\x7f]/.test(rawPath)) {
    throw new OnboardingContractError('UNSAFE_INSTALL_PATH', field, '路径包含 NUL 或控制字符')
  }
  // Check rawPath before resolving so relative paths and '..' are strictly rejected by contract
  const fsMeta = isAbsolute(resolveHomePath(rawPath))
    ? inspectPathFilesystem(rawPath)
    : { resolved: rawPath, isSymlink: false, writable: true, ownerMatchesCurrentUser: true }
  const validated = validateInstallPath(rawPath, field, {
    platformOs: process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux',
    isSymlink: fsMeta.isSymlink,
    writable: fsMeta.writable,
    ownerMatchesCurrentUser: fsMeta.ownerMatchesCurrentUser,
  })
  return { ...validated, resolvedPath: resolve(resolveHomePath(validated.path)) }
}

function getAvailableDiskBytes(targetDir) {
  let probe = resolve(resolveHomePath(targetDir))
  while (!existsSync(probe)) {
    const parent = dirname(probe)
    if (parent === probe) break
    probe = parent
  }
  try {
    const stats = statfsSync(probe)
    return Number(stats.bavail) * Number(stats.bsize)
  } catch {
    return 0
  }
}

export function detectPlatformId() {
  if (process.platform === 'darwin') {
    return process.arch === 'x64' ? 'macos-x64' : 'macos-arm64'
  }
  if (process.platform === 'win32') return 'windows-x64'
  return 'linux-x64'
}

function detectDisplayMode(env = process.env) {
  if (process.platform === 'darwin' || process.platform === 'win32') {
    return env.SSH_CONNECTION && !env.DISPLAY ? 'headless' : 'desktop'
  }
  return env.DISPLAY || env.WAYLAND_DISPLAY ? 'desktop' : 'headless'
}

function hasBinaryOnPath(binName, env = process.env) {
  const pathVal = env.PATH ?? ''
  const sep = process.platform === 'win32' ? ';' : ':'
  for (const dir of pathVal.split(sep).filter(Boolean)) {
    const candidate = join(dir, binName)
    if (existsSync(candidate)) return true
  }
  return false
}

export function mapErrorToOnboardingError(error, defaultCode = 'INSTALL_INTERRUPTED', path = 'onboarding') {
  if (error instanceof OnboardingContractError) return error
  const rawCode = error?.code
  if (rawCode === 'ENOENT' && path.includes('bundle')) {
    return new OnboardingContractError('UNVERIFIED_ARTIFACT', path, '离线包或目标文件不存在')
  }
  if (rawCode === 'ENOSPC' || rawCode === 'DISK_SPACE_INSUFFICIENT') {
    return new OnboardingContractError('DISK_SPACE_INSUFFICIENT', path)
  }
  if (rawCode === 'EACCES' || rawCode === 'EPERM' || rawCode === 'UNSAFE_STATE') {
    return new OnboardingContractError('PERMISSION_DENIED', path, sanitizeText(error?.message))
  }
  if (rawCode === 'UNSAFE_PATH' || rawCode === 'UNSAFE_INSTALL_PATH') {
    return new OnboardingContractError('UNSAFE_INSTALL_PATH', path, sanitizeText(error?.message))
  }
  if (
    rawCode === 'DIGEST_MISMATCH' ||
    rawCode === 'BAD_SIGNATURE' ||
    rawCode === 'UNKNOWN_PUBLISHER' ||
    rawCode === 'INVALID_RELEASE' ||
    rawCode === 'UNTRUSTED_UI_PACKAGE' ||
    rawCode === 'INVALID_UI_MANIFEST' ||
    rawCode === 'UNEXPECTED_CONTENT' ||
    rawCode === 'UNVERIFIED_ARTIFACT'
  ) {
    return new OnboardingContractError(
      'UNVERIFIED_ARTIFACT',
      path,
      `校验失败 [${rawCode}]: ${sanitizeText(error?.message || rawCode)}`,
    )
  }
  if (rawCode === 'SOURCE_FAILED' || rawCode === 'ENOTFOUND' || rawCode === 'NETWORK_UNAVAILABLE') {
    return new OnboardingContractError('NETWORK_UNAVAILABLE', path, sanitizeText(error?.message))
  }
  if (rawCode === 'ECONNREFUSED' || rawCode === 'ETIMEDOUT' || rawCode === 'UNREACHABLE' || rawCode === 'REMOTE_UNREACHABLE') {
    return new OnboardingContractError(
      path.includes('remote') ? 'REMOTE_UNREACHABLE' : defaultCode,
      path,
      sanitizeText(error?.message),
    )
  }
  if (rawCode === 'CONFIRMATION_REQUIRED' || rawCode === 'MISSING_CONFIRMATION') {
    return new OnboardingContractError('MISSING_CONFIRMATION', path, sanitizeText(error?.message))
  }
  if (rawCode === 'PLAN_EXPIRED') {
    return new OnboardingContractError('PLAN_EXPIRED', path)
  }
  if (rawCode === 'PLAN_CONFLICT' || rawCode === 'STALE_PLAN' || rawCode === 'INSTANCE_MISMATCH') {
    return new OnboardingContractError('PLAN_CONFLICT', path, sanitizeText(error?.message))
  }
  if (rawCode === 'RESUME_CONFLICT') {
    return new OnboardingContractError('RESUME_CONFLICT', path, sanitizeText(error?.message))
  }
  if (rawCode === 'UI_ASSETS_MISSING') {
    return new OnboardingContractError('UNVERIFIED_ARTIFACT', path, '缺少可选管理界面组件包 (dist-ui)')
  }
  return new OnboardingContractError(defaultCode, path, sanitizeText(error?.message || String(error)))
}

function normalizeCombination(rawCombination, { includeManagementUi, includeWorkbench } = {}) {
  if (rawCombination && ONBOARDING_COMBINATIONS.includes(rawCombination)) {
    return rawCombination
  }
  if (includeManagementUi && includeWorkbench) return 'cli-plus-ui-workbench'
  if (includeManagementUi) return 'cli-plus-ui'
  if (includeWorkbench) return 'cli-plus-workbench'
  return 'cli-only'
}

export function resolveProfileAndCombination({
  profile,
  combination,
  engines,
  withUi,
  withWorkbench,
  skipAll,
} = {}) {
  if (skipAll || profile === 'skip-for-now' || combination === 'skip-for-now') {
    return {
      profile: 'custom',
      combination: 'skip-for-now',
      selectedEngineIds: [],
      includeManagementUi: false,
      includeWorkbench: false,
      selectedFrontendIds: [],
      skippedComponentIds: ONBOARDING_COMPONENT_IDS.filter(id => id !== 'unigateway'),
    }
  }

  let resolvedCombination = combination
  let resolvedProfile = profile

  // Support --profile cli-only | cli-plus-ui | cli-plus-workbench | cli-plus-ui-workbench
  if (profile && ONBOARDING_COMBINATIONS.includes(profile)) {
    resolvedCombination = profile
    resolvedProfile = engines ? 'custom' : 'research'
  }

  resolvedProfile = resolvedProfile ?? 'research'
  if (!ONBOARDING_PROFILES.includes(resolvedProfile)) {
    throw new OnboardingContractError('INVALID_ONBOARDING_INPUT', 'profile', `不支持的配置方案: ${resolvedProfile}`)
  }

  const uiSelected =
    Boolean(withUi) ||
    resolvedCombination === 'cli-plus-ui' ||
    resolvedCombination === 'cli-plus-ui-workbench'
  const wbSelected =
    Boolean(withWorkbench) ||
    resolvedCombination === 'cli-plus-workbench' ||
    resolvedCombination === 'cli-plus-ui-workbench'

  resolvedCombination = normalizeCombination(resolvedCombination, {
    includeManagementUi: uiSelected,
    includeWorkbench: wbSelected,
  })
  const flags = COMBINATION_TO_FLAGS[resolvedCombination]

  let selectedEngineIds
  if (Array.isArray(engines)) {
    selectedEngineIds = [...new Set(engines.filter(Boolean))]
  } else if (typeof engines === 'string') {
    selectedEngineIds = engines === 'none'
      ? []
      : [...new Set(engines.split(',').map(s => s.trim()).filter(Boolean))]
  } else {
    selectedEngineIds = [...ONBOARDING_PROFILE_SPECS[resolvedProfile].defaultEngines]
  }

  const selectedSet = new Set(['unigateway', ...selectedEngineIds])
  if (flags.includeManagementUi) selectedSet.add('unigateway.management-ui')
  if (flags.includeWorkbench) selectedSet.add('union.workbench')

  const skippedComponentIds = ONBOARDING_COMPONENT_IDS.filter(id => !selectedSet.has(id))

  return {
    profile: resolvedProfile,
    combination: resolvedCombination,
    selectedEngineIds,
    includeManagementUi: flags.includeManagementUi,
    includeWorkbench: flags.includeWorkbench,
    selectedFrontendIds: [],
    skippedComponentIds,
  }
}

function verifySignedBundleBytes(rawBytes, keys = {}, targetPackageIds = []) {
  let parsed
  try {
    parsed = JSON.parse(rawBytes.toString('utf8'))
  } catch {
    throw Object.assign(new Error('INVALID_RELEASE'), { code: 'INVALID_RELEASE' })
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
    throw Object.assign(new Error('INVALID_RELEASE'), { code: 'INVALID_RELEASE' })
  }
  const keyInput = keys?.[envelope.publisher]
  if (!keyInput) {
    throw Object.assign(new Error('UNKNOWN_PUBLISHER'), { code: 'UNKNOWN_PUBLISHER' })
  }
  const pubKey =
    typeof keyInput === 'string' && keyInput.startsWith('-----BEGIN PUBLIC KEY-----')
      ? createPublicKey(keyInput)
      : keyInput
  if (pubKey?.type !== 'public' || pubKey.asymmetricKeyType !== 'ed25519') {
    throw Object.assign(new Error('INVALID_KEY'), { code: 'INVALID_KEY' })
  }
  const sigBytes = Buffer.from(envelope.signature, 'base64')
  if (sigBytes.toString('base64') !== envelope.signature || !verifySignature(null, Buffer.from(envelope.payload), pubKey, sigBytes)) {
    throw Object.assign(new Error('BAD_SIGNATURE'), { code: 'BAD_SIGNATURE' })
  }
  let catalogPayload
  try {
    catalogPayload = JSON.parse(envelope.payload)
  } catch {
    throw Object.assign(new Error('INVALID_RELEASE'), { code: 'INVALID_RELEASE' })
  }
  if (catalogPayload?.version !== 1 || !Array.isArray(catalogPayload.packages)) {
    throw Object.assign(new Error('INVALID_RELEASE'), { code: 'INVALID_RELEASE' })
  }
  const targetSet = new Set(targetPackageIds)
  const blobs = new Map()
  const packages = []
  for (const pkg of catalogPayload.packages) {
    const manifest = validateManifest(pkg?.manifest)
    const files = Array.isArray(pkg?.files) ? pkg.files : []
    packages.push({ manifest, files })
    if (targetSet.size === 0 || targetSet.has(manifest.id)) {
      for (const file of files) {
        const encoded = parsed.files[file.sha256]
        if (typeof encoded !== 'string') {
          throw Object.assign(new Error('INVALID_RELEASE'), { code: 'INVALID_RELEASE' })
        }
        const bytes = Buffer.from(encoded, 'base64')
        if (bytes.toString('base64') !== encoded || bytes.length !== file.size || sha256Hex(bytes) !== file.sha256) {
          throw Object.assign(new Error('DIGEST_MISMATCH'), { code: 'DIGEST_MISMATCH' })
        }
        blobs.set(file.sha256, bytes)
      }
    }
  }
  return { publisher: envelope.publisher, packages, blobs }
}

async function readBundleCatalogItems(bundlePath, config = {}, uiSourceDir) {
  const items = []
  let offlineCatalogDigest
  if (bundlePath) {
    if (!existsSync(bundlePath)) {
      throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'bundlePath', '离线安装 bundle 不存在')
    }
    const rawBytes = readFileSync(bundlePath)
    offlineCatalogDigest = sha256Hex(rawBytes)
    let parsed
    try {
      parsed = JSON.parse(rawBytes.toString('utf8'))
    } catch {
      throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'bundlePath', '离线 bundle 不是合法 JSON')
    }
    if (!parsed?.catalog?.payload || !parsed?.catalog?.signature || !parsed?.catalog?.publisher) {
      throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'bundlePath', '离线清单结构不完整')
    }
    const keys = config?.keys ?? {}
    let catalogPayload
    if (Object.keys(keys).length > 0) {
      try {
        const verified = verifySignedBundleBytes(rawBytes, keys)
        catalogPayload = { packages: verified.packages }
      } catch (err) {
        throw mapErrorToOnboardingError(err, 'UNVERIFIED_ARTIFACT', 'bundlePath')
      }
    } else {
      try {
        catalogPayload = JSON.parse(parsed.catalog.payload)
      } catch {
        throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'bundlePath', '离线清单载荷损坏')
      }
    }

    const packages = Array.isArray(catalogPayload?.packages) ? catalogPayload.packages : []
    for (const pkg of packages) {
      const manifest = pkg?.manifest
      if (!manifest?.id) continue
      const totalBytes = Array.isArray(pkg.files)
        ? pkg.files.reduce((sum, f) => sum + (Number.isSafeInteger(f.size) ? f.size : 0), 0)
        : 0
      const pkgDigest = sha256Hex(JSON.stringify(pkg.files ?? []))
      items.push({
        id: manifest.id,
        version: manifest.version ?? '2.1.0',
        publisher: parsed.catalog.publisher,
        sha256: pkgDigest,
        signatureVerified: true,
        sourceType: 'bundled-offline',
        downloadBytes: 0,
        diskRequiredBytes: Math.max(totalBytes, 1024),
        compatiblePlatforms: ['*'],
      })
    }
  }

  if (uiSourceDir && existsSync(uiSourceDir)) {
    try {
      const uiBundle = verifyUiBundle(uiSourceDir)
      items.push({
        id: 'unigateway.management-ui',
        version: uiBundle.manifest.version,
        publisher: 'union',
        sha256: uiBundle.bundleDigest,
        signatureVerified: true,
        sourceType: 'bundled-offline',
        downloadBytes: 0,
        diskRequiredBytes: Math.max(uiBundle.totalBytes, 1024),
        compatiblePlatforms: ['*'],
      })
    } catch {
      /* handled explicitly when UI is requested */
    }
  }

  return { items, offlineCatalogDigest }
}

/**
 * Inspects local environment, running UniGateway daemon, existing components,
 * disk space, optional dependencies, and any interrupted checkpoint.
 * Read-only: creates zero files or directories and never reads personal vaults or keychains.
 */
export async function detectOnboardingEnvironment({
  stateDir = defaultStateDir(),
  config = {},
  configFile,
  bundlePath,
  uiSourceDir,
  workbenchDir,
  remoteTarget,
  probeOverrides = {},
  env = process.env,
} = {}) {
  const validatedPath = validateSafeTargetPath(stateDir, 'stateDir')
  const paths = onboardingPaths(validatedPath.resolvedPath)

  const resolvedConfig = { ...(config ?? {}) }
  if (configFile) {
    if (!existsSync(configFile)) {
      throw new OnboardingContractError('INVALID_ONBOARDING_INPUT', 'configFile', '配置文件不存在')
    }
    try {
      const parsed = JSON.parse(readFileSync(configFile, 'utf8'))
      Object.assign(resolvedConfig, parsed)
      if (resolvedConfig.offline && !isAbsolute(resolvedConfig.offline)) {
        resolvedConfig.offline = resolve(dirname(configFile), resolvedConfig.offline)
      }
    } catch {
      throw new OnboardingContractError('INVALID_ONBOARDING_INPUT', 'configFile', '配置文件 JSON 格式无效')
    }
  }

  const effectiveBundle = bundlePath ?? resolvedConfig.offline
  const effectiveUiDir = uiSourceDir ?? (existsSync(DEFAULT_DIST_UI_DIR) ? DEFAULT_DIST_UI_DIR : undefined)

  // Check checkpoint (read-only)
  let checkpoint = null
  let checkpointError = null
  if (lstatSync(paths.checkpointFile, { throwIfNoEntry: false })) {
    try {
      const rawCp = readPrivateOnboardingJson(paths.checkpointFile)
      checkpoint = validateOnboardingCheckpoint(rawCp)
    } catch (err) {
      checkpointError = mapErrorToOnboardingError(err, 'RESUME_CONFLICT', paths.checkpointFile)
    }
  }

  let previousState = null
  if (lstatSync(paths.stateFile, { throwIfNoEntry: false })) {
    try {
      previousState = readPrivateOnboardingJson(paths.stateFile)
    } catch {
      previousState = null
    }
  }

  // Check running daemon without creating directories
  let daemonState = { running: false }
  let liveStatus = null
  if (existsSync(paths.root)) {
    try {
      daemonState = await cleanupStaleState(paths.root)
      if (daemonState.running) {
        liveStatus = await getDaemonStatus(paths.root)
      }
    } catch {
      daemonState = { running: false }
    }
  }

  // Inspect installed packages without mutating DB if packages dir doesn't exist
  const installedComponentIds = new Set()
  const installedVersions = {}
  if (liveStatus?.installed) {
    installedComponentIds.add('unigateway')
    installedVersions.unigateway = '2.1.0'
    for (const pkg of liveStatus.installed) {
      installedComponentIds.add(pkg.id)
      if (pkg.version) installedVersions[pkg.id] = pkg.version
    }
  } else if (existsSync(join(paths.root, 'packages', 'installed.sqlite'))) {
    try {
      const mgr = createPackageManager({
        root: join(paths.root, 'packages'),
        keys: resolvedConfig.keys ?? {},
        source: resolvedConfig.source,
      })
      installedComponentIds.add('unigateway')
      installedVersions.unigateway = '2.1.0'
      for (const row of mgr.list()) {
        installedComponentIds.add(row.manifest.id)
        installedVersions[row.manifest.id] = row.manifest.version
      }
      mgr.close()
    } catch {
      /* ignore unreadable partial packages db during detection */
    }
  }

  if (existsSync(paths.root)) {
    const uiCheck = inspectUiInstallation(paths.root, { verify: false })
    if (uiCheck.installed) {
      installedComponentIds.add('unigateway.management-ui')
      if (uiCheck.version) installedVersions['unigateway.management-ui'] = uiCheck.version
    }
    if (existsSync(paths.workbenchStateFile)) {
      const wb = readPrivateOnboardingJson(paths.workbenchStateFile)
      if (wb?.installed) {
        installedComponentIds.add('union.workbench')
        if (wb.version) installedVersions['union.workbench'] = wb.version
      }
    }
  }

  // Count existing engine data directories as preserved workspaces (read-only)
  let existingWorkspaceCount = previousState?.existingWorkspaceCount ?? 0
  const dataDir = join(paths.root, 'data')
  if (existsSync(dataDir)) {
    try {
      existingWorkspaceCount = Math.max(
        existingWorkspaceCount,
        readdirSync(dataDir, { withFileTypes: true }).filter(d => d.isDirectory()).length,
      )
    } catch {
      /* ignore */
    }
  }

  const catalogInfo = effectiveBundle
    ? await readBundleCatalogItems(effectiveBundle, resolvedConfig, effectiveUiDir)
    : await readBundleCatalogItems(undefined, resolvedConfig, effectiveUiDir)

  const nodeMajor = probeOverrides.nodeMajor ?? Number(process.versions.node.split('.')[0])
  const availableDiskBytes = probeOverrides.availableDiskBytes ?? getAvailableDiskBytes(paths.root)
  const displayMode = probeOverrides.displayMode ?? detectDisplayMode(env)
  const browserAvailable = probeOverrides.browserAvailable ?? displayMode === 'desktop'
  const networkAvailable =
    probeOverrides.networkAvailable ??
    Boolean(resolvedConfig.source || remoteTarget?.endpointUrl)
  const proxyHealthy = probeOverrides.proxyHealthy ?? true
  const offlineCatalogAvailable =
    probeOverrides.offlineCatalogAvailable ?? Boolean(effectiveBundle)

  const snapshot = {
    platformId: probeOverrides.platformId ?? detectPlatformId(),
    displayMode,
    nodeMajor,
    runtimeVerified: probeOverrides.runtimeVerified ?? nodeMajor === 24,
    browserAvailable,
    availableDiskBytes,
    networkAvailable,
    proxyHealthy,
    offlineCatalogAvailable,
    ...(catalogInfo.offlineCatalogDigest ? { offlineCatalogDigest: catalogInfo.offlineCatalogDigest } : {}),
    existingGatewayRunning: Boolean(daemonState.running),
    ...(liveStatus?.instanceId ?? daemonState.instanceId
      ? { existingInstanceId: liveStatus?.instanceId ?? daemonState.instanceId }
      : {}),
    ...(existsSync(paths.root) ? { existingStateRoot: paths.root } : {}),
    installedComponentIds: [...installedComponentIds],
    ...(Object.keys(installedVersions).length > 0 ? { installedVersions } : {}),
    existingWorkspaceCount,
    interruptedCheckpointPresent: Boolean(checkpoint || checkpointError),
    optionalToolchainAvailable: {
      lean: probeOverrides.leanAvailable ?? hasBinaryOnPath('lean', env),
      'docker-activepieces': probeOverrides.dockerAvailable ?? hasBinaryOnPath('docker', env),
    },
    ...(catalogInfo.items.length > 0 ? { catalogItems: catalogInfo.items } : {}),
  }

  return {
    stateDir: paths.root,
    validatedPath,
    snapshot,
    checkpoint,
    checkpointError,
    previousState,
    onboardingCompleted: Boolean(previousState?.completed && !checkpoint && !checkpointError),
    config: resolvedConfig,
    bundlePath: effectiveBundle,
    uiSourceDir: effectiveUiDir,
    workbenchDir,
    liveStatus,
  }
}

export async function verifyRemoteEndpoint(remoteTarget, { fetchImpl = fetch } = {}) {
  if (!remoteTarget || typeof remoteTarget !== 'object') {
    throw new OnboardingContractError('INVALID_ONBOARDING_INPUT', 'remoteTarget', '缺少远端连接配置')
  }
  const { remoteId, endpointUrl } = remoteTarget
  if (!remoteId || !endpointUrl) {
    throw new OnboardingContractError('INVALID_ONBOARDING_INPUT', 'remoteTarget', '远端配置必须包含 remoteId 与 endpointUrl')
  }
  let parsedUrl
  try {
    parsedUrl = new URL(endpointUrl)
  } catch {
    throw new OnboardingContractError('INVALID_ONBOARDING_INPUT', 'remoteTarget.endpointUrl', '远端 URL 非法')
  }
  const isLoopback = ['127.0.0.1', 'localhost', '[::1]'].includes(parsedUrl.hostname)
  if (parsedUrl.protocol !== 'https:' && !(parsedUrl.protocol === 'http:' && isLoopback)) {
    throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'remoteTarget.endpointUrl', '非本机回环地址必须使用 HTTPS')
  }

  try {
    const res = await fetchImpl(new URL('/health', parsedUrl).toString(), {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    })
    if (!res.ok) {
      throw new OnboardingContractError('REMOTE_UNREACHABLE', 'remoteTarget.endpointUrl', `远端健康检查返回 HTTP ${res.status}`)
    }
    const data = await res.json()
    return {
      remoteId,
      endpointUrl: parsedUrl.toString().replace(/\/$/, ''),
      reachable: true,
      tlsVerified: parsedUrl.protocol === 'https:' ? (remoteTarget.tlsVerified !== false) : true,
      apiVersion: data?.apiVersion ?? 1,
      health: data,
    }
  } catch (error) {
    if (error instanceof OnboardingContractError) throw error
    throw new OnboardingContractError('REMOTE_UNREACHABLE', 'remoteTarget.endpointUrl', sanitizeText(error?.message))
  }
}

async function verifyBundleArtifacts(bundlePath, keys = {}, targetPackageIds = []) {
  if (!bundlePath) return { verified: false, skipped: true }
  if (!existsSync(bundlePath)) {
    throw new OnboardingContractError('UNVERIFIED_ARTIFACT', 'bundlePath', '离线安装 bundle 不存在')
  }
  const rawBytes = readFileSync(bundlePath)
  try {
    const verified = verifySignedBundleBytes(rawBytes, keys, targetPackageIds)
    return { verified: true, catalog: verified, blobs: verified.blobs }
  } catch (error) {
    throw mapErrorToOnboardingError(error, 'UNVERIFIED_ARTIFACT', 'bundlePath')
  }
}

function buildRuntimeConfigPayload({ config = {}, bundlePath, remoteTarget }) {
  const out = {}
  if (config.keys) out.keys = config.keys
  if (config.source) out.source = config.source
  if (config.profiles) out.profiles = config.profiles
  if (Array.isArray(config.engines) && config.engines.length > 0) {
    out.engines = config.engines
  } else {
    out.engines = [
      { id: 'unidataengine', approved: [], autoStart: true },
      { id: 'uniflowengine', approved: [], autoStart: true },
    ]
  }
  if (bundlePath) out.offline = resolve(bundlePath)
  if (Array.isArray(config.remote)) out.remote = config.remote
  if (remoteTarget?.configEntry) {
    out.remote = [...(out.remote ?? []), remoteTarget.configEntry]
  }
  return out
}

function pickConfirmation(plan, { surface, acceptedPermissions, acknowledgedExistingState, nonInteractiveFlag } = {}) {
  return {
    planId: plan.planId,
    planDigest: plan.planDigest,
    instanceId: plan.instanceId,
    surface: surface ?? plan.surface,
    confirmed: true,
    acceptedInstallPath: plan.installPath,
    acceptedPermissions: acceptedPermissions ?? [...plan.requiredPermissions],
    acknowledgedExistingState: acknowledgedExistingState ?? plan.requiresExistingStateAck,
    ...(nonInteractiveFlag !== undefined ? { nonInteractiveFlag } : {}),
    confirmedAt: Date.now(),
  }
}

/**
 * Executes the 5-step checkpointed apply pipeline for an already-confirmed OnboardingSession.
 * Writes `onboarding-checkpoint.json` (0600) after every step so mid-apply failures can resume
 * from the first incomplete step without re-running completed verified steps.
 */
export async function applyOnboardingPlan({
  session,
  plan,
  confirmation,
  context = {},
  hooks = {},
  now = () => Date.now(),
} = {}) {
  if (!session || !plan || !confirmation) {
    throw new OnboardingContractError('INVALID_ONBOARDING_INPUT', 'applyOnboardingPlan', '缺少会话、计划或确认对象')
  }

  let current = session
  if (current.state === 'plan-review' || current.state === 'confirming') {
    current = transitionOnboardingState(current, 'confirm-apply', { plan, confirmation }, now())
  } else if (current.state !== 'applying') {
    throw new OnboardingContractError('INVALID_TRANSITION', 'session.state', `状态 ${current.state} 不允许进入安装执行`)
  }

  const paths = onboardingPaths(plan.installPath)
  const executedSteps = []
  const skippedSteps = []

  const saveCheckpoint = (sess) => {
    // Only write checkpoint once prepare-dirs has created the private directory or if stateDir already exists
    if (existsSync(paths.root)) {
      const cp = createOnboardingCheckpoint(sess, now())
      writePrivateOnboardingJson(paths.checkpointFile, cp)
      if (context.resumePayload) {
        // Persist sanitized resume metadata without any secrets or tokens
        writePrivateOnboardingJson(paths.resumeContextFile, {
          schemaVersion: ONBOARDING_SCHEMA_VERSION,
          plan,
          bundlePath: context.bundlePath ? resolve(context.bundlePath) : undefined,
          configFile: context.configFile ? resolve(context.configFile) : undefined,
          uiSourceDir: context.uiSourceDir ? resolve(context.uiSourceDir) : undefined,
          workbenchDir: context.workbenchDir ? resolve(context.workbenchDir) : undefined,
          engineIds: context.engineIds ?? [],
          remoteEndpoint: plan.journey === 'remote-attach' ? context.remoteEndpoint : undefined,
          remoteId: context.remoteId,
        })
      }
    }
  }

  const engineIds = plan.items
    .filter(item => item.kind === 'engine' && item.action !== 'skip')
    .map(item => item.id)
  const includeUi = plan.items.some(item => item.id === 'unigateway.management-ui' && item.action !== 'skip')
  const includeWorkbench = plan.items.some(item => item.id === 'union.workbench' && item.action !== 'skip')

  let daemonInfo = null
  let healthResult = null
  let engineProbes = []
  let remoteProbeResult = null

  try {
    for (const step of ONBOARDING_APPLY_STEPS) {
      if (current.completedSteps.includes(step)) {
        skippedSteps.push(step)
        hooks.onStepSkipped?.(step)
        continue
      }

      if (hooks.faultBeforeStep === step) {
        throw new OnboardingContractError('INSTALL_INTERRUPTED', `apply.${step}`, `模拟在步骤 ${step} 前发生中断`)
      }

      hooks.onStepStart?.(step, STEP_LABELS[step])

      if (step === 'verify-source') {
        if (plan.journey === 'remote-attach' && context.remoteTarget) {
          remoteProbeResult = await verifyRemoteEndpoint(context.remoteTarget, { fetchImpl: hooks.fetchImpl })
        }
        if (engineIds.length > 0 && context.bundlePath) {
          await verifyBundleArtifacts(context.bundlePath, context.config?.keys ?? {}, engineIds)
        } else if (
          engineIds.length > 0 &&
          !context.bundlePath &&
          !context.config?.source &&
          plan.items.some(i => i.kind === 'engine' && (i.action === 'install' || i.action === 'recover'))
        ) {
          // If engines need installation without an offline bundle or verified online source
          if (!context.networkAvailable) {
            throw new OnboardingContractError('NETWORK_UNAVAILABLE', 'apply.verify-source')
          }
        }
        if (includeUi) {
          const uiDir = context.uiSourceDir ?? DEFAULT_DIST_UI_DIR
          try {
            verifyUiBundle(uiDir)
          } catch (err) {
            throw mapErrorToOnboardingError(err, 'UNVERIFIED_ARTIFACT', 'apply.verify-source.ui')
          }
        }
      } else if (step === 'prepare-dirs') {
        validateSafeTargetPath(plan.installPath, 'installPath')
        const avail = hooks.availableDiskBytes ?? getAvailableDiskBytes(paths.root)
        if (plan.totalDiskRequiredBytes + plan.safetyBufferBytes > avail) {
          throw new OnboardingContractError('DISK_SPACE_INSUFFICIENT', 'apply.prepare-dirs')
        }
        ensurePrivateDir(paths.root)
        ensurePrivateDir(join(paths.root, 'packages'))
        ensurePrivateDir(join(paths.root, 'data'))
        // Now stateDir exists, flush checkpoint immediately
        saveCheckpoint(current)
      } else if (step === 'install-packages') {
        if (plan.combination !== 'skip-for-now') {
          const needLocalDaemon =
            engineIds.length > 0 ||
            includeUi ||
            plan.journey === 'fresh-install' ||
            plan.journey === 'add-component' ||
            plan.journey === 'attach-existing' ||
            (plan.journey === 'remote-attach' && Boolean(context.startLocalDaemonForRemote))

          if (needLocalDaemon) {
            let statusCheck = await cleanupStaleState(paths.root)
            if (!statusCheck.running) {
              let effectiveConfigFile = context.configFile
              if (!effectiveConfigFile) {
                const sanitizedCfg = buildRuntimeConfigPayload({
                  config: context.config,
                  bundlePath: context.bundlePath,
                  remoteTarget: context.remoteTarget,
                })
                writePrivateOnboardingJson(paths.runtimeConfigFile, sanitizedCfg)
                effectiveConfigFile = paths.runtimeConfigFile
              }
              daemonInfo = await startDaemon({
                stateDir: paths.root,
                configFile: effectiveConfigFile,
                withUi: false,
                ...(context.daemonEntrypoint ? { entrypoint: context.daemonEntrypoint } : {}),
              })
            } else {
              daemonInfo = await getDaemonStatus(paths.root)
            }

            if (context.bundlePath) {
              await requestConsole(paths.root, 'import', [], readFileSync(context.bundlePath))
            }

            const statusNow = await requestConsole(paths.root, 'status', [])
            const installedSet = new Set((statusNow.installed ?? []).map(p => p.id))
            const neededEngines = engineIds.filter(id => !installedSet.has(id))
            if (neededEngines.length > 0) {
              const rawPlan = await requestConsole(paths.root, 'plan', ['install', ...neededEngines])
              await requestConsole(paths.root, 'apply', [rawPlan.id])
            }

            if (includeUi) {
              const uiCheck = inspectUiInstallation(paths.root, { verify: true })
              if (!uiCheck.installed || !uiCheck.verified) {
                const uiDir = context.uiSourceDir ?? DEFAULT_DIST_UI_DIR
                const uiPlan = await requestConsole(paths.root, 'plan.preview', ['ui-install', { sourceDir: uiDir }])
                await requestConsole(paths.root, 'ui.install', [{ planId: uiPlan.planId, sourceDir: uiDir }])
              } else if (!uiCheck.enabled) {
                await requestConsole(paths.root, 'ui.enable', [{ confirm: true }])
              }
            }
          }

          if (includeWorkbench) {
            ensurePrivateDir(dirname(paths.workbenchStateFile))
            writePrivateOnboardingJson(paths.workbenchStateFile, {
              schemaVersion: 1,
              id: 'union.workbench',
              installed: true,
              version: '2.1.0',
              workbenchDir: context.workbenchDir ?? null,
              preservesVsCode: true,
              updatedAt: new Date(now()).toISOString(),
            })
          }
        }
      } else if (step === 'configure-services') {
        const daemonState = existsSync(paths.root) ? await cleanupStaleState(paths.root) : { running: false }
        if (daemonState.running) {
          const statusNow = await requestConsole(paths.root, 'status', [])
          for (const engineId of engineIds) {
            const eng = (statusNow.engines ?? []).find(e => e.id === engineId)
            if (eng && eng.status !== 'ready' && !eng.alive) {
              try {
                await requestConsole(paths.root, 'start', [engineId])
              } catch {
                /* probe-health will report degraded or error state */
              }
            }
          }
          if (plan.journey === 'remote-attach' && context.remoteTarget?.remoteId && context.remoteTarget?.configEntry) {
            const alreadyAttached = (statusNow.remote ?? []).some(r => r.id === context.remoteTarget.remoteId && r.attached)
            if (!alreadyAttached) {
              await requestConsole(paths.root, 'connect', [context.remoteTarget.remoteId])
            }
          }
        }
        writePrivateOnboardingJson(paths.stateFile, {
          schemaVersion: ONBOARDING_SCHEMA_VERSION,
          completed: false,
          instanceId: daemonInfo?.instanceId ?? plan.instanceId,
          journey: plan.journey,
          combination: plan.combination,
          profile: plan.profile,
          installedComponents: plan.items.filter(i => i.action !== 'skip').map(i => i.id),
          unselectedComponents: [...plan.unselectedComponents],
          existingWorkspaceCount: plan.existingWorkspaceCount,
          firstResultVerified: false,
          updatedAt: new Date(now()).toISOString(),
        })
      } else if (step === 'probe-health') {
        if (plan.journey === 'remote-attach' && context.remoteTarget && !daemonInfo) {
          remoteProbeResult = await verifyRemoteEndpoint(context.remoteTarget, { fetchImpl: hooks.fetchImpl })
          healthResult = {
            status: 'ready',
            serviceOnline: true,
            remoteId: remoteProbeResult.remoteId,
            apiVersion: remoteProbeResult.apiVersion,
            mode: 'headless',
            uiAttached: false,
            engines: [],
          }
        } else if (plan.combination !== 'skip-for-now') {
          const liveHealth = await checkHealth(paths.root)
          if (liveHealth.status === 'stopped' || liveHealth.running === false) {
            throw new OnboardingContractError('INSTANCE_NOT_FOUND', 'apply.probe-health')
          }
          const { running: _running, origin: _origin, ...healthPayload } = liveHealth
          const validatedHealth = validateManagementStatusPayload(healthPayload)
          const statusNow = await requestConsole(paths.root, 'status', [])
          engineProbes = []
          for (const engineId of engineIds) {
            if ((statusNow.engines ?? []).some(e => e.id === engineId)) {
              engineProbes.push(await requestConsole(paths.root, 'probe', [engineId]))
            }
          }
          healthResult = {
            ...validatedHealth,
            origin: liveHealth.origin,
          }
        } else {
          healthResult = { status: 'skipped', serviceOnline: false, mode: 'headless', uiAttached: false, engines: [] }
        }
      }

      executedSteps.push(step)
      current = transitionOnboardingState(current, 'step-progress', { step }, now())
      saveCheckpoint(current)
      hooks.onStepComplete?.(step)

      if (hooks.faultAfterStep === step) {
        throw new OnboardingContractError('INSTALL_INTERRUPTED', `apply.${step}`, `模拟在步骤 ${step} 后发生崩溃中断`)
      }
    }

    current = transitionOnboardingState(current, 'apply-succeeded', {}, now())
    saveCheckpoint(current)

    return {
      session: current,
      plan,
      executedSteps,
      skippedSteps,
      daemon: daemonInfo,
      health: healthResult,
      engineProbes,
      remoteProbe: remoteProbeResult,
    }
  } catch (error) {
    const mapped = mapErrorToOnboardingError(error, 'INSTALL_INTERRUPTED', 'apply')
    if (current.state === 'applying') {
      current = transitionOnboardingState(current, 'fail', { errorCode: mapped.code }, now())
      saveCheckpoint(current)
    }
    mapped.onboardingSession = current
    mapped.executedSteps = executedSteps
    mapped.skippedSteps = skippedSteps
    throw mapped
  }
}

/**
 * Verifies the first success result after onboarding apply:
 * - Live GET /health check (serviceOnline vs enginesReady vs optional capabilities)
 * - Reversible synthetic sample operation (storage.resources store+read+delete / demo op / remote probe)
 *   using isolated synthetic data and revoking temporary grants after completion.
 */
export async function verifyFirstResult({
  session,
  plan,
  applyResult,
  context = {},
  hooks = {},
  skipSample = false,
  now = () => Date.now(),
} = {}) {
  const paths = onboardingPaths(plan.installPath)
  const daemonState = existsSync(paths.root) ? await cleanupStaleState(paths.root) : { running: false }

  let serviceOnline = false
  let enginesReady = true
  const optionalCapabilitiesMissing = []
  const requiredCapabilitiesMissing = []
  let sampleOperation = { executed: false, kind: plan.firstResultTarget.primaryKind, reversible: true, cleanedUp: true }

  try {
    if (plan.combination === 'skip-for-now') {
      const evidence = {
        kind: 'none',
        verified: true,
        reversible: true,
        usesPersonalData: false,
        detail: '已跳过安装；未写入任何配置文件。',
      }
      const nextSession = transitionOnboardingState(session, 'verify-succeeded', { firstResult: evidence }, now())
      return {
        session: nextSession,
        serviceOnline: false,
        enginesReady: false,
        optionalCapabilitiesMissing,
        requiredCapabilitiesMissing,
        sampleOperation,
        evidence,
      }
    }

    if (plan.journey === 'remote-attach' && context.remoteTarget && !daemonState.running) {
      const remoteRes = await verifyRemoteEndpoint(context.remoteTarget, { fetchImpl: hooks.fetchImpl })
      serviceOnline = Boolean(remoteRes.reachable)
      sampleOperation = {
        executed: true,
        kind: 'remote-probe',
        remoteId: remoteRes.remoteId,
        apiVersion: remoteRes.apiVersion,
        reversible: true,
        cleanedUp: true,
      }
      const evidence = {
        kind: 'remote-probe',
        verified: true,
        reversible: true,
        usesPersonalData: false,
        detail: `远端 ${remoteRes.remoteId} /health 探活通过 (API v${remoteRes.apiVersion})`,
      }
      const nextSession = transitionOnboardingState(session, 'verify-succeeded', { firstResult: evidence }, now())
      writePrivateOnboardingJson(paths.stateFile, {
        schemaVersion: ONBOARDING_SCHEMA_VERSION,
        completed: true,
        instanceId: plan.instanceId,
        journey: plan.journey,
        combination: plan.combination,
        profile: plan.profile,
        installedComponents: plan.items.filter(i => i.action !== 'skip').map(i => i.id),
        unselectedComponents: [...plan.unselectedComponents],
        existingWorkspaceCount: plan.existingWorkspaceCount,
        firstResultVerified: true,
        completedAt: new Date(now()).toISOString(),
      })
      removeIfPresent(paths.checkpointFile)
      removeIfPresent(paths.resumeContextFile)
      return {
        session: nextSession,
        serviceOnline,
        enginesReady: true,
        optionalCapabilitiesMissing,
        requiredCapabilitiesMissing,
        sampleOperation,
        evidence,
      }
    }

    const health = await checkHealth(paths.root)
    if (health.status === 'stopped' || health.running === false) {
      throw new OnboardingContractError('INSTANCE_NOT_FOUND', 'verifyFirstResult.health')
    }
    serviceOnline = true

    const statusNow = await requestConsole(paths.root, 'status', [])
    const selectedEngineIds = plan.items.filter(i => i.kind === 'engine' && i.action !== 'skip').map(i => i.id)
    const probes = applyResult?.engineProbes?.length
      ? applyResult.engineProbes
      : await Promise.all(
          selectedEngineIds
            .filter(id => (statusNow.engines ?? []).some(e => e.id === id))
            .map(id => requestConsole(paths.root, 'probe', [id])),
        )

    for (const id of selectedEngineIds) {
      const engineRow = (statusNow.engines ?? []).find(e => e.id === id)
      const probe = probes.find(p => p.id === id)
      if (!engineRow || !engineRow.alive) {
        enginesReady = false
      }
      for (const [cap, detail] of Object.entries(probe?.capabilities ?? engineRow?.capabilities ?? {})) {
        if (detail && detail.available === false) {
          const entry = {
            target: id,
            capability: cap,
            required: cap !== 'lean' && cap !== 'docker-activepieces',
            recovery: detail.recovery ?? ONBOARDING_OPTIONAL_DEPENDENCIES[cap]?.installGuidance,
          }
          if (entry.required) requiredCapabilitiesMissing.push(entry)
          else optionalCapabilitiesMissing.push(entry)
        }
      }
    }

    if (!health.uiAttached) {
      optionalCapabilitiesMissing.push({
        target: 'unigateway.management-ui',
        capability: 'ui',
        required: false,
        recovery: health.capabilities?.ui?.recovery ?? '可选管理界面未挂载；CLI 功能完整可用。',
      })
    }

    // Reversible synthetic sample operation via business RPC (using isolated synthetic caller & temporary grant)
    const routes = statusNow.routes ?? []
    if (!skipSample && routes.length > 0) {
      const actor = {
        userId: 'onboarding-probe',
        workspaceId: `onboarding-synthetic-${plan.planId}`,
        taskId: `sample-${plan.planId}`,
        entry: 'workflow',
      }
      const issuedGrants = []
      let clientCred = null
      try {
        const storageStoreRoute =
          routes.find(r => r.id === 'storage.resources.storeText') ??
          routes.find(r => r.id === 'storage.resources.store')
        const storageReadRoute =
          routes.find(r => r.id === 'storage.resources.search') ??
          routes.find(r => r.id === 'storage.resources.snapshot') ??
          routes.find(r => r.id === 'storage.resources.read')
        const storageDeleteRoute = routes.find(r => r.id === 'storage.resources.delete')

        if (storageStoreRoute && storageReadRoute) {
          for (const route of [storageStoreRoute, storageReadRoute, ...(storageDeleteRoute ? [storageDeleteRoute] : [])]) {
            const gId = `onb-sample-${route.id}-${randomUUID().slice(0, 8)}`
            const perms = route.permissions?.filter(p => p !== 'local-admin') ?? ['read']
            await requestConsole(paths.root, 'grant', [{
              id: gId,
              operationId: route.id,
              permissions: perms,
              userId: actor.userId,
              workspaceId: actor.workspaceId,
              taskId: actor.taskId,
            }])
            issuedGrants.push(gId)
          }
          clientCred = await requestConsole(paths.root, 'client', [actor])

          const callSampleRpc = async (ns, method, params) => {
            const res = await fetch(`${clientCred.url}/rpc`, {
              method: 'POST',
              redirect: 'error',
              headers: {
                Authorization: `Bearer ${clientCred.token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ ns, method, params, auth: { token: clientCred.token } }),
            })
            const data = await res.json()
            if (!res.ok || data?.ok !== true) {
              throw new Error(data?.error?.code ?? 'SAMPLE_RPC_FAILED')
            }
            return data.result
          }

          const storeParams =
            storageStoreRoute.method === 'storeText'
              ? {
                  key: `onboarding-sample-${plan.planId}`,
                  title: 'Onboarding Verification Sample',
                  body: 'Synthetic reversible check',
                  expectedRevision: '',
                }
              : { key: `onboarding-sample-${plan.planId}`, content: 'Synthetic reversible check' }
          const stored = await callSampleRpc(storageStoreRoute.ns, storageStoreRoute.method, storeParams)
          const readParams =
            storageReadRoute.method === 'search'
              ? { query: 'Onboarding Verification Sample' }
              : { id: stored?.id ?? `onboarding-sample-${plan.planId}`, revision: stored?.revision ?? '1' }
          const readBack = await callSampleRpc(storageReadRoute.ns, storageReadRoute.method, readParams)

          let deleted = false
          if (storageDeleteRoute) {
            await callSampleRpc(storageDeleteRoute.ns, storageDeleteRoute.method, {
              id: stored?.id ?? `onboarding-sample-${plan.planId}`,
            })
            deleted = true
          }

          sampleOperation = {
            executed: true,
            kind: 'storage.resources',
            operations: [
              storageStoreRoute.id,
              storageReadRoute.id,
              ...(deleted ? [storageDeleteRoute.id] : []),
            ],
            storedId: stored?.id ?? null,
            readCount: Array.isArray(readBack) ? readBack.length : readBack ? 1 : 0,
            deleted,
            reversible: true,
            cleanedUp: true,
          }
        } else {
          // Pick first non-local-admin route (e.g. demo.edit / demo.run)
          const safeRoute = routes.find(r => !r.permissions?.includes('local-admin'))
          if (safeRoute) {
            const gId = `onb-sample-${safeRoute.id}-${randomUUID().slice(0, 8)}`
            const perms = safeRoute.permissions?.length ? safeRoute.permissions : ['read']
            await requestConsole(paths.root, 'grant', [{
              id: gId,
              operationId: safeRoute.id,
              permissions: perms,
              userId: actor.userId,
              workspaceId: actor.workspaceId,
              taskId: actor.taskId,
            }])
            issuedGrants.push(gId)
            clientCred = await requestConsole(paths.root, 'client', [actor])
            const res = await fetch(`${clientCred.url}/rpc`, {
              method: 'POST',
              redirect: 'error',
              headers: {
                Authorization: `Bearer ${clientCred.token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                ns: safeRoute.ns,
                method: safeRoute.method,
                params: {},
                auth: { token: clientCred.token },
              }),
            })
            const data = await res.json()
            if (!res.ok || data?.ok !== true) {
              throw new Error(data?.error?.code ?? 'SAMPLE_RPC_FAILED')
            }
            sampleOperation = {
              executed: true,
              kind: safeRoute.id,
              operations: [safeRoute.id],
              reversible: true,
              cleanedUp: true,
            }
          }
        }
      } finally {
        for (const gId of issuedGrants) {
          try {
            await requestConsole(paths.root, 'revoke', [gId])
          } catch {
            /* best-effort cleanup of temporary grant */
          }
        }
      }
    }

    const evidence = {
      kind: plan.firstResultTarget.primaryKind,
      verified: true,
      reversible: true,
      usesPersonalData: false,
      detail: `GET /health=${health.status}; sample=${sampleOperation.executed ? sampleOperation.kind : 'health-probe'}`,
    }

    const nextSession = transitionOnboardingState(session, 'verify-succeeded', { firstResult: evidence }, now())
    writePrivateOnboardingJson(paths.stateFile, {
      schemaVersion: ONBOARDING_SCHEMA_VERSION,
      completed: true,
      instanceId: health.instanceId ?? plan.instanceId,
      journey: plan.journey,
      combination: plan.combination,
      profile: plan.profile,
      installedComponents: plan.items.filter(i => i.action !== 'skip').map(i => i.id),
      unselectedComponents: [...plan.unselectedComponents],
      existingWorkspaceCount: plan.existingWorkspaceCount,
      firstResultVerified: true,
      completedAt: new Date(now()).toISOString(),
    })
    removeIfPresent(paths.checkpointFile)
    removeIfPresent(paths.resumeContextFile)

    return {
      session: nextSession,
      health,
      serviceOnline,
      enginesReady,
      optionalCapabilitiesMissing,
      requiredCapabilitiesMissing,
      sampleOperation,
      evidence,
    }
  } catch (error) {
    const mapped = mapErrorToOnboardingError(error, 'INSTANCE_NOT_FOUND', 'verifyFirstResult')
    if (session.state === 'verifying-first-result') {
      mapped.onboardingSession = transitionOnboardingState(session, 'fail', { errorCode: mapped.code }, now())
    }
    throw mapped
  }
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} B`
}

function formatPlanSummary(plan) {
  const lines = [
    `=== 引导变更计划预览 (${plan.planId}) ===`,
    `实例 ID: ${plan.instanceId} | 旅程: ${plan.journey} | 组合: ${plan.combination}`,
    `安装目录: ${plan.installPath} [安全可写]`,
    `平台: ${plan.platformId} (${plan.displayMode}) | 保留现有工作区: 是 (${plan.existingWorkspaceCount} 个) | 修改 VS Code: 否`,
    `计划摘要 (SHA-256): ${plan.planDigest}`,
    '组件清单:',
  ]
  for (const item of plan.items) {
    const tag =
      item.action === 'reuse'
        ? '[已安装/复用]'
        : item.action === 'skip'
          ? '[已跳过]'
          : item.id === 'unigateway'
            ? '[必选]'
            : '[已选]'
    lines.push(
      `  - ${tag} ${item.id}: ${item.action} (${item.fromVersion ?? '未安装'} -> ${item.toVersion ?? '跳过'}, 下载 ${formatBytes(item.downloadBytes)}, 磁盘 ${formatBytes(item.diskRequiredBytes)}, 发布者 ${item.publisher})`,
    )
  }
  if (plan.unselectedComponents.length > 0) {
    lines.push(`保持未安装组件: ${plan.unselectedComponents.join(', ')}`)
  }
  lines.push(
    `所需权限: ${plan.requiredPermissions.length > 0 ? plan.requiredPermissions.join(', ') : '无新增业务权限'}`,
  )
  lines.push(
    `空间对比: 下载 ${formatBytes(plan.totalDownloadBytes)} | 占用 ${formatBytes(plan.totalDiskRequiredBytes)} + 缓冲 ${formatBytes(plan.safetyBufferBytes)} <= 可用 ${formatBytes(plan.availableDiskBytes)}`,
  )
  for (const dep of plan.optionalDependencyStatus) {
    const cue = dep.available ? '[OK]' : '[WARN]'
    lines.push(`可选依赖 ${cue} ${dep.id}: ${dep.available ? '已就绪' : dep.degradedBehavior}`)
  }
  return lines.join('\n')
}

function createPromptReader(stdin, stdout) {
  let buffer = ''
  const lineQueue = []
  const waiters = []
  let ended = Boolean(stdin.readableEnded || stdin.destroyed)

  const pushLine = line => {
    if (waiters.length > 0) {
      const resolveWaiter = waiters.shift()
      resolveWaiter(line.trim())
    } else {
      lineQueue.push(line.trim())
    }
  }

  const onData = chunk => {
    buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    let idx
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx).replace(/\r$/, '')
      buffer = buffer.slice(idx + 1)
      pushLine(line)
    }
  }

  const onEnd = () => {
    if (buffer.length > 0) {
      const rem = buffer.replace(/\r$/, '')
      buffer = ''
      pushLine(rem)
    }
    ended = true
    while (waiters.length > 0) {
      const resolveWaiter = waiters.shift()
      resolveWaiter('c')
    }
  }

  stdin.on('data', onData)
  stdin.on('end', onEnd)
  stdin.on('close', onEnd)
  if (typeof stdin.resume === 'function') stdin.resume()

  return {
    async ask(question) {
      stdout.write(question)
      if (lineQueue.length > 0) return lineQueue.shift()
      if (ended) return 'c'
      return new Promise(resolveAsk => {
        waiters.push(resolveAsk)
      })
    },
    close() {
      stdin.off('data', onData)
      stdin.off('end', onEnd)
      stdin.off('close', onEnd)
      if (typeof stdin.pause === 'function') stdin.pause()
      while (waiters.length > 0) {
        waiters.shift()('c')
      }
    },
  }
}

function isCancelInput(val) {
  const lower = val.toLowerCase()
  return lower === 'c' || lower === 'cancel' || lower === 'q' || lower === 'quit' || val === '\x1b'
}

function isBackInput(val) {
  const lower = val.toLowerCase()
  return lower === 'b' || lower === 'back'
}

/**
 * Interactive Terminal Onboarding Wizard driving @uni/platform-contracts state machine
 * across S01-S13 with injectable stdin/stdout/stderr, TTY & keyboard-accessible back/cancel.
 */
export async function runInteractiveWizard({
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  stateDir = defaultStateDir(),
  config = {},
  configFile,
  bundlePath,
  uiSourceDir,
  workbenchDir,
  remoteTarget,
  probeOverrides = {},
  hooks = {},
  daemonEntrypoint,
  skipSample = false,
  now = () => Date.now(),
} = {}) {
  const writeOut = msg => stdout.write(`${msg}\n`)
  const writeErr = msg => stderr.write(`${sanitizeText(msg)}\n`)
  const prompt = createPromptReader(stdin, stdout)

  let detection = await detectOnboardingEnvironment({
    stateDir,
    config,
    configFile,
    bundlePath,
    uiSourceDir,
    workbenchDir,
    remoteTarget,
    probeOverrides,
  })

  let journey = detection.checkpoint || detection.checkpointError
    ? 'resume-recovery'
    : detection.onboardingCompleted || detection.snapshot.existingGatewayRunning
      ? 'add-component'
      : 'fresh-install'

  let session = createOnboardingSession({
    sessionId: `onb-${randomUUID().slice(0, 8)}`,
    surface: 'cli-wizard',
    journey,
    nowMs: now(),
  })

  const makeCancelledResult = () => ({
    cancelled: true,
    completed: false,
    session,
    writesPerformed: session.writesPerformed,
    downloadsPerformed: session.downloadsPerformed,
  })

  try {
    // S01 entry -> S02 detecting
    writeOut(`[S01] UniGateway 2.1.0 终端引导向导 [已内置] (状态目录: ${detection.stateDir})`)
    writeOut('提示: 全程支持键盘输入 — [Enter] 默认, [b] 返回上一步, [c/Esc] 安全取消 (取消前零写入)')
    session = transitionOnboardingState(session, 'start', {}, now())

    if (!detection.snapshot.runtimeVerified || detection.snapshot.nodeMajor !== 24) {
      const err = new OnboardingContractError('MISSING_TOOLCHAIN', 'detecting.nodeMajor')
      session = transitionOnboardingState(session, 'detected-error', { errorCode: err.code }, now())
      throw err
    }

    let selectedProfile = 'research'
    let selectedCombination = 'cli-only'
    let selectedEngines = ['unidataengine', 'uniflowengine']
    let targetInstallPath = stateDir
    let currentRemoteTarget = remoteTarget
    let plan = null
    let resumedContext = null

    if (detection.checkpoint || detection.checkpointError) {
      session = transitionOnboardingState(session, 'detected-interrupted', {}, now())
    } else if (detection.snapshot.existingGatewayRunning || detection.snapshot.installedComponentIds.length > 0) {
      session = transitionOnboardingState(session, 'detected-existing', {}, now())
    } else {
      session = transitionOnboardingState(session, 'detected-clean', {}, now())
    }

    while (session.state !== 'applying' && session.state !== 'cancelled' && session.state !== 'completed') {
      if (session.state === 'recovery-prompt') {
        const cp = detection.checkpoint
        writeOut(
          `[S03] 检测到未完成的安装检查点 [不会删除工作区]: ` +
            (cp ? `planId=${cp.planId}, 已完成=[${cp.completedSteps.join(', ')}], 下一步=${cp.activeStep ?? 'verifying-first-result'}` : '检查点异常'),
        )
        const ans = await prompt.ask('选择操作: [1] 从检查点续装 (默认) / [2] 新建隔离目录 / [c] 取消退出: ')
        if (isCancelInput(ans)) {
          session = transitionOnboardingState(session, 'cancel', {}, now())
          return makeCancelledResult()
        }
        if (ans === '2') {
          session = transitionOnboardingState(session, 'choose-fresh-isolated', {}, now())
          const isoAns = await prompt.ask('请输入新的隔离状态目录路径: ')
          if (isCancelInput(isoAns)) {
            session = transitionOnboardingState(session, 'cancel', {}, now())
            return makeCancelledResult()
          }
          targetInstallPath = isoAns
          detection = await detectOnboardingEnvironment({
            stateDir: targetInstallPath,
            config,
            configFile,
            bundlePath,
            uiSourceDir,
            workbenchDir,
            remoteTarget,
            probeOverrides,
          })
          journey = 'fresh-install'
          continue
        }
        if (detection.checkpointError) {
          throw detection.checkpointError
        }
        const paths = onboardingPaths(detection.stateDir)
        resumedContext = readPrivateOnboardingJson(paths.resumeContextFile)
        if (!resumedContext?.plan) {
          throw new OnboardingContractError('RESUME_CONFLICT', paths.resumeContextFile, '缺少检查点恢复上下文')
        }
        validateOnboardingCheckpoint(cp, {
          planId: resumedContext.plan.planId,
          planDigest: resumedContext.plan.planDigest,
          installPath: resumedContext.plan.installPath,
        })
        plan = resumedContext.plan
        session = transitionOnboardingState(session, 'choose-resume', {}, now())
        session = {
          ...session,
          completedSteps: cp.completedSteps,
          activeStep: cp.activeStep,
          writesPerformed: cp.writesPerformed,
          plan,
        }
        continue
      }

      if (session.state === 'purpose-selection') {
        const existingHint = detection.snapshot.existingGatewayRunning
          ? ` [检测到已有实例 ${detection.snapshot.existingInstanceId ?? 'local'}]`
          : ''
        writeOut(`[S04] 选择使用用途与接入方式${existingHint}:`)
        writeOut('  1) 科研计算 (双引擎: UniDataEngine + UniFlowEngine)')
        writeOut('  2) 数据与知识管理 (单引擎: UniDataEngine)')
        writeOut('  3) 自动化工作流 (单引擎: UniFlowEngine)')
        writeOut('  4) 接入已有本地实例 (attach-existing)')
        writeOut('  5) 连接远端 UniGateway 服务 (remote-attach)')
        const ans = await prompt.ask('请输入编号 [1-5, 默认 1] / [b] 返回 / [c] 取消: ')
        if (isCancelInput(ans)) {
          session = transitionOnboardingState(session, 'cancel', {}, now())
          return makeCancelledResult()
        }
        if (isBackInput(ans)) {
          session = transitionOnboardingState(session, 'back', {}, now())
          // Return to entry -> restart detecting
          writeOut('[S01] 已返回引导入口。')
          const re = await prompt.ask('按 [Enter] 继续检测，或 [c] 取消: ')
          if (isCancelInput(re)) {
            session = transitionOnboardingState(session, 'cancel', {}, now())
            return makeCancelledResult()
          }
          session = transitionOnboardingState(session, 'start', {}, now())
          session = transitionOnboardingState(
            session,
            detection.snapshot.existingGatewayRunning ? 'detected-existing' : 'detected-clean',
            {},
            now(),
          )
          continue
        }
        if (ans === '2') {
          selectedProfile = 'knowledge'
          selectedEngines = ['unidataengine']
        } else if (ans === '3') {
          selectedProfile = 'automation'
          selectedEngines = ['uniflowengine']
        } else if (ans === '4') {
          journey = 'attach-existing'
          selectedProfile = 'custom'
          selectedEngines = []
        } else if (ans === '5') {
          journey = 'remote-attach'
          selectedProfile = 'custom'
          selectedEngines = []
          if (!currentRemoteTarget) {
            const rId = await prompt.ask('远端别名 (remoteId, 默认 remote-1): ')
            if (isCancelInput(rId)) {
              session = transitionOnboardingState(session, 'cancel', {}, now())
              return makeCancelledResult()
            }
            const rUrl = await prompt.ask('远端地址 (https://... 或回环 http://127.0.0.1:...): ')
            if (isCancelInput(rUrl)) {
              session = transitionOnboardingState(session, 'cancel', {}, now())
              return makeCancelledResult()
            }
            currentRemoteTarget = await verifyRemoteEndpoint(
              { remoteId: rId || 'remote-1', endpointUrl: rUrl },
              { fetchImpl: hooks.fetchImpl },
            )
          }
        } else {
          selectedProfile = 'research'
          selectedEngines = ['unidataengine', 'uniflowengine']
        }
        session = transitionOnboardingState(session, 'select-purpose', {}, now())
        continue
      }

      if (session.state === 'component-selection') {
        writeOut('[S05] 选择可选安装组合 ([可跳过] 可选界面不影响无头 CLI 核心):')
        writeOut('  1) 仅 CLI 与所选引擎 (cli-only)')
        writeOut('  2) CLI + 可选管理 UI (cli-plus-ui)')
        writeOut('  3) CLI + Union 独立工作台 (cli-plus-workbench)')
        writeOut('  4) CLI + 管理 UI + 独立工作台 (cli-plus-ui-workbench)')
        writeOut('  5) 暂不安装并跳过 (skip-for-now)')
        const ans = await prompt.ask('请输入编号 [1-5, 默认 1] / [b] 返回 / [c] 取消: ')
        if (isCancelInput(ans)) {
          session = transitionOnboardingState(session, 'cancel', {}, now())
          return makeCancelledResult()
        }
        if (isBackInput(ans)) {
          session = transitionOnboardingState(session, 'back', {}, now())
          continue
        }
        if (ans === '2') selectedCombination = 'cli-plus-ui'
        else if (ans === '3') selectedCombination = 'cli-plus-workbench'
        else if (ans === '4') selectedCombination = 'cli-plus-ui-workbench'
        else if (ans === '5') {
          selectedCombination = 'skip-for-now'
          selectedEngines = []
        } else {
          selectedCombination = 'cli-only'
        }
        session = transitionOnboardingState(session, 'select-components', {}, now())
        continue
      }

      if (session.state === 'target-and-path') {
        writeOut(`[S06] 安装与状态目录确认 (当前: ${targetInstallPath}):`)
        const ans = await prompt.ask(`按 [Enter] 使用默认目录 (${targetInstallPath})，输入新路径，[b] 返回，或 [c] 取消: `)
        if (isCancelInput(ans)) {
          session = transitionOnboardingState(session, 'cancel', {}, now())
          return makeCancelledResult()
        }
        if (isBackInput(ans)) {
          session = transitionOnboardingState(session, 'back', {}, now())
          continue
        }
        const chosenPath = ans || targetInstallPath
        try {
          validateSafeTargetPath(chosenPath, 'installPath')
          targetInstallPath = chosenPath
          if (resolve(resolveHomePath(chosenPath)) !== detection.stateDir) {
            detection = await detectOnboardingEnvironment({
              stateDir: chosenPath,
              config,
              configFile,
              bundlePath,
              uiSourceDir,
              workbenchDir,
              remoteTarget: currentRemoteTarget,
              probeOverrides,
            })
          }
          const sel = resolveProfileAndCombination({
            profile: selectedProfile,
            combination: selectedCombination,
            engines: selectedEngines,
          })
          if (journey === 'remote-attach' && currentRemoteTarget) {
            currentRemoteTarget = await verifyRemoteEndpoint(currentRemoteTarget, { fetchImpl: hooks.fetchImpl })
          }
          plan = buildOnboardingPlan(
            {
              planId: `plan-${randomUUID().slice(0, 8)}`,
              surface: 'cli-wizard',
              journey,
              detection: detection.snapshot,
              selection: {
                ...sel,
                ...(journey === 'attach-existing' && detection.snapshot.existingInstanceId
                  ? { attachExistingInstanceId: detection.snapshot.existingInstanceId }
                  : {}),
                ...(journey === 'remote-attach' && currentRemoteTarget
                  ? {
                      remoteTarget: {
                        remoteId: currentRemoteTarget.remoteId,
                        endpointUrl: currentRemoteTarget.endpointUrl,
                        reachable: currentRemoteTarget.reachable,
                        tlsVerified: currentRemoteTarget.tlsVerified,
                        apiVersion: currentRemoteTarget.apiVersion,
                      },
                    }
                  : {}),
              },
              installPath: chosenPath,
            },
            now(),
          )
          session = transitionOnboardingState(session, 'confirm-path', { plan }, now())
        } catch (err) {
          const mapped = mapErrorToOnboardingError(err, 'UNSAFE_INSTALL_PATH', 'target-and-path')
          writeErr(`[错误:${mapped.code}] ${mapped.message}`)
          if (mapped.code === 'UNSAFE_INSTALL_PATH' || mapped.code === 'PERMISSION_DENIED') {
            const retryAns = await prompt.ask('路径无效。输入新路径重试，[b] 返回，或 [c] 取消: ')
            if (isCancelInput(retryAns)) {
              session = transitionOnboardingState(session, 'cancel', {}, now())
              return makeCancelledResult()
            }
            if (isBackInput(retryAns)) {
              session = transitionOnboardingState(session, 'back', {}, now())
              continue
            }
            if (retryAns) targetInstallPath = retryAns
            continue
          }
          session = transitionOnboardingState(session, 'fail', { errorCode: mapped.code }, now())
          throw mapped
        }
        continue
      }

      if (session.state === 'plan-review') {
        writeOut('[S07] ' + formatPlanSummary(plan))
        const ans = await prompt.ask('按 [Enter] 进入确认 / [b] 返回修改 / [c] 取消 (零写入): ')
        if (isCancelInput(ans)) {
          session = transitionOnboardingState(session, 'cancel', {}, now())
          return makeCancelledResult()
        }
        if (isBackInput(ans)) {
          if (journey === 'resume-recovery') {
            // Cannot back into target-and-path from resume-recovery if skipped; cancel or exit safely
            session = transitionOnboardingState(session, 'cancel', {}, now())
            return makeCancelledResult()
          }
          session = transitionOnboardingState(session, 'back', {}, now())
          continue
        }
        session = transitionOnboardingState(session, 'request-confirm', {}, now())
        continue
      }

      if (session.state === 'confirming') {
        writeOut(`[S08] 请确认执行计划 ${plan.planId} (路径: ${plan.installPath}, 保留已有工作区: ${plan.existingWorkspaceCount})`)
        const ans = await prompt.ask('确认执行安装? [y] 确认 / [b] 返回预览 / [n/c] 取消: ')
        if (isBackInput(ans)) {
          session = transitionOnboardingState(session, 'back', {}, now())
          continue
        }
        if (ans.toLowerCase() !== 'y' && ans.toLowerCase() !== 'yes') {
          session = transitionOnboardingState(session, 'cancel', {}, now())
          return makeCancelledResult()
        }
        const confirmation = pickConfirmation(plan, {
          surface: 'cli-wizard',
          acknowledgedExistingState: journey === 'resume-recovery' || plan.requiresExistingStateAck,
        })
        if (plan.combination === 'skip-for-now') {
          session = transitionOnboardingState(session, 'confirm-apply', { plan, confirmation }, now())
          session = transitionOnboardingState(session, 'apply-succeeded', {}, now())
          const verified = await verifyFirstResult({ session, plan, context: {}, hooks, skipSample: true, now })
          return { cancelled: false, completed: true, plan, ...verified }
        }
        const applyContext = resumedContext
          ? {
              ...resumedContext,
              config: detection.config,
              networkAvailable: detection.snapshot.networkAvailable,
              daemonEntrypoint,
              resumePayload: true,
            }
          : {
              config: detection.config,
              configFile: detection.configFile ?? configFile,
              bundlePath: detection.bundlePath,
              uiSourceDir: detection.uiSourceDir,
              workbenchDir: detection.workbenchDir,
              remoteTarget: currentRemoteTarget,
              networkAvailable: detection.snapshot.networkAvailable,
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
        writeOut(`[S11] 引导完成! 实例 ${plan.instanceId} 已就绪 (${verified.evidence.detail})`)
        return {
          cancelled: false,
          completed: true,
          plan,
          applyResult,
          ...verified,
        }
      }
    }

    return makeCancelledResult()
  } finally {
    prompt.close()
  }
}

/**
 * Non-interactive scripted onboarding execution (--non-interactive --yes --profile ...).
 * Never waits for interactive stdin, never writes plaintext secrets, and supports
 * --dry-run, --cancel/--no, --resume, attach-existing, and remote-attach.
 */
export async function runNonInteractiveOnboarding({
  stateDir = defaultStateDir(),
  config = {},
  configFile,
  bundlePath,
  uiSourceDir,
  workbenchDir,
  profile,
  combination,
  engines,
  withUi = false,
  withWorkbench = false,
  skipAll = false,
  yes = false,
  no = false,
  cancel = false,
  dryRun = false,
  resume = false,
  attachExisting = false,
  remoteTarget,
  planDigest,
  skipSample = false,
  probeOverrides = {},
  hooks = {},
  daemonEntrypoint,
  now = () => Date.now(),
} = {}) {
  if (no || cancel) {
    return {
      ok: false,
      cancelled: true,
      code: 'CANCELLED',
      writesPerformed: false,
      downloadsPerformed: false,
      message: '已取消安装，未进行任何写入或下载。',
    }
  }

  const detection = await detectOnboardingEnvironment({
    stateDir,
    config,
    configFile,
    bundlePath,
    uiSourceDir,
    workbenchDir,
    remoteTarget,
    probeOverrides,
  })

  if (!detection.snapshot.runtimeVerified || detection.snapshot.nodeMajor !== 24) {
    throw new OnboardingContractError('MISSING_TOOLCHAIN', 'detection.nodeMajor')
  }

  // Handle --resume from checkpoint
  if (resume) {
    if (detection.checkpointError) throw detection.checkpointError
    if (!detection.checkpoint) {
      throw new OnboardingContractError('RESUME_CONFLICT', 'checkpoint', '未检测到可恢复的安装检查点')
    }
    const paths = onboardingPaths(detection.stateDir)
    const resumeCtx = readPrivateOnboardingJson(paths.resumeContextFile)
    if (!resumeCtx?.plan) {
      throw new OnboardingContractError('RESUME_CONFLICT', paths.resumeContextFile, '缺少检查点恢复上下文')
    }
    const resumeOutcome = resolveOnboardingResume(detection.checkpoint, {
      planId: resumeCtx.plan.planId,
      planDigest: resumeCtx.plan.planDigest,
      installPath: resumeCtx.plan.installPath,
    })
    if (planDigest && planDigest !== resumeCtx.plan.planDigest) {
      throw new OnboardingContractError('PLAN_DIGEST_MISMATCH', 'planDigest')
    }
    if (!yes && !dryRun) {
      throw new OnboardingContractError('MISSING_CONFIRMATION', 'yes', '无人值守恢复安装必须显式传入 --yes')
    }

    const plan = {
      ...resumeCtx.plan,
      // Refresh expiresAt if resuming an interrupted install within recovery window, preserving planDigest
      expiresAt: Math.max(resumeCtx.plan.expiresAt, now() + 60_000),
    }

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        applied: false,
        resumed: true,
        resumeOutcome,
        plan,
      }
    }

    let session = createOnboardingSession({
      sessionId: detection.checkpoint.sessionId,
      surface: 'unattended-script',
      journey: 'resume-recovery',
      nowMs: now(),
    })
    session = transitionOnboardingState(session, 'start', {}, now())
    session = transitionOnboardingState(session, 'detected-interrupted', {}, now())
    session = transitionOnboardingState(session, 'choose-resume', {}, now())
    session = {
      ...session,
      completedSteps: resumeOutcome.skippedCompletedSteps,
      activeStep: resumeOutcome.resumeFromStep === 'verifying-first-result' || resumeOutcome.resumeFromStep === 'none'
        ? null
        : resumeOutcome.resumeFromStep,
      writesPerformed: detection.checkpoint.writesPerformed,
      plan,
    }

    const confirmation = pickConfirmation(plan, {
      surface: 'unattended-script',
      acknowledgedExistingState: true,
      nonInteractiveFlag: true,
    })

    const applyCtx = {
      config: detection.config,
      configFile: resumeCtx.configFile ?? configFile,
      bundlePath: resumeCtx.bundlePath ?? detection.bundlePath,
      uiSourceDir: resumeCtx.uiSourceDir ?? detection.uiSourceDir,
      workbenchDir: resumeCtx.workbenchDir ?? detection.workbenchDir,
      remoteTarget,
      networkAvailable: detection.snapshot.networkAvailable,
      daemonEntrypoint,
      resumePayload: true,
    }
    const applyResult = await applyOnboardingPlan({
      session,
      plan,
      confirmation,
      context: applyCtx,
      hooks,
      now,
    })
    const verified = await verifyFirstResult({
      session: applyResult.session,
      plan,
      applyResult,
      context: applyCtx,
      hooks,
      skipSample,
      now,
    })
    return {
      ok: true,
      applied: true,
      resumed: true,
      skippedCompletedSteps: applyResult.skippedSteps,
      executedSteps: applyResult.executedSteps,
      plan,
      ...verified,
    }
  }

  let verifiedRemoteTarget
  let journey = 'fresh-install'
  if (remoteTarget) {
    journey = 'remote-attach'
    verifiedRemoteTarget = await verifyRemoteEndpoint(remoteTarget, { fetchImpl: hooks.fetchImpl })
  } else if (attachExisting) {
    journey = 'attach-existing'
  } else if (detection.snapshot.existingGatewayRunning || detection.snapshot.installedComponentIds.length > 0) {
    journey = 'add-component'
  }

  const selection = resolveProfileAndCombination({
    profile,
    combination,
    engines,
    withUi,
    withWorkbench,
    skipAll,
  })

  const plan = buildOnboardingPlan(
    {
      planId: `plan-${randomUUID().slice(0, 8)}`,
      surface: 'unattended-script',
      journey,
      detection: detection.snapshot,
      selection: {
        ...selection,
        ...(journey === 'attach-existing' && detection.snapshot.existingInstanceId
          ? { attachExistingInstanceId: detection.snapshot.existingInstanceId }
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
      },
      installPath: stateDir,
    },
    now(),
  )

  if (planDigest && planDigest !== plan.planDigest) {
    throw new OnboardingContractError('PLAN_DIGEST_MISMATCH', 'planDigest')
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      applied: false,
      reentry: detection.onboardingCompleted,
      plan,
    }
  }

  if (!yes) {
    throw new OnboardingContractError(
      'MISSING_CONFIRMATION',
      'yes',
      '无交互模式必须显式传入 --yes 确认执行，或传入 --dry-run 预览计划',
    )
  }

  let session = createOnboardingSession({
    sessionId: `onb-${randomUUID().slice(0, 8)}`,
    surface: 'unattended-script',
    journey,
    nowMs: now(),
  })
  session = transitionOnboardingState(session, 'start', {}, now())
  session = transitionOnboardingState(session, 'preview-plan', { plan }, now())

  const confirmation = pickConfirmation(plan, {
    acknowledgedExistingState: true,
    nonInteractiveFlag: true,
  })

  if (plan.combination === 'skip-for-now') {
    session = transitionOnboardingState(session, 'confirm-apply', { plan, confirmation }, now())
    session = transitionOnboardingState(session, 'apply-succeeded', {}, now())
    const verified = await verifyFirstResult({ session, plan, context: {}, hooks, skipSample: true, now })
    return { ok: true, applied: false, skipped: true, plan, ...verified }
  }

  const applyCtx = {
    config: detection.config,
    configFile,
    bundlePath: detection.bundlePath,
    uiSourceDir: detection.uiSourceDir,
    workbenchDir: detection.workbenchDir,
    remoteTarget: verifiedRemoteTarget ? { ...verifiedRemoteTarget, configEntry: remoteTarget?.configEntry } : undefined,
    networkAvailable: detection.snapshot.networkAvailable,
    daemonEntrypoint,
    resumePayload: true,
  }

  const applyResult = await applyOnboardingPlan({
    session,
    plan,
    confirmation,
    context: applyCtx,
    hooks,
    now,
  })
  const verified = await verifyFirstResult({
    session: applyResult.session,
    plan,
    applyResult,
    context: applyCtx,
    hooks,
    skipSample,
    now,
  })

  return {
    ok: true,
    applied: true,
    resumed: false,
    reentry: detection.onboardingCompleted,
    executedSteps: applyResult.executedSteps,
    skippedCompletedSteps: applyResult.skippedSteps,
    plan,
    ...verified,
  }
}

export function parseOnboardingArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      'non-interactive': { type: 'boolean' },
      yes: { type: 'boolean', short: 'y' },
      no: { type: 'boolean' },
      cancel: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      resume: { type: 'boolean' },
      'attach-existing': { type: 'boolean' },
      'with-ui': { type: 'boolean' },
      'with-workbench': { type: 'boolean' },
      'skip-sample': { type: 'boolean' },
      json: { type: 'boolean' },
      profile: { type: 'string' },
      combination: { type: 'string' },
      engines: { type: 'string' },
      'state-dir': { type: 'string' },
      config: { type: 'string' },
      bundle: { type: 'string' },
      'ui-dir': { type: 'string' },
      'workbench-dir': { type: 'string' },
      'remote-id': { type: 'string' },
      'remote-url': { type: 'string' },
      'plan-digest': { type: 'string' },
    },
  })

  return {
    nonInteractive: values['non-interactive'] === true,
    yes: values.yes === true,
    no: values.no === true,
    cancel: values.cancel === true,
    dryRun: values['dry-run'] === true,
    resume: values.resume === true,
    attachExisting: values['attach-existing'] === true,
    withUi: values['with-ui'] === true,
    withWorkbench: values['with-workbench'] === true,
    skipSample: values['skip-sample'] === true,
    json: values.json === true,
    profile: values.profile,
    combination: values.combination,
    engines: values.engines,
    stateDir: values['state-dir'] ?? defaultStateDir(),
    configFile: values.config,
    bundlePath: values.bundle,
    uiSourceDir: values['ui-dir'],
    workbenchDir: values['workbench-dir'],
    remoteTarget:
      values['remote-id'] || values['remote-url']
        ? { remoteId: values['remote-id'] ?? 'remote-1', endpointUrl: values['remote-url'] }
        : undefined,
    planDigest: values['plan-digest'],
  }
}

export async function runOnboardingWizard(argv = [], io = {}) {
  const opts = parseOnboardingArgs(argv)
  const stdin = io.stdin ?? process.stdin
  const stdout = io.stdout ?? process.stdout
  const stderr = io.stderr ?? process.stderr

  const useNonInteractive =
    opts.nonInteractive ||
    opts.dryRun ||
    opts.no ||
    opts.cancel ||
    opts.yes ||
    opts.resume ||
    !stdin.isTTY

  if (useNonInteractive) {
    const result = await runNonInteractiveOnboarding({
      ...opts,
      ...io.overrides,
    })
    if (opts.json) {
      stdout.write(JSON.stringify(result) + '\n')
    }
    return result
  }

  return runInteractiveWizard({
    stdin,
    stdout,
    stderr,
    stateDir: opts.stateDir,
    configFile: opts.configFile,
    bundlePath: opts.bundlePath,
    uiSourceDir: opts.uiSourceDir,
    workbenchDir: opts.workbenchDir,
    remoteTarget: opts.remoteTarget,
    skipSample: opts.skipSample,
    ...io.overrides,
  })
}

export {
  ONBOARDING_APPLY_STEPS,
  ONBOARDING_COMBINATIONS,
  ONBOARDING_COMPONENTS,
  ONBOARDING_ERROR_CATALOG,
  ONBOARDING_JOURNEYS,
  ONBOARDING_PROFILES,
  ONBOARDING_SCREENS,
  OnboardingContractError,
}
