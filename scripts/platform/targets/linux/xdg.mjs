import { lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  PLATFORM_ENVIRONMENT_PROFILES,
  validatePermissionAssertion,
  validatePlatformPath,
} from '../../../../packages/platform-contracts/dist/platformMatrix.js'
import { checkLinux, failLinux } from './errors.mjs'

const FORBIDDEN_SYSTEM_PREFIXES = Object.freeze([
  '/usr/share/applications',
  '/usr/local/share/applications',
  '/etc/union',
  '/var/lib/union',
  '/opt/union',
])

export function assertNonRootUserPath(targetPath, label = 'path') {
  const normalized = resolve(targetPath)
  for (const prefix of FORBIDDEN_SYSTEM_PREFIXES) {
    if (normalized === prefix || normalized.startsWith(prefix + '/')) {
      failLinux(
        'ROOT_DIR_FORBIDDEN',
        `非 root 用户模式禁止写入系统目录: ${normalized}`,
        { path: normalized, label },
      )
    }
  }
  return normalized
}

export function assertSafeUserDirPath(rawPath, label) {
  checkLinux(
    typeof rawPath === 'string' && rawPath.trim().length > 0 && !rawPath.includes('\0'),
    'INVALID_XDG_DIR',
    `${label} 必须为非空字符串`,
    { label },
  )
  validatePlatformPath('linux-x64', rawPath, { kind: 'user-path' })
  checkLinux(
    isAbsolute(rawPath),
    'INVALID_XDG_DIR',
    `${label} 必须为绝对路径（XDG Base Directory 规范）`,
    { label, path: rawPath },
  )
  return assertNonRootUserPath(rawPath, label)
}

function resolveXdgPath(env, varName, fallbackPath) {
  const raw = env[varName]
  if (raw === undefined || raw === '') {
    return assertSafeUserDirPath(fallbackPath, varName)
  }
  return assertSafeUserDirPath(raw, varName)
}

export function ensureLinuxPrivateDir(dirPath, { expectedUid = process.getuid?.() } = {}) {
  assertNonRootUserPath(dirPath, 'privateDir')
  validatePlatformPath('linux-x64', dirPath, { kind: 'user-path' })
  mkdirSync(dirPath, { recursive: true, mode: 0o700 })
  const stat = lstatSync(dirPath)
  checkLinux(
    stat.isDirectory() && !stat.isSymbolicLink(),
    'UNSAFE_STATE',
    `私有目录不得为符号链接或非目录: ${dirPath}`,
    { path: dirPath },
  )
  if (process.platform !== 'win32' && typeof expectedUid === 'number') {
    checkLinux(
      stat.uid === expectedUid,
      'UNSAFE_STATE',
      `私有目录所有者 UID (${stat.uid}) 与当前用户 (${expectedUid}) 不匹配`,
      { path: dirPath, uid: stat.uid, expectedUid },
    )
    validatePermissionAssertion('linux-x64', {
      kind: 'posix-mode',
      mode: stat.mode,
      role: 'private-dir',
    })
  }
  return realpathSync(dirPath)
}

export function assertLinuxPrivateFile(filePath, { expectedUid = process.getuid?.(), role = 'private-file' } = {}) {
  const stat = lstatSync(filePath, { throwIfNoEntry: false })
  if (!stat) return null
  checkLinux(
    stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1,
    'UNSAFE_STATE',
    `私有文件必须为普通单链接文件且禁止符号链接: ${filePath}`,
    { path: filePath },
  )
  if (process.platform !== 'win32' && typeof expectedUid === 'number') {
    checkLinux(
      stat.uid === expectedUid,
      'UNSAFE_STATE',
      `私有文件所有者 UID (${stat.uid}) 与当前用户 (${expectedUid}) 不匹配`,
      { path: filePath, uid: stat.uid, expectedUid },
    )
    validatePermissionAssertion('linux-x64', {
      kind: 'posix-mode',
      mode: stat.mode,
      role,
    })
  }
  return stat
}

/**
 * Resolves Union + XDG user directories for Linux x64 (desktop or headless).
 * Never touches system root directories (/usr/share, /etc, /var/lib).
 */
export function resolveLinuxUserDirs({
  env = process.env,
  homeDir,
  displayMode = 'headless',
  create = false,
  expectedUid = process.getuid?.(),
} = {}) {
  const rawHome = homeDir ?? env.HOME ?? homedir()
  const home = assertSafeUserDirPath(rawHome, 'HOME')

  const xdgDataHome = resolveXdgPath(env, 'XDG_DATA_HOME', join(home, '.local', 'share'))
  const xdgConfigHome = resolveXdgPath(env, 'XDG_CONFIG_HOME', join(home, '.config'))
  const xdgStateHome = resolveXdgPath(env, 'XDG_STATE_HOME', join(home, '.local', 'state'))
  const xdgCacheHome = resolveXdgPath(env, 'XDG_CACHE_HOME', join(home, '.cache'))

  const unionStateDir = env.UNI_STATE_DIR
    ? assertSafeUserDirPath(env.UNI_STATE_DIR, 'UNI_STATE_DIR')
    : assertSafeUserDirPath(join(home, '.union'), 'UNI_STATE_DIR')
  const consoleStateDir = env.UNI_CONSOLE_STATE_DIR
    ? assertSafeUserDirPath(env.UNI_CONSOLE_STATE_DIR, 'UNI_CONSOLE_STATE_DIR')
    : assertSafeUserDirPath(join(unionStateDir, 'console'), 'UNI_CONSOLE_STATE_DIR')

  const profile = PLATFORM_ENVIRONMENT_PROFILES[
    displayMode === 'desktop' ? 'linux-x64:desktop' : 'linux-x64:headless'
  ]

  const dirs = {
    displayMode: profile.displayMode,
    home,
    xdgDataHome,
    xdgConfigHome,
    xdgStateHome,
    xdgCacheHome,
    unionStateDir,
    consoleStateDir,
    dataDir: join(consoleStateDir, 'data'),
    packagesDir: join(consoleStateDir, 'packages'),
    recoveryDir: join(consoleStateDir, 'packages', 'recovery'),
    logDir: join(unionStateDir, 'logs'),
    traceDir: join(consoleStateDir, 'trace'),
    workbenchUserDataDir: join(xdgDataHome, 'union'),
    workbenchConfigDir: join(xdgConfigHome, 'union'),
    workbenchStateDir: join(xdgStateHome, 'union'),
    workbenchCacheDir: join(xdgCacheHome, 'union'),
    applicationsDir: join(xdgDataHome, 'applications'),
    desktopEntryDir: profile.displayMode === 'desktop' ? join(xdgDataHome, 'applications') : null,
  }

  if (create) {
    for (const baseDir of [
      dirs.home,
      dirs.xdgDataHome,
      dirs.xdgConfigHome,
      dirs.xdgStateHome,
      dirs.xdgCacheHome,
      dirs.unionStateDir,
      dirs.consoleStateDir,
    ]) {
      const existing = lstatSync(baseDir, { throwIfNoEntry: false })
      if (existing) {
        checkLinux(
          existing.isDirectory() && !existing.isSymbolicLink(),
          'UNSAFE_STATE',
          `用户目录不得为符号链接或非目录: ${baseDir}`,
          { path: baseDir },
        )
      }
    }
    ensureLinuxPrivateDir(dirs.unionStateDir, { expectedUid })
    ensureLinuxPrivateDir(dirs.consoleStateDir, { expectedUid })
    ensureLinuxPrivateDir(dirs.logDir, { expectedUid })
    ensureLinuxPrivateDir(dirs.traceDir, { expectedUid })
    ensureLinuxPrivateDir(dirs.workbenchUserDataDir, { expectedUid })
    ensureLinuxPrivateDir(dirs.workbenchConfigDir, { expectedUid })
    ensureLinuxPrivateDir(dirs.workbenchStateDir, { expectedUid })
    ensureLinuxPrivateDir(dirs.workbenchCacheDir, { expectedUid })
    if (dirs.desktopEntryDir) {
      ensureLinuxPrivateDir(dirs.desktopEntryDir, { expectedUid })
    }
  }

  return Object.freeze(dirs)
}

/**
 * Verifies deterministic XDG/user-dir reuse without creating a second state root
 * and validates 0700/0600 non-root ownership on private state files.
 */
export function verifyLinuxUserDirReuse({ env = process.env, homeDir, displayMode = 'headless' } = {}) {
  const first = resolveLinuxUserDirs({ env, homeDir, displayMode, create: true })
  const second = resolveLinuxUserDirs({ env, homeDir, displayMode, create: true })

  checkLinux(first.consoleStateDir === second.consoleStateDir, 'STATE_ROOT_DRIFT', '多次解析得到不同 consoleStateDir')
  checkLinux(
    first.workbenchUserDataDir === second.workbenchUserDataDir,
    'STATE_ROOT_DRIFT',
    '多次解析得到不同 workbenchUserDataDir',
  )
  checkLinux(first.workbenchCacheDir === second.workbenchCacheDir, 'STATE_ROOT_DRIFT', '多次解析得到不同 workbenchCacheDir')

  // Write a private marker into XDG state dir via atomic wx and read it back via second resolution.
  const markerPath = join(first.workbenchStateDir, 'user-dir-reuse.json')
  const markerPayload = {
    schemaVersion: 1,
    consoleStateDir: first.consoleStateDir,
    workbenchUserDataDir: first.workbenchUserDataDir,
    nonce: randomUUID(),
  }
  const tmpPath = join(first.workbenchStateDir, `.tmp-${process.pid}-${randomUUID()}`)
  writeFileSync(tmpPath, JSON.stringify(markerPayload), { flag: 'wx', mode: 0o600 })
  try {
    const existingStat = lstatSync(markerPath, { throwIfNoEntry: false })
    if (existingStat) unlinkSync(markerPath)
    writeFileSync(markerPath, readFileSync(tmpPath), { flag: 'wx', mode: 0o600 })
  } finally {
    try {
      unlinkSync(tmpPath)
    } catch {
      /* ignore */
    }
  }
  assertLinuxPrivateFile(markerPath, { role: 'private-file' })
  const readBack = JSON.parse(readFileSync(join(second.workbenchStateDir, 'user-dir-reuse.json'), 'utf8'))
  checkLinux(readBack.nonce === markerPayload.nonce, 'STATE_ROOT_DRIFT', 'XDG 用户目录复用读写校验失败')

  return {
    reused: true,
    consoleStateDir: second.consoleStateDir,
    workbenchUserDataDir: second.workbenchUserDataDir,
    workbenchConfigDir: second.workbenchConfigDir,
    workbenchStateDir: second.workbenchStateDir,
    workbenchCacheDir: second.workbenchCacheDir,
    desktopEntryDir: second.desktopEntryDir,
  }
}
