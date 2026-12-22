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

  const baselines = loadBaselines(DEFAULT_BASELINES_PATH);
  if (baselines.platforms[report.platform]?.status === 'established') {
    assert.equal(report.baselineStatus, 'established');
    assert.equal(report.verdict, 'passed');
    assert.equal(report.passed, true);
  } else {
    assert.equal(report.baselineStatus, 'unjudged');
    assert.equal(report.verdict, 'unjudged');
    assert.equal(report.passed, true);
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
    { cwd: repoRoot, encoding: 'utf8', timeout: 60000 },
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
    { cwd: repoRoot, encoding: 'utf8', timeout: 60000 },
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
  assert.equal(report.passed, true);
  assert.equal(readFileSync(baselinePath, 'utf8'), originalJson, 'baselines.json must never be silently modified');

  // 2. With --require-baseline -> non-zero exit
  const strictCli = spawnSync(
    process.execPath,
    [runPerfCli, '--scenarios', 'single-host-lazy-load', '--baseline', baselinePath, '--require-baseline'],
    { cwd: repoRoot, encoding: 'utf8', timeout: 60000 },
  );
  assert.notEqual(strictCli.status, 0);

  // 3. --update-baseline without --confirm-baseline-update -> rejected, file untouched
  const silentUpdateCli = spawnSync(
    process.execPath,
    [runPerfCli, '--scenarios', 'single-host-lazy-load', '--baseline', baselinePath, '--update-baseline'],
    { cwd: repoRoot, encoding: 'utf8', timeout: 60000 },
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
    scenarios: {
      'unidataengine-throughput': { metrics: { queryP95Ms, queryThroughputOpsPerSec: 2000 } },
      'single-host-lazy-load': { metrics: { toggleHeapDeltaBytes } },
    },
  });

  // Case A: Initial spike (80ms vs 5ms), rerun recovers (6ms) -> median(80, 6)=43ms? Wait: make rerunCount=2 or baseline=50?
  // With maxRerunsOnBreach=1, aggregation='median', median([80, 6]) = 43 > 25, so let's verify recovery when threshold minAbsoluteDelta=50 or baseline=5:
  // If spike=30ms (30-5=25 > 20 and 500%>50%) and rerun=6ms, median([30, 6])=18ms (delta=13 <= 20) -> flaky_recovered!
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
