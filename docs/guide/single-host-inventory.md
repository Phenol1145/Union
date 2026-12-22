# Union v2.0.0 单宿主迁移基线清单（18+1 映射、贡献计数与运行时触点）

对应 [OPEN-1.a · #77](https://github.com/Phenol1145/Union/issues/77)（父议题 [#65](https://github.com/Phenol1145/Union/issues/65)，评审 [#71](https://github.com/Phenol1145/Union/issues/71)）。本清单直接从锁定提交 `v2.0.0`（`eb591d9d827809bdcde2fe52616fee65a1194c87`）通过 Git 对象库只读提取，不依赖工作区当前修改状态，用作单宿主整合前的冻结基线与 CI 漂移门禁。

- 提取与校验脚本：[`scripts/platform/single-host/inventory.mjs`](../../scripts/platform/single-host/inventory.mjs)
- 冻结基线 JSON：[`scripts/platform/single-host/v2-inventory.json`](../../scripts/platform/single-host/v2-inventory.json)（规范化 JSON，`payloadSha256`: `a031e09927b226def651f0b065bb7839c6a3175c6e66f6e60c2e3ee7aeac2c34`）
- 自动化正反例测试：[`scripts/platform/single-host/inventory.test.mjs`](../../scripts/platform/single-host/inventory.test.mjs)

## 18 项功能模块与 1 项聚合包对照表

在 `eb591d9d827809bdcde2fe52616fee65a1194c87` 中，全仓共 19 个声明 `engines.vscode` 的 `vscode-uni*` 包，版本均为 `2.0.0`，`extensionDependencies` 均为空。按 `vscode-union/package.json` 的 `extensionPack` 明确区分为 **13 项聚合包成员（`member`）**、**5 项独立另装（`standalone`）** 与 **1 项聚合包（`aggregator`）**。

| `moduleId` | 旧扩展 ID (`legacyExtensionId`) | 源码目录 (`directory`) | 归属 (`membership`) | 入口 (`main`) | 命令 | 菜单 | 快捷键 | 视图 | 视图容器 | 自定义编辑器 | 配置项 | 语言 | 语法 | 声明路径 / 跟踪资产 |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `uniagents` | `union.uniagents` | `vscode-uniagents` | `member` | `./out/src/extension.js` | 13 | 9 | 0 | 1 | 1 | 0 | 4 | 0 | 0 | 3 / 5 |
| `unianki` | `union.unianki` | `vscode-unicards`* | `member` | `./dist/extension.js` | 32 | 39 | 2 | 3 | 2 | 0 | 2 | 2 | 0 | 3 / 2 |
| `unichem` | `union.unichem` | `vscode-unichem` | `standalone` | `./dist/extension.js` | 5 | 3 | 0 | 1 | 1 | 1 | 1 | 0 | 0 | 2 / 1 |
| `unidata` | `union.unidata` | `vscode-unidataset`* | `standalone` | `./dist/extension.js` | 20 | 33 | 1 | 1 | 1 | 1 | 3 | 0 | 0 | 3 / 2 |
| `unidesign` | `union.unidesign` | `vscode-unidesign` | `member` | `./dist/extension.js` | 7 | 7 | 0 | 1 | 1 | 0 | 1 | 0 | 0 | 2 / 1 |
| `unidit` | `union.unidit` | `vscode-unidit` | `member` | `./out/src/extension.js` | 36 | 42 | 0 | 4 | 1 | 0 | 5 | 2 | 2 | 6 / 4 |
| `uniidentity` | `union.uniidentity` | `vscode-uniidentity` | `standalone` | `./dist/extension.js` | 4 | 4 | 0 | 1 | 1 | 0 | 2 | 0 | 0 | 2 / 1 |
| `unikeys` | `union.unikeys` | `vscode-unikeys` | `member` | `./out/vscode-unikeys/src/extension.js` | 42 | 2 | 66 | 1 | 1 | 0 | 5 | 0 | 0 | 3 / 3 |
| `unilab` | `union.unilab` | `vscode-unilab` | `member` | `./dist/extension.js` | 6 | 6 | 0 | 1 | 1 | 0 | 1 | 0 | 0 | 2 / 1 |
| `unimanager` | `union.unimanager` | `vscode-unimanager` | `member` | `./dist/extension.js` | 9 | 7 | 0 | 1 | 1 | 0 | 1 | 1 | 1 | 4 / 2 |
| `unimap` | `union.unimap` | `vscode-unimap` | `member` | `./out/extension.js` | 75 | 69 | 14 | 3 | 2 | 2 | 11 | 3 | 3 | 9 / 7 |
| `unimcp` | `union.unimcp` | `vscode-unimcp` | `member` | `./out/src/extension.js` | 14 | 13 | 0 | 1 | 1 | 0 | 5 | 0 | 0 | 2 / 2 |
| `unioffice` | `union.unioffice` | `vscode-unidoc`* | `member` | `./dist/extension.js` | 17 | 23 | 2 | 5 | 2 | 2 | 6 | 0 | 0 | 3 / 4 |
| `unipapers` | `union.unipapers` | `vscode-unipapers` | `member` | `./dist/extension.js` | 8 | 14 | 0 | 1 | 1 | 1 | 5 | 0 | 0 | 3 / 4 |
| `unisearch` | `union.unisearch` | `vscode-unisearch` | `member` | `./dist/extension.js` | 6 | 6 | 0 | 2 | 2 | 0 | 1 | 1 | 0 | 2 / 1 |
| `uniskills` | `union.uniskills` | `vscode-uniskills` | `standalone` | `./dist/extension.js` | 4 | 4 | 0 | 1 | 1 | 0 | 2 | 0 | 0 | 2 / 1 |
| `unistorage` | `union.unistorage` | `vscode-unimaterials`* | `member` | `./dist/extension.js` | 41 | 44 | 1 | 3 | 2 | 1 | 4 | 3 | 3 | 6 / 5 |
| `unitime` | `union.unitime` | `vscode-unitime` | `standalone` | `./dist/extension.js` | 13 | 15 | 0 | 2 | 1 | 0 | 2 | 2 | 2 | 4 / 2 |
| **18 项合计** | — | — | 13 `member` + 5 `standalone` | — | **352** | **340** | **86** | **33** | **23** | **8** | **61** | **14** | **11** | **61 / 48** |
| `union` | `union.union` | `vscode-union` | `aggregator` | —（`extensionPack` 含 13 项） | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 / 7 |

注：带 `*` 的 4 个目录为历史残留目录名（目录名与 `vscode-<moduleId>` 不一致）。19 项合计共 62 条去重声明路径与 55 个 Git 跟踪资产文件（`media/`、`resources/`、`syntaxes/`、`bin/`、`webview/`）。

## 9 项贡献点计数对账与差异 / 别名清单

聚合包 `vscode-union` 在全部 9 项贡献点上均为 `0`。18 项功能模块的原始声明数与参考基线全部零偏差（`delta = 0`）：

| 贡献类别 | 参考值 | 实测原始数 | 去重唯一数 | 偏差 | 统计口径与差异/别名说明 |
| --- | ---: | ---: | ---: | ---: | --- |
| `commands` | 352 | 352 | 352 | 0 | 18 项 `contributes.commands` 之和，跨包零重复；另含 11 条运行时别名与 11 条未声明内部命令 |
| `menuItems` | 340 | 340 | 340 | 0 | 36 个 `contributes.menus[location]` 列表之和，含 339 条命令菜单 + 1 条子菜单引用（`unimap.exportSubmenu`） |
| `keybindings` | 86 | 86 | 86 | 0 | 18 项 `contributes.keybindings` 之和；其中 52 条指向未在 `contributes.commands` 声明的内部/遗留命令 |
| `views` | 33 | 33 | 33 | 0 | 23 个容器目标下的 `contributes.views[containerId]` 之和，零重复 |
| `viewContainers` | 23 | 23 | 23 | 0 | `activitybar` 18 项 + `panel` 5 项，零重复 |
| `customEditors` | 8 | 8 | 8 | 0 | 18 项 `contributes.customEditors` 之和，8 个唯一 `viewType`，零重复 |
| `configurationProperties` | 61 | 61 | 61 | 0 | 18 个 `contributes.configuration` 节中 `properties` 键总数，0 个嵌套子属性对象，零重复 |
| `languages` | 14 | 14 | 14 | 0 | 18 项 `contributes.languages` 之和，14 个唯一语言 ID，零重复 |
| `grammars` | 11 | 11 | 10 | 0 | 18 项 `contributes.grammars` 之和；`source.json.unitime` 在 `vscode-unitime` 内被 `unitime-issue` 与 `unitime-plan` 复用 |

### 额外贡献、重复项与历史别名汇总

1. **9 项之外的额外贡献**：`contributes.submenus` 共 **1** 项——`vscode-unimap` 声明 `unimap.exportSubmenu`（`导出导图...`），在 `menus["view/title"]` 中以 `submenu` 形式引用。
2. **语法 `scopeName` 复用（1 处）**：`vscode-unitime` 中 `unitime-issue`（`.uti`）与 `unitime-plan`（`.utp`）共享 `scopeName: "source.json.unitime"` 与 `./syntaxes/unitime-json.tmLanguage.json`。
3. **历史残留目录**：
   - 扩展目录 4 处：`vscode-unicards` → `unianki`、`vscode-unidataset` → `unidata`、`vscode-unidoc` → `unioffice`、`vscode-unimaterials` → `unistorage`。
   - 共享包目录 2 处：`packages/unicards`（对应 `unianki`）、`packages/unidataset`（对应 `unidata`）。
4. **命名空间前缀分叉（4 个模块）**：
   - `unidata`（`vscode-unidataset`）：命令与配置均使用 `unidataset.*`。
   - `unioffice`（`vscode-unidoc`）：命令与配置均使用 `unidoc.*`。
   - `unistorage`（`vscode-unimaterials`）：混用 `unimaterials.*` 与 `unistorage.*`（且图标路径仍为 `media/unimaterials.svg`）。
   - `unimcp`（`vscode-unimcp`）：命令混用 `uniconsole.*` 与 `unimcp.*`（活动栏图标 `media/uniconsole.svg`）。
5. **历史扩展 ID 别名**：`union.unimaterials`（历史名，对应现行 `union.unistorage`）仍在 `vscode-unicards`、`vscode-unimanager`、`vscode-unimap`、`vscode-unipapers` 4 个扩展的 `isUniStorageInstalled` 探测中作为兼容回退查询。
6. **运行时命令别名（11 条）**：`vscode-unimaterials/src/extension.ts` 的 `registerDatasetAliases`（配套 11 条 `onCommand:unidataset.*` 激活事件）无条件注册 `unidataset.newDataset -> unistorage.newDataset`，并在 `vscode.extensions.getExtension('union.unidata')` 不存在时动态注册其余 10 条 `unidataset.* -> unistorage.*` 别名。
7. **未在 `contributes.commands` 声明的运行时命令（11 条）与快捷键指向（52 条）**：
   - 内部运行时 `registerCommand`：`unidit.insertMacroTemplate`、`unidoc.openResourceFile`、`type`（编辑器输入拦截）、`unikeys._hintKey`、`unikeys._key`、`unikeys.cancel`、`unikeys.startMode`、`unimap.setVaultFolder`、`unimap.openMap`、`unimap.openClosureMap`、`unimap.saveSharedType`。
   - 52 条指向非声明命令的快捷键：`unikeys._key`（49 条）、`unikeys.cancel`（1 条）、`unimap.saveSharedType`（1 条），以及 `unikeys.leader`（1 条，绑定 `alt+u`，在 `v2.0.0` 源码中无对应 `registerCommand` 注册）。

## 运行时跨扩展与持久化触点摘要（共 175 处）

单宿主迁移时，下列 5 类触点直接受「扩展 ID 合并」或「宿主目录变更」影响，每条记录均按 `{ directory, file, line, category, symbol, detail }` 稳定排序并冻结于 `v2-inventory.json#usageAudit`：

| 审计类别 | 触点数 | 覆盖范围与关键迁移风险 |
| --- | ---: | --- |
| `getExtension` | 19 | 覆盖 8 个扩展；重点为 `union.unistorage` / 历史 `union.unimaterials`（14 处，含 5 处调用点 + 4 对辅助探针 + `uniidentity` 直接探测）、`union.unimap`（`unidit`）、`union.unidit`（`unimap`）、`union.unidata`（`unistorage` 别名让渡）、`vscode.git` 与 `.vscode/extensions.json` 动态诊断（`unimcp`）。合并单宿主后基于扩展 ID 的存在性判断须改为模块启用态探针 |
| `draftsAndBackups` | 14 | 共享引擎备份 `packages/uniengine/src/unidit/sharedTypeProjection.ts:81`（`.unimap/type-editor-backups`）；`unimap` 基于 `globalStorageUri` 的崩溃恢复草稿 `recovery-v1`（`LocalDraft`，键 `[kind, scope, file]`）与共享类型草稿 `type-drafts-v1`（`TypeDrafts`，作用域 `[endpoint, workspace]`）；`unikeys` 快捷键备份 `<keybindings.json>.unikeys-bak`（3 处）与 `.unimap/{shortcuts,unikeys}.json`（3 处）。迁移须处理旧 `union.unimap` `globalStorageUri` 下的既有草稿 |
| `workspaceState` | 26 | 扩展 Memento 键值：`uniagents.connectedSlotIds`（`workspaceState`）、`unimap.activeWorkingDir`（`workspaceState`）、`uniidentity.localMounts` / `uniskills.localMounts` / `unitime.timeZone` / `unipapers.annotationRectsCache.v1`（`globalState`）；`globalStorageUri`（`unikeys` 反推 `User/keybindings.json`、`unimap` 草稿根）；以及 `uniagents` / `unipapers` 6 处 Webview `vscode.getState/setState`。单宿主合并后 `workspaceState` / `globalState` 存储命名空间与旧扩展 ID 绑定，需要明确迁移或重置策略 |
| `resourceRoots` | 105 | 34 处源码级 Webview/路径解析（`asWebviewUri` 8 处、`localResourceRoots` 7 处、`extensionUri` 13 处、`extensionPath` 6 处，涉及 `unidoc`、`unikeys`、`unimap`、`unimcp` 的 `bin/unimcp-mcp-server.js`、`unipapers` 的 `dist/pdfjs/**`）+ 71 处 `package.json` 静态声明路径。合并单宿主后相对资源根目录须避免 `media/`、`dist/`、`syntaxes/` 命名冲突 |
| `secretStorage` | 11 | 全部集中在 `vscode-uniagents`（`src/extension.ts` 5 处、`src/settingsStore.ts` 6 处；`secrets.get` 7、`secrets.store` 2、`secrets.delete` 2），密钥键模板为 `uniagents.apiKey.${profileId}` 与 `uniagents.dshKey.${providerId}`。VS Code `SecretStorage` 按扩展 ID 严格隔离，切换宿主 ID 后无法直接读取旧 `union.uniagents` 密钥 |

## 可复现 CLI 与测试命令

零外部依赖（Node.js 24 原生 ESM，无需 `pnpm` 或网络访问）：

```sh
# 1. 校验冻结清单与锁定提交 eb591d9d827809bdcde2fe52616fee65a1194c87 完全一致
node scripts/platform/single-host/inventory.mjs --check

# 2. 输出机器可读 JSON 校验报告（适合 CI 消费）
node scripts/platform/single-host/inventory.mjs --check --json

# 3. 从锁定提交重新生成规范化清单（用于基线变更评审，常规 CI 请只运行 --check）
node scripts/platform/single-host/inventory.mjs --generate

# 4. 运行正例 + 反例/篡改测试套件（Node 内置 test runner）
node --test scripts/platform/single-host/inventory.test.mjs

# 5. 现有 VSIX 打包门禁回归检查
python3 scripts/platform/vsix/test_pack.py
```

`inventory.mjs` 同时导出 `LOCKED_COMMIT`、`REFERENCE_CONTRIBUTION_COUNTS`、`extractInventory(repoRoot, commit)`、`verifyInventory(expected, actual)`、`formatCanonicalJson(data)` 与 `computePayloadSha256(inventory)`，供后续单宿主迁移脚本复用。

## 已知限制

1. **静态源码与清单盘点**：本工具通过 Git 对象读取 `package.json` 与 `src/**` 源码，不启动 VS Code Extension Host，因此不执行运行时动态激活，也不验证需构建生成的未跟踪产物（如 `out/`、`dist/pdfjs/`、`media/webview/`，这些仍由 `scripts/platform/vsix/pack.py` 与 `check-host.py` 门禁负责）。
2. **基于模式匹配的触点扫描**：`usageAudit` 对 TypeScript/JavaScript 源码采用行级静态模式与常量解析，能够准确捕获 `v2.0.0` 中的全部已知调用，但对高度动态拼接的命令名或间接包装的存储访问不具备全量数据流分析能力。
3. **仅锁定单基线提交**：默认校验目标固定为 `eb591d9d827809bdcde2fe52616fee65a1194c87`（`v2.0.0`）；如需对后续里程碑冻结新快照，须显式传入 `--commit <sha> --file <path>`。

## 回退方式

本任务仅新增只读盘点脚本、冻结数据、测试与文档，未修改任何现有扩展、共享包、打包流水线或 `package.json`：

- 如需整体回退：直接 `git revert` 本提交或删除 `scripts/platform/single-host/` 与 `docs/guide/single-host-inventory.md`，不影响 `v2.0.0` VSIX 打包与运行。
- 如 `v2-inventory.json` 被意外改动或格式破坏：执行 `node scripts/platform/single-host/inventory.mjs --generate` 即可从 `eb591d9d827809bdcde2fe52616fee65a1194c87` 无损重建字节级一致的冻结文件，并用 `--check` 复验。
