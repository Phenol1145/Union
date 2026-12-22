#!/usr/bin/env node
/**
 * Union v2.0.0 single-host migration inventory extractor, freezer, and CI verifier.
 *
 * Extracts deterministic metadata, contribution counts, declared/runtime resources,
 * aliases/residuals, and cross-extension/persistence usage touchpoints directly from
 * the locked v2.0.0 git commit (independent of working-tree mutations).
 *
 * Zero external dependencies (pure Node 24 ESM).
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCHEMA_VERSION = 1;
export const LOCKED_TAG = 'v2.0.0';
export const LOCKED_COMMIT = 'eb591d9d827809bdcde2fe52616fee65a1194c87';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(SCRIPT_DIR, '../../..');
export const DEFAULT_INVENTORY_PATH = path.join(SCRIPT_DIR, 'v2-inventory.json');

export const REFERENCE_CONTRIBUTION_COUNTS = Object.freeze({
  commands: 352,
  menuItems: 340,
  keybindings: 86,
  views: 33,
  viewContainers: 23,
  customEditors: 8,
  configurationProperties: 61,
  languages: 14,
  grammars: 11,
});

const CONTRIBUTION_CATEGORIES = Object.keys(REFERENCE_CONTRIBUTION_COUNTS);
const USAGE_CATEGORIES = [
  'getExtension',
  'draftsAndBackups',
  'workspaceState',
  'resourceRoots',
  'secretStorage',
];

export class InventoryError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'InventoryError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function cmp(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function normalizeRelPath(p) {
  if (typeof p !== 'string') return p;
  return p.replace(/^\.\//, '').replace(/\\/g, '/');
}

function canonicalizeValue(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort(cmp)) {
      if (value[key] !== undefined) {
        out[key] = canonicalizeValue(value[key]);
      }
    }
    return out;
  }
  return value;
}

export function formatCanonicalJson(data) {
  return `${JSON.stringify(canonicalizeValue(data), null, 2)}\n`;
}

export function computePayloadSha256(inventory) {
  if (!inventory || typeof inventory !== 'object') {
    throw new InventoryError('SCHEMA_MISMATCH', 'Inventory payload must be a non-null object');
  }
  const { payloadSha256: _ignored, ...rest } = inventory;
  return createHash('sha256').update(formatCanonicalJson(rest), 'utf8').digest('hex');
}

function runGit(repoRoot, args, options = {}) {
  try {
    return execFileSync('git', ['-C', repoRoot, ...args], {
      encoding: options.buffer ? undefined : 'utf8',
      input: options.input,
      maxBuffer: 128 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (err) {
    const stderr = err?.stderr ? String(err.stderr).trim() : String(err?.message || err);
    throw new InventoryError('GIT_ERROR', `git ${args.join(' ')} failed: ${stderr}`, { stderr });
  }
}

function resolveCommit(repoRoot, commit) {
  if (!commit || typeof commit !== 'string' || !commit.trim()) {
    throw new InventoryError('INVALID_COMMIT', 'Commit SHA/ref must be a non-empty string');
  }
  const trimmed = commit.trim();
  try {
    const sha = runGit(repoRoot, ['rev-parse', '--verify', `${trimmed}^{commit}`]).trim();
    if (!/^[0-9a-f]{40}$/.test(sha)) {
      throw new InventoryError('INVALID_COMMIT', `Resolved commit is not a valid 40-char SHA: ${sha}`);
    }
    return sha;
  } catch (err) {
    if (err instanceof InventoryError && err.code === 'INVALID_COMMIT') throw err;
    throw new InventoryError('INVALID_COMMIT', `Invalid or missing git commit "${trimmed}": ${err.message}`);
  }
}

/**
 * Batch-read arbitrary git blob paths at a locked commit via a single `git cat-file --batch` call.
 * Uses byte offsets on the raw Buffer so multi-byte UTF-8 files are handled accurately.
 */
function readGitBlobsBatch(repoRoot, commitSha, repoPaths) {
  const result = new Map();
  if (repoPaths.length === 0) return result;

  const uniquePaths = [...new Set(repoPaths)];
  const stdinPayload = uniquePaths.map((p) => `${commitSha}:${p}\n`).join('');
  const buf = runGit(repoRoot, ['cat-file', '--batch'], {
    buffer: true,
    input: stdinPayload,
  });

  let offset = 0;
  for (const relPath of uniquePaths) {
    const nl = buf.indexOf(0x0a, offset);
    if (nl === -1) {
      throw new InventoryError('GIT_ERROR', `Unexpected EOF reading git blob header for ${relPath}`);
    }
    const header = buf.subarray(offset, nl).toString('utf8');
    offset = nl + 1;

    if (header.endsWith(' missing')) {
      continue;
    }
    const parts = header.split(' ');
    const size = Number.parseInt(parts[2], 10);
    if (!Number.isFinite(size) || size < 0) {
      throw new InventoryError('GIT_ERROR', `Malformed git cat-file header "${header}" for ${relPath}`);
    }
    const content = buf.subarray(offset, offset + size).toString('utf8');
    offset += size + 1; // trailing LF emitted by cat-file --batch
    result.set(relPath, content);
  }
  return result;
}

function isCommentOnlyLine(line) {
  const trimmed = line.trim();
  return (
    trimmed.length === 0 ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/*') ||
    trimmed.startsWith('*') ||
    trimmed.startsWith('*/')
  );
}

function sanitizeSnippet(line, maxLen = 140) {
  const trimmed = line.trim().replace(/\s+/g, ' ');
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 3)}...` : trimmed;
}

function sortUsageEntries(entries) {
  const seen = new Set();
  const deduped = [];
  for (const e of entries) {
    const key = `${e.directory}\0${e.file}\0${e.line}\0${e.category}\0${e.symbol}\0${e.detail}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(e);
    }
  }
  deduped.sort(
    (a, b) =>
      cmp(a.directory, b.directory) ||
      cmp(a.file, b.file) ||
      a.line - b.line ||
      cmp(a.category, b.category) ||
      cmp(a.symbol, b.symbol) ||
      cmp(a.detail, b.detail)
  );
  return deduped;
}

function findLineForJsonString(rawText, needle, usedLines) {
  const lines = rawText.split('\n');
  const quoted = JSON.stringify(needle);
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    if (lines[i].includes(quoted) && !usedLines.has(`${lineNo}:${needle}`)) {
      usedLines.add(`${lineNo}:${needle}`);
      return lineNo;
    }
  }
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(quoted)) return i + 1;
  }
  return 1;
}

function extractManifestData(dir, rawPkgText, pkg, allRepoFiles, packSet) {
  const moduleId = pkg.name;
  const publisher = pkg.publisher;
  const legacyExtensionId = `${publisher}.${moduleId}`;
  const isAggregator = dir === 'vscode-union';
  const membership = isAggregator
    ? 'aggregator'
    : packSet.has(legacyExtensionId)
      ? 'member'
      : 'standalone';

  const c = pkg.contributes || {};

  // 1. Commands
  const commands = (Array.isArray(c.commands) ? c.commands : [])
    .map((cmd) => ({
      category: cmd.category ?? null,
      command: cmd.command,
      enablement: cmd.enablement ?? null,
      icon: cmd.icon ?? null,
      title: cmd.title ?? '',
    }))
    .sort((a, b) => cmp(a.command, b.command));

  // 2. Menus
  const menus = {};
  let menuItemCount = 0;
  let menuLocationCount = 0;
  let menuCommandItemCount = 0;
  let menuSubmenuItemCount = 0;
  if (c.menus && typeof c.menus === 'object') {
    for (const loc of Object.keys(c.menus).sort(cmp)) {
      const arr = Array.isArray(c.menus[loc]) ? c.menus[loc] : [];
      menuLocationCount += 1;
      menuItemCount += arr.length;
      menus[loc] = arr.map((item) => {
        if (item.submenu) menuSubmenuItemCount += 1;
        else if (item.command) menuCommandItemCount += 1;
        return {
          alt: item.alt ?? null,
          command: item.command ?? null,
          group: item.group ?? null,
          submenu: item.submenu ?? null,
          when: item.when ?? null,
        };
      });
    }
  }

  // 3. Keybindings
  const keybindings = (Array.isArray(c.keybindings) ? c.keybindings : []).map((kb) => ({
    args: kb.args ?? null,
    command: kb.command,
    key: kb.key ?? null,
    linux: kb.linux ?? null,
    mac: kb.mac ?? null,
    when: kb.when ?? null,
    win: kb.win ?? null,
  }));

  // 4. Views
  const views = {};
  let viewCount = 0;
  let viewLocationCount = 0;
  if (c.views && typeof c.views === 'object') {
    for (const containerId of Object.keys(c.views).sort(cmp)) {
      const arr = Array.isArray(c.views[containerId]) ? c.views[containerId] : [];
      viewLocationCount += 1;
      viewCount += arr.length;
      views[containerId] = arr
        .map((v) => ({
          contextualTitle: v.contextualTitle ?? null,
          icon: v.icon ?? null,
          id: v.id,
          name: v.name ?? '',
          type: v.type ?? 'tree',
          visibility: v.visibility ?? null,
          when: v.when ?? null,
        }))
        .sort((a, b) => cmp(a.id, b.id));
    }
  }

  // 5. ViewContainers
  const viewContainers = {};
  let viewContainerCount = 0;
  let activitybarCount = 0;
  let panelCount = 0;
  const viewContainerIcons = [];
  if (c.viewsContainers && typeof c.viewsContainers === 'object') {
    for (const loc of Object.keys(c.viewsContainers).sort(cmp)) {
      const arr = Array.isArray(c.viewsContainers[loc]) ? c.viewsContainers[loc] : [];
      viewContainerCount += arr.length;
      if (loc === 'activitybar') activitybarCount += arr.length;
      if (loc === 'panel') panelCount += arr.length;
      viewContainers[loc] = arr
        .map((vc) => {
          if (vc.icon) {
            viewContainerIcons.push({
              containerId: vc.id,
              containerLocation: loc,
              path: normalizeRelPath(vc.icon),
            });
          }
          return {
            icon: vc.icon ?? null,
            id: vc.id,
            title: vc.title ?? '',
          };
        })
        .sort((a, b) => cmp(a.id, b.id));
    }
  }
  viewContainerIcons.sort(
    (a, b) => cmp(a.containerLocation, b.containerLocation) || cmp(a.containerId, b.containerId)
  );

  // 6. CustomEditors
  const customEditors = (Array.isArray(c.customEditors) ? c.customEditors : [])
    .map((ce) => ({
      displayName: ce.displayName ?? '',
      priority: ce.priority ?? null,
      selector: (Array.isArray(ce.selector) ? ce.selector : []).map((s) => ({
        filenamePattern: s.filenamePattern ?? null,
      })),
      viewType: ce.viewType,
    }))
    .sort((a, b) => cmp(a.viewType, b.viewType));

  // 7. Configuration
  const configSections = Array.isArray(c.configuration)
    ? c.configuration
    : c.configuration && typeof c.configuration === 'object'
      ? [c.configuration]
      : [];
  const configuration = [];
  let nestedConfigProps = 0;
  for (const sec of configSections) {
    const props = sec && typeof sec.properties === 'object' && sec.properties ? sec.properties : {};
    for (const key of Object.keys(props).sort(cmp)) {
      const def = props[key] || {};
      if (def.properties && typeof def.properties === 'object') {
        nestedConfigProps += Object.keys(def.properties).length;
      }
      configuration.push({
        default: def.default === undefined ? null : def.default,
        enum: Array.isArray(def.enum) ? def.enum : null,
        key,
        sectionTitle: sec.title ?? null,
        type: def.type ?? null,
      });
    }
  }
  configuration.sort((a, b) => cmp(a.key, b.key));

  // 8. Languages
  const languages = (Array.isArray(c.languages) ? c.languages : [])
    .map((lang) => ({
      aliases: Array.isArray(lang.aliases) ? [...lang.aliases] : [],
      configuration: lang.configuration ?? null,
      extensions: Array.isArray(lang.extensions) ? [...lang.extensions] : [],
      filenames: Array.isArray(lang.filenames) ? [...lang.filenames] : [],
      icon: lang.icon ?? null,
      id: lang.id,
      mimetypes: Array.isArray(lang.mimetypes) ? [...lang.mimetypes] : [],
    }))
    .sort((a, b) => cmp(a.id, b.id));

  // 9. Grammars
  const grammars = (Array.isArray(c.grammars) ? c.grammars : [])
    .map((g) => ({
      language: g.language ?? null,
      path: g.path ?? null,
      scopeName: g.scopeName ?? null,
    }))
    .sort(
      (a, b) =>
        cmp(a.language ?? '', b.language ?? '') ||
        cmp(a.scopeName ?? '', b.scopeName ?? '') ||
        cmp(a.path ?? '', b.path ?? '')
    );

  // Extra contributes (e.g. submenus)
  const submenus = (Array.isArray(c.submenus) ? c.submenus : [])
    .map((sm) => ({
      icon: sm.icon ?? null,
      id: sm.id,
      label: sm.label ?? '',
    }))
    .sort((a, b) => cmp(a.id, b.id));

  // Declared resource paths & associations
  const commandIcons = [];
  for (const cmd of commands) {
    if (typeof cmd.icon === 'string' && !cmd.icon.startsWith('$(')) {
      commandIcons.push({ command: cmd.command, path: normalizeRelPath(cmd.icon) });
    } else if (cmd.icon && typeof cmd.icon === 'object') {
      for (const theme of Object.keys(cmd.icon).sort(cmp)) {
        commandIcons.push({ command: `${cmd.command}.${theme}`, path: normalizeRelPath(cmd.icon[theme]) });
      }
    }
  }
  const languageConfigurations = languages
    .filter((l) => l.configuration)
    .map((l) => ({ languageId: l.id, path: normalizeRelPath(l.configuration) }));
  const grammarPaths = grammars
    .filter((g) => g.path)
    .map((g) => ({ language: g.language, path: normalizeRelPath(g.path), scopeName: g.scopeName }));

  const declaredPathSet = new Set();
  const manifestAssetAuditEntries = [];
  const usedManifestLines = new Set();
  const addDeclared = (field, rawPath) => {
    if (!rawPath) return;
    const norm = normalizeRelPath(rawPath);
    declaredPathSet.add(norm);
    const lineNo = findLineForJsonString(rawPkgText, rawPath, usedManifestLines);
    manifestAssetAuditEntries.push({
      category: 'resourceRoots',
      detail: `${field} -> ${norm}`,
      directory: dir,
      file: 'package.json',
      line: lineNo,
      symbol: 'manifestAssetPath',
    });
  };

  if (pkg.main) addDeclared('main', pkg.main);
  if (pkg.icon) addDeclared('icon', pkg.icon);
  for (const vc of viewContainerIcons) {
    const rawIcon = (c.viewsContainers?.[vc.containerLocation] || []).find((x) => x.id === vc.containerId)?.icon;
    addDeclared(`viewsContainers.${vc.containerLocation}.${vc.containerId}.icon`, rawIcon || vc.path);
  }
  for (const ci of commandIcons) addDeclared(`commands.${ci.command}.icon`, ci.path);
  for (const lc of languageConfigurations) {
    const rawCfg = (c.languages || []).find((x) => x.id === lc.languageId)?.configuration;
    addDeclared(`languages.${lc.languageId}.configuration`, rawCfg || lc.path);
  }
  for (const gp of grammarPaths) {
    const rawGp = (c.grammars || []).find(
      (x) => x.language === gp.language && x.scopeName === gp.scopeName
    )?.path;
    addDeclared(`grammars.${gp.language || gp.scopeName}.path`, rawGp || gp.path);
  }

  const runtimeAssetPaths = allRepoFiles
    .filter(
      (f) =>
        f.startsWith(`${dir}/`) &&
        /^vscode-uni[^/]+\/(media|resources|syntaxes|bin|webview)\//.test(f)
    )
    .map((f) => f.slice(dir.length + 1))
    .sort(cmp);

  const grammarByLang = new Map();
  for (const g of grammars) {
    if (g.language) grammarByLang.set(g.language, g);
  }
  const languageAssociations = languages.map((l) => {
    const g = grammarByLang.get(l.id);
    return {
      configurationPath: l.configuration ? normalizeRelPath(l.configuration) : null,
      extensions: l.extensions,
      filenames: l.filenames,
      grammarPath: g?.path ? normalizeRelPath(g.path) : null,
      grammarScopeName: g?.scopeName ?? null,
      languageId: l.id,
      mimetypes: l.mimetypes,
    };
  });

  const customEditorAssociations = customEditors.map((ce) => ({
    filenamePatterns: ce.selector.map((s) => s.filenamePattern).filter(Boolean),
    priority: ce.priority,
    viewType: ce.viewType,
  }));

  const commandPrefixes = [...new Set(commands.map((x) => x.command.split('.')[0]))].sort(cmp);
  const configurationPrefixes = [...new Set(configuration.map((x) => x.key.split('.')[0]))].sort(cmp);
  const expectedDir = `vscode-${moduleId}`;

  return {
    manifestAssetAuditEntries,
    meta: {
      activationEvents: Array.isArray(pkg.activationEvents) ? [...pkg.activationEvents] : [],
      commandPrefixes,
      configurationPrefixes,
      contributionCounts: {
        commands: commands.length,
        configurationProperties: configuration.length,
        configurationSections: configSections.length,
        customEditors: customEditors.length,
        grammars: grammars.length,
        keybindings: keybindings.length,
        languages: languages.length,
        menuCommandItems: menuCommandItemCount,
        menuItems: menuItemCount,
        menuLocations: menuLocationCount,
        menuSubmenuItems: menuSubmenuItemCount,
        nestedConfigurationProperties: nestedConfigProps,
        submenus: submenus.length,
        viewContainers: viewContainerCount,
        viewContainersActivitybar: activitybarCount,
        viewContainersPanel: panelCount,
        viewLocations: viewLocationCount,
        views: viewCount,
      },
      contributions: {
        commands,
        configuration,
        customEditors,
        grammars,
        keybindings,
        languages,
        menus,
        submenus,
        viewContainers,
        views,
      },
      directory: dir,
      directoryMatchesModuleId: dir === expectedDir,
      displayName: pkg.displayName ?? '',
      engines: { vscode: pkg.engines?.vscode ?? null },
      extensionDependencies: Array.isArray(pkg.extensionDependencies) ? [...pkg.extensionDependencies] : [],
      extensionPack: Array.isArray(pkg.extensionPack) ? [...pkg.extensionPack] : [],
      icon: pkg.icon ? normalizeRelPath(pkg.icon) : null,
      legacyDirectoryAlias: dir !== expectedDir ? dir.replace(/^vscode-/, '') : null,
      legacyExtensionId,
      main: pkg.main ?? null,
      membership,
      moduleId,
      publisher,
      resources: {
        commandIcons,
        customEditorAssociations,
        declaredPaths: [...declaredPathSet].sort(cmp),
        grammarPaths,
        icon: pkg.icon ? normalizeRelPath(pkg.icon) : null,
        languageAssociations,
        languageConfigurations,
        main: pkg.main ? normalizeRelPath(pkg.main) : null,
        runtimeAssetPaths,
        viewContainerIcons,
      },
      version: pkg.version ?? '',
    },
  };
}

function collectStringConstants(content) {
  const map = new Map();
  const rx = /(?:const|readonly)\s+([A-Z0-9_]+)\s*=\s*['"`]([^'"`]+)['"`]/g;
  let m;
  while ((m = rx.exec(content)) !== null) {
    map.set(m[1], m[2]);
  }
  return map;
}

function resolveSecretKeyTemplate(content) {
  const templates = new Map();
  const fnRx = /function\s+(\w+)\s*\([^)]*\)[^{]*\{\s*return\s+`([^`]+)`/g;
  let m;
  while ((m = fnRx.exec(content)) !== null) {
    templates.set(m[1], m[2]);
  }
  return templates;
}

function auditRuntimeSources(srcBlobs, declaredCommandsByDir) {
  const getExtension = [];
  const draftsAndBackups = [];
  const workspaceState = [];
  const resourceRoots = [];
  const secretStorage = [];
  const undeclaredRuntimeCommands = [];
  const runtimeCommandAliases = [];
  const legacyExtensionIdAliasMap = new Map(); // legacyId -> Set<dir>

  // Collect secret key helper templates per extension dir
  const secretTemplatesByDir = new Map();
  for (const [repoPath, content] of srcBlobs.entries()) {
    const dir = repoPath.split('/')[0];
    if (!dir.startsWith('vscode-uni')) continue;
    const found = resolveSecretKeyTemplate(content);
    if (found.size > 0) {
      if (!secretTemplatesByDir.has(dir)) secretTemplatesByDir.set(dir, new Map());
      for (const [k, v] of found.entries()) secretTemplatesByDir.get(dir).set(k, v);
    }
  }

  for (const [repoPath, content] of [...srcBlobs.entries()].sort((a, b) => cmp(a[0], b[0]))) {
    const firstSlash = repoPath.indexOf('/');
    const topDir = repoPath.slice(0, firstSlash);
    const isExtensionFile = topDir.startsWith('vscode-uni');
    const directory = isExtensionFile ? topDir : repoPath.split('/').slice(0, 2).join('/');
    const relFile = isExtensionFile
      ? repoPath.slice(topDir.length + 1)
      : repoPath.split('/').slice(2).join('/');

    const lines = content.split('\n');
    const strConsts = collectStringConstants(content);
    const dirSecretTemplates = secretTemplatesByDir.get(directory) || new Map();

    // Detect dynamic command alias blocks (e.g., vscode-unimaterials registerDatasetAliases)
    if (isExtensionFile && content.includes("registerCommand('unidataset.' +")) {
      const aliasStartLine = lines.findIndex((l) => l.includes('function registerDatasetAliases')) + 1;
      const uncondRx = /context\.subscriptions\.push\(alias\('([^']+)',\s*'([^']+)'\)\)/g;
      let um;
      while ((um = uncondRx.exec(content)) !== null) {
        runtimeCommandAliases.push({
          aliasCommand: `unidataset.${um[1]}`,
          conditional: false,
          directory,
          file: relFile,
          guardExtensionId: null,
          line: aliasStartLine || 1,
          targetCommand: `unistorage.${um[2]}`,
        });
      }
      const listMatch = content.match(
        /for\s*\(\s*const\s+name\s+of\s*\[([\s\S]*?)\]\s*\)\s*aliases\.push\(alias\(name,\s*name\)\)/
      );
      if (listMatch) {
        const names = [...listMatch[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
        for (const n of names) {
          runtimeCommandAliases.push({
            aliasCommand: `unidataset.${n}`,
            conditional: true,
            directory,
            file: relFile,
            guardExtensionId: 'union.unidata',
            line: aliasStartLine || 1,
            targetCommand: `unistorage.${n}`,
          });
        }
      }
      const extraMatches = content.matchAll(/aliases\.push\(([^\n]+)\)/g);
      for (const extraMatch of extraMatches) {
        for (const am of extraMatch[1].matchAll(/alias\('([^']+)',\s*'([^']+)'\)/g)) {
          runtimeCommandAliases.push({
            aliasCommand: `unidataset.${am[1]}`,
            conditional: true,
            directory,
            file: relFile,
            guardExtensionId: 'union.unidata',
            line: aliasStartLine || 1,
            targetCommand: `unistorage.${am[2]}`,
          });
        }
      }
    }

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      if (isCommentOnlyLine(rawLine)) continue;
      const lineNo = i + 1;
      const snippet = sanitizeSnippet(rawLine);

      // Special shared-engine backup path audit in packages/*/src/**
      if (!isExtensionFile) {
        if (rawLine.includes('.unimap/type-editor-backups')) {
          draftsAndBackups.push({
            category: 'draftsAndBackups',
            detail: `.unimap/type-editor-backups | ${snippet}`,
            directory,
            file: relFile,
            line: lineNo,
            symbol: 'backupPath',
          });
        }
        continue;
      }

      // 1. getExtension calls
      const getExtRx = /\b(vscode\.extensions\.getExtension|getExtension)\s*\(([^)\n]+)\)/g;
      let gm;
      while ((gm = getExtRx.exec(rawLine)) !== null) {
        const callName = gm[1];
        const argExpr = gm[2].trim();
        // Skip function type annotations or parameter definitions like `getExtension: (id: string) => ...`
        if (/^\w+\s*:/.test(argExpr)) continue;
        const literalMatch = argExpr.match(/^['"`]([^'"`]+)['"`]$/);
        let targetDesc;
        if (literalMatch) {
          const targetId = literalMatch[1];
          targetDesc = `target=${targetId}`;
          if (targetId === 'union.unimaterials') {
            if (!legacyExtensionIdAliasMap.has(targetId)) {
              legacyExtensionIdAliasMap.set(targetId, new Set());
            }
            legacyExtensionIdAliasMap.get(targetId).add(directory);
          }
        } else if (rawLine.includes('isUniStorageInstalled')) {
          targetDesc = `target=${argExpr} (via isUniStorageInstalled: union.unistorage | union.unimaterials)`;
        } else {
          targetDesc = `target=${argExpr}`;
        }
        getExtension.push({
          category: 'getExtension',
          detail: `${targetDesc} | ${snippet}`,
          directory,
          file: relFile,
          line: lineNo,
          symbol: callName,
        });
      }

      // 2. SecretStorage calls
      const secretRx = /\.secrets\.(get|store|delete|onDidChange)\s*\(([^)\n]*)/g;
      let sm;
      while ((sm = secretRx.exec(rawLine)) !== null) {
        const op = sm[1];
        const argRaw = sm[2].trim();
        let resolvedTemplate = null;
        for (const [fnName, tmpl] of dirSecretTemplates.entries()) {
          if (argRaw.includes(`${fnName}(`)) {
            resolvedTemplate = tmpl;
            break;
          }
        }
        const detail = resolvedTemplate
          ? `keyTemplate=${resolvedTemplate} | ${snippet}`
          : snippet;
        secretStorage.push({
          category: 'secretStorage',
          detail,
          directory,
          file: relFile,
          line: lineNo,
          symbol: `secrets.${op}`,
        });
      }

      // 3. Workspace / Global State & ExtensionContext storageUri / globalStorageUri / Webview state
      const wsStateRx = /\b(workspaceState|globalState)\.(get|update|keys|setKeysForSync)\b/g;
      let wm;
      while ((wm = wsStateRx.exec(rawLine)) !== null) {
        const storeKind = wm[1];
        const method = wm[2];
        let resolvedKey = null;
        for (const [constName, constVal] of strConsts.entries()) {
          if (rawLine.includes(constName)) {
            resolvedKey = constVal;
            break;
          }
        }
        workspaceState.push({
          category: 'workspaceState',
          detail: resolvedKey ? `key=${resolvedKey} | ${snippet}` : snippet,
          directory,
          file: relFile,
          line: lineNo,
          symbol: `${storeKind}.${method}`,
        });
      }
      if (/\bcontext\.(workspaceState|globalState)\b/.test(rawLine) && !/\b(workspaceState|globalState)\.(get|update|keys|setKeysForSync)\b/.test(rawLine)) {
        const storeKind = rawLine.includes('context.workspaceState') ? 'workspaceState' : 'globalState';
        let resolvedKey = null;
        if (rawLine.includes('ExtensionStateRectCache') && strConsts.has('STORAGE_KEY')) {
          resolvedKey = strConsts.get('STORAGE_KEY');
        }
        workspaceState.push({
          category: 'workspaceState',
          detail: resolvedKey ? `key=${resolvedKey} | ${snippet}` : snippet,
          directory,
          file: relFile,
          line: lineNo,
          symbol: storeKind,
        });
      }
      if (content.includes('vscode.Memento')) {
        const memRx = /\b(?:this\.)?state\.(get|update|keys)\s*(?:<[^(\n]+>)?\s*\(/g;
        let mm;
        while ((mm = memRx.exec(rawLine)) !== null) {
          const method = mm[1];
          const lookAhead = `${rawLine}\n${lines[i + 1] || ''}`;
          let resolvedKey = null;
          for (const [constName, constVal] of strConsts.entries()) {
            if (lookAhead.includes(constName)) {
              resolvedKey = constVal;
              break;
            }
          }
          workspaceState.push({
            category: 'workspaceState',
            detail: resolvedKey ? `key=${resolvedKey} | ${snippet}` : snippet,
            directory,
            file: relFile,
            line: lineNo,
            symbol: `memento.${method}`,
          });
        }
      }
      if (/\b(?:context|this)\.(globalStorageUri|storageUri|globalStoragePath|storagePath)\b|\b(globalStorageUri|storageUri)\.fsPath\b/.test(rawLine)) {
        const m = rawLine.match(/\b(?:(?:context|this)\.)?(globalStorageUri|storageUri|globalStoragePath|storagePath)\b/);
        workspaceState.push({
          category: 'workspaceState',
          detail: snippet,
          directory,
          file: relFile,
          line: lineNo,
          symbol: m[1],
        });
      }
      if (/\bvscode\.(getState|setState)\s*\(/.test(rawLine)) {
        const m = rawLine.match(/\bvscode\.(getState|setState)\s*\(/);
        workspaceState.push({
          category: 'workspaceState',
          detail: snippet,
          directory,
          file: relFile,
          line: lineNo,
          symbol: `webview.${m[1]}`,
        });
      }

      // 4. Draft & Backup storage paths / files / keys
      if (rawLine.includes('.unimap/type-editor-backups')) {
        draftsAndBackups.push({
          category: 'draftsAndBackups',
          detail: `.unimap/type-editor-backups | ${snippet}`,
          directory,
          file: relFile,
          line: lineNo,
          symbol: 'backupPath',
        });
      }
      if (rawLine.includes("'recovery-v1'") || rawLine.includes('"recovery-v1"')) {
        draftsAndBackups.push({
          category: 'draftsAndBackups',
          detail: `dir=<globalStorageUri>/recovery-v1/<sha256(identity)>.json | ${snippet}`,
          directory,
          file: relFile,
          line: lineNo,
          symbol: 'draftDir',
        });
      }
      if (rawLine.includes("'type-drafts-v1'") || rawLine.includes('"type-drafts-v1"')) {
        draftsAndBackups.push({
          category: 'draftsAndBackups',
          detail: `dir=<globalStorageUri>/type-drafts-v1/<sha256([endpoint,workspace])>/<sha256(typeId)>.json | ${snippet}`,
          directory,
          file: relFile,
          line: lineNo,
          symbol: 'draftDir',
        });
      }
      if (/\bnew\s+LocalDraft\s*\(/.test(rawLine)) {
        draftsAndBackups.push({
          category: 'draftsAndBackups',
          detail: `key=JSON.stringify([kind, scope, file]) | ${snippet}`,
          directory,
          file: relFile,
          line: lineNo,
          symbol: 'draftKey',
        });
      }
      if (/\bdraftFactory\s*\(/.test(rawLine) && !/\bfunction\s+draftFactory\b/.test(rawLine)) {
        draftsAndBackups.push({
          category: 'draftsAndBackups',
          detail: `keyFactory | ${snippet}`,
          directory,
          file: relFile,
          line: lineNo,
          symbol: 'draftKey',
        });
      }
      if (/\bnew\s+TypeDrafts\s*\(/.test(rawLine)) {
        draftsAndBackups.push({
          category: 'draftsAndBackups',
          detail: `scope=[endpoint, workspace] | ${snippet}`,
          directory,
          file: relFile,
          line: lineNo,
          symbol: 'draftStore',
        });
      }
      if (/\bdraftRoot\s*=/.test(rawLine)) {
        draftsAndBackups.push({
          category: 'draftsAndBackups',
          detail: `root=context.globalStorageUri.fsPath | ${snippet}`,
          directory,
          file: relFile,
          line: lineNo,
          symbol: 'draftRoot',
        });
      }
      if (/\.unikeys-bak/.test(rawLine)) {
        draftsAndBackups.push({
          category: 'draftsAndBackups',
          detail: `file=<keybindings.json>.unikeys-bak | ${snippet}`,
          directory,
          file: relFile,
          line: lineNo,
          symbol: 'backupFile',
        });
      }
      if (/path\.join\([^)]*'\.unimap'\s*,\s*'(shortcuts|unikeys)\.json'\)/.test(rawLine)) {
        const m = rawLine.match(/'(shortcuts|unikeys)\.json'/);
        draftsAndBackups.push({
          category: 'draftsAndBackups',
          detail: `file=.unimap/${m[1]}.json | ${snippet}`,
          directory,
          file: relFile,
          line: lineNo,
          symbol: 'workspaceConfigPath',
        });
      }

      // 5. Resource roots (asWebviewUri, localResourceRoots, extensionUri, extensionPath)
      const resPatterns = [
        { symbol: 'asWebviewUri', rx: /\.asWebviewUri\s*\(/ },
        { symbol: 'localResourceRoots', rx: /\blocalResourceRoots\s*:/ },
        { symbol: 'extensionUri', rx: /\b(?:context|this)\.extensionUri\b/ },
        { symbol: 'extensionPath', rx: /\b(?:context|this)\.extensionPath\b|\bconst\s+extensionPath\s*=/ },
      ];
      for (const rp of resPatterns) {
        if (rp.rx.test(rawLine)) {
          resourceRoots.push({
            category: 'resourceRoots',
            detail: snippet,
            directory,
            file: relFile,
            line: lineNo,
            symbol: rp.symbol,
          });
        }
      }

      // 6. Undeclared runtime literal registerCommand calls
      const regRx = /\bregisterCommand\s*\(\s*['"`]([^'"`]+)['"`]/g;
      let rm;
      while ((rm = regRx.exec(rawLine)) !== null) {
        const cmdId = rm[1];
        const declared = declaredCommandsByDir.get(directory) || new Set();
        // Skip dynamic prefix concatenations like `'unidataset.' + legacy`
        if (cmdId.endsWith('.') && rawLine.includes(`'${cmdId}' +`)) continue;
        if (!declared.has(cmdId)) {
          undeclaredRuntimeCommands.push({
            command: cmdId,
            directory,
            file: relFile,
            line: lineNo,
          });
        }
      }
    }
  }

  runtimeCommandAliases.sort(
    (a, b) =>
      cmp(a.directory, b.directory) ||
      cmp(a.aliasCommand, b.aliasCommand) ||
      cmp(a.targetCommand, b.targetCommand)
  );
  undeclaredRuntimeCommands.sort(
    (a, b) => cmp(a.directory, b.directory) || cmp(a.command, b.command) || a.line - b.line
  );

  const legacyExtensionIdAliases = [...legacyExtensionIdAliasMap.entries()]
    .map(([legacyId, dirs]) => ({
      canonicalExtensionId: legacyId === 'union.unimaterials' ? 'union.unistorage' : null,
      legacyExtensionId: legacyId,
      queriedByDirectories: [...dirs].sort(cmp),
    }))
    .sort((a, b) => cmp(a.legacyExtensionId, b.legacyExtensionId));

  return {
    legacyExtensionIdAliases,
    runtimeCommandAliases,
    undeclaredRuntimeCommands,
    usageByCategory: {
      draftsAndBackups,
      getExtension,
      resourceRoots,
      secretStorage,
      workspaceState,
    },
  };
}

export function extractInventory(repoRoot = DEFAULT_REPO_ROOT, commit = LOCKED_COMMIT) {
  const resolvedSha = resolveCommit(repoRoot, commit);

  // List entire tree at locked commit
  const allRepoFiles = runGit(repoRoot, ['ls-tree', '-r', '--name-only', resolvedSha])
    .trim()
    .split('\n')
    .filter(Boolean);

  const topEntries = runGit(repoRoot, ['ls-tree', '--name-only', resolvedSha])
    .trim()
    .split('\n')
    .filter(Boolean);

  const vscodeDirs = topEntries.filter((d) => d.startsWith('vscode-uni')).sort(cmp);
  if (!vscodeDirs.includes('vscode-union')) {
    throw new InventoryError('SCHEMA_MISMATCH', `Commit ${resolvedSha} is missing vscode-union directory`);
  }

  const packageDirNames = runGit(repoRoot, ['ls-tree', '--name-only', resolvedSha, 'packages/'])
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((p) => p.replace(/^packages\//, ''))
    .sort(cmp);

  // Determine all blobs to read in one single git batch call
  const manifestPaths = vscodeDirs.map((d) => `${d}/package.json`);
  const extSourcePaths = allRepoFiles.filter(
    (f) =>
      /^vscode-uni[^/]+\/src\//.test(f) &&
      /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(f) &&
      !/\.(test|spec)\.(ts|tsx|js|jsx|mjs|cjs)$/.test(f) &&
      !/\/(__tests__|test|tests)\//.test(f)
  );
  let sharedEngineBackupPaths = [];
  try {
    const matched = runGit(repoRoot, [
      'grep',
      '-l',
      '-F',
      '.unimap/type-editor-backups',
      resolvedSha,
      '--',
      'packages/*/src/*',
    ]).trim();
    sharedEngineBackupPaths = matched
      .split('\n')
      .filter(Boolean)
      .map((line) => line.replace(/^[^:]+:/, ''))
      .filter((f) => /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(f) && !/\.(test|spec)\./.test(f))
      .sort(cmp);
  } catch {
    sharedEngineBackupPaths = [];
  }

  const allBlobPaths = [...manifestPaths, ...extSourcePaths, ...sharedEngineBackupPaths];
  const blobs = readGitBlobsBatch(repoRoot, resolvedSha, allBlobPaths);

  const unionPkgRaw = blobs.get('vscode-union/package.json');
  if (!unionPkgRaw) {
    throw new InventoryError('SCHEMA_MISMATCH', `Missing vscode-union/package.json at ${resolvedSha}`);
  }
  const unionPkg = JSON.parse(unionPkgRaw);
  const packSet = new Set(Array.isArray(unionPkg.extensionPack) ? unionPkg.extensionPack : []);

  const packages = [];
  const manifestAssetAuditEntries = [];
  const declaredCommandsByDir = new Map();

  for (const dir of vscodeDirs) {
    const raw = blobs.get(`${dir}/package.json`);
    if (!raw) {
      throw new InventoryError('SCHEMA_MISMATCH', `Missing ${dir}/package.json at ${resolvedSha}`);
    }
    const pkg = JSON.parse(raw);
    const extracted = extractManifestData(dir, raw, pkg, allRepoFiles, packSet);
    packages.push(extracted.meta);
    manifestAssetAuditEntries.push(...extracted.manifestAssetAuditEntries);
    declaredCommandsByDir.set(
      dir,
      new Set(extracted.meta.contributions.commands.map((x) => x.command))
    );
  }

  packages.sort((a, b) => cmp(a.moduleId, b.moduleId));

  const functionalPackages = packages.filter((p) => p.membership !== 'aggregator');
  const memberPackages = packages.filter((p) => p.membership === 'member');
  const standalonePackages = packages.filter((p) => p.membership === 'standalone');
  const aggregatorPackages = packages.filter((p) => p.membership === 'aggregator');

  // Aggregate contribution counts & duplicate detection across the 18 functional packages
  const actualCounts = {
    commands: 0,
    configurationProperties: 0,
    customEditors: 0,
    grammars: 0,
    keybindings: 0,
    languages: 0,
    menuItems: 0,
    viewContainers: 0,
    views: 0,
  };
  const aggregatorCounts = {
    commands: 0,
    configurationProperties: 0,
    customEditors: 0,
    grammars: 0,
    keybindings: 0,
    languages: 0,
    menuItems: 0,
    viewContainers: 0,
    views: 0,
  };

  let menuLocationsTotal = 0;
  let menuCommandItemsTotal = 0;
  let menuSubmenuItemsTotal = 0;
  let viewLocationsTotal = 0;
  let vcActivitybarTotal = 0;
  let vcPanelTotal = 0;
  let configSectionsTotal = 0;
  let nestedConfigPropsTotal = 0;
  let submenusTotal = 0;

  const commandMap = new Map();
  const viewMap = new Map();
  const viewContainerMap = new Map();
  const customEditorMap = new Map();
  const configPropMap = new Map();
  const languageMap = new Map();
  const grammarMap = new Map();
  const allDeclaredCommandSet = new Set();
  const extraSubmenus = [];

  for (const pkg of aggregatorPackages) {
    for (const cat of CONTRIBUTION_CATEGORIES) {
      aggregatorCounts[cat] += pkg.contributionCounts[cat];
    }
  }

  for (const pkg of functionalPackages) {
    for (const cat of CONTRIBUTION_CATEGORIES) {
      actualCounts[cat] += pkg.contributionCounts[cat];
    }
    menuLocationsTotal += pkg.contributionCounts.menuLocations;
    menuCommandItemsTotal += pkg.contributionCounts.menuCommandItems;
    menuSubmenuItemsTotal += pkg.contributionCounts.menuSubmenuItems;
    viewLocationsTotal += pkg.contributionCounts.viewLocations;
    vcActivitybarTotal += pkg.contributionCounts.viewContainersActivitybar;
    vcPanelTotal += pkg.contributionCounts.viewContainersPanel;
    configSectionsTotal += pkg.contributionCounts.configurationSections;
    nestedConfigPropsTotal += pkg.contributionCounts.nestedConfigurationProperties;
    submenusTotal += pkg.contributionCounts.submenus;

    const pushMap = (map, key, entry) => {
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(entry);
    };

    for (const cmd of pkg.contributions.commands) {
      allDeclaredCommandSet.add(cmd.command);
      pushMap(commandMap, cmd.command, { directory: pkg.directory, moduleId: pkg.moduleId });
    }
    for (const [containerId, arr] of Object.entries(pkg.contributions.views)) {
      for (const v of arr) {
        pushMap(viewMap, v.id, { containerId, directory: pkg.directory, moduleId: pkg.moduleId });
      }
    }
    for (const [loc, arr] of Object.entries(pkg.contributions.viewContainers)) {
      for (const vc of arr) {
        pushMap(viewContainerMap, `${loc}:${vc.id}`, {
          directory: pkg.directory,
          id: vc.id,
          location: loc,
          moduleId: pkg.moduleId,
        });
      }
    }
    for (const ce of pkg.contributions.customEditors) {
      pushMap(customEditorMap, ce.viewType, { directory: pkg.directory, moduleId: pkg.moduleId });
    }
    for (const cfg of pkg.contributions.configuration) {
      pushMap(configPropMap, cfg.key, { directory: pkg.directory, moduleId: pkg.moduleId });
    }
    for (const lang of pkg.contributions.languages) {
      pushMap(languageMap, lang.id, { directory: pkg.directory, moduleId: pkg.moduleId });
    }
    for (const g of pkg.contributions.grammars) {
      pushMap(grammarMap, g.scopeName, {
        directory: pkg.directory,
        language: g.language,
        moduleId: pkg.moduleId,
        path: g.path,
      });
    }
    for (const sm of pkg.contributions.submenus) {
      extraSubmenus.push({
        directory: pkg.directory,
        icon: sm.icon,
        id: sm.id,
        label: sm.label,
        moduleId: pkg.moduleId,
      });
    }
  }

  const collectDuplicates = (map, keyField) =>
    [...map.entries()]
      .filter(([, arr]) => arr.length > 1)
      .sort((a, b) => cmp(a[0], b[0]))
      .map(([k, entries]) => ({ [keyField]: k, entries }));

  const duplicates = {
    commands: collectDuplicates(commandMap, 'command'),
    configurationProperties: collectDuplicates(configPropMap, 'key'),
    customEditors: collectDuplicates(customEditorMap, 'viewType'),
    grammars: collectDuplicates(grammarMap, 'scopeName'),
    languages: collectDuplicates(languageMap, 'languageId'),
    viewContainers: collectDuplicates(viewContainerMap, 'containerKey'),
    views: collectDuplicates(viewMap, 'viewId'),
  };

  // Keybindings whose command is not declared in contributes.commands
  const keybindingsWithoutDeclaredCommand = [];
  for (const pkg of functionalPackages) {
    for (const kb of pkg.contributions.keybindings) {
      if (kb.command && !allDeclaredCommandSet.has(kb.command)) {
        keybindingsWithoutDeclaredCommand.push({
          command: kb.command,
          directory: pkg.directory,
          key: kb.key,
          moduleId: pkg.moduleId,
          when: kb.when,
        });
      }
    }
  }

  // Runtime source audit
  const srcBlobs = new Map();
  for (const p of [...extSourcePaths, ...sharedEngineBackupPaths]) {
    const content = blobs.get(p);
    if (content !== undefined) srcBlobs.set(p, content);
  }
  const runtimeAudit = auditRuntimeSources(srcBlobs, declaredCommandsByDir);

  const usageAuditLists = {
    draftsAndBackups: sortUsageEntries(runtimeAudit.usageByCategory.draftsAndBackups),
    getExtension: sortUsageEntries(runtimeAudit.usageByCategory.getExtension),
    resourceRoots: sortUsageEntries([
      ...runtimeAudit.usageByCategory.resourceRoots,
      ...manifestAssetAuditEntries,
    ]),
    secretStorage: sortUsageEntries(runtimeAudit.usageByCategory.secretStorage),
    workspaceState: sortUsageEntries(runtimeAudit.usageByCategory.workspaceState),
  };

  const usageSummary = {
    draftsAndBackups: usageAuditLists.draftsAndBackups.length,
    getExtension: usageAuditLists.getExtension.length,
    resourceRoots: usageAuditLists.resourceRoots.length,
    secretStorage: usageAuditLists.secretStorage.length,
    total: USAGE_CATEGORIES.reduce((acc, k) => acc + usageAuditLists[k].length, 0),
    workspaceState: usageAuditLists.workspaceState.length,
  };

  // Historical residual directories & namespace mismatches
  const historicalExtensionDirectories = functionalPackages
    .filter((p) => !p.directoryMatchesModuleId)
    .map((p) => ({
      directory: p.directory,
      legacyExtensionId: p.legacyExtensionId,
      legacyName: p.legacyDirectoryAlias,
      moduleId: p.moduleId,
    }))
    .sort((a, b) => cmp(a.directory, b.directory));

  const historicalPackageNameMap = {
    unicards: 'unianki',
    unidataset: 'unidata',
  };
  const historicalPackageDirectories = packageDirNames
    .filter((name) => Object.hasOwn(historicalPackageNameMap, name))
    .map((name) => ({
      canonicalModuleId: historicalPackageNameMap[name],
      directory: `packages/${name}`,
      legacyName: name,
    }));

  const namespaceMismatches = functionalPackages
    .filter((p) => {
      const hasNonMatchingCmd = p.commandPrefixes.some((pr) => pr !== p.moduleId);
      const hasNonMatchingCfg = p.configurationPrefixes.some((pr) => pr !== p.moduleId);
      return hasNonMatchingCmd || hasNonMatchingCfg;
    })
    .map((p) => ({
      commandPrefixes: p.commandPrefixes,
      configurationPrefixes: p.configurationPrefixes,
      directory: p.directory,
      legacyExtensionId: p.legacyExtensionId,
      moduleId: p.moduleId,
    }))
    .sort((a, b) => cmp(a.moduleId, b.moduleId));

  const uniqueCounts = {
    commands: commandMap.size,
    configurationProperties: configPropMap.size,
    configurationSections: configSectionsTotal,
    customEditors: customEditorMap.size,
    grammars: grammarMap.size,
    keybindings: actualCounts.keybindings,
    languages: languageMap.size,
    menuCommandItems: menuCommandItemsTotal,
    menuItems: actualCounts.menuItems,
    menuLocations: menuLocationsTotal,
    menuSubmenuItems: menuSubmenuItemsTotal,
    nestedConfigurationProperties: nestedConfigPropsTotal,
    submenus: submenusTotal,
    viewContainers: viewContainerMap.size,
    viewContainersByLocation: {
      activitybar: vcActivitybarTotal,
      panel: vcPanelTotal,
    },
    viewLocations: viewLocationsTotal,
    views: viewMap.size,
  };

  const countingRules = {
    commands: {
      countingRule: 'Sum of contributes.commands entries across 18 functional extensions',
      notes: `${commandMap.size} unique declared IDs (0 cross-package duplicates); plus ${runtimeAudit.runtimeCommandAliases.length} runtime unidataset.*->unistorage.* aliases in vscode-unimaterials and ${runtimeAudit.undeclaredRuntimeCommands.length} undeclared internal registerCommand calls`,
    },
    configurationProperties: {
      countingRule: 'Sum of keys in contributes.configuration[*].properties across 18 functional extensions',
      notes: `${configSectionsTotal} configuration sections, ${nestedConfigPropsTotal} nested sub-property objects, 0 duplicate property keys`,
    },
    customEditors: {
      countingRule: 'Sum of contributes.customEditors entries across 18 functional extensions',
      notes: `${customEditorMap.size} unique viewTypes (0 duplicates)`,
    },
    grammars: {
      countingRule: 'Sum of contributes.grammars entries across 18 functional extensions',
      notes: `${grammarMap.size} unique scopeNames; 1 shared scopeName (source.json.unitime bound to both unitime-issue and unitime-plan in vscode-unitime)`,
    },
    keybindings: {
      countingRule: 'Sum of contributes.keybindings entries across 18 functional extensions',
      notes: `${keybindingsWithoutDeclaredCommand.length} keybindings target internal/runtime-only or legacy commands (including unikeys._key, unikeys.cancel, unikeys.leader, unimap.saveSharedType)`,
    },
    languages: {
      countingRule: 'Sum of contributes.languages entries across 18 functional extensions',
      notes: `${languageMap.size} unique language IDs (0 duplicates)`,
    },
    menuItems: {
      countingRule: 'Sum of all entries across all contributes.menus[location] arrays in 18 functional extensions',
      notes: `${menuLocationsTotal} menu locations: ${menuCommandItemsTotal} command entries + ${menuSubmenuItemsTotal} submenu entry (unimap.exportSubmenu)`,
    },
    viewContainers: {
      countingRule: 'Sum of contributes.viewsContainers.activitybar + contributes.viewsContainers.panel across 18 functional extensions',
      notes: `${vcActivitybarTotal} activitybar + ${vcPanelTotal} panel containers (0 duplicates)`,
    },
    views: {
      countingRule: 'Sum of all entries across all contributes.views[containerId] arrays in 18 functional extensions',
      notes: `${viewMap.size} unique view IDs across ${viewLocationsTotal} view container locations (0 duplicates)`,
    },
  };

  const reconciliation = {};
  for (const cat of CONTRIBUTION_CATEGORIES) {
    reconciliation[cat] = {
      countingRule: countingRules[cat].countingRule,
      deltaFromReference: actualCounts[cat] - REFERENCE_CONTRIBUTION_COUNTS[cat],
      expected: REFERENCE_CONTRIBUTION_COUNTS[cat],
      notes: countingRules[cat].notes,
      raw: actualCounts[cat],
      unique: uniqueCounts[cat],
    };
  }

  const mappingTable = packages.map((p) => ({
    directory: p.directory,
    directoryMatchesModuleId: p.directoryMatchesModuleId,
    displayName: p.displayName,
    legacyDirectoryAlias: p.legacyDirectoryAlias,
    legacyExtensionId: p.legacyExtensionId,
    main: p.main,
    membership: p.membership,
    moduleId: p.moduleId,
    version: p.version,
  }));

  const resourcesSummary = {
    totalCustomEditorAssociations: packages.reduce(
      (acc, p) => acc + p.resources.customEditorAssociations.length,
      0
    ),
    totalDeclaredPaths: packages.reduce((acc, p) => acc + p.resources.declaredPaths.length, 0),
    totalLanguageAssociations: packages.reduce(
      (acc, p) => acc + p.resources.languageAssociations.length,
      0
    ),
    totalRuntimeAssetPaths: packages.reduce(
      (acc, p) => acc + p.resources.runtimeAssetPaths.length,
      0
    ),
  };

  const payload = {
    baseline: {
      aggregatorPackageCount: aggregatorPackages.length,
      commit: resolvedSha,
      functionalPackageCount: functionalPackages.length,
      memberPackageCount: memberPackages.length,
      standalonePackageCount: standalonePackages.length,
      tag: resolvedSha === LOCKED_COMMIT ? LOCKED_TAG : null,
      totalPackageCount: packages.length,
    },
    contributionsSummary: {
      actualCounts,
      aggregatorCounts,
      aliasesAndResiduals: {
        extraContributes: {
          submenus: extraSubmenus.sort((a, b) => cmp(a.id, b.id)),
        },
        historicalExtensionDirectories,
        historicalPackageDirectories,
        keybindingsWithoutDeclaredCommand,
        legacyExtensionIdAliases: runtimeAudit.legacyExtensionIdAliases,
        namespaceMismatches,
        runtimeCommandAliases: runtimeAudit.runtimeCommandAliases,
        undeclaredRuntimeCommands: runtimeAudit.undeclaredRuntimeCommands,
      },
      duplicates,
      reconciliation,
      referenceCounts: { ...REFERENCE_CONTRIBUTION_COUNTS },
      uniqueCounts,
    },
    mappingTable,
    packages,
    resourcesSummary,
    schemaVersion: SCHEMA_VERSION,
    usageAudit: {
      ...usageAuditLists,
      summary: usageSummary,
    },
  };

  const payloadSha256 = computePayloadSha256(payload);
  return canonicalizeValue({ ...payload, payloadSha256 });
}

function deepEqual(a, b) {
  return formatCanonicalJson(a) === formatCanonicalJson(b);
}

function findFirstDiffPath(expected, actual, prefix = '') {
  if (expected === actual) return null;
  if (
    expected === null ||
    actual === null ||
    typeof expected !== 'object' ||
    typeof actual !== 'object' ||
    Array.isArray(expected) !== Array.isArray(actual)
  ) {
    return prefix || '$';
  }
  if (Array.isArray(expected)) {
    const maxLen = Math.max(expected.length, actual.length);
    for (let i = 0; i < maxLen; i++) {
      if (i >= expected.length || i >= actual.length) return `${prefix}[${i}]`;
      const child = findFirstDiffPath(expected[i], actual[i], `${prefix}[${i}]`);
      if (child) return child;
    }
    return null;
  }
  const keys = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort(cmp);
  for (const key of keys) {
    const nextPrefix = prefix ? `${prefix}.${key}` : key;
    if (!Object.hasOwn(expected, key) || !Object.hasOwn(actual, key)) return nextPrefix;
    const child = findFirstDiffPath(expected[key], actual[key], nextPrefix);
    if (child) return child;
  }
  return null;
}

export function verifyInventory(expected, actual) {
  const errors = [];
  const push = (code, errPath, message, expVal, actVal) => {
    const entry = { code, message, path: errPath };
    if (expVal !== undefined) entry.expected = expVal;
    if (actVal !== undefined) entry.actual = actVal;
    errors.push(entry);
  };

  if (!expected || typeof expected !== 'object' || !Array.isArray(expected.packages)) {
    push('SCHEMA_MISMATCH', '$', 'Expected inventory object is malformed or missing packages array');
    return { errors, ok: false };
  }
  if (!actual || typeof actual !== 'object' || !Array.isArray(actual.packages)) {
    push('SCHEMA_MISMATCH', '$', 'Actual inventory object is malformed or missing packages array');
    return { errors, ok: false };
  }

  if (expected.schemaVersion !== actual.schemaVersion) {
    push(
      'SCHEMA_MISMATCH',
      'schemaVersion',
      `Schema version mismatch: expected ${expected.schemaVersion}, actual ${actual.schemaVersion}`,
      expected.schemaVersion,
      actual.schemaVersion
    );
  }

  if (expected.baseline?.commit !== actual.baseline?.commit) {
    push(
      'COMMIT_MISMATCH',
      'baseline.commit',
      `Baseline commit mismatch: expected ${expected.baseline?.commit}, actual ${actual.baseline?.commit}`,
      expected.baseline?.commit,
      actual.baseline?.commit
    );
  }

  // Verify expected internal payloadSha256 integrity and cross-check with actual
  const expectedSelfDigest = computePayloadSha256(expected);
  if (expected.payloadSha256 !== expectedSelfDigest) {
    push(
      'DIGEST_MISMATCH',
      'payloadSha256',
      `Frozen inventory payloadSha256 does not match its own payload (${expected.payloadSha256} !== ${expectedSelfDigest})`,
      expectedSelfDigest,
      expected.payloadSha256
    );
  } else if (expected.payloadSha256 !== actual.payloadSha256) {
    push(
      'DIGEST_MISMATCH',
      'payloadSha256',
      `Payload SHA-256 mismatch: frozen ${expected.payloadSha256}, extracted ${actual.payloadSha256}`,
      expected.payloadSha256,
      actual.payloadSha256
    );
  }

  // Compare packages by moduleId
  const expPkgMap = new Map(expected.packages.map((p) => [p.moduleId, p]));
  const actPkgMap = new Map(actual.packages.map((p) => [p.moduleId, p]));
  const allModuleIds = [...new Set([...expPkgMap.keys(), ...actPkgMap.keys()])].sort(cmp);

  for (const modId of allModuleIds) {
    const expPkg = expPkgMap.get(modId);
    const actPkg = actPkgMap.get(modId);
    if (!expPkg) {
      push('PACKAGE_MISSING', `packages.${modId}`, `Package "${modId}" missing from frozen inventory`, modId, null);
      continue;
    }
    if (!actPkg) {
      push('PACKAGE_EXTRA', `packages.${modId}`, `Unexpected extra package "${modId}" in frozen inventory`, null, modId);
      continue;
    }

    if (expPkg.legacyExtensionId !== actPkg.legacyExtensionId) {
      push(
        'LEGACY_EXTENSION_ID_MISMATCH',
        `packages.${modId}.legacyExtensionId`,
        `Legacy extension ID mismatch for "${modId}": frozen "${expPkg.legacyExtensionId}", actual "${actPkg.legacyExtensionId}"`,
        expPkg.legacyExtensionId,
        actPkg.legacyExtensionId
      );
    }
    if (expPkg.directory !== actPkg.directory) {
      push(
        'LEGACY_EXTENSION_ID_MISMATCH',
        `packages.${modId}.directory`,
        `Directory mismatch for "${modId}": frozen "${expPkg.directory}", actual "${actPkg.directory}"`,
        expPkg.directory,
        actPkg.directory
      );
    }
    if (expPkg.membership !== actPkg.membership) {
      push(
        'LEGACY_EXTENSION_ID_MISMATCH',
        `packages.${modId}.membership`,
        `Membership mismatch for "${modId}": frozen "${expPkg.membership}", actual "${actPkg.membership}"`,
        expPkg.membership,
        actPkg.membership
      );
    }

    for (const metaField of ['version', 'displayName', 'main', 'activationEvents', 'extensionPack', 'extensionDependencies']) {
      if (!deepEqual(expPkg[metaField], actPkg[metaField])) {
        push(
          'PACKAGE_METADATA_MISMATCH',
          `packages.${modId}.${metaField}`,
          `Metadata field "${metaField}" mismatch for "${modId}"`
        );
      }
    }

    // Commands check (specific COMMAND_MISMATCH error code)
    const expCmds = expPkg.contributions?.commands || [];
    const actCmds = actPkg.contributions?.commands || [];
    if (!deepEqual(expCmds, actCmds)) {
      const expIds = new Set(expCmds.map((c) => c.command));
      const actIds = new Set(actCmds.map((c) => c.command));
      const missing = [...actIds].filter((id) => !expIds.has(id)).sort(cmp);
      const extra = [...expIds].filter((id) => !actIds.has(id)).sort(cmp);
      const diffPath = findFirstDiffPath(expCmds, actCmds, `packages.${modId}.contributions.commands`);
      push(
        'COMMAND_MISMATCH',
        diffPath || `packages.${modId}.contributions.commands`,
        `Commands mismatch for "${modId}" (missing: [${missing.join(', ')}], extra: [${extra.join(', ')}])`,
        { count: actCmds.length, missingFromFrozen: missing },
        { count: expCmds.length, extraInFrozen: extra }
      );
    }

    // Other contribution kinds
    const otherContribKeys = [
      'menus',
      'keybindings',
      'views',
      'viewContainers',
      'customEditors',
      'configuration',
      'languages',
      'grammars',
      'submenus',
    ];
    for (const cKey of otherContribKeys) {
      const expVal = expPkg.contributions?.[cKey];
      const actVal = actPkg.contributions?.[cKey];
      if (!deepEqual(expVal, actVal)) {
        const diffPath = findFirstDiffPath(expVal, actVal, `packages.${modId}.contributions.${cKey}`);
        push(
          'CONTRIBUTION_MISMATCH',
          diffPath || `packages.${modId}.contributions.${cKey}`,
          `Contribution "${cKey}" mismatch for "${modId}"`
        );
      }
    }

    // Resources check (specific RESOURCE_PATH_MISMATCH error code)
    if (!deepEqual(expPkg.resources, actPkg.resources)) {
      const diffPath = findFirstDiffPath(expPkg.resources, actPkg.resources, `packages.${modId}.resources`);
      push(
        'RESOURCE_PATH_MISMATCH',
        diffPath || `packages.${modId}.resources`,
        `Declared/runtime resources mismatch for "${modId}"`
      );
    }

    // Per-package counts check
    for (const cat of CONTRIBUTION_CATEGORIES) {
      if (expPkg.contributionCounts?.[cat] !== actPkg.contributionCounts?.[cat]) {
        push(
          'CONTRIBUTION_COUNT_MISMATCH',
          `packages.${modId}.contributionCounts.${cat}`,
          `Contribution count "${cat}" mismatch for "${modId}": frozen ${expPkg.contributionCounts?.[cat]}, actual ${actPkg.contributionCounts?.[cat]}`,
          actPkg.contributionCounts?.[cat],
          expPkg.contributionCounts?.[cat]
        );
      }
    }
  }

  // Global contribution counts
  for (const cat of CONTRIBUTION_CATEGORIES) {
    const expCnt = expected.contributionsSummary?.actualCounts?.[cat];
    const actCnt = actual.contributionsSummary?.actualCounts?.[cat];
    if (expCnt !== actCnt) {
      push(
        'CONTRIBUTION_COUNT_MISMATCH',
        `contributionsSummary.actualCounts.${cat}`,
        `Total count "${cat}" mismatch: frozen ${expCnt}, actual ${actCnt}`,
        actCnt,
        expCnt
      );
    }
  }

  // Aliases, residuals, and duplicates
  if (!deepEqual(expected.contributionsSummary?.duplicates, actual.contributionsSummary?.duplicates)) {
    const diffPath = findFirstDiffPath(
      expected.contributionsSummary?.duplicates,
      actual.contributionsSummary?.duplicates,
      'contributionsSummary.duplicates'
    );
    push('ALIASES_MISMATCH', diffPath || 'contributionsSummary.duplicates', 'Contribution duplicates mismatch');
  }
  if (
    !deepEqual(
      expected.contributionsSummary?.aliasesAndResiduals,
      actual.contributionsSummary?.aliasesAndResiduals
    )
  ) {
    const diffPath = findFirstDiffPath(
      expected.contributionsSummary?.aliasesAndResiduals,
      actual.contributionsSummary?.aliasesAndResiduals,
      'contributionsSummary.aliasesAndResiduals'
    );
    push(
      'ALIASES_MISMATCH',
      diffPath || 'contributionsSummary.aliasesAndResiduals',
      'Aliases and historical residuals mismatch'
    );
  }

  // Usage audit categories
  for (const uCat of USAGE_CATEGORIES) {
    const expList = expected.usageAudit?.[uCat];
    const actList = actual.usageAudit?.[uCat];
    if (!deepEqual(expList, actList)) {
      const diffPath = findFirstDiffPath(expList, actList, `usageAudit.${uCat}`);
      push(
        'USAGE_AUDIT_MISMATCH',
        diffPath || `usageAudit.${uCat}`,
        `Usage audit mismatch in category "${uCat}" (frozen ${expList?.length ?? 'missing'}, actual ${actList?.length ?? 'missing'})`,
        actList?.length,
        expList?.length
      );
    }
  }

  // Final canonical structural catch-all
  if (errors.length === 0 && !deepEqual(expected, actual)) {
    const diffPath = findFirstDiffPath(expected, actual, '');
    push('CANONICAL_MISMATCH', diffPath || '$', `Canonical inventory structure differs at ${diffPath || '$'}`);
  }

  return { errors, ok: errors.length === 0 };
}

function parseCliArgs(argv) {
  const opts = {
    check: false,
    commit: LOCKED_COMMIT,
    file: DEFAULT_INVENTORY_PATH,
    generate: false,
    json: false,
    repo: DEFAULT_REPO_ROOT,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--generate') opts.generate = true;
    else if (arg === '--check') opts.check = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--commit') {
      if (i + 1 >= argv.length) throw new InventoryError('CLI_USAGE', 'Missing value for --commit');
      opts.commit = argv[++i];
    } else if (arg === '--file') {
      if (i + 1 >= argv.length) throw new InventoryError('CLI_USAGE', 'Missing value for --file');
      opts.file = path.resolve(argv[++i]);
    } else if (arg === '--repo') {
      if (i + 1 >= argv.length) throw new InventoryError('CLI_USAGE', 'Missing value for --repo');
      opts.repo = path.resolve(argv[++i]);
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new InventoryError('CLI_USAGE', `Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function runCli(argv) {
  let opts;
  try {
    opts = parseCliArgs(argv);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    return 2;
  }

  if (opts.help || (!opts.generate && !opts.check)) {
    process.stdout.write(
      [
        'Usage: node scripts/platform/single-host/inventory.mjs [--generate | --check] [options]',
        '',
        'Options:',
        `  --generate         Extract inventory from git commit and write canonical JSON`,
        `  --check            Verify frozen inventory JSON against git commit`,
        `  --commit <sha>     Git commit/ref to inspect (default: ${LOCKED_COMMIT})`,
        `  --file <path>      Inventory JSON file path (default: scripts/platform/single-host/v2-inventory.json)`,
        `  --repo <path>      Git repository root (default: ${DEFAULT_REPO_ROOT})`,
        `  --json             Print machine-readable JSON output`,
      ].join('\n') + '\n'
    );
    return opts.help ? 0 : 2;
  }

  if (opts.generate && opts.check) {
    process.stderr.write('Specify either --generate or --check, not both.\n');
    return 2;
  }

  try {
    const actual = extractInventory(opts.repo, opts.commit);
    const canonical = formatCanonicalJson(actual);

    if (opts.generate) {
      fs.mkdirSync(path.dirname(opts.file), { recursive: true });
      fs.writeFileSync(opts.file, canonical, 'utf8');
      const report = {
        action: 'generate',
        commit: actual.baseline.commit,
        file: opts.file,
        ok: true,
        payloadSha256: actual.payloadSha256,
      };
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        process.stdout.write(
          `Generated ${opts.file} from ${actual.baseline.commit} (sha256: ${actual.payloadSha256})\n`
        );
      }
      return 0;
    }

    // --check mode
    if (!fs.existsSync(opts.file)) {
      throw new InventoryError('FILE_NOT_FOUND', `Frozen inventory file not found: ${opts.file}`);
    }
    const frozenText = fs.readFileSync(opts.file, 'utf8');
    let frozen;
    try {
      frozen = JSON.parse(frozenText);
    } catch (err) {
      throw new InventoryError('INVALID_JSON', `Failed to parse ${opts.file}: ${err.message}`);
    }

    const verification = verifyInventory(frozen, actual);
    const errors = [...verification.errors];
    if (verification.ok && frozenText !== canonical) {
      errors.push({
        code: 'CANONICAL_FORMAT_MISMATCH',
        message: 'Inventory file content matches semantically but is not canonically formatted',
        path: '$',
      });
    }

    const ok = errors.length === 0;
    const report = {
      action: 'check',
      commit: actual.baseline.commit,
      counts: actual.contributionsSummary.actualCounts,
      errors,
      file: opts.file,
      ok,
      payloadSha256: actual.payloadSha256,
      usageSummary: actual.usageAudit.summary,
    };

    if (opts.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else if (ok) {
      process.stdout.write(
        `OK: ${opts.file} matches locked commit ${actual.baseline.commit} (sha256: ${actual.payloadSha256})\n`
      );
    } else {
      process.stderr.write(`FAILED: ${errors.length} verification error(s) for ${opts.file}:\n`);
      for (const e of errors) {
        process.stderr.write(`  [${e.code}] ${e.path}: ${e.message}\n`);
      }
    }
    return ok ? 0 : 1;
  } catch (err) {
    const code = err instanceof InventoryError ? err.code : 'UNEXPECTED_ERROR';
    const report = {
      action: opts.generate ? 'generate' : 'check',
      code,
      commit: opts.commit,
      error: err?.message || String(err),
      file: opts.file,
      ok: false,
    };
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stderr.write(`ERROR [${code}]: ${report.error}\n`);
    }
    return 2;
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  process.exitCode = runCli(process.argv.slice(2));
}
