#!/usr/bin/env python3
"""
Real isolated VS Code offline install + UniChem on-demand pilot E2E test (#84, #73).

Usage:
  python3 -I -B vscode-union/test/unichem-vscode-e2e.py
  python3 -I -B vscode-union/test/unichem-vscode-e2e.py vscode-union/dist/union.union-2.1.0.vsix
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
DEFAULT_CLI = shutil.which('code') or '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'
REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_VSIX = REPO_ROOT / 'vscode-union' / 'dist' / 'union.union-2.1.0.vsix'

RUNNER_JS = r"""
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vscode = require('vscode')
const { setTimeout: delay } = require('node:timers/promises')

const SYNTHETIC_CIF = `data_SyntheticPerovskite
_chemical_formula_sum 'SrTiO3'
_cell_length_a    3.9050
_cell_length_b    3.9050
_cell_length_c    3.9050
_cell_angle_alpha 90.0
_cell_angle_beta  90.0
_cell_angle_gamma 90.0
_symmetry_space_group_name_H-M 'P m -3 m'
loop_
  _atom_site_label
  _atom_site_type_symbol
  _atom_site_fract_x
  _atom_site_fract_y
  _atom_site_fract_z
  _atom_site_occupancy
  Sr1  Sr  0.00000  0.00000  0.00000  1.0
  Ti1  Ti  0.50000  0.50000  0.50000  1.0
  O1   O   0.50000  0.50000  0.00000  1.0
  O2   O   0.50000  0.00000  0.50000  1.0
  O3   O   0.00000  0.50000  0.50000  1.0
`

const SYNTHETIC_XYZ = `4
Lattice="8.0 0.0 0.0 0.0 8.0 0.0 0.0 0.0 8.0" Properties=species:S:1:pos:R:3
C   0.000000   0.000000   0.000000
C   1.500000   0.000000   0.000000
O   2.500000   1.200000   0.000000
N   2.500000   1.200000   1.400000
`

const SYNTHETIC_VASP = `Synthetic Cubic Si
1.0
  5.430000  0.000000  0.000000
  0.000000  5.430000  0.000000
  0.000000  0.000000  5.430000
  Si
  2
Direct
  0.000000  0.000000  0.000000
  0.250000  0.250000  0.250000
`

const MOLECULE_CHAIN_XYZ = `4
Non-periodic chain molecule for occlusion and 2-3-4 atom measurement
C   0.000000   0.000000   0.000000
C   1.500000   0.000000   0.000000
O   2.500000   1.200000   0.000000
N   2.500000   1.200000   1.400000
`

const DEGENERATE_XYZ = `5
Degenerate coincident and collinear molecule
C   0.000000   0.000000   0.000000
C   0.000000   0.000000   0.000000
O   1.500000   0.000000   0.000000
N   3.000000   0.000000   0.000000
H   3.000000   1.100000   0.000000
`

async function waitForActiveWebviewTab(labelFragment) {
  for (let i = 0; i < 120; i++) {
    await delay(50)
    const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs)
    const hit = tabs.find(
      (t) =>
        t.isActive &&
        t.label.includes(labelFragment) &&
        (t.input instanceof vscode.TabInputCustom || t.input instanceof vscode.TabInputWebview),
    )
    if (hit) return hit
  }
  return undefined
}

exports.run = async function () {
  const root = fs.realpathSync(process.env.UNION_E2E_ROOT)
  const wsDir = path.join(root, 'workspace')
  const report = {
    vscode: vscode.version,
    extensionId: 'union.union',
    phases: {},
  }

  try {
    const unionExts = vscode.extensions.all.filter((e) => e.id.toLowerCase().startsWith('union.'))
    assert.deepEqual(
      unionExts.map((e) => e.id.toLowerCase()),
      ['union.union'],
      'Expected ONLY union.union installed',
    )

    const ext = vscode.extensions.getExtension('union.union')
    assert.ok(ext, 'union.union must be installed')
    const api = await ext.activate()
    assert.equal(api.hostKind, 'single-host')

    // Phase 1: Empty window startup -> 0 modules loaded, 0 scenes initialized
    const startupDiag = api.getDiagnostics()
    assert.deepEqual(startupDiag.activatedModules, [], 'Empty window must load 0 modules')
    assert.equal(api.getLoadStats('unichem').loadCount, 0)
    assert.equal(api.getLoadStats('unichem').setupCount, 0)
    assert.deepEqual(startupDiag.loadedBuiltinFiles, [])
    report.phases.emptyStartup = {
      ok: true,
      activatedModules: startupDiag.activatedModules,
      unichemLoadCount: api.getLoadStats('unichem').loadCount,
      sceneInitialized: false,
    }

    // Phase 2: Lazy load via synthetic CIF, XYZ, VASP + explorer + commands + export
    const cifPath = path.join(wsDir, 'perovskite.cif')
    const xyzPath = path.join(wsDir, 'chain.xyz')
    const vaspPath = path.join(wsDir, 'si.vasp')
    fs.writeFileSync(cifPath, SYNTHETIC_CIF, 'utf8')
    fs.writeFileSync(xyzPath, SYNTHETIC_XYZ, 'utf8')
    fs.writeFileSync(vaspPath, SYNTHETIC_VASP, 'utf8')

    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(cifPath), 'unichem.structureEditor')
    for (let i = 0; i < 80 && !api.isModuleActive('unichem'); i++) await delay(50)
    assert.equal(api.isModuleActive('unichem'), true, 'unichem must activate on .cif open')
    assert.equal(api.getLoadStats('unichem').loadCount, 1)
    assert.equal(api.getLoadStats('unichem').setupCount, 1)
    assert.equal(api.getLoadStats('unimap').loadCount, 0)
    const cifTab = await waitForActiveWebviewTab('perovskite.cif')
    assert.ok(cifTab, 'Expected active webview tab for perovskite.cif')

    const cifSnap = await api.invokeContribution('event', 'unichem.session', { action: 'getSnapshot' })
    assert.equal(cifSnap.sceneInitialized, true)
    assert.equal(cifSnap.formula, 'SrTiO3')

    // Open XYZ and VASP -> reuse SAME module instance (loadCount === 1)
    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(xyzPath), 'unichem.structureEditor')
    const xyzTab = await waitForActiveWebviewTab('chain.xyz')
    assert.ok(xyzTab, 'Expected active webview tab for chain.xyz')
    const xyzSnap = await api.invokeContribution('event', 'unichem.session', { action: 'getSnapshot' })
    assert.equal(xyzSnap.formula, 'C2ON')
    assert.equal(api.getLoadStats('unichem').loadCount, 1)

    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(vaspPath), 'unichem.structureEditor')
    const vaspTab = await waitForActiveWebviewTab('si.vasp')
    assert.ok(vaspTab, 'Expected active webview tab for si.vasp')
    const vaspSnap = await api.invokeContribution('event', 'unichem.session', { action: 'getSnapshot' })
    assert.equal(vaspSnap.formula, 'Si')
    assert.equal(vaspSnap.atomCount, 2)
    assert.equal(api.getLoadStats('unichem').loadCount, 1)

    // Explorer view & refresh command
    await vscode.commands.executeCommand('unichem.explorer.focus')
    const refreshRes = await vscode.commands.executeCommand('unichem.refresh')
    assert.equal(refreshRes.ok, true)
    assert.ok(refreshRes.value.workspaceFiles.some((f) => f.relativePath === 'perovskite.cif'))
    assert.ok(refreshRes.value.workspaceFiles.some((f) => f.relativePath === 'chain.xyz'))
    assert.ok(refreshRes.value.workspaceFiles.some((f) => f.relativePath === 'si.vasp'))

    // Sample & export commands
    const sampleRes = await vscode.commands.executeCommand('unichem.openSample', 'nacl')
    assert.equal(sampleRes.ok, true)
    assert.equal(sampleRes.value.snapshot.formula, 'NaCl')
    const exportPath = path.join(root, 'exported-nacl.xyz')
    const exportRes = await vscode.commands.executeCommand('unichem.exportStructure', {
      format: 'xyz',
      outputPath: exportPath,
    })
    assert.equal(exportRes.ok, true)
    assert.equal(fs.existsSync(exportPath), true)
    assert.match(fs.readFileSync(exportPath, 'utf8'), /Lattice=/)
    assert.equal(api.getLoadStats('unichem').loadCount, 1)

    report.phases.lazyLoadAndFormats = {
      ok: true,
      loadCount: api.getLoadStats('unichem').loadCount,
      setupCount: api.getLoadStats('unichem').setupCount,
      formulasObserved: [cifSnap.formula, xyzSnap.formula, vaspSnap.formula, sampleRes.value.snapshot.formula],
      exportedXyzBytes: fs.statSync(exportPath).size,
      unimapStillUnloaded: api.getLoadStats('unimap').loadCount === 0,
    }

    // Phase 3: Rotation, occlusion-safe picking, fallback list, 2/3/4-atom incremental measurements, degenerate geometry
    await api.invokeContribution('event', 'unichem.session', {
      action: 'loadContent',
      fileName: 'chain-mol.xyz',
      content: MOLECULE_CHAIN_XYZ,
      format: 'xyz',
    })
    await api.invokeContribution('event', 'unichem.session', {
      action: 'setRotationMatrix',
      matrix: [0, 0, -1, 0, 1, 0, 1, 0, 0],
    })
    const proj = await api.invokeContribution('event', 'unichem.session', {
      action: 'projectAtoms',
      viewport: { width: 640, height: 480 },
    })
    assert.equal(proj[0].occludedByFront, true)
    assert.equal(proj[1].z > proj[0].z, true)

    const pickRes = await api.invokeContribution('event', 'unichem.session', {
      action: 'pickAtScreen',
      sx: proj[1].sx,
      sy: proj[1].sy,
      viewport: { width: 640, height: 480 },
    })
    assert.equal(pickRes.pickedAtomIndex, 1)
    assert.equal(pickRes.occludedCandidates.some((c) => c.index === 0 && c.occluded), true)

    await api.invokeContribution('event', 'unichem.session', {
      action: 'rotate',
      deltaYawRad: 0.6,
      deltaPitchRad: 0.4,
    })
    const fallbackO = await api.invokeContribution('event', 'unichem.session', {
      action: 'listFallbackAtoms',
      query: 'O',
      viewport: { width: 640, height: 480 },
    })
    assert.equal(fallbackO.length, 1)
    assert.equal(fallbackO[0].index, 2)

    await api.invokeContribution('event', 'unichem.session', { action: 'clearMeasurement' })
    const m1 = await api.invokeContribution('event', 'unichem.session', { action: 'pickAtom', atomIndex: 0 })
    const m2 = await api.invokeContribution('event', 'unichem.session', { action: 'pickAtom', atomIndex: 1 })
    const m3 = await api.invokeContribution('event', 'unichem.session', { action: 'pickAtom', atomIndex: 2 })
    const m4 = await api.invokeContribution('event', 'unichem.session', { action: 'pickAtom', atomIndex: 3 })
    assert.equal(m1.kind, 'atom')
    assert.equal(m2.kind, 'distance')
    assert.ok(Math.abs(m2.value - 1.5) < 1e-3)
    assert.equal(m3.kind, 'angle')
    assert.ok(Number.isFinite(m3.value) && m3.value > 0 && m3.value < 180)
    assert.equal(m4.kind, 'dihedral')
    assert.ok(Number.isFinite(m4.value) && m4.value >= -180 && m4.value <= 180)

    await api.invokeContribution('event', 'unichem.session', {
      action: 'loadContent',
      fileName: 'degenerate.xyz',
      content: DEGENERATE_XYZ,
      format: 'xyz',
    })
    const deg2 = await api.invokeContribution('event', 'unichem.session', { action: 'measure', atomIndices: [0, 1], usePbc: false })
    const deg3 = await api.invokeContribution('event', 'unichem.session', { action: 'measure', atomIndices: [0, 2, 3], usePbc: false })
    const deg4 = await api.invokeContribution('event', 'unichem.session', { action: 'measure', atomIndices: [0, 2, 3, 4], usePbc: false })
    assert.equal(deg2.degenerate, true)
    assert.equal(deg2.degenerateReason, 'coincident-atoms')
    assert.equal(deg2.value, null)
    assert.equal(deg3.degenerate, true)
    assert.equal(deg3.degenerateReason, 'collinear-atoms')
    assert.equal(deg4.degenerate, true)
    assert.equal(deg4.degenerateReason, 'collinear-atoms')
    assert.equal(deg4.value, null)

    report.phases.geometryAndOcclusion = {
      ok: true,
      occludedCandidateCount: pickRes.occludedCandidates.length,
      distanceAng: Number(m2.value.toFixed(4)),
      angleDeg: Number(m3.value.toFixed(2)),
      dihedralDeg: Number(m4.value.toFixed(2)),
      degeneratePrompts: [deg2.degenerateReason, deg3.degenerateReason, deg4.degenerateReason],
    }

    // Phase 4: Disable -> fallback notice & default text editor -> re-enable -> reopen cleanly
    await vscode.commands.executeCommand('union.host.setModuleEnabled', 'unichem', false)
    assert.equal(api.isModuleEnabled('unichem'), false)
    assert.equal(api.isModuleActive('unichem'), false)

    const blockedCmd = await vscode.commands.executeCommand('unichem.openSample', 'srtio3')
    assert.equal(blockedCmd.ok, false)
    assert.equal(blockedCmd.intercepted, true)
    assert.equal(blockedCmd.reason, 'MODULE_DISABLED')

    // Close open tabs so reopening perovskite.cif triggers fresh resolveCustomEditor
    await vscode.commands.executeCommand('workbench.action.closeAllEditors')
    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(cifPath), 'unichem.structureEditor')
    const disabledTab = await waitForActiveWebviewTab('perovskite.cif')
    assert.ok(disabledTab, 'Expected fallback disabled webview tab')
    assert.equal(api.isModuleActive('unichem'), false, 'unichem must NOT activate while disabled')
    assert.equal(api.getLoadStats('unichem').setupCount, 1)

    // Open same CIF with built-in default text editor while unichem is disabled
    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(cifPath), 'default')
    for (let i = 0; i < 60 && !vscode.window.activeTextEditor; i++) await delay(50)
    assert.ok(vscode.window.activeTextEditor, 'Default text editor must open CIF when unichem is disabled')
    assert.match(vscode.window.activeTextEditor.document.getText(), /data_SyntheticPerovskite/)

    // Re-enable and reopen with unichem.structureEditor cleanly
    await vscode.commands.executeCommand('union.host.setModuleEnabled', 'unichem', true)
    assert.equal(api.isModuleEnabled('unichem'), true)
    await vscode.commands.executeCommand('workbench.action.closeAllEditors')
    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(cifPath), 'unichem.structureEditor')
    for (let i = 0; i < 80 && !api.isModuleActive('unichem'); i++) await delay(50)
    assert.equal(api.isModuleActive('unichem'), true)
    const reopenedTab = await waitForActiveWebviewTab('perovskite.cif')
    assert.ok(reopenedTab, 'Expected active 3D webview tab after re-enable and reopen')
    assert.equal(api.getLoadStats('unichem').loadCount, 1)
    assert.equal(api.getLoadStats('unichem').setupCount, 2)

    const reopenedSnap = await api.invokeContribution('event', 'unichem.session', { action: 'getSnapshot' })
    assert.equal(reopenedSnap.sceneInitialized, true)
    assert.equal(reopenedSnap.formula, 'SrTiO3')

    report.phases.disableReenable = {
      ok: true,
      interceptedWhenDisabled: true,
      textEditorFallbackOk: true,
      reopenedAfterEnable: true,
      finalLoadCount: api.getLoadStats('unichem').loadCount,
      finalSetupCount: api.getLoadStats('unichem').setupCount,
    }
  } catch (err) {
    report.error = err && err.stack ? err.stack : String(err)
    throw err
  } finally {
    fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify(report, null, 2))
  }
}
"""


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('vsix', nargs='?', type=Path, default=DEFAULT_VSIX)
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

    with tempfile.TemporaryDirectory(prefix='union-84-e2e-', dir='/tmp' if sys.platform == 'darwin' else None) as tmp:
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

        initial_list = [x for x in run_cli('--list-extensions').splitlines() if x.strip()]
        assert initial_list == [], f'Expected empty extensions dir, got {initial_list}'

        run_cli('--install-extension', str(vsix_path), '--force')
        installed = [x for x in run_cli('--list-extensions', '--show-versions').splitlines() if x.strip()]
        assert len(installed) == 1 and installed[0].startswith('union.union@'), (
            f'Expected ONLY union.union installed, got: {installed}'
        )
        print('CLI offline install confirmed:', installed, flush=True)

        installed_dirs = [p for p in ext_dir.iterdir() if p.is_dir() and p.name.startswith('union.union-')]
        assert len(installed_dirs) == 1, f'Expected 1 installed union.union dir in {ext_dir}, got {installed_dirs}'
        installed_ext_dir = installed_dirs[0]

        runner_dst = root / 'runner.cjs'
        runner_dst.write_text(RUNNER_JS, encoding='utf-8')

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
            raise RuntimeError(f'VS Code UniChem E2E runner failed (rc={proc.returncode}): {report.get("error")}')

        if trace_file.is_file():
            trace_lines = [l for l in trace_file.read_text(encoding='utf-8').splitlines() if l.strip()]
            print(f'Load trace entries recorded: {len(trace_lines)}', flush=True)


if __name__ == '__main__':
    main()
