#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import { computeReportDigest } from './run-group.mjs';
import { DEFAULT_MANIFEST_PATH, loadManifest, selectGroups } from './select-groups.mjs';

const DEFAULT_CI_WORKFLOW_URL = 'https://github.com/Phenol1145/Union/actions/workflows/ci-groups.yml';

function walkReportFiles(dir) {
  if (!dir || !existsSync(dir)) return [];
  const results = [];
  const entries = readdirSync(dir).sort();
  for (const name of entries) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...walkReportFiles(full));
    } else if (st.isFile() && /^report-.*\.json$/.test(name)) {
      results.push(full);
    }
  }
  return results;
}

function tryLoadDefaultManifest() {
  try {
    if (existsSync(DEFAULT_MANIFEST_PATH)) {
      return loadManifest(DEFAULT_MANIFEST_PATH);
    }
  } catch {
    // Ignore fallback load failure when synthetic manifest is not needed.
  }
  return null;
}

function parseReportFilenameMeta(filePath, manifest) {
  const file = basename(filePath);
  const platformIds = manifest?.platforms
    ? [...Object.keys(manifest.platforms), 'macos-x64']
    : ['linux-x64', 'macos-arm64', 'macos-x64', 'windows-x64'];
  const sorted = [...new Set(platformIds)].sort((a, b) => b.length - a.length);
  for (const plat of sorted) {
    const suffix = `-${plat}.json`;
    if (file.startsWith('report-') && file.endsWith(suffix)) {
      const slug = file.slice('report-'.length, file.length - suffix.length);
      if (slug) return { slug, platform: plat };
    }
  }
  return null;
}

function extractExternalTierCells(report, job) {
  const cells = [];
  for (const chk of report.checks || []) {
    if (!chk?.tierEvidence || typeof chk.tierEvidence !== 'object') continue;
    for (const [tierKey, tier] of Object.entries(chk.tierEvidence)) {
      if (!tier || typeof tier !== 'object') continue;
      let normalizedStatus = 'not_run';
      if (tier.status === 'passed' && tier.passed === true) normalizedStatus = 'passed';
      else if (tier.status === 'skipped') normalizedStatus = 'missing_env';
      else if (tier.status === 'failed') normalizedStatus = 'failed';
      else if (tier.status === 'not_applicable') normalizedStatus = 'not_applicable';
      cells.push({
        group: job.group,
        platform: job.platform,
        checkId: chk.id,
        tierKey,
        tierName: tier.tier || tierKey,
        status: normalizedStatus,
        passed: normalizedStatus === 'passed',
        reason: tier.reason || '',
        evidenceSha256: chk.evidenceSha256 || null,
      });
    }
  }
  return cells;
}

// Reuse the asynchronous benchmark comparison without running any benchmarks.
// Its parent has a synchronous API shared by the CLI, controller and rerun gate.
async function replayPerformance(raw) {
  const { compareWithBaseline, baselinesFromMeasurement, loadBaselines, ALL_SCENARIO_IDS } = await import('./perf/run-perf.mjs');
  const policy = loadBaselines();
  const baseline = raw.baselineReport;
  for (const sample of [baseline, raw]) {
    if (sample.group !== 'performance' || sample.syntheticSlowdownInjected ||
        sample.scenarios?.['workbench-startup']?.browserRender?.status !== 'passed') {
      throw new Error('Incomplete browser or synthetic performance evidence');
    }
    for (const id of ALL_SCENARIO_IDS) {
      const metrics = sample.scenarios[id]?.metrics;
      const expected = Object.keys(policy.platforms['macos-arm64'].metrics[id]);
      if (!sample.scenarios[id]?.config || !expected.every(k => Number.isFinite(metrics?.[k]))) {
        throw new Error(`Incomplete performance scenario ${id}`);
      }
    }
  }
  const seen = new Map();
  const result = await compareWithBaseline({
    report: raw,
    baselineReport: baseline,
    requireBrowser: true,
    baselines: baselinesFromMeasurement(baseline, policy),
    rerunScenario: id => {
      const index = seen.get(id) || 0;
      seen.set(id, index + 1);
      return raw.comparison?.rerunScenarios?.[id]?.[index];
    },
  });
  // Early paired reports omitted the empty rerun map. A recovered breach
  // always needs its actual samples to reproduce the recorded median.
  const comparison = { rerunScenarios: {}, ...raw.comparison };
  if (!result.passed || !isDeepStrictEqual(JSON.parse(JSON.stringify(result)), comparison)) {
    throw new Error('Recorded performance comparison does not match replay');
  }
}

function verifyPerformanceEvidence(reportsDir, report, check, manifest) {
  const { platform } = report;
  const paths = readdirSync(reportsDir, { recursive: true })
    .filter(p => basename(p) === `perf-benchmark-${platform}.json`);
  if (paths.length !== 1) throw new Error(`Expected one raw benchmark for ${platform}, found ${paths.length}`);
  const raw = JSON.parse(readFileSync(join(reportsDir, paths[0]), 'utf8'));
  const baseline = raw.baselineReport;
  const target = manifest.platforms[platform];
  if (!baseline || raw.commitSha !== report.commitSha || baseline.commitSha !== manifest.groups.performance.baselineSha ||
      raw.baselineSha !== baseline.commitSha || check.baselineSha !== baseline.commitSha || raw.commitSha === baseline.commitSha ||
      [raw, baseline].some(s => s.platform !== platform || s.os !== target.os || s.arch !== target.arch) ||
      raw.reportSha256 !== check.perfReportSha256 || raw.reportSha256 !== report.artifactDigests?.perfBenchmark ||
      raw.reportSha256 !== computeReportDigest(raw) || baseline.reportSha256 !== check.baselineReportSha256 ||
      baseline.reportSha256 !== computeReportDigest(baseline) || raw.baselineStatus !== 'established' ||
      raw.verdict !== 'passed' || raw.passed !== true) {
    throw new Error('Raw benchmark or reference SHA, platform, digest or verdict mismatch');
  }
  const replay = spawnSync(process.execPath, [import.meta.filename, '--replay-perf'], {
    input: JSON.stringify(raw), encoding: 'utf8', timeout: 15000,
  });
  if (replay.status !== 0) throw new Error(replay.stderr?.trim() || 'Performance replay failed');
}

export function validateReportChecksAndSummary(
  report,
  job,
  { fileName = 'report.json', manifest = null, requireManifestChecks = false, reportsDir = null } = {},
) {
  const jobViolations = [];
  const failingChecks = [];
  const notApplicableEntries = [];
  const seenCheckIds = new Set();
  const seenNaIds = new Set();

  const hasChecksArray = Array.isArray(report.checks);
  if (!hasChecksArray || report.checks.length === 0) {
    jobViolations.push({
      code: 'EMPTY_REPORT',
      group: job.group,
      platform: job.platform,
      detail: `Report ${fileName} must contain a non-empty checks[] array`,
    });
  }

  let actualChecksTotal = 0;
  let actualChecksPassed = 0;
  let actualChecksFailed = 0;
  let actualChecksUnjudged = 0;
  let actualChecksSkipped = 0;
  let actualTestsTotal = 0;
  let actualTestsPassed = 0;
  let actualTestsFailed = 0;
  let actualTestsSkipped = 0;
  let actualTestsCancelled = 0;

  if (hasChecksArray) {
    for (const chk of report.checks) {
      if (!chk || typeof chk !== 'object' || !chk.id) {
        jobViolations.push({
          code: 'INVALID_REPORT',
          group: job.group,
          platform: job.platform,
          detail: `Malformed check entry in ${job.group} on ${job.platform}`,
        });
        continue;
      }
      if (seenCheckIds.has(chk.id)) {
        jobViolations.push({
          code: 'DUPLICATE_CHECK_ID',
          group: job.group,
          platform: job.platform,
          checkId: chk.id,
          detail: `Duplicate check ID "${chk.id}" in ${job.group} on ${job.platform}`,
        });
      } else {
        seenCheckIds.add(chk.id);
      }

      const chkTestsTotal = Number(chk.testsTotal ?? 0);
      const chkTestsPassed = Number(chk.testsPassed ?? 0);
      const chkTestsFailed = Number(chk.testsFailed ?? 0);
      const chkTestsSkipped = Number(chk.testsSkipped ?? 0);
      const chkTestsCancelled = Number(chk.testsCancelled ?? 0);

      actualChecksTotal += 1;
      if (chk.status === 'passed') actualChecksPassed += 1;
      else if (chk.status === 'unjudged') actualChecksUnjudged += 1;
      else actualChecksFailed += 1;
      if (chk.status === 'skipped') actualChecksSkipped += 1;
      actualTestsTotal += Number.isFinite(chkTestsTotal) ? chkTestsTotal : 0;
      actualTestsPassed += Number.isFinite(chkTestsPassed) ? chkTestsPassed : 0;
      actualTestsFailed += Number.isFinite(chkTestsFailed) ? chkTestsFailed : 0;
      actualTestsSkipped += Number.isFinite(chkTestsSkipped) ? chkTestsSkipped : 0;
      actualTestsCancelled += Number.isFinite(chkTestsCancelled) ? chkTestsCancelled : 0;

      const diag = chk.outputExcerpt || chk.reason || `${chk.id} status=${chk.status}`;
      const benchmark = job.group === 'performance' && chk.id === 'performance-runner';
      if (benchmark && chk.status === 'passed' && (chk.verdict !== 'passed' || chk.baselineStatus !== 'established' ||
        (requireManifestChecks && (chk.baselineSha !== manifest.groups.performance.baselineSha ||
          !/^[0-9a-f]{64}$/.test(chk.baselineReportSha256) || !/^[0-9a-f]{64}$/.test(chk.perfReportSha256))))) {
        jobViolations.push({
          code: 'PERFORMANCE_BASELINE_INVALID', group: job.group, platform: job.platform, checkId: chk.id,
          detail: 'A passing benchmark requires a valid comparison and verified paired digests for the pinned baseline.',
        });
      } else if (benchmark && chk.status === 'passed' && (requireManifestChecks || chk.baselineReportSha256)) {
        try {
          verifyPerformanceEvidence(reportsDir, report, chk, manifest);
        } catch (error) {
          jobViolations.push({
            code: 'PERFORMANCE_EVIDENCE_INVALID', group: job.group, platform: job.platform, checkId: chk.id,
            detail: error.message.slice(0, 300),
          });
        }
      }
      if (chk.status === 'cancelled' || chkTestsCancelled > 0) {
        jobViolations.push({
          code: 'CHECK_CANCELLED',
          group: job.group,
          platform: job.platform,
          checkId: chk.id,
          detail: `Subcheck "${chk.id}" was cancelled`,
        });
        failingChecks.push({ checkId: chk.id, step: chk.kind || 'check', status: 'cancelled', diagnostic: diag });
      } else if (benchmark && chk.status === 'unjudged') {
        jobViolations.push({
          code: 'PERFORMANCE_UNJUDGED', group: job.group, platform: job.platform, checkId: chk.id,
          detail: `Trend recorded without a comparable baseline: ${diag}`,
        });
      } else if (chk.status === 'missing_env') {
        jobViolations.push({
          code: 'MISSING_ENV',
          group: job.group,
          platform: job.platform,
          checkId: chk.id,
          detail: `Subcheck "${chk.id}" reported missing_env: ${diag}`,
        });
        failingChecks.push({ checkId: chk.id, step: chk.kind || 'check', status: 'missing_env', diagnostic: diag });
      } else if (chk.status === 'not_applicable') {
        jobViolations.push({
          code: 'REQUIRED_CHECK_NOT_APPLICABLE',
          group: job.group,
          platform: job.platform,
          checkId: chk.id,
          detail: `Subcheck "${chk.id}" in checks[] was marked not_applicable`,
        });
        failingChecks.push({ checkId: chk.id, step: chk.kind || 'check', status: 'not_applicable', diagnostic: diag });
      } else if (chk.status === 'skipped' || chkTestsSkipped > 0) {
        jobViolations.push({
          code: 'CHECK_SKIPPED',
          group: job.group,
          platform: job.platform,
          checkId: chk.id,
          detail: `Subcheck "${chk.id}" was skipped (testsSkipped=${chkTestsSkipped})`,
        });
        failingChecks.push({ checkId: chk.id, step: chk.kind || 'check', status: 'skipped', diagnostic: diag });
      } else if (
        chk.status !== 'passed' ||
        (typeof chk.exitCode === 'number' && chk.exitCode !== 0) ||
        chkTestsFailed > 0
      ) {
        jobViolations.push({
          code: 'SUBCHECK_FAILED',
          group: job.group,
          platform: job.platform,
          checkId: chk.id,
          detail: `Subcheck "${chk.id}" failed (status="${chk.status}", exitCode=${chk.exitCode ?? 'n/a'}, testsFailed=${chkTestsFailed})`,
        });
        failingChecks.push({ checkId: chk.id, step: chk.kind || 'check', status: 'failed', diagnostic: diag });
      } else if (!Number.isFinite(chkTestsTotal) || chkTestsTotal <= 0 || !Number.isFinite(chkTestsPassed) || chkTestsPassed <= 0) {
        jobViolations.push({
          code: 'EMPTY_CHECK_TESTS',
          group: job.group,
          platform: job.platform,
          checkId: chk.id,
          detail: `Subcheck "${chk.id}" reported status="passed" with zero executed/passed tests (testsTotal=${chk.testsTotal ?? 0}, testsPassed=${chk.testsPassed ?? 0})`,
        });
        failingChecks.push({
          checkId: chk.id,
          step: chk.kind || 'check',
          status: 'failed',
          diagnostic: `Zero executed/passed tests in check "${chk.id}"`,
        });
      }
    }
  }

  for (const na of report.notApplicable || []) {
    if (!na?.id) continue;
    if (seenNaIds.has(na.id) || seenCheckIds.has(na.id)) {
      jobViolations.push({
        code: 'DUPLICATE_CHECK_ID',
        group: job.group,
        platform: job.platform,
        checkId: na.id,
        detail: `Duplicate check ID "${na.id}" across checks/notApplicable in ${job.group} on ${job.platform}`,
      });
    } else {
      seenNaIds.add(na.id);
    }
    notApplicableEntries.push({
      group: job.group,
      platform: job.platform,
      checkId: na.id,
      status: 'not_applicable',
      reason: na.reason,
    });
  }

  const actualNotApplicable = Array.isArray(report.notApplicable) ? report.notApplicable.length : 0;
  const s = report.summary;
  if (!s || typeof s !== 'object' || Array.isArray(s)) {
    jobViolations.push({
      code: 'INVALID_REPORT',
      group: job.group,
      platform: job.platform,
      detail: `Report ${fileName} missing summary object`,
    });
  } else if (hasChecksArray) {
    const mismatches = [];
    if (s.checksTotal !== actualChecksTotal) mismatches.push(`summary.checksTotal=${s.checksTotal} != checks=${actualChecksTotal}`);
    if (s.checksPassed !== actualChecksPassed) mismatches.push(`summary.checksPassed=${s.checksPassed} != checks=${actualChecksPassed}`);
    if (s.checksFailed !== actualChecksFailed) mismatches.push(`summary.checksFailed=${s.checksFailed} != checks=${actualChecksFailed}`);
    if ((s.checksUnjudged ?? 0) !== actualChecksUnjudged) mismatches.push(`summary.checksUnjudged=${s.checksUnjudged} != checks=${actualChecksUnjudged}`);
    if (s.testsTotal !== actualTestsTotal) mismatches.push(`summary.testsTotal=${s.testsTotal} != checks=${actualTestsTotal}`);
    if (s.testsPassed !== actualTestsPassed) mismatches.push(`summary.testsPassed=${s.testsPassed} != checks=${actualTestsPassed}`);
    if (s.testsFailed !== actualTestsFailed) mismatches.push(`summary.testsFailed=${s.testsFailed} != checks=${actualTestsFailed}`);
    if (s.testsSkipped !== actualTestsSkipped) mismatches.push(`summary.testsSkipped=${s.testsSkipped} != checks=${actualTestsSkipped}`);
    if (s.checksNotApplicable !== undefined && s.checksNotApplicable !== actualNotApplicable) {
      mismatches.push(`summary.checksNotApplicable=${s.checksNotApplicable} != notApplicable=${actualNotApplicable}`);
    }
    if (s.checksSkipped !== undefined && s.checksSkipped !== actualChecksSkipped) {
      mismatches.push(`summary.checksSkipped=${s.checksSkipped} != checks=${actualChecksSkipped}`);
    }
    if (s.testsCancelled !== undefined && s.testsCancelled !== actualTestsCancelled) {
      mismatches.push(`summary.testsCancelled=${s.testsCancelled} != checks=${actualTestsCancelled}`);
    }
    if (report.checksTotal !== undefined && report.checksTotal !== actualChecksTotal) {
      mismatches.push(`report.checksTotal=${report.checksTotal} != checks=${actualChecksTotal}`);
    }
    if (report.testsTotal !== undefined && report.testsTotal !== actualTestsTotal) {
      mismatches.push(`report.testsTotal=${report.testsTotal} != checks=${actualTestsTotal}`);
    }
    if (report.failedTests !== undefined && report.failedTests !== actualTestsFailed) {
      mismatches.push(`report.failedTests=${report.failedTests} != checks=${actualTestsFailed}`);
    }
    if (report.skippedTests !== undefined && report.skippedTests !== actualTestsSkipped) {
      mismatches.push(`report.skippedTests=${report.skippedTests} != checks=${actualTestsSkipped}`);
    }
    if (mismatches.length > 0) {
      jobViolations.push({
        code: 'SUMMARY_MISMATCH',
        group: job.group,
        platform: job.platform,
        detail: `Report summary counters diverge from checks[]/notApplicable[]: ${mismatches.join('; ')}`,
      });
    }
  }

  const manifestGroup = manifest?.groups?.[job.group];
  if (manifestGroup && Array.isArray(manifestGroup.checks)) {
    const requiredForPlat = manifestGroup.checks.filter(
      c => !c.platforms || c.platforms.includes(job.platform),
    );
    for (const reqCheck of requiredForPlat) {
      if (seenNaIds.has(reqCheck.id)) {
        jobViolations.push({
          code: 'REQUIRED_CHECK_NOT_APPLICABLE',
          group: job.group,
          platform: job.platform,
          checkId: reqCheck.id,
          detail: `Mandatory check "${reqCheck.id}" for ${job.platform} was marked not_applicable`,
        });
      } else if (requireManifestChecks && hasChecksArray && report.checks.length > 0 && !seenCheckIds.has(reqCheck.id)) {
        jobViolations.push({
          code: 'MISSING_REQUIRED_CHECK',
          group: job.group,
          platform: job.platform,
          checkId: reqCheck.id,
          detail: `Mandatory check "${reqCheck.id}" for ${job.group} on ${job.platform} is missing from report.checks`,
        });
      }
    }
  }

  return { jobViolations, failingChecks, notApplicableEntries };
}

export function validatePlan(plan, sha, full = null) {
  const violations = [];
  if (plan.sha !== sha) {
    violations.push({
      code: 'PLAN_SHA_MISMATCH', group: 'plan', platform: '*',
      detail: `Plan commit "${plan.sha}" does not match expected "${sha}"`,
    });
  }
  if (full) {
    const jobs = Array.isArray(plan.expectedJobs) ? plan.expectedJobs : [];
    for (const { group, platform } of full.expectedJobs) {
      if (!jobs.some(j => j?.group === group && j.platform === platform && j.status === 'implemented' && j.required === true)) {
        violations.push({
          code: 'INCOMPLETE_CANDIDATE_PLAN', group, platform,
          detail: `Candidate plan omitted a required job for ${group} on ${platform}`,
        });
      }
    }
  }
  return violations;
}

export function verifyReports({
  plan,
  reportsDir,
  expectedSha,
  jobStatuses = {},
  failOnPending = false,
  requirePendingReports = false,
  manifest: explicitManifest = null,
  logUrl = null,
  strictCandidate = false,
}) {
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.expectedJobs) || plan.expectedJobs.length === 0) {
    throw new Error('Invalid or empty CI plan');
  }
  const sha = expectedSha || plan.sha;
  if (!sha || sha === 'unknown') {
    throw new Error('Expected commit SHA is required for verification');
  }

  const manifest = explicitManifest || tryLoadDefaultManifest();
  const ciWorkflowUrl = manifest?.candidateGate?.ciWorkflowUrl || DEFAULT_CI_WORKFLOW_URL;

  const full = plan.mode === 'candidate' ? selectGroups({ mode: 'candidate', manifest, sha }) : null;
  const violations = validatePlan(plan, sha, full);
  const implementedPassed = [];
  const implementedFailed = [];
  const pending = [];
  const notApplicable = [];
  const matrixCells = [];
  const externalTierCells = [];
  const artifactDigests = { reports: {}, candidateArtifacts: {} };

  if (jobStatuses.plan && jobStatuses.plan !== 'success') {
    violations.push({
      code: 'PLAN_JOB_FAILED',
      group: 'plan',
      platform: 'linux-x64',
      detail: `plan job finished with status "${jobStatuses.plan}"`,
    });
  }
  if (jobStatuses['pending-groups'] && ['failure', 'cancelled'].includes(jobStatuses['pending-groups'])) {
    violations.push({
      code: 'PENDING_JOB_FAILED',
      group: 'pending-groups',
      platform: 'linux-x64',
      detail: `pending-groups job finished with status "${jobStatuses['pending-groups']}"`,
    });
  }

  const expectedJobKeys = new Set();
  for (const job of plan.expectedJobs) {
    const key = `${job.group}::${job.platform}`;
    if (expectedJobKeys.has(key)) {
      violations.push({
        code: 'DUPLICATE_EXPECTED_JOB',
        group: job.group,
        platform: job.platform,
        detail: `Duplicate expected job entry for ${job.group} on ${job.platform}`,
      });
    } else {
      expectedJobKeys.add(key);
    }
  }

  const reportMap = new Map();
  const duplicateKeys = new Set();

  for (const filePath of walkReportFiles(reportsDir)) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    } catch (error) {
      violations.push({
        code: 'INVALID_REPORT',
        group: 'unknown',
        platform: 'unknown',
        detail: `Failed to parse report JSON (${filePath}): ${error.message}`,
      });
      continue;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length === 0) {
      violations.push({
        code: 'EMPTY_REPORT',
        group: 'unknown',
        platform: 'unknown',
        detail: `Empty report object in ${basename(filePath)}`,
      });
      continue;
    }

    if (!parsed.group || !parsed.platform || !parsed.status) {
      violations.push({
        code: 'EMPTY_REPORT',
        group: parsed.group || 'unknown',
        platform: parsed.platform || 'unknown',
        detail: `Incomplete/empty report metadata in ${basename(filePath)} (missing group/platform/status)`,
      });
      continue;
    }

    const fileMeta = parseReportFilenameMeta(filePath, manifest);
    if (fileMeta) {
      if (fileMeta.platform !== parsed.platform) {
        violations.push({
          code: 'PLATFORM_FILENAME_MISMATCH',
          group: parsed.group,
          platform: parsed.platform,
          detail: `Report filename "${basename(filePath)}" declares platform "${fileMeta.platform}" but payload specifies "${parsed.platform}"`,
        });
      }
      const expectedSlug = manifest?.groups?.[parsed.group]?.slug || parsed.groupSlug || String(parsed.group).replaceAll('/', '-');
      if (expectedSlug && fileMeta.slug !== expectedSlug) {
        violations.push({
          code: 'GROUP_FILENAME_MISMATCH',
          group: parsed.group,
          platform: parsed.platform,
          detail: `Report filename "${basename(filePath)}" declares group slug "${fileMeta.slug}" but payload group "${parsed.group}" expects "${expectedSlug}"`,
        });
      }
    }

    const key = `${parsed.group}::${parsed.platform}`;
    if (!expectedJobKeys.has(key) && parsed.platform === 'macos-x64') {
      violations.push({
        code: 'UNSUPPORTED_PLATFORM_SPOOFING',
        group: parsed.group,
        platform: parsed.platform,
        detail: `Unexpected report for unsupported platform "${parsed.platform}" (${basename(filePath)})`,
      });
    }

    if (reportMap.has(key)) {
      duplicateKeys.add(key);
    } else {
      reportMap.set(key, { report: parsed, filePath });
    }
  }

  for (const dupKey of duplicateKeys) {
    const [group, platform] = dupKey.split('::');
    violations.push({
      code: 'DUPLICATE_REPORT',
      group,
      platform,
      detail: `Multiple report files found for ${group} on ${platform}`,
    });
  }

  const checkedGroupStatuses = new Set();

  for (const job of plan.expectedJobs) {
    const key = `${job.group}::${job.platform}`;
    const entry = reportMap.get(key);
    const platDef = manifest?.platforms?.[job.platform] || {};
    const expectedArch = platDef.arch || (job.platform.endsWith('-arm64') ? 'arm64' : 'x64');
    const expectedOs = platDef.os || (job.platform.startsWith('macos') ? 'darwin' : job.platform.startsWith('windows') ? 'win32' : 'linux');

    if (job.status === 'implemented') {
      const ghStatus = jobStatuses[job.group];
      if (ghStatus && !checkedGroupStatuses.has(job.group)) {
        checkedGroupStatuses.add(job.group);
        if (ghStatus === 'cancelled') {
          violations.push({
            code: 'JOB_CANCELLED',
            group: job.group,
            platform: '*',
            detail: `GitHub Actions job for ${job.group} was cancelled`,
          });
        } else if (ghStatus === 'skipped') {
          violations.push({
            code: 'JOB_SKIPPED',
            group: job.group,
            platform: '*',
            detail: `Required GitHub Actions job for ${job.group} was skipped`,
          });
        } else if (ghStatus !== 'success') {
          violations.push({
            code: 'JOB_FAILED',
            group: job.group,
            platform: '*',
            detail: `GitHub Actions job for ${job.group} ended with result "${ghStatus}"`,
          });
        }
      }

      if (!entry) {
        const missingStatus = ghStatus === 'cancelled' ? 'cancelled' : 'not_run';
        violations.push({
          code: 'MISSING_REPORT',
          group: job.group,
          platform: job.platform,
          detail: `Missing required report for ${job.group} on ${job.platform}`,
        });
        const missingRecord = {
          ...job,
          arch: expectedArch,
          os: expectedOs,
          commitSha: sha,
          runCount: 0,
          checksTotal: 0,
          testsTotal: 0,
          failedTests: 0,
          skippedTests: 0,
          durationMs: 0,
          logUrl: logUrl || ciWorkflowUrl,
          ciWorkflowUrl,
          artifactDigests: {},
          failingChecks: [
            {
              checkId: '*',
              step: 'report-collection',
              status: missingStatus,
              diagnostic: `Missing required report for ${job.group} on ${job.platform}`,
            },
          ],
          verifiedStatus: missingStatus,
        };
        implementedFailed.push(missingRecord);
        matrixCells.push({
          group: job.group,
          platform: job.platform,
          arch: expectedArch,
          runner: job.runner,
          commitSha: sha,
          status: missingStatus,
          passed: false,
          runCount: 0,
          checksTotal: 0,
          testsTotal: 0,
          failedTests: 0,
          skippedTests: 0,
          durationMs: 0,
          logUrl: logUrl || ciWorkflowUrl,
          ciWorkflowUrl,
          artifactDigests: {},
          reportSha256: null,
          failingChecks: missingRecord.failingChecks,
        });
        continue;
      }

      const { report, filePath } = entry;
      const jobViolations = [];
      const failingChecks = [];

      const expectedDigest = computeReportDigest(report);
      if (!report.reportSha256 || report.reportSha256 !== expectedDigest) {
        jobViolations.push({
          code: 'DIGEST_MISMATCH',
          group: job.group,
          platform: job.platform,
          detail: `Report SHA-256 digest mismatch for ${job.group} on ${job.platform}`,
        });
      }

      if (!report.commitSha || report.commitSha !== sha) {
        jobViolations.push({
          code: 'SHA_MISMATCH',
          group: job.group,
          platform: job.platform,
          detail: `Report commitSha "${report.commitSha}" does not match expected "${sha}"`,
        });
      }

      if (report.platform !== job.platform) {
        jobViolations.push({
          code: 'PLATFORM_MISMATCH',
          group: job.group,
          platform: job.platform,
          detail: `Report platform "${report.platform}" does not match expected "${job.platform}"`,
        });
      }
      if (report.platform === 'macos-x64') {
        jobViolations.push({
          code: 'UNSUPPORTED_PLATFORM_SPOOFING',
          group: job.group,
          platform: job.platform,
          detail: 'macos-x64 is not a verified native CI platform and cannot be accepted as passed',
        });
      }
      if (report.arch && report.arch !== expectedArch) {
        jobViolations.push({
          code: 'ARCH_MISMATCH',
          group: job.group,
          platform: job.platform,
          detail: `Report arch "${report.arch}" mismatches expected "${expectedArch}" for ${job.platform}`,
        });
      }
      if (report.os && report.os !== expectedOs) {
        jobViolations.push({
          code: 'PLATFORM_MISMATCH',
          group: job.group,
          platform: job.platform,
          detail: `Report os "${report.os}" mismatches expected "${expectedOs}" for ${job.platform}`,
        });
      }
      if (report.hostPlatform && report.hostPlatform !== job.platform) {
        jobViolations.push({
          code: 'PLATFORM_SPOOFING',
          group: job.group,
          platform: job.platform,
          detail: `Host platform "${report.hostPlatform}" attempted to report for "${job.platform}"`,
        });
      }

      if (report.jobStatus === 'cancelled' || report.status === 'cancelled') {
        jobViolations.push({
          code: 'JOB_CANCELLED',
          group: job.group,
          platform: job.platform,
          detail: `Required job ${job.group} on ${job.platform} reported status "cancelled"`,
        });
      } else if (report.status === 'skipped') {
        jobViolations.push({
          code: 'JOB_SKIPPED',
          group: job.group,
          platform: job.platform,
          detail: `Required job ${job.group} on ${job.platform} reported status "skipped"`,
        });
      } else if (report.status === 'missing_env') {
        jobViolations.push({
          code: 'MISSING_ENV',
          group: job.group,
          platform: job.platform,
          detail: `Required job ${job.group} on ${job.platform} reported status "missing_env"`,
        });
      } else if (report.status === 'not_applicable') {
        jobViolations.push({
          code: 'REQUIRED_JOB_NOT_APPLICABLE',
          group: job.group,
          platform: job.platform,
          detail: `Required job ${job.group} on ${job.platform} cannot be marked "not_applicable"`,
        });
      } else if (report.status === 'not_run') {
        jobViolations.push({
          code: 'JOB_NOT_RUN',
          group: job.group,
          platform: job.platform,
          detail: `Required job ${job.group} on ${job.platform} reported status "not_run"`,
        });
      } else if (report.status === 'pending') {
        jobViolations.push({
          code: 'UNEXPECTED_PENDING',
          group: job.group,
          platform: job.platform,
          detail: `Implemented job ${job.group} on ${job.platform} reported status "pending"`,
        });
      } else if (report.status === 'unjudged' && job.group === 'performance' && report.passed === false &&
        report.checks?.some(c => c.id === 'performance-runner' && c.status === 'unjudged')) {
        // The subcheck supplies the reason. An unjudged result cannot satisfy a required job.
      } else if (report.status !== 'passed' || report.passed !== true || (typeof report.exitCode === 'number' && report.exitCode !== 0)) {
        jobViolations.push({
          code: 'JOB_FAILED',
          group: job.group,
          platform: job.platform,
          detail: `Required job ${job.group} on ${job.platform} did not pass (status="${report.status}", passed=${report.passed})`,
        });
      }

      const s = report.summary || {};
      const checksTotal = s.checksTotal ?? report.checksTotal ?? 0;
      const checksPassed = s.checksPassed ?? 0;
      const checksFailed = s.checksFailed ?? 0;
      const testsTotal = s.testsTotal ?? report.testsTotal ?? 0;
      const testsPassed = s.testsPassed ?? 0;
      const testsFailed = s.testsFailed ?? report.failedTests ?? 0;
      const testsSkipped = s.testsSkipped ?? report.skippedTests ?? 0;
      const testsCancelled = s.testsCancelled ?? 0;

      if (!(checksTotal > 0) || !(testsTotal > 0) || !(checksPassed > 0) || !(testsPassed > 0)) {
        if (!['cancelled', 'skipped', 'missing_env', 'not_applicable', 'not_run', 'pending', 'failed', 'unjudged'].includes(report.status)) {
          jobViolations.push({
            code: 'EMPTY_REPORT',
            group: job.group,
            platform: job.platform,
            detail: `Report for ${job.group} on ${job.platform} executed zero checks or tests (checksTotal=${checksTotal}, testsTotal=${testsTotal})`,
          });
        } else if (checksTotal === 0 && testsTotal === 0 && report.status === 'passed') {
          jobViolations.push({
            code: 'EMPTY_REPORT',
            group: job.group,
            platform: job.platform,
            detail: `Empty report cannot claim passed (checksTotal=${checksTotal}, testsTotal=${testsTotal})`,
          });
        }
      }

      if (report.status === 'passed' && (checksFailed !== 0 || testsFailed !== 0 || testsSkipped !== 0 || testsCancelled !== 0)) {
        jobViolations.push({
          code: 'CHECK_INVARIANT_FAILED',
          group: job.group,
          platform: job.platform,
          detail: `Report summary counters failed invariant (checksPassed=${checksPassed}, checksFailed=${checksFailed}, testsFailed=${testsFailed}, testsSkipped=${testsSkipped})`,
        });
      }
      if (testsSkipped > 0) {
        jobViolations.push({
          code: 'CHECK_SKIPPED',
          group: job.group,
          platform: job.platform,
          detail: `Report for ${job.group} on ${job.platform} contains ${testsSkipped} skipped test(s)`,
        });
      }
      if (testsCancelled > 0) {
        jobViolations.push({
          code: 'CHECK_CANCELLED',
          group: job.group,
          platform: job.platform,
          detail: `Report for ${job.group} on ${job.platform} contains ${testsCancelled} cancelled test(s)`,
        });
      }

      const checkEval = validateReportChecksAndSummary(report, job, {
        fileName: basename(filePath),
        manifest,
        requireManifestChecks: Boolean(explicitManifest || strictCandidate),
        reportsDir,
      });
      jobViolations.push(...checkEval.jobViolations);
      failingChecks.push(...checkEval.failingChecks);
      notApplicable.push(...checkEval.notApplicableEntries);

      if (Array.isArray(report.failingChecks)) {
        for (const fc of report.failingChecks) {
          if (fc?.checkId && !failingChecks.some(x => x.checkId === fc.checkId)) {
            failingChecks.push(fc);
          }
        }
      }

      externalTierCells.push(...extractExternalTierCells(report, job));

      if (report.reportSha256) {
        artifactDigests.reports[key] = report.reportSha256;
      }
      if (report.artifactDigests && typeof report.artifactDigests === 'object') {
        Object.assign(artifactDigests.candidateArtifacts, report.artifactDigests);
      }

      violations.push(...jobViolations);
      const isDuplicate = duplicateKeys.has(key);
      let cellStatus = 'passed';
      if (jobViolations.length > 0 || isDuplicate) {
        if (
          ghStatus === 'cancelled' ||
          report.status === 'cancelled' ||
          report.jobStatus === 'cancelled' ||
          jobViolations.some(v => v.code === 'JOB_CANCELLED' || v.code === 'CHECK_CANCELLED')
        ) {
          cellStatus = 'cancelled';
        } else if (report.status === 'missing_env' || jobViolations.some(v => v.code === 'MISSING_ENV')) {
          cellStatus = 'missing_env';
        } else if (report.status === 'not_applicable') {
          cellStatus = 'not_applicable';
        } else if (report.status === 'not_run') {
          cellStatus = 'not_run';
        } else if (!isDuplicate && report.status === 'unjudged' && jobViolations.every(v => v.code === 'PERFORMANCE_UNJUDGED')) {
          cellStatus = 'unjudged';
        } else {
          cellStatus = 'failed';
        }
      }

      const resolvedRunner = report.runner || job.runner;
      const resolvedLogUrl = report.logUrl || logUrl || ciWorkflowUrl;
      const jobRecord = {
        ...job,
        arch: report.arch || expectedArch,
        os: report.os || expectedOs,
        runner: resolvedRunner,
        commitSha: report.commitSha,
        runCount: report.runCount ?? 1,
        checksTotal,
        testsTotal,
        failedTests: testsFailed,
        skippedTests: testsSkipped,
        durationMs: report.durationMs ?? 0,
        logUrl: resolvedLogUrl,
        artifactDigests: report.artifactDigests || {},
        failingChecks,
        verifiedStatus: cellStatus,
        reportSha256: report.reportSha256,
        summary: report.summary,
      };
      if (cellStatus === 'passed') {
        implementedPassed.push(jobRecord);
      } else {
        implementedFailed.push(jobRecord);
      }
      matrixCells.push({
        group: job.group,
        platform: job.platform,
        arch: jobRecord.arch,
        runner: jobRecord.runner,
        commitSha: report.commitSha,
        status: cellStatus,
        passed: cellStatus === 'passed',
        runCount: jobRecord.runCount,
        checksTotal,
        testsTotal,
        failedTests: testsFailed,
        skippedTests: testsSkipped,
        durationMs: jobRecord.durationMs,
        logUrl: resolvedLogUrl,
        ciWorkflowUrl,
        artifactDigests: jobRecord.artifactDigests,
        reportSha256: report.reportSha256,
        failingChecks,
      });
    } else if (job.status === 'pending') {
      let reportPresent = false;
      let reportSha256 = null;
      if (entry) {
        reportPresent = true;
        const { report } = entry;
        reportSha256 = report.reportSha256 || null;
        const expectedDigest = computeReportDigest(report);
        if (!report.reportSha256 || report.reportSha256 !== expectedDigest) {
          violations.push({
            code: 'DIGEST_MISMATCH',
            group: job.group,
            platform: job.platform,
            detail: `Pending report SHA-256 digest mismatch for ${job.group} on ${job.platform}`,
          });
        }
        if (!report.commitSha || report.commitSha !== sha) {
          violations.push({
            code: 'SHA_MISMATCH',
            group: job.group,
            platform: job.platform,
            detail: `Pending report commitSha "${report.commitSha}" does not match expected "${sha}"`,
          });
        }
        if (report.passed === true || report.status === 'passed') {
          violations.push({
            code: 'PENDING_MARKED_PASSED',
            group: job.group,
            platform: job.platform,
            detail: `Pending group ${job.group} on ${job.platform} MUST NEVER be marked as passed`,
          });
        } else if (report.status !== 'pending') {
          violations.push({
            code: 'INVALID_PENDING_STATUS',
            group: job.group,
            platform: job.platform,
            detail: `Pending group ${job.group} reported unexpected status "${report.status}"`,
          });
        }
      } else if (requirePendingReports) {
        violations.push({
          code: 'MISSING_PENDING_REPORT',
          group: job.group,
          platform: job.platform,
          detail: `Expected pending report for ${job.group} on ${job.platform}`,
        });
      }

      pending.push({
        group: job.group,
        platform: job.platform,
        trackingIssue: job.trackingIssue,
        pendingReason: job.pendingReason,
        status: 'pending',
        passed: false,
        reportPresent,
        reportSha256,
      });
      matrixCells.push({
        group: job.group,
        platform: job.platform,
        arch: expectedArch,
        runner: job.runner,
        commitSha: sha,
        status: 'not_run',
        passed: false,
        runCount: 0,
        checksTotal: 0,
        testsTotal: 0,
        failedTests: 0,
        skippedTests: 0,
        durationMs: 0,
        logUrl: logUrl || ciWorkflowUrl,
        ciWorkflowUrl,
        artifactDigests: {},
        reportSha256,
        failingChecks: [],
      });
    }
  }

  const implementedTotal = plan.expectedJobs.filter(j => j.status === 'implemented').length;
  let verdict = 'passed';
  let ok = true;

  if (violations.length > 0 || implementedFailed.length > 0) {
    verdict = 'failed';
    ok = false;
  } else if (implementedTotal === 0 && pending.length > 0) {
    verdict = 'pending';
    ok = !failOnPending;
  } else if (pending.length > 0) {
    verdict = 'partial';
    ok = !failOnPending;
  }

  const statusCounts = {
    passed: matrixCells.filter(c => c.status === 'passed').length,
    unjudged: matrixCells.filter(c => c.status === 'unjudged').length,
    failed: matrixCells.filter(c => c.status === 'failed').length,
    not_run: matrixCells.filter(c => c.status === 'not_run').length,
    cancelled: matrixCells.filter(c => c.status === 'cancelled').length,
    missing_env:
      matrixCells.filter(c => c.status === 'missing_env').length +
      externalTierCells.filter(c => c.status === 'missing_env').length,
    not_applicable:
      matrixCells.filter(c => c.status === 'not_applicable').length +
      notApplicable.length,
    pending: pending.length,
  };

  const totals = {
    runCount: matrixCells.reduce((s, c) => s + (c.runCount || 0), 0),
    checksTotal: matrixCells.reduce((s, c) => s + (c.checksTotal || 0), 0),
    testsTotal: matrixCells.reduce((s, c) => s + (c.testsTotal || 0), 0),
    failedTests: matrixCells.reduce((s, c) => s + (c.failedTests || 0), 0),
    skippedTests: matrixCells.reduce((s, c) => s + (c.skippedTests || 0), 0),
    durationMs: matrixCells.reduce((s, c) => s + (c.durationMs || 0), 0),
  };

  const baseSummary = {
    schemaVersion: 1,
    ok,
    verdict,
    commitSha: sha,
    mode: plan.mode,
    event: plan.event,
    logUrl: logUrl || ciWorkflowUrl,
    ciWorkflowUrl,
    canPublishRelease: false,
    autoPublishBlocked: true,
    releasePolicy: {
      canPublishRelease: false,
      autoPublishBlocked: true,
      verificationOnly: true,
      reason: 'CI report verification is strictly decoupled from release/tag/publish actions.',
    },
    reasons: plan.reasons || [],
    implementedExpected: implementedTotal,
    implementedPassed,
    implementedFailed,
    pending,
    notApplicable,
    matrixCells,
    externalTierCells,
    statusCounts,
    totals,
    artifactDigests,
    violations,
  };

  const summarySha256 = createHash('sha256')
    .update(JSON.stringify(baseSummary), 'utf8')
    .digest('hex');

  return {
    ...baseSummary,
    summarySha256,
  };
}

export function renderSummaryMarkdown(result) {
  const verdictBadge = {
    passed: 'PASSED (all required implemented groups verified)',
    partial: 'PARTIAL (implemented groups passed; pending groups NOT counted as passed)',
    pending: 'PENDING (only unimplemented pending groups selected; NOT counted as passed)',
    failed: 'FAILED (one or more verification checks or required jobs failed)',
  }[result.verdict] || result.verdict;

  const sc = result.statusCounts || {};
  const tot = result.totals || {};

  const lines = [
    '## Union CI Grouped Verification Summary',
    '',
    `- **Verdict**: **${verdictBadge}**`,
    `- **Commit SHA**: \`${result.commitSha}\``,
    `- **Event / Mode**: \`${result.event}\` / \`${result.mode}\``,
    `- **Release Coupling**: \`canPublishRelease=${result.canPublishRelease}\`, \`autoPublishBlocked=${result.autoPublishBlocked}\``,
    `- **Implemented Jobs Passed**: ${result.implementedPassed.length} / ${result.implementedExpected}`,
    `- **Status Counts**: passed=${sc.passed ?? result.implementedPassed.length}, failed=${sc.failed ?? result.implementedFailed.length}, unjudged=${sc.unjudged ?? 0}, not_run=${sc.not_run ?? 0}, cancelled=${sc.cancelled ?? 0}, missing_env=${sc.missing_env ?? 0}, not_applicable=${sc.not_applicable ?? result.notApplicable.length}`,
    `- **Aggregated Totals**: runs=${tot.runCount ?? result.implementedPassed.length}, checks=${tot.checksTotal ?? 0}, tests=${tot.testsTotal ?? 0}, failedTests=${tot.failedTests ?? 0}, skippedTests=${tot.skippedTests ?? 0}, durationMs=${tot.durationMs ?? 0}`,
    `- **Summary SHA-256**: \`${result.summarySha256 || 'n/a'}\``,
    `- **CI Workflow / Log URL**: ${result.logUrl || result.ciWorkflowUrl || DEFAULT_CI_WORKFLOW_URL}`,
    `- **Verification Violations**: ${result.violations.length}`,
    '',
  ];

  if (result.reasons.length > 0) {
    lines.push('### Selection Reasons', '', '| Rule | Groups | Matched Files |', '| --- | --- | --- |');
    for (const r of result.reasons) {
      const gText = r.groups.length ? r.groups.map(g => `\`${g}\``).join(', ') : '_none_';
      const fText = r.files.length ? r.files.slice(0, 6).map(f => `\`${f}\``).join(', ') + (r.files.length > 6 ? ` (+${r.files.length - 6} more)` : '') : '_n/a_';
      lines.push(`| \`${r.rule}\` | ${gText} | ${fText} |`);
    }
    lines.push('');
  }

  lines.push(
    '### Implemented Groups & Expected-vs-Executed Matrix',
    '',
    '| Group | Platform | Arch | Runner | Status | Runs | Checks | Tests (Total/Fail/Skip) | Duration | Digest | Log URL |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  );
  const allImpl = [...result.implementedPassed, ...result.implementedFailed];
  if (allImpl.length === 0) {
    lines.push('| _none_ | - | - | - | - | - | - | - | - | - | - |');
  } else {
    for (const row of allImpl) {
      const s = row.summary || {};
      const checksText = row.summary ? `${s.checksPassed}/${s.checksTotal} (na:${s.checksNotApplicable})` : `${row.checksTotal ?? 0}`;
      const testsText = row.summary ? `${s.testsTotal}/${s.testsFailed}/${s.testsSkipped}` : `${row.testsTotal ?? 0}/${row.failedTests ?? 0}/${row.skippedTests ?? 0}`;
      const digest = row.reportSha256 ? `\`${row.reportSha256.slice(0, 12)}\`` : '_missing_';
      lines.push(
        `| \`${row.group}\` | \`${row.platform}\` | \`${row.arch || '-'}\` | \`${row.runner || '-'}\` | **${row.verifiedStatus}** | ${row.runCount ?? 1} | ${checksText} | ${testsText} | ${row.durationMs ?? 0}ms | ${digest} | ${row.logUrl || '-'} |`,
      );
    }
  }
  lines.push('');

  if (result.externalTierCells?.length > 0) {
    lines.push(
      '### External & Host Runtime Tiers (Explicitly Isolated — `missing_env` Never Counted as Passed)',
      '',
      '| Group | Platform | Check | Tier | Status | Reason |',
      '| --- | --- | --- | --- | --- | --- |',
    );
    for (const t of result.externalTierCells) {
      lines.push(`| \`${t.group}\` | \`${t.platform}\` | \`${t.checkId}\` | \`${t.tierName}\` | **${t.status}** | ${t.reason || '-'} |`);
    }
    lines.push('');
  }

  if (result.pending.length > 0) {
    lines.push(
      '### Pending Groups (Not Implemented — Not Counted as Passed)',
      '',
      '| Group | Platform | Tracking Issue | Status | Reason |',
      '| --- | --- | --- | --- | --- |',
    );
    for (const p of result.pending) {
      lines.push(`| \`${p.group}\` | \`${p.platform}\` | #${p.trackingIssue} | \`pending\` (passed=false) | ${p.pendingReason} |`);
    }
    lines.push('');
  }

  if (result.notApplicable.length > 0) {
    lines.push(
      '### Platform Non-Applicable Checks (Explicitly Excluded — Not Counted as Passed)',
      '',
      '| Group | Platform | Check | Reason |',
      '| --- | --- | --- | --- |',
    );
    for (const na of result.notApplicable) {
      lines.push(`| \`${na.group}\` | \`${na.platform}\` | \`${na.checkId}\` | ${na.reason} |`);
    }
    lines.push('');
  }

  if (result.violations.length > 0) {
    lines.push('### Verification Violations & Failure Localization', '', '| Code | Group | Platform | Check | Detail |', '| --- | --- | --- | --- | --- |');
    for (const v of result.violations) {
      lines.push(`| \`${v.code}\` | \`${v.group}\` | \`${v.platform}\` | \`${v.checkId || '*'}\` | ${v.detail} |`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[++i];
    };
    switch (arg) {
      case '--plan':
        opts.planPath = resolve(next());
        break;
      case '--reports-dir':
        opts.reportsDir = resolve(next());
        break;
      case '--manifest':
        opts.manifestPath = resolve(next());
        break;
      case '--sha':
        opts.expectedSha = next();
        break;
      case '--log-url':
        opts.logUrl = next();
        break;
      case '--job-statuses':
        opts.jobStatuses = JSON.parse(next());
        break;
      case '--out':
        opts.out = resolve(next());
        break;
      case '--markdown-out':
        opts.markdownOut = resolve(next());
        break;
      case '--fail-on-pending':
        opts.failOnPending = true;
        break;
      case '--require-pending-reports':
        opts.requirePendingReports = true;
        break;
      case '--strict-candidate':
        opts.strictCandidate = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

if (import.meta.main && process.argv[2] === '--replay-perf') {
  try {
    await replayPerformance(JSON.parse(readFileSync(0, 'utf8')));
  } catch (error) {
    process.stderr.write(error.message);
    process.exitCode = 1;
  }
} else if (import.meta.main) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (!opts.planPath) throw new Error('--plan is required');
    if (!opts.reportsDir) throw new Error('--reports-dir is required');

    const plan = JSON.parse(readFileSync(opts.planPath, 'utf8'));
    const manifest = opts.manifestPath ? loadManifest(opts.manifestPath) : null;
    const result = verifyReports({
      plan,
      reportsDir: opts.reportsDir,
      expectedSha: opts.expectedSha,
      jobStatuses: opts.jobStatuses || {},
      failOnPending: Boolean(opts.failOnPending),
      requirePendingReports: Boolean(opts.requirePendingReports),
      manifest,
      logUrl: opts.logUrl,
      strictCandidate: Boolean(opts.strictCandidate),
    });

    const markdown = renderSummaryMarkdown(result);
    if (opts.out) {
      mkdirSync(dirname(opts.out), { recursive: true });
      writeFileSync(opts.out, JSON.stringify(result, null, 2) + '\n', 'utf8');
    }
    if (opts.markdownOut) {
      mkdirSync(dirname(opts.markdownOut), { recursive: true });
      appendFileSync(opts.markdownOut, markdown, 'utf8');
    }

    process.stdout.write(markdown);
    if (!result.ok) {
      for (const v of result.violations) {
        process.stderr.write(`[VIOLATION ${v.code}] ${v.group} (${v.platform}): ${v.detail}\n`);
      }
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`summarize error: ${error.message}\n`);
    process.exitCode = 1;
  }
}
