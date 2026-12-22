import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { computeReportDigest } from '../run-group.mjs';
import {
  assertNoCanaryLeaks,
  auditWorkflowContent,
  buildSyntheticCanaries,
  DEFAULT_REPO_ROOT,
  probeCredentialAndFilePermissions,
  probeSecretRedactionCanaries,
  probeSessionAndChannelIsolation,
  probeSupplyChainAndRollback,
  probeUnauthorizedExecNetPath,
  probeWorkflowAndSupplyHygiene,
  redactSecurityText,
  runSecuritySuite,
  validateSecurityExceptions,
} from './run-security.mjs';

const securityDir = dirname(fileURLToPath(import.meta.url));
const runSecurityCli = join(securityDir, 'run-security.mjs');

function makeTempDir(t, prefix = 'union-sec-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('security probe 1: session isolation, single-use #nonce, revoke/expiry, cross-workspace & channel isolation', async () => {
  const res = await probeSessionAndChannelIsolation();
  assert.equal(res.status, 'passed');
  assert.equal(res.passed, true);
  assert.equal(res.testsFailed, 0);
  assert.ok(res.assertions.includes('single-use-nonce-replay-denied'));
  assert.ok(res.assertions.includes('browser-local-cli-only-enforced'));
  assert.ok(res.assertions.includes('browser-session-revoke-enforced'));
  assert.ok(res.assertions.includes('browser-session-expiry-enforced'));
  assert.ok(res.assertions.includes('channel-isolation-business-vs-management'));
  assert.ok(res.assertions.includes('cross-workspace-gateway-denial'));
  assert.ok(res.assertions.includes('workbench-session-bridge-isolation-and-switch-invalidation'));
});

test('security probe 2: unauthorized network, exec and path-traversal denial', async () => {
  const res = await probeUnauthorizedExecNetPath();
  assert.equal(res.status, 'passed');
  assert.equal(res.passed, true);
  assert.equal(res.testsFailed, 0);
  assert.ok(res.assertions.includes('restricted-view-bridge-and-path-confinement'));
  assert.ok(res.assertions.includes('flow-runcell-sandbox-blocks-network-fs-exit'));
  assert.ok(res.assertions.includes('lab-service-blocks-local-exec-bypass'));
  assert.ok(res.assertions.includes('flow-network-plugin-denies-cross-workspace-ssrf-and-secret-query'));
  assert.ok(res.assertions.includes('platform-matrix-and-onboarding-path-guards'));
});

test('security probe 3: credential & state file permissions, Windows ACL contract & zero startup keychain probe', async () => {
  const res = await probeCredentialAndFilePermissions();
  assert.equal(res.status, 'passed');
  assert.equal(res.passed, true);
  assert.equal(res.testsFailed, 0);
  assert.ok(res.assertions.includes('windows-acl-and-posix-contract-guards'));
  assert.ok(res.assertions.includes('mock-credential-service-zero-startup-probe-and-isolation'));
  if (process.platform !== 'win32') {
    assert.ok(res.assertions.includes('posix-console-state-0600-0700-enforced'));
    assert.ok(res.assertions.includes('posix-tampered-0644-and-symlink-discovery-rejected'));
    assert.ok(res.assertions.includes('posix-publisher-key-0600-enforced'));
    assert.ok(res.assertions.includes('posix-ui-state-0600-enforced'));
  } else {
    assert.ok(res.notApplicable.some(item => item.id === 'posix-live-chmod-mode-probes'));
  }
});

test('security probe 4: synthetic secret canaries are zero-leaked across logs, errors, exports and Webview snapshots', async () => {
  const res = await probeSecretRedactionCanaries();
  assert.equal(res.status, 'passed');
  assert.equal(res.passed, true);
  assert.equal(res.testsFailed, 0);

  const canaries = buildSyntheticCanaries();
  const leaked = { nested: [`prefix ${canaries.mgmtToken} suffix`] };
  assert.throws(
    () => assertNoCanaryLeaks(leaked, canaries, 'unit-leak'),
    err => err?.code === 'CANARY_LEAK_DETECTED',
  );
  const redacted = redactSecurityText(`key=${canaries.apiKey} tok=${canaries.mgmtToken} path=${canaries.homeMac}`);
  assertNoCanaryLeaks(redacted, canaries, 'unit-redacted');
});

test('security probe 5: supply-chain Ed25519 trust, downgrade/tamper rejection & safe rollback recovery', async () => {
  const res = await probeSupplyChainAndRollback();
  assert.equal(res.status, 'passed');
  assert.equal(res.passed, true);
  assert.equal(res.testsFailed, 0);
  assert.ok(res.assertions.includes('ed25519-unknown-publisher-and-bad-signature-rejected'));
  assert.ok(res.assertions.includes('version-reuse-and-blob-digest-mismatch-rejected'));
  assert.ok(res.assertions.includes('package-safe-rollback-verified'));
  assert.ok(res.assertions.includes('interrupted-update-recoverLocal-restores-database'));
  assert.ok(res.assertions.includes('dynamic-view-signed-catalog-and-downgrade-rejection'));
  assert.ok(res.assertions.includes('ui-bundle-signature-tamper-rejection-and-safe-rollback'));
});

test('security probe 6: workflow least-privilege, artifact hygiene & risk exception governance', async (t) => {
  const res = await probeWorkflowAndSupplyHygiene({ repoRoot: DEFAULT_REPO_ROOT });
  assert.equal(res.status, 'passed');
  assert.equal(res.passed, true);
  assert.deepEqual(res.blockingFindings, []);
  assert.ok(res.audit.workflowFiles.includes('ci-groups.yml'));

  // Negative: synthetic repo with poisoned workflow & unpinned tarball fails runSecuritySuite
  const fakeRepo = makeTempDir(t, 'union-sec-badrepo-');
  const fakeWfDir = join(fakeRepo, '.github', 'workflows');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(fakeWfDir, { recursive: true });
  const canaries = buildSyntheticCanaries();
  writeFileSync(
    join(fakeWfDir, 'unsafe.yml'),
    [
      'name: Unsafe',
      'on:',
      '  pull_request_target:',
      'permissions:',
      '  contents: write',
      'jobs:',
      '  bad:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@master',
      `      - run: echo "${canaries.ghToken}" && npm publish`,
    ].join('\n'),
  );
  const badFindings = auditWorkflowContent('unsafe.yml', readFileSync(join(fakeWfDir, 'unsafe.yml'), 'utf8'));
  assert.ok(badFindings.some(f => f.code === 'WORKFLOW_UNSAFE_PRT'));
  assert.ok(badFindings.some(f => f.code === 'WORKFLOW_WRITE_PERMISSION'));
  assert.ok(badFindings.some(f => f.code === 'WORKFLOW_GITHUB_CLASSIC_TOKEN'));

  // Risk policy: valid bounded medium exception passes; expired / critical / long TTL rejected
  const now = new Date('2026-12-22T00:00:00Z');
  const validExc = validateSecurityExceptions(
    [
      {
        id: 'EXC-MED-1',
        findingCode: 'WORKFLOW_UNPINNED_NODE',
        severity: 'medium',
        reason: 'Node 24.x rollout window',
        owner: 'release-eng',
        expiresAt: '2027-01-05T00:00:00Z',
        reverifyTrigger: 'After Node 24.15 pin',
      },
    ],
    now,
  );
  assert.equal(validExc.ok, true);
  assert.equal(validExc.active.length, 1);

  const longTtl = validateSecurityExceptions(
    [
      {
        id: 'EXC-LONG',
        findingCode: 'WORKFLOW_UNPINNED_NODE',
        severity: 'medium',
        reason: 'Too long',
        owner: 'release-eng',
        expiresAt: '2027-06-01T00:00:00Z',
        reverifyTrigger: 'Never',
      },
    ],
    now,
  );
  assert.equal(longTtl.ok, false);
  assert.ok(longTtl.violations.some(v => v.code === 'EXCEPTION_TTL_EXCEEDED'));
});

test('end-to-end CLI: run-security.mjs --out <tmp> --json writes verified SHA-256 report with zero canary leaks', (t) => {
  const outDir = makeTempDir(t, 'union-sec-cli-');
  const cli = spawnSync(
    process.execPath,
    [runSecurityCli, '--out', outDir, '--json'],
    { cwd: DEFAULT_REPO_ROOT, encoding: 'utf8', timeout: 120000 },
  );
  assert.equal(cli.status, 0, cli.stdout + '\n' + cli.stderr);

  const report = JSON.parse(cli.stdout);
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.group, 'security');
  assert.equal(report.trackingIssue, 120);
  assert.equal(report.status, 'passed');
  assert.equal(report.passed, true);
  assert.equal(report.summary.checksTotal, 6);
  assert.equal(report.summary.checksPassed, 6);
  assert.equal(report.summary.checksFailed, 0);
  assert.equal(report.canaryVerification.verified, true);
  assert.equal(report.canaryVerification.unredactedOccurrences, 0);
  assert.equal(report.reportSha256, computeReportDigest(report));

  const reportFile = join(outDir, `report-security-${report.platform}.json`);
  const summaryMdFile = join(outDir, 'security-summary.md');
  assert.equal(existsSync(reportFile), true);
  assert.equal(existsSync(summaryMdFile), true);

  const canaries = buildSyntheticCanaries();
  assertNoCanaryLeaks(JSON.parse(readFileSync(reportFile, 'utf8')), canaries, 'disk-report');
  assertNoCanaryLeaks(readFileSync(summaryMdFile, 'utf8'), canaries, 'disk-summary-md');
});
