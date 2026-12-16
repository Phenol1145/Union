# UniOffice (UniDoc) - Office Suite Hub (办公类多文件类型查看与编辑中枢)

**UniDoc**（扩展显示名称：`UniOffice`）是 Uni- 家族的现代富文本长文、结构化技术文档与办公多文件类型查看与编辑中枢。

---

## 核心定位与办公文件格式支持矩阵

UniOffice / UniDoc 集成多视图调度网关（Multi-Type Office Dispatcher），支持四大类文件的查看、编辑与数据互通：

1. **文档类 (Documents)**
   - `.docx`、`.doc`、`.rtf`、`.odt`
   - 提供文档阅读器、标题大纲提取，支持划选文段一键摘录至 Vault 文献数据集 (`unidataset://literature/...`)。
2. **表格类 (Spreadsheets)**
   - `.xlsx`、`.xls`、`.csv`
   - 提供多 Sheet 切换、行列标尺网格、公式支持，提供「一键转入/同步至 Vault tables 数据集 (`unidataset://tables/...`)」能力。
3. **演示类 (Presentations)**
   - `.pptx`、`.ppt`
   - 提供幻灯片多页预览、大纲卡片提取、演说者备注抽屉展示与键盘快捷导航（上下方向键/PageUp/PageDown）。
4. **统一原生长文 (Native UniDoc)**
   - `.udoc`、`.unidoc`、`.md`
   - 流式块（Block-based AST）架构，支持将同一 Vault 内部的 tables、graphs、code、literature 作为活块（Live Embedded Blocks）无缝嵌入，保持双向响应式联动。

---

## Uni- 统一数据拓扑哲学

- **同 Vault 协议契约**：
  - `unidataset://tables/<id>`：多维表格活块
  - `unidataset://graphs/<id>`：知识图谱/导图网络
  - `unidataset://code/<id>?start=10&end=50`：源代码切片
  - `unidataset://literature/<id>#cite`：学术文献与研报摘录
  - `unimap://node/<mapId>/<nodeId>`：思维导图节点双向穿梭
  - `unidoc://block/<docId>/<blockId>`：跨文档与文内块锚点
- **双向响应机制**：
  - 在正文活块内直接编辑数据即时回写 Vault 对应数据集文件；
  - 底层文件变更由 `VaultManager` 广播热重载，无损保留用户焦点。

---

## 安全与架构防护

- **Strict Content Security Policy (CSP)**：全面启用 `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src 'self';`，拦截跨域可疑代码。
- **HTML 实体转义网关**：对所有动态插值的元数据（标题、协议 URI、节点 ID）进行安全转义，杜绝 DOM XSS 注入。
- **精确 Range 映射**：基于 `positionAt(0)` 至 `positionAt(length)` 确保全量与局部文档替换无越界崩溃风险。

---

## 快捷命令

- `UniOffice: 新建结构化长文文档` (`unidoc.newDocument`)
- `UniOffice: 打开长文文档` (`unidoc.open`)
- `UniOffice: 插入活块引用 (Live Block)` (`unidoc.insertLiveBlock`)
- `UniOffice: 导出为纯 Markdown` (`unidoc.exportMarkdown`)
- `UniOffice: 刷新引用资源列表` (`unidoc.refreshResources`)
- `UniOffice: 切换 Vault 仓库` (`unidoc.switchVault`)
