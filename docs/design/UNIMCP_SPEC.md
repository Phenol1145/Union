# UniMCP 8 类执行切片、万物指针与时空演化架构设计规范 (UNIMCP_SPEC.md)

## 一、 系统定位与三大设计哲学

UniMCP 是 Union 生产力操作系统中的**智能体工具执行中枢（Agent Tool Execution & Time Engine）**。它基于以下三大核心哲学构建：

1. **8 类原子执行范式（8-Archetype PTC Runtime）**：
   通过三维正交空间（`stateful: boolean`、`batch: boolean`、`blocking: boolean`），将任何编程语言（Python / TypeScript / Bash / Shell）的代码驱动能力标准化为 8 个执行切片。
2. **万物指针对象模型（Unified Pointer Architecture）**：
   以 `@uni/unidataset/pointer` 为全局寻址 MMU，将静态数据（Data）、运行态会话（Session）与智能体实体（Agent）统一编码为唯一指针 URI，杜绝 Agent 上下文在长文本传递中的 Token 浪费。
3. **时空双向闭环（Temporal Scheduler & Self-Evolving Tooling）**：
   - **时间维度**：通过 `Scheduler`（延迟唤醒与 Cron 调度）赋予 Agent 自主时间感知，利用 `SystemReminder` 在任务完成或到期时主动叫醒 Agent 并注入状态。
   - **空间演化**：允许 Agent 在受控目录沉淀代码库（Tool Library），由静态分析器（ChainAuditor）评估权限等级（Tier 0~3），并在初次调用与变更时通过 `SystemReminder` 动态提示可用能力。

---

## 二、 8 类原子执行切片矩阵定义

| 切片编号 | 会话持久态 (`stateful`) | 提交粒度 (`batch`) | 阻塞模式 (`blocking`) | 语义与典型场景 |
| :---: | :---: | :---: | :---: | :--- |
| **Type 1** | `false` (无状态单次) | `false` (单命令) | `true` (阻塞) | **经典原子命令调用**：如读取单文件、获取单次 git diff，立即返回结果。 |
| **Type 2** | `false` (无状态单次) | `false` (单命令) | `false` (异步) | **单命令后台发射**：如触发一次文件落盘或系统广播，立即返回 Job 句柄。 |
| **Type 3** | `false` (无状态单次) | `true` (多行脚本) | `true` (阻塞) | **单次脚本沙箱**：执行一段独立的 Python/TS 复杂管道并同步收集结果。 |
| **Type 4** | `false` (无状态单次) | `true` (多行脚本) | `false` (异步) | **离线批处理作业**：提交长耗时构建/全量单测，挂载后台运行，稍后由 Scheduler 唤醒。 |
| **Type 5** | `true` (持久常驻) | `false` (单命令) | `true` (阻塞) | **REPL 交互逐行步进**：在常驻内核中执行 `import torch` 等单步探索。 |
| **Type 6** | `true` (持久常驻) | `false` (单命令) | `false` (异步) | **常驻守护控制信号**：向正在运行的服务发送单条非阻塞控制指令。 |
| **Type 7** | `true` (持久常驻) | `true` (多行代码块) | `true` (阻塞) | **标准 PTC (Program-aided Tool Calling)**：在常驻会话执行复合代码块，复用上下文变量。 |
| **Type 8** | `true` (持久常驻) | `true` (多行代码块) | `false` (异步) | **长驻自举协程任务**：在持久上下文启动长期监听或异步流，Agent 立即释放。 |

---

## 三、 万物指针空间（Unified Pointer Spaces）

所有的实体在 UniMCP 与 UniData 中具有统一的 URI 格式：

- **数据指针 (`unidata://` / `unimap://` / `tables://`)**：
  `unimap://doc/<id>?node=<nid>`、`unidataset://tables/<id>#cell=r1:c2`
- **会话指针 (`unisess://`)**：
  `unisess://repl/<kernel_id>`（持久 REPL 内核）、`unisess://job/<job_id>`（后台作业）、`unisess://stream/<stream_id>`（流日志缓冲）
- **智能体指针 (`uniagent://`)**：
  `uniagent://orchestrator/<id>`、`uniagent://worker/<type>/<id>`

---

## 四、 核心架构组件

```
vscode-unimcp/
├── src/
│   ├── execution/                 # 8 类执行切片引擎
│   │   ├── types.ts               # ExecutionContext, ExecutionResult, SessionHandle
│   │   ├── polyglotRunner.ts      # Python, Node/TS, Bash 多语言抽象适配器
│   │   ├── persistentSessionPool.ts # 常驻 REPL / IPython Kernel 会话池
│   │   └── executionMatrix.ts     # 8 类切片分派与执行中枢
│   │
│   ├── evolution/                 # 工具代码库沉淀与权限审查
│   │   ├── toolLibraryManager.ts  # .unimap/tools/ 目录探测与代码版本管理
│   │   ├── chainAuditor.ts        # AST 引用链扫描与 Tier 0~3 权限评级
│   │   └── types.ts               # ToolDefinition, SecurityTier, ToolCallGraph
│   │
│   ├── temporal/                  # 时间与唤醒中枢
│   │   ├── scheduler.ts           # 延迟定时唤醒、Cron 心跳与超时看门狗
│   │   ├── systemReminder.ts      # 动态可用库注入、Job进度报告格式化
│   │   └── types.ts               # ScheduledTask, ReminderPayload
│   │
│   └── mcp/                       # 标准 MCP 协议端点
│       ├── tools.ts               # 注册 unimcp_ptc_execute, unimcp_scheduler 等
│       ├── resources.ts           # 挂载 UniPointer 资源总线 (resources/read)
│       └── server.ts              # JSON-RPC / IPC / Stdio 传输层
```
