import { randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { SubpluginApi } from '@uni/subplugin-sdk'
import {
  createSkillScaffold,
  discoverSkills,
  parseSkillFrontmatter,
  slugifySkillName,
  type SkillRecord,
  type SkillRootSource,
} from '../../../vscode-uniskills/src/skillsStore'
import { buildSkillsBrowserHtml } from '../../../vscode-uniskills/src/browserHtml'
import {
  assertNoForbiddenAdminOrSecretInput,
  BatchAgentsError,
  sanitizeBatchData,
  sanitizeBatchText,
  SecretProbeGate,
} from '../../../vscode-uniagents/src/singleHostSecurity'
import type {
  ManifestModuleRegistryEntry,
  VscodeDisposable,
  VscodeWebviewPanelLike,
} from '../host/types.js'

export const moduleId = 'uniskills'
export const canonicalId = 'union.uniskills'
export const BROWSER_VIEW_TYPE = 'uniskills.browser'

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
}

interface CommandsFacade {
  registerCommand(input: {
    readonly id: string
    readonly ownerModuleId: string
    readonly requiredCapability?: string
    readonly handler: (...args: unknown[]) => unknown | Promise<unknown>
  }): { dispose(): void }
  forwardCommand<T = unknown>(
    callerModuleId: string,
    commandId: string,
    args?: readonly unknown[],
  ): Promise<{ readonly ok: boolean; readonly value?: T; readonly error?: Error & { code?: string } }>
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

export interface ManagedSkillEntry {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly version: string
  readonly tags: readonly string[]
  readonly requiredExtensions: readonly string[]
  readonly skillDir: string
  readonly skillFile: string
  readonly sourceLabel: string
  readonly body: string
  readonly orderIndex: number
  readonly workspaceId: string
  readonly executionAuthorized: false
}

function getVscodeApi(): typeof import('vscode') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('vscode') as typeof import('vscode')
  } catch {
    return null
  }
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
  const secretGate = new SecretProbeGate()

  const syncSessionBridge = (wsId: string): void => {
    try {
      const bridge = api.hostService<SessionBridgeFacade>('union.sessionBridge')
      bridge.openSession({ moduleId, workspaceId: wsId })
    } catch {
      // Optional in isolated test contexts.
    }
  }
  syncSessionBridge(activeWorkspaceId)

  const syntheticSkillsByWs = new Map<string, Map<string, Omit<ManagedSkillEntry, 'orderIndex'>>>()
  const orderByWs = new Map<string, string[]>()
  const mountedRootsByWs = new Map<string, SkillRootSource[]>()
  const openPanels = new Set<VscodeWebviewPanelLike>()
  const disposables: VscodeDisposable[] = []

  const ensureSeededSkills = (wsId: string): Map<string, Omit<ManagedSkillEntry, 'orderIndex'>> => {
    let map = syntheticSkillsByWs.get(wsId)
    if (map) return map
    map = new Map<string, Omit<ManagedSkillEntry, 'orderIndex'>>()
    const defaults: Array<{ id: string; name: string; description: string; version: string; tags: string[]; body: string }> = [
      {
        id: 'domain-modeling',
        name: 'domain-modeling',
        description: 'Pin down domain terminology, module boundaries, and invariants.',
        version: '1.2.0',
        tags: ['architecture', 'synthetic'],
        body: '# Domain Modeling\n\nDefine explicit bounded contexts and permission boundaries.',
      },
      {
        id: 'evidence-audit',
        name: 'evidence-audit',
        description: 'Verify receipts, redaction invariants, and cross-workspace isolation.',
        version: '1.0.0',
        tags: ['verification', 'synthetic'],
        body: '# Evidence Audit\n\nInspect receipts before accepting writebacks.',
      },
    ]
    for (const item of defaults) {
      map.set(item.id, {
        id: item.id,
        name: item.name,
        description: item.description,
        version: item.version,
        tags: Object.freeze(item.tags),
        requiredExtensions: Object.freeze([]),
        skillDir: `virtual://${wsId}/skills/${item.id}`,
        skillFile: `virtual://${wsId}/skills/${item.id}/SKILL.md`,
        sourceLabel: 'Synthetic',
        body: item.body,
        workspaceId: wsId,
        executionAuthorized: false,
      })
    }
    syntheticSkillsByWs.set(wsId, map)
    return map
  }

  const getDiskRoots = (wsId: string, wsRoot?: string): SkillRootSource[] => {
    const roots: SkillRootSource[] = []
    const override = vscodeApi?.workspace
      ?.getConfiguration?.('uniskills')
      ?.get<string>('rootOverride')
      ?.trim()
    if (override && fs.existsSync(override)) {
      roots.push({ absPath: path.resolve(override), label: 'Override' })
    } else if (wsRoot && wsId !== 'empty-window') {
      const candidate = path.join(wsRoot, 'Materials', 'Skills')
      if (fs.existsSync(candidate)) {
        roots.push({ absPath: candidate, label: 'Workspace' })
      }
    }
    for (const r of mountedRootsByWs.get(wsId) ?? []) {
      if (fs.existsSync(r.absPath)) {
        roots.push(r)
      }
    }
    return roots
  }

  const toManagedFromDisk = (rec: SkillRecord, wsId: string): Omit<ManagedSkillEntry, 'orderIndex'> => {
    const rawVer = rec.fields.version
    const version = typeof rawVer === 'string' && rawVer.trim() ? rawVer.trim() : '1.0.0'
    const rawReqExt = rec.fields.requiredExtensions
    const requiredExtensions = Array.isArray(rawReqExt)
      ? rawReqExt.map(String)
      : typeof rawReqExt === 'string' && rawReqExt.trim()
        ? rawReqExt.split(',').map((s) => s.trim()).filter(Boolean)
        : []
    return {
      id: rec.id,
      name: sanitizeBatchText(rec.name),
      description: sanitizeBatchText(rec.description),
      version,
      tags: Object.freeze(rec.tags.map((t) => sanitizeBatchText(t))),
      requiredExtensions: Object.freeze(requiredExtensions),
      skillDir: sanitizeBatchText(rec.skillDir),
      skillFile: sanitizeBatchText(rec.skillFile),
      sourceLabel: rec.sourceLabel,
      body: sanitizeBatchText(rec.body, [], [], 2000),
      workspaceId: wsId,
      executionAuthorized: false,
    }
  }

  const listOrderedSkills = (wsId = activeWorkspaceId): readonly ManagedSkillEntry[] => {
    const map = new Map<string, Omit<ManagedSkillEntry, 'orderIndex'>>(ensureSeededSkills(wsId))
    const diskRoots = getDiskRoots(wsId, wsId === activeWorkspaceId ? activeWorkspaceRoot : undefined)
    if (diskRoots.length > 0) {
      for (const rec of discoverSkills(diskRoots)) {
        map.set(rec.id, toManagedFromDisk(rec, wsId))
      }
    }
    const existingOrder = orderByWs.get(wsId) ?? []
    const orderedIds: string[] = []
    for (const id of existingOrder) {
      if (map.has(id) && !orderedIds.includes(id)) {
        orderedIds.push(id)
      }
    }
    const remaining = [...map.keys()].filter((id) => !orderedIds.includes(id)).sort((a, b) => a.localeCompare(b))
    orderedIds.push(...remaining)
    orderByWs.set(wsId, orderedIds)

    return Object.freeze(
      orderedIds.map((id, orderIndex) => {
        const entry = map.get(id)!
        return Object.freeze({
          ...entry,
          orderIndex,
          executionAuthorized: false as const,
        })
      }),
    )
  }

  const registerSkillFromMarkdown = (input: {
    readonly name: string
    readonly markdown: string
    readonly workspaceId?: string
    readonly rootDir?: string
  }): ManagedSkillEntry => {
    assertNoForbiddenAdminOrSecretInput(input, moduleId)
    const wsId = (input.workspaceId ?? activeWorkspaceId).trim() || activeWorkspaceId
    const parsed = parseSkillFrontmatter(input.markdown)
    const slug = slugifySkillName(parsed.name || input.name)
    if (input.rootDir) {
      createSkillScaffold(input.rootDir, slug, parsed.description || 'Skill scaffold')
    }
    const rawVer = parsed.fields.version
    const version = typeof rawVer === 'string' && rawVer.trim() ? rawVer.trim() : '1.0.0'
    const rawReqExt = parsed.fields.requiredExtensions
    const requiredExtensions = Array.isArray(rawReqExt)
      ? rawReqExt.map(String)
      : typeof rawReqExt === 'string' && rawReqExt.trim()
        ? rawReqExt.split(',').map((s) => s.trim()).filter(Boolean)
        : []

    const map = ensureSeededSkills(wsId)
    map.set(slug, {
      id: slug,
      name: sanitizeBatchText(parsed.name || slug),
      description: sanitizeBatchText(parsed.description || 'Workspace skill'),
      version,
      tags: Object.freeze(parsed.tags.map((t) => sanitizeBatchText(t))),
      requiredExtensions: Object.freeze(requiredExtensions),
      skillDir: `virtual://${wsId}/skills/${slug}`,
      skillFile: `virtual://${wsId}/skills/${slug}/SKILL.md`,
      sourceLabel: 'Workspace',
      body: sanitizeBatchText(parsed.body, [], [], 2000),
      workspaceId: wsId,
      executionAuthorized: false,
    })
    const ordered = listOrderedSkills(wsId)
    return ordered.find((s) => s.id === slug)!
  }

  const setSkillOrder = (ids: readonly string[], wsId = activeWorkspaceId): readonly ManagedSkillEntry[] => {
    const all = listOrderedSkills(wsId)
    const valid = new Set(all.map((s) => s.id))
    const nextOrder: string[] = []
    for (const raw of ids) {
      const id = String(raw ?? '').trim()
      if (valid.has(id) && !nextOrder.includes(id)) {
        nextOrder.push(id)
      }
    }
    for (const s of all) {
      if (!nextOrder.includes(s.id)) {
        nextOrder.push(s.id)
      }
    }
    orderByWs.set(wsId, nextOrder)
    selection.emitSelection({
      moduleId,
      kind: 'custom',
      itemIds: nextOrder,
      primaryId: nextOrder[0],
      metadata: { workspaceId: wsId, executionAuthorized: false },
    })
    return listOrderedSkills(wsId)
  }

  const resolveSkill = (
    skillIdOrName: string,
    opts: { readonly expectedVersion?: string; readonly workspaceId?: string } = {},
  ): ManagedSkillEntry => {
    const wsId = opts.workspaceId ?? activeWorkspaceId
    const list = listOrderedSkills(wsId)
    const found = list.find((s) => s.id === skillIdOrName || s.name === skillIdOrName)
    if (!found) {
      throw new BatchAgentsError('NOT_FOUND', moduleId, `Skill "${skillIdOrName}" not found`)
    }
    if (opts.expectedVersion && found.version !== opts.expectedVersion) {
      throw new BatchAgentsError(
        'VERSION_MISMATCH',
        moduleId,
        `Skill "${found.id}" version mismatch: expected ${opts.expectedVersion}, actual ${found.version}`,
      )
    }
    return found
  }

  const invokeSkill = async (input: {
    readonly skillIdOrName: string
    readonly expectedVersion?: string
    readonly grantId?: string | null
    readonly delegationTokenId?: string | null
    readonly workspaceId?: string
    readonly args?: Record<string, unknown>
  }) => {
    assertNoForbiddenAdminOrSecretInput(input, moduleId)
    const wsId = input.workspaceId ?? activeWorkspaceId
    if (wsId !== activeWorkspaceId) {
      throw new BatchAgentsError(
        'WORKSPACE_MISMATCH',
        moduleId,
        `Skill invocation workspace mismatch (${wsId} != ${activeWorkspaceId})`,
      )
    }

    const skill = resolveSkill(String(input.skillIdOrName ?? ''), {
      expectedVersion: input.expectedVersion,
      workspaceId: wsId,
    })

    for (const reqExt of skill.requiredExtensions) {
      const modState = capabilities.getModule(reqExt)?.state
      if (!modState || modState === 'disabled' || modState === 'failed') {
        throw new BatchAgentsError(
          'FORBIDDEN',
          moduleId,
          `Skill "${skill.id}" requires active extension "${reqExt}" (state=${modState ?? 'absent'})`,
        )
      }
    }

    const identityState = capabilities.getModule('union.uniidentity')?.state
    if (!identityState || identityState === 'disabled' || identityState === 'failed') {
      throw new BatchAgentsError(
        'DEPENDENCY_DISABLED',
        moduleId,
        `Cannot verify authorization for skill "${skill.id}": uniidentity is ${identityState ?? 'unavailable'}`,
      )
    }
    if (identityState !== 'active') {
      throw new BatchAgentsError(
        'AUTHORIZATION_REQUIRED',
        moduleId,
        `Cannot invoke skill "${skill.id}": uniidentity is not active`,
      )
    }

    let res = await commands.forwardCommand(api.id, input.delegationTokenId ? 'uniidentity.runtime.consumeDelegation' : 'uniidentity.runtime.verifyGrant', input.delegationTokenId ? [
      input.delegationTokenId,
      {
        targetModuleId: moduleId,
        requiredPermission: 'skill.invoke',
        workspaceId: wsId,
        skillId: skill.id,
      },
    ] : [
      {
        grantId: input.grantId ?? null,
        moduleId,
        workspaceId: wsId,
        requiredPermission: 'skill.invoke',
        skillId: skill.id,
      },
    ])
    for (let retry = 0; retry < 4 && !res.ok && (res.error?.code === 'NOT_FOUND' || res.error?.code === 'COMMAND_UNAVAILABLE'); retry += 1) {
      await Promise.resolve()
      res = await commands.forwardCommand(api.id, input.delegationTokenId ? 'uniidentity.runtime.consumeDelegation' : 'uniidentity.runtime.verifyGrant', input.delegationTokenId ? [
        input.delegationTokenId,
        {
          targetModuleId: moduleId,
          requiredPermission: 'skill.invoke',
          workspaceId: wsId,
          skillId: skill.id,
        },
      ] : [
        {
          grantId: input.grantId ?? null,
          moduleId,
          workspaceId: wsId,
          requiredPermission: 'skill.invoke',
          skillId: skill.id,
        },
      ])
    }
    if (!res.ok) {
      const err = res.error as (Error & { code?: string; cause?: { code?: string; message?: string } }) | undefined
      const code = (err?.cause?.code || err?.code || (input.delegationTokenId ? 'REVOKED' : 'AUTHORIZATION_REQUIRED')) as BatchAgentsError['code']
      throw new BatchAgentsError(
        code,
        moduleId,
        err?.cause?.message ?? err?.message ?? (input.delegationTokenId ? 'Delegation verification failed' : 'Explicit authorization required to invoke skill'),
      )
    }

    return sanitizeBatchData({
      ok: true,
      skillId: skill.id,
      version: skill.version,
      workspaceId: wsId,
      orderIndex: skill.orderIndex,
      summary: `Executed skill "${skill.id}@${skill.version}" under explicit grant`,
      args: input.args ?? {},
    })
  }

  const getPublicState = () => {
    const skills = listOrderedSkills(activeWorkspaceId)
    return sanitizeBatchData({
      moduleId,
      canonicalId: api.id,
      workspaceId: activeWorkspaceId,
      startupSecretProbeCount: secretGate.startupProbeCount,
      skills,
      orderIds: skills.map((s) => s.id),
      permissionNotice: 'Discovering or ordering skills never grants execution permission.',
    })
  }

  const openBrowserPanel = (): VscodeWebviewPanelLike => {
    const nonce = randomBytes(16).toString('base64')
    const panel = ui.openSkeletonPanel({
      moduleId,
      viewType: BROWSER_VIEW_TYPE,
      title: 'UniSkills Browser',
      html: '',
    })
    panel.webview.options = { enableScripts: true }
    const listener = panel.webview.onDidReceiveMessage?.((rawMsg: unknown) => {
      const msg = (rawMsg && typeof rawMsg === 'object' ? rawMsg : {}) as Record<string, unknown>
      const type = typeof msg.type === 'string' ? msg.type : ''
      if (type === 'ready' || type === 'refresh') {
        void panel.webview.postMessage?.({
          type: 'state',
          skills: listOrderedSkills(activeWorkspaceId),
          status: {
            rootPath: activeWorkspaceRoot ? '<workspace>' : 'virtual://skills',
            gatewayOnline: false,
            startupSecretProbeCount: secretGate.startupProbeCount,
          },
        })
      }
    })
    if (listener) disposables.push(listener)
    panel.webview.html = buildSkillsBrowserHtml(nonce, 'vscode-webview://uniskills')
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
        syncSessionBridge(nextWs)
      }
    }),
  )

  const runtimeCmds: Array<[string, (...args: unknown[]) => unknown]> = [
    ['uniskills.runtime.getState', () => getPublicState()],
    [
      'uniskills.runtime.orderSkills',
      (ids?: unknown) => setSkillOrder(Array.isArray(ids) ? ids.map(String) : []),
    ],
    [
      'uniskills.runtime.resolveSkill',
      (id?: unknown, expectedVersion?: unknown) =>
        resolveSkill(String(id ?? ''), {
          expectedVersion: typeof expectedVersion === 'string' ? expectedVersion : undefined,
        }),
    ],
    [
      'uniskills.runtime.registerSkill',
      (raw?: unknown) =>
        registerSkillFromMarkdown((raw && typeof raw === 'object' ? raw : {}) as { name: string; markdown: string }),
    ],
    [
      'uniskills.runtime.invokeSkill',
      (raw?: unknown) =>
        invokeSkill((raw && typeof raw === 'object' ? raw : {}) as Parameters<typeof invokeSkill>[0]),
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

  api.registerContribution('command', 'uniskills.newSkill', async (arg?: unknown) => {
    ensureRuntimeCmds()
    if (arg && typeof arg === 'object' && 'name' in arg) {
      const obj = arg as { name: string; description?: string; markdown?: string; version?: string; rootDir?: string }
      const md =
        obj.markdown ??
        [
          '---',
          `name: ${slugifySkillName(obj.name)}`,
          `description: ${obj.description ?? 'Workspace skill'}`,
          `version: ${obj.version ?? '1.0.0'}`,
          '---',
          `# ${obj.name}`,
        ].join('\n')
      const created = registerSkillFromMarkdown({ name: obj.name, markdown: md, rootDir: obj.rootDir })
      return { ok: true, moduleId, canonicalId: api.id, commandId: 'uniskills.newSkill', skill: created }
    }
    const created = registerSkillFromMarkdown({
      name: `skill-${Date.now().toString(36)}`,
      markdown: '---\nname: custom-skill\ndescription: Custom skill\nversion: 1.0.0\n---\n# Custom Skill',
    })
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'uniskills.newSkill', skill: created }
  })

  api.registerContribution('command', 'uniskills.openBrowser', async () => {
    ensureRuntimeCmds()
    openBrowserPanel()
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'uniskills.openBrowser', state: getPublicState() }
  })

  api.registerContribution('command', 'uniskills.mountExternalSkills', async (arg?: unknown) => {
    ensureRuntimeCmds()
    const unistorageState = capabilities.getModule('union.unistorage')?.state ?? 'absent'
    const folderPath =
      arg && typeof arg === 'object' && 'absPath' in arg
        ? String((arg as { absPath?: unknown }).absPath ?? '').trim()
        : typeof arg === 'string'
          ? arg.trim()
          : ''
    if (!folderPath) {
      return { ok: false, reason: 'NO_FOLDER_SELECTED', moduleId, commandId: 'uniskills.mountExternalSkills' }
    }
    const resolved = path.resolve(folderPath)
    const label = path.basename(resolved) || 'External Skills'
    const existing = mountedRootsByWs.get(activeWorkspaceId) ?? []
    if (!existing.some((r) => path.resolve(r.absPath) === resolved)) {
      mountedRootsByWs.set(activeWorkspaceId, [...existing, { absPath: resolved, label }])
    }
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'uniskills.mountExternalSkills',
      unistorageAvailable: unistorageState !== 'disabled' && unistorageState !== 'absent',
      mountedLabel: label,
      skillsCount: listOrderedSkills(activeWorkspaceId).length,
    }
  })

  api.registerContribution('command', 'uniskills.refresh', async () => {
    ensureRuntimeCmds()
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'uniskills.refresh',
      skills: listOrderedSkills(activeWorkspaceId),
      startupSecretProbeCount: secretGate.startupProbeCount,
    }
  })

  api.registerContribution('view', 'uniskills.tree', () => {
    ensureRuntimeCmds()
    return listOrderedSkills(activeWorkspaceId).map((s) => ({
      id: `uniskills:${s.id}`,
      label: `${s.name} (v${s.version})`,
      description: `#${s.orderIndex + 1} · ${s.sourceLabel} · Display Only`,
      tooltip: `${s.description} (v${s.version})`,
    }))
  })

  api.registerContribution('event', 'uniskills.session', async (rawAction?: unknown) => {
    ensureRuntimeCmds()
    const req = (rawAction && typeof rawAction === 'object' ? rawAction : { action: 'getState' }) as Record<
      string,
      unknown
    >
    switch (req.action) {
      case 'getState':
        return getPublicState()
      case 'listSkills':
        return listOrderedSkills(typeof req.workspaceId === 'string' ? req.workspaceId : activeWorkspaceId)
      case 'registerSkill':
        return registerSkillFromMarkdown({
          name: String(req.name ?? ''),
          markdown: String(req.markdown ?? ''),
          workspaceId: typeof req.workspaceId === 'string' ? req.workspaceId : undefined,
          rootDir: typeof req.rootDir === 'string' ? req.rootDir : undefined,
        })
      case 'orderSkills':
        return setSkillOrder(
          Array.isArray(req.orderIds) ? req.orderIds.map(String) : [],
          typeof req.workspaceId === 'string' ? req.workspaceId : activeWorkspaceId,
        )
      case 'resolveSkill':
        return resolveSkill(String(req.skillId ?? req.name ?? ''), {
          expectedVersion: typeof req.expectedVersion === 'string' ? req.expectedVersion : undefined,
          workspaceId: typeof req.workspaceId === 'string' ? req.workspaceId : undefined,
        })
      case 'invokeSkill':
        return invokeSkill({
          skillIdOrName: String(req.skillId ?? req.name ?? ''),
          expectedVersion: typeof req.expectedVersion === 'string' ? req.expectedVersion : undefined,
          grantId: req.grantId == null ? null : String(req.grantId),
          delegationTokenId: req.delegationTokenId == null ? null : String(req.delegationTokenId),
          workspaceId: typeof req.workspaceId === 'string' ? req.workspaceId : undefined,
          args: (req.args && typeof req.args === 'object' ? req.args : undefined) as Record<string, unknown> | undefined,
        })
      default:
        return getPublicState()
    }
  })
}
