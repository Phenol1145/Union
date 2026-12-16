# Spec: Uni-cli 与活跃 Server 实例控制面 (Active Server Discovery Plane)

## 1. 目标与背景 (Goal & Context)
在 Union 统一生产力体系中，VSCode 插件已经全面 Thin Client 化（只负责视图与前端交互），所有的文件 IO、多维数据库、指针 MMU 与 Agent 运行时均由 `UniEngine` 内核服务承载。
目前存在的痛点：
1. **进程绑定脆弱**：如果 Server 依附于 VSCode 启动，关闭窗口或 Reload Window 将导致 Server 意外被杀，中断后台 Agent 或其他窗口的连接。
2. **缺乏统一全局实例发现**：多个 VSCode 插件（Unimap, Uniagents, Unipapers, Unidoc, Unidit 等）需要手动配置 `serverUrl`，不能自动感知本地正在运行的 Server。
3. **缺少独立底层控制面**：缺少在 VSCode 外部对 Server 实例进行独立启停、多实例创建、健康监测、活跃实例切换的命令行工具。

本规范定义 `packages/uni-cli`（可作为系统 `uni` 命令），建立底层控制面与统一的服务实例发现协议（Discovery Protocol），让 VSCode 薄客户端插件实现零配置自动链接。

---

## 2. 总体架构 (Architecture)

```
┌────────────────────────────────────────────────────────┐
│                      用户 Shell                        │
│   $ uni server start --port 47290 --vault ~/.unimap    │
│   $ uni server list                                    │
│   $ uni server use <instanceId>                        │
└────────────────────────────────────────────────────────┘
                           │
                           ▼
┌────────────────────────────────────────────────────────┐
│                   packages/uni-cli                     │
│  - 守护进程/后台进程生命周期管理 (PID / 子进程分离)     │
│  - 注册表状态管理: ~/.union/instances/<pid>.json       │
│  - 活跃指针维护:   ~/.union/active-server.json         │
└────────────────────────────────────────────────────────┘
                           ▲
                           │ 实例状态监听 / 发现读取
                           │
┌──────────────────────────┴─────────────────────────────┐
│               packages/gateway-client                  │
│  统一发现解析链:                                         │
│  1. 显式配置 options.serverUrl (或 VSCode 配置)        │
│  2. 环境变量 process.env.UNI_SERVER_URL                │
│  3. 活跃实例 ~/.union/active-server.json               │
│  4. 默认兜底 http://127.0.0.1:47290                     │
└────────────────────────────────────────────────────────┘
```

---

## 3. 实例发现协议 (Discovery Protocol Specification)

### 3.1 状态存储目录结构
统一在用户主目录建立状态目录：`~/.union/`（权限 `0700`）：
```
~/.union/
├── active-server.json         # 当前系统默认活跃的 Server 描述指针
└── instances/                 # 各个存活进程的实例清单
    ├── 12345.json             # 命名为 <PID>.json
    └── 67890.json
```

### 3.2 实例状态描述格式 (`ServerInstanceMeta`)
```typescript
export interface ServerInstanceMeta {
  id: string;              // 唯一实例 ID（例如: inst_47290_12345）
  pid: number;             // 进程 PID
  host: string;            // 监听 Host（例如: 127.0.0.1 或 0.0.0.0）
  port: number;            // 监听 Port（例如: 47290）
  serverUrl: string;       // 访问入口 URL（例如: http://127.0.0.1:47290）
  wsUrl: string;           // WebSocket 事件通道（例如: ws://127.0.0.1:47290/ws）
  vaultRoot: string;       // 当前挂载的物理 Vault 根目录
  startedAt: string;       // ISO 8601 时间戳
  token?: string;          // 鉴权 Token（可选）
  version: string;         // UniEngine 版本
}
```

### 3.3 活跃实例自愈探测
任何客户端或 CLI 在读取 `~/.union/active-server.json` 或遍历 `instances/` 时：
1. 检查 `pid` 是否存活（`process.kill(pid, 0)`）。
2. 发起 HTTP GET `${serverUrl}/health` 探针（超时 500ms）。
3. 若 PID 已死或探针失败，自动清理陈旧状态文件，保证注册表零残留。

---

## 4. `uni-cli` 命令集与行为规范

### 4.1 命令矩阵
- `uni server start [options]`
  - 参数：`--port <number>`（默认 47290，若被占用自动提示或递增）、`--host <ip>`（默认 127.0.0.1）、`--vault <path>`、`--daemon`（分离后台运行）、`--name <id>`。
  - 行为：启动 `UniEngineServer`，写入 `~/.union/instances/<pid>.json`，若是第一个运行实例自动设置为 `active-server.json`。
- `uni server stop [id|pid|all]`
  - 行为：发送安全停机信号（`SIGTERM`），清理实例描述文件；若停止的是当前活跃实例，从剩余健康实例中选取或清理 `active-server.json`。
- `uni server list [--json]`
  - 行为：表格化输出所有存活实例：`ID | PID | URL | VAULT | HEALTH | ACTIVE`。
- `uni server use <id|port>`
  - 行为：显式将指定端口或实例 ID 设置为全局活跃（原子写入 `active-server.json`）。
- `uni server status`
  - 行为：快速输出当前活跃实例的健康指标与连接信息。

---

## 5. 客户端与 VSCode 插件联动规范
1. **SDK 升级**：`@uni/gateway-client` 新增 `resolveActiveServerUrl()` 纯异步解析函数，优先读取 `~/.union/active-server.json`。
2. **VSCode 插件零配置感知**：
   - 插件中 `unimap.serverUrl` 默认为空（或 `"auto"`）。
   - 为空时，通过 GatewayClient 自动感知当前活跃 Server；
   - 当用户在终端中执行 `uni server use` 时，文件被修改，插件通过文件监视或轮询无缝热重连新活跃 Server。
