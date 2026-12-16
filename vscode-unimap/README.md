# UniMap VSCode 扩展（思维导图薄客户端）

UniMap 是 Union 统一生产力操作系统中的**纯思维导图薄客户端（Thin Client）**。

宿主不再进行任何本地文件直接读写与繁重计算：导图文件（`.um`）的解析、双向目录拆分、节点重命名与层级渲染全部经由统一网关客户端（`@uni/gateway-client`）与底座内核 `UniEngine` 交互。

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
