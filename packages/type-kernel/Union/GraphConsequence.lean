import Union.GraphConstruction

/-
有向超图的有限演绎与理论空间。Lean 4.36，只依赖项目内的纯构造演算和 Lean。
从仓库根目录运行 npm test --prefix packages/type-kernel。

E xs a 表示一条规则，前提 xs 是有限列表，结论为 a。空列表允许公理。
Γ 可以无限。这里刻画能否推出 a，推导的次数、顺序与共享方式不属于这个判断。
-/
namespace Union.GraphConsequence

variable {α : Type u} {E : List α → α → Prop} {Γ Δ : α → Prop} {a : α}

inductive Derives (E : List α → α → Prop) (Γ : α → Prop) : α → Prop where
  | given {a : α} (h : Γ a) : Derives E Γ a
  | step {xs : List α} {a : α} (edge : E xs a) (premises : ∀ b ∈ xs, Derives E Γ b) : Derives E Γ a

def Closed (E : List α → α → Prop) (T : α → Prop) : Prop :=
  ∀ ⦃xs a⦄, E xs a → (∀ b ∈ xs, T b) → T a

def Included {X : Type u} (A B : X → Prop) : Prop := ∀ x, A x → B x

theorem closed_derives : Closed E (Derives E Γ) :=
  fun _ _ edge premises => .step edge premises

theorem least {T : α → Prop} (closed : Closed E T) (extendsΓ : Included Γ T) :
    Included (Derives E Γ) T := by
  intro a proof
  induction proof with
  | given h => exact extendsΓ _ h
  | step edge _ ih => exact closed edge ih

theorem consequence_iff :
    Derives E Γ a ↔ ∀ T, Closed E T → Included Γ T → T a := by
  constructor
  · exact fun proof _ h sub => least h sub a proof
  · exact fun h => h (Derives E Γ) closed_derives (fun _ hg => .given hg)

-- 一个点是一份封闭理论。U a 是带命题标记 a 的子基开集。
structure Theory (E : List α → α → Prop) where
  holds : α → Prop
  closed : Closed E holds

def U (a : α) (t : Theory E) : Prop := t.holds a

-- Γ 任意时这是所有 U b（b ∈ Γ）的交。只有有限交自动属于生成的拓扑。
def common (Γ : α → Prop) (t : Theory E) : Prop := ∀ b, Γ b → U b t

def basic (xs : List α) (t : Theory E) : Prop := common (· ∈ xs) t

theorem marked_iff :
    Derives E Γ a ↔ Included (common Γ : Theory E → Prop) (U a) := by
  exact consequence_iff.trans ⟨fun h t => h t.holds t.closed, fun h T c => h ⟨T, c⟩⟩

theorem mono (sub : Included Γ Δ) : Included (Derives E Γ) (Derives E Δ) :=
  least closed_derives (fun b h => .given (sub b h))

private theorem append_sub {ys zs : List α}
    (hy : Included (· ∈ ys) Γ) (hz : Included (· ∈ zs) Γ) :
    Included (· ∈ ys ++ zs) Γ := by
  induction ys with
  | nil => exact hz
  | cons y ys ih =>
    intro b hb
    cases hb with
    | head => exact hy y (.head _)
    | tail _ m => exact ih (fun b h => hy b (.tail _ h)) b m

-- 逐个合并一条超边上各前提的有限见证，不需要选择公理。
private theorem collect (xs : List α)
    (h : ∀ b ∈ xs, ∃ ys : List α, Included (· ∈ ys) Γ ∧ Derives E (· ∈ ys) b) :
    ∃ zs : List α, Included (· ∈ zs) Γ ∧ ∀ b ∈ xs, Derives E (· ∈ zs) b := by
  induction xs with
  | nil => exact ⟨[], (fun _ h => nomatch h), (fun _ h => nomatch h)⟩
  | cons x xs ih =>
    obtain ⟨ys, hy, dx⟩ := h x (.head _)
    obtain ⟨zs, hz, ds⟩ := ih (fun b hb => h b (List.mem_cons_of_mem _ hb))
    refine ⟨ys ++ zs, append_sub hy hz, ?_⟩
    intro b hb
    cases hb with
    | head => exact mono (fun _ => List.mem_append_left zs) _ dx
    | tail _ m => exact mono (fun _ => List.mem_append_right ys) _ (ds b m)

theorem finite_support (proof : Derives E Γ a) :
    ∃ xs : List α, Included (· ∈ xs) Γ ∧ Derives E (· ∈ xs) a := by
  induction proof with
  | @given a h => exact ⟨[a], fun _ m => (List.eq_of_mem_singleton m).symm ▸ h, .given (.head _)⟩
  | step edge _ ih =>
    obtain ⟨xs, sub, ds⟩ := collect _ ih
    exact ⟨xs, sub, .step edge ds⟩

-- 即使 Γ 无限，每个蕴涵也由一个有限基本开集的包含见证。
theorem finite_basic_iff :
    Derives E Γ a ↔ ∃ xs : List α, Included (· ∈ xs) Γ ∧
      Included (basic xs : Theory E → Prop) (U a) := by
  constructor
  · intro proof
    obtain ⟨xs, sub, dx⟩ := finite_support proof
    exact ⟨xs, sub, marked_iff.mp dx⟩
  · rintro ⟨xs, sub, h⟩
    exact mono sub a (marked_iff.mpr h)

-- 用有限交作基，定义开集并验证拓扑公理。
def IsOpen (O : Theory E → Prop) : Prop :=
  ∀ t, O t → ∃ xs : List α, basic xs t ∧ Included (basic xs) O

theorem basic_open (xs : List α) : IsOpen (basic xs : Theory E → Prop) :=
  fun _ h => ⟨xs, h, fun _ hx => hx⟩

theorem marked_open : IsOpen (U a : Theory E → Prop) :=
  fun _ h => ⟨[a], (fun _ m => (List.eq_of_mem_singleton m).symm ▸ h), fun _ hx => hx a (.head _)⟩

theorem empty_open : IsOpen (fun _ : Theory E => False) := fun _ h => h.elim

theorem whole_open : IsOpen (fun _ : Theory E => True) :=
  fun _ _ => ⟨[], (fun _ h => nomatch h), fun _ _ => trivial⟩

theorem union_open {ι : Type v} (O : ι → Theory E → Prop) (h : ∀ i, IsOpen (O i)) :
    IsOpen (fun t => ∃ i, O i t) := by
  rintro t ⟨i, hi⟩
  obtain ⟨xs, hx, sub⟩ := h i t hi
  exact ⟨xs, hx, fun u hu => ⟨i, sub u hu⟩⟩

theorem inter_open {O P : Theory E → Prop} (ho : IsOpen O) (hp : IsOpen P) :
    IsOpen (fun t => O t ∧ P t) := by
  rintro t ⟨ht, ht'⟩
  obtain ⟨xs, hx, left⟩ := ho t ht
  obtain ⟨ys, hy, right⟩ := hp t ht'
  refine ⟨xs ++ ys, append_sub (Γ := t.holds) hx hy, ?_⟩
  exact fun u hu => ⟨left u (fun b m => hu b (List.mem_append_left ys m)),
    right u (fun b m => hu b (List.mem_append_right xs m))⟩

-- 约定 s ≤ t 表示每个含 s 的开集都含 t，即 s 在单点集 {t} 的闭包中。
theorem specialization_iff (s t : Theory E) :
    (∀ O, IsOpen O → O s → O t) ↔ Included s.holds t.holds := by
  constructor
  · exact fun h b => h (U b) marked_open
  · intro sub O ho hs
    obtain ⟨xs, hx, into⟩ := ho s hs
    exact into t (fun b m => sub b (hx b m))

end Union.GraphConsequence

namespace Union.GraphConstruction
open Union.GraphConsequence

/-- 只询问某种输出是否可构造。保留端口列表，允许丢弃与重复使用已有项。 -/
def rules (s : Signature) (xs : List s.Ty) (a : s.Ty) : Prop :=
  ∃ f, s.inputs f = xs ∧ s.output f = a

variable {s : Signature} {Γ Δ : List s.Ty} {a : s.Ty}

private theorem mem_port {T : Type} {xs : List T} {x : T} (p : Port xs x) : x ∈ xs := by
  induction p with
  | here => exact .head _
  | next _ ih => exact .tail _ ih

private theorem has_port {T : Type} {xs : List T} {x : T} (h : x ∈ xs) :
    Nonempty (Port xs x) := by
  induction h with
  | head => exact ⟨.here⟩
  | tail _ _ ih =>
    obtain ⟨p⟩ := ih
    exact ⟨.next p⟩

-- 端口有限，逐个取出见证，无需选择公理。
private theorem collect_terms (xs : List s.Ty)
    (h : ∀ x ∈ xs, Nonempty (Term s Γ x)) : Nonempty (Sub s Γ xs) := by
  induction xs with
  | nil => exact ⟨fun _ p => nomatch p⟩
  | cons x xs ih =>
    obtain ⟨t⟩ := h x (.head _)
    obtain ⟨ts⟩ := ih (fun b m => h b (.tail _ m))
    exact ⟨extend t ts⟩

theorem term_iff_derives :
    Nonempty (Term s Γ a) ↔ Derives (rules s) (· ∈ Γ) a := by
  constructor
  · rintro ⟨t⟩
    induction t with
    | var p => exact .given (mem_port p)
    | app f _ ih =>
      refine .step (xs := s.inputs f) ⟨f,rfl,rfl⟩ ?_
      intro b m
      obtain ⟨p⟩ := has_port m
      exact ih b p
  · intro h
    induction h with
    | given m =>
      obtain ⟨p⟩ := has_port m
      exact ⟨.var p⟩
    | step edge _ ih =>
      obtain ⟨f,rfl,rfl⟩ := edge
      obtain ⟨args⟩ := collect_terms (s.inputs f) ih
      exact ⟨.app f args⟩

/-- 从 Γ 至 Δ 存在一张构造图，当且仅当对应的两个基本开集满足包含。
    该命题不保留具体图、代价或证明身份，不是图等价判定。 -/
theorem graph_basic_iff :
    Nonempty (Graph s Γ Δ) ↔ Included (basic Γ : Theory (rules s) → Prop) (basic Δ) := by
  constructor
  · rintro ⟨g⟩ t h b m
    obtain ⟨p⟩ := has_port m
    exact marked_iff.mp (term_iff_derives.mp ⟨normal g b p⟩) t h
  · intro sub
    obtain ⟨args⟩ := collect_terms (s := s) (Γ := Γ) Δ (fun b m =>
      term_iff_derives.mpr (marked_iff.mpr (fun t h => sub t h b m)))
    exact ⟨.ret args⟩

run_cmd do
  for name in [``consequence_iff, ``marked_iff, ``finite_support, ``finite_basic_iff, ``basic_open,
      ``marked_open, ``empty_open, ``whole_open, ``union_open, ``inter_open, ``specialization_iff,
      ``term_iff_derives, ``graph_basic_iff] do
    for ax in ← Lean.collectAxioms name do
      throwError "{name} depends on unapproved axiom {ax}"

end Union.GraphConstruction

namespace Union.GraphConstruction
open Union.GraphConsequence

/-! 相容性复形。选定一组可以假设的顶点，额外的 none 只标记冲突。
    每个禁配组提供一条多前提规则，不引入爆炸律或排中律。 -/

variable {X I : Type}

def conflictSignature (forbidden : I → List X) : Signature where
  Ty := Option X
  Op := I
  inputs i := (forbidden i).map some
  output _ := none

def Compatible (forbidden : I → List X) (xs : List X) : Prop :=
  ¬ Nonempty (Graph (conflictSignature forbidden) (xs.map some) [none])

private theorem lift_mem {x : X} {xs : List X} (m : x ∈ xs) : some x ∈ xs.map some := by
  induction m with
  | head => exact .head _
  | tail _ _ ih => exact .tail _ ih

private theorem lower_mem {b : Option X} {xs : List X} (h : b ∈ xs.map some) :
    ∃ x ∈ xs, some x = b := by
  induction xs with
  | nil => exact nomatch h
  | cons x xs ih =>
    cases h with
    | head => exact ⟨x,.head _,rfl⟩
    | tail _ m =>
      obtain ⟨y,hy,e⟩ := ih m
      exact ⟨y,.tail _ hy,e⟩

theorem compatible_iff (forbidden : I → List X) (xs : List X) :
    Compatible forbidden xs ↔ ¬ ∃ i, ∀ x ∈ forbidden i, x ∈ xs := by
  let s := conflictSignature forbidden
  let T : Option X → Prop
    | some x => x ∈ xs
    | none => ∃ i, ∀ x ∈ forbidden i, x ∈ xs
  have closed : Closed (rules s) T := by
    rintro _ _ ⟨i,rfl,rfl⟩ h
    exact ⟨i,fun x m => h (some x) (lift_mem m)⟩
  have base : basic (xs.map some) (⟨T,closed⟩ : Theory (rules s)) := by
    intro b m
    obtain ⟨x,h,rfl⟩ := lower_mem m
    exact h
  refine not_congr ⟨fun g => graph_basic_iff.mp g ⟨T,closed⟩ base none (.head _), ?_⟩
  rintro ⟨i,h⟩
  apply graph_basic_iff.mpr
  intro t ht a ha
  have e : a = (none : Option X) := List.eq_of_mem_singleton ha
  subst a
  apply t.closed (xs := (forbidden i).map some) ⟨i,rfl,rfl⟩
  intro b m
  obtain ⟨x,hx,rfl⟩ := lower_mem m
  exact ht (some x) (lift_mem (h x hx))

theorem face_closed (forbidden : I → List X) {xs ys : List X}
    (sub : ∀ x ∈ ys, x ∈ xs) (ok : Compatible forbidden xs) : Compatible forbidden ys := by
  exact (compatible_iff _ _).mpr fun ⟨i,h⟩ =>
    (compatible_iff _ _).mp ok ⟨i,fun b hb => sub b (h b hb)⟩

run_cmd do
  for name in [``compatible_iff, ``face_closed] do
    for ax in ← Lean.collectAxioms name do
      throwError "{name} depends on unapproved axiom {ax}"

end Union.GraphConstruction
