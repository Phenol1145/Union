import { createHash, randomBytes } from 'node:crypto'
import type { SubpluginApi } from '@uni/subplugin-sdk'
import { getChatSidebarHtml } from '../../../vscode-uniagents/src/chatSidebarHtml'
import {
  assertNoForbiddenAdminOrSecretInput,
  BatchAgentsError,
  maskSecretValue,
  sanitizeBatchData,
  sanitizeBatchText,
  SecretProbeGate,
  type AgentExecutionPermission,
  type AuthorizationGrant,
  type DelegationToken,
} from '../../../vscode-uniagents/src/singleHostSecurity'
import type {
  ManifestModuleRegistryEntry,
  VscodeDisposable,
  VscodeWebviewPanelLike,
  VscodeWebviewViewLike,
} from '../host/types.js'

export const moduleId = 'uniagents'
export const canonicalId = 'union.uniagents'
export const DASHBOARD_VIEW_TYPE = 'uniagents.dashboard'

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
  subscribeWorkspace(moduleId: string, fn: (ws: { readonly workspaceId: string }) => void): { dispose(): void }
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

export interface AgentDispatchReceipt {
  readonly receiptId: string
  readonly taskPointer: string
  readonly workspaceId: string
  readonly identityId: string
  readonly grantId: string
  readonly objective: string
  readonly worker: string
  readonly model: { readonly provider: string; readonly modelId: string }
  readonly dependencyOrder: readonly ['uniidentity', 'uniskills', 'uniagents']
  readonly skillBindings: readonly { readonly id: string; readonly version: string; readonly orderIndex: number }[]
  readonly summary: string
  readonly status: 'COMPLETED'
  readonly createdAt: number
}

interface SyntheticSessionItem {
  readonly sessionId: string
  readonly title: string
  readonly workspaceId: string
  readonly archived: boolean
  readonly status: 'IDLE' | 'RUNNING' | 'TERMINATED'
  readonly createdAt: number
}

function getVscodeApi(): typeof import('vscode') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('vscode') as typeof import('vscode')
  } catch {
    return null
  }
}

function escapeHtml(text: string): string {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function renderDashboardHtml(options: {
  readonly nonce: string
  readonly section: string
  readonly workspaceId: string
  readonly depStatus: ReturnType<() => Record<string, unknown>>
  readonly receiptsCount: number
  readonly startupSecretProbeCount: number
}): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${escapeHtml(options.nonce)}';" />
  <title>UniAgents Dashboard (${escapeHtml(options.section)})</title>
</head>
<body data-module="uniagents" data-section="${escapeHtml(options.section)}" style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 14px;">
  <h2>UniAgents Dashboard · ${escapeHtml(options.section)}</h2>
  <p>Workspace: <code>${escapeHtml(options.workspaceId)}</code> | receipts: ${options.receiptsCount} | startupSecretProbeCount: ${options.startupSecretProbeCount}</p>
  <pre>${escapeHtml(JSON.stringify(options.depStatus, null, 2))}</pre>
</body>
</html>`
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
  let disposed = false
  const secretGate = new SecretProbeGate()
  const canarySecrets = new Set<string>()
  const canaryPaths = new Set<string>()

  const syncSessionBridge = (wsId: string): void => {
    try {
      const bridge = api.hostService<SessionBridgeFacade>('union.sessionBridge')
      bridge.openSession({ moduleId, workspaceId: wsId })
    } catch {
      // Optional in unit fixtures.
    }
  }
  syncSessionBridge(activeWorkspaceId)

  const sessionsByWs = new Map<string, SyntheticSessionItem[]>()
  const receiptsByWs = new Map<string, AgentDispatchReceipt[]>()
  const memoriesByWs = new Map<string, Array<{ id: string; workspaceId: string; summary: string; createdAt: number }>>()
  const auditLogs: Array<Record<string, unknown>> = []
  const openPanels = new Set<VscodeWebviewPanelLike>()
  const disposables: VscodeDisposable[] = []

  let syntheticModelExecutor:
    | ((payload: {
        readonly objective: string
        readonly worker: string
        readonly workspaceId: string
        readonly identityId: string
        readonly composedPrompt: string
        readonly skills: readonly { readonly id: string; readonly version: string }[]
      }) => Promise<{ readonly summary: string }> | { readonly summary: string })
    | null = null

  let syntheticCredentialLookup: ((providerId: string) => Promise<string | null> | string | null) | null = null

  const sanitize = <T>(val: T): T => sanitizeBatchData(val, canarySecrets, canaryPaths)
  const sanitizeStr = (raw: string): string => sanitizeBatchText(raw, canarySecrets, canaryPaths)

  const recordLog = (event: string, data: Record<string, unknown>): void => {
    auditLogs.push(
      sanitize({
        ts: Date.now(),
        moduleId,
        workspaceId: activeWorkspaceId,
        event,
        ...data,
      }),
    )
    if (auditLogs.length > 300) {
      auditLogs.splice(0, auditLogs.length - 300)
    }
  }

  const getDependencyStatus = () => {
    const idState = capabilities.getModule('union.uniidentity')?.state ?? 'absent'
    const skillState = capabilities.getModule('union.uniskills')?.state ?? 'absent'
    const mcpState = capabilities.getModule('union.unimcp')?.state ?? 'absent'
    const disabledDependencies: string[] = []
    const inactiveDependencies: string[] = []
    if (idState === 'disabled' || idState === 'failed' || idState === 'absent') {
      disabledDependencies.push('uniidentity')
    } else if (idState !== 'active') {
      inactiveDependencies.push('uniidentity')
    }
    if (skillState === 'disabled' || skillState === 'failed' || skillState === 'absent') {
      disabledDependencies.push('uniskills')
    } else if (skillState !== 'active') {
      inactiveDependencies.push('uniskills')
    }
    return Object.freeze({
      dependencyOrder: ['uniidentity', 'uniskills', 'uniagents'] as const,
      uniidentityState: idState,
      uniskillsState: skillState,
      unimcpState: mcpState,
      disabledDependencies: Object.freeze(disabledDependencies),
      inactiveDependencies: Object.freeze(inactiveDependencies),
      ready: disabledDependencies.length === 0 && inactiveDependencies.length === 0,
    })
  }

  const ensureTopologicalDependenciesInRealVscode = async (): Promise<void> => {
    if (!vscodeApi?.commands?.executeCommand) return
    const idState = capabilities.getModule('union.uniidentity')?.state
    if (idState === 'registered') {
      await vscodeApi.commands.executeCommand('uniidentity.refresh').then(undefined, () => {})
    }
    const skillState = capabilities.getModule('union.uniskills')?.state
    if (skillState === 'registered') {
      await vscodeApi.commands.executeCommand('uniskills.refresh').then(undefined, () => {})
    }
  }

  const forwardWithRetry = async <T = unknown>(
    commandId: string,
    args: readonly unknown[],
  ): Promise<{ readonly ok: boolean; readonly value?: T; readonly error?: Error & { code?: string } }> => {
    let res = await commands.forwardCommand<T>(api.id, commandId, args)
    for (let retry = 0; retry < 4 && !res.ok && (res.error?.code === 'NOT_FOUND' || res.error?.code === 'COMMAND_UNAVAILABLE'); retry += 1) {
      await Promise.resolve()
      res = await commands.forwardCommand<T>(api.id, commandId, args)
    }
    return res
  }

  const dispatchAgentTask = async (input: {
    readonly objective: string
    readonly worker?: string
    readonly provider?: string
    readonly modelId?: string
    readonly grantId?: string | null
    readonly workspaceId?: string
    readonly identityId?: string
    readonly skills?: readonly { readonly id: string; readonly expectedVersion?: string }[] | readonly string[]
    readonly [key: string]: unknown
  }): Promise<AgentDispatchReceipt> => {
    assertNoForbiddenAdminOrSecretInput(input, moduleId, canarySecrets)

    const cleanObjective = sanitizeStr(String(input.objective ?? '').trim())
    if (!cleanObjective) {
      throw new BatchAgentsError('INVALID_PARAMS', moduleId, 'Agent task objective must not be empty', {
        secrets: canarySecrets,
        personalPaths: canaryPaths,
      })
    }

    const reqWs = (input.workspaceId ?? activeWorkspaceId).trim()
    if (reqWs !== activeWorkspaceId) {
      throw new BatchAgentsError(
        'WORKSPACE_MISMATCH',
        moduleId,
        `Agent dispatch workspace mismatch (${reqWs} != ${activeWorkspaceId})`,
      )
    }

    await ensureTopologicalDependenciesInRealVscode()
    const depStatus = getDependencyStatus()
    if (depStatus.disabledDependencies.length > 0) {
      throw new BatchAgentsError(
        'DEPENDENCY_DISABLED',
        moduleId,
        `Required dependencies disabled: ${depStatus.disabledDependencies.join(', ')}`,
      )
    }
    if (depStatus.inactiveDependencies.length > 0) {
      throw new BatchAgentsError(
        'DEPENDENCY_NOT_LOADED',
        moduleId,
        `Required dependencies must be activated first: ${depStatus.inactiveDependencies.join(', ')}`,
      )
    }

    // 1. Verify grant & identity via uniidentity (dependency #1)
    const verifyRes = await forwardWithRetry<AuthorizationGrant>(
      'uniidentity.runtime.verifyGrant',
      [
        {
          grantId: input.grantId ?? null,
          moduleId,
          workspaceId: reqWs,
          identityId: input.identityId,
          requiredPermission: 'agent.dispatch' satisfies AgentExecutionPermission,
        },
      ],
    )
    if (!verifyRes.ok || !verifyRes.value) {
      const err = verifyRes.error as (Error & { code?: string; cause?: { code?: string; message?: string } }) | undefined
      const code = (err?.cause?.code || err?.code || 'AUTHORIZATION_REQUIRED') as BatchAgentsError['code']
      throw new BatchAgentsError(
        code,
        moduleId,
        err?.cause?.message ?? err?.message ?? 'Explicit user authorization required to dispatch agent task',
        { secrets: canarySecrets, personalPaths: canaryPaths },
      )
    }
    const grant = verifyRes.value

    const composeRes = await forwardWithRetry<{ readonly prompt: string; readonly identityId: string }>(
      'uniidentity.runtime.composePrompt',
      [grant.identityId],
    )
    const composedPrompt = composeRes.ok && composeRes.value ? composeRes.value.prompt : ''

    // 2. Resolve ordered & version-checked skills via uniskills (dependency #2)
    const skillBindings: Array<{ id: string; version: string; orderIndex: number }> = []
    if (Array.isArray(input.skills) && input.skills.length > 0) {
      for (const rawSkill of input.skills) {
        const sId = typeof rawSkill === 'string' ? rawSkill : rawSkill.id
        const expVer = typeof rawSkill === 'string' ? undefined : rawSkill.expectedVersion
        const skillRes = await forwardWithRetry<{ id: string; version: string; orderIndex: number }>(
          'uniskills.runtime.resolveSkill',
          [sId, expVer],
        )
        if (!skillRes.ok || !skillRes.value) {
          const err = skillRes.error as (Error & { code?: string; cause?: { code?: string; message?: string } }) | undefined
          const code = (err?.cause?.code || err?.code || 'NOT_FOUND') as BatchAgentsError['code']
          throw new BatchAgentsError(
            code,
            moduleId,
            err?.cause?.message ?? err?.message ?? `Failed to resolve skill "${sId}"`,
          )
        }
        skillBindings.push({
          id: skillRes.value.id,
          version: skillRes.value.version,
          orderIndex: skillRes.value.orderIndex,
        })
      }
      skillBindings.sort((a, b) => a.orderIndex - b.orderIndex)
    }

    // 3. Execute synthetic/gateway model step
    const worker = String(input.worker ?? 'union')
    const provider = String(input.provider ?? 'synthetic-provider')
    const modelId = String(input.modelId ?? 'synth-reasoner-v1')

    const execRes = syntheticModelExecutor
      ? await syntheticModelExecutor({
          objective: cleanObjective,
          worker,
          workspaceId: reqWs,
          identityId: grant.identityId,
          composedPrompt,
          skills: skillBindings.map((s) => ({ id: s.id, version: s.version })),
        })
      : {
          summary: `Completed [${worker}] task for identity "${grant.identityId}" in workspace "${reqWs}"`,
        }

    // 4. Pre-writeback re-verification! Rejects late completion if revoked or workspace switched while in flight.
    if (disposed || reqWs !== activeWorkspaceId) {
      throw new BatchAgentsError(
        'WORKSPACE_MISMATCH',
        moduleId,
        `In-flight agent writeback rejected because workspace switched (${reqWs} -> ${activeWorkspaceId})`,
      )
    }
    const idStateNow = capabilities.getModule('union.uniidentity')?.state
    if (idStateNow !== 'active') {
      throw new BatchAgentsError(
        'REVOKED',
        moduleId,
        'In-flight agent writeback rejected because uniidentity was deactivated',
      )
    }
    const postCheck = await forwardWithRetry<AuthorizationGrant>(
      'uniidentity.runtime.verifyGrant',
      [
        {
          grantId: grant.grantId,
          moduleId,
          workspaceId: reqWs,
          identityId: grant.identityId,
          requiredPermission: 'agent.dispatch' satisfies AgentExecutionPermission,
        },
      ],
    )
    if (!postCheck.ok) {
      const err = postCheck.error as (Error & { code?: string; cause?: { code?: string; message?: string } }) | undefined
      const code = (err?.cause?.code || err?.code || 'REVOKED') as BatchAgentsError['code']
      throw new BatchAgentsError(
        code,
        moduleId,
        err?.cause?.message ?? err?.message ?? 'In-flight agent writeback rejected because authorization was revoked',
      )
    }

    const now = Date.now()
    const receiptId = `agrec_${createHash('sha256')
      .update(`${reqWs}:${grant.identityId}:${now}:${randomBytes(6).toString('hex')}`)
      .digest('hex')
      .slice(0, 14)}`
    const receipt: AgentDispatchReceipt = sanitize(
      Object.freeze({
        receiptId,
        taskPointer: `unisess://agent_task/${receiptId}`,
        workspaceId: reqWs,
        identityId: grant.identityId,
        grantId: grant.grantId,
        objective: cleanObjective,
        worker,
        model: { provider, modelId },
        dependencyOrder: ['uniidentity', 'uniskills', 'uniagents'] as const,
        skillBindings: Object.freeze(skillBindings),
        summary: sanitizeStr(execRes.summary),
        status: 'COMPLETED' as const,
        createdAt: now,
      }),
    )

    const wsReceipts = receiptsByWs.get(reqWs) ?? []
    wsReceipts.push(receipt)
    receiptsByWs.set(reqWs, wsReceipts)

    const wsMemories = memoriesByWs.get(reqWs) ?? []
    wsMemories.push({
      id: `mem_${receiptId}`,
      workspaceId: reqWs,
      summary: `${receipt.objective} -> ${receipt.summary}`,
      createdAt: now,
    })
    memoriesByWs.set(reqWs, wsMemories)

    recordLog('agent-task-completed', {
      receiptId,
      identityId: grant.identityId,
      objective: cleanObjective,
    })

    selection.emitSelection({
      moduleId,
      kind: 'custom',
      itemIds: [receipt.taskPointer],
      primaryId: receipt.taskPointer,
      metadata: {
        workspaceId: reqWs,
        receiptId,
        identityId: grant.identityId,
      },
    })

    return receipt
  }

  const delegateToMcp = async (input: {
    readonly grantId?: string | null
    readonly toolName: string
    readonly namespace?: string
    readonly args?: Record<string, unknown>
    readonly permissions?: readonly AgentExecutionPermission[]
    readonly allowedNamespaces?: readonly string[]
    readonly readOnly?: boolean
    readonly writebackKey?: string
    readonly workspaceId?: string
    readonly [key: string]: unknown
  }) => {
    assertNoForbiddenAdminOrSecretInput(input, moduleId, canarySecrets)
    const reqWs = (input.workspaceId ?? activeWorkspaceId).trim()
    if (reqWs !== activeWorkspaceId) {
      throw new BatchAgentsError('WORKSPACE_MISMATCH', moduleId, 'Delegation workspace mismatch')
    }
    const depStatus = getDependencyStatus()
    if (depStatus.disabledDependencies.includes('uniidentity')) {
      throw new BatchAgentsError('DEPENDENCY_DISABLED', moduleId, 'uniidentity is disabled; cannot issue delegation')
    }
    if (depStatus.unimcpState === 'disabled' || depStatus.unimcpState === 'absent') {
      throw new BatchAgentsError('DEPENDENCY_DISABLED', moduleId, 'unimcp is disabled or absent; cannot delegate MCP tool')
    }
    if (depStatus.unimcpState !== 'active') {
      throw new BatchAgentsError('DEPENDENCY_NOT_LOADED', moduleId, 'unimcp must be activated before delegation')
    }

    const dlgRes = await forwardWithRetry<DelegationToken>(
      'uniidentity.runtime.issueDelegation',
      [
        {
          grantId: input.grantId ?? '',
          issuerModuleId: moduleId,
          targetModuleId: 'unimcp',
          permissions: input.permissions ?? ['mcp.read'],
          allowedNamespaces: input.allowedNamespaces,
          readOnly: input.readOnly,
          purpose: `UniAgents delegated MCP call: ${input.toolName}`,
        },
      ],
    )
    if (!dlgRes.ok || !dlgRes.value) {
      const err = dlgRes.error as (Error & { code?: string; cause?: { code?: string; message?: string } }) | undefined
      const code = (err?.cause?.code || err?.code || 'REVOKED') as BatchAgentsError['code']
      throw new BatchAgentsError(
        code,
        moduleId,
        err?.cause?.message ?? err?.message ?? 'Failed to issue delegation token',
      )
    }

    const mcpRes = await forwardWithRetry('unimcp.runtime.executeDelegated', [
      {
        toolName: input.toolName,
        namespace: input.namespace,
        args: input.args ?? {},
        delegationTokenId: dlgRes.value.tokenId,
        workspaceId: reqWs,
        writebackKey: input.writebackKey,
      },
    ])
    if (!mcpRes.ok) {
      const err = mcpRes.error as (Error & { code?: string; cause?: { code?: string; message?: string } }) | undefined
      const code = (err?.cause?.code || err?.code || 'FORBIDDEN') as BatchAgentsError['code']
      throw new BatchAgentsError(
        code,
        moduleId,
        err?.cause?.message ?? err?.message ?? 'Delegated MCP execution failed',
      )
    }
    recordLog('delegated-mcp-completed', {
      toolName: input.toolName,
      delegationTokenId: dlgRes.value.tokenId,
    })
    return {
      delegationTokenId: dlgRes.value.tokenId,
      receipt: mcpRes.value,
    }
  }

  const getPublicState = () =>
    sanitize({
      moduleId,
      canonicalId: api.id,
      workspaceId: activeWorkspaceId,
      startupSecretProbeCount: secretGate.startupProbeCount,
      blockedSecretProbeCount: secretGate.blockedProbeCount,
      onDemandSecretProbeCount: secretGate.onDemandProbeCount,
      dependencies: getDependencyStatus(),
      sessions: sessionsByWs.get(activeWorkspaceId) ?? [],
      receipts: receiptsByWs.get(activeWorkspaceId) ?? [],
      memories: memoriesByWs.get(activeWorkspaceId) ?? [],
      settings: {
        providers: [
          { id: 'synthetic-provider', configured: false, credentialProbed: false, apiKeyMask: '' },
          { id: 'openai-compatible', configured: false, credentialProbed: false, apiKeyMask: '' },
        ],
        secretProbePolicy: 'on-demand-consent-only',
      },
      auditLogs: auditLogs.slice(-50),
    })

  const openDashboardPanel = (section = 'meta'): VscodeWebviewPanelLike => {
    const nonce = randomBytes(16).toString('base64')
    const panel = ui.openSkeletonPanel({
      moduleId,
      viewType: DASHBOARD_VIEW_TYPE,
      title: `UniAgents (${section})`,
      html: '',
    })
    panel.webview.options = { enableScripts: true }
    const listener = panel.webview.onDidReceiveMessage?.((rawMsg: unknown) => {
      const msg = (rawMsg && typeof rawMsg === 'object' ? rawMsg : {}) as Record<string, unknown>
      if (msg.command === 'ready' || msg.type === 'ready') {
        void panel.webview.postMessage?.({
          type: 'settingsState',
          state: getPublicState(),
        })
      }
    })
    if (listener) disposables.push(listener)
    panel.webview.html = renderDashboardHtml({
      nonce,
      section,
      workspaceId: activeWorkspaceId,
      depStatus: getDependencyStatus(),
      receiptsCount: (receiptsByWs.get(activeWorkspaceId) ?? []).length,
      startupSecretProbeCount: secretGate.startupProbeCount,
    })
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
        syncSessionBridge(nextWs)
        recordLog('workspace-switched', { nextWs })
      }
    }),
  )

  const runtimeCmds: Array<[string, (...args: unknown[]) => unknown]> = [
    ['uniagents.runtime.getState', () => getPublicState()],
    ['uniagents.runtime.getDependencyStatus', () => getDependencyStatus()],
    [
      'uniagents.runtime.dispatch',
      (raw?: unknown) =>
        dispatchAgentTask((raw && typeof raw === 'object' ? raw : {}) as Parameters<typeof dispatchAgentTask>[0]),
    ],
    [
      'uniagents.runtime.delegateToMcp',
      (raw?: unknown) =>
        delegateToMcp((raw && typeof raw === 'object' ? raw : {}) as Parameters<typeof delegateToMcp>[0]),
    ],
  ]

  let runtimeCmdsRegistered = false
  const ensureRuntimeCmds = (): void => {
    if (runtimeCmdsRegistered || disposed) return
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

  void (async () => {
    for (let i = 0; i < 8 && !disposed && !runtimeCmdsRegistered; i += 1) {
      await Promise.resolve()
      ensureRuntimeCmds()
    }
  })()

  api.onDispose(() => {
    disposed = true
    syntheticModelExecutor = null
    syntheticCredentialLookup = null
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

  // Declared commands (13)
  const panelSections: Array<[string, string]> = [
    ['uniagents.openDashboard', 'meta'],
    ['uniagents.openLostBuffer', 'archive'],
    ['uniagents.openSettings', 'settings'],
    ['uniagents.openMetaOps', 'metaops'],
    ['uniagents.openPresets', 'presets'],
  ]
  for (const [cmdId, section] of panelSections) {
    api.registerContribution('command', cmdId, async () => {
      ensureRuntimeCmds()
      openDashboardPanel(section)
      return { ok: true, moduleId, canonicalId: api.id, commandId: cmdId, state: getPublicState() }
    })
  }

  api.registerContribution('command', 'uniagents.refreshSessions', async () => {
    ensureRuntimeCmds()
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'uniagents.refreshSessions',
      state: getPublicState(),
    }
  })

  api.registerContribution('command', 'uniagents.newChatSession', async (arg?: unknown) => {
    const title = sanitizeStr(typeof arg === 'string' && arg.trim() ? arg.trim() : `Session ${(sessionsByWs.get(activeWorkspaceId)?.length ?? 0) + 1}`)
    const item: SyntheticSessionItem = {
      sessionId: `sess_${randomBytes(6).toString('hex')}`,
      title,
      workspaceId: activeWorkspaceId,
      archived: false,
      status: 'IDLE',
      createdAt: Date.now(),
    }
    const list = sessionsByWs.get(activeWorkspaceId) ?? []
    list.push(item)
    sessionsByWs.set(activeWorkspaceId, list)
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'uniagents.newChatSession', session: item }
  })

  api.registerContribution('command', 'uniagents.renameSession', async (sessionId?: unknown, title?: unknown) => {
    const list = sessionsByWs.get(activeWorkspaceId) ?? []
    const idx = list.findIndex((s) => s.sessionId === String(sessionId ?? ''))
    if (idx < 0) return { ok: false, reason: 'NOT_FOUND', moduleId, commandId: 'uniagents.renameSession' }
    list[idx] = { ...list[idx]!, title: sanitizeStr(String(title ?? list[idx]!.title)) }
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'uniagents.renameSession', session: list[idx] }
  })

  api.registerContribution('command', 'uniagents.terminateSession', async (sessionId?: unknown) => {
    const list = sessionsByWs.get(activeWorkspaceId) ?? []
    const idx = list.findIndex((s) => s.sessionId === String(sessionId ?? ''))
    if (idx >= 0) {
      list[idx] = { ...list[idx]!, status: 'TERMINATED' }
    }
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'uniagents.terminateSession' }
  })

  api.registerContribution('command', 'uniagents.archiveSession', async (sessionId?: unknown) => {
    const list = sessionsByWs.get(activeWorkspaceId) ?? []
    const idx = list.findIndex((s) => s.sessionId === String(sessionId ?? ''))
    if (idx >= 0) {
      list[idx] = { ...list[idx]!, archived: true }
    }
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'uniagents.archiveSession' }
  })

  api.registerContribution('command', 'uniagents.dispatchAgent', async (raw?: unknown) => {
    ensureRuntimeCmds()
    const input = (raw && typeof raw === 'object' ? raw : {}) as Parameters<typeof dispatchAgentTask>[0]
    const receipt = await dispatchAgentTask(input)
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'uniagents.dispatchAgent',
      receipt,
    }
  })

  api.registerContribution('command', 'uniagents.reconnectServer', async () => {
    syncSessionBridge(activeWorkspaceId)
    return { ok: true, moduleId, canonicalId: api.id, commandId: 'uniagents.reconnectServer', workspaceId: activeWorkspaceId }
  })

  api.registerContribution('command', 'uniagents.inspectMemoryGraph', async () => ({
    ok: true,
    moduleId,
    canonicalId: api.id,
    commandId: 'uniagents.inspectMemoryGraph',
    memories: sanitize(memoriesByWs.get(activeWorkspaceId) ?? []),
  }))

  api.registerContribution('view', 'uniagents.chatView', (rawView: unknown) => {
    const webviewView = rawView as VscodeWebviewViewLike
    const nonce = randomBytes(16).toString('base64')
    webviewView.webview.options = { enableScripts: true }
    const listener = webviewView.webview.onDidReceiveMessage?.((rawMsg: unknown) => {
      const msg = (rawMsg && typeof rawMsg === 'object' ? rawMsg : {}) as Record<string, unknown>
      if (msg.command === 'ready' || msg.type === 'ready') {
        void webviewView.webview.postMessage?.({ type: 'sidebarState', state: getPublicState() })
      }
    })
    if (listener) disposables.push(listener)
    const rawHtml = getChatSidebarHtml(nonce, 'vscode-webview://uniagents')
    // Ensure lowercase `uniagents` module marker is present in rendered HTML for host diagnostics & tests.
    const html = rawHtml.includes('uniagents')
      ? rawHtml
      : rawHtml.replace('<body', '<body data-module="uniagents"')
    webviewView.webview.html = html
    return { ok: true, viewId: 'uniagents.chatView', type: 'webview' }
  })

  api.registerContribution('event', 'uniagents.session', async (rawAction?: unknown) => {
    ensureRuntimeCmds()
    const req = (rawAction && typeof rawAction === 'object' ? rawAction : { action: 'getState' }) as Record<
      string,
      unknown
    >
    switch (req.action) {
      case 'getState':
        return getPublicState()
      case 'getDependencyStatus':
        return getDependencyStatus()
      case 'setExecutor':
        syntheticModelExecutor =
          typeof req.executor === 'function' ? (req.executor as typeof syntheticModelExecutor) : null
        return { ok: true }
      case 'setCredentialLookup':
        syntheticCredentialLookup =
          typeof req.lookup === 'function' ? (req.lookup as typeof syntheticCredentialLookup) : null
        return { ok: true }
      case 'requestOnDemandCredential': {
        const res = await secretGate.requestOnDemandCredential({
          moduleId,
          providerId: String(req.providerId ?? 'synthetic-provider'),
          explicitUserConsent: req.explicitUserConsent === true,
          userCancelled: req.userCancelled === true,
          purpose: typeof req.purpose === 'string' ? req.purpose : undefined,
          lookupCredential: syntheticCredentialLookup ?? undefined,
        })
        if (res.mask && req.rawSecretForTest) {
          canarySecrets.add(String(req.rawSecretForTest))
        }
        recordLog('on-demand-credential-request', {
          providerId: res.providerId,
          code: res.code,
          purpose: res.purpose,
          configured: res.configured,
          mask: res.mask ? maskSecretValue(res.mask) : '',
        })
        return sanitize(res)
      }
      case 'probeStartupGuard':
        return secretGate.blockPassiveProbe(moduleId, String(req.source ?? 'startup'))
      case 'dispatch':
        return dispatchAgentTask(req as Parameters<typeof dispatchAgentTask>[0])
      case 'delegateToMcp':
        return delegateToMcp(req as Parameters<typeof delegateToMcp>[0])
      case 'getReceipts':
        return sanitize(receiptsByWs.get(typeof req.workspaceId === 'string' ? req.workspaceId : activeWorkspaceId) ?? [])
      case 'registerCanary': {
        const val = String(req.value ?? '').trim()
        if (val) {
          if (req.kind === 'path') canaryPaths.add(val)
          else canarySecrets.add(val)
        }
        return { ok: true }
      }
      case 'exportDiagnostics':
        return sanitize({
          moduleId,
          workspaceId: activeWorkspaceId,
          startupSecretProbeCount: secretGate.startupProbeCount,
          blockedSecretProbeCount: secretGate.blockedProbeCount,
          onDemandSecretProbeCount: secretGate.onDemandProbeCount,
          dependencies: getDependencyStatus(),
          receipts: receiptsByWs.get(activeWorkspaceId) ?? [],
          memories: memoriesByWs.get(activeWorkspaceId) ?? [],
          auditLogs,
        })
      default:
        return getPublicState()
    }
  })
}
