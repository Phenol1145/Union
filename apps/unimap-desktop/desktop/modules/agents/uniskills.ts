import {
  SkillEngine,
  SkillVault,
  type AgentEntityInstance,
  type SkillEntity,
  type SkillExecutionResult,
} from '../../../../../packages/uniagents/dist/src/index.js'
import type { WorkbenchHostServicesBundle } from '../../adapters/hostServices'
import {
  AgentsBatchError,
  AuthorizationGrantLedger,
  sanitizeAgentsText,
} from './security'

export interface ParsedSkillFrontmatter {
  readonly name: string
  readonly description: string
  readonly tags: readonly string[]
  readonly category: SkillEntity['category']
  readonly version: string
  readonly requiredExtensions: readonly string[]
  readonly body: string
  readonly hasFrontmatter: boolean
}

export interface WorkbenchSkillSummary {
  readonly id: string
  readonly name: string
  readonly displayName: string
  readonly description: string
  readonly category: SkillEntity['category']
  readonly version: string
  readonly tags: readonly string[]
  readonly orderIndex: number
  readonly requiredExtensions: readonly string[]
  readonly source: 'builtin' | 'synthetic' | 'workspace'
  readonly workspaceId: string
  readonly executionAuthorized: false
}

export interface SkillInvocationReceipt {
  readonly receiptId: string
  readonly skillId: string
  readonly skillName: string
  readonly workspaceId: string
  readonly identityId: string
  readonly grantId: string
  readonly generation: number
  readonly ok: boolean
  readonly summary: string
  readonly data?: unknown
  readonly error?: string
  readonly invokedAt: number
}

export interface SkillsUiSnapshot {
  readonly moduleId: 'uniskills'
  readonly workspaceId: string
  readonly startupCredentialProbes: number
  readonly skills: readonly WorkbenchSkillSummary[]
  readonly orderIds: readonly string[]
  readonly permissionNotice: string
}

const VALID_CATEGORIES = new Set<SkillEntity['category']>([
  'search',
  'dev',
  'analysis',
  'workflow',
  'document',
  'general',
])

export function slugifySkillName(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return cleaned || `skill-${Date.now().toString(36)}`
}

function unquoteScalar(raw: string): string {
  const s = raw.trim()
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    return s.slice(1, -1).replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/''/g, "'")
  }
  return s
}

export function parseSkillFrontmatter(raw: string): ParsedSkillFrontmatter {
  const normalized = String(raw ?? '').replace(/\r\n/g, '\n')
  const match = normalized.match(/^---\s*\n([\s\S]*?)\n---(?:\s*\n|$)([\s\S]*)$/)
  if (!match) {
    return Object.freeze({
      name: '',
      description: '',
      tags: Object.freeze([]),
      category: 'general',
      version: '1.0.0',
      requiredExtensions: Object.freeze([]),
      body: normalized.trim(),
      hasFrontmatter: false,
    })
  }

  const fields: Record<string, string | string[]> = {}
  const lines = match[1].split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line.trim() || line.trim().startsWith('#')) continue
    const keyMatch = line.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/)
    if (!keyMatch) continue
    const key = keyMatch[1]
    const rest = keyMatch[2].trim()

    if (rest.startsWith('[') && rest.endsWith(']')) {
      const inner = rest.slice(1, -1).trim()
      fields[key] = inner
        ? inner
            .split(',')
            .map(item => unquoteScalar(item))
            .filter(Boolean)
        : []
      continue
    }

    if (rest === '') {
      const items: string[] = []
      let j = i + 1
      while (j < lines.length) {
        const listMatch = lines[j].match(/^\s*-\s+(.*)$/)
        if (!listMatch) break
        const val = unquoteScalar(listMatch[1])
        if (val) items.push(val)
        j += 1
      }
      if (items.length > 0) {
        fields[key] = items
        i = j - 1
        continue
      }
    }

    fields[key] = unquoteScalar(rest)
  }

  const rawCategory = typeof fields.category === 'string' ? fields.category.trim().toLowerCase() : 'general'
  const category: SkillEntity['category'] = VALID_CATEGORIES.has(rawCategory as SkillEntity['category'])
    ? (rawCategory as SkillEntity['category'])
    : 'general'

  const toList = (val: string | string[] | undefined): string[] => {
    if (Array.isArray(val)) return val
    if (typeof val === 'string' && val.trim()) {
      return val
        .split(',')
        .map(v => v.trim())
        .filter(Boolean)
    }
    return []
  }

  return Object.freeze({
    name: typeof fields.name === 'string' ? fields.name.trim() : '',
    description: typeof fields.description === 'string' ? fields.description.trim() : '',
    tags: Object.freeze(toList(fields.tags)),
    category,
    version: typeof fields.version === 'string' && fields.version.trim() ? fields.version.trim() : '1.0.0',
    requiredExtensions: Object.freeze(toList(fields.requiredExtensions)),
    body: match[2].trim(),
    hasFrontmatter: true,
  })
}

export class UniSkillsWorkbenchAdapter {
  private readonly ledger: AuthorizationGrantLedger
  private readonly services?: WorkbenchHostServicesBundle
  private readonly vault: SkillVault
  private readonly engine: SkillEngine
  private readonly skillMeta = new Map<
    string,
    {
      readonly tags: readonly string[]
      readonly source: 'builtin' | 'synthetic' | 'workspace'
      readonly workspaceId: string
    }
  >()
  private readonly orderByWorkspace = new Map<string, string[]>()

  constructor(options: {
    readonly ledger: AuthorizationGrantLedger
    readonly services?: WorkbenchHostServicesBundle
    readonly skillEngine?: SkillEngine
  }) {
    this.ledger = options.ledger
    this.services = options.services
    this.engine = options.skillEngine ?? new SkillEngine()
    this.vault = this.engine.getVault()

    const defaultWs = this.ledger.getActiveScope().workspaceId
    for (const skill of this.vault.getAllSkills()) {
      this.skillMeta.set(skill.id, {
        tags: Object.freeze([skill.category, 'builtin']),
        source: 'builtin',
        workspaceId: '*',
      })
    }
    this.syncDefaultOrder(defaultWs)
  }

  getSkillEngine(): SkillEngine {
    return this.engine
  }

  private syncDefaultOrder(workspaceId: string): string[] {
    const existing = this.orderByWorkspace.get(workspaceId) ?? []
    const visible = this.vault.getAllSkills().filter(s => {
      const meta = this.skillMeta.get(s.id)
      return !meta || meta.workspaceId === '*' || meta.workspaceId === workspaceId
    })
    const visibleIds = new Set(visible.map(s => s.id))
    const merged: string[] = []
    for (const id of existing) {
      if (visibleIds.has(id) && !merged.includes(id)) merged.push(id)
    }
    for (const s of visible) {
      if (!merged.includes(s.id)) merged.push(s.id)
    }
    this.orderByWorkspace.set(workspaceId, merged)
    return merged
  }

  registerSkillFromMarkdown(input: {
    readonly workspaceId?: string
    readonly name: string
    readonly markdown: string
    readonly source?: 'synthetic' | 'workspace'
    readonly handler?: SkillEntity['handler']
  }): WorkbenchSkillSummary {
    const ws = (input.workspaceId ?? this.ledger.getActiveScope().workspaceId).trim()
    const parsed = parseSkillFrontmatter(input.markdown)
    const slug = slugifySkillName(parsed.name || input.name)
    const id = `skill_${slug.replace(/-/g, '_')}`
    const description = sanitizeAgentsText(
      parsed.description || parsed.body.slice(0, 120) || 'Synthetic workbench skill',
      this.ledger.getCanarySecrets(),
      this.ledger.getCanaryPaths(),
    )

    const entity: SkillEntity = {
      id,
      name: slug,
      displayName: sanitizeAgentsText(
        parsed.name || input.name.trim() || slug,
        this.ledger.getCanarySecrets(),
        this.ledger.getCanaryPaths(),
      ),
      description,
      category: parsed.category,
      version: parsed.version,
      requiredExtensions: [...parsed.requiredExtensions],
      pointer: {
        uri: `uniskill://vault/skills/${slug}`,
        kind: 'map_node',
        title: parsed.name || input.name.trim() || slug,
        containerName: 'Workbench Skill Vault',
        containerId: `skill_vault_${ws}`,
        timestamp: this.ledger.now(),
      },
      handler:
        input.handler ??
        (async args => ({
          ok: true,
          data: { skill: slug, args },
          summary: `[${slug}] 合成技能执行完成`,
        })),
    }

    this.vault.registerSkill(entity)
    this.skillMeta.set(entity.id, {
      tags: parsed.tags,
      source: input.source ?? 'synthetic',
      workspaceId: ws,
    })

    const order = this.syncDefaultOrder(ws)
    if (!order.includes(entity.id)) {
      order.push(entity.id)
      this.orderByWorkspace.set(ws, order)
    }

    return this.listSkills(ws).find(s => s.id === entity.id)!
  }

  /**
   * Reorder skills deterministically within a workspace. Does NOT grant execution permissions.
   */
  orderSkills(orderedIdsOrNames: readonly string[], workspaceId?: string): readonly WorkbenchSkillSummary[] {
    const ws = workspaceId ?? this.ledger.getActiveScope().workspaceId
    if (ws !== this.ledger.getActiveScope().workspaceId) {
      throw new AgentsBatchError('WORKSPACE_MISMATCH', 'uniskills', `技能排序工作区不匹配 (${ws})`)
    }

    const current = this.syncDefaultOrder(ws)
    const next: string[] = []
    for (const ref of orderedIdsOrNames) {
      const entity = this.vault.getSkill(ref)
      if (!entity) {
        throw new AgentsBatchError('NOT_FOUND', 'uniskills', `未找到技能 ${ref}`)
      }
      if (current.includes(entity.id) && !next.includes(entity.id)) {
        next.push(entity.id)
      }
    }
    for (const id of current) {
      if (!next.includes(id)) next.push(id)
    }
    this.orderByWorkspace.set(ws, next)

    if (this.services) {
      this.services.storage.set(ws, 'uniskills', 'skill-order', JSON.stringify(next))
    }

    this.ledger.recordAudit({
      moduleId: 'uniskills',
      event: 'skills-reordered',
      workspaceId: ws,
      identityId: this.ledger.getActiveScope().identityId,
      outcome: 'info',
      message: `已更新工作区 ${ws} 技能优先级排序 (${next.length} 项)，未授予工具权限`,
    })

    return this.listSkills(ws)
  }

  listSkills(workspaceId?: string): readonly WorkbenchSkillSummary[] {
    const ws = workspaceId ?? this.ledger.getActiveScope().workspaceId
    const order = this.syncDefaultOrder(ws)
    const summaries: WorkbenchSkillSummary[] = []

    order.forEach((id, orderIndex) => {
      const skill = this.vault.getSkill(id)
      if (!skill) return
      const meta = this.skillMeta.get(skill.id)
      if (meta && meta.workspaceId !== '*' && meta.workspaceId !== ws) return
      summaries.push(
        this.ledger.sanitizeValue(
          Object.freeze({
            id: skill.id,
            name: skill.name,
            displayName: skill.displayName,
            description: skill.description,
            category: skill.category,
            version: skill.version,
            tags: meta?.tags ?? Object.freeze([]),
            orderIndex,
            requiredExtensions: Object.freeze([...(skill.requiredExtensions ?? [])]),
            source: meta?.source ?? 'builtin',
            workspaceId: ws,
            executionAuthorized: false as const,
          }),
        ),
      )
    })

    return Object.freeze(summaries)
  }

  /**
   * Invokes a skill ONLY when an explicit, active user grant authorizes `skill.invoke`
   * for the active `(workspaceId, identityId)` and skill scope.
   */
  async invokeSkill(options: {
    readonly skillIdOrName: string
    readonly args?: Record<string, unknown>
    readonly agent: AgentEntityInstance
    readonly grantId?: string | null
    readonly workspaceId?: string
    readonly identityId?: string
  }): Promise<SkillInvocationReceipt> {
    const skill = this.vault.getSkill(options.skillIdOrName)
    if (!skill) {
      throw new AgentsBatchError('NOT_FOUND', 'uniskills', `技能 ${options.skillIdOrName} 未注册`)
    }

    const grant = this.ledger.verifyGrant({
      grantId: options.grantId,
      moduleId: 'uniskills',
      workspaceId: options.workspaceId,
      identityId: options.identityId,
      requiredPermission: 'skill.invoke',
      skillId: skill.name,
    })

    const rawRes: SkillExecutionResult = await this.engine.invokeSkill(
      options.agent,
      skill.name,
      options.args ?? {},
    )

    // Re-check grant in case revocation/workspace switch happened during async skill execution
    this.ledger.verifyGrant({
      grantId: grant.grantId,
      moduleId: 'uniskills',
      workspaceId: grant.workspaceId,
      identityId: grant.identityId,
      requiredPermission: 'skill.invoke',
      skillId: skill.name,
    })

    if (!rawRes.ok) {
      this.ledger.recordAudit({
        moduleId: 'uniskills',
        event: 'skill-invoke-denied',
        workspaceId: grant.workspaceId,
        identityId: grant.identityId,
        outcome: 'denied',
        code: 'FORBIDDEN',
        message: rawRes.error ?? rawRes.summary,
      })
      throw new AgentsBatchError('FORBIDDEN', 'uniskills', rawRes.summary, {
        details: { skillError: rawRes.error },
        secrets: this.ledger.getCanarySecrets(),
        personalPaths: this.ledger.getCanaryPaths(),
      })
    }

    const receiptId = `skill_rcpt_${this.ledger.digest({ skill: skill.id, grant: grant.grantId, t: this.ledger.now() }).slice(0, 16)}`
    const receipt: SkillInvocationReceipt = this.ledger.sanitizeValue(
      Object.freeze({
        receiptId,
        skillId: skill.id,
        skillName: skill.name,
        workspaceId: grant.workspaceId,
        identityId: grant.identityId,
        grantId: grant.grantId,
        generation: grant.generation,
        ok: rawRes.ok,
        summary: rawRes.summary,
        ...(rawRes.data !== undefined ? { data: rawRes.data } : {}),
        invokedAt: this.ledger.now(),
      }),
    )

    this.ledger.recordAudit({
      moduleId: 'uniskills',
      event: 'skill-invoked',
      workspaceId: grant.workspaceId,
      identityId: grant.identityId,
      outcome: 'allowed',
      message: `已执行技能 ${skill.name} (receipt=${receiptId})`,
    })

    return receipt
  }

  getUiSnapshot(workspaceId?: string): SkillsUiSnapshot {
    const ws = workspaceId ?? this.ledger.getActiveScope().workspaceId
    const skills = this.listSkills(ws)
    return this.ledger.sanitizeValue(
      Object.freeze({
        moduleId: 'uniskills' as const,
        workspaceId: ws,
        startupCredentialProbes: this.ledger.getStartupCredentialProbes(),
        skills,
        orderIds: Object.freeze(skills.map(s => s.id)),
        permissionNotice: '浏览或排序技能列表不授予执行或 MCP 权限；调用技能须经显式用户授权。',
      }),
    )
  }
}
