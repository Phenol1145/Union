# 从同一份文档树生成 PDF 和可编辑 Word 文件

[实施计划 #33](../superpowers/plans/2026-12-19-typed-views.md#v4) · [授权与资源规则](doc-export.md) · [合成演示](../../packages/uniengine/test/pagedExport.fixture.mjs) · [独立阅读器验收](../../packages/uniengine/test/pagedExport.reader.py)

宿主把 Vue 生成的 `DocNode` 和获准发布的图像交给 `@uni/uniengine/product`。交付的 PDF 和 DOCX 都可以断网打开。修改 Word 文件不会回写图数据库。两种文件都不包含用来重建原对象的图身份、证据或引用历史。

## 准备并生成样例

使用 Node 24 和 pnpm 11。在仓库根目录安装锁定依赖并构建。分页功能另需宿主提供能显示简体中文的字体、Python 和对应的本地依赖。下面是 macOS 或 Linux 的隔离环境示例。在 Windows 上使用虚拟环境的 `python`。已有所需依赖时可跳过安装。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @uni/unidataengine... run build
python3 -m venv .venv
. .venv/bin/activate
python3 -m pip install -r packages/uniengine/bin/requirements-paged.txt
python3 -m playwright install chromium
demo=$(mktemp -d)
node packages/uniengine/test/pagedExport.fixture.mjs "$demo"
ls "$demo/out"
```

样例是带 80 行合成数据、重复表头、静态投影、问答和长代码的测量报告。打开 `torsion.pdf` 或 `torsion.docx` 可检查有向角 −45.00°，选区的第一行依次为整数 0 和文本 007。表格后附的源码仅作排版演示。

## 格式能力与确认

`docCapabilities` 可供前端展示每种格式的能力。传入 `paper: 'a5'` 可使用窄页，默认值为 `'a4'`。

| 格式 | 问答 | 表格与代码 | 图像与版式 |
| --- | --- | --- | --- |
| HTML | 原生展开 | HTML 表格与预格式原文 | 静态图，随窗口重排 |
| SVG | 两面一起显示 | 静态网格与逐行文字 | 固定画布 |
| PDF | 两面依次显示 | 跨页重复表头，长行折行，可选取文字 | 静态投影，分页固定 |
| DOCX | 两面依次显示 | 可编辑段落、原生表格、重复表头，换行统一为 Word 换行 | 图片内嵌，字体与阅读器会影响分页 |

1. 宿主先调用 `bake(doc, target, options)`。捕获 `LOSS_NOT_CONFIRMED` 后，按 `error.losses` 的节点、原因和替代方案逐项展示。用户接受后，传入对应的 `confirmLosses` 代码。一个代码会确认该次调用中所有同类项，内容或选区变化后重新确认。
2. 两种目标都需确认 `page.layout`。文档包含问答、代码或三维投影时，分别增加 `quiz.expand`、`code.layout`、`figure.3d`。PDF 中的静态表格另需 `table.structure`。列宽不足以容纳一个中文字符和内边距时拒绝输出，宿主可改用更宽的纸张或重新选择列。
3. 调用 `service.publishDoc(doc, target, relativeName, options)` 发布已确认内容。资源只接受经授权的 RGBA8 像素。宿主在 `authorize` 中核对实际授权。对于不可失去的交互，在 `requiredInteractions` 指定 `quiz.expand` 或 `rotate3d`，导出会中止。交互要求优先于损失确认。
4. 二进制制品的 `content` 是 Buffer。用 `openPdf(artifact).pages` 读回页数、尺寸和文字，用 `openDocx(artifact).tables[0].dataRows[0].cells` 读回第一行。内部摘要和损失回执由宿主另存，公开文件只含文档内容。

## 读回与失败回退

生成是同步操作，适合在宿主的导出工作进程调用。引擎经标准输入向[本地工作进程](../../packages/uniengine/bin/paged-export.py)发送已转义的打印页或 OOXML 部件。PDF 用无界面 Chromium 分页，页面禁网、禁脚本。PDFium 重新打开二进制文件，检查页幅、文字边界、图片和可见字符顺序，比较时忽略排版空白并允许跨页表头重复。Word 包用 Python 标准库写入，python-docx 独立核对段落、单元格、表头和内嵌图片摘要。读回接口用于本服务生成的制品。

缺少依赖或工作进程无法启动时返回 `PAGED_ENGINE_UNAVAILABLE`。版式放不下、缺图、未解析引用、读回差异或撤权都会停止发布。单次工作进程限时 45 秒，输出上限 64 MiB，PDF 读回上限 500 页，Word 读回上限 4096 个部件及 64 MiB 解压内容。临时文件与通过验证的字节一致且授权仍有效时，才原子替换上次成功文件。需要回退时停用分页入口，保留原制品。HTML、SVG 和现有产品导出不启动分页工作进程。

## 复验

```sh
node --test packages/presentation/test/docx.test.ts packages/uniengine/test/pagedExport.test.ts packages/uniengine/test/docExport.test.ts
python3 packages/uniengine/test/pagedExport.reader.py
```

跨阅读器测试另需 Poppler 的 `pdftotext`、`pdffonts` 和 LibreOffice 的 `soffice`。脚本临时配置独立的 Writer 用户目录，在 macOS 上为无界面进程指定系统中文字体。它检查字体嵌入、页内文字边界、重复表头、行序、长代码、负号及单位，并实际编辑标题和一个单元格、保存再重开。该合成报告在本轮 Chromium 153 生成的 A4 PDF 中为 4 页，用 LibreOffice 26.8 打开 DOCX 重排后为 5 页，正文、行列和单位核对一致。
