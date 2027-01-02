import Lean.Elab.BuiltinCommand
import Lean.Util.CollectAxioms

/-!
# 图构造的增量复查

本模型比较同一工作区的两个不可变快照。键可稀疏，缺失记录为 none。
记录必须完整描述所有局部检查输入，包括校验器版本、策略、签名、
正文、按槽位排列的端口和隐式依赖。外部资源变化须体现在某个记录中。
例如，浮动引用记录解析后的键，固定修订可以分配独立的键。
这里使用确切记录相等，不假定散列不会碰撞。

校验器是从有限深度的输入观察到任意诊断结果的确定性函数。
定理不假定它一定接受，更不证明它本身的业务规则正确。
-/

namespace Union.GraphImpact

abbrev Key := Nat

structure Port where
  source : Key
  output : Nat
  deriving DecidableEq

structure Row where
  revision : Nat
  checker : String
  policy : String
  signature : String
  body : String
  ports : List Port
  dependencies : List Key
  deriving DecidableEq

abbrev Snapshot := Key → Option Row

def refs : Option Row → List Key
  | none => []
  | some r => r.ports.map Port.source ++ r.dependencies

/-- 两个快照的依赖并集。在旧图与新图都按使用者查来源。 -/
def sources (before after : Snapshot) (i : Key) :=
  refs (before i) ++ refs (after i)

/-- 变更种子沿反向依赖传播的最小闭包。允许循环，不要求图有拓扑序。 -/
inductive Dirty (before after : Snapshot) : Key → Prop
  | seed {i} (changed : before i ≠ after i) : Dirty before after i
  | user {i j} (source : j ∈ sources before after i) (dirty : Dirty before after j) :
      Dirty before after i

variable {before after : Snapshot} {i j : Key}

/-- 每个位置保留原始记录，重复出现的同一来源不会合并。 -/
inductive View where
  | node (key : Key) (localRow : Option Row) (inputs : List View)

def view : Nat → Snapshot → Key → View
  | 0, snap, key => .node key (snap key) []
  | depth + 1, snap, key =>
      .node key (snap key) ((refs (snap key)).map (view depth snap))

theorem clean_row (clean : ¬ Dirty before after i) : before i = after i :=
  Decidable.byContradiction fun changed => clean (.seed changed)

private theorem ordered_map {f g : Key → View} {xs : List Key}
    (same : ∀ x, x ∈ xs → f x = g x) : xs.map f = xs.map g := by
  induction xs with
  | nil => rfl
  | cons x xs ih =>
    rw [List.map_cons, List.map_cons, same x (.head _), ih fun y h => same y (.tail _ h)]

/-- 未标脏时，任意深度的观察都一致，包括顺序、重复端口及空来源。 -/
theorem clean_view (depth : Nat) (clean : ¬ Dirty before after i) :
    view depth before i = view depth after i := by
  induction depth generalizing i with
  | zero => exact congrArg (fun row => View.node i row []) (clean_row clean)
  | succ depth ih =>
    rw [view, view, ← clean_row clean]
    apply congrArg (View.node i (before i))
    apply ordered_map
    intro child h
    exact ih (fun dirty => clean (.user (List.mem_append_left _ h) dirty))

variable {Result : Type}

def full (check : View → Result) (depth : Nat) (snap : Snapshot) (key : Key) :=
  check (view depth snap key)

/-- 缓存缺失时总是复查。Result 可含无效或不完整的诊断。 -/
def incremental (check : View → Result) (depth : Nat) (after : Snapshot)
    (mask : Key → Bool) (cache : Key → Option Result) (key : Key) :=
  if mask key then full check depth after key
  else match cache key with
    | none => full check depth after key
    | some result => result

/-- 生产实现可以使用任意保守的标脏算法。复用只要求已命中的旧缓存准确。
    结论逐键成立，对删除和新建的记录同样成立。 -/
theorem incremental_eq_full {check : View → Result} {depth : Nat}
    {mask : Key → Bool} {cache : Key → Option Result}
    (covers : ∀ key, Dirty before after key → mask key = true)
    (valid : ∀ key r, cache key = some r → r = full check depth before key)
    (key : Key) :
    incremental check depth after mask cache key = full check depth after key := by
  unfold incremental
  by_cases flagged : mask key = true
  · exact ite_eq_left flagged
  rw [ite_eq_right flagged]
  cases hit : cache key with
  | none => rfl
  | some r =>
    have clean : ¬ Dirty before after key := fun h => flagged (covers key h)
    exact (valid key r hit).trans (congrArg check (clean_view depth clean))

/-! ## 有限轮传播的可执行规约

以下 mark 用于小图核对，逐层展开依赖；它没有预建索引或记忆化。
生产规模应使用带去重的反向索引队列，不要展开观察树。
-/

def mark (before after : Snapshot) : Nat → Key → Bool
  | 0, _ => false
  | r + 1, key =>
      mark before after r key ||
        (decide (before key ≠ after key) || (sources before after key).any (mark before after r))

private theorem either_true {a b : Bool} :
    (a || b) = true ↔ a = true ∨ b = true := by
  cases a with
  | false =>
    exact ⟨fun h => .inr h, fun h => h.elim (fun p => False.elim (Bool.false_ne_true p)) id⟩
  | true => exact ⟨fun _ => .inl rfl, fun _ => rfl⟩

private theorem any_true {xs : List Key} {p : Key → Bool} :
    xs.any p = true ↔ ∃ x, x ∈ xs ∧ p x = true := by
  induction xs with
  | nil =>
    exact ⟨fun h => False.elim (Bool.false_ne_true h), fun ⟨_, mem, _⟩ => nomatch mem⟩
  | cons x xs ih =>
    constructor
    · intro h
      rw [List.any_cons] at h
      cases either_true.mp h with
      | inl yes => exact ⟨x,.head _,yes⟩
      | inr yes =>
        obtain ⟨y,mem,py⟩ := ih.mp yes
        exact ⟨y,.tail _ mem,py⟩
    · rintro ⟨y,mem,py⟩
      rw [List.any_cons]
      cases mem with
      | head => exact either_true.mpr (.inl py)
      | tail _ rest => exact either_true.mpr (.inr (ih.mpr ⟨y,rest,py⟩))

theorem mark_sound {round : Nat} (hit : mark before after round i = true) :
    Dirty before after i := by
  induction round generalizing i with
  | zero => exact False.elim (Bool.false_ne_true hit)
  | succ r ih =>
    rw [mark] at hit
    rcases either_true.mp hit with prior | h
    · exact ih prior
    rcases either_true.mp h with changed | h
    · exact .seed (of_decide_eq_true changed)
    obtain ⟨_,edge,marked⟩ := any_true.mp h
    exact .user edge (ih marked)

private theorem persists {r : Nat} (hit : mark before after r i = true) :
    mark before after (r+1) i = true := by
  rw [mark]
  exact either_true.mpr (.inl hit)

/-- 若仍有漏标，则下一轮至少新标记路径上的一个节点。 -/
private theorem progress {r : Nat} (dirty : Dirty before after i)
    (miss : mark before after r i ≠ true) :
    ∃ j, mark before after r j ≠ true ∧ mark before after (r+1) j = true := by
  induction dirty with
  | seed change =>
    refine ⟨_,miss,?_⟩
    rw [mark]
    exact either_true.mpr (.inr (either_true.mpr (.inl (decide_eq_true change))))
  | @user owner child edge childDirty ih =>
    by_cases hit : mark before after r child = true
    · refine ⟨owner,miss,?_⟩
      rw [mark]
      exact either_true.mpr (.inr (either_true.mpr (.inr (any_true.mpr ⟨child,edge,hit⟩))))
    · exact ih hit

/-- 枚举表必须覆盖旧图和新图中实际存在的所有键。额外键或重复键只会增大轮数。 -/
def Covers (keys : List Key) (before after : Snapshot) : Prop :=
  ∀ key, before key ≠ none ∨ after key ≠ none → key ∈ keys

private theorem dirty_mem {keys : List Key} (cover : Covers keys before after)
    (dirty : Dirty before after i) : i ∈ keys := by
  apply cover
  by_cases b : before i = none
  · refine .inr fun a => ?_
    cases dirty with
    | seed changed => exact changed (b.trans a.symm)
    | user edge _ =>
      rw [sources,b,a] at edge
      exact List.not_mem_nil edge
  · exact .inl b

private def tally (p : Key → Bool) : List Key → Nat
  | [] => 0
  | x :: xs => if p x then (tally p xs).succ else tally p xs

private theorem tally_le (p : Key → Bool) (xs : List Key) : tally p xs ≤ xs.length := by
  induction xs with
  | nil => exact Nat.le_refl _
  | cons x xs ih =>
    rw [tally, List.length_cons]
    split
    · exact Nat.succ_le_succ ih
    · exact Nat.le.step ih

private theorem tally_mono {p q : Key → Bool}
    (incl : ∀ k, p k = true → q k = true) (xs : List Key) : tally p xs ≤ tally q xs := by
  induction xs with
  | nil => exact Nat.le_refl _
  | cons x xs ih =>
    rw [tally,tally]
    by_cases hit : p x = true
    · rw [ite_eq_left hit, ite_eq_left (incl x hit)]
      exact Nat.succ_le_succ ih
    · rw [ite_eq_right hit]
      split
      · exact Nat.le.step ih
      · exact ih

private theorem tally_lt {p q : Key → Bool} {xs : List Key}
    (incl : ∀ k, p k = true → q k = true) (mem : i ∈ xs)
    (miss : p i ≠ true) (hit : q i = true) : tally p xs < tally q xs := by
  induction mem with
  | head xs =>
    rw [tally,tally,ite_eq_right miss,ite_eq_left hit]
    exact Nat.succ_le_succ (tally_mono incl xs)
  | tail x _ ih =>
    rw [tally,tally]
    by_cases prior : p x = true
    · rw [ite_eq_left prior,ite_eq_left (incl x prior)]
      exact Nat.succ_lt_succ ih
    · rw [ite_eq_right prior]
      split
      · exact Nat.lt_succ_of_lt ih
      · exact ih

private theorem gain {keys : List Key} (cover : Covers keys before after)
    (dirty : Dirty before after i) (r : Nat) (miss : mark before after r i ≠ true) :
    tally (mark before after r) keys < tally (mark before after (r+1)) keys := by
  obtain ⟨_,fresh,hit⟩ := progress dirty miss
  exact tally_lt (fun _ h => persists h) (dirty_mem cover (mark_sound hit)) fresh hit

private theorem growth {keys : List Key} (cover : Covers keys before after)
    (dirty : Dirty before after i) (r : Nat) (miss : mark before after r i ≠ true) :
    r < tally (mark before after (r+1)) keys := by
  induction r with
  | zero => exact Nat.lt_of_le_of_lt (Nat.zero_le _) (gain cover dirty 0 miss)
  | succ r ih =>
    have prior := ih (fun h => miss (persists h))
    exact Nat.lt_of_le_of_lt prior (gain cover dirty (r+1) miss)

/-- 有限轮传播精确地计算归纳定义的受影响集。 -/
theorem mark_exact {keys : List Key} (cover : Covers keys before after) (key : Key) :
    mark before after keys.length key = true ↔ Dirty before after key := by
  refine ⟨mark_sound,fun dirty => Decidable.byContradiction (fun miss => ?_)⟩
  exact Nat.not_lt_of_ge (tally_le _ keys) (growth cover dirty keys.length miss)

theorem mark_incremental_eq_full {keys : List Key} (cover : Covers keys before after)
    {check : View → Result} {depth : Nat} {cache : Key → Option Result}
    (valid : ∀ key r, cache key = some r → r = full check depth before key) (key : Key) :
    incremental check depth after (mark before after keys.length) cache key =
      full check depth after key :=
  incremental_eq_full (fun k => (mark_exact cover k).mpr) valid key

/-- 对外部队列给出的掩码，只需校验种子完整性和反向闭包即可排除漏标。
    这里的关系必须取自真实快照，不能用一个可能缺边的索引自证完整。 -/
theorem covers_of_closed {mask : Key → Bool}
    (seed : ∀ key, before key ≠ after key → mask key = true)
    (closed : ∀ owner source, source ∈ sources before after owner →
      mask source = true → mask owner = true)
    (key : Key) (dirty : Dirty before after key) : mask key = true := by
  induction dirty with
  | seed changed => exact seed _ changed
  | user edge _ ih => exact closed _ _ edge ih

/-! ## 可执行回归 -/

private def row (args : List Key) (extra : List Key := []) : Row :=
  ⟨1, "v1", "strict", "A", "op", args.map (fun k => ⟨k,0⟩), extra⟩

/-- 0 引用 1 两次，1 与 2 形成环，2 另外依赖 3，4 无关。 -/
private def sample (third : Option Row) : Snapshot
  | 0 => some (row [1,1])
  | 1 => some (row [2])
  | 2 => some (row [1] [3])
  | 3 => third
  | 4 => some (row [])
  | _ => none

private def observed (old fresh : Snapshot) : List Bool :=
  [0,1,2,3,4].map (mark old fresh 5)

-- 缺失来源补全、来源删除、策略切换均会传递给全部上游使用者。
example : observed (sample none) (sample (some (row []))) =
    [true,true,true,true,false] := by decide
example : observed (sample (some (row []))) (sample none) =
    [true,true,true,true,false] := by decide
example : observed (sample (some (row []))) (sample (some {row [] with policy := "draft"})) =
    [true,true,true,true,false] := by decide
example : observed (sample none) (sample none) = [false,false,false,false,false] := by decide

-- 相同的来源集合也可能有不同的端口顺序。
example : mark (fun _ => some (row [1,2])) (fun _ => some (row [2,1])) 1 0 = true := by decide

run_cmd do
  for name in [``clean_view, ``incremental_eq_full, ``mark_exact,
               ``mark_incremental_eq_full, ``covers_of_closed] do
    for ax in ← Lean.collectAxioms name do
      throwError "{name} depends on unapproved axiom {ax}"

end Union.GraphImpact
