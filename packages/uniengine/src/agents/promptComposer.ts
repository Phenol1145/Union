/**
 * Prompt Composer - Assembles effective session system prompts from:
 * 1. UniIdentity fragments (`<materialsRoot>/Identities/<identityId>/identity.json` + enabled `.md` files in order: SYSTEM.md -> SOUL.md -> WORLD.md -> ...)
 * 2. UniSkills (`SKILL.md` from Materials Vault, workspace, or user home directories, with YAML frontmatter stripped and safe length bounds)
 * 3. Preset / Session base `systemPrompt`
 *
 * Isolates all `node:fs` reads away from `sessionMeta.ts`.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const DEFAULT_IDENTITY_FRAGMENT_ORDER = ['SYSTEM.md', 'SOUL.md', 'WORLD.md'] as const;
export const DEFAULT_MAX_SKILL_CHARS = 12_000;
export const DEFAULT_MAX_TOTAL_SKILL_CHARS = 32_000;
const SKIPPED_SKILL_PLACEHOLDERS = new Set(['union-micro-kernel']);

export interface PromptCompositionSource {
  kind: 'identity' | 'skill' | 'base';
  id: string;
  path?: string;
  chars: number;
}

export interface ComposeSessionSystemPromptInput {
  materialsRoot?: string;
  workspaceRoot?: string;
  identityId?: string;
  skills?: readonly string[];
  baseSystemPrompt?: string;
  /** Optional home directory override (defaults to `os.homedir()`). */
  homeDir?: string;
  /** Optional per-skill character limit (defaults to 12000). */
  maxSkillChars?: number;
  /** Optional total character budget across all skills (defaults to 32000). */
  maxTotalSkillChars?: number;
}

export interface ComposeSessionSystemPromptResult {
  systemPrompt: string;
  sources: PromptCompositionSource[];
}

interface RawIdentityMeta {
  order?: unknown;
  enabledFiles?: unknown;
}

function isSafeSegment(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  if (trimmed === '.' || trimmed === '..') return false;
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) return false;
  return true;
}

function isInsideRoot(rootDir: string, targetPath: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  return resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`);
}

function listMarkdownFiles(dirPath: string): string[] {
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

function buildEffectiveFragmentOrder(metaOrder: string[], diskFiles: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  const diskSet = new Set(diskFiles);

  for (const name of metaOrder) {
    if (diskSet.has(name) && !seen.has(name)) {
      seen.add(name);
      result.push(name);
    }
  }
  for (const name of DEFAULT_IDENTITY_FRAGMENT_ORDER) {
    if (diskSet.has(name) && !seen.has(name)) {
      seen.add(name);
      result.push(name);
    }
  }
  for (const name of diskFiles) {
    if (!seen.has(name)) {
      seen.add(name);
      result.push(name);
    }
  }
  return result;
}

/** Strip leading YAML frontmatter (`--- ... ---`) from a Markdown file. */
export function stripYamlFrontmatter(content: string): string {
  const normalized = content.replace(/^\uFEFF/, '');
  const match = normalized.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
  if (!match) return normalized;
  return normalized.slice(match[0].length);
}

function resolveSkillMarkdownPath(
  skillName: string,
  materialsRoot: string | undefined,
  workspaceRoot: string | undefined,
  homeDir: string
): string | null {
  if (!isSafeSegment(skillName)) return null;

  const candidates: Array<{ root: string; file: string }> = [];
  if (materialsRoot?.trim()) {
    const root = path.resolve(materialsRoot.trim(), 'Skills');
    candidates.push({ root, file: path.join(root, skillName, 'SKILL.md') });
  }
  if (workspaceRoot?.trim()) {
    const dshRoot = path.resolve(workspaceRoot.trim(), '.dsh', 'skills');
    candidates.push({ root: dshRoot, file: path.join(dshRoot, skillName, 'SKILL.md') });
    const agentsRoot = path.resolve(workspaceRoot.trim(), '.agents', 'skills');
    candidates.push({ root: agentsRoot, file: path.join(agentsRoot, skillName, 'SKILL.md') });
  }
  const homeDshRoot = path.resolve(homeDir, '.union', 'dsh', 'skills');
  candidates.push({ root: homeDshRoot, file: path.join(homeDshRoot, skillName, 'SKILL.md') });
  const homeAgentsRoot = path.resolve(homeDir, '.agents', 'skills');
  candidates.push({ root: homeAgentsRoot, file: path.join(homeAgentsRoot, skillName, 'SKILL.md') });

  for (const candidate of candidates) {
    if (!isInsideRoot(candidate.root, candidate.file)) continue;
    try {
      const st = fs.statSync(candidate.file);
      if (st.isFile()) return candidate.file;
    } catch {
      // Try next search location
    }
  }
  return null;
}

/**
 * Compose an effective session system prompt in strict order:
 * `Identity (SYSTEM.md -> SOUL.md -> WORLD.md -> ...)` -> `Skills (## Skill: <name>)` -> `baseSystemPrompt`.
 */
export function composeSessionSystemPrompt(
  input: ComposeSessionSystemPromptInput
): ComposeSessionSystemPromptResult {
  const sections: string[] = [];
  const sources: PromptCompositionSource[] = [];

  const materialsRoot = input.materialsRoot?.trim() || undefined;
  const workspaceRoot = input.workspaceRoot?.trim() || undefined;
  const identityId = input.identityId?.trim() || undefined;
  const homeDir = input.homeDir?.trim() || os.homedir();
  const maxSkillChars =
    typeof input.maxSkillChars === 'number' && Number.isFinite(input.maxSkillChars) && input.maxSkillChars > 0
      ? Math.floor(input.maxSkillChars)
      : DEFAULT_MAX_SKILL_CHARS;
  const maxTotalSkillChars =
    typeof input.maxTotalSkillChars === 'number' &&
    Number.isFinite(input.maxTotalSkillChars) &&
    input.maxTotalSkillChars > 0
      ? Math.floor(input.maxTotalSkillChars)
      : DEFAULT_MAX_TOTAL_SKILL_CHARS;

  // 1. Identity fragments from <materialsRoot>/Identities/<identityId>
  if (identityId && materialsRoot && isSafeSegment(identityId)) {
    const identitiesRoot = path.resolve(materialsRoot, 'Identities');
    const identityDir = path.join(identitiesRoot, identityId);
    if (isInsideRoot(identitiesRoot, identityDir)) {
      let isDir = false;
      try {
        isDir = fs.statSync(identityDir).isDirectory();
      } catch {
        isDir = false;
      }

      if (isDir) {
        const diskFiles = listMarkdownFiles(identityDir);
        const metaPath = path.join(identityDir, 'identity.json');
        let rawMeta: RawIdentityMeta = {};
        try {
          if (fs.existsSync(metaPath)) {
            rawMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as RawIdentityMeta;
          }
        } catch {
          rawMeta = {};
        }

        const metaOrder = Array.isArray(rawMeta.order)
          ? rawMeta.order.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          : [...DEFAULT_IDENTITY_FRAGMENT_ORDER];
        const enabledMap =
          rawMeta.enabledFiles && typeof rawMeta.enabledFiles === 'object'
            ? (rawMeta.enabledFiles as Record<string, unknown>)
            : {};

        const effectiveOrder = buildEffectiveFragmentOrder(metaOrder, diskFiles);
        for (const filename of effectiveOrder) {
          if (enabledMap[filename] === false) continue;
          const absPath = path.join(identityDir, filename);
          if (!isInsideRoot(identityDir, absPath)) continue;
          try {
            const text = fs.readFileSync(absPath, 'utf8').trim();
            if (!text) continue;
            sections.push(text);
            sources.push({
              kind: 'identity',
              id: `${identityId}/${filename}`,
              path: absPath,
              chars: text.length,
            });
          } catch {
            // Skip unreadable fragment
          }
        }
      }
    }
  }

  // 2. Skills (SKILL.md with YAML frontmatter stripped and safe char bounds)
  const rawSkills = Array.isArray(input.skills) ? input.skills : [];
  const seenSkills = new Set<string>();
  let totalSkillChars = 0;

  for (const rawName of rawSkills) {
    const skillName = String(rawName ?? '').trim();
    if (!skillName || seenSkills.has(skillName) || SKIPPED_SKILL_PLACEHOLDERS.has(skillName)) {
      continue;
    }
    seenSkills.add(skillName);

    const remainingBudget = maxTotalSkillChars - totalSkillChars;
    if (remainingBudget <= 0) break;

    const skillPath = resolveSkillMarkdownPath(skillName, materialsRoot, workspaceRoot, homeDir);
    if (!skillPath) continue;

    let rawContent = '';
    try {
      rawContent = fs.readFileSync(skillPath, 'utf8');
    } catch {
      continue;
    }

    let body = stripYamlFrontmatter(rawContent).trim();
    if (!body) continue;

    const header = `## Skill: ${skillName}\n\n`;
    const effectiveLimit = Math.min(maxSkillChars, Math.max(0, remainingBudget - header.length));
    if (effectiveLimit <= 0) break;

    if (body.length > effectiveLimit) {
      const suffix = '\n[... truncated]';
      const sliceLen = Math.max(0, effectiveLimit - suffix.length);
      body = `${body.slice(0, sliceLen).trimEnd()}${suffix}`;
    }

    const section = `${header}${body}`;
    sections.push(section);
    totalSkillChars += section.length;
    sources.push({
      kind: 'skill',
      id: skillName,
      path: skillPath,
      chars: section.length,
    });
  }

  // 3. Base system prompt
  const basePrompt = input.baseSystemPrompt?.trim();
  if (basePrompt) {
    sections.push(basePrompt);
    sources.push({
      kind: 'base',
      id: 'systemPrompt',
      chars: basePrompt.length,
    });
  }

  return {
    systemPrompt: sections.join('\n\n'),
    sources,
  };
}
