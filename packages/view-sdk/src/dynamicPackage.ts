import { record, type TaskState } from './contracts.js'

export const DYNAMIC_PACKAGE_SCHEMA_VERSION = 1 as const
export const DEFAULT_HOST_API_VERSION = '1.0.0' as const

export const DYNAMIC_VIEW_OPERATIONS = Object.freeze([
  'view.render',
  'selection.emit',
  'edit.propose',
  'proposal.emit',
  'task.observe',
  'ui.notify',
] as const)

export const BUILTIN_ONLY_DECLARATIONS = Object.freeze([
  'command.register',
  'command.override',
  'customEditor.register',
  'language.register',
  'workspace.fs',
  'service.export',
  'gateway.client',
  'storage.state',
  'fileAssociation.register',
] as const)

export const FORBIDDEN_DYNAMIC_OPERATIONS = Object.freeze([
  'local-admin',
  'admin.session',
  'backend.engine',
  'engine.host',
  'cordis.root',
  'secrets.read',
  'credentials.read',
  'process.exec',
  'shell.exec',
  'gateway.rpc',
  'node.fs',
  'vscode.api',
  'crossView.read',
  'crossView.write',
] as const)

export const DYNAMIC_OUTPUT_TYPES = Object.freeze([
  'render.v1',
  'selection.v1',
  'edit.v1',
  'proposal.v2',
  'notification.v1',
] as const)

export const VISIBLE_SELECTION_KINDS = Object.freeze([
  'catalog.v1',
  'code.v2',
  'table.v2',
  'selection.v1',
] as const)

export type DynamicOperation = (typeof DYNAMIC_VIEW_OPERATIONS)[number]
export type DynamicOutputType = (typeof DYNAMIC_OUTPUT_TYPES)[number]
export type VisibleSelectionKind = (typeof VISIBLE_SELECTION_KINDS)[number]
export type DynamicActivationTrigger = `view:${string}` | `event:${string}` | 'explicit'
export type DynamicNotificationLevel = 'info' | 'warning' | 'error'

export type DynamicPackageErrorCode =
  | 'INVALID_PACKAGE_MANIFEST'
  | 'PATH_TRAVERSAL'
  | 'UNSAFE_PATH'
  | 'UNDECLARED_OPERATION'
  | 'FORBIDDEN_CAPABILITY'
  | 'INCOMPATIBLE_HOST_API'
  | 'HOST_UPGRADE_REQUIRED'
  | 'UNKNOWN_ISSUER'
  | 'FORGED_ISSUER'
  | 'BAD_SIGNATURE'
  | 'DIGEST_MISMATCH'
  | 'UNEXPECTED_ASSET'
  | 'PERMISSION_ESCALATION'
  | 'UNAPPROVED_VIEW'
  | 'DUPLICATE_VIEW_ID'
  | 'CROSS_VIEW_VIOLATION'
  | 'VIEW_NOT_READY'
  | 'STALE_SESSION'
  | 'INVALID_MESSAGE'
  | 'INVALID_SELECTION'
  | 'MISSING_CAPABILITY_HANDLER'

export interface DynamicPackageErrorOptions {
  readonly packageId?: string
  readonly path?: string
  readonly hostUpgradeRequired?: boolean
  readonly preserveExisting?: boolean
  readonly upgradePrompt?: string
}

export class DynamicPackageError extends Error {
  readonly code: DynamicPackageErrorCode
  readonly packageId?: string
  readonly path?: string
  readonly hostUpgradeRequired: boolean
  readonly preserveExisting: boolean
  readonly upgradePrompt?: string

  constructor(code: DynamicPackageErrorCode, message: string, options: DynamicPackageErrorOptions = {}) {
    super(`${code}: ${message}`)
    this.name = 'DynamicPackageError'
    this.code = code
    this.packageId = options.packageId
    this.path = options.path
    this.hostUpgradeRequired = options.hostUpgradeRequired ?? false
    this.preserveExisting = options.preserveExisting ?? true
    this.upgradePrompt = options.upgradePrompt
  }
}

export interface DynamicAssetDescriptor {
  readonly path: string
  readonly size: number
  readonly sha256: string
}

export interface VisibleSelectionSpec {
  readonly kind: VisibleSelectionKind
  readonly fields: readonly string[]
  readonly maxItems: number
  readonly maxLabelLength: number
}

export interface DynamicSubpluginManifest {
  readonly schemaVersion: 1
  readonly id: string
  readonly issuer: string
  readonly version: string
  readonly hostApiRange: string
  readonly entry: string
  readonly sha256: string
  readonly assets?: readonly DynamicAssetDescriptor[]
  readonly requiredPermissions: readonly DynamicOperation[]
  readonly visibleSelection: VisibleSelectionSpec
  readonly outputTypes: readonly DynamicOutputType[]
  readonly activationTriggers: readonly DynamicActivationTrigger[]
  readonly requestedNativeDeclarations?: readonly string[]
}

export interface ValidateDynamicManifestOptions {
  readonly hostApiVersion?: string
  readonly skipHostCompatibilityCheck?: boolean
}

export interface HostApiCompatibilityResult {
  readonly compatible: boolean
  readonly hostApiVersion: string
  readonly requiredRange: string
  readonly upgradeRequired: boolean
  readonly prompt?: string
}

export interface SignedCatalogEnvelope {
  readonly publisher: string
  readonly payload: string
  readonly signature: string
}

export type TrustedKeyInput = CryptoKey | string | Uint8Array
export type TrustedIssuerMap = Readonly<Record<string, TrustedKeyInput>> | ReadonlyMap<string, TrustedKeyInput>

export interface VerifiedDynamicCatalogPackage {
  readonly publisher: string
  readonly manifest: DynamicSubpluginManifest
  readonly files: readonly DynamicAssetDescriptor[]
}

export interface VerifiedDynamicCatalog {
  readonly version: 1
  readonly publisher: string
  readonly packages: readonly VerifiedDynamicCatalogPackage[]
}

export interface DynamicApproval {
  readonly id: string
  readonly issuer: string
  readonly version: string
  readonly sha256: string
  readonly allow: readonly DynamicOperation[]
  readonly allowOutputTypes?: readonly DynamicOutputType[]
}

export interface DynamicSelectionPayload {
  readonly viewId: string
  readonly id: string
}

export interface DynamicEditProposalPayload {
  readonly viewId: string
  readonly id: string
  readonly text: string
}

export interface DynamicProposalPayload {
  readonly viewId: string
  readonly key: string
  readonly action: string
  readonly summary?: string
}

export interface DynamicNotificationPayload {
  readonly viewId: string
  readonly level: DynamicNotificationLevel
  readonly message: string
}

export interface FilteredSelectionInput {
  readonly kind: VisibleSelectionKind
  readonly title: string
  readonly items: readonly Readonly<Record<string, string | number | boolean>>[]
}

export interface DynamicViewSessionOptions {
  readonly manifest: unknown
  readonly source: string
  readonly approval: DynamicApproval
  readonly hostApiVersion?: string
  readonly selectionTitle: string
  readonly selectionItems: readonly Record<string, unknown>[]
  readonly assets?: ReadonlyMap<string, string | Uint8Array> | Readonly<Record<string, string | Uint8Array>>
  readonly onRender?: (event: { readonly viewId: string; readonly status: 'ready' | 'updated'; readonly title?: string }) => void
  readonly onSelection?: (event: DynamicSelectionPayload) => void
  readonly onEditProposal?: (event: DynamicEditProposalPayload) => void
  readonly onProposal?: (event: DynamicProposalPayload) => void
  readonly onNotify?: (event: DynamicNotificationPayload) => void
  readonly observeTask?: (listener: (state: TaskState) => void) => () => void
  readonly onGuestTask?: (state: TaskState) => void
  readonly onError?: (error: DynamicPackageError) => void
}

export interface RestrictedViewSession {
  readonly viewId: string
  readonly issuer: string
  readonly version: string
  readonly sessionToken: string
  readonly manifest: DynamicSubpluginManifest
  readonly visibleInput: FilteredSelectionInput
  readonly active: boolean
  readonly ready: boolean
  receiveMessage(rawMessage: unknown, meta?: { readonly sourceViewId?: string; readonly sessionToken?: string }): void
  pushTaskState(state: TaskState): boolean
  dispose(): void
}

const PACKAGE_ID_RE = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/
const ISSUER_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,99}$/
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const SHA256_RE = /^[a-f0-9]{64}$/
const PATH_SEGMENT_RE = /^[A-Za-z0-9_.@+-]+$/
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i
const TRIGGER_TARGET_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/
const SELECTION_FIELD_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/

const DYNAMIC_OP_SET = new Set<string>(DYNAMIC_VIEW_OPERATIONS)
const BUILTIN_ONLY_SET = new Set<string>(BUILTIN_ONLY_DECLARATIONS)
const FORBIDDEN_OP_SET = new Set<string>(FORBIDDEN_DYNAMIC_OPERATIONS)
const OUTPUT_TYPE_SET = new Set<string>(DYNAMIC_OUTPUT_TYPES)
const SELECTION_KIND_SET = new Set<string>(VISIBLE_SELECTION_KINDS)
const FORBIDDEN_SELECTION_FIELDS = new Set<string>([
  'adminToken',
  'managementSession',
  'backendEngine',
  'engineHost',
  'cordisContext',
  'secrets',
  'credentials',
  'token',
  'password',
  'privateKey',
  'workspaceRoot',
  'filePath',
  'rawPath',
  '__proto__',
  'constructor',
  'prototype',
])

const ALLOWED_MANIFEST_KEYS = [
  'schemaVersion',
  'id',
  'issuer',
  'version',
  'hostApiRange',
  'entry',
  'sha256',
  'assets',
  'requiredPermissions',
  'visibleSelection',
  'outputTypes',
  'activationTriggers',
  'requestedNativeDeclarations',
] as const

const MAX_CATALOG_BYTES = 4 * 1024 * 1024
const MAX_ASSET_BYTES = 2_000_000

type SemverTuple = readonly [number, number, number]
type ComparatorOp = '=' | '^' | '~' | '>=' | '<=' | '>' | '<'

interface ParsedComparator {
  readonly op: ComparatorOp
  readonly tuple: SemverTuple
  readonly isXRange?: boolean
  readonly xParts?: 1 | 2
}

function fail(
  code: DynamicPackageErrorCode,
  message: string,
  options: DynamicPackageErrorOptions = {},
): never {
  throw new DynamicPackageError(code, message, options)
}

function readPlainObject(
  raw: unknown,
  path: string,
  allowedKeys?: readonly string[],
  packageId?: string,
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('INVALID_PACKAGE_MANIFEST', `${path || '$'} must be a plain object`, { packageId, path })
  }
  const proto = Object.getPrototypeOf(raw)
  if (proto !== null && proto !== Object.prototype) {
    fail('INVALID_PACKAGE_MANIFEST', `${path || '$'} must not have a custom prototype`, { packageId, path })
  }
  const out: Record<string, unknown> = Object.create(null)
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== 'string') {
      fail('INVALID_PACKAGE_MANIFEST', `${path || '$'} must not contain symbol keys`, { packageId, path })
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
      const nextPath = path ? `${path}.${key}` : key
      fail('INVALID_PACKAGE_MANIFEST', `disallowed or undeclared field "${nextPath}"`, { packageId, path: nextPath })
    }
    out[key] = prop.value
  }
  return out
}

function readStrictList<T>(
  raw: unknown,
  path: string,
  readItem: (item: unknown, itemPath: string) => T,
  packageId?: string,
): T[] {
  if (
    !Array.isArray(raw) ||
    Object.getPrototypeOf(raw) !== Array.prototype ||
    Reflect.ownKeys(raw).length !== raw.length + 1
  ) {
    fail('INVALID_PACKAGE_MANIFEST', `${path} must be a dense standard array`, { packageId, path })
  }
  const out: T[] = []
  for (let i = 0; i < raw.length; i++) {
    const prop = Object.getOwnPropertyDescriptor(raw, i)
    const itemPath = `${path}[${i}]`
    if (!prop?.enumerable || !('value' in prop)) {
      fail('INVALID_PACKAGE_MANIFEST', `${itemPath} must be an enumerable data element`, { packageId, path: itemPath })
    }
    out.push(readItem(prop.value, itemPath))
  }
  return out
}

function parseSemverTuple(raw: string): SemverTuple | null {
  const match = SEMVER_RE.exec(raw)
  if (!match) return null
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return null
  return [major, minor, patch]
}

function compareSemver(a: SemverTuple, b: SemverTuple): number {
  if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1
  if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1
  if (a[2] !== b[2]) return a[2] < b[2] ? -1 : 1
  return 0
}

function parseSingleComparator(token: string): ParsedComparator | null {
  const xMajor = /^(\d+)\.(x|\*)$/i.exec(token)
  if (xMajor) {
    const major = Number(xMajor[1])
    if (!Number.isSafeInteger(major)) return null
    return { op: '^', tuple: [major, 0, 0], isXRange: true, xParts: 1 }
  }
  const xMinor = /^(\d+)\.(\d+)\.(x|\*)$/i.exec(token)
  if (xMinor) {
    const major = Number(xMinor[1])
    const minor = Number(xMinor[2])
    if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor)) return null
    return { op: '~', tuple: [major, minor, 0], isXRange: true, xParts: 2 }
  }
  const match = /^(\^|~|>=|<=|>|<|=)?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(token)
  if (!match) return null
  const op = (match[1] ?? '=') as ComparatorOp
  const tuple = parseSemverTuple(`${match[2]}.${match[3]}.${match[4]}`)
  if (!tuple) return null
  return { op, tuple }
}

function parseRangeComparators(range: string): ParsedComparator[] | null {
  if (typeof range !== 'string') return null
  const trimmed = range.trim()
  if (!trimmed || trimmed.length > 64) return null
  const tokens = trimmed.split(/\s+/)
  const out: ParsedComparator[] = []
  for (const token of tokens) {
    const parsed = parseSingleComparator(token)
    if (!parsed) return null
    out.push(parsed)
  }
  return out
}

function satisfiesComparator(actual: SemverTuple, comp: ParsedComparator): boolean {
  const [eMajor, eMinor, ePatch] = comp.tuple
  const [cMajor, cMinor, cPatch] = actual
  switch (comp.op) {
    case '=':
      return compareSemver(actual, comp.tuple) === 0
    case '>=':
      return compareSemver(actual, comp.tuple) >= 0
    case '<=':
      return compareSemver(actual, comp.tuple) <= 0
    case '>':
      return compareSemver(actual, comp.tuple) > 0
    case '<':
      return compareSemver(actual, comp.tuple) < 0
    case '~':
      return cMajor === eMajor && cMinor === eMinor && cPatch >= ePatch
    case '^':
      if (comp.isXRange && comp.xParts === 1) {
        return cMajor === eMajor
      }
      if (compareSemver(actual, comp.tuple) < 0) return false
      if (eMajor > 0) return cMajor === eMajor
      if (eMinor > 0) return cMajor === 0 && cMinor === eMinor
      return cMajor === 0 && cMinor === 0 && cPatch === ePatch
  }
}

export function checkHostApiCompatibility(
  hostApiRange: string,
  hostApiVersion: string = DEFAULT_HOST_API_VERSION,
): HostApiCompatibilityResult {
  const hostTuple = parseSemverTuple(hostApiVersion)
  if (!hostTuple || hostTuple[0] < 1) {
    fail('INVALID_PACKAGE_MANIFEST', 'hostApiVersion must be a valid semver >= 1.0.0', { path: 'hostApiVersion' })
  }
  const comparators = parseRangeComparators(hostApiRange)
  if (!comparators) {
    fail('INVALID_PACKAGE_MANIFEST', `invalid hostApiRange "${String(hostApiRange)}"`, { path: 'hostApiRange' })
  }

  const compatible = comparators.every(comp => satisfiesComparator(hostTuple, comp))
  if (compatible) {
    return Object.freeze({ compatible: true, hostApiVersion, requiredRange: hostApiRange, upgradeRequired: false })
  }

  // Determine whether the host is too old for the plugin's minimum required API version.
  let upgradeRequired = false
  for (const comp of comparators) {
    if (comp.op === '=' || comp.op === '^' || comp.op === '~' || comp.op === '>=') {
      if (compareSemver(hostTuple, comp.tuple) < 0) upgradeRequired = true
    } else if (comp.op === '>') {
      if (compareSemver(hostTuple, comp.tuple) <= 0) upgradeRequired = true
    }
  }

  const prompt = upgradeRequired
    ? `当前宿主 API 版本 (${hostApiVersion}) 低于动态子插件声明的兼容范围 "${hostApiRange}"，请升级宿主后重试；现有已安装版本将继续保持可用。`
    : `动态子插件声明的宿主 API 范围 "${hostApiRange}" 与当前宿主版本 (${hostApiVersion}) 不兼容，请获取适配当前宿主的插件版本；现有已安装版本将继续保持可用。`

  return Object.freeze({
    compatible: false,
    hostApiVersion,
    requiredRange: hostApiRange,
    upgradeRequired,
    prompt,
  })
}

export function validateConfinedAssetPath(raw: unknown, pathField: string, packageId?: string): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 240) {
    fail('UNSAFE_PATH', `${pathField} must be a non-empty relative path <= 240 chars`, { packageId, path: pathField })
  }
  if (raw !== raw.trim() || /[\x00-\x1f\x7f]/.test(raw)) {
    fail('PATH_TRAVERSAL', `${pathField} contains whitespace padding or control characters`, { packageId, path: pathField })
  }
  if (raw.includes('\\') || raw.includes(':') || raw.includes('%') || raw.startsWith('/')) {
    fail('PATH_TRAVERSAL', `${pathField} must be a relative POSIX path without drive, scheme, backslash, or encoded traversal`, {
      packageId,
      path: pathField,
    })
  }
  const segments = raw.split('/')
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      fail('PATH_TRAVERSAL', `${pathField} contains forbidden traversal or empty segment`, { packageId, path: pathField })
    }
    if (!PATH_SEGMENT_RE.test(segment) || segment.endsWith('.') || WINDOWS_RESERVED_RE.test(segment)) {
      fail('UNSAFE_PATH', `${pathField} contains unsafe segment "${segment}"`, { packageId, path: pathField })
    }
  }
  return raw
}

export function resolveConfinedPackagePath(packageRoot: string, relPath: string, packageId?: string): string {
  if (typeof packageRoot !== 'string' || !packageRoot.trim() || /[\x00-\x1f\x7f]/.test(packageRoot)) {
    fail('UNSAFE_PATH', 'packageRoot must be a valid non-empty path', { packageId, path: 'packageRoot' })
  }
  const safeRel = validateConfinedAssetPath(relPath, 'assetPath', packageId)
  const cleanRoot = packageRoot.replace(/\/+$/, '')
  return `${cleanRoot}/${safeRel}`
}

function buildNativeUpgradePrompt(packageId: string, declarations: readonly string[]): string {
  return `动态子插件 "${packageId}" 请求了需要宿主静态声明的原生能力 (${declarations.join(', ')})。` +
    '动态子插件不能在运行期新增原生贡献点或静态文件关联，请升级宿主版本以提供对应内置声明；现有已安装版本将继续保持可用。'
}

function validateDynamicOperation(raw: unknown, path: string, packageId: string): DynamicOperation {
  if (typeof raw !== 'string' || !raw) {
    fail('UNDECLARED_OPERATION', `${path} must be a non-empty operation string`, { packageId, path })
  }
  if (FORBIDDEN_OP_SET.has(raw)) {
    fail('FORBIDDEN_CAPABILITY', `dynamic subplugin cannot request privileged operation "${raw}"`, { packageId, path })
  }
  if (BUILTIN_ONLY_SET.has(raw)) {
    const prompt = buildNativeUpgradePrompt(packageId, [raw])
    fail('HOST_UPGRADE_REQUIRED', prompt, {
      packageId,
      path,
      hostUpgradeRequired: true,
      preserveExisting: true,
      upgradePrompt: prompt,
    })
  }
  if (!DYNAMIC_OP_SET.has(raw)) {
    fail('UNDECLARED_OPERATION', `undeclared or unsupported dynamic view operation "${raw}"`, { packageId, path })
  }
  return raw as DynamicOperation
}

function validateDynamicTrigger(raw: unknown, path: string, packageId: string): DynamicActivationTrigger {
  if (typeof raw !== 'string' || !raw) {
    fail('INVALID_PACKAGE_MANIFEST', `${path} must be a string trigger`, { packageId, path })
  }
  if (raw === 'explicit') return raw
  if (raw.startsWith('command:') || raw.startsWith('customEditor:') || raw.startsWith('language:')) {
    const prompt = buildNativeUpgradePrompt(packageId, [raw])
    fail('HOST_UPGRADE_REQUIRED', prompt, {
      packageId,
      path,
      hostUpgradeRequired: true,
      preserveExisting: true,
      upgradePrompt: prompt,
    })
  }
  if (!raw.startsWith('view:') && !raw.startsWith('event:')) {
    fail('INVALID_PACKAGE_MANIFEST', `unsupported dynamic activationTrigger "${raw}"`, { packageId, path })
  }
  const target = raw.slice(raw.indexOf(':') + 1)
  if (!TRIGGER_TARGET_RE.test(target)) {
    fail('INVALID_PACKAGE_MANIFEST', `invalid trigger target in "${raw}"`, { packageId, path })
  }
  return raw as DynamicActivationTrigger
}

function validateAssetDescriptors(raw: unknown, path: string, packageId: string): readonly DynamicAssetDescriptor[] {
  const seen = new Set<string>()
  const descriptors = readStrictList(raw, path, (item, itemPath) => {
    const obj = readPlainObject(item, itemPath, ['path', 'size', 'sha256'], packageId)
    const assetPath = validateConfinedAssetPath(obj.path, `${itemPath}.path`, packageId)
    const normalized = assetPath.toLowerCase()
    if (seen.has(normalized)) {
      fail('UNSAFE_PATH', `duplicate asset path "${assetPath}"`, { packageId, path: `${itemPath}.path` })
    }
    seen.add(normalized)
    if (typeof obj.size !== 'number' || !Number.isSafeInteger(obj.size) || obj.size < 0 || obj.size > MAX_ASSET_BYTES) {
      fail('INVALID_PACKAGE_MANIFEST', `${itemPath}.size must be an integer between 0 and ${MAX_ASSET_BYTES}`, {
        packageId,
        path: `${itemPath}.size`,
      })
    }
    if (typeof obj.sha256 !== 'string' || !SHA256_RE.test(obj.sha256)) {
      fail('INVALID_PACKAGE_MANIFEST', `${itemPath}.sha256 must be a 64-char lowercase hex digest`, {
        packageId,
        path: `${itemPath}.sha256`,
      })
    }
    return Object.freeze({ path: assetPath, size: obj.size, sha256: obj.sha256 })
  }, packageId)

  if (descriptors.length === 0) {
    fail('INVALID_PACKAGE_MANIFEST', `${path} must not be empty when specified`, { packageId, path })
  }
  for (const name of seen) {
    const parts = name.split('/')
    while (parts.pop() && parts.length > 0) {
      if (seen.has(parts.join('/'))) {
        fail('UNSAFE_PATH', `asset path conflict between file and parent directory`, { packageId, path })
      }
    }
  }
  return Object.freeze(descriptors)
}

function validateVisibleSelection(raw: unknown, path: string, packageId: string): VisibleSelectionSpec {
  const data = readPlainObject(raw, path, ['kind', 'fields', 'maxItems', 'maxLabelLength'], packageId)
  if (typeof data.kind !== 'string' || !SELECTION_KIND_SET.has(data.kind)) {
    fail('INVALID_PACKAGE_MANIFEST', `${path}.kind must be one of ${VISIBLE_SELECTION_KINDS.join(', ')}`, {
      packageId,
      path: `${path}.kind`,
    })
  }
  const seenFields = new Set<string>()
  const fields = readStrictList(data.fields, `${path}.fields`, (item, itemPath) => {
    if (typeof item !== 'string' || !SELECTION_FIELD_RE.test(item)) {
      fail('INVALID_PACKAGE_MANIFEST', `${itemPath} must be a valid field identifier`, { packageId, path: itemPath })
    }
    if (FORBIDDEN_SELECTION_FIELDS.has(item)) {
      fail('FORBIDDEN_CAPABILITY', `visibleSelection cannot disclose sensitive field "${item}"`, {
        packageId,
        path: itemPath,
      })
    }
    if (seenFields.has(item)) {
      fail('INVALID_PACKAGE_MANIFEST', `duplicate visibleSelection field "${item}"`, { packageId, path: itemPath })
    }
    seenFields.add(item)
    return item
  }, packageId)
  if (fields.length === 0) {
    fail('INVALID_PACKAGE_MANIFEST', `${path}.fields must include at least one field`, {
      packageId,
      path: `${path}.fields`,
    })
  }
  const maxItems = data.maxItems === undefined ? 200 : data.maxItems
  if (typeof maxItems !== 'number' || !Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > 500) {
    fail('INVALID_PACKAGE_MANIFEST', `${path}.maxItems must be an integer between 1 and 500`, {
      packageId,
      path: `${path}.maxItems`,
    })
  }
  const maxLabelLength = data.maxLabelLength === undefined ? 2048 : data.maxLabelLength
  if (
    typeof maxLabelLength !== 'number' ||
    !Number.isSafeInteger(maxLabelLength) ||
    maxLabelLength < 1 ||
    maxLabelLength > 4096
  ) {
    fail('INVALID_PACKAGE_MANIFEST', `${path}.maxLabelLength must be an integer between 1 and 4096`, {
      packageId,
      path: `${path}.maxLabelLength`,
    })
  }
  return Object.freeze({
    kind: data.kind as VisibleSelectionKind,
    fields: Object.freeze(fields),
    maxItems,
    maxLabelLength,
  })
}

export function validateDynamicPackageManifest(
  raw: unknown,
  options: ValidateDynamicManifestOptions = {},
): DynamicSubpluginManifest {
  const data = readPlainObject(raw, '', ALLOWED_MANIFEST_KEYS)
  if (data.schemaVersion !== DYNAMIC_PACKAGE_SCHEMA_VERSION) {
    fail('INVALID_PACKAGE_MANIFEST', 'schemaVersion must be 1', { path: 'schemaVersion' })
  }
  if (typeof data.id !== 'string' || data.id.length > 100 || !PACKAGE_ID_RE.test(data.id)) {
    fail('INVALID_PACKAGE_MANIFEST', 'id must be a lowercase dotted identifier', { path: 'id' })
  }
  const id = data.id

  if (typeof data.issuer !== 'string' || !ISSUER_RE.test(data.issuer)) {
    fail('INVALID_PACKAGE_MANIFEST', 'issuer must be a valid publisher identifier', { packageId: id, path: 'issuer' })
  }
  if (typeof data.version !== 'string' || !parseSemverTuple(data.version)) {
    fail('INVALID_PACKAGE_MANIFEST', 'version must be a 3-part semver string', { packageId: id, path: 'version' })
  }
  if (typeof data.hostApiRange !== 'string' || !parseRangeComparators(data.hostApiRange)) {
    fail('INVALID_PACKAGE_MANIFEST', 'hostApiRange must be a valid semver range', {
      packageId: id,
      path: 'hostApiRange',
    })
  }

  if ('requestedNativeDeclarations' in data) {
    const requested = readStrictList(data.requestedNativeDeclarations, 'requestedNativeDeclarations', (item, itemPath) => {
      if (typeof item !== 'string' || !item.trim() || item.length > 128) {
        fail('INVALID_PACKAGE_MANIFEST', `${itemPath} must be a non-empty string`, { packageId: id, path: itemPath })
      }
      return item.trim()
    }, id)
    if (requested.length > 0) {
      const prompt = buildNativeUpgradePrompt(id, requested)
      fail('HOST_UPGRADE_REQUIRED', prompt, {
        packageId: id,
        path: 'requestedNativeDeclarations',
        hostUpgradeRequired: true,
        preserveExisting: true,
        upgradePrompt: prompt,
      })
    }
  }

  if (!options.skipHostCompatibilityCheck) {
    const compat = checkHostApiCompatibility(data.hostApiRange, options.hostApiVersion ?? DEFAULT_HOST_API_VERSION)
    if (!compat.compatible) {
      fail('INCOMPATIBLE_HOST_API', compat.prompt!, {
        packageId: id,
        path: 'hostApiRange',
        hostUpgradeRequired: compat.upgradeRequired,
        preserveExisting: true,
        upgradePrompt: compat.prompt,
      })
    }
  }

  const entry = validateConfinedAssetPath(data.entry, 'entry', id)
  if (!/\.(?:m?js)$/.test(entry)) {
    fail('INVALID_PACKAGE_MANIFEST', 'entry must point to a .js or .mjs bundle', { packageId: id, path: 'entry' })
  }

  if (typeof data.sha256 !== 'string' || !SHA256_RE.test(data.sha256)) {
    fail('INVALID_PACKAGE_MANIFEST', 'sha256 must be a 64-char lowercase hex digest', { packageId: id, path: 'sha256' })
  }

  let assets: readonly DynamicAssetDescriptor[] | undefined
  if ('assets' in data) {
    assets = validateAssetDescriptors(data.assets, 'assets', id)
    const entryAsset = assets.find(asset => asset.path === entry)
    if (!entryAsset) {
      fail('INVALID_PACKAGE_MANIFEST', 'assets must include the declared entry script', { packageId: id, path: 'assets' })
    }
    if (entryAsset.sha256 !== data.sha256) {
      fail('DIGEST_MISMATCH', 'entry sha256 does not match assets entry descriptor', { packageId: id, path: 'sha256' })
    }
  }

  const seenPerms = new Set<string>()
  const requiredPermissions = readStrictList(data.requiredPermissions, 'requiredPermissions', (item, itemPath) => {
    const op = validateDynamicOperation(item, itemPath, id)
    if (seenPerms.has(op)) {
      fail('INVALID_PACKAGE_MANIFEST', `duplicate permission "${op}"`, { packageId: id, path: itemPath })
    }
    seenPerms.add(op)
    return op
  }, id)

  const visibleSelection = validateVisibleSelection(data.visibleSelection, 'visibleSelection', id)

  const seenOutputs = new Set<string>()
  const outputTypes = readStrictList(data.outputTypes, 'outputTypes', (item, itemPath) => {
    if (typeof item !== 'string' || !OUTPUT_TYPE_SET.has(item)) {
      fail('INVALID_PACKAGE_MANIFEST', `unsupported outputType "${String(item)}"`, { packageId: id, path: itemPath })
    }
    if (seenOutputs.has(item)) {
      fail('INVALID_PACKAGE_MANIFEST', `duplicate outputType "${item}"`, { packageId: id, path: itemPath })
    }
    seenOutputs.add(item)
    return item as DynamicOutputType
  }, id)
  if (outputTypes.length === 0) {
    fail('INVALID_PACKAGE_MANIFEST', 'outputTypes must include at least one output type', {
      packageId: id,
      path: 'outputTypes',
    })
  }

  // Enforce permission <-> output contract consistency.
  if (seenOutputs.has('render.v1') && !seenPerms.has('view.render')) {
    fail('UNDECLARED_OPERATION', 'outputType "render.v1" requires "view.render" permission', {
      packageId: id,
      path: 'outputTypes',
    })
  }
  if (seenOutputs.has('selection.v1') && !seenPerms.has('selection.emit')) {
    fail('UNDECLARED_OPERATION', 'outputType "selection.v1" requires "selection.emit" permission', {
      packageId: id,
      path: 'outputTypes',
    })
  }
  if (seenOutputs.has('edit.v1') && (!seenPerms.has('edit.propose') || !seenPerms.has('selection.emit'))) {
    fail('UNDECLARED_OPERATION', 'outputType "edit.v1" requires both "selection.emit" and "edit.propose" permissions', {
      packageId: id,
      path: 'outputTypes',
    })
  }
  if (seenOutputs.has('proposal.v2') && !seenPerms.has('proposal.emit') && !seenPerms.has('edit.propose')) {
    fail('UNDECLARED_OPERATION', 'outputType "proposal.v2" requires "proposal.emit" or "edit.propose" permission', {
      packageId: id,
      path: 'outputTypes',
    })
  }
  if (seenOutputs.has('notification.v1') && !seenPerms.has('ui.notify')) {
    fail('UNDECLARED_OPERATION', 'outputType "notification.v1" requires "ui.notify" permission', {
      packageId: id,
      path: 'outputTypes',
    })
  }

  const seenTriggers = new Set<string>()
  const activationTriggers = readStrictList(data.activationTriggers, 'activationTriggers', (item, itemPath) => {
    const trigger = validateDynamicTrigger(item, itemPath, id)
    if (seenTriggers.has(trigger)) {
      fail('INVALID_PACKAGE_MANIFEST', `duplicate activationTrigger "${trigger}"`, { packageId: id, path: itemPath })
    }
    seenTriggers.add(trigger)
    return trigger
  }, id)
  if (activationTriggers.length === 0) {
    fail('INVALID_PACKAGE_MANIFEST', 'activationTriggers must declare at least one lazy trigger', {
      packageId: id,
      path: 'activationTriggers',
    })
  }

  return Object.freeze({
    schemaVersion: 1,
    id,
    issuer: data.issuer,
    version: data.version,
    hostApiRange: data.hostApiRange,
    entry,
    sha256: data.sha256,
    ...(assets ? { assets } : {}),
    requiredPermissions: Object.freeze(requiredPermissions),
    visibleSelection,
    outputTypes: Object.freeze(outputTypes),
    activationTriggers: Object.freeze(activationTriggers),
  })
}

export async function sha256Hex(content: string | Uint8Array): Promise<string> {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await crypto.subtle.digest('SHA-256', copy)
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

function decodeStrictBase64(raw: string, code: DynamicPackageErrorCode, path: string): Uint8Array {
  if (typeof raw !== 'string' || !raw || raw.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
    fail(code, `invalid base64 encoding at ${path}`, { path })
  }
  let binary: string
  try {
    binary = atob(raw)
  } catch {
    fail(code, `invalid base64 encoding at ${path}`, { path })
  }
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

async function importTrustedEd25519Key(input: TrustedKeyInput, issuer: string): Promise<CryptoKey> {
  if (typeof CryptoKey !== 'undefined' && input instanceof CryptoKey) {
    if (input.type !== 'public' || input.algorithm.name !== 'Ed25519') {
      fail('UNKNOWN_ISSUER', `trusted key for issuer "${issuer}" is not an Ed25519 public key`, { path: 'publisher' })
    }
    return input
  }
  let spkiBytes: Uint8Array
  let format: 'spki' | 'raw' = 'spki'
  if (typeof input === 'string') {
    const trimmed = input.trim()
    if (!trimmed.startsWith('-----BEGIN PUBLIC KEY-----') || !trimmed.endsWith('-----END PUBLIC KEY-----')) {
      fail('UNKNOWN_ISSUER', `trusted PEM key for "${issuer}" must be SPKI format`, { path: 'publisher' })
    }
    const b64 = trimmed.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')
    spkiBytes = decodeStrictBase64(b64, 'UNKNOWN_ISSUER', 'publisher')
  } else if (input instanceof Uint8Array) {
    spkiBytes = input
    format = input.byteLength === 32 ? 'raw' : 'spki'
  } else {
    fail('UNKNOWN_ISSUER', `unsupported key format for issuer "${issuer}"`, { path: 'publisher' })
  }
  const keyCopy = new Uint8Array(spkiBytes.byteLength)
  keyCopy.set(spkiBytes)
  try {
    return await crypto.subtle.importKey(format, keyCopy, { name: 'Ed25519' }, false, ['verify'])
  } catch {
    fail('UNKNOWN_ISSUER', `failed to import Ed25519 public key for "${issuer}"`, { path: 'publisher' })
  }
}

function lookupTrustedKey(trust: TrustedIssuerMap, publisher: string): TrustedKeyInput | undefined {
  if (trust instanceof Map) return trust.get(publisher)
  if (!trust || typeof trust !== 'object') return undefined
  if (!Object.prototype.hasOwnProperty.call(trust, publisher)) return undefined
  return (trust as Record<string, TrustedKeyInput>)[publisher]
}

export async function verifySignedDynamicCatalog(
  rawEnvelope: unknown,
  trustedIssuers: TrustedIssuerMap,
  options: ValidateDynamicManifestOptions = {},
): Promise<VerifiedDynamicCatalog> {
  const envelope = readPlainObject(rawEnvelope, '', ['publisher', 'payload', 'signature'])
  if (typeof envelope.publisher !== 'string' || !ISSUER_RE.test(envelope.publisher)) {
    fail('UNKNOWN_ISSUER', 'catalog publisher is missing or malformed', { path: 'publisher' })
  }
  const publisher = envelope.publisher
  const keyInput = lookupTrustedKey(trustedIssuers, publisher)
  if (!keyInput) {
    fail('UNKNOWN_ISSUER', `untrusted catalog issuer "${publisher}"`, { path: 'publisher' })
  }

  if (typeof envelope.payload !== 'string' || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/.test(envelope.payload)) {
    fail('BAD_SIGNATURE', 'catalog payload must be a well-formed UTF-8 string', { path: 'payload' })
  }
  const payloadBytes = new TextEncoder().encode(envelope.payload)
  if (payloadBytes.byteLength > MAX_CATALOG_BYTES) {
    fail('INVALID_PACKAGE_MANIFEST', 'catalog payload exceeds maximum allowed size', { path: 'payload' })
  }
  const sigBytes = decodeStrictBase64(String(envelope.signature ?? ''), 'BAD_SIGNATURE', 'signature')
  const key = await importTrustedEd25519Key(keyInput, publisher)
  const sigCopy = new Uint8Array(sigBytes.byteLength)
  sigCopy.set(sigBytes)
  const payloadCopy = new Uint8Array(payloadBytes.byteLength)
  payloadCopy.set(payloadBytes)
  const verified = await crypto.subtle.verify({ name: 'Ed25519' }, key, sigCopy, payloadCopy)
  if (!verified) {
    fail('BAD_SIGNATURE', `catalog signature verification failed for issuer "${publisher}"`, { path: 'signature' })
  }

  let parsedPayload: unknown
  try {
    parsedPayload = JSON.parse(envelope.payload)
  } catch {
    fail('INVALID_PACKAGE_MANIFEST', 'catalog payload is not valid JSON', { path: 'payload' })
  }
  const catalog = readPlainObject(parsedPayload, 'catalog', ['version', 'packages'])
  if (catalog.version !== 1) {
    fail('INVALID_PACKAGE_MANIFEST', 'catalog version must be 1', { path: 'catalog.version' })
  }

  const seenIdVersions = new Set<string>()
  const packages = readStrictList(catalog.packages, 'catalog.packages', (entryRaw, entryPath) => {
    const entryObj = readPlainObject(entryRaw, entryPath, ['manifest', 'files'])
    const manifest = validateDynamicPackageManifest(entryObj.manifest, options)
    if (manifest.issuer !== publisher) {
      fail(
        'FORGED_ISSUER',
        `package "${manifest.id}" claims issuer "${manifest.issuer}" inside catalog signed by "${publisher}"`,
        { packageId: manifest.id, path: `${entryPath}.manifest.issuer` },
      )
    }
    const idVersion = `${manifest.id}@${manifest.version}`
    if (seenIdVersions.has(idVersion)) {
      fail('INVALID_PACKAGE_MANIFEST', `duplicate package release "${idVersion}" in catalog`, {
        packageId: manifest.id,
        path: `${entryPath}.manifest`,
      })
    }
    seenIdVersions.add(idVersion)

    const files = validateAssetDescriptors(entryObj.files, `${entryPath}.files`, manifest.id)
    const entryFile = files.find(file => file.path === manifest.entry)
    if (!entryFile) {
      fail('INVALID_PACKAGE_MANIFEST', `catalog entry "${manifest.entry}" missing from files list`, {
        packageId: manifest.id,
        path: `${entryPath}.files`,
      })
    }
    if (entryFile.sha256 !== manifest.sha256) {
      fail('DIGEST_MISMATCH', `catalog file digest for "${manifest.entry}" does not match manifest sha256`, {
        packageId: manifest.id,
        path: `${entryPath}.files`,
      })
    }
    return Object.freeze({ publisher, manifest, files })
  })

  return Object.freeze({
    version: 1,
    publisher,
    packages: Object.freeze(packages),
  })
}

function readAssetEntries(
  assets: ReadonlyMap<string, string | Uint8Array> | Readonly<Record<string, string | Uint8Array>>,
  packageId: string,
): Map<string, Uint8Array> {
  const map = new Map<string, Uint8Array>()
  const entries = assets instanceof Map ? Array.from(assets.entries()) : Object.entries(assets)
  for (const [rawPath, content] of entries) {
    const safe = validateConfinedAssetPath(rawPath, `assets[${rawPath}]`, packageId)
    if (map.has(safe)) {
      fail('UNSAFE_PATH', `duplicate asset key "${safe}"`, { packageId, path: `assets[${rawPath}]` })
    }
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > MAX_ASSET_BYTES) {
      fail('DIGEST_MISMATCH', `asset "${safe}" is empty or exceeds ${MAX_ASSET_BYTES} bytes`, {
        packageId,
        path: `assets[${safe}]`,
      })
    }
    map.set(safe, bytes)
  }
  return map
}

export async function verifyDynamicPackageAssets(
  manifest: DynamicSubpluginManifest,
  assets: ReadonlyMap<string, string | Uint8Array> | Readonly<Record<string, string | Uint8Array>>,
  catalogFiles?: readonly DynamicAssetDescriptor[],
): Promise<void> {
  const provided = readAssetEntries(assets, manifest.id)
  const expected = catalogFiles ?? manifest.assets ?? [
    { path: manifest.entry, size: provided.get(manifest.entry)?.byteLength ?? -1, sha256: manifest.sha256 },
  ]
  const expectedPaths = new Set<string>()
  for (const descriptor of expected) {
    expectedPaths.add(descriptor.path)
    const bytes = provided.get(descriptor.path)
    if (!bytes) {
      fail('DIGEST_MISMATCH', `missing required asset "${descriptor.path}"`, {
        packageId: manifest.id,
        path: descriptor.path,
      })
    }
    if (bytes.byteLength !== descriptor.size) {
      fail('DIGEST_MISMATCH', `size mismatch for asset "${descriptor.path}"`, {
        packageId: manifest.id,
        path: descriptor.path,
      })
    }
    const actualSha = await sha256Hex(bytes)
    if (actualSha !== descriptor.sha256) {
      fail('DIGEST_MISMATCH', `sha256 mismatch for asset "${descriptor.path}"`, {
        packageId: manifest.id,
        path: descriptor.path,
      })
    }
  }
  for (const actualPath of provided.keys()) {
    if (!expectedPaths.has(actualPath)) {
      fail('UNEXPECTED_ASSET', `undeclared asset "${actualPath}" present in package`, {
        packageId: manifest.id,
        path: actualPath,
      })
    }
  }
}

export async function authorizeDynamicPackage(
  rawManifest: unknown,
  entrySource: string,
  approval: DynamicApproval,
  options: ValidateDynamicManifestOptions = {},
): Promise<DynamicSubpluginManifest> {
  const manifest = validateDynamicPackageManifest(rawManifest, options)
  if (
    approval.id !== manifest.id ||
    approval.issuer !== manifest.issuer ||
    approval.version !== manifest.version ||
    approval.sha256 !== manifest.sha256
  ) {
    fail('UNAPPROVED_VIEW', 'manifest identity, issuer, version, or sha256 does not match host approval', {
      packageId: manifest.id,
    })
  }
  if (
    !Array.isArray(approval.allow) ||
    !manifest.requiredPermissions.every(perm => approval.allow.includes(perm))
  ) {
    fail('PERMISSION_ESCALATION', 'package requests permissions beyond host-approved grant; fresh user consent required', {
      packageId: manifest.id,
      path: 'requiredPermissions',
    })
  }
  if (
    approval.allowOutputTypes &&
    !manifest.outputTypes.every(outputType => approval.allowOutputTypes!.includes(outputType))
  ) {
    fail('PERMISSION_ESCALATION', 'package requests outputTypes beyond host-approved grant; fresh user consent required', {
      packageId: manifest.id,
      path: 'outputTypes',
    })
  }
  if (typeof entrySource !== 'string' || entrySource.length === 0 || entrySource.length > MAX_ASSET_BYTES) {
    fail('DIGEST_MISMATCH', 'entry source is empty or exceeds size limit', {
      packageId: manifest.id,
      path: manifest.entry,
    })
  }
  const actualSha = await sha256Hex(entrySource)
  if (actualSha !== manifest.sha256) {
    fail('DIGEST_MISMATCH', 'entry source sha256 digest does not match manifest', {
      packageId: manifest.id,
      path: manifest.sha256,
    })
  }
  return manifest
}

export function filterVisibleSelection(
  spec: VisibleSelectionSpec,
  title: string,
  rawItems: readonly Record<string, unknown>[],
): FilteredSelectionInput {
  if (typeof title !== 'string' || title.length > 256) {
    fail('INVALID_SELECTION', 'selectionTitle must be a string <= 256 chars')
  }
  if (!Array.isArray(rawItems) || rawItems.length > spec.maxItems) {
    fail('INVALID_SELECTION', `selectionItems count exceeds declared maxItems (${spec.maxItems})`)
  }
  const allowedFields = new Set(spec.fields)
  const seenIds = new Set<string>()
  const items = rawItems.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      fail('INVALID_SELECTION', `selectionItems[${idx}] must be an object`)
    }
    const rawId = item.id
    if (typeof rawId !== 'string' || !rawId.trim() || rawId.length > 256 || seenIds.has(rawId)) {
      fail('INVALID_SELECTION', `selectionItems[${idx}] has invalid or duplicate id`)
    }
    seenIds.add(rawId)
    const projected: Record<string, string | number | boolean> = { id: rawId }
    for (const field of allowedFields) {
      if (field === 'id') continue
      if (!Object.prototype.hasOwnProperty.call(item, field)) continue
      const val = item[field]
      if (typeof val === 'string') {
        if (val.length > spec.maxLabelLength) {
          fail('INVALID_SELECTION', `selectionItems[${idx}].${field} exceeds maxLabelLength (${spec.maxLabelLength})`)
        }
        projected[field] = val
      } else if (typeof val === 'number' || typeof val === 'boolean') {
        projected[field] = val
      }
    }
    return Object.freeze(projected)
  })
  return Object.freeze({
    kind: spec.kind,
    title,
    items: Object.freeze(items),
  })
}

export class RestrictedViewBridge {
  readonly #sessions = new Map<string, RestrictedViewSession>()

  async openSession(options: DynamicViewSessionOptions): Promise<RestrictedViewSession> {
    const manifest = await authorizeDynamicPackage(options.manifest, options.source, options.approval, {
      hostApiVersion: options.hostApiVersion,
    })
    if (options.assets) {
      await verifyDynamicPackageAssets(manifest, options.assets)
    }
    if (this.#sessions.has(manifest.id)) {
      fail('DUPLICATE_VIEW_ID', `view "${manifest.id}" already has an active restricted session`, {
        packageId: manifest.id,
      })
    }

    const granted = new Set<DynamicOperation>(manifest.requiredPermissions)
    if (granted.has('selection.emit') && !options.onSelection) {
      fail('MISSING_CAPABILITY_HANDLER', 'selection.emit granted without onSelection handler', { packageId: manifest.id })
    }
    if (granted.has('edit.propose') && !options.onEditProposal) {
      fail('MISSING_CAPABILITY_HANDLER', 'edit.propose granted without onEditProposal handler', { packageId: manifest.id })
    }
    if (granted.has('proposal.emit') && !options.onProposal) {
      fail('MISSING_CAPABILITY_HANDLER', 'proposal.emit granted without onProposal handler', { packageId: manifest.id })
    }
    if (granted.has('ui.notify') && !options.onNotify) {
      fail('MISSING_CAPABILITY_HANDLER', 'ui.notify granted without onNotify handler', { packageId: manifest.id })
    }
    if (granted.has('task.observe') && !options.observeTask) {
      fail('MISSING_CAPABILITY_HANDLER', 'task.observe granted without observeTask handler', { packageId: manifest.id })
    }

    const visibleInput = filterVisibleSelection(manifest.visibleSelection, options.selectionTitle, options.selectionItems)
    const allowedIds = new Set(visibleInput.items.map(item => String(item.id)))
    const outputSet = new Set<DynamicOutputType>(manifest.outputTypes)
    const sessionToken = crypto.randomUUID()

    let active = true
    let ready = false
    let selectedId: string | undefined
    let unwatch: (() => void) | undefined

    const reportError = (error: DynamicPackageError): never => {
      options.onError?.(error)
      throw error
    }

    const detachTask = () => {
      const release = unwatch
      unwatch = undefined
      release?.()
    }

    const dispose = () => {
      if (!active) return
      active = false
      ready = false
      selectedId = undefined
      try {
        detachTask()
      } finally {
        if (this.#sessions.get(manifest.id) === session) {
          this.#sessions.delete(manifest.id)
        }
      }
    }

    const pushTaskState = (state: TaskState): boolean => {
      if (!active || !unwatch) return false
      if (!['queued', 'running', 'completed', 'failed', 'cancelled'].includes(state)) return false
      options.onGuestTask?.(state)
      return true
    }

    const receiveMessage = (
      rawMessage: unknown,
      meta?: { readonly sourceViewId?: string; readonly sessionToken?: string },
    ) => {
      if (!active) {
        return reportError(new DynamicPackageError('STALE_SESSION', 'restricted view session has been disposed', {
          packageId: manifest.id,
        }))
      }
      if (meta?.sourceViewId !== undefined && meta.sourceViewId !== manifest.id) {
        return reportError(new DynamicPackageError(
          'CROSS_VIEW_VIOLATION',
          `message from "${meta.sourceViewId}" attempted to act on "${manifest.id}"`,
          { packageId: manifest.id },
        ))
      }
      if (meta?.sessionToken !== undefined && meta.sessionToken !== sessionToken) {
        return reportError(new DynamicPackageError(
          'CROSS_VIEW_VIOLATION',
          'sessionToken mismatch or cross-view replay attempt',
          { packageId: manifest.id },
        ))
      }
      if (!rawMessage || typeof rawMessage !== 'object' || Array.isArray(rawMessage) ||
          Object.getPrototypeOf(rawMessage) !== Object.prototype) {
        return reportError(new DynamicPackageError('INVALID_MESSAGE', 'message must be a plain object', {
          packageId: manifest.id,
        }))
      }
      const msg = rawMessage as Record<string, unknown>
      if ('targetViewId' in msg || 'targetView' in msg || 'workspacePath' in msg || 'filePath' in msg ||
          ('viewId' in msg && msg.viewId !== manifest.id)) {
        return reportError(new DynamicPackageError(
          'CROSS_VIEW_VIOLATION',
          'cross-view target or host filesystem path fields are forbidden',
          { packageId: manifest.id },
        ))
      }
      if (typeof msg.op !== 'string' || !msg.op) {
        return reportError(new DynamicPackageError('INVALID_MESSAGE', 'message.op must be a non-empty string', {
          packageId: manifest.id,
        }))
      }
      const op = msg.op
      if (op.startsWith('crossView.') || op.startsWith('workspace.') || op.startsWith('gateway.') ||
          op.startsWith('command.') || op.startsWith('vscode.') || op.startsWith('node.') ||
          FORBIDDEN_OP_SET.has(op) || BUILTIN_ONLY_SET.has(op)) {
        const code = op.startsWith('crossView.') ? 'CROSS_VIEW_VIOLATION' : 'UNDECLARED_OPERATION'
        return reportError(new DynamicPackageError(code, `operation "${op}" is forbidden in restricted dynamic views`, {
          packageId: manifest.id,
        }))
      }
      if (!DYNAMIC_OP_SET.has(op)) {
        return reportError(new DynamicPackageError('UNDECLARED_OPERATION', `unknown operation "${op}"`, {
          packageId: manifest.id,
        }))
      }
      if (!granted.has(op as DynamicOperation)) {
        return reportError(new DynamicPackageError('UNDECLARED_OPERATION', `operation "${op}" is not granted to "${manifest.id}"`, {
          packageId: manifest.id,
        }))
      }

      switch (op as DynamicOperation) {
        case 'view.render': {
          const hasTitle = Object.prototype.hasOwnProperty.call(msg, 'title')
          const keys = hasTitle ? ['op', 'status', 'title'] : ['op', 'status']
          if (!record(msg, keys) || (msg.status !== 'ready' && msg.status !== 'updated')) {
            return reportError(new DynamicPackageError('INVALID_MESSAGE', 'invalid view.render payload', {
              packageId: manifest.id,
            }))
          }
          if (hasTitle && (typeof msg.title !== 'string' || msg.title.length > 128 || /[\x00-\x1f\x7f]/.test(msg.title))) {
            return reportError(new DynamicPackageError('INVALID_MESSAGE', 'invalid view.render title', {
              packageId: manifest.id,
            }))
          }
          if (msg.status === 'ready') ready = true
          options.onRender?.({
            viewId: manifest.id,
            status: msg.status as 'ready' | 'updated',
            ...(hasTitle ? { title: msg.title as string } : {}),
          })
          return
        }
        case 'selection.emit': {
          if (!ready) {
            return reportError(new DynamicPackageError('VIEW_NOT_READY', 'view must render ready before emitting selection', {
              packageId: manifest.id,
            }))
          }
          if (!outputSet.has('selection.v1') && !outputSet.has('edit.v1') && !outputSet.has('proposal.v2')) {
            return reportError(new DynamicPackageError('UNDECLARED_OPERATION', 'selection.emit requires selection/edit/proposal outputType', {
              packageId: manifest.id,
            }))
          }
          if (!record(msg, ['op', 'id']) || typeof msg.id !== 'string' || !allowedIds.has(msg.id)) {
            return reportError(new DynamicPackageError('INVALID_SELECTION', 'selection id is not in visibleSelection', {
              packageId: manifest.id,
            }))
          }
          selectedId = msg.id
          options.onSelection!({ viewId: manifest.id, id: msg.id })
          return
        }
        case 'edit.propose': {
          if (!ready) {
            return reportError(new DynamicPackageError('VIEW_NOT_READY', 'view must render ready before proposing edit', {
              packageId: manifest.id,
            }))
          }
          if (!outputSet.has('edit.v1') && !outputSet.has('proposal.v2')) {
            return reportError(new DynamicPackageError('UNDECLARED_OPERATION', 'edit.propose requires edit.v1 or proposal.v2 outputType', {
              packageId: manifest.id,
            }))
          }
          if (!record(msg, ['op', 'id', 'text']) || typeof msg.id !== 'string' || typeof msg.text !== 'string' ||
              msg.text.length > 2048 || !selectedId || msg.id !== selectedId) {
            return reportError(new DynamicPackageError('INVALID_MESSAGE', 'edit.propose must target active selection with text <= 2048 chars', {
              packageId: manifest.id,
            }))
          }
          options.onEditProposal!({ viewId: manifest.id, id: msg.id, text: msg.text })
          return
        }
        case 'proposal.emit': {
          if (!ready) {
            return reportError(new DynamicPackageError('VIEW_NOT_READY', 'view must render ready before emitting proposal', {
              packageId: manifest.id,
            }))
          }
          if (!outputSet.has('proposal.v2')) {
            return reportError(new DynamicPackageError('UNDECLARED_OPERATION', 'proposal.emit requires proposal.v2 outputType', {
              packageId: manifest.id,
            }))
          }
          const hasSummary = Object.prototype.hasOwnProperty.call(msg, 'summary')
          const keys = hasSummary ? ['op', 'key', 'action', 'summary'] : ['op', 'key', 'action']
          if (!record(msg, keys) || typeof msg.key !== 'string' || !allowedIds.has(msg.key) ||
              typeof msg.action !== 'string' || !msg.action.trim() || msg.action.length > 64) {
            return reportError(new DynamicPackageError('INVALID_MESSAGE', 'invalid proposal.emit payload', {
              packageId: manifest.id,
            }))
          }
          if (hasSummary && (typeof msg.summary !== 'string' || msg.summary.length > 512)) {
            return reportError(new DynamicPackageError('INVALID_MESSAGE', 'proposal summary exceeds 512 chars', {
              packageId: manifest.id,
            }))
          }
          options.onProposal!({
            viewId: manifest.id,
            key: msg.key,
            action: msg.action,
            ...(hasSummary ? { summary: msg.summary as string } : {}),
          })
          return
        }
        case 'task.observe': {
          if (!ready) {
            return reportError(new DynamicPackageError('VIEW_NOT_READY', 'view must render ready before task.observe', {
              packageId: manifest.id,
            }))
          }
          if (!record(msg, ['op', 'action']) || (msg.action !== 'subscribe' && msg.action !== 'unsubscribe')) {
            return reportError(new DynamicPackageError('INVALID_MESSAGE', 'task.observe action must be subscribe or unsubscribe', {
              packageId: manifest.id,
            }))
          }
          if (msg.action === 'subscribe') {
            if (!unwatch) {
              unwatch = options.observeTask!(state => {
                pushTaskState(state)
              })
              if (!active) detachTask()
            }
          } else {
            detachTask()
          }
          return
        }
        case 'ui.notify': {
          if (!ready) {
            return reportError(new DynamicPackageError('VIEW_NOT_READY', 'view must render ready before ui.notify', {
              packageId: manifest.id,
            }))
          }
          if (!outputSet.has('notification.v1')) {
            return reportError(new DynamicPackageError('UNDECLARED_OPERATION', 'ui.notify requires notification.v1 outputType', {
              packageId: manifest.id,
            }))
          }
          if (!record(msg, ['op', 'level', 'message']) ||
              (msg.level !== 'info' && msg.level !== 'warning' && msg.level !== 'error') ||
              typeof msg.message !== 'string' || !msg.message.trim() || msg.message.length > 280 ||
              /[\x00-\x1f\x7f]/.test(msg.message)) {
            return reportError(new DynamicPackageError('INVALID_MESSAGE', 'invalid ui.notify payload', {
              packageId: manifest.id,
            }))
          }
          options.onNotify!({
            viewId: manifest.id,
            level: msg.level,
            message: msg.message,
          })
          return
        }
      }
    }

    const session: RestrictedViewSession = Object.freeze({
      get viewId() { return manifest.id },
      get issuer() { return manifest.issuer },
      get version() { return manifest.version },
      get sessionToken() { return sessionToken },
      get manifest() { return manifest },
      get visibleInput() { return visibleInput },
      get active() { return active },
      get ready() { return ready },
      receiveMessage,
      pushTaskState,
      dispose,
    })

    this.#sessions.set(manifest.id, session)
    return session
  }

  getSession(viewId: string): RestrictedViewSession | undefined {
    return this.#sessions.get(viewId)
  }

  disposeView(viewId: string): void {
    this.#sessions.get(viewId)?.dispose()
  }

  disposeAll(): void {
    for (const session of [...this.#sessions.values()]) {
      session.dispose()
    }
  }
}
