# Union 2.0.0 扩展离线包

扩展声明的兼容范围为 VS Code ^1.85.0，本次桌面验证使用 1.151.1。先在独立测试配置和工作区副本核验扩展。安装前用 SHA256SUMS 检查每个文件。应用数据和后端服务需独立配置。

解压后在当前目录执行 `shasum -a 256 -c SHA256SUMS`，检查全部 19 行均为 OK。打开隔离的 VS Code，使用“扩展”视图右上角菜单中的“从 VSIX 安装”选择文件。此包仅含 VS Code 扩展。需要网络、模型或执行能力时，须先配置 UniGateway 和相应引擎的权限。

扩展包 `union.union` 仅声明以下 13 个成员。离线环境请先从本压缩包安装各成员的 VSIX，再安装聚合包，避免尝试从扩展市场补齐成员。

- UniMap、UniKeys、UniAgents、UniOffice、UniStorage
- UniPapers、UniDit、UniMCP、UniAnki、UniLab
- UniDesign、UniManager、UniSearch

另行选择安装 UniChem、UniData、UniIdentity、UniSkills 和 UniTime。UniMCP 的界面名称为 UniConsole。UniStorage 使用原有的 union.unistorage，UniData 继续使用独立标识 union.unidata。

两者同时启用时，UniData 负责原有的 unidataset.* 共用命令。UniStorage 可使用 unistorage.openDataset 和 unistorage.openQueryConsole。单独启用 UniStorage 时仍可使用原有的数据集命令。

extensions.json 列出了扩展标识、版本、入口和上版版本。回退前另存升级后写入的数据，关闭测试实例，再在同一隔离配置恢复原来的扩展版本和工作区副本，并核对回执与新数据。旧版 UniStorage 和 UniData 会重复注册同一编辑器，请在旧版中仅启用其中一个。旧版扩展及工作区没有打入本下载包。
