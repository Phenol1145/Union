# Isolated System Acceptance, Upgrade & Rollback Rehearsal (`#97` / `OPEN-6.d`)

Covers issue [**#97**](https://github.com/Phenol1145/Union/issues/97) (parent epic [#70](https://github.com/Phenol1145/Union/issues/70), independent acceptance [#76](https://github.com/Phenol1145/Union/issues/76), Wave 6 candidate baseline [#96](https://github.com/Phenol1145/Union/issues/96) @ `2bbbcbd87c6bdc91ed313665f709d2ce2e8e2c9a`).

All rehearsals run in isolated temporary directories (`0o700`, isolated `HOME`, `TMPDIR`, `--user-data-dir`, `--extensions-dir`, loopback-only ports, `--use-inmemory-secretstorage`, `--use-mock-keychain`, `--proxy-server=http://127.0.0.1:1`) and never read or mutate real user profiles, vaults, OS keychains, or host VS Code installations.

---

## 1. Candidate Build & Provenance

This section records the original candidate and its measurements. For a new build, the [current manifest](single-host-manifest.md) has 351 commands, 338 source menu items and 327 generated command palette entries.

| Artifact / Metadata | Value / Digest |
| --- | --- |
| Candidate VSIX | `vscode-union/dist/union.union-2.1.0.vsix` (`2,124,537` bytes, `vsce 3.9.2` offline `--no-dependencies`) |
| Candidate VSIX SHA-256 | `046ee32d234b64987ad37ea4ab748f7b2430f64d4fce2e8e34a0a0b9d58ceb53` |
| `v2-inventory.json` (`v2.0.0` @ `eb591d9d`) | `payloadSha256 = a031e09927b226def651f0b065bb7839c6a3175c6e66f6e60c2e3ee7aeac2c34` (`0` deltas across 11 dimensions) |
| `pnpm-lock.yaml` SHA-256 | `dcd4031d6ad52fd53e35b517ca6eda04dba85d5f8c998d1731810ba22cac3f62` |
| Baseline Commit (`#96`) | `2bbbcbd87c6bdc91ed313665f709d2ce2e8e2c9a` |
| Target Release Branch Commit (`#97`) | Recorded on `release/union-2` upon merge (rehearsal commit on `gemini/issue-97-isolated-rehearsal`; verify via `git rev-parse HEAD`) |
| Host Environment | `macOS arm64` (`darwin-arm64`), `Node.js v24.14.1`, `pnpm 11.23.0`, `Python 3.14`, `Docker 29.6.2` |

### `union.union-2.1.0.vsix` vs `v2.0.0` (`19`-VSIX Baseline)

- **Single-Host (`2.1.0`)**: `1` offline VSIX (`union.union@2.1.0`), `18` real bundled builtin modules (`dist/builtins/*.js`), `352` commands, `340` menu items (+ `328` synthesized `commandPalette` gates), `86` keybindings, `33` views, `23` viewContainers, `8` customEditors, `61` configuration properties, `14` languages, `11` grammars (`10` unique `scopeName`s), `1` submenu, `10` third-party license notices (including `highlightjs-LICENSE.txt`), `0` `_skeleton` markers, lazy activation (`0/18` loaded on empty window, `0` startup SecretStorage probes).
- **Legacy (`v2.0.0` via `scripts/platform/vsix/pack.py`)**: `19` VSIX archives (`13` pack members + `5` standalone extensions + `1` `extensionPack` aggregator `union.union@2.0.0`), eager `onStartupFinished` across legacy extensions.

---

## 2. Blank + 3 Legacy `v2.0.0` Profile Matrix: Interrupt, Retry, Upgrade, Rollback & Re-Upgrade

Implemented in `scripts/platform/rehearsal/isolated-system.mjs` and verified in `scripts/platform/rehearsal/isolated-system-rehearsal.test.mjs`:

| Profile Kind | Initial Topology | Legacy State & Overrides Seeded | Interrupt & Negative Controls | Retry & Upgrade (`2.1.0`) | Full Rollback (`v2.0.0`) & Re-Upgrade (`2.1.0`) |
| --- | --- | --- | --- | --- | --- |
| `blank-fresh` | `blank` (`0` legacy exts) | Empty `--extensions-dir`, empty `--user-data-dir`, blank workspace | Tampered backup (`BACKUP_MISMATCH`), `EEXIST` overwrite rejection, unconfirmed upgrade (`CONFIRMATION_REQUIRED`) | `0` migration items; installs unpacked `union.union-2.1.0.vsix` (`1` ext, `18` registered, `0` loaded at startup); `unimap`, `uniidentity`, `unichem` lazy-activate cleanly | Restores `3` baseline files byte-for-byte; retains `86` post-upgrade files in `retained/`; re-upgrades cleanly to `single-host-clean` |
| `v2-legacy-minimal` | `13+1` (`13` legacy exts + `union.union@2.0.0`) | `User/settings.json` (`unimap.*`, `unistorage.*`, `unidataset.autoSync`), `keybindings.json` + `.unikeys-bak`, `unidit` disabled, 3rd-party `ms-python.python` (enabled) & `esbenp.prettier-vscode` (disabled) | Unguarded coexistence detects `286` collisions; guarded mode `ok=true` (`12` warnings, `0` dual writebacks); mid-write crash leaves `journal.json` `in-progress` + `.tmp-crash-leftover` | Retry cleans `.tmp-*`, migrates `2` items (`settings`, `keybindings`), preserves `unidit` & standalone `uniidentity` disabled (`MODULE_DISABLED`, `loadCount=0`), leaves 3rd-party exts untouched | Restores `22` baseline files byte-for-byte; retains `104` post-upgrade files in `retained/`; `recover-legacy` + `rollbackStateMigration` + re-upgrade to `2.1.0` verified |
| `v2-legacy-full-18` | `18+1` (`18` legacy exts + `union.union@2.0.0`) | Full `18` modules (`unichem` disabled), `unimap.serverToken` secret-bearing setting, `.unimap/{shortcuts,unikeys}.json`, XDG `unikeys.json`, `LocalDraft` (`recovery-v1` + `type-drafts-v1`), `TypedGraph` (`r1`), `KernelDatasetStore` `study` table (`r1` pinned/live refs), `.um` artifacts, CRLF `source.md`, `installed.sqlite` (`2.0.0`), explicit `mementos` + redacted `reauthDescriptors` | Unguarded detects `369` collisions; plaintext secret in bundle rejected (`PLAINTEXT_SECRET_FORBIDDEN`); mid-write crash + tampered backup rejected; `STALE` tensor restore rejected | Retry migrates `13` items with `0` plaintext secrets in `journal.json` and `startupProbeCount=0`; upgrades `TypedGraph` `r1->r2`, tensor rev `1->2` (`pinned` stays rev `1`, `live` resolves rev `2`), `LocalDraft` `r1->r2`, `installed.sqlite` `2.0.0->2.1.0` (keeping `2.0.0` in `previous`) | Restores `42` baseline files byte-for-byte (`r1` graph/table/draft, CRLF `source.md`, `installed.sqlite` `2.0.0`); preserves `124` post-upgrade files (`r1`+`r2`, rev `1`+`2`, `post-upgrade-2.1.um`) in `retained/`; re-upgrade to `2.1.0` verified |
| `v2-legacy-custom-partial` | `17+1-no-unidata` (`17` legacy exts, `unidata` absent) | `union.unimaterials` alias, custom ports (`49123`/`49124`), SQLite `state.vscdb` workspace-disabled `unichem`, residuals (`.obsolete`, unregistered `vscode-unicards`, corrupt dir), `installed.sqlite` (`1.99.0` previous slot), pre-existing `.tmp-97-stale-partial` | Unguarded detects `347` collisions; abort leaves `snapshotProfileState` 100% byte-identical; mid-write crash recovers without corrupting residuals or 3rd-party exts | Retry cleans pre-existing `.tmp-*`, migrates `3` items, ignores residual dirs for enablement, preserves both `unichem` and missing `unidata` disabled (`MODULE_DISABLED`), `SingleHostKernel` boots cleanly | Restores `41` baseline files byte-for-byte; retains `125` post-upgrade files in `retained/`; re-upgrade preserves `unichem` & `unidata` disabled cleanly |

---

## 3. Dual-Engine & Activepieces CE Bidirectional Transfer + Disconnect Reconciliation

### A. Deterministic Dual-Engine + Gateway + HTTP `409` + Disconnect Rehearsal (`isolated-system.mjs`)

Exercised against real `@uni/uniengine` (`UniDataEngine`), `@uni/uniflowengine`, `@uni/unigateway` (`createGateway` + `serveGateway`), `@uni/unimap-engine`, `@uni/engine-host`, `@uni/gateway-console`, and `deploy/activepieces/{flow-tickets.mjs,transfer-client.mjs}`:

- **Selection & Privacy Boundary**: `storage.resources.ingestWeb` -> `prepareIngest({ fields: ['body'] })` strips hidden `<title>`, `<aside hidden>`, and source URLs from preview and `.um` output.
- **Standalone Artifacts & Offline Reopen**: `openUnique({ target: 'um', content })` reopens `.um` artifact after gateway/source shutdown.
- **Preview Confirmation & Cancel**: pre-submit `view.cancel` leaves `SQLite total_changes()` unchanged and rejects subsequent `submit` with `NOT_FOUND`; queued `view.cancelJob` transitions job to terminal `cancelled`.
- **Redelivery / Retry & One-Time Ticket Contract**: `createFlowTickets` enforces route binding, single-use redemption (replay returns `403`), and expiry; re-running a `committed` `operationId` returns the identical receipt with `0` duplicate rows in `storage_resource_receipts`.
- **Conflict Detection (`CONFLICT` & Literal HTTP `409`)**:
  - Stale `expectedRevision: ''` writeback returns `rejected` (`reason: 'CONFLICT'`).
  - Re-submitting `operationId` with mismatched `inputRef` rejects with `CONFLICT`.
  - Real `gateway-console` `/manage` server (`startConsole`) rejects superseded `planId` apply with literal **HTTP `409` (`PLAN_CONFLICT`)**.
- **Mid-Flight Disconnect & Bidirectional Reconciliation**:
  - **DataEngine disconnect**: Simulated response drop after commit leaves `uniflowengine` job in `unknown`; stopping `unidataengine` completely leaves `uniflowengine` (`flow.status`, local `queued` job submission) and offline `openUnique` `.um` readers operational while refusing to fabricate `committed` (`degradedB.status === 'unknown'`). After restarting `unidataengine` on the same `source.sqlite` + `vaultRoot`, `worker.reconcile(planA)` converges to `committed` with exact `receiptId`/`resultRef` and zero duplicate writes (`storage_resource_receipts` count = `3`).
  - **FlowEngine disconnect**: Stopping `uniflowengine` leaves `unidataengine` local `storage.resources.search` operational; restarting `uniflowengine` on the same `jobs.sqlite` preserves all job states and receipts.
  - **Audit Sanitization**: Zero plaintext document bodies, hidden markers, or credentials appear in Gateway audit logs.

### B. External Runtime Verification Results (Honest Environment Status)

| External Tier | Status in Current Run | Exact Observed Outcome |
| --- | --- | --- |
| **Lean 4 (`v4.36.0` via `ELAN_HOME`)** | **PASSED** (`9.13s`) | `PATH="$HOME/.elan/bin:$PATH" ELAN_HOME="$HOME/.elan" node --test scripts/ci/checks/core-integration.test.mjs` — Tier 1 (`UniGateway`, `UniDataEngine`, `UniFlowEngine`, `Negative Controls`) + Tier 2 (`External Lean 4 v4.36.0`: real `@uni/type-kernel` & `abstract.graph.verifyTorsion` valid/invalid proofs) passed (`6/6`; Tier 3 skipped without `UNION_RUN_ACTIVEPIECES=1`, `evidenceSha256=649edd1061d8`) |
| **Activepieces CE `0.95.0` (Isolated Docker Compose)** | **PASSED** (`8m51s`) | `node deploy/activepieces/flow-engine.mjs --transfer` — isolated project `union-flow-532c2a21-eb98-4144-8511-f3ea4b591cde` (`PGLITE`, `AP_NETWORK_MODE=STRICT`, pinned `@activepieces/piece-webhook@0.3.1` & `@activepieces/piece-http@0.13.8`) passed all 9 steps (`FLOW PASS ingest.committed.18b72c27`, `cancel.zero-writes`, duplicate redelivery `produce.committed.9693e520`, `produce.rejected.c5eb0ae5`, `produce.unknown.e449a68d`, `reconcile.committed.e449a68d`, `offline`, `complete`) and removed isolated services/volumes |
| **VS Code `1.151.1` Desktop E2E (`candidate96-vscode-e2e.py`)** | **PASSED** (`3m26s`) | `python3 -I -B vscode-union/test/candidate96-vscode-e2e.py vscode-union/dist/union.union-2.1.0.vsix --samples 1` — offline install (`union.union@2.1.0`), empty startup (`0/18` loaded, `352` commands, `startupMs=44`), pre-activation `MODULE_DISABLED`, all 18 individual & co-activation cycles (`failedCount=0`, `156` trace entries), and `v2.0.0` 19-VSIX packaging contrast (`2,124,537` vs `10,243,355` bytes, `-79.26%`) |
| **Legacy `6e747ee` Checkout (`rehearsal.test.mjs`)** | **SKIPPED** (1 test) | `node --test scripts/platform/rehearsal/rehearsal.test.mjs` — 2 deterministic rejection tests passed; 1 cross-checkout `6e747ee` test skipped honestly because `UNION_LEGACY_ROOT` is not set in this clone |
| **Legacy 13-Extension `native-host/run.py`** | **NOT RUN** (`UNBUILT` legacy dirs) | `scripts/workflow/native-host/run.py` launches the 13 individual legacy `vscode-*` source directories (`--extensionDevelopmentPath`), which are unbuilt in this single-host clone; single-host desktop coverage is verified via `candidate96-vscode-e2e.py` instead |

---

## 4. Honest 18-Module Tested-Scope Matrix (`#84–#90`, `#91`, `#96`, `#97`)

> **Policy**: Only behaviors directly executed and asserted in repository tests/harnesses are listed as verified; pilot results are never extrapolated across untested surfaces.

| # | Extension ID | Origin (`v2.0.0`) | Verified Surface & Evidence | Uncovered / Out-of-Scope Surface |
| --- | --- | --- | --- | --- |
| 1 | `union.unichem` | Standalone `0.1.0` (`#84`) | `unichemPilot.test.mjs` (4 tests): lazy-load on `.cif`/`.xyz`/`.vasp`, rotation/occlusion picking, 2/3/4-atom measurement, degenerate geometry prompt, disable fallback (`loadCount=0`) & re-enable; `unichem-vscode-e2e.py` & `candidate96-vscode-e2e.py` (`unichem.openWorkbench`); `#97` preserves disabled choice in `18+1` and `17+1` across rollback/re-upgrade | Live remote crystal DB fetch; concurrent multi-user Webview edits; Windows/Linux desktop hosts |
| 2 | `union.unimap` | Pack Member `0.6.8` (`#85`, `#91`) | `uniditSession.test.mjs` (6 tests), `roundtrip91.test.mjs` (4 tests), `roundtrip91-vscode-e2e.py`, `candidate96-vscode-e2e.py` (`unimap.open`): shared Type Editor session, 9-type non-coercing roundtrip, `LocalDraft` (`recovery-v1`, `type-drafts-v1`), `TypedGraph` `r1->r2`, `Unique` `.um`/`.html`/`.svg` offline reopen, `#97` `unimap.serverToken` redaction & rollback | Large (>10k node) canvas rendering; live post-reauth remote sync after `unimap.serverToken` prompt; Windows/Linux desktop hosts |
| 3 | `union.unidit` | Pack Member `0.5.2` (`#85`, `#91`) | `uniditSession.test.mjs`, `roundtrip91.test.mjs`, `roundtrip91-vscode-e2e.py`, `candidate96-vscode-e2e.py` (`unidit.refreshVaultIndex`): shared Type Editor fence, disable fallback & listener disposal, `#97` `13+1` preserves `unidit` disabled (`MODULE_DISABLED`, `loadCount=0`) | Live inline ghost-text / turbo-completion LLM requests (disabled in isolated suites); Windows/Linux desktop hosts |
| 4 | `union.unistorage` | Pack Member `0.6.8`, alias `union.unimaterials` (`#86`, `#91`) | `storageDataset.test.mjs` (3 tests), `roundtrip91.test.mjs`, `candidate96.test.mjs`, `candidate96-vscode-e2e.py` (`unistorage.openWorkbench`): single vs co-enabled `unidataset.*` ownership, TableDB keyboard state machine & `#81` priority, KaTeX + multiline TS + row/col reorder preserving `elementId`, pre-activation `setModuleEnabled(false)` fix, `#97` `union.unimaterials` alias detection & `study` rev `1`/`2` rollback | Multi-MB binary attachment streaming; Windows/Linux desktop hosts |
| 5 | `union.unidata` | Standalone `0.3.2`, historical `vscode-unidataset` (`#86`) | `storageDataset.test.mjs`, `candidate96-vscode-e2e.py` (`unidataset.refresh`): co-enabled `unidataset.*` ownership, structured SQL query & table save via UniGateway, `#97` `17+1-no-unidata` keeps `unidata` disabled without silent opt-in | External remote DB connectors beyond local SQLite/DuckDB synthetic fixtures; Windows/Linux desktop hosts |
| 6 | `union.unikeys` | Pack Member `0.4.2` (`#87`) | `batchEditors87.test.mjs`, `state-migration.test.mjs`, `candidate96-vscode-e2e.py` (`unikeys.openStudio`): `0` startup load, isolated `keybindings.json` + `.unikeys-bak` merge/preservation, zero hijack on text/TableDB inputs, `#97` `.unimap/{shortcuts,unikeys}.json` & XDG config migration, `media/editor.html` bundled in VSIX | Live desktop keybinding chord interaction with 3rd-party Vim/Emacs extensions |
| 7 | `union.unioffice` | Pack Member `0.4.0`, historical `vscode-unidoc` (`#87`) | `batchEditors87.test.mjs`, `candidate96-vscode-e2e.py` (`unidoc.refreshOfficeWorkspace`): `.docx`/`.xlsx`/`.pptx`/`.pdf`/`.md` synthetic preview, spreadsheet export confirmation, read-only rejection & disabled fallback, `#97` `unidoc.libreofficeBackend` config inheritance | Real LibreOffice (`soffice`) headless conversion (`unidoc.libreofficeBackend: 'off'` in isolated runs) |
| 8 | `union.unidesign` | Pack Member `0.1.4` (`#87`) | `batchEditors87.test.mjs`, `candidate96-vscode-e2e.py` (`unidesign.openStudio`): SVG preview, XSS sanitization, constrained edits, `sourceSha256` provenance, save/reopen & read-only rejection | Large multi-layer vector canvas stress testing; Windows/Linux desktop hosts |
| 9 | `union.unisearch` | Pack Member `0.3.3` (`#88`) | `batchResearch88.test.mjs`, `candidate96-vscode-e2e.py` (`unisearch.openBrowser`): offline index search, controlled `FlowEngine` search, bypass rejection, revoke/offline isolation; `WebKernel` fails closed (`POLICY_BLOCKED`) when unconfigured | Live internet search providers (offline/stubbed in isolated suites) |
| 10 | `union.unipapers` | Pack Member `1.3.3` (`#88`) | `batchResearch88.test.mjs`, `candidate96-vscode-e2e.py` (`unipapers.openPdfForAnnotation`): PDF page/selection/annotation -> card provenance, moved/missing source errors, disabled-UniPapers jump guidance | Real local Zotero 7/8 HTTP API (`apiBaseUrl` pointed to closed `127.0.0.1:1`, empty `zoteroDataDir`) |
| 11 | `union.unianki` | Pack Member `0.5.2`, historical `vscode-unicards` (`#88`) | `batchResearch88.test.mjs`, `candidate96-vscode-e2e.py` (`unianki.refresh`): card provenance, deduplication, tab reopen, FSRS scheduling, moved/missing errors; `#97` unregistered `vscode-unicards` residual ignored safely | Live AnkiConnect / cloud sync; Windows/Linux desktop hosts |
| 12 | `union.unilab` | Pack Member `0.2.4` (`#89`) | `batchCompute89.test.mjs`, `core-integration.test.mjs`, `candidate96-vscode-e2e.py` (`unilab.openWorkbench`): pinned-revision JS code-cell execution in `FlowEngine` (QuickJS), zero shell bypass, sandbox network rejection, deactivate/reopen reconciliation | Non-JS execution providers (Python/Jupyter/PTC remain external/disabled) |
| 13 | `union.unitime` | Standalone `0.2.1` (`#89`) | `batchCompute89.test.mjs`, `candidate96-vscode-e2e.py` (`unitime.openWorkbench`): multi-window single-settlement (`settlementCount=1`), timeout, cancel, workspace switch; `#97` explicit `unitime.timeZone` memento migration | OS sleep/wake clock drift over multi-hour desktop runs |
| 14 | `union.unimanager` | Pack Member `0.4.0` (`#89`) | `batchCompute89.test.mjs`, `manager.test.mjs`, `candidate96-vscode-e2e.py` (`unimanager.openWorkbench`): conflict detection, milestone linking, offline history, credential/workspace isolation, `union.manager.getStatus`, ARIA/keyboard UI checks | Live remote GitHub/Linear issue sync; Windows/Linux desktop hosts |
| 15 | `union.uniidentity` | Standalone `0.1.0` (`#90`) | `batchAgents90.test.mjs`, `candidate96-vscode-e2e.py` (`uniidentity.openStudio`): versioned identity switch without privilege escalation, `#97` explicit `uniidentity.localMounts` migration, `13+1` preserves disabled (`MODULE_DISABLED`) | Enterprise SSO/OIDC identity providers |
| 16 | `union.uniskills` | Standalone `0.1.0` (`#90`) | `batchAgents90.test.mjs`, `candidate96-vscode-e2e.py` (`uniskills.openBrowser`): skill ordering, deduplication & versioning, zero startup probes | Remote skill registry downloads (offline-only) |
| 17 | `union.uniagents` | Pack Member `0.7.1` (`#90`) | `batchAgents90.test.mjs`, `candidate96-vscode-e2e.py` (`uniagents.openDashboard`): dependency order (`uniidentity`, `uniskills`), delegation, writeback, mid-flight `REVOKED`, replay rejection, `WORKSPACE_MISMATCH`, on-demand consent & zero secret leak; `#97` `MockCredentialService` zero startup keychain probe | Live paid LLM API calls & real OS Keychain UI prompts |
| 18 | `union.unimcp` | Pack Member `0.6.0` (`#90`) | `batchAgents90.test.mjs`, `candidate96-vscode-e2e.py` (`uniconsole.open`): standalone operation without dependencies, `unimcp.*` namespace isolation & policy enforcement, `modules/unimcp/bin/unimcp-mcp-server.js` bundled in VSIX | External desktop MCP host apps (Claude Desktop / Cursor) spawning stdio binary over OS IPC |

---

## 5. Compatibility Boundaries & Optional Tooling

- **Separate Backends**: `UniDataEngine`, `UniFlowEngine`, and `UniGateway` are deployed and upgraded independently of `union.union-2.1.0.vsix`. Upgrading the VS Code extension does **not** automatically overwrite engine binaries, start background daemons, or migrate live vaults without explicit confirmation.
- **Third-Party & Legacy Extensions**: `union.union@2.1.0` never silently uninstalls legacy `union.*` extensions or modifies third-party extensions (`ms-python.python`, `esbenp.prettier-vscode`, etc.). Conflicting legacy `union.*` extensions must be disabled (with window reload) to prevent static `package.json` contribution collisions; if kept enabled, `SingleHostKernel` yields conflicting modules under a coexistence guard.
- **Optional Tooling**:
  - `Lean 4 v4.36.0` (`ELAN_HOME`): required only for formal `@uni/type-kernel` / `abstract.graph.verifyTorsion` proofs.
  - `Docker` + pinned `activepieces/activepieces:0.95.0` & `node:24.14.1-bookworm-slim`: required only for live containerized Activepieces CE webhook rehearsals.
  - `VS Code 1.151.1` + `Playwright`: required for desktop Extension Host & Webview E2E runs (`macOS arm64` verified; `Windows x64` and `Linux x64` desktop VS Code hosts remain untested here).
  - `LibreOffice`, `Zotero`, paid model keys: disabled/stubbed in isolated runs.

---

## 6. Reproducible Commands

```sh
# 1. Build workspace packages (excluding @uni/operation-entries) & candidate single-host VSIX
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build
node vscode-union/scripts/build-vsix.mjs --json
(cd vscode-union/dist && shasum -a 256 -c SHA256SUMS)

# 2. Run Wave 7 (#97) isolated system rehearsal + legacy rehearsal tests
node --test scripts/platform/rehearsal/*.test.mjs
node scripts/platform/rehearsal/isolated-system.mjs --json

# 3. Run single-host migration, state-migration, and v2.0.0 upgrade-rehearsal suites
node --test scripts/platform/single-host/*.test.mjs scripts/platform/upgrade-rehearsal/upgrade-rehearsal.test.mjs
python3 -B scripts/platform/vsix/test_pack.py

# 4. Run core integration (with Lean 4 v4.36.0 on PATH) & isolated VS Code 1.151.1 E2E
PATH="$HOME/.elan/bin:$PATH" ELAN_HOME="$HOME/.elan" node --test scripts/ci/checks/core-integration.test.mjs
python3 -I -B vscode-union/test/candidate96-vscode-e2e.py vscode-union/dist/union.union-2.1.0.vsix --samples 1

# 5. Run live isolated Activepieces CE 0.95.0 bidirectional transfer rehearsal (requires Docker)
node deploy/activepieces/flow-engine.mjs --transfer
```

---

## 7. Step-by-Step Rollback Instructions

1. **Stop all writers first**: Close VS Code windows and stop `UniGateway` / `UniDataEngine` / `UniFlowEngine` before touching files or SQLite databases (ensure no `-wal` or `-shm` sidecars remain open).
2. **Preserve `2.1.0` post-upgrade additions separately** (`retained/`): Archive `candidate/` workspace, drafts, receipts, and `.um` products into a new immutable `retained/` directory (`createBaselineBackup` / `backupLegacy`) before restoring any `v2.0.0` snapshot. Never overwrite `2.1.0` additions in place.
3. **Restore verified `v2.0.0` state & extension profile**:
   - Workspace / runtime state: verify `baseline/manifest.json` SHA-256 and restore into a clean directory (`restoreBaseline` / `preserveAndRollback`), or roll back isolated state migration via `node scripts/platform/single-host/state-migration.mjs --rollback --target-state <stateRoot> --plan-id <planId>`.
   - VS Code extension profile: run `applyMigrationDecision({ ..., decision: 'recover-legacy' })` or uninstall `union.union@2.1.0` (`code --uninstall-extension union.union`) and reinstall the `v2.0.0` `19`-VSIX set (`code --force --do-not-include-pack-dependencies --install-extension ...`), keeping only one of `union.unidata` or `union.unistorage` enabled if reverting to pre-2.0.0 command registrations. Reload the VS Code window.
   - Managed runtimes (`gateway-console`): roll back engine slots to `2.0.0` via `plan rollback` / `apply` (using the preserved `previous` slot in `installed.sqlite`).
4. **Repository source rollback**:
   - `git revert <merge-or-commit-sha>` (reverts Wave 7 rehearsal harness and acceptance documentation without altering `scripts/ci/`, `scripts/platform/targets/`, or `vscode-union/package.json`).
