# @uni/subplugin-sdk

Union 单宿主前端子插件 SDK 与独立 Cordis 前端上下文（对应 [#78](https://github.com/Phenol1145/Union/issues/78)，父议题 #65）。

每次调用 `createFrontendHost` 都会创建一个完全私有的 Cordis 4.0.0-rc.16 前端根上下文，与后端 `unidataengine`、`uniflowengine` 的 Cordis 上下文以及 `UniGateway` 管理面严格隔离。宿主仅依赖 `@uni/platform-contracts` 与 `cordis`，运行时不导入任何后端引擎、管理凭据或 VS Code 宿主 API。

## 边界模型：`builtin` 与 `dynamic`

| 维度 | `builtin`（内置单宿主子插件） | `dynamic`（外部/动态受限视图子插件） |
| --- | --- | --- |
| 定位 | 随 Union 单宿主 VSIX 或独立工作台打包 | 外部加载的受限视图或交互组件 |
| 允许能力 | 全部前端能力（见 `BUILTIN_CAPABILITIES`） | 仅受限界面能力：`view.render`、`selection.emit`、`edit.propose`、`proposal.emit`、`task.observe`、`ui.notify` |
| 禁止能力 | 严禁 `local-admin`、`admin.session`、`backend.engine`、`engine.host`、`cordis.root`、`secrets.read`、`credentials.read`、`process.exec`、`shell.exec` | 除上述禁止项外，额外禁止 `workspace.fs`、`command.register`、`command.override`、`customEditor.register`、`language.register`、`service.export`、`gateway.client`、`storage.state` |
| 激活触发器 | `command:`、`view:`、`customEditor:`、`language:`、`event:`、`explicit` | 仅 `view:`、`event:`、`explicit` |
| 内容完整性 | `sha256` 可选（提供时严格校验 64 位小写 hex） | 必须提供 `sha256`（缺失直接报 `BOUNDARY_VIOLATION`） |
| 服务发布与依赖 | 声明 `service.export` 后可在 `setup` 内 `api.provide(...)`；默认禁止依赖 `dynamic` 子插件 | 默认禁止调用 `api.provide(...)`（报 `BOUNDARY_VIOLATION`） |
| 资源路径约束 | `resourceRoot` 必须为受限相对路径，禁止绝对路径、`..`、反斜杠与空字节 | 同左，可额外通过 `dynamicResourceBaseDir` 单独收口 |

## 核心契约

- **协议版本**：`FRONTEND_SDK_API_VERSION = 1`（`FRONTEND_SDK_API_SEMVER = '1.0.0'`）。清单 `apiVersion` 支持正整数或严格语义化约束（`x.y.z`、`^`、`~`、`>=`），并强制主版本兼容。
- **清单与图规划**：
  - `validateSubpluginManifest(raw, options)` 仅读取自有可枚举数据属性，拒绝原型链污染、getter、稀疏数组与未声明字段，返回深度冻结快照。
  - `planSubpluginGraph(manifests, options)` 检测重复 ID、独占触发器冲突（`command:`、`view:`、`customEditor:`）、缺失依赖、数值语义化版本不兼容、边界违规及迭代式循环依赖（支持 5,000+ 节点深度图不栈溢出）。
- **懒加载与并发去重**：
  - `host.register({ manifest, load })` 只校验清单并登记元数据，**不触发** `load()` 或 `setup()`。
  - `host.activate(id)` / `host.trigger(trigger)` 先完成传递依赖闭包规划与必需能力策略检查，再按拓扑顺序懒加载；对同一入口的并发调用（如 `Promise.all([activate, activate, trigger])`）严格只执行一次 `load()` 与一次 `setup()`。
- **隔离上下文 (`SubpluginApi`)**：
  - 暴露只读 `id`、`boundary`、`apiVersion`、`resourceRoot`、`signal`、`grantedOptionalCapabilities` 与 `resolveResource(relPath)`。
  - `registerDisposable` / `onDispose` / `registerContribution` / `provide` 仅允许在 `setup` 期间调用；离开 `setup`、初始化失败或停用后一律抛出 `FORBIDDEN` 且不产生副作用。
  - `service(depId)` 仅允许在活跃期读取 `manifest.dependencies` 显式声明的依赖服务；未声明兄弟模块或停用后调用均抛出 `FORBIDDEN`。
  - `hostService(name)` 按边界与已授予能力（含 `optionalCapabilities` 优雅降级）鉴权；宿主构造阶段直接拒绝注入 `adminToken`、`managementSession`、`backendEngine`、`engineHost`、`cordisContext`、`secrets`、`local-admin` 及任何 Cordis `Context` 实例。
- **失败回滚、停用与重启用**：
  - `setup` 中途抛错立即按逆序释放已注册的可释放对象与贡献点，记录脱敏 `SubpluginError`（不泄露令牌或口令），状态回到 `failed`，不影响兄弟子插件，支持后续干净重试。
  - `deactivate(id)` 在存在活跃依赖方时拒绝（`CONFLICT`），传入 `{ cascade: true }` 时按逆拓扑顺序级联停用；停用后可再次 `activate(id)` 在全新 Cordis Fiber 中重建，旧 `api` 永久失效。

## 独立编译示例

- [examples/alpha/index.ts](examples/alpha/index.ts)（`example.alpha`）：提供格式化服务并注册 `alpha.greet` 命令与可释放对象。
- [examples/beta/index.ts](examples/beta/index.ts)（`example.beta`）：声明依赖 `example.alpha: '^1.0.0'`，仅通过 `api.service('example.alpha')` 消费服务并注册 `beta.run` 命令。

两个示例各自拥有独立 `tsconfig.json`（`types: []`），仅导入 `@uni/subplugin-sdk` 类型，运行时零依赖宿主、Cordis 或 VS Code。

## 复验命令

```sh
cd packages/subplugin-sdk && npm run test
cd packages/engine-host && npm run test
cd packages/platform-contracts && npm run test
```

## 已知边界与回退

- 本包提供单宿主进程内模块化隔离、能力边界校验与生命周期收口，**不替代**浏览器 iframe/Worker 或操作系统进程沙箱；加载 `dynamic` 子插件时仍需配合外部视图沙箱（如 `@uni/view-sdk`）与宿主审批流校验来源及 `sha256`。
- 进程内已交付给子插件的普通 JS 引用无法在语言层强制撤销，停用后依赖 `api.signal`、句柄失效守卫与贡献点撤回阻止继续与宿主交互。
- 若需回退，本包为独立新增子包（`packages/subplugin-sdk`），不修改既有 `@uni/engine-host`、`@uni/platform-contracts` 或既有扩展入口，移除引用或切回前一提交即可无损恢复。
