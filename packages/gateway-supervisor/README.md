# UniGateway 后端进程与健康检查

#49 管理本机已批准的 UniDataEngine / UniFlowEngine。父进程通过 `fork` 创建子进程，业务操作走 IPC，实例只有网关的公开地址。两个后端可以单独停机或更换。管理端与网关可在没有后端时继续运行。Node 24 为运行依赖。

## 本机管理端接入

```js
import { createSupervisor } from '@uni/gateway-supervisor'
import { resolveActiveServer } from '@uni/gateway-client'

const supervisor = createSupervisor({
  gateway,
  instances: [{
    id: 'unidataengine',
    entry: verifiedEntry,
    approved: approvedPluginManifests,
    capabilityMap: { 'search.local.v1': ['library'] },
    autoStart: true,
  }],
  remote: [{ id: 'shared', url: 'auto' }],
  resolveServer: resolveActiveServer,
})
await supervisor.boot()
console.log(await supervisor.probe('unidataengine'))
await supervisor.close()
```

只向获准的本机管理端交付控制对象。管理端随系统服务启动时调用 `boot()`，只启动标记 `autoStart` 的实例。此包不自行写入操作系统登录项、修改用户目录或注册网络管理方法。接口有 `start(id)`、`stop(id)`、`restart(id)`、`probe(id)`、`list()`、`inspect(id)`、`logs(id)`、`close()`。这些方法不接受任意命令、进程 ID 或可执行地址。

受信部署配置指定绝对入口路径或本地文件 URL、批准的操作包清单和可选的 `options`。入口导出 `createPlugins({ id, approved, options })`，返回 Cordis 插件数组。可选的 `probe` 接受相同参数，返回 `{ library: boolean, lean: boolean, executor: boolean }` 的适用子集。能力责任由实际部署的探针承担。部署方必须验证发布者和文件完整性。受信插件可使用 Node 能力，子进程提供生命周期隔离，不构成权限沙箱。

## 运行与故障

- `alive` 代表本地进程仍存活，`ready` 代表已能服务，`capabilities` 分别报告数据库、Lean 与执行器。探针未报告的必需能力按不可用处理，并返回恢复建议。指定 `capabilityMap` 的操作在对应能力失效时拒绝执行，其余操作可继续。探针超时或抛出异常会撤下路由，重新探测成功后恢复。网关的公开 `/health` 仅代表网关探活，不能代替管理端检查。
- 沿用 CLI 的就绪超时、有限重试和先优雅再强制停机策略。默认 `readyTimeoutMs=20000`、`stopTimeoutMs=8000`、`probeTimeoutMs=1000`、`callTimeoutMs=30000`、`restartLimit=2`、`restartDelayMs=250`。端口占用报告 `EADDRINUSE`。异常退出自动撤下旧路由，不重放未确认调用。停机返回 `forced` 和开始停机时的 `unfinished` 数量。任务超时或断连后应按提交标识向任务服务查询回执。
- 只按已创建的本地子进程句柄管理进程。UniGateway 在既有 `instances/<pid>.json` 中登记自己的地址。自动发现可注入 `@uni/gateway-client` 的 `resolveActiveServer`，每次探测重新读取，禁止写回修复。远端只记录连接可达状态，发现记录中的 PID、令牌、目录都不进入控制表。不会对远端 PID 发送信号。
- 每个实例最近 200 条状态变化保留在内存。日志仅含时间、事件类别和在途数，不收集子进程标准输出、路径、调用参数、凭据与错误正文。受信管理端可持久化或导出该快照。

## 更新与复验

#55 可用 `createUpdater({ manager, root, ...supervisor.updates({ resolveSlots }) })`。可信的 `resolveSlots({ plan, slots, previous })` 将已验签的候选目录映射为配置过的本地实例规格。准备阶段暂停新调用，等待在途工作结束并停止旧进程。繁忙超时可恢复同一进程。新进程在路由之外探测，只有全部通过才注册。失败先执行 `stopCandidate`，再由更新管理器恢复数据和清单，最后 `rollback` 恢复原实例。修改操作清单需要新的部署批准。

```sh
pnpm --filter @uni/gateway-supervisor... run build
pnpm --filter @uni/gateway-supervisor test
node --test scripts/platform/supervised-update.test.mjs
```

测试需允许本机回环监听以制造真实端口冲突。覆盖数据库打不开、工具缺失、探测超时与恢复、崩溃重启限额、远端隔离、忙碌停机，以及已签名离线更新与回退。
