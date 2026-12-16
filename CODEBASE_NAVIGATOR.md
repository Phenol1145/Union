# Uni- 生产力操作系统全景代码目录与审查指南 (CODEBASE_NAVIGATOR.md)

欢迎进入 **Uni- 生产力操作系统全家桶（Union）** 的全景代码架构。本项目采用 **Monorepo 三层架构**（`packages/` 核心引擎层 → `apps/` 独立应用层 → `vscode-*` 插件层），将底层通用真理层、人机双轨控制中枢、三大多模态生产套件及官方整合包高度统一。

---

## 🗺️ 一、 核心架构拓扑图

根据最新的人机双轨控制论架构，各模块的关系与数据流如下：

```mermaid
flowchart TD
    %% 角色与输入层
    subgraph Input_Layer ["👤 & 🤖 双轨控制输入层"]
        A1[Human 人类用户]
        A2[Agent 智能体]
    end

    %% 核心引擎层
    subgraph Engine_Layer ["⚙️ 核心引擎层 packages/"]
        E1("Unimap Engine (packages/unimap-engine/)<br/>AST 模型 / 布局算法 / 雷达几何 / .um·.olook 编解码")
        G[("Unidataset (packages/unidataset/)<br/>共享数据集与绑定引用中枢")]
    end

    %% 独立应用层
    subgraph App_Layer ["🖥️ 独立应用层 apps/"]
        D1("Unimap Desktop (apps/unimap-desktop/)<br/>脱离 VSCode 的桌面 / Web 独立版")
    end

    %% 控制枢纽层
    subgraph Control_Hub ["⚡ 双中枢调度网络"]
        B1("Unikeys (vscode-unikeys/)<br/>键盘流与Command编排中枢")
        B2("UniMCP (vscode-unimcp/)<br/>伴随感知与环境调优协议中枢")
    end

    %% 编辑赋能层
    subgraph Augment_Layer ["🚀 强化编辑流"]
        C4("Unidit (vscode-unidit/)<br/>智能代码片段与模板中枢")
    end

    %% 业务生产层
    subgraph Production_Suite ["📦 核心知识生产矩阵"]
        C1("Unimap (vscode-unimap/ + src/)<br/>VSCode CustomEditor 与导图视图，思维导图与知识网络")
        C2("Unidoc (vscode-unidoc/)<br/>Office全格式与长文中心")
        C3("Unipapers (vscode-unipapers/)<br/>学术研读与Zotero文献中心")
    end

    %% 控制连线
    A1 -->|Operating| B1
    A2 -->|Operating| B2

    B1 -->|Control| C4
    B1 -->|Control| C1
    B1 -->|Control| C2
    B1 -->|Control| C3

    C4 -->|Augment & Control| C1
    C4 -->|Augment & Control| C2
    C4 -->|Augment & Control| C3

    B2 -->|Operating| B1
    B2 -->|Operating| C4
    B2 -->|Operating| C1
    B2 -->|Operating| C2
    B2 -->|Operating| C3

    %% 引擎下沉与复用
    C1 -->|EngineAPI| E1
    D1 -->|EngineAPI| E1

    %% 数据下沉
    C1 -->|SendData| G
    C2 -->|SendData| G
    C3 -->|SendData| G
    D1 -->|SendData| G
```

---

## 📂 二、 根目录工程矩阵一览（三层架构）

### 第一层：核心引擎与自主生产集群 `packages/`

| 模块目录 | 角色定位 | 技术栈 | 核心职责 |
| :--- | :--- | :--- | :--- |
| **`packages/uniengine/`** | **UniEngine 统一核心引擎** | 纯 TypeScript（零宿主依赖） | 全生态统一计算底座，聚合导图内核、公共真理层、PTC矩阵执行切片、FSM状态机与自主专家集群，实现彻底的前后端解耦 |
| **`packages/unimap-engine/`** | **Unimap 核心引擎** | 纯 TypeScript（零运行时依赖） | AST 数据模型（`MindMapDocument`/`MindMapNode`/流程图）、六种布局算法（mind/btree/filetree/fishbone/tianpan）+ `computeLayout`、雷达图几何、`.um`/`.olook` 编解码与文件树双向转换 |
| **`packages/unidataset/`** | **全生态公共真理层** | TypeScript (无外部重度依赖) | 6 大数据集模型 Schema、`uni://` 万物指针解析（PointerEngine）、In-Flight 写入自抑、事件总线 |
| **`packages/uniagents/`** | **UniAgents Engine (执行后端)** | TypeScript + Pi-Agent | 四大专业 Worker（Coding / Research / Design / Verification）、声明式 Entity 引擎、Skill Vault、Communication & Memory 表库与遥测采集器 |

### 第二层：独立应用层 `apps/`

| 模块目录 | 角色定位 | 技术栈 | 核心职责 |
| :--- | :--- | :--- | :--- |
| **`apps/unimap-desktop/`** | **Unimap 独立桌面 / Web 版** | Vue 3 + Pinia + Vite | 脱离 VSCode 宿主的独立 Unimap 应用，直接消费 `@uni/unimap-engine` 与 `@uni/unidataset` 源码直连 |

### 第三层：VSCode 插件层 `vscode-*`

| 模块目录 | 角色定位 | 技术栈 | 核心职责 |
| :--- | :--- | :--- | :--- |
| **`vscode-unimap/`** | **Unimap VSCode 中枢（CustomEditor & View）** | TypeScript + Vue 3 Webview | 自定义编辑器打开 `.um`/`.olook`、原生 Explorer 导图目录树、极简工具栏、快捷键驱动缓存栏、SVG/Canvas 导图渲染（Webview 源码在根 `src/`，构建产物注入 `media/webview`） |
| **`vscode-unikeys/`** | **`Unikeys` 键盘流中枢** | TypeScript + FSM + Webview | 原生 Command/Keybinding 可视化 Studio、自举全键盘流、弹性自适应网格 |
| **`vscode-unidoc/`** | **`Unidoc` 办公全格式中枢** | TypeScript + OpenXML | `.docx`、`.xlsx`、`.pptx`、`.md` 查看与轻量编辑，表格/划线直通数据集 |
| **`vscode-unidit/`** | **`Unidit` 片段与模板中枢** | TypeScript + VSCode Snippets | VSCode 原生 `.code-snippets` 读写管理、`Alt+S` 选区一键生成、`Alt+J` 字母飞梭 |
| **`vscode-unipapers/`** | **`Unipapers` 学术研读中枢** | TypeScript + PDF.js + Zotero API | Zotero 本地文库直通、内置 PDF 双向划线批注、文献摘录卡片投影入库 |
| **`vscode-unimcp/`** | **`UniMCP` 伴随开发中枢** | TypeScript + MCP SDK | 开发者视觉焦点感知、工作区环境就绪诊断、大密度多源搜索挂载引擎 |
| **`vscode-uniagents/`** | **`UniAgents Dashboard` 生产控制台** | TypeScript + Webview | 生产专家集群状态（READY/BUSY）看板、任务调度历史与指针回溯 |
| **`vscode-union/`** | **`Union` 全家桶整合包** | VSCode Extension Pack | 官方元插件包，一键联动安装纳管全套 Uni- 生产力工具（Unimap, Unikeys, UniMCP, Unipapers, Unidoc, Unidit, UniAgents） |

### 其他

| 模块目录 | 角色定位 | 技术栈 | 核心职责 |
| :--- | :--- | :--- | :--- |
| **`resources/icons/`** | **`Uni- Identity` 品牌资产** | 矢量 SVG | 6 大产品极简 Monogram 连字（$U, U+D, U+M, U+K, U+C, U+P$）完全态与剪影态 |

---

## 🧭 三、 分模块代码审查重点与路径指南

建议按照 **“核心引擎层 $\to$ 独立应用层 $\to$ 插件层（控制中枢 $\to$ 生产应用 $\to$ 整合装配）”** 的顺序进行代码 Review：

### 1. 审查第一站：核心引擎层 (`packages/unimap-engine/` & `packages/unidataset/`)
- 📄 **`unimap-engine/src/model/index.ts`**：查看导图 AST 强类型定义（`MindMapNode`/`MindMapDocument`/`FlowDocument`）、类型守卫与工厂函数；
- 📄 **`unimap-engine/src/layout/index.ts` & `layout/mind.ts` 等**：审查 `computeLayout` 分派与六种布局算法的实现；
- 📄 **`unimap-engine/src/codec/um.ts` & `olook.ts`**：审查 `.um`/`.olook` 文件包装与编解码；
- 📄 **`unidataset/src/core/types.ts`**：查看 6 大标准化数据集（`tables`、`graphs`、`code`、`literature`、`docs`、`materials`）的 TypeScript 强类型定义；
- 📄 **`unidataset/src/protocol/uri.ts` & `resolver.ts`**：审查 `unidataset://<category>/<id>#<fragment>` 协议编解码与局部数据切片抽取；
- 📄 **`unidataset/src/watcher/suppressor.ts`**：审查 `WriteSuppressor`（基于 In-Flight 内容哈希指纹池的自写抑制网关，杜绝文件系统回声死循环）。

### 2. 审查第二站：独立桌面 / Web 应用 (`apps/unimap-desktop/`)
- 📄 **`apps/unimap-desktop/vite.config.ts`**：审查对 `@uni/unimap-engine`、`@uni/unidataset/*` 的源码直连别名（与根项目同构，零 dist 依赖）；
- 📄 **`apps/unimap-desktop/src/`**：审查脱离 VSCode 宿主时的存储层替换与导图渲染复用。

### 3. 审查第三站：Unimap VSCode 中枢 (`vscode-unimap/` + 根 `src/`)
- 📄 **`vscode-unimap/src/extension.ts`**：审查 CustomEditor（`.um`/`.olook` 打开/保存/热同步）与 View 注册时序；
- 📄 **`vscode-unimap/src/mapsView.ts`**：审查纯正原生 Explorer 目录树（多级文件夹递归、折叠展开与原生右键菜单）；
- 📄 **`src/types/index.ts`**：审查对 `@uni/unimap-engine` 核心类型的再导出（应用侧零感知、无破坏性变更）；
- 📄 **`src/components/editor/MindMapCanvas.vue`**：审查文档加载时序防穿透守卫（`isVsCodeEnv()`）与快捷键驱动的缓存栏操作。

### 4. 审查第四站：人类与机器双中枢 (`vscode-unikeys/` & `vscode-unimcp/`)
- 📄 **`vscode-unikeys/src/extension.ts`**：
  - 审查 Unikeys 自身的 Command 系统（`unikeys.openStudio`、`unikeys.applyProfile`、`unikeys.unapplyProfile`）；
  - 审查 Studio 全键盘操作（`j/k`/`r`/`a`/`w`/`s`/`d`）的自举实现；
- 📄 **`vscode-unimcp/src/`**：
  - 审查活动编辑器光标、可见视窗与 Git 变更感知的事件流；
  - 审查针对 Node、Python、Rust 环境的智能诊断与 `.vscode/` 模板自动修补。

### 5. 审查第五站：强化编辑流 (`vscode-unidit/`)
- 📄 **`vscode-unidit/src/snippets/storage.ts` & `escaper.ts`**：
  - 审查如何纯粹基于 VSCode 原生规范读写 `.code-snippets` 文件；
  - 审查选区一键生成片段时的相对缩进保留与 `$` 符号转义；
- 📄 **`vscode-unidit/src/hint/hintEngine.ts`**：审查屏幕可见字符的 Homerow 2 字母零碰撞编码与双击键状态机。

### 6. 审查第六站：其余生产应用 (`vscode-unidoc/` & `vscode-unipapers/`)
- **Unidoc**：
  - 📄 **`vscode-unidoc/src/editor/officeDispatcher.ts`**：审查零依赖 OpenXML 解包与 `.docx`、`.xlsx`、`.pptx` 的多视图分派；
- **Unipapers**：
  - 📄 **`vscode-unipapers/src/zoteroClient.ts`**：确认 Zotero Local API 的只读安全通信边界，审查摘录卡片投影至 `unidataset` 的通道。

### 7. 审查第七站：官方整合与品牌 (`vscode-union/` & `resources/icons/`)
- 📄 **`vscode-union/package.json`**：审查 `extensionPack` 一键装配清单；
- 📄 **`docs/design/uni-brand-preview.html`**：直接在浏览器打开，审查 6 大产品的 Monogram 连字完全态与纯黑白剪影态在 16px-128px 下的视认硬度。

---

## 🧪 四、 自动化自证测试运行指南

所有模块均配备了极速自动化测试套件，您可在终端中一键复核：

```bash
# 1. 运行根目录与 Unimap 主测试 (Vitest)
npm test

# 2. 运行核心引擎 unimap-engine 全套测试（模型/布局/几何/编解码）
npm --prefix packages/unimap-engine test

# 3. 运行底层 unidataset 核心真理层全套并发测试
node --test packages/unidataset/test/*.test.ts

# 4. 运行 Unidoc Office 解包与数据集桥梁测试
npm --prefix vscode-unidoc test

# 5. 运行 Unidit 片段引擎与飞梭跳跃测试
npm --prefix vscode-unidit test

# 6. 运行 Unipapers 文献研读测试
npm --prefix vscode-unipapers test

# 7. 运行 Unikeys 快捷键 Studio 测试
npm --prefix vscode-unikeys test
```
