import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { arch as osArch, platform as osPlatform, release as osRelease } from 'node:os'
import { join, resolve } from 'node:path'
import {
  PlatformContractError,
  getEnvironmentProfile,
  getPlatformTarget,
  validatePermissionAssertion,
  validatePlatformPath,
  validatePlatformTarget,
  validateRuntimeProvenance,
} from '../../../../packages/platform-contracts/dist/platformMatrix.js'

function execTrim(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    encoding: 'utf8',
    timeout: opts.timeoutMs ?? 8000,
    env: opts.env ?? { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
  })
  return {
    ok: res.status === 0,
    status: res.status,
    stdout: (res.stdout ?? '').trim(),
    stderr: (res.stderr ?? '').trim(),
    error: res.error,
  }
}

export function sha256File(filePath) {
  const hash = createHash('sha256')
  const fd = openSync(filePath, 'r')
  try {
    const buf = Buffer.alloc(65536)
    let bytesRead
    while ((bytesRead = readSync(fd, buf)) > 0) {
      hash.update(buf.subarray(0, bytesRead))
    }
    return hash.digest('hex')
  } finally {
    closeSync(fd)
  }
}

/**
 * Probes real macOS host OS version, kernel, CPU architecture, and Rosetta 2 availability
 * without probing user keychains or personal directories.
 */
export function probeMacosHost() {
  const platform = osPlatform()
  if (platform !== 'darwin') {
    throw new PlatformContractError('UNSUPPORTED_PLATFORM', 'host.platform', '当前宿主不是 macOS (darwin)', {
      os: platform,
      arch: osArch(),
    })
  }

  const swProductVersion = execTrim('/usr/bin/sw_vers', ['-productVersion']).stdout || '0.0.0'
  const swBuildVersion = execTrim('/usr/bin/sw_vers', ['-buildVersion']).stdout || 'unknown'
  const unameMachine = execTrim('/usr/bin/uname', ['-m']).stdout || osArch()
  const hostArch = osArch()

  const rosettaCheck = execTrim('/usr/bin/arch', ['-x86_64', '/usr/bin/true'], { timeoutMs: 12000 })
  const rosettaAvailable = rosettaCheck.ok && existsSync('/Library/Apple/usr/share/rosetta/rosetta')

  return Object.freeze({
    os: 'darwin',
    arch: hostArch,
    unameMachine,
    kernelRelease: osRelease(),
    osVersion: swProductVersion,
    buildVersion: swBuildVersion,
    nodeVersion: process.version,
    nodeMajor: Number(process.versions.node.split('.')[0]),
    rosetta2Available: rosettaAvailable,
    rosettaProbeDetail: rosettaAvailable ? 'arch -x86_64 /usr/bin/true succeeded' : rosettaCheck.stderr || 'unavailable',
  })
}

/**
 * Inspects Mach-O architecture slices of a binary using `/usr/bin/file` and `/usr/bin/lipo`.
 * Detects universal binaries (`x86_64 arm64`), single-arch slices, and non-Mach-O scripts.
 */
export function inspectMachOBinary(binaryPath) {
  const resolved = resolve(binaryPath)
  const stat = lstatSync(resolved)
  if (!stat.isFile() && !stat.isSymbolicLink()) {
    throw new PlatformContractError('MISSING_RUNTIME', 'binaryPath', '目标二进制不存在或不是普通文件')
  }

  const fileRes = execTrim('/usr/bin/file', ['-b', resolved])
  const lipoRes = execTrim('/usr/bin/lipo', ['-archs', resolved])
  const slices = lipoRes.ok && lipoRes.stdout
    ? lipoRes.stdout.split(/\s+/).filter(Boolean)
    : []

  const isUniversal = slices.length > 1 || /universal binary/i.test(fileRes.stdout)
  const hasArm64 = slices.includes('arm64') || /\barm64\b/i.test(fileRes.stdout)
  const hasX64 = slices.includes('x86_64') || /\bx86_64\b/i.test(fileRes.stdout)

  return Object.freeze({
    path: resolved,
    sha256: sha256File(resolved),
    fileDescription: fileRes.stdout,
    slices: Object.freeze(slices),
    isUniversal,
    hasArm64,
    hasX64,
    executableBit: (statSync(resolved).mode & 0o100) !== 0,
  })
}

/**
 * Extracts a genuine single-architecture thin slice from a universal Mach-O binary via `/usr/bin/lipo`.
 * Never copies/renames a mismatched architecture slice.
 */
export function extractThinMachOSlice(universalBinary, targetArch, outPath) {
  if (targetArch !== 'arm64' && targetArch !== 'x64') {
    throw new PlatformContractError('UNSUPPORTED_ARCHITECTURE', 'targetArch', 'macOS 仅支持 arm64 或 x64 切片提取', {
      arch: targetArch,
    })
  }
  const machArch = targetArch === 'x64' ? 'x86_64' : 'arm64'
  const info = inspectMachOBinary(universalBinary)
  if (!info.slices.includes(machArch)) {
    throw new PlatformContractError(
      'ARCH_MISMATCH',
      'universalBinary',
      `二进制不包含 ${machArch} 原生 Mach-O 切片，严禁改名冒充`,
      { arch: targetArch },
    )
  }
  execFileSync('/usr/bin/lipo', [info.path, '-thin', machArch, '-output', resolve(outPath)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return inspectMachOBinary(outPath)
}

/**
 * Verifies that a target binary genuinely provides the declared `platformId` (`macos-arm64` or `macos-x64`)
 * and validates against `@uni/platform-contracts` `validatePlatformTarget` + `validateRuntimeProvenance`.
 */
export function verifyMacosBinaryProvenance({
  platformId,
  binaryPath,
  nodeVersion = process.version,
  distributionMode = 'workspace-node24',
  signatureVerified = true,
  nodeLicensePresent = false,
  hostInfo = probeMacosHost(),
}) {
  if (platformId !== 'macos-arm64' && platformId !== 'macos-x64') {
    throw new PlatformContractError('UNSUPPORTED_PLATFORM', 'platformId', '非 macOS 目标平台', { platformId })
  }
  const target = getPlatformTarget(platformId)
  const profile = getEnvironmentProfile(target.defaultEnvironmentId)
  const mach = inspectMachOBinary(binaryPath)

  const actualSupportsTarget = target.arch === 'arm64' ? mach.hasArm64 : mach.hasX64
  if (!actualSupportsTarget) {
    const observedArch = mach.hasArm64 ? 'arm64' : mach.hasX64 ? 'x64' : 'unknown'
    throw new PlatformContractError(
      'ARCH_MISMATCH',
      'runtime.binaryArch',
      `二进制 (${mach.fileDescription}) 不包含 ${platformId} 所需架构切片，拒绝改名冒充`,
      { platformId, arch: observedArch },
    )
  }

  validatePlatformTarget({
    os: 'darwin',
    arch: target.arch,
    displayMode: 'desktop',
    osVersion: hostInfo.osVersion,
    nodeMajor: Number(nodeVersion.replace(/^v/i, '').split('.')[0]),
    binaryArch: target.arch,
  })

  const provenance = validateRuntimeProvenance({
    platformId,
    executableFormat: profile.runtimeProvenance.executableFormat,
    binaryArch: target.arch,
    nodeVersion: nodeVersion.replace(/^v/i, ''),
    distributionMode,
    sha256: mach.sha256,
    signatureVerified,
    nodeLicensePresent,
  })

  return Object.freeze({
    platformId,
    environmentId: profile.environmentId,
    supportTier: profile.supportTier,
    ciRunner: profile.ciRunner,
    mach,
    provenance,
  })
}

/**
 * Inspects Apple code-signing and Gatekeeper assessment truthfully without bypassing policies
 * or requiring Apple Developer certificates.
 */
export function inspectMacosSigningAndGatekeeper(targetPath) {
  const resolved = resolve(targetPath)
  const codesign = execTrim('/usr/bin/codesign', ['-dvv', resolved])
  const rawDetails = `${codesign.stdout}\n${codesign.stderr}`.trim()

  const authorityLines = rawDetails
    .split('\n')
    .filter(line => line.startsWith('Authority='))
    .map(line => line.slice('Authority='.length).trim())
  const teamMatch = rawDetails.match(/^TeamIdentifier=(.+)$/m)
  const teamId = teamMatch ? teamMatch[1].trim() : null
  const adHoc = /^Signature=adhoc$/m.test(rawDetails)
  const unsigned = /code object is not signed at all/i.test(rawDetails) || (!codesign.ok && authorityLines.length === 0 && !adHoc)
  const codeSigned = codesign.ok && !unsigned && (authorityLines.length > 0 || adHoc)

  const spctl = execTrim('/usr/sbin/spctl', ['--assess', '--type', 'execute', '-vv', resolved])
  const spctlText = `${spctl.stdout}\n${spctl.stderr}`.trim()
  const notarized = /Notarized Developer ID/i.test(spctlText)

  return Object.freeze({
    path: resolved,
    codeSigned,
    adHoc,
    notarized,
    authorities: Object.freeze(authorityLines),
    teamId: teamId && teamId !== 'not set' ? teamId : null,
    spctlAccepted: spctl.ok,
    spctlStatus: spctlText || (spctl.ok ? 'accepted' : 'rejected/unassessed'),
  })
}

/**
 * Runs a real execution probe under the requested architecture (`arm64` natively or `x64` via Rosetta 2)
 * using `/usr/bin/arch`, verifying `process.platform`, `process.arch`, and `process.version`.
 * Marks native Intel hardware as explicitly unverified when running on Apple Silicon Rosetta 2.
 */
export function probeMacosRuntimeArch({
  platformId,
  nodeBinary = process.execPath,
  hostInfo = probeMacosHost(),
}) {
  if (platformId !== 'macos-arm64' && platformId !== 'macos-x64') {
    throw new PlatformContractError('UNSUPPORTED_PLATFORM', 'platformId', '非 macOS 目标平台', { platformId })
  }
  const target = getPlatformTarget(platformId)
  const mach = inspectMachOBinary(nodeBinary)

  if (platformId === 'macos-x64') {
    if (!mach.hasX64) {
      return Object.freeze({
        platformId,
        status: 'not-run',
        nativeIntelHardware: 'unverified',
        rosetta2Translated: false,
        reason: 'Node 二进制不含 x86_64 Mach-O 切片，无法执行 macos-x64 运行时验证。',
      })
    }
    if (hostInfo.arch !== 'x64' && !hostInfo.rosetta2Available) {
      return Object.freeze({
        platformId,
        status: 'not-run',
        nativeIntelHardware: 'unverified',
        rosetta2Translated: false,
        reason: '当前 Apple Silicon 宿主未启用 Rosetta 2，macos-x64 未运行。',
      })
    }
    const flag = hostInfo.arch === 'x64' ? [] : ['-x86_64']
    const cmd = hostInfo.arch === 'x64' ? nodeBinary : '/usr/bin/arch'
    const args = hostInfo.arch === 'x64'
      ? ['-e', 'console.log(JSON.stringify({platform:process.platform,arch:process.arch,version:process.version}))']
      : [...flag, nodeBinary, '-e', 'console.log(JSON.stringify({platform:process.platform,arch:process.arch,version:process.version}))']
    const run = execTrim(cmd, args, { timeoutMs: 12000 })
    if (!run.ok) {
      return Object.freeze({
        platformId,
        status: 'failed',
        nativeIntelHardware: hostInfo.arch === 'x64' ? 'failed' : 'unverified',
        rosetta2Translated: hostInfo.arch !== 'x64',
        reason: run.stderr || `exit ${run.status}`,
      })
    }
    const parsed = JSON.parse(run.stdout)
    const isNativeIntel = hostInfo.arch === 'x64'
    return Object.freeze({
      platformId,
      status: isNativeIntel ? 'real-tested' : 'rosetta2-translated',
      nativeIntelHardware: isNativeIntel ? 'real-tested' : 'unverified',
      rosetta2Translated: !isNativeIntel,
      observed: parsed,
      machSha256: mach.sha256,
      reason: isNativeIntel
        ? '在原生 Intel x86_64 macOS 宿主实测通过。'
        : '在 Apple Silicon 上通过 Rosetta 2 (arch -x86_64) 实测真实 Mach-O x86_64 切片；原生 Intel x86_64 硬件与 CI runner 仍为未验证。',
    })
  }

  // macos-arm64
  if (!mach.hasArm64 || hostInfo.arch !== 'arm64') {
    return Object.freeze({
      platformId,
      status: 'not-run',
      nativeHardware: false,
      reason: '缺少 arm64 原生宿主或 arm64 Mach-O 切片。',
    })
  }
  const run = execTrim(nodeBinary, [
    '-e',
    'console.log(JSON.stringify({platform:process.platform,arch:process.arch,version:process.version}))',
  ])
  if (!run.ok) {
    return Object.freeze({
      platformId,
      status: 'failed',
      nativeHardware: true,
      reason: run.stderr || `exit ${run.status}`,
    })
  }
  const parsed = JSON.parse(run.stdout)
  return Object.freeze({
    platformId,
    status: 'real-tested',
    nativeHardware: true,
    observed: parsed,
    machSha256: mach.sha256,
    reason: '在 Apple Silicon 原生 arm64 宿主实测通过。',
  })
}

export function assertMacosUserPathAndPermissions({
  platformId = 'macos-arm64',
  userPath,
  existingPaths = [],
  dirMode,
  fileMode,
  execMode,
}) {
  const validatedPath = validatePlatformPath(platformId, userPath, {
    kind: 'user-path',
    existingPaths,
  })
  const dirPerm = dirMode !== undefined
    ? validatePermissionAssertion(platformId, { kind: 'posix-mode', role: 'private-dir', mode: dirMode })
    : null
  const filePerm = fileMode !== undefined
    ? validatePermissionAssertion(platformId, { kind: 'posix-mode', role: 'private-file', mode: fileMode })
    : null
  const execPerm = execMode !== undefined
    ? validatePermissionAssertion(platformId, { kind: 'posix-mode', role: 'executable', mode: execMode })
    : null

  return Object.freeze({
    validatedPath,
    dirPerm,
    filePerm,
    execPerm,
  })
}
