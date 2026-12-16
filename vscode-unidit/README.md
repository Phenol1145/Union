# UniDit (Augmented Input & Smart Completion)

UniDit 是 Union 统一生产力操作系统中的**智能输入中枢与实体补全薄客户端**。

它通过 UniEngine Gateway 远端拉取当前 Vault 内的全部多维知识实体，为你的日常文档编辑与代码编写提供极速的引用补全与伴随式幽灵文本展开。

---

## 核心特性

- **Vault 知识实体智能补全**：
  - 键入 `::ref(` 时，自动拉取当前 Vault 下的导图、多维表格、文献、图谱实体；
  - 键入 `[`、`#`、`@` 时，提供模糊上下文实体补全；
- **AI 伴随式幽灵输入 (Ghost Text)**：
  - 预判展开高频文本块与格式模版；
- **侧边栏宏模板工坊 (Smart Macros)**：
  - 点击左侧活动栏的 **UniDit 图标**，浏览并一键插入高频宏卡片模板。
- **零配置自动感知**：
  - 自动通过 `~/.union/active-server.json` 感知当前活跃的 UniEngine 实例，保持与当前 Vault 实体严格同步。
