import Union.GraphConstruction

/-!
单个闭图把一个零元构造器的结果共享到两个输出端口。
基准只改变构造器编号，每条义务都由 Lean 检查一次 share_inline 的具体实例。
不在计时期间搜索证明，也不展开任意用户图。
-/
namespace Union.GraphBatch

open Union.GraphConstruction

def sig : Signature where
  Ty := Unit
  Op := Nat
  inputs _ := []
  output _ := ()

def literal (n : Nat) : Term sig [] () :=
  .app n (fun _ p => nomatch p)

def duplicate : Graph sig [()] [(), ()] :=
  .ret (fun _ p => match p with
    | .here => .var .here
    | .next .here => .var .here)

def Checks (n : Nat) : Prop :=
  normal (.share (literal n) duplicate) =
    plug (extend (literal n) (vars sig [])) (normal duplicate)

example : Checks 0 := share_inline (literal 0) duplicate

end Union.GraphBatch
