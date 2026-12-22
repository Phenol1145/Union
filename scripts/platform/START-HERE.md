# UniGateway 2.0.0 · macOS Apple 芯片

这个目录包含本机管理台、命令行、自带的 Node.js 24.14.1、两个引擎的签名离线包和两个可选视图。解压后保持目录完整。先对照 GitHub Release 附件的 SHA256SUMS 核对下载文件。也可以在本目录执行 `shasum -a 256 -c SHA256SUMS` 逐项复核。发行目录未做 Apple 开发者签名或公证。请遵守本机软件运行策略。

## 第一次运行

1. 在本目录的终端运行 `./unigateway serve --open`。也可双击 `UniGateway.command`。保留终端，浏览器将打开仅在本机可用的管理台。若链接过期，在另一个终端进入本目录并运行 `./unigateway link`。链接只能使用一次，请勿分享。
2. 选“知识管理”单独运行 UniDataEngine，选“科研计算”运行两个引擎，或选“自动化”仅安装 UniFlowEngine。核对计划并确认。可选 UniStorage 与 UniMap 面板会保存到受管目录，供兼容的视图宿主挂载。安装面板不会修改 VS Code。
3. 在“服务与健康”查看服务和能力。Lean 4.36.0 是可选工具，未配置时显示“部分能力不可用”，仍可处理本地资源和制品。执行端自检在隔离的 QuickJS 中运行固定的算术样例。
4. 停止管理台请在启动它的终端按 Control+C。重开后自动启动已安装的本地引擎。会话和临时授权不会保留。

默认状态目录是 `~/.union/console`。使用环境变量 `UNI_CONSOLE_STATE_DIR` 可指定独立目录，请在各个终端使用相同设置。管理台与业务 RPC 使用不同的回环端口。管理链接和客户端文件均应私密保存。默认用户和工作区均为 `local`。安装不授予业务权限，也不会扫描个人 Vault、切换工作区或安装 VS Code 扩展。

## 在另一个终端管理

```sh
./unigateway status
./unigateway plan install unidataengine uniflowengine
./unigateway apply PLAN_ID
./unigateway probe unidataengine
./unigateway stop uniflowengine
./unigateway start uniflowengine
./unigateway logs --output ./events.json
```

把 PLAN_ID 替换成刚预览的计划号。已安装时无需重复安装。可用 `plan repair` 检查并重装修复，`plan rollback` 返回保留的上一版，`plan remove` 卸载受管包并保留数据。回退前先停写并分别保全旧工作区和新增内容。本版首次安装只有一个正式运行时版本。如管理程序自身损坏，可用重新核验的同版完整目录启动，保持状态目录不变。中断的受管更新会在启动时检查恢复日志。不要删除原目录或覆盖数据文件。

## 使用边界

- 本机包支持资源快照、图与张量引用、选区与 .um 双向转换及受限 JavaScript 代码格。引用由客户端提交，后台工作会话按操作号领取。编辑、预览和导出不会执行代码。
- 本机包没有预置联网提供者、模型密钥、外部工作流或远端账户。网络来源和远端实例要由部署者在私有配置中指定。普通业务会话无法调用管理命令。活动任务由调用者、工作区和任务 ID 共同约束。
- Activepieces 社区版、工作台、身份和技能适配器、PDF 工具链及 VS Code 扩展按需另配。业务网关不替换原 VS Code 所用的兼容服务地址。不要把现有插件的 serverUrl 直接指向管理端口。
- [完整说明与回退](https://github.com/Phenol1145/Union/blob/v2.0.0/docs/guide/union-2.md) · [客户端和管理授权](https://github.com/Phenol1145/Union/blob/v2.0.0/packages/gateway-console/README.md) · [真实双向流程](https://github.com/Phenol1145/Union/blob/v2.0.0/deploy/activepieces/transfer.md)

许可和来源见 LICENSE 和 licenses 目录。
