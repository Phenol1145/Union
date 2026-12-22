import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve, win32 } from 'node:path'
import { promisify } from 'node:util'
import {
  PlatformContractError,
  validatePermissionAssertion,
} from '../../../../packages/platform-contracts/dist/platformMatrix.js'
import { WINDOWS_PLATFORM_ID, validateWindowsPath } from './paths.mjs'

const execFileAsync = promisify(execFile)

export class WindowsAclError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'WindowsAclError'
    this.code = code
    this.details = Object.freeze({ ...details })
  }
}

export function parseWhoamiCsvOutput(stdout) {
  const line = String(stdout ?? '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .find(Boolean)
  if (!line) {
    throw new WindowsAclError('IDENTITY_UNAVAILABLE', '无法解析 whoami /user 输出')
  }
  const match = /^"([^"]+)","([^"]+)"$/.exec(line)
  if (!match) {
    throw new WindowsAclError('IDENTITY_UNAVAILABLE', `无法识别的 whoami 输出格式: ${line}`)
  }
  return {
    account: match[1].trim(),
    sid: match[2].trim(),
  }
}

// Git for Windows also ships a POSIX whoami.exe. Never resolve ACL tools
// through PATH when the extension host or a CI step was started by Git Bash.
function systemTool(name, platform, root = process.env.SystemRoot || process.env.windir) {
  if (platform !== 'win32') return win32.basename(name)
  if (!root || !/^[a-z]:[\\/]/i.test(root)) {
    throw new WindowsAclError('IDENTITY_UNAVAILABLE', 'Windows 系统目录不可用')
  }
  return win32.join(root, 'System32', name)
}

export async function getCurrentWindowsIdentity({
  platform = process.platform,
  execFileImpl = execFileAsync,
  mockIdentity,
  systemRoot,
} = {}) {
  if (mockIdentity) {
    return {
      account: mockIdentity.account,
      sid: mockIdentity.sid,
      executionMode: 'mocked-non-windows',
    }
  }
  if (platform !== 'win32') {
    throw new WindowsAclError(
      'NATIVE_WINDOWS_REQUIRED',
      `当前宿主为 ${platform}，真实 Windows SID 查询需要 win32 宿主或显式提供 mockIdentity`,
      { platform },
    )
  }
  const { stdout } = await execFileImpl(systemTool('whoami.exe', platform, systemRoot), ['/user', '/fo', 'csv', '/nh'], { windowsHide: true })
  return {
    ...parseWhoamiCsvOutput(stdout),
    executionMode: 'native-win32',
  }
}

function normalizePrincipal(raw) {
  return String(raw ?? '').trim().replace(/^\*/, '').toLowerCase()
}

function isSamePrincipal(principal, { currentUserSid, currentAccount }) {
  const norm = normalizePrincipal(principal)
  if (!norm) return false
  if (currentUserSid && norm === normalizePrincipal(currentUserSid)) return true
  if (currentAccount) {
    const normAccount = normalizePrincipal(currentAccount)
    if (norm === normAccount) return true
    const shortAccount = normAccount.includes('\\') ? normAccount.split('\\').pop() : normAccount
    const shortPrincipal = norm.includes('\\') ? norm.split('\\').pop() : norm
    if (shortAccount && shortPrincipal === shortAccount && !norm.includes('\\')) return true
  }
  return false
}

/**
 * Parses `icacls <path>` stdout into structured ACE entries and inheritance/foreign principal counts.
 */
export function parseIcaclsOutput(stdout, { targetPath, currentUserSid, currentAccount } = {}) {
  const rawLines = String(stdout ?? '').split(/\r?\n/)
  const aceEntries = []
  const escapedTarget = targetPath ? targetPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : null
  const prefixRegex = escapedTarget ? new RegExp(`^${escapedTarget}\\s+(.+)$`, 'i') : null

  for (const rawLine of rawLines) {
    const line = rawLine.trimEnd()
    if (!line.trim()) continue
    if (/^Successfully processed\b/i.test(line.trim())) continue

    let aceText = null
    if (prefixRegex) {
      const m = prefixRegex.exec(line)
      if (m) aceText = m[1].trim()
    }
    if (!aceText && /^\s+/.test(rawLine)) {
      aceText = line.trim()
    }
    if (!aceText && aceEntries.length === 0) {
      // Fallback: "<path> <principal>:<flags>" when path casing/format differs
      const splitMatch = /^.+?\s+([^:\s][^:]*:.*)$/.exec(line)
      if (splitMatch) aceText = splitMatch[1].trim()
    }
    if (!aceText) continue

    const colonIdx = aceText.indexOf(':')
    if (colonIdx <= 0) continue
    const principal = aceText.slice(0, colonIdx).trim()
    const permsRaw = aceText.slice(colonIdx + 1).trim()
    const flags = [...permsRaw.matchAll(/\(([^)]+)\)/g)].map(m => m[1])
    const inherited = flags.includes('I')
    const denied = flags.includes('DENY') || flags.includes('N')
    aceEntries.push({
      principal,
      rawFlags: permsRaw,
      flags,
      inherited,
      denied,
    })
  }

  if (aceEntries.length === 0) {
    throw new WindowsAclError('ACL_PARSE_ERROR', 'icacls 输出未包含任何可解析的 ACE 条目', { targetPath })
  }

  const inheritanceDisabled = aceEntries.every(ace => !ace.inherited)
  const foreignPrincipals = aceEntries.filter(
    ace => !ace.denied && !isSamePrincipal(ace.principal, { currentUserSid, currentAccount }),
  )
  const currentUserHasAce = aceEntries.some(
    ace => !ace.denied && isSamePrincipal(ace.principal, { currentUserSid, currentAccount }),
  )

  return {
    aceEntries,
    inheritanceDisabled,
    currentUserHasAce,
    foreignPrincipals,
    foreignPrincipalsCount: foreignPrincipals.length,
  }
}

export function buildIcaclsLockdownArgs(targetPath, principal, { isDirectory = false, removePrincipals = [] } = {}) {
  if (!principal || typeof principal !== 'string') {
    throw new WindowsAclError('INVALID_PRINCIPAL', '必须提供有效当前用户 SID 或账户名')
  }
  const grantSpec = isDirectory ? `${principal}:(OI)(CI)F` : `${principal}:F`
  const args = [targetPath, '/inheritance:r', '/grant:r', grantSpec]
  for (const foreign of removePrincipals) {
    if (foreign && !isSamePrincipal(foreign, { currentUserSid: principal, currentAccount: principal })) {
      args.push('/remove', foreign)
    }
  }
  return args
}

export async function inspectWindowsAcl(targetPath, {
  platform = process.platform,
  execFileImpl = execFileAsync,
  identity,
  ownerMatchesCurrentUser,
} = {}) {
  const resolvedIdentity = identity ?? await getCurrentWindowsIdentity({ platform, execFileImpl })
  if (platform !== 'win32' && execFileImpl === execFileAsync) {
    throw new WindowsAclError(
      'NATIVE_WINDOWS_REQUIRED',
      `当前宿主为 ${platform}，真实 icacls 校验需要 win32 宿主或显式注入 mock execFileImpl`,
      { platform },
    )
  }
  // Avoid parsing an absolute directory printed in the system's OEM code page.
  const native = platform === 'win32' && execFileImpl === execFileAsync
  const displayPath = native ? basename(targetPath) : targetPath
  const { stdout } = await execFileImpl(systemTool('icacls.exe', platform), [displayPath], {
    windowsHide: true, ...(native ? { cwd: dirname(targetPath) } : {}),
  })
  const parsed = parseIcaclsOutput(stdout, {
    targetPath: displayPath,
    currentUserSid: resolvedIdentity.sid,
    currentAccount: resolvedIdentity.account,
  })

  let ownerOk = ownerMatchesCurrentUser
  if (ownerOk === undefined) {
    if (platform === 'win32') {
      const psCmd = `(Get-Acl -LiteralPath '${targetPath.replaceAll("'", "''")}').Owner`
      const ownerRes = await execFileImpl(
        systemTool('WindowsPowerShell/v1.0/powershell.exe', platform),
        ['-NoProfile', '-NonInteractive', '-Command', psCmd],
        { windowsHide: true },
      )
      const ownerStr = String(ownerRes.stdout ?? '').trim()
      ownerOk = isSamePrincipal(ownerStr, {
        currentUserSid: resolvedIdentity.sid,
        currentAccount: resolvedIdentity.account,
      })
    } else {
      ownerOk = parsed.currentUserHasAce
    }
  }

  return {
    targetPath,
    executionMode: platform === 'win32' ? 'native-win32' : 'mocked-non-windows',
    identity: resolvedIdentity,
    ownerMatchesCurrentUser: Boolean(ownerOk),
    ...parsed,
  }
}

export function assertWindowsAclCompliant(aclReport) {
  if (!aclReport || typeof aclReport !== 'object') {
    throw new WindowsAclError('INVALID_ACL_REPORT', '无效的 ACL 检查报告')
  }
  if (!aclReport.currentUserHasAce) {
    throw new PlatformContractError(
      'INSECURE_PERMISSIONS',
      'permission.currentUserHasAce',
      '当前用户未拥有私有路径访问控制条目',
      { platformId: WINDOWS_PLATFORM_ID },
    )
  }
  return validatePermissionAssertion(WINDOWS_PLATFORM_ID, {
    kind: 'windows-acl',
    ownerMatchesCurrentUser: aclReport.ownerMatchesCurrentUser,
    inheritanceDisabled: aclReport.inheritanceDisabled,
    foreignPrincipalsCount: aclReport.foreignPrincipalsCount,
  })
}

export async function lockDownWindowsPath(targetPath, {
  isDirectory = false,
  platform = process.platform,
  execFileImpl = execFileAsync,
  identity,
  ownerMatchesCurrentUser,
} = {}) {
  const resolvedIdentity = identity ?? await getCurrentWindowsIdentity({ platform, execFileImpl })
  const principalArg = resolvedIdentity.sid ? `*${resolvedIdentity.sid}` : resolvedIdentity.account
  const initialInspect = await inspectWindowsAcl(targetPath, {
    platform,
    execFileImpl,
    identity: resolvedIdentity,
    ownerMatchesCurrentUser,
  }).catch(() => null)

  const removePrincipals = initialInspect
    ? [...new Set(initialInspect.foreignPrincipals.filter(f => !f.inherited).map(f => f.principal))]
    : ['BUILTIN\\Users', 'Everyone', 'NT AUTHORITY\\Authenticated Users']

  if (platform === 'win32' && resolvedIdentity.sid && !initialInspect?.ownerMatchesCurrentUser) {
    // Elevated accounts may create files owned by the Administrators group.
    await execFileImpl(systemTool('icacls.exe', platform), [targetPath, '/setowner', principalArg], { windowsHide: true })
  }
  const args = buildIcaclsLockdownArgs(targetPath, principalArg, {
    isDirectory,
    removePrincipals,
  })
  await execFileImpl(systemTool('icacls.exe', platform), args, { windowsHide: true })

  const verified = await inspectWindowsAcl(targetPath, {
    platform,
    execFileImpl,
    identity: resolvedIdentity,
    ownerMatchesCurrentUser,
  })
  const contractResult = assertWindowsAclCompliant(verified)
  return {
    ...verified,
    ...contractResult,
  }
}

/**
 * Atomically writes a credential/discovery file and enforces current-user-only Windows ACLs.
 * Explicitly reports `executionMode` (`native-win32` vs `mocked-non-windows`) so non-Windows
 * hosts never claim native NTFS ACL verification.
 */
export async function protectCredentialFileWindows(targetPath, content, options = {}) {
  validateWindowsPath(targetPath, { kind: 'user-path' })
  const absPath = resolve(targetPath)
  const dir = dirname(absPath)
  mkdirSync(dir, { recursive: true })
  const dirStat = lstatSync(dir)
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
    throw new WindowsAclError('UNSAFE_STATE', '凭据父目录不得为符号链接或非目录', { dir })
  }

  const tempPath = join(dir, `.tmp-${process.pid}-${randomUUID()}`)
  writeFileSync(tempPath, '', { flag: 'wx', mode: 0o600 })
  try {
    const aclResult = await lockDownWindowsPath(tempPath, { ...options, isDirectory: false })
    writeFileSync(tempPath, content, { flag: 'r+', encoding: 'utf8' })
    renameSync(tempPath, absPath)
    return { ...aclResult, path: absPath, targetPath: absPath }
  } catch (error) {
    try {
      unlinkSync(tempPath)
    } catch {
      /* ignore */
    }
    throw error
  }

}

/**
 * Evaluates whether an isolated/foreign Windows account would be denied access to `aclReport`.
 */
export function checkIsolatedAccountAccess({ accessorAccount, accessorSid, aclReport }) {
  if (!aclReport || typeof aclReport !== 'object') {
    throw new WindowsAclError('INVALID_ACL_REPORT', '缺少 ACL 检查报告')
  }
  const matchesOwner = isSamePrincipal(accessorAccount, {
    currentUserSid: aclReport.identity?.sid,
    currentAccount: aclReport.identity?.account,
  }) || isSamePrincipal(accessorSid, {
    currentUserSid: aclReport.identity?.sid,
    currentAccount: aclReport.identity?.account,
  })

  if (matchesOwner) {
    return { allowed: true, reason: 'CURRENT_OWNER' }
  }

  const broadGroups = new Set(['everyone', 'builtin\\users', 'nt authority\\authenticated users', 's-1-1-0', 's-1-5-32-545', 's-1-5-11'])
  const matchedAce = aclReport.aceEntries.find(ace => {
    if (ace.denied) return false
    const norm = normalizePrincipal(ace.principal)
    if (broadGroups.has(norm)) return true
    if (accessorAccount && norm === normalizePrincipal(accessorAccount)) return true
    if (accessorSid && norm === normalizePrincipal(accessorSid)) return true
    return false
  })

  if (matchedAce) {
    return {
      allowed: true,
      reason: 'FOREIGN_ACE_PRESENT',
      matchedPrincipal: matchedAce.principal,
    }
  }

  return {
    allowed: false,
    code: 'ACCESS_DENIED',
    reason: 'ISOLATED_ACCOUNT_BLOCKED_BY_ACL',
  }
}

/**
 * Creates a deterministic in-memory mock runner for `icacls.exe`, `whoami.exe`, and `powershell.exe`
 * so non-Windows CI/dev hosts can rigorously exercise ACL lockdown, inheritance stripping,
 * foreign principal rejection, and isolated-account denial without falsely claiming win32 execution.
 */
export function createMockWindowsAclRunner({
  currentUser = { account: 'WIN-TEST\\alice', sid: 'S-1-5-21-1000-2000-3000-1001' },
} = {}) {
  const store = new Map()

  const ensurePathState = targetPath => {
    const key = resolve(targetPath).toLowerCase()
    if (!store.has(key)) {
      store.set(key, {
        owner: currentUser.account,
        aces: [
          { principal: currentUser.account, flags: '(I)(F)', inherited: true },
          { principal: 'BUILTIN\\Users', flags: '(I)(RX)', inherited: true },
          { principal: 'NT AUTHORITY\\Authenticated Users', flags: '(I)(M)', inherited: true },
        ],
      })
    }
    return store.get(key)
  }

  const execFileMock = async (file, args = []) => {
    const bin = String(file).toLowerCase()
    if (bin === 'whoami.exe') {
      return { stdout: `"${currentUser.account}","${currentUser.sid}"\r\n`, stderr: '' }
    }
    if (bin === 'powershell.exe') {
      const cmd = args.join(' ')
      const m = /-LiteralPath '([^']+)'/.exec(cmd)
      const target = m ? m[1] : ''
      const state = ensurePathState(target)
      return { stdout: `${state.owner}\r\n`, stderr: '' }
    }
    if (bin === 'icacls.exe') {
      const target = args[0]
      const state = ensurePathState(target)
      for (let i = 1; i < args.length; i++) {
        const arg = args[i]
        if (arg === '/inheritance:r') {
          state.aces = state.aces.filter(a => !a.inherited)
        } else if (arg === '/grant:r' && args[i + 1]) {
          const spec = args[++i]
          const idx = spec.indexOf(':')
          const principal = spec.slice(0, idx)
          const flags = spec.slice(idx + 1)
          const mappedPrincipal = principal.replace(/^\*/, '') === currentUser.sid ? currentUser.account : principal
          state.aces = state.aces.filter(
            a => normalizePrincipal(a.principal) !== normalizePrincipal(mappedPrincipal),
          )
          state.aces.push({ principal: mappedPrincipal, flags, inherited: false })
        } else if (arg === '/remove' && args[i + 1]) {
          const rem = normalizePrincipal(args[++i])
          state.aces = state.aces.filter(a => normalizePrincipal(a.principal) !== rem)
        }
      }
      const lines = state.aces.map((ace, idx) =>
        idx === 0 ? `${target} ${ace.principal}:${ace.flags}` : `${' '.repeat(target.length + 1)}${ace.principal}:${ace.flags}`,
      )
      lines.push('', 'Successfully processed 1 files; Failed processing 0 files')
      return { stdout: lines.join('\r\n'), stderr: '' }
    }
    throw new WindowsAclError('UNEXPECTED_COMMAND', `Unexpected command: ${file}`)
  }

  return {
    execFileMock,
    seedInsecureAcl(targetPath, aces, owner = currentUser.account) {
      store.set(resolve(targetPath).toLowerCase(), { owner, aces })
    },
  }
}
