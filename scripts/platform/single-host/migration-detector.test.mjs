import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  AGGREGATOR_EXTENSION_ID,
  buildInventoryIndex,
  buildSingleHostContributionsFromInventory,
  MigrationDetectorError,
  applyMigrationDecision,
  assertSafeMigrationPlan,
  createSyntheticProfileFixture,
  detectUpgradeConflicts,
  loadV2Inventory,
  planMigration,
  scanExtensionsEnvironment,
  simulateExtensionHostSession,
  snapshotProfileState,
} from './migration-detector.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.join(HERE, 'migration-detector.mjs');

async function makeTempRoot(t, prefix = 'union-mig-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: HERE,
    encoding: 'utf8',
  });
}

test('current host simulation retires the former index command but preserves the historical extension manifest', () => {
  const inv = loadV2Inventory();
  const retired = 'unidataset.rebuildVaultIndex';
  const current = buildSingleHostContributionsFromInventory(buildInventoryIndex(inv), ['unidata']);
  assert.ok(current.commands.some(c => c.id === 'unidataset.createVirtualFolder'));
  assert.ok(!current.commands.some(c => c.id === retired));
  assert.ok(inv.packages.find(p => p.moduleId === 'unidata').contributions.commands.some(c => c.command === retired));
});

test('positive: 13+1 fixture detects conflicts, preserves disabled & standalone choices, never uninstalls or mutates third-party', async (t) => {
  const root = await makeTempRoot(t);
  const fixture = await createSyntheticProfileFixture(root, {
    preset: '13+1',
    disabledModules: ['unidit'],
    residualDirs: [
      { folderName: 'vscode-unicards', kind: 'unregistered', name: 'unianki', version: '0.5.2' },
    ],
    thirdPartyExtensions: [
      { id: 'ms-python.python', version: '2025.0.0', enabled: true },
      { id: 'esbenp.prettier-vscode', version: '11.0.0', enabled: false },
    ],
  });

  const { scan, plan } = await planMigration({
    extensionsDir: fixture.extensionsDir,
    userDataDir: fixture.userDataDir,
    workspaceStorageDir: fixture.workspaceStorageDir,
  });

  assert.equal(scan.topology, '13+1');
  assert.equal(scan.unionHost.extensionId, AGGREGATOR_EXTENSION_ID);
  assert.equal(scan.unionHost.version, '2.0.0');
  assert.equal(scan.unionHost.hostKind, 'legacy-aggregator');
  assert.equal(scan.summary.installedLegacyCount, 13);
  assert.equal(scan.summary.enabledLegacyCount, 12);
  assert.equal(scan.summary.disabledLegacyCount, 1);
  assert.deepEqual(scan.summary.disabledLegacyModules, ['unidit']);
  assert.equal(scan.summary.missingModuleCount, 5);
  assert.equal(scan.residuals.length, 1);
  assert.equal(scan.residuals[0].residualKind, 'unregistered-directory');

  // Pre-upgrade static collision detection (before any activation)
  assert.equal(plan.status, 'needs-disable-and-reload');
  assert.equal(plan.hasBlockingConflicts, true);
  assert.ok(plan.staticConflicts.customEditors.length >= 6);
  assert.ok(plan.staticConflicts.commands.length > 200);
  assert.ok(plan.staticConflicts.writebackListeners.length > 0);

  // Disabled module & uninstalled 5 standalone modules are preserved as disabled
  assert.equal(plan.moduleChoices.unidit.enabled, false);
  assert.equal(plan.moduleChoices.unidit.preservedChoice, true);
  assert.equal(plan.moduleChoices.unidit.reason, 'explicitly-disabled-by-user');
  for (const standaloneId of ['unichem', 'unidata', 'uniidentity', 'uniskills', 'unitime']) {
    assert.equal(plan.moduleChoices[standaloneId].enabled, false);
    assert.equal(plan.moduleChoices[standaloneId].preservedChoice, true);
    assert.equal(plan.moduleChoices[standaloneId].reason, 'not-installed-in-legacy');
  }
  assert.equal(plan.enabledModules.length, 12);
  assert.equal(plan.disabledModules.length, 6);

  // Prompts & safety policy
  const promptKinds = plan.prompts.map((p) => p.kind);
  assert.ok(promptKinds.includes('confirm-upgrade'));
  assert.ok(promptKinds.includes('disable-legacy-extensions'));
  assert.ok(promptKinds.includes('reload-window'));
  assert.ok(promptKinds.includes('cleanup-residuals-advisory'));
  assert.equal(plan.policyAudit.willUninstallOtherExtensions, false);
  assert.equal(plan.policyAudit.willModifyThirdPartyExtensions, false);
  assert.deepEqual(plan.policyAudit.thirdPartyExtensionsUntouched, [
    'esbenp.prettier-vscode',
    'ms-python.python',
  ]);
  assert.equal(assertSafeMigrationPlan(plan, scan), true);

  // Execute confirm-and-disable-old
  const res = await applyMigrationDecision({
    extensionsDir: fixture.extensionsDir,
    userDataDir: fixture.userDataDir,
    workspaceStorageDir: fixture.workspaceStorageDir,
    decision: 'confirm-and-disable-old',
  });

  assert.equal(res.changed, true);
  assert.equal(res.reloadRequired, true);
  assert.equal(res.afterScan.topology, 'single-host-clean');
  assert.equal(res.afterScan.unionHost.version, '2.1.0');
  assert.equal(res.afterScan.unionHost.hostKind, 'single-host');

  // Legacy extension directories were NOT silently uninstalled; they are disabled on disk
  assert.equal(res.afterScan.summary.installedLegacyCount, 13);
  assert.equal(res.afterScan.summary.enabledLegacyCount, 0);
  assert.equal(res.afterScan.summary.disabledLegacyCount, 13);

  // Third-party extensions remain untouched
  assert.deepEqual(res.afterScan.otherExtensions, scan.otherExtensions);

  // Simulated post-reload Extension Host activation has 0 collisions & 0 dual listeners
  const host = simulateExtensionHostSession(res.afterScan, res.plan, { guarded: true });
  assert.equal(host.ok, true, `Unexpected host errors: ${JSON.stringify(host.errors)}`);
  assert.equal(host.hasDualWriteback, false);
  assert.equal(host.activeLegacyModules.length, 0);
  assert.equal(host.activeHostModules.length, 12);
  assert.equal(host.activeHostModules.includes('unidit'), false);
  assert.equal(host.activeHostModules.includes('unidata'), false);
});

test('positive: 17+1 (no UniData) with SQLite state.vscdb tests coexistence guard and reversible legacy recovery', async (t) => {
  const root = await makeTempRoot(t);
  const fixture = await createSyntheticProfileFixture(root, {
    preset: '17+1-no-unidata',
    disabledModules: ['unichem'],
    workspaceDisabledModules: ['unioffice'],
    residualDirs: [
      { folderName: 'union.unidata-0.3.2', kind: 'obsolete', name: 'unidata', version: '0.3.2' },
    ],
    useSqliteState: true,
  });

  const beforeSnap = snapshotProfileState(fixture.extensionsDir, fixture.userDataDir);
  const beforeScan = await scanExtensionsEnvironment({
    extensionsDir: fixture.extensionsDir,
    userDataDir: fixture.userDataDir,
    workspaceStorageDir: fixture.workspaceStorageDir,
  });

  assert.equal(beforeScan.topology, '17+1-no-unidata');
  assert.equal(beforeScan.modules.unidata.status, 'not-installed');
  assert.equal(beforeScan.modules.unidata.residualMatches.length, 1);
  assert.equal(beforeScan.modules.unidata.residualMatches[0].residualKind, 'obsolete');
  assert.equal(beforeScan.modules.unichem.status, 'disabled');
  assert.equal(beforeScan.modules.unichem.installedVersions[0].disabledScope, 'global');
  assert.equal(beforeScan.modules.unioffice.status, 'disabled');
  assert.equal(beforeScan.modules.unioffice.installedVersions[0].disabledScope, 'workspace');

  // User keeps legacy extensions enabled while single-host union.union 2.1.0 is installed (coexistence)
  const coex = await applyMigrationDecision({
    extensionsDir: fixture.extensionsDir,
    userDataDir: fixture.userDataDir,
    workspaceStorageDir: fixture.workspaceStorageDir,
    decision: 'keep-coexistence',
  });

  assert.equal(coex.afterScan.topology, 'single-host-coexisting');
  assert.equal(coex.plan.status, 'coexistence-guarded');
  assert.ok(coex.plan.prompts.some((p) => p.kind === 'coexistence-warning'));
  assert.equal(coex.plan.moduleChoices.unidata.enabled, false);
  assert.equal(coex.plan.moduleChoices.unidata.reason, 'residual-directory-only');
  assert.equal(coex.plan.moduleChoices.unichem.enabled, false);
  assert.equal(coex.plan.moduleChoices.unioffice.enabled, false);

  // Guarded runtime activation suppresses conflicting single-host modules -> 0 duplicate editors/commands/dual listeners
  const guardedHost = simulateExtensionHostSession(coex.afterScan, coex.plan, { guarded: true });
  assert.equal(guardedHost.ok, true, `Coexistence guard failed: ${JSON.stringify(guardedHost.errors)}`);
  assert.equal(guardedHost.hasDualWriteback, false);
  assert.equal(guardedHost.warnings.length, 15);
  assert.ok(guardedHost.warnings.every((w) => w.code === 'COEXISTENCE_WARNING'));
  assert.equal(guardedHost.suppressedHostModules.length, 15);
  assert.equal(guardedHost.activeHostModules.length, 0);

  // Now recover back to legacy 17+1 state
  const rb = await applyMigrationDecision({
    extensionsDir: fixture.extensionsDir,
    userDataDir: fixture.userDataDir,
    workspaceStorageDir: fixture.workspaceStorageDir,
    decision: 'recover-legacy',
  });

  assert.equal(rb.reloadRequired, true);
  assert.equal(rb.afterScan.topology, '17+1-no-unidata');
  assert.equal(rb.afterScan.unionHost.version, '2.0.0');
  assert.equal(rb.afterScan.unionHost.hostKind, 'legacy-aggregator');
  assert.equal(rb.afterScan.modules.unichem.status, 'disabled');
  assert.equal(rb.afterScan.modules.unioffice.status, 'disabled');
  assert.equal(rb.afterScan.modules.unidata.status, 'not-installed');

  const rbHost = simulateExtensionHostSession(rb.afterScan, rb.plan, { guarded: true });
  assert.equal(rbHost.ok, true);
  assert.equal(rbHost.hasDualWriteback, false);
  assert.equal(rbHost.activeLegacyModules.length, 15);

  // Only rollback-receipt.json remains in globalStorage/union.union; all original files match digests
  const afterSnap = snapshotProfileState(fixture.extensionsDir, fixture.userDataDir);
  for (const [rel, hash] of Object.entries(beforeSnap)) {
    assert.equal(afterSnap[rel], hash, `Expected restored file ${rel} to match pre-upgrade digest`);
  }
});

test('positive: 17+1 explicit opt-in to unidata guards unidataset.* alias collision during coexistence and activates after disable+reload', async (t) => {
  const root = await makeTempRoot(t);
  const fixture = await createSyntheticProfileFixture(root, {
    preset: '17+1-no-unidata',
  });

  // Coexistence with explicit user opt-in to unidata
  const coex = await applyMigrationDecision({
    extensionsDir: fixture.extensionsDir,
    userDataDir: fixture.userDataDir,
    decision: 'keep-coexistence',
    userModuleOverrides: { unidata: true },
  });
  assert.equal(coex.plan.moduleChoices.unidata.enabled, true);

  const guardedHost = simulateExtensionHostSession(coex.afterScan, coex.plan, { guarded: true });
  assert.equal(guardedHost.ok, true);
  assert.ok(guardedHost.suppressedHostModules.includes('unidata'));
  assert.ok(
    guardedHost.warnings.some((w) => w.moduleId === 'unidata' && w.message.includes('unidataset.*'))
  );

  // Now disable legacy extensions and reload -> all 18 (including opted-in unidata) activate cleanly
  const cleanUpgrade = await applyMigrationDecision({
    extensionsDir: fixture.extensionsDir,
    userDataDir: fixture.userDataDir,
    decision: 'confirm-and-disable-old',
    userModuleOverrides: { unidata: true },
  });
  const cleanHost = simulateExtensionHostSession(cleanUpgrade.afterScan, cleanUpgrade.plan, { guarded: true });
  assert.equal(cleanHost.ok, true);
  assert.equal(cleanHost.hasDualWriteback, false);
  assert.ok(cleanHost.activeHostModules.includes('unidata'));
  assert.equal(cleanHost.registeredCommandCount, 351);
});

test('positive: 18+1 fixture verifies zero-side-effect abort and full 18-module single-host upgrade', async (t) => {
  const root = await makeTempRoot(t);
  const fixture = await createSyntheticProfileFixture(root, {
    preset: '18+1',
  });

  const snapBefore = snapshotProfileState(fixture.extensionsDir, fixture.userDataDir);
  const abortRes = await applyMigrationDecision({
    extensionsDir: fixture.extensionsDir,
    userDataDir: fixture.userDataDir,
    workspaceStorageDir: fixture.workspaceStorageDir,
    decision: 'abort',
  });
  const snapAfterAbort = snapshotProfileState(fixture.extensionsDir, fixture.userDataDir);

  assert.equal(abortRes.changed, false);
  assert.equal(abortRes.reloadRequired, false);
  assert.equal(abortRes.beforeScan.topology, '18+1');
  assert.deepEqual(snapAfterAbort, snapBefore, 'Abort must produce zero filesystem mutations');

  const upgRes = await applyMigrationDecision({
    extensionsDir: fixture.extensionsDir,
    userDataDir: fixture.userDataDir,
    workspaceStorageDir: fixture.workspaceStorageDir,
    decision: 'confirm-and-disable-old',
  });
  assert.equal(upgRes.afterScan.topology, 'single-host-clean');
  assert.equal(upgRes.plan.enabledModules.length, 18);
  assert.equal(upgRes.plan.disabledModules.length, 0);

  const host = simulateExtensionHostSession(upgRes.afterScan, upgRes.plan, { guarded: true });
  assert.equal(host.ok, true);
  assert.equal(host.hasDualWriteback, false);
  assert.equal(host.registeredCustomEditorCount, 8);
  assert.equal(host.registeredCommandCount, 351);
  assert.equal(host.activeHostModules.length, 18);
});

test('positive: individual extensions + legacy union.unimaterials alias + residual dirs do not auto-enable missing modules', async (t) => {
  const root = await makeTempRoot(t);
  const fixture = await createSyntheticProfileFixture(root, {
    preset: 'individual-only',
    individualModules: ['unimap', 'unistorage', 'unichem'],
    useUnimaterialsAlias: true,
    legacyVersionOverrides: {
      unimap: '0.6.8',
      unistorage: '0.6.8',
      unichem: '0.1.0',
    },
    residualDirs: [
      { folderName: 'vscode-unidoc', kind: 'unregistered', name: 'unioffice', version: '0.4.0' },
      { folderName: 'union.unianki-0.5.2', kind: 'obsolete', name: 'unianki', version: '0.5.2' },
      { folderName: 'union.unikeys-broken', kind: 'corrupt' },
    ],
  });

  const { scan, plan } = await planMigration({
    extensionsDir: fixture.extensionsDir,
    userDataDir: fixture.userDataDir,
  });

  assert.equal(scan.topology, 'individual-only');
  assert.equal(scan.unionHost, null);
  assert.equal(scan.modules.unistorage.status, 'enabled');
  assert.equal(scan.modules.unistorage.installedVersions[0].extensionId, 'union.unimaterials');
  assert.equal(scan.modules.unistorage.installedVersions[0].isAlias, true);

  // Residual directories must NOT count as enabled
  for (const modId of ['unioffice', 'unianki', 'unikeys']) {
    assert.equal(scan.modules[modId].status, 'not-installed');
    assert.equal(plan.moduleChoices[modId].enabled, false);
    assert.equal(plan.moduleChoices[modId].preservedChoice, true);
  }
  assert.equal(plan.moduleChoices.unianki.reason, 'residual-directory-only');
  assert.equal(plan.moduleChoices.unioffice.reason, 'residual-directory-only');
  assert.deepEqual(plan.enabledModules, ['unichem', 'unimap', 'unistorage']);

  // Coexistence with union.unimaterials alias guards unistorage
  const coex = await applyMigrationDecision({
    extensionsDir: fixture.extensionsDir,
    userDataDir: fixture.userDataDir,
    decision: 'keep-coexistence',
  });
  const host = simulateExtensionHostSession(coex.afterScan, coex.plan, { guarded: true });
  assert.equal(host.ok, true);
  assert.equal(host.hasDualWriteback, false);
  assert.deepEqual(host.suppressedHostModules, ['unichem', 'unimap', 'unistorage']);
});

test('negative: unguarded coexistence reproduces duplicate customEditor, duplicate command, and dual writeback listener errors', async (t) => {
  const root = await makeTempRoot(t);
  const fixture = await createSyntheticProfileFixture(root, {
    preset: '13+1',
  });

  const coex = await applyMigrationDecision({
    extensionsDir: fixture.extensionsDir,
    userDataDir: fixture.userDataDir,
    decision: 'keep-coexistence',
  });

  // Negative control: disable runtime coexistence guard -> must catch all 3 collision classes
  const unguardedHost = simulateExtensionHostSession(coex.afterScan, coex.plan, { guarded: false });
  assert.equal(unguardedHost.ok, false);
  assert.equal(unguardedHost.hasDualWriteback, true);

  const errorCodes = new Set(unguardedHost.errors.map((e) => e.code));
  assert.ok(errorCodes.has('DUPLICATE_CUSTOM_EDITOR'), 'Must detect duplicate customEditor registration');
  assert.ok(errorCodes.has('DUPLICATE_COMMAND'), 'Must detect duplicate command registration');
  assert.ok(errorCodes.has('DUAL_WRITEBACK_LISTENER'), 'Must detect dual writeback listener firing twice');
  assert.ok(unguardedHost.writebackChecks.some((w) => w.dualWritebackDetected && w.writes.length === 2));
});

test('negative: detects legacy-to-legacy duplicate customEditor/alias overlap and rejects forbidden silent uninstall or third-party mutation', async (t) => {
  const root = await makeTempRoot(t);
  const fixture = await createSyntheticProfileFixture(root, {
    preset: 'individual-only',
    individualModules: ['unidata', 'unistorage'],
    useUnimaterialsAlias: true,
    thirdPartyExtensions: [{ id: 'vscodevim.vim', version: '1.28.0', enabled: true }],
  });

  // Inject legacy pre-2.0.0 duplicate customEditor into union.unimaterials manifest
  const unimatPkgPath = path.join(fixture.extensionsDir, 'union.unimaterials-2.0.0', 'package.json');
  const unimatPkg = JSON.parse(fs.readFileSync(unimatPkgPath, 'utf8'));
  unimatPkg.contributes.customEditors.push({
    viewType: 'unidataset.dataset-editor',
    displayName: 'Legacy Dataset Editor Overlap',
    selector: [{ filenamePattern: '*.unidataset' }],
  });
  fs.writeFileSync(unimatPkgPath, JSON.stringify(unimatPkg, null, 2));

  const { scan, plan } = await planMigration({
    extensionsDir: fixture.extensionsDir,
    userDataDir: fixture.userDataDir,
  });

  assert.ok(
    plan.staticConflicts.legacyToLegacyOverlaps.some(
      (o) => o.kind === 'duplicate-legacy-custom-editor' && o.viewType === 'unidataset.dataset-editor'
    )
  );

  // Policy validator rejects silent uninstall
  const badUninstallPlan = structuredClone(plan);
  badUninstallPlan.actions.push({ type: 'uninstall-extension', extensionIds: ['union.unimap'] });
  assert.throws(
    () => assertSafeMigrationPlan(badUninstallPlan, scan),
    (err) => err instanceof MigrationDetectorError && err.code === 'FORBIDDEN_SILENT_UNINSTALL'
  );

  // Policy validator rejects third-party disablement
  const badThirdPartyPlan = structuredClone(plan);
  badThirdPartyPlan.actions.push({ type: 'disable-extensions', extensionIds: ['vscodevim.vim'], uninstall: false });
  assert.throws(
    () => assertSafeMigrationPlan(badThirdPartyPlan, scan),
    (err) => err instanceof MigrationDetectorError && err.code === 'FORBIDDEN_THIRD_PARTY_MUTATION'
  );
});

test('negative: missing extensionsDir, corrupt extensions.json, and missing rollback receipt fail cleanly', async (t) => {
  const root = await makeTempRoot(t);

  await assert.rejects(
    () => scanExtensionsEnvironment({ extensionsDir: path.join(root, 'does-not-exist') }),
    (err) => err instanceof MigrationDetectorError && err.code === 'EXTENSIONS_DIR_NOT_FOUND'
  );

  const corruptExtDir = path.join(root, 'corrupt-ext');
  fs.mkdirSync(corruptExtDir, { recursive: true });
  fs.writeFileSync(path.join(corruptExtDir, 'extensions.json'), '{not-json', 'utf8');
  await assert.rejects(
    () => scanExtensionsEnvironment({ extensionsDir: corruptExtDir }),
    (err) => err instanceof MigrationDetectorError && err.code === 'INVALID_EXTENSIONS_REGISTRY'
  );

  const blankFixture = await createSyntheticProfileFixture(path.join(root, 'blank'), { preset: 'blank' });
  await assert.rejects(
    () =>
      applyMigrationDecision({
        extensionsDir: blankFixture.extensionsDir,
        userDataDir: blankFixture.userDataDir,
        decision: 'recover-legacy',
      }),
    (err) => err instanceof MigrationDetectorError && err.code === 'MISSING_ROLLBACK_RECEIPT'
  );
});

test('positive & negative: CLI --verify-matrix, --plan --fail-on-conflict, and error exit codes', async (t) => {
  const matrixRes = runCli(['--verify-matrix', '--json']);
  assert.equal(matrixRes.status, 0, `CLI --verify-matrix failed: ${matrixRes.stderr}\n${matrixRes.stdout}`);
  const matrixJson = JSON.parse(matrixRes.stdout);
  assert.equal(matrixJson.ok, true);
  assert.equal(matrixJson.results.length, 3);

  const root = await makeTempRoot(t);
  const fixture = await createSyntheticProfileFixture(root, { preset: '13+1' });

  const planRes = runCli([
    '--plan',
    '--extensions-dir',
    fixture.extensionsDir,
    '--user-data-dir',
    fixture.userDataDir,
    '--fail-on-conflict',
    '--json',
  ]);
  assert.equal(planRes.status, 1, 'Expected exit code 1 when blocking static conflicts exist');
  const parsedPlan = JSON.parse(planRes.stdout);
  assert.equal(parsedPlan.plan.topology, '13+1');
  assert.equal(parsedPlan.plan.hasBlockingConflicts, true);

  const missingRes = runCli(['--scan', '--extensions-dir', path.join(root, 'missing'), '--json']);
  assert.equal(missingRes.status, 2);
  const parsedErr = JSON.parse(missingRes.stdout);
  assert.equal(parsedErr.ok, false);
  assert.equal(parsedErr.code, 'EXTENSIONS_DIR_NOT_FOUND');

  // Verify inventory integration works with locked baseline
  const inv = loadV2Inventory();
  assert.equal(inv.baseline.totalPackageCount, 19);
});
