/**
 * UniStorage Project Environment Closure (`.union/` + `.usv` `ro/rw` pins)
 *
 * Declarative per-project closure stored under `<projectDir>/.union/<plugin>.usv`:
 * - `writableRoots`: local directories inside (or relative to) `projectDir` scanned for
 *   plugin-native writable files (`access: 'rw'`).
 * - `pins`: external references pinned into the closure (`access: 'ro' | 'rw'`, default `'ro'`)
 *   resolved via `absPath`, `storageRoots` + `relPath`, or `physicalId` (`workspace://`, `materials://`, `product://`).
 * - Backwards-compatible with standard `.usv` (`UniStorageViewFileV1`) documents.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { StorageMountsStore } from './mounts.js';
import {
  USV_KIND,
  USV_VERSION,
  formatPhysicalId,
  normalizePhysicalRelPath,
  parsePhysicalId,
  type StorageViewPinRef,
  type UniStorageViewFileV1,
} from './views.js';
import type { StorageSpaceKey, StorageSpaceRoots } from './zones.js';

export const UNION_PROJECT_DIR = '.union';
export const CLOSURE_EXT = '.usv';
export const PROJECT_PROFILE_FILENAME = 'project.umpp';

export const DEFAULT_CLOSURE_PLUGIN = 'unimap';

export const CLOSURE_PLUGIN_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  unimap: ['.um', '.mmd', '.mermaid', '.olook'],
  unipapers: ['.pdf', '.md'],
  unianki: ['.uat', '.uap', '.md'],
  unisearch: ['.uswl', '.md'],
  unitime: ['.uti', '.utp'],
  unichem: ['.cif', '.vasp', '.xyz', '.poscar', '.contcar'],
};

const CLOSURE_SKIP_DIRS = new Set<string>([
  '.git',
  'node_modules',
  '.union',
  '.unimap',
  'dist',
  'out',
]);

const CLOSURE_MAX_DEPTH = 6;
const PLUGIN_SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;

export interface ClosureFileEntry {
  name: string;
  relPath: string;
  absPath: string;
  physicalId: string;
  access: 'ro' | 'rw';
  exists: boolean;
  ext: string;
  label?: string;
}

export interface InitProjectClosureInput {
  projectDir: string;
  plugin?: string;
  name?: string;
  workspaceRoot?: string;
  mountsStore?: Pick<StorageMountsStore, 'upsertMount'>;
}

export interface InitProjectClosureResult {
  unionDir: string;
  viewPath: string;
  created: boolean;
  view: UniStorageViewFileV1;
}

export interface ResolveProjectClosureInput {
  viewPath?: string;
  projectDir?: string;
  plugin?: string;
  storageRoots?: Partial<StorageSpaceRoots>;
}

export interface ResolveProjectClosureResult {
  exists: boolean;
  unionDir: string;
  viewPath: string;
  plugin: string;
  view: UniStorageViewFileV1 | null;
  writableFiles: ClosureFileEntry[];
  readonlyRefs: ClosureFileEntry[];
}

export interface InspectProjectClosuresInput {
  projectDir: string;
  storageRoots?: Partial<StorageSpaceRoots>;
}

export interface ProjectClosureSummary {
  plugin: string;
  viewPath: string;
  name: string;
  writableCount: number;
  readonlyCount: number;
  writableFiles: ClosureFileEntry[];
  readonlyRefs: ClosureFileEntry[];
}

export interface InspectProjectClosuresResult {
  projectDir: string;
  unionDir: string;
  hasClosure: boolean;
  projectProfilePath: string | null;
  closures: ProjectClosureSummary[];
}

export interface PinClosureRefInput {
  viewPath?: string;
  projectDir?: string;
  plugin?: string;
  physicalId: string;
  absPath?: string;
  relPath?: string;
  label?: string;
  access?: 'ro' | 'rw';
  storageRoots?: Partial<StorageSpaceRoots>;
}

export interface UnpinClosureRefInput {
  viewPath?: string;
  projectDir?: string;
  plugin?: string;
  physicalId: string;
  storageRoots?: Partial<StorageSpaceRoots>;
}

function normalizePluginName(raw: string | undefined): string {
  const value = (raw ?? DEFAULT_CLOSURE_PLUGIN).trim().toLowerCase();
  if (!value || !PLUGIN_SLUG_RE.test(value)) {
    throw new Error(`Invalid closure plugin name: "${String(raw)}" (expected ^[a-z0-9][a-z0-9-]*$)`);
  }
  return value;
}

function requireProjectDir(raw: string | undefined): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('projectDir must be a non-empty path string');
  }
  return path.resolve(raw.trim());
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  );
  const content = `${JSON.stringify(data, null, 2)}\n`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function readClosureViewFile(viewPath: string): UniStorageViewFileV1 {
  const raw = fs.readFileSync(viewPath, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `Failed to parse closure .usv file "${viewPath}": ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid closure .usv document in "${viewPath}": expected JSON object`);
  }
  return parsed as UniStorageViewFileV1;
}

function resolveClosureLocations(input: {
  viewPath?: string;
  projectDir?: string;
  plugin?: string;
}): {
  projectDir: string;
  unionDir: string;
  viewPath: string;
  plugin: string;
} {
  if (typeof input.viewPath === 'string' && input.viewPath.trim()) {
    const absViewPath = path.resolve(input.viewPath.trim());
    const parentDir = path.dirname(absViewPath);
    const stem = path.basename(absViewPath, CLOSURE_EXT).trim().toLowerCase();
    const plugin = input.plugin
      ? normalizePluginName(input.plugin)
      : PLUGIN_SLUG_RE.test(stem)
        ? stem
        : DEFAULT_CLOSURE_PLUGIN;
    if (input.projectDir && input.projectDir.trim()) {
      const absProjectDir = path.resolve(input.projectDir.trim());
      return {
        projectDir: absProjectDir,
        unionDir: path.join(absProjectDir, UNION_PROJECT_DIR),
        viewPath: absViewPath,
        plugin,
      };
    }
    if (path.basename(parentDir) === UNION_PROJECT_DIR) {
      const inferredProjectDir = path.dirname(parentDir);
      return {
        projectDir: inferredProjectDir,
        unionDir: parentDir,
        viewPath: absViewPath,
        plugin,
      };
    }
    return {
      projectDir: parentDir,
      unionDir: path.join(parentDir, UNION_PROJECT_DIR),
      viewPath: absViewPath,
      plugin,
    };
  }

  const absProjectDir = requireProjectDir(input.projectDir);
  const plugin = normalizePluginName(input.plugin);
  const unionDir = path.join(absProjectDir, UNION_PROJECT_DIR);
  const viewPath = path.join(unionDir, `${plugin}${CLOSURE_EXT}`);
  return {
    projectDir: absProjectDir,
    unionDir,
    viewPath,
    plugin,
  };
}

function isPathInside(rootAbs: string, targetAbs: string): boolean {
  const rel = path.relative(rootAbs, targetAbs);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function computePhysicalIdForFile(
  absPath: string,
  relToProject: string,
  storageRoots?: Partial<StorageSpaceRoots>
): string {
  if (storageRoots) {
    const candidates: Array<{ space: StorageSpaceKey; root?: string }> = [
      { space: 'workspace', root: storageRoots.workspaceRoot },
      { space: 'materials', root: storageRoots.materialsRoot },
      { space: 'product', root: storageRoots.productRoot },
    ];
    for (const c of candidates) {
      if (!c.root) continue;
      const rootAbs = path.resolve(c.root);
      if (isPathInside(rootAbs, absPath)) {
        return formatPhysicalId(c.space, path.relative(rootAbs, absPath));
      }
    }
  }
  return formatPhysicalId('workspace', relToProject);
}

function resolvePinAbsPath(
  pin: StorageViewPinRef,
  projectDir: string,
  storageRoots?: Partial<StorageSpaceRoots>
): string {
  if (typeof pin.absPath === 'string' && pin.absPath.trim()) {
    return path.resolve(pin.absPath.trim());
  }
  if (typeof pin.relPath === 'string' && pin.relPath.trim() && storageRoots?.workspaceRoot) {
    return path.resolve(storageRoots.workspaceRoot, pin.relPath.trim());
  }
  const parsed = parsePhysicalId(pin.physicalId);
  if (parsed) {
    if (parsed.space === 'workspace') {
      const base = storageRoots?.workspaceRoot ? path.resolve(storageRoots.workspaceRoot) : projectDir;
      return path.resolve(base, parsed.relPath);
    }
    if (parsed.space === 'materials' && storageRoots?.materialsRoot) {
      return path.resolve(storageRoots.materialsRoot, parsed.relPath);
    }
    if (parsed.space === 'product' && storageRoots?.productRoot) {
      return path.resolve(storageRoots.productRoot, parsed.relPath);
    }
  }
  if (typeof pin.relPath === 'string' && pin.relPath.trim()) {
    return path.resolve(projectDir, pin.relPath.trim());
  }
  return '';
}

function scanWritableRoot(
  rootAbs: string,
  projectDir: string,
  allowedExts: ReadonlySet<string> | null,
  storageRoots: Partial<StorageSpaceRoots> | undefined,
  seenAbs: Set<string>,
  out: ClosureFileEntry[]
): void {
  let rootStat: fs.Stats;
  try {
    rootStat = fs.statSync(rootAbs);
  } catch {
    return;
  }
  if (!rootStat.isDirectory()) return;

  const walk = (dirAbs: string, depth: number): void => {
    if (depth > CLOSURE_MAX_DEPTH) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const name = entry.name;
      if (entry.isDirectory()) {
        if (CLOSURE_SKIP_DIRS.has(name)) continue;
        walk(path.join(dirAbs, name), depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(name).toLowerCase();
      if (allowedExts && !allowedExts.has(ext)) continue;

      const absPath = path.join(dirAbs, name);
      if (seenAbs.has(absPath)) continue;
      seenAbs.add(absPath);

      const rawRel = isPathInside(projectDir, absPath)
        ? path.relative(projectDir, absPath)
        : path.relative(rootAbs, absPath);
      const relPath = normalizePhysicalRelPath(rawRel);
      const physicalId = computePhysicalIdForFile(absPath, relPath, storageRoots);

      out.push({
        name,
        relPath,
        absPath,
        physicalId,
        access: 'rw',
        exists: true,
        ext,
      });
    }
  };

  walk(rootAbs, 0);
}

/**
 * Initialize `<projectDir>/.union/<plugin>.usv` if missing (preserving any existing file).
 * Optionally registers `projectDir` as a workspace mount in `mountsStore` (best-effort).
 */
export function initProjectClosure(input: InitProjectClosureInput): InitProjectClosureResult {
  const absProjectDir = requireProjectDir(input.projectDir);
  const plugin = normalizePluginName(input.plugin);
  const unionDir = path.join(absProjectDir, UNION_PROJECT_DIR);
  const viewPath = path.join(unionDir, `${plugin}${CLOSURE_EXT}`);

  fs.mkdirSync(unionDir, { recursive: true });

  let created = false;
  let view: UniStorageViewFileV1;

  if (fs.existsSync(viewPath)) {
    view = readClosureViewFile(viewPath);
  } else {
    const customName = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : '';
    const defaultName = `${path.basename(absProjectDir)} (${plugin})`;
    view = {
      kind: USV_KIND,
      version: USV_VERSION,
      id: `closure-${plugin}`,
      name: customName || defaultName,
      plugin,
      writableRoots: ['.'],
      pins: [],
      scope: { roles: ['workspace'] },
      filter: { combinator: 'and', rules: [] },
      forms: [
        {
          id: 'default',
          name: 'List View',
          type: 'list',
        },
      ],
      activeFormId: 'default',
      updatedAt: Date.now(),
    };
    writeJsonAtomic(viewPath, view);
    created = true;
  }

  if (input.mountsStore) {
    try {
      input.mountsStore.upsertMount({
        absPath: absProjectDir,
        role: 'workspace',
        ownerPlugin: plugin,
      });
    } catch {
      // Best-effort mount registration; do not block closure init
    }
  }

  return {
    unionDir,
    viewPath,
    created,
    view,
  };
}

/**
 * Resolve a project closure `.usv` view into its `writableFiles` and `readonlyRefs` (pins).
 */
export function resolveProjectClosure(
  input: ResolveProjectClosureInput
): ResolveProjectClosureResult {
  const loc = resolveClosureLocations(input);

  if (!fs.existsSync(loc.viewPath)) {
    return {
      exists: false,
      unionDir: loc.unionDir,
      viewPath: loc.viewPath,
      plugin: loc.plugin,
      view: null,
      writableFiles: [],
      readonlyRefs: [],
    };
  }

  const view = readClosureViewFile(loc.viewPath);
  const effectivePlugin =
    typeof view.plugin === 'string' && view.plugin.trim()
      ? view.plugin.trim().toLowerCase()
      : loc.plugin;

  const exts = CLOSURE_PLUGIN_EXTENSIONS[effectivePlugin];
  const allowedExts = exts ? new Set(exts.map((e) => e.toLowerCase())) : null;

  const writableRoots =
    Array.isArray(view.writableRoots) && view.writableRoots.length > 0
      ? view.writableRoots
      : ['.'];

  const seenAbs = new Set<string>();
  const writableFiles: ClosureFileEntry[] = [];
  for (const rawRoot of writableRoots) {
    if (typeof rawRoot !== 'string' || !rawRoot.trim()) continue;
    const trimmed = rawRoot.trim();
    const rootAbs = path.isAbsolute(trimmed)
      ? path.resolve(trimmed)
      : path.resolve(loc.projectDir, trimmed);
    scanWritableRoot(
      rootAbs,
      loc.projectDir,
      allowedExts,
      input.storageRoots,
      seenAbs,
      writableFiles
    );
  }
  writableFiles.sort((a, b) => a.relPath.localeCompare(b.relPath));

  const readonlyRefs: ClosureFileEntry[] = [];
  const pins = Array.isArray(view.pins) ? view.pins : [];
  for (const pin of pins) {
    if (!pin || typeof pin !== 'object' || typeof pin.physicalId !== 'string' || !pin.physicalId.trim()) {
      continue;
    }
    const absPath = resolvePinAbsPath(pin, loc.projectDir, input.storageRoots);
    const exists = Boolean(absPath) && fs.existsSync(absPath);
    const parsedPid = parsePhysicalId(pin.physicalId);
    const relPath =
      typeof pin.relPath === 'string' && pin.relPath.trim()
        ? normalizePhysicalRelPath(pin.relPath)
        : parsedPid
          ? parsedPid.relPath
          : absPath
            ? normalizePhysicalRelPath(path.relative(loc.projectDir, absPath))
            : '';
    const name =
      (typeof pin.label === 'string' && pin.label.trim()) ||
      (absPath ? path.basename(absPath) : relPath ? path.basename(relPath) : pin.physicalId);
    const ext = path.extname(absPath || relPath || pin.physicalId).toLowerCase();
    const access: 'ro' | 'rw' = pin.access === 'rw' ? 'rw' : 'ro';

    readonlyRefs.push({
      name,
      relPath,
      absPath,
      physicalId: pin.physicalId,
      access,
      exists,
      ext,
      ...(typeof pin.label === 'string' && pin.label.trim() ? { label: pin.label.trim() } : {}),
    });
  }

  return {
    exists: true,
    unionDir: loc.unionDir,
    viewPath: loc.viewPath,
    plugin: effectivePlugin,
    view,
    writableFiles,
    readonlyRefs,
  };
}

/**
 * Inspect `<projectDir>/.union/` for all `.usv` closures and optional `project.umpp`.
 */
export function inspectProjectClosures(
  input: InspectProjectClosuresInput
): InspectProjectClosuresResult {
  const absProjectDir = requireProjectDir(input.projectDir);
  const unionDir = path.join(absProjectDir, UNION_PROJECT_DIR);

  let unionExists = false;
  try {
    unionExists = fs.statSync(unionDir).isDirectory();
  } catch {
    unionExists = false;
  }

  if (!unionExists) {
    return {
      projectDir: absProjectDir,
      unionDir,
      hasClosure: false,
      projectProfilePath: null,
      closures: [],
    };
  }

  const profileCandidate = path.join(unionDir, PROJECT_PROFILE_FILENAME);
  const projectProfilePath = fs.existsSync(profileCandidate) ? profileCandidate : null;

  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(unionDir, { withFileTypes: true });
  } catch {
    entries = [];
  }

  const usvFiles = entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(CLOSURE_EXT))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));

  const closures: ProjectClosureSummary[] = [];
  for (const fileName of usvFiles) {
    const viewPath = path.join(unionDir, fileName);
    const resolved = resolveProjectClosure({
      viewPath,
      projectDir: absProjectDir,
      storageRoots: input.storageRoots,
    });
    if (!resolved.exists) continue;
    closures.push({
      plugin: resolved.plugin,
      viewPath: resolved.viewPath,
      name: resolved.view?.name ?? resolved.plugin,
      writableCount: resolved.writableFiles.length,
      readonlyCount: resolved.readonlyRefs.length,
      writableFiles: resolved.writableFiles,
      readonlyRefs: resolved.readonlyRefs,
    });
  }

  return {
    projectDir: absProjectDir,
    unionDir,
    hasClosure: closures.length > 0 || projectProfilePath !== null,
    projectProfilePath,
    closures,
  };
}

/**
 * Upsert a pin reference (deduplicated by `physicalId`) into a project closure `.usv`.
 * Auto-initializes `<projectDir>/.union/<plugin>.usv` if missing.
 */
export function pinClosureRef(input: PinClosureRefInput): ResolveProjectClosureResult {
  if (typeof input.physicalId !== 'string' || !input.physicalId.trim()) {
    throw new Error('physicalId must be a non-empty string');
  }
  if (input.access !== undefined && input.access !== 'ro' && input.access !== 'rw') {
    throw new Error(`Invalid pin access "${String(input.access)}" (expected "ro" or "rw")`);
  }

  const loc = resolveClosureLocations(input);
  if (!fs.existsSync(loc.viewPath)) {
    initProjectClosure({
      projectDir: loc.projectDir,
      plugin: loc.plugin,
      workspaceRoot: input.storageRoots?.workspaceRoot,
    });
  }

  const view = readClosureViewFile(loc.viewPath);
  const physicalId = input.physicalId.trim();
  const access: 'ro' | 'rw' = input.access === 'rw' ? 'rw' : 'ro';
  const now = Date.now();

  const existingPins = Array.isArray(view.pins) ? [...view.pins] : [];
  const nextPin: StorageViewPinRef = {
    physicalId,
    access,
    ...(typeof input.label === 'string' && input.label.trim() ? { label: input.label.trim() } : {}),
    ...(typeof input.absPath === 'string' && input.absPath.trim()
      ? { absPath: path.resolve(input.absPath.trim()) }
      : {}),
    ...(typeof input.relPath === 'string' && input.relPath.trim()
      ? { relPath: normalizePhysicalRelPath(input.relPath) }
      : {}),
    addedAt: now,
  };

  const idx = existingPins.findIndex((p) => p && p.physicalId === physicalId);
  if (idx >= 0) {
    existingPins[idx] = {
      ...existingPins[idx],
      ...nextPin,
      addedAt: existingPins[idx].addedAt ?? now,
    };
  } else {
    existingPins.push(nextPin);
  }

  const updatedView: UniStorageViewFileV1 = {
    ...view,
    pins: existingPins,
    updatedAt: now,
  };
  writeJsonAtomic(loc.viewPath, updatedView);

  return resolveProjectClosure({
    viewPath: loc.viewPath,
    projectDir: loc.projectDir,
    plugin: loc.plugin,
    storageRoots: input.storageRoots,
  });
}

/**
 * Remove a pinned reference by `physicalId` from a project closure `.usv`.
 */
export function unpinClosureRef(input: UnpinClosureRefInput): ResolveProjectClosureResult {
  if (typeof input.physicalId !== 'string' || !input.physicalId.trim()) {
    throw new Error('physicalId must be a non-empty string');
  }

  const loc = resolveClosureLocations(input);
  if (fs.existsSync(loc.viewPath)) {
    const view = readClosureViewFile(loc.viewPath);
    const targetId = input.physicalId.trim();
    const existingPins = Array.isArray(view.pins) ? view.pins : [];
    const filtered = existingPins.filter((p) => p && p.physicalId !== targetId);
    if (filtered.length !== existingPins.length) {
      const updatedView: UniStorageViewFileV1 = {
        ...view,
        pins: filtered,
        updatedAt: Date.now(),
      };
      writeJsonAtomic(loc.viewPath, updatedView);
    }
  }

  return resolveProjectClosure({
    viewPath: loc.viewPath,
    projectDir: loc.projectDir,
    plugin: loc.plugin,
    storageRoots: input.storageRoots,
  });
}
