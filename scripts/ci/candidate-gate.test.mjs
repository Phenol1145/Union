import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { computeReportDigest } from './run-group.mjs';
import { baselinesFromMeasurement, compareWithBaseline, loadBaselines } from './perf/run-perf.mjs';
import { loadManifest, selectGroups } from './select-groups.mjs';
import { renderSummaryMarkdown, verifyReports } from './summarize.mjs';
import { renderCandidateSummaryMarkdown, verifyCandidateGate } from './candidate-gate.mjs';

const ciDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(ciDir, '..', '..');
const summarizeCli = join(ciDir, 'summarize.mjs');
const gateCli = join(ciDir, 'candidate-gate.mjs');
const TEST_SHA = '28839d7a74a4da046ee757a25571a0c2022f45a4';
const ALT_SHA = '000000000000000000000000000000000000dead';

function makeTempDir(t, prefix = 'union-gate-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const benchmarks = {};
const policy = loadBaselines();
for (const [platform, { os, arch }] of Object.entries(loadManifest().platforms)) {
  const scenarios = {};
  for (const [id, specs] of Object.entries(policy.platforms['macos-arm64'].metrics)) {
    scenarios[id] = { config: { samples: 10 }, metrics: Object.fromEntries(Object.keys(specs).map(key => [key, 1])) };
  }
  scenarios['workbench-startup'].browserRender = { status: 'passed' };
  const sample = { platform, os, arch, group: 'performance', scenarios, benchmarkSpecVersion: 1,
    hardwareProfile: { cpuCount: 3, totalMemMb: 7168, cpuModel: 'fixture' }, nodeVersion: 'v24.14.1', finishedAt: '2026-12-22T00:00:00Z' };
  const baselineReport = { ...sample, commitSha: loadManifest().groups.performance.baselineSha };
  baselineReport.reportSha256 = computeReportDigest(baselineReport);
  const comparison = await compareWithBaseline({ report: sample, baselines: baselinesFromMeasurement(baselineReport, policy) });
  const benchmark = { ...sample, commitSha: TEST_SHA, baselineSha: baselineReport.commitSha, baselineReport, comparison,
    baselineStatus: 'established', verdict: 'passed', passed: true };
  benchmarks[platform] = { ...benchmark, reportSha256: computeReportDigest(benchmark) };
}

function makeRichGroupReport(manifest, groupId, platform, overrides = {}) {
  const groupDef = manifest.groups[groupId];
  const platDef = manifest.platforms[platform] || { os: 'darwin', arch: 'arm64', runner: 'macos-latest' };
  const applicableChecks = (groupDef.checks || [])
    .filter(c => !c.platforms || c.platforms.includes(platform))
    .map(c => ({
      id: c.id,
      kind: c.kind,
      files: c.files,
      status: 'passed',
      exitCode: 0,
      durationMs: 250,
      testsTotal: 4,
      testsPassed: 4,
      testsFailed: 0,
      testsSkipped: 0,
      testsCancelled: 0,
      outputExcerpt: '',
      ...(c.kind === 'perf-runner' ? {
        verdict: 'passed', baselineStatus: 'established',
        baselineSha: '53c641341259bf9667e75bc7ac3297b9bbf53066',
        baselineReportSha256: benchmarks[platform].baselineReport.reportSha256, perfReportSha256: benchmarks[platform].reportSha256,
      } : {}),
    }));

  const checks = overrides.checks ?? applicableChecks;
  const notApplicable = overrides.notApplicable ?? (groupDef.checks || [])
    .filter(c => Array.isArray(c.platforms) && !c.platforms.includes(platform))
    .map(c => ({
      id: c.id,
      files: c.files,
      platform,
      status: 'not_applicable',
      reason: c.notApplicableReasons?.[platform] || 'Not applicable on platform',
    }));

  const checksPassed = checks.filter(c => c.status === 'passed').length;
  const checksFailed = checks.filter(c => c.status !== 'passed').length;
  const testsTotal = checks.reduce((s, c) => s + (c.testsTotal || 0), 0);
  const testsPassed = checks.reduce((s, c) => s + (c.testsPassed || 0), 0);
  const testsFailed = checks.reduce((s, c) => s + (c.testsFailed || 0), 0);
  const testsSkipped = checks.reduce((s, c) => s + (c.testsSkipped || 0), 0);

  const base = {
    schemaVersion: 1,
    group: groupId,
    groupSlug: groupDef.slug,
    platform,
    os: platDef.os,
    arch: platDef.arch,
    runner: `local:${platDef.runner}`,
    hostPlatform: platform,
    commitSha: TEST_SHA,
    status: 'passed',
    passed: true,
    runCount: 1,
    checksTotal: checks.length,
    testsTotal,
    failedTests: testsFailed,
    skippedTests: testsSkipped,
    logUrl: `local://ci-run/${groupDef.slug}/${platform}/${TEST_SHA.slice(0, 12)}`,
    artifactDigests: {
      ...(groupId === 'performance' && { perfBenchmark: benchmarks[platform].reportSha256 }),
      groupsManifest: 'a'.repeat(64),
      pnpmLock: 'b'.repeat(64),
    },
    failingChecks: [],
    releasePolicy: { canPublishRelease: false, autoPublishBlocked: true },
    trackingIssue: groupDef.trackingIssue,
    startedAt: '2026-12-22T00:00:00.000Z',
    finishedAt: '2026-12-22T00:00:01.000Z',
    durationMs: 1000,
    summary: {
      checksTotal: checks.length,
      checksPassed,
      checksFailed,
      checksNotApplicable: notApplicable.length,
      testsTotal,
      testsPassed,
      testsFailed,
      testsSkipped,
    },
    checks,
    notApplicable,
    ...overrides,
  };
  const digest = overrides.reportSha256 ?? computeReportDigest(base);
  return { ...base, reportSha256: digest };
}

function writeFullReportsForPlatform(dir, manifest, platform, overridesByGroup = {}) {
  writeFileSync(join(dir, `perf-benchmark-${platform}.json`), JSON.stringify(benchmarks[platform]));
  for (const groupId of ['basic/core', 'basic/plugins', 'performance', 'security']) {
    const slug = manifest.groups[groupId].slug;
    const rep = makeRichGroupReport(manifest, groupId, platform, overridesByGroup[groupId] || {});
    writeFileSync(join(dir, `report-${slug}-${platform}.json`), JSON.stringify(rep, null, 2));
  }
}

function makeValidEvidence() {
  return {
    schemaVersion: 1,
    collectedAt: '2026-12-22T00:00:00.000Z',
    platform: 'macos-arm64',
    realViews: {
      headlessBrowser: {
        status: 'passed',
        passed: true,
        viewsVerified: 12,
        evidenceSha256: 'c'.repeat(64),
        evidenceIntegrityValid: true,
      },
      workbenchBuildAndSmoke: {
        status: 'passed',
        passed: true,
        distIndexSha256: 'd'.repeat(64),
        assetsCount: 5,
      },
    },
    legacyV2Fixtures: {
      v2Inventory: {
        status: 'passed',
        passed: true,
        deltas: 0,
        baselineTag: 'v2.0.0',
        baselineCommit: 'eb591d9d827809bdcde2fe52616fee65a1194c87',
        payloadSha256: 'e'.repeat(64),
        computedPayloadSha256: 'e'.repeat(64),
      },
      upgradeRehearsal: {
        status: 'passed',
        passed: true,
      },
    },
    runtimeAndLicenseNotices: {
      thirdPartyNotices: {
        status: 'passed',
        passed: true,
        thirdPartyNoticesSha256: 'f'.repeat(64),
      },
      noticesTxt: {
        status: 'passed',
        passed: true,
      },
      sha256Sums: {
        status: 'passed',
        passed: true,
        verifiedFiles: 2,
      },
      packageReleaseTest: {
        status: 'passed',
        passed: true,
        testsPassed: 2,
        testsFailed: 0,
        testsSkipped: 0,
      },
      splitDownload: {
        status: 'passed', passed: true, candidateSha: TEST_SHA,
        digests: { 'unigateway-cli': '1'.repeat(64), 'unigateway-ui': '2'.repeat(64), 'union-workbench': '3'.repeat(64) },
        bundledRuntime: true, enginesReady: true, uiAttached: true, workbenchInstalled: true, sampleCleanedUp: true,
      },
      checkDownloadPy: {
        status: 'passed',
        passed: true,
      },
    },
  };
}

test('positive control: full 3-platform candidate reports + reruns + all 3 evidence domains pass with release decoupled', (t) => {
  const manifest = loadManifest();
  const dir = makeTempDir(t, 'gate-ok-');
  const rerunDir = makeTempDir(t, 'gate-rerun-');
  const plan = selectGroups({
    event: 'workflow_dispatch',
    mode: 'candidate',
    group: 'all',
    platform: 'all',
    sha: TEST_SHA,
    manifest,
  });

  for (const plat of ['linux-x64', 'macos-arm64', 'windows-x64']) {
    writeFullReportsForPlatform(dir, manifest, plat);
  }
  writeFileSync(join(rerunDir, 'perf-benchmark-macos-arm64.json'), JSON.stringify(benchmarks['macos-arm64']));
  writeFileSync(
    join(rerunDir, 'report-performance-macos-arm64.json'),
    JSON.stringify(makeRichGroupReport(manifest, 'performance', 'macos-arm64'), null, 2),
  );
  writeFileSync(
    join(rerunDir, 'report-security-macos-arm64.json'),
    JSON.stringify(makeRichGroupReport(manifest, 'security', 'macos-arm64'), null, 2),
  );

  const res = verifyCandidateGate({
    plan,
    reportsDir: dir,
    rerunDirs: [rerunDir],
    expectedSha: TEST_SHA,
    manifest,
    evidence: makeValidEvidence(),
    requireEvidence: true,
    strictCandidate: true,
  });

  assert.equal(res.ok, true);
  assert.equal(res.verdict, 'passed');
  assert.equal(res.canPublishRelease, false);
  assert.equal(res.autoPublishBlocked, true);
  assert.equal(res.releasePolicy.canPublishRelease, false);
  assert.equal(res.releasePolicy.autoPublishBlocked, true);
  assert.equal(res.statusCounts.passed, 12);
  assert.equal(res.statusCounts.failed, 0);
  assert.equal(res.statusCounts.not_run, 0);
  assert.equal(res.statusCounts.cancelled, 0);
  assert.equal(res.statusCounts.missing_env, 0);
  assert.equal(res.statusCounts.not_applicable, 6);
  const perfMac = res.matrixCells.find(c => c.group === 'performance' && c.platform === 'macos-arm64');
  assert.equal(perfMac.runCount, 2);
  assert.equal(perfMac.runDigests.length, 2);
  assert.match(renderCandidateSummaryMarkdown(res), /canPublishRelease=false/);
});

test('strict verification rejects unjudged, stale or missing paired performance evidence even if rehashed as passed', (t) => {
  const manifest = loadManifest();
  const dir = makeTempDir(t);
  const plan = selectGroups({ mode: 'manual', group: 'performance', platform: 'macos-arm64', sha: TEST_SHA });
  for (const mutation of [
    { verdict: 'unjudged' }, { baselineStatus: 'unjudged' }, { verdict: 'failed' },
    { baselineSha: ALT_SHA }, { baselineReportSha256: null }, { perfReportSha256: 'short' },
  ]) {
    const report = makeRichGroupReport(manifest, 'performance', 'macos-arm64');
    Object.assign(report.checks.find(c => c.id === 'performance-runner'), mutation);
    report.reportSha256 = computeReportDigest(report);
    writeFileSync(join(dir, 'report-performance-macos-arm64.json'), JSON.stringify(report));
    const result = verifyReports({ plan, reportsDir: dir, manifest, strictCandidate: true });
    assert.equal(result.ok, false, JSON.stringify(mutation));
    assert.ok(result.violations.some(v => v.code === 'PERFORMANCE_BASELINE_INVALID'));
  }
});

test('downloaded benchmark must match the report, baseline profile and independently replayed comparison', (t) => {
  const manifest = loadManifest();
  const dir = makeTempDir(t);
  const platform = 'macos-arm64';
  const plan = selectGroups({ mode: 'manual', group: 'performance', platform, sha: TEST_SHA });
  const verify = () => verifyReports({ plan, reportsDir: dir, manifest });
  const reportPath = join(dir, 'report-performance-macos-arm64.json');
  const evidence = join(dir, 'ci-perf-evidence-macos-arm64');
  mkdirSync(evidence);
  const path = join(evidence, 'perf-benchmark-macos-arm64.json');
  const report = makeRichGroupReport(manifest, 'performance', platform);
  writeFileSync(reportPath, JSON.stringify(report));
  assert.equal(verify().ok, false);
  writeFileSync(path, JSON.stringify(benchmarks[platform]));
  assert.equal(verify().ok, true);
  const rerunDir = makeTempDir(t);
  writeFileSync(join(rerunDir, 'report-performance-macos-arm64.json'), JSON.stringify(report));
  const gate = verifyCandidateGate({ plan, reportsDir: dir, manifest, rerunDirs: [rerunDir], requireEvidence: false });
  assert.ok(gate.violations.some(v => v.code === 'PERFORMANCE_EVIDENCE_INVALID'));
  writeFileSync(path, '{malformed');
  assert.ok(verify().violations.some(v => v.code === 'PERFORMANCE_EVIDENCE_INVALID'));
  for (const mutate of [
    b => { b.commitSha = ALT_SHA; }, b => { b.baselineReport.commitSha = ALT_SHA; },
    b => { b.hardwareProfile.cpuCount = 8; }, b => { b.comparison.comparisons[0].candidateValue = 999; },
    b => { b.scenarios['workbench-startup'].browserRender.status = 'skipped'; },
    b => { b.baselineReport.reportSha256 = 'd'.repeat(64); }, b => { b.passed = false; },
  ]) {
    const b = JSON.parse(JSON.stringify(benchmarks[platform]));
    mutate(b);
    b.reportSha256 = computeReportDigest(b);
    report.checks[1].perfReportSha256 = report.artifactDigests.perfBenchmark = b.reportSha256;
    report.reportSha256 = computeReportDigest(report);
    writeFileSync(path, JSON.stringify(b));
    writeFileSync(reportPath, JSON.stringify(report));
    assert.ok(verify().violations.some(v => v.code === 'PERFORMANCE_EVIDENCE_INVALID'));
  }
});

test('wrong plan SHA and truncated candidate matrix fail even when every remaining report passes', (t) => {
  const manifest = loadManifest();
  const dir = makeTempDir(t);
  const plan = selectGroups({ mode: 'candidate', group: 'all', platform: 'all', sha: TEST_SHA });
  for (const platform of plan.platforms) writeFullReportsForPlatform(dir, manifest, platform);
  for (const [change, code] of [
    [{ sha: ALT_SHA }, 'PLAN_SHA_MISMATCH'],
    [{ expectedJobs: plan.expectedJobs.slice(0, -1) }, 'INCOMPLETE_CANDIDATE_PLAN'],
  ]) {
    const result = verifyReports({ plan: { ...plan, ...change }, reportsDir: dir, expectedSha: TEST_SHA, manifest });
    assert.equal(result.ok, false, code);
    assert.ok(result.violations.some(v => v.code === code));
  }
});

test('a one-platform plan cannot replace the full matrix in the candidate gate', (t) => {
  const manifest = loadManifest();
  const dir = makeTempDir(t);
  writeFullReportsForPlatform(dir, manifest, 'macos-arm64');
  const plan = selectGroups({ mode: 'manual', group: 'all', platform: 'macos-arm64', sha: TEST_SHA });
  for (const fullMatrixPlan of [undefined, plan]) {
    const result = verifyCandidateGate({ plan, fullMatrixPlan, reportsDir: dir, manifest, evidence: makeValidEvidence() });
    assert.equal(result.ok, false);
    assert.equal(result.executedPlanPassed, true);
    assert.equal(result.fullMatrixReady, false);
    assert.equal(result.statusCounts.not_run, 8);
    if (fullMatrixPlan) assert.ok(result.violations.some(v => v.code === 'INCOMPLETE_CANDIDATE_PLAN'));
  }
});

test('fault injection 1: empty report ({} and zero checks/tests) must fail with EMPTY_REPORT', (t) => {
  const manifest = loadManifest();
  const plan = selectGroups({ event: 'workflow_dispatch', mode: 'manual', group: 'all', platform: 'macos-arm64', sha: TEST_SHA, manifest });

  // 1a. Literal {}
  {
    const dir = makeTempDir(t, 'gate-empty-obj-');
    writeFullReportsForPlatform(dir, manifest, 'macos-arm64');
    writeFileSync(join(dir, 'report-basic-core-macos-arm64.json'), '{}');
    const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA, manifest, strictCandidate: true });
    assert.equal(res.ok, false);
    assert.equal(res.verdict, 'failed');
    assert.ok(res.violations.some(v => v.code === 'EMPTY_REPORT'));
  }

  // 1b. Zero checks / zero tests executed even with status='passed' and valid digest
  {
    const dir = makeTempDir(t, 'gate-empty-zero-');
    writeFullReportsForPlatform(dir, manifest, 'macos-arm64', {
      'basic/core': {
        checks: [],
        checksTotal: 0,
        testsTotal: 0,
        summary: { checksTotal: 0, checksPassed: 0, checksFailed: 0, checksNotApplicable: 0, testsTotal: 0, testsPassed: 0, testsFailed: 0, testsSkipped: 0 },
      },
    });
    const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA, manifest, strictCandidate: true });
    assert.equal(res.ok, false);
    assert.equal(res.verdict, 'failed');
    assert.ok(res.violations.some(v => v.code === 'EMPTY_REPORT'));
  }
});

test('fault injection 2: wrong commit SHA in primary report and rerun report must fail with SHA_MISMATCH', (t) => {
  const manifest = loadManifest();
  const plan = selectGroups({ event: 'workflow_dispatch', mode: 'manual', group: 'all', platform: 'macos-arm64', sha: TEST_SHA, manifest });

  const dir = makeTempDir(t, 'gate-sha-');
  writeFullReportsForPlatform(dir, manifest, 'macos-arm64', {
    security: { commitSha: ALT_SHA },
  });
  const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA, manifest });
  assert.equal(res.ok, false);
  assert.equal(res.verdict, 'failed');
  assert.ok(res.violations.some(v => v.code === 'SHA_MISMATCH' && v.group === 'security'));

  // Rerun SHA mismatch
  const okDir = makeTempDir(t, 'gate-sha-rerun-ok-');
  const badRerun = makeTempDir(t, 'gate-sha-rerun-bad-');
  writeFullReportsForPlatform(okDir, manifest, 'macos-arm64');
  writeFileSync(
    join(badRerun, 'report-performance-macos-arm64.json'),
    JSON.stringify(makeRichGroupReport(manifest, 'performance', 'macos-arm64', { commitSha: ALT_SHA })),
  );
  const gateRes = verifyCandidateGate({
    plan,
    reportsDir: okDir,
    rerunDirs: [badRerun],
    expectedSha: TEST_SHA,
    manifest,
    evidence: makeValidEvidence(),
  });
  assert.equal(gateRes.ok, false);
  assert.ok(gateRes.violations.some(v => v.code === 'SHA_MISMATCH'));
});

test('fault injection 3: platform/arch mix-up, filename mismatch, and macos-arm64 spoofing macos-x64 must fail', (t) => {
  const manifest = loadManifest();
  const plan = selectGroups({ event: 'workflow_dispatch', mode: 'manual', group: 'all', platform: 'macos-arm64', sha: TEST_SHA, manifest });

  // 3a. Filename declares linux-x64 while payload declares macos-arm64
  {
    const dir = makeTempDir(t, 'gate-plat-fname-');
    writeFullReportsForPlatform(dir, manifest, 'macos-arm64');
    writeFileSync(
      join(dir, 'report-basic-core-linux-x64.json'),
      JSON.stringify(makeRichGroupReport(manifest, 'basic/core', 'macos-arm64')),
    );
    const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA, manifest });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some(v => v.code === 'PLATFORM_FILENAME_MISMATCH'));
  }

  // 3b. Payload arch mismatch (macos-arm64 claiming arch='x64')
  {
    const dir = makeTempDir(t, 'gate-arch-mismatch-');
    writeFullReportsForPlatform(dir, manifest, 'macos-arm64', {
      performance: { arch: 'x64' },
    });
    const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA, manifest });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some(v => v.code === 'ARCH_MISMATCH' && v.group === 'performance'));
  }

  // 3c. macos-arm64 spoofing macos-x64 or linux-x64
  {
    const linuxPlan = selectGroups({ event: 'workflow_dispatch', mode: 'manual', group: 'basic/core', platform: 'linux-x64', sha: TEST_SHA, manifest });
    const dir = makeTempDir(t, 'gate-spoof-');
    writeFileSync(
      join(dir, 'report-basic-core-linux-x64.json'),
      JSON.stringify(makeRichGroupReport(manifest, 'basic/core', 'linux-x64', { hostPlatform: 'macos-arm64' })),
    );
    writeFileSync(
      join(dir, 'report-basic-core-macos-x64.json'),
      JSON.stringify(makeRichGroupReport(manifest, 'basic/core', 'macos-x64', { hostPlatform: 'macos-arm64' })),
    );
    const res = verifyReports({ plan: linuxPlan, reportsDir: dir, expectedSha: TEST_SHA, manifest });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some(v => v.code === 'PLATFORM_SPOOFING'));
    assert.ok(res.violations.some(v => v.code === 'UNSUPPORTED_PLATFORM_SPOOFING'));
  }
});

test('fault injection 4: duplicate job reports and duplicate check IDs must fail', (t) => {
  const manifest = loadManifest();
  const plan = selectGroups({ event: 'workflow_dispatch', mode: 'manual', group: 'all', platform: 'macos-arm64', sha: TEST_SHA, manifest });

  // 4a. Duplicate report files for same (group, platform)
  {
    const dir = makeTempDir(t, 'gate-dup-job-');
    writeFullReportsForPlatform(dir, manifest, 'macos-arm64');
    mkdirSync(join(dir, 'dup-sub'), { recursive: true });
    writeFileSync(
      join(dir, 'dup-sub', 'report-basic-core-macos-arm64.json'),
      JSON.stringify(makeRichGroupReport(manifest, 'basic/core', 'macos-arm64')),
    );
    const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA, manifest });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some(v => v.code === 'DUPLICATE_REPORT' && v.group === 'basic/core'));
  }

  // 4b. Duplicate check IDs inside checks[]
  {
    const dir = makeTempDir(t, 'gate-dup-chk-');
    const basePerf = makeRichGroupReport(manifest, 'performance', 'macos-arm64');
    const dupChecks = [basePerf.checks[0], { ...basePerf.checks[0] }, basePerf.checks[1]];
    writeFullReportsForPlatform(dir, manifest, 'macos-arm64', {
      performance: {
        checks: dupChecks,
        checksTotal: dupChecks.length,
        testsTotal: 12,
        summary: { checksTotal: dupChecks.length, checksPassed: dupChecks.length, checksFailed: 0, checksNotApplicable: 0, testsTotal: 12, testsPassed: 12, testsFailed: 0, testsSkipped: 0 },
      },
    });
    const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA, manifest });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some(v => v.code === 'DUPLICATE_CHECK_ID' && v.checkId === 'performance-tests'));
  }
});

test('fault injection 5: partial subcheck failure (even with top-level passed=true / exitCode=0) fails and pinpoints checkId', (t) => {
  const manifest = loadManifest();
  const plan = selectGroups({ event: 'workflow_dispatch', mode: 'manual', group: 'all', platform: 'macos-arm64', sha: TEST_SHA, manifest });
  const dir = makeTempDir(t, 'gate-partial-fail-');

  const coreBase = makeRichGroupReport(manifest, 'basic/core', 'macos-arm64');
  const poisonedChecks = coreBase.checks.map(c =>
    c.id === 'core-integration'
      ? { ...c, status: 'failed', exitCode: 1, testsFailed: 1, testsPassed: 3, outputExcerpt: 'Tier 1 failed assertion' }
      : c,
  );

  // Poisoned top-level report claiming status='passed', passed=true, exitCode=0, summary.checksFailed=0
  writeFullReportsForPlatform(dir, manifest, 'macos-arm64', {
    'basic/core': {
      exitCode: 0,
      status: 'passed',
      passed: true,
      checks: poisonedChecks,
    },
  });

  const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA, manifest });
  assert.equal(res.ok, false);
  assert.equal(res.verdict, 'failed');
  assert.ok(res.violations.some(v => v.code === 'SUBCHECK_FAILED' && v.checkId === 'core-integration'));
  const failedCell = res.matrixCells.find(c => c.group === 'basic/core');
  assert.equal(failedCell.status, 'failed');
  assert.ok(failedCell.failingChecks.some(f => f.checkId === 'core-integration'));
});

test('fault injection 6: skipped checks, missing_env, and mandatory check marked not_applicable must fail', (t) => {
  const manifest = loadManifest();
  const plan = selectGroups({ event: 'workflow_dispatch', mode: 'manual', group: 'all', platform: 'macos-arm64', sha: TEST_SHA, manifest });

  // 6a. Skipped test count > 0
  {
    const dir = makeTempDir(t, 'gate-skip-');
    writeFullReportsForPlatform(dir, manifest, 'macos-arm64', {
      'basic/plugins': {
        skippedTests: 1,
        summary: { checksTotal: 11, checksPassed: 11, checksFailed: 0, checksNotApplicable: 0, testsTotal: 44, testsPassed: 43, testsFailed: 0, testsSkipped: 1 },
      },
    });
    const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA, manifest });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some(v => v.code === 'CHECK_SKIPPED'));
  }

  // 6b. Subcheck missing_env
  {
    const dir = makeTempDir(t, 'gate-missing-env-');
    const pluginsBase = makeRichGroupReport(manifest, 'basic/plugins', 'macos-arm64');
    const envChecks = pluginsBase.checks.map(c =>
      c.id === 'plugin-integration' ? { ...c, status: 'missing_env', reason: 'Chromium missing' } : c,
    );
    writeFullReportsForPlatform(dir, manifest, 'macos-arm64', {
      'basic/plugins': { checks: envChecks },
    });
    const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA, manifest });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some(v => v.code === 'MISSING_ENV' && v.checkId === 'plugin-integration'));
    assert.equal(res.statusCounts.missing_env >= 1, true);
    assert.equal(res.matrixCells.find(c => c.group === 'basic/plugins').passed, false);
  }

  // 6c. Mandatory check moved to notApplicable on macos-arm64
  {
    const dir = makeTempDir(t, 'gate-na-required-');
    const coreBase = makeRichGroupReport(manifest, 'basic/core', 'macos-arm64');
    const reducedChecks = coreBase.checks.filter(c => c.id !== 'core-integration');
    writeFullReportsForPlatform(dir, manifest, 'macos-arm64', {
      'basic/core': {
        checks: reducedChecks,
        checksTotal: reducedChecks.length,
        notApplicable: [{ id: 'core-integration', platform: 'macos-arm64', status: 'not_applicable', reason: 'falsely excluded' }],
        summary: { checksTotal: reducedChecks.length, checksPassed: reducedChecks.length, checksFailed: 0, checksNotApplicable: 1, testsTotal: reducedChecks.length * 4, testsPassed: reducedChecks.length * 4, testsFailed: 0, testsSkipped: 0 },
      },
    });
    const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA, manifest });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some(v => v.code === 'REQUIRED_CHECK_NOT_APPLICABLE' && v.checkId === 'core-integration'));
  }
});

test('fault injection 7: cancelled job via jobStatuses, report.status, and subcheck testsCancelled must fail', (t) => {
  const manifest = loadManifest();
  const plan = selectGroups({ event: 'workflow_dispatch', mode: 'manual', group: 'all', platform: 'macos-arm64', sha: TEST_SHA, manifest });

  const dir = makeTempDir(t, 'gate-cancelled-');
  writeFullReportsForPlatform(dir, manifest, 'macos-arm64', {
    security: {
      jobStatus: 'cancelled',
      status: 'cancelled',
      passed: false,
    },
  });
  const res = verifyReports({
    plan,
    reportsDir: dir,
    expectedSha: TEST_SHA,
    jobStatuses: { 'basic/core': 'success', 'basic/plugins': 'success', performance: 'success', security: 'cancelled' },
    manifest,
  });
  assert.equal(res.ok, false);
  assert.equal(res.verdict, 'failed');
  assert.ok(res.violations.some(v => v.code === 'JOB_CANCELLED' && v.group === 'security'));
  assert.equal(res.statusCounts.cancelled >= 1, true);
  assert.equal(res.matrixCells.find(c => c.group === 'security').passed, false);
});

test('mandatory real-evidence gate: missing, skipped, or tampered Real Views / Legacy v2.0.0 / Runtime & Notices fail the candidate gate', (t) => {
  const manifest = loadManifest();
  const plan = selectGroups({ event: 'workflow_dispatch', mode: 'manual', group: 'all', platform: 'macos-arm64', sha: TEST_SHA, manifest });
  const dir = makeTempDir(t, 'gate-ev-');
  writeFullReportsForPlatform(dir, manifest, 'macos-arm64');

  const cases = [
    [
      'missing realViews.headlessBrowser',
      ev => { delete ev.realViews.headlessBrowser; },
      'EVIDENCE_MISSING_REAL_VIEWS',
    ],
    [
      'skipped realViews.headlessBrowser',
      ev => { ev.realViews.headlessBrowser = { status: 'skipped', passed: false, viewsVerified: 0, reason: 'Playwright missing' }; },
      'EVIDENCE_SKIPPED_REAL_VIEWS',
    ],
    [
      'tampered realViews.headlessBrowser integrity hash',
      ev => { ev.realViews.headlessBrowser.evidenceIntegrityValid = false; },
      'EVIDENCE_TAMPERED_REAL_VIEWS',
    ],
    [
      'missing legacyV2Fixtures.v2Inventory',
      ev => { delete ev.legacyV2Fixtures.v2Inventory; },
      'EVIDENCE_MISSING_LEGACY_V2',
    ],
    [
      'non-zero legacy v2 inventory deltas',
      ev => { ev.legacyV2Fixtures.v2Inventory.deltas = 2; },
      'EVIDENCE_TAMPERED_LEGACY_V2',
    ],
    [
      'skipped legacy upgradeRehearsal',
      ev => { ev.legacyV2Fixtures.upgradeRehearsal = { status: 'skipped', passed: false }; },
      'EVIDENCE_SKIPPED_LEGACY_V2',
    ],
    [
      'missing THIRD_PARTY_NOTICES.md',
      ev => { delete ev.runtimeAndLicenseNotices.thirdPartyNotices; },
      'EVIDENCE_MISSING_NOTICES',
    ],
    [
      'tampered SHA256SUMS',
      ev => { ev.runtimeAndLicenseNotices.sha256Sums = { status: 'failed', passed: false, reason: 'SHA256SUMS mismatch' }; },
      'EVIDENCE_TAMPERED_SHA256SUMS',
    ],
    [
      'skipped package-release.test.mjs',
      ev => { ev.runtimeAndLicenseNotices.packageReleaseTest = { status: 'missing_env', passed: false, testsSkipped: 1 }; },
      'EVIDENCE_SKIPPED_RUNTIME_PACKAGE',
    ],
    [
      'legacy download alone cannot attest 2.1',
      ev => { delete ev.runtimeAndLicenseNotices.splitDownload; },
      'EVIDENCE_MISSING_SPLIT_DOWNLOAD',
    ],
    [
      'different candidate split download',
      ev => { ev.runtimeAndLicenseNotices.splitDownload.candidateSha = 'b'.repeat(40); },
      'EVIDENCE_FAILED_SPLIT_DOWNLOAD',
    ],
    [
      'missing workbench digest',
      ev => { delete ev.runtimeAndLicenseNotices.splitDownload.digests['union-workbench']; },
      'EVIDENCE_FAILED_SPLIT_DOWNLOAD',
    ],
    [
      'engines started without cleaned-up sample',
      ev => { ev.runtimeAndLicenseNotices.splitDownload.sampleCleanedUp = false; },
      'EVIDENCE_FAILED_SPLIT_DOWNLOAD',
    ],
    [
      'missing/unrun check-download.py',
      ev => { ev.runtimeAndLicenseNotices.checkDownloadPy = { status: 'not_run', passed: false }; },
      'EVIDENCE_SKIPPED_CHECK_DOWNLOAD',
    ],
  ];

  for (const [label, mutate, expectedCode] of cases) {
    const ev = makeValidEvidence();
    mutate(ev);
    const res = verifyCandidateGate({
      plan,
      reportsDir: dir,
      expectedSha: TEST_SHA,
      manifest,
      evidence: ev,
      requireEvidence: true,
    });
    assert.equal(res.ok, false, `${label} must fail`);
    assert.equal(res.verdict, 'failed', `${label} verdict must be failed`);
    assert.ok(
      res.violations.some(v => v.code === expectedCode),
      `${label}: expected violation ${expectedCode}, got ${JSON.stringify(res.violations.map(v => v.code))}`,
    );
  }
});

test('CLI verification: summarize.mjs & candidate-gate.mjs exit non-zero on injected faults and preserve honest not_run platforms', (t) => {
  const manifest = loadManifest();
  const dir = makeTempDir(t, 'gate-cli-');
  writeFullReportsForPlatform(dir, manifest, 'macos-arm64');

  const macPlan = selectGroups({ event: 'workflow_dispatch', mode: 'manual', group: 'all', platform: 'macos-arm64', sha: TEST_SHA, manifest });
  const fullPlan = selectGroups({ event: 'workflow_dispatch', mode: 'candidate', group: 'all', platform: 'all', sha: TEST_SHA, manifest });
  const macPlanPath = join(dir, 'mac-plan.json');
  const fullPlanPath = join(dir, 'full-plan.json');
  const evPath = join(dir, 'evidence.json');
  writeFileSync(macPlanPath, JSON.stringify(macPlan));
  writeFileSync(fullPlanPath, JSON.stringify(fullPlan));
  writeFileSync(evPath, JSON.stringify(makeValidEvidence()));

  // 1. summarize.mjs on macOS-only plan passes cleanly
  const okSum = spawnSync(
    process.execPath,
    [summarizeCli, '--plan', macPlanPath, '--reports-dir', dir, '--manifest', join(ciDir, 'groups.json'), '--sha', TEST_SHA, '--strict-candidate'],
    { encoding: 'utf8' },
  );
  assert.equal(okSum.status, 0, okSum.stdout + okSum.stderr);

  // 2. summarize.mjs on full 3-platform plan fails honestly with MISSING_REPORT
  const fullSum = spawnSync(
    process.execPath,
    [summarizeCli, '--plan', fullPlanPath, '--reports-dir', dir, '--manifest', join(ciDir, 'groups.json'), '--sha', TEST_SHA],
    { encoding: 'utf8' },
  );
  assert.notEqual(fullSum.status, 0);
  assert.match(fullSum.stdout + fullSum.stderr, /MISSING_REPORT/);

  // 3. candidate-gate.mjs with --local-report-only outputs full matrix with 4 passed (macos-arm64) & 8 not_run (linux-x64, windows-x64)
  const gateOut = join(dir, 'cand-summary.json');
  const gateMd = join(dir, 'cand-summary.md');
  const gateRun = spawnSync(
    process.execPath,
    [
      gateCli,
      '--plan', macPlanPath,
      '--full-plan', fullPlanPath,
      '--reports-dir', dir,
      '--sha', TEST_SHA,
      '--evidence', evPath,
      '--out', gateOut,
      '--markdown-out', gateMd,
      '--local-report-only',
    ],
    { encoding: 'utf8' },
  );
  assert.equal(gateRun.status, 0, gateRun.stdout + gateRun.stderr);
  const cand = JSON.parse(readFileSync(gateOut, 'utf8'));
  assert.equal(cand.executedPlanPassed, true);
  assert.equal(cand.fullMatrixReady, false);
  assert.equal(cand.statusCounts.passed, 4);
  assert.equal(cand.statusCounts.not_run, 8);
  assert.equal(cand.canPublishRelease, false);
  assert.equal(cand.autoPublishBlocked, true);
  assert.match(readFileSync(gateMd, 'utf8'), /linux-x64/);
  assert.match(readFileSync(gateMd, 'utf8'), /not_run/);
});

test('gate2 regression: zero-test checks[] + forged summary counters and non-strict empty checks[] are rejected', (t) => {
  const manifest = loadManifest();
  const plan = selectGroups({ event: 'workflow_dispatch', mode: 'manual', group: 'all', platform: 'macos-arm64', sha: TEST_SHA, manifest });

  // 1. Forged summary counters over zero-test checks[] (strictCandidate=false and strictCandidate=true)
  {
    const dir = makeTempDir(t, 'gate-forged-zero-tests-');
    writeFullReportsForPlatform(dir, manifest, 'macos-arm64', {
      'basic/core': {
        checks: [
          {
            id: 'core-integration',
            kind: 'node-test',
            status: 'passed',
            exitCode: 0,
            testsTotal: 0,
            testsPassed: 0,
            testsFailed: 0,
            testsSkipped: 0,
          },
        ],
        checksTotal: 1,
        testsTotal: 5,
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
      },
    });
    for (const strictCandidate of [false, true]) {
      const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA, manifest, strictCandidate });
      assert.equal(res.ok, false);
      assert.equal(res.verdict, 'failed');
      assert.ok(res.violations.some(v => v.code === 'EMPTY_CHECK_TESTS'), `expected EMPTY_CHECK_TESTS (strict=${strictCandidate})`);
      assert.ok(res.violations.some(v => v.code === 'SUMMARY_MISMATCH'), `expected SUMMARY_MISMATCH (strict=${strictCandidate})`);
    }
  }

  // 2. Forged summary counters mismatching non-zero checks[] (e.g. summary claims 99 tests while checks[] summed 44)
  {
    const dir = makeTempDir(t, 'gate-summary-mismatch-');
    const basePlugins = makeRichGroupReport(manifest, 'basic/plugins', 'macos-arm64');
    writeFullReportsForPlatform(dir, manifest, 'macos-arm64', {
      'basic/plugins': {
        summary: { ...basePlugins.summary, testsTotal: 99, testsPassed: 99 },
      },
    });
    const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA, manifest, strictCandidate: false });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some(v => v.code === 'SUMMARY_MISMATCH'));
  }

  // 3. Empty checks: [] in default non-strict workflow mode (strictCandidate=false & CLI without --strict-candidate)
  {
    const dir = makeTempDir(t, 'gate-nonstrict-empty-checks-');
    writeFullReportsForPlatform(dir, manifest, 'macos-arm64', {
      performance: {
        checks: [],
        checksTotal: 1,
        testsTotal: 5,
        summary: { checksTotal: 1, checksPassed: 1, checksFailed: 0, checksNotApplicable: 0, testsTotal: 5, testsPassed: 5, testsFailed: 0, testsSkipped: 0 },
      },
    });
    const res = verifyReports({ plan, reportsDir: dir, expectedSha: TEST_SHA, strictCandidate: false });
    assert.equal(res.ok, false);
    assert.equal(res.verdict, 'failed');
    assert.ok(res.violations.some(v => v.code === 'EMPTY_REPORT' && v.group === 'performance'));

    const planPath = join(dir, 'plan.json');
    writeFileSync(planPath, JSON.stringify(plan));
    const cli = spawnSync(
      process.execPath,
      [summarizeCli, '--plan', planPath, '--reports-dir', dir, '--sha', TEST_SHA],
      { encoding: 'utf8' },
    );
    assert.notEqual(cli.status, 0);
    assert.match(cli.stdout + cli.stderr, /EMPTY_REPORT/);
  }

  // 4. Rerun report with forged empty checks[] or zero-test check must also be rejected
  {
    const dir = makeTempDir(t, 'gate-rerun-ok-');
    const badRerun = makeTempDir(t, 'gate-rerun-forged-');
    writeFullReportsForPlatform(dir, manifest, 'macos-arm64');
    writeFileSync(
      join(badRerun, 'report-performance-macos-arm64.json'),
      JSON.stringify(
        makeRichGroupReport(manifest, 'performance', 'macos-arm64', {
          checks: [],
          checksTotal: 1,
          testsTotal: 5,
          summary: { checksTotal: 1, checksPassed: 1, checksFailed: 0, checksNotApplicable: 0, testsTotal: 5, testsPassed: 5, testsFailed: 0, testsSkipped: 0 },
        }),
      ),
    );
    const gateRes = verifyCandidateGate({
      plan,
      reportsDir: dir,
      rerunDirs: [badRerun],
      expectedSha: TEST_SHA,
      manifest,
      evidence: makeValidEvidence(),
    });
    assert.equal(gateRes.ok, false);
    assert.ok(gateRes.violations.some(v => v.code === 'EMPTY_REPORT' || v.code === 'SUMMARY_MISMATCH'));
  }
});
