import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  LOCKED_COMMIT,
  REFERENCE_CONTRIBUTION_COUNTS,
  computePayloadSha256,
  extractInventory,
  formatCanonicalJson,
  verifyInventory,
} from './inventory.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const FROZEN_PATH = path.join(HERE, 'v2-inventory.json');
const CLI_PATH = path.join(HERE, 'inventory.mjs');

let cachedActual;
function getActual() {
  if (!cachedActual) cachedActual = extractInventory(REPO_ROOT, LOCKED_COMMIT);
  return cachedActual;
}

function cloneWithRecomputedDigest(inv) {
  const copy = structuredClone(inv);
  copy.payloadSha256 = computePayloadSha256(copy);
  return copy;
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
}

test('positive: locked commit constant and git extraction match frozen v2-inventory.json byte-for-byte', () => {
  assert.equal(LOCKED_COMMIT, 'eb591d9d827809bdcde2fe52616fee65a1194c87');

  const first = extractInventory(REPO_ROOT, LOCKED_COMMIT);
  const second = extractInventory(REPO_ROOT, LOCKED_COMMIT);

  const canonicalFirst = formatCanonicalJson(first);
  const canonicalSecond = formatCanonicalJson(second);
  assert.equal(canonicalFirst, canonicalSecond, 'Repeated extraction must be byte-identical');
  assert.match(first.payloadSha256, /^[0-9a-f]{64}$/);
  assert.equal(first.payloadSha256, computePayloadSha256(first));

  assert.equal(fs.existsSync(FROZEN_PATH), true, 'v2-inventory.json must exist');
  const frozenText = fs.readFileSync(FROZEN_PATH, 'utf8');
  assert.equal(frozenText, canonicalFirst, 'Frozen JSON must match canonical extracted output byte-for-byte');

  const frozen = JSON.parse(frozenText);
  const check = verifyInventory(frozen, first);
  assert.equal(check.ok, true, `Expected verification pass, got: ${JSON.stringify(check.errors)}`);
  assert.deepEqual(check.errors, []);
});

test('positive: distinguishes 18 functional (13 member + 5 standalone) and 1 aggregator package', () => {
  const inv = extractInventory(REPO_ROOT, LOCKED_COMMIT);

  assert.equal(inv.baseline.commit, LOCKED_COMMIT);
  assert.equal(inv.baseline.functionalPackageCount, 18);
  assert.equal(inv.baseline.memberPackageCount, 13);
  assert.equal(inv.baseline.standalonePackageCount, 5);
  assert.equal(inv.baseline.aggregatorPackageCount, 1);
  assert.equal(inv.baseline.totalPackageCount, 19);

  const members = inv.packages.filter((p) => p.membership === 'member');
  const standalone = inv.packages.filter((p) => p.membership === 'standalone');
  const aggregators = inv.packages.filter((p) => p.membership === 'aggregator');

  assert.equal(members.length, 13);
  assert.equal(standalone.length, 5);
  assert.equal(aggregators.length, 1);

  const aggregator = aggregators[0];
  assert.equal(aggregator.moduleId, 'union');
  assert.equal(aggregator.legacyExtensionId, 'union.union');
  assert.equal(aggregator.directory, 'vscode-union');
  assert.equal(aggregator.extensionPack.length, 13);
  assert.deepEqual(
    [...aggregator.extensionPack].sort(),
    members.map((m) => m.legacyExtensionId).sort()
  );

  for (const pkg of inv.packages) {
    assert.equal(pkg.version, '2.0.0', `Unexpected version for ${pkg.moduleId}`);
    assert.equal(pkg.legacyExtensionId, `union.${pkg.moduleId}`);
    assert.equal(typeof pkg.displayName, 'string');
    assert.ok(pkg.displayName.length > 0);
    assert.ok(Array.isArray(pkg.activationEvents));
    assert.ok(Array.isArray(pkg.extensionDependencies));
  }

  // Historical residual directory names vs moduleId
  const dirAliases = Object.fromEntries(
    inv.contributionsSummary.aliasesAndResiduals.historicalExtensionDirectories.map((x) => [
      x.directory,
      x.moduleId,
    ])
  );
  assert.deepEqual(dirAliases, {
    'vscode-unicards': 'unianki',
    'vscode-unidataset': 'unidata',
    'vscode-unidoc': 'unioffice',
    'vscode-unimaterials': 'unistorage',
  });
});

test('positive: reconciles all 9 contribution counts, duplicates, extra contributes, and runtime aliases', () => {
  const inv = extractInventory(REPO_ROOT, LOCKED_COMMIT);
  const summary = inv.contributionsSummary;

  assert.deepEqual(REFERENCE_CONTRIBUTION_COUNTS, {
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
  assert.deepEqual(summary.actualCounts, REFERENCE_CONTRIBUTION_COUNTS);
  assert.deepEqual(summary.aggregatorCounts, {
    commands: 0,
    menuItems: 0,
    keybindings: 0,
    views: 0,
    viewContainers: 0,
    customEditors: 0,
    configurationProperties: 0,
    languages: 0,
    grammars: 0,
  });

  for (const key of Object.keys(REFERENCE_CONTRIBUTION_COUNTS)) {
    assert.equal(summary.reconciliation[key].deltaFromReference, 0);
    assert.equal(summary.reconciliation[key].raw, REFERENCE_CONTRIBUTION_COUNTS[key]);
  }

  // Known grammar scope reuse & extra submenu contribution
  assert.equal(summary.uniqueCounts.grammars, 10);
  assert.equal(summary.duplicates.grammars.length, 1);
  assert.equal(summary.duplicates.grammars[0].scopeName, 'source.json.unitime');
  assert.equal(summary.uniqueCounts.submenus, 1);
  assert.equal(summary.aliasesAndResiduals.extraContributes.submenus[0].id, 'unimap.exportSubmenu');

  // UniStorage runtime legacy command aliases (unidataset.* -> unistorage.*)
  const runtimeAliases = summary.aliasesAndResiduals.runtimeCommandAliases;
  assert.equal(runtimeAliases.length, 11);
  assert.ok(runtimeAliases.some((a) => a.aliasCommand === 'unidataset.newDataset' && a.conditional === false));
  assert.ok(runtimeAliases.some((a) => a.aliasCommand === 'unidataset.openDataset' && a.conditional === true));
});

test('positive: usage audit covers all 5 categories stably with expected critical touchpoints', () => {
  const inv = extractInventory(REPO_ROOT, LOCKED_COMMIT);
  const categories = ['getExtension', 'draftsAndBackups', 'workspaceState', 'resourceRoots', 'secretStorage'];

  let total = 0;
  for (const cat of categories) {
    const entries = inv.usageAudit[cat];
    assert.ok(Array.isArray(entries) && entries.length > 0, `Expected non-empty usageAudit.${cat}`);
    assert.equal(inv.usageAudit.summary[cat], entries.length);
    total += entries.length;

    for (const entry of entries) {
      assert.equal(entry.category, cat);
      assert.equal(typeof entry.directory, 'string');
      assert.equal(typeof entry.file, 'string');
      assert.ok(Number.isInteger(entry.line) && entry.line >= 1);
      assert.equal(typeof entry.symbol, 'string');
      assert.equal(typeof entry.detail, 'string');
      assert.ok(entry.detail.length > 0);
    }

    // Verify stable sort order
    const sorted = [...entries].sort((a, b) =>
      a.directory.localeCompare(b.directory) ||
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.category.localeCompare(b.category) ||
      a.symbol.localeCompare(b.symbol) ||
      a.detail.localeCompare(b.detail)
    );
    assert.deepEqual(entries, sorted, `usageAudit.${cat} must be stably sorted`);
  }
  assert.equal(inv.usageAudit.summary.total, total);

  // Critical touchpoints per category
  assert.ok(
    inv.usageAudit.getExtension.some(
      (e) => e.directory === 'vscode-unimaterials' && e.detail.includes('union.unidata')
    )
  );
  assert.ok(
    inv.usageAudit.getExtension.some(
      (e) => e.detail.includes('union.unimaterials')
    ),
    'Legacy alias union.unimaterials getExtension lookup must be audited'
  );
  assert.ok(
    inv.usageAudit.draftsAndBackups.some(
      (e) => e.detail.includes('.unimap/type-editor-backups')
    ),
    '.unimap/type-editor-backups must be audited'
  );
  assert.ok(
    inv.usageAudit.draftsAndBackups.some(
      (e) => e.directory === 'vscode-unimap' && e.detail.includes('recovery-v1')
    )
  );
  assert.ok(
    inv.usageAudit.draftsAndBackups.some(
      (e) => e.directory === 'vscode-unimap' && e.detail.includes('type-drafts-v1')
    )
  );
  assert.ok(
    inv.usageAudit.draftsAndBackups.some(
      (e) => e.directory === 'vscode-unikeys' && e.detail.includes('.unikeys-bak')
    )
  );
  assert.ok(
    inv.usageAudit.workspaceState.some(
      (e) => e.directory === 'vscode-uniagents' && e.detail.includes('uniagents.connectedSlotIds')
    )
  );
  assert.ok(
    inv.usageAudit.workspaceState.some(
      (e) => e.directory === 'vscode-unimap' && e.symbol === 'globalStorageUri'
    )
  );
  assert.ok(
    inv.usageAudit.resourceRoots.some(
      (e) => e.directory === 'vscode-unipapers' && e.symbol === 'asWebviewUri'
    )
  );
  assert.ok(
    inv.usageAudit.resourceRoots.some(
      (e) => e.directory === 'vscode-unimap' && e.symbol === 'localResourceRoots'
    )
  );
  assert.ok(
    inv.usageAudit.secretStorage.some(
      (e) => e.directory === 'vscode-uniagents' && e.symbol === 'secrets.store'
    )
  );
  assert.ok(
    inv.usageAudit.secretStorage.some(
      (e) => e.directory === 'vscode-uniagents' && e.symbol === 'secrets.get'
    )
  );
  assert.ok(
    inv.usageAudit.secretStorage.some(
      (e) => e.directory === 'vscode-uniagents' && e.symbol === 'secrets.delete'
    )
  );
});

test('positive: CLI --check passes and --generate reproduces identical canonical file', () => {
  const checkRes = runCli(['--check', '--json']);
  assert.equal(checkRes.status, 0, `CLI --check failed: ${checkRes.stderr}\n${checkRes.stdout}`);
  const checkJson = JSON.parse(checkRes.stdout);
  assert.equal(checkJson.ok, true);
  assert.equal(checkJson.commit, LOCKED_COMMIT);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-inv-gen-'));
  try {
    const outFile = path.join(tmpDir, 'generated.json');
    const genRes = runCli(['--generate', '--file', outFile, '--json']);
    assert.equal(genRes.status, 0, `CLI --generate failed: ${genRes.stderr}`);
    assert.equal(fs.readFileSync(outFile, 'utf8'), fs.readFileSync(FROZEN_PATH, 'utf8'));

    const verifyGen = runCli(['--check', '--file', outFile]);
    assert.equal(verifyGen.status, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('negative: deleting 1 command fails verification with COMMAND_MISMATCH and diff path', () => {
  const actual = getActual();
  const tampered = structuredClone(actual);
  const unimap = tampered.packages.find((p) => p.moduleId === 'unimap');
  assert.ok(unimap && unimap.contributions.commands.length > 0);
  unimap.contributions.commands.pop();
  const tamperedWithDigest = cloneWithRecomputedDigest(tampered);

  const result = verifyInventory(tamperedWithDigest, actual);
  assert.equal(result.ok, false);
  const cmdErr = result.errors.find((e) => e.code === 'COMMAND_MISMATCH');
  assert.ok(cmdErr, `Expected COMMAND_MISMATCH, got: ${JSON.stringify(result.errors)}`);
  assert.match(cmdErr.path, /^packages\.unimap\.contributions\.commands/);
});

test('negative: tampering a declared resource path fails verification with RESOURCE_PATH_MISMATCH', () => {
  const actual = getActual();
  const tampered = structuredClone(actual);
  const unimap = tampered.packages.find((p) => p.moduleId === 'unimap');
  unimap.resources.icon = 'media/tampered-icon.png';
  unimap.resources.declaredPaths = unimap.resources.declaredPaths.map((p) =>
    p === 'media/unimap-128.png' ? 'media/tampered-icon.png' : p
  );
  const tamperedWithDigest = cloneWithRecomputedDigest(tampered);

  const result = verifyInventory(tamperedWithDigest, actual);
  assert.equal(result.ok, false);
  const resErr = result.errors.find((e) => e.code === 'RESOURCE_PATH_MISMATCH');
  assert.ok(resErr, `Expected RESOURCE_PATH_MISMATCH, got: ${JSON.stringify(result.errors)}`);
  assert.match(resErr.path, /^packages\.unimap\.resources/);
});

test('negative: removing a package fails verification with PACKAGE_MISSING', () => {
  const actual = getActual();
  const tampered = structuredClone(actual);
  tampered.packages = tampered.packages.filter((p) => p.moduleId !== 'unichem');
  const tamperedWithDigest = cloneWithRecomputedDigest(tampered);

  const result = verifyInventory(tamperedWithDigest, actual);
  assert.equal(result.ok, false);
  const pkgErr = result.errors.find((e) => e.code === 'PACKAGE_MISSING');
  assert.ok(pkgErr, `Expected PACKAGE_MISSING, got: ${JSON.stringify(result.errors)}`);
  assert.equal(pkgErr.path, 'packages.unichem');
});

test('negative: changing a legacyExtensionId fails verification with LEGACY_EXTENSION_ID_MISMATCH', () => {
  const actual = getActual();
  const tampered = structuredClone(actual);
  const unianki = tampered.packages.find((p) => p.moduleId === 'unianki');
  unianki.legacyExtensionId = 'union.unicards';
  const tamperedWithDigest = cloneWithRecomputedDigest(tampered);

  const result = verifyInventory(tamperedWithDigest, actual);
  assert.equal(result.ok, false);
  const idErr = result.errors.find((e) => e.code === 'LEGACY_EXTENSION_ID_MISMATCH');
  assert.ok(idErr, `Expected LEGACY_EXTENSION_ID_MISMATCH, got: ${JSON.stringify(result.errors)}`);
  assert.equal(idErr.path, 'packages.unianki.legacyExtensionId');
});

test('negative: altering a getExtension or secretStorage usage audit entry fails with USAGE_AUDIT_MISMATCH', () => {
  const actual = getActual();

  // Tamper getExtension
  const tamperedGetExt = structuredClone(actual);
  tamperedGetExt.usageAudit.getExtension.pop();
  const resGetExt = verifyInventory(cloneWithRecomputedDigest(tamperedGetExt), actual);
  assert.equal(resGetExt.ok, false);
  const errGetExt = resGetExt.errors.find((e) => e.code === 'USAGE_AUDIT_MISMATCH');
  assert.ok(errGetExt, `Expected USAGE_AUDIT_MISMATCH for getExtension, got: ${JSON.stringify(resGetExt.errors)}`);
  assert.match(errGetExt.path, /^usageAudit\.getExtension/);

  // Tamper secretStorage
  const tamperedSecrets = structuredClone(actual);
  tamperedSecrets.usageAudit.secretStorage[0].detail = 'tampered-secret-call';
  const resSecrets = verifyInventory(cloneWithRecomputedDigest(tamperedSecrets), actual);
  assert.equal(resSecrets.ok, false);
  const errSecrets = resSecrets.errors.find((e) => e.code === 'USAGE_AUDIT_MISMATCH');
  assert.ok(errSecrets, `Expected USAGE_AUDIT_MISMATCH for secretStorage, got: ${JSON.stringify(resSecrets.errors)}`);
  assert.match(errSecrets.path, /^usageAudit\.secretStorage/);
});

test('negative: tampering payloadSha256 without modifying payload fails with DIGEST_MISMATCH', () => {
  const actual = getActual();
  const tampered = structuredClone(actual);
  tampered.payloadSha256 = '0'.repeat(64);

  const result = verifyInventory(tampered, actual);
  assert.equal(result.ok, false);
  const digestErr = result.errors.find((e) => e.code === 'DIGEST_MISMATCH');
  assert.ok(digestErr, `Expected DIGEST_MISMATCH, got: ${JSON.stringify(result.errors)}`);
  assert.equal(digestErr.path, 'payloadSha256');
});

test('negative: invalid or missing git commit fails cleanly without touching files', () => {
  assert.throws(
    () => extractInventory(REPO_ROOT, '0000000000000000000000000000000000000000'),
    (err) => err && err.code === 'INVALID_COMMIT'
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-inv-badcommit-'));
  try {
    const outFile = path.join(tmpDir, 'should-not-exist.json');
    const res = runCli(['--generate', '--commit', '0000000000000000000000000000000000000000', '--file', outFile, '--json']);
    assert.notEqual(res.status, 0);
    assert.equal(fs.existsSync(outFile), false, 'Failed --generate must not create output file');

    // Also verify existing file is not overwritten
    fs.writeFileSync(outFile, '{"sentinel":true}\n', 'utf8');
    const res2 = runCli(['--generate', '--commit', 'nonexistent-ref-xyz', '--file', outFile]);
    assert.notEqual(res2.status, 0);
    assert.equal(fs.readFileSync(outFile, 'utf8'), '{"sentinel":true}\n');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('negative: CLI --check on a tampered temp copy exits non-zero with error details', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'union-inv-tamper-'));
  try {
    const frozen = JSON.parse(fs.readFileSync(FROZEN_PATH, 'utf8'));

    // 1. Deleted command
    const tamperedCmd = structuredClone(frozen);
    const unidit = tamperedCmd.packages.find((p) => p.moduleId === 'unidit');
    unidit.contributions.commands.shift();
    tamperedCmd.payloadSha256 = computePayloadSha256(tamperedCmd);

    const tmpCmdFile = path.join(tmpDir, 'tampered-cmd.json');
    fs.writeFileSync(tmpCmdFile, formatCanonicalJson(tamperedCmd), 'utf8');

    const resCmd = runCli(['--check', '--file', tmpCmdFile, '--json']);
    assert.notEqual(resCmd.status, 0, 'CLI --check on tampered command file must exit non-zero');
    const parsedCmd = JSON.parse(resCmd.stdout);
    assert.equal(parsedCmd.ok, false);
    assert.ok(parsedCmd.errors.some((e) => e.code === 'COMMAND_MISMATCH'));

    // 2. Tampered resource path
    const tamperedRes = structuredClone(frozen);
    const unipapers = tamperedRes.packages.find((p) => p.moduleId === 'unipapers');
    unipapers.resources.main = 'dist/tampered.js';
    tamperedRes.payloadSha256 = computePayloadSha256(tamperedRes);

    const tmpResFile = path.join(tmpDir, 'tampered-res.json');
    fs.writeFileSync(tmpResFile, formatCanonicalJson(tamperedRes), 'utf8');

    const resPath = runCli(['--check', '--file', tmpResFile, '--json']);
    assert.notEqual(resPath.status, 0, 'CLI --check on tampered resource path must exit non-zero');
    const parsedRes = JSON.parse(resPath.stdout);
    assert.equal(parsedRes.ok, false);
    assert.ok(parsedRes.errors.some((e) => e.code === 'RESOURCE_PATH_MISMATCH'));

    // 3. Non-canonical JSON formatting
    const nonCanonicalFile = path.join(tmpDir, 'non-canonical.json');
    fs.writeFileSync(nonCanonicalFile, JSON.stringify(frozen), 'utf8');
    const resFmt = runCli(['--check', '--file', nonCanonicalFile, '--json']);
    assert.notEqual(resFmt.status, 0, 'CLI --check on non-canonical JSON must exit non-zero');
    const parsedFmt = JSON.parse(resFmt.stdout);
    assert.equal(parsedFmt.ok, false);
    assert.ok(parsedFmt.errors.some((e) => e.code === 'CANONICAL_FORMAT_MISMATCH'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
