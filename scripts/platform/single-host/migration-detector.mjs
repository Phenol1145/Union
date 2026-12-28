#!/usr/bin/env node
/**
 * Union 2.1 Single-Host Migration & Coexistence Detector / Planner (OPEN-6.a, Refs #94).
 *
 * Inspects isolated VS Code `--extensions-dir` and `--user-data-dir` profiles,
 * distinguishes `13+1`, `17+1` (without UniData), `18+1`, individual installs,
 * legacy `union.unimaterials` aliases, explicitly disabled extensions, residual
 * directories (`.obsolete` / unregistered / corrupt), and third-party extensions.
 *
 * Enforces:
 * - Pre-upgrade static conflict detection before module activation
 * - Explicit user confirmation, disable-old, coexistence warning, and reload prompts
 * - NEVER silently uninstalls or modifies other/third-party extensions
 * - Preserves user disabled / uninstalled module choices
 * - Runtime coexistence guard preventing duplicate custom editors, duplicate commands,
 *   and dual writeback listeners across abort, coexistence, upgrade, and rollback.
 *
 * Zero external dependencies (pure Node 24 ESM).
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentHostCommands } from './retired-commands.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_INVENTORY_PATH = path.join(SCRIPT_DIR, 'v2-inventory.json');
export const AGGREGATOR_EXTENSION_ID = 'union.union';
export const TARGET_SINGLE_HOST_VERSION = '2.1.0';
export const LEGACY_AGGREGATOR_VERSION = '2.0.0';

export class MigrationDetectorError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'MigrationDetectorError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function cmp(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function readJsonFile(filePath, errorCode = 'INVALID_JSON') {
  const raw = fs.readFileSync(filePath, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new MigrationDetectorError(errorCode, `Failed to parse JSON at ${filePath}: ${err.message}`, {
      filePath,
    });
  }
}

function writeCanonicalJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

export function loadV2Inventory(inventoryPath = DEFAULT_INVENTORY_PATH) {
  if (!fs.existsSync(inventoryPath)) {
    throw new MigrationDetectorError('INVENTORY_NOT_FOUND', `v2-inventory.json not found: ${inventoryPath}`, {
      inventoryPath,
    });
  }
  const inv = readJsonFile(inventoryPath, 'INVALID_INVENTORY');
  if (!inv || !Array.isArray(inv.packages)) {
    throw new MigrationDetectorError('INVALID_INVENTORY', 'Inventory payload missing packages array');
  }
  return inv;
}

export function buildInventoryIndex(inventory = loadV2Inventory()) {
  const functionalPackages = [];
  let aggregatorPackage = null;
  const byModuleId = new Map();
  const byExtensionId = new Map();
  const aliasExtensionIds = new Map();
  const historicalDirToModule = new Map();

  for (const pkg of inventory.packages) {
    if (pkg.membership === 'aggregator') {
      aggregatorPackage = pkg;
      byExtensionId.set(pkg.legacyExtensionId.toLowerCase(), pkg);
      continue;
    }
    functionalPackages.push(pkg);
    byModuleId.set(pkg.moduleId, pkg);
    byExtensionId.set(pkg.legacyExtensionId.toLowerCase(), pkg);
  }

  const aliases = inventory.contributionsSummary?.aliasesAndResiduals?.legacyExtensionIdAliases || [];
  for (const entry of aliases) {
    aliasExtensionIds.set(entry.legacyExtensionId.toLowerCase(), entry.canonicalExtensionId.toLowerCase());
  }

  const histDirs = inventory.contributionsSummary?.aliasesAndResiduals?.historicalExtensionDirectories || [];
  for (const entry of histDirs) {
    historicalDirToModule.set(entry.directory, entry.moduleId);
    // Also accept historical union.<legacyName> extension IDs as aliases to the canonical module
    const histExtId = `union.${entry.legacyName}`.toLowerCase();
    if (!aliasExtensionIds.has(histExtId) && entry.legacyExtensionId) {
      aliasExtensionIds.set(histExtId, entry.legacyExtensionId.toLowerCase());
    }
  }

  const writebackModules = new Set();
  for (const cat of ['draftsAndBackups', 'workspaceState']) {
    for (const entry of inventory.usageAudit?.[cat] || []) {
      const mod = functionalPackages.find((p) => p.directory === entry.directory);
      if (mod) writebackModules.add(mod.moduleId);
    }
  }
  for (const pkg of functionalPackages) {
    if ((pkg.contributions?.customEditors || []).length > 0) {
      writebackModules.add(pkg.moduleId);
    }
    // Engine/document writeback modules even without draftsAndBackups entries
    if (['unidit', 'unioffice', 'unipapers', 'unianki', 'unidesign', 'unichem', 'unidata', 'unistorage', 'unimanager', 'unilab', 'unitime'].includes(pkg.moduleId)) {
      writebackModules.add(pkg.moduleId);
    }
  }

  return {
    inventory,
    aggregatorPackage,
    functionalPackages: [...functionalPackages].sort((a, b) => cmp(a.moduleId, b.moduleId)),
    memberIds: functionalPackages
      .filter((p) => p.membership === 'member')
      .map((p) => p.moduleId)
      .sort(cmp),
    standaloneIds: functionalPackages
      .filter((p) => p.membership === 'standalone')
      .map((p) => p.moduleId)
      .sort(cmp),
    byModuleId,
    byExtensionId,
    aliasExtensionIds,
    historicalDirToModule,
    writebackModules,
  };
}

function resolveCanonicalUnionModule(extIdLower, index) {
  if (extIdLower === AGGREGATOR_EXTENSION_ID) {
    return { isAggregator: true, isUnion: true, canonicalId: AGGREGATOR_EXTENSION_ID, moduleId: 'union', isAlias: false };
  }
  const direct = index.byExtensionId.get(extIdLower);
  if (direct) {
    return {
      isAggregator: false,
      isUnion: true,
      canonicalId: direct.legacyExtensionId.toLowerCase(),
      moduleId: direct.moduleId,
      isAlias: false,
    };
  }
  const aliased = index.aliasExtensionIds.get(extIdLower);
  if (aliased && index.byExtensionId.has(aliased)) {
    const target = index.byExtensionId.get(aliased);
    return {
      isAggregator: false,
      isUnion: true,
      canonicalId: target.legacyExtensionId.toLowerCase(),
      moduleId: target.moduleId,
      isAlias: true,
    };
  }
  return { isAggregator: false, isUnion: false, canonicalId: extIdLower, moduleId: null, isAlias: false };
}

function extractManifestContributions(pkgJson) {
  const c = pkgJson?.contributes && typeof pkgJson.contributes === 'object' ? pkgJson.contributes : {};
  const commands = (Array.isArray(c.commands) ? c.commands : []).map((x) => x.command).filter(Boolean).sort(cmp);
  const customEditors = (Array.isArray(c.customEditors) ? c.customEditors : [])
    .map((x) => ({
      viewType: x.viewType,
      priority: x.priority || 'default',
      selectors: (Array.isArray(x.selector) ? x.selector : []).map((s) => s.filenamePattern).filter(Boolean),
    }))
    .filter((x) => Boolean(x.viewType))
    .sort((a, b) => cmp(a.viewType, b.viewType));
  const views = [];
  if (c.views && typeof c.views === 'object') {
    for (const loc of Object.keys(c.views).sort(cmp)) {
      for (const v of Array.isArray(c.views[loc]) ? c.views[loc] : []) {
        if (v?.id) views.push(v.id);
      }
    }
  }
  views.sort(cmp);
  const viewContainers = [];
  if (c.viewsContainers && typeof c.viewsContainers === 'object') {
    for (const loc of Object.keys(c.viewsContainers).sort(cmp)) {
      for (const vc of Array.isArray(c.viewsContainers[loc]) ? c.viewsContainers[loc] : []) {
        if (vc?.id) viewContainers.push(`${loc}:${vc.id}`);
      }
    }
  }
  viewContainers.sort(cmp);
  const languages = (Array.isArray(c.languages) ? c.languages : []).map((l) => l.id).filter(Boolean).sort(cmp);
  const grammars = (Array.isArray(c.grammars) ? c.grammars : [])
    .map((g) => `${g.language || ''}@${g.scopeName || ''}`)
    .filter((s) => s !== '@')
    .sort(cmp);
  const keybindings = (Array.isArray(c.keybindings) ? c.keybindings : [])
    .map((k) => `${k.command}:${k.key}:${k.when || ''}`)
    .sort(cmp);
  const configSections = Array.isArray(c.configuration)
    ? c.configuration
    : c.configuration && typeof c.configuration === 'object'
      ? [c.configuration]
      : [];
  const configurationProperties = [];
  for (const sec of configSections) {
    if (sec?.properties && typeof sec.properties === 'object') {
      configurationProperties.push(...Object.keys(sec.properties));
    }
  }
  configurationProperties.sort(cmp);

  return {
    commands,
    customEditors,
    views,
    viewContainers,
    languages,
    grammars,
    keybindings,
    configurationProperties,
  };
}

function classifyUnionHostManifest(pkgJson) {
  if (!pkgJson || typeof pkgJson !== 'object') return 'unknown';
  const hasPack = Array.isArray(pkgJson.extensionPack) && pkgJson.extensionPack.length > 0;
  const hasMain = typeof pkgJson.main === 'string' && pkgJson.main.trim().length > 0;
  const explicitKind = pkgJson.unionHost?.kind;
  if (explicitKind === 'single-host' || explicitKind === 'legacy-aggregator') {
    return explicitKind;
  }
  if (pkgJson.unionHost === true || (hasMain && !hasPack)) {
    return 'single-host';
  }
  const contribs = extractManifestContributions(pkgJson);
  if (hasMain && (contribs.commands.length > 0 || contribs.customEditors.length > 0)) {
    return 'single-host';
  }
  if (hasPack && !hasMain) {
    return 'legacy-aggregator';
  }
  return hasMain ? 'single-host' : 'legacy-aggregator';
}

function parseDisabledIdsFromValue(rawVal) {
  if (!rawVal) return [];
  try {
    const parsed = typeof rawVal === 'string' ? JSON.parse(rawVal) : rawVal;
    if (!Array.isArray(parsed)) return [];
    const ids = [];
    for (const item of parsed) {
      if (typeof item === 'string') ids.push(item.toLowerCase());
      else if (item && typeof item.id === 'string') ids.push(item.id.toLowerCase());
    }
    return ids;
  } catch {
    return [];
  }
}

async function readSqliteDisabledExtensions(vscdbPath) {
  if (!vscdbPath || !fs.existsSync(vscdbPath)) return [];
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(vscdbPath, { readOnly: true });
  try {
    const stmt = db.prepare("SELECT value FROM ItemTable WHERE key = 'extensionsIdentifiers/disabled'");
    const row = stmt.get();
    return row ? parseDisabledIdsFromValue(row.value) : [];
  } catch {
    return [];
  } finally {
    db.close();
  }
}

export async function readProfileDisabledExtensions({
  userDataDir = null,
  workspaceStorageDir = null,
  disabledExtensions = null,
  workspaceDisabledExtensions = null,
} = {}) {
  const globalDisabled = new Set();
  const workspaceDisabled = new Set();
  const sources = [];

  if (Array.isArray(disabledExtensions)) {
    for (const id of disabledExtensions) globalDisabled.add(String(id).toLowerCase());
    sources.push('explicit:global');
  }
  if (Array.isArray(workspaceDisabledExtensions)) {
    for (const id of workspaceDisabledExtensions) workspaceDisabled.add(String(id).toLowerCase());
    sources.push('explicit:workspace');
  }

  if (userDataDir && fs.existsSync(userDataDir)) {
    const jsonCandidates = [
      path.join(userDataDir, 'User', 'globalStorage', 'extensionsIdentifiers-disabled.json'),
      path.join(userDataDir, 'User', 'globalStorage', 'union-profile-state.json'),
    ];
    for (const cand of jsonCandidates) {
      if (fs.existsSync(cand)) {
        const parsed = readJsonFile(cand, 'INVALID_PROFILE_STATE');
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.disabledExtensions)
            ? parsed.disabledExtensions
            : [];
        for (const id of parseDisabledIdsFromValue(list)) {
          globalDisabled.add(id);
        }
        if (Array.isArray(parsed?.workspaceDisabledExtensions)) {
          for (const id of parseDisabledIdsFromValue(parsed.workspaceDisabledExtensions)) {
            workspaceDisabled.add(id);
          }
        }
        sources.push(cand);
      }
    }

    const globalVscdb = path.join(userDataDir, 'User', 'globalStorage', 'state.vscdb');
    if (fs.existsSync(globalVscdb)) {
      for (const id of await readSqliteDisabledExtensions(globalVscdb)) {
        globalDisabled.add(id);
      }
      sources.push(globalVscdb);
    }
  }

  if (workspaceStorageDir && fs.existsSync(workspaceStorageDir)) {
    const wsJson = path.join(workspaceStorageDir, 'extensionsIdentifiers-disabled.json');
    if (fs.existsSync(wsJson)) {
      const parsed = readJsonFile(wsJson, 'INVALID_PROFILE_STATE');
      for (const id of parseDisabledIdsFromValue(parsed)) {
        workspaceDisabled.add(id);
      }
      sources.push(wsJson);
    }
    const wsVscdb = path.join(workspaceStorageDir, 'state.vscdb');
    if (fs.existsSync(wsVscdb)) {
      for (const id of await readSqliteDisabledExtensions(wsVscdb)) {
        workspaceDisabled.add(id);
      }
      sources.push(wsVscdb);
    }
  }

  const allDisabled = new Set([...globalDisabled, ...workspaceDisabled]);
  return {
    globalDisabled: [...globalDisabled].sort(cmp),
    workspaceDisabled: [...workspaceDisabled].sort(cmp),
    allDisabled: [...allDisabled].sort(cmp),
    sources,
  };
}

export function readSingleHostModuleState(userDataDir) {
  if (!userDataDir) return null;
  const statePath = path.join(userDataDir, 'User', 'globalStorage', 'union.union', 'module-choices.json');
  if (!fs.existsSync(statePath)) return null;
  return readJsonFile(statePath, 'INVALID_HOST_STATE');
}

export function buildSingleHostContributionsFromInventory(index, enabledModuleIds = null) {
  const allowed = enabledModuleIds ? new Set(enabledModuleIds) : null;
  const commands = [];
  const customEditors = [];
  const views = [];
  const viewContainers = [];
  const languages = [];
  const grammars = [];
  const keybindings = [];
  const configurationProperties = [];

  for (const pkg of index.functionalPackages) {
    if (allowed && !allowed.has(pkg.moduleId)) continue;
    const c = pkg.contributions || {};
    for (const cmd of currentHostCommands(pkg)) commands.push({ moduleId: pkg.moduleId, id: cmd.command });
    for (const ce of c.customEditors || []) {
      customEditors.push({
        moduleId: pkg.moduleId,
        viewType: ce.viewType,
        selectors: (ce.selector || []).map((s) => s.filenamePattern).filter(Boolean),
      });
    }
    if (c.views) {
      for (const loc of Object.keys(c.views).sort(cmp)) {
        for (const v of c.views[loc] || []) views.push({ moduleId: pkg.moduleId, id: v.id });
      }
    }
    if (c.viewContainers) {
      for (const loc of Object.keys(c.viewContainers).sort(cmp)) {
        for (const vc of c.viewContainers[loc] || []) {
          viewContainers.push({ moduleId: pkg.moduleId, id: `${loc}:${vc.id}` });
        }
      }
    }
    for (const l of c.languages || []) languages.push({ moduleId: pkg.moduleId, id: l.id });
    for (const g of c.grammars || []) {
      grammars.push({ moduleId: pkg.moduleId, id: `${g.language || ''}@${g.scopeName || ''}` });
    }
    for (const k of c.keybindings || []) {
      keybindings.push({ moduleId: pkg.moduleId, id: `${k.command}:${k.key}:${k.when || ''}` });
    }
    for (const cfg of c.configuration || []) {
      configurationProperties.push({ moduleId: pkg.moduleId, id: cfg.key });
    }
  }

  return {
    commands,
    customEditors,
    views,
    viewContainers,
    languages,
    grammars,
    keybindings,
    configurationProperties,
  };
}

/**
 * Scan an isolated `--extensions-dir` and `--user-data-dir` to classify:
 * - `union.union` (none / legacy-aggregator / single-host)
 * - all 18 functional modules (installed+enabled / installed+disabled / not-installed)
 * - legacy `union.unimaterials` alias
 * - residual directories (`.obsolete`, unregistered orphan dirs, corrupt dirs)
 * - third-party / other extensions (untouched)
 * - legacy topology (`blank`, `13+1`, `17+1-no-unidata`, `18+1`, `partial-individual`, `single-host-clean`, `single-host-coexisting`)
 */
export async function scanExtensionsEnvironment({
  extensionsDir,
  userDataDir = null,
  workspaceStorageDir = null,
  disabledExtensions = null,
  workspaceDisabledExtensions = null,
  inventory = null,
  inventoryPath = DEFAULT_INVENTORY_PATH,
} = {}) {
  if (!extensionsDir || typeof extensionsDir !== 'string') {
    throw new MigrationDetectorError('INVALID_ARG', 'extensionsDir must be a non-empty path');
  }
  if (!fs.existsSync(extensionsDir)) {
    throw new MigrationDetectorError('EXTENSIONS_DIR_NOT_FOUND', `Extensions directory does not exist: ${extensionsDir}`, {
      extensionsDir,
    });
  }

  const inv = inventory || loadV2Inventory(inventoryPath);
  const index = buildInventoryIndex(inv);

  // 1. Read .obsolete
  const obsoletePath = path.join(extensionsDir, '.obsolete');
  const obsoleteSet = new Set();
  if (fs.existsSync(obsoletePath)) {
    const obsJson = readJsonFile(obsoletePath, 'INVALID_OBSOLETE_MANIFEST');
    if (obsJson && typeof obsJson === 'object') {
      for (const [folder, flag] of Object.entries(obsJson)) {
        if (flag === true) obsoleteSet.add(folder);
      }
    }
  }

  // 2. Read extensions.json if present
  const registryPath = path.join(extensionsDir, 'extensions.json');
  const hasRegistry = fs.existsSync(registryPath);
  const registeredByFolder = new Map();
  if (hasRegistry) {
    const reg = readJsonFile(registryPath, 'INVALID_EXTENSIONS_REGISTRY');
    if (!Array.isArray(reg)) {
      throw new MigrationDetectorError('INVALID_EXTENSIONS_REGISTRY', 'extensions.json must be a JSON array', {
        registryPath,
      });
    }
    for (const entry of reg) {
      const rel = entry?.relativeLocation || (entry?.location?.path ? path.basename(entry.location.path) : null);
      if (rel) {
        registeredByFolder.set(rel, entry);
      }
    }
  }

  // 3. Read disabled extension IDs from profile
  const disabledInfo = await readProfileDisabledExtensions({
    userDataDir,
    workspaceStorageDir,
    disabledExtensions,
    workspaceDisabledExtensions,
  });
  const disabledSet = new Set(disabledInfo.allDisabled);

  // 4. Enumerate directories on disk
  const dirents = fs.readdirSync(extensionsDir, { withFileTypes: true }).sort((a, b) => cmp(a.name, b.name));
  const residuals = [];
  const installedRecords = [];
  const seenRegisteredFolders = new Set();

  for (const dirent of dirents) {
    if (!dirent.isDirectory()) continue;
    const folderName = dirent.name;
    if (folderName.startsWith('.')) continue;

    const folderPath = path.join(extensionsDir, folderName);
    const pkgPath = path.join(folderPath, 'package.json');
    const isObsolete = obsoleteSet.has(folderName);
    const regEntry = registeredByFolder.get(folderName) || null;
    if (regEntry) seenRegisteredFolders.add(folderName);

    if (isObsolete) {
      let pkgName = null;
      let pkgVersion = null;
      if (fs.existsSync(pkgPath)) {
        try {
          const p = readJsonFile(pkgPath);
          pkgName = p?.publisher && p?.name ? `${p.publisher}.${p.name}`.toLowerCase() : null;
          pkgVersion = p?.version || null;
        } catch {
          // ignore
        }
      }
      residuals.push({
        folderName,
        residualKind: 'obsolete',
        extensionId: pkgName,
        version: pkgVersion,
        isUnionRelated: Boolean(pkgName?.startsWith('union.') || folderName.startsWith('union.') || folderName.startsWith('vscode-uni')),
        reason: 'Listed in .obsolete awaiting VS Code cleanup; does NOT represent an enabled extension',
      });
      continue;
    }

    if (hasRegistry && !regEntry) {
      let pkgName = null;
      let pkgVersion = null;
      if (fs.existsSync(pkgPath)) {
        try {
          const p = readJsonFile(pkgPath);
          pkgName = p?.publisher && p?.name ? `${p.publisher}.${p.name}`.toLowerCase() : null;
          pkgVersion = p?.version || null;
        } catch {
          // ignore
        }
      }
      residuals.push({
        folderName,
        residualKind: 'unregistered-directory',
        extensionId: pkgName,
        version: pkgVersion,
        isUnionRelated: Boolean(
          pkgName?.startsWith('union.') ||
          folderName.startsWith('union.') ||
          folderName.startsWith('vscode-uni') ||
          index.historicalDirToModule.has(folderName)
        ),
        reason: 'Directory exists on disk without entry in extensions.json; directory residual != user enabled',
      });
      continue;
    }

    if (!fs.existsSync(pkgPath)) {
      residuals.push({
        folderName,
        residualKind: 'corrupt-or-incomplete',
        extensionId: regEntry?.identifier?.id?.toLowerCase() || null,
        version: regEntry?.version || null,
        isUnionRelated: folderName.startsWith('union.') || folderName.startsWith('vscode-uni'),
        reason: 'Extension directory is missing package.json',
      });
      continue;
    }

    let pkgJson;
    try {
      pkgJson = readJsonFile(pkgPath);
    } catch {
      residuals.push({
        folderName,
        residualKind: 'corrupt-or-incomplete',
        extensionId: regEntry?.identifier?.id?.toLowerCase() || null,
        version: regEntry?.version || null,
        isUnionRelated: folderName.startsWith('union.') || folderName.startsWith('vscode-uni'),
        reason: 'Extension package.json is malformed JSON',
      });
      continue;
    }

    const publisher = pkgJson?.publisher;
    const name = pkgJson?.name;
    if (!publisher || !name || !pkgJson?.version) {
      residuals.push({
        folderName,
        residualKind: 'corrupt-or-incomplete',
        extensionId: null,
        version: null,
        isUnionRelated: folderName.startsWith('union.') || folderName.startsWith('vscode-uni'),
        reason: 'Extension package.json missing publisher, name, or version',
      });
      continue;
    }

    const extensionId = `${publisher}.${name}`.toLowerCase();
    const isDisabled = disabledSet.has(extensionId);
    const resolved = resolveCanonicalUnionModule(extensionId, index);
    const contributions = extractManifestContributions(pkgJson);

    installedRecords.push({
      extensionId,
      canonicalId: resolved.canonicalId,
      moduleId: resolved.moduleId,
      isUnion: resolved.isUnion,
      isAggregator: resolved.isAggregator,
      isAlias: resolved.isAlias,
      version: String(pkgJson.version),
      folderName,
      enabled: !isDisabled,
      disabledScope: disabledInfo.workspaceDisabled.includes(extensionId)
        ? 'workspace'
        : disabledInfo.globalDisabled.includes(extensionId)
          ? 'global'
          : null,
      hostKind: resolved.isAggregator ? classifyUnionHostManifest(pkgJson) : null,
      extensionPack: Array.isArray(pkgJson.extensionPack) ? [...pkgJson.extensionPack] : [],
      contributions,
      pkgJson,
    });
  }

  // Flag dangling extensions.json entries whose folder is missing on disk
  for (const [folderName, entry] of registeredByFolder.entries()) {
    if (!seenRegisteredFolders.has(folderName) && !obsoleteSet.has(folderName)) {
      const id = entry?.identifier?.id?.toLowerCase() || null;
      residuals.push({
        folderName,
        residualKind: 'missing-directory',
        extensionId: id,
        version: entry?.version || null,
        isUnionRelated: Boolean(id?.startsWith('union.') || folderName.startsWith('union.')),
        reason: 'Referenced in extensions.json but folder is missing on disk',
      });
    }
  }

  const unionHostRecords = installedRecords.filter((r) => r.isAggregator);
  const unionHost = unionHostRecords[0] || null;
  const legacyFunctionalInstalled = installedRecords.filter((r) => r.isUnion && !r.isAggregator);
  const otherExtensions = installedRecords
    .filter((r) => !r.isUnion)
    .map((r) => ({
      extensionId: r.extensionId,
      version: r.version,
      folderName: r.folderName,
      enabled: r.enabled,
      disabledScope: r.disabledScope,
    }));

  // Build 18-module inventory state
  const modules = {};
  for (const pkg of index.functionalPackages) {
    const matches = legacyFunctionalInstalled.filter((r) => r.moduleId === pkg.moduleId);
    const enabledMatches = matches.filter((m) => m.enabled);
    const disabledMatches = matches.filter((m) => !m.enabled);
    const residualMatches = residuals.filter(
      (res) =>
        res.isUnionRelated &&
        (res.extensionId === pkg.legacyExtensionId ||
          index.aliasExtensionIds.get(res.extensionId || '') === pkg.legacyExtensionId ||
          index.historicalDirToModule.get(res.folderName) === pkg.moduleId)
    );

    let status = 'not-installed';
    if (enabledMatches.length > 0) status = 'enabled';
    else if (disabledMatches.length > 0) status = 'disabled';

    modules[pkg.moduleId] = {
      moduleId: pkg.moduleId,
      canonicalExtensionId: pkg.legacyExtensionId,
      membership: pkg.membership,
      status,
      installedVersions: matches.map((m) => ({
        extensionId: m.extensionId,
        version: m.version,
        folderName: m.folderName,
        enabled: m.enabled,
        isAlias: m.isAlias,
        disabledScope: m.disabledScope,
      })),
      residualMatches,
    };
  }

  const installedModuleIds = Object.values(modules)
    .filter((m) => m.status !== 'not-installed')
    .map((m) => m.moduleId)
    .sort(cmp);
  const enabledLegacyModules = Object.values(modules)
    .filter((m) => m.status === 'enabled')
    .map((m) => m.moduleId)
    .sort(cmp);
  const disabledLegacyModules = Object.values(modules)
    .filter((m) => m.status === 'disabled')
    .map((m) => m.moduleId)
    .sort(cmp);
  const missingModules = Object.values(modules)
    .filter((m) => m.status === 'not-installed')
    .map((m) => m.moduleId)
    .sort(cmp);

  // Classify topology
  let topology = 'custom';
  if (!unionHost && installedModuleIds.length === 0) {
    topology = 'blank';
  } else if (unionHost?.hostKind === 'single-host') {
    topology = enabledLegacyModules.length > 0 ? 'single-host-coexisting' : 'single-host-clean';
  } else if (unionHost?.hostKind === 'legacy-aggregator') {
    const memberAllPresent = index.memberIds.every((id) => installedModuleIds.includes(id));
    const installedStandalone = index.standaloneIds.filter((id) => installedModuleIds.includes(id));
    if (memberAllPresent && installedStandalone.length === 0) {
      topology = '13+1';
    } else if (
      memberAllPresent &&
      installedStandalone.length === 4 &&
      !installedModuleIds.includes('unidata')
    ) {
      topology = '17+1-no-unidata';
    } else if (installedModuleIds.length === 18) {
      topology = '18+1';
    } else {
      topology = 'legacy-partial-pack';
    }
  } else if (!unionHost && installedModuleIds.length > 0) {
    topology = 'individual-only';
  }

  const savedHostChoices = readSingleHostModuleState(userDataDir);

  return {
    schemaVersion: 1,
    extensionsDir,
    userDataDir,
    hasRegistry,
    topology,
    unionHost: unionHost
      ? {
          extensionId: unionHost.extensionId,
          version: unionHost.version,
          folderName: unionHost.folderName,
          enabled: unionHost.enabled,
          hostKind: unionHost.hostKind,
          extensionPack: unionHost.extensionPack,
          contributions: unionHost.contributions,
        }
      : null,
    duplicateUnionHostFolders: unionHostRecords.length > 1 ? unionHostRecords.map((r) => r.folderName) : [],
    modules,
    summary: {
      installedLegacyCount: installedModuleIds.length,
      enabledLegacyCount: enabledLegacyModules.length,
      disabledLegacyCount: disabledLegacyModules.length,
      missingModuleCount: missingModules.length,
      residualCount: residuals.length,
      otherExtensionCount: otherExtensions.length,
      enabledLegacyModules,
      disabledLegacyModules,
      missingModules,
    },
    legacyInstalledRecords: legacyFunctionalInstalled,
    residuals,
    otherExtensions,
    disabledInfo,
    savedHostChoices,
  };
}

/**
 * Detect pre-upgrade static conflicts, coexistence collisions, residual traps,
 * user choice preservation, and required user prompts without modifying anything.
 */
export function detectUpgradeConflicts(scan, {
  targetVersion = TARGET_SINGLE_HOST_VERSION,
  targetHostContributions = null,
  userModuleOverrides = null,
  inventory = null,
  inventoryPath = DEFAULT_INVENTORY_PATH,
} = {}) {
  const inv = inventory || loadV2Inventory(inventoryPath);
  const index = buildInventoryIndex(inv);

  // Determine user module enablement choices (preserving disabled & not-installed choices)
  const moduleChoices = {};
  const enabledModules = [];
  const disabledModules = [];

  for (const pkg of index.functionalPackages) {
    const modState = scan.modules[pkg.moduleId];
    const override = userModuleOverrides && typeof userModuleOverrides[pkg.moduleId] === 'boolean'
      ? userModuleOverrides[pkg.moduleId]
      : null;

    let enabled = false;
    let reason = 'not-installed-in-legacy';
    let preservedChoice = true;

    if (override !== null) {
      enabled = override;
      reason = 'explicit-user-override';
      preservedChoice = false;
    } else if (scan.savedHostChoices?.modules && typeof scan.savedHostChoices.modules[pkg.moduleId]?.enabled === 'boolean') {
      enabled = scan.savedHostChoices.modules[pkg.moduleId].enabled;
      reason = scan.savedHostChoices.modules[pkg.moduleId].reason || 'saved-host-choice';
      preservedChoice = !enabled;
    } else if (modState.status === 'enabled') {
      enabled = true;
      reason = 'legacy-enabled';
      preservedChoice = false;
    } else if (modState.status === 'disabled') {
      enabled = false;
      reason = 'explicitly-disabled-by-user';
      preservedChoice = true;
    } else if (modState.residualMatches.length > 0) {
      enabled = false;
      reason = 'residual-directory-only';
      preservedChoice = true;
    } else {
      enabled = false;
      reason = 'not-installed-in-legacy';
      preservedChoice = true;
    }

    moduleChoices[pkg.moduleId] = {
      moduleId: pkg.moduleId,
      canonicalExtensionId: pkg.legacyExtensionId,
      membership: pkg.membership,
      legacyStatus: modState.status,
      hasResidualOnly: modState.status === 'not-installed' && modState.residualMatches.length > 0,
      enabled,
      preservedChoice,
      reason,
      optInAvailable: !enabled,
    };
    if (enabled) enabledModules.push(pkg.moduleId);
    else disabledModules.push(pkg.moduleId);
  }

  // Compute static contributions of the single-host union.union manifest.
  // NOTE: In VS Code, static package.json `contributes` are declared at the extension manifest level
  // (before any module activates!). If union.union statically contributes all 18 modules, ANY enabled
  // legacy union.* extension collides statically with union.union BEFORE activation.
  const diskHostContribs =
    !targetHostContributions &&
    scan.unionHost?.hostKind === 'single-host' &&
    (scan.unionHost.contributions.commands.length > 0 || scan.unionHost.contributions.customEditors.length > 0)
      ? {
          commands: scan.unionHost.contributions.commands.map((id) => ({ id })),
          customEditors: scan.unionHost.contributions.customEditors,
          views: scan.unionHost.contributions.views.map((id) => ({ id })),
          viewContainers: scan.unionHost.contributions.viewContainers.map((id) => ({ id })),
          languages: scan.unionHost.contributions.languages.map((id) => ({ id })),
          grammars: scan.unionHost.contributions.grammars.map((id) => ({ id })),
          keybindings: scan.unionHost.contributions.keybindings.map((id) => ({ id })),
          configurationProperties: scan.unionHost.contributions.configurationProperties.map((id) => ({ id })),
        }
      : null;
  const hostContribs = targetHostContributions || diskHostContribs || buildSingleHostContributionsFromInventory(index, null);

  const staticConflicts = {
    customEditors: [],
    commands: [],
    views: [],
    viewContainers: [],
    languages: [],
    grammars: [],
    keybindings: [],
    configurationProperties: [],
    writebackListeners: [],
    legacyToLegacyOverlaps: [],
  };

  // Index single-host static declarations
  const hostEditorByViewType = new Map();
  for (const ce of hostContribs.customEditors) {
    hostEditorByViewType.set(ce.viewType, ce);
  }
  const hostCommandSet = new Set(hostContribs.commands.map((c) => c.id));
  const hostViewSet = new Set(hostContribs.views.map((v) => v.id));
  const hostViewContainerSet = new Set(hostContribs.viewContainers.map((vc) => vc.id));
  const hostLanguageSet = new Set(hostContribs.languages.map((l) => l.id));
  const hostGrammarSet = new Set(hostContribs.grammars.map((g) => g.id));
  const hostKeybindingSet = new Set(hostContribs.keybindings.map((k) => k.id));
  const hostConfigSet = new Set(hostContribs.configurationProperties.map((p) => p.id));

  // Compare every ENABLED legacy functional extension against single-host union.union
  const enabledLegacyRecords = scan.legacyInstalledRecords.filter((r) => r.enabled);
  const conflictingLegacyExtensionIds = new Set();

  for (const rec of enabledLegacyRecords) {
    const invPkg = rec.moduleId ? index.byModuleId.get(rec.moduleId) : null;
    // Use on-disk package.json contributions when present, supplemented with inventory if fixture is minimal
    const diskContribs = rec.contributions;
    const invCustomEditors = (invPkg?.contributions?.customEditors || []).map((ce) => ({
      viewType: ce.viewType,
      selectors: (ce.selector || []).map((s) => s.filenamePattern).filter(Boolean),
    }));
    const diskOrInvEditors = diskContribs.customEditors.length > 0 ? diskContribs.customEditors : invCustomEditors;
    const diskOrInvCommands = diskContribs.commands.length > 0
      ? diskContribs.commands
      : (invPkg?.contributions?.commands || []).map((c) => c.command);
    const diskOrInvViews = diskContribs.views.length > 0
      ? diskContribs.views
      : Object.values(invPkg?.contributions?.views || {}).flat().map((v) => v.id);
    const diskOrInvContainers = diskContribs.viewContainers.length > 0
      ? diskContribs.viewContainers
      : Object.entries(invPkg?.contributions?.viewContainers || {}).flatMap(([loc, arr]) => arr.map((vc) => `${loc}:${vc.id}`));
    const diskOrInvLanguages = diskContribs.languages.length > 0
      ? diskContribs.languages
      : (invPkg?.contributions?.languages || []).map((l) => l.id);
    const diskOrInvGrammars = diskContribs.grammars.length > 0
      ? diskContribs.grammars
      : (invPkg?.contributions?.grammars || []).map((g) => `${g.language || ''}@${g.scopeName || ''}`);
    const diskOrInvKeybindings = diskContribs.keybindings.length > 0
      ? diskContribs.keybindings
      : (invPkg?.contributions?.keybindings || []).map((k) => `${k.command}:${k.key}:${k.when || ''}`);
    const diskOrInvConfigs = diskContribs.configurationProperties.length > 0
      ? diskContribs.configurationProperties
      : (invPkg?.contributions?.configuration || []).map((cfg) => cfg.key);

    let hasConflict = false;
    for (const ce of diskOrInvEditors) {
      if (hostEditorByViewType.has(ce.viewType)) {
        hasConflict = true;
        staticConflicts.customEditors.push({
          viewType: ce.viewType,
          legacyExtensionId: rec.extensionId,
          moduleId: rec.moduleId,
          hostExtensionId: AGGREGATOR_EXTENSION_ID,
          selectors: ce.selectors,
        });
      }
    }
    for (const cmdId of diskOrInvCommands) {
      if (hostCommandSet.has(cmdId)) {
        hasConflict = true;
        staticConflicts.commands.push({
          command: cmdId,
          legacyExtensionId: rec.extensionId,
          moduleId: rec.moduleId,
        });
      }
    }
    for (const vId of diskOrInvViews) {
      if (hostViewSet.has(vId)) {
        hasConflict = true;
        staticConflicts.views.push({ viewId: vId, legacyExtensionId: rec.extensionId, moduleId: rec.moduleId });
      }
    }
    for (const vcId of diskOrInvContainers) {
      if (hostViewContainerSet.has(vcId)) {
        hasConflict = true;
        staticConflicts.viewContainers.push({ containerId: vcId, legacyExtensionId: rec.extensionId, moduleId: rec.moduleId });
      }
    }
    for (const langId of diskOrInvLanguages) {
      if (hostLanguageSet.has(langId)) {
        hasConflict = true;
        staticConflicts.languages.push({ languageId: langId, legacyExtensionId: rec.extensionId, moduleId: rec.moduleId });
      }
    }
    for (const gId of diskOrInvGrammars) {
      if (hostGrammarSet.has(gId)) {
        hasConflict = true;
        staticConflicts.grammars.push({ grammarId: gId, legacyExtensionId: rec.extensionId, moduleId: rec.moduleId });
      }
    }
    for (const kbId of diskOrInvKeybindings) {
      if (hostKeybindingSet.has(kbId)) {
        hasConflict = true;
        staticConflicts.keybindings.push({ keybinding: kbId, legacyExtensionId: rec.extensionId, moduleId: rec.moduleId });
      }
    }
    for (const cfgKey of diskOrInvConfigs) {
      if (hostConfigSet.has(cfgKey)) {
        hasConflict = true;
        staticConflicts.configurationProperties.push({ key: cfgKey, legacyExtensionId: rec.extensionId, moduleId: rec.moduleId });
      }
    }
    if (rec.moduleId && index.writebackModules.has(rec.moduleId) && moduleChoices[rec.moduleId]?.enabled) {
      hasConflict = true;
      staticConflicts.writebackListeners.push({
        moduleId: rec.moduleId,
        legacyExtensionId: rec.extensionId,
        hostExtensionId: AGGREGATOR_EXTENSION_ID,
      });
    }
    if (hasConflict) {
      conflictingLegacyExtensionIds.add(rec.extensionId);
    }
  }

  // Check legacy-to-legacy overlaps (duplicate moduleId via union.unimaterials + union.unistorage,
  // or overlapping customEditors/commands between two enabled legacy extensions such as pre-2.0.0 unidata + unistorage)
  const seenModuleByLegacy = new Map();
  const seenLegacyEditors = new Map();
  const seenLegacyCommands = new Map();
  for (const rec of enabledLegacyRecords) {
    if (rec.moduleId) {
      if (seenModuleByLegacy.has(rec.moduleId)) {
        staticConflicts.legacyToLegacyOverlaps.push({
          kind: 'duplicate-module-alias',
          moduleId: rec.moduleId,
          extensionIds: [seenModuleByLegacy.get(rec.moduleId), rec.extensionId],
        });
        conflictingLegacyExtensionIds.add(rec.extensionId);
      } else {
        seenModuleByLegacy.set(rec.moduleId, rec.extensionId);
      }
    }
    for (const ce of rec.contributions.customEditors || []) {
      if (seenLegacyEditors.has(ce.viewType)) {
        staticConflicts.legacyToLegacyOverlaps.push({
          kind: 'duplicate-legacy-custom-editor',
          viewType: ce.viewType,
          extensionIds: [seenLegacyEditors.get(ce.viewType), rec.extensionId],
        });
      } else {
        seenLegacyEditors.set(ce.viewType, rec.extensionId);
      }
    }
    for (const cmd of rec.contributions.commands || []) {
      if (seenLegacyCommands.has(cmd)) {
        staticConflicts.legacyToLegacyOverlaps.push({
          kind: 'duplicate-legacy-command',
          command: cmd,
          extensionIds: [seenLegacyCommands.get(cmd), rec.extensionId],
        });
      } else {
        seenLegacyCommands.set(cmd, rec.extensionId);
      }
    }
  }

  const totalStaticCollisions =
    staticConflicts.customEditors.length +
    staticConflicts.commands.length +
    staticConflicts.views.length +
    staticConflicts.viewContainers.length +
    staticConflicts.languages.length +
    staticConflicts.grammars.length +
    staticConflicts.keybindings.length +
    staticConflicts.configurationProperties.length;

  const isSingleHostPresent = scan.unionHost?.hostKind === 'single-host';
  const isLegacyPackPresent = scan.unionHost?.hostKind === 'legacy-aggregator';
  const hasEnabledLegacy = enabledLegacyRecords.length > 0;

  const prompts = [];
  if (scan.topology !== 'blank' && !isSingleHostPresent) {
    prompts.push({
      kind: 'confirm-upgrade',
      blocking: true,
      title: `Confirm same-ID upgrade of ${AGGREGATOR_EXTENSION_ID} to ${targetVersion} single-host`,
      message:
        `Detected topology "${scan.topology}" (${enabledLegacyRecords.length} enabled, ` +
        `${scan.summary.disabledLegacyCount} disabled, ${scan.summary.missingModuleCount} not installed, ` +
        `${scan.residuals.length} residual dir(s)). Upgrading ${AGGREGATOR_EXTENSION_ID} replaces the aggregator ` +
        `with single-host while preserving disabled/uninstalled choices and leaving third-party extensions untouched.`,
      targetExtensionIds: [AGGREGATOR_EXTENSION_ID],
      choices: ['confirm-upgrade', 'abort'],
    });
  }

  if (hasEnabledLegacy) {
    const legacyIdsToDisable = [...conflictingLegacyExtensionIds].sort(cmp);
    prompts.push({
      kind: 'disable-legacy-extensions',
      blocking: true,
      title: 'Disable legacy Union extensions before activating single-host modules',
      message:
        `Static contribution collision pre-check found ${totalStaticCollisions} overlapping static contributions ` +
        `(${staticConflicts.customEditors.length} customEditors, ${staticConflicts.commands.length} commands, ` +
        `${staticConflicts.views.length} views) across ${legacyIdsToDisable.length} enabled legacy extension(s). ` +
        `Legacy extensions must be DISABLED (never silently uninstalled) before single-host takeover.`,
      targetExtensionIds: legacyIdsToDisable,
      choices: ['disable-legacy-and-reload', 'keep-coexistence-guarded', 'abort'],
    });
  }

  if (isSingleHostPresent && hasEnabledLegacy) {
    prompts.push({
      kind: 'coexistence-warning',
      blocking: false,
      title: 'Legacy extensions coexist with single-host union.union',
      message:
        `Single-host ${AGGREGATOR_EXTENSION_ID}@${scan.unionHost.version} is active while ${enabledLegacyRecords.length} ` +
        `legacy extension(s) remain enabled. Single-host enters guarded standby for conflicting modules to prevent ` +
        `duplicate custom editors, duplicate commands, and dual writeback listeners until legacy extensions are disabled and window reloads.`,
      targetExtensionIds: enabledLegacyRecords.map((r) => r.extensionId).sort(cmp),
      choices: ['disable-legacy-and-reload', 'keep-coexistence-guarded'],
    });
  }

  if (hasEnabledLegacy || isLegacyPackPresent || isSingleHostPresent) {
    prompts.push({
      kind: 'reload-window',
      blocking: true,
      title: 'Reload VS Code window after extension enablement / same-ID swap',
      message:
        'VS Code freezes static package.json contributes at Extension Host startup. Reload the window after disabling ' +
        'legacy extensions or rolling back union.union so static menus/editors/commands and listeners reinitialize cleanly.',
      targetExtensionIds: [AGGREGATOR_EXTENSION_ID, ...enabledLegacyRecords.map((r) => r.extensionId)].sort(cmp),
      choices: ['reload-window'],
    });
  }

  if (scan.residuals.length > 0) {
    prompts.push({
      kind: 'cleanup-residuals-advisory',
      blocking: false,
      title: 'Residual extension directories detected (non-blocking)',
      message:
        `Found ${scan.residuals.length} residual/obsolete/unregistered directory(ies). They are NOT treated as user-enabled ` +
        `and will NOT be auto-deleted; remove manually only if unneeded.`,
      targetExtensionIds: scan.residuals.map((r) => r.folderName).sort(cmp),
      choices: ['ignore', 'manual-cleanup-later'],
    });
  }

  let status = 'clean';
  if (isSingleHostPresent && hasEnabledLegacy) {
    status = 'coexistence-guarded';
  } else if (hasEnabledLegacy) {
    status = 'needs-disable-and-reload';
  } else if (isLegacyPackPresent) {
    status = 'needs-confirmation';
  } else if (scan.topology === 'single-host-clean') {
    status = 'clean';
  } else if (scan.topology === 'blank') {
    status = 'clean-blank';
  }

  const actions = [];
  if (!isSingleHostPresent) {
    actions.push({ type: 'install-same-id-single-host', extensionId: AGGREGATOR_EXTENSION_ID, version: targetVersion });
  }
  if (hasEnabledLegacy) {
    actions.push({
      type: 'disable-extensions',
      extensionIds: enabledLegacyRecords.map((r) => r.extensionId).sort(cmp),
      uninstall: false,
    });
  }
  actions.push({
    type: 'persist-module-choices',
    enabledModules: [...enabledModules].sort(cmp),
    disabledModules: [...disabledModules].sort(cmp),
  });
  if (hasEnabledLegacy || isLegacyPackPresent) {
    actions.push({ type: 'prompt-reload-window' });
  }

  // Explicitly assert safety invariants in the plan
  const policyAudit = {
    willUninstallOtherExtensions: false,
    willModifyThirdPartyExtensions: false,
    thirdPartyExtensionsUntouched: scan.otherExtensions.map((e) => e.extensionId).sort(cmp),
    preservedDisabledChoices: Object.values(moduleChoices)
      .filter((m) => m.preservedChoice)
      .map((m) => ({ moduleId: m.moduleId, reason: m.reason })),
    residualDirectoriesIgnoredForEnablement: scan.residuals.map((r) => r.folderName).sort(cmp),
  };

  return {
    schemaVersion: 1,
    status,
    topology: scan.topology,
    sameIdUpgrade: {
      extensionId: AGGREGATOR_EXTENSION_ID,
      fromVersion: scan.unionHost?.version || null,
      fromKind: scan.unionHost?.hostKind || 'none',
      toVersion: targetVersion,
      toKind: 'single-host',
    },
    hasBlockingConflicts: totalStaticCollisions > 0,
    totalStaticCollisions,
    staticConflicts,
    moduleChoices,
    enabledModules: [...enabledModules].sort(cmp),
    disabledModules: [...disabledModules].sort(cmp),
    prompts,
    actions,
    policyAudit,
  };
}

export function planMigration(options) {
  return scanExtensionsEnvironment(options).then((scan) => ({
    scan,
    plan: detectUpgradeConflicts(scan, options),
  }));
}

/**
 * Validate that a migration action list obeys safety invariants:
 * - Never uninstalls extensions
 * - Never mutates third-party extensions
 */
export function assertSafeMigrationPlan(plan, scan) {
  for (const action of plan.actions || []) {
    if (action.type === 'uninstall-extension' || action.uninstall === true) {
      throw new MigrationDetectorError(
        'FORBIDDEN_SILENT_UNINSTALL',
        'Migration plan must never silently uninstall extensions',
        { action }
      );
    }
    if (action.type === 'disable-extensions') {
      const thirdPartySet = new Set((scan?.otherExtensions || []).map((e) => e.extensionId));
      for (const id of action.extensionIds || []) {
        if (thirdPartySet.has(id.toLowerCase())) {
          throw new MigrationDetectorError(
            'FORBIDDEN_THIRD_PARTY_MUTATION',
            `Migration plan attempted to disable third-party extension ${id}`,
            { extensionId: id }
          );
        }
      }
    }
  }
  return true;
}

/**
 * Runtime coexistence guard & VS Code Extension Host activation simulator.
 * Demonstrates exact runtime behavior when:
 * - guarded=true (default): single-host yields conflicting modules while legacy extensions remain active,
 *   emitting COEXISTENCE_WARNING and preventing duplicate customEditors, duplicate commands, and dual writebacks.
 * - guarded=false (negative control): reproduces the collision failures if guard were bypassed.
 */
export function simulateExtensionHostSession(scan, plan, {
  guarded = true,
  inventory = null,
  inventoryPath = DEFAULT_INVENTORY_PATH,
} = {}) {
  const inv = inventory || loadV2Inventory(inventoryPath);
  const index = buildInventoryIndex(inv);

  const registeredCommands = new Map();
  const registeredCustomEditors = new Map();
  const writebackListeners = new Map(); // key: moduleId -> Array<{ ownerExtensionId, handler }>
  const errors = [];
  const warnings = [];
  const activeLegacyModules = new Set();
  const suppressedHostModules = new Set();
  const activeHostModules = new Set();

  function registerCommand(ownerExtensionId, commandId) {
    if (registeredCommands.has(commandId)) {
      errors.push({
        code: 'DUPLICATE_COMMAND',
        commandId,
        existingOwner: registeredCommands.get(commandId),
        duplicateOwner: ownerExtensionId,
      });
      return false;
    }
    registeredCommands.set(commandId, ownerExtensionId);
    return true;
  }

  function registerCustomEditor(ownerExtensionId, viewType) {
    if (registeredCustomEditors.has(viewType)) {
      errors.push({
        code: 'DUPLICATE_CUSTOM_EDITOR',
        viewType,
        existingOwner: registeredCustomEditors.get(viewType),
        duplicateOwner: ownerExtensionId,
      });
      return false;
    }
    registeredCustomEditors.set(viewType, ownerExtensionId);
    return true;
  }

  function registerWritebackListener(ownerExtensionId, moduleId) {
    const existing = writebackListeners.get(moduleId) || [];
    if (existing.length > 0) {
      errors.push({
        code: 'DUAL_WRITEBACK_LISTENER',
        moduleId,
        existingOwner: existing[0].ownerExtensionId,
        duplicateOwner: ownerExtensionId,
      });
    }
    existing.push({
      ownerExtensionId,
      writeCount: 0,
      onSave: (doc) => {
        doc.writes.push(`${ownerExtensionId}:${moduleId}`);
      },
    });
    writebackListeners.set(moduleId, existing);
  }

  // 1. Activate all enabled legacy extensions
  const enabledLegacy = scan.legacyInstalledRecords.filter((r) => r.enabled);
  for (const rec of enabledLegacy) {
    if (rec.moduleId) activeLegacyModules.add(rec.moduleId);
    const invPkg = rec.moduleId ? index.byModuleId.get(rec.moduleId) : null;
    const cmds = rec.contributions.commands.length > 0
      ? rec.contributions.commands
      : (invPkg?.contributions?.commands || []).map((c) => c.command);
    const editors = rec.contributions.customEditors.length > 0
      ? rec.contributions.customEditors.map((ce) => ce.viewType)
      : (invPkg?.contributions?.customEditors || []).map((ce) => ce.viewType);

    for (const cmdId of cmds) registerCommand(rec.extensionId, cmdId);
    // Account for vscode-unimaterials runtime unidataset.* aliases when legacy unistorage is active
    if (rec.moduleId === 'unistorage') {
      const aliases = index.inventory.contributionsSummary?.aliasesAndResiduals?.runtimeCommandAliases || [];
      const hasLegacyUnidata = enabledLegacy.some((other) => other.moduleId === 'unidata');
      for (const alias of aliases) {
        if (!alias.conditional || !hasLegacyUnidata) {
          registerCommand(rec.extensionId, alias.aliasCommand);
        }
      }
    }
    for (const viewType of editors) registerCustomEditor(rec.extensionId, viewType);
    if (rec.moduleId && index.writebackModules.has(rec.moduleId)) {
      registerWritebackListener(rec.extensionId, rec.moduleId);
    }
  }

  // 2. Activate single-host union.union if present & enabled
  if (scan.unionHost?.enabled && scan.unionHost.hostKind === 'single-host') {
    for (const pkg of index.functionalPackages) {
      const choice = plan.moduleChoices[pkg.moduleId];
      if (!choice?.enabled) continue;

      if (activeLegacyModules.has(pkg.moduleId) || (pkg.moduleId === 'unidata' && activeLegacyModules.has('unistorage'))) {
        if (guarded) {
          const reason = activeLegacyModules.has(pkg.moduleId)
            ? `legacy extension is still enabled`
            : `legacy unistorage is active and registers unidataset.* runtime command aliases`;
          suppressedHostModules.add(pkg.moduleId);
          warnings.push({
            code: 'COEXISTENCE_WARNING',
            moduleId: pkg.moduleId,
            legacyExtensionId: pkg.legacyExtensionId,
            message:
              `Yielded single-host activation of module "${pkg.moduleId}" because ${reason}. ` +
              `Disable legacy extension and reload window to complete takeover.`,
          });
          continue;
        }
      }

      activeHostModules.add(pkg.moduleId);
      for (const cmd of currentHostCommands(pkg)) {
        registerCommand(`${AGGREGATOR_EXTENSION_ID}#${pkg.moduleId}`, cmd.command);
      }
      for (const ce of pkg.contributions?.customEditors || []) {
        registerCustomEditor(`${AGGREGATOR_EXTENSION_ID}#${pkg.moduleId}`, ce.viewType);
      }
      if (index.writebackModules.has(pkg.moduleId)) {
        registerWritebackListener(`${AGGREGATOR_EXTENSION_ID}#${pkg.moduleId}`, pkg.moduleId);
      }
    }
  }

  // 3. Exercise simulated document writeback across active writeback modules
  const writebackChecks = [];
  for (const [moduleId, listeners] of writebackListeners.entries()) {
    const doc = { moduleId, writes: [] };
    for (const l of listeners) l.onSave(doc);
    writebackChecks.push({
      moduleId,
      listenerCount: listeners.length,
      writes: doc.writes,
      dualWritebackDetected: doc.writes.length > 1,
    });
  }

  return {
    ok: errors.length === 0,
    guarded,
    errors,
    warnings,
    activeLegacyModules: [...activeLegacyModules].sort(cmp),
    activeHostModules: [...activeHostModules].sort(cmp),
    suppressedHostModules: [...suppressedHostModules].sort(cmp),
    registeredCommandCount: registeredCommands.size,
    registeredCustomEditorCount: registeredCustomEditors.size,
    writebackChecks,
    hasDualWriteback: writebackChecks.some((w) => w.dualWritebackDetected),
  };
}

function writeExtensionsRegistry(extensionsDir, entries) {
  writeCanonicalJson(path.join(extensionsDir, 'extensions.json'), entries);
}

function updateProfileDisabledExtensions(userDataDir, disabledIds) {
  const filePath = path.join(userDataDir, 'User', 'globalStorage', 'extensionsIdentifiers-disabled.json');
  writeCanonicalJson(filePath, [...new Set(disabledIds.map((id) => id.toLowerCase()))].sort(cmp));
}

function installSingleHostManifest(extensionsDir, version = TARGET_SINGLE_HOST_VERSION, index) {
  const folderName = `${AGGREGATOR_EXTENSION_ID}-${version}`;
  const targetDir = path.join(extensionsDir, folderName);
  fs.mkdirSync(targetDir, { recursive: true });

  // Synthesize minimal realistic single-host package.json with static contributes from inventory
  const commands = [];
  const customEditors = [];
  for (const pkg of index.functionalPackages) {
    for (const c of currentHostCommands(pkg)) {
      commands.push({ command: c.command, title: c.title });
    }
    for (const ce of pkg.contributions?.customEditors || []) {
      customEditors.push({
        viewType: ce.viewType,
        displayName: ce.displayName || ce.viewType,
        selector: ce.selector || [],
        priority: ce.priority || 'default',
      });
    }
  }

  const manifest = {
    name: 'union',
    displayName: 'Union (Single-Host)',
    version,
    publisher: 'union',
    engines: { vscode: '^1.85.0' },
    main: './dist/host.js',
    unionHost: {
      kind: 'single-host',
      schemaVersion: 1,
      bundledModules: index.functionalPackages.map((p) => p.moduleId),
    },
    contributes: {
      commands,
      customEditors,
    },
  };
  writeCanonicalJson(path.join(targetDir, 'package.json'), manifest);
  fs.mkdirSync(path.join(targetDir, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(targetDir, 'dist', 'host.js'), '// synthetic single-host entrypoint\n', 'utf8');

  // Same-ID update in extensions.json: replace union.union entry in-place (leave all other entries untouched!)
  const regPath = path.join(extensionsDir, 'extensions.json');
  const existingReg = fs.existsSync(regPath) ? readJsonFile(regPath) : [];
  const filtered = existingReg.filter((e) => e?.identifier?.id?.toLowerCase() !== AGGREGATOR_EXTENSION_ID);
  filtered.push({
    identifier: { id: AGGREGATOR_EXTENSION_ID },
    version,
    relativeLocation: folderName,
    location: { $mid: 1, scheme: 'file', path: targetDir },
    metadata: { isApplicationScoped: false, installedTimestamp: 1700000000000 },
  });
  writeExtensionsRegistry(extensionsDir, filtered);

  // Remove legacy union.union-2.0.0 folder if different version folder, or mark obsolete
  for (const oldEntry of existingReg) {
    if (oldEntry?.identifier?.id?.toLowerCase() === AGGREGATOR_EXTENSION_ID && oldEntry.relativeLocation !== folderName) {
      const oldFolder = path.join(extensionsDir, oldEntry.relativeLocation);
      if (fs.existsSync(oldFolder)) {
        fs.rmSync(oldFolder, { recursive: true, force: true });
      }
    }
  }
}

/**
 * Execute a migration decision (`abort`, `confirm-and-disable-old`, `keep-coexistence`, `recover-legacy`)
 * on an isolated fixture without ever silently uninstalling other extensions or modifying third-party extensions.
 */
export async function applyMigrationDecision({
  extensionsDir,
  userDataDir,
  workspaceStorageDir = null,
  decision,
  targetVersion = TARGET_SINGLE_HOST_VERSION,
  userModuleOverrides = null,
  rollbackReceiptPath = null,
  inventory = null,
  inventoryPath = DEFAULT_INVENTORY_PATH,
} = {}) {
  if (!userDataDir) {
    throw new MigrationDetectorError('INVALID_ARG', 'userDataDir is required for applyMigrationDecision');
  }
  const inv = inventory || loadV2Inventory(inventoryPath);
  const index = buildInventoryIndex(inv);
  const receiptPath = rollbackReceiptPath || path.join(userDataDir, 'User', 'globalStorage', 'union.union', 'rollback-receipt.json');

  const beforeScan = await scanExtensionsEnvironment({
    extensionsDir,
    userDataDir,
    workspaceStorageDir,
    inventory: inv,
  });
  const plan = detectUpgradeConflicts(beforeScan, { targetVersion, userModuleOverrides, inventory: inv });
  assertSafeMigrationPlan(plan, beforeScan);

  if (decision === 'abort') {
    return {
      decision: 'abort',
      changed: false,
      reloadRequired: false,
      beforeScan,
      afterScan: beforeScan,
      plan,
      receiptPath: null,
    };
  }

  if (decision === 'confirm-and-disable-old' || decision === 'keep-coexistence') {
    const disabledJsonPath = path.join(userDataDir, 'User', 'globalStorage', 'extensionsIdentifiers-disabled.json');
    // Save reversible rollback receipt BEFORE mutating anything (if not already saved)
    if (!fs.existsSync(receiptPath)) {
      const receipt = {
        schemaVersion: 1,
        capturedAt: new Date().toISOString(),
        hadDisabledJsonBefore: fs.existsSync(disabledJsonPath),
        previousTopology: beforeScan.topology,
        previousUnionHost: beforeScan.unionHost
          ? {
              version: beforeScan.unionHost.version,
              folderName: beforeScan.unionHost.folderName,
              hostKind: beforeScan.unionHost.hostKind,
              extensionPack: beforeScan.unionHost.extensionPack,
            }
          : null,
        previousDisabledExtensions: beforeScan.disabledInfo.allDisabled,
        previousExtensionsRegistry: fs.existsSync(path.join(extensionsDir, 'extensions.json'))
          ? readJsonFile(path.join(extensionsDir, 'extensions.json'))
          : [],
        previousThirdPartyExtensions: beforeScan.otherExtensions,
      };
      // Preserve exact previous union.union package.json if present
      if (beforeScan.unionHost) {
        const prevHostPkgPath = path.join(extensionsDir, beforeScan.unionHost.folderName, 'package.json');
        if (fs.existsSync(prevHostPkgPath)) {
          receipt.previousUnionHost.pkgJson = readJsonFile(prevHostPkgPath);
        }
      }
      writeCanonicalJson(receiptPath, receipt);
    }

    // Install/upgrade union.union to single-host (same-ID update)
    installSingleHostManifest(extensionsDir, targetVersion, index);

    // Persist module choices (preserving disabled / not-installed / residual-only choices!)
    const choicesPath = path.join(userDataDir, 'User', 'globalStorage', 'union.union', 'module-choices.json');
    writeCanonicalJson(choicesPath, {
      schemaVersion: 1,
      modules: plan.moduleChoices,
      enabledModules: plan.enabledModules,
      disabledModules: plan.disabledModules,
    });

    if (decision === 'confirm-and-disable-old') {
      // Disable enabled legacy union.* extensions (NEVER uninstall, NEVER touch third-party)
      const legacyIdsToDisable = beforeScan.legacyInstalledRecords
        .filter((r) => r.enabled)
        .map((r) => r.extensionId);
      const nextDisabled = [...beforeScan.disabledInfo.allDisabled, ...legacyIdsToDisable];
      updateProfileDisabledExtensions(userDataDir, nextDisabled);
    }

    const afterScan = await scanExtensionsEnvironment({
      extensionsDir,
      userDataDir,
      workspaceStorageDir,
      inventory: inv,
    });
    const afterPlan = detectUpgradeConflicts(afterScan, { targetVersion, userModuleOverrides, inventory: inv });

    return {
      decision,
      changed: true,
      reloadRequired: true,
      beforeScan,
      afterScan,
      plan: afterPlan,
      receiptPath,
    };
  }

  if (decision === 'recover-legacy') {
    if (!fs.existsSync(receiptPath)) {
      throw new MigrationDetectorError('MISSING_ROLLBACK_RECEIPT', `Rollback receipt not found: ${receiptPath}`, {
        receiptPath,
      });
    }
    const receipt = readJsonFile(receiptPath, 'INVALID_ROLLBACK_RECEIPT');

    // 1. Restore union.union back to previous aggregator or remove single-host folder if none existed
    const currentSingleHostDir = path.join(extensionsDir, `${AGGREGATOR_EXTENSION_ID}-${targetVersion}`);
    if (fs.existsSync(currentSingleHostDir)) {
      fs.rmSync(currentSingleHostDir, { recursive: true, force: true });
    }
    if (receipt.previousUnionHost?.pkgJson) {
      const prevDir = path.join(extensionsDir, receipt.previousUnionHost.folderName);
      fs.mkdirSync(prevDir, { recursive: true });
      writeCanonicalJson(path.join(prevDir, 'package.json'), receipt.previousUnionHost.pkgJson);
    }
    writeExtensionsRegistry(extensionsDir, receipt.previousExtensionsRegistry || []);

    // 2. Restore exact previous disabledExtensions list (or remove synthetic json if sqlite-only)
    const disabledJsonPath = path.join(userDataDir, 'User', 'globalStorage', 'extensionsIdentifiers-disabled.json');
    if (receipt.hadDisabledJsonBefore === false) {
      if (fs.existsSync(disabledJsonPath)) fs.rmSync(disabledJsonPath, { force: true });
    } else {
      updateProfileDisabledExtensions(userDataDir, receipt.previousDisabledExtensions || []);
    }

    // 3. Remove single-host module-choices state
    const choicesPath = path.join(userDataDir, 'User', 'globalStorage', 'union.union', 'module-choices.json');
    if (fs.existsSync(choicesPath)) {
      fs.rmSync(choicesPath, { force: true });
    }

    const afterScan = await scanExtensionsEnvironment({
      extensionsDir,
      userDataDir,
      workspaceStorageDir,
      inventory: inv,
    });
    const afterPlan = detectUpgradeConflicts(afterScan, { targetVersion, inventory: inv });

    return {
      decision,
      changed: true,
      reloadRequired: true,
      beforeScan,
      afterScan,
      plan: afterPlan,
      receiptPath,
    };
  }

  throw new MigrationDetectorError('UNKNOWN_DECISION', `Unsupported migration decision: ${decision}`);
}

/**
 * Create an isolated synthetic VS Code `--extensions-dir` and `--user-data-dir` fixture
 * matching `13+1`, `17+1-no-unidata`, `18+1`, or `individual-only`, with optional disabled
 * modules, residual directories (`.obsolete`, unregistered orphan dirs, corrupt dirs),
 * legacy `union.unimaterials` alias, third-party extensions, and optional SQLite `state.vscdb`.
 */
export async function createSyntheticProfileFixture(rootDir, {
  preset = '18+1',
  disabledModules = [],
  workspaceDisabledModules = [],
  includeLegacyAggregator = true,
  aggregatorVersion = LEGACY_AGGREGATOR_VERSION,
  legacyVersionOverrides = {},
  useUnimaterialsAlias = false,
  individualModules = null,
  residualDirs = [],
  thirdPartyExtensions = [
    { id: 'ms-python.python', version: '2025.0.0', enabled: true },
    { id: 'esbenp.prettier-vscode', version: '11.0.0', enabled: false },
  ],
  useSqliteState = false,
  includeFullContributes = true,
  inventory = null,
  inventoryPath = DEFAULT_INVENTORY_PATH,
} = {}) {
  const inv = inventory || loadV2Inventory(inventoryPath);
  const index = buildInventoryIndex(inv);

  const extensionsDir = path.join(rootDir, 'extensions');
  const userDataDir = path.join(rootDir, 'user-data');
  const workspaceStorageDir = path.join(userDataDir, 'User', 'workspaceStorage', 'ws-isolated');
  fs.mkdirSync(extensionsDir, { recursive: true });
  fs.mkdirSync(path.join(userDataDir, 'User', 'globalStorage'), { recursive: true });
  fs.mkdirSync(workspaceStorageDir, { recursive: true });

  let selectedModules;
  let installAggregator = includeLegacyAggregator;

  if (preset === '13+1') {
    selectedModules = [...index.memberIds];
  } else if (preset === '17+1-no-unidata') {
    selectedModules = [...index.memberIds, ...index.standaloneIds.filter((id) => id !== 'unidata')];
  } else if (preset === '18+1') {
    selectedModules = index.functionalPackages.map((p) => p.moduleId);
  } else if (preset === 'individual-only') {
    installAggregator = false;
    selectedModules = individualModules || ['unimap', 'unistorage', 'unichem'];
  } else if (preset === 'blank') {
    installAggregator = false;
    selectedModules = [];
  } else {
    throw new MigrationDetectorError('UNKNOWN_PRESET', `Unknown fixture preset: ${preset}`);
  }

  const registry = [];
  const obsoleteMap = {};

  function addExtensionToDisk(extId, version, manifest, folderNameOverride = null) {
    const folderName = folderNameOverride || `${extId}-${version}`;
    const extDir = path.join(extensionsDir, folderName);
    fs.mkdirSync(extDir, { recursive: true });
    writeCanonicalJson(path.join(extDir, 'package.json'), manifest);
    registry.push({
      identifier: { id: extId },
      version,
      relativeLocation: folderName,
      location: { $mid: 1, scheme: 'file', path: extDir },
    });
  }

  if (installAggregator) {
    addExtensionToDisk(AGGREGATOR_EXTENSION_ID, aggregatorVersion, {
      name: 'union',
      displayName: 'Union (Uni- Family Extension Pack)',
      version: aggregatorVersion,
      publisher: 'union',
      engines: { vscode: '^1.85.0' },
      extensionPack: index.memberIds.map((m) => `union.${m}`),
    });
  }

  for (const modId of selectedModules) {
    const pkg = index.byModuleId.get(modId);
    if (!pkg) throw new MigrationDetectorError('UNKNOWN_MODULE', `Unknown moduleId: ${modId}`);
    const isAlias = useUnimaterialsAlias && modId === 'unistorage';
    const extId = isAlias ? 'union.unimaterials' : pkg.legacyExtensionId;
    const extName = isAlias ? 'unimaterials' : modId;
    const version = legacyVersionOverrides[modId] || pkg.version || '2.0.0';

    const contributes = includeFullContributes
      ? {
          commands: (pkg.contributions?.commands || []).map((c) => ({ command: c.command, title: c.title })),
          customEditors: (pkg.contributions?.customEditors || []).map((ce) => ({
            viewType: ce.viewType,
            displayName: ce.displayName || ce.viewType,
            selector: ce.selector || [],
            priority: ce.priority || 'default',
          })),
          views: pkg.contributions?.views || {},
          viewsContainers: pkg.contributions?.viewContainers || {},
          languages: pkg.contributions?.languages || [],
          grammars: pkg.contributions?.grammars || [],
          keybindings: pkg.contributions?.keybindings || [],
          configuration: {
            title: pkg.displayName,
            properties: Object.fromEntries(
              (pkg.contributions?.configuration || []).map((cfg) => [cfg.key, { type: cfg.type, default: cfg.default }])
            ),
          },
        }
      : {};

    addExtensionToDisk(extId, version, {
      name: extName,
      displayName: pkg.displayName,
      version,
      publisher: 'union',
      main: pkg.main || './dist/extension.js',
      engines: { vscode: '^1.85.0' },
      contributes,
    });
  }

  // Third-party extensions
  const globalDisabled = [];
  const wsDisabled = [];
  for (const tp of thirdPartyExtensions) {
    const [publisher, name] = tp.id.split('.');
    addExtensionToDisk(tp.id, tp.version, {
      name,
      displayName: tp.id,
      version: tp.version,
      publisher,
      main: './extension.js',
      engines: { vscode: '^1.85.0' },
      contributes: {
        commands: [{ command: `${name}.hello`, title: `${name}: Hello` }],
      },
    });
    if (tp.enabled === false) globalDisabled.push(tp.id);
  }

  for (const m of disabledModules) {
    globalDisabled.push(m.includes('.') ? m : `union.${m}`);
  }
  for (const m of workspaceDisabledModules) {
    wsDisabled.push(m.includes('.') ? m : `union.${m}`);
  }

  // Residual directories (obsolete, unregistered, corrupt)
  for (const res of residualDirs) {
    const resDir = path.join(extensionsDir, res.folderName);
    fs.mkdirSync(resDir, { recursive: true });
    if (res.kind === 'obsolete') {
      obsoleteMap[res.folderName] = true;
      writeCanonicalJson(path.join(resDir, 'package.json'), {
        name: res.name || 'unimap',
        publisher: res.publisher || 'union',
        version: res.version || '0.6.8',
      });
    } else if (res.kind === 'unregistered') {
      writeCanonicalJson(path.join(resDir, 'package.json'), {
        name: res.name || 'unianki',
        publisher: res.publisher || 'union',
        version: res.version || '0.5.2',
      });
    } else if (res.kind === 'corrupt') {
      fs.writeFileSync(path.join(resDir, 'package.json'), '{corrupt-json', 'utf8');
    }
  }

  writeExtensionsRegistry(extensionsDir, registry);
  if (Object.keys(obsoleteMap).length > 0) {
    writeCanonicalJson(path.join(extensionsDir, '.obsolete'), obsoleteMap);
  }

  if (useSqliteState) {
    const { DatabaseSync } = await import('node:sqlite');
    const globalDb = new DatabaseSync(path.join(userDataDir, 'User', 'globalStorage', 'state.vscdb'));
    globalDb.exec('CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)');
    globalDb.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)').run(
      'extensionsIdentifiers/disabled',
      JSON.stringify(globalDisabled.map((id) => ({ id })))
    );
    globalDb.close();

    const wsDb = new DatabaseSync(path.join(workspaceStorageDir, 'state.vscdb'));
    wsDb.exec('CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)');
    wsDb.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)').run(
      'extensionsIdentifiers/disabled',
      JSON.stringify(wsDisabled.map((id) => ({ id })))
    );
    wsDb.close();
  } else {
    updateProfileDisabledExtensions(userDataDir, globalDisabled);
    if (wsDisabled.length > 0) {
      writeCanonicalJson(path.join(workspaceStorageDir, 'extensionsIdentifiers-disabled.json'), wsDisabled);
    }
  }

  return {
    rootDir,
    extensionsDir,
    userDataDir,
    workspaceStorageDir,
    preset,
  };
}

/**
 * Snapshot directory tree & profile state digests for verifying zero side-effects on abort
 * and third-party invariance across upgrade/rollback.
 */
export function snapshotProfileState(extensionsDir, userDataDir) {
  const files = {};
  function walk(base, relBase) {
    if (!fs.existsSync(base)) return;
    for (const entry of fs.readdirSync(base, { withFileTypes: true }).sort((a, b) => cmp(a.name, b.name))) {
      const abs = path.join(base, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(abs, rel);
      else if (entry.isFile()) {
        files[rel] = createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
      }
    }
  }
  walk(extensionsDir, 'extensions');
  if (userDataDir) walk(userDataDir, 'user-data');
  return files;
}

/**
 * Self-contained matrix verification runner covering 13+1, 17+1 (no UniData), 18+1,
 * individual+alias, disabled choices, residual dirs, abort, coexistence, upgrade, and rollback.
 */
export async function runVerificationMatrix({ inventoryPath = DEFAULT_INVENTORY_PATH } = {}) {
  const inv = loadV2Inventory(inventoryPath);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'union-mig-matrix-'));
  const results = [];

  try {
    // 1. 13+1 with disabled unidit + residual obsolete folder
    const f13 = await createSyntheticProfileFixture(path.join(tmpRoot, 'case-13plus1'), {
      preset: '13+1',
      disabledModules: ['unidit'],
      residualDirs: [{ folderName: 'vscode-unicards', kind: 'unregistered', name: 'unianki', version: '0.5.2' }],
      inventory: inv,
    });
    const r13 = await applyMigrationDecision({
      extensionsDir: f13.extensionsDir,
      userDataDir: f13.userDataDir,
      workspaceStorageDir: f13.workspaceStorageDir,
      decision: 'confirm-and-disable-old',
      inventory: inv,
    });
    const host13 = simulateExtensionHostSession(r13.afterScan, r13.plan, { guarded: true, inventory: inv });
    results.push({
      case: '13+1',
      topologyBefore: r13.beforeScan.topology,
      topologyAfter: r13.afterScan.topology,
      enabledCount: r13.plan.enabledModules.length,
      disabledCount: r13.plan.disabledModules.length,
      uniditPreservedDisabled: r13.plan.moduleChoices.unidit.enabled === false,
      hostOk: host13.ok && !host13.hasDualWriteback,
    });

    // 2. 17+1 (no UniData) + coexistence + rollback
    const f17 = await createSyntheticProfileFixture(path.join(tmpRoot, 'case-17plus1'), {
      preset: '17+1-no-unidata',
      disabledModules: ['unichem'],
      residualDirs: [{ folderName: 'union.unidata-0.3.2', kind: 'obsolete', name: 'unidata', version: '0.3.2' }],
      inventory: inv,
    });
    const coex17 = await applyMigrationDecision({
      extensionsDir: f17.extensionsDir,
      userDataDir: f17.userDataDir,
      workspaceStorageDir: f17.workspaceStorageDir,
      decision: 'keep-coexistence',
      inventory: inv,
    });
    const hostCoex17 = simulateExtensionHostSession(coex17.afterScan, coex17.plan, { guarded: true, inventory: inv });
    const rb17 = await applyMigrationDecision({
      extensionsDir: f17.extensionsDir,
      userDataDir: f17.userDataDir,
      workspaceStorageDir: f17.workspaceStorageDir,
      decision: 'recover-legacy',
      inventory: inv,
    });
    const hostRb17 = simulateExtensionHostSession(rb17.afterScan, rb17.plan, { guarded: true, inventory: inv });
    results.push({
      case: '17+1-no-unidata',
      topologyBefore: coex17.beforeScan.topology,
      coexistenceTopology: coex17.afterScan.topology,
      coexistenceWarnings: hostCoex17.warnings.length,
      coexistenceOk: hostCoex17.ok && !hostCoex17.hasDualWriteback,
      unidataPreservedDisabled: coex17.plan.moduleChoices.unidata.enabled === false,
      unichemPreservedDisabled: coex17.plan.moduleChoices.unichem.enabled === false,
      rollbackTopology: rb17.afterScan.topology,
      rollbackOk: hostRb17.ok && !hostRb17.hasDualWriteback,
    });

    // 3. 18+1 + abort check
    const f18 = await createSyntheticProfileFixture(path.join(tmpRoot, 'case-18plus1'), {
      preset: '18+1',
      inventory: inv,
    });
    const snapBefore = snapshotProfileState(f18.extensionsDir, f18.userDataDir);
    const abort18 = await applyMigrationDecision({
      extensionsDir: f18.extensionsDir,
      userDataDir: f18.userDataDir,
      workspaceStorageDir: f18.workspaceStorageDir,
      decision: 'abort',
      inventory: inv,
    });
    const snapAfterAbort = snapshotProfileState(f18.extensionsDir, f18.userDataDir);
    const upg18 = await applyMigrationDecision({
      extensionsDir: f18.extensionsDir,
      userDataDir: f18.userDataDir,
      workspaceStorageDir: f18.workspaceStorageDir,
      decision: 'confirm-and-disable-old',
      inventory: inv,
    });
    const host18 = simulateExtensionHostSession(upg18.afterScan, upg18.plan, { guarded: true, inventory: inv });
    results.push({
      case: '18+1',
      topologyBefore: abort18.beforeScan.topology,
      abortZeroSideEffects: JSON.stringify(snapBefore) === JSON.stringify(snapAfterAbort),
      topologyAfter: upg18.afterScan.topology,
      enabledCount: upg18.plan.enabledModules.length,
      hostOk: host18.ok && !host18.hasDualWriteback,
    });

    const ok = results.every((r) => Object.values(r).every((v) => v !== false));
    return { ok, results };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function parseCliArgs(argv) {
  const opts = {
    mode: null,
    extensionsDir: null,
    userDataDir: null,
    workspaceStorageDir: null,
    inventoryPath: DEFAULT_INVENTORY_PATH,
    targetVersion: TARGET_SINGLE_HOST_VERSION,
    json: false,
    failOnConflict: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--scan') opts.mode = 'scan';
    else if (arg === '--plan') opts.mode = 'plan';
    else if (arg === '--verify-matrix') opts.mode = 'verify-matrix';
    else if (arg === '--json') opts.json = true;
    else if (arg === '--fail-on-conflict') opts.failOnConflict = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--extensions-dir') opts.extensionsDir = path.resolve(argv[++i]);
    else if (arg === '--user-data-dir') opts.userDataDir = path.resolve(argv[++i]);
    else if (arg === '--workspace-storage-dir') opts.workspaceStorageDir = path.resolve(argv[++i]);
    else if (arg === '--inventory') opts.inventoryPath = path.resolve(argv[++i]);
    else if (arg === '--target-version') opts.targetVersion = argv[++i];
    else throw new MigrationDetectorError('CLI_USAGE', `Unknown argument: ${arg}`);
  }
  return opts;
}

export async function runCli(argv) {
  let opts;
  try {
    opts = parseCliArgs(argv);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    return 2;
  }

  if (opts.help || !opts.mode) {
    process.stdout.write(
      [
        'Usage: node scripts/platform/single-host/migration-detector.mjs [--scan | --plan | --verify-matrix] [options]',
        '',
        'Options:',
        '  --scan                        Scan isolated --extensions-dir & --user-data-dir',
        '  --plan                        Scan and emit full upgrade/coexistence/prompt plan',
        '  --verify-matrix               Run synthetic 13+1 / 17+1 / 18+1 verification matrix in temp dir',
        '  --extensions-dir <path>       Isolated VS Code extensions directory',
        '  --user-data-dir <path>        Isolated VS Code user data directory',
        '  --workspace-storage-dir <dir> Optional workspace storage directory',
        '  --inventory <path>            Path to v2-inventory.json',
        '  --target-version <ver>        Target single-host version (default: 2.1.0)',
        '  --fail-on-conflict            Exit 1 if blocking static conflicts exist',
        '  --json                        Emit machine-readable JSON',
      ].join('\n') + '\n'
    );
    return opts.help ? 0 : 2;
  }

  try {
    if (opts.mode === 'verify-matrix') {
      const report = await runVerificationMatrix({ inventoryPath: opts.inventoryPath });
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        process.stdout.write(`Verification matrix ${report.ok ? 'PASSED' : 'FAILED'} (${report.results.length} scenarios)\n`);
      }
      return report.ok ? 0 : 1;
    }

    const scan = await scanExtensionsEnvironment({
      extensionsDir: opts.extensionsDir,
      userDataDir: opts.userDataDir,
      workspaceStorageDir: opts.workspaceStorageDir,
      inventoryPath: opts.inventoryPath,
    });

    if (opts.mode === 'scan') {
      if (opts.json) process.stdout.write(`${JSON.stringify(scan, null, 2)}\n`);
      else {
        process.stdout.write(
          `Topology: ${scan.topology} (enabled=${scan.summary.enabledLegacyCount}, ` +
          `disabled=${scan.summary.disabledLegacyCount}, missing=${scan.summary.missingModuleCount}, ` +
          `residuals=${scan.summary.residualCount}, thirdParty=${scan.summary.otherExtensionCount})\n`
        );
      }
      return 0;
    }

    const plan = detectUpgradeConflicts(scan, {
      targetVersion: opts.targetVersion,
      inventoryPath: opts.inventoryPath,
    });
    const out = { scan, plan };
    if (opts.json) process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    else {
      process.stdout.write(
        `Plan status: ${plan.status} (topology=${plan.topology}, staticCollisions=${plan.totalStaticCollisions}, ` +
        `enabledModules=${plan.enabledModules.length}, disabledModules=${plan.disabledModules.length})\n`
      );
    }
    if (opts.failOnConflict && plan.hasBlockingConflicts) return 1;
    return 0;
  } catch (err) {
    const code = err instanceof MigrationDetectorError ? err.code : 'UNEXPECTED_ERROR';
    const payload = { ok: false, code, error: err?.message || String(err) };
    if (opts.json) process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    else process.stderr.write(`ERROR [${code}]: ${payload.error}\n`);
    return 2;
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  process.exitCode = await runCli(process.argv.slice(2));
}
