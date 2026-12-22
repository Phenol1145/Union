#!/usr/bin/env python3
"""
Real isolated VS Code offline install + Extension Host lazy-loading E2E test (#80).

Creates an isolated temp root with fresh `--user-data-dir`, `--extensions-dir`,
`HOME`, `TMPDIR`, and blocked HTTP proxy; installs the single-host `union.union`
`.vsix` offline; verifies `code --list-extensions` lists ONLY `union.union`;
and runs `runner.cjs` inside real VS Code Extension Host.
"""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

DEFAULT_CODE = '/Applications/Visual Studio Code.app/Contents/MacOS/Code'
DEFAULT_CLI = '/Users/anzhize/.local/bin/code'


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('vsix', type=Path)
    parser.add_argument('--cli', type=Path, default=Path(os.getenv('VSCODE_CLI', DEFAULT_CLI)))
    parser.add_argument('--code', type=Path, default=Path(os.getenv('VSCODE_EXECUTABLE', DEFAULT_CODE)))
    parser.add_argument('--trace-out', type=Path, default=None)
    opts = parser.parse_args()

    vsix_path = opts.vsix.resolve()
    if not vsix_path.is_file():
        raise FileNotFoundError(f'VSIX not found: {vsix_path}')
    if not opts.cli.exists():
        raise FileNotFoundError(f'VS Code CLI not found: {opts.cli}')
    if not opts.code.exists():
        raise FileNotFoundError(f'VS Code executable not found: {opts.code}')

    # macOS AF_UNIX path length limit requires short /tmp root
    with tempfile.TemporaryDirectory(prefix='union-80-e2e-', dir='/tmp' if sys.platform == 'darwin' else None) as tmp:
        root = Path(tmp).resolve()
        profile = root / 'profile'
        ext_dir = root / 'extensions'
        workspace = root / 'workspace'
        (profile / 'User').mkdir(parents=True)
        ext_dir.mkdir(parents=True)
        workspace.mkdir(parents=True)

        (profile / 'User' / 'settings.json').write_text(
            json.dumps({
                'workbench.startupEditor': 'none',
                'git.enabled': False,
                'chat.disableAIFeatures': True,
                'telemetry.telemetryLevel': 'off',
                'update.mode': 'none',
                'extensions.autoUpdate': False,
                'extensions.autoCheckUpdates': False,
                'workbench.enableExperiments': False,
                'window.restoreWindows': 'none',
                'security.workspace.trust.enabled': False,
            }),
            encoding='utf-8',
        )

        env = {
            k: os.environ[k]
            for k in ['PATH', 'LANG', 'DISPLAY', 'XDG_RUNTIME_DIR', 'WAYLAND_DISPLAY']
            if k in os.environ
        }
        trace_file = opts.trace_out.resolve() if opts.trace_out else (root / 'host-trace.jsonl')
        env.update(
            HOME=str(root),
            CFFIXED_USER_HOME=str(root),
            TMPDIR=str(root),
            SHELL='/bin/sh',
            HTTP_PROXY='http://127.0.0.1:1',
            HTTPS_PROXY='http://127.0.0.1:1',
            UNI_STATE_DIR=str(root / 'state'),
            UNION_E2E_ROOT=str(root),
            UNION_E2E_EXT_DIR=str(ext_dir),
            UNION_HOST_TRACE_FILE=str(trace_file),
        )

        common_flags = [
            f'--user-data-dir={profile}',
            f'--extensions-dir={ext_dir}',
            '--disable-telemetry',
            '--disable-updates',
            '--use-inmemory-secretstorage',
        ]
        if sys.platform == 'darwin':
            common_flags.append('--use-mock-keychain')

        def run_cli(*cli_args):
            proc = subprocess.run(
                [str(opts.cli), *common_flags, *cli_args],
                cwd=root,
                env=env,
                timeout=90,
                capture_output=True,
                text=True,
            )
            if proc.returncode != 0:
                raise RuntimeError(f'VS Code CLI failed ({cli_args}):\n{proc.stdout}\n{proc.stderr}')
            return proc.stdout.strip()

        # 1. Confirm clean initial extension directory
        initial_list = [x for x in run_cli('--list-extensions').splitlines() if x.strip()]
        assert initial_list == [], f'Expected empty extensions dir, got {initial_list}'

        # 2. Offline install single-host VSIX
        run_cli('--install-extension', str(vsix_path), '--force')
        installed = [x for x in run_cli('--list-extensions', '--show-versions').splitlines() if x.strip()]
        assert len(installed) == 1 and installed[0].startswith('union.union@'), (
            f'Expected ONLY 1 extension (union.union), got: {installed}'
        )
        print('CLI offline install confirmed:', installed, flush=True)

        # 3. Copy runner.cjs and launch real VS Code Extension Host pointing at the offline-installed VSIX dir
        installed_dirs = [p for p in ext_dir.iterdir() if p.is_dir() and p.name.startswith('union.union-')]
        assert len(installed_dirs) == 1, f'Expected 1 installed union.union dir in {ext_dir}, got {installed_dirs}'
        installed_ext_dir = installed_dirs[0]

        runner_dst = root / 'runner.cjs'
        shutil.copyfile(Path(__file__).with_name('runner.cjs'), runner_dst)

        host_args = [
            str(opts.code),
            *common_flags,
            f'--extensionDevelopmentPath={installed_ext_dir}',
            f'--extensionTestsPath={runner_dst}',
            '--disable-background-networking',
            '--proxy-server=http://127.0.0.1:1',
            '--skip-welcome',
            '--skip-release-notes',
            '--disable-workspace-trust',
            '--locale=en',
            '--new-window',
            str(workspace),
        ]
        proc = subprocess.run(host_args, cwd=root, env=env, capture_output=True, text=True, timeout=120)

        result_path = root / 'result.json'
        if not result_path.is_file():
            raise RuntimeError(
                f'Missing result.json from VS Code host (rc={proc.returncode}):\n'
                f'STDOUT:\n{proc.stdout[-1500:]}\nSTDERR:\n{proc.stderr[-1500:]}'
            )
        report = json.loads(result_path.read_text(encoding='utf-8'))
        print(json.dumps(report, indent=2, ensure_ascii=False), flush=True)

        if proc.returncode != 0 or 'error' in report:
            raise RuntimeError(f'VS Code E2E runner failed (rc={proc.returncode}): {report.get("error")}')

        if trace_file.is_file():
            trace_lines = [l for l in trace_file.read_text(encoding='utf-8').splitlines() if l.strip()]
            print(f'Load trace entries recorded: {len(trace_lines)}', flush=True)


if __name__ == '__main__':
    main()
