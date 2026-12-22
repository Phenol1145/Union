# Union 2.0.0 · 安装、兼容与发布验收

[下载 v2.0.0](https://github.com/Phenol1145/Union/releases/tag/v2.0.0) · [首次运行](../../scripts/platform/START-HERE.md) · [扩展安装说明](../../scripts/platform/vsix/INSTALL.md) · [总议题](https://github.com/Phenol1145/Union/issues/1)

## 选哪个下载包

| 文件 | 用途 |
| --- | --- |
| UniGateway-2.0.0-macos-arm64.zip | 在 Apple 芯片 Mac 上启动本机管理台。自带 Node 24.14.1、两个可分别安装的引擎和两个可选视图。无需预装 VS Code 或开发工具 |
| Union-VSIX-2.0.0.zip | 按需安装 18 个功能扩展和 1 个聚合包。每个扩展保留原有 ID。下载本机管理台不会自动安装这些扩展 |
| SHA256SUMS | 两份 ZIP 的 SHA-256 清单。把三个文件放在同一目录运行 `shasum -a 256 -c SHA256SUMS` |

解压管理台后，在目录内运行 `./unigateway serve --open` 或双击 `UniGateway.command`。选“科研计算”可同时启动两个引擎。菜单提供软件包、服务与健康、路由、权限、日志、更新和远端连接。管理地址限本机使用。只安装后端时不会向客户端授予数据权限。

![首次安装和可选前端](./images/union-2-install.png)

管理台使用独立状态目录。建议先在副本上验证旧工作区，用 `UNI_CONSOLE_STATE_DIR` 指定专用位置。下载包内的组件使用签名目录验证。macOS 启动目录没有 Apple Developer ID 签名或公证，系统可能限制运行。此次未发布 Windows、Linux 和 Intel Mac 二进制包，也没有替换用户日常 VS Code。

## 各层怎样配合

- [UniGateway](../../packages/gateway-console/README.md) 处理安装、启停、授权、健康检查和转发。[受管进程](../../packages/gateway-supervisor/README.md)与业务调用分离，管理端与业务 RPC 使用不同端口。管理地址不能用作扩展的 serverUrl。
- [UniDataEngine](engine-identity.md) 持有本地资源索引、版本化的图和张量、类型检查与独立制品。Storage 管理可检索的资源和快照。Abstract 管理选定内容的类型、指针、关系与顺序。Unique 交付离开源库仍能使用的文件。摄入和生产的选择、版本与损失规则见[三种形态](three-forms.md)。
- [UniFlowEngine](../../packages/uniflowengine/README.md) 处理业务联网、执行、长任务和重试。它按委托读取选区并请求写回。停掉执行端后仍能查本地资料和已提交的代码格结果。重启后先按操作号对账，特别是状态为 unknown 的写入。
- 两个引擎各自持有 Cordis 上下文。每一项业务操作按授权提供[独立视图、工作流和 UniMCP 入口](../../packages/operation-entries/README.md)。导航和选区等界面动作留在前端。

![Lean 工具链缺失时两个引擎的健康检查](./images/union-2-health.png)

**本机包的默认范围**包括快照检索、图与张量引用、选区和 .um 双向交接，以及 `local` 工作区的单格 JavaScript 试验表 `book`。安装面板会将视图文件放进受管目录，需用视图宿主挂载。管理台和原 VS Code 的兼容服务分别部署。没有把现有插件全部默认切换到新地址。原 VS Code 的编辑、草稿和工作区操作仍需相应的兼容服务。

**按需配置的能力**包括 [Lean 4.36.0](type-kernel.md)、[工作台插件](workflow-platform.md)、[身份、技能和模型](../../packages/agent-operations/README.md)、[Activepieces 社区版](../../deploy/activepieces/transfer.md) 和 [PDF、DOCX 等制品](unique-cells.md)。它们可以独立部署。发行包默认不携带远端凭据、模型账户、云端更新源或 Activepieces 镜像。联网提供者为空时不注册网络路由。Lean 缺失时只有相应校验受限。静态制品中的公式可能需要明确接受以 LaTeX 原文交付。

## 首次授权与撤销

本机管理者可在界面按操作授权。以下示例在已启动 UniDataEngine 后，为单个任务发放本地搜索权限，生成有效期一小时的私有连接文件，然后撤销。请把连接文件存放在受保护的目录。令牌不会出现在命令输出中。

```sh
./unigateway status
./unigateway grant '{"id":"trial-search","operationId":"storage.resources.search","userId":"local","workspaceId":"local","taskId":"trial","permissions":["read"]}'
./unigateway client '{"entry":"vscode","userId":"local","workspaceId":"local","taskId":"trial"}' --output ./trial-session.json
./unigateway revoke trial-search
```

查看[调用和事件协议](../../packages/unigateway/README.md)与[实际双向调用示例](../../scripts/platform/installed-scenarios.mjs)。工作会话须单独授权。直接访问委托专用的执行或写回操作会被拒绝。任务历史由对应服务持久化，管理员可按调用者、工作区、任务查询最近 256 条关联。导出的普通日志不含明文身份、凭据、源码或正文。

## 18 项功能扩展与聚合包

对照基线 [6e747ee](https://github.com/Phenol1145/Union/commit/6e747ee29338a608371e8521404b27ef6719c003)，下表每项新版本均为 2.0.0。表中的“另装”表示不在聚合包的成员中。原命令、三种入口、权限、宿主限制与逐项回退详见[十二个工作台视图](workflow-platform.md)、[两项双向视图](../../deploy/activepieces/transfer.md)和[四项身份及智能体操作](../../packages/agent-operations/README.md)。

| 扩展 ID | 旧版 | 分发 | 本次验收及归属 |
| --- | --- | --- | --- |
| union.unimap | 0.6.8 | 成员 | Unique 引用代码和 KaTeX 单元格。真实编辑器关闭重开后检查语言、正文和公式 |
| union.unistorage | 0.6.8 | 成员 | Storage 索引与 Abstract 表格。读写、行列变更、固定与实时引用，检查单装和双装 |
| union.unidata | 0.3.2 | 另装 | 本地结构化查询和导入。与 UniStorage 同时打开查询入口 |
| union.unidit | 0.5.2 | 成员 | 字段绑定与修订校验，核对类型和选区 |
| union.unikeys | 0.4.2 | 成员 | 焦点内导航。界面专用，不生成执行工具 |
| union.unisearch | 0.3.3 | 成员 | 执行端查询和采集。断开后从数据端重查已保存网页 |
| union.unipapers | 1.3.3 | 成员 | 选定摘录和批注。附件批注按键授权读取，网关缺失时不直连 |
| union.unianki | 0.5.2 | 成员 | 以同一摘录生成卡片并回查来源 |
| union.unioffice | 0.4.0 | 成员 | 导出选区 CSV，原入口核对工作表和公式保存 |
| union.unidesign | 0.1.4 | 成员 | 画板保存、重开和 SVG 独立解析 |
| union.unichem | 0.1.0 | 另装 | 样品几何测量、边界原子去重和越界反馈 |
| union.unilab | 0.2.4 | 成员 | 固定修订 JS 代码格在 QuickJS 中执行，取消、重连和结果授权。CLI 可读旧轨迹 |
| union.unitime | 0.2.1 | 另装 | 在后台计时，卸载、重挂和取消后核对状态 |
| union.unimanager | 0.4.0 | 成员 | 本机 PRO 项目重试不重复建单，核对智能体写回授权 |
| union.uniidentity | 0.1.0 | 另装 | 版本化身份片段，切换身份不提权。验证新旧 Studio |
| union.uniskills | 0.1.0 | 另装 | 版本化技能，核对顺序、去重和撤销。验证新旧 Browser |
| union.uniagents | 0.7.1 | 成员 | 按授权组合、调用、回写和撤销。验证新旧 Dashboard，移除本机模型探测回退 |
| union.unimcp | 0.6.0 | 成员 | 独立 MCP 工具策略和命名空间，验证新旧 UniConsole |

聚合包 `union.union` 从 0.2.8 升至 2.0.0，仍有 13 个成员。另装 5 项。管理台、两个引擎及聚合包不计入 18 项。各内部 npm 包和操作契约有独立版本。发行包中的 VSIX 可手工选择安装，没有发布到 Marketplace。

## 兼容与回退

1. 保存旧版 VSIX、当前配置和停止写入后的工作区快照。保留旧库和旧入口，先在隔离配置升级。未切换默认分支或修改既有工作区。
2. 新版同时启用 UniData 和 UniStorage 时，UniData 接管共用的 `unidataset.*` 命令，UniStorage 使用 `unistorage.*`。单装兼容旧命令。`unidataset://` 引用不变。旧的临时编辑器标签可能需从数据集树重开。
3. [代码格](../../packages/uniflowengine/LAB.md)需要关联已保存的元素与固定修订，并配置工作会话。旧版原始 Python、终端和直接 PTC 执行入口已关闭。同步 JavaScript 以外的语言需要另行接入执行提供者。
4. 更新出错时，先停止写入，另存新增数据与回执。用“更新”中的回退或 `plan rollback` 恢复保留版本。首次安装没有历史槽。管理目录损坏时从同版干净下载包重启。原库快照恢复到新目录并逐文件核验，避免覆盖升级后写入的资料。回退到两项旧扩展时，UniData 和 UniStorage 只启用其中一个，避免旧版注册冲突。
5. 参见[数据演练](../../scripts/platform/rehearsal/README.md)、[安装和恢复](../../packages/gateway-packages/README.md)以及[扩展降级](../../scripts/platform/vsix/README.md)。

## 发布验收记录

- macOS arm64，Node 24.14.1，pnpm 11.23.0，VS Code 1.151.1。所有材料均为隔离测试数据。未读取个人 Zotero、Vault 或真实模型密钥，未调用付费模型。外部 API 和模型使用受控站点或替身。远端连接用独立回环服务验证。
- 冻结锁文件构建 52 个工作区项目的依赖，编译工作区包、Web 和 Webview，检查全部 18 项扩展的 TypeScript。干净副本通过 1,575 项 Node 联合回归和 322 项 Web 测试。UniMap 另有 183 项，真实 VS Code 中验证多行代码、语言、矩阵和关闭重开。
- 内含签名组件的 ZIP 在空白 HOME 和无开发工具的 PATH 下通过 GUI 和 CLI 核对。两端独立启停、安装、升级、回退和卸载。1.99.0 仅为同一构建的测试槽，正式包仅含 2.0.0 引擎。旧工作区使用独立构建的 6e747ee。中断未提交事务后恢复 6 个旧文件并保全 8 个升级后文件，核对原文、图 r1/r2、张量 1/2、草稿、两份制品和两笔任务。
- [真实 CE 0.95.0](../../deploy/activepieces/transfer.md) 完成 5 次投递。摄入、编辑后生产、无来源文件、取消零写入、同号重投、旧版本冲突、丢响应后重启对账和断源重开均已核验。Chromium 另行验证真实独立视图卸载后后台执行并重挂。
- 19 个 VSIX 完成旧版安装、新版升级和旧版降级。18 个功能扩展在同一隔离宿主中激活，352 条声明命令无重复。核对原入口、4 个身份及智能体相关 Webview 的新旧版本和其他独立视图。额外检查 UniKeys HTML、KaTeX 字体、Mermaid、PDF.js 图片与依赖声明。

## 复验命令

依赖安装和构建步骤见[项目说明](../../README.md)。另需准备匹配的 Lean、Python 依赖、Chromium、LibreOffice 和旧版独立副本。以下命令在隔离环境运行，使用真实用户配置时请另建测试目录。构建时提供与本机 Node 版本相符的许可文件。正式签名文件单独存放在源码和发行目录之外；不设置时只生成用于演练的临时发布者。

```sh
export UNION_LEGACY_ROOT=/path/to/built-6e747ee
export UNION_NODE_LICENSE=/path/to/node/LICENSE
export UNION_REAL_VIEWS=1
pnpm exec vitest run --maxWorkers=3
node --test --test-timeout=90000 --test-concurrency=2 --test-skip-pattern='真实探针|checkHealth 返回真实可用性' \
  packages/*/test/*.test.mjs packages/{pi-agent,presentation,type-kernel,uni-mcp,unidataset,uniengine,unimap-engine}/test/*.test.ts \
  packages/{uniagents,unicards}/dist/test/*.test.js scripts/workflow/*.test.mjs scripts/dsh-plugin-matrix.test.mjs packages/dsh-plugin-*/tests/*.test.mjs \
  scripts/platform/*.test.mjs scripts/platform/rehearsal/*.test.mjs packages/uni-cli/tests/*.test.ts deploy/activepieces/flow-tickets.test.mjs
npm --prefix vscode-unimap test
python3 -I -B vscode-unimap/test/cellReferences.py
python3 -I -B scripts/workflow/native-host/run.py
python3 -I -B scripts/platform/workflow-plugins.browser.py
node deploy/activepieces/flow-engine.mjs --transfer
node scripts/platform/package-release.mjs /path/to/new/UniGateway-2.0.0-macos-arm64
(cd /path/to/new && zip -q -1 -X -r UniGateway-2.0.0-macos-arm64.zip UniGateway-2.0.0-macos-arm64)
python3 -I -B scripts/platform/check-download.py /path/to/new/UniGateway-2.0.0-macos-arm64.zip
```

从新发行目录的父目录压缩该目录，保留可执行位并避免加入其他文件。正式构建通过 `UNION_PUBLISHER_FILE` 指定已有的私有发布者文件。建立独立发行源时用 `node scripts/platform/release-key.mjs /absolute/path/to/new-publisher.pem` 在源码目录之外新建自己的发布者。不同发布者的包不共享信任。
