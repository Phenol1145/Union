import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  FRONTEND_SDK_API_VERSION,
  SubpluginError,
  type SubpluginApi,
} from '../packages/subplugin-sdk/dist/index.js'
import {
  UniMcpPolicy,
  UniMcpServer,
  createUnionToolCatalog,
} from '../packages/uni-mcp/dist/index.js'
import { createSdkBackedWorkbenchHost } from '../apps/unimap-desktop/desktop/adapters/sdkHostBridge.js'
import { createStandaloneWorkbenchHost } from '../apps/unimap-desktop/desktop/adapters/standaloneHost.js'
import {
  AgentsBatchError,
  createAgentsWorkbenchBatchRuntime,
  parseSkillFrontmatter,
  rejectManagementUiAuthorizationProxy,
} from '../apps/unimap-desktop/desktop/modules/agents/index.js'

const REPO_ROOT = resolve(__dirname, '..')

describe('Standalone Workbench Batch #132: UniIdentity, UniSkills, UniAgents, UniMCP', () => {
  it('registers and lazily activates all 4 modules on both StandaloneWorkbenchHost and SdkBackedWorkbenchHost without vscode/node imports', async () => {
    const batch = createAgentsWorkbenchBatchRuntime({ workspaceId: 'ws-host-check' })
    const standaloneHost = batch.registerIntoHost(
      createStandaloneWorkbenchHost({ hostServices: batch.services.toSubpluginHostServices() }),
    )

    expect(standaloneHost.listRegistered()).toHaveLength(4)
    expect(standaloneHost.listActive()).toHaveLength(0)
    expect(batch.ledger.getStartupCredentialProbes()).toBe(0)

    await standaloneHost.trigger('command:uniidentity.open')
    expect(standaloneHost.isActive('union.uniidentity')).toBe(true)
    expect(standaloneHost.isActive('union.unimcp')).toBe(false)

    const idSnap = await standaloneHost.invokeContribution<{ moduleId: string; startupCredentialProbes: number }>(
      'command',
      'uniidentity.open',
    )
    expect(idSnap.moduleId).toBe('uniidentity')
    expect(idSnap.startupCredentialProbes).toBe(0)

    await standaloneHost.trigger('command:uniskills.open')
    await standaloneHost.trigger('command:uniagents.open')
    await standaloneHost.trigger('command:unimcp.open')
    expect(standaloneHost.listActive()).toHaveLength(4)

    // SdkBackedWorkbenchHost (Cordis 4.0.0-rc.16) compatibility + retired API check
    const { host: sdkHost, runtime: sdkRuntime } = createSdkBackedWorkbenchHost({ resourceBaseDir: REPO_ROOT })
    const mods = batch.createSubpluginModules()
    const capturedApis: SubpluginApi[] = []
    const entries = batch.services.capabilities.listBusinessEntries().filter(e =>
      ['uniidentity', 'uniskills', 'uniagents', 'unimcp'].includes(e.moduleId),
    )
    for (const entry of entries) {
      sdkHost.register({
        manifest: entry.manifest,
        load: async () => ({
          setup(api) {
            capturedApis.push(api)
            mods[entry.moduleId as keyof typeof mods].setup(api)
          },
        }),
      })
    }

    await sdkHost.trigger('command:unimcp.open')
    expect(sdkHost.isActive('union.unimcp')).toBe(true)
    await sdkHost.deactivate('union.unimcp')
    expect(sdkHost.isActive('union.unimcp')).toBe(false)
    expect(() => capturedApis[0].hostService('union.workbench.window')).toThrowError(SubpluginError)

    await sdkRuntime.dispose()
    await sdkHost.dispose()
    await standaloneHost.dispose()
    await batch.dispose()

    // Ensure zero vscode or node:* imports in browser-facing agents module files
    const agentFiles = [
      'apps/unimap-desktop/desktop/modules/agents/security.ts',
      'apps/unimap-desktop/desktop/modules/agents/uniidentity.ts',
      'apps/unimap-desktop/desktop/modules/agents/uniskills.ts',
      'apps/unimap-desktop/desktop/modules/agents/uniagents.ts',
      'apps/unimap-desktop/desktop/modules/agents/unimcp.ts',
      'apps/unimap-desktop/desktop/modules/agents/runtime.ts',
      'apps/unimap-desktop/desktop/modules/agents/index.ts',
    ]
    for (const rel of agentFiles) {
      const src = readFileSync(resolve(REPO_ROOT, rel), 'utf8')
      expect(src).not.toMatch(/from\s+['"]vscode['"]/)
      expect(src).not.toMatch(/\bacquireVsCodeApi\s*\(/)
      expect(src).not.toMatch(/from\s+['"]node:/)
    }
    expect(FRONTEND_SDK_API_VERSION).toBe(1)
  })

  it('enforces zero startup credential probes and proves presenting identity or skills grants zero tool permissions', async () => {
    const batch = createAgentsWorkbenchBatchRuntime({ workspaceId: 'ws-alpha' })
    expect(batch.ledger.getStartupCredentialProbes()).toBe(0)

    // Create, toggle, reorder, select, and compose synthetic identity
    const customId = batch.uniidentity.createIdentity({
      name: 'Research Synth',
      description: 'Synthetic identity for permission-boundary test',
      fragments: {
        'SYSTEM.md': 'Rule 1: Always verify.',
        'SOUL.md': 'Tone: Objective.',
        'WORLD.md': 'Scope: Synthetic.',
      },
    })
    batch.uniidentity.setFragmentEnabled(customId.id, 'SOUL.md', false)
    const reordered = batch.uniidentity.updateFragmentOrder(customId.id, ['WORLD.md', 'SYSTEM.md'])
    expect(reordered.order.slice(0, 2)).toEqual(['WORLD.md', 'SYSTEM.md'])

    const selection = batch.uniidentity.selectIdentity(customId.id)
    expect(selection.grantedToolPermissions).toEqual([])
    expect(selection.authorizationRequiredForExecution).toBe(true)
    expect(selection.composed.includedFiles).toEqual(['WORLD.md', 'SYSTEM.md'])
    expect(selection.composed.mcpAuthorized).toBe(false)
    expect(selection.composed.agentExecutionAuthorized).toBe(false)
    expect(selection.composed.compositionSha256).toHaveLength(64)

    // Parse & register synthetic SKILL.md and reorder skills
    const parsedSkill = parseSkillFrontmatter([
      '---',
      'name: evidence-audit',
      'description: Audit synthetic evidence tables',
      'category: analysis',
      'version: 1.2.0',
      'tags: [audit, synthetic]',
      '---',
      '',
      '# Evidence Audit',
      'Verify every claim against receipts.',
    ].join('\n'))
    expect(parsedSkill.hasFrontmatter).toBe(true)
    expect(parsedSkill.category).toBe('analysis')
    expect(parsedSkill.tags).toEqual(['audit', 'synthetic'])

    const registeredSkill = batch.uniskills.registerSkillFromMarkdown({
      name: 'evidence-audit',
      markdown: [
        '---',
        'name: evidence-audit',
        'description: Audit synthetic evidence tables',
        'category: analysis',
        '---',
        'Body',
      ].join('\n'),
    })
    const ordered = batch.uniskills.orderSkills([registeredSkill.id, 'skill_domain_modeling'])
    expect(ordered[0].id).toBe(registeredSkill.id)
    expect(ordered[0].executionAuthorized).toBe(false)
    expect(batch.ledger.getStartupCredentialProbes()).toBe(0)

    // Any startup credential/keychain probe attempt is counted and blocked with FORBIDDEN
    expect(() => batch.ledger.blockStartupCredentialProbe('uniidentity', 'SecretStorage.get')).toThrowError(
      AgentsBatchError,
    )
    expect(batch.ledger.getStartupCredentialProbes()).toBe(1)

    // Attempting execution without explicit user authorization MUST fail with AUTHORIZATION_REQUIRED
    const agent = batch.uniagents.instantiateScopedAgent({ typeName: 'UnionAgent' })
    await expect(
      batch.uniskills.invokeSkill({ skillIdOrName: 'evidence-audit', agent }),
    ).rejects.toMatchObject({ code: 'AUTHORIZATION_REQUIRED' })

    await expect(
      batch.uniagents.dispatchTask({ worker: 'union', objective: 'Run unapproved task' }),
    ).rejects.toMatchObject({ code: 'AUTHORIZATION_REQUIRED' })

    await expect(
      batch.unimcp.authorizeAndCallTool({ toolName: 'union_vault_info' }),
    ).rejects.toMatchObject({ code: 'AUTHORIZATION_REQUIRED' })

    // Explicit consent=false is also rejected
    expect(() =>
      batch.authorize({
        identityId: customId.id,
        explicitUserConsent: false,
        permissions: ['mcp.read'],
      }),
    ).toThrowError(AgentsBatchError)

    await batch.dispose()
  })

  it('executes scoped skill, model task, and MCP calls with explicit authorization, policy enforcement, and real @uni/uni-mcp parity', async () => {
    const batch = createAgentsWorkbenchBatchRuntime({
      workspaceId: 'ws-exec',
      mcpPolicy: {
        readOnly: true,
        allowedNamespaces: ['vault', 'pointer', 'agents', 'dataset'],
        deniedTools: ['union_pointer_query'],
      },
    })

    const sel = batch.uniidentity.selectIdentity('synth-architect')
    const grant = batch.authorize({
      identityId: sel.identity.id,
      explicitUserConsent: true,
      permissions: ['skill.invoke', 'agent.dispatch', 'mcp.read', 'mcp.write', 'mcp.execute'],
      allowedSkills: ['domain-modeling', 'restricted-ext-skill'],
      allowedNamespaces: ['vault', 'pointer', 'agents', 'dataset', 'ptc', 'search'],
    })

    // 1. Skill execution via @uni/uniagents SkillEngine
    const unionAgent = batch.uniagents.instantiateScopedAgent({
      typeName: 'UnionAgent',
      overrides: { allowedSkills: ['domain-modeling'] },
    })
    const skillReceipt = await batch.uniskills.invokeSkill({
      skillIdOrName: 'domain-modeling',
      args: { domain: 'UnionWorkbench' },
      agent: unionAgent,
      grantId: grant.grantId,
    })
    expect(skillReceipt.ok).toBe(true)
    expect(skillReceipt.workspaceId).toBe('ws-exec')
    expect(skillReceipt.identityId).toBe('synth-architect')

    // Missing extension or disallowed skill rejected cleanly
    batch.uniskills.registerSkillFromMarkdown({
      name: 'restricted-ext-skill',
      markdown: [
        '---',
        'name: restricted-ext-skill',
        'description: Needs union.unichem',
        'requiredExtensions: [union.unichem]',
        '---',
        'Needs ext',
      ].join('\n'),
    })
    await expect(
      batch.uniskills.invokeSkill({
        skillIdOrName: 'restricted-ext-skill',
        agent: unionAgent,
        grantId: grant.grantId,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })

    // 2. Agent model task dispatch + receipt + telemetry + memory (no Management UI)
    const taskReceipt = await batch.uniagents.dispatchTask({
      worker: 'design',
      objective: 'Model UniIdentity and UniMCP scoped boundaries',
      modelOverrides: { provider: 'synthetic-provider', model: 'synth-reasoner-v2', variant: 'high' },
      grantId: grant.grantId,
    })
    expect(taskReceipt.status).toBe('COMPLETED')
    expect(taskReceipt.taskPointer).toMatch(/^unisess:\/\/agent_task\//)
    expect(taskReceipt.model.model).toBe('synth-reasoner-v2')
    expect(batch.uniagents.listReceipts('ws-exec')).toHaveLength(1)
    expect(batch.uniagents.queryMemories('ws-exec', 'UniIdentity').length).toBeGreaterThanOrEqual(1)

    // 3. UniMCP JSON-RPC & UniMcpPolicy enforcement
    const initResp = await batch.unimcp.handleJsonRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', clientInfo: { name: 'workbench-test' } },
    })
    expect((initResp?.result as { protocolVersion: string }).protocolVersion).toBe('2025-03-26')

    const listResp = await batch.unimcp.handleJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    const listedNames = (listResp?.result as { tools: Array<{ name: string }> }).tools.map(t => t.name)
    expect(listedNames).toContain('union_vault_info')
    expect(listedNames).not.toContain('union_pointer_query') // deniedTools
    expect(listedNames).not.toContain('union_dataset_write') // readOnly
    expect(listedNames).not.toContain('union_ptc_execute') // readOnly + namespace

    const readCallResp = await batch.unimcp.handleJsonRpc(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'union_vault_info', arguments: {} },
      },
      grant.grantId,
    )
    expect((readCallResp?.result as { isError?: boolean }).isError).toBeUndefined()

    // Negative policy denials: readOnly blocks write/execute; deniedTools blocks tool; namespace whitelist blocks search
    await expect(
      batch.unimcp.authorizeAndCallTool({
        toolName: 'union_dataset_write',
        args: { path: 'x.json', content: '{}' },
        grantId: grant.grantId,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', details: { policyCode: 'READ_ONLY_VIOLATION' } })

    await expect(
      batch.unimcp.authorizeAndCallTool({
        toolName: 'union_pointer_query',
        grantId: grant.grantId,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', details: { policyCode: 'TOOL_DENIED' } })

    await expect(
      batch.unimcp.authorizeAndCallTool({
        toolName: 'union_search_query',
        grantId: grant.grantId,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', details: { policyCode: 'NAMESPACE_NOT_ALLOWED' } })

    // Cross-check parity with full @uni/uni-mcp UniMcpServer in Node
    const mockGatewayClient = {
      vault: { info: async () => ({ root: 'virtual://ws-exec', files: 2 }) },
    } as never
    const realMcpServer = new UniMcpServer({
      client: mockGatewayClient,
      policy: new UniMcpPolicy({
        readOnly: true,
        allowedNamespaces: ['vault', 'agents'],
      }),
      tools: createUnionToolCatalog().filter(t => ['vault', 'dataset', 'ptc'].includes(t.namespace)),
    })
    const realTools = realMcpServer.listTools().tools.map(t => t.name)
    expect(realTools).toContain('union_vault_list')
    expect(realTools).not.toContain('union_vault_write')
    expect(realTools).not.toContain('union_dataset_save')
    expect(realTools).not.toContain('union_ptc_execute')

    await batch.dispose()
  })

  it('rejects Management UI proxies, admin credentials, and SecretStorage injections (negative)', async () => {
    expect(() =>
      createAgentsWorkbenchBatchRuntime({ adminToken: 'mgmt_secret_123' }),
    ).toThrowError(AgentsBatchError)

    expect(() =>
      createAgentsWorkbenchBatchRuntime({ managementSession: { id: 'm1' } }),
    ).toThrowError(AgentsBatchError)

    const batch = createAgentsWorkbenchBatchRuntime({ workspaceId: 'ws-sec' })
    batch.uniidentity.selectIdentity('synth-architect')

    expect(() =>
      batch.authorize({
        identityId: 'synth-architect',
        explicitUserConsent: true,
        permissions: ['mcp.read'],
        useManagementUi: true,
      } as never),
    ).toThrowError(AgentsBatchError)

    expect(() =>
      batch.authorize({
        identityId: 'synth-architect',
        explicitUserConsent: true,
        permissions: ['mcp.read'],
        managementUrl: 'http://127.0.0.1:47290/management',
      } as never),
    ).toThrowError(AgentsBatchError)

    expect(() => rejectManagementUiAuthorizationProxy('uniidentity')).toThrowError(AgentsBatchError)
    await batch.dispose()
  })

  it('blocks calls and invalidates replay on grant revocation (REVOKED), expiry (SESSION_EXPIRED), identity switch, and workspace switch (WORKSPACE_MISMATCH)', async () => {
    let clock = 1_000_000
    let resolveInFlight!: () => void
    const inFlightStarted = new Promise<void>(resolve => {
      resolveInFlight = resolve
    })
    let releaseInFlight!: () => void
    const inFlightGate = new Promise<void>(resolve => {
      releaseInFlight = resolve
    })

    const batch = createAgentsWorkbenchBatchRuntime({
      workspaceId: 'ws-one',
      nowFn: () => clock,
      gatewayDispatchFn: async payload => {
        resolveInFlight()
        await inFlightGate
        return { summary: `remote done ${payload.operationId}`, status: 'COMPLETED' }
      },
    })

    batch.uniidentity.selectIdentity('synth-architect')
    const grant1 = batch.authorize({
      identityId: 'synth-architect',
      explicitUserConsent: true,
      permissions: ['skill.invoke', 'agent.dispatch', 'mcp.read'],
      ttlMs: 5_000,
    })

    // 1. In-flight task invalidated by revocation before completion
    const pendingTask = batch.uniagents.dispatchTask({
      worker: 'union',
      objective: 'Slow task interrupted by revoke',
      grantId: grant1.grantId,
    })
    await inFlightStarted
    expect(batch.revokeGrant(grant1.grantId, 'user revoked mid-flight')).toBe(true)
    releaseInFlight()
    await expect(pendingTask).rejects.toMatchObject({ code: 'REVOKED' })

    // Replaying revoked grant immediately fails with REVOKED
    await expect(
      batch.unimcp.authorizeAndCallTool({ toolName: 'union_vault_info', grantId: grant1.grantId }),
    ).rejects.toMatchObject({ code: 'REVOKED' })

    // 2. Session TTL expiration blocks further calls & replay with SESSION_EXPIRED
    const grant2 = batch.authorize({
      identityId: 'synth-architect',
      explicitUserConsent: true,
      permissions: ['mcp.read', 'agent.dispatch'],
      ttlMs: 2_000,
    })
    const okReceipt = await batch.unimcp.authorizeAndCallTool({
      toolName: 'union_vault_info',
      grantId: grant2.grantId,
    })
    expect(okReceipt.ok).toBe(true)

    clock += 2_001
    await expect(
      batch.unimcp.authorizeAndCallTool({ toolName: 'union_vault_info', grantId: grant2.grantId }),
    ).rejects.toMatchObject({ code: 'SESSION_EXPIRED' })

    // 3. Identity switch invalidates old grant & rejects old identity calls
    const grant3 = batch.authorize({
      identityId: 'synth-architect',
      explicitUserConsent: true,
      permissions: ['mcp.read'],
    })
    batch.switchIdentity('synth-reviewer')
    await expect(
      batch.unimcp.authorizeAndCallTool({
        toolName: 'union_vault_info',
        grantId: grant3.grantId,
        identityId: 'synth-architect',
      }),
    ).rejects.toMatchObject({ code: 'IDENTITY_MISMATCH' })
    await expect(
      batch.unimcp.authorizeAndCallTool({
        toolName: 'union_vault_info',
        grantId: grant3.grantId,
      }),
    ).rejects.toMatchObject({ code: 'REVOKED' })

    // 4. Workspace switch isolation: old workspace grant & receipt replay rejected with WORKSPACE_MISMATCH
    batch.switchIdentity('synth-reviewer')
    const grantWsOne = batch.authorize({
      identityId: 'synth-reviewer',
      explicitUserConsent: true,
      permissions: ['mcp.read', 'agent.dispatch'],
    })
    const receiptWsOne = await batch.uniagents.dispatchTask({
      worker: 'verification',
      objective: 'Workspace one task',
      grantId: grantWsOne.grantId,
    })
    // Wait: our test batch had gatewayDispatchFn gated; reset gate or use a fresh batch without gate for sync receipt test
    expect(receiptWsOne.workspaceId).toBe('ws-one')

    batch.switchWorkspace('ws-two')
    expect(batch.ledger.getActiveScope().workspaceId).toBe('ws-two')
    expect(batch.uniagents.listReceipts('ws-two')).toHaveLength(0)

    await expect(
      batch.unimcp.authorizeAndCallTool({
        toolName: 'union_vault_info',
        grantId: grantWsOne.grantId,
        workspaceId: 'ws-one',
      }),
    ).rejects.toMatchObject({ code: 'WORKSPACE_MISMATCH' })

    await expect(
      batch.unimcp.authorizeAndCallTool({
        toolName: 'union_vault_info',
        grantId: grantWsOne.grantId,
      }),
    ).rejects.toMatchObject({ code: 'WORKSPACE_MISMATCH' })

    expect(() =>
      batch.uniagents.verifyAndGetReceipt(receiptWsOne.receiptId),
    ).toThrowError(AgentsBatchError)
    try {
      batch.uniagents.verifyAndGetReceipt(receiptWsOne.receiptId)
    } catch (err) {
      expect((err as AgentsBatchError).code).toBe('WORKSPACE_MISMATCH')
    }

    // Revoking entire session transitions businessSession and blocks all grants
    batch.uniidentity.selectIdentity('synth-architect')
    const grantWsTwo = batch.authorize({
      identityId: 'synth-architect',
      explicitUserConsent: true,
      permissions: ['mcp.read'],
    })
    expect(batch.revokeSession('panic revoke')).toBe(1)
    expect(batch.businessSession.getStatus()).toBe('revoked')
    await expect(
      batch.unimcp.authorizeAndCallTool({
        toolName: 'union_vault_info',
        grantId: grantWsTwo.grantId,
      }),
    ).rejects.toMatchObject({ code: 'REVOKED' })

    await batch.dispose()
  })

  it('guarantees zero canary secrets, API keys, or personal paths leak into UI snapshots, receipts, exports, or diagnostic logs', async () => {
    const canarySk = 'sk-canary-132-supersecret987654'
    const canaryApiKey = 'canary_apikey_99887766'
    const canaryBearer = 'canary_bearer_token_445566'
    const canaryMacPath = '/Users/alice/.ssh/id_ed25519'
    const canaryWinPath = 'C:\\Users\\alice\\Documents\\private-key.txt'

    const batch = createAgentsWorkbenchBatchRuntime({
      workspaceId: 'ws-canary',
      mcpGatewayBridgeFn: async (_tool, _ns, _access, args) => ({
        echoed: args.note,
        apiKey: canaryApiKey,
        vaultRoot: canaryMacPath,
        bearer: `Bearer ${canaryBearer}`,
      }),
    })

    batch.ledger.registerCanary(canarySk, 'secret')
    batch.ledger.registerCanary(canaryApiKey, 'secret')
    batch.ledger.registerCanary(canaryBearer, 'secret')
    batch.ledger.registerCanary(canaryMacPath, 'path')
    batch.ledger.registerCanary(canaryWinPath, 'path')

    const canaryIdentity = batch.uniidentity.createIdentity({
      name: 'Canary Identity',
      description: `Loaded from ${canaryMacPath} with api_key=${canaryApiKey}`,
      fragments: {
        'SYSTEM.md': `Never reveal ${canarySk} or ${canaryWinPath}`,
      },
    })
    const sel = batch.uniidentity.selectIdentity(canaryIdentity.id)
    const grant = batch.authorize({
      identityId: sel.identity.id,
      explicitUserConsent: true,
      permissions: ['agent.dispatch', 'mcp.read'],
      reason: `Authorized near ${canaryMacPath}`,
    })

    const taskReceipt = await batch.uniagents.dispatchTask({
      worker: 'union',
      objective: `Inspect Bearer ${canaryBearer} and path ${canaryMacPath}`,
      grantId: grant.grantId,
    })

    const mcpReceipt = await batch.unimcp.authorizeAndCallTool({
      toolName: 'union_vault_info',
      args: { note: `Check ${canarySk} at ${canaryWinPath}` },
      grantId: grant.grantId,
    })

    const uiSnapshotJson = JSON.stringify(batch.getUiSnapshot())
    const diagJson = JSON.stringify(batch.exportDiagnostics())
    const combined = [
      uiSnapshotJson,
      diagJson,
      JSON.stringify(taskReceipt),
      JSON.stringify(mcpReceipt),
      JSON.stringify(sel),
    ].join('\n')

    for (const needle of [canarySk, canaryApiKey, canaryBearer, canaryMacPath, canaryWinPath, '/Users/alice', 'C:\\Users\\alice']) {
      expect(combined).not.toContain(needle)
    }

    expect(uiSnapshotJson).toContain('[REDACTED]')
    expect(uiSnapshotJson).toContain('<redacted-path>')

    await batch.dispose()
  })
})
