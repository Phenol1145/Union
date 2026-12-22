# @uni/engine-host

#46 的两个后端共享一个宿主包。每次 `createEngineHost` 都创建独立的 Cordis 4.0.0-rc.16 上下文。UniDataEngine 和 UniFlowEngine 分别持有自己的注册和服务。宿主包只依赖 Cordis 与共享契约，运行时不导入另一个引擎、UniGateway 或 VS Code。

## 在两个终端独立启动

在仓库根目录使用 Node 24 和 pnpm 构建。示例默认驻留到 Ctrl+C 或 SIGTERM，传入 `--once` 可以输出一次探测结果后退出。

```sh
pnpm --filter @uni/engine-host... run build
pnpm --filter @uni/engine-host run start:data
pnpm --filter @uni/engine-host run start:flow
```

[第三方插件](examples/hello/index.ts) 只导入公开的 TypeScript 类型，具有[独立编译配置](examples/hello/tsconfig.json)。宿主已构建时可单独运行 `pnpm --filter @uni/engine-host run build:example`。修改声明后，部署方须另行检查并更新[独立的批准清单和启动入口](examples/start.mjs)。该示例用进程内测试路由执行一次授权问候，不监听端口，也不连接真实工作区。

## 装载协议

部署层传入 `createEngineHost({ id, gateway, approved, version, platform, drainTimeoutMs })`。宿主 ID 只接受 `unidataengine` 或 `uniflowengine`。宿主运行时的依赖版本默认 `0.1.0`，平台默认 `process.platform + '-' + process.arch`。宿主和网关各自从可信部署策略读取已批准清单，挂载前分别比对经校验的声明。网关需要同步提供 `register(manifest, handler)`，返回撤销此次注册的函数。

- `start(plugins)`、`mount(plugins)` 先校验整个候选目录，按依赖顺序加载插件和内核，全部初始化成功才注册。失败后按逆序释放已创建的服务与订阅。重复提供者、错误宿主、未批准清单与版本不兼容都无法生效。
- 插件提供 `{ manifest, setup(api) }`。初始化时可用 `api.provide(value)` 发布一个包内服务，通过 `api.service(packageId)` 读取本宿主内已批准且直接依赖的服务。生命周期由 `api.signal` 和 `api.onDispose(cleanup)` 管理。服务型包可省略操作处理器。
- 声明业务操作时，`setup` 返回 `(operation, params, context) => result`。跨宿主调用只用 `context.call({ ns, method, contractVersion, params }, permissions)`，由网关检查目标及原调用者的权限。委托不能增加当前操作权限或转发本机管理能力。事件用 `context.publish(event)`，处理器结束后这两个入口立即失效。
- `list()` 返回运行清单。`unload(id)` 拒绝仍被依赖的包。`reload(plugin)` 先检查替换项和依赖，按逆序停止受影响的插件，重新注入，装载失败时尝试恢复原组合。`stop()` 仅停止当前宿主。所有改变生命周期的方法都要等待完成。
- 卸载先撤路由，再等 Cordis 正在处理的调用释放资源。网关撤权或断开会话时会取消未完成的响应。达到 `drainTimeoutMs`（默认 5000）后报告 `TIMEOUT`，发出取消信号，在旧调用实际结束前阻止重复挂载。进程内不能强杀不响应取消的代码。已返回回执的长期任务应由独立任务服务保管，断连时按提交号查询状态，禁止盲目重放。

只装载已核验来源、版本与内容的受信 Node 代码。批准清单控制的是宿主注入的能力。代码仍与宿主共享进程，已交给插件的普通引用无法强制收回，不能将此接口当作不可信代码沙箱。此处不负责签名校验、下载、令牌认证或系统进程管理。

## 复验

```sh
pnpm --filter @uni/engine-host test
node --test scripts/platform/engine-host-integration.test.mjs
```

包测试会从两个空目录实际启动子进程并发送 SIGTERM。跨包测试使用 UniGateway 的真实注册、会话、委托和撤权逻辑。回退时先停止新宿主，再由原入口启动已批准版本，保留独立任务回执和用户数据。
