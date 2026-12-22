import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ALL_SCENARIO_IDS,
  BENCHMARK_SPEC_VERSION,
  DEFAULT_BASELINES_PATH,
  baselinesFromMeasurement,
  compareWithBaseline,
  computePerfReportDigest,
  computeStats,
  detectPerfPlatform,
  loadBaselines,
  renderPerfMarkdown,
  runPerfSuite,
  sanitizePerfText,
} from './run-perf.mjs';

const perfDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(perfDir, '..', '..', '..');
const runPerfCli = join(perfDir, 'run-perf.mjs');
const cliEnv = { ...process.env };
delete cliEnv.UNION_PERF_BASELINE_ROOT;
delete cliEnv.UNION_PERF_BASELINE_SHA;
delete cliEnv.UNION_PERF_REQUIRE_BROWSER;
const hardwareProfile = {
  cpuCount: os.cpus().length,
  totalMemMb: Math.round(os.totalmem() / (1024 * 1024)),
  cpuModel: os.cpus()[0]?.model,
};

function makeTempDir(t, prefix = 'union-perf-test-') {
  const dir = mkdtempSync(join(os.tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeTempBaselinesForCurrentPlatform(dir, overrides = {}) {
  const platform = detectPerfPlatform();
  const base = {
    schemaVersion: 1,
    benchmarkSpecVersion: BENCHMARK_SPEC_VERSION,
    rerunPolicy: { maxRerunsOnBreach: 1, aggregation: 'median' },
    platforms: {
      [platform]: {
        platform,
        os: process.platform,
        arch: process.arch,
        status: 'established',
        hardwareProfile,
        nodeVersion: process.version,
        measuredAt: '2026-12-22T00:00:00.000Z',
        metrics: {
          'unidataengine-throughput': {
            queryP95Ms: {
              baseline: 5.0,
              unit: 'ms',
              direction: 'lower_is_better',
              maxRegressionPct: 50,
              minAbsoluteDelta: 20,
            },
            queryThroughputOpsPerSec: {
              baseline: 2000,
              unit: 'ops/s',
              direction: 'higher_is_better',
              maxRegressionPct: 50,
              minAbsoluteDelta: 100,
            },
          },
          'single-host-lazy-load': {
            toggleHeapDeltaBytes: {
              baseline: 0,
              unit: 'bytes',
              direction: 'lower_is_better',
              maxRegressionPct: 100,
              minAbsoluteDelta: 32 * 1024 * 1024,
            },
          },
        },
        ...overrides,
      },
      'other-os-x64': {
        platform: 'other-os-x64',
        os: 'other',
        arch: 'x64',
        status: 'established',
        metrics: {},
      },
    },
  };
  const filePath = join(dir, 'baselines.json');
  writeFileSync(filePath, JSON.stringify(base, null, 2));
  return { filePath, base };
}

test('computeStats calculates accurate quantiles, mean, stddev, variance, and CV', () => {
  const stats = computeStats([10, 20, 30, 40, 50]);
  assert.equal(stats.samples, 5);
  assert.equal(stats.min, 10);
  assert.equal(stats.max, 50);
  assert.equal(stats.mean, 30);
  assert.equal(stats.p50, 30);
  assert.equal(stats.median, 30);
  assert.equal(stats.p95, 48);
  assert.equal(stats.p99, 49.6);
  assert.equal(stats.variance, 200);
  assert.equal(stats.stddev, 14.142);
  assert.equal(stats.cv, 0.4714);
});

test('baselines.json strictly separates macos-arm64, linux-x64, and windows-x64', () => {
  const baselines = loadBaselines(DEFAULT_BASELINES_PATH);
  assert.equal(baselines.schemaVersion, 1);
  assert.equal(baselines.benchmarkSpecVersion, BENCHMARK_SPEC_VERSION);
  assert.deepEqual(Object.keys(baselines.platforms).sort(), ['linux-x64', 'macos-arm64', 'windows-x64']);
  assert.equal(baselines.platforms['macos-arm64'].status, 'established');
  assert.equal(baselines.platforms['macos-arm64'].arch, 'arm64');
  assert.equal(baselines.platforms['linux-x64'].status, 'unestablished');
  assert.equal(baselines.platforms['windows-x64'].status, 'unestablished');
});

test('same OS with a different or incomplete profile records only an unjudged trend', async () => {
  const baselines = loadBaselines();
  const platform = 'macos-arm64';
  const baseline = baselines.platforms[platform];
  const report = {
    platform,
    os: 'darwin',
    arch: 'arm64',
    benchmarkSpecVersion: BENCHMARK_SPEC_VERSION,
    hardwareProfile: baseline.hardwareProfile,
    nodeVersion: baseline.nodeVersion,
    scenarios: {
      'uniflowengine-throughput': {
        metrics: Object.fromEntries(Object.keys(baseline.metrics['uniflowengine-throughput']).map(key => [key, 10])),
      },
    },
  };
  // A sustained throughput drop must still fail when the profiles match.
  const matched = await compareWithBaseline({ report, baselines });
  assert.equal(matched.verdict, 'failed');
  assert.ok(matched.regressions.some(r => r.metric === 'submitThroughputOpsPerSec'));

  for (const [difference, change] of [
    ['cpuCount', { hardwareProfile: { ...report.hardwareProfile, cpuCount: 3 } }],
    ['totalMemMb', { hardwareProfile: { ...report.hardwareProfile, totalMemMb: 7168 } }],
    ['nodeVersion', { nodeVersion: 'v24.24.0' }],
    ['cpuCount', { hardwareProfile: undefined }],
    ['benchmarkSpecVersion', { benchmarkSpecVersion: 2 }],
  ]) {
    const comparison = await compareWithBaseline({
      report: { ...report, ...change },
      baselines,
      rerunScenario: () => assert.fail('Incomparable results must never trigger reruns'),
    });
    assert.equal(comparison.verdict, 'unjudged', difference);
    assert.equal(comparison.passed, null);
    assert.equal(comparison.baselineStatus, 'unjudged');
    assert.equal(comparison.regressions.length, 0);
    assert.equal(comparison.comparisons.length, 6);
    assert.ok(comparison.comparisons.every(c => c.baselineValue === null && c.delta === null));
    assert.match(comparison.baselineReason, new RegExp(difference));
    assert.match(renderPerfMarkdown({ ...report, comparison }), new RegExp(difference));
  }
});

test('missing metric coverage cannot turn an established profile into a pass', async (t) => {
  const { base: baselines } = makeTempBaselinesForCurrentPlatform(makeTempDir(t));
  const report = {
    platform: detectPerfPlatform(), os: process.platform, arch: process.arch,
    nodeVersion: process.version, hardwareProfile, benchmarkSpecVersion: BENCHMARK_SPEC_VERSION,
    scenarios: { 'unidataengine-throughput': { metrics: { queryP95Ms: 5 } } },
  };
  const comparison = await compareWithBaseline({ report, baselines });
  assert.equal(comparison.verdict, 'unjudged');
  assert.match(comparison.baselineReason, /queryThroughputOpsPerSec/);
});

test('missing or malformed thresholds cannot silently select permissive defaults', async (t) => {
  const { base } = makeTempBaselinesForCurrentPlatform(makeTempDir(t));
  const report = {
    platform: detectPerfPlatform(), os: process.platform, arch: process.arch,
    nodeVersion: process.version, hardwareProfile, benchmarkSpecVersion: BENCHMARK_SPEC_VERSION,
    scenarios: { 'single-host-lazy-load': { metrics: { toggleHeapDeltaBytes: 0 } } },
  };
  for (const malformed of [{ maxRegressionPct: undefined }, { minAbsoluteDelta: -5 }, { direction: 'up' }]) {
    const baselines = structuredClone(base);
    Object.assign(baselines.platforms[report.platform].metrics['single-host-lazy-load'].toggleHeapDeltaBytes, malformed);
    const comparison = await compareWithBaseline({ report, baselines });
    assert.equal(comparison.verdict, 'unjudged');
    assert.match(comparison.baselineReason, /threshold.*toggleHeapDeltaBytes/i);
  }
});

test('same-run measurements supply the native values, preserve the reviewed gates and detect configuration drift', async () => {
  const policy = loadBaselines();
  const id = 'uniflowengine-throughput';
  const sample = {
    platform: 'linux-x64', os: 'linux', arch: 'x64',
    benchmarkSpecVersion: BENCHMARK_SPEC_VERSION,
    nodeVersion: 'v24.24.0', hardwareProfile: { cpuCount: 3, totalMemMb: 7168, cpuModel: 'sample' },
    commitSha: 'a'.repeat(40), finishedAt: '2026-12-22T00:00:00.000Z',
    scenarios: {
      [id]: {
        config: { warmup: 4, samples: 24, concurrency: 4, runSamples: 8 },
        metrics: { submitThroughputOpsPerSec: 150, pollThroughputOpsPerSec: 450, submitP95Ms: 5,
          pollP95Ms: 2, runP95Ms: 6, rssDeltaBytes: -1024 },
      },
    },
  };
  const baselines = baselinesFromMeasurement(sample, policy);
  assert.deepEqual(policy, loadBaselines(), 'Measurements must not rewrite policy');
  const report = structuredClone(sample);
  report.commitSha = 'b'.repeat(40);
  const comparison = await compareWithBaseline({ report, baselines });
  assert.equal(comparison.verdict, 'passed');
  const submit = comparison.comparisons.find(row => row.metric === 'submitThroughputOpsPerSec');
  assert.equal(submit.baselineValue, 150);
  assert.equal(submit.maxRegressionPct, 85);
  assert.equal(submit.minAbsoluteDelta, 100);
  report.scenarios[id].metrics.submitThroughputOpsPerSec = 10;
  const regression = await compareWithBaseline({ report, baselines });
  assert.equal(regression.verdict, 'failed');
  assert.equal(regression.regressions[0].metric, 'submitThroughputOpsPerSec');
  report.scenarios[id].config.concurrency = 3;
  assert.equal((await compareWithBaseline({ report, baselines })).verdict, 'unjudged');
  report.scenarios[id].config.concurrency = 4;
  report.hardwareProfile.cpuModel = 'another model';
  assert.match((await compareWithBaseline({ report, baselines })).baselineReason, /cpuModel/);
  sample.scenarios[id].metrics.unknownMetric = 99;
  assert.throws(() => baselinesFromMeasurement(sample, policy), /unknownMetric/);
});

test('paired comparison rejects different browser coverage in either direction', async () => {
  const sample = {
    platform: 'windows-x64', os: 'win32', arch: 'x64',
    benchmarkSpecVersion: BENCHMARK_SPEC_VERSION,
    nodeVersion: 'v24.24.0', hardwareProfile,
    scenarios: {
      'workbench-startup': {
        config: { samples: 10 },
        browserRender: { status: 'skipped' },
        metrics: { coldAdapterBootMs: 4, warmAdapterBootP95Ms: 1, rssDeltaBytes: 999 },
      },
    },
  };
  const rendered = structuredClone(sample);
  const wb = rendered.scenarios['workbench-startup'];
  wb.browserRender.status = 'passed';
  wb.metrics.browserColdBootMs = 120;
  wb.metrics.browserFirstViewRenderMs = 70;
  for (const [baselineReport, report] of [[sample, sample], [sample, rendered], [rendered, sample], [rendered, rendered]]) {
    const baselines = baselinesFromMeasurement(baselineReport, loadBaselines());
    const result = await compareWithBaseline({ report, baselines, baselineReport, requireBrowser: true });
    const complete = report === rendered && baselineReport === rendered;
    assert.equal(result.passed, complete);
    assert.equal(result.verdict, complete ? 'passed' : 'failed');
    if (!complete) assert.match(result.baselineReason, /Chromium.*skipped/);
  }
  for (const [baseline, report] of [[sample, rendered], [rendered, sample]]) {
    const baselines = baselinesFromMeasurement(baseline, loadBaselines());
    const result = await compareWithBaseline({ report, baselines });
    assert.equal(result.verdict, 'unjudged');
    assert.match(result.baselineReason, /browser/);
  }
});

test('required browser coverage fails in CLI exit, raw JSON and Markdown when absent', (t) => {
  const dir = makeTempDir(t);
  const { filePath } = makeTempBaselinesForCurrentPlatform(dir);
  const out = join(dir, 'raw.json');
  const md = join(dir, 'summary.md');
  const result = spawnSync(process.execPath, [
    runPerfCli, '--scenarios', 'single-host-lazy-load', '--baseline', filePath,
    '--out', out, '--markdown-out', md, '--json',
  ], { cwd: repoRoot, encoding: 'utf8', env: { ...cliEnv, UNION_PERF_REQUIRE_BROWSER: '1' } });
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(readFileSync(out, 'utf8'));
  assert.deepEqual(report, JSON.parse(result.stdout));
  assert.equal(report.reportSha256, computePerfReportDigest(report));
  assert.equal(report.passed, false);
  assert.equal(report.verdict, 'failed');
  assert.match(report.baselineReason, /Chromium.*baseline.*candidate/);
  const markdown = readFileSync(md, 'utf8');
  assert.match(markdown, /Verdict.*failed/);
  assert.ok(markdown.includes(report.baselineReason));
});

test('paired CLI rejects incomplete configuration and unverified reference SHA before sampling', () => {
  for (const sha of ['', '0'.repeat(40)]) {
    const res = spawnSync(process.execPath, [runPerfCli, '--scenarios', 'single-host-lazy-load'], {
      cwd: repoRoot, encoding: 'utf8',
      env: { ...cliEnv, UNION_PERF_BASELINE_ROOT: repoRoot, UNION_PERF_BASELINE_SHA: sha },
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /BASELINE_SHA_MISMATCH/);
  }
});

test('paired runs reject tracked baseline changes before sampling, while allowing local candidate edits', async (t) => {
  function checkout(name) {
    const root = makeTempDir(t);
    const git = (...args) => {
      const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    git('init', '--quiet');
    const file = join(root, 'sample.txt');
    writeFileSync(file, name);
    git('add', 'sample.txt');
    git('-c', 'user.name=Perf Test', '-c', 'user.email=perf@example.invalid',
      '-c', 'core.hooksPath=.git/no-hooks', 'commit', '--quiet', '--no-gpg-sign', '-m', name);
    return { root, file, git, sha: git('rev-parse', 'HEAD') };
  }
  const baseline = checkout('reference');
  const candidate = checkout('candidate');
  const run = () => runPerfSuite({
    baselineRoot: baseline.root, baselineSha: baseline.sha,
    repoRoot: candidate.root, sha: candidate.sha,
  });
  writeFileSync(candidate.file, 'local debugging');
  // These minimal repos intentionally have no threshold policy, so a clean
  // reference reaches policy loading without starting any benchmarks.
  await assert.rejects(run, /Cannot load threshold policy/);
  writeFileSync(baseline.file, 'modified after checkout');
  await assert.rejects(run, /BASELINE_DIRTY/);
  baseline.git('add', 'sample.txt');
  await assert.rejects(run, /BASELINE_DIRTY/);
});

test('confirmed updates still reject synthetic and partial baselines', async (t) => {
  const { filePath: baselinesPath } = makeTempBaselinesForCurrentPlatform(makeTempDir(t));
  const before = readFileSync(baselinesPath, 'utf8');
  for (const injectSlowdown of [undefined, 'single-host-lazy-load.toggleCycleP95Ms=350']) {
    await assert.rejects(() => runPerfSuite({
      repoRoot, baselinesPath, updateBaseline: true, confirmBaselineUpdate: true,
      scenarios: ['single-host-lazy-load'], injectSlowdown,
    }), /partial|synthetic/);
    assert.equal(readFileSync(baselinesPath, 'utf8'), before);
  }
});

test('report paths cannot silently overwrite a baseline', async (t) => {
  const { filePath: baselinesPath } = makeTempBaselinesForCurrentPlatform(makeTempDir(t));
  const before = readFileSync(baselinesPath, 'utf8');
  for (const target of ['outPath', 'markdownOutPath']) {
    await assert.rejects(() => runPerfSuite({
      repoRoot, baselinesPath, [target]: baselinesPath, scenarios: ['single-host-lazy-load'],
    }), /overwrite/);
    assert.equal(readFileSync(baselinesPath, 'utf8'), before);
  }
});

test('live full 5-scenario performance suite produces structured JSON, SHA-256, and trend diff', { timeout: 120000 }, async (t) => {
  const dir = makeTempDir(t, 'union-perf-full-');
  const outPath = join(dir, 'perf-report.json');
  const mdPath = join(dir, 'perf-summary.md');

  const report = await runPerfSuite({
    repoRoot,
    outPath,
    markdownOutPath: mdPath,
    skipBrowser: false,
  });

  assert.equal(report.schemaVersion, 1);
  assert.equal(report.benchmarkSpecVersion, BENCHMARK_SPEC_VERSION);
  assert.equal(report.group, 'performance');
  assert.equal(report.trackingIssue, 119);
  assert.equal(report.reviewIssue, 117);
  assert.equal(report.platform, detectPerfPlatform());
  assert.equal(report.reportSha256, computePerfReportDigest(report));
  assert.deepEqual(Object.keys(report.scenarios), ALL_SCENARIO_IDS);

  // Verify cold vs warm, quantiles, concurrency, and memory fields on every scenario
  const gw = report.scenarios['unigateway-startup'];
  assert.ok(gw.coldStartMs > 0);
  assert.ok(gw.warmStartMs > 0);
  assert.ok(gw.dualEngineReadyMs > 0);
  assert.equal(gw.healthLatencyStats.samples, 20);
  assert.equal(gw.config.concurrency, 4);
  assert.ok(gw.healthLatencyStats.p95 >= gw.healthLatencyStats.p50);
  assert.ok(typeof gw.memory.rssDeltaBytes === 'number');

  const data = report.scenarios['unidataengine-throughput'];
  assert.ok(data.writeThroughputOpsPerSec > 0);
  assert.ok(data.queryThroughputOpsPerSec > 0);
  assert.equal(data.queryStats.samples, 30);
  assert.equal(data.reopenStats.samples, 10);

  const flow = report.scenarios['uniflowengine-throughput'];
  assert.ok(flow.submitThroughputOpsPerSec > 0);
  assert.ok(flow.pollThroughputOpsPerSec > 0);
  assert.equal(flow.submitStats.samples, 24);
  assert.equal(flow.runStats.samples, 8);

  const wb = report.scenarios['workbench-startup'];
  assert.ok(wb.coldAdapterBootMs > 0);
  assert.equal(wb.config.registeredEntries, 18);
  assert.equal(wb.warmAdapterBootStats.samples, 10);
  assert.ok(['passed', 'skipped'].includes(wb.browserRender.status));

  const host = report.scenarios['single-host-lazy-load'];
  assert.equal(host.config.registeredModules, 18);
  assert.equal(host.config.eagerLoadedBeforeTrigger, 0);
  assert.equal(host.config.toggleCycles, 20);
  assert.ok(typeof host.toggleMemoryDelta.heapUsedDeltaBytes === 'number');

  // Verify persisted JSON & Markdown + zero leaked home paths
  const diskReport = JSON.parse(readFileSync(outPath, 'utf8'));
  assert.equal(diskReport.reportSha256, report.reportSha256);
  const md = readFileSync(mdPath, 'utf8');
  assert.match(md, /Union Performance Benchmark Report/);
  assert.match(md, /unigateway-startup/);
  assert.match(md, /single-host-lazy-load/);
  assert.equal(sanitizePerfText(JSON.stringify(diskReport)).includes(os.homedir()), false);

  // A live timing result is evidence. The separate perf-runner check gates regressions.
  if (report.baselineStatus === 'unjudged') {
    assert.equal(report.verdict, 'unjudged');
    assert.equal(report.passed, null);
    assert.ok(report.baselineReason);
  } else {
    assert.equal(report.baselineStatus, 'established');
    assert.ok(report.comparison.comparisons.length > 0);
    const regressed = report.comparison.regressions.length > 0;
    assert.equal(report.verdict, regressed ? 'failed' : 'passed');
    assert.equal(report.passed, !regressed);
  }
});

test('negative: synthetic slowdown fixture triggers regression alarm and exits non-zero', { timeout: 60000 }, (t) => {
  const dir = makeTempDir(t, 'union-perf-slow-');
  const { filePath: baselineFile } = makeTempBaselinesForCurrentPlatform(dir);
  const reportOut = join(dir, 'slow-report.json');

  const res = spawnSync(
    process.execPath,
    [
      runPerfCli,
      '--scenarios',
      'unidataengine-throughput',
      '--baseline',
      baselineFile,
      '--inject-slowdown',
      'unidataengine-throughput.queryP95Ms=350',
      '--out',
      reportOut,
    ],
    { cwd: repoRoot, env: cliEnv, encoding: 'utf8', timeout: 60000 },
  );

  assert.notEqual(res.status, 0, 'Synthetic slowdown MUST exit non-zero');
  const report = JSON.parse(readFileSync(reportOut, 'utf8'));
  assert.equal(report.passed, false);
  assert.equal(report.verdict, 'failed');
  assert.equal(report.baselineStatus, 'established');
  assert.equal(report.syntheticSlowdownInjected.scenarioId, 'unidataengine-throughput');
  assert.ok(report.comparison.regressions.some(r => r.code === 'REGRESSION_DETECTED' && r.metric === 'queryP95Ms'));
  assert.match(res.stdout, /REGRESSION_DETECTED/);
});

test('negative: cross-OS / cross-arch baseline comparison is rejected with BASELINE_OS_MISMATCH', async (t) => {
  const dir = makeTempDir(t, 'union-perf-os-mismatch-');
  const currentPlatform = detectPerfPlatform();
  const foreignPlatform = currentPlatform === 'linux-x64' ? 'macos-arm64' : 'linux-x64';
  const baselines = loadBaselines(DEFAULT_BASELINES_PATH);

  const syntheticReport = {
    platform: currentPlatform,
    os: process.platform,
    arch: process.arch,
    scenarios: {},
  };

  await assert.rejects(
    () =>
      compareWithBaseline({
        report: syntheticReport,
        baselines,
        baselinePlatform: foreignPlatform,
      }),
    err => err.code === 'BASELINE_OS_MISMATCH',
  );

  // Also test tampered baseline entry where entry.arch mismatches report.arch
  const badArchBaselines = structuredClone(baselines);
  badArchBaselines.platforms[currentPlatform] = {
    platform: currentPlatform,
    os: process.platform,
    arch: process.arch === 'arm64' ? 'x64' : 'arm64',
    status: 'established',
    metrics: {},
  };
  await assert.rejects(
    () => compareWithBaseline({ report: syntheticReport, baselines: badArchBaselines }),
    err => err.code === 'BASELINE_OS_MISMATCH',
  );

  // CLI check: --baseline-platform foreign exits non-zero with BASELINE_OS_MISMATCH
  const cli = spawnSync(
    process.execPath,
    [runPerfCli, '--scenarios', 'single-host-lazy-load', '--baseline-platform', foreignPlatform, '--out', join(dir, 'nope.json')],
    { cwd: repoRoot, env: cliEnv, encoding: 'utf8', timeout: 60000 },
  );
  assert.notEqual(cli.status, 0);
  assert.match(cli.stderr, /BASELINE_OS_MISMATCH/);
});

test('unestablished baseline records trend as unjudged, --require-baseline fails, and silent updates are blocked', { timeout: 60000 }, async (t) => {
  const dir = makeTempDir(t, 'union-perf-unest-');
  const currentPlatform = detectPerfPlatform();
  const unestBaselines = {
    schemaVersion: 1,
    benchmarkSpecVersion: BENCHMARK_SPEC_VERSION,
    rerunPolicy: { maxRerunsOnBreach: 1, aggregation: 'median' },
    platforms: {
      [currentPlatform]: {
        platform: currentPlatform,
        os: process.platform,
        arch: process.arch,
        status: 'unestablished',
        reason: 'Not yet measured',
        metrics: {},
      },
    },
  };
  const baselinePath = join(dir, 'baselines.json');
  const originalJson = JSON.stringify(unestBaselines, null, 2);
  writeFileSync(baselinePath, originalJson);

  // 1. Without --require-baseline -> unjudged, baseline file untouched
  const report = await runPerfSuite({
    repoRoot,
    scenarios: ['single-host-lazy-load'],
    baselinesPath: baselinePath,
    skipBrowser: true,
  });
  assert.equal(report.baselineStatus, 'unjudged');
  assert.equal(report.verdict, 'unjudged');
  assert.equal(report.passed, null);
  assert.equal(readFileSync(baselinePath, 'utf8'), originalJson, 'baselines.json must never be silently modified');

  // 2. With --require-baseline -> non-zero exit
  const strictCli = spawnSync(
    process.execPath,
    [runPerfCli, '--scenarios', 'single-host-lazy-load', '--baseline', baselinePath, '--require-baseline'],
    { cwd: repoRoot, env: cliEnv, encoding: 'utf8', timeout: 60000 },
  );
  assert.notEqual(strictCli.status, 0);

  // 3. --update-baseline without --confirm-baseline-update -> rejected, file untouched
  const silentUpdateCli = spawnSync(
    process.execPath,
    [runPerfCli, '--scenarios', 'single-host-lazy-load', '--baseline', baselinePath, '--update-baseline'],
    { cwd: repoRoot, env: cliEnv, encoding: 'utf8', timeout: 60000 },
  );
  assert.notEqual(silentUpdateCli.status, 0);
  assert.match(silentUpdateCli.stderr, /Refusing silent baseline update/);
  assert.equal(readFileSync(baselinePath, 'utf8'), originalJson);
});

test('rerun rule recovers transient spikes and catches confirmed slowdowns & memory leaks', async (t) => {
  const dir = makeTempDir(t, 'union-perf-rerun-');
  const { base: baselines } = makeTempBaselinesForCurrentPlatform(dir);
  const platform = detectPerfPlatform();

  const makeReport = (queryP95Ms, toggleHeapDeltaBytes = 0) => ({
    platform,
    os: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    hardwareProfile,
    benchmarkSpecVersion: BENCHMARK_SPEC_VERSION,
    scenarios: {
      'unidataengine-throughput': { metrics: { queryP95Ms, queryThroughputOpsPerSec: 2000 } },
      'single-host-lazy-load': { metrics: { toggleHeapDeltaBytes } },
    },
  });

  // The 30 ms spike and 6 ms rerun have median 18 ms, within 20 ms of the 5 ms baseline.
  let rerunCalls = 0;
  const recovered = await compareWithBaseline({
    report: makeReport(30),
    baselines,
    rerunScenario: async () => {
      rerunCalls += 1;
      return { metrics: { queryP95Ms: 6, queryThroughputOpsPerSec: 2000 } };
    },
  });
  assert.equal(rerunCalls, 1);
  assert.equal(recovered.passed, true);
  assert.equal(recovered.verdict, 'passed');
  assert.equal(recovered.flakyRecovered.length, 1);
  assert.equal(recovered.flakyRecovered[0].status, 'flaky_recovered');
  assert.deepEqual(recovered.flakyRecovered[0].candidateSamples, [30, 6]);
  assert.equal(recovered.flakyRecovered[0].candidateValue, 18);
  assert.equal(recovered.rerunScenarios['unidataengine-throughput'][0].metrics.queryP95Ms, 6);
  assert.match(renderPerfMarkdown({ comparison: recovered }), /median.*30, 6/);

  // Case B: Persistent slowdown (80ms initial, 90ms rerun) -> median(80, 90)=85ms -> REGRESSION_DETECTED
  const confirmed = await compareWithBaseline({
    report: makeReport(80),
    baselines,
    rerunScenario: async () => ({ metrics: { queryP95Ms: 90, queryThroughputOpsPerSec: 2000 } }),
  });
  assert.equal(confirmed.passed, false);
  assert.equal(confirmed.verdict, 'failed');
  assert.equal(confirmed.regressions.length, 1);
  assert.equal(confirmed.regressions[0].code, 'REGRESSION_DETECTED');
  assert.deepEqual(confirmed.regressions[0].candidateSamples, [80, 90]);
  assert.equal(confirmed.regressions[0].candidateValue, 85);
  await assert.rejects(() => compareWithBaseline({
    report: makeReport(80), baselines, rerunScenario: async () => ({ metrics: {} }),
  }), /rerun.*queryP95Ms/i);

  // Case C: Memory leak (+64MB toggleHeapDeltaBytes against baseline=0) -> caught even when baseline <= 0
  const memLeak = await compareWithBaseline({
    report: makeReport(5, 64 * 1024 * 1024),
    baselines,
    allowRerun: false,
  });
  assert.equal(memLeak.passed, false);
  assert.equal(memLeak.regressions[0].metric, 'toggleHeapDeltaBytes');
  assert.equal(memLeak.regressions[0].code, 'REGRESSION_DETECTED');
  assert.match(renderPerfMarkdown({ ...makeReport(5, 64 * 1024 * 1024), verdict: 'failed', baselineStatus: 'established', passed: false, commitSha: 'abc', reportSha256: 'def', nodeVersion: process.version, comparison: memLeak }), /REGRESSION_DETECTED/);
});
