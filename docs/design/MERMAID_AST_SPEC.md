# 类 Mermaid 纯文本导图 AST 双向编解码架构设计规范 (MERMAID_AST_SPEC.md)

## 一、 为什么选择类 Mermaid 作为 UniMap 的终极纯文本存储格式？
当前 `.um` 文件采用嵌套 JSON 格式，虽然解析简单，但在协同与代码管理中存在明显痛点：
1. **Git Diff 灾难**：增删一个节点或调整顺序，整块 JSON 的闭合括号、缩进与数组逗号都会发生变化，难以直观审查差异；
2. **纯文本编辑困难**：若脱离 UniMap 插件，人类几乎无法在普通编辑器或手机端直接手工阅读和追加内容；
3. **跨生态孤岛**：无法在 GitHub、Obsidian、Notion 等原生支持 Markdown 的宿主中获得降级渲染能力。

因此，引入 **类 Mermaid Markdown 导图规范（`.um` / `.mind.md`）**，结合 **YAML Frontmatter + 缩进式 mindmap 语法 + 轻量多模态标签扩展**，实现 **“人类可读、Git 友好、外部可降级预览、插件内无损还原完整 AST”** 的设计目标。

---

## 二、 语法规范设计 (Grammar Specification)

```markdown
---
layout: mind
theme: fresh
connectionStyle: curve
rainbowBranch: true
updatedAt: 1731252000000
---

mindmap
  root((Uni- 生产力操作系统))
    控制中枢
      UniKeys[键盘流与FSM中枢]::style(background: #3b82f6)
      UniMCP[感知与调优协议]
    知识生产套件
      UniMap[思维导图]
      UniDoc[Office长文中心]
      UniPapers[学术研读]
        论文摘录::ref(literature/paper_001)
        核心定理公式::math(E = mc^2)
        实现算法::code(typescript)
          ```typescript
          function evaluate() { return true; }
          ```
```

### 1. 结构化定义映射表

| 元素 | 类 Mermaid 语法示例 | 对应 UniMap AST 节点字段 |
| :--- | :--- | :--- |
| **根节点** | `root((标题))` 或 `((标题))` | `root: MindMapNode { text: "标题" }` |
| **圆角矩形节点** | `节点名称[显示文本]` | `MindMapNode { text: "显示文本" }` |
| **层级关系** | 2 空格或 4 空格相对缩进 | `node.parentId` 与 `node.children` 树状层级 |
| **节点样式扩展** | `::style(color: #fff; background: #000)` | `node.style = { color, background }` |
| **跨图/数据集引用** | `::ref(literature/abc123)` | `node.data.ref = { uri: "unidataset://literature/abc123" }` |
| **嵌入式代码切片** | `::code(typescript)` 后接标准代码围栏 | `node.data.code = { language, content }` |
| **LaTeX 公式** | `::math(\sum_{i=1}^n x_i)` | `node.data.math = "..."` |
| **复选框与进度** | `[x]` / `[ ]` / `::progress(80%)` | `node.data.progress = 80` |

---

## 三、 双向编解码器架构设计 (MermaidCodec Pipeline)

编解码器将作为独立的纯 TypeScript 函数库运行于 `src/core/codec/`：

```
                ┌──────────────────────────────────┐
                │   磁盘上的 .um / .mind.md 纯文本   │
                └──────────────────────────────────┘
                               ▲   │
                  Serialize    │   │  Parse
                               │   ▼
                ┌──────────────────────────────────┐
                │  MermaidCodec (Parser & Emitter) │
                └──────────────────────────────────┘
                               ▲   │
                  To In-Memory │   │  From In-Memory
                               │   ▼
                ┌──────────────────────────────────┐
                │   UniMap AST (MindMapDocument)   │
                │  (供 Canvas、Vue、Pinia 运行时使用)│
                └──────────────────────────────────┘
```

### 1. 解析流程 (`parseFromMermaid`)
1. **Frontmatter 抽取**：使用轻量 YAML 解析器提取 `layout`, `theme`, `connectionStyle`；
2. **行式缩进栈扫描 (Indentation Stack)**：
   - 逐行扫描 `mindmap` 块；
   - 根据缩进空格深度推导父子归属，构建树状多叉树骨架；
   - 提取行内形态符号（如 `((...))`、`[...]`）作为节点显示文本；
3. **标签注解提取 (Directive Extractor)**：
   - 正则提取尾部的 `::ref(...)`、`::style(...)`、`::math(...)`；
   - 提取多行代码块并封装进 `node.data`；
4. **生成全局唯一定位**：自动补齐或从稳定哈希恢复 `node.id`。

### 2. 生成流程 (`serializeToMermaid`)
1. **序列化 Frontmatter**：导出元属性头部；
2. **深度优先遍历 (DFS)**：
   - 根据节点深度输出对应的 2 空格缩进；
   - 格式化输出节点文本与符号；
   - 若存在引用、代码或公式，优雅拼接 `::directive(...)` 注解。

---

## 四、 实施落地路线图

- [ ] **Phase 1: 核心纯函数单测先行**
  - 在 `src/core/codec/mermaidCodec.ts` 中实现基础多叉树语法生成与解析；
  - 编写全量单测覆盖：多级缩进、特殊符号转义、`::ref` 与 `::code` 提取，确保与现有 JSON 往返测试 100% 互逆等价。
- [ ] **Phase 2: 存储层透明适配**
  - 在 `volBackend.ts` 的 `read` 和 `write` 中增加格式嗅探：
    - 若文件以 `---` 或 `mindmap` 开头，自动走 `parseFromMermaid`；
    - 若为旧版 JSON，无缝向下兼容读取；
    - 保存时支持优先输出为优雅的类 Mermaid 格式。
- [ ] **Phase 3: 外部兼容与降级保障**
  - 去除私有指令后的纯净版本能够被 GitHub 或 VSCode 原生 Mermaid 插件直接渲染成标准思维导图。
