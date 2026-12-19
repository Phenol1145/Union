# 类型与视图的能力矩阵、迁移与回退

对应 [I4 · #38](https://github.com/Phenol1145/Union/issues/38)，汇总 [#24](https://github.com/Phenol1145/Union/issues/24)–[#37](https://github.com/Phenol1145/Union/issues/37) 在旧入口与新入口上的验收。本页为 [#18](https://github.com/Phenol1145/Union/issues/18) 提供切换条件和可恢复证据。演练只使用合成工作区和新建的临时目录，不连接个人库、日常编辑器、网关凭据或运行中的数据库。

## 复验

在仓库根目录使用 Node.js 24.14 和 pnpm 11。Lean 与 Python 分页依赖是可选项，缺失时对应能力自动关闭。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter './packages/*' -r run build
node --test scripts/workflow/typed-rollback.test.mjs scripts/workflow/inspect-legacy.test.mjs
node scripts/workflow/typed-rollback.mjs capabilities
```

`capabilities` 输出本机探测结果和能力表。也可对另行准备的合成副本执行完整演练。`./drill` 须为尚不存在的目录。命令只读取 `./sample`，所有写入都在 `./drill` 内完成。

```sh
node scripts/workflow/typed-rollback.mjs rehearse ./sample ./drill
```

[演练脚本](../../scripts/workflow/typed-rollback.mjs)导出 `inventory`、`upgradeLegacy`、`restoreLegacy`、`probeToolchain`、`typedCapabilities` 和 `resolveTypedFeatures`。它沿用 [I0 的盘点与备份](legacy-inventory.md)，不另造复制逻辑。

## 能力矩阵

状态由 `typedCapabilities(probeToolchain())` 在当前宿主计算。分支验收通过且本机具备全部前置条件时为 `pass`，否则为 `closed` 并给出原因。下表的状态来自安装了 Lean 4.36.0 和分页依赖的 macOS 开发机。每条复验命令之前先构建 `packages/*`。

| 能力 | 议题 | 入口 | 插件 | 本机前置 | 状态 | 复验 |
| --- | --- | --- | --- | --- | --- | --- |
| `legacy.unimap` | #34 | 旧 | UniMap `.umt`、`.um` | 无 | pass | `node --test scripts/workflow/inspect-legacy.test.mjs scripts/workflow/typed-rollback.test.mjs` |
| `legacy.unidit` | #34 | 旧 | UniDit `.ud`、注册表 | 无 | pass | 同上 |
| `legacy.unianki` | #34 | 旧 | UniAnki `.uat` | 无 | pass | 同上 |
| `graph.revisions` | #25 | 新 | UniEngine | 无 | pass | `node --test packages/uniengine/test/typedGraph.test.ts` |
| `gateway.selection` | #26 | 新 | UniEngine | 无 | pass | `node --test packages/uniengine/test/typedSelection.test.ts` |
| `check.lean` | #27、#28 | 新 | UniDit | Lean 4.36.0 | pass | `node --test packages/type-kernel/test/check.test.ts packages/uniengine/test/construction.test.ts` |
| `unidit.abstract` | #29 | 新 | UniDit | Lean 4.36.0 | pass | `node --test packages/uniengine/test/abstract.test.ts` |
| `views.template` | #30 | 新 | presentation | 无 | pass | `node --test packages/presentation/test/renderer.test.ts scripts/workflow/typed-views.contracts.test.mjs` |
| `views.blocks` | #31 | 新 | presentation、view-sdk、UniMap | 无 | pass | `node --test packages/presentation/test/blocks.test.ts packages/view-sdk/test/typedBlocks.test.mjs` |
| `export.html`、`export.svg` | #32 | 新 | product | 无 | pass | `node --test packages/uniengine/test/docExport.test.ts` |
| `export.pdf`、`export.docx` | #33 | 新 | product | Python 分页依赖 | pass | `node --test packages/presentation/test/docx.test.ts packages/uniengine/test/pagedExport.test.ts` |
| `editor.shared` | #36 | 新 | UniMap、UniDit | 无 | pass | `pnpm --dir vscode-unimap test test/sharedTypeEditor.test.ts` |
| `workflow.pilot` | #35 | 新 | UniEngine、presentation | Lean 4.36.0 | pass | `node --test scripts/workflow/typed-views.test.mjs` |
| `workflow.roundtrip` | #37 | 新 | UniMap、UniManager | 带 #11 方法的网关 | **closed** | `node --test scripts/workflow/typed-roundtrip.test.mjs` |

`workflow.roundtrip` 只在合成的 #11 适配器上通过。常规网关没有注册 `workflowTarget`、`workflowIssueCreate` 和 `workflowStatus`，因此保持关闭。去掉 `PATH` 中的 Lean 后，`check.lean`、`unidit.abstract` 和 `workflow.pilot` 变为 `closed`，原因为 `LEAN_UNAVAILABLE`。缺少 Playwright、pypdfium2 或 python-docx 时，PDF 和 DOCX 以 `PAGED_ENGINE_UNAVAILABLE` 关闭。探测只核对版本和导入。导出时仍需读回成功才会发布，Chromium 和中文字体缺失会在导出时报错。

### 目标格式

| 目标 | 生成与读回 | 默认可见损失 | 由该格式开始生产 |
| --- | --- | --- | --- |
| HTML | 自包含文件，禁网、禁脚本可读 | 无。问答原生展开 | 未声明，`UNSUPPORTED_FORMAT` |
| SVG | 固定画布，独立读回 | `quiz.expand`，问答两面同时显示 | 未声明 |
| PDF | 分页固定，文字可选取 | `page.layout`，按内容另需 `quiz.expand`、`code.layout`、`figure.3d`、`table.structure` | 未声明 |
| DOCX | 原生表格和段落，可编辑 | `page.layout`，按内容另需 `quiz.expand`、`code.layout`、`figure.3d` | 未声明 |
| `.um` | 双向流程的独立导图 | 布局、主题、其他节点和批注不进入任务标题 | 支持，需 `workflow.roundtrip` |

损失须由用户逐项确认后才会导出，见[分页导出](paged-export.md)和[网页与矢量图](doc-export.md)。修改导出的文件不会回写图数据库。

## 功能开关

`@uni/uniengine` 导出 `TYPED_FEATURES`、`resolveTypedFeatures(requested, capabilities)` 和 `TypedFeatureError`。这一模块不依赖文件系统、SQLite、Lean 或 VS Code，浏览器端也可以导入。

- 默认全部关闭。只有被显式请求且能力表为 `pass` 的项才会打开。未知名称或非布尔值返回 `INVALID_FEATURE`。
- 宿主创建 `UniditSidecarEngine(kernels, { features })` 时传入开关。关闭 `editor.shared` 后，`editor.get()` 照常读取，`save` 与 `retry` 在写库前返回 `FEATURE_DISABLED`。旧入口 `getUmtConfig`、`getType`、`upsertType` 不受影响。
- 校验服务离线、授权收回或其他需要降级的情况下传入 `readOnly: true`。新编辑器返回 `READ_ONLY`，不写入任何内容。客户端草稿只在收到成功回执后清除，因此保留。
- 未传 `features` 的旧调用保持原有行为，`engine.features` 为 `null`。本轮没有修改任何包的版本号、发布配置或旧树的发布状态。

## 回退演练

`upgradeLegacy(root, scratch)` 在新目录模拟升级。先用 I0 备份原件，把备份还原到 `workspace/` 并核对文件摘要。确认无误后才在这个副本上启用新编辑器，新增一个类型，再写入一份升级后才有的导图。原件始终只读。

`restoreLegacy(backup, options)` 返回 `Inventory`，其中 `fileDigests` 与 I0 清单使用相同的相对路径和 SHA-256。演练依次执行以下步骤。每一步都先询问 `authorize(step)`，所有写入先进入暂存目录，验证通过后才改名发布。

1. `verify`　把 I0 备份还原到暂存目录，与清单逐项比对。
2. `preserve`　把升级后的工作区整体另存为 `rollback/preserved/`，格式与 I0 备份相同。
3. `disable`　把全部开关设为关闭。
4. `restore`　把核对过的暂存件发布为 `rollback/restored/`。
5. `reopen`　从备份另还原一份 `rollback/reopen/`，用旧入口逐个打开并确认新编辑器拒绝写入。旧入口可能生成默认文件，所以不在 `restored/` 上调用。

任一步失败都会抛出带 `code` 和 `drill.failures` 的错误，删除未完成的暂存目录。插件打开失败不影响文件还原，但结果标为 `ok: false`，并列出入口、原因和处置。报告只含计数、状态和相对路径摘要，不含正文、样式、源码或绝对路径。

### 演练记录

合成工作区包含类型注册表、样式不同的 `.umt` 变体、自定义 `.uat`、带围栏代码和未归类子节点的 `.um`，以及含歧义位置的旧图结构。

| 项目 | 升级后 | 回退后 |
| --- | --- | --- |
| 文件 | 新增 5，修改 2，删除 0。新增为一个 `.ud`、一份导图和三份编辑器备份，修改为 `.umt` 和数据库 | 与原件逐字节相同，空目录一致 |
| 语义 | 盘点报告不同，多一个类型 | 与原件相同 |
| 卡片映射 | 未变 | 未变 |
| 可用入口 | 新编辑器写入成功 | 旧版 UniMap、UniDit、UniAnki 与导图解析全部可读，新编辑器为 `closed` |
| 新增内容 | — | 保全副本可用 I0 还原到新目录，旧入口能读到新类型 |

| 注入的故障 | 结果 | 处置 |
| --- | --- | --- |
| 校验服务离线 | Lean 相关能力关闭，`check` 返回 `unavailable` 和 `KERNEL_UNAVAILABLE`，没有证据。回退照常完成 | 安装固定版本 Lean 后重新探测 |
| 死循环引用 | 包含关系成环被整批拒绝，`CONTAINMENT_CYCLE`。普通互引和旧客户端写入的环形 `CONTAINS` 边有限终止，原样留在保全副本，不进入还原件 | 在保全副本上人工核对 |
| 插件失败 | 对应入口为 `failed`，代码 `PLUGIN_FAILED` 或 `ENTRY_MISMATCH`，其他入口照常核对，`ok: false` | 保持关闭，核对插件后在新目录重跑 |
| 写入中断 | `WRITE_INTERRUPTED`，暂存目录被删除，不出现看似完整的 `restored/`。截断的备份在任何写入前以 `BACKUP_MISMATCH` 拒绝 | 保留已完成的保全副本，在新目录重跑 |
| 权限收回 | 授权收回为 `ACCESS_REVOKED`，此后不再读取。不可读文件或只读目录为 `PERMISSION_DENIED`。工作区内的符号链接为 `UNSAFE_ENTRY`，不跟随 | 恢复权限或移除链接后在新目录重跑 |

### 双向流程的版本回退

在合成的 #11 适配器上先确认一次写入，用 I0 备份目标库，再确认第二次写入。演练把目标库回退到第二次写入之前。重新检索时只有第一条任务和回执，第二个操作号为 `not_found`，目标版本恢复为第二次预览时的版本。整个过程没有调用任何新建方法。第二条任务和回执只保留在保全副本中，还原后可凭操作号读回。

若需重新提交第二个操作，先对照保全副本中的回执核对原意，再按[双向流程](typed-roundtrip.md#对账与回退)用原确认重投。禁止改用普通新建接口。真实 #11 网关尚未提供这些方法，此项只在合成环境验证。

## 工具链、许可与来源

| 组件 | 版本 | 许可 | 来源 | 用途 |
| --- | --- | --- | --- | --- |
| Node.js | 24.14.1 | MIT | [nodejs/node](https://github.com/nodejs/node/tree/v24.14.1) | 脚本、`node:sqlite` 与测试 |
| pnpm | 11.23.0 | MIT | [pnpm/pnpm](https://github.com/pnpm/pnpm/tree/v11.23.0) | 锁文件离线安装 |
| Lean | 4.36.0 | Apache-2.0 | [leanprover/lean4](https://github.com/leanprover/lean4/tree/v4.36.0) | 类型校验，宿主安装 |
| Vue | 3.5.26 | MIT | [vuejs/core](https://github.com/vuejs/core/tree/v3.5.26) | 文档树渲染 |
| jsonc-parser | 3.3.1 | MIT | [microsoft/node-jsonc-parser](https://github.com/microsoft/node-jsonc-parser/tree/v3.3.1) | 模板定位 |
| htmlparser2 | 10.1.0 | MIT | [fb55/htmlparser2](https://github.com/fb55/htmlparser2/tree/v10.1.0) | HTML 与 SVG 读回 |
| Playwright for Python | 1.63.0 | Apache-2.0 | [microsoft/playwright-python](https://github.com/microsoft/playwright-python) | PDF 生成，宿主安装 |
| pypdfium2 | 5.14.0 | BSD-3-Clause 或 Apache-2.0 | [pypdfium2-team/pypdfium2](https://github.com/pypdfium2-team/pypdfium2) | PDF 读回 |
| python-docx | 1.2.0 | MIT | [python-openxml/python-docx](https://github.com/python-openxml/python-docx) | DOCX 读回 |

完整依赖见 [pnpm-lock.yaml](../../pnpm-lock.yaml) 和 [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)。仓库不分发 Lean、Python 包、Chromium、系统字体或外部项目的源码副本。

## 可见损失

- 回退后，升级期间新增的类型、图修订、编辑器备份、新导图和新回执不在当前工作区，只在保全副本中。需要时从副本提取并在旧入口重新录入。
- 备份按内容和目录比对，不保留时间戳、扩展属性和原文件权限。
- 在旧入口重开可能生成默认文件或数据库表，这些变化只发生在 `reopen/` 副本中。
- 导出制品的损失见上方目标格式表。PDF 与 DOCX 的分页受字体和阅读器影响。

## #18 切换条件

按工作区、类型和目标逐项打开，不整体切换。每打开一项都要满足以下条件。

1. 该工作区已用 I0 盘点并生成备份，在新目录还原后通过旧入口核对，`review` 和 `irreversible` 中的项目已人工确认。
2. 本机 `typedCapabilities(probeToolchain())` 对该能力给出 `pass`。`closed` 的能力不得打开，`workflow.roundtrip` 需等真实网关提供 #11 的三个方法并重新验收。
3. 在该工作区的副本上执行 `rehearse`，得到 `ok: true`、`compare.restored` 三项全部一致、保全副本可还原。
4. 宿主只把对应项传给 `resolveTypedFeatures`，其他项保持关闭。出现校验离线、权限变化或插件错误时改用 `readOnly: true` 或关闭该项。
5. 发生问题时先停止写入，保留工作区与备份，按本页步骤在新目录演练回退。确认旧入口可读后再替换正式目录。替换正式目录不由脚本执行。

## 未覆盖的边界

- 回退演练在 Node 进程内完成，没有在真实 VS Code 宿主中切换开关，也没有覆盖 Windows。
- 演练要求数据库已正常关闭。运行中的库或存在 `-wal`、`-shm`、`-journal` 时直接拒绝。
- 双向流程的回退只用合成的 #11 适配器验证，未接入 Activepieces 或 #14、#15 的工作台插件。
- 演练期间如有其他程序写入同一工作区，结果不可信，须先停止写入。
