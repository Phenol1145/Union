import Lean.Data.Json
import Lean.Elab.Deriving.FromToJson
import Lean.Elab.Deriving.DecEq
import Lean.Elab.BuiltinCommand
import Lean.Util.CollectAxioms

open Lean

structure CrystalRev where
  workspace : String
  id : String
  revision : String
  deriving DecidableEq, FromJson

structure Torsion (crystal : CrystalRev) where
  hundredths : Int
  bounded : -18000 ≤ hundredths ∧ hundredths ≤ 18000

inductive Rejection where
  | crystal
  | range

/-- The successful branch carries both the measured value and a proof at the selected revision. -/
def construct (expected actual : CrystalRev) (n : Int) : Except Rejection (Torsion expected) :=
  if same : actual = expected then
    if bounded : -18000 ≤ n ∧ n ≤ 18000 then
      let measured : Torsion actual := ⟨n, bounded⟩
      .ok (same ▸ measured)
    else .error .range
  else .error .crystal

-- Audit the kernel declaration and its transitive dependencies, including opaque proofs.
run_cmd do
  for ax in ← collectAxioms ``construct do
    throwError "unapproved axiom: {ax}"

structure Request where
  digest : String
  expected : CrystalRev
  actual : CrystalRev
  hundredths : Int
  deriving FromJson

def main : IO UInt32 := do
  let line ← (← IO.getStdin).getLine
  let .ok (input : Request) := Json.parse line >>= fromJson? | return 1
  let code := match construct input.expected input.actual input.hundredths with
    | .ok _ => "VALID"
    | .error .crystal => "TYPE_MISMATCH"
    | .error .range => "OUT_OF_RANGE"
  IO.println (Json.mkObj [
    ("digest", toJson input.digest), ("code", toJson code),
    ("version", toJson Lean.versionString), ("commit", toJson Lean.githash)
  ]).compress
  return 0
