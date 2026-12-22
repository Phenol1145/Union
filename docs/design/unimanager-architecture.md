# UniManager 架构设计：基于 Plane 的开源项目管理中枢与四内核协同

> **立项定位**：**UniManager** 基于开源项目管理平台 **Plane**（`github.com/makeplane/plane`）的领域本体与 API 契约构建，遵循 Union **$M_{\mathrm{dir}} \to W \to P$ 三目录绑定体系**（`materialsRoot` / `workspaceRoot` / `productRoot`），旨在为人类创作者与受控 Agent 集群提供统一的工作项（Issues）、冲刺周期（Cycles）、里程碑模块（Modules）、多维视图与自主任务闭环中枢。

顶层本体论背景参见 [conceptual-framework.md](conceptual-framework.md)，唯一标准型理论参见 [canonical-category-architecture.md](canonical-category-architecture.md)，UniMaterials 架构参见 [unimaterials-architecture.md](unimaterials-architecture.md)，UniDit Sidecar 架构参见 [unidit-sidecar-architecture.md](unidit-sidecar-architecture.md)，系统总览参见 [DESCRIPTION.md](https://github.com/Phenol1145/Union/blob/main/DESCRIPTION.md)。

---

## 0. 符号对照表（Notation Reference Table）

| 符号 | 类型 / 域 / 签名 | 含义 |
| :--- | :--- | :--- |
| $U,\; S$ | $S \subseteq U$ | 封闭全集宇宙（$U$）与 Union 生产系统（$S$），与 [conceptual-framework.md](conceptual-framework.md) 一致 |
| $M_{\mathrm{dir}}$ | 原料根目录（`materialsRoot`） | `UniMaterials` 管辖的专用原料目录（默认同级 `<workspaceName>-materials`，可经 `--materials` / `UNI_MATERIALS_ROOT` 配置），存放原始论文 PDF、参考媒体、网页快照等项目需求源头材料 |
| $W$ | 受控编创根目录（`workspaceRoot`） | 受控 Staging / Authoring 目录，承载 `.um`、`.udoc`、Office 工作文档、源码、`.unimap/kernels.db`、`.unimap/anki/collection.anki2` 以及活跃项目/冲刺工作态 |
| $P$ | 非受控成品根目录（`productRoot`） | 非受控 Baked Deliverables 目录（默认同级 `<workspaceName>-product`，可经 `--product` / `UNI_PRODUCT_ROOT` 配置），专用于存放 `product.bake` 产出的状态周报、Sprint 燃尽快照与 Release Notes |
| $\partial S_{\mathrm{in}},\; \partial S_{\mathrm{out}},\; \partial h$ | 系统与主体边界 | $\partial S_{\mathrm{in}}$ 为外部输入/Webhook 摄取边界；$\partial S_{\mathrm{out}}$ 为交付边界；$\partial h$ 为人类交互边界 |
| $S_{\mathrm{trans}},\; S_{\mathrm{done}}$ | $\text{Staging} / \text{Product}$ | $S_{\mathrm{trans}}$ 为位于 $W$ 的活跃规划与调度态；$S_{\mathrm{done}}$ 为跨出 $\partial S_{\text{out}}$ 烘焙固化至 $P$ 的静态报告与发布说明 |
| $\pi_{\mathrm{proj}}$ | $\mathrm{Pointer} \times \mathrm{Projection} \times \mathrm{Params} \to \mathrm{View}_{\mathrm{live}}$ | 多态投影算子（`pointer.project`），按需将项目工作项、看板与燃尽数据投影至 `UniOffice` / `UniMap` / 终端 |
| $\beta_{\mathrm{bake}}$ | $S_{\mathrm{trans}} \xrightarrow{\;\partial S_{\text{out}}\;} S_{\mathrm{done}}$ | 烘焙固化算子（`product.bake`），向非受控 `productRoot`（$P$）输出静态状态周报、燃尽快照与发布说明 |
| $h_{\mathrm{canon}}$ | `canonical_hash` $= H(\mathrm{NF}(x))$ | 规范化状态摘要，消除临时排序与易变时间戳，支撑双向同步幂等性检验 |
| `manager.project` | `PointerNode`（`manager://project/<key>`） | 项目根节点，定义键值前缀（如 `UNI`）、状态工作流、标签词表与外部 Plane 映射 |
| `manager.issue` | `PointerNode`（`manager://issue/<KEY-123>`） | 核心工作项（Issue / Work Item），承载状态、优先级、经办人（人类或 Agent `SessionSlot`）、估点与父子关系 |
| `manager.cycle` | `PointerNode`（`manager://cycle/<key>/<id>`） | 时间盒冲刺周期（Sprint / Cycle），聚合目标工作项并追踪燃尽进度 |
| `manager.module` | `PointerNode`（`manager://module/<key>/<id>`） | 功能模块 / 专题交付包（Module），跨越多个 Cycle 组织同一主题的工作项集合 |
| `manager.milestone` | `PointerNode`（`manager://milestone/<key>/<id>`） | 关键节点里程碑（Milestone），锚定目标交付日期与验收门禁 |
| `IMPLEMENTS` | `PointerEdge`（语义实现边） | 表示工作项或模块实现了特定 `UniMap` 节点、`UniOffice` PRD 章节或 `UniDesign` 画板规格 |
| `BLOCKS` | `PointerEdge`（依赖阻塞边） | 表示前置 `manager.issue` / `manager.milestone` 阻塞后续任务或设计/构建环节（支持变长路径关键链分析） |
| `DERIVED_FROM` | `PointerEdge`（血缘派生边） | 表示工作项从位于 $M_{\mathrm{dir}}$ 的原始论文/网页材料、会议纪要、`UniMap` 分支或父任务拆解派生而来 |

---

## 1. Plane 核心架构与领域本体

### 1.1 Plane 架构与核心领域对象

**Plane** 是现代开源工程项目与产品管理平台，其工程架构与领域模型为 `UniManager` 提供了清晰的参考规范：

1. **Plane 后端与异步体系**：
   - **Web 与 API 层**：前端基于 **Next.js**，后端基于 **Django REST Framework（DRF）** 提供标准化的 Workspace / Project / Issue / Cycle / Module REST API；
   - **存储与异步总线**：核心关系数据驻留于 **PostgreSQL**，高频会话与看板状态缓存使用 **Redis**，长耗时统计计算、导入导出与 **Webhook** 事件投递由 **Celery** 异步 Worker 承担。
2. **Plane 核心领域本体（9 类核心概念）**：
   - **Workspaces & Projects**：工作空间统领多个强前缀标识的项目（如 `UNI`、`DES`）；
   - **Issues / Work Items**：原子工作单元，包含序列号（`KEY-123`）、多态状态组（`backlog` / `unstarted` / `started` / `completed` / `cancelled`）、优先级（`urgent` / `high` / `medium` / `low` / `none`）、标签（Labels）、负责人（Assignees）、估点（Estimate）与父子层级；
   - **States & Labels**：项目级可配置状态机与多对多分类标签；
   - **Cycles（Sprints）**：固定时间窗口的迭代周期，自动统计计划范围、已完成与燃尽曲线；
   - **Modules（Milestones）**：按功能域或交付主题组织的逻辑工作包（与时间盒正交），并配合显式日期锚点的 Milestones；
   - **Views & Pages**：持久化的分面过滤视图（Kanban / List / Calendar / Spreadsheet / Gantt）与协作文档页（Pages）。

### 1.2 适配原则与 Union 内核及三目录治理边界

1. **Local-First Plane 兼容引擎 + 可选外部镜像**：与 `UniDesign` 一致，Union 不强迫用户必须先部署 PostgreSQL + Redis + Celery + Django 的重型 Docker 栈才能管理项目。`ManagerSubengine` 默认在 `DbKernel`（SQLite + openCypher，落盘于 $W$ 内的 `.unimap/kernels.db`）与 `PointerKernel` 中直接实现完整 Plane 兼容领域模型，同时通过 `WebKernel` 对接自托管 Plane REST API 与 Webhook 同步。
2. **三目录职责映射（$M_{\mathrm{dir}} \to W \to P$）**：
   - 位于 **`materialsRoot`（$M_{\mathrm{dir}}$）** 的原始研究 PDF、参考图与网页快照通过 `DERIVED_FROM` 边作为任务的需求依据或调研材料；
   - 位于 **`workspaceRoot`（$W$）** 的活跃规划状态、Sprint 队列以及正在编创的 `.um` / `.udoc` / 源码 / `UniDesign` 规范作为过渡态工作对象被实时调度；
   - 面向干系人交付的状态报告、Sprint 燃尽快照与 Release Notes 经 `product.bake` 落盘至非受控 **`productRoot`（$P$）**。
3. **组织与主体模型对齐**：在 `conceptual-framework.md` 的 $\mathcal{O} = \langle A, H, R \rangle$ 元组织框架下，Plane 的 `Assignees` 泛化为 Union 主体引用——既可指派给人类用户（$H$），也可直接指派给受控内部 Agent `SessionSlot`（$A$），形成人机混编的统一任务队列。
4. **无副作用越界**：`ManagerSubengine` 仅通过 `DbKernel`、`PointerKernel`、`VaultKernel` 与 `WebKernel` 工作；`vscode-unimanager` 与 Desktop 前端作为薄客户端，全部经 `@uni/gateway-client` 消费接口。

---

## 2. 四内核与跨模块协同拓扑（$M_{\mathrm{dir}} \to W \to P$）

```mermaid
flowchart TB
    ExtPlane["External Plane Server (U \\ S)<br/>Next.js · DRF · PG · Redis · Celery<br/>REST API & Webhooks"]

    subgraph MatDir ["materialsRoot (M_dir: &lt;workspaceName&gt;-materials)"]
        Mat["UniMaterials / UniPapers<br/>原始论文 PDF · 网页快照 · 参考媒体"]
    end

    subgraph WorkDir ["workspaceRoot (W: Staging / Authoring)"]
        subgraph Engine ["UniEngine: ManagerSubengine (S_trans)"]
            Mgr["ManagerSubengine<br/>Project · Issue · Cycle · Module · Milestone"]
            Conn["Plane Connector & Webhook Listener<br/>(经 WebKernel / Gateway 受控接入)"]
            Mgr <--> Conn
        end

        subgraph Kernels ["Union 4 Kernels"]
            PK["PointerKernel<br/>manager://project|issue|cycle|module|milestone<br/>IMPLEMENTS · BLOCKS · DERIVED_FROM"]
            DBK["DbKernel (.unimap/kernels.db)<br/>SQL 聚合看板/燃尽 + openCypher 阻塞链遍历"]
        end

        subgraph CrossModules ["跨模块协同域 (Staging)"]
            Map["UniMap<br/>路线图节点 (.um)"]
            Office["UniOffice<br/>PRD / 技术方案 (.udoc)"]
            Data["UniData<br/>指标与吞吐台账"]
            Design["UniDesign<br/>设计画板 / Token"]
            Agents["UniAgents<br/>SessionSlot 自主执行闭环"]
        end
    end

    subgraph ProdDir ["productRoot (P: &lt;workspaceName&gt;-product)"]
        Prod["Product (S_done)<br/>状态周报 · Sprint 燃尽快照 · Release Notes"]
    end

    Mat -->|"DERIVED_FROM / π_proj 引用依据"| PK
    ExtPlane <-->|"∂S_in 双向镜像同步"| Conn
    Mgr <--> Kernels
    PK <-->|"IMPLEMENTS / DERIVED_FROM"| Map
    PK <-->|"IMPLEMENTS / π_proj"| Office
    DBK <-->|"SQL / Cypher 活态视图"| Data
    PK <-->|"IMPLEMENTS / BLOCKS"| Design
    Mgr <-->|"派发任务 / 回写状态"| Agents
    Kernels -->|"product.bake (β_bake)"| Prod
```

### 2.1 `PointerKernel` 与 `DbKernel` 数据模型

| Pointer `kind` | 稳定别名格式 | 核心属性（`props`） | 语义角色 |
| :--- | :--- | :--- | :--- |
| `manager.project` | `manager://project/<key>` | `key`（如 `UNI`）、`name`、`description`、`issueSeqCounter`、`workflowStates`、`planeProjectId`、`syncMode` | 项目根聚合节点，统一管理编号序列与状态机定义 |
| `manager.issue` | `manager://issue/<KEY-123>` | `identifier`、`title`、`descriptionMd`、`stateGroup`、`stateName`、`priority`、`labels`、`assigneeRefs`、`estimatePoints`、`dueDate`、`planeIssueId` | 原子工作项，支持 `parent` 父子拆分与人机联合指派 |
| `manager.cycle` | `manager://cycle/<key>/<id>` | `name`、`startDate`、`endDate`、`status`（`upcoming \| active \| completed`）、`goal`、`planeCycleId` | 时间盒冲刺周期，用于按周/双周追踪交付节奏 |
| `manager.module` | `manager://module/<key>/<id>` | `name`、`leadRef`、`status`（`backlog \| planned \| in-progress \| paused \| completed`）、`targetDate`、`planeModuleId` | 跨越迭代周期的功能模块包 |
| `manager.milestone` | `manager://milestone/<key>/<id>` | `name`、`targetDate`、`gateCriteria`、`status`、`planeMilestoneId` | 关键时间节点与质量验收门禁 |

- **`compose` / `decompose` 结构关系**：
  - `manager.project --CONTAINS--> manager.cycle | manager.module | manager.milestone | manager.issue`；
  - `manager.issue --CONTAINS--> manager.issue`（父子工作项严格 DAG 校验，禁止循环嵌套）；
  - `manager.cycle --CONTAINS--> manager.issue` 与 `manager.module --CONTAINS--> manager.issue` 允许同一个 `manager.issue` 同时归属某个迭代周期与某个功能模块。
- **双范式检索优势**：
  - **SQL 范式**：毫秒级完成看板按列分组（`GROUP BY stateName`）、冲刺故事点汇总、逾期任务扫描与多维筛选；
  - **openCypher 范式**：沿 `BLOCKS*1..N` 查找导致某个 Milestone 延误的根因阻塞链（Critical Path），或沿 `DERIVED_FROM` / `IMPLEMENTS` 溯源任意 $W$ 内代码改动背后对应的 $M_{\mathrm{dir}}$ 文献依据、PRD 与设计稿。

### 2.2 跨模块双向语义链路（`IMPLEMENTS` / `BLOCKS` / `DERIVED_FROM`）

`UniManager` 是连接「$M_{\mathrm{dir}}$ 原料依据 $\to$ $W$ 规划设计与研发执行 $\to$ $P$ 验收交付」的调度神经中枢：

1. **$\leftrightarrow$ `UniMaterials`（$M_{\mathrm{dir}}$ 原料溯源）**：`manager.issue` 可通过 `DERIVED_FROM` 锚定位于 `materialsRoot`（$M_{\mathrm{dir}}$）的论文 PDF、竞品截图、网页快照或用户访谈音频摘录，确保每项工作具备可追溯的原始证据链。
2. **$\leftrightarrow$ `UniMap`（战略路线图与思维导图）**：用户在 $W$ 内 `UniMap`（`.um`）梳理的产品路线图或架构拆分节点，可一键转化为 `manager.module` / `manager.issue`（写入 `DERIVED_FROM` 边），并在导图画布上通过 $\pi_{\mathrm{proj}}$ 实时显示关联任务的完成百分比与阻塞徽章。
3. **$\leftrightarrow$ `UniOffice`（PRD 与技术设计文档）**：PRD 段落与需求条款直接与 `manager.issue` 建立 `IMPLEMENTS` 边；借助 `pointer.project` 或 `UniDit` 绑定，文档内可嵌入活态任务状态表与里程碑进度卡，需求修订时自动通知关联工作项。
4. **$\leftrightarrow$ `UniData`（指标表与质量台账）**：`UniData` 的 Table-DB 与 SQL/Cypher 控制台可直接查询 `DbKernel` 中的 `manager.*` 索引，构造研发效能透视表（如 Cycle Velocity、Defect Density、平均关闭耗时）并与实验/业务指标表联动。
5. **$\leftrightarrow$ `UniDesign`（开放设计稿协同）**：`manager.issue` 与 `design.board` / `design.component` 建立 `IMPLEMENTS` 或 `BLOCKS` 边（例如「登录页重构未定稿 `BLOCKS` 前端联调任务」），实现设计评审状态与研发任务流转的双向闭环。
6. **$\leftrightarrow$ `UniAgents`（自主执行闭环）**：
   - 将指定 `manager.issue`（附带关联的 $M_{\mathrm{dir}}$ 原料依据及 $W$ 内 `UniOffice` PRD、`UniDesign` 画板）经 Gateway 派发给 `UniAgents` 受控 `SessionSlot`（记录 `EXECUTED_BY` / `DERIVED_FROM` 边）；
   - Agent 在执行完代码修改、测试验证或报告撰写后，自动向 `ManagerSubengine` 回写执行摘要、产物 Pointer 引用，并将 Issue 状态推进至 `In Review` 或 `Completed`，遇到异常或 `APPROVAL_REQUIRED` 提权拦截时自动转为 `Blocked` 并唤醒人类审批。

### 2.3 `product.bake`（$W \to P$）完成态交付

当需要向项目干系人、外部开源社区或跨团队评审方（$\text{Consumer} \subseteq U \setminus S$）交付正式进展时，调用 `product.bake`（$\beta_{\mathrm{bake}}$）向非受控 `productRoot`（$P$，默认 `<workspaceName>-product`）输出零内部依赖的静态产物：

1. **项目状态报告（Status Report）**：自包含 Markdown 与 HTML 报告，内联求值全部关联模块、风险阻塞链与贡献统计；
2. **Sprint 燃尽快照（Cycle Burndown Snapshot）**：冻结版的 JSON 指标集与内嵌 SVG 燃尽图/HTML 看板快照；
3. **版本发布说明（Release Notes）**：按 `manager.module` / `manager.milestone` 范围内已完成 `manager.issue` 分类聚合生成的标准 `CHANGELOG.md` / Release Notes JSON，彻底剥离内部 `ptr:<ulid>` 与工作区 $W$ 私有草稿细节。

---

## 3. 子引擎、RPC、MCP、CLI 与薄前端蓝图

### 3.1 后端子引擎：`packages/uniengine/src/manager/`

`ManagerSubengine` 挂载于 `UniEngine` 服务容器（`gateway.services.manager`），核心模块划分如下：

- `types.ts`：定义 Plane 兼容领域实体（`ManagerProject`、`ManagerIssue`、`ManagerCycle`、`ManagerModule`、`ManagerMilestone`、状态组与语义边类型）；
- `store.ts`：基于 `DbKernel`（驻留于 $W$ `.unimap/kernels.db`）+ `PointerKernel` 的事务化 CRUD、序号生成器（`KEY-123`）、父子 DAG 环检测与燃尽统计 SQL 聚合；
- `cypherQueries.ts`：基于 `DbKernel.cypher` 的阻塞链关键路径（`BLOCKS*1..N`）、跨模块血缘追溯（`IMPLEMENTS` / `DERIVED_FROM`）与影响面查询；
- `planeConnector.ts`：经 `WebKernel` 访问自托管 Plane REST API 的增量同步适配器（支持 `content_hash` / `canonical_hash` 幂等比对）；
- `webhookHandler.ts`：校验 Plane Webhook 签名并将远端事件转化为本地 `ManagerSubengine` 增量更新与 WS 广播；
- `agentBridge.ts`：与内部 `AgentsSubengine`（`SessionSlot`）联动，负责聚合 $M_{\mathrm{dir}}$ 与 $W$ 上下文并打包派发、监听执行事件与状态回写；
- `bake.ts`：实现 $\beta_{\mathrm{bake}}$ 导出管线（Status Report / Sprint Burndown Snapshot / Release Notes 落盘至 `productRoot` $P$）；
- `index.ts`：`ManagerSubengine` 统一装配与命名空间导出。

### 3.2 Gateway RPC 命名空间：`manager.*`

| RPC 方法 | 职责与参数要点 |
| :--- | :--- |
| `manager.project.create` / `get` / `list` | 创建与查询项目空间，配置前缀键、工作流状态列与 Plane 连接参数 |
| `manager.issue.create` / `update` / `get` / `list` | 创建、流转状态、指派人类/Agent、设置优先级与多维分页检索 |
| `manager.cycle.create` / `list` / `burndown` | 管理冲刺周期、绑定/移出工作项并实时计算燃尽曲线数据 |
| `manager.module.create` / `list` / `summary` | 管理功能模块与完成度聚合统计 |
| `manager.milestone.create` / `list` | 管理里程碑目标日期与验收门禁 |
| `manager.link.add` / `remove` / `graph` | 维护工作项之间（`BLOCKS`）及跨目录/跨模块（`IMPLEMENTS` / `DERIVED_FROM`）语义边，返回关联子图 |
| `manager.agent.dispatch` | 将选定 `manager.issue` 及其跨模块上下文一键派发至 `UniAgents` `SessionSlot` |
| `manager.plane.sync` / `webhook` | 触发自托管 Plane 双向同步或处理 Gateway 转发的 Webhook 事件 |
| `manager.bake` | 执行 `product.bake`，导出周报、燃尽快照或 Release Notes 至非受控 `productRoot`（$P$） |

### 3.3 MCP 工具集（`@uni/uni-mcp`）与 `ue manager` CLI

- **MCP 工具（`union_manager_*`）**：遵循 `UniMcpPolicy`（`--read-only`、`--allow manager`、`--deny`）：
  - 只读检索类：`union_manager_project_list`、`union_manager_issue_list`、`union_manager_issue_get`、`union_manager_cycle_summary`、`union_manager_trace_links`；
  - 受控写入与调度类：`union_manager_issue_create`、`union_manager_issue_update`、`union_manager_link_add`、`union_manager_dispatch_agent`、`union_manager_bake`。
- **`ue manager` CLI（`packages/uni-cli`，自动绑定当前实例的 `materialsRoot` / `workspaceRoot` / `productRoot`）**：
  - `ue manager project create <KEY> --name "..."` / `ue manager project list`
  - `ue manager issue create <KEY> --title "..." [--priority high] [--cycle <id>]`
  - `ue manager issue move <KEY-123> --state "In Progress"`
  - `ue manager cycle burndown <KEY> <cycleId>`
  - `ue manager link <KEY-123> --implements <ptrId>`
  - `ue manager plane sync <KEY> [--direction pull|push|bidi]`
  - `ue manager bake <KEY> --kind report|burndown|release-notes [--product <dir>]`

### 3.4 薄前端蓝图：`vscode-unimanager`

`vscode-unimanager` 作为位于人类边界 $\partial h$ 的薄客户端，完全通过 `@uni/gateway-client` 消费后端服务：

1. **Sidebar 导航树**：按 `Project` $\to$ `Active Cycle` / `Modules` / `Milestones` / `Views` 组织，支持一键快速新建工作项与筛选当前分配给自己的任务。
2. **多视图工作台 Webview**：
   - **Kanban 看板视图**：按 Project `workflowStates` 分列拖拽流转，卡片直观显示优先级、标签、关联的 $M_{\mathrm{dir}}$ 原料依据、`UniDesign` / `UniOffice` 徽章以及绑定的 `UniAgents` `SessionSlot` 实时运行状态；
   - **List 列表视图**：高密度键盘友好表格，支持批量改状态、指派与归入 Cycle/Module；
   - **Cycle 冲刺面板**：实时呈现当前迭代剩余时间、故事点燃尽曲线与阻塞链预警；
   - **Roadmap 时间轴视图**：基于 Module 与 Milestone 绘制甘特/时间轴，支持一键跳转关联的 `UniMap` 导图节点或向 `productRoot`（$P$）烘焙导出状态报告。

---

## 4. 分阶段实施路线图（Phased Implementation Roadmap）

### Phase PM1：Local-First Plane 兼容引擎 + 可选 Plane REST/Webhook 连接器 Demo

1. 在 `packages/uniengine/src/manager/` 落地 `ManagerSubengine`，基于 `DbKernel`（SQLite + openCypher）与 `PointerKernel` 实现 `manager.project` / `issue` / `cycle` / `module` / `milestone` 与 `IMPLEMENTS` / `BLOCKS` / `DERIVED_FROM` 语义边，完整对齐三目录（$M_{\mathrm{dir}} \to W \to P$）实例绑定。
2. 注册 `manager.*` Gateway RPC、`union_manager_*` MCP 工具与 `ue manager` CLI，实现 `product.bake` 向非受控 `productRoot`（$P$）输出静态周报、燃尽快照与 Release Notes。
3. 提供轻量 `PlaneConnector` Demo（经 `WebKernel` 对接 Plane REST API 完成项目/工作项单向导入与状态回推）。
4. 交付 `vscode-unimanager` 可运行薄客户端 Demo（Sidebar 树 + Kanban / List / Cycle / Roadmap Webview），打包 `.vsix` 并就地安装验证。

### Phase PM2：完整自托管 Plane Docker 双向镜像同步与 Webhook 实时监听

1. 在 Gateway 暴露受鉴权的 Webhook 接收端点，结合 Celery/Redis 投递的事件流实现自托管 Plane 实例到 Union `DbKernel` 的秒级增量推送同步。
2. 完善双向冲突检测（基于 $h_{\mathrm{canon}}$ 与修改时间戳水位线）与批量历史迁移工具，使团队内同时使用 Plane Web UI 与 Union IDE 工作台的成员零割裂协作。
3. 深化 `UniMaterials`（$M_{\mathrm{dir}}$）、`UniMap`、`UniOffice`、`UniData` 与 `UniDesign`（$W$）之间的跨模块 `pointer.project` 活态嵌入卡片。

### Phase PM3：`UniAgents` 自主 Sprint 分拣（Triage）与执行闭环

1. 上线 `manager.agent.dispatch` 与后台分拣策略：新进 Bug 或需求卡由受控 Agent 自动关联 `materialsRoot`（$M_{\mathrm{dir}}$）历史文献与 `workspaceRoot`（$W$）代码上下文、识别 `BLOCKS` 依赖并推荐优先级与归属 Module。
2. 形成完整自主研发闭环：Cycle 启动后由人类在看板确认配额，内部 Agent 集群按 `manager.issue` 队列领取任务、调用 `PTC` / 代码工具在 $W$ 完成实现并自动流转状态，最终向 $P$ 生成烘焙交付物。
