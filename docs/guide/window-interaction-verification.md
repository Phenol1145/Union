# 可见窗口交互、快捷键路由与离线重试验证指南（#265 / #272）

本文档记录 `vscode-union` 单宿主插件在 **非持久化会话态显式告知**、**多编辑器焦点与快捷键转发隔离**、以及 **离线写回取消安全与重试幂等性** 方面的实现契约、验证矩阵、复现命令、已知边界与回滚方式。

---

## 1. 持久化 vs 非持久化（会话态）状态对照表

窗口重启或关闭编辑器面板时，系统明确区分**持久化源/产物**与**仅当前会话有效的临时状态**，并在 Webview DOM 与运行时快照中向用户显式告知：

| 模块 | 状态项 | 是否跨重启持久化 | 原文件/源数据保护 | 用户可见提示文案（Exact Notice） | DOM / API 标识 |
| --- | --- | :---: | --- | --- | --- |
| **UniChem** | 晶体源文件（`.cif` / `.vasp` / `.xyz`）与显式保存的编辑 | 是 | 相机操作绝不改写源文件（SHA-256 不变） | — | `sourceSha256` |
| **UniChem** | 3D 相机视角（旋转矩阵 `rotationMatrix`、缩放 `zoom`、平移 `panX`/`panY`、投影样式 `displayStyle`） | **否**（重启重置为默认视角） | 不写入晶体源文件 | `3D 相机视角（旋转/缩放/平移/投影样式）仅在当前会话生效，窗口重启后将重置为默认视角，不会修改晶体源文件。` | `data-union-transient-notice="unichem-camera"` (`data-persisted="false"`), `UNICHEM_TRANSIENT_CAMERA_NOTICE`, `snapshot.cameraState.persisted === false` |
| **UniPapers** | 已保存批注（`annotateSelection` 提交记录）与最近页码 | 是（持久化至 `union-state:///unipapers/store.json`） | 绝不修改原始 PDF 文件字节 | — | `PaperAnnotationRecord` |
| **UniPapers** | 未保存的会话内批注草稿 / 临时覆盖层（`ReaderSession.drafts`、`transientOverlays`） | **否**（窗口关闭或重启后清空） | 不污染已保存批注库与原始 PDF | `未保存的会话内批注草稿/临时覆盖层仅保留在当前阅读窗口，窗口重启或关闭后将丢失；已保存批注会持久化保留且不会修改原始 PDF 文件。` | `data-union-transient-notice="unipapers-draft"` (`data-persisted="false"`), `UNIPAPERS_TRANSIENT_DRAFT_NOTICE`, `overlay.persisted === false` |
| **UniKeys** | 隔离的快捷键配置文件（`keybindings.json`、`shortcuts.json`、`.unikeys-bak`） | 是 | 独立隔离路径，不污染宿主全局配置 | — | `resolveIsolatedKeybindingsFile()` |
| **UniKeys** | 编辑模式（`normal`/`insert`）、按键序列缓冲（`capturing`）、Hint 跳转覆盖层（`hintActive`） | **否**（重启重置为默认态） | 不影响已保存方案文件 | `UniKeys 当前编辑模式（Normal/Insert）、按键序列缓冲与 Hint 跳转覆盖层均为会话内临时状态，窗口重启后将重置为默认状态；已保存的快捷键方案文件保持不变。` | `data-union-transient-notice="unikeys-session"` (`data-persisted="false"`), `UNIKEYS_TRANSIENT_STATE_NOTICE`, `state.transientState.persisted === false` |

---

## 2. 多编辑器焦点与快捷键转发规则

1. **单一激活目标转发**：
   - `UniMapEditors` 监听各 `WebviewPanel.onDidChangeViewState`，仅将 `panel.active !== false` 的导图面板维护为 `#active`。
   - 当焦点从编辑器 A 切换至编辑器 B 时：
     - 立即清空失焦编辑器 A 的未就绪挂起队列（`pending.length = 0`），防止延迟消息泄漏到非激活编辑器；
     - `unimap.*` 与 `unikeys.mindmap*` 转发命令仅投递至当前聚焦面板（返回 `targetUri` / `targetId`），非聚焦编辑器收到 **0 条**命令。
2. **输入态与单元格编辑防劫持**：
   - 当 `focusTarget` 为 `input`、`textarea`、`contenteditable`、`table-cell-editing` 或 `isComposing === true` 时，`UniKeys` 按键解析返回 `handled: false`，不劫持用户输入。
   - 当导图处于节点文本编辑态（`editor.editing === true`）时，`add-child` / `add-sibling` / `undo` / `redo` / `delete-node` 返回 `TEXT_INPUT_ACTIVE`。
3. **焦点归属追踪**：
   - `UniKeys` 订阅 `ContextBus.subscribeFocus`，在 `lastAction` 中记录 `focusTarget`、`targetPanelId` 与 `targetDocKey`。

---

## 3. 离线重试幂等与取消安全矩阵

| 场景 | 模块接口 | 预期返回 | 后端实际写入次数 | 草稿/源数据状态 |
| --- | --- | --- | :---: | --- |
| 取消已预演写回后再次提交（按 `operationId` 或 `idempotencyKey`） | `unimap.cellSession`: `cancelWriteback` → `commitWriteback` / `prepareWriteback` | `ok: false, code: 'CANCELLED', writesPerformed: 0` | **0** | 源表未变更，本地草稿保留 |
| 网关离线时提交写回 | `unimap.cellSession`: `commitWriteback`（503 / 网络断开） | `ok: false, code: 'OFFLINE_RETRYABLE', retryable: true, queuedForRetry: true, writesPerformed: 0` | **0** | 预览与本地草稿保留，可重试 |
| 恢复在线后同一 `idempotencyKey` / `operationId` 重复重试 3+ 次 | `unimap.cellSession`: `commitWriteback` × N + `prepareWriteback` | 首次 `committed: true, deduplicated: false, writesPerformed: 1`；后续全部 `deduplicated: true, writesPerformed: 0` | **严格 1** | 源表与导图缓存一致，修订号精确递增 1 |
| 同一 `idempotencyKey` 并发在途提交 | `unimap.cellSession`: `inFlightWritebacks` 合并 | 复用同一在途 Promise，避免并发双写 | **严格 1** | 一致 |
| 文献批注重复重试（同 `idempotencyKey` 或同内容摘要） | `unipapers.session`: `annotate` | `deduplicated: true`，返回已有批注 | **严格 1** | 原始 PDF 字节不变 |
| 文献批注取消后再提交 | `unipapers.session`: `cancelAnnotationOp` → `annotate` | 抛出 `UniPapersRuntimeError('CANCELLED')` | **0** | 批注总数不变 |

---

## 4. 可复现验证命令

在仓库根目录执行：

```bash
# 1. 构建 workspace 依赖包
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. 运行本次新增的可见窗口交互、快捷键与离线重试测试套件
node --test vscode-union/test/windowInteraction.test.mjs

# 3. 运行全部 vscode-union 自动化回归套件
node --test vscode-union/test/*.test.mjs
```

---

## 5. 验证环境边界与已知限制

- **已验证项（自动化 + 无头 Chromium）**：
  - `windowInteraction.test.mjs` 通过 `SingleHostKernel` + 真实编译产物（`buildSingleHostVsix({ compileOnly: true })`）+ 本地 HTTP Mock UniGateway 完整验证了：多编辑器焦点切换转发、UniChem 3D 相机非持久化重置与源文件 SHA-256 不变、UniPapers 批注持久化 vs 会话草稿清空、离线断网重试幂等（严格 1 次写入）与取消安全（严格 0 次写入）。
  - 第 5 项测试通过 **Playwright 无头 Chromium** 直接加载 UniChem / UniPapers / UniKeys 生成的真实 Webview HTML，验证了非持久化提示元素可见（`is_visible()`）、`data-persisted="false"` 属性完整、且零外部网络请求。
- **已知限制（未在本无头环境中执行）**：
  - 真实桌面可见 VS Code 窗口（`vscode-union/test/map73-vscode-e2e.py`、`unichem-vscode-e2e.py`）依赖已打包 VSIX 与本机桌面 GUI/VS Code 二进制会话，未在本次纯命令行/无头回归中拉起桌面 GUI 窗口；如需桌面端手工/E2E 复核，可在打包 VSIX 后运行对应 `*-vscode-e2e.py` 脚本。

---

## 6. 回滚步骤

本次改动严格收敛在 `vscode-union/src/builtins/`、`vscode-union/test/windowInteraction.test.mjs` 与本文档内，未改动宿主内核（`extension.ts`、`dynamicGateway.ts`）或外部包：

```bash
git revert <commit-sha>
node --test vscode-union/test/*.test.mjs
```
