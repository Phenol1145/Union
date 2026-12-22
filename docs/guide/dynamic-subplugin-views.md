# 动态子插件包规范与受限视图接口

本文说明 Union 2.1 中**独立于宿主构建的动态子插件包**协议与受限视图沙箱接口（`@uni/view-sdk`，对应议题 [#92](https://github.com/Phenol1145/Union/issues/92)，母题 `#69`，验收 `#75`，前置依赖 `#78`）。

## 1. 设计目标与边界

- **独立构建与事后安装**：动态子插件可以在主宿主（VS Code 单宿主 VSIX 或 Union 独立工作台）构建完成后独立编写、打包、签名与校验，无需修改宿主代码或重新打包主 VSIX。
- **零特权访问**：动态视图运行在受限前端沙箱与受限消息桥（`RestrictedViewBridge`）中，无法获取 Node.js 原生模块、VS Code 全局 API、宿主文件系统、UniGateway 管理会话/令牌、或跨视图读写能力。
- **不可动态扩展静态贡献点**：动态子插件不得在运行期新增静态文件关联（file associations）、全局命令（`command.register`）、自定义编辑器（`customEditor.register`）或语言语法（`language.register`）。

## 2. 动态子插件包清单模式（`DynamicSubpluginManifest`）

由 `validateDynamicPackageManifest` 校验，采用封闭白名单字段与纯数据对象读取（不触发 getter，拒绝原型污染与稀疏数组）：

| 字段 | 约束说明 |
| --- | --- |
| `schemaVersion` | 固定为 `1` |
| `id` | 小写点分稳定标识符（如 `org.union.dynamic-hello-view`），长度 `<= 100` |
| `issuer` | 签发者 / 发布方标识，须与签名目录信封 `publisher` 严格一致 |
| `version` | 三段语义化版本号（`major.minor.patch`） |
| `hostApiRange` | 宿主 API 兼容范围（如 `^1.0.0`、`>=1.0.0 <2.0.0`、`~1.0.0`） |
| `entry` | 相对于包根目录的安全入口脚本路径（仅 `.js` / `.mjs`，禁止绝对路径、`..`、反斜杠、协议前缀及 URL 编码穿越） |
| `sha256` | 64 位小写十六进制 SHA-256 入口资源摘要 |
| `assets`（可选） | `[{ path, size, sha256 }]` 资源列表，须包含 `entry` 且摘要一致 |
| `requiredPermissions` | 仅限 6 项受限视图操作：`view.render`、`selection.emit`、`edit.propose`、`proposal.emit`、`task.observe`、`ui.notify` |
| `visibleSelection` | `{ kind, fields, maxItems, maxLabelLength }`，声明允许向访客投影的选区结构与安全字段（严禁 `adminToken`、`secrets`、`workspaceRoot`、`rawPath` 等敏感字段） |
| `outputTypes` | 非空输出契约集合：`render.v1`、`selection.v1`、`edit.v1`、`proposal.v2`、`notification.v1`，并与 `requiredPermissions` 强绑定 |
| `activationTriggers` | 仅允许 `view:<id>`、`event:<name>` 或 `explicit` |

## 3. 签名目录校验与受限消息通信

1. **签名目录验证（`verifySignedDynamicCatalog`）**：
   - 复用 `@uni/gateway-packages` 签名目录信封 `{ publisher, payload, signature }`，使用可信签发者 Ed25519 公钥验签（支持 WebCrypto `CryptoKey`、SPKI PEM 与原始字节）。
   - 强制校验 `manifest.issuer === envelope.publisher`，拒绝未信任签发者（`UNKNOWN_ISSUER`）、验签失败（`BAD_SIGNATURE`）及跨签发者伪造声明（`FORGED_ISSUER`）。
2. **包内容与授权校验（`verifyDynamicPackageAssets` / `authorizeDynamicPackage`）**：
   - 校验所有声明资产的字节大小与 SHA-256 摘要，拒绝未声明的多余文件（`UNEXPECTED_ASSET`）及摘要不匹配（`DIGEST_MISMATCH`）。
   - 核对宿主审批记录 `DynamicApproval`，发现新增未批准权限或输出类型时返回 `PERMISSION_ESCALATION`，要求用户重新授权。
3. **受限视图消息桥（`RestrictedViewBridge`）**：
   - 按 `viewId` 与随机 `sessionToken` 隔离会话，通过 `filterVisibleSelection` 仅传入可见选区字段。
   - 仅放行已申报且已获批的 6 类操作消息：
     - `view.render`（`ready` / `updated`）
     - `selection.emit`（`id` 必须属于当前 `visibleSelection`）
     - `edit.propose`（草稿必须绑定当前激活选中项且 `<= 2048` 字符）
     - `proposal.emit`（`key` 必须属于当前 `visibleSelection`，`outputTypes` 须含 `proposal.v2`）
     - `task.observe`（`subscribe` / `unsubscribe` 宿主限定的单一任务状态流）
     - `ui.notify`（`info` / `warning` / `error` 纯文本通知，`<= 280` 字符）
   - 拒绝未声明操作（`UNDECLARED_OPERATION`）、跨视图读写或伪造会话令牌（`CROSS_VIEW_VIOLATION`）、路径穿越（`PATH_TRAVERSAL` / `UNSAFE_PATH`）、以及停用后的过期事件重放（`STALE_SESSION`）。

## 4. 静态（内置）与动态子插件能力对照表

| 能力维度 | `builtin`（内置静态子插件） | `dynamic`（动态受限视图子插件） | 越权 / 不兼容处理 |
| --- | --- | --- | --- |
| 分发与构建 | 随单宿主 VSIX 或独立工作台构建交付 | 在宿主构建之外独立构建，经签名目录或本地导入 | 校验摘要与可信签发者 |
| `requiredPermissions` / 能力 | `BUILTIN_CAPABILITIES`（含命令、自定义编辑器、语言、工作区 FS、服务导出等） | 仅限 6 项：`view.render`、`selection.emit`、`edit.propose`、`proposal.emit`、`task.observe`、`ui.notify` | 申请特权或未声明操作立即拒绝 |
| 静态文件关联与原生声明 | 支持（打包期由 `synthesize-manifest` 静态合成为单宿主声明） | **禁止**（不能新增文件关联、自定义编辑器、语言或全局命令） | 抛出 `HOST_UPGRADE_REQUIRED` 并明确提示升级宿主，保持现有版本可用 |
| `activationTriggers` | `command:*`、`view:*`、`customEditor:*`、`language:*`、`event:*`、`explicit` | 仅 `view:*`、`event:*`、`explicit` | 声明 `command:*`/`customEditor:*`/`language:*` 提示需升级宿主 |
| Node / VS Code / 管理令牌 | 禁止管理令牌与后端内核；内置前端经宿主受控转发 | 严禁访问 Node、VS Code API、管理会话或网关凭据 | 抛出 `FORBIDDEN_CAPABILITY` |
| 数据可见性与跨视图访问 | 受前端宿主服务与权限门控约束 | 仅见 `visibleSelection` 投影字段；严禁跨视图读写 | 抛出 `CROSS_VIEW_VIOLATION` |
| 兼容性与版本升级 | 随宿主主版本统一升级 | 由 `hostApiRange` 声明兼容范围；不兼容时拒绝加载 | 抛出 `INCOMPATIBLE_HOST_API`（`hostUpgradeRequired` + `preserveExisting: true`） |
| 卸载与回退 | 禁用模块即停用按需入口 | `dispose()` 立即中止订阅与后续消息，回退至内置视图 | 过期重放抛出 `STALE_SESSION` |

## 5. 宿主升级提示与兼容性保护

当动态子插件存在以下情况时，SDK 不会崩溃、不会静默覆盖或删除现有视图，而是抛出携带 `hostUpgradeRequired: true`、`preserveExisting: true` 与 `upgradePrompt` 的 `DynamicPackageError`：

1. **`hostApiRange` 高于当前宿主版本**（例如插件声明 `>=2.0.0` 或 `^2.0.0`，当前宿主为 `1.0.0`）：返回 `INCOMPATIBLE_HOST_API`，明确提示用户升级宿主版本，同时保持现有已安装或内置视图可用。
2. **要求新的原生或静态声明**（例如 `requestedNativeDeclarations` 非空，或申请 `customEditor.register`、`language.register`、`command.register`、`fileAssociation.register`）：返回 `HOST_UPGRADE_REQUIRED`，明确提示动态视图无法在运行期增加原生声明，需要升级宿主版本以内置支持，并继续保持现有版本正常可用。

## 6. 示例与复验命令

外部独立示例位于 `examples/dynamic-hello-view/`，可复制到任意空白目录独立执行 `node build.mjs` 生成 `dist/manifest.json` 与 `dist/view.js`。

```sh
# 1. 构建并运行 @uni/view-sdk 全部单测与负例测试
pnpm --filter @uni/view-sdk^... -r run build
pnpm --filter @uni/view-sdk build
node --test packages/view-sdk/test/*.test.mjs

# 2. 独立构建外部示例视图
node examples/dynamic-hello-view/build.mjs
```

## 7. 已知限制与回退策略

- **已知限制**：本阶段（`#92`）完成动态子插件包模式、签名目录校验、受限消息桥、独立示例视图与单测覆盖；由 UniGateway 驱动的端到端在线/离线安装、跨工作区管理界面与中断回退串联将在下游议题 `#93` 接入。本测试在 Node 24 与合成 DOM 环境下执行，未在真实 VS Code 宿主内加载动态示例。
- **回退策略**：动态包加载默认对未知操作、伪造签发者、损坏摘要及不兼容 API 快速失败并保留既有版本；如需在源码层面回退本次契约变更，可执行 `git revert <commit-sha>` 还原 `packages/view-sdk/src/dynamicPackage.ts`、`packages/view-sdk/src/index.ts`、`packages/view-sdk/test/dynamicPackage.test.mjs`、`examples/dynamic-hello-view/` 与本文档。
