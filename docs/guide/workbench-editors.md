# Union 独立工作台编辑与专业视图批次（`#129` / `OPEN-10.e`）

> 实现单：**#129**（`[OPEN-10.e]` 编辑与专业视图 · `UniKeys`、`UniOffice`、`UniDesign`、`UniChem`）· 独立验收：**#111**（`R1.10`）· 依赖基线：**#126**、**#127**

本文说明 Union Standalone Workbench 中 4 个编辑器与专业视图模块（`unikeys`、`unioffice`、`unidesign`、`unichem`）在脱离 VS Code 与管理 UI 环境下的实现结构、焦点仲裁、有损导出确认、来源溯源、几何测量与隔离验证。

## 1. 模块目录与适配边界

全部实现位于 `apps/unimap-desktop/desktop/modules/editors/`（零 `vscode` API、零 `acquireVsCodeApi`、零 `node:*` 原生依赖）：

- `shared.ts`：桥接 `#127` 宿主服务（`union.workbench.storage` / `files` / `documents` / `selection` / `window`）与 `#126` 规范摘要/脱敏工具（`canonicalContentDigest`、`sha256Hex`、`sanitizeWorkbenchText`）。
- `unikeys.ts` + `UniKeysPanel.vue`：`UniKeysWorkbenchService` 与 `createUniKeysModule`（复用 `src/services/unikeys/` 的 `UnikeysEngine` 与 `analyzeConfig`）。
- `unioffice.ts` + `UniOfficePanel.vue`：`UniOfficeWorkbenchService` 与 `createUniOfficeModule`（基于 `jszip` 与纯 TS 解析器支持 `.docx`/`.xlsx`/`.pptx`/`.pdf`/`.md`/`.csv`/`.udoc`）。
- `unidesign.ts` + `UniDesignPanel.vue`：`UniDesignWorkbenchService` 与 `createUniDesignModule`（复用 `@uni/unidataengine/design` 纯 TS `svgEngine` 渲染与解析）。
- `unichem.ts` + `UniChemPanel.vue`：`UniChemWorkbenchService` 与 `createUniChemModule`（复用 `@uni/unidataengine/chem` 晶体编解码与几何计算）。
- `index.ts`：导出 `EDITORS_BATCH_MODULE_IDS`、`EDITORS_PANEL_COMPONENTS` 与 `createEditorsLoaderFactory()`，可同时挂载至浏览器端 `createWorkbenchAdapterRuntime` 与 Node/SDK 端 `createSdkBackedWorkbenchHost`。

## 2. 核心行为契约

### 2.1 UniKeys：方案切换、焦点仲裁与停用清理
- **方案与自定义模式**：支持 `arrows`、`jk`、`off` 三档方案，并按 `(workspaceId, 'unikeys')` 隔离持久化；自定义 FSM 模式经 `analyzeConfig` 校验，存在 `unknown-op` 等错误的模式会被禁用入口。
- **焦点优先级（禁止劫持输入与单元格编辑）**：
  1. `disabled` / `off`：完全放行（`handled: false, layer: 'disabled'`）。
  2. `ime`（`isComposing: true`）与 `terminal`：绝对隔离放行。
  3. `input` / `textarea` / `contenteditable`：放行一切字符、光标、Enter 与单键模式触发，仅保留白名单控制键（`Ctrl/Cmd+K`）。
  4. `table-cell-editing`：仅捕获 `Enter`/`Shift+Enter`（提交退出）、`Escape`（放弃退出）、`Tab`/`Shift+Tab`（提交并跳转），放行所有字符输入与 `j`/`k`/`g` 等按键。
  5. `canvas` / `document` / `workbench`：先评估已激活 FSM（`Escape` 兜底逃逸优先），再匹配当前方案。
- **停用清理**：调用 `disableModule('unikeys')` 或 `dispose()` 时退出活跃 FSM、清除定时器与监听器，后续按键分发返回 `layer: 'disabled'`。

### 2.2 UniOffice：多格式预览、离线重开与有损导出确认
- **零后端离线解析与重开**：使用 `JSZip` 解析 `.docx`（`word/document.xml`、表格/批注/样式特征）、`.xlsx`（`xl/workbook.xml`、多工作表、公式 `<f>`）、`.pptx`（幻灯片文本与 `notesSlide` 讲者备注），结合纯 TS PDF 页数/文本流提取与 Markdown/活块解析；修改并保存后通过作用域存储与虚拟文件缓存实现断网离线重开与保存修订冲突检测（`REVISION_CONFLICT` 时保留草稿）。
- **有损转换确认门控**：`assessLossyOfficeExport` 识别 `.docx → .md/.txt`（丢失表格/样式/批注）、`.xlsx (多表/公式) → .csv/.txt`、`.pptx → .md/.txt`、`.pdf → .md/.txt`、`.md (活块) → .txt` 等有损路径。未传入 `confirmed: true` 时拒绝生成导出产物并返回 `confirmationRequired: true` 与精确丢失项列表；确认后生成带 `sha256` 与 `provenance` 的制品。

### 2.3 UniDesign：SVG/图表预览、受限编辑与来源溯源
- **安全净化与受限编辑**：导入 `.svg` 时自动剥离 `<script>`、`<foreignObject>`、`on*=` 事件属性及 `javascript:` URI；受限编辑强制校验画布/节点边界（`[1, 16384]`）、网格对齐（`gridSize`）、合法 Hex 颜色、透明度 `[0, 1]`，并拒绝注入脚本的文本修改。
- **来源溯源与有损导出**：`provenance` 永久保留不可变 `sourceSha256`、`origin`、`sourcePath`、`pointerRef`，并递增 `revision`、更新 `currentSha256` 与 `editedFields`；导出静态 `.svg`/`.txt`（省略溯源与 Token 绑定）需经用户确认，导出 `.unidesign.json` 为无损导出。

### 2.4 UniChem：按需激活、遮挡安全拾取与退化几何提示
- **严格懒加载**：注册后不创建 3D 场景（`sceneInitialized === false`、`loadCount === 0`），仅在触发 `command:unichem.open` / `customEditor:unichem.crystal` / `view:unichem.main` 后激活，并在加载 `.cif`/`.xyz`/`.vasp`（POSCAR/CONTCAR）或内置样本后初始化投影与键连接。
- **1/2/3/4 原子增量测量**：依次拾取 1 原子（最近邻）、2 原子（键长 + PBC MIC，Å）、3 原子（键角，°）、4 原子（有符号二面角 `[-180°, 180°]`）。
- **遮挡安全与备选列表**：`pickAtScreenPoint` 按相机深度 `z` 由前到后排序，优先命中前景原子并返回同屏幕坐标下全部被遮挡的候选列表（`occludedCandidates`）；同时提供可筛选的 `listFallbackAtoms()` 备选列表以便用户直选被遮挡或背面原子。
- **退化几何安全提示**：对重合原子（距离 `< 1e-5 Å` 或重复索引）、零长度键向量、3 原子共线（`sin θ < 1e-4`）及 4 原子二面角共线三元组显式返回 `degenerate: true` 与中文提示（二面角返回 `value: null`，绝不输出伪造 `0°`、`NaN` 或未捕获异常）。

## 3. 复现与验证命令

```sh
# 1. 构建工作区包（@uni/subplugin-sdk、@uni/unidataengine 等）
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. 校验独立工作台类型检查与生产构建
pnpm --filter @uni/unimap-desktop typecheck && pnpm --filter @uni/unimap-desktop build

# 3. 运行 #129 专项单测与全量 Vitest 测试套件
pnpm exec vitest run tests/workbenchBatch129.test.ts
pnpm exec vitest run --maxWorkers=3
```

## 4. 已知限制与回退方法

- **已知限制**：
  1. 本批次交付 `apps/unimap-desktop/desktop/modules/editors/` 模块适配器、服务与 Vue 面板组件，未修改 `DesktopShell.vue` 与 `panels/registry.ts`（由 Wave 4 `#133` 统一集成接线与桌面端 Playwright 全链路复验）。
  2. 独立工作台中的 `.docx`/`.xlsx`/`.pptx`/`.pdf` 预览与导出采用浏览器端纯 JS/TS 与 `JSZip` 实现；高保真版式转换仍需连接 UniGateway 后调用后端 LibreOffice（离线时通过有损导出确认降级）。
- **回退方法**：
  - 执行 `git revert <commit-sha>` 即可完整回退 `apps/unimap-desktop/desktop/modules/editors/`、`tests/workbenchBatch129.test.ts` 与 `docs/guide/workbench-editors.md`，不影响现有工作台壳层、适配器层或任何其它模块目录。
