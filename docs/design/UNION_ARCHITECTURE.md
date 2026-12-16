# Union 统一生产力操作系统架构规范 (Union OS Architecture)

> **Version:** 2026.12  
> **Status:** Active Canonical Spec  
> **Core Principle:** 类型化中间表示中枢（**文件态 = 产物态**，`Lift -> Typed IR Ops -> Emit`；四层解耦：Artifact Layer <-> Codec Layer <-> Typed IR Kernel <-> Thin Client & Control Plane）

---

## 1. 核心公理：以类型化中间表示（Typed IR）为中心的范式

Union 是一套面向人类与智能体协同的统一生产力操作系统。全系统的第一性架构公理彻底告别「按文件后缀各自维护孤立编辑器与孤立工具链」的传统模式，转而围绕**类型化中间表示（Typed Intermediate Representation, Typed IR）**构建统一计算底座。

### 1.1 公理一：文件态 = 产物态（File State = Artifact State）

磁盘上驻留的一切具体文件——无论是 Union 原生格式（`.um`、`.ud`、`.umt`、`.uat`、`.uap`、`.ustd`、`.usgd`、`.uti`、`.utp`、`.usv`）还是外部通用格式（`.md`、`.docx`、`.xlsx`、`.pptx`、`.pdf`、`.apkg`、源码文件等）——在系统本体论中一律被界定为序列化的**产物（Artifact / Surface Syntax）**，而**不是**编辑原语的直接操作目标。

- 产物文件负责**持久化、版本控制（Git）、跨工具互操作与对外交付**；
- 系统从不将编辑语义硬编码在某一种具体文件格式的字节/文本布局上，从而在根源上消除格式壁垒。

### 1.2 公理二：编辑 = 编译 -> 中间态算子 -> 反编译发射（`Lift -> Typed IR Ops -> Emit`）

对任意产物文件的读取、交互编辑、检索、跨文档联动与格式转换，均遵循标准编译器三段式管线：

$$\text{Artifact}_A \;\xrightarrow{\;\mathrm{Lift}_A\;}\; \text{Typed IR} \;\xrightarrow{\;\mathrm{Ops}_{\mathrm{IR}}\;}\; \text{Typed IR}' \;\xrightarrow{\;\mathrm{Emit}_B\;}\; \text{Artifact}_B$$

1. **前端提升（Frontend: `Lift / Parse`）**：`Artifact File -> Typed IR`
   - 将磁盘产物解析提升为统一的强类型中间表示节点与关系图；
   - 携带 **`UnionTypeSchema`** 类型与槽位定义（含标准基数约束 `1` / `?` / `*` / `+` 与软性逃生边 `sorry`）、结构化拓扑（DAG 归属边 `CONTAINS` 与语义边）、不可变全局寻址 **`Pointer`**（`ptr:<ulid>`）以及共时语义等价指纹 **`Canonical Hash`**。
2. **中端变换（Middle-End: `Typed IR Ops`）**：`Typed IR -> Typed IR'`
   - 全系统一切交互与计算逻辑**仅面向 Typed IR 定义一等类型化算子**：
     - 人类视觉交互与全键盘模态状态机（`UniKeys` FSM）；
     - 跨制品双向透镜与原语绑定（`UniDit`）；
     - 关系型 SQL、openCypher 图谱与向量语义检索（`UniData` / `UniSearch`）；
     - 工程闭包与声明式逻辑视图（`.union/*.usv` / `UniStorage`）；
     - 智能体工具调用、监督树与上下文折叠（`UniAgents` / `@deepseek-ai/dsh` / `UniMCP`）。
3. **后端发射（Backend: `Emit / Lower`）**：`Typed IR' -> Artifact File`
   - **同格式无损回写（Round-Trip Emit，$B = A$）**：将变换后的 Typed IR 忠实反编译写回原产物文件格式；
   - **跨格式多态发射（Cross-Format Emit，$B \neq A$）**：直接将同一份 Typed IR 发射为其他任意目标产物格式（例如 `.um <-> .md / .docx / .apkg / .pptx`，或经 `product.bake` 固化输出至非受控 `productRoot`）。

### 1.3 为何能直接打通几乎所有文件类型（$M + N$ 替代 $M \times N$）

在传统架构中，若存在 $M$ 种文件格式与 $N$ 类生产力能力（可视化编辑、快捷键操作、跨文件引用、图谱/向量检索、智能体读写、跨格式导出），则需要实现并维护 $M \times N$ 套相互割裂的适配代码。

在 Union 的 Typed IR 范式下，复杂度被线性降维为 **$M + N$**：
- 新增任意一种文件格式，仅需实现一对标准的 **`Codec = (Lift, Emit)`** 编解码器；
- 一旦接入 Codec，该文件类型即自动、零额外开发成本地继承整个 Union 生态的全部能力——统一可视化与大纲编辑、双向透镜绑定、SQL/openCypher/向量联合检索、工程闭包纳管、Agent 原子读写工具以及与其他所有格式之间的互转投影。

---

## 2. 系统四层拓扑图 (System Topology)

```text
+------------------------------------------------------------------------------+
|  Layer 4: Thin Client Interaction Array & Control Plane                      |
|  - VSCode Thin Clients (Union Pack): UniMap | UniData | UniStorage | UniDit  |
|    UniAgents | UniIdentity | UniSkills | UniPapers | UniOffice | UniKeys     |
|    UniAnki | UniLab | UniDesign | UniManager | UniTime | UniSearch | Console |
|  - CLI Control Plane: `ue` (start/stop/restart/health/ls/rpc/dsh/...)        |
|  - External Agent Bridges: `@uni/uni-mcp` (MCP stdio) & DSH Tool Plugins     |
|  - Transport SDK: `@uni/gateway-client` (Zero-Config Discovery + Rebinding)  |
+------------------------------------------------------------------------------+
                      |  UniEngine JSON (POST /rpc) + WS (/ws)
                      v
+------------------------------------------------------------------------------+
|  Layer 3: Typed IR Kernel (`UniEngine` @ 127.0.0.1:47290)                    |
|  - Type Registry: `UnionTypeSchema` (slots, multiplicity 1/?/*/+, `sorry`)   |
|  - Pointer MMU & Canonical Category: `ptr:<ulid>`, alias self-heal, NF hash  |
|  - Index & Query Engine: `DbKernel` SQLite WAL + openCypher + Vector Index   |
|  - Bidirectional Lens (`UniDit`): semantic/slot anchors, snapshots, sync     |
|  - Domain Subengines: `UniTime` (Clock/Activity) | `UniManager` (Issue DAG)  |
|    `UniStorage` (Views/Meta) | `UniAnki` (FSRS) | `UniLab` (PTC/Traces)      |
|    `UniDesign` (SVG/Tokens) | `UniSearch` (Web/CDP)                          |
|  - Agent Runtime: `SessionMeta` (Slot/Epoch/Supervision) + DSH + UsageLedger |
|  - Gateway & Policy: RPC Router, WS Event Bus, Scoped Access Control         |
+------------------------------------------------------------------------------+
                      ^  Typed IR Ops (compose / decompose / transform / bake)
                      |
+------------------------------------------------------------------------------+
|  Layer 2: Codec & Lift/Emit Layer (`Artifact <-> Typed IR`)                  |
|  - Native Codecs: `.um/.olook` | `.md` | `.ud/.umt/.uat/.uap`                |
|                   `.ustd/.usgd` | `.uti/.utp` | `.usv`                       |
|  - Office & Document Bridges: OOXML (`.docx/.xlsx/.pptx`) / ODF / LibreOffice|
|  - Media & Knowledge Bridges: PDF (annotations/excerpts) | Anki `.apkg`      |
|  - Code AST Codecs: TypeScript Compiler API / Syntax Categorizer (L1-L3)     |
+------------------------------------------------------------------------------+
                      ^  Lift (Parse)  |  Emit (Lower / Round-Trip / Bake)
                      |                v
+------------------------------------------------------------------------------+
|  Layer 1: Artifact Layer (文件态 = 产物态)                                   |
|  - Three-Space Storage Binding (Mutually Exclusive Physical Roots):          |
|    [Materials M_dir]  raw ingested assets (read-mostly external sources)     |
|    [Workspace W]      kernel-managed working artifacts & `.unimap/kernels.db`|
|    [Product P]        unmanaged baked deliverables (`product.bake` outputs)  |
|  - Project Closures & Views: `.union/*.usv` / `UniMaterials/*.usv`           |
|  - Concrete Artifact Files: .um, .md, .docx, .xlsx, .pptx, .pdf, .apkg,      |
|    .ustd, .usgd, .ud, .umt, .uat, .uti, .utp, .usv, .ipynb, source code      |
+------------------------------------------------------------------------------+
```

---

## 3. 产物到中间态编解码矩阵 (Artifact-to-IR Codec Matrix)

| 产物文件格式 | `Lift` (Artifact -> Typed IR) | Typed IR 内部表示 | `Emit` (Typed IR -> Artifact) | 当前成熟度 |
|---|---|---|---|---|
| **`.um` / `.olook`** | `@uni/unimap-engine` 缩进树 + `::data(...)` 类型属性解析 | `TypedTree`（`block` / `edge-type` / `sorry` + `Pointer` 子图） | 原生 `.um` DSL 无损回写；可跨格式发射 `.md` / Mermaid / HTML / Anki | **Native Round-Trip** |
| **`.md`** | 纯 TS 块/标题/链接/引用 AST 解析器 + 语义锚点提取 | `DocumentIR`（标题层级 DAG + 段落/代码块节点 + `Canonical Hash`） | 精准块级回写与 `UniDit` 双向透镜同步；支持 `product.bake` | **Native Round-Trip** |
| **`.docx` / `.odt`** | `office.inspect`（LibreOffice headless / 本地 OOXML 解析） | `OfficeDocumentIR`（章节/段落/表格块 + 只读预览 DOM） | LibreOffice `--convert-to` 转换导出；桌面 B 轨协同回写 | **Bridge / Partial** |
| **`.xlsx` / `.ods` / `.csv`** | 原生 OOXML `<f>` 公式解析 + RFC 4180 CSV 解析 + LibreOffice 兜底 | `SheetTableIR`（工作表/单元格/公式 AST + 依赖图） | 原生 `.xlsx`（保留公式节点）与 `.csv` 回写；`UniData` 表双向导出 | **Native Round-Trip** (`.xlsx`/`.csv`) / **Bridge** (`.ods`) |
| **`.pptx` / `.odp`** | LibreOffice `--convert-to fodp` Flat XML 幻灯片结构提取 | `DeckIR`（`draw:page` 幻灯片节点 + 标题/要点列表） | LibreOffice 格式转换导出；Markdown/导图单向投影 | **Bridge / Partial** |
| **`.pdf`** | `UniPapers` PDF 渲染与坐标框高亮/批注提取 + 元数据解析 | `MaterialIR` + `ExcerptIR`（页码/坐标锚点 + `quote.excerpt` 指针） | 编译导出 `.annotations.md` / `.annotations.json` 至 `productRoot`（源 PDF 只读） | **Bridge / Partial** |
| **`.apkg`** | 官方 `anki==26.9.4` Rust 后端（经 `ankiWorker.py`）导入解包 | `AnkiCollectionIR`（`Deck` / `Note` / `Card` / FSRS 状态 + `.uat` 模板） | 官方引擎打包导出标准 `.apkg`（含媒体与调度状态开关）至 `productRoot` | **Native Round-Trip** |
| **`.ustd` / `.usgd`** | `dbFiles.ts` 校验与加载（`unistorage.table-db` / `graph-db` v1） | `TableDB` / `GraphDB`（`DbKernel` 关系行/列与属性图节点/边） | 实时镜像原子写回 `UniMaterials/{tables,graphs}/*.{ustd,usgd}` | **Native Round-Trip** |
| **`.ud` / `.umt` / `.uat`** | `UniditTypeRegistry` 中立 Schema 解析 + `extract`（UMT/UAT -> UD） | `UnionTypeSchema`（中立槽位/基数定义）及 `UniMap`/`UniAnki` 类型投影 | 原子写回 `.ud`（严格插件中立）并双向投影发射 `.umt` / `.uat` / `.uap` | **Native Round-Trip** |
| **`.uti` / `.utp`** | `TimeSubengine` 经 `VaultKernel` 同步解析层级事项树与时间表 | `ActivityTreeIR`（层级事项 + `非归类` 桶）与 `TimeTableIR`（相对时长段序列） | 变更即时原子回写 `UniTime/{issues,plans}/*.{uti,utp}` | **Native Round-Trip** |
| **`.usv`** | `parseUsv` / `validateUsv`（`UniStorageView v1`，兼容 `.ubase.json`） | `StorageBaseView`（跨三空间过滤谓词、排序与布局投影定义） | 格式化 JSON 原子回写 `UniMaterials/*.usv` / `.union/*.usv` | **Native Round-Trip** |
| **源码文件 (`.ts`/`.js`/`.py` 等)** | TypeScript Compiler API / 语法范畴化器（L1 句法 / L2 $\alpha$-等价 / L3 符号图） | `SyntaxCategoryIR`（Symbol 节点 + `CONTAINS`/语义边 + `Canonical Hash`） | 通过 `UniDit` 零侵入语义锚点回写片段；外部编辑器/Agent 协同修改 | **Bridge / Partial** |

---

## 4. 活跃插件矩阵与活动栏系统 (Active Plugin Matrix)

全生态插件均遵循薄客户端原则（零本地重计算，全部经 `@uni/gateway-client` 消费 `UniEngine` Typed IR 服务），采用 Union 24x24 单色矢量图标规范，由总扩展包 **`Union`**（`union.union@0.2.8`）统一编排：

| 插件名称 | 扩展标识与版本 | 活动栏容器 ID | 核心职责（面向 Typed IR 的交互投影） | 图标文件 |
|---|---|---|---|---|
| **UniMap** | `union.unimap@0.6.5` | `unimap` | 思维导图与增量类型化树编辑（`.um` / `.umt`）、大纲视图、跨模态 `pointerRef` 投影 | `media/unimap.svg` |
| **UniData** | `union.unidata@0.3.2` | `unidataset-sidebar` | 多维表（`.ustd`）与知识图谱（`.usgd`）编辑器、SQL / openCypher 查询控制台 | `media/unidataset.svg` |
| **UniStorage** | `union.unistorage@0.6.3` | `unistorage` | 统一三空间存储工作台（Materials / Workspace / Product）、`.usv` Bases 逻辑视图与属性侧车 | `media/unimaterials.svg` |
| **UniAgents** | `union.uniagents@0.7.1` | `uniagents` | Agent 运行时显微镜、三轨甘特图、`SessionMeta` 元操作、`.um` Actor 监督树与 PID 0 检修 | `media/uniagents.svg` |
| **UniIdentity** | `union.uniidentity@0.1.0` | `uniidentity` | 主体身份、凭据边界与权限作用域管理面板 | `media/uniidentity.svg` |
| **UniSkills** | `union.uniskills@0.1.0` | `uniskills` | Agent 技能包（Skills）发现、装配、校验与工作区同步管理 | `media/uniskills.svg` |
| **UniPapers** | `union.unipapers@1.3.3` | `unipapers` | 纯化 PDF 阅读器、坐标高亮/批注、摘录回插与 `productRoot` 批注成品编译 | `media/unipapers.svg` |
| **UniOffice** | `union.unioffice@0.4.0` | `unidoc` | 办公文档检视与预览、内置零依赖 Calc 公式电子表格引擎、LibreOffice 转换与 B 轨联动 | `media/unidoc.svg` |
| **UniKeys** | `union.unikeys@0.4.2` | `unikeys-sidebar` | 快捷键方案配置工坊（Studio）、全键盘 FSM 模态状态机与字母飞梭（Hint Jump） | `media/unikeys.svg` |
| **UniDit** | `union.unidit@0.5.2` | `unidit-sidebar` | 中立类型中枢（`.ud`）、跨制品双向透镜绑定、Ghost Text 智能引用补全与 Shelf 暂存台 | `media/unidit.svg` |
| **UniAnki** | `union.unianki@0.5.2` | `unianki-sidebar` | 原生 Anki Rust FSRS-5 复习台、M:N Lectures、`.uat`/`.uap` 模板管理与 `.apkg` 导入导出 | `media/unicards.svg` |
| **UniLab** | `union.unilab@0.2.4` | `unilab` | 工具调用可观测性（Traces / Analytics）与常驻 IPython `.ipynb` Notebook 交互工作台 | `media/unilab.svg` |
| **UniDesign** | `union.unidesign@0.1.4` | `unidesign` | 实时 SVG 工作室、W3C Design Tokens 引擎、可选 Penpot 桥接与 `productRoot` 烘焙导出 | `media/unidesign.svg` |
| **UniManager** | `union.unimanager@0.4.0` | `unimanager` | 本地优先 Plane 兼容 Issue / Cycle / Module / Milestone 依赖图与 `UniAgents` 任务派发 | `media/unimanager.svg` |
| **UniTime** | `union.unitime@0.2.1` | `unitime-sidebar` | 层级事项树（`.uti`）与相对时长时间表（`.utp`）双模专注计时器与工时聚合 | `media/unitime.svg` |
| **UniSearch** | `union.unisearch@0.3.3` | `unisearch` | 编辑器内研究浏览器（Reader + CDP 嵌入式视口）与 Agent 网络检索实时观测面板 | `media/unisearch.svg` |
| **UniConsole / UniMCP** | `union.unimcp@0.6.0` | `uniconsole` | IDE Companion 诊断控制台、编辑器上下文感知及外部 Agent MCP 协议桥接引导 | `media/uniconsole.svg` |
| **Union** | `union.union@0.2.8` | —（Extension Pack） | Union 官方全家桶整合扩展包，一键装配上述薄客户端阵列 | `media/union-128.png` |

---

## 5. 控制面（`ue` CLI）与通信协议参考

系统提供统一控制面 CLI **`ue`**（源码位于 `packages/uni-cli`，别名 `uniengine` / `uni`，并 100% 向后兼容旧版 `uni server <subcmd>` 前缀）。

### 5.1 实例生命周期与三空间绑定

```bash
# 启动后台守护实例（默认监听 127.0.0.1:47290，自动绑定三空间目录）
ue start --daemon --port 47290 --workspace ~/.unimap [--materials <path>] [--product <path>]

# 查看本机全部存活实例与当前活跃实例健康状态
ue ls
ue status
ue health [--json]

# 切换全局活跃实例（原子写 ~/.union/active-server.json，客户端自动热重连）
ue use 47290

# 动态切换当前实例挂载的三空间目录（workspace / materials / product）
ue switch <workspacePath> [--materials <path>] [--product <path>]

# 重启、查看流式日志与安全停机
ue restart [id|port]
ue logs [id|port] -n 50 -f
ue stop [id|pid|port|all]
```

### 5.2 Typed IR 内核探查、投影与子引擎命令

```bash
# 同步 Vault 物理文件指针并执行图谱/关系查询
ue sync
ue cypher "MATCH (n)-[r]->(m) RETURN n, r, m LIMIT 20"
ue sql "SELECT * FROM nodes LIMIT 10"

# 通用 Gateway RPC 直调
ue rpc <namespace>.<method> '{"key":"value"}' --json

# 范畴标准型比对、语法范畴化、多态投影与成品烘焙
ue canonical <fileA> [fileB] --level L2
ue categorize <vaultRelPath> --level L2
ue project <ptrIdOrAlias> [badge|card|tree|table|code|markdown]
ue bake <target> --format markdown --out report.md

# UniDit 类型/透镜、UniStorage 视图与属性侧车
ue unidit types list
ue unidit check --fail-on-stale
ue storage views query all-files
ue storage meta get "workspace://README.md"

# 子引擎运维：Anki / Lab / Design / Manager / Search / Browser
ue anki info
ue lab analytics
ue design health
ue manager health
ue browser doctor

# Agent 元操作、监督树与 @deepseek-ai/dsh 双槽微内核管理
ue meta status
ue agent tree --um
ue dsh status
ue dsh probe
ue dsh switch slot-b
ue dsh rollback
```

### 5.3 网关协议与实例发现

**UniEngine 网关**用 `POST /rpc` 收发 JSON 对象。`ns` 是命名空间，`method` 是方法名。调用 `storage.views.list` 时，`storage.views` 整体作为命名空间传入。`params` 可以省略，提供时必须是对象。

```json
{"id":"demo-1","ns":"storage.views","method":"list","params":{},"client":"dsh"}
```

客户端发送字符串 `id` 并核对响应的 `id`、`ns` 和 `method`。只有 HTTP 请求成功且响应含 `ok: true`、没有 `error` 字段时，才可以解包 `result`。业务失败可能返回 HTTP 200 和 `ok: false`，此时应检查 `error.code`。

启用网关令牌后，`POST /rpc` 同时检查 `Authorization: Bearer …` 和请求体里的 `auth.token`。两处使用同一个令牌。请求头和请求体都需要脱敏。`GET /health` 会返回版本、可用空间路径、方法数和时间戳。`WS /ws` 实时广播 RPC 事件和 Vault 切换通知，不提供历史重放。健康探针和事件通道均不受该令牌保护，服务应限制在回环地址或受控网络内。

**客户端与工具入口**

- `@uni/gateway-client` 优先使用显式 `serverUrl`。省略或配置为 `auto` 时，依次查找 `UNI_SERVER_URL`、`~/.union/active-server.json` 和本地健康实例，最后回落至 `http://127.0.0.1:47290`。`UNI_STATE_DIR` 可替换默认状态目录 `~/.union`。
- 九个 `packages/dsh-plugin-*` 插件直接调用 `POST /rpc`。它们依次使用 `config.serverUrl`、`UNI_SERVER_URL`、活跃实例文件和默认地址，不扫描备选实例。`config.token` 优先于 `UNION_GATEWAY_TOKEN`。插件拒绝跟随 HTTP 重定向。见 [DSH 网关集成测试](../../scripts/workflow/dsh-gateway.test.mjs)。
- `@uni/uni-mcp` 通过 stdio 对外提供 MCP JSON-RPC 2.0。它把工具调用转换为上述 UniEngine 网关请求。网关地址优先使用 `--url`，其次使用 `UNION_GATEWAY_URL`，再按客户端的自动发现顺序解析。
