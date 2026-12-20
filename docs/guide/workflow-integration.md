# 类型与工作流合流验收

本轮在 `integration/typed-workflows` 上把[类型与视图架构](typed-acceptance.md)和[双向工作流](workflow-pilot.md)接在一起。验收用合成数据、临时本机账号和独立目录。日常工作区、已有插件安装和默认分支保持原样。

## 两种写入目标

| 入口 | 输入和输出 | 防止误写 |
| --- | --- | --- |
| [UniManager 任务](typed-roundtrip.md) | 选中的文本节点生成任务标题 | 授权固定项目 ID、项目键与流程。操作号、输入摘要和目标修订绑定一次确认，核对回执后再查任务 |
| [工作台笔记](workflow-pilot.md) | 从独立的 `.um` 文件选择节点写到 `notes`，保留六种基本值及来源 | 按文件摘要、节点、目标版本和操作号预览。确认时重查预览与取消状态，笔记、回执和审计在同一事务提交 |

两者可以交换独立的 `.um` 文件。工作台生成的文本导图可经正式网关生成任务，整数节点会被拒绝。反向导入内核生成的导图时，`007` 仍是三位文本。两条路径不共享写入权限。工作台使用[单个选区的兼容格式](medium-types.md)保存既有回执，转换时使用新内核的冻结表格快照与内容块编译器。引用不会自动解析。

## 写入与挂载

- [#11](https://github.com/Phenol1145/Union/issues/11) 的正式网关注册 `workflowTarget`、`workflowIssueCreate` 和 `workflowStatus`。同一操作经过三次并发、三次连续和三个新进程重投，只有一次提交。覆盖响应中断、过期版本、换输入、删除后对账、回滚和审计脱敏。[重复物化](markdown-replay.md)核对旧节点、边和索引，直接回写后拒绝过期草稿。真实 Activepieces 重启后重投仍指向 `FLOW-2`，目标版本未再次变化。跨项目读取在适配器返回 403。
- [#13](https://github.com/Phenol1145/Union/issues/13) 的 [hello-view](../../examples/hello-view/) 在仓库外独立构建两个版本。同一宿主按清单重载，筛选、选择、预览及宿主能力提示正常。重挂后只留一个订阅。卸载不影响已启动的摘要任务，加载失败可回退内置面板。覆盖 Chromium 153 的网页与桌面工作台，以及隔离的 macOS VS Code 1.151.1。离线空面板可试用独立视图，原文档打开失败时编辑和保存仍受保护。

## 真实 Activepieces 双向联调

使用社区版 0.95.0 的固定镜像和两个独立的 Webhook。新建实例中 Webhook 0.2.1 元数据返回 404。核对触发器和返回动作后，模板固定使用 Webhook 0.3.1、HTTP 0.13.8。未使用私人账户、Vault 或企业组件。编排器只接收短期任务号，脚本还核对运行状态与敏感样例字段。

- [#14](https://github.com/Phenol1145/Union/issues/14) 从 `terms` 检索并选中一个格子，转换记录包含原件指针、版本、转换器、文件摘要和损失清单。隐藏备注和邻行没有进入输出。移走源库后重读原文件，Chromium 也在断网的独立阅读器中打开原件和编辑副本。类型错误、私有列或过期选区无法交付。
- [#15](https://github.com/Phenol1145/Union/issues/15) 先取消，确认目标仍为空。编辑后只新增选中节点，重复投递仍是一条。另一份过期预览返回冲突。六种基本值分别写回并按类型查回。另从无来源指针的外来导图手动指定目标，只保存所选子节点。重启适配器后重开源库、目标库和预览登记库，七条笔记、操作号与来源版本均保持一致。取消和未确认的操作号都无法绑定到新内容。浏览器在写入后丢弃响应，刷新后凭原号重投、核对回执并查回原记录。

[无界面与浏览器脚本](../../deploy/activepieces/forms.mjs)核对至少 8 次成功摄入和 13 次成功生产运行，其中包括重投。运行次数与新增记录数分别核对。验收完成后已清理临时项目和数据卷。

## 复现

Node 24.14.1、pnpm 11.23.0、Lean 4.36.0。准备 [Docker 镜像与隔离网络](../../deploy/activepieces/README.md)、Python Playwright 及 Chromium。两个 Compose 脚本均单独创建并清理项目和卷。首次同步官方组件需要联网。保持默认子网时按顺序执行。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter './packages/*' -r run build
pnpm run build
node --test scripts/workflow/{recovery,adapter,typed-roundtrip,typed-rollback,forms-*}.test.mjs packages/uniengine/test/markdownReplay.test.ts
node deploy/activepieces/smoke.mjs
node deploy/activepieces/forms.mjs --browser
```

[独立面板复验](../../packages/view-sdk/README.md)包含构建 Webview、启动临时 VS Code 和浏览器的步骤。[双向试点](workflow-pilot.md)列出单独启动工作台、无界面运行、导出两份流程和离线阅读的方法。

## 合流回归

从暂存源码的独立副本按锁文件离线重建 21 个包，通过网页类型检查和构建。根目录 Vitest 312 项通过。以下联合回归 798 项通过，无失败、跳过或取消。另行验证 UniMap 183 项、UniDit 93 项，及共享类型编辑器的跨层保存和草稿恢复。

```sh
pnpm exec vitest run --maxWorkers=2
node --test --test-concurrency=4 \
  packages/unidataset/test/*.test.ts packages/unimap-engine/test/*.test.ts \
  packages/view-sdk/test/*.test.mjs \
  packages/uniengine/test/{kernels,productPolymorphism,irProjections,uniditTypes,uniditMedium,uniditSidecar,typedGraph,typedSelection,construction,sharedTypeEditor,typedRollout,abstract,pagedExport,docExport,gateway,gatewayServer,unidesign,unimanager,managerProfiles,markdownReplay}.test.ts \
  packages/type-kernel/test/*.test.ts packages/presentation/test/*.test.ts \
  scripts/workflow/*.test.mjs scripts/dsh-plugin-matrix.test.mjs \
  packages/dsh-plugin-*/tests/*.test.mjs packages/gateway-client/test/*.test.mjs
```

## 回退

停止新提交并按操作号核对未决结果。切勿改走普通创建接口重试。工作台可卸载外部视图并返回内置面板。关闭本机网关的 `workflow.roundtrip` 开关后，已提交的任务与回执仍保留。手动保存试验库时先停写，连同审批库和源库一起保全，恢复到独立目录核对。演示命令退出会删除本次试验卷，需保留的独立制品应提前下载。

本轮只覆盖上述写入目标与宿主。其他编辑器和专业工具的迁移由 [#16](https://github.com/Phenol1145/Union/issues/16) 和 [#17](https://github.com/Phenol1145/Union/issues/17) 跟踪，整套插件发布和回退归 [#18](https://github.com/Phenol1145/Union/issues/18)。
