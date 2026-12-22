#!/usr/bin/env node
/**
 * Build-time manifest synthesis & asset staging entrypoint for `vscode-union`.
 *
 * Keeps `vscode-union/package.json` (the v2.0.0 extensionPack baseline) untouched
 * until #80 switches the VSIX entrypoint, emitting the validated single-host
 * `union.union` manifest and report into `vscode-union/dist/` (or `--out <dir>`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_OUTPUT_DIR,
  ManifestSynthesisError,
  validateAndSynthesizeManifest,
  writeSynthesizedOutputs,
} from '../../scripts/platform/single-host/synthesize-manifest.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_UNION_DIR = path.resolve(HERE, '..');
export const DEFAULT_REPO_ROOT = path.resolve(DEFAULT_UNION_DIR, '..');

export function buildUnionManifest(options = {}) {
  const repoRoot = path.resolve(options.repoRoot || DEFAULT_REPO_ROOT);
  const outDir = path.resolve(options.outDir || DEFAULT_OUTPUT_DIR);
  const write = options.write === true;
  const stageAssets = options.stageAssets === true;

  const result = validateAndSynthesizeManifest({
    inventory: options.inventory,
    inventoryPath: options.inventoryPath,
    mainEntrypoint: options.mainEntrypoint || './dist/extension.js',
    reconcileInventory: options.reconcileInventory,
    repoRoot,
  });

  if (!result.ok) {
    return {
      errors: result.errors,
      manifestSha256: null,
      ok: false,
      outDir,
      reconciliation: result.reconciliation,
      written: [],
    };
  }

  const manifestOut = path.join(outDir, 'package.single-host.json');
  const reportOut = path.join(outDir, 'manifest-report.json');
  let written = [];

  if (write) {
    written = writeSynthesizedOutputs(result, {
      assetsOutDir: outDir,
      manifestOut,
      nlsOutDir: outDir,
      reportOut,
      stageAssets,
    });
  } else if (fs.existsSync(manifestOut)) {
    const existing = fs.readFileSync(manifestOut, 'utf8');
    const expected = `${JSON.stringify(result.manifest, null, 2)}\n`;
    if (existing !== expected) {
      return {
        errors: [
          {
            code: 'STALE_MANIFEST',
            message: `Existing ${manifestOut} differs from current synthesis output; rerun with --write`,
            moduleId: null,
            path: manifestOut,
          },
        ],
        manifestSha256: result.manifestSha256,
        ok: false,
        outDir,
        reconciliation: result.reconciliation,
        written: [],
      };
    }
  }

  return {
    assetCount: result.assetMappings.length,
    errors: [],
    legalShares: result.legalShares,
    manifest: result.manifest,
    manifestOut,
    manifestSha256: result.manifestSha256,
    moduleCount: result.moduleRegistry.length,
    ok: true,
    outDir,
    reconciliation: result.reconciliation,
    reportOut,
    written,
  };
}

function parseArgs(argv) {
  const opts = {
    check: false,
    help: false,
    json: false,
    outDir: DEFAULT_OUTPUT_DIR,
    repoRoot: DEFAULT_REPO_ROOT,
    stageAssets: false,
    write: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check') opts.check = true;
    else if (arg === '--write') opts.write = true;
    else if (arg === '--stage-assets') opts.stageAssets = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--out') opts.outDir = path.resolve(argv[++i]);
    else if (arg === '--repo') opts.repoRoot = path.resolve(argv[++i]);
    else throw new ManifestSynthesisError('CLI_USAGE', `Unknown argument: ${arg}`);
  }
  if (!opts.write && !opts.check) opts.check = true;
  return opts;
}

function runCli(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    return 2;
  }
  if (opts.help) {
    process.stdout.write(
      [
        'Usage: node vscode-union/scripts/build-manifest.mjs [--check | --write] [options]',
        '',
        'Options:',
        '  --check          Validate single-host synthesis (default)',
        '  --write          Emit package.single-host.json and manifest-report.json to --out',
        '  --stage-assets   Copy rewritten module assets into <out>/modules/<moduleId>/',
        '  --out <dir>      Output directory (default: vscode-union/dist)',
        '  --repo <dir>     Repository root (default: Union repo root)',
        '  --json           Emit JSON summary',
      ].join('\n') + '\n'
    );
    return 0;
  }

  const res = buildUnionManifest(opts);
  if (!res.ok) {
    if (opts.json) {
      process.stdout.write(`${JSON.stringify({ ok: false, errors: res.errors }, null, 2)}\n`);
    } else {
      process.stderr.write(`FAILED: ${res.errors.length} build-manifest error(s):\n`);
      for (const e of res.errors) {
        process.stderr.write(`  [${e.code}] ${e.path}: ${e.message}\n`);
      }
    }
    return 1;
  }

  if (opts.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          assetCount: res.assetCount,
          manifestOut: res.manifestOut,
          manifestSha256: res.manifestSha256,
          moduleCount: res.moduleCount,
          ok: true,
          outDir: res.outDir,
          reconciliation: res.reconciliation,
          reportOut: res.reportOut,
          writtenCount: res.written.length,
        },
        null,
        2
      )}\n`
    );
  } else {
    process.stdout.write(
      `OK: vscode-union single-host manifest verified (${res.moduleCount} modules, ` +
        `${res.reconciliation.actualCounts.commands} commands, ` +
        `${res.assetCount} assets, sha256: ${res.manifestSha256})\n`
    );
  }
  return 0;
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  process.exitCode = runCli(process.argv.slice(2));
}
