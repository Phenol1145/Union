# UniSkills (`union.uniskills`)

Standalone VSCode extension for managing `SKILL.md` skill packages stored under UniStorage Materials Vault (`<materialsRoot>/Skills/<name>/SKILL.md`) and zero-copy mounted external skill folders (such as `~/.agents/skills`).

## Features

- **Materials Vault Integration**: Resolves `materialsRoot` via UniEngine Gateway (`http://127.0.0.1:47290` / `~/.union/active-server.json`) with offline fallback to `<workspace>/Materials` or `~/.union/materials`, and best-effort registers `<materialsRoot>/Skills` via `storage.mounts.add`.
- **Multi-Root Discovery**: Discovers skills from `<materialsRoot>/Skills` and any mounted `materials` folders with `ownerPlugin === 'uniskills'`.
- **Sidebar TreeView (`uniskills.tree`)**: Lists discovered skills with description tooltips and source badges; clicking any skill opens its `SKILL.md` directly in VSCode.
- **Skills Browser (`uniskills.openBrowser`)**: Singleton Webview panel with search/filter, Skill card list, frontmatter and instruction preview, 1-click Copy Skill Reference (`/skill <name>`), Open `SKILL.md`, and Mount External Skills Dir.

## Development

```bash
npm run compile
npm test
```
