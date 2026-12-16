# Spec: vscode-unidataset 独立插件构建与从 Unimap 彻底解耦规范

## 1. 目标与背景 (Goal & Context)
- 目前 `vscode-unimap` 既充当思维导图（.um）的图形编辑器，又内置了 `datasetsView`（多维表格、代码切片、图谱、文献摘录等多维数据集）以及 `unimap.dataset-editor` 自定义编辑器。这导致 Unimap 职责过载、概念混杂（Vault 与 DB 边界模糊）。
- 本规范将多维数据库与数据集的全部管理、查看与编辑逻辑从 `vscode-unimap` 彻底剥离，新建纯正独立的 **`vscode-unidataset`** 薄客户端插件。
- 明确划分 **Vault（物理知识库根容器）** 与 **DB / Dataset（库内的结构化多维数据集）** 概念边界。
- 补全 `vscode-unidataset` 独立图标资产与 Activity Bar 视图。

---

## 2. 职责与架构划分 (Architecture & Boundaries)

```
┌──────────────────────────────────────────────┐
│           UniEngine Server 内核              │
│  - VaultRegistry: 管理物理 Vault 根路径       │
│  - DB / Dataset 存储引擎: .unimap/db/<cat>   │
└──────────────────────────────────────────────┘
                       ▲
                       │ @uni/gateway-client (RPC / WS)
                       │ (免配置自动发现活跃 Server)
          ┌────────────┴────────────┐
          ▼                         ▼
┌──────────────────┐      ┌──────────────────────────┐
│  vscode-unimap   │      │    vscode-unidataset     │
│ (思维导图薄客户端) │      │   (多维数据库薄客户端)   │
│ - 专注 .um 文件   │      │ - 专属 Activity Bar 图标 │
│ - 导图树/大纲/视图│      │ - 数据库/数据集树视图    │
│ - 剥离所有 dataset│      │ - 独立 Table/Graph 编辑器│
└──────────────────┘      └──────────────────────────┘
```

---

## 3. `vscode-unidataset` 插件设计

### 3.1 扩展基本信息
- **ID / Name**: `vscode-unidataset`（发布标识：`union.unidataset`）
- **图标**: `media/unidataset.svg`（Activity Bar）与 `media/unidataset-128.png`（Marketplace icon）
- **视图容器**: `viewsContainers.activitybar` -> `unidataset-sidebar`（Title: "Unidataset"）
- **视图**: `views.unidataset-sidebar` -> `unidataset.datasets`（Title: "数据库与数据集 (Datasets & DB)"）
- **自定义编辑器**: `unidataset.editor`（匹配虚拟协议 `unidataset:/`，支持 Tables、Graphs、Code、Literature、Docs）

### 3.2 交互命令
- `unidataset.refresh`：刷新数据库与数据集列表
- `unidataset.createItem`：新建数据项（表格、图谱等）
- `unidataset.openItem`：打开数据项编辑器
- `unidataset.deleteItem`：删除数据项
- `unidataset.exportItem`：导出数据项为 JSON / CSV

---

## 4. `vscode-unimap` 瘦身方案 (Clean Up Unimap)
- 从 `vscode-unimap/package.json` 中移除：
  - `views.unimap-sidebar` 下的 `unimap.datasets` 树视图；
  - `customEditors` 下的 `unimap.dataset-editor`；
  - 数据集相关的命令：`unimap.openDatasets`, `unimap.openDataset`, `unimap.createDatasetItem`, `unimap.deleteDatasetItem`, `unimap.saveDatasetItem` 等；
- 从 `vscode-unimap/src/` 中删除或剥离：
  - `datasetsView.ts`；
  - `extension.ts` 中的数据集注册与消息处理分支，仅保留导图（.um）及节点编辑逻辑；
- 保持向后兼容的引用补全：保留 `::ref(unidataset://…)` 语法支持（通过 gateway 直接查询远端 DB 对象列表）。

---

## 5. 文档与图标资产规范
- 资产归档：将 `unidataset.svg` / `unidataset-128.png` 配置就位并同步至 `resources/icons/union-icons/`；
- 更新各插件 README 与根目录文档，消除概念混淆。
