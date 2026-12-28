# Single-Host UniStorage & UniData Migration (`#86`)

## 1. Overview

In Union 2.1's single-host VS Code extension (`union.union`), **UniStorage** (`union.unistorage`) and **UniData** (`union.unidata`) are implemented as lazy on-demand builtin subplugins (`vscode-union/src/builtins/unistorage.ts` and `vscode-union/src/builtins/unidata.ts`) backed by a shared runtime controller (`vscode-unimaterials/src/datasets/singleHostEngine.ts`).

Neither module runs at empty-window startup (`loadCount === 0`); each activates lazily on its commands, views, custom editors, or languages and disposes all panels, gateway clients, keybindings, and command registrations on disable.

For per-view map folders, display names and safe saves, see [用 UniStorage 视图整理 UniMap 导图](./unistorage-vfs.md).

## 2. Command Ownership & Host Capability Coordination

Instead of probing `vscode.extensions.getExtension('union.unidata')` (which fails inside `union.union` because both modules live in one host), command ownership for the 10 shared `unidataset.*` commands is coordinated through the host capability table (`union.capabilities`) and `union.commands` (`ModuleCapabilityRegistry`):

| Scope | Commands | Owner when Co-Enabled | Owner when UniStorage-Only | Owner when UniData-Only |
| --- | --- | --- | --- | --- |
| UniStorage / UniMaterials | 41 `unistorage.*` & `unimaterials.*` commands | `unistorage` | `unistorage` | Disabled (`MODULE_DISABLED`) |
| Exclusive runtime alias | `unidataset.newDataset` -> `unistorage.newDataset` | `unistorage` | `unistorage` | Disabled (`unistorage` exclusive) |
| 10 shared `unidataset.*` commands | `openDataset`, `openQueryConsole`, `createDatasetItem`, `refresh`, `openDynamics`, `renameDatasetItem`, `deleteDatasetItem`, `saveDatasetItem`, `reloadDatasetItem`, `exportTableToUniOffice` | `unidata` | `unistorage` (forwards to `unistorage.*`) | `unidata` |
| 9 UniData-exclusive commands | `migrateToUniMaterials`, `checkServer`, `setServerUrl`, `syncZotero`, `importFolderAsVault`, `createVirtualFolder`, `assignVirtualFolder`, `queryPointer`, `decomposePointer` | `unidata` | Disabled | `unidata` |

- **Zero Duplicate Registration**: When both modules are enabled, `unistorage` yields all 10 shared `unidataset.*` slots in `union.commands` before `unidata` registers them.
- **Runtime Toggle**: Disabling `unidata` disposes its `union.commands` registrations first and notifies the per-host coordinator so an active `unistorage` immediately reclaims the 10 shared commands; re-enabling `unidata` triggers `unistorage` to yield them cleanly.
- **Standalone Compatibility**: `vscode-unimaterials/src/datasetAliases.ts` checks `union.union`'s single-host capability API first when present and falls back to `vscode.extensions.getExtension('union.unidata')` in standalone multi-extension mode.

UniStorage lists two system tables, `vault_files` and `vault_plugin_mounts`. The host still shows user-created tables and graphs in their existing order. Both modules omit legacy generated indices from dataset pickers and name checks only when the payload marker, the exact generated ID and the system folder membership agree. If the gateway cannot confirm ownership, the item stays visible. Filtering does not edit or delete stored data.

## 3. TableDB Editing, KaTeX, Code Cells & Stable Cell References

- **Keybinding Priority (`#81` `KeybindingPriorityService`)**:
  - Browsing mode (`table-cell-nav`): `Arrow*`/`hjkl` navigate, `Tab`/`Shift+Tab` insert columns right/left, `Enter`/`Shift+Enter` insert rows below/above, `Shift+Arrow*` swap whole columns/rows (registered as module keybindings with `allowInTableEditing: false`), and `F2`/`Space` enter editing mode.
  - Editing mode (`table-cell-editing`) and IME (`isComposing`): character keys (`h`/`j`/`k`/`l`, etc.) and in-cell text selection (`Shift+Arrow*`) pass through untouched (`handled: false`), `Esc` discards the draft, and `Enter`/`Shift+Enter`/`Tab`/`Shift+Tab` commit and insert.
- **KaTeX & Multiline Code Cells**: Both `vscode-unimaterials` and `vscode-unidataset` embed self-contained KaTeX (`data:font/woff2`) and `highlight.js` assets (`tableRendererBundle.ts`), rendering matrix formulas (`\begin{pmatrix}...\end{pmatrix}`), inline/display math, and escaped multiline code cells offline in both standalone and single-host Webviews.
- **Stable Cell References (`elementId`)**: Both `dataset.read` and `dataset.save` pass `includeTensor: true` for `tables`, preserving `tensorBinding.elements` (`rowId`, `columnId`, `elementId`) across row/column reordering and dataset updates so `unidataset://tables/<id>#cell=<rowId>:<colId>&element=<elementId>` references resolve reliably.

## 4. Verification

```sh
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build
(cd vscode-unidataset && npm test)
(cd vscode-unimaterials && npm test)
./node_modules/.bin/tsc -p vscode-union/tsconfig.json --noEmit
node --test vscode-union/test/storageDataset.test.mjs vscode-union/test/single-host-kernel.test.mjs
node vscode-union/scripts/build-vsix.mjs --json
```
