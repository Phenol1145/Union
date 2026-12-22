#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  computeReportDigest,
  detectCurrentPlatform,
  sanitizeText,
  sha256FileIfExists,
} from './run-group.mjs';
import { DEFAULT_MANIFEST_PATH, loadManifest, selectGroups } from './select-groups.mjs';
import { renderSummaryMarkdown, validatePlan, validateReportChecksAndSummary, verifyReports } from './summarize.mjs';
import {
  LOCKED_COMMIT,
  computePayloadSha256,
  extractInventory,
  verifyInventory,
} from '../platform/single-host/inventory.mjs';
import { packSplitRelease } from '../platform/split-packages/pack-split.mjs';
import { verifySplitRelease } from '../platform/split-packages/verify-split.mjs';

const ciDir = dirname(fileURLToPath(import.meta.url));
const defaultRepoRoot = resolve(ciDir, '..', '..');
const DEFAULT_CI_WORKFLOW_URL = 'https://github.com/Phenol1145/Union/actions/workflows/ci-groups.yml';

function sha256Text(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function walkReportFiles(dir) {
  if (!dir || !existsSync(dir)) return [];
  const results = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) results.push(...walkReportFiles(full));
    else if (st.isFile() && /^report-.*\.json$/.test(name)) results.push(full);
  }
  return results;
}

function findMatchingEvidenceFiles(dirs, prefix) {
  const found = [];
  for (const dir of dirs) {
    if (!dir || !existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const st = statSync(full);
      if (st.isDirectory()) {
        found.push(...findMatchingEvidenceFiles([full], prefix));
      } else if (st.isFile() && name.startsWith(prefix) && name.endsWith('.json')) {
        found.push(full);
      }
    }
  }
  return found;
}

function verifyEvidenceHash(payload) {
  if (!payload || typeof payload !== 'object' || !payload.evidenceSha256) return false;
  const clone = { ...payload };
  delete clone.evidenceSha256;
  const canonical = JSON.stringify(clone, null, 2);
  const digest = createHash('sha256').update(canonical, 'utf8').digest('hex');
  return digest === payload.evidenceSha256;
}

function verifySha256SumsFile(sumsPath, baseDir, cwd = defaultRepoRoot) {
  const safePath = sanitizeText(sumsPath, [cwd]);
  if (!existsSync(sumsPath)) {
    return { status: 'missing', passed: false, reason: `Missing SHA256SUMS at ${safePath}` };
  }
  const lines = readFileSync(sumsPath, 'utf8')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return { status: 'failed', passed: false, reason: `Empty SHA256SUMS at ${safePath}` };
  }
  let verifiedFiles = 0;
  for (const line of lines) {
    const m = /^([0-9a-f]{64})\s{2}(.+)$/.exec(line);
    if (!m) {
      return { status: 'failed', passed: false, reason: `Malformed SHA256SUMS line: ${line}` };
    }
    const [, expectedDigest, relPath] = m;
    const target = join(baseDir, relPath);
    if (!existsSync(target)) {
      return { status: 'failed', passed: false, reason: `Missing file listed in SHA256SUMS: ${relPath}` };
    }
    const actualDigest = sha256FileIfExists(target);
    if (actualDigest !== expectedDigest) {
      return { status: 'failed', passed: false, reason: `SHA256SUMS digest mismatch for ${relPath}` };
    }
    verifiedFiles += 1;
  }
  return {
    status: 'passed',
    passed: true,
    verifiedFiles,
    sumsSha256: sha256FileIfExists(sumsPath),
  };
}

const splitIds = ['unigateway-cli', 'unigateway-ui', 'union-workbench'];

// Test the extracted, signed 2.1 archives with an empty PATH. The historical
// ZIP and the VSIX are separate checks and cannot attest to these artifacts.
export async function verifySplitDownload({ cwd = defaultRepoRoot, candidateSha, nodeLicensePath }) {
  const root = mkdtempSync(join(tmpdir(), 'union-gate-split-'));
  const git = (...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  const clean = () => {
    const head = git('rev-parse', 'HEAD');
    const status = git('status', '--porcelain', '--untracked-files=normal');
    return head.status === 0 && head.stdout.trim() === candidateSha && status.status === 0 && !status.stdout.trim();
  };
  try {
    if (resolve(cwd) !== defaultRepoRoot || !clean()) throw new Error('Expected a clean checkout of the candidate SHA');
    if (!nodeLicensePath || !existsSync(nodeLicensePath)) throw new Error('Missing Node.js license');
    const outDir = join(root, 'release');
    const signingKey = generateKeyPairSync('ed25519');
    const packed = await packSplitRelease({
      outDir, candidateSha, signingKey, includeNodeRuntime: true, nodeLicense: nodeLicensePath,
    });
    const verified = verifySplitRelease(outDir, {
      keys: { [packed.releaseIndex.publisher]: signingKey.publicKey }, extractBaseDir: join(root, 'extracted'),
    });
    const sums = verifySha256SumsFile(join(outDir, 'SHA256SUMS'), outDir, cwd);
    if (!sums.passed || !verified.verified || verified.candidateSha !== candidateSha || !clean()) {
      throw new Error('Split release failed checksum or candidate verification');
    }
    const digests = {};
    for (const id of splitIds) {
      const file = packed.releaseIndex.artifacts[id];
      digests[id] = sha256FileIfExists(join(outDir, file.archive));
      if (digests[id] !== file.archiveSha256) throw new Error('Archive mismatch ' + id);
    }
    const payload = id => join(verified.results[id].archiveResult.dir, 'payload');
    const cli = payload('unigateway-cli');
    const wb = payload('union-workbench');
    const state = join(root, 'console');
    const run = (...args) => {
      const result = spawnSync(join(cli, 'unigateway'), [...args, '--json'], {
        cwd: root, encoding: 'utf8', timeout: 60000,
        env: { HOME: root, TMPDIR: root, PATH: join(root, 'empty'), UNI_CONSOLE_STATE_DIR: state },
      });
      if (result.status !== 0) throw new Error('Packaged ' + args[0] + ' failed: ' + (result.stderr || result.error || result.status));
      return JSON.parse(result.stdout);
    };
    const bundledRuntime = sha256FileIfExists(join(cli, 'runtime/node')) === sha256FileIfExists(process.execPath)
      && sha256FileIfExists(join(cli, 'licenses/Node.txt')) === sha256FileIfExists(nodeLicensePath);
    if (!bundledRuntime) throw new Error('Bundled runtime or license mismatch');
    try {
      const result = run('quickstart', '--cli', '--combination', 'cli-plus-ui-workbench', '--ui-dir',
        payload('unigateway-ui'), '--workbench-dir', wb, '--yes');
      const installed = JSON.parse(readFileSync(join(state, 'workbench/state.json')));
      const workbenchInstalled = installed.installed === true
        && installed.workbenchBundleDigest === verified.results['union-workbench'].archiveResult.manifest.workbenchBundleDigest
        && readFileSync(join(state, 'workbench/slots', installed.slot, 'index.html')).equals(readFileSync(join(wb, 'index.html')));
      const sampleCleanedUp = result.sampleOperation?.executed === true && result.sampleOperation.cleanedUp === true;
      const uiAttached = result.health?.uiAttached === true;
      const enginesReady = result.enginesReady === true;
      const passed = enginesReady && uiAttached && workbenchInstalled && sampleCleanedUp && run('grants').length === 0;
      return { status: passed ? 'passed' : 'failed', passed, candidateSha, digests, bundledRuntime, enginesReady,
        uiAttached, workbenchInstalled, sampleCleanedUp, source: 'local-signed-rehearsal' };
    } finally {
      run('stop');
    }
  } catch (error) {
    return { status: 'failed', passed: false, reason: sanitizeText(error.message, [cwd, root]).slice(-900) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export async function collectLiveEvidence({
  cwd = defaultRepoRoot,
  reportDirs = [],
  downloadZipPath = null,
  nodeLicensePath = process.env.UNION_NODE_LICENSE || null,
  candidateSha = null,
} = {}) {
  // 1. Real Views evidence (from plugin-integration evidence file + unimap-desktop dist)
  const pluginEvFiles = findMatchingEvidenceFiles(reportDirs, 'plugins-evidence-');
  let pluginEv = null;
  let pluginEvValidHash = false;
  if (pluginEvFiles.length > 0) {
    try {
      pluginEv = JSON.parse(readFileSync(pluginEvFiles[0], 'utf8'));
      pluginEvValidHash = verifyEvidenceHash(pluginEv);
    } catch {
      pluginEv = null;
    }
  }

  const hbTier = pluginEv?.tiers?.headlessBrowser || null;
  const desktopCheck = pluginEv?.tiers?.pureLogic?.checks?.unimapDesktop || null;
  const desktopDistIndex = join(cwd, 'apps/unimap-desktop/dist/index.html');
  const desktopAssetsDir = join(cwd, 'apps/unimap-desktop/dist/assets');
  const desktopBuilt =
    existsSync(desktopDistIndex) &&
    existsSync(desktopAssetsDir) &&
    readdirSync(desktopAssetsDir).some(f => f.endsWith('.js'));

  const realViews = {
    headlessBrowser: hbTier
      ? {
          status: hbTier.status === 'passed' && hbTier.passed === true ? 'passed' : hbTier.status === 'skipped' ? 'missing_env' : 'failed',
          passed: Boolean(hbTier.status === 'passed' && hbTier.passed === true),
          viewsVerified: hbTier.details?.viewsVerified ?? 0,
          views: hbTier.details?.views || [],
          reason: hbTier.reason || '',
          evidenceSha256: pluginEv?.evidenceSha256 || null,
          evidenceIntegrityValid: pluginEvValidHash,
        }
      : {
          status: 'missing',
          passed: false,
          viewsVerified: 0,
          reason: 'No plugins-evidence-*.json found from basic/plugins execution',
          evidenceIntegrityValid: false,
        },
    workbenchBuildAndSmoke: {
      status: desktopBuilt && (!desktopCheck || desktopCheck.status === 'passed') ? 'passed' : 'failed',
      passed: Boolean(desktopBuilt && (!desktopCheck || desktopCheck.status === 'passed')),
      distIndexSha256: sha256FileIfExists(desktopDistIndex),
      assetsCount: desktopBuilt ? readdirSync(desktopAssetsDir).length : 0,
      buildMs: desktopCheck?.buildMs ?? null,
    },
    realVscodeHost: pluginEv?.tiers?.realVscodeHost
      ? {
          status:
            pluginEv.tiers.realVscodeHost.status === 'passed' && pluginEv.tiers.realVscodeHost.passed === true
              ? 'passed'
              : pluginEv.tiers.realVscodeHost.status === 'skipped'
                ? 'missing_env'
                : 'failed',
          passed: Boolean(pluginEv.tiers.realVscodeHost.status === 'passed' && pluginEv.tiers.realVscodeHost.passed === true),
          reason: pluginEv.tiers.realVscodeHost.reason || '',
        }
      : { status: 'not_run', passed: false, reason: 'realVscodeHost evidence not emitted' },
  };

  // 2. Legacy v2.0.0 fixtures (v2-inventory.json deltas === 0 + upgrade-rehearsal)
  const invPath = join(cwd, 'scripts/platform/single-host/v2-inventory.json');
  let v2Inventory;
  if (!existsSync(invPath)) {
    v2Inventory = { status: 'missing', passed: false, deltas: null, reason: 'Missing v2-inventory.json' };
  } else {
    try {
      const frozen = JSON.parse(readFileSync(invPath, 'utf8'));
      const computedSha = computePayloadSha256(frozen);
      const actual = extractInventory(cwd, LOCKED_COMMIT);
      const check = verifyInventory(frozen, actual);
      const ok =
        computedSha === frozen.payloadSha256 &&
        check.ok === true &&
        check.errors.length === 0 &&
        frozen.baseline?.tag === 'v2.0.0' &&
        frozen.baseline?.commit === LOCKED_COMMIT &&
        frozen.baseline?.functionalPackageCount === 18 &&
        frozen.baseline?.totalPackageCount === 19;
      v2Inventory = {
        status: ok ? 'passed' : 'failed',
        passed: ok,
        deltas: check.errors.length,
        errors: check.errors,
        baselineTag: frozen.baseline?.tag || null,
        baselineCommit: frozen.baseline?.commit || null,
        functionalPackageCount: frozen.baseline?.functionalPackageCount ?? 0,
        totalPackageCount: frozen.baseline?.totalPackageCount ?? 0,
        payloadSha256: frozen.payloadSha256,
        computedPayloadSha256: computedSha,
      };
    } catch (err) {
      v2Inventory = { status: 'failed', passed: false, deltas: -1, reason: sanitizeText(err.message, [cwd]) };
    }
  }

  const upgradeRun = spawnSync(
    process.execPath,
    ['--test', '--test-reporter=tap', 'scripts/platform/upgrade-rehearsal/upgrade-rehearsal.test.mjs'],
    { cwd, env: { ...process.env, NODE_TEST_CONTEXT: undefined }, encoding: 'utf8', timeout: 60000 },
  );
  const upgradeOk = upgradeRun.status === 0 && /^# fail 0$/m.test(upgradeRun.stdout) && /^# skipped 0$/m.test(upgradeRun.stdout);
  const legacyV2Fixtures = {
    v2Inventory,
    upgradeRehearsal: {
      status: upgradeOk ? 'passed' : 'failed',
      passed: upgradeOk,
      exitCode: upgradeRun.status ?? 1,
      command: 'node --test scripts/platform/upgrade-rehearsal/upgrade-rehearsal.test.mjs',
      outputExcerpt: upgradeOk ? '' : sanitizeText(`${upgradeRun.stdout}\n${upgradeRun.stderr}`, [cwd]).slice(-1200),
    },
  };

  // 3. Runtime & license notices (THIRD_PARTY_NOTICES.md, notices/*.txt, SHA256SUMS, package-release.test.mjs, check-download.py)
  const licensePath = join(cwd, 'LICENSE');
  const noticesMdPath = join(cwd, 'THIRD_PARTY_NOTICES.md');
  const noticesDir = join(cwd, 'THIRD_PARTY_NOTICES');
  const piTypeboxPath = join(cwd, 'packages/pi-agent/THIRD_PARTY_NOTICES/typebox-LICENSE');
  const noticeFilesOk =
    existsSync(licensePath) &&
    readFileSync(licensePath, 'utf8').trim().length > 0 &&
    existsSync(noticesMdPath) &&
    readFileSync(noticesMdPath, 'utf8').includes('OneLook') &&
    existsSync(noticesDir) &&
    readdirSync(noticesDir).length >= 3 &&
    existsSync(piTypeboxPath);

  const testPackPy = spawnSync('python3', ['-B', 'scripts/platform/vsix/test_pack.py'], {
    cwd,
    encoding: 'utf8',
    timeout: 30000,
  });
  const noticesTxtOk = testPackPy.status === 0;

  const vsixSumsPath = join(cwd, 'vscode-union/dist/SHA256SUMS');
  const sha256SumsCheck = existsSync(vsixSumsPath)
    ? verifySha256SumsFile(vsixSumsPath, join(cwd, 'vscode-union/dist'), cwd)
    : { status: 'not_run', passed: false, reason: 'Missing VSIX SHA256SUMS' };
  const splitDownload = await verifySplitDownload({ cwd, candidateSha, nodeLicensePath });

  const pkgRelEnv = { ...process.env };
  delete pkgRelEnv.NODE_TEST_CONTEXT;
  if (nodeLicensePath) pkgRelEnv.UNION_NODE_LICENSE = nodeLicensePath;
  const pkgRelRun = spawnSync(
    process.execPath,
    ['--test', '--test-reporter=tap', 'scripts/platform/package-release.test.mjs'],
    { cwd, env: pkgRelEnv, encoding: 'utf8', timeout: 120000 },
  );
  const pkgSkipMatch = /^# skipped (\d+)/m.exec(pkgRelRun.stdout || '');
  const pkgFailMatch = /^# fail (\d+)/m.exec(pkgRelRun.stdout || '');
  const pkgPassMatch = /^# pass (\d+)/m.exec(pkgRelRun.stdout || '');
  const pkgSkipped = pkgSkipMatch ? Number(pkgSkipMatch[1]) : 0;
  const pkgFailed = pkgFailMatch ? Number(pkgFailMatch[1]) : 0;
  const pkgPassed = pkgPassMatch ? Number(pkgPassMatch[1]) : 0;
  const pkgStatus =
    pkgRelRun.status !== 0 || pkgFailed > 0
      ? 'failed'
      : pkgSkipped > 0
        ? 'missing_env'
        : pkgPassed > 0
          ? 'passed'
          : 'failed';

  let checkDownloadRes;
  if (downloadZipPath && existsSync(downloadZipPath)) {
    const cdRun = spawnSync('python3', ['-I', '-B', 'scripts/platform/check-download.py', downloadZipPath], {
      cwd,
      encoding: 'utf8',
      timeout: 120000,
    });
    checkDownloadRes = {
      status: cdRun.status === 0 ? 'passed' : 'failed',
      passed: cdRun.status === 0,
      exitCode: cdRun.status ?? 1,
      command: `python3 -I -B scripts/platform/check-download.py ${basename(downloadZipPath)}`,
      outputExcerpt: cdRun.status === 0 ? '' : sanitizeText(`${cdRun.stdout}\n${cdRun.stderr}`, [cwd]).slice(-1200),
    };
  } else {
    const pyCompile = spawnSync('python3', ['-B', '-m', 'py_compile', 'scripts/platform/check-download.py'], {
      cwd,
      encoding: 'utf8',
      timeout: 15000,
    });
    checkDownloadRes = {
      status: pyCompile.status === 0 ? 'not_run' : 'failed',
      passed: false,
      syntaxCompiled: pyCompile.status === 0,
      reason:
        'check-download.py targets legacy v2.0.0 monolithic ZIP (requires package-release.mjs + UNION_NODE_LICENSE + legacy public/ UI; Union 2.1 uses split-packages verify-split.mjs)',
    };
  }

  const runtimeAndLicenseNotices = {
    thirdPartyNotices: {
      status: noticeFilesOk ? 'passed' : 'failed',
      passed: noticeFilesOk,
      thirdPartyNoticesSha256: sha256FileIfExists(noticesMdPath),
      licenseSha256: sha256FileIfExists(licensePath),
    },
    noticesTxt: {
      status: noticesTxtOk ? 'passed' : 'failed',
      passed: noticesTxtOk,
      command: 'python3 -B scripts/platform/vsix/test_pack.py',
    },
    sha256Sums: sha256SumsCheck,
    packageReleaseTest: {
      status: pkgStatus,
      passed: pkgStatus === 'passed',
      testsPassed: pkgPassed,
      testsFailed: pkgFailed,
      testsSkipped: pkgSkipped,
      nodeLicenseProvided: Boolean(nodeLicensePath),
      outputExcerpt: pkgStatus === 'passed' ? '' : sanitizeText(`${pkgRelRun.stdout}\n${pkgRelRun.stderr}`, [cwd]).slice(-1200),
    },
    checkDownloadPy: checkDownloadRes,
    splitDownload,
  };

  return {
    schemaVersion: 1,
    collectedAt: new Date().toISOString(),
    platform: detectCurrentPlatform(),
    realViews,
    legacyV2Fixtures,
    runtimeAndLicenseNotices,
  };
}

export function verifyRequiredEvidence(evidence, { requireAllDomains = true, expectedSha } = {}) {
  const violations = [];
  const checks = [];

  if (!evidence || typeof evidence !== 'object') {
    if (requireAllDomains) {
      violations.push({
        code: 'EVIDENCE_MISSING',
        group: 'candidate-evidence',
        platform: '*',
        checkId: '*',
        detail: 'Required candidate evidence payload is missing',
      });
    }
    return { ok: violations.length === 0, checks, violations };
  }

  const recordCheck = (domain, id, item, missingCode, skippedCode, failedCode, extraCheck = null) => {
    if (!item || typeof item !== 'object') {
      violations.push({
        code: missingCode,
        group: `evidence/${domain}`,
        platform: '*',
        checkId: id,
        detail: `Missing required evidence "${domain}.${id}"`,
      });
      checks.push({ domain, id, status: 'not_run', passed: false });
      return;
    }

    let status = item.status || (item.passed === true ? 'passed' : 'failed');
    if (status === 'skipped') status = 'missing_env';

    if (item.passed !== true || status !== 'passed') {
      const code = status === 'missing_env' || status === 'not_run' || status === 'not_applicable' ? skippedCode : failedCode;
      violations.push({
        code,
        group: `evidence/${domain}`,
        platform: '*',
        checkId: id,
        detail: `Required evidence "${domain}.${id}" did not pass (status="${status}", passed=${item.passed}${item.reason ? `, reason=${item.reason}` : ''})`,
      });
      checks.push({ domain, id, status, passed: false, reason: item.reason || '' });
      return;
    }

    if (typeof extraCheck === 'function') {
      const errDetail = extraCheck(item);
      if (errDetail) {
        violations.push({
          code: failedCode,
          group: `evidence/${domain}`,
          platform: '*',
          checkId: id,
          detail: errDetail,
        });
        checks.push({ domain, id, status: 'failed', passed: false, reason: errDetail });
        return;
      }
    }

    checks.push({ domain, id, status: 'passed', passed: true });
  };

  // Domain 1: Real Views
  const rv = evidence.realViews;
  recordCheck(
    'realViews',
    'headlessBrowser',
    rv?.headlessBrowser,
    'EVIDENCE_MISSING_REAL_VIEWS',
    'EVIDENCE_SKIPPED_REAL_VIEWS',
    'EVIDENCE_TAMPERED_REAL_VIEWS',
    item => {
      if ((item.viewsVerified ?? 0) < 12) {
        return `Expected >= 12 headlessBrowser views verified, got ${item.viewsVerified ?? 0}`;
      }
      if (item.evidenceIntegrityValid === false) {
        return 'plugins-evidence SHA-256 integrity check failed (tampered evidence)';
      }
      return null;
    },
  );
  recordCheck(
    'realViews',
    'workbenchBuildAndSmoke',
    rv?.workbenchBuildAndSmoke,
    'EVIDENCE_MISSING_REAL_VIEWS',
    'EVIDENCE_SKIPPED_REAL_VIEWS',
    'EVIDENCE_FAILED_REAL_VIEWS',
    item => {
      if (!item.distIndexSha256 || !/^[0-9a-f]{64}$/.test(item.distIndexSha256)) {
        return 'Missing valid 64-char SHA-256 digest for workbench dist/index.html';
      }
      return null;
    },
  );

  // Domain 2: Legacy v2.0.0 Fixtures
  const lv2 = evidence.legacyV2Fixtures;
  recordCheck(
    'legacyV2Fixtures',
    'v2Inventory',
    lv2?.v2Inventory,
    'EVIDENCE_MISSING_LEGACY_V2',
    'EVIDENCE_SKIPPED_LEGACY_V2',
    'EVIDENCE_TAMPERED_LEGACY_V2',
    item => {
      if (item.deltas !== 0) {
        return `v2-inventory.json deltas must equal 0 (got ${item.deltas})`;
      }
      if (item.baselineTag !== 'v2.0.0') {
        return `Expected baselineTag "v2.0.0", got "${item.baselineTag}"`;
      }
      if (item.computedPayloadSha256 && item.payloadSha256 && item.computedPayloadSha256 !== item.payloadSha256) {
        return 'v2-inventory.json payloadSha256 tampered';
      }
      return null;
    },
  );
  recordCheck(
    'legacyV2Fixtures',
    'upgradeRehearsal',
    lv2?.upgradeRehearsal,
    'EVIDENCE_MISSING_LEGACY_V2',
    'EVIDENCE_SKIPPED_LEGACY_V2',
    'EVIDENCE_FAILED_LEGACY_V2',
  );

  // Domain 3: Runtime & License Notices
  const rln = evidence.runtimeAndLicenseNotices;
  recordCheck(
    'runtimeAndLicenseNotices',
    'thirdPartyNotices',
    rln?.thirdPartyNotices,
    'EVIDENCE_MISSING_NOTICES',
    'EVIDENCE_SKIPPED_NOTICES',
    'EVIDENCE_TAMPERED_NOTICES',
    item => {
      if (!item.thirdPartyNoticesSha256 || !/^[0-9a-f]{64}$/.test(item.thirdPartyNoticesSha256)) {
        return 'Missing valid SHA-256 digest for THIRD_PARTY_NOTICES.md';
      }
      return null;
    },
  );
  recordCheck(
    'runtimeAndLicenseNotices',
    'noticesTxt',
    rln?.noticesTxt,
    'EVIDENCE_MISSING_NOTICES',
    'EVIDENCE_SKIPPED_NOTICES',
    'EVIDENCE_FAILED_NOTICES',
  );
  recordCheck(
    'runtimeAndLicenseNotices',
    'sha256Sums',
    rln?.sha256Sums,
    'EVIDENCE_MISSING_SHA256SUMS',
    'EVIDENCE_SKIPPED_SHA256SUMS',
    'EVIDENCE_TAMPERED_SHA256SUMS',
  );
  recordCheck(
    'runtimeAndLicenseNotices',
    'packageReleaseTest',
    rln?.packageReleaseTest,
    'EVIDENCE_MISSING_RUNTIME_PACKAGE',
    'EVIDENCE_SKIPPED_RUNTIME_PACKAGE',
    'EVIDENCE_FAILED_RUNTIME_PACKAGE',
    item => {
      if ((item.testsSkipped ?? 0) > 0) {
        return `package-release.test.mjs had ${item.testsSkipped} skipped test(s)`;
      }
      return null;
    },
  );
  recordCheck(
    'runtimeAndLicenseNotices',
    'checkDownloadPy',
    rln?.checkDownloadPy,
    'EVIDENCE_MISSING_CHECK_DOWNLOAD',
    'EVIDENCE_SKIPPED_CHECK_DOWNLOAD',
    'EVIDENCE_FAILED_CHECK_DOWNLOAD',
  );
  recordCheck(
    'runtimeAndLicenseNotices', 'splitDownload', rln?.splitDownload,
    'EVIDENCE_MISSING_SPLIT_DOWNLOAD', 'EVIDENCE_SKIPPED_SPLIT_DOWNLOAD', 'EVIDENCE_FAILED_SPLIT_DOWNLOAD',
    item => {
      if (!/^[0-9a-f]{40}$/.test(item.candidateSha) || (expectedSha && item.candidateSha !== expectedSha)) {
        return 'Split packages belong to a different candidate';
      }
      const hashes = splitIds.map(id => item.digests?.[id]);
      if (hashes.some(h => !/^[0-9a-f]{64}$/.test(h)) || new Set(hashes).size !== splitIds.length) {
        return 'Expected three distinct archive SHA-256 digests';
      }
      if (![item.bundledRuntime, item.enginesReady, item.uiAttached, item.workbenchInstalled, item.sampleCleanedUp].every(v => v === true)) {
        return 'Incomplete signed split-package onboarding';
      }
      return null;
    },
  );

  return {
    ok: violations.length === 0,
    checks,
    violations,
  };
}

export function verifyCandidateGate({
  plan,
  fullMatrixPlan = null,
  reportsDir,
  rerunDirs = [],
  expectedSha,
  jobStatuses = {},
  manifest = null,
  evidence = null,
  requireEvidence = true,
  logUrl = null,
  strictCandidate = true,
}) {
  const resolvedManifest = manifest || loadManifest(DEFAULT_MANIFEST_PATH);
  const sha = expectedSha || plan?.sha;
  const primary = verifyReports({
    plan,
    reportsDir,
    expectedSha: sha,
    jobStatuses,
    manifest: resolvedManifest,
    logUrl,
    strictCandidate,
  });

  const violations = [...primary.violations];
  const rerunRecords = [];
  const cellsByKey = new Map(primary.matrixCells.map(c => [`${c.group}::${c.platform}`, { ...c, runDigests: c.reportSha256 ? [c.reportSha256] : [] }]));

  for (const rerunDir of rerunDirs) {
    for (const filePath of walkReportFiles(rerunDir)) {
      let parsed;
      try {
        parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      } catch (error) {
        violations.push({
          code: 'INVALID_RERUN_REPORT',
          group: 'unknown',
          platform: 'unknown',
          detail: `Failed to parse rerun report ${basename(filePath)}: ${error.message}`,
        });
        continue;
      }

      const key = `${parsed.group}::${parsed.platform}`;
      const expectedDigest = computeReportDigest(parsed);
      const platDef = resolvedManifest.platforms?.[parsed.platform];
      const rerunIssues = [];

      if (!parsed.reportSha256 || parsed.reportSha256 !== expectedDigest) {
        rerunIssues.push('DIGEST_MISMATCH');
      }
      if (!parsed.commitSha || parsed.commitSha !== sha) {
        rerunIssues.push('SHA_MISMATCH');
      }
      if (!platDef || (parsed.arch && parsed.arch !== platDef.arch) || (parsed.hostPlatform && parsed.hostPlatform !== parsed.platform)) {
        rerunIssues.push('PLATFORM_ARCH_MISMATCH');
      }
      const rerunCheckEval = validateReportChecksAndSummary(
        parsed,
        { group: parsed.group || 'unknown', platform: parsed.platform || 'unknown' },
        { fileName: basename(filePath), manifest: resolvedManifest, requireManifestChecks: true },
      );
      for (const v of rerunCheckEval.jobViolations) {
        if (!rerunIssues.includes(v.code)) rerunIssues.push(v.code);
      }
      if (parsed.status !== 'passed' || parsed.passed !== true || (parsed.summary?.testsFailed ?? 0) > 0 || (parsed.summary?.testsSkipped ?? 0) > 0) {
        rerunIssues.push('RERUN_FAILED');
      }

      if (rerunIssues.length > 0) {
        violations.push({
          code: rerunIssues[0],
          group: parsed.group || 'unknown',
          platform: parsed.platform || 'unknown',
          detail: `Rerun report ${basename(filePath)} failed checks: ${rerunIssues.join(', ')}`,
        });
      }

      const cell = cellsByKey.get(key);
      if (cell) {
        cell.runCount = (cell.runCount || 1) + 1;
        cell.durationMs = (cell.durationMs || 0) + (parsed.durationMs || 0);
        cell.runDigests.push(parsed.reportSha256 || null);
        if (rerunIssues.length > 0) {
          cell.status = 'failed';
          cell.passed = false;
        }
      }

      rerunRecords.push({
        group: parsed.group,
        platform: parsed.platform,
        commitSha: parsed.commitSha,
        status: rerunIssues.length === 0 ? 'passed' : 'failed',
        durationMs: parsed.durationMs ?? 0,
        reportSha256: parsed.reportSha256 || null,
        issues: rerunIssues,
      });
    }
  }

  // Caller-supplied plans describe evidence. They cannot shrink the release matrix.
  const expectedPlan = selectGroups({ manifest: resolvedManifest, mode: 'candidate', sha });
  if (fullMatrixPlan) violations.push(...validatePlan(fullMatrixPlan, sha, expectedPlan));
  const fullMatrixCells = [];
  const ciWorkflowUrl = resolvedManifest.candidateGate?.ciWorkflowUrl || DEFAULT_CI_WORKFLOW_URL;

  for (const job of expectedPlan.expectedJobs) {
    const key = `${job.group}::${job.platform}`;
    const existing = cellsByKey.get(key);
    const platDef = resolvedManifest.platforms?.[job.platform] || {};
    if (existing) {
      fullMatrixCells.push(existing);
    } else {
      const groupDef = resolvedManifest.groups?.[job.group];
      const naCount = (groupDef?.checks || []).filter(
        c => Array.isArray(c.platforms) && !c.platforms.includes(job.platform),
      ).length;
      fullMatrixCells.push({
        group: job.group,
        platform: job.platform,
        arch: platDef.arch || 'x64',
        runner: job.runner || platDef.runner,
        commitSha: sha,
        status: 'not_run',
        passed: false,
        runCount: 0,
        checksTotal: 0,
        testsTotal: 0,
        failedTests: 0,
        skippedTests: 0,
        notApplicableChecksCount: naCount,
        durationMs: 0,
        logUrl: ciWorkflowUrl,
        ciWorkflowUrl,
        artifactDigests: {},
        reportSha256: null,
        runDigests: [],
        failingChecks: [],
        note:
          job.platform === 'linux-x64'
            ? `Native linux-x64 CI runs on GitHub Actions (${ciWorkflowUrl})`
            : `Native ${job.platform} CI requires ${platDef.runner || job.platform} runner (${ciWorkflowUrl})`,
      });
    }
  }

  const evidenceResult = verifyRequiredEvidence(evidence, { requireAllDomains: requireEvidence, expectedSha: sha });
  if (requireEvidence) {
    violations.push(...evidenceResult.violations);
  }

  const fullMatrixNotRunCount = fullMatrixCells.filter(c => c.status === 'not_run').length;
  const statusCounts = {
    passed: fullMatrixCells.filter(c => c.status === 'passed').length,
    failed: fullMatrixCells.filter(c => c.status === 'failed').length,
    unjudged: fullMatrixCells.filter(c => c.status === 'unjudged').length,
    not_run: fullMatrixNotRunCount,
    cancelled: fullMatrixCells.filter(c => c.status === 'cancelled').length,
    missing_env:
      fullMatrixCells.filter(c => c.status === 'missing_env').length +
      primary.externalTierCells.filter(c => c.status === 'missing_env').length +
      evidenceResult.checks.filter(c => c.status === 'missing_env').length,
    not_applicable:
      fullMatrixCells.filter(c => c.status === 'not_applicable').length +
      primary.notApplicable.length +
      fullMatrixCells
        .filter(c => c.status === 'not_run')
        .reduce((s, c) => s + (c.notApplicableChecksCount || 0), 0),
    pending: primary.pending.length,
  };

  const ok = primary.ok && violations.length === 0 && fullMatrixNotRunCount === 0;
  const verdict = ok ? 'passed' : 'failed';

  const base = {
    ...primary,
    ok,
    verdict,
    executedPlanPassed: primary.ok && primary.violations.length === 0 && rerunRecords.every(r => r.status === 'passed'),
    fullMatrixReady: fullMatrixNotRunCount === 0 && violations.length === 0,
    canPublishRelease: false,
    autoPublishBlocked: true,
    releasePolicy: {
      canPublishRelease: false,
      autoPublishBlocked: true,
      verificationOnly: true,
      reason: 'Candidate gate is strictly verification-only and blocks any automatic release or publish action.',
    },
    matrixCells: fullMatrixCells,
    reruns: rerunRecords,
    requiredEvidence: {
      ok: evidenceResult.ok,
      checks: evidenceResult.checks,
      violations: evidenceResult.violations,
      payload: evidence || null,
    },
    statusCounts,
    totals: {
      runCount: fullMatrixCells.reduce((s, c) => s + (c.runCount || 0), 0),
      checksTotal: fullMatrixCells.reduce((s, c) => s + (c.checksTotal || 0), 0),
      testsTotal: fullMatrixCells.reduce((s, c) => s + (c.testsTotal || 0), 0),
      failedTests: fullMatrixCells.reduce((s, c) => s + (c.failedTests || 0), 0),
      skippedTests: fullMatrixCells.reduce((s, c) => s + (c.skippedTests || 0), 0),
      durationMs: fullMatrixCells.reduce((s, c) => s + (c.durationMs || 0), 0),
    },
    violations,
  };

  const summarySha256 = sha256Text(JSON.stringify(base));
  return { ...base, summarySha256 };
}

export function renderCandidateSummaryMarkdown(result) {
  const baseMd = renderSummaryMarkdown(result);
  const lines = [
    baseMd,
    '### Full Expected-vs-Executed Candidate Matrix (4 Groups x 3 Platforms)',
    '',
    '| Group | Platform | Arch | Runner | Status | Runs | Tests | Duration | Note / CI Link |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];

  for (const c of result.matrixCells || []) {
    const note = c.note || c.logUrl || '-';
    lines.push(
      `| \`${c.group}\` | \`${c.platform}\` | \`${c.arch}\` | \`${c.runner}\` | **${c.status}** | ${c.runCount} | ${c.testsTotal} | ${c.durationMs}ms | ${note} |`,
    );
  }
  lines.push('');

  if (result.reruns?.length > 0) {
    lines.push('### Explicit Rerun Verifications', '', '| Group | Platform | Status | Duration | Report SHA-256 |', '| --- | --- | --- | --- | --- |');
    for (const r of result.reruns) {
      lines.push(`| \`${r.group}\` | \`${r.platform}\` | **${r.status}** | ${r.durationMs}ms | \`${(r.reportSha256 || '').slice(0, 12)}\` |`);
    }
    lines.push('');
  }

  if (result.requiredEvidence?.checks?.length > 0) {
    lines.push('### Mandatory Real-Evidence Gate Domains', '', '| Domain | Check | Status | Passed | Detail |', '| --- | --- | --- | --- | --- |');
    for (const ev of result.requiredEvidence.checks) {
      lines.push(`| \`${ev.domain}\` | \`${ev.id}\` | **${ev.status}** | \`${ev.passed}\` | ${ev.reason || '-'} |`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function parseArgs(argv) {
  const opts = { rerunDirs: [] };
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
      case '--full-plan':
        opts.fullPlanPath = resolve(next());
        break;
      case '--reports-dir':
        opts.reportsDir = resolve(next());
        break;
      case '--rerun-dir':
        opts.rerunDirs.push(resolve(next()));
        break;
      case '--manifest':
        opts.manifestPath = resolve(next());
        break;
      case '--sha':
        opts.expectedSha = next();
        break;
      case '--evidence':
        opts.evidencePath = resolve(next());
        break;
      case '--collect-live-evidence':
        opts.collectLiveEvidence = true;
        break;
      case '--download-zip':
        opts.downloadZipPath = resolve(next());
        break;
      case '--out':
        opts.out = resolve(next());
        break;
      case '--markdown-out':
        opts.markdownOut = resolve(next());
        break;
      case '--cwd':
        opts.cwd = resolve(next());
        break;
      case '--local-report-only':
        opts.localReportOnly = true;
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
    if (!opts.reportsDir) throw new Error('--reports-dir is required');
    const cwd = opts.cwd || defaultRepoRoot;
    const manifest = loadManifest(opts.manifestPath || DEFAULT_MANIFEST_PATH);
    const sha = opts.expectedSha || selectGroups({ manifest, mode: 'manual', group: 'all', platform: detectCurrentPlatform(), cwd }).sha;
    const plan = opts.planPath
      ? JSON.parse(readFileSync(opts.planPath, 'utf8'))
      : selectGroups({ manifest, event: 'workflow_dispatch', mode: 'manual', group: 'all', platform: detectCurrentPlatform(), sha, cwd });
    const fullMatrixPlan = opts.fullPlanPath
      ? JSON.parse(readFileSync(opts.fullPlanPath, 'utf8'))
      : null;

    let evidence = null;
    if (opts.evidencePath) {
      evidence = JSON.parse(readFileSync(opts.evidencePath, 'utf8'));
    } else if (opts.collectLiveEvidence) {
      evidence = await collectLiveEvidence({
        cwd,
        reportDirs: [opts.reportsDir, ...opts.rerunDirs],
        downloadZipPath: opts.downloadZipPath || null,
        candidateSha: sha,
      });
    }

    const result = verifyCandidateGate({
      plan,
      fullMatrixPlan,
      reportsDir: opts.reportsDir,
      rerunDirs: opts.rerunDirs,
      expectedSha: sha,
      manifest,
      evidence,
      requireEvidence: Boolean(evidence) || !opts.localReportOnly,
      strictCandidate: true,
    });

    const md = renderCandidateSummaryMarkdown(result);
    if (opts.out) {
      mkdirSync(dirname(opts.out), { recursive: true });
      writeFileSync(opts.out, JSON.stringify(result, null, 2) + '\n', 'utf8');
    }
    if (opts.markdownOut) {
      mkdirSync(dirname(opts.markdownOut), { recursive: true });
      writeFileSync(opts.markdownOut, md, 'utf8');
    }

    process.stdout.write(md);
    if (!result.ok && !(opts.localReportOnly && result.executedPlanPassed)) {
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`candidate-gate error: ${error.message}\n`);
    process.exitCode = 1;
  }
}
