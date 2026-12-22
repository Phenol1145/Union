# UniDesign 架构设计：基于 Penpot（OpenPot）的开放设计工作台与四内核集成

> **命名映射说明**：立项规划中代号 **OpenPot** 对应开源 Web 标准 UI/UX 与矢量设计平台 **Penpot**（`github.com/penpot/penpot`）。本文档定义 **UniDesign** 的顶层工程架构，将 Penpot 的开放 Web 标准原语（SVG、CSS Grid & Flexbox、HTML 与 W3C JSON Design Tokens）无冗余地映射至 Union 四大内核与 **$M_{\mathrm{dir}} \to W \to P$ 三目录绑定体系**（`materialsRoot` / `workspaceRoot` / `productRoot`）。

顶层本体论背景参见 [conceptual-framework.md](conceptual-framework.md)，唯一标准型理论参见 [canonical-category-architecture.md](canonical-category-architecture.md)，UniMaterials 架构参见 [unimaterials-architecture.md](unimaterials-architecture.md)，UniDit Sidecar 架构参见 [unidit-sidecar-architecture.md](unidit-sidecar-architecture.md)，系统总览参见 [DESCRIPTION.md](https://github.com/Phenol1145/Union/blob/main/DESCRIPTION.md)。

---

## 0. 符号对照表（Notation Reference Table）

| 符号 | 类型 / 域 / 签名 | 含义 |
| :--- | :--- | :--- |
| $U,\; S$ | $S \subseteq U$ | 封闭全集宇宙（$U$）与 Union 生产系统（$S$），与 [conceptual-framework.md](conceptual-framework.md) 一致 |
| $M_{\mathrm{dir}}$ | 原料根目录（`materialsRoot`） | `UniMaterials` 管辖的专用原料目录（默认同级 `<workspaceName>-materials`，可经 `--materials` / `UNI_MATERIALS_ROOT` 配置），存放 PDF、图片、音视频、字体、网页快照与未烘焙设计灵感素材 |
| $W$ | 受控编创根目录（`workspaceRoot`） | 受控 Staging / Authoring 目录（历史别名 `vaultRoot`），承载 `.um`、`.udoc`、Office 工作文档、源码、`.unimap/kernels.db`、`.unimap/anki/collection.anki2` 以及活跃设计规范、画板工程与 Token 状态 |
| $P$ | 非受控成品根目录（`productRoot`） | 非受控 Baked Deliverables 目录（默认同级 `<workspaceName>-product`，可经 `--product` / `UNI_PRODUCT_ROOT` 配置），专用于存放 `product.bake` 产出的静态 SVG / PNG / PDF / CSS Tokens / HTML 规范等成品 |
| $\partial S_{\mathrm{in}},\; \partial S_{\mathrm{out}},\; \partial h$ | 系统与主体边界 | $\partial S_{\mathrm{in}}$ 为外部摄取边界；$\partial S_{\mathrm{out}}$ 为外部交付边界；$\partial h$ 为人类交互边界（VSCode / Desktop / CLI） |
| $S_{\mathrm{trans}},\; S_{\mathrm{done}}$ | $\text{Staging} / \text{Product}$ | $S_{\mathrm{trans}}$ 为位于 $W$ 的系统内部活态过渡态；$S_{\mathrm{done}}$ 为跨出 $\partial S_{\text{out}}$ 烘焙固化至 $P$ 的完成态静态成品 |
| $\mathcal{M}_{\mathrm{mat}}$ | $\subseteq \text{Material}$ | 驻留于 $M_{\mathrm{dir}}$ 并由 `UniMaterials` 纳管的复合原料集合（图像、字体、色板、设计灵感参考图等） |
| $\pi_{\mathrm{proj}}$ | $\mathrm{Pointer} \times \mathrm{Projection} \times \mathrm{Params} \to \mathrm{View}_{\mathrm{live}}$ | 多态投影算子（`pointer.project`），将 $M_{\mathrm{dir}}$ 中的原料与 $W$ 中的设计节点按需投影为活态视图 |
| $\beta_{\mathrm{bake}}$ | $S_{\mathrm{trans}} \xrightarrow{\;\partial S_{\text{out}}\;} S_{\mathrm{done}}$ | 烘焙固化算子（`product.bake`），将活态设计引用求值展平为静态交付物落盘至 $P$ |
| $\beta_{\mathrm{strip}}$ | $\text{Artifact}_{\mathrm{trans}} \to \text{Artifact}_{\mathrm{clean}}$ | `bake` 锚点剥离算子，确保输出至 $P$ 的代码与文档规范零内部槽位标记残留 |
| $h_{\mathrm{canon}}$ | `canonical_hash` $= H(\mathrm{NF}(x))$ | 经 `canonical.ts` 归一后的标准型 SHA-256 指纹，用于消除随机 UUID 与视口抖动，驱动变更检测与聚类 |
| $\mathrm{compose},\; \mathrm{decompose}$ | `PointerKernel` 对偶算子 | 将画板/组件/令牌树组合为复合设计实体（严格 DAG）或逐层展开为子图 |
| `design.file` | `PointerNode`（`design://file/<id>`） | 顶层设计工程文件实体（对应 Penpot File 或位于 $W$ 的 `.udsn.json`/`.svg` 工程清单） |
| `design.page` | `PointerNode`（`design://page/<fileId>/<pageId>`） | 设计文件内的画布页，组织多个画板与图层组 |
| `design.board` | `PointerNode`（`design://board/<fileId>/<boardId>`） | 具名画板（Artboard / Flex-Grid Frame），承载布局约束、响应断点与导出规格 |
| `design.component` | `PointerNode`（`design://component/<fileId>/<componentId>`） | 可复用组件母版（Master Component）及其变体契约，支持跨画板 `INSTANTIATES` 实例化 |
| `design.token_set` | `PointerNode`（`design://tokens/<fileId>/<setSlug>`） | W3C 兼容的设计令牌集（Color / Typography / Spacing / Radius / Elevation / Theme Alias） |

---

## 1. Penpot 核心架构解析与适配原则

### 1.1 Penpot 技术栈与开放 Web 标准原语

**Penpot** 是首个面向设计与工程协同的开源 Web 标准设计平台，其核心原语与底层技术栈天然契合 Union 的可审计、文本友好与 Agent 可编程需求：

1. **Web 标准原语底座**：
   - **SVG 矢量表达**：所有几何图形、路径、布尔运算与图层树均以标准 SVG DOM / 几何描述子表达，无需逆向封闭二进制格式；
   - **CSS Grid & Flexbox 布局**：画板（Board）原生支持 CSS Flexbox 与 CSS Grid 排版原语，设计稿结构直接等价于可编译的前端布局树；
   - **HTML & W3C Design Tokens**：支持按 W3C Design Tokens 社区规范导出标准 JSON Token 树与对应 CSS Variables / HTML 结构片段，天然成为 Design-to-Code 桥梁。
2. **Penpot 服务端与桥接架构**：
   - **后端与渲染引擎**：Clojure / ClojureScript 全栈应用搭配 **Rust WebAssembly 渲染器**（高性能矢量与滤镜渲染），持久化层采用 **PostgreSQL**（工程对象、版本快照与团队权限）+ **Redis**（实时协同消息与任务缓存），可通过官方 Docker Compose 一键自托管；
   - **官方集成桥接面**：
     - **Penpot MCP Server**：面向 AI Agent 的标准 MCP 工具协议，支持读取画布对象树、检查 CSS/SVG 属性与受控生成组件/布局；
     - **Plugin API & WebSocket Bridge**：运行于 Penpot 前端插件沙箱内的生命周期接口，允许通过 WebSocket 将选中节点、Token 变更与切图指令双向桥接至外部运行时。

### 1.2 适配原则：严格遵守 Union 四内核、三目录与薄客户端治理规则

将 Penpot 纳入 Union 体系时，必须守住以下四条系统不变式，绝不退化为绕过内核的孤立桌面黑盒：

1. **Side-Effect 绝对收敛与三目录物理分工**：`DesignSubengine` 严禁直接导入 `node:fs` 或裸 `fetch`。所有来自 $M_{\mathrm{dir}}$（`materialsRoot`）的图像、字体与灵感素材读写以及位于 $W$（`workspaceRoot`）的活跃设计工程与 Token 文件读写一律经 **`VaultKernel`** 与 `UniMaterials` 受控执行；对自托管 Penpot HTTP API、MCP Server 或 Plugin WebSocket 的网络访问一律经 **`WebKernel`** 统一策略管控；完成态交付物经 `product.bake` 落盘至非受控的 $P$（`productRoot`）。
2. **Local-First 主权与可选外部加速**：Penpot Docker 实例是**可选的高保真协同编辑器与 Wasm 渲染加速后端**，而非 Union 启动硬前置条件。默认情况下，`DesignSubengine` 在 `DbKernel` + `PointerKernel` + `VaultKernel` 内直接承载 SVG 节点树与 W3C Design Token 引擎，保证单机离线与 CI 环境 100% 可用。
3. **薄客户端原则**：`vscode-unidesign` 与 Desktop 前端不直连 Penpot PostgreSQL/Redis，也不在扩展进程内重复维护私有文件存储；所有命令、状态订阅与投影渲染均通过 `@uni/gateway-client`（HTTP `/rpc` + WebSocket `/ws`）由 `DesignSubengine` 统一调度。
4. **工程主权与非破坏性同步**：无论使用本地引擎还是 Penpot Docker 协同，核心标识、跨模块引用与血缘拓扑均以 `PointerKernel`（`ptr:<ulid>`）为准绳；Penpot 内部 UUID 仅映射为 `pointer_aliases` 与外部连接属性，防止远端容器重建导致全库引文与任务断链。

---

## 2. 四内核与三目录（$M_{\mathrm{dir}} \to W \to P$）映射

```mermaid
flowchart LR
    subgraph MatDir ["materialsRoot (M_dir: &lt;workspaceName&gt;-materials)"]
        Mat["UniMaterials (M_mat)<br/>image · font · colorPalette · 未烘焙设计灵感素材"]
    end

    Src["External Penpot (U \\ S)<br/>Docker (Clojure/Rust-WASM/PG/Redis)<br/>Official MCP & Plugin WS"]

    subgraph WorkDir ["workspaceRoot (W: Staging / Authoring)"]
        subgraph Engine ["UniEngine: DesignSubengine (S_trans)"]
            Sub["DesignSubengine<br/>SVG / CSS Flex-Grid / W3C Token Engine"]
            Bridge["Penpot Bridge (via WebKernel)<br/>REST · MCP · Plugin WS Sync"]
            Sub <--> Bridge
        end

        subgraph Kernels ["Union 4 Kernels"]
            PK["PointerKernel<br/>design.file / page / board / component / token_set<br/>compose / decompose / whereUsed / h_canon"]
            DBK["DbKernel (.unimap/kernels.db)<br/>SQLite + openCypher 双范式索引"]
            VK["VaultKernel<br/>W 编创域对齐 · M_dir 原料索引 · 硬隔离 P"]
        end

        subgraph Synergy ["跨模块协同 (Staging)"]
            Unidit["UniDit Sidecar<br/>unidit_bindings (one-way / two-way-lens)"]
            Code["前端源码 (CSS / Tailwind / TS)"]
            Office["UniOffice / UniMap / UniManager"]
        end
    end

    subgraph ProdDir ["productRoot (P: &lt;workspaceName&gt;-product)"]
        Out["Product (S_done)<br/>SVG · PNG · PDF · W3C JSON/CSS · HTML Spec"]
    end

    Mat -->|"π_proj 零拷贝投影注入"| Sub
    Src <-->|"∂S_in / 双向受控同步"| Bridge
    Sub <--> Kernels
    PK -->|"Token / Spec 源原语 p_src"| Unidit
    Unidit -->|"a_sem / a_slot 同步"| Code
    PK -->|"π_proj 实时引用"| Office
    Kernels -->|"product.bake (β_bake ∘ β_strip)"| Out
```

### 2.1 三目录物理分工与 `PointerKernel` / `DbKernel` 建模

在三目录实例绑定下，设计资产按生命周期严格分置于 $(M_{\mathrm{dir}}, W, P)$，并由 `PointerNode`（`ptr:<ulid>`）统一编址（持久化于 $W$ 内的 `<workspaceRoot>/.unimap/kernels.db`）：

1. **`materialsRoot`（$M_{\mathrm{dir}}$，默认 `<workspaceName>-materials`）**：存放未加工的设计原始参考图、品牌字体文件、摄影/图标素材包与未烘焙灵感资产，由 `UniMaterials` 负责摄取、去重、标签 DAG 与色板抽取；
2. **`workspaceRoot`（$W$）**：存放活态编创中的设计工程清单（`.udsn.json`）、活跃 W3C Token 定义、`UniDit` 代码/文档绑定记录以及 `.unimap/kernels.db` 双范式索引；
3. **`productRoot`（$P$，默认 `<workspaceName>-product`）**：非受控交付根目录，专用于存放 `product.bake` 烘焙输出的完成态 SVG / PNG / PDF 切图、编译后的 CSS/Tailwind/JSON Design Tokens 与离线 HTML 规范手册。

| Pointer `kind` | 稳定别名格式 | 核心属性（`props`） | 语义角色 |
| :--- | :--- | :--- | :--- |
| `design.file` | `design://file/<id>`（可伴随 `vault://<relPath>`） | `name`、`penpotFileId`、`penpotTeamId`、`schemaVersion`、`syncMode`（`local \| penpot-pull \| penpot-bidi`）、`lastSyncedRev` | 顶层设计工程根节点，对应 $W$ 内的 `.udsn.json` 或镜像的 Penpot 文件 |
| `design.page` | `design://page/<fileId>/<pageId>` | `name`、`index`、`background`、`penpotPageId`、`boardCount` | 设计工程内的分页画布容器 |
| `design.board` | `design://board/<fileId>/<boardId>` | `name`、`width`、`height`、`layoutMode`（`none \| flex \| grid`）、`cssLayoutProps`、`svgSnippetRef`、`exportPresets` | 核心画板单元，承载响应网格/弹性布局规格与导出切片配置 |
| `design.component` | `PointerNode`（`design://component/<fileId>/<componentId>`） | `name`、`variantGroup`、`propsSchema`、`svgTemplate`、`cssRules`、`penpotComponentId` | 可复用组件母版；实例节点通过 `INSTANTIATES` 边溯源至此 |
| `design.token_set` | `design://tokens/<fileId>/<setSlug>` | `name`、`format`（`w3c-dtcg`）、`tokens`（color/dimension/typography/shadow JSON 树）、`parentSetId`、`themeGroup` | W3C Design Tokens 规范集合，支持继承覆盖与多主题映射 |

- **`compose` / `decompose` 严格 DAG 层级**：
  - `design.file --CONTAINS--> design.page --CONTAINS--> design.board`；
  - `design.board --CONTAINS--> design.component`（或 `design.board --INSTANTIATES--> design.component`）；
  - `design.file --USES_TOKENS--> design.token_set`（多个 `token_set` 之间允许 `EXTENDS` DAG 继承）。
  - 调用 `PointerKernel.decompose` 可按需从任意 `design.file` 或 `design.board` 展开完整子图（页面、组件依赖、关联令牌与 $M_{\mathrm{dir}}$ 中注入的原料），无需提前全量加载整库图形树。
- **`whereUsed` 跨模块影响分析**：
  - 变更某个基础颜色 Token（如 `color.brand.primary`）或按钮组件 `design.component` 时，通过 `PointerKernel.whereUsed` 与 `DbKernel.cypher` 沿 `INSTANTIATES` / `USES_TOKENS` / `unidit.binding` 反向遍历，秒级定位受影响的画板、$W$ 内前端源码文件、PRD 文档与 `UniManager` 任务卡。
- **`h_canon`（`canonical_hash`）规范化**：
  - 对 `design.token_set` 按键名字典序规约、对 `design.board` 按布局树结构与样式属性规约并剥离 Penpot 随机节点 ID 与画布绝对坐标偏移，计算 $h_{\mathrm{canon}} = H(\mathrm{NF}(x))$，确保「仅移动画布浏览视口」或「无关序列化顺序变化」不触发虚假的下游代码重建。

### 2.2 与 `UniMaterials`（$M_{\mathrm{dir}}$）的原料协同

设计工作流重度依赖参考图、图标、品牌字体与配色方案。`DesignSubengine` 直接跨目录引用驻留于 `materialsRoot`（$M_{\mathrm{dir}}$）的受管原料，绝不在 $W$ 内重复拷贝原始二进制包：

1. **零拷贝原料引用（$M_{\mathrm{dir}} \xrightarrow{\pi_{\mathrm{proj}}} W$）**：画板或组件引用图像（`assetType: 'image'`）与字体（`assetType: 'font'`）时，持有标准 `pointerRef = <materialPtrId, projection, params>` 并写入 `USES_MATERIAL` 边；画布渲染时经 $\pi_{\mathrm{proj}}$ 按需从 $M_{\mathrm{dir}}$ 读取受控原图或生成缩略图切片。
2. **色板与语义抽取入令牌**：将 `UniMaterials` 提取的 `material.item.props.colorPalette` 直接映射投影为位于 $W$ 的 `design.token_set` 候选调色板（写入 `DERIVED_FROM` 边），实现「$M_{\mathrm{dir}}$ 灵感收集 $\to$ $W$ 设计系统 Token」一键转化。
3. **反向资产沉淀**：若设计产出物需要作为后续项目的参考原料，可显式注册入 `UniMaterials`（`M_dir`），或经 `product.bake` 输出正式视觉交付物至 $P$。

### 2.3 与 `UniDit` Sidecar（$W$ 内跨制品联动）

依托 [unidit-sidecar-architecture.md](unidit-sidecar-architecture.md)，`UniDesign` 将设计资产无缝接入 $W$ 内的编码与文档工作流：

1. **`design.token_set` $\leftrightarrow$ 前端样式源码（`two-way-lens` / `one-way-auto`）**：
   - 将 `design.token_set` 提取为源范畴原语 $p_{\mathrm{src}}$，经 `UniDit` 函子投影为 CSS Custom Properties（`:root { --color-... }`）、Tailwind `theme.extend` 对象或 TypeScript 常量，通过语义锚点 $a_{\mathrm{sem}}$ 绑定到 $W$ 内代码仓库的 `tokens.css` / `theme.ts`。
   - 选定 `two-way-lens` 时，工程师在 IDE 内微调某个安全范围内的色值或间距，经人类 Diff 确认即可反向写回 `design.token_set` 并同步至 Penpot。
2. **`design.board` / `design.component` $\to$ 文档与导图**：
   - 在 $W$ 内的 `UniOffice` PRD 或 `UniMap` 架构导图中插入画板预览、组件属性表或实时交互规范块；上游画板布局或组件 Props 变更后，$h_{\mathrm{canon}}$ 变化自动在目标文档触发 `UniDit` CodeLens 更新提示。

### 2.4 `product.bake`（$W \to P$）完成态交付

当设计进入评审定稿、切图交付或前端构建发布阶段，执行 `product.bake`（$\beta_{\mathrm{bake}}$）跨越交付边界 $\partial S_{\mathrm{out}}$，将 $M_{\mathrm{dir}}$ 与 $W$ 间的活态引用全部求值固化并写入非受控 `productRoot`（$P$）：

1. **矢量与栅格图形烘焙**：将 `design.board` 内引用的全部 $M_{\mathrm{dir}}$ 图片/字体与嵌套 `design.component` 递归求值内联，输出完全自包含的 **SVG**、**PNG**（支持 `@1x/@2x/@3x` 倍率）与 **PDF** 交付件至 $P$。
2. **令牌与样式编译烘焙**：输出剥离内部指针元数据的标准 **W3C JSON Design Tokens**（`.tokens.json`）、**CSS Variables** 与 **Tailwind Preset** 至 $P$。
3. **静态规范交付包（HTML Spec）**：在 $P$ 生成可脱离 UniEngine 离线打开的静态 **HTML/CSS 设计规范手册**，同步由 $\beta_{\mathrm{strip}}$ 清除全部 `UniDit` 槽位锚点 $a_{\mathrm{slot}}$ 与 `ptr:<ulid>` 运行时依赖，保证 $P$ 内产物纯净可分发且不被 `VaultKernel` 反向索引。

---

## 3. 子引擎、RPC、MCP、CLI 与薄前端蓝图

### 3.1 后端子引擎：`packages/uniengine/src/design/`

`DesignSubengine` 挂载于 `UniEngine` 服务容器（`gateway.services.design`），内部按单一职责模块化划分：

- `types.ts`：定义 `DesignFileRecord`、`DesignBoardNode`、`DesignComponentDef`、`W3CTokenSet`、`PenpotSyncConfig` 与导出预设契约；
- `store.ts`：基于 `DbKernel`（SQLite + openCypher，驻留于 $W$ `.unimap/kernels.db`）与 `PointerKernel` 实现五类 `design.*` 节点的 CRUD、`compose`/`decompose`、`whereUsed` 及 `canonical_hash` 计算；
- `svgEngine.ts`：Local-first SVG 与 CSS Grid/Flexbox 布局模型解析、组合求值与规范化引擎（零重外部依赖）；
- `tokenEngine.ts`：W3C Design Tokens 解析、别名引用展开、循环引用校验及 CSS / Tailwind / TypeScript 目标投影生成；
- `penpotBridge.ts`：经 `WebKernel` 对接自托管 Penpot REST API / 官方 MCP / Plugin WebSocket Bridge 的增量拉推与冲突检测适配器；
- `bake.ts`：实现 $\beta_{\mathrm{bake}}$ 导出管线（聚合 $M_{\mathrm{dir}}$ 媒体资产与 $W$ 工程规范，输出 SVG / PNG / PDF / `.tokens.json` / CSS / HTML Spec 落盘至 `productRoot` $P$）；
- `index.ts`：`DesignSubengine` 统一装配与生命周期管理。

### 3.2 Gateway RPC 命名空间：`design.*`

| RPC 方法 | 职责与参数要点 |
| :--- | :--- |
| `design.file.create` / `get` / `list` | 管理位于 $W$ 的 `design.file` 工程；支持从模板、SVG 或关联 Penpot `fileId` 初始化 |
| `design.board.upsert` / `get` / `list` | 创建或更新画板（布局模式、CSS Flex/Grid 约束、SVG 树与源自 $M_{\mathrm{dir}}$ 的 `UniMaterials` 原料投影挂载） |
| `design.component.upsert` / `instantiate` | 注册组件母版并在指定画板创建 `INSTANTIATES` 实例引用 |
| `design.tokens.get` / `set` / `resolve` | 读写 W3C Design Tokens 集，支持按主题求值解析全部别名引用 |
| `design.tokens.project` | 将 `design.token_set` 投影为 CSS Variables / Tailwind / TS 片段（对接 `pointer.project` 与 `UniDit`） |
| `design.whereUsed` | 基于 `PointerKernel` 与 `DbKernel.cypher` 溯源组件或 Token 的跨画板、跨代码与跨文档引用 |
| `design.penpot.status` / `pull` / `push` | 探测自托管 Penpot 实例与 Plugin WS 状态，执行受控拉取镜像或回推更新 |
| `design.bake` | 触发 `product.bake`，将选定画板、组件或 Token 集烘焙导出至非受控 `productRoot`（$P$） |

### 3.3 MCP 工具集（`@uni/uni-mcp`）与 `ue design` CLI

- **MCP 工具（`union_design_*`）**：遵循 `UniMcpPolicy`（`--read-only`、`--allow design`、`--deny`）：
  - 只读检视类：`union_design_list`、`union_design_inspect`（展开页面/画板树、CSS 布局参数与关联组件）、`union_design_tokens_get`、`union_design_where_used`；
  - 受控写入与导出类：`union_design_board_upsert`、`union_design_component_upsert`、`union_design_tokens_set`、`union_design_penpot_sync`、`union_design_bake`。
- **`ue design` CLI（`packages/uni-cli`，自动绑定当前实例的 `materialsRoot` / `workspaceRoot` / `productRoot`）**：
  - `ue design init <name> [--penpot-file <id>]`
  - `ue design list [--file <id>]`
  - `ue design tokens export <fileId> [--format w3c|css|tailwind|ts]`
  - `ue design penpot status | sync <fileId> [--direction pull|push]`
  - `ue design bake <fileId> [--targets svg,png,tokens,html] [--product <dir>]`

### 3.4 薄前端蓝图：`vscode-unidesign`

`vscode-unidesign` 严格作为位于人类交互边界 $\partial h$ 的纯薄客户端，全部状态通过 `@uni/gateway-client` 同步：

1. **Activity Bar 视图树**：分层展示受管 `design.file` $\to$ `design.page` $\to$ `design.board` / `design.component` / `design.token_set`，标示同步状态（Local / Penpot Synced / Conflict）、关联的 $M_{\mathrm{dir}}$ 原料引用与反向 `whereUsed` 计数。
2. **嵌入式 Webview 工作台**：
   - **画布检视与 Penpot 联动面板**：在本地模式直接渲染高保真矢量 SVG 与 Flexbox/Grid 盒模型标尺；若配置了自托管 Penpot 实例，可切换为受控内嵌/伴随视图并与选中节点实时联动；
   - **Design Token 可视化编辑器**：支持颜色拾取、语义别名跳转、对比度检查及 `UniDit` 绑定代码一键跳转；
   - **一键交付栏（Bake to `productRoot`）**：选择目标导出格式组合（SVG / PNG / PDF / W3C JSON / CSS / HTML Spec）直接输出至非受控目录 $P$（`productRoot`）并打开产物路径。

---

## 4. 分阶段实施路线图（Phased Implementation Roadmap）

### Phase D1：Local-First SVG + W3C Design Token 引擎与 Penpot REST/MCP 桥接 Demo

1. 在 `packages/uniengine/src/design/` 落地 `DesignSubengine`，完全基于 `DbKernel`、`PointerKernel`、`VaultKernel` 与 `WebKernel` 实现五类 `design.*` 节点、DAG `compose`/`decompose` 与 `canonical_hash`，对齐三目录（$M_{\mathrm{dir}} \to W \to P$）实例绑定。
2. 交付 Local-First SVG 组合引擎与 W3C Design Token 解析/投影引擎（支持在 $W$ 内编辑并一键导出 CSS Variables、Tailwind 与自包含 HTML Spec 至 `productRoot` $P$）。
3. 实现 `PenpotBridge` 初版（通过 `WebKernel` 连接自托管 Penpot REST API 与官方 MCP Server 完成单向拉取镜像），注册 `design.*` RPC、`union_design_*` MCP 工具与 `ue design` CLI。
4. 交付 `vscode-unidesign` 最小可运行薄客户端（Activity Bar 树 + SVG/Flex-Grid 检视器 + Token 编辑器 + 一键 `productRoot` 烘焙导出），完成打包与就地安装验证。

### Phase D2：Penpot Docker / Plugin WebSocket 实时双向同步与 `UniDit` 深度联动

1. 打通 Penpot Plugin WebSocket Bridge，实现画布选区联动、Token 双向实时同步与基于 $h_{\mathrm{canon}}$ 的乐观并发冲突提示。
2. 深度接入 `UniMaterials`（从 `materialsRoot` $M_{\mathrm{dir}}$ 将图片/字体/色板经 $\pi_{\mathrm{proj}}$ 注入 $W$ 画板）与 `UniDit` Sidecar（`design.token_set` $\leftrightarrow$ $W$ 内前端 CSS/TS 代码 `two-way-lens` 绑定与 CodeLens Diff 审批）。
3. 补齐高保真栅格/文档烘焙能力（PNG / PDF 多倍率切图导出至 `productRoot` $P$，按需协同 `UniOffice` / 离屏渲染管线）。

### Phase D3：Agent Design-to-Code 自主闭环

1. 结合 `UniAgents`（受控 `SessionSlot`）与 `UniManager`（`manager.issue` 关联 `design.board`），支持 Agent 读取 $W$ 中的画板 CSS Grid/Flexbox 结构与 W3C Token、自动生成或更新前端组件源码，并通过 `UniDit` 建立持久绑定。
2. 形成「需求拆解（`UniManager`）$\to$ 原料集采（`UniMaterials` / $M_{\mathrm{dir}}$）$\to$ 开放设计（`UniDesign` / $W$）$\to$ 编码与视觉回归自检（`UniAgents` + `UniDit`）$\to$ 静态交付（`product.bake` / $P$）」端到端生产闭环。
