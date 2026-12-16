# Union 工作流迁移计划

**目标**　用户能自行构建并挂载视图，使用同一组领域能力在后台运行摄入和生产流程。

**架构**　Activepieces 社区版独立部署，负责流程编排。Union 工作台管理前端生命周期和宿主权限。UniEngine 保留检索、转换与持久化职责。

**技术栈**　Node.js 24、pnpm 11、TypeScript、SQLite、Vue 和 Activepieces。基线为 [bf476d4](https://github.com/Phenol1145/Union/commit/bf476d439d8d8d5734cc370c4af72ae5c18a1035)。

**规范**　[三种 Form 与转换边界](../specs/2026-12-16-three-forms.md) · [GitHub 总任务](https://github.com/Phenol1145/Union/issues/1)

## 交付顺序

阶段可并行推进。每个子任务的前置条件、代码位置与验收项以 GitHub Issue 为准。

| 阶段 | 执行任务 | 可验证的结果 |
| --- | --- | --- |
| [A 数据契约](https://github.com/Phenol1145/Union/issues/2) | [#7 语义](https://github.com/Phenol1145/Union/issues/7) → [#8 样例与基线](https://github.com/Phenol1145/Union/issues/8) | 在临时集合上分别复现两个方向，独立打开制品 |
| [B 编排](https://github.com/Phenol1145/Union/issues/3) | [#9 网关](https://github.com/Phenol1145/Union/issues/9) 和 [#10 运行环境](https://github.com/Phenol1145/Union/issues/10) → [#11 重试与恢复](https://github.com/Phenol1145/Union/issues/11) | 导入流程后，无 VS Code 也能运行，重复投递可以对账 |
| [C 前端](https://github.com/Phenol1145/Union/issues/4) | [#12 清单与权限](https://github.com/Phenol1145/Union/issues/12) → [#13 独立挂载](https://github.com/Phenol1145/Union/issues/13) | 在仓库外构建示例视图，挂载、卸载、重挂都无需重建宿主 |
| [D 首批联调](https://github.com/Phenol1145/Union/issues/5) | [#14 摄入](https://github.com/Phenol1145/Union/issues/14) → [#15 生产](https://github.com/Phenol1145/Union/issues/15) | 真实 UniStorage 选择视图和 UniMap 编辑器能分别替换，生产流程不依赖历史摄入会话 |
| [E 分批迁移](https://github.com/Phenol1145/Union/issues/6) | [#16 数据和研究](https://github.com/Phenol1145/Union/issues/16) 与 [#17 专用工具](https://github.com/Phenol1145/Union/issues/17) → [#18 身份、智能体与发布](https://github.com/Phenol1145/Union/issues/18) | 18 个功能扩展和 1 个聚合包逐项验收并演练回退 |

## A 阶段的可执行验收

使用临时数据库和合成数据，无需连接现用 Vault。样例只调用现有 DB 内核、指针构造器、UniMap 模型与编解码器。样例中的两张表以及确认逻辑只用于定义预期行为，不提供生产服务。

- [x] 检查语义。集合管理和检索属于 Storage；选定信息的指针、类型或范畴化表示属于 Medium；可独立存在的制品属于 Unic。
- [x] 建立测试。检查摄入、生产、离线修改后回存和歧义输入四种场景。
- [x] 复验依赖构建与回归。使用下列命令在干净的工作区复现。

```sh
pnpm install --frozen-lockfile
pnpm --filter './packages/*' -r run build
node --test scripts/workflow/three-forms.test.mjs
node --test scripts/workflow/three-forms.test.mjs packages/unimap-engine/test/*.test.ts
```

| 文件 | 责任 |
| --- | --- |
| [three-forms.fixture.mjs](../../../scripts/workflow/three-forms.fixture.mjs) | 用 selectCell → emitMap 交付单项正文，用 selectNode → preview → confirm 明确选择与提交边界 |
| [three-forms.test.mjs](../../../scripts/workflow/three-forms.test.mjs) | 用临时源库、独立文件和可重开的目标库验证选择、保真与重放 |
| [DB 内核](../../../packages/uniengine/src/kernels/db/index.ts) | 执行参数化查询与事务 |
| [指针构造器](../../../packages/unidataset/src/pointer/constructors.ts) | 从单元格和导图节点分别建立指向特定信息的引用 |
| [UniMap 编解码](../../../packages/unimap-engine/src/codec/um.ts) | 读取、写出和重开 .um 制品 |

本次验证使用 Node 24.14.1 和 pnpm 11.23.0。18 个工作区包构建成功，4 项新测试与 261 项导图引擎测试通过。样例未覆盖真实网络重试、并发写入、大规模检索性能或图形界面交互。独立读取由现有编解码器完成，兼容阅读器的实际交互在 D 阶段验证。

## B、C 阶段的分支验收

- [x] [#9 网关](https://github.com/Phenol1145/Union/issues/9) 已用带认证的临时网关验证九个 DSH 客户端和受限适配器。工作流的读取、创建权限独立。创建前同时核对项目内部 ID 与项目键。[复验命令与协议](../../../scripts/workflow/README.md)
- [x] [#10 编排环境](https://github.com/Phenol1145/Union/issues/10) 已用独立的 Activepieces CE 0.95.0 导入合成流程。工作进程能读取 FLOW-1。访问 OTHER-1 时适配器拒绝，运行状态为 FAILED。重启后原成功记录仍存在，两种请求均已重跑。[安装、启动和回退](../../../deploy/activepieces/README.md)
- [x] [#12 视图契约](https://github.com/Phenol1145/Union/issues/12) 已在仓库外构建[示例](../../../examples/hello-view/README.md)，在 Chromium 中验证挂载、筛选、选择、权限、订阅释放和重新挂载。[开发说明与浏览器复验](../../../packages/view-sdk/README.md)

本轮构建 19 个工作区包。协议、网关、管理器、清单、模板与数据流测试合计 88 项通过。另有 2 项 MCP 专项测试通过。示例容器使用临时数据，SDK 只交付浏览器宿主能力。下一步按树并行进入 [#11 运行恢复](https://github.com/Phenol1145/Union/issues/11) 与 [#13 工作台挂载](https://github.com/Phenol1145/Union/issues/13)。在后续联调前，保留原有编辑入口。示例流程只开放读取。

## 回归与回退

发布基线的根目录 `pnpm test` 共 241 项，228 项通过，13 项失败。失败分布为 bottomPanelConsole 1、datasetsView 4、mmdEditorExperience 5、unimapGrammarAndCommands 2、unimapSingleEditor 1。比较失败用例名称及断言，避免只比较数量。实际运行需允许本地回环监听和文件监听。

本轮复跑根目录的 241 项测试，13 项失败的用例名和首条断言与发布基线一致。网关独立套件另有一项固定目录数量的旧断言已修正，现逐项检查规范分区、UniTime 和测试文件。

停用示例 Compose 环境并回到 main 即可继续原有开发，无数据库迁移。未来每批先保留原入口，在数据副本上验证读写和恢复，再决定是否切换默认入口。真实数据的迁移、旧入口移除和发布各自保留独立验收记录。
