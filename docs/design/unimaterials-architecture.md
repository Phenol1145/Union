# UniMaterials 架构设计：面向 Union Kernels 的复合原料库与 UniData 职责分拆

本文档定义 **UniMaterials**（复合原料库管理器，Composite Material Library Manager）的顶层架构规范，并与 **UniData**（定位于 **UniOffice** 的结构化数据库伴侣）完成严格职责分拆：前者统领跨模态资产从外部 $\text{Source}$ 跨越摄取边界 $\partial S_{\text{in}}$ 进入受控 $\text{Material}$ 域的采集、组织、标引、聚类与检索；后者收口于强模式表库（Table-DB）、有向箭图库（Graph-DB）及面向 `Docs` / `Sheets` / `Slides` 的动态数据绑定。

顶层本体论背景参见 [conceptual-framework.md](conceptual-framework.md)，唯一标准型理论参见 [canonical-category-architecture.md](canonical-category-architecture.md)，系统总览参见 [DESCRIPTION.md](https://github.com/Phenol1145/Union/blob/main/DESCRIPTION.md)。

---

## 0. 符号对照表（Notation Reference Table）

| 符号 | 类型 / 域 | 含义 |
| :--- | :--- | :--- |
| $U,\; S$ | $S \subseteq U$ | 封闭全集宇宙（$U$）与 Union 生产系统（$S$），与 [conceptual-framework.md](conceptual-framework.md) 一致 |
| $\text{Source}$ | $\subseteq U \setminus S$ | 系统外部尚未入库的原始资源（URL、DOI/arXiv、Zotero 库、本地外部文件夹、媒体文件等） |
| $\text{Material}$ | $\subseteq S$ | 已跨过摄取边界 $\partial S_{\text{in}}$ 纳管的内部原料集合（含资产实体、附件、摘录与索引结构） |
| $\partial S_{\text{in}},\; \partial S_{\text{out}}$ | 系统边界侧面 | $\partial S_{\text{in}}$ 为摄取边界（`WebKernel` / `VaultKernel` / `QuoteSubengine`）；$\partial S_{\text{out}}$ 为外部交付边界 |
| $M_{\mathrm{dir}}$ | 原料库根目录（`materialsRoot`） | UniMaterials 外部摄取与原始素材专用物理目录，默认定位 `<workspaceName>-materials`（别名 `materials://file/<relPath>`） |
| $W$ | 受控根目录（`workspaceRoot`） | 由 `VaultKernel` 全权管辖并维护 3 层 Pointer 对齐的物理工作空间（承载创作稿与过渡态） |
| $P$ | 非纳管产物根目录（`productRoot`） | 由 `ProductExportService` 管理的静态成品交付目录，默认定位 `<workspaceName>-product` |
| $m$ | `material.item` 节点 | 单个受管原料实体（全局标识 `ptr:<ulid>`，携带 `assetType` 与扩展类型化字段） |
| $\mathcal{M}_{\mathrm{mat}}$ | $\subseteq \text{Material}$ | UniMaterials 管理的复合原料集合，$m \in \mathcal{M}_{\mathrm{mat}}$ |
| $T = (V_T, E_{\mathrm{sub}})$ | 有向无环图（Tag DAG） | `material.tag` 标签本体，$E_{\mathrm{sub}}$ 为 `SUBTAG_OF` 继承边，支持别名（`aliases`）与标签组 |
| $C$ | `material.collection` 节点 | 静态聚合容器（类似 Zotero Collection / Eagle Folder），允许同一 $m$ 多重归属 |
| $Q$ | `material.smart_collection` 节点 | 基于持久化 SQL / openCypher / 分面谓词 AST 的动态智能合集：$Q(\mathcal{M}_{\mathrm{mat}}) \subseteq \mathcal{M}_{\mathrm{mat}}$ |
| $\mathrm{compose},\; \mathrm{decompose}$ | `PointerKernel` 对偶算子 | 将附件、摘录（`quote.excerpt` / `material.annotation`）与合集关系组合抽象为复合节点或展开为子图 |
| $h_{\mathrm{content}}$ | SHA-256 摘要（`content_hash`） | 物理二进制/文本字节指纹，驱动 `VaultKernel` 重命名自愈与精确去重 |
| $h_{\mathrm{canon}}$ | `canonical_hash` $= H(\mathrm{NF}(x))$ | 经 `canonical.ts` 标准型归一后的共时语义等价类指纹，驱动结构查重与聚类 |
| $\pi_{\mathrm{proj}}$ | `pointer.project` 算子 | 过渡态 $S_{\mathrm{trans}}$ 下的无拷贝多态投影：$\langle \text{pointerId}, \text{projection}, \text{params} \rangle \mapsto \mathrm{View}_{\mathrm{live}}$ |
| $D = \langle \mathcal{T}, \mathcal{G}, \mathcal{V}_{\mathrm{sql/cypher}} \rangle$ | UniData 结构化域 | 收敛后的 UniData 数据库伴侣状态：强模式 Table-DB（$\mathcal{T}$）、Quiver Graph-DB（$\mathcal{G}$）与查询视图（$\mathcal{V}$） |

---

## 1. 架构分拆：UniData vs UniMaterials

在早期演进阶段，`vscode-unidataset`（`KernelDatasetStore`）承担了过多异构职责——除 `tables` 与 `graphs` 外，还将 `literature`、`web`、`materials`、`docs`、`code`、`mixed` 等非关系型原料一并作为 JSON 数据集收容。这导致「结构化数据库操作」与「富媒体/文献原料库管理」在交互心智与底层模型上发生混杂。

本次架构分拆在 Engine 与前端层面确立严格正交的边界：

```mermaid
flowchart LR
    Src["Source (外部来源 ∈ U \\ S)<br/>URL · DOI/arXiv · Zotero · 本地文件夹 · 媒体流"]

    subgraph Ingest ["摄取与分流层（∂S_in）"]
        WK["WebKernel + VaultKernel + QuoteSubengine"]
    end

    subgraph UniMat ["UniMaterials（复合原料库管理器）"]
        MatCore["MaterialsSubengine<br/>material.item · tag DAG · collection · smart_collection<br/>SHA-256 去重 · canonical_hash 聚类 · 3-Pane 检索台"]
    end

    subgraph Kernels ["Union 4 Kernels（DB + Pointer + Vault + Web）"]
        PK["PointerKernel (ptr:&lt;ulid&gt; · compose/decompose · π_proj)"]
        DBK["DbKernel (SQLite + openCypher 双范式索引)"]
    end

    subgraph UniData ["UniData（UniOffice 结构化数据库伴侣）"]
        DBComp["Table-DB (Schema/公式/视图) · Graph-DB (Quiver)<br/>SQL / openCypher 查询控制台"]
    end

    subgraph Consumers ["下游消费者（Staging S_trans / Product S_done）"]
        Office["UniOffice (Docs / Sheets / Slides)"]
        MapCard["UniMap · UniAnki · UniAgents"]
    end

    Src -->|"跨界入库"| Ingest
    Ingest --> MatCore
    MatCore <-->|"compose / decompose / 双范式索引"| Kernels
    Kernels <-->|"结构化数据集与实时查询"| UniData
    UniData -->|"数据绑定 / 透视表 / 图表注入"| Office
    MatCore -->|"pointer.project (π_proj) 零拷贝引用"| Office
    MatCore -->|"pointer.project (π_proj) 零拷贝引用"| MapCard
```

### 1.1 UniData 的精准定位：UniOffice 的结构化数据库伴侣

- **产品定位**：UniData（对应 `vscode-unidataset` 演进方向）不再充当全能资产杂物桶，而是定位为 **UniOffice（`Docs` / `Sheets` / `Slides`）的结构化数据库伴侣（Database Companion）**。
- **核心职责**：
  1. **Table-DB（强模式关系表）**：定义字段类型、主键/外键约束、多维视图（Grid / Kanban / Gallery）、派生公式列与批量结构化数据清洗；
  2. **Graph-DB（有向箭图与动力学）**：面向 Quiver 拓扑建模、状态转移网络与结构化关系图；
  3. **SQL / openCypher 双范式查询控制台**：直接查询 `DbKernel` 关系表与图索引，并将结果集作为活态视图或结构化数据表绑定至 **UniOffice** 的文档（`Docs`）、电子表格（`Sheets`）与演示文稿（`Slides`）中。
- **明确移出项**：学术文献采集、网页剪藏、图片/音视频/PDF 媒体库管理与标签分类检索，不再以 `dataset.*` 原始 JSON 桶作为主载体，而是全面收口至 **UniMaterials**。

### 1.2 UniMaterials 的精准定位：复合原料库管理器

- **产品定位**：UniMaterials 是 Union 系统中专门面向 **$\text{Source} \to \text{Material}$** 阶段的**复合原料库管理器（Composite Material Library Manager）**，直接运行于 Union 四大内核（`VaultKernel` + `PointerKernel` + `DbKernel` + `WebKernel`）之上。
- **核心哲学**：**将 Zotero 视作学术领域特化的原料管理器（Academic DAM），将 Billfish / Eagle / TagStudio / Allusion 视作视觉与通用文件领域的原料管理器**。UniMaterials 统一吸收两类系统的本质抽象——对系统而言，一篇带 PDF 正文、高亮批注、BibTeX 引文与标签集合的论文，与一张带色彩直方图、分辨率、来源 URL 与层次标签的设计参考图，均是同一套 `PointerKernel` 复合实体模型下的不同 `assetType` 实例。

### 1.3 职责对照矩阵

| 维度 | UniMaterials（复合原料库管理器） | UniData（UniOffice 数据库伴侣） |
| :--- | :--- | :--- |
| **本体论阶段** | $\text{Source} \xrightarrow{\partial S_{\text{in}}} \text{Material}$（原料采集、入库、整理、检索） | $\text{Material} / \text{Staging}$ 内的强结构化数据建模与查询计算 |
| **核心抽象** | 复合资产项 $m$（本体 + 附件 + 批注/摘录 + 标签 DAG + 合集） | 强模式二维表（Table-DB）与带标箭图（Graph-DB） |
| **典型对象** | PDF、论文、网页快照、图片、视频、音频、代码片段、字体、归档包 | 业务台账、实验数据表、指标矩阵、Quiver 知识网络、SQL/Cypher 查询结果集 |
| **外部对标** | **Zotero + Billfish / Eagle + TagStudio + Allusion** | **Airtable / Notion Database + Neo4j Browser / DBeaver** |
| **主要下游** | 通过 `pointer.project`（$\pi_{\mathrm{proj}}$）向 UniMap、UniOffice、UniAnki、UniAgents 供料 | 通过实时数据绑定与透视查询支撑 UniOffice（`Docs` / `Sheets` / `Slides`） |

### 1.4 三目录绑定与物理存放职责（$M_{\mathrm{dir}} \to W \to P$）

对齐 [conceptual-framework.md](conceptual-framework.md) §4，UniMaterials 与 UniEngine 在物理文件系统上遵循**三目录绑定（Triple-Directory Binding）**：

- **`materialsRoot`（$M_{\mathrm{dir}}$，原料库源区）**：默认 `<workspaceName>-materials`。所有从系统外部摄取的物理文件（`materials.ingest` `sourceType: 'file'` 传入外部路径或上传二进制/文本）、外部文件夹导入（`materials.importFolder` 传入外部 `dirPath`）与网页快照均复制/落盘于 $M_{\mathrm{dir}}$，以 `materialsRelPath` 与 `materials://file/<relPath>` 别名锚定，并按 `contentHash` 精确去重，避免污染创作工作区 $W$。
- **`workspaceRoot`（$W$，受控创作与过渡区）**：由 `VaultKernel` 维护三层 Pointer 对齐的受控工程空间。若原料原本已存在于 $W$ 内（`vault://<relPath>` 或 `vaultSubdir`），则非破坏性原位索引（保留 `vaultRelPath`），不额外搬迁。若 `materialsRoot` 显式配置在 $W$ 子目录内，`VaultKernel` 通过 `materialsIgnoreRelPath` 对其执行硬忽略。
- **`productRoot`（$P$，非纳管产物输出区）**：默认 `<workspaceName>-product`。文献综述、批注编译结果（`exportAnnotationsProduct`）与格式化参考文献（`exportBibliography`）等静态交付物通过 `ProductFileWriter` 写入 $P$。

---

## 2. 标杆系统原语综合（Billfish + TagStudio + Allusion + Zotero）

UniMaterials 并非对现有桌面工具的简单 UI 模仿，而是抽取四类标杆软件的正交核心原语，并证明其全部可以无冗余地映射至 Union 四大内核：

| 参考系统 | 抽取的核心原语 | UniMaterials 对应机制 | 底层 Kernel 承载 |
| :--- | :--- | :--- | :--- |
| **Billfish / Eagle** | 视觉化浏览（瀑布流 Masonry / 网格 Grid / 列表）、多维分面过滤（格式、主色调、评分、分辨率/时长、来源 URL）、智能文件夹（Smart Folder）、收件箱待整理流（Inbox Triage） | 视觉与媒体分面索引、`material.smart_collection`（保存查询 AST）、`triageStatus`（`inbox \| curated \| archived`） | `DbKernel`（SQL 生成列/JSON 提取 + 复合索引）+ `PointerKernel` |
| **TagStudio** | 层次标签有向无环图（Tag DAG，`SUBTAG_OF` 继承推理）、同义词/别名消歧、标签分组；**与物理目录树完全解耦的可扩展类型化元数据字段** | `material.tag` 节点 + `SUBTAG_OF` 边（支持传递闭包检索：`tag:ml` 自动命中 `tag:transformer`）；类型化字段注册表（`fieldDefs`）独立于路径存放 | `PointerKernel`（DAG 环检测 + `compose`）+ `DbKernel.cypher`（可变长路径匹配） |
| **Allusion** | 非破坏性监听文件夹（Watched Folder）：直接镜像物理磁盘目录而不强迫搬迁文件至黑盒库，同时保留标签与衍生元数据 | 受控工作空间 $W$ 内的目录直接映射为集合树；**零破坏性原位索引**，保留用户既有目录结构与 Git 可审计性 | `VaultKernel` 3 层 Pointer 对齐（`vault.dir` $\leftrightarrow$ `vault.file` $\leftrightarrow$ 子图）+ SHA-256 重命名自愈 |
| **Zotero** | 模式驱动的复合父子实体：`Item` $\to$ `Creators` + `Attachments` + `Annotations/Excerpts` + `Notes` + `Collections` + `Relations` + `Citation/BibTeX` | 学术论文、PDF 附件、页码摘录、用户笔记统一收口为复合树；直接复用 `QuoteSubengine` 的 `quote.paper` / `quote.excerpt` 与引文格式化能力 | `PointerKernel.compose` / `decompose` + `WebKernel`（Crossref / arXiv）+ `QuoteSubengine` |

### 关键综合收益

1. **终结「双库割裂」**：用户在 Zotero 存论文、在 Billfish 存参考图、在本地文件夹存代码与音频时，跨项目引用极易断链。在 UniMaterials 中，物理文件由 `VaultKernel` 以 `vault://<relPath>` 锚定并赋予不可变 `ptr:<ulid>`，重命名或移动目录均通过 `content_hash` 自动自愈，所有上层引用零断链。
2. **目录正交于语义**：借鉴 Allusion 与 TagStudio，物理目录（`vault.dir`）负责文件存放与 Git 版本控制，逻辑合集（`material.collection`）与标签 DAG（`material.tag`）负责多对多交叉分类；同一份材料可同时属于多个合集并在多个分支上呈现。
3. **传递标签继承推理**：基于 `DbKernel.cypher` 对 `SUBTAG_OF` 边的图遍历，检索父标签 $t_p$ 时可按需展开全部后代标签 $\{t_c \mid t_c \xrightarrow{\mathrm{SUBTAG\_OF}^+} t_p\}$，无需人工为每条原料重复打上全部上位标签。

---

## 3. 基于 Union Kernels 的统一复合原料数据模型

### 3.1 核心 Pointer 节点类型（`kind` 规范）

所有 UniMaterials 实体均为 `PointerNode`（`ptr:<ulid>`），持久化于 `DbKernel` 的 `nodes` / `edges` / `pointer_aliases` 表，绝不另起孤立存储文件：

| Pointer `kind` | 稳定别名格式 | 核心属性（`props`） | 语义角色 |
| :--- | :--- | :--- | :--- |
| `material.item` | `material://item/<id>`（可并存 `vault://<relPath>`、`unipapers://<sourceKey>`） | `assetType`、`mimeType`、`byteSize`、`sourceUrl`、`triageStatus`、`rating`、`colorPalette`、`dimensions`、`durationMs`、`creators`、`customFields`、`vaultPointerId` | 复合原料主实体（统一抽象学术与媒体资产） |
| `material.attachment` | `material://attachment/<id>` | `role`（`primary \| supplement \| transcript \| thumbnail \| snapshot`）、`mimeType`、`vaultRelPath`、`sourceUrl` | 隶属于 `material.item` 的多文件附件（如论文对应的 PDF/补充代码、网页对应的 MHTML/Markdown 快照） |
| `material.annotation` | `material://annotation/<id>`（与 `quote.excerpt` 对齐/桥接） | `quoteText`、`note`、`locator`（页码/时间戳/坐标框 `[x,y,w,h]`）、`color`、`targetAttachmentId` | 定位在正文、PDF 页面、视频时间轴或图片区域的细粒度摘录与批注 |
| `material.tag` | `material://tag/<slug>` | `slug`、`name`、`aliases`（同义词数组）、`color`、`group`、`description` | 标签 DAG 节点；通过 `SUBTAG_OF` 边构建上位/下位层次本体 |
| `material.collection` | `material://collection/<id>` | `name`、`description`、`icon`、`sortOrder`、`parentCollectionId` | 静态人工合集，通过 `PointerKernel.compose`（`CONTAINS` 边）聚合 `material.item` |
| `material.smart_collection` | `material://smart/<id>` | `name`、`filterAst`（结构化分面条件）、`compiledQuery`（`sql` 或 `cypher` 文本）、`mode`（`sql \| cypher \| ast`） | 动态智能合集，求值实时返回满足谓词的 $m \in \mathcal{M}_{\mathrm{mat}}$ |

#### `assetType` 枚举域

`material.item.props.assetType` 严格收敛为以下 11 类正交枚举：

```ts
export type MaterialAssetType =
  | 'paper'
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'webpage'
  | 'code'
  | 'document'
  | 'font'
  | 'archive'
  | 'other';
```

### 3.2 复合实体拓扑：`compose` / `decompose` 与语义边

```mermaid
flowchart TB
    Col["material.collection<br/>(ptr:col_1 · 研究专题合集)"]
    Item["material.item<br/>(ptr:mat_1 · assetType: paper | image | ...)"]
    Att["material.attachment<br/>(ptr:att_1 · PDF / 原始大图 / 快照)"]
    Ann["material.annotation / quote.excerpt<br/>(ptr:ann_1 · 页码/时间轴/ROI 摘录)"]
    File["vault.file<br/>(ptr:vf_1 · vault://papers/foo.pdf)"]
    TagC["material.tag (ptr:tag_llm)"]
    TagP["material.tag (ptr:tag_ai)"]
    Item2["material.item (ptr:mat_2)"]

    Col -->|"CONTAINS (compose)"| Item
    Item -->|"CONTAINS (compose)"| Att
    Item -->|"CONTAINS (compose)"| Ann
    Att -->|"BACKED_BY"| File
    Ann -->|"ANNOTATES"| Att
    Item -->|"HAS_TAG"| TagC
    TagC -->|"SUBTAG_OF (DAG)"| TagP
    Item -->|"RELATES_TO / CITES"| Item2
```

- **复合树构造（`compose`）**：`material.collection` 通过 `CONTAINS` 边组合 `material.item`（支持同一 $m$ 被多个 $C$ 共享引用，保持严格 DAG）；`material.item` 通过 `CONTAINS` 边组合其 `material.attachment` 与 `material.annotation`（或已桥接的 `quote.excerpt`）。
- **逐层展开（`decompose`）**：任意给定 `material.item` 的 `pointerId`，调用 `PointerKernel.decompose` 即可一次还原其全部附件、批注、关联标签与 `whereUsed` 反向引用链（被哪些 UniMap 导图、UniOffice 文稿、UniAnki 牌组引用）。
- **与 `QuoteSubengine` 的关系**：现有 `quote.paper` 与 `quote.excerpt` 在架构上即为 `assetType = 'paper'` 的特化学术原料与摘录实体。`MaterialsSubengine` 通过**双读取桥接 + 别名映射**（`unipapers://<sourceKey>` $\leftrightarrow$ `material://item/<id>`）直接纳入所有既有 `quote.paper` / `quote.excerpt`，不强迫破坏性重写存量引用。

### 3.3 去重与聚类：双层哈希体系

借鉴 [canonical-category-architecture.md](canonical-category-architecture.md)，UniMaterials 利用 `PointerNode` 上的双哈希字段实现物理去重与语义聚类的严格分离：

1. **物理字节指纹 $h_{\mathrm{content}}$（`content_hash`）**：
   - 计算对象：二进制媒体流、PDF 字节或归一化原始文本的 SHA-256。
   - 职责：识别**完全相同的副本**与驱动 **`VaultKernel` 重命名自愈**（文件在 $W$ 内移动或改名时，维持原有 `ptr:<ulid>` 与全部标签、合集、批注绑定不断裂）。
2. **结构/语义标准型指纹 $h_{\mathrm{canon}}$（`canonical_hash`）**：
   - 计算对象：经 `canonical.ts`（`canonicalizeMarkdown` / `canonicalizeCode` / `canonicalizeUnimap` / `canonicalizeQuiver` / 文献归一化键 `doi | arxivId | normalized(title+firstAuthor+year)`）规约后的唯一标准型摘要。
   - 职责：通过 `PointerKernel.findByCanonicalHash` 实现**跨格式、跨路径的语义等价聚类（Clustering）**——例如同一篇论文的预印本与正式版、重排格式后的 Markdown 笔记、或 $\alpha$-等价的重构代码片段，自动归并至同一语义等价簇。

### 3.4 过渡态多态投影（$\pi_{\mathrm{proj}}$ / `pointer.project`）

在工作台内部过渡态（$S_{\mathrm{trans}}$）下，任何 `material.item` 均通过轻量三元组 `pointerRef = <pointerId, projection, params>` 被下游 Subengine 零拷贝引用：

- **已内建投影形态**（对齐 `packages/uniengine/src/kernels/pointer/projection.ts` 中的 `PolymorphicProjection`）：
  - `badge`：行内紧凑徽章（适用于文本/导图内嵌引用，如 `[Smith2024 · PDF]`）
  - `card`：富元数据摘要卡片（标题、缩略图、标签、评分、来源）
  - `citation`：规范引文投影（BibTeX / APA / IEEE / MLA / Chicago / GB/T 7714，直连 `QuoteSubengine`）
  - `code`：语法高亮与符号裁剪视图（`assetType = 'code'`）
  - `tree`：复合原料的附件/批注展开树（经 `decompose` 生成）
  - `table`：多原料或分面属性二维表（可直接嵌入 **UniOffice `Sheets` / `Docs`** 或 UniData 联查）
  - `cards`：看板/瀑布流卡片集投影（面向 `material.collection` 或 `material.smart_collection`）
  - `markdown` / `graph`：导出友好 Markdown 片段或关联引用子图
- **规划扩展形态**：面向视觉/音视频工作流的 `gallery`（纯视觉缩略图网格）与 `media`（可定位时间轴/ROI 播放器嵌入视图）。

---

## 4. Engine 子引擎、Gateway RPC、MCP、CLI 与薄前端蓝图

### 4.1 后端子引擎：`packages/uniengine/src/materials/`

遵循 `DESCRIPTION.md` 的副作用边界规则（严禁直接导入 `node:fs` 或裸 `fetch`）：

- **核心类**：`MaterialsSubengine`（挂载于 `UniEngine` 服务容器 `gateway.services.materials`）。
- **Kernel 依赖**：
  - `DbKernel`：执行复杂分面 SQL 过滤、标签传递闭包 Cypher 查询与 `material.*` 索引扫描；
  - `PointerKernel`：创建与更新 `material.*` 节点、`compose`/`decompose` 组合关系、`whereUsed` 溯源与 `canonical_hash` 聚类；
  - `VaultKernel`：纳管受控目录 $W$ 内的物理文件导入（`importFolder`）、媒体/附件原位读写与缩略图缓存落盘（如 `.unimap/materials/thumbs/`）；
  - `WebKernel`：抓取网页正文与元数据快照（`webpage`）、下载开放获取 PDF 与调用外部文献 API；
  - `QuoteSubengine`：双向桥接学术文献（Crossref / arXiv 解析、`quote.paper` / `quote.excerpt` 与引文格式化）。
- **内部模块化划分**：
  - `types.ts`：`MaterialAssetType`、`MaterialItemRecord`、`MaterialTagNode`、`MaterialSmartPredicate` 等领域契约；
  - `store.ts`：基于 `DbKernel` + `PointerKernel` 的 CRUD、标签 DAG 环检测、分面检索与 `SmartCollection` 编译器；
  - `ingest.ts`：统一摄取管线（URL 剪藏、DOI/arXiv 解析、`VaultKernel` 文件夹监听扫描、Zotero 同步适配器）；
  - `bridge.ts`：对存量 `quote.paper` / `quote.excerpt` 与遗留 `dataset.{literature,web,materials}` 纪录的统一只读/双向桥接层；
  - `index.ts`：`MaterialsSubengine` 统一导出与命名空间装配。

### 4.2 Gateway RPC 命名空间：`materials.*`

通过 `UniGateway` 向 VSCode 插件、Desktop UI、`ue` CLI 与 `@uni/uni-mcp` 暴露统一异步契约：

| RPC 方法 | 职责与参数要点 |
| :--- | :--- |
| `materials.info` | 返回三目录绑定路径（`materialsRoot` / `workspaceRoot` / `productRoot`）与原料库实体计数 |
| `materials.ingest` | 统一摄取入口：支持 `{ sourceType: 'file' \| 'url' \| 'doi' \| 'arxiv' \| 'text' \| 'zotero', payload, collectionId?, tags?, triageStatus? }`，外部文件落盘 `materialsRoot` 并自动判重（`content_hash` / `canonical_hash`）入库 |
| `materials.list` | 分页列表查询：支持按 `assetType`、`triageStatus`、`collectionId`、`vaultDir`、`rating`、时间范围排序 |
| `materials.search` | 复合分面与图谱检索：支持全文关键词 + 标签 DAG 展开（`includeSubtags: boolean`）+ MIME/尺寸/颜色/时长/年份过滤 |
| `materials.get` | 获取单条 `material.item` 完整复合详情（含 `attachments`、`annotations`、`tags`、`collections`、`whereUsed`） |
| `materials.updateMeta` | 更新标题、作者/创作者、评分、分类状态（`triageStatus`）、主色调及可扩展类型化字段（`customFields`） |
| `materials.tag.*` | 标签本体管理：`create` / `rename` / `setParent`（维护 `SUBTAG_OF` 且强制无环）/ `mergeAlias` / `assign` / `unassign` / `tree` |
| `materials.collection.*` | 静态合集管理：`create` / `update` / `delete` / `addItems` / `removeItems` / `tree` |
| `materials.smartCollection.*` | 动态智能合集：`create` / `update` / `delete` / `evaluate`（编译 `filterAst` 为 SQL/Cypher 并返回命中列表） |
| `materials.attach` | 为指定 `material.item` 挂载新附件（文件入库至 $W$ 并以 `compose` 关联 `material.attachment`） |
| `materials.annotate` | 创建跨模态批注/摘录（文本引用、PDF 页码、视频时间戳或图片区域框），同步兼容 `quote.excerpt` |
| `materials.syncZotero` | 增量同步外部 Zotero 库（将条目映射为 `assetType: 'paper'`，附件与笔记映射为复合子节点） |
| `materials.importFolder` | 将外部本地文件夹非破坏性导入或映射入受控 $W$，触发 `VaultKernel` 3 层对齐与元数据自动提取 |

### 4.3 MCP 工具集与 `ue` CLI 映射

- **MCP 工具（`@uni/uni-mcp`）**：遵循现有策略边界（`--read-only` / `--allow`），暴露一组面向外部 Agent 的标准工具：
  - 只读检索类：`union_material_search`、`union_material_get`、`union_material_tag_tree`、`union_material_smart_eval`；
  - 写入摄取类（受写策略门控）：`union_material_ingest`、`union_material_annotate`、`union_material_tag_assign`、`union_material_collection_add`。
- **`ue` CLI（`packages/uni-cli`）**：提供脚本化与运维命令族 `ue material`：
  - `ue material ingest <path-or-url-or-doi> [--type paper|image|...] [--tag ...]`
  - `ue material search [query] [--type ...] [--tag ...] [--triage inbox|curated]`
  - `ue material import-folder <dir> [--collection <name>]`
  - `ue material sync-zotero [--collection <key>]`
  - `ue material tag tree` / `ue material smart eval <id>`

### 4.4 薄前端架构：`vscode-unimaterials` 与 Desktop 原料库视图

前端严格遵循**零本地业务存储、全部经 `@uni/gateway-client`（HTTP `/rpc` + WS `/ws`）驱动**的薄客户端原则，采用融合 **Billfish + Zotero** 优点的经典**三栏工作台布局（3-Pane Layout）**：

```text
+-----------------------+------------------------------------------+------------------------------+
|  左栏：导航与本体树    |  中栏：多视图资产画廊与分面检索栏         |  右栏：预览、元数据与复合关系  |
|                       |                                          |                              |
|  - 收件箱 (Inbox)     |  [ 检索框 ] [ 类型 | 标签 | 评分 | 颜色 ] |  [ 富媒体预览 / PDF 页 / 代码 ]|
|  - 受控目录 (Vault)   |  [ 视图切换: 瀑布流 | 网格 | 列表 | 引文表 ] |                              |
|  - 合集 (Collections) |  +-------+  +-------+  +-------+         |  - 类型化字段编辑器           |
|  - 智能合集 (Smart)   |  | Card1 |  | Card2 |  | Card3 |         |  - 标签芯片 (支持 DAG 补全)   |
|  - 标签 DAG 树        |  +-------+  +-------+  +-------+         |  - 附件与摘录列表 (compose)   |
|    (SUBTAG_OF 展开)   |  | Card4 |  | Card5 |  | Card6 |         |  - [复制 pointerRef] 一键引用 |
+-----------------------+------------------------------------------+------------------------------+
```

- **左栏（Navigation & Ontology）**：统一呈现系统收件箱（`triageStatus = 'inbox'`）、受控 `workspace` 目录镜像（Allusion 模式）、嵌套静态合集、动态智能合集与可折叠 `material.tag` DAG 树。
- **中栏（Faceted Browser）**：顶部提供实时分面过滤条（按 `assetType`、格式、标签含子类、评分、色系、时间/来源筛选）；主体支持 **瀑布流 Masonry**（设计图/灵感）、**网格 Grid**（媒体缩略图）、**紧凑列表 List** 与 **Zotero 风格引文表格 Citation Table**（作者/年份/刊物/BibTeX Key）四态无缝切换。
- **右栏（Inspector & Composition）**：提供当前选中 `material.item` 的即时预览、可扩展类型化属性面板、下属 `material.attachment` / `material.annotation` 复合树编辑、`whereUsed` 反向引用列表，以及**一键复制 `pointerRef`**（`<ptr:..., projection, params>`）——可直接粘贴入 UniMap 导图、UniOffice 文稿或 UniAnki 卡片模板。

---

## 5. 分阶段实施路线图（Phased Implementation Roadmap）

### Phase M1：Engine 底座、RPC 与兼容桥接（Backend First）

1. 在 `packages/uniengine/src/materials/` 实现 `MaterialsSubengine`（完全基于 `DbKernel` + `PointerKernel` + `VaultKernel` + `WebKernel`，零裸 `node:fs`）；
2. 实现 `material.item` / `material.attachment` / `material.annotation` / `material.tag`（含 `SUBTAG_OF` 环检测与 Cypher 传递查询）/ `material.collection` / `material.smart_collection` 模式与 `content_hash` / `canonical_hash` 双去重；
3. 在 `UniEngine` Gateway 注册 `materials.*` 命名空间，同步扩展 `@uni/gateway-client`、`@uni/uni-mcp`（`union_material_*`）与 `ue material` CLI；
4. 实现对现有 `quote.paper` / `quote.excerpt` 与 `KernelDatasetStore` 历史分类（`literature` / `web` / `materials`）的只读/双向兼容桥接，确保存量工作空间零数据丢失且既有测试 100% 通过。

### Phase M2：`vscode-unimaterials` 薄客户端（可运行 Demo & 就地部署）

1. 脚手架搭建 `vscode-unimaterials` 插件，通过 `@uni/gateway-client` 消费 `materials.*` 与 `pointer.project`；
2. 交付三栏布局 Demo（左栏 Vault 目录 + 合集 + 标签 DAG；中栏 Grid/Masonry/List/Citation Table 四视图与分面过滤；右栏预览 + 元数据 + 附件/摘录树 + 一键复制 `pointerRef`）；
3. 支持拖放/剪贴板/URL/DOI 快速入库至收件箱，并在打包 `.vsix` 后按团队规范就地安装验证；同步在 Desktop 前端复用同一视图契约。

### Phase M3：UniData 收敛为 UniOffice 数据库伴侣

1. 将 `vscode-unidataset` 的 UI、命令面板与侧边栏逐步收敛聚焦于 **UniData（UniOffice Database Companion）**：重点强化 `tables`（强模式字段、视图、公式）、`graphs`（Quiver 网络）与 **SQL / openCypher 查询控制台**；
2. 提供一键引导迁出入口，将用户在旧 `dataset.{literature,web,materials}` 桶中沉淀的历史原料平滑移交至 **UniMaterials** 统一管理；
3. **向后兼容保障**：`UniEngine` 后端在过渡期内继续保留 `dataset.*` 全量 RPC 契约（含 `KernelDatasetStore` 的 8 类分类校验），避免破坏既有自动化脚本、MCP 客户端或存量工作区。
