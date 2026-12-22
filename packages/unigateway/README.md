# UniGateway 的请求与事件

UniGateway 独立运行时只依赖操作契约和 WebSocket 库。将已核准的提供者挂载到路由之后，才会有可调用的方法。没有任何引擎时可以启动服务、探活或停止服务。

## 本机运行

在仓库根目录安装锁定依赖，构建 `@uni/platform-contracts` 和 `@uni/gateway-client`。Node 24 下可以用临时目录验证空网关。

```sh
node packages/unigateway/bin/unigateway.mjs --port 0 --state-dir "$(mktemp -d)"
```

终端显示回环地址。访问 `GET /health` 可查看服务标识、版本、挂载服务和方法数，不返回资料路径、凭据或任务内容。该端点只说明网关在线，不能据此判断图数据库或执行器就绪。进程在状态目录下的 `instances/<pid>.json` 注册，正常退出只清除自己的记录。兼容客户端仍遵守原有的显式地址、环境变量、活动实例、实例扫描和默认端口顺序。

## 接入插件

1. 管理端从已核验的软件包取得完整清单，调用 `createGateway({approved,delegations,delegatedOnly,audit})`。授权数据源与实际注册的插件分开。无需导入某个后端的具体实现。
2. 受信任宿主调用 `gateway.register(manifest,handler)` 并保存返回的注销函数。用同一插件的两个清单让 `search.local` 与 `search.web` 分别由两个后端提供。路由核对清单、操作版本与唯一提供者。拒绝由客户端指定提供者或转发地址。
3. 管理端按用户、工作区、任务和操作调用 `gateway.grant`。已认证的本地适配器调用 `gateway.open(caller)` 取得进程内会话。远程代理接入本机服务时由受信任适配器调用 `server.connect(caller)` 换取随机会话令牌。公开接口不接受身份声明或安装授权。切换工作区时关闭原会话并重新授权。
4. `POST /rpc` 同时核对 Bearer 和请求体的 `auth.token`。沿用 `ns`、`method`、`params` 和 `ok`，可传 `contractVersion`。HTTP 200 中的 `ok:false` 仍是业务失败。服务调用只收到经过校验的参数及上下文。转发需预先声明委托关系，受原授权、当前操作及下级操作权限共同约束。
5. 对独立网关使用 `new GatewayRemoteClient({serverUrl,token,eventOperationId})`。每个令牌同时支持一条事件流，第二条认证连接会替换第一条。WebSocket 首帧发送订阅，令牌不进入 URL。事件按操作、主体、工作区和任务隔离。撤权或卸载会使订阅失效，重新授权后需要主动重订。
6. 使用 `gateway.revoke(grantId)` 撤权。管理权限限可信本地会话。审计只包含关联号、操作、提供者和状态。管理端负责凭据发放和保存，授权变更默认只保存在进程内。断连后确认写入状态应查询原回执，避免自动重放外部动作。

内部操作 ID 列表 `delegatedOnly` 用于身份片段等仅可由已批准上游读取的资料。即使持有底层授权，业务会话也不能直接调用或订阅这些操作。委托调用返回后直到顶层请求完成，撤回下级权限或卸载其提供者仍会终止当前调用链并阻止继续发事件、委托写入和返回结果。已提交的外部副作用需要业务端独立处理。

## 复验

```sh
node --test packages/unigateway/test/*.test.mjs scripts/platform/standalone-gateway.test.mjs
```

[路由用例](test/router.test.mjs)覆盖身份、委托、卸载和撤权。[传输用例](test/transport.test.mjs)使用真实本机 HTTP、WebSocket 与客户端发现。独立启动测试只将入口及其依赖打包到临时目录，核实无后端依赖并检查退出清理。现有内嵌兼容服务继续沿原路径运行，替换入口前还要完成插件和工作流联调。

## 可选本机追踪

宿主可在创建网关时传入受信同步回调 `onTrace`。每个已进入提供者的调用完成后，回调收到经认证的 userId、workspaceId、taskId，业务 traceId、网关独立生成的 chainId、操作 ID 和状态码。相同 traceId 的两次顶层请求具有不同 chainId。嵌套委托共享同一 chainId。回调无参数正文、响应或凭据，不应将其内容转发至普通日志。业务 audit 继续只接收原有脱敏字段。回调抛错不会改变业务结果。[本机管理台](../gateway-console/README.md) 只对任务范围完整的调用保留有限条摘要，支持管理员按身份核验。
