# 类型与视图的能力矩阵、迁移与回退

对应 [I4 · #38](https://github.com/Phenol1145/Union/issues/38)，汇总 [#24](https://github.com/Phenol1145/Union/issues/24)–[#37](https://github.com/Phenol1145/Union/issues/37) 在旧入口与新入口上的验收。本页为 [#18](https://github.com/Phenol1145/Union/issues/18) 提供切换条件和可恢复证据。演练只使用合成工作区和新建的临时目录，不连接个人库、日常编辑器、网关凭据或运行中的数据库。

## 复验

整体验收的测试版本、各项结果及已知失败见 [#19 验收记录](typed-acceptance.md)。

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

[插件兼容清单](typed-compatibility.md)列出 18 个扩展和 #24–#38 的逐项结论。只有 UniMap 与 UniDit 在本专题中完成了[桌面共享编辑实测](shared-type-editor.md#隔离宿主实测)。引擎通过的项目仍需在对应工作台验收。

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
| `views.template` | #30 | 新 | presentation | 无 | pass | `node --test packages/presentation/test/renderer.test.ts` |
| `views.blocks` | #31 | 新 | presentation、view-sdk、UniMap | 无 | pass | `node --test packages/presentation/test/blocks.test.ts packages/view-sdk/test/typedBlocks.test.mjs` |
| `export.html`、`export.svg` | #32 | 新 | product | 无 | pass | `node --test packages/uniengine/test/docExport.test.ts` |
| `export.pdf`、`export.docx` | #33 | 新 | product | Python 分页依赖 | pass | `node --test packages/presentation/test/docx.test.ts packages/uniengine/test/pagedExport.test.ts` |
| `editor.shared` | #36 | 新 | UniMap、UniDit | 无 | pass | `pnpm --dir vscode-unimap test test/sharedTypeEditor.test.ts` |
| `workflow.pilot` | #35 | 新 | UniEngine、presentation | Lean 4.36.0 | pass | `node --test scripts/workflow/typed-views.contracts.test.mjs scripts/workflow/typed-views.test.mjs` |
| `workflow.roundtrip` | #37 | 新 | UniMap、UniManager | 带 #11 方法的网关 | 绑定通过，未绑定关闭 | `node --test scripts/workflow/typed-roundtrip.test.mjs` |

宿主把当前实例传入 `probeToolchain({ gateway })`。只有 UniManager 写入服务已挂载，且 `workflowTarget`、`workflowIssueCreate`、`workflowStatus` 与 `issueGet` 都已注册，`workflow.roundtrip` 才可显式启用。命令行不自动发现网关，未绑定时返回 `MANAGER_RECEIPTS_MISSING`。每次写入仍需要授权、预览和确认。去掉 `PATH` 中的 Lean 后，`check.lean`、`unidit.abstract` 和 `workflow.pilot` 变为 `closed`，原因为 `LEAN_UNAVAILABLE`。缺少 Playwright、pypdfium2 或 python-docx 时，PDF 和 DOCX 以 `PAGED_ENGINE_UNAVAILABLE` 关闭。探测只核对版本、导入与接口注册，不发起写入。导出时仍需读回成功才会发布，Chromium 和中文字体缺失会在导出时报错。

### 目标格式

| 目标 | 生成与读回 | 可能的可见损失 | 由该格式开始生产 |
| --- | --- | --- | --- |
| HTML | 自包含文件，禁网、禁脚本可读 | 问答原生展开。交互式三维图转为固定视角时需确认 `figure.3d` | 未声明，`UNSUPPORTED_FORMAT` |
| SVG | 固定画布，独立读回 | 问答两面同时显示。按内容确认 `quiz.expand`、`table.structure`、`code.layout`、`figure.3d` | 未声明 |
| PDF | 分页固定，文字可选取 | `page.layout`，按内容另需 `quiz.expand`、`code.layout`、`figure.3d`、`table.structure` | 未声明 |
| DOCX | 原生表格和段落，可编辑 | `page.layout`，按内容另需 `quiz.expand`、`code.layout`、`figure.3d` | 未声明 |
| `.um` | 双向流程的独立导图 | 布局、主题、其他节点和批注不进入任务标题 | 支持，需 `workflow.roundtrip` |

损失须由用户逐项确认后才会导出，见[分页导出](paged-export.md)和[网页与矢量图](doc-export.md)。修改导出的文件不会回写图数据库。

## 功能开关

`@uni/uniengine` 导出 `TYPED_FEATURES`、`resolveTypedFeatures(requested, capabilities)` 和 `TypedFeatureError`。这一模块不依赖文件系统、SQLite、Lean 或 VS Code，浏览器端也可以导入。

- 默认全部关闭。只有被显式请求且能力表为 `pass` 的项才会打开。未知名称或非布尔值返回 `INVALID_FEATURE`。
- 宿主创建 `UniditSidecarEngine(kernels, { features })` 时传入开关。关闭 `editor.shared` 后，`editor.get()` 照常读取，`save` 与 `retry` 在写库前返回 `FEATURE_DISABLED`。旧入口 `getUmtConfig`、`getType`、`upsertType` 不受影响。
- 校验服务离线、授权收回或其他需要降级的情况下传入 `readOnly: true`。新编辑器返回 `READ_ONLY`，不写入任何内容。客户端草稿只在收到成功回执后清除，因此保留。
- 未传 `features` 和 `rollout` 的旧调用保持原有行为，`engine.features` 为 `null`。本轮没有修改任何包的版本号、发布配置或旧树的发布状态。

### 在一个工作区试用一个类型

只在已验证的副本上创建 [TypedRollout](../../packages/uniengine/src/unidit/typedRollout.ts)。例如，以下代码假定 `kernels` 由受信宿主提供，`workspace` 必须与引擎报告的工作区完全相同。

```js
import { TypedRollout, UniditSidecarEngine } from '@uni/uniengine/unidit'
import { probeToolchain, resolveTypedFeatures, typedCapabilities } from './scripts/workflow/typed-rollback.mjs'

const workspace = kernels.vault.vaultRoot
const requested = { 'editor.shared': true, 'graph.revisions': true }
const rollout = new TypedRollout(workspace, resolveTypedFeatures(requested, typedCapabilities(probeToolchain())))
rollout.enable('sample', 'graph.revisions')
rollout.enable('sample', 'editor.shared')
const engine = new UniditSidecarEngine(kernels, { rollout })
```

- 只有 `sample` 同时具备两项授权，才能保存与重试。`rollout.disable('sample', 'editor.shared')` 暂停写入，读取和已落盘的草稿仍可用。重新 `enable` 后继续。`rollout.downgrade()` 清空授权并永久封存本实例。
- 带 `rollout` 的类型注册表拒绝无修订检查的旧写入，读取时也不会补建缺失的 `.umt` 或内置类型。切换库时保留原有开关，旧工作区的实例读取授权不会转给新工作区。只给 `features` 的旧宿主继续沿用前述兼容行为。关闭或降级时 RPC 返回 `FORBIDDEN`，`error.details.typedFeatureCode` 分别为 `FEATURE_DISABLED` 和 `READ_ONLY`。不得自动改走旧写入。
- 这些限制作用于显式接入的类型操作。其他路径须在使用前调用 `rollout.require(workspace, typeId, target)`。下面的深入演练在渲染、发布和交付时分别检查组件与 HTML 权限。仍需独立核准选区、目标文件和数据访问。数据库初始化和其他应用不受此开关控制。

## 回退演练

`upgradeLegacy(root, scratch)` 在新目录模拟升级。先用 I0 备份原件，把备份还原到 `workspace/` 并核对文件摘要。保存独立的 `baselineDigest`。缺少图修订或共享编辑能力会停止，已有同名标识 `rollback-note` 时也会停止。确认无误后才在这个副本上启用新编辑器，新增一个类型，再写入一份升级后才有的导图。原件始终只读。

`restoreLegacy(backup, options)` 返回 `Inventory`，其中 `fileDigests` 与 I0 清单使用相同的相对路径和 SHA-256。演练依次执行以下步骤。每一步都先询问 `authorize(step)`，所有写入先进入暂存目录，验证通过后才改名发布。

1. `verify`　把 I0 备份还原到暂存目录，与清单和升级前单独保管的摘要比对。自行提供备份描述时也应提供 `baselineDigest(original)`。只有清单时无法辨别另一份内部自洽的备份。
2. `preserve`　把升级后的工作区整体另存为 `rollback/preserved/`，格式与 I0 备份相同。
3. `disable`　把全部开关设为关闭。
4. `restore`　重新核对保全副本、基线与暂存件，通过后才把暂存件发布为 `rollback/restored/`。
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

### 深入演练

[一键演练](../../scripts/workflow/typed-rehearsal.mjs)自行创建合成库，使用实际的共享编辑会话、草稿存储、投影任务与图数据库。输出目录必须尚不存在。已完成上面的构建后，在仓库根目录执行以下命令。

```sh
node scripts/workflow/typed-rehearsal.mjs --out ./trial
node --test scripts/workflow/{typed-rollback,typed-rehearsal,typed-faults,inspect-legacy}.test.mjs \
  packages/uniengine/test/{typedRollout,sharedTypeEditor,uniditTypes,uniditSidecar,irProjections}.test.ts
```

| 阶段 | 复核内容 |
| --- | --- |
| `original/`、`baseline/`、`preflight/` | 原件只读盘点，备份还原后再从旧入口读取。发现歧义、缺失项或摘要不符就停止 |
| `staged/` | 在 `workspace/` 内修改 `sample`。故意中断 `.umt` 写入，在 `profile/` 留下较新草稿。重开后只修复原修订。把绑定此修订的实例导出至 `products/sample.html`，再关闭 HTML |
| `retained/`、`preserved/` | 整体备份并还原上述三个目录，查验第二版草稿、图上的类型修订及实例，独立读回 HTML 中的文本 `007` |
| 降级与故障 | 关闭全部授权。检查保存、重试和旧写入均被拒绝。比较目录和文件摘要，`persistentChanges` 只统计持久变化。另在子进程模拟 Lean 离线、循环引用、组件挂载失败及授权收回 |
| `rollback/`、`legacy-reader/` | 工作区回退仍用上面的 `restoreLegacy`。旧读者打开单独的副本。对照原件、恢复件及卡片映射 |
| `report.json` | 成功为 `verified`。中止时记录 `stopped` 和阶段，保留已完成的副本。只分享脱敏报告，勿上传整套目录 |

默认使用当前构建的旧接口。如需用架构改造前的引擎创建和重开同一组文件，在本地完整 Git 仓库中独立构建已核对的基线。只运行受信任的版本。

```sh
set -e
base=$(mktemp -d)
git archive 8bed2b7075bb1f5d62f0ae906dda3a688d0fc385 | tar -x -C "$base"
(cd "$base" && pnpm install --ignore-scripts --frozen-lockfile && pnpm --filter './packages/*' -r run build)
node --input-type=module - "$base" <<'JS'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runRollback } from './scripts/workflow/typed-rehearsal.mjs'
const base = process.argv[2]
const load = name => import(pathToFileURL(join(base, 'packages', name, 'dist/index.js')).href)
const legacy = { engine: await load('uniengine'), map: await load('unimap-engine') }
console.log(await runRollback({ outDir: join(base, 'trial'), legacy }))
JS
```

2026-12-19 在 macOS 独立构建 [8bed2b7](https://github.com/Phenol1145/Union/commit/8bed2b7075bb1f5d62f0ae906dda3a688d0fc385) 后实测，原有 6 个文件，试用时修改 3 个，新增 4 个。降级后开启项为 0，目录和文件摘要无变化。6 个原文件逐字节还原，旧引擎可读，卡片映射及图引用一致。投影中断时会话报告 `pending`，按原修订重试后第二版草稿仍在。校验服务离线没有登记结果，互引只读取两个获准对象，组件失败后没有提交提议，首次读取后撤权未再读取，交付前撤权未发布文件。

### 双向流程的版本回退

通过正式 #11 接口在隔离库先确认一次写入，用 I0 备份目标库，再确认第二次写入。演练把目标库回退到第二次写入之前。重新检索时只有第一条任务和回执，第二个操作号为 `not_found`，目标版本恢复为第二次预览时的版本。整个过程没有调用任何新建方法。第二条任务和回执只保留在保全副本中，还原后可凭操作号读回。

若需重新提交第二个操作，先对照保全副本中的回执核对原意，再按[双向流程](typed-roundtrip.md#对账与回退)用原确认重投。禁止改用普通新建接口。该演练使用正式接口与合成数据。

<a id="toolchain"></a>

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
2. 本机 `typedCapabilities(probeToolchain({ gateway }))` 对该能力给出 `pass`。`closed` 的能力不得打开，`workflow.roundtrip` 需绑定已挂载回执服务的本机网关。
3. 在该工作区的副本上执行 `rehearse`，得到 `ok: true`、`compare.restored` 三项全部一致、保全副本可还原。
4. 宿主只把对应项传给 `resolveTypedFeatures`，其他项保持关闭。出现校验离线、权限变化或插件错误时改用 `readOnly: true` 或关闭该项。
5. 发生问题时先停止写入，保留工作区与备份，按本页步骤在新目录演练回退。确认旧入口可读后再替换正式目录。替换正式目录不由脚本执行。

## 未覆盖的边界

- 回退演练在 Node 进程内完成。macOS 桌面实测覆盖共享会话、编辑开关和恢复草稿，未覆盖 Windows 或全套插件安装。
- 演练要求数据库已正常关闭。运行中的库或存在 `-wal`、`-shm`、`-journal` 时直接拒绝。
- 任务库回退单独验证，工作台与 Activepieces 的笔记写入流程见[双向试点](workflow-pilot.md)。
- 演练期间如有其他程序写入同一工作区，结果不可信，须先停止写入。
