# 在 UniMap 与 UniDit 中编辑同一类型

对应 [I2 · #36](https://github.com/Phenol1145/Union/issues/36)。在同一个 VS Code 窗口里启用本分支的两个扩展，连接支持 `unidit.editor` 的 UniEngine。将 `unidit.serverUrl` 留空即可沿用 `unimap.serverUrl`。只有网关配置相同时，UniDit 才会沿用 UniMap 的网关令牌。两端的工作区也必须相同。

## 日常编辑

1. 执行「UniMap: 编辑节点类型」，或在 UniDit 侧栏选择「编辑类型」。同一窗口重复打开会定位到原标签页。侧栏的添加与编辑字段也会定位到这里。
2. 在同一目录中查找名称、标识或字段。可以直接输入值、引用已有实例、新建实例、从模板构造或留待补全。候选说明会标明目标类型、匹配原因及可用组件。重复角色、非法日期、数值越界等问题会在字段旁显示。
3. 「提取模板」先打开预览。确认会将模板写入当前草稿，取消不改变字段。更改显示名保留类型 ID，角色相同的字段保留原来的颜色和 Anki 字段映射。报告、问答卡等组件按 ID 和版本选择，表格及代码组件要求相应内容类型。
4. 点击保存或在编辑器内按 Ctrl+S，macOS 使用 ⌘S。保存只针对当前类型。切换到文本或侧栏后，快捷键由当前焦点处理。旧网关缺少共享方法时仍能使用旧入口，旧入口不提供这套跨插件恢复保证。

实例范围由受信宿主创建 `UniditSidecarEngine(kernels, { editorScope })` 时指定。将这个实例与同一组 `kernels` 传入 `UniGateway.createDefault`。只在允许共享同一授权范围的客户端之间复用网关。范围内的读授权固定工作区、选区、依赖和修订。更改权限时提升授权代次。标准配置的实例列表为空，客户端不能在 RPC 中自行授权。当前支持从 `Torsion@1` 样本提议模板字段，确认模板不会向 Lean 登记构造函数。

## 保存、恢复与回退

| 界面状态 | 已发生的操作 | 处理方法 |
| --- | --- | --- |
| 有未保存的更改 | 扩展宿主收到的草稿按网关、工作区与稳定类型 ID 分开保存 | 切换类型后可继续编辑，重开时选择恢复或放弃 |
| 语义已保存，文件待修复 | 注册表、图修订与文件任务已在 SQLite 中提交，部分文件尚未读回确认 | 检查提示中的文件、权限与磁盘空间。排除原因后点击「重试文件写入」，沿用原修订 |
| 版本冲突 | 当前输入与新的工作区修订不一致 | 先保留要复用的内容。核对后放弃这份草稿，按最新版本重做修改 |
| 已保存 | 当前请求的工作区、类型、修订和草稿版本均匹配，两个文件已完成 | 对应版本的草稿清除，等待期间继续输入的新版本保留 |

恢复文件是扩展本机存储目录 `type-drafts-v1/` 下的未加密 JSON。路径使用摘要，文件权限按宿主平台生效。草稿写入失败会提示错误。异常退出前尚未到达宿主的输入无法保证恢复。本轮验证范围为本机桌面 VS Code。

引擎分别更新 `UniDit/types/<id>.ud` 和 `UniMap/node-types.umt`。写入前在工作区的 `.unimap/type-editor-backups/<revision>/` 留下原文件副本和 SHA-256 清单。原来缺失的文件会留下缺失记录。第三方程序仍可能直接修改文件，出现差异时先核对原件。文件投影和本机草稿都可能包含私有内容，请按工作区数据保护。

需要回看旧内容时，先停止同一工作区的写入，另存当前文件与数据库，再在副本上核对清单中的目标和摘要。可从备份提取对应类型，在当前修订上重新提交。整份 `.umt` 可能包含其他类型的新编辑，直接覆盖会丢失这些更改。文件备份仅用于文件级回退。整库迁移与还原见 [#38](https://github.com/Phenol1145/Union/issues/38)。

## 复验

在仓库根目录使用 Node 24 与 pnpm 11。浏览器测试另需 Python Playwright 及本地 Chromium。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter './packages/*' -r run build
node --test packages/uniengine/test/sharedTypeEditor.test.ts
pnpm exec vitest run tests/sharedTypeCatalog.test.ts
pnpm --dir vscode-unimap test
pnpm --dir vscode-unidit run compile
(cd vscode-unidit && node --test out/tests/*.test.js)
python3 vscode-unimap/test/sharedTypeWebview.browser.py
```

真实宿主验收使用临时用户目录、临时扩展目录、模拟钥匙串和只监听回环地址的鉴权网关。使用两个开发扩展路径，不安装到常用配置。用有颜色、连线和 Anki 映射的测试类型依次打开两个命令，修改名称，切换到另一类型、侧栏及文本，验证只存在一个编辑器且文本保存不提交类型。用获准实例预览并确认模板，选择报告组件。

仅在空白测试库中，将备份目录位置暂时占用为普通文件，保存后检查待修复状态和原文件内容。移开占位文件，重试并核对组件、字段、样式和映射。用另一个客户端提交同一类型，原窗口应显示冲突。最后修改名称，等本机草稿落盘后强退测试进程。复用同一测试配置重开并主动恢复，保存后确认草稿清除。

## 隔离宿主实测

2026-12-19，macOS 桌面 VS Code 1.151.1，UniMap 0.6.8，UniDit 0.5.2。先按上方步骤构建包和 UniDit。使用本机 VS Code 与能在隔离模式中导入 Playwright 的 Python 3。若安装位置不同，用 `VSCODE_EXECUTABLE` 指向本机 Code 可执行文件。

```sh
pnpm run build:vscode
(cd vscode-unimap && node esbuild.mjs)
python3 -I vscode-unimap/test/shared-host/host.py
```

[测试启动器](../../vscode-unimap/test/shared-host/host.py)使用临时用户目录、模拟钥匙串、内存密钥存储和仅监听本机的鉴权网关。两次启动只复用本轮的临时配置。检测到系统认证窗口或无法读取窗口所属程序时停止。脚本不安装扩展，也不打开用户工作区。

| 操作 | 本次观察 |
| --- | --- |
| 通过 `unimap.editNodeTypes` 与 `unidit.types.edit` 打开 Alpha，切换到 Beta 再切回 | 始终只有一个共享标签页，改名草稿保留 |
| 在文本字段搜索 `Example observation`，新建字段并输入保留角色 `sorry` | 文本字段不显示二面角实例。新字段旁提示错误，无法保存。修正为 `measurement` 后错误清除 |
| 选择 `Torsion` 后再搜索，检查授权理由和 −4500 的百分之一度预览 | 只出现一个兼容候选。选择 `M1@1`，取消提取后仍为两个字段。确认后才补充 `atom` 等字段，保存前没有写入请求 |
| 提取获准实例的模板并选择报告组件，暂时阻断文件备份 | 出现修复按钮，旧投影和草稿保留。排除故障后按原修订写入，样式和 Anki 字段保留 |
| 单独关闭 Alpha 的共享编辑写入 | 可以重新读取，保存显示关闭原因。图修订和文件名称未变，新草稿仍在 |
| 强制结束测试进程并用同一配置重开 | 先显示已保存内容，手动恢复后取回未保存名称。重新启用并保存，`.ud` 和 `.umt` 的名称一致，`.umt` 仍引用 `M1@1`，草稿清除 |

这份脚本验证 [#23](https://github.com/Phenol1145/Union/issues/23) 的共享会话及 [#38](typed-views.md) 的逐项停用。前述文本焦点、快捷键和另一客户端的并发编辑仍由各自的测试或手动步骤核对。
