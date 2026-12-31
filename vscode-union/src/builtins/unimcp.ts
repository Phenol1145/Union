import { createHash, randomBytes } from 'node:crypto'
import type { SubpluginApi } from '@uni/subplugin-sdk'
import {
  UniMcpPolicy,
  type ToolAccessLevel,
  type ToolNamespace,
  type UniMcpPolicyConfig,
} from '../../../packages/uni-mcp/dist/policy.js'
import {
  assertNoForbiddenAdminOrSecretInput,
  assertUnimcpNamespaceIsolation,
  BatchAgentsError,
  GrantLedger,
  sanitizeBatchData,
  sanitizeBatchText,
  SecretProbeGate,
  type AgentExecutionPermission,
} from '../../../vscode-uniagents/src/singleHostSecurity'
import type {
  ManifestModuleRegistryEntry,
  VscodeDisposable,
  VscodeWebviewPanelLike,
  VscodeWebviewViewLike,
} from '../host/types.js'

export const moduleId = 'unimcp'
export const canonicalId = 'union.unimcp'
export const DASHBOARD_VIEW_TYPE = 'unimcp.dashboard'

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
  copyMcpStdioConfig(): Promise<boolean>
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

export interface McpToolSpec {
  readonly name: string
  readonly namespace: ToolNamespace
  readonly access: ToolAccessLevel
  readonly description: string
}

export interface McpCallReceipt {
  readonly receiptId: string
  readonly toolName: string
  readonly namespace: ToolNamespace
  readonly access: ToolAccessLevel
  readonly workspaceId: string
  readonly authorizationKind: 'standalone-grant' | 'delegation-token'
  readonly grantId: string
  readonly delegationTokenId?: string
  readonly ok: boolean
  readonly result: unknown
  readonly invokedAt: number
}

const DEFAULT_TOOLS: readonly McpToolSpec[] = Object.freeze([
  {
    name: 'unimcp.vault.info',
    namespace: 'vault',
    access: 'read',
    description: 'Read workspace-scoped vault summary (zero personal paths)',
  },
  {
    name: 'unimcp.pointer.query',
    namespace: 'pointer',
    access: 'read',
    description: 'Query workspace pointer graph index',
  },
  {
    name: 'unimcp.dataset.read',
    namespace: 'dataset',
    access: 'read',
    description: 'Read structured dataset metadata',
  },
  {
    name: 'unimcp.dataset.write',
    namespace: 'dataset',
    access: 'write',
    description: 'Write workspace virtual dataset entry (requires mcp.write)',
  },
  {
    name: 'unimcp.ptc.execute',
    namespace: 'ptc',
    access: 'execute',
    description: 'Controlled FlowEngine PTC execution (requires mcp.execute)',
  },
  {
    name: 'unimcp.search.query',
    namespace: 'search',
    access: 'read',
    description: 'Read workspace search index',
  },
  {
    name: 'unimcp.companion.context',
    namespace: 'agents',
    access: 'read',
    description: 'Read sanitized IDE companion context snapshot',
  },
  {
    name: 'unimcp.environment.diagnose',
    namespace: 'product',
    access: 'read',
    description: 'Read sanitized workspace toolchain diagnostics',
  },
])

function escapeHtml(text: string): string {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function renderUniConsoleHtml(options: {
  readonly title: string
  readonly nonce: string
  readonly workspaceId: string
  readonly policy: UniMcpPolicy
  readonly tools: readonly McpToolSpec[]
  readonly receiptsCount: number
}): string {
  const rows = options.tools
    .map((t) => {
      const dec = options.policy.evaluateTool({ name: t.name, namespace: t.namespace, access: t.access })
      return `<li><code>${escapeHtml(t.name)}</code> [${escapeHtml(t.namespace)}:${escapeHtml(t.access)}] - ${
        dec.allowed ? 'allowed' : escapeHtml(dec.code ?? 'DENIED')
      }</li>`
    })
    .join('')
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${escapeHtml(options.nonce)}';" />
  <title>${escapeHtml(options.title)}</title>
</head>
<body data-module="unimcp" style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 14px;">
  <h2>${escapeHtml(options.title)}</h2>
  <h3>连接 TableDB 和 GraphDB</h3>
  <p>通过 Node.js 和本机 UniGateway 访问数据集。默认只读，受管网关需要代理身份。授权后可按网关策略写入。</p>
  <button type="button" id="copy-stdio">复制 VS Code MCP 配置</button>
  <p>将配置合并到 mcp.json 的 servers 中。配置不包含凭据。</p>
  <script nonce="${escapeHtml(options.nonce)}">
    const vscode = acquireVsCodeApi()
    document.getElementById('copy-stdio').onclick = () => vscode.postMessage({ type: 'copyStdioConfig' })
  </script>
  <h3>宿主内部工具策略</h3>
  <p>Workspace: <code>${escapeHtml(options.workspaceId)}</code> | readOnly: <code>${String(options.policy.readOnly)}</code> | receipts: ${options.receiptsCount}</p>
  <p>Namespace isolation enforced (unimcp.* policy; startupSecretProbeCount=0).</p>
  <ul>${rows}</ul>
</body>
</html>`
}

function accessToPermission(access: ToolAccessLevel): AgentExecutionPermission {
  if (access === 'write') return 'mcp.write'
  if (access === 'execute') return 'mcp.execute'
  return 'mcp.read'
}

export async function setup(api: SubpluginApi): Promise<void> {
  const ui = api.hostService<VscodeUiHostFacade>('union.vscodeUi')
  const bus = api.hostService<ContextBusFacade>('union.contextBus')
  const capabilities = api.hostService<CapabilitiesFacade>('union.capabilities')
  const commands = api.hostService<CommandsFacade>('union.commands')
  const selection = api.hostService<SelectionFacade>('union.selection')
  ui.getModuleMetadata(moduleId)

  const initialWs = bus.getActiveWorkspace()
  let activeWorkspaceId = initialWs?.workspaceId || 'empty-window'
  let disposed = false
  const secretGate = new SecretProbeGate()

  // Standalone unimcp grant ledger (works even when uniidentity & uniagents are disabled)
  const standaloneLedger = new GrantLedger({
    workspaceId: activeWorkspaceId,
    identityId: 'unimcp-standalone',
  })

  const policyByWs = new Map<string, UniMcpPolicy>()
  const receiptsByWs = new Map<string, McpCallReceipt[]>()
  const writebackStoreByWs = new Map<string, Record<string, unknown>>()
  const openPanels = new Set<VscodeWebviewPanelLike>()
  const disposables: VscodeDisposable[] = []

  const getPolicy = (wsId = activeWorkspaceId): UniMcpPolicy => {
    let pol = policyByWs.get(wsId)
    if (!pol) {
      pol = new UniMcpPolicy({ readOnly: false })
      policyByWs.set(wsId, pol)
    }
    return pol
  }

  const syncSessionBridge = (wsId: string): void => {
    try {
      const bridge = api.hostService<SessionBridgeFacade>('union.sessionBridge')
      bridge.openSession({ moduleId, workspaceId: wsId })
    } catch {
      // Optional in unit fixtures.
    }
  }
  syncSessionBridge(activeWorkspaceId)

  let syntheticExecutor:
    | ((req: {
        readonly toolName: string
        readonly namespace: ToolNamespace
        readonly access: ToolAccessLevel
        readonly args: Record<string, unknown>
        readonly workspaceId: string
      }) => Promise<unknown> | unknown)
    | null = null

  const listToolsForWorkspace = (wsId = activeWorkspaceId) => {
    const policy = getPolicy(wsId)
    return Object.freeze(
      DEFAULT_TOOLS.map((t) => {
        const decision = policy.evaluateTool({
          name: t.name,
          namespace: t.namespace,
          access: t.access,
        })
        return Object.freeze({
          ...t,
          allowedByPolicy: decision.allowed,
          ...(decision.code ? { denialCode: decision.code } : {}),
        })
      }),
    )
  }

  const resolveToolSpec = (rawName: string, rawNs?: string): McpToolSpec => {
    const cleanName = String(rawName ?? '').trim()
    const matched = DEFAULT_TOOLS.find(
      (t) =>
        t.name === cleanName ||
        t.name.replace(/^unimcp\./, 'union_').replace(/\./g, '_') === cleanName,
    )
    if (matched) return matched

    const inferredNs =
      (rawNs?.trim().toLowerCase() as ToolNamespace | undefined) ||
      (cleanName.startsWith('unimcp.') ? (cleanName.split('.')[1] as ToolNamespace) : ('unknown' as ToolNamespace))
    // Will fail namespace isolation if foreign/unknown
    return {
      name: cleanName,
      namespace: inferredNs,
      access: 'read',
      description: 'Dynamic or foreign tool target',
    }
  }

  const callTool = async (input: {
    readonly toolName: string
    readonly namespace?: string
    readonly args?: Record<string, unknown>
    readonly grantId?: string | null
    readonly delegationTokenId?: string | null
    readonly workspaceId?: string
    readonly writebackKey?: string
    readonly [key: string]: unknown
  }): Promise<McpCallReceipt> => {
    assertNoForbiddenAdminOrSecretInput(input, moduleId, standaloneLedger.getCanarySecrets())

    const reqWs = (input.workspaceId ?? activeWorkspaceId).trim()
    if (reqWs !== activeWorkspaceId) {
      throw new BatchAgentsError(
        'WORKSPACE_MISMATCH',
        moduleId,
        `MCP call workspace mismatch (${reqWs} != ${activeWorkspaceId})`,
      )
    }

    const spec = resolveToolSpec(input.toolName, input.namespace)
    const policy = getPolicy(reqWs)
    const policyAllowedNs = policy.allowedNamespaces ? [...policy.allowedNamespaces] : null
    assertUnimcpNamespaceIsolation(spec.name, spec.namespace, policyAllowedNs)

    const policyDecision = policy.evaluateTool({
      name: spec.name,
      namespace: spec.namespace,
      access: spec.access,
    })
    if (!policyDecision.allowed) {
      throw new BatchAgentsError(
        (policyDecision.code as BatchAgentsError['code']) || 'FORBIDDEN',
        moduleId,
        policyDecision.reason ?? `Tool "${spec.name}" denied by UniMCP policy`,
        { details: { policyCode: policyDecision.code, toolName: spec.name, namespace: spec.namespace } },
      )
    }

    const requiredPermission = accessToPermission(spec.access)
    let authKind: 'standalone-grant' | 'delegation-token' = 'standalone-grant'
    let resolvedGrantId = ''
    let resolvedDelegationId: string | undefined

    if (input.delegationTokenId) {
      authKind = 'delegation-token'
      resolvedDelegationId = String(input.delegationTokenId)
      const identityState = capabilities.getModule('union.uniidentity')?.state
      if (!identityState || identityState === 'disabled' || identityState === 'failed') {
        throw new BatchAgentsError(
          'DEPENDENCY_DISABLED',
          moduleId,
          `Cannot validate delegated token: uniidentity is ${identityState ?? 'unavailable'}`,
        )
      }
      if (identityState !== 'active') {
        throw new BatchAgentsError('REVOKED', moduleId, 'uniidentity is inactive; delegation cannot be verified')
      }
      let res = await commands.forwardCommand<{ grantId: string; readOnly?: boolean }>(
        api.id,
        'uniidentity.runtime.consumeDelegation',
        [
          resolvedDelegationId,
          {
            targetModuleId: moduleId,
            requiredPermission,
            workspaceId: reqWs,
            mcpNamespace: spec.namespace,
            mcpToolName: spec.name,
          },
        ],
      )
      for (let retry = 0; retry < 4 && !res.ok && (res.error?.code === 'NOT_FOUND' || res.error?.code === 'COMMAND_UNAVAILABLE'); retry += 1) {
        await Promise.resolve()
        res = await commands.forwardCommand<{ grantId: string; readOnly?: boolean }>(
          api.id,
          'uniidentity.runtime.consumeDelegation',
          [
            resolvedDelegationId,
            {
              targetModuleId: moduleId,
              requiredPermission,
              workspaceId: reqWs,
              mcpNamespace: spec.namespace,
              mcpToolName: spec.name,
            },
          ],
        )
      }
      if (!res.ok || !res.value) {
        const err = res.error as (Error & { code?: string; cause?: { code?: string; message?: string } }) | undefined
        const code = (err?.cause?.code || err?.code || 'REVOKED') as BatchAgentsError['code']
        throw new BatchAgentsError(
          code,
          moduleId,
          err?.cause?.message ?? err?.message ?? 'Delegated MCP authorization rejected',
        )
      }
      if (res.value.readOnly && (spec.access === 'write' || spec.access === 'execute')) {
        throw new BatchAgentsError(
          'READ_ONLY_VIOLATION',
          moduleId,
          `Delegated token is readOnly and cannot run ${spec.access} tool "${spec.name}"`,
        )
      }
      resolvedGrantId = res.value.grantId
    } else {
      const grant = standaloneLedger.verifyGrant({
        grantId: input.grantId ?? null,
        moduleId,
        workspaceId: reqWs,
        requiredPermission,
        mcpNamespace: spec.namespace,
        mcpToolName: spec.name,
      })
      if (grant.readOnly && (spec.access === 'write' || spec.access === 'execute')) {
        throw new BatchAgentsError(
          'READ_ONLY_VIOLATION',
          moduleId,
          `Grant ${grant.grantId} is readOnly and cannot execute ${spec.access} tool "${spec.name}"`,
        )
      }
      resolvedGrantId = grant.grantId
    }

    const args = sanitizeBatchData(
      input.args && typeof input.args === 'object' ? input.args : {},
      standaloneLedger.getCanarySecrets(),
      standaloneLedger.getCanaryPaths(),
    )

    const rawResult = syntheticExecutor
      ? await syntheticExecutor({
          toolName: spec.name,
          namespace: spec.namespace,
          access: spec.access,
          args,
          workspaceId: reqWs,
        })
      : {
          toolName: spec.name,
          namespace: spec.namespace,
          access: spec.access,
          workspaceId: reqWs,
          status: 'COMPLETED',
          echo: args,
        }

    // Re-verify workspace & authorization state BEFORE writeback so in-flight calls cannot write after revoke/switch
    if (disposed || reqWs !== activeWorkspaceId) {
      throw new BatchAgentsError(
        'WORKSPACE_MISMATCH',
        moduleId,
        `In-flight MCP writeback rejected because workspace switched (${reqWs} -> ${activeWorkspaceId})`,
      )
    }
    if (authKind === 'standalone-grant') {
      standaloneLedger.verifyGrant({
        grantId: resolvedGrantId,
        moduleId,
        workspaceId: reqWs,
        requiredPermission,
        mcpNamespace: spec.namespace,
        mcpToolName: spec.name,
      })
    } else {
      const identityState = capabilities.getModule('union.uniidentity')?.state
      if (identityState !== 'active') {
        throw new BatchAgentsError(
          'REVOKED',
          moduleId,
          'In-flight MCP writeback rejected: uniidentity disabled or inactive',
        )
      }
      const recheck = await commands.forwardCommand(api.id, 'uniidentity.runtime.verifyGrant', [
        {
          grantId: resolvedGrantId,
          moduleId,
          workspaceId: reqWs,
          requiredPermission,
          mcpNamespace: spec.namespace,
          mcpToolName: spec.name,
        },
      ])
      if (!recheck.ok) {
        const err = recheck.error as (Error & { code?: string; cause?: { code?: string; message?: string } }) | undefined
        const code = (err?.cause?.code || err?.code || 'REVOKED') as BatchAgentsError['code']
        throw new BatchAgentsError(
          code,
          moduleId,
          err?.cause?.message ?? err?.message ?? 'In-flight MCP writeback rejected because grant was revoked',
        )
      }
    }

    const sanitizedResult = sanitizeBatchData(
      rawResult,
      standaloneLedger.getCanarySecrets(),
      standaloneLedger.getCanaryPaths(),
    )
    const now = standaloneLedger.now()
    const receiptId = `mcprec_${createHash('sha256')
      .update(`${reqWs}:${spec.name}:${now}:${randomBytes(6).toString('hex')}`)
      .digest('hex')
      .slice(0, 14)}`

    const receipt: McpCallReceipt = Object.freeze({
      receiptId,
      toolName: spec.name,
      namespace: spec.namespace,
      access: spec.access,
      workspaceId: reqWs,
      authorizationKind: authKind,
      grantId: resolvedGrantId,
      ...(resolvedDelegationId ? { delegationTokenId: resolvedDelegationId } : {}),
      ok: true,
      result: sanitizedResult,
      invokedAt: now,
    })

    const wsReceipts = receiptsByWs.get(reqWs) ?? []
    wsReceipts.push(receipt)
    receiptsByWs.set(reqWs, wsReceipts)

    if (input.writebackKey) {
      const wb = writebackStoreByWs.get(reqWs) ?? {}
      wb[sanitizeBatchText(input.writebackKey)] = sanitizedResult
      writebackStoreByWs.set(reqWs, wb)
    }

    selection.emitSelection({
      moduleId,
      kind: 'custom',
      itemIds: [receiptId],
      primaryId: receiptId,
      metadata: {
        toolName: spec.name,
        namespace: spec.namespace,
        workspaceId: reqWs,
      },
    })

    return receipt
  }

  const getPublicState = () => {
    const policy = getPolicy(activeWorkspaceId)
    return sanitizeBatchData(
      {
        moduleId,
        canonicalId: api.id,
        workspaceId: activeWorkspaceId,
        startupSecretProbeCount: secretGate.startupProbeCount,
        policy: policy.describe(),
        tools: listToolsForWorkspace(activeWorkspaceId),
        receipts: receiptsByWs.get(activeWorkspaceId) ?? [],
        writebacks: writebackStoreByWs.get(activeWorkspaceId) ?? {},
        independentOfUniAgents: true,
      },
      standaloneLedger.getCanarySecrets(),
      standaloneLedger.getCanaryPaths(),
    )
  }

  const copyStdioConfig = async () => {
    const ok = await ui.copyMcpStdioConfig().catch(() => false)
    void ui.showNotification(ok
      ? 'UniMCP · 已复制配置。请合并到 VS Code 的 mcp.json 中，保留已有服务器。'
      : 'UniMCP · 无法写入剪贴板，请检查 VS Code 剪贴板权限。')
    return { ok, moduleId, commandId: 'unimcp.copyStdioConfig' }
  }
  api.registerContribution('command', 'unimcp.copyStdioConfig', copyStdioConfig)

  const openDashboardPanel = (title = 'UniConsole / UniMCP'): VscodeWebviewPanelLike => {
    const nonce = randomBytes(16).toString('base64')
    const panel = ui.openSkeletonPanel({
      moduleId,
      viewType: DASHBOARD_VIEW_TYPE,
      title,
      html: '',
    })
    panel.webview.options = { enableScripts: true }
    const listener = panel.webview.onDidReceiveMessage?.((rawMsg: unknown) => {
      const msg = (rawMsg && typeof rawMsg === 'object' ? rawMsg : {}) as Record<string, unknown>
      if (msg.type === 'copyStdioConfig') return copyStdioConfig()
      if (msg.type === 'ready') {
        void panel.webview.postMessage?.({ type: 'state', state: getPublicState() })
      }
    })
    if (listener) disposables.push(listener)
    panel.webview.html = renderUniConsoleHtml({
      title,
      nonce,
      workspaceId: activeWorkspaceId,
      policy: getPolicy(activeWorkspaceId),
      tools: DEFAULT_TOOLS,
      receiptsCount: (receiptsByWs.get(activeWorkspaceId) ?? []).length,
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
        standaloneLedger.switchWorkspace(nextWs)
        syncSessionBridge(nextWs)
      }
    }),
  )

  const runtimeCmds: Array<[string, (...args: unknown[]) => unknown]> = [
    ['unimcp.runtime.getState', () => getPublicState()],
    ['unimcp.runtime.listTools', () => listToolsForWorkspace(activeWorkspaceId)],
    [
      'unimcp.runtime.callTool',
      (raw?: unknown) => callTool((raw && typeof raw === 'object' ? raw : {}) as Parameters<typeof callTool>[0]),
    ],
    [
      'unimcp.runtime.executeDelegated',
      (raw?: unknown) => callTool((raw && typeof raw === 'object' ? raw : {}) as Parameters<typeof callTool>[0]),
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
    standaloneLedger.revokeAll('UniMCP deactivated')
    syntheticExecutor = null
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

  const panelCommands: Array<[string, string]> = [
    ['uniconsole.open', 'UniConsole Workbench'],
    ['uniconsole.openRpcMonitor', 'UniConsole RPC Monitor'],
    ['uniconsole.openCli', 'UniConsole CLI'],
    ['uniconsole.openProtocolRef', 'UniConsole Protocol Reference'],
    ['uniconsole.openCostUsage', 'UniConsole Cost & Usage'],
    ['unimcp.openDashboard', 'UniMCP Dashboard'],
  ]
  for (const [cmdId, title] of panelCommands) {
    api.registerContribution('command', cmdId, async () => {
      ensureRuntimeCmds()
      openDashboardPanel(title)
      return { ok: true, moduleId, canonicalId: api.id, commandId: cmdId, state: getPublicState() }
    })
  }

  const infoCommands = [
    'uniconsole.safeRestart',
    'unimcp.quickMenu',
    'unimcp.inspectCompanionContext',
    'unimcp.diagnoseEnvironment',
    'unimcp.tuneSettings',
    'unimcp.applyPreset',
  ]
  for (const cmdId of infoCommands) {
    api.registerContribution('command', cmdId, async () => ({
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: cmdId,
      workspaceId: activeWorkspaceId,
      policy: getPolicy(activeWorkspaceId).describe(),
    }))
  }

  api.registerContribution('command', 'unimcp.mcpListTools', async () => {
    ensureRuntimeCmds()
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'unimcp.mcpListTools',
      tools: listToolsForWorkspace(activeWorkspaceId),
      policy: getPolicy(activeWorkspaceId).describe(),
    }
  })

  api.registerContribution('command', 'unimcp.mcpCallTool', async (raw?: unknown) => {
    ensureRuntimeCmds()
    const input = (raw && typeof raw === 'object' ? raw : {}) as Parameters<typeof callTool>[0]
    const receipt = await callTool(input)
    return {
      ok: true,
      moduleId,
      canonicalId: api.id,
      commandId: 'unimcp.mcpCallTool',
      receipt,
    }
  })

  api.registerContribution('view', 'uniconsole.sidebar', (rawView: unknown) => {
    const webviewView = rawView as VscodeWebviewViewLike
    const nonce = randomBytes(16).toString('base64')
    webviewView.webview.options = { enableScripts: true }
    const listener = webviewView.webview.onDidReceiveMessage?.((rawMsg: unknown) => {
      const msg = (rawMsg && typeof rawMsg === 'object' ? rawMsg : {}) as Record<string, unknown>
      if (msg.type === 'copyStdioConfig') return copyStdioConfig()
      if (msg.type === 'ready') {
        void webviewView.webview.postMessage?.({ type: 'state', state: getPublicState() })
      }
    })
    if (listener) disposables.push(listener)
    webviewView.webview.html = renderUniConsoleHtml({
      title: 'UniConsole Sidebar',
      nonce,
      workspaceId: activeWorkspaceId,
      policy: getPolicy(activeWorkspaceId),
      tools: DEFAULT_TOOLS,
      receiptsCount: (receiptsByWs.get(activeWorkspaceId) ?? []).length,
    })
    return { ok: true, viewId: 'uniconsole.sidebar', type: 'webview' }
  })

  api.registerContribution('event', 'unimcp.session', async (rawAction?: unknown) => {
    ensureRuntimeCmds()
    const req = (rawAction && typeof rawAction === 'object' ? rawAction : { action: 'getState' }) as Record<
      string,
      unknown
    >
    switch (req.action) {
      case 'getState':
        return getPublicState()
      case 'listTools':
        return listToolsForWorkspace(typeof req.workspaceId === 'string' ? req.workspaceId : activeWorkspaceId)
      case 'setPolicy': {
        const cfg = (req.policy && typeof req.policy === 'object' ? req.policy : {}) as UniMcpPolicyConfig
        const pol = new UniMcpPolicy(cfg)
        policyByWs.set(activeWorkspaceId, pol)
        return pol.describe()
      }
      case 'authorize':
        return standaloneLedger.issueGrant({
          workspaceId: typeof req.workspaceId === 'string' ? req.workspaceId : activeWorkspaceId,
          identityId: 'unimcp-standalone',
          explicitUserConsent: req.explicitUserConsent === true,
          userCancelled: req.userCancelled === true,
          purpose: typeof req.purpose === 'string' ? req.purpose : 'UniMCP standalone tool authorization',
          permissions: Array.isArray(req.permissions)
            ? (req.permissions as AgentExecutionPermission[])
            : [],
          allowedNamespaces: Array.isArray(req.allowedNamespaces) ? req.allowedNamespaces.map(String) : undefined,
          deniedTools: Array.isArray(req.deniedTools) ? req.deniedTools.map(String) : undefined,
          readOnly: req.readOnly === true,
          ttlMs: typeof req.ttlMs === 'number' ? req.ttlMs : undefined,
        })
      case 'revokeGrant':
        return standaloneLedger.revokeGrant(String(req.grantId ?? ''), typeof req.reason === 'string' ? req.reason : undefined)
      case 'setExecutor':
        syntheticExecutor = typeof req.executor === 'function' ? (req.executor as typeof syntheticExecutor) : null
        return { ok: true }
      case 'callTool':
        return callTool(req as Parameters<typeof callTool>[0])
      case 'registerCanary':
        standaloneLedger.registerCanary(String(req.value ?? ''), req.kind === 'path' ? 'path' : 'secret')
        return { ok: true }
      case 'getWritebacks':
        return sanitizeBatchData(writebackStoreByWs.get(activeWorkspaceId) ?? {})
      default:
        return getPublicState()
    }
  })
}
