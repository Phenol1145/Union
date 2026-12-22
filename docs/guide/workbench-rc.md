# Union Standalone Workbench Release Candidate (`#133`, Review `#111`)

本文档记录 Union 2.1 独立工作台（`apps/unimap-desktop`，OneLook MIT 衍生桌面应用）Release Candidate 的完整装配、18 模块覆盖、两条跨模块端到端工作流、VS Code 协同修订冲突处理、产物摘要与复现验证方法。

## 1. 架构装配与 18 模块总览

在 Wave 1–3（`#125`–`#132`）基础上，`#133` 将全部 5 个业务批次共 **18 个功能模块**（对应 `scripts/platform/single-host/v2-inventory.json`）接入统一外壳与按需适配器运行时，移除所有 `adapter-pending` 占位状态：

| 批次 | 来源 Issue | 模块 ID | 独立工作台入口 / 面板 | 关键能力与宿主边界 |
| --- | --- | --- | --- | --- |
| 数据与创作 | `#128` | `unistorage`, `unidata`, `unimap`, `unidit` | `TableDocWorkspace`, `App.vue` + `DataWorkflowPanel` (`UniStoragePanel`, `UniDataPanel`, `UniMapPanel`, `UniDitPanel`) | 本地离线表格/导图/文献直开不强建导图；`Storage -> Abstract -> Unique` 编译与断源重开；`@rev:live` / `@rev:<n>` 行列重排稳定引用；`UniDit` 七类基本类型往返与写回冲突草稿保护 |
| 编辑与专业视图 | `#129` | `unikeys`, `unioffice`, `unidesign`, `unichem` | `UniKeysPanel`, `UniOfficePanel`, `UniDesignPanel`, `UniChemPanel` | `UniKeys` 三态焦点仲裁与输入框/IME 防劫持；`UniOffice` DOCX/PDF/MD 预览与有损导出显式确认；`UniDesign` SVG 预览与来源摘要；`UniChem` 懒加载 3D 与 2–4 原子增量几何测量 |
| 资料检索与复习 | `#130` | `unisearch`, `unipapers`, `unianki` | `LiteratureDocWorkspace` + `ResearchWorkbenchPanel` | `UniSearch` 离线索引 + 受控 FlowEngine 联网检索（禁止直连旁路）；`UniPapers` PDF 页码/选区 SHA-256 溯源与幂等批注；`UniAnki` 幂等制卡、FSRS 队列与原文页码跳回 |
| 计算与任务 | `#131` | `unilab`, `unitime`, `unimanager` | `ComputeWorkbenchPanel` | `UniLab` 预览不执行、固定修订提交 QuickJS `UniFlowEngine`、退出重开按 `operationId` 对账且禁止本地终端旁路；`UniTime` 跨窗口单次结算（`settlementCount === 1`）；`UniManager` 离线只读历史 |
| 身份与智能体 | `#132` | `uniidentity`, `uniskills`, `uniagents`, `unimcp` | `AgentsWorkbenchPanel` + 右侧 `Agents` 面板 | `startupCredentialProbes === 0`（启动不探测钥匙串）；身份/技能展示零工具授权；显式同意授权、撤权拦截重放与日志/导出零凭据路径泄漏 |

### 关键实现文件
- `apps/unimap-desktop/desktop/panels/runtime.ts`: 纯 TS 18 模块加载工厂（`createAllModulesLoaderFactory`、`createAllModulesRuntime`），可同时在浏览器与 Node/Vitest（`createSdkBackedWorkbenchHost`）下按需懒加载全部 5 批适配器。
- `apps/unimap-desktop/desktop/panels/registry.ts`: 保留右侧 5 面板注册表并通过 `createAllModulesRuntime` 驱动工作台面板/适配器生命周期。
- `apps/unimap-desktop/desktop/shell/modules.ts`: 18 项 `UNION_MODULES_CATALOG` 全部置为 `availability: 'ready'`，保留禁用与缺失恢复提示（`resolveMissingModulePrompt`）。
- `apps/unimap-desktop/desktop/shell/AllModulesWorkbench.vue`: 异步懒加载挂载 5 批工作台 UI 与 **VS Code 协同修订保护栏**（`CrossWindowRevisionCoordinator`）。
- `apps/unimap-desktop/desktop/modules/agents/AgentsWorkbenchPanel.vue`: `#132` 四模块交互式 UI。
- `apps/unimap-desktop/desktop/DesktopShell.vue`: 统一主舞台路由、18 模块目录与命令面板直达、`module-manager-modal` 全模块停用/启用恢复。

## 2. 两条跨模块端到端工作流与协同冲突验证

1. **Workflow 1 (`UniStorage -> UniMap -> UniDit -> UniOffice/Unique` 离线重开)**
   - 多行 CRLF 代码与 KaTeX 矩阵公式写入 `UniData` 数据集；行列重排后 `@rev:live` 与 `@rev:1` 指针仍精准解析；`UniMap` 节点与 `UniDit` 类型化字段同步保存；经 `Unique` `.um` 编译与 Node `@uni/uniengine` `openUnique` 校验一致；`UniOffice` 有损导出需显式确认；断开网关清空在线源后，`.um` 制品、`UniMap` DSL 与 `UniOffice` 均离线重开成功。
2. **Workflow 2 (`UniPapers -> UniAnki -> UniSearch -> UniLab/UniManager/UniTime` 单次结算与零泄漏)**
   - 受控 `FlowEngine` 检索（拦截 `fetch` 旁路）+ 离线索引 -> `UniPapers` 选区溯源与幂等批注 -> `UniAnki` 幂等制卡并跳回原文献页码 -> `UniLab` 真实 QuickJS `FlowEngine` 固定修订执行与退出重开按 `operationId` 对账 -> `UniTime` 多窗口并发结算严格单次入账 -> `UniManager` 离线保留历史 -> `UniIdentity`/`UniSkills`/`UniAgents`/`UniMCP` 零启动密钥探测、撤权阻断重放与哨兵秘密脱敏。
3. **VS Code 协同编辑冲突处理 (`REVISION_CONFLICT`)**
   - `CrossWindowRevisionCoordinator` 共享工作区修订账本：当 `vscode-union-host` 将文档推进至 `v2`，独立工作台以 `v1` 基线提交时触发 `RevisionConflictError`（`code: 'REVISION_CONFLICT'`），拒绝静默覆盖 VS Code 修订并保留工作台本地草稿；支持 **载入最新修订并丢弃草稿** 或 **确认覆盖修订 (`overwriteRevision`) 后清理草稿** 两种解决路径（写入失败时草稿继续保留）。

## 3. 生产构建产物与摘要

- **产物目录**：`apps/unimap-desktop/dist/`（静态零 CDN、零 Vite dev server、零 `vscode` API，保留根目录 `THIRD_PARTY_NOTICES.md` 中的 OneLook MIT 署名）
- **文件数量**：`406` 个文件
- **`dist/index.html` SHA-256**：`0ae805db54c2a504b3ae2e81dee5b0b70aab0dd6c21cd4768136968a409b8e65`
- **确定性清单 SHA-256**（按相对路径字典序拼接 `relPath:sha256\n`）：`ed1a6170cdc41d24fb6cbdb8c232983ce0c69b85fbe019a37ec8d8773f987da2`

## 4. 可复现验证命令

```sh
# 1. 构建前置 Workspace 包
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. 独立工作台类型检查、生产构建与单元测试
pnpm --filter @uni/unimap-desktop typecheck
pnpm --filter @uni/unimap-desktop build
pnpm --filter @uni/unimap-desktop exec vitest run

# 3. 独立工作台 RC 端到端集成测试 + 全量 Vitest 套件（含 #124 basic/plugins 联动）
pnpm exec vitest run tests/workbenchRc133.test.ts
pnpm exec vitest run --maxWorkers=3

# 4. 真实无头 Chromium 静态 dist/ 验收（基础壳 + 18 模块全覆盖）
python3 -I -B apps/unimap-desktop/test/browser_check.py
python3 -I -B apps/unimap-desktop/test/workbenchRcBrowser.py

# 5. VS Code Webview 与根目录构建验证
pnpm run build:vscode
pnpm exec vite build
```

## 5. 已知限制与回退方法

- **预存类型检查阻塞说明**：根目录 `pnpm run build`（`vue-tsc && vite build`）因既有 `tests/workbenchBatch128.test.ts`（2 处 `TS6133`/`TS2339`）和 `tests/workbenchBatch131.test.ts`（11 处 `TS18048`/`TS2322`/`TS7006`/`TS2365`）报错退出 2；本单所属 `apps/unimap-desktop/`（`vue-tsc --noEmit` 0 errors）及 `tests/workbenchRc133.test.ts`（0 errors）均无类型错误。
- **平台范围**：上述命令在 `macOS arm64`（Node `v24.14.1`、pnpm `11.23.0`、Python Playwright Chromium）实测通过；`Windows x64` 与 `Linux x64` 多平台桌面封装留待 `#143`/`#144`/`#145` 及 `#136`/`#137` 验证。
- **浏览器离线态说明**：Playwright 测试中显式阻断 `http://127.0.0.1:47290/**` 以验证纯离线独立运行；联机双向 Vault/FlowEngine 链路在 Vitest 集成测试（`startUniEngineServer` + QuickJS `createFlowPlugin`）验证。
- **回退方法**：`git revert <commit-sha>`；浏览器测试状态可通过 `localStorage.removeItem('union:workbench:session:v1')` 及清理 `IndexedDB('OneLookDB')` 恢复。
