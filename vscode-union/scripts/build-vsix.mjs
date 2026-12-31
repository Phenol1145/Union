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

const REQUIRED_NOTICE_FILES = [
  'notices/cordis-LICENSE.txt',
  'notices/cosmokit-LICENSE.txt',
  'notices/highlightjs-LICENSE.txt',
  'notices/katex-LICENSE.txt',
  'notices/kityminder-LICENSE.txt',
  'notices/onelook-union-root-LICENSE.txt',
  'notices/unidit-LICENSE.txt',
  'notices/unidoc-LICENSE.txt',
  'notices/unimcp-LICENSE.txt',
  'notices/unipapers-LICENSE.txt',
];

const EXTRA_MODULE_RUNTIME_ASSETS = [
  {
    src: path.join('vscode-unikeys', 'media', 'editor.html'),
    dst: path.posix.join('modules', 'unikeys', 'media', 'editor.html'),
  },
];

function resolveEsbuild() {
  const req = createRequire(path.join(REPO_ROOT, 'package.json'));
  return req('esbuild');
}

function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

function resolvePackageLicense(fromPkgJsonPath, pkgName) {
  const req = createRequire(fromPkgJsonPath);
  const pkgJsonReal = fs.realpathSync(req.resolve(`${pkgName}/package.json`));
  const pkgDir = path.dirname(pkgJsonReal);
  for (const cand of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license', 'License.md']) {
    const p = path.join(pkgDir, cand);
    if (fs.existsSync(p) && fs.lstatSync(p).isFile()) {
      return p;
    }
  }
  throw new Error(`Missing LICENSE file for bundled package ${pkgName} at ${pkgDir}`);
}

function readPnpmVersion(repoRoot) {
  try {
    return execFileSync('pnpm', ['--version'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

function readGitProvenance(repoRoot) {
  try {
    const gitCommit = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const statusOut = execFileSync('git', ['-C', repoRoot, 'status', '--porcelain'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return {
      gitCommit: /^[0-9a-f]{40}$/.test(gitCommit) ? gitCommit : null,
      gitDirty: statusOut.trim().length > 0,
    };
  } catch {
    return { gitCommit: null, gitDirty: null };
  }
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
    assert 'onCommand:type' not in meta.get('activationEvents', []), 'Single-host VSIX must not declare onCommand:type'
    assert meta.get('unionHost', {}).get('kind') == 'single-host', 'Missing unionHost metadata'

    identity = ElementTree.fromstring(z.read('extension.vsixmanifest')).find('.//{*}Identity')
    assert identity is not None
    assert identity.get('Id') == 'union' and identity.get('Publisher') == 'union' and identity.get('Version') == expected_version

    lower_names = {n.lower(): n for n in names}
    assert any(k in lower_names and b'MIT License' in z.read(lower_names[k]) for k in ('extension/license.txt', 'extension/license')), 'Missing MIT LICENSE'
    assert 'extension/readme.md' in lower_names, 'Missing README.md'
    assert 'extension/third_party_notices.md' in lower_names, 'Missing THIRD_PARTY_NOTICES.md'
    assert z.getinfo(lower_names['extension/third_party_notices.md']).file_size > 0, 'Empty THIRD_PARTY_NOTICES.md'

    report = json.loads(z.read('extension/dist/manifest-report.json'))
    assert 'type' not in report.get('commandOwnership', {}), 'manifest-report.json must not hijack VS Code type command'
    mods = report.get('moduleRegistry', [])
    assert len(mods) == 18, f'Expected 18 registered modules, got {len(mods)}'
    deltas = report.get('reconciliation', {}).get('deltas', {})
    assert deltas and all(v == 0 for v in deltas.values()), f'Inventory reconciliation deltas non-zero: {deltas}'

    required = [
        'extension/notices/cordis-LICENSE.txt',
        'extension/notices/cosmokit-LICENSE.txt',
        'extension/notices/highlightjs-LICENSE.txt',
        'extension/notices/katex-LICENSE.txt',
        'extension/notices/kityminder-LICENSE.txt',
        'extension/notices/onelook-union-root-LICENSE.txt',
        'extension/notices/unidit-LICENSE.txt',
        'extension/notices/unidoc-LICENSE.txt',
        'extension/notices/unimcp-LICENSE.txt',
        'extension/notices/unipapers-LICENSE.txt',
        'extension/modules/unikeys/media/editor.html',
        'extension/modules/unimcp/bin/unimcp-mcp-server.js',
        'extension/dist/pdfjs/pdf.mjs',
        'extension/dist/pdfjs/pdf.worker.mjs',
        'extension/dist/pdfjs/pdfReader.mjs',
        'extension/dist/pdfjs/LICENSE.txt',
        'extension/dist/map/index.html',
        'extension/dist/map/sidebar.html',
        'extension/dist/map/mermaid.min.js',
        'extension/dist/map/mermaid-LICENSE.txt',
        'extension/dist/extension.js',
        'extension/dist/unigateway-dynamic.mjs',
        'extension/dist/manifest-report.json',
        'extension/' + meta['icon'].removeprefix('./'),
    ]
    for mod in mods:
        builtin_entry = f'extension/dist/builtins/{mod["moduleId"]}.js'
        required.append(builtin_entry)
        if builtin_entry in names:
            bdata = z.read(builtin_entry)
            assert b'Single-Host Skeleton' not in bdata and b'SKELETON_STUB' not in bdata, f'Unmigrated skeleton in {builtin_entry}'
    for path_item in re.findall(r'(?:modules|media)/[\\w/.-]+', json.dumps(meta.get('contributes', {}))):
        required.append('extension/' + path_item)

    for suffix in ('.js', '.css'):
        assert any(n.startswith('extension/dist/map/assets/') and n.endswith(suffix) for n in names), f'Missing UniMap {suffix}'
    name_set = set(names)
    for req in sorted(set(required)):
        assert req in name_set and z.getinfo(req).file_size > 0, f'Missing or empty required VSIX entry: {req}'

    ext_code = z.read('extension/dist/extension.js').decode('utf-8', errors='replace')
    assert 'src/builtins/' not in ext_code, 'extension.js must not inline src/builtins/*'

    print(json.dumps({
        'entryCount': len(names),
        'moduleCount': len(mods),
        'commands': len(meta['contributes']['commands']),
        'menuItems': report['reconciliation']['actualCounts']['menuItems'],
        'keybindings': report['reconciliation']['actualCounts']['keybindings'],
        'views': sum(len(v) for v in meta['contributes']['views'].values()),
        'viewContainers': report['reconciliation']['actualCounts']['viewContainers'],
        'customEditors': len(meta['contributes']['customEditors']),
        'configurationProperties': report['reconciliation']['actualCounts']['configurationProperties'],
        'languages': len(meta['contributes']['languages']),
        'grammars': len(meta['contributes']['grammars']),
        'activationEvents': len(meta['activationEvents']),
        'noticesCount': len([n for n in names if n.startswith('extension/notices/')]),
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

    // 2. Copy icon, license, THIRD_PARTY_NOTICES.md, bundled notices, and extra module runtime assets
    const unionIconRel = (singleHostPkg.icon || 'media/union-128.png').replace(/^\.\//, '');
    copyCheckedRegularFile(path.join(unionDir, unionIconRel), path.join(stageDir, unionIconRel));
    copyCheckedRegularFile(path.join(unionDir, 'LICENSE'), path.join(stageDir, 'LICENSE'));
    const noticesDocSrc = fs.existsSync(path.join(unionDir, 'THIRD_PARTY_NOTICES.md'))
      ? path.join(unionDir, 'THIRD_PARTY_NOTICES.md')
      : path.join(repoRoot, 'THIRD_PARTY_NOTICES.md');
    copyCheckedRegularFile(noticesDocSrc, path.join(stageDir, 'THIRD_PARTY_NOTICES.md'));

    const sdkPkgPath = path.join(repoRoot, 'packages', 'subplugin-sdk', 'package.json');
    const cordisPkgReal = fs.realpathSync(createRequire(sdkPkgPath).resolve('cordis/package.json'));
    const cosmokitLicense = resolvePackageLicense(cordisPkgReal, 'cosmokit');
    const katexLicense = resolvePackageLicense(
      path.join(repoRoot, 'vscode-unimaterials', 'package.json'),
      'katex',
    );
    const highlightjsLicense = resolvePackageLicense(
      path.join(repoRoot, 'package.json'),
      'highlight.js',
    );

    const noticeSources = new Map([
      ['notices/cordis-LICENSE.txt', path.join(repoRoot, 'THIRD_PARTY_NOTICES', 'cordis-LICENSE')],
      ['notices/cosmokit-LICENSE.txt', cosmokitLicense],
      ['notices/highlightjs-LICENSE.txt', highlightjsLicense],
      ['notices/katex-LICENSE.txt', katexLicense],
      ['notices/kityminder-LICENSE.txt', path.join(repoRoot, 'THIRD_PARTY_NOTICES', 'kityminder-LICENSE')],
      ['notices/onelook-union-root-LICENSE.txt', path.join(repoRoot, 'LICENSE')],
      ['notices/unidit-LICENSE.txt', path.join(repoRoot, 'vscode-unidit', 'LICENSE')],
      ['notices/unidoc-LICENSE.txt', path.join(repoRoot, 'vscode-unidoc', 'LICENSE')],
      ['notices/unimcp-LICENSE.txt', path.join(repoRoot, 'vscode-unimcp', 'LICENSE')],
      ['notices/unipapers-LICENSE.txt', path.join(repoRoot, 'vscode-unipapers', 'LICENSE')],
    ]);
    for (const relNotice of REQUIRED_NOTICE_FILES) {
      const srcNotice = noticeSources.get(relNotice);
      if (!srcNotice) {
        throw new Error(`Unmapped required notice file: ${relNotice}`);
      }
      copyCheckedRegularFile(srcNotice, path.join(stageDir, relNotice));
    }

    for (const extraAsset of EXTRA_MODULE_RUNTIME_ASSETS) {
      copyCheckedRegularFile(
        path.join(repoRoot, extraAsset.src),
        path.join(stageDir, ...extraAsset.dst.split('/')),
      );
    }

    if (!compileOnly) {
      const { stageMapAssets } = await import('./stage-map.mjs');
      await stageMapAssets(stageDir);
      const singleHostReadme = [
        '# Union (Single-Host Workbench)',
        '',
        `Version: ${version} (baseline inventory v${synth.manifest.version}, sha256: ${synth.manifestSha256.slice(0, 12)})`,
        '',
        'Union 2.1 single-host VS Code extension integrating 18 Uni-family modules on an isolated Cordis frontend host (`@uni/subplugin-sdk`) with on-demand lazy activation.',
        '',
        '## UniMCP',
        '',
        '在命令面板运行 **UniMCP: 复制 VS Code MCP 配置**。把复制的配置合并到 VS Code 的 mcp.json，保留已有服务器。使用 Node.js 18 或更新版本启动。',
        '',
        '默认连接本机 UniGateway 和 UniDataEngine（http://127.0.0.1:47290）。端口不同可设置 UNION_GATEWAY_URL，仅支持 127.0.0.1。默认只读 dataset，受管网关可能要求身份验证。按需通过客户端安全环境注入 UNION_AGENT_TOKEN，写权限由网关校验。升级后如安装路径改变，请重新复制配置。',
        '',
        '## Workbench',
        '',
        '- Empty window startup loads `0` functional modules.',
        '- Commands, views, custom editors, and language files lazily load only the target module once.',
        '- Per-workspace module disablement and error isolation prevent failing modules from blocking sibling modules.',
        '',
      ].join('\n');
      fs.writeFileSync(path.join(stageDir, 'README.md'), singleHostReadme, 'utf8');
    }

    const pdfDir = path.join(reportDir, 'pdfjs');
    const pdfSource = path.join(repoRoot, 'vscode-unipapers/node_modules/pdfjs-dist');
    for (const part of ['pdf', 'pdf.worker']) {
      copyCheckedRegularFile(path.join(pdfSource, 'legacy/build', part + '.min.mjs'), path.join(pdfDir, part + '.mjs'));
    }
    copyCheckedRegularFile(path.join(unionDir, 'src/builtins/pdfReader.mjs'), path.join(pdfDir, 'pdfReader.mjs'));
    copyCheckedRegularFile(path.join(pdfSource, 'LICENSE'), path.join(pdfDir, 'LICENSE.txt'));
    for (const dir of ['cmaps', 'standard_fonts']) {
      for (const file of fs.readdirSync(path.join(pdfSource, dir))) {
        copyCheckedRegularFile(path.join(pdfSource, dir, file), path.join(pdfDir, dir, file));
      }
    }

    // 3. Bundle host entrypoint (`dist/extension.js`) & 18 separate lazy builtin entrypoints (`dist/builtins/<id>.js`)
    const contractsDist = path.join(repoRoot, 'packages', 'platform-contracts', 'dist', 'index.js');
    const esbuild = resolveEsbuild();
    const alias = {
      '@uni/subplugin-sdk': sdkDist,
      '@uni/gateway-client': gatewayDist,
      ...(fs.existsSync(contractsDist) ? { '@uni/platform-contracts': contractsDist } : {}),
    };

    await esbuild.build({
      entryPoints: [path.join(unionDir, 'src', 'extension.ts')],
      inject: [path.join(unionDir, 'scripts', 'host-compat.mjs')],
      bundle: true,
      platform: 'node',
      target: 'node18',
      format: 'cjs',
      external: ['vscode', 'node:sqlite'],
      sourcemap: false,
      minify: false,
      alias,
      outfile: path.join(reportDir, 'extension.js'),
      logLevel: 'silent',
    });

    // Keep existing external MCP registrations valid. This executable speaks
    // stdio directly to the dataset CLI and has no extension-host dependency.
    await esbuild.build({
      entryPoints: [path.join(unionDir, 'src', 'uniMcpStdio.ts')],
      bundle: true, platform: 'node', target: 'node18', format: 'cjs',
      alias: { ...alias, '@uni/uni-mcp': path.join(repoRoot, 'packages/uni-mcp/src/index.ts') },
      outfile: path.join(stageDir, 'modules', 'unimcp', 'bin', 'unimcp-mcp-server.js'),
      logLevel: 'silent',
    });

    // Package transactions always run in a separate UniGateway process.
    await esbuild.build({
      entryPoints: [path.join(repoRoot, 'packages/gateway-packages/src/dynamic-worker.mjs')],
      bundle: true, platform: 'node', target: 'node22', format: 'esm',
      define: { 'import.meta.main': 'false' },
      outfile: path.join(reportDir, 'unigateway-dynamic.mjs'),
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
      external: ['vscode', 'node:sqlite'],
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

    // vsce records local mtimes and asynchronous traversal order. Normalize
    // only the archive metadata, then validate the actual bytes we ship.
    execFileSync(findPython(), ['-I', '-B', '-c', String.raw`
import os, stat, sys, zipfile
archive = sys.argv[1]
with zipfile.ZipFile(archive) as src, zipfile.ZipFile(archive + '.tmp', 'w') as dst:
    for entry in sorted(src.infolist(), key=lambda e: e.filename):
        if stat.S_ISLNK(entry.external_attr >> 16):
            raise ValueError('symlink in package')
        info = zipfile.ZipInfo(entry.filename, (1980, 1, 1, 0, 0, 0))
        info.create_system = 3
        info.external_attr = (stat.S_IFREG | 0o644) << 16
        dst.writestr(info, src.read(entry), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
os.replace(archive + '.tmp', archive)
`, outVsix]);

    // 5. Inspect packaged VSIX & emit SHA-256 + SHA256SUMS + provenance build report
    const inspection = inspectSingleHostVsix(outVsix, version);
    const vsixBytes = fs.readFileSync(outVsix);
    const vsixSha256 = sha256Buffer(vsixBytes);

    const lockfilePath = path.join(repoRoot, 'pnpm-lock.yaml');
    if (!fs.existsSync(lockfilePath)) {
      throw new Error(`Missing pnpm-lock.yaml at ${lockfilePath}`);
    }
    const lockfileSha256 = sha256File(lockfilePath);

    const inventoryPath = path.join(repoRoot, 'scripts', 'platform', 'single-host', 'v2-inventory.json');
    const inventoryJson = JSON.parse(fs.readFileSync(inventoryPath, 'utf8'));
    const inventorySha256 = sha256File(inventoryPath);

    const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    const gitProv = readGitProvenance(repoRoot);

    const builtinDetails = BUILTIN_MODULE_IDS.map((id) => {
      const p = path.join(reportDir, 'builtins', `${id}.js`);
      const buf = fs.readFileSync(p);
      return {
        moduleId: id,
        file: `dist/builtins/${id}.js`,
        bytes: buf.length,
        sha256: sha256Buffer(buf),
      };
    });

    const extensionJsBuf = fs.readFileSync(path.join(reportDir, 'extension.js'));
    const checksumLine = `${vsixSha256}  ${path.basename(outVsix)}\n`;
    fs.writeFileSync(`${outVsix}.sha256`, checksumLine, 'utf8');
    fs.writeFileSync(path.join(path.dirname(outVsix), 'SHA256SUMS'), checksumLine, 'utf8');

    const buildReportPath = path.join(path.dirname(outVsix), 'vsix-build-report.json');
    const buildReport = {
      schemaVersion: 2,
      extensionId: 'union.union',
      version,
      vsceVersion,
      vsixPath: outVsix,
      vsixFile: path.basename(outVsix),
      vsixBytes: vsixBytes.length,
      vsixSha256,
      manifestSha256: synth.manifestSha256,
      extensionEntrypoint: {
        file: 'dist/extension.js',
        bytes: extensionJsBuf.length,
        sha256: sha256Buffer(extensionJsBuf),
      },
      builtinModules: BUILTIN_MODULE_IDS,
      builtinDetails,
      notices: REQUIRED_NOTICE_FILES,
      reconciliation: synth.reconciliation,
      provenance: {
        ...gitProv,
        nodeVersion: process.version,
        pnpmVersion: rootPkg.packageManager ?? readPnpmVersion(repoRoot),
        esbuildVersion: esbuild.version,
        vsceVersion,
        platform: process.platform,
        arch: process.arch,
        lockfile: {
          path: 'pnpm-lock.yaml',
          sha256: lockfileSha256,
        },
        inventory: {
          path: 'scripts/platform/single-host/v2-inventory.json',
          sha256: inventorySha256,
          payloadSha256: inventoryJson.payloadSha256 ?? null,
          baselineTag: inventoryJson.baseline?.tag ?? 'v2.0.0',
          baselineCommit: inventoryJson.baseline?.commit ?? null,
        },
      },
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
