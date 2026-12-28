import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const checkFile = fileURLToPath(import.meta.url);
const repoRoot = resolve(dirname(checkFile), '..', '..', '..');

export const MODULE_MATRIX = Object.freeze([
  {
    moduleId: 'unistorage',
    vscodeDir: 'vscode-unimaterials',
    membership: 'member',
    dshPlugin: 'packages/dsh-plugin-unistorage',
    workflowView: null,
    mcpNamespaces: ['materials', 'vault', 'pointer'],
    realHostRunner: 'native-host',
    nativeHostCase: 'unistorage',
    workbenchSupport: 'planned-wave4',
  },
  {
    moduleId: 'unidata',
    vscodeDir: 'vscode-unidataset',
    membership: 'standalone',
    dshPlugin: null,
    workflowView: 'unidata',
    mcpNamespaces: ['dataset'],
    realHostRunner: 'native-host',
    nativeHostCase: 'unidata',
    workbenchSupport: 'planned-wave4',
  },
  {
    moduleId: 'unidit',
    vscodeDir: 'vscode-unidit',
    membership: 'member',
    dshPlugin: null,
    workflowView: 'unidit',
    mcpNamespaces: ['unidit'],
    realHostRunner: 'native-host',
    nativeHostCase: 'unidit',
    workbenchSupport: 'planned-wave4',
  },
  {
    moduleId: 'unikeys',
    vscodeDir: 'vscode-unikeys',
    membership: 'member',
    dshPlugin: null,
    workflowView: 'unikeys',
    mcpNamespaces: [],
    realHostRunner: 'native-host',
    nativeHostCase: 'unikeys',
    workbenchSupport: 'planned-wave4',
  },
  {
    moduleId: 'unisearch',
    vscodeDir: 'vscode-unisearch',
    membership: 'member',
    dshPlugin: 'packages/dsh-plugin-unisearch',
    workflowView: 'unisearch',
    mcpNamespaces: ['search'],
    realHostRunner: 'native-host',
    nativeHostCase: 'unisearch',
    workbenchSupport: 'planned-wave4',
  },
  {
    moduleId: 'unipapers',
    vscodeDir: 'vscode-unipapers',
    membership: 'member',
    dshPlugin: 'packages/dsh-plugin-unipapers',
    workflowView: 'unipapers',
    mcpNamespaces: ['quote', 'pointer'],
    realHostRunner: 'native-host',
    nativeHostCase: 'unipapers',
    workbenchSupport: 'quote-library-panel',
  },
  {
    moduleId: 'unianki',
    vscodeDir: 'vscode-unicards',
    membership: 'member',
    dshPlugin: 'packages/dsh-plugin-unianki',
    workflowView: 'unianki',
    mcpNamespaces: ['cards', 'anki'],
    realHostRunner: 'native-host',
    nativeHostCase: 'unianki',
    workbenchSupport: 'cards-overview-panel',
  },
  {
    moduleId: 'unioffice',
    vscodeDir: 'vscode-unidoc',
    membership: 'member',
    dshPlugin: 'packages/dsh-plugin-unioffice',
    workflowView: 'unioffice',
    mcpNamespaces: ['office', 'product'],
    realHostRunner: 'native-host',
    nativeHostCase: 'unioffice',
    workbenchSupport: 'planned-wave4',
  },
  {
    moduleId: 'unidesign',
    vscodeDir: 'vscode-unidesign',
    membership: 'member',
    dshPlugin: 'packages/dsh-plugin-unidesign',
    workflowView: 'unidesign',
    mcpNamespaces: ['design'],
    realHostRunner: 'native-host',
    nativeHostCase: 'unidesign',
    workbenchSupport: 'planned-wave4',
  },
  {
    moduleId: 'unichem',
    vscodeDir: 'vscode-unichem',
    membership: 'standalone',
    dshPlugin: null,
    workflowView: 'unichem',
    mcpNamespaces: [],
    realHostRunner: 'native-host',
    nativeHostCase: 'unichem',
    workbenchSupport: 'planned-wave4',
  },
  {
    moduleId: 'unilab',
    vscodeDir: 'vscode-unilab',
    membership: 'member',
    dshPlugin: 'packages/dsh-plugin-unilab',
    workflowView: 'unilab',
    mcpNamespaces: ['lab', 'ptc'],
    realHostRunner: 'native-host',
    nativeHostCase: 'unilab',
    workbenchSupport: 'planned-wave4',
  },
  {
    moduleId: 'unitime',
    vscodeDir: 'vscode-unitime',
    membership: 'standalone',
    dshPlugin: null,
    workflowView: 'unitime',
    mcpNamespaces: [],
    realHostRunner: 'native-host',
    nativeHostCase: 'unitime',
    workbenchSupport: 'planned-wave4',
  },
  {
    moduleId: 'unimanager',
    vscodeDir: 'vscode-unimanager',
    membership: 'member',
    dshPlugin: 'packages/dsh-plugin-unimanager',
    workflowView: 'unimanager',
    mcpNamespaces: ['manager'],
    realHostRunner: 'native-host',
    nativeHostCase: 'unimanager',
    workbenchSupport: 'planned-wave4',
  },
  {
    moduleId: 'unimap',
    vscodeDir: 'vscode-unimap',
    membership: 'member',
    dshPlugin: 'packages/dsh-plugin-unimap',
    workflowView: null,
    mcpNamespaces: ['pointer', 'vault'],
    realHostRunner: 'cell-references',
    nativeHostCase: null,
    workbenchSupport: 'primary-workbench',
  },
  {
    moduleId: 'uniidentity',
    vscodeDir: 'vscode-uniidentity',
    membership: 'standalone',
    dshPlugin: null,
    workflowView: null,
    mcpNamespaces: ['agents'],
    realHostRunner: 'check-host',
    nativeHostCase: null,
    workbenchSupport: 'planned-wave4',
  },
  {
    moduleId: 'uniskills',
    vscodeDir: 'vscode-uniskills',
    membership: 'standalone',
    dshPlugin: null,
    workflowView: null,
    mcpNamespaces: ['agents'],
    realHostRunner: 'check-host',
    nativeHostCase: null,
    workbenchSupport: 'planned-wave4',
  },
  {
    moduleId: 'uniagents',
    vscodeDir: 'vscode-uniagents',
    membership: 'member',
    dshPlugin: null,
    workflowView: null,
    mcpNamespaces: ['agents'],
    realHostRunner: 'check-host',
    nativeHostCase: null,
    workbenchSupport: 'agents-monitor-panel',
  },
  {
    moduleId: 'unimcp',
    vscodeDir: 'vscode-unimcp',
    membership: 'member',
    dshPlugin: null,
    workflowView: null,
    mcpNamespaces: ['agents'],
    realHostRunner: 'check-host',
    nativeHostCase: null,
    workbenchSupport: 'mcp-entry-server',
  },
]);

export function stripAnsi(text) {
  return String(text ?? '')
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

export function parseVitestSummary(stdout) {
  const clean = stripAnsi(stdout);
  const filesMatch = /Test Files\s+(\d+)\s+passed/.exec(clean);
  const testsMatch = /Tests\s+(\d+)\s+passed/.exec(clean);
  return {
    testFilesPassed: filesMatch ? Number(filesMatch[1]) : 0,
    testsPassed: testsMatch ? Number(testsMatch[1]) : 0,
  };
}

export function sanitizeOutput(text, extraPaths = []) {
  let out = String(text ?? '');
  const home = homedir();
  for (const needle of [home, home.replaceAll('\\', '/'), repoRoot, repoRoot.replaceAll('\\', '/'), ...extraPaths]) {
    if (needle && needle.length > 1) {
      out = out.split(needle).join(needle === home || needle === home.replaceAll('\\', '/') ? '<HOME>' : '<WORKSPACE>');
    }
  }
  out = out.replace(/\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g, '[REDACTED_GH_TOKEN]');
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]');
  out = out.replace(/\b(token|password|passwd|secret|api[_-]?key)(\s*[:=]\s*)(["']?)[^\s"',;]{6,}\3/gi, '$1$2[REDACTED]');
  return out;
}

export function resolveModuleSelection(rawFilter) {
  const validIds = MODULE_MATRIX.map(m => m.moduleId);
  if (!rawFilter || !String(rawFilter).trim()) {
    return MODULE_MATRIX;
  }
  const requested = String(rawFilter)
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (requested.length === 0) return MODULE_MATRIX;
  const unknown = requested.filter(id => !validIds.includes(id));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown module(s) in UNION_PLUGIN_MODULES: [${unknown.join(', ')}]. Valid 18 modules: [${validIds.join(', ')}]`,
    );
  }
  const selected = new Set(requested);
  return MODULE_MATRIX.filter(m => selected.has(m.moduleId));
}

function collectFilesRecursive(dir, suffix) {
  if (!existsSync(dir)) return [];
  const results = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...collectFilesRecursive(full, suffix));
    } else if (st.isFile() && entry.endsWith(suffix)) {
      results.push(full);
    }
  }
  return results.sort();
}

function runCommandAsync(cmd, args, { cwd = repoRoot, env = process.env, timeoutMs = 120000 } = {}) {
  return new Promise((resolveRun) => {
    const startedAt = Date.now();
    const child = spawn(cmd, args, {
      cwd,
      env,
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);

    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', chunk => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', err => {
      clearTimeout(timer);
      resolveRun({
        ok: false,
        exitCode: 1,
        durationMs: Date.now() - startedAt,
        stdout,
        stderr: `${stderr}\n${err.message}`.trim(),
        timedOut,
      });
    });
    child.on('close', code => {
      clearTimeout(timer);
      resolveRun({
        ok: !timedOut && code === 0,
        exitCode: timedOut ? 124 : (code ?? 1),
        durationMs: Date.now() - startedAt,
        stdout,
        stderr,
        timedOut,
      });
    });
  });
}

function runCommandSync(cmd, args, { cwd = repoRoot, env = process.env, timeout = 90000, shell = false } = {}) {
  const startedAt = Date.now();
  const res = spawnSync(cmd, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout,
    shell,
  });
  return {
    ok: res.status === 0 && !res.error,
    exitCode: res.status ?? 1,
    durationMs: Date.now() - startedAt,
    stdout: res.stdout || '',
    stderr: (res.stderr || '') + (res.error ? `\n${res.error.message}` : ''),
  };
}

function findPythonExecutable(env = process.env) {
  const candidates = env.UNION_PYTHON
    ? [env.UNION_PYTHON]
    : process.platform === 'win32'
      ? ['python', 'python3']
      : ['python3', 'python'];
  for (const candidate of candidates) {
    const res = runCommandSync(candidate, ['--version'], { env, timeout: 10000 });
    if (res.ok) return candidate;
  }
  return null;
}

export function probeBrowserRuntime(env = process.env) {
  if (env.UNION_SKIP_BROWSER === '1') {
    return { available: false, reason: 'Skipped by UNION_SKIP_BROWSER=1' };
  }
  const python = findPythonExecutable(env);
  if (!python) {
    return { available: false, reason: 'Python 3 executable not found in PATH' };
  }
  const check = runCommandSync(
    python,
    [
      '-I',
      '-B',
      '-c',
      [
        'import json, os',
        'from playwright.sync_api import sync_playwright',
        'with sync_playwright() as pw:',
        '    exe = pw.chromium.executable_path',
        '    if not exe or not os.path.exists(exe):',
        '        raise FileNotFoundError(f"Chromium binary missing at {exe}")',
        '    print(json.dumps({"executable": exe}))',
      ].join('\n'),
    ],
    { env, timeout: 20000 },
  );
  if (!check.ok) {
    return {
      available: false,
      python,
      reason: `Playwright/Chromium unavailable: ${sanitizeOutput((check.stderr || check.stdout).trim()).slice(-300)}`,
    };
  }
  if (process.platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY && env.UNION_ALLOW_HEADLESS_NO_DISPLAY !== '1') {
    // Playwright Chromium runs headless on Linux without DISPLAY if libs exist; probe actual launch quickly.
    const launchProbe = runCommandSync(
      python,
      [
        '-I',
        '-B',
        '-c',
        'from playwright.sync_api import sync_playwright\nwith sync_playwright() as pw:\n b = pw.chromium.launch()\n b.close()\n',
      ],
      { env, timeout: 20000 },
    );
    if (!launchProbe.ok) {
      return {
        available: false,
        python,
        reason: `Chromium headless launch unavailable without display: ${sanitizeOutput((launchProbe.stderr || launchProbe.stdout).trim()).slice(-300)}`,
      };
    }
  }
  return { available: true, python, reason: 'Playwright Chromium runtime available' };
}

export function probeVscodeHostRuntime(env = process.env) {
  if (env.UNION_SKIP_VSCODE_HOST === '1') {
    return { available: false, reason: 'Skipped by UNION_SKIP_VSCODE_HOST=1' };
  }
  const defaultCode =
    process.platform === 'darwin'
      ? '/Applications/Visual Studio Code.app/Contents/MacOS/Code'
      : '';
  const codeExe = env.VSCODE_EXECUTABLE || defaultCode;
  if (!codeExe || !existsSync(codeExe)) {
    return {
      available: false,
      reason: `Real VS Code host executable missing (${codeExe || 'VSCODE_EXECUTABLE unset'})`,
    };
  }
  if (process.platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) {
    return {
      available: false,
      codeExe,
      reason: 'Linux GUI display (DISPLAY/WAYLAND_DISPLAY) unavailable for real VS Code Extension Host',
    };
  }
  const browserProbe = probeBrowserRuntime({ ...env, UNION_SKIP_BROWSER: '0' });
  if (!browserProbe.available) {
    return {
      available: false,
      codeExe,
      reason: `Python Playwright required for VS Code CDP verification is unavailable: ${browserProbe.reason}`,
    };
  }
  return {
    available: true,
    codeExe,
    python: browserProbe.python,
    reason: 'Real VS Code host executable and Playwright CDP available',
  };
}

export function buildTierOutcome({ tier, available, reason, executedResult, strict = false }) {
  if (!available) {
    if (strict) {
      throw new Error(`Strict host tier mode enabled: ${tier} cannot be skipped (${reason})`);
    }
    return {
      tier,
      status: 'skipped',
      passed: false,
      skipped: true,
      reason,
      durationMs: 0,
      details: null,
    };
  }
  return {
    tier,
    status: executedResult.ok ? 'passed' : 'failed',
    passed: Boolean(executedResult.ok),
    skipped: false,
    reason: executedResult.ok ? 'Executed and passed on real runtime' : executedResult.reason,
    durationMs: executedResult.durationMs ?? 0,
    details: executedResult.details ?? null,
  };
}

async function runModuleUnitCheck(mod) {
  const dirPath = join(repoRoot, mod.vscodeDir);
  const pkg = JSON.parse(readFileSync(join(dirPath, 'package.json'), 'utf8'));
  const cleanEnv = { ...process.env };
  delete cleanEnv.NODE_TEST_CONTEXT;

  const commandsRun = [];
  let res;

  if (mod.moduleId === 'unidit' || mod.moduleId === 'unikeys') {
    const compile = await runCommandAsync('npm', ['run', 'compile'], {
      cwd: dirPath,
      env: cleanEnv,
      timeoutMs: 60000,
    });
    commandsRun.push('npm run compile');
    if (!compile.ok) {
      return {
        moduleId: mod.moduleId,
        directory: mod.vscodeDir,
        status: 'failed',
        durationMs: compile.durationMs,
        commandsRun,
        outputExcerpt: sanitizeOutput(`${compile.stdout}\n${compile.stderr}`).slice(-1500),
      };
    }
    const testRoot = mod.moduleId === 'unidit' ? join(dirPath, 'out', 'tests') : join(dirPath, 'out', 'vscode-unikeys', 'tests');
    const testFiles = collectFilesRecursive(testRoot, '.test.js');
    assert.ok(testFiles.length > 0, `${mod.vscodeDir}: expected compiled test files in ${testRoot}`);
    res = await runCommandAsync(process.execPath, ['--test', ...testFiles], {
      cwd: dirPath,
      env: cleanEnv,
      timeoutMs: 60000,
    });
    commandsRun.push(`node --test (${testFiles.length} files)`);
  } else if (mod.moduleId === 'unianki') {
    const compile = await runCommandAsync('npm', ['run', 'compile'], {
      cwd: dirPath,
      env: cleanEnv,
      timeoutMs: 60000,
    });
    commandsRun.push('npm run compile');
    if (!compile.ok) {
      return {
        moduleId: mod.moduleId,
        directory: mod.vscodeDir,
        status: 'failed',
        durationMs: compile.durationMs,
        commandsRun,
        outputExcerpt: sanitizeOutput(`${compile.stdout}\n${compile.stderr}`).slice(-1500),
      };
    }
    const verify = await runCommandAsync(process.execPath, ['scripts/verify-html.mjs'], {
      cwd: dirPath,
      env: cleanEnv,
      timeoutMs: 30000,
    });
    commandsRun.push('node scripts/verify-html.mjs');
    if (!verify.ok) {
      return {
        moduleId: mod.moduleId,
        directory: mod.vscodeDir,
        status: 'failed',
        durationMs: compile.durationMs + verify.durationMs,
        commandsRun,
        outputExcerpt: sanitizeOutput(`${verify.stdout}\n${verify.stderr}`).slice(-1500),
      };
    }
    const testFiles = collectFilesRecursive(join(dirPath, 'tests'), '.test.mjs');
    res = await runCommandAsync(process.execPath, ['--test', ...testFiles], {
      cwd: dirPath,
      env: cleanEnv,
      timeoutMs: 60000,
    });
    commandsRun.push(`node --test (${testFiles.length} files)`);
    res.durationMs += compile.durationMs + verify.durationMs;
  } else if (mod.moduleId === 'unipapers') {
    const typecheck = await runCommandAsync('npm', ['run', 'typecheck'], { cwd: dirPath, env: cleanEnv, timeoutMs: 60000 });
    commandsRun.push('npm run typecheck');
    if (!typecheck.ok) {
      return {
        moduleId: mod.moduleId,
        directory: mod.vscodeDir,
        status: 'failed',
        durationMs: typecheck.durationMs,
        commandsRun,
        outputExcerpt: sanitizeOutput(`${typecheck.stdout}\n${typecheck.stderr}`).slice(-1500),
      };
    }
    const build = await runCommandAsync('npm', ['run', 'build'], { cwd: dirPath, env: cleanEnv, timeoutMs: 60000 });
    commandsRun.push('npm run build');
    if (!build.ok) {
      return {
        moduleId: mod.moduleId,
        directory: mod.vscodeDir,
        status: 'failed',
        durationMs: typecheck.durationMs + build.durationMs,
        commandsRun,
        outputExcerpt: sanitizeOutput(`${build.stdout}\n${build.stderr}`).slice(-1500),
      };
    }
    res = await runCommandAsync('npm', ['test'], { cwd: dirPath, env: cleanEnv, timeoutMs: 60000 });
    commandsRun.push('npm test');
    res.durationMs += typecheck.durationMs + build.durationMs;
  } else if (mod.moduleId === 'unimap') {
    let extraMs = 0;
    const webviewIndex = join(dirPath, 'media', 'webview', 'index.html');
    if (!existsSync(webviewIndex) || process.env.UNION_FORCE_BUILD === '1') {
      const wv = await runCommandAsync('pnpm', ['run', 'build:vscode'], { cwd: repoRoot, env: cleanEnv, timeoutMs: 90000 });
      commandsRun.push('pnpm run build:vscode');
      extraMs += wv.durationMs;
      if (!wv.ok) {
        return {
          moduleId: mod.moduleId,
          directory: mod.vscodeDir,
          status: 'failed',
          durationMs: extraMs,
          commandsRun,
          outputExcerpt: sanitizeOutput(`${wv.stdout}\n${wv.stderr}`).slice(-1500),
        };
      }
    }
    const compile = await runCommandAsync('npm', ['run', 'compile'], { cwd: dirPath, env: cleanEnv, timeoutMs: 60000 });
    commandsRun.push('npm run compile');
    extraMs += compile.durationMs;
    if (!compile.ok) {
      return {
        moduleId: mod.moduleId,
        directory: mod.vscodeDir,
        status: 'failed',
        durationMs: extraMs,
        commandsRun,
        outputExcerpt: sanitizeOutput(`${compile.stdout}\n${compile.stderr}`).slice(-1500),
      };
    }
    res = await runCommandAsync('npm', ['test'], { cwd: dirPath, env: cleanEnv, timeoutMs: 60000 });
    commandsRun.push('npm test');
    res.durationMs += extraMs;
  } else if (mod.moduleId === 'unimcp') {
    const compile = await runCommandAsync('npm', ['run', 'compile'], { cwd: dirPath, env: cleanEnv, timeoutMs: 60000 });
    commandsRun.push('npm run compile');
    if (!compile.ok) {
      return {
        moduleId: mod.moduleId,
        directory: mod.vscodeDir,
        status: 'failed',
        durationMs: compile.durationMs,
        commandsRun,
        outputExcerpt: sanitizeOutput(`${compile.stdout}\n${compile.stderr}`).slice(-1500),
      };
    }
    res = await runCommandAsync('npm', ['test'], { cwd: dirPath, env: cleanEnv, timeoutMs: 60000 });
    commandsRun.push('npm test');
    res.durationMs += compile.durationMs;
  } else {
    assert.ok(pkg.scripts?.test, `${mod.vscodeDir} missing scripts.test`);
    res = await runCommandAsync('npm', ['test'], { cwd: dirPath, env: cleanEnv, timeoutMs: 90000 });
    commandsRun.push('npm test');
  }

  return {
    moduleId: mod.moduleId,
    directory: mod.vscodeDir,
    status: res.ok ? 'passed' : 'failed',
    durationMs: res.durationMs,
    commandsRun,
    outputExcerpt: res.ok ? '' : sanitizeOutput(`${res.stdout}\n${res.stderr}`).slice(-1500),
  };
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, () => next());
  await Promise.all(runners);
  return results;
}

const evidenceState = {
  schemaVersion: 1,
  group: 'basic/plugins',
  trackingIssue: 124,
  reviewIssue: 117,
  platform: `${process.platform}-${process.arch}`,
  nodeVersion: process.version,
  selectedModules: [],
  tiers: {
    pureLogic: {
      tier: 'pure-logic',
      status: 'pending',
      passed: false,
      checks: {},
    },
    headlessBrowser: null,
    realVscodeHost: null,
  },
};

test('Tier 1 (Pure Logic): 18 functional modules + vscode-union baseline matrix, entrypoints & command uniqueness', () => {
  const selected = resolveModuleSelection(process.env.UNION_PLUGIN_MODULES);
  evidenceState.selectedModules = selected.map(m => m.moduleId);

  const inventory = JSON.parse(readFileSync(join(repoRoot, 'scripts/platform/single-host/v2-inventory.json'), 'utf8'));
  const workflowCatalog = JSON.parse(readFileSync(join(repoRoot, 'examples/workflow-views/catalog.json'), 'utf8'));
  const unionPack = JSON.parse(readFileSync(join(repoRoot, 'vscode-union/package.json'), 'utf8'));
  const policySource = readFileSync(join(repoRoot, 'packages/uni-mcp/src/policy.ts'), 'utf8');

  assert.equal(MODULE_MATRIX.length, 18, 'Matrix must enumerate exactly 18 functional modules');
  assert.equal(inventory.baseline.functionalPackageCount, 18);
  assert.equal(inventory.baseline.memberPackageCount, 13);
  assert.equal(inventory.baseline.standalonePackageCount, 5);
  assert.equal(inventory.baseline.aggregatorPackageCount, 1);

  const declaredCommands = new Map();
  const invByModule = new Map(inventory.packages.map(p => [p.moduleId, p]));
  const matrixRecords = [];

  for (const mod of MODULE_MATRIX) {
    const extDir = join(repoRoot, mod.vscodeDir);
    assert.equal(existsSync(extDir), true, `Missing extension directory ${mod.vscodeDir}`);
    const pkg = JSON.parse(readFileSync(join(extDir, 'package.json'), 'utf8'));
    assert.equal(pkg.name, mod.moduleId);
    assert.equal(pkg.publisher, 'union');
    assert.ok(pkg.main, `${mod.vscodeDir} missing main entrypoint`);

    const invEntry = invByModule.get(mod.moduleId);
    assert.ok(invEntry, `Missing ${mod.moduleId} in v2-inventory.json`);
    assert.equal(invEntry.membership, mod.membership, `Membership mismatch for ${mod.moduleId}`);
    assert.equal(invEntry.directory, mod.vscodeDir, `Directory mismatch for ${mod.moduleId}`);

    for (const cmd of pkg.contributes?.commands || []) {
      assert.equal(
        declaredCommands.has(cmd.command),
        false,
        `Duplicate command "${cmd.command}" in ${mod.vscodeDir} (already declared by ${declaredCommands.get(cmd.command)})`,
      );
      declaredCommands.set(cmd.command, mod.moduleId);
    }

    if (mod.dshPlugin) {
      assert.equal(existsSync(join(repoRoot, mod.dshPlugin, 'package.json')), true, `Missing DSH plugin ${mod.dshPlugin}`);
      assert.equal(existsSync(join(repoRoot, mod.dshPlugin, 'lib', 'index.js')), true, `Missing built DSH plugin ${mod.dshPlugin}/lib/index.js`);
    }
    if (mod.workflowView) {
      assert.ok(Object.hasOwn(workflowCatalog, mod.workflowView), `Missing workflow view ${mod.workflowView} in catalog.json`);
    }
    for (const ns of mod.mcpNamespaces) {
      assert.ok(policySource.includes(`'${ns}'`), `Missing MCP namespace ${ns} in uni-mcp policy.ts`);
    }

    matrixRecords.push({
      moduleId: mod.moduleId,
      vscodeDir: mod.vscodeDir,
      membership: mod.membership,
      hasDshPlugin: Boolean(mod.dshPlugin),
      workflowView: mod.workflowView,
      mcpNamespaces: mod.mcpNamespaces,
      realHostRunner: mod.realHostRunner,
      commandsCount: (pkg.contributes?.commands || []).length,
    });
  }

  // Verify 2.0 19-VSIX baseline vs 2.1 single-host target distinction
  assert.equal(unionPack.name, 'union');
  assert.equal(unionPack.publisher, 'union');
  assert.equal(Array.isArray(unionPack.extensionPack), true);
  assert.equal(unionPack.extensionPack.length, 13, 'v2.0.0 baseline extensionPack covers 13 member modules');
  const retired = 'unidataset.rebuildVaultIndex';
  assert.equal(declaredCommands.has(retired), false);
  for (const mod of MODULE_MATRIX) {
    const commands = invByModule.get(mod.moduleId).contributions.commands;
    for (const { command } of commands) {
      if (command !== retired) assert.equal(declaredCommands.get(command), mod.moduleId, command);
    }
  }

  // Verify MCP server binary & workflow catalog parity
  assert.equal(existsSync(join(repoRoot, 'vscode-unimcp/bin/unimcp-mcp-server.js')), true);
  assert.equal(Object.keys(workflowCatalog).length, 12);

  evidenceState.tiers.pureLogic.checks.moduleMatrix = {
    status: 'passed',
    functionalModules: MODULE_MATRIX.length,
    aggregator: 'union',
    memberModules: 13,
    standaloneModules: 5,
    dshPlugins: matrixRecords.filter(r => r.hasDshPlugin).length,
    workflowViews: matrixRecords.filter(r => r.workflowView).length,
    declaredCommands: declaredCommands.size,
  };
});

test('Tier 1 (Pure Logic): per-module unit tests & compile across all selected vscode-* modules', { timeout: 120000 }, async () => {
  const selected = resolveModuleSelection(process.env.UNION_PLUGIN_MODULES);
  const results = await runWithConcurrency(selected, 4, runModuleUnitCheck);
  const failed = results.filter(r => r.status !== 'passed');

  evidenceState.tiers.pureLogic.checks.vscodeModules = {
    status: failed.length === 0 ? 'passed' : 'failed',
    total: results.length,
    passed: results.filter(r => r.status === 'passed').length,
    failed: failed.length,
    modules: results.map(r => ({
      moduleId: r.moduleId,
      directory: r.directory,
      status: r.status,
      durationMs: r.durationMs,
      commandsRun: r.commandsRun,
      ...(r.status === 'failed' ? { outputExcerpt: stripAnsi(r.outputExcerpt) } : {}),
    })),
  };

  assert.equal(
    failed.length,
    0,
    `Failed vscode-* modules (${failed.map(f => `${f.moduleId}@${f.directory}`).join(', ')}):\n` +
      failed.map(f => `[${f.moduleId}] (${f.commandsRun.join(' && ')})\n${f.outputExcerpt}`).join('\n---\n'),
  );
});

test('Tier 1 (Pure Logic): apps/unimap-desktop standalone workbench typecheck, build & offline bundle check', { timeout: 90000 }, () => {
  const desktopDir = join(repoRoot, 'apps/unimap-desktop');
  const typecheck = runCommandSync('pnpm', ['--filter', '@uni/unimap-desktop', 'run', 'typecheck'], {
    timeout: 60000,
    shell: process.platform === 'win32',
  });
  assert.equal(
    typecheck.ok,
    true,
    `apps/unimap-desktop typecheck failed:\n${sanitizeOutput(typecheck.stdout + '\n' + typecheck.stderr).slice(-2000)}`,
  );

  const build = runCommandSync('pnpm', ['--filter', '@uni/unimap-desktop', 'run', 'build'], {
    timeout: 90000,
    shell: process.platform === 'win32',
  });
  assert.equal(
    build.ok,
    true,
    `apps/unimap-desktop build failed:\n${sanitizeOutput(build.stdout + '\n' + build.stderr).slice(-2000)}`,
  );

  const distIndex = join(desktopDir, 'dist', 'index.html');
  assert.equal(existsSync(distIndex), true, 'Missing apps/unimap-desktop/dist/index.html');
  const html = readFileSync(distIndex, 'utf8');
  assert.equal(html.includes('localhost:5173'), false, 'Built workbench must not depend on Vite dev server');
  assert.equal(html.includes('vscode-webview:'), false, 'Built workbench must not depend on VS Code Webview');
  const assets = readdirSync(join(desktopDir, 'dist', 'assets'));
  assert.equal(assets.some(f => f.endsWith('.js')), true, 'Missing built JS bundle in apps/unimap-desktop/dist/assets');

  evidenceState.tiers.pureLogic.checks.unimapDesktop = {
    status: 'passed',
    typecheckMs: typecheck.durationMs,
    buildMs: build.durationMs,
    assetsCount: assets.length,
  };
});

test('Tier 1 (Pure Logic): stripAnsi & parseVitestSummary handle ANSI-colored CI Vitest output', () => {
  const coloredSummary = [
    '\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[32m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m',
    '\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m14 passed\u001b[39m\u001b[22m\u001b[90m (14)\u001b[39m',
  ].join('\n');
  assert.deepEqual(parseVitestSummary(coloredSummary), {
    testFilesPassed: 1,
    testsPassed: 14,
  });

  const plainSummary = ' Test Files  37 passed (37)\n      Tests  254 passed (254)\n';
  assert.deepEqual(parseVitestSummary(plainSummary), {
    testFilesPassed: 37,
    testsPassed: 254,
  });

  assert.deepEqual(parseVitestSummary('no summary present'), {
    testFilesPassed: 0,
    testsPassed: 0,
  });
});

test('Tier 1 (Pure Logic): root tests/ Vitest suite & scripts/platform/vsix/test_pack.py', { timeout: 90000 }, () => {
  const vitest = runCommandSync('pnpm', ['exec', 'vitest', 'run', '--maxWorkers=3'], {
    timeout: 90000,
    shell: process.platform === 'win32',
  });
  if (!vitest.ok) {
    evidenceState.tiers.pureLogic.checks.rootVitest = {
      status: 'failed',
      durationMs: vitest.durationMs,
      outputExcerpt: stripAnsi(sanitizeOutput(vitest.stdout + '\n' + vitest.stderr)).slice(-5000),
    };
  }
  assert.equal(
    vitest.ok,
    true,
    `Root Vitest suite failed:\n${sanitizeOutput(vitest.stdout + '\n' + vitest.stderr).slice(-2500)}`,
  );
  const { testFilesPassed, testsPassed } = parseVitestSummary(vitest.stdout);
  assert.ok(testFilesPassed > 0, 'Expected passing Vitest test files count');
  assert.ok(testsPassed > 0, 'Expected passing Vitest test count');

  const python = findPythonExecutable();
  assert.ok(python, 'Python 3 is required to run scripts/platform/vsix/test_pack.py');
  const packEnv = {
    PATH: process.env.PATH || '',
    LANG: process.env.LANG || 'en_US.UTF-8',
    TMPDIR: process.env.TMPDIR || '',
    HOME: process.env.HOME || '',
  };
  const testPack = runCommandSync(python, ['-B', 'scripts/platform/vsix/test_pack.py'], {
    env: packEnv,
    timeout: 30000,
  });
  assert.equal(
    testPack.ok,
    true,
    `scripts/platform/vsix/test_pack.py failed:\n${sanitizeOutput(testPack.stdout + '\n' + testPack.stderr).slice(-1500)}`,
  );

  evidenceState.tiers.pureLogic.checks.rootVitest = {
    status: 'passed',
    testFiles: testFilesPassed,
    tests: testsPassed,
    durationMs: vitest.durationMs,
  };
  evidenceState.tiers.pureLogic.checks.vsixTestPack = {
    status: 'passed',
    durationMs: testPack.durationMs,
  };
  const passed = ['moduleMatrix', 'vscodeModules', 'unimapDesktop', 'rootVitest', 'vsixTestPack']
    .every(name => evidenceState.tiers.pureLogic.checks[name]?.status === 'passed');
  evidenceState.tiers.pureLogic.status = passed ? 'passed' : 'failed';
  evidenceState.tiers.pureLogic.passed = passed;
});

test('Tier 1 (Negative Controls): reject unknown module filter and never mark skipped browser/host tiers as passed', () => {
  assert.throws(
    () => resolveModuleSelection('unimap,nonexistent-module'),
    /Unknown module\(s\) in UNION_PLUGIN_MODULES.*nonexistent-module/,
  );

  const missingBrowserProbe = probeBrowserRuntime({ ...process.env, UNION_SKIP_BROWSER: '1' });
  assert.equal(missingBrowserProbe.available, false);
  const skippedBrowser = buildTierOutcome({
    tier: 'headless-browser',
    available: missingBrowserProbe.available,
    reason: missingBrowserProbe.reason,
    strict: false,
  });
  assert.equal(skippedBrowser.status, 'skipped');
  assert.equal(skippedBrowser.passed, false);
  assert.equal(skippedBrowser.skipped, true);

  const missingVscodeProbe = probeVscodeHostRuntime({
    ...process.env,
    UNION_SKIP_VSCODE_HOST: '0',
    VSCODE_EXECUTABLE: '/nonexistent/path/to/Code',
  });
  assert.equal(missingVscodeProbe.available, false);
  const skippedVscode = buildTierOutcome({
    tier: 'real-vscode-host',
    available: missingVscodeProbe.available,
    reason: missingVscodeProbe.reason,
    strict: false,
  });
  assert.equal(skippedVscode.status, 'skipped');
  assert.equal(skippedVscode.passed, false);
  assert.equal(skippedVscode.skipped, true);

  assert.throws(
    () =>
      buildTierOutcome({
        tier: 'real-vscode-host',
        available: false,
        reason: missingVscodeProbe.reason,
        strict: true,
      }),
    /Strict host tier mode enabled/,
  );
});

test('Tier 2 (Headless Browser): scripts/platform/workflow-plugins.browser.py across 12 workflow views', { timeout: 90000 }, (t) => {
  const strict = process.env.UNION_STRICT_HOST_TIERS === '1';
  const probe = probeBrowserRuntime(process.env);
  if (!probe.available) {
    const outcome = buildTierOutcome({
      tier: 'headless-browser',
      available: false,
      reason: probe.reason,
      strict,
    });
    evidenceState.tiers.headlessBrowser = outcome;
    t.diagnostic(`[SKIPPED] headless-browser (passed=false): ${outcome.reason}`);
    assert.equal(outcome.status, 'skipped');
    assert.equal(outcome.passed, false);
    return;
  }

  assert.equal(
    existsSync(join(repoRoot, 'packages/view-sdk/dist/index.js')),
    true,
    'packages/view-sdk/dist/index.js must be built before workflow-plugins.browser.py',
  );

  const run = runCommandSync(probe.python, ['-I', '-B', 'scripts/platform/workflow-plugins.browser.py'], {
    timeout: 60000,
  });
  const lines = run.stdout
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  const outcome = buildTierOutcome({
    tier: 'headless-browser',
    available: true,
    strict,
    executedResult: {
      ok: run.ok && lines.length === 12,
      durationMs: run.durationMs,
      reason: run.ok ? '12/12 workflow views verified' : sanitizeOutput(`${run.stdout}\n${run.stderr}`).slice(-1500),
      details: {
        viewsVerified: lines.length,
        views: lines,
      },
    },
  });
  evidenceState.tiers.headlessBrowser = outcome;
  assert.equal(
    outcome.passed,
    true,
    `workflow-plugins.browser.py failed:\n${sanitizeOutput(run.stdout + '\n' + run.stderr).slice(-2000)}`,
  );
  assert.equal(lines.length, 12, `Expected 12 mounted workflow views, got ${lines.length}`);
});

test('Tier 3 (Real VS Code Host): cellReferences.py + native-host/run.py + check-host.py baseline check', { timeout: 180000 }, (t) => {
  const strict = process.env.UNION_STRICT_HOST_TIERS === '1';
  const probe = probeVscodeHostRuntime(process.env);
  if (!probe.available) {
    const outcome = buildTierOutcome({
      tier: 'real-vscode-host',
      available: false,
      reason: probe.reason,
      strict,
    });
    evidenceState.tiers.realVscodeHost = outcome;
    t.diagnostic(`[SKIPPED] real-vscode-host (passed=false): ${outcome.reason}`);
    assert.equal(outcome.status, 'skipped');
    assert.equal(outcome.passed, false);
    return;
  }

  const selected = resolveModuleSelection(process.env.UNION_PLUGIN_MODULES);
  const selectedIds = new Set(selected.map(m => m.moduleId));
  const hostChecks = {
    cellReferences: null,
    nativeHost: null,
    checkHostScriptSyntax: null,
  };

  // Validate check-host.py syntax & 4-entry alignment (uniidentity, uniskills, uniagents, unimcp)
  const checkHostPy = runCommandSync(probe.python, ['-m', 'py_compile', 'scripts/platform/vsix/check-host.py'], {
    timeout: 15000,
  });
  assert.equal(checkHostPy.ok, true, `check-host.py py_compile failed: ${checkHostPy.stderr}`);
  const checkHostSource = readFileSync(join(repoRoot, 'scripts/platform/vsix/check-host.py'), 'utf8');
  for (const id of ['uniidentity', 'uniskills', 'uniagents', 'unimcp']) {
    assert.equal(checkHostSource.includes(`'${id}'`), true, `check-host.py missing ${id}`);
  }
  hostChecks.checkHostScriptSyntax = { status: 'passed', entries: ['uniidentity', 'uniskills', 'uniagents', 'unimcp'] };

  let totalMs = checkHostPy.durationMs;
  const failures = [];

  if (selectedIds.has('unimap')) {
    const cellRef = runCommandSync(probe.python, ['-I', '-B', 'vscode-unimap/test/cellReferences.py'], {
      env: { ...process.env, VSCODE_EXECUTABLE: probe.codeExe },
      timeout: 60000,
    });
    totalMs += cellRef.durationMs;
    hostChecks.cellReferences = {
      status: cellRef.ok ? 'passed' : 'failed',
      durationMs: cellRef.durationMs,
      outputExcerpt: cellRef.ok ? '' : sanitizeOutput(`${cellRef.stdout}\n${cellRef.stderr}`).slice(-1500),
    };
    if (!cellRef.ok) {
      failures.push(`cellReferences.py failed:\n${hostChecks.cellReferences.outputExcerpt}`);
    }
  } else {
    hostChecks.cellReferences = { status: 'not_selected', reason: 'unimap excluded by UNION_PLUGIN_MODULES' };
  }

  const nativeCases = selected.filter(m => m.nativeHostCase).map(m => m.nativeHostCase);
  if (nativeCases.length > 0) {
    const nativeRun = runCommandSync(probe.python, ['-I', '-B', 'scripts/workflow/native-host/run.py', ...nativeCases], {
      env: { ...process.env, VSCODE_EXECUTABLE: probe.codeExe },
      timeout: 150000,
    });
    totalMs += nativeRun.durationMs;
    const passedCases = [];
    for (const line of stripAnsi(nativeRun.stdout).split(/\r?\n/)) {
      const m = /^PASS\s+(\S+)\s+(\S+)/.exec(line.trim());
      if (m) passedCases.push({ caseId: m[1], vscodeVersion: m[2] });
    }
    hostChecks.nativeHost = {
      status: nativeRun.ok && passedCases.length === nativeCases.length ? 'passed' : 'failed',
      expectedCases: nativeCases,
      passedCases,
      durationMs: nativeRun.durationMs,
      outputExcerpt: nativeRun.ok ? '' : sanitizeOutput(`${nativeRun.stdout}\n${nativeRun.stderr}`).slice(-1800),
    };
    if (hostChecks.nativeHost.status !== 'passed') {
      failures.push(`native-host/run.py failed:\n${hostChecks.nativeHost.outputExcerpt}`);
    }
  } else {
    hostChecks.nativeHost = { status: 'not_selected', reason: 'No native-host modules selected by UNION_PLUGIN_MODULES' };
  }

  const outcome = buildTierOutcome({
    tier: 'real-vscode-host',
    available: true,
    strict,
    executedResult: {
      ok: failures.length === 0,
      durationMs: totalMs,
      reason: failures.length === 0 ? 'Real VS Code Extension Host checks passed' : failures.join('\n'),
      details: hostChecks,
    },
  });
  evidenceState.tiers.realVscodeHost = outcome;
  assert.equal(outcome.passed, true, failures.join('\n'));
});

test.after((t) => {
  const canonical = JSON.stringify(evidenceState, null, 2);
  const evidenceSha256 = createHash('sha256').update(canonical, 'utf8').digest('hex');
  const payload = { ...evidenceState, evidenceSha256 };
  const summaryLine =
    `[TIER_EVIDENCE] pureLogic=${payload.tiers.pureLogic.status}(passed=${payload.tiers.pureLogic.passed}) ` +
    `headlessBrowser=${payload.tiers.headlessBrowser?.status ?? 'unrun'}(passed=${Boolean(payload.tiers.headlessBrowser?.passed)}) ` +
    `realVscodeHost=${payload.tiers.realVscodeHost?.status ?? 'unrun'}(passed=${Boolean(payload.tiers.realVscodeHost?.passed)}) ` +
    `modules=${payload.selectedModules.length}/18 sha256=${evidenceSha256.slice(0, 12)}`;
  t.diagnostic(summaryLine);
  const outFile = process.env.UNION_PLUGINS_EVIDENCE_OUT;
  if (outFile) {
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  }
});
