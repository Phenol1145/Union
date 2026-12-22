# Union 独立工作台适配层（`#127` / `OPEN-10.c`）

本文说明 Union Standalone Workbench 如何复用 `@uni/subplugin-sdk`（`#78`）与可移植 Vue 组件，在不加载 `vscode` API、特权扩展代码或系统钥匙串的前提下，为 18 个业务模块提供统一清单、能力授权与宿主适配。

## 目录结构与文件边界

- `apps/unimap-desktop/desktop/adapters/types.ts`：复用 `@uni/subplugin-sdk` 类型契约，定义宿主差异、可选能力与文件/文档/窗口/选区/存储适配器接口。
- `apps/unimap-desktop/desktop/adapters/security.ts`：浏览器安全的边界与安全守卫（拦截 `vscode`、`acquireVsCodeApi`、`SecretStorage`、`adminToken`、`managementSession`、`backendEngine`、`cordisContext` 与任意本机路径逃逸）。
- `apps/unimap-desktop/desktop/adapters/catalog.ts`：登记全部 **18 项业务入口**（与 `scripts/platform/single-host/v2-inventory.json` 1:1 对齐）、遗留目录别名、可选能力、宿主差异与回退路径。
- `apps/unimap-desktop/desktop/adapters/hostServices.ts`：提供独立工作台文件（虚拟路径沙箱）、文档、窗口/标签/面板、选区、作用域存储、能力发现与命令适配器。
- `apps/unimap-desktop/desktop/adapters/standaloneHost.ts`：浏览器端无 Node 依赖的 `FrontendHost` 与 `WorkbenchAdapterRuntime` 实现（支持按需懒加载、并发去重、依赖拓扑、禁用/重挂与迟到回调拦截）。
- `apps/unimap-desktop/desktop/adapters/sdkHostBridge.ts`：Node / 测试环境桥接器，直接调用 `@uni/subplugin-sdk` 的 `createFrontendHost`（Cordis `4.0.0-rc.16` 独立前端上下文）验证双端一致性。
- `apps/unimap-desktop/desktop/panels/registry.ts`：保留右侧面板注册表并关联 18 项模块绑定与独立宿主桥接。
- `src/components/UnionViewsPanel.vue`：VS Code Webview 与独立工作台共享的可移植 Vue 组件，通过 `hostBridge` 契约渲染宿主差异与回退提示。

## 18 项业务入口登记与可选能力

| 模块 | 扩展 ID | 遗留目录 | 工作台载体 | 可选能力（降级策略） | 回退路径 |
| --- | --- | --- | --- | --- | --- |
| `unimap` | `union.unimap` | `vscode-unimap` | 文档舞台 (`mindmap`) | `gateway.client` / `workspace.fs` / `selection.emit`（离线回退 IndexedDB） | 打开导图文档舞台 |
| `unistorage` | `union.unistorage` | `vscode-unimaterials` | 右侧面板 (`pointer`) | `gateway.client` / `workspace.fs` / `task.observe`（离线提示连接网关） | 打开本地表格工作区 |
| `unidata` | `union.unidata` | `vscode-unidataset` | 文档舞台 (`table`) | `gateway.client` / `workspace.fs` / `selection.emit`（离线表格不强建导图） | 打开独立表格工作区 |
| `unidit` | `union.unidit` | `vscode-unidit` | 适配器槽位 | `gateway.client` / `service.export`（离线回退内置 4 模板） | 打开 UniMap 导图 |
| `unikeys` | `union.unikeys` | `vscode-unikeys` | 适配器槽位 | `storage.state` / `ui.notify`（回退工作台默认键位表） | 打开命令面板 |
| `unisearch` | `union.unisearch` | `vscode-unisearch` | 适配器槽位 | `gateway.client` / `task.observe`（离线检索本地摘录） | 打开文献工作区 |
| `unipapers` | `union.unipapers` | `vscode-unipapers` | 文档舞台 + 面板 (`quote`) | `gateway.client` / `workspace.fs` / `selection.emit`（离线文献摘录） | 打开文献摘录工作区 |
| `unianki` | `union.unianki` | `vscode-unicards` | 右侧面板 (`cards`) | `gateway.client` / `storage.state`（离线引导或文献制卡准备） | 打开文献摘录 |
| `unioffice` | `union.unioffice` | `vscode-unidoc` | 适配器槽位 | `gateway.client` / `workspace.fs`（Markdown / CSV / JSON 导出） | 打开表格工作区 |
| `unidesign` | `union.unidesign` | `vscode-unidesign` | 适配器槽位 | `workspace.fs` / `storage.state`（浏览器下载或 UniMap Mermaid） | 打开 UniMap 导图 |
| `unichem` | `union.unichem` | `vscode-unichem` | 适配器槽位 | `customEditor.register` / `selection.emit` / `workspace.fs` | 打开表格工作区 |
| `unilab` | `union.unilab` | `vscode-unilab` | 适配器槽位 | `gateway.client` / `task.observe`（无本机终端绕过，需 FlowEngine） | 打开工作台首页 |
| `unitime` | `union.unitime` | `vscode-unitime` | 适配器槽位 | `gateway.client` / `storage.state`（保留工作台本地历史） | 打开工作台首页 |
| `unimanager` | `union.unimanager` | `vscode-unimanager` | 适配器槽位 | `gateway.client` / `task.observe`（离线仅只读摘要） | 查看 Agents 遥测 |
| `uniidentity` | `union.uniidentity` | `vscode-uniidentity` | 适配器槽位 | `gateway.client` / `storage.state`（启动绝不探测系统钥匙串） | 打开独立视图 |
| `uniskills` | `union.uniskills` | `vscode-uniskills` | 适配器槽位 | `gateway.client` / `storage.state`（离线只读浏览技能清单） | 打开独立视图 |
| `uniagents` | `union.uniagents` | `vscode-uniagents` | 右侧面板 (`agents`) | `gateway.client` / `task.observe`（离线提示启动 UniGateway） | 打开独立视图 |
| `unimcp` | `union.unimcp` | `vscode-unimcp` | 适配器槽位 | `gateway.client` / `task.observe`（离线仅展示策略结构） | 查看 Agents 遥测 |

## 显式宿主差异与可替代路径

| 差异项 | VS Code 宿主能力 | 独立工作台替代路径 | 明确限制 |
| --- | --- | --- | --- |
| 编辑器组与跳转 | `vscode.window.tabGroups` / `showTextDocument` | 工作台文档标签栏 + 右侧抽屉面板 | 不支持 VS Code 分栏组与源文件行号定位 |
| 凭据存储 | `vscode.ExtensionContext.secrets` | 按工作区隔离的会话级业务令牌提示 | 启动绝不探测钥匙串；刷新或撤权后需重授 |
| 文件系统访问 | `vscode.workspace.fs` | UniGateway Vault RPC + IndexedDB + 文件选择器 | 禁止扫描或读取任意本机磁盘绝对路径 |
| 自定义编辑器 | `registerCustomEditorProvider`（静态关联） | 工作台文档路由舞台与适配器槽位 | 无 OS 静态扩展名绑定 |
| 语言与语法 | `vscode.languages` / TextMate | Web 端 Shiki / KaTeX / Mermaid 渲染 | DSL 回退为结构化表单/纯文本视图 |
| 本机终端 | `vscode.window.createTerminal` | UniFlowEngine 受控执行 | 前端禁止直接创建本机 shell |

## 安全边界与隔离保证

- **零 `vscode` API / 特权注入**：`validateWorkbenchHostServices` 与 `assertNoForbiddenHostInjection` 拒绝任何 `vscode`、`acquireVsCodeApi`、`SecretStorage`、`adminToken`、`managementSession`、`backendEngine`、`cordisContext` 与 `secrets` 注入。
- **路径收口**：`resolveConfinedWorkbenchResource` 与 `assertSafeVirtualPath` 拦截 `/etc/passwd`、`C:\...`、`../`、`file://` 等越界路径。
- **作用域存储隔离**：`union.workbench.storage` 按 `(workspaceId, moduleId, key)` 隔离，拒绝写入包含 `token` / `secret` / `password` / `credential` 的键名。
- **故障隔离与清理**：单个子插件 `setup` 异常自动按逆序回滚其已注册的释放回调与贡献点，脱敏错误信息中的凭据片段，不影响兄弟模块，并永久废弃已停用/失败实例持有的 `SubpluginApi`（迟到调用一律返回 `FORBIDDEN`）。

## 复现与验证命令

```sh
# 1. 构建工作区基础包（含 @uni/subplugin-sdk）
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. 独立构建与校验三个前端构建目标
pnpm run build
pnpm run build:vscode
pnpm --filter @uni/unimap-desktop typecheck && pnpm --filter @uni/unimap-desktop build

# 3. 运行工作台适配器测试（含双宿主样例对比与安全反例）与全量 Vitest
pnpm exec vitest run tests/workbenchAdapter.test.ts
pnpm exec vitest run --maxWorkers=3

# 4. 独立工作台壳层测试与静态 dist/ Playwright 复验
pnpm --filter @uni/unimap-desktop exec vitest run
python3 -I -B apps/unimap-desktop/test/browser_check.py
```

## 已知限制与回退方法

- **已知限制**：Wave 2 (`#127`) 交付适配层基础设施、18 项模块入口登记、双宿主验证与可移植视图桥接；18 模块具体业务视图迁移按计划在 Wave 3 (`#128`–`#132`) 完成；真实 VS Code 宿主对 `UnionViewsPanel.vue` 的端到端复验需在带桌面 VS Code 环境下运行 `vscode-unimap/test/viewHost.py`。
- **回退方法**：执行 `git revert <commit-sha>` 即可回退适配层、注册表绑定、`UnionViewsPanel.vue` 的 `hostBridge` 属性与对应测试文档，不影响现有 Vault 数据或 VS Code 扩展运行。
