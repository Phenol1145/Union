# Third-Party Notices and Attribution (`union.union` Single-Host VSIX)

This offline single-host VS Code extension (`union.union`) bundles Union 2.1's frontend host kernel and 18 built-in modules (`uniagents`, `unianki`, `unichem`, `unidata`, `unidesign`, `unidit`, `uniidentity`, `unikeys`, `unilab`, `unimanager`, `unimap`, `unimcp`, `unioffice`, `unipapers`, `unisearch`, `uniskills`, `unistorage`, `unitime`).

Exact dependency versions are pinned in the repository `pnpm-lock.yaml` (recorded by SHA-256 provenance digest in `vsix-build-report.json`; the lockfile itself is not packaged inside the VSIX).

## Bundled Runtime Libraries & Upstream Code

| Component | Version / Source | License | Notice File in VSIX |
| --- | --- | --- | --- |
| **Union / OneLook** | [Phenol1145/Union](https://github.com/Phenol1145/Union) / [QingJ01/onelook](https://github.com/QingJ01/onelook) | MIT | `LICENSE`, `notices/onelook-union-root-LICENSE.txt` |
| **Cordis** | `4.0.0-rc.16` ([cordiverse/cordis](https://github.com/cordiverse/cordis)) | MIT | `notices/cordis-LICENSE.txt` |
| **Cosmokit** | `1.8.1` (transitive dependency of `cordis`) | MIT | `notices/cosmokit-LICENSE.txt` |
| **KaTeX** | `0.16.27` ([KaTeX/KaTeX](https://github.com/KaTeX/KaTeX)) | MIT | `notices/katex-LICENSE.txt` |
| **highlight.js** | `11.12.0` ([highlightjs/highlight.js](https://github.com/highlightjs/highlight.js)) | BSD-3-Clause | `notices/highlightjs-LICENSE.txt` |
| **KityMinder Layout** | Adapted TypeScript layout algorithms in `@uni/unimap-engine` ([fex-team/kityminder](https://github.com/fex-team/kityminder)) | BSD-3-Clause | `notices/kityminder-LICENSE.txt` |

## Original Uni-Family Extension Attributions

The following original extension attributions and license headers are preserved for migrated modules integrated into `union.union`:

| Module | Attribution | Notice File in VSIX |
| --- | --- | --- |
| **Union Host** | Uni- Family Authors | `LICENSE` |
| **UniDit** | Unidit Contributors | `notices/unidit-LICENSE.txt` |
| **UniOffice** (`vscode-unidoc`) | Uni- Ecosystem | `notices/unidoc-LICENSE.txt` |
| **UniMCP** | Kilo | `notices/unimcp-LICENSE.txt` |
| **UniPapers** | Zotero Studio | `notices/unipapers-LICENSE.txt` |
