import { execFileSync } from 'node:child_process'
import { accessSync, closeSync, constants, existsSync, openSync, readFileSync, readSync } from 'node:fs'
import { release as osRelease } from 'node:os'
import { delimiter, join } from 'node:path'
import {
  PlatformContractError,
  compareVersions,
  validatePlatformTarget,
  validateRuntimeProvenance,
} from '../../../../packages/platform-contracts/dist/platformMatrix.js'
import { checkLinux, failLinux } from './errors.mjs'

const MIN_LINUX_KERNEL = '5.4.0'
const MIN_GLIBC_VERSION = '2.31'

/**
 * Inspects binary executable header bytes to distinguish ELF64-x86_64 from
 * ELF64-aarch64, Mach-O, and PE binaries (anti-rename-spoof guard).
 */
export function parseExecutableBinaryHeader(buffer) {
  checkLinux(Buffer.isBuffer(buffer) && buffer.length >= 20, 'INVALID_BINARY_HEADER', '可执行文件头不足 20 字节')

  // ELF magic: 0x7f 'E' 'L' 'F'
  if (buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) {
    const eiClass = buffer[4] // 1 = ELF32, 2 = ELF64
    const eiData = buffer[5] // 1 = little endian, 2 = big endian
    if (eiClass !== 2) {
      return { format: 'ELF32', arch: 'ia32', os: 'linux' }
    }
    const eMachine = eiData === 1 ? buffer.readUInt16LE(18) : buffer.readUInt16BE(18)
    if (eMachine === 0x3e) return { format: 'ELF64-x86_64', arch: 'x64', os: 'linux' }
    if (eMachine === 0xb7) return { format: 'ELF64-aarch64', arch: 'arm64', os: 'linux' }
    if (eMachine === 0xf3) return { format: 'ELF64-riscv64', arch: 'riscv64', os: 'linux' }
    return { format: `ELF64-machine-0x${eMachine.toString(16)}`, arch: 'unknown', os: 'linux' }
  }

  // Mach-O 64-bit magic (little-endian 0xcffaedfe or big-endian 0xfeedfacf)
  const magicLE = buffer.readUInt32LE(0)
  if (magicLE === 0xfeedfacf || magicLE === 0xcffaedfe) {
    const cputype = magicLE === 0xfeedfacf ? buffer.readInt32LE(4) : buffer.readInt32BE(4)
    if (cputype === 0x0100000c) return { format: 'Mach-O-arm64', arch: 'arm64', os: 'darwin' }
    if (cputype === 0x01000007) return { format: 'Mach-O-x86_64', arch: 'x64', os: 'darwin' }
    return { format: 'Mach-O-unknown', arch: 'unknown', os: 'darwin' }
  }

  // PE MZ header
  if (buffer[0] === 0x4d && buffer[1] === 0x5a) {
    return { format: 'PE32+-x86_64', arch: 'x64', os: 'win32' }
  }

  return { format: 'UNKNOWN', arch: 'unknown', os: 'unknown' }
}

export function inspectExecutableFile(execPath = process.execPath) {
  const fd = openSync(execPath, 'r')
  try {
    const buf = Buffer.alloc(64)
    const n = readSync(fd, buf, 0, 64, 0)
    return parseExecutableBinaryHeader(buf.subarray(0, n))
  } finally {
    closeSync(fd)
  }
}

export function parseOsRelease(content) {
  const out = {}
  for (const rawLine of String(content).split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    let val = line.slice(eq + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    out[key] = val
  }
  return out
}

export function parseGlibcVersion(lddOutput) {
  const match = String(lddOutput).match(/(?:GNU libc|GLIBC)[^0-9]*([0-9]+\.[0-9]+(?:\.[0-9]+)?)/i)
  if (!match) return null
  return match[1]
}

export function normalizeLinuxKernelVersion(rawRelease) {
  const match = String(rawRelease).match(/^(\d+\.\d+(?:\.\d+)?)/)
  return match ? match[1] : null
}

export function findExecutableInPath(command, env = process.env) {
  if (!command) return null
  if (command.includes('/')) {
    try {
      accessSync(command, constants.X_OK)
      return command
    } catch {
      return null
    }
  }
  const pathEnv = env.PATH ?? ''
  for (const dir of pathEnv.split(delimiter).filter(Boolean)) {
    const candidate = join(dir, command)
    try {
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch {
      /* continue */
    }
  }
  return null
}

export function detectLinuxDisplayEnvironment(env = process.env) {
  const display = typeof env.DISPLAY === 'string' ? env.DISPLAY.trim() : ''
  const wayland = typeof env.WAYLAND_DISPLAY === 'string' ? env.WAYLAND_DISPLAY.trim() : ''
  const hasDisplay = display.length > 0
  const hasWayland = wayland.length > 0
  const displayMode = hasDisplay || hasWayland ? 'desktop' : 'headless'

  const xdgOpenPath = findExecutableInPath('xdg-open', env)
  const desktopValidatePath = findExecutableInPath('desktop-file-validate', env)
  const systemctlPath = findExecutableInPath('systemctl', env)

  return {
    displayMode,
    display,
    waylandDisplay: wayland,
    hasDisplay,
    hasWayland,
    hasXdgOpen: Boolean(xdgOpenPath),
    xdgOpenPath,
    hasDesktopFileValidate: Boolean(desktopValidatePath),
    desktopValidatePath,
    hasSystemd: Boolean(systemctlPath),
    openHandlerSupported: displayMode === 'desktop' && Boolean(xdgOpenPath),
  }
}

/**
 * Probes host Linux runtime honestly.
 * On non-Linux or non-x64 hosts, returns applicable=false with explicit reason instead of faking a pass.
 */
export function probeLinuxRuntime({
  env = process.env,
  osReleasePath = '/etc/os-release',
  execPath = process.execPath,
  lddCommand = 'ldd',
  provenance,
} = {}) {
  const displayEnv = detectLinuxDisplayEnvironment(env)
  const hostPlatform = process.platform
  const hostArch = process.arch

  if (hostPlatform !== 'linux' || hostArch !== 'x64') {
    const status = hostPlatform === 'linux' ? 'unsupported' : 'not_applicable'
    return {
      applicable: false,
      status,
      passed: false,
      hostPlatform,
      hostArch,
      displayMode: displayEnv.displayMode,
      reason: `当前宿主为 ${hostPlatform}-${hostArch}，非真实 linux-x64 环境；真实 ELF64/glibc/Linux 内核探测须在 linux-x64 宿主或 Docker linux/amd64 容器运行。`,
    }
  }

  const kernelRaw = osRelease()
  const kernelVersion = normalizeLinuxKernelVersion(kernelRaw)
  checkLinux(kernelVersion, 'MIN_OS_VERSION_NOT_MET', `无法解析 Linux 内核版本: ${kernelRaw}`)

  const nodeMajor = Number(process.versions.node.split('.')[0])
  const binaryHeader = inspectExecutableFile(execPath)
  const profile = validatePlatformTarget({
    os: 'linux',
    arch: 'x64',
    displayMode: displayEnv.displayMode,
    osVersion: kernelVersion,
    nodeMajor,
    binaryArch: binaryHeader.arch,
  })
  if (binaryHeader.format !== profile.runtimeProvenance.executableFormat) {
    failLinux(
      'ARCH_MISMATCH',
      `可执行文件格式 ${binaryHeader.format} 与目标 ${profile.runtimeProvenance.executableFormat} 不匹配`,
      { actualFormat: binaryHeader.format, expectedFormat: profile.runtimeProvenance.executableFormat },
    )
  }

  let osReleaseInfo = null
  if (existsSync(osReleasePath)) {
    osReleaseInfo = parseOsRelease(readFileSync(osReleasePath, 'utf8'))
  }

  let glibcVersion = null
  let libcStatus = 'unknown'
  const resolvedLdd =
    findExecutableInPath(lddCommand, env) ??
    (lddCommand === 'ldd'
      ? ['/usr/bin/ldd', '/bin/ldd'].find(candidate => findExecutableInPath(candidate, env) !== null) ?? null
      : null)
  try {
    if (!resolvedLdd) {
      libcStatus = 'ldd_unavailable'
    } else {
      const out = execFileSync(resolvedLdd, ['--version'], {
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      glibcVersion = parseGlibcVersion(out)
      if (glibcVersion) {
        if (compareVersions(glibcVersion, MIN_GLIBC_VERSION, 'glibcVersion') < 0) {
          failLinux('MIN_OS_VERSION_NOT_MET', `glibc 版本 ${glibcVersion} 低于最低要求 ${MIN_GLIBC_VERSION}`, {
            glibcVersion,
          })
        }
        libcStatus = 'ok'
      }
    }
  } catch (error) {
    if (error?.code === 'MIN_OS_VERSION_NOT_MET') throw error
    // Some minimal containers (e.g. musl) may not ship GNU ldd
    libcStatus = 'ldd_unavailable'
  }

  if (compareVersions(kernelVersion, MIN_LINUX_KERNEL, 'kernelVersion') < 0) {
    failLinux('MIN_OS_VERSION_NOT_MET', `Linux 内核版本 ${kernelVersion} 低于最低要求 ${MIN_LINUX_KERNEL}`, {
      kernelVersion,
    })
  }

  let validatedProvenance = null
  if (provenance) {
    try {
      validatedProvenance = validateRuntimeProvenance({
        ...provenance,
        executableFormat: binaryHeader.format,
        binaryArch: binaryHeader.arch,
      })
    } catch (err) {
      if (err instanceof PlatformContractError) throw err
      throw err
    }
  }

  return {
    applicable: true,
    status: 'passed',
    passed: true,
    environmentId: profile.environmentId,
    hostPlatform,
    hostArch,
    uid: process.getuid?.() ?? null,
    isNonRoot: typeof process.getuid === 'function' ? process.getuid() !== 0 : null,
    nodeVersion: process.version,
    executableFormat: binaryHeader.format,
    kernelRaw,
    kernelVersion,
    glibcVersion,
    libcStatus,
    distro: osReleaseInfo
      ? {
          id: osReleaseInfo.ID ?? null,
          versionId: osReleaseInfo.VERSION_ID ?? null,
          prettyName: osReleaseInfo.PRETTY_NAME ?? null,
        }
      : null,
    displayEnv,
    validatedProvenance,
  }
}
