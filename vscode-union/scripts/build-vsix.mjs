#!/usr/bin/env node
/**
 * Build & verify the single-host `union.union` VSIX package (OPEN-1.d, Refs #80).
 *
 * Keeps `vscode-union/package.json` (v2.0.0 extensionPack baseline) and
 * `scripts/platform/vsix/pack.py` (19-VSIX legacy pipeline) untouched.
 * Synthesizes `package.single-host.json` into an isolated staging directory,
 * compiles `src/extension.ts` + 18 lazy `src/builtins/<id>.ts` modules with esbuild,
 * packages with locked `vsce 3.9.2`, inspects the VSIX archive, and emits SHA-256.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  stageSynthesizedAssets,
  validateAndSynthesizeManifest,
} from '../../scripts/platform/single-host/synthesize-manifest.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const UNION_DIR = path.resolve(HERE, '..');
export const REPO_ROOT = path.resolve(UNION_DIR, '..');
export const DEFAULT_VERSION = '2.1.0';
export const DEFAULT_OUT_DIR = path.join(UNION_DIR, 'dist');
export const VSCE_BIN = path.join(REPO_ROOT, 'vscode-unipapers', 'node_modules', '.bin', 'vsce');

const BUILTIN_MODULE_IDS = [
  'uniagents',
  'unianki',
  'unichem',
  'unidata',
  'unidesign',
  'unidit',
  'uniidentity',
  'unikeys',
  'unilab',
  'unimanager',
  'unimap',
  'unimcp',
  'unioffice',
  'unipapers',
  'unisearch',
  'uniskills',
  'unistorage',
  'unitime',
];

function resolveEsbuild() {
  const req = createRequire(path.join(REPO_ROOT, 'package.json'));
  return req('esbuild');
}

function copyCheckedRegularFile(src, dst) {
  const st = fs.lstatSync(src, { throwIfNoEntry: false });
  if (!st || !st.isFile() || st.isSymbolicLink()) {
    throw new Error(`Missing or symlinked build input: ${src}`);
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

function findPython() {
  for (const cand of process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']) {
    try {
      execFileSync(cand, ['--version'], { stdio: 'ignore' });
      return cand;
    } catch {
      // try next
    }
  }
  throw new Error('Python 3 is required to inspect VSIX ZIP archive');
}

export function inspectSingleHostVsix(vsixPath, expectedVersion) {
  const python = findPython();
  const script = `
import json, re, sys, zipfile
from pathlib import PurePosixPath
from xml.etree import ElementTree

vsix_path, expected_version = sys.argv[1], sys.argv[2]
BLOCKED = {'.vscode', '.git', 'node_modules', 'test', 'tests', 'scripts', '__pycache__'}
EXCLUDE = {'.ts', '.tsx', '.map', '.env', '.py', '.db', '.pem', '.lock', '.sqlite', '.key', '.log', '.vsix'}
SENSITIVE = re.compile(
    rb'-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|'
    rb'\\b(?:gh[pousr]_[a-zA-Z0-9]{32,}|github_pat_[a-zA-Z0-9_]{60,}|AKIA[A-Z0-9]{16}|sk-(?:proj-)?[A-Za-z0-9_-]{36,})\\b|'
    rb'(?:/Users/|/home/)[^/\\s]+/(?:\\.union/|\\.ssh/|Documents/Codex/)'
)

with zipfile.ZipFile(vsix_path) as z:
    names = z.namelist()
    assert len({n.casefold() for n in names}) == len(names), 'Case-insensitive duplicate ZIP entry'
    assert z.testzip() is None, 'Corrupted ZIP entry'
    for info in z.infolist():
        p = PurePosixPath(info.filename)
        assert p.as_posix() == info.filename and ':' not in info.filename and not p.is_absolute(), f'Unsafe path: {info.filename}'
        assert '..' not in p.parts and '\\\\' not in info.filename, f'Path traversal: {info.filename}'
        assert (info.external_attr >> 16) & 0o170000 != 0o120000, f'Symlink in VSIX: {info.filename}'
        if info.filename in ('[Content_Types].xml', 'extension.vsixmanifest'):
            continue
        assert p.parts[0] == 'extension', f'Outside extension/: {info.filename}'
        assert not any(part.startswith('.') for part in p.parts), f'Hidden segment: {info.filename}'
        assert not (set(p.parts) & BLOCKED), f'Blocked segment: {info.filename}'
        assert p.suffix not in EXCLUDE, f'Blocked suffix: {info.filename}'
        assert p.name not in ('package-lock.json', 'pnpm-lock.yaml', 'tsconfig.json', 'esbuild.mjs'), f'Unrelated file: {info.filename}'
        data = z.read(info)
        if SENSITIVE.search(data):
            raise ValueError(f'Sensitive token or personal path in {info.filename}')

    meta = json.loads(z.read('extension/package.json'))
    assert meta['publisher'] == 'union' and meta['name'] == 'union', 'Invalid extension identity'
    assert meta['version'] == expected_version, f'Unexpected version {meta["version"]}'
    assert meta.get('main') == './dist/extension.js', 'Missing single-host main entrypoint'
    assert 'extensionPack' not in meta, 'Single-host VSIX must not contain extensionPack'
    assert '*' not in meta.get('activationEvents', []), 'Single-host VSIX must not use eager "*" activation'
    assert meta.get('unionHost', {}).get('kind') == 'single-host', 'Missing unionHost metadata'

    identity = ElementTree.fromstring(z.read('extension.vsixmanifest')).find('.//{*}Identity')
    assert identity is not None
    assert identity.get('Id') == 'union' and identity.get('Publisher') == 'union' and identity.get('Version') == expected_version

    lower_names = {n.lower(): n for n in names}
    assert any(k in lower_names and b'MIT License' in z.read(lower_names[k]) for k in ('extension/license.txt', 'extension/license')), 'Missing MIT LICENSE'
    assert 'extension/readme.md' in lower_names, 'Missing README.md'

    required = [
        'extension/notices/cordis-LICENSE.txt',
        'extension/dist/extension.js',
        'extension/dist/manifest-report.json',
        'extension/' + meta['icon'].removeprefix('./'),
    ]
    for mod in json.loads(z.read('extension/dist/manifest-report.json'))['moduleRegistry']:
        required.append(f'extension/dist/builtins/{mod["moduleId"]}.js')
    for path_item in re.findall(r'(?:modules|media)/[\\w/.-]+', json.dumps(meta.get('contributes', {}))):
        required.append('extension/' + path_item)

    name_set = set(names)
    for req in sorted(set(required)):
        assert req in name_set and z.getinfo(req).file_size > 0, f'Missing or empty required VSIX entry: {req}'

    ext_code = z.read('extension/dist/extension.js').decode('utf-8', errors='replace')
    assert 'src/builtins/' not in ext_code, 'extension.js must not inline src/builtins/*'

    print(json.dumps({
        'entryCount': len(names),
        'commands': len(meta['contributes']['commands']),
        'views': sum(len(v) for v in meta['contributes']['views'].values()),
        'customEditors': len(meta['contributes']['customEditors']),
        'languages': len(meta['contributes']['languages']),
        'activationEvents': len(meta['activationEvents']),
    }))
`;
  const out = execFileSync(python, ['-I', '-B', '-c', script, vsixPath, expectedVersion], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return JSON.parse(out.trim());
}

export async function buildSingleHostVsix(options = {}) {
  const repoRoot = path.resolve(options.repoRoot || REPO_ROOT);
  const unionDir = path.join(repoRoot, 'vscode-union');
  const version = options.version || DEFAULT_VERSION;
  const compileOnly = options.compileOnly === true;
  const outDir = path.resolve(options.outDir || DEFAULT_OUT_DIR);
  const outVsix = path.resolve(options.outVsix || path.join(outDir, `union.union-${version}.vsix`));

  const sdkDist = path.join(repoRoot, 'packages', 'subplugin-sdk', 'dist', 'index.js');
  const gatewayDist = path.join(repoRoot, 'packages', 'gateway-client', 'dist', 'index.js');
  if (!fs.existsSync(sdkDist) || !fs.existsSync(gatewayDist)) {
    throw new Error(
      'Missing compiled workspace packages (@uni/subplugin-sdk or @uni/gateway-client). ' +
        "Run `pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build` first.",
    );
  }

  const synth = validateAndSynthesizeManifest({
    repoRoot,
    mainEntrypoint: './dist/extension.js',
  });
  if (!synth.ok) {
    const first = synth.errors[0];
    throw new Error(`Manifest synthesis failed (${first.code}): ${first.message}`);
  }

  const singleHostPkg = {
    ...synth.manifest,
    displayName: 'Union (Single-Host Workbench)',
    description:
      'Union 2.1 single-host VS Code extension integrating all 18 Uni-family modules via @uni/subplugin-sdk lazy loading.',
    version,
    main: './dist/extension.js',
    unionHost: {
      kind: 'single-host',
      schemaVersion: 1,
      baselineVersion: synth.manifest.version,
      manifestSha256: synth.manifestSha256,
    },
  };
  delete singleHostPkg.extensionPack;
  delete singleHostPkg.scripts;
  delete singleHostPkg.devDependencies;
  delete singleHostPkg.dependencies;
  delete singleHostPkg.packageManager;
  delete singleHostPkg.__metadata;

  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'union-single-host-build-'));
  const stageDir = compileOnly ? outDir : path.join(workRoot, 'stage');
  const envHome = path.join(workRoot, 'home');
  fs.mkdirSync(stageDir, { recursive: true });
  fs.mkdirSync(envHome, { recursive: true });

  try {
    // 1. Write synthesized single-host manifest, report, NLS bundles, and staged assets
    fs.writeFileSync(
      path.join(stageDir, compileOnly ? 'package.single-host.json' : 'package.json'),
      `${JSON.stringify(singleHostPkg, null, 2)}\n`,
      'utf8',
    );
    const reportDir = path.join(stageDir, 'dist');
    fs.mkdirSync(reportDir, { recursive: true });
    fs.writeFileSync(
      path.join(reportDir, 'manifest-report.json'),
      `${JSON.stringify(
        {
          manifestSha256: synth.manifestSha256,
          ok: synth.ok,
          moduleRegistry: synth.moduleRegistry,
          commandOwnership: synth.commandOwnership,
          provenance: synth.provenance,
          reconciliation: synth.reconciliation,
          staticLimitations: synth.staticLimitations,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    for (const [nlsName, bundle] of Object.entries(synth.nlsBundles)) {
      fs.writeFileSync(path.join(stageDir, nlsName), `${JSON.stringify(bundle, null, 2)}\n`, 'utf8');
    }
    stageSynthesizedAssets(synth, stageDir);

    // 2. Copy icon, license, README, and Cordis license notice
    const unionIconRel = (singleHostPkg.icon || 'media/union-128.png').replace(/^\.\//, '');
    copyCheckedRegularFile(path.join(unionDir, unionIconRel), path.join(stageDir, unionIconRel));
    copyCheckedRegularFile(path.join(unionDir, 'LICENSE'), path.join(stageDir, 'LICENSE'));
    copyCheckedRegularFile(
      path.join(repoRoot, 'THIRD_PARTY_NOTICES', 'cordis-LICENSE'),
      path.join(stageDir, 'notices', 'cordis-LICENSE.txt'),
    );

    if (!compileOnly) {
      const singleHostReadme = [
        '# Union (Single-Host Workbench)',
        '',
        `Version: ${version} (baseline inventory v${synth.manifest.version}, sha256: ${synth.manifestSha256.slice(0, 12)})`,
        '',
        'Union 2.1 single-host VS Code extension integrating 18 Uni-family modules on an isolated Cordis frontend host (`@uni/subplugin-sdk`) with on-demand lazy activation.',
        '',
        '- Empty window startup loads `0` functional modules.',
        '- Commands, views, custom editors, and language files lazily load only the target module once.',
        '- Per-workspace module disablement and error isolation prevent failing modules from blocking sibling modules.',
        '',
      ].join('\n');
      fs.writeFileSync(path.join(stageDir, 'README.md'), singleHostReadme, 'utf8');
    }

    // 3. Bundle host entrypoint (`dist/extension.js`) & 18 separate lazy builtin entrypoints (`dist/builtins/<id>.js`)
    const esbuild = resolveEsbuild();
    const alias = {
      '@uni/subplugin-sdk': sdkDist,
      '@uni/gateway-client': gatewayDist,
    };

    await esbuild.build({
      entryPoints: [path.join(unionDir, 'src', 'extension.ts')],
      bundle: true,
      platform: 'node',
      target: 'node18',
      format: 'cjs',
      external: ['vscode'],
      sourcemap: false,
      minify: false,
      alias,
      outfile: path.join(reportDir, 'extension.js'),
      logLevel: 'silent',
    });

    const builtinEntries = Object.fromEntries(
      BUILTIN_MODULE_IDS.map((id) => [id, path.join(unionDir, 'src', 'builtins', `${id}.ts`)]),
    );
    await esbuild.build({
      entryPoints: builtinEntries,
      bundle: true,
      platform: 'node',
      target: 'node18',
      format: 'cjs',
      external: ['vscode'],
      sourcemap: false,
      minify: false,
      alias,
      outdir: path.join(reportDir, 'builtins'),
      logLevel: 'silent',
    });

    if (compileOnly) {
      return {
        ok: true,
        compileOnly: true,
        outDir: stageDir,
        manifestSha256: synth.manifestSha256,
        builtinCount: BUILTIN_MODULE_IDS.length,
      };
    }

    // 4. Package with locked vsce 3.9.2 offline
    if (!fs.existsSync(VSCE_BIN)) {
      throw new Error(`Locked vsce binary not found at ${VSCE_BIN}`);
    }
    const vsceEnv = {
      PATH: process.env.PATH || '',
      HOME: envHome,
      TMPDIR: envHome,
      NODE_ENV: 'production',
      VSCE_STORE: 'file',
      npm_config_offline: 'true',
      npm_config_update_notifier: 'false',
      CI: '1',
      LANG: 'en_US.UTF-8',
      XDG_CONFIG_HOME: path.join(envHome, '.config'),
    };
    const vsceVersion = execFileSync(VSCE_BIN, ['--version'], {
      cwd: workRoot,
      env: vsceEnv,
      encoding: 'utf8',
    }).trim();
    if (vsceVersion !== '3.9.2') {
      throw new Error(`Expected locked vsce 3.9.2, got ${vsceVersion}`);
    }

    fs.mkdirSync(path.dirname(outVsix), { recursive: true });
    if (fs.existsSync(outVsix)) {
      fs.rmSync(outVsix, { force: true });
    }

    const baseContentUrl = `https://github.com/Phenol1145/Union/blob/v${version}/vscode-union/`;
    const baseImagesUrl = `https://raw.githubusercontent.com/Phenol1145/Union/v${version}/vscode-union/`;
    execFileSync(
      VSCE_BIN,
      [
        'package',
        '--no-dependencies',
        '--allow-missing-repository',
        '--baseContentUrl',
        baseContentUrl,
        '--baseImagesUrl',
        baseImagesUrl,
        '--out',
        outVsix,
      ],
      {
        cwd: stageDir,
        env: vsceEnv,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    // 5. Inspect packaged VSIX & emit SHA-256 + build report
    const inspection = inspectSingleHostVsix(outVsix, version);
    const vsixBytes = fs.readFileSync(outVsix);
    const vsixSha256 = createHash('sha256').update(vsixBytes).digest('hex');

    fs.writeFileSync(`${outVsix}.sha256`, `${vsixSha256}  ${path.basename(outVsix)}\n`, 'utf8');
    const buildReportPath = path.join(path.dirname(outVsix), 'vsix-build-report.json');
    const buildReport = {
      schemaVersion: 1,
      extensionId: 'union.union',
      version,
      vsceVersion,
      vsixPath: outVsix,
      vsixFile: path.basename(outVsix),
      vsixBytes: vsixBytes.length,
      vsixSha256,
      manifestSha256: synth.manifestSha256,
      builtinModules: BUILTIN_MODULE_IDS,
      inspection,
    };
    fs.writeFileSync(buildReportPath, `${JSON.stringify(buildReport, null, 2)}\n`, 'utf8');

    return {
      ok: true,
      compileOnly: false,
      ...buildReport,
      buildReportPath,
    };
  } finally {
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
}

function parseArgs(argv) {
  const opts = {
    compileOnly: false,
    json: false,
    help: false,
    version: DEFAULT_VERSION,
    outDir: DEFAULT_OUT_DIR,
    outVsix: undefined,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--compile-only') opts.compileOnly = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--version') opts.version = argv[++i];
    else if (arg === '--out-dir') opts.outDir = path.resolve(argv[++i]);
    else if (arg === '--out') opts.outVsix = path.resolve(argv[++i]);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

async function runCli(argv) {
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
        'Usage: node vscode-union/scripts/build-vsix.mjs [options]',
        '',
        'Options:',
        '  --out <file>       Output .vsix file path (default: vscode-union/dist/union.union-<version>.vsix)',
        '  --out-dir <dir>    Output directory when --out is omitted (default: vscode-union/dist)',
        '  --version <ver>    Single-host package version (default: 2.1.0)',
        '  --compile-only     Compile extension.js & builtins without invoking vsce',
        '  --json             Emit JSON build report',
      ].join('\n') + '\n',
    );
    return 0;
  }

  try {
    const res = await buildSingleHostVsix(opts);
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    } else if (res.compileOnly) {
      process.stdout.write(
        `OK: compiled single-host extension + ${res.builtinCount} lazy builtins to ${res.outDir}\n`,
      );
    } else {
      process.stdout.write(
        `OK: packaged ${res.vsixFile} (${res.vsixBytes} bytes, sha256: ${res.vsixSha256}, ` +
          `${res.inspection.commands} commands, ${res.inspection.views} views, ${res.inspection.customEditors} customEditors)\n`,
      );
    }
    return 0;
  } catch (err) {
    process.stderr.write(`FAILED: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  process.exitCode = await runCli(process.argv.slice(2));
}
