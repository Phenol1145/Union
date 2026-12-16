# Union — 集成 Agentic 知识与创作工作台

**Union** 是一个集成的 Agentic 知识与创作工作台，旨在为人类与多形态 Agent 提供统一的知识生产、学习、创作与协作底座。其顶层本体论概念框架（生产流 $\text{Source} \to \text{Material} \to \text{Staging} \to \text{Product}$、$\text{Meta-Organization}$ 与拓扑闭包个体映射）见 [conceptual-framework.md](docs/design/conceptual-framework.md)。

---

## 1. 总体架构

Union 整体由 **Engine 后端**（绑定 `materials` / `workspace` / `product` 三物理目录）、**多类前端（MCP / VSCode Extensions / Desktop / `ue` CLI）** 以及衔接前后端的 **Gateway 路由层** 构成：

```mermaid
flowchart TB
    subgraph Humans ["人类用户（生产 / 学习 / Agent 调度）"]
        VSC["VSCode Extensions 前端<br/>(Union 0.2.6 薄客户端矩阵)"]
        Desk["Desktop 独立前端<br/>(独立桌面 UI 工作台)"]
        CLI["ue CLI<br/>(实例绑定与命令行控制)"]
    end

    subgraph ExtAgents ["外部 Agent 系统（不受 Engine 管控）"]
        EA["第三方 Agent / 外部 MCP Client"]
    end

    MCP["MCP 前端<br/>(面向外部 Agent 的协议入口)"]
    GW["Gateway 路由层<br/>(统一 RPC / WS 分发 · pointer.project · product.bake)"]

    subgraph Engine ["Engine 后端（三目录实例绑定）"]
        subgraph Subengines ["应用逻辑层（Subengines）"]
            direction LR
            SH["For Human<br/>materials / quote / map / office(unidata) / unidit / anki(cards) / lab / design / manager / 2d / 3d ..."]
            SA["For Agents<br/>ptc / lab / communication & memory ..."]
        end

        IA["内部 Agent 系统<br/>(PID 0 + Actor 监督树 + 受控会话元操作)"]

        subgraph Kernels ["基础设施与效应层（Kernels）"]
            KDB["DB Kernel<br/>(SQL ⇄ Cypher 双范式索引)"]
            KV["Vault Kernel<br/>(materials / workspace 受控对齐 · 硬忽略 product)"]
            KW["Web Kernel<br/>(网络访问)"]
            KP["Pointer Kernel<br/>(全局标识 · compose/decompose · pointer.project)"]
        end

        Subengines <--> IA
        Subengines -->|"调用 Kernel 产生副作用"| Kernels
    end

    MAT["materials (专用原料目录)<br/>默认同级 &lt;workspaceName&gt;-materials"]
    WS["workspace (受控编创区)<br/>历史别名 vaultRoot"]
    PROD["product (非受控成品目录)<br/>默认同级 &lt;workspaceName&gt;-product"]

    VSC <--> GW
    Desk <--> GW
    CLI <--> GW
    EA <--> MCP
    MCP <--> GW
    GW <--> Subengines
    KV <-->|"UniStorage 三空间对齐"| MAT
    KV <-->|"全权管理 & 3 层对齐"| WS
    GW -->|"product.bake 导出完成态静态产物"| PROD
```

### 核心构成

- **Engine 后端**：工作台的核心运行时与状态中枢，承载领域逻辑、受控内部 Agent 系统与底层 Kernels；每个运行时实例严格绑定并已落地互斥的三物理目录——**`materials`（`materialsRoot`，`UniStorage`〔兼容 `unimaterials.*`〕原料域）**、**`workspace`（`workspaceRoot`，受控编创域）** 与 **`product`（`productRoot`，非受控成品域）**。
- **Gateway 路由层**：前后端之间的统一网关（HTTP `/rpc` + WebSocket `/ws`），负责将来自各前端的请求路由至对应的 Subengine 或 Kernel 能力端点——涵盖过渡态按需多态投影 **`pointer.project`** 与跨越交付边界的完成态导出 **`product.bake`**。
- **VSCode Extensions / Desktop 前端**：面向人类的 IDE 内嵌入式与独立桌面工作台，消费过渡态活态投影并在需要时触发烘焙导出。Batch 2 交付后，原 `vscode-unimaterials` 已升级为 **`UniStorage`（`vscode-unimaterials/` / `union.unistorage@0.2.0`）** 统一三空间存储工作台（覆盖 `materialsRoot` $M_{\mathrm{dir}}$ / `workspaceRoot` $W$ / `productRoot` $P$，保持 `unimaterials.*` 兼容），协同纯化版 **`UniPapers`（`union.unipapers` 1.3.0）** 与 **`UniData`（`union.unidata` 0.3.1）** 作为薄客户端接入；**`UniAnki`（`union.unianki@0.4.0`）** 已升级支持 M:N Lectures 课程绑定、Custom Templates 自定义模板、防抖自动保存与 BottomPanel 底部条；**`UniLab`（`union.unilab@0.1.0`）** 作为工具调用可观测性与交互式 Notebook 三标签工作台纳入；**`UniDesign`（`union.unidesign@0.1.1`）**（含实时 SVG 设计工作室）与 **`UniManager`（`union.unimanager@0.1.0`）** 作为开放标准设计与项目冲刺管理薄客户端纳入 **`Union`（`0.2.6`）** 扩展包。
- **`ue` CLI**：面向命令行与运维管理的控制入口，负责实例启停、注册表发现及 `materials`（`--materials` / `UNI_MATERIALS_ROOT`）、`workspace`（兼容 `--vault` / `vaultRoot`）与 `product`（`--product` / `UNI_PRODUCT_ROOT`）三目录实例绑定配置。
- **MCP 前端（`@uni/uni-mcp`）**：面向外部 Agent 的标准协议前端，将 Engine 能力以受策略约束的 MCP 形式对外暴露。

---

## 2. 双轨 Agent 体系

Union 同时容纳 **Engine 内部** 与 **Engine 外部** 两类 Agent 系统，二者在治理边界上有明确区分：

| 维度 | 内部 Agent 系统（Internal / Managed） | 外部 Agent 系统（External / Unmanaged） |
|---|---|---|
| **运行位置** | 位于 Engine 内部 | 位于 Engine 外部 |
| **管控关系** | **接受 Engine 管控**（生命周期、调度、权限与状态由 Engine 统一治理） | **不接受 Engine 管控** |
| **交互方式** | 直接依托 Engine 内部 `For Agents` Subengines 协作运行 | 通过 **MCP 前端** 经由 Gateway 与 Engine 交互 |
| **与人类的关系** | 人类通过 Desktop UI / VSCode 插件直接编排与调度 | 作为外部协作方按协议访问工作台上下文与能力 |

---

## 3. Engine 内部层次

Engine 内部严格划分为 **应用逻辑层（Subengines）** 与 **基础设施与效应层（Kernels）** 两层。

> **调用与副作用规则**：前端通过 **Gateway** 访问 **Subengine**；**Subengine** 负责领域逻辑编排，通过调用 **Kernel** 产生底层副作用（数据库、文件系统、网络与指针图变更）。

### 3.1 应用逻辑层（Subengines）

按服务对象划分为两大类（可持续扩展）：

- **For Human（面向人类生产与学习）**
  - `materials subengine`（**UniStorage**，`vscode-unimaterials/` / `union.unistorage@0.2.0`，已实现，向下兼容 `UniMaterials` / `unimaterials.*`）：统一三空间存储枢纽（Materials $M_{\mathrm{dir}}$ / Workspace $W$ / Product $P$）与跨模态复合原料库管理（`MaterialsSubengine` + `materials.*` RPC + `@uni/uni-mcp` `union_material_*` + `ue material` CLI + `vscode-unimaterials/` 工作台，支持 `Source -> Material` 摄取、标签 `SUBTAG_OF` DAG、静态/智能合集、附件与摘录复合、去重与聚类，统合文献管理与多模态资产管理，详见 [unimaterials-architecture.md](docs/design/unimaterials-architecture.md)）
  - `quote subengine` & **纯化版 `UniPapers`（`union.unipapers` 1.3.0，已实现）**：学术文献解析（Crossref/arXiv）、摘录与引用格式溯源作为后端底座与 `materials subengine` 协同；前端 `UniPapers` 已纯化为专注 PDF 阅读批注与 Product 产物生成器（双向持久化至 `materials.*` / `quote.excerpt`，一键导出 `.annotations.md` / `.annotations.json` 至非受控 `productRoot`）
  - `map subengine`：思维导图、知识图谱与可视化建模
  - `office subengine`（**UniOffice**〔含 v0.3.1 侧边栏工作台与底部缩略图预览条〕+ **UniData**〔`union.unidata` 0.3.1，已实现〕）：文档、表格、幻灯片创作，以及收敛纯化后的结构化数据库伴侣（TableDB、GraphDB、SQL/openCypher 查询控制台、`:::live-table` 活块绑定、OOXML `.xlsx` 导出至 `productRoot` 与旧文献/网页/素材桶一键迁至 `UniStorage`）
  - `unidit subengine`（**UniDit**）：跨产物多态碎片 Sidecar 与更新绑定引擎（集中式 `kernels.db` Sidecar 缓存、L1–L3 范畴原语提取、跨语法函子投影、双轨宿主锚定与 `one-way / two-way-lens / pinned` 同步契约，与 `UniStorage` / `UniData` 严格正交，详见 [unidit-sidecar-architecture.md](docs/design/unidit-sidecar-architecture.md)）
  - `card subengine`（**UniAnki**，`union.unianki@0.4.0`）：间隔重复记忆卡与主动学习；由 `AnkiNativeStore`（`packages/uniengine/src/cards/ankiBridge.ts`）与常驻 Python/Rust 守护进程 `ankiWorker.py`（基于 `~/.union/venv` 中的官方 `anki==26.9.4`）驱动，默认启用 FSRS 调度并将集合存储于 `.unimap/anki/collection.anki2`（保留纯 TS `UniCardsStore` 兜底），支持 `.apkg` 导入及导出至非受控 `productRoot`，暴露 `anki.*` 与向下兼容的 `cards.*` Gateway RPC 命名空间；前端薄客户端提供 M:N Lectures 课程绑定、Custom Templates 自定义模板、防抖自动保存（Debounced Auto-Save）与 BottomPanel 底部条
  - `lab subengine`（**UniLab**，`union.unilab@0.1.0`，已实现）：智能体工具调用可观测性与交互式 Notebook 工作台（`LabService` / `LabTraceStore` / `LabNotebookService`，详见 `packages/uniengine/src/lab/`）；依托 `DbKernel`（`lab_tool_traces` 表）采集 `ptc` / `agent_tool` / `mcp` / `notebook` 调用轨迹并经 Gateway WS 广播 `lab.trace.recorded`，提供成功率与 `avg`/`p50`/`p95` 分位统计、标准 `nbformat` v4 `.ipynb` 读写与单元格执行，以及将轨迹合成为 `.ipynb` 导出至 `productRoot`；暴露 `lab.*` Gateway RPC（`lab.health` / `lab.listTraces` / `lab.recordTrace` / `lab.clearTraces` / `lab.analytics` / `lab.listNotebooks` / `lab.openNotebook` / `lab.saveNotebook` / `lab.executeCell` / `lab.exportTracesAsNotebook`）、`ue lab <health|traces|analytics|sessions|export-nb>` CLI、`@uni/uni-mcp` `union_lab_*` 工具（`union_lab_traces` / `union_lab_analytics` / `union_lab_export_notebook` / `union_lab_execute_cell`）及 `vscode-unilab` 三标签工作台（`Traces`、`Analytics`、`Notebook` + Variable Inspector）
  - `design subengine`（**UniDesign**，`union.unidesign@0.1.1`，已实现，基于 **Penpot** / 原代号 OpenPot）：基于开放 Web 标准（SVG / CSS Grid & Flexbox / HTML / W3C Design Tokens）的实时 SVG 设计工作室（Live SVG Studio）与组件令牌引擎（`DesignSubengine` / `DesignStore` / `svgEngine.ts` / `tokenEngine.ts` / `PenpotBridge` / `DesignBakeService`，详见 `packages/uniengine/src/design/` 与 [unidesign-architecture.md](docs/design/unidesign-architecture.md)）；在 `DbKernel` + `PointerKernel` 中管理 `design.file` / `design.page` / `design.board` / `design.component` / `design.token_set` 实体，支持实时 SVG 画布编辑与渲染、W3C DTCG 令牌解析/WCAG 对比度校验与 CSS/Tailwind/TS/W3C 投影、可选 Penpot REST 桥接及向非受控 `productRoot` 烘焙输出静态 SVG / CSS Tokens / HTML 规范；对外暴露 `design.*` Gateway RPC（含 `design.updated` WS 广播）、`ue design <health|init|list|tokens|penpot|bake>` CLI、`@uni/uni-mcp` `union_design_*` 工具（`union_design_list` / `union_design_inspect` / `union_design_board_upsert` / `union_design_component_upsert` / `union_design_tokens_get` / `union_design_tokens_set` / `union_design_where_used` / `union_design_bake`）及 `vscode-unidesign` 薄客户端
  - `manager subengine`（**UniManager**，`union.unimanager@0.1.0`，已实现，基于 **Plane**）：本地优先 Plane 兼容项目与冲刺周期管理中枢（`ManagerSubengine` / `ManagerStore` / `ManagerGraphQueries` / `PlaneConnector` / `handlePlaneWebhook` / `ManagerAgentBridge` / `ManagerBakeService`，详见 `packages/uniengine/src/manager/` 与 [unimanager-architecture.md](docs/design/unimanager-architecture.md)）；在 `DbKernel` + `PointerKernel` 内管理 Projects / Issues（`KEY-123`）/ Comments / Cycles / Modules / Milestones，支持 `BLOCKS` 变长路径 Cypher 阻塞链与关键路径检索、`manager.agentDispatch` 向 `UniAgents` 投递任务上下文、可选 Plane REST 同步与 Gateway `POST /webhooks/plane` HMAC-SHA256 实时桥接（广播 `manager.updated` WS 事件）及向 `productRoot` 烘焙导出状态报告/燃尽快照/Release Notes；对外暴露 `manager.*` Gateway RPC、`ue manager <health|project|issue|cycle|module|milestone|link|plane|bake>` CLI、`@uni/uni-mcp` `union_manager_*` 工具（`union_manager_project_list` / `union_manager_issue_list` / `union_manager_issue_get` / `union_manager_issue_create` / `union_manager_issue_update` / `union_manager_cycle_summary` / `union_manager_link_add` / `union_manager_trace_links` / `union_manager_dispatch_agent` / `union_manager_bake`）及 `vscode-unimanager` 薄客户端
  - `2d subengine`：2D 绘画与平面创作
  - `3d subengine`：3D 建模与空间创作
- **For Agents（面向内部 Agent 能力底座）**
  - `ptc subengine`（**Persistent IPython PTC**，已实现）：程序化工具调用（Programmatic Tool Calling）与代码执行；由 `MatrixRunner` 与 `PersistentIpythonPool`（`packages/uniengine/src/ptc/ipythonBridge.ts` + `ipythonWorker.py`）基于 `~/.union/venv`（`IPython` + `nbformat`，自动回落 `python3` / `subprocess`）按 `sessionId` 维护常驻 Python `InteractiveShell` 会话，支持富文本/图表输出（`text/plain`、`text/html`、`text/markdown`、`image/png` Base64）与变量检视，暴露 `ptc.*` Gateway RPC（`ptc.execute` / `ptc.health` / `ptc.listSessions` / `ptc.inspectVars` / `ptc.resetSession` / `ptc.closeSession`）与 `union_ptc_execute` / `union_ptc_health` MCP 工具，并与 `LabSubengine` 协同自动沉淀工具调用轨迹
  - `communication & memory subengine`：Agent 间通信、上下文流转与长期记忆

### 3.2 基础设施与效应层（Kernels）

Engine 最底层由四个 Kernel 构成，统一收口系统对外部世界与全局对象图的副作用。Kernel 之间并非绝对孤立，而是允许可控的**有向协作**（如 Pointer Kernel 依托 DB Kernel 维护双范式索引，并与 Vault Kernel 对齐文件结构）：

1. **DB Kernel**：连接与封装数据库存储与查询，同时提供表达能力等价的**两种索引范式**以适配不同检索模式：
   - **关系型索引（SQL）**：面向集合过滤、聚合统计、表格视图与强结构化扫描；
   - **图类型索引（Cypher）**：面向多跳路径遍历、子图模式匹配、血缘溯源与跨模态关联查询。
2. **Vault Kernel**：连接与封装专用原料目录 `materials`（`materialsRoot`，默认同级 `<workspaceName>-materials`）与受控编创工作区 `workspace`（`workspaceRoot`，历史别名 `vaultRoot`）。`Vault Kernel` 协同 `UniMaterials` 纳管 `materials` 内的原始素材，全权管理 `workspace` 自身及其内部的全部目录与文件（遵循 3 层 Pointer 对齐），并对非受控的成品输出目录 `product`（`productRoot`，默认同级 `<workspaceName>-product`）保持严格隔离——`productRoot != workspaceRoot`、`workspaceRoot` 绝不嵌套于 `productRoot` 内，若 `productRoot` 被置于受控目录内部则由 `Vault Kernel` 执行硬忽略（Hard-Ignore）。
3. **Web Kernel**：连接与封装外部网络访问能力。
4. **Pointer Kernel**：基于 DB Kernel 的双范式索引，提供全局唯一寻址、结构化 `compose` / `decompose` 与多态投影原语 `pointer.project`（支撑过渡态实时渲染与 `product.bake` 导出求值，详见第 4 节）。

---

## 4. Pointer Kernel：全局唯一标识、双范式索引与结构对齐

系统内所有数据项均通过 **全局唯一标识符（Pointer）** 进行表示。在知识与创作场景中，大量数据具有清晰的层级与组合结构，且底层数据在不同上层结构之间天然需要复用。

### 4.1 `compose` / `decompose`：函数式构造与子图抽象

借鉴 **Lean 4** 与 **函数式编程** 中结构构造与解构的思想，Pointer Kernel 不仅提供标识符映射，还提供一对对偶原语。从图数据库视角看，二者本质上是 **子图 $\leftrightarrow$ 节点的抽象与反抽象**：

- **`compose`（组合构造 / 子图 → 节点抽象）**：将一个包含多个已有 Pointer 节点及其内部拓扑关系的**子图**，按结构规则抽象封装为更高层级的**单个结构化节点**并赋予新的全局唯一 Pointer，实现底层数据的跨结构共享复用而非冗余拷贝。
- **`decompose`（解构查阅 / 节点 → 子图反抽象）**：将任意结构化节点反抽象展开为其背后的**子图**，查阅其底层组成成分与内部关系，使跨 Subengine 的引用溯源与多尺度浏览成为可能。

### 4.2 基于关系型与图类型双范式等价索引

关系型数据库与图数据库在表达能力上等价，差异仅在于适用的检索模式。Pointer Kernel 建立在 DB Kernel 的**关系型（SQL）**与**图类型（Cypher）**双范式等价索引之上：

- 写入与 `compose` 操作保证两种范式索引的语义等价；
- 读取与检索时，上层 Subengine 或 Agent 可按场景自由选用 **SQL**（结构化过滤/聚合）或 **Cypher**（多跳遍历/子图匹配）。

### 4.3 `materials` / `workspace` / `product` 三目录绑定与 3 层结构对齐

`UniEngine` 实例与 `ue` CLI 绑定 **专用原料 `materials`（`materialsRoot`，默认同级 `<workspaceName>-materials`，支持 `--materials` / `UNI_MATERIALS_ROOT`）**、**受控编创 `workspace`（`workspaceRoot`，历史别名 `vaultRoot`）** 与 **非受控交付 `product`（`productRoot`，默认同级 `<workspaceName>-product`，支持 `--product` / `UNI_PRODUCT_ROOT`）** 三物理目录：

- **专用原料域 `materials`（$M_{\mathrm{dir}}$）**：由 `UniStorage`（兼容 `unimaterials.*`）与 `VaultKernel` 共同纳管原始素材（PDF、图片、音视频、字体、网页快照与未烘焙设计灵感资产），纳入 `Pointer Kernel` 编址与内容去重索引；
- **受控编创域 `workspace`（$W$）的 3 层 Pointer 对齐**：`Vault Kernel` 全权管辖 `workspace` 自身及其内部目录/文件（`.um`、`.udoc`、`.ipynb`、Office 工作文档、源码、`.unimap/kernels.db`、`.unimap/anki/collection.anki2`、活跃设计规范/Token 与项目冲刺工作态）——目录（`vault.dir`）$\leftrightarrow$ 文件（`vault.file`）$\leftrightarrow$ 文件内结构（经 `registerFileSubgraph` 按需懒展开为章节、导图节点、摘录、源码符号或数据记录），统一纳入 `Pointer Kernel` 与 `DB Kernel` 双范式索引；
- **非受控交付域 `product`（$P$）的互斥隔离不变式**：`product` 专用于存放完成态导出物（UniPapers `.annotations.md`/`.annotations.json`、UniAnki `.apkg`、UniLab 轨迹导出 `.ipynb`、UniOffice 导出、UniDesign 烘焙 SVG/PNG/PDF/CSS Tokens/HTML 规范、UniManager 发布说明/燃尽快照/状态周报与 `product.bake` 产物），不被 Kernels 索引或分配 Pointer；强制满足 `productRoot !== workspaceRoot`、`productRoot !== materialsRoot` 且 `workspaceRoot` 绝不嵌套于 `productRoot` 之内；若用户显式将 `productRoot` 置于受控目录子目录中，`VaultKernel` 将对其实施硬忽略（跳过扫描、监听与对齐）。

### 4.4 统一范畴模型、唯一标准型与语法文本范畴化

系统内的多模态结构化数据均抽象为同一套「对象集合 + 态射集合」带标箭图 $\mathcal{G} = (O, M, \mathrm{dom}, \mathrm{cod}, \lambda_O, \lambda_M)$，并在 `Pointer Kernel` 中同时维护**历时演化身份（`ptr:<ulid>`）**与**共时语义等价类（`canonical_hash = H(NF(x))`）**：

- **UniMap（树/图范畴）**：节点为对象、树状分枝为组合态射，通过自底向上的 **Merkle-AHU 递归规范编码**（区分无序集合分支与有序序列分支）得到字节级唯一标准型，消除随机 ID、画布坐标、`.um`/`.mmd` 写法与无关兄弟顺序差异；
- **UniAnki（原 UniCards，二分键值映射范畴）**：对象划分为键集合与值集合的无交并 $K \sqcup W$，将所有卡型（`basic` / `basic-reversed` / `cloze`）统一展开为最小原子记忆映射态射集，消除卡型语法糖、录入顺序与 FSRS 调度态噪声；
- **含跨边/环的一般箭图**：通过 1-WL 颜色细化与局部规范标号（Canonical Labeling）生成唯一标准型；
- **有语法约束的文本（代码、`.md` 等）**：经语法解析（AST）提取树状组合态射 $E_{\text{syn}}$、经语言服务（LSP）补充跨节点/跨文件语义态射 $E_{\text{sem}}$；在工程上以 **L1（排版无关）+ L2（De Bruijn 索引消除局部命名 $\alpha$-等价）+ L3（无关声明序）** 定义结构标准型，并以 Symbol / Section 级按需懒物化接入 `Pointer Kernel`。

详细形式化定义、符号对照表与接口契约见 [canonical-category-architecture.md](docs/design/canonical-category-architecture.md)。

### 4.5 过渡态多态投影（`pointer.project`）与完成态导出边界（`product.bake`）

- **过渡态（Staging / Vector）**：在 `workspace` 内编辑与浏览时，上层 Subengine 与前端持有矢量式多态引用三元组 `<pointerId, projection, params>`（`pointerRef`），经 Gateway 调用 `pointer.project` 按需渲染活态视图，绝不改写底层 `Material` 或提前展平所引用的跨模态结构；同时由 **`unidit subengine`** 维护跨产物碎片投影的集中式 Sidecar 缓存、双轨宿主锚点（零侵入语义锚点 + 可剥离槽位锚点）与 `canonical_hash` 驱动的更新绑定契约。
- **完成态（Product / Baked）**：跨出系统边界交付时，通过 Gateway / CLI 调用 `product.bake` 将过渡态中的全部活态 `pointerRef` 递归求值内联，并同步刷新且剥离全部 UniDit 槽位锚点标记，输出完全自包含、零内部残留的静态产物（Markdown / Mermaid / JSON / HTML）落盘至非受控的 `product` 目录。

---

## 5. 内部 Agent 治理模型：PID 0、Actor 监督树与会话元操作

为保证内部受控 Agent 长期稳定运行、可跟随底层内核更新且支持人与 Agent 共同操作会话本身，Engine 内部建立三层治理模型：

1. **PID 0 零依赖检修进程**：运行于外层 Engine，绝不依赖目标 Agent 内核，已落地接入官方 **`@deepseek-ai/dsh@0.2.2-rc.5`**（`packages/uniengine/src/agents/dshKernel.ts`：`union-micro-kernel` 白名单 Profile + Blue/Green `slot-a` / `slot-b` 槽位切换），负责心跳探活、双槽位版本预检/排空切换、失败秒级自动回滚（PID 0 auto-rollback）与应急修复，防止内核崩溃导致系统锁死。
2. **Actor 监督树（PID 1）与 `.um` 缩进大纲操作**：将每个 Agent 会话抽象为带邮箱与检查点的进程；父进程 $S$ 启动子进程 $P$ 时记录 `S --SUPERVISES--> P` 血缘，支持 `renameSlot`、`reparentSlot`（含严格环路拒绝）、`exportSupervisionUm` / `syncSupervisionFromUm` 双向 `.um` 缩进监督树编辑（`Tab` 新建下级子节点 / `Enter` 新建同级节点）；当 $P$ 崩溃或超限时向 $S$ 投递结构化 `EXIT` 信号，结合确定性重启限流与父进程语义级自愈决策实现故障恢复。
3. **会话元操作代数（`Slot / Epoch` + 3 级 `Urgency` + `compact`）**：
   - 将稳定逻辑槽位（`SessionSlot`）与不可变运行纪元（`SessionEpoch`，包含驱动模型与 `skills/plugins/mcp/tools` 环境规格）分离；
   - `deliver` 与 `stop` 统一采用 3 级紧急度：`immediate`（立刻打断）、`step`（当前微步/工具边界介入，对应 `steer`）、`turn`（整轮自然结束后介入，对应 `followUp`）；
   - **属性变换流水线（`transform`）**：任何模型或环境变更均须加过渡锁邮箱缓冲，严格执行 `确保活动停止 -> compact -> 归档旧纪元 -> 生成新纪元替代旧槽位位置`，并在 `Pointer Kernel` 写入 `SUPERSEDES` 边；
   - **独立复制（`fork`）**：基于任意活跃会话或归档历史纪元单独调用 `compact`（支持 `identity` / `agentic` / `pointer_fold`）派生全新槽位，写入 `FORKED_FROM` 边。

---

## 6. 文档演进

> 本文档为 Union 的顶层架构锚点，顶层概念框架见 [conceptual-framework.md](docs/design/conceptual-framework.md)，UniStorage（原 UniMaterials）与 UniData 职责分拆架构见 [unimaterials-architecture.md](docs/design/unimaterials-architecture.md)，UniDit 跨产物碎片 Sidecar 与更新绑定架构见 [unidit-sidecar-architecture.md](docs/design/unidit-sidecar-architecture.md)，UniDesign（基于 Penpot）立项架构见 [unidesign-architecture.md](docs/design/unidesign-architecture.md)，UniManager（基于 Plane）立项架构见 [unimanager-architecture.md](docs/design/unimanager-architecture.md)，其余详细专题规范沉淀于 `docs/design/`。
