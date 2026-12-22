# `security` 安全测试组验收指南（#120）

对应实现议题 [#120](https://github.com/Phenol1145/Union/issues/120)（母题 [#114](https://github.com/Phenol1145/Union/issues/114)、独立复验口径 [#117](https://github.com/Phenol1145/Union/issues/117)）。本套件仅使用隔离临时目录（`mkdtempSync`）、合成数据与临时 Ed25519 测试密钥，绝不访问真实用户配置、个人库、系统钥匙串或生产凭据，也绝不把安全组结果与性能组（`#119`）混报。

## 1. 交付文件与归属边界

- `scripts/ci/security/run-security.mjs`：可独立运行的安全探针执行器与 CLI（输出带 `reportSha256` 摘要的结构化 JSON 与 Markdown 报告）。
- `scripts/ci/security/security.test.mjs`：`node --test` 确定性安全测试套件（零 `t.skip()`，兼容 `scripts/ci/run-group.mjs`）。
- `docs/guide/ci-security.md`：本说明文档。

> 并行协作隔离：`scripts/ci/groups.json`、`.github/workflows/ci-groups.yml` 与 `scripts/ci/select-groups.test.mjs` 将在 `#119` 与 `#120` 合并后的串行 CI 集成提交中统一登记启用 `security` 分组。

## 2. 六大安全探针覆盖矩阵（正例 + 负例）

| 探针 ID | 风险等级 | 真实模块 / 契约对象 | 核心正例与负例校验 |
| --- | --- | --- | --- |
| `session-isolation` | `critical` | `@uni/gateway-console` (`startConsole`)、`@uni/unigateway` (`createGateway`, `serveGateway`)、`@uni/platform-contracts` (`validateChannelIsolation`)、`@uni/gateway-client` (`createGatewaySessionBridge`) | 单次消费 `#nonce` 换取浏览器令牌及重放 `401`、短 TTL `#nonce` 与浏览器会话过期 `401`、`/session/revoke` 撤权阻断、浏览器调 `LOCAL_CLI_ONLY` 动作返回 `403 LOCAL_CLI_ONLY`、`callerSurface` 伪造 `403`、业务令牌调 `/manage`/`/import` 返回 `403`、管理密钥调 `/rpc` 返回 `401`、工作区切换使旧 `ScopedGatewaySession` 失效并拒绝跨工作区 RPC |
| `unauthorized-exec-net-path` | `critical` | `@uni/view-sdk` (`RestrictedViewBridge`, `validateConfinedAssetPath`)、`@uni/uniflowengine` (`createFlowPlugin`, `javascriptFlow`, `createNetworkPlugin`)、`@uni/uniengine` (`LabService`)、`@uni/platform-contracts` (`validatePlatformPath`, `validateInstallPath`) | `RestrictedViewBridge` 拦截 `process.exec`/`shell.exec`/`node.fs`/`crossView.*` 与跨视图/路径穿越字段；`flow.runCell` 隔离 Worker 拒绝 `fetch()`、`node:fs` 与 `process.exit(1)` 且零落库写回；`LabService.execPtc`/`notebooks.executeCell` 拒绝本地旁路；`createNetworkPlugin` 拒绝未批准源、`..` 遍历、密钥查询参数与跨工作区上下文；`validatePlatformPath`/`validateInstallPath` 拦截 `..`、保留设备名、大小写碰撞、系统目录、`.vscode/extensions`、个人 Vault、符号链接与非属主目录 |
| `credential-permissions` | `high` | `daemon.mjs` (`statePaths`, `readPrivateDiscovery`)、`release-key.mjs` (`createPublisher`, `readPublisher`)、`uiInstall.mjs` (`installUi`)、`platformMatrix.ts` (`validatePermissionAssertion`)、`state-migration.mjs` (`MockCredentialService`) | POSIX 下校验 `console.json`/`console.pid`/`console.lock`/`publisher.pem`/`ui/state.json` 为 `0o600`、目录为 `0o700`，并在篡改为 `0o644` 或符号链接时拒绝读取；校验 Windows ACL 契约并拒绝将 POSIX mode 误用于 Windows（`NOT_APPLICABLE_ASSERTION`）；校验 `MockCredentialService` 启动零钥匙串探测（`startupProbeCount === 0`）、`probeSystemKeychain('startup')` 抛 `ISOLATION_VIOLATION`、跨身份拒绝、无明文导出及拒签不阻塞兄弟模块 |
| `secret-redaction` | `critical` | `GatewaySessionBridge`、`SessionBridgeError`、`startConsole` (`/health`, `status.read`)、`run-group.mjs` (`sanitizeText`)、`run-security.mjs` (`redactSecurityText`, `assertNoCanaryLeaks`) | 注入合成金丝雀标记（`sk-test-canary-...`、`tok_mgmt_canary_...`、`ghp_canaryTestToken...`、`Bearer ...`、`/Users/canary-user/...`、`/home/canary-user/...`、`C:\Users\canary-user\...`），核验 Webview 快照、诊断日志、导出件、错误对象、管理端 `/health`/`status` 及最终生成的 CI 安全报告 JSON / Markdown 中均**零回显**；内置负向自检证明漏脱敏样本会被 `CANARY_LEAK_DETECTED` 立即阻断 |
| `supply-chain-verification` | `critical` | `@uni/gateway-packages` (`createPackageManager`, `planRollback`, `beginUpdate`, `recoverLocal`)、`@uni/gateway-packages/ui` (`installUi`, `rollbackUi`, `verifySignedUiBundle`)、`@uni/view-sdk` (`verifySignedDynamicCatalog`, `authorizeDynamicPackage`) | 验证受信任 Ed25519 发布者密钥签名；拒绝未知发布者（`UNKNOWN_PUBLISHER`）、伪造签名（`BAD_SIGNATURE`）、版本内容篡改复用（`VERSION_REUSED`）、字节摘要不符（`DIGEST_MISMATCH`）与未批准降级/版本（`UNAPPROVED_VIEW`）；实测 `planRollback` 安全回退、`recoverLocal` 中断更新恢复 SQLite 快照及 `rollbackUi` 篡改隔离回退 |
| `workflow-ci-hygiene` | `critical` | `.github/workflows/*.yml`、`pnpm-lock.yaml`、`package.json`、`scripts/ci/*` | 扫描真实工作流确认顶层 `permissions: { contents: read }`、零写权限、零 `pull_request_target`、零发布凭据/发布命令、锁定 Action 主版本与 Node 24、`--frozen-lockfile --ignore-scripts`、每作业 `timeout-minutes`、无硬编码密钥或个人路径；用恶意合成工作流与超时/越权例外策略样本验证规则拦截有效 |

## 3. 风险分级阻断与例外治理策略

`run-security.mjs` 内置 `RISK_POLICY` 与 `validateSecurityExceptions(exceptions, now)`：

| 严重度 | 是否阻断合并 | 是否允许例外豁免 | 治理要求（有效条件） |
| --- | --- | --- | --- |
| `critical` | **是** | **否**（`UNEXEMPTABLE_RISK`） | 不可豁免，必须修复后复验 |
| `high` | **是** | **否**（`UNEXEMPTABLE_RISK`） | 不可豁免，必须修复后复验 |
| `medium` | **是**（无有效例外时） | 是（最长 `30` 天） | 必须提供 `id`、`findingCode`、`reason`（例外理由）、`owner`、`expiresAt`（不得过期且距今 `<= 30` 天）及 `reverifyTrigger`（复验触发条件）；过期触发 `EXPIRED_EXCEPTION` 并阻断 |
| `low` | 否（建议项） | 是 | 记录在审计报告中供持续加固 |

## 4. 本地复现与独立运行命令

```sh
# 1. 构建工作区包
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. 运行 node:test 安全测试套件（兼容 run-group.mjs）
node --test scripts/ci/security/security.test.mjs

# 3. 运行独立安全组报告生成器（输出 JSON 与 Markdown 摘要至临时目录）
node scripts/ci/security/run-security.mjs --out /tmp/sec-120 --json
```

## 5. 已知限制与回退方式

- **已知限制**：
  - 本机（`macOS arm64`）实测覆盖 POSIX `0o600`/`0o700` 文件权限与完整运行态探针；Windows NTFS ACL 规则当前通过 `@uni/platform-contracts` 的 `validatePermissionAssertion('windows-x64', ...)` 契约检验与平台不适用分类（`not_applicable`）防假绿机制核验，真实 Windows ACL 实机执行需在 `windows-latest` Runner 完成。
  - 为避免与 `#119` 产生并发编辑冲突，本交付暂未修改 `scripts/ci/groups.json`、`.github/workflows/ci-groups.yml` 与 `scripts/ci/select-groups.test.mjs`（将在串行 CI 集成步骤统一接入）。
- **回退方式**：
  - 本交付仅新增 `scripts/ci/security/{run-security.mjs,security.test.mjs}` 与 `docs/guide/ci-security.md`，未修改任何运行时包、工作流或锁文件；回退只需 `git revert <commit-sha>` 或删除上述文件。
