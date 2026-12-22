# UniDit 架构设计：跨制品多态片段 Sidecar、范畴原语与更新绑定引擎

本文档定义 **UniDit** 的顶层与工程架构规范：将 UniDit 从单纯的编辑器补全与宏模板插件（`vscode-unidit`），升格为横跨 **过渡态加工区（`Staging` / $S_{\mathrm{trans}}$）** 与 **人类交互边界（$\partial h$）** 的 **跨制品多态片段 Sidecar 与绑定引擎（Cross-Product Polymorphic Fragment Sidecar & Binding Engine）**。

UniDit 在体系内与 **UniMaterials**（`Source -> Material` 复合原料库管理器）及 **UniData**（`UniOffice` 结构化数据库伴侣）保持严格正交：三者分别执掌「原料纳管」「结构化库查询」与「跨制品片段抽取、范畴投影与活态更新绑定」。

顶层本体论背景参见 [conceptual-framework.md](conceptual-framework.md)，唯一标准型与语法范畴化理论参见 [canonical-category-architecture.md](canonical-category-architecture.md)，UniMaterials/UniData 分拆架构参见 [unimaterials-architecture.md](unimaterials-architecture.md)，系统总览参见 [DESCRIPTION.md](https://github.com/Phenol1145/Union/blob/main/DESCRIPTION.md)。

---

## 0. 符号对照表（Notation Reference Table）

| 符号 | 类型 / 集合 / 签名 | 含义 |
| :--- | :--- | :--- |
| $U,\; S$ | $S \subseteq U$ | 封闭全集宇宙（$U$）与 Union 生产系统（$S$），与 [conceptual-framework.md](conceptual-framework.md) 一致 |
| $\text{Staging} = S_{\mathrm{trans}}$ | $\subseteq S$ | 系统内部过渡态加工区（活态、矢量式、非破坏性） |
| $\text{Product} = S_{\mathrm{done}}$ | $\subseteq \text{Product}$ | 跨越 $\partial S_{\text{out}}$ 烘焙固化后的完成态静态产物 |
| $\partial h,\; \partial S_{\text{out}}$ | 闭包边界 | $\partial h$ 为人类交互边界（VSCode 插件 / Desktop UI / `ue` CLI）；$\partial S_{\text{out}}$ 为系统外部交付边界 |
| $W,\; P$ | 互斥物理根目录 | $W$ 为受控 `workspaceRoot`（含 `.unimap/kernels.db`）；$P$ 为非受控 `productRoot` |
| $\mathcal{C}$ | 统一范畴 / 标准型域 | [canonical-category-architecture.md](canonical-category-architecture.md) 定义的跨模态对象-态射范畴与标准型空间 |
| $F_{\mathrm{src}},\; F_{\mathrm{dst}}$ | 制品 / 格式域对象 | 源端制品（代码、Markdown、UniMap、UniOffice、Table、Zotero 论文）与目标端制品（`.md` / `.ts` / `.tex` / `.um` / `.udoc` / `.docx`） |
| $p \in \mathcal{C}$ | 范畴原语（Primitive） | 经 `Decompose` 从 $F_{\mathrm{src}}$ 抽离的最小可寻址结构单元（对应 `ptr:<ulid>` 或子图坐标） |
| $\mathrm{NF}(x),\; h(x)$ | 唯一标准型与摘要 | 标准型算子 $\mathrm{NF}(\cdot)$（含代码/文档 L1–L3 层级）与 SHA-256 指纹 $h(x) = H(\mathrm{NF}(x))$（即 `canonical_hash`） |
| $\pi_{\mathrm{proj}}$ | $p_{\mathrm{src}} \times \mathrm{Syntax}_{\mathrm{dst}} \times \mathrm{Params} \to \text{Fragment}$ | 跨范畴函子投影算子，将原语 $p_{\mathrm{src}}$ 映射为目标语法 $F_{\mathrm{dst}}$ 的片段表示 |
| $a_{\mathrm{sem}},\; a_{\mathrm{slot}}$ | 锚点模式（Anchor Mode） | $a_{\mathrm{sem}}$ 为零侵入语义锚点（AST 符号路径 / 标题路径 / 节点 ID + `canonical_hash`）；$a_{\mathrm{slot}}$ 为可剥离轻量槽位标记 |
| $a_{\mathrm{dst}} \in \{a_{\mathrm{sem}}, a_{\mathrm{slot}}\}$ | 目标端锚点描述符 | 定位片段在 $F_{\mathrm{dst}}$ 中起止区间或语义节点位置的描述符 |
| $\sigma_{\mathrm{bind}}$ | 绑定策略枚举 | $\sigma_{\mathrm{bind}} \in \{\text{one-way-auto}, \text{one-way-manual}, \text{two-way-lens}, \text{pinned}\}$ |
| $h_{\mathrm{snap}}$ | SHA-256 快照水位线 | 绑定最近一次同步时的源端 `canonical_hash` 水位线（及对应离线回退快照指纹） |
| $b$ | Sidecar 绑定六元组 | $b = \langle \mathrm{id}, p_{\mathrm{src}}, a_{\mathrm{dst}}, \pi_{\mathrm{proj}}, \sigma_{\mathrm{bind}}, h_{\mathrm{snap}} \rangle$，一条受管跨制品活态绑定契约 |
| $\mathrm{detach}(b)$ | 绑定解除算子 | 将 $b$ 的状态置为 `detached`（或归档移除），保留当前 $F_{\mathrm{dst}}$ 静态文本并切断后续更新传播 |
| $\beta_{\mathrm{bake}}$ | $S_{\mathrm{trans}} \xrightarrow{\;\partial S_{\text{out}}\;} S_{\mathrm{done}}$ | 烘焙固化算子（`product.bake`），递归求值展平活态引用并输出至 $P$ |
| $\beta_{\mathrm{strip}}$ | $\text{Artifact}_{\mathrm{trans}} \to \text{Artifact}_{\mathrm{clean}}$ | `bake` 剥离算子，在 $\beta_{\mathrm{bake}}$ 期间刷新并清除所有 $a_{\mathrm{slot}}$ 槽位定界符，确保 $S_{\mathrm{done}}$ 零 UniDit 标记残留 |

---

## 1. 角色与定位：跨越 `Staging` 与人类边界 $\partial h$ 的绑定引擎

在早期原型中，`vscode-unidit` 仅承担客户端侧的两项输入增强能力：基于本地缓存索引的实体补全（`UnidatasetCompletionProvider`）以及正则宏预判幽灵文本（`UniditInlineCompletionProvider` + `macrosTree`）。随着 Union 确定 **过渡态矢量投影（$S_{\mathrm{trans}}$）** 与 **统一范畴标准型（$\mathcal{C}$）** 模型，单纯的「一次性文本粘贴宏」会导致以下系统性割裂：

1. **拷贝即失联（Copy-and-Forget）**：片段一旦插入 `.md`、`.ts`、`.tex` 或 `.udoc` 文档，便与原始 `ptr:<ulid>` 断链，上游源码、论文摘录或导图分支演进后，下游制品静默陈旧。
2. **语法污染风险**：若为追踪引用而在所有目标文件中强行注入重型自定义语法标记，将破坏外部工具链（编译器、LaTeX、标准 Markdown 解析器）的兼容性。
3. **跨制品双向失语**：人类在 $\partial h$ 编辑目标片段时，缺乏依据可逆透镜（Lens）回写上游、或显式锁定为历史版本的契约化机制。

因此，UniDit 升格为 Union 架构中的 **跨制品多态片段 Sidecar 与绑定引擎（Cross-Product Polymorphic Fragment Sidecar & Binding Engine）**：

```mermaid
flowchart LR
    subgraph Sources ["源端制品域 F_src (Material / Staging)"]
        Code["源码符号 (.ts/.py/.rs)"]
        MD["Markdown 大纲子树"]
        Map["UniMap 子图 (.um)"]
        Data["UniData Table / Graph"]
        Paper["Quote / UniMaterials 摘录"]
    end

    subgraph Engine ["UniEngine: UniditSidecarEngine (Staging S_trans)"]
        Ext["范畴原语提取<br/>Decompose -> p ∈ C<br/>(canonical.ts L1-L3)"]
        Proj["跨范畴函子投影<br/>π_proj: p -> F_dst 语法"]
        Cache["集中式 Sidecar 缓存<br/>kernels.db: unidit_bindings + unidit_snapshots<br/>PointerKernel: unidit.binding"]
        Bind["更新绑定契约<br/>σ_bind · canonical_hash Diff · whereUsed 扇出"]
    end

    subgraph Boundary ["人类边界 ∂h (vscode-unidit / Desktop / CLI)"]
        Client["薄客户端交互<br/>补全 · Ghost 预览 · 范围装饰 · CodeLens 同步/Diff"]
    end

    subgraph Targets ["目标端制品域 F_dst (位于 W)"]
        DstFiles[".md / .ts / .tex / .um / .udoc / .docx<br/>(Track 1 语义锚点 a_sem / Track 2 轻量槽位 a_slot)"]
    end

    subgraph Bake ["交付边界 ∂S_out (product.bake)"]
        Strip["β_strip: 刷新并剥离 a_slot 标记"]
        Done["Completed State S_done (位于 P)<br/>零 UniDit 标记自包含成品"]
    end

    Sources --> Ext
    Ext --> Proj
    Proj --> DstFiles
    Ext <--> Cache
    Cache <--> Bind
    Bind <-->|"Gateway RPC + WS"| Client
    Client <--> DstFiles
    DstFiles -->|"β_bake = β_strip ∘ β_eval"| Strip --> Done
```

### 与系统内正交组件的职责边界

| 组件 | 本体论阶段 | 核心抽象 | 职责边界（绝不越界） |
| :--- | :--- | :--- | :--- |
| **UniMaterials** | $\text{Source} \xrightarrow{\partial S_{\text{in}}} \text{Material}$ | 复合原料项 `material.item`（附件/批注/标签 DAG/合集） | 负责跨模态原料的摄取、组织、去重聚类与检索；不负责下游目标文件内的片段绑定与语法投影 |
| **UniData** | $\text{Material} / \text{Staging}$ | 强模式 Table-DB 与 Quiver Graph-DB（`UniOffice` 伴侣） | 负责关系表、公式视图、Quiver 图与 SQL/Cypher 查询；其表切片可作为 $F_{\mathrm{src}}$ 原语交由 UniDit 跨制品投影 |
| **PointerKernel** | `Kernels` 基础层 | 全局唯一 `ptr:<ulid>`、`compose`/`decompose`、`canonical_hash`、`pointer.project` | 提供底层图存储、双范式索引与只读视图求值；不直接管理文本文件内部区间、双轨锚点恢复与每绑定同步策略 |
| **UniDit** | $\text{Staging}\;(S_{\mathrm{trans}}) \leftrightarrow \partial h$ | Sidecar 绑定六元组 $b$、范畴原语提取/函子投影、双轨锚点与更新契约 | 执掌跨制品片段的 **抽离 -> 投影 -> 集中缓存 -> 语义 Diff 同步/回写 -> 烘焙剥离** 全生命周期 |

---

## 2. 三大核心职责（Three Core Responsibilities）

### 2.1 集中式 Sidecar 缓存（Confirmed Option A）

系统明确采用 **Option A：集中式 `DB Kernel` 缓存**，严禁在用户受控目录 $W$ 的各个文件夹下散落 `.unidit.json` 等隐藏伴随文件（避免污染 Git 工作树与目录树视野）：

1. **物理存储落点**：全部 Sidecar 绑定元数据、源/目标坐标、投影规格、`canonical_hash` 水位线以及离线回退快照，集中存储于活跃 `workspace`（$W$）的 `DB Kernel`（`<workspaceRoot>/.unimap/kernels.db`）两张核心表中：
   - `unidit_bindings`：持久化绑定六元组 $b = \langle \mathrm{id}, p_{\mathrm{src}}, a_{\mathrm{dst}}, \pi_{\mathrm{proj}}, \sigma_{\mathrm{bind}}, h_{\mathrm{snap}} \rangle$、目标文件 `vault_pointer_id`、锚点模式（`semantic` / `slot`）、当前同步状态（`clean` / `stale` / `conflict` / `pinned` / `detached`）与时间戳；
   - `unidit_snapshots`：保存每次成功投影或同步时的标准型负载与渲染文本快照（按 `snapshot_id` 与 `canonical_hash` 索引），确保目标端或远端资产暂时不可达时仍可离线回退预览与三方 Diff 基线比对。
2. **`PointerKernel` 图对齐**：每条活跃绑定同步映射为 `PointerKernel` 中的一个 **`unidit.binding`** 节点（携带 `unidit://binding/<id>` 别名），并通过有向边建立全图可溯源血缘：
   - 源原语 $p_{\mathrm{src}} \xleftarrow{\;\mathrm{BINDS\_FROM}\;} \text{unidit.binding} \xrightarrow{\;\mathrm{BINDS\_TO}\;} \text{目标文档节点 } v_{\mathrm{dst}}$；
   - 当上游资产发生变更时，`PointerKernel.whereUsed(p_src)` 可在 $O(1)$ 图跳步内扇出定位全部受影响的 `unidit.binding` 与目标文件。
3. **按需导出与可审计性**：集中存储并不意味着黑盒锁定——用户或外部自动化流程可随时调用 `unidit.exportSidecar` 将指定文件或全库的绑定契约导出为确定性 JSON 清单用于审阅、迁移或归档。

#### `kernels.db` 核心表结构规范

```sql
CREATE TABLE IF NOT EXISTS unidit_bindings (
  id TEXT PRIMARY KEY,                  -- 绑定唯一标识 (与 Pointer id 对齐或映射)
  pointer_id TEXT NOT NULL,             -- PointerKernel 中 kind='unidit.binding' 的 ptr:<ulid>
  src_pointer_id TEXT NOT NULL,         -- p_src: 源端原语 ptr:<ulid>
  src_kind TEXT NOT NULL,               -- 'code.symbol' | 'doc.section' | 'unimap.subtree' | 'table.slice' | 'quote.excerpt' | ...
  dst_file_pointer_id TEXT NOT NULL,    -- F_dst 所属 vault.file 的 ptr:<ulid>
  dst_syntax TEXT NOT NULL,             -- '.md' | '.ts' | '.tex' | '.um' | '.udoc' | '.docx'
  anchor_mode TEXT NOT NULL,            -- 'semantic' (a_sem) | 'slot' (a_slot)
  anchor_spec_json TEXT NOT NULL,       -- 序列化锚点坐标 (AST 符号路径 / 标题路径 / 槽位 ID 与起止偏移)
  projection TEXT NOT NULL,             -- π_proj 目标投影标识与函子适配器名
  projection_params_json TEXT NOT NULL, -- 投影裁剪、语言、格式参数 JSON
  policy TEXT NOT NULL,                 -- σ_bind: 'one-way-auto' | 'one-way-manual' | 'two-way-lens' | 'pinned'
  status TEXT NOT NULL,                 -- 'clean' | 'stale' | 'conflict' | 'pinned' | 'detached'
  src_canonical_hash TEXT NOT NULL,     -- h_snap: 上次同步时源端 canonical_hash
  dst_canonical_hash TEXT,              -- 上次同步时目标片段 canonical_hash (用于双向冲突与本地修改检测)
  snapshot_id TEXT,                     -- 关联 unidit_snapshots.id
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS unidit_snapshots (
  id TEXT PRIMARY KEY,
  binding_id TEXT NOT NULL,
  canonical_hash TEXT NOT NULL,
  canonical_json TEXT NOT NULL,         -- 提取态范畴标准型载荷
  rendered_text TEXT NOT NULL,          -- 最近一次投影落盘的片段文本（离线回退与三方 Diff 基线）
  created_at INTEGER NOT NULL
);
```

---

### 2.2 范畴原语处理器（Categorical Primitives Handler）

UniDit 不以脆弱的「原始行号范围拷贝」处理跨文档复用，而是直接建立在 [canonical-category-architecture.md](canonical-category-architecture.md) 定义的统一范畴 $\mathcal{C}$ 之上，执行两阶段变换：

1. **阶段一：逆解析抽离（`Decompose -> Primitive`）**
   依托语言服务（TypeScript Compiler API / LSP）与 `packages/uniengine/src/kernels/pointer/canonical.ts`，将任意异构源端 $F_{\mathrm{src}}$ 抽离为标准化的范畴原语 $p \in \mathcal{C}$：
   - **代码 AST 符号（L1–L3）**：`code.function` / `code.class` / `code.interface` / `code.type` 等经 `canonicalizeCode` 规范化后的符号对象与签名/作用域结构；
   - **Markdown 标题子树**：`doc.section` 及其递归组合的段落、代码块、公式、列表与表格，经 `canonicalizeMarkdown` 映射为树标准型；
   - **UniMap 导图子树**：节点及子分枝经 `canonicalizeUnimap`（Merkle-AHU）编码后的无序集合或有序序列子树；
   - **Table / Graph 数据切片**：来自 `UniData` 的强模式行/列过滤切片或 Quiver 子图（经 `canonicalizeQuiver` 编码）；
   - **学术摘录与原料片段**：来自 `QuoteSubengine` / `UniMaterials` 的 `quote.excerpt`、`material.annotation` 与规范引文对象。

2. **阶段二：跨范畴函子投影（`Functor -> Target Syntax`）**
   定义投影函子 $\pi_{\mathrm{proj}} : \mathcal{C} \times \mathrm{Syntax}_{\mathrm{dst}} \times \mathrm{Params} \to \text{Fragment}$，把同一个原语 $p$ 按目标制品 $F_{\mathrm{dst}}$ 的原生语法与约束无损展开：

| 原语类型 $p \in \mathcal{C}$ | 提取途径（`Decompose`） | 典型目标投影语法 $\pi_{\mathrm{proj}}(p, F_{\mathrm{dst}})$ | 可逆性（`two-way-lens` 资格） |
| :--- | :--- | :--- | :--- |
| **代码 AST 符号** | `canonicalizeCode` + Symbol AST | `.md` 围栏代码块 + 签名摘要；`.tex` `lstlisting`/`minted`；`.udoc` 嵌入式代码卡片；`.ts` 导出重映射桩 | **有条件可逆**（同语言或保持 AST 结构保真时） |
| **Markdown 标题子树** | `canonicalizeMarkdown` + `doc.section` | `.um` 导图分枝节点树；`.tex` `\section`–`\paragraph` 子树；`.udoc`/`.docx` 结构化节块 | **高度可逆**（Markdown $\leftrightarrow$ UniMap 标准型直接同构） |
| **UniMap 导图子树** | `canonicalizeUnimap`（Merkle-AHU） | `.md` 嵌套大纲或 Mermaid 块；`.tex` 枚举列表/TikZ 树；`.ts` 枚举/状态机骨架 | **高度可逆**（树结构 $\leftrightarrow$ Markdown 大纲双向透镜） |
| **UniData 表切片** | SQL/Cypher 视图切片 | `.md` GFM 表格；`.tex` `tabular`/`booktabs` 环境；`.udoc`/`.docx` 活态数据表；`.ts` `const` 类型化常量表 | **只读单向**（聚合/派生视图）或 **单元格级可逆**（主键单表切片） |
| **Zotero / 原料摘录** | `QuoteSubengine` + `MaterialsSubengine` | `.md` 引用块 + 引文键；`.tex` `\begin{quote}` + `\cite{key}`；`.um` 文献叶子节点；`.docx` 脚注引文 | **单向投影**（外部文献元信息只读，批注笔记可回写） |

---

### 2.3 更新绑定契约（Update Binding Contract）

每条绑定 $b$ 显式声明一条传播策略 $\sigma_{\mathrm{bind}}$，杜绝「暗中改写用户手写文稿」或「静默丢失上游更新」：

| 策略 $\sigma_{\mathrm{bind}}$ | 语义定义 | 上游 $p_{\mathrm{src}}$ 语义变更时行为 | 目标 $F_{\mathrm{dst}}$ 本地编辑时行为 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| `one-way-auto` | 单向自动同步 | 自动通过 $\pi_{\mathrm{proj}}$ 重投影并刷新目标锚点区间；若目标侧同时被手动改写则转入 `conflict` 暂停覆盖 | 标记本地覆盖偏移（提醒用户确认或转 `one-way-manual`） | 派生视图、规范数据表、API 签名文档块 |
| `one-way-manual` | 单向人工确认 | 将绑定标为 `stale` 并经 WS 推送提醒，在 CodeLens/面板展示语义 Diff，由人类点击 `sync` 后应用 | 自由编辑，不阻断写作；可在需要时一键重置回上游 | 论文综述段落、教程示例、经过润色的导图文本 |
| `two-way-lens` | 双向可逆透镜 | 单向重投影刷新（无冲突时）；存在并发改写时触发透镜三方校验 | 人类执行 `pushBack` 时经逆函子 $\pi_{\mathrm{proj}}^{-1}$ 将有效修改结构化回写至 $p_{\mathrm{src}}$（仅限可逆原语） | Markdown 大纲 $\leftrightarrow$ UniMap 导图双向共编 |
| `pinned` | 版本指纹锁定 | 锁定于固定快照指纹 $h_{\mathrm{snap}}$；上游演进仅显示「存在新版本」徽标，绝不自动改动目标文本 | 完全静默锁定 | 合规快照、实验冻结基线、历史引用对照 |

此外，绑定生命周期支持显式 **`detach` 跃迁**：

$$\mathrm{detach} : b_{\text{active}} \longmapsto b_{\text{detached}}$$

执行 `detach` 后，目标文档中已投影的文本片段 **原样保留为普通静态内容**，若存在 $a_{\mathrm{slot}}$ 槽位定界符则一并清理，同时解除 `BINDS_FROM` / `BINDS_TO` 绑定状态，不再接收后续任何 `stale` 通知或更新同步。

#### 基于 `canonical_hash` 的抗噪 Diff 与网关事件扇出

- **L1 / L2 抗噪语义判定**：当源端文件 $F_{\mathrm{src}}$ 保存或被 Agent 修改时，`UniditSidecarEngine` 重新计算原语 $p_{\mathrm{src}}$ 的 `canonical_hash`（记为 $h_{\mathrm{curr}}$）：
  - 若 $h_{\mathrm{curr}} = h_{\mathrm{snap}}$（例如源码仅改了缩进、空行、分号等 **L1** 排版，或函数体内部局部变量重命名等 **L2 $\alpha$-等价** 改动），引擎判定 **语义无变化（No Semantic Drift）**，不触发任何目标文件的 `stale` 告警或无意义重写；
  - 若 $h_{\mathrm{curr}} \neq h_{\mathrm{snap}}$，引擎才判定发生实质语义变更。
- **Gateway WS + `whereUsed` 扇出**：引擎经 `PointerKernel.whereUsed(p_src)` 检索全部关联 `unidit.binding` 节点，按各绑定的 $\sigma_{\mathrm{bind}}$ 分类更新状态（`stale` / 自动 `sync` / `conflict`），并通过 Gateway WebSocket（`/ws`）实时广播 `unidit.binding.stale` 与 `unidit.binding.synced` 事件至 `vscode-unidit` 及 Desktop UI。

---

## 3. 双轨锚定（Confirmed Option A）与完成态交接

为兼顾「对标准代码与文档的零污染」与「对纯文本或细粒度行内插槽的精确覆盖」，目标端坐标 $a_{\mathrm{dst}}$ 确定采用 **Option A：双轨锚定机制（Dual-Track Anchoring）**。

### 3.1 Track 1 与 Track 2 锚定规范

| 轨道 | 符号 | 适用目标格式 $F_{\mathrm{dst}}$ | 锚点定位机制 | 对原文件侵入性 |
| :--- | :--- | :--- | :--- | :--- |
| **Track 1：零侵入语义锚点** | $a_{\mathrm{sem}}$ | 具备稳定语法树/结构 ID 的格式（`.ts` / `.md` / `.um` / `.udoc`） | 记录 **AST 符号路径**（如 `module.export.AuthService#verifyToken`）、**Markdown 标题层级路径 + 块序指纹**、或 **UniMap/UDoc 节点 ID** + 片段 `canonical_hash`，联合本地偏移兜底定位 | **零侵入**（文件正文不出现任何 UniDit 专有注释或标记） |
| **Track 2：可剥离轻量槽位锚点** | $a_{\mathrm{slot}}$ | 纯文本、无稳定唯一节点路径的行内插槽或混排 `.tex` / 片段区域 | 使用目标语言原生最小注释/定界符包裹受管片段，仅携带短 `bindingId`（状态与元信息仍存 `kernels.db`） | **极轻可逆侵入**（遵循目标语法注释规范，不破坏编译/渲染） |

#### Track 2 各目标语法的轻量定界符约定

- **Markdown / HTML（`.md`）**：
  ```markdown
  <!-- unidit:slot b_01JABC... -->
  ...投影后的 Markdown 片段...
  <!-- /unidit:slot -->
  ```
- **TypeScript / JavaScript / Rust / C-like（`.ts`, `.js`, `.rs`）**：
  ```ts
  /* @unidit:slot b_01JABC... */
  ...投影后的代码片段...
  /* /@unidit:slot */
  ```
- **LaTeX（`.tex`）**：
  ```latex
  % @unidit:slot b_01JABC...
  ...投影后的 LaTeX 片段...
  % /@unidit:slot
  ```

### 3.2 过渡态到完成态的交接：`product.bake` 与剥离算子 $\beta_{\mathrm{strip}}$

对照 [conceptual-framework.md §3](conceptual-framework.md)，过渡态（$S_{\mathrm{trans}}$）允许 `workspace`（$W$）内存在面向协同编辑的 Track 2 轻量槽位定界符；但在跨越交付边界 $\partial S_{\text{out}}$ 执行 `product.bake`（$\beta_{\mathrm{bake}}$）向非受控目录 `product`（$P$）输出完成态产物（$S_{\mathrm{done}}$）时，必须严格保证 **零 UniDit 标记泄漏**：

$$\beta_{\mathrm{bake}} \;=\; \beta_{\mathrm{strip}} \circ \beta_{\mathrm{eval}} \;:\; S_{\mathrm{trans}} \xrightarrow{\;\partial S_{\text{out}}\;} S_{\mathrm{done}}$$

1. **烘焙前预刷新（可选 `strict` / `refreshBindings` 校验）**：若某待烘焙文件关联的 `unidit.binding` 处于 `stale` 状态，在 `strict: true` 模式下阻断或提示同步；若启用预刷新且策略允许，先完成 $\pi_{\mathrm{proj}}$ 重投影求值。
2. **标准指针求值（$\beta_{\mathrm{eval}}$）**：执行原有 `ProductExportService.bake` 递归展平全部 `pointerRef`。
3. **槽位定界符剥离（$\beta_{\mathrm{strip}}$）**：`UniditSidecarEngine.stripSlotMarkers(content, syntax)` 精准剥离全部 `@unidit:slot` / `unidit:slot` 起止标记行（保持缩进与正文文本原样无损），同时剔除临时行内提示注释。
4. **净产物落盘 $P$**：写入 `<productRoot>` 的完成态制品（Markdown / Mermaid / JSON / HTML）**100% 不含任何 UniDit 标记**，可直接交付审稿人、外部仓库或第三方发布管线消费。

---

## 4. Engine 子引擎、Gateway RPC、MCP、CLI 与薄前端蓝图

### 4.1 后端子引擎：`packages/uniengine/src/unidit/`

严格遵循 `DESCRIPTION.md` 第 3 节的副作用隔离约束——**零裸 `node:fs` 导入，零扩展进程本地数据库**，全部持久化与文件读写经由 Engine Kernels 完成：

- **核心类**：`UniditSidecarEngine`（挂载于 `UniEngine` 服务容器与 Gateway 上下文）。
- **Kernel 依赖**：
  - `DbKernel`：初始化并读写 `unidit_bindings` 与 `unidit_snapshots` 两表，提供按文件/源原语/状态的高速 SQL 检索；
  - `PointerKernel`：维护 `unidit.binding` 节点及 `BINDS_FROM` / `BINDS_TO` 边；调用 `decompose`、`whereUsed` 与 `canonical_hash`；
  - `VaultKernel`：经受控 $W$ 路径读写目标文件正文、监听文件重命名自愈与锚点重定位；
  - `canonical.ts`：复用法则 L1–L3 标准型解析（`canonicalizeCode`、`canonicalizeMarkdown`、`canonicalizeUnimap`、`canonicalizeQuiver`、`compareCanonical`）。
- **内部模块化结构**：
  - `types.ts`：绑定六元组、锚点描述符（`SemanticAnchorSpec` / `SlotAnchorSpec`）、同步策略与语义 Diff 契约；
  - `store.ts`：`kernels.db` 双表存取与 `PointerKernel` `unidit.binding` 节点/边同步事务；
  - `primitives.ts`：跨模态原语提取器（`extractPrimitive`）与跨范畴目标语法函子投影器（`projectToSyntax` / 可逆 `pushBackToPrimitive`）；
  - `anchoring.ts`：Track 1 语义锚点定位/自愈、Track 2 槽位定界符读写与 `stripSlotMarkers`（$\beta_{\mathrm{strip}}$）；
  - `sync.ts`：基于 `canonical_hash` 的 `checkStale`、`whereUsed` 变更扇出、单向同步（`sync`）与双向透镜回写（`pushBack`）；
  - `index.ts`：`UniditSidecarEngine` 统一编排与导出。

### 4.2 Gateway RPC 命名空间：`unidit.*`

通过 `UniGateway`（HTTP `/rpc` + WS `/ws`）向 VSCode 插件、Desktop UI、`ue` CLI 与 `@uni/uni-mcp` 暴露统一异步协议（同步更新 `@uni/gateway-client` 类型化契约）：

| RPC 方法 | 职责与核心参数 |
| :--- | :--- |
| `unidit.extract` | 从指定 $F_{\mathrm{src}}$（`pointerId` 或 `vaultRelPath` + 符号/标题/选区坐标）抽离范畴原语 $p \in \mathcal{C}$，返回标准型、可选 `targetSyntax` 列表与实时 `canonical_hash` |
| `unidit.bind` | 基于源原语与目标位置（$F_{\mathrm{dst}}$、`anchorMode: 'semantic' \| 'slot'`、`projection`、`policy: σ_bind`）创建绑定 $b$，写入 `unidit_bindings` + `unidit_snapshots` 与 `PointerKernel`，返回投影文本及目标补丁 |
| `unidit.listBindings` | 按 `dstFilePointerId`、`srcPointerId`、`status` 或 `policy` 查询受管绑定列表（含离线快照摘要） |
| `unidit.checkStale` | 对单条绑定、指定文件或全库执行 `canonical_hash` 语义比对，返回陈旧（`stale`）与冲突（`conflict`）清单及语义 Diff |
| `unidit.sync` | 对目标绑定执行重投影刷新（支持 `bindingId` 或 `dstFilePointerId` 批量），更新 `h_snap` 与快照；支持 `dryRun` 预览补丁 |
| `unidit.pushBack` | 仅限 `policy === 'two-way-lens'` 且投影函子可逆的绑定：经 $\pi_{\mathrm{proj}}^{-1}$ 将目标端合法改动结构化回写至源原语 $p_{\mathrm{src}}$ 并更新双方水位线 |
| `unidit.detach` | 执行 $\mathrm{detach}(b)$：保留目标文件静态内容、剥离可选槽位定界符、置绑定为 `detached` 切断后续同步 |
| `unidit.exportSidecar` | 按需将指定文件或工作区的集中式 Sidecar 绑定记录导出为确定性 JSON 清单（供审计、外部备份或 Git 显式归档） |

**Gateway WS 实时推送事件**：
- `unidit.binding.stale`：当上游 $p_{\mathrm{src}}$ 发生实质语义变更（$h_{\mathrm{curr}} \neq h_{\mathrm{snap}}$）时，经 `whereUsed` 扇出推送给所有订阅对应 $F_{\mathrm{dst}}$ 的客户端；
- `unidit.binding.synced`：自动或人工同步/回写完成后广播最新状态与新 `h_snap`。

### 4.3 MCP 工具集与 `ue` CLI 映射

- **MCP 工具（`@uni/uni-mcp`）**：严格受现有 `UniMcpPolicy`（`--read-only` / `--allow` / `--deny`）约束：
  - 只读类（`access: 'read'`）：`union_unidit_extract`、`union_unidit_list_bindings`、`union_unidit_check_stale`、`union_unidit_export_sidecar`；
  - 写入类（`access: 'write'`）：`union_unidit_bind`、`union_unidit_sync`、`union_unidit_push_back`、`union_unidit_detach`。
- **`ue` CLI（`packages/uni-cli`）**：提供脚本化与 CI 校验命令族 `ue unidit`：
  - `ue unidit extract <pointer-or-path> [--symbol <name>] [--to md|ts|tex|um|udoc]`
  - `ue unidit bind <src-pointer> --dst <path> [--mode semantic|slot] [--policy one-way-auto|one-way-manual|two-way-lens|pinned]`
  - `ue unidit list [--dst <path>] [--status stale|conflict|clean]`
  - `ue unidit check [--dst <path>] [--fail-on-stale]`（适合 CI 或发布前检查）
  - `ue unidit sync [<binding-id> | --dst <path>] [--dry-run]`
  - `ue unidit push-back <binding-id>`
  - `ue unidit detach <binding-id>`
  - `ue unidit export [--dst <path>] [--out <file>]`

### 4.4 薄前端架构：`vscode-unidit` 演进

`vscode-unidit` 彻底剥离任何本地业务持久化，作为运行于人类边界 $\partial h$ 的纯薄客户端，经 `@uni/gateway-client`（HTTP `/rpc` + WS `/ws`）消费 `unidit.*` 能力，在保留既有快速补全与 Ghost 预览的同时升级为完整的跨制品活态协同界面：

1. **Vault 实体与范畴原语补全（升级 `completion/`）**：在现有 `[` `#` `@` `:` 触发补全基础上，支持直接按原语类型（代码符号 / 导图分枝 / 表切片 / 文献摘录）选择目标语法投影形式并触发 `unidit.bind` 落盘，自动建立 Sidecar 绑定而非一次性字符串粘贴。
2. **Ghost 预览与宏观绑定确认（升级 `ghost/`）**：保留高频宏与 Ghost 幽灵预判；当触发跨制品引用建议时，Ghost 预览同步提示将建立的绑定策略 $\sigma_{\mathrm{bind}}$ 与锚点轨道（$a_{\mathrm{sem}}$ / $a_{\mathrm{slot}}$）。
3. **范围装饰（Range Decorations）**：依据 `unidit.listBindings` 与 WS 事件，在编辑器中以非侵入式弱边框/行边槽（Gutter）区分受管片段状态——`clean`（柔和提示）、`stale`（温和提醒高亮）、`conflict`（警告高亮）、`pinned`（锁定徽章）。
4. **CodeLens 活态动作栏（Stale / Sync / Diff / Push-back / Detach）**：在每处受管片段首行动态渲染 CodeLens 操作：
   - 正常态：`UniDit: Bound (one-way-manual) · Inspect Source`
   - 陈旧态：`UniDit: Stale (Upstream changed) · [Sync] · [Diff] · [Pin] · [Detach]`
   - 双向态：`UniDit: Two-way Lens · [Sync ↓] · [Push Back ↑] · [Diff]`
   点击 `[Diff]` 直接基于 `unidit_snapshots` 与上游当前投影拉起 VSCode 原生双栏 Diff 视图，确认无误后一键应用。

---

## 5. 分阶段实施路线图（Phased Implementation Roadmap）

### Phase U1：`UniditSidecarEngine` 底座、协议契约与 `product.bake` 剥离钩子

1. 在 `DbKernel` 初始化管线中新增 `unidit_bindings` 与 `unidit_snapshots` 双表及索引，确立 `PointerKernel` 中 `unidit.binding` 节点与 `BINDS_FROM` / `BINDS_TO` 边契约。
2. 在 `packages/uniengine/src/unidit/` 实现 `UniditSidecarEngine`（零裸 `node:fs`）：覆盖 `extract` / `bind` / `listBindings` / `checkStale` / `sync` / `pushBack` / `detach` / `exportSidecar`，并集成 `canonical.ts` L1–L3 抗噪哈希比对与 `whereUsed` WS 扇出。
3. 在 `UniGateway` 注册 `unidit.*` 命名空间，同步扩展 `@uni/gateway-client`、`@uni/uni-mcp`（`union_unidit_*` 工具族）与 `packages/uni-cli`（`ue unidit` 命令族）。
4. 在 `packages/uniengine/src/product/` 的 `product.bake` 管线接入 $\beta_{\mathrm{strip}}$ 锚点剥离钩子（及可选陈旧校验），自证完成态 `product` 目录产出零 UniDit 标记残余。

### Phase U2：`vscode-unidit` 薄客户端升级（CodeLens / 装饰 / Diff Sync）

1. 将 `vscode-unidit` 接入 `@uni/gateway-client` 的 `unidit.*` RPC 与 `/ws` 订阅通道，实现无本地状态库的薄客户端驱动。
2. 交付编辑器范围装饰（`clean` / `stale` / `conflict` / `pinned`）、CodeLens 活态操作栏（`Sync` / `Diff` / `Push Back` / `Pin` / `Detach`）与绑定管理侧边栏视图。
3. 升级补全与 Ghost 插入流：支持「插入并绑定（Insert & Bind）」与「纯静态插入（Insert Detached）」双模式，打包 `.vsix` 并就地安装验证。

### Phase U3：`UniMap` 与 `UniOffice` 统一绑定采纳

1. 打通 `UniMap`（`.um` 导图节点与子树）与 `UniditSidecarEngine` 的 `two-way-lens` 双向绑定，实现导图分支 $\leftrightarrow$ Markdown 大纲跨制品双向同步与冲突可控。
2. 打通 `UniOffice`（`.udoc` / `.docx`）及 `UniData` 表切片的跨制品 Sidecar 绑定与集中式状态感知，并在 `product.bake` 导出时自动执行统一校验与 $\beta_{\mathrm{strip}}$ 剥离，彻底收敛全工作台的跨制品片段复用体验。
