import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DISPOSITION_CLASSES,
  MockCredentialService,
  SECRET_BEARING_CONFIG_KEYS,
  StateMigrationError,
  SubpluginIsolatedStorage,
  buildStateClassificationMatrix,
  computeLegacyRecoveryDraftFilename,
  computeLegacyTypeDraftFilename,
  computeLegacyTypeScopeDigest,
  confirmPersistAndCleanupDraft,
  executeStateMigration,
  exportMigrationBundle,
  loadFrozenInventory,
  mergeKeybindingsPreservingUser,
  previewStateMigration,
  rollbackStateMigration,
  sha256Hex,
} from './state-migration.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const CLI_PATH = path.join(HERE, 'state-migration.mjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
}

function collectAllStrings(val, out = []) {
  if (typeof val === 'string') {
    out.push(val);
  } else if (Array.isArray(val)) {
    for (const item of val) collectAllStrings(item, out);
  } else if (val && typeof val === 'object') {
    for (const [k, v] of Object.entries(val)) {
      out.push(k);
      collectAllStrings(v, out);
    }
  }
  return out;
}

test('positive: classification matrix reconciles 18 modules, 61 config keys, and 51 state touchpoints from v2-inventory.json', () => {
  const inventory = loadFrozenInventory();
  const matrix = buildStateClassificationMatrix(inventory);

  assert.equal(matrix.baselineCommit, 'eb591d9d827809bdcde2fe52616fee65a1194c87');
  assert.equal(matrix.moduleCount, 18);
  assert.equal(matrix.configKeysTotal, 61);
  assert.equal(matrix.configInheritableCount, 60);
  assert.equal(matrix.configReauthCount, 1);
  assert.deepEqual(SECRET_BEARING_CONFIG_KEYS, ['unimap.serverToken']);

  // Verify legacy namespace prefixes are preserved in config compatibility table
  const keys = new Set(matrix.configCompatibility.map((c) => c.key));
  for (const expectedKey of [
    'unidataset.serverUrl',
    'unidoc.serverUrl',
    'unimaterials.serverUrl',
    'unistorage.serverUrl',
    'unikeys.keymap',
    'unimap.serverToken',
    'uniagents.modelProfiles',
    'unimcp.enableIpcServer',
  ]) {
    assert.ok(keys.has(expectedKey), `Missing config key ${expectedKey}`);
  }

  // Reconcile draftsAndBackups (14) + workspaceState (26) + secretStorage (11) = 51 state touchpoints
  assert.equal(matrix.classifiedTouchpointCount, 51);
  assert.equal(matrix.touchpointAuditSummary.total, 175);
  assert.equal(
    matrix.touchpointDispositionCounts.inheritable +
      matrix.touchpointDispositionCounts['explicit-export-import'] +
      matrix.touchpointDispositionCounts['re-auth-required'] +
      matrix.touchpointDispositionCounts['non-auto-recoverable'],
    51
  );
  assert.equal(matrix.touchpointDispositionCounts['re-auth-required'], 11);
  assert.equal(matrix.touchpointDispositionCounts['non-auto-recoverable'], 6); // 6 webview getState/setState

  for (const item of matrix.stateClassCatalog) {
    assert.ok(DISPOSITION_CLASSES.includes(item.disposition));
  }
});

test('positive & negative: (user, workspace, module) isolated storage separates tuples and rejects escapes/symlinks', () => {
  const root = makeTempDir('union-95-iso-');
  try {
    const stateRoot = path.join(root, 'state');
    const storage = new SubpluginIsolatedStorage(stateRoot, {
      allowedModules: ['unimap', 'unidata', 'uniagents'],
    });

    const scopeA1 = { userId: 'alice', workspaceId: 'ws-alpha', moduleId: 'unimap' };
    const scopeB1 = { userId: 'bob', workspaceId: 'ws-alpha', moduleId: 'unimap' };
    const scopeA2 = { userId: 'alice', workspaceId: 'ws-beta', moduleId: 'unimap' };
    const scopeA1OtherMod = { userId: 'alice', workspaceId: 'ws-alpha', moduleId: 'unidata' };

    storage.writeEntry(scopeA1, 'memento', 'activeDir', { dir: '/ws/alpha' });
    storage.writeEntry(scopeB1, 'memento', 'activeDir', { dir: '/ws/bob' });
    storage.writeEntry(scopeA2, 'memento', 'activeDir', { dir: '/ws/beta' });
    storage.writeEntry(scopeA1OtherMod, 'memento', 'activeDir', { dir: '/ws/unidata' });

    assert.deepEqual(storage.readEntry(scopeA1, 'memento', 'activeDir').value, { dir: '/ws/alpha' });
    assert.deepEqual(storage.readEntry(scopeB1, 'memento', 'activeDir').value, { dir: '/ws/bob' });
    assert.deepEqual(storage.readEntry(scopeA2, 'memento', 'activeDir').value, { dir: '/ws/beta' });
    assert.deepEqual(storage.readEntry(scopeA1OtherMod, 'memento', 'activeDir').value, {
      dir: '/ws/unidata',
    });

    // Bound module accessor cannot read/write across user, workspace, or module
    const aliceUnimap = storage.bindModuleAccessor(scopeA1, ['storage.state']);
    assert.deepEqual(aliceUnimap.read('memento', 'activeDir').value, { dir: '/ws/alpha' });
    assert.throws(
      () => aliceUnimap.read('memento', 'activeDir', scopeB1),
      (err) => err instanceof StateMigrationError && err.code === 'ISOLATION_VIOLATION'
    );
    assert.throws(
      () => aliceUnimap.read('memento', 'activeDir', scopeA2),
      (err) => err instanceof StateMigrationError && err.code === 'ISOLATION_VIOLATION'
    );
    assert.throws(
      () => aliceUnimap.write('memento', 'hijack', { bad: true }, {}, scopeA1OtherMod),
      (err) => err instanceof StateMigrationError && err.code === 'ISOLATION_VIOLATION'
    );

    // Module without storage.state capability cannot bind storage
    assert.throws(
      () => storage.bindModuleAccessor(scopeA1, ['view.render']),
      (err) => err instanceof StateMigrationError && err.code === 'ISOLATION_VIOLATION'
    );

    // Path traversal & unknown module rejected
    assert.throws(
      () => storage.writeEntry({ userId: '../escape', workspaceId: 'ws', moduleId: 'unimap' }, 'm', 'k', 1),
      (err) => err instanceof StateMigrationError && err.code === 'INVALID_IDENTITY'
    );
    assert.throws(
      () => storage.writeEntry({ userId: 'alice', workspaceId: 'ws', moduleId: 'unknown-mod' }, 'm', 'k', 1),
      (err) => err instanceof StateMigrationError && err.code === 'INVALID_IDENTITY'
    );

    // Symlink escape rejected
    const outsideFile = path.join(root, 'outside.json');
    fs.writeFileSync(outsideFile, '{"leak":true}', 'utf8');
    const evilNs = path.join(stateRoot, 'subplugins');
    const aliceDir = storage.resolveScopeDir(scopeA1).scopeDir;
    const symTarget = path.join(aliceDir, 'evil-ns');
    fs.symlinkSync(root, symTarget);
    assert.throws(
      () => storage.listEntries(scopeA1, 'evil-ns'),
      (err) => err instanceof StateMigrationError && err.code === 'SYMLINK_DETECTED'
    );
    assert.ok(fs.existsSync(evilNs));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('positive: dry-run preview, legacy drafts, same-name files in different dirs, keybindings.unikeys-bak, and full rollback', () => {
  const root = makeTempDir('union-95-mig-');
  try {
    const legacyUserData = path.join(root, 'legacy-user-data');
    const targetUserData = path.join(root, 'target-user-data');
    const workspaceDir = path.join(root, 'workspace');
    const xdgConfigDir = path.join(root, 'xdg');
    const targetStateRoot = path.join(root, 'target-state');

    fs.mkdirSync(path.join(legacyUserData, 'User', 'globalStorage', 'union.unimap', 'recovery-v1'), {
      recursive: true,
    });
    fs.mkdirSync(path.join(targetUserData, 'User'), { recursive: true });
    fs.mkdirSync(path.join(workspaceDir, '.unimap'), { recursive: true });
    fs.mkdirSync(path.join(xdgConfigDir, 'unimap'), { recursive: true });

    // Legacy settings.json including legacy namespace + secret serverToken (must NOT migrate plaintext secret!)
    fs.writeFileSync(
      path.join(legacyUserData, 'User', 'settings.json'),
      JSON.stringify({
        'unidataset.serverUrl': 'http://127.0.0.1:19100',
        'unidoc.theme': 'academic',
        'unimaterials.serverUrl': 'http://127.0.0.1:19100',
        'unimap.serverToken': 'sk-legacy-secret-token-should-not-copy',
      }),
      'utf8'
    );

    // Legacy keybindings.json (JSONC with comments) + existing .unikeys-bak
    const legacyKbPath = path.join(legacyUserData, 'User', 'keybindings.json');
    const legacyBakPath = `${legacyKbPath}.unikeys-bak`;
    fs.writeFileSync(
      legacyKbPath,
      `// user comment\n[\n  { "key": "ctrl+k", "command": "user.customAction" },\n  { "key": "alt+u", "command": "unikeys.leader", "_unikeys": true }\n]\n`,
      'utf8'
    );
    const originalBakContent = '[{"key":"ctrl+1","command":"user.preUnikeysBackup"}]\n';
    fs.writeFileSync(legacyBakPath, originalBakContent, 'utf8');

    // Pre-existing target keybindings.json & .unikeys-bak so rollback must restore them byte-for-byte
    const targetKbPath = path.join(targetUserData, 'User', 'keybindings.json');
    const targetPreKb = '[{"key":"ctrl+j","command":"target.existingCustom"}]\n';
    fs.writeFileSync(targetKbPath, targetPreKb, 'utf8');

    // Workspace & XDG unikeys config
    fs.writeFileSync(
      path.join(workspaceDir, '.unimap', 'shortcuts.json'),
      JSON.stringify({ version: 1, activeProfile: 'academic', profiles: { academic: { name: 'academic', keybindings: [] } } }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(workspaceDir, '.unimap', 'unikeys.json'),
      JSON.stringify({ version: 1, mode: 'vim' }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(xdgConfigDir, 'unimap', 'unikeys.json'),
      JSON.stringify({ version: 1, leader: 'alt+u' }),
      'utf8'
    );

    // Same-name files in different directories inside legacy recovery-v1!
    const fileA = path.join(workspaceDir, 'dir-a', 'notes.um');
    const fileB = path.join(workspaceDir, 'dir-b', 'notes.um');
    const draftAName = computeLegacyRecoveryDraftFilename('vault', 'ws-1', fileA);
    const draftBName = computeLegacyRecoveryDraftFilename('vault', 'ws-1', fileB);
    assert.notEqual(draftAName, draftBName);

    const recoveryDir = path.join(legacyUserData, 'User', 'globalStorage', 'union.unimap', 'recovery-v1');
    fs.writeFileSync(
      path.join(recoveryDir, draftAName),
      JSON.stringify({ version: 'rev-a-1', value: { path: fileA, title: 'Draft from Dir A' } }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(recoveryDir, draftBName),
      JSON.stringify({ version: 'rev-b-1', value: { path: fileB, title: 'Draft from Dir B' } }),
      'utf8'
    );

    // TypeDrafts v1 synthetic draft
    const typeScope = computeLegacyTypeScopeDigest('http://127.0.0.1:19100', 'ws-1');
    const typeDir = path.join(
      legacyUserData,
      'User',
      'globalStorage',
      'union.unimap',
      'type-drafts-v1',
      typeScope
    );
    fs.mkdirSync(typeDir, { recursive: true });
    const typeFileName = computeLegacyTypeDraftFilename('paper-note');
    fs.writeFileSync(
      path.join(typeDir, typeFileName),
      JSON.stringify({
        typeId: 'paper-note',
        version: 2,
        revision: 'r2',
        entry: { id: 'paper-note', slots: [{ name: 'doi', targetType: 'string' }] },
      }),
      'utf8'
    );

    const creds = new MockCredentialService();
    const explicitExportBundle = {
      mementos: [
        { moduleId: 'uniagents', stateKind: 'workspaceState', key: 'uniagents.connectedSlotIds', value: ['slot-1'] },
        { moduleId: 'unimap', stateKind: 'workspaceState', key: 'unimap.activeWorkingDir', value: { id: 'wd-1' } },
        { moduleId: 'unitime', stateKind: 'globalState', key: 'unitime.timeZone', value: 'Asia/Shanghai' },
      ],
      drafts: [
        { moduleId: 'unimap', documentPath: fileA, version: 'rev-a-1', content: 'content-dir-a' },
        { moduleId: 'unimap', documentPath: fileB, version: 'rev-b-1', content: 'content-dir-b' },
      ],
    };

    const migOpts = {
      userId: 'alice',
      workspaceId: 'ws-1',
      legacyUserDataDir: legacyUserData,
      targetUserDataDir: targetUserData,
      workspaceDir,
      xdgConfigDir,
      targetStateRoot,
      explicitExportBundle,
      credentialService: creds,
    };

    // Preview must be pure dry-run
    const plan = previewStateMigration(migOpts);
    assert.equal(plan.dryRun, true);
    assert.equal(plan.startupKeychainProbed, false);
    assert.equal(plan.secretsDetectedCount, 1);
    assert.equal(fs.existsSync(targetStateRoot), false, 'Preview must not create targetStateRoot');

    // Execute migration
    const execRes = executeStateMigration(migOpts);
    assert.equal(execRes.ok, true);
    assert.equal(execRes.status, 'verified');
    assert.equal(execRes.legacyRetained, true);
    assert.equal(creds.startupProbeCount, 0);

    // Check settings migrated without plaintext secret
    const migratedSettings = JSON.parse(
      fs.readFileSync(path.join(targetUserData, 'User', 'settings.json'), 'utf8')
    );
    assert.equal(migratedSettings['unidataset.serverUrl'], 'http://127.0.0.1:19100');
    assert.equal(migratedSettings['unidoc.theme'], 'academic');
    assert.equal(migratedSettings['unimaterials.serverUrl'], 'http://127.0.0.1:19100');
    assert.equal(migratedSettings['unimap.serverToken'], undefined);

    // Check keybindings merged preserving target user binding, legacy user binding, unikeys binding, and .unikeys-bak
    const migratedKb = JSON.parse(fs.readFileSync(targetKbPath, 'utf8'));
    assert.ok(migratedKb.some((b) => b.command === 'target.existingCustom'));
    assert.ok(migratedKb.some((b) => b.command === 'user.customAction'));
    assert.ok(migratedKb.some((b) => b.command === 'unikeys.leader' && b._unikeys === true));
    assert.equal(fs.readFileSync(`${targetKbPath}.unikeys-bak`, 'utf8'), originalBakContent);

    // Check both same-name files in different directories are preserved distinctly in isolated storage
    const storage = new SubpluginIsolatedStorage(targetStateRoot);
    const recA = storage.readEntry(
      { userId: 'alice', workspaceId: 'ws-1', moduleId: 'unimap' },
      'migrated',
      `doc-draft:${sha256Hex(fileA)}`
    );
    const recB = storage.readEntry(
      { userId: 'alice', workspaceId: 'ws-1', moduleId: 'unimap' },
      'migrated',
      `doc-draft:${sha256Hex(fileB)}`
    );
    assert.equal(recA.value.content, 'content-dir-a');
    assert.equal(recB.value.content, 'content-dir-b');

    // Legacy drafts MUST still be retained prior to confirmed persist
    assert.equal(fs.existsSync(path.join(recoveryDir, draftAName)), true);
    assert.equal(fs.existsSync(path.join(recoveryDir, draftBName)), true);

    // Rollback must restore targetUserData keybindings.json byte-for-byte and leave legacy intact
    const rb = rollbackStateMigration({ targetStateRoot, planId: execRes.planId });
    assert.equal(rb.ok, true);
    assert.equal(fs.readFileSync(targetKbPath, 'utf8'), targetPreKb);
    assert.equal(fs.existsSync(`${targetKbPath}.unikeys-bak`), false);
    assert.equal(fs.existsSync(path.join(recoveryDir, draftAName)), true);
    assert.equal(fs.existsSync(legacyKbPath), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('positive & negative: interrupted writes leave legacy intact and idempotent retry finishes cleanly', () => {
  const root = makeTempDir('union-95-retry-');
  try {
    const legacyUserData = path.join(root, 'legacy');
    const targetStateRoot = path.join(root, 'target-state');
    const recoveryDir = path.join(
      legacyUserData,
      'User',
      'globalStorage',
      'union.unimap',
      'recovery-v1'
    );
    fs.mkdirSync(recoveryDir, { recursive: true });

    const f1 = '/ws/one/doc.um';
    const f2 = '/ws/two/doc.um';
    const d1 = computeLegacyRecoveryDraftFilename('vault', 'ws-r', f1);
    const d2 = computeLegacyRecoveryDraftFilename('vault', 'ws-r', f2);
    const raw1 = JSON.stringify({ version: 'v1', value: { file: f1, text: 'first' } });
    const raw2 = JSON.stringify({ version: 'v2', value: { file: f2, text: 'second' } });
    fs.writeFileSync(path.join(recoveryDir, d1), raw1, 'utf8');
    fs.writeFileSync(path.join(recoveryDir, d2), raw2, 'utf8');

    let attempts = 0;
    assert.throws(
      () =>
        executeStateMigration({
          userId: 'alice',
          workspaceId: 'ws-r',
          legacyUserDataDir: legacyUserData,
          targetStateRoot,
          planId: 'plan-retry-fixed',
          faultInjector: (stage, _item, idx) => {
            attempts += 1;
            if (stage === 'mid-write' && idx === 1) {
              throw new StateMigrationError('INTERRUPTED_WRITE', 'Simulated crash during 2nd item write');
            }
          },
        }),
      (err) => err instanceof StateMigrationError && err.code === 'INTERRUPTED_WRITE'
    );

    assert.ok(attempts > 0);
    // Legacy files untouched after crash
    assert.equal(fs.readFileSync(path.join(recoveryDir, d1), 'utf8'), raw1);
    assert.equal(fs.readFileSync(path.join(recoveryDir, d2), 'utf8'), raw2);

    // Drop a stale .tmp-orphan inside migration dir to verify retry cleans it
    const migDir = path.join(targetStateRoot, 'migrations', 'plan-retry-fixed');
    fs.writeFileSync(path.join(migDir, '.tmp-orphan'), 'partial', 'utf8');

    // Idempotent retry without fault
    const retryRes = executeStateMigration({
      userId: 'alice',
      workspaceId: 'ws-r',
      legacyUserDataDir: legacyUserData,
      targetStateRoot,
      planId: 'plan-retry-fixed',
    });

    assert.equal(retryRes.ok, true);
    assert.equal(retryRes.skippedVerifiedCount, 1);
    assert.equal(retryRes.appliedCount, 1);
    assert.equal(fs.existsSync(path.join(migDir, '.tmp-orphan')), false);

    // Both entries readable and valid
    const storage = new SubpluginIsolatedStorage(targetStateRoot);
    const e1 = storage.readEntry(
      { userId: 'alice', workspaceId: 'ws-r', moduleId: 'unimap' },
      'migrated',
      `recovery-v1:${d1}:v1`
    );
    const e2 = storage.readEntry(
      { userId: 'alice', workspaceId: 'ws-r', moduleId: 'unimap' },
      'migrated',
      `recovery-v1:${d2}:v2`
    );
    assert.equal(e1.value.value.text, 'first');
    assert.equal(e2.value.value.text, 'second');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('positive & negative: recovery draft is cleaned ONLY after confirmed target persist + version match', () => {
  const root = makeTempDir('union-95-cleanup-');
  try {
    const targetStateRoot = path.join(root, 'state');
    const storage = new SubpluginIsolatedStorage(targetStateRoot);
    const scope = { userId: 'alice', workspaceId: 'ws-1', moduleId: 'unimap' };
    const docPath = path.join(root, 'doc.um');
    const draftPath = path.join(root, 'recovery-draft.json');
    const entryKey = 'doc-draft:test';

    fs.writeFileSync(draftPath, JSON.stringify({ version: 'draft-v1', value: 'unsaved-edit' }), 'utf8');
    storage.writeEntry(scope, 'migrated', entryKey, { text: 'unsaved-edit' });

    const expectedBody = '{"nodes":[{"id":"n1"}]}\n';
    const expectedSha = sha256Hex(expectedBody);

    // 1. Unconfirmed persist must fail and keep draft
    assert.throws(
      () =>
        confirmPersistAndCleanupDraft({
          targetDocumentPath: docPath,
          expectedTargetSha256: expectedSha,
          persistedConfirmed: false,
          draftFilePath: draftPath,
          expectedDraftVersion: 'draft-v1',
          isolatedStorage: storage,
          scope,
          isolatedEntryKey: entryKey,
        }),
      (err) => err instanceof StateMigrationError && err.code === 'UNVERIFIED_PERSIST'
    );
    assert.equal(fs.existsSync(draftPath), true);
    assert.ok(storage.readEntry(scope, 'migrated', entryKey));

    // 2. Confirmed flag true but target file missing or digest mismatched -> fail and keep draft
    fs.writeFileSync(docPath, '{"nodes":[]}\n', 'utf8');
    assert.throws(
      () =>
        confirmPersistAndCleanupDraft({
          targetDocumentPath: docPath,
          expectedTargetSha256: expectedSha,
          persistedConfirmed: true,
          draftFilePath: draftPath,
          expectedDraftVersion: 'draft-v1',
        }),
      (err) => err instanceof StateMigrationError && err.code === 'UNVERIFIED_PERSIST'
    );
    assert.equal(fs.existsSync(draftPath), true);

    // 3. Target persisted accurately, but draft on disk was concurrently updated to draft-v2 -> CONFLICT, retain draft
    fs.writeFileSync(docPath, expectedBody, 'utf8');
    fs.writeFileSync(draftPath, JSON.stringify({ version: 'draft-v2', value: 'newer-edit' }), 'utf8');
    assert.throws(
      () =>
        confirmPersistAndCleanupDraft({
          targetDocumentPath: docPath,
          expectedTargetSha256: expectedSha,
          persistedConfirmed: true,
          draftFilePath: draftPath,
          expectedDraftVersion: 'draft-v1',
        }),
      (err) => err instanceof StateMigrationError && err.code === 'CONFLICT'
    );
    assert.equal(fs.existsSync(draftPath), true);

    // 4. Matching confirmed persist + matching version -> cleanly deletes both legacy & isolated draft
    const cleaned = confirmPersistAndCleanupDraft({
      targetDocumentPath: docPath,
      expectedTargetSha256: expectedSha,
      persistedConfirmed: true,
      draftFilePath: draftPath,
      expectedDraftVersion: 'draft-v2',
      isolatedStorage: storage,
      scope,
      isolatedEntryKey: entryKey,
    });
    assert.equal(cleaned.ok, true);
    assert.equal(cleaned.legacyDraftCleaned, true);
    assert.equal(cleaned.isolatedDraftCleaned, true);
    assert.equal(fs.existsSync(draftPath), false);
    assert.equal(storage.readEntry(scope, 'migrated', entryKey), undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('positive & negative: mock credential service enforces zero startup probe, no plaintext export, no cross-identity reuse, and non-blocking re-auth refusal', () => {
  const root = makeTempDir('union-95-cred-');
  try {
    const creds = new MockCredentialService();
    const stateRoot = path.join(root, 'state');
    const storage = new SubpluginIsolatedStorage(stateRoot);

    const aliceAgents = { userId: 'alice', workspaceId: 'ws-1', moduleId: 'uniagents' };
    const bobAgents = { userId: 'bob', workspaceId: 'ws-1', moduleId: 'uniagents' };
    const aliceWs2Agents = { userId: 'alice', workspaceId: 'ws-2', moduleId: 'uniagents' };
    const aliceUnimap = { userId: 'alice', workspaceId: 'ws-1', moduleId: 'unimap' };

    const canaryKey = 'sk-canary-9999-never-export-me';
    const dshCanary = 'dsh-canary-8888-secret-token';
    const serverTokenCanary = 'tok-server-canary-7777';

    creds.storeSecret(aliceAgents, 'uniagents.apiKey.default', canaryKey);
    creds.storeSecret(aliceAgents, 'uniagents.dshKey.openai', dshCanary);

    // 1. Zero startup keychain probes
    assert.equal(creds.startupProbeCount, 0);
    assert.throws(
      () => creds.probeSystemKeychain('startup-auto-scan'),
      (err) => err instanceof StateMigrationError && err.code === 'ISOLATION_VIOLATION'
    );

    // 2. Same identity succeeds, cross-user / cross-workspace / cross-module all denied
    assert.equal(creds.getSecret(aliceAgents, 'uniagents.apiKey.default').value, canaryKey);

    const crossUser = creds.getSecret(bobAgents, 'uniagents.apiKey.default');
    assert.equal(crossUser.ok, false);
    assert.equal(crossUser.reason, 'IDENTITY_MISMATCH');
    assert.equal(crossUser.value, null);

    const crossWs = creds.getSecret(aliceWs2Agents, 'uniagents.apiKey.default');
    assert.equal(crossWs.ok, false);
    assert.equal(crossWs.reason, 'IDENTITY_MISMATCH');
    assert.equal(crossWs.value, null);

    const crossMod = creds.getSecret(aliceUnimap, 'uniagents.apiKey.default');
    assert.equal(crossMod.ok, false);
    assert.equal(crossMod.reason, 'IDENTITY_MISMATCH');
    assert.equal(crossMod.value, null);

    // 3. Export bundle contains zero plaintext secrets
    storage.writeEntry(aliceUnimap, 'migrated', 'note', { title: 'safe' });
    const bundle = exportMigrationBundle({
      userId: 'alice',
      workspaceId: 'ws-1',
      storage,
      credentialService: creds,
      settings: {
        'uniagents.activeProfileId': 'default',
        'unimap.serverToken': serverTokenCanary,
      },
    });
    assert.equal(bundle.exportedPlaintextSecrets, false);
    assert.equal(bundle.settings['unimap.serverToken'], undefined);
    assert.ok(bundle.reauthDescriptors.length >= 3);
    const allExportText = collectAllStrings(bundle).join('\n');
    assert.equal(allExportText.includes(canaryKey), false);
    assert.equal(allExportText.includes(dshCanary), false);
    assert.equal(allExportText.includes(serverTokenCanary), false);

    // Attempting to inject a plaintext secret into isolated storage or explicit bundle fails
    assert.throws(
      () => storage.writeEntry(aliceAgents, 'migrated', 'leak', { key: canaryKey }),
      (err) => err instanceof StateMigrationError && err.code === 'PLAINTEXT_SECRET_FORBIDDEN'
    );

    // 4. Non-blocking re-auth refusal: automatic startup re-auth forbidden; user decline leaves sibling modules unblocked
    assert.throws(
      () => creds.requestReauth({ scope: bobAgents, secretKey: 'uniagents.apiKey.default', userInitiated: false }),
      (err) => err instanceof StateMigrationError && err.code === 'ISOLATION_VIOLATION'
    );

    const declined = creds.requestReauth({
      scope: bobAgents,
      secretKey: 'uniagents.apiKey.default',
      userInitiated: true,
      promptHandler: () => ({ decision: 'decline' }),
    });
    assert.equal(declined.ok, false);
    assert.equal(declined.status, 'reauth-declined');
    assert.equal(declined.blocked, false);

    // Sibling module & non-secret state remain completely unblocked
    storage.writeEntry({ userId: 'bob', workspaceId: 'ws-1', moduleId: 'unimap' }, 'memento', 'ok', {
      ready: true,
    });
    assert.deepEqual(
      storage.readEntry({ userId: 'bob', workspaceId: 'ws-1', moduleId: 'unimap' }, 'memento', 'ok').value,
      { ready: true }
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('positive & negative: CLI --classify, --preview, --migrate, --rollback and invalid flags', () => {
  const root = makeTempDir('union-95-cli-');
  try {
    const classifyRes = runCli(['--classify', '--json']);
    assert.equal(classifyRes.status, 0, classifyRes.stderr);
    const classifyJson = JSON.parse(classifyRes.stdout);
    assert.equal(classifyJson.moduleCount, 18);
    assert.equal(classifyJson.configKeysTotal, 61);
    assert.equal(classifyJson.classifiedTouchpointCount, 51);

    const targetState = path.join(root, 'state');
    const legacyDir = path.join(root, 'legacy');
    fs.mkdirSync(path.join(legacyDir, 'User'), { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'User', 'keybindings.json'), '[]\n', 'utf8');

    const prevRes = runCli([
      '--preview',
      '--user',
      'tester',
      '--workspace-id',
      'ws-cli',
      '--legacy-user-data',
      legacyDir,
      '--target-state',
      targetState,
      '--json',
    ]);
    assert.equal(prevRes.status, 0, prevRes.stderr);
    const prevJson = JSON.parse(prevRes.stdout);
    assert.equal(prevJson.dryRun, true);
    assert.equal(prevJson.startupKeychainProbed, false);

    const migRes = runCli([
      '--migrate',
      '--user',
      'tester',
      '--workspace-id',
      'ws-cli',
      '--legacy-user-data',
      legacyDir,
      '--target-state',
      targetState,
      '--json',
    ]);
    assert.equal(migRes.status, 0, migRes.stderr);
    const migJson = JSON.parse(migRes.stdout);
    assert.equal(migJson.ok, true);

    const rbRes = runCli([
      '--rollback',
      '--target-state',
      targetState,
      '--plan-id',
      migJson.planId,
      '--json',
    ]);
    assert.equal(rbRes.status, 0, rbRes.stderr);
    assert.equal(JSON.parse(rbRes.stdout).status, 'rolled-back');

    // Negative CLI check: missing mode / invalid target state
    const badMode = runCli(['--unknown']);
    assert.equal(badMode.status, 2);
    const badRollback = runCli([
      '--rollback',
      '--target-state',
      targetState,
      '--plan-id',
      'nonexistent-plan',
      '--json',
    ]);
    assert.equal(badRollback.status, 1);
    assert.equal(JSON.parse(badRollback.stdout).code, 'ROLLBACK_FAILED');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('positive: mergeKeybindingsPreservingUser deduplicates _unikeys and preserves user custom entries', () => {
  const existing = `/* block comment */\n[\n  { "key": "ctrl+s", "command": "workbench.action.files.save" },\n  { "key": "alt+u", "command": "unikeys.leader", "_unikeys": true }\n]\n`;
  const merged = JSON.parse(
    mergeKeybindingsPreservingUser(existing, [
      { key: 'Alt + U', command: 'unikeys.leader' },
      { key: 'Alt + U', command: 'unikeys.leader' },
    ])
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].command, 'workbench.action.files.save');
  assert.equal(merged[0]._unikeys, undefined);
  assert.equal(merged[1].key, 'alt+u');
  assert.equal(merged[1]._unikeys, true);
});

test('negative (Gate 2 fix 3.1): symlinked auxiliary/backup file (keybindings.json.unikeys-bak) is rejected before leaking to target', () => {
  const root = makeTempDir('union-95-symlink-aux-');
  try {
    const legacyUserData = path.join(root, 'legacy-user-data');
    const targetUserData = path.join(root, 'target-user-data');
    const targetStateRoot = path.join(root, 'target-state');
    const externalSecret = path.join(root, 'external-secret.txt');

    fs.mkdirSync(path.join(legacyUserData, 'User'), { recursive: true });
    fs.mkdirSync(path.join(targetUserData, 'User'), { recursive: true });
    fs.writeFileSync(externalSecret, 'SECRET_EXTERNAL_PAYLOAD', 'utf8');
    fs.writeFileSync(path.join(legacyUserData, 'User', 'keybindings.json'), '[]\n', 'utf8');
    fs.symlinkSync(externalSecret, path.join(legacyUserData, 'User', 'keybindings.json.unikeys-bak'));

    assert.throws(
      () =>
        executeStateMigration({
          userId: 'alice',
          workspaceId: 'ws-sym',
          legacyUserDataDir: legacyUserData,
          targetUserDataDir: targetUserData,
          targetStateRoot,
        }),
      (err) => err instanceof StateMigrationError && err.code === 'SYMLINK_DETECTED'
    );
    assert.equal(
      fs.existsSync(path.join(targetUserData, 'User', 'keybindings.json.unikeys-bak')),
      false,
      'Symlinked .unikeys-bak must never leak into targetUserDataDir'
    );

    // Also verify non-primary auxiliary symlink in User/ is caught before reading anything
    fs.unlinkSync(path.join(legacyUserData, 'User', 'keybindings.json.unikeys-bak'));
    fs.symlinkSync(externalSecret, path.join(legacyUserData, 'User', 'aux-backup.bak'));
    assert.throws(
      () =>
        previewStateMigration({
          userId: 'alice',
          workspaceId: 'ws-sym',
          legacyUserDataDir: legacyUserData,
          targetUserDataDir: targetUserData,
          targetStateRoot,
        }),
      (err) => err instanceof StateMigrationError && err.code === 'SYMLINK_DETECTED'
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('negative (Gate 2 fix 3.2): rollbackStateMigration rejects tampered snapshot .bak before modifying target files', () => {
  const root = makeTempDir('union-95-tamper-bak-');
  try {
    const legacyUserData = path.join(root, 'legacy-user-data');
    const targetUserData = path.join(root, 'target-user-data');
    const targetStateRoot = path.join(root, 'target-state');

    fs.mkdirSync(path.join(legacyUserData, 'User'), { recursive: true });
    fs.mkdirSync(path.join(targetUserData, 'User'), { recursive: true });

    const targetKbPath = path.join(targetUserData, 'User', 'keybindings.json');
    const preMigrationTargetKb = '[{"key":"ctrl+j","command":"target.preExisting"}]\n';
    fs.writeFileSync(targetKbPath, preMigrationTargetKb, 'utf8');

    fs.writeFileSync(
      path.join(legacyUserData, 'User', 'keybindings.json'),
      '[{"key":"alt+u","command":"unikeys.leader","_unikeys":true}]\n',
      'utf8'
    );

    const migRes = executeStateMigration({
      userId: 'alice',
      workspaceId: 'ws-tamper',
      legacyUserDataDir: legacyUserData,
      targetUserDataDir: targetUserData,
      targetStateRoot,
      planId: 'plan-tamper-test',
    });
    assert.equal(migRes.ok, true);
    const postMigrationKb = fs.readFileSync(targetKbPath, 'utf8');

    // Attacker tampers with the snapshot .bak in migrations/plan-tamper-test/snapshots/
    const snapDir = path.join(targetStateRoot, 'migrations', 'plan-tamper-test', 'snapshots');
    const snapFiles = fs.readdirSync(snapDir).filter((f) => f.endsWith('.bak'));
    assert.ok(snapFiles.length >= 1);
    const targetSnapFile = path.join(snapDir, snapFiles[0]);
    fs.writeFileSync(targetSnapFile, '{"TAMPERED":"BY_ATTACKER"}', 'utf8');

    assert.throws(
      () => rollbackStateMigration({ targetStateRoot, planId: 'plan-tamper-test' }),
      (err) =>
        err instanceof StateMigrationError &&
        err.code === 'BACKUP_TAMPERED' &&
        /SHA_MISMATCH/.test(err.message)
    );

    // Target file must NOT have been overwritten with attacker payload, and journal stays verified
    assert.equal(fs.readFileSync(targetKbPath, 'utf8'), postMigrationKb);
    const journal = JSON.parse(
      fs.readFileSync(
        path.join(targetStateRoot, 'migrations', 'plan-tamper-test', 'journal.json'),
        'utf8'
      )
    );
    assert.equal(journal.status, 'verified');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('positive (Gate 2 fix 3.3): migration retry sweeps stale .tmp-* artifacts across migrations/, snapshots/, User/, and subplugins/*/migrated/', () => {
  const root = makeTempDir('union-95-sweep-tmp-');
  try {
    const legacyUserData = path.join(root, 'legacy-user-data');
    const targetUserData = path.join(root, 'target-user-data');
    const targetStateRoot = path.join(root, 'target-state');
    const recoveryDir = path.join(
      legacyUserData,
      'User',
      'globalStorage',
      'union.unimap',
      'recovery-v1'
    );
    fs.mkdirSync(recoveryDir, { recursive: true });
    fs.mkdirSync(path.join(targetUserData, 'User'), { recursive: true });

    fs.writeFileSync(
      path.join(legacyUserData, 'User', 'keybindings.json'),
      '[{"key":"ctrl+s","command":"workbench.action.files.save"}]\n',
      'utf8'
    );
    const docPath = '/ws/sweep/doc.um';
    const draftName = computeLegacyRecoveryDraftFilename('vault', 'ws-sweep', docPath);
    fs.writeFileSync(
      path.join(recoveryDir, draftName),
      JSON.stringify({ version: 'v1', value: { file: docPath, text: 'draft-ok' } }),
      'utf8'
    );

    const migOpts = {
      userId: 'alice',
      workspaceId: 'ws-sweep',
      legacyUserDataDir: legacyUserData,
      targetUserDataDir: targetUserData,
      targetStateRoot,
      planId: 'plan-sweep-test',
    };

    // Interrupt after 1st item
    assert.throws(
      () =>
        executeStateMigration({
          ...migOpts,
          faultInjector: (stage, _item, idx) => {
            if (stage === 'mid-write' && idx === 1) {
              throw new StateMigrationError('INTERRUPTED_WRITE', 'Simulated crash');
            }
          },
        }),
      (err) => err instanceof StateMigrationError && err.code === 'INTERRUPTED_WRITE'
    );

    // Plant stale .tmp-* artifacts in all 4 directories
    const migDir = path.join(targetStateRoot, 'migrations', 'plan-sweep-test');
    const snapDir = path.join(migDir, 'snapshots');
    const targetUserDir = path.join(targetUserData, 'User');
    const scopeDigest = sha256Hex(JSON.stringify(['alice', 'ws-sweep', 'unimap']));
    const subpluginMigratedDir = path.join(targetStateRoot, 'subplugins', scopeDigest, 'migrated');
    fs.mkdirSync(subpluginMigratedDir, { recursive: true });

    const staleFiles = [
      path.join(migDir, '.tmp-stale-mig'),
      path.join(snapDir, '.tmp-stale-snap'),
      path.join(targetUserDir, '.tmp-union-migration-999999999-12345678-1234-4234-9234-123456789abc'),
      path.join(subpluginMigratedDir, '.tmp-stale-subplugin'),
    ];
    for (const sf of staleFiles) {
      fs.writeFileSync(sf, 'orphan', 'utf8');
      assert.equal(fs.existsSync(sf), true);
    }

    const foreign = path.join(targetUserDir, 'globalStorage', 'other.plugin', '.tmp-saved-draft');
    fs.mkdirSync(path.dirname(foreign), { recursive: true });
    fs.writeFileSync(foreign, 'user edit');
    const manual = path.join(targetUserDir, '.tmp-settings');
    fs.writeFileSync(manual, 'unsaved');
    // Only clean migration-owned names inside a shared profile.
    const retryRes = executeStateMigration(migOpts);
    assert.equal(retryRes.ok, true);
    assert.equal(retryRes.status, 'verified');
    assert.equal(fs.readFileSync(foreign, 'utf8'), 'user edit');
    assert.equal(fs.readFileSync(manual, 'utf8'), 'unsaved');
    for (const sf of staleFiles) {
      assert.equal(fs.existsSync(sf), false, `Expected stale temp file to be swept: ${sf}`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

for (const change of ['keys', 'backup', 'draft', 'delete']) {
  test('rollback and retry refuse post-migration changes before touching any target: ' + change, (t) => {
    const root = makeTempDir('union-migration-conflict-');
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const legacyUserDataDir = path.join(root, 'old');
    const targetUserDataDir = path.join(root, 'new');
    for (const dir of [legacyUserDataDir, targetUserDataDir]) fs.mkdirSync(path.join(dir, 'User'), { recursive: true });
    const bindings = (dir) => path.join(dir, 'User', 'keybindings.json');
    const keys = bindings(targetUserDataDir);
    const original = '[{"key":"ctrl+j","command":"existing"}]';
    fs.writeFileSync(keys, original);
    fs.writeFileSync(bindings(legacyUserDataDir), '[{"key":"alt+u","command":"unikeys.leader","_unikeys":true}]');
    const opts = {
      legacyUserDataDir, targetUserDataDir, targetStateRoot: path.join(root, 'state'),
      userId: 'test', workspaceId: 'w', planId: 'same',
      explicitExportBundle: { drafts: [{ moduleId: 'unimap', documentPath: path.join(root, 'a.um'), version: 'v1', content: 'draft' }] },
    };
    const { journalPath } = executeStateMigration(opts);
    const journal = JSON.parse(fs.readFileSync(journalPath));
    const draft = Object.values(journal.completedItems).find(item => item.scopeDigest).targetFile;
    const files = { keys, backup: keys + '.unikeys-bak', draft, delete: keys };
    const file = files[change];
    const before = fs.readFileSync(file);
    if (change === 'delete') fs.unlinkSync(file);
    else if (change === 'keys') fs.writeFileSync(file, '[{"key":"ctrl+k","command":"new.user.binding"}]');
    else if (change === 'draft') fs.writeFileSync(file, before.toString().replace('"draft"', '"a later personal revision"'));
    else fs.appendFileSync(file, '\n ');
    const snapshot = () => [keys, files.backup, draft, journalPath].map(f => fs.existsSync(f) ? fs.readFileSync(f) : null);
    const edited = snapshot();
    assert.throws(() => rollbackStateMigration(opts), { code: 'CONFLICT' });
    assert.deepEqual(snapshot(), edited);
    assert.throws(() => executeStateMigration(opts), { code: 'CONFLICT' });
    assert.deepEqual(snapshot(), edited);
    fs.writeFileSync(file, before);
    assert.equal(rollbackStateMigration(opts).status, 'rolled-back');
    assert.equal(fs.readFileSync(keys, 'utf8'), original);
    assert.equal(fs.existsSync(files.backup), false);
    assert.equal(fs.existsSync(draft), false);
    fs.writeFileSync(keys, '[]');
    assert.equal(rollbackStateMigration(opts).status, 'rolled-back');
    assert.equal(fs.readFileSync(keys, 'utf8'), '[]');
    executeStateMigration(opts);
    rollbackStateMigration(opts);
    assert.equal(fs.readFileSync(keys, 'utf8'), '[]');
  });
}

for (const mode of ['in-place', 'sensitive-target', 'interrupted-existing', 'interrupted-new']) {
  test('settings migration protects secrets and edits during interruption: ' + mode, t => {
    const root = makeTempDir('union-guard-');
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const oldDir = path.join(root, 'old');
    const newDir = mode === 'in-place' ? oldDir : path.join(root, 'new');
    for (const dir of [oldDir, newDir]) fs.mkdirSync(path.join(dir, 'User'), { recursive: true });
    const file = dir => path.join(dir, 'User', 'settings.json');
    const token = JSON.stringify({ 'unimap.serverToken': 'synthetic-do-not-copy' });
    fs.writeFileSync(file(oldDir), token);
    const opts = { userId: 'test', workspaceId: 'w', planId: 'guard', legacyUserDataDir: oldDir,
      targetUserDataDir: newDir, targetStateRoot: path.join(root, 'state') };
    if (mode === 'in-place') {
      executeStateMigration(opts);
      assert.equal(fs.readFileSync(file(oldDir), 'utf8'), token);
      assert.equal(rollbackStateMigration(opts).restoredFiles, 0);
    } else if (mode === 'sensitive-target') {
      fs.writeFileSync(file(newDir), token);
      assert.throws(() => executeStateMigration(opts), { code: 'PLAINTEXT_SECRET_FORBIDDEN' });
    } else {
      if (mode === 'interrupted-existing') fs.writeFileSync(file(newDir), '{}');
      assert.throws(() => executeStateMigration({ ...opts, faultInjector(stage) {
        if (stage === 'mid-write') throw new Error('interrupted');
      } }), /interrupted/);
      const revision = '{"editor.fontSize": 17}';
      fs.writeFileSync(file(newDir), revision);
      assert.throws(() => executeStateMigration(opts), { code: 'CONFLICT' });
      assert.equal(fs.readFileSync(file(newDir), 'utf8'), revision);
    }
    for (const entry of fs.readdirSync(opts.targetStateRoot, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) assert.equal(fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8').includes('synthetic-do-not-copy'), false);
    }
  });
}

for (const interruption of ['before-restore', 'after-restore', 'after-delete']) {
  test('rollback resumes a per-file EIO and protects edits: ' + interruption, t => {
    const root = makeTempDir('union-rollback-');
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const opts = {
      legacyUserDataDir: path.join(root, 'old'), targetUserDataDir: path.join(root, 'new'),
      targetStateRoot: path.join(root, 'state'), userId: 'u', workspaceId: 'w', planId: 'resume',
      explicitExportBundle: { drafts: [{ moduleId: 'unimap', documentPath: path.join(root, 'a.um'), content: 'draft' }] },
    };
    const keys = dir => path.join(dir, 'User', 'keybindings.json');
    for (const dir of [opts.legacyUserDataDir, opts.targetUserDataDir]) fs.mkdirSync(path.dirname(keys(dir)), { recursive: true });
    const keyFile = keys(opts.targetUserDataDir);
    const original = '[{"key":"ctrl+j","command":"existing"}]';
    fs.writeFileSync(keyFile, original);
    fs.writeFileSync(keys(opts.legacyUserDataDir), '[{"key":"alt+u","command":"unikeys.leader","_unikeys":true}]');
    const { journalPath } = executeStateMigration(opts);
    const journal = () => JSON.parse(fs.readFileSync(journalPath));
    const draft = Object.values(journal().completedItems).find(item => item.scopeDigest).targetFile;
    const backup = keyFile + '.unikeys-bak';
    const read = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    const snapshot = () => [keyFile, draft, backup, journalPath].map(read);
    const migrated = read(keyFile);
    const migratedDraft = read(draft);

    // Fail either a target rename or the first journal commit after a successful change.
    const rename = fs.renameSync;
    const mock = t.mock.method(fs, 'renameSync', (src, dest) => {
      if ((interruption === 'before-restore' && dest === keyFile) ||
          (interruption === 'after-restore' && dest === journalPath && read(keyFile) === original) ||
          (interruption === 'after-delete' && dest === journalPath && !fs.existsSync(draft))) {
        throw Object.assign(new Error('interrupted rollback'), { code: 'EIO' });
      }
      return rename(src, dest);
    });
    assert.throws(() => rollbackStateMigration(opts), { code: 'EIO' });
    mock.mock.restore();
    const checkpoint = journal();
    assert.equal(checkpoint.status, 'rolling-back');
    const deleting = interruption === 'after-delete';
    assert.deepEqual(checkpoint.rollback[deleting ? draft : keyFile], {
      phase: 'intent',
      fromSha256: sha256Hex(deleting ? migratedDraft : migrated),
      toSha256: deleting ? null : sha256Hex(original),
    });
    assert.throws(() => executeStateMigration(opts), { code: 'CONFLICT' });

    // The draft has been removed. A newly created draft, an edit to the restored
    // or pending binding, or removal of an untouched backup must stop all writes.
    assert.equal(read(draft), null);
    for (const file of [draft, keyFile, backup]) {
      const old = read(file);
      if (file === backup) fs.unlinkSync(file);
      else fs.writeFileSync(file, file === draft && !deleting ? migratedDraft : 'user edit');
      const edited = snapshot();
      assert.throws(() => rollbackStateMigration(opts), { code: 'CONFLICT' });
      assert.deepEqual(snapshot(), edited);
      if (old === null) fs.unlinkSync(file);
      else fs.writeFileSync(file, old);
    }
    assert.equal(read(keyFile), interruption === 'after-restore' ? original : migrated);
    assert.equal(rollbackStateMigration(opts).status, 'rolled-back');
    assert.deepEqual(snapshot().slice(0, 3), [original, null, null]);
    assert.equal(executeStateMigration(opts).status, 'verified');
  });
}
