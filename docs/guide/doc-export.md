# 把测量报告交付为离线 HTML 和 SVG

[组件与文档树](presentation.md) · [PDF 和 Word](paged-export.md) · [V3 验收](../superpowers/plans/2026-12-19-typed-views.md#v3) · [合成样例](../../packages/uniengine/test/docExport.fixture.mjs) · [导出测试](../../packages/uniengine/test/docExport.test.ts)

在仓库根目录运行下面的命令。它会在新的临时目录生成同一份报告的两个独立文件。生成进程会退出，随后移走合成来源。两个文件可分别复制、断网打开，不需要运行 Union。

```sh
pnpm --filter @uni/unidataengine... run build
demo=$(mktemp -d)
node packages/uniengine/test/docExport.fixture.mjs "$demo"
mv "$demo/HOST_ONLY" "$demo/detached"
printf '%s\n' "$demo/out/report.html" "$demo/out/report.svg"
```

- 在 HTML 中按 Tab 聚焦问题，再按 Enter 或空格展开答案。核对有向角为 **−45.00°**。两个“编号”列依次显示 `0` 和 `007`。
- 在 SVG 中，问题和答案并列显示。放大后检查角度图、表格、代码及图像。角度从右侧水平射线起算，负值沿顺时针方向绘制。
- HTML 使用原生表格、`details` 和 `pre/code`。代码中的 CR 采用数字字符引用，读回 `code.textContent` 可验证缩进、空行、CRLF 和尾换行。源码中的标签和示例网址只作为文字显示。

## 宿主接入

`@uni/uniengine/product` 的 `bake(doc, target, options?)` 同步返回内存中的制品。文档由 `renderDoc(view, snapshot)` 生成。宿主应先冻结已获授权的最小选区、校验输入并记录视图修订。制品服务只接收选定内容，不查询原库，不自动解析指针或执行代码。

```ts
import { ProductExportService, bake, reopenOffline } from '@uni/uniengine/product'

const html = bake(quizDoc, 'html')
console.log(reopenOffline(html).answer) // −45.00°

const service = new ProductExportService({ workspaceRoot, productRoot })
const receipt = service.publishDoc(reportDoc, 'svg', 'reports/measurement.svg', {
  authorize: () => currentScopeAllowsExport(),
  resources: {
    sampleImage: { revision: '1', width: 1, height: 1, rgba: Uint8Array.of(12, 23, 42, 255) },
  },
  confirmLosses: ['quiz.expand', 'table.structure', 'code.layout'],
})
console.log(receipt.absPath, receipt.contentHash, receipt.losses)
```

此处的确认列表仅用于已同意这些替代方式的示例。实际调用可以先省略 `confirmLosses`。捕获 `LOSS_NOT_CONFIRMED` 后，读取错误的 `losses`，逐项向用户展示节点键、损失代码、原因、替代方式与确认结果。用户同意后再传入相应代码。每个代码适用于本次导出的所有同类节点，回执按节点分别列出。

| 代码 | 适用范围 | 确认后保留的内容 |
| --- | --- | --- |
| `quiz.expand` | SVG | 同时显示问题和答案 |
| `table.structure` | SVG | 保留列顺序和单元格显示值，绘制静态网格 |
| `code.layout` | SVG | 逐行等宽排版，长行按字素分段，换行编码统一 |
| `figure.3d` | 两种格式中的 `interactive3d: true` 资源 | 宿主提供的固定视角图像和图注 |

`requiredInteractions` 指定不可丢失的交互。例如 `['quiz.expand']` 需要带问答的 HTML，`['rotate3d']` 在两种目标上都会触发 `UNSUPPORTED_INTERACTION`。确认损失不能解除这项要求。交付结果用于阅读，无法恢复图对象、原始身份、编辑会话或宿主操作。

## 资源、权限与回退

- `resources` 由宿主按局部资源键提供。每幅图只接收修订、尺寸、RGBA8 像素及可选的 `interactive3d` 标志，最多 4,194,304 像素。只打包实际引用的图，重新编码为内联 PNG。宿主负责保证像素本身适合公开。缺图、尺寸错误或传入路径、URL、原始 SVG 均会停止。
- 发布前由宿主提供可信的输出根目录和相对路径。新入口要求输出根目录与工作区分离。两者的原始路径和还原上级符号链接后的真实路径均不能重合或相互嵌套。启用实时授权时，传入同步 `authorize` 函数，生成前和临时文件写入后都须明确返回 `true`。省略此函数只适用于宿主已经批准的离线输入。未解析的引用、内部锚点、常见私有路径或不符合组件契约的树会被拒绝。文本检查不能替代选区授权与人工审阅。
- 只有制品正文写入输出目录。渲染器标识、图像修订与 SHA-256 摘要、内容摘要、损失和路径随调用返回给宿主。需要保留审计记录时，宿主将回执与视图修订、授权记录一起保存在内部。
- 导出器用独立解析器比较结构化内容，再在目标同目录写临时文件。权限复核、读回字节比对、重新解析通过后，才通过重命名替换目标。失败时清理临时文件，保留上次成功文件。需要退回旧流程时停用 `publishDoc`，原来的 `ProductExportService.bake` 仍可使用。

## 复验

```sh
node --test packages/uniengine/test/docExport.test.ts
node --test packages/uniengine/test/productPolymorphism.test.ts packages/uniengine/test/unidesign.test.ts packages/presentation/test/renderer.test.ts scripts/workflow/typed-views.contracts.test.mjs
python3 packages/uniengine/test/docExport.browser.py
```

产品回归需要本机回环监听权限。最后一条使用已安装的 Python Playwright 和 Chromium，关闭 JavaScript 和网络，验证键盘操作、真实表格、源码换行、嵌入图像、SVG 文字边界及外部请求数。

运行依赖由工作区锁文件固定。[htmlparser2 10.1.0](https://github.com/fb55/htmlparser2/tree/v10.1.0) 按 MIT 许可分发，版权归 Chris Winberry（2010、2011）。分发含该依赖的构建产物时保留其版权及许可声明。其余呈现依赖见[组件指南](presentation.md#依赖与许可)。
