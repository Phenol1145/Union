# GraphDB、Lean 与 Vue 整体验收

2026-12-19 · [总议题 #19](https://github.com/Phenol1145/Union/issues/19) · [验收代码 97db4d8](https://github.com/Phenol1145/Union/commit/97db4d86ccc90fae72e010881ba20a26d8c7f429) · [实施计划](../superpowers/plans/2026-12-19-typed-views.md) · [插件兼容清单](typed-compatibility.md)

**#19 的四项条件在 `architecture/typed-views` 分支通过。** 本次核对了 [#20](https://github.com/Phenol1145/Union/issues/20)、[#21](https://github.com/Phenol1145/Union/issues/21)、[#22](https://github.com/Phenol1145/Union/issues/22)、[#23](https://github.com/Phenol1145/Union/issues/23) 下的 15 个实施任务。所有数据均为合成样例。主分支、旧插件的发布状态与日常 VS Code 安装保持原样。

> 本页保留 #19 验收提交的历史结果。后续[工作流合流验收](workflow-integration.md)接回正式网关与独立视图，另行记录当前版本的结果。

## 四项结论

| 验收条件 | 复验结果 |
| --- | --- |
| 图复用和类型校验 | `reference` 与 `current` 分别指向 `M1@1`，重开后能定位到两个字段。只更新第二个位置不改第一个。Lean 检查晶体的身份和修订，标签相同不能让旧版通过。 |
| 一个共享编辑窗口 | 在 [macOS VS Code 1.151.1](shared-type-editor.md#隔离宿主实测) 中，两条命令只出现一个标签页。保留字触发字段报错并禁用保存，修正后可搜索兼容实例，查看匹配理由与预览。取消提取不新增字段，确认后引用与模板一同保存。强退重开后恢复的草稿仍引用 `M1@1`。 |
| 同一测量、两种视图、独立交付和生产 | 晶体 `7@2` 的 A–B–C–D 二面角在报告和问答卡中均为 −45.00°。换主题不改语义。关闭源库后 Chromium 断网重开四份 HTML、SVG。另验 PDF、DOCX 和从外来 `.um` 选择节点写入临时任务库。 |
| 旧入口和回退 | 用 [8bed2b7](https://github.com/Phenol1145/Union/commit/8bed2b7075bb1f5d62f0ae906dda3a688d0fc385) 单独构建的旧引擎创建并重开样例。试用期间修改 3 个文件、新增 4 个。降级后启用项为 0，目录和文件摘要无变化。原有 6 个文件逐字节还原，卡片映射及图引用一致。第二版草稿、新修订、实例和 HTML 从保全副本读回。 |

### 范围

- 图存储在 SQLite 中，Lean 4.36.0 只验收固定模块的 `Torsion@1`。Vue 从受限模板生成文档树。桌面模板提取与向内核登记构造方法分开确认。
- 原验收提交的[生产测试](typed-roundtrip.md)使用合成的 #11 接口和临时任务库，回读任务与回执。当时常规网关尚未提供这些方法，`workflow.roundtrip` 保持关闭。HTML、SVG、PDF 和 DOCX 只验收离线交付。
- 当时真实网关与 Activepieces 对账、工作台两端接入及全套发布另由 [#11](https://github.com/Phenol1145/Union/issues/11)、[#14](https://github.com/Phenol1145/Union/issues/14)、[#15](https://github.com/Phenol1145/Union/issues/15)、[#18](https://github.com/Phenol1145/Union/issues/18) 跟踪。未对个人库执行迁移，也未验证 Windows。

## 逐项记录

每行链接到议题、指南和首次实现。通过数按本次列出的定向命令统计，各组测试文件互不重复，共 **262/262**，无跳过或取消。原议题中的历史通过数保留。[00acad8](https://github.com/Phenol1145/Union/commit/00acad83ecc96a5010dd09819862fa7b48f38cba) 与 [d9a3fbb](https://github.com/Phenol1145/Union/commit/d9a3fbb780b4d0642340960cad38cb5fcbb9a1ed) 补充了跨层、桌面与恢复验证。本轮又为 #29、#32、#33 各增 1 项测试，并扩充了 #36 的桌面脚本。

| 任务与指南 | 实现 | 通过 | 正例与拒绝情形 | 失败后的状态与回退方法 |
| --- | --- | ---: | --- | --- |
| [#24 G1](https://github.com/Phenol1145/Union/issues/24) · [Medium 协议](typed-medium.md) | [12a3aa8](https://github.com/Phenol1145/Union/commit/12a3aa851480cf3f9554d0e66786298f4efd7675) | 19 | 六种标量往返，文本 `007`、0、空值、缺项与待填项保持区别。非法日期、非有限数和值与引用混用被拒绝。 | 旧指针仍可读，别名变化不改冻结值。停用 v1 消费方时保留原输入。 |
| [#25 G2](https://github.com/Phenol1145/Union/issues/25) · [图修订](typed-graph.md) | [0f57550](https://github.com/Phenol1145/Union/commit/0f57550f0c917466d77cf9ed47724c02030836a9) | 11 | 同一记录两处引用 `M1@1`，重开仍能分别反查。只升级一处。拒绝包含环、过期头和别名重绑。 | 注入提交失败后没有新修订、当前版本或反查记录。解除故障后可重试。 |
| [#26 G3](https://github.com/Phenol1145/Union/issues/26) · [授权选区](typed-selection.md) | [8bc4b83](https://github.com/Phenol1145/Union/commit/8bc4b8314edbad31df3021296e782dae8b920652) | 17 | 同名表头按 ID 和指定顺序输出 `0`、`007`。未知片段不读取，隐藏列不进入结果或日志。 | 断源或撤权停止新读取，已有冻结副本可用。重新选取前不扩大范围。 |
| [#27 T1](https://github.com/Phenol1145/Union/issues/27) · [Lean 校验](type-kernel.md) | [06b1f81](https://github.com/Phenol1145/Union/commit/06b1f81f0a23aa1e2cb5eda51fee8d4b25c75bd1) | 12 | `7@2` 的 −45° 可重放，旧版、181° 和未填字段给出不同诊断。未批准公理与未完成证明被拒绝。 | 超时、取消、进程异常不发证据。离线保留草稿，恢复后重新校验。 |
| [#28 T2](https://github.com/Phenol1145/Union/issues/28) · [实例检索](typed-construction.md) | [c7bccc6](https://github.com/Phenol1145/Union/commit/c7bccc6332f4dd82b4f438df6f26692d47092658) | 23 | 同标签、同值的不同对象保持独立。只列获准候选，过期回复不可登记。 | 证据入库失败时，修订、当前版本及证据一同回滚。重开后必须重新授权。 |
| [#29 T3](https://github.com/Phenol1145/Union/issues/29) · [提取构造方法](typed-abstraction.md) | [8a9cbdb](https://github.com/Phenol1145/Union/commit/8a9cbdb28fe6275395690ceb81258631db2000b8) | 23 | 两条观测分别按其晶体修订确认，第三条复用构造方法得到 12.50°。拒绝 180.01°。 | 取消零新增，第二次插入失败不留下半份定义。恢复备份后先拒绝无授权访问，重新授权可重放证据并构造 −45°，原实例仍为 12.50°。 |
| [#30 V1](https://github.com/Phenol1145/Union/issues/30) · [Vue 文档树](presentation.md) | [c04b4d1](https://github.com/Phenol1145/Union/commit/c04b4d18750ddb1d38aafa3bf0540d6d0fd0e017) | 9 | 无 DOM 生成报告和问答卡。更换主题不改语义。脚本、错误插槽、空替代被拒绝。 | 释放后旧回调失效。停用渲染器时保留模板与快照。纯渲染复验不依赖 Lean。 |
| [#31 V2](https://github.com/Phenol1145/Union/issues/31) · [表格与源码块](typed-blocks.md) | [b74464f](https://github.com/Phenol1145/Union/commit/b74464f11b314b9b2378b1abf9f03cb24a9411a1) | 18 | 保留重复列、顺序、缩进、尾换行与未知围栏。拒绝过期会话和越权提议。 | 断源保留有标记的缓存，拒绝以警告文字充当源码。撤权后可卸载并重新挂载，SDK v1 示例仍可用。 |
| [#32 V3](https://github.com/Phenol1145/Union/issues/32) · [HTML 与 SVG](doc-export.md) | [3a0d252](https://github.com/Phenol1145/Union/commit/3a0d252525af8c32fadccdc9b6444af21ca4351a) | 22 | 移走源库后离线重开。HTML 可展开答案，SVG 并列问答。缺图、未确认损失和必需交互丢失均停止交付。 | 分别中途撤权、破坏 HTML 和 SVG 暂存件，两种目标均保留上次成功文件。 |
| [#33 V4](https://github.com/Phenol1145/Union/issues/33) · [PDF 与 DOCX](paged-export.md) | [bb0fde4](https://github.com/Phenol1145/Union/commit/bb0fde419f7c94eaf6e3529313fdf5ebcf2396c7) | 18 | 核对中文、有向角、分页和重复表头。修改 DOCX 段落和单元格后重开，图片保留。无法排入页面的表格被拒绝。 | 两种目标均通过撤权和暂存件损坏测试，旧文件字节不变。需要三维交互时不能用静态图替代。 |
| [#34 I0](https://github.com/Phenol1145/Union/issues/34) · [旧库盘点](legacy-inventory.md) | [b98b6be](https://github.com/Phenol1145/Union/commit/b98b6becb0b3cea00b10786dcc782cb15516a63f) | 14 | 区分缺失、损坏和合法空配置。保留数量别名、卡片映射、样式和围栏。拒绝活动数据库日志、链接及被改动的备份。 | 盘点前后原件和空目录一致，副本从旧入口重开。无法复原的位置明确列为待核对。 |
| [#35 I1](https://github.com/Phenol1145/Union/issues/35) · [跨内核测量](typed-views-demo.md) | [f82f442](https://github.com/Phenol1145/Union/commit/f82f442f821abed045f93b97ca12d0d5fe3a75d7) | 7 | 包含 1 项跨包契约与 6 项演示测试。候选 `M1`、`M2`、`M3` 仅第一条符合目标。报告与问答卡共享固定修订。 | 只升级问答卡引用，四份已交付文件仍为 −45.00°。拒绝覆盖已有目录，Lean 不可用时不留半成品。 |
| [#36 I2](https://github.com/Phenol1145/Union/issues/36) · [共享类型编辑器](shared-type-editor.md) | [696718a](https://github.com/Phenol1145/Union/commit/696718a4e2b62f50c59a5412a2a83c036b65e96f) | 27 | 两个命令复用同一页，可修正字段错误、检索授权实例、预览并取消或确认模板。并发冲突不会覆盖编辑。 | 文件中断按原修订重试。关闭写入后保留草稿，强退重启由用户选择恢复，成功保存后才清除。桌面实测另列。 |
| [#37 I3](https://github.com/Phenol1145/Union/issues/37) · [摄入与生产](typed-roundtrip.md) | [0e4381b](https://github.com/Phenol1145/Union/commit/0e4381b1b0e3c3e5984a0201f1e9d6f9f568851e) | 10 | 获准文本生成独立 `.um`。外来导图重新选择节点，确认后写入临时任务库。异载荷、冲突及 HTTP 200 的业务失败均拒绝。 | 取消零写入，重复投递仅一项任务和一张回执。重启可对账，回退后的版本可见性另由 #38 核对。只在合成 #11 接口验收。 |
| [#38 I4](https://github.com/Phenol1145/Union/issues/38) · [兼容与回退](typed-views.md) | [b62bbcc](https://github.com/Phenol1145/Union/commit/b62bbcc) | 32 | 按工作区、类型和目标控制写入。注入校验离线、互引循环、组件挂载失败、文件中断和撤权。备份替换、目录占用均停止。 | 恢复件与原件逐字节一致。新修订、实例、草稿与 HTML 另存可读。目标库回退后只见旧任务和回执，未重放创建操作。 |

## 如何复验

在验收提交的仓库根目录使用 Node.js 24.14.1、pnpm 11.23.0 和包内指定的 Lean。阅读器、Python 依赖与许可见[工具链](typed-views.md#toolchain)及[分页导出](paged-export.md)。需要可用的本机回环端口、Playwright Chromium 和中文字体。使用独立 HOME 时，可设置 `PLAYWRIGHT_BROWSERS_PATH` 指向已安装的浏览器缓存。首次未指定缓存时，3 项 PDF 用例返回 `PAGED_ENGINE_UNAVAILABLE`，配置后全组重跑通过。

```sh
pnpm install --ignore-scripts --frozen-lockfile
pnpm --filter './packages/*' -r run build
(cd packages/type-kernel && lean --version)
node --test packages/unidataset/test/typedMedium.test.ts scripts/workflow/typed-views.fixture.test.mjs  # 24
node --test packages/uniengine/test/typedGraph.test.ts  # 25
node --test packages/uniengine/test/typedSelection.test.ts  # 26
node --test packages/type-kernel/test/check.test.ts  # 27
node --test packages/uniengine/test/construction.test.ts  # 28
node --test packages/uniengine/test/abstract.test.ts  # 29
node --test packages/presentation/test/renderer.test.ts  # 30
node --test packages/presentation/test/blocks.test.ts packages/view-sdk/test/typedBlocks.test.mjs  # 31
node --test packages/uniengine/test/docExport.test.ts  # 32
node --test packages/presentation/test/docx.test.ts packages/uniengine/test/pagedExport.test.ts  # 33
node --test scripts/workflow/inspect-legacy.test.mjs  # 34
node --test scripts/workflow/typed-views.contracts.test.mjs scripts/workflow/typed-views.test.mjs  # 35
node --test packages/uniengine/test/sharedTypeEditor.test.ts  # 36
node --test scripts/workflow/typed-roundtrip.test.mjs  # 37
node --test scripts/workflow/typed-rollback.test.mjs scripts/workflow/typed-rehearsal.test.mjs scripts/workflow/typed-faults.test.mjs packages/uniengine/test/typedRollout.test.ts  # 38
```

### 联合回归

从 Git 离线备份恢复到全新目录，用锁文件和本机缓存重新构建 21 个包。联合回归 **634/634**，工作流回归 **159/159**。两组与上表有重叠，不相加。以下命令使用 Bash 或 Zsh。

```sh
node --test \
  packages/unidataset/test/*.test.ts \
  packages/unimap-engine/test/*.test.ts \
  packages/view-sdk/test/*.test.mjs \
  packages/uniengine/test/{kernels,productPolymorphism,irProjections,uniditTypes,uniditSidecar,typedGraph,typedSelection,construction,sharedTypeEditor,typedRollout,abstract,pagedExport,docExport,gatewayServer,unidesign}.test.ts \
  packages/type-kernel/test/*.test.ts \
  packages/presentation/test/*.test.ts \
  scripts/workflow/{three-forms,typed-views.fixture,typed-views.contracts,typed-views,typed-roundtrip,typed-rollback,typed-rehearsal,typed-faults,adapter,inspect-legacy}.test.mjs
node --test \
  scripts/workflow/*.test.mjs \
  scripts/dsh-plugin-matrix.test.mjs \
  packages/dsh-plugin-*/tests/*.test.mjs \
  packages/gateway-client/test/*.test.mjs \
  packages/uniengine/test/gateway.test.ts \
  packages/uniengine/test/gatewayServer.test.ts \
  packages/uniengine/test/unimanager.test.ts \
  packages/view-sdk/test/*.test.mjs
```

### 宿主和阅读器

- UniMap 102/102，UniDit 75/75，内容块、缓存与类型目录 21/21。前端类型检查、网页和扩展 Webview 构建通过。真实宿主复验使用临时配置、模拟钥匙串及回环鉴权网关。[启动步骤](shared-type-editor.md#隔离宿主实测)包含编译依赖和两次启动。
- Chromium 153.0.8010.12 验证 SDK v1/v2、编辑器交互和离线制品。Poppler 核对原 PDF 4 页，LibreOffice 将 DOCX 重排为 5 页。用 python-docx 改写段落、把 `007` 改成 `008` 后重开，图片仍在。两种格式允许分页差异。
- [独立旧引擎演练](typed-views.md#深入演练)和当前构建的旧接口演练产生相同的脱敏报告。失败时先停止写入，分别保全当前工作区、已落盘的草稿和已交付文件。对照独立摘要向新目录还原并核对旧入口。脚本不替换正式目录。

```sh
pnpm exec vue-tsc --noEmit
pnpm exec vite build
pnpm exec vitest run tests/sharedTypeCatalog.test.ts tests/typedBlockEditor.test.ts tests/viewMaterialization.test.ts
pnpm --dir vscode-unimap test
pnpm --dir vscode-unidit run compile
(cd vscode-unidit && node --test out/tests/*.test.js)
python3 packages/view-sdk/test/browser.py
python3 vscode-unimap/test/sharedTypeWebview.browser.py
python3 packages/uniengine/test/docExport.browser.py
python3 packages/uniengine/test/pagedExport.reader.py
trial=$(mktemp -d)
node scripts/workflow/typed-views.mjs --out "$trial/delivery"
python3 scripts/workflow/typed-views.browser.py "$trial/delivery"
node scripts/workflow/typed-rehearsal.mjs --out "$trial/rollback"
```

### 既有失败

根目录 `pnpm exec vitest run --maxWorkers=2` 仍以非零状态退出。独立重建的 `8bed2b7` 为 228 通过、13 失败，本次为 238 通过、13 失败。逐项比较文件名、用例全名和首条错误，失败集合一致，且本次与 `d9a3fbb` 的所有用例状态一致。[#31](https://github.com/Phenol1145/Union/commit/b74464f11b314b9b2378b1abf9f03cb24a9411a1) 调整了两条代码切片断源测试，检查保留缓存和禁止把警告当作源码。两条新断言均通过。

失败集中在 `bottomPanelConsole.test.ts`、`datasetsView.test.ts`、`mmdEditorExperience.test.ts`、`unimapGrammarAndCommands.test.ts` 和 `unimapSingleEditor.test.ts`。这些失败未计入专题通过数。
