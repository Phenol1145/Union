import type {
  SubpluginBoundary,
  SubpluginCapability,
  SubpluginErrorCode,
  SubpluginErrorPhase,
} from './types'

export const WORKBENCH_SDK_API_VERSION = 1 as const
export const WORKBENCH_SDK_API_SEMVER = '1.0.0' as const

export const WORKBENCH_DYNAMIC_CAPABILITIES: readonly SubpluginCapability[] = Object.freeze([
  'view.render',
  'selection.emit',
  'edit.propose',
  'proposal.emit',
  'task.observe',
  'ui.notify',
])

export const WORKBENCH_BUILTIN_ONLY_CAPABILITIES: readonly SubpluginCapability[] = Object.freeze([
  'command.register',
  'command.override',
  'customEditor.register',
  'language.register',
  'workspace.fs',
  'service.export',
  'gateway.client',
  'storage.state',
])

export const WORKBENCH_BUILTIN_CAPABILITIES: readonly SubpluginCapability[] = Object.freeze([
  ...WORKBENCH_DYNAMIC_CAPABILITIES,
  ...WORKBENCH_BUILTIN_ONLY_CAPABILITIES,
])

export const WORKBENCH_FORBIDDEN_CAPABILITIES = Object.freeze([
  'local-admin',
  'admin.session',
  'backend.engine',
  'engine.host',
  'cordis.root',
  'secrets.read',
  'credentials.read',
  'process.exec',
  'shell.exec',
  'vscode.api',
  'node.fs',
] as const)

const FORBIDDEN_HOST_TOKENS = new Set<string>([
  'admintoken',
  'adminsession',
  'managementsession',
  'managementtoken',
  'localadmin',
  'backendengine',
  'enginehost',
  'unidataengine',
  'uniflowengine',
  'cordiscontext',
  'cordis',
  'rootcontext',
  'secrets',
  'secret',
  'secretstorage',
  'credentials',
  'credential',
  'privatekey',
  'apikey',
  'accesstoken',
  'authtoken',
  'password',
  'gatewayadmin',
  'supervisor',
  'vscode',
  'acquirevscodeapi',
  'vscodeapi',
  'extensioncontext',
  'vscodeextension',
  'rawpath',
  'workspacerootfs',
])

const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{4,}\b/gi,
  /\b(?:access[_-]?token|auth[_-]?token|admin[_-]?token|management[_-]?token|api[_-]?key|secret|password|passwd|credential|authorization|session[_-]?id|private[_-]?key)\s*[:=]\s*['"]?[^\s'",;}{)\]]+/gi,
  /\b(?:sk|pk|ghp|gho|ghu|ghs|ghr|pat|xox[baprs])-[A-Za-z0-9_-]{6,}\b/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
]

const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i
const PATH_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/

export function sanitizeAdapterMessage(raw: string): string {
  let clean = String(raw ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim()
  for (const pattern of SECRET_PATTERNS) {
    clean = clean.replace(pattern, '[REDACTED]')
  }
  if (clean.length > 200) {
    clean = `${clean.slice(0, 197)}...`
  }
  return clean || '工作台适配器运行时错误'
}

export class WorkbenchAdapterError extends Error {
  readonly code: SubpluginErrorCode
  readonly subpluginId?: string
  readonly phase: SubpluginErrorPhase
  readonly path: string
  readonly cause?: unknown

  constructor(
    code: SubpluginErrorCode,
    options: {
      readonly subpluginId?: string
      readonly phase: SubpluginErrorPhase
      readonly path: string
      readonly message: string
      readonly cause?: unknown
    },
  ) {
    const safe = sanitizeAdapterMessage(options.message)
    const loc = options.subpluginId ? `${options.subpluginId}@${options.path}` : options.path
    super(`${safe} (${loc})`)
    this.name = 'WorkbenchAdapterError'
    this.code = code
    this.subpluginId = options.subpluginId
    this.phase = options.phase
    this.path = options.path
    if (options.cause !== undefined) {
      this.cause = options.cause
    }
  }
}

export function normalizeSecurityToken(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '')
}

export function isForbiddenHostName(name: string): boolean {
  const token = normalizeSecurityToken(name)
  if (!token) return true
  if (FORBIDDEN_HOST_TOKENS.has(token)) return true
  for (const forbidden of FORBIDDEN_HOST_TOKENS) {
    if (token.includes(forbidden)) return true
  }
  return false
}

function looksLikeCordisContext(value: object): boolean {
  const rec = value as Record<string, unknown>
  const fiberDesc = Object.getOwnPropertyDescriptor(rec, 'fiber')
  const provideDesc = Object.getOwnPropertyDescriptor(rec, 'provide')
  const injectDesc = Object.getOwnPropertyDescriptor(rec, 'inject')
  const effectDesc = Object.getOwnPropertyDescriptor(rec, 'effect')
  if (
    fiberDesc &&
    typeof provideDesc?.value === 'function' &&
    typeof injectDesc?.value === 'function' &&
    typeof effectDesc?.value === 'function'
  ) {
    return true
  }
  for (const sym of Object.getOwnPropertySymbols(value)) {
    if (String(sym).toLowerCase().includes('cordis')) {
      return true
    }
  }
  return false
}

function looksLikeBackendEngine(value: object): boolean {
  const rec = value as Record<string, unknown>
  const id = Object.getOwnPropertyDescriptor(rec, 'id')?.value
  if (id === 'unidataengine' || id === 'uniflowengine') {
    const start = Object.getOwnPropertyDescriptor(rec, 'start')?.value
    const mount = Object.getOwnPropertyDescriptor(rec, 'mount')?.value
    const stop = Object.getOwnPropertyDescriptor(rec, 'stop')?.value
    if (typeof start === 'function' || typeof mount === 'function' || typeof stop === 'function') {
      return true
    }
  }
  return false
}

function looksLikeVsCodeApi(value: object): boolean {
  const rec = value as Record<string, unknown>
  const postMsg = Object.getOwnPropertyDescriptor(rec, 'postMessage')?.value
  const getState = Object.getOwnPropertyDescriptor(rec, 'getState')?.value
  const setState = Object.getOwnPropertyDescriptor(rec, 'setState')?.value
  if (typeof postMsg === 'function' && typeof getState === 'function' && typeof setState === 'function') {
    return true
  }
  const hasWindow = Object.getOwnPropertyDescriptor(rec, 'window')?.value
  const hasWorkspace = Object.getOwnPropertyDescriptor(rec, 'workspace')?.value
  const hasCommands = Object.getOwnPropertyDescriptor(rec, 'commands')?.value
  const hasExtensions = Object.getOwnPropertyDescriptor(rec, 'extensions')?.value
  if (hasWindow && hasWorkspace && (hasCommands || hasExtensions)) {
    return true
  }
  return false
}

export function assertNoForbiddenHostInjection(
  value: unknown,
  path = 'hostServices',
  visited: WeakSet<object> = new WeakSet(),
  depth = 0,
): void {
  if (value === null || value === undefined || typeof value !== 'object') return
  if (looksLikeCordisContext(value)) {
    throw new WorkbenchAdapterError('FORBIDDEN', {
      phase: 'host',
      path,
      message: '禁止向独立工作台宿主注入 Cordis 上下文',
    })
  }
  if (looksLikeBackendEngine(value)) {
    throw new WorkbenchAdapterError('FORBIDDEN', {
      phase: 'host',
      path,
      message: '禁止向独立工作台宿主注入后端引擎实例',
    })
  }
  if (looksLikeVsCodeApi(value)) {
    throw new WorkbenchAdapterError('FORBIDDEN', {
      phase: 'host',
      path,
      message: '禁止在独立工作台注入 VS Code API 或扩展宿主对象',
    })
  }
  if (visited.has(value) || depth >= 6) return
  visited.add(value)

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === 'string' && isForbiddenHostName(key)) {
      throw new WorkbenchAdapterError('FORBIDDEN', {
        phase: 'host',
        path: `${path}.${key}`,
        message: '禁止在独立工作台暴露 VS Code、管理凭据或后端特权对象',
      })
    }
    const desc = Object.getOwnPropertyDescriptor(value, key)
    if (desc && 'value' in desc) {
      assertNoForbiddenHostInjection(desc.value, `${path}.${String(key)}`, visited, depth + 1)
    }
  }
}

export function readPlainRecord(
  raw: unknown,
  path: string,
  allowedKeys?: readonly string[],
  subpluginId?: string,
  phase: SubpluginErrorPhase = 'manifest',
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new WorkbenchAdapterError('INVALID_MANIFEST', {
      subpluginId,
      phase,
      path: path || '$',
      message: '必须为普通对象',
    })
  }
  const proto = Object.getPrototypeOf(raw)
  if (proto !== null && proto !== Object.prototype) {
    throw new WorkbenchAdapterError('INVALID_MANIFEST', {
      subpluginId,
      phase,
      path: path || '$',
      message: '禁止非标准原型对象',
    })
  }
  const data: Record<string, unknown> = Object.create(null)
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== 'string') {
      throw new WorkbenchAdapterError('INVALID_MANIFEST', {
        subpluginId,
        phase,
        path: path || '$',
        message: '禁止 Symbol 属性键',
      })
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
      throw new WorkbenchAdapterError('INVALID_MANIFEST', {
        subpluginId,
        phase,
        path: path ? `${path}.${key}` : key,
        message: '禁止或未声明的字段',
      })
    }
    data[key] = prop.value
  }
  return data
}

export function readStrictArray<T>(
  raw: unknown,
  path: string,
  readItem: (item: unknown, itemPath: string) => T,
  subpluginId?: string,
  phase: SubpluginErrorPhase = 'manifest',
): T[] {
  if (
    !Array.isArray(raw) ||
    Object.getPrototypeOf(raw) !== Array.prototype ||
    Reflect.ownKeys(raw).length !== raw.length + 1
  ) {
    throw new WorkbenchAdapterError('INVALID_MANIFEST', {
      subpluginId,
      phase,
      path,
      message: '必须为标准数组且不含稀疏或扩展属性',
    })
  }
  const out: T[] = []
  for (let i = 0; i < raw.length; i++) {
    const prop = Object.getOwnPropertyDescriptor(raw, i)
    const itemPath = `${path}[${i}]`
    if (!prop?.enumerable || !('value' in prop)) {
      throw new WorkbenchAdapterError('INVALID_MANIFEST', {
        subpluginId,
        phase,
        path: itemPath,
        message: '禁止稀疏数组或访问器元素',
      })
    }
    out.push(readItem(prop.value, itemPath))
  }
  return out
}

export function validateWorkbenchResourceRoot(raw: unknown, path: string, subpluginId?: string): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 256) {
    throw new WorkbenchAdapterError('INVALID_MANIFEST', {
      subpluginId,
      phase: 'manifest',
      path,
      message: '资源根路径必须为非空相对路径字符串',
    })
  }
  if (raw !== raw.trim() || /[\x00-\x1f\x7f]/.test(raw) || raw.includes('\\')) {
    throw new WorkbenchAdapterError('INVALID_MANIFEST', {
      subpluginId,
      phase: 'manifest',
      path,
      message: '资源根路径包含非法控制字符或反斜杠',
    })
  }
  if (raw.startsWith('/') || /^[a-zA-Z]:/.test(raw) || raw.includes(':')) {
    throw new WorkbenchAdapterError('BOUNDARY_VIOLATION', {
      subpluginId,
      phase: 'manifest',
      path,
      message: '资源根路径禁止使用绝对路径或协议前缀',
    })
  }
  if (raw.endsWith('/')) {
    throw new WorkbenchAdapterError('INVALID_MANIFEST', {
      subpluginId,
      phase: 'manifest',
      path,
      message: '资源根路径禁止尾部斜杠',
    })
  }
  const segments = raw.split('/')
  for (const segment of segments) {
    if (!segment) {
      throw new WorkbenchAdapterError('INVALID_MANIFEST', {
        subpluginId,
        phase: 'manifest',
        path,
        message: '资源根路径包含空路径段',
      })
    }
    if (segment === '..' || segment === '.') {
      throw new WorkbenchAdapterError('BOUNDARY_VIOLATION', {
        subpluginId,
        phase: 'manifest',
        path,
        message: '资源根路径禁止路径穿越或当前目录段',
      })
    }
    if (!PATH_SEGMENT_RE.test(segment) || WINDOWS_RESERVED_RE.test(segment)) {
      throw new WorkbenchAdapterError('INVALID_MANIFEST', {
        subpluginId,
        phase: 'manifest',
        path,
        message: '资源根路径段包含非法字符',
      })
    }
  }
  return segments.join('/')
}

export function resolveConfinedWorkbenchResource(
  resourceRoot: string,
  relPath: string,
  subpluginId: string,
  pathField = 'resourcePath',
): string {
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.length > 512) {
    throw new WorkbenchAdapterError('BOUNDARY_VIOLATION', {
      subpluginId,
      phase: 'runtime',
      path: pathField,
      message: '资源相对路径无效',
    })
  }
  if (relPath !== relPath.trim() || /[\x00-\x1f\x7f]/.test(relPath) || relPath.includes('\\')) {
    throw new WorkbenchAdapterError('BOUNDARY_VIOLATION', {
      subpluginId,
      phase: 'runtime',
      path: pathField,
      message: '资源路径禁止首尾空白、控制字符或反斜杠',
    })
  }
  if (relPath.startsWith('/') || /^[a-zA-Z]:/.test(relPath) || relPath.includes(':')) {
    throw new WorkbenchAdapterError('BOUNDARY_VIOLATION', {
      subpluginId,
      phase: 'runtime',
      path: pathField,
      message: '资源路径禁止绝对路径或协议前缀',
    })
  }
  const segments = relPath.split('/')
  for (const segment of segments) {
    if (!segment || segment === '..' || segment === '.' || WINDOWS_RESERVED_RE.test(segment)) {
      throw new WorkbenchAdapterError('BOUNDARY_VIOLATION', {
        subpluginId,
        phase: 'runtime',
        path: pathField,
        message: '资源路径禁止越界、空段或保留文件名',
      })
    }
  }
  const cleanRoot = resourceRoot.replace(/\/+$/, '')
  return `${cleanRoot}/${segments.join('/')}`
}

export function assertSafeVirtualPath(rawPath: string, pathField = 'virtualPath'): string {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath !== rawPath.trim()) {
    throw new WorkbenchAdapterError('BOUNDARY_VIOLATION', {
      phase: 'runtime',
      path: pathField,
      message: '虚拟工作区路径无效',
    })
  }
  if (/[\x00-\x1f\x7f]/.test(rawPath) || rawPath.includes('\\')) {
    throw new WorkbenchAdapterError('BOUNDARY_VIOLATION', {
      phase: 'runtime',
      path: pathField,
      message: '禁止反斜杠或控制字符路径',
    })
  }
  if (rawPath.startsWith('/') || /^[a-zA-Z]:/.test(rawPath) || rawPath.includes('://') || rawPath.includes(':')) {
    throw new WorkbenchAdapterError('BOUNDARY_VIOLATION', {
      phase: 'runtime',
      path: pathField,
      message: '独立工作台视图禁止访问任意本机绝对路径或 file:// URI',
    })
  }
  const parts = rawPath.split('/')
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || WINDOWS_RESERVED_RE.test(part)) {
      throw new WorkbenchAdapterError('BOUNDARY_VIOLATION', {
        phase: 'runtime',
        path: pathField,
        message: '虚拟路径禁止越界段 (.. / . / 空段)',
      })
    }
  }
  return parts.join('/')
}

export function validateWorkbenchHostServices(
  raw: unknown,
): ReadonlyMap<string, { readonly service: unknown; readonly requiredCapability: SubpluginCapability; readonly allowedBoundaries: ReadonlySet<SubpluginBoundary> }> {
  const result = new Map<
    string,
    { readonly service: unknown; readonly requiredCapability: SubpluginCapability; readonly allowedBoundaries: ReadonlySet<SubpluginBoundary> }
  >()
  if (raw === undefined) return result

  const map = readPlainRecord(raw, 'hostServices', undefined, undefined, 'host')
  const dynamicSet = new Set<string>(WORKBENCH_DYNAMIC_CAPABILITIES)
  const builtinSet = new Set<string>(WORKBENCH_BUILTIN_CAPABILITIES)
  const forbiddenSet = new Set<string>(WORKBENCH_FORBIDDEN_CAPABILITIES)

  for (const [name, entry] of Object.entries(map)) {
    const entryPath = `hostServices.${name}`
    if (isForbiddenHostName(name)) {
      throw new WorkbenchAdapterError('FORBIDDEN', {
        phase: 'host',
        path: entryPath,
        message: '禁止向独立工作台注册 VS Code、管理令牌或后端引擎服务',
      })
    }
    assertNoForbiddenHostInjection(entry, entryPath)

    const reg = readPlainRecord(
      entry,
      entryPath,
      ['service', 'requiredCapability', 'allowedBoundaries'],
      undefined,
      'host',
    )
    if (reg.service === undefined) {
      throw new WorkbenchAdapterError('INVALID_MANIFEST', {
        phase: 'host',
        path: `${entryPath}.service`,
        message: '宿主服务实现不能为空',
      })
    }
    assertNoForbiddenHostInjection(reg.service, `${entryPath}.service`)

    const reqCap = reg.requiredCapability
    if (typeof reqCap !== 'string' || forbiddenSet.has(reqCap)) {
      throw new WorkbenchAdapterError('FORBIDDEN', {
        phase: 'host',
        path: `${entryPath}.requiredCapability`,
        message: '宿主服务能力声明非法或属于禁止项',
      })
    }
    if (!builtinSet.has(reqCap)) {
      throw new WorkbenchAdapterError('INVALID_MANIFEST', {
        phase: 'host',
        path: `${entryPath}.requiredCapability`,
        message: '未知的宿主服务所需能力',
      })
    }

    let allowedBoundaries: Set<SubpluginBoundary>
    if ('allowedBoundaries' in reg) {
      const list = readStrictArray(
        reg.allowedBoundaries,
        `${entryPath}.allowedBoundaries`,
        (b, p) => {
          if (b !== 'builtin' && b !== 'dynamic') {
            throw new WorkbenchAdapterError('INVALID_MANIFEST', {
              phase: 'host',
              path: p,
              message: '允许边界必须为 builtin 或 dynamic',
            })
          }
          return b
        },
        undefined,
        'host',
      )
      allowedBoundaries = new Set(list)
    } else {
      allowedBoundaries = dynamicSet.has(reqCap)
        ? new Set<SubpluginBoundary>(['builtin', 'dynamic'])
        : new Set<SubpluginBoundary>(['builtin'])
    }

    result.set(name, {
      service: reg.service,
      requiredCapability: reqCap as SubpluginCapability,
      allowedBoundaries,
    })
  }
  return result
}
