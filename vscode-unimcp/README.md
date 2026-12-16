# UniMCP (Universal MCP & Development Companion)

**UniMCP** is a next-generation VSCode extension and background companion designed to observe the developer's real-time perspective and intelligently tune workspace configurations and toolchains, exposing standard **Model Context Protocol (MCP)** tools for seamless integration with external LLM agents (Claude Desktop, Kilo, Cursor, etc.).

---

## 🌟 Core Missions

### Mission 1: Developer Perspective Companion (`src/companion/`)
- **Real-Time Developer Awareness**: Observes active editors, line/column coordinates, selected code snippets, visible split editors, terminal execution lifecycle, and active debugging sessions.
- **Git Context Tracking**: Automatically tracks branch names, modified files, staged files, untracked changes, and clean/dirty working tree states.
- **Debounced Event Bus & Rolling Snapshots**: Captures a rolling window of recent development milestones while debouncing high-frequency typing and selection movements.

### Mission 2: Intelligent Config & Environment Tuner (`src/environment/`)
- **Full Toolchain Diagnostics**: Detects installed compilers, package managers, and runtimes (`Node.js`, `pnpm`, `npm`, `Git`, `Docker`, `Python`, `Rust`, `Go`).
- **VSCode Configuration Health Check**: Evaluates `.vscode/settings.json`, `.vscode/extensions.json`, `.vscode/tasks.json`, and `.devcontainer/devcontainer.json`.
- **One-Click Presets**:
  - `typescript-pro`: Strict formatting on save, inlay hints, auto imports.
  - `minimal-focus`: Zen mode with minimal distractions and clean layout.
  - `observability-debugging`: Expanded terminal scrollback, inline debug values, and detailed blame.
  - `ai-companion-optimized`: Optimized for paired AI engineering (brackets, word wrap, format on paste).

---

## 🔌 Dual-Channel MCP Architecture

UniMCP provides a dual-channel architecture for local and external AI agents:

1. **In-Editor VSCode Command Bridge**:
   - `unimcp.mcpListTools`: Returns standard JSON schemas for all available tools.
   - `unimcp.mcpCallTool`: Invokes any UniMCP tool directly inside the editor extension host.

2. **Local Loopback IPC & Stdio Proxy (`bin/unimcp-mcp-server.js`)**:
   - The extension starts a lightweight local loopback server on port `47291`.
   - External LLM agents (e.g., Claude Desktop, Kilo CLI) run `bin/unimcp-mcp-server.js` over standard stdio JSON-RPC.

### Claude Desktop / Kilo CLI Configuration

```json
{
  "mcpServers": {
    "unimcp": {
      "command": "node",
      "args": ["/path/to/vscode-unimcp/bin/unimcp-mcp-server.js"]
    }
  }
}
```

---

## 🛠️ Standard MCP Tools Exposed

| Tool Name | Description |
| :--- | :--- |
| `unimcp_get_companion_context` | Returns real-time companion snapshot (active file, cursor, selection, git, layout, recent events). |
| `unimcp_diagnose_environment` | Runs comprehensive environment diagnosis on compilers, CLIs, .vscode configs, and extensions. |
| `unimcp_tune_settings` | Reads, writes, or batch-updates workspace/global VSCode settings. |
| `unimcp_apply_preset` | Applies curated engineering presets (`typescript-pro`, `minimal-focus`, etc.). |
| `unimcp_execute_vscode_command` | Triggers any internal VSCode command (`vscode.commands.executeCommand`). |
| `unimcp_manage_vscode_files` | Reads or writes `.vscode/extensions.json`, `settings.json`, `tasks.json`. |

---

## ⌨️ VSCode Commands & UI

- `unimcp.quickMenu`: Interactive QuickPick menu with all companion and tuner actions.
- `unimcp.inspectCompanionContext`: Formats and displays real-time developer context snapshot.
- `unimcp.diagnoseEnvironment`: Generates environment diagnosis report and health score.
- `unimcp.tuneSettings`: Quick toggle for common settings (formatOnSave, inlayHints, etc.).
- `unimcp.applyPreset`: Interactive selection and application of developer presets.
- **Status Bar Item**: `$(hubot) UniMCP` at the bottom-right showing active port and git status.

---

## 🧪 Testing & Packaging

```bash
# Run unit tests
pnpm test

# Build .vsix extension package
npx @vscode/vsce package --no-dependencies
```

---

## 📄 License

MIT © Kilo
