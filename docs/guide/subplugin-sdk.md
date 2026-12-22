# 单宿主前端子插件 SDK 与独立 Cordis 上下文

本文说明 Union 单宿主前端演进中的子插件契约与运行时宿主（`@uni/subplugin-sdk`，跟踪议题 [#78](https://github.com/Phenol1145/Union/issues/78)，父议题 #65）。

## 设计目标与上下文边界

1. **前后端 Cordis 上下文彻底分离**：`createFrontendHost` 为前端单宿主创建独立的 Cordis 4.0.0-rc.16 `Context`，不与 `UniDataEngine` / `UniFlowEngine` 共享上下文、服务槽或事件总线。
2. **宿主安全闸门**：前端宿主构造时显式拦截管理与后端对象注入（包含 `adminToken`、`managementSession`、`backendEngine`、`engineHost`、`cordisContext`、`secrets`、`local-admin` 及任意 Cordis `Context` 实例），确保管理凭据与后端内核永远无法越过前端子插件边界。
3. **注册与激活解耦**：启动阶段仅注册清单与异步 `load` 入口，按 `activationTriggers`（命令、视图、自定义编辑器、语言、事件或显式触发）懒加载，并通过并发去重保证首次进入时每个模块仅加载与初始化一次。

## `builtin` 与 `dynamic` 边界约束

- **`builtin`（内置子插件）**：随单宿主 VSIX 或独立工作台交付。可声明 `BUILTIN_CAPABILITIES` 中的前端能力（含 `command.register`、`command.override`、`customEditor.register`、`language.register`、`workspace.fs`、`service.export`、`gateway.client`、`storage.state` 及全部视图能力），但仍禁止申请任何管理/后端/进程执行能力，且默认禁止依赖 `dynamic` 子插件。
- **`dynamic`（动态受限视图子插件）**：外部加载的受限组件，能力严格限定在 `DYNAMIC_CAPABILITIES`（`view.render`、`selection.emit`、`edit.propose`、`proposal.emit`、`task.observe`、`ui.notify`），触发器限定在 `view:`、`event:`、`explicit`，强制要求 64 位小写十六进制 `sha256` 完整性摘要，禁止注册全局命令/编辑器/语言贡献点，也默认禁止调用 `api.provide(...)` 向内置模块提供服务。
- **必需能力 vs 可选能力**：`capabilities` 未获宿主策略批准时在 `load()` 之前拒绝激活（`BOUNDARY_VIOLATION`）；`optionalCapabilities` 未获批准时允许降级激活，并在 `api.grantedOptionalCapabilities` 与 `host.getLoadStats(id).degradedOptionalCapabilities` 中如实报告。
- **资源根路径收口**：`manifest.resourceRoot` 拒绝绝对路径、`..`、`.`、反斜杠与空字节；运行时 `api.resolveResource(relPath)` 再次校验相对路径与解析结果严格落在子插件根目录内。

## 清单、依赖图与生命周期保障

- **严格校验 (`validateSubpluginManifest` / `planSubpluginGraph`)**：
  - 仅提取自有可枚举数据字段，不触发 getter，拒绝原型链污染（`__proto__`、`constructor`、`prototype`）、稀疏数组与未声明字段。
  - `apiVersion` 校验主版本与语义化版本范围兼容（当前 `FRONTEND_SDK_API_VERSION = 1`）。
  - `dependencies` 采用数值三段式语义化版本比较（支持精确、`^`、`~`、`>=`），迭代式 DFS 检环（5,000 节点深度链不触发调用栈溢出）。
  - 独占触发器（`command:*`、`view:*`、`customEditor:*`）跨子插件唯一，非独占触发器（`language:*`、`event:*`、`explicit`）允许共享广播。
- **结构化错误 (`SubpluginError`)**：统一输出 `code`、`subpluginId`、`phase`、`path` 与脱敏 `message`（自动抹除 `bearer`、`token=`、`password=`、`sk-...`、JWT 等敏感片段），覆盖 12 类错误码：`INVALID_MANIFEST`、`INCOMPATIBLE_API`、`INCOMPATIBLE_VERSION`、`MISSING_DEPENDENCY`、`DEPENDENCY_CYCLE`、`BOUNDARY_VIOLATION`、`DUPLICATE_REGISTRATION`、`FORBIDDEN`、`NOT_FOUND`、`CONFLICT`、`ACTIVATION_FAILED`、`DISPOSE_FAILED`。
- **隔离 API (`SubpluginApi`) 与迟到回调防护**：
  - `registerDisposable`、`onDispose`、`registerContribution`、`provide` 仅在 `setup` 执行期间有效；`setup` 完成后、失败后或停用后调用均抛出 `FORBIDDEN`。
  - `setup` 中途抛错（同步或异步）会立即按逆序释放部分注册的可释放对象与贡献点，保留兄弟子插件正常运行，并允许后续干净重试。
  - 停用（`deactivate(id)` 或 `{ cascade: true }`）会中止 `api.signal`、撤回贡献点并逆序清理；停用后或重启用后，旧 `api` 句柄及其定时器/异步回调永久失效（调用 `service`、`hostService`、`resolveResource` 或注册接口一律抛出 `FORBIDDEN`）。

## 示例与复验命令

`packages/subplugin-sdk/examples/alpha` 与 `packages/subplugin-sdk/examples/beta` 演示了两个独立编译、零运行时宿主依赖的 `builtin` 子插件如何通过 `example.beta -> example.alpha (^1.0.0)` 完成按需加载、Cordis 依赖注入、安全停用与重启用。

```sh
cd packages/subplugin-sdk && npm run test
cd packages/engine-host && npm run test
cd packages/platform-contracts && npm run test
```

## 已知限制与回退策略

- **信任与沙箱边界**：`@uni/subplugin-sdk` 负责前端单宿主内的清单校验、能力授权、服务隔离与生命周期治理，不提供 OS/Worker/iframe 级别的不可信代码隔离；`dynamic` 子插件的不可信视图渲染仍应运行在受限视图沙箱中并由宿主单独完成来源与签名审查。
- **不侵入既有路径**：本次交付仅包含独立包 `packages/subplugin-sdk` 与本文档，不改动既有 18 个扩展、聚合包或后端宿主。如需回退，停止引入 `@uni/subplugin-sdk` 或回退对应提交即可恢复原状，不影响已有数据与配置。
