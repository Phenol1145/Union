#!/usr/bin/env python3
"""
Isolated real VS Code exit-stability smoke loop (Refs #264, #271).

Runs against a local VS Code binary using strictly isolated temporary
--user-data-dir, --extensions-dir, HOME, --use-inmemory-secretstorage, and
--use-mock-keychain (macOS). Never touches the user's real VS Code profile,
real vaults, real UniGateway CLI link, or system keychain.
"""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

DEFAULT_CODE = '/Applications/Visual Studio Code.app/Contents/MacOS/Code'
DEFAULT_CLI = shutil.which('code') or '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'
REPO_ROOT = Path(__file__).resolve().parents[2]


def make_isolated_env(root: Path, extra: dict | None = None) -> dict:
    home = root / 'home'
    home.mkdir(parents=True, exist_ok=True)
    env = {
        'PATH': os.environ.get('PATH', '/usr/bin:/bin:/usr/sbin:/sbin'),
        'HOME': str(home),
        'USERPROFILE': str(home),
        'TMPDIR': str(root),
        'TEMP': str(root),
        'TMP': str(root),
        'ELECTRON_NO_ATTACH_CONSOLE': '1',
        'VSCODE_SKIP_PRELAUNCH': '1',
    }
    if extra:
        env.update(extra)
    return env


def write_offline_settings(profile: Path) -> None:
    user_dir = profile / 'User'
    user_dir.mkdir(parents=True, exist_ok=True)
    (user_dir / 'settings.json').write_text(
        json.dumps(
            {
                'telemetry.telemetryLevel': 'off',
                'update.mode': 'none',
                'extensions.autoCheckUpdates': False,
                'extensions.autoUpdate': False,
                'security.workspace.trust.enabled': False,
            },
            indent=2,
        ),
        encoding='utf-8',
    )


def find_lingering_processes(marker: str) -> list[str]:
    try:
        out = subprocess.check_output(['ps', '-axo', 'pid,command'], text=True, timeout=5)
    except Exception:
        return []
    hits = []
    for line in out.splitlines():
        if marker in line and 'exitStability-vscode-e2e.py' not in line:
            hits.append(line.strip())
    return hits


EMPTY_HOST_RUNNER = r"""
const fs = require('node:fs')
const path = require('node:path')
const vscode = require('vscode')
exports.run = async () => {
  const root = fs.realpathSync(process.env.UNION_EXIT_ROOT)
  const report = {
    scenario: 'empty-host',
    vscode: vscode.version,
    unionExtensions: vscode.extensions.all.filter((e) => e.id.toLowerCase().startsWith('union.')).map((e) => e.id),
  }
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report))
}
"""

SINGLE_VSIX_RUNNER = r"""
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vscode = require('vscode')

exports.run = async () => {
  const root = fs.realpathSync(process.env.UNION_EXIT_ROOT)
  const mode = process.env.UNION_EXIT_MODE || 'empty-window'
  const launch = Number(process.env.UNION_EXIT_LAUNCH || '0')
  const wsDir = fs.realpathSync(process.env.UNION_EXIT_WS)
  const report = { scenario: mode, launch, vscode: vscode.version }
  try {
    const ext = vscode.extensions.getExtension('union.union')
    assert.ok(ext, 'union.union must be installed')
    const api = await ext.activate()
    assert.equal(ext.isActive, true)
    assert.equal(api.hostKind, 'single-host')

    if (mode === 'single-vsix-empty') {
      const diag = api.getDiagnostics()
      assert.deepEqual(diag.activatedModules, [])
      assert.equal(diag.totalLoadCount, 0)
      assert.equal(diag.startupSecretProbeCount, 0)
      report.activatedModules = diag.activatedModules.length
    } else if (mode === 'single-vsix-active-recover') {
      const savedFile = path.join(wsDir, 'saved.md')
      const draftFile = path.join(wsDir, 'unsaved.md')
      if (launch === 0) {
        fs.writeFileSync(savedFile, '# Initial\n', 'utf8')
        fs.writeFileSync(draftFile, '# Disk Original\n', 'utf8')
        await api.activateModule('union.unimap', 'e2e:exit')
        await api.activateModule('union.unidit', 'e2e:exit')
        await api.activateModule('union.unistorage', 'e2e:exit')
        const { bus, documents } = api.frontendServices

        const savedDoc = bus.openDocument({
          uri: 'file://' + savedFile,
          fsPath: savedFile,
          scheme: 'file',
          languageId: 'markdown',
          ownerModuleId: 'union.unidit',
          content: '# Initial\n',
        })
        documents.stageDocumentDraft({
          moduleId: 'union.unidit',
          docKey: savedDoc.docKey,
          content: '# Saved Before VS Code Exit\n',
        })
        const saveRes = await documents.saveDocument({
          moduleId: 'union.unidit',
          docKey: savedDoc.docKey,
          persist: async ({ content }) => {
            fs.writeFileSync(savedFile, content, 'utf8')
            return { revision: 'rev-1' }
          },
        })
        assert.equal(saveRes.ok, true)

        const dirtyDoc = bus.openDocument({
          uri: 'file://' + draftFile,
          fsPath: draftFile,
          scheme: 'file',
          languageId: 'markdown',
          ownerModuleId: 'union.unidit',
          content: '# Disk Original\n',
        })
        bus.updateDocument(dirtyDoc.docKey, {
          content: '# Dirty Edit Flushed On Deactivate\n',
          dirty: true,
        })
        report.savedBeforeExit = true
        report.dirtyWorkspaceId = dirtyDoc.workspaceId
        report.dirtyDocKey = dirtyDoc.docKey
        fs.writeFileSync(
          path.join(root, 'dirty-meta.json'),
          JSON.stringify({ workspaceId: dirtyDoc.workspaceId, docKey: dirtyDoc.docKey }),
        )
      } else {
        const meta = JSON.parse(fs.readFileSync(path.join(root, 'dirty-meta.json'), 'utf8'))
        assert.equal(fs.readFileSync(savedFile, 'utf8'), '# Saved Before VS Code Exit\n')
        assert.equal(fs.readFileSync(draftFile, 'utf8'), '# Disk Original\n')
        const recovered = api.frontendServices.drafts.recoverDraft({
          workspaceId: meta.workspaceId,
          docKey: meta.docKey,
          moduleId: 'union.unidit',
          kind: 'document',
        })
        assert.equal(recovered?.payload?.content, '# Dirty Edit Flushed On Deactivate\n')
        report.savedFileIntact = true
        report.draftRecovered = true
      }
    }
  } catch (err) {
    report.error = String(err?.stack || err)
  } finally {
    fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report, null, 2))
  }
}
"""


def run_vscode_once(
    code: Path,
    root: Path,
    profile: Path,
    ext_dir: Path,
    workspace: Path,
    runner_js: str,
    dev_path: Path | None,
    extra_env: dict,
) -> dict:
    runner_path = root / 'runner.cjs'
    runner_path.write_text(runner_js, encoding='utf-8')
    result_path = root / 'result.json'
    result_path.unlink(missing_ok=True)
    env = make_isolated_env(root, {'UNION_EXIT_ROOT': str(root), 'UNION_EXIT_WS': str(workspace), **extra_env})
    args = [
        str(code),
        f'--user-data-dir={profile}',
        f'--extensions-dir={ext_dir}',
        '--disable-telemetry',
        '--disable-updates',
        '--use-inmemory-secretstorage',
        f'--extensionTestsPath={runner_path}',
        '--disable-background-networking',
        '--proxy-server=http://127.0.0.1:1',
        '--skip-welcome',
        '--skip-release-notes',
        '--disable-workspace-trust',
        '--locale=en',
        '--new-window',
        str(workspace),
    ]
    if dev_path is not None:
        args.insert(6, f'--extensionDevelopmentPath={dev_path}')
    if sys.platform == 'darwin':
        args.insert(1, '--use-mock-keychain')

    t0 = time.monotonic()
    proc = subprocess.run(args, cwd=root, env=env, capture_output=True, text=True, timeout=120)
    elapsed_ms = round((time.monotonic() - t0) * 1000)
    # Give OS brief moment to reap exited helper processes
    time.sleep(0.3)
    lingering = find_lingering_processes(str(profile))
    report = json.loads(result_path.read_text(encoding='utf-8')) if result_path.is_file() else None
    return {
        'exitCode': proc.returncode,
        'elapsedMs': elapsed_ms,
        'lingeringProcesses': lingering,
        'report': report,
        'stderrTail': proc.stderr[-400:] if proc.returncode != 0 else '',
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--code', type=Path, default=Path(os.getenv('VSCODE_EXECUTABLE', DEFAULT_CODE)))
    parser.add_argument('--cli', type=Path, default=Path(os.getenv('VSCODE_CLI', DEFAULT_CLI)))
    parser.add_argument('--vsix', type=Path, default=None)
    parser.add_argument('--iterations', type=int, default=2)
    args = parser.parse_args()

    if not args.code.is_file():
        print(json.dumps({'skipped': True, 'reason': f'VS Code binary not found: {args.code}'}))
        return 0

    with tempfile.TemporaryDirectory(prefix='union-264-vscode-e2e-', dir='/tmp' if sys.platform == 'darwin' else None) as tmp:
        base = Path(tmp).resolve()
        if args.vsix is None:
            vsix_out = base / 'vsix-build'
            vsix_out.mkdir(parents=True)
            subprocess.check_call(
                ['node', str(REPO_ROOT / 'vscode-union' / 'scripts' / 'build-vsix.mjs'), '--out-dir', str(vsix_out)],
                cwd=REPO_ROOT,
                stdout=subprocess.DEVNULL,
            )
            vsix_path = vsix_out / 'union.union-2.1.0.vsix'
        else:
            vsix_path = args.vsix.resolve()

        summary = {'codeBinary': str(args.code), 'runs': []}

        # 1. Empty host (no Union extension installed; minimal no-op probe stub so VS Code runs --extensionTestsPath)
        probe_stub = base / 'empty-host-probe'
        probe_stub.mkdir(parents=True)
        (probe_stub / 'package.json').write_text(
            json.dumps({'name': 'exit-probe-stub', 'publisher': 'probe', 'version': '0.0.1', 'engines': {'vscode': '^1.85.0'}}),
            encoding='utf-8',
        )
        for i in range(args.iterations):
            run_root = base / f'empty-{i}'
            profile = run_root / 'profile'
            ext_dir = run_root / 'extensions'
            ws = run_root / 'workspace'
            ext_dir.mkdir(parents=True)
            ws.mkdir(parents=True)
            write_offline_settings(profile)
            res = run_vscode_once(args.code, run_root, profile, ext_dir, ws, EMPTY_HOST_RUNNER, probe_stub, {})
            summary['runs'].append({'scenario': 'empty-host', 'iteration': i, **res})

        # 2. Single VSIX installed: empty-window exit loop
        for i in range(args.iterations):
            run_root = base / f'single-empty-{i}'
            profile = run_root / 'profile'
            ext_dir = run_root / 'extensions'
            ws = run_root / 'workspace'
            ext_dir.mkdir(parents=True)
            ws.mkdir(parents=True)
            write_offline_settings(profile)
            cli_env = make_isolated_env(run_root)
            subprocess.check_call(
                [str(args.cli), f'--user-data-dir={profile}', f'--extensions-dir={ext_dir}', '--install-extension', str(vsix_path), '--force'],
                cwd=run_root,
                env=cli_env,
                stdout=subprocess.DEVNULL,
            )
            dev_path = next(p for p in ext_dir.iterdir() if p.is_dir() and p.name.startswith('union.union-'))
            res = run_vscode_once(
                args.code, run_root, profile, ext_dir, ws, SINGLE_VSIX_RUNNER, dev_path,
                {'UNION_EXIT_MODE': 'single-vsix-empty', 'UNION_EXIT_LAUNCH': str(i)},
            )
            summary['runs'].append({'scenario': 'single-vsix-empty', 'iteration': i, **res})

        # 3. Single VSIX active modules + save + dirty flush on exit + clean restart recovery
        rec_root = base / 'single-active-recover'
        profile = rec_root / 'profile'
        ext_dir = rec_root / 'extensions'
        ws = rec_root / 'workspace'
        ext_dir.mkdir(parents=True)
        ws.mkdir(parents=True)
        write_offline_settings(profile)
        cli_env = make_isolated_env(rec_root)
        subprocess.check_call(
            [str(args.cli), f'--user-data-dir={profile}', f'--extensions-dir={ext_dir}', '--install-extension', str(vsix_path), '--force'],
            cwd=rec_root,
            env=cli_env,
            stdout=subprocess.DEVNULL,
        )
        dev_path = next(p for p in ext_dir.iterdir() if p.is_dir() and p.name.startswith('union.union-'))
        for launch in (0, 1):
            res = run_vscode_once(
                args.code, rec_root, profile, ext_dir, ws, SINGLE_VSIX_RUNNER, dev_path,
                {'UNION_EXIT_MODE': 'single-vsix-active-recover', 'UNION_EXIT_LAUNCH': str(launch)},
            )
            summary['runs'].append({'scenario': 'single-vsix-active-recover', 'launch': launch, **res})

        print(json.dumps(summary, ensure_ascii=False, indent=2))
        failed = [
            r for r in summary['runs']
            if r['exitCode'] != 0 or r['lingeringProcesses'] or not r['report'] or 'error' in r['report']
        ]
        return 1 if failed else 0


if __name__ == '__main__':
    raise SystemExit(main())
