# 原 VS Code 扩展验收

[研究工作流](../../../docs/guide/research-workflow.md)和[专业工具](../../../docs/guide/professional-workflow.md)可在浏览器中试用。下面的检查分别启动每个原扩展，确认仍能从 VS Code 执行对应操作。

## 复验

使用 Node.js 24、Python 3 和 Python Playwright。先按[工作流指南](../../../docs/guide/workflow-pilot.md)安装依赖并构建工作区各包。桌面测试需要可用的图形会话和本机回环端口。默认使用 macOS 的 VS Code，可用 `VSCODE_EXECUTABLE` 指定桌面程序的可执行文件。测试不会安装 VSIX。

在仓库根目录运行以下命令。各扩展用自己的构建脚本和测试集。UniDit 的测试会在本机启动临时 HTTP 服务。UniAnki 的清单未定义 `test`，因此单独运行其 HTML 校验和测试文件。

```sh
(
  set -e
  for ext in unimaterials unidataset unisearch unidoc unidesign unichem unilab unitime unimanager
  do
    (cd "vscode-$ext" && npm test)
  done
  for ext in unidit unikeys
  do
    (cd "vscode-$ext" && npm run compile && npm test)
  done
  (cd vscode-unipapers && npm run typecheck && npm run build && npm test)
  (cd vscode-unicards && npm run compile && node scripts/verify-html.mjs && node --test tests/*.test.mjs)
)
```

运行全部桌面测试，或只传需要复验的插件 ID 末段。

```sh
python3 scripts/workflow/native-host/run.py
python3 scripts/workflow/native-host/run.py unistorage
python3 scripts/workflow/native-host/run.py unidata unidit unikeys
```

另可在编译两个插件后运行以下共存检查。它会新建两个隔离配置，分别加载 UniStorage 与 UniData、仅加载 UniStorage。脚本验证原工作台、两种查询控制台和数据集编辑器的实际标签页，以及旧命令指向的编辑器。网关地址设为不可用的本机回环端口。读写和查询结果由上方的独立宿主测试覆盖。

```sh
node vscode-unimaterials/scripts/check-coexistence.cjs
```

[启动脚本](run.py)为每个扩展单独创建临时用户配置和扩展目录，同次运行共用临时 HOME、合成工作区及独立数据库。VS Code 使用内存凭据，macOS 启用模拟钥匙串。关闭 AI 功能、Git、遥测和自动更新，将浏览器代理指向不可用的回环端口。Playwright 只连接新配置发布的调试端口。

[宿主用例](runner.cjs)核对原扩展路径、清单、工作区和服务器配置，再调用原命令。涉及网关的用例同时验证界面或文件结果和关键 RPC 的成功响应。[回环测试服务](fixture.mjs)只允许一组本地方法，调用独立 UniEngine。UniSearch 的查询和阅读响应使用固定合成样本。服务不转发互联网请求，不开放任意 RPC、WebSocket 或远程同步。未开放的辅助方法按离线状态处理。

## 覆盖的原入口

| 插件 ID | 目录 | 命令 | 行为断言 |
| --- | --- | --- | --- |
| `union.unistorage` | `vscode-unimaterials` | `unistorage.openDataset` | TableDB 在浏览与编辑时用 Enter / Shift+Enter 向下 / 上插行，用 Tab / Shift+Tab 向右 / 左插列。验证方向键移动、Shift+方向键交换行列、焦点与对齐、输入法与控件边界、右下角公式预览、自动同步后 Esc 恢复及重载 |
| `union.unidata` | `vscode-unidataset` | `unidataset.openQueryConsole` | 运行只读 SQL，结果为 42，并可存为数据表 |
| `union.unidit` | `vscode-unidit` | `unidit.extractAndBind` | 在四步向导中选择当前选区、目标文件、slot 和单向手动绑定。目标只含第 2 行，前后两行均不进入目标 |
| `union.unikeys` | `vscode-unikeys` | `unikeys.hintJump`、`unikeys.hintExit` | 在文本编辑器中调用 `type`。提示模式消费首键，退出后字符进入正文 |
| `union.unisearch` | `vscode-unisearch` | `unisearch.openBrowser` | 输入查询并按回车，点击唯一合成结果，阅读格式化摘录 |
| `union.unipapers` | `vscode-unipapers` | `unipapers.insertExcerptToEditor` | 用带页码、标题和批注的摘录替换 Markdown 选区，保留相邻行 |
| `union.unianki` | `vscode-unicards` | `unianki.openBrowser` | 填写卡片正反面并保存，分别用无匹配和匹配条件重查，得到 0 和 1 条 |
| `union.unioffice` | `vscode-unidoc` | `unidoc.openOfficeFile` | CSV 和 XLSX 均从 42 改为 56，保存后从磁盘回读公式与其他单元格，XLSX 的第二张工作表保持原样 |
| `union.unidesign` | `vscode-unidesign` | `unidesign.openStudio` | 保存画板新名称，核对选择器和写入响应 |
| `union.unichem` | `vscode-unichem` | `unichem.openWorkbench` | 打开 SrTiO₃，核对结构、密度，切换 2×2×2 边界，检查重算后的 XRD 谱线及峰表 |
| `union.unilab` | `vscode-unilab` | `unilab.openWorkbench` | 查看合成追踪记录并切换到分析页，调用计数为 1 |
| `union.unitime` | `vscode-unitime` | `unitime.openWorkbench` | 从时钟切到事项树，核对回读的活动名和面板可见性 |
| `union.unimanager` | `vscode-unimanager` | `unimanager.openWorkbench` | 从看板切到列表，同一条合成任务在两种视图中均可见 |

测试结束后清理临时实例。日常入口仍是各自原命令。此项验收不覆盖个人资料库、真实 Zotero、PDF 页面标记、LibreOffice 转换、外部检索、跨窗口同步、生产密钥或 VSIX 分发。单个扩展的通过结果只对应表中所述的操作。
