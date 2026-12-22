import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  validatePermissionAssertion,
  validatePlatformPath,
} from '../../../../packages/platform-contracts/dist/platformMatrix.js'
import { checkLinux, failLinux } from './errors.mjs'
import { detectLinuxDisplayEnvironment, findExecutableInPath } from './runtime.mjs'
import { assertLinuxPrivateFile, assertNonRootUserPath, ensureLinuxPrivateDir } from './xdg.mjs'

const sha256Hex = buf => createHash('sha256').update(buf).digest('hex')

/**
 * Escapes an Exec argument per Freedesktop Desktop Entry Spec.
 */
export function quoteDesktopExecArg(arg) {
  checkLinux(typeof arg === 'string' && !arg.includes('\0') && !/[\r\n]/.test(arg), 'INVALID_DESKTOP_ENTRY', 'Exec 参数包含非法控制字符')
  if (!/[\s"'\\$`><~|&;*?#()[\]{}]/.test(arg)) {
    return arg
  }
  const escaped = arg
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('$', '\\$')
    .replaceAll('`', '\\`')
  return `"${escaped}"`
}

/**
 * Tokenizes a Freedesktop Exec line supporting double-quoted arguments and backslash escapes.
 */
export function parseDesktopExecLine(execValue) {
  checkLinux(typeof execValue === 'string' && execValue.trim().length > 0, 'INVALID_DESKTOP_ENTRY', 'Exec 不能为空')
  checkLinux(!/[\r\n\0]/.test(execValue), 'INVALID_DESKTOP_ENTRY', 'Exec 不得包含换行或 NUL')

  const tokens = []
  let current = ''
  let inQuotes = false
  let hasToken = false

  for (let i = 0; i < execValue.length; i++) {
    const ch = execValue[i]
    if (inQuotes) {
      if (ch === '\\') {
        checkLinux(i + 1 < execValue.length, 'INVALID_DESKTOP_ENTRY', 'Exec 转义序列未闭合')
        current += execValue[++i]
      } else if (ch === '"') {
        inQuotes = false
      } else {
        current += ch
      }
      hasToken = true
    } else if (ch === '"') {
      inQuotes = true
      hasToken = true
    } else if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
    } else {
      checkLinux(!/[;&|`$<>]/.test(ch), 'INVALID_DESKTOP_ENTRY', `Exec 不允许未加引号的 Shell 元字符: ${ch}`)
      current += ch
      hasToken = true
    }
  }
  checkLinux(!inQuotes, 'INVALID_DESKTOP_ENTRY', 'Exec 引号未闭合')
  if (hasToken) tokens.push(current)
  checkLinux(tokens.length > 0, 'INVALID_DESKTOP_ENTRY', 'Exec 缺少可执行命令')
  return tokens
}

function assertSingleLineIniValue(value, key) {
  checkLinux(
    typeof value === 'string' && value.trim().length > 0 && !/[\r\n\0]/.test(value),
    'INVALID_DESKTOP_ENTRY',
    `${key} 必须为非空单行字符串`,
    { key },
  )
  return value.trim()
}

export function buildDesktopEntryContent({
  name,
  comment = 'Union 2.1 Desktop Launcher',
  execPath,
  execArgs = [],
  tryExec,
  icon,
  terminal = false,
  categories = 'Development;Utility;',
  mimeTypes = [],
  startupNotify = true,
  extraEntries = {},
} = {}) {
  const safeName = assertSingleLineIniValue(name, 'Name')
  const safeComment = assertSingleLineIniValue(comment, 'Comment')
  const safeExecPath = assertSingleLineIniValue(execPath, 'Exec')
  checkLinux(isAbsolute(safeExecPath), 'INVALID_DESKTOP_ENTRY', 'Exec 主可执行路径必须为绝对路径', { execPath: safeExecPath })
  validatePlatformPath('linux-x64', safeExecPath, { kind: 'user-path' })

  const safeTryExec = tryExec ? assertSingleLineIniValue(tryExec, 'TryExec') : safeExecPath
  checkLinux(isAbsolute(safeTryExec), 'INVALID_DESKTOP_ENTRY', 'TryExec 必须为绝对路径', { tryExec: safeTryExec })

  const execTokens = [safeExecPath, ...execArgs.map(a => String(a))]
  const execLine = execTokens.map(quoteDesktopExecArg).join(' ')

  const lines = [
    '[Desktop Entry]',
    'Version=1.0',
    'Type=Application',
    `Name=${safeName}`,
    `Comment=${safeComment}`,
    `TryExec=${safeTryExec}`,
    `Exec=${execLine}`,
    `Terminal=${terminal ? 'true' : 'false'}`,
    `StartupNotify=${startupNotify ? 'true' : 'false'}`,
    `Categories=${assertSingleLineIniValue(categories, 'Categories')}`,
  ]

  if (icon) {
    lines.push(`Icon=${assertSingleLineIniValue(icon, 'Icon')}`)
  }
  if (mimeTypes.length > 0) {
    const cleaned = mimeTypes.map(m => assertSingleLineIniValue(m, 'MimeType'))
    lines.push(`MimeType=${cleaned.join(';')};`)
  }
  for (const [k, v] of Object.entries(extraEntries)) {
    checkLinux(/^X-[A-Za-z0-9-]+$/.test(k), 'INVALID_DESKTOP_ENTRY', `自定义键必须以 X- 开头: ${k}`)
    lines.push(`${k}=${assertSingleLineIniValue(String(v), k)}`)
  }

  return lines.join('\n') + '\n'
}

export function parseDesktopEntryContent(content) {
  checkLinux(typeof content === 'string' && content.trim().length > 0 && !content.includes('\0'), 'INVALID_DESKTOP_ENTRY', '桌面入口内容为空或含 NUL')
  const rawLines = content.split(/\r?\n/)
  let inDesktopEntry = false
  let foundGroup = false
  const entries = Object.create(null)

  for (const rawLine of rawLines) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('[') && line.endsWith(']')) {
      const group = line.slice(1, -1)
      if (group === 'Desktop Entry') {
        checkLinux(!foundGroup, 'INVALID_DESKTOP_ENTRY', '重复的 [Desktop Entry] 段落')
        foundGroup = true
        inDesktopEntry = true
      } else {
        inDesktopEntry = false
      }
      continue
    }
    checkLinux(foundGroup, 'INVALID_DESKTOP_ENTRY', '缺少 [Desktop Entry] 头')
    if (!inDesktopEntry) continue
    const eq = line.indexOf('=')
    checkLinux(eq > 0, 'INVALID_DESKTOP_ENTRY', `无效的 INI 行: ${line}`)
    const key = line.slice(0, eq).trim()
    const val = line.slice(eq + 1)
    checkLinux(!(key in entries), 'INVALID_DESKTOP_ENTRY', `重复的桌面入口键: ${key}`)
    entries[key] = val
  }

  checkLinux(foundGroup, 'INVALID_DESKTOP_ENTRY', '缺少 [Desktop Entry] 段落')
  return entries
}

export function validateDesktopEntry({
  filePath,
  content,
  requirePrivatePermissions = true,
  expectedUid = process.getuid?.(),
  checkExecutableTarget = true,
  runSystemValidate = false,
  env = process.env,
} = {}) {
  let rawContent = content
  let fileStat = null
  let dirStat = null

  if (filePath) {
    assertNonRootUserPath(filePath, 'desktopEntry')
    fileStat = assertLinuxPrivateFile(filePath, { expectedUid, role: 'private-file' })
    checkLinux(Boolean(fileStat), 'ENOENT', `桌面入口文件不存在: ${filePath}`, { filePath })
    if (requirePrivatePermissions && process.platform !== 'win32') {
      const perms = fileStat.mode & 0o777
      checkLinux((perms & 0o077) === 0 && (perms & 0o600) === 0o600, 'INSECURE_PERMISSIONS', `桌面入口权限必须为非 root 私有 0600，当前为 0${perms.toString(8)}`, {
        filePath,
        mode: perms,
      })
    }
    const parentDir = dirname(filePath)
    dirStat = lstatSync(parentDir)
    checkLinux(dirStat.isDirectory() && !dirStat.isSymbolicLink(), 'UNSAFE_STATE', `桌面入口目录不得为符号链接: ${parentDir}`)
    if (requirePrivatePermissions && process.platform !== 'win32') {
      validatePermissionAssertion('linux-x64', { kind: 'posix-mode', mode: dirStat.mode, role: 'private-dir' })
    }
    rawContent ??= readFileSync(filePath, 'utf8')
  }

  const entries = parseDesktopEntryContent(rawContent)
  checkLinux(entries.Type === 'Application', 'INVALID_DESKTOP_ENTRY', 'Type 必须为 Application')
  checkLinux(typeof entries.Name === 'string' && entries.Name.trim().length > 0, 'INVALID_DESKTOP_ENTRY', '缺少 Name')
  const execTokens = parseDesktopExecLine(entries.Exec)
  const execTarget = entries.TryExec || execTokens[0]
  checkLinux(isAbsolute(execTarget), 'INVALID_DESKTOP_ENTRY', `Exec 目标必须为绝对路径: ${execTarget}`)

  if (checkExecutableTarget) {
    const targetStat = lstatSync(execTarget, { throwIfNoEntry: false })
    checkLinux(Boolean(targetStat), 'MISSING_EXECUTABLE', `Exec 目标不存在: ${execTarget}`, { execTarget })
    checkLinux(targetStat.isFile() && !targetStat.isSymbolicLink(), 'UNSAFE_STATE', `Exec 目标必须为普通文件且非符号链接: ${execTarget}`)
    if (process.platform !== 'win32') {
      validatePermissionAssertion('linux-x64', {
        kind: 'posix-mode',
        mode: targetStat.mode,
        role: 'executable',
      })
    }
  }

  let desktopFileValidate = { available: false, ran: false, status: 'not_applicable' }
  if (runSystemValidate && filePath) {
    const validatorBin = findExecutableInPath('desktop-file-validate', env)
    if (validatorBin) {
      execFileSync(validatorBin, [filePath], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
      desktopFileValidate = { available: true, ran: true, status: 'passed' }
    }
  }

  return {
    valid: true,
    entries,
    execTarget,
    execTokens,
    permissions: fileStat ? fileStat.mode & 0o777 : null,
    dirPermissions: dirStat ? dirStat.mode & 0o777 : null,
    desktopFileValidate,
  }
}

function writeAtomicPrivateFile(filePath, content, mode) {
  const dir = dirname(filePath)
  const temp = join(dir, `.tmp-${process.pid}-${randomUUID()}`)
  writeFileSync(temp, content, { flag: 'wx', mode })
  try {
    renameSync(temp, filePath)
  } catch (error) {
    try {
      unlinkSync(temp)
    } catch {
      /* ignore */
    }
    throw error
  }
}

/**
 * Installs a non-root .desktop entry (0700 dir / 0600 .desktop / 0700 launcher)
 * and records an optional rollback journal if `backupDir` is provided.
 */
export function installDesktopEntry({
  dirs,
  id,
  name,
  comment,
  execPath,
  execArgs = [],
  categories = 'Development;Utility;',
  mimeTypes = [],
  extraEntries = {},
  launcherScriptPath,
  launcherScriptBody,
  backupDir,
  expectedUid = process.getuid?.(),
} = {}) {
  checkLinux(typeof id === 'string' && /^[a-z0-9._-]+$/i.test(id), 'INVALID_DESKTOP_ENTRY', `无效的桌面入口 ID: ${id}`)
  const targetDir = dirs.applicationsDir ?? dirs.desktopEntryDir
  checkLinux(Boolean(targetDir), 'INVALID_XDG_DIR', '缺少用户桌面入口目录')

  ensureLinuxPrivateDir(targetDir, { expectedUid })
  const desktopFilePath = join(targetDir, `${id}.desktop`)
  assertNonRootUserPath(desktopFilePath, 'desktopFilePath')

  const journalEntries = []
  const resolvedBackupDir = backupDir ? ensureLinuxPrivateDir(backupDir, { expectedUid }) : null

  const snapshotBefore = filePath => {
    if (!resolvedBackupDir) return
    const stat = lstatSync(filePath, { throwIfNoEntry: false })
    if (!stat) {
      journalEntries.push({ path: filePath, existed: false, backupFile: null, sha256: null })
      return
    }
    checkLinux(stat.isFile() && !stat.isSymbolicLink(), 'UNSAFE_STATE', `拒绝覆盖符号链接或非常规文件: ${filePath}`)
    const bytes = readFileSync(filePath)
    const backupName = `${journalEntries.length}-${randomUUID()}.bak`
    const backupPath = join(resolvedBackupDir, backupName)
    copyFileSync(filePath, backupPath)
    journalEntries.push({
      path: filePath,
      existed: true,
      mode: stat.mode & 0o777,
      backupFile: backupName,
      sha256: sha256Hex(bytes),
    })
  }

  let effectiveExec = execPath
  if (launcherScriptPath && launcherScriptBody !== undefined) {
    assertNonRootUserPath(launcherScriptPath, 'launcherScriptPath')
    ensureLinuxPrivateDir(dirname(launcherScriptPath), { expectedUid })
    snapshotBefore(launcherScriptPath)
    writeAtomicPrivateFile(launcherScriptPath, launcherScriptBody, 0o700)
    effectiveExec = launcherScriptPath
  }

  const desktopContent = buildDesktopEntryContent({
    name,
    comment,
    execPath: effectiveExec,
    execArgs,
    tryExec: effectiveExec,
    categories,
    mimeTypes,
    extraEntries,
  })

  snapshotBefore(desktopFilePath)
  writeAtomicPrivateFile(desktopFilePath, desktopContent, 0o600)

  const validation = validateDesktopEntry({
    filePath: desktopFilePath,
    requirePrivatePermissions: true,
    expectedUid,
    checkExecutableTarget: true,
  })

  let rollbackManifestPath = null
  if (resolvedBackupDir) {
    rollbackManifestPath = join(resolvedBackupDir, 'desktop-rollback.json')
    writeAtomicPrivateFile(
      rollbackManifestPath,
      JSON.stringify({ schemaVersion: 1, entries: journalEntries }, null, 2),
      0o600,
    )
  }

  return {
    desktopFilePath,
    launcherScriptPath: launcherScriptPath ?? null,
    rollbackManifestPath,
    validation,
  }
}

export function rollbackDesktopInstall({ manifestPath, expectedUid = process.getuid?.() } = {}) {
  assertLinuxPrivateFile(manifestPath, { expectedUid, role: 'private-file' })
  const manifestDir = dirname(manifestPath)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  checkLinux(manifest?.schemaVersion === 1 && Array.isArray(manifest.entries), 'INVALID_ROLLBACK', '无效的桌面回退清单')

  const restored = []
  const removed = []
  for (const entry of manifest.entries) {
    assertNonRootUserPath(entry.path, 'rollbackPath')
    if (entry.existed) {
      const backupFile = join(manifestDir, entry.backupFile)
      assertLinuxPrivateFile(backupFile, { expectedUid, role: 'private-file' })
      const bytes = readFileSync(backupFile)
      checkLinux(sha256Hex(bytes) === entry.sha256, 'BACKUP_MISMATCH', `备份摘要不匹配: ${entry.path}`)
      writeAtomicPrivateFile(entry.path, bytes, entry.mode ?? 0o600)
      restored.push(entry.path)
    } else if (existsSync(entry.path)) {
      const stat = lstatSync(entry.path)
      checkLinux(stat.isFile() && !stat.isSymbolicLink(), 'UNSAFE_STATE', `回退拒绝删除非常规文件: ${entry.path}`)
      unlinkSync(entry.path)
      removed.push(entry.path)
    }
  }
  return { rolledBack: true, restored, removed }
}

/**
 * Opens a loopback URL via xdg-open on Linux desktop, falling back cleanly
 * to returning/printing loopback JSON/URL in headless mode or when xdg-open fails.
 */
export async function openDesktopUrl({
  url,
  env = process.env,
  xdgOpenCommand = 'xdg-open',
  timeoutMs = 5000,
} = {}) {
  checkLinux(typeof url === 'string' && /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+/.test(url), 'INVALID_URL', '仅允许打开本机回环 URL')
  const displayEnv = detectLinuxDisplayEnvironment(env)
  if (displayEnv.displayMode !== 'desktop') {
    return {
      opened: false,
      displayMode: 'headless',
      fallback: 'print-loopback-json-url',
      reason: 'NO_DISPLAY',
      url,
    }
  }

  const binPath = findExecutableInPath(xdgOpenCommand, env)
  if (!binPath) {
    return {
      opened: false,
      displayMode: 'desktop',
      fallback: 'print-loopback-json-url',
      reason: 'XDG_OPEN_MISSING',
      url,
    }
  }

  return await new Promise(resolveOpen => {
    execFile(binPath, [url], { env, timeout: timeoutMs }, (error, stdout, stderr) => {
      if (error) {
        resolveOpen({
          opened: false,
          displayMode: 'desktop',
          fallback: 'print-loopback-json-url',
          reason: error.code === 'ENOENT' ? 'XDG_OPEN_MISSING' : 'OPEN_COMMAND_FAILED',
          exitCode: typeof error.code === 'number' ? error.code : 1,
          stderr: String(stderr || '').trim() || undefined,
          url,
        })
        return
      }
      resolveOpen({
        opened: true,
        displayMode: 'desktop',
        command: binPath,
        stdout: String(stdout || '').trim() || undefined,
        url,
      })
    })
  })
}
