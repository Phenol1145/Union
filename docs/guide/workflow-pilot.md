# 从单元格到独立导图，再把一个节点存入笔记

[摄入 #14](https://github.com/Phenol1145/Union/issues/14) 和 [生产 #15](https://github.com/Phenol1145/Union/issues/15) 使用同一个工作台，两个流程可以分别运行。演示只使用临时 SQLite 数据库。本地进程正常退出或 Compose 试点清理时会删除这些数据。请下载想保留的制品。

## 启动

已构建的工作区可直接在仓库根目录运行 `node scripts/workflow/forms-app.mjs`。浏览器打开终端输出的 `http://127.0.0.1:端口`，点击右上角「双向工作流」。本地模式直接调用进程内网关，演练时无需 Docker、VS Code、真实 Vault 或个人密钥。普通静态网页和原有扩展保持原入口。

从源码还原时需要 Node.js 24、pnpm 11 及工作区依赖。以下命令会构建工作台和两个插件。也可把每个示例目录单独复制到仓库以外，只用 Node 运行其中的 `build.mjs`。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter './packages/*' -r run build
pnpm run build
node examples/unistorage-cell-picker/build.mjs
node examples/unimap-node-editor/build.mjs
node scripts/workflow/forms-app.mjs
```

## 试用

1. 在「摄入」选择默认的「名称」列，留空检索，查看「光合作用」和「细胞呼吸」。可用内置列表，也可点击「加载选择器插件」，同时选择 [UniStorage 选择器](../../examples/unistorage-cell-picker/) 的 `dist/manifest.json` 和 `dist/view.js`。核对摘要与授权范围，批准后筛选「光合」并选择。
2. 点击「生成 .um」。下载独立文件和可选的「转换记录」。用 `shasum -a 256 selection.um` 核对记录里的 `sha256`。断开工作流，在普通 UniMap 的「导入」中打开文件。文件里有选中的正文、类型和来源线索，阅读无需转换记录、原库或网络。
3. 在「生产」打开已有的独立 `.um`，也可使用刚生成的文件。来源指针可省略。预览前可加载 [UniMap 节点编辑器](../../examples/unimap-node-editor/) 的两份构建文件，或用内置编辑器。选择一个节点，改写正文，下载编辑副本。切换节点前先保存需要的草稿。
4. 手动输入目标 `notes`，点击「预览写入」。检查正文、类型、目标、版本和不写入的字段。先试「取消」，应保留编辑内容且没有新增笔记。再次预览后确认，点击「查回目标记录」核对编号、操作号、来源、正文和类型。
5. 「卸载并恢复内置视图」只移除插件。重新挂载需重新授权。关闭抽屉不会取消已提交的任务。预览和确认由宿主控制，编辑插件没有网关密钥、数据库访问或确认写入权限。

也可以切换到「计数」「比率」「已核对」「观察日期」「显式空值」，分别试用整数、实数、布尔、日期和空值。编辑时工作台按声明的基本类型检查草稿。见[六种基本值、指针和组合示例](./medium-types.md)。

## 用 Activepieces 编排

使用 [锁定版本的 Compose 配置](../../deploy/activepieces/compose.yaml) 和 [试点覆盖文件](../../deploy/activepieces/forms.yaml)。需要 Docker Compose 以及已缓存的两个镜像。首次可在仓库根目录运行以下命令。同步官方组件目录仍需要容器联网。模板固定官方 Webhook 0.3.1 和 HTTP 0.13.8。安装前脚本会检查动作和版本。目录中缺少已锁定版本时停止导入，避免静默升级。

```sh
docker pull activepieces/activepieces:0.95.0@sha256:bd0e6e935689f8a644a912db9511c2d71b944d90a15e128b1eff7535eb1adf39
docker pull node:24.14.1-bookworm-slim@sha256:b506e7321f176aae77317f99d67a24b272c1f09f1d10f1761f2773447d8da26c
node deploy/activepieces/forms.mjs --serve
```

等终端显示 `Workbench` 后打开本机地址。按 Ctrl+C 正常退出，脚本会停止该项目并删除它的卷。默认示例使用的内部子网如已占用，可按[部署说明](../../deploy/activepieces/README.md)调整，勿与同子网的测试栈同时运行。

| 用途 | 从仓库根目录执行 |
| --- | --- |
| 导出可导入的两份流程 JSON 至 `deploy/activepieces/dist/` | `node deploy/activepieces/forms.mjs --export` |
| 无界面验证真实摄入、生产、重放与冲突 | `node deploy/activepieces/forms.mjs` |
| 在同一临时实例上追加浏览器验收 | `node deploy/activepieces/forms.mjs --browser` |
| 单独验证数据、网关控制器及 HTTP 边界 | `node --test scripts/workflow/forms-*.test.mjs` |
| 无 Docker 的独立视图和离线导入测试 | `python3 scripts/workflow/forms-browser.py` |

浏览器测试需要 Python Playwright 和 Chromium，使用隔离的临时配置。脚本在回环地址启动工作台及 Activepieces。工作进程只通过 Compose 网络访问适配器的 8787 端口。工作台服务的 8788 端口只映射到主机回环地址。脚本只允许本机试用，没有多用户认证，不应对外发布或接入个人数据。

### 执行与恢复

- **摄入**　Storage 是可检索的 `terms` 数据集。检索仅投影当前一列。明确选择列、行号和版本后，生成带基本值与来源的 Medium，再交给 UniMap 编解码器生成 Unic。校验重新解析的结果后才交付。转换记录包含原件指针、来源版本、转换器版本、类型、文件摘要与省略项。
- **生产**　从独立文件选取一个节点，生成新的 Medium。以文件摘要、所选节点、明确的目标和目标版本绑定预览。只新增一条笔记。其他节点、布局、主题与原库权限不随笔记写入。保护原件，无法无损用文本 DSL 表达的编辑会使用兼容的 JSON 包装。
- **编排**　工作台通过同源 `/workflow/` 调用[受限控制器](../../scripts/workflow/forms-pilot.mjs)。两个独立的 Webhook 分别触发摄入和经确认的生产。工作进程收到短期任务编号，向固定 HTTP 地址回调，不接收导图、正文、通用 RPC 或长期凭据。回调须与当前动作、任务一致。原始任务编号仅在适配器进程存活期间有效。重复提交要通过工作台或 `/workflow/confirm` 重用最初的操作号。
- **失败**　过期来源需重新检索，过期目标需重新预览。写入、读取核对、回执与审计在同一事务内完成。确认时如响应中断，当前标签页的会话存储只保留待核对的操作号。刷新后用「恢复上次确认」查回或按原号重试。操作无法核实时应先人工核对，避免以新号提交。关闭标签、换端口或销毁测试栈后不能保证恢复会话。
- **重启**　Compose 把源库 `source.sqlite`、目标与回执库 `target.sqlite`、预览登记库 `approvals.sqlite` 放在本次项目专用的卷中。预览登记只保存操作号与请求的摘要及目标版本。取消后保留已占用的操作号摘要，拒绝重新绑定。预览和取消都不改写目标集合。重启适配器后仍可查回已提交结果，尚未提交的正文需重新打开原文件核对。停机备份和还原时须一起保留这三个库。
- **范围**　源为 `terms`，只允许选择 `label`（默认）、`count`、`ratio`、`verified`、`observed` 和 `missing` 中的一列。目标固定为 `notes`。文本查询最多返回 100 项，按操作号可精确查回。导图最多 1 MiB、2,048 个节点，非空节点正文最长 32,768 个 UTF-16 码元。独立插件目录上限为 200 项，每项 2,048 个码元，超限可使用内置视图。适配器最多保留 256 个待处理预览和 32 个并行任务。临时数据不代表生产规模验证。
- **回退**　卸载插件即可继续使用内置选择器与编辑器。停止试点并回到原网页或 VS Code 入口。演示环境不迁移原库。验收脚本结束会清理本轮专用数据卷。技术细节见[转换与事务](../../scripts/workflow/forms-core.mjs)、[工作台](../../src/components/FormsPanel.vue)和[视图 SDK](../../packages/view-sdk/README.md)。
