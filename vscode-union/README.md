# Union (Uni- Family Extension Pack)

<p align="center">
  <img src="media/icon.png" width="128" height="128" alt="Union Logo" />
</p>

<p align="center">
  <strong>Uni- 家族官方整合插件包 —— 一键安装，赋能全链路个人与团队知识生产力</strong>
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=union.union"><img src="https://img.shields.io/badge/VSCode-Extension%20Pack-blue.svg" alt="VSCode Extension Pack" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-green.svg" alt="License: MIT" /></a>
  <a href="#"><img src="https://img.shields.io/badge/Version-0.2.6-orange.svg" alt="Version 0.2.6" /></a>
  <a href="#"><img src="https://img.shields.io/badge/Uni--Family-Official-8B5CF6.svg" alt="Uni- Family Official" /></a>
</p>

---

## 薄客户端架构（v0.2.6）

Uni- 全家桶已完成薄客户端（Thin Client）重构：各插件的业务计算（导图读写、树图互转、
三空间存储与原料索引、数据集持久化、Agent 调度、常驻 IPython PTC 执行、工具调用遥测与 Notebook 编排、实时 SVG 与 W3C Design Tokens 设计计算、项目工作项与冲刺调度）全部下沉至 **UniEngine Server** 统一内核，插件本身只保留
UI / Webview / 按键捕获层。所有远端访问只经一个配置：

- `unimap.serverUrl`（默认 `http://127.0.0.1:47290`，各插件亦可经自身 `<plugin>.serverUrl` 覆盖）
- 服务端启动：`cd packages/uniengine && npm run serve`（跨机加 `--host 0.0.0.0`）

### 三目录实例绑定（Triple-Directory Binding）

UniEngine 实例严格绑定互斥的三物理目录，分离原始素材、活态编创与静态交付，并由 **UniStorage**（`union.unistorage@0.2.0`，向下兼容 `unimaterials.*`）提供统一三空间存储视图：

- `materialsRoot`（$M_{\mathrm{dir}}$，默认同级 `<workspaceName>-materials`）：外部摄取与原始素材域，由 **UniStorage**（`MaterialsSubengine`）与 `VaultKernel` 统一纳管；
- `workspaceRoot`（$W$，受控编创域，兼容旧称 `vaultRoot`）：`.um` / `.udoc` / `.ipynb` / `kernels.db` / `collection.anki2` 等活态工作区，纳入 **UniStorage** 三空间浏览并承载 **UniDesign** 工程/令牌树与 **UniManager** 规划/冲刺态；
- `productRoot`（$P$，默认同级 `<workspaceName>-product`）：非受控完成态交付域，存放 **UniPapers** 批注成品（`.annotations.md` / `.annotations.json`）、**UniStorage** 导出参考文献、**UniData** `.xlsx` 导出、**UniAnki** `.apkg`、**UniLab** 轨迹合成导出 `.ipynb`、**UniDesign** 烘焙 SVG/CSS Tokens/HTML 规范、**UniManager** 状态报告/燃尽快照/Release Notes 与 `product.bake` 产物。

合作者只需安装全家桶 + 指向同一台 UniEngine 的 serverUrl，即可跨机共享同一 Vault，
插件包体积从「携带整套引擎」缩减为纯前端轻量包（`UniMap` 宿主 61KB / `UniAgents` 25KB / `UniMCP` 10KB）。

## 定位与使命 (Mission)

在现代工程开发与学术研读中，工具的碎片化严重割裂了开发者的心流体验。
**Union**（`union.union`）是 Uni- 家族的官方聚合扩展包（Extension Pack）。通过一次安装，即可完整装载 Uni- 体系下的核心生产力工具矩阵，无需用户逐个搜索配置，开箱即拥有：

1. **结构化思考**：无限思维导图画布与本地优先的多级知识仓；
2. **零鼠标掌控**：代数有界状态机驱动的全键盘序列键与视窗漫游；
3. **AI 智能中枢**：开发伴侣、工具链环境诊断与标准 MCP 协议网关；
4. **统一三空间存储与文献批注**：`UniStorage`（`union.unistorage@0.2.0`，兼容 `unimaterials.*`）统一纳管 Materials `$M_{\mathrm{dir}}$` / Workspace `$W$` / Product `$P$` 三空间与跨模态原料库，配合纯化后的 `UniPapers` 专注 PDF 精细批注与 `productRoot` 成品编译；
5. **结构化办公数据与主动记忆**：`UniData` 作为 `UniOffice` 数据库伴侣提供 TableDB、GraphDB 与 SQL / openCypher 查询控制台；`UniAnki`（`union.unianki@0.4.0`）提供 FSRS-5 记忆卡、M:N Lectures 课程绑定、Custom Templates 自定义模板、防抖自动保存与 BottomPanel 底部条；
6. **交互计算与可观测实验台**：`UniLab` 提供常驻 IPython PTC 内核交互式 Notebook、变量检视器，以及面向 `UniAgents` / `UniMCP` / PTC 的实时工具调用追踪与分位统计；
7. **开放标准设计与项目交付闭环**：`UniDesign`（`union.unidesign@0.1.1`）原生运行实时 SVG 设计工作室（Live SVG Studio）与 W3C Design Tokens 引擎（可选桥接 Penpot），`UniManager` 提供本地优先、Plane 兼容的 Issue / Cycle / Module / Milestone 与人机协同任务流。

---

## 整合插件矩阵 (Bundled Extensions)

`Union` 扩展包精选并包含了 Uni- 家族 13 个核心插件（含 `UniStorage`、`UniData`、`UniAnki`、`UniLab`、`UniDesign` 与 `UniManager` 薄客户端成员），各司其职又高度互联：

| 插件 | ID | 标识连字 | 核心定位与职责 |
| :--- | :--- | :---: | :--- |
| **UniMap** | `union.unimap` | `U + M` | **知识导图与多维数据集中枢**<br>本地优先的无限思维导图，多级 Vault 仓库管理，多维数据集中心与图底质投影，主题跟随 VSCode 原生配色。 |
| **UniKeys** | `union.unikeys` | `U + K` | **VSCode Command & Shortcut 可视化 Studio**<br>全局代数状态机序列键引擎（类 vim/tmux leader 前缀），全视窗无鼠标穿梭导航，交互式可视化状态机工坊（FSM Studio）。 |
| **UniAgents** | `union.uniagents` | `U + Ag` | **多智能体控制台**<br>面向多智能体编排、任务观测与终端协同的工作台界面。 |
| **UniOffice** | `union.unioffice` | `U + O` | **办公全格式查看与结构化长文中枢**<br>支持 Word / Excel / PPT 与 `.udoc` 活块长文的统一查看、编辑与 LibreOffice 双向联动。 |
| **UniDit** | `union.unidit` | `U + E` | **强化输入与编辑伴侣**<br>面向高效文本录入与工作区编辑增强的轻量交互伴侣。 |
| **UniMCP** | `union.unimcp` | `U + C` | **开发伴侣与环境诊断调优**<br>开发者视角后台伴侣观察者，智能环境诊断与推荐设置调优，标准 Model Context Protocol (MCP) 本地 IPC 协议桥接。 |
| **UniStorage** | `union.unistorage` | `U + Sto` | **统一三空间存储枢纽与复合原料库（`union.unistorage@0.2.0`，兼容 `unimaterials.*`）**<br>面向 Materials `$M_{\mathrm{dir}}$` / Workspace `$W$` / Product `$P$` 的统一三空间存储工作台，兼容纳管文献（DOI / arXiv / BibTeX / Zotero）、网页快照与多媒体资产；支持标签 `SUBTAG_OF` DAG、静态/智能合集、四态视图（Grid / Masonry / List / Citation Table）与一键复制 `pointerRef`。 |
| **UniPapers** | `union.unipapers` | `U + P` | **PDF 阅读与批注产物生成器**<br>纯化专注 PDF 阅读器与高亮/笔记批注，经 `materials.*` 与 `quote.excerpt` 双向同步，支持编辑器摘录回插并将 `.annotations.md` / `.annotations.json` 成品输出至非受控 `productRoot`（文献入库与引文导出已统一收口至 `UniStorage`）。 |
| **UniData** | `union.unidata` | `U + D` | **UniOffice SQL/Cypher 数据库伴侣**<br>聚焦 TableDB 多维数据表、GraphDB 有向箭图与动力学视图、SQL / openCypher 只读查询控制台、`:::live-table` 活块绑定及标准 OOXML `.xlsx` 导出至 `productRoot`（旧文献/网页/素材桶支持一键安全迁至 `UniStorage`）。 |
| **UniAnki** | `union.unianki` | `U + A` | **间隔重复记忆卡与 Lectures / 模板工作台（`union.unianki@0.4.0`，原生 Anki 引擎 + FSRS-5）**<br>支持 M:N Lectures 课程绑定、Custom Templates 自定义模板、防抖自动保存（Debounced Auto-Save）、BottomPanel 底部条、`.apkg` 导入导出、FSRS-5 调度、Cloze 完形填空、复习会话与学习统计，全部经 `UniEngine` Gateway 远端存取，跨机共享同一记忆卡库。 |
| **UniLab** | `union.unilab` | `U + L` | **IPython Notebook 与工具调用可观测工作台**<br>薄客户端三标签工作台（`Traces` / `Analytics` / `Notebook` + Variable Inspector），直连 `UniEngine` `LabSubengine`（`lab.*`）与常驻 IPython PTC 内核（`ptc.*`），支持工具调用/PTC 实时追踪、成功率与 p50/p95 耗时分析、`.ipynb` 单元格执行及轨迹一键导出至 `productRoot`。 |
| **UniDesign** | `union.unidesign` | `U + Des` | **开放 Web 标准实时 SVG 设计工作室与 Token 引擎（`union.unidesign@0.1.1`，基于 Penpot）**<br>直连 `UniEngine` `DesignSubengine`（`design.*`），提供实时 SVG 画布工作室（Live SVG Studio）、SVG 布局树、CSS Flex/Grid 投影与 W3C Design Tokens 解析/WCAG 对比度校验，支持可选 Penpot REST 桥接及将静态 SVG / CSS Tokens / HTML 规范烘焙导出至 `productRoot`。 |
| **UniManager** | `union.unimanager` | `U + Mgr` | **本地优先项目与冲刺周期管理中枢（基于 Plane）**<br>直连 `UniEngine` `ManagerSubengine`（`manager.*`），内置 Plane 兼容的 Project / Issue（`KEY-123`）/ Cycle / Module / Milestone 与 `BLOCKS` 图谱检索，支持向 `UniAgents` 派发任务、可选 Plane REST 与 `POST /webhooks/plane` 双向同步，以及导出燃尽快照与 Release Notes 至 `productRoot`。 |

---

## Uni- 家族协同网络 (Synergy Network)

Uni- 家族不是松散插件的拼凑，而是一个有机交织的**知识工程闭环网络**：

```
  ┌──────────────────────────┐      ┌──────────────────────────┐
  │        UniStorage        │─────>│        UniPapers         │
  │ (三空间 M_dir/W/P·原料DAG) │      │ (PDF 阅读 / 批注产物编译)  │
  └────────────┬─────────────┘      └─────────────┬────────────┘
               │ pointerRef / 引文               │ 摘录回插 / 批注产物
               ▼                                  ▼
  ┌────────────────────────────────────────────────────────────┐
  │    UniMap  <──>  UniOffice + UniData  <──>  UniDesign      │
  │  (思维导图)     (TableDB·GraphDB·SQL)     (实时SVG·Tokens) │
  └────────────┬──────────────────┬───────────────┬────────────┘
               │                  │               │
               │ 导图 / 视窗路由   │ 遥测 & 任务    │ IMPLEMENTS / BLOCKS
               ▼                  ▼               ▼
  ┌────────────────────────┐  ┌──────────────┐  ┌────────────────────────┐
  │        UniKeys         │  │ UniMCP +     │  │       UniManager       │
  │ (模态状态机 / 全键盘穿梭) │  │ UniAgents    │◄─┤  (Issue / Cycle /      │
  └────────────────────────┘  │   ──> UniLab │  │   Milestone / Plane)   │
                              └──────────────┘  └────────────────────────┘
```

### 协同应用场景：
- **从三空间存储到 PDF 批注与产物导出**：在 `UniStorage`（`union.unistorage@0.2.0`，兼容 `unimaterials.*`）中统一管理 Materials `$M_{\mathrm{dir}}$` / Workspace `$W$` / Product `$P$` 三空间并通过 DOI/arXiv/本地文件入库文献与多模态素材，一键跳转 `UniPapers` 进行高亮与笔记批注，并将 `.annotations.md` / `.annotations.json` 成品导出至 `productRoot`；
- **从结构化数据库到办公文档**：在 `UniData` 中通过 TableDB、GraphDB 或 SQL/openCypher 查询控制台整理数据，一键复制 `:::live-table` 活块引用或导出 `.xlsx` 至 `UniOffice`；
- **从文献到导图**：在 `UniStorage` / `UniPapers` 中提取关键命题与 `pointerRef`，投影至 `UniMap` 思维导图作为根节点或卡片盒笔记；
- **从原料与设计令牌到前端与交付**：在 `UniDesign`（`0.1.1` 实时 SVG 工作室）中引用 `UniStorage` 纳管的图像/字体/色板原料，编辑实时 SVG 画板与 W3C Design Tokens，配合 `UniDit` 保持代码样式同步并一键烘焙静态 SVG/CSS/HTML 规范至 `productRoot`；
- **从规划看板到智能体执行闭环**：在 `UniManager` 中拆解 Issue、规划 Cycle 与 `BLOCKS` 依赖链，经 `manager.agentDispatch` 向 `UniAgents` 投递结构化任务上下文，执行过程沉淀至 `UniLab`，冲刺结束一键导出燃尽快照与 Release Notes 至 `productRoot`；
- **全键盘极速流**：按下 `Alt+U` 启动 `UniKeys`，键入 `u o` 即可穿梭进入 `UniMap`，`h / j / k / l` 在导图与代码编辑器间极速切换，彻底告别鼠标；
- **智能体全域感知与实验可观测**：`UniMCP` 收集当前活动导图与开发上下文供给外部 Agent，`UniAgents` 调度受控智能体执行任务；所有 `ptc.*` / `agent_tool` / `mcp` / `notebook` 调用自动沉淀至 `UniLab`，随时在 `Traces` / `Analytics` / `Notebook` 中复盘、检查变量或导出为 `.ipynb`；
- **智能体与记忆沉淀**：`UniAnki`（`0.4.0`）通过原生 Anki 引擎与 `ptc` 共享 `~/.union/venv` 底座，支持 M:N Lectures 课程组织、Custom Templates 自定义模板、防抖自动保存与 BottomPanel 底部条，并在 `UniLab` Python 会话中直接分析与批量生成记忆卡。

---

## 标识体系 (Monogram Design System)

Uni- 家族采用统一的**包豪斯 / 瑞士平面极简主义**设计语言，以「**母体 U + 词干首字母**」为拓扑连字基础，具备极限尺寸（16px / 24px）下的秒级视认度：

- **Union (`U`)**：纯粹原始的母体 U，粗壮 26px 骨架，承载并统一整个生态系统；
- **UniMap (`U + M`)**：母根 U 下潜托底，顶部双峰拔起交织出 M 的脑裂思维拓扑；
- **UniKeys (`U + K`)**：坚毅竖干下潜，右侧斜向斩出 K 的上下 45° 击键跃迁锐角；
- **UniMCP (`U + C`)**：U 型母体基座内嵌套向右开合的 C 环，寓意双向握手协议中枢；
- **UniPapers (`U + P`)**：左侧 U 臂向上挺拔闭合，构成圆润典雅的学术论文与 PDF 批注卷轴；
- **UniLab (`U + L`)**：U 型容器与直角 L 折线交汇，象征可观测实验台与 Notebook 单元格序列；
- **UniDesign (`U + Des`)**：U 型架构内嵌几何画板与令牌节点连线，寓意开放 Web 标准设计与工程同源；
- **UniManager (`U + Mgr`)**：U 型框架切分为敏捷看板列与里程碑节拍线，象征工作项与冲刺周期的有序调度。

---

## 快速上手 (Quick Start)

### 1. 一键安装
在 VSCode 扩展市场搜索 `Union`，或运行快捷安装命令：

```bash
code --install-extension union.union
```

或直接安装本地离线 VSIX 包：
```bash
code --install-extension union-0.2.6.vsix
```

### 2. 常用操作指令
- **开启导图**：`Ctrl+Shift+P` → 输入 `UniMap: 打开思维导图`
- **打开统一三空间存储工作台**：`Ctrl+Shift+P` → 输入 `UniStorage`（兼容 `unimaterials.*` 指令）浏览 Materials `$M_{\mathrm{dir}}$` / Workspace `$W$` / Product `$P$` 与复合原料库
- **打开 SQL / openCypher 控制台**：`Ctrl+Shift+P` → 输入 `UniData: 打开 SQL / openCypher 查询控制台`
- **PDF 批注与成品导出**：`Ctrl+Shift+P` → 输入 `UniPapers: 打开 PDF 进行批注`
- **打开 UniAnki 记忆卡与 Lectures / 模板工作台**：`Ctrl+Shift+P` → 输入 `UniAnki` 管理牌组、M:N Lectures、Custom Templates 与 BottomPanel 预览条
- **打开 UniLab 可观测与 Notebook 工作台**：`Ctrl+Shift+P` → 输入 `UniLab` 打开三标签工作台（`Traces` / `Analytics` / `Notebook`）
- **打开 UniDesign 实时 SVG 设计工作室**：`Ctrl+Shift+P` → 输入 `UniDesign` 检视与实时编辑 SVG 画板、W3C Design Tokens 并导出规范至 `productRoot`
- **打开 UniManager 项目与看板中枢**：`Ctrl+Shift+P` → 输入 `UniManager` 管理 Issues / Cycles / Milestones 并派发 `UniAgents` 任务
- **键盘序列捕获**：按下 `Alt+U`（Leader 键）后键入预设序列（如 `u o`、`w w`、`k k`）
- **环境诊断调优**：`Ctrl+Shift+P` → 输入 `UniMCP: Quick Menu`

---

## 许可证 (License)

本项目采用 [MIT License](LICENSE) 开源许可证。
欢迎加入 Uni- 知识工程家族的建设与演进！
