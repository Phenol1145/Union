# `basic/plugins` 分组测试与 18 模块分层验收指南

对应实现议题 [#124](https://github.com/Phenol1145/Union/issues/124)（父级基本功能组 [#118](https://github.com/Phenol1145/Union/issues/118)、母题 [#114](https://github.com/Phenol1145/Union/issues/114)、独立复验口径 [#117](https://github.com/Phenol1145/Union/issues/117)）。本指南说明 `scripts/ci/checks/plugin-integration.test.mjs` 如何接入 `basic/plugins` 分组，在单次运行中覆盖全部 18 个功能模块、`apps/unimap-desktop` 独立工作台、根目录 `tests/` Vitest 套件、VSIX 打包门禁以及浏览器/真实 VS Code 宿主检查，并严格隔离三层证据口径。

## 三层证据隔离口径（严禁假绿）

| 证据层级 | 测试对象 | 前置条件 | 缺失环境时的处置 |
| --- | --- | --- | --- |
| **Tier 1 · 纯逻辑与离线构建（`pure-logic`）** | 18 模块清单与命令去重矩阵、18 个 `vscode-*` 单测与编译、9 个 `dsh-plugin-*` 契约、`apps/unimap-desktop` `typecheck` + `build`、根目录 `tests/` Vitest（32 文件 / 322 项）、`scripts/platform/vsix/test_pack.py`（5 项）、负向控制测试 | Node 24、pnpm 11.23.0、Python 3 | 必须全部通过；任一项失败立即退出并按模块定位 |
| **Tier 2 · 无头浏览器（`headless-browser`）** | `scripts/platform/workflow-plugins.browser.py`（12 个工作台独立视图在 Chromium `sandbox="allow-scripts"` 中各挂载/销毁 2 次，校验零监听器泄漏） | Python 3 + `playwright` + Chromium 可执行文件（Linux 无 `DISPLAY` 时探测无头启动能力） | 缺失时记录 `status: "skipped", passed: false` 及原因，**绝不标绿**；设置 `UNION_STRICT_HOST_TIERS=1` 时强制失败 |
| **Tier 3 · 真实 VS Code 宿主（`real-vscode-host`）** | `vscode-unimap/test/cellReferences.py`（真实 VS Code Webview KaTeX/代码渲染 + 网关 RPC + 关闭重开）与 `scripts/workflow/native-host/run.py`（13 项原扩展真实 Extension Host + CDP Webview + 网关 RPC）；同时校验 `scripts/platform/vsix/check-host.py` 对其余 4 项的入口覆盖 | 本机真实 VS Code 可执行文件（`VSCODE_EXECUTABLE` 或 macOS 默认 `/Applications/Visual Studio Code.app/Contents/MacOS/Code`）、GUI 图形会话及 Python `playwright` | 缺失时记录 `status: "skipped", passed: false` 及原因，**绝不标绿**；设置 `UNION_STRICT_HOST_TIERS=1` 时强制失败 |

> **v2.0.0 19-VSIX 基线与 v2.1 单宿主/独立工作台的边界**：
> - `vscode-union/package.json` 在 v2.0.0 基线中作为 `extensionPack` 聚合 13 个成员模块（另有 5 个独立模块 `unichem`、`unidata`、`uniidentity`、`uniskills`、`unitime`），共 18 个功能模块 + 1 个聚合包（19 VSIX）。
> - `plugin-integration.test.mjs` 对照 `scripts/platform/single-host/v2-inventory.json` 校验该 18+1 基线、352+ 声明命令无重复及各模块多入口覆盖；`#65` 单宿主合并（`#79`/`#80`）与 `#110` 独立工作台 18 模块全迁移（`#125`–`#133`）将按波次渐进接入本门禁。

## 18 个功能模块与多入口映射矩阵

| # | 模块 ID | 扩展目录 | v2.0.0 分发 | DSH 插件（`packages/`） | 工作流独立视图（12 项） | MCP 命名空间（`uni-mcp`） | 真实 VS Code 宿主入口 | 独立工作台（`apps/unimap-desktop`） |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `unistorage` | `vscode-unimaterials` | `member` | `dsh-plugin-unistorage` | —（`operation-entries`） | `materials`, `vault`, `pointer` | `native-host` (`unistorage.openDataset`) | 计划接入（Wave 4 `#128`） |
| 2 | `unidata` | `vscode-unidataset` | `standalone` | — | `unidata` | `dataset` | `native-host` (`unidataset.openQueryConsole`) | 计划接入（Wave 4 `#128`） |
| 3 | `unidit` | `vscode-unidit` | `member` | — | `unidit` | `unidit` | `native-host` (`unidit.extractAndBind`) | 计划接入（Wave 4 `#128`） |
| 4 | `unikeys` | `vscode-unikeys` | `member` | — | `unikeys` | —（纯前端） | `native-host` (`unikeys.hintJump`) | 计划接入（Wave 4 `#129`） |
| 5 | `unisearch` | `vscode-unisearch` | `member` | `dsh-plugin-unisearch` | `unisearch` | `search` | `native-host` (`unisearch.openBrowser`) | 计划接入（Wave 4 `#130`） |
| 6 | `unipapers` | `vscode-unipapers` | `member` | `dsh-plugin-unipapers` | `unipapers` | `quote`, `pointer` | `native-host` (`unipapers.insertExcerptToEditor`) | `QuoteLibraryPanel` / 计划完善（Wave 4 `#130`） |
| 7 | `unianki` | `vscode-unicards` | `member` | `dsh-plugin-unianki` | `unianki` | `cards`, `anki` | `native-host` (`unianki.openBrowser`) | `CardsOverviewPanel` / 计划完善（Wave 4 `#130`） |
| 8 | `unioffice` | `vscode-unidoc` | `member` | `dsh-plugin-unioffice` | `unioffice` | `office`, `product` | `native-host` (`unidoc.openOfficeFile`) | 计划接入（Wave 4 `#129`） |
| 9 | `unidesign` | `vscode-unidesign` | `member` | `dsh-plugin-unidesign` | `unidesign` | `design` | `native-host` (`unidesign.openStudio`) | 计划接入（Wave 4 `#129`） |
| 10 | `unichem` | `vscode-unichem` | `standalone` | — | `unichem` | — | `native-host` (`unichem.openWorkbench`) | 计划接入（Wave 4 `#129`） |
| 11 | `unilab` | `vscode-unilab` | `member` | `dsh-plugin-unilab` | `unilab` | `lab`, `ptc` | `native-host` (`unilab.openWorkbench`) | 计划接入（Wave 4 `#131`） |
| 12 | `unitime` | `vscode-unitime` | `standalone` | — | `unitime` | — | `native-host` (`unitime.openWorkbench`) | 计划接入（Wave 4 `#131`） |
| 13 | `unimanager` | `vscode-unimanager` | `member` | `dsh-plugin-unimanager` | `unimanager` | `manager` | `native-host` (`unimanager.openWorkbench`) | 计划接入（Wave 4 `#131`） |
| 14 | `unimap` | `vscode-unimap` | `member` | `dsh-plugin-unimap` | —（`unimap-desktop`） | `pointer`, `vault` | `cellReferences.py`（+ `dailyHost.py`） | 主导图壳（`DesktopShell.vue`） |
| 15 | `uniidentity` | `vscode-uniidentity` | `standalone` | — | —（`agent-operations`） | `agents` | `check-host.py` (`uniidentity.openStudio`) | 计划接入（Wave 4 `#132`） |
| 16 | `uniskills` | `vscode-uniskills` | `standalone` | — | —（`agent-operations`） | `agents` | `check-host.py` (`uniskills.openBrowser`) | 计划接入（Wave 4 `#132`） |
| 17 | `uniagents` | `vscode-uniagents` | `member` | — | —（`agent-operations`） | `agents` | `check-host.py` (`uniagents.openDashboard`) | `AgentsMonitorPanel` / 计划完善（Wave 4 `#132`） |
| 18 | `unimcp` | `vscode-unimcp` | `member` | — | —（`operation-entries/mcp`） | `agents` + `unimcp-mcp-server.js` | `check-host.py` (`uniconsole.open`) | MCP 入口服务端（`packages/uni-mcp`） |

> 聚合包：`union`（`vscode-union`，`aggregator`，v2.0.0 打包 13 个 `member` 扩展）。9 个 DSH 插件的完整协议矩阵与 3 个 `operation-entries` 入口的独立单测由 `scripts/ci/groups.json` 中既有的 `dsh-plugin-matrix`、`dsh-plugins`、`operation-entries-*` 检查执行。

## 本地复现与按模块故障定位命令

```sh
# 1. 准备依赖与工作区构建
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. 运行完整 basic/plugins 集成检查（macOS 实机自动运行全部三层；缺少浏览器/VS Code 时 Tier 2/3 显式标 skipped 且 passed=false）
UNION_PLUGINS_EVIDENCE_OUT=/tmp/plugins-124/evidence.json \
  node --test scripts/ci/checks/plugin-integration.test.mjs

# 3. 按模块过滤定位失败（例如只复验 unichem 与 unimap，含对应的真实宿主用例）
UNION_PLUGIN_MODULES=unichem,unimap \
  node --test scripts/ci/checks/plugin-integration.test.mjs

# 4. 严格要求三层全部真实通过（缺失 Playwright 或 VS Code 时直接报错而非 skip）
UNION_STRICT_HOST_TIERS=1 \
  node --test scripts/ci/checks/plugin-integration.test.mjs

# 5. 运行当前已注册的 basic/plugins CI 分组入口并生成带 SHA-256 的报告
node scripts/ci/run-group.mjs --group basic/plugins --out /tmp/plugins-124
```

### 环境变量控制项

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `UNION_PLUGIN_MODULES` | 逗号分隔模块 ID 过滤（如 `unichem,unimap`）；传入未知模块名立即报错退出 | 全部 18 模块 |
| `UNION_PLUGINS_EVIDENCE_OUT` | 输出包含三层独立结论、各模块明细与 `evidenceSha256` 的 JSON 文件路径 | 不写文件，仅打印 TAP 诊断摘要 |
| `UNION_STRICT_HOST_TIERS` | 设为 `1` 时禁止跳过 Tier 2/3，缺少 Playwright 或 VS Code 直接失败 | 未设置（按运行器能力降级标 `skipped`） |
| `UNION_SKIP_BROWSER` / `UNION_SKIP_VSCODE_HOST` | 显式跳过 Tier 2 或 Tier 3（仍记录 `status: "skipped", passed: false`，用于模拟无头 CI 环境） | 未设置 |
| `UNION_FORCE_BUILD` | 设为 `1` 时强制重建 `vscode-unimap` Webview 资源 | 未设置（产物存在时复用） |

## 已知限制与回退方式

- **跨平台运行器限制**：
  - GitHub Actions 托管的 `ubuntu-latest` / `windows-latest`（以及未预装 VS Code 桌面程序的运行器）默认缺少 Playwright Chromium 或 VS Code 二进制与图形会话，Tier 2 / Tier 3 会显式输出 `status: "skipped", passed: false` 及缺失原因；真实桌面与浏览器全量验收需在具备 Playwright 与 VS Code 的宿主（如本机 `macos-arm64`）复跑或启用 `UNION_STRICT_HOST_TIERS=1`。
  - `check-host.py` 的完整 19-VSIX 升降级联调依赖 `scripts/platform/vsix/pack.py --baseline 6e747ee` 产出的完整归档，当前 `plugin-integration.test.mjs` 对 `test_pack.py` 执行确定性单测、对 `check-host.py` 做语法与 4 入口覆盖核验。
  - `apps/unimap-desktop` 目前涵盖主导图工作台与 `CardsOverview` / `PointerExplorer` / `AgentsMonitor` / `QuoteLibrary` 面板；18 模块全部工作台适配器将在 `#125`–`#133` 完成后并入门禁。
- **单宿主合并注意**：
  - 在 `#123` 与 `#124` 并行交付阶段，本文件未修改 `scripts/ci/groups.json` 与 `scripts/ci/run-group.mjs`；注册 `plugin-integration.test.mjs` 到 `groups.json` 将在串行集成提交中完成。
- **回退方式**：
  - 本次改动仅新增 `scripts/ci/checks/plugin-integration.test.mjs` 与 `docs/guide/ci-basic-plugins.md`，未改动任何运行时源码、锁文件或现有测试；回退只需 `git revert <commit-sha>` 或删除上述两文件。
