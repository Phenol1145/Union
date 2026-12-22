# Union 2.1 候选提交报告汇总、错误注入与完整候选验证指南

对应议题 [#122](https://github.com/Phenol1145/Union/issues/122)（母题 [#114](https://github.com/Phenol1145/Union/issues/114)，独立复验口径 [#117](https://github.com/Phenol1145/Union/issues/117)，前置依赖 [#119](https://github.com/Phenol1145/Union/issues/119)、[#120](https://github.com/Phenol1145/Union/issues/120)、[#145](https://github.com/Phenol1145/Union/issues/145)）。本文档说明 `scripts/ci/run-group.mjs`、`scripts/ci/summarize.mjs`、`scripts/ci/candidate-gate.mjs` 如何对同一候选提交（`commitSha`）下的全部 CI 分组、复跑记录与三类强制真实验收证据进行可审计汇总、防假绿校验与错误注入回归。

> **严格解耦发布动作**：报告汇总与门禁校验固定输出 `canPublishRelease: false`、`autoPublishBlocked: true`，仅执行只读核验与证据归档，绝不触发任何打 Tag、GitHub Release 或 npm/vsce 发布动作。

---

## 1. 分组报告与汇总元数据契约

每份由 `scripts/ci/run-group.mjs` 产出的 `report-<groupSlug>-<platform>.json` 以及由 `scripts/ci/summarize.mjs` / `scripts/ci/candidate-gate.mjs` 产出的汇总报告均强制包含：

| 字段 | 含义 |
| --- | --- |
| `commitSha` | 目标候选提交的 40 位 SHA；与 `--sha` 不符立即触发 `SHA_MISMATCH` |
| `artifactDigests` | 候选产物（`groupsManifest`、`pnpmLock`、`v2Inventory`、`dist-ui`、`unimap-desktop/dist`、`union.union-2.1.0.vsix`、`SHA256SUMS`）及子证据/性能/安全报告的 SHA-256 摘要映射 |
| `group` / `platform` / `arch` / `runner` | 明确绑定分组键、目标平台、CPU 架构及运行载体（如 `local:macos-latest` 或 GitHub Runner） |
| `runCount` / `checksTotal` / `testsTotal` | 执行轮次数（显式复跑后累加 `runCount`）、检查项总数与测试用例总数 |
| `failedTests` / `skippedTests` / `durationMs` | 失败数、跳过数与耗时（毫秒） |
| `logUrl` | CI 运行日志 URL（GitHub Actions 自动注入 `actions/runs/<run_id>`，本地生成脱敏的 `local://ci-run/...`） |
| `failingChecks` | 逐项失败定位列表（含精确 `checkId`、`step`/`kind`、`status` 与脱敏诊断片段） |
| `reportSha256` / `summarySha256` | 规范化 JSON 内容的 SHA-256 摘要，防止事后手工篡改计数或状态 |

---

## 2. 预期矩阵与实跑状态

`summarize.mjs` 与 `candidate-gate.mjs` 将预期矩阵（`4` 分组 × `3` 平台 = `12` 个单元，加外部运行态 Tier 与必需证据域）逐格比对，并显式区分以下状态计数（`statusCounts`）：

| 状态 | 含义 | 是否计作通过 |
| --- | --- | --- |
| `passed` | 已实跑且全部检查项、子用例、摘要与证据校验通过 | **是** |
| `failed` | 执行失败、部分子检查失败、摘要篡改、SHA/平台/架构不符或重复报告 | **否** |
| `unjudged` | 缺少可比性能基线，仅记录趋势 | **否** |
| `not_run` | 本地宿主机无对应原生运行器（如本地 macOS 缺 `linux-x64` / `windows-x64` 原生 Runner）或报告缺失 | **否** |
| `cancelled` | 作业或子检查被取消（`jobStatus === 'cancelled'` 或 `testsCancelled > 0`） | **否** |
| `missing_env` | 缺少外部服务、浏览器、可执行文件或必需许可文件（如未提供 `UNION_NODE_LICENSE`、缺少 `Activepieces CE` 运行标志） | **否** |
| `not_applicable` | 仅限 `groups.json` 明确声明平台受限的 POSIX 检查在 `windows-x64` 上的合法排除（对必需检查标 `not_applicable` 会直接判定 `FAILED`） | **否** |

---

## 3. 错误注入门禁覆盖（7+ 类故障与 3 类强制证据）

`scripts/ci/candidate-gate.test.mjs` 对以下故障模式逐一执行真实错误注入并断言非零退出与精确违例码（`verdict: "failed"`）：

### 3.1 报告与调度故障注入

1. **空报告（`EMPTY_REPORT`）**：注入 `{}` 或 `checksTotal: 0` / `testsTotal: 0`（即使顶层伪造 `status: "passed"` 与合法摘要）。
2. **错误提交 SHA（`SHA_MISMATCH`）**：主报告或复跑报告的 `commitSha` 与 `--sha` 不一致。
3. **平台 / 架构混用与伪造（`PLATFORM_FILENAME_MISMATCH`、`ARCH_MISMATCH`、`PLATFORM_SPOOFING`、`UNSUPPORTED_PLATFORM_SPOOFING`）**：文件名平台与载荷不符、`macos-arm64` 报告声称 `arch: "x64"`、或以 Apple Silicon 结果冒充 `macos-x64` / `linux-x64`。
4. **重复作业与重复检查 ID（`DUPLICATE_REPORT`、`DUPLICATE_CHECK_ID`）**：同一 `(group, platform)` 出现多份报告文件，或单份报告内出现重复 `check.id` / 跨 `checks` 与 `notApplicable` 重名。
5. **部分子检查失败（`SUBCHECK_FAILED`）**：顶层 `status: "passed"`、`passed: true`、`exitCode: 0`，但子项 `checks[]` 中某项（如 `core-integration`）`status: "failed"` 或 `testsFailed > 0`，门禁必须判失败并定位至具体 `checkId`。
6. **跳过检查 / 缺环境 / 必需检查误标 `not_applicable`（`CHECK_SKIPPED`、`MISSING_ENV`、`REQUIRED_CHECK_NOT_APPLICABLE`、`MISSING_REQUIRED_CHECK`）**：包括 `testsSkipped > 0`、子项 `status: "missing_env"`，或将当前平台必需检查移入 `notApplicable`。
7. **取消作业（`JOB_CANCELLED`、`CHECK_CANCELLED`）**：GitHub Actions 作业状态或报告/子检查出现 `cancelled`。

### 3.2 三类强制真实验收证据门禁（`verifyRequiredEvidence`）

任一必需证据缺失、被跳过未通过（`skipped` / `missing_env` / `not_run`）或哈希篡改，候选门禁总结论均强制为 **`FAILED`**：

1. **真实视图（`realViews`）**：
   - `headlessBrowser`：`plugins-evidence-<platform>.json` 中 Playwright `workflow-plugins.browser.py`（12/12 沙箱独立视图挂载/销毁零泄漏）通过且 `evidenceSha256` 完整；
   - `workbenchBuildAndSmoke`：`apps/unimap-desktop/dist/index.html` 与 JS 产物构建及冒烟通过。
2. **旧版 `v2.0.0` 基线夹具（`legacyV2Fixtures`）**：
   - `v2Inventory`：`scripts/platform/single-host/v2-inventory.json` 对照 `eb591d9d827809bdcde2fe52616fee65a1194c87` 实提校验 `deltas === 0` 且 `payloadSha256` 一致；
   - `upgradeRehearsal`：`scripts/platform/upgrade-rehearsal/upgrade-rehearsal.test.mjs` 可逆升级/回退演练通过。
3. **运行时与许可声明（`runtimeAndLicenseNotices`）**：
   - `thirdPartyNotices`：`LICENSE`、`THIRD_PARTY_NOTICES.md`、`THIRD_PARTY_NOTICES/*` 与 `packages/pi-agent/THIRD_PARTY_NOTICES/typebox-LICENSE` 完整且带摘要；
   - `noticesTxt`：`scripts/platform/vsix/test_pack.py`（校验 `notices/DEPENDENCIES.txt` 与传递依赖许可）；
   - `sha256Sums`：`vscode-union/dist/SHA256SUMS` 逐文件 SHA-256 核对通过；
   - `packageReleaseTest` / `checkDownloadPy`：若在严格旧版便携包模式下运行 `scripts/platform/package-release.test.mjs` 与 `scripts/platform/check-download.py`，缺失 `UNION_NODE_LICENSE` 时记录 `missing_env`，因 Union 2.1 拆包将 UI 从 `public/` 迁移至独立 `dist-ui/` 而导致旧版 `package-release.test.mjs` `--with-ui` 报 `UI_ASSETS_MISSING` 或 `check-download.py` 未针对旧版单包 ZIP 运行时均如实标为 `failed` / `not_run`，**绝不伪造通过**（Union 2.1 拆包校验与三包许可由 `scripts/platform/split-packages/verify-split.mjs` 与 `scripts/platform/targets/matrix-runner.mjs` 承接）。

---

## 4. 本地复现与完整候选验证命令

```sh
# 1. 在构建好的候选检出中运行，使用 Node 24、pnpm 11.23.0、Python 3.12
# 和已安装的 Playwright 1.63.0 Chromium。每次使用新的临时目录。
set -e
out=$(mktemp -d)
export UNION_PERF_BASELINE_SHA=53c641341259bf9667e75bc7ac3297b9bbf53066
export UNION_PERF_BASELINE_ROOT="$out/baseline"
export UNION_PERF_REQUIRE_BROWSER=1
git clone --local --no-checkout . "$UNION_PERF_BASELINE_ROOT"
git -C "$UNION_PERF_BASELINE_ROOT" checkout --detach "$UNION_PERF_BASELINE_SHA"
(
  cd "$UNION_PERF_BASELINE_ROOT"
  pnpm install --frozen-lockfile --ignore-scripts
  pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build
  pnpm --filter @uni/unimap-desktop build
  git diff --quiet HEAD --
)
node scripts/ci/run-group.mjs --group basic/core --out "$out/canonical"
node scripts/ci/run-group.mjs --group basic/plugins --out "$out/canonical"

# 2. 将首轮报告写入同一目录，各次复跑单独保存。
node scripts/ci/run-group.mjs --group performance --out "$out/canonical"
node scripts/ci/run-group.mjs --group performance --out "$out/perf-run-2"
node scripts/ci/run-group.mjs --group security --out "$out/canonical"
node scripts/ci/run-group.mjs --group security --out "$out/sec-run-2"

# 3. 汇总 macOS arm64 全四组主报告并校验
node scripts/ci/select-groups.mjs --event workflow_dispatch --mode manual --group all --platform macos-arm64 --out "$out/plan-macos.json"
node scripts/ci/select-groups.mjs --event workflow_dispatch --mode candidate --group all --platform all --out "$out/plan-full.json"
node scripts/ci/summarize.mjs --plan "$out/plan-macos.json" --reports-dir "$out/canonical" --manifest scripts/ci/groups.json --strict-candidate --out "$out/summary-macos.json" --markdown-out "$out/summary-macos.md"

# 4. 运行候选门禁汇总（含复跑聚合、全矩阵对比与真实证据采集）
node scripts/ci/candidate-gate.mjs \
  --plan "$out/plan-macos.json" \
  --full-plan "$out/plan-full.json" \
  --reports-dir "$out/canonical" \
  --rerun-dir "$out/perf-run-2" \
  --rerun-dir "$out/sec-run-2" \
  --collect-live-evidence \
  --local-report-only \
  --out "$out/candidate-summary.json" \
  --markdown-out "$out/candidate-summary.md"

# 5. --local-report-only 允许已执行范围通过时返回零。仍须核对 fullMatrixReady，
# 缺少另外两个平台时为 false。正式验收须去掉该参数并使用完整矩阵与所有平台的报告。
node --test scripts/ci/select-groups.test.mjs scripts/ci/candidate-gate.test.mjs
node --test scripts/platform/package-release.test.mjs
python3 -B -m py_compile scripts/platform/check-download.py
```

---

## 5. 已知限制与回退方式

- **本地宿主机限制**：本地仅具备 `macos-arm64` 硬件；预期矩阵中的 `linux-x64` 与 `windows-x64` 单元在本地汇总中诚实标为 `not_run`，需在 GitHub Actions（[`.github/workflows/ci-groups.yml`](../../.github/workflows/ci-groups.yml) / [Actions](https://github.com/Phenol1145/Union/actions/workflows/ci-groups.yml)）由 `ubuntu-latest` 与 `windows-latest` Runner 补齐原生执行证据。
- **旧版 v2.0.0 单体包校验边界**：`scripts/platform/package-release.test.mjs` 与 `scripts/platform/check-download.py` 针对 `v2.0.0` 携带 `public/` UI 的便携压缩包；在 2.1 拆包架构下未提供 `UNION_NODE_LICENSE` 时 `package-release.test.mjs` 跳过便携包用例（`missing_env`），提供 `UNION_NODE_LICENSE` 时因 `gateway-console` 要求签名 `dist-ui` manifest 报 `UI_ASSETS_MISSING`。门禁如实记录该状态而非假绿。
- **回退方式**：所有改动均隔离在 `scripts/ci/`、`.github/workflows/ci-groups.yml` 与 `docs/guide/ci-candidate-acceptance.md`；执行 `git revert <commit-sha>` 即可完整回退，不影响任何核心引擎、网关或插件运行。
