# 分阶段更新与离线恢复

[GW4 #55](https://github.com/Phenol1145/Union/issues/55) 复用[本地安装器](README.md)的版本、签名、摘要、路径和确认检查。调用方须为可信本机管理端。安装目录和恢复脚本应由管理员保护，普通业务插件不能写入，也不能经网络触发恢复。

## 接入运行时

```js
import { createUpdater, recoverLocal } from '@uni/gateway-packages/update'

// 管理端启动时，在打开业务库和注册路由前处理上次异常退出。
recoverLocal(root)
const updater = createUpdater({ manager, root, prepare, probe, switch: switchRoute, rollback, stopCandidate })
await updater.update(plan, { confirm: plan.id, signal })
```

1. `plan` 必须来自相同管理器，且至少有一个安装或更新项。检查内容空间及可选的 `reserveBytes` 后才下载、核验并写入备用目录。空间不足或未确认时不暂停服务。
2. 在安装清单库保存中断恢复记录，阻止另一更新覆盖它。各回调接收 `{ plan, slots, previous }`。每个候选槽提供包 ID 和独立目录，`previous` 为切换前的包清单。由可信管理端选择可执行入口。
3. `prepare` 等待在途工作结束并返回 `{ drained: true }`，或安全暂停并返回 `{ paused: true }`。涉及迁移时还须释放工作区数据库连接。候选服务的数据和日志放在版本目录之外。
4. `probe` 启动候选并逐项探测，只有返回 `{ ready: true, capabilities: true }` 才可激活。管理器重新校验文件、切换清单，再调用 `switch` 切换路由。回调失败须抛出异常。
5. 异常时先调用可选的 `stopCandidate` 释放资源。恢复器校验旧版、恢复数据库与清单，再调用 `rollback` 恢复路由。若旧版文件已变化，禁止启动，保留恢复记录供本机修复。成功切换保留上一版本。异常候选和中断副本可能继续占用空间。

## 工作区数据库

单次迁移支持一个本地 SQLite 主库，迁移方式由可信本机代码提供。使用 `planMigration({ database, from, to, irreversible, impact, apply })`，核对 `PRAGMA user_version`，向用户展示格式变化、影响和可逆性。确认后给 `update` 另传 `migration` 与 `confirmMigration: migration.id`。缺少独立确认时保留原库。同步 `apply(db)` 仅负责变更表和数据，事务与版本号由更新器处理。

在已停写的工作区，更新器检查 WAL、完整性和源版本。原库保存到管理目录的 `recovery/<plan.id>/before.sqlite`。失败时先保留 `interrupted-*.sqlite`，核实备份摘要和当前文件未变后再恢复。新建的记录留在中断副本中，需核对后合并。迁移不覆盖外部附件目录，多库和活动写入者不在此接口范围内。

## 独立恢复入口

将 `src/recover.mjs` 与 Node 24 运行时独立于版本目录交付。即使两个后端都不存在，也能在本机离线运行。只从管理员已配置的私有安装目录读取既有清单，禁止将未经验证的目录传给启动器。

```sh
node recover.mjs "$GATEWAY_PACKAGE_ROOT"
node recover.mjs "$GATEWAY_PACKAGE_ROOT" --start
```

第一条只恢复中断状态，第二条还会校验已登记的唯一 Gateway 运行时并启动其固定入口 `bin/unigateway.mjs`。恢复时核对上次安装清单中的文件名与摘要。仍在运行的更新进程不会被打断。启动器依赖本机受保护的安装清单，无法修复安装清单和备份同时损坏的情况。

在包目录运行 `node --test test/*.test.mjs`。Node 24.14.1 上 11 项安装测试和 10 项更新测试通过。故障包含预留空间不足、停机未完成、就绪或能力失败、路由切换异常、并发更新及启动器恢复。子进程在清单切换后退出，测试移走候选目录，校验旧版本后重新启动合成 Gateway。合成 SQLite 数据逐项对照修订、草稿、制品和回执，回退时保留一条新增草稿。真实后端的启停与就绪探测由服务管理器负责。
