import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { transformSync } from 'esbuild'
import { runInNewContext } from 'node:vm'
import {
  assertNoForbiddenAdminOrSecretInput,
  assertUnimcpNamespaceIsolation,
  BatchAgentsError,
  GrantLedger,
  sanitizeBatchData,
  SecretProbeGate,
} from '../src/singleHostSecurity.ts'

test('SecretProbeGate blocks passive probes and enforces explicit user consent + purpose on demand', async () => {
  const gate = new SecretProbeGate()
  assert.equal(gate.startupProbeCount, 0)
  assert.equal(gate.blockedProbeCount, 0)

  assert.throws(
    () => gate.blockPassiveProbe('uniagents', 'SecretStorage.get'),
    (err) => err instanceof BatchAgentsError && err.code === 'FORBIDDEN',
  )
  assert.equal(gate.startupProbeCount, 0)
  assert.equal(gate.blockedProbeCount, 1)

  const cancelled = await gate.requestOnDemandCredential({
    moduleId: 'uniagents',
    providerId: 'openai-compatible',
    explicitUserConsent: true,
    userCancelled: true,
    purpose: 'Execute approved agent run',
    lookupCredential: () => 'sk-should-not-be-read',
  })
  assert.equal(cancelled.ok, false)
  assert.equal(cancelled.code, 'AUTHORIZATION_CANCELLED')
  assert.equal(gate.onDemandProbeCount, 0)

  const missing = await gate.requestOnDemandCredential({
    moduleId: 'uniagents',
    providerId: 'openai-compatible',
    explicitUserConsent: true,
    purpose: 'Execute approved agent run',
    lookupCredential: () => null,
  })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'CREDENTIAL_MISSING')
  assert.equal(gate.onDemandProbeCount, 1)

  const valid = await gate.requestOnDemandCredential({
    moduleId: 'uniagents',
    providerId: 'openai-compatible',
    explicitUserConsent: true,
    purpose: 'Execute approved agent run',
    lookupCredential: () => 'sk-synthetic-998877665544',
  })
  assert.equal(valid.ok, true)
  assert.equal(valid.code, 'OK')
  assert.equal(valid.configured, true)
  assert.ok(!JSON.stringify(valid).includes('sk-synthetic-998877665544'))
  assert.ok(valid.mask?.includes('****'))
})

test('GrantLedger enforces consent, delegation attenuation, replay rejection, revocation, and workspace isolation', () => {
  let now = 1000
  const ledger = new GrantLedger({ workspaceId: 'ws-a', nowFn: () => now })

  assert.throws(
    () =>
      ledger.issueGrant({
        workspaceId: 'ws-a',
        identityId: 'synth-architect',
        explicitUserConsent: false,
        permissions: ['agent.dispatch'],
      }),
    (err) => err instanceof BatchAgentsError && err.code === 'AUTHORIZATION_REQUIRED',
  )

  const grant = ledger.issueGrant({
    workspaceId: 'ws-a',
    identityId: 'synth-architect',
    explicitUserConsent: true,
    purpose: 'Run scoped workflow',
    permissions: ['agent.dispatch', 'mcp.read'],
    allowedNamespaces: ['vault', 'pointer'],
    readOnly: true,
    ttlMs: 5000,
  })

  // Escalation to mcp.write or unapproved namespace or readOnly=false must be rejected
  assert.throws(
    () =>
      ledger.issueDelegation({
        grantId: grant.grantId,
        issuerModuleId: 'uniagents',
        targetModuleId: 'unimcp',
        permissions: ['mcp.write'],
      }),
    (err) => err instanceof BatchAgentsError && err.code === 'ESCALATION_DENIED',
  )
  assert.throws(
    () =>
      ledger.issueDelegation({
        grantId: grant.grantId,
        issuerModuleId: 'uniagents',
        targetModuleId: 'unimcp',
        permissions: ['mcp.read'],
        allowedNamespaces: ['ptc'],
      }),
    (err) => err instanceof BatchAgentsError && err.code === 'ESCALATION_DENIED',
  )

  // Valid attenuated delegation works once, then replay is rejected
  const dlg = ledger.issueDelegation({
    grantId: grant.grantId,
    issuerModuleId: 'uniagents',
    targetModuleId: 'unimcp',
    permissions: ['mcp.read'],
    allowedNamespaces: ['vault'],
  })
  const consumed = ledger.consumeDelegation(dlg.tokenId, {
    targetModuleId: 'unimcp',
    requiredPermission: 'mcp.read',
    mcpNamespace: 'vault',
  })
  assert.equal(consumed.grantId, grant.grantId)

  assert.throws(
    () =>
      ledger.consumeDelegation(dlg.tokenId, {
        targetModuleId: 'unimcp',
        requiredPermission: 'mcp.read',
        mcpNamespace: 'vault',
      }),
    (err) => err instanceof BatchAgentsError && err.code === 'REVOKED',
  )

  // Workspace switch rejects old grant with WORKSPACE_MISMATCH
  ledger.switchWorkspace('ws-b')
  assert.throws(
    () =>
      ledger.verifyGrant({
        grantId: grant.grantId,
        moduleId: 'uniagents',
        workspaceId: 'ws-a',
        requiredPermission: 'agent.dispatch',
      }),
    (err) => err instanceof BatchAgentsError && err.code === 'WORKSPACE_MISMATCH',
  )
})

test('namespace isolation, forbidden injection rejection, and secret redaction', () => {
  assert.throws(
    () => assertUnimcpNamespaceIsolation('uniidentity.authorize', 'uniidentity', null),
    (err) => err instanceof BatchAgentsError && err.code === 'NAMESPACE_NOT_ALLOWED',
  )
  assert.throws(
    () => assertNoForbiddenAdminOrSecretInput({ adminToken: 'adm-123' }, 'uniagents'),
    (err) => err instanceof BatchAgentsError && err.code === 'FORBIDDEN',
  )

  const sanitized = sanitizeBatchData(
    {
      msg: 'Bearer tok_abc12345 at /Users/alice/.ssh/id_ed25519',
      apiKey: 'sk-canary-99887766',
    },
    ['tok_abc12345'],
    ['/Users/alice/.ssh/id_ed25519'],
  )
  const rawJson = JSON.stringify(sanitized)
  assert.equal(rawJson.includes('tok_abc12345'), false)
  assert.equal(rawJson.includes('sk-canary-99887766'), false)
  assert.equal(rawJson.includes('/Users/alice'), false)
})

test('settingsStore passive fetchDshProviders/resolveApiKey never probe SecretStorage when allowSecretProbe is omitted', async () => {
  let probeCount = 0
  const context = {
    secrets: {
      get: async () => {
        probeCount += 1
        return 'sk-should-not-probe'
      },
    },
  }
  const client = {
    currentServerUrl: 'http://127.0.0.1:47290',
    async call() {
      throw Object.assign(new Error('offline'), { code: 'ECONNREFUSED' })
    },
  }
  const source = readFileSync(new URL('../src/settingsStore.ts', import.meta.url), 'utf8')
  const { code } = transformSync(source, { format: 'cjs', loader: 'ts', target: 'node18' })
  const mod = { exports: {} }
  runInNewContext(code, {
    module: mod,
    require: (name) => (name === './telemetryStore' ? { gatewayClient: () => client } : {}),
    process: { env: {} },
  })

  await mod.exports.fetchDshProviders(context)
  await mod.exports.resolveApiKey(context, { id: 'default', provider: 'openai-compatible', apiKeyEnvVar: 'OPENAI_API_KEY' })
  await mod.exports.resolveLocalProviderApiKey(context, 'openai-compatible')
  assert.equal(probeCount, 0)
})
