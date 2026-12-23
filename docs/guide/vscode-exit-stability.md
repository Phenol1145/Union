# VS Code Exit Stability & Teardown Hardening (Refs #264, #271)

This guide documents the teardown hardening applied to the single-host `union.union` VS Code extension (`vscode-union`), the repeatable exit-stability test harnesses, the attribution matrix across host configurations, and the current host-version coverage status (including VS Code `1.85` availability).

---

## 1. Root-Cause Teardown Audit & Hardening

An audit of `vscode-union/src/extension.ts` and `vscode-union/src/host/dynamicGateway.ts` identified five teardown hazards that can trigger non-zero exits, lingering child processes, or host-shutdown crashes (especially under VS Code `1.85` / older Electron extension hosts):

1. **Out-of-order `context.subscriptions` vs `deactivate()` disposal race (`extension.ts`)**
   - **Hazard**: Previously, `context.subscriptions.push({ dispose: () => { void kernel.dispose() } })` triggered `kernel.dispose()` in a fire-and-forget manner. Because `SingleHostKernel.dispose()` sets `#disposed = true` immediately before awaiting `#frontendHost.dispose()` and `#frontendServices.dispose()`, if VS Code disposed `context.subscriptions` before awaiting `deactivate()`, `deactivate()` saw `#disposed === true` and returned immediately while async cleanup hooks were still in flight.
   - **Fix**: Both `context.subscriptions` disposal and `deactivate()` now share a single idempotent `activeTeardown: Promise<void> | undefined` coordinator. Calling `deactivate()` concurrently, repeatedly, or after `context.subscriptions` disposal always awaits the same in-flight teardown promise.

2. **Unbounded async `deactivate()` hang (`extension.ts`)**
   - **Hazard**: VS Code's extension host enforces a hard shutdown deadline (typically 5 seconds in VS Code `1.85`), after which a stalled extension host is force-killed. An unbounded `await kernel.dispose()` could hang if a subplugin `onDispose` hook never settled.
   - **Fix**: `deactivate(options?)` wraps teardown in `withBoundedTimeout(..., DEFAULT_DEACTIVATE_TIMEOUT_MS = 3500)` (clamped to `[50, 10000]` ms), always clearing the timer in `finally` and attaching `.catch(() => {})` to background work so neither lingering timers nor unhandled rejections escape.

3. **Lingering `dynamicGateway` worker child processes (`dynamicGateway.ts` + `extension.ts`)**
   - **Hazard**: `callDynamicGateway()` spawned `unigateway-dynamic.mjs` via `execFile(..., { timeout: 60_000 })` without tracking active `ChildProcess` handles. If the host exited while a dynamic worker was in flight, the child process could survive extension teardown or cause Electron exit crashes.
   - **Fix**: `dynamicGateway.ts` now tracks all active `ChildProcess` handles and `AbortController` instances, increments a `shutdownGeneration` counter to cancel in-flight `resolveWorker()` calls before spawn, and exports `shutdownDynamicGateway({ timeoutMs })` and `getActiveDynamicGatewayProcessCount()`. During `deactivate()`, `shutdownDynamicGateway()` aborts controllers, destroys child stdio streams, sends `SIGTERM`, waits up to a bounded grace window (default 500 ms), and escalates to `SIGKILL` if any child remains alive.

4. **Unsaved dirty document draft preservation on teardown (`extension.ts`)**
   - **Hazard**: If a document tracked in `frontendServices.bus` had unsaved local edits (`dirty === true`) when VS Code initiated `deactivate()`, those edits were not explicitly flushed to `DraftRecoveryService` before `kernel.dispose()` ran.
   - **Fix**: Before disposing the kernel, `flushDirtyDocumentDrafts(kernel)` performs best-effort atomic writes via `frontendServices.drafts.saveDraft(...)` for any dirty open document whose content or version is newer than the on-disk draft, leaving cleanly saved files untouched.

5. **Exception-safe teardown & re-activation hygiene (`extension.ts`)**
   - **Hazard**: A failed `kernel.start()` left `activeKernel` populated; composite listener disposal in `onDidChangeDocument` could abort on the first throwing disposable; re-activation without prior `deactivate()` could leak the previous kernel.
   - **Fix**: `activate()` tears down any prior `activeKernel` first and cleans up if `kernel.start()` throws; `safeDispose()` isolates individual VS Code listener disposals; `deactivate()` never throws during host teardown.

---

## 2. Exit Code & Crash Attribution Matrix

All automated checks run in strictly isolated temporary directories (`--user-data-dir`, `--extensions-dir`, isolated `HOME`, synthetic in-memory `SecretStorage`, and `--use-mock-keychain` on macOS). Real user VS Code profiles, vaults, system keychain, and real UniGateway CLI links are never touched.

### A. Isolated Node Extension-Host Harness (`vscode-union/test/exitStability.test.mjs`)

Subprocesses load the real compiled `dist/extension.js` and exit naturally without calling `process.exit()`, proving zero ref'd timers or open handles remain.

| Scenario | Iterations | Exit Code | Unhandled Rejections / Exceptions | Lingering Child Procs | Key Invariants Verified |
| --- | :---: | :---: | :---: | :---: | --- |
| **Empty host** (0 modules activated) | 3 | `0` (3/3) | `0 / 0` | `0` | `totalLoadCount === 0`, `startupSecretProbeCount === 0`, synthetic `SecretStorage` untouched (`0` accesses), idempotent/concurrent `deactivate()` |
| **Single VSIX host** (builtin modules activated) | 3 | `0` (3/3) | `0 / 0` | `0` | Out-of-order `subscriptions.dispose()` before `await deactivate()` still awaits async `onDispose`; stuck `onDispose` bounded by `timeoutMs: 120` |
| **Unbound dynamic state** (no `link.json`) | 2 | `0` (2/2) | `0 / 0` | `0` | `dynamic-views` directory not created on activate or `union.dynamicViews.list`; clean exit |
| **Bound dynamic CLI state** (isolated temp `link.json`) | 2 (healthy + hung worker) | `0` (2/2) | `0 / 0` | `0` (OS PID verified `ESRCH`) | Healthy worker returns `ok: true`; in-flight 30s hung worker aborted with `CANCELLED` during `deactivate()` in `< 2s` with `0` lingering PIDs |
| **Pre-close save + teardown draft recovery** | 2 | `0` (2/2) | `0 / 0` | `0` | Cleanly saved file intact on disk; unsaved dirty doc flushed on `deactivate()` and recovered on clean restart |

### B. Isolated Real VS Code Host Smoke Loop (`vscode-union/test/exitStability-vscode-e2e.py`)

| Scenario | Host Version | Runs | Exit Code | Lingering Processes (`ps`) | Result |
| --- | --- | :---: | :---: | :---: | --- |
| **Empty host** (no Union VSIX installed) | VS Code `1.151.1` (`arm64`, macOS) | 2 | `0` (2/2) | `0` | Baseline clean exit (`5758 ms`, `5543 ms`) |
| **Single VSIX empty window** (`union.union@2.1.0`) | VS Code `1.151.1` (`arm64`, macOS) | 2 | `0` (2/2) | `0` | `activatedModules: 0`, clean exit (`4788 ms`, `3812 ms`) |
| **Single VSIX active modules + save & draft recovery** | VS Code `1.151.1` (`arm64`, macOS) | 2 launches | `0` (2/2) | `0` | Launch 0 saved `saved.md` and flushed dirty `unsaved.md` on exit (`3818 ms`); Launch 1 verified `savedFileIntact: true` and `draftRecovered: true` (`2907 ms`) |

---

## 3. Host Version Comparison & Coverage Status

| VS Code Host | Binary Available Locally | Status | Notes |
| --- | :---: | --- | --- |
| **VS Code `1.151.1`** (`5333c1dd`, `arm64`) | Yes (`/Applications/Visual Studio Code.app/Contents/MacOS/Code`) | **Verified (6/6 exit `0`, 0 lingering)** | Tested via `exitStability-vscode-e2e.py` with isolated profile/extensions and `--use-inmemory-secretstorage` + `--use-mock-keychain`. |
| **VS Code `1.85.x`** (minimum declared `engines.vscode: ^1.85.0`) | **No** (not installed on this machine) | **Uncovered locally** | Not present on this host; teardown hardening specifically targets the VS Code `1.85` / Electron extension-host exit hazards (subscription/deactivate race, 5s shutdown deadline, lingering worker children), and can be executed directly once a VS Code `1.85` binary is provided via `--code` / `--cli`. |

---

## 4. Reproducible Commands

Build workspace packages (required once per clean worktree):

```bash
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build
```

Run the exit-stability unit & subprocess suite:

```bash
node --test vscode-union/test/exitStability.test.mjs
```

Run the full `vscode-union` unit test suite:

```bash
node --test vscode-union/test/*.test.mjs
```

Run the isolated real VS Code exit smoke loop (against local default VS Code, or specify a VS Code `1.85` binary when available):

```bash
python3 -I -B vscode-union/test/exitStability-vscode-e2e.py --iterations 2

# When a VS Code 1.85 binary is available on a test runner:
python3 -I -B vscode-union/test/exitStability-vscode-e2e.py \
  --code /path/to/vscode-1.85/Code \
  --cli /path/to/vscode-1.85/bin/code \
  --iterations 3
```

---

## 5. Known Limits

- **VS Code `1.85` real-binary verification**: Because no VS Code `1.85` binary is installed on this machine, real-host Electron exit behavior on `1.85` itself remains uncovered until executed on a runner or workstation with a `1.85` binary.
- **Native crash dumps outside extension host**: If an Electron/OS-level crash occurs inside VS Code's own main/renderer process (outside the extension host) before `deactivate()` is invoked, `flushDirtyDocumentDrafts()` cannot run at exit time; recovery then relies on prior `stageDocumentDraft()` writes persisted during editing.
- **Bounded teardown timeout**: If a third-party or malfunctioning subplugin `onDispose` hook blocks past `DEFAULT_DEACTIVATE_TIMEOUT_MS` (3.5 s), `deactivate()` returns to prevent a host kill, while the timed-out promise is suppressed from causing an unhandled rejection.

---

## 6. Rollback Steps

All changes are self-contained inside `vscode-union` and `docs/guide/vscode-exit-stability.md` with no schema or manifest changes:

1. Revert the commit on `gemini/issue-264-vscode185-exit` (or restore `vscode-union/src/extension.ts` and `vscode-union/src/host/dynamicGateway.ts` to the parent commit `2cc2e0e150bfdce70de076ada579109e578507d7`).
2. Remove `vscode-union/test/exitStability.test.mjs`, `vscode-union/test/exitStability-vscode-e2e.py`, and `docs/guide/vscode-exit-stability.md` if rolling back completely.
3. Rebuild the VSIX (`node vscode-union/scripts/build-vsix.mjs`) and re-run `node --test vscode-union/test/single-host-kernel.test.mjs` to confirm baseline behavior.
