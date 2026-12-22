import { join } from 'node:path'
import {
  PlatformContractError,
  getEnvironmentProfile,
  validatePlatformPath,
} from '../../../../packages/platform-contracts/dist/platformMatrix.js'

export const WINDOWS_PLATFORM_ID = 'windows-x64'
export const WINDOWS_ENVIRONMENT_ID = 'windows-x64:desktop'
export const WINDOWS_LEGACY_MAX_PATH = 260
export const WINDOWS_LEGACY_MAX_DIR_PATH = 248
export const WINDOWS_NTFS_MAX_PATH = 32767
export const WINDOWS_RESERVED_DEVICE_RE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i
export const WINDOWS_ILLEGAL_SEGMENT_CHARS_RE = /[<>:"|?*]/

export class WindowsPathError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'WindowsPathError'
    this.code = code
    this.details = Object.freeze({ ...details })
  }
}

function splitWindowsDriveOrUnc(rawPath) {
  const slashNormalized = rawPath.replaceAll('/', '\\')
  if (slashNormalized.startsWith('\\\\?\\UNC\\')) {
    const rest = slashNormalized.slice(8)
    const parts = rest.split('\\')
    const server = parts.shift() ?? ''
    const share = parts.shift() ?? ''
    return {
      extended: true,
      kind: 'unc',
      prefix: `\\\\?\\UNC\\${server}\\${share}`,
      segments: parts.filter(Boolean),
    }
  }
  if (slashNormalized.startsWith('\\\\?\\')) {
    const rest = slashNormalized.slice(4)
    const match = /^([a-zA-Z]:)\\?(.*)$/.exec(rest)
    if (match) {
      return {
        extended: true,
        kind: 'drive',
        prefix: `\\\\?\\${match[1].toUpperCase()}`,
        segments: match[2].split('\\').filter(Boolean),
      }
    }
  }
  if (slashNormalized.startsWith('\\\\')) {
    const rest = slashNormalized.slice(2)
    const parts = rest.split('\\')
    const server = parts.shift() ?? ''
    const share = parts.shift() ?? ''
    return {
      extended: false,
      kind: 'unc',
      prefix: `\\\\${server}\\${share}`,
      segments: parts.filter(Boolean),
    }
  }
  const driveMatch = /^([a-zA-Z]:)(?:\\(.*))?$/.exec(slashNormalized)
  if (driveMatch) {
    return {
      extended: false,
      kind: 'drive',
      prefix: driveMatch[1].toUpperCase(),
      segments: (driveMatch[2] ?? '').split('\\').filter(Boolean),
    }
  }
  return {
    extended: false,
    kind: 'relative',
    prefix: '',
    segments: slashNormalized.split('\\').filter(Boolean),
  }
}

/**
 * Validates a Windows path against Union 2.1 platform contracts plus NTFS/Win32 rules:
 * - Supports spaces and non-ASCII (e.g., Chinese) characters with NFC normalization
 * - Rejects reserved device names (CON, PRN, AUX, NUL, COM0-9, LPT0-9), trailing dots/spaces,
 *   illegal NTFS characters (<>:"|?*), NUL bytes, control chars, and invalid UTF-16 surrogates
 * - Enforces case-insensitive collision detection against `existingPaths`
 * - Enforces legacy Win32 MAX_PATH (260) unless `\\?\` extended-length prefix or `longPathsEnabled` is set
 */
export function validateWindowsPath(rawPath, options = {}) {
  const {
    kind = 'user-path',
    existingPaths = [],
    longPathsEnabled = false,
  } = options

  validatePlatformPath(WINDOWS_PLATFORM_ID, rawPath, {
    kind,
    existingPaths: [],
  })

  const parsed = splitWindowsDriveOrUnc(rawPath)
  if ((parsed.kind === 'unc') && (!parsed.prefix || parsed.prefix.endsWith('\\'))) {
    throw new WindowsPathError('INVALID_PATH', 'UNC 路径必须包含有效的服务器与共享名', { path: rawPath })
  }

  for (const seg of parsed.segments) {
    if (WINDOWS_ILLEGAL_SEGMENT_CHARS_RE.test(seg)) {
      throw new WindowsPathError('INVALID_PATH', `路径段包含 Windows 非法字符: ${seg}`, { path: rawPath, segment: seg })
    }
    if (seg.endsWith('.') || seg.endsWith(' ')) {
      throw new WindowsPathError('INVALID_PATH', `Windows 路径段不得以点号或空格结尾: ${seg}`, {
        path: rawPath,
        segment: seg,
      })
    }
    if (WINDOWS_RESERVED_DEVICE_RE.test(seg)) {
      throw new WindowsPathError('INVALID_PATH', `路径包含 Windows 保留设备名: ${seg}`, {
        path: rawPath,
        segment: seg,
      })
    }
  }

  const normalized = normalizeWindowsPathForComparison(rawPath)
  for (const existing of existingPaths) {
    if (typeof existing !== 'string') continue
    if (normalizeWindowsPathForComparison(existing) === normalized) {
      throw new PlatformContractError('CASE_COLLISION', 'path', '路径在 Windows 大小写不敏感文件系统上存在碰撞', {
        platformId: WINDOWS_PLATFORM_ID,
      })
    }
  }

  const lengthCheck = checkWindowsPathLength(rawPath, {
    kind: kind === 'relative-artifact' ? 'artifact' : 'file',
    longPathsEnabled,
  })
  if (!lengthCheck.ok) {
    throw new WindowsPathError(lengthCheck.code, lengthCheck.message, {
      path: rawPath,
      length: lengthCheck.length,
      limit: lengthCheck.limit,
    })
  }

  return rawPath.normalize('NFC')
}

export function normalizeWindowsPathForComparison(rawPath) {
  if (typeof rawPath !== 'string') return ''
  const nfc = rawPath.normalize('NFC').replaceAll('/', '\\')
  const stripped = nfc.startsWith('\\\\?\\UNC\\')
    ? `\\\\${nfc.slice(8)}`
    : nfc.startsWith('\\\\?\\')
      ? nfc.slice(4)
      : nfc
  return stripped.replace(/\\+$/, '').toLowerCase()
}

export function checkWindowsPathLength(rawPath, { kind = 'file', longPathsEnabled = false } = {}) {
  const length = typeof rawPath === 'string' ? rawPath.length : 0
  if (length > WINDOWS_NTFS_MAX_PATH) {
    return {
      ok: false,
      code: 'PATH_EXCEEDS_NTFS_MAX',
      length,
      limit: WINDOWS_NTFS_MAX_PATH,
      message: `路径长度 (${length}) 超出 NTFS 32,767 UTF-16 字符上限`,
    }
  }
  if (kind === 'artifact') {
    const maxRel = getEnvironmentProfile(WINDOWS_ENVIRONMENT_ID).pathContract.maxRelativeArtifactPathLength
    if (length > maxRel) {
      return {
        ok: false,
        code: 'INVALID_PATH',
        length,
        limit: maxRel,
        message: `相对制品路径长度 (${length}) 超出 ${maxRel} 字符上限`,
      }
    }
    return { ok: true, length, limit: maxRel, extended: false }
  }

  const limit = kind === 'dir' ? WINDOWS_LEGACY_MAX_DIR_PATH : WINDOWS_LEGACY_MAX_PATH - 1
  const hasExtendedPrefix = rawPath.startsWith('\\\\?\\')
  if (length > limit && !hasExtendedPrefix && !longPathsEnabled) {
    return {
      ok: false,
      code: 'PATH_TOO_LONG_WITHOUT_EXTENDED_PREFIX',
      length,
      limit,
      message: `路径长度 (${length}) 超过传统 Win32 上限 (${limit}) 且未启用 LongPathsEnabled 或 \\\\?\\ 扩展前缀`,
    }
  }
  return {
    ok: true,
    length,
    limit: hasExtendedPrefix || longPathsEnabled ? WINDOWS_NTFS_MAX_PATH : limit,
    extended: hasExtendedPrefix,
  }
}

export function toExtendedLengthWindowsPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new WindowsPathError('INVALID_PATH', '路径不能为空')
  }
  const slashNormalized = rawPath.normalize('NFC').replaceAll('/', '\\')
  if (slashNormalized.includes('..')) {
    throw new WindowsPathError('INVALID_PATH', '转换为 \\\\?\\ 扩展路径前不允许包含 .. 段，因为 Win32 会跳过归一化', {
      path: rawPath,
    })
  }
  if (slashNormalized.startsWith('\\\\?\\')) {
    return slashNormalized
  }
  if (slashNormalized.startsWith('\\\\')) {
    return `\\\\?\\UNC\\${slashNormalized.slice(2)}`
  }
  if (/^[a-zA-Z]:\\/.test(slashNormalized)) {
    return `\\\\?\\${slashNormalized[0].toUpperCase()}${slashNormalized.slice(1)}`
  }
  throw new WindowsPathError('INVALID_PATH', '仅绝对盘符路径或 UNC 路径可转换为 \\\\?\\ 扩展长路径', {
    path: rawPath,
  })
}

export function assertCaseInsensitiveUniquePaths(paths) {
  const seen = new Map()
  for (const item of paths) {
    validateWindowsPath(item, { kind: 'relative-artifact' })
    const key = normalizeWindowsPathForComparison(item)
    if (seen.has(key)) {
      throw new PlatformContractError('CASE_COLLISION', 'path', `检测到大小写冲突路径: ${seen.get(key)} vs ${item}`, {
        platformId: WINDOWS_PLATFORM_ID,
      })
    }
    seen.set(key, item)
  }
  return true
}

export function resolveWindowsDirectories(env = process.env) {
  const userProfile = env.USERPROFILE || env.HOME || 'C:\\Users\\UnionUser'
  const localAppData = env.LOCALAPPDATA || join(userProfile, 'AppData', 'Local')
  const appData = env.APPDATA || join(userProfile, 'AppData', 'Roaming')
  const unionStateDir = env.UNI_STATE_DIR || join(userProfile, '.union')
  const consoleStateDir = env.UNI_CONSOLE_STATE_DIR || join(unionStateDir, 'console')
  const tempDir = env.TEMP || env.TMP || join(localAppData, 'Temp')

  return Object.freeze({
    unionStateDir,
    consoleStateDir,
    dataDir: join(consoleStateDir, 'data'),
    packagesDir: join(consoleStateDir, 'packages'),
    recoveryDir: join(consoleStateDir, 'packages', 'recovery'),
    logDir: join(unionStateDir, 'logs'),
    traceDir: join(consoleStateDir, 'trace'),
    workbenchUserDataDir: join(localAppData, 'Union'),
    desktopEntryDir: join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    tempDir,
  })
}
