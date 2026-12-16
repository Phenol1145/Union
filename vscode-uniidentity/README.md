# UniIdentity (`union.uniidentity`)

Standalone VSCode extension for managing `SYSTEM.md`, `SOUL.md`, `WORLD.md`, and custom identity prompt fragments stored under UniStorage Materials Vault (`<materialsRoot>/Identities/<slug>/`).

## Features

- **Materials Vault Integration**: Resolves `materialsRoot` via UniEngine Gateway (`http://127.0.0.1:47290` / `~/.union/active-server.json`) with offline fallback to `<workspace>/Materials` or `~/.union/materials`, and best-effort registers `<materialsRoot>/Identities` via `storage.mounts.add`.
- **Sidebar TreeView (`uniidentity.tree`)**: Lists all Identities and their `.md` fragments; clicking any fragment opens it directly in VSCode's native Markdown editor.
- **Identity Studio (`uniidentity.openStudio`)**: Singleton Webview panel with Identity selector, fragment toggle & ordering controls, live composed System Prompt preview with character & estimated token counts, 1-click Copy Prompt, and Open File actions.
- **Mount Folder (`uniidentity.mountFolder`)**: Mount additional Identity folders into UniStorage Materials Vault (when `union.unistorage` is installed) or locally.

## Development

```bash
npm run compile
npm test
```
