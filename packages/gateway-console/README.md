# UniGateway 本机管理台与 CLI

管理台运行在本机回环地址，浏览器与 CLI 使用同一套计划、授权、故障和日志接口。管理服务与公开业务网关分别监听。源代码环境使用 Node 24、pnpm 与现代浏览器，Chromium、Python Playwright 只用于浏览器复验。打包发行时可内置 Node 与工作区依赖，首次安装无须 VS Code 或已运行的后端。

## 启动与首次安装

```sh
pnpm --filter @uni/gateway-console... run build
node packages/gateway-console/bin/console.mjs serve --config /absolute/path/config.json --state-dir /absolute/path/control
```

打开标准输出中的 `url`，两分钟内可使用一次。需要新链接时在同一状态目录运行 `link`。按知识管理、科研计算或自动化选择组件，也可导入已签名的离线包或使用预配置远端。确认前检查版本、依赖、所需空间和操作权限。确认后启动所选引擎。选择可选前端只将其存入受管目录，不改动 VS Code、默认工作区或现有 Vault。

在另一个终端使用相同的 `--state-dir`，也可设置 `UNI_CONSOLE_STATE_DIR`。以下示例假设已安装 CLI。每次 `plan` 的结果都有独立的 `id`，确认时使用对应的 `apply`。新的计划会替换未确认的旧计划。

```sh
unigateway-console status
unigateway-console import ./offline.json
unigateway-console plan install unidataengine@1.0.0 uniflowengine
unigateway-console apply PLAN_ID
unigateway-console stop uniflowengine
unigateway-console start uniflowengine
unigateway-console probe unidataengine
unigateway-console plan update unidataengine
unigateway-console plan rollback unidataengine
unigateway-console plan repair unidataengine
unigateway-console plan remove uniflowengine
unigateway-console connect lab
unigateway-console disconnect lab
unigateway-console logs --output ./events.json
```

可用 `refresh` 同步管理员配置的发行源。按当前 `status.routes` 中的操作和权限执行 `grant '{"id":"g1","operationId":"...","permissions":["read"],"userId":"...","workspaceId":"..."}'`，使用 `revoke g1` 撤回。界面和 CLI 新增授权仅在当前进程内有效。卸载会撤销相关授权，停止服务保留授权。日志仅导出白名单字段，文件不会覆盖已有路径。

## 受信部署配置

- `keys` 按发布者 ID 配置 Ed25519 公钥 PEM。`offline` 可用相对配置文件的离线包路径。`source` 为可选固定 HTTPS 发行源。旧版回退会重新核验保留的文件，无须重新联网。修复需要对应版本的可信发行包。
- `engines` 为后端部署列表。每项声明 `id`、独立批准的 `approved` 操作清单数组、可选 `capabilityMap`、`autoStart` 与 `options`。运行时包 ID 和宿主须为 `unidataengine` 或 `uniflowengine`，入口固定为 `bin/entry.mjs`，遵循[受管进程接口](../gateway-supervisor/README.md)。传入的 `options.dataRoot` 固定为状态目录下的 `data/<id>`，卸载后保留。此版本仅热切换已批准的业务声明，声明变化须更新独立批准配置。
- `profiles` 可将 `knowledge`、`research`、`automation` 映射到组件 ID 数组。可选 `delegations` 和 `grants` 由部署层交给 UniGateway。
- `remote` 每项包含 `id`、`url`、`token`、`caller` 和 `approved`。只允许 HTTPS 或回环地址。配置的 `caller` 必须与远端凭据所属用户、工作区、任务一致，本机仍需明确授权。断开只移除该连接提供的操作。管理端向已认证的本机适配器提供 `startConsole(...).connect(caller)`，公开 RPC 不颁发凭据。
- 本机配置、凭据与安装目录应受当前用户保护。CLI 凭据保存在私有 `console.json`。不要转发登录链接或公开管理端口。过期链接在本机通过 `link` 重新取得。管理台启动会恢复中断的更新，启动引擎前核验受管文件。独立恢复流程见[更新文档](../gateway-packages/UPDATE.md)。

## 复验

```sh
node --test packages/gateway-console/test/*.test.mjs packages/gateway-packages/test/rollback.test.mjs
python3 packages/gateway-console/test/browser.py
```

上述测试在隔离的临时目录使用合成签名包和本机回环端口，测试受管代码篡改、远端退出、权限、日志和版本恢复。浏览器测试另需安装 Python Playwright 与 Chromium。

## 本机按任务核查

仅持有本机私有 CLI 凭据的管理者可以运行 `unigateway-console trace < scope.json`。标准输入为下列格式的 JSON，可另加 `traceId` 限定业务追踪号。查询文件也应保存在本机受限目录中。普通管理网页、业务 RPC、日志下载均不能查询关联记录。

```json
{"userId":"pilot","workspaceId":"trial","taskId":"demo"}
```

每个进入提供者的调用在完成时同步更新 `<stateDir>/trace/recent.json`，最多保留最近 256 条有完整身份和任务的记录。每条包含时间、网关为此次调用链随机分配的 chainId、批准的 operationId、状态码、加盐的身份组合摘要和业务追踪号摘要。每次顶层重试有独立的 chainId。委托和上级共享同一 chainId。查询只返回匹配记录的前四项，不返回摘要。没有匹配记录可能意味着未执行、缺少任务范围、条件不符或已超出保留窗口。

目录和文件在 POSIX 系统分别采用 0700、0600。身份摘要可能被持有文件的人通过猜测已知标识核对，应像私有配置一样保护。追踪文件不保存明文身份、原始追踪号、URL、密钥、请求参数、正文、输出或个人路径。无法写入时业务结果仍然有效，管理者核查会收到 TRACE_UNAVAILABLE，应先检查本机状态目录后再重启。该文件仅用于近期诊断，无防篡改保证。正式业务回执和工作流状态仍由各自服务保存。

```sh
node --test packages/gateway-console/test/trace.test.mjs packages/unigateway/test/router.test.mjs
node --test scripts/platform/workflow-plugins.test.mjs
```

第一组检查重启、保留上限、本机权限和撤权。第二组核对真实回环网络查询与执行端的关联，以及代码格读取、执行和结果写入的同一调用链。

## 将 VS Code 动态包管理交给 UniGateway

使用带内置 Node 的可信完整发行包。在固定安装目录的 `payload` 下先运行 `./unigateway link-vscode --dry-run`，确认后运行 `./unigateway link-vscode --yes`。CLI 校验本包清单，记录当前用户的运行时和包管理程序摘要。移动或更新后需重新绑定。运行 `./unigateway unlink-vscode --yes` 可解除绑定，已装插件与数据保留。具体兼容范围见[单宿主动态视图](../../docs/guide/single-host-dynamic-views.md)。
