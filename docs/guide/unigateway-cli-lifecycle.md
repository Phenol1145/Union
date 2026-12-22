# UniGateway 非交互生命周期与脚本化 CLI 指南

本文档说明 Union 2.1 中 `@uni/gateway-console` CLI（**#106** / `OPEN-7.c`，验收单 **#101**，依赖 **#104** 与 **#105**）的完整命令体系、非交互确认模型、确定性退出码、安全边界与可复现验证方式。

---

## 1. 命令归属与 `#104` 保留命令保护

- UniGateway CLI 主入口为 `packages/gateway-console/bin/console.mjs`（工作区 `unigateway-console`，便携发行包装 `./unigateway`）。
- 严格遵守 `@uni/platform-contracts`（#104）冻结的 **`RESERVED_DATA_ENGINE_COMMANDS = ['uni', 'ue', 'unidataengine', 'uniengine']`**：
  - `packages/gateway-console/package.json` 仅声明 `unigateway-console`，不抢占任何 UniDataEngine 保留命令；
  - `console.mjs` 启动时通过 `assertNoCliNameConflict` 校验调用名，若被符号链接或别名冒用为 `uni`/`ue`/`unidataengine`/`uniengine`（大小写不敏感）将立即以 `CONFLICT`（退出码 `4`）拒绝执行；
  - 管理状态目录固定隔离在 `UNI_CONSOLE_STATE_DIR`（默认 `~/.union/console`），绝不改写 `~/.union/active-server.json`。

---

## 2. 完整生命周期命令与非交互约定

所有运营命令默认输出结构化 JSON 到 `stdout`，诊断与错误以结构化 JSON 输出到 `stderr`；显式传入 `--json` 时，`help`、`version`、`quickstart`、`serve` 等全部命令均严格输出纯 JSON 到 `stdout`。非交互环境（无 TTY 或传入 `--non-interactive` / `--json`）**绝不阻塞等待标准输入**。

### 2.1 引导、版本与服务控制

| 命令 | 用途 | 关键参数 / 非交互行为 |
| --- | --- | --- |
| `help [CMD]` / `--help` / `-h` | 显示帮助、命令集、环境变量、退出码与保留命令说明 | `--json` 返回机器可读清单；未知子命令返回 `UNKNOWN_COMMAND`（退出码 `2`） |
| `version` / `--version` / `-v` | 输出 CLI 版本、Management API 版本、Node 版本与平台 | `--json` 返回结构化版本载荷 |
| `quickstart` | 首次启动无头守护进程并按 profile 安装与探活引擎 | `--profile knowledge\|research\|automation`、`--config FILE`、`--bundle FILE`、`--yes`（非交互必须）、`--no`/`--cancel`（退出码 `6`）、`--dry-run`、`--with-ui` |
| `serve` | 运行管理服务（默认 `mode: 'headless'`） | `--daemon`/`-d`、`--with-ui [--open]`、`--ui-dir DIR`、`--config FILE`、`--port N`、`--rpc-port N` |
| `start [ID]` / `stop [ID]` / `restart [ID]` | 无参控制本机管理守护进程；传 `<ID>` 时控制单个受管引擎 | `start --foreground` 前台运行；同状态根重复启动返回 `ALREADY_RUNNING`（退出码 `4`） |

### 2.2 状态、能力与诊断

| 命令 | 用途 | 说明 |
| --- | --- | --- |
| `status` | 读取守护进程状态、已安装组件、引擎、路由、授权与可选 UI 状态 | 附带 `optionalUi: { installed, uiVersion?, installHint? }` |
| `health` | 探测本机 `/health` 端点 | 未运行时返回 `status: 'stopped', running: false` |
| `capabilities` / `engines` / `packages` / `routes` / `grants` | 分别查询协议能力、引擎列表、包目录、业务路由与授权摘要 | 授权摘要绝不含令牌明文 |
| `probe [ID]` | 不带参数时全量探测全部引擎与远端，带 `<ID>` 时探测指定目标 | 全量探测明确区分 `serviceOnline`（服务在线）、`enginesReady`（引擎就绪）、`requiredCapabilitiesMissing` 与 `optionalCapabilitiesMissing`（如 `lean` 缺失或管理 UI 未安装）；`--strict` 在能力降级时返回退出码 `12` |

### 2.3 包管理、计划确认与恢复

| 命令 | 用途 | 非交互安全与确认机制 |
| --- | --- | --- |
| `import FILE` | 导入并验签离线发行包 | 校验发布者 Ed25519 签名与 SHA-256，失败返回退出码 `10` |
| `refresh` | 从受信任的 HTTPS / 回环 `source` 刷新目录 | 不可达或校验失败返回 `SOURCE_FAILED`（退出码 `12`），不影响已安装引擎 |
| `plan <mode> ID[@VER]...` | 生成变更计划并写入 `0600` 本地计划账本 (`cli-plans.json`) | 支持 `install` / `update` / `upgrade` / `repair` / `rollback` / `remove`，返回 `id`、`planDigest`、`expiresAt`（可配 `--ttl S` / `--ttl-ms MS`） |
| `apply PLAN_ID` | 核验实例绑定、摘要、有效期与防重放后应用计划 | 支持 `--plan-digest SHA256`、`--cancel`/`--no`；过期报 `PLAN_EXPIRED`（`7`）、重放/摘要错报 `PLAN_CONFLICT`（`7`）、错 ID 报 `CONFIRMATION_REQUIRED`（`6`） |
| `repair [ID...]` / `upgrade [ID...]` / `rollback ID` / `remove ID...` | 一站式预览并确认修复、升级、回退与移除 | 非交互模式下必须显式传入 `--yes` 才执行变更；`--dry-run` 仅预览，`--cancel`/`--no` 或缺 `--yes` 返回退出码 `6` 且零变更；`remove` 保留 `<stateDir>/data/<id>` |

### 2.4 远端、授权、业务凭据与审计

| 命令 | 用途 | 安全约束 |
| --- | --- | --- |
| `connect REMOTE` / `disconnect REMOTE` | 挂载 / 卸载预配置远端网关 | 断开远端不影响本机已运行引擎 |
| `grant` / `revoke` | 签发与撤销业务授权（支持 JSON 或 `--operation`/`--permissions`/`--user`/`--workspace`/`--task`） | 拒绝 `local-admin` 提权（`FORBIDDEN`, `5`）；`revoke --all` 需 `--yes` |
| `client JSON --output FILE` | 签发受限业务会话凭据文件 | 强制 `0600` 权限、拒绝符号链接（`10`）、**默认禁止静默覆盖已存在文件**（`FILE_EXISTS`, `11`，仅 `--force` 允许原子覆盖），`stdout` 不含 `token` |
| `logs [--output FILE]` | 读取或导出脱敏审计日志 | `--output` 使用 `0600` 且拒绝静默覆盖；不含凭据密钥、业务令牌或 `#nonce` 启动链接 |
| `trace [--scope JSON]` | 按完整 `(userId, workspaceId, taskId[, traceId])` 核查近期调用链 | 仅限本机 CLI；TTY 或空标准输入立即返回 `INVALID_REQUEST`（`2`），不挂起 |
| `link` | 签发一次性管理 UI 启动链接 | 无头模式下返回 `UI_NOT_ATTACHED`（`8`）并附带恢复说明 |

---

## 3. 确定性退出码规范

| 退出码 | 常量 | 典型错误码 |
| --- | --- | --- |
| `0` | `OK` | 执行成功 |
| `1` | `INTERNAL` | 未归类内部异常 |
| `2` | `USAGE` | `INVALID_REQUEST`、`UNKNOWN_COMMAND`、`INVALID_PARAMS`、`INVALID_SOURCE`、参数/JSON 语法错误 |
| `3` | `NOT_RUNNING` | `NOT_RUNNING`、`UNREACHABLE` |
| `4` | `CONFLICT` | `ALREADY_RUNNING`、`CONFLICT`、`BUSY`、`INSTANCE_MISMATCH`、`PINNED` |
| `5` | `UNAUTHORIZED` | `UNAUTHORIZED`、`FORBIDDEN`、`LOCAL_CLI_ONLY`、`BUSINESS_RPC_FORBIDDEN`、`SCOPE_VIOLATION` |
| `6` | `CANCELLED` | `CANCELLED`、`CONFIRMATION_REQUIRED`、`NON_INTERACTIVE_ABORT` |
| `7` | `PLAN_ERROR` | `PLAN_EXPIRED`、`STALE_PLAN`、`PLAN_INVALID`、`PLAN_CONFLICT`、`NO_CHANGES` |
| `8` | `UI_MISSING` | `UI_NOT_ATTACHED`、`UI_ASSETS_MISSING` |
| `9` | `NOT_FOUND` | `NOT_FOUND`、`NOT_INSTALLED`、`NO_PREVIOUS` |
| `10` | `SECURITY` | `DIGEST_MISMATCH`、`BAD_SIGNATURE`、`UNKNOWN_PUBLISHER`、`INVALID_RELEASE`、`UNSAFE_STATE`、`UNSAFE_PATH`、`UNEXPECTED_CONTENT`、`VERSION_REUSED`、`INVALID_STATE` |
| `11` | `FILE_EXISTS` | `FILE_EXISTS`、`EEXIST`（拒绝静默覆盖已存在凭据/日志导出文件） |
| `12` | `DEGRADED` | `DEGRADED`、`CAPABILITY_FAILED`、`TIMEOUT`、`READY_TIMEOUT`、`START_FAILED`、`PROBE_FAILED`、`SOURCE_FAILED`、`ENOSPC`、`EADDRINUSE` |

`stderr` 错误 JSON 格式固定为：
```json
{"error":"UI_ASSETS_MISSING","exitCode":8,"message":"...","recovery":"..."}
```
诊断文本自动脱敏 `Bearer` 令牌、`#nonce` 片段与敏感 JSON 字段。

---

## 4. 缺失可选管理 UI 时的行为

当独立打包或精简部署未包含 `public/` 或 `dist-ui/` 时：
1. 无头 CLI 与双引擎全部生命周期命令（`quickstart`、`import`、`refresh`、`plan`、`apply`、`start`/`stop`/`restart`、`probe`、`grant`/`revoke`、`client`、`logs`、`trace`、`repair`、`upgrade`、`rollback`、`remove`）**完全可用**；
2. `help --json` 与 `status` 明确报告 `optionalUi.installed: false` 与安装指引（`installHint`）；
3. 显式请求 `--with-ui`、`--open` 或 `link` 时立即以退出码 `8`（`UI_ASSETS_MISSING` / `UI_NOT_ATTACHED`）失败并在 `stderr` 给出可操作说明（改用无头模式或安装可选管理 UI 包到 `dist-ui/` / `public/`）。

---

## 5. 可复现验证命令与已知边界

```sh
pnpm --filter @uni/platform-contracts --filter @uni/gateway-packages --filter @uni/gateway-supervisor --filter @uni/unigateway run build
npm --prefix packages/gateway-console run build
node --test packages/gateway-console/test/cli-lifecycle.test.mjs
npm --prefix packages/gateway-console test
```

- **已知边界**：
  - 本地验证环境为 `macOS arm64`（`Node v24.14.1`）；Windows x64 ACL 与 Linux x64 无桌面跨端实测分别归属 `#143` / `#144`；
  - 可选 UI 安装卸载后端动作 (`ui.install` / `ui.remove`) 由 `#108` 承接，CLI 与浏览器联测由 `#109` 承接。
- **回退方式**：
  - 执行 `git revert <commit-sha>` 恢复 `packages/gateway-console/bin/console.mjs` 并删除新增测试与文档；
  - 运行 `npm --prefix packages/gateway-console test` 确认既有 16 项基线全部通过；如需清理测试期间在临时 `stateDir` 生成的 `cli-plans.json`，直接删除对应临时目录即可，不影响 `~/.union/active-server.json` 或业务数据目录。
