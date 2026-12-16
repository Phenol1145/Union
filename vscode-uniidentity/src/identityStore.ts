import * as fs from 'node:fs'
import * as path from 'node:path'

export const DEFAULT_FRAGMENT_ORDER = ['SYSTEM.md', 'SOUL.md', 'WORLD.md'] as const

export interface IdentityMeta {
  id: string
  name: string
  description: string
  order: string[]
  enabledFiles: Record<string, boolean>
  tags: string[]
  updatedAt: string
}

export interface IdentityFragment {
  filename: string
  absPath: string
  enabled: boolean
  orderIndex: number
  content: string
  charCount: number
}

export interface IdentityRecord {
  id: string
  dir: string
  sourceLabel: string
  meta: IdentityMeta
  files: IdentityFragment[]
}

export interface IdentityRootSource {
  absPath: string
  label: string
}

export interface ComposedPromptSection {
  filename: string
  charCount: number
  estimatedTokens: number
}

export interface ComposedPromptResult {
  identityId: string
  identityName: string
  prompt: string
  charCount: number
  estimatedTokens: number
  includedFiles: string[]
  sections: ComposedPromptSection[]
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

export function estimateTokens(text: string): number {
  if (!text) return 0
  let cjkCount = 0
  let nonCjkCount = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjkCount += 1
    } else {
      nonCjkCount += 1
    }
  }
  return Math.max(1, Math.ceil(cjkCount * 0.7 + nonCjkCount / 4))
}

export function ensureIdentitiesRoot(rootDir: string): string {
  const resolved = path.resolve(rootDir)
  fs.mkdirSync(resolved, { recursive: true })
  return resolved
}

function listMarkdownFilesInDir(identityDir: string): string[] {
  if (!fs.existsSync(identityDir)) return []
  const entries = fs.readdirSync(identityDir, { withFileTypes: true })
  return entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))
}

function buildEffectiveOrder(metaOrder: string[], diskFiles: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  const diskSet = new Set(diskFiles)
  for (const name of metaOrder) {
    if (diskSet.has(name) && !seen.has(name)) {
      seen.add(name)
      result.push(name)
    }
  }
  for (const name of DEFAULT_FRAGMENT_ORDER) {
    if (diskSet.has(name) && !seen.has(name)) {
      seen.add(name)
      result.push(name)
    }
  }
  for (const name of diskFiles) {
    if (!seen.has(name)) {
      seen.add(name)
      result.push(name)
    }
  }
  return result
}

export function readIdentity(identityDir: string, sourceLabel = 'Vault'): IdentityRecord | null {
  const resolvedDir = path.resolve(identityDir)
  if (!fs.existsSync(resolvedDir)) return null
  const stat = fs.statSync(resolvedDir)
  if (!stat.isDirectory()) return null

  const diskFiles = listMarkdownFilesInDir(resolvedDir)
  const metaPath = path.join(resolvedDir, 'identity.json')
  const folderId = path.basename(resolvedDir)

  let rawMeta: Partial<IdentityMeta> = {}
  const hasMetaFile = fs.existsSync(metaPath)
  if (hasMetaFile) {
    try {
      rawMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<IdentityMeta>
    } catch {
      rawMeta = {}
    }
  } else if (diskFiles.length === 0) {
    return null
  }

  const rawOrder = Array.isArray(rawMeta.order)
    ? rawMeta.order.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : [...DEFAULT_FRAGMENT_ORDER]
  const order = buildEffectiveOrder(rawOrder, diskFiles)

  const enabledFiles: Record<string, boolean> = {}
  const rawEnabled =
    rawMeta.enabledFiles && typeof rawMeta.enabledFiles === 'object' ? rawMeta.enabledFiles : {}
  for (const filename of order) {
    enabledFiles[filename] =
      typeof rawEnabled[filename] === 'boolean' ? Boolean(rawEnabled[filename]) : true
  }

  const meta: IdentityMeta = {
    id: typeof rawMeta.id === 'string' && rawMeta.id.trim() ? rawMeta.id.trim() : folderId,
    name: typeof rawMeta.name === 'string' && rawMeta.name.trim() ? rawMeta.name.trim() : folderId,
    description: typeof rawMeta.description === 'string' ? rawMeta.description : '',
    order,
    enabledFiles,
    tags: Array.isArray(rawMeta.tags)
      ? rawMeta.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      : [],
    updatedAt:
      typeof rawMeta.updatedAt === 'string' && rawMeta.updatedAt.trim()
        ? rawMeta.updatedAt
        : stat.mtime.toISOString(),
  }

  const files: IdentityFragment[] = order.map((filename, orderIndex) => {
    const absPath = path.join(resolvedDir, filename)
    let content = ''
    try {
      content = fs.readFileSync(absPath, 'utf8')
    } catch {
      content = ''
    }
    return {
      filename,
      absPath,
      enabled: enabledFiles[filename] !== false,
      orderIndex,
      content,
      charCount: content.length,
    }
  })

  return {
    id: meta.id,
    dir: resolvedDir,
    sourceLabel,
    meta,
    files,
  }
}

export function listIdentities(roots: IdentityRootSource[]): IdentityRecord[] {
  const results: IdentityRecord[] = []
  const seenDirs = new Set<string>()

  for (const root of roots) {
    const resolvedRoot = path.resolve(root.absPath)
    if (!fs.existsSync(resolvedRoot)) continue
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(resolvedRoot, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const candidateDir = path.join(resolvedRoot, entry.name)
      const normalized = path.resolve(candidateDir)
      if (seenDirs.has(normalized)) continue
      const rec = readIdentity(normalized, root.label)
      if (rec) {
        seenDirs.add(normalized)
        results.push(rec)
      }
    }
  }

  return results.sort((a, b) => a.meta.name.localeCompare(b.meta.name))
}

export interface CreateIdentityInput {
  name: string
  id?: string
  description?: string
  tags?: string[]
}

export function createIdentity(
  rootDir: string,
  input: CreateIdentityInput,
  sourceLabel = 'Vault',
): IdentityRecord {
  const resolvedRoot = ensureIdentitiesRoot(rootDir)
  const slug = slugifyIdentityId(input.id || input.name)
  const identityDir = path.join(resolvedRoot, slug)
  if (fs.existsSync(identityDir)) {
    throw new Error(`Identity "${slug}" already exists at ${identityDir}`)
  }
  fs.mkdirSync(identityDir, { recursive: true })

  const now = new Date().toISOString()
  const displayName = input.name.trim() || slug
  const description = (input.description ?? '').trim()
  const tags = (input.tags ?? []).map((t) => t.trim()).filter(Boolean)

  const meta: IdentityMeta = {
    id: slug,
    name: displayName,
    description,
    order: [...DEFAULT_FRAGMENT_ORDER],
    enabledFiles: {
      'SYSTEM.md': true,
      'SOUL.md': true,
      'WORLD.md': true,
    },
    tags,
    updatedAt: now,
  }

  const systemStarter = [
    `# SYSTEM - ${displayName}`,
    '',
    'Define core operating rules, safety boundaries, and response discipline.',
    '',
    '- Follow user instructions accurately and verify assumptions before acting.',
    '- Keep outputs structured, concise, and verifiable.',
    '',
  ].join('\n')

  const soulStarter = [
    `# SOUL - ${displayName}`,
    '',
    'Define persona traits, communication tone, and reasoning style.',
    '',
    '- Direct, calm, and collaborative engineering tone.',
    '- Prefer clear trade-offs over vague advice.',
    '',
  ].join('\n')

  const worldStarter = [
    `# WORLD - ${displayName}`,
    '',
    'Define domain background, workspace context, and shared conventions.',
    '',
    '- Workspace conventions, glossary, and project context go here.',
    '',
  ].join('\n')

  fs.writeFileSync(path.join(identityDir, 'identity.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  fs.writeFileSync(path.join(identityDir, 'SYSTEM.md'), systemStarter, 'utf8')
  fs.writeFileSync(path.join(identityDir, 'SOUL.md'), soulStarter, 'utf8')
  fs.writeFileSync(path.join(identityDir, 'WORLD.md'), worldStarter, 'utf8')

  const created = readIdentity(identityDir, sourceLabel)
  if (!created) {
    throw new Error(`Failed to read newly created identity at ${identityDir}`)
  }
  return created
}

export interface UpdateIdentityMetaPatch {
  name?: string
  description?: string
  order?: string[]
  enabledFiles?: Record<string, boolean>
  tags?: string[]
}

export function updateIdentityMeta(
  identityDir: string,
  patch: UpdateIdentityMetaPatch,
  sourceLabel = 'Vault',
): IdentityRecord {
  const existing = readIdentity(identityDir, sourceLabel)
  if (!existing) {
    throw new Error(`Identity not found at ${identityDir}`)
  }
  const diskFiles = listMarkdownFilesInDir(existing.dir)
  const nextOrder = buildEffectiveOrder(patch.order ?? existing.meta.order, diskFiles)
  const nextEnabled: Record<string, boolean> = {}
  const mergedEnabled = {
    ...existing.meta.enabledFiles,
    ...(patch.enabledFiles ?? {}),
  }
  for (const filename of nextOrder) {
    nextEnabled[filename] = mergedEnabled[filename] !== false
  }

  const nextMeta: IdentityMeta = {
    ...existing.meta,
    name: typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim() : existing.meta.name,
    description:
      typeof patch.description === 'string' ? patch.description : existing.meta.description,
    order: nextOrder,
    enabledFiles: nextEnabled,
    tags: Array.isArray(patch.tags) ? patch.tags : existing.meta.tags,
    updatedAt: new Date().toISOString(),
  }

  fs.writeFileSync(
    path.join(existing.dir, 'identity.json'),
    `${JSON.stringify(nextMeta, null, 2)}\n`,
    'utf8',
  )
  const updated = readIdentity(existing.dir, sourceLabel)
  if (!updated) {
    throw new Error(`Failed to reload identity at ${existing.dir}`)
  }
  return updated
}

export function addIdentityFragment(
  identityDir: string,
  rawFilename: string,
  initialContent?: string,
  sourceLabel = 'Vault',
): { identity: IdentityRecord; absPath: string; filename: string } {
  const existing = readIdentity(identityDir, sourceLabel)
  if (!existing) {
    throw new Error(`Identity not found at ${identityDir}`)
  }
  const safeBase = path
    .basename(rawFilename.trim())
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (!safeBase) {
    throw new Error('Invalid fragment filename')
  }
  const filename = safeBase.toLowerCase().endsWith('.md') ? safeBase : `${safeBase}.md`
  const absPath = path.join(existing.dir, filename)
  if (!fs.existsSync(absPath)) {
    const title = filename.replace(/\.md$/i, '')
    const content =
      initialContent ??
      [`# ${title}`, '', 'Add custom prompt instructions for this fragment.', ''].join('\n')
    fs.writeFileSync(absPath, content, 'utf8')
  }

  const nextOrder = existing.meta.order.includes(filename)
    ? existing.meta.order
    : [...existing.meta.order, filename]
  const nextEnabled = {
    ...existing.meta.enabledFiles,
    [filename]: true,
  }
  const identity = updateIdentityMeta(
    existing.dir,
    { order: nextOrder, enabledFiles: nextEnabled },
    sourceLabel,
  )
  return { identity, absPath, filename }
}

export function composeIdentityPrompt(identityDir: string): ComposedPromptResult {
  const record = readIdentity(identityDir)
  if (!record) {
    throw new Error(`Identity not found at ${identityDir}`)
  }

  const blocks: string[] = []
  const includedFiles: string[] = []
  const sections: ComposedPromptSection[] = []

  for (const fragment of record.files) {
    if (!fragment.enabled) continue
    const trimmed = fragment.content.trim()
    if (!trimmed) continue
    includedFiles.push(fragment.filename)
    blocks.push(`<!-- fragment: ${fragment.filename} -->\n${trimmed}`)
    sections.push({
      filename: fragment.filename,
      charCount: trimmed.length,
      estimatedTokens: estimateTokens(trimmed),
    })
  }

  const prompt = blocks.join('\n\n')
  return {
    identityId: record.meta.id,
    identityName: record.meta.name,
    prompt,
    charCount: prompt.length,
    estimatedTokens: estimateTokens(prompt),
    includedFiles,
    sections,
  }
}
