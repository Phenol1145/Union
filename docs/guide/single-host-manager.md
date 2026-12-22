# Union 2.1 单宿主统一子插件管理界面与状态控制器 (`#83`)

对应 [**#83 (`OPEN-2.c`)**](https://github.com/Phenol1145/Union/issues/83)（母题 [#66](https://github.com/Phenol1145/Union/issues/66)，独立验收 [#72](https://github.com/Phenol1145/Union/issues/72)，衔接 [#80](https://github.com/Phenol1145/Union/issues/80)、[#81](https://github.com/Phenol1145/Union/issues/81)、[#82](https://github.com/Phenol1145/Union/issues/82)）。

## 1. 模块与职责

| 组件 | 路径 | 职责 |
| --- | --- | --- |
| 管理状态控制器 | `vscode-union/src/manager/managerService.ts` | 无侵入枚举 18 个内置/独立扩展模块与动态包；按工作区持久化启停；启用依赖影响核对（不自动扩权）；停用前脏文档/在途操作/依赖方核对、草稿保留、订阅清退与静态限制说明 |
| 管理 Webview 视图 | `vscode-union/src/manager/managerView.ts` | 单宿主内嵌管理面板 HTML/CSS/JS 与消息控制器（`ManagerWebviewController`），严格 CSP nonce、零外链请求、完整键盘导航与 ARIA 语义 |
| 单宿主内核接线 | `vscode-union/src/host/kernel.ts` | 注册 `union.manager.*` 运行时管理命令、`openManager()` 与 `getManagerService()`，同时保持空窗口启动与列表枚举零模块加载 |
| 自动化与浏览器测试 | `vscode-union/test/manager.test.mjs` | 覆盖 18+1 模块枚举、双工作区隔离、依赖/权限约束、停用前核对与草稿保留、失败重试与 Playwright Chromium 无障碍/键盘实测 |

## 2. 状态区分与按工作区隔离

1. **来源分类（`sourceKind`）**：
   - `builtin`：13 个 Union Extension Pack 内置成员模块。
   - `standalone`：5 个兼容独立安装模块（`unichem`、`unidata`、`uniidentity`、`uniskills`、`unitime`），若检测到旧版独立扩展共存会展示 `coexistenceWarning` 而不静默卸载。
   - `dynamic`：经 `@uni/subplugin-sdk` 注册的受限动态视图包（展示发布者/签名摘要，能力严格受限于 `DYNAMIC_CAPABILITIES`）。
2. **多维度状态分离**：
   - 明确区分 `installed`、`enabled`（工作区开关）、`loaded` / `loadState`（`unloaded` / `active` / `disabled` / `failed`）、`missingDependencies` / `disabledDependencies`、`permissions.degraded`（缺少/降级可选权限）与 `backendStatus`（`online` / `offline` / `degraded` / `unknown`）。
   - 打开管理界面或调用 `union.manager.getStatus` / `union.manager.listModules` **不会触发任何功能模块加载**（`totalLoadCount === 0`）。
3. **双工作区隔离持久化**：
   - 启用/停用状态持久化于对应工作区的 `workspaceState`（`union.host.disabledModules`）并同步 `union.module.<id>.disabled` 上下文键，工作区 A 与工作区 B 并行运行互不串用。

## 3. 启停核对、订阅清退与静态限制说明

1. **启用前依赖影响（`inspectEnableImpact`）**：
   - 若存在缺失依赖，拦截启用并返回 `MISSING_DEPENDENCY`。
   - 若存在已停用的前置依赖，返回 `DEPENDENCY_DISABLED`（`dependency-confirmation-required`）清晰说明影响范围与权限，**永不自动扩权**（`autoEscalatePermissions: false`）；用户明确确认 `enableDependencies: true` 后按需启用但不预先激活加载。
2. **停用前安全核对（`inspectDisableImpact`）**：
   - 自动核对：`dirtyDocuments` / `dirtyWorkspaceFiles`（未保存脏文档）、`inflightOperations` / `runningOperations`（在途异步/后台操作）以及 `activeDependents` / `enabledDependents`（活跃或已启用的依赖方）。
   - 支持显式取消（`cancel: true` / `Escape` 键），取消后保持原状态与草稿不变。
   - 确认停用后：将脏文档内容原子备份至 `DraftRecoveryService`，按逆依赖顺序（`cascade`）停用并持久化，立即清退 `WorkspaceDocumentBus` 监听、`KeybindingPriorityService` 键位、`WebviewOperationFence` 在途操作、`SharedTypeEditorService` 订阅与 `GatewaySessionBridge` 会话。
3. **VS Code 静态声明限制与回退入口**：
   - 停用后立即生效隐藏：`contributes.views`、`contributes.menus`、`commandPalette` 与默认 `contributes.keybindings`（通过 `!union.module.<id>.disabled` 门控），运行时触发被禁用命令由宿主拦截并提供一键恢复。
   - 窗口重载前仍保留在静态清单的贡献点：`contributes.customEditors`（8 项）、`contributes.languages`（14 项）、`contributes.grammars`（11 项）、`contributes.configuration`（61 项保留用户配置）及用户自定义 `keybindings.json` 覆盖；相关界面与停用通知明确提示需重载窗口或手动选择内置默认文本编辑器（`vscode.openWith` → `default`）。

## 4. 键盘导航与无障碍支持

- 列表容器使用 `role="listbox"`、`aria-label="Union Subplugin Modules"` 与 `aria-activedescendant`，列表项使用 `role="option"`、`aria-selected` 与包含名称/来源/状态的 `aria-label`，开关按钮使用 `role="switch"` 与 `aria-checked`。
- 键盘操作：`ArrowUp` / `ArrowDown` 上下移动选中项，`Home` / `End` 跳至首/尾项，`Enter` 聚焦查看详情，`Space` 触发启停切换（遇到脏文档/在途操作/依赖方时弹出 `role="alertdialog"` 核对框），`Escape` 取消并关闭确认弹窗。
- 状态反馈区使用 `role="status"`（`aria-live="polite"`），异常激活信息经 `sanitizeServiceMessage` 脱敏并支持一键 `Retry Load`。

## 5. 可复现验证命令

```sh
# 1. 构建工作区依赖包
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. TypeScript 严格类型检查
./node_modules/.bin/tsc -p vscode-union/tsconfig.json --noEmit

# 3. 运行管理界面、状态控制器、Playwright Chromium 浏览器实测与单宿主内核测试
node --test vscode-union/test/manager.test.mjs vscode-union/test/single-host-kernel.test.mjs

# 4. 重新构建并校验单宿主 VSIX 产物与 SHA-256
node vscode-union/scripts/build-vsix.mjs --json
```

## 6. 已知限制与回退方法

- **已知限制**：
  1. 本轮自动化验证在隔离 Mock VS Code Adapter 与真实无头 Chromium（Playwright）环境中完成；真实桌面 VS Code Extension Host 中 Webview 渲染细节可随 Wave 4/6 全量集成联调复核。
  2. `backendStatus`（如 `offline`）当前由宿主/调用方或 `setBackendStatus` 注入，跨后端实时健康轮询待与业务视图在 Wave 4 联调深化。
  3. 仅拥有并更新 `vscode-union/src/manager/`、`vscode-union/src/host/kernel.ts`、`vscode-union/test/manager.test.mjs` 与本文档；`vscode-union/package.json` 保持 `v2.0.0` 基线不变。
- **回退方法**：执行 `git revert <commit-sha>` 即可完整移除管理服务、Webview 视图与 `kernel.ts` 接线，无额外持久化副作用（工作区 `workspaceState` 沿用既有 `union.host.disabledModules` 键）。
