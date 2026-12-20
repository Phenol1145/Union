# Union 工作流迁移计划

**目标**　用户能自行构建并挂载视图，使用同一组领域能力在后台运行摄入和生产流程。

**架构**　Activepieces 社区版独立部署，负责流程编排。Union 工作台管理前端生命周期和宿主权限。UniEngine 保留检索、转换与持久化职责。

**技术栈**　Node.js 24、pnpm 11、TypeScript、SQLite、Vue 和 Activepieces。基线为 [bf476d4](https://github.com/Phenol1145/Union/commit/bf476d439d8d8d5734cc370c4af72ae5c18a1035)。

**规范**　[三种 Form 与转换边界](../specs/2026-12-16-three-forms.md) · [GitHub 总任务](https://github.com/Phenol1145/Union/issues/1)

## 集成进度

[合流验收与复现](../../guide/workflow-integration.md)记录 #11、#13、#14、#15 在同一构建上的结果。以下分阶段记录保留当时的验收范围。

- [x] #16 [研究工作流](../../guide/research-workflow.md)串联数据目录、类型与键盘绑定，以及检索、批注、制卡、交付和重查。七个独立视图与七个原扩展入口分别复验。
- [x] #17 [专业工具](../../guide/professional-workflow.md)按画板与计算、计时与任务两批接入。五个原入口和独立视图均有验证，覆盖重开、取消、异常与同号重试。
- [ ] #18 依照[插件对照表](../../guide/workflow-plugins.md)继续身份、技能、智能体、UniMCP、聚合包与整套发布回退验收。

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
- [x] [#11 写入恢复](https://github.com/Phenol1145/Union/issues/11) 已验证相同操作并发重放、两个操作竞争同一预览、写入后响应中断、独立新进程读回回执和事务回滚。临时 Activepieces 实例重启后再次提交同一操作，任务编号和项目版本保持不变。[对账与重试](../../../scripts/workflow/README.md) · [Markdown 索引与草稿保护](../../guide/markdown-replay.md)
- [x] [#12 视图契约](https://github.com/Phenol1145/Union/issues/12) 已在仓库外构建[示例](../../../examples/hello-view/README.md)，在 Chromium 中验证挂载、筛选、选择、权限、订阅释放和重新挂载。[开发说明与浏览器复验](../../../packages/view-sdk/README.md)
- [x] [#13 双宿主挂载](https://github.com/Phenol1145/Union/issues/13) 已在 Chromium 153 和 VS Code 1.150.0 的独立扩展开发宿主中验证本地授权、筛选、选择、预览、卸载、重挂和故障回退。[试用与复验](../../../packages/view-sdk/README.md)

本轮构建 19 个工作区包。网关、管理器、内核、清单、模板与数据流等 136 项测试、2 项 MCP 专项测试和 69 项 VS Code 扩展测试通过。示例面板使用合成目录，卸载不会中断宿主页中的摘要计算。默认 Compose 服务只开放读取，自动复验脚本会在临时栈内额外开启合成数据写入。

下一阶段先做 [#14 摄入](https://github.com/Phenol1145/Union/issues/14)，把真实集合的选择结果交付为可离线打开的独立制品。再做 [#15 生产](https://github.com/Phenol1145/Union/issues/15)，从独立输入选择、预览并写入目标集合。

## D 阶段的本地验收

[双向工作流操作说明与复验命令](../../guide/workflow-pilot.md) · [数据层测试](../../../scripts/workflow/forms-core.test.mjs) · [编排验证](../../../deploy/activepieces/forms.mjs) · [浏览器验收](../../../scripts/workflow/forms-browser.py)

- [x] #14 从合成术语表选中一个单元格，按版本读取。在独立阅读器中导入制品。正文、类型与来源保留，未选行与备注不进入制品。转换记录单独下载。
- [x] #15 从独立制品选择节点，指定 notes 并预览。取消不新增。确认后断开响应、刷新、按原号重试，查回同一记录。拒绝过期目标，写入后读回异常整笔回滚。临时库重开仍可恢复回执。
- [x] #5 用仓库外构建的 UniStorage 选择器和 UniMap 节点编辑器验证独立加载、替换、重挂与内置回退。关闭抽屉不阻断宿主任务。Activepieces CE 0.95.0 在全新测试栈上分别执行两条流程，使用短期任务编号。
#16、#17 在此阶段之后继续迁移其他视图和专用工具。#18 保留身份、智能体、聚合包和发布回退验证。当前只验收固定的合成集合，没有切换默认入口。

Node 的工作流、网关、导图引擎、SDK 与相关回归测试共 404 项，通过 404 项。根目录 Vitest 共 262 项，通过 249 项。与上一轮相同的 13 项失败按用例名和首条断言逐项核对。浏览器、桌面前端及 VS Code Webview 构建通过。本轮未启动 VS Code 实例，扩展宿主的凭据隔离参数只做了离线检查。

## E 阶段首批本地验证

- [x] #16 用[基本值与引用](../../guide/medium-types.md)区分选中的六种值、缺失字段和未读取的指针。两条 Activepieces 流程分别运行，六种值均可导出并按原类型写回。浏览器拦住整数栏里的小数。
- [x] #16 UniDit 用声明的角色、基本类型、子块类型和数量校验一层实例。模板经 `.ud`、`.umt` 和 `.uat` 保留基本类型约束。六个独立选择可组成一份观察记录并生成独立导图。
- [x] #17 [UniDesign 无界面样例](../../guide/design-medium.md)用三个值构建画板，重新打开后导出可独立查看的 SVG。
后续的插件、独立视图和任务验收见[本机工作台](../../guide/workflow-plugins.md)。试点仅使用合成数据，现用入口保持不变。

工作流、插件、数据集、引擎及网关相关 Node 测试 505 项通过，UniDit 扩展类型测试另有 23 项通过。根目录 Vitest 通过 264 项，共 277 项。13 项失败与 D 阶段的用例名和首条断言一致。本地验证未启动 VS Code 或读取个人 Vault。

## E 阶段 VS Code 日常编辑（本地）

- [x] #16 [日常编辑](../../guide/vscode-editing.md)中的文档切换和侧栏目标按编辑器实例及路径绑定。重命名、拖动和整窗重载前逐项确认保存。Webview 只转换导入文件，宿主为结果分配独立路径。
- [x] UniMap 节点类型编辑器和 UniDit 槽位编辑保留基本值约束。区分未限制、显式空值和可省略字段。检验刷新、重试和保存期间继续编辑的行为。
- [x] 用内存宿主和隔离 Chromium 运行已构建的导图与侧栏、类型编辑页面及双向工作流样例。模拟失败、延迟回执和外部变更，验证草稿与副本。Web、VS Code Webview 和桌面前端分别构建通过。
- [x] 在隔离的 VS Code 扩展宿主中复验焦点、快捷键、关页与意外退出后重启恢复。日常配置与个人 Vault 未接入。

根目录 Vitest 301 项、UniMap 119 项、UniDit 86 项、UniData 5 项全部通过。原先 13 项基线失败包含已过期的品牌、命令、格式分流与侧栏分类预期。本轮按现有入口重写相关断言，并修复 UniData 首次读取时主库计数早于系统索引创建的竞态。上述验证均在本机完成，不改变线上议题的状态。

## E 阶段本机草稿与真实编辑器验收

macOS 上的 VS Code 1.151.0 复现了两秒自动保存前关页、强退丢失草稿的问题。新增本机恢复目录，编辑器保存成功或明确放弃后清理对应版本。重开时优先展示未保存草稿，原件不自动覆盖。切换 Vault 后阻止旧画布读写新库的同名文件。

根目录 Vitest 302 项、UniMap 142 项通过。独立 Webview 测试和 [macOS 隔离测试](../../guide/vscode-editing.md) 均通过。最后一次真实验收中，节点提交后约 63 毫秒关页、约 354 毫秒强退，重启后已提交的节点和未按 Enter 的输入都能恢复。已确认保存、明确放弃、另存副本后对应恢复文件清理。该时序仅描述这次测试，不能视为持久化时间保证。

## 回归与回退

发布基线的根目录 `pnpm test` 共 241 项，228 项通过，13 项失败。失败分布为 bottomPanelConsole 1、datasetsView 4、mmdEditorExperience 5、unimapGrammarAndCommands 2、unimapSingleEditor 1。比较失败用例名称及断言，避免只比较数量。实际运行需允许本地回环监听和文件监听。

B、C 阶段根目录测试共 244 项，231 项通过。13 项失败的用例名和首条断言与发布基线一致。网关与数据库内核的旧断言已考虑 UniTime 初始化产生的目录和文件。

本轮没有接触现用 Vault。UniManager 会在使用的数据库中添加工作流操作、审计、修订表和版本触发器。切换前先备份数据。回退时先停用流程写入与示例 Compose 环境，保留回执以便对账，再使用与备份匹配的版本。未来每批先保留原入口，在数据副本上验证读写和恢复，再决定是否切换默认入口。真实数据的迁移、旧入口移除和发布各自保留独立验收记录。
