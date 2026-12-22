# Single-Host Cross-Module Roundtrip (`#91` / `OPEN-3.d`)

Covers issue [**#91**](https://github.com/Phenol1145/Union/issues/91) (parent epic [#67](https://github.com/Phenol1145/Union/issues/67), independent acceptance [#73](https://github.com/Phenol1145/Union/issues/73)), building on `#83`, `#85`, and `#86`.

## 1. Cross-Module Architecture inside `union.union`

In Union 2.1's single VS Code Extension Host (`union.union`), **UniStorage** (`union.unistorage`), **UniData** (`union.unidata`), **UniMap** (`union.unimap`), and **UniDit** (`union.unidit`) execute as lazy on-demand builtin subplugins (`0` modules loaded at empty-window startup) coordinated via `@uni/subplugin-sdk` host services (`union.capabilities`, `union.commands`, `union.contextBus`, `union.documents`, `union.selection`, `union.typeEditor`, `union.sessionBridge`) and backed by `UniGateway` (`startUniEngineServer`).

### Surgical Enhancements in Builtin Modules

1. **`vscode-union/src/builtins/unimap.ts`**:
   - Added `unimap.cellSession` event bridge + `GatewayRemoteClient` pool (disposed cleanly on `api.onDispose`) supporting:
     - `createMapDoc`, `mountCellPointer`, `syncMapViews`, `getDocSnapshot`, `exportUm`, `openOfflineUm`.
     - Strict `parseCellPointerUri` supporting `unidataset://tables/<datasetId>#cell=<rowId>:<colId>[&element=<elementId>][@rev:live|@rev:<n>]` (rejecting invalid `@rev:0` / negative revisions / malformed anchors).
     - Live (`@rev:live`) vs frozen (`@rev:<n>`) embedded `tableView` + `table` materialization with KaTeX / highlight.js preview rendering.
     - Element-ID integrity verification on sync: row/column reordering preserves `elementId` on both live and frozen refs, while cell/row/dataset deletion or ID reuse with a mismatched `elementId` emits explicit `MISSING_SOURCE` warnings and preserves cached view content without silent redirection.
     - `prepareWriteback` / `cancelWriteback` / `commitWriteback` / `getWritebackDraft` backed by `union.documents` (`DraftRecoveryService`): cancelling a writeback preview performs zero Gateway writes and preserves the draft across host restarts; revision conflicts reject with `CONFLICT` and preserve the draft; confirmed commits clear the draft only after `dataset.save` succeeds.
     - Explicit `UNISTORAGE_DISABLED` fallback when `union.unistorage` is disabled in the active workspace, preserving cached views without breaking `UniMap` or `UniDit`.
   - Enhanced `unimap.inspectPointer` to resolve `unidataset://tables/...` pointers against `UniGateway` when connected and report `MISSING_SOURCE` / `UNISTORAGE_DISABLED` explicitly.
2. **`vscode-union/src/builtins/unistorage.ts` & `vscode-union/src/builtins/unidata.ts`**:
   - Wired `unistorage.deleteDatasetItem` and `unidataset.deleteDatasetItem` to invoke `dataset.delete` on `UniGateway` when `{ id }` is supplied.
   - Added `copyRevisionCellRef`, `deleteRow`, `deleteCell`, and `deleteDataset` actions to `unistorage.session` and `unidata.session`.

## 2. Verification Matrix

| Check | Scope & Environment | Outcome |
| --- | --- | --- |
| `node --test --test-timeout=30000 vscode-union/test/roundtrip91.test.mjs` | `SingleHostKernel` + real isolated `UniGateway` (`startUniEngineServer`) + `@uni/unidataengine/product` (`compileUnique` / `openUnique`) | 4/4 passed |
| `python3 -I -B vscode-union/test/roundtrip91-vscode-e2e.py` | Real isolated VS Code `1.151.1` (`arm64`) offline `.vsix` install + isolated `UniGateway` + Gateway disconnect/delete + network-blocked `openUnique` | Passed (all 5 phases + offline `openUnique` `.um`/`.html`/`.svg` with `netCalls === 0`) |
| `node --test --test-timeout=30000 vscode-union/test/*.test.mjs` | Full `vscode-union` single-host test suite | 55/55 passed |
| `./node_modules/.bin/tsc -p vscode-union/tsconfig.json --noEmit` | Strict TypeScript check | Passed |
| `node vscode-union/scripts/build-vsix.mjs --json` | Single-host `.vsix` packaging + archive inspection (`vsce 3.9.2`) | Passed |

### Positive & Negative Coverage

- **Positive roundtrip**:
  - `UniStorage` dataset with multiline TypeScript (`<mark>` HTML-escaped, language preserved), KaTeX matrix (`\begin{pmatrix}1&2\\3&4\end{pmatrix}`), and typed scalar cells (`text` `"007"`, `integer` `42`, `number` `0.95`, `boolean` `true`, `date` `2026-12-22`, `null`).
  - `UniMap` mounts live and `@rev:1` frozen cell pointers as embedded `tableView` nodes; `UniDit` and `UniMap` share a single `unimap.sharedTypeEditor` panel and save `text`/`integer`/`number`/`boolean`/`date`/`null`/`ref` slots without implicit coercion.
  - Row/column swap (`Shift+ArrowRight` / `Shift+ArrowDown`) preserves `elementId` on both live and frozen refs; subsequent source updates update live refs while frozen `@rev:1` refs retain their historical snapshot.
  - Writeback preview commit increments revision and cleans up draft; unconfirmed writeback drafts survive host restart via `DraftRecoveryService`.
  - Unique `.um`, `.html`, and `.svg` artifacts compile from `KernelDatasetStore` tensors and reopen cleanly via `openUnique` and `unimap.cellSession` (`openOfflineUm`) after Gateway disposal, source deletion, and network blocking.
- **Negative & isolation checks**:
  - Shared type editor rejects implicit coercion (`"007"` as `integer`, `"1"` as `boolean`, `"2026-02-30"` as `date`, `""` as `null`) and reserved `sorry` role.
  - Writeback preview cancel performs zero Gateway writes and preserves draft; concurrent revision bump triggers `CONFLICT` with zero target overwrites.
  - Deleting a row/cell/dataset or reusing a deleted row ID with a new `elementId` emits `MISSING_SOURCE` without silent redirection or crash.
  - Disabling `unidit` switches `unimap` to `local-fallback` (`UNIDIT_DISABLED`); disabling `unistorage` triggers `UNISTORAGE_DISABLED` fallback while keeping `unidit` and cached `unimap` views operational.
  - Unique export rejects unconfirmed `formula.source` / `code.layout` (`LOSS_NOT_CONFIRMED`) and revoked actors (`EXPORT_DENIED`).

## 3. Reproducible Commands

```sh
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build
./node_modules/.bin/tsc -p vscode-union/tsconfig.json --noEmit
node --test --test-timeout=30000 vscode-union/test/roundtrip91.test.mjs
node vscode-union/scripts/build-vsix.mjs --json
python3 -I -B vscode-union/test/roundtrip91-vscode-e2e.py
node --test --test-timeout=30000 vscode-union/test/*.test.mjs
```

## 4. Known Limitations & Rollback

- **Platform scope**: Real VS Code E2E was executed on `macOS arm64` (`VS Code 1.151.1`, `Node v24.14.1`, `pnpm 11.23.0`); Windows/Linux desktop VS Code runs are not covered on this host.
- **Upstream `SingleHostKernel.setModuleEnabled` observation**: When disabling a module that is still `registered` (never lazily activated yet), `SingleHostKernel.deactivateModule` (`vscode-union/src/host/kernel.ts:842`) receives `[]` from `frontendHost.deactivate` and does not invoke `frontendServices.modules.disableModule`, leaving `union.capabilities` showing `enabled: true` until the module has been activated once. Activating `unidit`/`unistorage` before toggling (as in real usage) updates `union.capabilities` cleanly.
- **Rollback**: Run `git revert <commit-sha>` on `gemini/issue-91-cross-module-roundtrip` / `release/union-2` to remove the test suites, documentation, and surgical builtin adjustments.
