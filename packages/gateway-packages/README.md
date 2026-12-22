# UniGateway 本机包管理

[GW2 #48](https://github.com/Phenol1145/Union/issues/48) 使用 Node 24 标准库与 `@uni/platform-contracts`。安装器可以独立导入运行时、内核、插件、前端和资源。它不启动后端，不执行安装脚本，不向业务插件注册 RPC。管理端应先验证本机管理权限，独占管理目录的写权限，并把目录放在 Vault、个人配置和草稿目录之外。

## 在本机管理端调用

以下函数接收由宿主配置的绝对目录、可信发布者公钥和确认回调。在线模式提供固定发行源，离线模式传入发行包的字节。计划的 `changes` 逐包列出发布者、宿主、类型、旧版、新版、依赖和操作权限。另有受影响组件 `affected` 和暂存内容总字节数 `bytes`，后者不含文件系统开销。显示权限不会自动授予权限。

```js
import { createPackageManager } from '@uni/gateway-packages'

async function install({ root, source, publicKey, offlineBytes, confirm }) {
  const manager = createPackageManager({ root, source, keys: { union: publicKey } })
  try {
    const catalog = await manager.catalog(offlineBytes)
    const plan = manager.plan(catalog, [{ id: 'data', version: '1.0.0' }])
    if (!await confirm(plan)) return
    const result = await manager.apply(plan, { confirm: plan.id })
    return { installed: manager.list(), retained: result.retained }
  } finally {
    manager.close()
  }
}
```

- `plan` 支持一次选多个包。省略版本时按目录中的新版本优先求解。依赖优先复用已装版本，支持精确版本和 `^` 范围。默认平台为 `process.platform + '-' + process.arch`。解析最多处理 512 个组件和 10000 次搜索，超过限制时报告 `RESOLUTION_LIMIT`。
- `pin(id, version)` 固定当前版本，`pin(id, null)` 解除。修复传 `{ id, repair: true }`，须提供原版的可信发行内容。目录内同一包版本只能出现一次。已安装版本禁止换文件。
- `planRemove([id])` 返回需要单独确认的卸载计划。仍被依赖或已固定的包不能单独移除。卸载只清理受管目录内路径、摘要都匹配的文件。修改过的文件、链接及额外内容会保留，返回值 `retained` 列出未完全清理的组件。
- 分步更新依次调用 `await download(plan, { confirm: plan.id, signal })`、`verify(downloaded)`、`stage(verified)`。管理端可在 `candidate.slots` 检查候选路径，再调用 `activate(candidate)` 或 `discard(candidate)`。各阶段句柄仅在原实例有效。计划确认后若安装清单或固定版本发生变化，应重新规划。
- 每个版本写入独立目录，激活时重新核对文件，SQLite 事务原子切换整批清单。上一版位置可从 `list()` 的 `previous` 读取。异常中断可能留下未激活目录，重开时只认安装清单。运行中的服务切换、数据库迁移和自修复由 [GW4 #55](https://github.com/Phenol1145/Union/issues/55) 负责。

## 发行格式

在线源使用 HTTPS，仅允许对回环地址 `127.0.0.1` 或 `[::1]` 使用 HTTP。安装器拒绝重定向、URL 凭据和查询串。源目录下的 `catalog.json` 是 `{ publisher, payload, signature }`。发布者由本机预置的 Ed25519 公钥标识。签名为对原始 `payload` 字符串 UTF-8 字节所作的 Ed25519 签名，以标准 Base64 编码。验签通过后解析字符串中的 JSON。

- `payload` 的结构为 `{ version: 1, packages: [{ manifest, files }] }`。清单遵循平台契约，每个文件含 `path`、`size`、小写 SHA-256 十六进制 `sha256`，以及可选布尔值 `executable`。在线文件按 `files/<sha256>` 提供原始字节。
- 文件名使用相对路径，每段仅允许英文字母、数字、点、下划线、连字符、加号和 @。禁止目录越界、Windows 设备名、尾点和大小写碰撞。总路径长度上限 240。在线目录上限 4 MiB，单次安装的原始文件合计上限 256 MiB。当前实现先将选定内容放入内存，再做摘要核验与暂存。
- 离线包是 UTF-8 JSON `{ catalog, files }`。其中 `catalog` 与在线目录相同，`files` 按摘要索引 Base64 文件内容。缺失文件直接失败，不回退到网络。密钥和测试发行包的生成方式见 [fixtures.mjs](test/fixtures.mjs)，测试私钥仅在内存中存在。

## 复验

在已安装锁定依赖的仓库根目录运行。在线测试只监听本机回环地址，使用临时端口和临时包目录。

```sh
pnpm --filter @uni/platform-contracts build
node --test packages/gateway-packages/test/install.test.mjs
```

Node 24.14.1 上 11 项通过。覆盖在线与离线首装、损坏签名及摘要、缺失文件、断流、取消、依赖与平台冲突、候选被替换、陈旧计划、离线修复、误删防护和共享依赖。测试发行物为合成文件，正式后端启动由独立服务测试验收。
