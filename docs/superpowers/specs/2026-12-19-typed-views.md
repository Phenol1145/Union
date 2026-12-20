# Union 架构方案 · 可复用的类型、实例与视图

[总任务 #19](https://github.com/Phenol1145/Union/issues/19) · [实施顺序与验收](../plans/2026-12-19-typed-views.md) · [三种 Form 的约定](2026-12-16-three-forms.md) · [既有工作流路线图 #1](https://github.com/Phenol1145/Union/issues/1)

**状态**　本文保留基于公开迁移基线 [8bed2b7](https://github.com/Phenol1145/Union/commit/8bed2b7075bb1f5d62f0ae906dda3a688d0fc385) 的设计目标。2026-12-19 专题分支通过 [#19 整体验收](../../guide/typed-acceptance.md)。已实现范围和复验结果以验收记录为准。默认入口与发布仍单独验收。

用户做完一次测量后，可以在报告、导图和问答卡中复用这条记录。再次选中它时，系统显示当前修订、可使用的字段、匹配的组件与引用位置。用户能选几条记录提取新的类型或构造方法，并查看建议规则会排除哪些样例。编写 Lean 或 Vue 源码是可选的开发者路径。

## 1　一次测量怎样成为两份制品

1. 在有权限的集合中选择晶体 7 的第 2 版和有序原子 A、B、C、D。准备报告时出现待填字段 `measurement : Torsion selected`。
2. GraphDB 按工作区、类型和晶体筛出候选。第 1 版的测量不匹配，181° 超出本例的范围。第 2 版的 M1 为 −45.00°。只有授权可见的候选可以显示拒绝原因。
3. 用户选择 M1。Lean 校验后，报告与卡片各自记录字段位置，引用 M1 的同一固定修订。编辑其中一处时，用户可以继续引用旧版、显式升级或另建副本。
4. 视图将同一份授权数据组合为测量报告和问答卡。切换主题只重排外观。网页可展开答案，打印版同时显示问题和答案。
5. 宿主冻结内容、模板、主题与必要资源，输出独立文件。关闭数据库、网关、校验器和编辑器并断网，用兼容阅读器核对值、单位、顺序与可读性。
6. 另一位用户从一个无来源历史的独立文件开始，选择可解析的内容，预览后写入自己的目标集合。不能恢复的结构需标明损失。

[合成向量](typed-views/measurement.json)给出第一条共享输入。核对的是身份、修订与明文声明的约束。坐标计算、实验方法和数据真实性仍由相应的领域工具与使用者负责。

## 2　系统边界

```mermaid
flowchart LR
    S["Storage · Vault 与 DB"] -->|检索与明确选择| H["UniEngine · 授权与版本"]
    H -->|精确快照| M["Medium · 引用、值与草稿"]
    G["GraphDB · 对象与依赖"] -->|可见候选| H
    M -->|目标与冻结输入| T["Lean · 构造与校验"]
    T -->|诊断与校验依据| H
    H -->|复核后登记| G
    H -->|获准交付的已校验快照| V["Vue · 类型化视图"]
    V --> D["文档树与资源清单"]
    D -->|应用主题| P["交互预览"]
    D -->|按目标固化| U["Unic · 独立文件"]
    U -->|解析并重新选择| M
    M -->|写入预览| W["确认或已授权策略"]
    W --> H
    H -->|条件写入与重读| S
    A["Activepieces · 外部编排"] -.->|受限任务| H
    P -.->|编辑提议| H
```

**摄入**沿 Storage → Medium → Unic。**生产**沿 Unic → Medium → Storage。检索到的候选集合仍处于选择阶段。指针、类型化表示、选定的内容块和未完成构造属于 Medium。渲染中的文档树仍是中间表示。文件移走后能脱离源库读出所承诺的内容，才满足 Unic。物理目录和文件后缀不决定层次。插件间可直接共享获准的 Medium。

| 责任主体 | 接收与产出 | 保持的边界 |
| --- | --- | --- |
| GraphDB | 身份、修订、出现位置、依赖 → 候选与影响范围 | 查询结果需复核。别名、标签、相似度或哈希不能单独证明类型相等 |
| Type Kernel | 已冻结的类型环境、构造、预期类型 → 目标、诊断、可重放依据 | 仅校验声明的规则。无数据库写权限，不承担领域事实判定 |
| Vue 组件系统 | 已授权快照和组件定义 → 结构化文档树与交互提议 | 页面运行时和主题不能修改语义或直接写库 |
| UniEngine / 宿主 | 授权、范围解析、会话、修订提交、文件发布 | 唯一决定写入、确认和资源交付的入口。校验凭据不授予访问权 |
| Activepieces | 受限任务标识、进度、回执 | 负责编排与重试。后台执行不依赖 VS Code、WebView 或打开的文档 |

**现有基础**　[DbKernel](../../../packages/uniengine/src/kernels/db/index.ts) 提供 SQLite、图查询和同步事务，[PointerKernel](../../../packages/uniengine/src/kernels/pointer/index.ts) 提供组合、解构和反查。[UniDit](../../../packages/uniengine/src/unidit/typeRegistry.ts) 管理类型与角色，[投影](../../../packages/uniengine/src/unidit/projection.ts)连接卡片和导图。[视图 SDK v1](../../../packages/view-sdk/src/contracts.ts)、[UniDesign](../../../packages/uniengine/src/design/svgEngine.ts) 和[制品服务](../../../packages/uniengine/src/product/index.ts)可分别复用挂载、图形和写出能力。GraphDB 指现有 DB 与 Pointer 内核的组合，用户编辑的图数据集仍是一类业务数据。

## 3　Medium 与公共结构库

### 值与身份

下面是协议草案。跨进程数据经过结构校验和版本协商。既有序列化接口通过适配器读取，新协议使用独立判别字段。

```ts
type Pin = { workspace: string, id: string, revision: string }
type Scalar =
  | { type: 'text' | 'date', value: string }
  | { type: 'integer' | 'number', value: number }
  | { type: 'boolean', value: boolean }
  | { type: 'null', value: null }
type Medium = { v: 1 } & (
  | ({ kind: 'value' } & Scalar)
  | { kind: 'ref', target: Pin, selection: MediumSelection }
  | { kind: 'hole', expected: Pin, path: string[] }
  | { kind: 'record', schema: Pin, fields: Field[] }
  | { kind: 'block', block: Block }
)
type Field = { occurrenceId: string, roleId: string, order: number, input: Medium }
type MediumSelection =
  | { kind: 'object' }
  | { kind: 'cells', rows: string[], columns: string[] }
  | { kind: 'lines', start: number, end: number }
type Source = { target: Pin, selection: MediumSelection }
type Origin = Source | { artifactDigest: string, selection: MediumSelection }
type Block =
  | { kind: 'code', language: string, source: string, firstLine?: number }
  | { kind: 'table', columns: { id: string, label: string, schema: Pin }[],
      rows: { id: string, cells: Medium[] }[] }
type Snapshot = { content: Medium, dependencies: Pin[], schema: Pin, origin: Origin }
```

- `integer` 限安全整数，`number` 限有限实数的机器表示，拒绝 NaN 和无穷。需要精确小数时用声明单位和比例的整数。日期为真实存在的公历日 `YYYY-MM-DD`。保留文本原貌，区分 `"007"`、`0`、`false`、空串、显式 null、缺项和待填目标。指针单独编码。
- 已选片段按行列稳定 ID 及给定顺序、或从 1 开始的闭区间定位。未知片段、越界、权限收窄、实际返回范围不符一律停止。禁止退回整表或默认取近似区间。导出引用时须按授权重新解析并物化内容。
- 对象 ID 表示身份，修订不可变，别名允许重绑。摘要可用于缓存和查重。相同内容的两条记录可以有不同来源。`UniPointer` 的 URI、锚点和缓存只用于解析，不能替代图中的固定修订。外来数据可以没有历史指针。
- `Snapshot` 是内部冻结输入。递归解析所需引用并记录精确依赖，保留来源与选择范围。交给组件时只给所需的内容和会话内标识。`hole` 可随草稿保存，不能成为已验证制品中的必要字段。

### 字段与对象分开记录

公共结构库按工作区授权共享。可检索对象包括类型定义、值、模板、带参数的构造方法、证据、组件、主题及资源。类型与样式分别修订。检索先限制授权集合，再按类型、角色和修订过滤。按兼容性或使用频率排序只影响发现顺序。

```text
Pair@1 ──contains──▶ slot:a (reference, 0) ──uses──▶ M1@1
       └─contains──▶ slot:b (current,   1) ──uses──▶ M1@1
Pair@2 ──contains──▶ slot:a (reference, 0) ──uses──▶ M1@1
       └─contains──▶ slot:b (current,   1) ──uses──▶ M1@2
```

现有 `compose` 对相同父子 ID 更新同一条 CONTAINS。字段节点的存储键为所属修订与位置 ID 的组合。类型化组合为每个字段位置创建独立节点，反查同时返回所属修订、角色、位置 ID 与顺序。可在存储层使用两段 CONTAINS 表示拥有的值，独立引用则以显式引用边及固定版本表示。`whereUsed` 适配器须覆盖两者。旧入口按原行为读取。已覆盖丢失的角色只报告疑点。

结构展开保持无环。普通语义边可成环，按身份与版本维护访问集并限制深度。不可把互相引用的对象无限展开为 Lean 项或交付内容。换版本先显示受影响的位置，由用户选择需要升级的引用。旧对象、旧证据与旧文件保留原意。

## 4　Lean 类型化内核

**先保留 Lean 4 的可信内核。** 使用[展开与内核检查](https://lean-lang.org/doc/reference/latest/Elaboration-and-Compilation/)及[目标与策略](https://lean-lang.org/doc/reference/latest/Tactic-Proofs/)把交互构造映射到类型检查。初始工具链固定为 Lean 4.36.0。通过本地独立进程接收受限数据，必要时扩展展开器与策略。任何修改可信内核的提案都应先给出无法表达的规则、兼容影响与验证方案。

```lean
structure CrystalRev where
  sample : Nat
  revision : Nat

structure Torsion (crystal : CrystalRev) where
  hundredths : Int
  bounded : -18000 ≤ hundredths ∧ hundredths ≤ 18000

def selected : CrystalRev := ⟨7, 2⟩
def existing : Torsion ⟨7, 2⟩ := ⟨-4500, by decide⟩
def accepted : Torsion selected := existing
```

这是最小领域例子。生产标识还须包含工作区与不可变修订。真实测量携带原子顺序、周期镜像、单位和符号约定。一般的值在 `Type` 中，约束在 `Prop` 中。需要复用具体数据时保存 `{x : T // Valid x}` 或等价的值与证据对，单独的存在性命题不足以恢复实例。

### 交互与提交协议

| 操作 | 输入 | 返回与约束 |
| --- | --- | --- |
| `openGoal` | 草稿 ID、修订、字段路径和预期类型 | 按顺序返回局部上下文与目标。允许不完整草稿 |
| `candidates` | 目标、角色与授权范围 | 匹配实例、构造方法、字段投影和简短理由。界面可选新建或继续留空 |
| `check` | 请求号、冻结快照、选定候选、预期类型、工具链与导入清单 | `valid`、`incomplete`、`invalid` 或 `unavailable`，附字段路径、错误码、预期值与实际值、依赖和证据定位 |
| `registerChecked` | 服务端校验结果及原请求上下文 | `committed`、`stale` 或 `denied`。写入回执含新修订，拒绝客户端自报通过 |
| `proposeType` | 一项或多项选定实例与参数选择 | 仅生成建议、反例、歧义和影响范围。用户确认后再校验定义并保存 |

1. 宿主冻结候选、目标、授权范围与依赖，交给事务外进程。限制并发、时间、内存和搜索深度。普通数据经受限语法树转换，禁止拼接任意源码、执行用户策略或引入任意模块。
2. 只接受受信进程返回的无未解目标结果。核对公理依赖和允许的模块，拒绝 `sorryAx`、未批准公理、异常退出和超时。旧 UniDit 的 `sorry` 角色只收纳未归类内容。诊断采用稳定结构，开发日志不作为协议。
3. 主机保留待提交回执。在短同步事务中复核请求号、文档与草稿版本、对象及依赖修订、所用别名解析、授权代次和预期头修订。任一变化则丢弃迟到结果，提示重新检查。`DbKernel.transaction` 内不得等待 Lean。授权由外部服务维护时须使用可失效的版本令牌，无法复核则拒绝提交。
4. 成功后附上输入摘要、依赖清单、工具链、模块及策略版本与可重放依据。缓存按完整输入和环境复用，每次读取重新鉴权。更新只影响显式升级的依赖，绝不在新版本上沿用旧检查结论。

**从实例抽象类型**　按稳定角色对齐记录，展示共同字段、差异、引用和可选性。允许把晶体与修订提成参数，并保留 `measurement : Torsion crystal` 的依赖。不能因为两条记录均为 −45° 就自动推断为常量。用户选择参数、默认值和约束，回放正例与反例，确认后分别登记类型定义和构造函数。拒绝建议不影响原记录。

## 5　Vue 组件与呈现语言

使用 Vue 3 的 [props](https://cn.vuejs.org/guide/components/props)、[具名和作用域插槽](https://cn.vuejs.org/guide/components/slots)、受控事件及[自定义渲染器](https://cn.vuejs.org/api/custom-renderer)。编译目标是可序列化的文档树。组件接收的输入由 Type Kernel 检查，Vue 的属性校验只承担界面层提示。

| 版本化对象 | 控制内容 | 例子 |
| --- | --- | --- |
| 语义与类型 | 身份、数据、关系与验证规则 | 带正负号的二面角和单位 |
| 视图 | 字段投影、布局、可组合内容与交互提议 | 表格、图解、问答或报告 |
| 主题 | 字体、颜色、间距和可读性 | 期刊、演示 |
| 目标 | 打包、分页、编辑能力和替代方案 | HTML、SVG、PDF、DOCX |

`.uview` 是候选文本格式。可视化编辑和文本编辑共用一份带源位置的组件语法树。普通用户模板只允许声明式的字段路径、受限条件、有限列表、组件、插槽、样式变量和受控事件。首版拒绝脚本、任意表达式、动态导入、原始 HTML 和远程资源调用。遵循 [Vue 模板安全边界](https://cn.vuejs.org/guide/best-practices/security)。独立插件在宿主批准后通过隔离协议接入，不能由普通模板隐式启用。

```vue
<Quiz :measurement="m">
  <template #question>
    <Atoms :items="m.atoms" />
    <Text>的有向二面角是多少？</Text>
  </template>
  <template #answer>
    <Angle :hundredths="m.hundredths" />
  </template>
</Quiz>
```

这是语法示意。`ViewSpec` 声明 ID、版本、输入类型与约束、具名插槽、输出节点、允许事件、能力要求和静态替代。GraphDB 按签名检索兼容视图，Type Kernel 检查实际绑定。前端插槽描述显示位置，数据字段描述语义角色，两者通过显式映射连接。字段改名沿用稳定角色 ID。

1. `renderDoc(view, input)` 通过 Vue 的 `createRenderer` 构造 `DocNode`。保留 `kind`、数据属性、稳定局部键、子节点、可访问替代文本和资源键。独立清单保存最小化资源与内容摘要。文档树不包含 DOM、闭包、私有路径或数据库句柄。
2. 预览过程可响应主题、筛选和展开状态。输入变化需重新选择和校验。快照在导出时冻结，呈现只读。事件 `select`、`proposeEdit`、`requestAction` 由宿主核对会话、文档、能力、预期版本和授权策略。撤权或卸载后释放监听并拒收旧消息。
3. 保留 SDK v1 的 `catalog.v1 → selection.v1` 与任务观察。新版单独协商结构化输入、能力和格式。拒绝未声明版本、重复注册或越权事件。独立编译的代码在隔离环境运行，只接收获准字段。若无法约束资源访问，离线交付只接受已验证的静态树。
4. `bake(doc, target)` 从同一棵树生成目标格式。锁定视图、主题、渲染器和资源版本。先检查能力与损失，再生成临时文件并独立重开。验证通过后原子发布。缺少必要资源、不可接受的降级或读回不一致时不覆盖上次成功文件。

### 表格、代码块与插件注册

- 表格记载列 ID、显示名、列类型、行 ID、行列顺序与逐格值。自由表保留原始文本，关联表明确区分切片和缓存。重名列不得按表头合并。
- 代码块保存语言、完整源码、换行和可选行区间。标题不覆盖围栏正文。源码与缓存冲突时保留两者并报告差异。源码高亮、图形预览、执行和写回是四项操作，导出与预览不自动执行源码。
- 渲染插件依据块类型、语言标记、版本和目标声明匹配条件。未知围栏保留原文。多个插件命中时显式选择并固定版本。导图、文档与卡片共用解析结果，主题变化不重新解析来源。

### Unic 交付矩阵

| 目标 | 应保留 | 明确替代与重开检查 |
| --- | --- | --- |
| 离线 HTML | 真实表格、代码原文、可展开问答、内联资源 | 断网重开，禁用外部服务。检查源码转义与键盘操作 |
| SVG | 约定的图形、文本、角度与单位 | 固定视角，问答并列。检查缺图、裁切与内部指针泄漏 |
| PDF | 分页文本、重复表头、中文、静态图 | 展开答案。独立渲染检查跨页、负号、字体与长行 |
| DOCX | 可编辑文字、原生表格和内嵌图片 | 允许重排。解包并在独立阅读器核对行列顺序、单位与资源关系 |

“可独立阅读”和“能恢复原始逻辑”分别验收。损失清单写明字段、原因、替代与确认结果。必需的三维交互若无法保留则停止，允许静态替代时才输出快照。交付文件不得依赖内部回执、宿主、原插件、数据库、隐藏列、临时地址或外网。

## 6　统一编辑、工作流与迁移

**一个窗口**　`unimap.editNodeTypes` 和 UniDit 的类型命令定位同一工作区的类型编辑会话。目录统一搜索基本值、结构、引用与内容块，按当前字段推荐合法候选。显示来源、实例预览、匹配理由和具体错误。引导用户选择已有实例、新建、从模板构造或留待补全。日常使用无需先选择基本类型或结构类型。

**保存协议**　每份草稿以工作区、类型 ID、基线修订和编辑代次标识。窗口可有多份文档草稿，同时只对当前文档应用快捷键与侧栏操作。强退恢复只在本机保留。成功回执必须与请求号和草稿版本一致才清除对应草稿。并发修改时保留双方与冲突说明。

**按阶段迁移**　先只读盘点 `.ud`、`.umt`、`.uat`、`.um` 和注册表，在副本核对文件字节、角色、顺序、模板与样式。缺失或损坏的文件不自动初始化。识别 `1/?/*/+` 和旧 `one/many`。主题、问答面和插件专有配置有各自的版本。新模式下由图对象的固定修订提供语义，原始文件按显式映射投影，外部编辑导入为变更建议。

**部分失败**　数据库在一次事务内记录修订和待写的投影任务。文件写入独立完成，按修订和目标幂等。DB 成功而文件失败时显示“语义已保存，文件待修复”，保留可恢复内容，不因重试创建新修订。需要回退时保存新增内容，关闭新入口，按备份校验清单在副本恢复旧文件与数据，重开核对后再决定切换。

**生产链路**　只为支持解析的制品声明可回写字段。通过现有网关按目标集合、映射、操作 ID、载荷摘要和目标修订生成预览，交互确认或预先授权策略通过后写入。取消零写入，同操作同载荷重试返回原回执，异载荷或版本冲突停止。HTTP 状态与业务结果分别检查，写后重新检索。Activepieces 只传受限任务标识与必要状态。导出与代码执行须有独立权限。

## 7　决策与验收入口

| 决策 | 原因 | 何时重新评估 |
| --- | --- | --- |
| 复用 SQLite 图查询与指针内核 | 现有组合和反查可增量演进 | 用代表性数据测得查询或并发瓶颈后，再评估独立图服务 |
| Lean 校验器独立运行 | 开发插件无需将 Lean 嵌入每个宿主 | 公共测例表明现有展开机制无法表达规则时，再评估更深的扩展 |
| Vue 生成文档树，各格式单独导出 | 避免过早扁平化为 HTML 或 Markdown，保留表格、单位和代码 | 新格式需要额外语义时先扩充文档节点及兼容测试 |
| 类型定义与视图分别版本化 | 同一语义可搭配多个组件和主题 | 升级需给出受影响的角色映射与显式迁移方式 |

第一轮并行完成 [#24 数据契约](https://github.com/Phenol1145/Union/issues/24) 和 [#34 只读盘点](https://github.com/Phenol1145/Union/issues/34)。[首轮联调 #35](https://github.com/Phenol1145/Union/issues/35) 要求同一修订可反查、错误可解释、输出可断源重开。推广前由 [#38](https://github.com/Phenol1145/Union/issues/38) 汇总兼容性、资源与权限检查和还原演练。每项技术交付的失败样例、入口与前置条件见[实施计划](../plans/2026-12-19-typed-views.md)。

所有示例使用合成数据，禁止提交个人库、凭据、旧项目副本或未获授权的资源。采用依赖或必要引用时记录来源、版本、许可和署名，延续[现有来源说明](../../../THIRD_PARTY_NOTICES.md)。
