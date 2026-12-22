import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { getChangedFilesFromGit, loadManifest, selectGroups, writeGitHubOutputs } from './select-groups.mjs';
import { computeReportDigest, detectCurrentPlatform, runGroup, sanitizeText } from './run-group.mjs';
import { renderSummaryMarkdown, verifyReports } from './summarize.mjs';

const ciDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(ciDir, '..', '..');
const selectCli = join(ciDir, 'select-groups.mjs');
const runCli = join(ciDir, 'run-group.mjs');
const summarizeCli = join(ciDir, 'summarize.mjs');
const workflowPath = join(repoRoot, '.github', 'workflows', 'ci-groups.yml');
const TEST_SHA = 'daf0a42a52d74256df994b4558821ded9c8d75fe';

function makeTempDir(t, prefix = 'union-ci-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('manifest defines required groups, platforms, modes and pending metadata', () => {
  const manifest = loadManifest();
  assert.equal(manifest.schemaVersion, 1);
  assert.deepEqual(Object.keys(manifest.platforms).sort(), ['linux-x64', 'macos-arm64', 'windows-x64']);
  assert.deepEqual(Object.keys(manifest.modes).sort(), ['candidate', 'diff', 'manual', 'schedule']);
  assert.deepEqual(Object.keys(manifest.groups).sort(), [
    'all',
    'basic',
    'basic/core',
    'basic/plugins',
    'performance',
    'security',
  ]);
  assert.equal(manifest.groups['basic/core'].status, 'implemented');
  assert.equal(manifest.groups['basic/plugins'].status, 'implemented');
  assert.ok(manifest.groups['basic/core'].checks.some(c => c.id === 'core-integration'));
  assert.ok(manifest.groups['basic/plugins'].checks.some(c => c.id === 'plugin-integration'));
  assert.equal(manifest.groups.performance.status, 'implemented');
  assert.equal(manifest.groups.performance.trackingIssue, 119);
  assert.ok(manifest.groups.performance.checks.some(c => c.id === 'performance-tests'));
  assert.ok(manifest.groups.performance.checks.some(c => c.id === 'performance-runner'));
  assert.equal(manifest.groups.security.status, 'implemented');
  assert.equal(manifest.groups.security.trackingIssue, 120);
  assert.ok(manifest.groups.security.checks.some(c => c.id === 'security-tests'));
  assert.ok(manifest.groups.security.checks.some(c => c.id === 'security-runner'));
  assert.ok(manifest.groups.security.checks.some(c => c.id === 'candidate-gate-tests'));
  assert.equal(manifest.groups.all.status, 'implemented');
  assert.equal(manifest.candidateGate.trackingIssue, 122);
  assert.equal(manifest.candidateGate.canPublishRelease, false);
  assert.equal(manifest.candidateGate.autoPublishBlocked, true);
  assert.deepEqual(manifest.requiredEvidenceDomains, ['realViews', 'legacyV2Fixtures', 'runtimeAndLicenseNotices']);
});

test('diff mode: single plugin file selects basic/plugins only', () => {
  const plan = selectGroups({
    event: 'pull_request',
    mode: 'diff',
    sha: TEST_SHA,
    files: ['vscode-unichem/src/extension.ts'],
  });
  assert.deepEqual(plan.selectedGroups, ['basic/plugins']);
  assert.deepEqual(plan.pendingGroups, []);
  assert.deepEqual(plan.platforms, ['linux-x64']);
  assert.equal(plan.expectedJobs.length, 1);
  assert.equal(plan.expectedJobs[0].group, 'basic/plugins');
  assert.equal(plan.expectedJobs[0].platform, 'linux-x64');
  assert.equal(plan.expectedJobs[0].runner, 'ubuntu-latest');
  assert.ok(plan.reasons.some(r => r.rule === 'plugin-or-sdk-change'));
});

test('diff mode: single core file selects basic/core only', () => {
  const plan = selectGroups({
    event: 'pull_request',
    mode: 'diff',
    sha: TEST_SHA,
    files: ['packages/unigateway/src/router.mjs'],
  });
  assert.deepEqual(plan.selectedGroups, ['basic/core']);
  assert.deepEqual(plan.pendingGroups, []);
  assert.deepEqual(plan.platforms, ['linux-x64']);
  assert.ok(plan.reasons.some(r => r.rule === 'core-engine-or-gateway-change'));
});

test('diff mode: shared contracts, lockfile and workflow changes select expected groups', () => {
  for (const file of ['packages/platform-contracts/src/index.ts', 'pnpm-lock.yaml']) {
    const plan = selectGroups({
      event: 'push',
      mode: 'diff',
      sha: TEST_SHA,
      files: [file],
    });
    assert.deepEqual(plan.selectedGroups, ['basic/core', 'basic/plugins'], file);
    assert.deepEqual(plan.pendingGroups, [], file);
    assert.ok(
      plan.reasons.some(r => r.rule === 'shared-contract-or-orchestration-change'),
      `expected shared-contract reason for ${file}`,
    );
  }

  for (const file of ['.github/workflows/ci-groups.yml', 'scripts/ci/select-groups.mjs']) {
    const plan = selectGroups({
      event: 'push',
      mode: 'diff',
      sha: TEST_SHA,
      files: [file],
    });
    assert.deepEqual(plan.selectedGroups, ['basic/core', 'basic/plugins', 'security'], file);
    assert.ok(plan.reasons.some(r => r.rule === 'ci-workflow-or-orchestration-change'), file);
  }

  const perfPlan = selectGroups({
    event: 'pull_request',
    mode: 'diff',
    sha: TEST_SHA,
    files: ['scripts/ci/perf/run-perf.mjs'],
  });
  assert.deepEqual(perfPlan.selectedGroups, ['performance']);

  const secPlan = selectGroups({
    event: 'pull_request',
    mode: 'diff',
    sha: TEST_SHA,
    files: ['scripts/ci/security/run-security.mjs'],
  });
  assert.deepEqual(secPlan.selectedGroups, ['security']);
});

test('diff mode: unknown path and empty diff trigger conservative expansion', () => {
  const unknownPlan = selectGroups({
    event: 'pull_request',
    mode: 'diff',
    sha: TEST_SHA,
    files: ['experimental/new-subsystem/foo.txt'],
  });
  assert.deepEqual(unknownPlan.selectedGroups, ['basic/core', 'basic/plugins']);
  assert.ok(unknownPlan.reasons.some(r => r.rule === 'unknown-path-conservative'));

  const emptyPlan = selectGroups({
    event: 'push',
    mode: 'diff',
    sha: TEST_SHA,
    files: [],
  });
  assert.deepEqual(emptyPlan.selectedGroups, ['basic/core', 'basic/plugins']);
  assert.ok(emptyPlan.reasons.some(r => r.rule === 'missing-diff-conservative'));
});

test('diff mode: docs-only changes select minimal basic/core gate without pulling core on plugin+doc changes', () => {
  const docsOnly = selectGroups({
    event: 'pull_request',
    mode: 'diff',
    sha: TEST_SHA,
    files: ['docs/guide/ci-groups.md'],
  });
  assert.deepEqual(docsOnly.selectedGroups, ['basic/core']);
  assert.ok(docsOnly.reasons.some(r => r.rule === 'docs-only-minimal-core-gate'));

  const pluginWithDocs = selectGroups({
    event: 'pull_request',
    mode: 'diff',
    sha: TEST_SHA,
    files: ['vscode-unichem/src/extension.ts', 'docs/guide/ci-groups.md'],
  });
  assert.deepEqual(pluginWithDocs.selectedGroups, ['basic/plugins']);
});

test('manual mode supports single group + single platform and validates inputs', () => {
  const plan = selectGroups({
    event: 'workflow_dispatch',
    mode: 'manual',
    group: 'basic/plugins',
    platform: 'macos-arm64',
    sha: TEST_SHA,
  });
  assert.deepEqual(plan.selectedGroups, ['basic/plugins']);
  assert.deepEqual(plan.pendingGroups, []);
  assert.deepEqual(plan.platforms, ['macos-arm64']);
  assert.deepEqual(
    plan.expectedJobs.map(j => [j.group, j.platform, j.runner, j.status]),
    [['basic/plugins', 'macos-arm64', 'macos-latest', 'implemented']],
  );
});

test('schedule and candidate modes cover all 3 platforms and include all 4 implemented groups', () => {
  for (const cfg of [
    { event: 'schedule', mode: 'schedule' },
    { event: 'workflow_dispatch', mode: 'candidate', group: 'all', platform: 'all' },
    { event: 'push', mode: 'candidate', group: 'all', platform: 'all' },
  ]) {
    const plan = selectGroups({ ...cfg, sha: TEST_SHA });
    assert.deepEqual(plan.selectedGroups, ['basic/core', 'basic/plugins', 'performance', 'security']);
    assert.deepEqual(plan.pendingGroups, []);
    assert.deepEqual(plan.platforms, ['linux-x64', 'macos-arm64', 'windows-x64']);
    const implJobs = plan.expectedJobs.filter(j => j.status === 'implemented');
    const pendingJobs = plan.expectedJobs.filter(j => j.status === 'pending');
    assert.equal(implJobs.length, 12);
    assert.equal(pendingJobs.length, 0);
    assert.ok(implJobs.every(j => j.required === true));
  }
});

test('negative: unknown group and unknown platform are rejected with non-zero exit', () => {
  assert.throws(
    () => selectGroups({ event: 'workflow_dispatch', mode: 'manual', group: 'nonexistent', platform: 'all', sha: TEST_SHA }),
    /Unknown group/,
  );
  assert.throws(
    () => selectGroups({ event: 'workflow_dispatch', mode: 'manual', group: 'basic', platform: 'solaris-sparc', sha: TEST_SHA }),
    /Unknown platform/,
  );

  const badGroupCli = spawnSync(
    process.execPath,
    [selectCli, '--event', 'workflow_dispatch', '--mode', 'manual', '--group', 'bad/group', '--platform', 'linux-x64', '--sha', TEST_SHA],
    { encoding: 'utf8' },
  );
  assert.notEqual(badGroupCli.status, 0);

  const badPlatformCli = spawnSync(
    process.execPath,
    [selectCli, '--event', 'workflow_dispatch', '--mode', 'manual', '--group', 'basic', '--platform', 'freebsd-x64', '--sha', TEST_SHA],
    { encoding: 'utf8' },
  );
  assert.notEqual(badPlatformCli.status, 0);
});

test('sanitizeText strips user home paths and redacts secret-like patterns', () => {
  const sample = `Error at ${homedir()}/secret-dir with Authorization: Bearer super_secret_tok_1234567890 and ghp_abcdefghijklmnopqrstuvwxyz0123456789`;
  const clean = sanitizeText(sample);
  assert.equal(clean.includes(homedir()), false);
  assert.equal(clean.includes('super_secret_tok_1234567890'), false);
  assert.equal(clean.includes('ghp_abcdefghijklmnopqrstuvwxyz0123456789'), false);
});

test('pending groups write status=pending, passed=false and never claim pass', (t) => {
  const outDir = makeTempDir(t, 'union-pending-');
  const syntheticManifest = loadManifest();
  syntheticManifest.groups['synthetic/pending'] = {
    id: 'synthetic/pending',
    slug: 'synthetic-pending',
    kind: 'leaf',
    status: 'pending',
    trackingIssue: 999,
    pendingReason: 'Synthetic unimplemented group for anti-false-green guard',
    checks: [],
  };
  const manifestPath = join(outDir, 'pending-manifest.json');
  writeFileSync(manifestPath, JSON.stringify(syntheticManifest, null, 2));

  const res = runGroup({
    manifest: syntheticManifest,
    group: 'synthetic/pending',
    platform: 'linux-x64',
    sha: TEST_SHA,
    outDir,
    cwd: repoRoot,
  });
  assert.equal(res.reports.length, 1);
  const report = res.reports[0];
  assert.equal(report.status, 'pending');
  assert.equal(report.passed, false);
  assert.equal(report.trackingIssue, 999);
  assert.ok(report.pendingReason.length > 0);
  assert.equal(report.reportSha256, computeReportDigest(report));

  const strictRun = spawnSync(
    process.execPath,
    [runCli, '--manifest', manifestPath, '--group', 'synthetic/pending', '--platform', 'linux-x64', '--sha', TEST_SHA, '--out', outDir, '--fail-on-pending'],
    { encoding: 'utf8', cwd: repoRoot },
  );
  assert.notEqual(strictRun.status, 0);
});

test('summarize.mjs rejects failed, skipped, cancelled, missing, tampered digest, wrong commitSha, and fake-passed pending reports', (t) => {
  function makeValidReport(group, groupSlug, platform, overrides = {}) {
    const base = {
      schemaVersion: 1,
      group,
      groupSlug,
      platform,
      hostPlatform: platform,
      commitSha: TEST_SHA,
      status: 'passed',
      passed: true,
      trackingIssue: group === 'basic/core' ? 123 : 124,
      startedAt: '2026-12-22T00:00:00.000Z',
      finishedAt: '2026-12-22T00:00:01.000Z',
      durationMs: 1000,
      summary: {
        checksTotal: 1,
        checksPassed: 1,
        checksFailed: 0,
        checksNotApplicable: 0,
        testsTotal: 5,
        testsPassed: 5,
        testsFailed: 0,
        testsSkipped: 0,
      },
      checks: [{ id: 'sample', status: 'passed', testsTotal: 5, testsPassed: 5, testsFailed: 0, testsSkipped: 0 }],
      notApplicable: [],
      ...overrides,
    };
    const digest = overrides.reportSha256 ?? computeReportDigest(base);
    return { ...base, reportSha256: digest };
  }

  const plan = selectGroups({
    event: 'workflow_dispatch',
    mode: 'manual',
    group: 'basic',
    platform: 'linux-x64',
    sha: TEST_SHA,
  });

  // Positive control
  {
    const dir = makeTempDir(t, 'sum-ok-');
    writeFileSync(join(dir, 'report-basic-core-linux-x64.json'), JSON.stringify(makeValidReport('basic/core', 'basic-core', 'linux-x64')));
    writeFileSync(join(dir, 'report-basic-plugins-linux-x64.json'), JSON.stringify(makeValidReport('basic/plugins', 'basic-plugins', 'linux-x64')));
    const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA });
    assert.equal(res.ok, true);
    assert.equal(res.verdict, 'passed');
    assert.equal(res.violations.length, 0);
  }

  // 1. Failed report
  {
    const dir = makeTempDir(t, 'sum-fail-');
    writeFileSync(join(dir, 'report-basic-core-linux-x64.json'), JSON.stringify(makeValidReport('basic/core', 'basic-core', 'linux-x64', {
      status: 'failed',
      passed: false,
      summary: { checksTotal: 1, checksPassed: 0, checksFailed: 1, checksNotApplicable: 0, testsTotal: 5, testsPassed: 4, testsFailed: 1, testsSkipped: 0 },
    })));
    writeFileSync(join(dir, 'report-basic-plugins-linux-x64.json'), JSON.stringify(makeValidReport('basic/plugins', 'basic-plugins', 'linux-x64')));
    const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some(v => v.code === 'JOB_FAILED'));
  }

  // 2. Skipped report (via report status and via jobStatuses)
  {
    const dir = makeTempDir(t, 'sum-skip-');
    writeFileSync(join(dir, 'report-basic-core-linux-x64.json'), JSON.stringify(makeValidReport('basic/core', 'basic-core', 'linux-x64', {
      status: 'skipped',
      passed: false,
    })));
    writeFileSync(join(dir, 'report-basic-plugins-linux-x64.json'), JSON.stringify(makeValidReport('basic/plugins', 'basic-plugins', 'linux-x64')));
    const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA, jobStatuses: { 'basic/core': 'skipped', 'basic/plugins': 'success' } });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some(v => v.code === 'JOB_SKIPPED'));
  }

  // 3. Cancelled report
  {
    const dir = makeTempDir(t, 'sum-cancel-');
    writeFileSync(join(dir, 'report-basic-core-linux-x64.json'), JSON.stringify(makeValidReport('basic/core', 'basic-core', 'linux-x64', {
      status: 'cancelled',
      passed: false,
    })));
    writeFileSync(join(dir, 'report-basic-plugins-linux-x64.json'), JSON.stringify(makeValidReport('basic/plugins', 'basic-plugins', 'linux-x64')));
    const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA, jobStatuses: { 'basic/core': 'cancelled', 'basic/plugins': 'success' } });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some(v => v.code === 'JOB_CANCELLED'));
  }

  // 4. Missing report
  {
    const dir = makeTempDir(t, 'sum-missing-');
    writeFileSync(join(dir, 'report-basic-core-linux-x64.json'), JSON.stringify(makeValidReport('basic/core', 'basic-core', 'linux-x64')));
    const planPath = join(dir, 'plan.json');
    writeFileSync(planPath, JSON.stringify(plan));
    const cli = spawnSync(
      process.execPath,
      [summarizeCli, '--plan', planPath, '--reports-dir', dir, '--sha', TEST_SHA],
      { encoding: 'utf8' },
    );
    assert.notEqual(cli.status, 0);
    assert.match(cli.stdout + cli.stderr, /MISSING_REPORT/);
  }

  // 5. Tampered reportSha256
  {
    const dir = makeTempDir(t, 'sum-tamper-');
    const tampered = makeValidReport('basic/core', 'basic-core', 'linux-x64');
    tampered.summary.testsPassed = 999; // Mutate after computing digest
    writeFileSync(join(dir, 'report-basic-core-linux-x64.json'), JSON.stringify(tampered));
    writeFileSync(join(dir, 'report-basic-plugins-linux-x64.json'), JSON.stringify(makeValidReport('basic/plugins', 'basic-plugins', 'linux-x64')));
    const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some(v => v.code === 'DIGEST_MISMATCH'));
  }

  // 6. Wrong commitSha
  {
    const dir = makeTempDir(t, 'sum-sha-');
    writeFileSync(join(dir, 'report-basic-core-linux-x64.json'), JSON.stringify(makeValidReport('basic/core', 'basic-core', 'linux-x64', {
      commitSha: '000000000000000000000000000000000000dead',
    })));
    writeFileSync(join(dir, 'report-basic-plugins-linux-x64.json'), JSON.stringify(makeValidReport('basic/plugins', 'basic-plugins', 'linux-x64')));
    const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some(v => v.code === 'SHA_MISMATCH'));
  }

  // 7. Pending group falsely marked passed must be rejected
  {
    const synthManifest = loadManifest();
    synthManifest.groups['synthetic/pending'] = {
      id: 'synthetic/pending',
      slug: 'synthetic-pending',
      kind: 'leaf',
      status: 'pending',
      trackingIssue: 999,
      pendingReason: 'Synthetic pending group',
      checks: [],
    };
    synthManifest.groups.all.members = [...synthManifest.groups.all.members, 'synthetic/pending'];
    const allPlan = selectGroups({
      manifest: synthManifest,
      event: 'workflow_dispatch',
      mode: 'manual',
      group: 'all',
      platform: 'linux-x64',
      sha: TEST_SHA,
    });
    const dir = makeTempDir(t, 'sum-pending-fake-');
    writeFileSync(join(dir, 'report-basic-core-linux-x64.json'), JSON.stringify(makeValidReport('basic/core', 'basic-core', 'linux-x64')));
    writeFileSync(join(dir, 'report-basic-plugins-linux-x64.json'), JSON.stringify(makeValidReport('basic/plugins', 'basic-plugins', 'linux-x64')));
    writeFileSync(join(dir, 'report-performance-linux-x64.json'), JSON.stringify(makeValidReport('performance', 'performance', 'linux-x64')));
    writeFileSync(join(dir, 'report-security-linux-x64.json'), JSON.stringify(makeValidReport('security', 'security', 'linux-x64')));
    writeFileSync(join(dir, 'report-synthetic-pending-linux-x64.json'), JSON.stringify(makeValidReport('synthetic/pending', 'synthetic-pending', 'linux-x64')));
    const res = verifyReports({ plan: allPlan, reportsDir: dir, expectedSha: TEST_SHA });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some(v => v.code === 'PENDING_MARKED_PASSED'));
  }
});

test('workflow .github/workflows/ci-groups.yml satisfies security, matrix, concurrency and trigger invariants', () => {
  const yml = readFileSync(workflowPath, 'utf8');
  // Minimal read-only permissions, no write permissions or publish tokens
  assert.match(yml, /permissions:\s*\n\s+contents:\s*read/);
  assert.doesNotMatch(yml, /\b(packages|deployments|id-token|actions|checks|pull-requests|issues|statuses):\s*write/);
  assert.doesNotMatch(yml, /contents:\s*write/);
  assert.doesNotMatch(yml, /NPM_TOKEN|VSCE_PAT|OVSX_PAT|npm publish|vsce publish|gh release/);

  // Targets release/union-2 without modifying default branch main
  assert.match(yml, /push:\s*\n\s+branches:\s*\n\s+-\s*release\/union-2/);
  assert.match(yml, /pull_request:\s*\n\s+branches:\s*\n\s+-\s*release\/union-2/);
  assert.doesNotMatch(yml, /branches:\s*\n\s+-\s*main\b/);

  // workflow_dispatch choices & schedule trigger
  assert.match(yml, /workflow_dispatch:/);
  for (const key of ['basic/core', 'basic/plugins', 'basic', 'performance', 'security', 'all']) {
    assert.ok(yml.includes(key), `workflow missing group choice ${key}`);
  }
  for (const plat of ['linux-x64', 'macos-arm64', 'windows-x64']) {
    assert.ok(yml.includes(plat), `workflow missing platform ${plat}`);
  }
  assert.match(yml, /schedule:\s*\n\s+-\s*cron:/);

  // Concurrency, fail-fast: false, max-parallel, timeout-minutes, frozen lockfile
  assert.match(yml, /concurrency:/);
  assert.match(yml, /group: >-\s*ci-groups-[^\n]*github\.run_id/);
  assert.ok(yml.includes('node --test packages/gateway-packages/test/update.test.mjs'));
  assert.match(yml, /cancel-in-progress:\s*>-\s*\$\{\{\s*github\.event_name\s*!=\s*'schedule'\s*&&\s*inputs\.mode\s*!=\s*'candidate'\s*&&\s*!contains\(github\.event\.head_commit\.message, 'Union-Candidate: 2\.1'\)\s*\}\}/);
  assert.ok(yml.includes("git log -1 --format=%B | grep -Fxq 'Union-Candidate: 2.1'"));
  assert.match(yml, /ARGS\+=\(--mode candidate --group all --platform all\)/);
  assert.ok(yml.includes('scripts/platform/targets/windows/windows.test.mjs'));
  assert.ok(yml.includes('scripts/platform/targets/linux/linux.test.mjs'));
  assert.ok(yml.includes('apps/unimap-desktop/test/workspaceBrowser.py'));
  assert.match(yml, /fail-fast:\s*false/);
  assert.match(yml, /max-parallel:\s*3/);
  assert.match(yml, /pnpm install --frozen-lockfile --ignore-scripts/);
  assert.match(yml, /actions\/checkout@v4/);
  assert.match(yml, /actions\/setup-node@v4/);
  assert.match(yml, /pnpm\/action-setup@v4/);
  assert.match(yml, /actions\/cache@v4/);
  assert.match(yml, /shell:\s*bash/);

  // Every job under jobs: must declare explicit timeout-minutes
  assert.match(yml, /node --check scripts\/ci\/candidate-gate\.mjs/);
  const jobsSection = yml.split(/\njobs:\s*\n/)[1];
  assert.ok(jobsSection, 'workflow missing jobs: section');
  const jobBlocks = jobsSection.split(/\n(?=  [a-z0-9-]+:\s*\n)/).filter(Boolean);
  assert.equal(jobBlocks.length, 7, `expected 7 jobs (plan, basic-core, basic-plugins, performance, security, pending-groups, summary), got ${jobBlocks.length}`);
  for (const block of jobBlocks) {
    const jobName = block.trim().split(':')[0].trim();
    assert.match(block, /timeout-minutes:\s*\d+/, `job ${jobName} missing timeout-minutes`);
  }
});

test('live local execution: synthetic self-check + actual all 4 CI groups pass and verify via summarize.mjs', { timeout: 600000 }, (t) => {
  const outDir = makeTempDir(t, 'union-live-ci-');
  const currentPlatform = detectCurrentPlatform();

  // 1. Synthetic scripts/ci self-check via custom manifest
  const syntheticDir = makeTempDir(t, 'union-synth-');
  const synthTest = join(syntheticDir, 'ok.test.mjs');
  writeFileSync(synthTest, "import test from 'node:test'; import assert from 'node:assert/strict'; test('synth ok', () => assert.equal(1 + 1, 2));\n");
  const synthManifest = loadManifest();
  synthManifest.groups['basic/core'] = {
    ...synthManifest.groups['basic/core'],
    checks: [{ id: 'synth-self-check', kind: 'node-test', platforms: [currentPlatform], files: [synthTest] }],
  };
  const synthManifestPath = join(syntheticDir, 'groups.json');
  writeFileSync(synthManifestPath, JSON.stringify(synthManifest, null, 2));
  const synthOut = join(syntheticDir, 'out');
  const synthRun = spawnSync(
    process.execPath,
    [runCli, '--group', 'basic/core', '--platform', currentPlatform, '--sha', TEST_SHA, '--manifest', synthManifestPath, '--out', synthOut],
    { encoding: 'utf8', cwd: repoRoot },
  );
  assert.equal(synthRun.status, 0, synthRun.stdout + synthRun.stderr);
  const synthRep = JSON.parse(readFileSync(join(synthOut, `report-basic-core-${currentPlatform}.json`), 'utf8'));
  assert.equal(synthRep.commitSha, TEST_SHA);
  assert.ok(synthRep.arch);
  assert.ok(synthRep.runner);
  assert.equal(synthRep.runCount, 1);
  assert.ok(synthRep.logUrl);
  assert.ok(synthRep.artifactDigests && typeof synthRep.artifactDigests === 'object');
  assert.equal(synthRep.releasePolicy.canPublishRelease, false);
  assert.equal(synthRep.releasePolicy.autoPublishBlocked, true);

  // 2. Live actual basic/core, basic/plugins, performance, and security verified end-to-end
  const plan = selectGroups({
    event: 'workflow_dispatch',
    mode: 'manual',
    group: 'all',
    platform: currentPlatform,
    sha: TEST_SHA,
  });
  const planPath = join(outDir, 'plan.json');
  writeFileSync(planPath, JSON.stringify(plan, null, 2));

  for (const group of ['basic/core', 'basic/plugins', 'performance', 'security']) {
    const run = spawnSync(
      process.execPath,
      [runCli, '--group', group, '--platform', currentPlatform, '--sha', TEST_SHA, '--out', outDir],
      { encoding: 'utf8', cwd: repoRoot, timeout: 300000 },
    );
    assert.equal(run.status, 0, `group ${group} failed:\n${run.stdout}\n${run.stderr}`);
  }

  const mdOut = join(outDir, 'summary.md');
  const sumOut = join(outDir, 'summary.json');
  const sumCli = spawnSync(
    process.execPath,
    [summarizeCli, '--plan', planPath, '--reports-dir', outDir, '--sha', TEST_SHA, '--out', sumOut, '--markdown-out', mdOut],
    { encoding: 'utf8', cwd: repoRoot },
  );
  assert.equal(sumCli.status, 0, sumCli.stdout + sumCli.stderr);

  const summary = JSON.parse(readFileSync(sumOut, 'utf8'));
  assert.equal(summary.ok, true);
  assert.equal(summary.verdict, 'passed');
  assert.equal(summary.canPublishRelease, false);
  assert.equal(summary.autoPublishBlocked, true);
  assert.equal(summary.implementedPassed.length, 4);
  assert.equal(summary.pending.length, 0);
  assert.equal(summary.violations.length, 0);
  assert.equal(summary.statusCounts.passed, 4);
  assert.equal(summary.matrixCells.length, 4);
  assert.match(summary.summarySha256, /^[0-9a-f]{64}$/);

  const md = renderSummaryMarkdown(summary);
  assert.match(md, /basic\/core/);
  assert.match(md, /basic\/plugins/);
  assert.match(md, /performance/);
  assert.match(md, /security/);
});

test('git zero-base fallback and writeGitHubOutputs produce valid workflow matrix outputs', (t) => {
  const diffRes = getChangedFilesFromGit({ base: '0000000000000000000000000000000000000000', head: 'HEAD', cwd: repoRoot });
  assert.equal(diffRes.diffUnavailable, true);
  assert.deepEqual(diffRes.files, []);

  const dir = makeTempDir(t, 'union-gh-out-');
  const outPath = join(dir, 'github-output.txt');
  const plan = selectGroups({
    event: 'workflow_dispatch',
    mode: 'candidate',
    group: 'all',
    platform: 'all',
    sha: TEST_SHA,
  });
  writeGitHubOutputs(plan, outPath);
  const content = readFileSync(outPath, 'utf8');
  assert.match(content, /^run_basic_core=true$/m);
  assert.match(content, /^run_basic_plugins=true$/m);
  assert.match(content, /^run_performance=true$/m);
  assert.match(content, /^run_security=true$/m);
  assert.match(content, /^run_pending_groups=false$/m);
  assert.match(content, /^basic_core_matrix=\[.*"ubuntu-latest".*"macos-latest".*"windows-latest".*\]$/m);
  assert.match(content, /^performance_matrix=\[.*"ubuntu-latest".*"macos-latest".*"windows-latest".*\]$/m);
  assert.match(content, /^security_matrix=\[.*"ubuntu-latest".*"macos-latest".*"windows-latest".*\]$/m);
  assert.match(content, /^plan_json<<EOF_/m);
});

test('multi-platform matrix preserves passing sibling evidence when one platform fails', (t) => {
  const dir = makeTempDir(t, 'union-matrix-partial-');
  const plan = selectGroups({
    event: 'workflow_dispatch',
    mode: 'manual',
    group: 'basic/core',
    platform: 'all',
    sha: TEST_SHA,
  });
  const makeRep = (platform, ok) => {
    const base = {
      schemaVersion: 1,
      group: 'basic/core',
      groupSlug: 'basic-core',
      platform,
      hostPlatform: platform,
      commitSha: TEST_SHA,
      status: ok ? 'passed' : 'failed',
      passed: ok,
      trackingIssue: 123,
      startedAt: '2026-12-22T00:00:00.000Z',
      finishedAt: '2026-12-22T00:00:01.000Z',
      durationMs: 500,
      summary: {
        checksTotal: 1,
        checksPassed: ok ? 1 : 0,
        checksFailed: ok ? 0 : 1,
        checksNotApplicable: platform === 'windows-x64' ? 1 : 0,
        testsTotal: 1,
        testsPassed: ok ? 1 : 0,
        testsFailed: ok ? 0 : 1,
        testsSkipped: 0,
      },
      checks: [
        {
          id: 'platform-contracts',
          status: ok ? 'passed' : 'failed',
          testsTotal: 1,
          testsPassed: ok ? 1 : 0,
          testsFailed: ok ? 0 : 1,
          testsSkipped: 0,
        },
      ],
      notApplicable: platform === 'windows-x64' ? [{ id: 'gateway-console-posix', reason: 'POSIX only' }] : [],
    };
    return { ...base, reportSha256: computeReportDigest(base) };
  };
  writeFileSync(join(dir, 'report-basic-core-linux-x64.json'), JSON.stringify(makeRep('linux-x64', true)));
  writeFileSync(join(dir, 'report-basic-core-macos-arm64.json'), JSON.stringify(makeRep('macos-arm64', true)));
  writeFileSync(join(dir, 'report-basic-core-windows-x64.json'), JSON.stringify(makeRep('windows-x64', false)));

  const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA, jobStatuses: { 'basic/core': 'failure' } });
  assert.equal(res.ok, false);
  assert.equal(res.verdict, 'failed');
  assert.deepEqual(res.implementedPassed.map(j => j.platform), ['linux-x64', 'macos-arm64']);
  assert.deepEqual(res.implementedFailed.map(j => j.platform), ['windows-x64']);
  assert.equal(res.notApplicable.length, 1);
  assert.equal(res.notApplicable[0].checkId, 'gateway-console-posix');
});
