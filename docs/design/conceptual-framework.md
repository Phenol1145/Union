# Union 概念框架：生产流、拓扑闭包组织与全系统映射

> **架构范式对齐说明（Typed IR Unified Paradigm）：** Union 的顶层工程架构已统一收敛于 **类型化中间表示（Typed IR）** 范式——即 **文件态 = 产物态（File State = Artifact State）**，一切文件操作均通过 **`Lift -> Typed IR Ops -> Emit`** 管线映射为对 Typed IR 的一等类型化操作（详见规范主文档 [UNION_ARCHITECTURE.md](./UNION_ARCHITECTURE.md)，Version `2026.12`）。本文档所述的生产流（$\text{Material} \to \text{Staging} \to \text{Product}$）、$\text{Material}$ 算子、多态投影 $\pi_{\mathrm{proj}}$ 与烘焙固化 $\beta_{\mathrm{bake}}$ 均直接映射到该统一管线的不同阶段：外部产物经 `Lift` 进入系统受管 Typed IR（$\text{Material} / \text{Staging}$），全部加工与协同在 Typed IR 上执行，最终经 `Emit` / $\beta_{\mathrm{bake}}$ 发射为目标产物文件。

本文档沉淀 Union 系统的顶层本体论概念框架：从「人类问题的生产本质」与「个体拓扑闭包组织」两条轴线出发，严格界定系统内外边界、$\text{Material}$ 算子与人机协同结构，并将 Union 现存全部工程组件反向映射到该框架之中。

---

## 0. 符号对照表（Notation Reference Table）

| 符号 | 类型 / 集合关系 | 含义 |
| :--- | :--- | :--- |
| $U$ | 封闭全集 | 宇宙（Universe），包含系统及一切外部环境与参与者 |
| $S$ | $S \subseteq U$ | 当前考察的生产系统（System） |
| $U \setminus S$ | $S$ 关于 $U$ 的差集 | 系统外部环境（一切不隶属于 $S$ 的对象与主体） |
| $\text{Source}$ | $\subseteq U \setminus S$ | 原料的外部来源（位于系统外部） |
| $\text{Material}$ | $\subseteq S$ | 已进入系统内部的原料集合；其上定义**聚类**、**解析化 (`compose`)**、**逆解析化 (`decompose`)** |
| $\text{Staging}$ | $\subseteq S$ | 系统内部的中间加工态集合（演化中的半成品与推理轨迹） |
| $\text{Product}$ | $\subseteq S$ | 系统内部产出的可消费成品集合 |
| $\text{Consumer}$ | $\subseteq U \setminus S$ | 所有不来自系统内部的 $\text{Product}$ 消费者 |
| $\mathcal{M}$ | 顶层组织（$\text{Meta-Organization}$） | 系统 $S$ 内部的元组织，容纳全部个体 |
| $\mathcal{O} = \langle A, H, R \rangle$ | 组织三元组 | $A$ 为 Agent 集合，$H$ 为 Human 集合，$R$ 为成员间的连接关系集合 |
| $\overline{x} = \mathrm{int}(x) \sqcup \partial x$ | 拓扑闭包分解 | 任意个体 $x \in \{\text{Organization}, \text{Agent}, \text{Human}\}$ 均为闭包，由内部 $\mathrm{int}(x)$ 与边界 $\partial x$ 构成 |
| $\partial S_{\text{in}},\; \partial S_{\text{out}}$ | $\partial S$ 的输入/输出侧面 | 系统边界的摄取侧（$U \setminus S \to S$）与交付侧（$S \to U \setminus S$） |
| $S_{\mathrm{trans}}$ | $\subseteq \text{Staging} \subseteq S$ | 过渡态（Transition State / Staging 矢量态）：活态按需多态投影，不改写底层 $\text{Material}$ |
| $S_{\mathrm{done}}$ | $\subseteq \text{Product}$ | 完成态（Completed State / Baked 固化态）：经导出烘焙跨出受控指针域的自包含静态产物 |
| $\langle \text{pointerId}, \text{projection}, \text{params} \rangle$ | 多态投影引用三元组 | 过渡态下 $\text{Staging}$ 对受管对象 `ptr:<ulid>` 的非拷贝矢量引用描述符（`pointerRef`） |
| $\pi_{\mathrm{proj}}$ | $\mathrm{Pointer} \times \mathrm{Projection} \times \mathrm{Params} \to \mathrm{View}$ | 多态投影算子（`pointer.project`），按需渲染活态视图而不展平或拷贝所引用资产 |
| $\beta_{\mathrm{bake}}$ | $S_{\mathrm{trans}} \xrightarrow{\;\partial S_{\text{out}}\;} S_{\mathrm{done}}$ | 烘焙固化算子（`product.bake`），将活态多态引用求值为自包含静态文件（Markdown / Mermaid / JSON / HTML） |
| $M_{\mathrm{dir}}$ | 原料库物理目录根（`materialsRoot`） | UniMaterials 原料库源区，集中存放从外部摄取的原始文件、网页快照与上传素材，默认定位为同级兄弟目录 `<workspaceName>-materials` |
| $W$ | 受控物理目录根（`workspaceRoot`） | 工作空间根目录（历史别名 `vaultRoot`），其自身及内部一切目录/文件均受 Kernels 全权管理，承载受控创作与过渡态 |
| $P$ | 非受控输出目录根（`productRoot`） | 成品导出根目录，完全不受 Kernels 管辖，默认定位为同级兄弟目录 `<workspaceName>-product` |
| $\mathrm{Prefix}(A, B)$ | 路径前缀/包含谓词 | 目录 $B$ 位于目录 $A$ 的路径子树之内（含 $A = B$），用于形式化 $(M_{\mathrm{dir}}, W, P)$ 的三目录互斥拓扑约束 |

---

## 1. 核心本体论构造：生产管线与 $\text{Material}$ 算子

### 1.1 生产流公理

一切人类关心的问题，本质上均可归约为有向生产问题：

$$\text{Source} \;\xrightarrow{\;\partial S_{\text{in}}\;}\; \text{Material} \;\longrightarrow\; \text{Staging} \;\longrightarrow\; \text{Product} \;\xrightarrow{\;\partial S_{\text{out}}\;}\; \text{Consumer}$$

1. **外部来源 $\text{Source} \subseteq U \setminus S$**：原料最初来自系统之外，尚未被系统边界吸纳。
2. **内部原料 $\text{Material} \subseteq S$**：一旦跨越摄取边界 $\partial S_{\text{in}}$ 进入系统内部，即成为系统受管资产 $\text{Material}$。
3. **消费二分**：成品 $\text{Product}$ 同时存在两类消费者：
   - **内部消费（$\in S$）**：成果回流给系统内部个体（例如人类记忆强化或 Agent 长期经验沉淀），形成自举演化与再生产闭环；
   - **外部消费（$\text{Consumer} \subseteq U \setminus S$）**：所有不来自系统内部的消费者，经交付边界 $\partial S_{\text{out}}$ 获取成品或协议能力。

### 1.2 $\text{Material}$ 上的三大基础算子

系统之所以能将杂乱原料加工成可消费成品，依赖定义在 $\text{Material}$ 上的三类核心代数操作：

1. **解析化（Composition / `compose`）**：将多个原子或子结构按明确的拓扑/范畴关系组合成更高层级的结构化复合体；
2. **逆解析化（Decomposition / `decompose`）**：将任意复合结构反抽象展开为其底层组成成分与内部关系；
3. **聚类（Clustering）**：按语义等价性、图拓扑邻近性或主题归属将分散原料归并为有序簇或等价类。

---

## 2. $\text{Meta-Organization}$ 与拓扑闭包个体模型

```mermaid
flowchart TB
    Src["Source (外部来源 ∈ U \\ S)"]
    ExtCon["Consumer (外部消费者 ∈ U \\ S)"]

    subgraph Sys ["系统 S（拓扑闭包：边界 ∂S + 内部 int(S)）"]
        subgraph ProdFlow ["生产对象流（∈ S）"]
            Mat["Material<br/>算子：聚类 · 解析化(compose) · 逆解析化(decompose)"]
            Stg["Staging"]
            Prod["Product"]
            Mat --> Stg --> Prod
        end

        subgraph MetaOrg ["Meta-Organization M（主体结构）"]
            direction LR
            Org["Organization = ⟨A, H, R⟩<br/>边界 ∂O：内外交互规则<br/>内部 int(O)：A 与 H 经 R 协同"]
            Ag["Agent 个体<br/>边界 ∂a + 内部 int(a)"]
            Hu["Human 个体<br/>边界 ∂h + 内部 int(h)"]
        end

        MetaOrg <-->|"加工 / 内部消费"| ProdFlow
    end

    Src -->|"经 ∂S_in 进入系统"| Mat
    Prod -->|"经 ∂S_out 交付外部"| ExtCon
```

### 2.1 三类个体与组织结构

系统 $S$ 内部由一个顶层 **$\text{Meta-Organization}\;\mathcal{M}$** 统一承载，内部包含的全部个体划分为三大类：**$\text{Organization}$**、**$\text{Agent}$** 与 **$\text{Human}$**。

其中，任意 $\text{Organization}$ 定义为三元组：

$$\mathcal{O} = \langle A, H, R \rangle$$

- $A$：隶属该组织的 Agent 集合；
- $H$：隶属该组织的 Human 集合；
- $R$：定义在成员集合之上的连接关系集合（通信通道、路由契约、监督边、审批流与协同规则）。

### 2.2 个体即闭包公理

类比拓扑学定义，系统中的任意个体 $x \in \{\text{Organization}, \text{Agent}, \text{Human}\}$ 均构成一个封闭而有界的**闭包** $\overline{x} = \mathrm{int}(x) \sqcup \partial x$：

- **边界 $\partial x$**：定义个体内部与外部世界的交互规则、协议格式与权限防线；
- **内部 $\mathrm{int}(x)$**：基于边界传入的信息与约束处理问题，并将产出的结果或状态回传给边界 $\partial x$。

对 $\text{Organization}$ 而言，边界 $\partial \mathcal{O}$ 规定组织对外的接口契约，而内部 $\mathrm{int}(\mathcal{O})$ 即是由 $A$ 与 $H$ 经连接关系 $R$ 构成的问题处理结构；对单个 $\text{Agent}$ 与 $\text{Human}$ 而言更是如此——外界只通过 $\partial a$、$\partial h$ 与其交互，内部推理、决策与记忆演化封装于 $\mathrm{int}(a)$、$\mathrm{int}(h)$ 之中。

---

## 3. 产物生命周期：过渡态（Staging / Vector）与完成态（Product / Baked）

在生产流 $\text{Material} \longrightarrow \text{Staging} \longrightarrow \text{Product} \xrightarrow{\;\partial S_{\text{out}}\;} \text{Consumer}$ 中，对象从系统内部演进态跨向外部可交付成果，严格经历**过渡态（Transition State, $S_{\mathrm{trans}}$）**与**完成态（Completed State, $S_{\mathrm{done}}$）**两个本质不同的阶段。

```mermaid
flowchart LR
    Mat["Material<br/>受管底层资产 (ptr:&lt;ulid&gt;)"]
    Stg["Staging = S_trans (过渡态 / Vector)<br/>Subengine + Human Boundary ∂h<br/>&lt;pointerId, projection, params&gt;"]
    Bake{{"product.bake (β_bake)<br/>跨越交付边界 ∂S_out"}}
    Prod["Product = S_done (完成态 / Baked)<br/>自包含静态产物<br/>Markdown / Mermaid / JSON / HTML"]

    Mat -->|"pointer.project (π_proj)<br/>零拷贝按需投影，不改写 Material"| Stg
    Stg -->|"求值展平活态引用"| Bake
    Bake -->|"写入非受控 product 目录 P"| Prod
```

### 3.1 过渡态（$S_{\mathrm{trans}}$）：Staging 矢量态与按需多态投影

**过渡态**运行于 `Subengine + 人类交互边界 ∂h` 构成的系统内部加工区，核心特征是**活态、矢量式、非破坏性**：

1. **矢量式引用三元组**：$\text{Staging}$ 不直接拷贝或展平 $\text{Material}$ 实体，而是持有轻量多态引用描述符（`pointerRef`）：
   $$r = \langle \text{pointerId}, \text{projection}, \text{params} \rangle$$
   其中 `pointerId` 锚定 `Pointer Kernel` 中的不可变全局标识（`ptr:<ulid>`），`projection` 指定目标投影形态（如导图、表格、代码符号视图、文献摘录、卡片预览等），`params` 携带局部裁剪、过滤或渲染参数。
2. **按需多态投影（`pointer.project` / $\pi_{\mathrm{proj}}$）**：前端或 Subengine 在渲染时按需调用多态投影算子：
   $$\pi_{\mathrm{proj}} : \langle \text{pointerId}, \text{projection}, \text{params} \rangle \longmapsto \mathrm{View}_{\mathrm{live}}$$
   同一份底层 $\text{Material}$ 可在零冗余拷贝的前提下同时服务多种上层视角。
3. **非破坏性与结构保真**：$\pi_{\mathrm{proj}}$ 为纯读求值与视图投影——它**不改写底层 $\text{Material}$**，也**不将所引用的跨模态子图拍扁为静态文本**；`compose` / `decompose` 拓扑与 `canonical_hash` 语义等价关系始终完整保留。

### 3.2 完成态（$S_{\mathrm{done}}$）：跨越交付边界的烘焙固化

**完成态**发生在产物跨越系统交付边界 $\partial S_{\text{out}}$ 的导出/烘焙时刻（Export / Bake）：

1. **烘焙固化算子（`product.bake` / $\beta_{\mathrm{bake}}$）**：
   $$\beta_{\mathrm{bake}} : S_{\mathrm{trans}} \xrightarrow{\;\partial S_{\text{out}}\;} S_{\mathrm{done}}$$
   `product.bake` 递归遍历制品中的全部活态多态引用 $\langle \text{pointerId}, \text{projection}, \text{params} \rangle$，通过 $\pi_{\mathrm{proj}}$ 逐一求值并将结果内联展平，剥离对 `Pointer Kernel`、`DB Kernel` 与运行期网关的依赖。
2. **自包含静态产物**：输出结果为完全独立、可直接分发的静态文件集合（**Markdown / Mermaid / JSON / HTML**），供系统外部 $\text{Consumer} \subseteq U \setminus S$（审稿人、外部仓库、第三方工具或静态发布管线）无依赖消费。

| 维度 | 过渡态 $S_{\mathrm{trans}}$（Staging / Vector） | 完成态 $S_{\mathrm{done}}$（Product / Baked） |
| :--- | :--- | :--- |
| **所在空间** | 系统内部 `int(S)`（`Subengine` + 边界 $\partial h$） | 跨越 $\partial S_{\text{out}}$ 后落盘至外部交付区 |
| **核心算子** | `pointer.project`（$\pi_{\mathrm{proj}}$） | `product.bake`（$\beta_{\mathrm{bake}}$） |
| **引用形态** | 活态多态描述符 $\langle \text{pointerId}, \text{projection}, \text{params} \rangle$ | 静态求值内联内容（零指针依赖） |
| **对 $\text{Material}$ 影响** | 零突变、零拷贝，保留完整图结构 | 冻结为快照副本，与后续 $\text{Material}$ 演化脱钩 |
| **典型载体** | 活态画布、可双向溯源的多维表/综述草稿 | 独立 Markdown / Mermaid / JSON / HTML 文件 |

---

## 4. 三目录实例绑定（Triple-Directory Binding：$M_{\mathrm{dir}} \to W \to P$）

每一个活跃的 `UniEngine` 运行实例在物理文件系统上绑定一组职责严格正交的三元组目录 $(M_{\mathrm{dir}}, W, P)$，分别对应**原料库源区（`materialsRoot`）**、**受控创作/过渡区（`workspaceRoot`）**与**非纳管产物输出区（`productRoot`）**：

```mermaid
flowchart LR
    M["materialsRoot (M_dir)<br/>UniMaterials 原料库源区<br/>默认: &lt;workspaceName&gt;-materials"]
    W["workspaceRoot (W / vaultRoot)<br/>受控创作与过渡区<br/>.unimap/kernels.db · 3 层 Pointer 对齐"]
    P["productRoot (P)<br/>非纳管产物输出区<br/>默认: &lt;workspaceName&gt;-product"]

    M -->|"materials://file/&lt;relPath&gt;<br/>按需引用 · pointer.project"| W
    W -->|"product.bake (β_bake)<br/>剥离指针与 UniDit 标记"| P
```

### 4.1 `materials`（$M_{\mathrm{dir}}$，`materialsRoot`）

- **UniMaterials 原料库源区**：$M_{\mathrm{dir}}$ 专门存放通过 `materials.ingest` / `materials.importFolder` 从系统外部摄取的物理文件、网页快照与上传素材，避免原始大文件与外部资料污染创作工作区 $W$。
- **独立边界与别名寻址**：$M_{\mathrm{dir}}$ 的物理文件不自动参与 `VaultKernel` 的导图目录树枚举，而是通过 `MaterialsStorageService` 施加严格的目录防穿越守卫，并以 `materialsRelPath` 与 `materials://file/<relPath>` 别名锚定至 `PointerKernel` 中的 `material.item` / `material.attachment` 节点，按 SHA-256 `contentHash` 自动去重。
- **默认兄弟路径约定**：当启动实例未显式指定 `materialsRoot`（且未设置 `UNI_MATERIALS_ROOT`）时，默认绑定为 $W$ 的同级兄弟目录：
  $$M_{\mathrm{default}} = \mathrm{dirname}(W) \;/\; (\mathrm{basename}(W) + \text{"-materials"})$$
  即 `<workspaceName>-materials`。

### 4.2 `workspace`（$W$，历史别名 `vaultRoot`）

- **全权受控空间**：$W$ 是系统内部受控创作、演进中 $\text{Staging}$ 与既有 Vault 资产的物理载体。`Vault Kernel` 全权管理 $W$ 自身及其内部的全部目录与文件，并负责维护与 `Pointer Kernel` 的**三层结构对齐**：
  1. 目录（`vault.dir` 复合节点）$\leftrightarrow$ 2. 文件（`vault.file` 节点）$\leftrightarrow$ 3. 文件内部语法/语义子图（按需经 `registerFileSubgraph` 懒展开）。
- **核心数据库与元信息**：Kernel 状态库（如 `<workspaceRoot>/.unimap/kernels.db`）、受管原始资料与编辑中工程均驻留于 $W$ 内。

### 4.3 `product`（$P$，`productRoot`）

- **完全非受控输出目录**：$P$ 专门用于存放经 `product.bake` 产出的**完成态（$S_{\mathrm{done}}$）**静态成品。$P$ **不受任何 Kernel 管辖**——`Vault Kernel` 不对其进行扫描、监听或 `vault://` 别名映射，`DB Kernel` 与 `Pointer Kernel` 亦不为其中文件分配 `ptr:<ulid>`。
- **默认兄弟路径约定（Option A）**：当启动实例未显式指定 `productRoot` 时，默认绑定为 $W$ 的同级兄弟目录：
  $$P_{\mathrm{default}} = \mathrm{dirname}(W) \;/\; (\mathrm{basename}(W) + \text{"-product"})$$
  即 `<workspaceName>-product`，从物理布局上天然隔离于 $W$ 之外。

### 4.4 三目录严格互斥不变式（Triple-Directory Mutual-Exclusion Invariants）

为防止原料库源区、受控工作区与非受控烘焙产物之间发生递归索引污染、权限越界或生命周期冲突，$(M_{\mathrm{dir}}, W, P)$ 在实例初始化、解析与 `vault.switchVault` 切换阶段必须满足以下拓扑不变式：

1. **两两禁止重合**：
   $$M_{\mathrm{dir}} \neq W,\quad P \neq W,\quad M_{\mathrm{dir}} \neq P$$
2. **禁止 $W$ 反向嵌套于 $M_{\mathrm{dir}}$ 或 $P$ 内**：
   $$\neg \mathrm{Prefix}(M_{\mathrm{dir}}, W) \;\land\; \neg \mathrm{Prefix}(P, W)$$
   `workspaceRoot` 绝不允许嵌套在 `materialsRoot` 或 `productRoot` 之下，否则受 Kernels 管控的核心资产树与 `.unimap/kernels.db` 将落入原料库或非受控交付域内部。
3. **禁止 $M_{\mathrm{dir}}$ 与 $P$ 互相嵌套**：
   $$\neg \mathrm{Prefix}(M_{\mathrm{dir}}, P) \;\land\; \neg \mathrm{Prefix}(P, M_{\mathrm{dir}})$$
   原料库与成品输出区职责严格正交，两者互不可为对方的子目录。违反上述三条不变式时，实例绑定校验必须立即拒绝启动或切换。
4. **单向嵌套兜底硬忽略（若 $M_{\mathrm{dir}}$ 或 $P$ 显式置于 $W$ 内）**：
   $$\bigl(\mathrm{Prefix}(W, M_{\mathrm{dir}}) \land M_{\mathrm{dir}} \neq W \implies \texttt{VaultKernel.hardIgnore}(M_{\mathrm{dir}})\bigr) \;\land\; \bigl(\mathrm{Prefix}(W, P) \land P \neq W \implies \texttt{VaultKernel.hardIgnore}(P)\bigr)$$
   若用户出于特定工程习惯显式将 `materialsRoot` 或 `productRoot` 配置在 `workspaceRoot` 子目录内（例如 `<workspaceRoot>/materials` 或 `<workspaceRoot>/dist`），`Vault Kernel` 必须分别通过 `materialsIgnoreRelPath` 与 `productIgnoreRelPath` 对其全部后代路径执行**硬忽略（Hard-Ignore）**——在目录枚举、文件变更监听、`importFolder` 与三层 Pointer 对齐中彻底跳过它们，确保原料原件与完成态导出不会反向污染 $W$ 索引树。

---

## 5. Union 系统组件的反向映射

### 5.1 系统边界与外部环境（$U \setminus S$ 与 $\partial S$）

| 概念框架元素 | Union 对应组成成分 | 映射关系说明 |
| :--- | :--- | :--- |
| **系统 $S$（$\overline{S}$）** | **Union 工作台整体**（`UniEngine` + 绑定 `workspace` $W$ + 受控内部 Agent + 参与其中的人类工作流） | 被考察的人机协同生产系统 |
| **$\text{Source} \subseteq U \setminus S$** | 外部互联网/API（Crossref、arXiv）、外部 Zotero 原始库、未入库本地代码仓/文件夹、外部 MCP 请求输入、人类未表达的原始意图 | 尚未跨越系统边界的原料来源 |
| **$\text{Consumer} \subseteq U \setminus S$** | 外部读者/审稿人/下游工程、**不受 Engine 管控的外部 Agent**（第三方 MCP Client）、外部平台 | 一切不来自 $S$ 内部的成品消费者 |
| **摄取边界 $\partial S_{\text{in}}$** | **`Web Kernel`**（统一外网准入、超时与域名策略）、**`Vault Kernel` 外部导入**（`importFolder` 至 $W$）、**`UniMaterials` 统一摄取管线**（URL/媒体/文件夹入库及经 `QuoteSubengine` 协同的 DOI/arXiv/Zotero 同步） | 管控 $\text{Source}$ 跨界进入系统并转化为 $\text{Material}$ |
| **交付边界 $\partial S_{\text{out}}$** | **`@uni/uni-mcp`（MCP 前端）**（含 `--read-only` / `--allow` 边界策略）、**`product.bake` 完成态导出**（将 $S_{\mathrm{trans}}$ 烘焙至非受控 `product` 目录 $P$：Markdown / Mermaid / JSON / HTML）与 **UniAnki `.apkg` 成品导出**（经 `anki.exportApkg` / `cards.exportApkg` 输出静态 `.apkg` 包至非受控 `productRoot` $P$） | 管控 $\text{Product}$ 跨界交付给外部 $\text{Consumer}$ |

### 5.2 生产对象流（位于 $\mathrm{int}(S)$）

| 概念框架元素 | Union 对应组成成分 | 映射关系说明 |
| :--- | :--- | :--- |
| **$\text{Material} \subseteq S$** | **受控 `workspace`（$W$）资产与复合原料库**：**`UniMaterials`**（`material.item` / `material.attachment` / `material.annotation` / `material.tag` DAG / `material.collection` / `material.smart_collection`）、`Vault Kernel` 管理的本地文件（`.md`/`.ts`/`.pdf`/`.docx`/`.um`/`.mmd` / 音视频与图像）、`quote.paper` / `quote.excerpt`、**`UniAnki`** 原生集合（`.unimap/anki/collection.anki2` 中同步至 `PointerKernel` 的 `card.deck` / `card.note` 节点，映射 `unianki://deck/<id>` 与 `unianki://note/<id>`，向下兼容 `unicard://` URI）、`DB/Pointer Kernel` 原子节点，以及 **UniData**（定位于 **UniOffice** 的结构化数据库伴侣：Table-DB / Graph-DB） | 从 $\text{Source}$ 摄取入库、受系统管理的原料集合 |
| **$\text{Material}$ 三大算子** | 1. **解析化（`compose`）**：`PointerKernel.compose`（目录组合文件、复合原料组合附件与批注、合集聚合原料、论文组合摘录、`card.deck` 组合 `card.note`、文档挂接章节/符号、导图分支组合）<br>2. **逆解析化（`decompose`）**：`PointerKernel.decompose`（展开目录/文件/复合原料树/论文/牌组笔记/导图/语法树符号/折叠记忆切片）<br>3. **聚类（Clustering）**：`canonical_hash` 语义等价类归并（`findByCanonicalHash`）、`DB Kernel` 双范式聚合（SQL/Cypher）、`material.tag`（`SUBTAG_OF` 传递聚类）与 `agent.memory_group` 分组 | 收口于 **`Pointer Kernel` + `DB Kernel` + `canonical.ts`**，构成跨模态结构化与去重底座 |
| **$\text{Staging} \subseteq S$（$S_{\mathrm{trans}}$）** | **各领域 Subengine 活态矢量加工区与 UniDit Sidecar 引擎**：通过 `pointer.project`（$\pi_{\mathrm{proj}}$）渲染 $\langle \text{pointerId}, \text{projection}, \text{params} \rangle$ 的工作台视图——`materials`（3-Pane 原料整理与筛选投影）、`map`（编辑中导图与 `EditSession`）、`office`（草稿文档/表格/幻灯片及 UniData 实时数据绑定）、`unidit`（跨产物多态碎片 Sidecar：范畴原语提取、跨语法函子投影、集中式 `kernels.db` 绑定缓存与双轨锚点同步）、`card`（**UniAnki**：官方 `anki==26.9.4` 驱动的活态牌组与 FSRS 复习队列，`unianki://deck/<id>` / `unianki://note/<id>` 指针映射，向下兼容 `unicard://`）、`2d / 3d`（创作工程）、`ptc`（脚本执行中间态）、`SessionEpoch`（推理上下文与 `pointer_fold` 中间块） | 原料经三大算子处理后的过渡态活态投影与跨产物更新绑定 |
| **$\text{Product}$（$S_{\mathrm{done}}$ 及内部回流成果）** | **定型可消费成果**：经 `product.bake`（$\beta_{\mathrm{bake}}$，并复合 UniDit 锚点剥离 $\beta_{\mathrm{strip}}$）落盘至 `product` 目录 $P$ 的零残留自包含静态产物（Markdown / Mermaid / JSON / HTML）、由 **UniAnki** 导出至非受控 `productRoot`（$P$）的标准 `.apkg` 成品包、正式交付文档/演示/BibTeX、验证通过的构建产物；以及回流内部的成熟记忆卡体系与持久化 Agent 经验 | 可向外部 $\text{Consumer}$ 独立交付，或回流系统内部消费 |

### 5.3 主体结构与拓扑闭包（$\mathcal{M}$、$\mathcal{O}=\langle A,H,R\rangle$、$\overline{x}=\mathrm{int}(x)\sqcup\partial x$）

| 概念框架元素 | Union 对应组成成分 | 边界 $\partial x$（交互规则） | 内部 $\mathrm{int}(x)$（问题处理结构） |
| :--- | :--- | :--- | :--- |
| **$\text{Meta-Organization}\;\mathcal{M}$** | **整个 `UniEngine` 托管运行中枢**（含 `PID 0` + `PID 1` 根调度） | 系统边界 $\partial S$（Gateway 协议、鉴权、MCP/Web/Vault 策略） | 全部 Subengines、内部 Agent 集群、人类工作流及连接关系 $R$ |
| **$\text{Organization}\;\mathcal{O}=\langle A,H,R\rangle$** | **项目级人机协作体 / Actor 监督子树**（特定 `workspace` 工作流或父进程 $S$ 统领的多 Agent + 人类审批小队） | 组织对外的输入/交付与审批契约（根 Slot 邮箱协议、项目权限策略） | 成员 $A$（内部受控 Agent）与 $H$（人类）按连接关系 $R$ 协同处理问题 |
| **$\text{Agent}$ 个体 $a \in A$** | **受控内部 Agent 会话**（`SessionSlot` / 托管精简版 `@deepseek-ai/dsh` / `@uni/pi-agent`） | `SessionSlot` 邮箱、3 级紧急度元操作（`deliver`/`stop`）、`transform`/`fork`、提权审批拦截（`APPROVAL_REQUIRED`）、`EXIT` 信号 | 活跃 `SessionEpoch` 不可变规格（模型 + `skills/plugins/mcp/tools`）、推理循环、思考链与私有上下文 |
| **$\text{Human}$ 个体 $h \in H$** | **人类用户**（创作者 / 学习者 / 调度者） | **VSCode 插件家族**（`UniMaterials` / `UniMap` / `UniDoc` / `UniPapers` / `UniAnki` / `UniData (UniOffice DB)` / `UniAgents` / `UniDit`〔跨产物碎片补全、Ghost 预览、双轨装饰器与 CodeLens 同步/Diff 薄客户端〕/ `UniKeys`）、**Desktop 独立前端**、`ue` CLI | 人的认知、长期记忆（由 `UniAnki` 内部消费强化）、审美判断与目标决策 |
| **连接关系集合 $R$** | **Gateway 路由层**（HTTP `/rpc` + WS `/ws`）、**Actor 监督边**（`SUPERVISES` / `EXIT`）、**`communication & memory subengine`**（`DbMemoryPersistenceAdapter`）、**`UniDit` 跨产物绑定边**（`unidit.binding` + `whereUsed` 依赖扇出）、**人机协同流**（Steering / 审批 / 侧边栏与主控面板联动）、**PID 0 看门狗** | 仅通过各闭包边界 $\partial a$、$\partial h$ 合法交换信息，不越界穿透个体内部 | — |

---

## 6. 架构启示与演进方向

1. **三类前端的拓扑边界完全对齐**：所有面向人类的客户端（VSCode 插件、Desktop UI、`ue` CLI）均属于 **$\partial h$（人类交互边界）**，而 `@uni/uni-mcp` 属于 **$\partial S_{\text{out}}$（对外交付边界）**。
2. **内部消费闭环统一了学习与记忆**：`UniAnki` 承担 $\text{Product} \to \mathrm{int}(h)$ 的人类知识内化闭环；`communication & memory` 承担 $\text{Product} \to \mathrm{int}(a)$ 的 Agent 经验复用闭环。
3. **后续一等实体演进方向**：
   - 将 $\mathcal{O} = \langle A, H, R \rangle$ 从隐式监督子树升格为 `Pointer Kernel` 中可声明、可 `compose`/`fork` 的一等 `Organization` 实体；
   - 在现有 `compose` / `decompose` 与 `canonical_hash` 之上，补齐面向 $\text{Material}$ 的原生语义/图聚类（Clustering）算子，完整兑现三元操作集。
