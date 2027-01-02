# GraphDB 构造语法与验证边界

版本 0.2 · 实验规范 · [Lean 演算](../../packages/type-kernel/Union/GraphConstruction.lean) · [有类型的编译结果](../../packages/type-kernel/Union/GraphElab.lean) · [理论空间与相容性](graph-theory-space.md) · [存储和性能实验](graph-construction-cost.md)

## 1. 哪些图有构造语义

知识图可以有环、标签、引用和布局。选取其中一组对象，固定签名、输入、输出及参数顺序之后，才得到一个待检查的构造。一个普通的“引用”关系不产生函数应用或证明。只对显式的构造依赖要求无环。节点实体 ID、单次出现位置、图的构造等价和特定模型中的相等各自独立。

本版选择多类型、一阶、有限、有序接口、无环、无副作用的片段。构造器在每个模型中解释为全函数。支持零元常量、重复引用、未使用的输入、空输出与多个输出。函数抽象、依赖类型、递归、反馈、求值成本和外部副作用在本版边界之外。尤其是复制一个带副作用的调用通常会改变行为。

## 2. 签名和接口

固定签名 $\Sigma=(S,\mathrm{Op},\mathrm{in},\mathrm{out})$。每个 $f\in\mathrm{Op}$ 有一个有限有序类型表 $\mathrm{in}(f)$ 和一个结果类型 $\mathrm{out}(f)\in S$。库内以不可变的工作区、签名 ID、修订号选定一个签名，所有局部名称均在该修订下解释。模型 $M$ 给每个类型 $A$ 指定载体 $M(A)$，给每个 $f$ 指定函数 $\prod_i M(\mathrm{in}(f)_i)\to M(\mathrm{out}(f))$。

接口 $\Gamma=[A_0,\ldots,A_{n-1}]$ 的第 $i$ 个端口由位置和类型共同确定。`Port Γ A` 是在该表中选取一个类型确为 $A$ 的位置的证据。两个同型输入仍有不同位置。`Env V Γ` 把每个位置映到相应的值。空表的赋值唯一。

| 判断 | 含义 |
| --- | --- |
| $\Gamma\vdash t:A$ | 一个有类型的局部构造项 |
| $\sigma:\Gamma\Rightarrow\Delta$ | 为 $\Delta$ 的每个端口给出在 $\Gamma$ 中的同类型项 |
| $G:\Gamma\to\Delta$ | 具有指定输入、输出接口的开放图 |
| $G\equiv H$ | 同签名、同接口下的自由构造等价 |

## 3. 形成规则

```text
i 是 Γ 中类型 A 的端口
──────────────────────────────
Γ ⊢ var(i) : A

f ∈ Op       σ : Γ ⇒ in(f)
──────────────────────────────
Γ ⊢ app(f,σ) : out(f)

σ : Γ ⇒ Δ
──────────────────────────────
ret(σ) : Γ → Δ

Γ ⊢ t : A        g : (A :: Γ) → Δ
──────────────────────────────────
share(t,g) : Γ → Δ

f : Γ → Δ        g : Δ → Θ
──────────────────────────────────
seq(f,g) : Γ → Θ
```

`share` 只将一个已构造的值放到局部环境头部，主体可以引用该结果零次、一次或多次。被绑定项看不到自身。`seq` 将第一个子图的输出交给第二个。类型不符的连接没有相应的良构项。节点的屏幕位置和显示形式不出现在规则中。

## 4. 代换、复合与等价

同时代换 $t[\sigma]$ 按变量位置取值，并递归穿过原语的每个参数。若 $\Delta\vdash t:A$ 且 $\sigma:\Gamma\Rightarrow\Delta$，则 $\Gamma\vdash t[\sigma]:A$。该性质体现在 Lean 函数的返回类型中。对 $\tau:\Delta\Rightarrow\Theta$，定义 $(\sigma;\tau)_j=\tau_j[\sigma]$。先提供 $\sigma$，再执行 $\tau$。变量表记为 $\mathrm{vars}_\Gamma$。

$$
t[\mathrm{vars}]=t,\qquad t[\tau][\sigma]=t[\sigma;\tau].
$$

定义 $N(G)$ 为在自由项模型中用变量表执行 $G$ 得到的有序输出项表。它满足

$$
\begin{aligned}
N(\mathrm{ret}(\sigma)) &= \sigma,\\
N(\mathrm{seq}(f,g)) &= N(f);N(g),\\
N(\mathrm{share}(t,g)) &= (t::\mathrm{vars}_\Gamma);N(g).
\end{aligned}
$$

因此代换穿过绑定时不会捕获其他变量。闭包只见当前局部编号。未使用项不影响输出，但导入时仍要检查。第一版定义

$$
G\equiv H \quad\Longleftrightarrow\quad N(G)=N(H).
$$

**定理。** 在上述签名且原语不带额外方程的前提下，

$$
G\equiv H\quad\Longleftrightarrow\quad
\forall M,\rho,\quad \mathrm{run}(M,G,\rho)=\mathrm{run}(M,H,\rho).
$$

正向由代换语义和 `run_normal` 得出。反向取模型为输入接口上的自由项，取环境为变量表，构造有差异的两个正规形立刻得到区分见证。此结论不需要枚举载体。它也没有把某一模型的专门定理当成所有模型的公理。

| Lean 结果 | 已建立的性质 |
| --- | --- |
| `subst_id`、`eval_subst`、`subst_subst` | 恒等代换、语义代换、代换结合 |
| `normal_seq`、`share_inline`、`eqv_iff_all_models` | 串联和局部共享的展开，以及自由等价的可靠性和完备性 |
| `seq_congr`、`share_congr`、`eqv_equivalence` | 等价是可在这些图上下文中使用的同余 |
| `compose_assoc`、`compose_left`、`compose_right` | 商集 `Arrow` 上的复合与恒等律 |
| `terminal`、`pair_fst`、`pair_rest`、`pair_unique` | 空接口的唯一性、按首端口和剩余接口递归配对的投影律与唯一性 |

逻辑上，变量对应具名假设，配对和投影对应合取引入和消去，代换对应将一个推导接入另一个推导。要保留构造差别时在 `Type` 里记录项和端口。这里没有证明完整的 Curry–Howard–Lambek 对应，尤其没有构造指数对象或给任意知识边赋予推理规则。

## 5. 为什么不可数集合可以出现在有限图里

取 $B=\mathrm{Bool}$、$S=\mathbb N\to B$。固定签名含 `head : S → B`、`tail : S → S`、`cons : [B,S] → S`。输入是单个变量 $s:S$。下面的数字是当前作用域的索引，每条指令执行后把新结果放在位置 0。

| 指令 | 运行前的环境 | 参数索引 |
| --- | --- | --- |
| `head` | $s$ | `[0]` |
| `tail` | $h,s$ | `[1]` |
| `cons` | $t,h,s$ | `[1,0]` |
| 输出 | $r,t,h,s$ | `[0]` |

[流模型示例](../../packages/type-kernel/test/GraphRules.lean)在 Lean 中从这份原始槽表生成图。`stream_roundtrip` 证明对任意流的任意位置，先拆再合得到原位的值。`not_free` 同时证明该图与直连在**自由构造**下不等价。只有固定了这三个原语的流解释，或另行证明对应方程，才可以把该化简用于这个领域。

[对角线证明](../../packages/type-kernel/Union/GraphDomain.lean)给出两个限制。

- `noEnumeration` 证明没有从自然数到所有二进制流的满射。
- `missingStream_unnamed` 与 `noClosedCover` 对任意有自然数编码且可正确解码的语法、任意固定的部分解释，构造出一条没有任何闭合描述能够指称的流。

因此数据库保存域的符号、规则、变量、具体可描述实例和引用。查询所有成员需要另外的有效枚举或有限选区。一个流可以作为语义环境给出的任意值，不能据此宣称所有流都能写进磁盘。该证明直接针对二进制流，未把二进制小数当成实数的一一编码。

## 6. 从实体引用到可检查的端口

[TypeScript 实验接口](../../packages/type-kernel/src/graph.ts)导出 `@uni/type-kernel/graph` 的 `lower(signature,graph)` 和 `equivalent(signature,a,b)`。只接受宿主已解码、获授权、解析到固定签名修订的数据。每个构造器在当前签名内唯一。同名实体、同类型输入不会自动合并。

1. 按名称登记输入和所有结果，校验类型、声明唯一性、原语存在性、参数个数、每个来源以及输出类型。检查范围包括不影响输出的节点。
2. 用入度队列做拓扑排序。第 $k$ 行使用第 $j$ 个已计算结果时，索引为 $k-1-j$。使用原接口输入 $i$ 时，索引为 $k+i$。重复参数保留所有位置。拒绝缺失来源和构造环。
3. 传输时让 `Program` 与库、签名修订、输入和输出类型表、源图修订一起流转。不要把临时位置写成稳定 ID。Lean 的 `elaborate` 成功时返回一张图及其匹配原始槽位的 `Represents` 证明。失败时给出行、槽和错误类别，输出表视为末行。此层假设操作符已经解析为签名成员。
4. 比较时在同一临时表中为每个输入位置，以及每个“原语 ID、有序子项编号表”精确分配编号。只比较同接口输出编号，保留两个来源图。不会实际展开含大量共享的树，也不会仅凭摘要相等作判决。

[跨语言测试](../../packages/type-kernel/test/graphConstruction.test.ts)比较 Lean 输出的已验样例和 TypeScript 编号，另用 512 组合成 DAG 与独立展开交叉检查，覆盖 2 万层重复共享、错误类型、漏槽、重号和环。Lean 验证了成功返回的证据类型，未形式化证明 TypeScript 编译器、比较器、SQLite 或拒绝路径完备性。

## 7. 验证与信任边界

在 Node 24、工作区依赖已安装、Lean 4.36.0 已离线就绪的环境下，从仓库根目录运行。

```sh
npm run build --prefix packages/unidataset
npm test --prefix packages/type-kernel
npm run build --prefix packages/uniengine
node --test packages/uniengine/test/graph{Shards,Projection,Store}.test.ts
node --test scripts/workflow/graph-construction-bench.test.mjs
```

测试按 `lean-toolchain` 选择版本，输出写入临时目录，警告按错误处理。不导入 Mathlib，不往校验器插入外部 Lean 源码。主要定理以 `Lean.collectAxioms` 审计，核心演算允许 `Quot.sound`，槽位编译允许 `propext`，流域与增量核心定理不依赖附加公理。测试中的流模型同时允许前述两项 Lean 基础公理。

## 8. 在独立数据库中使用

[`@uni/unidataengine/graph-construction`](../../packages/uniengine/src/graphConstruction/index.ts) 是宿主显式调用的内部接口。调用方须先授权访问图及其签名修订、校验传输数据，按用户和工作区隔离实例与索引。没有新增网络操作、MCP 权限或自动迁移。现有 `.usgd` 和共享实例继续使用原来的入口。

1. 将专用的 `DbKernel` 传给 `new GraphConstructionStore(db)`。使用 `publishSignature(signature, expectedHead)` 保存签名实体。类型名和原语的输入、输出分别是可查的字段。首次创建传入 `null`，后续传入所基于的修订号。调用 `signature(pin)` 取回声明。当前同一签名下的局部类型名没有各自独立的版本头。
2. 草稿使用 `check(graph)`。[`createGraphChecker`](../../packages/type-kernel/src/graphCheck.ts) 对比前后完整快照，沿新旧使用者的并集重检，计数只含构造节点。签名变更、环等情形放弃复用。比较与建索引仍扫描整个输入。成功表示结构通过，不能替代 Lean 领域证明。
3. `commit(pin, expectedHead, graph, shardSize?)` 全量校验后按稳定 ID 排序切片，默认每片 256 个节点。清单记录版本、输入输出、签名内容摘要和各片的范围。正文保留原顺序对应的位置。图本身在 TypedGraph 中引用签名修订，并记录清单摘要。分片、修订、依赖和当前头在同一事务内写入。旧图继续指向旧签名。改动使排序或原始行号变化时，可能改写多个片。
4. `await store.open(pin)` 后，`await reader.lookup(id)` 只读取所需正文片。ID 不存在返回 `undefined`，缺片或校验失败分别报 `MISSING_SHARD`、`CORRUPT_SHARD`。单点只检查局部完整性。`await reader.snapshot()` 还原原始顺序并全量检查跨片依赖。
5. 使用第二个空的 SQLite `DatabaseSync` 创建 [GraphProjection](../../packages/uniengine/src/graphConstruction/projection.ts)。保持外键开启。`await store.rebuild(pin, projection)` 成功后可调用 `read`、`byType`、`uses`、`outputs`，第一个参数都是图的完整 Pin。未建索引的查询报 `NOT_INDEXED`。不同修订分别重建。索引可丢弃，不能用来判定访问权限或证明有效性。

[集成用例](../../packages/uniengine/test/graphStore.test.ts) 展示了两次提交、签名升级、重开、索引重建和损坏回滚。[分片接口](../../packages/uniengine/src/graphConstruction/shards.ts) 支持由宿主提供按摘要读取的函数。远程同步、分片垃圾回收和增量写入协议尚未实现。
