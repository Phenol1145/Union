import { randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { SubpluginApi } from '@uni/subplugin-sdk'
import {
  addIdentityFragment,
  composeIdentityPrompt,
  createIdentity,
  DEFAULT_FRAGMENT_ORDER,
  listIdentities,
  slugifyIdentityId,
  updateIdentityMeta,
  type ComposedPromptResult,
  type IdentityFragment,
  type IdentityRecord,
  type IdentityRootSource,
} from '../../../vscode-uniidentity/src/identityStore'
import { buildIdentityStudioHtml } from '../../../vscode-uniidentity/src/studioHtml'
import {
  assertNoForbiddenAdminOrSecretInput,
  BatchAgentsError,
  GrantLedger,
  SecretProbeGate,
  type AgentExecutionPermission,
  type AuthorizationGrant,
  type DelegationToken,
} from '../../../vscode-uniagents/src/singleHostSecurity'
import type {
  ManifestModuleRegistryEntry,
  VscodeDisposable,
  VscodeWebviewPanelLike,
} from '../host/types.js'

export const moduleId = 'uniidentity'
export const canonicalId = 'union.uniidentity'
export const STUDIO_VIEW_TYPE = 'uniidentity.studio'

interface VscodeUiHostFacade {
  getModuleMetadata(moduleId: string): {
    readonly registry: ManifestModuleRegistryEntry
    readonly viewTypes: Readonly<Record<string, 'tree' | 'webview'>>
  }
  openSkeletonPanel(opts: {
    readonly moduleId: string
    readonly viewType: string
    readonly title: string
    readonly html: string
  }): VscodeWebviewPanelLike
  showNotification(message: string): Promise<void>
}

interface ContextBusFacade {
  getActiveWorkspace(): { readonly workspaceId: string; readonly workspaceRoot?: string } | undefined
  subscribeWorkspace(moduleId: string, fn: (ws: { readonly workspaceId: string; readonly workspaceRoot?: string }) => void): { dispose(): void }
}

interface CapabilitiesFacade {
  getModule(moduleId: string): { readonly id: string; readonly state: string } | undefined
  discoverModules(filter?: { readonly state?: string }): readonly { readonly id: string; readonly state: string }[]
}

interface CommandsFacade {
  registerCommand(input: {
    readonly id: string
    readonly ownerModuleId: string
    readonly requiredCapability?: string
    readonly handler: (...args: unknown[]) => unknown | Promise<unknown>
  }): { dispose(): void }
}

interface SelectionFacade {
  emitSelection(input: {
    readonly moduleId: string
    readonly kind: string
    readonly itemIds: readonly string[]
    readonly primaryId?: string
    readonly metadata?: Readonly<Record<string, unknown>>
  }): void
}

interface SessionBridgeFacade {
  openSession(input: { readonly moduleId: string; readonly workspaceId: string }): unknown
  revokeModuleSession?(moduleId: string, workspaceId: string, userId?: string, reason?: string): boolean
}

interface SyntheticIdentityEntry {
  readonly id: string
  readonly workspaceId: string
  readonly dir: string
  readonly sourceLabel: string
  readonly name: string
  readonly description: string
  readonly tags: readonly string[]
  readonly order: readonly string[]
  readonly enabledFiles: Record<string, boolean>
  readonly contents: Record<string, string>
  readonly updatedAt: string
}

function getVscodeApi(): typeof import('vscode') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('vscode') as typeof import('vscode')
  } catch {
    return null
  }
}

function buildEffectiveOrder(order: readonly string[], filenames: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const fileSet = new Set(filenames)
  for (const name of order) {
    if (fileSet.has(name) && !seen.has(name)) {
      seen.add(name)
      out.push(name)
    }
  }
  for (const name of DEFAULT_FRAGMENT_ORDER) {
    if (fileSet.has(name) && !seen.has(name)) {
      seen.add(name)
      out.push(name)
    }
  }
  for (const name of [...filenames].sort((a, b) => a.localeCompare(b))) {
    if (!seen.has(name)) {
      seen.add(name)
      out.push(name)
    }
  }
  return out
}

export async function setup(api: SubpluginApi): Promise<void> {
  const ui = api.hostService<VscodeUiHostFacade>('union.vscodeUi')
  const bus = api.hostService<ContextBusFacade>('union.contextBus')
  const capabilities = api.hostService<CapabilitiesFacade>('union.capabilities')
  const commands = api.hostService<CommandsFacade>('union.commands')
  const selection = api.hostService<SelectionFacade>('union.selection')
  const vscodeApi = getVscodeApi()
  ui.getModuleMetadata(moduleId)

  const initialWs = bus.getActiveWorkspace()
  let activeWorkspaceId = initialWs?.workspaceId || 'empty-window'
  let activeWorkspaceRoot = initialWs?.workspaceRoot

  const ledger = new GrantLedger({ workspaceId: activeWorkspaceId })
  const secretGate = new SecretProbeGate()

  const syncSessionBridge = (wsId: string): void => {
    try {
      const bridge = api.hostService<SessionBridgeFacade>('union.sessionBridge')
      bridge.openSession({ moduleId, workspaceId: wsId })
    } catch {
      // Gateway bridge optional in pure unit contexts.
    }
  }
  syncSessionBridge(activeWorkspaceId)

  const syntheticByWs = new Map<string, Map<string, SyntheticIdentityEntry>>()
  const mountedRootsByWs = new Map<string, IdentityRootSource[]>()
  const selectedIdByWs = new Map<string, string | null>()
  const openPanels = new Set<VscodeWebviewPanelLike>()
  const disposables: VscodeDisposable[] = []

  const ensureWorkspaceSeeded = (wsId: string): Map<string, SyntheticIdentityEntry> => {
    let map = syntheticByWs.get(wsId)
    if (map) return map
    map = new Map<string, SyntheticIdentityEntry>()
    const now = new Date(ledger.now()).toISOString()
    const seeds: Array<{ id: string; name: string; description: string; tags: string[]; contents: Record<string, string> }> = [
      {
        id: 'synth-architect',
        name: 'Synthesis Architect',
        description: 'Synthetic architect persona (presentation-only; grants zero tool permissions)',
        tags: ['synthetic', 'architecture'],
        contents: {
          'SYSTEM.md': '# SYSTEM\n\nVerify assumptions and keep outputs deterministic.',
          'SOUL.md': '# SOUL\n\nCalm, concise engineering tone.',
          'WORLD.md': `# WORLD\n\nWorkspace scope: ${wsId}`,
        },
      },
      {
        id: 'synth-reviewer',
        name: 'Verification Auditor',
        description: 'Synthetic auditor persona (presentation-only; grants zero tool permissions)',
        tags: ['synthetic', 'audit'],
        contents: {
          'SYSTEM.md': '# SYSTEM\n\nAudit permissions, revocation, and redaction boundaries.',
          'SOUL.md': '# SOUL\n\nZero-trust verification posture.',
          'WORLD.md': `# WORLD\n\nIsolated workspace: ${wsId}`,
        },
      },
    ]
    for (const seed of seeds) {
      map.set(seed.id, {
        id: seed.id,
        workspaceId: wsId,
        dir: `virtual://${wsId}/identities/${seed.id}`,
        sourceLabel: 'Synthetic',
        name: seed.name,
        description: seed.description,
        tags: seed.tags,
        order: [...DEFAULT_FRAGMENT_ORDER],
        enabledFiles: { 'SYSTEM.md': true, 'SOUL.md': true, 'WORLD.md': true },
        contents: seed.contents,
        updatedAt: now,
      })
    }
    syntheticByWs.set(wsId, map)
    return map
  }

  const toRecord = (entry: SyntheticIdentityEntry): IdentityRecord => {
    const cleanName = ledger.sanitizeText(entry.name)
    const cleanDesc = ledger.sanitizeText(entry.description)
    const files: IdentityFragment[] = entry.order.map((filename, idx) => {
      const content = ledger.sanitizeText(entry.contents[filename] ?? '')
      return {
        filename,
        absPath: `${entry.dir}/${filename}`,
        enabled: entry.enabledFiles[filename] !== false,
        orderIndex: idx,
        content,
        charCount: content.length,
      }
    })
    return {
      id: entry.id,
      dir: entry.dir,
      sourceLabel: entry.sourceLabel,
      meta: {
        id: entry.id,
        name: cleanName,
        description: cleanDesc,
        order: [...entry.order],
        enabledFiles: { ...entry.enabledFiles },
        tags: [...entry.tags],
        updatedAt: entry.updatedAt,
      },
      files,
    }
  }

  const getDiskRootsForWorkspace = (wsId: string, wsRoot?: string): IdentityRootSource[] => {
    const roots: IdentityRootSource[] = []
    const configuredOverride = vscodeApi?.workspace
      ?.getConfiguration?.('uniidentity')
      ?.get<string>('rootOverride')
      ?.trim()
    if (configuredOverride && fs.existsSync(configuredOverride)) {
      roots.push({ absPath: path.resolve(configuredOverride), label: 'Override' })
    } else if (wsRoot && wsId !== 'empty-window') {
      const candidate = path.join(wsRoot, 'Materials', 'Identities')
      if (fs.existsSync(candidate)) {
        roots.push({ absPath: candidate, label: 'Workspace' })
      }
    }
    for (const m of mountedRootsByWs.get(wsId) ?? []) {
      if (fs.existsSync(m.absPath)) {
        roots.push(m)
      }
    }
    return roots
  }

  const listAllIdentities = (wsId = activeWorkspaceId): IdentityRecord[] => {
    const synthetic = [...ensureWorkspaceSeeded(wsId).values()].map(toRecord)
    const diskRoots = getDiskRootsForWorkspace(wsId, wsId === activeWorkspaceId ? activeWorkspaceRoot : undefined)
    const disk = diskRoots.length > 0 ? listIdentities(diskRoots) : []
    const byId = new Map<string, IdentityRecord>()
    for (const rec of synthetic) byId.set(rec.id, rec)
    for (const rec of disk) {
      byId.set(rec.id, {
        ...rec,
        dir: ledger.sanitizeText(rec.dir),
        meta: {
          ...rec.meta,
          name: ledger.sanitizeText(rec.meta.name),
          description: ledger.sanitizeText(rec.meta.description),
        },
        files: rec.files.map((f) => ({
          ...f,
          absPath: ledger.sanitizeText(f.absPath),
          content: ledger.sanitizeText(f.content),
        })),
      })
    }
    return [...byId.values()].sort((a, b) => a.meta.name.localeCompare(b.meta.name))
  }

  const composeForId = (identityId: string, wsId = activeWorkspaceId): ComposedPromptResult & {
    readonly workspaceId: string
    readonly grantedToolPermissions: readonly []
    readonly mcpAuthorized: false
    readonly agentExecutionAuthorized: false
  } => {
    const all = listAllIdentities(wsId)
    const found = all.find((item) => item.id === identityId || item.dir === identityId)
    if (!found) {
      throw new BatchAgentsError('NOT_FOUND', moduleId, `Identity "${identityId}" not found in workspace "${wsId}"`)
    }
    if (!found.dir.startsWith('virtual://') && fs.existsSync(found.dir)) {
      const diskComposed = composeIdentityPrompt(found.dir)
      return {
        ...diskComposed,
        prompt: ledger.sanitizeText(diskComposed.prompt),
        workspaceId: wsId,
        grantedToolPermissions: Object.freeze([]),
        mcpAuthorized: false,
        agentExecutionAuthorized: false,
      }
    }
    const blocks: string[] = []
    const includedFiles: string[] = []
    const sections: Array<{ filename: string; charCount: number; estimatedTokens: number }> = []
    for (const frag of found.files) {
      if (!frag.enabled) continue
      const trimmed = frag.content.trim()
      if (!trimmed) continue
      includedFiles.push(frag.filename)
      blocks.push(`<!-- fragment: ${frag.filename} -->\n${trimmed}`)
      sections.push({
        filename: frag.filename,
        charCount: trimmed.length,
        estimatedTokens: Math.max(1, Math.ceil(trimmed.length / 4)),
      })
    }
    const prompt = blocks.join('\n\n')
    return {
      identityId: found.id,
      identityName: found.meta.name,
      prompt,
      charCount: prompt.length,
      estimatedTokens: prompt ? Math.max(1, Math.ceil(prompt.length / 4)) : 0,
      includedFiles,
      sections,
      workspaceId: wsId,
      grantedToolPermissions: Object.freeze([]),
      mcpAuthorized: false,
      agentExecutionAuthorized: false,
    }
  }

  const selectIdentity = (identityId: string | null, wsId = activeWorkspaceId) => {
    if (identityId === null || identityId === '') {
      selectedIdByWs.set(wsId, null)
      ledger.switchIdentity(null)
      return {
        workspaceId: wsId,
        selectedIdentityId: null,
        grantedToolPermissions: Object.freeze([]),
        mcpAuthorized: false as const,
        agentExecutionAuthorized: false as const,
        authorizationRequiredForExecution: true as const,
      }
    }
    const all = listAllIdentities(wsId)
    const found = all.find((item) => item.id === identityId || item.dir === identityId)
    if (!found) {
      throw new BatchAgentsError('NOT_FOUND', moduleId, `Identity "${identityId}" not found`)
    }
    const prev = selectedIdByWs.get(wsId) ?? null
    selectedIdByWs.set(wsId, found.id)
    if (prev !== found.id) {
      ledger.switchIdentity(found.id)
    }
    selection.emitSelection({
      moduleId,
      kind: 'custom',
      itemIds: [found.id],
      primaryId: found.id,
      metadata: {
        workspaceId: wsId,
        grantedToolPermissions: [],
        mcpAuthorized: false,
        agentExecutionAuthorized: false,
      },
    })
    return {
      workspaceId: wsId,
      selectedIdentityId: found.id,
      identity: found,
      composed: composeForId(found.id, wsId),
      grantedToolPermissions: Object.freeze([]),
      mcpAuthorized: false as const,
      agentExecutionAuthorized: false as const,
      authorizationRequiredForExecution: true as const,
    }
  }

  const createNewIdentityRecord = (input: {
    readonly name: string
    readonly id?: string
    readonly description?: string
    readonly tags?: readonly string[]
    readonly fragments?: Readonly<Record<string, string>>
    readonly rootDir?: string
  }): IdentityRecord => {
    assertNoForbiddenAdminOrSecretInput(input, moduleId, ledger.getCanarySecrets())
    const cleanName = ledger.sanitizeText(String(input.name ?? '').trim())
    if (!cleanName) {
      throw new BatchAgentsError('INVALID_PARAMS', moduleId, 'Identity name must not be empty')
    }
    if (input.rootDir) {
      const created = createIdentity(input.rootDir, {
        name: cleanName,
        id: input.id,
        description: ledger.sanitizeText(input.description ?? ''),
        tags: input.tags ? [...input.tags] : undefined,
      })
      return created
    }
    const map = ensureWorkspaceSeeded(activeWorkspaceId)
    const slug = slugifyIdentityId(input.id || cleanName)
    if (map.has(slug)) {
      throw new BatchAgentsError('CONFLICT', moduleId, `Identity "${slug}" already exists`)
    }
    const rawFragments = input.fragments ?? {
      'SYSTEM.md': `# SYSTEM - ${cleanName}\n\nFollow workspace boundaries.`,
      'SOUL.md': `# SOUL - ${cleanName}\n\nDirect and verifiable engineering tone.`,
      'WORLD.md': `# WORLD - ${cleanName}\n\nWorkspace: ${activeWorkspaceId}`,
    }
    const sanitizedContents: Record<string, string> = {}
    for (const [k, v] of Object.entries(rawFragments)) {
      sanitizedContents[k] = ledger.sanitizeText(v, )
    }
    const order = buildEffectiveOrder([...DEFAULT_FRAGMENT_ORDER], Object.keys(sanitizedContents))
    const enabledFiles: Record<string, boolean> = {}
    for (const f of order) enabledFiles[f] = true
    const entry: SyntheticIdentityEntry = {
      id: slug,
      workspaceId: activeWorkspaceId,
      dir: `virtual://${activeWorkspaceId}/identities/${slug}`,
      sourceLabel: 'Synthetic',
      name: cleanName,
      description: ledger.sanitizeText(input.description ?? ''),
      tags: (input.tags ?? []).map((t) => ledger.sanitizeText(t)).filter(Boolean),
      order,
      enabledFiles,
      contents: sanitizedContents,
      updatedAt: new Date(ledger.now()).toISOString(),
    }
    map.set(slug, entry)
    return toRecord(entry)
  }

  const updateIdentityEntryMeta = (
    identityIdOrDir: string,
    patch: {
      readonly name?: string
      readonly description?: string
      readonly order?: readonly string[]
      readonly enabledFiles?: Readonly<Record<string, boolean>>
    },
  ): IdentityRecord => {
    const map = ensureWorkspaceSeeded(activeWorkspaceId)
    const found = [...map.values()].find((e) => e.id === identityIdOrDir || e.dir === identityIdOrDir)
    if (!found) {
      if (!identityIdOrDir.startsWith('virtual://') && fs.existsSync(identityIdOrDir)) {
        return updateIdentityMeta(identityIdOrDir, {
          ...(patch.name ? { name: ledger.sanitizeText(patch.name) } : {}),
          ...(patch.description !== undefined ? { description: ledger.sanitizeText(patch.description) } : {}),
          ...(patch.order ? { order: [...patch.order] } : {}),
          ...(patch.enabledFiles ? { enabledFiles: { ...patch.enabledFiles } } : {}),
        })
      }
      throw new BatchAgentsError('NOT_FOUND', moduleId, `Identity "${identityIdOrDir}" not found`)
    }
    const nextOrder = buildEffectiveOrder(patch.order ?? found.order, Object.keys(found.contents))
    const nextEnabled: Record<string, boolean> = { ...found.enabledFiles }
    for (const [k, v] of Object.entries(patch.enabledFiles ?? {})) {
      nextEnabled[k] = Boolean(v)
    }
    const nextEntry: SyntheticIdentityEntry = {
      ...found,
      name: patch.name ? ledger.sanitizeText(patch.name) : found.name,
      description: patch.description !== undefined ? ledger.sanitizeText(patch.description) : found.description,
      order: nextOrder,
      enabledFiles: nextEnabled,
      updatedAt: new Date(ledger.now()).toISOString(),
    }
    map.set(found.id, nextEntry)
    return toRecord(nextEntry)
  }

  const getPublicState = () => {
    const identities = listAllIdentities(activeWorkspaceId)
    const selectedId = selectedIdByWs.get(activeWorkspaceId) ?? null
    return ledger.sanitizeValue({
      moduleId,
      canonicalId: api.id,
      workspaceId: activeWorkspaceId,
      selectedIdentityId: selectedId,
      startupSecretProbeCount: secretGate.startupProbeCount,
      blockedSecretProbeCount: secretGate.blockedProbeCount,
      unistorageState: capabilities.getModule('union.unistorage')?.state ?? 'absent',
      identities,
      activeGrants: ledger.listGrants(activeWorkspaceId).filter((g) => g.revokedAt === null),
      auditLogs: ledger.getAuditLogs(50),
      permissionNotice:
        'Selecting or composing an Identity never grants tool, agent, or MCP execution permissions.',
    })
  }

  const openStudioPanel = (initialDir?: string): VscodeWebviewPanelLike => {
    const nonce = randomBytes(16).toString('base64')
    const panel = ui.openSkeletonPanel({
      moduleId,
      viewType: STUDIO_VIEW_TYPE,
      title: 'UniIdentity Studio',
      html: '',
    })
    panel.webview.options = { enableScripts: true }
    const listener = panel.webview.onDidReceiveMessage?.((rawMsg: unknown) => {
      const msg = (rawMsg && typeof rawMsg === 'object' ? rawMsg : {}) as Record<string, unknown>
      const type = typeof msg.type === 'string' ? msg.type : ''
      if (type === 'ready' || type === 'refresh') {
        void panel.webview.postMessage?.({
          type: 'state',
          identities: listAllIdentities(activeWorkspaceId),
          selectedDir: initialDir || selectedIdByWs.get(activeWorkspaceId) || '',
          status: {
            rootPath: activeWorkspaceRoot ? '<workspace>' : 'virtual://identities',
            gatewayOnline: false,
            startupSecretProbeCount: secretGate.startupProbeCount,
          },
        })
      } else if (type === 'selectIdentity' && typeof msg.dir === 'string') {
        const res = selectIdentity(msg.dir)
        void panel.webview.postMessage?.({
          type: 'state',
          identities: listAllIdentities(activeWorkspaceId),
          selectedDir: res.selectedIdentityId ?? '',
          composed: res.composed,
        })
      } else if (type === 'toggleFragment' && typeof msg.dir === 'string' && typeof msg.filename === 'string') {
        const updated = updateIdentityEntryMeta(msg.dir, {
          enabledFiles: { [msg.filename]: Boolean(msg.enabled) },
        })
        void panel.webview.postMessage?.({
          type: 'state',
          identities: listAllIdentities(activeWorkspaceId),
          selectedDir: updated.id,
        })
      }
    })
    if (listener) disposables.push(listener)
    panel.webview.html = buildIdentityStudioHtml(nonce, 'vscode-webview://uniidentity')
    openPanels.add(panel)
    panel.onDidDispose(() => {
      openPanels.delete(panel)
      listener?.dispose()
    })
    return panel
  }

  disposables.push(
    bus.subscribeWorkspace(api.id, (ws) => {
      const nextWs = ws.workspaceId || 'empty-window'
      if (nextWs !== activeWorkspaceId) {
        try {
          const bridge = api.hostService<SessionBridgeFacade>('union.sessionBridge')
          bridge.revokeModuleSession?.(moduleId, activeWorkspaceId, 'local-user', 'Workspace switched')
        } catch {
          // ignore
        }
        activeWorkspaceId = nextWs
        activeWorkspaceRoot = ws.workspaceRoot
        ledger.switchWorkspace(nextWs)
        syncSessionBridge(nextWs)
      }
    }),
  )

  // Runtime commands exposed to sibling builtin modules via union.commands (cleaned up automatically on disable)
  const runtimeCmds: Array<[string, (...args: unknown[]) => unknown]> = [
    ['uniidentity.runtime.getState', () => getPublicState()],
    ['uniidentity.runtime.selectIdentity', (id?: unknown) => selectIdentity(id == null ? null : String(id))],
    ['uniidentity.runtime.composePrompt', (id?: unknown) => composeForId(String(id ?? selectedIdByWs.get(activeWorkspaceId) ?? ''))],
    [
      'uniidentity.runtime.authorize',
      (rawInput?: unknown): AuthorizationGrant => {
        const input = (rawInput && typeof rawInput === 'object' ? rawInput : {}) as Record<string, unknown>
        const targetIdentity =
          typeof input.identityId === 'string' && input.identityId.trim()
            ? input.identityId.trim()
            : selectedIdByWs.get(activeWorkspaceId) || 'synth-architect'
        return ledger.issueGrant({
          ...input,
          workspaceId: typeof input.workspaceId === 'string' ? input.workspaceId : activeWorkspaceId,
          identityId: targetIdentity,
          explicitUserConsent: input.explicitUserConsent === true,
          userCancelled: input.userCancelled === true,
          permissions: Array.isArray(input.permissions)
            ? (input.permissions as AgentExecutionPermission[])
            : [],
        })
      },
    ],
    [
      'uniidentity.runtime.verifyGrant',
      (rawOpts?: unknown): AuthorizationGrant => {
        const opts = (rawOpts && typeof rawOpts === 'object' ? rawOpts : {}) as {
          readonly grantId?: string | null
          readonly moduleId?: string
          readonly workspaceId?: string
          readonly identityId?: string
          readonly sessionId?: string
          readonly requiredPermission?: AgentExecutionPermission
          readonly skillId?: string
          readonly mcpNamespace?: string
          readonly mcpToolName?: string
        }
        return ledger.verifyGrant({
          grantId: opts.grantId,
          moduleId: opts.moduleId ?? 'uniagents',
          workspaceId: opts.workspaceId,
          identityId: opts.identityId,
          sessionId: opts.sessionId,
          requiredPermission: opts.requiredPermission ?? 'agent.dispatch',
          skillId: opts.skillId,
          mcpNamespace: opts.mcpNamespace,
          mcpToolName: opts.mcpToolName,
        })
      },
    ],
    [
      'uniidentity.runtime.revokeGrant',
      (grantId?: unknown, reason?: unknown) =>
        ledger.revokeGrant(String(grantId ?? ''), typeof reason === 'string' ? reason : undefined),
    ],
    [
      'uniidentity.runtime.revokeAll',
      (reason?: unknown) => ledger.revokeAll(typeof reason === 'string' ? reason : undefined),
    ],
    [
      'uniidentity.runtime.issueDelegation',
      (rawInput?: unknown): DelegationToken => {
        const input = (rawInput && typeof rawInput === 'object' ? rawInput : {}) as Record<string, unknown>
        return ledger.issueDelegation({
          ...input,
          grantId: String(input.grantId ?? ''),
          issuerModuleId: String(input.issuerModuleId ?? 'uniagents'),
          targetModuleId: String(input.targetModuleId ?? 'unimcp'),
          permissions: Array.isArray(input.permissions)
            ? (input.permissions as AgentExecutionPermission[])
            : [],
        })
      },
    ],
    [
      'uniidentity.runtime.consumeDelegation',
      (tokenId?: unknown, rawOpts?: unknown): DelegationToken => {
        const opts = (rawOpts && typeof rawOpts === 'object' ? rawOpts : {}) as {
          readonly targetModuleId?: string
          readonly requiredPermission?: AgentExecutionPermission
          readonly workspaceId?: string
          readonly mcpNamespace?: string
          readonly mcpToolName?: string
          readonly skillId?: string
          readonly singleUse?: boolean
        }
        return ledger.consumeDelegation(String(tokenId ?? ''), {
          targetModuleId: opts.targetModuleId ?? 'unimcp',
          requiredPermission: opts.requiredPermission ?? 'mcp.read',
          workspaceId: opts.workspaceId,
          mcpNamespace: opts.mcpNamespace,
          mcpToolName: opts.mcpToolName,
          skillId: opts.skillId,
          singleUse: opts.singleUse,
        })
      },
    ],
  ]

  let runtimeCmdsRegistered = false
  const ensureRuntimeCmds = (): void => {
    if (runtimeCmdsRegistered) return
    if (capabilities.getModule(api.id)?.state !== 'active') return
    runtimeCmdsRegistered = true
    for (const [cmdId, handler] of runtimeCmds) {
      disposables.push(
        commands.registerCommand({
          id: cmdId,
          ownerModuleId: api.id,
          requiredCapability: 'service.export',
          handler,
        }),
      )
    }
  }

  let disposed = false
  void (async () => {
    for (let i = 0; i < 8 && !disposed && !runtimeCmdsRegistered; i += 1) {
      await Promise.resolve()
      ensureRuntimeCmds()
    }
  })()

  api.onDispose(() => {
    disposed = true
    ledger.revokeAll('UniIdentity deactivated')
    for (const panel of openPanels) {
      try {
        panel.dispose()
      } catch {
        // ignore
      }
    }
    openPanels.clear()
    for (const d of disposables.splice(0).reverse()) {
      try {
        d.dispose()
      } catch {
        // ignore
      }
    }
  })

  // Declared VS Code commands
  api.registerContribution('command', 'uniidentity.newIdentity', async (arg?: unknown) => {
    ensureRuntimeCmds()
    if (arg && typeof arg === 'object' && 'name' in arg) {
      const created = createNewIdentityRecord(arg as { name: string; description?: string })
      return { ok: true, moduleId, canonicalId: api.id, commandId: 'uniidentity.newIdentity', identity: created }
    }
    if (vscodeApi?.window?.showInputBox) {
      const name = await vscodeApi.window.showInputBox({
        prompt: 'Enter a display name for the new Identity',
        placeHolder: 'Senior Architect',
      })
      if (!name || !name.trim()) return { ok: false, cancelled: true, moduleId, commandId: 'uniidentity.newIdentity' }
      const created = createNewIdentityRecord({ name: name.trim() })
      return { ok: true, moduleId, canonicalId: api.id, commandId: 'uniidentity.newIdentity', identity: created }
    }
    const created = createNewIdentityRecord({ name: `identity-${Date.now().toString(36)}` })
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'uniidentity.newIdentity', identity: created }
  })

  api.registerContribution('command', 'uniidentity.openStudio', async (arg?: unknown) => {
    ensureRuntimeCmds()
    const initialDir =
      arg && typeof arg === 'object' && 'dir' in arg ? String((arg as { dir?: unknown }).dir ?? '') : undefined
    openStudioPanel(initialDir)
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'uniidentity.openStudio',
      state: getPublicState(),
    }
  })

  api.registerContribution('command', 'uniidentity.mountFolder', async (arg?: unknown) => {
    ensureRuntimeCmds()
    const unistorageState = capabilities.getModule('union.unistorage')?.state ?? 'absent'
    const folderPath =
      arg && typeof arg === 'object' && 'absPath' in arg
        ? String((arg as { absPath?: unknown }).absPath ?? '').trim()
        : typeof arg === 'string'
          ? arg.trim()
          : ''
    if (!folderPath) {
      return {
        ok: false,
        reason: 'NO_FOLDER_SELECTED',
        unistorageAvailable: unistorageState === 'active',
        unistorageState,
        moduleId,
        commandId: 'uniidentity.mountFolder',
      }
    }
    const resolved = path.resolve(folderPath)
    const label = path.basename(resolved) || 'Mounted Identities'
    const existing = mountedRootsByWs.get(activeWorkspaceId) ?? []
    if (!existing.some((r) => path.resolve(r.absPath) === resolved)) {
      mountedRootsByWs.set(activeWorkspaceId, [...existing, { absPath: resolved, label }])
    }
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'uniidentity.mountFolder',
      unistorageAvailable: unistorageState === 'active',
      unistorageState,
      mountedLabel: label,
      identitiesCount: listAllIdentities(activeWorkspaceId).length,
    }
  })

  api.registerContribution('command', 'uniidentity.refresh', async () => {
    ensureRuntimeCmds()
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'uniidentity.refresh',
      identities: listAllIdentities(activeWorkspaceId),
      startupSecretProbeCount: secretGate.startupProbeCount,
    }
  })

  api.registerContribution('view', 'uniidentity.tree', () => {
    ensureRuntimeCmds()
    const selectedId = selectedIdByWs.get(activeWorkspaceId) ?? null
    return listAllIdentities(activeWorkspaceId).map((rec) => ({
      id: `uniidentity:${rec.id}`,
      label: rec.meta.name,
      description: rec.id === selectedId ? `${rec.sourceLabel} · Active (No Tool Grants)` : rec.sourceLabel,
      tooltip: `${rec.meta.name} (${rec.files.length} fragments) · Explicit authorization required for execution`,
    }))
  })

  api.registerContribution('event', 'uniidentity.session', async (rawAction?: unknown) => {
    ensureRuntimeCmds()
    const req = (rawAction && typeof rawAction === 'object' ? rawAction : { action: 'getState' }) as Record<
      string,
      unknown
    >
    switch (req.action) {
      case 'getState':
        return getPublicState()
      case 'listIdentities':
        return listAllIdentities(typeof req.workspaceId === 'string' ? req.workspaceId : activeWorkspaceId)
      case 'createIdentity':
        return createNewIdentityRecord(req as { name: string; id?: string; description?: string; tags?: string[]; fragments?: Record<string, string>; rootDir?: string })
      case 'updateMeta':
        return updateIdentityEntryMeta(String(req.identityId ?? req.dir ?? ''), req as { name?: string; description?: string; order?: string[]; enabledFiles?: Record<string, boolean> })
      case 'addFragment': {
        const dir = String(req.dir ?? '')
        if (!dir.startsWith('virtual://') && fs.existsSync(dir)) {
          return addIdentityFragment(dir, String(req.filename ?? 'CUSTOM.md'), typeof req.content === 'string' ? req.content : undefined)
        }
        const map = ensureWorkspaceSeeded(activeWorkspaceId)
        const entry = map.get(dir)
        if (!entry) throw new BatchAgentsError('NOT_FOUND', moduleId, `Identity "${dir}" not found`)
        const fname = String(req.filename ?? 'CUSTOM.md')
        const nextContents = { ...entry.contents, [fname]: ledger.sanitizeText(String(req.content ?? '')) }
        const nextOrder = entry.order.includes(fname) ? entry.order : [...entry.order, fname]
        const nextEnabled = { ...entry.enabledFiles, [fname]: true }
        const updated: SyntheticIdentityEntry = { ...entry, contents: nextContents, order: nextOrder, enabledFiles: nextEnabled }
        map.set(entry.id, updated)
        return { identity: toRecord(updated), filename: fname }
      }
      case 'selectIdentity':
        return selectIdentity(req.identityId == null ? null : String(req.identityId))
      case 'switchIdentity':
        return selectIdentity(req.identityId == null ? null : String(req.identityId))
      case 'composePrompt':
        return composeForId(String(req.identityId ?? selectedIdByWs.get(activeWorkspaceId) ?? ''))
      case 'authorize': {
        const targetIdentity =
          typeof req.identityId === 'string' && req.identityId.trim()
            ? req.identityId.trim()
            : selectedIdByWs.get(activeWorkspaceId) || 'synth-architect'
        return ledger.issueGrant({
          ...req,
          workspaceId: typeof req.workspaceId === 'string' ? req.workspaceId : activeWorkspaceId,
          identityId: targetIdentity,
          explicitUserConsent: req.explicitUserConsent === true,
          userCancelled: req.userCancelled === true,
          permissions: Array.isArray(req.permissions) ? (req.permissions as AgentExecutionPermission[]) : [],
        })
      }
      case 'verifyGrant':
        return ledger.verifyGrant({
          grantId: req.grantId == null ? null : String(req.grantId),
          moduleId: typeof req.moduleId === 'string' ? req.moduleId : moduleId,
          workspaceId: typeof req.workspaceId === 'string' ? req.workspaceId : undefined,
          identityId: typeof req.identityId === 'string' ? req.identityId : undefined,
          requiredPermission: (typeof req.requiredPermission === 'string' ? req.requiredPermission : 'agent.dispatch') as AgentExecutionPermission,
        })
      case 'revokeGrant':
        return ledger.revokeGrant(String(req.grantId ?? ''), typeof req.reason === 'string' ? req.reason : undefined)
      case 'revokeAll':
        return ledger.revokeAll(typeof req.reason === 'string' ? req.reason : undefined)
      case 'issueDelegation':
        return ledger.issueDelegation({
          ...req,
          grantId: String(req.grantId ?? ''),
          issuerModuleId: typeof req.issuerModuleId === 'string' ? req.issuerModuleId : 'uniagents',
          targetModuleId: typeof req.targetModuleId === 'string' ? req.targetModuleId : 'unimcp',
          permissions: Array.isArray(req.permissions) ? (req.permissions as AgentExecutionPermission[]) : [],
        })
      case 'consumeDelegation':
        return ledger.consumeDelegation(String(req.tokenId ?? ''), {
          targetModuleId: typeof req.targetModuleId === 'string' ? req.targetModuleId : 'unimcp',
          requiredPermission: (typeof req.requiredPermission === 'string' ? req.requiredPermission : 'mcp.read') as AgentExecutionPermission,
          workspaceId: typeof req.workspaceId === 'string' ? req.workspaceId : undefined,
          singleUse: req.singleUse !== false,
        })
      case 'registerCanary':
        ledger.registerCanary(String(req.value ?? ''), req.kind === 'path' ? 'path' : 'secret')
        return { ok: true }
      case 'probeStartupGuard':
        return secretGate.blockPassiveProbe(moduleId, String(req.source ?? 'startup'))
      case 'getDiagnostics':
        return ledger.sanitizeValue({
          moduleId,
          workspaceId: activeWorkspaceId,
          startupSecretProbeCount: secretGate.startupProbeCount,
          blockedSecretProbeCount: secretGate.blockedProbeCount,
          auditLogs: ledger.getAuditLogs(100),
          activeGrants: ledger.listGrants(activeWorkspaceId),
        })
      default:
        return getPublicState()
    }
  })
}
