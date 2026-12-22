// Pure platform contract & support matrix for Union 2.1 (#141, #116, #114).
// Zero Node.js built-in imports so @uni/platform-contracts stays portable under ES2022/NodeNext.

export const PLATFORM_MATRIX_SCHEMA_VERSION = 1 as const

export const SUPPORTED_PLATFORM_IDS = Object.freeze([
  'macos-arm64',
  'macos-x64',
  'windows-x64',
  'linux-x64',
] as const)

export type SupportedPlatformId = (typeof SUPPORTED_PLATFORM_IDS)[number]

export const SUPPORTED_OS_IDS = Object.freeze(['darwin', 'win32', 'linux'] as const)
export type SupportedOsId = (typeof SUPPORTED_OS_IDS)[number]

export const SUPPORTED_ARCH_IDS = Object.freeze(['arm64', 'x64'] as const)
export type SupportedArchId = (typeof SUPPORTED_ARCH_IDS)[number]

export const DISPLAY_MODES = Object.freeze(['desktop', 'headless'] as const)
export type DisplayMode = (typeof DISPLAY_MODES)[number]

export const PLATFORM_ENVIRONMENT_IDS = Object.freeze([
  'macos-arm64:desktop',
  'macos-x64:desktop',
  'windows-x64:desktop',
  'linux-x64:desktop',
  'linux-x64:headless',
] as const)

export type PlatformEnvironmentId = (typeof PLATFORM_ENVIRONMENT_IDS)[number]

export const SUPPORT_TIERS = Object.freeze(['primary', 'secondary-unverified-ci'] as const)
export type SupportTier = (typeof SUPPORT_TIERS)[number]

export const CI_APPLICABILITY_STATUSES = Object.freeze([
  'required',
  'not_applicable',
  'unsupported',
] as const)

export type CiApplicabilityStatus = (typeof CI_APPLICABILITY_STATUSES)[number]

export const CI_CHECK_OUTCOMES = Object.freeze([
  'passed',
  'failed',
  'not_applicable',
  'unsupported',
  'pending',
  'skipped',
  'cancelled',
] as const)

export type CiCheckOutcome = (typeof CI_CHECK_OUTCOMES)[number]

export const PLATFORM_CONTRACT_ERROR_CODES = Object.freeze([
  'UNSUPPORTED_PLATFORM',
  'UNSUPPORTED_ARCHITECTURE',
  'UNSUPPORTED_DISPLAY_MODE',
  'MIN_OS_VERSION_NOT_MET',
  'MISSING_RUNTIME',
  'ARCH_MISMATCH',
  'INVALID_RUNTIME_PROVENANCE',
  'INVALID_PATH',
  'CASE_COLLISION',
  'INSECURE_PERMISSIONS',
  'NOT_APPLICABLE_ASSERTION',
  'FALSE_GREEN_STATUS',
  'INVALID_PLATFORM_CONTRACT',
] as const)

export type PlatformContractErrorCode = (typeof PLATFORM_CONTRACT_ERROR_CODES)[number]

export interface PlatformErrorDetails {
  readonly path: string
  readonly platformId?: string
  readonly environmentId?: string
  readonly os?: string
  readonly arch?: string
  readonly displayMode?: string
  readonly applicabilityStatus?: CiApplicabilityStatus
  readonly replacementCapabilityId?: string
}

export class PlatformContractError extends Error {
  readonly code: PlatformContractErrorCode
  readonly path: string
  readonly details: PlatformErrorDetails

  constructor(
    code: PlatformContractErrorCode,
    path: string,
    message: string,
    extra?: Omit<PlatformErrorDetails, 'path'>,
  ) {
    super(`${message} (${path || '$'})`)
    this.name = 'PlatformContractError'
    this.code = code
    this.path = path || '$'
    this.details = Object.freeze(extra ? { path: this.path, ...extra } : { path: this.path })
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      details: this.details,
    }
  }
}

function failPlatform(
  code: PlatformContractErrorCode,
  path: string,
  message: string,
  extra?: Omit<PlatformErrorDetails, 'path'>,
): never {
  throw new PlatformContractError(code, path, message, extra)
}

function assertPlainRecord(
  raw: unknown,
  path: string,
  allowedKeys?: readonly string[],
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    failPlatform('INVALID_PLATFORM_CONTRACT', path, '配置或请求必须为纯对象')
  }
  const proto = Object.getPrototypeOf(raw)
  if (proto !== null && proto !== Object.prototype) {
    failPlatform('INVALID_PLATFORM_CONTRACT', path, '禁止包含自定义原型链对象')
  }
  const out: Record<string, unknown> = Object.create(null)
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== 'string') {
      failPlatform('INVALID_PLATFORM_CONTRACT', path, '禁止包含符号键')
    }
    const prop = Object.getOwnPropertyDescriptor(raw, key)
    if (
      !prop?.enumerable ||
      !('value' in prop) ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype' ||
      (allowedKeys && !allowedKeys.includes(key))
    ) {
      failPlatform('INVALID_PLATFORM_CONTRACT', path ? `${path}.${key}` : key, '禁止或未声明的字段')
    }
    out[key] = prop.value
  }
  return out
}

function assertSafeNonEmptyString(raw: unknown, path: string, code: PlatformContractErrorCode = 'INVALID_PLATFORM_CONTRACT'): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('\0')) {
    failPlatform(code, path, '必须为非空且不含 NUL 字节的字符串')
  }
  return raw
}

// ---------- 1. Platform Target, Runtime Provenance & Directory/Lifecycle Contracts ----------

export type ExecutableBinaryFormat =
  | 'Mach-O-arm64'
  | 'Mach-O-x86_64'
  | 'PE32+-x86_64'
  | 'ELF64-x86_64'

export interface MinEnvironmentSpec {
  readonly osLabel: string
  readonly minOsVersion: string
  readonly minKernelOrBuild: string
  readonly libcRequirement: string | null
  readonly requiredNodeMajor: 24
  readonly requiredNodeMinVersion: '24.0.0'
  readonly optionalToolchains: readonly string[]
}

export interface RuntimeProvenanceContract {
  readonly distributionModes: readonly ('portable-bundled-node24' | 'workspace-node24')[]
  readonly executableFormat: ExecutableBinaryFormat
  readonly archMatchRequired: true
  readonly allowBinaryRenameSpoof: false
  readonly requiresNodeLicenseFile: true
  readonly nodeLicenseEnvVar: 'UNION_NODE_LICENSE'
  readonly catalogSignatureAlgorithm: 'ed25519'
  readonly fileDigestAlgorithm: 'sha256'
  readonly publisherKeyEnvVar: 'UNION_PUBLISHER_FILE'
  readonly verificationNotes: string
}

export interface DirectoryContract {
  readonly unionStateDir: string
  readonly consoleStateDir: string
  readonly dataDirTemplate: string
  readonly packagesDirTemplate: string
  readonly recoveryDirTemplate: string
  readonly logDirTemplate: string
  readonly traceDirTemplate: string
  readonly workbenchUserDataDir: string
  readonly desktopEntryDir: string | null
  readonly tempDirEnvVars: readonly string[]
  readonly stateDirEnvVars: readonly ('UNI_STATE_DIR' | 'UNI_CONSOLE_STATE_DIR')[]
}

export interface ServiceLifecycleContract {
  readonly posixShellAvailable: boolean
  readonly releaseLaunchers: readonly string[]
  readonly nonPosixWrapperRequired: boolean
  readonly gracefulStopSignal: 'SIGTERM' | 'IPC_SHUTDOWN_WITH_TERMINATE_PROCESS'
  readonly forceKillSignal: 'SIGKILL' | 'TERMINATE_PROCESS'
  readonly singleInstanceLock: 'pid-probe-and-atomic-wx'
  readonly headlessDaemonSupported: true
  readonly backgroundServiceMechanism: string
  readonly workerForkRequiredEnvVars: readonly string[]
  readonly baselineGaps: readonly string[]
}

export interface OpenHandlerContract {
  readonly supported: boolean
  readonly displayRequired: boolean
  readonly urlOpenCommand: string | null
  readonly fileAssociationMechanism: string | null
  readonly fallbackBehavior: 'print-loopback-json-url'
}

export interface PathEncodingContract {
  readonly separator: '/' | '\\'
  readonly apiEncoding: 'utf-8' | 'utf-16le-win32-api'
  readonly caseSensitivity: 'case-insensitive-default' | 'case-insensitive' | 'case-sensitive'
  readonly unicodeNormalization: 'nfd-preserving-apfs' | 'nfc-preserving'
  readonly supportsSpacesAndNonAscii: true
  readonly maxRelativeArtifactPathLength: 240
  readonly enforcesCaseInsensitiveArtifactUniqueness: true
  readonly rejectsWindowsReservedDeviceNames: true
}

export interface PermissionsAclContract {
  readonly model: 'posix-mode' | 'windows-acl'
  readonly privateDirMode: number | null
  readonly privateFileMode: number | null
  readonly executableFileMode: number | null
  readonly posixMaskAssertionApplicable: boolean
  readonly windowsAclPolicy: string | null
  readonly directorySymlinksWithoutElevation: boolean
  readonly keychainDependency: 'never-required'
}

export interface LoggingContract {
  readonly defaultLogDir: string
  readonly consoleTraceDir: string
  readonly encoding: 'utf-8'
  readonly lineEnding: '\n' | '\r\n'
  readonly redactionRequired: true
  readonly neverLogsLaunchNonce: true
}

export interface RollbackContract {
  readonly registryDatabase: 'installed.sqlite'
  readonly slotLayout: 'objects/<uuid>'
  readonly backupSnapshotPath: 'recovery/<planId>/before.sqlite'
  readonly atomicSwapMechanism: 'sqlite-transaction-and-rename'
  readonly readOnlyFdFsyncSupported: boolean
  readonly lockedFileRecoveryPolicy: 'drain-writers-and-fail-closed-busy'
  readonly recoveryEntrypoint: 'packages/gateway-packages/src/recover.mjs'
  readonly rollbackApi: 'packages/gateway-packages/src/index.mjs#planRollback'
}

export interface PlatformEnvironmentProfile {
  readonly environmentId: PlatformEnvironmentId
  readonly platformId: SupportedPlatformId
  readonly os: SupportedOsId
  readonly arch: SupportedArchId
  readonly displayMode: DisplayMode
  readonly supportTier: SupportTier
  readonly ciRunner: 'ubuntu-latest' | 'macos-latest' | 'windows-latest' | null
  readonly ciIncludedInDefaultMatrix: boolean
  readonly minEnvironment: MinEnvironmentSpec
  readonly runtimeProvenance: RuntimeProvenanceContract
  readonly directories: DirectoryContract
  readonly lifecycle: ServiceLifecycleContract
  readonly openHandler: OpenHandlerContract
  readonly pathContract: PathEncodingContract
  readonly permissionsContract: PermissionsAclContract
  readonly loggingContract: LoggingContract
  readonly rollbackContract: RollbackContract
}

export interface PlatformTargetSummary {
  readonly platformId: SupportedPlatformId
  readonly os: SupportedOsId
  readonly arch: SupportedArchId
  readonly supportTier: SupportTier
  readonly ciRunner: 'ubuntu-latest' | 'macos-latest' | 'windows-latest' | null
  readonly ciIncludedInDefaultMatrix: boolean
  readonly displayModes: readonly DisplayMode[]
  readonly defaultEnvironmentId: PlatformEnvironmentId
  readonly verificationCaveat: string
}

const MACOS_COMMON_RUNTIME_BASE = {
  distributionModes: Object.freeze(['portable-bundled-node24', 'workspace-node24'] as const),
  archMatchRequired: true as const,
  allowBinaryRenameSpoof: false as const,
  requiresNodeLicenseFile: true as const,
  nodeLicenseEnvVar: 'UNION_NODE_LICENSE' as const,
  catalogSignatureAlgorithm: 'ed25519' as const,
  fileDigestAlgorithm: 'sha256' as const,
  publisherKeyEnvVar: 'UNION_PUBLISHER_FILE' as const,
}

const MACOS_COMMON_DIRECTORIES: DirectoryContract = Object.freeze({
  unionStateDir: '~/.union',
  consoleStateDir: '~/.union/console',
  dataDirTemplate: '~/.union/console/data/<engineId>',
  packagesDirTemplate: '~/.union/console/packages',
  recoveryDirTemplate: '~/.union/console/packages/recovery/<planId>',
  logDirTemplate: '~/.union/logs',
  traceDirTemplate: '~/.union/console/trace',
  workbenchUserDataDir: '~/Library/Application Support/Union',
  desktopEntryDir: '~/Applications',
  tempDirEnvVars: Object.freeze(['TMPDIR']),
  stateDirEnvVars: Object.freeze(['UNI_STATE_DIR', 'UNI_CONSOLE_STATE_DIR'] as const),
})

const MACOS_COMMON_LIFECYCLE: ServiceLifecycleContract = Object.freeze({
  posixShellAvailable: true,
  releaseLaunchers: Object.freeze(['./unigateway', './UniGateway.command']),
  nonPosixWrapperRequired: false,
  gracefulStopSignal: 'SIGTERM',
  forceKillSignal: 'SIGKILL',
  singleInstanceLock: 'pid-probe-and-atomic-wx',
  headlessDaemonSupported: true,
  backgroundServiceMechanism: 'detached-posix-daemon-or-launchd-agent',
  workerForkRequiredEnvVars: Object.freeze(['PATH']),
  baselineGaps: Object.freeze([
    'v2.0.0 未完成后台持久化守护进程与 sleep/wake 重连验证，且缺少真实签名/公证验证 (#142)。',
  ]),
})

const MACOS_COMMON_OPEN_HANDLER: OpenHandlerContract = Object.freeze({
  supported: true,
  displayRequired: true,
  urlOpenCommand: '/usr/bin/open',
  fileAssociationMechanism: 'Info.plist-LaunchServices',
  fallbackBehavior: 'print-loopback-json-url',
})

const MACOS_COMMON_PATH: PathEncodingContract = Object.freeze({
  separator: '/',
  apiEncoding: 'utf-8',
  caseSensitivity: 'case-insensitive-default',
  unicodeNormalization: 'nfd-preserving-apfs',
  supportsSpacesAndNonAscii: true,
  maxRelativeArtifactPathLength: 240,
  enforcesCaseInsensitiveArtifactUniqueness: true,
  rejectsWindowsReservedDeviceNames: true,
})

const POSIX_PERMISSIONS: PermissionsAclContract = Object.freeze({
  model: 'posix-mode',
  privateDirMode: 0o700,
  privateFileMode: 0o600,
  executableFileMode: 0o755,
  posixMaskAssertionApplicable: true,
  windowsAclPolicy: null,
  directorySymlinksWithoutElevation: true,
  keychainDependency: 'never-required',
})

const POSIX_LOGGING: LoggingContract = Object.freeze({
  defaultLogDir: '~/.union/logs',
  consoleTraceDir: '~/.union/console/trace',
  encoding: 'utf-8',
  lineEnding: '\n',
  redactionRequired: true,
  neverLogsLaunchNonce: true,
})

const POSIX_ROLLBACK: RollbackContract = Object.freeze({
  registryDatabase: 'installed.sqlite',
  slotLayout: 'objects/<uuid>',
  backupSnapshotPath: 'recovery/<planId>/before.sqlite',
  atomicSwapMechanism: 'sqlite-transaction-and-rename',
  readOnlyFdFsyncSupported: true,
  lockedFileRecoveryPolicy: 'drain-writers-and-fail-closed-busy',
  recoveryEntrypoint: 'packages/gateway-packages/src/recover.mjs',
  rollbackApi: 'packages/gateway-packages/src/index.mjs#planRollback',
})

/**
 * Frozen platform environment contract table covering every supported OS/arch/display profile.
 */
export const PLATFORM_ENVIRONMENT_PROFILES: Readonly<Record<PlatformEnvironmentId, PlatformEnvironmentProfile>> = Object.freeze({
  'macos-arm64:desktop': Object.freeze({
    environmentId: 'macos-arm64:desktop',
    platformId: 'macos-arm64',
    os: 'darwin',
    arch: 'arm64',
    displayMode: 'desktop',
    supportTier: 'primary',
    ciRunner: 'macos-latest',
    ciIncludedInDefaultMatrix: true,
    minEnvironment: Object.freeze({
      osLabel: 'macOS 13.0+ (Apple Silicon)',
      minOsVersion: '13.0.0',
      minKernelOrBuild: 'Darwin 22.0.0',
      libcRequirement: null,
      requiredNodeMajor: 24,
      requiredNodeMinVersion: '24.0.0',
      optionalToolchains: Object.freeze(['lean@v4.36.0']),
    }),
    runtimeProvenance: Object.freeze({
      ...MACOS_COMMON_RUNTIME_BASE,
      executableFormat: 'Mach-O-arm64',
      verificationNotes: '本机或 CI macos-latest 实测验证；必须为原生 Mach-O arm64 运行时，禁止用 x64 转译冒充。',
    }),
    directories: MACOS_COMMON_DIRECTORIES,
    lifecycle: MACOS_COMMON_LIFECYCLE,
    openHandler: MACOS_COMMON_OPEN_HANDLER,
    pathContract: MACOS_COMMON_PATH,
    permissionsContract: POSIX_PERMISSIONS,
    loggingContract: POSIX_LOGGING,
    rollbackContract: POSIX_ROLLBACK,
  }),
  'macos-x64:desktop': Object.freeze({
    environmentId: 'macos-x64:desktop',
    platformId: 'macos-x64',
    os: 'darwin',
    arch: 'x64',
    displayMode: 'desktop',
    supportTier: 'secondary-unverified-ci',
    ciRunner: null,
    ciIncludedInDefaultMatrix: false,
    minEnvironment: Object.freeze({
      osLabel: 'macOS 13.0+ (Intel x86_64)',
      minOsVersion: '13.0.0',
      minKernelOrBuild: 'Darwin 22.0.0',
      libcRequirement: null,
      requiredNodeMajor: 24,
      requiredNodeMinVersion: '24.0.0',
      optionalToolchains: Object.freeze(['lean@v4.36.0']),
    }),
    runtimeProvenance: Object.freeze({
      ...MACOS_COMMON_RUNTIME_BASE,
      executableFormat: 'Mach-O-x86_64',
      verificationNotes:
        '当前 CI 矩阵尚未包含 Intel macOS 运行器；若无真实 macos-x64 宿主实测证据，必须显式标为未验证，严禁将 macos-arm64 产物改名为 macos-x64。',
    }),
    directories: MACOS_COMMON_DIRECTORIES,
    lifecycle: MACOS_COMMON_LIFECYCLE,
    openHandler: MACOS_COMMON_OPEN_HANDLER,
    pathContract: MACOS_COMMON_PATH,
    permissionsContract: POSIX_PERMISSIONS,
    loggingContract: POSIX_LOGGING,
    rollbackContract: POSIX_ROLLBACK,
  }),
  'windows-x64:desktop': Object.freeze({
    environmentId: 'windows-x64:desktop',
    platformId: 'windows-x64',
    os: 'win32',
    arch: 'x64',
    displayMode: 'desktop',
    supportTier: 'primary',
    ciRunner: 'windows-latest',
    ciIncludedInDefaultMatrix: true,
    minEnvironment: Object.freeze({
      osLabel: 'Windows 10 21H2+ / Windows 11 (x64)',
      minOsVersion: '10.0.19044',
      minKernelOrBuild: 'NT 10.0.19044',
      libcRequirement: null,
      requiredNodeMajor: 24,
      requiredNodeMinVersion: '24.0.0',
      optionalToolchains: Object.freeze(['lean@v4.36.0']),
    }),
    runtimeProvenance: Object.freeze({
      distributionModes: Object.freeze(['portable-bundled-node24', 'workspace-node24'] as const),
      executableFormat: 'PE32+-x86_64',
      archMatchRequired: true,
      allowBinaryRenameSpoof: false,
      requiresNodeLicenseFile: true,
      nodeLicenseEnvVar: 'UNION_NODE_LICENSE',
      catalogSignatureAlgorithm: 'ed25519',
      fileDigestAlgorithm: 'sha256',
      publisherKeyEnvVar: 'UNION_PUBLISHER_FILE',
      verificationNotes: '通过 CI windows-latest 实测；需要原生 PE32+ x64 Node 24 运行时，禁止依赖 Git Bash / WSL / /bin/sh。',
    }),
    directories: Object.freeze({
      unionStateDir: '%USERPROFILE%\\.union',
      consoleStateDir: '%USERPROFILE%\\.union\\console',
      dataDirTemplate: '%USERPROFILE%\\.union\\console\\data\\<engineId>',
      packagesDirTemplate: '%USERPROFILE%\\.union\\console\\packages',
      recoveryDirTemplate: '%USERPROFILE%\\.union\\console\\packages\\recovery\\<planId>',
      logDirTemplate: '%USERPROFILE%\\.union\\logs',
      traceDirTemplate: '%USERPROFILE%\\.union\\console\\trace',
      workbenchUserDataDir: '%LOCALAPPDATA%\\Union',
      desktopEntryDir: '%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs',
      tempDirEnvVars: Object.freeze(['TEMP', 'TMP']),
      stateDirEnvVars: Object.freeze(['UNI_STATE_DIR', 'UNI_CONSOLE_STATE_DIR'] as const),
    }),
    lifecycle: Object.freeze({
      posixShellAvailable: false,
      releaseLaunchers: Object.freeze(['.\\unigateway.cmd', '.\\unigateway.exe']),
      nonPosixWrapperRequired: true,
      gracefulStopSignal: 'IPC_SHUTDOWN_WITH_TERMINATE_PROCESS',
      forceKillSignal: 'TERMINATE_PROCESS',
      singleInstanceLock: 'pid-probe-and-atomic-wx',
      headlessDaemonSupported: true,
      backgroundServiceMechanism: 'detached-win32-process-no-console',
      workerForkRequiredEnvVars: Object.freeze(['PATH', 'SystemRoot', 'COMSPEC', 'WINDIR']),
      baselineGaps: Object.freeze([
        'v2.0.0 package-release.mjs 生成 POSIX /bin/sh 包装脚本，无法在原生 cmd/PowerShell 运行 (#143)。',
        'v2.0.0 gateway-supervisor/src/process.mjs 仅透传 { PATH } 导致 Windows Winsock 缺少 SystemRoot (#143)。',
        'v2.0.0 gateway-packages/src/recover.mjs 对只读 fd 调用 fsyncSync 在 Windows FlushFileBuffers 触发 EPERM (#143)。',
      ]),
    }),
    openHandler: Object.freeze({
      supported: true,
      displayRequired: true,
      urlOpenCommand: 'cmd.exe /c start ""',
      fileAssociationMechanism: 'HKCU\\Software\\Classes',
      fallbackBehavior: 'print-loopback-json-url',
    }),
    pathContract: Object.freeze({
      separator: '\\',
      apiEncoding: 'utf-16le-win32-api',
      caseSensitivity: 'case-insensitive',
      unicodeNormalization: 'nfc-preserving',
      supportsSpacesAndNonAscii: true,
      maxRelativeArtifactPathLength: 240,
      enforcesCaseInsensitiveArtifactUniqueness: true,
      rejectsWindowsReservedDeviceNames: true,
    }),
    permissionsContract: Object.freeze({
      model: 'windows-acl',
      privateDirMode: null,
      privateFileMode: null,
      executableFileMode: null,
      posixMaskAssertionApplicable: false,
      windowsAclPolicy: 'icacls-current-user-sid-no-inheritance',
      directorySymlinksWithoutElevation: false,
      keychainDependency: 'never-required',
    }),
    loggingContract: Object.freeze({
      defaultLogDir: '%USERPROFILE%\\.union\\logs',
      consoleTraceDir: '%USERPROFILE%\\.union\\console\\trace',
      encoding: 'utf-8',
      lineEnding: '\r\n',
      redactionRequired: true,
      neverLogsLaunchNonce: true,
    }),
    rollbackContract: Object.freeze({
      registryDatabase: 'installed.sqlite',
      slotLayout: 'objects/<uuid>',
      backupSnapshotPath: 'recovery/<planId>/before.sqlite',
      atomicSwapMechanism: 'sqlite-transaction-and-rename',
      readOnlyFdFsyncSupported: false,
      lockedFileRecoveryPolicy: 'drain-writers-and-fail-closed-busy',
      recoveryEntrypoint: 'packages/gateway-packages/src/recover.mjs',
      rollbackApi: 'packages/gateway-packages/src/index.mjs#planRollback',
    }),
  }),
  'linux-x64:desktop': Object.freeze({
    environmentId: 'linux-x64:desktop',
    platformId: 'linux-x64',
    os: 'linux',
    arch: 'x64',
    displayMode: 'desktop',
    supportTier: 'primary',
    ciRunner: 'ubuntu-latest',
    ciIncludedInDefaultMatrix: true,
    minEnvironment: Object.freeze({
      osLabel: 'Linux x86_64 Desktop (Ubuntu 20.04+ / Debian 11+)',
      minOsVersion: '5.4.0',
      minKernelOrBuild: 'Linux 5.4 / glibc 2.31',
      libcRequirement: 'glibc >= 2.31',
      requiredNodeMajor: 24,
      requiredNodeMinVersion: '24.0.0',
      optionalToolchains: Object.freeze(['lean@v4.36.0']),
    }),
    runtimeProvenance: Object.freeze({
      distributionModes: Object.freeze(['portable-bundled-node24', 'workspace-node24'] as const),
      executableFormat: 'ELF64-x86_64',
      archMatchRequired: true,
      allowBinaryRenameSpoof: false,
      requiresNodeLicenseFile: true,
      nodeLicenseEnvVar: 'UNION_NODE_LICENSE',
      catalogSignatureAlgorithm: 'ed25519',
      fileDigestAlgorithm: 'sha256',
      publisherKeyEnvVar: 'UNION_PUBLISHER_FILE',
      verificationNotes: '通过 ubuntu-latest CI 与带图形会话或 Xvfb 环境验证；必须使用原生 ELF64 x86_64 Node 24。',
    }),
    directories: Object.freeze({
      unionStateDir: '~/.union',
      consoleStateDir: '~/.union/console',
      dataDirTemplate: '~/.union/console/data/<engineId>',
      packagesDirTemplate: '~/.union/console/packages',
      recoveryDirTemplate: '~/.union/console/packages/recovery/<planId>',
      logDirTemplate: '~/.union/logs',
      traceDirTemplate: '~/.union/console/trace',
      workbenchUserDataDir: '$XDG_DATA_HOME/union (~/.local/share/union)',
      desktopEntryDir: '$XDG_DATA_HOME/applications (~/.local/share/applications)',
      tempDirEnvVars: Object.freeze(['TMPDIR']),
      stateDirEnvVars: Object.freeze(['UNI_STATE_DIR', 'UNI_CONSOLE_STATE_DIR'] as const),
    }),
    lifecycle: Object.freeze({
      posixShellAvailable: true,
      releaseLaunchers: Object.freeze(['./unigateway']),
      nonPosixWrapperRequired: false,
      gracefulStopSignal: 'SIGTERM',
      forceKillSignal: 'SIGKILL',
      singleInstanceLock: 'pid-probe-and-atomic-wx',
      headlessDaemonSupported: true,
      backgroundServiceMechanism: 'detached-posix-daemon-or-systemd-user',
      workerForkRequiredEnvVars: Object.freeze(['PATH']),
      baselineGaps: Object.freeze([
        'v2.0.0 尚未提供 .desktop 桌面入口生成与 XDG 目录适配 (#144)。',
      ]),
    }),
    openHandler: Object.freeze({
      supported: true,
      displayRequired: true,
      urlOpenCommand: 'xdg-open',
      fileAssociationMechanism: 'freedesktop-desktop-entry-xdg-mime',
      fallbackBehavior: 'print-loopback-json-url',
    }),
    pathContract: Object.freeze({
      separator: '/',
      apiEncoding: 'utf-8',
      caseSensitivity: 'case-sensitive',
      unicodeNormalization: 'nfc-preserving',
      supportsSpacesAndNonAscii: true,
      maxRelativeArtifactPathLength: 240,
      enforcesCaseInsensitiveArtifactUniqueness: true,
      rejectsWindowsReservedDeviceNames: true,
    }),
    permissionsContract: POSIX_PERMISSIONS,
    loggingContract: POSIX_LOGGING,
    rollbackContract: POSIX_ROLLBACK,
  }),
  'linux-x64:headless': Object.freeze({
    environmentId: 'linux-x64:headless',
    platformId: 'linux-x64',
    os: 'linux',
    arch: 'x64',
    displayMode: 'headless',
    supportTier: 'primary',
    ciRunner: 'ubuntu-latest',
    ciIncludedInDefaultMatrix: true,
    minEnvironment: Object.freeze({
      osLabel: 'Linux x86_64 Headless Server / Container (glibc 2.31+)',
      minOsVersion: '5.4.0',
      minKernelOrBuild: 'Linux 5.4 / glibc 2.31 (no DISPLAY/WAYLAND_DISPLAY/systemd required)',
      libcRequirement: 'glibc >= 2.31',
      requiredNodeMajor: 24,
      requiredNodeMinVersion: '24.0.0',
      optionalToolchains: Object.freeze(['lean@v4.36.0']),
    }),
    runtimeProvenance: Object.freeze({
      distributionModes: Object.freeze(['portable-bundled-node24', 'workspace-node24'] as const),
      executableFormat: 'ELF64-x86_64',
      archMatchRequired: true,
      allowBinaryRenameSpoof: false,
      requiresNodeLicenseFile: true,
      nodeLicenseEnvVar: 'UNION_NODE_LICENSE',
      catalogSignatureAlgorithm: 'ed25519',
      fileDigestAlgorithm: 'sha256',
      publisherKeyEnvVar: 'UNION_PUBLISHER_FILE',
      verificationNotes: '默认在无 DISPLAY、无浏览器、无 systemd 的容器与 CI ubuntu-latest 上验证。',
    }),
    directories: Object.freeze({
      unionStateDir: '~/.union',
      consoleStateDir: '~/.union/console',
      dataDirTemplate: '~/.union/console/data/<engineId>',
      packagesDirTemplate: '~/.union/console/packages',
      recoveryDirTemplate: '~/.union/console/packages/recovery/<planId>',
      logDirTemplate: '~/.union/logs',
      traceDirTemplate: '~/.union/console/trace',
      workbenchUserDataDir: '$XDG_DATA_HOME/union (~/.local/share/union)',
      desktopEntryDir: null,
      tempDirEnvVars: Object.freeze(['TMPDIR']),
      stateDirEnvVars: Object.freeze(['UNI_STATE_DIR', 'UNI_CONSOLE_STATE_DIR'] as const),
    }),
    lifecycle: Object.freeze({
      posixShellAvailable: true,
      releaseLaunchers: Object.freeze(['./unigateway']),
      nonPosixWrapperRequired: false,
      gracefulStopSignal: 'SIGTERM',
      forceKillSignal: 'SIGKILL',
      singleInstanceLock: 'pid-probe-and-atomic-wx',
      headlessDaemonSupported: true,
      backgroundServiceMechanism: 'detached-posix-daemon-without-systemd',
      workerForkRequiredEnvVars: Object.freeze(['PATH']),
      baselineGaps: Object.freeze([
        '无头环境默认以 mode: headless 启动并拒绝隐式拉起浏览器 (#105, #144)。',
      ]),
    }),
    openHandler: Object.freeze({
      supported: false,
      displayRequired: false,
      urlOpenCommand: null,
      fileAssociationMechanism: null,
      fallbackBehavior: 'print-loopback-json-url',
    }),
    pathContract: Object.freeze({
      separator: '/',
      apiEncoding: 'utf-8',
      caseSensitivity: 'case-sensitive',
      unicodeNormalization: 'nfc-preserving',
      supportsSpacesAndNonAscii: true,
      maxRelativeArtifactPathLength: 240,
      enforcesCaseInsensitiveArtifactUniqueness: true,
      rejectsWindowsReservedDeviceNames: true,
    }),
    permissionsContract: POSIX_PERMISSIONS,
    loggingContract: POSIX_LOGGING,
    rollbackContract: POSIX_ROLLBACK,
  }),
})

export const PLATFORM_TARGETS: Readonly<Record<SupportedPlatformId, PlatformTargetSummary>> = Object.freeze({
  'macos-arm64': Object.freeze({
    platformId: 'macos-arm64',
    os: 'darwin',
    arch: 'arm64',
    supportTier: 'primary',
    ciRunner: 'macos-latest',
    ciIncludedInDefaultMatrix: true,
    displayModes: Object.freeze(['desktop'] as const),
    defaultEnvironmentId: 'macos-arm64:desktop',
    verificationCaveat: '已接入 CI macos-latest 及本机 arm64 实测；代码签名与公证状态需在 #142 单独标注。',
  }),
  'macos-x64': Object.freeze({
    platformId: 'macos-x64',
    os: 'darwin',
    arch: 'x64',
    supportTier: 'secondary-unverified-ci',
    ciRunner: null,
    ciIncludedInDefaultMatrix: false,
    displayModes: Object.freeze(['desktop'] as const),
    defaultEnvironmentId: 'macos-x64:desktop',
    verificationCaveat: '未接入默认 CI 矩阵；缺少 Intel macOS 实机时必须明确标为未验证，严禁用 arm64 产物改名代替。',
  }),
  'windows-x64': Object.freeze({
    platformId: 'windows-x64',
    os: 'win32',
    arch: 'x64',
    supportTier: 'primary',
    ciRunner: 'windows-latest',
    ciIncludedInDefaultMatrix: true,
    displayModes: Object.freeze(['desktop'] as const),
    defaultEnvironmentId: 'windows-x64:desktop',
    verificationCaveat: '通过 CI windows-latest 实测；无本地 Windows 宿主时必须在交付报告区分 CI 实测与本地未覆盖项。',
  }),
  'linux-x64': Object.freeze({
    platformId: 'linux-x64',
    os: 'linux',
    arch: 'x64',
    supportTier: 'primary',
    ciRunner: 'ubuntu-latest',
    ciIncludedInDefaultMatrix: true,
    displayModes: Object.freeze(['desktop', 'headless'] as const),
    defaultEnvironmentId: 'linux-x64:headless',
    verificationCaveat: '通过 CI ubuntu-latest 与 Linux 容器分别验证 headless（无 DISPLAY/systemd）与 desktop 路径。',
  }),
})

export interface UnsupportedPlatformRecord {
  readonly id: string
  readonly os: string
  readonly arch: string
  readonly status: 'unsupported'
  readonly reason: string
}

/**
 * Explicit catalog of common non-target architectures that must be rejected cleanly
 * and never marked as supported without verified native builds and test evidence.
 */
export const UNSUPPORTED_PLATFORM_CATALOG: readonly UnsupportedPlatformRecord[] = Object.freeze([
  Object.freeze({
    id: 'linux-arm64',
    os: 'linux',
    arch: 'arm64',
    status: 'unsupported',
    reason: 'Union 2.1 未建立 Linux arm64 原生构建、CI 运行器与验证证据，不得宣称支持。',
  }),
  Object.freeze({
    id: 'linux-ia32',
    os: 'linux',
    arch: 'ia32',
    status: 'unsupported',
    reason: '不支持 32 位 Linux 架构。',
  }),
  Object.freeze({
    id: 'windows-arm64',
    os: 'win32',
    arch: 'arm64',
    status: 'unsupported',
    reason: 'Union 2.1 未建立 Windows arm64 原生构建与 ACL/安装实测证据，不得宣称支持。',
  }),
  Object.freeze({
    id: 'windows-ia32',
    os: 'win32',
    arch: 'ia32',
    status: 'unsupported',
    reason: '不支持 32 位 Windows 架构。',
  }),
  Object.freeze({
    id: 'macos-ia32',
    os: 'darwin',
    arch: 'ia32',
    status: 'unsupported',
    reason: 'macOS 已停止 32 位支持。',
  }),
  Object.freeze({
    id: 'freebsd-x64',
    os: 'freebsd',
    arch: 'x64',
    status: 'unsupported',
    reason: '不支持 FreeBSD 操作系统。',
  }),
])

// ---------- 2. Machine-Readable CI Applicability Matrix for #114 ----------

export type CiGroupId = 'basic/core' | 'basic/plugins' | 'performance' | 'security' | 'multi-platform'

export interface CiCapabilityRule {
  readonly id: string
  readonly ciGroup: CiGroupId
  readonly description: string
  readonly applicability: Readonly<Record<PlatformEnvironmentId, {
    readonly status: CiApplicabilityStatus
    readonly reason: string
    readonly replacementCapabilityId?: string
  }>>
}

function allEnvironments(
  status: CiApplicabilityStatus,
  reason: string,
): Readonly<Record<PlatformEnvironmentId, { readonly status: CiApplicabilityStatus; readonly reason: string }>> {
  const entry = Object.freeze({ status, reason })
  return Object.freeze({
    'macos-arm64:desktop': entry,
    'macos-x64:desktop': entry,
    'windows-x64:desktop': entry,
    'linux-x64:desktop': entry,
    'linux-x64:headless': entry,
  })
}

/**
 * Frozen capability-by-environment matrix directly aligned with `scripts/ci/groups.json`
 * and multi-platform acceptance criteria (#114, #116, #141).
 */
export const CI_CAPABILITY_MATRIX: readonly CiCapabilityRule[] = Object.freeze([
  Object.freeze({
    id: 'platform-contracts',
    ciGroup: 'basic/core',
    description: '平台契约、清单校验与版本化管理契约确定性测试',
    applicability: allEnvironments('required', '所有受支持平台必测核心契约测试。'),
  }),
  Object.freeze({
    id: 'unigateway-headless-daemon',
    ciGroup: 'basic/core',
    description: 'UniGateway 无头守护进程、单实例锁与健康探针测试',
    applicability: allEnvironments('required', '桌面与无头环境均必须支持 headless 守护进程。'),
  }),
  Object.freeze({
    id: 'engine-host-posix-signals',
    ciGroup: 'basic/core',
    description: 'POSIX SIGTERM 优雅退出信号断言 (example.test.mjs)',
    applicability: Object.freeze({
      'macos-arm64:desktop': Object.freeze({ status: 'required', reason: 'POSIX 平台支持 SIGTERM 优雅退出断言。' }),
      'macos-x64:desktop': Object.freeze({ status: 'required', reason: 'POSIX 平台支持 SIGTERM 优雅退出断言。' }),
      'windows-x64:desktop': Object.freeze({
        status: 'not_applicable',
        reason: 'Windows child.kill 使用 TerminateProcess，不支持 POSIX SIGTERM 退出码语义（对齐 groups.json）。',
        replacementCapabilityId: 'windows-nonposix-process-lifecycle',
      }),
      'linux-x64:desktop': Object.freeze({ status: 'required', reason: 'POSIX 平台支持 SIGTERM 优雅退出断言。' }),
      'linux-x64:headless': Object.freeze({ status: 'required', reason: 'POSIX 无头平台支持 SIGTERM 优雅退出断言。' }),
    }),
  }),
  Object.freeze({
    id: 'gateway-packages-posix-recovery',
    ciGroup: 'basic/core',
    description: 'POSIX 只读文件描述符 fsyncSync 更新恢复测试 (update.test.mjs)',
    applicability: Object.freeze({
      'macos-arm64:desktop': Object.freeze({ status: 'required', reason: 'POSIX 支持只读 fd fsyncSync。' }),
      'macos-x64:desktop': Object.freeze({ status: 'required', reason: 'POSIX 支持只读 fd fsyncSync。' }),
      'windows-x64:desktop': Object.freeze({
        status: 'not_applicable',
        reason: 'Windows FlushFileBuffers 对只读 fd 触发 EPERM（对齐 groups.json），由 Windows 原生恢复检查覆盖。',
        replacementCapabilityId: 'windows-locked-file-recovery',
      }),
      'linux-x64:desktop': Object.freeze({ status: 'required', reason: 'POSIX 支持只读 fd fsyncSync。' }),
      'linux-x64:headless': Object.freeze({ status: 'required', reason: 'POSIX 支持只读 fd fsyncSync。' }),
    }),
  }),
  Object.freeze({
    id: 'gateway-console-posix-mode-bits',
    ciGroup: 'basic/core',
    description: 'POSIX 0o077/0o600/0o700 权限掩码断言 (console.test.mjs, trace.test.mjs)',
    applicability: Object.freeze({
      'macos-arm64:desktop': Object.freeze({ status: 'required', reason: 'POSIX 文件权限位可由 stat.mode & 0o077 验证。' }),
      'macos-x64:desktop': Object.freeze({ status: 'required', reason: 'POSIX 文件权限位可由 stat.mode & 0o077 验证。' }),
      'windows-x64:desktop': Object.freeze({
        status: 'not_applicable',
        reason: 'NTFS 不使用 POSIX mode bits 保护凭据（对齐 groups.json），必须改由 Windows ACL 检查替代。',
        replacementCapabilityId: 'windows-acl-credential-isolation',
      }),
      'linux-x64:desktop': Object.freeze({ status: 'required', reason: 'POSIX 文件权限位可由 stat.mode & 0o077 验证。' }),
      'linux-x64:headless': Object.freeze({ status: 'required', reason: 'POSIX 文件权限位可由 stat.mode & 0o077 验证。' }),
    }),
  }),
  Object.freeze({
    id: 'operation-entries-standalone-posix',
    ciGroup: 'basic/plugins',
    description: '目录符号链接（非提权）独立入口测试 (standalone.test.mjs)',
    applicability: Object.freeze({
      'macos-arm64:desktop': Object.freeze({ status: 'required', reason: 'POSIX 允许普通用户创建目录符号链接。' }),
      'macos-x64:desktop': Object.freeze({ status: 'required', reason: 'POSIX 允许普通用户创建目录符号链接。' }),
      'windows-x64:desktop': Object.freeze({
        status: 'not_applicable',
        reason: 'Windows 创建 dir symlink 默认需要管理员/开发者模式权限（对齐 groups.json）。',
      }),
      'linux-x64:desktop': Object.freeze({ status: 'required', reason: 'POSIX 允许普通用户创建目录符号链接。' }),
      'linux-x64:headless': Object.freeze({ status: 'required', reason: 'POSIX 允许普通用户创建目录符号链接。' }),
    }),
  }),
  Object.freeze({
    id: 'windows-nonposix-process-lifecycle',
    ciGroup: 'multi-platform',
    description: 'Windows 非 POSIX 启动器（无 /bin/sh）、SystemRoot 进程环境与进程树清理',
    applicability: Object.freeze({
      'macos-arm64:desktop': Object.freeze({ status: 'not_applicable', reason: 'macOS 为 POSIX 环境，使用 POSIX 启动与信号路径。' }),
      'macos-x64:desktop': Object.freeze({ status: 'not_applicable', reason: 'macOS 为 POSIX 环境，使用 POSIX 启动与信号路径。' }),
      'windows-x64:desktop': Object.freeze({ status: 'required', reason: 'Windows x64 必测非 POSIX 启动包装、Winsock SystemRoot 透传与进程清理 (#143)。' }),
      'linux-x64:desktop': Object.freeze({ status: 'not_applicable', reason: 'Linux 为 POSIX 环境，使用 POSIX 启动与信号路径。' }),
      'linux-x64:headless': Object.freeze({ status: 'not_applicable', reason: 'Linux 为 POSIX 环境，使用 POSIX 启动与信号路径。' }),
    }),
  }),
  Object.freeze({
    id: 'windows-acl-credential-isolation',
    ciGroup: 'security',
    description: 'Windows NTFS ACL 当前用户独占权限校验（替代 chmod 0o600）',
    applicability: Object.freeze({
      'macos-arm64:desktop': Object.freeze({ status: 'not_applicable', reason: 'macOS 使用 POSIX 0o600/0o700 模式位检查。' }),
      'macos-x64:desktop': Object.freeze({ status: 'not_applicable', reason: 'macOS 使用 POSIX 0o600/0o700 模式位检查。' }),
      'windows-x64:desktop': Object.freeze({ status: 'required', reason: 'Windows x64 必须验证私有凭据与状态目录仅授予当前用户 SID 且禁用继承 (#143, #120)。' }),
      'linux-x64:desktop': Object.freeze({ status: 'not_applicable', reason: 'Linux 使用 POSIX 0o600/0o700 模式位检查。' }),
      'linux-x64:headless': Object.freeze({ status: 'not_applicable', reason: 'Linux 使用 POSIX 0o600/0o700 模式位检查。' }),
    }),
  }),
  Object.freeze({
    id: 'windows-locked-file-recovery',
    ciGroup: 'multi-platform',
    description: 'Windows 文件占用 / SQLite 句柄锁检测与失败回退恢复',
    applicability: Object.freeze({
      'macos-arm64:desktop': Object.freeze({ status: 'not_applicable', reason: 'macOS 由 POSIX 更新与恢复检查覆盖。' }),
      'macos-x64:desktop': Object.freeze({ status: 'not_applicable', reason: 'macOS 由 POSIX 更新与恢复检查覆盖。' }),
      'windows-x64:desktop': Object.freeze({ status: 'required', reason: 'Windows x64 必测文件占用时的安全中止、锁检测与回退恢复 (#143)。' }),
      'linux-x64:desktop': Object.freeze({ status: 'not_applicable', reason: 'Linux 由 POSIX 更新与恢复检查覆盖。' }),
      'linux-x64:headless': Object.freeze({ status: 'not_applicable', reason: 'Linux 由 POSIX 更新与恢复检查覆盖。' }),
    }),
  }),
  Object.freeze({
    id: 'gui-open-handler-and-desktop-entry',
    ciGroup: 'basic/plugins',
    description: '系统 URL/文件打开句柄、浏览器 UI 启动与桌面入口（.command / Start Menu / .desktop）',
    applicability: Object.freeze({
      'macos-arm64:desktop': Object.freeze({ status: 'required', reason: 'macOS 桌面必测 /usr/bin/open 与 UniGateway.command 双击/重开路径 (#142)。' }),
      'macos-x64:desktop': Object.freeze({ status: 'required', reason: 'macOS Intel 桌面需测 /usr/bin/open 与 UniGateway.command 路径 (#142)。' }),
      'windows-x64:desktop': Object.freeze({ status: 'required', reason: 'Windows 桌面必测系统打开方式与失败时 URL 回退路径 (#143)。' }),
      'linux-x64:desktop': Object.freeze({ status: 'required', reason: 'Linux 桌面必测 xdg-open 与 .desktop 用户目录入口 (#144)。' }),
      'linux-x64:headless': Object.freeze({
        status: 'not_applicable',
        reason: '无头 Linux 不存在 DISPLAY/WAYLAND_DISPLAY 与桌面浏览器，GUI 启动与桌面入口标记为 not_applicable，CLI 必须回退输出回环 URL 而不报错 (#144)。',
      }),
    }),
  }),
  Object.freeze({
    id: 'desktop-workbench-gui-window',
    ciGroup: 'basic/plugins',
    description: 'Union 独立工作台与 VS Code 宿主图形窗口渲染/打开测试',
    applicability: Object.freeze({
      'macos-arm64:desktop': Object.freeze({ status: 'required', reason: 'macOS 桌面环境必测 GUI 窗口与真实宿主。' }),
      'macos-x64:desktop': Object.freeze({ status: 'required', reason: 'macOS Intel 桌面环境需测 GUI 窗口与真实宿主。' }),
      'windows-x64:desktop': Object.freeze({ status: 'required', reason: 'Windows 桌面环境必测 GUI 窗口与真实宿主。' }),
      'linux-x64:desktop': Object.freeze({ status: 'required', reason: 'Linux 桌面（或 Xvfb）环境必测 GUI 窗口。' }),
      'linux-x64:headless': Object.freeze({
        status: 'not_applicable',
        reason: '无头 Linux 无图形会话，GUI 窗口与交互检查不适用（需由 linux-x64:desktop 单独覆盖）。',
      }),
    }),
  }),
  Object.freeze({
    id: 'non-ascii-and-space-paths',
    ciGroup: 'multi-platform',
    description: '临时用户目录下的空格与非 ASCII（中文）路径读写、锁和恢复测试',
    applicability: allEnvironments('required', '所有受支持平台（含桌面与无头）均必测空格与非 ASCII 路径。'),
  }),
  Object.freeze({
    id: 'native-runtime-provenance-check',
    ciGroup: 'security',
    description: '原生架构运行时匹配、Ed25519 签名、SHA-256 摘要与禁止跨架构改名检验',
    applicability: allEnvironments('required', '所有受支持平台均必测运行时来源与真实架构校验。'),
  }),
])

const CI_CAPABILITY_BY_ID = new Map<string, CiCapabilityRule>(
  CI_CAPABILITY_MATRIX.map(rule => [rule.id, rule]),
)

// ---------- 3. Type Guards & Lookup Helpers ----------

export function isSupportedPlatformId(value: unknown): value is SupportedPlatformId {
  return typeof value === 'string' && Object.hasOwn(PLATFORM_TARGETS, value)
}

export function isSupportedEnvironmentId(value: unknown): value is PlatformEnvironmentId {
  return typeof value === 'string' && Object.hasOwn(PLATFORM_ENVIRONMENT_PROFILES, value)
}

export function normalizeOsName(rawOs: unknown): string {
  if (typeof rawOs !== 'string') return ''
  const lower = rawOs.trim().toLowerCase()
  if (lower === 'macos' || lower === 'osx' || lower === 'darwin') return 'darwin'
  if (lower === 'windows' || lower === 'win32' || lower === 'win') return 'win32'
  if (lower === 'linux') return 'linux'
  return lower
}

export function formatPlatformId(os: string, arch: string): string {
  const normOs = normalizeOsName(os)
  const labelOs = normOs === 'darwin' ? 'macos' : normOs === 'win32' ? 'windows' : normOs
  return `${labelOs}-${String(arch).trim().toLowerCase()}`
}

export function getPlatformTarget(platformId: string): PlatformTargetSummary {
  if (!isSupportedPlatformId(platformId)) {
    failPlatform('UNSUPPORTED_PLATFORM', 'platformId', '未在支持矩阵中声明的平台目标', { platformId })
  }
  return PLATFORM_TARGETS[platformId]
}

export function getEnvironmentProfile(environmentId: string): PlatformEnvironmentProfile {
  if (!isSupportedEnvironmentId(environmentId)) {
    failPlatform('UNSUPPORTED_PLATFORM', 'environmentId', '未在支持矩阵中声明的运行环境配置', { environmentId })
  }
  return PLATFORM_ENVIRONMENT_PROFILES[environmentId]
}

// ---------- 4. Validators (Positive & Negative Enforcers) ----------

function parseNumericVersion(raw: string, path: string): readonly number[] {
  const trimmed = raw.trim().replace(/^v/i, '')
  if (!/^\d+(?:\.\d+){1,3}$/.test(trimmed)) {
    failPlatform('INVALID_PLATFORM_CONTRACT', path, '无效的版本号格式')
  }
  return Object.freeze(trimmed.split('.').map(part => Number(part)))
}

export function compareVersions(actual: string, minimum: string, path = 'osVersion'): number {
  const a = parseNumericVersion(actual, path)
  const b = parseNumericVersion(minimum, path)
  const len = Math.max(a.length, b.length)
  for (let i = 0; i < len; i++) {
    const av = a[i] ?? 0
    const bv = b[i] ?? 0
    if (av > bv) return 1
    if (av < bv) return -1
  }
  return 0
}

export interface PlatformTargetValidationInput {
  readonly os: string
  readonly arch: string
  readonly displayMode?: DisplayMode
  readonly osVersion?: string
  readonly nodeMajor?: number
  readonly binaryArch?: string
}

/**
 * Validates that a host/target descriptor belongs to the supported Union 2.1 matrix,
 * meets minimum OS and Node 24 requirements, and does not spoof architecture.
 */
export function validatePlatformTarget(raw: unknown): PlatformEnvironmentProfile {
  const input = assertPlainRecord(raw, 'target', [
    'os', 'arch', 'displayMode', 'osVersion', 'nodeMajor', 'binaryArch',
  ])
  const os = normalizeOsName(assertSafeNonEmptyString(input.os, 'target.os', 'UNSUPPORTED_PLATFORM'))
  const arch = assertSafeNonEmptyString(input.arch, 'target.arch', 'UNSUPPORTED_ARCHITECTURE').trim().toLowerCase()

  if (!SUPPORTED_OS_IDS.includes(os as SupportedOsId)) {
    failPlatform('UNSUPPORTED_PLATFORM', 'target.os', '不支持的操作系统目标', { os, arch })
  }
  if (!SUPPORTED_ARCH_IDS.includes(arch as SupportedArchId)) {
    failPlatform('UNSUPPORTED_ARCHITECTURE', 'target.arch', '不支持的 CPU 架构目标', { os, arch })
  }

  const platformId = formatPlatformId(os, arch)
  if (!isSupportedPlatformId(platformId)) {
    failPlatform('UNSUPPORTED_ARCHITECTURE', 'target.arch', '当前操作系统不支持该 CPU 架构目标', {
      platformId,
      os,
      arch,
    })
  }

  const targetSummary = PLATFORM_TARGETS[platformId]
  const displayMode = input.displayMode === undefined
    ? (platformId === 'linux-x64' ? 'headless' : 'desktop')
    : assertSafeNonEmptyString(input.displayMode, 'target.displayMode', 'UNSUPPORTED_DISPLAY_MODE')

  if (!DISPLAY_MODES.includes(displayMode as DisplayMode) || !targetSummary.displayModes.includes(displayMode as DisplayMode)) {
    failPlatform('UNSUPPORTED_DISPLAY_MODE', 'target.displayMode', '当前平台不支持该显示模式', {
      platformId,
      displayMode,
    })
  }

  const environmentId = `${platformId}:${displayMode}` as PlatformEnvironmentId
  const profile = PLATFORM_ENVIRONMENT_PROFILES[environmentId]

  if (input.binaryArch !== undefined) {
    const binaryArch = assertSafeNonEmptyString(input.binaryArch, 'target.binaryArch', 'ARCH_MISMATCH').trim().toLowerCase()
    if (binaryArch !== profile.arch) {
      failPlatform('ARCH_MISMATCH', 'target.binaryArch', '运行二进制架构与声明平台不一致，严禁跨架构改名冒充', {
        platformId,
        arch: binaryArch,
      })
    }
  }

  if (input.nodeMajor !== undefined) {
    if (typeof input.nodeMajor !== 'number' || !Number.isSafeInteger(input.nodeMajor) || input.nodeMajor < 1) {
      failPlatform('MISSING_RUNTIME', 'target.nodeMajor', '无效的 Node.js 主版本号', { platformId })
    }
    if (input.nodeMajor !== profile.minEnvironment.requiredNodeMajor) {
      failPlatform('MISSING_RUNTIME', 'target.nodeMajor', '缺少匹配的 Node.js 24 运行时', { platformId })
    }
  }

  if (input.osVersion !== undefined) {
    const osVersion = assertSafeNonEmptyString(input.osVersion, 'target.osVersion', 'MIN_OS_VERSION_NOT_MET')
    if (compareVersions(osVersion, profile.minEnvironment.minOsVersion, 'target.osVersion') < 0) {
      failPlatform('MIN_OS_VERSION_NOT_MET', 'target.osVersion', '操作系统版本低于最低支持要求', { platformId })
    }
  }

  return profile
}

export interface RuntimeProvenanceInput {
  readonly platformId: SupportedPlatformId
  readonly executableFormat: ExecutableBinaryFormat
  readonly binaryArch: string
  readonly nodeVersion: string
  readonly distributionMode: 'portable-bundled-node24' | 'workspace-node24'
  readonly sha256: string
  readonly signatureVerified: boolean
  readonly nodeLicensePresent: boolean
}

const SHA256_RE = /^[0-9a-f]{64}$/

/**
 * Validates runtime provenance metadata so cross-arch renames, missing Node 24,
 * missing license notices, or unsigned artifacts are rejected deterministically.
 */
export function validateRuntimeProvenance(raw: unknown): RuntimeProvenanceInput {
  const input = assertPlainRecord(raw, 'runtime', [
    'platformId',
    'executableFormat',
    'binaryArch',
    'nodeVersion',
    'distributionMode',
    'sha256',
    'signatureVerified',
    'nodeLicensePresent',
  ])
  const platformId = assertSafeNonEmptyString(input.platformId, 'runtime.platformId', 'UNSUPPORTED_PLATFORM')
  if (!isSupportedPlatformId(platformId)) {
    failPlatform('UNSUPPORTED_PLATFORM', 'runtime.platformId', '不支持的平台目标', { platformId })
  }
  const target = PLATFORM_TARGETS[platformId]
  const profile = PLATFORM_ENVIRONMENT_PROFILES[target.defaultEnvironmentId]

  const binaryArch = assertSafeNonEmptyString(input.binaryArch, 'runtime.binaryArch', 'ARCH_MISMATCH').trim().toLowerCase()
  if (binaryArch !== profile.arch) {
    failPlatform('ARCH_MISMATCH', 'runtime.binaryArch', '二进制真实架构与目标平台不匹配', {
      platformId,
      arch: binaryArch,
    })
  }

  const executableFormat = assertSafeNonEmptyString(
    input.executableFormat,
    'runtime.executableFormat',
    'INVALID_RUNTIME_PROVENANCE',
  )
  if (executableFormat !== profile.runtimeProvenance.executableFormat) {
    failPlatform('ARCH_MISMATCH', 'runtime.executableFormat', '可执行文件格式与目标平台不匹配', { platformId })
  }

  const nodeVersion = assertSafeNonEmptyString(input.nodeVersion, 'runtime.nodeVersion', 'MISSING_RUNTIME')
  const parsedNode = parseNumericVersion(nodeVersion, 'runtime.nodeVersion')
  if (parsedNode[0] !== profile.minEnvironment.requiredNodeMajor) {
    failPlatform('MISSING_RUNTIME', 'runtime.nodeVersion', '需要 Node.js 24 运行时', { platformId })
  }

  const distributionMode = assertSafeNonEmptyString(
    input.distributionMode,
    'runtime.distributionMode',
    'INVALID_RUNTIME_PROVENANCE',
  )
  if (
    distributionMode !== 'portable-bundled-node24' &&
    distributionMode !== 'workspace-node24'
  ) {
    failPlatform('INVALID_RUNTIME_PROVENANCE', 'runtime.distributionMode', '未知的运行时分发方式', { platformId })
  }

  const sha256 = assertSafeNonEmptyString(input.sha256, 'runtime.sha256', 'INVALID_RUNTIME_PROVENANCE')
  if (!SHA256_RE.test(sha256)) {
    failPlatform('INVALID_RUNTIME_PROVENANCE', 'runtime.sha256', '无效的 64 位小写 SHA-256 摘要', { platformId })
  }

  if (input.signatureVerified !== true) {
    failPlatform('INVALID_RUNTIME_PROVENANCE', 'runtime.signatureVerified', '便携发行运行时必须通过发布者签名校验', { platformId })
  }
  if (distributionMode === 'portable-bundled-node24' && input.nodeLicensePresent !== true) {
    failPlatform('INVALID_RUNTIME_PROVENANCE', 'runtime.nodeLicensePresent', '便携发行运行时必须随附 Node.js 许可文件', { platformId })
  }

  return Object.freeze({
    platformId,
    executableFormat: profile.runtimeProvenance.executableFormat,
    binaryArch,
    nodeVersion,
    distributionMode,
    sha256,
    signatureVerified: true,
    nodeLicensePresent: input.nodeLicensePresent === true,
  })
}

const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i
const CONTROL_CHAR_RE = /[\u0000-\u001f]/

function isWellFormedUtf16(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0
      if (next < 0xdc00 || next > 0xdfff) return false
      i++
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false
    }
  }
  return true
}

export interface PathValidationOptions {
  readonly kind?: 'relative-artifact' | 'user-path'
  readonly existingPaths?: readonly string[]
}

/**
 * Validates path encoding, traversal safety, Windows reserved device names, and
 * cross-platform case-insensitive collisions without rejecting valid spaces or non-ASCII paths.
 */
export function validatePlatformPath(
  platformId: string,
  rawPath: unknown,
  options: PathValidationOptions = {},
): string {
  const target = getPlatformTarget(platformId)
  const profile = PLATFORM_ENVIRONMENT_PROFILES[target.defaultEnvironmentId]
  const kind = options.kind ?? 'relative-artifact'

  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0') || CONTROL_CHAR_RE.test(rawPath)) {
    failPlatform('INVALID_PATH', 'path', '路径包含空值或控制字符', { platformId })
  }
  if (!isWellFormedUtf16(rawPath)) {
    failPlatform('INVALID_PATH', 'path', '路径包含无效 Unicode 代理对', { platformId })
  }

  const normalizedSlashes = rawPath.replaceAll('\\', '/')
  if (kind === 'relative-artifact') {
    if (
      normalizedSlashes.startsWith('/') ||
      /^[a-zA-Z]:/.test(normalizedSlashes) ||
      rawPath.length > profile.pathContract.maxRelativeArtifactPathLength
    ) {
      failPlatform('INVALID_PATH', 'path', '制品相对路径不得为绝对路径或超出长度上限', { platformId })
    }
    const segments = normalizedSlashes.split('/')
    for (const seg of segments) {
      if (
        !seg ||
        seg === '.' ||
        seg === '..' ||
        seg.endsWith('.') ||
        seg.endsWith(' ') ||
        WINDOWS_RESERVED_NAME_RE.test(seg)
      ) {
        failPlatform('INVALID_PATH', 'path', '路径段包含非法遍历、保留设备名或尾部点号', { platformId })
      }
    }
  } else {
    const segments = normalizedSlashes.split('/').filter(Boolean)
    if (segments.some(seg => seg === '..')) {
      failPlatform('INVALID_PATH', 'path', '用户路径不得包含未解析的 .. 遍历段', { platformId })
    }
    for (const seg of segments) {
      const bare = seg.replace(/^[a-zA-Z]:$/, '')
      if (bare && WINDOWS_RESERVED_NAME_RE.test(bare)) {
        failPlatform('INVALID_PATH', 'path', '路径包含 Windows 保留设备名', { platformId })
      }
    }
  }

  if (options.existingPaths) {
    const lowered = normalizedSlashes.toLowerCase()
    for (const existing of options.existingPaths) {
      if (typeof existing === 'string' && existing.replaceAll('\\', '/').toLowerCase() === lowered) {
        failPlatform('CASE_COLLISION', 'path', '路径在大小写不敏感文件系统上存在碰撞', { platformId })
      }
    }
  }

  return rawPath
}

export type PermissionAssertionInput =
  | {
      readonly kind: 'posix-mode'
      readonly mode: number
      readonly role: 'private-file' | 'private-dir' | 'executable'
    }
  | {
      readonly kind: 'windows-acl'
      readonly ownerMatchesCurrentUser: boolean
      readonly inheritanceDisabled: boolean
      readonly foreignPrincipalsCount: number
    }

/**
 * Validates file permission / ACL assertions strictly per OS security model.
 * Rejects claiming POSIX mode bits as sufficient on Windows and vice versa.
 */
export function validatePermissionAssertion(platformId: string, rawAssertion: unknown): {
  readonly status: 'passed'
  readonly model: 'posix-mode' | 'windows-acl'
} {
  const target = getPlatformTarget(platformId)
  const profile = PLATFORM_ENVIRONMENT_PROFILES[target.defaultEnvironmentId]
  const assertion = assertPlainRecord(rawAssertion, 'permission')
  const kind = assertSafeNonEmptyString(assertion.kind, 'permission.kind', 'INVALID_PLATFORM_CONTRACT')

  if (kind === 'posix-mode') {
    if (!profile.permissionsContract.posixMaskAssertionApplicable) {
      failPlatform(
        'NOT_APPLICABLE_ASSERTION',
        'permission.kind',
        'Windows 平台不适用 POSIX mode 权限位断言，必须改用 Windows ACL 校验',
        { platformId, applicabilityStatus: 'not_applicable' },
      )
    }
    const mode = assertion.mode
    const role = assertSafeNonEmptyString(assertion.role, 'permission.role', 'INVALID_PLATFORM_CONTRACT')
    if (typeof mode !== 'number' || !Number.isSafeInteger(mode) || mode < 0) {
      failPlatform('INSECURE_PERMISSIONS', 'permission.mode', '无效的 POSIX 文件权限位', { platformId })
    }
    const perms = mode & 0o777
    if (role === 'private-file' || role === 'private-dir') {
      if ((perms & 0o077) !== 0) {
        failPlatform('INSECURE_PERMISSIONS', 'permission.mode', '私有文件或目录暴露了组/其他用户权限位', { platformId })
      }
      if (role === 'private-dir' && (perms & 0o700) !== 0o700) {
        failPlatform('INSECURE_PERMISSIONS', 'permission.mode', '私有目录缺少所有者 rwx 权限', { platformId })
      }
      if (role === 'private-file' && (perms & 0o600) !== 0o600) {
        failPlatform('INSECURE_PERMISSIONS', 'permission.mode', '私有文件缺少所有者 rw 权限', { platformId })
      }
    } else if (role === 'executable') {
      if ((perms & 0o100) === 0 || (perms & 0o022) !== 0) {
        failPlatform('INSECURE_PERMISSIONS', 'permission.mode', '可执行文件权限位不安全或缺少执行位', { platformId })
      }
    } else {
      failPlatform('INVALID_PLATFORM_CONTRACT', 'permission.role', '未知的权限角色', { platformId })
    }
    return Object.freeze({ status: 'passed', model: 'posix-mode' })
  }

  if (kind === 'windows-acl') {
    if (profile.permissionsContract.model !== 'windows-acl') {
      failPlatform(
        'NOT_APPLICABLE_ASSERTION',
        'permission.kind',
        'POSIX 平台不适用 Windows ACL 断言',
        { platformId, applicabilityStatus: 'not_applicable' },
      )
    }
    if (assertion.ownerMatchesCurrentUser !== true) {
      failPlatform('INSECURE_PERMISSIONS', 'permission.ownerMatchesCurrentUser', 'Windows ACL 所有者与当前用户不匹配', { platformId })
    }
    if (assertion.inheritanceDisabled !== true) {
      failPlatform('INSECURE_PERMISSIONS', 'permission.inheritanceDisabled', '私有路径必须禁用 ACL 权限继承', { platformId })
    }
    if (
      typeof assertion.foreignPrincipalsCount !== 'number' ||
      !Number.isSafeInteger(assertion.foreignPrincipalsCount) ||
      assertion.foreignPrincipalsCount !== 0
    ) {
      failPlatform('INSECURE_PERMISSIONS', 'permission.foreignPrincipalsCount', '私有路径不得包含其他主体 ACE', { platformId })
    }
    return Object.freeze({ status: 'passed', model: 'windows-acl' })
  }

  failPlatform('INVALID_PLATFORM_CONTRACT', 'permission.kind', '未知的权限校验模型', { platformId })
}

// ---------- 5. CI Applicability Classification & False-Green Guard ----------

export interface CiCapabilityClassification {
  readonly capabilityId: string
  readonly ciGroup: CiGroupId
  readonly environmentId: string
  readonly status: CiApplicabilityStatus
  readonly reason: string
  readonly replacementCapabilityId?: string
}

/**
 * Classifies whether a CI capability/check is `required`, `not_applicable`, or `unsupported`
 * for a given target environment (or raw `os-arch` string).
 */
export function classifyCiCapability(
  capabilityId: string,
  environmentOrPlatform: string,
): CiCapabilityClassification {
  const cap = CI_CAPABILITY_BY_ID.get(capabilityId)
  if (!cap) {
    failPlatform('INVALID_PLATFORM_CONTRACT', 'capabilityId', '未注册的 CI 能力检查项')
  }

  let environmentId: PlatformEnvironmentId | null = null
  if (isSupportedEnvironmentId(environmentOrPlatform)) {
    environmentId = environmentOrPlatform
  } else if (isSupportedPlatformId(environmentOrPlatform)) {
    environmentId = PLATFORM_TARGETS[environmentOrPlatform].defaultEnvironmentId
  }

  if (!environmentId) {
    const knownUnsupported = UNSUPPORTED_PLATFORM_CATALOG.find(item => item.id === environmentOrPlatform)
    return Object.freeze({
      capabilityId,
      ciGroup: cap.ciGroup,
      environmentId: environmentOrPlatform,
      status: 'unsupported',
      reason: knownUnsupported?.reason ?? `目标平台/环境 "${environmentOrPlatform}" 不在受支持矩阵内。`,
    })
  }

  const rule = cap.applicability[environmentId]
  return Object.freeze({
    capabilityId,
    ciGroup: cap.ciGroup,
    environmentId,
    status: rule.status,
    reason: rule.reason,
    ...(rule.replacementCapabilityId ? { replacementCapabilityId: rule.replacementCapabilityId } : {}),
  })
}

export interface CiCheckResultRecord {
  readonly capabilityId: string
  readonly environmentId: string
  readonly status: CiCheckOutcome
  readonly passed: boolean
  readonly reason?: string
}

/**
 * Enforces zero-false-green semantics for #114/#116/#122:
 * `not_applicable`, `unsupported`, `pending`, `skipped`, `cancelled`, and `failed`
 * must NEVER be reported with `passed: true`.
 */
export function assertCiResultSemantics(rawResult: unknown): CiCheckResultRecord {
  const item = assertPlainRecord(rawResult, 'ciResult', [
    'capabilityId', 'environmentId', 'status', 'passed', 'reason',
  ])
  const capabilityId = assertSafeNonEmptyString(item.capabilityId, 'ciResult.capabilityId')
  const environmentId = assertSafeNonEmptyString(item.environmentId, 'ciResult.environmentId')
  const status = assertSafeNonEmptyString(item.status, 'ciResult.status') as CiCheckOutcome
  if (!CI_CHECK_OUTCOMES.includes(status)) {
    failPlatform('INVALID_PLATFORM_CONTRACT', 'ciResult.status', '无效的 CI 检查结果状态')
  }
  if (typeof item.passed !== 'boolean') {
    failPlatform('INVALID_PLATFORM_CONTRACT', 'ciResult.passed', 'passed 字段必须为布尔值')
  }

  if (status !== 'passed' && item.passed) {
    failPlatform(
      'FALSE_GREEN_STATUS',
      'ciResult.passed',
      `状态为 "${status}" 的检查绝不允许标记为 passed=true`,
      { environmentId },
    )
  }
  if (status === 'passed' && !item.passed) {
    failPlatform('FALSE_GREEN_STATUS', 'ciResult.passed', '状态为 "passed" 时 passed 必须为 true', { environmentId })
  }

  const classification = classifyCiCapability(capabilityId, environmentId)
  if (classification.status === 'unsupported' && status === 'passed') {
    failPlatform(
      'UNSUPPORTED_PLATFORM',
      'ciResult.environmentId',
      '不受支持的平台/架构绝不允许产生 passed 结果',
      { environmentId, applicabilityStatus: 'unsupported' },
    )
  }
  if (classification.status === 'not_applicable' && status === 'passed') {
    failPlatform(
      'FALSE_GREEN_STATUS',
      'ciResult.status',
      '不适用（not_applicable）的检查必须明确保留为 not_applicable，不得伪装为 passed',
      { environmentId, applicabilityStatus: 'not_applicable' },
    )
  }
  if (
    (status === 'not_applicable' || status === 'unsupported' || status === 'skipped' || status === 'pending') &&
    (typeof item.reason !== 'string' || !item.reason.trim())
  ) {
    failPlatform('INVALID_PLATFORM_CONTRACT', 'ciResult.reason', '非通过且非失败的状态必须附带可审计原因', {
      environmentId,
    })
  }

  return Object.freeze({
    capabilityId,
    environmentId,
    status,
    passed: item.passed,
    ...(typeof item.reason === 'string' && item.reason.trim() ? { reason: item.reason } : {}),
  })
}

export interface CiGroupsPlatformMatrix {
  readonly schemaVersion: typeof PLATFORM_MATRIX_SCHEMA_VERSION
  readonly supportedPlatforms: readonly PlatformTargetSummary[]
  readonly environments: readonly PlatformEnvironmentProfile[]
  readonly unsupportedPlatforms: readonly UnsupportedPlatformRecord[]
  readonly capabilities: readonly CiCapabilityRule[]
}

/**
 * Generates the complete machine-readable platform contract and CI applicability matrix
 * consumable by #114 (`scripts/ci/groups.json`, `select-groups.mjs`, `summarize.mjs`).
 */
export function buildCiGroupsPlatformMatrix(): CiGroupsPlatformMatrix {
  return Object.freeze({
    schemaVersion: PLATFORM_MATRIX_SCHEMA_VERSION,
    supportedPlatforms: Object.freeze(SUPPORTED_PLATFORM_IDS.map(id => PLATFORM_TARGETS[id])),
    environments: Object.freeze(PLATFORM_ENVIRONMENT_IDS.map(id => PLATFORM_ENVIRONMENT_PROFILES[id])),
    unsupportedPlatforms: UNSUPPORTED_PLATFORM_CATALOG,
    capabilities: CI_CAPABILITY_MATRIX,
  })
}
