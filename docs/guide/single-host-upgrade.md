# Union 2.1 单宿主同 ID 升级、旧扩展共存与用户选择保留指南

对应 [OPEN-6.a · #94](https://github.com/Phenol1145/Union/issues/94)（父议题 [#70](https://github.com/Phenol1145/Union/issues/70)，验收 [#76](https://github.com/Phenol1145/Union/issues/76)，上游基线 [#77](https://github.com/Phenol1145/Union/issues/77)）。

- 冲突检测与规划器：[`scripts/platform/single-host/migration-detector.mjs`](../../scripts/platform/single-host/migration-detector.mjs)
- 隔离测试套件：[`scripts/platform/single-host/migration-detector.test.mjs`](../../scripts/platform/single-host/migration-detector.test.mjs)
- 基线清单与对照表：[`docs/guide/single-host-inventory.md`](single-host-inventory.md)

## 1. 核心问题与安全边界

在 `v2.0.0` 中，`union.union` 是只含 `extensionPack` 的**空聚合包**（`0` 命令、`0` 视图、`0` 自定义编辑器、`main: null`），18 项功能分别以独立扩展 `union.<moduleId>` 形式安装（13 项成员 + 5 项独立另装；历史包 `union.unimaterials` 对应 `union.unistorage`）。在 `v2.1.0` 单宿主架构中，`union.union` 仍是同一扩展 ID，但会在其 `package.json` 静态声明全部模块贡献并在内部按需激活子插件。

直接替换 `union.union` 存在四类风险：

1. **静态贡献先于激活冲突**：只要旧版功能扩展仍处于启用态，VS Code 会在 `activate()` 运行前加载双方 `package.json` 中的 `contributes`，可能造成自定义编辑器、命令、视图、快捷键与配置声明重复。与全部 18 个旧扩展同时启用时，当前单宿主与旧版共有 351 条命令和 8 个自定义编辑器。v2.0.0 的 352 条命令中，旧索引重建命令已从新宿主移除。
2. **双监听器同时写回**：若旧扩展与单宿主内部子插件同时激活，文档保存监听、草稿恢复与后端写回会重复触发。
3. **目录残留误判**：`extensions/.obsolete` 中待清理目录、未登记在 `extensions.json` 的历史残留目录（如 `vscode-unicards`、`union.unimaterials-0.6.8`）或损坏目录，**不等于用户已启用该模块**。
4. **越权改动其他扩展**：迁移流程**绝对禁止静默卸载**旧版 `union.*` 扩展，也**不得修改或停用任何第三方扩展**（如 Python、Prettier、Vim 等）。

## 2. 常见旧版组合与用户选择保留规则

基于 `#77` 冻结的 18+1 基线，检测器识别并在隔离目录中实测下列拓扑：

| 场景 / 拓扑 | 识别条件 | 冲突与提示策略 | 2.1.0 模块启用态保留 |
| --- | --- | --- | --- |
| **`13+1`** | `union.union`（聚合包）+ 13 个 `member` 模块，无 `standalone` | 仅对已启用旧成员报静态冲突，引导确认并停用旧成员 + 重载 | 13 项中已启用者保留启用，已停用者维持停用；5 项未装 `standalone` **维持未启用** |
| **`17+1`（未装 `UniData`）** | `union.union` + 13 `member` + 4 `standalone`（缺 `union.unidata`） | 即使存在 `union.unidata-*` `.obsolete`/残留目录，仍判定为未安装 | `unidata` **维持未启用**（保留用户未安装选择，`unistorage` 保持兼容别名）；其余已停用项维持停用 |
| **`18+1`** | `union.union` + 全部 18 项功能扩展 | 检测全量静态贡献碰撞，要求确认、停用旧版 18 项并重载 | 原先已启用项启用，原先在全局/工作区停用的模块维持停用 |
| **零散单独安装（含 `union.unimaterials` 别名）** | 无 `union.union`，仅安装部分独立扩展（如 `0.6.8` / `0.1.0`） | `union.unimaterials` 映射到 `unistorage`；仅就已装且启用项报冲突 | 仅已装且启用项保留启用；未装及仅目录残留项维持未启用 |

> **关键原则**：所有停用态均通过读取 `--user-data-dir` 中的全局状态与工作区状态（支持 VS Code `User/globalStorage/state.vscdb`、`workspaceStorage/.../state.vscdb` 及 JSON 配置文件）识别；`assertSafeMigrationPlan` 会在执行前校验所有动作列表，阻断任何 `uninstall-extension` 或针对第三方扩展的停用指令。

## 3. 升级前检测、引导与共存保护流程

1. **升级前静态扫描（`--scan` / `--plan`）**
   - 检查 `--extensions-dir`（`extensions.json`、`.obsolete`、磁盘目录与 `package.json`）与 `--user-data-dir`（禁用列表与已保存模块选择）。
   - 产出 `confirm-upgrade`（确认同 ID 替换 `union.union`）、`disable-legacy-extensions`（停用而非卸载已启用的旧 `union.*` 扩展）、`reload-window`（刷新 VS Code 静态贡献与 Extension Host）与非阻塞 `cleanup-residuals-advisory`（提示历史残留目录但不自动删除）。
2. **用户中止（`abort`）**
   - 确认前选择中止：不修改 `extensions.json`、`package.json`、停用列表或任何扩展目录（文件 SHA-256 快照前后完全一致）。
3. **停用旧包并重载（`confirm-and-disable-old`）**
   - 先将原有 `union.union` 清单、注册表条目与停用列表写入隔离 `rollback-receipt.json`。
   - 同 ID 替换为 `union.union@2.1.0` 单宿主，将旧版 `union.*` 扩展 ID 写入配置文件禁用列表（保留原有扩展目录与第三方扩展不变），写入 `module-choices.json` 并提示重载窗口。
   - 重载后实测：静态贡献零冲突，运行时自定义编辑器、命令与写回监听器均零重复。
4. **旧版共存兜底（`keep-coexistence` + `coexistence-warning`）**
   - 若单宿主 `union.union@2.1.0` 与任一旧版 `union.<moduleId>`（或 `union.unimaterials`）同时处于启用状态，宿主运行时守护（`RuntimeCoexistenceGuard`）会检测到活跃旧扩展，**主动让渡（suppress）对应单宿主模块的命令、自定义编辑器与写回监听注册**，并发出 `COEXISTENCE_WARNING`，引导用户停用旧扩展并重载窗口。
   - 共存期同样保证不发生重复自定义编辑器、重复命令注册或双监听器写回。
5. **可逆回退（`recover-legacy`）**
   - 读取 `rollback-receipt.json`，恢复原 `union.union`（如 `2.0.0` 聚合包或零散安装态下的移除）、恢复升级前准确的全局/工作区禁用扩展集合并清理 `module-choices.json`，提示重载窗口。重载后验证旧版功能恢复且无双重注册或双写回。

## 4. 可复现命令行与测试

所有命令均在隔离临时目录运行，零外部依赖（Node.js 24 原生 ESM + 内置 `node:sqlite` / `node:test`）：

```sh
# 1. 运行完整正反例自动化测试套件（涵盖 13+1 / 17+1 / 18+1 / 零散安装 / 停用 / 残留 / 中止 / 共存 / 回退）
node --test scripts/platform/single-host/migration-detector.test.mjs

# 2. 运行内置合成矩阵自检 CLI
node scripts/platform/single-host/migration-detector.mjs --verify-matrix --json

# 3. 对指定隔离配置执行扫描与冲突规划（存在阻断冲突时以退出码 1 返回）
node scripts/platform/single-host/migration-detector.mjs --plan \
  --extensions-dir /path/to/isolated/extensions \
  --user-data-dir /path/to/isolated/user-data \
  --fail-on-conflict --json
```

## 5. 已知限制

1. **隔离模拟宿主与真实 VS Code 二进制边界**：本波次工具与测试在 Node.js 中构建真实的 `--extensions-dir`、`extensions.json`、`.obsolete` 与 `state.vscdb`（SQLite）状态文件，并通过宿主激活模拟器复现 `registerCommand`、`registerCustomEditorProvider` 与文档写回监听器的正反例行为；真实桌面端 VS Code Extension Host 多版本 VSIX 并行实机验收由上游/下游单包构建与演练（`#80`、`#96`、`#97`）衔接完成。
2. **静态 `package.json` 贡献限制**：VS Code 在扩展启用前即读取其 `package.json` 静态 `contributes`。因此共存期运行时守护可保证运行时不重复注册命令/监听器，但消除扩展市场/命令面板中的静态重复条目仍必须由用户按引导停用旧扩展并重载窗口。

## 6. 回退方式

- **代码层回退**：本任务仅新增 `scripts/platform/single-host/migration-detector.mjs`、`scripts/platform/single-host/migration-detector.test.mjs` 与 `docs/guide/single-host-upgrade.md`，未改动现有扩展源码或构建流水线，直接 `git revert <commit-sha>` 即可无副作用回退。
- **用户配置层回退**：在隔离配置目录执行 `applyMigrationDecision({ ..., decision: 'recover-legacy' })`，或通过 `code --extensions-dir ... --user-data-dir ... --install-extension union.union-2.0.0.vsix --force` 恢复 `2.0.0` 聚合包并重新启用原已安装的 `union.*` 扩展后重载窗口。
