# Union 本地插件工作台

[#16](https://github.com/Phenol1145/Union/issues/16) 和 [#17](https://github.com/Phenol1145/Union/issues/17) 在同一个本机页面提供 12 个可单独替换的前端入口。宿主复用 [View SDK](../../packages/view-sdk/README.md)、UniEngine、现有选区与任务回执。浏览器无需 VS Code。启动本机工作台也无需安装 Activepieces。[原双向试点](workflow-integration.md)继续负责 Activepieces 编排。

## 运行

使用 Node.js 24 和 pnpm 11。已构建当前版本的工作区包时可直接运行最后一条命令。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter './packages/*' -r run build
pnpm workflow:desk
```

打开终端打印的回环地址。默认是临时库，正常停止服务后清除，下载的 CSV 和 SVG 可独立保留。需要跨进程恢复时，给命令加 `--data-dir <新的专用目录>`，重启时指定同一目录。不要指向个人 Vault。临时库和专用库都使用合成资料，本机明文存储。请仅在可信的单用户机器运行。工作台监听随机回环端口，限制浏览器来源和请求类型，没有本机进程间身份验证。

1. 按[研究工作流](research-workflow.md)从 UniSearch 检索「光合作用」，选择第 8 页，查看字段、做批注或制卡，在 UniOffice 核对来源和损失并下载 CSV。刷新后重新检索成果。一个服务共享一份当前选区，重新检索原文、另选条目或经过 5 分钟均须重新选择。未提交的研究草稿按摘录版本保留至刷新。
2. 按[专业工具](professional-workflow.md)保存并重开画板、下载 SVG，或启动一个计时后切换页面。重开页面可查记录。在任务记录中选择「观察此项」切换订阅。响应丢失时用原号重试，先核对已有回执，再决定是否发起新操作。
3. 试用独立视图时，先点当前页面的「加载随附视图」，或[单独构建](../../examples/workflow-views/README.md)后点「本地文件」。检查内容摘要和能力，再点「确认挂载」。草稿进入宿主后，仍需使用宿主按钮提交。外部视图只接收条目标签和 ID，专业工具另可观察任务状态。只有该页获得授权。

## 分批验收与回退

各表第一列也是构建参数和网址片段。例如 `node examples/workflow-views/build.mjs unidata` 只构建 UniData，在工作台地址后加 `#unidata` 即可直接进入。每行均可单独「卸载视图」退回内置操作，切换页面也会卸载。需要完整编辑能力时，使用同一行的原命令。VS Code 路径未被替换。

### 数据与编辑

| 视图 | 目录与插件 ID | 独立视图和后台验收 | 宿主限制与原入口 |
| --- | --- | --- | --- |
| `unidata` | `vscode-unidataset` · `union.unidata` | 从数据表列出的摘录选行，核对第 3 页原文 | 仅索引内的行。SQL 控制台用 `unidataset.openQueryConsole` |
| `unidit` | `vscode-unidit` · `union.unidit` | 选页码角色，核对整数和数量约束 | 只读字段。编辑器选区与文件绑定用 `unidit.extractAndBind` |
| `unikeys` | `vscode-unikeys` · `union.unikeys` | 提议 J/K，宿主确认后列表移动和回车选择，正文按键保留 | 仅当前页签的原文列表。可停用或切回方向键。编辑器跳转用 `unikeys.hintJump`、`unikeys.hintExit` |

### 研究与交付

| 视图 | 目录与插件 ID | 独立视图和后台验收 | 宿主限制与原入口 |
| --- | --- | --- | --- |
| `unisearch` | `vscode-unisearch` · `union.unisearch` | 宿主查收藏，视图二次筛选，按页选中摘录 | 离线索引。完整检索与阅读用 `unisearch.openBrowser` |
| `unipapers` | `vscode-unipapers` · `union.unipapers` | 对当前摘录提议旁注，确认写入并查回 | 只处理片段。编辑器摘录用 `unipapers.insertExcerptToEditor`，PDF 用 `unipapers.openPdfForAnnotation` |
| `unianki` | `vscode-unicards` · `union.unianki` | 以选文为背面，编辑问题，确认后生成本地卡片 | Basic 模板，无原生同步。卡片浏览用 `unianki.openBrowser` |
| `unioffice` | `vscode-unidoc` · `union.unioffice` | 选批注或卡片，核对位置、转换损失与导出的 CSV 单行 | CSV 不保留模板、排版、复习状态和类型约束。编辑文件用 `unidoc.openOfficeFile` |

### 画板与计算

| 视图 | 目录与插件 ID | 独立视图和后台验收 | 宿主限制与原入口 |
| --- | --- | --- | --- |
| `unidesign` | `vscode-unidesign` · `union.unidesign` | 提议标题，保存尺寸和图层，重开并独立解析 SVG | 固定卡片图层。静态导出省略编辑历史与库内关联。自由编辑用 `unidesign.openStudio` |
| `unichem` | `vscode-unichem` · `union.unichem` | 选择样本，测 NaCl 两原子间距，越界错误入记录 | 仅内置样本。三维交互、谱图用 `unichem.openWorkbench` |
| `unilab` | `vscode-unilab` · `union.unilab` | 提议数列，核对统计量和均值重采样区间 | 限定统计运算。超长输入用内置表单。追踪与分析用 `unilab.openWorkbench` |

### 计时与任务

| 视图 | 目录与插件 ID | 独立视图和后台验收 | 宿主限制与原入口 |
| --- | --- | --- | --- |
| `unitime` | `vscode-unitime` · `union.unitime` | 提议活动名，卸载重挂后核对进度、取消和到期记录 | 每库单个活动时钟。完整事项树与时钟用 `unitime.openWorkbench` |
| `unimanager` | `vscode-unimanager` · `union.unimanager` | 提议标题，丢弃成功响应后同号重投，核对只有一项 | 仅本机 PRO 项目。看板、列表用 `unimanager.openWorkbench` |

研究原件位于 `research/research.sqlite`，CSV 的片段 URI 和修订用于追溯。画板原件在 `jobs/professional.sqlite` 的 `studio / cards / <操作号>`。导出的 SVG 可独立显示，无法从中恢复任务回执。停用前按操作号核对未决写入，保留所需制品和专用库。退出视图不会停止后台任务，取消需单独操作。

## 分支验收记录

Node.js 24.14.1、pnpm 11.23.0、Python Playwright、Chromium 和 macOS VS Code 1.151.1。使用合成数据和临时用户配置。

- 两组独立视图分别通过 7 项与 5 项挂载和交互验证。错入口和被篡改的文件均未获授权。浏览器导出后重新解析 CSV 与 SVG，重查得到准确记录。切换视图、丢弃成功响应和恢复后同号重投均未产生第二份任务。
- 12 个原扩展均完成构建和真实入口操作。扩展测试共 338 项通过。修正 UniKeys 编译入口、UniChem 的密度和 XRD 峰兼容、UniOffice 表格写回。CSV 和多工作表 XLSX 的公式已从磁盘回读，未实测 LibreOffice 转换。
- [联合回归](workflow-integration.md)沿用同一组测试路径，以 `--test-concurrency=1` 复跑。桌面和浏览器测试并发期间有三项 Lean 检查返回不可用，分开运行后 820 项全部通过，未更改超时阈值。Vue 类型检查、工作台构建和根目录 Vitest 314 项通过。另用同一个专用目录重启命令行服务，批注仍可查回，过期计时只结算一次。

## 复验

准备 Python Playwright 和 Chromium。在根目录运行以下命令。浏览器脚本将视图源码复制到临时目录，分别独立构建 12 次，并在真实沙箱中加载生成的文件。原扩展的逐项编译、断言和隔离方法见[桌面验收](../../scripts/workflow/native-host/README.md)。

```sh
node scripts/workflow/workbench.mjs --build
pnpm exec vue-tsc --noEmit
pnpm exec vitest run tests/workflowDesk.test.ts
node --test scripts/workflow/{research,professional,workbench,design-medium}.test.mjs
python3 scripts/workflow/workbench.browser.py
python3 scripts/workflow/native-host/run.py
```

本轮验证指定的跨宿主操作。身份、智能体、聚合包、整套发布和回退继续在 [#18](https://github.com/Phenol1145/Union/issues/18) 跟踪。
