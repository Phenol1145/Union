import Lean.Elab.BuiltinCommand
import Lean.Util.CollectAxioms

/-!
A closed universe of inert render payloads. Projections here are pure, trusted
Lean definitions, not programs loaded from a document. The existing measurement
worker keeps its independent module and trust policy.
-/

namespace Union.Render

universe u v

inductive RenderKind where
  | math | table | code | markdown | source

structure MathPayload where
  latex : String

structure TablePayload where
  header : Array String
  rows : List (Vector String header.size)

structure CodePayload where
  source : String
  language : String

structure MarkdownPayload where
  source : String

structure SourcePayload where
  source : String

def Payload : RenderKind → Type
  | .math => MathPayload
  | .table => TablePayload
  | .code => CodePayload
  | .markdown => MarkdownPayload
  | .source => SourcePayload

structure Output where
  kind : RenderKind
  payload : Payload kind

inductive Failure where
  | invalidValue
  | missingSlot (role : String)
  | noViews
  | unknownView (id : String)

def requireSlot {α : Type u} (role : String) : Option α → Except Failure α
  | none => .error (.missingSlot role)
  | some value => .ok value

structure Projection (A : Type u) where
  id : String
  kind : RenderKind
  project : A → Except Failure (Payload kind)

/-- The constructor determines the logical value. Display projections only read it. -/
structure EntityType (A : Type u) (Input : Type v) where
  construct : Input → Except Failure A
  views : List (Projection A)
  distinctIds : (views.map Projection.id).Nodup

variable {A : Type u} {Input : Type v}

/-- A node may override its default only with evidence from its own registry. -/
structure Entity (t : EntityType A Input) where
  value : A
  choice : Option {p // p ∈ t.views}

def EntityType.make (t : EntityType A Input) (input : Input) : Except Failure (Entity t) := do
  let value ← t.construct input
  return ⟨value, none⟩

private def lookup (id : String) (views : List (Projection A)) :
    Option {p // p ∈ views ∧ p.id = id} :=
  match views with
  | [] => none
  | p :: rest =>
    if h : p.id = id then some ⟨p, .head _, h⟩
    else match lookup id rest with
      | none => none
      | some q => some ⟨q.val, .tail p q.property.1, q.property.2⟩

variable {t : EntityType A Input}

def Entity.choose (e : Entity t) (id : String) : Except Failure (Entity t) :=
  match lookup id t.views with
  | none => .error (.unknownView id)
  | some p => .ok {e with choice := some ⟨p.val, p.property.1⟩}

def Entity.reset (e : Entity t) : Entity t := {e with choice := none}

def Entity.current (e : Entity t) : Option {p // p ∈ t.views} :=
  e.choice.or t.views.attach.head?

def Entity.render (e : Entity t) : Except Failure Output :=
  match e.current with
  | none => .error .noViews
  | some p => match p.val.project e.value with
    | .error reason => .error reason
    | .ok data => .ok ⟨p.val.kind, data⟩

theorem reset_preserves_value (e : Entity t) : e.reset.value = e.value := rfl

theorem reset_uses_first (e : Entity t) : e.reset.current = t.views.attach.head? := rfl

theorem choose_sound (e next : Entity t) (id : String) (h : e.choose id = .ok next) :
    next.value = e.value ∧ ∃ p, next.current = some p ∧ p.val ∈ t.views ∧ p.val.id = id := by
  unfold Entity.choose at h
  split at h
  · contradiction
  · rename_i p _
    cases h
    exact ⟨rfl, ⟨p.val, p.property.1⟩, rfl, p.property.1, p.property.2⟩

theorem unknown_view (e : Entity t) (id : String) (absent : ∀ p ∈ t.views, p.id ≠ id) :
    e.choose id = .error (.unknownView id) := by
  unfold Entity.choose
  split
  · rfl
  · rename_i p _
    exact False.elim (absent p.val p.property.1 p.property.2)

theorem rendered_from_registry (e : Entity t) (out : Output) (h : e.render = .ok out) :
    ∃ p ∈ t.views, ∃ data : Payload p.kind,
      p.project e.value = .ok data ∧ out = ⟨p.kind, data⟩ := by
  unfold Entity.render at h
  split at h
  · contradiction
  · rename_i p _
    split at h
    · contradiction
    · rename_i data projected
      cases h
      exact ⟨p.val, p.property, data, projected, rfl⟩

theorem projection_failure (e : Entity t) (p : {q // q ∈ t.views}) (reason : Failure)
    (selected : e.current = some p) (failed : p.val.project e.value = .error reason) :
    e.render = .error reason := by
  unfold Entity.render
  rw [selected]
  dsimp only
  rw [failed]

theorem missing_slot (role : String) :
    requireSlot (α := A) role none = .error (.missingSlot role) := rfl

-- Audit definitions and proofs, including transitive dependencies.
run_cmd do
  for name in [``EntityType.make, ``choose_sound, ``reset_preserves_value, ``reset_uses_first,
               ``unknown_view, ``rendered_from_registry, ``projection_failure, ``missing_slot] do
    for ax in ← Lean.collectAxioms name do
      throwError "{name} depends on unapproved axiom {ax}"

end Union.Render
