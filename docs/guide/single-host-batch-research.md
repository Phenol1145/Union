# Single-Host Research Batch (`UniSearch` + `UniPapers` + `UniAnki`)

Refs: `#88` (`[OPEN-4.b]`), `#74` (`[R1.4 Review]`)

## Overview

`UniSearch` (`union.unisearch`), `UniPapers` (`union.unipapers`), and `UniAnki` (`union.unianki`, backed by `@uni/unicards`) run as lazy on-demand builtin subplugins inside the `union.union` single-host kernel:

- **Zero Eager Startup Load**: Opening an empty window registers declarations only (`loadCount === 0` for all three modules). Modules initialize only upon explicit command, view, custom editor (`unipapers.pdfViewer`), or language (`unisearch-weblinks`, `unianki-template`, `unianki-preset`) triggers.
- **Per-Workspace Isolated Persistence**: Module indices, PDF reading position/annotations, FSRS-5 decks/cards/revlogs, and working directory mounts persist per `(workspaceId, moduleId)` via the host's atomic `DraftRecoveryService` (`union.documents`), isolated across workspaces and surviving tab close/reopen.

## Controlled Retrieval (`UniSearch`)

- **Offline Index Search**: Queries local snapshots and `.uswl` web-link collections without network or FlowEngine dependencies.
- **Controlled FlowEngine Web Search**:
  - Enforces `union.sessionBridge` business session and `network` permission grants.
  - Rejects any unproxied direct network bypass parameters (`bypassFlowEngine`, `directFetch`, `rawFetch`, `fetchFn`, `externalUrl`, `unproxied`, `directNetwork`) with `DIRECT_NETWORK_BYPASS_FORBIDDEN`.
  - Fails explicitly with `SESSION_INVALIDATED`, `UNAUTHORIZED`, `FLOW_ENGINE_OFFLINE`, or `STALE_WORKSPACE` when revoked, disconnected, or switched mid-flight—never falling back to local `fetch` and never disguising failure as empty results.

## PDF Provenance to Anki (`UniPapers` -> `UniAnki`)

- **Provenance Chain**: Selecting a passage in `UniPapers` computes deterministic `pageDigest` + `digest` (`sha256` over `docId`, `page`, `anchor`, `selectedText`, `pageDigest`), emits a `pdf-annotation` selection onto `union.contextBus` / `union.selection`, and persists active page/selection across tab close & reopen.
- **Idempotent Card Generation**: `UniAnki` consumes `@uni/unicards` (`expandCardOrds`, `createCard`, `renderCard`, `scheduleCard`, `previewRatings`, `filterCards`) and keys each note/card by `sha256({ workspaceId, docId, page, anchor, digest, modelId, deckId, fields })`. Repeated sequential or concurrent triggers return `deduplicated: true` without creating duplicate cards.
- **Source Integrity Verification**: Jumping from a card back to `UniPapers` (or creating cards from a stale selection) verifies disk state and digests, explicitly reporting:
  - `PAPER_SOURCE_MOVED` when the PDF was moved or renamed on disk;
  - `PAPER_SOURCE_MISSING` when the PDF was deleted or missing;
  - `STALE_SOURCE` when the referenced page/range content changed;
  - `UNIPAPERS_DISABLED` when `unipapers` is disabled in the current workspace.

## Optional `UniStorage` Capability Discovery & Degraded Paths

- `vscode-unipapers/src/folderMountHelper.ts` and `vscode-unicards/src/folderMountPicker.ts` replace hard extension-ID dependencies with `discoverUniStorageAvailability` (preferring `union.capabilities` for `union.unistorage`, keeping legacy `isUniStorageInstalled` compatibility).
- `resolveUniStorageMountQuery` explicitly distinguishes `UNISTORAGE_DISABLED`, `UNISTORAGE_UNAUTHORIZED`, `UNISTORAGE_RPC_FAILED`, and `UNISTORAGE_UNAVAILABLE`, always surfacing `fallbackMode: 'external'` (`挂载外部文件夹`) instead of collapsing errors into an empty list.
- `registerWorkingDirMount` deduplicates repeated mounts of the same normalized path (`status: 'duplicate'`, `deduplicated: true`).

## Verification Commands

```sh
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build
node --test vscode-unisearch/tests/searchHelpers.test.mjs
node --test vscode-unicards/tests/*.test.mjs
node vscode-unipapers/tests/runAllTests.mjs
./node_modules/.bin/tsc -p vscode-union/tsconfig.json --noEmit
node --test vscode-union/test/batchResearch88.test.mjs vscode-union/test/single-host-kernel.test.mjs
node vscode-union/scripts/build-vsix.mjs --json
```
