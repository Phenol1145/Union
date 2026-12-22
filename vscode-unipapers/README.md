# UniPapers — PDF 阅读与批注产物生成器

UniPapers 是 Union 统一生产力系统中的**专业 PDF 阅读器与批注产物编译器**：专注 PDF 高亮、笔记批注、摘录回插与 Product 区成品编译。

文献库的 DOI/arXiv 导入、本地入库、分类/标签管理与 BibTeX/CSL 引文导出由 **UniMaterials** 统一负责，可通过命令 `UniPapers: 前往 UniMaterials 管理文献库与导出引文` 一键跳转。

## 核心能力

- **开箱即用的 PDF 批注工作台 (`unipapers.pdfViewer`)**：
  - 无需启动 Zotero，打开任意工作区、`materialsRoot` 或本地 `.pdf` 文件即可阅读与划词高亮；
  - 支持多色高亮、批注评论、快捷键删除与右侧可拖拽批注抽屉。
- **UniEngine `materials.*` 双向持久化与 Quote 摘录桥接**：
  - 所有新建、编辑与删除的批注经 `GatewayRemoteClient` 持久化为 `material.annotation`，并自动桥接至 `QuoteSubengine` (`quote.excerpt`)；
  - 若 PDF 位于本地 Zotero `storage/`，只把附件键交给 UniGateway 的 `dataset.zoteroAnnotations`。宿主须配置经 UniFlowEngine 授权的 GET 路径 `http://127.0.0.1:23119/api/users/0/items/`。旧 `apiBaseUrl` 设置保留但不再用于直连。未配置或离线时提示批注读取不可用，本地 PDF 仍可打开。
- **批注产物编译至 Product 区 (`unipapers.exportAnnotationsProduct`)**：
  - 一键将当前 PDF 的全部批注编译为 `.annotations.md` 与 `.annotations.json` 成品写入 `productRoot`，支持直接打开预览产物。
- **批注视图与编辑器摘录回插 (`unipapers.annotationsView`)**：
  - 在侧栏按页码分组展示当前打开 PDF 的批注列表，支持点击跳转页码、删除批注与插入 Markdown 摘录到活动文本编辑器。

## 命令清单

- `unipapers.openPdfForAnnotation` — 打开 PDF 进行批注（支持 `{ pdfPath, materialId, title, page }` 参数或文件选择器）
- `unipapers.exportAnnotationsProduct` — 产出批注成品至 Product 区 (`.md` / `.json`)
- `unipapers.refreshAnnotations` — 刷新当前 PDF 批注列表
- `unipapers.jumpToAnnotation` — 跳转至指定批注位置
- `unipapers.deleteAnnotation` — 删除批注
- `unipapers.insertExcerptToEditor` — 插入批注摘录到当前编辑器
- `unipapers.openUniMaterials` — 前往 UniMaterials 管理文献库与导出引文
