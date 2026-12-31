# Union Single-Host Migration Guide: UniIdentity, UniSkills, UniAgents & UniMCP (`#90`)

For external agents, see [MCP database access and UniManager registration](agent-dataset.md). The bundled stdio server connects to a local engine. It has its own access policy and does not inherit the host's administrative credential.

This guide documents the single-host (`union.union`) migration of **UniIdentity**, **UniSkills**, **UniAgents**, and **UniMCP (`UniConsole`)** on `@uni/subplugin-sdk`.

## 1. Architecture & Dependency Ordering

- **Builtin Modules**:
  - `vscode-union/src/builtins/uniidentity.ts` (`union.uniidentity`) — Identity CRUD, fragment ordering/toggling, prompt composition, workspace-scoped authorization `GrantLedger`, and attenuated `DelegationToken` issuance/consumption. Replaces `vscode.extensions.getExtension('union.unistorage')` with `union.capabilities.getModule('union.unistorage')`.
  - `vscode-union/src/builtins/uniskills.ts` (`union.uniskills`) — `SKILL.md` YAML frontmatter parsing, multi-root discovery, deterministic skill ordering, version pinning (`VERSION_MISMATCH`), and explicit authorization verification.
  - `vscode-union/src/builtins/uniagents.ts` (`union.uniagents`) — Agent session management, chat sidebar (`uniagents.chatView`), dashboard (`uniagents.openDashboard`, `uniagents.openSettings`, etc.), topological dependency enforcement (`uniagents -> uniidentity, uniskills`), delegated execution (`uniagents -> unimcp`), pre-writeback re-verification, and on-demand credential gating (`SecretProbeGate`).
  - `vscode-union/src/builtins/unimcp.ts` (`union.unimcp`) — UniConsole / UniMCP dashboard & sidebar, `UniMcpPolicy` (`@uni/uni-mcp`) enforcement, strict `unimcp.*` namespace isolation, independent standalone grants, and one-time delegation token consumption.
- **Shared Security Helpers**:
  - `vscode-uniagents/src/singleHostSecurity.ts` — Pure TypeScript redaction (`sanitizeBatchText`, `sanitizeBatchData`), `SecretProbeGate`, `GrantLedger`, `DelegationToken` replay protection, and `assertUnimcpNamespaceIsolation`.
  - `vscode-uniagents/src/settingsStore.ts` — Guarded with `SecretProbeOptions` (`allowSecretProbe?: boolean`, defaulting to `false` on passive listing/startup paths).

## 2. Security Invariants

1. **Zero Startup Keychain / SecretStorage Probes**:
   - Empty window startup loads `0` functional modules (`startupSecretProbeCount === 0`).
   - Listing modules, opening UniAgents Settings, or listing identities/skills never reads `SecretStorage` or OS keychain.
   - Credential lookup requires explicit user consent (`explicitUserConsent: true`) and a non-empty `purpose`; cancellation returns `AUTHORIZATION_CANCELLED`, missing credentials return `CREDENTIAL_MISSING`.
2. **Presentation != Execution**:
   - Selecting, reordering, or composing an Identity (`grantedToolPermissions: []`, `mcpAuthorized: false`, `agentExecutionAuthorized: false`) or listing/ordering Skills (`executionAuthorized: false`) never grants tool or execution privileges.
3. **4-Module Independent Toggle & Missing Dependency Handling**:
   - Each of the 4 modules can be independently enabled/disabled per workspace.
   - `unimcp` remains fully operational with its own standalone grants even when `uniidentity`, `uniskills`, and `uniagents` are disabled.
   - When `uniidentity` or `uniskills` is disabled, `uniagents` reports `DEPENDENCY_DISABLED` and blocks task dispatch/delegation rather than bypassing authorization.
4. **Revocation, Replay Rejection, & Workspace Isolation**:
   - Revoking a grant, switching identity, switching workspace, or consuming a single-use `DelegationToken` immediately rejects subsequent or replayed calls with `REVOKED` or `WORKSPACE_MISMATCH`.
   - Async model/tool executions re-verify grants and active workspace before writeback; mid-flight revocations produce zero writebacks.
5. **Namespace Isolation & Secret Redaction**:
   - `unimcp` enforces `UniMcpPolicy` (`readOnly`, `allowedNamespaces`, `deniedTools`) and rejects foreign namespaces (`uniidentity.*`, `uniskills.*`, `uniagents.*`, `union.manager.*`, `admin.*`) with `NAMESPACE_NOT_ALLOWED`.
   - Canary secrets and personal paths (`/Users/...`, `/home/...`, `C:\Users\...`) are redacted from Webview HTML, `postMessage`, TreeView items, receipts, audit logs, and exported diagnostics.

## 3. Verification Commands

```sh
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build
pnpm --filter uniidentity test
pnpm --filter uniskills test
pnpm --filter uniagents test
pnpm --filter unimcp test
./node_modules/.bin/tsc -p vscode-union/tsconfig.json --noEmit
node --test vscode-union/test/batchAgents90.test.mjs vscode-union/test/single-host-kernel.test.mjs
node vscode-union/scripts/build-vsix.mjs --json
```
