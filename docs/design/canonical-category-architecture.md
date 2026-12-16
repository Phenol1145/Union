# Union 统一范畴模型、标准型与语法文本范畴化架构设计

本文档定义 Union 知识与创作底座中，将 **UniMap（导图树/图）**、**UniAnki（键值记忆映射）** 以及 **有语法约束的结构化文本（源码、Markdown 等）** 统一纳入 `Pointer Kernel` 对象-态射范畴的形式化规范、等价关系与字节级唯一标准型（Canonical Normal Form）构造算法。

---

## 0. 符号对照表（Notation Reference Table）

| 符号 | 类型 / 结构 | 含义 |
| :--- | :--- | :--- |
| $\mathcal{G} = (O, M, \mathrm{dom}, \mathrm{cod}, \lambda_O, \lambda_M)$ | 带标有向多重图（箭图） | 统一表示对象集合 $O$、生成态射集合 $M$、源/目标映射 $\mathrm{dom}, \mathrm{cod}: M \to O$ 及对象/态射语义标签函数 |
| $\sim$ | 数据空间 $\mathcal{D}$ 上的等价关系 | 有效信息语义等价（商去坐标、随机 ID、排版、无关顺序与语法糖） |
| $\mathrm{NF}(\cdot)$ | 规范化算子 $\mathcal{D} \to \mathcal{C}$ | 唯一标准型算子，满足保真性 $x \sim \mathrm{NF}(x)$、完全性 $x \sim y \iff \mathrm{NF}(x) = \mathrm{NF}(y)$ 与幂等性 $\mathrm{NF}(\mathrm{NF}(x)) = \mathrm{NF}(x)$ |
| $\mathrm{norm}(\cdot)$ | 原子规范化函数 | 原子负载去噪（Unicode NFC、统一 `\n`、空白裁剪、语义标签排序去重） |
| $H(\cdot)$ | SHA-256 哈希函数 | 作用于确定性字节流（RFC 8785 JCS 规范 JSON）生成内容指纹（Canonical Hash） |
| $h(v)$ | 256-bit 摘要 | 节点或子结构 $v$ 的递归内容指纹，$h(v) = H(\mathrm{NF}(v))$ |
| $K, W$ | 对象子集（$O = K \sqcup W$） | UniAnki 的键集合（Cue/Prompt）与值集合（Target/Answer） |
| $R$ | 态射集合 $R \subseteq K \times \mathcal{T} \times W$ | UniAnki 展开后的最小原子记忆映射态射集（$\mathcal{T}$ 为映射类型集） |
| $\pi$ | 双射 $\pi: O \to \{1, \dots, |O|\}$ | 含环一般图的规范标号（Canonical Labeling） |
| $\mathrm{AST}(f) = (V_f, E_{\text{syn}})$ | 抽象语法树 | 语法约束文件 $f$ 经 Parser 剥离 Trivia（空白/标点）后的结构对象与组合包含态射 |
| $E_{\text{sem}}$ | 语义态射集合 | 由语言服务（LSP / 静态分析）解析出的跨节点与跨文件引用态射 |
| $\mathrm{db}(\cdot)$ | De Bruijn 索引变换 | 将受约束局部变量名替换为无名作用域索引，消除 $\alpha$-等价命名差异 |
| $\mathrm{NF}_{\text{L1..L3}}(f)$ | 语法-结构标准型 | 商去排版噪声（L1）、局部命名（L2）、无关声明序（L3）后的结构标准型 |

---

## 1. 统一范畴抽象：对象与态射

Union 内不同模态的知识实体，在剥离表现层与运行态之后，均可归约为同一套带标箭图（及其生成的自由范畴）：

$$\mathcal{G} = (O, M, \mathrm{dom}, \mathrm{cod}, \lambda_O, \lambda_M)$$

| 模态 | 对象集合 $O$ | 生成态射集合 $M$ | 典型跨模态联系 |
| :--- | :--- | :--- | :--- |
| **UniMap** | 导图节点集合 $V$ | 树状分枝态射 $p \xrightarrow{\text{child}} c$ 与可选跨枝引用边 $u \xrightarrow{\tau} w$ | 树分枝即 `PointerKernel.compose` 归属边 `CONTAINS` |
| **UniAnki** | 键集合与值集合的无交并 $K \sqcup W$ | 原子记忆映射态射 $k \xrightarrow{\tau} w$（牌组层级为上层 `compose` 作用域） | 可经 `DERIVED_FROM` 指向导图节点、摘录或代码符号 |
| **Markdown (`.md`)** | `Document`、`Section`、`Paragraph`、`CodeFence`、`MathBlock`、`List`、`Table` | 文档大纲包含态射 $E_{\text{syn}}$ + `LINKS_TO` / `CITES` / `EMBEDS` 语义态射 $E_{\text{sem}}$ | 标题大纲树与 UniMap 树范畴天然同构 |
| **源码文件 (`code`)** | `Module`、`Import`、`Class/Interface`、`Function/Method`、`TypeAlias` | 词法/语法包含态射 $E_{\text{syn}}$ + `IMPORTS` / `CALLS` / `REFERENCES` / `EXTENDS` 语义态射 $E_{\text{sem}}$ | 导图/卡片直接锚定符号 `ptr:...`，摆脱脆弱行号 |

---

## 2. 等价关系 $\sim$：有效信息与噪声边界

构造唯一标准型前，显式声明必须商去的 **4 类非有效信息**：

1. **表现层与运行态噪声**：画布坐标 `(x, y)`、缩放、主题色、折叠态、`updatedAt`、文件换行符风格（CRLF/LF）；UniAnki 的 FSRS 调度参数（`due`、`stability`、`difficulty`、`lapses` 属于个人记忆轨迹，而非知识本身）。
2. **任意标识符（$\alpha$-等价）**：随机分配的节点 UUID、卡片 Note ID、代码函数体内部受约束局部变量名。
3. **语法糖冗余**：`.um` DSL 与 `.mmd` 写法差异；UniAnki 中 1 张双向卡（`basic-reversed`）与 2 张互逆单向卡（`basic`）；重复录入的相同态射（幂等合并）。
4. **无关排列顺序**：
   - UniAnki 键值对的录入先后顺序；
   - UniMap 显式为**无序集合（`unordered`）**的并列分支（而标记为**有序序列（`ordered`）**的步骤/编号节点保留顺序作为有效信息）；
   - 源码中互不依赖的顶层 `import` 集合与 Markdown 无序列表项。

---

## 3. 唯一标准型 $\mathrm{NF}(\cdot)$ 构造算法

所有标准型结构均采用确定性字节序列化（RFC 8785 Canonical JSON：对象键按字典序排列、无多余空格），内容指纹统一定义为 $h(x) = H(\mathrm{NF}(x))$。

### 3.1 原子负载归一化 $\mathrm{norm}(\cdot)$

对任意原子文本负载执行确定性归一化：
1. Unicode NFC 规范化；
2. 换行符统一为 `\n`，去除首尾空白（代码块保留内部缩进，纯文本折叠行尾多余空白）；
3. 元数据标签集按 UTF-8 字典序排序并去重；
4. 仅保留语义字段，丢弃全部 UI/时间/调度字段。

### 3.2 UniMap 树标准型（Merkle-AHU 递归规范型，$O(N \log N)$）

自底向上递归构造每个节点 $v$ 的标准型：

- **叶子节点**：
  $$\mathrm{NF}(v) = \big[\text{"atom"},\ \mathrm{kind}(v),\ \mathrm{norm}(\lambda_O(v))\big]$$
- **无序分支节点（默认知识集合，`unordered`）**：设子态射为 $\{(e_1, u_1), \dots, (e_m, u_m)\}$，先递归计算子标准型与指纹 $h(u_i) = H(\mathrm{NF}(u_i))$，再按排序键 $\big(\mathrm{norm}(\lambda_M(e_i)),\ h(u_i)\big)$ 做严格字典序排序：
  $$\mathrm{NF}(v) = \Big[\text{"set"},\ \mathrm{norm}(\lambda_O(v)),\ \mathrm{sort}\big\{\big(\mathrm{norm}(\lambda_M(e_i)),\ \mathrm{NF}(u_i)\big)\big\}_{i=1}^{m}\Big]$$
- **有序分支节点（步骤/序列，`ordered`）**：保持原始顺序，标记为 `"seq"`。

**性质**：无论原文件来自 `.um` 还是 `.mmd`、节点 ID 如何命名、无序兄弟节点如何重排，只要有效树信息一致，必有 $\mathrm{NF}(M_1) = \mathrm{NF}(M_2)$ 且根指纹 $h(r_1) = h(r_2)$。

### 3.3 UniAnki 标准型（规范化原子双部关系集）

1. **原子态射展开**（消除卡型语法糖）：
   - `basic` `(Front, Back)` $\mapsto \{(\mathrm{norm}(\text{Front}),\ \text{recall},\ \mathrm{norm}(\text{Back}))\}$
   - `basic-reversed` `(A, B)` $\mapsto \{(\mathrm{norm}(A),\ \text{recall},\ \mathrm{norm}(B)),\ (\mathrm{norm}(B),\ \text{recall},\ \mathrm{norm}(A))\}$
   - `cloze` 文本 $s$ 含 $n$ 个空 $\mapsto \{(\mathrm{norm}(s \setminus c_i),\ \text{cloze},\ \mathrm{norm}(c_i))\}_{i=1}^{n}$
2. **对象内容寻址与排序去重**：
   - $\widehat{K} = \mathrm{sort\_by\_hash}\{(h(k),\ \mathrm{norm}(k)) \mid k \in K\}$
   - $\widehat{W} = \mathrm{sort\_by\_hash}\{(h(w),\ \mathrm{norm}(w)) \mid w \in W\}$
3. **态射集合排序去重**：
   $$\widehat{R} = \mathrm{sort\_uniq}\big\{(h(k),\ \tau,\ h(w)) \;\big|\; (k, \tau, w) \in R\big\}$$
4. **标准型输出**：
   $$\mathrm{NF}(C) = \big[\text{"bipartite"},\ \widehat{K},\ \widehat{W},\ \widehat{R}\big]$$

### 3.4 含跨边 / 环的一般箭图标准型

当 UniMap 存在跨分支关联边、成环结构或跨模态联合子图时，采用两阶段规范标号：
1. **1-WL 颜色细化（Weisfeiler-Lehman Color Refinement）**：初始颜色为节点自身负载指纹 $c^{(0)}(v) = H(\mathrm{norm}(\lambda_O(v)))$；每轮迭代融合入/出邻边标签与邻居颜色多重集 $c^{(t+1)}(v) = H\big(c^{(t)}(v),\ \mathrm{sort}(\text{out}),\ \mathrm{sort}(\text{in})\big)$，直至颜色划分数收敛。知识图谱中绝大多数节点负载互异，通常 2–3 轮即可得到唯一全序 $\pi$。
2. **对称破缺回溯（Canonical Labeling）**：对极少数完全对称的残余等价类，按邻接表字典序最小化选出唯一双射 $\pi: O \to \{1, \dots, |O|\}$。
3. **统一箭图标准型**：
   $$\mathrm{NF}(\mathcal{G}) = \Big[\text{"quiver"},\ \big[\mathrm{norm}(\lambda_O(\pi^{-1}(i)))\big]_{i=1}^{|O|},\ \mathrm{sort\_uniq}\big\{\big(\pi(\mathrm{dom}(e)),\ \mathrm{norm}(\lambda_M(e)),\ \pi(\mathrm{cod}(e))\big) \mid e \in M\big\}\Big]$$

---

## 4. 有语法约束文件的范畴化与 L1–L3 标准型边界

对代码（`.ts`/`.js`/`.py`/`.rs`/`.lean` 等）与结构化文档（`.md`/`.tex` 等），采用「语法树 + 语言服务」双层范畴化：

$$\mathcal{G}_{\text{lang}}(f) = \big(V_f,\; E_{\text{syn}} \cup E_{\text{sem}}\big)$$

### 4.1 严格区分四层等价边界

| 层级 | 商去差异 | 构造方法 | 可判定性 |
| :--- | :--- | :--- | :--- |
| **L1：排版与词法等价** | 缩进、空行、分号/尾逗号、Markdown 列表符 `-`/`*`、Setext vs ATX 标题、可选注释 | AST 剥离 Trivia 后按结构计算 Merkle-AST 哈希 | 完全可判定，$O(N)$ |
| **L2：$\alpha$-等价**（代码专属） | 函数/块内部受约束局部变量重命名（保留导出/公有符号契约名） | 作用域绑定分析 + **De Bruijn 索引变换** $\mathrm{db}(\cdot)$ | 完全可判定，$O(N \log N)$ |
| **L3：无关声明序等价** | 独立 `import` 顺序、无副作用的独立导出声明序、Markdown 无序列表序 | 无序作用域按子节点 `canonical_hash` 排序 | 可判定，$O(N \log N)$ |
| **L4：通用计算语义等价** | 不同算法实现相同 I/O | 一般图灵完备语言由 Rice 定理不可判定，**不纳入** | 不可判定 |

Union 语法文本标准型严格定义为 **$\mathrm{NF}_{\text{L1..L3}}(f)$**。

### 4.2 物化粒度与解析器分工

为避免百万级 token 膨胀 `DbKernel`，遵循 **Symbol / Section 级物化 + 细粒度按需懒展开**：
- **常驻物化至 `PointerKernel`**（经 `VaultKernel.registerFileSubgraph` 挂接在对应 `vault.file` 节点下）：
  - **Markdown**：`doc.section`（按标题层级递归 `compose`）、`doc.paragraph`、`doc.code`、`doc.math`、`doc.list`、`doc.table`，以及 `LINKS_TO` / `CITES` 边；
  - **代码**：`code.module`、`code.import`、`code.class` / `code.interface`、`code.function` / `code.method`、`code.type`，以及 `IMPORTS` / `CALLS` / `REFERENCES` / `EXTENDS` 边；
- **细粒度函数体 AST**：不在平时全量入库，仅在计算 L1–L3 `canonical_hash` 或显式 `decompose(fnPtr, { level: 'ast' })` 时按需解析。

---

## 5. `Pointer Kernel` 双锚点与接口契约

在 `Pointer Kernel` 中同时维护两类互补锚点：

| 锚点 | 字段 | 数学含义 | 职责 |
| :--- | :--- | :--- | :--- |
| **历时演化身份** | `id`（`ptr:<ulid>`） | 同一实体随时间演化的连续身份 | 跨 Subengine 稳定引用、重命名/修改不断链 |
| **共时语义等价类** | `canonical_hash`（SHA-256） | 标准型 $\mathrm{NF}(x)$ 的内容摘要 | 语义级等价判定、跨格式去重、语义 Diff、跨模态同步校验 |

### 5.1 核心 API 契约（落地于 `packages/uniengine/src/kernels/pointer/canonical.ts`）

```ts
export interface CanonicalResult {
  kind: 'unimap' | 'unicards' | 'quiver' | 'markdown' | 'code';
  level: 'L1' | 'L2' | 'L3';
  canonicalForm: unknown;      // 确定性标准型对象结构
  canonicalJson: string;       // RFC 8785 规范 JSON 字节流
  canonicalHash: string;       // SHA-256 hex
  stats: {
    objectCount: number;
    morphismCount: number;
  };
}

// 核心纯函数族
canonicalizeUnimap(doc, options?: { defaultOrdering?: 'unordered' | 'ordered' }): CanonicalResult
canonicalizeUnicards(notes, options?: { includeDeckScope?: boolean }): CanonicalResult
canonicalizeQuiver(quiver): CanonicalResult
canonicalizeMarkdown(markdownText): { canonical: CanonicalResult; graph: CategorizedFileGraph }
canonicalizeCode(sourceText, options?: { language?: 'ts' | 'js'; level?: 'L1' | 'L2' | 'L3' }): { canonical: CanonicalResult; graph: CategorizedFileGraph }
compareCanonical(a: CanonicalResult, b: CanonicalResult): { equivalent: boolean; hashA: string; hashB: string }
```

### 5.2 跨模态自然函子桥（UniMap $\leftrightarrow$ UniAnki $\leftrightarrow$ Markdown）

- **UniMap $\to$ UniAnki 投影**：每条树态射 $p \xrightarrow{\text{child}} c$ 诱导键值对 $\big(k = \text{根至 } p \text{ 的路径语义},\; w = \lambda_O(c)\big)$；
- **UniAnki $\to$ UniMap 折叠**：按键路径或牌组层级 `compose` 为标准型导图；
- **Markdown $\leftrightarrow$ UniMap 双向映射**：Markdown 的标题-块包含树与 UniMap 的有序/无序节点树在标准型层直接同构。
