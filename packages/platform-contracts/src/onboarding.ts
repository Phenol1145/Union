// Pure shared onboarding plan, confirmation, state-transition, screen-inventory,
// and checkpoint-recovery contract for Union 2.1 (#138, #115, #112).
// Zero Node.js or DOM built-in imports so @uni/platform-contracts stays portable across
// CLI wizard, GUI first-launch, unattended scripts, and browser/Vue adapters.

export const ONBOARDING_SCHEMA_VERSION = 1 as const

export const ONBOARDING_SURFACES = Object.freeze([
  'cli-wizard',
  'gui-first-launch',
  'unattended-script',
] as const)
export type OnboardingSurface = (typeof ONBOARDING_SURFACES)[number]

export const ONBOARDING_JOURNEYS = Object.freeze([
  'fresh-install',
  'add-component',
  'attach-existing',
  'remote-attach',
  'resume-recovery',
] as const)
export type OnboardingJourney = (typeof ONBOARDING_JOURNEYS)[number]

export const ONBOARDING_COMBINATIONS = Object.freeze([
  'cli-only',
  'cli-plus-ui',
  'cli-plus-workbench',
  'cli-plus-ui-workbench',
  'skip-for-now',
] as const)
export type OnboardingCombination = (typeof ONBOARDING_COMBINATIONS)[number]

export const ONBOARDING_PROFILES = Object.freeze([
  'knowledge',
  'research',
  'automation',
  'custom',
] as const)
export type OnboardingProfile = (typeof ONBOARDING_PROFILES)[number]

export const ONBOARDING_STATES = Object.freeze([
  'entry',
  'detecting',
  'recovery-prompt',
  'purpose-selection',
  'component-selection',
  'target-and-path',
  'plan-review',
  'confirming',
  'applying',
  'verifying-first-result',
  'completed',
  'cancelled',
  'failed',
] as const)
export type OnboardingState = (typeof ONBOARDING_STATES)[number]

export const ONBOARDING_EVENTS = Object.freeze([
  'start',
  'detected-clean',
  'detected-existing',
  'detected-interrupted',
  'detected-error',
  'choose-resume',
  'choose-rollback',
  'choose-fresh-isolated',
  'select-purpose',
  'select-components',
  'confirm-path',
  'preview-plan',
  'request-confirm',
  'confirm-apply',
  'step-progress',
  'apply-succeeded',
  'verify-succeeded',
  'back',
  'cancel',
  'fail',
  'retry',
  'fallback-cli',
] as const)
export type OnboardingEvent = (typeof ONBOARDING_EVENTS)[number]

export const ONBOARDING_APPLY_STEPS = Object.freeze([
  'verify-source',
  'prepare-dirs',
  'install-packages',
  'configure-services',
  'probe-health',
] as const)
export type OnboardingApplyStep = (typeof ONBOARDING_APPLY_STEPS)[number]

export const ONBOARDING_ERROR_CODES = Object.freeze([
  'INVALID_ONBOARDING_INPUT',
  'INVALID_TRANSITION',
  'GUI_DISPLAY_UNAVAILABLE',
  'MISSING_TOOLCHAIN',
  'NETWORK_UNAVAILABLE',
  'PROXY_ERROR',
  'DISK_SPACE_INSUFFICIENT',
  'UNSAFE_INSTALL_PATH',
  'EXISTING_STATE_CONFLICT',
  'VERSION_INCOMPATIBLE',
  'UNVERIFIED_ARTIFACT',
  'MISSING_CONFIRMATION',
  'PLAN_EXPIRED',
  'PLAN_CONFLICT',
  'PLAN_DIGEST_MISMATCH',
  'INSTALL_INTERRUPTED',
  'RESUME_CONFLICT',
  'REMOTE_UNREACHABLE',
  'PERMISSION_DENIED',
  'INSTANCE_NOT_FOUND',
] as const)
export type OnboardingErrorCode = (typeof ONBOARDING_ERROR_CODES)[number]

export const ONBOARDING_PERMISSIONS = Object.freeze([
  'read',
  'write',
  'network',
  'execute',
  'local-admin',
] as const)
export type OnboardingPermission = (typeof ONBOARDING_PERMISSIONS)[number]

export interface OnboardingErrorSpec {
  readonly code: OnboardingErrorCode
  readonly severity: 'recoverable' | 'blocking'
  readonly title: string
  readonly message: string
  readonly recoverySteps: readonly string[]
  readonly cliFallback: string | null
  readonly a11yAlert: string
}

export const ONBOARDING_ERROR_CATALOG: Readonly<Record<OnboardingErrorCode, OnboardingErrorSpec>> = Object.freeze({
  INVALID_ONBOARDING_INPUT: Object.freeze({
    code: 'INVALID_ONBOARDING_INPUT',
    severity: 'blocking',
    title: '引导参数无效',
    message: '引导选项、状态载荷或确认对象格式不合法，已拒绝写入。',
    recoverySteps: Object.freeze([
      '检查输入字段是否为纯 JSON 对象且不包含未声明属性。',
      '在命令行运行 ./unigateway quickstart --help 查看合法参数。',
    ]),
    cliFallback: './unigateway quickstart --help',
    a11yAlert: '错误：引导参数无效，未修改本机文件。',
  }),
  INVALID_TRANSITION: Object.freeze({
    code: 'INVALID_TRANSITION',
    severity: 'blocking',
    title: '引导状态转换非法',
    message: '当前引导阶段不允许执行该动作（例如未经过计划预览与确认直接执行安装）。',
    recoverySteps: Object.freeze([
      '返回上一步核对当前检测结果与安装计划后再确认执行。',
      '如需重新开始，请显式取消或创建新的引导会话。',
    ]),
    cliFallback: './unigateway quickstart',
    a11yAlert: '错误：当前阶段不允许该操作，请按步骤预览并确认计划。',
  }),
  GUI_DISPLAY_UNAVAILABLE: Object.freeze({
    code: 'GUI_DISPLAY_UNAVAILABLE',
    severity: 'recoverable',
    title: '当前环境无法打开图形引导',
    message: '未检测到图形显示（如无头 SSH/容器环境）或本机浏览器不可用。',
    recoverySteps: Object.freeze([
      '直接切换至纯终端交互向导或无交互脚本模式继续。',
      '如已启动无头守护进程，可在本机桌面重新打开管理入口。',
    ]),
    cliFallback: './unigateway quickstart --cli',
    a11yAlert: '提示：图形界面不可用，请切换终端引导继续。',
  }),
  MISSING_TOOLCHAIN: Object.freeze({
    code: 'MISSING_TOOLCHAIN',
    severity: 'blocking',
    title: '缺少必需运行时',
    message: '未检测到兼容的 Node.js 24 运行时或必需的宿主组件校验未通过。',
    recoverySteps: Object.freeze([
      '优先使用解压目录自带的 ./unigateway（内置 Node 24 运行时），勿仅运行散落脚本。',
      '对照 SHA256SUMS 核对下载包完整性。',
    ]),
    cliFallback: './unigateway status',
    a11yAlert: '错误：缺少 Node 24 运行时，请使用完整 UniGateway 发行目录启动。',
  }),
  NETWORK_UNAVAILABLE: Object.freeze({
    code: 'NETWORK_UNAVAILABLE',
    severity: 'recoverable',
    title: '当前离线或无法连接发行源',
    message: '无法拉取远端组件清单，已暂停下载且未改动本机已安装内容。',
    recoverySteps: Object.freeze([
      '导入随发行包附带或本机已核验的离线目录 / offline.json。',
      '或先选择仅使用当前已包含的本地组件。',
    ]),
    cliFallback: './unigateway import <offline-bundle-path>',
    a11yAlert: '错误：网络不可用，可改用离线包导入继续。',
  }),
  PROXY_ERROR: Object.freeze({
    code: 'PROXY_ERROR',
    severity: 'recoverable',
    title: '网络代理异常',
    message: '通过当前代理访问发行源失败或响应不受信任，已中止下载。',
    recoverySteps: Object.freeze([
      '检查系统/环境变量代理设置并重试。',
      '或切换为离线包导入（不经过外部网络）。',
    ]),
    cliFallback: './unigateway import <offline-bundle-path>',
    a11yAlert: '错误：代理连接失败，可修复代理后重试或改用离线安装。',
  }),
  DISK_SPACE_INSUFFICIENT: Object.freeze({
    code: 'DISK_SPACE_INSUFFICIENT',
    severity: 'recoverable',
    title: '磁盘可用空间不足',
    message: '目标安装位置剩余空间不足以容纳本次计划组件与安全缓冲空间。',
    recoverySteps: Object.freeze([
      '返回组件选择页，取消勾选暂不需要的可选组件（如工作台或第二引擎）。',
      '或通过 UNI_CONSOLE_STATE_DIR 更换至空间充足的目录后重新生成计划。',
    ]),
    cliFallback: 'UNI_CONSOLE_STATE_DIR=<new-path> ./unigateway quickstart',
    a11yAlert: '错误：目标磁盘空间不足，请精简组件或更换安装路径。',
  }),
  UNSAFE_INSTALL_PATH: Object.freeze({
    code: 'UNSAFE_INSTALL_PATH',
    severity: 'blocking',
    title: '安装或状态路径不安全',
    message: '路径必须是可写的安全绝对路径（或 ~/ 路径），禁止符号链接、路径穿越、系统目录或保留设备名。',
    recoverySteps: Object.freeze([
      '请指定用户目录下的独立目录（默认 ~/.union/console）。',
      '不要指向 /System、/usr、C:\\Windows、个人 Vault 或 VS Code 扩展目录。',
    ]),
    cliFallback: 'UNI_CONSOLE_STATE_DIR=~/.union/console ./unigateway quickstart',
    a11yAlert: '错误：目标路径不安全或不可写，请更换为用户目录路径。',
  }),
  EXISTING_STATE_CONFLICT: Object.freeze({
    code: 'EXISTING_STATE_CONFLICT',
    severity: 'recoverable',
    title: '检测到已有实例或配置状态',
    message: '当前目录已存在运行中的 UniGateway 实例或历史安装，继续全新安装可能影响现有状态。',
    recoverySteps: Object.freeze([
      '选择“接入已有服务”复用当前实例与既有工作区。',
      '或指定全新的隔离目录（UNI_CONSOLE_STATE_DIR）避免覆盖已有配置。',
    ]),
    cliFallback: './unigateway status',
    a11yAlert: '提示：检测到已有安装，可选择接入已有服务或使用隔离目录。',
  }),
  VERSION_INCOMPATIBLE: Object.freeze({
    code: 'VERSION_INCOMPATIBLE',
    severity: 'recoverable',
    title: '组件或接口版本不兼容',
    message: '候选组件与当前 UniGateway 管理接口版本或平台架构不兼容。',
    recoverySteps: Object.freeze([
      '核对平台与版本匹配表，选择对应版本发行包。',
      '若为升级后冲突，可选择回退至保留的上一版。',
    ]),
    cliFallback: './unigateway plan rollback <component-id>',
    a11yAlert: '错误：版本不兼容，未执行替换。',
  }),
  UNVERIFIED_ARTIFACT: Object.freeze({
    code: 'UNVERIFIED_ARTIFACT',
    severity: 'blocking',
    title: '组件校验或签名未通过',
    message: '组件 SHA-256 摘要不匹配、Ed25519 签名无效或发布者不在信任列表，已拒绝安装。',
    recoverySteps: Object.freeze([
      '重新核对发行包 SHA256SUMS 与信任公钥配置。',
      '若原有安装受损，可在更新/恢复入口执行修复。',
    ]),
    cliFallback: './unigateway plan repair <component-id>',
    a11yAlert: '错误：文件校验或签名失败，已阻断安装以保护本机环境。',
  }),
  MISSING_CONFIRMATION: Object.freeze({
    code: 'MISSING_CONFIRMATION',
    severity: 'blocking',
    title: '缺少显式安装确认',
    message: '在用户（或无人值守脚本显式标志）确认版本、路径与所需权限前，不会执行任何写入。',
    recoverySteps: Object.freeze([
      '交互式向导请在计划预览屏确认组件、安装路径与权限后继续。',
      '无人值守脚本需显式传入确认标志与匹配的计划摘要。',
    ]),
    cliFallback: './unigateway apply <plan-id>',
    a11yAlert: '提示：需要明确确认安装计划与权限后才能执行。',
  }),
  PLAN_EXPIRED: Object.freeze({
    code: 'PLAN_EXPIRED',
    severity: 'recoverable',
    title: '安装计划已过期',
    message: '当前安装计划已超过有效期，请重新检测当前状态并生成新计划。',
    recoverySteps: Object.freeze([
      '重新预览安装计划获取新的 planId 与摘要。',
    ]),
    cliFallback: './unigateway plan install <components...>',
    a11yAlert: '提示：安装计划已过期，请重新生成计划。',
  }),
  PLAN_CONFLICT: Object.freeze({
    code: 'PLAN_CONFLICT',
    severity: 'recoverable',
    title: '安装计划冲突或已消费',
    message: '确认的计划 ID、目标实例与待确认计划不一致，或该计划已被执行过。',
    recoverySteps: Object.freeze([
      '刷新当前状态并重新预览变更计划。',
    ]),
    cliFallback: './unigateway status',
    a11yAlert: '错误：安装计划冲突或已使用，请刷新后重试。',
  }),
  PLAN_DIGEST_MISMATCH: Object.freeze({
    code: 'PLAN_DIGEST_MISMATCH',
    severity: 'blocking',
    title: '安装计划摘要不匹配',
    message: '确认提交的 SHA-256 计划摘要与待执行计划不一致，已拒绝执行以防止预期外变更。',
    recoverySteps: Object.freeze([
      '重新生成并核对安装计划明细与 SHA-256 摘要。',
    ]),
    cliFallback: './unigateway plan install <components...>',
    a11yAlert: '错误：计划摘要不匹配，已取消执行。',
  }),
  INSTALL_INTERRUPTED: Object.freeze({
    code: 'INSTALL_INTERRUPTED',
    severity: 'recoverable',
    title: '检测到上次安装或更新中断',
    message: '存在未完成的安装检查点或恢复记录；可从中断步骤续装，或安全回退到先前状态。',
    recoverySteps: Object.freeze([
      '选择“从检查点恢复”继续完成剩余步骤，不会重建已有工作区。',
      '或选择“回退恢复”清理未完成槽位并还原上一版状态。',
    ]),
    cliFallback: './unigateway quickstart --resume',
    a11yAlert: '提示：上次安装中断，可选择从检查点续装或回退。',
  }),
  RESUME_CONFLICT: Object.freeze({
    code: 'RESUME_CONFLICT',
    severity: 'recoverable',
    title: '检查点与当前状态不一致',
    message: '保存的恢复检查点与当前状态根目录、计划摘要或已安装槽位冲突，无法直接续装。',
    recoverySteps: Object.freeze([
      '运行恢复检查或回退清理残留记录后重新生成安装计划。',
    ]),
    cliFallback: './unigateway repair',
    a11yAlert: '错误：恢复检查点状态冲突，请先执行修复或回退。',
  }),
  REMOTE_UNREACHABLE: Object.freeze({
    code: 'REMOTE_UNREACHABLE',
    severity: 'recoverable',
    title: '远端服务不可达',
    message: '无法连接或验证目标远端 UniGateway 端点，请检查地址、TLS 证书与网络连通性。',
    recoverySteps: Object.freeze([
      '核对远端地址与授权配置后重新探测。',
      '或先切换为本地单机安装模式。',
    ]),
    cliFallback: './unigateway probe <remote-id>',
    a11yAlert: '错误：远端服务不可达，请检查连接或改用本地模式。',
  }),
  PERMISSION_DENIED: Object.freeze({
    code: 'PERMISSION_DENIED',
    severity: 'blocking',
    title: '权限不足或访问控制校验失败',
    message: '无法在目标目录应用私有权限（POSIX 0700/0600 或 Windows ACL），或操作未获授权。',
    recoverySteps: Object.freeze([
      '确保状态目录归当前用户所有且未设置过宽权限。',
      '本地管理操作仅限本机 CLI 或受控会话调用。',
    ]),
    cliFallback: './unigateway status',
    a11yAlert: '错误：目录权限或操作授权校验未通过。',
  }),
  INSTANCE_NOT_FOUND: Object.freeze({
    code: 'INSTANCE_NOT_FOUND',
    severity: 'recoverable',
    title: '未找到运行中的服务实例',
    message: '当前状态目录下没有活跃的 UniGateway 管理实例。',
    recoverySteps: Object.freeze([
      '可启动现有已安装实例，或切换至全新引导安装。',
    ]),
    cliFallback: './unigateway start',
    a11yAlert: '提示：未检测到运行中实例，可启动服务或开始新安装。',
  }),
})

export interface OnboardingErrorDetails {
  readonly path: string
  readonly recoveryHint?: string
  readonly cliFallback?: string | null
  readonly state?: OnboardingState
  readonly event?: OnboardingEvent
}

export class OnboardingContractError extends Error {
  readonly code: OnboardingErrorCode
  readonly path: string
  readonly details: OnboardingErrorDetails

  constructor(
    code: OnboardingErrorCode,
    path: string,
    message?: string,
    extra?: Omit<OnboardingErrorDetails, 'path'>,
  ) {
    const spec = ONBOARDING_ERROR_CATALOG[code]
    const finalMessage = message ?? spec.message
    super(`${finalMessage} (${path || '$'})`)
    this.name = 'OnboardingContractError'
    this.code = code
    this.path = path || '$'
    this.details = Object.freeze({
      path: this.path,
      recoveryHint: extra?.recoveryHint ?? spec.recoverySteps[0],
      cliFallback: extra?.cliFallback !== undefined ? extra.cliFallback : spec.cliFallback,
      ...(extra?.state !== undefined ? { state: extra.state } : {}),
      ...(extra?.event !== undefined ? { event: extra.event } : {}),
    })
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      details: this.details,
    }
  }
}

function failOnboarding(
  code: OnboardingErrorCode,
  path: string,
  message?: string,
  extra?: Omit<OnboardingErrorDetails, 'path'>,
): never {
  throw new OnboardingContractError(code, path, message, extra)
}

// ---------- Strict Plain-Object & Safe Input Helpers (No Prototype/Getter Execution) ----------

const SAFE_ID_RE = /^[a-zA-Z0-9][\w-]*(?:[.:][\w-]+)*$/
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/
const SHA256_HEX_RE = /^[0-9a-f]{64}$/
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
const WINDOWS_RESERVED_NAME_RE = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\..*)?$/i

function plainRecord(
  raw: unknown,
  path: string,
  allowedKeys?: readonly string[],
  errorCode: OnboardingErrorCode = 'INVALID_ONBOARDING_INPUT',
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    failOnboarding(errorCode, path, '输入结构必须为纯对象')
  }
  const proto = Object.getPrototypeOf(raw)
  if (proto !== null && proto !== Object.prototype) {
    failOnboarding(errorCode, path, '禁止包含自定义原型链的对象')
  }
  const out: Record<string, unknown> = Object.create(null)
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== 'string') {
      failOnboarding(errorCode, path, '禁止包含符号键')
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
      failOnboarding(errorCode, path ? `${path}.${key}` : key, '禁止或未声明的字段')
    }
    out[key] = prop.value
  }
  return out
}

function plainList<T>(
  raw: unknown,
  path: string,
  read: (item: unknown, loc: string) => T,
  errorCode: OnboardingErrorCode = 'INVALID_ONBOARDING_INPUT',
): readonly T[] {
  if (
    !Array.isArray(raw) ||
    Object.getPrototypeOf(raw) !== Array.prototype ||
    Reflect.ownKeys(raw).length !== raw.length + 1
  ) {
    failOnboarding(errorCode, path, '字段必须为纯数组')
  }
  const out: T[] = []
  for (let i = 0; i < raw.length; i++) {
    const prop = Object.getOwnPropertyDescriptor(raw, i)
    const loc = `${path}[${i}]`
    if (!prop?.enumerable || !('value' in prop)) {
      failOnboarding(errorCode, loc, '禁止稀疏数组或访问器元素')
    }
    out.push(read(prop.value, loc))
  }
  return Object.freeze(out)
}

function safeId(raw: unknown, path: string, code: OnboardingErrorCode = 'INVALID_ONBOARDING_INPUT'): string {
  if (typeof raw !== 'string' || !SAFE_ID_RE.test(raw)) {
    failOnboarding(code, path, '无效的标识符格式')
  }
  return raw
}

function safeNonEmptyString(
  raw: unknown,
  path: string,
  code: OnboardingErrorCode = 'INVALID_ONBOARDING_INPUT',
): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('\0')) {
    failOnboarding(code, path, '必须为非空且不含 NUL 字节的字符串')
  }
  return raw
}

function safeBool(raw: unknown, path: string, code: OnboardingErrorCode = 'INVALID_ONBOARDING_INPUT'): boolean {
  if (typeof raw !== 'boolean') {
    failOnboarding(code, path, '字段必须为布尔值')
  }
  return raw
}

function safeNonNegativeInt(
  raw: unknown,
  path: string,
  code: OnboardingErrorCode = 'INVALID_ONBOARDING_INPUT',
): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) {
    failOnboarding(code, path, '字段必须为非负整数')
  }
  return raw
}

function safeTimestampMs(
  raw: unknown,
  path: string,
  code: OnboardingErrorCode = 'INVALID_ONBOARDING_INPUT',
): number {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw <= 0) {
      failOnboarding(code, path, '时间戳必须为正整数毫秒')
    }
    return raw
  }
  if (typeof raw === 'string' && ISO_UTC_RE.test(raw)) {
    const parsed = Date.parse(raw)
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed
  }
  failOnboarding(code, path, '无效的时间戳格式')
}

function safeOneOf<const T extends string>(
  raw: unknown,
  choices: readonly T[],
  path: string,
  code: OnboardingErrorCode = 'INVALID_ONBOARDING_INPUT',
): T {
  if (typeof raw !== 'string' || !(choices as readonly string[]).includes(raw)) {
    failOnboarding(code, path, '不支持的枚举选项')
  }
  return raw as T
}

function equalConstantTime(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

// ---------- Pure Portable UTF-8 + SHA-256 Implementation (Zero Node/DOM Built-ins) ----------

function encodeUtf8(str: string): Uint8Array {
  const bytes: number[] = []
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i)
    if (code < 0x80) {
      bytes.push(code)
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        const cp = 0x10000 + (((code - 0xd800) << 10) | (next - 0xdc00))
        bytes.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f),
        )
        i++
      } else {
        bytes.push(0xef, 0xbf, 0xbd)
      }
    } else if (code >= 0xd800 && code <= 0xdfff) {
      bytes.push(0xef, 0xbf, 0xbd)
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    }
  }
  return new Uint8Array(bytes)
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function sha256Hex(input: string): string {
  const msg = encodeUtf8(input)
  const bitLenHi = Math.floor((msg.length * 8) / 0x100000000)
  const bitLenLo = (msg.length * 8) >>> 0
  const paddedLen = Math.ceil((msg.length + 9) / 64) * 64
  const buf = new Uint8Array(paddedLen)
  buf.set(msg)
  buf[msg.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(paddedLen - 8, bitLenHi, false)
  view.setUint32(paddedLen - 4, bitLenLo, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19

  const w = new Uint32Array(64)
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n))

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map(n => n.toString(16).padStart(8, '0'))
    .join('')
}

// ---------- 1. Components, Purpose Catalog & Optional Dependencies ----------

export type OnboardingComponentKind =
  | 'gateway'
  | 'engine'
  | 'management-ui'
  | 'workbench'
  | 'frontend'

export interface OnboardingComponentSpec {
  readonly id: string
  readonly title: string
  readonly kind: OnboardingComponentKind
  readonly purposeCategory: 'core' | 'data' | 'workflow' | 'management-ui' | 'workbench' | 'frontend'
  readonly summary: string
  readonly defaultVersion: string
  readonly estimatedDownloadBytes: number
  readonly estimatedDiskBytes: number
  readonly optional: boolean
  readonly skippable: boolean
  readonly defaultPermissions: readonly OnboardingPermission[]
  readonly optionalDependencies: readonly string[]
  readonly modifiesVsCode: false
}

export const ONBOARDING_COMPONENTS: Readonly<Record<string, OnboardingComponentSpec>> = Object.freeze({
  unigateway: Object.freeze({
    id: 'unigateway',
    title: 'UniGateway 网关与命令行核心',
    kind: 'gateway',
    purposeCategory: 'core',
    summary: '提供本机无头管理守护进程、CLI 生命周期管理与受限业务 RPC 路由（随首发包附带）。',
    defaultVersion: '2.1.0',
    estimatedDownloadBytes: 0,
    estimatedDiskBytes: 42 * 1024 * 1024,
    optional: false,
    skippable: false,
    defaultPermissions: Object.freeze([]),
    optionalDependencies: Object.freeze([]),
    modifiesVsCode: false,
  }),
  unidataengine: Object.freeze({
    id: 'unidataengine',
    title: 'UniDataEngine 数据与知识引擎',
    kind: 'engine',
    purposeCategory: 'data',
    summary: '整理资料、维护本地图谱与表格张量、检索知识库并管理 .um / 文档快照。',
    defaultVersion: '2.1.0',
    estimatedDownloadBytes: 18 * 1024 * 1024,
    estimatedDiskBytes: 48 * 1024 * 1024,
    optional: true,
    skippable: true,
    defaultPermissions: Object.freeze(['read', 'write'] as const),
    optionalDependencies: Object.freeze(['lean']),
    modifiesVsCode: false,
  }),
  uniflowengine: Object.freeze({
    id: 'uniflowengine',
    title: 'UniFlowEngine 工作流与计算引擎',
    kind: 'engine',
    purposeCategory: 'workflow',
    summary: '在隔离执行器中运行科研计算代码格与受控自动化工作流。',
    defaultVersion: '2.1.0',
    estimatedDownloadBytes: 14 * 1024 * 1024,
    estimatedDiskBytes: 36 * 1024 * 1024,
    optional: true,
    skippable: true,
    defaultPermissions: Object.freeze(['execute'] as const),
    optionalDependencies: Object.freeze(['docker-activepieces']),
    modifiesVsCode: false,
  }),
  'unigateway.management-ui': Object.freeze({
    id: 'unigateway.management-ui',
    title: 'UniGateway 管理界面（可选 Web UI）',
    kind: 'management-ui',
    purposeCategory: 'management-ui',
    summary: '在本机回环端口提供独立的健康检查、包升级回退、权限与日志管理页面，卸载后 CLI 仍完整可用。',
    defaultVersion: '2.1.0',
    estimatedDownloadBytes: 4 * 1024 * 1024,
    estimatedDiskBytes: 8 * 1024 * 1024,
    optional: true,
    skippable: true,
    defaultPermissions: Object.freeze([]),
    optionalDependencies: Object.freeze([]),
    modifiesVsCode: false,
  }),
  'union.workbench': Object.freeze({
    id: 'union.workbench',
    title: 'Union 独立工作台应用',
    kind: 'workbench',
    purposeCategory: 'workbench',
    summary: '脱离 VS Code 与管理界面独立运行的桌面工作台，覆盖 18 项业务入口，可新建、保存与重开文档。',
    defaultVersion: '2.1.0',
    estimatedDownloadBytes: 64 * 1024 * 1024,
    estimatedDiskBytes: 160 * 1024 * 1024,
    optional: true,
    skippable: true,
    defaultPermissions: Object.freeze(['read', 'write'] as const),
    optionalDependencies: Object.freeze([]),
    modifiesVsCode: false,
  }),
  'unistorage.cell-picker': Object.freeze({
    id: 'unistorage.cell-picker',
    title: 'UniStorage 选区面板（可选视图）',
    kind: 'frontend',
    purposeCategory: 'frontend',
    summary: '保存到受管目录供兼容视图宿主按需挂载的选区面板，不修改 VS Code 扩展目录。',
    defaultVersion: '2.1.0',
    estimatedDownloadBytes: 512 * 1024,
    estimatedDiskBytes: 1024 * 1024,
    optional: true,
    skippable: true,
    defaultPermissions: Object.freeze(['read'] as const),
    optionalDependencies: Object.freeze([]),
    modifiesVsCode: false,
  }),
  'unimap.node-editor': Object.freeze({
    id: 'unimap.node-editor',
    title: 'UniMap 节点编辑器（可选视图）',
    kind: 'frontend',
    purposeCategory: 'frontend',
    summary: '保存到受管目录供兼容视图宿主按需挂载的导图节点视图，不修改 VS Code 扩展目录。',
    defaultVersion: '2.1.0',
    estimatedDownloadBytes: 512 * 1024,
    estimatedDiskBytes: 1024 * 1024,
    optional: true,
    skippable: true,
    defaultPermissions: Object.freeze(['read', 'write'] as const),
    optionalDependencies: Object.freeze([]),
    modifiesVsCode: false,
  }),
})

export const ONBOARDING_COMPONENT_IDS: readonly string[] = Object.freeze(Object.keys(ONBOARDING_COMPONENTS))

export interface OptionalDependencySpec {
  readonly id: string
  readonly title: string
  readonly requiredBy: readonly string[]
  readonly requiredForCoreOnboarding: false
  readonly degradedBehavior: string
  readonly installGuidance: string
}

export const ONBOARDING_OPTIONAL_DEPENDENCIES: Readonly<Record<string, OptionalDependencySpec>> = Object.freeze({
  lean: Object.freeze({
    id: 'lean',
    title: 'Lean 4.36.0 形式化类型检查工具链',
    requiredBy: Object.freeze(['unidataengine']),
    requiredForCoreOnboarding: false,
    degradedBehavior: '未安装时 UniDataEngine 状态显示“部分能力不可用”，但知识库、表格、图谱与制品读写全部正常可用。',
    installGuidance: '可稍后通过 elan 安装 leanprover/lean4:v4.36.0 后自动启用。',
  }),
  'docker-activepieces': Object.freeze({
    id: 'docker-activepieces',
    title: 'Activepieces 社区版（独立外部容器）',
    requiredBy: Object.freeze(['uniflowengine']),
    requiredForCoreOnboarding: false,
    degradedBehavior: '未配置外部容器时可使用本机 QuickJS 受控计算格与本地任务，不影响首装完成。',
    installGuidance: '仅在需要跨端外部工作流编排时按 deploy/activepieces/transfer.md 单独配置。',
  }),
  'vscode-extension': Object.freeze({
    id: 'vscode-extension',
    title: 'VS Code 单宿主扩展（union.union）',
    requiredBy: Object.freeze([]),
    requiredForCoreOnboarding: false,
    degradedBehavior: 'UniGateway 与独立工作台不依赖 VS Code；引导流程绝不自动安装或改动用户 VS Code 扩展配置。',
    installGuidance: '如需在编辑器内使用，可另行离线安装 union.union VSIX。',
  }),
})

export interface OnboardingProfileSpec {
  readonly id: OnboardingProfile
  readonly title: string
  readonly description: string
  readonly defaultEngines: readonly string[]
}

export const ONBOARDING_PROFILE_SPECS: Readonly<Record<OnboardingProfile, OnboardingProfileSpec>> = Object.freeze({
  knowledge: Object.freeze({
    id: 'knowledge',
    title: '数据与知识管理',
    description: '单独安装 UniDataEngine，用于资料整理、文档快照、图与张量检索。',
    defaultEngines: Object.freeze(['unidataengine']),
  }),
  research: Object.freeze({
    id: 'research',
    title: '科研计算（双引擎）',
    description: '同时安装 UniDataEngine 与 UniFlowEngine，兼顾知识库管理与代码格/工作流执行。',
    defaultEngines: Object.freeze(['unidataengine', 'uniflowengine']),
  }),
  automation: Object.freeze({
    id: 'automation',
    title: '自动化工作流',
    description: '单独安装 UniFlowEngine，运行受控自动化任务与工作流编排。',
    defaultEngines: Object.freeze(['uniflowengine']),
  }),
  custom: Object.freeze({
    id: 'custom',
    title: '自定义或跳过引擎',
    description: '仅初始化网关、接入已有/远端服务，或自由勾选所需组件。',
    defaultEngines: Object.freeze([]),
  }),
})

// ---------- 2. Install Path Validation ----------

export interface InstallPathValidationOptions {
  readonly platformOs?: 'darwin' | 'win32' | 'linux'
  readonly isSymlink?: boolean
  readonly writable?: boolean
  readonly ownerMatchesCurrentUser?: boolean
  readonly isPersonalVaultOrIdeProfile?: boolean
}

export interface ValidatedInstallPath {
  readonly path: string
  readonly style: 'posix' | 'windows' | 'tilde'
  readonly supportsSpacesAndNonAscii: true
  readonly isDefaultConsoleRoot: boolean
}

const FORBIDDEN_SYSTEM_PREFIXES_POSIX = [
  '/bin',
  '/sbin',
  '/usr',
  '/etc',
  '/System',
  '/Library',
  '/Applications',
  '/dev',
  '/proc',
  '/sys',
]

const FORBIDDEN_SYSTEM_PREFIXES_WINDOWS = [
  'c:/windows',
  'c:/program files/windowsapps',
]

export function validateInstallPath(
  rawPath: unknown,
  pathField = 'installPath',
  options?: InstallPathValidationOptions,
): ValidatedInstallPath {
  const input = safeNonEmptyString(rawPath, pathField, 'UNSAFE_INSTALL_PATH')
  if (CONTROL_CHAR_RE.test(input)) {
    failOnboarding('UNSAFE_INSTALL_PATH', pathField, '路径包含 NUL 或控制字符')
  }
  if (input !== input.trim()) {
    failOnboarding('UNSAFE_INSTALL_PATH', pathField, '路径首尾不允许包含多余空白')
  }
  // Reject unpaired UTF-16 surrogates
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0
      if (next < 0xdc00 || next > 0xdfff) {
        failOnboarding('UNSAFE_INSTALL_PATH', pathField, '路径包含无效的 UTF-16 代理字符')
      }
      i++
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      failOnboarding('UNSAFE_INSTALL_PATH', pathField, '路径包含孤立的低代理字符')
    }
  }

  let style: 'posix' | 'windows' | 'tilde'
  let segments: string[]
  if (input === '~' || input.startsWith('~/') || input.startsWith('~\\')) {
    style = 'tilde'
    segments = input.slice(2).split(/[\\/]/).filter(Boolean)
    if (input === '~') {
      failOnboarding('UNSAFE_INSTALL_PATH', pathField, '不得直接使用用户主目录根路径，请使用子目录（如 ~/.union/console）')
    }
  } else if (input.startsWith('/')) {
    style = 'posix'
    segments = input.split('/').filter(Boolean)
    if (segments.length === 0) {
      failOnboarding('UNSAFE_INSTALL_PATH', pathField, '禁止使用文件系统根目录')
    }
  } else if (/^[A-Za-z]:[\\/]/.test(input) || /^\\\\[^\\/]+[\\/][^\\/]+/.test(input)) {
    style = 'windows'
    const rest = /^[A-Za-z]:/.test(input) ? input.slice(3) : input.slice(2)
    segments = rest.split(/[\\/]/).filter(Boolean)
    if (segments.length === 0) {
      failOnboarding('UNSAFE_INSTALL_PATH', pathField, '禁止直接使用磁盘或共享根路径')
    }
  } else {
    failOnboarding('UNSAFE_INSTALL_PATH', pathField, '安装/状态路径必须为绝对路径或 ~/ 路径')
  }

  for (const seg of segments) {
    if (seg === '.' || seg === '..') {
      failOnboarding('UNSAFE_INSTALL_PATH', pathField, '路径禁止包含 . 或 .. 穿越段')
    }
    if (seg.endsWith('.') || seg.endsWith(' ')) {
      failOnboarding('UNSAFE_INSTALL_PATH', pathField, '路径段结尾不得包含点号或空格')
    }
    if (WINDOWS_RESERVED_NAME_RE.test(seg)) {
      failOnboarding('UNSAFE_INSTALL_PATH', pathField, '路径包含系统保留设备名称')
    }
  }

  const normalizedSlash = input.replace(/\\/g, '/').replace(/\/+$/, '')
  const lower = normalizedSlash.toLowerCase()
  for (const sysPrefix of FORBIDDEN_SYSTEM_PREFIXES_POSIX) {
    if (normalizedSlash === sysPrefix || normalizedSlash.startsWith(`${sysPrefix}/`)) {
      failOnboarding('UNSAFE_INSTALL_PATH', pathField, '禁止写入系统受保护目录')
    }
  }
  for (const winPrefix of FORBIDDEN_SYSTEM_PREFIXES_WINDOWS) {
    if (lower === winPrefix || lower.startsWith(`${winPrefix}/`)) {
      failOnboarding('UNSAFE_INSTALL_PATH', pathField, '禁止写入 Windows 受保护系统目录')
    }
  }

  if (
    lower.endsWith('/.vscode/extensions') ||
    lower.includes('/.vscode/extensions/') ||
    lower.endsWith('/zotero') ||
    lower.includes('/zotero/')
  ) {
    failOnboarding('UNSAFE_INSTALL_PATH', pathField, '引导状态目录不得指向 VS Code 扩展目录或个人资料库')
  }

  if (options) {
    const opts = plainRecord(
      options,
      'pathOptions',
      ['platformOs', 'isSymlink', 'writable', 'ownerMatchesCurrentUser', 'isPersonalVaultOrIdeProfile'],
      'UNSAFE_INSTALL_PATH',
    )
    if (opts.isSymlink === true) {
      failOnboarding('UNSAFE_INSTALL_PATH', pathField, '禁止使用符号链接作为安全状态目录')
    }
    if (opts.writable === false) {
      failOnboarding('UNSAFE_INSTALL_PATH', pathField, '目标安装目录不可写')
    }
    if (opts.ownerMatchesCurrentUser === false) {
      failOnboarding('PERMISSION_DENIED', pathField, '目标状态目录不属于当前用户')
    }
    if (opts.isPersonalVaultOrIdeProfile === true) {
      failOnboarding('UNSAFE_INSTALL_PATH', pathField, '禁止将个人资料库或 IDE 配置目录作为安装目标')
    }
  }

  const isDefaultConsoleRoot =
    normalizedSlash === '~/.union/console' ||
    normalizedSlash.endsWith('/.union/console')

  return Object.freeze({
    path: normalizedSlash,
    style,
    supportsSpacesAndNonAscii: true as const,
    isDefaultConsoleRoot,
  })
}

// ---------- 3. Plan Model, Validation & Confirmation Contract ----------

export type OnboardingPlatformId = 'macos-arm64' | 'macos-x64' | 'windows-x64' | 'linux-x64'
export type OnboardingDisplayMode = 'desktop' | 'headless'

export interface OnboardingDetectionSnapshot {
  readonly platformId: OnboardingPlatformId
  readonly displayMode: OnboardingDisplayMode
  readonly nodeMajor: number
  readonly runtimeVerified: boolean
  readonly browserAvailable: boolean
  readonly availableDiskBytes: number
  readonly networkAvailable: boolean
  readonly proxyHealthy: boolean
  readonly offlineCatalogAvailable: boolean
  readonly offlineCatalogDigest?: string
  readonly existingGatewayRunning: boolean
  readonly existingInstanceId?: string
  readonly existingStateRoot?: string
  readonly installedComponentIds: readonly string[]
  readonly installedVersions?: Readonly<Record<string, string>>
  readonly existingWorkspaceCount: number
  readonly interruptedCheckpointPresent: boolean
  readonly optionalToolchainAvailable?: Readonly<Record<string, boolean>>
  readonly catalogItems?: readonly OnboardingCatalogSourceItem[]
}

export interface OnboardingCatalogSourceItem {
  readonly id: string
  readonly version: string
  readonly publisher: string
  readonly sha256: string
  readonly signatureVerified: boolean
  readonly sourceType: 'bundled-offline' | 'verified-mirror'
  readonly downloadBytes: number
  readonly diskRequiredBytes: number
  readonly compatiblePlatforms?: readonly string[]
}

export interface OnboardingRemoteTarget {
  readonly remoteId: string
  readonly endpointUrl: string
  readonly reachable: boolean
  readonly tlsVerified: boolean
  readonly apiVersion: number
}

export interface OnboardingSelection {
  readonly combination: OnboardingCombination
  readonly profile: OnboardingProfile
  readonly selectedEngineIds: readonly string[]
  readonly includeManagementUi: boolean
  readonly includeWorkbench: boolean
  readonly selectedFrontendIds: readonly string[]
  readonly skippedComponentIds: readonly string[]
  readonly attachExistingInstanceId?: string
  readonly remoteTarget?: OnboardingRemoteTarget
}

export interface BuildOnboardingPlanInput {
  readonly planId: string
  readonly surface: OnboardingSurface
  readonly journey: OnboardingJourney
  readonly detection: OnboardingDetectionSnapshot
  readonly selection: OnboardingSelection
  readonly installPath: string
  readonly pathOptions?: InstallPathValidationOptions
  readonly ttlMs?: number
}

export type OnboardingPlanAction = 'install' | 'reuse' | 'upgrade' | 'skip' | 'attach-remote' | 'recover'

export interface OnboardingPlanItem {
  readonly id: string
  readonly title: string
  readonly kind: OnboardingComponentKind
  readonly action: OnboardingPlanAction
  readonly sourceType: 'bundled-offline' | 'verified-mirror' | 'local-existing' | 'remote-endpoint' | 'none'
  readonly fromVersion: string | null
  readonly toVersion: string | null
  readonly publisher: string
  readonly sha256: string | null
  readonly signatureVerified: boolean
  readonly downloadBytes: number
  readonly diskRequiredBytes: number
  readonly permissions: readonly OnboardingPermission[]
  readonly optionalDependencies: readonly string[]
}

export interface OnboardingFirstResultTarget {
  readonly primaryKind: 'cli-query' | 'management-ui-health' | 'workbench-document' | 'remote-probe' | 'none'
  readonly cliCommand: string
  readonly managementUiHint: string | null
  readonly workbenchHint: string | null
  readonly reversible: true
  readonly usesPersonalData: false
}

export interface OnboardingPlan {
  readonly schemaVersion: typeof ONBOARDING_SCHEMA_VERSION
  readonly planId: string
  readonly planDigest: string
  readonly surface: OnboardingSurface
  readonly journey: OnboardingJourney
  readonly combination: OnboardingCombination
  readonly profile: OnboardingProfile
  readonly instanceId: string
  readonly installPath: string
  readonly platformId: OnboardingPlatformId
  readonly displayMode: OnboardingDisplayMode
  readonly createdAt: number
  readonly expiresAt: number
  readonly items: readonly OnboardingPlanItem[]
  readonly unselectedComponents: readonly string[]
  readonly requiredPermissions: readonly OnboardingPermission[]
  readonly totalDownloadBytes: number
  readonly totalDiskRequiredBytes: number
  readonly safetyBufferBytes: number
  readonly availableDiskBytes: number
  readonly optionalDependencyStatus: readonly {
    readonly id: string
    readonly available: boolean
    readonly degradedBehavior: string
  }[]
  readonly existingStateDetected: boolean
  readonly existingWorkspaceCount: number
  readonly preservesExistingWorkspaces: true
  readonly modifiesVsCode: false
  readonly requiresExistingStateAck: boolean
  readonly recoveryEntry: {
    readonly checkpointCapable: true
    readonly rollbackCommand: string
    readonly resumeCommand: string
  }
  readonly firstResultTarget: OnboardingFirstResultTarget
}

const DEFAULT_SAFETY_BUFFER_BYTES = 16 * 1024 * 1024
const DEFAULT_PLAN_TTL_MS = 15 * 60 * 1000
const MIN_PLAN_TTL_MS = 1000
const MAX_PLAN_TTL_MS = 24 * 60 * 60 * 1000

function readCatalogItem(raw: unknown, path: string): OnboardingCatalogSourceItem {
  const rec = plainRecord(
    raw,
    path,
    [
      'id', 'version', 'publisher', 'sha256', 'signatureVerified',
      'sourceType', 'downloadBytes', 'diskRequiredBytes', 'compatiblePlatforms',
    ],
  )
  const id = safeId(rec.id, `${path}.id`)
  const version = safeNonEmptyString(rec.version, `${path}.version`)
  if (!SEMVER_RE.test(version)) {
    failOnboarding('VERSION_INCOMPATIBLE', `${path}.version`, '组件版本号格式不兼容')
  }
  const publisher = safeNonEmptyString(rec.publisher, `${path}.publisher`)
  const sha256 = safeNonEmptyString(rec.sha256, `${path}.sha256`, 'UNVERIFIED_ARTIFACT')
  if (!SHA256_HEX_RE.test(sha256)) {
    failOnboarding('UNVERIFIED_ARTIFACT', `${path}.sha256`, '组件摘要必须为 64 位小写 SHA-256')
  }
  const signatureVerified = safeBool(rec.signatureVerified, `${path}.signatureVerified`, 'UNVERIFIED_ARTIFACT')
  if (!signatureVerified) {
    failOnboarding('UNVERIFIED_ARTIFACT', `${path}.signatureVerified`, '组件 Ed25519 签名未通过验证')
  }
  const sourceType = safeOneOf(rec.sourceType, ['bundled-offline', 'verified-mirror'], `${path}.sourceType`)
  const downloadBytes = safeNonNegativeInt(rec.downloadBytes, `${path}.downloadBytes`)
  const diskRequiredBytes = safeNonNegativeInt(rec.diskRequiredBytes, `${path}.diskRequiredBytes`)
  const compatiblePlatforms =
    'compatiblePlatforms' in rec && rec.compatiblePlatforms !== undefined
      ? plainList(rec.compatiblePlatforms, `${path}.compatiblePlatforms`, (p, loc) => safeNonEmptyString(p, loc))
      : undefined
  return Object.freeze({
    id,
    version,
    publisher,
    sha256,
    signatureVerified,
    sourceType,
    downloadBytes,
    diskRequiredBytes,
    ...(compatiblePlatforms !== undefined ? { compatiblePlatforms } : {}),
  })
}

function readRemoteTarget(raw: unknown, path: string): OnboardingRemoteTarget {
  const rec = plainRecord(
    raw,
    path,
    ['remoteId', 'endpointUrl', 'reachable', 'tlsVerified', 'apiVersion'],
  )
  const remoteId = safeId(rec.remoteId, `${path}.remoteId`)
  const endpointUrl = safeNonEmptyString(rec.endpointUrl, `${path}.endpointUrl`)
  if (!/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(endpointUrl)) {
    failOnboarding('INVALID_ONBOARDING_INPUT', `${path}.endpointUrl`, '远端地址必须为合法的 http/https URL')
  }
  const reachable = safeBool(rec.reachable, `${path}.reachable`)
  const tlsVerified = safeBool(rec.tlsVerified, `${path}.tlsVerified`)
  const apiVersion = safeNonNegativeInt(rec.apiVersion, `${path}.apiVersion`)
  if (apiVersion !== 1) {
    failOnboarding('VERSION_INCOMPATIBLE', `${path}.apiVersion`, '远端管理接口版本不兼容（仅支持 v1）')
  }
  if (!reachable) {
    failOnboarding('REMOTE_UNREACHABLE', `${path}.reachable`)
  }
  if (endpointUrl.startsWith('https://') && !tlsVerified) {
    failOnboarding('UNVERIFIED_ARTIFACT', `${path}.tlsVerified`, 'HTTPS 远端 TLS 证书未通过验证')
  }
  return Object.freeze({
    remoteId,
    endpointUrl,
    reachable,
    tlsVerified,
    apiVersion,
  })
}

function readDetection(raw: unknown, path: string): OnboardingDetectionSnapshot {
  const rec = plainRecord(raw, path, [
    'platformId', 'displayMode', 'nodeMajor', 'runtimeVerified', 'browserAvailable',
    'availableDiskBytes', 'networkAvailable', 'proxyHealthy', 'offlineCatalogAvailable',
    'offlineCatalogDigest', 'existingGatewayRunning', 'existingInstanceId', 'existingStateRoot',
    'installedComponentIds', 'installedVersions', 'existingWorkspaceCount',
    'interruptedCheckpointPresent', 'optionalToolchainAvailable', 'catalogItems',
  ])
  const platformId = safeOneOf(
    rec.platformId,
    ['macos-arm64', 'macos-x64', 'windows-x64', 'linux-x64'],
    `${path}.platformId`,
  )
  const displayMode = safeOneOf(rec.displayMode, ['desktop', 'headless'], `${path}.displayMode`)
  const nodeMajor = safeNonNegativeInt(rec.nodeMajor, `${path}.nodeMajor`, 'MISSING_TOOLCHAIN')
  const runtimeVerified = safeBool(rec.runtimeVerified, `${path}.runtimeVerified`, 'MISSING_TOOLCHAIN')
  const browserAvailable = safeBool(rec.browserAvailable, `${path}.browserAvailable`)
  const availableDiskBytes = safeNonNegativeInt(rec.availableDiskBytes, `${path}.availableDiskBytes`)
  const networkAvailable = safeBool(rec.networkAvailable, `${path}.networkAvailable`)
  const proxyHealthy = safeBool(rec.proxyHealthy, `${path}.proxyHealthy`)
  const offlineCatalogAvailable = safeBool(rec.offlineCatalogAvailable, `${path}.offlineCatalogAvailable`)
  const offlineCatalogDigest =
    'offlineCatalogDigest' in rec && rec.offlineCatalogDigest !== undefined
      ? safeNonEmptyString(rec.offlineCatalogDigest, `${path}.offlineCatalogDigest`, 'UNVERIFIED_ARTIFACT')
      : undefined
  if (offlineCatalogDigest !== undefined && !SHA256_HEX_RE.test(offlineCatalogDigest)) {
    failOnboarding('UNVERIFIED_ARTIFACT', `${path}.offlineCatalogDigest`, '离线目录摘要必须为 64 位小写 SHA-256')
  }
  const existingGatewayRunning = safeBool(rec.existingGatewayRunning, `${path}.existingGatewayRunning`)
  const existingInstanceId =
    'existingInstanceId' in rec && rec.existingInstanceId !== undefined
      ? safeId(rec.existingInstanceId, `${path}.existingInstanceId`)
      : undefined
  const existingStateRoot =
    'existingStateRoot' in rec && rec.existingStateRoot !== undefined
      ? safeNonEmptyString(rec.existingStateRoot, `${path}.existingStateRoot`)
      : undefined
  const installedComponentIds = plainList(
    rec.installedComponentIds,
    `${path}.installedComponentIds`,
    (v, loc) => safeId(v, loc),
  )
  let installedVersions: Readonly<Record<string, string>> | undefined
  if ('installedVersions' in rec && rec.installedVersions !== undefined) {
    const verMap = plainRecord(rec.installedVersions, `${path}.installedVersions`)
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(verMap)) {
      safeId(k, `${path}.installedVersions.${k}`)
      out[k] = safeNonEmptyString(v, `${path}.installedVersions.${k}`)
    }
    installedVersions = Object.freeze(out)
  }
  const existingWorkspaceCount = safeNonNegativeInt(rec.existingWorkspaceCount, `${path}.existingWorkspaceCount`)
  const interruptedCheckpointPresent = safeBool(
    rec.interruptedCheckpointPresent,
    `${path}.interruptedCheckpointPresent`,
  )
  let optionalToolchainAvailable: Readonly<Record<string, boolean>> | undefined
  if ('optionalToolchainAvailable' in rec && rec.optionalToolchainAvailable !== undefined) {
    const tcMap = plainRecord(rec.optionalToolchainAvailable, `${path}.optionalToolchainAvailable`)
    const out: Record<string, boolean> = {}
    for (const [k, v] of Object.entries(tcMap)) {
      safeId(k, `${path}.optionalToolchainAvailable.${k}`)
      out[k] = safeBool(v, `${path}.optionalToolchainAvailable.${k}`)
    }
    optionalToolchainAvailable = Object.freeze(out)
  }
  const catalogItems =
    'catalogItems' in rec && rec.catalogItems !== undefined
      ? plainList(rec.catalogItems, `${path}.catalogItems`, readCatalogItem)
      : undefined

  return Object.freeze({
    platformId,
    displayMode,
    nodeMajor,
    runtimeVerified,
    browserAvailable,
    availableDiskBytes,
    networkAvailable,
    proxyHealthy,
    offlineCatalogAvailable,
    ...(offlineCatalogDigest !== undefined ? { offlineCatalogDigest } : {}),
    existingGatewayRunning,
    ...(existingInstanceId !== undefined ? { existingInstanceId } : {}),
    ...(existingStateRoot !== undefined ? { existingStateRoot } : {}),
    installedComponentIds,
    ...(installedVersions !== undefined ? { installedVersions } : {}),
    existingWorkspaceCount,
    interruptedCheckpointPresent,
    ...(optionalToolchainAvailable !== undefined ? { optionalToolchainAvailable } : {}),
    ...(catalogItems !== undefined ? { catalogItems } : {}),
  })
}

function readSelection(raw: unknown, path: string, journey: OnboardingJourney): OnboardingSelection {
  const rec = plainRecord(raw, path, [
    'combination', 'profile', 'selectedEngineIds', 'includeManagementUi',
    'includeWorkbench', 'selectedFrontendIds', 'skippedComponentIds',
    'attachExistingInstanceId', 'remoteTarget',
  ])
  const combination = safeOneOf(rec.combination, ONBOARDING_COMBINATIONS, `${path}.combination`)
  const profile = safeOneOf(rec.profile, ONBOARDING_PROFILES, `${path}.profile`)
  const selectedEngineIds = plainList(rec.selectedEngineIds, `${path}.selectedEngineIds`, (v, loc) => {
    const id = safeId(v, loc)
    if (id !== 'unidataengine' && id !== 'uniflowengine') {
      failOnboarding('INVALID_ONBOARDING_INPUT', loc, '未知的本地受管引擎标识')
    }
    return id
  })
  const includeManagementUi = safeBool(rec.includeManagementUi, `${path}.includeManagementUi`)
  const includeWorkbench = safeBool(rec.includeWorkbench, `${path}.includeWorkbench`)
  const selectedFrontendIds = plainList(rec.selectedFrontendIds, `${path}.selectedFrontendIds`, (v, loc) => {
    const id = safeId(v, loc)
    if (!Object.hasOwn(ONBOARDING_COMPONENTS, id) || ONBOARDING_COMPONENTS[id].kind !== 'frontend') {
      failOnboarding('INVALID_ONBOARDING_INPUT', loc, '未知的可选前端组件标识')
    }
    return id
  })
  const skippedComponentIds = plainList(rec.skippedComponentIds, `${path}.skippedComponentIds`, (v, loc) =>
    safeId(v, loc),
  )
  const attachExistingInstanceId =
    'attachExistingInstanceId' in rec && rec.attachExistingInstanceId !== undefined
      ? safeId(rec.attachExistingInstanceId, `${path}.attachExistingInstanceId`)
      : undefined
  const remoteTarget =
    'remoteTarget' in rec && rec.remoteTarget !== undefined
      ? readRemoteTarget(rec.remoteTarget, `${path}.remoteTarget`)
      : undefined

  // Enforce strict combination consistency across GUI / CLI / unattended scripts
  if (combination === 'cli-only') {
    if (includeManagementUi || includeWorkbench) {
      failOnboarding(
        'INVALID_ONBOARDING_INPUT',
        `${path}.combination`,
        'cli-only 组合不得包含管理 UI 或独立工作台',
      )
    }
  } else if (combination === 'cli-plus-ui') {
    if (!includeManagementUi || includeWorkbench) {
      failOnboarding(
        'INVALID_ONBOARDING_INPUT',
        `${path}.combination`,
        'cli-plus-ui 组合必须启用管理 UI 且不包含独立工作台',
      )
    }
  } else if (combination === 'cli-plus-workbench') {
    if (includeManagementUi || !includeWorkbench) {
      failOnboarding(
        'INVALID_ONBOARDING_INPUT',
        `${path}.combination`,
        'cli-plus-workbench 组合必须启用独立工作台且不包含管理 UI',
      )
    }
  } else if (combination === 'cli-plus-ui-workbench') {
    if (!includeManagementUi || !includeWorkbench) {
      failOnboarding(
        'INVALID_ONBOARDING_INPUT',
        `${path}.combination`,
        'cli-plus-ui-workbench 组合必须同时包含管理 UI 与独立工作台',
      )
    }
  } else if (combination === 'skip-for-now') {
    if (
      selectedEngineIds.length > 0 ||
      includeManagementUi ||
      includeWorkbench ||
      selectedFrontendIds.length > 0
    ) {
      failOnboarding(
        'INVALID_ONBOARDING_INPUT',
        `${path}.combination`,
        'skip-for-now 不得同时选择待安装组件',
      )
    }
  }

  if (journey === 'remote-attach' && !remoteTarget) {
    failOnboarding('INVALID_ONBOARDING_INPUT', `${path}.remoteTarget`, 'remote-attach 路径必须提供远端连接目标')
  }

  return Object.freeze({
    combination,
    profile,
    selectedEngineIds,
    includeManagementUi,
    includeWorkbench,
    selectedFrontendIds,
    skippedComponentIds,
    ...(attachExistingInstanceId !== undefined ? { attachExistingInstanceId } : {}),
    ...(remoteTarget !== undefined ? { remoteTarget } : {}),
  })
}

export function buildOnboardingPlan(
  rawInput: BuildOnboardingPlanInput | unknown,
  nowMs: number = Date.now(),
): OnboardingPlan {
  if (typeof nowMs !== 'number' || !Number.isSafeInteger(nowMs) || nowMs < 0) {
    failOnboarding('INVALID_ONBOARDING_INPUT', 'nowMs', '当前时间戳无效')
  }
  const input = plainRecord(rawInput, 'input', [
    'planId', 'surface', 'journey', 'detection', 'selection', 'installPath', 'pathOptions', 'ttlMs',
  ])
  const planId = safeId(input.planId, 'input.planId')
  const surface = safeOneOf(input.surface, ONBOARDING_SURFACES, 'input.surface')
  const journey = safeOneOf(input.journey, ONBOARDING_JOURNEYS, 'input.journey')
  const detection = readDetection(input.detection, 'input.detection')
  const selection = readSelection(input.selection, 'input.selection', journey)
  const validatedPath = validateInstallPath(
    input.installPath,
    'input.installPath',
    input.pathOptions as InstallPathValidationOptions | undefined,
  )

  let ttlMs = DEFAULT_PLAN_TTL_MS
  if ('ttlMs' in input && input.ttlMs !== undefined) {
    ttlMs = safeNonNegativeInt(input.ttlMs, 'input.ttlMs')
    if (ttlMs < MIN_PLAN_TTL_MS || ttlMs > MAX_PLAN_TTL_MS) {
      failOnboarding('INVALID_ONBOARDING_INPUT', 'input.ttlMs', '计划有效期超出允许范围')
    }
  }

  // GUI first-launch requires desktop display + browser availability unless falling back to CLI
  if (surface === 'gui-first-launch' && (detection.displayMode === 'headless' || !detection.browserAvailable)) {
    failOnboarding('GUI_DISPLAY_UNAVAILABLE', 'input.surface')
  }

  // Node 24 runtime verification
  if (detection.nodeMajor !== 24 || !detection.runtimeVerified) {
    failOnboarding('MISSING_TOOLCHAIN', 'input.detection.nodeMajor')
  }

  // Attach-existing guard
  if (journey === 'attach-existing' && !detection.existingGatewayRunning && detection.installedComponentIds.length === 0) {
    failOnboarding('INSTANCE_NOT_FOUND', 'input.journey', '当前目录下未检测到可接入的已有服务或安装记录')
  }

  const installedSet = new Set(detection.installedComponentIds)
  const catalogById = new Map<string, OnboardingCatalogSourceItem>()
  for (const item of detection.catalogItems ?? []) {
    if (
      item.compatiblePlatforms &&
      !item.compatiblePlatforms.includes('*') &&
      !item.compatiblePlatforms.includes(detection.platformId)
    ) {
      failOnboarding(
        'VERSION_INCOMPATIBLE',
        'input.detection.catalogItems',
        `组件 ${item.id} 不兼容当前平台 ${detection.platformId}`,
      )
    }
    catalogById.set(item.id, item)
  }

  const requestedIds = new Set<string>(['unigateway'])
  for (const id of selection.selectedEngineIds) requestedIds.add(id)
  if (selection.includeManagementUi) requestedIds.add('unigateway.management-ui')
  if (selection.includeWorkbench) requestedIds.add('union.workbench')
  for (const id of selection.selectedFrontendIds) requestedIds.add(id)

  const items: OnboardingPlanItem[] = []
  let totalDownloadBytes = 0
  let totalDiskRequiredBytes = 0
  const permissionSet = new Set<OnboardingPermission>()

  for (const id of ONBOARDING_COMPONENT_IDS) {
    const spec = ONBOARDING_COMPONENTS[id]
    if (!requestedIds.has(id)) continue

    const alreadyInstalled = installedSet.has(id)
    const fromVersion = detection.installedVersions?.[id] ?? (alreadyInstalled ? spec.defaultVersion : null)
    const catalogEntry = catalogById.get(id)

    let action: OnboardingPlanAction
    let sourceType: OnboardingPlanItem['sourceType']
    let toVersion: string | null = catalogEntry?.version ?? spec.defaultVersion
    let downloadBytes = 0
    let diskRequiredBytes = 0
    let sha256: string | null = catalogEntry?.sha256 ?? null
    let signatureVerified = catalogEntry?.signatureVerified ?? false
    let publisher = catalogEntry?.publisher ?? 'union'

    if (selection.combination === 'skip-for-now' && id === 'unigateway') {
      action = alreadyInstalled ? 'reuse' : 'skip'
      sourceType = alreadyInstalled ? 'local-existing' : 'none'
      toVersion = alreadyInstalled ? fromVersion : null
      signatureVerified = alreadyInstalled
    } else if (id === 'unigateway') {
      action = journey === 'resume-recovery' ? 'recover' : alreadyInstalled ? 'reuse' : 'install'
      sourceType = 'bundled-offline'
      diskRequiredBytes = alreadyInstalled ? 0 : spec.estimatedDiskBytes
      signatureVerified = true
    } else if (alreadyInstalled && journey !== 'resume-recovery') {
      if (catalogEntry && fromVersion && catalogEntry.version !== fromVersion) {
        action = 'upgrade'
        sourceType = catalogEntry.sourceType
        downloadBytes = catalogEntry.sourceType === 'verified-mirror' ? catalogEntry.downloadBytes : 0
        diskRequiredBytes = catalogEntry.diskRequiredBytes
      } else {
        action = 'reuse'
        sourceType = 'local-existing'
        toVersion = fromVersion
        signatureVerified = true
      }
    } else {
      // Needs installation or recovery from catalog / network / offline
      if (catalogEntry) {
        action = journey === 'resume-recovery' ? 'recover' : 'install'
        sourceType = catalogEntry.sourceType
        downloadBytes = catalogEntry.sourceType === 'verified-mirror' ? catalogEntry.downloadBytes : 0
        diskRequiredBytes = catalogEntry.diskRequiredBytes
      } else if (detection.offlineCatalogAvailable) {
        action = journey === 'resume-recovery' ? 'recover' : 'install'
        sourceType = 'bundled-offline'
        downloadBytes = 0
        diskRequiredBytes = spec.estimatedDiskBytes
        sha256 = detection.offlineCatalogDigest ?? null
        signatureVerified = Boolean(detection.offlineCatalogDigest)
      } else {
        if (!detection.proxyHealthy) {
          failOnboarding('PROXY_ERROR', 'input.detection.proxyHealthy')
        }
        if (!detection.networkAvailable) {
          failOnboarding('NETWORK_UNAVAILABLE', 'input.detection.networkAvailable')
        }
        action = journey === 'resume-recovery' ? 'recover' : 'install'
        sourceType = 'verified-mirror'
        downloadBytes = spec.estimatedDownloadBytes
        diskRequiredBytes = spec.estimatedDiskBytes
        signatureVerified = true
      }
    }

    if (action !== 'skip' && action !== 'reuse') {
      totalDownloadBytes += downloadBytes
      totalDiskRequiredBytes += diskRequiredBytes
      for (const perm of spec.defaultPermissions) permissionSet.add(perm)
    }

    items.push(
      Object.freeze({
        id,
        title: spec.title,
        kind: spec.kind,
        action,
        sourceType,
        fromVersion,
        toVersion,
        publisher,
        sha256,
        signatureVerified,
        downloadBytes,
        diskRequiredBytes,
        permissions: spec.defaultPermissions,
        optionalDependencies: spec.optionalDependencies,
      }),
    )
  }

  const safetyBufferBytes =
    selection.combination === 'skip-for-now' ? 0 : DEFAULT_SAFETY_BUFFER_BYTES
  if (totalDiskRequiredBytes + safetyBufferBytes > detection.availableDiskBytes) {
    failOnboarding(
      'DISK_SPACE_INSUFFICIENT',
      'input.detection.availableDiskBytes',
      `所需磁盘空间 (${totalDiskRequiredBytes + safetyBufferBytes} B) 超出可用空间 (${detection.availableDiskBytes} B)`,
    )
  }

  const unselectedComponents = Object.freeze(
    ONBOARDING_COMPONENT_IDS.filter(id => !requestedIds.has(id)),
  )

  const optionalDependencyStatus = Object.freeze(
    Object.entries(ONBOARDING_OPTIONAL_DEPENDENCIES).map(([depId, depSpec]) =>
      Object.freeze({
        id: depId,
        available: detection.optionalToolchainAvailable?.[depId] === true,
        degradedBehavior: depSpec.degradedBehavior,
      }),
    ),
  )

  const instanceId =
    selection.attachExistingInstanceId ??
    detection.existingInstanceId ??
    `inst-${sha256Hex(`${validatedPath.path}|${planId}`).slice(0, 12)}`

  const existingStateDetected =
    detection.existingGatewayRunning ||
    detection.installedComponentIds.length > 0 ||
    detection.existingWorkspaceCount > 0 ||
    detection.interruptedCheckpointPresent

  const firstResultTarget: OnboardingFirstResultTarget = Object.freeze(
    selection.combination === 'skip-for-now'
      ? {
          primaryKind: 'none',
          cliCommand: './unigateway status',
          managementUiHint: null,
          workbenchHint: null,
          reversible: true as const,
          usesPersonalData: false as const,
        }
      : journey === 'remote-attach'
        ? {
            primaryKind: 'remote-probe',
            cliCommand: `./unigateway probe ${selection.remoteTarget!.remoteId}`,
            managementUiHint: selection.includeManagementUi ? '打开管理台“远端连接”页查看探活结果' : null,
            workbenchHint: selection.includeWorkbench ? '在独立工作台连接远端受限业务会话' : null,
            reversible: true as const,
            usesPersonalData: false as const,
          }
        : selection.includeWorkbench
          ? {
              primaryKind: 'workbench-document',
              cliCommand: './unigateway status',
              managementUiHint: selection.includeManagementUi ? '打开管理台查看引擎健康与路由' : null,
              workbenchHint: '在隔离工作区新建、保存并重开首个文档/表格/导图样本',
              reversible: true as const,
              usesPersonalData: false as const,
            }
          : selection.includeManagementUi
            ? {
                primaryKind: 'management-ui-health',
                cliCommand: './unigateway status',
                managementUiHint: '打开管理台“服务与健康”查看实例状态与可执行路由',
                workbenchHint: null,
                reversible: true as const,
                usesPersonalData: false as const,
              }
            : {
                primaryKind: 'cli-query',
                cliCommand: selection.selectedEngineIds.includes('unidataengine')
                  ? './unigateway probe unidataengine'
                  : selection.selectedEngineIds.includes('uniflowengine')
                    ? './unigateway probe uniflowengine'
                    : './unigateway status',
                managementUiHint: null,
                workbenchHint: null,
                reversible: true as const,
                usesPersonalData: false as const,
              },
  )

  const requiredPermissions = Object.freeze([...permissionSet].sort() as OnboardingPermission[])
  const canonicalPayload = JSON.stringify({
    schemaVersion: ONBOARDING_SCHEMA_VERSION,
    planId,
    journey,
    combination: selection.combination,
    profile: selection.profile,
    instanceId,
    installPath: validatedPath.path,
    platformId: detection.platformId,
    items,
    requiredPermissions,
    totalDownloadBytes,
    totalDiskRequiredBytes,
  })
  const planDigest = sha256Hex(canonicalPayload)

  return Object.freeze({
    schemaVersion: ONBOARDING_SCHEMA_VERSION,
    planId,
    planDigest,
    surface,
    journey,
    combination: selection.combination,
    profile: selection.profile,
    instanceId,
    installPath: validatedPath.path,
    platformId: detection.platformId,
    displayMode: detection.displayMode,
    createdAt: nowMs,
    expiresAt: nowMs + ttlMs,
    items: Object.freeze(items),
    unselectedComponents,
    requiredPermissions,
    totalDownloadBytes,
    totalDiskRequiredBytes,
    safetyBufferBytes,
    availableDiskBytes: detection.availableDiskBytes,
    optionalDependencyStatus,
    existingStateDetected,
    existingWorkspaceCount: detection.existingWorkspaceCount,
    preservesExistingWorkspaces: true as const,
    modifiesVsCode: false as const,
    requiresExistingStateAck: existingStateDetected || journey === 'attach-existing',
    recoveryEntry: Object.freeze({
      checkpointCapable: true as const,
      rollbackCommand: `./unigateway plan rollback ${items[0]?.id ?? 'unigateway'}`,
      resumeCommand: './unigateway quickstart --resume',
    }),
    firstResultTarget,
  })
}

export interface OnboardingPlanConfirmation {
  readonly planId: string
  readonly planDigest: string
  readonly instanceId: string
  readonly surface: OnboardingSurface
  readonly confirmed: boolean
  readonly acceptedInstallPath: string
  readonly acceptedPermissions: readonly OnboardingPermission[]
  readonly acknowledgedExistingState?: boolean
  readonly nonInteractiveFlag?: boolean
  readonly confirmedAt?: number | string
}

export interface OnboardingConfirmationOptions {
  readonly usedPlanIds?: ReadonlySet<string> | readonly string[]
}

export interface ValidatedOnboardingConfirmation {
  readonly valid: true
  readonly planId: string
  readonly planDigest: string
  readonly instanceId: string
  readonly surface: OnboardingSurface
  readonly expiresAt: number
  readonly remainingMs: number
}

export function validateOnboardingPlanConfirmation(
  rawPlan: unknown,
  rawConfirmation: unknown,
  nowMs: number = Date.now(),
  rawOptions?: OnboardingConfirmationOptions,
): ValidatedOnboardingConfirmation {
  if (typeof nowMs !== 'number' || !Number.isSafeInteger(nowMs) || nowMs < 0) {
    failOnboarding('INVALID_ONBOARDING_INPUT', 'nowMs', '当前时间戳无效')
  }

  let usedPlanIds = new Set<string>()
  if (rawOptions !== undefined) {
    const opts = plainRecord(rawOptions, 'options', ['usedPlanIds'])
    if ('usedPlanIds' in opts && opts.usedPlanIds !== undefined) {
      if (opts.usedPlanIds instanceof Set) {
        usedPlanIds = new Set(
          [...opts.usedPlanIds].map((v, idx) => safeId(v, `options.usedPlanIds[${idx}]`)),
        )
      } else {
        const arr = plainList(opts.usedPlanIds, 'options.usedPlanIds', (v, loc) => safeId(v, loc))
        usedPlanIds = new Set(arr)
      }
    }
  }

  if (!rawPlan || typeof rawPlan !== 'object' || Array.isArray(rawPlan)) {
    failOnboarding('INVALID_ONBOARDING_INPUT', 'plan', '安装计划必须为纯对象')
  }
  const planObj = plainRecord(rawPlan, 'plan')
  const planId = safeId(planObj.planId, 'plan.planId')
  const planDigest = safeNonEmptyString(planObj.planDigest, 'plan.planDigest', 'PLAN_DIGEST_MISMATCH')
  if (!SHA256_HEX_RE.test(planDigest)) {
    failOnboarding('PLAN_DIGEST_MISMATCH', 'plan.planDigest', '计划摘要格式无效')
  }
  const instanceId = safeId(planObj.instanceId, 'plan.instanceId')
  const installPath = safeNonEmptyString(planObj.installPath, 'plan.installPath')
  const expiresAt = safeTimestampMs(planObj.expiresAt, 'plan.expiresAt')
  const requiredPermissions = plainList(
    planObj.requiredPermissions,
    'plan.requiredPermissions',
    (v, loc) => safeOneOf(v, ONBOARDING_PERMISSIONS, loc),
  )
  const requiresExistingStateAck = safeBool(planObj.requiresExistingStateAck, 'plan.requiresExistingStateAck')

  const conf = plainRecord(
    rawConfirmation,
    'confirmation',
    [
      'planId', 'planDigest', 'instanceId', 'surface', 'confirmed',
      'acceptedInstallPath', 'acceptedPermissions', 'acknowledgedExistingState',
      'nonInteractiveFlag', 'confirmedAt',
    ],
    'MISSING_CONFIRMATION',
  )
  const confPlanId = safeId(conf.planId, 'confirmation.planId', 'PLAN_CONFLICT')
  const confDigest = safeNonEmptyString(conf.planDigest, 'confirmation.planDigest', 'PLAN_DIGEST_MISMATCH')
  if (!SHA256_HEX_RE.test(confDigest)) {
    failOnboarding('PLAN_DIGEST_MISMATCH', 'confirmation.planDigest', '确认摘要格式必须为 64 位小写 SHA-256')
  }
  const confInstanceId = safeId(conf.instanceId, 'confirmation.instanceId', 'PLAN_CONFLICT')
  const confSurface = safeOneOf(conf.surface, ONBOARDING_SURFACES, 'confirmation.surface')
  const confirmed = safeBool(conf.confirmed, 'confirmation.confirmed', 'MISSING_CONFIRMATION')
  const acceptedInstallPath = safeNonEmptyString(
    conf.acceptedInstallPath,
    'confirmation.acceptedInstallPath',
    'MISSING_CONFIRMATION',
  )
  const acceptedPermissions = plainList(
    conf.acceptedPermissions,
    'confirmation.acceptedPermissions',
    (v, loc) => safeOneOf(v, ONBOARDING_PERMISSIONS, loc, 'MISSING_CONFIRMATION'),
    'MISSING_CONFIRMATION',
  )
  if ('confirmedAt' in conf && conf.confirmedAt !== undefined) {
    safeTimestampMs(conf.confirmedAt, 'confirmation.confirmedAt')
  }

  if (usedPlanIds.has(planId) || usedPlanIds.has(confPlanId)) {
    failOnboarding('PLAN_CONFLICT', 'confirmation.planId', '该引导计划已消费，禁止重复执行')
  }
  if (nowMs >= expiresAt) {
    failOnboarding('PLAN_EXPIRED', 'plan.expiresAt')
  }
  if (confPlanId !== planId) {
    failOnboarding('PLAN_CONFLICT', 'confirmation.planId', '确认的计划 ID 与待确认计划不匹配')
  }
  if (confInstanceId !== instanceId) {
    failOnboarding('PLAN_CONFLICT', 'confirmation.instanceId', '确认的实例 ID 与目标计划不匹配')
  }
  if (!equalConstantTime(confDigest, planDigest)) {
    failOnboarding('PLAN_DIGEST_MISMATCH', 'confirmation.planDigest')
  }
  if (!confirmed) {
    failOnboarding('MISSING_CONFIRMATION', 'confirmation.confirmed', '用户未确认执行当前计划')
  }
  if (acceptedInstallPath !== installPath) {
    failOnboarding('MISSING_CONFIRMATION', 'confirmation.acceptedInstallPath', '未确认计划指定的安装路径')
  }
  const acceptedPermSet = new Set(acceptedPermissions)
  for (const perm of requiredPermissions) {
    if (!acceptedPermSet.has(perm)) {
      failOnboarding('MISSING_CONFIRMATION', 'confirmation.acceptedPermissions', '未完整确认计划所需权限')
    }
  }
  if (requiresExistingStateAck && conf.acknowledgedExistingState !== true) {
    failOnboarding(
      'MISSING_CONFIRMATION',
      'confirmation.acknowledgedExistingState',
      '检测到已有状态，必须显式确认接入或隔离策略',
    )
  }
  if (confSurface === 'unattended-script' && conf.nonInteractiveFlag !== true) {
    failOnboarding(
      'MISSING_CONFIRMATION',
      'confirmation.nonInteractiveFlag',
      '无人值守模式必须显式携带非交互确认标志（nonInteractiveFlag: true）',
    )
  }

  return Object.freeze({
    valid: true as const,
    planId,
    planDigest,
    instanceId,
    surface: confSurface,
    expiresAt,
    remainingMs: expiresAt - nowMs,
  })
}

// ---------- 4. State Machine & Transitions ----------

export interface OnboardingTransitionRule {
  readonly from: OnboardingState
  readonly event: OnboardingEvent
  readonly to: OnboardingState
  readonly description: string
}

export const ONBOARDING_TRANSITIONS: readonly OnboardingTransitionRule[] = Object.freeze([
  // Entry -> Detecting
  Object.freeze({ from: 'entry', event: 'start', to: 'detecting', description: '开始本机环境与既有状态检测' }),
  Object.freeze({ from: 'entry', event: 'cancel', to: 'cancelled', description: '在入口直接退出，无任何写入' }),
  Object.freeze({ from: 'entry', event: 'fallback-cli', to: 'entry', description: '无图形环境时切换为 CLI 入口' }),

  // Detecting -> Recovery / Purpose / Plan / Error
  Object.freeze({ from: 'detecting', event: 'detected-clean', to: 'purpose-selection', description: '空白环境进入用途选择' }),
  Object.freeze({ from: 'detecting', event: 'detected-existing', to: 'purpose-selection', description: '检测到已有安装，进入路径选择（增装/接入）' }),
  Object.freeze({ from: 'detecting', event: 'detected-interrupted', to: 'recovery-prompt', description: '检测到中断检查点，进入恢复提示' }),
  Object.freeze({ from: 'detecting', event: 'preview-plan', to: 'plan-review', description: '无人值守脚本携带声明配置直接生成并审阅计划' }),
  Object.freeze({ from: 'detecting', event: 'detected-error', to: 'failed', description: '检测阶段遇到缺失运行时等阻断错误' }),
  Object.freeze({ from: 'detecting', event: 'cancel', to: 'cancelled', description: '检测阶段取消，无任何写入' }),

  // Recovery prompt
  Object.freeze({ from: 'recovery-prompt', event: 'choose-resume', to: 'plan-review', description: '选择从检查点续装，进入恢复计划确认' }),
  Object.freeze({ from: 'recovery-prompt', event: 'choose-rollback', to: 'plan-review', description: '选择安全回退至上一版' }),
  Object.freeze({ from: 'recovery-prompt', event: 'choose-fresh-isolated', to: 'purpose-selection', description: '选择在新的隔离目录重新配置' }),
  Object.freeze({ from: 'recovery-prompt', event: 'cancel', to: 'cancelled', description: '退出恢复向导，保留原有恢复点不动' }),

  // Purpose selection
  Object.freeze({ from: 'purpose-selection', event: 'select-purpose', to: 'component-selection', description: '确认用途后进入组件自选/跳过页' }),
  Object.freeze({ from: 'purpose-selection', event: 'back', to: 'entry', description: '返回引导入口' }),
  Object.freeze({ from: 'purpose-selection', event: 'cancel', to: 'cancelled', description: '取消引导，无写入无下载' }),

  // Component selection
  Object.freeze({ from: 'component-selection', event: 'select-components', to: 'target-and-path', description: '确认所选/跳过组件，进入路径与权限检查' }),
  Object.freeze({ from: 'component-selection', event: 'back', to: 'purpose-selection', description: '返回修改用途或接入方式（保留选项）' }),
  Object.freeze({ from: 'component-selection', event: 'cancel', to: 'cancelled', description: '取消引导，无写入无下载' }),

  // Target & Path
  Object.freeze({ from: 'target-and-path', event: 'confirm-path', to: 'plan-review', description: '路径与权限预检通过，生成计划预览' }),
  Object.freeze({ from: 'target-and-path', event: 'back', to: 'component-selection', description: '返回调整组件' }),
  Object.freeze({ from: 'target-and-path', event: 'cancel', to: 'cancelled', description: '取消引导，无写入无下载' }),
  Object.freeze({ from: 'target-and-path', event: 'fail', to: 'failed', description: '路径不安全或空间不足' }),

  // Plan review
  Object.freeze({ from: 'plan-review', event: 'request-confirm', to: 'confirming', description: '进入显式确认步骤' }),
  Object.freeze({ from: 'plan-review', event: 'confirm-apply', to: 'applying', description: '无人值守/单步确认后直接执行已校验计划' }),
  Object.freeze({ from: 'plan-review', event: 'back', to: 'target-and-path', description: '返回修改路径或组件（不执行写入）' }),
  Object.freeze({ from: 'plan-review', event: 'cancel', to: 'cancelled', description: '拒绝当前计划并退出，无写入无下载' }),
  Object.freeze({ from: 'plan-review', event: 'fail', to: 'failed', description: '计划校验失败（如空间不足/签名异常）' }),

  // Confirming
  Object.freeze({ from: 'confirming', event: 'confirm-apply', to: 'applying', description: '显式确认通过，开始按检查点执行计划' }),
  Object.freeze({ from: 'confirming', event: 'back', to: 'plan-review', description: '返回计划预览页（取消确认）' }),
  Object.freeze({ from: 'confirming', event: 'cancel', to: 'cancelled', description: '拒绝确认并安全退出，无任何业务写入' }),
  Object.freeze({ from: 'confirming', event: 'fail', to: 'failed', description: '确认已过期、缺失或摘要冲突' }),

  // Applying
  Object.freeze({ from: 'applying', event: 'step-progress', to: 'applying', description: '更新当前已完成的安装步骤检查点' }),
  Object.freeze({ from: 'applying', event: 'apply-succeeded', to: 'verifying-first-result', description: '安装或接入完成，进入首个成功结果校验' }),
  Object.freeze({ from: 'applying', event: 'fail', to: 'failed', description: '安装中途失败或中断，保留检查点以便续装' }),

  // Verifying first result
  Object.freeze({ from: 'verifying-first-result', event: 'verify-succeeded', to: 'completed', description: '首个健康检查或示例操作成功，结束引导' }),
  Object.freeze({ from: 'verifying-first-result', event: 'fail', to: 'failed', description: '首验探活或示例操作失败，进入故障恢复指引' }),

  // Failed -> Retry / Recovery / Fallback / Cancel
  Object.freeze({ from: 'failed', event: 'retry', to: 'detecting', description: '重新检测环境并尝试恢复' }),
  Object.freeze({ from: 'failed', event: 'choose-resume', to: 'recovery-prompt', description: '从保存的检查点进入恢复流程' }),
  Object.freeze({ from: 'failed', event: 'back', to: 'component-selection', description: '返回修改组件选择（仅在未写入前有效）' }),
  Object.freeze({ from: 'failed', event: 'fallback-cli', to: 'entry', description: '从不可用的图形引导切换到 CLI 引导' }),
  Object.freeze({ from: 'failed', event: 'cancel', to: 'cancelled', description: '安全退出失败状态' }),
])

const TRANSITION_INDEX = new Map<string, OnboardingTransitionRule>(
  ONBOARDING_TRANSITIONS.map(rule => [`${rule.from}::${rule.event}`, rule]),
)

export interface OnboardingFirstResultEvidence {
  readonly kind: 'cli-query' | 'management-ui-health' | 'workbench-document' | 'remote-probe' | 'none'
  readonly verified: boolean
  readonly reversible: boolean
  readonly usesPersonalData: boolean
  readonly detail?: string
}

export interface OnboardingSession {
  readonly schemaVersion: typeof ONBOARDING_SCHEMA_VERSION
  readonly sessionId: string
  readonly surface: OnboardingSurface
  readonly journey: OnboardingJourney
  readonly state: OnboardingState
  readonly completedSteps: readonly OnboardingApplyStep[]
  readonly activeStep: OnboardingApplyStep | null
  readonly writesPerformed: boolean
  readonly downloadsPerformed: boolean
  readonly existingWorkspacePreserved: true
  readonly plan?: OnboardingPlan
  readonly confirmedPlanId?: string
  readonly confirmedPlanDigest?: string
  readonly lastErrorCode?: OnboardingErrorCode
  readonly history: readonly {
    readonly from: OnboardingState
    readonly event: OnboardingEvent
    readonly to: OnboardingState
    readonly at: number
  }[]
  readonly createdAt: number
  readonly updatedAt: number
}

export function createOnboardingSession(params: {
  readonly sessionId: string
  readonly surface: OnboardingSurface
  readonly journey: OnboardingJourney
  readonly nowMs?: number
}): OnboardingSession {
  const nowMs = params.nowMs ?? Date.now()
  if (typeof nowMs !== 'number' || !Number.isSafeInteger(nowMs) || nowMs < 0) {
    failOnboarding('INVALID_ONBOARDING_INPUT', 'nowMs', '无效的时间戳')
  }
  const sessionId = safeId(params.sessionId, 'sessionId')
  const surface = safeOneOf(params.surface, ONBOARDING_SURFACES, 'surface')
  const journey = safeOneOf(params.journey, ONBOARDING_JOURNEYS, 'journey')
  return Object.freeze({
    schemaVersion: ONBOARDING_SCHEMA_VERSION,
    sessionId,
    surface,
    journey,
    state: 'entry',
    completedSteps: Object.freeze([]),
    activeStep: null,
    writesPerformed: false,
    downloadsPerformed: false,
    existingWorkspacePreserved: true as const,
    history: Object.freeze([]),
    createdAt: nowMs,
    updatedAt: nowMs,
  })
}

export interface TransitionPayload {
  readonly plan?: OnboardingPlan
  readonly confirmation?: OnboardingPlanConfirmation
  readonly usedPlanIds?: ReadonlySet<string> | readonly string[]
  readonly step?: OnboardingApplyStep
  readonly errorCode?: OnboardingErrorCode
  readonly firstResult?: OnboardingFirstResultEvidence
  readonly surfaceOverride?: OnboardingSurface
}

export function transitionOnboardingState(
  session: OnboardingSession,
  event: OnboardingEvent,
  rawPayload?: TransitionPayload,
  nowMs: number = Date.now(),
): OnboardingSession {
  if (typeof nowMs !== 'number' || !Number.isSafeInteger(nowMs) || nowMs < 0) {
    failOnboarding('INVALID_ONBOARDING_INPUT', 'nowMs', '无效的时间戳')
  }
  const validatedEvent = safeOneOf(event, ONBOARDING_EVENTS, 'event')
  const rule = TRANSITION_INDEX.get(`${session.state}::${validatedEvent}`)
  if (!rule) {
    failOnboarding(
      'INVALID_TRANSITION',
      'event',
      `状态 ${session.state} 不允许执行事件 ${validatedEvent}`,
      { state: session.state, event: validatedEvent },
    )
  }

  const payload = rawPayload
    ? plainRecord(rawPayload, 'payload', [
        'plan', 'confirmation', 'usedPlanIds', 'step', 'errorCode', 'firstResult', 'surfaceOverride',
      ])
    : {}

  let nextSurface = session.surface
  let nextPlan = session.plan
  let nextConfirmedPlanId = session.confirmedPlanId
  let nextConfirmedPlanDigest = session.confirmedPlanDigest
  let nextCompletedSteps = [...session.completedSteps]
  let nextActiveStep = session.activeStep
  let nextWritesPerformed = session.writesPerformed
  let nextDownloadsPerformed = session.downloadsPerformed
  let nextLastErrorCode = session.lastErrorCode

  // Guard: returning back from failed is only allowed before writes began
  if (session.state === 'failed' && validatedEvent === 'back' && session.writesPerformed) {
    failOnboarding(
      'INVALID_TRANSITION',
      'event',
      '已开始写入后不可直接回退到组件选择页，请使用恢复或回退选项',
      { state: session.state, event: validatedEvent },
    )
  }

  if (validatedEvent === 'fallback-cli') {
    nextSurface = payload.surfaceOverride
      ? safeOneOf(payload.surfaceOverride, ['cli-wizard', 'unattended-script'], 'payload.surfaceOverride')
      : 'cli-wizard'
  }

  if (validatedEvent === 'preview-plan' || validatedEvent === 'confirm-path') {
    if (!payload.plan) {
      failOnboarding('INVALID_ONBOARDING_INPUT', 'payload.plan', '进入计划预览必须附带有效安装计划')
    }
    nextPlan = payload.plan as OnboardingPlan
    nextConfirmedPlanId = undefined
    nextConfirmedPlanDigest = undefined
  }

  if (validatedEvent === 'confirm-apply') {
    const activePlan = (payload.plan as OnboardingPlan | undefined) ?? session.plan
    if (!activePlan) {
      failOnboarding('MISSING_CONFIRMATION', 'payload.plan', '缺少待确认的安装计划')
    }
    if (!payload.confirmation) {
      failOnboarding('MISSING_CONFIRMATION', 'payload.confirmation')
    }
    const validatedConf = validateOnboardingPlanConfirmation(
      activePlan,
      payload.confirmation,
      nowMs,
      payload.usedPlanIds ? { usedPlanIds: payload.usedPlanIds as readonly string[] } : undefined,
    )
    nextPlan = activePlan
    nextConfirmedPlanId = validatedConf.planId
    nextConfirmedPlanDigest = validatedConf.planDigest
    nextActiveStep = 'verify-source'
    const hasWrite = activePlan.items.some(item => item.action !== 'skip' && item.action !== 'reuse')
    const hasDownload = activePlan.totalDownloadBytes > 0
    if (hasWrite) nextWritesPerformed = true
    if (hasDownload) nextDownloadsPerformed = true
  }

  if (validatedEvent === 'step-progress') {
    const step = safeOneOf(payload.step, ONBOARDING_APPLY_STEPS, 'payload.step')
    if (!nextCompletedSteps.includes(step)) {
      nextCompletedSteps.push(step)
    }
    const idx = ONBOARDING_APPLY_STEPS.indexOf(step)
    nextActiveStep = idx + 1 < ONBOARDING_APPLY_STEPS.length ? ONBOARDING_APPLY_STEPS[idx + 1] : null
  }

  if (validatedEvent === 'apply-succeeded') {
    nextActiveStep = null
    for (const step of ONBOARDING_APPLY_STEPS) {
      if (!nextCompletedSteps.includes(step)) nextCompletedSteps.push(step)
    }
  }

  if (validatedEvent === 'verify-succeeded') {
    const ev = plainRecord(
      payload.firstResult,
      'payload.firstResult',
      ['kind', 'verified', 'reversible', 'usesPersonalData', 'detail'],
    )
    safeOneOf(
      ev.kind,
      ['cli-query', 'management-ui-health', 'workbench-document', 'remote-probe', 'none'],
      'payload.firstResult.kind',
    )
    if (safeBool(ev.verified, 'payload.firstResult.verified') !== true) {
      failOnboarding('INVALID_TRANSITION', 'payload.firstResult.verified', '首个成功结果尚未验证通过')
    }
    if (safeBool(ev.reversible, 'payload.firstResult.reversible') !== true) {
      failOnboarding('INVALID_ONBOARDING_INPUT', 'payload.firstResult.reversible', '引导示例操作必须可逆')
    }
    if (safeBool(ev.usesPersonalData, 'payload.firstResult.usesPersonalData') !== false) {
      failOnboarding('INVALID_ONBOARDING_INPUT', 'payload.firstResult.usesPersonalData', '引导示例严禁接入个人资料')
    }
  }

  if (validatedEvent === 'fail' || validatedEvent === 'detected-error') {
    nextLastErrorCode = safeOneOf(payload.errorCode, ONBOARDING_ERROR_CODES, 'payload.errorCode')
  } else if (rule.to !== 'failed') {
    nextLastErrorCode = undefined
  }

  if (rule.to === 'cancelled') {
    // Guarantee zero writes on pre-apply cancel
    if (session.writesPerformed || session.downloadsPerformed) {
      failOnboarding('INVALID_TRANSITION', 'event', '已发生写入时不可直接取消')
    }
  }

  const nextHistory = Object.freeze([
    ...session.history,
    Object.freeze({
      from: session.state,
      event: validatedEvent,
      to: rule.to,
      at: nowMs,
    }),
  ])

  return Object.freeze({
    schemaVersion: ONBOARDING_SCHEMA_VERSION,
    sessionId: session.sessionId,
    surface: nextSurface,
    journey: session.journey,
    state: rule.to,
    completedSteps: Object.freeze(nextCompletedSteps),
    activeStep: nextActiveStep,
    writesPerformed: nextWritesPerformed,
    downloadsPerformed: nextDownloadsPerformed,
    existingWorkspacePreserved: true as const,
    ...(nextPlan !== undefined ? { plan: nextPlan } : {}),
    ...(nextConfirmedPlanId !== undefined ? { confirmedPlanId: nextConfirmedPlanId } : {}),
    ...(nextConfirmedPlanDigest !== undefined ? { confirmedPlanDigest: nextConfirmedPlanDigest } : {}),
    ...(nextLastErrorCode !== undefined ? { lastErrorCode: nextLastErrorCode } : {}),
    history: nextHistory,
    createdAt: session.createdAt,
    updatedAt: nowMs,
  })
}

// ---------- 5. Checkpoint & Resume Recovery Contract ----------

export interface OnboardingCheckpoint {
  readonly schemaVersion: typeof ONBOARDING_SCHEMA_VERSION
  readonly sessionId: string
  readonly journey: OnboardingJourney
  readonly surface: OnboardingSurface
  readonly state: OnboardingState
  readonly installPath: string
  readonly planId: string
  readonly planDigest: string
  readonly completedSteps: readonly OnboardingApplyStep[]
  readonly activeStep: OnboardingApplyStep | null
  readonly writesPerformed: boolean
  readonly existingWorkspacePreserved: true
  readonly lastErrorCode?: OnboardingErrorCode
  readonly savedAt: number
}

export function createOnboardingCheckpoint(
  session: OnboardingSession,
  nowMs: number = Date.now(),
): OnboardingCheckpoint {
  if (!session.plan) {
    failOnboarding('INVALID_ONBOARDING_INPUT', 'session.plan', '仅在生成计划后才可创建可恢复检查点')
  }
  if (typeof nowMs !== 'number' || !Number.isSafeInteger(nowMs) || nowMs < 0) {
    failOnboarding('INVALID_ONBOARDING_INPUT', 'nowMs', '无效的时间戳')
  }
  return Object.freeze({
    schemaVersion: ONBOARDING_SCHEMA_VERSION,
    sessionId: session.sessionId,
    journey: session.journey,
    surface: session.surface,
    state: session.state,
    installPath: session.plan.installPath,
    planId: session.plan.planId,
    planDigest: session.plan.planDigest,
    completedSteps: session.completedSteps,
    activeStep: session.activeStep,
    writesPerformed: session.writesPerformed,
    existingWorkspacePreserved: true as const,
    ...(session.lastErrorCode !== undefined ? { lastErrorCode: session.lastErrorCode } : {}),
    savedAt: nowMs,
  })
}

export function validateOnboardingCheckpoint(
  rawCheckpoint: unknown,
  expectedPlan?: { readonly planId?: string; readonly planDigest?: string; readonly installPath?: string },
): OnboardingCheckpoint {
  const cp = plainRecord(rawCheckpoint, 'checkpoint', [
    'schemaVersion', 'sessionId', 'journey', 'surface', 'state', 'installPath',
    'planId', 'planDigest', 'completedSteps', 'activeStep', 'writesPerformed',
    'existingWorkspacePreserved', 'lastErrorCode', 'savedAt',
  ])
  if (cp.schemaVersion !== ONBOARDING_SCHEMA_VERSION) {
    failOnboarding('VERSION_INCOMPATIBLE', 'checkpoint.schemaVersion', '检查点结构版本不兼容')
  }
  const sessionId = safeId(cp.sessionId, 'checkpoint.sessionId')
  const journey = safeOneOf(cp.journey, ONBOARDING_JOURNEYS, 'checkpoint.journey')
  const surface = safeOneOf(cp.surface, ONBOARDING_SURFACES, 'checkpoint.surface')
  const state = safeOneOf(cp.state, ONBOARDING_STATES, 'checkpoint.state')
  const installPath = validateInstallPath(cp.installPath, 'checkpoint.installPath').path
  const planId = safeId(cp.planId, 'checkpoint.planId')
  const planDigest = safeNonEmptyString(cp.planDigest, 'checkpoint.planDigest', 'RESUME_CONFLICT')
  if (!SHA256_HEX_RE.test(planDigest)) {
    failOnboarding('RESUME_CONFLICT', 'checkpoint.planDigest', '检查点计划摘要格式非法')
  }
  const completedSteps = plainList(cp.completedSteps, 'checkpoint.completedSteps', (v, loc) =>
    safeOneOf(v, ONBOARDING_APPLY_STEPS, loc),
  )
  const activeStep =
    cp.activeStep === null
      ? null
      : safeOneOf(cp.activeStep, ONBOARDING_APPLY_STEPS, 'checkpoint.activeStep')
  const writesPerformed = safeBool(cp.writesPerformed, 'checkpoint.writesPerformed')
  if (cp.existingWorkspacePreserved !== true) {
    failOnboarding('RESUME_CONFLICT', 'checkpoint.existingWorkspacePreserved', '检查点必须保留现有工作区不变')
  }
  const lastErrorCode =
    'lastErrorCode' in cp && cp.lastErrorCode !== undefined
      ? safeOneOf(cp.lastErrorCode, ONBOARDING_ERROR_CODES, 'checkpoint.lastErrorCode')
      : undefined
  const savedAt = safeTimestampMs(cp.savedAt, 'checkpoint.savedAt')

  if (expectedPlan) {
    if (expectedPlan.planId !== undefined && expectedPlan.planId !== planId) {
      failOnboarding('RESUME_CONFLICT', 'checkpoint.planId', '检查点计划 ID 与当前计划不匹配')
    }
    if (expectedPlan.planDigest !== undefined && !equalConstantTime(expectedPlan.planDigest, planDigest)) {
      failOnboarding('RESUME_CONFLICT', 'checkpoint.planDigest', '检查点摘要与当前计划不匹配')
    }
    if (expectedPlan.installPath !== undefined && expectedPlan.installPath !== installPath) {
      failOnboarding('RESUME_CONFLICT', 'checkpoint.installPath', '检查点状态目录与当前目标目录不匹配')
    }
  }

  return Object.freeze({
    schemaVersion: ONBOARDING_SCHEMA_VERSION,
    sessionId,
    journey,
    surface,
    state,
    installPath,
    planId,
    planDigest,
    completedSteps,
    activeStep,
    writesPerformed,
    existingWorkspacePreserved: true as const,
    ...(lastErrorCode !== undefined ? { lastErrorCode } : {}),
    savedAt,
  })
}

export interface ResumePlanOutcome {
  readonly checkpoint: OnboardingCheckpoint
  readonly resumeFromStep: OnboardingApplyStep | 'verifying-first-result' | 'none'
  readonly skippedCompletedSteps: readonly OnboardingApplyStep[]
  readonly remainingApplySteps: readonly OnboardingApplyStep[]
  readonly preservesExistingWorkspaces: true
  readonly repeatOnboarding: false
}

export function resolveOnboardingResume(
  rawCheckpoint: unknown,
  expectedPlan?: { readonly planId?: string; readonly planDigest?: string; readonly installPath?: string },
): ResumePlanOutcome {
  const checkpoint = validateOnboardingCheckpoint(rawCheckpoint, expectedPlan)
  if (checkpoint.state === 'completed') {
    return Object.freeze({
      checkpoint,
      resumeFromStep: 'none' as const,
      skippedCompletedSteps: checkpoint.completedSteps,
      remainingApplySteps: Object.freeze([]),
      preservesExistingWorkspaces: true as const,
      repeatOnboarding: false as const,
    })
  }
  const doneSet = new Set(checkpoint.completedSteps)
  const remaining = ONBOARDING_APPLY_STEPS.filter(step => !doneSet.has(step))
  const resumeFromStep: ResumePlanOutcome['resumeFromStep'] =
    remaining.length > 0 ? remaining[0] : 'verifying-first-result'
  return Object.freeze({
    checkpoint,
    resumeFromStep,
    skippedCompletedSteps: checkpoint.completedSteps,
    remainingApplySteps: Object.freeze(remaining),
    preservesExistingWorkspaces: true as const,
    repeatOnboarding: false as const,
  })
}

// ---------- 6. Screen-by-Screen Inventory ----------

export interface OnboardingScreenSpec {
  readonly screenId: string
  readonly state: OnboardingState
  readonly title: string
  readonly surfaces: readonly OnboardingSurface[]
  readonly detectedDisplay: string
  readonly downloadsDisplay: string
  readonly versionDisplay: string
  readonly spaceDisplay: string
  readonly installPathDisplay: string
  readonly permissionsDisplay: string
  readonly optionalDepsDisplay: string
  readonly recoveryEntry: string
  readonly backBehavior: string
  readonly cancelBehavior: string
  readonly accessibility: {
    readonly role: string
    readonly focusTarget: string
    readonly keyboardNav: string
    readonly liveAnnouncement: string
    readonly nonColorCue: string
  }
  readonly errorCodes: readonly OnboardingErrorCode[]
  readonly reentryBehavior: string
}

export const ONBOARDING_SCREENS: readonly OnboardingScreenSpec[] = Object.freeze([
  Object.freeze({
    screenId: 'S01-entry',
    state: 'entry',
    title: '引导入口与模式识别',
    surfaces: ONBOARDING_SURFACES,
    detectedDisplay: '显示下载包自身版本（UniGateway 2.1.0）、入口形态（CLI/GUI/脚本）及是否需要回退纯终端。',
    downloadsDisplay: '尚未触发任何外部下载。',
    versionDisplay: 'UniGateway 2.1.0（已附带）。',
    spaceDisplay: '尚未预扣或写入磁盘。',
    installPathDisplay: '展示默认状态根目录 ~/.union/console（Windows %USERPROFILE%\\.union\\console）及 UNI_CONSOLE_STATE_DIR 覆盖提示。',
    permissionsDisplay: '说明引导不会获取个人资料、钥匙串或更改 VS Code。',
    optionalDepsDisplay: '声明管理 UI、独立工作台、Lean 与 VS Code 均可在后续按需选择或跳过。',
    recoveryEntry: '提供“检测已有安装或恢复中断记录”入口。',
    backBehavior: '首屏无上一步。',
    cancelBehavior: '直接退出（exit 0 / 关闭引导窗口），零写入、零下载。',
    accessibility: Object.freeze({
      role: 'main',
      focusTarget: 'h1 主标题与“开始检测/引导”主按钮',
      keyboardNav: 'Tab / Enter / Esc（Esc 触发安全取消）',
      liveAnnouncement: '播报当前引导界面标题与可用快捷键提示。',
      nonColorCue: '使用文本标签“[可跳过] / [已内置]”，不依赖颜色区分。',
    }),
    errorCodes: Object.freeze(['GUI_DISPLAY_UNAVAILABLE', 'INVALID_ONBOARDING_INPUT'] as const),
    reentryBehavior: '重新打开时自动进入 S02 自动检测既有状态。',
  }),
  Object.freeze({
    screenId: 'S02-detecting',
    state: 'detecting',
    title: '本机环境与已有状态检测',
    surfaces: ONBOARDING_SURFACES,
    detectedDisplay: '展示 OS/CPU 架构、Node 24 运行时校验、网络/代理/离线包状态、已有 console.json / active-server.json、已装组件及未完成检查点。',
    downloadsDisplay: '列出本地已附带离线组件与需联网获取的清单可用性（仅探测不下载）。',
    versionDisplay: '列出检测到的各组件当前版本与目标版本范围。',
    spaceDisplay: '汇报目标分区实时可用磁盘字节数。',
    installPathDisplay: '校验当前状态根目录权限（0700/ACL）与是否已有实例锁定。',
    permissionsDisplay: '仅做只读探查，不探测系统钥匙串、不读取个人 Vault。',
    optionalDepsDisplay: '探测可选 Lean 4.36.0、浏览器可用性与独立外部服务存在性（缺失仅记为可用降级）。',
    recoveryEntry: '若发现 pending_update 或安装检查点，自动路由至 S03 恢复提示。',
    backBehavior: '检测为只读阶段，可中断并返回 S01。',
    cancelBehavior: '随时取消退出，保留本机原状。',
    accessibility: Object.freeze({
      role: 'status',
      focusTarget: '检测结果摘要列表',
      keyboardNav: 'Esc 中断检测',
      liveAnnouncement: 'aria-live="polite" 播报检测完成项与发现的已有实例数量。',
      nonColorCue: '使用文本符号 [OK] / [WARN] / [MISSING] 标明单项状态。',
    }),
    errorCodes: Object.freeze(['MISSING_TOOLCHAIN', 'NETWORK_UNAVAILABLE', 'PROXY_ERROR'] as const),
    reentryBehavior: '再次进入时重新只读探测，确保反映真实磁盘与进程状态。',
  }),
  Object.freeze({
    screenId: 'S03-recovery-prompt',
    state: 'recovery-prompt',
    title: '中断续装、修复或隔离重启',
    surfaces: ONBOARDING_SURFACES,
    detectedDisplay: '显示上次中断的 sessionId、planId、已完成步骤与失败错误码、保留的工作区数量。',
    downloadsDisplay: '仅需继续未完成或校验失败的组件，不重复下载已通过校验的槽位。',
    versionDisplay: '展示中断前版本与目标版本对照。',
    spaceDisplay: '展示恢复或回退所需临时缓冲空间。',
    installPathDisplay: '锁定原检查点路径，或提供新建隔离 UNI_CONSOLE_STATE_DIR 选项。',
    permissionsDisplay: '维持原有 0600/ACL 约束，不扩大权限范围。',
    optionalDepsDisplay: '保持原可选依赖勾选。',
    recoveryEntry: '主入口：1) 从检查点续装；2) 安全回退上一版；3) 新建隔离状态目录重新开始。',
    backBehavior: '返回 S02 重新检测。',
    cancelBehavior: '退出并原封不动保留检查点与 recovery/ 备份。',
    accessibility: Object.freeze({
      role: 'alertdialog',
      focusTarget: '“从检查点恢复”按钮',
      keyboardNav: '方向键切换恢复策略，Enter 确认，Esc 安全退出',
      liveAnnouncement: '播报中断步骤名称与“已有工作区和数据将被保留”提示。',
      nonColorCue: '明确文本标明“[推荐恢复]”与“[不会删除工作区]”。',
    }),
    errorCodes: Object.freeze(['INSTALL_INTERRUPTED', 'RESUME_CONFLICT', 'VERSION_INCOMPATIBLE'] as const),
    reentryBehavior: '用户未选定前重复进入仍回到 S03，不会静默丢弃恢复点。',
  }),
  Object.freeze({
    screenId: 'S04-purpose-selection',
    state: 'purpose-selection',
    title: '按用途介绍与路径选择',
    surfaces: ONBOARDING_SURFACES,
    detectedDisplay: '若已有实例运行，高亮“接入已有服务”或“新增组件”，避免重复新建；亦支持“连接远端服务”。',
    downloadsDisplay: '按用途提示预估所需组件（仅预览，未下载）。',
    versionDisplay: '标注目标发行版本 2.1.0。',
    spaceDisplay: '显示各用途组合的典型空间区间（约 42 MB ~ 290 MB）。',
    installPathDisplay: '显示当前选定的状态目录，标明不改写 ~/.union/active-server.json。',
    permissionsDisplay: '按用途简述数据读写与工作流执行边界。',
    optionalDepsDisplay: '说明数据引擎可选 Lean 4.36.0；工作流引擎可选外部 Activepieces。',
    recoveryEntry: '支持随时切换为“导入离线包”或“接入已有/远端”。',
    backBehavior: '返回 S01 入口页，保留已读检测快照。',
    cancelBehavior: '直接取消退出，零写入、零下载。',
    accessibility: Object.freeze({
      role: 'radiogroup',
      focusTarget: '用途单选卡片列表',
      keyboardNav: 'Up/Down 切换用途，Space 选中，Enter 下一步，B 返回，Esc 取消',
      liveAnnouncement: '切换选项时播报用途说明与对应组件清单。',
      nonColorCue: '单选框文本标明“(当前已安装)”或“(需安装)”。',
    }),
    errorCodes: Object.freeze(['EXISTING_STATE_CONFLICT', 'REMOTE_UNREACHABLE', 'INSTANCE_NOT_FOUND'] as const),
    reentryBehavior: '重进已安装环境时默认预选“新增组件”或“打开已有工作区/服务”，不再重复首次建库引导。',
  }),
  Object.freeze({
    screenId: 'S05-component-selection',
    state: 'component-selection',
    title: '核心组件与双界面自选（可跳过）',
    surfaces: ONBOARDING_SURFACES,
    detectedDisplay: '逐项标注各组件当前状态（未安装 / 已安装 vX / 已有更新）。',
    downloadsDisplay: '列明每项将从离线包或受控源获取的大小（纯 CLI 组合保证 0 MB 完整 UI 下载）。',
    versionDisplay: '逐项展示目标版本与发布者（union）。',
    spaceDisplay: '实时汇总勾选组件总空间占用与剩余可用空间对比。',
    installPathDisplay: '说明组件安装于 <stateRoot>/packages/，不写入 VS Code 扩展目录。',
    permissionsDisplay: '逐项列出该组件声明的操作权限（read / write / execute）。',
    optionalDepsDisplay: '分别介绍：数据引擎(UniDataEngine)、工作流(UniFlowEngine)、可选管理 UI、独立工作台与可选视图，每一项均可单独勾选或跳过。',
    recoveryEntry: '提示未勾选的组件保持未安装，后续可通过 ./unigateway quickstart --add 随时增装。',
    backBehavior: '返回 S04 用途页，完整保留已勾选组件。',
    cancelBehavior: '取消退出，零写入、零下载。',
    accessibility: Object.freeze({
      role: 'group',
      focusTarget: '组件复选列表',
      keyboardNav: 'Space 勾选/跳过组件，Tab 切换组合预设（仅CLI / +管理UI / +工作台 / 全选）',
      liveAnnouncement: '每次勾选/取消播报更新后的总下载体积与磁盘空间需求。',
      nonColorCue: '每项均有明确状态字样：[必选] / [已选] / [已跳过] / [已安装]。',
    }),
    errorCodes: Object.freeze(['INVALID_ONBOARDING_INPUT', 'DISK_SPACE_INSUFFICIENT'] as const),
    reentryBehavior: '重进增量安装时已安装项显示为“复用/已安装”，仅勾选新增或待升级项。',
  }),
  Object.freeze({
    screenId: 'S06-target-and-path',
    state: 'target-and-path',
    title: '安装位置、隔离目录与权限说明',
    surfaces: ONBOARDING_SURFACES,
    detectedDisplay: '显示目标目录现有内容、是否包含空格/非 ASCII 字符及权限模型（POSIX 0700/0600 或 Windows ACL）。',
    downloadsDisplay: '展示离线包来源路径或远端配置校验状态。',
    versionDisplay: '保持已选目标版本。',
    spaceDisplay: '校验“组件空间 + 16 MB 安全缓冲 <= 可用空间”。',
    installPathDisplay: '允许确认默认 ~/.union/console 或输入隔离目录；实时拦截相对路径、..、系统目录与个人库路径。',
    permissionsDisplay: '明确说明凭据文件仅当前用户可读（0600 / NTFS 当前用户 ACL），不读取系统钥匙串，安装不自动授予业务调用权限。',
    optionalDepsDisplay: '再次提醒工作台用户数据目录与网关状态目录各自独立。',
    recoveryEntry: '提示安装前可随时修改路径；若与已有服务冲突可一键切换隔离目录。',
    backBehavior: '返回 S05 组件选择页。',
    cancelBehavior: '取消退出，不创建任何目录或锁文件。',
    accessibility: Object.freeze({
      role: 'form',
      focusTarget: '安装/状态目录输入框',
      keyboardNav: '标准表单 Tab 导航与校验错误焦点跳转',
      liveAnnouncement: '路径校验结果通过 aria-live="assertive" 即时提示安全或不安全原因。',
      nonColorCue: '使用文本标签“[安全可写]”与详细错误原因，无纯颜色提示。',
    }),
    errorCodes: Object.freeze(['UNSAFE_INSTALL_PATH', 'DISK_SPACE_INSUFFICIENT', 'PERMISSION_DENIED', 'EXISTING_STATE_CONFLICT'] as const),
    reentryBehavior: '记住用户上次通过校验的自定义状态目录（通过环境变量或显式状态展示）。',
  }),
  Object.freeze({
    screenId: 'S07-plan-review',
    state: 'plan-review',
    title: '变更计划明细预览（只读）',
    surfaces: ONBOARDING_SURFACES,
    detectedDisplay: '展示当前实例 instanceId、已有工作区数及“保留现有工作区”保证。',
    downloadsDisplay: '逐项列出操作（install/upgrade/reuse/recover/skip）、来源类型、发布者与 64 位 SHA-256 摘要。',
    versionDisplay: '逐项显示 当前版本 -> 目标版本。',
    spaceDisplay: '列明下载总字节、安装总磁盘占用、安全缓冲及目标分区可用空间。',
    installPathDisplay: '展示最终写入的受管状态根目录与未选组件列表（保持未安装）。',
    permissionsDisplay: '汇总本次安装新增声明的权限集合及“不授予默认业务调用权”声明。',
    optionalDepsDisplay: '列出可选依赖状态（如 Lean 缺失时的降级影响）及后续可增装提示。',
    recoveryEntry: '显示计划有效期 expiresAt、planId、planDigest 与回退/续装命令预览。',
    backBehavior: '返回 S06 修改路径或返回 S05 调整组件，绝不写入任何文件。',
    cancelBehavior: '拒绝计划并退出，零写入、零下载。',
    accessibility: Object.freeze({
      role: 'region',
      focusTarget: '计划明细表与“下一步：确认”按钮',
      keyboardNav: '表格可键盘滚动；Enter 进入确认，B 返回，Esc 取消',
      liveAnnouncement: '播报计划变更总数、总空间需求与有效期。',
      nonColorCue: '操作列使用纯文本动词（安装/升级/复用/跳过）。',
    }),
    errorCodes: Object.freeze(['UNVERIFIED_ARTIFACT', 'DISK_SPACE_INSUFFICIENT', 'VERSION_INCOMPATIBLE', 'NETWORK_UNAVAILABLE'] as const),
    reentryBehavior: '计划过期（nowMs >= expiresAt）时提示重新刷新预览以获取新 planId。',
  }),
  Object.freeze({
    screenId: 'S08-confirming',
    state: 'confirming',
    title: '显式确认执行（防重放与防误触）',
    surfaces: ONBOARDING_SURFACES,
    detectedDisplay: '若存在已有状态或接入已有实例，强制要求单独勾选/声明“已知悉保留现有工作区”。',
    downloadsDisplay: '再次锚定 planId 与 planDigest（防止确认期间计划被替换）。',
    versionDisplay: '锁定已确认版本，不可在此页静默变更。',
    spaceDisplay: '确认最终空间扣减。',
    installPathDisplay: '必须显式核对 acceptedInstallPath 与计划一致。',
    permissionsDisplay: '必须显式核对 acceptedPermissions 覆盖计划全部权限。',
    optionalDepsDisplay: '标注已知降级项（如 Lean 缺失）。',
    recoveryEntry: '说明执行期间可随时中断，中断后可通过同一 planDigest 检查点恢复。',
    backBehavior: '返回 S07 计划预览，不消费 planId。',
    cancelBehavior: '拒绝确认并退出，不消费 planId，零写入、零下载。',
    accessibility: Object.freeze({
      role: 'dialog',
      focusTarget: '确认复选框 / 确认执行按钮',
      keyboardNav: 'Space 勾选确认，Enter 执行，Esc 取消',
      liveAnnouncement: '播报需要确认的路径、权限清单与风险提示。',
      nonColorCue: '无人值守脚本要求显式参数（--yes --plan-digest <sha256>），缺失即非零退出。',
    }),
    errorCodes: Object.freeze(['MISSING_CONFIRMATION', 'PLAN_EXPIRED', 'PLAN_CONFLICT', 'PLAN_DIGEST_MISMATCH'] as const),
    reentryBehavior: '未完成确认退出后，planId 不会被消费，重进可重新预览生成新计划。',
  }),
  Object.freeze({
    screenId: 'S09-applying',
    state: 'applying',
    title: '按检查点分步执行',
    surfaces: ONBOARDING_SURFACES,
    detectedDisplay: '实时展示 5 个原子阶段进度：verify-source -> prepare-dirs -> install-packages -> configure-services -> probe-health。',
    downloadsDisplay: '实时校验每份下载/离线文件的 SHA-256 与 Ed25519 签名（先校验后落盘）。',
    versionDisplay: '显示正在写入的槽位版本与 generation 号。',
    spaceDisplay: '写入前备份必要状态到 recovery/<planId>/。',
    installPathDisplay: '严格写入已确认的 <stateRoot>，锁文件防并发。',
    permissionsDisplay: '落盘即应用 0700/0600 或 Windows 用户独占 ACL。',
    optionalDepsDisplay: '跳过未选组件，可选依赖缺失不阻断核心安装。',
    recoveryEntry: '每步完成即落盘检查点；发生中断/报错时保留检查点并进入 S13 故障恢复页。',
    backBehavior: '执行阶段禁止直接退回上一步（防止状态撕裂）。',
    cancelBehavior: '执行中收到中断信号时安全停止当前步骤、保留 recovery 记录并写入中断检查点，绝不半途静默伪装完成。',
    accessibility: Object.freeze({
      role: 'progressbar',
      focusTarget: '进度状态区域与中止按钮',
      keyboardNav: '支持 Ctrl+C / 安全中止请求',
      liveAnnouncement: '每完成一个阶段播报一次进度百分比与当前阶段名称。',
      nonColorCue: '使用“[1/5] 已校验来源”、“[2/5] 准备目录”等文本步骤编号。',
    }),
    errorCodes: Object.freeze(['UNVERIFIED_ARTIFACT', 'INSTALL_INTERRUPTED', 'DISK_SPACE_INSUFFICIENT', 'PERMISSION_DENIED'] as const),
    reentryBehavior: '中断后下次启动立即在 S02/S03 识别检查点，从首个未完成步骤续装。',
  }),
  Object.freeze({
    screenId: 'S10-verifying-first-result',
    state: 'verifying-first-result',
    title: '首个成功结果验证',
    surfaces: ONBOARDING_SURFACES,
    detectedDisplay: '验证目标实例健康状态（GET /health）、已启引擎就绪状态与首个可核对业务结果。',
    downloadsDisplay: '无新增下载。',
    versionDisplay: '核对运行中实例与计划版本一致。',
    spaceDisplay: '示例仅使用临时/隔离合成数据，可一键回退清理。',
    installPathDisplay: '验证工作区/状态目录读写正常，不触碰私人资料库。',
    permissionsDisplay: '仅使用临时受限测试授权或只读探活，完成后可撤销。',
    optionalDepsDisplay: '如 Lean 缺失，在能力报告中清晰显示 degraded 原因及恢复建议。',
    recoveryEntry: '若首验失败，保留已装组件并提供诊断命令与回退入口。',
    backBehavior: '不可回退到未安装，可重试探活或转入诊断。',
    cancelBehavior: '可跳过示例操作直接查看服务状态（已安装组件保持就绪）。',
    accessibility: Object.freeze({
      role: 'region',
      focusTarget: '首个结果验证卡片与“执行/打开示例”按钮',
      keyboardNav: 'Enter 触发探活或打开工作台/管理台',
      liveAnnouncement: '播报健康检查结果（就绪/部分能力不可用）与首个结果状态。',
      nonColorCue: '明确写出“[验证通过]”或“[部分能力不可用：Lean 未安装]”。',
    }),
    errorCodes: Object.freeze(['INSTANCE_NOT_FOUND', 'REMOTE_UNREACHABLE', 'PERMISSION_DENIED'] as const),
    reentryBehavior: '完成后标记首开引导完成，下次打开直接进入日常服务/工作台，不重复引导。',
  }),
  Object.freeze({
    screenId: 'S11-completed',
    state: 'completed',
    title: '引导完成与日常入口交接',
    surfaces: ONBOARDING_SURFACES,
    detectedDisplay: '汇总已启动服务、实际安装组件、未安装（保持跳过）组件列表。',
    downloadsDisplay: '全部已验证并归档。',
    versionDisplay: '列出最终运行版本号与 instanceId。',
    spaceDisplay: '报告实际占用的状态目录大小。',
    installPathDisplay: '展示状态目录路径、CLI 常用命令（status/probe/logs/stop）及可选 UI/工作台入口。',
    permissionsDisplay: '提醒 console.json 私有保存，不向外泄露一次性启动链接。',
    optionalDepsDisplay: '给出后续按需增装管理 UI、工作台或 Lean 的单条命令。',
    recoveryEntry: '提供回退（plan rollback）与修复（plan repair）命令参考。',
    backBehavior: '终态，不再回退向导页；如需增装请以 add-component 模式重新进入。',
    cancelBehavior: '已完成，关闭向导不影响后台守护进程或引擎继续运行。',
    accessibility: Object.freeze({
      role: 'main',
      focusTarget: '结果摘要与后续入口按钮（打开管理台 / 打开工作台 / 完成退出）',
      keyboardNav: 'Tab 选择后续入口或 Enter 退出',
      liveAnnouncement: '播报“引导设置完成”及对应日常访问方式。',
      nonColorCue: '分栏列出“已启用”与“保持未安装”清单。',
    }),
    errorCodes: Object.freeze([]),
    reentryBehavior: '再次打开 UniGateway 直接进入管理状态概览或工作台（或 reuse 已有服务），不再触发首次引导。',
  }),
  Object.freeze({
    screenId: 'S12-cancelled',
    state: 'cancelled',
    title: '安全取消（零副作用退出）',
    surfaces: ONBOARDING_SURFACES,
    detectedDisplay: '确认本次会话未写入任何配置文件、未发起任何组件下载。',
    downloadsDisplay: '0 B。',
    versionDisplay: '本机版本保持原状。',
    spaceDisplay: '0 B 变更。',
    installPathDisplay: '未修改目标目录或已有工作区。',
    permissionsDisplay: '未创建或变更任何凭据与授权。',
    optionalDepsDisplay: '保持原状。',
    recoveryEntry: '提示随时可重新运行 ./unigateway quickstart 开始设置。',
    backBehavior: '终态，退出后需新建会话重启。',
    cancelBehavior: '已是取消终态。',
    accessibility: Object.freeze({
      role: 'status',
      focusTarget: '取消确认消息',
      keyboardNav: 'Enter 关闭',
      liveAnnouncement: '播报“已安全取消引导，未更改任何本机文件”。',
      nonColorCue: '明确文本“未做任何更改”。',
    }),
    errorCodes: Object.freeze([]),
    reentryBehavior: '下次启动重新从 S01/S02 开始。',
  }),
  Object.freeze({
    screenId: 'S13-failed',
    state: 'failed',
    title: '可恢复故障与回退指导',
    surfaces: ONBOARDING_SURFACES,
    detectedDisplay: '展示标准化错误码、原因说明、是否已发生磁盘写入及保留的检查点状态。',
    downloadsDisplay: '失败后立即停止后续下载，不保留未校验文件到正式槽位。',
    versionDisplay: '若已回退，显示还原后的版本。',
    spaceDisplay: '提示可释放/更换目录解决空间不足问题。',
    installPathDisplay: '显示检查点或日志保存位置（路径经脱敏）。',
    permissionsDisplay: '展示权限修复建议（如 chmod 0700 / ACL）。',
    optionalDepsDisplay: '区分必需依赖阻塞与可选依赖降级。',
    recoveryEntry: '提供“重试”、“从检查点恢复”、“回退上一版”及“切换 CLI 命令继续”四种明确出口。',
    backBehavior: '若未开始写入，允许返回 S05 修改选项；已开始写入则引导至 S03 恢复/回退。',
    cancelBehavior: '安全退出并保留诊断日志与恢复点，不破坏现有工作区。',
    accessibility: Object.freeze({
      role: 'alert',
      focusTarget: '错误摘要标题与首条恢复操作按钮',
      keyboardNav: 'Tab 在“重试 / 恢复 / 回退 / 复制 CLI 命令 / 退出”间切换',
      liveAnnouncement: 'aria-live="assertive" 立即播报错误标题与首条恢复建议。',
      nonColorCue: '前缀 “[错误：<ERROR_CODE>]” + 可执行 CLI 回退命令。',
    }),
    errorCodes: ONBOARDING_ERROR_CODES,
    reentryBehavior: '若保留了中断检查点，重进自动识别并提示续装或回退；未写入错误则从干净检测重新开始。',
  }),
])
