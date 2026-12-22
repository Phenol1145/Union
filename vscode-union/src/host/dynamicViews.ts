import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  SubpluginError,
  type SubpluginCapability,
  type SubpluginManifestInput,
  type SubpluginModule,
} from '@uni/subplugin-sdk'
import {
  authorizeDynamicPackage,
  checkHostApiCompatibility,
  DEFAULT_HOST_API_VERSION,
  DynamicPackageError,
  resolveConfinedPackagePath,
  RestrictedViewBridge,
  sha256Hex,
  validateDynamicPackageManifest,
  verifyDynamicPackageAssets,
  verifySignedDynamicCatalog,
  type DynamicApproval,
  type DynamicAssetDescriptor,
  type DynamicEditProposalPayload,
  type DynamicNotificationPayload,
  type DynamicOperation,
  type DynamicOutputType,
  type DynamicProposalPayload,
  type DynamicSelectionPayload,
  type DynamicSubpluginManifest,
  type DynamicViewSessionOptions,
  type RestrictedViewSession,
  type SignedCatalogEnvelope,
  type TrustedIssuerMap,
} from '../../../packages/view-sdk/dist/index.js'
import type { ManagerModuleEntry, ManagerToggleOptions, ManagerToggleResult } from '../manager/managerService.js'
import type { SingleHostKernel } from './kernel.js'
const MAX_CATALOG_BYTES = 4 * 1024 * 1024
const MAX_OFFLINE_BUNDLE_BYTES = 256 * 1024 * 1024 + MAX_CATALOG_BYTES
const APPROVALS_FILE = 'dynamic-approvals.json'
const DYNAMIC_RESOURCE_ROOT = 'modules/unimap'
const ACTIVE_MANAGER_BY_KERNEL = new WeakMap<SingleHostKernel, DynamicViewHostManager>()

export interface GatewayPackageFileDescriptor {
  readonly path: string
  readonly size: number
  readonly sha256: string
  readonly executable?: boolean
}

export interface GatewayPackageEntry {
  readonly manifest: {
    readonly schemaVersion: 1
    readonly id: string
    readonly version: string
    readonly kind: 'runtime' | 'plugin' | 'kernel' | 'frontend' | 'resource'
    readonly host: 'unidataengine' | 'uniflowengine' | 'unigateway'
    readonly platforms: readonly string[]
    readonly dependencies: Readonly<Record<string, string>>
    readonly conflicts: readonly string[]
    readonly operations: readonly unknown[]
  }
  readonly publisher: string
  readonly pinned?: boolean
  readonly directory: string
  readonly files?: readonly GatewayPackageFileDescriptor[]
  readonly previous?: {
    readonly manifest: GatewayPackageEntry['manifest']
    readonly publisher?: string
    readonly directory: string
    readonly files?: readonly GatewayPackageFileDescriptor[]
  }
}

export interface GatewayCatalogHandle {
  readonly packages: readonly {
    readonly publisher: string
    readonly manifest: GatewayPackageEntry['manifest']
    readonly files: readonly GatewayPackageFileDescriptor[]
  }[]
}

export interface GatewayPlanHandle {
  readonly id: string
  readonly changes: readonly {
    readonly id: string
    readonly from: string | null
    readonly to: string | null
    readonly kind: string
    readonly host: string
    readonly publisher: string
    readonly dependencies: Readonly<Record<string, string>>
    readonly permissions: readonly string[]
  }[]
  readonly affected: readonly string[]
  readonly permissions: readonly string[]
  readonly bytes: number
}

export interface GatewayPackageManager {
  catalog(offline?: Uint8Array, options?: { readonly signal?: AbortSignal }): Promise<GatewayCatalogHandle>
  plan(catalog: GatewayCatalogHandle, requests: readonly { readonly id: string; readonly version?: string; readonly repair?: boolean }[]): GatewayPlanHandle
  planRemove(ids: readonly string[]): GatewayPlanHandle
  planRollback(id: string): GatewayPlanHandle
  verifyInstalled(id: string): boolean
  download(plan: GatewayPlanHandle, options?: { readonly confirm?: string; readonly signal?: AbortSignal }): Promise<unknown>
  verify(downloaded: unknown): unknown
  stage(verified: unknown): { readonly plan: GatewayPlanHandle; readonly slots: readonly { readonly id: string; readonly directory: string }[] }
  activate(candidate: unknown): { readonly retained: readonly string[] }
  discard(candidate: unknown): { readonly retained: readonly string[] }
  apply(plan: GatewayPlanHandle, options?: { readonly confirm?: string; readonly signal?: AbortSignal }): Promise<{ readonly retained: readonly string[] }>
  list(): readonly GatewayPackageEntry[]
  pin(id: string, version: string | null): void
  close(): void
}

export interface GatewayUpdater {
  update(
    plan: GatewayPlanHandle,
    options?: { readonly confirm?: string; readonly signal?: AbortSignal },
  ): Promise<{ readonly retained: readonly string[] }>
  recover(): { readonly restored: boolean; readonly retained?: string }
}

export interface GatewayPackagesRuntime {
  createPackageManager(options: {
    readonly root: string
    readonly source?: string
    readonly keys: Readonly<Record<string, unknown>>
    readonly platform?: string
  }): GatewayPackageManager
  createUpdater(options: {
    readonly manager: GatewayPackageManager
    readonly root: string
    readonly prepare: (ctx: { readonly plan: GatewayPlanHandle; readonly slots: readonly { readonly id: string; readonly directory: string }[] }) => Promise<{ readonly drained?: boolean; readonly paused?: boolean }>
    readonly probe: (ctx: { readonly plan: GatewayPlanHandle; readonly slots: readonly { readonly id: string; readonly directory: string }[] }) => Promise<{ readonly ready?: boolean; readonly capabilities?: boolean }>
    readonly switch: (ctx: { readonly plan: GatewayPlanHandle; readonly slots: readonly { readonly id: string; readonly directory: string }[] }) => Promise<void> | void
    readonly rollback: (ctx: { readonly error: unknown; readonly recovery: { readonly restored: boolean; readonly retained?: string } }) => Promise<void> | void
    readonly stopCandidate?: (ctx: unknown) => Promise<void> | void
    readonly reserveBytes?: number
  }): GatewayUpdater
  recoverLocal(directory: string, ownerPlan?: string): { readonly restored: boolean; readonly retained?: string }
}

export interface SignedDynamicOfflineBundle {
  readonly catalog: SignedCatalogEnvelope
  readonly files: Readonly<Record<string, string>>
}

export type DynamicCatalogInput =
  | {
      readonly kind: 'offline'
      readonly bundle: SignedDynamicOfflineBundle | Uint8Array | string
      readonly trustedIssuers: TrustedIssuerMap
    }
  | {
      readonly kind: 'online'
      readonly catalogUrl: string
      readonly trustedIssuers: TrustedIssuerMap
      readonly fetchFn?: typeof fetch
    }

export interface DynamicViewConsentRequest {
  readonly id: string
  readonly issuer: string
  readonly version: string
  readonly previousVersion?: string
  readonly sha256: string
  readonly reason: 'initial-install' | 'same-scope-update' | 'permission-escalation' | 'publisher-change'
  readonly currentPermissions: readonly DynamicOperation[]
  readonly requestedPermissions: readonly DynamicOperation[]
  readonly addedPermissions: readonly DynamicOperation[]
  readonly currentOutputTypes: readonly DynamicOutputType[]
  readonly requestedOutputTypes: readonly DynamicOutputType[]
  readonly addedOutputTypes: readonly DynamicOutputType[]
  readonly upgradePrompt: string
}

export type DynamicViewConsentHandler = (
  request: DynamicViewConsentRequest,
) => Promise<boolean | DynamicApproval> | boolean | DynamicApproval

export interface InstallDynamicViewOptions {
  readonly packageId: string
  readonly version?: string
  readonly approval?: DynamicApproval
  readonly onConsent?: DynamicViewConsentHandler
  readonly signal?: AbortSignal
  readonly allowOverwrite?: boolean
}

export interface UpdateDynamicViewOptions {
  readonly packageId: string
  readonly version?: string
  readonly approval?: DynamicApproval
  readonly onConsent?: DynamicViewConsentHandler
  readonly requireConsentOnSameScope?: boolean
  readonly signal?: AbortSignal
  readonly simulateInterruptAt?: 'prepare' | 'probe' | 'switch' | 'after-activate-before-complete'
}

export interface InstalledDynamicViewRecord {
  readonly id: string
  readonly issuer: string
  readonly version: string
  readonly previousVersion?: string
  readonly sha256: string
  readonly directory: string
  readonly manifest: DynamicSubpluginManifest
  readonly approval: DynamicApproval
  readonly enabledInWorkspace: boolean
  readonly mounted: boolean
  readonly pendingHostReload: boolean
  readonly kernelRegisteredVersion?: string
}

export interface DynamicViewInstallResult {
  readonly ok: true
  readonly action: 'install'
  readonly view: InstalledDynamicViewRecord
}

export interface DynamicViewUpdateResult {
  readonly ok: true
  readonly action: 'update'
  readonly previousVersion: string
  readonly view: InstalledDynamicViewRecord
}

export interface DynamicViewRollbackResult {
  readonly ok: true
  readonly action: 'rollback'
  readonly rolledBackFrom: string
  readonly view: InstalledDynamicViewRecord
  readonly retained: readonly string[]
}

export interface DynamicViewUninstallResult {
  readonly ok: true
  readonly action: 'uninstall'
  readonly packageId: string
  readonly retained: readonly string[]
}

export interface MountDynamicViewOptions {
  readonly selectionTitle: string
  readonly selectionItems: readonly Record<string, unknown>[]
  readonly approval?: DynamicApproval
  readonly trigger?: string
  readonly onRender?: DynamicViewSessionOptions['onRender']
  readonly onSelection?: (event: DynamicSelectionPayload) => void
  readonly onEditProposal?: (event: DynamicEditProposalPayload) => void
  readonly onProposal?: (event: DynamicProposalPayload) => void
  readonly onNotify?: (event: DynamicNotificationPayload) => void
  readonly observeTask?: DynamicViewSessionOptions['observeTask']
  readonly onGuestTask?: DynamicViewSessionOptions['onGuestTask']
  readonly onError?: DynamicViewSessionOptions['onError']
}

export interface MountedDynamicViewHandle {
  readonly viewId: string
  readonly version: string
  readonly sha256: string
  readonly entrySource: string
  readonly manifest: DynamicSubpluginManifest
  readonly session: RestrictedViewSession
  dispose(): void
}

export interface DynamicViewHostManagerOptions {
  readonly gatewayRoot: string
  readonly kernel?: SingleHostKernel
  readonly hostApiVersion?: string
  readonly onConsent?: DynamicViewConsentHandler
  readonly gatewayPackagesDir?: string
  readonly repoRoot?: string
  readonly gatewayPackages?: GatewayPackagesRuntime
}

export class DynamicViewHostError extends Error {
  readonly code: string
  readonly packageId?: string

  constructor(code: string, message: string, packageId?: string, cause?: unknown) {
    super(`${code}: ${message}`, cause !== undefined ? { cause } : undefined)
    this.name = 'DynamicViewHostError'
    this.code = code
    this.packageId = packageId
  }
}

interface StoredApprovalRecord {
  readonly id: string
  readonly issuer: string
  readonly version: string
  readonly sha256: string
  readonly allow: readonly DynamicOperation[]
  readonly allowOutputTypes: readonly DynamicOutputType[]
  readonly history?: Readonly<Record<string, DynamicApproval>>
}

interface ResolvedCatalogPackage {
  readonly publisher: string
  readonly manifest: DynamicSubpluginManifest
  readonly files: readonly DynamicAssetDescriptor[]
  readonly rawManifestJson: string
  readonly assetBytes: Map<string, Uint8Array>
}

function getErrorCode(err: unknown): string {
  if (err instanceof DynamicPackageError || err instanceof DynamicViewHostError || err instanceof SubpluginError) {
    return err.code
  }
  if (err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string') {
    return (err as { code: string }).code
  }
  return 'INTERNAL'
}

function validateGatewaySourceUrl(rawUrl: string): URL {
  if (typeof rawUrl !== 'string' || !URL.canParse(rawUrl)) {
    throw new DynamicViewHostError('INVALID_SOURCE', 'Catalog URL must be a valid URL')
  }
  const url = new URL(rawUrl)
  const loopback = url.hostname === '127.0.0.1' || url.hostname === '[::1]'
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new DynamicViewHostError(
      'INVALID_SOURCE',
      'Online catalog URL must use HTTPS (or loopback HTTP) without credentials, query, or hash',
    )
  }
  return url
}

async function fetchBoundedBytes(
  url: URL,
  maxBytes: number,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (signal?.aborted) {
    throw new DynamicViewHostError('CANCELLED', 'Download cancelled before start')
  }
  const timeout = AbortSignal.timeout(30_000)
  const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  let response: Response
  try {
    response = await fetchFn(url, {
      redirect: 'error',
      credentials: 'omit',
      signal: combinedSignal,
    })
  } catch (err) {
    if (signal?.aborted) {
      throw new DynamicViewHostError('CANCELLED', 'Download aborted by caller', undefined, err)
    }
    throw new DynamicViewHostError('SOURCE_FAILED', `Failed to fetch ${url.pathname}`, undefined, err)
  }

  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {})
    throw new DynamicViewHostError('SOURCE_FAILED', `Unexpected HTTP status ${response.status}`)
  }
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => {})
    throw new DynamicViewHostError('SOURCE_FAILED', `Content-Length ${contentLength} exceeds ${maxBytes}`)
  }

  try {
    const ab = await response.arrayBuffer()
    if (ab.byteLength > maxBytes) {
      throw new DynamicViewHostError('SOURCE_FAILED', `Response size ${ab.byteLength} exceeds ${maxBytes}`)
    }
    return new Uint8Array(ab)
  } catch (err) {
    if (err instanceof DynamicViewHostError) throw err
    if (signal?.aborted) {
      throw new DynamicViewHostError('CANCELLED', 'Download cancelled mid-stream', undefined, err)
    }
    throw new DynamicViewHostError('SOURCE_FAILED', 'Stream interrupted while downloading release', undefined, err)
  }
}

function compareSemverStrings(a: string, b: string): number {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if ((left[i] ?? 0) !== (right[i] ?? 0)) {
      return (left[i] ?? 0) < (right[i] ?? 0) ? -1 : 1
    }
  }
  return 0
}

function decodeStrictBase64(raw: unknown): Uint8Array {
  if (typeof raw !== 'string') {
    throw new DynamicViewHostError('INVALID_RELEASE', 'Offline asset payload must be base64 string')
  }
  const buf = Buffer.from(raw, 'base64')
  if (buf.toString('base64') !== raw) {
    throw new DynamicViewHostError('INVALID_RELEASE', 'Malformed base64 asset encoding')
  }
  return new Uint8Array(buf)
}

async function loadGatewayPackagesRuntime(options: {
  readonly gatewayPackagesDir?: string
  readonly repoRoot?: string
}): Promise<GatewayPackagesRuntime> {
  if (options.gatewayPackagesDir) {
    const pkgDir = path.resolve(options.gatewayPackagesDir)
    const indexPath = path.join(pkgDir, 'src', 'index.mjs')
    const updatePath = path.join(pkgDir, 'src', 'update.mjs')
    if (!fs.existsSync(indexPath) || !fs.existsSync(updatePath)) {
      throw new DynamicViewHostError(
        'MISSING_GATEWAY_PACKAGES',
        `Could not locate @uni/gateway-packages at ${pkgDir}`,
      )
    }
    const indexMod = (await import(pathToFileURL(indexPath).href)) as {
      createPackageManager: GatewayPackagesRuntime['createPackageManager']
    }
    const updateMod = (await import(pathToFileURL(updatePath).href)) as {
      createUpdater: GatewayPackagesRuntime['createUpdater']
      recoverLocal: GatewayPackagesRuntime['recoverLocal']
    }
    return {
      createPackageManager: indexMod.createPackageManager,
      createUpdater: updateMod.createUpdater,
      recoverLocal: updateMod.recoverLocal,
    }
  }

  // Probe the external builtin before entering bundled ESM initializers.
  // esbuild can mark those as initialized even if their first require throws.
  // A retry must still fail before we create or open any registry.
  await import('node:sqlite')
  // @ts-expect-error -- ESM source bundled by esbuild on demand
  const { createPackageManager: bundledCreatePackageManager } = await import('../../../packages/gateway-packages/src/index.mjs')
  // @ts-expect-error -- ESM source bundled by esbuild on demand
  const { createUpdater: bundledCreateUpdater, recoverLocal: bundledRecoverLocal } = await import('../../../packages/gateway-packages/src/update.mjs')
  return {
    createPackageManager: bundledCreatePackageManager as GatewayPackagesRuntime['createPackageManager'],
    createUpdater: bundledCreateUpdater as GatewayPackagesRuntime['createUpdater'],
    recoverLocal: bundledRecoverLocal as GatewayPackagesRuntime['recoverLocal'],
  }
}

function readJsonObject(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DynamicViewHostError('INVALID_RELEASE', 'Expected plain JSON object')
  }
  return raw as Record<string, unknown>
}

function approvalSlotKey(version: string, sha256: string): string {
  return `${version}@${sha256}`
}

function writePrivateJsonAtomic(filePath: string, payload: unknown): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tempPath = path.join(dir, `.tmp-${process.pid}-${crypto.randomUUID()}`)
  try {
    fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
      flush: true,
    })
    fs.renameSync(tempPath, filePath)
  } catch (err) {
    try {
      fs.unlinkSync(tempPath)
    } catch {
      // ignore cleanup error
    }
    throw err
  }
}

/**
 * #93 (`[OPEN-5.b]`): Host-side lifecycle manager connecting `@uni/gateway-packages`
 * (signed package planning, SQLite slot registry, atomic upgrades, recovery & rollback),
 * `@uni/view-sdk` (`verifySignedDynamicCatalog`, `authorizeDynamicPackage`, `RestrictedViewBridge`),
 * and `SingleHostKernel` + `SubpluginManagerService` WITHOUT modifying the main single-host VSIX.
 */
export class DynamicViewHostManager {
  readonly #gatewayRoot: string
  readonly #hostApiVersion: string
  readonly #runtime: GatewayPackagesRuntime
  readonly #bridge = new RestrictedViewBridge()
  readonly #ephemeralIssuer = 'union.host-local-staging'
  readonly #ephemeralKeys = generateKeyPairSync('ed25519')
  readonly #activeHandles = new Map<string, MountedDynamicViewHandle>()
  readonly #registeredOnKernels = new WeakMap<SingleHostKernel, Map<string, { version: string; sha256: string }>>()
  readonly #hookedKernels = new WeakSet<SingleHostKernel>()
  readonly #uninstalledInKernel = new Set<string>()
  readonly #onConsent?: DynamicViewConsentHandler

  #gatewayManager: GatewayPackageManager
  #kernel?: SingleHostKernel
  #approvals = new Map<string, StoredApprovalRecord>()
  #disposed = false

  private constructor(options: {
    readonly gatewayRoot: string
    readonly hostApiVersion: string
    readonly runtime: GatewayPackagesRuntime
    readonly gatewayManager: GatewayPackageManager
    readonly kernel?: SingleHostKernel
    readonly onConsent?: DynamicViewConsentHandler
  }) {
    this.#gatewayRoot = options.gatewayRoot
    this.#hostApiVersion = options.hostApiVersion
    this.#runtime = options.runtime
    this.#gatewayManager = options.gatewayManager
    this.#kernel = options.kernel
    this.#onConsent = options.onConsent
    this.#loadApprovals()
  }

  static async create(options: DynamicViewHostManagerOptions): Promise<DynamicViewHostManager> {
    if (!options?.gatewayRoot || !path.isAbsolute(options.gatewayRoot)) {
      throw new DynamicViewHostError('UNSAFE_PATH', 'gatewayRoot must be an absolute directory path')
    }
    const gatewayRoot = path.resolve(options.gatewayRoot)
    const runtime =
      options.gatewayPackages ??
      (await loadGatewayPackagesRuntime({
        gatewayPackagesDir: options.gatewayPackagesDir,
        repoRoot: options.repoRoot,
      }).catch((err: unknown) => {
        const failure = err as NodeJS.ErrnoException
        if (failure?.code !== 'ERR_UNKNOWN_BUILTIN_MODULE' || !failure.message.includes('node:sqlite')) throw err
        throw new DynamicViewHostError(
          'DYNAMIC_RUNTIME_UNAVAILABLE',
          '当前 VS Code 的扩展宿主缺少 node:sqlite，暂时无法管理动态插件。请升级到支持 node:sqlite 的 VS Code 后重试。内置模块仍可使用。',
          undefined, err,
        )
      }))

    fs.mkdirSync(gatewayRoot, { recursive: true, mode: 0o700 })
    const hostApiVersion = options.hostApiVersion ?? DEFAULT_HOST_API_VERSION
    const ephemeralKeys = generateKeyPairSync('ed25519')
    const ephemeralPem = ephemeralKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString()

    // Ensure SQLite registry exists, then immediately recover any interrupted update from prior run.
    const gatewayManager = runtime.createPackageManager({
      root: gatewayRoot,
      keys: { 'union.host-local-staging': ephemeralPem },
    })

    const instance = new DynamicViewHostManager({
      gatewayRoot,
      hostApiVersion,
      runtime,
      gatewayManager,
      kernel: options.kernel,
      onConsent: options.onConsent,
    })

    // Replace manager keys with this instance's own ephemeral keypair for local slot staging.
    instance.#reopenGatewayManager()
    instance.#runtime.recoverLocal(gatewayRoot)

    if (options.kernel) {
      instance.attachKernel(options.kernel)
    }
    return instance
  }

  #reopenGatewayManager(): void {
    try {
      this.#gatewayManager.close()
    } catch {
      // ignore close error
    }
    const pem = this.#ephemeralKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    this.#gatewayManager = this.#runtime.createPackageManager({
      root: this.#gatewayRoot,
      keys: { [this.#ephemeralIssuer]: pem },
    })
  }

  #approvalsPath(): string {
    return path.join(this.#gatewayRoot, APPROVALS_FILE)
  }

  #loadApprovals(): void {
    const filePath = this.#approvalsPath()
    if (!fs.existsSync(filePath)) {
      this.#approvals = new Map()
      return
    }
    const stat = fs.lstatSync(filePath)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
      throw new DynamicViewHostError('UNSAFE_STATE', 'dynamic-approvals.json must be a regular file')
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
      readonly approvals?: Record<string, StoredApprovalRecord>
    }
    const next = new Map<string, StoredApprovalRecord>()
    if (parsed && typeof parsed === 'object' && parsed.approvals && typeof parsed.approvals === 'object') {
      for (const [id, rec] of Object.entries(parsed.approvals)) {
        if (rec && typeof rec === 'object') {
          next.set(id, rec)
        }
      }
    }
    this.#approvals = next
  }

  #saveApprovals(): void {
    const obj: Record<string, StoredApprovalRecord> = {}
    for (const [id, rec] of this.#approvals.entries()) {
      obj[id] = rec
    }
    writePrivateJsonAtomic(this.#approvalsPath(), { schemaVersion: 1, approvals: obj })
  }

  #setApproval(manifest: DynamicSubpluginManifest, approval: DynamicApproval): void {
    const existing = this.#approvals.get(manifest.id)
    const history: Record<string, DynamicApproval> = { ...(existing?.history ?? {}) }
    const slotKey = approvalSlotKey(manifest.version, manifest.sha256)
    const frozenApproval: DynamicApproval = Object.freeze({
      id: approval.id,
      issuer: approval.issuer,
      version: approval.version,
      sha256: approval.sha256,
      allow: Object.freeze([...approval.allow]),
      allowOutputTypes: Object.freeze([...(approval.allowOutputTypes ?? manifest.outputTypes)]),
    })
    history[slotKey] = frozenApproval
    this.#approvals.set(manifest.id, {
      ...frozenApproval,
      allowOutputTypes: frozenApproval.allowOutputTypes!,
      history,
    })
    this.#saveApprovals()
  }

  #assertOpen(): void {
    if (this.#disposed) {
      throw new DynamicViewHostError('CONFLICT', 'DynamicViewHostManager has been disposed')
    }
  }

  #getBuiltinCollisionIds(): Set<string> {
    const ids = new Set<string>()
    if (!this.#kernel) return ids
    const diag = this.#kernel.getDiagnostics()
    for (const regId of diag.registeredModules) {
      if (regId.startsWith('union.')) {
        ids.add(regId)
        ids.add(regId.slice('union.'.length))
      }
    }
    const mgr = this.#kernel.getManagerService()
    for (const mod of mgr.listModules()) {
      if (mod.sourceKind !== 'dynamic') {
        ids.add(mod.moduleId)
        ids.add(mod.canonicalId)
      }
    }
    return ids
  }

  attachKernel(kernel: SingleHostKernel): void {
    this.#assertOpen()
    this.#kernel = kernel
    ACTIVE_MANAGER_BY_KERNEL.set(kernel, this)
    if (!this.#hookedKernels.has(kernel)) {
      this.#hookedKernels.add(kernel)
      const api = kernel.getPublicApi()
      api.frontendServices.modules.addCleanupHook((moduleId) => {
        if (this.#activeHandles.has(moduleId)) {
          this.unmountView(moduleId)
        }
      })
    }
    this.#syncAllInstalledToKernel(kernel)
  }

  #syncAllInstalledToKernel(kernel: SingleHostKernel): void {
    for (const entry of this.#gatewayManager.list()) {
      if (entry.manifest.kind !== 'frontend' || entry.manifest.host !== 'unigateway') continue
      try {
        const loaded = this.#readVerifiedSlot(entry.manifest.id)
        this.#syncEntryToKernel(kernel, loaded.manifest)
      } catch {
        // Keep broken entry out of active host registration; verifyInstalled/recover surfaces failure.
      }
    }
  }

  #syncEntryToKernel(kernel: SingleHostKernel, manifest: DynamicSubpluginManifest): void {
    this.#uninstalledInKernel.delete(manifest.id)
    let regMap = this.#registeredOnKernels.get(kernel)
    if (!regMap) {
      regMap = new Map()
      this.#registeredOnKernels.set(kernel, regMap)
    }

    const mgr = kernel.getManagerService()
    if (!regMap.has(manifest.id)) {
      const existingOnHost = kernel
        .getDiagnostics()
        .registeredModules.includes(manifest.id)

      if (!existingOnHost) {
        const subpluginManifest: SubpluginManifestInput = {
          schemaVersion: 1,
          id: manifest.id,
          version: manifest.version,
          apiVersion: 1,
          boundary: 'dynamic',
          dependencies: {},
          capabilities: manifest.requiredPermissions as readonly SubpluginCapability[],
          optionalCapabilities: [],
          resourceRoot: DYNAMIC_RESOURCE_ROOT,
          activationTriggers: manifest.activationTriggers,
          sha256: manifest.sha256,
        }
        const registeredVersionSha = manifest.sha256
        kernel.registerSubplugin({
          manifest: subpluginManifest,
          load: async (): Promise<SubpluginModule> => {
            const owner = ACTIVE_MANAGER_BY_KERNEL.get(kernel) ?? this
            if (owner.#uninstalledInKernel.has(manifest.id)) {
              throw new DynamicViewHostError('NOT_INSTALLED', `Dynamic view "${manifest.id}" has been uninstalled`, manifest.id)
            }
            const verified = owner.#readVerifiedSlot(manifest.id)
            if (!verified.entrySource) {
              throw new DynamicViewHostError('DIGEST_MISMATCH', `Dynamic view "${manifest.id}" entry source missing`, manifest.id)
            }
            const setup: SubpluginModule['setup'] = (api) => {
              const currentOwner = ACTIVE_MANAGER_BY_KERNEL.get(kernel) ?? owner
              if (currentOwner.#uninstalledInKernel.has(manifest.id)) {
                throw new DynamicViewHostError(
                  'NOT_INSTALLED',
                  `Dynamic view "${manifest.id}" has been uninstalled`,
                  manifest.id,
                )
              }
              api.onDispose(() => {
                (ACTIVE_MANAGER_BY_KERNEL.get(kernel) ?? currentOwner).unmountView(manifest.id)
              })
            }
            // Pass source for FrontendHost integrity verification when registered manifest matches active slot.
            if (verified.manifest.sha256 === registeredVersionSha) {
              return { setup, source: verified.entrySource }
            }
            return { setup }
          },
        })
        regMap.set(manifest.id, { version: manifest.version, sha256: manifest.sha256 })
      } else {
        regMap.set(manifest.id, { version: manifest.version, sha256: manifest.sha256 })
      }
    }

    mgr.registerSourceMetadata(manifest.id, {
      installedVersion: manifest.version,
      publisher: manifest.issuer,
      displayName: `${manifest.id} (${manifest.version})`,
      sourceLabel: `UniGateway Dynamic View v${manifest.version} (${manifest.issuer})`,
      membership: 'dynamic',
    })
  }

  #readVerifiedSlot(packageId: string): {
    readonly entry: GatewayPackageEntry
    readonly manifest: DynamicSubpluginManifest
    readonly entrySource: string
    readonly assets: Map<string, Uint8Array>
  } {
    this.#gatewayManager.verifyInstalled(packageId)
    const entry = this.#gatewayManager.list().find((item) => item.manifest.id === packageId)
    if (!entry) {
      throw new DynamicViewHostError('NOT_INSTALLED', `Dynamic view "${packageId}" is not installed`, packageId)
    }

    const manifestPath = resolveConfinedPackagePath(entry.directory, 'manifest.json', packageId)
    if (!fs.existsSync(manifestPath)) {
      throw new DynamicViewHostError('INVALID_PACKAGE_MANIFEST', `Missing manifest.json in slot for "${packageId}"`, packageId)
    }
    const rawManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as unknown
    const manifest = validateDynamicPackageManifest(rawManifest, {
      hostApiVersion: this.#hostApiVersion,
    })
    if (manifest.id !== packageId || manifest.version !== entry.manifest.version) {
      throw new DynamicViewHostError('DIGEST_MISMATCH', 'Slot manifest.json does not match installed package identity/version', packageId)
    }

    const declaredAssets = manifest.assets ?? [
      {
        path: manifest.entry,
        size: entry.files?.find((f) => f.path === manifest.entry)?.size ?? -1,
        sha256: manifest.sha256,
      },
    ]
    const assets = new Map<string, Uint8Array>()
    for (const desc of declaredAssets) {
      const fullPath = resolveConfinedPackagePath(entry.directory, desc.path, packageId)
      const bytes = new Uint8Array(fs.readFileSync(fullPath))
      assets.set(desc.path, bytes)
    }

    const entryBytes = assets.get(manifest.entry)
    if (!entryBytes) {
      throw new DynamicViewHostError('DIGEST_MISMATCH', `Entry script "${manifest.entry}" missing from verified slot`, packageId)
    }
    const entrySource = Buffer.from(entryBytes).toString('utf8')
    return { entry, manifest, entrySource, assets }
  }

  async #fetchAndVerifyCatalog(
    source: DynamicCatalogInput,
    packageId: string,
    requestedVersion?: string,
    signal?: AbortSignal,
  ): Promise<ResolvedCatalogPackage> {
    if (signal?.aborted) {
      throw new DynamicViewHostError('CANCELLED', 'Catalog operation cancelled', packageId)
    }

    let rawEnvelope: unknown
    let offlineFiles: Readonly<Record<string, string>> | undefined
    let onlineBaseUrl: URL | undefined
    const fetchFn = source.kind === 'online' ? (source.fetchFn ?? fetch) : fetch

    if (source.kind === 'offline') {
      let parsed: unknown
      if (source.bundle instanceof Uint8Array) {
        if (source.bundle.byteLength > MAX_OFFLINE_BUNDLE_BYTES) {
          throw new DynamicViewHostError('SIZE_LIMIT', 'Offline bundle exceeds maximum allowed size', packageId)
        }
        try {
          parsed = JSON.parse(Buffer.from(source.bundle).toString('utf8'))
        } catch (err) {
          throw new DynamicViewHostError('INVALID_RELEASE', 'Offline bundle is not valid JSON', packageId, err)
        }
      } else if (typeof source.bundle === 'string') {
        try {
          parsed = JSON.parse(source.bundle)
        } catch (err) {
          throw new DynamicViewHostError('INVALID_RELEASE', 'Offline bundle string is not valid JSON', packageId, err)
        }
      } else {
        parsed = source.bundle
      }
      const obj = readJsonObject(parsed)
      if (!('catalog' in obj) || !obj.files || typeof obj.files !== 'object' || Array.isArray(obj.files)) {
        throw new DynamicViewHostError('INVALID_RELEASE', 'Offline bundle must contain { catalog, files }', packageId)
      }
      rawEnvelope = obj.catalog
      offlineFiles = obj.files as Readonly<Record<string, string>>
    } else {
      const catalogUrl = validateGatewaySourceUrl(source.catalogUrl)
      onlineBaseUrl = new URL('./', catalogUrl)
      const catalogBytes = await fetchBoundedBytes(catalogUrl, MAX_CATALOG_BYTES, fetchFn, signal)
      try {
        rawEnvelope = JSON.parse(Buffer.from(catalogBytes).toString('utf8'))
      } catch (err) {
        throw new DynamicViewHostError('INVALID_RELEASE', 'Online catalog.json is not valid JSON', packageId, err)
      }
    }

    // Verify signed catalog via @uni/view-sdk Ed25519 verifier (enforces UNKNOWN_ISSUER, BAD_SIGNATURE,
    // FORGED_ISSUER, INCOMPATIBLE_HOST_API, HOST_UPGRADE_REQUIRED, FORBIDDEN_CAPABILITY, PATH_TRAVERSAL, etc.)
    const verifiedCatalog = await verifySignedDynamicCatalog(rawEnvelope, source.trustedIssuers, {
      hostApiVersion: this.#hostApiVersion,
    })

    const candidates = verifiedCatalog.packages.filter((p) => p.manifest.id === packageId)
    if (candidates.length === 0) {
      throw new DynamicViewHostError('NOT_FOUND', `Package "${packageId}" not found in signed catalog`, packageId)
    }

    let selected = candidates[0]
    if (requestedVersion !== undefined) {
      const exact = candidates.find((p) => p.manifest.version === requestedVersion)
      if (!exact) {
        throw new DynamicViewHostError(
          'NOT_FOUND',
          `Package "${packageId}@${requestedVersion}" not found in signed catalog`,
          packageId,
        )
      }
      selected = exact
    } else {
      selected = [...candidates].sort((a, b) =>
        compareSemverStrings(b.manifest.version, a.manifest.version),
      )[0]
    }

    // Download/decode every file in selected.files and verify digests strictly via verifyDynamicPackageAssets.
    const assetBytes = new Map<string, Uint8Array>()
    for (const fileDesc of selected.files) {
      if (signal?.aborted) {
        throw new DynamicViewHostError('CANCELLED', 'Download cancelled', packageId)
      }
      let bytes: Uint8Array
      if (offlineFiles) {
        if (!Object.prototype.hasOwnProperty.call(offlineFiles, fileDesc.sha256)) {
          throw new DynamicViewHostError(
            'INVALID_RELEASE',
            `Missing offline file blob for "${fileDesc.path}" (${fileDesc.sha256})`,
            packageId,
          )
        }
        bytes = decodeStrictBase64(offlineFiles[fileDesc.sha256])
      } else {
        const fileUrl = new URL(`files/${fileDesc.sha256}`, onlineBaseUrl!)
        bytes = await fetchBoundedBytes(fileUrl, fileDesc.size, fetchFn, signal)
      }
      assetBytes.set(fileDesc.path, bytes)
    }

    await verifyDynamicPackageAssets(selected.manifest, assetBytes, selected.files)
    const rawManifestJson = `${JSON.stringify(selected.manifest, null, 2)}\n`

    return {
      publisher: selected.publisher,
      manifest: selected.manifest,
      files: selected.files,
      rawManifestJson,
      assetBytes,
    }
  }

  async #buildStagedGatewayBundle(pkg: ResolvedCatalogPackage): Promise<Uint8Array> {
    const manifestBytes = Buffer.from(pkg.rawManifestJson, 'utf8')
    const manifestSha = createHash('sha256').update(manifestBytes).digest('hex')

    const files: GatewayPackageFileDescriptor[] = [
      { path: 'manifest.json', size: manifestBytes.byteLength, sha256: manifestSha },
    ]
    const fileMap: Record<string, string> = {
      [manifestSha]: manifestBytes.toString('base64'),
    }

    for (const desc of pkg.files) {
      if (desc.path === 'manifest.json') continue
      const bytes = pkg.assetBytes.get(desc.path)
      if (!bytes) {
        throw new DynamicViewHostError('DIGEST_MISMATCH', `Missing asset bytes for ${desc.path}`, pkg.manifest.id)
      }
      files.push({ path: desc.path, size: desc.size, sha256: desc.sha256 })
      fileMap[desc.sha256] = Buffer.from(bytes).toString('base64')
    }

    const gwManifest = {
      schemaVersion: 1 as const,
      id: pkg.manifest.id,
      version: pkg.manifest.version,
      kind: 'frontend' as const,
      host: 'unigateway' as const,
      platforms: ['*'],
      dependencies: {},
      conflicts: [],
      operations: [],
    }
    const payload = JSON.stringify({
      version: 1,
      packages: [{ manifest: gwManifest, files }],
    })
    const signature = sign(null, Buffer.from(payload, 'utf8'), this.#ephemeralKeys.privateKey).toString('base64')
    return Buffer.from(
      JSON.stringify({
        catalog: { publisher: this.#ephemeralIssuer, payload, signature },
        files: fileMap,
      }),
      'utf8',
    )
  }

  async #resolveConsent(options: {
    readonly reason: DynamicViewConsentRequest['reason']
    readonly manifest: DynamicSubpluginManifest
    readonly entrySource: string
    readonly previous?: StoredApprovalRecord
    readonly explicitApproval?: DynamicApproval
    readonly onConsent?: DynamicViewConsentHandler
    readonly requireConsentOnSameScope?: boolean
  }): Promise<DynamicApproval> {
    const { manifest, entrySource, previous, explicitApproval } = options
    const prevPerms = previous?.allow ?? []
    const prevOutputs = previous?.allowOutputTypes ?? []

    const addedPermissions = manifest.requiredPermissions.filter((p) => !prevPerms.includes(p))
    const addedOutputTypes = manifest.outputTypes.filter((o) => !prevOutputs.includes(o))

    // If caller supplied an explicit DynamicApproval, validate strictly via authorizeDynamicPackage.
    if (explicitApproval) {
      await authorizeDynamicPackage(manifest, entrySource, explicitApproval, {
        hostApiVersion: this.#hostApiVersion,
      })
      return {
        id: explicitApproval.id,
        issuer: explicitApproval.issuer,
        version: explicitApproval.version,
        sha256: explicitApproval.sha256,
        allow: [...explicitApproval.allow],
        allowOutputTypes: [...(explicitApproval.allowOutputTypes ?? manifest.outputTypes)],
      }
    }

    const needsFreshConsent =
      options.reason === 'initial-install' ||
      options.reason === 'publisher-change' ||
      addedPermissions.length > 0 ||
      addedOutputTypes.length > 0 ||
      options.requireConsentOnSameScope === true

    if (!needsFreshConsent && previous && previous.issuer === manifest.issuer) {
      const carried: DynamicApproval = {
        id: manifest.id,
        issuer: manifest.issuer,
        version: manifest.version,
        sha256: manifest.sha256,
        allow: [...prevPerms],
        allowOutputTypes: [...prevOutputs],
      }
      await authorizeDynamicPackage(manifest, entrySource, carried, {
        hostApiVersion: this.#hostApiVersion,
      })
      return carried
    }

    const handler = options.onConsent ?? this.#onConsent
    if (!handler) {
      if (addedPermissions.length > 0 || addedOutputTypes.length > 0) {
        throw new DynamicPackageError(
          'PERMISSION_ESCALATION',
          `Update to ${manifest.id}@${manifest.version} adds permissions [${addedPermissions.join(', ')}] and requires fresh user consent`,
          { packageId: manifest.id, preserveExisting: true },
        )
      }
      throw new DynamicPackageError(
        'UNAPPROVED_VIEW',
        `Dynamic view "${manifest.id}@${manifest.version}" requires explicit user consent`,
        { packageId: manifest.id, preserveExisting: true },
      )
    }

    const prompt =
      options.reason === 'permission-escalation'
        ? `动态视图 "${manifest.id}" 升级至 v${manifest.version} 请求新增权限: ${addedPermissions.join(', ') || '输出扩展'} (${addedOutputTypes.join(', ')})，需要用户重新授权。`
        : `动态视图 "${manifest.id}@${manifest.version}" (签发者: ${manifest.issuer}) 请求安装并授予受限权限: ${manifest.requiredPermissions.join(', ')}。`

    const decision = await handler({
      id: manifest.id,
      issuer: manifest.issuer,
      version: manifest.version,
      previousVersion: previous?.version,
      sha256: manifest.sha256,
      reason: options.reason,
      currentPermissions: [...prevPerms],
      requestedPermissions: [...manifest.requiredPermissions],
      addedPermissions,
      currentOutputTypes: [...prevOutputs],
      requestedOutputTypes: [...manifest.outputTypes],
      addedOutputTypes,
      upgradePrompt: prompt,
    })

    if (decision === false) {
      throw new DynamicPackageError(
        addedPermissions.length > 0 || addedOutputTypes.length > 0 ? 'PERMISSION_ESCALATION' : 'UNAPPROVED_VIEW',
        `User declined consent for "${manifest.id}@${manifest.version}"`,
        { packageId: manifest.id, preserveExisting: true },
      )
    }

    const candidateApproval: DynamicApproval =
      decision === true
        ? {
            id: manifest.id,
            issuer: manifest.issuer,
            version: manifest.version,
            sha256: manifest.sha256,
            allow: [...manifest.requiredPermissions],
            allowOutputTypes: [...manifest.outputTypes],
          }
        : decision

    await authorizeDynamicPackage(manifest, entrySource, candidateApproval, {
      hostApiVersion: this.#hostApiVersion,
    })
    return candidateApproval
  }

  async installFromCatalog(
    source: DynamicCatalogInput,
    options: InstallDynamicViewOptions,
  ): Promise<DynamicViewInstallResult> {
    this.#assertOpen()
    const { packageId } = options

    const builtinIds = this.#getBuiltinCollisionIds()
    if (builtinIds.has(packageId)) {
      throw new DynamicPackageError(
        'DUPLICATE_VIEW_ID',
        `Cannot install dynamic view "${packageId}": conflicts with built-in module ID`,
        { packageId, preserveExisting: true },
      )
    }

    const existing = this.#gatewayManager.list().find((e) => e.manifest.id === packageId)
    if (existing && !options.allowOverwrite) {
      throw new DynamicPackageError(
        'DUPLICATE_VIEW_ID',
        `Dynamic view "${packageId}@${existing.manifest.version}" is already installed; use updateFromCatalog to upgrade`,
        { packageId, preserveExisting: true },
      )
    }

    const pkg = await this.#fetchAndVerifyCatalog(source, packageId, options.version, options.signal)
    const entryBytes = pkg.assetBytes.get(pkg.manifest.entry)!
    const entrySource = Buffer.from(entryBytes).toString('utf8')

    const approval = await this.#resolveConsent({
      reason: 'initial-install',
      manifest: pkg.manifest,
      entrySource,
      explicitApproval: options.approval,
      onConsent: options.onConsent,
    })

    const bundleBytes = await this.#buildStagedGatewayBundle(pkg)
    const catalog = await this.#gatewayManager.catalog(bundleBytes, { signal: options.signal })
    const plan = this.#gatewayManager.plan(catalog, [{ id: pkg.manifest.id, version: pkg.manifest.version }])
    await this.#gatewayManager.apply(plan, { confirm: plan.id, signal: options.signal })

    this.#setApproval(pkg.manifest, approval)
    if (this.#kernel) {
      this.#syncEntryToKernel(this.#kernel, pkg.manifest)
    }

    const view = this.getView(pkg.manifest.id)!
    return Object.freeze({ ok: true, action: 'install', view })
  }

  async updateFromCatalog(
    source: DynamicCatalogInput,
    options: UpdateDynamicViewOptions,
  ): Promise<DynamicViewUpdateResult> {
    this.#assertOpen()
    const { packageId } = options
    const current = this.#gatewayManager.list().find((e) => e.manifest.id === packageId)
    if (!current) {
      throw new DynamicViewHostError('NOT_INSTALLED', `Dynamic view "${packageId}" is not installed`, packageId)
    }

    const currentSlot = this.#readVerifiedSlot(packageId)
    const previousApproval = this.#approvals.get(packageId)

    const pkg = await this.#fetchAndVerifyCatalog(source, packageId, options.version, options.signal)

    if (pkg.manifest.issuer !== currentSlot.manifest.issuer) {
      throw new DynamicPackageError(
        'FORGED_ISSUER',
        `Update issuer "${pkg.manifest.issuer}" does not match installed issuer "${currentSlot.manifest.issuer}"`,
        { packageId, preserveExisting: true },
      )
    }
    if (pkg.manifest.version === currentSlot.manifest.version) {
      if (pkg.manifest.sha256 !== currentSlot.manifest.sha256) {
        throw new DynamicViewHostError(
          'VERSION_REUSED',
          `Version "${pkg.manifest.version}" cannot be reused with different content`,
          packageId,
        )
      }
      throw new DynamicViewHostError(
        'NO_UPDATE_AVAILABLE',
        `Dynamic view "${packageId}" is already at version ${pkg.manifest.version}`,
        packageId,
      )
    }

    const entryBytes = pkg.assetBytes.get(pkg.manifest.entry)!
    const entrySource = Buffer.from(entryBytes).toString('utf8')

    const prevPerms = previousApproval?.allow ?? currentSlot.manifest.requiredPermissions
    const prevOutputs = previousApproval?.allowOutputTypes ?? currentSlot.manifest.outputTypes
    const hasEscalation =
      pkg.manifest.requiredPermissions.some((p) => !prevPerms.includes(p)) ||
      pkg.manifest.outputTypes.some((o) => !prevOutputs.includes(o))

    const approval = await this.#resolveConsent({
      reason: hasEscalation ? 'permission-escalation' : 'same-scope-update',
      manifest: pkg.manifest,
      entrySource,
      previous: previousApproval ?? {
        id: currentSlot.manifest.id,
        issuer: currentSlot.manifest.issuer,
        version: currentSlot.manifest.version,
        sha256: currentSlot.manifest.sha256,
        allow: currentSlot.manifest.requiredPermissions,
        allowOutputTypes: currentSlot.manifest.outputTypes,
      },
      explicitApproval: options.approval,
      onConsent: options.onConsent,
      requireConsentOnSameScope: options.requireConsentOnSameScope,
    })

    const bundleBytes = await this.#buildStagedGatewayBundle(pkg)
    const catalog = await this.#gatewayManager.catalog(bundleBytes, { signal: options.signal })
    const plan = this.#gatewayManager.plan(catalog, [{ id: pkg.manifest.id, version: pkg.manifest.version }])

    const updater = this.#runtime.createUpdater({
      manager: this.#gatewayManager,
      root: this.#gatewayRoot,
      prepare: async () => {
        if (options.simulateInterruptAt === 'prepare') {
          throw new DynamicViewHostError('INTERRUPTED_UPDATE', 'Simulated interruption during prepare phase', packageId)
        }
        // Only tear down the active restricted session after download/verify/consent have succeeded.
        this.unmountView(packageId)
        if (this.#kernel && this.#kernel.isModuleActive(packageId)) {
          await this.#kernel.deactivateModule(packageId).catch(() => {})
        }
        return { drained: true }
      },
      probe: async () => {
        if (options.simulateInterruptAt === 'probe') {
          throw new DynamicViewHostError('INTERRUPTED_UPDATE', 'Simulated interruption during probe phase', packageId)
        }
        return { ready: true, capabilities: true }
      },
      switch: async () => {
        if (options.simulateInterruptAt === 'switch' || options.simulateInterruptAt === 'after-activate-before-complete') {
          throw new DynamicViewHostError('INTERRUPTED_UPDATE', 'Simulated interruption during switch phase', packageId)
        }
      },
      rollback: async () => {
        // Reopen manager so SQLite reads post-recovery state cleanly, and keep old session unmounted for re-mount.
        this.#reopenGatewayManager()
      },
    })

    try {
      await updater.update(plan, { confirm: plan.id, signal: options.signal })
    } catch (err) {
      this.#reopenGatewayManager()
      throw err
    }

    this.#setApproval(pkg.manifest, approval)
    if (this.#kernel) {
      this.#syncEntryToKernel(this.#kernel, pkg.manifest)
    }

    const view = this.getView(pkg.manifest.id)!
    return Object.freeze({
      ok: true,
      action: 'update',
      previousVersion: currentSlot.manifest.version,
      view,
    })
  }

  async rollbackView(packageId: string): Promise<DynamicViewRollbackResult> {
    this.#assertOpen()
    const current = this.#gatewayManager.list().find((e) => e.manifest.id === packageId)
    if (!current) {
      throw new DynamicViewHostError('NOT_INSTALLED', `Dynamic view "${packageId}" is not installed`, packageId)
    }
    if (!current.previous) {
      throw new DynamicViewHostError('NO_PREVIOUS', `Dynamic view "${packageId}" has no previous slot to roll back to`, packageId)
    }

    const rolledBackFrom = current.manifest.version
    const prevManifestPath = resolveConfinedPackagePath(current.previous.directory, 'manifest.json', packageId)
    const prevManifest = validateDynamicPackageManifest(
      JSON.parse(fs.readFileSync(prevManifestPath, 'utf8')),
      { hostApiVersion: this.#hostApiVersion },
    )
    const compat = checkHostApiCompatibility(prevManifest.hostApiRange, this.#hostApiVersion)
    if (!compat.compatible) {
      throw new DynamicPackageError('INCOMPATIBLE_HOST_API', compat.prompt!, {
        packageId,
        hostUpgradeRequired: compat.upgradeRequired,
        preserveExisting: true,
        upgradePrompt: compat.prompt,
      })
    }

    // Immediately terminate active restricted view session before switching slot.
    this.unmountView(packageId)
    if (this.#kernel && this.#kernel.isModuleActive(packageId)) {
      await this.#kernel.deactivateModule(packageId).catch(() => {})
    }

    const rollbackPlan = this.#gatewayManager.planRollback(packageId)
    const result = await this.#gatewayManager.apply(rollbackPlan, { confirm: rollbackPlan.id })

    // Strictly downgrade approval scope to what the prior version declared/consented (never retain escalated grants).
    const stored = this.#approvals.get(packageId)
    const priorSlotApproval = stored?.history?.[approvalSlotKey(prevManifest.version, prevManifest.sha256)]
    const downgradedApproval: DynamicApproval = priorSlotApproval
      ? {
          id: prevManifest.id,
          issuer: prevManifest.issuer,
          version: prevManifest.version,
          sha256: prevManifest.sha256,
          allow: priorSlotApproval.allow.filter((p) => prevManifest.requiredPermissions.includes(p)),
          allowOutputTypes: (priorSlotApproval.allowOutputTypes ?? prevManifest.outputTypes).filter((o) =>
            prevManifest.outputTypes.includes(o),
          ),
        }
      : {
          id: prevManifest.id,
          issuer: prevManifest.issuer,
          version: prevManifest.version,
          sha256: prevManifest.sha256,
          allow: [...prevManifest.requiredPermissions],
          allowOutputTypes: [...prevManifest.outputTypes],
        }
    this.#setApproval(prevManifest, downgradedApproval)

    if (this.#kernel) {
      this.#syncEntryToKernel(this.#kernel, prevManifest)
    }

    const view = this.getView(packageId)!
    return Object.freeze({
      ok: true,
      action: 'rollback',
      rolledBackFrom,
      view,
      retained: Object.freeze([...result.retained]),
    })
  }

  async mountView(packageId: string, options: MountDynamicViewOptions): Promise<MountedDynamicViewHandle> {
    this.#assertOpen()
    if (this.#kernel && !this.#kernel.isModuleEnabled(packageId)) {
      throw new SubpluginError('FORBIDDEN', {
        subpluginId: packageId,
        phase: 'activate',
        path: 'disabled',
        message: `Dynamic view "${packageId}" is disabled in this workspace`,
      })
    }

    const { manifest, entrySource, assets } = this.#readVerifiedSlot(packageId)
    const storedApproval = this.#approvals.get(packageId)
    const approval: DynamicApproval | undefined =
      options.approval ??
      (storedApproval &&
      storedApproval.version === manifest.version &&
      storedApproval.sha256 === manifest.sha256
        ? {
            id: storedApproval.id,
            issuer: storedApproval.issuer,
            version: storedApproval.version,
            sha256: storedApproval.sha256,
            allow: storedApproval.allow,
            allowOutputTypes: storedApproval.allowOutputTypes,
          }
        : undefined)

    if (!approval) {
      throw new DynamicPackageError(
        'UNAPPROVED_VIEW',
        `No valid host approval found for "${packageId}@${manifest.version}"`,
        { packageId, preserveExisting: true },
      )
    }

    if (this.#kernel) {
      this.#syncEntryToKernel(this.#kernel, manifest)
      await this.#kernel.ensureModuleActivated(packageId, options.trigger ?? `view:${packageId}`)
    }

    const session = await this.#bridge.openSession({
      manifest,
      source: entrySource,
      assets,
      approval,
      hostApiVersion: this.#hostApiVersion,
      selectionTitle: options.selectionTitle,
      selectionItems: options.selectionItems,
      onRender: options.onRender,
      onSelection: options.onSelection,
      onEditProposal: options.onEditProposal,
      onProposal: options.onProposal,
      onNotify: options.onNotify,
      observeTask: options.observeTask,
      onGuestTask: options.onGuestTask,
      onError: options.onError,
    })

    const handle: MountedDynamicViewHandle = Object.freeze({
      viewId: manifest.id,
      version: manifest.version,
      sha256: manifest.sha256,
      entrySource,
      manifest,
      session,
      dispose: () => {
        this.unmountView(packageId)
      },
    })
    this.#activeHandles.set(packageId, handle)
    return handle
  }

  unmountView(packageId: string): boolean {
    const existing = this.#activeHandles.get(packageId)
    this.#activeHandles.delete(packageId)
    const hadBridge = Boolean(this.#bridge.getSession(packageId))
    this.#bridge.disposeView(packageId)
    if (existing?.session.active) {
      existing.session.dispose()
    }
    return Boolean(existing || hadBridge)
  }

  async setViewEnabled(
    packageId: string,
    enabled: boolean,
    options?: ManagerToggleOptions,
  ): Promise<ManagerToggleResult | void> {
    this.#assertOpen()
    if (!enabled) {
      this.unmountView(packageId)
    } else {
      this.#readVerifiedSlot(packageId)
    }

    if (!this.#kernel) {
      return undefined
    }
    const mgr = this.#kernel.getManagerService()
    if (mgr.getModule(packageId)) {
      return mgr.setModuleEnabled(packageId, enabled, options)
    }
    await this.#kernel.setModuleEnabled(packageId, enabled, options)
    return undefined
  }

  async uninstallView(packageId: string): Promise<DynamicViewUninstallResult> {
    this.#assertOpen()
    const current = this.#gatewayManager.list().find((e) => e.manifest.id === packageId)
    if (!current) {
      throw new DynamicViewHostError('NOT_INSTALLED', `Dynamic view "${packageId}" is not installed`, packageId)
    }

    this.unmountView(packageId)
    if (this.#kernel) {
      if (this.#kernel.isModuleActive(packageId)) {
        await this.#kernel.deactivateModule(packageId).catch(() => {})
      }
    }

    const removePlan = this.#gatewayManager.planRemove([packageId])
    const result = await this.#gatewayManager.apply(removePlan, { confirm: removePlan.id })

    this.#uninstalledInKernel.add(packageId)
    this.#kernel?.getManagerService().removeDynamicSource(packageId)
    this.#approvals.delete(packageId)
    this.#saveApprovals()

    return Object.freeze({
      ok: true,
      action: 'uninstall',
      packageId,
      retained: Object.freeze([...result.retained]),
    })
  }

  verifyInstalled(packageId: string): boolean {
    this.#assertOpen()
    this.#readVerifiedSlot(packageId)
    return true
  }

  recover(): { readonly restored: boolean; readonly retained?: string } {
    this.#assertOpen()
    const result = this.#runtime.recoverLocal(this.#gatewayRoot)
    this.#reopenGatewayManager()
    if (this.#kernel) {
      this.#syncAllInstalledToKernel(this.#kernel)
    }
    return result
  }

  getActiveSession(packageId: string): RestrictedViewSession | undefined {
    return this.#bridge.getSession(packageId)
  }

  getView(packageId: string): InstalledDynamicViewRecord | undefined {
    return this.listViews().find((v) => v.id === packageId)
  }

  listViews(): readonly InstalledDynamicViewRecord[] {
    const out: InstalledDynamicViewRecord[] = []
    for (const entry of this.#gatewayManager.list()) {
      if (entry.manifest.kind !== 'frontend' || entry.manifest.host !== 'unigateway') continue
      const manifestPath = path.join(entry.directory, 'manifest.json')
      if (!fs.existsSync(manifestPath)) continue
      try {
        const manifest = validateDynamicPackageManifest(
          JSON.parse(fs.readFileSync(manifestPath, 'utf8')),
          { hostApiVersion: this.#hostApiVersion, skipHostCompatibilityCheck: true },
        )
        const storedApproval = this.#approvals.get(manifest.id)
        const approval: DynamicApproval =
          storedApproval &&
          storedApproval.version === manifest.version &&
          storedApproval.sha256 === manifest.sha256
            ? {
                id: storedApproval.id,
                issuer: storedApproval.issuer,
                version: storedApproval.version,
                sha256: storedApproval.sha256,
                allow: storedApproval.allow,
                allowOutputTypes: storedApproval.allowOutputTypes,
              }
            : {
                id: manifest.id,
                issuer: manifest.issuer,
                version: manifest.version,
                sha256: manifest.sha256,
                allow: Object.freeze([]),
                allowOutputTypes: Object.freeze([]),
              }

        const regInfo = this.#kernel ? this.#registeredOnKernels.get(this.#kernel)?.get(manifest.id) : undefined
        const enabledInWorkspace = this.#kernel ? this.#kernel.isModuleEnabled(manifest.id) : true
        const pendingHostReload = Boolean(regInfo && regInfo.version !== manifest.version)

        out.push(
          Object.freeze({
            id: manifest.id,
            issuer: manifest.issuer,
            version: manifest.version,
            ...(entry.previous ? { previousVersion: entry.previous.manifest.version } : {}),
            sha256: manifest.sha256,
            directory: entry.directory,
            manifest,
            approval,
            enabledInWorkspace,
            mounted: Boolean(this.#bridge.getSession(manifest.id)?.active),
            pendingHostReload,
            ...(regInfo ? { kernelRegisteredVersion: regInfo.version } : {}),
          }),
        )
      } catch {
        // Ignore non-dynamic or corrupted entry during listing
      }
    }
    return Object.freeze(out)
  }

  getManagerEntry(packageId: string): ManagerModuleEntry | undefined {
    return this.#kernel?.getManagerService().getModule(packageId)
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    for (const id of [...this.#activeHandles.keys()]) {
      this.unmountView(id)
    }
    this.#bridge.disposeAll()
    if (this.#kernel && ACTIVE_MANAGER_BY_KERNEL.get(this.#kernel) === this) {
      ACTIVE_MANAGER_BY_KERNEL.delete(this.#kernel)
    }
    try {
      this.#gatewayManager.close()
    } catch {
      // ignore close errors
    }
  }
}

export function getDynamicErrorCode(err: unknown): string {
  return getErrorCode(err)
}

export { sha256Hex }
