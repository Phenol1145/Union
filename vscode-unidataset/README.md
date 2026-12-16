# UniData VSCode 插件（UniOffice 结构化数据库伴侣）

UniData（`union.unidata` v0.3.1）是 Union 统一生产力操作系统中面向 **UniOffice（Docs / Sheets / Slides）的结构化数据库伴侣（Database Companion）**，遵循三目录绑定规范（`materials` / `workspace` / `product`）并与 **UniMaterials** 完成职责正交分拆：

- **UniMaterials**：负责文献（Zotero / DOI）、网页快照、图片/音视频等跨模态原料的摄取、标签 DAG 与合集管理；
- **UniData**：聚焦结构化 **TableDB（多维数据表）**、**GraphDB（有向箭图与动力学网络）**、**SQL / openCypher 只读查询控制台** 及 **UniOffice 活块绑定与 `.xlsx` 导出**。

---

## 核心特性

- **TableDB（多维结构化数据表）**：全高多维表格编辑（增删行列、列移序、行列首对齐轮换、单元格 Markdown 与 `$公式$`）；双模式键盘状态机（布局态 `hjkl`/方向键 · `Space`/`F2` 编辑 · `Enter` 下插行 · `Tab` 右插列；编辑态 `Shift+Enter` 提交 · `Esc` 放弃）；
- **UniOffice 伴侣桥接**：TableDB 编辑器内嵌协议徽标（`unidataset://tables/<id>`），支持一键复制 **`:::live-table`** 活块引用粘贴至 `.udoc` / `.md`，以及一键生成标准 OOXML `.xlsx` 文件落盘 `productRoot` 并直接在 UniOffice 中打开；
- **GraphDB（有向箭图与动力学网络）**：固定列表格数据库编辑器（`[节点表] | [边表] | [类型定义]`）与独立动力学模拟视图（`unidataset.openDynamics`）；
- **SQL / openCypher 查询控制台**：`unidata.queryConsole` 面板支持只读 SQL（`SELECT` / `WITH` / `EXPLAIN`）与 openCypher（`MATCH ... RETURN ...`）双模式切换、快捷示例查询、结果表呈现，以及一键将查询结果存为 TableDB 或复制 UniOffice 活块引用；
- **聚焦侧边栏与旧桶安全迁出**：侧边栏仅展示虚拟文件夹（`.sort` 索引及用户 DB 分组）、`TableDB` 与 `GraphDB`；仅当旧桶（`literature` / `web` / `materials` / `docs` / `code` / `mixed`）仍存在存量数据时在底部显示单个折叠节点「旧桶归档（已迁至 UniMaterials）」，可只读检视或一键迁移至 UniMaterials；
- **实时双向同步与零配置连接**：`autoSync` 防抖自动同步 + 跨客户端 WS 热刷新；经 `@uni/gateway-client` 自动发现活跃 UniEngine Server。

---

## 启动与使用

### 1. 启动底层引擎

```bash
uni server start --vault ~/.unimap --daemon
```

### 2. 在 VSCode 中使用

1. 点击左侧活动栏 **UniData** 图标；
2. 点击标题栏终端图标 `$(terminal)` 打开 **SQL / openCypher 查询控制台**，或新建 / 打开 `TableDB` 与 `GraphDB`；
3. 在 TableDB 编辑器中点击 **复制 UniOffice 活块引用** 或 **导出至 UniOffice (.xlsx)**，将结构化数据直接注入 UniOffice 文档与工作簿；
4. 若侧边栏底部出现「旧桶归档（已迁至 UniMaterials）」，可点击行内 `$(export)` 按钮一键迁移存量文献/网页/素材至 UniMaterials。

---

## 支持的命令 (Commands)

| 命令 ID | 标题 | 入口 | 作用域 |
| --- | --- | --- | --- |
| `unidataset.openQueryConsole` | UniData: 打开 SQL / openCypher 查询控制台 | 侧边栏标题栏 `$(terminal)` · 编辑器标题栏 · 命令面板 | 全局 |
| `unidataset.exportTableToUniOffice` | UniData: 导出为 UniOffice 表格 (.xlsx) / 复制活块引用 | TableDB 行内/右键 `$(file-symlink-file)` · TableDB 编辑器标题栏 · 命令面板 | TableDB |
| `unidataset.migrateToUniMaterials` | UniData: 一键迁移旧文献/网页/素材桶至 UniMaterials | 旧桶归档行内/右键 `$(export)` · 侧边栏菜单 · 命令面板 | 全局 |
| `unidataset.refresh` | UniData: 刷新数据集列表 | 侧边栏标题栏 `$(refresh)` · 命令面板 | 全局 |
| `unidataset.openDataset` | UniData: 打开数据集... | 树项单击 · 命令面板 | 全局 |
| `unidataset.createDatasetItem` | UniData: 新建数据集... | 分类右键 / 标题栏 `$(add)` · 命令面板 | 全局 |
| `unidataset.renameDatasetItem` | UniData: 重命名数据集 | 数据项右键 | 仅侧边栏树（命令面板隐藏） |
| `unidataset.deleteDatasetItem` | UniData: 删除数据集 | 数据项右键 / 内联 `$(trash)` | 仅侧边栏树（命令面板隐藏） |
| `unidataset.saveDatasetItem` | UniData: 保存当前数据集 | `Cmd+S` / `Ctrl+S` · 命令面板 | 仅数据集编辑器激活时 |
| `unidataset.reloadDatasetItem` | UniData: 重载当前数据集 | 命令面板 | 仅数据集编辑器激活时 |
| `unidataset.openDynamics` | UniData: 打开动力学模拟视图 (Graph) | `graphItem` 右键 / 内联 `$(pulse)` · 图谱编辑器顶栏 · 命令面板 | GraphDB |
| `unidataset.queryPointer` | UniData: Pointer 双范式检索 (Cypher / SQL) | 侧边栏菜单 · 命令面板 | 全局 |
| `unidataset.decomposePointer` | UniData: 解构 Pointer 结构与复用溯源 | 树项右键 · 命令面板 | 全局 |
| `unidataset.checkServer` | UniData: 重连 UniEngine Server | 状态栏 · 侧边栏 · 命令面板 | 全局 |
| `unidataset.setServerUrl` | UniData: 配置 UniEngine Server 地址 | 侧边栏 · 命令面板 | 全局 |

---

## 表格编辑器键盘速查

| 模式 | 键 | 行为 |
| --- | --- | --- |
| 布局态 | `h` `j` `k` `l` / 方向键 | 移动焦点格（上/左出界进入列首/行首） |
| 布局态 | `Space` / `F2` / 双击 | 进入编辑态（行列首 `Space` 轮换对齐） |
| 布局态 | `Enter` | 当前行的下方插入新行 |
| 布局态 | `Tab` | 当前列的右侧插入新列 |
| 编辑态 | `Enter` / `Shift+Enter` | 保存草稿并退出编辑态 |
| 编辑态 | `Esc` | 放弃草稿，回到布局态 |
| 编辑态 | 焦点离开输入框 | 自动保存草稿（blur 兜底） |
