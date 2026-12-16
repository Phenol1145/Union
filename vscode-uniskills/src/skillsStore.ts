import * as fs from 'node:fs'
import * as path from 'node:path'

export interface ParsedSkillFrontmatter {
  name: string
  description: string
  tags: string[]
  fields: Record<string, string | string[]>
  body: string
  rawFrontmatter: string
  hasFrontmatter: boolean
}

export interface SkillRootSource {
  absPath: string
  label: string
}

export interface SkillRecord {
  id: string
  name: string
  description: string
  tags: string[]
  skillDir: string
  skillFile: string
  sourceLabel: string
  rootPath: string
  body: string
  fields: Record<string, string | string[]>
  hasFrontmatter: boolean
  updatedAt: string
}

export function slugifySkillName(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return cleaned || `skill-${Date.now().toString(36)}`
}

function unquoteYamlScalar(raw: string): string {
  const s = raw.trim()
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    const inner = s.slice(1, -1)
    if (s.startsWith('"')) {
      return inner
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\r')
        .replace(/\\t/g, '\t')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\')
    }
    return inner.replace(/''/g, "'")
  }
  return s
}

function foldBlockLines(lines: string[], style: 'folded' | 'literal', chomp: 'strip' | 'clip' | 'keep'): string {
  let content = ''
  if (style === 'literal') {
    content = lines.join('\n')
  } else {
    const paragraphs: string[] = []
    let current: string[] = []
    for (const line of lines) {
      if (line.trim() === '') {
        if (current.length > 0) {
          paragraphs.push(current.join(' '))
          current = []
        } else {
          paragraphs.push('')
        }
      } else {
        current.push(line.trim())
      }
    }
    if (current.length > 0) {
      paragraphs.push(current.join(' '))
    }
    content = paragraphs.join('\n')
  }

  if (chomp === 'strip') {
    return content.replace(/\n+$/g, '')
  }
  if (chomp === 'clip') {
    return content.replace(/\n+$/g, '')
  }
  return content
}

/**
 * Parse SKILL.md YAML frontmatter (supports scalar strings, quoted values,
 * inline/multiline arrays, and YAML block scalars `>`, `>-`, `|+`, `|-`, `|`).
 */
export function parseSkillFrontmatter(raw: string): ParsedSkillFrontmatter {
  const normalized = String(raw ?? '').replace(/\r\n/g, '\n')
  const match = normalized.match(/^---\s*\n([\s\S]*?)\n---(?:\s*\n|$)([\s\S]*)$/)
  if (!match) {
    return {
      name: '',
      description: '',
      tags: [],
      fields: {},
      body: normalized.trim(),
      rawFrontmatter: '',
      hasFrontmatter: false,
    }
  }

  const rawFrontmatter = match[1]
  const body = match[2].trim()
  const lines = rawFrontmatter.split('\n')
  const fields: Record<string, string | string[]> = {}

  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim() || line.trim().startsWith('#')) {
      i += 1
      continue
    }

    const keyMatch = line.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/)
    if (!keyMatch) {
      i += 1
      continue
    }

    const key = keyMatch[1]
    const rest = keyMatch[2].trim()

    // Block scalar: >, >-, >+, |, |-, |+
    const blockMatch = rest.match(/^([>|])([-+])?(?:\d+)?(?:\s+#.*)?$/)
    if (blockMatch) {
      const style = blockMatch[1] === '>' ? 'folded' : 'literal'
      const chompChar = blockMatch[2]
      const chomp = chompChar === '-' ? 'strip' : chompChar === '+' ? 'keep' : 'clip'
      i += 1
      const blockLines: string[] = []
      let baseIndent: number | null = null
      while (i < lines.length) {
        const nextLine = lines[i]
        if (nextLine.trim() === '') {
          blockLines.push('')
          i += 1
          continue
        }
        const indentMatch = nextLine.match(/^(\s+)/)
        if (!indentMatch) break
        const indentLen = indentMatch[1].length
        if (baseIndent === null) {
          baseIndent = indentLen
        }
        if (indentLen < baseIndent) break
        blockLines.push(nextLine.slice(baseIndent))
        i += 1
      }
      fields[key] = foldBlockLines(blockLines, style, chomp)
      continue
    }

    // Inline list: [a, b, c]
    if (rest.startsWith('[') && rest.endsWith(']')) {
      const inner = rest.slice(1, -1).trim()
      fields[key] = inner
        ? inner
            .split(',')
            .map((item) => unquoteYamlScalar(item))
            .filter(Boolean)
        : []
      i += 1
      continue
    }

    // Empty rest -> check for indented list items (`- value`)
    if (rest === '') {
      const items: string[] = []
      let j = i + 1
      while (j < lines.length) {
        const listMatch = lines[j].match(/^\s*-\s+(.*)$/)
        if (!listMatch) break
        const val = unquoteYamlScalar(listMatch[1])
        if (val) items.push(val)
        j += 1
      }
      if (items.length > 0) {
        fields[key] = items
        i = j
        continue
      }
      fields[key] = ''
      i += 1
      continue
    }

    fields[key] = unquoteYamlScalar(rest)
    i += 1
  }

  const name = typeof fields.name === 'string' ? fields.name.trim() : ''
  const description = typeof fields.description === 'string' ? fields.description.trim() : ''
  const rawTags = fields.tags
  const tags = Array.isArray(rawTags)
    ? rawTags
    : typeof rawTags === 'string' && rawTags.trim()
      ? rawTags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
      : []

  return {
    name,
    description,
    tags,
    fields,
    body,
    rawFrontmatter,
    hasFrontmatter: true,
  }
}

export function ensureSkillsRoot(rootDir: string): string {
  const resolved = path.resolve(rootDir)
  fs.mkdirSync(resolved, { recursive: true })
  return resolved
}

function formatYamlDescription(description: string): string {
  const clean = description.trim() || 'Describe when and how this skill should be triggered.'
  if (clean.includes('\n')) {
    const indented = clean
      .split('\n')
      .map((line) => `  ${line}`)
      .join('\n')
    return `|-\n${indented}`
  }
  if (/[:#[\]{}&*!|>'"%@`]/.test(clean)) {
    return `"${clean.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
  }
  return clean
}

export function createSkillScaffold(
  rootDir: string,
  name: string,
  description: string,
  sourceLabel = 'Vault',
): SkillRecord {
  const resolvedRoot = ensureSkillsRoot(rootDir)
  const slug = slugifySkillName(name)
  const skillDir = path.join(resolvedRoot, slug)
  const skillFile = path.join(skillDir, 'SKILL.md')

  if (fs.existsSync(skillFile)) {
    throw new Error(`Skill "${slug}" already exists at ${skillFile}`)
  }

  fs.mkdirSync(skillDir, { recursive: true })
  const formattedDesc = formatYamlDescription(description)
  const content = [
    '---',
    `name: ${slug}`,
    `description: ${formattedDesc}`,
    '---',
    '',
    `# ${name.trim() || slug}`,
    '',
    '## When to Use',
    '',
    '- Outline trigger conditions and scope here.',
    '',
    '## Procedure',
    '',
    '1. Inspect inputs and context.',
    '2. Execute the workflow step by step.',
    '3. Verify outputs before reporting completion.',
    '',
  ].join('\n')

  fs.writeFileSync(skillFile, content, 'utf8')
  const parsed = parseSkillFrontmatter(content)
  const stat = fs.statSync(skillFile)

  return {
    id: slug,
    name: parsed.name || slug,
    description: parsed.description,
    tags: parsed.tags,
    skillDir,
    skillFile,
    sourceLabel,
    rootPath: resolvedRoot,
    body: parsed.body,
    fields: parsed.fields,
    hasFrontmatter: parsed.hasFrontmatter,
    updatedAt: stat.mtime.toISOString(),
  }
}

export function discoverSkills(roots: SkillRootSource[]): SkillRecord[] {
  const results: SkillRecord[] = []
  const seenFiles = new Set<string>()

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
      if (entry.name.startsWith('.')) continue
      const candidateDir = path.join(resolvedRoot, entry.name)
      let isDir = entry.isDirectory()
      if (!isDir && entry.isSymbolicLink()) {
        try {
          isDir = fs.statSync(candidateDir).isDirectory()
        } catch {
          isDir = false
        }
      }
      if (!isDir) continue

      const skillFile = path.join(candidateDir, 'SKILL.md')
      if (!fs.existsSync(skillFile)) continue
      const normalizedFile = path.resolve(skillFile)
      if (seenFiles.has(normalizedFile)) continue
      seenFiles.add(normalizedFile)

      try {
        const raw = fs.readFileSync(normalizedFile, 'utf8')
        const stat = fs.statSync(normalizedFile)
        const parsed = parseSkillFrontmatter(raw)
        const slug = entry.name
        results.push({
          id: slug,
          name: parsed.name || slug,
          description: parsed.description,
          tags: parsed.tags,
          skillDir: path.resolve(candidateDir),
          skillFile: normalizedFile,
          sourceLabel: root.label,
          rootPath: resolvedRoot,
          body: parsed.body,
          fields: parsed.fields,
          hasFrontmatter: parsed.hasFrontmatter,
          updatedAt: stat.mtime.toISOString(),
        })
      } catch {
        // skip unreadable skill file
      }
    }
  }

  return results.sort((a, b) => a.name.localeCompare(b.name))
}
