# 单宿主前端共享服务与状态围栏

本文说明 Union 2.1 单宿主（`vscode-union/src/services/`）提供的共享前端服务层（跟踪议题 [#81](https://github.com/Phenol1145/Union/issues/81)，验收议题 [#72](https://github.com/Phenol1145/Union/issues/72)，父议题 [#66](https://github.com/Phenol1145/Union/issues/66)）。

该服务层建立在 `#78`（`@uni/subplugin-sdk`）的独立 Cordis 4.0.0-rc.16 前端宿主之上，通过能力受控的 `HostServiceRegistration` 向子插件暴露统一的工作区、文档、选区、Webview 围栏、命令转发、快捷键优先级、草稿恢复与共享类型编辑能力，彻底隔离管理凭据与后端引擎实例。

## 模块结构

| 文件 | 职责 |
| --- | --- |
| `vscode-union/src/services/types.ts` | 统一错误类型 `FrontendServiceError`（含脱敏 `sanitizeServiceMessage`）与服务契约类型 |
| `vscode-union/src/services/contextBus.ts` | 工作区、活动文档、选区、焦点、面板生命周期与单调版本总线（`WorkspaceDocumentBus`、`canonicalDocIdentity`） |
| `vscode-union/src/services/webviewFence.ts` | 文档版本与令牌围栏（`WebviewOperationFence`），拦截过期 Webview 异步响应与后台保存 |
| `vscode-union/src/services/draftRecovery.ts` | 本机原子恢复草稿存储（`DraftRecoveryService`，`0o700` 目录 / `0o600` 文件 + `draftVersion` 校验清理） |
| `vscode-union/src/services/keybindingService.ts` | 输入框、表格单元格、IME 与终端快捷键优先级仲裁（`KeybindingPriorityService`） |
| `vscode-union/src/services/moduleRegistry.ts` | 模块能力发现、按模块隔离与停用清退、按需激活与命令转发（`ModuleCapabilityRegistry`） |
| `vscode-union/src/services/typeEditorService.ts` | 共享类型编辑会话（`SharedTypeEditorService`）与共享文档预览/保存服务（`SharedDocumentPreviewService`） |
| `vscode-union/src/services/frontendServices.ts` | 统一装配入口 `createFrontendServices` 与 `@uni/subplugin-sdk` 桥接 `toSubpluginHostServices` |

## 核心设计保障

### 1. 规范化文档键与版本总线（`WorkspaceDocumentBus`）

- **同名文件目录/工作区隔离**：`canonicalDocIdentity` 使用 `[workspaceId, scheme, normalizedPath, query]` 构造规范 `docKey`，确保不同目录（如 `/ws/dir1/notes.um` 与 `/ws/dir2/notes.um`）、不同工作区或不同虚拟文档查询参数（如 `unidataset:/tables/lab.unidataset?id=1` 与 `?id=2`）永远不会发生键冲突。
- **独立单调轮次与版本**：每次切换工作区递增 `workspaceEpoch`，每次切换活动文档递增 `activeEpoch`（即使从 `A -> B -> A` 切回原文件也会得到新的 `activeEpoch`），每次文档修改递增该文档独立的 `version`。
- **模块作用域监听**：所有 `subscribeWorkspace` / `subscribeDocument` / `subscribeSelection` / `subscribeFocus` / `subscribePanel` 订阅必须绑定 `ownerModuleId`，支持停用时一键清退。

### 2. Webview 异步操作围栏（`WebviewOperationFence`）

异步渲染、预览或保存请求在发出前由 `issueToken` 捕获 `(workspaceId, workspaceEpoch, docKey, docVersion, activeEpoch, panelId, panelGeneration, focusTarget, focusEpoch, selectionEpoch)` 与 `AbortController`，提交前由 `validateToken` / `guardAsync` 原子校验，阻断以下竞态写入：

| 场景 | 围栏判定 | 结果 |
| --- | --- | --- |
| `A -> B -> A` 快速往返切换 | `activeEpoch` 不匹配（`STALE_EPOCH`） | 第 1 次访问 `A` 的慢响应丢弃，不覆盖第 2 次访问的状态 |
| 不同目录同名文件切换 | `docKey` 不匹配（`STALE_DOCUMENT`） | 旧文件响应绝不落入新文档 |
| 异步期间文档已被编辑 | `docVersion` 落后（`STALE_VERSION`） | 过期渲染结果直接丢弃 |
| 焦点转移后迟到提交 | `focusEpoch` / `focusTarget` 变化（`STALE_FOCUS`） | 拦截失焦后的后台保存或写入 |
| 隐藏面板期间外部变更后恢复 | `restorePanel` 检出版本/工作区变更并递增 `panelGeneration` | 返回 `needsResync: true` 触发重同步，同时保留未保存草稿，旧代次响应按 `STALE_PANEL` 丢弃 |
| 用户主动取消 | `cancel(requestId)` / `cancelByPanel` 触发 `AbortSignal` | 立即中止，晚到 Promise 解析结果零写入（`CANCELLED`） |
| 发起模块已被停用 | `isModuleActive(moduleId)` 为 `false` | 拒绝写入并中止在途请求（`OWNER_INACTIVE`） |

### 3. 模块能力发现、命令转发与停用清退

- **能力发现与静态声明提示**：`discoverModules` / `hasCapability` / `findModulesWithCapability` 返回只读模块快照、可选能力降级状态及 `staticLimitations`（提示 VS Code 静态 `contributes` 在重载前的展示限制）。
- **受控命令转发**：`forwardCommand` 支持未激活模块的按需触发激活（`command:<id>`）、调用方边界校验（禁止 `dynamic` 子插件调用内置特权命令）、`FenceToken` 围栏校验以及目标模块停用后的显式 `fallbackHandler` 或 `COMMAND_UNAVAILABLE` 错误。
- **停用彻底清退**：`inspectDisableImpact` 预先汇报活跃依赖方、监听数、命令数、键位数、在途操作与未保存草稿；`disableModule`（支持 `{ cascade: true }`）按逆依赖顺序中止信号、取消在途围栏、清除所有总线监听/命令/快捷键/类型编辑订阅，同时保留磁盘上的恢复草稿以便重新启用后恢复。

### 4. 输入框与表格单元格快捷键优先级

`KeybindingPriorityService.resolveKeyPress` 按以下严格优先级分层仲裁，防止模态/全局快捷键劫持编辑输入：

1. **`ime`**（`isComposing === true`）：全量放行原生输入法组合键。
2. **`terminal`**（`focusTarget === 'terminal'`）：终端聚焦绝对隔离放行。
3. **`input` / `textarea` / `contenteditable`**：原生文本输入与光标键优先级最高，禁止被 `h/j/k/l`、`i`、`Space` 等模态快捷键劫持；仅允许显式声明 `allowInInput: true` 的控制快捷键（如 `Cmd/Ctrl+S`）。
4. **`table-cell-editing`**：单元格编辑态捕获 `Enter`/`Shift+Enter`（提交退出）、`Escape`（弃稿退出）、`Tab`/`Shift+Tab`（提交跳转）及 `allowInTableEditing: true` 快捷键，字符输入保持原生。
5. **`table-cell-nav`**：表格导航态优先响应方向键 / `hjkl` / `Tab` 导航与 `Enter` / `F2` / `Space` 进入编辑。
6. **`module`**：模块快捷键按 `priority` 与 `when` 上下文匹配，并在模块停用后立即清除零残留。

### 5. 共享类型编辑与原子草稿恢复

- `SharedTypeEditorService` 为同一 `(workspaceId, endpoint)` 提供共享类型目录、乐观并发修订与 `valueType`（`text` / `integer` / `number` / `date` / `boolean` / `null`）回执一致性校验；当 `UniDit` 停用时可通过 `fallbackBackend` 降级至本地 `.umt` 模式继续编辑。
- `DraftRecoveryService` 将草稿按 `(workspaceId, docKey, moduleId, kind)` 的 SHA-256 摘要原子写入本机恢复目录（`0o700` 目录、`0o600` 临时文件 + `rename`）：
  - 保存失败时保留草稿并记录 `lastSaveError`，保持 `dirty = true`。
  - 保存期间若用户输入了新版本（`draftVersion` 前进），`confirmSaved(scope, savedDraftVersion)` 不会删除新草稿。
  - 重启或模块停用后可通过 `listRecoverableDrafts` 与 `recoverDraft` 显式恢复或 `discardDraft` 丢弃。

## 复验命令

```sh
pnpm --filter @uni/platform-contracts run build
pnpm --filter @uni/subplugin-sdk run test
./node_modules/.bin/tsc -p vscode-union/src/services/tsconfig.services.json
node --test vscode-union/src/services/frontendServices.test.mjs
```

## 已知限制与回退策略

- **已知限制**：本轮交付在 Node.js `v24.14.1` 隔离环境中完成服务编译、全量正反例单测及与 `@uni/subplugin-sdk`（`createFrontendHost`）的联调验证；真实桌面 VS Code Extension Host 界面集成、18 个模块的逐个接入及 `vscode-union/package.json` 入口绑定由下游 `#80`、`#83`、`#84–#91` 承担。
- **回退策略**：`vscode-union/src/services/` 与本文档均为独立新增文件，未改动既有 `vscode-union/package.json`、`packages/subplugin-sdk/` 或各业务扩展；如需回退，直接 `git revert <commit-sha>` 即可无副作用恢复。
