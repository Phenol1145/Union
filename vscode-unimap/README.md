# UniMap VSCode 扩展（思维导图薄客户端）

UniMap 在 VS Code 中提供导图画布、侧栏、节点类型编辑器和 Mermaid 双栏预览。打开 Vault 内的导图时，扩展通过 UniEngine 网关读写。直接打开 Vault 外的本机导图时，扩展将修改保存到原文件。

侧栏显示当前导图和未保存状态。发生外部修改时，可以先把草稿另存为副本，再读取更新后的原件。

从「管理类型…」或 UniDit 的「编辑类型」打开[共享类型编辑器](../docs/guide/shared-type-editor.md)。每个字段只有一个「类型」栏，可检索整数、日期、概念、表格等选项。原有组合约束会显示为一个选项，例如「概念（正文为文本）」。更改字段名称会保留它的约束。选择「不限类型」清除类型约束，选择「显式空值」要求填写 `null`，能否省略由「数量」决定。保存只提交当前类型。

直接关闭文件或意外退出后，用相同的本机配置重新打开导图或类型编辑器，核对草稿再决定是否恢复。草稿以未加密 JSON 存在扩展的本机存储目录。画布和旧网关的整份 `.umt` 草稿使用 `recovery-v1/`。共享面板按网关、工作区和类型 ID 将草稿保存在 `type-drafts-v1/`，不会自动导入旧稿。旧网关缺少共享编辑接口时仍打开原编辑器。

> **架构声明**：  
> 原先混合在 UniMap 中的多维数据库、多维表格（Tables）、网络图谱（Graphs）、代码切片与文献摘录功能已彻底解耦剥离至独立的 **`vscode-unidataset`** 插件。UniMap 专注且纯粹地服务于思维导图沉浸创作。

---

## 核心特性

- **纯粹思维导图创作**：
  - 支持 `.um` 格式的富文本、LaTeX 数学公式、彩虹分支与无限画布渲染；
  - 侧边栏「导图」树无缝映射当前挂载 Vault 的完整目录拓扑；
  - 支持将脑图子节点一键拆解为独立子导图目录（`unimap.splitNodeToFolder`），或将文件夹转换为导图。
- **零配置服务自动发现 (Zero-Config)**：
  - 插件配置 `unimap.serverUrl` 默认设为 `auto`；
  - 启动后自动通过统一底层控制面协议探测 `~/.union/active-server.json` 与环境变量，免配置直连当前活跃的 UniEngine Server 实例；
  - 当通过终端命令 `uni server use <port>` 切换实例时，UniMap 自动动态无缝迁移，零刷新等待。
- **Vault 物理空间切换**：
  - 状态栏与命令 `unimap.switchVault` 支持在服务端注册的多个物理知识库（Vault）间热切换。

---

## 启动与使用

### 1. 通过 Uni-cli 启动底层服务
```bash
# 启动后台守护服务（挂载指定 Vault）
uni server start --vault ~/.unimap --daemon

# 查看活跃实例状态
uni server status
```

### 2. 在 VSCode 中使用
- 打开 VSCode，点击活动栏上的 **UniMap 图标** 展开思维导图树；
- 点击任意导图条目即可在主编辑区打开思维导图画布；
- 状态栏左侧实时显示当前连通的 Server 实例端口与挂载的 Vault 路径。

## 验证类型编辑与恢复

构建工作区内的包后，在仓库根目录运行 `pnpm --dir vscode-unimap exec node --import tsx --test test/shared-host/roundtrip.mjs`。测试用临时库检查关闭面板后的草稿恢复、六类值和模板的保存，以及修改字段类型后 `.ud` 和 `.umt` 中的约束。无需启动 VS Code 或网关。
