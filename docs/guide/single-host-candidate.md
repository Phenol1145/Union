# Single-Host Candidate VSIX (`#96` / `OPEN-6.c`)

Covers issue [**#96**](https://github.com/Phenol1145/Union/issues/96) (parent epic [#70](https://github.com/Phenol1145/Union/issues/70), independent acceptance [#76](https://github.com/Phenol1145/Union/issues/76)), building the single offline `union.union` (`2.1.0`) candidate VSIX bundling all 18 real migrated built-in subplugins (`#84–#91`, `#93–#95`).

## 1. Build Provenance, Inventory Reconciliation & Archive Hygiene

- **Builder**: `vscode-union/scripts/build-vsix.mjs` (invokes `scripts/platform/single-host/synthesize-manifest.mjs`, `esbuild 0.25.12`, and locked `@vscode/vsce 3.9.2` in an isolated staging directory; preserves `vscode-union/package.json` and `scripts/platform/vsix/pack.py` intact for the legacy `basic/plugins` `test_pack.py` contract).
- **Toolchain & Lockfile**:
  - `Node.js`: `v24.14.1`
  - `pnpm`: `11.23.0` (`pnpm-lock.yaml` SHA-256: `dcd4031d6ad52fd53e35b517ca6eda04dba85d5f8c998d1731810ba22cac3f62`, recorded as provenance in `vsix-build-report.json` and never bundled inside the `.vsix`)
  - `vsce`: `3.9.2` (offline `--no-dependencies`)
  - `v2-inventory.json`: `payloadSha256 = a031e09927b226def651f0b065bb7839c6a3175c6e66f6e60c2e3ee7aeac2c34` (`v2.0.0` @ `eb591d9d827809bdcde2fe52616fee65a1194c87`)
- **Current build**. The [manifest reconciliation](single-host-manifest.md) accounts for the retired UniData index command and its two menus. All 11 adjusted count deltas must be zero.
  - `18` real migrated builtin modules (`13` former pack members + `5` former standalone modules, zero `_skeleton` stubs)
  - `351` commands, `338` source menu items (+ `327` synthesized `commandPalette` enablement gates), `86` keybindings, `33` views, `23` viewContainers, `8` customEditors, `61` configuration properties, `14` languages, `11` grammars (`10` unique `scopeName`s), `1` submenu
- **Notices, Licenses & Runtime Assets Included Inside VSIX**:
  - `extension/LICENSE` (`MIT License`, Uni- Family Authors)
  - `extension/THIRD_PARTY_NOTICES.md`
  - `extension/notices/` (`cordis-LICENSE.txt`, `cosmokit-LICENSE.txt`, `katex-LICENSE.txt`, `kityminder-LICENSE.txt`, `onelook-union-root-LICENSE.txt`, `unidit-LICENSE.txt`, `unidoc-LICENSE.txt`, `unimcp-LICENSE.txt`, `unipapers-LICENSE.txt`)
  - Runtime module resources: `extension/modules/unikeys/media/editor.html` and `extension/modules/unimcp/bin/unimcp-mcp-server.js`
  - Output checksums: `union.union-2.1.0.vsix.sha256` and `SHA256SUMS` alongside `vsix-build-report.json`
- **Archive Hygiene Gate (`inspectSingleHostVsix`)**:
  - Rejects symlinks, path traversal, case-insensitive ZIP duplicates, `node_modules/`, `test/`/`tests/`, `scripts/`, `.git/`, `.vscode/`, `.env`, `.ts`/`.tsx`/`.map`/`.py`/`.db`/`.sqlite`/`.lock`, `pnpm-lock.yaml`, `tsconfig.json`, `esbuild.mjs`, secret tokens, personal paths, and unmigrated `_skeleton` markers.

## 2. Kernel Fix: Pre-Activation `setModuleEnabled(false)` Sync

In `vscode-union/src/host/kernel.ts` (`SingleHostKernel.setModuleEnabled`), disabling a module while it is still `'registered'` or `'failed'` (never activated yet) previously received `[]` from `deactivateModule(...)` and skipped updating `frontendServices.modules`, causing `union.capabilities.getModule(...)` to report `enabled: true` until a prior activation occurred (observed in `#89`/`#90`/`#91`).

`setModuleEnabled` now transitions every disabled target in `frontendServices.modules` via `disableModule(..., { cascade })` when its state is not already `'disabled'`, ensuring `union.capabilities.getModule(canonicalId)` immediately returns `{ state: 'disabled', enabled: false }` and `hasCapability(...)` returns `false` without loading the module (`loadCount === 0`).

## 3. Isolated VS Code 1.151.1 E2E & All-18 Activation Matrix

The following historical run predates the removal of the index command. New runs check for 351 commands.

Executed in isolated `VS Code 1.151.1` (`macOS arm64`, fresh `--user-data-dir`, `--extensions-dir`, `HOME`, `TMPDIR`, `--use-inmemory-secretstorage`, `--use-mock-keychain`, `--proxy-server=http://127.0.0.1:1`):

- **Offline single-VSIX install**: `code --list-extensions --show-versions` outputs strictly `['union.union@2.1.0']`.
- **Empty-window startup**: `activatedModules === []`, `registeredModules.length === 18`, `totalLoadCount === 0`, `totalSetupCount === 0`, `startupSecretProbeCount === 0`, all `352` declared commands registered in `vscode.commands.getCommands(true)`.
- **Pre-activation disable verification**: disabling `unistorage` while `'registered'` updates `union.capabilities` / `frontendServices.modules.getModule('union.unistorage')` to `{ state: 'disabled', enabled: false }` immediately, intercepts `unistorage.openWorkbench` with `MODULE_DISABLED`, and keeps `loadCount === 0`.
- **All 18 individual cycles**: each of the 18 modules activates on demand (`loadCount === 1`, `setupCount === 1`, only that target module active) and deactivates cleanly (`activatedModules === []`).
- **All 18 co-activation & teardown**: all 18 modules co-activate in the same VS Code window (`activatedModules.length === 18`, `loadedBuiltinFiles.length === 18`, `failedModules.length === 0`, `union.manager.getStatus` shows `activeCount: 18`), survive negative checks (`NOT_FOUND` on unknown command, `MODULE_DISABLED` on disabled `unichem`, clean re-enable), deactivate all 18 cleanly, and re-activate `unimap` (`loadCount === 1`, `setupCount === 2`).

## 4. Startup & Lazy-Load Benchmark vs `v2.0.0` (`18+1` Multi-VSIX Baseline)

Methodology: `1` warmup run (discarded) + `3` interleaved isolated VS Code `1.151.1` (`darwin-arm64`) samples comparing `union.union-2.1.0.vsix` against the `19`-VSIX `v2.0.0` baseline packaged via `scripts/platform/vsix/pack.py`.

| Metric | Single-Host (`union.union` 2.1.0) | `v2.0.0` `18+1` Multi-VSIX | Delta / Comparison |
| --- | --- | --- | --- |
| Installed Extensions | `1` (`union.union@2.1.0`) | `19` (`13 member + 5 separate + 1 pack`) | `-18` extensions (`-94.7%`) |
| Packaged VSIX Total Size | `2,124,537` bytes (`2.03 MB`) | `10,243,355` bytes (`9.77 MB`) | `-79.26%` artifact size |
| Unused Modules Loaded on Empty Window | `0 / 18` | `17 / 18` (eager `onStartupFinished`) | `17` unused modules eliminated |
| Wall-Clock Launch-to-Ready (`median`) | `1999.0 ms` (`mean 2021.33 ms`, `p95 2065.6 ms`) | `2071.0 ms` (`mean 2108.0 ms`, `p95 2269.9 ms`) | `-72.0 ms` faster median launch |
| Single-Host Kernel Startup (`median`) | `105.0 ms` (`ext.activate() 135.05 ms`) | N/A (eager `onStartupFinished` across 17 exts) | Host-only startup |
| First Module Trigger (`uniidentity.openStudio`) | `9.64 ms` median (`1/18` loaded, `17` unloaded) | `0.42 ms` median (already pre-loaded at startup) | Lazy-loads on demand vs pre-loaded |
| 4 Core Entry Modules Activation (`median`) | `18.03 ms` (`4/18` loaded) | `5.55 ms` (already pre-loaded at startup) | Only 4 modules loaded vs 18 |
| All 18 Modules Activation (`median`) | `102.02 ms` (`18/18` loaded) | `99.64 ms` (`18/18` loaded) | Comparable full-load cost |

## 5. Reproducible Verification Commands

```sh
# 1. Build workspace packages
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. TypeScript strict checks
./node_modules/.bin/tsc -p vscode-union/tsconfig.json --noEmit
./node_modules/.bin/tsc -p vscode-union/src/services/tsconfig.services.json --noEmit

# 3. Build single-host candidate VSIX + provenance + SHA256SUMS
node vscode-union/scripts/build-vsix.mjs --json
(cd vscode-union/dist && shasum -a 256 -c SHA256SUMS)

# 4. Run all vscode-union unit/integration tests (including candidate96.test.mjs)
node --test --test-timeout=30000 vscode-union/test/*.test.mjs

# 5. Run real isolated VS Code E2E + v2.0.0 benchmark
python3 -I -B vscode-union/test/candidate96-vscode-e2e.py

# 6. Verify legacy 19-VSIX pack.py contract & CI basic/plugins group
python3 -B scripts/platform/vsix/test_pack.py
node scripts/ci/run-group.mjs --group basic/plugins --out /tmp/plugins-96
```

## 6. Known Limitations & Rollback

- **Platform coverage**: Real isolated VS Code desktop E2E and benchmarks ran on `macOS arm64` (`VS Code 1.151.1`); `Windows x64` and `Linux x64` desktop VS Code runs are not verified on this host.
- **VSIX ZIP timestamp variance**: `vsce package` embeds ZIP entry timestamps at packaging time, so `vsixSha256` corresponds to the specific build output while compiled `dist/extension.js`, `dist/builtins/*.js`, `package.single-host.json`, and `dist/manifest-report.json` are byte-identical across builds.
- **Rollback**: Run `git revert <commit-sha>` to revert `vscode-union/src/host/kernel.ts`, `vscode-union/scripts/build-vsix.mjs`, `vscode-union/THIRD_PARTY_NOTICES.md`, `vscode-union/test/candidate96*`, and this document; reinstall the `v2.0.0` `18+1` VSIX set if reverting an installed profile.
