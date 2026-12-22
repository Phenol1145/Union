# `basic/core` 分组测试与引擎本体集成验收指南

对应实现议题 [#123](https://github.com/Phenol1145/Union/issues/123)（父级基本功能组 [#118](https://github.com/Phenol1145/Union/issues/118)、母题 [#114](https://github.com/Phenol1145/Union/issues/114)、独立复验口径 [#117](https://github.com/Phenol1145/Union/issues/117)）。本指南说明 `scripts/ci/checks/core-integration.test.mjs` 如何对 **UniGateway**、**UniDataEngine** 与 **UniFlowEngine** 执行分项真实跨端联调与负向核验，并与外部依赖（Lean 4 `v4.36.0` 与隔离 Docker Activepieces CE `0.95.0`）严格分层，杜绝“仅探测网关在线即标绿”或“跳过外部依赖却记为通过”的假绿。

## 三层证据隔离口径（严禁假绿）

| 证据层级 | 测试对象 | 前置条件 | 缺失或未启用时的处置 |
| --- | --- | --- | --- |
| **Tier 1 · 确定性核心集成（`deterministic-core`）** | UniGateway（CLI 保留名校验、无头守护进程、`--with-ui` 会话隔离、首装/探活/授权/撤销、篡改 `DIGEST_MISMATCH` 检测与签名修复）、UniDataEngine（Storage 索引去重/选区/幂等、`Abstract` 图与张量行列重排不变性、`@uni/type-kernel` 闭环策略拒绝、断网断源重开 `um`/`html`/`svg`）、UniFlowEngine（任务提交/幂等/冲突/取消、受控执行与隔离 Worker `runCell`、写回/丢回执后双宿主重启对账、触发器写失败零提交、Activepieces 一次性票据契约）及负向探测控制 | Node 24、已完成构建的工作区包（`packages/*`） | 必须全部通过；任一项失败立即退出并按组件定位 |
| **Tier 2 · 外部 Lean 4 工具链（`external-lean`）** | 通过 `createEngineHost` + `@uni/unidataengine/db` + `@uni/type-kernel` 真实启动 `leanprover/lean4:v4.36.0` 验证 `abstract.graph.verifyTorsion`（合法 `-4500` 写入 `verified: true` 与 `inputDigest`，越界 `18100` 返回 `OUT_OF_RANGE` 且保持 `verified: false`） | 本机 `PATH` 中的 `lean` 垫片及 `ELAN_HOME` 中的 `v4.36.0` 工具链 | 缺失或设置 `UNION_SKIP_LEAN=1` 时记录 `status: "skipped", passed: false` 及原因，**绝不标绿**；传入 `--require-external` 或 `UNION_REQUIRE_EXTERNAL=1` 时强制失败 |
| **Tier 3 · 外部隔离 Activepieces CE 容器（`external-activepieces-ce`）** | 在独立 Compose 网络与临时卷中执行 `node deploy/activepieces/flow-engine.mjs --transfer`，校验 Webhook `0.3.1` + HTTP `0.13.8` 触发 `ingest` / `produce` / 取消零写入 / 版本冲突 `rejected` / 丢失回执重启对账 / 断源离线 `.um` 重开 | 本机 Docker 守护进程、锁定的 `activepieces/activepieces:0.95.0@sha256:bd0e6e93...` 与 `node:24.14.1-bookworm-slim@sha256:b506e732...` 镜像，且显式设置 `UNION_RUN_ACTIVEPIECES=1` 或 `--require-external` | 因首次启动 PGLite 同步官方组件耗时约 4 分钟（超过 `run-group.mjs` 单项检查 120 秒超时），未显式开启或缺少 Docker/镜像时记录 `status: "skipped", passed: false` 及原因，**绝不标绿**；设置 `--require-external` / `UNION_REQUIRE_EXTERNAL=1` 时缺少环境直接报错 |

> **与 `scripts/ci/run-group.mjs` 的兼容机制**：
> - `run-group.mjs` 对所有 `kind: "node-test"` 检查强制要求 `testsSkipped === 0`。因此 `core-integration.test.mjs` 对缺失或未启用的外部环境不在 Node test runner 层调用 `t.skip(...)`，而是通过 `evidenceState.tiers.external*` 与 `[CORE_EVIDENCE]` 诊断行显式产出 `status: "skipped", passed: false`，既避免无外部工具的 CI 运行器因 `stats.testsSkipped > 0` 误报错，也保证报告中绝不将未执行的外部验证标为 `passed: true`。
> - 并行开发阶段（`#123` 与 `#124`），本议题不直接修改 `scripts/ci/groups.json` 与 `scripts/ci/run-group.mjs`；两项合并后由串行集成提交统一把 `core-integration.test.mjs` 登记到 `basic/core` 分组。

## 分组件正反例覆盖矩阵

| 组件 | 核心正例 | 关键负向校验（Negative Tests） |
| --- | --- | --- |
| **UniGateway**（`packages/platform-contracts`、`unigateway`、`gateway-console`、`gateway-packages`、`gateway-supervisor`） | `assertNoCliNameConflict`；无头后台守护进程启动、`/health` 脱敏校验、CLI 首装 `plan`/`apply`/`probe`、`client` `0600` 凭据与 `grant`/`revoke`；`--with-ui` 一次性 nonce 换取浏览器令牌及在线修复 | 占用 `uni`/`ue`/`unidataengine`/`uniengine` 报错 `CONFLICT`；错误 `planId` 拒绝 `apply`；业务令牌调 `/manage` 返回 `403`、管理密钥调 `/rpc` 返回 `401`；浏览器令牌调 `grants.issue` 返回 `403 LOCAL_CLI_ONLY`；篡改 `bin/entry.mjs` 检出 `DIGEST_MISMATCH` |
| **UniDataEngine**（`packages/uniengine`、`unidataset`、`unimap-engine`、`type-kernel`） | `storage.resources` 去重/检索/选区/幂等 `storeText` 及 DB 重开回执；`abstract.graph.ingest` + 张量行列重排后 `elementId` 不变；`Torsion@1` 构图与 `uses` 反向索引；断网断库离线 `openUnique` 重开 `um`/`html`/`svg` | 跨用户检索 `FORBIDDEN`；同 `idempotencyKey` 改内容 `CONFLICT`；未确认降级导出 `LOSS_NOT_CONFIRMED`；撤权导出 `EXPORT_DENIED`；`@uni/type-kernel` 拒绝额外 `axioms`/`imports`/`toolchain`（`POLICY_DENIED`）与非法 UTF-8 代理对（`INVALID_INPUT`） |
| **UniFlowEngine**（`packages/uniflowengine`、`deploy/activepieces`） | 经本地 HTTP `/rpc` 网关执行 `flow.submit` 幂等重投、`flow.cancel` 终态取消、`flow.run` 委托执行与 `traceId` 关联；`flow.runCell` 隔离 Worker 沙箱执行并回写；模拟丢回执后双宿主重启 `flow.reconcile` 对账；`createFlowTickets` 一次性路由票据核销 | 同 `operationId` 改 `inputRef` 报错 `CONFLICT`；`vscode` 越权调 `flow.run` 报错 `FORBIDDEN`；跨任务查询报错 `FORBIDDEN`；隔离 Worker 联网拒绝 `execution-error`；SQLite `ABORT` 触发器阻断写回后 `storage_resource_receipts` 零残留；未配置 `WebKernel` 返回 `POLICY_BLOCKED` |
| **外部探测负向控制** | 验证缺失探测与严格标志语义 | `UNION_SKIP_LEAN=1` / `UNION_SKIP_ACTIVEPIECES=1` 下 `buildExternalOutcome` 恒返回 `status: "skipped", passed: false`；`strict: true`（`--require-external`）下缺失环境立即抛错失败 |

## 本地复现与运行命令

```sh
# 1. 安装依赖并构建工作区包
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. 运行 core-integration.test.mjs 并输出结构化 SHA-256 证据文件（本机存在 Lean v4.36.0 时自动运行 Tier 2）
UNION_CORE_EVIDENCE_OUT=/tmp/core-123/evidence.json \
  node --test scripts/ci/checks/core-integration.test.mjs

# 3. 模拟无外部二进制的 CI 环境（Tier 2 / Tier 3 均显式标 skipped 且 passed=false）
UNION_SKIP_LEAN=1 UNION_SKIP_ACTIVEPIECES=1 \
  UNION_CORE_EVIDENCE_OUT=/tmp/core-123/skipped.json \
  node --test scripts/ci/checks/core-integration.test.mjs

# 4. 严格要求全部外部依赖真实运行（含真实 Docker Activepieces CE 0.95.0 双向交接；缺失任一环境直接失败）
UNION_CORE_EVIDENCE_OUT=/tmp/core-123/full-external.json \
  node scripts/ci/checks/core-integration.test.mjs --require-external

# 5. 运行当前已注册的 basic/core CI 分组入口（13 项基础检查 + 防假绿报告摘要）
node scripts/ci/run-group.mjs --group basic/core --out /tmp/core-123
```

### 环境变量控制项

| 变量 / 参数 | 说明 | 默认值 |
| --- | --- | --- |
| `UNION_CORE_EVIDENCE_OUT` | 将包含 `components`、`tiers` 与 `evidenceSha256` 的 JSON 证据写入指定路径 | 不写文件，仅打印 `[CORE_EVIDENCE]` 诊断摘要 |
| `UNION_RUN_ACTIVEPIECES` | 设为 `1` 时在测试中真实启动隔离 Docker Activepieces CE `0.95.0` 容器演练 | 未设置（探测 Docker 与镜像状态后标为 `skipped, passed: false`） |
| `UNION_REQUIRE_EXTERNAL` / `--require-external` | 强制要求 Lean 4 `v4.36.0` 与 Activepieces CE 均真实执行通过，缺失或跳过即失败 | 未设置 |
| `UNION_SKIP_LEAN` / `UNION_SKIP_ACTIVEPIECES` | 显式模拟外部环境缺失（仍记为 `status: "skipped", passed: false`） | 未设置 |

## 已知限制与回退方式

- **已知限制**：
  - GitHub Actions 托管运行器（`ubuntu-latest`、`macos-latest`、`windows-latest`）默认未预装 `leanprover/lean4:v4.36.0` 与 `activepieces/activepieces:0.95.0` 镜像；且 Activepieces CE 首次启动在 PGLite 中同步官方组件需约 3–4 分钟并访问公网组件源，超出 `run-group.mjs` 的 120 秒单项超时，因此在标准 CI 分组运行中默认记为 `skipped (passed: false)`，需在具备 Docker 与锁定镜像的环境通过 `--require-external` 或 `node deploy/activepieces/flow-engine.mjs --transfer` 独立复验。
  - Windows 平台（`windows-x64`）上 `groups.json` 中 5 项既有 POSIX 专属检查继续显式标注 `not_applicable`（见 `docs/guide/ci-groups.md`）。
  - 本次交付保持 `scripts/ci/groups.json` 未改，待 `#123` 与 `#124` 并行合并后在串行 CI 集成提交中统一登记。
- **回退方式**：
  - 本次改动仅新增 `scripts/ci/checks/core-integration.test.mjs` 与 `docs/guide/ci-basic-core.md`，未修改任何运行时代码、锁文件或现有测试；回退只需 `git revert <commit-sha>` 或删除上述两文件。
