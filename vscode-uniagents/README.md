# UniAgents VSCode 扩展（智能体遥测与熔断监控看板）

UniAgents 是 Union 统一生产力操作系统中的**智能体全链路行为显微镜与紧急熔断薄客户端**。

它无缝集成原生 `pi-agent` 运行时与 UniEngine PTC 切片引擎，通过统一网关客户端实时监控后台自主 Agent 的每一步思考、工具调用与上下文状态。

---

## ✨ 核心特性

- 🔬 **实时全链路行为显微镜**：
  - 词云分析（Word Cloud）：洞悉 Agent 当前上下文的关键语义密度；
  - 三轨执行甘特图（Gantt Chart）：同步追踪 Think 思考轨、Plan 规划轨与 Tool 工具执行轨耗时与顺序；
  - 文件热力图（Heatmap）：可视化 Agent 操作触达的代码与文档热点。
- 🚨 **全局紧急中止熔断器 (Circuit Breaker)**：
  - 一键终止失控或死循环的后台 Agent 执行流。
- 🗑️ **归档会话丢失缓冲区 (Lost Buffer & Recovery)**：
  - 历史会话归档至安全丢失缓冲区，支持 7 天动态倒计时恢复、一键还原活跃态或过期物理销毁。
- ⚡ **零配置服务自动发现**：
  - 自动通过 `~/.union/active-server.json` 发现活跃的 UniEngine Server 实例，无需手动指定端口。
