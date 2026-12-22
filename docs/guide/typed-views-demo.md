# 一条二面角记录，两种离线视图

[首轮联调 #35](../superpowers/plans/2026-12-19-typed-views.md#i1) · [合成输入](../superpowers/specs/typed-views/measurement.json) · [演示入口](../../scripts/workflow/typed-views.mjs) · [验收测试](../../scripts/workflow/typed-views.test.mjs)

在晶体 7 的第 2 版中，依次选取原子 **A–B–C–D**。这条合成测量把有向二面角记录为整数 `−4500`，每个单位是百分之一度。报告和问答卡都应显示 **−45.00°**。

## 运行

使用 Node 24、pnpm 11 和可从命令行调用的 [Lean 4.36.0](type-kernel.md)。首次使用时在仓库根目录执行以下准备命令。

```sh
pnpm install --frozen-lockfile
pnpm --filter @uni/unidataengine... run build
```

此后每次演示只需一条无界面命令。末尾的 `outDir` 给出本次临时输出目录。

```sh
node scripts/workflow/typed-views.mjs
```

要保留输出，可以传入一个尚不存在的目录。下例在临时目录里生成并核对四个文件。第二条检查命令可选，需要本机已有 Python Playwright 和 Chromium。

```sh
delivery="$(mktemp -d)/views"
node scripts/workflow/typed-views.mjs --out "$delivery"
python3 scripts/workflow/typed-views.browser.py "$delivery"
```

| 文件 | 打开后能核对的内容 |
| --- | --- |
| `report.html`、`report.svg` | 晶体版本、原子次序、有向角与示意图。水平虚线表示零度，图中顺时针为负 |
| `quiz.html` | 按 Tab 聚焦问题，按 Enter 或空格展开答案，再按一次收起 |
| `quiz.svg` | 左侧问题、右侧答案。静态图同时展示两面，损失清单记录 `quiz.expand` |

每个文件都能单独复制并离线打开。可选的[浏览器检查](../../scripts/workflow/typed-views.browser.py)会关闭网络和页面脚本，核对四份文件的正文、展开操作、SVG 边界与外部请求数。

## 读懂命令结果

1. `goals` 给出空字段 `measurement` 的目标。图中有五条合成记录，`hits` 只列出 M1、M2 和 M3。另一晶体的记录不匹配，未获读取授权的同值对象也不可见。
2. `diagnostics.missing` 为 `INCOMPLETE`。M2 依赖晶体 7 的第 1 版，错误是 `TYPE_MISMATCH`，定位到 `measurement.crystal`。M3 的 18100 表示 181°，超出包含两端的 ±180° 范围，错误是 `OUT_OF_RANGE`，定位到 `measurement.hundredths`。
3. `accepted` 只有 M1。`selected` 是测量 **M1@1**，`checked.crystal` 是它依赖的晶体 **7@2**。两者独立修订。`checked` 包含 Lean 重放使用的工具链、原始整数、单位和空的剩余目标列表。
4. `uses` 给出报告和卡片各自的引用位置。宿主用两套预览主题核对语义树，再给原测量换一个别名，把旧别名改指另一对象。随后单独校验新测量 M1@2（12.34°），只升级卡片。`after.original` 只剩当前报告，`after.replacement` 只有新版卡片，`after.historical` 仍保留原先的两处引用。
5. `reopened` 列出旧版四个文件的读回结果、损失和摘要。两个视图在升级前就已导出，依然显示 −45.00°。预览主题不会改写已发布的文件，HTML 和 SVG 使用[导出器](doc-export.md)的内置样式。

## 验证边界与回退

[合成宿主](../../scripts/workflow/typed-views.host.mjs)在一次性 SQLite 库中调用[构造网关](typed-construction.md)，通过[授权选区](typed-selection.md)解析两个真实引用位置，交给 [Vue 组件](presentation.md)生成文档树。校验只涉及身份、修订、字段类型、单位及声明的数值范围。原子顺序由记录提供，坐标计算与实验真实性仍由领域工具和用户负责。演示不读取个人库，也不启动网络服务。

Lean 进程结束、数据库关闭且宿主退出后，演示入口移除临时源库，重新解析四个文件并比对导出时的 SHA-256。全部通过后才发布整个目录。Lean 不可用时命令失败，已存在的输出路径会被拒绝。回退时只需移除本次生成的目录。若只想复验，不保留文件，可执行以下命令。

```sh
node --test scripts/workflow/typed-views.test.mjs
```
