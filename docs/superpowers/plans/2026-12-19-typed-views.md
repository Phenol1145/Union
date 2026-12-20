# Union 类型与视图实施计划

> **For agentic workers**　逐项执行时使用 `superpowers:executing-plans` 或 `superpowers:subagent-driven-development`，以勾选框跟踪单项验收。GitHub 的父子关系表示范围，前置依赖表示交付顺序。

**目标**　让用户从已有实例构造类型，在共用编辑器里获得校验反馈，并以同一份选定数据生成多种可独立使用的制品。

**架构**　GraphDB 管理身份、修订、位置与检索。Lean 进程给出构造目标与可重放的检查结果，Vue 自定义渲染器生成语义文档树。网关集中管理授权、写入与交付。

**技术栈**　Node.js 24、pnpm 11、TypeScript、SQLite、Lean 4.36.0、Vue 3。Activepieces 继续独立编排。

**规范**　[架构方案](../specs/2026-12-19-typed-views.md) · [架构议题树](https://github.com/Phenol1145/Union/issues/19) · [三种 Form](../specs/2026-12-16-three-forms.md) · [原工作流任务](2026-12-16-union-workflow.md)

**整体验收**　2026-12-19 已按 [#19 验收记录](../../guide/typed-acceptance.md)复验 15 个任务。各任务下的首次验收保留当时的范围，最新计数、补充用例和历史失败以总表为准。旧工作流的生产接入和发布单独跟踪。

## 共同约束

- 首批只使用合成输入和临时工作区。测试目录与日常编辑器、个人库、凭据隔离。版本与许可随依赖登记，仓库不放外部项目副本。
- Storage 管理集合和检索。Medium 包含已选信息及其类型或引用。Unic 以脱离原系统仍可读为准。摄入、生产分开验收。交付前逐项核对必要内容、权限与允许的损失。
- 先测试失败，再编写满足契约的实现。共享输入见[测量、选区与代码样例](../specs/typed-views/measurement.json)。新包分别在 T1、V1 中登记 `package.json`、`tsconfig.json` 和锁文件，沿用 `packages/*` 工作区。依赖方向为公共协议 → 图、校验器、视图 → 宿主。浏览器端不导入 SQLite、Lean、Node 文件系统或 VS Code。
- 以下文件名和入口是分工建议。每项只提交对应功能、测试、必要的包配置与说明。保留旧调用路径。通过验收后记录提交、复验命令、可观察结果与回退方式。既有 #1–#18 的完成情况独立跟踪。

## 开工顺序

第一批可立即并行执行 [G1](#g1) 与 [I0](#i0)。G1 交付后启动 [G2](#g2)、[G3](#g3)、[T1](#t1)、[V1](#v1)。[I1](#i1) 是第一项跨内核演示，无需等共享编辑器、分页后端或真实工作流全部完成。每个节点只等待图中的直接前置任务。

```mermaid
flowchart LR
    G1["#24 协议"] --> G2["#25 图修订"]
    G1 --> G3["#26 选区"]
    G1 --> T1["#27 Lean"]
    G1 --> V1["#30 文档树"]
    G2 --> T2["#28 交互校验"]
    G3 --> T2
    T1 --> T2
    T2 --> T3["#29 抽象类型"]
    V1 --> V2["#31 表格与源码"]
    G3 --> V2
    V1 --> V3["#32 网页与矢量图"]
    V2 --> V4["#33 PDF 与 Word"]
    V3 --> V4
    T2 --> I1["#35 首次联调"]
    V3 --> I1
    I0["#34 只读盘点"] --> I2["#36 共享编辑器"]
    T3 --> I2
    V2 --> I2
    I1 --> I3["#37 双向流程"]
    V2 --> I3
    I2 --> I4["#38 回退验收"]
    I3 --> I4
    V4 --> I4
```

## 文件与接口分工

| 领域 | 新增或扩展模块 | 允许依赖 |
| --- | --- | --- |
| G 公共结构 | `packages/unidataset/src/medium` 提供可移植值。UniEngine 的 `kernels/pointer` 提供修订索引，`gateway` 管理授权选择 | 现有 DB、Pointer 和协议解析层 |
| T 校验 | `packages/type-kernel` 定义本地进程协议、工具链与 Lean 声明。`unidit` 提供构造与抽象服务 | 冻结的值和类型环境。数据库操作只在宿主 |
| V 呈现 | `packages/presentation` 管理模板、文档树和目标适配器。`packages/view-sdk` 协商能力。`product` 发布文件 | 协议、Vue、显式提供的资源。文件写入由宿主完成 |
| I 联调 | `scripts/workflow` 保留合成演练，`vscode-unimap` 与 `vscode-unidit` 共享编辑会话 | 公开网关与适配器。旧客户端可继续独立运行 |

**接口约定**　见规范中的 `Pin`、`MediumSelection`、`Snapshot`、`Medium`、`Field`。`Use` 返回拥有者修订、位置、角色和顺序。`Scope` 包含授权操作、资源范围和权限代次。`CheckRequest` 含快照、预期类型、请求号与工具链清单。`CheckResult` 含状态、诊断和证据，`CheckReply` 为请求上下文与结果的配对。`Receipt` 记录提交结果和版本。`Proposal` 含参数、差异和反例。`Block` 为表格或代码块，`BlockInput` 为带来源的选中块。`ViewSpec` 和 `DocNode` 见规范第 5 节，`Target` 限 html、svg、pdf、docx，`Artifact` 含制品、资源和损失清单。

**测试夹具**　测试从共享向量构造 M1、旧版 M2、越界 M3 和其他晶体 M4。迁移测试单独建立只读清单 `Inventory`、备份 `Backup` 和隔离副本。`PilotReport` 返回命中、接受、诊断、反查和重开结果。`ConfirmedWrite` 带目标、操作号、版本、载荷摘要和授权。`WriteReport` 含新增记录数、冲突和回执。各节断言是待编写测试中的关键行，目标文件随该任务新增。所有拒绝用例从外部输入进入校验边界，测试夹具不预先把错误数据标为合法值。

## 基线复验

在本专题分支的干净副本中执行下列命令。预期各项通过。记录依赖和失败项，避免把已有失败计作新功能回归。

```sh
pnpm install --frozen-lockfile
pnpm --filter './packages/*' -r run build
node --test scripts/workflow/three-forms.test.mjs
node --test packages/uniengine/test/kernels.test.ts packages/uniengine/test/productPolymorphism.test.ts
pnpm --filter @uni/view-sdk test
```

**开工记录**　Node.js 24.14.1、pnpm 11.23.0，锁文件离线安装并禁用安装脚本。19 个工作区包构建成功。公开基线网关会生成四个 UniTime 示例，原冒烟测试预期同步一个文件却收到五个。[db55e60](https://github.com/Phenol1145/Union/commit/db55e6057bfd974455f878fb9c633c115e5117ab) 仅在该测试中排除预置示例目录。随后四组测试共 22 项通过，含临时本地 RPC 网关。这里记录的是既有功能基线，新专题的验收另计。

以下任务的测试命令在对应测试文件建立后运行。引用编译产物的测试先重建相关包。新模块尚未导出时，先确认失败出在预期接口或行为。环境缺失或工具链故障需单独处理。

## G · 在 GraphDB 中管理可复用对象、字段位置和不可变修订　[#20](https://github.com/Phenol1145/Union/issues/20)

把可检索的公共结构库建在现有 DbKernel 与 PointerKernel 上。为图查询、类型检查和组件绑定提供相同的对象、版本与范围。

<a id="g1"></a>

### G1 · 固定类型化 Medium 协议和跨内核合成样例　[#24](https://github.com/Phenol1145/Union/issues/24)

**分支验收**　协议与样例共 19 项测试通过，见[读取与复验指南](../../guide/typed-medium.md)。

确定可序列化的值、引用、局部草稿、来源修订与诊断。给图、Lean 和 Vue 提供同一份可离线使用的测试输入。

**文件**　新增 `packages/unidataset/src/medium/index.ts`，接入 `packages/unidataset/src/index.ts`，新增 `scripts/workflow/typed-views.fixture.mjs`。新增测试 `packages/unidataset/test/typedMedium.test.ts`。

- [x] 准备样例并加入以下关键断言。

```ts
const medium = readMedium({ v: 1, kind: "value", type: "text", value: "007" })
assert.equal(medium.kind, "value")
assert.equal(medium.value, "007")
```

- [x] 执行 `node --test packages/unidataset/test/typedMedium.test.ts`，确认当前路径无法满足上述断言。
- [x] 先实现 `readMedium(input: unknown): Medium`，按 kind 和 type 分派并逐项校验。导出独立的 kind=ref 与 kind=hole 分支，引用解析后另建值。用同一批 JSON 向量固定三端输入。
- [x] 重建改动的包后重跑同一命令，核对以下结果。

  - 文本、整数、有限实数、布尔、日历日期、显式空值分别往返。区分 0、false、空串、"007"、缺项、未填和 null。
  - 拒绝无效日期、非有限数、不安全整数、未知协议、同时携带值与活动引用的歧义输入。
  - 晶体 7 的第 2 版、−45°、旧版和越界候选形成共享样例。新增向量覆盖同值不同对象、重复角色、表格、源码尾换行和隐藏列哨兵。

- [x] 运行相关基线回归并独立提交，提交信息引用 #24。在议题记录证据、失败边界与回退办法。

<a id="g2"></a>

### G2 · 为图对象增加不可变修订、字段节点与反向依赖　[#25](https://github.com/Phenol1145/Union/issues/25)

**前置**　[G1](#g1) [#24](https://github.com/Phenol1145/Union/issues/24)

**分支验收**　11 项图存储测试通过，覆盖修订重开、反查、冲突和回滚。见[使用指南](../../guide/typed-graph.md)。

允许一份结构在不同位置重复使用同一对象，并准确回答哪些位置会受升级影响。

**文件**　新增 `packages/uniengine/src/kernels/pointer/typedGraph.ts`，接入 `packages/uniengine/src/kernels/pointer/index.ts`，接入 `packages/uniengine/src/kernels/db/index.ts`。新增测试 `packages/uniengine/test/typedGraph.test.ts`。

- [x] 准备样例并加入以下关键断言。

```ts
assert.deepEqual(usesOf(m1).map(x => x.role).sort(), ["current","reference"])
```

- [x] 执行 `node --test packages/uniengine/test/typedGraph.test.ts`，确认当前路径无法满足上述断言。
- [x] 给每次出现建立独立的字段节点。把 ownerRev → occurrence → targetRev 作为两段查询。实现 `usesOf(ref: Pin): Use[]`，提交前比对预期头修订，复验重开与回滚。
- [x] 重建改动的包后重跑同一命令，核对以下结果。

  - 同一父记录的 reference 和 current 指向同一修订，保存重开后能反查两个位置。只替换一处不改变另一处和旧版。
  - 重复角色按位置 ID 和顺序区分。结构包含环被拒绝，普通互引可遍历并有限终止。
  - 校验完成时以短事务复核依赖版本。并发过期、别名重绑、同值不同 ID 和事务失败均不得覆盖历史。

- [x] 运行相关基线回归并独立提交，提交信息引用 #25。在议题记录证据、失败边界与回退办法。

<a id="g3"></a>

### G3 · 严格解析授权选区并冻结最小快照　[#26](https://github.com/Phenol1145/Union/issues/26)

**前置**　[G1](#g1) [#24](https://github.com/Phenol1145/Union/issues/24)

**分支验收**　17 项严格选择测试通过，覆盖权限复核、撤权、断源和外来制品。见[使用指南](../../guide/typed-selection.md)。

将 Vault 或 DB 检索中的明确选择解析为可验证输入，防止未知片段退回整份资料。

**文件**　接入 `packages/unidataset/src/protocol/fragments.ts`，接入 `packages/unidataset/src/protocol/resolver.ts`，接入 `packages/unidataset/src/pointer/resolve.ts`，新增 `packages/uniengine/src/gateway/typedSelection.ts`。新增测试 `packages/uniengine/test/typedSelection.test.ts`。

- [x] 准备样例并加入以下关键断言。

```ts
assert.throws(() => freezeSelection({target: sourcePin, selection: badSlice}, scope), {code:"UNSUPPORTED_RANGE"})
```

- [x] 执行 `node --test packages/uniengine/test/typedSelection.test.ts`，确认当前路径无法满足上述断言。
- [x] 实现 `freezeSelection(source: Source, access: Scope): Snapshot`。在读取前核准对象所在的工作区、具体修订、授权与范围，再读取选区并比较实际返回的 ID 集合、顺序和版本。对旧解析器的宽松回退加独立回归。
- [x] 重建改动的包后重跑同一命令，核对以下结果。

  - 命中指定的行列 ID 和顺序，重复表头不串列。相邻单元格、隐藏字段与路径哨兵不进入快照、错误或日志。
  - 未知 #slice、越界范围、断源和选择后撤权分别返回明确诊断，均不向下游发送值。
  - 区分活引用与冻结副本，刷新必须显式重选版本。生产允许无历史来源的外来制品。

- [x] 运行相关基线回归并独立提交，提交信息引用 #26。在议题记录证据、失败边界与回退办法。

## T · 让 Lean 检查实例、指导构造并从已有结构提取模板　[#21](https://github.com/Phenol1145/Union/issues/21)

用户既可以按目标逐项构造，也可以从已有实例开始。Lean 校验类型、约束和依赖，图查询提供可选对象，用户确认可推广的业务规则。

<a id="t1"></a>

### T1 · 建立可复现的 Lean 4 校验服务与结构化目标协议　[#27](https://github.com/Phenol1145/Union/issues/27)

**前置**　[G1](#g1) [#24](https://github.com/Phenol1145/Union/issues/24)

**分支验收**　12 项校验服务测试通过，使用 Lean 4.36.0 复验构造、依赖、拒绝路径和进程故障。见[使用指南](../../guide/type-kernel.md)。

让必填字段产生可定位的目标，区分数据项、命题约束和可复用证据。独立运行 Lean 4，在服务不可用时允许保存草稿。

**文件**　新增 `packages/type-kernel/lean-toolchain`，新增 `packages/type-kernel/Union/Check.lean`，新增 `packages/type-kernel/src/check.ts`。新增测试 `packages/type-kernel/test/check.test.ts`。

- [x] 准备样例并加入以下关键断言。

```ts
assert.equal((await check(oldCrystal)).diagnostics[0].code,"TYPE_MISMATCH")
```

- [x] 执行 `node --test packages/type-kernel/test/check.test.ts`，确认当前路径无法满足上述断言。
- [x] 实现 `check(input: CheckRequest): Promise<CheckResult>`。固定 Lean 4.36.0，用 Torsion c 的整数百分之一度与有界证明开始。子进程限时并独立核对声明依赖和目标，不执行源数据。
- [x] 重建改动的包后重跑同一命令，核对以下结果。

  - 同版本 −45° 通过，旧版、181°、错型和缺项产生可区分的结构化结果，目标包含字段路径和期望类型。
  - 拒绝 sorryAx、未批准公理、未完成目标和任意导入。旧版 UniDit 的 sorry 收纳内容保持原文。
  - 使用同一输入可复验工具链、模块和策略摘要。超时、取消、进程异常均不能形成有效校验记录。

- [x] 运行相关基线回归并独立提交，提交信息引用 #27。在议题记录证据、失败边界与回退办法。

<a id="t2"></a>

### T2 · 按目标检索实例并安全登记验证结果　[#28](https://github.com/Phenol1145/Union/issues/28)

**前置**　[G2](#g2) [#25](https://github.com/Phenol1145/Union/issues/25)、[G3](#g3) [#26](https://github.com/Phenol1145/Union/issues/26)、[T1](#t1) [#27](https://github.com/Phenol1145/Union/issues/27)

**分支验收**　23 项定向测试通过，覆盖候选可见性、真实 Lean 检查、迟到回执、证据重放和按位置升级。见[使用指南](../../guide/typed-construction.md)。

从待填目标列出候选、匹配原因和可操作的失败说明。按角色、授权、修订和期望类型过滤，再由 Lean 逐项复核。

**文件**　新增 `packages/uniengine/src/unidit/construction.ts`，新增 `packages/uniengine/src/gateway/typedConstruction.ts`。新增测试 `packages/uniengine/test/construction.test.ts`。

- [x] 准备样例并加入以下关键断言。

```ts
assert.equal((await registerChecked(staleReply)).code,"STALE_INPUT")
```

- [x] 执行 `node --test packages/uniengine/test/construction.test.ts`，确认当前路径无法满足上述断言。
- [x] 实现 `registerChecked(reply: CheckReply): Promise<Receipt>`。先在工作进程构造候选并校验，再在同步事务中比较保存的依赖清单、请求号、访问代次、草稿版本和预期头修订。
- [x] 重建改动的包后重跑同一命令，核对以下结果。

  - 同标签不同版本、同值不同身份各自可区分。越权对象连候选名称都不可见，错型项可定位到字段。
  - 在 Lean 返回前修改依赖、切换草稿、重绑使用中的别名或撤权，均不能给新修订写入通过状态。
  - 验证通过的实例可以复用两次，证据可按冻结输入重放。只升级选中的引用并显示受影响位置。

- [x] 运行相关基线回归并独立提交，提交信息引用 #28。在议题记录证据、失败边界与回退办法。

<a id="t3"></a>

### T3 · 从实例提取可复用的类型和参数化构造方法　[#29](https://github.com/Phenol1145/Union/issues/29)

**前置**　[T2](#t2) [#28](https://github.com/Phenol1145/Union/issues/28)

**分支验收**　首次 22 项，整体验收增测还原后重新授权、重放证据与复用构造方法，23 项通过。用授权样例对齐角色、区分缺项与空值，重放正反例后登记定义和构造方法，第三条观测复用成功。见[使用指南](../../guide/typed-abstraction.md)。

允许从一条或多条具体记录开始，将共同角色与可变参数提取为可编辑建议。让已有实例成为定义类型的参考。

**文件**　新增 `packages/uniengine/src/unidit/abstract.ts`，接入 `packages/uniengine/src/unidit/typeRegistry.ts`。新增测试 `packages/uniengine/test/abstract.test.ts`。

- [x] 准备样例并加入以下关键断言。

```ts
assert.equal(proposeType([m1,m2]).parameters.includes("crystal"),true)
```

- [x] 执行 `node --test packages/uniengine/test/abstract.test.ts`，确认当前路径无法满足上述断言。
- [x] 实现 `proposeType(examples: Snapshot[]): Proposal`。按稳定角色对齐样本并保留依赖，返回差异和需人确认的参数。确认时使用 T2 登记新定义，再回放三条样本。
- [x] 重建改动的包后重跑同一命令，核对以下结果。

  - 比较两条观测后列出固定字段、参数和依赖，能把晶体修订提为参数并保留测量对修订的依赖。
  - 预览、拒绝或取消时数据库零新增。确认后生成独立修订并用原样例和反例重新检查。
  - 第三条实例可复用构造方法，原实例与其他视图不被改写。

- [x] 运行相关基线回归并独立提交，提交信息引用 #29。在议题记录证据、失败边界与回退办法。

## V · 用 Vue 组合类型化视图，生成自足的 Unic 制品　[#22](https://github.com/Phenol1145/Union/issues/22)

把组件输入、内容插槽、主题与输出格式分开。预览和导出消费同一份有结构的文档树。

<a id="v1"></a>

### V1 · 定义类型化组件契约并用 Vue 生成通用文档树　[#30](https://github.com/Phenol1145/Union/issues/30)

**前置**　[G1](#g1) [#24](https://github.com/Phenol1145/Union/issues/24)

**分支验收**　9 项渲染测试通过，浏览器构建通过。另有 1 项跨包验收从 SQLite 重开一直核对到 Vue 有向角节点，见 [联测](../../../scripts/workflow/typed-views.contracts.test.mjs)。见[使用指南](../../guide/presentation.md)。

用 Vue 3 的 props、具名插槽、事件和自定义渲染器实现可组合视图。可视化编辑与受限文本语法共享同一份表示。

**文件**　新增 `packages/presentation/src/contracts.ts`，新增 `packages/presentation/src/renderer.ts`，新增 `packages/presentation/src/template.ts`。新增测试 `packages/presentation/test/renderer.test.ts`。

- [x] 准备样例并加入以下关键断言。

```ts
assert.deepEqual(renderDoc(quiz, m1).children.map(n => n.kind),["question","answer"])
```

- [x] 执行 `node --test packages/presentation/test/renderer.test.ts`，确认当前路径无法满足上述断言。
- [x] 实现 `renderDoc(view: ViewSpec, input: Snapshot): DocNode`。用 createRenderer 组装命名节点，显式归一化文本和插槽。移除运行时对象后冻结结构树，独立应用主题。
- [x] 重建改动的包后重跑同一命令，核对以下结果。

  - 在 Node 无 DOM 环境生成问答卡和报告。两个视图使用相同数据，切换主题不改变语义树和历史快照。
  - 不兼容的 props、插槽、未知组件和任意脚本被定位并拒绝。视觉编辑与文本解析往返保持字段绑定。
  - 导出的文档树可序列化，不含 DOM、事件闭包和宿主资源句柄。缺少静态替代时给出诊断。

- [x] 运行相关基线回归并独立提交，提交信息引用 #30。在议题记录证据、失败边界与回退办法。

<a id="v2"></a>

### V2 · 将表格与代码块接入组件注册、编译与独立挂载　[#31](https://github.com/Phenol1145/Union/issues/31)

**前置**　[V1](#v1) [#30](https://github.com/Phenol1145/Union/issues/30)、[G3](#g3) [#26](https://github.com/Phenol1145/Union/issues/26)

**分支验收**　内容块编译、编辑器及 SDK v2 验收通过。隔离 Chromium 复验了独立构建、会话撤销和重挂，旧版示例继续可用。见[使用指南](../../guide/typed-blocks.md)。

从自由表、关联表、直接源码、围栏和代码切片得到类型化内容块。按声明选择视图，供导图、卡片和文档复用。

**文件**　新增 `packages/presentation/src/blocks.ts`，接入 `packages/view-sdk/src/contracts.ts`，接入 `packages/view-sdk/src/frame.ts`，接入 `src/components/editor/CodeBlockView.vue`。新增测试 `packages/view-sdk/test/typedBlocks.test.mjs`。

- [x] 准备样例并加入以下关键断言。

```ts
assert.equal(compileBlock(sourceWithBlankLine).source,sourceWithBlankLine.source)
```

- [x] 执行 `node --test packages/view-sdk/test/typedBlocks.test.mjs`，确认当前路径无法满足上述断言。
- [x] 实现 `compileBlock(input: BlockInput): Block`。先识别来源并保留原值，再让注册表按输入和目标匹配。v2 适配器核对会话、能力和版本，卸载后丢弃旧事件。
- [x] 重建改动的包后重跑同一命令，核对以下结果。

  - 保留重复表头、行列 ID、顺序、文本 "007" 和数值 0。源码保留语言、缩进、空行、原始换行及尾换行，标题和正文分开。
  - 未知围栏保留原文，注册冲突提示选择。高亮、预览和导出不运行源码，也不因断源用占位文本替代内容。
  - 独立构建后可挂载、撤权、卸载与重挂。拒绝越权事件、旧会话回调和跨文档写入，v1 示例继续可用。

- [x] 运行相关基线回归并独立提交，提交信息引用 #31。在议题记录证据、失败边界与回退办法。

<a id="v3"></a>

### V3 · 按文档树导出可断源重开的 HTML 和 SVG　[#32](https://github.com/Phenol1145/Union/issues/32)

**前置**　[V1](#v1) [#30](https://github.com/Phenol1145/Union/issues/30)

**分支验收**　首次 21 项，补测 SVG 暂存件损坏与撤权后共 22 项通过。移走源目录并退出宿主后，Chromium 在禁网、禁脚本的环境下独立重开 HTML 和 SVG。见[使用指南](../../guide/doc-export.md)。

实现首批 Unic 后端。用真实表格、代码、问答和角度图交付独立文件，明确每种格式保留的语义、外观和交互。

**文件**　新增 `packages/uniengine/src/product/docExport.ts`，接入 `packages/uniengine/src/design/svgEngine.ts`，接入 `packages/uniengine/src/product/index.ts`。新增测试 `packages/uniengine/test/docExport.test.ts`。

- [x] 准备样例并加入以下关键断言。

```ts
assert.equal(reopenOffline(bake(quizDoc,"html")).answer,"−45.00°")
```

- [x] 执行 `node --test packages/uniengine/test/docExport.test.ts`，确认当前路径无法满足上述断言。
- [x] 实现 `bake(doc: DocNode, target: Target): Artifact`。先枚举资源并检查能力，再写临时文件并独立重开。验证成功才发布，报告损失与依赖。
- [x] 重建改动的包后重跑同一命令，核对以下结果。

  - 移走原库、关闭宿主并断网，在独立阅读器重开。HTML 有真实表格、预格式源码和可展开答案，静态 SVG 显示所需的问答或图文。
  - 拒绝必需资源缺失、未解析指针和不支持的必需交互。经确认降级的功能逐项写入损失清单。
  - 无私有路径、隐藏字段、内部锚点、远程依赖和活动源码。失败时保留上次成功文件。

- [x] 运行相关基线回归并独立提交，提交信息引用 #32。在议题记录证据、失败边界与回退办法。

<a id="v4"></a>

### V4 · 增加 PDF 和 Word 后端并验证分页与编辑保真　[#33](https://github.com/Phenol1145/Union/issues/33)

**前置**　[V3](#v3) [#32](https://github.com/Phenol1145/Union/issues/32)、[V2](#v2) [#31](https://github.com/Phenol1145/Union/issues/31)

**分支验收**　首次 10 项分页导出和 6 项 Word 目标测试通过。补充断源重开和 PDF 暂存件损坏后共 18 项通过。独立阅读器核对中文、重复表头、长代码、静态投影和可编辑性。见[使用指南](../../guide/paged-export.md)。

同一文档树分别生成分页 PDF 和可编辑 DOCX。建立逐格式能力矩阵和读回检查。

**文件**　新增 `packages/presentation/src/targets/pdf.ts`，新增 `packages/presentation/src/targets/docx.ts`，接入 `packages/uniengine/src/product/docExport.ts`。新增测试 `packages/uniengine/test/pagedExport.test.ts`。

- [x] 准备样例并加入以下关键断言。

```ts
assert.deepEqual(openDocx(bake(report,"docx")).tables[0].dataRows[0].cells.map(c => c.text), ["0","007"])
```

- [x] 执行 `node --test packages/uniengine/test/pagedExport.test.ts`，确认当前路径无法满足上述断言。
- [x] 为 bake 增加 pdf 和 docx 分派。按选择的 k2、k1 顺序检查首条数据行，单独核对表头。保留原生文本、表格和内嵌资源。使用独立解析器检查结构，渲染窄页、长行和跨页样例并保存差异记录。
- [x] 重建改动的包后重跑同一命令，核对以下结果。

  - PDF 重开核对分页、可读中文、重复表头、无裁切和有向角度符号。打印问答同时显示问题和答案。
  - DOCX 中段落与表格可编辑、图片随包保存，独立读取器能解析文本、单位与行列顺序。
  - 三维转静态、交互丢失和版式变化分别列明。没有可接受替代时中止，未宣称可无损反推图对象。

- [x] 运行相关基线回归并独立提交，提交信息引用 #33。在议题记录证据、失败边界与回退办法。

## I · 联调插件、统一类型编辑器并演练双向迁移　[#23](https://github.com/Phenol1145/Union/issues/23)

从一条合成测量开始，在导图、卡片和文档间复用同一实例。让日常编辑、旧文件兼容和双向工作流都有单独的验收记录。

<a id="i0"></a>

### I0 · 只读盘点旧格式并验证备份还原　[#34](https://github.com/Phenol1145/Union/issues/34)

**分支验收**　14 项盘点与备份还原测试通过，见[兼容矩阵和恢复说明](../../guide/legacy-inventory.md)。

在合成副本建立迁移前基线，明确何处存储语义、样式和插件专有设置。记录歧义与需要人工选择的差异。

**文件**　新增 `scripts/workflow/inspect-legacy.mjs` 和 `scripts/workflow/inspect-legacy-copy.mjs`，读取投影常量。仅在还原件上通过旧入口复验。新增测试 `scripts/workflow/inspect-legacy.test.mjs`。

- [x] 准备样例并加入以下关键断言。

```ts
const beforeInspection = await listBytes(copy)
await inspectLegacy(copy)
assert.deepEqual(await listBytes(copy),beforeInspection)
```

- [x] 执行 `node --test scripts/workflow/inspect-legacy.test.mjs`，确认当前路径无法满足上述断言。
- [x] 先制作带损坏 .umt、空目录和自定义 .uat 的副本。实现 `inspectLegacy(root: string): Promise<Inventory>`，仅读取原始文件和数据库只读副本，调用后核对清单及还原结果。
- [x] 重建改动的包后重跑同一命令，核对以下结果。

  - 输入缺失、损坏、合法空配置和自定义模板时，盘点前后的文件字节、目录清单与数据库记录不变。
  - 保留旧角色、数量别名、卡片字段映射、样式、围栏原文和未归类子节点。已丢失的位置标记为待核对，不猜测恢复。
  - 备份恢复到独立目录后比对原件并用旧入口重开。报告使用合成标识，缺项与不可逆变化分列。

- [x] 运行相关基线回归并独立提交，提交信息引用 #34。在议题记录证据、失败边界与回退办法。

<a id="i1"></a>

### I1 · 首轮联调 · 同一条二面角记录生成报告与问答卡　[#35](https://github.com/Phenol1145/Union/issues/35)

**前置**　[T2](#t2) [#28](https://github.com/Phenol1145/Union/issues/28)、[V3](#v3) [#32](https://github.com/Phenol1145/Union/issues/32)

**分支验收**　6 项联调测试通过。关闭宿主并移走源库后，禁网、禁脚本的 Chromium 读回报告和问答卡的四份文件。见[使用指南](../../guide/typed-views-demo.md)。

让 GraphDB 提供候选、Lean 完成目标、Vue 生成两份视图。验证同一对象复用、错误反馈与断源重开，作为第一项可演示成果。

**文件**　新增 `scripts/workflow/typed-views.mjs`，接入 `scripts/workflow/typed-views.fixture.mjs`，接入 `packages/uniengine/src/chem/geometry.ts`。新增测试 `scripts/workflow/typed-views.test.mjs`。

- [x] 准备样例并加入以下关键断言。

```ts
assert.deepEqual((await runPilot()).accepted,["M1"])
```

- [x] 执行 `node --test scripts/workflow/typed-views.test.mjs`，确认当前路径无法满足上述断言。
- [x] 实现 `runPilot(): Promise<PilotReport>`，串联 G2/G3、T2 和 V3。分别检查图身份和语义值，清理临时源库后用独立读取器断言制品内容。
- [x] 重建改动的包后重跑同一命令，核对以下结果。

  - 按晶体 7 查询只返回获准候选。第 1 版与 181° 被区分拒绝，缺项产生目标，第 2 版 −45° 可填入。
  - 报告和卡片共享同一固定修订且可反查两处，切换主题、升级一处或重命名别名不改旧制品。
  - 关闭 SQLite、Lean 进程和宿主后，HTML 与 SVG 均可读出约定值、单位和顺序。提供一条可重复的无界面命令。

- [x] 运行相关基线回归并独立提交，提交信息引用 #35。在议题记录证据、失败边界与回退办法。

<a id="i2"></a>

### I2 · 合并 UniMap 与 UniDit 的类型编辑入口和保存反馈　[#36](https://github.com/Phenol1145/Union/issues/36)

**前置**　[I0](#i0) [#34](https://github.com/Phenol1145/Union/issues/34)、[T3](#t3) [#29](https://github.com/Phenol1145/Union/issues/29)、[V2](#v2) [#31](https://github.com/Phenol1145/Union/issues/31)

**分支验收**　两条命令共用同一目录与按类型隔离的草稿。隔离的 VS Code 脚本覆盖字段诊断、实例检索、模板提取、文件修复重试、停写、强退恢复和成功后清理。焦点、快捷键和并发冲突另有交互与引擎测试。见[使用指南](../../guide/shared-type-editor.md)。

让两个命令打开同一份类型目录、窗口与草稿。按当前目标推荐类型、实例和可兼容组件，不向用户强制划分基本类型和结构类型。

**文件**　接入 `vscode-unimap/src/nodeTypesEditor.ts`，接入 `vscode-unidit/src/extension.ts`，接入 `src/services/typeCatalog.ts`，接入 `packages/uniengine/src/unidit/index.ts`。新增测试 `vscode-unimap/test/sharedTypeEditor.test.ts`。

- [x] 准备样例并加入以下关键断言。

```ts
expect(await openFromMap(typeId)).toBe(await openFromDit(typeId))
```

- [x] 执行 `pnpm --dir vscode-unimap test test/sharedTypeEditor.test.ts`，确认当前路径无法满足上述断言。
- [x] 实现共享会话键和版本化保存请求。两条命令委托同一窗口服务。按草稿版本接收回执，保存语义后通过可重试投影更新文件，隔离宿主实测故障恢复。
- [x] 重建改动的包后重跑同一命令，核对以下结果。

  - 从两个入口连续打开同一类型只有一个草稿。切换文档、侧栏、快捷键和焦点不串写，实时显示字段诊断与候选理由。
  - 改名、确认提取模板和选择组件均保留已有样式与卡片映射。强退可恢复，收到成功回执后清除对应草稿。
  - 模拟 DB 成功但文件投影失败，明确提示待修复并可幂等重试。并发编辑不静默覆盖，旧文件可回退。

- [x] 运行相关基线回归并独立提交，提交信息引用 #36。在议题记录证据、失败边界与回退办法。

<a id="i3"></a>

### I3 · 接入双向工作流并验证生产回写与重试　[#37](https://github.com/Phenol1145/Union/issues/37)

**前置**　[I1](#i1) [#35](https://github.com/Phenol1145/Union/issues/35)、[V2](#v2) [#31](https://github.com/Phenol1145/Union/issues/31)

**分支验收**　10 项双向工作流测试通过，使用独立进程读回回执与生成的任务。另在临时库中通过 2 项旧接口直连测试。公开回归使用合成的 #11 方法。见[使用指南](../../guide/typed-roundtrip.md)。

在 #9–#11、#14、#15 的流程边界验证类型化快照与独立制品。支持从无摄入历史的外来文件开始生产。

**文件**　新增 `scripts/workflow/typed-roundtrip.mjs`，接入 `packages/uniengine/src/gateway/typedConstruction.ts`，接入 `scripts/workflow/README.md`。新增测试 `scripts/workflow/typed-roundtrip.test.mjs`。

- [x] 准备样例并加入以下关键断言。

```ts
assert.equal((await deliverTwice(sameOperation)).newRecords,1)
```

- [x] 执行 `node --test scripts/workflow/typed-roundtrip.test.mjs`，确认当前路径无法满足上述断言。
- [x] 在合成 #11 接口上按目标修订、操作 ID 与载荷摘要复验重复投递和回执，记录重启后重新检索的结果。真实网关与工作台接入仍由 #11、#14、#15 跟踪。
- [x] 重建改动的包后重跑同一命令，核对以下结果。

  - 检索选区 → Medium → 独立制品与外来制品 → 新选择 → 目标集合分别可复验。未知来源不会被猜成原对象。
  - 预览列出差异、损失和目标修订，取消零写入。相同操作重投仅写一次，异载荷复用操作号或并发冲突均拒绝。
  - 在 #11、#14、#15 的真实路径可用后完成无 VS Code 运行、重启对账和重新检索。HTTP 成功但业务失败时不得报告完成。

- [x] 运行相关基线回归并独立提交，提交信息引用 #37。在议题记录证据、失败边界与回退办法。

<a id="i4"></a>

### I4 · 核对能力矩阵、兼容迁移和逐项回退　[#38](https://github.com/Phenol1145/Union/issues/38)

**前置**　[I2](#i2) [#36](https://github.com/Phenol1145/Union/issues/36)、[I3](#i3) [#37](https://github.com/Phenol1145/Union/issues/37)、[V4](#v4) [#33](https://github.com/Phenol1145/Union/issues/33)

**分支验收**　在 I0 还原的副本上启用新写入后回退，文件与原件逐字节相同，旧入口可读，新增内容另有保全副本。首次 9 项回退测试通过，整体验收合并深入演练、故障与开关测试后共 32 项，覆盖校验离线、循环引用、插件失败、写入中断、权限收回和合成 #11 目标的版本回退。双向流程因真实网关缺少 #11 方法保持关闭。见[能力矩阵与回退说明](../../guide/typed-views.md)。
汇总图、校验器、组件和制品在旧入口与新入口上的验收。给 #18 提供明确的切换条件和可恢复证据。

**文件**　新增 `docs/guide/typed-views.md`，新增 `scripts/workflow/typed-rollback.mjs`，接入 `packages/uniengine/src/unidit/index.ts`。新增测试 `scripts/workflow/typed-rollback.test.mjs`。

- [x] 准备样例并加入以下关键断言。

```ts
assert.deepEqual((await restoreLegacy(backup)).fileDigests,original.fileDigests)
```

- [x] 执行 `node --test scripts/workflow/typed-rollback.test.mjs`，确认当前路径无法满足上述断言。
- [x] 实现 `restoreLegacy(backup: Backup): Promise<Inventory>` 的副本演练。保存升级后新增内容，关闭各功能开关，按 I0 清单还原并从旧入口重开，记录失败项和处置。
- [x] 重建改动的包后重跑同一命令，核对以下结果。

  - 记录工具链、许可与来源，比较升级前后语义、文件、卡片映射和可用入口。回退后旧版可读，新增内容另有保全副本。
  - 注入校验服务离线、死循环引用、插件失败、文件写入中断和权限收回。无伪成功、无丢稿、无扩大读取。
  - 形成目标格式与插件能力表、复验命令、可见损失、回退演练记录。未通过的能力保持关闭，不改变旧树发布状态。

- [x] 运行相关基线回归并独立提交，提交信息引用 #38。在议题记录证据、失败边界与回退办法。

2026-12-19 补验见[旧引擎重开与草稿回退](../../guide/typed-views.md#深入演练)、[隔离 VS Code 记录](../../guide/shared-type-editor.md#隔离宿主实测)和[插件兼容清单](../../guide/typed-compatibility.md)。真实 #11 网关、Activepieces 和工作台发布仍由原工作流议题验收。

## 并行合并与交接

同一目录内的并行任务通过独立模块导出，网关路由、工作区锁文件与协议版本在集成时统一核对。先对已有协议执行兼容回归，再把真实服务替换进合成测试。串联任务只使用前置任务已公布的接口。

| 原工作流议题 | 新树消费的能力 | 验收归属 |
| --- | --- | --- |
| #7、#8 | 三种 Form 与离线重开基线 | G1、G3、I1 追加类型和拒绝场景 |
| #9、#10、#11 | 网关、编排、重试与恢复 | I3 用真实回执验收。前置实现缺失时仅记录模拟结果 |
| #12、#13 | 独立挂载和工作台 | V2 验证版本协商，I2 验证宿主会话 |
| #14、#15 | 摄入和生产适配器 | I3 分别回放，不能由单向成功推断双向通过 |
| #16、#17、#18 | 各插件迁移与发布 | I0–I4 提交兼容清单、损失和回退证据，由原路线决定切换范围 |

专题收尾要求 15 个实施任务逐项给出结论。只要真实宿主、断源阅读或回退仍有未通过项，对应能力继续保持可选。此计划不改变旧议题的关闭条件。
