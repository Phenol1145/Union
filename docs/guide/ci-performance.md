# `performance` 分组测试与可比基线/趋势回归门禁指南

对应实现议题 [#119](https://github.com/Phenol1145/Union/issues/119)（母题 [#114](https://github.com/Phenol1145/Union/issues/114)，独立复验口径 [#117](https://github.com/Phenol1145/Union/issues/117)）。本指南说明 `scripts/ci/perf/run-perf.mjs`、`scripts/ci/perf/baselines.json` 与 `scripts/ci/perf/perf.test.mjs` 如何对核心引擎、网关、工作流、独立工作台与单宿主按需加载执行可复现性能采样，并在严格同平台隔离下完成趋势记录、约定阈值与复跑判定以及回退告警验证。

## 核心原则（严禁跨平台混比与无声定线）

1. **按 OS / 架构严格隔离基线（禁止跨端直接比较）**：
   - `baselines.json` 按平台键（`macos-arm64`、`linux-x64`、`windows-x64`）与 `arch` 分开存储。
   - 不同操作系统或芯片架构（例如用 `linux-x64` 基线对比 `macos-arm64` 实测数据）会被 `compareWithBaseline()` 立即拦截并抛出 `BASELINE_OS_MISMATCH`。
2. **缺少可比基线先建立趋势、标注 `unjudged`**：
   - 当某平台尚未在原生运行器上建立可比基线（`status: "unestablished"`）时，`run-perf.mjs` 仍完整采集并输出结构化指标、分位数、波动率与 `reportSha256`，将比对结论明确标为 **`verdict: "unjudged"`**（绝不将未比对结果伪装为通过或跨平台套用数字）。
   - 仅当传入 `--require-baseline` 时，未建立基线的平台才以非零退出。
3. **拒绝随意定线或无声更新基线**：
   - 默认运行**只读** `baselines.json`，绝不在跑测过程中静默回写或覆盖基线。
   - 仅当显式同时传入 `--update-baseline --confirm-baseline-update` 时才更新当前平台的实测基线与硬件画像元数据。
4. **基于实测约定阈值与复跑规则**：
   - 指标比较同时校验**相对回归百分比**（`maxRegressionPct`）与**最小绝对差值下限**（`minAbsoluteDelta`），避免亚毫秒级微抖动误报。
   - 首次触发阈值告警时，按 `rerunPolicy`（默认 `maxRerunsOnBreach: 1`、`aggregation: "median"`）自动复跑对应场景并取中位数复核：若复跑恢复至阈值内则记为 `flaky_recovered`；若复核仍超阈值，则确认为 `REGRESSION_DETECTED`（`verdict: "failed"`、`passed: false`）并以退出码 `1` 失败。

## 5 项基准场景与采集口径

每项场景均在独立临时目录（`os.tmpdir()`）使用合成配置、临时测试 Ed25519 密钥与合成工作区运行，不读取用户目录、个人 Vault 或系统钥匙串；全部指标记录预热次数（`warmup`）、固定样本量（`samples`）、并发度（`concurrency`）、冷/热启动区分、分位数（`p50` / `p95` / `p99`）、均值/标准差/方差/变异系数（`mean` / `stddev` / `variance` / `cv`）以及进程 `rss` / `heapUsed` 内存增量。

| 场景 ID | 覆盖对象 | 冷 / 热启动与固定样本口径 | 核心输出指标 |
| --- | --- | --- | --- |
| `unigateway-startup` | UniGateway 后台守护进程与双引擎就绪 | 冷启动（全新 `stateDir` 合成双引擎配置）至 `/health` 200 校验 + 双引擎安装就绪；热重启 3 次（`warmStartRuns: 3`）；并发 `/health` 探活（`warmup: 5`, `samples: 20`, `concurrency: 4`） | `coldStartMs`、`warmStartMs`、`dualEngineReadyMs`、`healthP95Ms`、`rssDeltaBytes` |
| `unidataengine-throughput` | UniDataEngine（`storage.resources`、`abstract.graph`、`abstract.tensor`、Unique 离线重开） | 预热 5 次；顺序写入 `storeText` + `abstract.graph.compose`（`writeSamples: 25`）；并发查询 `search` + `followCell`（`querySamples: 30`, `concurrency: 4`）；关库后离线 `openUnique` 重开（10 次） | `writeP95Ms`、`writeThroughputOpsPerSec`、`queryP95Ms`、`queryThroughputOpsPerSec`、`reopenP95Ms`、`rssDeltaBytes` |
| `uniflowengine-throughput` | UniFlowEngine（`flow.submit` / `flow.status` / `flow.run` 经本地网关 RPC） | 预热 4 次；并发 `flow.submit`（`samples: 24`, `concurrency: 4`）；并发 `flow.status` 轮询（`samples: 24`, `concurrency: 4`）；受控 `flow.run` 执行（8 次） | `submitP95Ms`、`submitThroughputOpsPerSec`、`pollP95Ms`、`pollThroughputOpsPerSec`、`runP95Ms`、`rssDeltaBytes` |
| `workbench-startup` | Union 独立工作台（`apps/unimap-desktop` 适配器宿主与可选静态 `dist/` 首屏渲染） | 通过 `esbuild` 打包 `desktop/adapters/sdkHostBridge.ts` 测量冷启动注册 18 项业务入口 + 首视图打开及 10 次热启动（`warmup: 2`, `samples: 10`）；当存在 `apps/unimap-desktop/dist/index.html` 且本机有 Playwright Chromium 时追加无头浏览器冷启动/首屏渲染/热刷新实测，否则显式标记 `browserRender.status = "skipped"` | `coldAdapterBootMs`、`warmAdapterBootP95Ms`、`rssDeltaBytes`（有浏览器时追加 `browserColdBootMs`、`browserFirstViewRenderMs`） |
| `single-host-lazy-load` | 单宿主清单合成、按需激活、文档重开与重复启停内存增量 | `buildUnionManifest --check`（5 次）；`createFrontendServices` + `@uni/subplugin-sdk` 注册 18 模块并断言初始 0 急切加载；前 8 模块冷激活、`warm` 停用再激活（10 次）、文档/草稿重开（10 次）、4 模块连续启停 20 轮内存增量与监听器零残留校验 | `manifestCheckP95Ms`、`coldActivationP95Ms`、`warmActivationP95Ms`、`docReopenP95Ms`、`toggleCycleP95Ms`、`toggleHeapDeltaBytes`、`rssDeltaBytes` |

## 本地复现与测试命令

```sh
# 1. 构建工作区包（#119 性能测试前置条件）
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build

# 2. 运行完整的性能测试组单测（含实测报告、SHA-256、趋势对比、受控变慢负例、跨 OS 拒绝与无声更新拒绝）
node --test scripts/ci/perf/perf.test.mjs

# 3. 单独运行性能基准套件并输出结构化 JSON 与 Markdown 趋势差异报告
node scripts/ci/perf/run-perf.mjs \
  --out /tmp/perf-119/report.json \
  --markdown-out /tmp/perf-119/summary.md

# 4. 注入受控变慢样例（验证回退告警必然以非零退出并标出 REGRESSION_DETECTED）
node scripts/ci/perf/run-perf.mjs \
  --scenarios unidataengine-throughput \
  --inject-slowdown unidataengine-throughput.queryP95Ms=500 \
  --out /tmp/perf-119/slow-report.json

# 5. 验证跨 OS 基线对比拒绝（在 macos-arm64 上强行指定 linux-x64 基线 -> 退出非零并报 BASELINE_OS_MISMATCH）
node scripts/ci/perf/run-perf.mjs \
  --scenarios single-host-lazy-load \
  --baseline-platform linux-x64
```

### CLI 参数说明（`scripts/ci/perf/run-perf.mjs`）

| 参数 | 说明 | 默认值 |
| --- | --- | --- |
| `--out <path>` | 输出含完整指标、分位数、趋势 diff 与 `reportSha256` 的 JSON 报告 | 不写文件 |
| `--markdown-out <path>` | 输出可读的 Markdown 趋势对比表 | 不写文件 |
| `--baseline <path>` | 指定基线 JSON 文件路径 | `scripts/ci/perf/baselines.json` |
| `--baseline-platform <id>` | 指定对比的目标基线平台键（与当前宿主不符时立即报错 `BASELINE_OS_MISMATCH`） | 当前宿主平台 |
| `--scenarios <list>` | 逗号分隔场景子集（默认全部 5 项） | 全部 5 项 |
| `--inject-slowdown <s.m=ms>` | 对指定场景指标注入合成延迟（用于负向回退告警复验） | 不注入 |
| `--require-baseline` | 当当前平台基线为 `unestablished` 时以非零码退出 | 不开启（输出 `verdict: "unjudged"`） |
| `--no-rerun` | 禁用阈值触发后的自动复跑机制 | 开启复跑（`maxRerunsOnBreach: 1`） |
| `--skip-browser` | 跳过 `apps/unimap-desktop/dist/` Playwright 浏览器首屏采样 | 自动探测（无 `dist/` 或 Playwright 时标 `skipped`） |
| `--update-baseline --confirm-baseline-update` | 显式确认后将当前平台实测均值/P95 写入 `baselines.json` | 禁止无声更新 |

## 已知限制与回退方式

- **跨平台基线覆盖范围**：
  - 当前 `baselines.json` 仅包含本机实测建立的 `macos-arm64` 基线；`linux-x64`（`ubuntu-latest`）与 `windows-x64`（`windows-latest`）在未取得对应原生 GitHub Actions / 实机采集结果前显式标为 `status: "unestablished"`，首次在对应平台运行时先建立结构化趋势并输出 `verdict: "unjudged"`，严禁将 macOS 绝对值套用至 Linux/Windows。
  - `workbench-startup` 中的真实浏览器首屏渲染采样依赖预构建的 `apps/unimap-desktop/dist/` 与 Python Playwright Chromium；未构建 `dist/` 或无浏览器环境的运行器仅运行确定性适配器冷/热启动压测并显式将 `browserRender` 标为 `skipped`。
- **并行交付边界**：
  - 按 `#119` 与 `#120` 并行开发隔离约定，本次提交仅新增 `scripts/ci/perf/{run-perf.mjs,perf.test.mjs,baselines.json}` 与 `docs/guide/ci-performance.md`，不修改 `scripts/ci/groups.json`、`.github/workflows/ci-groups.yml` 或 `scripts/ci/select-groups.test.mjs`（将在 `#119` 与 `#120` 合并后的串行 CI 集成提交中统一登记）。
- **回退方式**：
  - 执行 `git revert <commit-sha>` 或删除 `scripts/ci/perf/` 与 `docs/guide/ci-performance.md` 即可完整回退，不影响任何运行时包或基础测试分组。
