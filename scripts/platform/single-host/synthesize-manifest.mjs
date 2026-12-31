#!/usr/bin/env node
/**
 * Build-time native VS Code contribution synthesizer and validator for `union.union`.
 *
 * Synthesizes a single `union.union` package manifest from the 18 functional module
 * manifests (`vscode-uni*`, excluding `vscode-union`) and reconciles against the frozen
 * v2.0.0 baseline inventory (`v2-inventory.json`).
 *
 * Zero external dependencies (pure Node 24 ESM).
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { retiredCommand } from './retired-commands.mjs';

import {
  DEFAULT_INVENTORY_PATH,
  DEFAULT_REPO_ROOT,
  formatCanonicalJson,
} from './inventory.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_OUTPUT_DIR = path.join(DEFAULT_REPO_ROOT, 'vscode-union', 'dist');
export const DEFAULT_MANIFEST_OUT = path.join(DEFAULT_OUTPUT_DIR, 'package.single-host.json');
export const DEFAULT_REPORT_OUT = path.join(DEFAULT_OUTPUT_DIR, 'manifest-report.json');

export const BUILTIN_VSCODE_VIEW_CONTAINERS = new Set(['explorer', 'scm', 'debug', 'test']);
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MODIFIER_ORDER = ['ctrl', 'cmd', 'alt', 'shift', 'meta', 'win'];
const NLS_TOKEN_RX = /%([^%\s][^%]*)%/g;
const CODICON_RX = /^\$\([^)]+\)$/;
const VSCODE_BUILTIN_EDITOR_COMMANDS = new Set(['type']);

// Single-host features are separate from the frozen standalone manifests. Feed
// them through the same ownership, activation, validation and menu pipeline.
const UNIMAP_STORAGE_COMMANDS = [
  { command: 'unimap.selectStorageView', title: 'UniMap: 选择 UniStorage 逻辑视图', icon: '$(list-tree)' },
  { command: 'unimap.restoreStorageRef', title: 'UniMap: 恢复已移出的引用' },
];
const UNIMAP_STORAGE_MENUS = {
  'view/title': [
    { command: 'unimap.selectStorageView', when: 'view == unimap.maps', group: 'navigation@0' },
  ],
  'view/item/context': [
    {
      command: 'unimap.selectStorageView',
      when: 'view == unistorage.nav && !union.module.unistorage.disabled && ' +
        '(viewItem == unistorage.baseView.custom || viewItem == unistorage.baseView.builtin)',
      group: 'inline',
    },
  ],
};
const LOGICAL_MAP_ACTIONS = new Map([
  ['unimap.deleteMap', { title: '从导图目录移除引用…', icon: '$(remove)' }],
  ['unimap.deleteFolder', { title: '移除空的逻辑文件夹…', icon: '$(remove)' }],
  ['unimap.renameMap', { title: '修改引用的显示名称…' }],
  ['unimap.renameFolder', { title: '修改文件夹的显示名称…' }],
  ['unimap.selectForMove', { title: '标记为逻辑移动源' }],
  ['unimap.moveToTargetFolder', { title: '在逻辑视图中移动到此处' }],
  ['unimap.cancelMove', { title: 'UniMap: 取消逻辑移动标记' }],
]);
const ORIGINAL_MAP_ACTIONS = new Set([
  'unimap.duplicateMap',
  'unimap.convertMapToFolder', 'unimap.convertFolderToMap', 'unimap.importMap',
]);

const DATASET_TREE = 'view == unistorage.datasets';
const DATASET_FOLDER = DATASET_TREE + ' && viewItem == unistorage.logicalFolder';
const DATASET_ENTRY = DATASET_TREE + ' && (viewItem == unistorage.logicalFolder || ' +
  'viewItem == unistorage.logicalTable || viewItem == unistorage.logicalGraph)';
const DATASET_FOCUS = 'focusedView == unistorage.datasets && !inputFocus';
const DATASET_ACTIONS = [
  { command: 'unistorage.newLogicalFolder', title: 'UniStorage: 新建逻辑文件夹', icon: '$(new-folder)' },
  { command: 'unistorage.renameLogicalEntry', title: 'UniStorage: 修改显示名称…', icon: '$(edit)' },
  { command: 'unistorage.selectLogicalMove', title: 'UniStorage: 标记为逻辑移动源', icon: '$(cut)' },
  { command: 'unistorage.moveLogicalHere', title: 'UniStorage: 在逻辑视图中移动到此处', icon: '$(clippy)' },
  { command: 'unistorage.cancelLogicalMove', title: 'UniStorage: 取消逻辑移动', icon: '$(close)' },
  { command: 'unistorage.removeLogicalEntry', title: 'UniStorage: 从逻辑视图移除…', icon: '$(remove)' },
  { command: 'unistorage.restoreLogicalEntry', title: 'UniStorage: 恢复已移出的表格或图谱…', icon: '$(discard)' },
];

const SINGLE_HOST_ADDITIONS = new Map([
  ['unimcp', {
    commands: [{ command: 'unimcp.copyStdioConfig', title: 'UniMCP: 复制 VS Code MCP 配置', icon: '$(copy)' }],
    menus: {},
    keybindings: [],
  }],
  ['unimap', { commands: UNIMAP_STORAGE_COMMANDS, menus: UNIMAP_STORAGE_MENUS, keybindings: [] }],
  ['unistorage', {
    commands: [
      { command: 'unistorage.selectDatasetView', title: 'UniStorage: 选择数据表与图谱的逻辑视图', icon: '$(database)' },
      { command: 'unistorage.openLogicalDataset', title: 'UniStorage: 打开逻辑视图中的表格或图谱' },
      ...DATASET_ACTIONS,
    ],
    menus: {
      commandPalette: [{ command: 'unistorage.openLogicalDataset', when: 'false' }],
      'view/title': [
        { command: 'unistorage.selectDatasetView', when: DATASET_TREE, group: 'navigation@0' },
        { command: 'unistorage.newLogicalFolder', when: DATASET_TREE, group: 'navigation@1' },
        { command: 'unistorage.cancelLogicalMove', when: DATASET_TREE, group: 'navigation@2' },
        { command: 'unistorage.restoreLogicalEntry', when: DATASET_TREE, group: '1_logical@1' },
      ],
      'view/item/context': [
        {
          command: 'unistorage.selectDatasetView',
          when: 'view == unistorage.nav && (viewItem == unistorage.baseView.custom || viewItem == unistorage.baseView.builtin)',
          group: 'inline@0',
        },
        { command: 'unistorage.openDynamics', when: DATASET_TREE + ' && viewItem == unistorage.logicalGraph && unistorage.datasetViewActive', group: 'inline@1' },
        { command: 'unistorage.newLogicalFolder', when: DATASET_FOLDER, group: '1_logical@1' },
        { command: 'unistorage.renameLogicalEntry', when: DATASET_ENTRY, group: '1_logical@2' },
        { command: 'unistorage.selectLogicalMove', when: DATASET_ENTRY, group: '2_move@1' },
        { command: 'unistorage.moveLogicalHere', when: DATASET_FOLDER, group: '2_move@2' },
        { command: 'unistorage.cancelLogicalMove', when: DATASET_ENTRY, group: '2_move@3' },
        { command: 'unistorage.removeLogicalEntry', when: DATASET_ENTRY, group: '3_remove@1' },
      ],
    },
    keybindings: [
      { command: 'unistorage.selectLogicalMove', key: 'ctrl+x', mac: 'cmd+x', when: DATASET_FOCUS },
      { command: 'unistorage.moveLogicalHere', key: 'ctrl+v', mac: 'cmd+v', when: DATASET_FOCUS },
      { command: 'unistorage.cancelLogicalMove', key: 'escape', when: DATASET_FOCUS },
    ],
  }],
]);

function withSingleHostAdditions(contributions, moduleId) {
  const extra = SINGLE_HOST_ADDITIONS.get(moduleId);
  if (!extra) return contributions;
  const commands = Array.isArray(contributions.commands) ? contributions.commands : [];
  const menus = { ...contributions.menus };
  for (const [location, items] of Object.entries(extra.menus)) {
    menus[location] = [...(Array.isArray(menus[location]) ? menus[location] : []), ...items];
  }
  return {
    ...contributions,
    commands: [
      ...commands.map(cmd => moduleId === 'unimap' && LOGICAL_MAP_ACTIONS.has(cmd?.command)
        ? { ...cmd, ...LOGICAL_MAP_ACTIONS.get(cmd.command) } : cmd),
      ...extra.commands,
    ],
    menus,
    keybindings: [...(Array.isArray(contributions.keybindings) ? contributions.keybindings : []), ...extra.keybindings],
  };
}

function isReservedVscodeBuiltinCommand(commandId) {
  if (typeof commandId !== 'string' || !commandId) return false;
  return (
    VSCODE_BUILTIN_EDITOR_COMMANDS.has(commandId) ||
    commandId.startsWith('default:') ||
    commandId.startsWith('vscode.')
  );
}

export class ManifestSynthesisError extends Error {
  constructor(code, message, { moduleId = null, path: errPath = '$', details = undefined, errors = undefined } = {}) {
    super(message);
    this.name = 'ManifestSynthesisError';
    this.code = code;
    this.moduleId = moduleId;
    this.path = errPath;
    if (details !== undefined) this.details = details;
    if (errors !== undefined) this.errors = errors;
  }
}

export function getModuleDisabledContextKey(moduleId) {
  return `union.module.${moduleId}.disabled`;
}

function cmp(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function scanForForbiddenKeys(value, basePath, moduleId, errors) {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      scanForForbiddenKeys(value[i], `${basePath}[${i}]`, moduleId, errors);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string' || FORBIDDEN_OBJECT_KEYS.has(key)) {
        errors.push({
          code: 'FORBIDDEN_KEY',
          message: `Forbidden object key "${String(key)}" detected`,
          moduleId,
          path: `${basePath}.${String(key)}`,
        });
        continue;
      }
      scanForForbiddenKeys(value[key], `${basePath}.${key}`, moduleId, errors);
    }
  }
}

function validateWhenSyntax(whenStr, errPath, moduleId, errors) {
  if (whenStr === undefined || whenStr === null) return;
  if (typeof whenStr !== 'string') {
    errors.push({
      code: 'INVALID_WHEN_CLAUSE',
      message: 'when clause must be a string',
      moduleId,
      path: errPath,
    });
    return;
  }
  const trimmed = whenStr.trim();
  if (!trimmed) {
    errors.push({
      code: 'INVALID_WHEN_CLAUSE',
      message: 'when clause must not be empty whitespace',
      moduleId,
      path: errPath,
    });
    return;
  }
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth < 0) {
          errors.push({
            code: 'INVALID_WHEN_CLAUSE',
            message: `Unbalanced parentheses in when clause: ${trimmed}`,
            moduleId,
            path: errPath,
          });
          return;
        }
      }
    }
  }
  if (depth !== 0 || inSingle || inDouble) {
    errors.push({
      code: 'INVALID_WHEN_CLAUSE',
      message: `Unterminated parentheses or quotes in when clause: ${trimmed}`,
      moduleId,
      path: errPath,
    });
    return;
  }
  if (/^(?:&&|\|\|)|(?:&&|\|\|)$|(?:&&|\|\|)\s*(?:&&|\|\|)/.test(trimmed)) {
    errors.push({
      code: 'INVALID_WHEN_CLAUSE',
      message: `Malformed logical operator in when clause: ${trimmed}`,
      moduleId,
      path: errPath,
    });
  }
}

export function composeWhenClause(originalWhen, moduleId) {
  const gate = `!${getModuleDisabledContextKey(moduleId)}`;
  if (originalWhen === undefined || originalWhen === null || String(originalWhen).trim() === '') {
    return gate;
  }
  const trimmed = String(originalWhen).trim();
  if (trimmed === 'false') {
    return 'false';
  }
  if (trimmed.includes('||')) {
    return `${gate} && (${trimmed})`;
  }
  return `${gate} && ${trimmed}`;
}

function commandWhenClause(originalWhen, moduleId, command, location) {
  const when = composeWhenClause(originalWhen, moduleId);
  if (when === 'false') return when;
  if (moduleId === 'unistorage') {
    if (DATASET_ACTIONS.some(action => action.command === command)) {
      const moving = command === 'unistorage.moveLogicalHere' || command === 'unistorage.cancelLogicalMove';
      return when + ' && unistorage.datasetViewActive' + (moving ? ' && unistorage.hasLogicalMoveSource' : '');
    }
    if (location === 'view/title' && (command === 'unistorage.newDataset' || command === 'unistorage.syncDbFiles')) {
      return when + ' && !unistorage.datasetViewActive';
    }
  }
  if (moduleId !== 'unimap') return when;
  if (LOGICAL_MAP_ACTIONS.has(command) || command === 'unimap.restoreStorageRef') {
    return `${when} && unimap.storageViewActive`;
  }
  if (ORIGINAL_MAP_ACTIONS.has(command)) return `${when} && !unimap.storageViewActive`;
  return when;
}

export function normalizeWhenForConflict(rawWhen) {
  if (typeof rawWhen !== 'string' || !rawWhen.trim()) return '';
  const trimmed = rawWhen.trim();
  // Canonicalize commutative top-level `&&` clauses when no `||` or parentheses are present
  if (!trimmed.includes('||') && !trimmed.includes('(') && !trimmed.includes(')')) {
    return trimmed
      .split('&&')
      .map((part) => part.trim())
      .filter(Boolean)
      .sort(cmp)
      .join(' && ');
  }
  return trimmed.replace(/\s+/g, ' ');
}

export function normalizeKeyChord(rawKey) {
  if (typeof rawKey !== 'string') return '';
  return rawKey
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((chord) => {
      const parts = chord.split('+').filter(Boolean);
      const mods = [];
      const keys = [];
      for (const p of parts) {
        if (MODIFIER_ORDER.includes(p)) mods.push(p);
        else keys.push(p);
      }
      mods.sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b));
      return [...mods, ...keys].join('+');
    })
    .join(' ');
}

/**
 * Normalize, confine, verify existence, and rewrite a module-scoped asset path.
 * Prevents path traversal (`..`), backslashes, absolute paths, protocol schemes,
 * cross-directory references into sibling modules, and missing/empty assets.
 */
export function normalizeAndConfineModuleAssetPath({
  rawPath,
  moduleDirAbs,
  moduleDirName,
  moduleId,
  fieldPath,
  knownModuleDirs = [],
  allowCodicon = false,
  preserveDotSlash = false,
}) {
  if (typeof rawPath !== 'string') {
    throw new ManifestSynthesisError('INVALID_RESOURCE_PATH', `Asset path at ${fieldPath} must be a string`, {
      moduleId,
      path: fieldPath,
    });
  }
  if (allowCodicon && CODICON_RX.test(rawPath.trim())) {
    return { isCodicon: true, targetPath: rawPath.trim() };
  }
  if (rawPath.length === 0 || rawPath !== rawPath.trim() || /[\x00-\x1f\x7f]/.test(rawPath)) {
    throw new ManifestSynthesisError(
      'INVALID_RESOURCE_PATH',
      `Asset path "${rawPath}" contains empty/whitespace padding or control characters`,
      { moduleId, path: fieldPath }
    );
  }
  if (rawPath.includes('\\')) {
    throw new ManifestSynthesisError(
      'INVALID_RESOURCE_PATH',
      `Asset path "${rawPath}" must use POSIX forward slashes`,
      { moduleId, path: fieldPath }
    );
  }
  if (rawPath.startsWith('/') || path.isAbsolute(rawPath) || /^[a-zA-Z]:/.test(rawPath) || rawPath.includes(':')) {
    throw new ManifestSynthesisError(
      'CROSS_DIRECTORY_REFERENCE',
      `Asset path "${rawPath}" must not be absolute or include a protocol/drive prefix`,
      { moduleId, path: fieldPath }
    );
  }

  const withoutDotSlash = rawPath.startsWith('./') ? rawPath.slice(2) : rawPath;
  const rawSegments = withoutDotSlash.split('/');
  for (const seg of rawSegments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new ManifestSynthesisError(
        'CROSS_DIRECTORY_REFERENCE',
        `Asset path "${rawPath}" contains forbidden segment "${seg}" (traversal/dot segment)`,
        { moduleId, path: fieldPath }
      );
    }
    if (knownModuleDirs.includes(seg) && seg !== moduleDirName) {
      throw new ManifestSynthesisError(
        'CROSS_DIRECTORY_REFERENCE',
        `Asset path "${rawPath}" references sibling module directory "${seg}"`,
        { moduleId, path: fieldPath }
      );
    }
  }

  const normalizedRel = path.posix.normalize(rawSegments.join('/'));
  if (!normalizedRel || normalizedRel === '.' || normalizedRel === '..' || normalizedRel.startsWith('../')) {
    throw new ManifestSynthesisError(
      'CROSS_DIRECTORY_REFERENCE',
      `Asset path "${rawPath}" escapes module root`,
      { moduleId, path: fieldPath }
    );
  }

  const rootAbs = path.resolve(moduleDirAbs);
  const candidateAbs = path.resolve(rootAbs, ...normalizedRel.split('/'));
  const relFromRoot = path.relative(rootAbs, candidateAbs);
  if (!relFromRoot || relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
    throw new ManifestSynthesisError(
      'CROSS_DIRECTORY_REFERENCE',
      `Resolved asset path "${candidateAbs}" escapes module directory "${rootAbs}"`,
      { moduleId, path: fieldPath }
    );
  }

  if (!fs.existsSync(candidateAbs)) {
    throw new ManifestSynthesisError(
      'MISSING_ASSET',
      `Referenced asset "${rawPath}" does not exist at ${candidateAbs}`,
      { moduleId, path: fieldPath }
    );
  }

  const lstat = fs.lstatSync(candidateAbs);
  const rootReal = fs.realpathSync(rootAbs);
  const targetReal = fs.realpathSync(candidateAbs);
  const realRel = path.relative(rootReal, targetReal);
  if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
    throw new ManifestSynthesisError(
      'CROSS_DIRECTORY_REFERENCE',
      `Asset symlink "${rawPath}" resolves outside module directory (${targetReal})`,
      { moduleId, path: fieldPath }
    );
  }
  if (lstat.isSymbolicLink()) {
    throw new ManifestSynthesisError(
      'CROSS_DIRECTORY_REFERENCE',
      `Asset "${rawPath}" must be a regular file, not a symlink`,
      { moduleId, path: fieldPath }
    );
  }
  const stat = fs.statSync(candidateAbs);
  if (!stat.isFile() || stat.size <= 0) {
    throw new ManifestSynthesisError(
      'MISSING_ASSET',
      `Referenced asset "${rawPath}" is not a non-empty regular file`,
      { moduleId, path: fieldPath }
    );
  }

  const rewrittenBase = `modules/${moduleId}/${normalizedRel}`;
  const targetRelPath = preserveDotSlash ? `./${rewrittenBase}` : rewrittenBase;

  return {
    bytes: stat.size,
    isCodicon: false,
    normalizedRel,
    sha256: createHash('sha256').update(fs.readFileSync(candidateAbs)).digest('hex'),
    sourceAbsPath: candidateAbs,
    targetRelPath,
    canonicalTargetRelPath: rewrittenBase,
  };
}

function loadModuleNlsBundles(moduleDirAbs, moduleId, errors) {
  const entries = fs.existsSync(moduleDirAbs) ? fs.readdirSync(moduleDirAbs) : [];
  const nlsFiles = entries.filter((f) => /^package\.nls(?:\.[a-zA-Z0-9-]+)?\.json$/.test(f)).sort(cmp);
  const bundles = {};
  for (const fileName of nlsFiles) {
    const full = path.join(moduleDirAbs, fileName);
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
    } catch (err) {
      errors.push({
        code: 'INVALID_NLS_JSON',
        message: `Failed to parse ${fileName}: ${err.message}`,
        moduleId,
        path: fileName,
      });
      continue;
    }
    if (!isPlainObject(parsed)) {
      errors.push({
        code: 'INVALID_NLS_JSON',
        message: `${fileName} must be a JSON object`,
        moduleId,
        path: fileName,
      });
      continue;
    }
    scanForForbiddenKeys(parsed, fileName, moduleId, errors);
    bundles[fileName] = parsed;
  }
  return bundles;
}

export function rewriteLocalizedString(value, moduleId, nlsDefaultBundle, fieldPath, errors) {
  if (typeof value !== 'string') return value;
  return value.replace(NLS_TOKEN_RX, (full, key) => {
    if (!nlsDefaultBundle || !Object.hasOwn(nlsDefaultBundle, key)) {
      errors.push({
        code: 'MISSING_LOCALIZATION_KEY',
        message: `Localization token "${full}" at ${fieldPath} is missing from package.nls.json`,
        moduleId,
        path: fieldPath,
      });
      return full;
    }
    return `%${moduleId}.${key}%`;
  });
}

function rewriteConfigurationProperties(propsObj, moduleId, nlsDefaultBundle, basePath, errors) {
  const out = {};
  for (const key of Object.keys(propsObj)) {
    const def = propsObj[key];
    if (!isPlainObject(def)) {
      out[key] = def;
      continue;
    }
    const copy = structuredClone(def);
    for (const strField of ['description', 'markdownDescription', 'deprecationMessage', 'markdownDeprecationMessage']) {
      if (typeof copy[strField] === 'string') {
        copy[strField] = rewriteLocalizedString(
          copy[strField],
          moduleId,
          nlsDefaultBundle,
          `${basePath}.${key}.${strField}`,
          errors
        );
      }
    }
    if (Array.isArray(copy.enumDescriptions)) {
      copy.enumDescriptions = copy.enumDescriptions.map((item, idx) =>
        rewriteLocalizedString(item, moduleId, nlsDefaultBundle, `${basePath}.${key}.enumDescriptions[${idx}]`, errors)
      );
    }
    if (Array.isArray(copy.markdownEnumDescriptions)) {
      copy.markdownEnumDescriptions = copy.markdownEnumDescriptions.map((item, idx) =>
        rewriteLocalizedString(
          item,
          moduleId,
          nlsDefaultBundle,
          `${basePath}.${key}.markdownEnumDescriptions[${idx}]`,
          errors
        )
      );
    }
    out[key] = copy;
  }
  return out;
}

function discoverWorkspaceExtensionDirs(repoRoot) {
  if (!fs.existsSync(repoRoot)) {
    throw new ManifestSynthesisError('REPO_NOT_FOUND', `Repository root not found: ${repoRoot}`, { path: repoRoot });
  }
  return fs
    .readdirSync(repoRoot, { withFileTypes: true })
    .filter((ent) => ent.isDirectory() && ent.name.startsWith('vscode-uni'))
    .map((ent) => ent.name)
    .sort(cmp);
}

function readJsonManifest(filePath, moduleIdHint, errors) {
  let rawText;
  try {
    rawText = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    errors.push({
      code: 'MANIFEST_READ_ERROR',
      message: `Unable to read ${filePath}: ${err.message}`,
      moduleId: moduleIdHint,
      path: filePath,
    });
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    errors.push({
      code: 'INVALID_MANIFEST_JSON',
      message: `Invalid JSON in ${filePath}: ${err.message}`,
      moduleId: moduleIdHint,
      path: filePath,
    });
    return null;
  }
  if (!isPlainObject(parsed)) {
    errors.push({
      code: 'INVALID_MANIFEST_JSON',
      message: `Manifest ${filePath} must be a JSON object`,
      moduleId: moduleIdHint,
      path: filePath,
    });
    return null;
  }
  scanForForbiddenKeys(parsed, 'package.json', moduleIdHint, errors);
  return parsed;
}

/**
 * Validate and synthesize the single `union.union` manifest without throwing on validation errors.
 */
export function validateAndSynthesizeManifest(options = {}) {
  const repoRoot = path.resolve(options.repoRoot || DEFAULT_REPO_ROOT);
  const mainEntrypoint = options.mainEntrypoint || './dist/extension.js';
  const errors = [];
  const warnings = [];

  let inventory = options.inventory;
  if (inventory === undefined) {
    const invPath = options.inventoryPath ? path.resolve(options.inventoryPath) : DEFAULT_INVENTORY_PATH;
    if (fs.existsSync(invPath)) {
      inventory = JSON.parse(fs.readFileSync(invPath, 'utf8'));
    } else {
      errors.push({
        code: 'INVENTORY_NOT_FOUND',
        message: `Baseline inventory file not found: ${invPath}`,
        moduleId: null,
        path: invPath,
      });
    }
  }

  const allVscodeDirs = discoverWorkspaceExtensionDirs(repoRoot);
  if (!allVscodeDirs.includes('vscode-union')) {
    errors.push({
      code: 'MISSING_AGGREGATOR',
      message: 'Repository is missing vscode-union aggregator directory',
      moduleId: 'union',
      path: 'vscode-union/package.json',
    });
  }
  const functionalDirs = allVscodeDirs.filter((d) => d !== 'vscode-union');
  const unionPkg = allVscodeDirs.includes('vscode-union')
    ? readJsonManifest(path.join(repoRoot, 'vscode-union', 'package.json'), 'union', errors)
    : null;

  // Build known runtime commands (for keybinding target verification)
  const knownRuntimeCommands = new Set(options.knownRuntimeCommands || []);
  if (inventory?.contributionsSummary?.aliasesAndResiduals) {
    const ar = inventory.contributionsSummary.aliasesAndResiduals;
    for (const u of ar.undeclaredRuntimeCommands || []) knownRuntimeCommands.add(u.command);
    for (const a of ar.runtimeCommandAliases || []) knownRuntimeCommands.add(a.aliasCommand);
    for (const k of ar.keybindingsWithoutDeclaredCommand || []) knownRuntimeCommands.add(k.command);
  }

  // Load functional module manifests
  const loadedModules = [];
  const seenModuleIds = new Map();
  for (const dirName of functionalDirs) {
    const moduleDirAbs = path.join(repoRoot, dirName);
    const pkgPath = path.join(moduleDirAbs, 'package.json');
    const pkg = readJsonManifest(pkgPath, dirName, errors);
    if (!pkg) continue;

    const moduleId = pkg.name;
    if (typeof moduleId !== 'string' || !/^[a-z][a-z0-9-]*$/.test(moduleId)) {
      errors.push({
        code: 'INVALID_MODULE_ID',
        message: `Invalid module name "${moduleId}" in ${dirName}/package.json`,
        moduleId: String(moduleId || dirName),
        path: `${dirName}/package.json#name`,
      });
      continue;
    }
    if (seenModuleIds.has(moduleId)) {
      errors.push({
        code: 'DUPLICATE_MODULE_ID',
        message: `Duplicate moduleId "${moduleId}" in ${dirName} and ${seenModuleIds.get(moduleId)}`,
        moduleId,
        path: `${dirName}/package.json#name`,
      });
      continue;
    }
    seenModuleIds.set(moduleId, dirName);

    const nlsBundles = loadModuleNlsBundles(moduleDirAbs, moduleId, errors);
    loadedModules.push({
      dirName,
      moduleDirAbs,
      moduleId,
      nlsBundles,
      pkg,
    });
  }

  loadedModules.sort((a, b) => cmp(a.moduleId, b.moduleId));

  if (loadedModules.length === 0) {
    errors.push({
      code: 'NO_MODULES_FOUND',
      message: `No functional vscode-uni* module manifests found under ${repoRoot}`,
      moduleId: null,
      path: repoRoot,
    });
  }

  // Verify module set against inventory if provided
  const inventoryPkgByModule = new Map();
  if (inventory && Array.isArray(inventory.packages)) {
    for (const invPkg of inventory.packages) {
      if (invPkg.membership !== 'aggregator') {
        inventoryPkgByModule.set(invPkg.moduleId, invPkg);
      }
    }
    for (const [modId, invPkg] of inventoryPkgByModule.entries()) {
      const found = loadedModules.find((m) => m.moduleId === modId);
      if (!found) {
        errors.push({
          code: 'MISSING_INVENTORY_MODULE',
          message: `Inventory module "${modId}" (${invPkg.directory}) is missing from workspace`,
          moduleId: modId,
          path: invPkg.directory,
        });
      } else if (found.dirName !== invPkg.directory) {
        errors.push({
          code: 'MODULE_DIRECTORY_MISMATCH',
          message: `Module "${modId}" expected at "${invPkg.directory}", found at "${found.dirName}"`,
          moduleId: modId,
          path: found.dirName,
        });
      }
    }
    for (const mod of loadedModules) {
      if (!inventoryPkgByModule.has(mod.moduleId)) {
        errors.push({
          code: 'UNEXPECTED_MODULE',
          message: `Workspace module "${mod.moduleId}" (${mod.dirName}) is not present in baseline inventory`,
          moduleId: mod.moduleId,
          path: mod.dirName,
        });
      }
    }
  }

  // Validate vscode-union icon if present
  const assetRegistry = new Map(); // canonicalTargetRelPath -> assetRecord
  const registerAsset = (info, referencedBy, moduleId, fieldPath) => {
    if (!info || info.isCodicon) return;
    const existing = assetRegistry.get(info.canonicalTargetRelPath);
    if (existing) {
      if (existing.sourceAbsPath !== info.sourceAbsPath) {
        errors.push({
          code: 'ASSET_COLLISION',
          message: `Asset target collision at "${info.canonicalTargetRelPath}" between ${existing.sourceAbsPath} and ${info.sourceAbsPath}`,
          moduleId,
          path: fieldPath,
        });
        return;
      }
      existing.referencedBy.push(referencedBy);
      return;
    }
    assetRegistry.set(info.canonicalTargetRelPath, {
      bytes: info.bytes,
      canonicalTargetRelPath: info.canonicalTargetRelPath,
      moduleId,
      referencedBy: [referencedBy],
      sha256: info.sha256,
      sourceAbsPath: info.sourceAbsPath,
      sourceRelPath: info.normalizedRel,
    });
  };

  let unionIcon = unionPkg?.icon || 'media/union-128.png';
  if (unionPkg?.icon) {
    try {
      const unionDirAbs = path.join(repoRoot, 'vscode-union');
      const iconCheck = normalizeAndConfineModuleAssetPath({
        rawPath: unionPkg.icon,
        moduleDirAbs: unionDirAbs,
        moduleDirName: 'vscode-union',
        moduleId: 'union',
        fieldPath: 'vscode-union/package.json#icon',
        knownModuleDirs: allVscodeDirs,
      });
      unionIcon = iconCheck.normalizedRel;
    } catch (err) {
      if (err instanceof ManifestSynthesisError) {
        errors.push({ code: err.code, message: err.message, moduleId: err.moduleId, path: err.path });
      } else {
        throw err;
      }
    }
  }

  // Synthesized contribution buckets & tracking indices
  const synthesizedCommands = [];
  const synthesizedSubmenus = [];
  const synthesizedMenus = {};
  const synthesizedKeybindings = [];
  const synthesizedViewsContainers = { activitybar: [], panel: [] };
  const synthesizedViews = {};
  const synthesizedCustomEditors = [];
  const synthesizedConfiguration = [];
  const synthesizedLanguages = [];
  const synthesizedGrammars = [];
  const mergedNlsBundles = {};
  const keywordsSet = new Set(Array.isArray(unionPkg?.keywords) ? unionPkg.keywords : []);

  const commandOwners = new Map(); // commandId -> { moduleId, entry }
  const submenuOwners = new Map(); // submenuId -> { moduleId, entry }
  const viewContainerOwners = new Map(); // containerId -> { moduleId, location }
  const viewContainerLocIdOwners = new Map(); // `${loc}:${id}` -> moduleId
  const viewOwners = new Map(); // viewId -> { moduleId, containerId }
  const customEditorOwners = new Map(); // viewType -> moduleId
  const customEditorPatternOwners = new Map(); // `${pattern.toLowerCase()}` -> [{ viewType, moduleId, priority }]
  const configKeyOwners = new Map(); // configKey -> moduleId
  const languageOwners = new Map(); // languageId -> moduleId
  const languageExtOwners = new Map(); // ext -> { languageId, moduleId }
  const languageFilenameOwners = new Map(); // filename -> { languageId, moduleId }
  const grammarScopeOwners = new Map(); // scopeName -> [{ moduleId, language, sourceAbsPath, targetPath }]
  const menuEntrySet = new Map(); // serialized signature -> { moduleId, loc }
  const keybindingSlotMap = new Map(); // `${slot}\0${chord}\0${originalWhen}` -> { moduleId, command, args }

  const rawMenuItemsCollector = []; // collect before validation/gating
  const rawKeybindingsCollector = [];
  const rawViewsCollector = [];
  const rawGrammarsCollector = [];

  const provenance = {
    commands: [],
    configuration: [],
    customEditors: [],
    grammars: [],
    keybindings: [],
    languages: [],
    menus: [],
    submenus: [],
    viewContainers: [],
    views: [],
  };
  const moduleRegistry = [];
  const commandOwnership = {};
  const legalShares = {
    assetsWithinModule: [],
    grammars: [],
  };

  let sourceMenuItemCount = 0;

  for (const mod of loadedModules) {
    const { dirName, moduleDirAbs, moduleId, nlsBundles, pkg } = mod;
    const source = isPlainObject(pkg.contributes) ? pkg.contributes : {};
    const c = withSingleHostAdditions(source, moduleId);
    const defaultNls = nlsBundles['package.nls.json'] || null;
    const invPkg = inventoryPkgByModule.get(moduleId);

    for (const kw of Array.isArray(pkg.keywords) ? pkg.keywords : []) {
      keywordsSet.add(kw);
    }

    // Validate module entrypoint (`main`)
    if (pkg.main) {
      if (options.requireBuiltMain === true) {
        try {
          const mainInfo = normalizeAndConfineModuleAssetPath({
            rawPath: pkg.main,
            moduleDirAbs,
            moduleDirName: dirName,
            moduleId,
            fieldPath: `${dirName}/package.json#main`,
            knownModuleDirs: allVscodeDirs,
            preserveDotSlash: true,
          });
          registerAsset(mainInfo, 'main', moduleId, `${dirName}/package.json#main`);
        } catch (err) {
          if (err instanceof ManifestSynthesisError) {
            errors.push({ code: err.code, message: err.message, moduleId, path: err.path });
          } else throw err;
        }
      } else {
        // Still validate path syntax & confinement even if compiled dist/ is built separately
        if (
          typeof pkg.main !== 'string' ||
          pkg.main.startsWith('/') ||
          pkg.main.includes('..') ||
          pkg.main.includes('\\')
        ) {
          errors.push({
            code: 'INVALID_RESOURCE_PATH',
            message: `Invalid main entrypoint path "${pkg.main}"`,
            moduleId,
            path: `${dirName}/package.json#main`,
          });
        }
      }
    }

    // Validate module package icon if declared
    if (pkg.icon) {
      try {
        const iconInfo = normalizeAndConfineModuleAssetPath({
          rawPath: pkg.icon,
          moduleDirAbs,
          moduleDirName: dirName,
          moduleId,
          fieldPath: `${dirName}/package.json#icon`,
          knownModuleDirs: allVscodeDirs,
        });
        registerAsset(iconInfo, 'package.icon', moduleId, `${dirName}/package.json#icon`);
      } catch (err) {
        if (err instanceof ManifestSynthesisError) {
          errors.push({ code: err.code, message: err.message, moduleId, path: err.path });
        } else throw err;
      }
    }

    // Merge NLS bundles with per-module key prefixing
    for (const [nlsFileName, dict] of Object.entries(nlsBundles)) {
      if (!mergedNlsBundles[nlsFileName]) mergedNlsBundles[nlsFileName] = {};
      for (const [k, v] of Object.entries(dict)) {
        const prefixedKey = `${moduleId}.${k}`;
        if (Object.hasOwn(mergedNlsBundles[nlsFileName], prefixedKey)) {
          errors.push({
            code: 'DUPLICATE_LOCALIZATION_KEY',
            message: `Collision in ${nlsFileName} for prefixed key "${prefixedKey}"`,
            moduleId,
            path: `${dirName}/${nlsFileName}#${k}`,
          });
          continue;
        }
        mergedNlsBundles[nlsFileName][prefixedKey] = v;
      }
    }

    const modCommandIds = [];
    const modViewIds = [];
    const modViewContainerIds = [];
    const modCustomEditorViewTypes = [];
    const modLanguageIds = [];
    const modConfigKeys = [];
    const modKeybindings = [];
    const modCommandPaletteOverrides = new Map();

    // 1. Commands
    const commands = Array.isArray(c.commands) ? c.commands : [];
    for (let i = 0; i < commands.length; i++) {
      const cmd = commands[i];
      const cmdPath = `${dirName}/package.json#contributes.commands[${i}]`;
      if (!isPlainObject(cmd) || typeof cmd.command !== 'string' || !cmd.command) {
        errors.push({
          code: 'INVALID_COMMAND',
          message: `Invalid command entry at ${cmdPath}`,
          moduleId,
          path: cmdPath,
        });
        continue;
      }
      if (commandOwners.has(cmd.command)) {
        const prev = commandOwners.get(cmd.command);
        errors.push({
          code: 'DUPLICATE_COMMAND_ID',
          message: `Duplicate command ID "${cmd.command}" declared in ${prev.moduleId} and ${moduleId}`,
          moduleId,
          path: cmdPath,
        });
        continue;
      }

      const outCmd = {
        command: cmd.command,
        title: rewriteLocalizedString(cmd.title ?? '', moduleId, defaultNls, `${cmdPath}.title`, errors),
      };
      if (cmd.category !== undefined) {
        outCmd.category = rewriteLocalizedString(cmd.category, moduleId, defaultNls, `${cmdPath}.category`, errors);
      }
      if (cmd.enablement !== undefined) {
        validateWhenSyntax(cmd.enablement, `${cmdPath}.enablement`, moduleId, errors);
        outCmd.enablement = cmd.enablement;
      }
      if (cmd.icon !== undefined) {
        if (typeof cmd.icon === 'string') {
          try {
            const ic = normalizeAndConfineModuleAssetPath({
              rawPath: cmd.icon,
              moduleDirAbs,
              moduleDirName: dirName,
              moduleId,
              fieldPath: `${cmdPath}.icon`,
              knownModuleDirs: allVscodeDirs,
              allowCodicon: true,
            });
            outCmd.icon = ic.isCodicon ? ic.targetPath : ic.targetRelPath;
            if (!ic.isCodicon) registerAsset(ic, `command:${cmd.command}`, moduleId, `${cmdPath}.icon`);
          } catch (err) {
            if (err instanceof ManifestSynthesisError) {
              errors.push({ code: err.code, message: err.message, moduleId, path: err.path });
            } else throw err;
          }
        } else if (isPlainObject(cmd.icon)) {
          const themed = {};
          for (const theme of Object.keys(cmd.icon).sort(cmp)) {
            try {
              const ic = normalizeAndConfineModuleAssetPath({
                rawPath: cmd.icon[theme],
                moduleDirAbs,
                moduleDirName: dirName,
                moduleId,
                fieldPath: `${cmdPath}.icon.${theme}`,
                knownModuleDirs: allVscodeDirs,
              });
              themed[theme] = ic.targetRelPath;
              registerAsset(ic, `command:${cmd.command}.${theme}`, moduleId, `${cmdPath}.icon.${theme}`);
            } catch (err) {
              if (err instanceof ManifestSynthesisError) {
                errors.push({ code: err.code, message: err.message, moduleId, path: err.path });
              } else throw err;
            }
          }
          outCmd.icon = themed;
        }
      }

      commandOwners.set(cmd.command, { moduleId, entry: outCmd });
      synthesizedCommands.push(outCmd);
      modCommandIds.push(cmd.command);
      commandOwnership[cmd.command] = {
        kind: 'declared',
        legacyExtensionId: invPkg?.legacyExtensionId || `union.${moduleId}`,
        moduleId,
      };
      provenance.commands.push({
        command: cmd.command,
        legacyExtensionId: invPkg?.legacyExtensionId || `union.${moduleId}`,
        moduleId,
        target: `contributes.commands[command=${cmd.command}]`,
      });
    }

    // 2. Submenus
    const submenus = Array.isArray(c.submenus) ? c.submenus : [];
    for (let i = 0; i < submenus.length; i++) {
      const sm = submenus[i];
      const smPath = `${dirName}/package.json#contributes.submenus[${i}]`;
      if (!isPlainObject(sm) || typeof sm.id !== 'string' || !sm.id) {
        errors.push({
          code: 'INVALID_SUBMENU',
          message: `Invalid submenu entry at ${smPath}`,
          moduleId,
          path: smPath,
        });
        continue;
      }
      if (submenuOwners.has(sm.id)) {
        const prev = submenuOwners.get(sm.id);
        errors.push({
          code: 'DUPLICATE_SUBMENU_ID',
          message: `Duplicate submenu ID "${sm.id}" declared in ${prev.moduleId} and ${moduleId}`,
          moduleId,
          path: smPath,
        });
        continue;
      }
      const outSm = {
        id: sm.id,
        label: rewriteLocalizedString(sm.label ?? '', moduleId, defaultNls, `${smPath}.label`, errors),
      };
      if (sm.icon !== undefined) {
        if (typeof sm.icon === 'string') {
          try {
            const ic = normalizeAndConfineModuleAssetPath({
              rawPath: sm.icon,
              moduleDirAbs,
              moduleDirName: dirName,
              moduleId,
              fieldPath: `${smPath}.icon`,
              knownModuleDirs: allVscodeDirs,
              allowCodicon: true,
            });
            outSm.icon = ic.isCodicon ? ic.targetPath : ic.targetRelPath;
            if (!ic.isCodicon) registerAsset(ic, `submenu:${sm.id}`, moduleId, `${smPath}.icon`);
          } catch (err) {
            if (err instanceof ManifestSynthesisError) {
              errors.push({ code: err.code, message: err.message, moduleId, path: err.path });
            } else throw err;
          }
        } else if (isPlainObject(sm.icon)) {
          const themed = {};
          for (const theme of Object.keys(sm.icon).sort(cmp)) {
            try {
              const ic = normalizeAndConfineModuleAssetPath({
                rawPath: sm.icon[theme],
                moduleDirAbs,
                moduleDirName: dirName,
                moduleId,
                fieldPath: `${smPath}.icon.${theme}`,
                knownModuleDirs: allVscodeDirs,
              });
              themed[theme] = ic.targetRelPath;
              registerAsset(ic, `submenu:${sm.id}.${theme}`, moduleId, `${smPath}.icon.${theme}`);
            } catch (err) {
              if (err instanceof ManifestSynthesisError) {
                errors.push({ code: err.code, message: err.message, moduleId, path: err.path });
              } else throw err;
            }
          }
          outSm.icon = themed;
        }
      }
      submenuOwners.set(sm.id, { moduleId, entry: outSm });
      synthesizedSubmenus.push(outSm);
      provenance.submenus.push({
        id: sm.id,
        legacyExtensionId: invPkg?.legacyExtensionId || `union.${moduleId}`,
        moduleId,
        target: `contributes.submenus[id=${sm.id}]`,
      });
    }

    // 3. ViewsContainers
    if (isPlainObject(c.viewsContainers)) {
      for (const loc of Object.keys(c.viewsContainers).sort(cmp)) {
        const arr = Array.isArray(c.viewsContainers[loc]) ? c.viewsContainers[loc] : [];
        if (!synthesizedViewsContainers[loc]) synthesizedViewsContainers[loc] = [];
        for (let i = 0; i < arr.length; i++) {
          const vc = arr[i];
          const vcPath = `${dirName}/package.json#contributes.viewsContainers.${loc}[${i}]`;
          if (!isPlainObject(vc) || typeof vc.id !== 'string' || !vc.id) {
            errors.push({
              code: 'INVALID_VIEW_CONTAINER',
              message: `Invalid viewContainer at ${vcPath}`,
              moduleId,
              path: vcPath,
            });
            continue;
          }
          const locIdKey = `${loc}:${vc.id}`;
          if (viewContainerLocIdOwners.has(locIdKey) || viewContainerOwners.has(vc.id)) {
            const prevMod = viewContainerLocIdOwners.get(locIdKey) || viewContainerOwners.get(vc.id)?.moduleId;
            errors.push({
              code: 'DUPLICATE_VIEW_CONTAINER_ID',
              message: `Duplicate viewContainer ID "${vc.id}" (${loc}) in ${prevMod} and ${moduleId}`,
              moduleId,
              path: vcPath,
            });
            continue;
          }
          let rewrittenIcon = vc.icon;
          if (vc.icon) {
            try {
              const ic = normalizeAndConfineModuleAssetPath({
                rawPath: vc.icon,
                moduleDirAbs,
                moduleDirName: dirName,
                moduleId,
                fieldPath: `${vcPath}.icon`,
                knownModuleDirs: allVscodeDirs,
              });
              rewrittenIcon = ic.targetRelPath;
              registerAsset(ic, `viewsContainers.${loc}.${vc.id}`, moduleId, `${vcPath}.icon`);
            } catch (err) {
              if (err instanceof ManifestSynthesisError) {
                errors.push({ code: err.code, message: err.message, moduleId, path: err.path });
              } else throw err;
            }
          } else {
            errors.push({
              code: 'MISSING_ASSET',
              message: `viewContainer "${vc.id}" is missing icon`,
              moduleId,
              path: `${vcPath}.icon`,
            });
          }

          const outVc = {
            id: vc.id,
            title: rewriteLocalizedString(vc.title ?? '', moduleId, defaultNls, `${vcPath}.title`, errors),
            icon: rewrittenIcon,
          };
          viewContainerLocIdOwners.set(locIdKey, moduleId);
          viewContainerOwners.set(vc.id, { moduleId, location: loc });
          synthesizedViewsContainers[loc].push(outVc);
          modViewContainerIds.push(vc.id);
          provenance.viewContainers.push({
            id: vc.id,
            legacyExtensionId: invPkg?.legacyExtensionId || `union.${moduleId}`,
            location: loc,
            moduleId,
            target: `contributes.viewsContainers.${loc}[id=${vc.id}]`,
          });
        }
      }
    }

    // 4. Views (defer container existence check until all modules loaded)
    if (isPlainObject(c.views)) {
      for (const containerId of Object.keys(c.views).sort(cmp)) {
        const arr = Array.isArray(c.views[containerId]) ? c.views[containerId] : [];
        for (let i = 0; i < arr.length; i++) {
          const v = arr[i];
          const vPath = `${dirName}/package.json#contributes.views.${containerId}[${i}]`;
          if (!isPlainObject(v) || typeof v.id !== 'string' || !v.id) {
            errors.push({
              code: 'INVALID_VIEW',
              message: `Invalid view at ${vPath}`,
              moduleId,
              path: vPath,
            });
            continue;
          }
          if (viewOwners.has(v.id)) {
            const prev = viewOwners.get(v.id);
            errors.push({
              code: 'DUPLICATE_VIEW_ID',
              message: `Duplicate view ID "${v.id}" declared in ${prev.moduleId} and ${moduleId}`,
              moduleId,
              path: vPath,
            });
            continue;
          }
          validateWhenSyntax(v.when, `${vPath}.when`, moduleId, errors);

          const outView = {
            id: v.id,
            name: rewriteLocalizedString(v.name ?? '', moduleId, defaultNls, `${vPath}.name`, errors),
          };
          if (v.type !== undefined) outView.type = v.type;
          if (v.contextualTitle !== undefined) {
            outView.contextualTitle = rewriteLocalizedString(
              v.contextualTitle,
              moduleId,
              defaultNls,
              `${vPath}.contextualTitle`,
              errors
            );
          }
          if (v.visibility !== undefined) outView.visibility = v.visibility;
          if (v.icon !== undefined) {
            try {
              const ic = normalizeAndConfineModuleAssetPath({
                rawPath: v.icon,
                moduleDirAbs,
                moduleDirName: dirName,
                moduleId,
                fieldPath: `${vPath}.icon`,
                knownModuleDirs: allVscodeDirs,
                allowCodicon: true,
              });
              outView.icon = ic.isCodicon ? ic.targetPath : ic.targetRelPath;
              if (!ic.isCodicon) registerAsset(ic, `view:${v.id}`, moduleId, `${vPath}.icon`);
            } catch (err) {
              if (err instanceof ManifestSynthesisError) {
                errors.push({ code: err.code, message: err.message, moduleId, path: err.path });
              } else throw err;
            }
          }
          outView.when = composeWhenClause(v.when, moduleId);

          viewOwners.set(v.id, { moduleId, containerId });
          modViewIds.push(v.id);
          rawViewsCollector.push({
            containerId,
            legacyExtensionId: invPkg?.legacyExtensionId || `union.${moduleId}`,
            moduleId,
            originalWhen: v.when ?? null,
            outView,
            path: vPath,
          });
        }
      }
    }

    // 5. Menus (defer cross-module command/submenu check until all modules loaded)
    if (isPlainObject(c.menus)) {
      for (const loc of Object.keys(c.menus).sort(cmp)) {
        const arr = Array.isArray(c.menus[loc]) ? c.menus[loc] : [];
        for (let i = 0; i < arr.length; i++) {
          const item = arr[i];
          const mPath = `${dirName}/package.json#contributes.menus.${loc}[${i}]`;
          if (!isPlainObject(item)) {
            errors.push({
              code: 'INVALID_MENU_ITEM',
              message: `Menu entry must be an object at ${mPath}`,
              moduleId,
              path: mPath,
            });
            continue;
          }
          const hasCmd = typeof item.command === 'string' && item.command.length > 0;
          const hasSubmenu = typeof item.submenu === 'string' && item.submenu.length > 0;
          if (hasCmd === hasSubmenu) {
            errors.push({
              code: 'INVALID_MENU_ITEM',
              message: `Menu entry must specify exactly one of "command" or "submenu" at ${mPath}`,
              moduleId,
              path: mPath,
            });
            continue;
          }
          validateWhenSyntax(item.when, `${mPath}.when`, moduleId, errors);

          const dedupKey = JSON.stringify([
            loc,
            item.command ?? null,
            item.submenu ?? null,
            item.group ?? null,
            item.when ?? null,
            item.alt ?? null,
          ]);
          if (menuEntrySet.has(dedupKey)) {
            const prev = menuEntrySet.get(dedupKey);
            errors.push({
              code: 'DUPLICATE_MENU_ENTRY',
              message: `Duplicate menu entry in "${loc}" (${item.command || item.submenu}) across ${prev.moduleId} and ${moduleId}`,
              moduleId,
              path: mPath,
            });
            continue;
          }
          menuEntrySet.set(dedupKey, { moduleId, loc });
          sourceMenuItemCount += 1;

          const outItem = {};
          if (hasCmd) outItem.command = item.command;
          if (hasSubmenu) outItem.submenu = item.submenu;
          if (item.alt !== undefined) outItem.alt = item.alt;
          if (item.group !== undefined) outItem.group = item.group;
          outItem.when = commandWhenClause(item.when, moduleId, item.command, loc);

          if (loc === 'commandPalette' && hasCmd) {
            modCommandPaletteOverrides.set(item.command, outItem);
          }

          rawMenuItemsCollector.push({
            item,
            legacyExtensionId: invPkg?.legacyExtensionId || `union.${moduleId}`,
            loc,
            moduleId,
            outItem,
            path: mPath,
          });
        }
      }
    }

    // 6. Keybindings (defer command check until all modules loaded)
    const keybindings = Array.isArray(c.keybindings) ? c.keybindings : [];
    for (let i = 0; i < keybindings.length; i++) {
      const kb = keybindings[i];
      const kbPath = `${dirName}/package.json#contributes.keybindings[${i}]`;
      if (!isPlainObject(kb) || typeof kb.command !== 'string' || !kb.command) {
        errors.push({
          code: 'INVALID_KEYBINDING',
          message: `Keybinding at ${kbPath} must specify a valid command`,
          moduleId,
          path: kbPath,
        });
        continue;
      }
      if (!kb.key && !kb.mac && !kb.win && !kb.linux) {
        errors.push({
          code: 'INVALID_KEYBINDING',
          message: `Keybinding at ${kbPath} must specify at least one key/mac/win/linux binding`,
          moduleId,
          path: kbPath,
        });
        continue;
      }
      validateWhenSyntax(kb.when, `${kbPath}.when`, moduleId, errors);

      const originalWhenNorm = normalizeWhenForConflict(kb.when);
      const slots = ['key', 'mac', 'win', 'linux'].filter((s) => typeof kb[s] === 'string' && kb[s].trim());
      for (const slot of slots) {
        const chord = normalizeKeyChord(kb[slot]);
        const conflictKey = `${slot}\0${chord}\0${originalWhenNorm}`;
        if (keybindingSlotMap.has(conflictKey)) {
          const prev = keybindingSlotMap.get(conflictKey);
          const sameCmd = prev.command === kb.command;
          errors.push({
            code: sameCmd ? 'DUPLICATE_KEYBINDING' : 'CONFLICTING_KEYBINDING',
            message: `Keybinding conflict on ${slot}="${kb[slot]}" (when="${originalWhenNorm || '<always>'}"): ${prev.moduleId}:${prev.command} vs ${moduleId}:${kb.command}`,
            moduleId,
            path: kbPath,
          });
        } else {
          keybindingSlotMap.set(conflictKey, {
            args: kb.args ?? null,
            command: kb.command,
            moduleId,
          });
        }
      }

      const outKb = {
        command: kb.command,
      };
      if (kb.key !== undefined) outKb.key = kb.key;
      if (kb.mac !== undefined) outKb.mac = kb.mac;
      if (kb.win !== undefined) outKb.win = kb.win;
      if (kb.linux !== undefined) outKb.linux = kb.linux;
      outKb.when = commandWhenClause(kb.when, moduleId, kb.command);
      if (kb.args !== undefined) outKb.args = kb.args;

      modKeybindings.push(kb.command);
      rawKeybindingsCollector.push({
        kb,
        legacyExtensionId: invPkg?.legacyExtensionId || `union.${moduleId}`,
        moduleId,
        originalWhen: kb.when ?? null,
        outKb,
        path: kbPath,
      });
    }

    // 7. CustomEditors
    const customEditors = Array.isArray(c.customEditors) ? c.customEditors : [];
    for (let i = 0; i < customEditors.length; i++) {
      const ce = customEditors[i];
      const cePath = `${dirName}/package.json#contributes.customEditors[${i}]`;
      if (!isPlainObject(ce) || typeof ce.viewType !== 'string' || !ce.viewType) {
        errors.push({
          code: 'INVALID_CUSTOM_EDITOR',
          message: `Invalid customEditor at ${cePath}`,
          moduleId,
          path: cePath,
        });
        continue;
      }
      if (customEditorOwners.has(ce.viewType)) {
        errors.push({
          code: 'DUPLICATE_CUSTOM_EDITOR_VIEW_TYPE',
          message: `Duplicate customEditor viewType "${ce.viewType}" in ${customEditorOwners.get(ce.viewType)} and ${moduleId}`,
          moduleId,
          path: cePath,
        });
        continue;
      }
      const priority = ce.priority || 'default';
      const selectors = Array.isArray(ce.selector) ? ce.selector : [];
      if (selectors.length === 0) {
        errors.push({
          code: 'INVALID_CUSTOM_EDITOR',
          message: `customEditor "${ce.viewType}" must declare at least one selector`,
          moduleId,
          path: `${cePath}.selector`,
        });
      }
      for (const sel of selectors) {
        const pattern = sel?.filenamePattern;
        if (typeof pattern !== 'string' || !pattern.trim()) {
          errors.push({
            code: 'INVALID_CUSTOM_EDITOR',
            message: `customEditor "${ce.viewType}" has empty filenamePattern`,
            moduleId,
            path: `${cePath}.selector`,
          });
          continue;
        }
        const normPat = pattern.trim().toLowerCase();
        const existing = customEditorPatternOwners.get(normPat) || [];
        for (const prev of existing) {
          if (priority === 'default' && prev.priority === 'default') {
            errors.push({
              code: 'CONFLICTING_CUSTOM_EDITOR_SELECTOR',
              message: `CustomEditor selector "${pattern}" with default priority conflicts between ${prev.moduleId}:${prev.viewType} and ${moduleId}:${ce.viewType}`,
              moduleId,
              path: `${cePath}.selector`,
            });
          }
        }
        existing.push({ viewType: ce.viewType, moduleId, priority });
        customEditorPatternOwners.set(normPat, existing);
      }

      customEditorOwners.set(ce.viewType, moduleId);
      const outCe = {
        viewType: ce.viewType,
        displayName: rewriteLocalizedString(
          ce.displayName ?? '',
          moduleId,
          defaultNls,
          `${cePath}.displayName`,
          errors
        ),
        selector: selectors.map((s) => ({ filenamePattern: s.filenamePattern })),
      };
      if (ce.priority !== undefined) outCe.priority = ce.priority;

      synthesizedCustomEditors.push(outCe);
      modCustomEditorViewTypes.push(ce.viewType);
      provenance.customEditors.push({
        legacyExtensionId: invPkg?.legacyExtensionId || `union.${moduleId}`,
        moduleId,
        patterns: selectors.map((s) => s.filenamePattern),
        priority,
        target: `contributes.customEditors[viewType=${ce.viewType}]`,
        viewType: ce.viewType,
      });
    }

    // 8. Configuration
    const configSections = Array.isArray(c.configuration)
      ? c.configuration
      : isPlainObject(c.configuration)
        ? [c.configuration]
        : [];
    for (let i = 0; i < configSections.length; i++) {
      const sec = configSections[i];
      const secPath = `${dirName}/package.json#contributes.configuration[${i}]`;
      if (!isPlainObject(sec)) continue;
      const props = isPlainObject(sec.properties) ? sec.properties : {};
      for (const key of Object.keys(props)) {
        if (configKeyOwners.has(key)) {
          errors.push({
            code: 'DUPLICATE_CONFIGURATION_KEY',
            message: `Duplicate configuration property "${key}" declared in ${configKeyOwners.get(key)} and ${moduleId}`,
            moduleId,
            path: `${secPath}.properties.${key}`,
          });
          continue;
        }
        configKeyOwners.set(key, moduleId);
        modConfigKeys.push(key);
        provenance.configuration.push({
          key,
          legacyExtensionId: invPkg?.legacyExtensionId || `union.${moduleId}`,
          moduleId,
          sectionTitle: sec.title ?? null,
          target: `contributes.configuration[title=${sec.title ?? ''}].properties.${key}`,
        });
      }
      const outSec = {};
      if (sec.title !== undefined) {
        outSec.title = rewriteLocalizedString(sec.title, moduleId, defaultNls, `${secPath}.title`, errors);
      }
      outSec.properties = rewriteConfigurationProperties(props, moduleId, defaultNls, `${secPath}.properties`, errors);
      synthesizedConfiguration.push(outSec);
    }

    // 9. Languages
    const languages = Array.isArray(c.languages) ? c.languages : [];
    for (let i = 0; i < languages.length; i++) {
      const lang = languages[i];
      const langPath = `${dirName}/package.json#contributes.languages[${i}]`;
      if (!isPlainObject(lang) || typeof lang.id !== 'string' || !lang.id) {
        errors.push({
          code: 'INVALID_LANGUAGE',
          message: `Invalid language entry at ${langPath}`,
          moduleId,
          path: langPath,
        });
        continue;
      }
      if (languageOwners.has(lang.id)) {
        errors.push({
          code: 'DUPLICATE_LANGUAGE_ID',
          message: `Duplicate language ID "${lang.id}" declared in ${languageOwners.get(lang.id)} and ${moduleId}`,
          moduleId,
          path: langPath,
        });
        continue;
      }
      languageOwners.set(lang.id, moduleId);
      modLanguageIds.push(lang.id);

      for (const ext of Array.isArray(lang.extensions) ? lang.extensions : []) {
        const normExt = String(ext).toLowerCase();
        if (languageExtOwners.has(normExt)) {
          const prev = languageExtOwners.get(normExt);
          errors.push({
            code: 'CONFLICTING_LANGUAGE_ASSOCIATION',
            message: `Language extension "${ext}" conflicts between ${prev.moduleId}:${prev.languageId} and ${moduleId}:${lang.id}`,
            moduleId,
            path: `${langPath}.extensions`,
          });
        } else {
          languageExtOwners.set(normExt, { languageId: lang.id, moduleId });
        }
      }
      for (const fn of Array.isArray(lang.filenames) ? lang.filenames : []) {
        if (languageFilenameOwners.has(fn)) {
          const prev = languageFilenameOwners.get(fn);
          errors.push({
            code: 'CONFLICTING_LANGUAGE_ASSOCIATION',
            message: `Language filename "${fn}" conflicts between ${prev.moduleId}:${prev.languageId} and ${moduleId}:${lang.id}`,
            moduleId,
            path: `${langPath}.filenames`,
          });
        } else {
          languageFilenameOwners.set(fn, { languageId: lang.id, moduleId });
        }
      }

      const outLang = { id: lang.id };
      if (Array.isArray(lang.aliases)) outLang.aliases = [...lang.aliases];
      if (Array.isArray(lang.extensions)) outLang.extensions = [...lang.extensions];
      if (Array.isArray(lang.filenames)) outLang.filenames = [...lang.filenames];
      if (lang.firstLine !== undefined) outLang.firstLine = lang.firstLine;
      if (Array.isArray(lang.mimetypes)) outLang.mimetypes = [...lang.mimetypes];
      if (lang.configuration !== undefined) {
        try {
          const cfgAsset = normalizeAndConfineModuleAssetPath({
            rawPath: lang.configuration,
            moduleDirAbs,
            moduleDirName: dirName,
            moduleId,
            fieldPath: `${langPath}.configuration`,
            knownModuleDirs: allVscodeDirs,
            preserveDotSlash: true,
          });
          outLang.configuration = cfgAsset.targetRelPath;
          registerAsset(cfgAsset, `language:${lang.id}.configuration`, moduleId, `${langPath}.configuration`);
        } catch (err) {
          if (err instanceof ManifestSynthesisError) {
            errors.push({ code: err.code, message: err.message, moduleId, path: err.path });
          } else throw err;
        }
      }
      if (lang.icon !== undefined) {
        if (isPlainObject(lang.icon)) {
          const themed = {};
          for (const theme of Object.keys(lang.icon).sort(cmp)) {
            try {
              const ic = normalizeAndConfineModuleAssetPath({
                rawPath: lang.icon[theme],
                moduleDirAbs,
                moduleDirName: dirName,
                moduleId,
                fieldPath: `${langPath}.icon.${theme}`,
                knownModuleDirs: allVscodeDirs,
              });
              themed[theme] = ic.targetRelPath;
              registerAsset(ic, `language:${lang.id}.icon.${theme}`, moduleId, `${langPath}.icon.${theme}`);
            } catch (err) {
              if (err instanceof ManifestSynthesisError) {
                errors.push({ code: err.code, message: err.message, moduleId, path: err.path });
              } else throw err;
            }
          }
          outLang.icon = themed;
        } else if (typeof lang.icon === 'string') {
          try {
            const ic = normalizeAndConfineModuleAssetPath({
              rawPath: lang.icon,
              moduleDirAbs,
              moduleDirName: dirName,
              moduleId,
              fieldPath: `${langPath}.icon`,
              knownModuleDirs: allVscodeDirs,
            });
            outLang.icon = ic.targetRelPath;
            registerAsset(ic, `language:${lang.id}.icon`, moduleId, `${langPath}.icon`);
          } catch (err) {
            if (err instanceof ManifestSynthesisError) {
              errors.push({ code: err.code, message: err.message, moduleId, path: err.path });
            } else throw err;
          }
        }
      }

      synthesizedLanguages.push(outLang);
      provenance.languages.push({
        id: lang.id,
        legacyExtensionId: invPkg?.legacyExtensionId || `union.${moduleId}`,
        moduleId,
        target: `contributes.languages[id=${lang.id}]`,
      });
    }

    // 10. Grammars (defer language ref check until all modules loaded)
    const grammars = Array.isArray(c.grammars) ? c.grammars : [];
    for (let i = 0; i < grammars.length; i++) {
      const g = grammars[i];
      const gPath = `${dirName}/package.json#contributes.grammars[${i}]`;
      if (!isPlainObject(g) || typeof g.scopeName !== 'string' || !g.scopeName || typeof g.path !== 'string' || !g.path) {
        errors.push({
          code: 'INVALID_GRAMMAR',
          message: `Invalid grammar entry at ${gPath}`,
          moduleId,
          path: gPath,
        });
        continue;
      }

      let targetGrammarPath = g.path;
      let sourceGrammarAbs = null;
      try {
        const gAsset = normalizeAndConfineModuleAssetPath({
          rawPath: g.path,
          moduleDirAbs,
          moduleDirName: dirName,
          moduleId,
          fieldPath: `${gPath}.path`,
          knownModuleDirs: allVscodeDirs,
          preserveDotSlash: true,
        });
        targetGrammarPath = gAsset.targetRelPath;
        sourceGrammarAbs = gAsset.sourceAbsPath;
        registerAsset(gAsset, `grammar:${g.language || g.scopeName}`, moduleId, `${gPath}.path`);
      } catch (err) {
        if (err instanceof ManifestSynthesisError) {
          errors.push({ code: err.code, message: err.message, moduleId, path: err.path });
        } else throw err;
      }

      const scopeEntries = grammarScopeOwners.get(g.scopeName) || [];
      for (const prev of scopeEntries) {
        if (prev.moduleId !== moduleId || (sourceGrammarAbs && prev.sourceAbsPath !== sourceGrammarAbs)) {
          errors.push({
            code: 'DUPLICATE_GRAMMAR_SCOPE',
            message: `Conflicting grammar scopeName "${g.scopeName}" between ${prev.moduleId} (${prev.targetPath}) and ${moduleId} (${targetGrammarPath})`,
            moduleId,
            path: gPath,
          });
        }
      }
      scopeEntries.push({
        language: g.language ?? null,
        moduleId,
        sourceAbsPath: sourceGrammarAbs,
        targetPath: targetGrammarPath,
      });
      grammarScopeOwners.set(g.scopeName, scopeEntries);

      const outGrammar = {};
      if (g.language !== undefined) outGrammar.language = g.language;
      outGrammar.scopeName = g.scopeName;
      outGrammar.path = targetGrammarPath;
      if (g.injectTo !== undefined) outGrammar.injectTo = [...g.injectTo];
      if (g.embeddedLanguages !== undefined) outGrammar.embeddedLanguages = structuredClone(g.embeddedLanguages);
      if (g.tokenTypes !== undefined) outGrammar.tokenTypes = structuredClone(g.tokenTypes);
      if (g.balancedBracketScopes !== undefined) outGrammar.balancedBracketScopes = [...g.balancedBracketScopes];
      if (g.unbalancedBracketScopes !== undefined) outGrammar.unbalancedBracketScopes = [...g.unbalancedBracketScopes];

      rawGrammarsCollector.push({
        legacyExtensionId: invPkg?.legacyExtensionId || `union.${moduleId}`,
        moduleId,
        outGrammar,
        path: gPath,
      });
    }

    // Build per-module registry record (aligned with @uni/subplugin-sdk triggers)
    const activationTriggers = [
      ...modCommandIds.map((id) => `command:${id}`),
      ...modViewIds.map((id) => `view:${id}`),
      ...modCustomEditorViewTypes.map((id) => `customEditor:${id}`),
      ...modLanguageIds.map((id) => `language:${id}`),
      'explicit',
    ];
    moduleRegistry.push({
      activationTriggers,
      commandPrefixes: [...new Set(modCommandIds.map((x) => x.split('.')[0]))].sort(cmp),
      commands: modCommandIds,
      configurationKeys: modConfigKeys,
      configurationPrefixes: [...new Set(modConfigKeys.map((x) => x.split('.')[0]))].sort(cmp),
      contextDisableKey: getModuleDisabledContextKey(moduleId),
      customEditors: modCustomEditorViewTypes,
      directory: dirName,
      keybindingCommands: [...new Set(modKeybindings)].sort(cmp),
      languages: modLanguageIds,
      legacyExtensionId: invPkg?.legacyExtensionId || `union.${moduleId}`,
      main: pkg.main || null,
      membership: invPkg?.membership || 'standalone',
      moduleId,
      resourceRoot: `modules/${moduleId}`,
      sdkManifestId: invPkg?.legacyExtensionId || `union.${moduleId}`,
      viewContainers: modViewContainerIds,
      views: modViewIds,
    });
  }

  // Register runtime undeclared commands & aliases from baseline inventory for interception
  if (inventory?.contributionsSummary?.aliasesAndResiduals) {
    const ar = inventory.contributionsSummary.aliasesAndResiduals;
    for (const u of ar.undeclaredRuntimeCommands || []) {
      if (isReservedVscodeBuiltinCommand(u.command)) continue;
      const mod = loadedModules.find((m) => m.dirName === u.directory);
      if (mod && !commandOwnership[u.command]) {
        commandOwnership[u.command] = {
          file: u.file,
          kind: 'runtime-undeclared',
          line: u.line,
          moduleId: mod.moduleId,
        };
      }
    }
    for (const a of ar.runtimeCommandAliases || []) {
      if (isReservedVscodeBuiltinCommand(a.aliasCommand)) continue;
      const mod = loadedModules.find((m) => m.dirName === a.directory);
      if (mod) {
        const aliasEntry = {
          conditional: a.conditional,
          guardExtensionId: a.guardExtensionId,
          kind: 'runtime-alias',
          moduleId: mod.moduleId,
          targetCommand: a.targetCommand,
        };
        const existing = commandOwnership[a.aliasCommand];
        if (existing) {
          const fallbacks = Array.isArray(existing.fallbackOwners) ? [...existing.fallbackOwners] : [];
          if (!fallbacks.some((f) => f.moduleId === aliasEntry.moduleId && f.targetCommand === aliasEntry.targetCommand)) {
            fallbacks.push(aliasEntry);
          }
          existing.fallbackOwners = fallbacks;
        } else {
          commandOwnership[a.aliasCommand] = aliasEntry;
        }
      }
    }
  }

  // Deferred cross-reference resolution: views -> viewContainers
  for (const rv of rawViewsCollector) {
    if (!viewContainerOwners.has(rv.containerId) && !BUILTIN_VSCODE_VIEW_CONTAINERS.has(rv.containerId)) {
      errors.push({
        code: 'UNKNOWN_VIEW_CONTAINER',
        message: `View "${rv.outView.id}" references undeclared viewContainer "${rv.containerId}"`,
        moduleId: rv.moduleId,
        path: rv.path,
      });
      continue;
    }
    if (!synthesizedViews[rv.containerId]) synthesizedViews[rv.containerId] = [];
    synthesizedViews[rv.containerId].push(rv.outView);
    provenance.views.push({
      containerId: rv.containerId,
      id: rv.outView.id,
      legacyExtensionId: rv.legacyExtensionId,
      moduleId: rv.moduleId,
      originalWhen: rv.originalWhen,
      synthesizedWhen: rv.outView.when,
      target: `contributes.views.${rv.containerId}[id=${rv.outView.id}]`,
    });
  }

  // Deferred cross-reference resolution: menus -> commands / submenus
  for (const rm of rawMenuItemsCollector) {
    const { item, legacyExtensionId, loc, moduleId, outItem, path: mPath } = rm;
    if (item.command && !commandOwners.has(item.command)) {
      errors.push({
        code: 'UNDECLARED_MENU_COMMAND',
        message: `Menu entry in "${loc}" references undeclared command "${item.command}"`,
        moduleId,
        path: mPath,
      });
      continue;
    }
    if (item.submenu && !submenuOwners.has(item.submenu)) {
      errors.push({
        code: 'UNKNOWN_SUBMENU_REF',
        message: `Menu entry in "${loc}" references undeclared submenu "${item.submenu}"`,
        moduleId,
        path: mPath,
      });
      continue;
    }
    if (!synthesizedMenus[loc]) synthesizedMenus[loc] = [];
    synthesizedMenus[loc].push(outItem);
    provenance.menus.push({
      command: item.command ?? null,
      legacyExtensionId,
      location: loc,
      moduleId,
      originalWhen: item.when ?? null,
      submenu: item.submenu ?? null,
      synthesizedWhen: outItem.when,
      target: `contributes.menus.${loc}`,
    });
  }

  // Synthesize commandPalette gates for all declared commands not already explicitly listed in commandPalette
  const existingPaletteCommands = new Set(
    (synthesizedMenus.commandPalette || []).filter((x) => x.command).map((x) => x.command)
  );
  let synthesizedCommandPaletteGates = 0;
  if (!synthesizedMenus.commandPalette) synthesizedMenus.commandPalette = [];
  for (const cmd of synthesizedCommands) {
    if (existingPaletteCommands.has(cmd.command)) continue;
    const owner = commandOwners.get(cmd.command);
    if (!owner) continue;
    synthesizedMenus.commandPalette.push({
      command: cmd.command,
      when: commandWhenClause(undefined, owner.moduleId, cmd.command),
    });
    synthesizedCommandPaletteGates += 1;
  }

  // Deferred cross-reference resolution: keybindings -> declared or known runtime commands
  for (const rk of rawKeybindingsCollector) {
    const { kb, legacyExtensionId, moduleId, originalWhen, outKb, path: kbPath } = rk;
    if (!commandOwners.has(kb.command) && !knownRuntimeCommands.has(kb.command)) {
      errors.push({
        code: 'UNDECLARED_KEYBINDING_COMMAND',
        message: `Keybinding at ${kbPath} targets unknown command "${kb.command}"`,
        moduleId,
        path: kbPath,
      });
      continue;
    }
    synthesizedKeybindings.push(outKb);
    provenance.keybindings.push({
      command: kb.command,
      key: kb.key ?? kb.mac ?? kb.win ?? kb.linux ?? '',
      legacyExtensionId,
      moduleId,
      originalWhen,
      preservesUserOverride: true,
      synthesizedWhen: outKb.when,
      target: 'contributes.keybindings',
    });
  }

  // Deferred cross-reference resolution: grammars -> languages
  for (const rg of rawGrammarsCollector) {
    const { legacyExtensionId, moduleId, outGrammar, path: gPath } = rg;
    if (outGrammar.language && !languageOwners.has(outGrammar.language)) {
      errors.push({
        code: 'UNKNOWN_LANGUAGE_REF',
        message: `Grammar "${outGrammar.scopeName}" references unknown language "${outGrammar.language}"`,
        moduleId,
        path: gPath,
      });
      continue;
    }
    synthesizedGrammars.push(outGrammar);
    provenance.grammars.push({
      language: outGrammar.language ?? null,
      legacyExtensionId,
      moduleId,
      path: outGrammar.path,
      scopeName: outGrammar.scopeName,
      target: `contributes.grammars[scopeName=${outGrammar.scopeName}]`,
    });
  }

  // Record documented legal sharing
  for (const [scopeName, entries] of [...grammarScopeOwners.entries()].sort((a, b) => cmp(a[0], b[0]))) {
    if (entries.length > 1) {
      const sameModule = new Set(entries.map((e) => e.moduleId)).size === 1;
      const sameTarget = new Set(entries.map((e) => e.targetPath)).size === 1;
      if (sameModule && sameTarget) {
        legalShares.grammars.push({
          languages: entries.map((e) => e.language),
          moduleId: entries[0].moduleId,
          reason: 'Multiple languages within the same module share an identical TextMate grammar file and scopeName',
          scopeName,
          targetPath: entries[0].targetPath,
        });
      }
    }
  }
  for (const asset of [...assetRegistry.values()].sort((a, b) => cmp(a.canonicalTargetRelPath, b.canonicalTargetRelPath))) {
    if (asset.referencedBy.length > 1) {
      legalShares.assetsWithinModule.push({
        canonicalTargetRelPath: asset.canonicalTargetRelPath,
        moduleId: asset.moduleId,
        referencedBy: [...asset.referencedBy].sort(cmp),
        sha256: asset.sha256,
      });
    }
  }

  // Build deterministic activationEvents (zero eager '*')
  const activationEventSet = new Set(['onStartupFinished']);
  for (const cmd of synthesizedCommands) activationEventSet.add(`onCommand:${cmd.command}`);
  for (const cmdId of Object.keys(commandOwnership)) {
    if (isReservedVscodeBuiltinCommand(cmdId)) continue;
    if (commandOwnership[cmdId].kind === 'runtime-alias' || commandOwnership[cmdId].kind === 'runtime-undeclared') {
      activationEventSet.add(`onCommand:${cmdId}`);
    }
  }
  for (const viewArr of Object.values(synthesizedViews)) {
    for (const v of viewArr) activationEventSet.add(`onView:${v.id}`);
  }
  for (const ce of synthesizedCustomEditors) {
    activationEventSet.add(`onCustomEditor:${ce.viewType}`);
  }
  for (const lang of synthesizedLanguages) {
    activationEventSet.add(`onLanguage:${lang.id}`);
  }
  if (activationEventSet.has('onView:unimap.maps')) activationEventSet.add('onFileSystem:unimap-vault');
  const activationEvents = [...activationEventSet].sort(cmp);

  // Assemble synthesized package.json
  const contributes = {
    commands: synthesizedCommands,
    configuration: synthesizedConfiguration,
    customEditors: synthesizedCustomEditors,
    grammars: synthesizedGrammars,
    keybindings: synthesizedKeybindings,
    languages: synthesizedLanguages,
    menus: synthesizedMenus,
    submenus: synthesizedSubmenus,
    views: synthesizedViews,
    viewsContainers: synthesizedViewsContainers,
  };

  const manifest = {
    name: unionPkg?.name || 'union',
    displayName: unionPkg?.displayName || 'Union (Single-Host Workbench)',
    description:
      unionPkg?.description ||
      'Union single-host VS Code extension integrating all 18 Uni-family modules with on-demand subplugin loading.',
    version: unionPkg?.version || '2.0.0',
    publisher: unionPkg?.publisher || 'union',
    icon: unionIcon,
    engines: unionPkg?.engines || { vscode: '^1.85.0' },
    categories: ['Productivity', 'Visualization', 'Other'],
    keywords: [...keywordsSet].sort(cmp),
    activationEvents,
    main: mainEntrypoint,
    contributes,
    repository: unionPkg?.repository || { type: 'git', url: 'https://github.com/Phenol1145/Union.git' },
    bugs: unionPkg?.bugs || { url: 'https://github.com/Phenol1145/Union/issues' },
    homepage: unionPkg?.homepage || 'https://github.com/Phenol1145/Union#readme',
    license: unionPkg?.license || 'MIT',
  };

  // Reconcile synthesized counts against v2-inventory.json
  const actualCounts = {
    commands: synthesizedCommands.length,
    configurationProperties: configKeyOwners.size,
    customEditors: synthesizedCustomEditors.length,
    grammars: synthesizedGrammars.length,
    keybindings: synthesizedKeybindings.length,
    languages: synthesizedLanguages.length,
    menuItems: sourceMenuItemCount,
    submenus: synthesizedSubmenus.length,
    uniqueGrammarScopeNames: grammarScopeOwners.size,
    viewContainers:
      (synthesizedViewsContainers.activitybar?.length || 0) + (synthesizedViewsContainers.panel?.length || 0),
    views: Object.values(synthesizedViews).reduce((acc, arr) => acc + arr.length, 0),
  };

  const expectedCounts = inventory?.contributionsSummary?.actualCounts
    ? {
        ...inventory.contributionsSummary.actualCounts,
        submenus: inventory.contributionsSummary.uniqueCounts?.submenus ?? 1,
        uniqueGrammarScopeNames: inventory.contributionsSummary.uniqueCounts?.grammars ?? 10,
      }
    : null;

  // Keep the legacy inventory immutable. Only exempt the specific command
  // and menu entries it used to own. Unexpected removals still fail the build.
  const retiredCounts = { commands: 0, menuItems: 0 };
  const singleHostCounts = { commands: 0, menuItems: 0, keybindings: 0 };
  for (const { moduleId } of loadedModules) {
    const extra = SINGLE_HOST_ADDITIONS.get(moduleId);
    if (!extra) continue;
    singleHostCounts.commands += extra.commands.length;
    singleHostCounts.menuItems += Object.values(extra.menus).flat().length;
    singleHostCounts.keybindings += extra.keybindings.length;
  }
  if (expectedCounts) {
    for (const [moduleId, pkg] of inventoryPkgByModule) {
      const removed = entry => retiredCommand(moduleId, entry.command);
      const c = pkg.contributions || {};
      retiredCounts.commands += (c.commands || []).filter(removed).length;
      retiredCounts.menuItems += Object.values(c.menus || {}).flat().filter(removed).length;
    }
    expectedCounts.commands += singleHostCounts.commands - retiredCounts.commands;
    expectedCounts.menuItems += singleHostCounts.menuItems - retiredCounts.menuItems;
    expectedCounts.keybindings += singleHostCounts.keybindings;
  }
  const reconciliation = {
    actualCounts,
    retiredCounts,
    singleHostCounts,
    expectedCounts,
    synthesizedCommandPaletteGates,
    totalMenuItemsWithPaletteGates: sourceMenuItemCount + synthesizedCommandPaletteGates,
    deltas: {},
  };

  if (expectedCounts && options.reconcileInventory !== false) {
    for (const [k, exp] of Object.entries(expectedCounts)) {
      const act = actualCounts[k];
      reconciliation.deltas[k] = act - exp;
      if (act !== exp) {
        errors.push({
          code: 'INVENTORY_COUNT_MISMATCH',
          message: `Synthesized count mismatch for "${k}": expected ${exp}, got ${act}`,
          moduleId: null,
          path: `reconciliation.${k}`,
        });
      }
    }
  }

  const staticLimitations = {
    summary:
      'VS Code static manifest contributions (customEditors, languages, grammars, configuration) and user keybindings.json overrides cannot be dynamically removed via when clauses when a module is disabled.',
    disablementBehavior: {
      controllableHiddenViaWhen: [
        'contributes.views (all 33 views gated by !union.module.<id>.disabled; containers collapse automatically when all child views are hidden)',
        `contributes.menus (${sourceMenuItemCount} source menu items + ${synthesizedCommandPaletteGates} commandPalette gates guarded by !union.module.<id>.disabled)`,
        `contributes.keybindings (all ${actualCounts.keybindings} default bindings gated by !union.module.<id>.disabled while preserving user overrides)`,
      ],
      runtimeCommandInterception:
        'Commands still triggered via user keybindings.json overrides, quick-open/executeCommand, or runtime aliases (e.g. unidataset.*) are intercepted by the host command guard (wired in #80), showing a disabled-module prompt with one-click re-enable.',
      staticEntriesRemainingRegistered: [
        'contributes.customEditors (8 editors, no VS Code when support)',
        'contributes.languages (14 languages, no VS Code when support)',
        'contributes.grammars (11 grammars, no VS Code when support)',
        'contributes.configuration (61 settings retained so user settings survive disable/re-enable)',
      ],
    },
    fallbackOpeners: [
      {
        mechanism: 'vscode.openWith (default text editor)',
        whenModuleDisabled: 'Offer "Open with Built-in Text Editor" (`vscode.openWith`, viewType: "default") inside disabled CustomEditor fallback webview',
      },
      {
        mechanism: 'Plain-text / native editor fallback',
        examples: ['unimap.openAsPlainText', 'unimap.openAsText', 'unidoc.openResourceFile'],
        whenModuleDisabled: 'For text-backed formats (*.um, *.olook, *.mmd, *.md, *.cif, *.xyz, *.vasp), fall back directly to VS Code standard text editor',
      },
    ],
  };

  const assetMappings = [...assetRegistry.values()].sort((a, b) =>
    cmp(a.canonicalTargetRelPath, b.canonicalTargetRelPath)
  );

  const ok = errors.length === 0;
  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  const manifestSha256 = createHash('sha256').update(manifestJson, 'utf8').digest('hex');

  return {
    assetMappings,
    commandOwnership,
    errors,
    legalShares,
    manifest,
    manifestSha256,
    moduleRegistry,
    nlsBundles: mergedNlsBundles,
    ok,
    provenance,
    reconciliation,
    staticLimitations,
    warnings,
  };
}

export function synthesizeManifest(options = {}) {
  const result = validateAndSynthesizeManifest(options);
  if (!result.ok) {
    const first = result.errors[0];
    throw new ManifestSynthesisError(first.code, `${result.errors.length} synthesis error(s): ${first.message}`, {
      errors: result.errors,
      moduleId: first.moduleId,
      path: first.path,
    });
  }
  return result;
}

export function stageSynthesizedAssets(result, outDir) {
  const staged = [];
  for (const asset of result.assetMappings) {
    const dest = path.join(outDir, ...asset.canonicalTargetRelPath.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(asset.sourceAbsPath, dest);
    staged.push(dest);
  }
  return staged;
}

export function writeSynthesizedOutputs(result, { manifestOut, reportOut, nlsOutDir, stageAssets = false, assetsOutDir } = {}) {
  const written = [];
  if (manifestOut) {
    fs.mkdirSync(path.dirname(manifestOut), { recursive: true });
    fs.writeFileSync(manifestOut, `${JSON.stringify(result.manifest, null, 2)}\n`, 'utf8');
    written.push(manifestOut);
  }
  if (reportOut) {
    const reportPayload = {
      assetMappings: result.assetMappings,
      commandOwnership: result.commandOwnership,
      legalShares: result.legalShares,
      manifestSha256: result.manifestSha256,
      moduleRegistry: result.moduleRegistry,
      ok: result.ok,
      provenance: result.provenance,
      reconciliation: result.reconciliation,
      staticLimitations: result.staticLimitations,
    };
    fs.mkdirSync(path.dirname(reportOut), { recursive: true });
    fs.writeFileSync(reportOut, formatCanonicalJson(reportPayload), 'utf8');
    written.push(reportOut);
  }
  if (nlsOutDir && Object.keys(result.nlsBundles).length > 0) {
    fs.mkdirSync(nlsOutDir, { recursive: true });
    for (const [fileName, bundle] of Object.entries(result.nlsBundles)) {
      const target = path.join(nlsOutDir, fileName);
      fs.writeFileSync(target, formatCanonicalJson(bundle), 'utf8');
      written.push(target);
    }
  }
  if (stageAssets && assetsOutDir) {
    stageSynthesizedAssets(result, assetsOutDir);
  }
  return written;
}

function parseCliArgs(argv) {
  const opts = {
    check: false,
    help: false,
    inventoryPath: DEFAULT_INVENTORY_PATH,
    json: false,
    manifestOut: DEFAULT_MANIFEST_OUT,
    repoRoot: DEFAULT_REPO_ROOT,
    reportOut: DEFAULT_REPORT_OUT,
    stageAssets: false,
    write: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check') opts.check = true;
    else if (arg === '--write') opts.write = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--stage-assets') opts.stageAssets = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--repo') opts.repoRoot = path.resolve(argv[++i]);
    else if (arg === '--inventory') opts.inventoryPath = path.resolve(argv[++i]);
    else if (arg === '--out') opts.manifestOut = path.resolve(argv[++i]);
    else if (arg === '--report') opts.reportOut = path.resolve(argv[++i]);
    else throw new ManifestSynthesisError('CLI_USAGE', `Unknown argument: ${arg}`);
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
  if (opts.help || (!opts.check && !opts.write)) {
    process.stdout.write(
      [
        'Usage: node scripts/platform/single-host/synthesize-manifest.mjs [--check | --write] [options]',
        '',
        'Options:',
        '  --check            Validate and synthesize all 18 module manifests against v2-inventory.json',
        '  --write            Write synthesized package.single-host.json and manifest-report.json',
        '  --stage-assets     With --write, copy rewritten module assets into <outDir>/modules/<moduleId>/',
        '  --repo <path>      Repository root (default: auto-detected)',
        '  --inventory <path> Baseline v2-inventory.json path',
        '  --out <path>       Output path for synthesized package.single-host.json',
        '  --report <path>    Output path for manifest-report.json',
        '  --json             Emit machine-readable JSON summary',
      ].join('\n') + '\n'
    );
    return opts.help ? 0 : 2;
  }

  const result = validateAndSynthesizeManifest({
    inventoryPath: opts.inventoryPath,
    repoRoot: opts.repoRoot,
  });

  if (!result.ok) {
    if (opts.json) {
      process.stdout.write(
        `${JSON.stringify({ ok: false, errors: result.errors, reconciliation: result.reconciliation }, null, 2)}\n`
      );
    } else {
      process.stderr.write(`FAILED: ${result.errors.length} manifest synthesis error(s):\n`);
      for (const e of result.errors) {
        process.stderr.write(`  [${e.code}] (${e.moduleId || 'global'}) ${e.path}: ${e.message}\n`);
      }
    }
    return 1;
  }

  let written = [];
  if (opts.write) {
    written = writeSynthesizedOutputs(result, {
      assetsOutDir: path.dirname(opts.manifestOut),
      manifestOut: opts.manifestOut,
      nlsOutDir: path.dirname(opts.manifestOut),
      reportOut: opts.reportOut,
      stageAssets: opts.stageAssets,
    });
  }

  if (opts.check && opts.manifestOut && fs.existsSync(opts.manifestOut)) {
    const existing = fs.readFileSync(opts.manifestOut, 'utf8');
    const expected = `${JSON.stringify(result.manifest, null, 2)}\n`;
    if (existing !== expected) {
      const msg = `Generated manifest at ${opts.manifestOut} is stale; rerun with --write`;
      if (opts.json) {
        process.stdout.write(`${JSON.stringify({ ok: false, code: 'STALE_MANIFEST', message: msg }, null, 2)}\n`);
      } else {
        process.stderr.write(`FAILED [STALE_MANIFEST]: ${msg}\n`);
      }
      return 1;
    }
  }

  if (opts.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          assetCount: result.assetMappings.length,
          legalShares: result.legalShares,
          manifestSha256: result.manifestSha256,
          modules: result.moduleRegistry.length,
          ok: true,
          reconciliation: result.reconciliation,
          written,
        },
        null,
        2
      )}\n`
    );
  } else {
    process.stdout.write(
      `OK: synthesized union.union manifest across ${result.moduleRegistry.length} modules ` +
        `(${result.reconciliation.actualCounts.commands} commands, ` +
        `${result.reconciliation.actualCounts.menuItems} source menuItems + ${result.reconciliation.synthesizedCommandPaletteGates} palette gates, ` +
        `${result.reconciliation.actualCounts.keybindings} keybindings, ` +
        `${result.reconciliation.actualCounts.views} views, ` +
        `${result.reconciliation.actualCounts.customEditors} customEditors, ` +
        `${result.assetMappings.length} rewritten assets, sha256: ${result.manifestSha256})\n`
    );
  }
  return 0;
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  process.exitCode = runCli(process.argv.slice(2));
}
