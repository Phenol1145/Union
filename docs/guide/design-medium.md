# 从三项 Medium 生成独立 SVG

这是 [#17 专用工具迁移](https://github.com/Phenol1145/Union/issues/17) 的 UniDesign 首个无界面样例。给出标题、宽度和高度，脚本会保存画板，关闭数据库，重新打开并导出一张卡片。默认图案是日光和两片叶子。

## 试跑

在已构建的仓库根目录使用 Node.js 24.14 运行。初次从源码构建可按[工作流指南](./workflow-pilot.md)安装依赖并构建工作区的包。无需启动网页、VS Code、Penpot 或工作流服务。

```sh
node scripts/workflow/design-medium.mjs
```

每次运行都会新建临时目录。终端输出的 JSON 里，`path` 指向可独立打开的 `card.svg`，`width` 和 `height` 是 840 和 360，`sha256` 是制品的字节摘要。将 SVG 单独复制到另一目录，仍能看到「光合作用」和图案。需长期保留时，可用命令参数指定已有目录下的新文件名。

```sh
node scripts/workflow/design-medium.mjs ./photosynthesis.svg
shasum -a 256 ./photosynthesis.svg
```

## 在其他流程中调用

从仓库根目录的 Node.js 模块导入[转换函数](../../scripts/workflow/design-medium.mjs)。三个字段都采用[共用 Medium 约定](../../packages/unidataset/src/medium/index.ts)，调用方负责选择字段和决定交付路径。

```js
import { exportDesignBoard } from './scripts/workflow/design-medium.mjs'

const result = exportDesignBoard({
  title: { version: 1, value: { type: 'text', value: '光 & 水' } },
  width: { version: 1, value: { type: 'number', value: 720.5 } },
  height: { version: 1, value: { type: 'integer', value: 240 } },
}, './leaf.svg')
console.log(result.path)
```

| 字段 | 本样例的约束 | SVG 保留 |
| --- | --- | --- |
| `title` | 非空单行 `text`，不含首尾空白、控制符或 XML 非法字符 | 一个经 XML 转义的文本节点 |
| `width`、`height` | 各为 `integer` 或 `number`，范围 1 至 16384 像素，允许小数 | 根元素尺寸和画布范围 |

字符串 `"720"`、只有 `ref` 的指针和未约定字段都会被拒绝。可随值携带来源和版本，转换时只读取选定值。脚本不会查询原库，SVG 不含来源元数据、其他行列或工作区路径。尺寸导出为 SVG 数值，无法据此区分原来的整数和浮点类型。卡片适合短标题，字号随长度缩小，字体由阅读器提供。

## 核对与回退

[UniDesign](../../packages/uniengine/src/design/index.ts) 在临时 SQLite 中保存工程、页面和画板。重新建立连接后，脚本通过画板指针取回记录，逐项核对，再由 `design.bake` 和 `ProductExportService` 输出 SVG。关闭连接后重新读取文件，检查标题和尺寸。若引擎清理内部锚点时改变正文，脚本会中止交付。

校验通过后，脚本在同一文件系统用硬链接创建目标文件。已有同名文件会报 `EEXIST` 并保持原样。目标目录需支持硬链接。正常结束或捕获错误时清理临时工程，只保留成功交付的 SVG。原有 [UniDesign 扩展](../../vscode-unidesign/) 仍可照常使用。本样例不迁移个人库，也不保留可编辑的画板数据库。

```sh
node --test scripts/workflow/design-medium.test.mjs packages/uniengine/test/unidesign.test.ts
```
