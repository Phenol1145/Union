# 画板、计算与项目任务

[#17](https://github.com/Phenol1145/Union/issues/17) 的五个视图共用一套[本地后台](../../scripts/workflow/professional.mjs)。视图切换、卸载、刷新以及关闭浏览器都不会取消已提交的工作。只要本地宿主还在运行，计时与分批计算就会继续。各视图的独立构建、与原扩展相同的能力及回退入口见[插件对照表](./workflow-plugins.md)。

## 试用和恢复

按[工作流指南](./workflow-pilot.md)安装依赖、构建工作区各包后，在仓库根目录用 Node.js 24 运行 `pnpm workflow:desk`。用浏览器打开终端打印的回环地址。默认使用临时目录，正常关闭服务后会清理该目录。要验证进程重启，请在终端中创建一个专用目录并保存它的路径。

```sh
desk_data="$(mktemp -d)"
printf '%s\n' "$desk_data"
pnpm workflow:desk --data-dir "$desk_data"
```

1. 打开 UniDesign，填写标题和宽高，保存后切换到其他工具。回到 UniDesign，在「任务记录」中点「重开画板」，再点「导出 SVG」。在独立浏览器标签页打开文件，核对标题和尺寸。每次新保存都有独立的操作号。命令行用法见 [Medium 画板导出](./design-medium.md)。
2. 打开 UniChem，在 NaCl 上选择 0 和 4，距离应约为 2.82 Å。提交超出晶胞的序号如 9，后台保留失败记录与 `ATOM_NOT_FOUND` 错误。
3. 打开 UniTime，启动 30 秒计时。切到 UniLab，输入 `2, 4, 6, 8` 并计算，均值应为 5。回到 UniTime 可查看计时进度。再次尝试启动另一时钟会留下 `CLOCK_BUSY` 记录，原时钟继续。可以点「取消任务」，也可以等待它结束并核对条目编号。
4. 需要验证恢复时，在计时期间用 Ctrl+C 退出服务，沿用上面的 `desk_data` 重新运行最后一条命令，打开新地址。即使端口改变，历史记录和操作号仍在。计时按原截止时刻结算，计算从上次提交的批次继续。停止服务期间没有计算进程运行。
5. 在 UniManager 中创建一项任务，核对返回的 `PRO-1` 等编号。点击「原号重试」，编号和任务数应保持不变。响应中断时先查历史。以新号提交相同标题会创建另一项任务。

## 宿主接口

[本地宿主](../../scripts/workflow/workbench.mjs)向 `openProfessional({ directory })` 提供专用目录，注册下列同源 POST 接口。请求使用 JSON 和 `X-Union-Workbench: 1`。请求体不得携带代码、命令、文件路径、远端地址、项目编号或未声明的字段。后台只使用随库提供的样本和本地合成项目。

- `/api/submit` 接收 `{ operation, kind, ...input }`。`operation` 为调用方生成的小写 UUID。提交前保存这个值。相同编号、类型、内容的重投返回原任务当前状态。改变类型或输入会收到 `OPERATION_CONFLICT`。
- `/api/status` 与 `/api/cancel` 只接收 `{ operation }`。结果与提交一致，含 `operation`、`kind`、`input`、毫秒时间戳 `createdAt` 和 `updatedAt`、`status`、整数百分比 `progress`、`result` 及 `error`。`/api/list` 接收 `{}`，按最新提交在前返回 `{ jobs }`。
- `/api/reopen` 和 `/api/exportSvg` 只接收已完成画板的 `{ operation }`。前者从 UniDesign 重新读取并核对标题、尺寸和图层。后者返回 `{ svg, sha256 }`，摘要基于 UTF-8 字节。画板被外部修改时会拒绝导出。
- HTTP 成功说明后台已处理请求。还需检查 `status` 是 `running`、`succeeded`、`cancelled` 或 `failed`。重复取消已结束的任务会返回原结果。参数错误在接收前以 `INVALID_INPUT` 拒绝。接收后的异常有独立记录，内部错误统一显示为 `ENGINE_ERROR`。

| 类型 | 额外输入 | 处理范围 |
| --- | --- | --- |
| `design` | `title`、`width`、`height` | 1 至 16384 的整数像素。使用固定的日光和叶片图层，标题以文本保存。导出自包含 SVG。 |
| `chem` | `sample`、`a`、`b` | 内置样本 `nacl`、`si`、`srtio3`、`graphene` 分别有 8、8、5、2 个原始原子位点。序号从 0 起，不计边界重复像。使用周期边界下的最短像距离，单位为 Å。 |
| `lab` | `values`、可选 `resamples` | 最多 4096 个有限数，绝对值不超过 10¹²。计算个数、均值、极值和总体标准差。可选 1 至 100000 次有放回的等量重采样，返回样本均值的第 2.5 和 97.5 百分位。抽样次数少时区间会很粗。结果写入 UniLab 追踪表，无法提交任意内核代码。 |
| `time` | `title`、`seconds` | 1 至 86400 整秒。一个数据库只运行一个 UniTime 时钟。到期生成计时条目，取消丢弃本次时长。活动名和取消记录仍会保留。 |
| `manager` | `title` | 在固定 `PRO` 项目使用 [#11 的写入回执](../../scripts/workflow/README.md)创建任务。项目 ID 与键在服务端绑定，返回任务编号及内部 ID。不会调用外部 Plane。 |

标题限 1 至 120 个 UTF-16 码元，不接受首尾空白、换行和无效 XML 字符。不同操作号的重采样各自抽样，区间可能不同。

## 存储与核验

任务保存在专用目录的 `jobs/professional.sqlite`。操作号、输入、状态、业务写入和回执在同一 SQLite 事务中提交。计时截止时刻由开始时间和时长确定。计算以批次保存已完成次数与均值，批次之间可以取消，结束后清理中间数据。保存的输入、结果及任务历史可由本机工作台读取。演示环境仅面向单用户，请使用合成数据。需要备份时先停止宿主并保留整个专用目录。返回原扩展时保留已下载的制品，原扩展不读取演示数据库。

```sh
node --test scripts/workflow/professional.test.mjs scripts/workflow/design-medium.test.mjs
```

测试在独立临时目录中运行。恢复测试强制终止独立 Node 子进程，再用两个宿主打开同一数据库，核对计算、计时、项目任务和写入回执各自只有一份。故障测试覆盖回执写入失败、计算追踪写入失败、计时结算失败、画板内容被改、同号换输入和非法字段。进程被强制终止的测试无法验证物理断电下的存储硬件行为。
