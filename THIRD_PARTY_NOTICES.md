# 源码来源与许可

本表记录 Union 使用的上游源码、改写部分及构建时生成的第三方资源。完整的依赖版本见 [pnpm-lock.yaml](pnpm-lock.yaml)。各组件保留原有的源码头、版权和许可声明。

| 来源 | 在 Union 中的用途 | 署名与许可 |
| --- | --- | --- |
| [OneLook](https://github.com/QingJ01/onelook) · [开发基线](https://github.com/QingJ01/onelook/commit/5d633b1f10ad8b3bee1b6fc35a4e7602fcffa34a) | [Web 应用](src)、[编辑器](src/components/editor)、[导入导出](src/services)、[资源](public)及配套文档沿用并扩展了上游实现。UniMap 的 Webview 使用这一前端。 | QingJ 与 Unimap Contributors · [MIT](LICENSE) |
| [Pi v1.5.2](https://github.com/earendil-works/pi/tree/v1.5.2/packages) | [Union 集成的运行时](packages/pi-agent)使用 agent 循环、精简的 AI 流处理和 JSON Schema 校验。修改包括包内导入、类型解耦和默认流注入。[实现说明](packages/pi-agent/README.md)列明了各目录与上游的对应关系。 | Mario Zechner · [MIT](packages/pi-agent/LICENSE) |
| [TypeBox](https://github.com/sinclairzx81/typebox) · [Pi 中的来源](https://github.com/earendil-works/pi/tree/v1.5.2/packages/schema/src) | Pi 校验器中的[格式检查](packages/pi-agent/src/schema/formats)与[类型转换](packages/pi-agent/src/schema/coerce.ts)沿用或改写了 TypeBox 1.3.27 的实现。构建工具参数时另用 npm 依赖 `typebox`。 | Haydn Paterson · [MIT](packages/pi-agent/THIRD_PARTY_NOTICES/typebox-LICENSE) |
| [KityMinder 布局算法](https://github.com/fex-team/kityminder/tree/dev/src/layout) | [UniMap 布局模块](packages/unimap-engine/src/layout)将树形、文件树、鱼骨、思维导图和天盘布局改写为 TypeScript 纯函数。 | FEX, Baidu · [BSD-3-Clause](THIRD_PARTY_NOTICES/kityminder-LICENSE) |
| [Mermaid](https://github.com/mermaid-js/mermaid) · [npm 12.3.0](https://www.npmjs.com/package/mermaid/v/12.3.0) | [UniMap 构建脚本](vscode-unimap/esbuild.mjs)从已安装的依赖复制浏览器运行时和许可，供 [Mermaid 编辑器](vscode-unimap/src/mermaidEditor.ts) 离线使用。打包文件含上游依赖声明。 | Knut Sveidqvist · [MIT](THIRD_PARTY_NOTICES/mermaid-LICENSE) |

## 类型与视图的运行依赖

[Lean 4.36.0](https://github.com/leanprover/lean4/tree/v4.36.0) 由 Lean 开发团队按 Apache-2.0 许可发布。[类型校验服务](docs/guide/type-kernel.md) 调用宿主安装的工具链。仓库只提供 Union 的校验模块和版本声明。

[Vue 3.5.26](https://github.com/vuejs/core/tree/v3.5.26)（Yuxi You，MIT）和 [jsonc-parser 3.3.1](https://github.com/microsoft/node-jsonc-parser/tree/v3.3.1)（Microsoft，MIT）通过 pnpm 提供，分别用于[文档树渲染与模板定位](docs/guide/presentation.md)。

[htmlparser2 10.1.0](https://github.com/fb55/htmlparser2/tree/v10.1.0)（Chris Winberry，MIT）通过 pnpm 提供，用于[独立读回 HTML 和 SVG](docs/guide/doc-export.md)。

[分页导出](docs/guide/paged-export.md)使用宿主安装的 [Playwright for Python](https://github.com/microsoft/playwright-python)（Apache-2.0）和 Chromium 生成 PDF，通过 [pypdfium2](https://github.com/pypdfium2-team/pypdfium2)（BSD-3-Clause 或 Apache-2.0，PDFium 及其依赖保留各自许可）和 [python-docx](https://github.com/python-openxml/python-docx)（MIT）读回制品。版本见[可选依赖清单](packages/uniengine/bin/requirements-paged.txt)。独立验收另调用 Poppler 与 LibreOffice。仓库不分发这些程序、源代码副本或系统字体。

## 扩展的原有署名

| 模块 | 许可文件 |
| --- | --- |
| Union 扩展包 | [Uni- Family Authors](vscode-union/LICENSE) |
| UniDit | [Unidit Contributors](vscode-unidit/LICENSE) |
| UniOffice | [Uni- Ecosystem](vscode-unidoc/LICENSE) |
| UniMCP | [Kilo](vscode-unimcp/LICENSE) |
| UniPapers | [Zotero Studio](vscode-unipapers/LICENSE) |

## Union 2 网关和宿主

[ws 8.23.4](https://github.com/websockets/ws) 由 Einar Otto Stangvik、Arnout Kazemier、Luigi Pinca 和贡献者按 MIT 许可发布。UniGateway 用它接收经过授权的事件订阅。包由 pnpm 安装，发行物应随附依赖的许可文本。

[Cordis 4.0.0-rc.16](https://github.com/cordiverse/cordis/tree/main/packages/core) 由 Shigma 和贡献者按 MIT 许可发布。两个引擎通过独立上下文管理插件与服务。依赖由 pnpm 提供，版本固定在锁文件中。

[Cordis 许可原文](THIRD_PARTY_NOTICES/cordis-LICENSE)取自[上游 LICENSE](https://github.com/cordiverse/cordis/blob/main/LICENSE)。[QuickJS Emscripten 0.31.0](https://github.com/justjake/quickjs-emscripten)用于受限 JavaScript 执行。发行包包含 QuickJS、封装和 WASM 构建的许可及署名。

macOS 离线版随附 [Node.js 24.14.1](https://github.com/nodejs/node/tree/v24.14.1) 运行时以及该版本的 [LICENSE](https://github.com/nodejs/node/blob/v24.14.1/LICENSE)。发行目录的 licenses 文件夹还包含参与打包的依赖声明。Activepieces 社区版通过单独配置的镜像运行，仓库不包含其源码副本或镜像。
