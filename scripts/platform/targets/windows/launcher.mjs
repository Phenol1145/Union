import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import {
  PlatformContractError,
  getEnvironmentProfile,
  validateRuntimeProvenance,
} from '../../../../packages/platform-contracts/dist/platformMatrix.js'
import { WINDOWS_ENVIRONMENT_ID, WINDOWS_PLATFORM_ID, validateWindowsPath } from './paths.mjs'

const execFileAsync = promisify(execFile)

export const PE_DOS_MAGIC = 0x5a4d // 'MZ'
export const PE_NT_SIGNATURE = 0x00004550 // 'PE\0\0'
export const PE_MACHINE_AMD64 = 0x8664
export const PE_MACHINE_ARM64 = 0xaa64
export const PE_MACHINE_I386 = 0x014c

const POSIX_SHELL_PATTERNS = Object.freeze([
  { id: 'shebang-sh', regex: /^#!\s*\/bin\/(?:ba|da|z)?sh\b/m },
  { id: 'shebang-env', regex: /^#!\s*\/usr\/bin\/env\b/m },
  { id: 'posix-bin-sh', regex: /\/bin\/sh\b/ },
  { id: 'posix-usr-bin', regex: /\/usr\/bin\/(?:dirname|open|env)\b/ },
  { id: 'posix-chmod', regex: /\bchmod\s+[0-7]{3,4}\b/ },
  { id: 'posix-kill-9', regex: /\bkill\s+-9\b/ },
  { id: 'posix-cdpath', regex: /\bCDPATH\s*=/ },
  { id: 'posix-export-var', regex: /^\s*export\s+[A-Z_][A-Z0-9_]*=/m },
  { id: 'posix-exec-dollar-at', regex: /\bexec\s+"\$ROOT\/.*"\s+"\$@"/ },
])

export function generateWindowsCmdLauncher({ withUi = false, open = false } = {}) {
  if (open && !withUi) {
    throw Object.assign(new Error('--open requires --with-ui'), { code: 'UI_NOT_ATTACHED' })
  }
  const extraArgs = withUi ? (open ? ' serve --with-ui --open' : ' serve --with-ui') : ''
  const lines = [
    '@echo off',
    'setlocal enableextensions',
    'set "ROOT=%~dp0"',
    'if "%ROOT:~-1%"=="\\" set "ROOT=%ROOT:~0,-1%"',
    'if not defined UNI_GATEWAY_CONFIG set "UNI_GATEWAY_CONFIG=%ROOT%\\config.json"',
    'set "NODE_BIN=%ROOT%\\runtime\\node.exe"',
    'if not exist "%NODE_BIN%" (',
    '  echo [ERROR] Missing bundled Windows x64 Node.js 24 runtime at "%NODE_BIN%" 1>&2',
    '  exit /b 1',
    ')',
    `"%NODE_BIN%" "%ROOT%\\bin\\console.mjs"${extraArgs} %*`,
    'set "EXIT_CODE=%ERRORLEVEL%"',
    'endlocal & exit /b %EXIT_CODE%',
    '',
  ]
  return lines.join('\r\n')
}

export function generateWindowsPs1Launcher({ withUi = false, open = false } = {}) {
  if (open && !withUi) {
    throw Object.assign(new Error('--open requires --with-ui'), { code: 'UI_NOT_ATTACHED' })
  }
  const fixedArgs = withUi
    ? (open ? "'serve' '--with-ui' '--open'" : "'serve' '--with-ui'")
    : ''
  const invokeLine = fixedArgs
    ? `& $NodeBin $ConsoleEntry ${fixedArgs} @args`
    : `& $NodeBin $ConsoleEntry @args`
  const lines = [
    "$ErrorActionPreference = 'Stop'",
    '$Root = Split-Path -Parent $MyInvocation.MyCommand.Path',
    'if (-not $env:UNI_GATEWAY_CONFIG) {',
    "  $env:UNI_GATEWAY_CONFIG = Join-Path $Root 'config.json'",
    '}',
    "$NodeBin = Join-Path $Root 'runtime\\node.exe'",
    "$ConsoleEntry = Join-Path $Root 'bin\\console.mjs'",
    'if (-not (Test-Path -LiteralPath $NodeBin)) {',
    '  [Console]::Error.WriteLine("[ERROR] Missing bundled Windows x64 Node.js 24 runtime at $NodeBin")',
    '  exit 1',
    '}',
    invokeLine,
    'exit $LASTEXITCODE',
    '',
  ]
  return lines.join('\r\n')
}

export function auditNonPosixScript(content, kind = 'cmd') {
  if (typeof content !== 'string' || !content.trim()) {
    throw Object.assign(new Error('Empty script content'), { code: 'INVALID_LAUNCHER' })
  }
  const violations = []
  for (const { id, regex } of POSIX_SHELL_PATTERNS) {
    if (regex.test(content)) {
      violations.push(id)
    }
  }
  if (kind === 'cmd') {
    if (!/^@echo off\r?\n/i.test(content)) violations.push('missing-cmd-echo-off')
    if (!content.includes('%~dp0')) violations.push('missing-cmd-dp0')
    if (!content.includes('runtime\\node.exe')) violations.push('missing-windows-node-exe')
  } else if (kind === 'ps1') {
    if (!content.includes('$MyInvocation.MyCommand.Path')) violations.push('missing-ps1-script-root')
    if (!content.includes('runtime\\node.exe')) violations.push('missing-windows-node-exe')
  } else if (kind === 'mjs') {
    if (/execFile\(['"]\/bin\/sh['"]/.test(content) || /execFile\(['"]\/usr\/bin\/open['"]/.test(content)) {
      violations.push('posix-binary-exec')
    }
  }
  return {
    ok: violations.length === 0,
    kind,
    violations,
  }
}

export function writeWindowsLaunchers(baseDir) {
  validateWindowsPath(baseDir, { kind: 'user-path' })
  mkdirSync(baseDir, { recursive: true })
  const files = [
    { name: 'unigateway.cmd', kind: 'cmd', content: generateWindowsCmdLauncher() },
    { name: 'unigateway.ps1', kind: 'ps1', content: generateWindowsPs1Launcher() },
    { name: 'UniGateway-UI.cmd', kind: 'cmd', content: generateWindowsCmdLauncher({ withUi: true, open: true }) },
    { name: 'UniGateway-UI.ps1', kind: 'ps1', content: generateWindowsPs1Launcher({ withUi: true, open: true }) },
  ]
  const written = []
  for (const file of files) {
    const audit = auditNonPosixScript(file.content, file.kind)
    if (!audit.ok) {
      throw Object.assign(new Error(`Launcher failed non-POSIX audit: ${audit.violations.join(', ')}`), {
        code: 'POSIX_DEPENDENCY_DETECTED',
        violations: audit.violations,
      })
    }
    const target = join(baseDir, file.name)
    writeFileSync(target, file.content, 'utf8')
    written.push(target)
  }
  return written
}

/**
 * Parses a PE header (MZ + PE\0\0 + COFF Machine) to verify native PE32+ x86_64 format
 * and block architecture spoofing (e.g., Mach-O, ELF, ARM64 PE, or 32-bit x86 PE renamed to node.exe).
 */
export function inspectPeBinaryFormat(bufferOrPath) {
  const buf = Buffer.isBuffer(bufferOrPath) ? bufferOrPath : readFileSync(bufferOrPath)
  if (buf.length < 64) {
    return { valid: false, format: 'unknown', arch: 'unknown', reason: 'TRUNCATED_BINARY' }
  }
  // Check Mach-O or ELF explicitly for clear diagnostics
  const magic32BE = buf.readUInt32BE(0)
  if (magic32BE === 0x7f454c46) {
    return { valid: false, format: 'ELF', arch: 'unknown', reason: 'NON_PE_ELF_BINARY' }
  }
  if (magic32BE === 0xcffaedfe || magic32BE === 0xfeedfacf || magic32BE === 0xcafebabe) {
    return { valid: false, format: 'Mach-O', arch: 'unknown', reason: 'NON_PE_MACHO_BINARY' }
  }
  if (buf.readUInt16LE(0) !== PE_DOS_MAGIC) {
    return { valid: false, format: 'unknown', arch: 'unknown', reason: 'MISSING_MZ_HEADER' }
  }
  const peOffset = buf.readUInt32LE(0x3c)
  if (peOffset + 24 > buf.length) {
    return { valid: false, format: 'DOS', arch: 'unknown', reason: 'INVALID_PE_OFFSET' }
  }
  if (buf.readUInt32LE(peOffset) !== PE_NT_SIGNATURE) {
    return { valid: false, format: 'DOS', arch: 'unknown', reason: 'MISSING_PE_SIGNATURE' }
  }
  const machine = buf.readUInt16LE(peOffset + 4)
  if (machine === PE_MACHINE_AMD64) {
    return { valid: true, format: 'PE32+-x86_64', arch: 'x64', machine }
  }
  if (machine === PE_MACHINE_ARM64) {
    return { valid: false, format: 'PE32+-arm64', arch: 'arm64', machine, reason: 'ARCH_MISMATCH' }
  }
  if (machine === PE_MACHINE_I386) {
    return { valid: false, format: 'PE32-x86', arch: 'ia32', machine, reason: 'ARCH_MISMATCH' }
  }
  return { valid: false, format: `PE-0x${machine.toString(16)}`, arch: 'unknown', machine, reason: 'UNSUPPORTED_PE_MACHINE' }
}

export function createSyntheticPeX64Header(machine = PE_MACHINE_AMD64) {
  const buf = Buffer.alloc(128)
  buf.writeUInt16LE(PE_DOS_MAGIC, 0)
  buf.writeUInt32LE(0x40, 0x3c)
  buf.writeUInt32LE(PE_NT_SIGNATURE, 0x40)
  buf.writeUInt16LE(machine, 0x44)
  return buf
}

export function verifyWindowsRuntimeProvenance({
  binaryBufferOrPath,
  nodeVersion,
  distributionMode = 'portable-bundled-node24',
  sha256,
  signatureVerified,
  nodeLicensePresent,
}) {
  const pe = inspectPeBinaryFormat(binaryBufferOrPath)
  if (!pe.valid) {
    throw new PlatformContractError('ARCH_MISMATCH', 'runtime.executableFormat', `二进制并非原生 Windows x64 PE32+: ${pe.reason}`, {
      platformId: WINDOWS_PLATFORM_ID,
      arch: pe.arch,
    })
  }
  return validateRuntimeProvenance({
    platformId: WINDOWS_PLATFORM_ID,
    executableFormat: pe.format,
    binaryArch: pe.arch,
    nodeVersion,
    distributionMode,
    sha256,
    signatureVerified,
    nodeLicensePresent,
  })
}

/**
 * Builds the sanitized worker child process environment required on Windows x64:
 * preserves PATH, SystemRoot, COMSPEC, WINDIR, TEMP, TMP (required for Winsock & cmd.exe)
 * while stripping auth secrets, debugger flags, and NODE_OPTIONS.
 */
export function buildWindowsWorkerEnv(sourceEnv = process.env, extra = {}) {
  const profile = getEnvironmentProfile(WINDOWS_ENVIRONMENT_ID)
  const requiredKeys = [...profile.lifecycle.workerForkRequiredEnvVars, 'TEMP', 'TMP']
  const out = {}
  for (const reqKey of requiredKeys) {
    const matchedKey = Object.keys(sourceEnv).find(k => k.toUpperCase() === reqKey.toUpperCase())
    if (matchedKey && typeof sourceEnv[matchedKey] === 'string' && sourceEnv[matchedKey].length > 0) {
      out[reqKey] = sourceEnv[matchedKey]
    }
  }
  if (!out.SystemRoot && typeof sourceEnv.WINDIR === 'string') {
    out.SystemRoot = sourceEnv.WINDIR
  }
  for (const [k, v] of Object.entries(extra)) {
    if (typeof v === 'string') out[k] = v
  }
  return out
}

const LOOPBACK_URL_RE = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}(?:\/[^\r\n"&|<>^]*)?(?:#[A-Za-z0-9_-]+)?$/

export async function openWindowsUrlOrFallback(url, {
  platform = process.platform,
  execFileImpl = execFileAsync,
  headless = false,
} = {}) {
  if (typeof url !== 'string' || !LOOPBACK_URL_RE.test(url)) {
    throw Object.assign(new Error('Refusing to open non-loopback or unsafe URL'), { code: 'INVALID_URL' })
  }
  const profile = getEnvironmentProfile(WINDOWS_ENVIRONMENT_ID)
  if (headless || platform !== 'win32') {
    return {
      opened: false,
      fallback: profile.openHandler.fallbackBehavior,
      url,
      reason: headless ? 'HEADLESS_MODE' : 'NON_WINDOWS_HOST',
    }
  }
  try {
    await execFileImpl('cmd.exe', ['/d', '/c', 'start', '""', url], { windowsHide: true })
    return { opened: true, command: profile.openHandler.urlOpenCommand, url }
  } catch (error) {
    return {
      opened: false,
      fallback: profile.openHandler.fallbackBehavior,
      url,
      reason: error?.code ?? 'OPEN_HANDLER_FAILED',
    }
  }
}

export function checkExistingWindowsLaunchers(repoRoot) {
  const pkgRelPath = resolve(repoRoot, 'scripts/platform/package-release.mjs')
  const gapDetected = existsSync(pkgRelPath) && readFileSync(pkgRelPath, 'utf8').includes('#!/bin/sh')
  return {
    legacyPackageReleasePosixOnly: gapDetected,
    profile: getEnvironmentProfile(WINDOWS_ENVIRONMENT_ID),
  }
}
