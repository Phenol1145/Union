import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { CoexistenceWarning, VscodeExtensionLike, VscodeMemento } from './types.js'

const DISABLED_MODULES_KEY = 'union.host.disabledModules'

const LEGACY_EXTENSION_ALIASES: Readonly<Record<string, string>> = {
  'union.unimaterials': 'unistorage',
  'union.unidoc': 'unioffice',
  'union.unicards': 'unianki',
  'union.unidataset': 'unidata',
}

export function normalizeModuleId(rawId: string): { shortId: string; canonicalId: string } {
  const trimmed = String(rawId ?? '').trim()
  if (!trimmed) {
    throw new Error('moduleId must be a non-empty string')
  }
  const lower = trimmed.toLowerCase()
  if (lower in LEGACY_EXTENSION_ALIASES) {
    const shortId = LEGACY_EXTENSION_ALIASES[lower]
    return { shortId, canonicalId: `union.${shortId}` }
  }
  if (trimmed.startsWith('union.')) {
    const shortId = trimmed.slice('union.'.length)
    return { shortId, canonicalId: trimmed }
  }
  if (trimmed.includes('.')) {
    // Non-builtin/sample ID such as `sample.failing` or `ext.dynamicView`
    return { shortId: trimmed, canonicalId: trimmed }
  }
  return { shortId: trimmed, canonicalId: `union.${trimmed}` }
}

/**
 * #94 (OPEN-6.a) non-destructive coexistence detector:
 * Inspects VS Code's installed extensions via `vscode.extensions.all` without ever
 * uninstalling or modifying other extensions, surfacing legacy `union.<module>` or
 * `union.unimaterials` alias collisions.
 */
export function detectCoexistingLegacyExtensions(
  extensions: readonly VscodeExtensionLike[],
  knownModuleIds: readonly string[],
  selfExtensionId = 'union.union',
): readonly CoexistenceWarning[] {
  const knownSet = new Set(knownModuleIds.map((id) => normalizeModuleId(id).shortId))
  const warnings: CoexistenceWarning[] = []

  for (const ext of extensions) {
    const idLower = String(ext.id ?? '').toLowerCase()
    if (!idLower || idLower === selfExtensionId.toLowerCase()) continue

    let shortId: string | null = null
    if (Object.hasOwn(LEGACY_EXTENSION_ALIASES, idLower)) {
      shortId = LEGACY_EXTENSION_ALIASES[idLower]
    } else if (idLower.startsWith('union.')) {
      const candidate = idLower.slice('union.'.length)
      if (knownSet.has(candidate)) {
        shortId = candidate
      }
    }

    if (!shortId) continue

    const canonicalId = `union.${shortId}`
    warnings.push(
      Object.freeze({
        extensionId: ext.id,
        canonicalId,
        moduleId: shortId,
        isActive: Boolean(ext.isActive),
        version: String(ext.packageJSON?.version ?? 'unknown'),
        reason:
          `Legacy extension "${ext.id}" is co-installed alongside ${selfExtensionId}. ` +
          `Single-host will NOT silently uninstall it; disable "${ext.id}" or reload to avoid duplicate editors/listeners.`,
      }),
    )
  }

  return Object.freeze(warnings)
}

/**
 * #94 + #80 per-workspace module enable/disable state store.
 * Persists choices in VS Code `workspaceState` so Workspace A and Workspace B never bleed into each other,
 * while optionally seeding initial choices from `User/globalStorage/union.union/module-choices.json`.
 */
export class WorkspaceModuleStateStore {
  readonly #workspaceState: VscodeMemento
  readonly #disabled = new Set<string>()

  constructor(options: {
    readonly workspaceState: VscodeMemento
    readonly globalStoragePath?: string
  }) {
    this.#workspaceState = options.workspaceState

    const persisted = this.#workspaceState.get<unknown>(DISABLED_MODULES_KEY)
    if (Array.isArray(persisted)) {
      for (const item of persisted) {
        if (typeof item === 'string' && item.trim()) {
          this.#disabled.add(normalizeModuleId(item).shortId)
        }
      }
    } else if (options.globalStoragePath) {
      const choicesPath = path.join(options.globalStoragePath, 'module-choices.json')
      if (fs.existsSync(choicesPath)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(choicesPath, 'utf8')) as {
            disabledModules?: unknown
          }
          if (Array.isArray(parsed?.disabledModules)) {
            for (const item of parsed.disabledModules) {
              if (typeof item === 'string' && item.trim()) {
                this.#disabled.add(normalizeModuleId(item).shortId)
              }
            }
          }
        } catch {
          // Ignore malformed migration hint; keep workspace clean.
        }
      }
    }
  }

  isDisabled(moduleId: string): boolean {
    const { shortId } = normalizeModuleId(moduleId)
    return this.#disabled.has(shortId)
  }

  getDisabledModules(): readonly string[] {
    return Object.freeze([...this.#disabled].sort())
  }

  async setDisabled(moduleId: string, disabled: boolean): Promise<void> {
    const { shortId } = normalizeModuleId(moduleId)
    if (disabled) {
      this.#disabled.add(shortId)
    } else {
      this.#disabled.delete(shortId)
    }
    await this.#workspaceState.update(DISABLED_MODULES_KEY, [...this.#disabled].sort())
  }

  async syncContextKeys(
    executeCommand: <T = unknown>(commandId: string, ...args: unknown[]) => Promise<T>,
    moduleIds: readonly string[],
  ): Promise<void> {
    for (const id of moduleIds) {
      const { shortId } = normalizeModuleId(id)
      const disabled = this.#disabled.has(shortId)
      await executeCommand('setContext', `union.module.${shortId}.disabled`, disabled)
    }
  }
}

/**
 * #95 (OPEN-6.b) per-(user, workspace, module) isolated state & zero-startup-probe guard.
 */
export class IsolatedSubpluginStateRouter {
  readonly #workspaceState: VscodeMemento
  readonly #globalState: VscodeMemento
  #startupSecretProbeCount = 0

  constructor(options: {
    readonly workspaceState: VscodeMemento
    readonly globalState: VscodeMemento
  }) {
    this.#workspaceState = options.workspaceState
    this.#globalState = options.globalState
  }

  get startupSecretProbeCount(): number {
    return this.#startupSecretProbeCount
  }

  computeScopeDigest(scope: {
    readonly userId: string
    readonly workspaceId: string
    readonly moduleId: string
  }): string {
    const userId = scope.userId.trim()
    const workspaceId = scope.workspaceId.trim()
    const moduleId = normalizeModuleId(scope.moduleId).shortId
    if (!userId || !workspaceId || !moduleId) {
      throw new Error('Isolated scope requires non-empty userId, workspaceId, and moduleId')
    }
    return createHash('sha256')
      .update(JSON.stringify([userId, workspaceId, moduleId]))
      .digest('hex')
  }

  bindModuleState(scope: {
    readonly userId: string
    readonly workspaceId: string
    readonly moduleId: string
  }): {
    readonly scopeDigest: string
    getWorkspaceValue<T>(key: string, defaultValue?: T): T
    setWorkspaceValue(key: string, value: unknown): Promise<void>
    getGlobalValue<T>(key: string, defaultValue?: T): T
    setGlobalValue(key: string, value: unknown): Promise<void>
  } {
    const scopeDigest = this.computeScopeDigest(scope)
    const makeKey = (rawKey: string): string => {
      const clean = String(rawKey ?? '').trim()
      if (!clean || clean.includes('\0') || clean.includes('..')) {
        throw new Error(`Invalid isolated state key: ${rawKey}`)
      }
      return `union.isolated.${scopeDigest}.${clean}`
    }

    return Object.freeze({
      scopeDigest,
      getWorkspaceValue: <T>(key: string, defaultValue?: T): T =>
        this.#workspaceState.get<T>(makeKey(key), defaultValue),
      setWorkspaceValue: async (key: string, value: unknown): Promise<void> => {
        await this.#workspaceState.update(makeKey(key), value)
      },
      getGlobalValue: <T>(key: string, defaultValue?: T): T =>
        this.#globalState.get<T>(makeKey(key), defaultValue),
      setGlobalValue: async (key: string, value: unknown): Promise<void> => {
        await this.#globalState.update(makeKey(key), value)
      },
    })
  }
}
