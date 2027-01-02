import Union.GraphConstruction

/-!
有限 DAG 的局部编号格式。操作符已按固定签名解析，参数以列表位置从 0 开始编号。
输入表在起点就是上下文，每个新节点把一个结果压到上下文头部。
返回值附带按原参数顺序、精确位置和类型构造的证明。此层不解析未受信任的文本。
-/
namespace Union.GraphConstruction

variable {s : Signature} {Γ Δ : List s.Ty}

structure Step (s : Signature) where
  op : s.Op
  args : List Nat

structure Program (s : Signature) where
  rows : List (Step s)
  outputs : List Nat

inductive Problem (T : Type) where
  | unknown (row slot : Nat)
  | mismatch (row slot : Nat) (expected actual : T)
  | arity (row slot : Nat)
  deriving DecidableEq, Repr

def position {T : Type} : {Γ : List T} → {a : T} → Port Γ a → Nat
  | _, _, .here => 0
  | _, _, .next i => position i + 1

/-- 必须匹配每个槽位。不能遗漏、补上多余的槽，或用同类型的另一个来源冒充。 -/
inductive Routes (s : Signature) (Γ : List s.Ty) :
    (Δ : List s.Ty) → List Nat → Sub s Γ Δ → Prop where
  | done : Routes s Γ [] [] empty
  | cons {a tail ps ts} (p : Port Γ a) (r : Routes s Γ tail ps ts) :
    Routes s Γ (a :: tail) (position p :: ps) (extend (.var p) ts)

inductive Represents (s : Signature) (Δ : List s.Ty) (out : List Nat) :
    (Γ : List s.Ty) → List (Step s) → Graph s Γ Δ → Prop where
  | done {Γ xs} (r : Routes s Γ Δ out xs) : Represents s Δ out Γ [] (.ret xs)
  | step (f : s.Op) {Γ args xs tail body} (r : Routes s Γ (s.inputs f) args xs)
      (b : Represents s Δ out (s.output f :: Γ) tail body) :
    Represents s Δ out Γ (⟨f,args⟩ :: tail) (.share (.app f xs) body)

private def lookup {T : Type} [DecidableEq T] (row slot : Nat) (a : T) :
    (ctx : List T) → (n : Nat) → Except (Problem T) {p : Port ctx a // position p = n}
  | [], _ => .error (.unknown row slot)
  | b :: _, 0 =>
    if h : b = a then by
      subst b
      exact .ok ⟨.here,rfl⟩
    else .error (.mismatch row slot a b)
  | _ :: Γ, n+1 => do
    let ⟨p,h⟩ ← lookup row slot a Γ n
    return ⟨.next p,congrArg Nat.succ h⟩

private def route (s : Signature) [DecidableEq s.Ty] (row : Nat) (Γ : List s.Ty) :
    (Δ : List s.Ty) → (ps : List Nat) → Nat →
    Except (Problem s.Ty) {σ : Sub s Γ Δ // Routes s Γ Δ ps σ}
  | [], [], _ => .ok ⟨empty,.done⟩
  | a :: tail, n :: ps, slot => do
    let ⟨p,h⟩ ← lookup row slot a Γ n
    let ⟨ts,r⟩ ← route s row Γ tail ps (slot+1)
    return ⟨extend (.var p) ts, by rw [← h]; exact .cons p r⟩
  | _, _, slot => .error (.arity row slot)

private def compileRows (s : Signature) [DecidableEq s.Ty] (Δ : List s.Ty) (out : List Nat) :
    (Γ : List s.Ty) → (rows : List (Step s)) → Nat →
    Except (Problem s.Ty) {g : Graph s Γ Δ // Represents s Δ out Γ rows g}
  | Γ, [], row => do
    let ⟨xs,r⟩ ← route s row Γ Δ out 0
    return ⟨.ret xs,.done r⟩
  | Γ, ⟨f,args⟩ :: tail, row => do
    let ⟨xs,r⟩ ← route s row Γ (s.inputs f) args 0
    let ⟨body,b⟩ ← compileRows s Δ out (s.output f :: Γ) tail (row+1)
    return ⟨.share (.app f xs) body,.step f r b⟩

def elaborate [DecidableEq s.Ty] (Γ Δ : List s.Ty) (p : Program s) :
    Except (Problem s.Ty) {g : Graph s Γ Δ // Represents s Δ p.outputs Γ p.rows g} :=
  compileRows s Δ p.outputs Γ p.rows 0

run_cmd do
  for ax in ← Lean.collectAxioms ``elaborate do
    unless ax == ``propext do
      throwError "unapproved axiom in elaborate: {ax}"

end Union.GraphConstruction
