#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_MANIFEST_PATH, loadManifest } from './select-groups.mjs';

const ciDir = dirname(fileURLToPath(import.meta.url));
const defaultRepoRoot = resolve(ciDir, '..', '..');

export function detectCurrentPlatform() {
  if (process.platform === 'linux' && process.arch === 'x64') return 'linux-x64';
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'macos-arm64';
  if (process.platform === 'win32' && process.arch === 'x64') return 'windows-x64';
  const osName = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform;
  return `${osName}-${process.arch}`;
}

export function sanitizeText(input, extraPaths = []) {
  let out = String(input ?? '');
  const home = homedir();
  const replacements = [
    [home, '<HOME>'],
    [home.replaceAll('\\', '/'), '<HOME>'],
    ...extraPaths
      .filter(Boolean)
      .flatMap(p => [
        [String(p), '<WORKSPACE>'],
        [String(p).replaceAll('\\', '/'), '<WORKSPACE>'],
      ]),
  ];
  for (const [needle, label] of replacements) {
    if (needle && needle.length > 1) {
      out = out.split(needle).join(label);
    }
  }
  out = out.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]');
  out = out.replace(/\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g, '[REDACTED_GH_TOKEN]');
  out = out.replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[REDACTED_GH_PAT]');
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]');
  out = out.replace(/\b(Authorization\s*[:=]\s*)[^\r\n"']+/gi, '$1[REDACTED]');
  out = out.replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,})\b/g, '[REDACTED_API_KEY]');
  out = out.replace(/\b(token|password|passwd|secret|api[_-]?key)(\s*[:=]\s*)(["']?)[^\s"',;]{6,}\3/gi, '$1$2[REDACTED]');
  return out;
}

function canonicalize(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) {
        sorted[key] = canonicalize(value[key]);
      }
    }
    return sorted;
  }
  return value;
}

export function computeReportDigest(report) {
  const clone = { ...report };
  delete clone.reportSha256;
  const serialized = JSON.stringify(canonicalize(clone));
  return createHash('sha256').update(serialized, 'utf8').digest('hex');
}

export function sha256FileIfExists(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

export function collectCandidateArtifactDigests(cwd, checks = []) {
  const digests = {};
  const candidates = {
    groupsManifest: 'scripts/ci/groups.json',
    pnpmLock: 'pnpm-lock.yaml',
    thirdPartyNotices: 'THIRD_PARTY_NOTICES.md',
    v2Inventory: 'scripts/platform/single-host/v2-inventory.json',
    platformContractsDist: 'packages/platform-contracts/dist/index.js',
    uniengineKernelsDist: 'packages/uniengine/dist/kernels/index.js',
    distUiManifest: 'packages/gateway-console/dist-ui/manifest.json',
    workbenchDistIndex: 'apps/unimap-desktop/dist/index.html',
    candidateVsix: 'vscode-union/dist/union.union-2.1.0.vsix',
    vsixSha256Sums: 'vscode-union/dist/SHA256SUMS',
  };
  for (const [key, rel] of Object.entries(candidates)) {
    const digest = sha256FileIfExists(join(cwd, rel));
    if (digest) digests[key] = digest;
  }
  for (const check of checks) {
    if (check.perfReportSha256) digests.perfBenchmark = check.perfReportSha256;
    if (check.securityReportSha256) digests.securityAudit = check.securityReportSha256;
    if (check.evidenceSha256) {
      if (check.id === 'core-integration') digests.coreIntegrationEvidence = check.evidenceSha256;
      else if (check.id === 'plugin-integration') digests.pluginIntegrationEvidence = check.evidenceSha256;
      else digests[`${check.id}Evidence`] = check.evidenceSha256;
    }
  }
  return digests;
}

export function resolveLogUrl({ explicitLogUrl, groupSlug, platform, sha, cwd }) {
  const raw =
    explicitLogUrl ||
    process.env.UNION_CI_LOG_URL ||
    (process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
      ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : `local://ci-run/${groupSlug}/${platform}/${String(sha || 'unknown').slice(0, 12)}`);
  return sanitizeText(raw, [cwd]);
}

function resolveRunnerName(manifest, platform, explicitRunner) {
  if (explicitRunner) return sanitizeText(explicitRunner);
  const platRunner = manifest.platforms[platform]?.runner || 'local';
  if (process.env.GITHUB_ACTIONS === 'true') {
    return sanitizeText(process.env.RUNNER_NAME || platRunner);
  }
  return `local:${platRunner}`;
}

function parseTapStats(output) {
  const stats = {
    testsTotal: 0,
    testsPassed: 0,
    testsFailed: 0,
    testsSkipped: 0,
    testsCancelled: 0,
    testsTodo: 0,
  };
  for (const line of String(output || '').split(/\r?\n/)) {
    let m;
    if ((m = /^# tests (\d+)/.exec(line))) stats.testsTotal = Number(m[1]);
    else if ((m = /^# pass (\d+)/.exec(line))) stats.testsPassed = Number(m[1]);
    else if ((m = /^# fail (\d+)/.exec(line))) stats.testsFailed = Number(m[1]);
    else if ((m = /^# skipped (\d+)/.exec(line))) stats.testsSkipped = Number(m[1]);
    else if ((m = /^# cancelled (\d+)/.exec(line))) stats.testsCancelled = Number(m[1]);
    else if ((m = /^# todo (\d+)/.exec(line))) stats.testsTodo = Number(m[1]);
  }
  return stats;
}

function resolveCommitSha(cwd, explicitSha) {
  if (explicitSha) return explicitSha;
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  const res = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' });
  if (res.status === 0 && res.stdout.trim()) return res.stdout.trim();
  return 'unknown';
}

function runWorkspaceBuild(buildFilters, cwd) {
  const startedAt = Date.now();
  const args = [];
  for (const filter of buildFilters || []) {
    args.push('--filter', filter);
  }
  args.push('-r', 'run', 'build');
  const res = spawnSync('pnpm', args, {
    cwd,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    timeout: 300000,
  });
  const durationMs = Date.now() - startedAt;
  const ok = res.status === 0;
  return {
    id: 'workspace-build',
    kind: 'pnpm-build',
    status: ok ? 'passed' : 'failed',
    exitCode: res.status ?? 1,
    durationMs,
    testsTotal: 1,
    testsPassed: ok ? 1 : 0,
    testsFailed: ok ? 0 : 1,
    testsSkipped: 0,
    outputExcerpt: ok ? '' : sanitizeText((res.stdout || '') + '\n' + (res.stderr || ''), [cwd]).slice(-2000),
  };
}

function runCheck(check, cwd, options = {}) {
  const startedAt = Date.now();
  const { platform = detectCurrentPlatform(), sha = 'unknown', outDir = null } = options;

  if (check.kind === 'node-test') {
    const childEnv = { ...process.env };
    delete childEnv.NODE_TEST_CONTEXT;
    // Unit tests own their fixtures. Only perf-runner receives the CI pair.
    delete childEnv.UNION_PERF_BASELINE_ROOT;
    delete childEnv.UNION_PERF_BASELINE_SHA;
    delete childEnv.UNION_PERF_REQUIRE_BROWSER;
    const isCoreInt = check.id === 'core-integration';
    const isPluginInt = check.id === 'plugin-integration';
    const evidenceTempDir = (isCoreInt || isPluginInt) && !outDir ? mkdtempSync(join(tmpdir(), 'union-ci-ev-')) : null;
    const coreEvPath = isCoreInt
      ? outDir
        ? join(outDir, `core-evidence-${platform}.json`)
        : join(evidenceTempDir, 'core-evidence.json')
      : null;
    const pluginEvPath = isPluginInt
      ? outDir
        ? join(outDir, `plugins-evidence-${platform}.json`)
        : join(evidenceTempDir, 'plugins-evidence.json')
      : null;
    if (coreEvPath) {
      mkdirSync(dirname(coreEvPath), { recursive: true });
      childEnv.UNION_CORE_EVIDENCE_OUT = coreEvPath;
    }
    if (pluginEvPath) {
      mkdirSync(dirname(pluginEvPath), { recursive: true });
      childEnv.UNION_PLUGINS_EVIDENCE_OUT = pluginEvPath;
    }
    try {
      const timeoutMs = Number.isSafeInteger(check.timeoutMs) && check.timeoutMs > 0 ? check.timeoutMs : 120000;
      const res = spawnSync(
        process.execPath,
        ['--test', '--test-reporter=tap',
          ...(check.testNamePattern ? ['--test-name-pattern', check.testNamePattern] : []), ...check.files],
        { cwd, env: childEnv, encoding: 'utf8', timeout: timeoutMs },
      );
      const durationMs = Date.now() - startedAt;
      const stats = parseTapStats(res.stdout);
      const ok =
        res.status === 0 &&
        stats.testsFailed === 0 &&
        stats.testsCancelled === 0 &&
        stats.testsSkipped === 0 &&
        stats.testsTotal > 0;
      const combined = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
      const extra = {};
      const evPath = coreEvPath || pluginEvPath;
      if (evPath && existsSync(evPath)) {
        try {
          const ev = JSON.parse(readFileSync(evPath, 'utf8'));
          extra.evidenceSha256 = ev.evidenceSha256 || sha256FileIfExists(evPath);
          extra.tierEvidence = ev.tiers || null;
          if (Array.isArray(ev.selectedModules)) {
            extra.selectedModulesCount = ev.selectedModules.length;
          }
        } catch {
          // Leave missing evidence unpopulated so gate catches malformed evidence.
        }
      }
      return {
        id: check.id,
        kind: check.kind,
        files: check.files,
        status: ok ? 'passed' : 'failed',
        exitCode: res.status ?? 1,
        durationMs,
        testsTotal: stats.testsTotal,
        testsPassed: stats.testsPassed,
        testsFailed: stats.testsFailed,
        testsSkipped: stats.testsSkipped,
        testsCancelled: stats.testsCancelled,
        ...extra,
        outputExcerpt: ok ? '' : sanitizeText(combined, [cwd]).slice(-2500),
      };
    } finally {
      if (evidenceTempDir) rmSync(evidenceTempDir, { recursive: true, force: true });
    }
  }

  if (check.kind === 'tsc-noemit') {
    const syntaxFiles = check.syntaxCheckFiles || [];
    const totalCount = syntaxFiles.length + check.files.length;
    for (const file of syntaxFiles) {
      const syn = spawnSync(process.execPath, ['--check', file], { cwd, encoding: 'utf8', timeout: 30000 });
      if (syn.status !== 0) {
        return {
          id: check.id,
          kind: check.kind,
          files: [...syntaxFiles, ...check.files],
          status: 'failed',
          exitCode: syn.status ?? 1,
          durationMs: Date.now() - startedAt,
          testsTotal: totalCount,
          testsPassed: 0,
          testsFailed: 1,
          testsSkipped: 0,
          testsCancelled: 0,
          outputExcerpt: sanitizeText((syn.stdout || '') + '\n' + (syn.stderr || ''), [cwd]).slice(-2500),
        };
      }
    }
    const req = createRequire(join(cwd, 'package.json'));
    const tscBin = req.resolve('typescript/bin/tsc');
    const res = spawnSync(
      process.execPath,
      [tscBin, ...(check.tscArgs || []), ...check.files],
      { cwd, encoding: 'utf8', timeout: 60000 },
    );
    const durationMs = Date.now() - startedAt;
    const ok = res.status === 0;
    return {
      id: check.id,
      kind: check.kind,
      files: [...syntaxFiles, ...check.files],
      status: ok ? 'passed' : 'failed',
      exitCode: res.status ?? 1,
      durationMs,
      testsTotal: totalCount,
      testsPassed: ok ? totalCount : syntaxFiles.length,
      testsFailed: ok ? 0 : check.files.length,
      testsSkipped: 0,
      testsCancelled: 0,
      outputExcerpt: ok ? '' : sanitizeText((res.stdout || '') + '\n' + (res.stderr || ''), [cwd]).slice(-2500),
    };
  }

  if (check.kind === 'node-check') {
    let passedCount = 0;
    for (const file of check.files) {
      const syn = spawnSync(process.execPath, ['--check', file], { cwd, encoding: 'utf8', timeout: 30000 });
      if (syn.status !== 0) {
        return {
          id: check.id,
          kind: check.kind,
          files: check.files,
          status: 'failed',
          exitCode: syn.status ?? 1,
          durationMs: Date.now() - startedAt,
          testsTotal: check.files.length,
          testsPassed: passedCount,
          testsFailed: check.files.length - passedCount,
          testsSkipped: 0,
          testsCancelled: 0,
          outputExcerpt: sanitizeText((syn.stdout || '') + '\n' + (syn.stderr || ''), [cwd]).slice(-2500),
        };
      }
      passedCount += 1;
    }
    return {
      id: check.id,
      kind: check.kind,
      files: check.files,
      status: 'passed',
      exitCode: 0,
      durationMs: Date.now() - startedAt,
      testsTotal: check.files.length,
      testsPassed: passedCount,
      testsFailed: 0,
      testsSkipped: 0,
      testsCancelled: 0,
      outputExcerpt: '',
    };
  }

  if (check.kind === 'perf-runner') {
    const childEnv = { ...process.env };
    delete childEnv.NODE_TEST_CONTEXT;
    const timeoutMs = Number.isSafeInteger(check.timeoutMs) && check.timeoutMs > 0 ? check.timeoutMs : 180000;
    const tempDir = outDir ? null : mkdtempSync(join(tmpdir(), 'union-ci-perf-'));
    const perfOut = outDir
      ? join(outDir, `perf-benchmark-${platform}.json`)
      : join(tempDir, 'perf-benchmark.json');
    const perfMd = outDir
      ? join(outDir, `perf-summary-${platform}.md`)
      : join(tempDir, 'perf-summary.md');
    try {
      if (outDir) mkdirSync(outDir, { recursive: true });
      const baselineSha = childEnv.UNION_PERF_BASELINE_SHA;
      const paired = Boolean(baselineSha || childEnv.UNION_PERF_BASELINE_ROOT);
      const res = spawnSync(
        process.execPath,
        [check.files[0], '--sha', sha, '--out', perfOut, '--markdown-out', perfMd, '--json', ...(paired ? ['--require-baseline'] : [])],
        { cwd, env: childEnv, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      );
      const durationMs = Date.now() - startedAt;
      let parsed = null;
      try {
        const file = JSON.parse(readFileSync(perfOut, 'utf8'));
        const stdout = JSON.parse(res.stdout);
        if (file.reportSha256 === computeReportDigest(file) && file.reportSha256 === computeReportDigest(stdout)) {
          parsed = file;
        }
      } catch {
        parsed = null;
      }
      const scenariosCount = parsed?.scenarios ? Object.keys(parsed.scenarios).length : 0;
      const baseline = parsed?.baselineReport;
      const valid = parsed?.commitSha === sha && parsed.platform === platform && scenariosCount > 0;
      const validPair = !paired || (baselineSha && childEnv.UNION_PERF_BASELINE_ROOT &&
        parsed?.baselineSha === baselineSha && baseline?.commitSha === baselineSha &&
        baseline.platform === platform && baseline.reportSha256 === computeReportDigest(baseline));
      const rendered = childEnv.UNION_PERF_REQUIRE_BROWSER !== '1' || [baseline, parsed].every(
        sample => sample?.scenarios?.['workbench-startup']?.browserRender?.status === 'passed',
      );
      const unjudged = valid && validPair && parsed.verdict === 'unjudged' && parsed.baselineStatus === 'unjudged' &&
        (paired ? res.status === 1 && parsed.passed === false : res.status === 0 && parsed.passed === null);
      const ok = res.status === 0 && valid && validPair && rendered && parsed.passed === true &&
        parsed.verdict === 'passed' && parsed.baselineStatus === 'established';
      const diagnostic = !valid ? res.error?.message || res.stderr || 'Missing or invalid benchmark evidence'
        : !validPair ? 'Missing or invalid paired baseline evidence'
        : unjudged ? parsed.baselineReason || 'No comparable baseline'
        : !rendered ? 'Missing Chromium render for baseline or candidate'
        : parsed.comparison?.regressions?.length ? JSON.stringify(parsed.comparison.regressions)
        : res.stderr || 'Invalid performance verdict';
      return {
        id: check.id,
        kind: check.kind,
        files: check.files,
        status: ok ? 'passed' : unjudged ? 'unjudged' : 'failed',
        exitCode: ok || unjudged ? res.status : (res.status || 1),
        durationMs,
        testsTotal: scenariosCount || 1,
        testsPassed: ok ? (scenariosCount || 1) : 0,
        testsFailed: ok || unjudged ? 0 : 1,
        testsSkipped: 0,
        testsCancelled: 0,
        baselineStatus: parsed?.baselineStatus || 'unknown',
        baselineSha: parsed?.baselineSha || null,
        baselineReportSha256: baseline?.reportSha256 || null,
        verdict: ok ? 'passed' : unjudged ? 'unjudged' : 'failed',
        perfReportSha256: parsed?.reportSha256 || null,
        outputExcerpt: ok ? '' : sanitizeText(diagnostic, [cwd, childEnv.UNION_PERF_BASELINE_ROOT]).slice(-2500),
      };
    } finally {
      if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    }
  }

  if (check.kind === 'security-runner') {
    const childEnv = { ...process.env };
    delete childEnv.NODE_TEST_CONTEXT;
    const timeoutMs = Number.isSafeInteger(check.timeoutMs) && check.timeoutMs > 0 ? check.timeoutMs : 180000;
    const tempDir = mkdtempSync(join(tmpdir(), 'union-ci-sec-'));
    try {
      const res = spawnSync(
        process.execPath,
        [check.files[0], '--platform', platform, '--sha', sha, '--out', tempDir, '--json'],
        { cwd, env: childEnv, encoding: 'utf8', timeout: timeoutMs },
      );
      const durationMs = Date.now() - startedAt;
      let parsed = null;
      try {
        if (res.stdout && res.stdout.trim()) parsed = JSON.parse(res.stdout.trim());
      } catch {
        parsed = null;
      }
      if (outDir && parsed) {
        mkdirSync(outDir, { recursive: true });
        writeFileSync(join(outDir, `security-audit-${platform}.json`), JSON.stringify(parsed, null, 2) + '\n', 'utf8');
        const srcMd = join(tempDir, 'security-summary.md');
        if (existsSync(srcMd)) {
          copyFileSync(srcMd, join(outDir, `security-summary-${platform}.md`));
        }
      }
      const total = parsed?.summary?.testsTotal ?? 0;
      const passedCount = parsed?.summary?.testsPassed ?? 0;
      const failedCount = parsed?.summary?.testsFailed ?? 0;
      const zeroLeaks = parsed?.canaryVerification?.verified === true && parsed?.canaryVerification?.unredactedOccurrences === 0;
      const ok = res.status === 0 && parsed?.passed === true && zeroLeaks && total > 0 && failedCount === 0;
      const combined = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
      return {
        id: check.id,
        kind: check.kind,
        files: check.files,
        status: ok ? 'passed' : 'failed',
        exitCode: res.status ?? 1,
        durationMs,
        testsTotal: total || 1,
        testsPassed: ok ? passedCount : passedCount,
        testsFailed: ok ? 0 : Math.max(1, failedCount),
        testsSkipped: 0,
        testsCancelled: 0,
        securityReportSha256: parsed?.reportSha256 || null,
        canaryZeroLeaks: zeroLeaks,
        outputExcerpt: ok ? '' : sanitizeText(combined, [cwd]).slice(-2500),
      };
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }

  throw new Error(`Unsupported check kind "${check.kind}" for check "${check.id}"`);
}

function runLeafGroup({ manifest, groupId, platform, sha, outDir, build, cwd, logUrl: explicitLogUrl, runner: explicitRunner }) {
  const groupDef = manifest.groups[groupId];
  const platDef = manifest.platforms[platform] || {};
  const hostPlatform = detectCurrentPlatform();
  const osName = platDef.os || process.platform;
  const arch = platDef.arch || process.arch;
  const runner = resolveRunnerName(manifest, platform, explicitRunner);
  const logUrl = resolveLogUrl({ explicitLogUrl, groupSlug: groupDef.slug, platform, sha, cwd });
  const startedIso = new Date().toISOString();
  const t0 = Date.now();

  let reportBase;

  if (groupDef.status === 'pending') {
    const durationMs = Date.now() - t0;
    reportBase = {
      schemaVersion: 1,
      group: groupDef.id,
      groupSlug: groupDef.slug,
      platform,
      os: osName,
      arch,
      runner,
      hostPlatform,
      commitSha: sha,
      status: 'pending',
      passed: false,
      runCount: 1,
      checksTotal: 0,
      testsTotal: 0,
      failedTests: 0,
      skippedTests: 0,
      logUrl,
      artifactDigests: collectCandidateArtifactDigests(cwd, []),
      failingChecks: [],
      releasePolicy: {
        canPublishRelease: false,
        autoPublishBlocked: true,
      },
      trackingIssue: groupDef.trackingIssue,
      pendingReason: groupDef.pendingReason,
      startedAt: startedIso,
      finishedAt: new Date().toISOString(),
      durationMs,
      summary: {
        checksTotal: 0,
        checksPassed: 0,
        checksFailed: 0,
        checksNotApplicable: 0,
        testsTotal: 0,
        testsPassed: 0,
        testsFailed: 0,
        testsSkipped: 0,
      },
      checks: [],
      notApplicable: [],
    };
  } else {
    const checks = [];
    const notApplicable = [];

    if (build && Array.isArray(groupDef.buildFilters) && groupDef.buildFilters.length > 0) {
      checks.push(runWorkspaceBuild(groupDef.buildFilters, cwd));
    }

    for (const checkDef of groupDef.checks || []) {
      const allowedPlatforms = checkDef.platforms || Object.keys(manifest.platforms);
      if (!allowedPlatforms.includes(platform)) {
        notApplicable.push({
          id: checkDef.id,
          files: checkDef.files,
          platform,
          status: 'not_applicable',
          reason:
            checkDef.notApplicableReasons?.[platform] ||
            `Check ${checkDef.id} is restricted to platforms [${allowedPlatforms.join(', ')}] and is not applicable on ${platform}`,
        });
        continue;
      }
      checks.push(runCheck(checkDef, cwd, { platform, sha, outDir }));
    }

    const checksPassed = checks.filter(c => c.status === 'passed').length;
    const checksUnjudged = checks.filter(c => c.status === 'unjudged').length;
    const checksFailed = checks.length - checksPassed - checksUnjudged;
    const testsTotal = checks.reduce((sum, c) => sum + (c.testsTotal || 0), 0);
    const testsPassed = checks.reduce((sum, c) => sum + (c.testsPassed || 0), 0);
    const testsFailed = checks.reduce((sum, c) => sum + (c.testsFailed || 0), 0);
    const testsSkipped = checks.reduce((sum, c) => sum + (c.testsSkipped || 0), 0);
    const failingChecks = checks
      .filter(c => c.status !== 'passed')
      .map(c => ({
        checkId: c.id,
        kind: c.kind,
        status: c.status,
        exitCode: c.exitCode ?? 1,
        failedTests: c.testsFailed ?? 0,
        skippedTests: c.testsSkipped ?? 0,
        cancelledTests: c.testsCancelled ?? 0,
        diagnostic: c.outputExcerpt || `${c.id} finished with status "${c.status}" (exit=${c.exitCode ?? 1})`,
      }));

    const clean = checksFailed === 0 && testsFailed === 0 && testsSkipped === 0;
    const passed = clean && checksPassed > 0 && checksUnjudged === 0;
    const durationMs = Date.now() - t0;

    reportBase = {
      schemaVersion: 1,
      group: groupDef.id,
      groupSlug: groupDef.slug,
      platform,
      os: osName,
      arch,
      runner,
      hostPlatform,
      commitSha: sha,
      status: passed ? 'passed' : clean && checksUnjudged ? 'unjudged' : 'failed',
      passed,
      runCount: 1,
      checksTotal: checks.length,
      testsTotal,
      failedTests: testsFailed,
      skippedTests: testsSkipped,
      logUrl,
      artifactDigests: collectCandidateArtifactDigests(cwd, checks),
      failingChecks,
      releasePolicy: {
        canPublishRelease: false,
        autoPublishBlocked: true,
      },
      trackingIssue: groupDef.trackingIssue,
      startedAt: startedIso,
      finishedAt: new Date().toISOString(),
      durationMs,
      summary: {
        checksTotal: checks.length,
        checksPassed,
        checksFailed,
        checksUnjudged,
        checksNotApplicable: notApplicable.length,
        testsTotal,
        testsPassed,
        testsFailed,
        testsSkipped,
      },
      checks,
      notApplicable,
    };
  }

  const report = {
    ...reportBase,
    reportSha256: computeReportDigest(reportBase),
  };

  let reportPath = null;
  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    reportPath = join(outDir, `report-${groupDef.slug}-${platform}.json`);
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }

  return { report, reportPath };
}

export function runGroup(options) {
  const manifest = options.manifest ?? loadManifest(options.manifestPath || DEFAULT_MANIFEST_PATH);
  const groupKey = options.group;
  if (!groupKey || !Object.hasOwn(manifest.groups, groupKey)) {
    const allowed = Object.keys(manifest.groups).join(', ');
    throw new Error(`Unknown group "${groupKey}". Allowed groups: ${allowed}`);
  }

  const platform = options.platform || detectCurrentPlatform();
  if (!Object.hasOwn(manifest.platforms, platform)) {
    const allowed = Object.keys(manifest.platforms).join(', ');
    throw new Error(`Unknown platform "${platform}". Allowed platforms: ${allowed}`);
  }

  const cwd = options.cwd || defaultRepoRoot;
  const sha = resolveCommitSha(cwd, options.sha);
  const groupDef = manifest.groups[groupKey];
  const leafIds = groupDef.kind === 'composite' ? [...groupDef.members] : [groupDef.id];

  const reports = [];
  const reportPaths = [];
  for (const leafId of leafIds) {
    const { report, reportPath } = runLeafGroup({
      manifest,
      groupId: leafId,
      platform,
      sha,
      outDir: options.outDir,
      build: Boolean(options.build),
      cwd,
      logUrl: options.logUrl,
      runner: options.runner,
    });
    reports.push(report);
    if (reportPath) reportPaths.push(reportPath);
  }

  const hasFailed = reports.some(r => r.status === 'failed');
  const hasPending = reports.some(r => r.status === 'pending');
  const hasUnjudged = reports.some(r => r.status === 'unjudged');
  const ok = !hasFailed && !hasUnjudged && (!options.failOnPending || !hasPending);

  return { ok, hasFailed, hasPending, hasUnjudged, reports, reportPaths };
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
      case '--group':
        opts.group = next();
        break;
      case '--platform':
        opts.platform = next();
        break;
      case '--sha':
        opts.sha = next();
        break;
      case '--out':
        opts.outDir = resolve(next());
        break;
      case '--manifest':
        opts.manifestPath = resolve(next());
        break;
      case '--cwd':
        opts.cwd = resolve(next());
        break;
      case '--log-url':
        opts.logUrl = next();
        break;
      case '--runner':
        opts.runner = next();
        break;
      case '--build':
        opts.build = true;
        break;
      case '--fail-on-pending':
        opts.failOnPending = true;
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
    if (!opts.group) throw new Error('--group is required');
    const result = runGroup(opts);
    for (const r of result.reports) {
      const s = r.summary;
      if (r.status === 'pending') {
        process.stdout.write(
          `[PENDING] ${r.group} (${r.platform}) #${r.trackingIssue}: ${r.pendingReason} sha256=${r.reportSha256.slice(0, 12)}\n`,
        );
      } else {
        process.stdout.write(
          `[${r.status.toUpperCase()}] ${r.group} (${r.platform}) checks=${s.checksPassed}/${s.checksTotal} (na=${s.checksNotApplicable}) tests=${s.testsPassed}/${s.testsTotal} failed=${s.testsFailed} skipped=${s.testsSkipped} duration=${r.durationMs}ms sha256=${r.reportSha256.slice(0, 12)}\n`,
        );
        for (const c of r.checks.filter(x => x.status !== 'passed')) {
          if (c.status === 'unjudged') {
            process.stdout.write(`  UNJUDGED ${c.id}: ${c.outputExcerpt}\n`);
            continue;
          }
          process.stderr.write(`  FAILED check ${c.id} (exit=${c.exitCode}):\n${c.outputExcerpt}\n`);
        }
      }
    }
    if (result.hasFailed || (result.hasUnjudged && process.env.UNION_PERF_BASELINE_SHA)) process.exitCode = 1;
    else if (opts.failOnPending && result.hasPending) process.exitCode = 2;
  } catch (error) {
    process.stderr.write(`run-group error: ${error.message}\n`);
    process.exitCode = 1;
  }
}
