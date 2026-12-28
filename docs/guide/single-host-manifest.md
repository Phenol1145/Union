# 单宿主 `union.union` 原生贡献点构建期合成与校验说明

对应 [**#79 (`OPEN-1.c`)**](https://github.com/Phenol1145/Union/issues/79)（母题 [#65](https://github.com/Phenol1145/Union/issues/65)，验收 [#71](https://github.com/Phenol1145/Union/issues/71)，前置 [#77](https://github.com/Phenol1145/Union/issues/77) 与 [#78](https://github.com/Phenol1145/Union/issues/78)）。

在单宿主迁移中，VS Code 的命令面板、菜单、子菜单、快捷键、侧边栏视图/容器、自定义编辑器、配置项、语言及 TextMate 语法必须由单一 `union.union` 扩展清单在构建期静态声明，不能假定全部入口都能在运行时动态追加。本工具链负责将 18 个功能模块（`13 member + 5 standalone`）的 `package.json`、资产与本地化资源合成为唯一的单宿主清单，并在构建期拦截任何 ID 冲突、资源缺失、跨目录引用或重叠条件。

- 核心合成与校验引擎：[`scripts/platform/single-host/synthesize-manifest.mjs`](../../scripts/platform/single-host/synthesize-manifest.mjs)
- 正反例与基线对齐测试：[`scripts/platform/single-host/synthesize-manifest.test.mjs`](../../scripts/platform/single-host/synthesize-manifest.test.mjs)
- `vscode-union` 构建期入口：[`vscode-union/scripts/build-manifest.mjs`](../../vscode-union/scripts/build-manifest.mjs)
- 冻结基线来源：[`scripts/platform/single-host/v2-inventory.json`](../../scripts/platform/single-host/v2-inventory.json)

> **与传统 19-VSIX 打包门禁的兼容边界**：在 [#80](https://github.com/Phenol1145/Union/issues/80) 正式切换单宿主入口之前，`vscode-union/package.json` 仍保留原 `extensionPack` 形态，确保 `scripts/platform/vsix/pack.py` 与 `test_pack.py` 持续通过；`build-manifest.mjs` 将单宿主产物输出至隔离目录（默认 `vscode-union/dist/package.single-host.json` 与 `manifest-report.json`）。

---

## 1. 贡献点合成与 v2.0.0 基线对账（18 模块 → 1 宿主）

合成器遍历 18 个 `vscode-uni*` 功能模块（含 `vscode-unicards` → `unianki`、`vscode-unidataset` → `unidata`、`vscode-unidoc` → `unioffice`、`vscode-unimaterials` → `unistorage` 4 个历史目录别名），对照冻结的 `v2-inventory.json` 检查计数和来源。

当前构建移除了 UniData 的旧索引重建命令和两项相关菜单。[`retired-commands.mjs`](../../scripts/platform/single-host/retired-commands.mjs) 限定移除范围，`manifest-report.json` 的 `reconciliation.retiredCounts` 记录减少的条目数。合成结果须与扣除这些条目后的预期数量一致，所有 `deltas` 均应为零。

| 贡献类别 | v2.0.0 基线 | 合成结果 | 核准移除后偏差 | 处理方式与来源追踪（`provenance`） |
| --- | ---: | ---: | ---: | --- |
| `commands` | 352 | 351 | 0 | 移除 1 条命令。保留其余命令的 ID、`category`、`enablement` 和 Codicon，文件路径按模块重写 |
| `submenus` | 1 | 1 | 0 | 保留 `unimap.exportSubmenu` 及标签/图标 |
| `menus`（原始条目） | 340 | 338 | 0 | 移除 2 项旧索引菜单及其他菜单中失效的文件夹条件。另生成 `327` 条 `commandPalette` 可见性规则，共 `665` 条 |
| `keybindings` | 86 | 86 | 0 | 保留 `command`、`key`/`mac`/`win`/`linux`、`args` 与原 `when`，组合 `!union.module.<moduleId>.disabled` |
| `viewsContainers` | 23 | 23 | 0 | 保留 `activitybar`（18）与 `panel`（5），图标按模块路径重写 |
| `views` | 33 | 33 | 0 | 保留 `id`、`name`、`type`、`contextualTitle`、`visibility`，组合 `!union.module.<moduleId>.disabled` |
| `customEditors` | 8 | 8 | 0 | 保留 `viewType`、`displayName`、`selector`、`priority` |
| `configuration` | 61 | 61 | 0 | 保留 18 个配置节（`title`）及 61 个属性键，供禁用/重启用期间保留用户设置 |
| `languages` | 14 | 14 | 0 | 保留 `id`、`aliases`、`extensions`、`filenames`、`mimetypes`，按模块重写 `configuration` 路径 |
| `grammars` | 11（10 唯一 `scopeName`） | 11（10） | 0 | 保留 `language`、`scopeName`、嵌套映射，按模块重写 `path` |

### 激活事件（`activationEvents`）

- 禁止使用 `"*"` 急切全量激活；仅包含 `onStartupFinished`（用于宿主轻量初始化禁/启用上下文键与命令拦截器，**不加载任何业务模块**）以及全部 `onCommand:*`（含 `unidataset.*` 11 条运行时别名与 `11` 条未声明内部命令）、`onView:*`、`onCustomEditor:*`、`onLanguage:*`。
- 每个模块的懒加载触发器同步写入 `manifest-report.json#moduleRegistry`（格式与 `@uni/subplugin-sdk` 的 `command:`、`view:`、`customEditor:`、`language:`、`explicit` 对齐），供 `#80` 消费。

---

## 2. 资源路径重写、本地化改写与合法共享项

### 模块级路径重写规则

为消除多模块使用相同相对路径（如 `language-configuration.json` 在 `unidit`、`unimap`、`unitime` 重复出现；`media/icon.svg` 在 `uniagents`、`unidoc`、`unimap`、`union` 重复出现）带来的打包覆盖冲突，所有模块声明的文件路径统一定位到独立子目录：

- 图标与视图容器资源：`modules/<moduleId>/<normalizedRelPath>`（例如 `vscode-unimap` 的 `media/icon.svg` → `modules/unimap/media/icon.svg`；`vscode-unimaterials` 的 `media/unimaterials.svg` → `modules/unistorage/media/unimaterials.svg`）
- 语言配置、语法定义与模块入口：`./modules/<moduleId>/<normalizedRelPath>`（例如 `vscode-unitime` 的 `./syntaxes/unitime-json.tmLanguage.json` → `./modules/unitime/syntaxes/unitime-json.tmLanguage.json`）

### 本地化重写（`%...%` 与 `package.nls*.json`）

当模块使用 `%key%` 本地化占位符与 `package.nls*.json` 时，合成器校验占位符在默认 `package.nls.json` 中存在（缺失则以 `MISSING_LOCALIZATION_KEY` 阻断构建），将其统一改写为 `%<moduleId>.<key>%`，并合并输出到 `package.nls.json` / `package.nls.<locale>.json`（当前 `v2.0.0` 基线全仓为内联文本，该路径已通过合成用例完整验证）。

### 合法共享项记录（`legalShares`）

1. **语法 `scopeName` 同模块共享（1 处）**：
   - `vscode-unitime` 中 `unitime-issue`（`.uti`）与 `unitime-plan`（`.utp`）合法共享同一 `scopeName: "source.json.unitime"` 与同一语法文件 `./modules/unitime/syntaxes/unitime-json.tmLanguage.json`。
   - **冲突判定边界**：仅允许**同一模块**指向**同一规范文件**的 `scopeName` 复用；跨模块同 `scopeName` 或同模块指向不同语法文件路径均以 `DUPLICATE_GRAMMAR_SCOPE` 阻断构建。
2. **模块内同资源多处引用（8 处）**：
   - 同模块共享语言配置：`unidit`（`unidit-type` / `unidit-cluster` 共享 `language-configuration.json`）、`unitime`（`unitime-issue` / `unitime-plan` 共享 `language-configuration.json` 与 `unitime-json.tmLanguage.json`）、`unistorage`（`unistorage-view` / `unistorage-table-db` / `unistorage-graph-db` 共享 `unistorage-view-language-configuration.json`）。
   - 同模块 `activitybar` 与 `panel` 共享 SVG 图标：`unianki`（`media/unicards.svg`）、`unioffice`（`media/unidoc.svg`）、`unistorage`（`media/unimaterials.svg`）、`unisearch`（`media/unisearch.svg`）。

---

## 3. 禁用隐藏、命令拦截、用户键位兼容与静态限制

### 模块禁用态 `when` 组合规则

合成器以 `!union.module.<moduleId>.disabled` 作为模块可见性前缀（默认未设置上下文键时取值为 `true`，从而避免在懒加载宿主未就绪前误隐藏视图或菜单）：

- 无原 `when`（如 `unidoc.newDocument` 的 `explorer/context`、`unimcp` 的 `commandPalette`、`unimap` 的 `quickOpenMap`/`openBottomShelf` 快捷键）：直接设置为 `!union.module.<moduleId>.disabled`。
- 原 `when == "false"`（如 `unianki`、`unidata` 部分内部命令）：保持 `"false"`，不意外放开。
- 含 `||` 的复合表达式（如 `unidataset.openDynamics`）：自动加括号保持优先级：`!union.module.unidata.disabled && (activeCustomEditorId != 'unidataset.dataset-editor' || unidataset.activeKind == 'graph')`。

### 用户键位覆盖兼容性

- 命令 ID 与原始 `when` 语义完全保留，用户个人 `User/keybindings.json` 覆盖仍保持最高优先级且不被改写；当对应模块在 Union 内被禁用时，默认扩展键位因 `!union.module.<moduleId>.disabled` 为假而停止拦截按键。
- 若用户自定义的个人键位、工作区任务或跨模块 `executeCommand` 仍触发已禁用模块的命令（包括 `unidataset.*` 运行时别名与 `unikeys._key` 等 11 条未声明命令），`manifest-report.json#commandOwnership` 为 `#80` 宿主提供完整的命令归属表，用于统一拦截并提示用户「模块已禁用，是否立即启用」。

### 静态文件关联等 VS Code 平台限制与替代打开方式

VS Code 扩展清单中的以下四类静态声明**不支持 `when` 条件隐藏**：

1. **`contributes.customEditors`（8 项）**：即使模块禁用，`.cif`/`.vasp`/`.xyz`/`POSCAR`/`CONTCAR`（`unichem`）、`.pdf`（`unipapers`）、`.um`/`.olook`/`.mmd`（`unimap`）、`.md`/`.docx`/`.xlsx`/`.pptx`（`unioffice`）、`.unidataset`（`unidata`）、`.unistorage-dataset`（`unistorage`）的默认自定义编辑器关联仍保留在静态清单中。
   - **替代打开方式**：当宿主检测到对应模块处于禁用态时，自定义编辑器拦截降级为提示面板，提供一键「重新启用模块」与「使用内置文本/默认编辑器打开」（调用 `vscode.openWith` 传入 `'default'`，或对纯文本格式调用 `unimap.openAsPlainText` / `vscode.open`）。
2. **`contributes.languages`（14 项）与 `contributes.grammars`（11 项）**：语法高亮与扩展名语言标识在静态清单中保持注册；禁用模块后不激活语言服务与扩展命令，文件按静态语法或纯文本打开。
3. **`contributes.configuration`（61 项）**：保留在设置面板中，确保用户禁用再启用模块时不丢失既有配置。

---

## 4. 构建期阻断校验门禁（正反例）

以下任一错误均以非零退出码阻断构建并输出结构化错误码：

- **重复 ID**：`DUPLICATE_COMMAND_ID`、`DUPLICATE_VIEW_ID`、`DUPLICATE_VIEW_CONTAINER_ID`、`DUPLICATE_SUBMENU_ID`、`DUPLICATE_CUSTOM_EDITOR_VIEW_TYPE`、`DUPLICATE_CONFIGURATION_KEY`、`DUPLICATE_LANGUAGE_ID`、`DUPLICATE_GRAMMAR_SCOPE`、`DUPLICATE_MENU_ENTRY`
- **资源与路径安全**：`MISSING_ASSET`（缺失或 0 字节文件）、`CROSS_DIRECTORY_REFERENCE`（`..` 路径穿越、绝对路径、协议 URL、跨模块目录引用、越界符号链接）、`INVALID_RESOURCE_PATH`（反斜杠/控制字符）、`ASSET_COLLISION`、`MISSING_LOCALIZATION_KEY`
- **引用与条件冲突**：`CONFLICTING_KEYBINDING` / `DUPLICATE_KEYBINDING`（含修饰键乱序规范化与可交换 `&&` 条件比对）、`CONFLICTING_CUSTOM_EDITOR_SELECTOR`（默认优先级文件模式冲突）、`CONFLICTING_LANGUAGE_ASSOCIATION`、`UNDECLARED_MENU_COMMAND`、`UNDECLARED_KEYBINDING_COMMAND`、`UNKNOWN_SUBMENU_REF`、`UNKNOWN_VIEW_CONTAINER`、`UNKNOWN_LANGUAGE_REF`、`INVALID_WHEN_CLAUSE`、`FORBIDDEN_KEY`（原型污染键）

---

## 5. 可复现命令行与测试

```sh
# 1. 运行单宿主清单合成校验（不改写 vscode-union/package.json）
node scripts/platform/single-host/synthesize-manifest.mjs --check --json
node vscode-union/scripts/build-manifest.mjs --check

# 2. 生成到隔离输出目录并复制按模块隔离的资源树
node vscode-union/scripts/build-manifest.mjs --write --stage-assets --out /tmp/union-manifest-out

# 3. 运行全量正反例测试套件（含 18 模块基线对账与合成冲突阻断验证）
node --test scripts/platform/single-host/synthesize-manifest.test.mjs

# 4. 回归校验 #77 冻结基线与旧版 19-VSIX 打包门禁
node scripts/platform/single-host/inventory.mjs --check
python3 scripts/platform/vsix/test_pack.py
```

---

## 6. 已知限制与回退方式

1. **未修改 `vscode-union/package.json` 入口**：本阶段保持 `vscode-union/package.json` 为 `extensionPack`，实际单宿主 VSIX 打包与离线 VS Code 宿主激活验证由后续 [#80](https://github.com/Phenol1145/Union/issues/80) 完成。
2. **`when` 复杂布尔等价化简边界**：对不含括号与 `||` 的顶层 `&&` 条件进行交换律规范化冲突检查；含嵌套括号或 `||` 的复杂布尔表达式不作 SAT 求解，按规范化空白比对。
3. **回退方式**：直接 `git revert` 本提交或移除 `scripts/platform/single-host/synthesize-manifest.{mjs,test.mjs}`、`vscode-union/scripts/build-manifest.mjs` 与本文档，不影响既有 18 个扩展或 `v2.0.0` VSIX 打包。
