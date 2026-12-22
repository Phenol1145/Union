# Union 2.1 单宿主动态视图安装、更新与回退 (`#93`)

本文档说明 Union 2.1 单宿主模式下，如何通过 **UniGateway（`@uni/gateway-packages`）** 与 **受限视图沙箱（`@uni/view-sdk` `RestrictedViewBridge`）** 对外部签名动态子插件视图执行独立安装、按工作区启停、权限增量再授权、升级中断自动回退与卸载清理，同时保证主单宿主 VSIX（`union.union-2.1.0.vsix`）的字节摘要 **100% 保持不变**（对应议题 `#93` / `[OPEN-5.b]`，母题 `#69`，验收 `#75`，前置依赖 `#92`、`#83`）。

---

## 1. 组件与职责边界

| 组件 | 路径 | 职责 |
| --- | --- | --- |
| 动态视图宿主管理器 | `vscode-union/src/host/dynamicViews.ts` | 串联 `@uni/gateway-packages`（槽位存储、`installed.sqlite` 原子切换、`createUpdater`、`recoverLocal`）、`@uni/view-sdk`（签名目录校验、权限增量核验、`RestrictedViewBridge`）与 `SingleHostKernel` / `SubpluginManagerService` |
| 单宿主内核与管理面板（只读消费） | `vscode-union/src/host/kernel.ts`、`vscode-union/src/manager/managerService.ts` | 通过公开 API `registerSubplugin`、`ensureModuleActivated`、`frontendServices.modules.addCleanupHook` 与 `registerSourceMetadata` 接入管理界面与按工作区持久化开关，**不改动主 VSIX 内核源码** |
| 受限视图接口与包契约（上游 `#92`） | `packages/view-sdk/src/dynamicPackage.ts` | `verifySignedDynamicCatalog`、`verifyDynamicPackageAssets`、`authorizeDynamicPackage`、`checkHostApiCompatibility` 与 `RestrictedViewBridge` |
| 独立外部视图示例（上游 `#92`） | `examples/dynamic-hello-view/` | 零工作区依赖独立构建（`node build.mjs`），在主 VSIX 打包后于外部临时目录生成 `v1.0.0` / `v1.1.0` / `v1.2.0` 测试载荷 |
| 自动化验证套件 | `vscode-union/test/dynamicViews.test.mjs` | 验证主 VSIX SHA-256 不变性、离线/在线安装、权限再授权、负例拒绝、升级中断自动回退、双工作区隔离与后台任务对账 |

---

## 2. 核心生命周期与安全不变量

1. **主 VSIX SHA-256 100% 字节不变**：
   - 动态视图包存放在独立的 UniGateway 私有状态目录（`gatewayRoot`：`installed.sqlite`、`objects/<slot-uuid>/`、`dynamic-approvals.json`），工作区启停状态存放在 VS Code `workspaceState`。
   - 在主单宿主 `union.union-2.1.0.vsix` 生成之后执行动态视图的构建、安装、挂载、升级（`v1.0.0 -> v1.1.0 -> v1.2.0`）、回退与卸载，主 VSIX 文件 SHA-256 保持完全一致。
2. **包来源与签名目录校验**：
   - 在线源仅允许 `https:` 或回环 `http://127.0.0.1` / `http://[::1]`，拒绝重定向、URL 凭据、查询串与碎片。
   - 使用可信签发者 Ed25519 公钥执行 `verifySignedDynamicCatalog`，强制校验 `manifest.issuer === envelope.publisher`，拒绝未信任发布者（`UNKNOWN_ISSUER`）、验签失败（`BAD_SIGNATURE`）、伪造签发者（`FORGED_ISSUER`）、路径穿越（`PATH_TRAVERSAL` / `UNSAFE_PATH`）、摘要不匹配（`DIGEST_MISMATCH`）及未声明文件（`UNEXPECTED_ASSET`）。
   - 拒绝重复安装同 ID（`DUPLICATE_VIEW_ID`）或占用内置模块 ID（如 `union.unimap`），拒绝声明新增原生贡献点（`HOST_UPGRADE_REQUIRED`）、不兼容宿主 API（`INCOMPATIBLE_HOST_API`，保留现有版本）与特权操作（`FORBIDDEN_CAPABILITY`）。
3. **版本升级与权限增量再授权**：
   - 同权限范围升级（如 `v1.0.0 -> v1.1.0`）保留原有授权范围并通过 `createUpdater` 原子切换槽位，将上一版本完整保留于 `previous` 槽位。
   - 若新版新增任何 `requiredPermissions` 或 `outputTypes`（如新增 `proposal.emit` / `proposal.v2`），在切换到新槽位之前触发用户再授权提示；拒绝或缺失同意时抛出 `PERMISSION_ESCALATION`，**绝不静默扩权**，既有版本保持可用。
4. **回退与升级中断自动恢复**：
   - **显式回退（`rollbackView`）**：立即释放当前版本 `RestrictedViewBridge` 会话并使旧 `sessionToken` 失效（重放抛出 `STALE_SESSION`），经 `planRollback` 校验磁盘上的 `previous` 槽位后原子切换回旧版，并**严格降级授权记录**至旧版声明权限（不会把新版多出的权限带回旧版）。
   - **中断恢复（`recover()` / `DynamicViewHostManager.create()`）**：升级前通过 `beginUpdate` 写入 `pending_update` 日志；若 `prepare` / `probe` / `switch` 中断或宿主进程在 `complete()` 前异常退出，重启或调用 `recoverLocal` 自动回退 `installed.sqlite` 至上一已验证槽位，旧版立即可正常挂载运行。
5. **按工作区启停、订阅清退与后台任务对账**：
   - 启停状态绑定至工作区 `workspaceState`（`Workspace A` 停用不影响 `Workspace B`）。
   - 停用或卸载时，通过 `frontendServices.modules.addCleanupHook` 与 `api.onDispose` 立即销毁 `RestrictedViewBridge` 会话并解除 `observeTask` 等视图订阅（订阅数归零），重放旧事件或旧令牌立即被 `STALE_SESSION` / `CROSS_VIEW_VIOLATION` 拒绝。
   - 后端/宿主持有的后台任务账本与动态视图订阅解耦，视图停用或卸载后后台任务仍可持续运行并独立完成对账，且动态视图异常或停用不影响其余内置模块。

---

## 3. 可复现构建与测试命令

```sh
# 1. 构建工作区依赖包
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. TypeScript 严格类型检查
./node_modules/.bin/tsc -p vscode-union/tsconfig.json --noEmit

# 3. 运行动态视图、统一管理器与单宿主内核自动化测试（含 VSIX SHA-256 不变性校验）
node --test vscode-union/test/dynamicViews.test.mjs vscode-union/test/manager.test.mjs vscode-union/test/single-host-kernel.test.mjs

# 4. 独立验证主单宿主 VSIX 打包与检查
node vscode-union/scripts/build-vsix.mjs --json
```

---

## 4. 宿主兼容性、验证与回退

18 个随包模块可以在 VS Code 1.85.0 中使用。动态视图的安装、更新和回退还需要扩展宿主提供 `node:sqlite`。首次启动时没有动态视图目录，Union 会等到用户首次安装时再初始化。如果已有动态视图目录，支持 SQLite 的宿主会在启动时恢复安装记录。缺少 SQLite 的宿主会在启动时给出提示，保留本地记录。此时管理页动态计数为零，原有动态插件仍在磁盘上。

遇到 `DYNAMIC_RUNTIME_UNAVAILABLE` 时，请保留原有动态视图目录和资料，升级到具备该模块的 VS Code 后重试。本次在 VS Code 1.151.1 中验证通过。单独更新终端里的 Node.js 无法更换 VS Code 的扩展宿主。

### 真实宿主复测

使用打包后的 VSIX 和独立配置。切换宿主时同时设置对应安装的 `VSCODE_CLI` 与 `VSCODE_EXECUTABLE`。下面两条命令分别用于具备和缺少原生 SQLite 的宿主。

```sh
python3 -I -B vscode-union/test/dynamic75-vscode-e2e.py
python3 -I -B vscode-union/test/dynamic75-vscode-e2e.py --expect-unavailable
```

第一条命令用一次性签名构建两个示例版本，核对安装、升级、回退和卸载后的管理页版本与计数。第二条检查重复安装均给出明确提示，首次配置不创建动态目录，已有目录中的测试文件保持原样，同时核对随包模块数量。两条命令都不会修改日常扩展目录。

### 回退与卸载

使用 `union.dynamicViews.rollback` 回到已校验的上一版。使用 `union.dynamicViews.uninstall` 卸载指定视图。这两个命令都接收包 ID。操作完成后，可用 `union.manager.getStatus` 检查版本和计数。不要直接删除包含安装记录和授权的状态目录。
