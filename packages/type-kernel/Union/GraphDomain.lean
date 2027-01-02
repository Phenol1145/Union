import Lean.Elab.BuiltinCommand
import Lean.Util.CollectAxioms

/-!
有限图的描述能力与语义域的大小

一个流由每个自然数位置上的一位决定。用同一个开放构造处理任意给定的流，
不要求为每条流准备一个闭项。下文的语义对象可以作为外部赋值，未假定它
能被计算、序列化或枚举。结论适用于二进制流本身，不依赖实数的编码方式。
-/
namespace Union.GraphDomain

abbrev Stream := Nat → Bool

/-- 对任意候选枚举，第 n 位都与第 n 条流的第 n 位相反。 -/
def diagonal (rows : Nat → Stream) : Stream :=
  fun n => !(rows n n)

theorem diagonal_differs (rows : Nat → Stream) (n : Nat) :
    rows n ≠ diagonal rows := by
  intro same
  have bit : rows n n = !(rows n n) := congrFun same n
  cases h : rows n n <;> rw [h] at bit <;> cases bit

theorem noEnumeration (rows : Nat → Stream) : ¬ Function.Surjective rows := by
  intro covers
  obtain ⟨n, same⟩ := covers (diagonal rows)
  exact diagonal_differs rows n same

/-- 无效编码和失败解释都用零流补全，再对角化。 -/
def missingStream {Code : Type} (decode : Nat → Option Code) (denote : Code → Option Stream) :
    Stream := diagonal (fun n => ((decode n).bind denote).getD (fun _ => false))

/-- 唯一的编码要求是每份合法描述能经一个自然数无损往返。
    允许多个闭合图指称同一个流，也允许部分解释失败。
    若把任意流当作原子常量或输入环境本身能变化，就不能直接套用该结论。 -/
theorem missingStream_unnamed {Code : Type} (encode : Code → Nat) (decode : Nat → Option Code)
    (roundtrip : ∀ c, decode (encode c) = some c) (denote : Code → Option Stream) (c : Code) :
    denote c ≠ some (missingStream decode denote) := by
  intro hc
  let rows : Nat → Stream := fun n => ((decode n).bind denote).getD (fun _ => false)
  apply diagonal_differs rows (encode c)
  change ((decode (encode c)).bind denote).getD (fun _ => false) = missingStream decode denote
  rw [roundtrip]
  change (denote c).getD (fun _ => false) = missingStream decode denote
  rw [hc]
  rfl

theorem noClosedCover {Code : Type} (encode : Code → Nat) (decode : Nat → Option Code)
    (roundtrip : ∀ c, decode (encode c) = some c) (denote : Code → Option Stream) :
    ¬ (∀ s : Stream, ∃ c, denote c = some s) := by
  intro covers
  obtain ⟨c, hc⟩ := covers (missingStream decode denote)
  exact missingStream_unnamed encode decode roundtrip denote c hc

theorem noClosedSurjection {Code : Type} (encode : Code → Nat) (decode : Nat → Option Code)
    (roundtrip : ∀ c, decode (encode c) = some c) (denote : Code → Stream) :
    ¬ Function.Surjective denote := by
  intro covers
  apply noClosedCover encode decode roundtrip (fun c => some (denote c))
  intro s
  obtain ⟨c, hc⟩ := covers s
  exact ⟨c, congrArg some hc⟩

/-- 输入端口的语义是任意流。拆成首位与尾流，只读取有限次就能得到一位。 -/
def split (s : Stream) : Bool × Stream := (s 0, fun n => s (n+1))

def join (p : Bool × Stream) : Stream
  | 0 => p.1
  | n+1 => p.2 n

theorem split_join (p : Bool × Stream) : split (join p) = p := rfl

/-- 任意位置都能重建，不需要遍历整个语义域或比较无限序列。 -/
theorem join_split_at (s : Stream) (n : Nat) : join (split s) n = s n := by
  cases n <;> rfl

run_cmd do
  for thm in [``noEnumeration, ``missingStream_unnamed, ``noClosedCover,
              ``noClosedSurjection, ``split_join, ``join_split_at] do
    for ax in ← Lean.collectAxioms thm do
      throwError "unapproved axiom in {thm}: {ax}"

end Union.GraphDomain
