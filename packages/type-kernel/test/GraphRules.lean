import Union.GraphElab
import Union.GraphDomain
import Union.GraphConsequence
import Lean.Data.Json

/-! 用一个不可数输入域测试端口、作用域、代换与等价的边界。 -/
namespace Union.GraphRules
open Union.GraphConstruction Union.GraphDomain

inductive Ty where
  | stream | bit
  deriving DecidableEq

inductive Op where
  | head | tail | cons

open Ty

abbrev sig : Signature where
  Ty := Ty
  Op := Op
  inputs
    | .head | .tail => [stream]
    | .cons => [bit,stream]
  output
    | .head => bit
    | .tail | .cons => stream

def carrier : Ty → Type
  | bit => Bool
  | stream => Stream

def streams : Model sig where
  V := carrier
  op
    | .head, x => (split (x _ .here)).1
    | .tail, x => (split (x _ .here)).2
    | .cons, x => join (x _ .here,x _ (.next .here))

/- 输入 [s]。第一步后 [head s, s]，第二步后 [tail s, head s, s]。
   cons 依次取索引 1、0，之后返回新表头。 -/
def rows : List (Step sig) := [⟨.head,[0]⟩,⟨.tail,[1]⟩,⟨.cons,[1,0]⟩]

def checked (steps : List (Step sig)) (outs : List Nat := [0]) :=
  elaborate (s := sig) [stream] [stream] ⟨steps,outs⟩

def issue (steps : List (Step sig)) (outs : List Nat := [0]) : Option (Problem Ty) :=
  match checked steps outs with
  | .error err => some err
  | .ok _ => none

example : issue rows = none := by decide
example : issue [⟨.head,[1]⟩] = some (.unknown 0 0) := by decide
example : issue [⟨.head,[]⟩] = some (.arity 0 0) := by decide
example : issue [⟨.head,[0,0]⟩] = some (.arity 0 1) := by decide
example : issue [⟨.head,[0]⟩,⟨.cons,[1,0]⟩] = some (.mismatch 1 0 bit stream) := by decide
example : issue [⟨.head,[0]⟩] = some (.mismatch 1 0 stream bit) := by decide
example : issue rows [] = some (.arity 3 0) := by decide

def rebuilt : Graph sig [stream] [stream] :=
  match checked rows with
  | .ok g => g.val
  | .error _ => identity sig [stream]

-- 必须是编译成功的那张图，不能靠错误分支蒙混过关。
theorem accepted : ∃ cert, checked rows = .ok cert ∧ cert.val = rebuilt := ⟨_,rfl,rfl⟩

theorem stream_roundtrip (x : Stream) (i : Nat) :
    run streams rebuilt (single x) _ .here i = x i :=
  join_split_at x i

/-- 在具体流模型中相同的行为，未必是自由构造等价。 -/
theorem not_free : ¬ Eqv rebuilt (identity sig [stream]) := by
  intro h
  have same := congrFun (congrFun h stream) Port.here
  change Term.app _ _ = Term.var _ at same
  cases same

def hd : Term sig [stream] bit := Term.app (s := sig) (Γ := [stream]) Op.head (single (Term.var .here))
def duplicate : Graph sig [bit,stream] [bit,bit] :=
  .ret (extend (.var .here) (single (.var .here)))

/-- 共享一次与重复构造两次，在所有纯模型中等价。 -/
theorem share_twice : Eqv (.share hd duplicate) (.ret (extend hd (single hd))) := by
  unfold Eqv
  rw [normal_ret]
  funext t p
  cases p with
  | here => exact subst_id hd
  | next p =>
    cases p with
    | here => exact subst_id hd
    | next q => cases q

-- 不同类型无法连到同一端口，两个同型参数也不可按类型合并。
example : True := by
  fail_if_success
    have bad : Term sig [stream] bit := .var .here
  fail_if_success
    have bad : Graph sig [stream] [bit] := .seq (identity sig [stream]) (identity sig [bit])
  trivial

theorem ordered_inputs :
    ¬ Eqv (fst sig bit [bit]) (rest sig bit [bit]) := by
  intro h
  have same := congrFun (congrFun h bit) Port.here
  change (Term.var .here : Term sig [bit,bit] bit) = Term.var (.next .here) at same
  cases same

run_cmd do
  for thm in [``accepted, ``stream_roundtrip, ``not_free, ``share_twice, ``ordered_inputs] do
    for ax in ← Lean.collectAxioms thm do
      unless ax == ``propext || ax == ``Quot.sound do
        throwError "unapproved axiom in {thm}: {ax}"

-- 将经过检验的固定样例交给宿主做跨语言对照。没有把外部输入拼入 Lean 源码。
private def name : Op → String
  | .head => "head"
  | .tail => "tail"
  | .cons => "cons"

#eval IO.println (Lean.Json.mkObj [
  ("rows", Lean.toJson (rows.map (fun r => Lean.Json.mkObj [
    ("op",Lean.toJson (name r.op)), ("args",Lean.toJson r.args)]))),
  ("outputs",Lean.toJson ([0] : List Nat))]).compress

private def triangle (_ : Unit) : List Nat := [0,1,2]

-- Every pair is compatible. The triple alone triggers a contradiction.
example : Compatible triangle [0,1] := by
  apply (compatible_iff _ _).mpr
  rintro ⟨_,h⟩
  exact (by decide : 2 ∉ ([0,1] : List Nat)) (h 2 (.tail _ (.tail _ (.head _))))
example : Compatible triangle [1,2] := by
  apply (compatible_iff _ _).mpr
  rintro ⟨_,h⟩
  exact (by decide : 0 ∉ ([1,2] : List Nat)) (h 0 (.head _))
example : Compatible triangle [2,0] := by
  apply (compatible_iff _ _).mpr
  rintro ⟨_,h⟩
  exact (by decide : 1 ∉ ([2,0] : List Nat)) (h 1 (.tail _ (.head _)))
example : ¬ Compatible triangle [0,1,2] :=
  fun h => (compatible_iff _ _).mp h ⟨(),fun _ m => m⟩

end Union.GraphRules
