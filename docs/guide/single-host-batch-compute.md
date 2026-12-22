# Single-Host Compute & Project Batch Migration (`UniLab`, `UniTime`, `UniManager`)

- **Issue**: `#89` (`[OPEN-4.c]`) · **Review**: `#74` (`[R1.4 Review]`) · **Topic**: `#68` (`[OPEN-4]`)
- **Host Package**: `vscode-union` (`union.union`, `@uni/subplugin-sdk` lazy single-host runtime)

---

## 1. Architecture Overview

`UniLab`, `UniTime`, and `UniManager` migrate into the `union.union` single-host runtime as on-demand builtin subplugins (`vscode-union/src/builtins/{unilab,unitime,unimanager}.ts`) while preserving the legacy `v2.0.0` extension entrypoints (`vscode-unilab/`, `vscode-unitime/`, `vscode-unimanager/`) intact.

- **Zero Startup Activation**: Empty VS Code window startup loads `0` functional modules (`loadCount === 0`, `startupSecretProbeCount === 0`). Each module loads lazily only when triggered by its declared commands, views, or languages.
- **Per-Workspace Isolation & Clean Teardown**: All persisted state, ledgers, and recovery drafts are scoped by `(userId, workspaceId, moduleId)`. Deactivating a module disposes its UI panels, webview message listeners, and workspace subscriptions without cancelling long-running backend jobs.

---

## 2. Module Guarantees & Boundaries

### 2.1 UniLab (`vscode-union/src/builtins/unilab.ts`, `vscode-unilab/src/labHelpers.ts`)
- **Pinned-Revision Execution Only**: `validatePinnedLabCell` enforces `formatKind === 'code'`, `language` in `['js', 'javascript']`, and a positive integer `revision` (`>= 1`). `'live'`, `0`, negative revisions (`PINNED_REVISION_REQUIRED`), non-code formats (`INVALID_INPUT`), and unsupported languages like Python/Bash (`UNSUPPORTED_LANGUAGE`) are rejected before submission.
- **Preview Never Executes**: `unilab.previewCell` validates and stages a preview locally (`executed: false`) without invoking `flow.submit` or `flow.runCell`.
- **Zero Local Terminal Bypass**: `unilab.localTerminal` and `rejectLocalShellBypass` unconditionally throw `FORBIDDEN`. When `UniFlowEngine` is offline/unavailable, `unilab.runCell` fails with `FLOW_ENGINE_UNAVAILABLE` and never falls back to local Node/Python/shell execution.
- **Deactivate / Reopen Reconciliation**: Operations are tracked by `operationId` in workspace-scoped storage. After deactivating and re-activating `unilab` (or restarting the host), `reconcile(operationId)` and `reopenReconcileAll()` query `flow.status` / `flow.reconcile` / `lab.findResult` without re-submitting or re-running (`submitCalls === 1`, `runCellCalls === 1`). When `UniFlowEngine` is offline, cached execution history remains readable (`source: 'offline-mirror', offline: true`).

### 2.2 UniTime (`vscode-union/src/builtins/unitime.ts`, `vscode-unitime/src/helpers.ts`)
- **Cross-Window Single-Settlement (`settlementCount === 1`)**: Deterministic `settlementId` (`buildTimerSettlementId`) combined with in-process flight deduplication, atomic `O_CREAT | O_EXCL` (`wx`) lockfiles in `stateDir`, and a persisted settlement ledger ensures that multiple VS Code windows recovering the same active timer session produce strictly one backend settlement (`settlementCount === 1`, `rewardCount === 1`) and zero duplicate entries.
- **Timeout, Cancel & Workspace Switch**:
  - `checkTimeout` (`autoAdvanceIfComplete`) settles completed segments once across concurrent windows.
  - `cancel` (`settleSegment({ action: 'stop', discard: true })`) clears the active clock, records zero reward (`settlementCount: 0`, `entry: null`), and marks the session cancelled so sibling windows cannot subsequently settle it.
  - `switchWorkspace` isolates active timers, ledgers, and entries per `(userId, workspaceId)`.

### 2.3 UniManager (`vscode-union/src/builtins/unimanager.ts`, `vscode-unimanager/src/managerHelpers.ts`)
- **Task / Milestone Linking & Conflict Detection**: `linkTaskToMilestone`, `updateTaskState`, and `updateMilestone` enforce optimistic concurrency (`expectedVersion` and `canonicalHash`). Stale updates fail with `STALE_EDIT_CONFLICT`, refuse silent overwrites, and preserve local edits as recoverable drafts (`getPreservedDraft`).
- **Offline History Readability**: Synced project snapshots and audit history remain readable offline (`connected: false`, `offlineReadOnly: true`), while offline mutations reject with `OFFLINE_READ_ONLY` and preserve drafts.
- **Workspace & Credential Isolation**: Cross-workspace entity access, injected privileged fields (`adminToken`, `planeApiKey`, `secrets`, `token`), and revoked sessions are rejected with `FORBIDDEN`. Zero keychain/SecretStorage probes occur on startup (`startupSecretProbeCount === 0`).
- **UniStorage Host Capability Discovery**: `resolveUniStorageHostAvailability` inspects `union.capabilities` instead of relying solely on legacy `vscode.extensions.getExtension('union.unistorage')`. When `UniStorage` is disabled or absent, `unimanager.linkWorkspaceFolder` displays a clear Chinese prompt (`reasonCode: 'unistorage-disabled' | 'unistorage-missing'`) and offers the external folder fallback (`mountModes: [{ mode: 'external', ... }]`).

---

## 3. Verification Commands

```sh
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build
npm --prefix vscode-unilab test
npm --prefix vscode-unitime test
npm --prefix vscode-unimanager test
./node_modules/.bin/tsc -p vscode-union/tsconfig.json --noEmit
node --test vscode-union/test/batchCompute89.test.mjs vscode-union/test/single-host-kernel.test.mjs
node vscode-union/scripts/build-vsix.mjs --json
```

---

## 4. Known Limitations

- Node-based single-host tests (`batchCompute89.test.mjs`) run `SingleHostKernel` with a mock `VscodeHostAdapter` and real `@uni/subplugin-sdk`, `UniFlowEngine` (QuickJS worker), and `TimeSubengine` (SQLite); interactive VS Code desktop Extension Host UI rendering is not launched in this headless test suite.
- Note that in `SingleHostKernel`, disabling an unactivated module updates `workspaceState` + context keys while `ModuleCapabilityRegistry` reflects `'disabled'` state either when disabled after activation or when initialized from persisted `workspaceState` on startup.

---

## 5. Rollback

```sh
git revert <commit-sha>
```
Restores `vscode-union/src/builtins/{unilab,unitime,unimanager}.ts` to the `_skeleton.ts` wrappers and reverts the helper additions in `vscode-unilab`, `vscode-unitime`, and `vscode-unimanager` without affecting `vscode-union/src/host/kernel.ts` or legacy `v2.0.0` VSIX builds.
