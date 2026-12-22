import { sha256Hex } from '@/services/workbenchSession'
import type { WorkbenchHostServicesBundle } from '../../adapters/hostServices'
import {
  AgentsBatchError,
  AuthorizationGrantLedger,
  sanitizeAgentsData,
  sanitizeAgentsText,
} from './security'

export const DEFAULT_IDENTITY_FRAGMENT_ORDER = ['SYSTEM.md', 'SOUL.md', 'WORLD.md'] as const

export interface IdentityFragmentItem {
  readonly filename: string
  readonly enabled: boolean
  readonly orderIndex: number
  readonly content: string
  readonly charCount: number
}

export interface SyntheticIdentityRecord {
  readonly id: string
  readonly workspaceId: string
  readonly name: string
  readonly description: string
  readonly tags: readonly string[]
  readonly order: readonly string[]
  readonly fragments: readonly IdentityFragmentItem[]
  readonly revision: number
  readonly updatedAt: number
  readonly source: 'synthetic' | 'workspace'
}

export interface ComposedIdentityPrompt {
  readonly identityId: string
  readonly identityName: string
  readonly workspaceId: string
  readonly revision: number
  readonly prompt: string
  readonly charCount: number
  readonly estimatedTokens: number
  readonly includedFiles: readonly string[]
  readonly compositionSha256: string
  /** Invariant: selecting or composing an identity NEVER grants tool or MCP execution permissions. */
  readonly grantedToolPermissions: readonly []
  readonly mcpAuthorized: false
  readonly agentExecutionAuthorized: false
}

export interface IdentityUiSnapshot {
  readonly moduleId: 'uniidentity'
  readonly workspaceId: string
  readonly selectedIdentityId: string | null
  readonly startupCredentialProbes: number
  readonly identities: readonly {
    readonly id: string
    readonly name: string
    readonly description: string
    readonly tags: readonly string[]
    readonly revision: number
    readonly fragmentCount: number
    readonly enabledFragmentCount: number
    readonly selected: boolean
  }[]
  readonly activeComposition: ComposedIdentityPrompt | null
  readonly permissionNotice: string
}

export function slugifyIdentityId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return cleaned || `identity-${Date.now().toString(36)}`
}

export function estimateIdentityTokens(text: string): number {
  if (!text) return 0
  let cjk = 0
  let other = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk += 1
    } else {
      other += 1
    }
  }
  return Math.max(1, Math.ceil(cjk * 0.7 + other / 4))
}

function buildEffectiveFragmentOrder(order: readonly string[], filenames: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  const fileSet = new Set(filenames)

  for (const name of order) {
    if (fileSet.has(name) && !seen.has(name)) {
      seen.add(name)
      result.push(name)
    }
  }
  for (const name of DEFAULT_IDENTITY_FRAGMENT_ORDER) {
    if (fileSet.has(name) && !seen.has(name)) {
      seen.add(name)
      result.push(name)
    }
  }
  for (const name of [...filenames].sort((a, b) => a.localeCompare(b))) {
    if (!seen.has(name)) {
      seen.add(name)
      result.push(name)
    }
  }
  return result
}

export class UniIdentityWorkbenchAdapter {
  private readonly ledger: AuthorizationGrantLedger
  private readonly services?: WorkbenchHostServicesBundle
  private readonly identities = new Map<string, SyntheticIdentityRecord>()
  private readonly selectedByWorkspace = new Map<string, string | null>()

  constructor(options: {
    readonly ledger: AuthorizationGrantLedger
    readonly services?: WorkbenchHostServicesBundle
    readonly seedSynthetic?: boolean
  }) {
    this.ledger = options.ledger
    this.services = options.services
    // Strictly ZERO startup credential probes (never touch SecretStorage/keychain on construction)
    if (options.seedSynthetic !== false) {
      this.seedDefaultSyntheticIdentities(this.ledger.getActiveScope().workspaceId)
    }
  }

  private scopeKey(workspaceId: string, identityId: string): string {
    return `${workspaceId}::${identityId}`
  }

  seedDefaultSyntheticIdentities(workspaceId: string): void {
    const defaults = [
      {
        id: 'synth-architect',
        name: 'Synthesis Architect',
        description: '合成架构师身份 · 仅声明推理规范，不自动授予工具权限',
        tags: ['synthetic', 'architecture'],
        fragments: {
          'SYSTEM.md': '# SYSTEM\n\nVerify assumptions and keep outputs structured and deterministic.',
          'SOUL.md': '# SOUL\n\nCalm engineering tone; separate observation from speculation.',
          'WORLD.md': '# WORLD\n\nStandalone Union Workbench isolated synthetic workspace.',
        },
      },
      {
        id: 'synth-reviewer',
        name: 'Verification Auditor',
        description: '合成审查员身份 · 默认只读验证角色',
        tags: ['synthetic', 'verification'],
        fragments: {
          'SYSTEM.md': '# SYSTEM\n\nAudit permissions, receipts, and redaction invariants.',
          'SOUL.md': '# SOUL\n\nStrict zero-trust verification posture.',
          'WORLD.md': '# WORLD\n\nNo personal paths, no real keys, no management UI dependency.',
        },
      },
    ]

    for (const item of defaults) {
      const key = this.scopeKey(workspaceId, item.id)
      if (!this.identities.has(key)) {
        this.createIdentity({
          workspaceId,
          id: item.id,
          name: item.name,
          description: item.description,
          tags: item.tags,
          fragments: item.fragments,
          source: 'synthetic',
        })
      }
    }
  }

  createIdentity(input: {
    readonly workspaceId?: string
    readonly id?: string
    readonly name: string
    readonly description?: string
    readonly tags?: readonly string[]
    readonly fragments?: Readonly<Record<string, string>>
    readonly order?: readonly string[]
    readonly enabledFiles?: Readonly<Record<string, boolean>>
    readonly source?: 'synthetic' | 'workspace'
  }): SyntheticIdentityRecord {
    const workspaceId = (input.workspaceId ?? this.ledger.getActiveScope().workspaceId).trim()
    const id = slugifyIdentityId(input.id || input.name)
    const key = this.scopeKey(workspaceId, id)
    if (this.identities.has(key)) {
      throw new AgentsBatchError('CONFLICT', 'uniidentity', `工作区 ${workspaceId} 中身份 ${id} 已存在`)
    }

    const rawFragments = input.fragments ?? {
      'SYSTEM.md': `# SYSTEM - ${input.name}\n\nFollow workspace boundaries strictly.`,
      'SOUL.md': `# SOUL - ${input.name}\n\nConcise, verifiable engineering collaboration.`,
      'WORLD.md': `# WORLD - ${input.name}\n\nWorkspace ${workspaceId} synthetic context.`,
    }
    const filenames = Object.keys(rawFragments)
    const order = buildEffectiveFragmentOrder(input.order ?? [...DEFAULT_IDENTITY_FRAGMENT_ORDER], filenames)
    const fragments: IdentityFragmentItem[] = order.map((filename, orderIndex) => {
      const content = sanitizeAgentsText(
        rawFragments[filename] ?? '',
        this.ledger.getCanarySecrets(),
        this.ledger.getCanaryPaths(),
        4000,
      )
      return Object.freeze({
        filename,
        enabled: input.enabledFiles?.[filename] !== false,
        orderIndex,
        content,
        charCount: content.length,
      })
    })

    const record: SyntheticIdentityRecord = Object.freeze({
      id,
      workspaceId,
      name: sanitizeAgentsText(input.name.trim() || id, this.ledger.getCanarySecrets(), this.ledger.getCanaryPaths()),
      description: sanitizeAgentsText(
        input.description ?? '',
        this.ledger.getCanarySecrets(),
        this.ledger.getCanaryPaths(),
      ),
      tags: Object.freeze((input.tags ?? []).map(t => t.trim()).filter(Boolean)),
      order: Object.freeze(order),
      fragments: Object.freeze(fragments),
      revision: 1,
      updatedAt: this.ledger.now(),
      source: input.source ?? 'workspace',
    })

    this.identities.set(key, record)
    this.persistIdentityMetadata(record)
    return record
  }

  private persistIdentityMetadata(record: SyntheticIdentityRecord): void {
    if (!this.services) return
    // Store only non-secret identity metadata under scoped storage
    this.services.storage.set(
      record.workspaceId,
      'uniidentity',
      `identity:${record.id}`,
      JSON.stringify({
        id: record.id,
        name: record.name,
        order: record.order,
        revision: record.revision,
        source: record.source,
      }),
    )
  }

  listIdentities(workspaceId?: string): readonly SyntheticIdentityRecord[] {
    const ws = workspaceId ?? this.ledger.getActiveScope().workspaceId
    const items = Array.from(this.identities.values())
      .filter(item => item.workspaceId === ws)
      .sort((a, b) => a.name.localeCompare(b.name))
    return Object.freeze(items.map(item => this.ledger.sanitizeValue(item)))
  }

  getIdentity(identityId: string, workspaceId?: string): SyntheticIdentityRecord | undefined {
    const ws = workspaceId ?? this.ledger.getActiveScope().workspaceId
    const found = this.identities.get(this.scopeKey(ws, identityId))
    return found ? this.ledger.sanitizeValue(found) : undefined
  }

  /**
   * Selecting an identity updates prompt context ONLY; it NEVER issues an authorization grant,
   * probes credentials, or unlocks MCP/agent tools.
   */
  selectIdentity(
    identityId: string,
    workspaceId?: string,
  ): {
    readonly identity: SyntheticIdentityRecord
    readonly composed: ComposedIdentityPrompt
    readonly grantedToolPermissions: readonly []
    readonly authorizationRequiredForExecution: true
  } {
    const ws = workspaceId ?? this.ledger.getActiveScope().workspaceId
    if (ws !== this.ledger.getActiveScope().workspaceId) {
      throw new AgentsBatchError(
        'WORKSPACE_MISMATCH',
        'uniidentity',
        `无法跨工作区选择身份 (${ws} != ${this.ledger.getActiveScope().workspaceId})`,
      )
    }

    const record = this.identities.get(this.scopeKey(ws, identityId))
    if (!record) {
      throw new AgentsBatchError('NOT_FOUND', 'uniidentity', `工作区 ${ws} 中不存在身份 ${identityId}`)
    }

    this.selectedByWorkspace.set(ws, record.id)
    // Switching identity invalidates prior identity's execution grants cleanly
    this.ledger.switchIdentity(record.id)
    const composed = this.composeIdentityPrompt(record.id, ws)

    return Object.freeze({
      identity: this.ledger.sanitizeValue(record),
      composed,
      grantedToolPermissions: Object.freeze([] as const),
      authorizationRequiredForExecution: true as const,
    })
  }

  getSelectedIdentityId(workspaceId?: string): string | null {
    const ws = workspaceId ?? this.ledger.getActiveScope().workspaceId
    return this.selectedByWorkspace.get(ws) ?? null
  }

  updateFragmentOrder(identityId: string, nextOrder: readonly string[], workspaceId?: string): SyntheticIdentityRecord {
    const ws = workspaceId ?? this.ledger.getActiveScope().workspaceId
    const key = this.scopeKey(ws, identityId)
    const existing = this.identities.get(key)
    if (!existing) {
      throw new AgentsBatchError('NOT_FOUND', 'uniidentity', `身份 ${identityId} 不存在`)
    }
    const filenames = existing.fragments.map(f => f.filename)
    const effectiveOrder = buildEffectiveFragmentOrder(nextOrder, filenames)
    const byName = new Map(existing.fragments.map(f => [f.filename, f]))
    const nextFragments: IdentityFragmentItem[] = effectiveOrder.map((filename, idx) => {
      const prev = byName.get(filename)!
      return Object.freeze({ ...prev, orderIndex: idx })
    })
    const updated: SyntheticIdentityRecord = Object.freeze({
      ...existing,
      order: Object.freeze(effectiveOrder),
      fragments: Object.freeze(nextFragments),
      revision: existing.revision + 1,
      updatedAt: this.ledger.now(),
    })
    this.identities.set(key, updated)
    this.persistIdentityMetadata(updated)
    return this.ledger.sanitizeValue(updated)
  }

  setFragmentEnabled(
    identityId: string,
    filename: string,
    enabled: boolean,
    workspaceId?: string,
  ): SyntheticIdentityRecord {
    const ws = workspaceId ?? this.ledger.getActiveScope().workspaceId
    const key = this.scopeKey(ws, identityId)
    const existing = this.identities.get(key)
    if (!existing) {
      throw new AgentsBatchError('NOT_FOUND', 'uniidentity', `身份 ${identityId} 不存在`)
    }
    const found = existing.fragments.some(f => f.filename === filename)
    if (!found) {
      throw new AgentsBatchError('NOT_FOUND', 'uniidentity', `片段 ${filename} 不存在`)
    }
    const nextFragments = existing.fragments.map(f =>
      f.filename === filename ? Object.freeze({ ...f, enabled }) : f,
    )
    const updated: SyntheticIdentityRecord = Object.freeze({
      ...existing,
      fragments: Object.freeze(nextFragments),
      revision: existing.revision + 1,
      updatedAt: this.ledger.now(),
    })
    this.identities.set(key, updated)
    this.persistIdentityMetadata(updated)
    return this.ledger.sanitizeValue(updated)
  }

  composeIdentityPrompt(identityId: string, workspaceId?: string): ComposedIdentityPrompt {
    const ws = workspaceId ?? this.ledger.getActiveScope().workspaceId
    const record = this.identities.get(this.scopeKey(ws, identityId))
    if (!record) {
      throw new AgentsBatchError('NOT_FOUND', 'uniidentity', `身份 ${identityId} 不存在`)
    }

    const blocks: string[] = []
    const includedFiles: string[] = []
    for (const frag of record.fragments) {
      if (!frag.enabled) continue
      const clean = sanitizeAgentsText(
        frag.content,
        this.ledger.getCanarySecrets(),
        this.ledger.getCanaryPaths(),
        4000,
      ).trim()
      if (!clean) continue
      includedFiles.push(frag.filename)
      blocks.push(`<!-- fragment: ${frag.filename} -->\n${clean}`)
    }

    const prompt = blocks.join('\n\n')
    return Object.freeze({
      identityId: record.id,
      identityName: record.name,
      workspaceId: ws,
      revision: record.revision,
      prompt,
      charCount: prompt.length,
      estimatedTokens: estimateIdentityTokens(prompt),
      includedFiles: Object.freeze(includedFiles),
      compositionSha256: sha256Hex(prompt),
      grantedToolPermissions: Object.freeze([] as const),
      mcpAuthorized: false as const,
      agentExecutionAuthorized: false as const,
    })
  }

  getUiSnapshot(workspaceId?: string): IdentityUiSnapshot {
    const ws = workspaceId ?? this.ledger.getActiveScope().workspaceId
    const selectedId = this.getSelectedIdentityId(ws)
    const list = this.listIdentities(ws)
    const activeComposition = selectedId && this.identities.has(this.scopeKey(ws, selectedId))
      ? this.composeIdentityPrompt(selectedId, ws)
      : null

    return sanitizeAgentsData(
      Object.freeze({
        moduleId: 'uniidentity' as const,
        workspaceId: ws,
        selectedIdentityId: selectedId,
        startupCredentialProbes: this.ledger.getStartupCredentialProbes(),
        identities: Object.freeze(
          list.map(item => ({
            id: item.id,
            name: item.name,
            description: item.description,
            tags: item.tags,
            revision: item.revision,
            fragmentCount: item.fragments.length,
            enabledFragmentCount: item.fragments.filter(f => f.enabled).length,
            selected: item.id === selectedId,
          })),
        ),
        activeComposition,
        permissionNotice: '呈现或切换身份仅变更提示词上下文，绝不自动授予工具或 MCP 执行权限；也不触发启动钥匙串探测。',
      }),
      this.ledger.getCanarySecrets(),
      this.ledger.getCanaryPaths(),
    )
  }
}
