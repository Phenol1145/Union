# UniStorage (VSCode Thin Client · `union.unistorage@2.0.0`)

UniStorage 是 Union 生态的三域统一存储管理器（Triple-Directory Storage Hub）VSCode 薄客户端扩展，由原 UniMaterials 升级而来并保持向后兼容。

## 与 UniData 一起使用

UniStorage 使用 `unistorage.openWorkbench`、`unistorage.openDataset` 和 `unistorage.openQueryConsole` 打开工作台、数据集和查询控制台。原有的 `unimaterials.openWorkbench` 仍可用。UniData 保留自己的数据集树、编辑器和 `unidataset.*` 命令。

单独启用 UniStorage 时，原有的 `unidataset.*` 数据集命令会转给 UniStorage。启用 UniData 后，两者共有的旧命令由 UniData 处理。仅 UniStorage 提供的 `unidataset.newDataset` 仍转到 `unistorage.newDataset`。既有 `unidataset://tables/…` 活块和单元格引用保持不变。

可通过 `unistorage.autoSync` 和 `unistorage.autoSyncDelayMs` 单独设置自动同步。未设置的项沿用 `unidataset` 下的旧值。升级后如需重开旧的虚拟编辑器标签页，请从相应插件的数据集树打开。

## 架构定位

- **零本地业务存储**：统筹管理全部三个绑定存储域，所有元数据、标签 DAG、工作区文件树、产物烘焙与血缘溯源均通过 `@uni/gateway-client` 调用 UniEngine `materials.*`、`vault.*`、`product.*` 与 `pointer.*` RPC。
- **三目录绑定（Triple-Directory Binding）**：
  - **Materials (`materialsRoot`)**：外部摄取与原始素材存放区（`materials://file/<relPath>`）
  - **Workspace (`workspaceRoot`)**：受控创作与过渡态工作区（`vault://<relPath>`）
  - **Product (`productRoot`)**：导出参考文献、Bake 静态产物与交付物输出区
- **三域侧边栏导航 (`unistorage.nav`)**：
  1. `Materials (原料域)`：Quick Filters（全部原料 / Inbox / 已整理 / 学术论文 / 图像与字体 / 网页快照 / 音视频）、Collections、Smart Collections、Tags DAG
  2. `Workspace (工作区)`：基于 `vault.listEntries` 懒加载目录与文件树，支持新建文件夹、打开编辑（`.um` 优先 `unimap.open`）、Bake 至 Product、Reveal in OS
  3. `Product (产物区)`：基于 `product.list` 懒加载产物树，支持工作台实时预览、Reveal in OS、提升回 Materials
- **三域统一工作台（3-Space Unified Workbench）**：
  - 顶部三域切换器（`Materials` | `Workspace` | `Product`）+ 三目录路径与计数条 + Server 状态徽标
  - **Materials**：保留完整三栏复合原料工作台（分面检索、Grid/Masonry/List/Citation Table 四视图、元数据/标签/合集/附件/批注检查器、UniPapers 批注、BibTeX/RIS 导出）
  - **Workspace**：面包屑导航、扩展名过滤、新建目录、重命名、删除、Pointer 血缘溯源（`pointer.resolvePointer` / `whereUsed`）与 Bake 固化至 Product（`markdown | html | json | mermaid`）
  - **Product**：面包屑导航、产物分类过滤（`.apkg` / `.annotations` / `Design/SVG` / `Manager Reports` / `.xlsx` / `.ipynb` / `BibTeX/RIS`）、实时预览面板（转义文本 / JSON / 安全 SVG 预览）与一键提升回 Materials

## TableDB 键盘操作与公式预览

单击单元格进入浏览态，用方向键或 `hjkl` 移动。双击、按空格或 `F2` 进入编辑态。

| 快捷键 | 焦点位置 | 操作 |
| --- | --- | --- |
| `Enter` / `Shift+Enter` | 单元格，浏览或编辑时均可 | 在下方 / 上方插入空行，焦点落在同一列的新单元格。编辑时先提交输入 |
| `Tab` / `Shift+Tab` | 单元格，浏览或编辑时均可 | 在右侧 / 左侧插入空列，焦点落在同一行的新单元格。编辑时先提交输入 |
| `Shift+←` / `Shift+→` | 浏览态单元格或列头 | 与左侧 / 右侧相邻列交换整列 |
| `Shift+↑` / `Shift+↓` | 浏览态单元格或行头 | 与上方 / 下方相邻行交换整行 |

交换时，焦点跟随原单元格或表头，内容和对齐方式一起移动。到达边界后继续往外交换无效。编辑文字时，`Shift+方向键` 保留选字功能。

编辑时，按 `Esc` 放弃草稿并恢复原值。焦点在工具栏或标题上时，`Enter`、`Tab` 保留控件原有操作。开启自动同步后，等顶部显示「已自动同步」再重载核对。

编辑单元格时，输入完整的 `$...$` 或 `$$...$$`，右下角会显示当前格坐标和实时预览。试试 `动能 $E_k=\frac{1}{2}mv^2$`。预览和格内显示使用同一个离线渲染器，支持分数、根号、上下标和常见符号。退出编辑后预览收起，表格保存原文。

## 兼容说明

- 完整保留所有 `unimaterials.*` 命令别名及 `unimaterials.serverUrl` 配置项（优先级：`unistorage.serverUrl` -> `unimaterials.serverUrl` -> `unimap.serverUrl` -> `'auto'`），确保 `UniPapers`、`UniData` 及既有快捷键无需改动即可继续工作。

## 开发与验证

```bash
cd vscode-unimaterials
npm test
npm run package
```
