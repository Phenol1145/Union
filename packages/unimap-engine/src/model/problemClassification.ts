/** Classification reflects evidence in the shared problem's tags, not a proof of its solution. */
export type ProblemClass = 'syntax' | 'basic' | 'advanced' | 'unclassified'

export const problemClassLabels: Record<ProblemClass, string> = Object.freeze({
    syntax:'语法问题', basic:'基础算法问题', advanced:'高阶算法问题', unclassified:'待分类',
})

const syntax = {
    sequence:'顺序结构', branch:'分支结构', loop:'循环结构', arrays:'数组入门',
    'beginner-strings':'字符串入门', structs:'结构体', functions:'函数与递归入门', intro:'语言入门',
}
const areas = {
    dp:'动态规划', graphs:'图与树算法', strings:'字符串算法', structures:'数据结构与维护',
    search:'搜索与枚举', divide:'分治与递归', greedy:'贪心与构造', order:'排序与查找',
    range:'区间与序列技巧', math:'数值与数学算法', geometry:'几何算法',
    simulation:'模拟与实现', optimization:'优化与随机算法',
}
const pending = {
    'no-tags':'暂无标签', implementation:'实现类题目', 'math-topic':'数学相关',
    'graph-topic':'图与树相关', 'data-topic':'数据结构相关', 'string-topic':'字符串相关',
    programming:'编程语言与数据库', other:'其他线索',
}

export const problemGroupLabels: Record<string,string> = Object.freeze({...syntax,...areas,...pending})
const methodGroups = Object.freeze(Object.keys(areas))
export const problemGroupsByClass: Record<ProblemClass,readonly string[]> = Object.freeze({
    syntax:Object.freeze(Object.keys(syntax)), basic:methodGroups, advanced:methodGroups,
    unclassified:Object.freeze(Object.keys(pending)),
})

export function isProblemGroup(category: unknown, group: unknown): group is string {
    return typeof category === 'string' && Object.prototype.hasOwnProperty.call(problemGroupsByClass,category)
        && typeof group === 'string' && problemGroupsByClass[category as ProblemClass].includes(group)
}

interface Method {
    label: string
    group: keyof typeof areas
    priority: number
    subsumes: readonly string[]
}

// Each row gives one method followed by Luogu IDs, Codeforces slugs and LeetCode
// slugs. The order fixes the primary branch even when source or tag order changes.
const methods = new Map<string,Method>()
const language = new Map<string,keyof typeof syntax>()
const hints = new Map<string,keyof typeof pending>()
function register<T>(target: Map<string,T>, item:T, luogu:string, cf = '', lc = '') {
    for (const [site,keys] of [['luogu',luogu],['codeforces',cf],['leetcode',lc]]) {
        for (const key of keys.split(' ')) {
            if (!key) continue
            const id = site + ':' + key
            if (target.has(id)) throw new Error('Duplicate problem tag rule: ' + id)
            target.set(id,item)
        }
    }
}
function method(group: keyof typeof areas, label:string, lg:string, cf = '', lc = '', ...subsumes:string[]) {
    register(methods,{group,label,priority:methods.size,subsumes},lg,cf,lc)
}

// A subject like "tree" does not count as a method. Overlapping families such
// as tree DP and DP, or a heap and a priority queue, contribute one count.
method('dp','动态规划','3 129 139 141 144 146 152 323 435 443 444 464','dp',
    'dynamic-programming memoization dp-on-trees knapsack-problem 0-1-knapsack complete-knapsack mixed-knapsack multiple-knapsack',
    '递推','递归')
method('dp','斜率优化','150 508')
method('dp','矩阵加速','149','','','矩阵乘法','递推')
method('dp','决策单调性优化','463')

method('graphs','最短路','160 476','shortest-paths',
    'shortest-path k-shortest-path dijkstras-algorithm bellman-ford-algorithm floyd-warshall-algorithm')
method('graphs','网络流与割','79 197 198 204 373','flows',
    'flow-network maximum-flow minimum-cost-flow minimum-cut dinics-algorithm push-relabel-algorithm edmonds-karp-algorithm mpm-algorithm successive-shortest-path-algorithm')
method('graphs','图匹配','189','graph-matchings','matching-graph maximum-matching perfect-matching hungarian-algorithm')
method('graphs','生成树','166 68','','minimum-spanning-tree prims-algorithm kruskals-algorithm boruvkas-algorithm')
method('graphs','拓扑排序','159','','topological-sort')
method('graphs','强连通分量分解','179 180','','strongly-connected-component tarjans-scc-algorithm kosarajus-algorithm')
method('graphs','双连通分量分解','181','','biconnected-component')
method('graphs','欧拉遍历','182','','eulerian-circuit eulerian-path','遍历')
method('graphs','差分约束','185')
method('graphs','2-SAT','176','2-sat')
method('graphs','点分治','49','','','分治')
method('graphs','树链剖分','228')
method('graphs','树上启发式合并','55 477')
method('graphs','最近公共祖先','211','','lowest-common-ancestor')
method('graphs','虚树','249')
method('graphs','图着色','','','graph-coloring')
method('graphs','遍历','158 208')

method('strings','字符串匹配','302','','string-matching knuth-morris-pratt-algorithm boyer-moore-string-search-algorithm')
method('strings','Z 算法','474','','z-algorithm','字符串匹配')
method('strings','AC 自动机','301','','aho-corasick-algorithm','字符串匹配','字典树')
method('strings','后缀结构','101 303 304 496','string-suffix-structures','suffix-array suffix-tree suffix-automaton')
method('strings','字典树','300','','trie')
method('strings','回文自动机','325','','palindromic-tree')
method('strings','Manacher','329','','manacher')
method('strings','Lyndon 分解','419','','lyndon-factorization')
method('strings','最小表示法','','','lexicographically-minimal-string-rotation')
method('strings','表达式解析','','expression-parsing')

method('structures','线段树','42 233 377 378 379 446','','segment-tree li-chao-tree')
method('structures','树状数组','53','','binary-indexed-tree')
method('structures','并查集','47','dsu','union-find')
method('structures','哈希','235 473','hashing','hash-table hash-function rolling-hash')
method('structures','平衡树','50 472','','treap splay-tree')
method('structures','动态树','229')
method('structures','单调栈','385','','monotonic-stack')
method('structures','单调队列','56','','monotonic-queue')
method('structures','堆与优先队列','51 148 215','','heap-priority-queue')
method('structures','分块','289 371','','sqrt-decomposition')
method('structures','莫队','41','','','分块')
method('structures','ST 表','290','','sparse-table')
method('structures','区间维护 ODT','65')
method('structures','K-D 树','321','','k-d-tree')
method('structures','倍增','43','','binary-lifting')

method('search','深度优先搜索','127','dfs-and-similar','depth-first-search backtracking','搜索','遍历','递归')
method('search','广度优先搜索','126','','breadth-first-search 0-1-bfs','搜索','遍历')
method('search','双向搜索','','','bidirectional-search','搜索')
method('search','启发式搜索','130 132 263','','heuristic-search a-star-search','搜索','迭代加深')
method('search','迭代加深','131','','','搜索')
method('search','折半搜索','380','meet-in-the-middle','meet-in-the-middle','搜索','枚举')
method('search','精确覆盖搜索','133','','algorithm-x dancing-links','搜索')
method('search','极小化极大搜索','311','','minimax','搜索')
method('search','搜索','4')
method('search','枚举','111','brute-force','brute-force-search enumeration')
method('divide','分治','100 112 382 531','divide-and-conquer','divide-and-conquer','递归')
method('divide','递归','54','','recursion')
method('greedy','贪心','7 524','greedy','greedy')
method('greedy','构造','318','constructive-algorithms')

method('order','二分查找','45 153 316','binary-search','binary-search')
method('order','三分查找','67','ternary-search','ternary-search')
method('order','排序','113 449','sortings',
    'sort sorting bubble-sort bucket-sort counting-sort merge-sort quicksort radix-sort timsort tournament-sort')
method('order','快速选择','','','quickselect')
method('order','离散化','78')
method('range','双指针','345','two-pointers','two-pointers sliding-window')
method('range','前缀和','254','','prefix-sum')
method('range','差分','330')
method('range','递推','12 273')
method('range','多数投票','','','boyer-moore-majority-vote-algorithm')
method('range','判环','','','floyds-cycle-finding-algorithm','双指针')

method('math','欧几里得算法','241 242','','greatest-common-divisor euclidean-algorithm extended-euclidean-algorithm')
method('math','筛法','461 475','','prime-number-sieve sieve-theory')
method('math','素数判定','239','','primality-test')
method('math','质因数分解','','','prime-factorization')
method('math','容斥','259','','inclusion-exclusion-principle')
method('math','中国剩余定理','250','chinese-remainder-theorem')
method('math','莫比乌斯反演','251')
method('math','整除分块','448')
method('math','矩阵乘法','272')
method('math','高斯消元','274')
method('math','线性基','277')
method('math','快速变换','313 324 326 327','fft')
method('math','拉格朗日插值','417')
method('math','牛顿迭代','','','newtons-method')
method('math','康托展开','256')
method('math','高精度运算','10')
method('geometry','凸包','291','','convex-hull')
method('geometry','扫描线','298','','sweep-line')
method('geometry','旋转卡壳','299')
method('geometry','半平面交','295')
method('geometry','最小覆盖圆','','','minimum-enclosing-circle')
method('geometry','最近点对','','','nearest-pair-of-points')

method('simulation','模拟','1','','simulation')
method('simulation','位运算','314','','bit-manipulation')
method('optimization','随机化','136 309','','randomized')
method('optimization','随机采样','','','reservoir-sampling rejection-sampling','随机化')
method('optimization','模拟退火','135','','','随机化')
method('optimization','爬山算法','134')
method('optimization','遗传算法','137')
method('optimization','梯度下降','396')
method('optimization','线性规划','265')
method('optimization','分数规划','202')

register(language,'intro','-2')
register(language,'sequence','353')
register(language,'branch','354')
register(language,'loop','355')
register(language,'arrays','356')
register(language,'beginner-strings','357')
register(language,'structs','358')
register(language,'functions','359')

// Subject hints only subdivide unresolved items. In particular a generic
// implementation tag, an array or an easy rating is not evidence of syntax.
register(hints,'programming','504','','database shell concurrency iterator')
register(hints,'implementation','365 376','implementation interactive communication','design interactive')
register(hints,'string-topic','2','strings','string bracket-sequences')
register(hints,'graph-topic','6 155 172 173 174 175 186 187 213 230 320 350 450 483 530','graphs trees',
    'tree graph-theory binary-tree binary-search-tree directed-acyclic-graph bipartite-graph planar-graph eulerian-graph semi-eulerian-graph articulation-point bridge-graph hamiltonian-path')
register(hints,'data-topic','9 11 44 232 234 287 288 360 368 465','data-structures bitmasks',
    'array linked-list doubly-linked-list stack queue ordered-set matrix bitmask data-stream cartesian-tree persistent-data-structure range-minimum-maximum-query')
register(hints,'math-topic','5 8 13 63 64 66 69 71 72 122 244 246 247 248 252 253 255 258 260 261 262 264 266 270 271 276 278 280 281 282 283 284 286 292 293 322 364 369 370 372 387 411 412 415 416 445 451 453 454 455 457 458 462 466 467 468 471 480 482 525 541',
    'math geometry combinatorics matrices games number-theory probabilities',
    'math number-theory combinatorics game-theory geometry probability-and-statistics nim-game impartial-game zero-sum-game polygons linear-algebra least-common-multiple eulers-totient-function eulers-theorem fermats-little-theorem sprague-grundy-theorem pigeonhole-principle bezouts-lemma')

export function classifyProblem(topicIds: readonly string[]): {
    category:ProblemClass
    group:string
    algorithms:string[]
} {
    const found = new Set<Method>()
    const suppressed = new Set<string>()
    const fallback = new Set<string>()
    for (const id of topicIds) {
        const item = methods.get(id)
        if (item) {
            found.add(item)
            for (const label of item.subsumes) suppressed.add(label)
        } else {
            const hint = language.get(id) ?? hints.get(id)
            if (hint) fallback.add(hint)
        }
    }
    const active = Array.from(found).filter(m => !suppressed.has(m.label)).sort((a,b) => a.priority-b.priority)
    if (active.length) {
        return {category:active.length > 1 ? 'advanced' : 'basic', group:active[0].group, algorithms:active.map(m=>m.label)}
    }
    const grammar = problemGroupsByClass.syntax.find(key=>key !== 'intro' && fallback.has(key))
    if (grammar || fallback.has('intro')) return {category:'syntax',group:grammar ?? 'intro',algorithms:[]}
    const group = problemGroupsByClass.unclassified.find(key=>fallback.has(key)) ?? (topicIds.length ? 'other' : 'no-tags')
    return {category:'unclassified',group,algorithms:[]}
}
