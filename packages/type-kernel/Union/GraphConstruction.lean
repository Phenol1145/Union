import Lean.Elab.BuiltinCommand
import Lean.Util.CollectAxioms

/-!
Union 构造图的有限纯片段。只对已经固定签名的有序端口、全函数和无环图定义等价。
一个模型可以有无限载体。没有遍历载体的要求，也没有假设载体可判等。
-/
namespace Union.GraphConstruction

structure Signature where
  Ty : Type
  Op : Type
  inputs : Op → List Ty
  output : Op → Ty

/-- 位置而非名称标识参数。同类型的两个位置仍然不同。 -/
inductive Port {T : Type} : List T → T → Type where
  | here {a Γ} : Port (a :: Γ) a
  | next {b a Γ} : Port Γ a → Port (b :: Γ) a

abbrev Env {T : Type} (V : T → Type) (Γ : List T) :=
  ∀ a, Port Γ a → V a

def extend {T : Type} {V : T → Type} {Γ : List T} {a : T}
    (x : V a) (ρ : Env V Γ) : Env V (a :: Γ)
  | _, .here => x
  | b, .next i => ρ b i

/-- 变量和具有确定参数签名的构造器。零元构造器表示常量。 -/
inductive Term (s : Signature) (Γ : List s.Ty) : s.Ty → Type where
  | var {a} : Port Γ a → Term s Γ a
  | app (op : s.Op) :
      (∀ a, Port (s.inputs op) a → Term s Γ a) → Term s Γ (s.output op)

abbrev Sub (s : Signature) (Γ Δ : List s.Ty) := Env (Term s Γ) Δ

/-- 一次给出全部输出，或绑定一个只允许读取较早输入的局部值，或串联两个子图。 -/
inductive Graph (s : Signature) : List s.Ty → List s.Ty → Type where
  | ret {Γ Δ} : Sub s Γ Δ → Graph s Γ Δ
  | share {Γ Δ a} : Term s Γ a → Graph s (a :: Γ) Δ → Graph s Γ Δ
  | seq {Γ Δ Θ} : Graph s Γ Δ → Graph s Δ Θ → Graph s Γ Θ

structure Model (s : Signature) where
  V : s.Ty → Type
  op : ∀ f, Env V (s.inputs f) → V (s.output f)

variable {s : Signature} {Γ Δ Θ Ξ : List s.Ty} {a : s.Ty}

def eval (M : Model s) (ρ : Env M.V Γ) : {a : s.Ty} → Term s Γ a → M.V a
  | _, .var p => ρ _ p
  | _, .app f xs => M.op f (fun _ i => eval M ρ (xs _ i))

def run (M : Model s) : {Γ Δ : List s.Ty} → Graph s Γ Δ → Env M.V Γ → Env M.V Δ
  | _, _, .ret xs, ρ => fun _ i => eval M ρ (xs _ i)
  | _, _, .share t body, ρ => run M body (extend (eval M ρ t) ρ)
  | _, _, .seq f g, ρ => run M g (run M f ρ)

def termModel (s : Signature) (Γ : List s.Ty) : Model s :=
  ⟨Term s Γ, Term.app⟩

def vars (s : Signature) (Γ : List s.Ty) : Sub s Γ Γ := fun _ p => .var p

def identity (s : Signature) (Γ : List s.Ty) : Graph s Γ Γ := .ret (vars s Γ)

def subst (σ : Sub s Γ Δ) (t : Term s Δ a) : Term s Γ a := eval (termModel s Γ) σ t

def plug (σ : Sub s Γ Δ) (τ : Sub s Δ Θ) : Sub s Γ Θ := fun _ p => subst σ (τ _ p)

/-- 解释到自由项模型，内联局部绑定及串联。此定义用于证明，不要求运行时展开 DAG。 -/
def normal (g : Graph s Γ Δ) : Sub s Γ Δ := run (termModel s Γ) g (vars s Γ)

def Eqv (f g : Graph s Γ Δ) : Prop := normal f = normal g

theorem subst_var (σ : Sub s Γ Δ) (p : Port Δ a) : subst σ (.var p) = σ _ p := rfl

theorem subst_id (t : Term s Γ a) : subst (vars s Γ) t = t := by
  induction t with
  | var => rfl
  | app f args ih =>
    change Term.app f (fun b i => subst (vars s Γ) (args b i)) = _
    exact congrArg (Term.app f) (funext fun b => funext fun i => ih b i)

def evaluate (M : Model s) (ρ : Env M.V Γ) (σ : Sub s Γ Δ) : Env M.V Δ :=
  fun _ i => eval M ρ (σ _ i)

/-- 同时代换保类型，先代换再解释与先解释参数再解释主体一致。 -/
theorem eval_subst (M : Model s) (ρ : Env M.V Γ) (σ : Sub s Γ Δ) (t : Term s Δ a) :
    eval M ρ (subst σ t) = eval M (evaluate M ρ σ) t := by
  induction t with
  | var => rfl
  | app f args ih =>
    change M.op f (fun b i => eval M ρ (subst σ (args b i))) =
      M.op f (fun b i => eval M (evaluate M ρ σ) (args b i))
    exact congrArg (M.op f) (funext fun b => funext fun i => ih b i)

theorem subst_subst (σ : Sub s Γ Δ) (τ : Sub s Δ Θ) (t : Term s Θ a) :
    subst σ (subst τ t) = subst (plug σ τ) t :=
  eval_subst (termModel s Γ) σ τ t

theorem evaluate_extend (M : Model s) (ρ : Env M.V Γ) (σ : Sub s Γ Δ) (t : Term s Γ a) :
    evaluate M ρ (extend t σ) = extend (eval M ρ t) (evaluate M ρ σ) := by
  funext b p
  cases p <;> rfl

theorem run_subst (M : Model s) (ρ : Env M.V Γ) (g : Graph s Δ Θ) (σ : Sub s Γ Δ) :
    evaluate M ρ (run (termModel s Γ) g σ) = run M g (evaluate M ρ σ) := by
  induction g with
  | ret xs =>
    funext b p
    exact eval_subst M ρ σ (xs b p)
  | share t body ih =>
    refine (ih (extend (subst σ t) σ)).trans (congrArg (run M body) ?_)
    rw [evaluate_extend, eval_subst]
  | seq f g ihf ihg =>
    exact (ihg (run (termModel s Γ) f σ)).trans (congrArg (run M g) (ihf σ))

theorem run_normal (M : Model s) (ρ : Env M.V Γ) (g : Graph s Γ Δ) :
    evaluate M ρ (normal g) = run M g ρ := by
  exact run_subst M ρ g (vars s Γ)

/-- 完备性使用自由项模型本身作为区分见证。量词遍历所有无附加等式的纯模型。 -/
theorem eqv_iff_all_models (f g : Graph s Γ Δ) :
    Eqv f g ↔ ∀ (M : Model s) (ρ : Env M.V Γ), run M f ρ = run M g ρ := by
  constructor
  · intro h M ρ
    rw [← run_normal M ρ f, ← run_normal M ρ g, show normal f = normal g from h]
  · intro h
    exact h (termModel s Γ) (vars s Γ)

theorem normal_ret (σ : Sub s Γ Δ) : normal (.ret σ) = σ :=
  funext fun b => funext fun i => subst_id (σ b i)

theorem normal_seq (f : Graph s Γ Δ) (g : Graph s Δ Θ) :
    normal (.seq f g) = plug (normal f) (normal g) :=
  (run_normal (termModel s Γ) (normal f) g).symm

theorem share_inline (t : Term s Γ a) (g : Graph s (a :: Γ) Δ) :
    normal (.share t g) = plug (extend t (vars s Γ)) (normal g) := by
  rw [show normal (.share t g) = run (termModel s Γ) g
    (extend (subst (vars s Γ) t) (vars s Γ)) from rfl, subst_id]
  exact (run_normal (termModel s Γ) (extend t (vars s Γ)) g).symm

theorem seq_congr {f f' : Graph s Γ Δ} {g g' : Graph s Δ Θ} (hf : Eqv f f') (hg : Eqv g g') :
    Eqv (.seq f g) (.seq f' g') := by
  unfold Eqv at *
  rw [normal_seq, normal_seq, hf, hg]

theorem share_congr (t : Term s Γ a) {g g' : Graph s (a :: Γ) Δ} (h : Eqv g g') :
    Eqv (.share t g) (.share t g') := by
  unfold Eqv at *
  rw [share_inline, share_inline, h]

theorem id_seq (f : Graph s Γ Δ) : Eqv (.seq (identity s Γ) f) f :=
  (eqv_iff_all_models _ _).mpr fun _ _ => rfl

theorem seq_id (f : Graph s Γ Δ) : Eqv (.seq f (identity s Δ)) f :=
  (eqv_iff_all_models _ _).mpr fun _ _ => rfl

theorem seq_assoc (f : Graph s Γ Δ) (g : Graph s Δ Θ) (h : Graph s Θ Ξ) :
    Eqv (.seq (.seq f g) h) (.seq f (.seq g h)) :=
  (eqv_iff_all_models _ _).mpr fun _ _ => rfl


theorem eqv_equivalence : Equivalence (@Eqv s Γ Δ) where
  refl _ := rfl
  symm h := Eq.symm h
  trans h k := Eq.trans h k

def empty {T : Type} {V : T → Type} : Env V [] := fun _ p => nomatch p

def single {T : Type} {V : T → Type} {t : T} (x : V t) : Env V [t] :=
  extend x empty

def fst (s : Signature) (a : s.Ty) (Δ : List s.Ty) : Graph s (a :: Δ) [a] :=
  .ret (single (.var .here))

def rest (s : Signature) (a : s.Ty) (Δ : List s.Ty) : Graph s (a :: Δ) Δ :=
  .ret fun _ p => .var (.next p)

/-- 只用作数学定义。实际编译保留 DAG，不按 normal 展开共享项。 -/
def pair (f : Graph s Γ [a]) (g : Graph s Γ Δ) : Graph s Γ (a :: Δ) :=
  .ret (extend (normal f _ .here) (normal g))

theorem terminal (f g : Graph s Γ []) : Eqv f g := by
  unfold Eqv
  funext t p
  cases p

theorem pair_fst (f : Graph s Γ [a]) (g : Graph s Γ Δ) :
    Eqv (.seq (pair f g) (fst s a Δ)) f := by
  unfold Eqv pair fst
  rw [normal_seq, normal_ret, normal_ret]
  funext t p
  cases p with
  | here => rfl
  | next i => cases i

theorem pair_rest (f : Graph s Γ [a]) (g : Graph s Γ Δ) :
    Eqv (.seq (pair f g) (rest s a Δ)) g := by
  unfold Eqv pair rest
  rw [normal_seq, normal_ret, normal_ret]
  rfl

theorem pair_unique (h : Graph s Γ (a :: Δ)) (f : Graph s Γ [a]) (g : Graph s Γ Δ)
    (left : Eqv (.seq h (fst s a Δ)) f) (right : Eqv (.seq h (rest s a Δ)) g) :
    Eqv h (pair f g) := by
  unfold Eqv at *
  unfold pair
  rw [normal_ret, ← left, ← right, normal_seq, normal_seq]
  unfold fst rest
  rw [normal_ret, normal_ret]
  funext t p
  cases p <;> rfl

/-- 显式给出等价类上的合成，避免把图的结构相等当成构造等价。 -/
abbrev Arrow (s : Signature) (Γ Δ : List s.Ty) :=
  Quotient (⟨Eqv,eqv_equivalence⟩ : Setoid (Graph s Γ Δ))

def arrow (f : Graph s Γ Δ) : Arrow s Γ Δ := Quotient.mk _ f

def compose (f : Arrow s Γ Δ) (g : Arrow s Δ Θ) : Arrow s Γ Θ :=
  Quotient.liftOn₂ f g (fun x y => arrow (.seq x y))
    fun _ _ _ _ h k => Quotient.sound (seq_congr h k)

theorem compose_assoc (f : Arrow s Γ Δ) (g : Arrow s Δ Θ) (h : Arrow s Θ Ξ) :
    compose (compose f g) h = compose f (compose g h) := by
  induction f using Quotient.inductionOn with
  | _ x =>
    induction g using Quotient.inductionOn with
    | _ y =>
      induction h using Quotient.inductionOn with
      | _ z => exact Quotient.sound (seq_assoc x y z)

theorem compose_left (f : Arrow s Γ Δ) : compose (arrow (identity s Γ)) f = f := by
  induction f using Quotient.inductionOn with
  | _ g => exact Quotient.sound (id_seq g)

theorem compose_right (f : Arrow s Γ Δ) : compose f (arrow (identity s Δ)) = f := by
  induction f using Quotient.inductionOn with
  | _ g => exact Quotient.sound (seq_id g)

-- 函数外延和商类型仅使用 Lean 的 Quot.sound。
run_cmd do
  for thm in [``subst_var, ``subst_id, ``eval_subst, ``subst_subst, ``run_subst,
      ``run_normal, ``eqv_iff_all_models, ``normal_ret, ``normal_seq, ``share_inline,
      ``seq_congr, ``share_congr, ``eqv_equivalence, ``terminal, ``pair_fst, ``pair_rest,
      ``pair_unique, ``compose_assoc, ``compose_left, ``compose_right] do
    for ax in ← Lean.collectAxioms thm do
      unless ax == ``Quot.sound do
        throwError "unapproved axiom in {thm}: {ax}"

end Union.GraphConstruction
