# Union 2.0.0 的 VSIX 构建与隔离验证

## 准备两个工作树

使用 Node.js 24、Python 3.9 以上、仓库指定的 pnpm 和锁文件内的 @vscode/vsce 3.9.2。分别在当前工作树和旧版 `6e747ee` 的干净副本中准备依赖与工作区包。下面的路径假定旧副本位于 `../../work/platform-6e747ee`。离线时需先备好对应 pnpm 缓存。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter './packages/*' -r run build
```

## 构建并检查

在当前仓库根目录运行。输出目录应尚不存在，脚本拒绝覆盖。UniMap 使用临时目录生成桌面 Webview，根目录存在环境文件时停止构建，以免把本地配置带入发布包。

```sh
python3 -B scripts/platform/vsix/test_pack.py
python3 -B scripts/platform/vsix/pack.py --baseline ../../work/platform-6e747ee --out ../../work/vsix-2
python3 -B scripts/platform/vsix/check-host.py ../../work/vsix-2 --files-only
(cd ../../work/vsix-2/release && shasum -a 256 -c SHA256SUMS)
```

独立下载文件为 `Union-VSIX-2.0.0.zip`。仅含 19 个新版 VSIX、安装说明、身份对照表与校验清单。基线目录及其摘要表仅供本地复验。每次重建会改变 ZIP 的时间戳，请使用该次产出的 SHA-256。

- 打包器核对 13 个聚合包成员、5 个独立项及 1 个聚合包。逐项核验发行者、原标识、版本、入口、图标、语法、CSS 资源、独立编辑器页面、PDF.js 与 Mermaid 资源。
- 运行文件从临时构建树按清单复制。归档拒绝路径越界、大小写重名、符号链接、测试与开发目录、源码映射、常见令牌格式、私钥头和本机工作区路径。该检查仅覆盖列出的规则。
- UniMap 和 UniStorage 的 `notices/DEPENDENCIES.txt` 随附运行依赖及传递依赖的名称、版本、来源、许可与声明，包含构建时可能被裁剪的依赖。ELK 来源指向 [elkjs 0.12.1](https://github.com/kieler/elkjs/tree/0.12.1)。`@vue/devtools-api` 的 npm 包遗漏许可文件，随仓库提供的副本来自 [Vue Devtools v6.6.4](https://github.com/vuejs/devtools-v6/blob/v6.6.4/LICENSE)。
- 故障演练逐项展开两个版本到不同目录，备份旧目录，切换到新版，再移走临时 UniAgents 入口。检测到摘要改变后隔离故障目录，恢复旧目录并重算全部文件摘要。

## VS Code 实机复验

仅对自己从可信工作树构建的包运行。以下命令使用 macOS 的 VS Code，其他路径可通过 `VSCODE_EXECUTABLE` 指定桌面二进制，`--cli` 指定命令行工具。两步也可合并，去掉第一条命令中的 `--files-only` 即可。

```sh
python3 -B scripts/platform/vsix/check-host.py ../../work/vsix-2 --files-only --cli '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'
python3 -B scripts/platform/vsix/check-host.py ../../work/vsix-2
```

命令行复验从空白独立配置开始，仅按本地文件安装，关闭扩展包依赖补装。依次执行基线安装、新版升级、基线降级，每一步都对照 `--list-extensions --show-versions` 的完整结果。

桌面复验使用独立 HOME、数据目录、扩展目录、空工作区、内存密钥存储和 macOS 模拟钥匙串。相关后端地址全部指向本机不可用端口，关闭真实 IPC、伴侣服务、Zotero、LibreOffice、更新检查及遥测。临时目录在进程退出后清理。

同一窗口同时激活 18 个新版功能扩展，检查命令声明及真实加载路径。再依次执行 `uniidentity.openStudio`、`uniskills.openBrowser`、`uniagents.openDashboard` 和 `uniconsole.open`，断言当前活动标签页的标题和 Webview 类型。恢复旧文件后，在独立窗口复验这四个原版本入口。旧版 UniData 和 UniStorage 存在重复编辑器注册，故旧版只验证四项入口，另对全部 19 项核验文件和 CLI 版本。

上述流程覆盖扩展制品与入口。业务数据恢复、联网委托和授权撤销由相应集成测试单独验证。这里没有发布扩展市场、修改日常用户配置或检验其他操作系统。
