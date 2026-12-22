#!/usr/bin/env node
/**
 * Union 2.1 single-host state classification, (user, workspace, module) isolation,
 * retryable draft/keybinding/config migration, confirmed-persist cleanup, and
 * credential isolation guard.
 *
 * Consumes frozen v2.0.0 inventory (scripts/platform/single-host/v2-inventory.json)
 * without touching real user profiles, real vaults, or OS keychains.
 *
 * Zero external dependencies (pure Node 24 ESM).
 */

import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_INVENTORY_PATH = path.join(SCRIPT_DIR, 'v2-inventory.json');
export const SCHEMA_VERSION = 1;

export const DISPOSITION_CLASSES = Object.freeze([
  'inheritable',
  'explicit-export-import',
  're-auth-required',
  'non-auto-recoverable',
]);

export const SECRET_BEARING_CONFIG_KEYS = Object.freeze(['unimap.serverToken']);

const SENSITIVE_TEXT_PATTERNS = [
  /sk-[A-Za-z0-9_-]{8,}/g,
  /Bearer\s+[A-Za-z0-9._-]+/gi,
  /(?:token|password|secret|apiKey)\s*[:=]\s*["']?[A-Za-z0-9._-]{6,}["']?/gi,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/g,
];

export function sanitizeMessage(input) {
  let text = String(input ?? '');
  for (const re of SENSITIVE_TEXT_PATTERNS) {
    text = text.replace(re, '[REDACTED]');
  }
  return text;
}

export class StateMigrationError extends Error {
  constructor(code, message, details = undefined) {
    super(sanitizeMessage(message));
    this.name = 'StateMigrationError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function cmp(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex');
}

export function canonicalizeValue(value) {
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

export function formatCanonicalJson(value) {
  return `${JSON.stringify(canonicalizeValue(value), null, 2)}\n`;
}

export function loadFrozenInventory(inventoryPath = DEFAULT_INVENTORY_PATH) {
  let raw;
  try {
    raw = fs.readFileSync(inventoryPath, 'utf8');
  } catch (err) {
    throw new StateMigrationError(
      'INVALID_INPUT',
      `Failed to read v2 inventory at ${inventoryPath}: ${err.message}`
    );
  }
  const parsed = JSON.parse(raw);
  if (!parsed || !Array.isArray(parsed.packages) || !parsed.usageAudit) {
    throw new StateMigrationError('INVALID_INPUT', 'Malformed v2-inventory.json schema');
  }
  return parsed;
}

function ensureSafeNonEmptyId(value, label) {
  if (typeof value !== 'string') {
    throw new StateMigrationError('INVALID_IDENTITY', `${label} must be a non-empty string`);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed !== value) {
    throw new StateMigrationError(
      'INVALID_IDENTITY',
      `${label} must be non-empty without leading/trailing whitespace`
    );
  }
  if (
    trimmed.includes('\0') ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\')
  ) {
    throw new StateMigrationError(
      'INVALID_IDENTITY',
      `${label} contains forbidden path/control characters: ${trimmed}`
    );
  }
  return trimmed;
}

export function normalizeIsolationScope(scope) {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) {
    throw new StateMigrationError('INVALID_IDENTITY', 'Scope must be a plain object');
  }
  const userId = ensureSafeNonEmptyId(scope.userId, 'userId');
  const workspaceId = ensureSafeNonEmptyId(scope.workspaceId, 'workspaceId');
  const moduleId = ensureSafeNonEmptyId(scope.moduleId, 'moduleId');
  const tuple = [userId, workspaceId, moduleId];
  const scopeDigest = sha256Hex(JSON.stringify(tuple));
  return Object.freeze({
    userId,
    workspaceId,
    moduleId,
    scopeKey: `${userId}:${workspaceId}:${moduleId}`,
    scopeDigest,
  });
}

function assertNoSymlinkInChain(targetPath, rootStopDir = null) {
  const resolvedTarget = path.resolve(targetPath);
  if (rootStopDir) {
    const resolvedRoot = path.resolve(rootStopDir);
    let current = resolvedTarget;
    const visited = new Set();
    while (!visited.has(current)) {
      visited.add(current);
      const stat = fs.lstatSync(current, { throwIfNoEntry: false });
      if (stat && stat.isSymbolicLink()) {
        throw new StateMigrationError(
          'SYMLINK_DETECTED',
          `Refusing symbolic link in state path: ${current}`
        );
      }
      if (current === resolvedRoot) break;
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
    return;
  }

  // Without an explicit rootStopDir, verify the target itself and its immediate parent
  // directory so OS-level root aliases (e.g., /var -> /private/var on macOS) are tolerated
  // while symlinked files or symlinked parent directories are still rejected.
  for (const candidate of [resolvedTarget, path.dirname(resolvedTarget)]) {
    const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
    if (stat && stat.isSymbolicLink()) {
      throw new StateMigrationError(
        'SYMLINK_DETECTED',
        `Refusing symbolic link in state path: ${candidate}`
      );
    }
  }
}

function ensurePrivateDir(dirPath, rootStopDir = null) {
  assertNoSymlinkInChain(dirPath, rootStopDir);
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(dirPath);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new StateMigrationError('UNSAFE_STATE', `Expected private directory at ${dirPath}`);
  }
  if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
    fs.chmodSync(dirPath, 0o700);
  }
}

export function writeFileAtomicVerified(filePath, content, rootStopDir = null, beforeRename = null) {
  const absTarget = path.resolve(filePath);
  const dir = path.dirname(absTarget);
  ensurePrivateDir(dir, rootStopDir);
  assertNoSymlinkInChain(absTarget, dir);

  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  const expectedDigest = sha256Hex(bytes);
  const tmpPath = path.join(dir, `.tmp-union-migration-${process.pid}-${randomUUID()}`);
  const fd = fs.openSync(tmpPath, 'wx', 0o600);
  let renamed = false;
  try {
    try {
      let offset = 0;
      while (offset < bytes.length) {
        offset += fs.writeSync(fd, bytes, offset, bytes.length - offset);
      }
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const stagedBytes = fs.readFileSync(tmpPath);
    if (sha256Hex(stagedBytes) !== expectedDigest) {
      throw new StateMigrationError('UNVERIFIED_PERSIST', `Staged digest mismatch for ${absTarget}`);
    }
    beforeRename?.();
    fs.renameSync(tmpPath, absTarget);
    renamed = true;
    if (process.platform !== 'win32') {
      fs.chmodSync(absTarget, 0o600);
    }
  } finally {
    if (!renamed) {
      fs.rmSync(tmpPath, { force: true });
    }
  }

  const verifiedBytes = fs.readFileSync(absTarget);
  const actualDigest = sha256Hex(verifiedBytes);
  if (actualDigest !== expectedDigest) {
    throw new StateMigrationError(
      'UNVERIFIED_PERSIST',
      `Persisted digest verification failed for ${absTarget}`
    );
  }
  return { path: absTarget, sha256: actualDigest, bytes: verifiedBytes.length };
}

function readJsonSafe(filePath, rootStopDir = null) {
  assertNoSymlinkInChain(filePath, rootStopDir);
  const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (!stat) return { exists: false, value: undefined };
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new StateMigrationError('UNSAFE_STATE', `Non-regular file at ${filePath}`);
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  try {
    return { exists: true, raw, sha256: sha256Hex(raw), value: JSON.parse(raw) };
  } catch (err) {
    throw new StateMigrationError(
      'CORRUPT_STATE',
      `Invalid JSON in ${filePath}: ${err.message}`
    );
  }
}

function readTextSafe(filePath, rootStopDir = null) {
  assertNoSymlinkInChain(filePath, rootStopDir);
  const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (!stat) return { exists: false, raw: undefined, sha256: undefined };
  if (stat.isSymbolicLink()) {
    throw new StateMigrationError('SYMLINK_DETECTED', `Refusing symbolic link at ${filePath}`);
  }
  if (!stat.isFile()) {
    throw new StateMigrationError('UNSAFE_STATE', `Non-regular file at ${filePath}`);
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  return { exists: true, raw, sha256: sha256Hex(raw) };
}

function assertTreeHasNoSymlinks(dirPath, rootStopDir = dirPath) {
  const absDir = path.resolve(dirPath);
  const topStat = fs.lstatSync(absDir, { throwIfNoEntry: false });
  if (!topStat) return;
  if (topStat.isSymbolicLink()) {
    throw new StateMigrationError('SYMLINK_DETECTED', `Refusing symbolic link in state path: ${absDir}`);
  }
  assertNoSymlinkInChain(absDir, rootStopDir);
  if (!topStat.isDirectory()) return;

  const stack = [absDir];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current);
    for (const name of entries) {
      const fullPath = path.join(current, name);
      const st = fs.lstatSync(fullPath, { throwIfNoEntry: false });
      if (!st) continue;
      if (st.isSymbolicLink()) {
        throw new StateMigrationError(
          'SYMLINK_DETECTED',
          `Refusing symbolic link in state path: ${fullPath}`
        );
      }
      if (st.isDirectory()) {
        stack.push(fullPath);
      }
    }
  }
}

function sweepStaleTempFiles(dirPath, rootStopDir = dirPath, shared = false) {
  if (!dirPath) return 0;
  const absDir = path.resolve(dirPath);
  const topStat = fs.lstatSync(absDir, { throwIfNoEntry: false });
  if (!topStat) return 0;
  if (topStat.isSymbolicLink()) {
    throw new StateMigrationError('SYMLINK_DETECTED', `Refusing symbolic link in state path: ${absDir}`);
  }
  assertNoSymlinkInChain(absDir, rootStopDir);
  if (!topStat.isDirectory()) return 0;

  let removed = 0;
  const stack = [absDir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const name of fs.readdirSync(current)) {
      const fullPath = path.join(current, name);
      const st = fs.lstatSync(fullPath, { throwIfNoEntry: false });
      if (!st) continue;
      if (st.isSymbolicLink()) {
        throw new StateMigrationError(
          'SYMLINK_DETECTED',
          `Refusing symbolic link in state path: ${fullPath}`
        );
      }
      if (st.isDirectory()) {
        if (!shared) stack.push(fullPath);
      } else if (st.isFile() && name.startsWith('.tmp-')) {
        const owner = /^\.tmp-union-migration-(\d+)-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.exec(name);
        if (shared && !owner) continue;
        if (owner) {
          try { process.kill(Number(owner[1]), 0); continue; }
          catch (error) { if (error.code !== 'ESRCH') continue; }
        }
        fs.unlinkSync(fullPath);
        removed += 1;
      }
    }
  }
  return removed;
}

export function stripJsoncComments(content) {
  let out = '';
  let inString = false;
  let stringEscape = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    const next = content[i + 1];

    if (inLineComment) {
      if (ch === '\n' || ch === '\r') {
        inLineComment = false;
        out += ch;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      } else if (ch === '\n') {
        out += ch;
      }
      continue;
    }
    if (inString) {
      out += ch;
      if (stringEscape) {
        stringEscape = false;
      } else if (ch === '\\') {
        stringEscape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
    } else if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

export function parseKeybindingsJsonc(jsonc) {
  if (typeof jsonc !== 'string' || !jsonc.trim()) return [];
  const cleaned = stripJsoncComments(jsonc).replace(/,\s*([\]}])/g, '$1').trim();
  if (!cleaned) return [];
  const parsed = JSON.parse(cleaned);
  if (!Array.isArray(parsed)) {
    throw new StateMigrationError('CORRUPT_STATE', 'keybindings.json must contain a JSON array');
  }
  return parsed;
}

export function isUnikeysManagedBinding(item) {
  return Boolean(item && typeof item === 'object' && item._unikeys === true);
}

export function mergeKeybindingsPreservingUser(existingJsonc, unikeysItems) {
  const parsed = parseKeybindingsJsonc(existingJsonc);
  const userEntries = parsed.filter((item) => !isUnikeysManagedBinding(item));
  const managedEntries = [];
  const seen = new Set();

  for (const raw of Array.isArray(unikeysItems) ? unikeysItems : []) {
    if (!raw || typeof raw !== 'object' || !raw.key || !raw.command) continue;
    const entry = {
      key: String(raw.key).trim().toLowerCase().replace(/\s+/g, ''),
      command: String(raw.command).trim(),
      _unikeys: true,
    };
    if (raw.when) entry.when = String(raw.when);
    if (raw.args !== undefined) entry.args = raw.args;
    const dedupKey = JSON.stringify([entry.key, entry.command, entry.when ?? null, entry.args ?? null]);
    if (!seen.has(dedupKey)) {
      seen.add(dedupKey);
      managedEntries.push(entry);
    }
  }

  return `${JSON.stringify([...userEntries, ...managedEntries], null, 2)}\n`;
}

/**
 * Legacy draft key helpers aligned byte-for-byte with vscode-unimap/src/localDraft.ts
 * and vscode-unimap/src/typeDrafts.ts.
 */
export function computeLegacyRecoveryDraftFilename(kind, scope, filePath) {
  const identity = JSON.stringify([kind, scope, filePath]);
  return `${sha256Hex(identity)}.json`;
}

export function computeLegacyTypeScopeDigest(endpoint, workspace) {
  return sha256Hex(JSON.stringify([endpoint, workspace]));
}

export function computeLegacyTypeDraftFilename(typeId) {
  return `${sha256Hex(typeId)}.json`;
}

/**
 * Strict (user, workspace, module) isolated storage router.
 */
export class SubpluginIsolatedStorage {
  constructor(stateRoot, options = {}) {
    if (!stateRoot || typeof stateRoot !== 'string' || !path.isAbsolute(stateRoot)) {
      throw new StateMigrationError(
        'INVALID_INPUT',
        'stateRoot must be an absolute filesystem path'
      );
    }
    this.stateRoot = path.resolve(stateRoot);
    this.allowedModules = options.allowedModules ? new Set(options.allowedModules) : null;
  }

  resolveScopeDir(scope) {
    const norm = normalizeIsolationScope(scope);
    if (this.allowedModules && !this.allowedModules.has(norm.moduleId)) {
      throw new StateMigrationError(
        'INVALID_IDENTITY',
        `Unknown subplugin moduleId: ${norm.moduleId}`
      );
    }
    const baseDir = path.join(this.stateRoot, 'subplugins');
    const scopeDir = path.join(baseDir, norm.scopeDigest);
    if (!scopeDir.startsWith(`${baseDir}${path.sep}`)) {
      throw new StateMigrationError('ISOLATION_VIOLATION', 'Scope path escaped storage root');
    }
    return { norm, scopeDir };
  }

  resolveEntryFile(scope, namespace, entryKey) {
    const { norm, scopeDir } = this.resolveScopeDir(scope);
    const ns = ensureSafeNonEmptyId(namespace, 'namespace');
    if (typeof entryKey !== 'string' || entryKey.length === 0 || entryKey.includes('\0')) {
      throw new StateMigrationError('INVALID_INPUT', 'entryKey must be a non-empty string');
    }
    const entryDigest = sha256Hex(JSON.stringify([ns, entryKey]));
    const filePath = path.join(scopeDir, ns, `${entryDigest}.json`);
    if (!filePath.startsWith(`${scopeDir}${path.sep}`)) {
      throw new StateMigrationError('ISOLATION_VIOLATION', 'Entry path escaped scope directory');
    }
    return { norm, scopeDir, ns, entryDigest, filePath };
  }

  writeEntry(scope, namespace, entryKey, value, meta = {}) {
    const { norm, scopeDir, ns, entryDigest, filePath } = this.resolveEntryFile(
      scope,
      namespace,
      entryKey
    );
    ensurePrivateDir(scopeDir, this.stateRoot);
    const scopeMetaPath = path.join(scopeDir, 'scope.json');
    if (!fs.existsSync(scopeMetaPath)) {
      writeFileAtomicVerified(
        scopeMetaPath,
        formatCanonicalJson({
          schemaVersion: SCHEMA_VERSION,
          userId: norm.userId,
          workspaceId: norm.workspaceId,
          moduleId: norm.moduleId,
          scopeDigest: norm.scopeDigest,
        }),
        this.stateRoot
      );
    } else {
      const existingMeta = readJsonSafe(scopeMetaPath, this.stateRoot).value;
      if (
        existingMeta?.userId !== norm.userId ||
        existingMeta?.workspaceId !== norm.workspaceId ||
        existingMeta?.moduleId !== norm.moduleId
      ) {
        throw new StateMigrationError(
          'ISOLATION_VIOLATION',
          'Scope metadata mismatch on isolated storage directory'
        );
      }
    }

    const record = {
      schemaVersion: SCHEMA_VERSION,
      scope: {
        userId: norm.userId,
        workspaceId: norm.workspaceId,
        moduleId: norm.moduleId,
        scopeDigest: norm.scopeDigest,
      },
      namespace: ns,
      entryKey,
      entryDigest,
      meta: canonicalizeValue(meta),
      value: canonicalizeValue(value),
    };
    const serialized = formatCanonicalJson(record);
    assertNoPlaintextSecretInText(serialized, `isolated storage ${ns}/${entryKey}`);
    const receipt = writeFileAtomicVerified(filePath, serialized, this.stateRoot);
    return {
      scopeDigest: norm.scopeDigest,
      entryDigest,
      filePath: receipt.path,
      sha256: receipt.sha256,
    };
  }

  readEntry(scope, namespace, entryKey) {
    const { norm, filePath } = this.resolveEntryFile(scope, namespace, entryKey);
    const loaded = readJsonSafe(filePath, this.stateRoot);
    if (!loaded.exists) return undefined;
    const rec = loaded.value;
    if (
      rec?.scope?.userId !== norm.userId ||
      rec?.scope?.workspaceId !== norm.workspaceId ||
      rec?.scope?.moduleId !== norm.moduleId ||
      rec?.entryKey !== entryKey
    ) {
      throw new StateMigrationError(
        'ISOLATION_VIOLATION',
        'Stored entry scope does not match requested (user, workspace, module)'
      );
    }
    return rec;
  }

  listEntries(scope, namespace) {
    const { norm, scopeDir } = this.resolveScopeDir(scope);
    const ns = ensureSafeNonEmptyId(namespace, 'namespace');
    const nsDir = path.join(scopeDir, ns);
    if (!fs.lstatSync(nsDir, { throwIfNoEntry: false })) return [];
    assertTreeHasNoSymlinks(nsDir, this.stateRoot);
    const out = [];
    for (const fileName of fs.readdirSync(nsDir).sort(cmp)) {
      if (!/^[0-9a-f]{64}\.json$/.test(fileName)) continue;
      const loaded = readJsonSafe(path.join(nsDir, fileName), this.stateRoot);
      const rec = loaded.value;
      if (
        rec?.scope?.userId !== norm.userId ||
        rec?.scope?.workspaceId !== norm.workspaceId ||
        rec?.scope?.moduleId !== norm.moduleId
      ) {
        throw new StateMigrationError('ISOLATION_VIOLATION', 'Cross-scope entry detected');
      }
      out.push({ ...rec, sha256: loaded.sha256, filePath: path.join(nsDir, fileName) });
    }
    return out;
  }

  deleteEntry(scope, namespace, entryKey) {
    const { filePath } = this.resolveEntryFile(scope, namespace, entryKey);
    assertNoSymlinkInChain(filePath, this.stateRoot);
    if (!fs.existsSync(filePath)) return false;
    fs.unlinkSync(filePath);
    return true;
  }

  /**
   * Bind an immutable handle for one subplugin instance so it can never probe or mutate
   * another user's, workspace's, or module's isolated storage.
   */
  bindModuleAccessor(boundScope, grantedCapabilities = ['storage.state']) {
    const bound = normalizeIsolationScope(boundScope);
    const caps = new Set(grantedCapabilities);
    if (!caps.has('storage.state')) {
      throw new StateMigrationError(
        'ISOLATION_VIOLATION',
        `Module ${bound.moduleId} lacks required storage.state capability`
      );
    }
    const assertSameBoundScope = (requestedScope) => {
      if (requestedScope === undefined) return bound;
      const req = normalizeIsolationScope(requestedScope);
      if (req.scopeDigest !== bound.scopeDigest) {
        throw new StateMigrationError(
          'ISOLATION_VIOLATION',
          `Cross-identity storage access denied: bound=${bound.scopeKey}, requested=${req.scopeKey}`
        );
      }
      return bound;
    };

    return Object.freeze({
      scope: bound,
      read: (namespace, entryKey, requestedScope) => {
        const s = assertSameBoundScope(requestedScope);
        return this.readEntry(s, namespace, entryKey);
      },
      write: (namespace, entryKey, value, meta, requestedScope) => {
        const s = assertSameBoundScope(requestedScope);
        return this.writeEntry(s, namespace, entryKey, value, meta);
      },
      list: (namespace, requestedScope) => {
        const s = assertSameBoundScope(requestedScope);
        return this.listEntries(s, namespace);
      },
      remove: (namespace, entryKey, requestedScope) => {
        const s = assertSameBoundScope(requestedScope);
        return this.deleteEntry(s, namespace, entryKey);
      },
    });
  }
}

export function assertNoPlaintextSecretInText(text, contextLabel = 'output') {
  for (const re of SENSITIVE_TEXT_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(text)) {
      throw new StateMigrationError(
        'PLAINTEXT_SECRET_FORBIDDEN',
        `Detected disallowed plaintext secret material in ${contextLabel}`
      );
    }
  }
}

/**
 * Mock Credential Service strictly enforcing:
 * 1. Zero startup keychain probes (probeCount stays 0 unless explicit user action occurs)
 * 2. Strict (userId, workspaceId, moduleId) isolation (zero cross-identity reuse)
 * 3. Zero plaintext secret exports
 * 4. Non-blocking re-auth refusal (user decline affects only that slot, never blocks sibling modules)
 */
export class MockCredentialService {
  constructor() {
    this._store = new Map(); // scopeDigest -> Map<secretKey, { scope, secretKey, value, updatedAt }>
    this._reauthState = new Map(); // `${scopeDigest}:${secretKey}` -> status record
    this.startupProbeCount = 0;
    this.keychainProbeLog = [];
    this.accessAuditLog = [];
  }

  /** Simulates startup check. Must NEVER be called during host startup or migration. */
  probeSystemKeychain(reason = 'startup') {
    this.startupProbeCount += 1;
    this.keychainProbeLog.push({ reason, at: new Date().toISOString() });
    throw new StateMigrationError(
      'ISOLATION_VIOLATION',
      `Startup system keychain probe is forbidden (${reason})`
    );
  }

  storeSecret(scope, secretKey, secretValue) {
    const norm = normalizeIsolationScope(scope);
    const key = String(secretKey ?? '').trim();
    const val = String(secretValue ?? '').trim();
    if (!key || !val) {
      throw new StateMigrationError('INVALID_INPUT', 'secretKey and secretValue must be non-empty');
    }
    let bucket = this._store.get(norm.scopeDigest);
    if (!bucket) {
      bucket = new Map();
      this._store.set(norm.scopeDigest, bucket);
    }
    bucket.set(key, {
      scope: norm,
      secretKey: key,
      value: val,
      updatedAt: new Date().toISOString(),
    });
    this._reauthState.set(`${norm.scopeDigest}:${key}`, {
      status: 'authorized',
      blocked: false,
      scope: norm,
      secretKey: key,
    });
    this.accessAuditLog.push({
      action: 'store',
      scopeKey: norm.scopeKey,
      secretKey: key,
      allowed: true,
    });
    return { ok: true, scopeDigest: norm.scopeDigest, secretKey: key };
  }

  getSecret(callerScope, secretKey, options = {}) {
    const caller = normalizeIsolationScope(callerScope);
    const key = String(secretKey ?? '').trim();
    if (!key) {
      throw new StateMigrationError('INVALID_INPUT', 'secretKey must be non-empty');
    }
    const bucket = this._store.get(caller.scopeDigest);
    const rec = bucket?.get(key);
    if (!rec) {
      // Explicitly verify whether another identity holds this key so audit logs record denial
      let crossIdentityFound = false;
      for (const [digest, otherBucket] of this._store.entries()) {
        if (digest !== caller.scopeDigest && otherBucket.has(key)) {
          crossIdentityFound = true;
          break;
        }
      }
      this.accessAuditLog.push({
        action: 'get',
        scopeKey: caller.scopeKey,
        secretKey: key,
        allowed: false,
        reason: crossIdentityFound ? 'IDENTITY_MISMATCH' : 'NOT_FOUND',
      });
      return {
        ok: false,
        allowed: false,
        reason: crossIdentityFound ? 'IDENTITY_MISMATCH' : 'NOT_FOUND',
        value: null,
      };
    }

    if (options.targetScope) {
      const target = normalizeIsolationScope(options.targetScope);
      if (target.scopeDigest !== caller.scopeDigest) {
        this.accessAuditLog.push({
          action: 'get-cross-scope',
          callerScopeKey: caller.scopeKey,
          targetScopeKey: target.scopeKey,
          secretKey: key,
          allowed: false,
          reason: 'IDENTITY_MISMATCH',
        });
        return { ok: false, allowed: false, reason: 'IDENTITY_MISMATCH', value: null };
      }
    }

    this.accessAuditLog.push({
      action: 'get',
      scopeKey: caller.scopeKey,
      secretKey: key,
      allowed: true,
    });
    return { ok: true, allowed: true, reason: 'OK', value: rec.value };
  }

  /**
   * Explicit user-initiated re-authorization workflow.
   * Declining never throws or blocks unrelated modules or non-secret config.
   */
  requestReauth({ scope, secretKey, promptHandler, userInitiated = false }) {
    if (!userInitiated) {
      throw new StateMigrationError(
        'ISOLATION_VIOLATION',
        'Re-auth prompt must be explicitly user-initiated, never automatic on startup'
      );
    }
    const norm = normalizeIsolationScope(scope);
    const key = String(secretKey ?? '').trim();
    const response =
      typeof promptHandler === 'function' ? promptHandler({ scope: norm, secretKey: key }) : { decision: 'decline' };

    if (!response || response.decision !== 'approve' || !String(response.secretValue || '').trim()) {
      const status = {
        ok: false,
        status: 'reauth-declined',
        blocked: false,
        scope: {
          userId: norm.userId,
          workspaceId: norm.workspaceId,
          moduleId: norm.moduleId,
          scopeDigest: norm.scopeDigest,
        },
        secretKey: key,
        nonBlockingFallback:
          'Credential slot remains unconfigured; unrelated modules and non-secret settings remain operational.',
      };
      this._reauthState.set(`${norm.scopeDigest}:${key}`, status);
      this.accessAuditLog.push({
        action: 'reauth',
        scopeKey: norm.scopeKey,
        secretKey: key,
        allowed: false,
        reason: 'REAUTH_DECLINED',
      });
      return status;
    }

    this.storeSecret(norm, key, String(response.secretValue).trim());
    return {
      ok: true,
      status: 'reauth-approved',
      blocked: false,
      scope: {
        userId: norm.userId,
        workspaceId: norm.workspaceId,
        moduleId: norm.moduleId,
        scopeDigest: norm.scopeDigest,
      },
      secretKey: key,
    };
  }

  getReauthStatus(scope, secretKey) {
    const norm = normalizeIsolationScope(scope);
    return (
      this._reauthState.get(`${norm.scopeDigest}:${secretKey}`) || {
        ok: false,
        status: 'reauth-required',
        blocked: false,
        scope: {
          userId: norm.userId,
          workspaceId: norm.workspaceId,
          moduleId: norm.moduleId,
          scopeDigest: norm.scopeDigest,
        },
        secretKey,
      }
    );
  }

  /** Export metadata ONLY — never plaintext values! */
  exportRedactedDescriptors(scope) {
    const norm = normalizeIsolationScope(scope);
    const bucket = this._store.get(norm.scopeDigest);
    if (!bucket) return [];
    const out = [];
    for (const [secretKey, rec] of [...bucket.entries()].sort((a, b) => cmp(a[0], b[0]))) {
      out.push({
        disposition: 're-auth-required',
        exportedPlaintext: false,
        redactedMarker: '[REDACTED_REAUTH_REQUIRED]',
        secretKey,
        scope: {
          userId: rec.scope.userId,
          workspaceId: rec.scope.workspaceId,
          moduleId: rec.scope.moduleId,
          scopeDigest: rec.scope.scopeDigest,
        },
        updatedAt: rec.updatedAt,
      });
    }
    return out;
  }
}

/**
 * Build full classification matrix from frozen v2-inventory.json.
 */
export function buildStateClassificationMatrix(inventory = loadFrozenInventory()) {
  const configCompat = [];
  for (const pkg of inventory.packages) {
    if (pkg.membership === 'aggregator') continue;
    const props = Array.isArray(pkg.contributions?.configuration) ? pkg.contributions.configuration : [];
    for (const prop of props) {
      const isSecretConfig = SECRET_BEARING_CONFIG_KEYS.includes(prop.key);
      configCompat.push({
        moduleId: pkg.moduleId,
        legacyExtensionId: pkg.legacyExtensionId,
        key: prop.key,
        type: prop.type,
        legacyPrefixes: pkg.configurationPrefixes || [],
        disposition: isSecretConfig ? 're-auth-required' : 'inheritable',
        exportPolicy: isSecretConfig ? 'redact-and-reauth' : 'preserve-verbatim',
        singleHostCompatible: true,
      });
    }
  }
  configCompat.sort((a, b) => cmp(a.key, b.key));

  // Classify every usageAudit touchpoint from v2-inventory.json
  const touchpointClassification = [];

  for (const entry of inventory.usageAudit.draftsAndBackups || []) {
    touchpointClassification.push({
      category: 'draftsAndBackups',
      directory: entry.directory,
      file: entry.file,
      line: entry.line,
      symbol: entry.symbol,
      detail: entry.detail,
      disposition: 'inheritable',
      migrationAction:
        entry.symbol === 'backupFile'
          ? 'preserve-unikeys-backup-and-merge-keybindings'
          : entry.symbol === 'workspaceConfigPath' || entry.symbol === 'backupPath'
            ? 'inherit-workspace-or-xdg-config'
            : 'migrate-to-isolated-draft-slot-retain-legacy-until-confirmed',
    });
  }

  for (const entry of inventory.usageAudit.workspaceState || []) {
    let disposition = 'explicit-export-import';
    let migrationAction = 'export-from-legacy-or-user-supplied-userDataDir';
    if (entry.symbol === 'webview.getState' || entry.symbol === 'webview.setState') {
      disposition = 'non-auto-recoverable';
      migrationAction = 'reset-ephemeral-webview-ui-state';
    } else if (entry.symbol === 'globalStorageUri') {
      disposition = 'inheritable';
      migrationAction = 'read-from-known-userDataDir-globalStorage-path';
    }
    touchpointClassification.push({
      category: 'workspaceState',
      directory: entry.directory,
      file: entry.file,
      line: entry.line,
      symbol: entry.symbol,
      detail: entry.detail,
      disposition,
      migrationAction,
    });
  }

  for (const entry of inventory.usageAudit.secretStorage || []) {
    touchpointClassification.push({
      category: 'secretStorage',
      directory: entry.directory,
      file: entry.file,
      line: entry.line,
      symbol: entry.symbol,
      detail: entry.detail,
      disposition: 're-auth-required',
      migrationAction: 'never-probe-startup-never-export-plaintext-prompt-on-explicit-use',
    });
  }

  const stateClassCatalog = [
    {
      id: 'settings-non-secret',
      disposition: 'inheritable',
      scope: 'user/workspace',
      modules: 'all-18',
      description: '60 non-secret configuration keys across 18 modules (preserving legacy prefixes unidataset.*, unidoc.*, unimaterials.*, uniconsole.*).',
      fallbackWhenMissing: 'Use frozen v2.0.0 schema defaults.',
    },
    {
      id: 'settings-server-token',
      disposition: 're-auth-required',
      scope: 'user/workspace/unimap',
      modules: ['unimap'],
      description: 'unimap.serverToken legacy config key; stripped/redacted on export and replaced by explicit scoped re-auth.',
      fallbackWhenMissing: 'Proceed with unauthenticated/local mode or explicit gateway re-auth.',
    },
    {
      id: 'keybindings-and-unikeys-bak',
      disposition: 'inheritable',
      scope: 'user/workspace',
      modules: ['unikeys', 'unimap', 'unianki', 'unidata', 'unioffice', 'unistorage'],
      description: 'User/keybindings.json, User/keybindings.json.unikeys-bak, .unimap/{shortcuts,unikeys}.json, and XDG unimap/unikeys.json.',
      fallbackWhenMissing: 'Keep existing user keybindings untouched; re-apply from .unimap/shortcuts.json if desired.',
    },
    {
      id: 'unimap-local-drafts',
      disposition: 'inheritable',
      scope: '(user, workspace, unimap)',
      modules: ['unimap', 'unidit'],
      description: 'globalStorage/union.unimap/{recovery-v1,type-drafts-v1} and .unimap/type-editor-backups; retained intact until target save is verified.',
      fallbackWhenMissing: 'If legacy globalStorageUri is unavailable, prompt user for legacy userDataDir or export snapshot.',
    },
    {
      id: 'legacy-mementos',
      disposition: 'explicit-export-import',
      scope: '(user, workspace, module)',
      modules: ['uniagents', 'unimap', 'uniidentity', 'uniskills', 'unitime', 'unipapers'],
      description: 'workspaceState/globalState keys bound to legacy extension IDs (uniagents.connectedSlotIds, unimap.activeWorkingDir, uniidentity.localMounts, uniskills.localMounts, unitime.timeZone, unipapers.annotationRectsCache.v1).',
      fallbackWhenMissing: 'Single host cannot assume direct access to another extension Memento; export from legacy version or import explicit JSON bundle / re-pick mounts & timezone.',
    },
    {
      id: 'secret-storage-and-tokens',
      disposition: 're-auth-required',
      scope: '(user, workspace, module)',
      modules: ['uniagents', 'unimap', 'unimcp'],
      description: 'VS Code SecretStorage keys (uniagents.apiKey.*, uniagents.dshKey.*) and gateway session tokens.',
      fallbackWhenMissing: 'Never probe keychain at startup; prompt only on explicit use; refusal never blocks unrelated modules.',
    },
    {
      id: 'ephemeral-webview-and-memory',
      disposition: 'non-auto-recoverable',
      scope: 'session',
      modules: ['uniagents', 'unipapers', 'unikeys', 'unimap'],
      description: 'Webview vscode.getState/setState UI fold/tab state, in-memory caches (slotModelCache), and unflushed host dirty tabs.',
      fallbackWhenMissing: 'Re-open panels with default UI layout.',
    },
  ];

  const dispositionCounts = {
    inheritable: touchpointClassification.filter((x) => x.disposition === 'inheritable').length,
    'explicit-export-import': touchpointClassification.filter(
      (x) => x.disposition === 'explicit-export-import'
    ).length,
    're-auth-required': touchpointClassification.filter((x) => x.disposition === 're-auth-required')
      .length,
    'non-auto-recoverable': touchpointClassification.filter(
      (x) => x.disposition === 'non-auto-recoverable'
    ).length,
  };

  return {
    schemaVersion: SCHEMA_VERSION,
    baselineCommit: inventory.baseline.commit,
    moduleCount: inventory.packages.filter((p) => p.membership !== 'aggregator').length,
    configKeysTotal: configCompat.length,
    configInheritableCount: configCompat.filter((c) => c.disposition === 'inheritable').length,
    configReauthCount: configCompat.filter((c) => c.disposition === 're-auth-required').length,
    configCompatibility: configCompat,
    touchpointAuditSummary: inventory.usageAudit.summary,
    classifiedTouchpointCount: touchpointClassification.length,
    touchpointDispositionCounts: dispositionCounts,
    touchpoints: touchpointClassification,
    stateClassCatalog,
  };
}

/**
 * Inspect legacy settings, keybindings, .unikeys-bak, .unimap files, recovery-v1,
 * type-drafts-v1, and optional explicit export bundle WITHOUT mutating anything.
 */
export function previewStateMigration(options) {
  const {
    userId,
    workspaceId,
    legacyUserDataDir = null,
    legacyGlobalStorageDir = null,
    workspaceDir = null,
    xdgConfigDir = null,
    targetUserDataDir = null,
    targetStateRoot,
    explicitExportBundle = null,
    inventoryPath = DEFAULT_INVENTORY_PATH,
    planId = null,
  } = options || {};

  const uId = ensureSafeNonEmptyId(userId, 'userId');
  const wId = ensureSafeNonEmptyId(workspaceId, 'workspaceId');
  if (!targetStateRoot || !path.isAbsolute(targetStateRoot)) {
    throw new StateMigrationError('INVALID_INPUT', 'targetStateRoot must be an absolute path');
  }

  const inventory = loadFrozenInventory(inventoryPath);
  const configMatrix = buildStateClassificationMatrix(inventory);
  const configKeyMap = new Map(configMatrix.configCompatibility.map((c) => [c.key, c]));

  const items = [];
  const warnings = [];
  let secretsDetectedCount = 0;

  // Pre-scan all source/target trees recursively so symlinked auxiliary or backup entries
  // (e.g. User/keybindings.json.unikeys-bak) are rejected before any read or copy.
  if (legacyUserDataDir) {
    assertNoSymlinkInChain(legacyUserDataDir, legacyUserDataDir);
    assertTreeHasNoSymlinks(path.join(legacyUserDataDir, 'User'), legacyUserDataDir);
  }
  if (legacyGlobalStorageDir) {
    assertTreeHasNoSymlinks(legacyGlobalStorageDir, legacyGlobalStorageDir);
  }
  if (workspaceDir) {
    assertNoSymlinkInChain(workspaceDir, workspaceDir);
    assertTreeHasNoSymlinks(path.join(workspaceDir, '.unimap'), workspaceDir);
  }
  if (xdgConfigDir) {
    assertNoSymlinkInChain(xdgConfigDir, xdgConfigDir);
    assertTreeHasNoSymlinks(path.join(xdgConfigDir, 'unimap'), xdgConfigDir);
  }
  if (targetUserDataDir) {
    assertNoSymlinkInChain(targetUserDataDir, targetUserDataDir);
    assertTreeHasNoSymlinks(path.join(targetUserDataDir, 'User'), targetUserDataDir);
  }

  // 1. Legacy VS Code settings.json (if legacyUserDataDir provided)
  if (legacyUserDataDir) {
    const legacySettingsPath = path.join(legacyUserDataDir, 'User', 'settings.json');
    if (fs.lstatSync(legacySettingsPath, { throwIfNoEntry: false })) {
      const loaded = readJsonSafe(legacySettingsPath, legacyUserDataDir);
      const rawSettings = loaded.value;
      if (!rawSettings || typeof rawSettings !== 'object' || Array.isArray(rawSettings)) {
        throw new StateMigrationError('CORRUPT_STATE', 'Legacy settings.json must be a JSON object');
      }
      const migratedSettings = {};
      const redactedSecretKeys = [];
      for (const [key, val] of Object.entries(rawSettings)) {
        const meta = configKeyMap.get(key);
        if (SECRET_BEARING_CONFIG_KEYS.includes(key)) {
          if (val !== undefined && val !== null && String(val).trim() !== '') {
            secretsDetectedCount += 1;
            redactedSecretKeys.push(key);
          }
          continue;
        }
        if (meta) {
          migratedSettings[key] = val;
        }
      }
      if (redactedSecretKeys.length > 0) {
        items.push({
          id: `config:redacted:${sha256Hex(legacySettingsPath)}`,
          kind: 'config-secret-excluded',
          moduleId: 'unimap',
          disposition: 're-auth-required',
          sourcePath: legacySettingsPath,
          redactedKeys: redactedSecretKeys,
          exportedPlaintext: false,
          action: 'skip-plaintext-secret-require-reauth',
        });
      }
      items.push({
        id: `config:settings:${sha256Hex(legacySettingsPath)}`,
        kind: 'settings',
        moduleId: 'union',
        disposition: 'inheritable',
        sourcePath: legacySettingsPath,
        targetPath: targetUserDataDir
          ? path.join(targetUserDataDir, 'User', 'settings.json')
          : null,
        targetScope: { userId: uId, workspaceId: wId, moduleId: 'union' },
        payload: migratedSettings,
        sha256: sha256Hex(formatCanonicalJson(migratedSettings)),
        action: 'merge-inheritable-settings',
      });
    }
  }

  // 2. Legacy User/keybindings.json & .unikeys-bak
  if (legacyUserDataDir) {
    const legacyKbPath = path.join(legacyUserDataDir, 'User', 'keybindings.json');
    const legacyBakPath = `${legacyKbPath}.unikeys-bak`;
    const targetKbPath = targetUserDataDir
      ? path.join(targetUserDataDir, 'User', 'keybindings.json')
      : legacyKbPath;

    const loadedKb = readTextSafe(legacyKbPath, legacyUserDataDir);
    const loadedBak = readTextSafe(legacyBakPath, legacyUserDataDir);
    if (loadedKb.exists) {
      const parsedKb = parseKeybindingsJsonc(loadedKb.raw);
      items.push({
        id: `keybindings:user:${sha256Hex(legacyKbPath)}`,
        kind: 'keybindings',
        moduleId: 'unikeys',
        disposition: 'inheritable',
        sourcePath: legacyKbPath,
        backupSourcePath: loadedBak.exists ? legacyBakPath : null,
        backupSha256: loadedBak.exists ? loadedBak.sha256 : null,
        targetPath: targetKbPath,
        targetBackupPath: `${targetKbPath}.unikeys-bak`,
        targetScope: { userId: uId, workspaceId: wId, moduleId: 'unikeys' },
        entryCount: parsedKb.length,
        rawText: loadedKb.raw,
        sha256: loadedKb.sha256,
        action: 'preserve-user-keybindings-and-unikeys-bak',
      });
    } else if (loadedBak.exists) {
      items.push({
        id: `keybindings:bak-only:${sha256Hex(legacyBakPath)}`,
        kind: 'keybindings-backup-only',
        moduleId: 'unikeys',
        disposition: 'inheritable',
        sourcePath: legacyBakPath,
        targetPath: `${targetKbPath}.unikeys-bak`,
        targetScope: { userId: uId, workspaceId: wId, moduleId: 'unikeys' },
        rawText: loadedBak.raw,
        sha256: loadedBak.sha256,
        action: 'preserve-unikeys-backup',
      });
    }
  }

  // 3. Workspace .unimap/{shortcuts.json, unikeys.json} & XDG unimap/unikeys.json
  if (workspaceDir) {
    for (const rel of ['.unimap/shortcuts.json', '.unimap/unikeys.json']) {
      const src = path.join(workspaceDir, rel);
      if (fs.existsSync(src)) {
        const loaded = readJsonSafe(src, workspaceDir);
        items.push({
          id: `workspace-config:${rel}:${loaded.sha256}`,
          kind: 'workspace-config',
          moduleId: 'unikeys',
          disposition: 'inheritable',
          sourcePath: src,
          relPath: rel,
          targetScope: { userId: uId, workspaceId: wId, moduleId: 'unikeys' },
          payload: loaded.value,
          sha256: loaded.sha256,
          action: 'copy-to-isolated-storage-preserve-source',
        });
      }
    }
  }

  if (xdgConfigDir) {
    const xdgUnikeys = path.join(xdgConfigDir, 'unimap', 'unikeys.json');
    if (fs.existsSync(xdgUnikeys)) {
      const loaded = readJsonSafe(xdgUnikeys, xdgConfigDir);
      items.push({
        id: `xdg-config:unikeys:${loaded.sha256}`,
        kind: 'global-unikeys-config',
        moduleId: 'unikeys',
        disposition: 'inheritable',
        sourcePath: xdgUnikeys,
        targetScope: { userId: uId, workspaceId: wId, moduleId: 'unikeys' },
        payload: loaded.value,
        sha256: loaded.sha256,
        action: 'copy-to-isolated-storage-preserve-source',
      });
    }
  }

  // 4. Legacy globalStorage/union.unimap drafts (recovery-v1 & type-drafts-v1)
  const unimapStorageDir =
    legacyGlobalStorageDir ||
    (legacyUserDataDir ? path.join(legacyUserDataDir, 'User', 'globalStorage', 'union.unimap') : null);

  if (unimapStorageDir && fs.existsSync(unimapStorageDir)) {
    const recoveryDir = path.join(unimapStorageDir, 'recovery-v1');
    if (fs.existsSync(recoveryDir)) {
      assertNoSymlinkInChain(recoveryDir, unimapStorageDir);
      for (const fname of fs.readdirSync(recoveryDir).sort(cmp)) {
        if (!/^[0-9a-f]{64}\.json$/.test(fname)) continue;
        const src = path.join(recoveryDir, fname);
        const loaded = readJsonSafe(src, unimapStorageDir);
        const rec = loaded.value;
        if (!rec || typeof rec.version !== 'string' || !rec.version || !Object.hasOwn(rec, 'value')) {
          throw new StateMigrationError('CORRUPT_DRAFT', `Malformed recovery-v1 draft at ${src}`);
        }
        const entryKey = `recovery-v1:${fname}:${rec.version}`;
        items.push({
          id: `draft:recovery-v1:${fname}`,
          kind: 'recovery-draft',
          moduleId: 'unimap',
          disposition: 'inheritable',
          sourcePath: src,
          draftFileName: fname,
          draftVersion: rec.version,
          targetScope: { userId: uId, workspaceId: wId, moduleId: 'unimap' },
          entryKey,
          payload: rec,
          sha256: loaded.sha256,
          action: 'migrate-draft-retain-legacy-until-confirmed-persist',
        });
      }
    }

    const typeDraftsDir = path.join(unimapStorageDir, 'type-drafts-v1');
    if (fs.existsSync(typeDraftsDir)) {
      assertNoSymlinkInChain(typeDraftsDir, unimapStorageDir);
      for (const scopeHash of fs.readdirSync(typeDraftsDir).sort(cmp)) {
        if (!/^[0-9a-f]{64}$/.test(scopeHash)) continue;
        const scopeSubdir = path.join(typeDraftsDir, scopeHash);
        if (!fs.lstatSync(scopeSubdir).isDirectory()) continue;
        for (const fname of fs.readdirSync(scopeSubdir).sort(cmp)) {
          if (!/^[0-9a-f]{64}\.json$/.test(fname)) continue;
          const src = path.join(scopeSubdir, fname);
          const loaded = readJsonSafe(src, unimapStorageDir);
          const draft = loaded.value;
          if (
            !draft ||
            typeof draft.typeId !== 'string' ||
            computeLegacyTypeDraftFilename(draft.typeId) !== fname ||
            !Number.isSafeInteger(draft.version) ||
            typeof draft.revision !== 'string'
          ) {
            throw new StateMigrationError('CORRUPT_DRAFT', `Malformed type-drafts-v1 file at ${src}`);
          }
          items.push({
            id: `draft:type-drafts-v1:${scopeHash}:${fname}`,
            kind: 'type-draft',
            moduleId: 'unimap',
            disposition: 'inheritable',
            sourcePath: src,
            scopeHash,
            draftFileName: fname,
            typeId: draft.typeId,
            draftVersion: draft.version,
            targetScope: { userId: uId, workspaceId: wId, moduleId: 'unimap' },
            entryKey: `type-drafts-v1:${scopeHash}:${draft.typeId}`,
            payload: draft,
            sha256: loaded.sha256,
            action: 'migrate-draft-retain-legacy-until-confirmed-persist',
          });
        }
      }
    }
  } else if (legacyUserDataDir) {
    warnings.push({
      code: 'LEGACY_UNIMAP_STORAGE_ABSENT',
      disposition: 'explicit-export-import',
      message:
        'Legacy union.unimap globalStorage directory not found; if drafts exist in another profile, supply --legacy-global-storage or an explicit export bundle.',
    });
  }

  // 5. Explicit export bundle (mementos, synthetic drafts with directory-disambiguated file paths, redacted secrets)
  if (explicitExportBundle !== null && explicitExportBundle !== undefined) {
    if (typeof explicitExportBundle !== 'object' || Array.isArray(explicitExportBundle)) {
      throw new StateMigrationError('INVALID_INPUT', 'explicitExportBundle must be an object');
    }
    const serializedCheck = JSON.stringify(explicitExportBundle);
    assertNoPlaintextSecretInText(serializedCheck, 'explicitExportBundle');

    const mementos = Array.isArray(explicitExportBundle.mementos)
      ? explicitExportBundle.mementos
      : [];
    for (const m of mementos) {
      const modId = ensureSafeNonEmptyId(m.moduleId, 'memento.moduleId');
      const key = ensureSafeNonEmptyId(m.key, 'memento.key');
      const stateKind = m.stateKind === 'globalState' ? 'globalState' : 'workspaceState';
      items.push({
        id: `memento:${modId}:${stateKind}:${key}`,
        kind: 'memento',
        moduleId: modId,
        stateKind,
        key,
        disposition: 'explicit-export-import',
        targetScope: { userId: uId, workspaceId: wId, moduleId: modId },
        entryKey: `${stateKind}:${key}`,
        payload: m.value,
        sha256: sha256Hex(formatCanonicalJson({ moduleId: modId, stateKind, key, value: m.value })),
        action: 'import-to-isolated-storage',
      });
    }

    const explicitDrafts = Array.isArray(explicitExportBundle.drafts)
      ? explicitExportBundle.drafts
      : [];
    for (const d of explicitDrafts) {
      const modId = ensureSafeNonEmptyId(d.moduleId || 'unimap', 'draft.moduleId');
      const docPath = String(d.documentPath || '');
      if (!docPath || docPath.includes('\0')) {
        throw new StateMigrationError('INVALID_INPUT', 'draft.documentPath must be non-empty');
      }
      // Directory-qualified identity prevents same-name files in different directories from colliding.
      const qualifiedKey = `doc-draft:${sha256Hex(docPath)}`;
      items.push({
        id: `explicit-draft:${modId}:${sha256Hex(docPath)}`,
        kind: 'explicit-recovery-draft',
        moduleId: modId,
        disposition: 'inheritable',
        documentPath: docPath,
        fileName: path.basename(docPath),
        draftVersion: String(d.version || 'v1'),
        targetScope: { userId: uId, workspaceId: wId, moduleId: modId },
        entryKey: qualifiedKey,
        payload: {
          documentPath: docPath,
          fileName: path.basename(docPath),
          version: String(d.version || 'v1'),
          content: d.content,
          sourceSha256: sha256Hex(String(d.content ?? '')),
        },
        sha256: sha256Hex(formatCanonicalJson({ docPath, version: d.version || 'v1', content: d.content })),
        action: 'migrate-draft-retain-legacy-until-confirmed-persist',
      });
    }

    if (Array.isArray(explicitExportBundle.reauthDescriptors)) {
      for (const desc of explicitExportBundle.reauthDescriptors) {
        items.push({
          id: `reauth:${desc.moduleId}:${desc.secretKey}`,
          kind: 'reauth-descriptor',
          moduleId: ensureSafeNonEmptyId(desc.moduleId, 'reauth.moduleId'),
          disposition: 're-auth-required',
          secretKey: String(desc.secretKey),
          exportedPlaintext: false,
          targetScope: { userId: uId, workspaceId: wId, moduleId: desc.moduleId },
          action: 'require-explicit-user-reauth',
        });
      }
    }
  } else {
    warnings.push({
      code: 'MEMENTO_REQUIRES_EXPLICIT_EXPORT',
      disposition: 'explicit-export-import',
      message:
        'Single host cannot directly read legacy extension workspaceState/globalState APIs; supply an explicit export bundle or re-configure mounts/timezone.',
    });
  }

  items.sort((a, b) => cmp(a.id, b.id));
  const computedPlanId =
    planId ||
    `plan-${sha256Hex(
      formatCanonicalJson({
        uId,
        wId,
        itemIds: items.map((i) => [i.id, i.sha256 || null]),
      })
    ).slice(0, 16)}`;

  return {
    schemaVersion: SCHEMA_VERSION,
    planId: computedPlanId,
    userId: uId,
    workspaceId: wId,
    targetStateRoot: path.resolve(targetStateRoot),
    dryRun: true,
    startupKeychainProbed: false,
    secretsDetectedCount,
    summary: {
      totalItems: items.length,
      inheritable: items.filter((i) => i.disposition === 'inheritable').length,
      explicitExportImport: items.filter((i) => i.disposition === 'explicit-export-import').length,
      reAuthRequired: items.filter((i) => i.disposition === 're-auth-required').length,
    },
    warnings,
    items,
  };
}

/**
 * Export legacy/isolated state bundle WITHOUT ever exporting plaintext secrets.
 */
export function exportMigrationBundle({
  userId,
  workspaceId,
  storage,
  credentialService = null,
  mementos = [],
  drafts = [],
  settings = {},
  modules = ['uniagents', 'unimap', 'unikeys', 'unidata', 'uniidentity', 'uniskills', 'unitime', 'unipapers'],
}) {
  const uId = ensureSafeNonEmptyId(userId, 'userId');
  const wId = ensureSafeNonEmptyId(workspaceId, 'workspaceId');

  const safeSettings = {};
  const redactedConfigSecrets = [];
  for (const [key, value] of Object.entries(settings || {})) {
    if (SECRET_BEARING_CONFIG_KEYS.includes(key)) {
      if (value !== undefined && value !== null && String(value).trim() !== '') {
        redactedConfigSecrets.push(key);
      }
      continue;
    }
    safeSettings[key] = value;
  }

  const reauthDescriptors = [];
  if (credentialService) {
    for (const moduleId of modules) {
      const descs = credentialService.exportRedactedDescriptors({
        userId: uId,
        workspaceId: wId,
        moduleId,
      });
      reauthDescriptors.push(...descs);
    }
  }

  for (const k of redactedConfigSecrets) {
    reauthDescriptors.push({
      disposition: 're-auth-required',
      exportedPlaintext: false,
      redactedMarker: '[REDACTED_REAUTH_REQUIRED]',
      secretKey: k,
      scope: { userId: uId, workspaceId: wId, moduleId: 'unimap' },
    });
  }

  const isolatedRecords = {};
  if (storage) {
    for (const moduleId of modules) {
      const entries = storage.listEntries({ userId: uId, workspaceId: wId, moduleId }, 'migrated');
      if (entries.length > 0) {
        isolatedRecords[moduleId] = entries.map((e) => ({
          entryKey: e.entryKey,
          value: e.value,
          sha256: e.sha256,
        }));
      }
    }
  }

  const bundle = {
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    userId: uId,
    workspaceId: wId,
    exportedPlaintextSecrets: false,
    settings: safeSettings,
    mementos,
    drafts,
    isolatedRecords,
    reauthDescriptors,
  };

  assertNoPlaintextSecretInText(formatCanonicalJson(bundle), 'exportMigrationBundle');
  return bundle;
}

// Only targets that this migration actually wrote may be undone. In particular,
// a user's existing .unikeys-bak is observed but never owned by the migration.
function migrationWrites(journal) {
  const writes = new Map();
  for (const rec of Object.values(journal.completedItems)) {
    if (rec.targetFile) writes.set(rec.targetFile, rec.writtenSha256);
  }
  for (const [file, snapshot] of Object.entries(journal.fileBackups)) {
    if (snapshot.createdSha256) writes.set(file, snapshot.createdSha256);
  }
  return writes;
}

function migrationTargetDigest(file, root) {
  const stop = file.startsWith(path.join(root, 'subplugins') + path.sep) ? root : null;
  assertNoSymlinkInChain(file, stop);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw new StateMigrationError('CONFLICT', 'Migration target is not a regular file.');
  return sha256Hex(fs.readFileSync(file));
}

function verifyMigrationWrite(file, digest, root) {
  if (migrationTargetDigest(file, root) !== digest) {
    throw new StateMigrationError('CONFLICT',
      `Migration target changed or was removed: ${file}. Preserve the current revision and reconcile it with the migration snapshot before retrying.`);
  }
}

/**
 * Execute state migration atomically and idempotently with write-ahead journal,
 * legacy source retention, and rollback support.
 *
 * Accepts optional `faultInjector(stage, item, index)` for testing interrupted writes.
 */
export function executeStateMigration(options) {
  const {
    targetStateRoot,
    faultInjector = null,
    credentialService = null,
  } = options || {};

  if (credentialService && credentialService.startupProbeCount !== 0) {
    throw new StateMigrationError(
      'ISOLATION_VIOLATION',
      'Credential service already recorded startup probe before migration'
    );
  }

  const plan = previewStateMigration(options);
  const absStateRoot = plan.targetStateRoot;
  ensurePrivateDir(absStateRoot);

  const inventory = loadFrozenInventory(options?.inventoryPath || DEFAULT_INVENTORY_PATH);
  const knownModules = new Set(inventory.packages.map((p) => p.moduleId));
  const storage = new SubpluginIsolatedStorage(absStateRoot, { allowedModules: knownModules });

  const migrationDir = path.join(absStateRoot, 'migrations', plan.planId);
  ensurePrivateDir(migrationDir, absStateRoot);
  const journalPath = path.join(migrationDir, 'journal.json');
  const snapshotsDir = path.join(migrationDir, 'snapshots');
  ensurePrivateDir(snapshotsDir, absStateRoot);

  const previous = fs.existsSync(journalPath) ? readJsonSafe(journalPath, absStateRoot).value : null;
  if (previous?.status === 'rolling-back') {
    throw new StateMigrationError('CONFLICT', 'Resume the interrupted rollback before migrating this plan again.');
  }

  // Clean up any leftover .tmp-* files across all migration/target directories before resuming.
  assertTreeHasNoSymlinks(migrationDir, absStateRoot);
  sweepStaleTempFiles(migrationDir, absStateRoot);

  const subpluginsRoot = path.join(absStateRoot, 'subplugins');
  assertTreeHasNoSymlinks(subpluginsRoot, absStateRoot);
  sweepStaleTempFiles(subpluginsRoot, absStateRoot);

  if (options?.targetUserDataDir) {
    const absTargetUserData = path.resolve(options.targetUserDataDir);
    assertTreeHasNoSymlinks(absTargetUserData, absTargetUserData);
  }
  const seenTargetDirs = new Set();
  for (const item of plan.items) {
    for (const tp of [item.targetPath, item.targetBackupPath]) {
      if (!tp) continue;
      const parentDir = path.dirname(path.resolve(tp));
      if (seenTargetDirs.has(parentDir)) continue;
      seenTargetDirs.add(parentDir);
      assertTreeHasNoSymlinks(parentDir, parentDir);
      sweepStaleTempFiles(parentDir, parentDir, true);
    }
  }

  const journal = previous && previous.status !== 'rolled-back' ? previous : {
        schemaVersion: SCHEMA_VERSION,
        planId: plan.planId,
        userId: plan.userId,
        workspaceId: plan.workspaceId,
        status: 'in-progress',
        completedItems: {},
        fileBackups: {},
        draftCleanupReceipts: [],
      };

  // Retrying a plan must not silently re-import over later edits either.
  const completedWrites = migrationWrites(journal);
  const verifyPending = file => {
    const snapshot = journal.fileBackups[file];
    if (!snapshot) throw new StateMigrationError('CONFLICT', 'A migration target changed before it could be snapshotted.');
    if (snapshot.existed) verifyMigrationWrite(file, snapshot.originalSha256, absStateRoot);
    else if (fs.lstatSync(file, { throwIfNoEntry: false })) {
      throw new StateMigrationError('CONFLICT', 'A file was created after the migration snapshot. Preserve it before retrying.');
    }
  };
  for (const [file, digest] of completedWrites) verifyMigrationWrite(file, digest, absStateRoot);
  for (const file of Object.keys(journal.fileBackups)) {
    if (!completedWrites.has(file)) verifyPending(file);
  }

  const persistJournal = () => {
    writeFileAtomicVerified(journalPath, formatCanonicalJson(journal), absStateRoot);
  };

  const snapshotTargetFile = (targetFile) => {
    if (journal.fileBackups[targetFile]) return;
    const loadedTarget = readTextSafe(targetFile);
    if (loadedTarget.exists) {
      if (path.basename(targetFile) === 'settings.json') {
        const settings = readJsonSafe(targetFile).value;
        if (SECRET_BEARING_CONFIG_KEYS.some(key => String(settings[key] ?? '').trim())) {
          throw new StateMigrationError('PLAINTEXT_SECRET_FORBIDDEN', 'Cannot snapshot a profile containing a plaintext credential');
        }
        assertNoPlaintextSecretInText(loadedTarget.raw, 'settings snapshot');
      }
      const snapName = `${sha256Hex(targetFile)}.bak`;
      const snapPath = path.join(snapshotsDir, snapName);
      const snapReceipt = writeFileAtomicVerified(snapPath, loadedTarget.raw, absStateRoot);
      journal.fileBackups[targetFile] = {
        existed: true,
        snapshotPath: snapPath,
        originalSha256: loadedTarget.sha256,
        snapshotSha256: snapReceipt.sha256,
      };
    } else {
      journal.fileBackups[targetFile] = { existed: false };
    }
    persistJournal();
  };

  const createBackup = (file, bytes) => {
    verifyPending(file);
    const receipt = writeFileAtomicVerified(file, bytes);
    journal.fileBackups[file].createdSha256 = receipt.sha256;
    persistJournal();
  };

  let skippedVerifiedCount = 0;
  let appliedCount = 0;

  for (let idx = 0; idx < plan.items.length; idx++) {
    const item = plan.items[idx];
    const existingRecord = journal.completedItems[item.id];
    if (existingRecord && existingRecord.itemSha256 === (item.sha256 || null)) {
      // Verify the target still matches before trusting idempotent skip
      if (existingRecord.targetFile && fs.existsSync(existingRecord.targetFile)) {
        const currentSha = sha256Hex(fs.readFileSync(existingRecord.targetFile, 'utf8'));
        if (currentSha === existingRecord.writtenSha256) {
          skippedVerifiedCount += 1;
          continue;
        }
      } else if (existingRecord.disposition === 're-auth-required' || existingRecord.status === 'in-place') {
        skippedVerifiedCount += 1;
        continue;
      }
    }

    if (typeof faultInjector === 'function') {
      faultInjector('before-item', item, idx);
    }

    if (item.disposition === 're-auth-required') {
      journal.completedItems[item.id] = {
        disposition: item.disposition,
        itemSha256: item.sha256 || null,
        status: 'reauth-required-recorded',
        exportedPlaintext: false,
      };
      persistJournal();
      appliedCount += 1;
      continue;
    }

    if (item.kind === 'settings' && item.targetPath) {
      // The original profile already contains these settings. Do not duplicate its credentials.
      if (path.resolve(item.sourcePath) === path.resolve(item.targetPath)) {
        journal.completedItems[item.id] = { disposition: item.disposition, itemSha256: item.sha256, status: 'in-place' };
        persistJournal();
        skippedVerifiedCount += 1;
        continue;
      }
      snapshotTargetFile(item.targetPath);
      const existingSettings = fs.existsSync(item.targetPath)
        ? readJsonSafe(item.targetPath).value
        : {};
      const merged = { ...existingSettings, ...item.payload };
      if (typeof faultInjector === 'function') {
        faultInjector('mid-write', item, idx);
      }
      verifyPending(item.targetPath);
      const receipt = writeFileAtomicVerified(item.targetPath, formatCanonicalJson(merged));
      journal.completedItems[item.id] = {
        disposition: item.disposition,
        itemSha256: item.sha256,
        targetFile: receipt.path,
        writtenSha256: receipt.sha256,
      };
      persistJournal();
      appliedCount += 1;
      continue;
    }

    if (item.kind === 'keybindings' && item.targetPath) {
      snapshotTargetFile(item.targetPath);
      if (!readTextSafe(item.targetBackupPath).exists) snapshotTargetFile(item.targetBackupPath);

      // Preserve pre-existing .unikeys-bak if present on source or target; otherwise back up current target.
      if (item.backupSourcePath) {
        const bakLoaded = readTextSafe(
          item.backupSourcePath,
          options?.legacyUserDataDir || path.dirname(item.backupSourcePath)
        );
        if (bakLoaded.exists) {
          if (item.backupSha256 && bakLoaded.sha256 !== item.backupSha256) {
            throw new StateMigrationError(
              'CORRUPT_STATE',
              `Backup source digest changed during migration: ${item.backupSourcePath}`
            );
          }
          if (!readTextSafe(item.targetBackupPath).exists) {
            createBackup(item.targetBackupPath, bakLoaded.raw);
          }
        }
      } else {
        const curKbLoaded = readTextSafe(item.targetPath);
        if (curKbLoaded.exists && !readTextSafe(item.targetBackupPath).exists) {
          createBackup(item.targetBackupPath, curKbLoaded.raw);
        }
      }

      const sourceBindings = parseKeybindingsJsonc(item.rawText);
      const sourceUnikeysOnly = sourceBindings.filter(isUnikeysManagedBinding);
      const targetLoaded = readTextSafe(item.targetPath);
      const targetExistingRaw = targetLoaded.exists ? targetLoaded.raw : '[]';

      // Preserve user non-_unikeys entries from both target and legacy source without duplicates
      const targetNonUnikeys = parseKeybindingsJsonc(targetExistingRaw).filter(
        (b) => !isUnikeysManagedBinding(b)
      );
      const sourceNonUnikeys = sourceBindings.filter((b) => !isUnikeysManagedBinding(b));
      const combinedUser = [];
      const seenUser = new Set();
      for (const b of [...targetNonUnikeys, ...sourceNonUnikeys]) {
        const k = JSON.stringify(canonicalizeValue(b));
        if (!seenUser.has(k)) {
          seenUser.add(k);
          combinedUser.push(b);
        }
      }
      const mergedText = mergeKeybindingsPreservingUser(
        JSON.stringify(combinedUser),
        sourceUnikeysOnly
      );

      if (typeof faultInjector === 'function') {
        faultInjector('mid-write', item, idx);
      }
      verifyPending(item.targetPath);
      const receipt = writeFileAtomicVerified(item.targetPath, mergedText);
      journal.completedItems[item.id] = {
        disposition: item.disposition,
        itemSha256: item.sha256,
        targetFile: receipt.path,
        writtenSha256: receipt.sha256,
      };
      persistJournal();
      appliedCount += 1;
      continue;
    }

    if (item.kind === 'keybindings-backup-only' && item.targetPath) {
      snapshotTargetFile(item.targetPath);
      if (typeof faultInjector === 'function') {
        faultInjector('mid-write', item, idx);
      }
      verifyPending(item.targetPath);
      const receipt = writeFileAtomicVerified(item.targetPath, item.rawText);
      journal.completedItems[item.id] = {
        disposition: item.disposition,
        itemSha256: item.sha256,
        targetFile: receipt.path,
        writtenSha256: receipt.sha256,
      };
      persistJournal();
      appliedCount += 1;
      continue;
    }

    // All drafts, workspace-configs, xdg-configs, and explicit mementos go into strict (user, workspace, module) isolated storage
    const entryKey = item.entryKey || item.id;
    const entryFile = storage.resolveEntryFile(item.targetScope, 'migrated', entryKey).filePath;
    snapshotTargetFile(entryFile);
    if (typeof faultInjector === 'function') {
      faultInjector('mid-write', item, idx);
    }
    verifyPending(entryFile);
    const receipt = storage.writeEntry(item.targetScope, 'migrated', entryKey, item.payload, {
      kind: item.kind,
      disposition: item.disposition,
      sourcePath: item.sourcePath || null,
      documentPath: item.documentPath || null,
      draftVersion: item.draftVersion ?? null,
      sourceSha256: item.sha256 || null,
      legacyRetained: true,
    });
    journal.completedItems[item.id] = {
      disposition: item.disposition,
      itemSha256: item.sha256 || null,
      targetFile: receipt.filePath,
      writtenSha256: receipt.sha256,
      scopeDigest: receipt.scopeDigest,
      entryKey,
    };
    persistJournal();
    appliedCount += 1;

    if (typeof faultInjector === 'function') {
      faultInjector('after-item', item, idx);
    }
  }

  journal.status = 'verified';
  journal.verifiedAt = new Date().toISOString();
  persistJournal();

  return {
    ok: true,
    planId: plan.planId,
    status: 'verified',
    journalPath,
    appliedCount,
    skippedVerifiedCount,
    totalItems: plan.items.length,
    legacyRetained: true,
    startupKeychainProbed: credentialService ? credentialService.startupProbeCount > 0 : false,
  };
}

/**
 * Clean up a recovery draft ONLY after target document persistence has been
 * explicitly confirmed and verified by SHA-256 readback (and version match).
 */
export function confirmPersistAndCleanupDraft({
  targetDocumentPath,
  expectedTargetSha256,
  persistedConfirmed,
  draftFilePath = null,
  expectedDraftVersion = null,
  isolatedStorage = null,
  scope = null,
  isolatedEntryKey = null,
}) {
  if (persistedConfirmed !== true) {
    throw new StateMigrationError(
      'UNVERIFIED_PERSIST',
      'Cannot clean recovery draft: persistedConfirmed must be strictly true'
    );
  }
  if (!targetDocumentPath || !fs.existsSync(targetDocumentPath)) {
    throw new StateMigrationError(
      'UNVERIFIED_PERSIST',
      `Cannot clean recovery draft: persisted target missing at ${targetDocumentPath}`
    );
  }
  assertNoSymlinkInChain(targetDocumentPath);
  const actualTargetBytes = fs.readFileSync(targetDocumentPath);
  const actualTargetSha256 = sha256Hex(actualTargetBytes);
  if (!expectedTargetSha256 || actualTargetSha256 !== expectedTargetSha256) {
    throw new StateMigrationError(
      'UNVERIFIED_PERSIST',
      `Cannot clean recovery draft: target SHA-256 mismatch (expected=${expectedTargetSha256}, actual=${actualTargetSha256})`
    );
  }

  let legacyDraftCleaned = false;
  if (draftFilePath && fs.existsSync(draftFilePath)) {
    assertNoSymlinkInChain(draftFilePath);
    const draftRec = readJsonSafe(draftFilePath).value;
    const actualVersion = draftRec?.version;
    if (
      expectedDraftVersion !== null &&
      expectedDraftVersion !== undefined &&
      String(actualVersion) !== String(expectedDraftVersion)
    ) {
      throw new StateMigrationError(
        'CONFLICT',
        `Recovery draft version changed concurrently (expected=${expectedDraftVersion}, actual=${actualVersion}); draft retained`
      );
    }
    const retiredPath = `${draftFilePath}.${randomUUID()}.retiring`;
    fs.renameSync(draftFilePath, retiredPath);
    try {
      const retiredRec = readJsonSafe(retiredPath).value;
      if (
        expectedDraftVersion !== null &&
        expectedDraftVersion !== undefined &&
        String(retiredRec?.version) !== String(expectedDraftVersion)
      ) {
        fs.linkSync(retiredPath, draftFilePath);
        throw new StateMigrationError('CONFLICT', 'Concurrent draft write detected during retire');
      }
    } finally {
      fs.rmSync(retiredPath, { force: true });
    }
    legacyDraftCleaned = true;
  }

  let isolatedDraftCleaned = false;
  if (isolatedStorage && scope && isolatedEntryKey) {
    isolatedDraftCleaned = isolatedStorage.deleteEntry(scope, 'migrated', isolatedEntryKey);
  }

  return {
    ok: true,
    verifiedTargetSha256: actualTargetSha256,
    legacyDraftCleaned,
    isolatedDraftCleaned,
  };
}

/**
 * Roll back a migration plan using its snapshots & journal, preserving legacy sources.
 */
export function rollbackStateMigration({ targetStateRoot, planId }) {
  if (!targetStateRoot || !path.isAbsolute(targetStateRoot)) {
    throw new StateMigrationError('INVALID_INPUT', 'targetStateRoot must be an absolute path');
  }
  const pid = ensureSafeNonEmptyId(planId, 'planId');
  const absRoot = path.resolve(targetStateRoot);
  const migrationDir = path.join(absRoot, 'migrations', pid);
  const journalPath = path.join(migrationDir, 'journal.json');
  if (!fs.existsSync(journalPath)) {
    throw new StateMigrationError('ROLLBACK_FAILED', `Migration journal not found: ${journalPath}`);
  }
  const journal = readJsonSafe(journalPath, absRoot).value;
  if (journal.status === 'rolled-back') {
    return { ok: true, planId: pid, status: 'rolled-back', restoredFiles: 0, removedTargets: 0 };
  }
  const snapshotsDir = path.join(migrationDir, 'snapshots');
  const verifiedSnapshots = [];

  // Phase 1: Verify all backup snapshots (symlink safety + path confinement + SHA-256)
  // before mutating any target file.
  for (const [targetFile, backupInfo] of Object.entries(journal.fileBackups || {})) {
    assertNoSymlinkInChain(targetFile);
    if (backupInfo.existed) {
      if (!backupInfo.snapshotPath || typeof backupInfo.snapshotPath !== 'string') {
        throw new StateMigrationError('ROLLBACK_FAILED', `Missing snapshotPath for ${targetFile}`);
      }
      const absSnap = path.resolve(backupInfo.snapshotPath);
      if (!absSnap.startsWith(`${snapshotsDir}${path.sep}`)) {
        throw new StateMigrationError(
          'ISOLATION_VIOLATION',
          `Backup snapshot path escaped snapshots directory: ${absSnap}`
        );
      }
      assertNoSymlinkInChain(absSnap, absRoot);
      const snapStat = fs.lstatSync(absSnap, { throwIfNoEntry: false });
      if (!snapStat || !snapStat.isFile() || snapStat.isSymbolicLink()) {
        throw new StateMigrationError('ROLLBACK_FAILED', `Backup snapshot missing or unsafe: ${absSnap}`);
      }
      const rawBytes = fs.readFileSync(absSnap);
      const actualSha256 = sha256Hex(rawBytes);
      if (
        typeof backupInfo.originalSha256 !== 'string' ||
        !/^[0-9a-f]{64}$/.test(backupInfo.originalSha256) ||
        actualSha256 !== backupInfo.originalSha256 ||
        (backupInfo.snapshotSha256 && actualSha256 !== backupInfo.snapshotSha256)
      ) {
        throw new StateMigrationError(
          'BACKUP_TAMPERED',
          `Backup snapshot SHA_MISMATCH for ${targetFile}: expected=${backupInfo.originalSha256}, actual=${actualSha256}`
        );
      }
      verifiedSnapshots.push({ targetFile, existed: true, rawBytes });
    } else {
      verifiedSnapshots.push({ targetFile, existed: false });
    }
  }

  const writes = migrationWrites(journal);
  const snapshots = new Map(verifiedSnapshots.map(entry => [entry.targetFile, entry]));
  const progress = journal.status === 'rolling-back' ? journal.rollback : {};
  const persist = () => writeFileAtomicVerified(journalPath, formatCanonicalJson(journal), absRoot);
  if (!progress || typeof progress !== 'object' || Array.isArray(progress) ||
      Object.keys(progress).some(file => !writes.has(file))) {
    throw new StateMigrationError('ROLLBACK_FAILED', 'Invalid rollback progress.');
  }

  // Preflight all files before changing any. Only a durable per-file intent
  // allows accepting a restored digest (null = previously absent) on retry.
  const steps = [];
  for (const [file, digest] of writes) {
    const entry = snapshots.get(file);
    if (!entry && !path.resolve(file).startsWith(path.join(absRoot, 'subplugins') + path.sep)) {
      throw new StateMigrationError('ROLLBACK_FAILED', `Missing pre-migration snapshot for ${file}`);
    }
    const goal = entry?.existed ? sha256Hex(entry.rawBytes) : null;
    const record = progress[file];
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest) ||
        (record !== undefined && (record?.fromSha256 !== digest || record.toSha256 !== goal ||
          !['intent', 'complete'].includes(record.phase)))) {
      throw new StateMigrationError('ROLLBACK_FAILED', `Invalid rollback receipt for ${file}`);
    }
    const restored = record?.phase === 'complete' ||
      (record?.phase === 'intent' && migrationTargetDigest(file, absRoot) === goal);
    verifyMigrationWrite(file, restored ? goal : digest, absRoot);
    steps.push({ file, digest, goal, entry, restored });
  }
  journal.status = 'rolling-back';
  journal.rollback = progress;
  let restoredFiles = 0;
  let removedTargets = 0;
  for (const { file, digest, goal, entry, restored } of steps) {
    if (progress[file]?.phase === 'complete') continue;
    if (!restored) {
      progress[file] = { phase: 'intent', fromSha256: digest, toSha256: goal };
      persist();
      const verifyCurrent = () => verifyMigrationWrite(file, digest, absRoot);
      verifyCurrent();
      if (entry?.existed) {
        writeFileAtomicVerified(file, entry.rawBytes, null, verifyCurrent);
        restoredFiles += 1;
      } else {
        fs.unlinkSync(file);
        removedTargets += 1;
      }
    }
    verifyMigrationWrite(file, goal, absRoot);
    progress[file].phase = 'complete';
    persist();
  }
  for (const { file, goal } of steps) verifyMigrationWrite(file, goal, absRoot);

  journal.status = 'rolled-back';
  journal.rolledBackAt = new Date().toISOString();
  persist();

  return {
    ok: true,
    planId: pid,
    status: 'rolled-back',
    restoredFiles,
    removedTargets,
  };
}

function parseCliArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--json') args.json = true;
    else if (token === '--classify') args.classify = true;
    else if (token === '--preview') args.preview = true;
    else if (token === '--migrate') args.migrate = true;
    else if (token === '--rollback') args.rollback = true;
    else if (token === '--user') args.userId = argv[++i];
    else if (token === '--workspace-id') args.workspaceId = argv[++i];
    else if (token === '--legacy-user-data') args.legacyUserDataDir = argv[++i];
    else if (token === '--legacy-global-storage') args.legacyGlobalStorageDir = argv[++i];
    else if (token === '--workspace') args.workspaceDir = argv[++i];
    else if (token === '--xdg-config') args.xdgConfigDir = argv[++i];
    else if (token === '--target-user-data') args.targetUserDataDir = argv[++i];
    else if (token === '--target-state') args.targetStateRoot = argv[++i];
    else if (token === '--bundle') args.bundlePath = argv[++i];
    else if (token === '--plan-id') args.planId = argv[++i];
    else if (token === '--inventory') args.inventoryPath = argv[++i];
    else args._.push(token);
  }
  return args;
}

function runCli(argv = process.argv.slice(2)) {
  const args = parseCliArgs(argv);
  const modeCount = [args.classify, args.preview, args.migrate, args.rollback].filter(Boolean).length;
  if (modeCount !== 1 || args._.length > 0) {
    const msg =
      'Usage: state-migration.mjs (--classify | --preview | --migrate | --rollback) [options] [--json]';
    if (args.json) {
      process.stdout.write(`${JSON.stringify({ ok: false, error: msg })}\n`);
    } else {
      process.stderr.write(`${msg}\n`);
    }
    return 2;
  }

  try {
    let result;
    if (args.classify) {
      const inv = loadFrozenInventory(args.inventoryPath || DEFAULT_INVENTORY_PATH);
      result = buildStateClassificationMatrix(inv);
    } else if (args.rollback) {
      result = rollbackStateMigration({
        targetStateRoot: args.targetStateRoot,
        planId: args.planId,
      });
    } else {
      const bundle = args.bundlePath
        ? readJsonSafe(path.resolve(args.bundlePath)).value
        : null;
      const opts = {
        userId: args.userId,
        workspaceId: args.workspaceId,
        legacyUserDataDir: args.legacyUserDataDir ? path.resolve(args.legacyUserDataDir) : null,
        legacyGlobalStorageDir: args.legacyGlobalStorageDir
          ? path.resolve(args.legacyGlobalStorageDir)
          : null,
        workspaceDir: args.workspaceDir ? path.resolve(args.workspaceDir) : null,
        xdgConfigDir: args.xdgConfigDir ? path.resolve(args.xdgConfigDir) : null,
        targetUserDataDir: args.targetUserDataDir ? path.resolve(args.targetUserDataDir) : null,
        targetStateRoot: args.targetStateRoot ? path.resolve(args.targetStateRoot) : '',
        explicitExportBundle: bundle,
        inventoryPath: args.inventoryPath || DEFAULT_INVENTORY_PATH,
        planId: args.planId || null,
      };
      result = args.preview ? previewStateMigration(opts) : executeStateMigration(opts);
    }

    if (args.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(
        `${args.classify ? `Classified ${result.moduleCount} modules, ${result.configKeysTotal} config keys, ${result.classifiedTouchpointCount} runtime touchpoints` : JSON.stringify(result)}\n`
      );
    }
    return 0;
  } catch (err) {
    const payload = {
      ok: false,
      code: err instanceof StateMigrationError ? err.code : 'UNEXPECTED_ERROR',
      message: sanitizeMessage(err?.message || String(err)),
    };
    if (args.json) {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      process.stderr.write(`[${payload.code}] ${payload.message}\n`);
    }
    return 1;
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  process.exitCode = runCli();
}
