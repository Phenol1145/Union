#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { computeReportDigest } from './run-group.mjs';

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

export function verifyReports({
  plan,
  reportsDir,
  expectedSha,
  jobStatuses = {},
  failOnPending = false,
  requirePendingReports = false,
}) {
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.expectedJobs) || plan.expectedJobs.length === 0) {
    throw new Error('Invalid or empty CI plan');
  }
  const sha = expectedSha || plan.sha;
  if (!sha || sha === 'unknown') {
    throw new Error('Expected commit SHA is required for verification');
  }

  const violations = [];
  const implementedPassed = [];
  const implementedFailed = [];
  const pending = [];
  const notApplicable = [];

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
    const key = `${parsed.group}::${parsed.platform}`;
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
        violations.push({
          code: 'MISSING_REPORT',
          group: job.group,
          platform: job.platform,
          detail: `Missing required report for ${job.group} on ${job.platform}`,
        });
        implementedFailed.push({ ...job, verifiedStatus: 'missing' });
        continue;
      }

      const { report } = entry;
      const jobViolations = [];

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

      if (report.status === 'skipped') {
        jobViolations.push({
          code: 'JOB_SKIPPED',
          group: job.group,
          platform: job.platform,
          detail: `Required job ${job.group} on ${job.platform} reported status "skipped"`,
        });
      } else if (report.status === 'cancelled') {
        jobViolations.push({
          code: 'JOB_CANCELLED',
          group: job.group,
          platform: job.platform,
          detail: `Required job ${job.group} on ${job.platform} reported status "cancelled"`,
        });
      } else if (report.status === 'pending') {
        jobViolations.push({
          code: 'UNEXPECTED_PENDING',
          group: job.group,
          platform: job.platform,
          detail: `Implemented job ${job.group} on ${job.platform} reported status "pending"`,
        });
      } else if (report.status !== 'passed' || report.passed !== true) {
        jobViolations.push({
          code: 'JOB_FAILED',
          group: job.group,
          platform: job.platform,
          detail: `Required job ${job.group} on ${job.platform} did not pass (status="${report.status}", passed=${report.passed})`,
        });
      } else {
        const s = report.summary || {};
        if (s.checksFailed !== 0 || !(s.checksPassed > 0) || s.testsFailed !== 0 || s.testsSkipped !== 0) {
          jobViolations.push({
            code: 'CHECK_INVARIANT_FAILED',
            group: job.group,
            platform: job.platform,
            detail: `Report summary counters failed invariant (checksPassed=${s.checksPassed}, checksFailed=${s.checksFailed}, testsFailed=${s.testsFailed}, testsSkipped=${s.testsSkipped})`,
          });
        }
      }

      for (const na of report.notApplicable || []) {
        notApplicable.push({
          group: job.group,
          platform: job.platform,
          checkId: na.id,
          reason: na.reason,
        });
      }

      violations.push(...jobViolations);
      const jobRecord = {
        ...job,
        verifiedStatus: jobViolations.length === 0 ? 'passed' : 'failed',
        reportSha256: report.reportSha256,
        durationMs: report.durationMs,
        summary: report.summary,
      };
      if (jobRecord.verifiedStatus === 'passed') {
        implementedPassed.push(jobRecord);
      } else {
        implementedFailed.push(jobRecord);
      }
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

  return {
    schemaVersion: 1,
    ok,
    verdict,
    commitSha: sha,
    mode: plan.mode,
    event: plan.event,
    reasons: plan.reasons || [],
    implementedExpected: implementedTotal,
    implementedPassed,
    implementedFailed,
    pending,
    notApplicable,
    violations,
  };
}

export function renderSummaryMarkdown(result) {
  const verdictBadge = {
    passed: 'PASSED (all required implemented groups verified)',
    partial: 'PARTIAL (implemented groups passed; pending groups NOT counted as passed)',
    pending: 'PENDING (only unimplemented pending groups selected; NOT counted as passed)',
    failed: 'FAILED (one or more verification checks or required jobs failed)',
  }[result.verdict] || result.verdict;

  const lines = [
    '## Union CI Grouped Verification Summary',
    '',
    `- **Verdict**: **${verdictBadge}**`,
    `- **Commit SHA**: \`${result.commitSha}\``,
    `- **Event / Mode**: \`${result.event}\` / \`${result.mode}\``,
    `- **Implemented Jobs Passed**: ${result.implementedPassed.length} / ${result.implementedExpected}`,
    `- **Pending Jobs (Unimplemented — Never Counted as Passed)**: ${result.pending.length}`,
    `- **Platform Non-Applicable Checks**: ${result.notApplicable.length}`,
    `- **Verification Violations**: ${result.violations.length}`,
    '',
  ];

  if (result.reasons.length > 0) {
    lines.push('### Selection Reasons', '', '| Rule | Groups | Matched Files |', '| --- | --- | --- |');
    for (const r of result.reasons) {
      const gText = r.groups.length ? r.groups.map(g => `\`${g}\``).join(', ') : '_none_';
      const fText = r.files.length ? r.files.slice(0, 6).map(f => `\`${f}\``).join(', ') + (r.files.length > 6 ? ` (+${r.files.length - 6})` : '') : '_n/a_';
      lines.push(`| \`${r.rule}\` | ${gText} | ${fText} |`);
    }
    lines.push('');
  }

  lines.push('### Implemented Groups', '', '| Group | Platform | Runner | Status | Checks (Pass/Total/NA) | Tests (Pass/Fail/Skip) | Digest |', '| --- | --- | --- | --- | --- | --- | --- |');
  const allImpl = [...result.implementedPassed, ...result.implementedFailed];
  if (allImpl.length === 0) {
    lines.push('| _none_ | - | - | - | - | - | - |');
  } else {
    for (const row of allImpl) {
      const s = row.summary || {};
      const checksText = row.summary ? `${s.checksPassed}/${s.checksTotal} (na:${s.checksNotApplicable})` : '-';
      const testsText = row.summary ? `${s.testsPassed}/${s.testsFailed}/${s.testsSkipped}` : '-';
      const digest = row.reportSha256 ? `\`${row.reportSha256.slice(0, 12)}\`` : '_missing_';
      lines.push(`| \`${row.group}\` | \`${row.platform}\` | \`${row.runner}\` | **${row.verifiedStatus}** | ${checksText} | ${testsText} | ${digest} |`);
    }
  }
  lines.push('');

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
    lines.push('### Verification Violations', '', '| Code | Group | Platform | Detail |', '| --- | --- | --- | --- |');
    for (const v of result.violations) {
      lines.push(`| \`${v.code}\` | \`${v.group}\` | \`${v.platform}\` | ${v.detail} |`);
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
      case '--sha':
        opts.expectedSha = next();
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
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

if (import.meta.main) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (!opts.planPath) throw new Error('--plan is required');
    if (!opts.reportsDir) throw new Error('--reports-dir is required');

    const plan = JSON.parse(readFileSync(opts.planPath, 'utf8'));
    const result = verifyReports({
      plan,
      reportsDir: opts.reportsDir,
      expectedSha: opts.expectedSha,
      jobStatuses: opts.jobStatuses || {},
      failOnPending: Boolean(opts.failOnPending),
      requirePendingReports: Boolean(opts.requirePendingReports),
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
