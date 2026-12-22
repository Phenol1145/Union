# 从单元格生成独立制品

`@uni/unidataengine/product` 提供同步的 `compileUnique` 和 `openUnique`。在导出工作进程中调用。输入是用户选定的有序单元格，切片先按所需顺序展开。每个位置绑定张量 ID、元素 ID 和实时或固定修订。两个位置可以重复引用同一格，分别固定到不同版本。

```js
import { compileUnique, openUnique } from '@uni/unidataengine/product'

const tensor = store.tensors.read('notes')
const cell = tensor.at(0, 0)
const result = compileUnique({
  cells: [tensor.ref(cell.id, 'live'), tensor.ref(cell.id, 'pinned')],
  target: 'um',
}, {
  workspace, actor,
  authorize: canPublishCell,
  resolveCell: (_actor, choice) => store.tensors.resolve(choice),
  authorizeGraph: canPublishPin,
  resolveGraph: (_actor, pin) => ({ pin, content: store.kernels.pointer.typed.read(pin) }),
})

const { values } = openUnique({ target: result.target, content: result.content })
```

宿主提供 `actor`，包含 `userId`、`workspaceId` 和可选的 `taskId`。授权回调另收到 `target`、`includeSource` 及单元格身份或图对象的 `pin`。实时读取须同时允许实际修订。同一张量的一次实时切片不能混用两个修订。撤权、缺项、替换 ID、图版本错配、其他工作区和未求值的复合内容都会中止导出。只接受固定到具体图对象的引用，每层授权由宿主明确提供。

`content` 是应交付的文件字节。`digest`、`receipts` 和 `losses` 留给本机复查。读者只使用文件。源目录、用户 ID、字段名、相邻值和图对象定位信息不会复制到制品。可选的 `includeSource: true` 只为导图增加来源标识散列和实际修订号，便于比对相同来源。相同身份会得到相同散列，需要阻止关联时保持默认关闭。

## 保真与降级

| 文件 | 可离线读取的内容 | 交付前须确认 |
| --- | --- | --- |
| .um | 原 UniMap JSON 包装，原生代码、公式、普通值节点，代码保留语言与逐字换行 | 无 |
| HTML | 代码原文、语言、普通值 | 有公式时确认 `formula.source` |
| SVG | 静态文字，代码按行绘制 | 有公式时确认 `formula.source`，有代码时确认 `code.layout` |
| PDF、DOCX | 可打印页面或可重新排版的文字，长代码行会换行 | `page.layout` 以及适用的 `code.layout`、`formula.source` |

静态组件将公式保留为 LaTeX 原文。每次交付前展示 `LOSS_NOT_CONFIRMED` 错误里的 `losses`，由用户确认后再把对应代码放入 `acceptedLosses`。读取旧独立代码块使用 `@uni/presentation` 的 `inspectBlock`。生成和阅读过程都不执行代码。导图可在 UniMap 打开，`openUnique` 用于核对本次交付的原始制品。编辑后的导图和外部导图应使用 UniMap 解析器重新选择内容。

## 复验

在构建好工作区的环境中按[分页工具链](paged-export.md)准备本地 Chromium、Python 和依赖。独立进程读回测试先关闭数据库，移走源库和工作目录，再阻止网络连接。HTML 和 SVG 检查转义，PDF 用 PDFium，DOCX 用 python-docx 读回，导图使用 UniMap 的编解码器。

```sh
cd packages/uniengine
node_modules/.bin/tsc -p tsconfig.json
node --test --test-concurrency=1 test/uniqueCells.test.ts test/docExport.test.ts test/pagedExport.test.ts
```

## 在 UniMap 中编辑引用

在 UniStorage 中选定一个已保存的单元格，选择公式或代码格式。代码语言和多行源码会一起保存。点击「复制单元格引用」，粘贴到 UniMap 画布。也可以从「插入表视图」选择切片，并在只选中一行和一列时勾选「作为单元格引用」。

连接提供元素标识的服务后，每份引用可以单独选择「固定当前版本」。固定视图以导图内保存的选区为准。要更新到新修订，打开该视图的选区编辑界面，核对版本后保存。取消固定则恢复跟随当前数据。目标被删除或数据不可用时保留原有缓存，不会静默绑定后来复用位置的另一个元素。旧服务只有行列 ID，升级后在第一次成功取回选区时绑定元素 ID。已保存的缓存不代表新的发布授权。

隔离复验可运行 `python3 -I -B vscode-unimap/test/cellReferences.py`，使用合成数据、独立 VS Code 用户目录和不接触系统剪贴板的粘贴事件。

## 断网与执行权限复查

`node --test test/offlineForms.test.ts` 在两个宿主已经运行时撤销联网和用户代码执行权限，阻止 Node 进程建立网络连接。测试从快照提取同一修订并交换行列，检查 .um、HTML、SVG 的冻结回执，再编辑导图、使用固定 Lean 构造校验带符号的二面角并将所选内容写回索引。需要本机已安装的仓库指定 Lean 工具链。测试还检查删除和撤权的错误路径。

公式原文中的普通矩阵和对齐环境可以使用双反斜杠分行。只有形状一致、没有其他反斜杠命令的行可按此规则识别。包含本地路径、共享目录或内部锚点的内容仍会停止交付。无法与共享目录可靠区分的复杂公式也可能被拒绝，原文保留在源库。
