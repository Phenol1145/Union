# UniGateway 唯一首发下载物与独立可选包格式（Split Packaging · `#135`）

本文档定义 Union 2.1（`#100` / `#135`）的拆分交付格式：从同一个候选提交 SHA（`candidateSha`）确定性构建并签名 3 个彼此独立、可单独校验与提取的交付物，让每个平台只需先下载 `unigateway-cli`，再按需选装可选管理界面与独立工作台。

---

## 1. 交付物矩阵与归属边界

| 交付物名称 | 包标识 (`id`) | 类型 (`kind`) | 首发必装 | 核心内容 | 独立兼容性范围 | 严禁越界边界 |
| --- | --- | --- | --- | --- | --- | --- |
| `unigateway-cli` | `unigateway.cli` | `cli-gateway` | **是**（唯一首发下载物） | 无头 CLI (`bin/console.mjs`)、守护进程、Supervisor Worker (`bin/worker.mjs`)、恢复入口 (`bin/recover.mjs`)、首次引导契约 (`quickstart`)、离线签名双引擎包 (`offline.json`: `unidataengine` + `uniflowengine`) | `management-api >=1 <2`、`business-rpc >=1 <2`、宿主 `>=2.1.0 <3.0.0` | **零完整 UI / 工作台资产**（不含 `dist-ui/`、`public/`、`apps/unimap-desktop/dist/`、`UniGateway.command` 或 `frontend` 视图）；不占用 `uni`/`ue`/`unidataengine`/`uniengine` |
| `unigateway-ui` | `unigateway.management-ui` | `management-ui` | 否（按需后装） | `packages/gateway-console/dist-ui/` 纯静态管理前端与 `manifest.json`、可独立导出的 `signed-ui-bundle.json`、`LICENSE`、`THIRD_PARTY_NOTICES.md` | `management-api >=1 <2` (`supportedVersions: [1]`)、宿主 `>=2.1.0 <3.0.0` | 仅与本机管理通道通信；不得包含业务工作台 (`union.workbench`) 资产，也不得绕过 CLI 独占高危动作 |
| `union-workbench` | `union.workbench` | `workbench-ui` | 否（按需选装） | `apps/unimap-desktop/dist/` 独立工作台生产产物、`workbench-manifest.json`、OneLook MIT `LICENSE` 与 `THIRD_PARTY_NOTICES.md` | `business-rpc >=1 <2` (`@uni/gateway-client`)、双引擎 `>=2.0.0 <3.0.0`、宿主 `>=2.1.0 <3.0.0` | 仅限业务权限 (`['read', 'write']`, `forbidsManagementPrivileges: true`)；严禁内嵌 `unigateway.management-ui`、`console.json` 或 `management-admin` |

---

## 2. 签名、清单与确定性归档格式

每个拆分包输出目录（`<out-dir>/<artifact>/`）及对应的确定性 `.tar.gz` 归档均包含：

- `split-manifest.json`：声明 `schemaVersion: 1`、`artifactName`、`id`、`kind`、`version`、`candidateSha`（40 位 Git 提交 SHA）、`publisher`、`platforms`、`compat`、`ownership`、`thirdPartyNotices`、`files[]`（相对路径、字节数、64 位小写 `sha256`、`executable`）及 `bundleDigest`。
- `split-manifest.sig.json`：使用受信发布者 Ed25519 私钥对 `split-manifest.json` 原始字节签发的信封（含 `algorithm: 'ed25519'`、`publisher`、`keyId`、`manifestSha256`、`payload`、`signature`）。
- `SHA256SUMS`：覆盖除自身外全部目录文件的逐文件 SHA-256 清单。
- `payload/`：严格受限于清单与 `SHA256SUMS` 的实际交付目录（`unigateway-ui/payload/` 可直接传入 `unigateway ui install <dir>/payload --yes`）。

顶层发布索引 `split-release.json`、`split-release.sig.json` 与 `SHA256SUMS` 将 3 个归档的 `archiveSha256`、`bundleDigest` 与同一个 `candidateSha` 绑定签名。打包脚本采用纯 Node 确定性 USTAR `.tar.gz` 写入器（固定 `mtime=0`、`uid/gid=0`、规范化 gzip OS 字节），相同 `candidateSha` 与签名密钥重复构建产出的 `.tar.gz` SHA-256 完全一致；解包器拒绝符号链接、硬链接、PAX 扩展、路径穿越（`..`）、大小写冲突与 Windows 保留设备名。

---

## 3. 构建、校验与测试命令

在已构建工作区包与独立工作台的前提下运行（使用临时目录，不触碰个人配置或真实密钥）：

```sh
# 1. 构建工作区包与独立工作台前端产物
pnpm --filter './packages/*' --filter '!@uni/operation-entries' -r run build
pnpm --filter @uni/unimap-desktop build
node packages/gateway-console/ui-src/build.mjs --check

# 2. 从当前 HEAD 生成 3 个签名拆分包与归档
node scripts/platform/split-packages/pack-split.mjs --out-dir /tmp/union-split-out --json

# 3. 校验发布索引、全部 Ed25519 签名、SHA-256 摘要、零 UI 边界并独立解包核验
node scripts/platform/split-packages/verify-split.mjs --release-dir /tmp/union-split-out --extract-dir /tmp/union-split-extract --json

# 4. 运行正反例自动化测试（含无 UI 离线双引擎实装、UI 后装/卸载、篡改/伪造/不兼容/缺声明/CLI 泄漏反例）
node --test scripts/platform/split-packages/split-packages.test.mjs
```

---

## 4. 校验失败码约定

`verify-split.mjs` 对正反例均使用稳定的机器可读错误码（`SplitPackageError.code`）：

- `DIGEST_MISMATCH`：文件字节数、逐文件 SHA-256、`bundleDigest`、归档 SHA-256 或签名清单与磁盘内容不一致。
- `BAD_SIGNATURE` / `UNKNOWN_PUBLISHER`：Ed25519 验签失败或发布者不在受信公钥列表内。
- `UNSUPPORTED_API_VERSION` / `INCOMPATIBLE_HOST_VERSION` / `INCOMPATIBLE_PLATFORM`：管理接口版本、业务 RPC 版本、宿主版本或目标平台不兼容。
- `MISSING_NOTICES`：缺少 `LICENSE`、`THIRD_PARTY_NOTICES.md`、`licenses/Dependencies.txt` 或工作台缺失 OneLook MIT 署名。
- `UI_ASSET_LEAK_IN_CLI`：`unigateway-cli` 内出现 `dist-ui/`、`public/`、`apps/unimap-desktop/dist/`、前端视图包或 UI/Workbench 内容摘要/特征标记。
- `OWNERSHIP_VIOLATION` / `CONFLICT` / `UNSAFE_PATH`：越权声明管理权限、抢占 UniDataEngine 保留命令（`uni`/`ue`/`unidataengine`/`uniengine`）或归档存在路径穿越/符号链接。

---

## 5. 已知限制与回退方式

- **已知限制**：
  - 默认测试构建不包含 `runtime/node`（依赖宿主 Node.js 24+ 或 `UNI_NODE_BIN`），随附 Node 24 二进制需显式传入 `--include-runtime` 与 `UNION_NODE_LICENSE`；macOS/Windows/Linux 平台原生安装器细节由 `#142`–`#144` 覆盖，4 种组合的 2.0.0 全量升级矩阵由 `#136` 与 `#137` 实测。
  - 当前 `split-packages` 测试未写入 `scripts/ci/groups.json`（遵循共享 CI 清单序列化集成规范）。
- **回退方式**：
  - 新增文件全部位于 `scripts/platform/split-packages/` 与 `docs/guide/split-packaging.md`，未修改 `scripts/platform/package-release.mjs`、`packages/gateway-console/`、`apps/unimap-desktop/` 或 `pnpm-lock.yaml`。执行 `git revert <commit-sha>` 即可完整回退。
