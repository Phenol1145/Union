/**
 * UniManager Project Profile (`.umpp`) Persistence & UniStorage Workspace Folder References
 *
 * Persists each project's full management snapshot to `<workspaceRoot>/UniManager/<identifier>.umpp`
 * via VaultKernel and stores workspace folder references in DbKernel (`manager_project_folders`).
 *
 * Strictly zero bare `node:fs`, zero bare `fetch`, zero colored Unicode emojis.
 */
import type { EngineKernels } from '../kernels/index.js';
import type { ManagerStore } from './store.js';
import type { ManagerIssue, ManagerIssueType, ManagerProject } from './types.js';

export const MANAGER_PROFILE_KIND = 'unimanager.project-profile' as const;
export const MANAGER_PROFILE_VERSION = 1 as const;
export const MANAGER_PROFILE_DIR = 'UniManager' as const;
export const MANAGER_PROFILE_EXT = '.umpp' as const;

export interface ManagerWorkspaceFolderRef {
  physicalId: string; // e.g. 'workspace://UniMap' or 'workspace://mount/<id>/<rel>'
  absPath?: string;
  label: string;
  mountId?: string;
  relPath?: string;
  addedAt: number;
}

export interface UniManagerProjectProfile {
  kind: 'unimanager.project-profile';
  version: 1;
  projectId: string;
  identifier: string; // e.g. 'UNION'
  name: string;
  description?: string;
  filePath: string; // 'UniManager/<identifier>.umpp'
  workspaceFolders: ManagerWorkspaceFolderRef[];
  states: Array<{ id: string; name: string; group: string; color?: string }>;
  cycles: Array<{ id: string; name: string; status: string; startDate?: string; endDate?: string }>;
  modules: Array<{ id: string; name: string; status: string }>;
  milestones: Array<{ id: string; title: string; dueDate?: string; status: string }>;
  issues: Array<{
    id: string;
    sequenceId: number;
    key: string;
    title: string;
    stateId: string;
    priority: string;
    issueType?: ManagerIssueType;
    labels?: string[];
    assignees?: string[];
    cycleId?: string;
    moduleId?: string;
    updatedAt: number;
  }>;
  updatedAt: number;
}

export interface LinkWorkspaceFolderInput {
  projectId: string;
  physicalId: string;
  absPath?: string;
  label?: string;
  mountId?: string;
  relPath?: string;
}

export interface UnlinkWorkspaceFolderInput {
  projectId: string;
  physicalId: string;
}

export interface ManagerProfileFolderMutationResult {
  profile: UniManagerProjectProfile;
  workspaceFolders: ManagerWorkspaceFolderRef[];
}

export interface ManagerProfileListResult {
  profiles: UniManagerProjectProfile[];
}

export interface ManagerProfileGetResult {
  profile: UniManagerProjectProfile;
  filePath: string;
}

export interface ManagerProfileSyncResult {
  synced: UniManagerProjectProfile[];
}

interface ProjectFolderRow {
  project_id: string;
  physical_id: string;
  abs_path: string | null;
  label: string;
  mount_id: string | null;
  rel_path: string | null;
  added_at: number;
}

const PROFILE_FOLDERS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS manager_project_folders (
  project_id TEXT NOT NULL REFERENCES manager_projects(id) ON DELETE CASCADE,
  physical_id TEXT NOT NULL,
  abs_path TEXT,
  label TEXT NOT NULL,
  mount_id TEXT,
  rel_path TEXT,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, physical_id)
);

CREATE INDEX IF NOT EXISTS idx_manager_project_folders_project
  ON manager_project_folders(project_id, added_at);
`;

export function sanitizeProfileSlug(identifier: string): string {
  const trimmed = identifier.trim();
  const cleaned = trimmed.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  if (!cleaned) {
    throw new Error(`Invalid project profile identifier: "${identifier}"`);
  }
  return cleaned;
}

export function profileRelPath(identifier: string): string {
  const slug = sanitizeProfileSlug(identifier);
  return `${MANAGER_PROFILE_DIR}/${slug}${MANAGER_PROFILE_EXT}`;
}

function deriveFolderLabel(input: {
  label?: string;
  relPath?: string;
  physicalId: string;
  absPath?: string;
}): string {
  if (input.label && input.label.trim().length > 0) {
    return input.label.trim();
  }
  const relClean = input.relPath?.replace(/\\/g, '/').replace(/\/+$/g, '').trim();
  if (relClean) {
    const parts = relClean.split('/').filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1]!;
  }
  const withoutScheme = input.physicalId
    .trim()
    .replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '')
    .replace(/\/+$/g, '');
  const idParts = withoutScheme.split('/').filter(Boolean);
  if (idParts.length > 0) {
    return idParts[idParts.length - 1]!;
  }
  if (input.absPath && input.absPath.trim().length > 0) {
    const absParts = input.absPath.replace(/\\/g, '/').replace(/\/+$/g, '').split('/').filter(Boolean);
    if (absParts.length > 0) return absParts[absParts.length - 1]!;
  }
  return input.physicalId.trim();
}

function resolveIssueStateId(project: ManagerProject, issue: ManagerIssue): string {
  const stateNameLower = issue.stateName.trim().toLowerCase();
  const exact = project.workflowStates.find(
    (s) => s.name.trim().toLowerCase() === stateNameLower || s.id.trim().toLowerCase() === stateNameLower
  );
  if (exact) return exact.id;
  const byGroup = project.workflowStates.find((s) => s.group === issue.stateGroup);
  if (byGroup) return byGroup.id;
  return issue.stateName || issue.stateGroup;
}

function parseProfileJson(raw: string, fallbackFilePath: string): UniManagerProjectProfile | null {
  try {
    const parsed = JSON.parse(raw) as Partial<UniManagerProjectProfile> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.kind !== MANAGER_PROFILE_KIND || parsed.version !== MANAGER_PROFILE_VERSION) {
      return null;
    }
    if (typeof parsed.projectId !== 'string' || typeof parsed.identifier !== 'string') {
      return null;
    }
    return {
      kind: MANAGER_PROFILE_KIND,
      version: MANAGER_PROFILE_VERSION,
      projectId: parsed.projectId,
      identifier: parsed.identifier,
      name: typeof parsed.name === 'string' ? parsed.name : parsed.identifier,
      ...(typeof parsed.description === 'string' && parsed.description.length > 0
        ? { description: parsed.description }
        : {}),
      filePath: typeof parsed.filePath === 'string' && parsed.filePath.length > 0
        ? parsed.filePath
        : fallbackFilePath,
      workspaceFolders: Array.isArray(parsed.workspaceFolders) ? parsed.workspaceFolders : [],
      states: Array.isArray(parsed.states) ? parsed.states : [],
      cycles: Array.isArray(parsed.cycles) ? parsed.cycles : [],
      modules: Array.isArray(parsed.modules) ? parsed.modules : [],
      milestones: Array.isArray(parsed.milestones) ? parsed.milestones : [],
      issues: Array.isArray(parsed.issues) ? parsed.issues : [],
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export class ManagerProfileService {
  constructor(
    public readonly kernels: EngineKernels,
    public readonly store: ManagerStore
  ) {
    this.initSchema();
  }

  private initSchema(): void {
    const statements = PROFILE_FOLDERS_SCHEMA_SQL.split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const stmt of statements) {
      this.kernels.db.sqlExec(`${stmt};`);
    }
  }

  private mapFolderRow(row: ProjectFolderRow): ManagerWorkspaceFolderRef {
    return {
      physicalId: row.physical_id,
      ...(row.abs_path ? { absPath: row.abs_path } : {}),
      label: row.label,
      ...(row.mount_id ? { mountId: row.mount_id } : {}),
      ...(row.rel_path ? { relPath: row.rel_path } : {}),
      addedAt: Number(row.added_at),
    };
  }

  public listWorkspaceFolders(projectIdOrKey: string): ManagerWorkspaceFolderRef[] {
    const project = this.store.getProject(projectIdOrKey);
    if (!project) {
      throw new Error(`Project not found: ${projectIdOrKey}`);
    }
    const rows = this.kernels.db.sqlQuery<ProjectFolderRow>(
      `SELECT project_id, physical_id, abs_path, label, mount_id, rel_path, added_at
       FROM manager_project_folders
       WHERE project_id = ?
       ORDER BY added_at ASC, physical_id ASC;`,
      [project.id]
    );
    return rows.map((row) => this.mapFolderRow(row));
  }

  public buildProjectProfile(projectIdOrKey: string): UniManagerProjectProfile {
    const project = this.store.getProject(projectIdOrKey);
    if (!project) {
      throw new Error(`Project not found: ${projectIdOrKey}`);
    }

    const filePath = profileRelPath(project.key);
    const workspaceFolders = this.listWorkspaceFolders(project.id);
    const states = [...project.workflowStates]
      .sort((a, b) => a.sequence - b.sequence)
      .map((s) => ({
        id: s.id,
        name: s.name,
        group: s.group,
        ...(s.color ? { color: s.color } : {}),
      }));

    const cycles = this.store.listCycles(project.id).map((c) => ({
      id: c.id,
      name: c.name,
      status: c.status,
      ...(c.startDate ? { startDate: c.startDate } : {}),
      ...(c.endDate ? { endDate: c.endDate } : {}),
    }));

    const modules = this.store.listModules(project.id).map((m) => ({
      id: m.id,
      name: m.name,
      status: m.status,
    }));

    const milestones = this.store.listMilestones(project.id).map((ms) => ({
      id: ms.id,
      title: ms.name,
      ...(ms.targetDate ? { dueDate: ms.targetDate } : {}),
      status: ms.status,
    }));

    const issues = this.store.listIssues({ projectId: project.id }).map((i) => ({
      id: i.id,
      sequenceId: i.sequenceId,
      key: i.identifier,
      title: i.title,
      stateId: resolveIssueStateId(project, i),
      priority: i.priority,
      issueType: i.issueType,
      labels: [...i.labels],
      assignees: [...i.assigneeRefs],
      ...(i.cycleId ? { cycleId: i.cycleId } : {}),
      ...(i.moduleId ? { moduleId: i.moduleId } : {}),
      updatedAt: i.updatedAt,
    }));

    return {
      kind: MANAGER_PROFILE_KIND,
      version: MANAGER_PROFILE_VERSION,
      projectId: project.id,
      identifier: project.key,
      name: project.name,
      ...(project.description ? { description: project.description } : {}),
      filePath,
      workspaceFolders,
      states,
      cycles,
      modules,
      milestones,
      issues,
      updatedAt: Date.now(),
    };
  }

  public syncProjectProfile(projectIdOrKey: string): UniManagerProjectProfile {
    const profile = this.buildProjectProfile(projectIdOrKey);
    const json = `${JSON.stringify(profile, null, 2)}\n`;
    this.kernels.vault.writeTextAtomic(profile.filePath, json);
    return profile;
  }

  /**
   * Non-blocking profile sync after mutations; swallows vault I/O failures so
   * relational mutations remain atomic even if vault is temporarily unavailable.
   */
  public safeSyncProjectProfile(projectIdOrKey: string): UniManagerProjectProfile | null {
    try {
      return this.syncProjectProfile(projectIdOrKey);
    } catch {
      return null;
    }
  }

  public safeDeleteProfileFile(identifier: string): boolean {
    try {
      const filePath = profileRelPath(identifier);
      return this.kernels.vault.deleteIfExists(filePath);
    } catch {
      return false;
    }
  }

  public syncProfiles(projectIdOrKey?: string): ManagerProfileSyncResult {
    if (projectIdOrKey && projectIdOrKey.trim().length > 0) {
      const profile = this.syncProjectProfile(projectIdOrKey.trim());
      return { synced: [profile] };
    }
    const projects = this.store.listProjects();
    const synced: UniManagerProjectProfile[] = [];
    for (const project of projects) {
      synced.push(this.syncProjectProfile(project.id));
    }
    return { synced };
  }

  public listProfiles(): ManagerProfileListResult {
    const byFilePath = new Map<string, UniManagerProjectProfile>();
    const coveredProjectIds = new Set<string>();
    const coveredIdentifiers = new Set<string>();

    for (const project of this.store.listProjects()) {
      const profile = this.safeSyncProjectProfile(project.id) ?? this.buildProjectProfile(project.id);
      byFilePath.set(profile.filePath, profile);
      coveredProjectIds.add(profile.projectId);
      coveredIdentifiers.add(profile.identifier.toUpperCase());
    }

    try {
      const entries = this.kernels.vault.listDir(MANAGER_PROFILE_DIR);
      for (const entry of entries) {
        if (entry.type !== 'file' || !entry.name.endsWith(MANAGER_PROFILE_EXT)) continue;
        if (byFilePath.has(entry.relPath)) continue;
        const raw = this.kernels.vault.readTextIfExists(entry.relPath);
        if (!raw) continue;
        const parsed = parseProfileJson(raw, entry.relPath);
        if (!parsed) continue;
        if (
          coveredProjectIds.has(parsed.projectId) ||
          coveredIdentifiers.has(parsed.identifier.toUpperCase())
        ) {
          continue;
        }
        byFilePath.set(entry.relPath, parsed);
      }
    } catch {
      // Vault unavailable: return in-store profiles
    }

    const profiles = Array.from(byFilePath.values()).sort((a, b) =>
      a.identifier.localeCompare(b.identifier)
    );
    return { profiles };
  }

  public getProfile(projectIdOrKey: string): ManagerProfileGetResult {
    const trimmed = projectIdOrKey.trim();
    if (!trimmed) {
      throw new Error('Invalid projectIdOrKey: must be a non-empty string');
    }

    const project = this.store.getProject(trimmed);
    if (project) {
      const profile = this.safeSyncProjectProfile(project.id) ?? this.buildProjectProfile(project.id);
      return { profile, filePath: profile.filePath };
    }

    // Fallback: inspect persisted `.umpp` files in UniManager/
    try {
      const directPath = profileRelPath(trimmed);
      const directRaw = this.kernels.vault.readTextIfExists(directPath);
      if (directRaw) {
        const parsed = parseProfileJson(directRaw, directPath);
        if (parsed) {
          return { profile: parsed, filePath: parsed.filePath };
        }
      }
    } catch {
      // ignore invalid slug or vault error
    }

    try {
      const entries = this.kernels.vault.listDir(MANAGER_PROFILE_DIR);
      const needleUpper = trimmed.toUpperCase();
      for (const entry of entries) {
        if (entry.type !== 'file' || !entry.name.endsWith(MANAGER_PROFILE_EXT)) continue;
        const raw = this.kernels.vault.readTextIfExists(entry.relPath);
        if (!raw) continue;
        const parsed = parseProfileJson(raw, entry.relPath);
        if (!parsed) continue;
        if (
          parsed.projectId === trimmed ||
          parsed.identifier.toUpperCase() === needleUpper
        ) {
          return { profile: parsed, filePath: parsed.filePath };
        }
      }
    } catch {
      // ignore vault error
    }

    throw new Error(`Project profile not found: ${projectIdOrKey}`);
  }

  public linkWorkspaceFolder(
    input: LinkWorkspaceFolderInput
  ): ManagerProfileFolderMutationResult {
    const project = this.store.getProject(input.projectId);
    if (!project) {
      throw new Error(`Project not found: ${input.projectId}`);
    }
    const physicalId = input.physicalId?.trim();
    if (!physicalId) {
      throw new Error('Invalid physicalId: must be a non-empty string');
    }

    const absPath = input.absPath?.trim() || null;
    const mountId = input.mountId?.trim() || null;
    const relPath = input.relPath?.trim() || null;
    const label = deriveFolderLabel({
      label: input.label,
      relPath: relPath ?? undefined,
      physicalId,
      absPath: absPath ?? undefined,
    });
    const addedAt = Date.now();

    this.kernels.db.sqlExec(
      `INSERT INTO manager_project_folders (
         project_id, physical_id, abs_path, label, mount_id, rel_path, added_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(project_id, physical_id) DO UPDATE SET
         abs_path = COALESCE(excluded.abs_path, manager_project_folders.abs_path),
         label = excluded.label,
         mount_id = COALESCE(excluded.mount_id, manager_project_folders.mount_id),
         rel_path = COALESCE(excluded.rel_path, manager_project_folders.rel_path);`,
      [project.id, physicalId, absPath, label, mountId, relPath, addedAt]
    );

    const profile = this.safeSyncProjectProfile(project.id) ?? this.buildProjectProfile(project.id);
    return {
      profile,
      workspaceFolders: profile.workspaceFolders,
    };
  }

  public unlinkWorkspaceFolder(
    input: UnlinkWorkspaceFolderInput
  ): ManagerProfileFolderMutationResult {
    const project = this.store.getProject(input.projectId);
    if (!project) {
      throw new Error(`Project not found: ${input.projectId}`);
    }
    const physicalId = input.physicalId?.trim();
    if (!physicalId) {
      throw new Error('Invalid physicalId: must be a non-empty string');
    }

    this.kernels.db.sqlExec(
      `DELETE FROM manager_project_folders WHERE project_id = ? AND physical_id = ?;`,
      [project.id, physicalId]
    );

    const profile = this.safeSyncProjectProfile(project.id) ?? this.buildProjectProfile(project.id);
    return {
      profile,
      workspaceFolders: profile.workspaceFolders,
    };
  }
}
