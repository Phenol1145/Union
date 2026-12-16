# UniAgents 自主生产专家集群设计规范 (UNIAGENTS_SPEC.md)

## 一、 系统定位与角色

`UniAgents` 是 `Union` 生产力操作系统中的**自治生产专家集群（Autonomous Production Specialist Fleet）**。它不追求成为面对人类的通用问答入口，而是定位于由**人类专家**与**外部 Orchestrator（Claude Desktop / Cursor / Swarm）**双向调用的**“工程生产车间”**。

它通过 `UniMCP` 暴露标准 MCP 协议接口（`uniagents_dispatch`），让外部无论使用什么大模型或框架，都能把复杂的专业生产任务直接整包委托给 UniAgents 内部的专属 Worker 执行。

---

## 二、 四大专业生产 Worker 定义

| Worker 角色 | 专属领域 | 内部核心特权与工具链 | 典型生产任务 |
| :--- | :--- | :--- | :--- |
| **`CodingWorker`** | 代码工程与重构 | `vscode-unimap` / `vscode-unidit` 源码读写、Git 控制、TypeScript 编译检查 | 模块解耦、算法实现、Git 原子提交、打包部署 |
| **`ResearchWorker`** | 学术研读与情报建图 | `vscode-unipapers` Zotero 文库直通、PDF 平滑高亮提取、`unimap-engine` 导图生成 | 检索指定文献、提取核心假说与定理、自动构建关系思维导图 |
| **`DesignWorker`** | 原型与办公套件长文 | `vscode-unidoc` OpenXML 生成器、Markdown 活块、多模态样式注入 | 自动生成标准化 Word 交付报告、Sheet 电子表格、演说 PPT |
| **`VerifyWorker`** | 质量门禁与自证回归 | 全量自动化测试 Runner、语法检查、断链与孤岛检测 | 执行单元测试与类型检查、验证无头状态机运行、输出审计报告 |

---

## 三、 通信与生命周期协议 (UniAgents Protocol)

### 1. 任务派发与指针返回
外部 Orchestrator 通过 MCP 调用 `uniagents_dispatch`：
```json
{
  "worker": "coding" | "research" | "design" | "verification",
  "objective": "为当前导图补充文献 paper_001 的核心推论并保存",
  "contextPointers": ["unimap://doc/arch.um", "literature://paper_001"],
  "timeoutMs": 300000,
  "blocking": false
}
```
UniAgents 立即在后台挂起子任务，并在 10ms 内返回统一指针句柄：
```json
{
  "ok": true,
  "taskPointer": "unisess://agent_task/task_9102",
  "status": "RUNNING",
  "worker": "research"
}
```

### 2. 状态收集与时间调度闭环
- **任务推进**：Worker 自主在独立沙箱中执行；
- **状态回推**：任务完成、失败或阻塞时，自动通过 `UniMCP Scheduler & SystemReminder` 生成报告；
- **外部感知**：外部 Orchestrator 可随时通过 `unisess://agent_task/...` 句柄拉取最新进度，或等待 MCP 通知唤醒。
